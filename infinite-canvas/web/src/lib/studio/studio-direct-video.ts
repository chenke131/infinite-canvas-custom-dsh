// 分镜 → 视频：把一段的六段式正文 + 本段参考图/音色，直接打到本机网关跑 H3。
// 走的是画布「生成视频」同一条通道（POST /v1/videos），不另造一套接口。
import { clampVideoSeconds, computeVideoSize, inferVideoRatio, parseVideoResolution } from "@/lib/media-size";
import { SEGMENT_OUTPUT_SECONDS } from "@/lib/studio/director-flow";
import { boolConfig, modelOptionName, type AiConfig } from "@/stores/use-config-store";
import { getMediaBlob, uploadMediaFile } from "@/services/file-storage";
import { getImageBlob } from "@/services/image-storage";
import type { StudioEntity, StudioShot, StudioVideoOverrides } from "@/types/studio";

import { orderedShotEntities, shotEntityMatchIssues } from "./studio-to-canvas";
import { shotVoiceKeys } from "./studio-roster";
import { stripEntityBlocks } from "./entity-mentions";

/** 本机网关（画布渠道也指到这里） */
export const LOCAL_VIDEO_GATEWAY = "http://127.0.0.1:8190";

/**
 * 本机当前唯一可用的 H3 视频工作流。
 * 其余 video-h3-* 条目（ref2va / t2v / frames）在注册表里存在，但缺 ApplyVDNH3Advanced 节点、
 * 缺 UNET「Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8」与 TensorRT VAE engine，
 * 网关返回 409 workflow_unavailable；video-h3-fast 未注册（404）。改名前先跑可用性检查。
 */
export const DEFAULT_VIDEO_MODEL = "video-全能参考工作流";

/** 同画布 createOpenAIVideoTask 的尺寸归一：自定义像素直通，比例档按分辨率档合成像素串 */
function normalizeSize(value: string, resolution: string) {
    if (!value || value === "auto") return computeVideoSize(resolution, "16:9");
    if (/^\d+[xX]\d+$/.test(String(value).trim())) return String(value).trim();
    const ratio = inferVideoRatio(value);
    return computeVideoSize(resolution, ratio === "auto" ? "16:9" : ratio);
}

function resolveMode(mode: string | undefined, imageCount: number) {
    if (mode === "text" || mode === "reference" || mode === "frames") return mode;
    return imageCount > 2 ? "reference" : "frames";
}

export type DirectVideoStage = "prep" | "submit" | "run" | "download" | "save";

export type DirectVideoProgress = {
    stage: DirectVideoStage;
    /** 0–1 */
    percent: number;
    detail?: string;
    /** 采样中的实时预览帧地址（网关代理 ComfyUI preview，可能没有） */
    preview?: string;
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
    /** 本段读取的上一段衔接号（0 = 首段不接上一段） */
    prevClipIndex: number;
};

function cancelledError() {
    return new DOMException("已取消生成", "AbortError");
}

