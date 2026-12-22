// 编剧层（H3 全链路 L1）接入。
// 规则主体走新包 h3-manga（34 段卡十二栏 / 32 链与环节 / 35 台词排布 / 01 编剧总表），
// 按动作类型（诊断 / 扩写 / 压缩 / 重写 / 台词 / 体检 / 从灵感写）分别组装。
// 输出分两种：report（只诊断，绝不改稿）与 patch（交出可替换的场次正文）。
import type { AiConfig } from "@/stores/use-config-store";
import type { StudioScene, StudioSkill } from "@/types/studio";

import { requestTextModel } from "./studio-extract";
import { loadSkillContext } from "./skill-loader";

export type WriterActionId = "diagnose" | "checkup" | "fix" | "expand" | "compress" | "rewrite" | "dialogue" | "outline";

/** report = 只出报告不动稿；patch = 交出可替换正文 */
export type WriterMode = "report" | "patch";

/** 授权级别：read 只看问题 / local 局部修订 / rewrite 重写成稿（对应 H3-33 01 第三节） */
export type WriterAuth = "read" | "local" | "rewrite";

export type WriterAction = {
    id: WriterActionId;
    label: string;
    /** 一句话说明这个动作会做什么、不会做什么 */
    hint: string;
    mode: WriterMode;
    auth: WriterAuth;
    /** 需要选定目标场次 */
    needTarget: boolean;
    /** 需要用户补一句输入（灵感 / 目标时长 / 改写要求） */
    inputLabel?: string;
    inputPlaceholder?: string;
};

export const WRITER_ACTIONS: WriterAction[] = [
    {
        id: "diagnose",
        label: "诊断（不改稿）",
        hint: "圆桌会诊：指出具体位置、症状、原因、影响范围，一个字的原文都不替换",
        mode: "report",
        auth: "read",
        needTarget: false,
    },
    {
        id: "checkup",
        label: "体检（过门检查）",
        hint: "按新包 A1 故事链三问、34 段卡十二栏、35 台词排布逐场打勾，勾必须指到「哪场哪句」，空栏按 34【五】标出回退",
        mode: "report",
        auth: "read",
        needTarget: false,
    },
    {
        id: "fix",
        label: "按诊断修稿",
        hint: "拿上一轮的诊断报告逐条改，只动报告点到的场次；报告没点到的一字不动，改完逐条销账",
        mode: "patch",
        auth: "rewrite",
        needTarget: false,
    },
    {
        id: "expand",
        label: "扩写",
        hint: "按目标时长扩，同时调结构；补因果、补动作链、补状态链，不是往句子里加形容词注水",
        mode: "patch",
        auth: "rewrite",
        needTarget: false,
        inputLabel: "目标时长 / 扩写要求",
        inputPlaceholder: "例：扩到 3 分钟；或「把第二场的接头戏铺开，加一次试探和一次拒绝」",
    },
    {
        id: "compress",
        label: "压缩",
        hint: "压到目标时长，删的是重复与交代，保的是价值转变与承重物件；不是把台词砍一半了事",
        mode: "patch",
        auth: "rewrite",
        needTarget: false,
        inputLabel: "目标时长 / 压缩要求",
        inputPlaceholder: "例：压到 90 秒",
    },
    {
        id: "rewrite",
        label: "重写这一场",
        hint: "只重写选中的场，前后场一字不动；先提取必须保留的事实再重排",
        mode: "patch",
        auth: "rewrite",
        needTarget: true,
        inputLabel: "这一场要怎么改",
        inputPlaceholder: "例：现在只是交代情况，没有价值转变；改成他从怀疑到确信",
    },
    {
        id: "dialogue",
        label: "台词打磨",
        hint: "只动台词：设定句清零、峰值≤12字常规≤20字、末句翻面；动作与结构不动",
        mode: "patch",
        auth: "local",
        needTarget: false,
        inputLabel: "打磨范围（留空=全篇）",
        inputPlaceholder: "例：只改第二场；或「文达的台词太文，改口语」",
    },
    {
        id: "outline",
        label: "从灵感写",
        hint: "一句话灵感 / 大纲 / 梗 → 完整可拍剧本母稿（会替换当前剧本，先备份）",
        mode: "patch",
        auth: "rewrite",
        needTarget: false,
        inputLabel: "灵感 / 大纲 / 梗",
        inputPlaceholder: "例：一个古董商在菜市场接头，货是一只有裂纹的青瓷碗",
    },
];

export function findWriterAction(id: WriterActionId) {
    return WRITER_ACTIONS.find((item) => item.id === id) || WRITER_ACTIONS[0];
}

/* ------------------------------------------------------------------ */
/* 规则块：全部来自 H3-33，压缩成可注入的施工规范                        */
/* 运行时优先读 public/skills 里的 H3-33 原文（含 references），          */
/* 读不到（离线/未同步）才回退到下面这些压缩块，保证功能不裸奔。          */
/* ------------------------------------------------------------------ */

/**
 * 本项目口径：只在编剧层生效。
 * 与分镜层（h3-manga 的 27/28/05）／出词层（01 骨架 + 33/35）／资产层（h3-character-bible）的 SKILL
 * 冲突时，以那一层为准；本块不裁定其他层的容器、镜数、段长与出词格式。
 */
const PROJECT_RULES = `【本项目口径（只在本层生效；与其他层 SKILL 冲突时以那一层为准）】
1. 本工作台的编剧层只收「片长几分钟」，用"场"作单位写。**允许带数字的只有两处**：场级总长（"这一场约两分钟"）与可拆段数区间（"至少 5 段"，交付门第 8 条要求写在场次头）。段内怎么切、每段几秒、镜数全部由下游分镜层算——编剧层不换算、不预留、不写"每段几秒"。单段容器（10.125 秒／甜区／上浮上限）属分镜层口径，本层不引用、不据它改剧本。
2. 母稿格式以本提示末尾的【母稿格式】与【输出格式】为准。参考资料里的格式示例只作写法参考。
3. 不许用"机器拍不出来"当删戏、并场、砍人物、缩场面的理由。做不到就标执行难度，换拍法，不改剧本。
4. 新包编剧层以"段"（约 10 秒生成段）为单位，本层以"场"为单位，两者不换算、只对齐：段卡十二栏在本层按场填——01 段号写场号（分场1、分场2…）且只写场级时长；段界照写三选一（续接上一场／换场硬切／同场硬切），由下游拆段层换算成段；10「结束时什么变了」与 12「说不出的话／那个细节／温度」照填，它们直接喂六段式第一、二段。`;

const SKILL_ROUTE: Record<string, string> = {
    diagnose: "writer.diagnose",
    checkup: "writer.checkup",
    fix: "writer.fix",
    expand: "writer.expand",
    compress: "writer.compress",
    rewrite: "writer.rewrite",
    dialogue: "writer.polish",
    outline: "writer.outline",
};

