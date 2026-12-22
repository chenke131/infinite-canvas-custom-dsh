// 剧本 → 段表 → 分镜表 → 六段式正文。
//
// 口径全部按 H3（L6 段落时长 H3-19 + L7 出词 H3-21），不是 H3-34 的 Seedance 口径：
//   · 每段固定 10.125 秒 = 243 帧容器，一段一次生成，段间靠首尾帧 latent 承接
//   · 产物是六段式英文正文（subject_definitions / summary / retention_analysis /
//     detailed_description / overall_soundscape / non_diegetic_music）
//   · 分镜表（三列）只是中间稿，给你看排镜对不对，不进提示词
import { nanoid } from "nanoid";

import { requestTextModel, sanitizeLookStyle, sceneActionItems } from "@/lib/studio/studio-extract";
import { matchSubjects, pickEntities, rosterLine } from "@/lib/studio/studio-roster";
import { stripEntityBlocks } from "@/lib/studio/entity-mentions";
import { loadSkillContext } from "@/lib/studio/skill-loader";
import {
    SEGMENT_FRAMES as RULES_FRAMES,
    SEGMENT_SECONDS as RULES_SECONDS,
    CONTINUE_LEAD,
    TIME_MAX_END,
    TIME_MIN_LAST,
    MAX_SHOTS_PER_SEGMENT,
    timecode,
} from "./h3-rules";
import type { AiConfig } from "@/stores/use-config-store";
import type { StudioEntity, StudioEntityKind, StudioScene, StudioShot } from "@/types/studio";

/** H3 单段标准容器：243 帧 @24fps（值来自规则清单，保留本模块导出名） */
export const SEGMENT_FRAMES = RULES_FRAMES;
export const SEGMENT_SECONDS = RULES_SECONDS;

/** 段表里的一条（还没出词） */
export type SegmentPlan = {
    no: string;
    sceneIndex: number;
    title: string;
    summary: string;
    entities: string[];
    estSeconds?: number;
    /** 本段对应的剧本原文片段，出词时只给这一段 */
    sourceText?: string;
    /** 段卡 10：这一段结束时什么变了 */
    turn?: string;
    /** 段卡 12：那个细节（说不出的话／温度） */
    detail?: string;
};

export type PlanResult = {
    segments: SegmentPlan[];
    note?: string;
};

export type WriteResult = {
    board: string;
    prompt: string;
    entityIds: string[];
    /** 出词机检残留的非致命 issue（回灌一次后仍存在的），供界面提示复查；空数组表示全过 */
    issues?: string[];
};

/* ------------------------------------------------------------------ */
/* 段表：把剧本切成 10.125 秒的段                                        */
/* ------------------------------------------------------------------ */

export const PLAN_SYSTEM = `你是影视短剧的段落拆解师。把剧本拆成 H3 单段容器规格的段落，供逐段生成视频。

【容器规格】
- 每段固定 10.125 秒 = 243 帧。这是硬容器，全片统一，不因内容长短改变。
- 容器不等于内容量：一段里的动作与台词实际占 7.0–9.2 秒（含台词 7.0–8.8 秒）为甜区，余下的秒数用铺垫拍 / 过渡拍 / 收束拍吃掉，不留白。
- 内容不足 6 秒的段说明装错了——应当并进相邻段，不是留 4 秒空白。

【切分规则】
1. 切分单位是动作单元，不是时间。一整套能做完的动作（含它的台词）是最小不可分单位，不许硬切。
2. 动作做完、身体回中的那一瞬是最干净的切点；其次是动作的等值节点。
3. 同一段内不许有两个大位移（完整转身、走向另一处）——一次位移一段。
4. 台词整句进段，不许跨段切句（切了画面口型必错）。
5. 单动作超过 10 秒才允许拆。
6. 段号照新包段表编号：S01、S02、S03…全剧连续，不按场次重新起号，补零到两位以上（旧稿里的 P01 等 P 号一律读作同一段，不另起一套）。
7. 每段必须带段卡两栏：「结束时什么变了」（turn）写这一段结束时什么变了——关系、知情、处境、手上东西，至少一项，不许写"情绪更浓"这种形容；「那个细节」（detail）写这一段最该给特写的那件东西，或那句没说出口的话。这两栏直接喂六段式第一、二段，不许空着。

【时长估法】单拍时长 = max(台词, 动作, 看懂) + 0.5 秒
- 台词：克制 2–3 字/秒，正常 4，争吵 5；前后各留 0.3–0.5 秒气口
- 动作：抬头/回头 0.5–1.5 秒；转身/起身/拿起 1.5–2.5 秒；走几步/穿过画面 2–4 秒
- 看懂（按景别）：特写 1.5–3；近景 2–4；中景 3–5；全景 4–6
各拍相加落在甜区才算装得下；超过 9.2（动作）/ 8.8（含台词）就减一拍或加一段。

只输出一个 JSON 对象，不要 markdown 代码块标记，不要解释文字。
结构：
{"segments":[{"no":"S01","sceneIndex":1,"title":"一句话中文段名","summary":"这段发生什么，中文，40 字内","turn":"结束时什么变了，中文，20 字内","detail":"最该给特写的那件东西或那句没说出口的话","entities":["出场的人物/场景/道具名"],"estSeconds":9.0,"sourceText":"这一段的剧本原文，逐字摘录，不许改写、不许扩写、不许提前写后面的事"}]}

sourceText 是硬要求：每段必须带自己那几十个字的原文。一段只装一个动作单元，装不下就留给下一段。若某段原文超过 120 字，说明这段塞多了，拆开。`;

function describeEntities(entities: StudioEntity[]) {
    if (!entities.length) return "（还没有设定卡）";
    return entities
        .map((item) => {
            const kind = item.kind === "character" ? "人物" : item.kind === "scene" ? "场景" : "道具";
            const alias = item.aliases?.length ? `，英文名 ${item.aliases.join(" / ")}` : "";
            return `- [${kind}] ${item.name}${alias}`;
        })
        .join("\n");
}

function describeScenes(scenes: StudioScene[]) {
    if (!scenes.length) return "（未切分场次）";
    return scenes
        .map((scene) => `第 ${scene.index} 场「${scene.title}」\n${scene.raw.slice(0, 900)}`)
        .join("\n\n");
}

export function buildPlanUser(input: { script: string; scenes: StudioScene[]; entities: StudioEntity[]; startNo?: string }) {
    const { script, scenes, entities, startNo } = input;
    const parts = [
        `【本剧设定卡】\n${describeEntities(entities)}`,
        `【场次与原文】\n${describeScenes(scenes.length ? scenes : [{ id: "0", index: 1, title: "全文", raw: script }])}`,
    ];
    if (startNo) parts.push(`【续拆】从 ${startNo} 开始编号，接在已有段之后。`);
    parts.push("按上面的容器规格拆段，输出 JSON。");
    return parts.join("\n\n");
}

/** 拆段：剧本 → 段表 */
export async function planSegments(
    config: AiConfig,
    input: { script: string; scenes: StudioScene[]; entities: StudioEntity[]; startNo?: string },
    onDelta?: (text: string) => void,
): Promise<PlanResult> {
    // 拆段的判据从 skill 文件来（段落切分、时长界定、拆解总表），JSON 输出契约仍由 PLAN_SYSTEM 兜底
    const plan = await loadSkillContext("shots.plan", { hint: input.script.slice(0, 800) });
    const planSystem = plan ? `${plan.text}\n\n---\n${PLAN_SYSTEM}` : PLAN_SYSTEM;
    const answer = await requestTextModel(
        config,
        [
            { role: "system", content: planSystem },
            { role: "user", content: buildPlanUser(input) },
        ],
        onDelta,
    );
    const parsed = parseJsonLoose(answer) as { segments?: unknown } | null;
    const list = Array.isArray(parsed?.segments) ? parsed.segments : [];
    const segments: SegmentPlan[] = [];
    for (const raw of list) {
        const item = raw as Record<string, unknown>;
        const no = String(item?.no ?? "").trim();
        if (!no) continue;
        segments.push({
            no,
            sceneIndex: Number(item?.sceneIndex ?? 1) || 1,
            title: String(item?.title ?? "").trim() || `第 ${segments.length + 1} 段`,
            summary: String(item?.summary ?? "").trim(),
            entities: Array.isArray(item?.entities) ? item.entities.map((name) => String(name).trim()).filter(Boolean) : [],
            estSeconds: Number(item?.estSeconds) || undefined,
            sourceText: String(item?.sourceText ?? "").trim(),
            turn: String(item?.turn ?? "").trim(),
            detail: String(item?.detail ?? "").trim(),
        });
    }
    if (!segments.length) throw new Error("模型没有返回可用段表（可能没按要求输出 JSON）");
    return { segments };
}

