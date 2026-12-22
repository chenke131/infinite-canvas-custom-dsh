import { nanoid } from "nanoid";

import { createEntities, extractByModel, requestTextModel, splitScenes } from "@/lib/studio/studio-extract";
import {
    planSegments,
    shotsFromPlan,
    SEGMENT_SECONDS,
    tailOf,
    writeSegment,
} from "@/lib/studio/storyboard";
import type { StudioEntity, StudioScene, StudioShot, StudioSkill } from "@/types/studio";
import type { AiConfig } from "@/stores/use-config-store";

/* ------------------------------------------------------------------ */
/* 一、原创剧本                                                        */
/* ------------------------------------------------------------------ */

/** 剧本篇幅参考：按场说话（约每分钟 1.5 场，每场 200–450 字），不掺机器容器换算 */
export function scriptCharBudget(minutes: number) {
    const scenes = Math.max(2, Math.round(Math.max(1, minutes) * 1.5));
    return { scenes, min: scenes * 200, max: scenes * 450 };
}

export function buildScriptSystem(params: { minutes: number; genre?: string; style?: string }) {
    const minutes = Math.max(1, params.minutes);
    const scenes = scriptCharBudget(minutes).scenes;
    return `你是短片编剧。用户只给一句灵感，你要写出一部**能被逐段拆开拍的短剧本**。

【输出格式 · 违反任何一条下游就切不了场】
1. 每场第一行只写场次头：「分场N：地点，时间。」N 从 1 起、连续、不跳号。
2. 场次内只允许两种行：
   · 动作行：第三人称现在时，只写镜头拍得到的东西（人做什么、物件怎么动、光怎么变）。
   · 台词行：「角色名：台词」，冒号用全角，台词不加引号、不写在括号里。
3. 全篇禁止出现：旁白、字幕、内心独白、"他想起""他知道""他明白"这类心理句、比喻句、"第一个镜头/特写/切/镜头推近"这类导演标注、人物表、大纲、创作说明、任何加粗或 Markdown 标记。
4. 只输出剧本本身，不要开场白和总结。

【篇幅 · 由戏的密度决定，不按机器换算】
全片目标 ${minutes} 分钟。这个数字只决定"写多少场戏"，不决定每一场怎么写：
· 约 **${scenes} 场**，是规模参考不是硬指标——戏够就多写两场，戏薄就少写一场。
· 每场正文净字数 **200–450 字**：低于 200 撑不起一次价值转变，高于 450 就是在写小说。
· 每场台词行不超过该场行数的四成，每句最多 20 字。
写超了不许砍戏：戏写足了，多出来的部分下游拆段时按实际时长算给你，是延长片长还是删戏由用户定。你负责把戏写对，不负责把格子填满。
写少了就是戏不够：在已有场次里补可见动作与过程，不许另开新场凑字数。

【台词怎么写】
- 角色不许替编剧解释处境、身份、关系。像"这是我们祖上守了三代的规矩""我是你父亲"这种把信息一次说全的句子，删掉。
- 信息压进动作和停顿：该说的留在动作里，说出口的越少越好。
- 一句话最多 20 字，长台词拆成两句，中间插一个动作。
- 台词行不得超过该场总行数的四成：写三行动作才许写一行台词。整场只剩对话的，回去补动作。
- 禁止"喂""嗯""哦""好""行"这类没有信息也不改变关系的应答；禁止把"……"当台词。
- 禁止连续四行都是台词：来回问答之间必须插一个动作行（谁的手在做什么、谁往哪看了一眼、什么声音停了）。

【角色命名】
- 每个有台词或有关键动作的人，都必须有一个具体可称呼的名字或称谓（如"老周""李敏""送货的小马"）。
- 禁止用"女人""男人""年轻人""老人""司机"这类泛指当角色名，下游挂不了人物卡。
- 全篇同一人只用一个名字，不改称呼。

【每场要有什么】
- 每场必须有一次价值转变：人物处境、两人关系、或谁知道了什么，至少变一项。三项都没变的场删掉，不要留着当"生活质感"。
- 用可见动作承担信息：能演的绝不写成台词，能拍的绝不写成心理。

【结尾】
不许总结、不许点题、不许用台词把主题说出来。把主题压到最后一个动作或最后一个画面里，写完就停。

${params.genre ? `【片型】${params.genre}\n` : ""}${params.style ? `【影像风格】${params.style}\n` : ""}`;
}

