// 剧集工作台数据层：剧本 → 设定（角色/场景/道具）→ 分镜
// 作为 CanvasProject 的可选命名空间存在，现有画布代码不读取它。
import type { AiConfig } from "@/stores/use-config-store";

export type StudioEntityKind = "character" | "scene" | "prop";

export type StudioEntityStatus = "idle" | "generating" | "done" | "failed";

export type StudioEntityField = {
    label: string;
    value: string;
};

export type StudioEntity = {
    id: string;
    kind: StudioEntityKind;
    name: string;
    /** 别名：英文名或其他叫法，正文里出现也会自动带上这张卡（如 母亲 / Mother / 妈） */
    aliases?: string[];
    /** 物种：animal 走动物本体四视图，human 或未填走原人形四视图 */
    species?: "human" | "animal";
    /** 场景卡所属空间名（如 客厅 / 卧室 / 室外街道）；同组共用一张母图，未填时按卡名/提示词里含的空间名自动归组 */
    sceneGroup?: string;
    /** 从剧本里抽出的原文片段，用于追溯 */
    sourceText: string;
    /** 出图提示词（结构化，可直接喂图像模型） */
    prompt: string;
    /** 人工定稿：用户在编辑器里改过整段提示词后置位；出图直接用 prompt 整段，不再按 fields 二次拼装 */
    promptLocked?: boolean;
    /** 结构化字段：时代基底 / 服饰 / 材质 等 */
    fields: StudioEntityField[];
    /** 主图 */
    coverImage?: string;
    /** 主图所用的设定模板版本；旧版本或缺失＝图已过期，批量生成会按当前模板重出 */
    sheetVer?: number;
    /** 其他版本图（四视图、多角度等） */
    images: string[];
    status: StudioEntityStatus;
    error?: string;
    /** 绑定的配音文件（音频库 storageKey）与显示名 */
    voiceKey?: string;
    voiceName?: string;
    createdAt: string;
    updatedAt: string;
};

export type StudioScene = {    id: string;
    index: number;
    title: string;
    raw: string;
};

export type StudioShot = {
    id: string;
    /** 段号，全剧连续，如 S01（新包段表口径；旧稿 P01 视作同一段） */
    no: string;
    sceneId?: string;
    /** 段长，固定 10.125（243 帧） */
    duration: number;
    /** 六段式正文（英文），可直接粘进 H3 */
    text: string;
    /** 引用到的实体 id，对应正文里的 <Subject N> */
    entityIds: string[];
    videoUrl?: string;
    /** 段标题（一句话中文，给进度表看） */
    title?: string;
    /** 分镜表（Markdown 三列：时间 / 画面与人物 / 机位运动），只给执行看，不进提示词 */
    board?: string;
    /** 该段对应的原剧本场次序号 */
    sceneIndex?: number;
    /** 出场实体名，重出词时据此找设定卡 */
    entityNames?: string[];
    /** 本段对应的剧本原文片段（只演这一段，不许提前演下一段的事） */
    sourceText?: string;
    /** 段卡第 10 栏：这一段结束时什么变了（喂六段式 summary／retention） */
    turn?: string;
    /** 段卡第 12 栏：说不出的话／那个细节／温度（喂六段式前两段） */
    detail?: string;
    /** 段间接续判定（导入编译稿时自动写入）：continue=续接上一段 latent；cut=硬切起头（换场/同场硬切） */
    cutKind?: "continue" | "cut";
    /** 外部导入的已跑通提示词：按正文 <Subject N> 槽位锁定的设定卡 id，避免同号在不同段指代不同资产时串位 */
    cardIdsBySlot?: string[];
    /** 按正文 <Subject N> 槽位对应的音色 storageKey（空位＝该段这一主体不挂音色） */
    voiceKeys?: (string | undefined)[];
    /** 外部导入的已跑通提示词：正文与参考图按原样提交，不重编号、不删无卡主体行 */
    preservePrompt?: boolean;
    /** planned = 只有段表；written = 已出六段式正文 */
    status?: "planned" | "written";
};

/**
 * 解析方案（Skill）：导入剧本时先按它切场，提取设定时按它出提示词。
 * 一个方案 = 切场规则 + 提取提示词 + 字段模板 + 输出约束。
 */
export type StudioSkill = {
    id: string;
    name: string;
    /** 一句话说明，下拉里显示 */
    description: string;
    /** 内置方案不可删，只能「另存为自定义」再改 */
    builtin?: boolean;
    /** 场次头识别正则（一行一条，字符串形式）；留空则用通用规则 */
    scenePatterns: string[];
    /**
     * 场次头行的最大字数，默认 60。
     * 段表型剧本（新包 `| S01 | 换场硬切 | 地 | 人 | 物 | … |`）一行一段、必然超 60 字，
     * 这类方案要放大，否则切场会把整张表当成一场正文。
     */
    sceneHeadMaxLength?: number;
    /** 提取用的系统提示词（基础规则部分）。规则来自 SKILL 时留空 */
    systemPrompt: string;
    /** 创作规则所在的 SKILL 路由键。有此键时 systemPrompt 留空属正常，不回退通用规则 */
    skillRoute?: string;
    /** 字段模板：每类实体要求模型给出哪些字段 */
    fieldTemplates: { character: string[]; scene: string[]; prop: string[] };
    /** 实体数量上限 */
    maxEntities: number;
    /** 是否抽道具 */
    includeProps: boolean;
    /** 是否要求每个实体给英文别名（对上全英文提示词） */
    bilingualNames: boolean;
};

