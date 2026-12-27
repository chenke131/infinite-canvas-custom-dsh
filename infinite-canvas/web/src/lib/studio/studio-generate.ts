// 设定卡出图：复用画布现有图片生成通道，结果存进图片库（storageKey），不把 base64 写进项目存档。
import { requestGeneration } from "@/services/api/image";
import { uploadImage } from "@/services/image-storage";
import type { AiConfig } from "@/stores/use-config-store";
import type { StudioEntity } from "@/types/studio";
import { cleanSceneFieldValue, sanitizeLookStyle, sceneActionItems, stripEmotionExpression } from "@/lib/studio/studio-extract";

// 出图层只写「这张图必须长什么样」的渲染约束，不重复提取判据。
// 设计规则（大件沿墙布设、通行宽度、操作件位置、空间朝向落成方位句、门窗不添补、方位提不到标未交代）
// 属提取端，已由 SKILL 写进卡片字段的具体值（陈设秩序／边界与出口／光影锚点句）；
// 出图再写一遍是同一规则的第二份副本，既稀释真正的渲染约束，也让规则在前端与 SKILL 各存一套。
// 判据唯一来源：SKILL 资产卡四卡型 §2.0／§2.1B／§2.18。
const SCENE_HINT_COMMON =
    "画面要交代主要结构、前后纵深、出入口与关键陈设的相对位置；每件器物各自落位、彼此留缝、底部贴地；" +
    "水面物件有吃水线与垂直倒影；纵深近处清晰、远处逐级变小变淡；天气与光态只呈现卡片给定的那一种；" +
    "陈设件数与关键竖向高度（栏杆、窗框、吊灯底端）同场一致；" +
    "本卡若为同场角度子图，光影、色温、材质与母图一致，同场景同时段各图用同一套光，时段变了才变光。";
// 机位不由本层设定：用哪个视角看这张场景，由卡片字段与场景模板决定；本层只管「一图一机位」。
const SCENE_FRAMING = "单幅连续画面，一台相机一个机位拍完，不分块、不拼版。";
// 空镜硬声明前置：摊铺／柜台／操作台这类场景，模型会按"摊位该有人"的先验自补操作者；
// 声明放在机位句之后、陈设字段之前，权重高于尾部共性约束，不靠末尾一句"空镜无人"压场。
// 只留抽象排除（"没有人物、没有人影"）；"剪影／半身人／手臂"这类具体形体名会反向激活，全部放负向词栏。
const SCENE_EMPTY_STAGE =
    "纯静态场景空镜：画面内没有任何人物、动物或活体，也没有人影；台面只陈列静态器物，全程静止。";

const VIEW_HINT: Record<"prop", string> = {
    prop: "单件道具静物设定图，中性灰色纯色背景，画面里只有这一件道具本身，完整入画、居中摆放、平放在台面上；材质、做旧、尺寸参照细节清晰。",
};

/** 场景出图只写相机看得见的空间事实：物件相对位置、陈设、材质、光线。
 *  画法视点（透视/消失点）、机位焦段、反打换算属于视点或工序参数，模型做不准，不进图；
 *  空间关系、成套图等档案栏不进图，进画面就是污染。 */
const SCENE_VISUAL_LABELS = new Set<string>([
    "空间类型",
    "年代地域",
    "尺度与通道",
    "层高墙高",
    "前中后景",
    "地面",
    "基准墙与墙面",
    "边界与出口",
    "陈设清单",
    "陈设秩序",
    "稳定地标",
    "唯一痕迹",
    "器物与织物材质",
    "光源",
    "时间与起手光态",
    "环境染色",
    "光影锚点句",
]);

/** 道具出图只写相机看得见的：归属、剧情功能、挂图条件是档案，进画面就是污染 */
const PROP_VISUAL_LABELS = new Set<string>([
    "唯一识别点",
    "材质",
    "尺寸参照",
    "起手状态",
    "做旧程度",
    "主色",
]);

/** 道具负向词：只留这一件道具，隔离人、手、场景和杂物 */
export const PROP_NEGATIVE = [
    "人物",
    "人体",
    "手",
    "手指",
    "手臂",
    "手持",
    "拿着道具",
    "穿戴在身上",
    "场景环境",
    "室内",
    "室外",
    "家具",
    "其他道具",
    "多件道具并列",
    "重复道具",
    "复杂背景",
    "背景杂物",
    "文字",
    "水印",
    "签名",
    "边框",
].join("，");

export const SCENE_NEGATIVE = [
    "人物",
    "人影",
    "人的倒影",
    "人物剪影",
    "半身人",
    "猫",
    "猫咪",
    "小猫",
    "幼猫",
    "猫崽",
    "狗",
    "小狗",
    "幼犬",
    "宠物",
    "动物",
    "活体动物",
    "动物剪影",
    "动物倒影",
    "摊主",
    "店员",
    "商贩",
    "食客",
    "顾客",
    "操作者",
    "行人",
    "手臂",
    "手",
    "手指",
    "群众",
    "垂直鸟瞰",
    "俯视图",
    "等轴测",
    "微缩模型感",
    "剖视",
    "移走屋顶",
    "广角畸变",
    "鱼眼",
    "分格",
    "多画面拼贴",
    "文字",
    "水印",
    "边框",
    "白天却有亮着的灯",
    "自加雨",
    "自加雾",
    "自加烟",
    "自加扬尘",
    "尘土飞扬",
    "霾",
    "自加体积光柱",
    "发光粒子",
    "体积雾",
    "自加夕照",
    "自加逆光",
    "青橙对打",
].join("，");

