import { describe, expect, it } from "bun:test";

import {
    createDirector3DCamera,
    createDirector3DElement,
    createDirector3DState,
    normalizeDirector3DState,
    updateDirector3DCamera,
    updateDirector3DElement,
    DIRECTOR3D_ASPECT_SIZES,
    DIRECTOR3D_NODE_TYPE,
} from "../src/lib/canvas/director3d";

describe("3D 导演台状态与操作", () => {
    it("默认包含主机位与俯拍机位、16:9 比例", () => {
        const state = createDirector3DState();
        expect(DIRECTOR3D_NODE_TYPE).toBe("director3d");
        expect(state.cameras.length).toBe(2);
        expect(state.activeCameraId).toBe(state.cameras[0].id);
        expect(state.aspectRatio).toBe("16:9");
        expect(state.elements.length).toBe(0);
    });

    it("规范化旧/脏数据并保留有效机位与元素", () => {
        const state = normalizeDirector3DState({
            elements: [createDirector3DElement("human", 0)],
            cameras: [createDirector3DCamera(0)],
            activeCameraId: "missing",
            aspectRatio: "9:16",
        });
        expect(state.elements.length).toBe(1);
        expect(state.cameras.length).toBe(1);
        expect(state.activeCameraId).toBe(state.cameras[0].id);
        expect(state.aspectRatio).toBe("9:16");
        expect(DIRECTOR3D_ASPECT_SIZES[state.aspectRatio].width).toBe(720);
    });

    it("更新单个元素与机位不影响其他项", () => {
        const a = createDirector3DElement("human", 0);
        const b = createDirector3DElement("box", 1);
        const camA = createDirector3DCamera(0);
        const camB = createDirector3DCamera(1);
        const state = { ...createDirector3DState(), elements: [a, b], cameras: [camA, camB] };
        const next = updateDirector3DCamera(updateDirector3DElement(state, a.id, { pose: "sit" }), camA.id, { fov: 60 });
        expect(next.elements[0].pose).toBe("sit");
        expect(next.elements[1].pose).toBe("stand");
        expect(next.cameras[0].fov).toBe(60);
        expect(next.cameras[1].fov).toBe(45);
    });
});
