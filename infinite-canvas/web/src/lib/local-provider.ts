import { LOCAL_GATEWAY_ORIGIN } from "@/constant/app-mode";

/**
 * 本机已存的云端文本模型（`assistant/agent-provider.json` 那份）。
 *
 * 为什么要这个模块：浏览器配置是按 origin 存在 localStorage 里的，
 * 换浏览器、用内嵌预览面板就是另一份空配置；而本机这份是全局的、还在。
 * 读取顺序：网关 `GET /v1/agent/provider`（新网关）→ 静态 `/local-text-model.json`（旧网关也能用）。
 */
export type LocalCloudProvider = {
    baseUrl: string;
    apiKey: string;
    model: string;
    name?: string;
    updatedAt?: string;
};

/** 判断一个 baseUrl 是不是本地 ComfyUI 网关（它只有生图/视频，没有 chat 接口） */
export function isLocalGatewayBase(baseUrl: string) {
    try {
        const url = new URL(baseUrl);
        if (!["127.0.0.1", "localhost", "0.0.0.0", "[::1]"].includes(url.hostname)) return false;
        if (!LOCAL_GATEWAY_ORIGIN) return true;
        const gateway = new URL(LOCAL_GATEWAY_ORIGIN);
        return url.port === gateway.port || url.origin === gateway.origin;
    } catch {
        return false;
    }
}

let cache: LocalCloudProvider | null | undefined;

export function clearLocalCloudProviderCache() {
    cache = undefined;
}

export async function readLocalCloudProvider(force = false): Promise<LocalCloudProvider | null> {
    if (!force && cache !== undefined) return cache;
    cache = null;
    const sources = [
        LOCAL_GATEWAY_ORIGIN ? `${LOCAL_GATEWAY_ORIGIN}/v1/agent/provider` : "",
        "/local-text-model.json",
    ].filter(Boolean);
    for (const url of sources) {
        try {
            const response = await fetch(url, { headers: { accept: "application/json" } });
            if (!response.ok) continue;
            const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
            const baseUrl = String(data?.baseUrl || "").trim();
            const apiKey = String(data?.apiKey || "").trim();
            const model = String(data?.model || "").trim();
            if (!baseUrl || !apiKey || !model || isLocalGatewayBase(baseUrl)) continue;
            cache = {
                baseUrl,
                apiKey,
                model,
                name: String(data?.label || data?.name || "").trim() || undefined,
                updatedAt: String(data?.updatedAt || "").trim() || undefined,
            };
            return cache;
        } catch {
            // 这个来源不可用，试下一个
        }
    }
    return null;
}
