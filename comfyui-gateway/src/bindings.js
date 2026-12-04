import crypto from "node:crypto";

import { clamp, deepClone, parseSize } from "./util.js";

export class BindingError extends Error {
  constructor(message, { code = "binding_error", details } = {}) {
    super(message);
    this.name = "BindingError";
    this.status = 400;
    this.code = code;
    this.details = details;
  }
}

export function buildContext({ prompt, negative, size, count, quality, seconds, mode, images = [], uploadedImages = [], uploadedVideos = [], uploadedAudios = [], params = {}, presets = {}, background } = {}) {
  const parsedSize = parseSize(size);
  const qualityValue = String(quality || "auto").trim().toLowerCase() || "auto";
  const preset = presets?.quality?.[qualityValue] || {};
  return {
    prompt: String(prompt || ""),
    negative: negative === undefined || negative === null ? undefined : String(negative),
    size: parsedSize ? { width: parsedSize.width, height: parsedSize.height, raw: parsedSize.raw } : undefined,
    outputSize: parseSize(params?.editCanvasSize) || undefined,
    count: clamp(Number(count) || 1, 1, 15),
    quality: { value: qualityValue, ...preset },
    seconds: Number(seconds) > 0 ? Number(seconds) : undefined,
    mode: mode ? String(mode) : undefined,
    background: background ? String(background) : undefined,
    images,
    uploadedImages,
    uploadedVideos,
    uploadedAudios,
    params: params && typeof params === "object" ? params : {},
  };
}

export function resolvePath(context, path) {
  if (!path) return undefined;
  let current = context;
  for (const part of String(path).split(".")) {
    if (current === undefined || current === null) return undefined;
    current = current[part];
  }
  return current;
}

function secondsToFrames(seconds, fps = 16) {
  const raw = Math.max(1, Math.round(Number(seconds) * Number(fps || 16)));
  // Wan / LTX 类节点普遍要求 4n+1 帧。
  return 4 * Math.round((raw - 1) / 4) + 1;
}

function secondsToFrames17(seconds, fps = 24) {
  const raw = Math.max(5, Math.round(Number(seconds) * Number(fps || 24)));
  // MiniMax-H3 要求向上取到 17k+5 帧（124 ≈ 5s @ 24fps）。
  return raw + ((5 - (raw % 17) + 17) % 17);
}

const QWEN21_BASE_SIGMAS = [1, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0];

function qwen21Sigmas(value) {
  const steps = Math.max(1, Math.min(50, Math.trunc(Number(value) || 8)));
  if (steps === QWEN21_BASE_SIGMAS.length - 1) return QWEN21_BASE_SIGMAS.join(", ");
  // 用户自定义步数时，按 8 步官方 sigma 轨迹做线性插值；不改变 8 步默认路径。
  const last = QWEN21_BASE_SIGMAS.length - 1;
  const sigmas = [];
  for (let index = 0; index <= steps; index += 1) {
    const position = (index / steps) * last;
    const lower = Math.floor(position);
    const upper = Math.min(last, lower + 1);
    const fraction = position - lower;
    sigmas.push(QWEN21_BASE_SIGMAS[lower] + (QWEN21_BASE_SIGMAS[upper] - QWEN21_BASE_SIGMAS[lower]) * fraction);
  }
  return sigmas.map((item) => Number(item.toFixed(6))).join(", ");
}

function applyTransform(value, binding) {
  switch (binding.transform) {
    case "qwenSigmas":
      return qwen21Sigmas(value);
    case "secondsToFrames":
      return secondsToFrames(value, binding.fps || 16);
    case "secondsToFrames17":
      return secondsToFrames17(value, binding.fps || 24);
    case "snap16":
      return Math.max(16, Math.ceil(Number(value) / 16) * 16);
    case "snap32":
      return Math.max(32, Math.round(Number(value) / 32) * 32);
    case "round":
      return Math.round(Number(value));
    case "int":
      return Math.trunc(Number(value));
    case "invert10":
      return 10 - Number(value);
    case "boolean":
      return Boolean(value);
    default:
      return value;
  }
}

function imageValue(uploaded) {
  if (!uploaded) return undefined;
  return uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name;
}

function nextGatewayLoadId(workflow) {
  let id = 9101;
  while (workflow[String(id)]) id += 1;
  return String(id);
}

/** 按原值类型把前端传来的字符串/数字收敛好，避免 INT 输入拿到 "7" 之类导致 ComfyUI 校验失败。 */
function coerceLike(value, current) {
  if (typeof current === "number") {
    const num = Number(value);
    return Number.isFinite(num) ? num : current;
  }
  if (typeof current === "boolean") {
    if (typeof value === "boolean") return value;
    return /^(true|1|yes|on)$/i.test(String(value));
  }
  if (typeof current === "string") return String(value);
  return value;
}

