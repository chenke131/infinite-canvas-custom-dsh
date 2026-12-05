// 分镜 → 视频：把一段的六段式正文 + 本段参考图/音色，直接打到本机网关跑 H3。
// 走的是画布「生成视频」同一条通道（POST /v1/videos），不另造一套接口。
import { getMediaBlob, uploadMediaFile } from "@/services/file-storage";
import { getImageBlob } from "@/services/image-storage";
import type { StudioEntity, StudioShot } from "@/types/studio";

import { orderedShotEntities } from "./studio-to-canvas";

/** 本机网关（画布渠道也指到这里） */
export const LOCAL_VIDEO_GATEWAY = "http://127.0.0.1:8190";

/**
 * 本机当前唯一可用的 H3 视频工作流。
 * 其余 video-h3-* 条目（ref2va / t2v / frames）在注册表里存在，但缺 ApplyVDNH3Advanced 节点、
 * 缺 UNET「Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8」与 TensorRT VAE engine，
 * 网关返回 409 workflow_unavailable；video-h3-fast 未注册（404）。改名前先跑可用性检查。
 */
export const DEFAULT_VIDEO_MODEL = "video-全能参考工作流";

export type DirectVideoStage = "prep" | "submit" | "run" | "download" | "save";

export type DirectVideoProgress = {
    stage: DirectVideoStage;
    /** 0–1 */
    percent: number;
    detail?: string;
};

export type DirectVideoResult = {
    storageKey: string;
    url: string;
    seconds: number;
    model: string;
    images: number;
    audios: number;
    taskId: string;
    /** Motion Context 保存号（0 = 没传，会落到工作流默认 1） */
    clipIndex: number;
};

function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 直出用的引用重编号：保留 <Subject>/<Picture> 的同号映射，
 * 但不像「送画布」那样一刀切掉音频——这一路真的会把音色文件传上去。
 * 规则：<Audio N> 行只有在它能对上某个仍保留的 (Sx) 时才留下。
 */