/** 段表 → StudioShot（还没出词，status=planned） */
export function shotsFromPlan(plan: SegmentPlan[], scenes: StudioScene[], startAt = 1): StudioShot[] {
    return plan.map((item, offset) => {
        const scene = scenes.find((entry) => entry.index === item.sceneIndex);
        return {
            id: nanoid(),
            // 续拆时强制连续编号，不让模型从 S01 重新起号
            no: `S${String(startAt + offset).padStart(2, "0")}`,
            sceneId: scene?.id,
            sceneIndex: item.sceneIndex,
            duration: SEGMENT_SECONDS,
            title: item.title,
            text: "",
            board: "",
            entityNames: item.entities,
            sourceText: item.sourceText,
            turn: item.turn,
            detail: item.detail,
            entityIds: [],
            status: "planned" as const,
        };
    });
}

/* ------------------------------------------------------------------ */
/* 出词：单段 → 分镜表 + 六段式正文                                      */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 第一步：排镜。只决定"怎么拍"，不写一个英文字                        */
/* ------------------------------------------------------------------ */

export const SHOOT_SYSTEM = `你是分镜师。只做一件事：把这一段剧本排成镜头——谁在画面哪里、机位在哪、景别多大、镜头怎么动、切不切、每一秒演什么。不写英文，不做六段式，不写可复制提示词。

【规则唯一来源 · 技能包】排镜的写法全按已装载的两份，本节不另立规则：
- 《分镜预写表》——镜号／景别／主体／这一镜干什么／时长五栏、景别只能四档、四条硬规则、对手戏正反打；
- 《H3 多参考提示词骨架》——段界（续接／换场硬切／同场硬切）与段内（一镜到底／段内硬切）怎么分、收束六字段。
本节只补工作台这一层必须多给下游的两类列：① 编译六段式要的时间轴、机位、镜头运动、起幅画面、动作链、台词；② 对账用的主体编号。不许多加列、不许改列名、不许删列。

【表头 · 固定八列】镜｜时间｜景别与机位｜镜头运动｜起幅画面｜动作链｜台词｜主体
- 镜：段内从 1 起，最多 ${MAX_SHOTS_PER_SEGMENT} 镜。镜数按「台词扳机／动作爆发／对手反应」三个关键拍定；缺一个关键拍就是漏镜，全段同一个景别就是没分镜。
- 时间：0.0–${TIME_MAX_END}s，逐镜首尾相接，中间不许有空秒。起点照段界：续接上一段＝时间轴从 ${CONTINUE_LEAD}s 起步（内扣上段 24 帧；首镜进点写 ${CONTINUE_LEAD}，其余切点在这个基数上顺延）；换场硬切／同场硬切＝首镜从 0.0 起。两种都末镜收在 ${TIME_MAX_END} 以内。
- 景别与机位：景别只准写 全景／中景／近景·特写／强调角度 四档，不许写「中近景」「大全景」这类混合词；机位必须挂本场实有陈设（进门左手/右手、靠哪面墙、离门几米），不许写「画面左/右」或「基准墙」。
- 镜头运动：固定／推／拉／摇／移／跟／升降／绕弧，写清方向与幅度。
- 起幅画面：这一镜第一帧看见什么（站位、朝向、手里的东西、光线）。换镜必须整格重写，不许复制上一镜只改数字。起幅只写这一镜在场的人；上一镜在场、本镜已离场的人不许再写进起幅。
- 动作链：把「这一镜干什么」三件事写全——谁做了什么动作（触点／发力方向／支撑重心／位移与结束方式）、对谁说了一句什么、结果是什么。换人先送走：这一镜的在场人物跟上一镜／上一段不同（有人下场、有新人入画），必须写清旧人怎么离场（走出画面哪一侧／退到哪件陈设后／转身进哪扇门／走出画框）、新人从哪入画（推门进来／从画面哪侧走进／从哪件陈设后起身）；离场的人不许再写进末帧收束六字段，不许无动作直接消失或被新人顶位。
- 台词：整句照抄剧本，标说话人（S1／S2），一镜只许一个人说话；同一句台词只写进它实际开口的那一镜，其余镜写 —，不许把同一句抄进两镜（同一段里一句词只能说一次，重复会被念两遍）。
- 主体：这一镜在场的编号，多人写全；只写编号，不写外貌穿着。跟上一镜／上一段不同（有人下场、有新人入画）时，动作链里必须有旧人的离场、新人的入画交代。

【段界 · 表头上方一行】续接上一段／换场硬切／同场硬切 三选一；段内再写 一镜到底 或 段内硬切。
续接＝同场景同机位轴线顺拍；换场＝换空间，机位与光全部重起；同场硬切＝同空间但跳时间/跳机位，不接上一镜 latent。

【交付包装】整份结果用 ===BOARD=== 与 ===END=== 两行包住，中间依次是：镜头数与段界一行、空间基准一行、八列表格、表下的末帧行（收束六字段：站位／视线／手持物／体态／面部／残局）、再一行的读存行。顺序与位置不能挪，缺一行下游就取不到。

只输出这两行之间的内容，不要前言、不要解释、不要英文备注。`;

/* ------------------------------------------------------------------ */
/* 第二步：出词。只做语言编译，镜头已经定了                            */
/* ------------------------------------------------------------------ */

export const WRITE_SYSTEM = `你是 H3 全链路出词层的执行者：把已定稿的中文分镜表编译成六段式英文。分镜表已经定了机位、景别、朝向、镜数、切点与时间分配，你一律照它写，一项都不许改、不许增删镜、不许挪时间点；觉得该多切一刀、该换特写，那是排镜的活，不在这里做。

【规则唯一来源 · 技能包】本节不另立规则，全部写法按技能包照做：
- 《H3 多参考提示词骨架》的「全局规则」「官方六段字段」各节 —— 本层不干什么、六段顺序不许增删；
- 「跨镜状态链（每段首帧、尾帧各带一次）」→「段间接续（续接 vs 硬切）」→「八、续接段的四处差别」→「编译前自检闸门」。
起幅要照抄上一段末帧的机位与景别原词：许抄、不许改、不许省。编译前自检收时间换算、Subject 1 世界方位、起手状态、背景人、左右手、物理结果、运镜英译、生命状态三分。交前按「编译前自检闸门」逐条过。

【交付包装】整份结果用 ===PROMPT=== 与 ===END=== 两行包住，中间按官方六段顺序写：subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music。只输出这两行之间的纯文本，不要表格、不要分镜表、不要前言与解释。`;

/**
 * 排镜 / 出词只该看到「这一镜画得出来」的栏。
 *
 * 三样东西不进这两个提示词：
 *  · 出图提示词 —— 人物卡那条是白底四视图（左侧头肩、右侧三列无头身），场景卡那条是空镜母版，
 *    整段喂进排镜/出词，模型会把「纯白背景/三视图/一台相机一个机位」当镜头内容写进六段式；
 *  · 档案栏 —— 出现段落、成套图档案、色彩纪律不是本镜事实，写了只会挤掉机位与动作
 *    （「剧情物状态档案」不在此列：它是 02 表 ① 区动作链物件的使用前位置与初始状态，排镜/出词必须看到）；
 *  · 同一件事的第二份副本 —— 陈设清单已给全，就不再铺一遍出图提示词里的同一批物件。
 *
 * 取值仍按工作台字段 label（与出图、配音同源），不改名。
 */
