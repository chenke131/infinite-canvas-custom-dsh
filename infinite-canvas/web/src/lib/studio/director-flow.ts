/**
 * 导演助理流程引擎：按 SKILL 包自带的 manifest.json 驱动步骤、题材与闸门。
 * 前端不认识具体包名与文件数量，换包只改 manifest。
 */
import type { AiConfig } from "@/stores/use-config-store";
import { dialogueShotIssues } from "./h3-rules";
import { requestTextModel } from "./studio-extract";

/** 单段生成总长：有效 10s，多给 2s 覆盖衔接帧（H3 提示词模版） */
export const SEGMENT_OUTPUT_SECONDS = 12;

export type DirectorGate = { id: string; label: string; kind: "check" | "manual" };
export type DirectorStep = {
    id: string;
    label: string;
    stage: string;
    hint: string;
    pack?: string;
    files?: string[];
    instruction?: string;
    gate?: boolean;
    /** review = 人工定稿步骤：不调模型，只把编剧稿放进可编辑框，保存后写回正文并锁定给导演读 */
    /** chat = 多轮共创步骤：把整段会话历史发给模型，模型提问后停住等用户回复，终稿（MASTER_SCRIPT）才写入正文 */
    mode?: "text" | "assets" | "generate" | "review" | "chat";
};
export type DirectorPreset = { id: string; label: string; hint: string; core: string; extra: string[] };
export type DirectorManifest = {
    version: number;
    name: string;
    description: string;
    steps: DirectorStep[];
    presets: DirectorPreset[];
    gates: DirectorGate[];
};

export type GateResult = { id: string; label: string; kind: "check" | "manual"; ok: boolean; detail: string };

const ROOT = "/director-suite/";
const fileCache = new Map<string, string>();

export async function loadDirectorManifest(): Promise<DirectorManifest> {
    const res = await fetch(`${ROOT}manifest.json`, { cache: "no-store" });
    if (!res.ok) throw new Error("读不到导演助理流程清单 manifest.json");
    return (await res.json()) as DirectorManifest;
}

