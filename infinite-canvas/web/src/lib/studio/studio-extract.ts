// 剧本 → 设定层实体的提取。优先走文本模型，失败或未配置时降级为规则提取。
import { nanoid } from "nanoid";

import { LOCAL_GATEWAY_ORIGIN } from "@/constant/app-mode";
import { isLocalGatewayBase, readLocalCloudProvider } from "@/lib/local-provider";
import { buildExtractSystem, compileScenePatterns } from "@/lib/studio/skills";
import { loadSkillContext } from "@/lib/studio/skill-loader";
import { runSkillTool, skillTools } from "@/lib/studio/skill-tools";
import { requestImageQuestion } from "@/services/api/image";
import { resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import type { StudioEntity, StudioEntityField, StudioEntityKind, StudioScene, StudioSkill } from "@/types/studio";

export type DraftEntity = {
    kind: StudioEntityKind;
    name: string;
    sourceText: string;
    prompt: string;
    fields: StudioEntityField[];
};

export type ExtractResult = {
    style: string;
    entities: DraftEntity[];
    /** 用了哪条通道：model 或 rule */
    engine: "model" | "rule";
    /** 走规则时的原因（模型没配 / 调用失败的具体报错），给用户看 */
    modelError?: string;
};

const EXTRACT_SYSTEM = [
    "你是影视剧的剧本统筹。任务是从剧本里提取「设定层」需要的实体，供后续文生图建立视觉基准。",
    "只输出一个 JSON 对象，不要输出 markdown 代码块标记，不要任何解释文字。",
    "",
    "JSON 结构：",
    '{"style":"整体影像风格，如 电影级写实 / 民国复古胶片","entities":[{"kind":"character|scene|prop","name":"实体名","sourceText":"剧本中关于它的原文片段","prompt":"可直接用于文生图的中文提示词","fields":[{"label":"字段名","value":"字段值"}]}]}',
    "",
    "提取规则：",
    "1. character：剧本里出现的人。name 用人名；只有称谓没有名字时保留称谓（如 老妈子）。",
    "2. scene：地点或空间。prompt 必须写成空镜环境描述，不写人物、不写剧情。",
    "3. prop：有戏剧功能或反复出现的物件（首饰、信件、武器、食物等）。一次性背景杂物不要提。",
    "4. prompt 只写视觉可见的信息：外观、服饰、材质、光线、构图、景别。禁止写剧情、心理、台词。",
    "5. prompt 长度 40 到 120 字，逗号分隔的短语，不要完整句子。",
    "6. fields 按类型给：character 用 时代基底/服饰/发型/显著特征；scene 用 空间结构/光线/材质；prop 用 材质/尺寸/状态。",
    "7. 同一实体只出现一次，不要重复。",
    "8. 实体数量控制在 30 个以内，优先主角、主场景、关键道具。",
].join("\n");

function parseJsonLoose(text: string): unknown {
    let body = String(text || "").trim();
    const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) body = fence[1].trim();
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start) body = body.slice(start, end + 1);
    return JSON.parse(body);
}

function normalizeFields(value: unknown): StudioEntityField[] {
    if (!Array.isArray(value)) return [];
    return value
        .map((item) => {
            const record = item as Record<string, unknown>;
            const label = String(record?.label ?? "").trim();
            const text = String(record?.value ?? "").trim();
            return label && text ? { label, value: text } : null;
        })
        .filter((item): item is StudioEntityField => Boolean(item));
}

function normalizeDraft(value: unknown): DraftEntity | null {
    const record = value as Record<string, unknown>;
    const kind = String(record?.kind ?? "").trim() as StudioEntityKind;
    if (kind !== "character" && kind !== "scene" && kind !== "prop") return null;
    const name = String(record?.name ?? "").trim();
    if (!name) return null;
    return {
        kind,
        name,
        sourceText: String(record?.sourceText ?? "").trim(),
        prompt: String(record?.prompt ?? "").trim(),
        fields: normalizeFields(record?.fields),
    };
}