/** 四视图负面词：只留会毁掉拼版的关键项 */
export const CHARACTER_SHEET_NEGATIVE = [
    "左侧背景偏灰",
    "右侧背景偏白",
    "灰色背景卡片",
    "左右背景颜色不一致",
    "米白",
    "暖白",
    "冷白",
    "浅灰",
    "灰白渐变",
    "背景光斑",
    "地平线",
    "人物投影",
    "背景阴影",
    "人物轮廓灰边",
    "灰色光晕",
    "整图调色",
    "渐变映射",
    "暗角",
    "左侧人物呈半身像",
    "左侧人物呈全身像",
    "脸占比过小",
    "小头像",
    "远景",
    "仰脸",
    "低头",
    "俯拍",
    "头顶被裁切",
    "下巴被裁",
    "五官模糊",
    "愤怒表情",
    "怒目圆睁",
    "皱眉",
    "眉头紧锁",
    "咬牙切齿",
    "瞪眼",
    "狰狞",
    "凶狠表情",
    "夸张表情",
    "扭曲表情",
    "右侧出现两个人",
    "两个身体",
    "第四列",
    "第二个正面",
    "重复人物",
    "人物复制",
    "多列全身图",
    "无头部视图出现头部",
    "无头部视图出现脸",
    "无头部视图出现头发",
    "无头部视图出现脖子",
    "断颈",
    "断口",
    "领口破损",
    "双手缺失",
    "没有手",
    "手被衣物遮住",
    "断手",
    "手持道具",
    "手里拿着东西",
    "手提箱",
    "文件袋",
    "手包",
    "茶杯",
    "酒瓶",
    "雨伞",
    "食物",
    "放大镜",
    "工具",
    "白色模型手",
    "白色假手",
    "白色手套",
    "塑料手",
    "肤色纯白",
    "后视图缺少头顶",
    "光头",
    "三张图尺寸不同",
    "两张并排",
    "人物重叠",
    "三视图肩线未对齐",
    "身体向上拉伸",
    "腿短比例异常",
    "多余肢体",
    "多余手指",
    "六指",
    "手指畸形",
    "过度磨皮",
    "蜡像质感",
    "塑料质感",
    "CG 感",
    "3D 渲染",
    "卡通",
    "动漫",
    "二次元",
    "低清晰度",
    "模糊",
    "噪点",
    "文字",
    "水印",
    "签名",
    "边框",
].join("，");

/**
 * 动物四视图负面词：白底洁净度 + 版式 + 写实 + 禁人形 / 禁衣饰。
 * 不复用人物版式负面词——那套含「无头部视图出现头 / 没有手 / 拟人直立 / 两条腿」，
 * 会把动物右侧三视图的头部、爪子和坐立姿态一起压掉。
 */
export const ANIMAL_SHEET_NEGATIVE = [
    "左侧背景偏灰",
    "右侧背景偏白",
    "灰色背景卡片",
    "左右背景颜色不一致",
    "米白",
    "暖白",
    "冷白",
    "浅灰",
    "灰白渐变",
    "背景光斑",
    "地平线",
    "动物投影",
    "背景阴影",
    "轮廓灰边",
    "灰色光晕",
    "整图调色",
    "渐变映射",
    "暗角",
    "第四列",
    "第二个正面",
    "重复动物",
    "动物复制",
    "多列全身图",
    "两张并排",
    "动物重叠",
    "三列高低不齐",
    "三张图尺寸不同",
    "双脚站立",
    "双足站立",
    "两脚站立",
    "后腿站立",
    "后肢站立",
    "后腿撑地",
    "直立猫",
    "站立猫",
    "直立狗",
    "站立狗",
    "招财猫",
    "表情包站姿",
    "坐立",
    "身体向上拉伸",
    "腿短比例异常",
    "直立站姿",
    "双腿直立",
    "后腿直立",
    "拟人直立",
    "拟人站姿",
    "两条腿站立",
    "双足动物",
    "兽人",
    "前肢悬空",
    "前爪垂在胸前",
    "前爪离地",
    "抬起前爪",
    "招手",
    "作揖",
    "多余肢体",
    "多余腿",
    "多余爪子",
    "多余尾巴",
    "缺腿",
    "断尾",
    "断肢",
    "五官模糊",
    "愤怒表情",
    "怒目圆睁",
    "皱眉",
    "龇牙",
    "咧嘴",
    "夸张表情",
    "扭曲表情",
    "过度磨皮",
    "蜡像质感",
    "塑料质感",
    "CG 感",
    "3D 渲染",
    "卡通",
    "动漫",
    "二次元",
    "低清晰度",
    "模糊",
    "噪点",
    "人物",
    "人类",
    "人形",
    "人身",
    "猫脸人身",
    "狗脸人身",
    "人脸",
    "人类身体",
    "人类手臂",
    "人类手掌",
    "人类手指",
    "人类手脚",
    "衣服",
    "上衣",
    "衬衫",
    "外套",
    "裙子",
    "裤子",
    "鞋",
    "帽子",
    "领口",
    "衣领",
    "布料",
    "人类服装",
    "服饰",
    "项圈",
    "铃铛",
    "围巾",
    "蝴蝶结",
    "名牌",
    "胸背带",
    "牵引绳",
    "首饰",
    "配饰",
    "背包",
    "手持道具",
    "手里拿着东西",
    "玩具",
    "食物",
    "文字",
    "水印",
    "签名",
    "边框",
].join("，");

