import { expect, test } from "bun:test";
import { cleanCharacterPrompt, collectDraftIssues, createEntity, draftIssues, extractByRule, sceneTextHasPerson, type DraftEntity } from "../src/lib/studio/studio-extract";
import { buildEntityImagePrompt, CHARACTER_SHEET_NEGATIVE, SCENE_NEGATIVE } from "../src/lib/studio/studio-generate";
import { collectRoutedFiles } from "../src/lib/studio/skill-loader";
import { checkBoard, dedupeBoardDialogue, fixGuide } from "../src/lib/studio/studio-board";
import { checkPrompt } from "../src/lib/studio/prompt-check";
import { parseBoardOutput, SHOOT_SYSTEM } from "../src/lib/studio/storyboard";

const field = (label: string, value: string) => ({ label, value });

test("提取闸门：人物卡空 prompt 被报出缺出图提示词", () => {
    const draft: DraftEntity = {
        kind: "character",
        name: "摊主",
        sourceText: "",
        prompt: "",
        aliases: [],
        fields: [],
    };
    expect(draftIssues(draft).some((i) => i.includes("出图提示词"))).toBe(true);
});

test("提取闸门：场景卡缺必填栏时列出缺项", () => {
    const draft: DraftEntity = {
        kind: "scene",
        name: "巷口",
        sourceText: "",
        prompt: "空镜窄巷",
        aliases: [],
        fields: [field("空间类型", "窄巷")],
    };
    const issues = draftIssues(draft);
    expect(issues.some((i) => i.includes("陈设清单"))).toBe(true);
    expect(issues.some((i) => i.includes("光源"))).toBe(true);
    expect(issues.some((i) => i.includes("时间与起手光态"))).toBe(true);
});

test("提取闸门：道具卡没有材质/状态识别字段被报出", () => {
    const draft: DraftEntity = {
        kind: "prop",
        name: "陶罐",
        sourceText: "",
        prompt: "粗陶陶罐",
        aliases: [],
        fields: [],
    };
    expect(draftIssues(draft).some((i) => i.includes("识别字段"))).toBe(true);
});

test("提取闸门：别名缺英文/拼音写法被报出", () => {
    const draft: DraftEntity = {
        kind: "character",
        name: "收废品大爷",
        sourceText: "",
        prompt: "褪色蓝布褂，瘦小佝偻",
        aliases: ["收废品大爷", "大爷"],
        fields: [
            field("性别", "男"),
            field("显著特征", "花白短发，拄竹竿"),
            field("音色", "老年男声，音区低而薄，鼻音重"),
        ],
    };
    expect(draftIssues(draft).some((i) => i.includes("英文/拼音"))).toBe(true);
});

test("提取闸门：字段齐全的卡不报 issue", () => {
    const character: DraftEntity = {
        kind: "character",
        name: "壮汉",
        sourceText: "",
        prompt: "粗布短打，络腮胡",
        aliases: ["Zhuang Han"],
        fields: [
            field("性别", "男"),
            field("显著特征", "左眉一道旧疤\n右手食指短一截\n常年系一条褪色黑布腰带"),
            field("音色", "青年男声，音区低，厚，胸腔共鸣强，音量偏大，咬字重"),
        ],
    };
    const scene: DraftEntity = {
        kind: "scene",
        name: "巷口",
        sourceText: "",
        prompt: "空镜窄巷，灶台右侧锅沿斜靠一把铁刮板",
        aliases: ["Broken Alley"],
        fields: [
            field("空间类型", "窄巷"),
            field("陈设清单", "木柜台、折叠桌"),
            field("稳定地标", "墙面挂牌"),
            field("光源", "阴天漫射"),
            field("时间与起手光态", "傍晚弱光"),
            field("边界与出口", "南端巷口敞开、北端被院墙封住；摊车在北墙前三步"),
            field("空间关系档案", "世界坐标：巷子南北向宽 3 米，摊车在北端\n相对坐标：人从画面下方进、向上出\n进出点：入口画面下方居中\n站位点：摊车正前 1 米\n可走区间：中间 2 米可走"),
            field("剧情物状态档案", "铁刮板｜灶台右侧锅沿｜斜靠，铲头朝下柄朝右上｜S01、S03"),
        ],
    };
    const prop: DraftEntity = {
        kind: "prop",
        name: "陶罐",
        sourceText: "",
        prompt: "粗陶陶罐",
        aliases: ["Clay Pot"],
        fields: [
            field("材质", "粗陶"),
            field("尺寸参照", "约一掌高"),
            field("唯一识别点", "罐口缺一块口沿"),
            field("起手状态", "立在灶台右侧、紧挨水缸，罐身朝前，罐口朝上偏左"),
        ],
    };
    expect(collectDraftIssues([character, scene, prop])).toEqual([]);
});

test("提取闸门：07 三条红灯（人物C区空／场景④开口依据空／道具C区空）逐条报", () => {
    const who: DraftEntity = {
        kind: "character",
        name: "摊主",
        sourceText: "",
        prompt: "粗布短打",
        aliases: [],
        fields: [field("性别", "男")],
    };
    const where: DraftEntity = {
        kind: "scene",
        name: "巷口",
        sourceText: "",
        prompt: "空镜窄巷",
        aliases: [],
        fields: [
            field("空间类型", "窄巷"),
            field("陈设清单", "木柜台"),
            field("稳定地标", "墙面挂牌"),
            field("光源", "阴天漫射"),
            field("时间与起手光态", "傍晚弱光"),
        ],
    };
    const thing: DraftEntity = {
        kind: "prop",
        name: "刮板",
        sourceText: "",
        prompt: "铁刮板",
        aliases: [],
        fields: [field("材质", "铁"), field("尺寸参照", "约一掌长"), field("唯一识别点", "柄上缠布条")],
    };
    expect(draftIssues(who).some((i) => i.includes("C 区") && i.includes("一票否决"))).toBe(true);
    expect(draftIssues(where).some((i) => i.includes("开口依据") && i.includes("一票否决"))).toBe(true);
    expect(draftIssues(thing).some((i) => i.includes("C 区") && i.includes("一票否决"))).toBe(true);
});

test("提取闸门：音色写了情绪/韵律词被报出", () => {
    const draft: DraftEntity = {
        kind: "character",
        name: "摊主",
        sourceText: "",
        prompt: "粗布短打",
        aliases: [],
        fields: [
            field("性别", "男"),
            field("显著特征", "油头\n牙签\n围裙油渍"),
            field("音色", "低沉男声，带着哭腔，句中停顿很长"),
        ],
    };
    const issues = draftIssues(draft);
    expect(issues.some((i) => i.includes("音色") && i.includes("F 区"))).toBe(true);
});

test("提取闸门：人物卡缺性别被报出", () => {
    const draft: DraftEntity = {
        kind: "character",
        name: "老人",
        sourceText: "老人守着摊子",
        prompt: "深色棉袄，灰发",
        aliases: [],
        fields: [field("年龄段", "老年")],
    };
    expect(draftIssues(draft).some((i) => i.includes("性别"))).toBe(true);
});

test("提取闸门：基础身份栏写明老年男性即过性别闸", () => {
    const draft: DraftEntity = {
        kind: "character",
        name: "摊主",
        sourceText: "",
        prompt: "粗布短打",
        aliases: [],
        fields: [field("基础身份", "老年男性，市井摊主")],
    };
    expect(draftIssues(draft).some((i) => i.includes("缺「性别」"))).toBe(false);
});

test("提取闸门：人物卡缺音色（音频提示词）被报出", () => {
    const draft: DraftEntity = {
        kind: "character",
        name: "摊主",
        sourceText: "",
        prompt: "粗布短打",
        aliases: [],
        fields: [field("性别", "男"), field("显著特征", "左眉旧疤")],
    };
    expect(draftIssues(draft).some((i) => i.includes("音色") && i.includes("A13"))).toBe(true);
});

