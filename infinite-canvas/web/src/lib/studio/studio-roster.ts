// 编号表：一段里「第几号 Subject / Picture 是谁」的唯一裁决处。
// 排镜、出词、送画布、直出全部读这里，谁都不许自己再排一遍顺序。
import type { StudioEntity, StudioShot } from "@/types/studio";

/**
 * 本段要用哪些卡、按什么顺序。
 * 规则只有一条：场景永远第 1 位（H3 硬规范 <Subject 1> / <Picture 1> 是 LOCATION）。
 * 其余保持卡列表里的相对顺序——这是出词时写进正文的号，也是后面存 entityIds 的号。
 */
export function pickEntities(shot: StudioShot, entities: StudioEntity[]) {
    const names = new Set((shot.entityNames || []).map((name) => name.replace(/\s+/g, "")));
    const hits = entities.filter((entity) => {
        const candidates = [entity.name, ...(entity.aliases || [])].map((name) => name.replace(/\s+/g, ""));
        return candidates.some((name) => name && (names.has(name) || [...names].some((item) => item.includes(name) || name.includes(item))));
    });
    const scene = entities.find((entity) => entity.kind === "scene");
    const picked = hits.length ? hits : entities.slice(0, 8);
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

/**
 * 正文 → 卡片 id 的有序映射（兜底/校验用；出词写回已改为直接存编号表，不再走这里）。
 * 必须按正文里 <Subject N> 的行序扫，N 就是下标（1 起）；对不上的位置留空字符串占位，
 * 绝不允许"跳过"——跳过会让后面所有号往前串一位，这就是资产图错位的原始成因。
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
        const lower = line.toLowerCase();
        const isScene = /is the location/i.test(line);
        let hit = entities.find((entity) => {
            if (used.has(entity.id)) return false;
            const names = [entity.name, ...(entity.aliases || [])]
                .map((name) => String(name || "").trim())
                .filter((name) => name.length >= 2);
            return names.some((name) => lower.includes(name.toLowerCase()));
        });
        if (!hit) {
            // 英文正文对不上中文卡名时按类型兜底：LOCATION 只给场景卡，其余只给人物
            const kind = isScene ? "scene" : "character";
            hit = entities.find((entity) => entity.kind === kind && !used.has(entity.id));
        }
        if (hit) {
            used.add(hit.id);
            ordered.push(hit.id);
        } else {
            ordered.push("");
        }
    }
    return ordered;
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
    // 修复前出好的段，entityIds 是按卡列表顺序存的（人物在前），靠这一条把场景顶回第一位。
    if (!ordered.some((entity) => entity.kind === "scene") && shot.sceneId) {
        const scene = entities.find((entity) => entity.id === shot.sceneId && entity.kind === "scene");
        if (scene) ordered.unshift(scene);
    }
    const sceneAt = ordered.findIndex((entity) => entity.kind === "scene");
    if (sceneAt > 0) ordered.unshift(ordered.splice(sceneAt, 1)[0]);
    return ordered;
}
