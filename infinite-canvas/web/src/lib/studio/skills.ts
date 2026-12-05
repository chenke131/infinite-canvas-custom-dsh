// 解析方案（Skill）：导入剧本时决定「怎么切场」，提取设定时决定「按什么规范出卡」。
// 内置几套常见写法，用户可另存为自定义再改，随项目一起持久化。
import type { StudioData, StudioSkill } from "@/types/studio";

/** 通用场次头规则（不认识任何方案时用） */
export const DEFAULT_SCENE_PATTERNS = [
    "^(场次|场景|分场|场)\\s*[0-9０-９一二三四五六七八九十百零]+\\s*[：:、.．]",
    "^第\\s*[0-9０-９一二三四五六七八九十百零]+\\s*[场幕]",
    "^【\\s*(场次|场景|分场)\\s*[0-9０-９一二三四五六七八九十百零]*\\s*[：:、.．]?\\s*[^】]*】",
    "^(SCENE|INT\\.|EXT\\.)\\s*[\\d.]*",
    "^\\d+\\s*[-－.]\\s*\\d+\\s*(内|外|日|夜|·|\\s)",
];

const GENERAL_PROMPT = [
    "你是影视剧的剧本统筹。任务是从剧本里提取「设定层」需要的实体，供后续文生图建立视觉基准。",
    "只输出一个 JSON 对象，不要输出 markdown 代码块标记，不要任何解释文字。",
    "",
    "提取规则：",
    "1. character：剧本里出现的人。name 用人名；只有称谓没有名字时保留称谓（如 老妈子）。",
    "2. scene：地点或空间。prompt 必须写成空镜环境描述，不写人物、不写剧情。",
    "3. prop：有戏剧功能或反复出现的物件（首饰、信件、武器、食物等）。一次性背景杂物不要提。",
    "4. prompt 只写视觉可见的信息：外观、服饰、材质、光线、构图、景别。禁止写剧情、心理、台词。",
    "5. prompt 长度 40 到 120 字，逗号分隔的短语，不要完整句子。",
    "6. 同一实体只出现一次，不要重复。",
].join("\n");

