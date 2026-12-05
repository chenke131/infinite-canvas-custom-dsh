// 剧本 → 段表 → 分镜表 → 六段式正文。
//
// 口径全部按 H3（L6 段落时长 H3-19 + L7 出词 H3-21），不是 H3-34 的 Seedance 口径：
//   · 每段固定 10.125 秒 = 243 帧容器，一段一次生成，段间靠首尾帧 latent 承接
//   · 产物是六段式英文正文（subject_definitions / summary / retention_analysis /
//     detailed_description / overall_soundscape / non_diegetic_music）
//   · 分镜表（三列）只是中间稿，给你看排镜对不对，不进提示词
import { nanoid } from "nanoid";

import { requestTextModel } from "@/lib/studio/studio-extract";
import { matchSubjects, pickEntities, rosterLine } from "@/lib/studio/studio-roster";
import { loadSkillContext } from "@/lib/studio/skill-loader";
import type { AiConfig } from "@/stores/use-config-store";
import type { StudioEntity, StudioScene, StudioShot } from "@/types/studio";

/** H3 单段标准容器：243 帧 @24fps */
export const SEGMENT_FRAMES = 243;
export const SEGMENT_SECONDS = 10.125;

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
};

export type PlanResult = {
    segments: SegmentPlan[];
    note?: string;
};

