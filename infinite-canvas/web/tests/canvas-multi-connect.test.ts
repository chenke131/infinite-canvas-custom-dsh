import { describe, expect, it } from "bun:test";

import { CanvasNodeType, type CanvasConnection, type CanvasNodeData } from "../src/types/canvas";
import { normalizeConnection } from "../src/lib/canvas/canvas-node-geometry";

function makeNode(id: string, type: CanvasNodeType, x = 0, y = 0): CanvasNodeData {
    return {
        id,
        type,
        position: { x, y },
        width: 200,
        height: 240,
        metadata: {},
    } as unknown as CanvasNodeData;
}

describe("框选批量连线", () => {
    it("4 张选中图片节点都能合法连到同一目标节点，且不重复", () => {
        const sources = [0, 1, 2, 3].map((index) => makeNode(`img-${index}`, CanvasNodeType.Image, 0, index * 260));
        const target = makeNode("video-1", CanvasNodeType.Video, 500, 300);
        const nodes = [...sources, target];
        const sourceIds = sources.map((node) => node.id);

        const existing: CanvasConnection[] = [];
        const next = sourceIds.flatMap((sourceId) => {
            const connection = normalizeConnection(sourceId, target.id, nodes, "source");
            if (!connection) return [];
            const exists = existing.some((conn) => conn.fromNodeId === connection.fromNodeId && conn.toNodeId === connection.toNodeId);
            return exists ? [] : [connection];
        });

        expect(next.length).toBe(4);
        expect([...new Set(next.map((connection) => connection.fromNodeId))].sort()).toEqual([...sourceIds].sort());
        expect(next.every((connection) => connection.toNodeId === target.id)).toBe(true);
    });

    it("分组节点不能作为连线目标，批量连线不应把源节点自身当作目标", () => {
        const image = makeNode("img-1", CanvasNodeType.Image);
        const group = makeNode("group-1", CanvasNodeType.Group);
        const nodes = [image, group];
        expect(normalizeConnection(image.id, group.id, nodes, "source")).toBeNull();
        expect(normalizeConnection(image.id, image.id, nodes, "source")).toBeNull();
    });
});
