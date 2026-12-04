export const APP_VERSION = __APP_VERSION__ || "dev";

export const GITHUB_REPO_URL = import.meta.env.VITE_GITHUB_REPO_URL || "https://github.com/1314521gjy/ComfyUI-Local-Infinite-Canvas";

export const GITHUB_REPO_RAW_URL = import.meta.env.VITE_GITHUB_REPO_RAW_URL || "https://raw.githubusercontent.com/1314521gjy/ComfyUI-Local-Infinite-Canvas/main";

export const DOCS_URL = import.meta.env.VITE_DOC_URL || "https://docs.canvas.best";

// Official plugin registry: 本地版把官方插件一起打包进 /plugins，清单与产物同目录托管，离线可用；
// 需要指回上游 jsDelivr 时用 VITE_PLUGIN_REGISTRY_URL 覆盖。
export const PLUGIN_REGISTRY_URL = import.meta.env.VITE_PLUGIN_REGISTRY_URL || "/plugins/official-plugins.json";