export async function writeOriginalScript(
    config: AiConfig,
    params: { idea: string; minutes: number; genre?: string; style?: string },
    onDelta?: (text: string) => void,
): Promise<string> {
    // 灵感留空 = 让它自己定题材，不用自己想题目也能跑
    const idea =
        params.idea.trim() ||
        "你自己定题材：中国小城、普通人、一件不大但改变两人关系的事。不许写说明书式开场，直接进场景。";
    const system = buildScriptSystem(params);
    const user = `灵感：${idea}\n\n按上面的格式和要求写剧本，只输出剧本。`;
    const raw = await requestTextModel(
        config,
        [
            { role: "system", content: system },
            { role: "user", content: user },
        ],
        onDelta,
    );
    let text = cleanScript(raw);
    const budget = scriptCharBudget(params.minutes);
    const expect = { minutes: params.minutes, maxChars: budget.max };
    let bad = scriptIssues(text, expect);
    if (bad.length) {
        // 一轮重写：台词密度、泛指角色名、超字数，重跑一次通常能修掉
        const retry = await requestTextModel(config, [
            { role: "system", content: system },
            { role: "user", content: `${user}\n\n【上一稿的错，必须改掉】${bad.join("；")}。重写一遍，格式照旧，只输出剧本正文。` },
        ]);
        const second = cleanScript(retry);
        if (second.length > 200) text = second;
        bad = scriptIssues(text, expect);
    }
    // 仍超字数：让模型做一次纯压缩（只删不加）。这是"一场写成小说"的文体修，不是为对齐机器格子
    const chars = bodyChars(text);
    if (chars > expect.maxChars * 1.15) {
        const squeezed = cleanScript(
            await requestTextModel(
                config,
                [
                    {
                        role: "system",
                        content: `你是剪辑师。剧本篇幅超了，把它压到 ${expect.maxChars} 字以内（现在 ${chars} 字，要砍掉约 ${chars - expect.maxChars} 字）。

只许删，不许加、不许改写已有动作。删的顺序：先删没有信息也不改变关系的应答、再删重复动作、再删可有可无的过场、最后合并同类场次。
场次头「分场N：地点，时间。」保留，场次号重排成连续的。
动作最值钱，最后才动；台词里交代信息的最先删。
这是篇幅问题，不是时长问题：价值转变、转折、承重物件、人物一个都不许删。
只输出压好的剧本正文，不要说明。`,
                    },
                    { role: "user", content: text },
                ],
                onDelta,
            ),
        );
        if (squeezed.length > 200 && bodyChars(squeezed) < chars) text = squeezed;
    }
    if (!/分场\s*\d/.test(text) && !/第\s*\d+\s*场/.test(text)) {
        throw new Error("模型没按「分场N：地点，时间。」的格式输出，切不了场。重跑一次即可。");
    }
    return text;
}

/** 泛指角色名：下游挂不了人物卡，必须重写 */
const GENERIC_ROLE = /^(女人|男人|年轻人|老人|老太太|老头|司机|护士|警察|民警|店员|老板|服务员|医生|保安|小孩|孩子|屋里的人|门外的人|门里的人|对面的人|旁边的人|那个人|有人|众人|对方|陌生人|电话那头)\s*[：:]/;

/** 剧本硬伤自检：台词太密、泛指角色名、空台词 */
export function bodyChars(text: string) {
    return text.replace(/分场\s*\d+[^\n]*/g, "").replace(/\s/g, "").length;
}

export function scriptIssues(text: string, expect?: { minutes?: number; maxChars?: number }): string[] {
    const issues: string[] = [];
    const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
    const dialogue = lines.filter((line) => /^[\u4e00-\u9fa5A-Za-z0-9·]{1,8}\s*[：:]\s*\S/.test(line) || /^[\u4e00-\u9fa5A-Za-z0-9·]{1,8}\s*[：:]\s*……/.test(line));
    if (lines.length >= 12 && dialogue.length / lines.length > 0.45) {
        issues.push(`台词行占 ${Math.round((dialogue.length / lines.length) * 100)}%，超过四成，全是对话没有动作`);
    }
    const names = [...new Set(dialogue.map((line) => (line.match(/^([^：:]{1,8})\s*[：:]/) || [])[1]).filter(Boolean))];
    const generic = names.filter((name) => GENERIC_ROLE.test(`${name}：`));
    if (generic.length) issues.push(`出现泛指角色名「${generic.join("、")}」，改成具体名字或称谓`);
    if (/[：:]\s*……\s*$/.test(dialogue.join("\n"))) issues.push("有「……」当台词的空句，删掉或写成真台词");
    if (expect?.maxChars) {
        const chars = bodyChars(text);
        const max = expect.maxChars;
        if (chars > max) {
            const over = chars - max;
            issues.push(
                `正文 ${chars} 字，比 ${expect.minutes ? `${expect.minutes} 分钟` : "目标片长"}的篇幅参考（${max} 字）多约 ${over} 字，说明有场次被写成了小说`
                + `——删重复动作与交代性描写，不要删价值转变、转折和人物。`,
            );
        }
    }
    return issues;
}

