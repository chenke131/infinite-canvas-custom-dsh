// 剧本 → 设定层实体的提取。优先走文本模型，失败或未配置时降级为规则提取。
import { nanoid } from "nanoid";

import { LOCAL_GATEWAY_ORIGIN } from "@/constant/app-mode";
import { isLocalGatewayBase, readLocalCloudProvider } from "@/lib/local-provider";
import { buildExtractSystem, compileScenePatterns } from "@/lib/studio/skills";
import { loadSkillContext } from "@/lib/studio/skill-loader";
import { runSkillTool, skillTools } from "@/lib/studio/skill-tools";
import { hasLatinAlias } from "@/lib/studio/entity-mentions";
import { requestImageQuestion } from "@/services/api/image";
import { resolveModelRequestConfig, type AiConfig } from "@/stores/use-config-store";
import type { StudioEntity, StudioEntityField, StudioEntityKind, StudioScene, StudioSkill } from "@/types/studio";

/** 人身上穿的戴的、手里拎的：出现在 LOOK 里就等于给全片每个空镜都挂上这件东西 */
const WORN_ITEM = /(围裙|套袖|袖套|头巾|围巾|帽子|草帽|上装|上衣|外套|衬衫|T恤|毛衣|马甲|背心|褂|衫|旗袍|裤|裙|鞋|靴|手套|领带|袖|衣|帽|包|袋|主角|女主|男主|人物|角色)/g;

/**
 * LOOK 清洗：色值留下，承载它的衣物归人物卡。
 * SKILL《资产卡四卡型》色彩纪律原话是「全片唯一强调色及其落点物件…该色不回流到服装与布景」，
 * 强调色只能作色值存在，写"围裙油亮棕黄"会把服饰钉进全片光源段落。
 */
/** 承载物词：写在强调色后面的括号注释里，说明这色落在谁身上／哪件东西上——一律不进全片 LOOK */
const CARRIER_HINT = /(围裙|衣|裤|裙|帽|鞋|袖|包|袋|铁板|摊车|牌|桌|凳|门|墙|道具|物件|身上|承载|落点)/;

/** 括号里的承载物分句（「只落煎饼摊车铁板与摊主围裙」）整段删掉，保留色值本身 */
function dropCarrierClauses(text: string): string {
    return text.replace(/[（(]([^）)]*)[）)]/g, (whole, inner) => {
        const kept = String(inner)
            .split(/([、，,；;])/)
            .filter((seg) => !CARRIER_HINT.test(seg))
            .join("")
            .replace(/[、，,；;\s]+$/, "")
            .replace(/^[、，,；;\s]+/, "");
        return kept ? `（${kept}）` : "";
    });
}

export function sanitizeLookStyle(raw: string): string {
    const text = dropCarrierClauses(String(raw || "").trim());
    if (!text) return text;
    return text
        .replace(/(唯一强调色|强调色|主色)(\s*(?:[为是：:]\s*|\s+)?)([^、，,；;。\n]+)/g, (_m, label, sep, rest) => {
            // 括号注释写的是承载物（如「（摊车铁板与围裙油光）」），整段删掉，只留色值
            const noParen = String(rest).replace(/[（(][^）)]*[）)]/g, (seg) => (CARRIER_HINT.test(seg) ? "" : seg));
            const color = noParen.replace(WORN_ITEM, "").trim();
            return color ? `${label}${sep}${color}` : `${label}${sep}${rest}`;
        })
        .trim();
}

export type DraftEntity = {
    kind: StudioEntityKind;
    name: string;
    sourceText: string;
    prompt: string;
    aliases: string[];
    fields: StudioEntityField[];
};

export type ExtractResult = {
    style: string;
    entities: DraftEntity[];
    /** 用了哪条通道：model 或 rule */
    engine: "model" | "rule";
    /** 走规则时的原因（模型没配 / 调用失败的具体报错），给用户看 */
    modelError?: string;
    /** 资产卡闸门（A15）：按新包「满缺假」判出来的问题，只提示不拦，出图前该补的补 */
    warnings?: string[];
};

/** 外观栏里的性格/情绪形容词：出图词只写看得见的东西，形容词一律算脏 */
const LOOK_ADJECTIVE_RE = /(性格|脾气|倔强|温柔|善良|内向|外向|严厉|凶悍|幽默|开朗|沉稳|古怪|神情|气质|心理|动机)/;

/**
 * F 区音色三类禁用词（06 表）：情绪词／韵律词／表演指令。
 * 参考音频只传音色，传不过情绪与停顿；写了只是占位，还把重点稀释掉。
 * 注意「低沉、沙、哑、亮、鼻音重、语速中等」是音色层，不在表里，别误伤。
 */
const VOICE_EMOTION_RE = /(悲伤|愤怒|生气|温柔|惊讶|压抑|得意|兴奋|激动|紧张|害怕|恐惧|冷淡|不屑|嘲讽|委屈|开心|难过|热情|不耐烦|凶狠|深情)/;
const VOICE_RHYTHM_RE = /(停顿|拖长|重音|句尾上扬|句尾下沉|尾音上挑|断断续续|一字一顿|抑扬顿挫|越说越快|语速快|语速很慢|节奏)/;
const VOICE_ACTING_RE = /(哭着说|笑着说|喘着说|小声嘀咕|喊着说|带着哭腔|哭腔|像是在说|语气像是)/;

/**
 * 资产卡闸门（新包 07 表 · 门 2「表 → 出图资格」＋ A13/A14）：
 * 三条一票否决红灯（场景④开口依据空／道具C区五字段空／人物C区空）逐条拦，
 * 再过一遍分类过闸清单里能机判的项。不拦保存——提取完用户还要改；但出图前必须看见。
 * 每条都带「回 Axx」，顺着报错能退回出问题的上游层。
 */
