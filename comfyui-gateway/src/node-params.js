// 把工作流里“值得让人在卡片上调”的节点参数自动推导成 registry 的 bindings + parameters。
// 只用两类信息：节点 class_type（决定哪些 input 有意义）和 ComfyUI 的 object_info（决定选项/范围）。

const SAMPLER_SPECS = [
    { input: "steps", key: "steps", label: "采样步数", type: "number", min: 1, max: 150, step: 1 },
    { input: "cfg", key: "cfg", label: "CFG 强度", type: "number", min: 0, max: 30, step: 0.1 },
    { input: "sampler_name", key: "sampler_name", label: "采样器", type: "select" },
    { input: "scheduler", key: "scheduler", label: "调度器", type: "select" },
    { input: "denoise", key: "denoise", label: "降噪强度", type: "number", min: 0, max: 1, step: 0.01 },
];

const SCHEDULER_SPECS = [
    { input: "steps", key: "steps", label: "采样步数", type: "number", min: 1, max: 150, step: 1 },
    { input: "scheduler", key: "scheduler", label: "调度器", type: "select" },
    { input: "denoise", key: "denoise", label: "降噪强度", type: "number", min: 0, max: 1, step: 0.01 },
];

const SELECT_NODE_SPECS = [{ input: "sampler_name", key: "sampler_name", label: "采样器", type: "select" }];

function specFor(classType) {
    if (classType === "KSampler" || classType === "KSamplerAdvanced") return SAMPLER_SPECS;
    if (classType === "BasicScheduler") return SCHEDULER_SPECS;
    if (classType === "KSamplerSelect" || classType === "KSamplerSelectAdvanced") return SELECT_NODE_SPECS;
    return null;
}

function optionList(objectInfo, classType, input) {
    const spec = objectInfo?.[classType]?.input;
    const raw = spec?.required?.[input] ?? spec?.optional?.[input];
    if (!Array.isArray(raw)) return null;
    const first = raw[0];
    // 新版 ComfyUI 的 combo 是 ["COMBO", { options: [...] }]，老版本直接是 [[...], {}]。
    if (first === "COMBO" && Array.isArray(raw[1]?.options)) return raw[1].options.filter((item) => typeof item === "string");
    if (!Array.isArray(first)) return null;
    return first.filter((item) => typeof item === "string");
}

function numericBounds(objectInfo, classType, input, fallback) {
    const spec = objectInfo?.[classType]?.input;
    const raw = spec?.required?.[input] ?? spec?.optional?.[input];
    if (Array.isArray(raw) && Array.isArray(raw[1])) {
        return {
            min: Number.isFinite(Number(raw[1].min)) ? Number(raw[1].min) : fallback.min,
            max: Number.isFinite(Number(raw[1].max)) ? Number(raw[1].max) : fallback.max,
            step: Number.isFinite(Number(raw[1].step)) ? Number(raw[1].step) : fallback.step,
        };
    }
    return fallback;
}

function isScalar(value) {
    return ["string", "number", "boolean"].includes(typeof value);
}

function nodeValue(node, input) {
    const value = node?.inputs?.[input];
    return isScalar(value) ? value : undefined;
}

function numberParameter(spec, bounds, value, label) {
    const num = Number(value);
    return {
        key: spec.key,
        label: label || spec.label,
        type: "number",
        min: bounds.min,
        max: bounds.max,
        step: bounds.step,
        default: Number.isFinite(num) ? num : bounds.min,
    };
}

/**
 * 对单个条目做“补齐”：新增可调参数 + 把绑死在画质档上的 steps/cfg 升级为可覆盖形式。
 * @param {{workflow: Record<string, any>, bindings?: Record<string, any>, parameters?: any[]}} entry
 * @param {Record<string, any>} objectInfo ComfyUI /object_info 的 object_info 字段
 */