function dedupe(drafts: DraftEntity[]): DraftEntity[] {
    const seen = new Map<string, DraftEntity>();
    for (const draft of drafts) {
        const key = `${draft.kind}:${draft.name}`;
        const exist = seen.get(key);
        if (!exist) {
            seen.set(key, draft);
            continue;
        }
        if (!exist.prompt && draft.prompt) exist.prompt = draft.prompt;
        if (!exist.sourceText && draft.sourceText) exist.sourceText = draft.sourceText;
        if (exist.fields.length < draft.fields.length) exist.fields = draft.fields;
    }
    return [...seen.values()];
}

/** 按场次切分剧本。认不出场次标记时整篇算一场。skill 决定用哪套场次头规则。 */
export function splitScenes(script: string, skill?: StudioSkill | null): StudioScene[] {
    const text = String(script || "").replace(/\r\n/g, "\n");
    if (!text.trim()) return [];
    const lines = text.split("\n");
    const matchers = compileScenePatterns(skill);
    const isSceneHead = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.length > 60) return false;
        return matchers.some((pattern) => pattern.test(trimmed));
    };
    const scenes: StudioScene[] = [];
    let currentTitle = "";
    let buffer: string[] = [];
    const flush = () => {
        if (!currentTitle && !buffer.join("").trim()) return;
        scenes.push({
            id: nanoid(),
            index: scenes.length + 1,
            title: currentTitle || (scenes.length ? `第 ${scenes.length + 1} 段` : "全文"),
            raw: buffer.join("\n").trim(),
        });
        buffer = [];
    };
    for (const line of lines) {
        if (isSceneHead(line)) {
            // 第一个场次标题之前的抬头（片名/时间背景）不单独成场，并进第一场
            if (currentTitle || scenes.length) flush();
            currentTitle = line.trim();
        } else {
            buffer.push(line);
        }
    }
    flush();
    return scenes.length ? scenes : [{ id: nanoid(), index: 1, title: "全文", raw: text.trim() }];
}

/** 场次标题 → 卡片名：去掉「分场1：」这类前缀，太长的按第一个逗号截短 */
export function sceneNameOf(title: string) {
    let name = String(title || "").trim().replace(/^【\s*/, "").replace(/\s*】$/, "");
    name = name
        .replace(/^(场次|场景|分场|场)\s*[0-9０-９一二三四五六七八九十百零]*\s*[】\]：:、.．]?\s*/, "")
        .replace(/^第\s*[0-9０-９一二三四五六七八九十百零]+\s*[场幕]\s*[】\]：:、.．]?\s*/, "")
        .replace(/^(SCENE|INT\.|EXT\.)\s*[\d.]*\s*[：:、.．]?\s*/i, "")
        .replace(/\s+/g, "");
    if (name.length > 8) {
        const head = name.split(/[，,。；;、]/)[0];
        name = head.length >= 2 ? head : name.slice(0, 8);
    }
    return name;
}

const SPEAKER_STOPWORDS = new Set([
    "旁白", "字幕", "画外音", "画外", "内心", "众人", "所有人", "他们", "她们", "我们", "你们",
    "时间", "地点", "场景", "场次", "备注", "注释", "说明", "提要", "梗概", "主题",
    "景别", "镜头", "画面", "构图", "转场", "音乐", "音效", "配音", "特效",
    "道具", "服装", "化妆", "美术", "灯光", "摄影", "导演", "编剧",
    "闪回", "淡入", "淡出", "切至", "全景", "特写", "近景", "中景", "远景", "空镜",
    "时间背景", "背景", "核心", "主线", "时间线", "分场", "人物", "风格", "基调", "简介", "概述", "关键词",
]);

/** 表头行（时间背景：/核心：/主线：）不是人物 */
const HEADER_HINT = /(背景|线索|核心|主线|提要|梗概|简介|概述|备注|说明|提示|标签|关键词|风格|基调|时间|地点|场次|分场)/;