/** 可被 AbortSignal 立刻打断的等待：点「取消生成」不用等下一轮轮询跑完 */
function sleep(ms: number, signal?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
            reject(cancelledError());
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(cancelledError());
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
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
    /** 全局配置，提供默认视频参数；被 overrides 覆盖 */
    config?: AiConfig;
    /** 选中的视频工作流（模型选项值）；留空跟配置默认视频模型 */
    videoModel?: string;
    /** 面板上改过的视频参数覆盖 */
    overrides?: StudioVideoOverrides;
    /** 节点参数覆盖，键形如 "503.h3_context" / "502.clip_index"，透传到网关对应节点输入 */
    params?: Record<string, unknown>;
    /**
     * 上一段（全剧相邻的那一段）。只用来判断能不能接续：
     * 同一场才读上一段的 latent，换场必须断开，否则上一场的空间会渗进新场景。
     */
    prevShot?: { no: string; sceneIndex?: number; continues?: boolean } | null;
    seconds?: number;
    gateway?: string;
    onProgress?: (progress: DirectVideoProgress) => void;
    signal?: AbortSignal;
}): Promise<DirectVideoResult> {
    const { shot, entities, onProgress, signal } = input;
    const gateway = (input.gateway || LOCAL_VIDEO_GATEWAY).replace(/\/+$/, "");
    const ov = input.overrides ?? {};
    const cfg = { ...(input.config ?? ({} as Partial<AiConfig>)), ...ov };
    const pickedRaw = (input.videoModel || input.config?.videoModel || "").trim() || DEFAULT_VIDEO_MODEL;
    const model = modelOptionName(pickedRaw);
    const seconds = Number(clampVideoSeconds(cfg.videoSeconds || String(input.seconds || SEGMENT_OUTPUT_SECONDS)));
    const resolution = parseVideoResolution(cfg.vquality);
    const size = normalizeSize(cfg.size || "", resolution);
    const ratio = inferVideoRatio(cfg.size || "");
    const generateAudio = boolConfig(cfg.videoGenerateAudio || "", true);
    const watermark = boolConfig(cfg.videoWatermark || "", false);

    if (!shot.text.trim()) throw new Error("这段还没出词，先点「出词（本段）」");
    const ordered = orderedShotEntities(shot, entities);
    if (!ordered.length) throw new Error("这段没绑到设定卡，先回设定页确认卡片");
    // 段里有场景卡才要求它有图；正文没给场景占号时（新模板场景图走首帧槽位）不硬塞场景图，免得图号错位
    const sceneCard = ordered.find((entity) => entity.kind === "scene");
    if (sceneCard && !sceneCard.coverImage) throw new Error(`场景卡「${sceneCard.name}」还没有图——空镜图是场景参考，缺了它会拿人物四视图顶位，视频会乱跳像快进；先去设定页给场景卡出图。`);
    const defNumbers = new Set([...String(shot.text || "").matchAll(/^\s*<Subject\s+(\d+)>/gm)].map((m) => m[1]));
    if (ordered.length > 1 && defNumbers.size < ordered.length) {
        throw new Error(
            `正文只定义了 ${defNumbers.size} 个主体（${defNumbers.size === 1 ? "只有场景 LOCATION" : `Subject 1–${defNumbers.size}`}），这一段有 ${ordered.length} 张参考图（${ordered.map((entity) => entity.name).join("、")}）——人物没占 <Subject N> 号，H3 抓不到他的参考图；先点「出词（本段）」重出正文再直出。`,
        );
    }

    // 身份对号：正文每一号主体都要点到设定卡；对不上直接拦住，不再静默顶位错挂参考图。
    const matchIssues = shotEntityMatchIssues(shot, entities);
    if (matchIssues.length) throw new Error(matchIssues.join("\n"));

    onProgress?.({ stage: "prep", percent: 0.02, detail: "读参考图" });
    const imageBlobs: (Blob | null)[] = [];
    for (const entity of ordered) {
        imageBlobs.push(entity.coverImage ? await getImageBlob(entity.coverImage) : null);
    }
    const keep = imageBlobs.map((blob) => Boolean(blob));
    if (!keep.some(Boolean)) throw new Error("这段绑的卡都还没有图，先去设定页出图");

    const audios: { name: string; blob: Blob }[] = [];
    const voiceFlags: boolean[] = [];
    const voiceKeys = shotVoiceKeys(shot, entities);
    for (const [index, entity] of ordered.entries()) {
        let ok = false;
        const voiceKey = voiceKeys[index];
        if (voiceKey) {
            const blob = await getMediaBlob(voiceKey);
            if (blob) {
                audios.push({ name: `${entity.name || "voice"}.${extOf(blob, "wav")}`, blob });
                ok = true;
            }
        }
        voiceFlags.push(ok);
    }

    // 卡片块（【人物·X】…）不该出现在正文里，直出前再切一次
    // 已跑通的导入段按原样提交，不重编号、不删无卡主体行
    const cleanText = stripEntityBlocks(shot.text);
    const prompt = shot.preservePrompt ? cleanText : rebindForDirect(cleanText, keep, voiceFlags);
    const images: { name: string; blob: Blob }[] = [];
    imageBlobs.forEach((blob, index) => {
        if (!blob) return;
        images.push({ name: `${index + 1}_${ordered[index].name || "ref"}.png`, blob });
    });

    const mode = resolveMode(cfg.videoMode, images.length);
    const form = new FormData();
    form.set("model", model);
    form.set("prompt", prompt);
    form.set("mode", mode);
    form.set("seconds", String(seconds));
    form.set("size", size);
    if (ratio && ratio !== "auto") form.set("ratio", ratio);
    form.set("resolution_name", `${resolution}p`);
    form.set("generate_audio", String(generateAudio));
    form.set("watermark", String(watermark));
    // 这一版工作流带 Motion Context 保存节点（#502，h3_context/clip，clip_index 默认 1）：
    // 不传就是每跑一次覆盖 clip_00001。段号映射到 100+，各段各存一份，也不碰画布上跑过的旧片段。
    const segmentNo = Number(String(shot.no || "").replace(/\D/g, "")) || 0;
    const clipIndex = segmentNo ? 100 + (segmentNo % 100) : 0;
    // 段间衔接：#503 Load Latent 读上一段保存的 latent。保存号按段号确定性映射，
    // 本段读上一段的号；首段 clip_index=0，不接上一段。
    // 只有「上一段与这一段同属一场」才接得上：同场是同一个空间、同一套站位与光位，
    // 换场接上去只会把上一场的墙和光带进来，所以换场一律断开、当新链路的第一镜跑。
    const prevNo = String(input.prevShot?.no || "").replace(/\D/g, "");
    const prevScene = Number(input.prevShot?.sceneIndex ?? 0);
    const curScene = Number(shot.sceneIndex) || 0;
    // 两段都有场次就严格比场次；旧数据没有场次（都为 0）就退回「相邻即续接」，不至于把老项目全断掉
    const sameScene = input.prevShot?.continues ?? (!!prevNo && (prevScene > 0 && curScene > 0 ? prevScene === curScene : true));
    const prevClipIndex = sameScene ? 100 + (Number(prevNo) % 100) : 0;
    const nodeParams = input.params ?? {};
    const requestParams: Record<string, unknown> = { ...(input.config?.params || {}), ...nodeParams };
    if (cfg.videoInterpolation && cfg.videoInterpolation !== "off") requestParams.interpolation = cfg.videoInterpolation;
    requestParams.transition_step = cfg.videoSelfLiftMode === "quality" ? 5 : 6;
    // 用户在节点参数里显式指定了保存号就尊重；否则按段号自动落 clip_index
    if (!("502.clip_index" in nodeParams) && clipIndex) requestParams["502.clip_index"] = clipIndex;
    // 衔接读取号：用户显式指定 503.clip_index 时尊重；否则首段不读，后续自动接上一段的保存号
    if (!("503.clip_index" in nodeParams) && prevClipIndex) requestParams["503.clip_index"] = prevClipIndex;
    // 恢复默认会把值置成 undefined，发 JSON 前剔掉，避免给节点喂空值
    for (const [key, value] of Object.entries(requestParams)) {
        if (value === undefined) delete requestParams[key];
    }
    if (Object.keys(requestParams).length) form.set("params", JSON.stringify(requestParams));
    for (const image of images) form.append("image[]", image.blob, image.name);
    for (const audio of audios) form.append("audio[]", audio.blob, audio.name);

    onProgress?.({ stage: "submit", percent: 0.06, detail: `提交 ${images.length} 图${audios.length ? ` + ${audios.length} 音色` : ""}` });
    const submit = await fetch(`${gateway}/v1/videos`, { method: "POST", body: form, signal });
    if (!submit.ok) throw new Error(`网关拒了：${await readError(submit)}`);
    const task = (await submit.json()) as { id?: string };
    if (!task?.id) throw new Error("网关没返回任务号");

    // 拿到任务号后立刻挂取消监听：点「取消生成」直接叫网关停掉 ComfyUI 任务，
    // 而不是只断开本地等待、让显卡白白把这一条跑完
    const cancelGatewayTask = () => {
        void fetch(`${gateway}/v1/videos/${task.id}/cancel`, { method: "POST", keepalive: true }).catch(() => undefined);
    };
    if (signal) {
        if (signal.aborted) cancelGatewayTask();
        else signal.addEventListener("abort", cancelGatewayTask, { once: true });
    }

    let state: { status?: string; progress?: number; steps?: { step: number; total: number }; preview?: { url?: string }; error?: { message?: string } } = {};
    try {
        for (;;) {
            if (signal?.aborted) throw cancelledError();
            await sleep(2500, signal);
            const poll = await fetch(`${gateway}/v1/videos/${task.id}`, { signal });
            if (!poll.ok) throw new Error(`查任务失败：${await readError(poll)}`);
            state = await poll.json();
            if (signal?.aborted) throw cancelledError();
            if (state.status === "failed" || state.status === "cancelled") {
                throw new Error(state.error?.message || "生成失败");
            }
            const raw = Number(state.progress) || 0;
            const ratio = raw > 1 ? raw / 100 : raw;
            // 步进进度优先取网关的实时步数（ComfyUI progress_state），比任务级 progress 平滑
            const steps = state.steps?.total ? state.steps : null;
            const stepRatio = steps ? Math.min(1, Math.max(0, (Number(steps.step) || 0) / steps.total)) : ratio;
            const detail = steps ? `第 ${Number(steps.step) || 0}/${steps.total} 步` : "采样中";
            const previewUrl = state.preview?.url
                ? /^https?:\/\//i.test(state.preview.url)
                    ? state.preview.url
                    : `${gateway}${state.preview.url}`
                : undefined;
            onProgress?.({ stage: "run", percent: 0.08 + Math.min(0.86, stepRatio * 0.86), detail: `${detail} · ${Math.round(stepRatio * 100)}%`, preview: previewUrl });
            if (state.status === "completed") break;
        }
    } finally {
        signal?.removeEventListener("abort", cancelGatewayTask);
    }

    onProgress?.({ stage: "download", percent: 0.94, detail: "取成片" });
    const content = await fetch(`${gateway}/v1/videos/${task.id}/content`, { signal });
    if (!content.ok) throw new Error(`取成片失败：${await readError(content)}`);
    const blob = await content.blob();
    if (!blob.size) throw new Error("成片是空的");
    if (signal?.aborted) throw cancelledError();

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
        prevClipIndex,
    };
}