const SHOT_CARD_LABELS: Record<StudioEntityKind, string[]> = {
    character: ["性别", "年龄段", "外貌体型", "着装", "随身饰物与物件", "显著特征", "变装"],
    scene: [
        "空间类型",
        "年代地域",
        "尺度与通道",
        "层高墙高",
        "前中后景",
        "地面",
        "基准墙与墙面",
        "边界与出口",
        "陈设清单",
        "陈设秩序",
        "剧情物状态档案",
        "稳定地标",
        "唯一痕迹",
        "器物与织物材质",
        "光源",
        "时间与起手光态",
        "环境染色",
        "光影锚点句",
    ],
    prop: ["唯一识别点", "材质", "尺寸参照", "起手状态", "做旧程度", "归属"],
};

/** 只有排镜需要的两栏：机位与轴线给正反拍/禁区，剧情功能给「这件东西本段怎么被用」 */
const BOARD_EXTRA_LABELS: Record<StudioEntityKind, string[]> = {
    character: [],
    scene: ["机位与轴线"],
    prop: ["剧情功能"],
};

const KIND_WORD: Record<StudioEntityKind, string> = { character: "人物", scene: "场景", prop: "道具" };
const SOURCE_PREFIX = /^\s*(AI设计|原文|用户设定)\s*[:：]\s*/;

function describeCard(entity: StudioEntity, scope: "board" | "write" = "write") {
    const labels = [...SHOT_CARD_LABELS[entity.kind], ...(scope === "board" ? BOARD_EXTRA_LABELS[entity.kind] : [])];
    const lines = [`[${KIND_WORD[entity.kind]}] ${entity.name}`];
    if (entity.aliases?.length) lines.push(`  英文名：${entity.aliases.join(" / ")}`);
    const byLabel = new Map((entity.fields || []).map((field) => [String(field.label || "").trim(), String(field.value || "").trim()]));
    for (const label of labels) {
        const value = (byLabel.get(label) || "").replace(SOURCE_PREFIX, "").trim();
        if (value) lines.push(`  ${label}：${value}`);
    }
    return lines.join("\n");
}

function shotBasics(input: {
    shot: StudioShot;
    script: string;
    scene?: StudioScene;
    prevTail?: string;
    index?: number;
}) {
    const { shot, script, scene, prevTail, index } = input;
    const saveNo = (index ?? 0) + 1;
    const sameScene = Boolean(prevTail);
    return [
        `【本段】段号 ${shot.no}，容器 ${SEGMENT_SECONDS} 秒（${SEGMENT_FRAMES} 帧），时间轴 00:00.0–00:10.0（续接上一段首镜从 ${CONTINUE_LEAD} 起，硬切段从 0 起）`,
        `【段名】${shot.title || ""}`,
        // 段卡 10/12 是六段式第一、二段的直接来源：没有这两行，summary 与 retention 只能靠模型自己猜
        ...[
            shot.turn ? `【段卡 10 · 结束时什么变了】${shot.turn}` : "",
            shot.detail ? `【段卡 12 · 那个细节】${shot.detail}` : "",
        ].filter(Boolean),
        `【所属场次】第 ${shot.sceneIndex ?? 1} 场「${scene?.title || "未标注"}」`,
        `【latent 编号】read ${sameScene ? saveNo - 1 : 0} / save ${saveNo}${sameScene ? "（同场景，接法按段界三选一判续接／同场硬切）" : "（换场景或场景首段，read 0）"}`,
        `【本段剧本原文 · 只排这一段，原文之后的事不许提前排，原文之前的事不许补排】\n${
            shot.sourceText?.trim() || (scene?.raw || script).slice(0, 1200)
        }`,
    ];
}

/** 排镜第一步的用户输入 */
export function buildShootUser(input: {
    shot: StudioShot;
    script: string;
    scene?: StudioScene;
    entities: StudioEntity[];
    prevTail?: string;
    prevBoard?: string;
    index?: number;
}) {
    const parts = shotBasics(input);
    const cards = pickEntities(input.shot, input.entities);
    parts.push(`【本段设定卡 · 只能用卡里已有的人物与道具】\n${cards.map((card) => describeCard(card, "board")).join("\n\n")}`);
    parts.push(
        `【空间基准 · 从场景卡推，不许自己编】场景卡里的「空间类型 / 边界与出口 / 空间关系档案 / 前中后景 / 尺度与通道」是唯一依据。先在表头写一行「空间基准：…」，把本段用得上的陈设逐件定位（进门左手/右手/正对面 + 靠哪面墙 + 离门几米）。这一行定死之后，所有站位、道具位置都从它推；镜与镜之间不许换房间朝向。卡里这几项空着就照参考图推，仍空就写最保守的一种并标明"推定"。`);
    parts.push(`【参考图编号】${rosterLine(cards)} —— <Picture 1> 是空间基准（场景），人物站位从它推，正文会照这个号写，验收也照它核。`);
    if (input.prevTail) {
        parts.push(
            `【上一段末帧（事实）】\n${input.prevTail}\n\n本段与上一段是续接还是硬切、第 1 镜的起幅怎么接，按《H3 多参考提示词骨架》「段间接续」「八、续接段的四处差别」判；本清单只给事实，不给判据。`,
        );
        const prevSubjects = lastShotSubjects(input.prevBoard);
        if (prevSubjects.length) {
            parts.push(
                `【上一段末镜在场】${prevSubjects.join("、")}——本段第 1 镜「主体」跟他们不一样时（有人下场、有新人入画），动作链必须写清旧人怎么离场（走出画面哪一侧／退到哪件陈设后／转身进哪扇门／走出画框）、新人从哪入画（推门进来／从画面哪侧走进／从哪件陈设后起身）；离场的人不许再写进末帧收束六字段。`,
            );
        }
    } else {
        parts.push("【本段是场景第一段】从新场景重新起幅，不承接上一段。");
    }
    parts.push("按上面的规则排镜，只输出分镜表（===BOARD=== … ===END===），不要英文、不要六段式、不要解释。");
    return parts.join("\n\n");
}

/** 本场陈设清单：从场景卡（陈设清单／稳定地标／边界与出口）拆成条目，给分镜表判据用
 *  判「方位定没定下来」不能只查禁用词——模型会把「基准墙」换成「抹灰墙」顶上，词表追不完；
 *  改成「必须落到本场卡上真有的陈设」，卡上没有的东西写了也不算方位。 */
export function sceneAnchors(entities: StudioEntity[], scene?: StudioScene): string[] {
    if (!scene) return [];
    const title = String(scene.title || "").trim();
    const card = entities.find(
        (item) => item.kind === "scene" && !!item.name && (item.name === title || (!!title && (title.includes(item.name) || item.name.includes(title)))),
    );
    if (!card) return [];
    const labels = ["陈设清单", "稳定地标", "边界与出口"];
    const values = card.fields.filter((field) => labels.includes(String(field.label || "").trim())).map((field) => field.value);
    const actionNames = sceneActionItems(
        card.fields.find((field) => String(field.label || "").trim() === "剧情物状态档案")?.value || "",
    ).map((item) => item.name);
    const items = values
        .join("；")
        .split(/[，,、；;。\n｜|/]/)
        .map((item) => item.trim())
        .filter((item) => item.length >= 2 && item.length <= 12 && !/[是在朝靠离与和的了着]/.test(item));
    return [...new Set([card.name, ...items, ...actionNames].filter(Boolean))];
}