test("规则兜底：从称呼大爷解析出性别男与年龄段老年", () => {
    const script = "张大爷：煎饼好了。\n张大爷：这边来。";
    const result = extractByRule(script, null);
    const char = result.entities.find((e) => e.kind === "character" && e.name.includes("大爷"));
    expect(char).toBeDefined();
    const gender = char?.fields.find((f) => f.label === "性别");
    const age = char?.fields.find((f) => f.label === "年龄段");
    expect(gender?.value).toBe("男");
    expect(age?.value).toBe("老年");
});

test("场景编译：机位不进场景图，只留一图一机位与空镜硬声明", () => {
    // 新包口径：相机活动区／观看角度是给分镜用的档案栏，场景图是空镜母版，
    // 写进图只会把模型引去构图而不去搭空间。这里锁住「档案行被剥掉」这条。
    const entity = createEntity({
        kind: "scene",
        name: "巷口煎饼摊",
        sourceText: "",
        prompt: "",
        aliases: [],
        fields: [
            field("空间类型", "巷口摊铺"),
            field("尺度与通道", "宽 3 米、深 8 米、层高 3 米，通道宽 1.2 米"),
            field("陈设清单", "摊车横墙前居中"),
            field("稳定地标", "居中木牌"),
            field("光源", "自然软光"),
            field("时间与起手光态", "白昼"),
            field("机位与轴线", "机位在折叠小桌外侧约2米，朝摊车"),
        ],
    });
    const prompt = buildEntityImagePrompt(entity, "写实电影质感");
    expect(prompt.includes("一台相机一个机位拍完")).toBe(true);
    expect(prompt.includes("纯静态场景空镜")).toBe(true);
    expect(prompt.includes("折叠小桌外侧约2米")).toBe(false);
});

test("残留判定：仅本批人名命中人物指代，称谓/肢体/动物/动态不设代码枚举", () => {
    expect(sceneTextHasPerson("阿星站在摊车旁", new Set(["阿星"]))).toBe(true);
    expect(sceneTextHasPerson("调料罐一字排开放在台面")).toBe(false);
});

test("提取闸门：场景卡残留本批人名被报件", () => {
    const draft: DraftEntity = {
        kind: "scene",
        name: "巷口",
        sourceText: "",
        prompt: "窄巷空镜",
        aliases: [],
        fields: [
            field("空间类型", "窄巷"),
            field("陈设清单", "摊车横墙前"),
            field("前中后景", "阿星在折叠小桌桌面旁"),
            field("稳定地标", "墙面挂牌"),
            field("光源", "阴天漫射"),
            field("时间与起手光态", "白昼"),
        ],
    };
    expect(draftIssues(draft, new Set(["阿星"])).some((i) => i.includes("混入人物"))).toBe(true);
});

test("编译兜底：视角句排在字段之前", () => {
    const entity = createEntity({
        kind: "scene",
        name: "巷口煎饼摊",
        sourceText: "",
        prompt: "",
        aliases: [],
        fields: [
            field("空间类型", "巷口摊铺"),
            field("尺度与通道", "宽 3 米、深 8 米、层高 3 米，通道宽 1.2 米"),
            field("陈设清单", "摊车横墙前居中"),
            field("前中后景", "调料罐在台前右侧"),
            field("稳定地标", "居中木牌"),
            field("光影锚点句", "照亮摊车台面"),
            field("光源", "自然软光"),
            field("时间与起手光态", "白昼"),
        ],
    });
    const prompt = buildEntityImagePrompt(entity, "写实电影质感");
    expect(prompt.indexOf("正面最大角度平视")).toBeLessThan(prompt.indexOf("空间类型"));
});

test("编译定稿：场景卡锁定后直接用定稿整段，不再拼字段", () => {
    const entity = {
        ...createEntity({
            kind: "scene",
            name: "巷口",
            sourceText: "",
            prompt: "定稿整段提示词",
            aliases: [],
            fields: [field("空间类型", "不该出现的字段")],
        }),
        promptLocked: true,
    };
    const prompt = buildEntityImagePrompt(entity, "写实电影质感");
    expect(prompt).toBe("定稿整段提示词");
    expect(prompt.includes("不该出现的字段")).toBe(false);
});

test("编译定稿：道具卡锁定后直接用定稿整段", () => {
    const entity = {
        ...createEntity({
            kind: "prop",
            name: "陶罐",
            sourceText: "",
            prompt: "定稿陶罐描述",
            aliases: [],
            fields: [],
        }),
        promptLocked: true,
    };
    expect(buildEntityImagePrompt(entity, "写实电影质感")).toBe("定稿陶罐描述");
});

test("提取闸门：道具缺尺寸参照被报件", () => {
    const draft: DraftEntity = {
        kind: "prop",
        name: "银针",
        sourceText: "",
        prompt: "一根银针",
        aliases: [],
        fields: [field("材质", "银")],
    };
    expect(draftIssues(draft).some((i) => i.includes("尺寸参照"))).toBe(true);
});

test("提取闸门：场景缺稳定地标被报件", () => {
    const draft: DraftEntity = {
        kind: "scene",
        name: "巷口",
        sourceText: "",
        prompt: "空镜窄巷",
        aliases: [],
        fields: [
            field("空间类型", "窄巷"),
            field("陈设清单", "摊车"),
            field("光源", "阴天漫射"),
            field("时间与起手光态", "白昼"),
        ],
    };
    expect(draftIssues(draft).some((i) => i.includes("稳定地标"))).toBe(true);
});

test("提取闸门：人物外观填性格形容词被报件", () => {
    const draft: DraftEntity = {
        kind: "character",
        name: "摊主",
        sourceText: "",
        prompt: "神情严厉，粗布短打",
        aliases: [],
        fields: [field("基础身份", "老年男性，性格倔强")],
    };
    expect(draftIssues(draft).some((i) => i.includes("形容词"))).toBe(true);
});

test("人物清洗：心理动机与关系槽剥离，外观槽保留", () => {
    const cleaned = cleanCharacterPrompt("粗布短打，灰发，想要为儿子复仇，是主角的父亲，络腮胡");
    expect(cleaned.includes("想要")).toBe(false);
    expect(cleaned.includes("复仇")).toBe(false);
    expect(cleaned.includes("父亲")).toBe(false);
    expect(cleaned.includes("粗布短打")).toBe(true);
    expect(cleaned.includes("络腮胡")).toBe(true);
});

test("场景编译：陈设秩序栏进图面，负向词含扬尘与发光粒子", () => {
    const entity = createEntity({
        kind: "scene",
        name: "巷口煎饼摊",
        sourceText: "",
        prompt: "",
        aliases: [],
        fields: [
            field("空间类型", "巷口摊铺"),
            field("尺度与通道", "宽 3 米、深 8 米、层高 3 米，通道宽 1.2 米"),
            field("陈设清单", "摊车横墙前居中"),
            field("陈设秩序", "调料罐一字排开、间距相等"),
            field("稳定地标", "居中木牌"),
            field("光源", "自然软光"),
            field("时间与起手光态", "白昼"),
        ],
    });
    const prompt = buildEntityImagePrompt(entity, "写实电影质感");
    expect(prompt.includes("陈设秩序")).toBe(true);
    expect(prompt.includes("一字排开")).toBe(true);
    expect(SCENE_NEGATIVE.includes("扬尘")).toBe(true);
    expect(SCENE_NEGATIVE.includes("发光粒子")).toBe(true);
});

