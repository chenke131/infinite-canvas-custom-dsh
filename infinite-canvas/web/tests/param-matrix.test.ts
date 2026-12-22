import { expect, test } from "bun:test";

import { diffParams, flattenParams, isDiffering, snapshotParams, unionParamKeys, unflattenParams, type ParamSnapshot } from "../src/lib/studio/param-matrix";

const snap = (id: string, params: Record<string, string>): ParamSnapshot => ({ id, label: id, createdAt: "", params });

test("拍平嵌套参数并忽略空值，同值同串", () => {
    const flat = flattenParams({ model: "h3", seed: "123", empty: "", nested: { cfg: 1, list: ["a", "b"] } });
    expect(flat.model).toBe("h3");
    expect(flat.seed).toBe("123");
    expect(flat.empty).toBeUndefined();
    expect(flat["nested.cfg"]).toBe("1");
    expect(flat["nested.list"]).toBe('["a","b"]');
});

test("三处参数合并成一张快照表", () => {
    const flat = snapshotParams([{ model: "h3-video" }, { size: "1080x1920", seed: "9" }, { steps: 20, cfg: 1 }]);
    expect(flat.model).toBe("h3-video");
    expect(flat.size).toBe("1080x1920");
    expect(flat.steps).toBe("20");
    expect(flat.cfg).toBe("1");
});

test("并集参数名稳定排序，缺席值算差异", () => {
    const a = snap("a", { seed: "1", cfg: "1" });
    const b = snap("b", { seed: "2", steps: "20" });
    expect(unionParamKeys([a, b])).toEqual(["cfg", "seed", "steps"]);
    expect(isDiffering([a, b], "seed")).toBe(true);
    expect(isDiffering([a, b], "cfg")).toBe(true); // b 缺席：1 vs 空
    expect(isDiffering([a, a], "seed")).toBe(false);
    expect(diffParams(a, b)).toEqual(["cfg", "seed", "steps"]);
});

test("按前缀还原参数，用于采用时写回", () => {
    const flat = snapshotParams([{ overrides: { size: "1080x1920", seed: "9" }, params: { steps: 20 } }]);
    expect(unflattenParams(flat, "overrides")).toEqual({ size: "1080x1920", seed: "9" });
    expect(unflattenParams(flat, "params")).toEqual({ steps: "20" });
});