/**
 * 来源标记（原文：／AI设计：／推导：／用户设定：）只在卡面字段存档备查；
 * 编译进图时全量剥离——不管在句首、句中还是写在「」（）括注里。
 * 图像模型会把标注当成画面文字画到招牌、黑板上（场景图曾出现「原文：」「AI设计：」字样）。
 */
const SOURCE_LABEL = "(?:原文|AI设计|AI 设计|推导|用户设定)";
const SOURCE_PREFIX_RE = new RegExp(`^\\s*${SOURCE_LABEL}\\s*[:：]\\s*`);
const SOURCE_TAG_RE = new RegExp(`[「『【\\[（(]?\\s*${SOURCE_LABEL}\\s*[:：]\\s*[」』】\\]）)]?`, "g");
export function stripSourceLabels(value: string) {
    return String(value || "")
        .replace(SOURCE_TAG_RE, "")
        .replace(SOURCE_PREFIX_RE, "")
        .replace(/（\s+/g, "（")
        .replace(/\s+）/g, "）")
        .trim();
}

function fieldOf(entity: StudioEntity, label: string) {
    const hit = entity.fields.find((field) => String(field.label || "").trim() === label);
    return stripSourceLabels(hit?.value || "");
}

/**
 * 人物出图外观只认卡片上那条成文提示词（entity.prompt，韦斯 T04 式整句）；
 * 结构化字段仅存档备查，不参与出图编译。四视图版式与负面词照《资产卡四卡型》3·0 定型。
 */

/**
 * 人物四视图拼版：横向 16:9，左侧 2/3 头肩特写，右侧 1/3 三列（无头正 / 无头侧 / 带头后）。
 * 版式与负面词照《资产卡四卡型》3·0 定型，不要改结构。
 */
function buildCharacterSheetPrompt(entity: StudioEntity): string {
    const rawLook = (entity.prompt || "").trim();
    if (!rawLook) {
        throw new Error(`人物卡「${entity.name}」没有出图提示词。请回「剧本」页点「提取设定」重提这张卡，再出图。`);
    }
    // 01 表铁律四：四视图只出中性表情基线。老卡提示词若还带着愤怒／皱眉／咬牙等表情槽，
    // 编译时剥掉，不改卡片原文——不然末尾的「中性无表情」会和前面的怒容打架。
    const look = stripSourceLabels(stripEmotionExpression(rawLook) || rawLook);
    // 设定图不是剧情镜头：不吃全片 LOOK 的时段光与环境色，否则白底四视图会被染成一片主色，
    // 不同角色的衣服也被压成同一个颜色。形制、配色只认卡片自己的着装描述。
    const sex = String(fieldOf(entity, "性别") || "").trim();
    const age = String(fieldOf(entity, "年龄段") || "").trim();
    const sexWord = sex === "男" ? "男性" : sex === "女" ? "女性" : sex;
    const identity = [sexWord, age].filter(Boolean).join("，");

    return [
        "横向 16:9 角色概念设定图，直接排版在单一、连续、绝对纯平的 #FFFFFF 白色画布上，左侧主视觉和右侧三视图共用同一个白色底面，不是多张剪影卡片，不是灰色海报区域，不是摄影棚或三维空间；所有非人物区域及人物之间的间隙必须保持同一个纯白颜色，不出现灰色块、灰白渐变、亮度差、灯光染色、地面阴影、人物投影或背景阴影。",
        "画面布局固定：左侧约 2/3 区域只有一幅正面脸部特写；右侧约 1/3 区域严格分成三列，从左到右依次为无头部正视图、无头部侧视图、带完整头部的后视图，右侧只有三个身体，每列恰好一个，绝对没有第四列、第二个正面、重复人物或额外立绘。",
        `左侧约 2/3 区域是一张大幅正面脸部特写，即头肩特写，采用中长焦人像镜头的平视对称构图，画面上缘完整保留整个头顶，下缘裁切在肩膀略下方、胸口以上，人物面部占据左侧区域约 70% 以上面积，五官放大、清晰锐利，绝对不是半身像、不是全身像、不是远景、不是小头像；${look}，中性无表情（neutral resting face，眉眼舒展、嘴唇自然闭合、面部肌肉放松，不表现任何情绪），皮肤健康、真实毛孔与细腻肤质，睫毛与眉毛发丝清晰，整个发型完整在画面内。`,
        `右列一、无头部正视图：只绘制衣领以下的完整真人身体与服装，头部、脸、头发都不存在，衣领以上直接是空白纯白背景，双肩、完整躯干、双臂和整个下半身完整可见，肩线平直，双臂自然垂于身体两侧，袖口在手腕处自然分开，露出完整双手，双手必须是真实自然、暖调偏白的东亚人类肤色，五指完整、比例自然，手指放松修长，指甲短而干净，不是白色模型手、不是假手、不是手套；完整展示同一人物的正面，服装、配饰、款式、颜色与材质和左侧主视觉完全一致。本列只有一个身体，人物外区域保持纯平 #FFFFFF。`,
        `右列二、无头部侧视图：只绘制衣领以下的完整真人身体与服装，头部、脸、头发都不存在，衣领以上直接是空白纯白背景，肩膀高度和脚底高度与左右两列严格相同，展示同一人物的侧面轮廓与服装垂坠，服装、配饰、款式、颜色与材质和左侧一致，近侧手臂自然下垂，袖口在手腕处分开，露出完整的近侧真人手部，远侧手按真实侧面透视自然被身体和衣袖部分遮挡，皮肤为自然暖调真人肤色，不是白色假手。本列只有一个身体，人物外区域保持纯平 #FFFFFF。`,
        `右列三、带完整头部的后视图：从背后展示同一人物的完整全身，包括完整头部和发型的脑后自然层次、颈后碎发等全部头部元素，位置、造型和配色与左侧主视觉一致，肩膀作为三列的对齐基准，展示背面服装与配饰，款式、颜色、材质和左侧一致，双手从两侧袖口下方自然露出，皮肤为真实暖调人手肤色，五指完整自然，不出现白色模型手。本列只有一个身体，脚底与正视图、侧视图严格齐平，人物外区域保持纯平 #FFFFFF。`,
        `${identity ? `人物身份：${identity}，性别与年龄在脸上必须一眼可辨；` : ""}服装配色只按上一条着装描述还原真实布料与缝线，不因全片色调统一而改成同一色，也不压成单色块。`,
        "统一视觉：现代真人写实，照片级质感，细腻 35mm 胶片颗粒，真实肤质与自然光影；左侧脸部特写使用均匀柔和的正面补光，五官立体、皮肤细节清晰，灯光只作用于人物本身，绝不照亮、染色或改变白色背景；所有可见皮肤均为自然暖调的真人肤色，双手必须呈现自然皮肤、真实指节和指甲；人物与白色背景稳定分离，人物轮廓外无灰色光晕、灰色描边或灰度残留；整图不做调色、渐变映射、暗角或景深。",
        "双手空着：除了戴在耳、颈、腕、指、头上的饰物，人物手里不拿任何东西，不出现文件袋、公文箱、手包、茶杯、酒瓶、雨伞、书、放大镜、食物、工具等手持道具；四格里每一双手都自然下垂或自然放松，掌心空、指间空。",
        "四格自检（排版硬项，均按上面已写的正向状态执行）：背景同一纯白、左右色温一致、无投影与轮廓晕；左侧恰好一张头肩特写且头顶下巴完整；右侧恰好三列三具身体、肩线脚底齐平、每格只一个人；无头格颈口干净、后视格保留头顶；双手为真实肤色；画面内只有图，没有文字、水印、边框。",
    ].join("\n");
}