export function draftIssues(draft: DraftEntity, batchNames: Set<string> = new Set()): string[] {
    const issues: string[] = [];
    const valueOf = (label: string) =>
        String(draft.fields.find((field) => String(field.label || "").trim() === label)?.value || "").trim();
    const name = draft.name || "（未命名卡）";

    if (!String(draft.prompt || "").trim()) {
        issues.push(`${name} 缺出图提示词——没有这一栏，这张卡出不了图（回 A14 出图提示词）`);
    }

    // 英文正文只能靠拉丁别名对回卡片：纯中文别名在英文定义行里对不上，送画布/直出会被身份闸拦住
    if (!hasLatinAlias(draft.aliases)) {
        issues.push(`${name} 的别名里没有英文/拼音写法——出词正文是英文，卡上只有中文名时 <Subject N> 对不回这张卡，送画布会被身份闸拦住；补一个英文名（人名用拼音，场景用英文空间名）（回 A13/A14 资产卡别名栏）`);
    }

    if (draft.kind === "character") {
        const sex = valueOf("性别");
        const base = valueOf("基础身份");
        // 性别是四视图与排镜的取值键；判不出来不算错，但卡上没有，四视图就分不清男女
        if (!/^(男|女)$/.test(sex) && !/(男|女)/.test(base)) {
            issues.push(`${name} 缺「性别」——四视图与排镜按它取，推不出就照原文称呼补一个词（回 A14 人物资产）`);
        }
        const lookText = [draft.prompt, base, valueOf("外貌体型"), valueOf("显著特征")].join("，");
        if (LOOK_ADJECTIVE_RE.test(lookText)) {
            issues.push(`${name} 的外观栏写了性格/情绪形容词——只留在场时看得见的样子（脸型、胡须、衣着、体态），性格归剧情（回 01 人物表 B 区）`);
        }
        // 01 表铁律四 / 07 人物过闸：四视图只出中性无表情基线；愤怒、皱眉、咬牙等属视频生成阶段
        const emotionHits = emotionExpressionHits([draft.prompt, valueOf("外貌体型"), valueOf("显著特征")].join("，"));
        if (emotionHits.length) {
            issues.push(`${name} 人物资产写了情绪/表情「${emotionHits.join("、")}」——四视图只出中性无表情基线，表情留给视频生成阶段的分镜动作链与表情链（回 01 人物表 B 区／A14 人物资产）`);
        }
        // 红灯一票否决：人物表 C 区空 → 没有不可变身份点，每次出图都不像他（07 表三条红灯）
        if (!valueOf("显著特征")) {
            issues.push(`${name} 人物表 C 区（不可变身份点／显著特征）为空——一票否决，不许出四视图：没有身份点，这个人每次出图都不是同一张脸（07 表三条红灯；回 A14 人物资产）`);
        }
        // F 区只写音色：混进情绪词／韵律词／表演指令，参考音频传不过去（06 表三类禁用词）
        const voice = valueOf("音色");
        if (!voice) {
            issues.push(`${name} 缺「音色」（音频提示词）——A13 人物音频资产没落：按 06 模板只写音色（性别年龄感／音区厚薄／音质／音量／咬字／口音，60–120 字，不写情绪与停顿）（回 A13 音频资产）`);
        }
        if (voice) {
            const bad = (voice.match(VOICE_EMOTION_RE) || voice.match(VOICE_RHYTHM_RE) || voice.match(VOICE_ACTING_RE) || [])[0];
            if (bad) {
                issues.push(`${name} 的音色（F 区）写了「${bad}」——F 区只写音色本身（性别年龄感／音区厚薄／音质／音量／咬字／口音），情绪和停顿传不过去，停顿归分镜动作链（07 表人物过闸清单／06 表；回 A13 音频资产）`);
            }
        }
    }

    if (draft.kind === "scene") {
        for (const label of ["空间类型", "陈设清单", "稳定地标", "光源", "时间与起手光态"]) {
            if (!valueOf(label)) issues.push(`${name} 缺「${label}」——空镜母版按这几栏出图，缺一栏就只能是空壳（回 A14 场景资产）`);
        }
        // 红灯一票否决：场景表 ④ 开口依据空 → 方向没定，路一定生成反（07 表三条红灯）
        if (!valueOf("边界与出口") && !valueOf("空间关系档案") && !valueOf("机位与轴线")) {
            issues.push(`${name} 场景表 ④「开口依据」为空——一票否决，不许出场景图：主路方向／进出点／站位点／可走区间三栏（边界与出口／空间关系档案／机位与轴线）一个都没写，方向没定，路一定生成反（07 表三条红灯；回 A14 场景资产）`);
        }
        // 02 表 ① 区「被使用的」：动作链里每个「动词＋对象」的对象逐件写进剧情物状态档案（已立道具卡的写一句在场说明）
        // 不写，人物接触的道具就从场景卡里消失，排镜只能凭空补位置
        if (!valueOf("剧情物状态档案")) {
            issues.push(`${name} 场景表 ① 区「被使用的」为空（剧情物状态档案没写）——动作链里人物接触／使用过的物件要逐行写进场景卡：物件名｜使用前放在哪｜初始状态｜支撑哪几段；已立道具卡的写一句在场说明并标「已立道具卡：」，本体细节留道具卡（回 02 场景表 ① 区／A14 场景资产）`);
        } else {
            // 02 表 ① 区是出图项：未立卡的动作链物件没写进场景出图提示词，场景图就不会画它，H3 只能随机现造
            const promptText = String(draft.prompt || "");
            const lost = sceneActionItems(valueOf("剧情物状态档案"))
                .filter((item) => !item.carded && !promptText.includes(item.name))
                .map((item) => item.name);
            if (lost.length) {
                issues.push(`${name} 场景出图提示词没写 ① 区动作链物件「${lost.slice(0, 6).join("、")}」——场景图里不会出现它们，视频阶段 H3 只能随机现造铲子／鸡蛋／面糊盆；把这些物件的「使用前放在哪＋初始状态＋外观」逐件写进五段母版「布局／地标」段（回 02 场景表 ① 区／A14 场景资产）`);
            }
        }
        // 02 表 ④ 开口依据：世界坐标／相对坐标／朝向翻译／站位点／进出点／可走区间，明标不进图不进生成提示词
        if (valueOf("边界与出口") && !valueOf("空间关系档案")) {
            issues.push(`${name} 场景表 ④ 开口依据的「空间关系档案」为空——只写了边界与出口，没写世界坐标（给人核对）／相对坐标（画内可见参照物）／朝向翻译／站位点／进出点／可走区间（该栏是档案栏，不进图也不进生成提示词）（回 02 场景表 ④ 区／A14 场景资产）`);
        }
        // 空镜里混进人物：出图会把这个人画进场景图，之后每段都多出一个人
        for (const fieldValue of draft.fields) {
            const text = String(fieldValue.value || "");
            const hit = [...batchNames].find((item) => item.length >= 2 && item !== name && text.includes(item));
            if (hit) {
                issues.push(`${name} 的「${fieldValue.label}」混入人物「${hit}」——场景图是空镜，人物只进人物卡（回 02 场景表 ④ 标注项）`);
                break;
            }
        }
    }

    if (draft.kind === "prop") {
        const material = valueOf("材质");
        const scale = valueOf("尺寸参照");
        if (!material && !scale) {
            issues.push(`${name} 道具卡缺识别字段（材质／尺寸参照）——出图端靠它们定质感与体量（回 A14 道具资产）`);
        } else {
            if (!material) issues.push(`${name} 缺「材质」——道具卡的第一识别项（回 A14 道具资产）`);
            if (!scale) issues.push(`${name} 缺「尺寸参照」——没有参照，出图会给它一个随便的大小（回 A14 道具资产）`);
        }
        // 红灯一票否决：道具表 C 区在场五字段空 → 模型必然瞎放（铲子插锅里）
        if (!valueOf("起手状态")) {
            issues.push(`${name} 道具表 C 区（在场五字段）为空——一票否决，不许出道具图：位置／姿态／朝向／接触／状态五条缺一条或全空，模型就自由发挥（07 表三条红灯；回 A14 道具资产）`);
        }
        // B 区特殊标记与磨损（过闸清单）：两栏都空 → 每次给你的都是新的，认不出来
        if (!valueOf("唯一识别点") && !valueOf("做旧程度")) {
            issues.push(`${name} 道具表 B 区没写特殊标记与磨损（唯一识别点／做旧程度两栏都空）——模型每出一张都是新的，跨镜认不出是同一件（07 表道具过闸清单；回 A14 道具资产）`);
        }
    }

    return issues;
}