/** 第一步：只排镜。返回中文分镜表 */
export async function boardSegment(
    config: AiConfig,
    input: {
        shot: StudioShot;
        script: string;
        scene?: StudioScene;
        entities: StudioEntity[];
        prevTail?: string;
        /** 上一段的分镜表：段界续接时查换人交代（旧人离场／新人入画） */
        prevBoard?: string;
        style?: string;
        index?: number;
        /** 自动返修三轮后仍有残留时回调，残余项随正文一起报给用户，不卡住排镜 */
        onIssues?: (issues: string[]) => void;
    },
    onDelta?: (text: string) => void,
): Promise<string> {
    // 排镜判据：景别与表演承载、运镜、构图、情绪具象化，从分镜包按节装载
    const shoot = await loadSkillContext("storyboard.stage", { hint: input.script.slice(0, 800) });
    const toolHint = `\n\n---\n【完整技能库可查】上面是常用部分。项目技能库还有全文（镜头意义十种拍法、场面调度、焦距光影零件、意图动词与战术、身体状态与视线、微表情 AU 词库、物理接触与受身）。遇到拿不准的——这个景别能承载多少表演、某种运镜到底怎么写、这类情绪该落成什么动作——先调 skill_list 看清单，再调 skill_read 读对应小节，读完再排。不要凭印象编。`;
    // 排镜规则只在 SKILL 里：装载失败直接报错，不回退——前端已不再持有排镜规则，
    // 静默回退只会让模型在没有表头契约的情况下自由发挥，交出来的表下游无法解析。
    if (!shoot) throw new Error("分镜技能包没装载：读不到 public/skills/index.json。先在 web 目录跑 npm run skills:index 重建索引，再排镜。");
    const system = `${shoot.text}\n${toolHint}\n\n---\n${SHOOT_SYSTEM}`;
    const answer = await requestTextModel(
        config,
        [
            { role: "system", content: system },
            { role: "user", content: buildShootUser(input) },
        ],
        onDelta,
        { useSkillTools: true },
    );
    const board = parseBoardOutput(answer);
    if (!board) throw new Error("排镜没有返回分镜表（可能没按 ===BOARD=== 格式输出），点「排镜」重试");
    // 排镜只做一次，剩下的交给用户点「自动纠错」——不再偷偷连跑三轮再弹一句「仍有残留」。
    // 唯一自动做的是纯算术：时间断面、首镜不从 0 起、末镜压过 9.6，这些不调模型，改了不花时间也不改内容。
    const anchors = sceneAnchors(input.entities, input.scene);
    // 能算的直接算：时间列吸附 + 删掉「画面左/右」这类随镜头翻转的方位 + 同一句台词抄进多镜时只留第一镜，剩下的才交模型
    const snapped = stripFrameSides(dedupeBoardDialogue(snapBoardTimes(board).board).board, { anchors }).board;
    const remaining = checkBoard(snapped, { anchors, prevBoard: input.prevBoard });
    if (remaining.length) input.onIssues?.(remaining);
    return snapped;
}

/**
 * 一条判据的稳定指纹：同一条问题在下一轮还报，指纹必须相同。
 * 不能拿文案原串比——文案里带具体秒数与词，模型一改就变，会被当「新问题」，于是永远在换错。
 */
export function issueKey(issue: string): string {
    const row = issue.match(/第\s*(\d+)\s*镜/)?.[1] || "";
    const withRow = (type: string) => (row ? `${type}#${row}` : type);
    if (/排了\s*\d+\s*镜/.test(issue)) return "too-many-shots";
    if (/不是从\s*0\.0\s*起/.test(issue)) return "start-not-zero";
    if (/时间断面/.test(issue)) return withRow("time-gap");
    if (/超过\s*9\.6/.test(issue)) return "end-over";
    if (/短于\s*1\.5\s*秒/.test(issue)) return "last-too-short";
    if (/台词与第\s*\d+\s*镜重复/.test(issue)) return withRow("dialogue-dup");
    if (/没交代旧人怎么离场/.test(issue)) return "handoff-exit";
    if (/没写新人怎么入画/.test(issue)) return "handoff-enter";
    if (/秒是空的/.test(issue)) return withRow("empty-seconds");
    if (/缺【空间基准】/.test(issue)) return "space-baseline-missing";
    if (/只有一条轴/.test(issue)) return "space-baseline-one-axis";
    if (/没有世界锚点/.test(issue)) return withRow("framing-no-anchor");
    if (/没落到本场陈设上/.test(issue)) return withRow("framing-off-card");
    if (/这半句没指明哪件东西/.test(issue)) return withRow("framing-vague");
    if (/用了「画面左/.test(issue)) return withRow(/起幅站位/.test(issue) ? "screen-side-stage" : "screen-side-framing");
    if (/剧本里没有的/.test(issue)) return withRow("fake-anchor");
    if (/没写触点/.test(issue)) return withRow("force-contact");
    if (/没写发力/.test(issue)) return withRow("force-direction");
    if (/没写支撑与重心/.test(issue)) return withRow("force-support");
    if (/没写位移与结束方式/.test(issue)) return withRow("force-result");
    if (/一字不差/.test(issue)) return "same-framing";
    return issue;
}

/**
 * 按机械判据的报错清单定点返修（用户点「自动纠错」时调）。
 * 收敛条件按「问题指纹」判，不按条数判：必须真正消掉旧问题，且不许拿新问题换旧问题。
 * 允许为「排了 N 镜 / 末镜过短」合并镜数并重排时间——否则判据要合、指令禁改，会死锁。
 * 返回问题最少的那一版与残余问题，交给界面决定按钮是否还留着。
 */
/**
 * 把判据报的问题落到具体单元格，取出这几格的**现文**。
 * 只报「第 1 镜发力动作没写支撑」这种话，模型很容易把整张表原样退回；
 * 把它要改的那一格原文摆出来、要求整格重写，才改得动。
 * 列一律按表头文字找，不按列号——模型少写一列时按列号会取到隔壁（把台词当动作链发给它）。
 */
function cellHints(board: string, issues: string[]): string {
    const lines = String(board || "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("|"));
    if (lines.length < 2) return "";
    const cellsOf = (line: string) =>
        line
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim());
    const header = cellsOf(lines[0]);
    const body = lines.slice(1).filter((line) => !cellsOf(line).every((cell) => /^:?-{2,}:?$/.test(cell) || cell === ""));
    const colOf = (re: RegExp) => header.findIndex((cell) => re.test(cell));
    const out: string[] = [];
    for (const issue of issues) {
        const no = issue.match(/第\s*(\d+)\s*镜/)?.[1];
        if (!no) continue;
        const row = body.map(cellsOf).find((cells) => cells[0] === no);
        if (!row) continue;
        const col = /发力|触点|支撑|位移|动作/.test(issue)
            ? colOf(/动作/)
            : /起幅/.test(issue)
              ? colOf(/起幅/)
              : /机位|景别|锚点|陈设|画面/.test(issue)
                ? colOf(/机位|景别/)
                : -1;
        if (col < 0 || !header[col]) continue;
        out.push(`第 ${no} 镜「${header[col]}」现文：${row[col] || "（空）"}`);
    }
    return [...new Set(out)].join("\n");
}