/**
 * 动物设定四视图：白底 16:9 拼版，版式照用户定稿（参考图：柴犬四视图）。
 * 左侧大图为动物头肩特写（头 + 颈 + 上胸），只画裸露动物本体，不穿衣服、不戴项圈饰物；
 * 右侧三列为同一只动物的正面 / 侧面 / 背面「四足着地自然站立」全身（四腿支撑、四爪落地、身体水平）。
 * 资产图一律干净裸本体——后期需要穿衣或特殊造型时，从母图走图生图（requestEdit）加衣饰，
 * 不写进四视图，也不靠卡片提示词往设定图里塞衣服。
 */
/** 设定图模板版本：模板语义改版时 +1，旧版本出的图会被批量生成视为过期并自动重出 */
export const ENTITY_SHEET_VERSION = 4;

/** 衣着/配饰/拟人词：旧卡提示词里可能还留着「穿深红睡袍」「anthropomorphic…wearing…」，进动物设定图前必须剥掉 */
const ANIMAL_LOOK_ATTIRE_CN = /(穿着?|身穿|戴着?|头戴|披着?|系着?|配戴|穿戴|衣服|衣|袍|衫|裙|裤|鞋|袜|帽|外套|夹克|西装|领带|领结|围巾|项圈|铃铛|胸背带|铭牌|吊牌|眼镜|墨镜|背包|挎包|蝴蝶结|丝带|配饰|饰物|饰品|丝绸|布料|格纹|格子|睡衣|睡袍|家居服|居家服|制服|校服|运动服|毛衣|卫衣|马甲|背心|风衣|大衣|披肩|斗篷|披风|手套|手链|项链|耳环|耳钉|手表|皮带|腰带|围裙|口罩|徽章|胸针|发卡|发带|头绳|纽扣|拉链|衣摆|袖口|衣领|布料)/;
const ANIMAL_LOOK_ATTIRE_EN = /\b(wear(?:ing|s)?|dressed|clothed|clothes|clothing|outfit|costume|robe|bathrobe|shirt|t-shirt|plaid|silk|jacket|dress|skirt|pants|trousers|shorts|sweater|hoodie|vest|uniform|cape|cloak|hat|cap|crown|glasses|sunglasses|collar|scarf|bow|ribbon|bell|necklace|leash|harness|nameplate|tag|backpack|bag|apron|socks?|shoes?|boots?|slipper|gloves?|button|zipper|sleeve|pocket)\b/i;
const ANIMAL_ANTHRO = /\banthropomorphic\b|\bhumanoid\b|\bbipedal\b|拟人(?:化)?的?|人形(?:的)?/gi;
/** 旧卡模板残留的姿态/版式词（「拟人站立姿态的正面全身形象」）：设定图版式由模板固定，这些词会把动物往直立站姿带偏 */
const ANIMAL_LOOK_POSE = /(?:站立|直立|坐立|坐姿|站姿|姿态|正面全身形象|全身形象|全身立像|三视图|四视图|设定图|概念图|角色设定)/g;
/** 英文「穿着…」起头整段剥离（通常写在句尾） */
const ANIMAL_EN_WEAR_FROM = /\b(?:wearing|dressed in|clothed in|draped in)\b[\s\S]*$/i;
/**
 * 旧卡残留的版式尾巴（「四视图版式：左侧头肩特写，右侧正面、侧面、背面全身自然站立」）：
 * 版式由模板固定，残留会跟模板重复描述右侧三列并带出「自然站立」的站姿词，先整段剥掉。
 */