const H3_PROMPT = [
    "你是 H3 出片工程的剧本统筹，正在做「剧本 → 资产层」这一步。产出是四卡型里的三张：场景卡 ENV、人物卡 CHR、道具卡 PROP（音色卡不在本次范围）。",
    "只输出一个 JSON 对象，不要输出 markdown 代码块标记，不要任何解释文字。",
    "",
    "【三链原则】剧本写的，资产图里必须有；资产图画的，提示词里必须指认得准；任一处漂了，模型就回到摸黑状态。",
    "",
    "【建不建卡，按四层判断，不许混层】",
    "1. 身份层：还是同一个人／同一地点／同一件物吗？是 → 同一张卡。",
    "2. 视觉状态层：服装、伤势、开合、破损、昼夜、天气真的变了？→ 记进 fields，不新建实体。",
    "3. 展示视图层：只是换了机位、方位、画幅？→ 不新建实体。",
    "4. 场次使用层：只是表情、姿势、视线、站位、持有者变了？→ 不新建实体。",
    "一句话：瞬时表情不建卡，短暂愤怒不建人，同物换持有者不建新物。",
    "",
    "【优先级，判据只有一句：它会不会在不同镜头里反复出现】",
    "P1 推动剧情／视觉焦点／身份识别载体 → 必建；P2 反复可见需一致 → 建但可简；P3 一次性辅助布景 → 归场景陈设，不建卡。答不出的不建卡。",
    "",
    "【张数上限，超了先砍 P3，不许凑数】",
    "人物最多 8 张：只留 P1 主角与 P2 反复出现者。司机、侍者、管家、前台、保镖、店员这类换了演员镜头里也看不出差别的 P3 龙套，一律不建卡，写进所在场景的「陈设清单」或直接不写。",
    "场景最多 6 张：只留承载主要动作的空间。同一空间的走廊／门口／里间属于同一空间，记进该卡「边界与出口」，不另建。",
    "道具最多 8 张：只收「被人物带进画面」的。戴在身上、挂在身上的（礼帽、领带、扳指、怀表、耳钉、烟袋）写进人物卡的「配饰／随身物件」，绝不单独建道具卡；场景里固定摆着的（柜台、灯、缸、招牌）归场景陈设。",
    "宁可少建、不许漏字段：一张卡 24 栏写满，胜过三张卡各写三行。",
    "",
    "【各类卡写什么】",
    "character：只写镜头能验证的特征（疤、痣、指节旧伤），不写「气质」「清冷」这种拍不出来的词。必须写清全身服装（上身／下身／鞋／配饰，一项都不能省）、剪影靠什么认出他（帽子／肩线／拐杖／发髻）、随身常驻物件直接画进人物卡不另建道具卡。",
    "scene：prompt 写成空镜环境，不写人、不写剧情。陈设要写「起手状态」（门关着、缸满水、柴垛齐到窗台），不是只列名词。光源光（哪来的光）和环境染色（整体偏什么色）分开写，不许混成一栏。陈设清单必须逐件写，一件一行，格式固定：物件名｜位置｜朝向｜尺寸参照｜起手状态｜可动性（固定／剧情可动）；一场戏的主空间至少写到 8 件，超过 8 件继续写，不许用「等」「若干」收尾。空间组必须给：场景尺度（步数或米）、房屋朝向、层高墙高、前中后景各占多少、透视（单点／两点＋消失点落点）、地面做法、通行最窄处有多宽。材质组按地面／墙面／器物／织物分四行，各写材质＋老化；再给一处全场景唯一的痕迹（位置写清）。接口组写入画接口（从哪条边进）、出口通向哪、与相邻场景是同轴还是跨轴硬切。成套图五栏必填：空间清单（本场所有子空间逐条列，格式：子空间名｜可见范围｜覆盖哪个动作落点，一个场景几张卡由这份清单决定，不许只写「室内」「室外」）；成套图计划（写明先出母图，再按清单裂变外景／室内主场景／180°反打／跨空间联通各几张，反打能不能做由母图画没画到那一面决定）；光影锚点句（一句可直接复用的统一光线句，同场所有图原样带上，多一句少一句都会串味）；反打光换算（顺时针 180° 后主光从哪个方向进、影子朝哪、亮度比例）；统一画幅与机位（画幅比例、机位高度米数、焦段，同场所有图必须一致）。",
    "prop：先分挂图条件——①场景自带（有固定位置、场景图能画出来）→ 不建卡，归场景陈设；②被人物带进画面（从口袋掏出、拎进门）→ 建卡。只写初始状态，不枚举「撑开／收拢／点亮／装满」这类临时形态。必须给唯一识别点和尺寸参照（约两指长、半臂高）。",
    "",
    "【来源必须诚实】fields 的 value 如果是剧本没写、你按常理补的设计值，前面加「AI设计：」；剧本原文写了的加「原文：」；用户设定加「用户设定：」。不许把设计值冒充原文。",
    "【prompt 只写视觉可见信息】外观、服饰、材质、光线、构图、景别；禁止写剧情、心理、台词、情绪形容。长度 40 到 120 字，逗号分隔的短语。",
    "【同一实体只出现一次】剧本里出现的人如果只有称谓没有名字，用称谓当 name。",
].join("\n");

const SEGMENTED_PROMPT = [
    "你是漫剧/短剧的剧本统筹。这部戏是逐镜头制作的：剧本按 P01、P02、P03 这样的段号推进，一段就是一个镜头单元。",
    "任务是从剧本里提取「设定层」需要的实体，供后续文生图建立视觉基准，让同一个角色、同一个场景、同一件道具在几十段里长得一样。",
    "只输出一个 JSON 对象，不要输出 markdown 代码块标记，不要任何解释文字。",
    "",
    "提取规则：",
    "1. character：真正在画面里出场的人。只被台词提到、没入画的不建卡。称谓也算（父亲 / 母亲 / 护士），name 用剧本里的叫法。",
    "2. scene：一段戏发生的空间。同一个空间在不同段反复出现，只建一张卡。prompt 写成空镜环境，不写人、不写剧情。",
    "3. prop：有戏剧功能、会翻面、会贯穿多段的物件（一只碗、一双板鞋、一把钥匙）。纯背景陈设不建卡。",
    "4. prompt 只写视觉可见信息：年龄、体型、服装款式与颜色、发型、面部显著特征、材质、光线、构图。禁止写剧情、心理、台词、情绪形容。",
    "5. 同一角色换装/跨龄时，仍然只建一张卡，把差异写进 fields。",
    "6. prompt 长度 40 到 120 字，逗号分隔的短语，不要完整句子。",
    "7. 同一实体只出现一次。",
].join("\n");