/** 一批卡一起过闸：场景卡的「混入人物」要拿本批名字去比，单张过看不到 */
export function collectDraftIssues(drafts: DraftEntity[], batchNames?: Set<string>): string[] {
    const names = batchNames || new Set(drafts.map((draft) => String(draft.name || "").trim()).filter(Boolean));
    const seen = new Set<string>();
    const issues: string[] = [];
    for (const draft of drafts) {
        for (const issue of draftIssues(draft, names)) {
            if (seen.has(issue)) continue;
            seen.add(issue);
            issues.push(issue);
        }
    }
    return issues;
}

const EXTRACT_SYSTEM = [
    "你是影视剧的剧本统筹。任务是从剧本里提取「设定层」需要的实体，供后续文生图建立视觉基准。",
    "只输出一个 JSON 对象，不要输出 markdown 代码块标记，不要任何解释文字。",
    "",
    "JSON 结构：",
    '{"style":"全片LOOK（不是空词）：主光方位与软硬、色温倾向、明暗反差基准、成像方式（真人写实/二维/定格）；唯一强调色只写色值本身（如 油亮棕黄），不写承载它的衣物、道具或人物，那些归各自卡片；若剧本或项目沿用某位导演风格，写导演名＋该风格的关键特征（例如：韦斯安德森——横平竖直对称构图、暖冷对分的粉绿主色、均匀柔光、高调低反差）","entities":[{"kind":"character|scene|prop","name":"实体名","sourceText":"剧本中关于它的原文片段","prompt":"可直接用于文生图的中文提示词","fields":[{"label":"字段名","value":"字段值"}]}]}',
    "",
    "提取规则：",
    "1. character：剧本里出现的人。name 用人名；只有称谓没有名字时保留称谓（如 老妈子）。",
    "2. scene：地点或空间。prompt 必须写成空镜环境描述，不写人物、不写剧情。",
    "3. prop：有戏剧功能或反复出现的物件（首饰、信件、武器、食物等）。一次性背景杂物不要提。",
    "4. prompt 只写视觉可见的信息：外观、服饰、材质、光线、构图、景别。禁止写剧情、心理、台词。prompt 是出图词，禁止出现「原文：」「AI设计：」「推导：」「用户设定：」等来源标注字样——图像模型会把标注当成画面文字画进图；来源标注只写进 fields 栏位备查。",
    "5. prompt 长度 40 到 120 字，逗号分隔的短语，不要完整句子。",
    "6. fields 按类型给：character 用 性别/年龄段/时代基底/服饰/发型/显著特征，性别只能照剧本称呼或原文写，剧本没写就留空，不按长相猜；scene 用 空间结构/光线/材质；prop 用 材质/尺寸/状态。",
    "7. 同一实体只出现一次，不要重复。",
    "8. 实体数量控制在 30 个以内，优先主角、主场景、关键道具。",
    "9. 只提取剧本写明的人、地、物；剧本没写到的家具、器物、窗、桌凳不许脑补进 prompt 或字段。例外：整套搭景值可按空间类型成套补入——空间尺度、墙地做法与材质、自然光向与软硬；在 fields 里标「AI设计：」，写进 prompt 时直接描述画面、不带来源标注；绝对方位朝向、天气晴雨时段、亮着的人工灯、潮湿落灰旧化一律不补。",
    "10. style 是全片共用的 LOOK，不许出现任何一件具体穿戴物或道具的名字（围裙、工装、帽子、招牌等）。颜色只写色值；颜色落在谁身上归人物卡，落在哪件东西上归场景卡色彩纪律。",
    "11. scene 的 prompt 必须写成五段母版，段首带名、每段一行、数字必填：空间（宽×深与层高、通行宽、正面基准墙与墙裙踢脚）／地标（2–3 处，各写挂哪面墙、居中还是偏侧、大致高度）／布局（大件相对位置与距离、出入口与纵深在哪侧）／相机活动区（可取景弧区与高度、机位禁区）／灯源（时段天气、方位角与软硬、有无人工灯）。不许写成零散形容词短句；写不出数字就按空间类型成套补入并直接成文，不写「AI设计：／原文：」等来源标注（来源只记在 fields）。",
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
    const rawAliases = record?.aliases;
    const aliases = (Array.isArray(rawAliases) ? rawAliases : String(rawAliases || "").split(/[,，、/]/))
        .map((item) => String(item || "").trim())
        .filter(Boolean);
    return {
        kind,
        name,
        sourceText: String(record?.sourceText ?? "").trim(),
        prompt: String(record?.prompt ?? "").trim(),
        aliases,
        fields: normalizeFields(record?.fields),
    };
}

/** 性别识别词：只认剧本称呼或原文写明的性别，不按长相、服装推断 */
const GENDER_MALE_WORDS = ["男性", "男人", "男孩", "少年", "小伙", "汉子", "大爷", "大叔", "老伯", "老汉", "老头", "叔", "爹", "爷", "夫", "公", "儿子", "女婿", "男"];
const GENDER_FEMALE_WORDS = ["女性", "女人", "女孩", "少女", "姑娘", "大婶", "大妈", "老婆婆", "老太", "妇人", "婶", "姨", "婆", "妪", "寡妇", "女"];

/** 年龄段称谓词：规则通道从称呼里高置信归类，匹配不到就留空，不脑补 */
function ageGroupOf(text: string): string {
    if (/少年|男孩|女孩|少女|儿童|孩童|小孩/.test(text)) return "少年/儿童";
    if (/小伙|汉子|青年|中年/.test(text)) return "青年/中年";
    if (/大叔|大伯|大婶|大妈|妇人|婶|姨/.test(text)) return "中年";
    if (/大爷|老伯|老汉|老头|老翁|老太|老婆婆|婆婆|老人|老年|七老八十/.test(text)) return "老年";
    return "";
}

/** 规则兜底：从人物称呼与首行原文解析性别、年龄段；无源词的槽位留空，不编 */
function characterFieldsFromText(name: string, sourceText: string): StudioEntityField[] {
    const text = `${name} ${sourceText}`;
    const fields: StudioEntityField[] = [];
    const male = GENDER_MALE_WORDS.some((word) => text.includes(word));
    const female = GENDER_FEMALE_WORDS.some((word) => text.includes(word));
    if (male && !female) fields.push({ label: "性别", value: "男" });
    else if (female && !male) fields.push({ label: "性别", value: "女" });
    const age = ageGroupOf(text);
    if (age) fields.push({ label: "年龄段", value: age });
    return fields;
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
        for (const alias of draft.aliases) if (!exist.aliases.includes(alias)) exist.aliases.push(alias);
    }
    return [...seen.values()];
}

/** 随身穿戴/身体标记：随人物图出，永不单独建 prop 卡（高置信，不是从画面外带入的道具） */
const WORN_ON_BODY_PROP_BLACKLIST = [
    "项链", "耳钉", "耳环", "耳饰", "耳坠", "戒指", "手镯", "手链", "玉佩", "扳指",
    "腰牌", "发簪", "发钗", "帽子", "草帽", "军帽", "围巾", "手套", "眼镜", "墨镜",
    "腰带", "纹身", "怀表", "手表", "牙签", "香烟", "烟袋", "烟斗",
    "布鞋", "皮鞋", "解放鞋", "军装", "制服",
];