/** 常见的「人物+动作」里，动作前面的两字词大多不是人名 */
const NAME_BLACKLIST = new Set([
    "时候", "这时", "那时", "现在", "刚才", "之后", "然后", "于是", "接着", "随即", "立刻", "马上", "突然", "忽然",
    "终于", "已经", "仍然", "依然", "只是", "但是", "因为", "所以", "如果", "虽然", "一边", "一直", "一下", "一声",
    "一眼", "一会", "半天", "半晌", "两人", "三人", "众人", "大家", "自己", "对方", "男人", "女人", "老人", "孩子",
    "声音", "眼神", "目光", "脸色", "表情", "手里", "身上", "心里", "嘴里", "头上", "脚下", "门口", "街上", "路边",
    "屋里", "外面", "里面", "前面", "后面", "旁边", "对面", "远处", "背后", "同事", "警察", "民警", "巡警",
    "这个", "那个", "一个", "几个", "有人", "没人", "什么", "怎么", "这么", "那么", "起来", "出来", "进来", "过来",
    "地上", "桌上", "床上", "墙上", "路上", "眼前", "身后", "面前", "身边", "下面", "上面", "此时", "此刻", "当天",
    "今天", "昨天", "明天", "早上", "上午", "下午", "晚上", "中午", "回头", "抬头", "低头", "抬头", "两人", "仨人",
]);

/** 人名后面常跟的动作，用来反推前面的名字 */
const NAME_VERBS = [
    "点头", "摇头", "开口", "抬头", "低头", "皱眉", "叹气", "转身", "伸手", "接过", "看着", "盯着", "望着", "沉声",
    "压低", "补充", "解释", "嘀咕", "嘟囔", "念叨", "回头", "起身", "坐下", "站起", "走进", "走出", "推门", "停下",
    "愣住", "说道", "问道", "答道", "喊道", "笑道", "骂道", "抬眼", "挑眉", "撇嘴", "应声", "穿上", "脱下", "掏出",
    "说", "道", "问", "答", "喊", "叫", "笑", "骂", "看", "盯", "望", "瞥", "瞟", "瞪", "哼", "应", "回", "叹",
    "站", "坐", "走", "跑", "跟", "推", "拉", "拿", "拎", "抱", "端", "夹", "叼", "啃", "吃", "喝", "抽",
    "掏", "摸", "递", "塞", "拍", "摆", "举", "放", "抓", "打", "踢", "撞", "捂", "捏", "掀", "翻", "搬",
    "蹲", "靠", "停", "跨", "迈", "冲", "抬", "低", "皱", "愣", "怔", "点", "摇", "转", "穿", "脱",
    "进", "出", "上", "下", "开", "关", "锁", "按", "拨", "挂", "接", "发", "写", "画", "读", "洗", "切",
];

const NAME_VERB_RE = new RegExp(`(${[...NAME_VERBS].sort((a, b) => b.length - a.length).join("|")})`, "g");
const LEADING_NOISE = /^[的地得了着过把被将让给对和跟向从在是就都也还又便才却但而并一这那他她它我你您们个两几三四众其每各另朝冲往为与替用则正刚已先再只更最很挺不没别要会能想觉得]+/;
const TRAILING_NOISE = /[的地得了着过们啊呢吧呀嘛哦]+$/;
const NOISE_TAIL = /(已经|正在|刚刚|突然|忽然|立刻|马上|一边|一直|还是|就是|都是|这才|正要|随即|依然|仍然|终于|接着|然后|于是|只是|但是|因为|所以|似乎|好像)$/;
/** 人名基本不会以这些字结尾，用来挡掉「吉普车」这类被误抓的物件 */
const NOUN_TAIL = /(车|船|机|门|店|摊|桌|椅|凳|床|碗|盘|杯|瓶|刀|剑|枪|包|箱|柜|架|头|手|脚|眼|嘴|耳|鼻|脸|声|光|气|水|火|钱|票|纸|布|衣|衫|鞋|帽|酒|烟|茶|饭|菜|肉|蛋|汤|房|屋|院|巷|街|路|桥|河|山|树|花|草|狗|猫|马|牛|鸡|鱼)$/;
const NON_NAME_CHARS = /[^\u4e00-\u9fa5]/;
const BRACKET_CHARS = /[，。！？；：、""''「」『』【】（）()\s·…—]/g;
/** 名字里几乎不会出现的字（代词、助词、动作、方位）。命中就说明窗口带进了别的词。 */
const NOISE_CHARS = new Set(
    "他她它我你您们的地得了着过在就都也还又便才却把被将让给对和跟向从是个这那里外上下边面说问道答喊叫笑骂看盯望瞥瞟瞪哼应回站坐走跑推拉拿拎抱端夹叼啃吃喝抽掏摸递塞拍摆举放抓打踢撞捂捏掀翻搬蹲靠停跨迈冲抬低皱愣怔点摇转穿脱开关锁按拨挂接发写画读洗切进出入很太挺更最只没不要会能想觉".split(""),
);