const AUTH_BLOCK = `【授权分级（决定你能改到哪，越界即失败）】
1. 只看问题：只指出具体位置、症状、可能原因、影响范围。禁止替换任何原文。
2. 局部修订：允许在原事实、顺序、声音、结构内删重复、补承接、必要补字。禁止新增人物／道具／数字／原话／前史／事件，禁止改动机、因果、关系、知情。
3. 重写成稿：先提取必须保留的事实、关系、选择依据、已建限制、交付目标，再重排。禁止把新写的当成原文已有，禁止把"听说"写成"亲见"、把"打算"改成"完成"。
用户没说范围时按最小改动理解：能局部解决就不扩成重写。`;

const IRON_BLOCK = `【编剧铁律（逐条守）】
1. 只问一个戏剧问题：全片围绕"他能不能____？"，结尾必须回答。与它无关的删。
2. 每场必须有价值转变：从希望到绝望／安全到危险／亲近到疏远／无知到知晓，至少一项变了。没变的场删掉或合并。
3. 写画面不写心理：每个内容都要能被摄影机拍到、被麦克风录到。"她心里一沉"不合格，要落到"谁＋哪件东西＋停在哪"。
4. 铺垫必须回收，回收必须有铺垫：给过特写的道具一定用上；反转前埋过 2-3 条线索且藏在别的事里。
5. 主题不说出来：不进台词、不进旁白。
6. 开头钩子 3 秒内生效，且连着戏剧问题，不用无关噱头。
7. 出场人数不设限：龙套、剪影、群像照写，人数是执行分工问题，不是删人理由。
8. 台词按 H3 算得紧：峰值句 ≤12 字、常规句 ≤20 字；台词行不超过该场行数的四成；同场两个说话人错开轮次。`;

const TEN_BLOCK = `【十类必写（缺一项下游就退回，写的时候一次写够）】
1 人与称呼：每个露脸说话的人第一次出现就给称呼，写明谁怎么叫他。
2 场景：每场三行（地点／时间／在场人），再写清这场画面里出现的一切——陈设、门／窗／门槛／墙头／院门开合、动作落点（挂哪／放哪／磕哪／靠哪）及位置（左右高低、离人多远、开着还是关着）。
3 动作链：每个动作一句——谁＋动词＋落在哪件东西上＋从哪起＋停在哪，外加为什么做。
4 接口：每场结尾写清停在哪：关键道具在谁手上／放在哪／什么形态；场与场怎么接；时间跳跃写多少。
5 行为证据：遇阻第一反应／抢不抢话／发火压还是抬／一个反复出现的小动作，每样至少落到一次实际行为。
6 说话证据：口头禅、句长、咬字松紧、笑与哭的方式，就在台词里体现，不另加说明。
7 身体证据：体能限制、旧伤、惯用手、体态（含胸／外八／腿脚不便）。
8 随身物：1-3 件，至少两次出现在手上／身上；戏眼物写清怎么被用、被夺、被送。
9 声音：这场听得到什么、从哪来、多远、盖不盖台词；四种手法（先声后画／声音突然消失／声音带转场／声音母题）一场里全缺席即不过。
10 节拍：先什么、后什么、到哪一刻转折（写相对前后，不写镜内秒数）。`;

const GATE_BLOCK = `【台词四闸门（顺序固定，一条不过就重写这一场）】
闸门1 设定句清零：解释世界观、前情、人物关系的台词超过 1 句就不合格。其余交给墙上的旧匾、柜台上的老秤、袖口的补丁。
闸门2 句长上限：情绪峰值句超过 12 字、常规句超过 20 字不合格。修法是拆句——一句话变成"一个动作＋半句话"。
闸门3 每场一个承重物件：这一场要有一件上一场已出现过的道具承担双关。首场例外，判据改为"本场首次出场即立住"，且要把它留在可被下一场接走的状态上。不许新造物件。
闸门4 末句翻面：最后一句要让前一句的意思反过来。三种模板：温情→冷酷／日常→威胁／请求→命令。成立三条件：①物件或动作本场或前文已现 ②末句同时激活两个义项 ③翻面处有停顿（写"停住／没说下去"，不写秒数）。`;

const STATE_BLOCK = `【状态链三写（下游会在任意位置切段，切在哪都要截到完整状态）】
凡会变的东西，每变一次写一轮三句：
① 入场态：这一轮开始前它什么样（承接上一轮出场态，不许回到初始态）
② 过程：怎么变的，可见动作与物理后果，不许跳变
③ 出场态：变完停在什么形态、在哪、归谁
范围四类逐项写：人物（干湿／伤／手持物／姿态）、道具（在哪只手／开合／朝向／挂哪／剩多少）、环境（时辰光／天气／门窗／积水／火）、剧情进度。
禁止"还是那样""照旧"这类裸指代。反例：只写"他收起伞进屋"（没有入场态也没有出场态，下游切段后伞会自己弹回撑开）。
每场末尾另留三行：动作停点／情绪停点／手上物件。`;

const H3_BLOCK = `【H3 适配硬口径】
1. 不写景别、机位、运镜、镜数、段内排布、每镜秒数——那些是下游分镜层的事。唯一允许带数字的两处是场级时长（"这一场约两分钟"）与可拆段数区间（"至少 5 段"，给下游段表定规模，见交付门第 8 条）。段内怎么切、每段几秒是分镜层按容器算的，编剧层不换算、不写每段秒数。
2. 每场开头补一行场规模：【场 1】外景·巷口·清晨｜场级时长约__分钟｜可拆段数至少__段。写完就停，不许折算每段几秒。
3. 不按秒数排节拍、不采音乐卡点。
4. 画面文字（招牌、信件、屏幕）尽量不依赖，必须时改旁白念或后期叠字。
5. 精密物理（倒水正好接住、球进洞）改成结果镜头。
6. 换装／跨年龄不设限，标出即可，不许为省事改人物设定。`;

const FORMAT_BLOCK = `【母稿格式】
场次头：分场N：地点，一句话概括（保留用户原有的场次头写法）
画面行：现在时、第三人称，一行一个动作或变化。
台词：角色名：（动作或语气）台词
声音行：只写音效，不写音乐。
不写：景别、机位、运镜、镜数、秒数、配乐、字幕。`;

const OUTPUT_REPORT = `【输出格式】
直接输出中文 Markdown 报告，不要 JSON，不要代码块包裹整篇。
报告必须指到"哪场哪句"，写"整体不错""建议加强"这类空话视为失败。
不要输出改写后的剧本正文——本动作明确不替换原稿。`;

const OUTPUT_PATCH = `【输出格式（严格遵守，否则无法解析）】
用下列分隔符输出，不要加代码块围栏，不要加任何额外说明：

===SCENE 1===
（第 1 场的场次头 + 正文，不写秒数不写机位）
===SCENE 2===
（第 2 场……）
===NOTES===
（变更说明：哪场改了什么、为什么改、依据哪条判据；如有必须提醒的风险也写这里）

规则：
- 只输出你实际改过或新增的场次，没改的场次不要输出。
- 场次序号必须与原文一致；新增的场次接着原文最大序号往下排。
- 每场正文要写完整，不许用"（此处省略）""（保持原样）"。
- 场次头必须原样保留用户原有的写法（如"分场3："）。`;

