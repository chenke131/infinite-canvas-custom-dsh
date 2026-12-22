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

// H3 提取规则以 SKILL 为唯一来源（public/skills/h3-character-bible，路由 extract.entities）。
// 这里不再内嵌 55 行规则正文：extract.entities 的 must/files 已装载 SKILL.md、角色圣经卡、
// 资产卡四卡型、场景模板库、物件初始状态等全部判据，模型还可用 skill_list/skill_read 按需查全文。

const SEGMENTED_PROMPT = [
    "你是漫剧/短剧的剧本统筹。这部戏是逐镜头制作的：剧本按 S01、S02、S03 这样的段号推进（旧稿里的 P01 只是同一段的旧写法，不另算一段），一段就是一个镜头单元。",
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
    "基础身份",
    // 「性别」「年龄段」是出图端四视图的硬取值键（studio-generate 按这两个 label 取，
    // 缺了那句「性别与年龄一眼可辨」就被静默丢掉，四视图出来分不清男女老幼）。
    // 排镜/出词也从这两栏取，所以必须留在模板里，不能只靠规则通道补。
    "性别",
    "年龄段",
    "时代背景",
    "身份定位",
    "显著特征",
    "外貌体型",
    "着装",
    "随身饰物与物件",
    "主色",
    "变装",
    // A13 人物音频资产：F 区声音参数（音频提示词的唯一来源，06 模板）；卡面 🎙 与音频资产都按这个 label 取
    "音色",
    "性格与关系",
] as const;

/**
 * 场景卡字段（照《场景资产卡片_模板_v1》的 0–10 组拆，只取"剧本/画面里能描述"的部分）。
 * 卡头编号、出图验收、派生链属于工序字段，不进提取——那些不是剧本事实，填了也是编的。
 */
