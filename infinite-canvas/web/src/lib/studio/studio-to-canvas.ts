// 出词 → 画布：把一段的六段式正文和本段参考图直接铺成一组可跑的视频节点。
// 只做「摆好」，不自动开跑；参数、时长、参考图顺序都留给人改。
import { createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { resolveImageUrl } from "@/services/image-storage";
import { resolveMediaUrl } from "@/services/file-storage";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import type { StudioEntity, StudioShot } from "@/types/studio";

export type SendToCanvasResult = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    videoNodeId: string;
    pictures: number;
    audios: number;
    dropped: string[];
    /** 本镜 latent 保存号（0 = 没填，走工作流默认） */
    clipIndex: number;
    /** 本镜读取的上一镜衔接号（0 = 不接上一镜） */
    prevClipIndex: number;
};

/**
 * 把正文里的引用按「有图 / 没图」重编号。
 * 约定：<Subject N> 用 <Picture N>，两者同号；没图的 Subject 连同它的定义行一起删。
 * <Audio N> 只有在「对应的人还在 + 真的挂了本地音色文件」时才留下，否则就是声明了音色却没有音频，一并删掉。
 */
export function rebindReferences(text: string, keepSubject: boolean[], voiceOk?: boolean[]) {
    const mapping = new Map<number, number>();
    let next = 0;
    keepSubject.forEach((alive, index) => {
        if (!alive) return;
        next += 1;
        mapping.set(index + 1, next);
    });

    const dropped: string[] = [];
    const keptLines: string[] = [];
    for (const raw of text.split("\n")) {
        const line = raw.trimEnd();
        const subjectHead = /^<Subject (\d+)>/.exec(line.trim());
        if (subjectHead && !keepSubject[Number(subjectHead[1]) - 1]) {
            dropped.push(`Subject ${subjectHead[1]}`);
            continue;
        }
        const audioHead = /^<Audio (\d+)>/.exec(line.trim());
        if (audioHead) {
            const owner = /\(S(\d+)\)/.exec(line);
            const idx = owner ? Number(owner[1]) - 1 : -1;
            const keepAudio = owner && keepSubject[idx] && (!voiceOk || voiceOk[idx]);
            if (!keepAudio) {
                dropped.push(`Audio ${audioHead[1]}`);
                continue;
            }
        }
        keptLines.push(line);
    }

    let out = keptLines.join("\n");
    out = out.replace(/<(Subject|Picture) (\d+)>/g, (all, kind: string, no: string) => {
        const mapped = mapping.get(Number(no));
        return mapped ? `<${kind} ${mapped}>` : "";
    });
    out = out.replace(/\(S(\d+)\)/g, (all, no: string) => {
        const mapped = mapping.get(Number(no));
        return mapped ? `(S${mapped})` : all;
    });
    out = out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return { text: out, dropped: [...new Set(dropped)] };
}

/** 本次出词绑定的卡，顺序就是 Subject 1..N 的顺序（裁决在 studio-roster） */
import { orderedShotEntities, shotEntityMatchIssues } from "./studio-roster";
import { stripEntityBlocks } from "./entity-mentions";
export { orderedShotEntities, shotEntityMatchIssues };