/* ------------------------------------------------------------------ */
/* 片型路由（H3-33 §2）                                                 */
/* 片型只决定"按什么标准诊断"，不决定内容。                              */
/* ------------------------------------------------------------------ */

type GenreRule = { key: string; name: string; rule: string };

const GENRE_RULES: GenreRule[] = [
    {
        key: "A",
        name: "AI 情绪短片",
        rule: `A · AI 情绪短片（30 秒–3 分钟）
- 观众要的体验：被戳中，想转发给某个人。不是"看懂了"，是"心里动了一下"。
- 结尾判据：回答戏剧问题 + 留一个画面余韵。不许用一句总结把情绪说破，也不许靠反转收尾（反转是 B 的活）。
- 默认结构：故事圈（压缩版）或起承转合。压缩故事圈＝常态 → 打破 → 代价 → 回到常态但已不同。
- 诊断重点：① 情绪有没有积累的台阶（一步到位＝没有积累）② 结尾收在画面上还是收在一句台词上 ③ 有没有为了抒情加没有价值转变的过场。`,
    },
    {
        key: "B",
        name: "反转短片",
        rule: `B · 反转短片（30 秒–3 分钟）
- 观众要的体验："原来是这样！"
- 结尾判据：反转揭示，意料之外、情理之中（欧·亨利式）。反转必须由前面已经埋下的东西支撑，不许凭空翻。
- 默认结构：三段式 + 欧·亨利式结尾。
- 诊断重点：① 信息差有没有埋住（观众不该提前知道）② 反转前是否泄露了答案 ③ 反转之后是否还在拖（该立刻收）④ 反转是否只改解释、不改事实——只改解释是廉价反转。`,
    },
    {
        key: "C",
        name: "梗／二创／喜剧",
        rule: `C · 梗／二创／喜剧（15 秒–1 分钟）
- 观众要的体验：笑，想 @ 朋友。
- 结尾判据：包袱落地后立刻收，不解释、不回味。
- 默认结构：铺垫—升级—爆点。
- 诊断重点：① 铺垫是否够短（超过 1/3 时长就废）② 升级是否只有一层 ③ 爆点后是否还在拖 ④ 有没有解释笑点。`,
    },
    {
        key: "D",
        name: "人物致敬／纪实向",
        rule: `D · 人物致敬／纪实向（30 秒–3 分钟）
- 观众要的体验：认识一个人，被他打动。
- 结尾判据：定格在最高光或最有人味的一刻。
- 默认结构：一个瞬间代替一生（不铺完整生平）。
- 诊断重点：① 有没有用细节替代评价（"他是个好人"是评价，不是细节）② 有没有摆拍感（人物在演"被拍"）③ 是否靠旁白介绍人物而不是让他做事。`,
    },
    {
        key: "G",
        name: "竖屏短剧",
        rule: `G · 竖屏短剧（每集 1–3 分钟，多集）
- 观众要的体验：爽、虐、追下一集。
- 结尾判据：集尾强钩子（断在悬念上，不断在"事情办完了"上）。
- 默认结构：每 15 秒一钩子。
- 诊断重点：① 钩子密度是否够（15 秒一个）② 集尾是否断在悬念上 ③ 是否靠旁白交代前情 ④ 每集有没有独立的爽点/虐点。`,
    },
    {
        key: "H",
        name: "微电影",
        rule: `H · 微电影（5–30 分钟；片长以本次选定的区间为准）
- 观众要的体验：被一个主题打动。与 A 的关键区别：A 靠情绪积累、结尾可以安静；H 靠主题，必须有完整人物弧——常态 → 被推离 → 做出不可逆的选择 → 付出代价 → 主题得到验证。
- 结尾判据：主题揭示 + 留白。主题要靠"最后一个画面、最后一个动作"露出来；不许用台词、旁白、字幕把主题说出来；不许结论式收尾（"他终于明白了……"这类一律删）。
- 默认结构：三幕剧，篇幅约 1 : 2 : 1。
  · 建置（约 1/4）：人物常态 + 被推离常态的那一下。
  · 对抗（约 1/2）：升级的阻碍 + 最低点。
  · 解决（约 1/4）：选择与代价 + 主题验证。
- 幕落点必须是转折，不是"事情告一段落"：第一幕落点＝主角已无法回到开头；第二幕落点＝最低点或最大失去；第三幕落点＝主题成立。
- 短版（8 分钟以内）：三幕仍在，只是每幕只留一个转折、一个承重场面。不许压成两幕，不许砍掉第二幕的最低点。
- 诊断重点：
  ① 有没有一句能说出的主题——是价值判断（如"体面比命重要"），不是情节概括（如"一个人去医院"）。
  ② 三幕比例是否失衡：建置超过 1/3＝进得太慢；解决短于 1/6＝收得太急。
  ③ 主角有没有不可逆的选择。微电影立人物靠"他选了什么、为此失去什么"，不靠事件数量堆；没有选择的剧本，人物是被推着走的。
  ④ 结尾在"说"主题还是"露"主题。
  ⑤ 有没有用旁白／字幕／内心独白替代画面承担信息。`,
    },
];

function genreOf(label?: string): GenreRule | null {
    const text = String(label || "").trim();
    if (!text) return null;
    const head = text.charAt(0).toUpperCase();
    return GENRE_RULES.find((item) => item.key === head) || null;
}

/** 片型标签里的时长区间，如「H · 微电影（5–30 分钟）」→ {min:5,max:30}；没写区间返回 null */
export function genreMinutes(label?: string): { min: number; max: number } | null {
    const hit = String(label || "").match(/(\d+)\s*[–\-—~至到]\s*(\d+)\s*分钟/);
    if (!hit) return null;
    const min = Number(hit[1]);
    const max = Number(hit[2]);
    return min > 0 && max >= min ? { min, max } : null;
}

/**
 * 粗估成片时长：动作行约 4.5 秒、台词行约 3.5 秒。
 * 只用来判断"有没有超出片型选的区间"，不精确到秒——精确值是拆段层算的。
 */
export function estimateSeconds(script: string) {
    const lines = String(script || "")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .filter((line) => !/^分场\s*\d/.test(line) && !/^【场/.test(line) && !/^声音\s*[:：]/.test(line));
    let action = 0;
    let dialogue = 0;
    for (const line of lines) {
        if (/^[^：:]{1,10}[：:]/.test(line)) dialogue += 1;
        else action += 1;
    }
    return Math.round(action * 4.5 + dialogue * 3.5);
}

/* ------------------------------------------------------------------ */
/* 组装提示词                                                          */
/* ------------------------------------------------------------------ */

export type WriterParams = {
    action: WriterActionId;
    script: string;
    /** 目标场次（rewrite 必填，dialogue 可选） */
    targetScene?: StudioScene | null;
    /** 用户补的那一句输入 */
    input?: string;
    /** 片型，如「A · AI 情绪短片」 */
    genre?: string;
    /** 整体风格 */
    style?: string;
    /** 上一轮诊断／体检的报告原文（fix 动作的输入） */
    diagnosis?: string;
    /** 场次表（fix 分批时用来取原文，其他动作用不到） */
    scenes?: StudioScene[];
    /** fix 分批：本次只改这几场 */
    fixScenes?: number[];
};