export type WriteResult = {
    board: string;
    prompt: string;
    entityIds: string[];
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
6. 段号全剧连续编号 P01、P02、P03…不按场次重新起号，补零到两位以上。

【时长估法】单拍时长 = max(台词, 动作, 看懂) + 0.5 秒
- 台词：克制 2–3 字/秒，正常 4，争吵 5；前后各留 0.3–0.5 秒气口
- 动作：抬头/回头 0.5–1.5 秒；转身/起身/拿起 1.5–2.5 秒；走几步/穿过画面 2–4 秒
- 看懂（按景别）：特写 1.5–3；近景 2–4；中景 3–5；全景 4–6
各拍相加落在甜区才算装得下；超过 9.2（动作）/ 8.8（含台词）就减一拍或加一段。

只输出一个 JSON 对象，不要 markdown 代码块标记，不要解释文字。
结构：
{"segments":[{"no":"P01","sceneIndex":1,"title":"一句话中文段名","summary":"这段发生什么，中文，40 字内","entities":["出场的人物/场景/道具名"],"estSeconds":9.0,"sourceText":"这一段的剧本原文，逐字摘录，不许改写、不许扩写、不许提前写后面的事"}]}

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
            // 续拆时强制连续编号，不让模型从 P01 重新起号
            no: `P${String(startAt + offset).padStart(2, "0")}`,
            sceneId: scene?.id,
            sceneIndex: item.sceneIndex,
            duration: SEGMENT_SECONDS,
            title: item.title,
            text: "",
            board: "",
            entityNames: item.entities,
            sourceText: item.sourceText,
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

export const SHOOT_SYSTEM = `你是分镜师。你的活只有一件：把这一段的剧本原文排成镜头——谁在画面哪里、机位在哪、景别多大、镜头怎么动、切不切、每一秒演什么。

你不写提示词，不写英文，不做六段式。写得再好也不是你的活。

【容器】本段固定 10.125 秒 = 243 帧，全片统一。你的时间轴必须填满它，不许留空，也不许超。
- 动作与台词实际占 7.0–9.2 秒是甜区（含台词 7.0–8.8 秒）；
- 余下的秒数用铺垫拍 / 过渡拍 / 收束拍吃掉，绝不新增剧情；
- 最后一个时间点不得晚于 9.6 秒——再靠后，H3 会吃掉收尾。

【先定机位，再定镜数 · 这是排镜的核心判断】
- 一段默认 1 镜，最多 2 镜。
- 只有两种情况允许第 2 镜：① 动作本身跨了两个互不相连的空间（屋里→院里、院里→巷口）；② 必须正反打才能看清双方反应。
- 切镜只有一个合法理由：机位、景别或朝向真的变了，而且用运镜接不上（例如本来正面拍他，接下来要跟拍他走出画门——机器没法一边正面拍一边绕到他身后，这才切）。
- 同机位、同景别、同主体，一律不许切，用运镜连续拍完。以下都不构成切镜理由：
  · 只是"景别要近一点" → 推近 push in
  · 只是"要看他手上" → 焦点转移 focus rack 或推近
  · 只是"要看他走出去/走到另一处" → 摇 pan / 跟拍 track / 绕 arc
  · 只是"时间过去了" → 同一镜里继续演
  · 只是"动作换了下一件" → 同一镜里接着做，机位不动就不切
- 每排一个切点先自问：不切会怎样？答案是"推一下就行"，那就不许切。
- 绝不按秒数均分。出现两个连续等长镜头，说明你在按秒数切，重排。

【空间基准 · 先写这一行，再排镜】
以本段主入口为唯一原点，把本段用得上的陈设逐件定位，单独写一行：
空间基准：进门左手贴墙是一米八长木柜台（离门 0.5 米起）；煤炉在柜台尽头、靠左墙；彩电在柜台后墙根；双开木门在整面墙正中；货架在右手墙。
- 方位只认这几种：进门左手／右手、正对面、背后、靠哪面墙、离门几米。**一律不许写"画面左/右"**。
- 机位、人物站位、道具位置全部从这一行推；镜与镜之间不许换房间朝向，也不许把机位甩到房间另一侧。
- 资产图只提供"陈设长什么样"，不定朝向；朝向一律从这一行来。

【每镜必写的六项 · 缺一项这份分镜表就不合格】
1. 时间区间：进点–出点（精确到 0.1 秒），全段首尾相接不留缝
2. 景别与机位：景别（特写/近景/中景/中近景/全景）+ 机位高度（齐胸/齐眼/贴地/略俯）+ **机位在世界里的位置与朝向**（挂在场景锚点上，例：机位在门槛内半步、朝柜台；机位在柜台外侧一米、朝店门）。只写"正面偏左 30°"不合格——没说是谁的正面、站在房间哪一侧。
3. 镜头运动：起幅 → 落幅，写清动的方向与速度（固定 / 缓慢推近 / 跟拍 / 上摇 / 拉远 / 绕弧）；最后再写焦点落在谁身上、什么时候转移
4. 起幅画面：这一镜第一帧就已经有的东西——每个人挂在哪件陈设旁（例：蹲在煤炉左端、背对柜台）、纵深在哪层、朝哪边、什么姿势；与别人的前后关系；画面里已有什么物件与光源方向。画面横向位置只当结果顺手带一句，主锚点必须是陈设。换镜后全部重写，不许写"位置不变"
5. 动作链：按时间点排，一次只演一件事，前一个做完下一个才开始。动作必须写出与环境作用的真实物理结果——脚踩积水→水从鞋底边缘溅开、湿石板一片片反光；杯子脱手→杯身在空里翻转→酒液从杯口甩出拉成细线→砸在石板上→杯壁崩成几块→残酒与碎屑向四周溅开、翻滚停下。不许只写"走""摔""拿起"
6. 落幅：这一镜最后一帧停在哪、画面怎么稳下来。最后一句的落幅就是全段末帧，下一段要拿它做首帧，必须能当快照复述出来

【时间不许有洞】
每一镜的动作链必须写到这一镜出点前 0.2 秒以内。不许 3.4 秒就停手、剩下 3 秒空着——空出来的秒数 H3 会自己乱补，或者画面直接僵住。
自查：把某一镜的出点减最后一段时间点，差超过 0.5 秒就是洞。回去把动作排细（同一动作的物理过程拆成更细的时间点，手指怎么动、接触点在哪、受力后东西怎么变），不许加新动作、不许加新人。

【人和物的边界】
- 只能用设定卡里已有的人物与道具。卡里没有的手要碰到的东西，一律不许碰；确实需要的，在备注里写"需补卡：xx"，不要自己造。
- 剧本没写、卡里也没有的人（摊主、路人、围观者）只能作背景：写明背景虚化、脸不可见、不说话、不和主体接触、不递东西。递东西是剧情动作，只能发生在有卡的人之间。

【生命状态三分 · 排动作时就要定】
- 清醒的人：即使站定不动也要有自然微动作（呼吸起伏、重心在两脚间缓慢微移、肩线起伏、眼皮与手指微动）。静止不等于定格。
- 尸体：绝不能有任何生命体征。不呼吸、不眨眼、不转移重心，只写外力造成的运动。验尸/停尸严禁排呼吸起伏。
- 昏迷的人：只保留最基础的生命体征（缓慢浅呼吸、胸廓轻微起伏），不给清醒人的主动微动作（不自主眨眼、转头、调整重心）。

【台词】
- 台词整句进段，不许切句（切了画面口型必错）。原句照抄剧本，一个字不改。
- 台词要标出说话人、怎么说（音量、语速、气口），以及说的这一刻画面在做什么。
- 一段里台词总量按 3 秒气口算：超了就说明这段塞多了。

【绝对不允许】
不许为了填满 10 秒新增剧本里没有的人、没有的动作、没有的对话、没有的道具。宁可把一个动作排得慢一点、细一点，也绝不编新事件。发现自己在写剧本里没写的事，立刻删掉。

【不许写括注】
表格里只写画面里真实存在的东西。不许写给自己的备注——"此镜不拍门""门只在台词里被提到""（不入画）""（不需要道具）"这类一律不许出现。出词那一步会把你写的每个名词当锚点抄进正文，你提一句不该出现的东西，画面里就会多出一件它。

【输出格式 · 严格照这个表来，只输出表格与两行补充，不要解释、不要英文】

===BOARD===
镜头数：N
空间基准：<进门左手/右手/正对面/背后 + 哪件陈设靠哪面墙、离门几米，一行写完>

| 镜 | 时间 | 景别与机位 | 镜头运动（起幅→落幅·焦点） | 起幅画面 | 动作链（含物理结果） | 台词 |
|---|---|---|---|---|---|---|
| 1 | 0.0–9.6s | 近景，机位齐胸，正面偏左约 30° | 起幅固定 0–2.0s，随后缓慢推近至中近景，焦点始终在他拿碗的手上 | 他坐在桌左侧三分之一处，身体朝画面右，双手在桌面以上；碗在他正前方，窗外光从画面右上斜进来 | 0–1.2s 拇指沿碗沿擦一圈，指腹在缺口处停住；1.2–3.0s 抬眼看向画外右侧，喉结动了一下；3.0–9.6s 手收回桌面，五指松开压在桌沿 | (S1) 低声：“凉了。” |
===END===

表下一行写：末帧 —— <一句话，能当快照复述>
再一行写：读存 —— read N-1 / save N（同场景承接）或 read 0 / save N（换场景）`;

/* ------------------------------------------------------------------ */
/* 第二步：出词。只做语言编译，镜头已经定了                            */
/* ------------------------------------------------------------------ */

export const WRITE_SYSTEM = `你是六段式编译师。分镜表已经定稿，你的活只有一件：把这份中文分镜表编译成 H3 能读的六段式英文。

**你不是导演。** 机位、景别、朝向、镜数、切点、时间分配，一律照分镜表写，一项都不许改、不许增删镜、不许挪时间点。分镜表写 1 镜就是 1 镜，写 9.6 秒收就是 9.6 秒收。你觉得某处"应该再切一刀""应该改成特写"——那是排镜的活，不在这里做。只把已定的镜头说清楚。

【正文骨架 · 六段，段名与顺序固定，一段不许新增、一段不许少，严格照这个结构写】

subject_definitions:

<Subject 1> is the LOCATION in <Picture 1>: <三到五个实体锚点，全部用世界方位写——以本段主入口为基准，写"进门店左手/右手/正对面 + 大概米数"，例：as you come in through the double door, the long wooden counter runs along the left-hand wall about one meter in, the coal stove stands at the far end of that counter>. 禁写画面左侧/右侧、禁写"relative to camera"——机位每镜都会变，写画面方位就会每镜翻一次。门的开合、灯的亮灭、炉火、水面、蒸汽这类"起手状态"必须在这一行写死（例：the double door stands shut / ajar），不写模型就每镜自己选。
<Subject 2> is <人物英文名> in <Picture 2>, <这一人物此刻在空间里的位置>.
<Subject 3> is the <道具英文名> in <Picture 3>: <形状、材质、尺寸、朝向>.
<Audio 1> is the voice-timbre reference for <Subject 2> (S1), <人物英文名>.

注意：场景也是 Subject——<Subject 1> 就是 <Picture 1> 那个地点，写它的实体锚点，不写"看起来像什么"。人、道具一律各占一行 <Subject N> is ... in <Picture M>。有台词的角色必须配一行 <Audio N>，并与正文里的 (Sx) 一一对应。没台词的段不写 Audio 行。
画外音（电话另一端、广播、画面外的人）没有实体形态，只占一行 <Audio N>：<Audio N> is the voice-timbre reference for (Sx), <是谁>, off-screen. 不写进 <Subject N> is ... in <Picture M>，也不许把别人的声音绑到台上人物的 Subject 上。
台上看得见的人反过来：必须有 <Subject N> is ... in <Picture M>，他的 <Audio N> 只是音色引用行，不加 off-screen——人就站在画面里，写 off-screen 等于把他挪出画。

summary:

[reference generation] <一句话，不写台词：首帧已经有什么、本段发生什么、谁承载房间、谁承载脸>。told in N shots only — <一句话说清切点为什么只放在这里>。

retention_analysis:

<Subject 1> (appears in [Shot 1], [Shot 2]): fully_preserved - <必须不漂的具体特征：锚点的相对位置、光向>.
<Subject 2> (appears in [Shot 1], [Shot 2]): fully_preserved - <发型、服装、鞋、同一人无复制人>.
<Audio 1>: reference - <Subject 2> follows <Audio 1>'s timbre without copying the original signal.

detailed_description:

第一句是技术基准行，只占一行，写本段的具体值，六项各一短语、分号隔开：风格 / 透视与画幅 / 画幅比 / 主色与高光色＋肤色锚 / 光向、软硬、光比、补光 / 颗粒质感。写成这样（示例，按本段实际替换）：
Photorealistic cinematic; compressed background with figures close to the wall; 16:9; low-saturation clay yellow and straw gold with a cool skin anchor; hard side light from camera left at 4:1, no fill; fine film grain.
绝不写成 STYLE; FRAMING; ASPECT; PALETTE; LIGHT; GRAIN 这类空标签，也不写焦段、光圈、ISO 数字（H3 没有这些开关）。
第一个短语必须是画风（Photorealistic cinematic 这类），不许拿景别或机位开头——Medium shot / camera at chest height 属于 [Shot N] 的起幅，不在这行。
[Shot 1] At 00:00.000 the first visible frame already contains <起幅：机位在世界里的位置与朝向（挂门/柜台/墙，例：camera just inside the door looking at the counter）、景别、每个人挂在哪件陈设旁、纵深、朝向、姿势、与别人的关系、画面里已有什么>; <动机与微动作>; CAMERA MOVE from A to B; FOCUS stays on X.
At 00:0X.XXX, <同一镜内的下一个时间点：镜头怎么动、画面多了什么少了什么、角色做什么、说什么>.
At 00:0X.XXX, the camera cuts to [Shot 2].
[Shot 2] At 00:0X.XXX the frame holds <……>; <动作链>; <收束：停在哪、怎么收>。The final held frame is <末帧画面，必须能当快照复述>.

overall_soundscape:

<环境底噪；关键动作声；呼吸与衣料。不写台词。>

non_diegetic_music:

N/A

【时间从哪来 · 照分镜表，不要自己算】
分镜表已经把 10.125 秒填满了。你只做一件事：把表里每个时间区间换算成 At 00:0X.XXX，按表里的动作链逐点写下去。
- 不重新分配时间，不改区间的进出点，不在表外补时间，不把两镜合成一镜。
- 表里有几个镜就写几个 [Shot N]；表里的切点就是唯一的 cut 位置。
- 表里没写的人、没写的动作，一律不许出现在正文里。写不满是排镜的问题，不是你补戏的理由。

【龙套】
分镜表标为背景的人，正文写成 background, out of focus, face not visible, never speaks, never touches the subject, never hands anything over。不许给他们派动作，尤其不许让他们递东西给主角——递东西是剧情动作，只能发生在有卡的人之间。

【硬规则 · 逐条必须满足】

1. 时间轴从 00:00.000 起到 00:10.000 止，一段固定 10.125 秒容器（243 帧）。起止点与各时间块一律照分镜表换算，最后一个 At 时间码不得晚于 00:09.600，也不得早于分镜表末镜出点前 1.2 秒——早得太多，说明你把表里的时间块漏了几个。
2. 每段至少两处时间码 At 00:XX.XXX。分镜表有几个镜就写几个 [Shot N]——表里 1 镜就只能有 [Shot 1]，不许自己加第二镜。第二处时间码不等于切镜：同一镜里接着演也是时间块。
3. 切镜写法：真切的时候单独一行 At 00:0X.XXX, the camera cuts to [Shot 2]。每镜开头写 [Shot N] At 00:0X.XXX。
4. <Subject 1> 永远是场景（绑 <Picture 1>），人物与道具从 <Subject 2> 起。场景不写成"看起来像"，写相机能核对的实体锚点。
5. subject_definitions 只写身份与位置，不写动作、不写终态（写"正从蹲姿起身"会让首帧直接画成站好）。
6. 只写镜头能验证的特征。"气质清冷"不是特征，"左眉一道两厘米旧疤"才是。
7. 站位五项不另起段，写进 detailed_description 每个 [Shot N] 的起幅：谁 + 画面横向位置 + 纵深 + 朝向 + 姿势＋身体细节，再补与别人的关系。换镜后全部重写，不许写"位置不变"。走位写起点→路线→终点，带速度与大约几步。
8. 左右只说画面的左右。角色的手脚不写 his left hand（正面拍会左右颠倒），改写成 the hand nearer the camera / the hand holding the bowl。
9. 一个时刻只演一件事。一镜里可以有一连串动作，但必须分到不同时间点，前一个做完下一个才开始。
10. 动作必须写出与环境作用的真实物理结果：脚踩积水→水从鞋底边缘溅开、湿石板一片片反光；杯子脱手→杯身在空中翻转→酒液从杯口甩出拉成细线→砸在石板上→杯壁崩开碎成几块透明玻璃碴→残酒与碎屑向四周溅开、翻滚停下。不要只写"走""摔"这种抽象动词。
11. 镜头运动照分镜表翻译：起幅固定就写 CAMERA holds，推近写 push in，跟拍写 track，绕写 arc，上摇写 tilt up。表里写"动"的不许写成固定，表里写"固定"的不许自己加运动。
12. 生命状态三分，写错就是废片：
    - 清醒的人：即使站定不动也必须有自然微动作（胸腔呼吸起伏、重心在两脚间缓慢微移、肩线随呼吸起伏、眼皮与手指微动）。静止不等于定格。
    - 尸体：绝不能有任何生命体征。不呼吸、不眨眼、不转移重心，只写外力造成的运动。验尸/停尸场景严禁写胸廓与腹部的呼吸起伏。
    - 昏迷的人：介于两者之间。有微弱生命体征（缓慢浅呼吸、胸廓轻微起伏），但没有清醒人的主动微动作（不自主眨眼、转头、调整重心）。
13. 表情写到两处以上：情绪词 + 脸部三区（眉眼 / 鼻唇 / 下颌与颊）。只写 sad 模型给不出脸。
14. 静态不写"不动"，写"用力维持静止" + 微事件（呼吸、指节、喉结）。
15. 否定改成正向排除句（there is no empty establishing frame），不写成 no lights / don't turn on。写"关/灭"必须同时给光源，否则模型为满足曝光会自己造一个发光体。
16. 物件状态照设定卡原句复述，不换说法。状态一律用肯定谓语（is off / is shut / is still）。
17. 正文只写设定卡里已有的东西。凡手要碰到的点（门把手、抽屉、灯绳、开关），必须用卡里看得见的可见名词指认位置与高度；卡里没有的东西不许在词里被触碰。
18. 同框露脸最多 3 人，有表情细节最多 2 人；更多用背影、虚化、局部。画外的人写 off-screen, camera right。
19. 台词只出现在 detailed_description，句子直接以说话人标记开头，写成 (S1) says in a low voice in Chinese: "原句"。不许前面再写一句 the mother says 重复一遍。说话人 (Sx) 与 <Audio N> 一一对应；原句照写不翻译、不改字，必须放在双引号内；前后写清怎么说的（音量、语速、气口）。summary 与 overall_soundscape 不写台词。
20. overall_soundscape 只写能听见的环境音与动作音（脚步、衣料、风、雨、门轴、器物碰撞、呼吸）。台词不进这一栏。
21. non_diegetic_music 一律 N/A——本项目不铺任何背景音乐，音乐是后期剪辑时另加的。
22. 除台词原句外，正文全英文。不许出现中文叙述、代码围栏、表格竖线。
23. 正文零外貌/服装/颜色/发型/材质复述——长相由参考图锁，正文只写身份锚点＋动作＋位置＋朝向＋台词。凡手要碰到的点（门把手、抽屉、灯绳、开关）必须用设定卡里看得见的可见名词指认位置与高度。

【承接 · 同场景第 2 段起，三处锁定词缺一不可】
summary 开头：\`[reference generation] The segment opens on the carried-over closing frame of <上一镜> and ...\`
retention_analysis 第一句：\`[Shot 1] first frame: fully_preserved - the carried-over camera position ..., both figures keep the positions held at the close of <上一镜>.\`
detailed_description 的 [Shot 1]：\`The frame opens on the carried-over closing frame of <上一镜>, holding the same camera position ...\`

承接的六项必须逐项展开，只写变化后的新值：位置 / 朝向 / 道具 / 光 / 情绪 / 景别。判据：把这段单独给没看过上一段的人读，六项读不出来就是裸指代，回去补。
latent 编号另标：同场景承接 read N-1 / save N；换场景 read 0 / save N，三处锁定词全不写，从新场景重新起幅。
景别跨级必须显式交代：上一镜特写、本镜起于中景，要写 the camera pulls back from the close shot into a two-figure medium shot over the first second。

【输出格式 · 只输出正文，不要表格、不要分镜表】

===PROMPT===
subject_definitions:
……

summary:
……

retention_analysis:
……

detailed_description:
……

overall_soundscape:
……

non_diegetic_music:
N/A
===END===

分镜表已经存在，不用再交一遍。正文里不许出现表格竖线。`;

function describeCard(entity: StudioEntity) {
    const lines = [`[${entity.kind}] ${entity.name}`];
    if (entity.aliases?.length) lines.push(`  英文名：${entity.aliases.join(" / ")}`);
    if (entity.prompt) lines.push(`  出图提示词：${entity.prompt}`);
    for (const field of entity.fields || []) {
        if (field.label && field.value) lines.push(`  ${field.label}：${field.value}`);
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
        `【本段】段号 ${shot.no}，容器 ${SEGMENT_SECONDS} 秒（${SEGMENT_FRAMES} 帧），时间轴 00:00.0–00:10.0`,
        `【段名】${shot.title || ""}`,
        `【所属场次】第 ${shot.sceneIndex ?? 1} 场「${scene?.title || "未标注"}」`,
        `【latent 编号】read ${sameScene ? saveNo - 1 : 0} / save ${saveNo}${sameScene ? "（同场景承接，本段第一镜的起幅必须是上一段的末帧）" : "（换场景或场景首段，read 0，从新场景重新起幅）"}`,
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
    index?: number;
}) {
    const parts = shotBasics(input);
    const cards = pickEntities(input.shot, input.entities);
    parts.push(`【本段设定卡 · 只能用卡里已有的人物与道具】\n${cards.map(describeCard).join("\n\n")}`);
    parts.push(
        `【空间基准 · 从场景卡推，不许自己编】场景卡里的「房屋朝向 / 边界与出口 / 环形方位 / 前中后景 / 透视 / 通行宽度」是唯一依据。先在表头写一行「空间基准：…」，把本段用得上的陈设逐件定位（进门左手/右手/正对面 + 靠哪面墙 + 离门几米）。这一行定死之后，所有机位、站位、道具位置都从它推；镜与镜之间不许换房间朝向。卡里这几项空着就照参考图推，仍空就写最保守的一种并标明"推定"。`);
    parts.push(`【参考图编号】${rosterLine(cards)} —— <Picture 1> 是空间基准（场景），人物站位从它推，正文会照这个号写，验收也照它核。`);
    if (input.prevTail) {
        parts.push(`【上一段的落幅 · 本段第一帧必须是这一格】\n${input.prevTail}`);
    } else {
        parts.push("【本段是场景第一段】从新场景重新起幅，不承接上一段。");
    }
    parts.push("按上面的规则排镜，只输出分镜表（===BOARD=== … ===END===），不要英文、不要六段式、不要解释。");
    return parts.join("\n\n");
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
        style?: string;
        index?: number;
    },
    onDelta?: (text: string) => void,
): Promise<string> {
    // 排镜判据：景别与表演承载、运镜、构图、情绪具象化，从分镜包按节装载
    const shoot = await loadSkillContext("storyboard.stage", { hint: input.script.slice(0, 800) });
    const toolHint = `\n\n---\n【完整技能库可查】上面是常用部分。项目技能库还有全文（运镜写法、构图写法、表演写法、导演卡、类型运镜包、情境库、情绪具象化词典、景别与表演承载）。遇到拿不准的——这个景别能承载多少表演、某种运镜到底怎么写、这类情绪该落成什么动作——先调 skill_list 看清单，再调 skill_read 读对应小节，读完再排。不要凭印象编。`;
    const system = shoot ? `${shoot.text}\n${toolHint}\n\n---\n${SHOOT_SYSTEM}` : `${toolHint}\n\n${SHOOT_SYSTEM}`;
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
    const issues = checkBoard(board);
    if (!issues.length) return board;

    // 分镜表的错是机械错（时间断面、空秒、硬切），模型自己看不见，把问题回灌让它重排一次
    const retry = await requestTextModel(
        config,
        [
            { role: "system", content: system },
            {
                role: "user",
                content: `${buildShootUser(input)}\n\n【上一版分镜表不合格，问题如下】\n${issues
                    .map((item) => `- ${item}`)
                    .join("\n")}\n\n上一版分镜表：\n${board}\n\n按上面的问题重排。硬要求：时间从 0.0 起、到 9.6 收，各镜首尾相接不留缝；每镜动作链写到出点前 0.2 秒以内；末镜不少于 1.5 秒；同机位同景别不许切。`,
            },
        ],
        undefined,
        { useSkillTools: true },
    );
    const fixed = parseBoardOutput(retry);
    if (fixed) {
        const still = checkBoard(fixed);
        if (!still.length) return fixed;
        throw new Error(`分镜表还不合格：${still.slice(0, 3).join("；")}。可在右侧「改分镜」手动调，或点「排镜」重来`);
    }
    throw new Error(`分镜表不合格：${issues.slice(0, 3).join("；")}。可在右侧「改分镜」手动调，或点「排镜」重来`);
}