const NOVEL_PROMPT = [
    "你是小说改编的剧本统筹。输入是散文体小说片段，不是标准剧本格式。",
    "任务是从散文里识别人、地、物，提取「设定层」实体，供后续文生图建立视觉基准。",
    "只输出一个 JSON 对象，不要输出 markdown 代码块标记，不要任何解释文字。",
    "",
    "提取规则：",
    "1. 先在脑中把散文拆成「谁在什么地方做了什么」，再抽实体；不要被长句和修饰语带偏。",
    "2. character：有动作或有台词的人。name 用小说里的称呼；只有「他/她/那人」这类指代、无法确定是谁的，不要建卡。",
    "3. scene：故事实际发生的空间（屋、院、街、车厢）。prompt 写成空镜环境，不写人、不写情节。",
    "4. prop：被反复描写、被人拿在手上、推动情节的物件。环境描写里一带而过的不要建卡。",
    "5. prompt 只写视觉可见信息：外观、服饰、材质、光线、构图、景别。禁止写心理、隐喻、情节。",
    "6. prompt 长度 40 到 120 字，逗号分隔的短语。",
    "7. 同一实体只出现一次。",
].join("\n");

/**
 * 字段 label 的唯一来源。
 * 提取端（buildExtractSystem）与出图端（studio-generate 的 fieldOf）都从这里取，
 * 任何一处自己另起名字，取值就会静默落空——版式还在，内容全空，模型只能把同一句描述复制成一排人。
 */
export const CHARACTER_FIELD_LABELS = [
    "年龄段",
    "性别",
    "时代基底",
    "国家朝代",
    "物种",
    "族裔",
    "类型基底",
    "身份职业",
    "显著特征",
    "脸型",
    "发型",
    "身材",
    "头身比",
    "上身着装",
    "下身着装",
    "鞋",
    "配饰",
    "主色",
    "随身物件",
    "变装",
    "性格标记",
    "说话方式",
    "动作与记忆点",
    "与主角关系",
] as const;

/**
 * 场景卡字段（照《场景资产卡片_模板_v1》的 0–10 组拆，只取"剧本/画面里能描述"的部分）。
 * 卡头编号、出图验收、派生链属于工序字段，不进提取——那些不是剧本事实，填了也是编的。
 */
export const SCENE_FIELD_LABELS = [
    // 3 空间
    "空间类型",
    "场景尺度",
    "房屋朝向",
    "层高墙高",
    "前中后景",
    "透视",
    "地面",
    "边界与出口",
    "通行宽度",
    // 4 陈设
    "陈设清单",
    "剧情物触点",
    "陈设起手状态",
    "唯一痕迹",
    // 5 光源（光源光与环境染色分开）
    "光源类型",
    "光源方位",
    "色温",
    "光比",
    "投影形状落点",
    "时间与天气",
    "起手光态",
    "是否被操作",
    "环境染色",
    // 6 材质
    "地面材质",
    "墙面材质",
    "器物材质",
    "织物材质",
    "新旧程度",
    // 7 接口 + 2.9 环形方位
    "入画接口",
    "出口",
    "相邻关系",
    "环形方位",
    // 成套图（母图 → 裂变 → 反打 → 联通），昨天那套场景统一锚点
    "空间清单",
    "成套图计划",
    "母图锚点",
    "光影锚点句",
    "反打光换算",
    "统一画幅与机位",
] as const;

