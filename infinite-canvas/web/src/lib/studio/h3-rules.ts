/**
 * H3 六段式判据——机器可读的唯一可执行源（single source of truth）
 *
 * 为什么要有这份文件：
 *   以前同一条判据存两份——SKILL 源包（写给人/模型看）和闸门 TS 里的硬编码数字。
 *   改一处忘另一处就静默漂移，表现为「规则改了但时好时坏、反复提同一个问题」。
 *   现在闸门判据、报错文案、提示词文案统一从本文件取值；SKILL 源包仍是人读的正本，
 *   由 tests/skill-rule-drift.test.ts 守卫两者一致（漂移即 fail）。
 *
 * 纪律：
 *   1. 改判据只改这里，然后同步 SKILL 源包对应表（路径见下），最后跑守卫测试确认一致。
 *   2. 报错文案/提示词里的数字一律用本文件的常量或 timecode() 插值，不许再写字面量——
 *      否则改了判据、文案还停在旧值，用户看到的报错会自相矛盾。
 *   3. 任何闸门模块都不许再硬编码这些数值。

 * SKILL 正本位置（由 scripts/skill-sources.mjs 解析：H3_MANGA_SRC → 外部正本 → 项目快照 web/skills-src/h3-manga）：
 *   33_六段式闸门检查表.txt — 时间戳四项判据
 *   01_H3多参考提示词骨架.md — 镜数上限、续接起点
 */

/** 段容器：243 帧 / 24fps ≈ 10.125 秒（H3 一次生成的物理容器） */
export const SEGMENT_FRAMES = 243;
export const SEGMENT_SECONDS = 10.125;

/** 末点时间点上限（秒）——SKILL 33「最后时间点不晚于 00:09.600」 */
export const TIME_MAX_END = 9.6;
/** 单个 shot 最短秒数——SKILL 33「各镜不短于 1.2 秒」 */
export const TIME_MIN_SHOT = 1.2;
/** 末镜最短秒数——SKILL 33「末镜不短于 1.5 秒」（收束定格要留时间看清） */
export const TIME_MIN_LAST = 1.5;
/** 续接段时间轴起点：内扣上一段 24 帧（≈0.917s），切点在这个基数上顺延 */
export const CONTINUE_LEAD = 0.917;
export const CONTINUE_FRAMES = 24;
/** 一段最多镜数（台词扳机／动作爆发／对手反应三个关键拍） */
export const MAX_SHOTS_PER_SEGMENT = 3;

/** 末镜出点容差：> 9.6 + 0.05 才报，避开 9.6 边界的浮点抖动 */
export const END_TOLERANCE = 0.05;
export const END_LIMIT_WITH_TOLERANCE = TIME_MAX_END + END_TOLERANCE; // 9.65
/** 分镜表首镜起点对齐容差 / 相邻镜接点容差 */
export const LEAD_TOLERANCE = 0.12;
export const CUT_TOLERANCE = 0.15;
/** 重排时间时单镜默认跨度 */
export const MIN_SHOT_FILL = TIME_MIN_SHOT;

/** 秒 → mm:ss.SSS，报错文案/提示词复用，避免文案里写死 00:09.600 */
export function timecode(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    const ms = Math.round((seconds - Math.floor(seconds)) * 1000);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

/**
 * 规则清单自检：判据之间必须自洽，构建期就该发现，不等运行时。
 */
export function validateRules(): string[] {
    const issues: string[] = [];
    if (SEGMENT_SECONDS <= TIME_MAX_END) issues.push("容器秒数必须大于末点上限");
    if (TIME_MAX_END <= TIME_MIN_SHOT || TIME_MAX_END <= TIME_MIN_LAST) issues.push("末点上限必须大于单镜/末镜下限");
    if (CONTINUE_LEAD <= 0 || CONTINUE_LEAD >= TIME_MAX_END) issues.push("续接起点必须落在 (0, 末点上限) 之间");
    if (CONTINUE_LEAD + TIME_MIN_SHOT >= TIME_MAX_END) issues.push("续接起点 + 单镜下限超过末点，段内排不下两镜");
    if (END_TOLERANCE <= 0 || END_LIMIT_WITH_TOLERANCE <= TIME_MAX_END) issues.push("末点容差必须为正");
    return issues;
}