const ANIMAL_LOOK_LAYOUT = /(?:四视图|三视图|多视图|设定图|角色设定图|概念图)?\s*版式\s*[:：]?[^。；;\n]*/g;
/**
 * 布料光泽 / 垂坠描述（「绸面泛出高光」「布料自然垂坠出褶皱」）：跟着衣服一起剥掉，
 * 留着「绸面」会把干净裸本体的动物带出衣物材质；写毛发的（含毛/绒/尾等）不算。
 */
const ANIMAL_LOOK_FABRIC = /(?:绸面|缎面|面料|布料|衣料|丝绸|真丝|锦缎|棉麻|雪纺|呢料|滚边|缝线|褶皱|垂坠|泛出高光|泛着高光|纽扣|拉链)/;
const ANIMAL_LOOK_FUR = /毛|绒|瞳|眼|耳|爪|鼻|须|尾/;

/** 只保留动物的物种/毛色/花纹/耳形/鼻镜/体型/毛发描述；衣饰与拟人措辞一律剥掉（不要整句丢物种） */
export function cleanAnimalLook(raw: string): string {
    const base = stripSourceLabels(raw || "")
        .replace(ANIMAL_LOOK_LAYOUT, "")
        .replace(ANIMAL_ANTHRO, "")
        .replace(ANIMAL_LOOK_POSE, "")
        .replace(/[（(][^）)]*(?:wear|robe|shirt|silk|plaid|穿|衣|袍|饰)[^）)]*[）)]/gi, "")
        .replace(/(?:的){2,}/g, "的")
        .replace(/^[\s，,、]*的|的[\s，,、]*(?=[，,；;。\n]|$)/g, "");
    // 中文「穿…的橘猫」剥掉「穿…的」，留下中心语
    const trimmed = base.replace(/(?:穿着?|身穿|戴着?|头戴|披着?|系着?|配戴)[^，,。；;]*?的/g, "");
    const kept = trimmed
        .split(/[，,；;。\n]+/)
        .map((s) => s.replace(/^(?:a|an|the)\s+/i, "").replace(/\s{2,}/g, " ").trim())
        .filter(Boolean)
        .filter((c) => !ANIMAL_LOOK_ATTIRE_CN.test(c) && !ANIMAL_LOOK_ATTIRE_EN.test(c))
        .filter((c) => !(ANIMAL_LOOK_FABRIC.test(c) && !ANIMAL_LOOK_FUR.test(c)));
    let out = kept.join("，");
    if (!out) {
        // 整段都在讲穿着：按词面剥离，保住物种与毛色
        out = trimmed
            .replace(ANIMAL_EN_WEAR_FROM, "")
            .replace(/(?:穿着?|身穿|戴着?|头戴|披着?|系着?|配戴)[^，,。；;]*/g, "")
            .replace(/[，,]{2,}/g, "，")
            .replace(/^[\s，,、]+|[\s，,、]+$/g, "")
            .trim();
    }
    return out.replace(/[，,]{2,}/g, "，").replace(/^[\s，,、]+|[\s，,、]+$/g, "").trim();
}

/**
 * 四足体态按物种给解剖提示：猫（尤其偏胖橘猫）在训练数据里大量是「双脚站立的表情包 / 招财猫」，
 * 只写「全身站立」会把它往直立带；狗天然四足所以没出问题。这里按物种点明肩臀同高、腹部离地、四腿垂直撑地。
 */
function animalStanceNote(entity: StudioEntity): string {
    const text = `${entity.name} ${entity.prompt || ""}`;
    if (/猫|喵|\bcat\b|feline|英短|美短|狸花|橘猫|金渐层/i.test(text)) {
        return "卡片物种核对（猫科四足动物）：按真实家猫照片的解剖画成四脚着地——肩与臀部同高、背线水平、腹部离地（肚子下方能透出白色背景）、四条腿等长并垂直向下撑地、四只爪平踩地面、尾巴从臀后自然伸出；猫绝不是把后腿伸直立起身体的双脚动物，前爪绝不抬起或收起垂在胸前，不是招财猫、不是坐立表情包。";
    }
    if (/狗|犬|\bdog\b|柴|柯基|金毛|哈士奇|拉布拉多|泰迪|贵宾|牧羊|博美|比熊|雪纳瑞|腊肠|萨摩/i.test(text)) {
        return "卡片物种核对（犬科四足动物）：按真实家犬照片的解剖画成四脚着地——肩与臀部同高、背线水平、腹部离地、四条腿等长并垂直向下撑地、四只爪平踩地面、尾巴从臀后自然伸出；绝不是后腿直立、不是前爪抬起离地，不是拟人站姿。";
    }
    return "卡片物种核对（四足动物）：按真实动物照片的解剖画成四脚着地——肩与臀部同高、背线水平、腹部离地、四条腿等长并垂直向下撑地、四只爪平踩地面；绝不是后腿直立的双脚站姿、不是坐立、不是前爪离地。";
}