export async function loadDirectorFile(path: string): Promise<string> {
    const hit = fileCache.get(path);
    if (hit !== undefined) return hit;
    const res = await fetch(`${ROOT}${path.split("/").map(encodeURIComponent).join("/")}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`读不到 SKILL 文件：${path}`);
    const text = await res.text();
    fileCache.set(path, text);
    return text;
}

/** 按当前步骤与题材组合，装载对应 SKILL 正文并拼成系统提示词 */
export async function buildDirectorSystem(
    manifest: DirectorManifest,
    step: DirectorStep,
    preset: DirectorPreset,
): Promise<string> {
    const paths: string[] = [];
    if (step.id === "direct") {
        paths.push(`${preset.core}/SKILL.md`, ...preset.extra);
    } else {
        paths.push(...(step.files || []));
    }
    const parts: string[] = [step.instruction || ""];
    for (const path of paths) {
        const body = await loadDirectorFile(path);
        parts.push(`===== SKILL 判据：${path} =====\n${body}`);
    }
    return parts.filter(Boolean).join("\n\n");
}

/** 执行当前步骤；上一步输出作为输入传入 */
export async function runDirectorStep(
    config: AiConfig,
    manifest: DirectorManifest,
    step: DirectorStep,
    preset: DirectorPreset,
    input: string,
    onDelta?: (text: string) => void,
): Promise<string> {
    const system = await buildDirectorSystem(manifest, step, preset);
    const user = input.trim()
        ? `【本步输入】\n${input.trim()}\n\n请按上面的判据执行「${step.label}」，只输出正文。`
        : `请按上面的判据执行「${step.label}」，只输出正文。`;
    return await requestTextModel(config, [{ role: "system", content: system }, { role: "user", content: user }], onDelta);
}

export type DirectorChatMessage = { role: "user" | "assistant"; content: string };

/**
 * 编剧共创（多轮）：系统提示词 + 整段会话历史一次发给模型。
 * 一轮只推进一阶：模型提问 / 梗概 / 纯台词后停住，用户回复触发下一轮；会话原样落盘，刷新可续。
 */
export async function runDirectorChat(
    config: AiConfig,
    manifest: DirectorManifest,
    step: DirectorStep,
    preset: DirectorPreset,
    history: DirectorChatMessage[],
    onDelta?: (text: string) => void,
): Promise<string> {
    const system = await buildDirectorSystem(manifest, step, preset);
    return await requestTextModel(config, [{ role: "system", content: system }, ...history], onDelta);
}

const SECTIONS = ["subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music"];
const T2VA = SECTIONS.filter((s) => s !== "subject_definitions" && s !== "summary" && s !== "retention_analysis");
const SEGMENT_SPLIT = /^={3,}\s*SEGMENT\s+\d+\s*={3,}\s*$/gim;
/** 模板自身规定的固定表述，不按否定词误报（retention_analysis 音频行模板原句 / 约束固定句） */
const ALLOWED_NEGATIVE = /original signal not copied|nobody looks into the lens|(?:without|not) copying the original signal/gi;

function splitSegments(text: string): string[] {
    const parts = text.split(SEGMENT_SPLIT).map((s) => s.trim()).filter(Boolean);
    return parts.length ? parts : [text.trim()];
}

function segmentMaxTime(body: string): number {
    const values: number[] = [];
    for (const m of body.matchAll(/\[\s*\d+\s*[–\-~]\s*(\d+)\s*s\s*\]/gi)) values.push(Number(m[1]));
    for (const m of body.matchAll(/At\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3})/g)) values.push(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000);
    for (const m of body.matchAll(/At\s+(\d{2}):(\d{2})\.(\d{3})/g)) values.push(Number(m[1]) * 60 + Number(m[2]) + Number(m[3]) / 1000);
    return Math.max(0, ...values);
}

/** 定位到某字符所在镜与时间块（供报错指到原文哪一处） */
function placeInShot(body: string, index: number): string {
    const before = body.slice(0, index);
    let shot = "";
    for (const m of before.matchAll(/\[Shot\s+(\d+)\]/g)) shot = `[Shot ${m[1]}]`;
    let time = "";
    for (const m of before.matchAll(/\[\s*(\d+)\s*[–\-~]\s*(\d+)\s*s\s*\]/gi)) time = `[${m[1]}–${m[2]}s]`;
    for (const m of before.matchAll(/\bAt\s+\d{2}:\d{2}\.\d{3}/g)) time = m[0];
    return [shot, time].filter(Boolean).join(" ");
}

function issueDetail(okDetail: string, problems: string[], cap = 30): string {
    if (!problems.length) return okDetail;
    const lines = problems.slice(0, cap).map((p) => `· ${p}`);
    if (problems.length > cap) lines.push(`…另 ${problems.length - cap} 处未展开（先修以上）`);
    return `${problems.length} 处待修：\n${lines.join("\n")}`;
}

/** 机械可修的项：只做确定性的台词标点归一，不改语义、不动台词文字与镜号 */
export function autoFixMechanical(text: string): string {
    return text.replace(/<d>([\s\S]*?)<\/d>/g, (_, inner: string) => {
        const raw = inner.trim();
        const tagMatch = raw.match(/^\[([^\]]*)\]\s*/);
        const tag = tagMatch && tagMatch[1].trim() ? `[${tagMatch[1].trim()}]` : "[Chinese]";
        let spoken = (tagMatch ? raw.slice(tagMatch[0].length) : raw).trim();
        // 问号 / 感叹号 / 半角 ?! . → 全角句号（疑问与感叹语气由标签外神态词承担）
        spoken = spoken
            .replace(/[?？!！]/g, "。")
            .replace(/\.{2,}/g, "……")
            .replace(/\./g, "。")
            .replace(/。{2,}/g, "。")
            .replace(/\s+/g, "")
            .replace(/^。+/, "");
        if (spoken.endsWith("…")) spoken += "。";
        if (!spoken.endsWith("。")) spoken += "。";
        return `<d>${tag}${spoken}</d>`;
    });
}

/** AI 返修：把未通过项逐条喂回编译模型，只修未通过项，其余逐字保留 */
export async function repairDirectorText(
    config: AiConfig,
    manifest: DirectorManifest,
    text: string,
    results: GateResult[],
    onDelta?: (text: string) => void,
): Promise<string> {
    const step = manifest.steps.find((s) => s.id === "compile") || manifest.steps.find((s) => (s.files?.length || 0) > 0);
    const preset = manifest.presets[0];
    if (!step || !preset) throw new Error("清单里没有可用的编译步骤，无法调用返修");
    const system = await buildDirectorSystem(manifest, step, preset);
    const fails = results.filter((g) => g.kind === "check" && !g.ok);
    const user = [
        "【待返修全文】",
        text.trim(),
        "",
        "【未通过项（逐条按规则修正）】",
        ...fails.map((g) => `- ${g.label}\n${g.detail}`),
        "",
        "【返修硬要求】",
        "1. 只输出修正后的完整全文（保留全部段与 ===== SEGMENT N ===== 分隔），不要解释、不要省略、不要只给改动处。",
        "2. 修叠话：同一镜或同一时间块里的多句台词按发言轮次拆成新的 [Shot N]（N>1 必须带 At 00:XX.XXX, the shot cuts to…），每镜只留一位说话人开口，其余角色只写表情反应动作。",
        "3. 修否定词：改成正面列举画面里有什么；不写 no / not / without / avoid 等否定词。",
        "4. 保留已通过的内容与台词原意、人物、参考号，不新增或删改角色与编号，不改变段数。",
    ].join("\n");
    return await requestTextModel(config, [{ role: "system", content: system }, { role: "user", content: user }], onDelta);
}

/** 机械闸门：逐段检出模板硬约束；人工项由界面勾选 */
export function checkDirectorGate(
    manifest: DirectorManifest,
    text: string,
    manual: Record<string, boolean>,
): GateResult[] {
    const segments = splitSegments(text);

    /* 一、六段：缺哪段 / 哪两段顺序反了（逐段定位） */
    const sixProblems: string[] = [];
    segments.forEach((body, si) => {
        const sixPos = SECTIONS.map((s) => body.indexOf(`${s}:`));
        const present = SECTIONS.map((s, i) => ({ s, p: sixPos[i] })).filter((x) => x.p >= 0);
        const t2vaPos = T2VA.map((s) => body.indexOf(`${s}:`));
        const t2vaOk = body.indexOf("integrated_multimodal_description:") >= 0 && t2vaPos.every((p) => p >= 0);
        const sixOk = present.length === SECTIONS.length && present.every((x, i) => i === 0 || x.p > present[i - 1].p);
        if (sixOk || t2vaOk) return;
        const missing = SECTIONS.filter((s) => body.indexOf(`${s}:`) < 0);
        if (missing.length) {
            sixProblems.push(`段${si + 1} 缺段名：${missing.join("、")}`);
            return;
        }
        for (let i = 1; i < present.length; i += 1) {
            if (present[i].p < present[i - 1].p) {
                sixProblems.push(`段${si + 1} 段序错：${present[i].s} 排在了 ${present[i - 1].s} 前面（固定顺序 ${SECTIONS.join(" → ")}）`);
                break;
            }
        }
    });

    /* 二、台词：逐句标出段/镜/时间块 + 原文片段 + 具体哪条标点不合规 */
    const dialogueProblems: string[] = [];
    let dialogueCount = 0;
    segments.forEach((body, si) => {
        for (const m of body.matchAll(/<d>([\s\S]*?)<\/d>/g)) {
            dialogueCount += 1;
            const raw = m[1].trim();
            const reasons: string[] = [];
            if (!raw.startsWith("[Chinese]")) reasons.push("句首缺 [Chinese] 标签");
            const spoken = raw.replace(/^\[[^\]]*\]\s*/, "").trim();
            if (/？/.test(spoken)) reasons.push("含问号「？」→ 改全角「。」，疑问语气挪到标签外神态词");
            if (/！/.test(spoken)) reasons.push("含感叹号「！」→ 改全角「。」");
            if (/[?!]/.test(spoken)) reasons.push("含半角 ? / ! → 改全角「。」");
            if (/\./.test(spoken)) reasons.push("含半角句点「.」→ 改全角「。」");
            if (spoken && !spoken.endsWith("。")) reasons.push(`句末是「${spoken.slice(-2)}」不是全角「。」`);
            if (!reasons.length) continue;
            const shown = spoken.length > 18 ? `${spoken.slice(0, 18)}…` : spoken || raw;
            const where = [`段${si + 1}`, placeInShot(body, m.index ?? 0) || "段首"].join(" ");
            dialogueProblems.push(`${where}：台词「${shown}」——${reasons.join("；")}`);
        }
    });

    /* 三、正面陈述：逐处标出段/镜/时间块 + 否定词 + 上下文（模板固定句已豁免） */
    const negativeProblems: string[] = [];
    segments.forEach((body, si) => {
        const masked = body.replace(ALLOWED_NEGATIVE, (m) => " ".repeat(m.length));
        for (const m of masked.matchAll(/\b(no|not|without|avoid)\b/gi)) {
            const at = m.index ?? 0;
            const ctx = body.slice(Math.max(0, at - 28), Math.min(body.length, at + m[0].length + 28)).replace(/\s+/g, " ");
            const where = [`段${si + 1}`, placeInShot(body, at) || "段首"].join(" ");
            negativeProblems.push(`${where}：否定词「${m[0]}」→ 改成正面列举画面里有什么 ｜ 上下文：…${ctx}…`);
        }
    });

    /* 四、镜头时间戳：标出段/镜与出问题的原文行 */
    const badShots: string[] = [];
    segments.forEach((body, si) => {
        for (const m of body.matchAll(/\[Shot\s+(\d+)\]([^\n]*)/g)) {
            const n = Number(m[1]);
            const rest = m[2].split(/\[Shot\s+\d+\]/)[0];
            const snippet = rest.trim().slice(0, 48);
            if (n === 1) {
                if (/At\s+\d/.test(rest)) badShots.push(`段${si + 1} [Shot 1] 不应带时间戳｜原文：${snippet}…`);
            } else if (!/At\s+00:\d{2}\.\d{3}/.test(rest) || /At\s+\d{2}:\d{2}:\d{2}\./.test(rest)) {
                badShots.push(`段${si + 1} [Shot ${n}] 时间戳须为 At 00:XX.XXX｜原文：${snippet}…`);
            }
        }
    });

    const times = segments.map(segmentMaxTime);
    const over = times.map((t, i) => ({ t, i })).filter((x) => x.t > 15);

    /* 五、对手戏叠话：段/镜/时间块已由 dialogueShotIssues 逐条定位 */
    const dialogueIssues = dialogueShotIssues(text);
    const mechanical: Record<string, { ok: boolean; detail: string }> = {
        "six-section": {
            ok: sixProblems.length === 0,
            detail: issueDetail(`共 ${segments.length} 段，每段六段齐全且顺序正确`, sixProblems),
        },
        "dialogue-punct": {
            ok: dialogueProblems.length === 0,
            detail: issueDetail(dialogueCount ? `${dialogueCount} 句台词标签与标点合规` : "无台词", dialogueProblems, 40),
        },
        positive: {
            ok: negativeProblems.length === 0,
            detail: issueDetail("无否定词", negativeProblems, 25),
        },
        "shot-time": {
            ok: badShots.length === 0,
            detail: issueDetail("各段镜头时间戳合规", badShots),
        },
        "dialogue-shot": {
            ok: dialogueIssues.length === 0,
            detail: issueDetail("对手戏分镜与台词时间块合规", dialogueIssues),
        },
        duration: {
            ok: over.length === 0,
            detail: over.length
                ? `第 ${over.map((x) => x.i + 1).join("、")} 段达 ${over.map((x) => `${x.t.toFixed(1)}s`).join(" / ")}，超过单段 15s 上限，须按 10s 内容 / 12s 生成总长分段`
                : `共 ${segments.length} 段，各段最大切点 ${times.map((t) => `${t.toFixed(1)}s`).join(" / ")}（上限 15s）`,
        },
    };

    return manifest.gates.map((g) => {
        if (g.kind === "manual") return { ...g, ok: Boolean(manual[g.id]), detail: manual[g.id] ? "已人工确认" : "待人工确认" };
        // 未实现的检查项一律按未通过处理：清单新增了闸门但页面还是旧脚本时，不能显示绿勾
        const r = mechanical[g.id] || { ok: false, detail: `未找到闸门「${g.id}」的检查规则——不视为通过；若刚更新请强制刷新页面` };
        return { ...g, ...r };
    });
}