function cleanName(raw: string) {
    let name = raw.replace(BRACKET_CHARS, "");
    name = name.replace(LEADING_NOISE, "").replace(TRAILING_NOISE, "");
    if (name.length < 2 || name.length > 3) return "";
    if (NON_NAME_CHARS.test(name)) return "";
    if (NOISE_TAIL.test(name)) return "";
    if (NOUN_TAIL.test(name)) return "";
    if (SPEAKER_STOPWORDS.has(name) || NAME_BLACKLIST.has(name)) return "";
    // 窗口里混进了动作/代词（砚舟推、说你被），不是名字
    if ([...name].some((char) => NOISE_CHARS.has(char))) return "";
    // 慢悠悠 / 笑呵呵 这类叠词是状语，不是人名
    if (name[name.length - 1] === name[name.length - 2]) return "";
    return name;
}

/** 动词前面的窗口可能带着标点或上一个词，从短到长试，取最长的合法名字 */
function nameBeforeVerb(window: string) {
    for (const len of [3, 2]) {
        if (window.length < len) continue;
        const name = cleanName(window.slice(-len));
        if (name) return name;
    }
    return "";
}

function countOccurrences(text: string, word: string) {
    if (!word) return 0;
    return text.split(word).length - 1;
}

function guessCharacters(script: string): DraftEntity[] {
    const counter = new Map<string, number>();
    const firstLine = new Map<string, string>();
    const bump = (name: string, line: string) => {
        counter.set(name, (counter.get(name) || 0) + 1);
        if (!firstLine.has(name)) firstLine.set(name, line.trim().slice(0, 160));
    };

    const lines = script.split(/\r?\n/);
    for (const line of lines) {
        const trimmed = line.trim().replace(/^[△▲●○◆◇■□*·\-–—\s]+/, "");
        if (!trimmed) continue;

        // 1) 剧本体：行首「人名：台词」
        const speaker = trimmed.match(/^([\u4e00-\u9fa5A-Za-z·]{1,12})\s*(?:[（(][^）)]{0,14}[）)])?\s*[：:]/);
        const speakerName = (speaker?.[1] || "").trim();
        if (speakerName && speakerName.length >= 2 && !SPEAKER_STOPWORDS.has(speakerName) && !HEADER_HINT.test(speakerName) && !NON_NAME_CHARS.test(speakerName)) {
            bump(speakerName, trimmed);
        }

        // 2) 小说体：名字紧挨着动作/说话动词（陈砚舟点头、老五开口）
        NAME_VERB_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = NAME_VERB_RE.exec(trimmed))) {
            const before = trimmed.slice(Math.max(0, match.index - 4), match.index);
            const name = nameBeforeVerb(before);
            if (name) bump(name, trimmed);
        }

        // 3) 明确介绍：名叫X / 叫做X
        for (const intro of trimmed.matchAll(/(?:名叫|叫做|名字叫)([\u4e00-\u9fa5]{2,4})/g)) {
            const name = cleanName(intro[1]);
            if (name) bump(name, trimmed);
        }
    }

    // 反复出现才算人：短剧本放宽，长剧本收紧（2 字词太容易撞上普通词汇）
    const short = script.length < 1200;
    const kept = [...counter.entries()]
        .filter(([name, count]) => (name.length >= 3 ? count >= (short ? 1 : 2) : count >= (short ? 2 : 3)))
        .map(([name, count]) => ({ name, count, total: countOccurrences(script, name) }))
        .sort((a, b) => b.count - a.count || b.total - a.total)
        .slice(0, 16);

    // 「陈砚舟」留下时，不再单独建「砚舟」
    const survivors = kept.filter((item) => !kept.some((other) => other.name !== item.name && other.name.includes(item.name) && other.count >= item.count));

    return survivors.map(({ name }) => ({
        kind: "character" as const,
        name,
        sourceText: firstLine.get(name) || "",
        prompt: `${name}，全身站姿，正面，中性表情，纯色浅灰背景，写实电影质感，柔和顶光，服装与发型细节清晰，8k`,
        fields: [],
    }));
}

