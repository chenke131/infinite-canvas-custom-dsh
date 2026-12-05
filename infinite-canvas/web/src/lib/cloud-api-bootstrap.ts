import { useConfigStore } from "@/stores/use-config-store";

/**
 * 启动时补齐云端文本模型配置。
 *
 * 浏览器配置是按 origin 存的：内嵌预览面板、Edge、Chrome 各自一份 localStorage。
 * 本机 `assistant/agent-provider.json` 是全局的，所以只要本机配过一次，
 * 任何浏览器打开都自动补成同一套，不用再手动各存一遍。
 */
export async function ensurePromptCloudApi() {
    try {
        if (!useConfigStore.persist.hasHydrated()) {
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, 3000);
                const unsubscribe = useConfigStore.persist.onFinishHydration(() => {
                    clearTimeout(timer);
                    unsubscribe();
                    resolve();
                });
            });
        }
        await useConfigStore.getState().syncPromptCloudApiFromLocal();
    } catch {
        // 拿不到就保持原状，调用处会给出可操作的提示
    }
}
