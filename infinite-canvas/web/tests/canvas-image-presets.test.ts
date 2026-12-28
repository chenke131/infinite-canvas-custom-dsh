import { describe, expect, it } from "bun:test";

import { PRESET_GROUPS } from "../src/components/canvas/canvas-image-presets-popover";

const items = PRESET_GROUPS.flatMap((group) => group.items);
const byId = Object.fromEntries(items.map((item) => [item.id, item]));

describe("图片节点预设", () => {
    it("包含宫格分镜 / 画面推演 / 质感调节三组共 7 项", () => {
        expect(PRESET_GROUPS.map((group) => group.title)).toEqual(["宫格分镜", "画面推演", "质感调节"]);
        expect(items.length).toBe(7);
        for (const item of items) expect(item.prompt.length > 20).toBe(true);
    });

    it("宫格预设输出方形单张", () => {
        for (const id of ["storyboard-25", "storyboard-4", "multi-camera-9"]) {
            expect(byId[id].size).toBe("2048x2048");
            expect(byId[id].count).toBe(1);
            expect(byId[id].apply).toBe("replace");
        }
    });

    it("画面推演保持当前画幅、只出单张；质感调节追加到现有提示词且不改画幅张数", () => {
        for (const id of ["infer-3s", "infer-5s"]) {
            expect(byId[id].size).toBeUndefined();
            expect(byId[id].count).toBe(1);
        }
        for (const id of ["portrait-texture", "cinematic-light"]) {
            expect(byId[id].apply).toBe("append");
            expect(byId[id].size).toBeUndefined();
            expect(byId[id].count).toBeUndefined();
        }
    });

    it("画面推演必须以当前画面为参考，且提示词强制要求可见变化、禁止复刻参考图", () => {
        for (const id of ["infer-3s", "infer-5s"]) {
            expect(byId[id].needsReference).toBe(true);
            expect(byId[id].prompt).toContain("明显可见");
            expect(byId[id].prompt).toContain("不要复刻");
        }
    });
});