export async function repairBoard(
    config: AiConfig,
    input: {
        shot: StudioShot;
        script: string;
        scene?: StudioScene;
        entities: StudioEntity[];
        prevTail?: string;
        /** 上一段的分镜表：段界续接时查换人交代（旧人离场／新人入画） */
        prevBoard?: string;
        style?: string;
        index?: number;
        /** 当前这一版分镜表 */
        board: string;
        /** 正文闸门报出的表级问题（时间不足／超 9.6／倒退）：作为回改表的线索，改了表再重出正文 */
        extra?: string[];
        /** 自检用：注入模型调用与技能文本，不传就走真实 API 与技能库 */
        deps?: { ask?: typeof requestTextModel; skillText?: string };
    },
    onDelta?: (text: string) => void,
): Promise<{ board: string; remaining: string[]; reason?: "unchanged" | "unparsed" }> {
    const shoot: { text: string } | null =
        input.deps?.skillText != null
            ? { text: input.deps.skillText }
            : await loadSkillContext("storyboard.stage", { hint: input.script.slice(0, 800) });
    const toolHint = `\n\n---\n【完整技能库可查】上面是常用部分。项目技能库还有全文（镜头意义十种拍法、场面调度、焦距光影零件、意图动词与战术、身体状态与视线、微表情 AU 词库、物理接触与受身）。遇到拿不准的先调 skill_list 看清单，再调 skill_read 读对应小节，读完再改。不要凭印象编。`;
    // 排镜规则只在 SKILL 里：装载失败直接报错，不回退——前端已不再持有排镜规则，
    // 静默回退只会让模型在没有表头契约的情况下自由发挥，交出来的表下游无法解析。
    if (!shoot) throw new Error("分镜技能包没装载：读不到 public/skills/index.json。先在 web 目录跑 npm run skills:index 重建索引，再排镜。");
    const system = `${shoot.text}\n${toolHint}\n\n---\n${SHOOT_SYSTEM}`;

    const anchors = sceneAnchors(input.entities, input.scene);
    let current = stripFrameSides(dedupeBoardDialogue(snapBoardTimes(input.board).board).board, { anchors }).board;
    const extra = (input.extra || []).map((item) => String(item || "").trim()).filter(Boolean);
    let remaining = checkBoard(current, { anchors, prevBoard: input.prevBoard });
    if (!remaining.length && !extra.length) return { board: current, remaining };

    let best = current;
    let bestIssues = remaining;
    let lastSolved: string[] = [];
    let lastAdded: string[] = [];
    let nudged = false;
    /** 没改掉时到底卡在哪：模型原样退回，还是根本没按表格返回——文案要说实话 */
    let stalled: "unchanged" | "unparsed" | "" = "";
    let improved = false;
    const keysOf = (list: string[]) => new Set(list.map(issueKey));

    for (let round = 1; round <= 5 && (remaining.length > 0 || extra.length > 0); round += 1) {
        // 能合并的只有这两种问题；其余一律不许动镜数，避免模型顺手重排
        const canMerge = remaining.some((item) => /排了\s*\d+\s*镜/.test(item) || /短于\s*1\.5\s*秒/.test(item));
        const feedback =
            round > 1 && (lastSolved.length || lastAdded.length)
                ? `上一轮结果：消掉 ${lastSolved.length ? lastSolved.map((item) => `「${item}」`).join("、") : "无"}；${lastAdded.length ? `但新添了 ${lastAdded.map((item) => `「${item}」`).join("、")}` : "没有添新问题"}。这一轮只许减、不许添。\n\n`
                : "";
        const anchorRule =
            anchors.length >= 3
                ? `本场能用的陈设词只有这张表（全量，写别的都不算）：${anchors.join("、")}。方位句里必须整词照抄其中一件；卡上叫「巷口饼摊」你写「饼摊」，判据不认。\n\n`
                : "";
        const hints = cellHints(current, remaining);
        // 正文闸门报出的表级问题只作线索：表里时间列要动，改完由调用方重出正文
        const extraBlock = extra.length
            ? `\n\n【正文闸门报出的表级问题（根因在表，本轮先改表，改完系统会重出正文）】\n${extra
                  .map((item) => `- ${item}\n  ↳ 改法：反查时间列哪一格写错——各镜首尾相接、起点照段界（硬切 0.0／续接 ${CONTINUE_LEAD}）、末镜收在 ${TIME_MAX_END}；整格重写`)
                  .join("\n")}\n`
            : "";
        const ask = input.deps?.ask ?? requestTextModel;
        const retry = await ask(
            config,
            [
                { role: "system", content: system },
                {
                    role: "user",
                    content: `${buildShootUser(input).replace(/按上面的规则排镜，只输出分镜表[^。]*。/, "")}\n\n【纠错 · 第 ${round} 轮】下面每一条是「判据检出的问题 → 这一格必须怎么改」，逐条照做；改法里列的必含字词是判据认的字，缺哪个就写进去：\n${remaining
                        .map((item) => `- ${item}\n  ↳ 改法：${fixGuide(item)}`)
                        .join("\n")}${extraBlock}\n\n${feedback}${anchorRule}${hints ? `下面这几格的现文，改的时候整格重写、把缺的那一项补进同一格，不许原样退回：\n${hints}\n\n` : ""}这一版分镜表：\n${current}\n\n硬规矩：\n1. 只交被判不合格的那几格的新内容；没点到的格一个都不许动（其余格由系统原样保留）。\n2. ${
                        canMerge
                            ? `上面有「排了 N 镜」或「末镜短于 ${TIME_MIN_LAST} 秒」——必须合并到 ${MAX_SHOTS_PER_SEGMENT} 镜以内（能并成一镜就一镜），重排后时间区间首尾相接：起点照段界（换场／同场硬切从 0.0 起、续接上一段从 ${CONTINUE_LEAD} 起）、末镜收在 ${TIME_MAX_END}，中间不能留空档也不能重叠。`
                            : extra.some((item) => /00:09|时间码倒退/.test(item))
                              ? `镜数、列名一律不许动；时间列可以改——各镜首尾相接、起点照段界（换场／同场硬切从 0.0 起、续接上一段从 ${CONTINUE_LEAD} 起）、末镜收在 ${TIME_MAX_END}，中间不能留空档也不能重叠。`
                              : "镜数、时间区间、列名一律不许动。"
                    }\n3. 改某一格就整格重写，不许只改前半句、把旧的后半句留着。\n4. 不许写「画面左/右」——系统会把它删掉，删完这格就是空的，判据照样打回。\n5. 机位句照上面那张词表整词写，形如「机位在折叠小桌外侧约2米，朝摊车」；禁止「基准墙一侧」「一边」「旁边」这类不指物的写法。\n6. 发力动作必须四件齐：触点（身体哪部分碰哪）、发力与受力方向（水平推／垂直掀／向下砸／向后拽）、支撑与重心（站哪、压哪条腿、后脚怎么蹬、怎么稳住）、位移与结束方式（移动多少、撞到什么、怎么停、何时脱开）。\n7. 有空秒就把同一动作的物理过程拆细到出点前 0.2 秒以内，不加新动作、不加人。\n8. 缺【空间基准】就在表格上方补一行：门在哪面墙 + 进门左手/右手是哪件陈设 + 各离门几米，两条轴都要有。\n9. 上面列了现文的那几格，必须整格换掉；交回和现文一字不差等于没改，会被退回重改。\n10. 改完自检：每条「改法」里列出的必含字词，在它对应的那一格里逐个确认出现过；缺一个就补进同一格，别另起一行解释。\n\n【本次输出格式】这次是纠错，不要交整张表、不要解释；只交改动清单：\n===PATCH===\n[{"row":"1","col":"动作链","value":"这一格完整的新内容"},{"row":"","col":"空间基准","value":"空间基准：门在东墙；进门右手是折叠小桌、离门两步"}]\n===END===\nrow 填镜号（1／2／3）；col 照表头列名写（时间／景别与机位／镜头运动／起幅画面／动作链／台词／主体）；改表上方的空间基准就写 row 为空、col 写「空间基准」；value 必须是整格完整新内容（不是增量），不许带 | 字符。`,
                },
            ],
            onDelta,
            { useSkillTools: true },
        );
        // 优先按改动清单落表（只动点到的格）；模型没按清单、交了整张表就退回整表解析
        const patched = applyBoardPatches(current, retry);
        const fixed = patched.parsed ? patched.board : parseBoardOutput(retry);
        if (!fixed) {
            if (!improved) stalled = "unparsed";
            continue;
        }
        const snapped = stripFrameSides(dedupeBoardDialogue(snapBoardTimes(fixed).board).board, { anchors }).board;
        if (snapped === current) {
            if (!improved) stalled = "unchanged";
            // 一字未改就再点它一次名，还不改才停手（原先直接 break，等于放弃）
            if (nudged) break;
            nudged = true;
            lastSolved = [];
            lastAdded = remaining.map((item) => `原样未改：${item}`);
            continue;
        }
        nudged = false;
        const still = checkBoard(snapped, { anchors, prevBoard: input.prevBoard });
        if (!still.length) return { board: snapped, remaining: [] };
        const before = keysOf(remaining);
        const after = keysOf(still);
        lastSolved = remaining.filter((item) => !after.has(issueKey(item)));
        lastAdded = still.filter((item) => !before.has(issueKey(item)));
        // 真进展＝消掉了旧问题，且总数没有变多（拿两条新错换一条旧错不算改进）；
        // 总数持平但一换一也算进展，继续跑，别在这儿提前收手
        const netDown = still.length < remaining.length;
        if (!lastSolved.length || (!netDown && lastAdded.length > lastSolved.length)) break;
        current = snapped;
        remaining = still;
        improved = true;
        stalled = "";
        if (still.length < bestIssues.length) {
            best = snapped;
            bestIssues = still;
        }
    }
    // 改过但没改干净时，reason 留空；表根本没动过才带原因回去
    return { board: best, remaining: bestIssues, reason: improved ? undefined : stalled || "unchanged" };
}

