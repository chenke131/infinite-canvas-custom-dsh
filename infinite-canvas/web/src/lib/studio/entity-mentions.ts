// 设定卡 @引用：提示词里只存 `@名称` 这个短标记，生成那一刻才展开成卡片当前内容。
// 这样改一次卡片，所有引用它的镜头下一次生成就同步，不需要回头改 39 段提示词。
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { STUDIO_ENTITY_KIND_LABEL, type StudioEntity } from "@/types/studio";

export type EntityMentionResult = {
    /** 展开后的提示词 */
    text: string;
    /** 本次实际用到的实体 */
    used: StudioEntity[];
    /** 写了 @ 但找不到对应卡片的名称 */
    unresolved: string[];
};

export type EntityPromptResult = EntityMentionResult & {
    /** 没写 @，但正文里直接提到了名字，被自动追加到末尾的实体 */
    auto: StudioEntity[];
};

export type EntityPromptOptions = {
    /** 是否开启「正文提到名字就自动带上设定」，默认开 */
    auto?: boolean;
};

// 名称里允许出现的字符：中英文数字与少量连接符，遇到空白、标点即结束。
const MENTION_TOKEN = /@([^\s@,，。；;：:、()（）[\]【】{}<>《》"'“”‘’!！?？/\\|]{1,24})/g;

/** @ 标记不能含空格，比较与生成标记时统一去掉空白 */
function normalizeMentionName(name: string) {
    return String(name || "").replace(/\s+/g, "").trim();
}

export function mentionLabelOf(entity: StudioEntity) {
    return `@${normalizeMentionName(entity.name)}`;
}

/** 卡片能被认出来的所有名字：主名 + 别名（别名用来对上英文提示词里的 Mother、父亲 之类） */
export function entityMentionNames(entity: StudioEntity): string[] {
    const list = [entity.name, ...(entity.aliases || [])].map((item) => String(item || "").trim()).filter(Boolean);
    return Array.from(new Set(list));
}

const LATIN_NAME = /^[A-Za-z0-9][A-Za-z0-9 .'’_-]*$/;

const LATIN_LETTER = /[A-Za-z]/;

/**
 * 别名里有没有拉丁字母写法（英文名／拼音）。
 * 下游出词正文是英文，人物/场景只能靠拉丁别名把 <Subject N> 对回卡片；
 * 纯中文别名在英文定义行里一个字符都对不上，送画布会被身份闸拦住。
 */
export function hasLatinAlias(aliases: Array<string | undefined | null>): boolean {
    return (aliases || []).some((item) => LATIN_LETTER.test(String(item || "")));
}

function escapeRegExp(value: string) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 正文里是否提到这个名字：英文按整词匹配（避免 Ann 命中 Anna），中文按包含匹配并忽略空格差异 */
function textHasName(text: string, name: string) {
    const raw = String(name || "").trim();
    if (!raw) return false;
    if (LATIN_NAME.test(raw)) {
        const body = raw.split(/\s+/).map(escapeRegExp).join("\\s+");
        return new RegExp(`(^|[^A-Za-z0-9_])${body}([^A-Za-z0-9_]|$)`, "i").test(text);
    }
    if (text.includes(raw)) return true;
    return text.replace(/\s+/g, "").includes(raw.replace(/\s+/g, ""));
}

/**
 * 纯工序/台账栏：记的是「这段出现在哪、成套图齐不齐」，不是画面事实。
 * @ 展开时带进生成提示词只会挤掉真正的描述（H3 会把它当画面内容读）。
 * 「剧情物状态档案」是 02 表 ① 区「被使用的」——动作链物件的初始位置与状态，属于画面事实，必须带出去，
 * 否则视频生成阶段 H3 不知道铲子、鸡蛋、面糊盆一开始放在哪，只能随机现造。
 */
const ARCHIVE_ONLY_LABELS = new Set(["出现段落", "成套图档案", "色彩纪律"]);

/** 卡片展开成的提示词块：类型 + 名称 + 提示词 + 结构化字段（台账栏不进） */
export function entityMentionBlock(entity: StudioEntity) {
    const parts = [entity.prompt.trim() || entity.name];
    const fields = entity.fields
        .filter((field) => field.label.trim() && field.value.trim() && !ARCHIVE_ONLY_LABELS.has(field.label.trim()))
        .map((field) => `${field.label.trim()}：${field.value.trim()}`);
    if (fields.length) parts.push(fields.join("；"));
    return `【${STUDIO_ENTITY_KIND_LABEL[entity.kind]}·${entity.name}】${parts.join("；")}`;
}

const ENTITY_BLOCK_RE = /\n*【(人物|场景|道具)·/;

/**
 * 把误混进正文的卡片块（【人物·阿星】…）切掉。
 * 卡片块只该在「显式 @」那一刻临时拼上，绝不能存进正文：
 * 一旦存进去，它就会被复制到画布节点、直出请求、下一段出词里，H3 收到的提示词一半是资料卡，
 * 还会覆盖正文的人物设定——正文写 small and stooped 的老头，末尾的【人物·壮汉】把画面改成了壮汉。
 * 只在正文本身成立（六段式或韦斯 SCENE CONTEXT 骨架）时才切，避免误伤本来就有【】的文本。
 */
export function stripEntityBlocks(text: string): string {
    const raw = String(text || "");
    const hit = raw.search(ENTITY_BLOCK_RE);
    if (hit < 0) return raw;
    const head = raw.slice(0, hit).trimEnd();
    if (head.length < 200) return raw;
    if (!/(subject_definitions|detailed_description|overall_soundscape|SCENE CONTEXT|LOCATION MAP|ACTIVE REFERENCES|ACTION TIMING)/i.test(head)) return raw;
    return head;
}

/** 把提示词里的 @名称 换成卡片当前内容。找不到的 @ 原样保留，交给用户自己判断。 */export function expandEntityMentions(prompt: string, entities: StudioEntity[]): EntityMentionResult {
    const source = String(prompt || "");
    if (!source || !entities.length) return { text: source, used: [], unresolved: [] };

    // 长名优先，避免「母亲」把「母亲大人」吃掉；比较键统一去空白
    const byName = new Map<string, StudioEntity>();
    for (const entity of [...entities].sort((a, b) => b.name.length - a.name.length)) {
        const key = normalizeMentionName(entity.name);
        if (key) byName.set(key, entity);
    }

    const used: StudioEntity[] = [];
    const unresolved: string[] = [];
    const text = source.replace(MENTION_TOKEN, (raw, name: string) => {
        const hit = byName.get(name);
        if (!hit) {
            if (!unresolved.includes(name)) unresolved.push(name);
            return raw;
        }
        if (!used.some((item) => item.id === hit.id)) used.push(hit);
        return entityMentionBlock(hit);
    });

    return { text, used, unresolved };
}

/**
 * 生成时真正调用的入口：
 * 1) 显式写的 `@名称` 原地展开成卡片内容（你要它就摆在这儿）；
 * 2) 正文里直接提到的名字（「母亲站在门口」），不打断语序，把卡片内容追加到提示词末尾。
 */
export function resolveEntityPrompt(prompt: string, entities: StudioEntity[], options?: EntityPromptOptions): EntityPromptResult {
    const base = expandEntityMentions(prompt, entities);
    if (options?.auto === false || !entities.length) return { ...base, auto: [] };

    // 扫正文时把 @名称 抹掉，避免同一张卡既原地展开又追加一次
    const scanText = String(prompt || "").replace(MENTION_TOKEN, " ");
    const hits: Array<{ entity: StudioEntity; name: string }> = [];
    for (const entity of entities) {
        if (base.used.some((item) => item.id === entity.id)) continue;
        const name = entityMentionNames(entity).find((candidate) => textHasName(scanText, candidate));
        if (name) hits.push({ entity, name });
    }
    // 「母亲」与「母亲大人」同时命中时只留长的那个
    const auto = hits
        .filter((hit) => !hits.some((other) => other.entity.id !== hit.entity.id && other.name.length > hit.name.length && other.name.includes(hit.name)))
        .map((hit) => hit.entity)
        .filter((entity) => !base.text.includes(entityMentionBlock(entity)));

    if (!auto.length) return { ...base, auto: [] };
    const appended = auto.map(entityMentionBlock).join("；");
    return { ...base, text: `${base.text.trim()}\n\n${appended}`, auto };
}

/** 供提示词输入框的 @ 菜单使用：把设定卡包装成可选条目（label 即 @名称）。 */
export function buildEntityMentionReferences(entities: StudioEntity[], thumbs?: Record<string, string>): CanvasResourceReference[] {
    return entities.map((entity) => ({
        id: `studio:${entity.id}`,
        nodeId: `studio:${entity.id}`,
        kind: "text" as const,
        label: mentionLabelOf(entity),
        title: `${STUDIO_ENTITY_KIND_LABEL[entity.kind]}·${entity.name}`,
        text: entityMentionBlock(entity),
        // 有主图时 @ 菜单直接显示缩略图，没有则退回类型图标
        previewUrl: thumbs?.[entity.id],
        active: true,
    }));
}