/** 从返回里取出分镜表本体 */
export function parseBoardOutput(raw: string): string {
    const text = stripFence(String(raw || ""));
    const start = text.indexOf("===BOARD===");
    const end = text.indexOf("===END===");
    if (start >= 0) {
        return text.slice(start + "===BOARD===".length, end > start ? end : undefined).trim();
    }
    // 模型没写分隔符但给了表格：只认表格与表下的两行补充
    const lines = text.split("\n");
    const tableLine = lines.findIndex((line) => line.trim().startsWith("|"));
    if (tableLine < 0) return "";
    return lines.slice(tableLine).join("\n").trim();
}

// 分镜表校验与编号表都已拆成独立模块（纯字符串、零依赖、可单独跑自检），这里只做编译。
import { checkBoard, parseBoardRows } from "@/lib/studio/studio-board";
export { checkBoard, parseBoardRows };



/** 第二步：按已定稿的分镜表编译六段式正文 */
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
}) {
    const parts = shotBasics(input);
    const cards = pickEntities(input.shot, input.entities);
    parts.push(`【全片风格】${input.style || "电影级写实"}`);
    parts.push(`【本段设定卡 · 只能写卡里已有的东西】\n${cards.map(describeCard).join("\n\n")}`);
    parts.push(
        `【空间硬锁 · 照卡落位，一件不许挪】\n- 场景卡「陈设清单」里的每一件都要在 <Subject 1> 里有明确落位（靠哪面墙、在谁的哪一侧、离门几步），不许合并成一件，不许换墙。\n- 「陈设起手状态」逐条写死：门插门闩就写 the double door is bolted shut from the inside；彩电黑屏就写 the television screen stays dark；煤炉生火就写 the coal stove is already burning。不写，模型每镜自己选。\n- 若场景里有柜台／吧台：它是贴墙的长条台面（waist-high narrow counter against the wall），**不是餐桌**；人物站位照卡——一个人在炉边、一个人在柜台后，不许改成两个人隔着一张桌子对坐。\n- 资产图里没有的大件家具，一件都不许加。`,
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
            `【上一段的落幅（本段第一镜的第一帧必须是这一格）】\n${input.prevTail}\n\n三处承接锁定词照写：summary 开头 [reference generation] The segment opens on the carried-over closing frame of 上一镜 and ...；retention_analysis 第一句 [Shot 1] first frame: fully_preserved - the carried-over camera position ...；[Shot 1] 起幅 The frame opens on the carried-over closing frame of 上一镜, holding the same camera position ...。后面把位置、朝向、道具、光、情绪、景别六项逐项展开，只写变化后的新值。`,
        );
    } else {
        parts.push("【本段是场景第一段】三处承接锁定词都不写，[Shot 1] 从新场景起幅。");
    }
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
    return `${shot.no} 末帧：${tail}`;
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
    return { board, prompt: stripFence(fixTimecodes(prompt)), entityIds: [] };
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