export const PROP_FIELD_LABELS = [
    "唯一识别点",
    "材质",
    "尺寸参照",
    "起手状态",
    "做旧程度",
    "归属",
    "剧情功能",
    "挂图条件",
    "主色",
] as const;

export const BUILTIN_SKILLS: StudioSkill[] = [
    {
        id: "builtin-h3",
        name: "H3 短剧资产（四卡型）",
        description: "按 H3 链路 L2–L4：三链原则、四层判断、P1/P2/P3 优先级，字段照资产卡模板",
        builtin: true,
        scenePatterns: DEFAULT_SCENE_PATTERNS,
        systemPrompt: H3_PROMPT,
        fieldTemplates: {
            // 出卡即全集：一栏不缺地提出来，哪个环节要用哪些栏是下游的事，不在出卡阶段做减法
            character: [...CHARACTER_FIELD_LABELS],
            scene: [...SCENE_FIELD_LABELS],
            prop: [...PROP_FIELD_LABELS],
        },
        maxEntities: 22,
        includeProps: true,
        bilingualNames: true,
    },
    {
        id: "builtin-general",
        name: "通用影视剧本",
        description: "标准剧本格式，按「场次/第N场」切场，人物场景道具都抽",
        builtin: true,
        scenePatterns: DEFAULT_SCENE_PATTERNS,
        systemPrompt: GENERAL_PROMPT,
        fieldTemplates: {
            character: ["时代基底", "服饰", "发型", "显著特征"],
            scene: ["空间结构", "光线", "材质"],
            prop: ["材质", "尺寸", "状态"],
        },
        maxEntities: 30,
        includeProps: true,
        bilingualNames: false,
    },
    {
        id: "builtin-segmented",
        name: "分段式漫剧（P01–P39）",
        description: "按 P01/P02 段号切段，一段一镜，强调跨段一致性，实体带英文别名",
        builtin: true,
        scenePatterns: [
            "^P\\s*\\d{1,3}\\b",
            "^第\\s*\\d{1,3}\\s*段",
            "^【\\s*P?\\s*\\d{1,3}\\s*[^】]{0,24}】",
            "^\\d{1,3}\\s*[.、．]\\s*\\S",
        ],
        systemPrompt: SEGMENTED_PROMPT,
        fieldTemplates: {
            character: ["年龄", "时代基底", "服装", "发型", "体型", "显著特征"],
            scene: ["空间结构", "陈设", "光源", "色调"],
            prop: ["材质", "尺寸", "状态", "归属"],
        },
        maxEntities: 40,
        includeProps: true,
        bilingualNames: true,
    },
    {
        id: "builtin-novel",
        name: "小说改编",
        description: "散文体/小说片段，按章节切分，从叙述里反推人物与场景",
        builtin: true,
        scenePatterns: ["^第\\s*[0-9一二三四五六七八九十百]+\\s*[章回节]", "^\\d{1,3}\\s*[.、．]\\s*\\S", "^#{1,3}\\s"],
        systemPrompt: NOVEL_PROMPT,
        fieldTemplates: {
            character: ["年龄", "身份", "服饰", "发型", "显著特征"],
            scene: ["空间结构", "光线", "材质"],
            prop: ["材质", "尺寸", "状态"],
        },
        maxEntities: 30,
        includeProps: true,
        bilingualNames: false,
    },
    {
        id: "builtin-blank",
        name: "空白自定义",
        description: "什么都不预设，规则和提示词全部由你写",
        builtin: true,
        scenePatterns: [],
        systemPrompt: "",
        fieldTemplates: { character: [], scene: [], prop: [] },
        maxEntities: 30,
        includeProps: true,
        bilingualNames: false,
    },
];

export const DEFAULT_SKILL_ID = BUILTIN_SKILLS[0].id;

/** 内置 + 用户自定义，按顺序排列 */
export function allSkills(studio?: Pick<StudioData, "customSkills"> | null): StudioSkill[] {
    const custom = Array.isArray(studio?.customSkills) ? studio!.customSkills! : [];
    return [...BUILTIN_SKILLS, ...custom.filter((item) => item && item.id && item.name)];
}