function buildAnimalSheetPrompt(entity: StudioEntity): string {
    const rawLook = (entity.prompt || "").trim();
    if (!rawLook) {
        throw new Error(`动物卡「${entity.name}」没有出图提示词。请回「资产提取 · 生成」点「3 资产提取」重提这张卡，再出图。`);
    }
    // 旧卡提示词里的衣着/拟人/版式措辞不进设定图（卡片改了不重提也能出干净裸本体）
    const look = cleanAnimalLook(rawLook) || entity.name;
    return [
        "横向 16:9 动物角色设定图（左侧大幅正面头肩特写 + 右侧正面/侧面/背面三列四足着地全身像），直接排版在单一、连续、绝对纯平的 #FFFFFF 白色画布上，左右共用同一个白色底面，不是多张剪影卡片，不是灰色海报区域，不是摄影棚或三维空间；所有非动物区域及动物之间的间隙必须保持同一个纯白颜色，不出现灰色块、灰白渐变、亮度差、灯光染色、动物投影或背景阴影。",
        "画面布局固定：左侧约 2/5 区域只有一幅动物正面头肩特写（头、颈、上胸）；右侧约 3/5 区域严格分成三列等宽四足着地全身像，从左到右依次为正面全身、侧面全身、背面全身，每列恰好一只同一品种同一只的动物，三列全部四脚着地（standing on all fours：四只爪都踩在地面、四条腿从身体正下方垂直撑起、肚子离地），绝对没有第四列、第二个正面、重复动物或额外立绘。整张图四格一律是干净裸露的动物本体，四格全程只有原生毛发、裸露皮肤（鼻镜、爪垫、耳内）与尾巴，没有任何衣物、项圈、铃铛、围巾、蝴蝶结、胸背带、名牌或饰物；角色名字里带「穿睡袍/衬衫」等设定文字也不画任何穿戴。",
        `左侧约 2/5 区域是一张大幅动物正面头肩特写，采用中长焦平视对称构图，画面上缘完整保留整个头顶与双耳，下缘裁切在上胸处，头部与上胸占据左侧区域约 80% 面积，五官与毛色清晰锐利，不是远景、不是小头像、不是全身像；画面里只有动物的头、颈、肩与上胸，颈部和上胸是自然蓬松的原生毛发，领口和肩头空无一物，绝不出现衬衫、衣领、纽扣、项圈、吊牌或任何穿戴物；${look}，自然温和的表情（眉眼与嘴部自然放松，看向镜头方向），毛色、花纹、耳形、鼻镜与眼神特征清晰完整。`,
        "右列一、正面全身：同一只动物的完整正面四脚着地全身——肩与臀部同高、背线水平、腹部离地；两条前腿从双肩垂直向下伸到地面、两只前爪平踩地面（不是垂在胸前悬空），两条后腿在身后垂直向下伸到地面、两只后爪平踩地面；身体水平、头部端正朝前；双耳、脸部花纹、胸腹毛色与左侧特写完全一致，尾巴自然垂在身后可见；四爪着地线作为三列对齐基准，动物外区域保持纯平 #FFFFFF。",
        "右列二、侧面全身：同一只动物的完整正侧面四脚着地全身，头部朝画面左侧，四条腿全部垂直向下伸直、四只爪全部踩实地面，前后腿分列在身体两端，身体呈水平长条（背线水平、腹部与地面之间留出清晰空隙，能透出背景），不是后腿撑地前身抬起、不是坐姿；展示背线、胸腹轮廓、前后腿结构、耳形、口鼻侧面、尾巴形态与毛色分布，毛色与花纹和左侧一致；四爪着地高度与左右两列严格相同，动物外区域保持纯平 #FFFFFF。",
        "右列三、背面全身：同一只动物的完整背面四脚着地全身，从背后展示双耳背面、后脑、背部与臀部花纹、四条腿后侧、四只爪全部踩实地面、尾巴自然垂落或卷起，毛色与花纹和左侧一致；四爪着地与正面、侧面严格齐平，动物外区域保持纯平 #FFFFFF。",
        "统一视觉：真实动物写实，照片级质感，细腻毛流与真实毛发层次，均匀柔和的正面补光，灯光只作用于动物本身，绝不照亮、染色或改变白色背景；动物与白色背景稳定分离，轮廓外无灰色光晕、灰色描边或灰度残留；整图不做调色、渐变映射、暗角或景深。",
        `本体铁律：四格里是同一物种、同一个体的干净裸身四足动物，默认就是像真实动物照片那样四脚着地的动物本体：四肢垂直撑地、四爪落地、背线水平、腹部离地；绝对不是两条后腿直立站立、不是双脚站立的橘猫表情包、不是招财猫、不是后腿直立作揖、不是坐在后腿上挺起上身、不是前爪悬空垂在胸前或抬起离地、不是拟人直立或人形站姿、不是人类身体、不是人身动物头、不穿任何衣物、不出现领口或衣摆、不出现人类手脚或人类手指，也不出现手持道具；卡片提示词里的姿态、穿着若与本设定图冲突，一律以本设定图的四脚着地、无穿戴为准。${animalStanceNote(entity)}`,
        "四格自检（排版硬项，均按上面已写的正向状态执行）：背景同一纯白、左右色温一致、无投影与轮廓晕；左侧恰好一张动物头肩特写，头顶与双耳完整、上胸截断干净、颈部只有毛发；右侧恰好三列，三只动物均为同一只四脚着地全身、四肢垂直撑地、四爪着地齐平、背线水平、每格一只；四格均无任何衣物饰物、无双脚站立或坐立姿态；画面内只有图，没有文字、水印、边框。",
        "最高优先级姿态复查：右侧三列每一只动物都必须四脚着地——正面格两条前爪落地、侧面格四条腿垂直踩地、背面格两条后爪落地，每一格肚子都离开地面；任何一格只要出现双脚站立、后腿立起挺胸、坐在后腿上、前爪离地或垂在胸前，都判定为废图，必须重画成四脚着地。",
    ].join("\n");
}