test("场景编译：空镜硬声明前置到 prompt 与陈设字段之前", () => {
    const entity = createEntity({
        kind: "scene",
        name: "巷口煎饼摊",
        sourceText: "",
        prompt: "摊车横墙前居中，台面铁板与一排调料罐",
        aliases: [],
        fields: [
            field("空间类型", "巷口摊铺"),
            field("尺度与通道", "宽 3 米、深 8 米、层高 3 米，通道宽 1.2 米"),
            field("陈设清单", "摊车横墙前居中"),
            field("稳定地标", "居中木牌"),
            field("光源", "自然软光"),
            field("时间与起手光态", "白昼"),
        ],
    });
    const prompt = buildEntityImagePrompt(entity, "写实电影质感");
    expect(prompt.indexOf("纯静态场景空镜")).toBeLessThan(prompt.indexOf("摊车横墙前居中"));
});

test("场景负向词覆盖摊主/店员/顾客/手臂等角色与肢体", () => {
    for (const word of ["摊主", "店员", "商贩", "顾客", "操作者", "手臂", "手", "半身人"]) {
        expect(SCENE_NEGATIVE.includes(word)).toBe(true);
    }
});

test("coverage：must 前缀引用的文件与 files 一样计入 routed", () => {
    const routes = {
        "shots.plan": { packs: [], files: ["a.md"], keywords: "", must: ["b.md::J-11"] },
        "writer.diagnose": { packs: [], files: ["c.md"], keywords: "" },
    };
    const routed = collectRoutedFiles(routes as never);
    expect(routed.has("a.md")).toBe(true);
    expect(routed.has("b.md")).toBe(true);
    expect(routed.has("c.md")).toBe(true);
    expect(routed.has("d.md")).toBe(false);
});

// ---- 分镜表机械判据：发力四件齐 ----

const boardOf = (chain: string) =>
    [
        "空间基准：门在东墙；进门右手是折叠小桌、离门两步；摊车靠北墙、离门三步",
        "",
        "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
        "|---|---|---|---|---|---|---|---|",
        `| 1 | 0.0–3.2s | 全景 机位在门内侧朝摊车 | 固定 | 摊车前空无一人 | ${chain} | — | S1 |`,
        "| 2 | 3.2–6.4s | 近景 机位在摊车正前朝摊主 | 固定 | 摊主抬眼 | 摊主抬眼，嘴角动了一下 | — | S1 |",
        "| 3 | 6.4–9.6s | 强调角度 机位在台面上方朝案板 | 固定 | 案板油亮 | 摊主把刮板搁回台沿 | — | S1 |",
    ].join("\n");

test("分镜判据：台词扳机／视线扳机是标签，不算扳重物", () => {
    const issues = checkBoard(boardOf("摊主抬眼看向客人（视线扳机），站定摊车前"));
    expect(issues.filter((item) => /发力动作|位移与结束/.test(item))).toEqual([]);
});

test("分镜判据：支撑写「台后直立」算交代了重心", () => {
    const issues = checkBoard(boardOf("摊主双手掀锅盖（触点：锅盖耳；发力：向上掀；支撑：台后直立），锅盖离锅沿"));
    expect(issues.filter((item) => /支撑与重心/.test(item))).toEqual([]);
});

test("分镜判据：静态对抗（抵住／顶住）不逼模型编位移", () => {
    const issues = checkBoard(boardOf("摊主肩顶门板（触点：门板；发力：向前顶；支撑：前腿弓步、后脚蹬地）抵住不让门开"));
    expect(issues.filter((item) => /位移与结束/.test(item))).toEqual([]);
});

test("分镜判据：真发力缺支撑与位移照样打回", () => {
    const issues = checkBoard(boardOf("摊主双手掀锅（触点：锅沿；发力：向上掀），锅翻落灶台"));
    expect(issues.some((item) => /支撑与重心/.test(item))).toBe(true);
});

test("分镜判据：同一句台词抄进两镜会被打回，机械去重只留第一镜", () => {
    const board = [
        "空间基准：门在东墙；进门右手是折叠小桌、离门两步；摊车靠北墙、离门三步",
        "",
        "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
        "|---|---|---|---|---|---|---|---|",
        "| 1 | 0.0–3.2s | 全景 机位在门内侧朝摊车 | 固定 | 摊车前空无一人 | 摊主抬眼，对客人说话 | S1：这饼面是昨天的。 | S1 |",
        "| 2 | 3.2–6.4s | 近景 机位在摊车正前朝摊主 | 固定 | 摊主抬眼 | 摊主收手，看着客人 | S1：这饼面是昨天的。 | S1 |",
        "| 3 | 6.4–9.6s | 强调角度 机位在台面上方朝案板 | 固定 | 案板油亮 | 摊主把刮板搁回台沿 | — | S1 |",
    ].join("\n");
    const issues = checkBoard(board);
    expect(issues.some((item) => item.includes("第 2 镜的台词与第 1 镜重复"))).toBe(true);
    expect(fixGuide(issues.find((item) => item.includes("台词与第")) || "").includes("—")).toBe(true);
    const deduped = dedupeBoardDialogue(board);
    expect(deduped.changed).toBe(true);
    expect(deduped.board).toContain("| 摊主抬眼，对客人说话 | S1：这饼面是昨天的。 | S1 |");
    expect(deduped.board).toContain("| 摊主收手，看着客人 | — | S1 |");
    // 时间、动作链、主体列一个字不动
    expect(deduped.board).toContain("| 2 | 3.2–6.4s | 近景 机位在摊车正前朝摊主 | 固定 | 摊主抬眼 |");
    expect(checkBoard(deduped.board).some((item) => item.includes("台词与第"))).toBe(false);
});

test("分镜判据：不同台词、不同说话人的短句不误报重复", () => {
    const board = [
        "空间基准：门在东墙；进门右手是折叠小桌、离门两步；摊车靠北墙、离门三步",
        "",
        "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
        "|---|---|---|---|---|---|---|---|",
        "| 1 | 0.0–3.2s | 全景 机位在门内侧朝摊车 | 固定 | 摊车前空无一人 | 摊主抬眼，对客人说话 | S1：这饼面是昨天的。 | S1 |",
        "| 2 | 3.2–6.4s | 近景 机位在摊车正前朝摊主 | 固定 | 摊主抬眼 | 摊主收手，看着客人 | S2：那我不买了。 | S2 |",
        "| 3 | 6.4–9.6s | 强调角度 机位在台面上方朝案板 | 固定 | 案板油亮 | 摊主把刮板搁回台沿 | S1：嗯。 | S1 |",
    ].join("\n");
    expect(checkBoard(board).some((item) => item.includes("台词与第"))).toBe(false);
});

test("排镜提示词：台词规则写明同一句只写进实际开口的那一镜", () => {
    expect(SHOOT_SYSTEM.includes("同一句台词只写进它实际开口的那一镜")).toBe(true);
});

test("分镜解析：没有 BOARD 分隔符时，表上方的空间基准行不丢", () => {
    const raw = [
        "空间基准：门在东墙；进门右手是折叠小桌、离门两步",
        "",
        "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
        "|---|---|---|---|---|---|---|---|",
        "| 1 | 0.0–9.6s | 全景 机位在门内侧朝摊车 | 固定 | 摊车前空无一人 | 摊主抬眼看向客人 | — | S1 |",
    ].join("\n");
    const parsed = parseBoardOutput(raw);
    expect(parsed.startsWith("空间基准：")).toBe(true);
});

test("纠错改法：每条判据都翻成判据认的必含字词", () => {
    const g1 = fixGuide("第 1 镜发力动作没写支撑与重心（站在哪、重心压哪条腿、后脚怎么蹬、做完怎么稳住）");
    expect(g1.includes("站定") && g1.includes("重心")).toBe(true);
    const g2 = fixGuide("第 2 镜的机位用了「画面左/右」——画面方位随机位翻转，改用进门左/右手或靠哪面墙");
    expect(g2.includes("进门左手")).toBe(true);
});