export async function buildWriterSystem(params: WriterParams, skill?: StudioSkill) {
    const action = findWriterAction(params.action);
    const blocks: string[] = [];

    blocks.push(
        `你是影视剧编剧层的执行者（H3 全链路 L1 编剧层，编号 H3-33）。你服务的不是"写点好看的文字"，而是交出一份下游能直接拿去建资产、切段、出提示词的剧本母稿。`,
    );

    // 规则正文优先从 skill 文件装载（按动作只取相关小节，控住上下文），取不到再回退内置压缩块
    const hint = [params.input, params.genre, params.script.slice(0, 600), params.targetScene?.raw?.slice(0, 400)]
        .filter(Boolean)
        .join("\n");
    const loaded = await loadSkillContext(SKILL_ROUTE[action.id] || "writer.diagnose", { hint });
    if (loaded) {
        blocks.push(loaded.text);
        console.info(`[skill] ${action.id} → ${loaded.report.chars} 字 / ${loaded.report.files.length} 份`, loaded.report.skipped);
    } else {
        console.warn(`[skill] ${action.id} 技能库未装载，本轮回退到工作台内置规则块`);
        blocks.push(AUTH_BLOCK);
        blocks.push(IRON_BLOCK);
        blocks.push(TEN_BLOCK);
        blocks.push(GATE_BLOCK);
        blocks.push(STATE_BLOCK);
        blocks.push(H3_BLOCK);
    }
    blocks.push(PROJECT_RULES);
    blocks.push(FORMAT_BLOCK);

    if (skill?.systemPrompt) {
        blocks.push(`【本项目的解析规范（用户自定义，优先级高于通用默认，但不得违反上面的铁律与闸门）】\n${skill.systemPrompt.slice(0, 2400)}`);
    }

    const ctx: string[] = [];
    if (params.style) ctx.push(`整体影像风格：${params.style}`);
    if (ctx.length) blocks.push(`【本项目条件】\n${ctx.join("\n")}`);

    // 片型：注入完整判据，而不是只丢一个标签
    const genre = genreOf(params.genre);
    if (genre) {
        blocks.push(
            `【片型路由 · 本片按「${genre.name}」的标准诊断与改写】\n${genre.rule}\n\n以上每一条都是判据：诊断时逐条对照，扩写压缩时按这个结构分配篇幅。片型只决定标准，不决定内容——不许因为片型去改用户已有的事实、关系、结局。`,
        );
    }

    // 动作专属指令
    if (params.action === "diagnose") {
        blocks.push(
            `【本次任务：圆桌会诊，只诊断不改稿】
先做"路人复述"：只用原稿信息复述一遍这个故事讲了什么，暴露信息断点。
然后逐条指出问题，每条写四项：位置（哪场哪句，引原句）／症状／可能原因／影响范围（会导致下游哪一环卡住）。
按结构层（行动链、人物选择、信息安排、结尾承诺）→ 叙述层（段落承接、视角距离、节奏）→ 表达层（词语、句式、语气）的顺序排，上层没定不磨下层。
最后给"改到什么程度"的建议：哪些只需局部修订，哪些必须重写成稿。
结尾必须附至少一条真弱点（自评不满意点），禁止捧杀。`,
        );
        blocks.push(OUTPUT_REPORT);
    } else if (params.action === "checkup") {
        blocks.push(
            `【本次任务：体检（编剧层过门），只检查不改写】
按新包逐项打勾，每项必须指到"哪场哪句"，写"已覆盖"不算勾：
一、故事链三问（A1，逐场）：①谁想要什么（及物动词＋对象，不许写"他很难过"）②被什么挡（人挡／环境挡／自己挡）③怎么应对（1–3 个动作级尝试）④结果与变化（关系位移／信息揭露／决定做出，至少一样）。任一问空着写"空"，并写出该场的回退结论。
二、段卡十二栏（34 表，逐场填出来）：02 谁的场（只能一个人名）／03 想要什么／04 为什么现在／05 谁在挡／06 试了什么／07 代价／08 转折点／09 结果／10 结束时什么变了／11 信息差（多知道／少知道／一样多）／12 说不出的话·那个细节·温度。填不出的栏按 34【五】给处理：03 空→回上一场看接什么；05 空→改"自己挡"；06 空→动词太抽象，改具体；08 空→过场，缩短或并到前一段；10 空→这段该删；12 空→回场景看桌上有什么、窗外什么声。08 与 12 都空 → 判过场，标出来。
三、台词（35 表＋04 表）：句末与停顿处一律全角「。」（不用问号／感叹号）；停顿写动作不写"（停顿）"、不算秒；每场有承重物件；末句翻面（指明翻在哪两个字上）。
四、六段式可抄性预检（33 表第一、二段）：每场能不能直接抄出第一段实体清单（02 主场＋12 细节＋05 对手＋空间与光）与第二段 summary（10 什么变了＋03 想要什么＋09 结果）；抄不出就标回本层补哪一栏。
用表格输出，✗ 的项必须写原因、改法和回退到哪一栏，不许"基本通过"。
最后给一行过门判定：编剧层过门：YYYY-MM-DD｜故事链 X/X 场｜段卡空栏 N 处｜台词 X/Y 场合格（数字按实际填）。`,
        );
        blocks.push(OUTPUT_REPORT);
    } else if (params.action === "fix") {
        blocks.push(
            `【本次任务：按诊断报告逐条修稿，报告点到什么就改什么】
下面给的是上一轮会诊的结论。它已经替你判过"改到什么程度"了。你的任务是执行，不是复核授权。

第一件事：读报告里"改到什么程度"那一节（或每条问题后面的建议）。
- 报告标"只需局部修订"的，就做局部修订：删重复、补承接、补字、心理词转可见动作、拆长台词、补动作接口。
- 报告标"必须重写成稿"的，就重写那一场：先在 NOTES 列必须保留清单（事实、关系、选择依据、已建限制），再重排。
- 报告没标级别的，按性质判断：改台词／改动作／补接口＝局部修订；改落点／改结尾／补一场戏／删旁白＝重写成稿。

第二件事：动手改。
- 报告要求"补一场戏""补一个不可逆选择""补一个最低点""删旁白""删补叙段"——这些都是报告下的指令，照做，不算你越界新增。
- 判断越界的唯一标准：报告没提到的，不许自己加；报告提到的，必须加到位。
- 报告点名要删的原句，必须从正文里真的消失。前面加个动作、句子还留着，等于没删。
- 报告说"补过程／补入场态出场态"的，只许把原文已有的那个动作拆细。原文是"走进洗手间，吐了"，你只能补"怎么走进去、蹲下还是扶墙、吐完怎么起身、走出来手里拿什么"。
- 补进去的每个动作，都要能回答一句"这是原文哪个动作的分解"。答不上来的，就是在编戏，删掉。
- 不许新增原文没有的人物、对话对象、事件。原文没人跟他说话，就不许写出一个值机员来问他"这包能过安检吗"。
- 报告说"某场没有价值转变"，就要让这一场真的发生变化（人物处境、关系、知情至少变一项），不是加两句形容词。

【篇幅红线】
单场改后正文不超过 500 字。微电影一场通常在 200–500 字之间，超过 500 字就是在写小说，不是在写剧本。原文很短的场次（不到 100 字）最多补到 400 字，把入场态、过程、出场态写清就够，不许铺开成一场新戏。

第三件事：不许整场不改。
- 每一条报告条目都必须落到实际改动上。
- 只有三种情况可以不改：① 条目指向的场次在剧本里不存在；② 两条条目互相矛盾，改一条必然违反另一条；③ 条目要求的内容与原文事实直接冲突（如要求写"他第一次见到某人"，但原文已写明两人相识十年）。
- 不改的条目，NOTES 必须写清属于上面哪一种，并引原文依据。
- 全部条目里"不改"不得超过四分之一。超过就是没干活，不是谨慎。

第四件事：销账（必须做，不做视为失败）
NOTES 逐条对应，一条一行：
诊断第N条 → 第X场 → 改了什么（具体到改了哪个动作、哪句台词）
诊断第N条 → 不改，属于上述第①/②/③种，依据：……

禁止：
- 不许把诊断报告本身抄进正文
- 不许输出"综合意见""修改建议""建议作者自行处理"
- 不许写"保留原样未动"却不说属于哪一种例外
- 不许以"超出授权"为由整场不改——授权已经由报告判过，你不再判

【输出顺序（硬要求，违反则无法应用）】
1. 先输出所有 ===SCENE n=== 块，一个接一个，中间不许插 NOTES。
2. 最后只输出一个 ===NOTES===，它必须是整篇输出的最后一块，后面不许再出现场次。
3. NOTES 里只写销账，不许写思考过程、不许自我对话（"让我重新处理""不过报告说……"这类一律不写）。
4. 你说改了某一场，那一场的 SCENE 块里就必须是改后的正文；正文原样却声称改了，等于没改。
5. 没改的场次不要输出 SCENE 块。
6. 要整场删掉的（报告判定"这一场删掉不影响全片"），交一个空块：===SCENE n=== 下面只写 [DELETE]，不要写别的内容。不写 [DELETE] 就等于没删。`,
        );
        blocks.push(OUTPUT_PATCH);
    } else if (params.action === "expand") {
        blocks.push(
            `【本次任务：扩写，同时调结构，严禁注水】
扩写不是往句子里加形容词，是补三类东西：①因果链断点（他为什么这么做、这一步非发生不可的理由）②动作链（每个动作的起止与落点）③状态链（每一次变化的三句链）。
补出来的每一场仍要过台词四闸门与十类必写。
目标时长换算：按场说话，不按机器段数说话——一场要能撑起一个完整价值转变（入场态、过程、出场态齐全，约一到两分钟戏）。需要更长的片长就多写场，需要更短就删掉没有价值转变的场，不许把一场戏压成提纲。
不许为了凑时长加没有价值转变的过场。`,
        );
        blocks.push(OUTPUT_PATCH);
    } else if (params.action === "compress") {
        blocks.push(
            `【本次任务：压缩，删交代不删转折】
先保四样：戏剧问题、每场的价值转变、承重物件、末句翻面。删的是重复交代、可合并的过场、无行为证据的描写。
合并场次时在 NOTES 里说明合并了哪几场、为什么。
压缩后台词仍要过四闸门（设定句≤1、峰值≤12字、常规≤20字）。`,
        );
        blocks.push(OUTPUT_PATCH);
    } else if (params.action === "rewrite") {
        blocks.push(
            `【本次任务：只重写指定的这一场，前后场一字不动】
先列"必须保留清单"（事实、关系、选择依据、已建限制），再重排。清单可以写在 NOTES 里。
这一场必须独立成立：有自己的价值转变、自己的承重物件、自己的末句翻面。
如果这一场的问题其实出在前后场（信息没铺够、钩子没接住），在 NOTES 里明说，不要偷偷改别场。`,
        );
        blocks.push(OUTPUT_PATCH);
    } else if (params.action === "dialogue") {
        blocks.push(
            `【本次任务：只打磨台词，动作与结构不动】
逐句过四闸门：设定句超过 1 句的删到 1 句；峰值句压到 12 字内、常规句压到 20 字内；末句做成翻面。
保住的：否定、限定、归因、先后、并行关系——修辞性改写不许把这些改掉。
不同角色不能一个腔：按说话证据（口头禅、句长、咬字）区分。
只输出台词有改动的场次，画面行原样带回。`,
        );
        blocks.push(OUTPUT_PATCH);
    } else {
        const range = genreMinutes(params.genre);
        const size = range
            ? `【本次片长 · 你选的区间就是边界】\n片型选的是 ${range.min}–${range.max} 分钟。按每分钟约 1.5 场、每场 200–450 字换算：\n· 全篇 **${Math.max(2, Math.round(range.min * 1.5))}–${Math.max(4, Math.round(range.max * 1.5))} 场**\n· 全篇正文净字数约 **${Math.max(2, Math.round(range.min * 1.5)) * 200}–${Math.max(4, Math.round(range.max * 1.5)) * 450} 字**\n少于 ${range.min} 分钟是戏不够，多于 ${range.max} 分钟是多写了——超上限程序会直接压掉多余的戏，压的时候不会挑你想压的那一场，所以第一次就写准。\n（这里只给分钟和场；多少段是拆解层按机器容器算的，你不用管。）`
            : "";
        blocks.push(
            `【本次任务：从灵感／大纲写成完整可拍母稿】
先淘汰第一反应（第一个冒出来的故事核默认是所有人都会想到的那个，先当反面参照放下），在 NOTES 里写明淘汰了什么、为什么。
定一个戏剧问题、每场的价值转变、开头 3 秒钩子、结尾怎么回答。
每场要能独立撑起一次价值转变（入场态／过程／出场态齐全）；只够一个孤立动作、撑不起转变的，并入相邻场。
交出的母稿要一次写够十类必写与四闸门，不许下游退回。`,
        );
        if (size) blocks.push(size);
        blocks.push(OUTPUT_PATCH);
    }

    return blocks.join("\n\n");
}