/** 从返回里取出分镜表本体 */
export function parseBoardOutput(raw: string): string {
    const text = stripFence(String(raw || ""));
    const start = text.indexOf("===BOARD===");
    const end = text.indexOf("===END===");
    if (start >= 0) {
        return text.slice(start + "===BOARD===".length, end > start ? end : undefined).trim();
    }
    // 模型没写分隔符但给了表格：认表格与表下的两行补充，
    // 表上方的「空间基准：…」也要带上——只截 | 行会把它丢掉，
    // 于是纠错刚补上的空间基准下一轮又报「缺空间基准」，来回空转
    const lines = text.split("\n");
    const tableLine = lines.findIndex((line) => line.trim().startsWith("|"));
    if (tableLine < 0) return "";
    let head = tableLine;
    while (head > 0) {
        const prev = lines[head - 1].trim();
        if (!prev) {
            head -= 1;
            continue;
        }
        if (/^(?:【?空间基准】?\s*[:：]|段界\s*[:：]|段卡\s*\d+\s*[:：·]|备注\s*[:：])/.test(prev)) {
            head -= 1;
            continue;
        }
        break;
    }
    return lines.slice(head).join("\n").trim();
}

// 分镜表校验与编号表都已拆成独立模块（纯字符串、零依赖、可单独跑自检），这里只做编译。
import { applyBoardPatches, checkBoard, dedupeBoardDialogue, fixGuide, lastShotSubjects, parseBoardRows, snapBoardTimes, stripFrameSides } from "@/lib/studio/studio-board";
import { carryOverIssues, checkPrompt, closingFrameIssues, withClosing } from "@/lib/studio/prompt-check";
export { checkBoard, parseBoardRows };
export { carryOverIssues, checkPrompt, closingFrameIssues } from "@/lib/studio/prompt-check";
export function buildWriteUser(input: {
    shot: StudioShot;
    script: string;
    scene?: StudioScene;
    entities: StudioEntity[];
    prevTail?: string;
    style: string;
    /** 本段在全集里的序号（0 起），用来算 read/save */
    index?: number;
    /** 排镜结果，必填：出词只编译，不排镜 */
    board: string;
    /** 已有正文但没过闸门：把上一版与问题清单一起回灌，只修这几条 */
    fix?: { previous: string; issues: string[] };
}) {
    const parts = shotBasics(input);
    const cards = pickEntities(input.shot, input.entities);
    parts.push(`【全片风格】${sanitizeLookStyle(input.style) || "电影级写实"}`);
    parts.push(`【本段设定卡 · 只能写卡里已有的东西】\n${cards.map((card) => describeCard(card, "write")).join("\n\n")}`);
    parts.push(
        `【空间硬锁 · 照卡落位，一件不许挪】\n- 场景卡「陈设清单」里的每一件都要在 <Subject 1> 里有明确落位（靠哪面墙、在谁的哪一侧、离门几步），不许合并成一件，不许换墙。\n- 「陈设清单」里每件的起手状态逐条写死：门插门闩就写 the double door is bolted shut from the inside；彩电黑屏就写 the television screen stays dark；煤炉生火就写 the coal stove is already burning。不写，模型每镜自己选。\n- 若场景里有柜台／吧台：它是贴墙的长条台面（waist-high narrow counter against the wall），**不是餐桌**；人物站位照卡——一个人在炉边、一个人在柜台后，不许改成两个人隔着一张桌子对坐。\n- 资产图里没有的大件家具，一件都不许加。`,
    );
    const roster = rosterLine(cards);
    parts.push(
        `【参考图编号表 · 照这个号写，一号不许换、顺序不许调】${roster}\n<Picture 1> 必须是场景，写成 <Subject 1> is the LOCATION in <Picture 1>；其余从 <Picture 2> 起按上表顺序逐个写成 <Subject N> is ... in <Picture N>（N 与 Picture 号同号）。有台词的角色加一行 <Audio N>。表里没有的东西不许写成 <Subject>，没给图的道具不占号。`,
    );
    parts.push(
        `【本段分镜表 · 已定稿，照它编译】\n${input.board}\n\n上表的机位、景别、朝向、镜数、切点、时间区间、动作链、台词全部照写：不许增删镜，不许改时间点，不许换成你觉得更好的机位。你的活是把它说成英文。\n表里若有「空间基准」行：<Subject 1> 的世界方位必须与它逐项一致，每个 [Shot N] 的机位也必须落在这行给的房间朝向上——不许把机位甩到房间另一侧，那会让左右整个翻过来。`,
    );
    if (input.prevTail) {
        parts.push(
            `【上一段末帧（事实）】\n${input.prevTail}\n\n本段是续接还是硬切、首帧尾帧各带哪一次、起幅怎么接，按 SKILL《H3 多参考提示词骨架》「段间接续」「八、续接段的四处差别」判；本清单只给事实，不给判据，也不给句式。`,
        );
    } else {
        parts.push("【本段是场景第一段】三处承接锁定词都不写，[Shot 1] 从新场景起幅。");
    }
    if (input.fix && input.fix.issues.length) {
        parts.push(
            `【这一版是纠错重出：上一版正文过了结构但没过闸门，逐条改掉，其余不动】\n${input.fix.issues
                .map((item) => `- ${item}`)
                .join("\n")}\n\n【上一版正文】\n${input.fix.previous.slice(0, 8000)}`,
        );
    }
    parts.push(
        `硬规矩：正文里 [Shot N] 的个数必须与上面分镜表的镜头行数一一对应——表里 ${MAX_SHOTS_PER_SEGMENT} 镜就只写 [Shot 1]–[Shot ${MAX_SHOTS_PER_SEGMENT}]，不许为了给下一段留尾帧另起一镜；收束定格写在末镜最后一句（Closing freeze: …）。时间点逐镜照表抄，不能把末镜推到 ${timecode(TIME_MAX_END)} 只留半秒。`,
    );
    parts.push("按六段式编译，只输出 ===PROMPT=== … ===END===，六段一段不许少，不要再交分镜表。");
    return parts.join("\n\n");
}


/** 从上一段正文里截出落幅，喂给下一段做承接依据 */
export function tailOf(shot: StudioShot) {
    const text = shot.text || "";
    if (!text) return "";
    const start = text.indexOf("detailed_description:");
    const body = start >= 0 ? text.slice(start) : text;
    // 落幅在最后一个 [Shot N] 的尾部，取末 700 字足够复述末帧
    const tail = body.slice(-700).trim();
    const scene = sceneLineOf(text);
    // 场景句一并带上：同场续接时 <Subject 1> 只能照这段写，不许另起一套陈设
    return scene ? `${shot.no} 末帧：${tail}\n\n${shot.no} 场景句（本段 <Subject 1> 逐字照它写，只许补、不许删改落位）：${scene}` : `${shot.no} 末帧：${tail}`;
}