/**
 * 直接按 "节点id.输入名" 覆盖任意节点输入（卡片上的「全部节点参数」）。
 * 只覆盖标量输入；已经被连线（数组）占用的输入不动，避免把图改断。
 */
function applyNodeOverrides(workflow, params) {
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null) continue;
    const matched = /^(\d+)\.([A-Za-z0-9_]+)$/.exec(String(key));
    if (!matched) continue;
    const node = workflow[matched[1]];
    const input = matched[2];
    if (!node?.inputs || !(input in node.inputs)) continue;
    if (Array.isArray(node.inputs[input])) continue;
    node.inputs[input] = coerceLike(value, node.inputs[input]);
  }
}

/**
 * 用上传的音频替换工作流自带的音轨。
 * entry.audioTrack 形如 { node: "299", input: "audio" }；传 true 时自动找第一个 audio 连线输入。
 */
function applyAudioTrack(workflow, entry, context) {
  const uploaded = context.uploadedAudios?.[0];
  if (!uploaded) return false;
  const track = entry?.audioTrack;
  if (!track) return false;
  const audioMode = String(context.params?.audioTrack || "").toLowerCase();
  if (audioMode === "generated") return false;
  // 工作流已经有「参考音频」槽位时，上传的音频默认只作为参考喂给模型，
  // 不再顶掉成片音轨；真要替换音轨得显式写 audioTrack=replace。
  const hasReferenceAudioSlots = Object.values(entry?.bindings || {}).some(
    (binding) => binding && binding.array && (binding.from === "audio" || binding.loadType === "audio"),
  );
  if (hasReferenceAudioSlots && audioMode !== "replace") return false;

  let target = null;
  if (track === true) {
    for (const [nodeId, node] of Object.entries(workflow)) {
      const value = node?.inputs?.audio;
      if (Array.isArray(value)) {
        target = { nodeId, input: "audio" };
        break;
      }
    }
  } else if (track.node && track.input) {
    target = { nodeId: String(track.node), input: String(track.input) };
  }
  if (!target) return false;
  const node = workflow[target.nodeId];
  if (!node?.inputs) return false;
  if (!(target.input in node.inputs)) return false;

  const loadId = nextGatewayLoadId(workflow);
  workflow[loadId] = {
    class_type: "LoadAudio",
    inputs: { audio: imageValue(uploaded) },
    _meta: { title: "Gateway Audio Track" },
  };
  node.inputs[target.input] = [loadId, 0];
  return true;
}

const OUTPUT_CLASS_RE = /^(Save|Preview)|^(VHS_VideoCombine|VHS_SaveVideo|CreateVideo|H3_CreateVideo)/;
const MEDIA_LOADER_CLASSES = new Set(["LoadImage", "LoadVideo", "LoadAudio", "VHS_LoadVideo", "VHS_LoadAudio"]);

/**
 * 删掉「没人用」的加载节点。
 * 工作流 json 里常残留作者上次跑图时留下的 LoadImage 文件名，如果卡片上没上传图片、
 * 绑定又把连线清掉了，这些节点就变成孤岛；ComfyUI 虽然不会执行它们，但一旦有别的
 * 节点还连着就会把上次的图带进新任务。这里做一次可达性清理，只动媒体加载类节点。
 */
function pruneUnreachableMediaLoaders(workflow) {
  const sinks = Object.entries(workflow).filter(([, node]) => OUTPUT_CLASS_RE.test(String(node?.class_type || "")));
  if (!sinks.length) return;
  const reachable = new Set();
  const queue = sinks.map(([id]) => String(id));
  while (queue.length) {
    const id = queue.pop();
    if (reachable.has(id) || !workflow[id]) continue;
    reachable.add(id);
    for (const value of Object.values(workflow[id].inputs || {})) {
      if (Array.isArray(value) && value.length >= 1) {
        const source = String(value[0]);
        if (workflow[source] && !reachable.has(source)) queue.push(source);
      }
    }
  }
  for (const [id, node] of Object.entries(workflow)) {
    if (reachable.has(id)) continue;
    if (MEDIA_LOADER_CLASSES.has(String(node?.class_type || ""))) delete workflow[id];
  }
}