/** 出词：单段 → 分镜表 + 六段式正文 */
export async function writeSegment(
    config: AiConfig,
    input: {
        shot: StudioShot;
        script: string;
        scene?: StudioScene;
        entities: StudioEntity[];
        prevTail?: string;
        style: string;
        /** 本段在全集里的序号（0 起），用来算 read/save */
        index?: number;
        /** 已定稿的分镜表；没给就先调 boardSegment 排一次，照样是两步 */
        board?: string;
    },
    onDelta?: (text: string) => void,
    onBoard?: (board: string) => void,
): Promise<WriteResult> {
    // 第一步：排镜。没有分镜表就不许开始写词——机位、镜数、切点在写词之前就得定死
    let board = String(input.board || "").trim();
    if (!board) {
        board = await boardSegment(config, input);
        onBoard?.(board);
    }
    // 第二步：编译。判据只取六段式骨架、承接锁定词、自检清单——运镜构图那些已经排进分镜表了
    const write = await loadSkillContext("shots.write", { hint: input.script.slice(0, 800) });
    const toolHint = `\n\n---\n【完整技能库可查】上面是常用部分。项目技能库还有全文（出词模板、自检表、踩坑册、运镜写法、构图写法、表演写法）。遇到拿不准的细则——某一项的英文怎么落、某个塌点怎么避、某句台词该不该进正文——先调 skill_list 看清单，再调 skill_read 读对应小节，读完再写。不要凭印象编规则。`;
    const writeSystem = write ? `${write.text}\n${toolHint}\n\n---\n${WRITE_SYSTEM}` : `${toolHint}\n\n${WRITE_SYSTEM}`;
    const user = buildWriteUser({ ...input, board });
    const answer = await requestTextModel(
        config,
        [
            { role: "system", content: writeSystem },
            { role: "user", content: user },
        ],
        onDelta,
        { useSkillTools: true },
    );
    const parsed = parseStoryboardOutput(answer);
    parsed.board = board;
    const fatal = fatalIssue(parsed.prompt);
    if (fatal) {
        // 结构崩了不将就：重跑一次，模型偶发漏段很常见
        const retry = await requestTextModel(
            config,
            [
                { role: "system", content: writeSystem },
                { role: "user", content: `${user}\n\n【上一次的错】${fatal}。这次务必把六段（subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music）全部写全，一段不许少。` },
            ],
            onDelta,
        );
        const second = parseStoryboardOutput(retry);
        const stillBad = fatalIssue(second.prompt);
        if (stillBad) throw new Error(`模型没有按六段式返回：${stillBad}。可点「出词」重试。`);
        second.board = board;
        second.entityIds = pickEntities(input.shot, input.entities).map((card) => card.id);
        return second;
    }
    parsed.entityIds = pickEntities(input.shot, input.entities).map((card) => card.id);
    return parsed;
}