/** 初始就在场景固定位置的大件陈设、悬挂雨具与食物成品：归场景陈设，不单独出道具图 */
const SCENE_STOCK_PROP_BLACKLIST = [
    "桶", "盆", "缸", "钵", "坛", "罐", "锅", "灶", "案板", "桌", "椅", "凳",
    "床", "柜", "摊车", "餐车", "招牌", "牌匾", "柴垛", "水缸", "菜地",
    "饼", "包子", "馒头", "饭菜", "菜肴", "熟肉", "米饭", "成品",
    // 初始挂在墙钉／门后／挂钩／绳杆上的雨具：挂点随物件进场景陈设清单，后续被取走不另建 prop
    "蓑衣", "蓑笠", "斗笠", "草笠", "雨衣", "雨披", "伞",
];

/** 人物常驻拎着的包袋：随人物图出，永不单独建 prop 卡（品类词，不单用"袋"以免误剔场景面袋／米袋） */
const HELD_BAG_PROP_BLACKLIST = [
    "废品袋", "垃圾袋", "编织袋", "麻袋", "布袋", "塑料袋", "帆布袋", "手提袋",
    "背包", "挎包", "皮包", "口袋", "书包", "包袱",
];

/** 人物衣着词：场景「器物与织物材质」栏混进这些短语时剔除，衣着归人物卡 */
const CLOTHING_WORDS = ["围裙", "长衫", "短褂", "背心", "制服", "军装", "衫", "褂", "裤", "鞋", "帽", "围巾", "手套", "袍", "裙", "靴", "袜"];

function stripClothingFromFabric(field: StudioEntityField): StudioEntityField {
    if (field.label !== "器物与织物材质") return field;
    const parts = field.value.split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean);
    const kept = parts.filter((part) => !CLOTHING_WORDS.some((word) => part.includes(word)));
    return { ...field, value: kept.join("，") };
}

/** 属衣着、不该进「随身饰物与物件」栏的词（帽/围巾/手套/眼镜这类合法配饰不在内） */
const ACCESSORY_CLOTHING_WORDS = ["围裙", "长衫", "短褂", "背心", "制服", "军装", "衫", "褂", "裤", "鞋", "袍", "裙", "靴", "袜", "衣"];

function stripClothingFromAccessory(field: StudioEntityField): StudioEntityField {
    if (field.label !== "随身饰物与物件") return field;
    const parts = field.value.split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean);
    const kept = parts.filter((part) => !ACCESSORY_CLOTHING_WORDS.some((word) => part.includes(word)));
    return { ...field, value: kept.join("，") };
}

/** 常驻手持/叼着的物件归「随身饰物与物件」，不写进「显著特征」（显著特征只留疤痣纹身旧伤等身体标记） */
const HELD_FEATURE_WORDS = ["牙签", "香烟", "烟袋", "烟斗", "口袋", "包", "杯", "瓶", "壶", "碗", "伞", "扇", "杖", "棍", "书", "饼", "钥匙", "镜", "刀", "剑", "信", "纸", "笔", "花", "食物"];

function stripHeldFromFeature(field: StudioEntityField): StudioEntityField {
    if (field.label !== "显著特征") return field;
    const parts = field.value.split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean);
    const kept = parts.filter((part) => !HELD_FEATURE_WORDS.some((word) => part.includes(word)));
    return { ...field, value: kept.join("，") };
}

/* ------------------------------------------------------------------ */
/* 落库前兜底清洗：prompt 整句与人物进图字段里的动作/汗态/手持/情绪槽位。 */
/* 判据口径以 SKILL 为准，这里只做短语级高置信剥离，宁漏勿误删外观。      */
/* ------------------------------------------------------------------ */

/** 汗态：静态资产图不画出汗 */
const SWEAT_WORDS = ["汗珠", "汗流", "冒汗", "汗水", "汗湿", "油汗", "额头汗", "一层汗"];
/** 手持句式：东西在手上做动作，不进静态外观（随身饰物栏的常驻佩戴物不在此列） */
const HELD_PHRASES = [
    "手里拿着", "手中握着", "手上拎着", "拎着", "举着", "叼着", "咬着", "拿着",
    "握着", "揣着", "捧着", "端着", "提着", "挥着",
];
/** 瞬时动作短语：过场动作归表演/分镜层，不进静态图 */
const MOTION_PHRASES = [
    "转身", "站起", "伸手", "抬头", "低头", "皱眉", "咧嘴", "迈步", "侧身", "挥手",
    "擦汗", "抛起", "接住", "递出", "抓起", "端起", "甩动",
];
/** 情绪神态：四视图只出中性无表情基线，这些当下表情归视频生成阶段（表情链／动作链），不进静态资产 */
const MOOD_WORDS = [
    "微笑", "笑了", "愁苦", "怒目", "眉头紧锁", "神情", "神态", "凶相", "一脸愁苦", "目光锐利", "眼神锐利", "面带",
    "愤怒", "生气", "发怒", "暴怒", "狂怒", "恼怒", "怒容", "怒气", "怒视", "瞪眼", "圆睁", "皱眉", "紧锁", "锁眉",
    "蹙眉", "横眉", "咬牙", "切齿", "龇牙", "咧嘴", "狰狞", "凶狠", "阴沉", "冷笑", "大笑", "笑容", "笑意",
    "哭泣", "大哭", "含泪", "泪眼", "悲伤", "哀伤", "惊恐", "惊愕", "慌张", "焦急", "得意", "轻蔑", "不屑", "挑衅",
    // 旧版人物设定卡模板里的「写肌肉与结构」例句（眉头压低、鼻翼张开、牙关咬紧）——属当下表情，四视图禁用
    "眉压低", "眉头压低", "眉峰压低", "鼻翼张开", "鼻翼扩张", "牙关咬紧", "咬紧", "咬肌鼓起", "青筋暴起",
];
/** 资产图禁用的情绪/表情词：过闸与出图清洗共用同一张表 */
const EMOTION_EXPRESSION_RE = new RegExp(MOOD_WORDS.join("|"));
export function emotionExpressionHits(text: string): string[] {
    return [...new Set(String(text || "").match(new RegExp(EMOTION_EXPRESSION_RE.source, "g")) || [])];
}
/** 出图编译兜底：老卡提示词若把情绪表情写进外观槽，按槽位剥掉，不改卡片原文 */
export function stripEmotionExpression(text: string): string {
    const slots = splitSlots(text);
    if (!slots.length) return String(text || "").trim();
    const kept = slots.filter((slot) => !EMOTION_EXPRESSION_RE.test(slot));
    return kept.length ? joinSlots(kept) : "";
}

export type SceneActionItem = { name: string; line: string; place: string; state: string; carded: boolean };

