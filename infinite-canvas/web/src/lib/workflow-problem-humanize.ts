/**
 * P0-4 错误说人话：把网关 setup-status / availability 的 problems
 * （model / node / runtime 三类）与 ComfyUI 执行期报错映射成
 * 「人话 + 位置 + 下一步」。
 */

export type WorkflowProblem = {
    type?: string;
    message?: string;
    classType?: string;
    input?: string;
    value?: string;
    candidates?: string[];
};

export type HumanizedProblem = {
    headline: string;
    details: string[];
    fix: string;
};

const MODEL_RE = /^缺少模型\s+(\S+)\.([A-Za-z_]\w*)=(.+)$/;

function humanizeOne(problem: WorkflowProblem): HumanizedProblem {
    const type = String(problem.type || "").trim();
    const message = String(problem.message || "").trim();
    if (type === "model") {
        const match = MODEL_RE.exec(message);
        if (match) {
            const [, node, input, file] = match;
            const details = [`位置：节点 ${node} 的 ${input} 输入；需要的文件：${file}`];
            const candidates = (problem.candidates || []).slice(0, 5);
            if (candidates.length) details.push(`本机已有、可考虑改成使用的文件：${candidates.join("、")}`);
            return {
                headline: `缺少模型文件：${file}`,
                details,
                fix: "把该文件放入 ComfyUI 的对应模型目录（或 extra_model_paths.yaml 登记的外挂目录），然后回到资源中心点「重新扫描」；或者把工作流里的模型名改成本机已有的文件。",
            };
        }
        return { headline: message || "缺少模型文件", details: [], fix: "放入缺失文件后重新扫描，或改用本机已有模型。" };
    }
    if (type === "node") {
        const cls = problem.classType || message;
        return {
            headline: `缺少自定义节点：${cls}`,
            details: message && message !== cls ? [message] : [],
            fix: "安装对应的 ComfyUI 节点包到 custom_nodes 目录，然后重启 ComfyUI（画布右上控制口可重启）。",
        };
    }
    if (type === "runtime") {
        return { headline: message || "运行期依赖缺失", details: [], fix: "按上面说明处理后重启 ComfyUI，再重新扫描。" };
    }
    if (type === "restart" || type === "offline") {
        return { headline: message || (type === "offline" ? "ComfyUI 不在线" : "需要重启 ComfyUI 生效"), details: [], fix: "重启 ComfyUI 后重新扫描。" };
    }
    return { headline: message || "工作流存在问题", details: [], fix: "查看资源中心详情，或把错误复制给维护者。" };
}

export function humanizeWorkflowProblems(problems: WorkflowProblem[] | undefined | null): HumanizedProblem[] {
    return (problems || []).filter((p) => p && (p.message || p.type)).map(humanizeOne);
}

/**
 * ComfyUI / 网关执行期报错 → 人话（供生成失败的提示复用）。
 * locale 省略或非 zh 开头时走 en-US，与资源中心的中文调用保持向后兼容。
 */
export function humanizeComfyError(message: string, locale?: string): string {
    const text = String(message || "");
    const zh = !locale || String(locale).toLowerCase().startsWith("zh");
    const valueNotInList = /Value not in list[^]*?node[_ ]?#?(\d+)[^]*?([\w.]+)\s*[:=]\s*([^\s;]+)/i.exec(text)
        || /(Value not in list)/.exec(text);
    if (valueNotInList && valueNotInList.length >= 4) {
        return zh
            ? `参数值不在允许列表：节点 ${valueNotInList[1]} 的「${valueNotInList[2]}」收到了列表外的值 ${valueNotInList[3]}。请把该参数改回下拉可选值。`
            : `Value not in list: node ${valueNotInList[1]} field "${valueNotInList[2]}" received ${valueNotInList[3]}, which is not an allowed value. Pick one of the dropdown options.`;
    }
    if (valueNotInList) {
        return zh
            ? "参数值不在允许列表：某个枚举参数（下拉选项）收到了非法值。请检查表单里带下拉的参数，改回可选值后重试。"
            : "Value not in list: an enum (dropdown) parameter received an invalid value. Check dropdown fields and retry.";
    }
    if (/HostBuffer|hostbuf_file_reader/i.test(text)) {
        return zh
            ? "读取模型权重失败（锁定内存通道）。若反复出现，可在 ComfyUI 启动参数加 --disable-pinned-memory 后重启 ComfyUI。"
            : "Failed to read model weights (pinned-memory path). If it repeats, add --disable-pinned-memory to the ComfyUI launch arguments and restart ComfyUI.";
    }
    if (/out of memory|OutOfMemoryError/i.test(text)) {
        return zh
            ? "显存不足（OOM）。降低分辨率/批量，或关闭其他占用显存的程序后重试。"
            : "Out of GPU memory (OOM). Lower the resolution/batch size, or close other GPU-using programs and retry.";
    }
    return text;
}