// ---- 纠错改动清单：只动点到的格 ----
import { applyBoardPatches } from "../src/lib/studio/studio-board";

const baseBoard = [
    "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
    "|---|---|---|---|---|---|---|---|",
    "| 1 | 0.0–3.2s | 全景 摊前正面平视 | 固定 | 摊车前空无一人 | 摊主抬眼（视线扳机） | — | S1 |",
    "| 2 | 3.2–9.6s | 近景 台后平视 | 缓推 | 摊主抬手下压 | 摊主拿刮板 | 想当年 | S1 |",
].join("\n");

test("改动清单：只换点到的格，别的格与顺序原样", () => {
    const raw = '===PATCH===\n[{"row":"1","col":"动作链","value":"摊主抬眼（视线扳机），站定摊车后"}]\n===END===';
    const res = applyBoardPatches(baseBoard, raw);
    expect(res.parsed).toBe(true);
    expect(res.changed).toBe(true);
    expect(res.board).toContain("| 摊主抬眼（视线扳机），站定摊车后 |");
    expect(res.board).toContain("| 2 | 3.2–9.6s | 近景 台后平视 | 缓推 | 摊主抬手下压 | 摊主拿刮板 | 想当年 | S1 |");
});

test("改动清单：空间基准写空就插在表头上方，写值就替换旧行", () => {
    const raw = '===PATCH===\n[{"row":"","col":"空间基准","value":"门在东墙；进门右手是折叠小桌、离门两步"}]\n===END===';
    const added = applyBoardPatches(baseBoard, raw);
    expect(added.board.startsWith("空间基准：门在东墙")).toBe(true);
    const replaced = applyBoardPatches(added.board, '===PATCH===\n[{"row":"","col":"空间基准","value":"空间基准：门在西墙；进门左手是摊车、离门一步"}]\n===END===');
    expect(replaced.board.startsWith("空间基准：门在西墙")).toBe(true);
    expect(replaced.board.match(/空间基准/g)?.length).toBe(1);
});

test("改动清单：交回和现文一样算原样退回，不算改过", () => {
    const raw = '===PATCH===\n[{"row":"1","col":"动作链","value":"摊主抬眼（视线扳机）"}]\n===END===';
    const res = applyBoardPatches(baseBoard, raw);
    expect(res.parsed).toBe(true);
    expect(res.changed).toBe(false);
});

// ---- 出词闸门：双人在场不误报 / 六段顺序 / 收束定格 ----

const promptWith = (detailed: string) =>
    [
        "subject_definitions:",
        "<Subject 1> is the LOCATION in <Picture 1>.",
        "<Subject 2> is the MAN in <Picture 2>.",
        "<Subject 3> is the WOMAN in <Picture 3>.",
        "",
        "summary:",
        "Reference generation. Two people face off.",
        "",
        "retention_analysis:",
        "<Subject 1> (appears in [Shot 1]): fully_preserved.",
        "",
        "detailed_description:",
        detailed,
        "",
        "overall_soundscape:",
        "Street ambience.",
        "",
        "non_diegetic_music:",
        "N/A",
    ].join("\n");

test("出词闸门：双人在场的镜头不误报（一个 shot 一个主动作主体 ≠ 画面只能有一个人）", () => {
    const issues = checkPrompt(
        promptWith("[Shot 1] At 00:00.000 <Subject 2> speaks to <Subject 3>. <Subject 3> listens. Closing freeze: both stand still."),
    );
    expect(issues.some((i) => i.includes("主体"))).toBe(false);
});

test("出词闸门：同一句 <d> 台词跨镜重复会被打回，不同台词不误报", () => {
    const dup = promptWith(
        [
            "[Shot 1] At 00:00.000 <Subject 2> (S1) says in a low voice, <d>[Chinese]这饼面是昨天的。</d> He glares at <Subject 3>.",
            "",
            "[Shot 2] At 00:03.200 the shot cuts to a close-up of <Subject 2>. <Subject 2> (S1) says in a low voice, <d>[Chinese]这饼面是昨天的。</d> Closing freeze: he stands at the stall.",
        ].join("\n"),
    );
    const issues = checkPrompt(dup);
    expect(issues.some((item) => item.includes("重复了同一句台词"))).toBe(true);
    expect(issues.some((item) => item.includes("第 2 镜与第 1 镜"))).toBe(true);
    const clean = promptWith(
        [
            "[Shot 1] At 00:00.000 <Subject 2> (S1) says in a low voice, <d>[Chinese]这饼面是昨天的。</d> He glares at <Subject 3>.",
            "",
            "[Shot 2] At 00:03.200 the shot cuts to a close-up of <Subject 3>. <Subject 3> (S2) says, <d>[Chinese]那我不买了。</d> Closing freeze: he stands at the stall.",
        ].join("\n"),
    );
    expect(checkPrompt(clean).some((item) => item.includes("重复了同一句台词"))).toBe(false);
});

// ---- 只补收束：正文只缺 Closing freeze 时插一行，别的句子不动 ----
test("只补收束：插在 detailed_description 末尾、overall_soundscape 之前", async () => {
    const { withClosing } = await import("../src/lib/studio/prompt-check");
    const before = promptWith("[Shot 1] At 00:00.000 <Subject 2> stands by the door. He looks at the stall.");
    const after = withClosing(before, "Closing freeze: he stands at the door, eyes on the stall, both hands empty, shoulders squared, jaw set, empty street behind him.");
    expect(after).toContain("Closing freeze: he stands at the door");
    expect(after.indexOf("Closing freeze")).toBeLessThan(after.indexOf("overall_soundscape"));
    expect(after.indexOf("stands by the door")).toBeGreaterThan(-1);
    expect(checkPrompt(after).some((i) => i.includes("缺失收束"))).toBe(false);
    // 已有收束就不动
    expect(withClosing(after, "Closing freeze: another line.")).toBe(after);
});

// ---- 只补收束：正文只缺 Closing freeze 时插一行，别的句子不动 ----
test("只补收束：插在 detailed_description 末尾、overall_soundscape 之前", async () => {
    const { withClosing } = await import("../src/lib/studio/prompt-check");
    const before = promptWith("[Shot 1] At 00:00.000 <Subject 2> stands by the door. He looks at the stall.");
    const after = withClosing(before, "Closing freeze: he stands at the door, eyes on the stall, both hands empty, shoulders squared, jaw set, empty street behind him.");
    expect(after).toContain("Closing freeze: he stands at the door");
    expect(after.indexOf("Closing freeze")).toBeLessThan(after.indexOf("overall_soundscape"));
    expect(after.indexOf("stands by the door")).toBeGreaterThan(-1);
    expect(checkPrompt(after).some((i) => i.includes("缺失收束"))).toBe(false);
    // 已有收束就不动
    expect(withClosing(after, "Closing freeze: another line.")).toBe(after);
});

// ---- 资产反推：已有分镜／提示词时按分镜表与提示词反推，不必回剧本页 ----
test("按分镜提示词反推：摘要保留分镜表全量，提示词只留主体定义与台词，且不会为空", async () => {
    const { shotsDigest } = await import("../src/lib/studio/studio-extract");
    const digest = shotsDigest([
        {
            no: "S01",
            title: "巷口对峙",
            turn: "阿星压住火气",
            board: "段 S01 ｜ 段界：换场硬切 ｜ 段内：段内硬切 ｜ 本段时长：9.6s\n| 1 | 0.0–9.6s | 中景 | 固定 | 巷口 | 阿星攥紧拳头 | — | S1 |",
            text: "subject_definitions:/n<Subject 1> is the LOCATION in <Picture 1>.\n<Subject 2> is the MAN in <Picture 2>.\n\nsummary:/nTwo men face off.\n\ndetailed_description:/n[Shot 1] At 00:00.000 <Subject 2> (S1) <d>[Chinese] 你别过来。</d> Closing freeze: he stands still.",
        },
    ]);
    expect(digest).toContain("阿星攥紧拳头");
    expect(digest).toContain("<Subject 2> is the MAN");
    expect(digest).toContain("你别过来。");
    expect(digest).not.toContain("Closing freeze");
    expect(shotsDigest([])).toBe("");
});