export function applyBindings(workflow, entry, context, { logger, stats } = {}) {
  const next = deepClone(workflow);

  for (const [key, value] of Object.entries(entry.defaults || {})) {
    const [nodeId, input] = String(key).split(".");
    if (next[nodeId]?.inputs && input in next[nodeId].inputs) next[nodeId].inputs[input] = value;
  }

  for (const [key, binding] of Object.entries(entry.bindings || {})) {
    if (!binding || !binding.node || !binding.input) continue;
    if (Array.isArray(binding.modes) && !binding.modes.map(String).includes(String(context.mode || ""))) continue;
    const node = next[binding.node];
    const isImageBinding = binding.from === "image" || binding.imageIndex !== undefined;
    if (!node?.inputs || (!(binding.input in node.inputs) && !isImageBinding && !binding.array)) {
      logger?.warn?.(`binding ${key} 指向 ${binding.node}.${binding.input}，但工作流里没有这个输入，已跳过。`);
      continue;
    }

    if (binding.frameMode) {
      const images = (context.uploadedImages || []).slice(0, Number(binding.max || 2));
      const mode = String(context.params?.frameMode || (images.length >= 2 ? "both" : "first"));
      delete node.inputs[binding.firstInput || "first_frame"];
      delete node.inputs[binding.lastInput || "last_frame"];
      if (mode === "text") continue;
      const need = mode === "both" ? 2 : 1;
      if (images.length < need) {
        throw new BindingError(`首尾帧模式需要 ${need} 张图，但请求里只有 ${images.length} 张。`, { code: "missing_reference_image" });
      }
      const targets = [];
      if (mode === "first" || mode === "both") targets.push([binding.firstInput || "first_frame", images[0]]);
      if (mode === "last") targets.push([binding.lastInput || "last_frame", images[0]]);
      if (mode === "both") targets.push([binding.lastInput || "last_frame", images[1]]);
      for (const [input, uploaded] of targets) {
        const loadNodeId = nextGatewayLoadId(next);
        next[loadNodeId] = {
          class_type: "LoadImage",
          inputs: { image: imageValue(uploaded) },
          _meta: { title: `Gateway Frame ${input}` },
        };
        node.inputs[input] = [loadNodeId, 0];
      }
      continue;
    }

    if (binding.from === "audio" && !binding.array) {
      const index = Number.isInteger(binding.audioIndex) ? binding.audioIndex : 0;
      const uploaded = context.uploadedAudios?.[index];
      const value = imageValue(uploaded);
      if (value !== undefined) {
        // LoadAudio 的 audio 是 widget（文件名），不能塞 socket 数组，只能直接写值。
        node.inputs[binding.input] = value;
      } else if (binding.required) {
        throw new BindingError(`工作流 ${entry.name} 缺少输入音频。`, { code: "missing_reference_media" });
      }
      continue;
    }

    if (binding.from === "video" && !binding.array) {
      const index = Number.isInteger(binding.videoIndex) ? binding.videoIndex : 0;
      const uploaded = context.uploadedVideos?.[index];
      const value = imageValue(uploaded);
      if (value !== undefined) {
        node.inputs[binding.input] = value;
      } else if (binding.required) {
        throw new BindingError(`工作流 ${entry.name} 缺少输入视频。`, { code: "missing_reference_media" });
      }
      continue;
    }

    if (binding.array) {
      const isVideo = binding.loadType === "video" || binding.from === "video";
      const isAudio = binding.loadType === "audio" || binding.from === "audio";
      const media = (isVideo ? context.uploadedVideos : isAudio ? context.uploadedAudios : context.uploadedImages) || [];
      const selected = media.slice(0, Number(binding.max || 8));
      const min = Number(binding.min || 0);
      if (selected.length < min) {
        throw new BindingError(`工作流需要至少 ${min} 个参考素材，但请求里只有 ${selected.length} 个。`, { code: "missing_reference_media" });
      }
      const prefix = String(binding.inputPrefix || binding.input || "ref_images.ref_image_");
      const indexBase = Number.isInteger(binding.indexBase) ? binding.indexBase : 0;
      for (const input of Object.keys(node.inputs)) {
        if (input.startsWith(prefix)) delete node.inputs[input];
      }
      selected.forEach((uploaded, index) => {
        const loadNodeId = nextGatewayLoadId(next);
        if (isVideo && binding.loader === "native") {
          next[loadNodeId] = {
            class_type: "LoadVideo",
            inputs: { file: imageValue(uploaded) },
            _meta: { title: `Gateway Video ${index + 1}` },
          };
          const componentsId = nextGatewayLoadId(next);
          next[componentsId] = {
            class_type: "GetVideoComponents",
            inputs: { video: [loadNodeId, 0] },
            _meta: { title: `Gateway Video Frames ${index + 1}` },
          };
          node.inputs[`${prefix}${indexBase + index}`] = [componentsId, 0];
          if (binding.sourceLengthInput) {
            const frames = Math.round(Number(context.sourceVideoFrames));
            if (Number.isFinite(frames) && frames > 0) node.inputs[binding.sourceLengthInput] = frames;
          }
          return;
        }
        if (isVideo) {
          next[loadNodeId] = {
            class_type: "VHS_LoadVideo",
            inputs: {
              video: imageValue(uploaded),
              force_rate: Number(binding.forceRate ?? 0),
              custom_width: 0,
              custom_height: 0,
              frame_load_cap: 0,
              skip_first_frames: 0,
              select_every_nth: 1,
              format: "AnimateDiff",
            },
            _meta: { title: `Gateway Video ${index + 1}` },
          };
        } else if (isAudio) {
          next[loadNodeId] = {
            class_type: "LoadAudio",
            inputs: { audio: imageValue(uploaded) },
            _meta: { title: `Gateway Audio ${index + 1}` },
          };
        } else {
          next[loadNodeId] = {
            class_type: "LoadImage",
            inputs: { image: imageValue(uploaded) },
            _meta: { title: `Gateway Ref ${index + 1}` },
          };
        }
        node.inputs[`${prefix}${indexBase + index}`] = [loadNodeId, 0];
        if (isVideo && binding.audioPrefix) {
          node.inputs[`${binding.audioPrefix}${indexBase + index}`] = [loadNodeId, 2];
        }
        if (isVideo && binding.sourceLengthInput) {
          const sourceLengthOutput = Number.isInteger(binding.sourceLengthOutput) ? binding.sourceLengthOutput : 1;
          node.inputs[binding.sourceLengthInput] = [loadNodeId, sourceLengthOutput];
        }
      });
      continue;
    }

    if (isImageBinding) {
      const index = Number.isInteger(binding.imageIndex) ? binding.imageIndex : 0;
      const uploaded = context.uploadedImages?.[index];
      const value = imageValue(uploaded);
      if (value !== undefined) {
        if (binding.asLink) {
          // H3 的可选帧/参考图是 IMAGE 类型 socket，必须挂 LoadImage 连线，不能直接塞文件名。
          let loadNodeId = binding.loadNodeId;
          if (!loadNodeId) {
            let candidate = 9001;
            while (next[String(candidate)]) candidate += 1;
            loadNodeId = String(candidate);
          }
          next[loadNodeId] = {
            class_type: "LoadImage",
            inputs: { image: value },
            _meta: { title: `Gateway Load ${index + 1}` },
          };
          node.inputs[binding.input] = [loadNodeId, 0];
        } else {
          node.inputs[binding.input] = value;
        }
      } else if (binding.required) {
        throw new BindingError(`工作流 ${entry.name} 需要第 ${index + 1} 张参考图，但请求里没有。`, { code: "missing_reference_image" });
      }
      continue;
    }

    let value;
    if (binding.from) value = resolvePath(context, binding.from);
    else if (key in context) value = context[key];
    // 显式参数优先，没传时退回原来的来源（例如 quality.steps 这样的画质档）。
    if ((value === undefined || value === null || value === "") && binding.fallbackFrom) {
      value = resolvePath(context, binding.fallbackFrom);
    }

    if ((value === undefined || value === null || value === "") && binding.random) value = crypto.randomInt(1, 2147483647);
    if ((value === undefined || value === null || value === "") && binding.default !== undefined) value = binding.default;
    if (value === undefined || value === null) {
      if (binding.required) throw new BindingError(`缺少必填参数：${key}`, { code: "missing_parameter" });
      continue;
    }
    if (binding.map && Object.prototype.hasOwnProperty.call(binding.map, value)) value = binding.map[value];
    value = applyTransform(value, binding);
    node.inputs[binding.input] = value;
    if (key === "seed") {
      context.usedSeed = value;
      if (stats) stats.seed = value;
    }
  }

  // 卡片上的「全部节点参数」优先级最高：显式指定了就用它覆盖绑定结果。
  applyNodeOverrides(next, context.params);
  if (context.uploadedAudios?.length && applyAudioTrack(next, entry, context)) {
    logger?.info?.(`音轨已替换为上传音频：${context.uploadedAudios[0]?.name || ""}`);
  }

  pruneUnreachableMediaLoaders(next);

  const outputSize = entry.outputSize?.fromSize ? context.size : context.outputSize;
  const nativeResolution = Math.max(256, Math.round((Number(context.params?.resolution) || 1024) / 32) * 32);
  const skipNativeSquare = Boolean(
    entry.outputSize?.skipNativeSquare &&
    outputSize &&
    outputSize.width === outputSize.height &&
    Math.round(outputSize.width / 32) * 32 === nativeResolution,
  );
  if (entry.outputSize && outputSize && !skipNativeSquare) {
    const sizeNode = next[entry.outputSize.node];
    const latentNode = next[entry.outputSize.latentNode];
    if (sizeNode?.inputs && latentNode?.inputs) {
      const snap = (value) => Math.max(256, Math.round(Number(value) / 32) * 32);
      sizeNode.inputs.width = snap(outputSize.width);
      sizeNode.inputs.height = snap(outputSize.height);
      latentNode.inputs[entry.outputSize.latentInput || "latent_image"] = [entry.outputSize.latentSource || entry.outputSize.node, 0];
    }
  }

  return next;
}

export { secondsToFrames, secondsToFrames17 };
