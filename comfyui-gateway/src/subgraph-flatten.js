import { isPlainObject } from "./util.js";

// ComfyUI 的子图（Subgraph）在 UI JSON 里表现为：
//   definitions.subgraphs[] 里存模板，顶层节点用 `type === subgraph.id` 引用它。
// 后端 API 只认扁平图，所以导入前必须把每个实例摊开：内部节点重编号、
// 连线重建、子图输入/输出接到实例的外部队列上。

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function toNumber(value, fallback = 0) {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
}

// 顶层 links 是 [id, from, fromSlot, to, toSlot, type]，子图内部 links 是对象，两种都吃。
function normalizeAll(rawLinks) {
    const out = [];
    for (const raw of rawLinks || []) {
        const item = Array.isArray(raw)
            ? { id: raw[0], from: raw[1], fromSlot: raw[2], to: raw[3], toSlot: raw[4], type: raw[5] }
            : { id: raw?.id, from: raw?.origin_id, fromSlot: raw?.origin_slot, to: raw?.target_id, toSlot: raw?.target_slot, type: raw?.type };
        if (item.id === undefined || item.id === null) continue;
        out.push({
            id: item.id,
            from: String(item.from),
            fromSlot: toNumber(item.fromSlot),
            to: String(item.to),
            toSlot: toNumber(item.toSlot),
            type: item.type,
        });
    }
    return out;
}

function widgetOrder(node) {
    return (node?.inputs || []).filter((input) => input?.widget).map((input) => input.widget?.name || input.name);
}

// 把子图实例上 promote 出来的值写进内部目标节点的控件。
// 优先写 widgets_values_named（转换器优先读它）；只有数组时按控件顺序落到对应下标。
function injectWidget(node, slot, fallbackName, value) {
    const input = node?.inputs?.[slot];
    const name = input?.widget?.name || input?.name || fallbackName;
    if (!name) return false;
    if (isPlainObject(node.widgets_values_named)) {
        node.widgets_values_named[name] = value;
        return true;
    }
    const order = widgetOrder(node);
    const index = order.indexOf(name);
    if (index >= 0) {
        if (!Array.isArray(node.widgets_values)) node.widgets_values = [];
        node.widgets_values[index] = value;
        return true;
    }
    // 兜底：先把已有数组值补成 named，再覆盖，避免只留一个键把其它参数挤掉。
    const named = {};
    order.forEach((widgetName, widgetIndex) => {
        if (Array.isArray(node.widgets_values) && widgetIndex < node.widgets_values.length) named[widgetName] = node.widgets_values[widgetIndex];
    });
    if (isPlainObject(node.widgets_values_named)) Object.assign(named, node.widgets_values_named);
    named[name] = value;
    node.widgets_values_named = named;
    return true;
}

function pickInstanceValue(instance, inputName, slot) {
    const named = instance?.widgets_values_named;
    if (isPlainObject(named) && inputName && Object.prototype.hasOwnProperty.call(named, inputName)) return named[inputName];
    const values = instance?.widgets_values;
    if (Array.isArray(values) && slot < values.length) return values[slot];
    return undefined;
}

export function hasSubgraphs(ui) {
    const defs = ui?.definitions?.subgraphs;
    if (Array.isArray(defs) && defs.length) return true;
    const ids = new Set((defs || []).map((item) => String(item?.id)));
    return (ui?.nodes || []).some((node) => ids.has(String(node?.type)));
}