/** 直出视频的参数覆盖：键同 AiConfig 视频字段，只存本项目在面板上改过的项，留空跟全局配置走 */
export type StudioVideoOverrides = Partial<
    Pick<AiConfig, "vquality" | "size" | "videoSeconds" | "videoMode" | "videoGenerateAudio" | "videoWatermark" | "videoInterpolation" | "videoSelfLiftMode" | "seed" | "seedFixed">
>;

export type StudioData = {
    script: string;
    scenes: StudioScene[];
    entities: StudioEntity[];
    shots: StudioShot[];
    /** 全局风格，如「电影级写实」 */
    style: string;
    /** 选中的导演风格包，形如 `wes-anderson::a`（导演id::预设id）；空＝不指定 */
    director?: string;
    /** 选中导演时的全片 LOOK 快照（六层＋预设展开文本）；出图时作第一级 LOOK 前置 */
    directorLook?: string;
    /** 当前选中的解析方案 id，缺省用第一个内置方案 */
    skillId?: string;
    /** 本项目的出图工作流（模型选项值）；留空则跟全局「默认生图模型」走 */
    imageModel?: string;
    /** 该工作流的参数覆盖，键是工作流参数 key（如 steps / 167.aspect_ratio） */
    imageParams?: Record<string, string>;
    /** 出图像素，如 2048x1152；留空跟配置走 */
    imageSize?: string;
    /** 场景资产母图卡 id（旧版单值，兼容读取：全局只有一个空间时生效） */
    sceneMasterId?: string;
    /** 多空间母图：空间名 → 该空间母图卡 id（如 客厅→客厅全景、卧室→卧室全景）；未指定时按每组全景卡自动选 */
    sceneMasterIds?: Record<string, string>;
    /** 导演助理流程的当前状态（步骤、输入、各步输出），切换页签或刷新后保留 */
    directorFlow?: {
        stepId?: string;
        presetId?: string;
        input?: string;
        outputs?: Record<string, string>;
        manual?: Record<string, boolean>;
        note?: string;
        /** 编剧共创会话（三阶共创逐轮问答）：用户/助手往返消息，终稿写入 outputs.script */
        chat?: Array<{ role: "user" | "assistant"; content: string }>;
    };
    /** 本项目直出视频用的工作流（模型选项值）；留空跟全局「默认视频模型」走 */
    videoModel?: string;
    /** 直出视频参数覆盖（分辨率/画幅/时长/模式/插值/自拍等），留空跟配置走 */
    videoOverrides?: StudioVideoOverrides;
    /** 节点参数覆盖，键形如 "503.h3_context" / "502.clip_index"，随请求发给网关对应节点输入 */
    videoParams?: Record<string, unknown>;
    /** 用户自定义的解析方案 */
    customSkills?: StudioSkill[];
    updatedAt: string;
};

export const STUDIO_ENTITY_KIND_LABEL: Record<StudioEntityKind, string> = {
    character: "人物",
    scene: "场景",
    prop: "道具",
};

export const STUDIO_ENTITY_KINDS: StudioEntityKind[] = ["character", "scene", "prop"];

export function createEmptyStudio(): StudioData {
    return {
        script: "",
        scenes: [],
        entities: [],
        shots: [],
        style: "电影级写实",
        updatedAt: new Date().toISOString(),
    };
}

export function normalizeStudio(value?: Partial<StudioData> | null): StudioData {
    const base = createEmptyStudio();
    if (!value) return base;
    return {
        script: typeof value.script === "string" ? value.script : base.script,
        scenes: Array.isArray(value.scenes) ? value.scenes : base.scenes,
        entities: Array.isArray(value.entities) ? value.entities : base.entities,
        shots: Array.isArray(value.shots) ? value.shots : base.shots,
        style: typeof value.style === "string" && value.style.trim() ? value.style : base.style,
        director: typeof value.director === "string" && value.director.trim() ? value.director : undefined,
        directorLook: typeof value.directorLook === "string" && value.directorLook.trim() ? value.directorLook : undefined,
        skillId: typeof value.skillId === "string" ? value.skillId : undefined,
        imageModel: typeof value.imageModel === "string" ? value.imageModel : undefined,
        imageParams: value.imageParams && typeof value.imageParams === "object" ? { ...(value.imageParams as Record<string, string>) } : undefined,
        imageSize: typeof value.imageSize === "string" ? value.imageSize : undefined,
        sceneMasterId: typeof value.sceneMasterId === "string" ? value.sceneMasterId : undefined,
        sceneMasterIds: value.sceneMasterIds && typeof value.sceneMasterIds === "object" ? { ...(value.sceneMasterIds as Record<string, string>) } : undefined,
        directorFlow: value.directorFlow && typeof value.directorFlow === "object" ? { ...(value.directorFlow as NonNullable<StudioData["directorFlow"]>) } : undefined,
        videoModel: typeof value.videoModel === "string" ? value.videoModel : undefined,
        videoOverrides: value.videoOverrides && typeof value.videoOverrides === "object" ? { ...(value.videoOverrides as StudioVideoOverrides) } : undefined,
        videoParams: value.videoParams && typeof value.videoParams === "object" ? { ...(value.videoParams as Record<string, unknown>) } : undefined,
        customSkills: Array.isArray(value.customSkills) ? value.customSkills : [],
        updatedAt: value.updatedAt || base.updatedAt,
    };
}
