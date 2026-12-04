import { buildApiUrl, type AiConfig } from "@/stores/use-config-store";

// 卡片上的“节点参数”来自网关 registry 条目的 parameters / nodeParameters 字段，
// 只有本地网关会返回；云端渠道没有这份 schema，静默返回空表即可。
export type NodeParameter = {
    key: string;
    label?: string;
    group?: string;
    /** 常用参数里的子分组标题；带 section 的参数会被提到「常用参数」上方单独成块。 */
    section?: string;
    type: "number" | "select" | "boolean" | "text" | string;
    min?: number;
    max?: number;
    step?: number;
    default?: unknown;
    options?: string[];
    description?: string;
};

type SchemaMap = Record<string, NodeParameter[]>;

export type ModelSchemas = {
    /** 人工挑过的常用旋钮（扁平 key，例如 steps / cfg）。 */
    parameters: SchemaMap;
    /** 工作流里每个节点的原始输入（key 形如 "175.steps"，带 group 分组名）。 */
    nodeParameters: SchemaMap;
    /** 该工作流是否支持用上传音频替换输出音轨。 */
    audioTrack: Record<string, boolean>;
};

const cache = new Map<string, { at: number; value: ModelSchemas }>();
const TTL = 30_000;
const EMPTY: ModelSchemas = { parameters: {}, nodeParameters: {}, audioTrack: {} };

function baseOf(config: AiConfig) {
    return String(config.baseUrl || "").replace(/\/+$/, "");
}

export async function fetchModelSchemas(config: AiConfig): Promise<ModelSchemas> {
    const base = baseOf(config);
    if (!base) return EMPTY;
    const hit = cache.get(base);
    if (hit && Date.now() - hit.at < TTL) return hit.value;
    try {
        const response = await fetch(buildApiUrl(config.baseUrl, "/models"), {
            headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : undefined,
        });
        if (!response.ok) return EMPTY;
        const payload = (await response.json()) as { data?: Array<{ id?: string; metadata?: { parameters?: NodeParameter[]; nodeParameters?: NodeParameter[]; audioTrack?: boolean } }> };
        const next: ModelSchemas = { parameters: {}, nodeParameters: {}, audioTrack: {} };
        for (const item of payload.data || []) {
            if (!item?.id) continue;
            const parameters = item?.metadata?.parameters;
            const curated = Array.isArray(parameters) ? parameters : [];
            if (curated.length) next.parameters[item.id] = curated;
            const nodeParameters = item?.metadata?.nodeParameters;
            if (Array.isArray(nodeParameters) && nodeParameters.length) {
                // 已提为快捷参数的节点输入，不再重复出现在「全部节点参数」里。
                const quickKeys = new Set(curated.filter((parameter) => /^\d+\./.test(parameter.key)).map((parameter) => parameter.key));
                next.nodeParameters[item.id] = nodeParameters.filter((parameter) => !quickKeys.has(parameter.key));
            }
            if (item?.metadata?.audioTrack) next.audioTrack[item.id] = true;
        }
        cache.set(base, { at: Date.now(), value: next });
        return next;
    } catch {
        return EMPTY;
    }
}

/**
 * 卡片保存的模型值可能带渠道前缀（"local::video"）或底模变体后缀（"id · variant"）。
 * 这里逐个剥掉再匹配，避免因为编码格式而拿不到 schema。
 */
export function schemaForModel<T>(map: Record<string, T>, model: string): T | undefined {
    const raw = String(model || "").trim();
    if (!raw) return undefined;
    const candidates = new Set<string>();
    candidates.add(raw);
    const separatorIndex = raw.indexOf("::");
    if (separatorIndex >= 0) candidates.add(raw.slice(separatorIndex + 2));
    const variantHead = raw.split(" · ")[0];
    candidates.add(variantHead);
    const stripped = separatorIndex >= 0 ? raw.slice(separatorIndex + 2) : raw;
    candidates.add(stripped.split(" · ")[0]);
    for (const candidate of candidates) {
        if (candidate && map[candidate]) return map[candidate];
    }
    const entries = Object.entries(map);
    for (const candidate of candidates) {
        if (!candidate) continue;
        const fuzzy = entries.find(([key]) => candidate.startsWith(key) || key.startsWith(candidate));
        if (fuzzy) return fuzzy[1];
    }
    return undefined;
}

export async function fetchNodeParameterSchema(config: AiConfig): Promise<SchemaMap> {
    return (await fetchModelSchemas(config)).parameters;
}