export async function sendShotToCanvas(input: {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    shot: StudioShot;
    entities: StudioEntity[];
    text: string;
    videoModel?: string;
    seconds?: string;
    /** 上一段（全剧相邻那一段）。同场才预填衔接号，换场留空，按新场景第一镜起头 */
    prevShot?: { no: string; sceneIndex?: number; continues?: boolean } | null;
}): Promise<SendToCanvasResult> {
    const { nodes, connections, shot, entities, text, videoModel } = input;
    const ordered = orderedShotEntities(shot, entities);
    if (!ordered.length) throw new Error("这一段没绑到任何设定卡，先回设定页确认卡片，再重出一次词。");

    // <Picture 1> 必须是场景。场景卡没绑上/没图时如果照常送，正文会把人物四视图当成 LOCATION，
    // 视频就会乱跳、像快进；这里直接拦住，给能修的指引。
    const sceneCard = ordered[0]?.kind === "scene" ? ordered[0] : ordered.find((entity) => entity.kind === "scene");
    if (!sceneCard) throw new Error("这一段没绑到场景卡——先回设定页确认场景卡在，再重出/重绑本段。");
    if (!sceneCard.coverImage) throw new Error(`场景卡「${sceneCard.name}」还没有图——空镜图是 <Picture 1>（LOCATION）的参考，缺了它会拿人物四视图顶位，视频会乱跳像快进；先去设定页给场景卡出图，再送画布。`);
    if (ordered[0]?.kind !== "scene") {
        ordered.unshift(...ordered.splice(ordered.indexOf(sceneCard), 1));
    }

    const keepSubject = ordered.map((entity) => Boolean(entity.coverImage));
    if (!keepSubject.some(Boolean)) throw new Error("这一段绑的卡都还没有图，先去设定页出图。");

    // 正文对号：这段有几张有图的卡，subject_definitions 就该有几号主体；只有 LOCATION 一号 = 人物没占号，
    // H3 抓不到人物参考图、只能瞎画（看着就像快进/乱跳）。先拦住让人重出词。
    const subjectDefCount = new Set([...String(text || "").matchAll(/^\s*<Subject\s+(\d+)>/gm)].map((m) => m[1]));
    if (ordered.length > 1 && subjectDefCount.size < ordered.length) {
        throw new Error(
            `正文只定义了 ${subjectDefCount.size} 个主体（${subjectDefCount.size === 1 ? "只有场景 LOCATION" : `Subject 1–${subjectDefCount.size}`}），这一段有 ${ordered.length} 张参考图（${ordered.map((entity) => entity.name).join("、")}）——人物没占 <Subject N> 号，H3 抓不到他的参考图；先点「出词（本段）」重出正文再送画布。`,
        );
    }

    // 身份对号：正文每一号主体都要点到一张设定卡（名字/别名）；对不上直接拦住，
    // 不再拿库内第一张同类卡静默顶位——否则正文写老人、参考图挂壮汉，错配一路带到出片。
    const matchIssues = shotEntityMatchIssues(shot, entities);
    if (matchIssues.length) throw new Error(matchIssues.join("\n"));


    // 音色文件是否就位：有 voiceKey 才算，提示词里对应的 <Audio N> 才保留
    const voiceOk = ordered.map((entity) => Boolean(entity.voiceKey));

    // 正文里若混进了卡片块（【人物·阿星】…），在这里再切一次：送出去的提示词只能是六段式本体
    const { text: prompt, dropped } = rebindReferences(stripEntityBlocks(text), keepSubject, voiceOk);
    const pictures = keepSubject.filter(Boolean).length;

    // 落在现有内容右侧，别盖住已有节点
    const baseX = nodes.length ? nodes.reduce((max, node) => Math.max(max, node.position.x + node.width), 0) + 140 : 80;
    const baseY = nodes.length ? Math.min(...nodes.map((node) => node.position.y)) : 80;

    const nextNodes = [...nodes];
    const nextConnections = [...connections];
    const references: string[] = [];
    const imageNodeIds: string[] = [];
    const audioNodeIds: string[] = [];

    let cursorY = baseY;
    let widestImage = 340;
    for (let index = 0; index < ordered.length; index += 1) {
        const entity = ordered[index];
        if (!keepSubject[index] || !entity.coverImage) continue;
        const url = await resolveImageUrl(entity.coverImage, "");
        const node = createCanvasNode(
            CanvasNodeType.Image,
            { x: 0, y: 0 },
            {
                content: url,
                storageKey: entity.coverImage,
                status: "success",
                mimeType: "image/png",
            },
            { remember: false },
        );
        node.title = entity.name;
        node.position = { x: baseX, y: cursorY };
        cursorY += node.height + 28;
        widestImage = Math.max(widestImage, node.width);
        nextNodes.push(node);
        imageNodeIds.push(node.id);
        references.push(entity.coverImage);
    }

    // 本地配音跟参考图一样铺成音频节点，连到视频节点；没绑音色的角色不铺空节点
    let audios = 0;
    for (let index = 0; index < ordered.length; index += 1) {
        const entity = ordered[index];
        if (!entity.voiceKey) continue;
        const audioUrl = await resolveMediaUrl(entity.voiceKey, "");
        if (!audioUrl) continue;
        const audioNode = createCanvasNode(
            CanvasNodeType.Audio,
            { x: 0, y: 0 },
            {
                content: audioUrl,
                storageKey: entity.voiceKey,
                status: "success",
                mimeType: "audio/mpeg",
            },
            { remember: false },
        );
        audioNode.title = `${entity.name}·配音`;
        audioNode.position = { x: baseX, y: cursorY };
        cursorY += audioNode.height + 28;
        widestImage = Math.max(widestImage, audioNode.width);
        nextNodes.push(audioNode);
        audioNodeIds.push(audioNode.id);
        audios += 1;
    }

    // 本镜 latent 存哪一号、上一镜读哪一号，在送画布时就填好，
    // 免得画布上每次都用工作流默认的「读 1 存 1」，段段互相覆盖、串味。
    // 号段与直出同一套映射（100 + 段号），两条路跑出来的片段能互相接上。
    const segNo = Number(String(shot.no || "").replace(/\D/g, "")) || 0;
    const clipIndex = segNo ? 100 + (segNo % 100) : 0;
    const prevNo = Number(String(input.prevShot?.no || "").replace(/\D/g, "")) || 0;
    const prevScene = Number(input.prevShot?.sceneIndex ?? 0);
    const curScene = Number(shot.sceneIndex) || 0;
    const continues = input.prevShot?.continues ?? (!!prevNo && (prevScene > 0 && curScene > 0 ? prevScene === curScene : true));
    const prevClipIndex = continues ? 100 + (prevNo % 100) : 0;
    const nodeParams: Record<string, unknown> = {};
    if (clipIndex) nodeParams["502.clip_index"] = clipIndex;
    if (prevClipIndex) nodeParams["503.clip_index"] = prevClipIndex;

    const videoNode = createCanvasNode(
        CanvasNodeType.Video,
        { x: 0, y: 0 },
        {
            generationMode: "video",
            model: videoModel || undefined,
            prompt,
            status: "idle",
            seconds: input.seconds || "5",
            references,
            // 关掉「按卡名自动带卡片内容」：正文里的名字会触发整卡拼进提示词，H3 会被资料淹掉
            entityAutoRefs: false,
            ...(Object.keys(nodeParams).length ? { params: nodeParams } : {}),
        },
        { remember: false },
    );
    videoNode.title = `${shot.no} ${shot.title || ""}`.trim();
    videoNode.position = { x: baseX + widestImage + 160, y: baseY };
    nextNodes.push(videoNode);

    for (const imageNodeId of imageNodeIds) {
        nextConnections.push({ id: `ref-${imageNodeId}-${videoNode.id}`, fromNodeId: imageNodeId, toNodeId: videoNode.id });
    }
    for (const audioNodeId of audioNodeIds) {
        nextConnections.push({ id: `voice-${audioNodeId}-${videoNode.id}`, fromNodeId: audioNodeId, toNodeId: videoNode.id });
    }

    return { nodes: nextNodes, connections: nextConnections, videoNodeId: videoNode.id, pictures, audios, dropped, clipIndex, prevClipIndex };
}