/** 场景卡缺这些就不出图：陈设没清单、地标缺锚点、灯没起手态，出来必然是空壳一张 */
const SCENE_REQUIRED_LABELS = ["空间类型", "尺度与通道", "陈设清单", "稳定地标", "光源", "时间与起手光态"];

const FIVE_PART_HEADS = ["地标", "布局", "相机活动区", "灯源", "光源"];

/** 模型常把五段写成一段连排（「空间：…。地标：…。灯源：…。」），段名不一定在行首：先按段名断行 */
function splitFivePart(prompt: string): string {
    let text = String(prompt || "").replace(/\r/g, "");
    for (const head of FIVE_PART_HEADS) {
        text = text.replace(new RegExp(`([。；;])\\s*${head}[：:]`, "g"), `$1\n${head}：`);
    }
    return text;
}

/** 只留五段本体：段尾跟着的 20 栏平铺是提取残留，出图词里不要再铺一遍（同一件事说两遍，模型只取其一） */
function fivePartBody(prompt: string): string {
    const text = splitFivePart(prompt);
    const lines = text.split("\n");
    const start = lines.findIndex((line) => /^\s*(?:\d+[.、．]\s*)?空间[：:]/.test(line));
    if (start < 0) return text;
    let end = -1;
    for (let i = start; i < lines.length; i += 1) {
        if (/^\s*(?:\d+[.、．]\s*)?(灯源|光源)[：:]/.test(lines[i])) {
            end = i;
            break;
        }
    }
    return end < 0 ? text : lines.slice(start, end + 1).join("\n").trim();
}

/** 五段母版：空间／地标／布局／相机活动区／灯源。卡上有这套就不必再把 20 栏平铺一遍 */
function isFivePartScene(prompt: string): boolean {
    const text = splitFivePart(prompt);
    return /(^|\n)\s*(?:\d+[.、．]\s*)?空间[：:]/.test(text) && /(^|\n)\s*(?:\d+[.、．]\s*)?(灯源|光源)[：:]/.test(text);
}

/** 机位不进场景图：相机活动区只留在卡上与母版稿里，出图时剥掉这一段 */
// 档案行不进图：相机活动区（机位）、世界方位、观看角度、禁区、人物轴线、眼线、正反拍组。
// 这些是给分镜用的轴线信息，场景图是空镜，写进图只会把模型引去构图而不去搭空间。
const ARCHIVE_LINE = /^\s*(?:\d+[.、．]\s*)?(相机活动区|世界方位|观看角度|禁区|人物轴线|眼线|正反拍组|机位与轴线)[：:]/;

function stripCameraBlock(prompt: string): string {
    return String(prompt || "")
        .split("\n")
        .filter((line) => !ARCHIVE_LINE.test(line))
        .join("\n")
        .trim();
}

/**
 * 场景卡 ① 区动作链物件（未立道具卡、一开始就在场景里的）必须画进场景图（02 表 ① 区 / 07 表门 3）。
 * 新卡已由提取写进五段母版；老卡母版里没写的，出图前从「剧情物状态档案」补进去，
 * 已立道具卡的（行首「已立道具卡：」）不补——同一件东西不许有两个定义级图（03 表五之二）。
 */
function sceneActionLine(entity: StudioEntity, seenText: string): string {
    const items = sceneActionItems(fieldOf(entity, "剧情物状态档案")).filter((item) => !item.carded && !seenText.includes(item.name));
    if (!items.length) return "";
    const parts = items.map((item) => {
        const where = item.place ? `使用前放在${item.place}` : "";
        const state = item.state ? `初始状态：${item.state}` : "";
        return [item.name, where, state].filter(Boolean).join("，");
    });
    return `本场动作链物件（静态空镜初始摆放，必须逐件入画，不许省略或替换）：${parts.join("；")}。`;
}