function guessScenes(script: string): DraftEntity[] {
    const seen = new Set<string>();
    return splitScenes(script)
        .slice(0, 20)
        .map((scene) => {
            const name = sceneNameOf(scene.title);
            return {
                kind: "scene" as const,
                name,
                sourceText: scene.raw.slice(0, 200),
                prompt: `${name}，空镜，无人物，广角，写实电影质感，自然光，空间层次清晰，材质与陈设细节可辨，8k`,
                fields: [],
            };
        })
        .filter((item) => {
            if (!item.name || seen.has(item.name)) return false;
            seen.add(item.name);
            return true;
        });
}

/**
 * 常见可入画的实物名词。只收两字以上的具体物件：
 * 单字（刀/碗/桌）在散文里几乎全是「刀口、碗里、桌上」这类误命中，宁可漏也不乱建卡。
 */
const PROP_WORDS = [
    "菜刀", "剪刀", "镰刀", "锄头", "杆秤", "电子秤", "算盘", "铜钱", "银元", "支票", "存折", "钱包", "纸币",
    "包袱", "布包", "纸箱", "塑料筐", "竹篮", "扁担", "水缸", "木桶", "木箱", "蒸笼", "笼屉", "饭盒", "搪瓷缸",
    "酒杯", "酒瓶", "茶碗", "茶壶", "保温杯", "暖水瓶", "脸盆", "毛巾", "抹布", "扫帚", "拖把",
    "照片", "相框", "底片", "胶卷", "相机", "手机", "收音机", "电视机", "挂历", "年画", "春联", "报纸", "账本",
    "信封", "信纸", "信件", "钢笔", "毛笔", "砚台", "印章", "笔记本", "名片", "传单", "告示", "牌匾",
    "怀表", "手表", "座钟", "挂钟", "镜子", "梳子", "戒指", "项链", "手镯", "耳环", "钥匙", "门锁", "手铐",
    "警棍", "手枪", "子弹", "匕首", "木棍", "铁棍", "绳索", "拐杖", "轮椅", "灯笼", "蜡烛", "油灯", "煤油灯",
    "手电筒", "打火机", "烟盒", "烟袋", "香烟", "药瓶", "药碗", "银针", "绷带", "针线", "布料", "床单", "被子",
    "枕头", "门帘", "窗帘", "牌位", "香炉", "供桌", "自行车", "三轮车", "吉普车", "卡车", "面包车", "摩托车",
    "解放鞋", "布鞋", "皮鞋", "军帽", "草帽", "围巾", "手套", "眼镜", "墨镜", "雨伞", "水壶", "军装", "制服",
];

/** 出现一次就值得建卡的强信号物件（有剧情功能的东西） */
const PROP_STRONG = new Set(["银针", "药碗", "支票", "存折", "手铐", "警棍", "手枪", "匕首", "牌匾", "印章", "牌位", "信件", "照片", "怀表", "账本"]);

function guessProps(script: string): DraftEntity[] {
    const counter = new Map<string, number>();
    for (const word of PROP_WORDS) {
        const hits = countOccurrences(script, word);
        if (hits > 0) counter.set(word, hits);
    }
    const kept = [...counter.entries()].filter(([word, count]) => count >= 2 || PROP_STRONG.has(word));
    // 长词优先：命中「解放鞋」时不再单独建「布鞋」这种被包含的短词
    const words = kept.map(([word]) => word).sort((a, b) => b.length - a.length);
    const survivors = new Set<string>();
    for (const word of words) {
        if (![...survivors].some((longer) => longer.includes(word))) survivors.add(word);
    }
    return kept
        .filter(([word]) => survivors.has(word))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([name]) => ({
            kind: "prop" as const,
            name,
            sourceText: "",
            prompt: `${name}，静物特写，置于深色台面，侧逆光勾勒轮廓，材质与磨损痕迹清晰，浅景深，写实电影质感，8k`,
            fields: [],
        }));
}

