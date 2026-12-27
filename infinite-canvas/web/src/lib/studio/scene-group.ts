// 场景卡命名规则：每个物理空间（室外街道 / 客厅 / 卧室 / 厨房…）只建 1 张「<空间名>全景」卡，作为该空间唯一的场景资产图；
// 同空间的特写 / 平视 / 高台 / 反打等机位与景别变化一律写进分镜正文，不再建派生场景卡。
// 旧项目里遗留的「沙发高台」「茶几平视」这类同空间视角卡：生成时识别出来拒出图，重跑「3 资产提取」时自动清掉。

/** 旧版同空间视角/景别/调色派生卡的名字特征 */
export const SCENE_FRAMING_VARIANT = /(特写|近景|中景|远景|局部|细节|镜头|机位|视角|黑白|彩色|暖调|冷调|平视|俯视|仰视|俯拍|仰拍|高台|低角度|高角度|侧拍|反打|视点|角度)/;
/** 空间全景母图的名称特征 */
export const SCENE_MASTER_HINT = /(全景|全貌|总览|整体|全局|主场景|空镜)/;

/** 卡名里偶发的零宽字符 / 不换行空格会让景别词匹配失效（「平视」被拆开就当成普通卡放行），比对前先洗掉 */
export const sceneNameKey = (name?: string) => String(name || "").replace(/[\s\u200B-\u200D\uFEFF\u00A0]+/g, "");
export const isFramingVariantName = (name?: string) => SCENE_FRAMING_VARIANT.test(sceneNameKey(name));
/** 显式 sceneGroup 字段清洗（空间名） */
export const cleanSceneGroup = (value?: string) => sceneNameKey(value).trim();
/** 旧版同空间派生视角卡：名字带景别/机位词、又不含「全景」字样的场景卡 */
export const isLegacyFramingCard = (name?: string) => isFramingVariantName(name) && !SCENE_MASTER_HINT.test(sceneNameKey(name));