/** 去掉代码围栏、开场白、Markdown 加粗，只留剧本正文 */
function cleanScript(raw: string) {
    let text = String(raw || "").trim();
    text = text.replace(/^```[a-zA-Z]*\s*\n?/, "").replace(/\n?```\s*$/, "");
    text = text.replace(/\*\*/g, "").replace(/^\s*#{1,6}\s*/gm, "");
    const at = text.search(/分场\s*\d|第\s*\d+\s*场/);
    if (at > 0) text = text.slice(at);
    return text.trim();
}

/* ------------------------------------------------------------------ */
/* 二、全流程                                                          */
/* ------------------------------------------------------------------ */

export type LegStatus = "pending" | "running" | "done" | "failed";

export type Leg = {
    key: "script" | "scenes" | "entities" | "plan" | "write";
    label: string;
    status: LegStatus;
    detail?: string;
};

export type AutopilotParams = {
    idea: string;
    minutes: number;
    genre?: string;
    style?: string;
    /** 出词跑几段（默认 2，剩下的用户自己在分镜页批量出） */
    writeCount?: number;
    /** 沿用已有设定卡（不清空） */
    keepEntities?: boolean;
};

export type AutopilotResult = {
    script: string;
    scenes: StudioScene[];
    entities: StudioEntity[];
    shots: StudioShot[];
    style: string;
    logs: string[];
    /** 是否在旧设定卡基础上追加（false = 换新剧本，旧卡清掉） */
    keepEntities: boolean;
};

export type AutopilotHooks = {
    onLeg?: (legs: Leg[]) => void;
    onStream?: (text: string) => void;
    onLog?: (line: string) => void;
};

/**
 * 灵感 → 剧本 → 切场 → 设定卡 → 拆段 → 出词。
 *
 * 每一步都把结果攒在内存里，最后一次性交给调用方落盘；
 * 中途失败会抛出带步骤名的错误，已完成的步骤不会被丢弃（错误对象上带 partial）。
 */
export async function runAutopilot(
    config: AiConfig,
    params: AutopilotParams,
    skill: StudioSkill,
    hooks: AutopilotHooks = {},
): Promise<AutopilotResult> {
    const logs: string[] = [];
    const legs: Leg[] = [
        { key: "script", label: "写剧本", status: "pending" },
        { key: "scenes", label: "切场次", status: "pending" },
        { key: "entities", label: "提取设定卡", status: "pending" },
        { key: "plan", label: "拆成 10.125 秒段", status: "pending" },
        { key: "write", label: "出第 1 段词", status: "pending" },
    ];
    const emit = () => hooks.onLeg?.(legs.map((item) => ({ ...item })));
    const log = (line: string) => {
        logs.push(line);
        hooks.onLog?.(line);
    };
    const set = (key: Leg["key"], status: LegStatus, detail?: string) => {
        const leg = legs.find((item) => item.key === key);
        if (!leg) return;
        leg.status = status;
        if (detail !== undefined) leg.detail = detail;
        emit();
    };

    const partial: AutopilotResult = {
        script: "",
        scenes: [],
        entities: [],
        shots: [],
        style: params.style || "电影级写实",
        logs,
        keepEntities: Boolean(params.keepEntities),
    };

    emit();

    // 1) 剧本
    set("script", "running");
    try {
        partial.script = await writeOriginalScript(config, params, hooks.onStream);
        set("script", "done", `${partial.script.length} 字`);
        log(`剧本 ${partial.script.length} 字`);
    } catch (error) {
        set("script", "failed", errText(error));
        throw withPartial(error, partial);
    }

    // 2) 切场
    set("scenes", "running");
    try {
        partial.scenes = splitScenes(partial.script, skill);
        if (!partial.scenes.length) throw new Error("切不出场次：剧本里没有「分场N」或「第N场」标题");
        set("scenes", "done", `${partial.scenes.length} 场`);
        log(`切出 ${partial.scenes.length} 场`);
    } catch (error) {
        set("scenes", "failed", errText(error));
        throw withPartial(error, partial);
    }

    // 3) 设定卡
    set("entities", "running");
    try {
        const extracted = await extractByModel(config, partial.script, { skill, onDelta: hooks.onStream });
        partial.entities = createEntities(extracted.entities);
        partial.style = params.style || extracted.style;
        const counts = { character: 0, scene: 0, prop: 0 };
        for (const item of partial.entities) counts[item.kind] += 1;
        const detail = `人物 ${counts.character} · 场景 ${counts.scene} · 道具 ${counts.prop}`;
        set("entities", "done", detail);
        log(`设定卡 ${partial.entities.length} 张（${detail}）${extracted.modelError ? `｜模型不通，已降级规则：${extracted.modelError}` : ""}`);
        if (!partial.entities.length) {
            throw new Error("一张设定卡都没提取到，出词会缺 <Subject N>。请先在「设定」页手动建卡再拆段");
        }
    } catch (error) {
        set("entities", "failed", errText(error));
        throw withPartial(error, partial);
    }

    // 4) 拆段
    set("plan", "running");
    try {
        const plan = await planSegments(
            config,
            { script: partial.script, scenes: partial.scenes, entities: partial.entities },
            hooks.onStream,
        );
        partial.shots = shotsFromPlan(plan.segments, partial.scenes, 1);
        const seconds = Math.round(partial.shots.length * SEGMENT_SECONDS);
        const target = Math.max(1, Math.round((params.minutes * 60) / SEGMENT_SECONDS));
        set("plan", "done", `${partial.shots.length} 段 ≈ ${fmtSeconds(seconds)}`);
        log(`拆出 ${partial.shots.length} 段，合计 ${fmtSeconds(seconds)}`);
        // 对账：内容量与目标片长不一致时只报告，不替用户砍戏
        if (partial.shots.length > Math.round(target * 1.3)) {
            log(
                `对账：按内容实际要 ${partial.shots.length} 段 ≈ ${fmtSeconds(seconds)}，超出设定的 ${params.minutes} 分钟`
                + `（≈${target} 段 ≈ ${fmtSeconds(Math.round(target * SEGMENT_SECONDS))}）。这是戏的量，不是错误——`
                + `要按 ${params.minutes} 分钟出片，得你自己决定删哪场；要保住戏，就把片长改成实际时长。程序不替你砍。`,
            );
        }
    } catch (error) {
        set("plan", "failed", errText(error));
        throw withPartial(error, partial);
    }

    // 5) 出词
    const want = Math.min(Math.max(1, params.writeCount ?? 2), partial.shots.length);
    set("write", "running");
    let written = 0;
    const failures: string[] = [];
    for (let i = 0; i < want; i += 1) {
        const shot = partial.shots[i];
        const scene = partial.scenes.find((item) => item.index === shot.sceneIndex);
        const prevTail = i > 0 ? tailOf(partial.shots[i - 1]) : "";
        const prevBoard = i > 0 && partial.shots[i - 1].sceneIndex === shot.sceneIndex ? partial.shots[i - 1].board || "" : "";
        try {
            const result = await writeSegment(
                config,
                {
                    shot,
                    script: partial.script,
                    scene,
                    entities: partial.entities,
                    prevTail,
                    prevBoard,
                    style: partial.style,
                    index: i,
                },
                hooks.onStream,
            );
            partial.shots[i] = {
                ...shot,
                text: result.prompt,
                board: result.board,
                entityIds: result.entityIds,
                status: "written",
            };
            written += 1;
            log(`${shot.no} 出词完成（${result.prompt.length} 字符）`);
        } catch (error) {
            failures.push(`${shot.no}：${errText(error)}`);
        }
    }
    if (!written) {
        set("write", "failed", failures[0] || "全部失败");
        throw withPartial(new Error(`出词全部失败：${failures.join("；")}`), partial);
    }
    set("write", "done", `${written}/${want} 段${failures.length ? `，失败 ${failures.length}` : ""}`);
    if (failures.length) log(`出词失败：${failures.join("；")}`);

    return partial;
}

function fmtSeconds(seconds: number) {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return m ? `${m} 分 ${s} 秒` : `${s} 秒`;
}

function errText(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

export type AutopilotError = Error & { partial?: AutopilotResult };

function withPartial(error: unknown, partial: AutopilotResult): AutopilotError {
    const wrapped: AutopilotError = error instanceof Error ? error : new Error(String(error));
    wrapped.partial = partial;
    return wrapped;
}

/** 把一次全流程的结果并进现有 studio 数据（设定卡可选保留旧的） */
export function mergeAutopilot(
    prev: { script: string; entities: StudioEntity[]; shots: StudioShot[] },
    result: AutopilotResult,
    options: { keepEntities?: boolean } = {},
) {
    const base = options.keepEntities ? prev.entities : [];
    const exist = new Set(base.map((item) => `${item.kind}:${item.name}`));
    const incoming = result.entities.filter((item) => !exist.has(`${item.kind}:${item.name}`));
    return {
        script: result.script,
        scenes: result.scenes,
        style: result.style,
        entities: [...base, ...incoming],
        shots: result.shots,
    };
}

/** 给 UI 用：把段表写成一行中文进度 */
export function shotLine(shot: StudioShot) {
    return `${shot.no}｜第 ${shot.sceneIndex} 场｜${shot.title || "（未命名）"}`;
}

export function newSceneId() {
    return nanoid();
}