/** 抽 <Subject 1> 那一段（场景就是 Subject 1，可能跨行） */
function sceneLineOf(text: string): string {
    const lines = text.split("\n");
    const at = lines.findIndex((line) => /^<Subject 1>/.test(line.trim()));
    if (at < 0) return "";
    const out: string[] = [];
    for (let i = at; i < lines.length; i += 1) {
        if (i > at && /^(<Subject|<Audio)/.test(lines[i].trim())) break;
        out.push(lines[i].trim());
    }
    return out.join(" ").trim();
}

function stripFence(text: string) {
    return text
        .replace(/^\s*```[a-zA-Z]*\s*/g, "")
        .replace(/```\s*$/g, "")
        .trim();
}

/** 模型常把 00:02.000 写成 00:002.000 / 00:000.000，纯格式修正，不改内容 */
export function fixTimecodes(text: string) {
    return String(text || "").replace(/\b(\d{2}):0*(\d{1,2})\.(\d{3})\b/g, (_m, mm, ss, ms) => `${mm}:${String(ss).padStart(2, "0")}.${ms}`);
}

/** 解析出词结果：分镜表 + 六段式正文 */
export function parseStoryboardOutput(raw: string): WriteResult {
    const text = stripFence(String(raw || ""));
    const boardStart = text.indexOf("===BOARD===");
    const promptStart = text.indexOf("===PROMPT===");
    const endAt = text.indexOf("===END===");
    const board =
        boardStart >= 0 && promptStart > boardStart
            ? text.slice(boardStart + "===BOARD===".length, promptStart).trim()
            : "";
    let prompt = "";
    if (promptStart >= 0) {
        prompt = text.slice(promptStart + "===PROMPT===".length, endAt > promptStart ? endAt : undefined).trim();
    } else if (boardStart < 0) {
        // 模型没按格式：只要正文里有 subject_definitions 就当作正文
        prompt = /subject_definitions\s*:/i.test(text) ? text : "";
    }
    // 卡片块（【人物·X】…）只该在生成那一刻临时拼，混进正文就必须切掉，否则会被一路复制下去
    return { board, prompt: stripEntityBlocks(stripFence(fixTimecodes(prompt))), entityIds: [] };
}

// 编号/顺序的裁决全部在 studio-roster.ts，storyboard 只调用，不自己排。
export { matchSubjects };

function parseJsonLoose(text: string): unknown {
    const raw = stripFence(String(text || ""));
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("模型返回里找不到 JSON");
    return JSON.parse(raw.slice(start, end + 1));
}

/**
 * 只补收束（轻量修补）：正文只缺结尾一句 Closing freeze 时，不整段重出、不动分镜表，
 * 让模型看现文只交这一行，插回 detailed_description 末尾。其余段落一概不碰。
 */
export async function addClosing(
    config: AiConfig,
    input: { shot: StudioShot; board?: string },
    onDelta?: (text: string) => void,
): Promise<string> {
    const text = String(input.shot.text || "");
    if (!text.trim()) throw new Error("本段还没有正文，直接出词即可");
    if (/closing\s+(freeze|state)/i.test(text)) return text;
    const boardPart = input.board ? `\n【本段分镜表（只读，用来核对站位与持物）】\n${input.board}\n` : "";
    const answer = await requestTextModel(
        config,
        [
            {
                role: "system",
                content:
                    "你是分镜提示词校对。用户给你一段 H3 六段式提示词，它只缺结尾的收束定格。你只输出这一行英文，别的一个字都不写。",
            },
            {
                role: "user",
                content: `下面这段的 detailed_description 结尾缺收束定格。按最后一镜已经写的内容补一行，六字段一个不许少：站位／视线／双手持物／躯干体态／面部状态／背景残局；同场续接段再加光线、景别。照旧用英文、正面陈述，不写镜头运动，不新增人物或动作，不改前面的任何句子。\n只输出一行，形如：Closing freeze: <six fields>\n\n【本段正文】\n${text}${boardPart}`,
            },
        ],
        onDelta,
    );
    const line = (answer.match(/closing\s+(?:freeze|state)[^\n]*/i) || [answer])[0].trim();
    if (!line) throw new Error("模型没给出收束句，再点一次");
    return withClosing(text, line);
}

/**
 * 出词对号闸门：每张卡都要在 subject_definitions 里占一个 <Subject N>（场景 1 号，其余从 2 号起）。
 * 少写一号，H3 就抓不到那张卡的参考图（正文只剩名字），视频会把人物/场景混着画、乱跳。
 */
export function subjectBindingIssues(prompt: string, cards: StudioEntity[]): string[] {
    if (!cards.length) return [];
    const normalized = String(prompt || "").replace(/\\n|\/n/g, "\n");
    const defs = /subject_definitions\s*[:：]\s*([\s\S]*?)(?=\n\s*summary\s*[:：])/i.exec(normalized)?.[1] || "";
    const lines = defs
        .split("\n")
        .map((line) => line.trim())
        .map((line) => ({ line, no: Number(/^<Subject\s+(\d+)>/.exec(line)?.[1] || 0) }))
        .filter((item) => item.no > 0);
    const have = new Set(lines.map((item) => item.no));
    if (have.size < cards.length) {
        const want = cards.map((card, index) => `<Subject ${index + 1}> ${card.name}`).join("、");
        return [
            `subject_definitions 只定义了 ${have.size} 个主体，本段设定卡有 ${cards.length} 张——每张都要占号：${want}（有台词再配 <Audio N>）；少一个号 H3 抓不到那张卡的参考图，画面会把人物和场景混在一起跳（回 A14 出词／A15 资产对号）`,
        ];
    }
    // 号序对号：<Subject N> 和参考图第 N 张同号，行里把别张卡的名字写进第 N 号 = 参考图贴错人/贴错景。
    const namesOf = (card: StudioEntity) =>
        [card.name, ...(card.aliases || [])]
            .map((name) => String(name || "").trim())
            .filter((name) => name.length >= 2)
            .map((name) => name.toLowerCase());
    const byNo = new Map(lines.map((item) => [item.no, item.line.toLowerCase()]));
    const conflicts: string[] = [];
    cards.forEach((card, index) => {
        const lower = byNo.get(index + 1);
        if (!lower) return;
        if (namesOf(card).some((name) => lower.includes(name))) return;
        const other = cards.find((item) => item.id !== card.id && namesOf(item).some((name) => lower.includes(name)));
        if (other) {
            conflicts.push(`<Subject ${index + 1}> 应是「${card.name}」，正文里写成了「${other.name}」——号一换位参考图就会贴到别人身上，照「${card.name}」改回第 ${index + 1} 号（回 A14 出词）`);
        } else if (card.kind !== "scene") {
            const candidates = cards.filter((item) => item.kind !== "scene").map((item) => item.name).join("、");
            conflicts.push(`<Subject ${index + 1}> 对不上「${card.name}」：定义行里没出现这张卡的名字/别名；候选人物卡：${candidates}。给卡片补英文/拼音别名，或核对本段绑卡（回 A15 资产对号）——系统不会再拿别的人物卡静默顶位。`);
        }
    });
    return conflicts;
}