/**
 * 解析场景卡「剧情物状态档案」（02 表 ① 区「被使用的」）：
 * 约定格式「物件名｜使用前放在哪（取用位置）｜初始状态｜支撑哪几段」；
 * 行首「已立道具卡：」的只在场提示、不画进场景图（03 表五之二反向红线）。
 * 过闸与出图编译共用同一份解析，避免两处各认一套。
 */
export function sceneActionItems(value: string): SceneActionItem[] {
    const raw = String(value || "").trim();
    if (!raw) return [];
    const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const source = lines.length > 1 ? lines : raw.split(/[；;]/).map((line) => line.trim()).filter(Boolean);
    const items: SceneActionItem[] = [];
    for (const line of source) {
        const clean = line.replace(/^\s*(?:\d+[.、．)）]|[-*·•])\s*/, "").trim();
        if (!clean) continue;
        const carded = /已立(?:道具)?卡|道具卡/.test(clean);
        const body = clean.replace(/^已立(?:道具)?卡\s*[:：]?\s*/, "");
        const cells = body.split(/[｜|]/).map((cell) => cell.trim());
        const name = (cells[0] || "").split(/[：:，,。；;（(]/)[0].trim();
        if (!name || name.length > 12 || /^(物件|物件名|名称|剧情物|说明)$/.test(name)) continue;
        items.push({ name, line: clean, place: cells[1] || "", state: cells[2] || "", carded });
    }
    return items;
}
/** 目标动机与心理：档案栏内容，不进静态外观整句 */
const PSYCHE_WORDS = [
    "想要", "渴望", "害怕", "畏惧", "担心", "仇恨", "复仇", "嫉妒", "爱慕", "目的",
    "动机", "野心", "心结", "想报", "要保护", "一心想", "打算", "愿望", "执念",
];
/** 人物关系：关系档案，不进静态外观整句（身份称谓如寡妇/丫头不属此列） */
const RELATION_WORDS = [
    "父亲", "母亲", "哥哥", "姐姐", "弟弟", "妹妹", "儿子", "女儿", "丈夫", "妻子",
    "师父", "徒弟", "对手", "挚友", "仇敌", "邻居", "义父", "义子", "亲家",
];

function splitSlots(text: string): string[] {
    return String(text || "").split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean);
}

function joinSlots(parts: string[]): string {
    return parts.filter(Boolean).join("，");
}

/** 人物 prompt 整句清洗：剔汗态、手持、瞬时动作、情绪神态；清空则回退原句，不把出图依据删空 */
function stripCharacterBehaviorPrompt(prompt: string): string {
    const slots = splitSlots(prompt);
    if (!slots.length) return prompt;
    const kept = slots.filter(
        (slot) =>
            !SWEAT_WORDS.some((w) => slot.includes(w)) &&
            !HELD_PHRASES.some((w) => slot.includes(w)) &&
            !MOTION_PHRASES.some((w) => slot.includes(w)) &&
            !MOOD_WORDS.some((w) => slot.includes(w)) &&
            !PSYCHE_WORDS.some((w) => slot.includes(w)) &&
            !RELATION_WORDS.some((w) => slot.includes(w)),
    );
    return kept.length ? joinSlots(kept) : prompt;
}

/** 场景 prompt 清洗：剔过场人物、动物飞虫、瞬时动态、人物肢体站位，只留静态空镜 */
function stripSceneBehaviorPrompt(prompt: string, personNames: Set<string> = new Set()): string {
    const slots = splitSlots(prompt);
    if (!slots.length) return prompt;
    const kept = slots.filter((slot) => !sceneSlotHasPerson(slot, personNames));
    return kept.length ? joinSlots(kept) : prompt;
}

/** 道具 prompt 清洗：剔衣着穿戴、手持句式、场景环境残留，只留单件道具本身 */
function stripPropPrompt(prompt: string): string {
    const slots = splitSlots(prompt);
    if (!slots.length) return prompt;
    const worn = [...CLOTHING_WORDS, "围裙"];
    const kept = slots.filter(
        (slot) =>
            !HELD_PHRASES.some((w) => slot.includes(w)) &&
            !worn.some((w) => slot.includes(w)) &&
            !/巷|街|屋|厅|房|店|墙|桌|凳|柜|背景|环境/.test(slot),
    );
    return kept.length ? joinSlots(kept) : prompt;
}

/** 人物进图栏：剔动作/情绪/手持短语；「性格与关系」是档案栏，原样保留 */
const CHARACTER_PROFILE_LABELS = new Set(["显著特征", "外貌体型", "着装", "随身饰物与物件", "主色", "变装"]);
function stripCharacterBehaviorField(field: StudioEntityField): StudioEntityField {
    if (!CHARACTER_PROFILE_LABELS.has(field.label)) return field;
    const slots = splitSlots(field.value);
    const kept = slots.filter(
        (slot) =>
            !HELD_PHRASES.some((w) => slot.includes(w)) &&
            !MOTION_PHRASES.some((w) => slot.includes(w)) &&
            !MOOD_WORDS.some((w) => slot.includes(w)) &&
            !PSYCHE_WORDS.some((w) => slot.includes(w)) &&
            !RELATION_WORDS.some((w) => slot.includes(w)),
    );
    return { ...field, value: joinSlots(kept) };
}

/** 场景某一槽是否混入本批已知人名；称谓/肢体/动物/动态的识别归提取契约（SKILL），代码不设开放枚举 */
function sceneSlotHasPerson(slot: string, personNames: Set<string>): boolean {
    return [...personNames].some((name) => Boolean(name) && slot.includes(name));
}
/** 朝向槽：朝南/朝上/朝左… */
const SCENE_PROP_ORIENT_RE = /朝[东南西北上下左右前后]/;
/** 尺寸参照槽：约一人高/一臂长/两指宽… */
const SCENE_PROP_SIZE_RE = /约.{0,4}(高|长|宽|臂|指|掌|寸|尺|米|头)/;
/** 可动性/动作标签槽 */
const SCENE_PROP_MOTION_WORDS = ["固定", "可动", "剧情可动", "过场", "静止", "动态", "可操作"];

/**
 * 场景「陈设清单」兜底清理：只留静态陈设的物件名＋位置，
 * 剔掉本批人名整条，以及朝向、尺寸参照、可动性这类不进空景画面的标签槽。
 */
function stripSceneProps(field: StudioEntityField, personNames: Set<string>): StudioEntityField {
    if (field.label !== "陈设清单") return field;
    const entries = field.value.split(/[;；]/).map((s) => s.trim()).filter(Boolean);
    const kept: string[] = [];
    for (const entry of entries) {
        const slots = entry.split(/[｜|]/).map((s) => s.trim()).filter(Boolean);
        if (!slots.length) continue;
        const head = slots[0];
        const headNorm = head.replace(/\s+/g, "");
        if (personNames.has(headNorm)) continue;
        if (HELD_BAG_PROP_BLACKLIST.some((word) => head.includes(word))) continue;
        const location = slots[1] || "";
        const extras = slots
            .slice(2)
            .filter(
                (slot) =>
                    !SCENE_PROP_ORIENT_RE.test(slot) &&
                    !SCENE_PROP_SIZE_RE.test(slot) &&
                    !SCENE_PROP_MOTION_WORDS.some((word) => slot.includes(word)),
            );
        const parts = [head, location, ...extras].filter(Boolean);
        if (parts.length) kept.push(parts.join("，"));
    }
    return { ...field, value: kept.join("；") };
}

