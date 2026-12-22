import { expect, test } from "bun:test";

import { auditStoryboard } from "../src/lib/studio/studio-audit";
import type { StudioEntity, StudioScene, StudioShot } from "../src/types/studio";

const shot = (id: string, no: string, patch: Partial<StudioShot> = {}): StudioShot => ({
    id,
    no,
    duration: 10.125,
    text: "",
    entityIds: [],
    status: "planned",
    ...patch,
});

test("体检：有表有正文且过闸的段得满分，缺表缺正文的段记阻断并降级", () => {
    const report = auditStoryboard({
        shots: [
            shot("s1", "S01", { board: "", text: "" }),
            shot("s2", "S02", { board: "", text: "" }),
        ],
        entities: [] as StudioEntity[],
        scenes: [] as StudioScene[],
    });
    expect(report.total).toBe(2);
    expect(report.passed).toBe(0);
    expect(report.score).toBeLessThan(100);
    const s01 = report.shots.find((item) => item.no === "S01")!;
    expect(s01.stage).toBe("empty");
    expect(s01.issues.some((issue) => issue.severity === "blocker" && issue.message.includes("没有分镜表"))).toBe(true);
    expect(s01.issues.some((issue) => issue.layer === "board")).toBe(true);
    expect(report.issues.length).toBe(2); // 两段各报一条「没有分镜表」；没表就不再重复报缺正文
});

test("体检：正文出现 4 镜快进被归到 prompt 阻断层并给出重出建议", () => {
    const text = [
        "subject_definitions:",
        "<Subject 1> is the LOCATION in <Picture 1>: alley.",
        "",
        "detailed_description:",
        "[Shot 1] Wide shot, the stall is empty.",
        "[Shot 2] At 00:03.200, close-up of the vendor's hands.",
        "[Shot 3] At 00:06.400, high-angle shot over the griddle.",
        "[Shot 4] At 00:09.600, wide shot, the vendor stands still. Closing freeze: he stands still.",
        "",
        "overall_soundscape: quiet alley ambience.",
        "",
        "non_diegetic_music: none",
        "",
        "summary: He finishes. He stands still.",
    ].join("\n");
    const report = auditStoryboard({
        shots: [shot("s1", "S01", { text, board: "有表占位" })],
        entities: [] as StudioEntity[],
        scenes: [] as StudioScene[],
    });
    const fast = report.issues.find((issue) => issue.message.includes("4 个 [Shot]"));
    expect(fast).toBeDefined();
    expect(fast!.layer).toBe("prompt");
    expect(fast!.severity).toBe("blocker");
    expect(fast!.suggestion).toContain("分镜表");
    expect(report.shots[0].score).toBeLessThan(100);
});

test("体检：空剧集给满分，不误报", () => {
    const report = auditStoryboard({ shots: [], entities: [], scenes: [] });
    expect(report.score).toBe(100);
    expect(report.total).toBe(0);
    expect(report.issues).toEqual([]);
});