/** 出词：单段 → 分镜表 + 六段式正文 */
export async function writeSegment(
    config: AiConfig,
    input: {
        shot: StudioShot;
        script: string;
        scene?: StudioScene;
        entities: StudioEntity[];
        prevTail?: string;
        /** 上一段的分镜表：段界续接时查换人交代（旧人离场／新人入画） */
        prevBoard?: string;
        style: string;
        /** 本段在全集里的序号（0 起），用来算 read/save */
        index?: number;
        /** 已定稿的分镜表；没给就先调 boardSegment 排一次，照样是两步 */
        board?: string;
        /** 已有正文但没过闸门：把这版与问题清单回灌，让模型只修这几条 */
        fixPrevious?: string;
        fixIssues?: string[];
    },
    onDelta?: (text: string) => void,
    onBoard?: (board: string) => void,
): Promise<WriteResult> {
    // 第一步：排镜。没有分镜表就不许开始写词——机位、镜数、切点在写词之前就得定死
    let board = String(input.board || "").trim();
    if (!board) {
        board = await boardSegment(config, input);
        onBoard?.(board);
    } else {
        // 旧表里同一句台词抄进了多镜：出词前先按第一处出现去重，不让模型照着重念两遍
        const deduped = dedupeBoardDialogue(board);
        if (deduped.changed) {
            board = deduped.board;
            onBoard?.(board);
        }
    }
    // 第二步：编译。判据只取六段式骨架、承接锁定词、自检清单——运镜构图那些已经排进分镜表了
    const write = await loadSkillContext("shots.write", { hint: input.script.slice(0, 800) });
    const toolHint = `\n\n---\n【完整技能库可查】上面是常用部分。项目技能库还有全文（六段骨架细读、跨镜状态链、语气七参数、声音表演、时间轴倒推、物理接触、微表情 AU）。遇到拿不准的细则——某一项的英文怎么落、某个塌点怎么避、某句台词该不该进正文——先调 skill_list 看清单，再调 skill_read 读对应小节，读完再写。不要凭印象编规则。`;
    const writeSystem = write ? `${write.text}\n${toolHint}\n\n---\n${WRITE_SYSTEM}` : `${toolHint}\n\n${WRITE_SYSTEM}`;
    const fix =
        input.fixPrevious && input.fixIssues?.length
            ? { previous: input.fixPrevious, issues: input.fixIssues }
            : undefined;
    const user = buildWriteUser({ ...input, board, fix });

    const compileOnce = async (userContent: string, delta?: (text: string) => void) => {
        const ans = await requestTextModel(
            config,
            [
                { role: "system", content: writeSystem },
                { role: "user", content: userContent },
            ],
            delta,
            { useSkillTools: true },
        );
        const parsed = parseStoryboardOutput(ans);
        parsed.board = board;
        return parsed;
    };

    let current = await compileOnce(user, onDelta);

    // 第一道：结构硬项（六段齐 / 时间码 / Shot1 / Subject1）。崩了不将就，重跑一次。
    let fatal = fatalIssue(current.prompt);
    if (fatal) {
        const retry = await compileOnce(
            `${user}\n\n【上一次的错】${fatal}。这次务必把六段（subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music）全部写全，一段不许少。`,
            onDelta,
        );
        const stillBad = fatalIssue(retry.prompt);
        if (stillBad) throw new Error(`模型没有按六段式返回：${stillBad}。可点「出词」重试。`);
        current = retry;
    }

    // 第二道：出词机检（时间码越界 / 围栏 / 竖线 / 中文残留 / 发力链线索）。
    // 非致命问题回灌一次；二次仍残留的挂到结果上供界面提示复查，不阻断交付。
    const prevTail = String(input.prevTail || "");
    const cardsForCheck = pickEntities(input.shot, input.entities);
    let issues = [
        ...checkPrompt(current.prompt),
        ...subjectBindingIssues(current.prompt, cardsForCheck),
        ...closingFrameIssues(current.prompt),
        ...carryOverIssues(current.prompt, prevTail),
    ];
    if (issues.length) {
        const retry = await compileOnce(
            `${user}\n\n【上一版还有这些问题，逐条修正，六段结构保持完整】\n${issues
                .map((item) => `- ${item}`)
                .join("\n")}\n\n上一版正文：\n${current.prompt}`,
            onDelta,
        );
        if (!fatalIssue(retry.prompt)) {
            current = retry;
            issues = [
                ...checkPrompt(retry.prompt),
                ...subjectBindingIssues(retry.prompt, cardsForCheck),
                ...closingFrameIssues(retry.prompt),
                ...carryOverIssues(retry.prompt, prevTail),
            ];
        } else {
            // 回灌后结构反而崩了，保留结构完整的这一版，机检问题按它记
            issues = [
                ...checkPrompt(current.prompt),
                ...subjectBindingIssues(current.prompt, cardsForCheck),
                ...closingFrameIssues(current.prompt),
                ...carryOverIssues(current.prompt, prevTail),
            ];
        }
    }

    current.entityIds = pickEntities(input.shot, input.entities).map((card) => card.id);
    current.issues = issues;
    return current;
}

/**
 * A16/A17/A18 出片归因诊断（新包 31 问题归因与回退表）。
 * 症状进 → 三问定位（发生了什么 / 该怎么看 / 看得清吗）→ 回哪一层、补什么、别做什么。
 * 判据从 review.diagnose 路由装载（31 归因表 + 33 闸门表 + 29 组接表 + 收口表），
 * 只读不改正文；闸门页机械自检查不出的"看着不对劲"用它定位到层。
 */
export async function diagnoseIssue(
    config: AiConfig,
    input: { symptom: string; prompt?: string; board?: string; title?: string },
): Promise<string> {
    const symptom = String(input.symptom || "").trim();
    if (!symptom) return "";
    const review = await loadSkillContext("review.diagnose", { hint: symptom });
    const rules = review?.text || "";
    const system = `你是返工诊断员，严格按下面判据定位问题，只诊断、不改写正文、不给提示词。
${rules}
---
输出固定四行，每行一句，不要多余的话：
回哪一层：<创作核心/编剧/导演/美术/摄影灯光/表演/声音/生成资产 之一>
症状归属：<上面七层职责边界里的哪一条>
该补什么：<本层能执行的一个具体动作，带一句"改完怎么算对了"的验收标准>
别做什么：<最容易误用的一种越界修法>
铁律：从内容往下修，不从画面往上补；一次只退一层；找错层，越努力越远。`;
    const context = [
        input.title ? `段：${input.title}` : "",
        input.board ? `本段分镜表：\n${input.board.slice(0, 1600)}` : "",
        input.prompt ? `本段六段式正文：\n${input.prompt.slice(0, 2400)}` : "",
    ]
        .filter(Boolean)
        .join("\n\n");
    const user = `看到的症状：${symptom}\n\n${context ? context + "\n\n" : ""}按三问定位，回退一层。`;
    const answer = await requestTextModel(config, [
        { role: "system", content: system },
        { role: "user", content: user },
    ]);
    return String(answer || "").trim();
}

/** 结构级错误（必须重跑）；其余只记提示 */
function fatalIssue(prompt: string) {
    if (!prompt || !/subject_definitions\s*:/i.test(prompt)) return "缺 subject_definitions";
    if (!/summary\s*:/i.test(prompt)) return "缺 summary";
    if (!/retention_analysis\s*:/i.test(prompt)) return "缺 retention_analysis";
    if (!/detailed_description\s*:/i.test(prompt)) return "缺 detailed_description";
    if (!/overall_soundscape\s*:/i.test(prompt)) return "缺 overall_soundscape";
    if (!/non_diegetic_music\s*:/i.test(prompt)) return "缺 non_diegetic_music";
    // 一镜到底（单 shot，无 At）是新包允许的结构；只有切了第二镜才要求时间块
    if (/\[Shot\s+2\]/.test(prompt) && (prompt.match(/At\s+00:\d{2}\.\d{3}/g) || []).length < 1) return "切了镜却没有时间块（[Shot 2] 起每个切点都要 At 00:XX.XXX）";
    if (!/\[Shot\s+1\]/.test(prompt)) return "缺 [Shot 1]";
    if (!/<Subject\s+1>/.test(prompt)) return "缺 <Subject 1>（场景没绑到 Picture 1）";
    return "";
}