export function buildWriterUser(params: WriterParams) {
    const action = findWriterAction(params.action);
    const parts: string[] = [];

    if (params.action === "outline") {
        parts.push(`【灵感／大纲】\n${(params.input || "").trim() || "（未提供，请按下方剧本现有内容推断一个方向）"}`);
        if (params.script.trim()) parts.push(`【现有剧本（可作素材参考）】\n${params.script.slice(0, 12000)}`);
        return parts.join("\n\n");
    }

    if (params.targetScene) {
        parts.push(`【本次目标场次】第 ${params.targetScene.index} 场：${params.targetScene.title}`);
    }
    if (params.input?.trim()) {
        parts.push(`【用户要求】\n${params.input.trim()}`);
    }

    if (params.fixScenes?.length && params.scenes?.length) {
        // 分批修稿：只给这一批的场次原文，配全剧场次表做上下文。
        // 一次喂整部剧本会让模型错位、把某场正文标成另一场。
        const picked = params.scenes.filter((item) => params.fixScenes!.includes(item.index));
        parts.push(
            `【本次只改这几场，其他场次一律不动、也不要输出】\n` +
                picked.map((item) => `=== 第 ${item.index} 场 ===\n${item.title}\n${item.raw}`).join("\n\n"),
        );
        parts.push(
            `【全剧场次表（只为了解上下文，不要改，也不要输出）】\n` +
                params.scenes.map((item) => `第 ${item.index} 场：${item.title}`).join("\n"),
        );
    } else {
        parts.push(`【剧本全文】\n${params.script.slice(0, 20000)}`);
        if (params.script.length > 20000) {
            parts.push(`（剧本超过 20000 字，上面只给了前 20000 字；如果结论依赖后面的内容，请在报告里说明）`);
        }
    }
    // 诊断报告放在剧本之后：先看原文，再对着报告定位要改的地方
    if (params.diagnosis?.trim()) {
        parts.push(`【诊断报告（上一轮会诊结论，要逐条修的就是这个）】\n${params.diagnosis.trim().slice(0, 12000)}`);
        if (params.diagnosis.length > 12000) {
            parts.push(`（报告超过 12000 字，上面只给了前 12000 字；没覆盖到的条目在 NOTES 里说明，不要假装修过）`);
        }
    }
    void action;
    return parts.join("\n\n");
}