export function flattenSubgraphs(ui, options = {}) {
    const defs = new Map();
    for (const definition of ui?.definitions?.subgraphs || []) {
        if (definition?.id) defs.set(String(definition.id), definition);
    }
    if (!defs.size) return { ui, flattened: 0, warnings: [] };

    const maxPass = Math.max(1, toNumber(options.maxPass, 16));
    const warnings = [];
    let flattened = 0;

    const nodes = (ui.nodes || []).map(clone);
    const links = normalizeAll(ui.links);
    const byId = new Map(nodes.map((node) => [String(node.id), node]));

    let nextNodeId = Math.max(toNumber(ui.last_node_id), ...nodes.map((node) => toNumber(node.id)));
    let nextLinkId = Math.max(toNumber(ui.last_link_id), ...links.map((link) => toNumber(link.id)));

    for (let pass = 0; pass < maxPass; pass += 1) {
        const instance = nodes.find((node) => defs.has(String(node.type)));
        if (!instance) break;
        const definition = defs.get(String(instance.type));
        flattened += 1;

        const innerNodes = definition.nodes || [];
        if (!innerNodes.length) {
            warnings.push(`子图「${definition.name || definition.id}」是空的，已跳过`);
            byId.delete(String(instance.id));
            nodes.splice(nodes.indexOf(instance), 1);
            continue;
        }

        const idMap = new Map();
        const clones = innerNodes.map((inner) => {
            const copy = clone(inner);
            nextNodeId += 1;
            idMap.set(String(inner.id), nextNodeId);
            copy.id = nextNodeId;
            return copy;
        });
        const cloneByOldId = new Map(innerNodes.map((inner, index) => [String(inner.id), clones[index]]));
        const instanceId = String(instance.id);

        const inputSlotByLink = new Map();
        (definition.inputs || []).forEach((input, index) => {
            for (const linkId of input?.linkIds || []) inputSlotByLink.set(String(linkId), index);
        });
        const outputSlotByLink = new Map();
        (definition.outputs || []).forEach((output, index) => {
            for (const linkId of output?.linkIds || []) outputSlotByLink.set(String(linkId), index);
        });

        // 实例被外部连进来的每条线，按目标槽位索引，展开时要接管给内部节点。
        const incomingBySlot = new Map();
        for (const link of links) {
            if (link.to !== instanceId) continue;
            if (!incomingBySlot.has(link.toSlot)) incomingBySlot.set(link.toSlot, link);
        }
        const outgoingBySlot = new Map();
        for (const link of links) {
            if (link.from !== instanceId) continue;
            if (!outgoingBySlot.has(link.fromSlot)) outgoingBySlot.set(link.fromSlot, []);
            outgoingBySlot.get(link.fromSlot).push(link);
        }

        const linkIdMap = new Map();

        for (const innerLink of normalizeAll(definition.links)) {
            const innerLinkId = String(innerLink.id);
            const inputSlot = inputSlotByLink.get(innerLinkId);
            if (inputSlot !== undefined) {
                const target = cloneByOldId.get(innerLink.to);
                if (!target) continue;
                const incoming = incomingBySlot.get(inputSlot);
                if (incoming) {
                    // 复用外部那条线，只把落点改到内部节点，消费者一侧无需改动。
                    incoming.to = String(target.id);
                    incoming.toSlot = innerLink.toSlot;
                    linkIdMap.set(innerLinkId, incoming.id);
                } else {
                    const inputName = definition.inputs?.[inputSlot]?.name;
                    const value = pickInstanceValue(instance, inputName, inputSlot);
                    if (value !== undefined && !injectWidget(target, innerLink.toSlot, inputName, value)) {
                        warnings.push(`子图「${definition.name || definition.id}」的输入「${inputName || inputSlot}」没找到对应控件`);
                    }
                }
                continue;
            }

            const outputSlot = outputSlotByLink.get(innerLinkId);
            if (outputSlot !== undefined) {
                const source = cloneByOldId.get(innerLink.from);
                if (!source) continue;
                const consumers = outgoingBySlot.get(outputSlot) || [];
                if (!consumers.length) {
                    linkIdMap.set(innerLinkId, null);
                    continue;
                }
                consumers.forEach((consumer, index) => {
                    if (index === 0) {
                        consumer.from = String(source.id);
                        consumer.fromSlot = innerLink.fromSlot;
                        if (innerLink.type) consumer.type = innerLink.type;
                        const consumerNode = byId.get(String(consumer.to));
                        if (consumerNode?.inputs?.[consumer.toSlot]) consumerNode.inputs[consumer.toSlot].link = consumer.id;
                        linkIdMap.set(innerLinkId, consumer.id);
                    } else {
                        nextLinkId += 1;
                        links.push({
                            id: nextLinkId,
                            from: String(source.id),
                            fromSlot: innerLink.fromSlot,
                            to: String(consumer.to),
                            toSlot: consumer.toSlot,
                            type: innerLink.type || consumer.type,
                        });
                        const consumerNode = byId.get(String(consumer.to));
                        if (consumerNode?.inputs?.[consumer.toSlot]) consumerNode.inputs[consumer.toSlot].link = nextLinkId;
                    }
                });
                continue;
            }

            const source = cloneByOldId.get(innerLink.from);
            const target = cloneByOldId.get(innerLink.to);
            if (!source || !target) continue;
            nextLinkId += 1;
            links.push({
                id: nextLinkId,
                from: String(source.id),
                fromSlot: innerLink.fromSlot,
                to: String(target.id),
                toSlot: innerLink.toSlot,
                type: innerLink.type,
            });
            const targetInput = target.inputs?.[innerLink.toSlot];
            if (targetInput) targetInput.link = innerLink.id;
            linkIdMap.set(innerLinkId, nextLinkId);
        }

        // 内部节点里残留的旧 link id 统一换成新 id，没换到的（被展开掉的）置空。
        for (const inner of innerNodes) {
            const copy = cloneByOldId.get(String(inner.id));
            if (!copy) continue;
            for (const input of copy.inputs || []) {
                if (input?.link === null || input?.link === undefined) continue;
                if (linkIdMap.has(String(input.link))) input.link = linkIdMap.get(String(input.link));
                else input.link = null;
            }
            for (const output of copy.outputs || []) {
                if (!Array.isArray(output?.links) || !output.links.length) continue;
                output.links = output.links
                    .map((oldId) => (linkIdMap.has(String(oldId)) ? linkIdMap.get(String(oldId)) : null))
                    .filter((value) => value !== null);
            }
        }

        byId.delete(instanceId);
        nodes.splice(nodes.indexOf(instance), 1);
        for (const copy of clones) {
            nodes.push(copy);
            byId.set(String(copy.id), copy);
        }
        // 实例自身的进出线已经改接到内部节点或由内部节点接管，清掉指向实例的残留。
        for (let index = links.length - 1; index >= 0; index -= 1) {
            if (links[index].to === instanceId) links.splice(index, 1);
        }
    }

    const remaining = nodes.filter((node) => defs.has(String(node.type)));
    if (remaining.length) {
        warnings.push(`还有 ${remaining.length} 个子图实例没能展开（嵌套层级过深或被复用）`);
    }

    const nextUi = { ...ui, nodes, links: links.map((link) => [link.id, link.from, link.fromSlot, link.to, link.toSlot, link.type]) };
    if (nextUi.definitions && typeof nextUi.definitions === "object") {
        const { subgraphs, ...rest } = nextUi.definitions;
        nextUi.definitions = Object.keys(rest).length ? rest : undefined;
        if (!nextUi.definitions) delete nextUi.definitions;
    }
    return { ui: nextUi, flattened, warnings };
}