export function rebindForDirect(text: string, keep: boolean[], voiceOk?: boolean[]) {
    const mapping = new Map<number, number>();
    let next = 0;
    keep.forEach((alive, index) => {
        if (!alive) return;
        next += 1;
        mapping.set(index + 1, next);
    });

    const kept: string[] = [];
    for (const raw of text.split("\n")) {
        const line = raw.trimEnd();
        const head = /^<Subject (\d+)>/.exec(line.trim());
        if (head && !keep[Number(head[1]) - 1]) continue;
        if (/^<Audio \d+>/.test(line.trim())) {
            const owner = /\(S(\d+)\)/.exec(line);
            // 只有「人还在 + 真的挂了音色文件」才留这行，否则就是声明了音色却没有音频
            if (!owner) continue;
            const idx = Number(owner[1]) - 1;
            if (!keep[idx]) continue;
            if (voiceOk && !voiceOk[idx]) continue;
        }
        kept.push(line);
    }

    let out = kept.join("\n");
    out = out.replace(/<(Subject|Picture) (\d+)>/g, (all, kind: string, no: string) => {
        const mapped = mapping.get(Number(no));
        // 没有映射 = 这张卡没图，正文里对它的提及也要一并消失，否则就是空引用
        return mapped ? `<${kind} ${mapped}>` : "";
    });
    out = out.replace(/\(S(\d+)\)/g, (all, no: string) => {
        const mapped = mapping.get(Number(no));
        return mapped ? `(S${mapped})` : all;
    });
    return out
        .replace(/[ \t]{2,}/g, " ")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function extOf(blob: Blob, fallback: string) {
    const type = blob.type || "";
    if (type.includes("wav")) return "wav";
    if (type.includes("mpeg") || type.includes("mp3")) return "mp3";
    if (type.includes("ogg")) return "ogg";
    if (type.includes("mp4")) return "mp4";
    return fallback;
}

async function readError(response: Response) {
    try {
        const body = await response.json();
        const message = body?.error?.message || body?.message;
        if (message) return String(message);
    } catch {
        // 非 JSON 错误体，退回状态码
    }
    return `HTTP ${response.status}`;
}

/**
 * 跑一段视频。全程只做三件事：传图传音色 → 轮询 → 把成片存进 media_files。
 * 不自动改分镜、不改正文，回写由调用方决定。
 */
export async function generateShotVideo(input: {
    shot: StudioShot;
    entities: StudioEntity[];
    model?: string;
    seconds?: number;
    gateway?: string;
    onProgress?: (progress: DirectVideoProgress) => void;
    signal?: AbortSignal;
}): Promise<DirectVideoResult> {
    const { shot, entities, onProgress, signal } = input;
    const gateway = (input.gateway || LOCAL_VIDEO_GATEWAY).replace(/\/+$/, "");
    const model = (input.model || "").trim() || DEFAULT_VIDEO_MODEL;
    const seconds = Number(input.seconds) > 0 ? Number(input.seconds) : 10.125;

    if (!shot.text.trim()) throw new Error("这段还没出词，先点「出词（本段）」");
    const ordered = orderedShotEntities(shot, entities);
    if (!ordered.length) throw new Error("这段没绑到设定卡，先回设定页确认卡片");

    onProgress?.({ stage: "prep", percent: 0.02, detail: "读参考图" });
    const imageBlobs: (Blob | null)[] = [];
    for (const entity of ordered) {
        imageBlobs.push(entity.coverImage ? await getImageBlob(entity.coverImage) : null);
    }
    const keep = imageBlobs.map((blob) => Boolean(blob));
    if (!keep.some(Boolean)) throw new Error("这段绑的卡都还没有图，先去设定页出图");

    const audios: { name: string; blob: Blob }[] = [];
    const voiceFlags: boolean[] = [];
    for (const entity of ordered) {
        let ok = false;
        if (entity.voiceKey) {
            const blob = await getMediaBlob(entity.voiceKey);
            if (blob) {
                audios.push({ name: `${entity.name || "voice"}.${extOf(blob, "wav")}`, blob });
                ok = true;
            }
        }
        voiceFlags.push(ok);
    }

    const prompt = rebindForDirect(shot.text, keep, voiceFlags);
    const images: { name: string; blob: Blob }[] = [];
    imageBlobs.forEach((blob, index) => {
        if (!blob) return;
        images.push({ name: `${index + 1}_${ordered[index].name || "ref"}.png`, blob });
    });

    const form = new FormData();
    form.set("model", model);
    form.set("prompt", prompt);
    form.set("mode", "reference");
    form.set("seconds", String(seconds));
    form.set("generate_audio", "true");
    // 这一版工作流带 Motion Context 保存节点（#502，h3_context/clip，clip_index 默认 1）：
    // 不传就是每跑一次覆盖 clip_00001。段号映射到 100+，各段各存一份，也不碰画布上跑过的旧片段。
    const segmentNo = Number(String(shot.no || "").replace(/\D/g, "")) || 0;
    const clipIndex = segmentNo ? 100 + (segmentNo % 100) : 0;
    if (clipIndex) form.set("params", JSON.stringify({ "502.clip_index": clipIndex }));
    for (const image of images) form.append("image[]", image.blob, image.name);
    for (const audio of audios) form.append("audio[]", audio.blob, audio.name);

    onProgress?.({ stage: "submit", percent: 0.06, detail: `提交 ${images.length} 图${audios.length ? ` + ${audios.length} 音色` : ""}` });
    const submit = await fetch(`${gateway}/v1/videos`, { method: "POST", body: form, signal });
    if (!submit.ok) throw new Error(`网关拒了：${await readError(submit)}`);
    const task = (await submit.json()) as { id?: string };
    if (!task?.id) throw new Error("网关没返回任务号");

    let state: { status?: string; progress?: number; steps?: { step: number; total: number }; error?: { message?: string } } = {};
    for (;;) {
        await sleep(2500);
        const poll = await fetch(`${gateway}/v1/videos/${task.id}`, { signal });
        if (!poll.ok) throw new Error(`查任务失败：${await readError(poll)}`);
        state = await poll.json();
        if (state.status === "failed" || state.status === "cancelled") {
            throw new Error(state.error?.message || "生成失败");
        }
        const raw = Number(state.progress) || 0;
        const ratio = raw > 1 ? raw / 100 : raw;
        const scale = state.steps?.total ? `第 ${state.steps.step}/${state.steps.total} 步` : "采样中";
        onProgress?.({ stage: "run", percent: 0.08 + Math.min(0.86, ratio * 0.86), detail: `${scale} · ${Math.round(ratio * 100)}%` });
        if (state.status === "completed") break;
    }

    onProgress?.({ stage: "download", percent: 0.94, detail: "取成片" });
    const content = await fetch(`${gateway}/v1/videos/${task.id}/content`, { signal });
    if (!content.ok) throw new Error(`取成片失败：${await readError(content)}`);
    const blob = await content.blob();
    if (!blob.size) throw new Error("成片是空的");

    onProgress?.({ stage: "save", percent: 0.98, detail: "存进本地" });
    const saved = await uploadMediaFile(blob, `shot-${(shot.no || "seg").replace(/[^\w-]/g, "")}`);

    onProgress?.({ stage: "save", percent: 1, detail: "完成" });
    return {
        storageKey: saved.storageKey,
        url: saved.url,
        seconds,
        model,
        images: images.length,
        audios: audios.length,
        taskId: task.id,
        clipIndex,
    };
}
