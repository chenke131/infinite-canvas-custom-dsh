// 编号表：一段里「第几号 Subject / Picture 是谁」的唯一裁决处。
// 排镜、出词、送画布、直出全部读这里，谁都不许自己再排一遍顺序。
import type { StudioEntity, StudioShot } from "@/types/studio";

/**
 * 本段要用哪些卡、按什么顺序。
 * 规则只有一条：场景永远第 1 位（H3 硬规范 <Subject 1> / <Picture 1> 是 LOCATION）。
 * 其余保持卡列表里的相对顺序——这是出词时写进正文的号，也是后面存 entityIds 的号。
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

/** 解析 subject_definitions 块里的 <Subject N> 行 */
function subjectLines(prompt: string): { line: string; no: number }[] {
    const text = String(prompt || "").replace(/\\n|\/n/g, "\n");
    const start = text.search(/subject_definitions\s*[:：]/i);
    if (start < 0) return [];
    const rest = text.slice(start).replace(/^subject_definitions\s*[:：]/i, "");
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
export function promptSubjectCardMatches(prompt: string, entities: StudioEntity[]): SubjectMatch[] {
    const lines = subjectLines(prompt);
    if (!lines.length) return [];

    const used = new Set<string>();
    const matches: SubjectMatch[] = [];
    for (const { line, no } of lines) {
        const isLocation = /is the (location|scene)\b/i.test(line) || /\blocation\b/i.test(line);
        const pool = entities.filter(
            (entity) => !used.has(entity.id) && (isLocation ? entity.kind === "scene" : entity.kind !== "scene"),
        );
        const hit = pool.find((entity) => lineHitsCard(line, entity));
        let entity = hit ?? null;
        if (!entity && isLocation) entity = pool[0] ?? null;
        if (entity) used.add(entity.id);
        matches.push({ no, line, entity, matched: Boolean(entity), candidates: pool });
    }
    return matches;
}

/**
 * 正文 → 卡片 id 的有序映射（兜底/校验用；出词写回已改为直接存编号表，不再走这里）。
 * 必须按正文里 <Subject N> 的行序扫，N 就是下标（1 起）；对不上的位置留空字符串占位，
 * 绝不允许"跳过"——跳过会让后面所有号往前串一位，这就是资产图错位的原始成因。
 * 人物槽对不上不再按类型兜底抓第一张卡，留空交给闸门报错。
 */
export function matchSubjects(prompt: string, entities: StudioEntity[]) {
    const head = prompt.slice(0, Math.max(prompt.indexOf("summary:"), 0) || prompt.length);
    const lines = head
        .split("\n")
        .map((line) => line.trim())
        .map((line) => ({ line, no: Number(/^<Subject (\d+)>/.exec(line)?.[1] || 0) }))
        .filter((item) => item.no > 0)
        .sort((a, b) => a.no - b.no);
    if (!lines.length) return [];

    const used = new Set<string>();
    const ordered: string[] = [];
    for (const { line } of lines) {
        const isScene = /is the location/i.test(line);
        const pool = entities.filter((entity) => !used.has(entity.id) && (isScene ? entity.kind === "scene" : entity.kind !== "scene"));
        const hit = pool.find((entity) => lineHitsCard(line, entity));
        let entity = hit ?? null;
        if (!entity && isScene) entity = pool[0] ?? null;
        if (entity) {
            used.add(entity.id);
            ordered.push(entity.id);
        } else {
            ordered.push("");
        }
    }
    return ordered;
}

/**
 * 正文 subject_definitions 里实际写出来的号序（<Subject 1>…<Subject N> 各是谁）。
 * 资产图必须照正文里的号序传：<Subject N> 对 <Picture N> 是同一号，
 * 只按 entityIds 旧顺序排，正文里号和卡一换位，参考图就整段错配。
 * 对不上的槽位不进结果（不顶位），未命中项由 shotEntityMatchIssues 报出来。
 */
export function promptSubjectCards(prompt: string, entities: StudioEntity[]): StudioEntity[] {
    return promptSubjectCardMatches(prompt, entities)
        .filter((match) => match.entity)
        .map((match) => match.entity as StudioEntity);
}

/**
 * 本段对号问题清单：哪一号主体对不上哪类候选卡。
 * 直出 / 送画布前在这里拦住，避免错配参考图一路带到出片。
 */
export function shotEntityMatchIssues(shot: StudioShot, entities: StudioEntity[]): string[] {
    const matches = promptSubjectCardMatches(shot.text || "", entities);
    const issues: string[] = [];
    for (const match of matches) {
        if (match.matched) continue;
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
    const fromPrompt = promptSubjectCards(shot.text, entities);
    if (fromPrompt.length) {
        const bodyDefinesPeople = fromPrompt.some((entity) => entity.kind !== "scene");
        const merged = [...fromPrompt];
        for (const entity of ordered) {
            if (merged.includes(entity)) continue;
            if (bodyDefinesPeople && entity.kind !== "scene") continue;
            merged.push(entity);
        }
        const sceneIndex = merged.findIndex((entity) => entity.kind === "scene");
        if (sceneIndex > 0) merged.unshift(merged.splice(sceneIndex, 1)[0]);
        return merged;
    }
    return ordered;
}