/* ------------------------------------------------------------------ */
/* 输出解析                                                            */
/* ------------------------------------------------------------------ */

export type ScenePatch = {
    index: number;
    /** 场次头（可能为空，空则沿用原场次标题） */
    title: string;
    body: string;
    /** 整场删除（正文写 [DELETE] 时置位） */
    deleted?: boolean;
};

export type WriterOutput = {
    /** report 模式的正文 */
    report: string;
    /** patch 模式解析出的场次块 */
    patches: ScenePatch[];
    /** 变更说明 */
    notes: string;
    /** patch 模式解析失败时的原始文本（用于兜底展示） */
    raw: string;
};

const SCENE_HEAD_RE = /^(?:场次|场景|分场|场)\s*[0-9０-９一二三四五六七八九十百零]+\s*[：:、.．]|^第\s*[0-9０-９一二三四五六七八九十百零]+\s*[场幕]|^【\s*(?:场次|场景|分场)|^(?:SCENE|INT\.|EXT\.)/i;

/** 按场次头把正文切成场（给 applyScenePatches 兜底用，不依赖已切好的 scenes） */
function splitScriptByHead(script: string) {
    const out: { title: string; raw: string }[] = [];
    let cur: { title: string; raw: string } | null = null;
    for (const line of String(script || "").split("\n")) {
        const text = line.trim();
        if (!text) continue;
        if (SCENE_HEAD_RE.test(text)) {
            if (cur) out.push(cur);
            cur = { title: text, raw: "" };
        } else if (cur) {
            cur.raw += (cur.raw ? "\n" : "") + text;
        }
    }
    if (cur) out.push(cur);
    return out;
}

export function parseWriterOutput(mode: WriterMode, raw: string, opts?: { allowHeadFallback?: boolean }): WriterOutput {
    const text = String(raw || "").replace(/\r\n/g, "\n");
    if (mode === "report") {
        return { report: stripFence(text).trim(), patches: [], notes: "", raw: text };
    }

    const blocks: ScenePatch[] = [];
    const lines = text.split("\n");
    let current: { index: number; lines: string[] } | null = null;
    const notesLines: string[] = [];
    let inNotes = false;
    let sawMarker = false;

    for (const line of lines) {
        const sceneMark = line.match(/^===+\s*SCENE\s*([0-9]+)\s*===+\s*$/i);
        if (sceneMark) {
            sawMarker = true;
            if (current) blocks.push(finishBlock(current));
            current = { index: Number(sceneMark[1]) || blocks.length + 1, lines: [] };
            inNotes = false;
            continue;
        }
        if (/^===+\s*(NOTES?|说明|变更说明)\s*===+\s*$/i.test(line)) {
            sawMarker = true;
            if (current) {
                blocks.push(finishBlock(current));
                current = null;
            }
            // 模型偶尔会输出两段 NOTES（中间还夹着场次）：以最后一段为准，避免销账重复
            notesLines.length = 0;
            inNotes = true;
            continue;
        }
        if (inNotes) {
            notesLines.push(line);
        } else if (current) {
            current.lines.push(line);
        }
    }
    if (current) blocks.push(finishBlock(current));

    if (!sawMarker) {
        // 整篇重写（从灵感写）时，模型常直接按「分场1：」写，不带 ===SCENE=== 分隔符。
        // 这时按场次头切，让它能直接写回剧本页；局部改稿不启用这条，否则会把单场错位成第 1 场。
        if (opts?.allowHeadFallback) {
            const parts = splitScriptByHead(text);
            if (parts.length) {
                return {
                    report: "",
                    patches: parts.map((item, index) => ({ index: index + 1, title: item.title, body: item.raw })),
                    notes: "",
                    raw: text,
                };
            }
        }
        // 模型没按格式来：整段当 NOTES 展示，不强行套用，避免把报告写进剧本
        return { report: "", patches: [], notes: "", raw: text };
    }

    return {
        report: "",
        patches: blocks.filter((item) => item.deleted || item.body.trim()),
        notes: notesLines.join("\n").trim(),
        raw: text,
    };
}

/** 整场删除的标记：模型诊断出"这一场删掉不影响全片"时，交一个 [DELETE] 块 */
const DELETE_MARK_RE = /^[\[（(【]?\s*(?:DELETE|DELETED|删除|整场删除|删场|删)\s*[\]）)】]?\s*$/i;

function finishBlock(block: { index: number; lines: string[] }): ScenePatch {
    const body = block.lines.join("\n").trim();
    const first = body.split("\n")[0]?.trim() || "";
    if (body && DELETE_MARK_RE.test(body.replace(/\s+/g, ""))) {
        return { index: block.index, title: "", body: "", deleted: true };
    }
    if (first && SCENE_HEAD_RE.test(first)) {
        return { index: block.index, title: first, body: body.split("\n").slice(1).join("\n").trim() };
    }
    return { index: block.index, title: "", body };
}

function stripFence(text: string) {
    const trimmed = text.trim();
    const fence = trimmed.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
    return fence ? fence[1] : trimmed;
}

/* ------------------------------------------------------------------ */
/* 应用改动                                                            */
/* ------------------------------------------------------------------ */

export type ApplyResult = {
    script: string;
    /** 实际替换／新增的场次序号 */
    changed: number[];
    /** 没找到对应场次的序号 */
    missed: number[];
};

/**
 * 核对「销账」是否真的落地。
 *
 * 实测教训：模型写 NOTES 时会把"本来打算怎么改"当成"已经改了"写出来，
 * 甚至描述一个正文里根本不存在的版本（说把碗搁在洗手台，正文里是肉）。
 * 所以模型自述只能当参考，必须拿 patches 与原文逐条对账。
 */
export type FixClaim = { no: string; scene: number };