/** 规则兜底：不依赖任何模型，保证链路能跑通。 */
export function extractByRule(script: string, skill?: StudioSkill | null): ExtractResult {
    const props = skill?.includeProps === false ? [] : guessProps(script);
    const list = dedupe([...guessCharacters(script), ...guessScenes(script), ...props]);
    const limit = Number(skill?.maxEntities ?? 30) || 30;
    return {
        style: "电影级写实",
        engine: "rule",
        entities: list.slice(0, limit),
    };
}

export type ExtractOptions = {
    /** 解析方案（切场规则 + 提取提示词 + 字段模板） */
    skill?: StudioSkill | null;
    /** 流式回显（部分厂商会一次性返回，可能只触发一次） */
    onDelta?: (text: string) => void;
};

/** 模型提取，失败时自动回落到规则提取。 */
export async function extractByModel(config: AiConfig, script: string, options: ExtractOptions = {}): Promise<ExtractResult> {
    const content = String(script || "").trim();
    const skill = options.skill || null;
    if (!content) return { style: "电影级写实", engine: "rule", entities: [] };
    const base = skill ? buildExtractSystem(skill) : EXTRACT_SYSTEM;
    // 资产卡的字段判据从 skill 文件来（角色圣经包），JSON 输出契约仍在 base 里，放最后保证优先级
    const bible = await loadSkillContext("extract.entities", { hint: content.slice(0, 800) });
    // 资产卡的细则（四卡型字段、音色、物件初始状态、场景空间边界）按需查，不预先全塞
    const toolHint = `\n\n---\n【完整技能库可查】上面是常用部分。项目技能库还有全文（四卡型字段清单、音色卡、物件初始状态、场景模板库、空间拓扑）。拆卡前不确定某类该写哪些字段，先调 skill_list 看清单，再调 skill_read 读对应小节。卡的字段名必须照原文，不要自己发明。`;
    const system = bible ? `${bible.text}\n${toolHint}\n\n---\n${base}` : `${toolHint}\n\n${base}`;
    const messages = [
        { role: "system" as const, content: system },
        { role: "user" as const, content: `剧本如下：\n\n${content.slice(0, 24000)}` },
    ];
    const runOnce = async (msgs: ChatMessage[], onDelta?: (text: string) => void, maxTokens?: number): Promise<ExtractResult> => {
        const answer = await requestTextModel(config, msgs, onDelta, { useSkillTools: true, maxTokens });
        const parsed = parseJsonLoose(answer) as Record<string, unknown>;
        const list = Array.isArray(parsed?.entities) ? parsed.entities : [];
        const entities = dedupe(list.map(normalizeDraft).filter((item): item is DraftEntity => Boolean(item)));
        if (!entities.length) throw new Error("模型返回里没有可用实体（可能没按要求输出 JSON）");
        const style = String(parsed?.style ?? "").trim() || "电影级写实";
        const limit = Number(skill?.maxEntities ?? 30) || 30;
        return { style, engine: "model", entities: entities.slice(0, limit) };
    };
    try {
        // 字段全集（人物 24 栏）输出更长，先给足上限；上游若不认这个上限，下面几档会接住
        return await runOnce(messages, options.onDelta, 32768);
    } catch (first) {
        try {
            return await runOnce(messages, undefined, 16384);
        } catch {
            // 还不行，就退回一次「少而短」的要求，最后才降级成规则
            const last = messages[messages.length - 1];
            const shortMessages: ChatMessage[] = [
                ...messages.slice(0, -1),
                {
                    role: "user",
                    content: `${last.content}\n\n【硬限制，优先于上文的数量要求】最多输出 12 个实体；每个字段不超过 20 字；prompt 不超过 40 字。只输出 JSON，不要任何解释、不要 markdown 代码块。`,
                },
            ];
            try {
                return await runOnce(shortMessages, undefined, 16384);
            } catch {
                const reason = first instanceof Error ? first.message : String(first);
                console.warn("[studio] 模型提取失败，改用规则提取", first);
                return { ...extractByRule(content, skill), modelError: reason };
            }
        }
    }
}