// ---- 资产反推：已有分镜／提示词时按分镜表与提示词反推，不必回剧本页 ----
test("按分镜提示词反推：摘要保留分镜表全量，提示词只留主体定义与台词，且不会为空", async () => {
    const { shotsDigest } = await import("../src/lib/studio/studio-extract");
    const digest = shotsDigest([
        {
            no: "S01",
            title: "巷口对峙",
            turn: "阿星压住火气",
            board: "段 S01 ｜ 段界：换场硬切 ｜ 段内：段内硬切 ｜ 本段时长：9.6s\n| 1 | 0.0–9.6s | 中景 | 固定 | 巷口 | 阿星攥紧拳头 | — | S1 |",
            text: "subject_definitions:/n<Subject 1> is the LOCATION in <Picture 1>.\n<Subject 2> is the MAN in <Picture 2>.\n\nsummary:/nTwo men face off.\n\ndetailed_description:/n[Shot 1] At 00:00.000 <Subject 2> (S1) <d>[Chinese] 你别过来。</d> Closing freeze: he stands still.",
        },
    ]);
    expect(digest).toContain("阿星攥紧拳头");
    expect(digest).toContain("<Subject 2> is the MAN");
    expect(digest).toContain("你别过来。");
    expect(digest).not.toContain("Closing freeze");
    expect(shotsDigest([])).toBe("");
});

// ---- 反推摘要：动作链接触的物件不能丢（02 表①区 / 03 表 C 区接触） ----
test("按分镜提示词反推：摘要保留每镜动作链与提示词里的接触句", async () => {
    const { shotsDigest } = await import("../src/lib/studio/studio-extract");
    const digest = shotsDigest([
        {
            no: "S03",
            title: "锅沿搁铲",
            board: [
                "段 S03 ｜ 段界：换场硬切 ｜ 段内：段内硬切 ｜ 本段时长：9.6s",
                "空间基准：灶台在东墙；铁桶在灶台右侧",
                "",
                "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
                "|---|---|---|---|---|---|---|---|",
                "| 1 | 0.0–4.8s | 中景 机位在灶台正前 | 固定 | 摊主站在灶台前 | 摊主右手从铁桶里抽出铁锅铲，把刮板搁回台沿 | — | S1 |",
                "| 2 | 4.8–9.6s | 近景·特写 机位在锅沿上方 | 固定 | 锅沿 | 锅铲停在半空，面浆顺着铲角往下淌 | — | S1 |",
            ].join("\n"),
            text: [
                "subject_definitions:",
                "<Subject 1> is the LOCATION in <Picture 1>.",
                "<Subject 2> is the MAN in <Picture 2>.",
                "",
                "summary:",
                "The vendor stops with the spatula in mid-air.",
                "",
                "detailed_description:",
                "[Shot 1] At 00:00.000 <Subject 2> pulls the iron spatula out of the bucket with his right hand and lays the scraper back on the counter edge. Closing freeze: his hand stays on the handle.",
                "",
                "overall_soundscape:",
                "Sizzling.",
                "",
                "non_diegetic_music:",
                "N/A",
            ].join("\n"),
        },
    ]);
    expect(digest).toContain("【动作链（人物接触与使用物，一件不许丢）】");
    expect(digest).toContain("镜 1：摊主右手从铁桶里抽出铁锅铲");
    expect(digest).toContain("铁锅铲");
    expect(digest).toContain("pulls the iron spatula out of the bucket");
    expect(digest).toContain("<Subject 2> is the MAN");
});

test("提取闸门：场景卡缺①区被使用物件（剧情物状态档案）被报出", () => {
    const scene: DraftEntity = {
        kind: "scene",
        name: "灶台边",
        sourceText: "",
        prompt: "空镜灶台",
        aliases: [],
        fields: [
            field("空间类型", "灶台"),
            field("陈设清单", "铁桶、白瓷碗"),
            field("稳定地标", "灶台东墙"),
            field("光源", "顶灯"),
            field("时间与起手光态", "傍晚暖光"),
            field("边界与出口", "东墙灶台，西侧开口"),
            field("空间关系档案", "世界坐标：灶台在东墙"),
        ],
    };
    expect(draftIssues(scene).some((i) => i.includes("① 区") && i.includes("剧情物状态档案"))).toBe(true);
});

// ---- 反推摘要：动作链接触的物件不能丢（02 表①区 / 03 表 C 区接触） ----
test("按分镜提示词反推：摘要保留每镜动作链与提示词里的接触句", async () => {
    const { shotsDigest } = await import("../src/lib/studio/studio-extract");
    const digest = shotsDigest([
        {
            no: "S03",
            title: "锅沿搁铲",
            board: [
                "段 S03 ｜ 段界：换场硬切 ｜ 段内：段内硬切 ｜ 本段时长：9.6s",
                "空间基准：灶台在东墙；铁桶在灶台右侧",
                "",
                "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
                "|---|---|---|---|---|---|---|---|",
                "| 1 | 0.0–4.8s | 中景 机位在灶台正前 | 固定 | 摊主站在灶台前 | 摊主右手从铁桶里抽出铁锅铲，把刮板搁回台沿 | — | S1 |",
                "| 2 | 4.8–9.6s | 近景·特写 机位在锅沿上方 | 固定 | 锅沿 | 锅铲停在半空，面浆顺着铲角往下淌 | — | S1 |",
            ].join("\n"),
            text: [
                "subject_definitions:",
                "<Subject 1> is the LOCATION in <Picture 1>.",
                "<Subject 2> is the MAN in <Picture 2>.",
                "",
                "summary:",
                "The vendor stops with the spatula in mid-air.",
                "",
                "detailed_description:",
                "[Shot 1] At 00:00.000 <Subject 2> pulls the iron spatula out of the bucket with his right hand and lays the scraper back on the counter edge. Closing freeze: his hand stays on the handle.",
                "",
                "overall_soundscape:",
                "Sizzling.",
                "",
                "non_diegetic_music:",
                "N/A",
            ].join("\n"),
        },
    ]);
    expect(digest).toContain("【动作链（人物接触与使用物，一件不许丢）】");
    expect(digest).toContain("镜 1：摊主右手从铁桶里抽出铁锅铲");
    expect(digest).toContain("铁锅铲");
    expect(digest).toContain("pulls the iron spatula out of the bucket");
    expect(digest).toContain("<Subject 2> is the MAN");
});

test("提取闸门：场景卡缺①区被使用物件（剧情物状态档案）被报出", () => {
    const scene: DraftEntity = {
        kind: "scene",
        name: "灶台边",
        sourceText: "",
        prompt: "空镜灶台",
        aliases: [],
        fields: [
            field("空间类型", "灶台"),
            field("陈设清单", "铁桶、白瓷碗"),
            field("稳定地标", "灶台东墙"),
            field("光源", "顶灯"),
            field("时间与起手光态", "傍晚暖光"),
            field("边界与出口", "东墙灶台，西侧开口"),
            field("空间关系档案", "世界坐标：灶台在东墙"),
        ],
    };
    expect(draftIssues(scene).some((i) => i.includes("① 区") && i.includes("剧情物状态档案"))).toBe(true);
});