export type FixClaimCheck = {
    /** NOTES 里声称动过的条目 */
    claimed: FixClaim[];
    /** 声称改了，但交了这一场且正文与原文一字不差 */
    unfulfilled: FixClaim[];
    /** 声称改了，但压根没交这一场 */
    missing: FixClaim[];
};

const CN_DIGITS: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function parseNo(text: string): number {
    const digits = text.replace(/[０-９]/g, (ch) => String(ch.charCodeAt(0) - 0xff10));
    if (/^\d+$/.test(digits)) return Number(digits);
    if (text === "十") return 10;
    if (text.includes("十")) {
        const [head, tail] = text.split("十");
        return (CN_DIGITS[head] || 0) * 10 + (CN_DIGITS[tail] || 0);
    }
    return CN_DIGITS[text] || 0;
}

/** 从诊断报告里抓出被点名的场次号（"第2场""第 2、3 场"），用于 fix 分批 */
export function scenesFromDiagnosis(text: string): number[] {
    const found = new Set<number>();
    const re = /第\s*([0-9０-９一二三四五六七八九十]+(?:\s*[、,，和]\s*[0-9０-９一二三四五六七八九十]+)*)\s*场/g;
    let match: RegExpExecArray | null = re.exec(text);
    while (match) {
        for (const part of match[1].split(/[、,，和\s]+/).filter(Boolean)) {
            const value = parseNo(part);
            if (value > 0) found.add(value);
        }
        match = re.exec(text);
    }
    return [...found].sort((a, b) => a - b);
}

/** 从场次头里取场次号（"分场3：机场" → 3），取不到返回 0 */
function sceneNoFromTitle(title: string): number {
    const match = String(title || "").match(/^(?:场次|场景|分场|场)\s*([0-9０-９一二三四五六七八九十]+)|^第\s*([0-9０-９一二三四五六七八九十]+)\s*[场幕]/);
    if (!match) return 0;
    return parseNo(match[1] || match[2] || "");
}

export function verifyFixClaims(notes: string, scenes: StudioScene[], patches: ScenePatch[]): FixClaimCheck {    const claimed: FixClaim[] = [];
    const seen = new Set<string>();
    // 认 "诊断第1条 → 第2场" / "诊断第 1 条 → 第 2、3 场" / 全角箭头
    const re = /诊断\s*第\s*([0-9０-９一二三四五六七八九十]+)\s*条\s*[→\-—>⇒]+\s*第\s*([0-9０-９一二三四五六七八九十、,，和\s]+?)\s*场/g;
    let match: RegExpExecArray | null = re.exec(notes);
    while (match) {
        const no = match[1];
        const nums = match[2]
            .split(/[、,，和\s]+/)
            .filter(Boolean)
            .map(parseNo)
            .filter((value) => value > 0);
        for (const scene of nums) {
            const key = `${no}:${scene}`;
            if (seen.has(key)) continue;
            seen.add(key);
            claimed.push({ no, scene });
        }
        match = re.exec(notes);
    }

    const unchanged = new Set(findUnchangedPatches(scenes, patches));
    const delivered = new Set(patches.map((item) => item.index));
    const unfulfilled: FixClaim[] = [];
    const missing: FixClaim[] = [];
    for (const item of claimed) {
        if (!delivered.has(item.scene)) missing.push(item);
        else if (unchanged.has(item.scene)) unfulfilled.push(item);
    }
    return { claimed, unfulfilled, missing };
}

/**
 * 正文末尾没有收尾标点，多半是被截断了。
 *
 * 实测遇到过：模型写到"纸袋贴着胸"就停，正文不完整。
 * 这种半截稿如果直接采纳，会把剧本写坏，必须提示出来。
 */
export function looksTruncated(text: string): boolean {
    const trimmed = String(text || "").trim();
    if (trimmed.length < 120) return false;
    return !/[。！？…”"』」）)]$/.test(trimmed);
}

/**
 * 揪"假改动"：patch 交了某一场，但正文与原文一字不差。
 *
 * 实测会遇到：模型在 NOTES 里写"我删掉了那句台词"，而对应的 SCENE 块仍是原样。
 * 这不是格式错误，是内容没落地，必须让用户看见。
 */
export function findUnchangedPatches(scenes: StudioScene[], patches: ScenePatch[]): number[] {
    const norm = (text: string) => String(text || "").replace(/\s+/g, "");
    const unchanged: number[] = [];
    for (const patch of patches) {
        if (patch.deleted) continue;
        const origin = scenes[patch.index - 1];
        if (!origin) continue;
        if (norm(origin.raw) === norm(patch.body)) unchanged.push(patch.index);
    }
    return unchanged;
}

/**
 * 把 patch 应用到剧本。按场次序号替换正文，序号超出原有场数的追加为新场。
 * 拼回时沿用原场次标题（除非 patch 自带场次头）。
 */
export function applyScenePatches(script: string, scenes: StudioScene[], patches: ScenePatch[]): ApplyResult {
    // 没切过场次（scenes 为空）时，必须拿正文现场切一遍再合并。
    // 否则"只输出改过场次"的补丁会把未改场次全部冲掉，正文只剩改过的那几场。
    const next = scenes.length
        ? scenes.map((item) => ({ title: item.title, raw: item.raw }))
        : splitScriptByHead(script);
    const changed: number[] = [];
    const missed: number[] = [];
    const removed = new Set<number>();

    for (const patch of patches) {
        const at = patch.index - 1;
        if (at < 0) {
            missed.push(patch.index);
            continue;
        }
        if (patch.deleted) {
            if (at < next.length) {
                removed.add(at);
                changed.push(patch.index);
            } else {
                missed.push(patch.index);
            }
            continue;
        }
        if (at < next.length) {
            const title = patch.title || next[at].title;
            next[at] = { title, raw: patch.body };
            changed.push(patch.index);
        } else if (at === next.length) {
            next.push({ title: patch.title || `第 ${at + 1} 场`, raw: patch.body });
            changed.push(patch.index);
        } else {
            // 中间跳号：按顺序补空位，避免场次错乱
            while (next.length < at) {
                next.push({ title: `第 ${next.length + 1} 场`, raw: "" });
            }
            next.push({ title: patch.title || `第 ${at + 1} 场`, raw: patch.body });
            changed.push(patch.index);
        }
    }

    const joined = next
        .filter((_item, index) => !removed.has(index))
        .filter((item) => item.raw.trim() || item.title.trim())
        .map((item) => `${item.title}\n${item.raw}`.trim())
        .join("\n\n");

    void script;
    return { script: joined, changed, missed };
}

/* ------------------------------------------------------------------ */
/* 行级 diff（预览用）                                                  */
/* ------------------------------------------------------------------ */

export type DiffLine = { type: "same" | "add" | "del"; text: string };

/** 行级 LCS diff。剧本几万字时上限 4000 行，超出直接标记为整块变化。 */
export function diffLines(before: string, after: string): DiffLine[] {
    const a = before.replace(/\r\n/g, "\n").split("\n");
    const b = after.replace(/\r\n/g, "\n").split("\n");
    if (a.length * b.length > 4_000_000) {
        return [
            ...a.map((text) => ({ type: "del" as const, text })),
            ...b.map((text) => ({ type: "add" as const, text })),
        ];
    }

    const n = a.length;
    const m = b.length;
    // dp[i][j] = a[i..] 与 b[j..] 的 LCS 长度，用 Uint16Array 压内存
    const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }

    const out: DiffLine[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            out.push({ type: "same", text: a[i] });
            i += 1;
            j += 1;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            out.push({ type: "del", text: a[i] });
            i += 1;
        } else {
            out.push({ type: "add", text: b[j] });
            j += 1;
        }
    }
    while (i < n) {
        out.push({ type: "del", text: a[i] });
        i += 1;
    }
    while (j < m) {
        out.push({ type: "add", text: b[j] });
        j += 1;
    }
    return out;
}