/** 取当前方案；id 失效时退回第一个内置方案 */
export function resolveSkill(studio?: Pick<StudioData, "skillId" | "customSkills"> | null): StudioSkill {
    const skills = allSkills(studio);
    const hit = skills.find((item) => item.id === studio?.skillId);
    return hit || skills[0];
}

/** 场次头正则：用户写错了就跳过那一条，不让整个切场崩掉 */
export function compileScenePatterns(skill?: StudioSkill | null): RegExp[] {
    const source = skill?.scenePatterns?.length ? skill.scenePatterns : DEFAULT_SCENE_PATTERNS;
    const list: RegExp[] = [];
    for (const raw of source) {
        const text = String(raw || "").trim();
        if (!text) continue;
        try {
            list.push(new RegExp(text));
        } catch {
            // 非法正则忽略
        }
    }
    return list.length ? list : DEFAULT_SCENE_PATTERNS.map((item) => new RegExp(item));
}

/** 把方案的规则拼成完整系统提示词：基础规则 + 输出结构 + 字段模板 + 数量约束 */
export function buildExtractSystem(skill: StudioSkill): string {
    const base = String(skill.systemPrompt || "").trim() || GENERAL_PROMPT;
    const aliasField = ',"aliases":["英文名","其他叫法"]';
    const structure = `{"style":"整体影像风格，如 电影级写实 / 民国复古胶片","entities":[{"kind":"character|scene|prop","name":"实体名","sourceText":"剧本中关于它的原文片段","prompt":"可直接用于文生图的中文提示词"${aliasField},"fields":[{"label":"字段名","value":"字段值"}]}]}`;

    const lines = [base, "", "JSON 结构（严格按此结构输出）：", structure, ""];

    lines.push("输出约束：");
    const kinds = skill.includeProps ? "character（人）、scene（空间）、prop（道具）" : "character（人）、scene（空间）";
    lines.push(`1. kind 只能是 ${kinds}。`);
    lines.push(`2. 实体总数不超过 ${skill.maxEntities} 个，优先主角、主场景、关键道具。`);

    const templates: string[] = [];
    const { character, scene, prop } = skill.fieldTemplates;
    if (character?.length) templates.push(`character 的 fields 用：${character.join(" / ")}`);
    if (scene?.length) templates.push(`scene 的 fields 用：${scene.join(" / ")}`);
    if (skill.includeProps && prop?.length) templates.push(`prop 的 fields 用：${prop.join(" / ")}`);
    if (templates.length) {
        lines.push(
            "3. 字段按模板逐项给全：label 一字不差，不许改名、不许自创模板外的名字、不许省略、不许合并；每一项都要出现，顺序照模板。剧本没写到的写空字符串 \"\"，不要拿形容词或猜测顶上。每类实体 fields 的条数必须等于模板项数。",
        );
        lines.push(`   模板：${templates.join("；")}`);
    }

    // aliases 不是可选项：下游出词、排镜全是英文，卡上没有英文名就无法把
    // 正文里的 <Subject N> / 人名 / 台词说话人对回卡片，顺序和说话人都会错位。
    lines.push("4. 每个实体必须给 aliases：至少一个英文名（人名用拼音或常用英文拼写，场景给英文名，如 古玩店 → Antique Shop），再补剧本里可能出现的其他叫法。aliases 不许为空数组。");
    lines.push("5. 不确定是否该建卡的，宁可不建，也不要编造剧本里没有的实体。");

    return lines.join("\n");
}

/** 内置方案另存为可编辑副本 */
export function cloneSkillAsCustom(skill: StudioSkill, name?: string): StudioSkill {
    return {
        ...skill,
        id: `skill-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: name || `${skill.name} 副本`,
        description: skill.description,
        builtin: false,
        scenePatterns: [...skill.scenePatterns],
        fieldTemplates: {
            character: [...skill.fieldTemplates.character],
            scene: [...skill.fieldTemplates.scene],
            prop: [...skill.fieldTemplates.prop],
        },
    };
}
