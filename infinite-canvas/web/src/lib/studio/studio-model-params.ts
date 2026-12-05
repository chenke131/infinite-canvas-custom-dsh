// 取某个工作流暴露出来的可调参数（steps / cfg / 比例 / 种子…），给设定页的「参数」面板用。
// 数据源是本地网关的 /v1/models：每个工作流把 parameters 与 nodeParameters 一起报上来。
import axios from "axios";

import { buildApiUrl, decodeChannelModel, type AiConfig } from "@/stores/use-config-store";

export type StudioModelParam = {
    key: string;
    label: string;
    group?: string;
    type: "number" | "text" | "select" | "boolean";
    options: string[];
    default?: string;
    min?: number;
    max?: number;
    step?: number;
    description?: string;
};

type RawParam = {
    key?: string;
    label?: string;
    group?: string;
    type?: string;
    options?: string | string[];
    default?: unknown;
    min?: number;
    max?: number;
    step?: number;
    description?: string;
};

function normalizeParam(raw: RawParam): StudioModelParam | null {
    const key = String(raw.key || "").trim();
    if (!key) return null;
    const options = Array.isArray(raw.options) ? raw.options.map(String) : typeof raw.options === "string" ? raw.options.trim().split(/\s+/).filter(Boolean) : [];
    const kind: StudioModelParam["type"] = raw.type === "number" ? "number" : raw.type === "boolean" ? "boolean" : raw.type === "select" || options.length ? "select" : "text";
    return {
        key,
        label: String(raw.label || key),
        group: raw.group ? String(raw.group) : undefined,
        type: kind,
        options: kind === "select" ? options : [],
        default: raw.default === undefined || raw.default === null ? undefined : String(raw.default),
        min: typeof raw.min === "number" ? raw.min : undefined,
        max: typeof raw.max === "number" ? raw.max : undefined,
        step: typeof raw.step === "number" ? raw.step : undefined,
        description: raw.description ? String(raw.description) : undefined,
    };
}

/** 按当前选中的工作流取参数表；取不到就返回空数组（面板显示"这个工作流没报参数"） */
export async function fetchModelParams(config: AiConfig, modelValue: string): Promise<StudioModelParam[]> {
    const name = decodeChannelModel(modelValue)?.model || modelValue;
    const url = buildApiUrl(config.baseUrl, "/models");
    const response = await axios.get(url, {
        headers: { Authorization: `Bearer ${config.apiKey}` },
        timeout: 15000,
        responseType: "text",
        transformResponse: [(data: unknown) => data],
    });
    const payload = typeof response.data === "string" ? JSON.parse(response.data) : response.data;
    const rows: Array<{ id?: string; metadata?: { workflowId?: string; label?: string; parameters?: RawParam[]; nodeParameters?: RawParam[] } }> = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.models)
          ? payload.models
          : [];
    const row = rows.find((item) => item?.id === name || item?.metadata?.workflowId === name || item?.metadata?.label === name);
    const meta = row?.metadata;
    if (!meta) return [];
    const merged = [...(meta.parameters || []), ...(meta.nodeParameters || [])];
    const seen = new Set<string>();
    const list: StudioModelParam[] = [];
    for (const raw of merged) {
        const param = normalizeParam(raw);
        if (!param || seen.has(param.key)) continue;
        seen.add(param.key);
        list.push(param);
    }
    return list;
}
