/**
 * 把 H3 技能包同步进 public/skills，并生成可检索的小节索引。
 *
 * 为什么要有索引：四包＋新包合计 60 万字，任何一次调用都不可能全塞进上下文。
 * 索引把每份文件切成小节，记录「哪一节、多少字、讲什么」，运行时才能按动作
 * 精确装载，且能校验「有没有哪一节永远读不到」。
 *
 * 2026-12-15 口径（改过一次，别再退回双源）：
 *   新包 h3-manga 是 A0–A18 的一条完整链，环与环互相喂产物——32 总纲定每环的
 *   输入/输出/闸门/回哪，31 定回退，33 定验收。少一环的表，下游不是「差一点」，
 *   是整段判据消失。所以新包不按「常用/备用」撒在竞争池里：每份表都必须是某个
 *   动作的 must（保底装入），体积靠「只装本环要用的那几节」压下来，不靠抽签。
 *   旧四包只留新包没有的方法论（构思/结构/会诊/交付门/资产卡字段契约），
 *   放 files 作补充——它补的是手感，不是链路。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveSkillSources, formatMissing, SNAPSHOT } from "./skill-sources.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const MANGA_PACK = "h3-manga";
const OUT = path.join(WEB, "public", "skills");

/**
 * 旧包裁剪：只留「新包没有专表」的方法论与下游字段契约，其余不进索引。
 * 不是删源包——G 盘四包原样在，随时可恢复；删的只是工作台里的副本与检索条目，
 * 免得 skill_list 同时列出两套口径（旧包运镜/构图/出词模板与新包 01/05/27/28 讲同一件事）。
 *   h3-prompt / h3-storyboard：整包重复（模板、运镜、构图、表演、类型包），全不进。
 *   h3-screenwriting：只留 02 构思、03 结构人物、04 单场对白、05 会诊、06 交付门、11 样板。
 *   h3-character-bible：留七份字段契约（下游解析 JSON 靠它）；风格包与新包 05 影调重复，不进。
 */
const LEGACY_DROP_PACKS = new Set(["h3-prompt", "h3-storyboard"]);
const LEGACY_KEEP_SCREENWRITING = new Set([
    "02_构思与淘汰.md",
    "03_结构与人物.md",
    "04_单场与对白.md",
    "05_会诊与修订.md",
    "06_交付与门.md",
    "11_样板与闸门记录.md",
]);
const LEGACY_DROP_FILES = new Set(["h3-character-bible/references/导演风格包_六层模板.md"]);
function keepLegacy(rel) {
    const pack = rel.split("/")[0];
    if (LEGACY_DROP_PACKS.has(pack)) return false;
    if (LEGACY_DROP_FILES.has(rel)) return false;
    if (pack === "h3-screenwriting") return LEGACY_KEEP_SCREENWRITING.has(rel.split("/").pop());
    return true;
}

/**
 * 新包里这几份是导览不是判据：32 总纲已经是全链地图，三卷说明只是「这卷讲什么」，
 * 36 是别家方案对照。从必读降为可检索——省 10k，链路判据一节不少。
 */
const MANGA_NOT_JUDGEMENT = new Set([
    "h3-manga/豆包交付给buddy_反应与调度卷/00_本卷说明.txt",
    "h3-manga/豆包交付给buddy_表演意味卷/00_本卷说明.txt",
    "h3-manga/豆包交付给buddy_演员能力补卷/00_本卷说明与总路线.txt",
    "h3-manga/豆包交付给buddy_物理与时间卷/00_本卷说明.txt",
    "h3-manga/豆包交付给buddy_总纲与闸门卷/36_外部SKILL对照_韦斯安德森.md",
]);