/** 其余场景进图栏：剥离混入的本批人名槽位（陈设清单走上面的专用清洗）；称谓/肢体/动物/动态归提取契约识别 */
const SCENE_PERSON_CLEAN_LABELS = new Set([
    "空间类型", "年代地域", "尺度与通道", "层高墙高", "前中后景", "地面", "基准墙与墙面", "边界与出口",
    "稳定地标", "唯一痕迹", "器物与织物材质", "光源", "环境染色", "光影锚点句",
]);

function stripScenePersonField(field: StudioEntityField, personNames: Set<string>): StudioEntityField {
    if (!SCENE_PERSON_CLEAN_LABELS.has(field.label)) return field;
    const slots = splitSlots(field.value).filter((slot) => !sceneSlotHasPerson(slot, personNames));
    return { ...field, value: joinSlots(slots) };
}

/** 编译/闸门复用：判断一段场景文本是否仍残留本批人名指代（清洗后兜底核对用） */
export function sceneTextHasPerson(text: string, personNames: Set<string> = new Set()): boolean {
    return splitSlots(String(text || "")).some((slot) => sceneSlotHasPerson(slot, personNames));
}

/** 编译端兜底：场景字段值进图前再比对一次本批人名（提取端漏网时的第二道闸；无开放词表，人名集合留空则直通） */
export function cleanSceneFieldValue(label: string, value: string): string {
    return stripScenePersonField({ label, value: String(value || "") }, new Set()).value;
}

/** 人物 prompt 整句兜底清洗：剔汗态、手持、瞬时动作、情绪神态、心理动机与人物关系槽 */
export function cleanCharacterPrompt(prompt: string): string {
    return stripCharacterBehaviorPrompt(prompt);
}

function draftOwnershipText(draft: DraftEntity): string {
    return [draft.name, draft.sourceText, draft.prompt, ...draft.fields.map((f) => `${f.label}${f.value}`)].join(" ");
}

const normAlias = (text: string) => String(text || "").replace(/\s+/g, "");

/**
 * 归属硬过滤：模型或规则提取都可能把随身物、场景自带陈设误提成道具卡。
 * 只剔高置信两类；真正从画面外带入、中途获得、用完即弃的小件消耗品保留。
 * 场景/道具的别名里串进的人物名一并剔除（场景 aliases 只收空间叫法）。
 * 被剔的卡如确属遗漏，可在设定页手动「+ 道具」补建。
 */
export function filterDraftsByOwnership(drafts: DraftEntity[]): DraftEntity[] {
    const blacklist = [...WORN_ON_BODY_PROP_BLACKLIST, ...SCENE_STOCK_PROP_BLACKLIST, ...HELD_BAG_PROP_BLACKLIST];
    const personNames = new Set(
        drafts.filter((d) => d.kind === "character").flatMap((d) => [d.name, ...d.aliases]).map(normAlias).filter(Boolean),
    );
    const result: DraftEntity[] = [];
    for (const draft of drafts) {
        if (draft.kind === "prop") {
            const text = draftOwnershipText(draft);
            if (blacklist.some((word) => text.includes(word))) continue;
        }
        const aliases = draft.kind === "character" ? draft.aliases : draft.aliases.filter((a) => !personNames.has(normAlias(a)));
        const fields =
            draft.kind === "scene"
                ? draft.fields
                    .map(stripClothingFromFabric)
                    .map((f) => stripSceneProps(f, personNames))
                    .map((f) => stripScenePersonField(f, personNames))
                : draft.kind === "character"
                  ? draft.fields
                        .map(stripClothingFromAccessory)
                        .map(stripHeldFromFeature)
                        .map(stripCharacterBehaviorField)
                  : draft.fields;
        const prompt =
            draft.kind === "character"
                ? stripCharacterBehaviorPrompt(draft.prompt)
                : draft.kind === "scene"
                  ? stripSceneBehaviorPrompt(draft.prompt, personNames)
                  : stripPropPrompt(draft.prompt);
        result.push({ ...draft, aliases, fields, prompt });
    }
    return result;
}

/** 按场次切分剧本。认不出场次标记时整篇算一场。skill 决定用哪套场次头规则。 */
export function splitScenes(script: string, skill?: StudioSkill | null): StudioScene[] {
    const text = String(script || "").replace(/\r\n/g, "\n");
    if (!text.trim()) return [];
    const lines = text.split("\n");
    const matchers = compileScenePatterns(skill);
    // 默认 60 字上限只适合「分场1：地点，概述」这类短头。段表型方案（新包 S01 段表）一行一段、
    // 九栏全在一行，必须按方案自带的上限放行，否则整张表会被当成一场正文。
    const headMax = Number(skill?.sceneHeadMaxLength) > 0 ? Number(skill?.sceneHeadMaxLength) : 60;
    const isSceneHead = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.length > headMax) return false;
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

    return survivors.map(({ name }) => {
        const sourceText = firstLine.get(name) || "";
        return {
            kind: "character" as const,
            name,
            sourceText,
            prompt: `${name}，全身站姿，正面，中性表情，纯色浅灰背景，写实电影质感，柔和顶光，服装与发型细节清晰，8k`,
            aliases: [],
            fields: characterFieldsFromText(name, sourceText),
        };
    });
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
                aliases: [],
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
            aliases: [],
            fields: [],
        }));
}

/** 规则兜底：不依赖任何模型，保证链路能跑通。 */
export function extractByRule(script: string, skill?: StudioSkill | null): ExtractResult {
    const props = skill?.includeProps === false ? [] : guessProps(script);
    const list = filterDraftsByOwnership(dedupe([...guessCharacters(script), ...guessScenes(script), ...props]));
    const limit = Number(skill?.maxEntities ?? 30) || 30;
    const kept = list.slice(0, limit);
    return {
        style: "电影级写实",
        engine: "rule",
        entities: kept,
    };
}

/**
 * 按分镜表／提示词反推设定卡时的输入摘要（新包 02 表 ①④ 区、03 表 C 区的原料都在这里）：
 * - 分镜表：八列表全留，并单独抠出每镜「动作链」列——「被使用的物件／人物接触的道具」只能从动作链倒推；
 * - 提示词：留 subject_definitions（认实体）、<d> 台词，再留 detailed_description 里带接触/持物动词的句子
 *   （谁抓了谁、把什么搁在哪）——上一版把整段英文动作描写丢掉，接触关系就断了，场景卡自然没有人物接触的道具。
 */
const CONTACT_VERB_RE =
    /\b(hold|holds|holding|held|grab|grabs|grabbing|grip|grips|pick|picks|picking|take|takes|taking|put|puts|putting|set|sets|setting|place|places|placing|touch|touches|touching|press|presses|pressing|pull|pulls|push|pushes|open|opens|close|closes|hand|hands|handing|wrap|wraps|hang|hangs|carry|carries|lift|lifts|reach|reaches|stir|stirs|pour|pours|wipe|wipes|cut|cuts|slide|slides|drop|drops|throw|throws|catch|catches|snatch|snatches|tap|taps|pat|pats|rub|rubs|clutch|clutches|clench|clenches|rest|rests|lean|leans|stack|stacks|hang|hangs|insert|inserts|draw|draws|unscrew|screw|peel|tear|tears|fold|folds|scoop|scoops|grab|carry|place|lay|lays)\b/i;