/**
 * 文本请求统一走本地网关代发：浏览器直连云端（如电信天翼 AI）会被 CORS 挡死，
 * 网关 /v1/text/chat 在服务端转发，Key 只随请求体过一手。
 * 网关不可用或没这个路由时，退回浏览器直连（自建同源接口时仍能用）。
 */
/** 判断一个 baseUrl 是不是本地 ComfyUI 网关（它只有生图/视频，没有 chat 接口） */
export { isLocalGatewayBase } from "@/lib/local-provider";

/**
 * studio 用的文本模型。
 * 本地模式下 store 会把 textModel 清成空串，解析时会回退到 channels[0]（本地网关），
 * 于是每次都撞「本地网关没有 chat 接口」。这里直接跳过本地网关，落到第一个能 chat 的云端渠道。
 */
export function resolveStudioTextModel(config: AiConfig) {
    try {
        const wanted = resolveModelRequestConfig(config, config.textModel || "");
        if (wanted.baseUrl && wanted.apiKey && !isLocalGatewayBase(wanted.baseUrl)) {
            return { baseUrl: String(wanted.baseUrl).trim(), apiKey: String(wanted.apiKey).trim(), model: String(wanted.model || "").trim() };
        }
    } catch {
        // 配置残缺（例如渠道列表为空）时不要在这里炸掉，继续往下兜底
    }
    const channel = (config.channels || []).find(
        (item) => item.baseUrl && item.apiKey && !isLocalGatewayBase(item.baseUrl),
    );
    if (channel) {
        const model = (channel.models || []).find((item) => item.capability === "text") || (channel.models || [])[0];
        if (model?.name) {
            return { baseUrl: channel.baseUrl.trim(), apiKey: channel.apiKey.trim(), model: model.name.trim() };
        }
    }
    // 再退一层：设置里「提示词云端 API」配过的那套（电信等），直接拿来当文本模型
    const cloud = (config.promptCloudApis || []).find(
        (item) => item.baseUrl && item.apiKey && item.model && !isLocalGatewayBase(item.baseUrl),
    );
    if (cloud) {
        return { baseUrl: cloud.baseUrl.trim(), apiKey: cloud.apiKey.trim(), model: cloud.model.trim() };
    }
    return null;
}

type LocalTextModel = { baseUrl: string; apiKey: string; model: string; label?: string };

/** 本机已存的云端文本模型，实现见 `@/lib/local-provider` */
export async function readLocalTextModel(): Promise<LocalTextModel | null> {
    const local = await readLocalCloudProvider();
    return local ? { baseUrl: local.baseUrl, apiKey: local.apiKey, model: local.model, label: local.name } : null;
}

/** 同步解析不到时，再去本机已存配置里捞一次（异步） */
export async function resolveStudioTextModelAsync(config: AiConfig): Promise<LocalTextModel | null> {
    return resolveStudioTextModel(config) || (await readLocalTextModel());
}

export type ChatMessage =
    | { role: "system" | "user"; content: string }
    | { role: "assistant"; content: string; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> }
    | { role: "tool"; content: string; tool_call_id: string };

/**
 * 发一次请求。带 tools 时如果模型要调工具，就执行、把结果回灌、再请求，
 * 直到它给出正文为止——这样技能正文不必预先塞进系统提示词。
 */
