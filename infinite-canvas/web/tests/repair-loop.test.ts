import { expect, test } from "bun:test";
import { repairBoard } from "../src/lib/studio/storyboard";

const board = [
    "段 S01 ｜ 段界：换场硬切 ｜ 段内：段内硬切 ｜ 本段时长：9.6s",
    "空间基准：门在东墙；进门右手是折叠小桌、离门两步；摊车靠北墙、离门三步",
    "",
    "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
    "|---|---|---|---|---|---|---|---|",
    "| 1 | 0.0–3.2s | 中近景 机位在门内侧朝摊车 | 固定 | 摊车前空无一人 | 摊主抬眼看向客人 | — | S1 |",
    "| 2 | 3.2–6.4s | 近景 机位在摊车正前朝摊主 | 固定 | 摊主抬眼 | 摊主抬眼，嘴角动了一下 | — | S1 |",
    "| 3 | 6.4–9.6s | 强调角度 机位在案板上方朝案板 | 固定 | 案板油亮 | 摊主把刮板搁回台沿 | — | S1 |",
].join("\n");

const input = {
    shot: { id: "t1", no: "S01", title: "巷口", sceneIndex: 1, text: "", board, entityIds: [], entityNames: [] },
    script: "第一场 巷口饼摊 白昼",
    entities: [],
    style: "写实",
    index: 0,
    board,
} as never;

const withReplies = (replies: string[]) => {
    let calls = 0;
    return {
        calls: () => calls,
        deps: {
            skillText: "排镜技能（桩）",
            ask: async () => {
                const next = replies[Math.min(calls, replies.length - 1)];
                calls += 1;
                return next ?? "";
            },
        },
    };
};

test("纠错：模型按改动清单交一格，一轮就清零", async () => {
    const stub = withReplies(['===PATCH===\n[{"row":"1","col":"景别与机位","value":"中景 机位在门内侧朝摊车"}]\n===END===']);
    const result = await repairBoard(
        { baseUrl: "x", apiKey: "x", model: "x" } as never,
        { ...(input as object), deps: stub.deps } as never,
    );
    expect(result.remaining).toEqual([]);
    expect(result.board).toContain("| 1 | 0.0–3.2s | 中景 机位在门内侧朝摊车 |");
    expect(stub.calls()).toBe(1);
});

test("纠错：模型仍交整张表时走整表兜底，也能一轮清零", async () => {
    const fixed = board.replace("中近景 机位在门内侧朝摊车", "中景 机位在门内侧朝摊车");
    const stub = withReplies([`===BOARD===\n${fixed}\n===END===`]);
    const result = await repairBoard(
        { baseUrl: "x", apiKey: "x", model: "x" } as never,
        { ...(input as object), deps: stub.deps } as never,
    );
    expect(result.remaining).toEqual([]);
    expect(result.board).toContain("中景 机位在门内侧朝摊车");
    expect(stub.calls()).toBe(1);
});

test("纠错：模型交回和现文一样时如实报原样退回，不假装改过", async () => {
    const stub = withReplies(['===PATCH===\n[{"row":"1","col":"景别与机位","value":"中近景 机位在门内侧朝摊车"}]\n===END===']);
    const result = await repairBoard(
        { baseUrl: "x", apiKey: "x", model: "x" } as never,
        { ...(input as object), deps: stub.deps } as never,
    );
    expect(result.reason).toBe("unchanged");
    expect(result.board).toBe(board);
    expect(result.remaining.length).toBe(1);
});

test("出词纠错：带上一版正文与问题清单回灌，让模型只修这几条", async () => {
    const { buildWriteUser } = await import("../src/lib/studio/storyboard");
    const user = buildWriteUser({
        shot: input.shot,
        script: input.script,
        entities: [],
        style: "写实",
        index: 0,
        board: input.board,
        fix: { previous: "上一版正文……", issues: ["第 1 镜与第 2 镜景别都是「近景」"] },
    });
    expect(user).toContain("纠错重出");
    expect(user).toContain("景别都是「近景」");
    expect(user).toContain("上一版正文");
});


test("表级回改：表本身过关但正文报了时间／主体问题，仍带线索回改表", async () => {
    const stub = withReplies([
        '===PATCH===\n[{"row":"3","col":"动作链","value":"摊主把刮板搁回台沿，退半步站定"}]\n===END===',
    ]);
    const result = await repairBoard(
        { baseUrl: "x", apiKey: "x", model: "x" } as never,
        {
            ...(input as object),
            board: board.replace("中近景 机位", "中景 机位"),
            extra: ["最后一个时间点晚于 00:09.600，H3 会吃掉收尾（回 A11 时间）"],
            deps: stub.deps,
        } as never,
    );
    expect(stub.calls()).toBe(1);
    expect(result.remaining).toEqual([]);
    expect(result.board).toContain("退半步站定");
});