/** 每个动作读哪些文件。路径相对 skills 根目录。 */
const ROUTES = {
    /* must = 本动作的承重内容，按顺序先装，不参与分数竞争（防止被小节点挤掉）
       files = 补充，按命中分数补到预算为止
       "文件::标题前缀1/前缀2" 表示只取该文件里标题以该前缀开头的节
       新包 .txt 表已按【一】【二】…切节，路径里的前缀就是节号。 */
    // A0 意图 → A1 故事链 → A2 分段。32 的【一】【二】讲四层与九链（为什么这么分），
    // 【三】讲每环输入输出；34 讲段卡十二栏（剧本交出去的容器）。骨架换装是三种片长的填法。
    "writer.outline": {
        packs: ["h3-manga", "h3-screenwriting"],
        budget: 38000,
        must: [
            "h3-manga/豆包交付给buddy_总纲与闸门卷/32_全流程总纲与环节清单.txt::【一】/【二】/【三】/【八】",
            "h3-manga/豆包交付给buddy_编剧层/01_编剧总表.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/34_编剧段卡框架.txt::【零】/【一】/【二】/【三】/【四】",
            "h3-manga/豆包交付给buddy_编剧层/骨架换装_三个一分钟.txt",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/35_表演总纲与台词排布.md::〇/一、/问题/规则/模板/和 01 表的分工",
        ],
        // 旧包只补「新包没有专表」的两段：A1 故事链的十问自检在 32 里明说无表，
        // 构思淘汰与结构人物正好接住；这些放 files，命中才装。
        files: [
            "h3-screenwriting/references/02_构思与淘汰.md",
            "h3-screenwriting/references/03_结构与人物.md",
            "h3-screenwriting/references/04_单场与对白.md",
        ],
        keywords: "开工 识别 输入类型 片型 授权 构思 淘汰 第一反应 结构 人物 钩子 单场 对白 十类 必写 意图 故事链 段卡 十二栏 骨架 段界 情绪走向 出段状态 换装 谁想要 被什么挡 怎么应对",
    },
    // A16 闸门核对：31 三问定位 + 七层边界 + 症状回退，33 逐段检查单。
    "writer.diagnose": {
        packs: ["h3-manga", "h3-screenwriting"],
        budget: 34000,
        must: [
            "h3-manga/豆包交付给buddy_归因与回退卷/31_问题归因与回退表.txt",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/33_六段式闸门检查表.txt",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/35_表演总纲与台词排布.md::九、可直接插进 33 表的五条检查",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/34_编剧段卡框架.txt::【二】/【六】",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/32_全流程总纲与环节清单.txt::【三】",
        ],
        files: [
            "h3-screenwriting/references/05_会诊与修订.md",
            "h3-screenwriting/references/11_样板与闸门记录.md",
        ],
        keywords: "诊断 会诊 路人复述 症状 修订 判断改到什么程度 判据 闸门 归因 回退 三问定位 退哪一层 段卡空栏 七层 症状表",
    },
    // 交付前体检：33 六段逐段打勾 + 35 台词排布与表演总纲 + 34 十二栏是否填满。
    "writer.checkup": {
        packs: ["h3-manga", "h3-screenwriting"],
        budget: 36000,
        must: [
            "h3-manga/豆包交付给buddy_总纲与闸门卷/33_六段式闸门检查表.txt",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/35_表演总纲与台词排布.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/34_编剧段卡框架.txt",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/32_全流程总纲与环节清单.txt::【三】",
        ],
        files: [
            "h3-screenwriting/references/06_交付与门.md",
            "h3-screenwriting/references/11_样板与闸门记录.md",
        ],
        keywords: "交付门 判据 打勾 十类 必写 四闸门 体检 退回 六段式 闸门表 段卡 十二栏 表演总纲 台词排布 字数换算 标点",
    },
    // 按症状改：31 决定退哪一层，33 验收，35 是台词与表演的改法，34 是段卡缺栏的补法。
    "writer.fix": {
        packs: ["h3-manga", "h3-screenwriting"],
        budget: 38000,
        must: [
            "h3-manga/豆包交付给buddy_归因与回退卷/31_问题归因与回退表.txt",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/33_六段式闸门检查表.txt",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/35_表演总纲与台词排布.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/34_编剧段卡框架.txt::【一】/【五】/【六】",
        ],
        files: [
            "h3-screenwriting/references/05_会诊与修订.md",
            "h3-screenwriting/references/11_样板与闸门记录.md",
        ],
        keywords: "修稿 按诊断改 症状 最小修法 十类 必写 台词 闸门 归因 退一层 只改点到的那场 销账 填不满 六种处理",
    },
    // 扩写：段量按 23 时间预算定，内容按 34 十二栏补，不许靠形容词注水。
    // 24【五】填充密度表回答「多长时间要有一个动作点」——扩写最容易在这里注水。
    "writer.expand": {
        packs: ["h3-manga", "h3-screenwriting"],
        budget: 42000,
        must: [
            "h3-manga/豆包交付给buddy_总纲与闸门卷/34_编剧段卡框架.txt",
            "h3-manga/豆包交付给buddy_物理与时间卷/23_时间预算与单线程表.txt",
            "h3-manga/豆包交付给buddy_编剧层/01_编剧总表.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/35_表演总纲与台词排布.md",
            "h3-manga/豆包交付给buddy_物理与时间卷/24_时间轴填充与倒推表.txt::【五】",
        ],
        files: [
            "h3-screenwriting/references/04_单场与对白.md",
            "h3-screenwriting/references/03_结构与人物.md",
            "h3-screenwriting/references/02_构思与淘汰.md",
        ],
        keywords: "扩写 单场 对白 人物 价值转变 动作 可拍 目标时长 段量 段卡 十二栏 阻碍 尝试 代价 填充密度 动作点",
    },
    // 压缩：23 定段量下限，34 判断哪栏可薄、哪栏不能空；35 的台词排布与字数换算
    // 是压缩时唯一能砍而不伤内容的地方（砍形容词不算压缩）。
    "writer.compress": {
        packs: ["h3-manga", "h3-screenwriting"],
        budget: 40000,
        must: [
            "h3-manga/豆包交付给buddy_总纲与闸门卷/34_编剧段卡框架.txt",
            "h3-manga/豆包交付给buddy_物理与时间卷/23_时间预算与单线程表.txt",
            "h3-manga/豆包交付给buddy_编剧层/01_编剧总表.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/35_表演总纲与台词排布.md::四、/六、/八、/十、",
        ],
        files: [
            "h3-screenwriting/references/06_交付与门.md::7.4",
            "h3-screenwriting/references/03_结构与人物.md",
        ],
        keywords: "压缩 删减 并场 时长 收口 保留 价值转变 承重物件 末句翻面 台词闸门 段量 段卡 过场 删段 字数换算 标点",
    },
    // 台词打磨：35 管排布（描述在前台词在后／一人一镜一段／字数换算 ×4.6 慢 ×3.5），
    // 04 管这一句的七参数与标注格式，30 管声音（呼吸/喉音/哭笑的形态）。
    "writer.polish": {
        packs: ["h3-manga", "h3-screenwriting"],
        budget: 38000,
        must: [
            "h3-manga/豆包交付给buddy_总纲与闸门卷/35_表演总纲与台词排布.md",
            "h3-manga/豆包交付给buddy_漫剧拆分标准化表/04_语气语速语调表.txt::【一】/【二】/【三】/【四】/【五】/【六】/【七】/【八】/【十】/【十一】/【十二】",
            "h3-manga/豆包交付给buddy_反应与调度卷/30_声音表演表.txt",
        ],
        files: ["h3-screenwriting/references/04_单场与对白.md"],
        keywords: "台词 对白 打磨 闸门 句长 设定句 承重物件 末句翻面 台词排布 d 标签 字数换算 语速 语气 停顿 闭嘴 标点 呼吸 哭 笑",
    },
    // 重写一场：34 先立十二栏（谁的场／要什么／为什么现在／谁在挡），
    // 01 定段界与出段状态，33 收尾自检，35 定表演与台词。
    "writer.rewrite": {
        packs: ["h3-manga", "h3-screenwriting"],
        budget: 38000,
        must: [
            "h3-manga/豆包交付给buddy_总纲与闸门卷/34_编剧段卡框架.txt",
            "h3-manga/豆包交付给buddy_编剧层/01_编剧总表.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/33_六段式闸门检查表.txt",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/35_表演总纲与台词排布.md",
        ],
        files: [
            "h3-screenwriting/references/03_结构与人物.md",
            "h3-screenwriting/references/04_单场与对白.md",
            "h3-screenwriting/references/02_构思与淘汰.md",
            "h3-screenwriting/references/11_样板与闸门记录.md",
        ],
        keywords: "重写 单场 结构 人物 价值转变 十类 必写 母稿 段卡 十二栏 谁的场 意图动词 转折点 出段状态 段界",
    },
    // 改编页提取设定：旧包管「这一格填什么」（字段名与条数是下游 JSON 契约，不能动），
    // 新包管「这张卡该不该建」（地＝演出位置才建场景卡；物＝会被碰到/带入；情节道具＝段卡 12）。
    "extract.entities": {
        packs: ["h3-character-bible", "h3-manga"],
        budget: 78000,
        must: [
            "h3-character-bible/SKILL.md",
            "h3-character-bible/references/角色圣经卡.md",
            "h3-character-bible/references/物件初始状态.md",
            "h3-character-bible/references/资产卡四卡型.md::1共用卡头/2场景卡/2.0资产图观看角度与场景空间朝向/2.0A场景卡补充栏位/2.1陈设组/2.2陈设必需/2.3光源组/2.3A光的两种性质/2.4可见性组/2.5场景图两种形态/2.7换装/2.18场景图规格/2.19参考图职责/3人物卡/3·0/3·1角色设计细目/4道具卡/4.1道具分两类/4.2建卡时点/4·3道具设计细目/4·4道具图规格/5音色卡/6全篇元素表/7出图前三问/7.1剧情绑定物件/7.2状态留空扫描/8红线",
            "h3-character-bible/references/场景模板库.md::0调研到手/1万能空镜公式/1.5三套布局骨架/三骨架共同不写/骨架A/骨架B/骨架C/母版合成公式/母图提示词五段成文格式/母图提示词样板/骨架要素/2.1ICU/4填充五条规矩",
            "h3-character-bible/references/音色卡与配音.md::二、基线语速/四、音色卡该有哪些格/四·一没有参考音频/五、性格/七、三条禁令",
            "h3-character-bible/references/空间类型拓扑.md::2类型拓扑/2.1中式堂屋/2.2北方院子/2.3客厅/2.4卧室/2.5厨房/2.6医院病房",
            "h3-character-bible/references/房型标配填充.md::1客厅/2卧室/3厨房/4餐厅/5卫生间/6中式堂屋/7北方院子",
            "h3-manga/豆包交付给buddy_编剧层/01_编剧总表.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/34_编剧段卡框架.txt",
        ],
        files: [],
        keywords: "人物 场景 道具 音色 卡头 起手态 满缺假 形容词 四卡型 布局骨架 室内 街道 自然 纵深 围合 遮挡 倒影 大气透视 触点 空镜 操作过程 演出位置 路程 不建卡 使用点 段界 十二栏 情节道具 谁的场 出段状态",
    },
    // A13 人物音频资产 + A15 图像资产：资产三件套八份全装。
    "extract.assets": {
        packs: ["h3-manga"],
        budget: 42000,
        must: [
            "h3-manga/豆包交付给buddy_资产表三件套/00_本卷说明.md",
            "h3-manga/豆包交付给buddy_资产表三件套/01_人物资产表.md",
            "h3-manga/豆包交付给buddy_资产表三件套/02_场景资产表.md",
            "h3-manga/豆包交付给buddy_资产表三件套/03_道具资产表.md",
            "h3-manga/豆包交付给buddy_资产表三件套/04_负向词模板.md",
            "h3-manga/豆包交付给buddy_资产表三件套/05_色卡锚点表.md",
            "h3-manga/豆包交付给buddy_资产表三件套/06_音频提示词模板.md",
            "h3-manga/豆包交付给buddy_资产表三件套/07_资产层闸口与审核标准.md",
        ],
        files: [],
        keywords: "人物四视图 场景图 道具图 音频卡 负向词 色卡 闸口 开口依据 不可变身份点 在场五字段 音色六项 一次否决 反推",
    },
    // A2 分段 + A6 动作链 + A11 时长：动作链是定段长的唯一依据（32【二】），
    // 02 给五段骨架与原子动作，23 给预算与单线程，18 给物理时序，07 给整段流水线示例。
    "shots.plan": {
        packs: ["h3-manga"],
        budget: 46000,
        must: [
            "h3-manga/00_总目录.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/32_全流程总纲与环节清单.txt::【二】/【三】",
            "h3-manga/豆包交付给buddy_编剧层/01_编剧总表.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/34_编剧段卡框架.txt",
            "h3-manga/豆包交付给buddy_漫剧拆分标准化表/00_总览与使用说明.txt",
            // 拆段只要「拆到第几层 / 六问 / 五段骨架 / 重心三律 / 组合链 / 写作格式」；
            // 五张原子动作词典（A–G 约 8.3k）是排镜词库，留给 stage 与检索，别在拆段时占预算。
            "h3-manga/豆包交付给buddy_漫剧拆分标准化表/02_人物动作链表.txt::【一】/【二】/【三】/【四】/【十】/【十二】",
            "h3-manga/豆包交付给buddy_物理与时间卷/23_时间预算与单线程表.txt",
            "h3-manga/豆包交付给buddy_物理与时间卷/18_物理运动与时间表.txt",
            // 07 三个示例与新包 18/03/02 的示例重复，只留母模板、速查卡与字段映射。
            "h3-manga/豆包交付给buddy_漫剧拆分标准化表/07_组合模板与实战示例.txt::【二】/【六】/【七】",
            "h3-manga/豆包交付给buddy_编剧层/骨架换装_三个一分钟.txt",
        ],
        files: [],
        keywords: "切段 段表 时长 容器 动作链 故事链 定段长 收束点 甜区 分段 每段功能 五段骨架 原子动作 收束 单线程 母模板",
    },
    // A14 六段式成稿：01 是唯一出口格式（六段字段＋跨镜状态链＋段间接续＋卷首块），
    // 04 十四类信息对六段查漏，33 是验收，35 管台词排布，30/04/13 管声音这一层。
    "shots.write": {
        packs: ["h3-manga"],
        budget: 50000,
        must: [
            "h3-manga/豆包交付给buddy_分镜提示词卷/01_H3多参考提示词骨架.md",
            "h3-manga/豆包交付给buddy_分镜提示词卷/02_分镜预写表.md",
            "h3-manga/豆包交付给buddy_分镜提示词卷/03_分镜表.md",
            "h3-manga/豆包交付给buddy_分镜提示词卷/04_十四类信息对六段.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/33_六段式闸门检查表.txt",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/35_表演总纲与台词排布.md",
            "h3-manga/豆包交付给buddy_反应与调度卷/30_声音表演表.txt",
            "h3-manga/豆包交付给buddy_漫剧拆分标准化表/04_语气语速语调表.txt::【一】/【十】/【十二】",
            "h3-manga/豆包交付给buddy_演员能力补卷/13_呼吸与重量表.txt::【二】/【三】",
            "h3-manga/豆包交付给buddy_物理与时间卷/19_抽象转可见翻译表.txt::【二】/【八】",
            "h3-manga/豆包交付给buddy_物理与时间卷/21_可感知单位表.txt::【四】/【五】",
            "h3-manga/豆包交付给buddy_物理与时间卷/22_画内数字表.txt::【三】/【五】",
            "h3-manga/豆包交付给buddy_物理与时间卷/24_时间轴填充与倒推表.txt::【零】/【一】/【五】/【六】",
            "h3-manga/豆包交付给buddy_物理与时间卷/20_时间尺度与慢动作表.txt::【一】/【二】/【六】/【七】",
            "h3-manga/豆包交付给buddy_物理与时间卷/18_物理运动与时间表.txt::【一】/【十】",
        ],
        files: [],
        keywords: "六段式 锚点 承接 锁定词 自检 塌点 运镜 表演 台词 声音 状态链 首帧 尾帧 段间接续 卷首块 时间戳 慢放",
    },
    // A5 动线 + A7 表情链 + A8 接触 + A9 光 + A10 镜头：L1' 身体层与 L2 呈现层同一次排镜里定。
    // 27/28 管为什么这么拍，05 管零件（景别/角度/焦距/光位/光比/色温），14–17 管意图到力效到节拍，
    // 08–12 管身体（状态/体态/视线/距离/情绪），01 AU + 25 反应 + 26 受身 + 03 接触 管身体细节，
    // 06 管速度，29 管接法。词库类大表只取判据节，词条按 files 补。
    "storyboard.stage": {
        packs: ["h3-manga"],
        budget: 78000,
        must: [
            // 排镜的表本体就是新包的《分镜预写表》，段界/段内切法在《骨架》——这两份不进必读，
            // 排出来的表就只是工作台自造的七列，跟下游反提表对不上账。
            "h3-manga/豆包交付给buddy_分镜提示词卷/02_分镜预写表.md",
            "h3-manga/豆包交付给buddy_分镜提示词卷/03_分镜表.md",
            "h3-manga/豆包交付给buddy_反应与调度卷/27_镜头意义表.txt",
            "h3-manga/豆包交付给buddy_反应与调度卷/28_场面调度表.txt",
            "h3-manga/豆包交付给buddy_漫剧拆分标准化表/05_镜头焦距光影表.txt",
            "h3-manga/豆包交付给buddy_漫剧拆分标准化表/06_运动速度表.txt::【一】/【四】/【五】/【六】",
            "h3-manga/豆包交付给buddy_表演意味卷/14_意图动词表.txt",
            "h3-manga/豆包交付给buddy_表演意味卷/15_战术表.txt",
            "h3-manga/豆包交付给buddy_表演意味卷/16_力效表.txt",
            "h3-manga/豆包交付给buddy_表演意味卷/17_节拍与度表.txt",
            "h3-manga/豆包交付给buddy_演员能力补卷/08_身体状态表.txt::【二】/【三】",
            "h3-manga/豆包交付给buddy_演员能力补卷/09_形体与体态表.txt::【四】",
            "h3-manga/豆包交付给buddy_演员能力补卷/10_视线调度表.txt::【五】",
            "h3-manga/豆包交付给buddy_演员能力补卷/11_距离与站位表.txt::【二】/【三】",
            "h3-manga/豆包交付给buddy_演员能力补卷/12_身体情绪表.txt::【七】",
            "h3-manga/豆包交付给buddy_漫剧拆分标准化表/01_微表情AU表.txt::【一】/【八】/【九】/【十】",
            "h3-manga/豆包交付给buddy_漫剧拆分标准化表/03_物理接触表.txt::【一】/【三】/【六】",
            "h3-manga/豆包交付给buddy_反应与调度卷/25_反应表.txt::【一】/【七】",
            "h3-manga/豆包交付给buddy_反应与调度卷/26_受身表.txt::【一】/【1】/【2】/【3】/【4】/【5】/【6】/【7】/【8】/【三】/【四】",
            "h3-manga/豆包交付给buddy_反应与调度卷/29_组接与省略表.txt::【一】/【二】/【三】",
        ],
        files: [],
        keywords: "景别 站位 运镜 构图 表演 光线 镜头 调度 机位 意图动词 战术 力效 身体状态 接触 反应 受身 摔法 微表情 速度 组接 视线 距离 体态",
    },
    // A16 闸门 + A17 出片回退 + A18 剪辑：31 定回哪一层，29 定接点，20 定慢放是否成立，
    // 收口表两件是出图/配音台账；36 外部对照只作可检索（不是本链判据）。
    "review.diagnose": {
        packs: ["h3-manga"],
        budget: 28000,
        must: [
            "h3-manga/豆包交付给buddy_归因与回退卷/31_问题归因与回退表.txt",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/33_六段式闸门检查表.txt",
            "h3-manga/豆包交付给buddy_反应与调度卷/29_组接与省略表.txt",
            "h3-manga/豆包交付给buddy_物理与时间卷/20_时间尺度与慢动作表.txt::【四】/【五】/【十】",
            "h3-manga/豆包交付给buddy_收口表/01_出图台账.md",
            "h3-manga/豆包交付给buddy_收口表/02_配音台词表.md",
            "h3-manga/豆包交付给buddy_总纲与闸门卷/32_全流程总纲与环节清单.txt::【三】",
        ],
        files: [],
        keywords: "三问定位 七层 回退 回哪一层 最小回退 只退一层 验收标准 组接 省略 冗余 出图台账 配音台词 慢放滥用 接点",
    },
};

