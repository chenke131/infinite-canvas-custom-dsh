// 编号表：一段里「第几号 Subject / Picture 是谁」的唯一裁决处。
// 排镜、出词、送画布、直出全部读这里，谁都不许自己再排一遍顺序。
import type { StudioEntity, StudioShot } from "@/types/studio";

/**
 * 本段要用哪些卡、按什么顺序：以正文 subject_definitions 的 <Subject N> / <Picture N> 号序为准。
 * 号同即卡同（卡上的编号标签来自 3 资产提取），不再按「场景必须第 1 位」重排。
 */
/**
 * 这一段到底是哪张场景卡。
 * 不能只信 shot.sceneId：那是剧本切场（scenes）的 id，和资产卡（entities）的 id 不是一套；
 * 也不能只信 shot.entityIds：资产卡被重提/重建后旧 id 会失效，场景卡就从段上掉了。
 * 顺序：同 id → 名字出现在标题/正文/分镜表 → 唯一一张场景卡 → 第一张场景卡。
 */
export function resolveSceneEntity(
    shot: Pick<StudioShot, "sceneId" | "sceneIndex" | "text" | "board" | "title" | "entityNames">,
    entities: StudioEntity[],
) {
    const scenes = entities.filter((entity) => entity.kind === "scene");
    if (!scenes.length) return undefined;
    const byId = shot.sceneId ? scenes.find((entity) => entity.id === shot.sceneId) : undefined;
    if (byId) return byId;
    const hay = [shot.title, shot.text, shot.board, ...(shot.entityNames || [])].filter(Boolean).join("\n").toLowerCase();
    if (hay) {
        const byName = scenes.find((entity) =>
            [entity.name, ...(entity.aliases || [])]
                .map((name) => String(name || "").trim().toLowerCase())
                .filter((name) => name.length >= 2)
                .some((name) => hay.includes(name)),
        );
        if (byName) return byName;
    }
    return scenes[0];
}

export function pickEntities(shot: StudioShot, entities: StudioEntity[]) {
    const names = new Set((shot.entityNames || []).map((name) => name.replace(/\s+/g, "")));
    // 不光认 entityNames（排镜段表给的名单会过时/漏人）：名字出现在标题、正文、分镜表里的卡也算本段要用
    const hay = [shot.title, shot.text, shot.board, shot.sourceText].filter(Boolean).join("\n").toLowerCase();
    const hits = entities.filter((entity) => {
        if (entity.kind === "scene") return false;
        const candidates = [entity.name, ...(entity.aliases || [])]
            .map((name) => String(name || "").trim())
            .filter(Boolean);
        return candidates.some((raw) => {
            const name = raw.replace(/\s+/g, "");
            if (names.has(name) || [...names].some((item) => item.includes(name) || name.includes(item))) return true;
            return raw.length >= 2 && hay.includes(raw.toLowerCase());
        });
    });
    const scene = resolveSceneEntity(shot, entities);
    const picked = hits.length ? [...hits] : entities.filter((entity) => entity.kind !== "scene").slice(0, 8);
    if (scene && !picked.some((entity) => entity.id === scene.id)) picked.unshift(scene);
    const sceneAt = picked.findIndex((entity) => entity.kind === "scene");
    if (sceneAt > 0) picked.unshift(picked.splice(sceneAt, 1)[0]);
    return picked;
}

/** 编号表文本：排镜和出词共用同一份 */
export function rosterLine(cards: StudioEntity[]) {
    return cards
        .map((card, index) => {
            const kind = card.kind === "scene" ? "场景" : card.kind === "character" ? "人物" : "道具";
            return `<Picture ${index + 1}> ${card.name}（${kind}）`;
        })
        .join(" / ");
}