export const SCENE_FIELD_LABELS = [
    // 3 空间（进图）
    "空间类型",
    "年代地域",
    "尺度与通道",
    "层高墙高",
    "前中后景",
    "地面",
    "基准墙与墙面",
    "边界与出口",
    // 4 陈设（进图）
    "陈设清单",
    "陈设秩序",
    "稳定地标",
    "唯一痕迹",
    // 6 材质（进图）
    "器物与织物材质",
    // 5 光源（光源光与环境染色分开，进图）
    "光源",
    "时间与起手光态",
    "环境染色",
    "光影锚点句",
    // 档案（不进图）
    "剧情物状态档案",
    "空间关系档案",
    "机位与轴线",
    "色彩纪律",
    "出现段落",
    "成套图档案",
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
        systemPrompt: "",
        skillRoute: "extract.entities",
        fieldTemplates: {
            // 出卡即全集：一栏不缺地提出来；哪些栏进生图提示词由出图端白名单决定，档案栏只存档不进图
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
            // 轻量方案也不许自造栏名：出图按「性别」「年龄段」取、卡面按「音色」取、
            // 排镜按「外貌体型／着装／随身饰物与物件」取，换名就是静默落空。
            character: ["基础身份", "性别", "年龄段", "外貌体型", "着装", "显著特征", "音色"],
            scene: ["空间类型", "光源", "器物与织物材质"],
            prop: ["材质", "尺寸参照", "起手状态"],
        },
        maxEntities: 30,
        includeProps: true,
        bilingualNames: false,
    },
    {
        id: "builtin-segmented",
        name: "分段式漫剧（S01 起号）",
        description: "按 S01/S02（旧稿 P01 视作同一段）切段，一段一镜，强调跨段一致性，实体带英文别名",
        builtin: true,
        // S 是新包段表口径，P 是旧稿口径——两种都认，切出来的场次都当「一段」。
        scenePatterns: [
            "^[SP]\\s*\\d{1,3}\\b",
            "^第\\s*\\d{1,3}\\s*段",
            "^【\\s*[SP]?\\s*\\d{1,3}\\s*[^】]{0,24}】",
            "^\\d{1,3}\\s*[.、．]\\s*\\S",
        ],
        systemPrompt: SEGMENTED_PROMPT,
        fieldTemplates: {
            character: ["基础身份", "性别", "年龄段", "外貌体型", "着装", "显著特征"],
            scene: ["空间类型", "陈设清单", "光源", "环境染色"],
            prop: ["材质", "尺寸参照", "起手状态", "归属"],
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
            character: ["基础身份", "性别", "年龄段", "外貌体型", "着装", "性格与关系", "显著特征"],
            scene: ["空间类型", "光源", "器物与织物材质"],
            prop: ["材质", "尺寸参照", "起手状态"],
        },
        maxEntities: 30,
        includeProps: true,
        bilingualNames: false,
    },
    {
        id: "builtin-h3-segment",
        name: "新包段卡（S01 段界）",
        description: "按新包 01_编剧总表 的段号切（S01/S02…，也认「第 N 段」和 Markdown 段表行），段界三选一；资产卡只建演出位置与会被碰到的东西",
        builtin: true,
        // 新包主表一行一段（`| S01 | 换场硬切 | 地 | 人 | 物 | … |`），所以既认行首 S01，也认表格行。
        // 段界（续接上一段／换场硬切／同场硬切）写在行内，由下游拆段层换算，切场这里只负责把段切开。
        scenePatterns: [
            "^S\\s*\\d{1,3}\\b",
            "^\\|?\\s*S\\s*\\d{1,3}\\s*\\|",
            "^第\\s*\\d{1,3}\\s*段",
            "^【\\s*S\\s*\\d{1,3}[^】]{0,24}】",
        ],
        // 段表一行一段，九栏全写在一行（实测常 80–200 字），60 字上限会让切场失效。
        sceneHeadMaxLength: 400,
        systemPrompt: "",
        skillRoute: "extract.entities",
        fieldTemplates: {
            // 字段 label 必须与出图端同源（studio-generate 按「性别」「年龄段」取、卡面按「音色」取），
            // 这里只沿用同一套标签，不因新包栏名改写——改了出图与配音会静默落空。
            character: [...CHARACTER_FIELD_LABELS],
            scene: [...SCENE_FIELD_LABELS],
            prop: [...PROP_FIELD_LABELS],
        },
        maxEntities: 22,
        includeProps: true,
        bilingualNames: true,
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
    // 规则来自 SKILL 的方案（如 H3）：正文由 loadSkillContext 注入，systemPrompt 留空是对的，
    // 不能再回退到 GENERAL_PROMPT —— 那会把通用简版规则塞进 system 并压过 SKILL 判据。
    // 没有 skillRoute 的自定义空方案保持原回退，避免用户自建方案突然没有规则。
    const own = String(skill.systemPrompt || "").trim();
    const base = own || (skill.skillRoute ? "" : GENERAL_PROMPT);
    const aliasField = ',"aliases":["英文名","其他叫法"]';
    const structure = `{"style":"全片LOOK（不是空词）：主光方位与软硬、色温倾向、明暗反差基准、成像方式；唯一强调色只写色值本身（如 油亮棕黄），不写承载它的衣物、道具或人物，那些归各自卡片；若沿用某位导演风格，写导演名＋关键特征","entities":[{"kind":"character|scene|prop","name":"实体名","sourceText":"剧本中关于它的原文片段","prompt":"可直接用于文生图的中文提示词"${aliasField},"fields":[{"label":"字段名","value":"字段值"}]}]}`;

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
            "3. 字段按模板逐项给全：label 一字不差，不许改名、不许自创模板外的名字、不许省略、不许合并；每一项都要出现，顺序照模板。剧本原文有的照原文记；剧本没写、按房型标配或常理补的设计值，value 前加「AI设计：」，不许冒充原文（来源标注只用于 fields 栏位备查，prompt 与出图词里一律不写「原文：／AI设计：／推导：／用户设定：」等字样——图像模型会把标注当成画中文字画进图）；拿不准的留空字符串 \"\"，不要硬编。每类实体 fields 的条数必须等于模板项数。scene 的「机位与轴线」照 SKILL §2.0 的格式**七行逐行写、行首写子项名**（世界方位／观看角度／相机活动区／禁区／人物轴线／眼线／正反拍组）：相机活动区、禁区、人物轴线三项必须写清（分镜排站位与正反拍靠它）；世界方位与眼线归分镜层，剧本看不出来就留空，不硬编。",
        );
        lines.push(`   模板：${templates.join("；")}`);
        // 栏名是下游取值键（出图按「性别」「年龄段」、卡面按「音色」），不能改；
        // 但每一栏「写什么」按新包资产表三件套的区项走，否则同一张卡两套口径，排镜/出词会读到两回事。
        lines.push(
            "3.1 每栏写什么（名字照模板，内容照新包资产表）：人物按 01 表 B 区外形参数逐项落位——脸型／颧骨下颌／眼型／眉形／鼻／唇形／胡须／皮肤／发型／身高体型 写进「外貌体型」（只写静息状态下的五官结构与形状，不写当下情绪或表情动作：愤怒／怒目／皱眉／咬牙／瞪眼／微笑等一律不写——四视图只出中性无表情基线，表情归视频生成阶段的分镜动作链与表情链）；惯常穿着写「着装」，随身配饰写「随身饰物与物件」，C 区不可变身份点写「显著特征」（同样不含情绪表情），状态版本写「变装」；「音色」照 06_音频提示词模板写 F 区声音参数——按 性别年龄感／音区与厚度／音质／音量／咬字／口音 六项顺序写 60–120 字，只写物理音色（如「中年男声，音区中偏低，胸腔共鸣，音质偏亮，音量中等偏大，咬字清楚偏硬，北方口音」），绝不写情绪词（悲伤／愤怒／温柔）、韵律词（停顿／拖长／句尾上扬）、表演指令（哭着说／喘着说），可末尾附 2–4 字音色层声音标签；场景按 02 表落位：①②③ 出图项（空间骨架、大件摆放、材质、光）写进对应栏；① 区「被使用的」必须从本段/本剧动作链倒推（动作链里每个「动词＋对象」的对象：推开门→门、取下外套→钉子/外套、坐到椅子上→椅子、抄起铲子翻饼/磕鸡蛋/舀面糊→铲子、鸡蛋、面糊盆），一件不能丢，逐行写进「剧情物状态档案」栏，格式「物件名｜使用前放在哪（取用位置）｜初始状态｜支撑哪几段」；未单独立卡（一开始就在场景里）的物件必须同时逐件写进 scene 的 prompt 五段母版「布局」或「地标」段（物件名、件数、材质、颜色、使用前摆在哪、什么姿态）——不写进 prompt 模型就不会画，视频阶段 H3 会随机现造一把铲子、一个鸡蛋；已立道具卡的只写一句在场说明且行首标「已立道具卡：」（如「已立道具卡：铁锅铲斜靠灶台右侧锅沿，铲头朝下、柄朝右上」），本体细节留在道具卡不重复、也不进场景出图词；② 区填充锚点只写静态陈设；④ 开口依据整节写进「空间关系档案」栏（档案栏，不进图也不进生成提示词，值里不用再手写这句），逐项写全：世界坐标（给人核对，如「主路南北向宽 6 米，目的地北端」）／相对坐标（只用画内可见参照物，如「人从画面下方进、向上出」）／朝向翻译（动线→开口）／站位点／进出点／可走区间；「边界与出口」只写空间边界与出入口在哪面，不写人；⑤ 标注项不许混进「陈设清单」；道具按 03 表 B 区本体写「唯一识别点」「尺寸参照」「材质」「做旧程度」，C 区在场五字段（位置／姿态／朝向／接触／状态）五项逐项标名合写进「起手状态」栏，A 区剧情作用与 D 区生命周期（初始态—被拿起—使用中—被放下—收束）写「剧情功能」「归属」，收束位置与 A 区一致。同一件事只写一栏，不许跨栏重抄。",
        );
        lines.push(
            "3.2 「性别」「年龄段」是出图与排镜的取值键，只填一个词：性别只写「男」或「女」；年龄段只写剧本能撑住的粗档（儿童／少年／青年／中年／老年）。依据只有两处——剧本原文与人物称呼（他/她、爹/娘/叔/婶、老/小…）。原文与称呼都推不出就留空字符串，不许按性格、职业、长相、名字猜。",
        );
    }

    // aliases 不是可选项：下游出词、排镜全是英文，卡上没有英文名就无法把
    // 正文里的 <Subject N> / 人名 / 台词说话人对回卡片，顺序和说话人都会错位。
    lines.push("4. 每个实体必须给 aliases：至少一个英文名（人名用拼音或常用英文拼写，场景给英文名，如 古玩店 → Antique Shop），再补剧本里可能出现的其他叫法；场景卡的 aliases 只收空间的其他叫法，不收人物称谓或人名。aliases 不许为空数组。");
    lines.push("5. 不确定是否该建卡的，宁可不建，也不要编造剧本里没有的实体。");
    lines.push("6. prop 归属硬闸：戴在、挂在、纹在人物身上的（首饰、帽、围巾、眼镜、纹身、嘴里常驻叼着的东西）归人物卡；一开始就在场景固定位置的容器、食物成品、工具、车辆、家具归场景陈设；这两类绝不建 prop 卡。只有从画面外被带入、剧情中途获得、用完即弃的一次性消耗品才建 prop 卡；同一物件不许在人物卡、场景卡、道具卡里重复出现。");
    // 五段格式的判据在 SKILL（《场景模板库》「母图提示词五段成文格式」已随 extract.entities 注入），
    // 这里只写 JSON 契约需要的段序与落位，不复述 SKILL 正文。
    lines.push("7. scene 的 prompt 照已注入的《场景模板库》「母图提示词五段成文格式」成稿：段首依次写「空间：」「地标：」「布局：」「相机活动区：」「灯源：」，**每段单独一行，用换行分开，不许把五段写成一段连排**；粒度照该节「母版合成公式」的每段必填子项（维护程度、材质质感词、正反拍组一项不许落）；米数、角度这类坐标不许缺席，剧本没写的按空间类型成套补入，直接写成画面描述，不写「AI设计：」等来源标注；AI 补的价目牌、挂牌只写形制与位置，不写具体价目字句。**「布局」或「地标」段必须逐件写入「剧情物状态档案」里未标「已立道具卡：」的动作链物件（铲子、鸡蛋、面糊盆等：物件名＋件数＋材质＋颜色＋使用前摆在哪＋初始姿态）——它们属于 02 表 ① 区出图项，不写进 prompt 模型就不会画，视频阶段 H3 只会随机现造；标了「已立道具卡：」的不写进场景出图词。** 相机活动区属档案层，同值另存「机位与轴线」栏。fields 仍按模板各栏各填一份（闸门与下游要用），但不许拿全部栏去拼 prompt。");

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