export function mergeDerivedParams(entry, objectInfo) {
    const graph = entry.workflow || {};
    const bindings = { ...(entry.bindings || {}) };
    const parameters = [...(entry.parameters || [])];
    const parameterKeys = new Set(parameters.map((item) => item.key));

    // (node,input) -> binding key
    const occupied = new Map();
    for (const [key, binding] of Object.entries(bindings)) {
        if (binding?.node && binding?.input) {
            occupied.set(`${binding.node}::${String(binding.input).split(".")[0]}`, key);
        }
    }

    const added = [];
    const upgraded = [];

    const ensureParameter = (key, factory) => {
        if (parameterKeys.has(key)) return;
        const parameter = factory();
        if (!parameter) return;
        parameters.push(parameter);
        parameterKeys.add(key);
    };

    const handle = (nodeId, node, spec, opts = {}) => {
        const key = opts.key || spec.key;
        const input = spec.input;
        const slot = `${nodeId}::${input}`;
        const existingKey = occupied.get(slot);
        const fallback = { min: spec.min ?? 0, max: spec.max ?? 100, step: spec.step ?? 1 };

        if (existingKey) {
            const binding = bindings[existingKey];
            const from = String(binding.from || "");
            const defaultFromNode = nodeValue(node, input);
            // 画质档绑定（quality.steps / quality.cfg）升级为“可显式覆盖，否则沿用档位”。
            if (/^quality\./.test(from)) {
                binding.from = `params.${key}`;
                binding.fallbackFrom = from;
                if (binding.default === undefined && defaultFromNode !== undefined) binding.default = defaultFromNode;
                if (spec.type === "select") {
                    ensureParameter(key, () => {
                        const options = optionList(objectInfo, node.class_type, input);
                        if (!options?.length) return null;
                        const value = options.includes(binding.default) ? binding.default : options[0];
                        binding.default = value;
                        return { key, label: opts.label || spec.label, type: "select", options, default: value };
                    });
                } else {
                    const bounds = numericBounds(objectInfo, node.class_type, input, fallback);
                    ensureParameter(key, () => numberParameter({ ...spec, key }, bounds, binding.default ?? defaultFromNode, opts.label));
                }
                upgraded.push(key);
            } else if (/^params\./.test(from)) {
                // 已经能通过 params 传值，只补上控件定义，否则前端不知道有这个旋钮。
                if (spec.type === "select") {
                    ensureParameter(key, () => {
                        const options = optionList(objectInfo, node.class_type, input);
                        if (!options?.length) return null;
                        return { key, label: opts.label || spec.label, type: "select", options, default: binding.default };
                    });
                } else {
                    const bounds = numericBounds(objectInfo, node.class_type, input, fallback);
                    ensureParameter(key, () => numberParameter({ ...spec, key }, bounds, binding.default ?? defaultFromNode, opts.label));
                }
                upgraded.push(key);
            }
            return;
        }

        if (bindings[key]) return;
        const template = {
            node: String(nodeId),
            input,
            from: `params.${key}`,
            default: nodeValue(node, input),
        };
        if (spec.type === "select") {
            const options = optionList(objectInfo, node.class_type, input);
            if (!options?.length) return;
            const value = options.includes(template.default) ? template.default : options[0];
            template.default = value;
            bindings[key] = template;
            parameters.push({ key, label: opts.label || spec.label, type: "select", options, default: value });
        } else {
            const bounds = numericBounds(objectInfo, node.class_type, input, fallback);
            if (Number.isInteger(bounds.step) && bounds.step >= 1) template.transform = "int";
            const value = Number(template.default);
            template.default = Number.isFinite(value) ? value : bounds.min;
            bindings[key] = template;
            parameters.push(numberParameter({ ...spec, key }, bounds, template.default, opts.label));
        }
        parameterKeys.add(key);
        occupied.set(slot, key);
        added.push(key);
    };

    let loraIndex = 0;
    for (const [nodeId, node] of Object.entries(graph)) {
        const classType = String(node?.class_type || "");
        if (!node?.inputs) continue;

        const specs = specFor(classType);
        if (specs) {
            for (const spec of specs) handle(nodeId, node, spec);
            continue;
        }
        if (/^LoraLoader/.test(classType)) {
            const suffix = loraIndex === 0 ? "lora_strength" : `lora_strength_${loraIndex + 1}`;
            const label = loraIndex === 0 ? "LoRA 强度" : `LoRA 强度 ${loraIndex + 1}`;
            if ("strength_model" in node.inputs) {
                handle(nodeId, node, { input: "strength_model", key: suffix, type: "number", min: -4, max: 4, step: 0.05 }, { key: suffix, label });
            }
            loraIndex += 1;
            continue;
        }
        if (classType === "ModelSamplingAuraFlow" && "shift" in node.inputs) {
            handle(nodeId, node, { input: "shift", key: "shift", type: "number", min: 0, max: 20, step: 0.1 });
            continue;
        }
        if (/^TextEncodeQwenImage/.test(classType) && "resolution" in node.inputs) {
            handle(nodeId, node, { input: "resolution", key: "encode_resolution", type: "number", min: 256, max: 2048, step: 64 });
            continue;
        }
    }

    return { bindings, parameters, added, upgraded };
}

// ---------------------------------------------------------------------------
// 全节点参数：把工作流里每个节点“能直接改的标量输入”原样列出来。
// 和上面 mergeDerivedParams 的区别：那份是人工挑过的常用旋钮（扁平 key），
// 这份是完整清单（key 用 "节点id.输入名"），用来在卡片上精确调任意节点。
// ---------------------------------------------------------------------------