/** 卡名/别名归一：小写、去空白与标点，便于在正文行里做包含匹配 */
function normalizeCardName(raw: string): string {
    return String(raw || "")
        .toLowerCase()
        .replace(/[\s'"‘’“”()（）·,.:：!！?？\-]/g, "");
}

function cardNameList(card: StudioEntity): string[] {
    return [card.name, ...(card.aliases || [])]
        .map(normalizeCardName)
        .filter((name) => name.length >= 2);
}

/** 一行定义里是否出现某张卡的名字或别名（归一后双向包含） */
function lineHitsCard(line: string, card: StudioEntity): boolean {
    const hay = line.toLowerCase().replace(/\s+/g, "");
    return cardNameList(card).some((name) => hay.includes(name));
}

/** 从文本里抽某类标签的编号集合（<Subject N> / <Picture N> / <Audio N>） */
function tagNumbers(text: string, tag: "Subject" | "Picture" | "Audio"): number[] {
    return [...String(text || "").matchAll(new RegExp(`<${tag}\\s+(\\d+)>`, "g"))].map((m) => Number(m[1]));
}

/**
 * 正文行 ↔ 卡片按资产编号对号。
 * 编译器产出的 subject_definitions 是英文正文，卡名/别名是中文（或反过来），名字对不上时
 * 以 3 资产提取写进卡上的 <Subject N> / <Picture N> 标签为准：编译要求沿用已有编号，号同即卡同。
 */
function lineHitsCardNumber(line: string, card: StudioEntity): boolean {
    const src = String(card.sourceText || "");
    if (!src) return false;
    const cardSubjects = new Set(tagNumbers(src, "Subject"));
    const cardPictures = new Set(tagNumbers(src, "Picture"));
    const lineSubjects = tagNumbers(line, "Subject");
    const linePictures = tagNumbers(line, "Picture");
    const sameSubject = lineSubjects.some((n) => n > 0 && cardSubjects.has(n));
    const samePicture = linePictures.some((n) => n > 0 && cardPictures.has(n));
    return sameSubject || samePicture;
}

/** 解析 subject_definitions 块里的 <Subject N> 行；没有块头时退回全文按行扫 */
function subjectLines(prompt: string): { line: string; no: number }[] {
    const text = String(prompt || "").replace(/\\n|\/n/g, "\n");
    const start = text.search(/subject_definitions\s*[:：]/i);
    const rest = start >= 0 ? text.slice(start).replace(/^subject_definitions\s*[:：]/i, "") : text;
    const endAt = rest.search(/\n\s*summary\s*[:：]/i);
    const block = endAt >= 0 ? rest.slice(0, endAt) : rest;
    return block
        .split("\n")
        .map((line) => line.trim())
        .map((line) => ({ line, no: Number(/^<Subject\s+(\d+)>/.exec(line)?.[1] || 0) }))
        .filter((item) => item.no > 0)
        .sort((a, b) => a.no - b.no);
}

/** 一号主体对号结果：matched=false 表示正文行里没点到任何一张同类卡 */
export type SubjectMatch = {
    no: number;
    line: string;
    entity: StudioEntity | null;
    matched: boolean;
    /** 本次可参与对号的同类候选卡（用于报错时列出可选） */
    candidates: StudioEntity[];
};

/**
 * 正文 → 卡片对号（不静默顶位）。
 * 场景槽（LOCATION）全库通常只有一张，名字对不上时回给第一张场景卡是安全的；
 * 人物/道具槽对不上就留空，由闸门报错回手动绑卡，绝不拿库内第一张同类卡顶上——
 * 那正是「正文写老人、图挂壮汉」的原始成因。
 */
export function promptSubjectCardMatches(
    prompt: string,
    entities: StudioEntity[],
    shot?: Pick<StudioShot, "cardIdsBySlot">,
): SubjectMatch[] {
    const lines = subjectLines(prompt);
    if (!lines.length) return [];

    // 外部导入的已跑通提示词：段与段之间同一 <Subject N> 可能指不同资产，
    // 用导入时按【挂图】锁定的槽位表直接对号，不走全局名字/编号猜测。
    if (shot?.cardIdsBySlot?.length) {
        const byId = new Map(entities.map((entity) => [entity.id, entity]));
        return lines.map(({ line, no }, index) => {
            const entity = byId.get(shot.cardIdsBySlot?.[index] || "") ?? null;
            return { no, line, entity, matched: Boolean(entity), candidates: entity ? [entity] : [] };
        });
    }

    const used = new Set<string>();
    const matches: SubjectMatch[] = [];
    for (const { line, no } of lines) {
        const isLocation = /is the (location|scene)\b/i.test(line) || /\blocation\b/i.test(line);
        // 候选池不做「场景/人物」预分：定义行措辞由模型自由写（<Subject 4> 明明绑场景卡
        // 却被写成人物行），先按措辞剔掉场景卡就会把该号唯一的卡滤没，误报「库里没有同类卡」。
        const pool = entities.filter((entity) => !used.has(entity.id));
        // 编号是唯一裁决：卡上的 <Subject N>/<Picture N> 标签优先于名字；没标签的旧卡再按名字/别名认
        const hit =
            pool.find((entity) => lineHitsCardNumber(line, entity)) ??
            pool.find((entity) => lineHitsCard(line, entity));
        let entity = hit ?? null;
        // 只有明确写成 location/scene 且编号与名字都没点中时，才退回第一张未用的场景卡
        if (!entity && isLocation) entity = pool.find((card) => card.kind === "scene") ?? null;
        if (entity) used.add(entity.id);
        matches.push({ no, line, entity, matched: Boolean(entity), candidates: pool });
    }
    return matches;
}

/**
 * 正文 → 卡片 id 的有序映射（导入/校验用）。
 * 按 subject_definitions 的 <Subject N> 行序给出，对不上的位置留空字符串占位，
 * 绝不允许"跳过"——跳过会让后面所有号往前串一位，这就是资产图错位的原始成因。
 */
export function matchSubjects(prompt: string, entities: StudioEntity[]) {
    return promptSubjectCardMatches(prompt, entities).map((match) => match.entity?.id || "");
}

/**
 * 资产编号表：编译步骤（5 格式编译）的唯一权威参考清单。
 * 编号、种类直接取自「3 资产提取」写进设定卡 sourceText 的 <Subject N>/<Picture N> 标签，
 * 与卡一一对应；表外人物/物件不得占号。
 */
export function assetRosterText(entities: StudioEntity[]): string {
    const rows = entities
        .map((card) => {
            const src = String(card.sourceText || "");
            const subject = tagNumbers(src, "Subject")[0];
            if (!subject) return null;
            const picture = tagNumbers(src, "Picture")[0];
            const audio = tagNumbers(src, "Audio")[0];
            const kind =
                card.kind === "scene"
                    ? "scene 场景卡（定义行必须写成 the location/scene，绝不能写成人物或塞进人物动作）"
                    : card.kind === "character"
                      ? `character${card.species ? `/${card.species}` : ""}`
                      : "prop";
            return {
                subject,
                line: `<Subject ${subject}>${picture ? ` / <Picture ${picture}>` : ""}${audio ? ` / <Audio ${audio}>` : ""} | ${kind} | ${card.name}`,
            };
        })
        .filter((row): row is { subject: number; line: string } => Boolean(row))
        .sort((a, b) => a.subject - b.subject);
    if (!rows.length) return "";
    return [
        "【资产编号表 · 唯一权威（来自已建设定卡，编号与种类不得改动）】",
        ...rows.map((row) => row.line),
        "规则：<Subject N> / <Picture N> 只能取自上表且号=卡；scene 号的 subject_definitions 定义行写场景本身（如 the location / the living room and entryway…），拍人时把 <Subject 场景号> 当空间来源写，绝不把该号定义成人物；表外角色（如主人这类没建卡的）只写动作与外形文字，严禁写 <Subject N>/<Picture N>、严禁占用或顶替任何号；正文里不要在每个 <Subject N> 后都套 from <Picture N>，只有该号确实有对应图时才写。",
    ].join("\n");
}

/**
 * 正文 subject_definitions 里实际写出来的号序（<Subject 1>…<Subject N> 各是谁）。
 * 资产图必须照正文里的号序传：<Subject N> 对 <Picture N> 是同一号，
 * 只按 entityIds 旧顺序排，正文里号和卡一换位，参考图就整段错配。
 * 对不上的槽位不进结果（不顶位），未命中项由 shotEntityMatchIssues 报出来。
 */
export function promptSubjectCards(
    prompt: string,
    entities: StudioEntity[],
    shot?: Pick<StudioShot, "cardIdsBySlot">,
): StudioEntity[] {
    return promptSubjectCardMatches(prompt, entities, shot)
        .filter((match) => match.entity)
        .map((match) => match.entity as StudioEntity);
}

/** 按本段槽位读取音色：外部导入段优先用【挂音】锁定的音色，其余沿用卡片自带音色 */
export function shotVoiceKeys(shot: StudioShot, entities: StudioEntity[]): (string | undefined)[] {
    const ordered = orderedShotEntities(shot, entities);
    return ordered.map((entity, index) => {
        const key = shot.voiceKeys?.[index];
        return key !== undefined ? key : entity.voiceKey;
    });
}

/**
 * 本段对号问题清单：哪一号主体对不上哪类候选卡。
 * 直出 / 送画布前在这里拦住，避免错配参考图一路带到出片。
 */
export function shotEntityMatchIssues(shot: StudioShot, entities: StudioEntity[]): string[] {
    const matches = promptSubjectCardMatches(shot.text || "", entities, shot);
    const issues: string[] = [];
    for (const match of matches) {
        if (match.matched) continue;
        // 已跑通的导入段：没有【挂图】卡槽位的 <Subject N> 是纯文字主体（如龙套老大爷），按原文保留，不当错配
        if (shot.preservePrompt && shot.cardIdsBySlot?.length) continue;
        const candidates = match.candidates.map((card) => card.name).join("、") || "（库里没有同类卡）";
        const excerpt = match.line.length > 80 ? `${match.line.slice(0, 80)}…` : match.line;
        issues.push(
            `<Subject ${match.no}> 这一号在正文里对不上任何设定卡：定义行没出现卡名或别名（${excerpt}）。候选卡：${candidates}。回设定页给对应卡片补英文/拼音别名，或在本段手动绑参考卡——系统不再拿别的人物卡静默顶位。`,
        );
    }
    return issues;
}

/** 按编号表把卡排成图序：场景在前，其余照 entityIds；旧段的错序也在这里被纠回来 */
export function orderedShotEntities(shot: StudioShot, entities: StudioEntity[]) {
    const byId = new Map(entities.map((entity) => [entity.id, entity]));
    const ordered: StudioEntity[] = [];
    for (const id of shot.entityIds || []) {
        const entity = byId.get(id);
        if (entity && !ordered.includes(entity)) ordered.push(entity);
    }
    if (!ordered.length) {
        for (const name of shot.entityNames || []) {
            const entity = entities.find((item) => item.name === name || (item.aliases || []).includes(name));
            if (entity && !ordered.includes(entity)) ordered.push(entity);
        }
    }
    // H3 硬规范：<Subject 1> / <Picture 1> 永远是场景。
    // entityIds 可能残留旧 id / 缺场景（资产卡重提后场景卡从段上掉了），统一用 resolveSceneEntity 兜底把场景顶回第一位。
    if (!ordered.some((entity) => entity.kind === "scene")) {
        const scene = resolveSceneEntity(shot, entities);
        if (scene) ordered.unshift(scene);
    }
    const sceneAt = ordered.findIndex((entity) => entity.kind === "scene");
    if (sceneAt > 0) ordered.unshift(ordered.splice(sceneAt, 1)[0]);

    // 有正文时，以正文里 <Subject N> 的真实号序为准（参考图号 = 正文 Subject 号，一格都不能错）。
    // entityIds 里多出来、正文没写到的卡接在后面，留给对号闸门拦。
    // 正文已经占了人物号时，旧 entityIds 里残留、又对不上任何 Subject 号的人物卡是失效旧绑卡，
    // 不再兜底挂上——否则重建资产后旧 id 残留，会把错的人物参考图又带回本段。
    const fromPrompt = promptSubjectCards(shot.text, entities, shot);
    if (fromPrompt.length) {
        // 正文写了几号主体就挂几张卡，顺序照正文的号序（=<Picture N> 的号序）。
        // 正文没写到的场景卡不再硬挂、也不再把场景顶到第 1 位：新模板里场景图走首帧槽位，
        // 不强制占 1 号；硬顶会把正文 <Picture 1> 对到场景卡上，四张参考图整段错位。
        const bodyDefinesPeople = fromPrompt.some((entity) => entity.kind !== "scene");
        const merged = [...fromPrompt];
        for (const entity of ordered) {
            if (merged.includes(entity)) continue;
            if (entity.kind === "scene" || bodyDefinesPeople) continue;
            merged.push(entity);
        }
        return merged;
    }
    return ordered;
}
