import { RUNTIME_LOCAL_GATEWAY_HOST, RUNTIME_LOCAL_GATEWAY_PORT, RUNTIME_LOCAL_GATEWAY_URL } from "./runtime-config";

// 本地模式：默认只保留 ComfyUI 网关，隐藏云端渠道 / 工作台 / 提示词库 / WebDAV / Agent 等入口。
// 设置 VITE_LOCAL_ONLY=0 可整体恢复上游完整界面。
export const LOCAL_ONLY = import.meta.env.VITE_LOCAL_ONLY !== "0";

// 上游壳子里本地也能跑的功能（生图/视频工作台、提示词中心、提示词来源、WebDAV、音频、自建渠道），
// 默认按本地模式收起来；设置里打开「完整界面」后恢复，刷新生效。
export const FULL_UI_STORAGE_KEY = "canvas-full-ui";

export function isFullUiEnabled() {
    try {
        return typeof window !== "undefined" && window.localStorage.getItem(FULL_UI_STORAGE_KEY) === "1";
    } catch {
        return false;
    }
}

export function setFullUiEnabled(enabled: boolean) {
    try {
        window.localStorage.setItem(FULL_UI_STORAGE_KEY, enabled ? "1" : "0");
    } catch {
        // localStorage 不可用时保持默认的本地精简界面。
    }
}

// FULL_UI：本地模式但用户显式打开完整界面。
export const FULL_UI = LOCAL_ONLY && isFullUiEnabled();

// RESTRICTED：仍在精简界面，需要隐藏上游入口。界面上判断入口时统一用它，不要直接用 LOCAL_ONLY。
export const RESTRICTED = LOCAL_ONLY && !FULL_UI;

function runtimeGatewayBaseUrl() {
    if (RUNTIME_LOCAL_GATEWAY_URL) return RUNTIME_LOCAL_GATEWAY_URL.replace(/\/+$/, "").endsWith("/v1") ? RUNTIME_LOCAL_GATEWAY_URL.replace(/\/+$/, "") : `${RUNTIME_LOCAL_GATEWAY_URL.replace(/\/+$/, "")}/v1`;
    const host = RUNTIME_LOCAL_GATEWAY_HOST || "127.0.0.1";
    const port = RUNTIME_LOCAL_GATEWAY_PORT || "8190";
    return `http://${host}:${port}/v1`;
}

export const LOCAL_GATEWAY_BASE_URL = import.meta.env.VITE_LOCAL_GATEWAY_URL || runtimeGatewayBaseUrl();
export const LOCAL_GATEWAY_ORIGIN = (() => {
    try {
        return new URL(LOCAL_GATEWAY_BASE_URL).origin;
    } catch {
        return "";
    }
})();
export const LOCAL_GATEWAY_CHANNEL_ID = "local-gateway";

export const LOCAL_GATEWAY_MODELS = [
    { name: "image-z-image-turbo", capability: "image" as const, imageInputs: 0 },
    { name: "image-krea2-turbo", capability: "image" as const, imageInputs: 0 },
    { name: "image-qwen21", capability: "image" as const, imageInputs: 4 },
    { name: "image-moss-sft-8step", capability: "image" as const, imageInputs: 0 },
    { name: "image-moss-sft-50step", capability: "image" as const, imageInputs: 0 },
    { name: "video", capability: "video" as const, imageInputs: 9 },
];

export const LOCAL_GATEWAY_MODEL_VALUES = LOCAL_GATEWAY_MODELS.map((model) => `${LOCAL_GATEWAY_CHANNEL_ID}::${model.name}`);

export function isLocalGatewayUrl(url: string) {
    try {
        const parsed = new URL(String(url || ""));
        if (LOCAL_GATEWAY_ORIGIN && parsed.origin === LOCAL_GATEWAY_ORIGIN) return true;
        return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname);
    } catch {
        return false;
    }
}