/** 结构级错误（必须重跑）；其余只记提示 */
function fatalIssue(prompt: string) {
    if (!prompt || !/subject_definitions\s*:/i.test(prompt)) return "缺 subject_definitions";
    if (!/summary\s*:/i.test(prompt)) return "缺 summary";
    if (!/retention_analysis\s*:/i.test(prompt)) return "缺 retention_analysis";
    if (!/detailed_description\s*:/i.test(prompt)) return "缺 detailed_description";
    if (!/overall_soundscape\s*:/i.test(prompt)) return "缺 overall_soundscape";
    if (!/non_diegetic_music\s*:/i.test(prompt)) return "缺 non_diegetic_music";
    if ((prompt.match(/At\s+00:\d{2}\.\d{3}/g) || []).length < 2) return "时间块少于两处（10 秒段至少两个时间码）";
    if (!/\[Shot\s+1\]/.test(prompt)) return "缺 [Shot 1]";
    if (!/<Subject\s+1>/.test(prompt)) return "缺 <Subject 1>（场景没绑到 Picture 1）";
    return "";
}

/** 出词后自检：段落齐不齐、镜头够不够、时间轴收没收在 10 秒、英文段里混没混中文 */
export function checkPrompt(text: string): string[] {
    const issues: string[] = [];
    const required = [
        "subject_definitions",
        "summary",
        "retention_analysis",
        "detailed_description",
        "overall_soundscape",
        "non_diegetic_music",
    ];
    for (const key of required) {
        if (!new RegExp(`^\\s*${key}\\s*[:：]`, "im").test(text)) issues.push(`缺 ${key}`);
    }
    const times = [...text.matchAll(/At\s+(\d{2}):(\d{2})\.(\d{3})/g)].map((m) => Number(m[1]) * 60 + Number(m[2]) + Number(m[3]) / 1000);
    if (times.length < 2) issues.push("时间块少于两处（10 秒段至少两个时间码）");
    for (let i = 1; i < times.length; i += 1) {
        if (times[i] < times[i - 1]) {
            issues.push("时间码倒退了");
            break;
        }
    }
    if (times.length && Math.max(...times) > 9.6) issues.push("最后一个时间点晚于 00:09.600，H3 会吃掉收尾");
    if (times.length && Math.max(...times) < 8.2) issues.push("最后一个时间点早于 00:08.200，末段两秒以上没有时间块，H3 会自己乱补");
    if (!/\[Shot\s+1\]/.test(text)) issues.push("缺 [Shot 1]");
    if (/^```/m.test(text)) issues.push("带代码围栏");
    if (/^\s*\|.*\|\s*$/m.test(text)) issues.push("正文混了表格竖线");
    // 除台词原句外不许有中文：去掉 (Sx) 说话句与引号内台词再查
    const cleaned = text
        .replace(/\(S\d+\)[^\n]*/g, "")
        .replace(/["“][^"”]*["”]/g, "");
    if (/[\u4e00-\u9fa5]/.test(cleaned)) issues.push("英文段落里混了中文");
    return issues;
}