// 这些节点要么由卡片自己接管（参考图/参考视频/参考音频、输出文件），要么没有调的意义。
const SKIP_NODE_CLASSES = new Set([
  "LoadImage",
  "LoadImageMask",
  "LoadImageOutput",
  "LoadVideo",
  "LoadAudio",
  "VHS_LoadVideo",
  "VHS_LoadVideoPath",
  "VHS_LoadAudioUpload",
  "PreviewImage",
  "PreviewAudio",
  "PreviewVideo",
  "SaveImage",
  "SaveVideo",
  "SaveAudio",
  "SaveAnimatedWEBP",
  "ImageComparer",
  "Note",
  "MarkdownNote",
  "Reroute",
  "PrimitiveNode",
]);

const MAX_TEXT_LENGTH = 160;

function inputSpec(objectInfo, classType, input) {
  const info = objectInfo?.[classType]?.input;
  const raw = info?.required?.[input] ?? info?.optional?.[input];
  if (!Array.isArray(raw) || !raw.length) return null;
  const type = raw[0];
  const config = Array.isArray(raw[1]) ? raw[1] : raw[1] && typeof raw[1] === "object" ? raw[1] : {};
  let options = null;
  if (Array.isArray(type)) options = type.filter((item) => typeof item === "string");
  else if (type === "COMBO" && Array.isArray(config.options)) options = config.options.filter((item) => typeof item === "string");
  return { type, options, config };
}

function nodeTitle(node, classType) {
  const title = node?._meta?.title;
  return typeof title === "string" && title.trim() ? title.trim() : classType;
}

/**
 * 列出工作流里所有可调的节点标量输入。
 * @returns {Array<{key:string,label:string,group:string,type:string,min?:number,max?:number,step?:number,options?:string[],default?:unknown,description?:string}>}
 */
export function collectNodeParameters(entry, objectInfo, { max = 160 } = {}) {
  const graph = entry?.workflow || {};
  const parameters = [];
  if (!objectInfo || typeof objectInfo !== "object") return parameters;

  // 已经被卡片级绑定接管的 (节点,输入) 不再重复列出来。
  const occupied = new Set();
  for (const binding of Object.values(entry?.bindings || {})) {
    if (!binding?.node || !binding?.input) continue;
    occupied.add(`${binding.node}::${String(binding.input).split(".")[0]}`);
    if (binding.firstInput) occupied.add(`${binding.node}::${binding.firstInput}`);
    if (binding.lastInput) occupied.add(`${binding.node}::${binding.lastInput}`);
    if (binding.array) {
      const prefix = String(binding.inputPrefix || binding.input || "ref_images.ref_image_");
      for (const input of Object.keys(graph?.[binding.node]?.inputs || {})) {
        if (input.startsWith(prefix)) occupied.add(`${binding.node}::${input}`);
      }
    }
  }

  for (const [nodeId, node] of Object.entries(graph)) {
    if (parameters.length >= max) break;
    const classType = String(node?.class_type || "");
    if (!classType || SKIP_NODE_CLASSES.has(classType)) continue;
    // 网关注入的加载节点（9xxx）不是原工作流的一部分。
    if (/^9\d{3}$/.test(nodeId)) continue;
    if (!node?.inputs) continue;

    const group = `#${nodeId} ${nodeTitle(node, classType)}`;
    for (const [input, value] of Object.entries(node.inputs)) {
      if (parameters.length >= max) break;
      if (Array.isArray(value) || value === null || typeof value === "object") continue;
      if (typeof value === "string" && (value.length > MAX_TEXT_LENGTH || !value.trim())) continue;
      if (occupied.has(`${nodeId}::${input}`)) continue;

      const spec = inputSpec(objectInfo, classType, input);
      const label = input;
      if (spec?.options?.length) {
        if (typeof value !== "string" && !spec.options.includes(String(value))) continue;
        parameters.push({ key: `${nodeId}.${input}`, label, group, type: "select", options: spec.options, default: String(value) });
        continue;
      }
      const kind = spec?.type || typeof value;
      if (typeof value === "boolean" || kind === "BOOLEAN") {
        parameters.push({ key: `${nodeId}.${input}`, label, group, type: "boolean", default: Boolean(value) });
        continue;
      }
      if (typeof value === "number" || kind === "INT" || kind === "FLOAT") {
        const step = Number.isFinite(Number(spec?.config?.step)) && Number(spec.config.step) > 0 ? Number(spec.config.step) : kind === "FLOAT" ? 0.01 : 1;
        const min = Number.isFinite(Number(spec?.config?.min)) ? Number(spec.config.min) : undefined;
        const max = Number.isFinite(Number(spec?.config?.max)) ? Number(spec.config.max) : undefined;
        parameters.push({ key: `${nodeId}.${input}`, label, group, type: "number", min, max, step, default: Number(value) });
        continue;
      }
      if (typeof value === "string") {
        parameters.push({ key: `${nodeId}.${input}`, label, group, type: "text", default: value });
      }
    }
  }

  return parameters;
}