const STOP = new Set(["的", "和", "与", "是", "在", "了", "一", "不", "有", "这", "那", "什么", "怎么", "如何", "以及"]);

function walk(dir, base = dir) {
    const out = [];
    for (const name of fs.readdirSync(dir)) {
        // 下划线开头的目录与文件是归档、变更日志、旧入口壳（_archive / _变更日志 / _总入口_open），
        // 不是给模型读的技能正文；一旦进索引，skill_list 会把它列出来，旧规则就会跟现行 SKILL 打架。
        if (name.startsWith("_") || name.startsWith(".")) continue;
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) out.push(...walk(full, base));
        // 新包大量判据表是 .txt（32/33/34、14–30 等），旧四包是 .md；两种都收。
        else if (name.endsWith(".md") || name.endsWith(".txt")) out.push(path.relative(base, full).split(path.sep).join("/"));
    }
    return out;
}

/** 按标题切小节：## 与 ### 都切；文件开头到第一个标题算第 0 节 */
function splitSections(text) {
    const lines = text.split("\n");
    const heads = [];
    lines.forEach((ln, i) => {
        if (/^#{1,3}\s+\S/.test(ln)) heads.push({ i, title: ln.replace(/^#+\s*/, "").trim() });
    });
    // 新包交付的是纯 .txt 表，没有 markdown 标题，但每张表都用【一】【二】…分成
    // 「判据节」和「词库节」。不切就只能整张装：一张 14k 的表会顶掉三张真正要用的，
    // 切了才能「这个环节只装这几节判据」——环与环之间不互相挤预算。
    if (!heads.length) {
        lines.forEach((ln, i) => {
            if (/^\s*【[^】]{1,24}】/.test(ln)) heads.push({ i, title: ln.trim() });
        });
    }
    if (!heads.length) return [{ title: "全文", start: 0, end: lines.length, chars: text.length }];

    const marks = heads[0].i === 0 ? heads : [{ i: 0, title: "（前言）" }, ...heads];
    return marks.map((h, k) => {
        const end = k + 1 < marks.length ? marks[k + 1].i : lines.length;
        const body = lines.slice(h.i, end).join("\n");
        return { title: h.title, start: h.i + 1, end, chars: body.length };
    });
}

function keywordsOf(title, body) {
    const bag = new Set();
    title
        .replace(/^[一二三四五六七八九十]+[、.．]/, "")
        .replace(/[（(].*?[)）]/g, "")
        .split(/[\s、，,。·／/|＋+—\-]+/)
        .forEach((w) => {
            const t = w.trim();
            if (t.length >= 2 && t.length <= 8 && !STOP.has(t)) bag.add(t);
        });
    const first = body.split("\n").map((s) => s.replace(/^[>\-\*\s]+/, "").trim()).find((s) => s.length > 12) || "";
    const summary = first.slice(0, 70);
    return { keywords: [...bag].slice(0, 8), summary };
}

const norm = (s) => String(s || "").replace(/\s+/g, "");

/** 某个 must spec 实际会装入多少字——预算必须大于它，否则必读节会被静默跳过 */
function specChars(index, spec) {
    const [file, prefixRaw] = spec.split("::");
    const meta = index.files[file];
    if (!meta) return 0;
    const prefixes = prefixRaw ? prefixRaw.split("/").map(norm).filter(Boolean) : null;
    return meta.sections
        .filter((s) => !prefixes || prefixes.some((p) => norm(s.title).startsWith(p)))
        .reduce((sum, s) => sum + s.chars, 0);
}

function main() {
    const sources = resolveSkillSources();
    const built = path.join(OUT, "index.json");
    const allowStale = process.env.H3_SKILLS_ALLOW_STALE === "1";

    // 源缺失时绝不静默沿用旧索引：那会让旧规则冒充新规则，且没有任何信号。
    // 确实要离线沿用，必须显式设置 H3_SKILLS_ALLOW_STALE=1，让这个决定被看见。
    if (!sources.ready) {
        if (allowStale && fs.existsSync(built)) {
            console.warn(`[skill-sources] 源不可用，但已显式设置 H3_SKILLS_ALLOW_STALE=1——沿用已有索引：${built}`);
            console.warn(formatMissing(sources.missing));
            return;
        }
        console.error("[skill-sources] 源不可用，拒绝静默沿用旧索引：");
        console.error(formatMissing(sources.missing));
        console.error(`解决方式：`);
        console.error(`  - 设置 H3_SKILLS_SRC / H3_MANGA_SRC 指向源目录；或`);
        console.error(`  - 把源包放进项目快照：${SNAPSHOT.legacy} 与 ${SNAPSHOT.manga}；或`);
        console.error(`  - 确实要离线沿用已有索引，显式设置 H3_SKILLS_ALLOW_STALE=1。`);
        process.exit(1);
    }

    const SRC = sources.legacy.dir;
    const MANGA_SRC = sources.manga.dir;

    // 只清空本脚本管理的包目录，保留下划线开头的归档（_archive / _总入口_open 等用户资料）。
    if (fs.existsSync(OUT)) {
        for (const name of fs.readdirSync(OUT)) {
            if (name.startsWith("_") || name.startsWith(".")) continue;
            fs.rmSync(path.join(OUT, name), { recursive: true, force: true });
        }
    }
    fs.mkdirSync(OUT, { recursive: true });

    const manifest = [
        ...walk(SRC).filter(keepLegacy).map((rel) => ({ src: SRC, rel })),
        ...walk(MANGA_SRC).map((rel) => ({ src: MANGA_SRC, rel: `${MANGA_PACK}/${rel}` })),
    ];
    const index = {
        builtAt: new Date().toISOString(),
        source: SRC,
        sources: {
            legacy: SRC,
            manga: MANGA_SRC,
            origin: { legacy: sources.legacy.origin, manga: sources.manga.origin },
        },
        files: {},
        routes: ROUTES,
        packs: {},
    };
    let total = 0;

    for (const { src, rel } of manifest) {
        const diskRel = rel.startsWith(`${MANGA_PACK}/`) ? rel.slice(MANGA_PACK.length + 1) : rel;
        const text = fs.readFileSync(path.join(src, diskRel), "utf8");
        total += text.length;
        const dest = path.join(OUT, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, text, "utf8");

        const lines = text.split("\n");
        const sections = splitSections(text).map((s, i) => {
            const body = lines.slice(s.start - 1, s.end).join("\n");
            const { keywords, summary } = keywordsOf(s.title, body);
            return { i, title: s.title, start: s.start, end: s.end, chars: s.chars, keywords, summary };
        });
        index.files[rel] = { chars: text.length, sections };
        const pack = rel.split("/")[0];
        index.packs[pack] = index.packs[pack] || { files: [], chars: 0 };
        index.packs[pack].files.push(rel);
        index.packs[pack].chars += text.length;
    }

    // 预算体检必须在写盘前：must 加起来超过 budget，运行时就会静默跳节——
    // 这正是「链路缺一环」的来源，不能等排镜时才发现。
    let overBudget = 0;
    const mustChars = {};
    for (const [key, route] of Object.entries(ROUTES)) {
        let sum = 0;
        for (const spec of route.must || []) {
            const chars = specChars(index, spec);
            if (!chars) console.error(`  ! ${key} 的必读项没匹配到任何节：${spec}`);
            sum += chars;
        }
        mustChars[key] = sum;
        if (route.budget && sum > route.budget) overBudget += 1;
    }

    fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify(index), "utf8");

    // 覆盖率：每一节都要有可达路径
    const routed = new Set();
    const mustRouted = new Set();
    for (const r of Object.values(ROUTES)) {
        for (const f of r.files) routed.add(f.split("::")[0]);
        for (const m of r.must || []) {
            routed.add(m.split("::")[0]);
            mustRouted.add(m.split("::")[0]);
        }
    }
    const orphans = [];
    for (const rel of Object.keys(index.files)) {
        if (!routed.has(rel)) orphans.push(rel);
    }
    // 新包单独再查一遍：判据表只挂在 files 竞争池，等于「命中才装」，链会断。
    // 导览与外部对照不算判据（MANGA_NOT_JUDGEMENT），允许只作可检索。
    const mangaLoose = Object.keys(index.files).filter(
        (f) => f.startsWith(`${MANGA_PACK}/`) && !mustRouted.has(f) && !MANGA_NOT_JUDGEMENT.has(f),
    );
    const mangaFiles = Object.keys(index.files).filter((f) => f.startsWith(`${MANGA_PACK}/`));
    const mangaMust = mangaFiles.filter((f) => mustRouted.has(f)).length;

    console.log(`同步 ${manifest.length} 份 / ${total} 字 → ${OUT}`);
    console.log(`源：旧四包 [${sources.legacy.origin}] ${SRC}`);
    console.log(`    新包   [${sources.manga.origin}] ${MANGA_SRC}`);
    console.log("各包：");
    for (const [p, m] of Object.entries(index.packs)) console.log(`  ${p.padEnd(22)} ${String(m.files.length).padStart(3)} 份 ${String(m.chars).padStart(7)} 字`);
    console.log(`动作路由：${Object.keys(ROUTES).length} 个`);
    if (orphans.length) {
        console.log(`未进任何动作路由的参考（只能手动点名查，仍可读）：`);
        for (const o of orphans) console.log(`  - ${o}`);
    } else {
        console.log("全部文件都有动作路由。");
    }
    console.log("必读体量 / 预算（判据表必须是某个动作的必读，否则链路会缺环）：");
    for (const [k, v] of Object.entries(mustChars)) {
        const budget = ROUTES[k].budget || 0;
        const flag = budget && v > budget ? `  !! 超预算 ${v - budget}` : "";
        console.log(`  ${k.padEnd(20)} ${String(v).padStart(6)} / ${String(budget).padStart(6)}${flag}`);
    }
    if (overBudget) console.error(`有 ${overBudget} 条路由的必读量超过预算——运行时会跳节，先抬预算或缩切片。`);
    if (mangaLoose.length) {
        console.error(`新包有 ${mangaLoose.length} 份判据表只在竞争池或没有必读入口：`);
        for (const f of mangaLoose) console.error(`  - ${f}`);
    } else {
        console.log(
            `新包 ${mangaFiles.length} 份：必读 ${mangaMust} 份，导览/对照 ${mangaFiles.length - mangaMust} 份只作可检索。`,
        );
    }
}

main();