/** 从分镜表里抠「镜号：动作链」——按表头找列，列序变了也不会读错格 */
function boardChainLines(board: string): string {
    const rows = String(board || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("|"));
    if (rows.length < 2) return "";
    const split = (row: string) =>
        row
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim());
    const head = split(rows[0]);
    const chainIdx = head.findIndex((cell) => /动作链/.test(cell));
    if (chainIdx < 0) return "";
    const noIdx = head.findIndex((cell) => /^(镜|镜头|镜号|No\.?)$/i.test(cell));
    const lines: string[] = [];
    for (const row of rows.slice(1)) {
        const cells = split(row);
        if (!cells.some((cell) => cell && !/^:?-{2,}:?$/.test(cell))) continue;
        if (cells.length <= chainIdx) continue;
        const chain = cells[chainIdx];
        if (!chain || /^:?-{2,}:?$/.test(chain)) continue;
        const no = noIdx >= 0 && cells[noIdx] ? cells[noIdx] : String(lines.length + 1);
        lines.push(`镜 ${no}：${chain}`);
    }
    return lines.join("\n");
}

/** 提示词 detailed_description 里带接触/持物动词的句子（英文原句，用来对照动作链看谁碰了什么） */
function promptContactLines(text: string): string {
    const body = /detailed_description\s*[:：]\s*([\s\S]*?)(?=\n\s*(?:overall_soundscape|non_diegetic_music)\s*[:：]|$)/i.exec(text)?.[1] || "";
    if (!body.trim()) return "";
    const sentences = body
        .replace(/<d>[\s\S]*?<\/d>/g, " ")
        .split(/(?<=[.!?])\s+/)
        .map((sentence) => sentence.replace(/\s+/g, " ").trim())
        .filter((sentence) => sentence.length > 12 && CONTACT_VERB_RE.test(sentence) && /<Subject|\b(he|she|they|his|her|their)\b/i.test(sentence));
    const seen = new Set<string>();
    const picked: string[] = [];
    for (const sentence of sentences) {
        const key = sentence.slice(0, 48).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        picked.push(sentence);
        if (picked.length >= 6) break;
    }
    return picked.join("\n");
}

export function shotsDigest(shots: Array<{ no?: string; title?: string; turn?: string; detail?: string; board?: string; text?: string }>): string {
    const usable = shots.filter((shot) => (shot.board || "").trim() || (shot.text || "").trim());
    if (!usable.length) return "";
    const budget = Math.max(800, Math.floor(22000 / usable.length));
    const parts: string[] = [];
    for (const shot of usable) {
        const lines: string[] = [`## 段 ${shot.no || ""}｜${shot.title || ""}`];
        if (shot.turn) lines.push(`结束时什么变了：${shot.turn}`);
        if (shot.detail) lines.push(`细节：${shot.detail}`);
        const board = (shot.board || "").trim();
        if (board) {
            const chains = boardChainLines(board);
            if (chains) lines.push(`【动作链（人物接触与使用物，一件不许丢）】\n${chains}`);
            lines.push(`【分镜表】\n${board.slice(0, Math.max(600, budget))}`);
        }
        const text = (shot.text || "").trim();
        if (text) {
            const defs = /subject_definitions[^\n]*\n([\s\S]*?)(?=\n\s*summary\s*[:：])/i.exec(text)?.[1]?.trim() || "";
            const dialogue = [...text.matchAll(/<d>\s*(\[[^\]]*\])?\s*([^<]*)<\/d>/g)]
                .map((m) => m[2].trim())
                .filter(Boolean)
                .join(" / ");
            const contact = promptContactLines(text);
            const bits = [
                defs ? `主体定义：\n${defs}` : "",
                dialogue ? `台词：${dialogue}` : "",
                contact ? `动作与接触（英文）：\n${contact}` : "",
            ]
                .filter(Boolean)
                .join("\n");
            const remain = Math.max(300, budget - Math.min(board.length, budget));
            if (bits) lines.push(`【提示词】\n${bits.slice(0, remain)}`);
        }
        parts.push(lines.join("\n"));
    }
    return parts.join("\n\n").slice(0, 24000);
}

export type ExtractOptions = {
    /** 解析方案（切场规则 + 提取提示词 + 字段模板） */
    skill?: StudioSkill | null;
    /** 流式回显（部分厂商会一次性返回，可能只触发一次） */
    onDelta?: (text: string) => void;
    /**
     * 是否并列装载新包资产判据（A13 音频资产 / A15 图像资产三件套）。
     * 默认 true：提取设定产出的资产卡本就属于 A13/A15，新包判据比旧包更细；
     * JSON 输出契约仍在 base 里、放最后，下游解析结构不变。
     * 传 false 只用旧角色圣经包（给需要完全复现旧行为的调用方）。
     */
    assetBible?: boolean;
    /** 喂给模型的是哪类文本：默认「剧本」；按分镜表／提示词反推时传「分镜表与提示词」 */
    sourceLabel?: string;
};