// ---- 快进病根：出词私自加 [Shot 4] At 00:09.600 / 末镜只剩半秒 / 主体漏号 / 场景卡丢失 ----

test("出词闸门：一段排了 4 个 Shot 且末镜 00:09.600 只留半秒，两条都报", () => {
    const text = promptWith(
        [
            "[Shot 1] Wide shot, the stall is empty.",
            "[Shot 2] At 00:03.200, close-up of the vendor's hands.",
            "[Shot 3] At 00:06.400, high-angle shot over the griddle.",
            "[Shot 4] At 00:09.600, wide shot, the vendor stands still. Closing freeze: he stands still.",
        ].join("\n"),
    );
    const issues = checkPrompt(text);
    expect(issues.some((i) => i.includes("4 个 [Shot]") && i.includes("最多 3 镜"))).toBe(true);
    expect(issues.some((i) => i.includes("最后一镜从 00:09.600") && i.includes("≥1.5 秒"))).toBe(true);
});

test("出词闸门：3 镜 0–3.2 / 3.2–6.4 / 6.4–9.6 不报镜数与时长", () => {
    const text = promptWith(
        [
            "[Shot 1] Wide shot, the stall is empty.",
            "[Shot 2] At 00:03.200, close-up of the vendor's hands.",
            "[Shot 3] At 00:06.400, high-angle shot over the griddle. Closing freeze: he stands still.",
        ].join("\n"),
    );
    const issues = checkPrompt(text);
    expect(issues.some((i) => i.includes("[Shot]"))).toBe(false);
    expect(issues.some((i) => i.includes("最后一镜从"))).toBe(false);
});

