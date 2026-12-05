// 出词 → 画布：把一段的六段式正文和本段参考图直接铺成一组可跑的视频节点。
// 只做「摆好」，不自动开跑；参数、时长、参考图顺序都留给人改。
import { createCanvasNode } from "@/lib/canvas/canvas-node-factory";
import { resolveImageUrl } from "@/services/image-storage";
import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "@/types/canvas";
import type { StudioEntity, StudioShot } from "@/types/studio";

export type SendToCanvasResult = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    videoNodeId: string;
    pictures: number;
    dropped: string[];
};

/**
 * 把正文里的引用按「有图 / 没图」重编号。
 * 约定：<Subject N> 用 <Picture N>，两者同号；没图的 Subject 连同它的定义行一起删。
 * 音频引用这一版一律删掉——还没有音频节点，留着就是空引用。
 */
export function rebindReferences(text: string, keepSubject: boolean[]) {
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
        if (/^<Audio \d+>/.test(line.trim())) {
            dropped.push((line.trim().match(/^<Audio \d+>/)?.[0] || "Audio 1").replace(/[<>]/g, ""));
            continue;
        }
        keptLines.push(line);
    }

    let out = keptLines.join("\n");
    out = out.replace(/<(Subject|Picture) (\d+)>/g, (all, kind: string, no: string) => {
        const mapped = mapping.get(Number(no));
        return mapped ? `<${kind} ${mapped}>` : "";
    });
    out = out.replace(/<Audio \d+>/g, "");
    out = out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return { text: out, dropped: [...new Set(dropped)] };
}

/** 本次出词绑定的卡，顺序就是 Subject 1..N 的顺序（裁决在 studio-roster） */
import { orderedShotEntities } from "./studio-roster";
export { orderedShotEntities };

export async function sendShotToCanvas(input: {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    shot: StudioShot;
    entities: StudioEntity[];
    text: string;
    videoModel?: string;
    seconds?: string;
}): Promise<SendToCanvasResult> {
    const { nodes, connections, shot, entities, text, videoModel } = input;
    const ordered = orderedShotEntities(shot, entities);
    if (!ordered.length) throw new Error("这一段没绑到任何设定卡，先回设定页确认卡片，再重出一次词。");

    const keepSubject = ordered.map((entity) => Boolean(entity.coverImage));
    if (!keepSubject.some(Boolean)) throw new Error("这一段绑的卡都还没有图，先去设定页出图。");

    const { text: prompt, dropped } = rebindReferences(text, keepSubject);
    const pictures = keepSubject.filter(Boolean).length;

    // 落在现有内容右侧，别盖住已有节点
    const baseX = nodes.length ? nodes.reduce((max, node) => Math.max(max, node.position.x + node.width), 0) + 140 : 80;
    const baseY = nodes.length ? Math.min(...nodes.map((node) => node.position.y)) : 80;

    const nextNodes = [...nodes];
    const nextConnections = [...connections];
    const references: string[] = [];
    const imageNodeIds: string[] = [];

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
        },
        { remember: false },
    );
    videoNode.title = `${shot.no} ${shot.title || ""}`.trim();
    videoNode.position = { x: baseX + widestImage + 160, y: baseY };
    nextNodes.push(videoNode);

    for (const imageNodeId of imageNodeIds) {
        nextConnections.push({ id: `ref-${imageNodeId}-${videoNode.id}`, fromNodeId: imageNodeId, toNodeId: videoNode.id });
    }

    return { nodes: nextNodes, connections: nextConnections, videoNodeId: videoNode.id, pictures, dropped };
}
