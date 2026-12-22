/**
 * 判据漂移守卫
 *
 * 架构（B 方案落地后）：
 *   SKILL 源包（人读正本） ←→ h3-rules.ts（唯一可执行源） → 闸门函数（import 常量）
 *   本测试守两道口：
 *     1. SKILL 判据 ↔ 规则清单一致——改了 SKILL 忘改规则清单就 fail。
 *     2. 闸门源码不得再硬编码这些判据字面量——防止有人把值写回闸门、重新造出双源。
 *
 * 边界：
 * - 只读 SKILL 源包判据表，不加载 index.json（那是小节索引，不是判据本体）。
 * - 源包定位走 scripts/skill-sources.mjs：env → 外部正本 → 项目快照。
 *   三处都找不到时直接 fail（不再静默跳过），并提示如何恢复。
 */
import { expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { resolveSkillSources, formatMissing } from "../scripts/skill-sources.mjs";
import {
    CONTINUE_LEAD,
    TIME_MAX_END,
    TIME_MIN_LAST,
    TIME_MIN_SHOT,
    MAX_SHOTS_PER_SEGMENT,
    timecode,
    validateRules,
} from "../src/lib/studio/h3-rules";

const WEB = path.resolve(import.meta.dir, "..");
// 与构建脚本共用同一个解析器：H3_MANGA_SRC → 外部正本(~/.workbuddy/...) → 项目快照 skills-src/h3-manga
const sources = resolveSkillSources();
const SKILL_ROOT = sources.manga.dir ?? "";
const JUDGE_33 = path.join(SKILL_ROOT, "豆包交付给buddy_总纲与闸门卷", "33_六段式闸门检查表.txt");
const SKELETON = path.join(SKILL_ROOT, "豆包交付给buddy_分镜提示词卷", "01_H3多参考提示词骨架.md");
const PROMPT_CHECK = path.join(WEB, "src", "lib", "studio", "prompt-check.ts");
const BOARD = path.join(WEB, "src", "lib", "studio", "studio-board.ts");
const STORYBOARD = path.join(WEB, "src", "lib", "studio", "storyboard.ts");

function read(rel: string): string | null {
    try {
        return fs.readFileSync(rel, "utf8");
    } catch {
        return null;
    }
}

/** 从判据文本取值，取不到返回 null（区分「规则不存在」与「值不同」） */
function pick(text: string | null, re: RegExp): string | null {
    if (!text) return null;
    const m = text.match(re);
    return m ? m[1] : null;
}

/** 两种写法归一到秒：SKILL 的 00:09.600 与规则的 9.6 */
function parseSeconds(t: string | null): number | null {
    if (!t) return null;
    const m = t.match(/^(\d{2}):(\d{2})\.(\d+)$/);
    if (!m) return Number(t);
    return Number(m[1]) * 60 + Number(m[2]) + Number(m[3]) / 1000;
}

const skill33 = read(JUDGE_33);
const skeleton = read(SKELETON);

type Rule = {
    name: string;
    skill: string | null;       // SKILL 判据表原文值
    rules: number;              // 规则清单里的可执行值
    constName: string;          // 报错里指明改哪个常量
    normalize?: (v: string | null) => number | string | null;
};

const rules: Rule[] = [
    { name: "末镜最短秒数", skill: pick(skill33, /末镜不短于\s*([\d.]+)\s*秒/), rules: TIME_MIN_LAST, constName: "h3-rules.ts 的 TIME_MIN_LAST" },
    { name: "单镜最短秒数", skill: pick(skill33, /各镜不短于\s*([\d.]+)\s*秒/), rules: TIME_MIN_SHOT, constName: "h3-rules.ts 的 TIME_MIN_SHOT" },
    { name: "末点上限", skill: pick(skill33, /不晚于\s*(\d{2}:\d{2}\.[\d]+)/), rules: TIME_MAX_END, constName: "h3-rules.ts 的 TIME_MAX_END", normalize: parseSeconds },
    { name: "续接段时间轴起点", skill: pick(skill33, /续接上一段从\s*([\d.]+)\s*起/), rules: CONTINUE_LEAD, constName: "h3-rules.ts 的 CONTINUE_LEAD" },
    { name: "段内最多镜数", skill: pick(skeleton, /最多\s*(\d+)\s*镜/), rules: MAX_SHOTS_PER_SEGMENT, constName: "h3-rules.ts 的 MAX_SHOTS_PER_SEGMENT" },
];

test("规则清单自洽：常量间的约束成立", () => {
    const issues = validateRules();
    expect(issues, `规则清单自洽失败：${issues.join("；")}`).toEqual([]);
});

test("SKILL 源包可达性：判据表存在才能做漂移守卫", () => {
    // 不再「找不到就静默跳过」：跳过等于守卫失效，换环境后没人知道它在偷懒。
    if (!sources.manga.dir) {
        throw new Error(
            `找不到 h3-manga 判据源，漂移守卫无法比对：\n${formatMissing([sources.manga])}\n` +
                `请设置 H3_MANGA_SRC，或运行 npm run skills:snapshot 生成项目快照。`,
        );
    }
    expect(skill33).not.toBeNull();
    expect(skeleton).not.toBeNull();
});

test("判据表本身含全部被守卫的数值", () => {
    for (const r of rules) {
        expect(r.skill, `SKILL 判据表里找不到「${r.name}」的判据，守卫规则已过期`).not.toBeNull();
    }
});

test("SKILL 判据 ↔ 规则清单逐项一致（漂移即 fail）", () => {
    const drifted: string[] = [];
    for (const r of rules) {
        const a = r.normalize ? r.normalize(r.skill) : r.skill;
        // SKILL 抽出来是字符串、规则清单是数字，统一成数字比较，避免 "1.5" !== 1.5 假阳性
        const numA = a === null ? null : Number(a);
        if (r.skill === null || numA === null) {
            drifted.push(`${r.name}：SKILL 判据表里找不到，守卫规则已过期`);
        } else if (numA !== r.rules) {
            drifted.push(`${r.name}：SKILL=${r.skill}，规则清单=${r.rules}——把 ${r.constName} 改成 ${r.skill}`);
        }
    }
    if (drifted.length) {
        throw new Error(`判据漂移 ${drifted.length} 处：\n  - ${drifted.join("\n  - ")}`);
    }
});

/** 闸门源码里这些判据一旦出现字面量，就是有人把双源写回来了（引用常量名不会命中） */
const HARDCODE_PATTERNS: Array<{ file: string; name: string; re: RegExp }> = [
    { file: "prompt-check.ts", name: "末镜下限", re: /lastSpan\s*<\s*\d/ },
    { file: "prompt-check.ts", name: "单镜下限", re: /\bspan\s*<\s*\d/ },
    { file: "prompt-check.ts", name: "末点上限", re: /Math\.max\(\.\.\.times\)\s*>\s*\d/ },
    { file: "prompt-check.ts", name: "镜数上限", re: /shotMarks\.length\s*>\s*\d+\)/ },
    { file: "studio-board.ts", name: "续接常量", re: /CONTINUE_LEAD\s*=\s*\d/ },
    // 注意：rows.length > 1 是「多镜判定」（一镜到底只能 1 镜），不是镜数上限判据，不收进守卫
    { file: "studio-board.ts", name: "末镜出点上限", re: /last\.end\s*>\s*\d/ },
    { file: "studio-board.ts", name: "末镜下限", re: /last\.end\s*-\s*last\.start\s*<\s*\d/ },
];

test("闸门不得硬编码判据字面量（防止退回双源）", () => {
    const files: Record<string, string | null> = {
        "prompt-check.ts": read(PROMPT_CHECK),
        "studio-board.ts": read(BOARD),
        "storyboard.ts": read(STORYBOARD),
    };
    const leaks: string[] = [];
    for (const p of HARDCODE_PATTERNS) {
        const text = files[p.file];
        if (text && p.re.test(text)) leaks.push(`${p.file}: ${p.name}`);
    }
    if (leaks.length) {
        throw new Error(`闸门里出现硬编码判据（应引用 h3-rules）：\n  - ${leaks.join("\n  - ")}`);
    }
});

test("规则值能格式化成 SKILL 判据表写法", () => {
    expect(timecode(TIME_MAX_END)).toBe("00:09.600");
});