export function buildEntityImagePrompt(entity: StudioEntity, style: string, look?: string): string {
    // 第一级全片 LOOK（导演风格包）前置，第二级风格与卡片光态在后；冲突时 LOOK 压后者（SKILL §2.18 两级铁律）
    // style 再过一道 LOOK 清洗：老项目里存下的「唯一强调色为围裙油亮棕黄」不重新提取也能剥掉服饰名
    const lookText = String(look || "").trim();
    const styleText = sanitizeLookStyle(style);
    const base = lookText ? `${lookText}\n${styleText}` : styleText;
    if (entity.kind === "character") {
        // 设定参考图不吃 LOOK：白底、中性光，形制与配色只认卡片；动物走动物本体四视图
        return entity.species === "animal" ? buildAnimalSheetPrompt(entity) : buildCharacterSheetPrompt(entity);
    }

    if (entity.kind === "scene") {
        if (entity.promptLocked) {
            // 锁定稿不改字，但空镜硬声明（无人无动物）与①区未立卡的动作链物件仍要补齐——
            // 用户锁的是母版文字，不是允许场景图里自补人物/猫狗或缺铲子/鸡蛋
            const locked = stripSourceLabels(entity.prompt || "");
            const action = sceneActionLine(entity, locked);
            return [SCENE_EMPTY_STAGE, locked, action].filter(Boolean).join("\n");
        }
        const missing = SCENE_REQUIRED_LABELS.filter((label) => !fieldOf(entity, label));
        if (missing.length) {
            throw new Error(`场景卡「${entity.name}」缺字段：${missing.join("、")}。请先回「剧本」页点「提取设定」重提这张卡（陈设要逐件写清位置），再出图。`);
        }
        // 五段母版（空间／地标／布局／相机活动区／灯源）优先：卡上 prompt 已是这套结构就直接成稿，
        // 不再把 20 栏字段平铺一遍——两套同时上，同一件事说两遍，模型只会取其一。
        if (isFivePartScene(entity.prompt)) {
            const body = stripSourceLabels(stripCameraBlock(fivePartBody(entity.prompt)));
            return stripSourceLabels(
                [base, SCENE_FRAMING, SCENE_EMPTY_STAGE, body, sceneActionLine(entity, body), SCENE_HINT_COMMON].filter(Boolean).join("\n"),
            );
        }
        // 老卡（没有五段母版）才按字段分组平铺，保证旧项目还能出图。
        // 段序照《场景模板库》母版五段：空间（含墙地材质）→ 地标 → 布局 → 灯源；
        // 机位与相机活动区是档案栏，不进图。先给坐标与基准墙，再锚地标，最后陈设落位与光。
        const groups: string[][] = [
            ["空间类型", "年代地域", "尺度与通道", "层高墙高", "地面", "基准墙与墙面", "器物与织物材质", "边界与出口", "前中后景"],
            ["稳定地标", "唯一痕迹"],
            ["陈设清单", "陈设秩序"],
            ["光源", "时间与起手光态", "环境染色", "光影锚点句"],
        ];
        // 顺序：风格/LOOK → 一图一机位 → 空镜硬声明 → 卡片自写提示词 → 分组字段 → 渲染约束。
        // 规则句只留渲染约束；设计判据在提取时已落成字段值，此处不再复述。
        const segments = [base, SCENE_FRAMING, SCENE_EMPTY_STAGE];
        if (entity.prompt) segments.push(stripSourceLabels(stripCameraBlock(entity.prompt)));
        for (const group of groups) {
            if (group[0] === "光源") {
                const action = sceneActionLine(entity, segments.join("\n"));
                if (action) segments.push(action);
            }
            for (const label of group) {
                const value = cleanSceneFieldValue(label, fieldOf(entity, label));
                if (value) segments.push(`${label}：${value}`);
            }
        }
        segments.push(SCENE_HINT_COMMON);
        return stripSourceLabels(segments.join("\n"));
    }

    if (entity.promptLocked) return stripSourceLabels(entity.prompt || entity.name);
    const segments = [base, stripSourceLabels(entity.prompt || entity.name)];
    for (const field of entity.fields) {
        const label = String(field.label || "").trim();
        const value = String(field.value || "").trim();
        if (!label || !value) continue;
        if (!PROP_VISUAL_LABELS.has(label)) continue;
        segments.push(`${label}：${value}`);
    }
    segments.push(VIEW_HINT.prop);
    return stripSourceLabels(segments.filter(Boolean).join("，"));
}

export type GeneratedEntityImage = {
    storageKey?: string;
    url: string;
};

export async function generateEntityImage(
    config: AiConfig,
    entity: StudioEntity,
    style: string,
    options?: { signal?: AbortSignal; promptOverride?: string; look?: string },
): Promise<GeneratedEntityImage> {
    // 审核微调：编辑器里临改的整段直接用本次出图；不写回卡片、不改 promptLocked，故不影响以后。
    const override = String(options?.promptOverride || "").trim();
    const prompt = stripSourceLabels(override || buildEntityImagePrompt(entity, style, options?.look));
    const negative =
        entity.kind === "character"
            ? entity.species === "animal"
                ? ANIMAL_SHEET_NEGATIVE
                : CHARACTER_SHEET_NEGATIVE
            : entity.kind === "scene"
              ? SCENE_NEGATIVE
              : entity.kind === "prop"
                ? PROP_NEGATIVE
                : undefined;
    const images = await requestGeneration({ ...config, count: "1" }, prompt, {
        signal: options?.signal,
        ...(negative ? { negative } : {}),
    });
    const first = images[0];
    if (!first?.dataUrl) throw new Error("模型没有返回图片");
    const uploaded = await uploadImage(first.dataUrl);
    return { storageKey: uploaded.storageKey, url: uploaded.url };
}