/** 模型提取，失败时自动回落到规则提取。 */
export async function extractByModel(config: AiConfig, script: string, options: ExtractOptions = {}): Promise<ExtractResult> {
    const content = String(script || "").trim();
    const skill = options.skill || null;
    if (!content) return { style: "电影级写实", engine: "rule", entities: [] };
    const base = skill ? buildExtractSystem(skill) : EXTRACT_SYSTEM;
    const hint = content.slice(0, 800);
    // 旧包字段契约（角色圣经包）必装：下游按这套字段名解析。
    const bible = await loadSkillContext("extract.entities", { hint });
    // 新包资产判据（三件套）并列补充：人物四视图/场景开口依据/道具在场五字段/音频卡。
    // 装载失败（离线/未构建）不影响旧包，降级为原行为，不报错。
    const useAssetBible = options.assetBible !== false;
    const asset = useAssetBible ? await loadSkillContext("extract.assets", { hint }) : null;
    // 资产卡的细则（四卡型字段、音色、物件初始状态、场景空间边界）按需查，不预先全塞
    const toolHint = `\n\n---\n【完整技能库可查】上面是常用部分。项目技能库还有全文（四卡型字段清单、音色卡、物件初始状态、场景模板库、空间拓扑）。拆卡前不确定某类该写哪些字段，先调 skill_list 看清单，再调 skill_read 读对应小节。卡的字段名必须照原文，不要自己发明。`;
    const middle = [bible?.text, asset ? `---\n【新包资产判据 A13/A15 · 人物四视图／场景开口依据／道具在场五字段／音频卡】\n${asset.text}` : null].filter(Boolean).join("\n");
    // 两组判据必须分工，否则会互相打架：新包资产表是「人填表」，栏名（A 身份行／B 外形参数／F 音色区…）
    // 不是 JSON 契约；而字段 label 是下游的取值键（studio-generate 按「性别」「年龄段」取、卡面按「音色」取），
    // 模型若照新包栏名改写 label，出图与配音会静默落空——版式还在、内容全空。
    const division = asset
        ? `---\n【判据分工（两组判据同时生效，冲突按此裁定）】
1. 建不建卡、建哪种卡 —— 听新包：
   · 「地」必须是能写出"从哪进、往哪走、在哪停"的演出位置才建 scene 卡；城市/区域/沿途道路/村道/地标属路程，最多当过场，不建卡。
   · 「物」必须在本段的「事」里被拿起、使用或移交才建 prop 卡；只被环境描写带过的不建。
   · 段卡 12 的「那个细节」是本段最该给特写的情节道具，优先建卡。
2. 字段名、字段条数、JSON 结构 —— 听工作台字段模板（见下文输出约束第 3、6 条）：
   · label 一字不差，不许改用新包资产表的栏名，不许自创、不许合并、不许省略。
   · 新包判据决定"这一格该填什么内容"，不决定"这一格叫什么名字"。
3. 一句话：卡该不该建听新包，卡上怎么写听模板。`
        : "";
    const system = middle
        ? `${middle}\n${division}\n${toolHint}\n\n---\n${base}`
        : `${toolHint}\n\n${base}`;
    const messages = [
        { role: "system" as const, content: system },
        { role: "user" as const, content: `${options.sourceLabel || "剧本"}如下：\n\n${content.slice(0, 24000)}` },
    ];
    const runOnce = async (msgs: ChatMessage[], onDelta?: (text: string) => void, maxTokens?: number): Promise<ExtractResult> => {
        const answer = await requestTextModel(config, msgs, onDelta, { useSkillTools: true, maxTokens });
        const parsed = parseJsonLoose(answer) as Record<string, unknown>;
        const list = Array.isArray(parsed?.entities) ? parsed.entities : [];
        const entities = filterDraftsByOwnership(dedupe(list.map(normalizeDraft).filter((item): item is DraftEntity => Boolean(item))));
        if (!entities.length) throw new Error("模型返回里没有可用实体（可能没按要求输出 JSON）");
        const style = sanitizeLookStyle(String(parsed?.style ?? "")) || "电影级写实";
        const limit = Number(skill?.maxEntities ?? 30) || 30;
        const kept = entities.slice(0, limit);
        // 资产卡闸门（A15）在这里过一遍：不拦保存，但要把「缺栏／混人物／形容词」当场报出来，
        // 否则用户要等到出图那一刻才被 throw 拦住，还以为是工作台坏了。
        return { style, engine: "model", entities: kept, warnings: collectDraftIssues(kept) };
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
            // 读到上限就收工具：不让它继续翻资料，逼它用已有材料直接交正文。
            // 不设这道闸，模型会一直调 skill_read 直到轮次耗尽，用户看到的就是「提示词出不来」。
            const forceText = Boolean(tools) && round >= maxRounds;
            if (forceText) {
                msgs.push({
                    role: "user",
                    content: "资料已经够用，这一轮不要再调任何工具。直接用已有信息输出最终结果：出词就交完整六段式（===PROMPT=== … ===END===），排镜就交整张表。",
                });
            }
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
                        ...(tools && !forceText ? { extraBody: { tools, tool_choice: "auto" } } : {}),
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
                if (forceText && !text.trim()) {
                    throw new Error("模型收回工具后仍没有给出正文，已停止。可再点一次重试，或把范围缩小到这一段/这一场。");
                }
                onDelta?.(text);
                return text;
            }
            if (forceText) {
                // 已经收回工具还只给工具调用、不给正文 → 如实报错，不再无限空转
                const text = String(payload.content || "");
                if (text.trim()) {
                    onDelta?.(text);
                    return text;
                }
                throw new Error("模型反复调用技能工具仍没有给出正文，已停止。可再点一次重试，或把范围缩小到这一段/这一场。");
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
        aliases: draft.aliases,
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

/**
 * 重提时把结果并回已有卡：同名同类**覆盖内容**，不新建重复卡。
 * 之前只按「同名就跳过」，导致旧卡永远不被更新——闸门一严，重提等于没提，卡上还是旧字段。
 * 保留运行态：id、已生成的图、状态、配音；用户手动锁过整段提示词（promptLocked）则不覆盖 prompt，只更新字段。
 */
/** 最长公共子串长度：场景卡换前缀（巷子口／破巷子）时用来判断是不是同一张 */
function longestCommon(a: string, b: string): number {
    const s1 = Array.from(a);
    const s2 = Array.from(b);
    let best = 0;
    const dp = new Array(s2.length + 1).fill(0);
    for (let i = 1; i <= s1.length; i += 1) {
        let prev = 0;
        for (let j = 1; j <= s2.length; j += 1) {
            const tmp = dp[j];
            dp[j] = s1[i - 1] === s2[j - 1] ? prev + 1 : 0;
            if (dp[j] > best) best = dp[j];
            prev = tmp;
        }
    }
    return best;
}

/** 同一场景被模型改了名（巷子口煎饼摊／破巷子煎饼摊）也算同一张：公共子串占短名一半以上 */
function sameScene(a: string, b: string): boolean {
    const short = Math.min(Array.from(a).length, Array.from(b).length);
    if (short < 4) return false;
    return longestCommon(a, b) / short >= 0.5;
}

export function mergeExtracted(
    prev: StudioEntity[],
    drafts: DraftEntity[],
): { entities: StudioEntity[]; added: number; updated: number } {
    const entities = [...prev];
    const indexOf = new Map<string, number>();
    prev.forEach((item, i) => indexOf.set(`${item.kind}:${item.name}`, i));
    let added = 0;
    let updated = 0;
    for (const draft of drafts) {
        const key = `${draft.kind}:${draft.name}`;
        let at = indexOf.get(key);
        if (at === undefined && draft.kind === "scene") {
            // 模型给同一场景换个前缀就新建一张，重提会越提越多；场景按名称相似度认作同一张
            at = entities.findIndex((item) => item.kind === "scene" && sameScene(item.name, draft.name));
        }
        if (at === undefined || at < 0) {
            const entity = createEntity(draft);
            indexOf.set(key, entities.length);
            entities.push(entity);
            added += 1;
            continue;
        }
        const old = entities[at];
        entities[at] = {
            ...old,
            sourceText: draft.sourceText || old.sourceText,
            prompt: old.promptLocked ? old.prompt : draft.prompt || old.prompt,
            fields: draft.fields.length ? draft.fields : old.fields,
            aliases: draft.aliases?.length ? draft.aliases : old.aliases,
            updatedAt: new Date().toISOString(),
        };
        updated += 1;
    }
    return { entities, added, updated };
}

/** 卡片拼进提示词时用的文本块：名称 + 提示词 + 关键字段 */
export function entityPromptBlock(entity: StudioEntity): string {
    const parts = [entity.prompt || entity.name];
    for (const field of entity.fields) {
        if (field.label && field.value) parts.push(`${field.label}：${field.value}`);
    }
    return `${entity.name}：${parts.join("，")}`;
}
