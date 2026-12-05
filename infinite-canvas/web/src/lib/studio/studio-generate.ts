// 设定卡出图：复用画布现有图片生成通道，结果存进图片库（storageKey），不把 base64 写进项目存档。
import { requestGeneration } from "@/services/api/image";
import { uploadImage } from "@/services/image-storage";
import type { AiConfig } from "@/stores/use-config-store";
import { CHARACTER_FIELD_LABELS } from "@/lib/studio/skills";
import type { StudioEntity } from "@/types/studio";

const VIEW_HINT: Record<"scene" | "prop", string> = {
    scene: "单幅四分之三全景：16:9、单一机位、一幅连续画面；观察方位取主要空间朝向侧偏约 30 到 45 度，轻抬机位看清地面布局，但不是垂直鸟瞰、不是等轴测、不是剖视；画面里必须交代主要结构、前后纵深、出入口、关键陈设的相对位置；空镜无人、无人影、无倒影人形；雨雾烟尘不得自加。若本卡是同场子图或反打，光影、色温、材质与母图严格统一，不许重打光、不许换色调；反打按顺时针 180 度换算主光方向，不得沿用正打的光向。",
    prop: "静物特写，纯色背景，材质与做旧细节清晰",
};

/** 场景出图只写相机看得见的（手册 8.13 规则①）：接口、相邻关系、环形方位属于档案，进画面就是污染 */
const SCENE_VISUAL_LABELS = new Set<string>([
    "空间类型",
    "场景尺度",
    "房屋朝向",
    "层高墙高",
    "前中后景",
    "透视",
    "地面",
    "边界与出口",
    "通行宽度",
    "陈设清单",
    "陈设起手状态",
    "唯一痕迹",
    "光源类型",
    "光源方位",
    "色温",
    "光比",
    "投影形状落点",
    "时间与天气",
    "起手光态",
    "环境染色",
    "地面材质",
    "墙面材质",
    "器物材质",
    "织物材质",
    "新旧程度",
    "光影锚点句",
    "反打光换算",
    "统一画幅与机位",
]);