/* ------------------------------------------------------------------ */
/* 执行                                                                */
/* ------------------------------------------------------------------ */

export async function runWriter(config: AiConfig, params: WriterParams, skill?: StudioSkill, onDelta?: (text: string) => void) {
    const action = findWriterAction(params.action);
    if (action.id !== "outline" && !params.script.trim()) {
        throw new Error("剧本是空的：先导入或粘贴剧本，再让编剧层动手");
    }
    if (action.needTarget && !params.targetScene) {
        throw new Error(`「${action.label}」需要先选定一个场次`);
    }

    // 按诊断修稿：分批执行。一次改太多场，模型会错位、还会编销账。
    if (action.id === "fix" && params.diagnosis?.trim() && params.scenes?.length) {
        return runFixBatched(config, params, skill, onDelta);
    }

    const system = await buildWriterSystem(params, skill);
    const user = buildWriterUser(params);
    const raw = await requestTextModel(
        config,
        [
            { role: "system", content: system },
            { role: "user", content: user },
        ],
        onDelta,
    );
    if (!raw.trim()) throw new Error("模型返回空内容，可能是 maxTokens 不够或思考过程占满了预算");

    // 从灵感写：片型选的分钟区间就是边界。超上限自动压一次，不留给用户手动删
    const parseOpts = action.id === "outline" ? { allowHeadFallback: true } : undefined;
    if (action.id === "outline") {
        const range = genreMinutes(params.genre);
        const sec = estimateSeconds(raw);
        if (range && sec > range.max * 60) {
            const over = Math.round((1 - (range.max * 60) / sec) * 100);
            const squeezed = await requestTextModel(config, [
                {
                    role: "system",
                    content: `你是剪辑师。这一稿按画面估算约 ${sec} 秒，用户选的片长区间是 ${range.min}–${range.max} 分钟，超了上限。
把它压到 ${range.max} 分钟以内：动作行要删掉约 ${over}%。
只许删，不许加、不许改写已有动作。删的顺序：先删反复出现的同一个动作（"掏出／攥紧／放进"这类重复段落），再删没有价值转变的过场，最后合并同类场次。
价值转变、转折、承重物件、人物一个都不许删。场次头保留，场次号重排成连续的。
只输出压好的剧本正文，不要说明。`,
                },
                { role: "user", content: raw },
            ]);
            if (squeezed.trim() && estimateSeconds(squeezed) < sec) {
                return parseWriterOutput(action.mode, squeezed, parseOpts);
            }
        }
    }

    return parseWriterOutput(action.mode, raw, parseOpts);
}

/** 每批最多改几场。两场是实测比较稳的量，再多就开始串场。 */
const FIX_BATCH_SIZE = 2;

async function runFixBatched(
    config: AiConfig,
    params: WriterParams,
    skill: StudioSkill | undefined,
    onDelta?: (text: string) => void,
): Promise<WriterOutput> {
    const all = params.scenes || [];
    const known = new Set(all.map((item) => item.index));
    const named = scenesFromDiagnosis(params.diagnosis || "").filter((index) => known.has(index));
    const list = named.length ? named : all.map((item) => item.index);
    if (!list.length) throw new Error("没有可修的场次：先确认剧本已解析出场次");

    const batches: number[][] = [];
    for (let i = 0; i < list.length; i += FIX_BATCH_SIZE) batches.push(list.slice(i, i + FIX_BATCH_SIZE));

    const originOf = (index: number) => all.find((item) => item.index === index)?.raw || "";
    const sameText = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

    const patches: ScenePatch[] = [];
    const notes: string[] = [];

    for (let i = 0; i < batches.length; i += 1) {
        const batch = batches[i];
        onDelta?.(`【第 ${i + 1}/${batches.length} 批：第 ${batch.join("、")} 场】正在改…\n`);
        const first = await fixOneBatch(config, params, skill, batch);

        // 交了原文等于没改：催一次，只催没落地的场次
        const landed = new Set(
            first.patches.filter((item) => item.deleted || !sameText(item.body, originOf(item.index))).map((item) => item.index),
        );
        const pending = batch.filter((index) => !landed.has(index));
        let result = first;
        if (pending.length) {
            onDelta?.(`　第 ${pending.join("、")} 场没落地（正文与原文相同或没交），再催一次…\n`);
            const second = await fixOneBatch(
                config,
                params,
                skill,
                pending,
                `第 ${pending.join("、")} 场你上一轮交的正文与原文一字不差，或者根本没交，等于没改。这一轮必须真的动手：照诊断报告里落在这些场次上的条目改，改后的正文要能看出差别。`,
            );
            const merged = [...result.patches];
            for (const patch of second.patches) {
                const at = merged.findIndex((item) => item.index === patch.index);
                if (at >= 0) merged[at] = patch;
                else merged.push(patch);
            }
            result = { patches: merged, notes: [result.notes, second.notes].filter(Boolean).join("\n") };
        }

        patches.push(...result.patches);
        if (result.notes.trim()) notes.push(`【第 ${batch.join("、")} 场】\n${result.notes.trim()}`);
    }

    if (!patches.length) {
        return { report: "", patches: [], notes: notes.join("\n\n"), raw: "模型这一轮没有交出任何场次改动。" };
    }
    return { report: "", patches, notes: notes.join("\n\n"), raw: "" };
}

/** 改一批场次；只接受这一批点名场次，场次号以场次头为准 */
async function fixOneBatch(
    config: AiConfig,
    params: WriterParams,
    skill: StudioSkill | undefined,
    batch: number[],
    reminder?: string,
): Promise<{ patches: ScenePatch[]; notes: string }> {
    const sub: WriterParams = { ...params, fixScenes: batch };
    const user = reminder ? `${buildWriterUser(sub)}\n\n【上一轮的问题】\n${reminder}` : buildWriterUser(sub);
    const raw = await requestTextModel(config, [
        { role: "system", content: await buildWriterSystem(sub, skill) },
        { role: "user", content: user },
    ]);
    if (!raw.trim()) return { patches: [], notes: "" };

    const out = parseWriterOutput("patch", raw);
    const patches: ScenePatch[] = [];
    for (const patch of out.patches) {
        // 场次号以场次头为准：模型常把 A 场正文标成 B 场，这里纠正
        const realIndex = sceneNoFromTitle(patch.title) || patch.index;
        if (!batch.includes(realIndex)) continue;
        patches.push({ ...patch, index: realIndex });
    }
    return { patches, notes: out.notes.trim() };
}
