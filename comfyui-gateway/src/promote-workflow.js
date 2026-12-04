import fsp from "node:fs/promises";
import path from "node:path";

import { pruneUnreachableNodes } from "./ui-workflow.js";

// 自由卡片（free-workflow）和“卡片模型”（registry 条目）是两套绑定语义：
// 前者由 detectFreeBindings 产出数组（sizes/seeds/images…），后者是 {from:"size.width"} 这类映射。
// 这里做一次转换，让用户挑中的自由工作流能直接出现在新建卡片的模型下拉里。

const REGISTRY_FILE = "registry.json";

function idOf(value) {
    return value === undefined || value === null ? "" : String(value);
}

// PreviewImage 只往 ComfyUI 的 temp 里画，不落盘；卡片模型必须能拿到成品文件。
// 只有预览节点时换成 SaveImage，参数原样接过来。
function ensureSaveOutput(graph) {
    const entries = Object.entries(graph);
    const hasSave = entries.some(([, node]) => /^SaveImage$|SaveVideo|VHS_VideoCombine|SaveWebM/i.test(String(node?.class_type || "")));
    if (hasSave) return graph;
    const preview = entries.find(([, node]) => /PreviewImage$/i.test(String(node?.class_type || "")));
    if (!preview) return graph;
    const [id, node] = preview;
    const prefix = typeof node.inputs?.filename_prefix === "string" && node.inputs.filename_prefix && !node.inputs.filename_prefix.includes(":")
        ? node.inputs.filename_prefix
        : "canvas/card";
    graph[id] = {
        class_type: "SaveImage",
        inputs: { images: node.inputs?.images, filename_prefix: prefix },
        ...(node._meta ? { _meta: node._meta } : {}),
    };
    return graph;
}

export function registryBindingsFromFree(bindings = {}) {
    const out = {};

    if (bindings.prompt?.node && bindings.prompt?.input) {
        out.prompt = { node: idOf(bindings.prompt.node), input: bindings.prompt.input };
    }

    const size = (bindings.sizes || [])[0];
    if (size?.node) {
        out.width = { node: idOf(size.node), input: size.widthInput || "width", from: "size.width", transform: "snap16", default: size.width };
        out.height = { node: idOf(size.node), input: size.heightInput || "height", from: "size.height", transform: "snap16", default: size.height };
    }

    const batch = (bindings.batches || [])[0];
    if (batch?.node) {
        out.batch = { node: idOf(batch.node), input: batch.input || "batch_size", from: "count", default: batch.default ?? 1 };
    }

    const seed = (bindings.seeds || [])[0];
    if (seed?.node && seed?.input) {
        out.seed = { node: idOf(seed.node), input: seed.input, from: "params.seed", transform: "int", random: true };
    }

    // 单个 LoadImage 才能这样绑；多个参考图节点需要输入前缀/动态输入，先不自动接。
    const image = (bindings.images || [])[0];
    if (image?.node) {
        out.image = { node: idOf(image.node), input: image.input || "image", from: "image", imageIndex: 0 };
    }

    return out;
}

async function writeLabel(workflowDir, id, label) {
    const file = path.join(workflowDir, REGISTRY_FILE);
    const data = JSON.parse(await fsp.readFile(file, "utf8"));
    const entry = (data.workflows || []).find((item) => item.id === id);
    if (!entry) return false;
    entry.label = label;
    const tmp = `${file}.tmp-${process.pid}`;
    await fsp.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    await fsp.rename(tmp, file);
    return true;
}

export async function promoteFreeWorkflow({ entry, registry, workflowDir, label, description }) {
    if (!entry?.workflow || !Object.keys(entry.workflow).length) throw new Error("工作流还没解析完成，请先刷新");
    const type = entry.bindings?.outputType;
    if (type !== "image") throw new Error("目前只支持把「图片」工作流加入卡片选项");

    const graph = ensureSaveOutput(pruneUnreachableNodes(JSON.parse(JSON.stringify(entry.workflow))));
    if (!Object.keys(graph).length) throw new Error("工作流里没有可执行的输出节点");

    const bindings = registryBindingsFromFree(entry.bindings);
    if (!bindings.prompt) throw new Error("没识别到提示词输入，做成卡片也没法写词");

    const displayLabel = (String(label || entry.name).trim() || entry.name).slice(0, 60);
    const parameters = bindings.seed ? [{ key: "seed", label: "种子", type: "number", min: 1, max: 2147483647, step: 1, description: "留空则每次随机" }] : [];

    // 名称用 ASCII 短 id，避免中文 slug 掉成 workflow-时间戳；显示名走 label。
    const baseName = `fs-${String(entry.id).replace(/^free_/, "").slice(0, 8)}`;
    const { workflow } = await registry.importWorkflow({
        json: graph,
        name: baseName,
        type: "image",
        bindings,
        parameters,
        description: description || `由工作流「${entry.name}」加入卡片选项`,
        overwrite: false,
    });

    await writeLabel(workflowDir, workflow.id, displayLabel);
    return { id: workflow.id, label: displayLabel, bindings };
}