export async function requestTextModel(
    config: AiConfig,
    messages: ChatMessage[],
    onDelta?: (text: string) => void,
    opts: { useSkillTools?: boolean; maxSkillRounds?: number; maxTokens?: number } = {},
) {
    const resolved = await resolveStudioTextModelAsync(config);
    if (!resolved) {
        throw new Error(
            "没找到可用的文本模型。请在「设置 → 提示词云端 API」里配一次（Base URL 如 https://api-maas.teleai.com.cn/v1，模型 xing4.1-preview，填上 Key），配好后回来重试；本机已存过配置的话，刷新页面即可自动读到。",
        );
    }
    const baseUrl = resolved.baseUrl;
    const apiKey = resolved.apiKey;
    const model = resolved.model;
    if (LOCAL_GATEWAY_ORIGIN) {
        const tools = opts.useSkillTools ? skillTools() : undefined;
        const maxRounds = opts.maxSkillRounds ?? 6;
        type ChatPayload = { ok?: boolean; content?: string; toolCalls?: unknown; error?: { message?: string } | string };
        const msgs: ChatMessage[] = [...messages];
        for (let round = 0; ; round++) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 180000);
            let payload: ChatPayload | null = null;
            try {
                const response = await fetch(`${LOCAL_GATEWAY_ORIGIN}/v1/text/chat`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    signal: controller.signal,
                    body: JSON.stringify({
                        cloudBaseUrl: baseUrl,
                        cloudApiKey: apiKey,
                        cloudModel: model,
                        messages: msgs,
                        maxTokens: opts.maxTokens ?? 16384,
                        enableThinking: false,
                        ...(tools ? { extraBody: { tools, tool_choice: "auto" } } : {}),
                    }),
                });
                payload = (await response.json().catch(() => null)) as ChatPayload | null;
                if (!response.ok || !payload?.ok) {
                    // 网关明确拒绝（配置/上游错误）就直接把原因抛给用户，不要偷偷回退
                    const detail = typeof payload?.error === "string" ? payload.error : payload?.error?.message;
                    if (detail) throw new Error(detail);
                }
            } catch (error) {
                if (controller.signal.aborted) throw new Error("文本模型 180 秒没有返回，已中断。可以先缩小范围（只诊断某一场）再试。");
                if (error instanceof Error && !/fetch|Failed to fetch|NetworkError/i.test(error.message)) throw error;
                break; // 网络层失败 → 落到下面的浏览器直连兜底
            } finally {
                clearTimeout(timer);
            }
            if (!payload?.ok) break;

            const calls = Array.isArray(payload.toolCalls)
                ? (payload.toolCalls as Array<{ id?: string; function?: { name?: string; arguments?: string } }>)
                : [];
            if (!calls.length) {
                const text = String(payload.content || "");
                onDelta?.(text);
                return text;
            }
            if (round >= maxRounds) {
                const text = String(payload.content || "");
                if (text.trim()) return text;
                throw new Error(`模型连续调用了 ${round + 1} 次技能工具仍没有给正文，已停止。可以让它先列一下要读哪份，或把问题缩小到某一场。`);
            }
            // 把这一次的工具调用与执行结果都记进对话，再请求下一轮
            msgs.push({
                role: "assistant",
                content: String(payload.content || ""),
                tool_calls: calls.map((c, i) => ({
                    id: String(c.id || `call_${round}_${i}`),
                    type: "function" as const,
                    function: { name: String(c.function?.name || ""), arguments: String(c.function?.arguments || "{}") },
                })),
            });
            for (const c of calls) {
                const name = String(c.function?.name || "");
                const out = await runSkillTool(name, String(c.function?.arguments || "{}"));
                msgs.push({ role: "tool", tool_call_id: String(c.id || ""), content: out });
            }
        }
    }
    // 兜底：浏览器直连（同源自建接口才不会被 CORS 拦）
    return requestImageQuestion({ ...config, baseUrl, apiKey, model }, messages as Array<{ role: "system" | "user"; content: string }>, (delta) => onDelta?.(delta));
}

export function createEntity(draft: DraftEntity): StudioEntity {
    const now = new Date().toISOString();
    return {
        id: nanoid(),
        kind: draft.kind,
        name: draft.name,
        sourceText: draft.sourceText,
        prompt: draft.prompt,
        fields: draft.fields,
        images: [],
        status: "idle",
        createdAt: now,
        updatedAt: now,
    };
}

export function createEntities(drafts: DraftEntity[]): StudioEntity[] {
    return drafts.map(createEntity);
}

/** 卡片拼进提示词时用的文本块：名称 + 提示词 + 关键字段 */
export function entityPromptBlock(entity: StudioEntity): string {
    const parts = [entity.prompt || entity.name];
    for (const field of entity.fields) {
        if (field.label && field.value) parts.push(`${field.label}：${field.value}`);
    }
    return `${entity.name}：${parts.join("，")}`;
}