test("出词对号：只有 LOCATION 一个主体、设定卡有两张时被报", async () => {
    const { subjectBindingIssues } = await import("../src/lib/studio/storyboard");
    const cards = [
        { id: "s1", kind: "scene", name: "巷口", sourceText: "", prompt: "", fields: [], images: [], status: "idle", createdAt: "", updatedAt: "" },
        { id: "c1", kind: "character", name: "阿星", aliases: ["A Xing"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", createdAt: "", updatedAt: "" },
    ] as never;
    const onlyLocation = "subject_definitions:/n<Subject 1> is the LOCATION in <Picture 1>.\n\nsummary:/nA man works.\n";
    const issues = subjectBindingIssues(onlyLocation, cards);
    expect(issues.some((i) => i.includes("只定义了 1 个主体") && i.includes("阿星"))).toBe(true);
    const both = "subject_definitions:/n<Subject 1> is the LOCATION in <Picture 1>.\n<Subject 2> is A Xing in <Picture 2>.\n\nsummary:/nA man works.\n";
    expect(subjectBindingIssues(both, cards)).toEqual([]);
});

test("场景卡兜底：段上 entityIds 只剩人物（场景 id 失效）时，仍把场景卡找回来排第一", async () => {
    const { orderedShotEntities, pickEntities } = await import("../src/lib/studio/studio-roster");
    const scene = { id: "scene-new", kind: "scene", name: "巷口煎饼摊", aliases: ["Alley Stall"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "scene-img", createdAt: "", updatedAt: "" };
    const man = { id: "man-1", kind: "character", name: "阿星", aliases: ["A Xing"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "man-img", createdAt: "", updatedAt: "" };
    const shot = {
        id: "shot-1", no: "S01", sceneId: "script-scene-id", sceneIndex: 1, duration: 10.125,
        text: "subject_definitions:/n<Subject 1> is the LOCATION in <Picture 1>: alley stall.\n\nsummary:/nA Xing works at the stall.\n",
        entityIds: ["man-1"], entityNames: ["阿星"], board: "段 S01 ｜ 段界：换场硬切 ｜ 段内：段内一镜到底 ｜ 本段时长：9.6s\n空间基准：巷口煎饼摊在正中", status: "written",
    } as never;
    const ordered = orderedShotEntities(shot, [man, scene] as never);
    expect(ordered.map((e) => e.kind)).toEqual(["scene", "character"]);
    const picked = pickEntities(shot, [man, scene] as never);
    expect(picked[0].kind).toBe("scene");
});

test("资产图对号：正文 Subject 号序和 entityIds 不一致时，按正文号序排图，不按旧 entityIds", async () => {
    const { orderedShotEntities } = await import("../src/lib/studio/studio-roster");
    const scene = { id: "sc", kind: "scene", name: "巷口", aliases: ["Alley"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "s-img", createdAt: "", updatedAt: "" };
    const alice = { id: "a", kind: "character", name: "阿丽", aliases: ["Alice"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "a-img", createdAt: "", updatedAt: "" };
    const bob = { id: "b", kind: "character", name: "阿博", aliases: ["Bob"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "b-img", createdAt: "", updatedAt: "" };
    const shot = {
        id: "s", no: "S01", duration: 10.125,
        text: "subject_definitions:/n<Subject 1> is the LOCATION in <Picture 1>: alley.\n<Subject 2> is Alice in <Picture 2>.\n<Subject 3> is Bob in <Picture 3>.\n\nsummary:/nTwo people talk.\n",
        entityIds: ["sc", "b", "a"], entityNames: ["阿丽", "阿博"], board: "",
    } as never;
    const ordered = orderedShotEntities(shot, [scene, alice, bob] as never);
    expect(ordered.map((e) => e.id)).toEqual(["sc", "a", "b"]);
});

test("出词对号：Subject 2 行里写成另一张卡的名字时报错，不静默贴错图", async () => {
    const { subjectBindingIssues } = await import("../src/lib/studio/storyboard");
    const cards = [
        { id: "sc", kind: "scene", name: "巷口", aliases: ["Alley"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", createdAt: "", updatedAt: "" },
        { id: "a", kind: "character", name: "阿丽", aliases: ["Alice"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", createdAt: "", updatedAt: "" },
        { id: "b", kind: "character", name: "阿博", aliases: ["Bob"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", createdAt: "", updatedAt: "" },
    ] as never;
    const wrong = "subject_definitions:/n<Subject 1> is the LOCATION in <Picture 1>: alley.\n<Subject 2> is Bob in <Picture 2>.\n<Subject 3> is Alice in <Picture 3>.\n\nsummary:/nTwo people talk.\n";
    const issues = subjectBindingIssues(wrong, cards);
    expect(issues.some((i) => i.includes("<Subject 2>") && i.includes("阿丽") && i.includes("阿博"))).toBe(true);
});

test("身份对号：人物对不上设定卡时报问题，不再拿库内第一张人物卡静默顶位", async () => {
    const { shotEntityMatchIssues, promptSubjectCards } = await import("../src/lib/studio/studio-roster");
    const scene = { id: "sc", kind: "scene", name: "巷口", aliases: ["Alley"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "sc-img", createdAt: "", updatedAt: "" };
    const tough = { id: "t", kind: "character", name: "壮汉", aliases: ["Tough Guy"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "t-img", createdAt: "", updatedAt: "" };
    const daye = { id: "d", kind: "character", name: "收废品大爷", aliases: ["Laoye"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "d-img", createdAt: "", updatedAt: "" };
    const shot = {
        id: "s", no: "S03", duration: 10.125,
        text: "subject_definitions:/n<Subject 1> is the LOCATION in <Picture 1>: alley.\n<Subject 2> is A Xing in <Picture 2>.\n<Subject 3> is the scrap-collecting old man Laoye in <Picture 3>.\n\nsummary:/nThe old man approaches the stall.\n",
        entityIds: ["sc", "t", "d"], entityNames: [], board: "",
    } as never;
    const issues = shotEntityMatchIssues(shot, [scene, tough, daye] as never);
    expect(issues.some((i) => i.includes("<Subject 2>") && i.includes("壮汉"))).toBe(true);
    // 对不上的第 2 号不占图序：场景、大爷命中进列，壮汉不被顶位抓上
    const cards = promptSubjectCards(shot.text, [scene, tough, daye] as never);
    expect(cards.map((e) => e.id)).toEqual(["sc", "d"]);
});

test("残留旧绑卡：正文已占人物号时，旧 entityIds 里对不上号的人物卡不再挂回本段", async () => {
    const { orderedShotEntities } = await import("../src/lib/studio/studio-roster");
    const scene = { id: "sc", kind: "scene", name: "巷口", aliases: ["Alley"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "sc-img", createdAt: "", updatedAt: "" };
    const axing = { id: "a", kind: "character", name: "阿星", aliases: ["A Xing"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "a-img", createdAt: "", updatedAt: "" };
    const tough = { id: "t", kind: "character", name: "壮汉", aliases: ["Tough Guy"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "t-img", createdAt: "", updatedAt: "" };
    const daye = { id: "d", kind: "character", name: "收废品大爷", aliases: ["Laoye"], sourceText: "", prompt: "", fields: [], images: [], status: "idle", coverImage: "d-img", createdAt: "", updatedAt: "" };
    const shot = {
        id: "s", no: "S03", duration: 10.125,
        text: "subject_definitions:/n<Subject 1> is the LOCATION in <Picture 1>: alley.\n<Subject 2> is A Xing in <Picture 2>.\n<Subject 3> is the old man Laoye in <Picture 3>.\n\nsummary:/nThe old man approaches the stall.\n",
        entityIds: ["sc", "t", "a"], entityNames: ["壮汉", "阿星"], board: "",
    } as never;
    const ordered = orderedShotEntities(shot, [scene, axing, tough, daye] as never);
    expect(ordered.map((e) => e.id)).toEqual(["sc", "a", "d"]);
});

// ---- 时间轴口径统一：续接上一段从 0.917 起（内扣上段 24 帧），硬切段从 0 起 ----

test("时间轴口径：续接段分镜表从 0.917 起，写 0.0 被报且机械返修顺延", async () => {
    const { checkBoard, snapBoardTimes } = await import("../src/lib/studio/studio-board");
    const board = [
        "空间基准：门在东墙；进门右手是折叠小桌、离门两步；摊车靠北墙、离门三步",
        "段界：续接上一段",
        "段内：段内硬切",
        "",
        "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
        "|---|---|---|---|---|---|---|---|",
        "| 1 | 0.0–3.2s | 全景 机位在门内侧朝摊车 | 固定 | 摊车前空无一人 | 摊主抬眼，嘴角动了一下 | — | S1 |",
        "| 2 | 3.2–6.4s | 近景 机位在摊车正前朝摊主 | 固定 | 摊主抬眼 | 摊主抬眼，嘴角动了一下 | — | S1 |",
        "| 3 | 6.4–9.6s | 强调角度 机位在台面上方朝案板 | 固定 | 案板油亮 | 摊主把刮板搁回台沿 | — | S1 |",
    ].join("\n");
    expect(checkBoard(board).some((i) => i.includes("续接段第一镜要从 0.917 起"))).toBe(true);
    const fixed = snapBoardTimes(board);
    expect(fixed.board).toContain("| 1 | 0.917–3.2s |");
    expect(fixed.board).toContain("| 2 | 3.2–6.4s |");
    expect(checkBoard(fixed.board).some((i) => i.includes("续接段第一镜要从 0.917 起"))).toBe(false);
});

test("时间轴口径：出词闸门按内扣起点算续接段首镜时长，两镜段不再误报缺时间块", () => {
    const opening =
        "The segment opens on the carried-over closing frame of the previous segment: he stands at the stall, facing the counter, hands on the griddle, torso upright, face calm, alley empty, low sun, wide shot.";
    const cont = (detailed: string) => promptWith(detailed).replace("Reference generation. Two people face off.", opening);
    const ok = cont(
        ["[Shot 1] " + opening, "[Shot 2] At 00:02.200, close-up of the vendor's hands. Closing freeze: hands rest on the griddle."].join("\n"),
    );
    const issues = checkPrompt(ok);
    expect(issues.some((i) => i.includes("切了镜却没有时间块"))).toBe(false);
    expect(issues.some((i) => i.includes("第 1 镜只有") || i.includes("内扣起点"))).toBe(false);
    const bad = cont(
        ["[Shot 1] " + opening, "[Shot 2] At 00:00.600, close-up of the vendor's hands. Closing freeze: hands rest on the griddle."].join("\n"),
    );
    expect(checkPrompt(bad).some((i) => i.includes("内扣起点"))).toBe(true);
});


// ---- 场景①区动作链物件进场景图 / 人物四视图只出中性表情（02 表①区 / 01 表铁律四） ----

test("人物资产：愤怒等情绪表情写进外观被过闸报出，老卡编译四视图时剥掉并锁定中性无表情", () => {
    const draft: DraftEntity = {
        kind: "character",
        name: "杜汉",
        sourceText: "",
        prompt: "青年男性，短寸头，浓眉紧锁，鼻翼张开，牙关咬紧，深色棉袄",
        aliases: [],
        fields: [
            field("性别", "男"),
            field("年龄段", "青年"),
            field("外貌体型", "浓眉大眼，咬牙，短寸头"),
            field("显著特征", "左眉一道旧疤\n右肩微塌"),
            field("音色", "青年男声，音区中低，厚，胸腔共鸣强，音量偏大，咬字重"),
        ],
    };
    const issues = draftIssues(draft);
    expect(issues.some((i) => i.includes("情绪/表情") && i.includes("中性无表情"))).toBe(true);

    const entity = createEntity({
        kind: "character",
        name: "杜汉",
        sourceText: "",
        prompt: "青年男性，短寸头，浓眉紧锁，鼻翼张开，牙关咬紧，深色棉袄",
        aliases: [],
        fields: [field("性别", "男"), field("年龄段", "青年")],
    });
    const prompt = buildEntityImagePrompt(entity, "写实电影质感");
    expect(prompt.includes("咬牙切齿")).toBe(false);
    expect(prompt.includes("紧锁")).toBe(false);
    expect(prompt.includes("鼻翼张开")).toBe(false);
    expect(prompt.includes("牙关咬紧")).toBe(false);
    expect(prompt.includes("中性无表情")).toBe(true);
    expect(prompt.includes("短寸头")).toBe(true);
    expect(CHARACTER_SHEET_NEGATIVE.includes("咬牙切齿")).toBe(true);
});

test("场景资产：动作链物件没写进五段母版被报出；老卡出图编译时从未立卡的①区档案补进场景词", () => {
    const fields = [
        field("空间类型", "巷口摊铺"),
        field("尺度与通道", "宽 3 米、深 8 米"),
        field("陈设清单", "摊车、折叠小桌"),
        field("稳定地标", "居中木牌"),
        field("光源", "自然软光"),
        field("时间与起手光态", "白昼"),
        field("边界与出口", "西墙摊位，东侧开口"),
        field("空间关系档案", "世界坐标：摊位在西墙"),
        field("剧情物状态档案", "铁锅铲｜摊车台面右侧｜斜放，铲头朝下｜S01\n鸡蛋｜摊车台面左侧蛋托｜三枚完好｜S01\n面糊盆｜摊车台面左前角｜半盆面糊｜S01\n已立道具卡：辣椒油瓶斜靠台面右后角"),
    ];
    const fivePart = [
        "空间：巷口摊铺，宽 3 米、深 8 米，正面基准墙为灰砖墙。",
        "地标：居中木牌挂在正面墙；调料罐一字排开在台面后沿。",
        "布局：摊车横墙前居中，折叠小桌在摊车左侧。",
        "相机活动区：摊前 2-4 米可移动。",
        "灯源：白昼自然软光，从画面左上方斜照。",
    ].join("\n");
    const missing: DraftEntity = { kind: "scene", name: "巷口煎饼摊", sourceText: "", prompt: fivePart, aliases: [], fields };
    const issues = draftIssues(missing);
    expect(
        issues.some((i) => i.includes("动作链物件") && i.includes("铁锅铲") && i.includes("鸡蛋") && i.includes("面糊盆") && !i.includes("辣椒油")),
    ).toBe(true);

    const withProps = fivePart.replace(
        "布局：摊车横墙前居中，折叠小桌在摊车左侧。",
        "布局：摊车横墙前居中，台面右侧斜放一把铁锅铲（铲头朝下），台面左侧蛋托上摆三枚鸡蛋，左前角放一只盛半盆面糊的面糊盆，折叠小桌在摊车左侧。",
    );
    const okDraft: DraftEntity = { ...missing, prompt: withProps };
    expect(draftIssues(okDraft).some((i) => i.includes("动作链物件"))).toBe(false);

    const entity = createEntity({ ...missing });
    const compiled = buildEntityImagePrompt({ ...entity, prompt: fivePart }, "写实电影质感");
    expect(compiled.includes("铁锅铲")).toBe(true);
    expect(compiled.includes("鸡蛋")).toBe(true);
    expect(compiled.includes("面糊盆")).toBe(true);
    expect(compiled.includes("辣椒油瓶")).toBe(false);
});

test("场景卡 @ 展开带出剧情物状态档案，不再把①区动作链物件当档案栏剥掉", async () => {
    const { entityMentionBlock } = await import("../src/lib/studio/entity-mentions");
    const entity = createEntity({
        kind: "scene",
        name: "巷口煎饼摊",
        sourceText: "",
        prompt: "巷口摊铺",
        aliases: [],
        fields: [field("剧情物状态档案", "铁锅铲｜摊车台面右侧｜斜放，铲头朝下｜S01")],
    });
    expect(entityMentionBlock(entity).includes("铁锅铲")).toBe(true);
});


test("场景出图：原文/AI设计/推导等来源标注进图前全量剥离，招牌文字保留", () => {
    const fields = [
        field("空间类型", "巷口摊铺"),
        field("尺度与通道", "AI设计：宽 3 米、深 8 米"),
        field("陈设清单", "摊车、折叠小桌"),
        field("稳定地标", "居中「降龙十八饼」木牌「原文：」；檐下三串干辣椒「AI设计：」"),
        field("光源", "自然软光「推导：光向据开口方位；软硬与色温 AI设计：」"),
        field("时间与起手光态", "白昼（AI设计：）"),
        field("边界与出口", "西墙摊位，东侧开口"),
    ];
    const fivePart = [
        "空间：巷口摊铺，宽 3 米、深 8 米，正面基准墙为灰砖墙「AI设计：」。",
        "地标：居中「降龙十八饼」木牌「原文：」；檐下三串干辣椒「AI设计：」；墙右下价目小黑板「AI设计：」。",
        "布局：摊车横墙前居中，台面右侧斜放一把铁锅铲（铲头朝下）「AI设计：」。",
        "相机活动区：摊前 2-4 米可移动。",
        "灯源：白昼自然软光，从画面左上方斜照「推导：光向据开口方位；软硬与色温 AI设计：」。",
    ].join("\n");
    const entity = createEntity({ kind: "scene", name: "巷口煎饼摊", sourceText: "", prompt: fivePart, aliases: [], fields });
    const compiled = buildEntityImagePrompt(entity, "写实电影质感");
    expect(compiled.includes("原文：")).toBe(false);
    expect(compiled.includes("AI设计")).toBe(false);
    expect(compiled.includes("推导：")).toBe(false);
    expect(compiled.includes("降龙十八饼")).toBe(true);
    expect(compiled.includes("铁锅铲")).toBe(true);

    const legacy = createEntity({ kind: "scene", name: "巷口煎饼摊", sourceText: "", prompt: "", aliases: [], fields });
    const legacyPrompt = buildEntityImagePrompt(legacy, "写实电影质感");
    expect(legacyPrompt.includes("原文：")).toBe(false);
    expect(legacyPrompt.includes("AI设计")).toBe(false);
    expect(legacyPrompt.includes("推导：")).toBe(false);
    expect(legacyPrompt.includes("降龙十八饼")).toBe(true);
});

// ---- 段界换人：续接段旧人怎么离场、新人怎么入画 ----

const handoffHead = `空间基准：门在东墙；进门右手是折叠小桌、离门两步；摊车靠北墙、离门三步`;

const prevS03 = [
    "段界：续接上一段",
    "段内：一镜到底",
    handoffHead,
    "",
    "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
    "|---|---|---|---|---|---|---|---|",
    "| 1 | 0.917–9.6s | 中景 机位在门内侧朝摊车 | 固定 | 摊主站在台后，老头站在摊前 | 老头问完价，手搭在纸壳上 | S2：这纸壳咋卖？ | S1、S2 |",
].join("\n");

const nextS04 = (chain: string, subject = "S1、S3") =>
    [
        "段界：续接上一段",
        "段内：一镜到底",
        handoffHead,
        "",
        "| 镜 | 时间 | 景别与机位 | 镜头运动 | 起幅画面 | 动作链 | 台词 | 主体 |",
        "|---|---|---|---|---|---|---|---|",
        `| 1 | 0.917–9.6s | 中景 机位在门内侧朝摊车 | 固定 | 壮汉站在摊前，摊主站在台后 | ${chain} | — | ${subject} |`,
    ].join("\n");

test("分镜判据：续接段换人没写旧人离场／新人入画会被打回（S03 老头→S04 壮汉）", () => {
    const issues = checkBoard(nextS04("壮汉抬眼看向摊主，抬手比划"), { prevBoard: prevS03 });
    expect(issues.some((item) => /没交代旧人怎么离场/.test(item) && item.includes("S2"))).toBe(true);
    expect(issues.some((item) => /没写新人怎么入画/.test(item) && item.includes("S3"))).toBe(true);
    expect(fixGuide(issues.find((item) => /没交代旧人怎么离场/.test(item)) || "").includes("走出")).toBe(true);
    expect(fixGuide(issues.find((item) => /没写新人怎么入画/.test(item)) || "").includes("走进")).toBe(true);
});

test("分镜判据：续接段写清老头走出画面、壮汉走进来就算交代", () => {
    const ok = nextS04("老头把纸壳靠在腿边，转身走出画面左侧；壮汉从巷口走进画面，站到摊车前");
    const issues = checkBoard(ok, { prevBoard: prevS03 });
    expect(issues.some((item) => /没交代旧人怎么离场|没写新人怎么入画/.test(item))).toBe(false);
});

test("分镜判据：硬切段换人不要求写离场／入画（切走即换场）", () => {
    const hardCut = nextS04("壮汉抬眼看向摊主，抬手比划").replace("段界：续接上一段", "段界：同场硬切");
    const issues = checkBoard(hardCut, { prevBoard: prevS03 });
    expect(issues.some((item) => /没交代旧人怎么离场|没写新人怎么入画/.test(item))).toBe(false);
});

test("排镜提示词：写明换人先送走（旧人怎么离场、新人从哪入画）", () => {
    expect(SHOOT_SYSTEM.includes("换人先送走")).toBe(true);
    expect(SHOOT_SYSTEM.includes("走出画面哪一侧")).toBe(true);
    expect(SHOOT_SYSTEM.includes("推门进来")).toBe(true);
});