export const SCENE_NEGATIVE = [
    "人物",
    "人影",
    "人的倒影",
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
    "自加体积光柱",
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

function fieldOf(entity: StudioEntity, label: string) {
    const hit = entity.fields.find((field) => String(field.label || "").trim() === label);
    return String(hit?.value || "").trim();
}

/** 出图必须有的栏：缺一栏就报错，绝不退回「上装/下装/鞋」这种占位词去硬生成 */
const CHARACTER_REQUIRED_LABELS = [
    "年龄段",
    "显著特征",
    "脸型",
    "发型",
    "身材",
    "上身着装",
    "下身着装",
    "鞋",
];

/** 只进档案、不进画面的栏（性格、心理、关系、手持物） */
const NON_VISUAL_LABELS = new Set<string>([
    "时代基底",
    "国家朝代",
    "物种",
    "族裔",
    "身份职业",
    "随身物件",
    "变装",
    "性格标记",
    "说话方式",
    "动作与记忆点",
    "与主角关系",
]);

export const CHARACTER_LOOK_LABELS = CHARACTER_FIELD_LABELS.filter((label) => !NON_VISUAL_LABELS.has(label));

/**
 * 人物资产图只允许「佩戴类」饰物上身：耳、颈、腕、指、头、身。
 * 手持类（包、箱、袋、杯、瓶、伞、扇、书、食物、镜、钥匙…）一律不进画面——
 * 一旦写进去，模型就会把它画成手里拎着、或者干脆画成几个人各拿一件。
 */
const HELD_ITEM_RE = /(包|箱|袋|杯|瓶|壶|碗|筷|勺|伞|扇|杖|棍|枪|刀|剑|书|函|信|纸|笔|镜|盘|钥|烟|灯|花|菜|蛋|食|酒|茶|水|药|钱|币|票|牌|符)/;
const WORN_ACCESSORY_RE = /(耳|项链|颈|腕|手镯|镯|戒指|指|胸针|别针|领|帽|巾|围|发|簪|钗|饰|坠|佩|带|扣|镜框|眼镜)/;

function wornAccessories(entity: StudioEntity) {
    const raw = fieldOf(entity, "配饰");
    if (!raw) return "";
    const items = raw
        .split(/[，,、;；\/]/)
        .map((item) => item.trim())
        .filter(Boolean)
        .filter((item) => !HELD_ITEM_RE.test(item) || WORN_ACCESSORY_RE.test(item));
    return items.join("、");
}

/**
 * 人物四视图拼版：横向 16:9，左侧 2/3 头肩特写，右侧 1/3 三列（无头正 / 无头侧 / 带头后）。
 * 版式与负面词照《资产卡四卡型》3·0 定型，不要改结构。
 */
function buildCharacterSheetPrompt(entity: StudioEntity, style: string): string {
    const missing = CHARACTER_REQUIRED_LABELS.filter((label) => !fieldOf(entity, label));
    if (missing.length) {
        throw new Error(
            `人物卡「${entity.name}」缺字段：${missing.join("、")}。请先回「剧本」页点「提取设定」，按新字段重提这张卡（label 要一字不差），再出图。`,
        );
    }
    const subject =
        [
            fieldOf(entity, "年龄段") || fieldOf(entity, "年龄"),
            fieldOf(entity, "性别"),
            fieldOf(entity, "类型基底"),
            fieldOf(entity, "显著特征"),
            fieldOf(entity, "脸型"),
            fieldOf(entity, "发型"),
            fieldOf(entity, "身材"),
            fieldOf(entity, "头身比") ? `头身比 ${fieldOf(entity, "头身比")}` : "",
        ]
            .filter(Boolean)
            .join("，") || entity.prompt || entity.name;
    const top = fieldOf(entity, "上身着装");
    const bottom = fieldOf(entity, "下身着装");
    const shoes = fieldOf(entity, "鞋");
    const hair = fieldOf(entity, "发型") || "发型";
    const outfit = [top || "上装", bottom || "下装", shoes || "鞋"].join("，");
    const extras = wornAccessories(entity);

    return [
        "横向 16:9 角色概念设定图，直接排版在单一、连续、绝对纯平的 #FFFFFF 白色画布上，左侧主视觉和右侧三视图共用同一个白色底面，不是多张剪影卡片，不是灰色海报区域，不是摄影棚或三维空间；所有非人物区域及人物之间的间隙必须保持同一个纯白颜色，不出现灰色块、灰白渐变、亮度差、灯光染色、地面阴影、人物投影或背景阴影。",
        "画面布局固定：左侧约 2/3 区域只有一幅正面脸部特写；右侧约 1/3 区域严格分成三列，从左到右依次为无头部正视图、无头部侧视图、带完整头部的后视图，右侧只有三个身体，每列恰好一个，绝对没有第四列、第二个正面、重复人物或额外立绘。",
        `左侧约 2/3 区域是一张大幅正面脸部特写，即头肩特写，采用中长焦人像镜头的平视对称构图，画面上缘完整保留整个头顶，下缘裁切在肩膀略下方、胸口以上，人物面部占据左侧区域约 70% 以上面积，五官放大、清晰锐利，绝对不是半身像、不是全身像、不是远景、不是小头像；${subject}，中性无表情，皮肤健康、真实毛孔与细腻肤质，睫毛与眉毛发丝清晰，整个发型完整在画面内，身穿${outfit}${extras ? `，${extras}` : ""}。`,
        `右列一、无头部正视图：只绘制衣领以下的完整真人身体与服装，头部、脸、头发都不存在，衣领以上直接是空白纯白背景，双肩、完整躯干、双臂和整个下半身完整可见，肩线平直，双臂自然垂于身体两侧，袖口在手腕处自然分开，露出完整双手，双手必须是真实自然、暖调偏白的东亚人类肤色，五指完整、比例自然，手指放松修长，指甲短而干净，不是白色模型手、不是假手、不是手套；完整展示${top || "上装"}正面、${bottom || "下装"}正面、${shoes || "鞋"}正面。本列只有一个身体，人物外区域保持纯平 #FFFFFF。`,
        `右列二、无头部侧视图：只绘制衣领以下的完整真人身体与服装，头部、脸、头发都不存在，衣领以上直接是空白纯白背景，肩膀高度和脚底高度与左右两列严格相同，完整展示${top || "上装"}侧面轮廓与垂坠、${bottom || "下装"}侧面、${shoes || "鞋"}侧面，近侧手臂自然下垂，袖口在手腕处分开，露出完整的近侧真人手部，远侧手按真实侧面透视自然被身体和衣袖部分遮挡，皮肤为自然暖调真人肤色，不是白色假手。本列只有一个身体，人物外区域保持纯平 #FFFFFF。`,
        `右列三、带完整头部的后视图：从背后展示同一人物的完整全身，包括完整头部和${hair}的脑后自然层次、颈后碎发等全部头部元素，位置、造型和配色与左侧主视觉一致，肩膀作为三列的对齐基准，重点展示${top || "上装"}背面、${bottom || "下装"}后部、${shoes || "鞋"}后跟，双手从两侧袖口下方自然露出，皮肤为真实暖调人手肤色，五指完整自然，不出现白色模型手。本列只有一个身体，脚底与正视图、侧视图严格齐平，人物外区域保持纯平 #FFFFFF。`,
        `统一视觉：${style}，现代真人写实，照片级质感，细腻 35mm 胶片颗粒，真实肤质与自然光影；左侧脸部特写使用均匀柔和的正面补光，五官立体、皮肤细节清晰，灯光只作用于人物本身，绝不照亮、染色或改变白色背景；所有可见皮肤均为自然暖调的真人肤色，双手必须呈现自然皮肤、真实指节和指甲；人物与白色背景稳定分离，人物轮廓外无灰色光晕、灰色描边或灰度残留；整图不做调色、渐变映射、暗角或景深。`,
        "双手空着：除了戴在耳、颈、腕、指、头上的饰物，人物手里不拿任何东西，不出现文件袋、公文箱、手包、茶杯、酒瓶、雨伞、书、放大镜、食物、工具等手持道具；四格里每一双手都自然下垂或自然放松，掌心空、指间空。",
        "不要出现：背景灰块、左右背景色温不一致、人物投影、灰色光晕、左侧被画成半身或全身、头顶或下巴被裁、右侧出现两个人或第四列、无头视图出现头脸脖子或断颈、白色假手或手套、后视图缺头顶、三列肩线不齐、手持道具、文字水印边框。",
    ].join("\n");
}

/** 场景卡缺这些就不出图：陈设没清单、灯没起手态，出来必然是空壳一张 */
const SCENE_REQUIRED_LABELS = ["空间类型", "陈设清单", "光源类型", "起手光态", "时间与天气"];

export function buildEntityImagePrompt(entity: StudioEntity, style: string): string {
    if (entity.kind === "character") return buildCharacterSheetPrompt(entity, style);

    if (entity.kind === "scene") {
        const missing = SCENE_REQUIRED_LABELS.filter((label) => !fieldOf(entity, label));
        if (missing.length) {
            throw new Error(`场景卡「${entity.name}」缺字段：${missing.join("、")}。请先回「剧本」页点「提取设定」重提这张卡（陈设要逐件写清位置／朝向／状态），再出图。`);
        }
        const segments = [style];
        if (entity.prompt) segments.push(entity.prompt);
        for (const field of entity.fields) {
            const label = String(field.label || "").trim();
            const value = String(field.value || "").trim();
            if (!label || !value) continue;
            if (!SCENE_VISUAL_LABELS.has(label)) continue;
            segments.push(`${label}：${value}`);
        }
        segments.push(VIEW_HINT.scene);
        return segments.join("\n");
    }

    const segments = [style, entity.prompt || entity.name];
    for (const field of entity.fields) {
        if (field.label && field.value) segments.push(`${field.label}：${field.value}`);
    }
    segments.push(VIEW_HINT.prop);
    return segments.filter(Boolean).join("，");
}

export type GeneratedEntityImage = {
    storageKey?: string;
    url: string;
};

export async function generateEntityImage(config: AiConfig, entity: StudioEntity, style: string, options?: { signal?: AbortSignal }): Promise<GeneratedEntityImage> {
    const prompt = buildEntityImagePrompt(entity, style);
    const negative = entity.kind === "character" ? CHARACTER_SHEET_NEGATIVE : entity.kind === "scene" ? SCENE_NEGATIVE : undefined;
    const images = await requestGeneration({ ...config, count: "1" }, prompt, {
        signal: options?.signal,
        ...(negative ? { negative } : {}),
    });
    const first = images[0];
    if (!first?.dataUrl) throw new Error("模型没有返回图片");
    const uploaded = await uploadImage(first.dataUrl);
    return { storageKey: uploaded.storageKey, url: uploaded.url };
}
