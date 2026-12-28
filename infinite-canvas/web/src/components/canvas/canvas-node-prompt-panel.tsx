import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, ChevronRight, LoaderCircle, Maximize2, ScanText, Sparkles, Square, X } from "lucide-react";
import { Button, message, Modal, Tooltip } from "antd";
import { useTranslation } from "react-i18next";

import { BaseModelPicker, ModelPicker, WorkflowModelPicker } from "@/components/model-picker";
import { channelModelOf, defaultConfig, modelImageInputs, modelOptionLabel, modelOptionName, resolveModelForCapability, selectableModelsByCapability, useConfigStore, useEffectiveConfig, workflowModelOptions, type AiConfig } from "@/stores/use-config-store";

import { useCanvasTheme } from "@/lib/canvas/use-canvas-theme";
import { onCanvasEvent } from "@/lib/canvas/canvas-event-bus";
import { CanvasImageSettingsPopover } from "./canvas-image-settings-popover";
import { CanvasImagePresetsPopover } from "./canvas-image-presets-popover";
import { CanvasAudioSettingsPopover, type CanvasAudioSettingKey } from "./canvas-audio-settings-popover";
import { CanvasVideoSettingsPopover } from "./canvas-video-settings-popover";
import { CanvasContinuationQuickButton } from "./canvas-continuation-quick-button";
import { CanvasTextSettingsPopover } from "./canvas-text-settings-popover";
import { CanvasNodeType, type CanvasGenerationMode, type CanvasNodeData } from "@/types/canvas";
import type { CanvasResourceReference } from "@/lib/canvas/canvas-resource-references";
import { resolveCanvasReferenceImages } from "@/lib/canvas/canvas-resource-references";
import { requestImageCaption, requestImagePromptOptimize, requestPromptOptimize, type ImageCaptionEngine, type PromptOptimizeMode } from "@/services/api/image";
import { videoModelForWorkflow, videoModelModePatch, baseVideoWorkflowId } from "@/lib/canvas/video-model-mode";
import { mergeNodeParams } from "@/lib/canvas/canvas-generation-helpers";
import { CanvasNodeReferenceBar } from "./canvas-node-reference-bar";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { PromptOptimizeOptions, type PromptOptimizeTarget } from "./prompt-optimize-options";
import { abortCaptionJob, hasCaptionJob, registerCaptionJob, releaseCaptionJob } from "@/lib/canvas/caption-jobs";
import { abortPromptOptimizeJob, hasPromptOptimizeJob, registerPromptOptimizeJob, releasePromptOptimizeJob } from "@/lib/canvas/prompt-optimize-jobs";
import { usePromptCapabilities } from "@/hooks/use-prompt-capabilities";
import { resolveEntityPrompt, stripEntityBlocks } from "@/lib/studio/entity-mentions";
import type { StudioEntity } from "@/types/studio";
import { STUDIO_ENTITY_KIND_LABEL } from "@/types/studio";
import { createPortal } from "react-dom";

export type CanvasNodeGenerationMode = CanvasGenerationMode;

/** 找一个真正带图片输入口的图像模型，供连了参考图时自动从文生图切到图生图 */
function findImageToImageModel(config: AiConfig): string | undefined {
    const candidates = [...workflowModelOptions(config, "image"), ...selectableModelsByCapability(config, "image")];
    const supportsImage = (value: string) => {
        const inputs = modelImageInputs(config, value);
        return typeof inputs === "number" && inputs > 0;
    };
    const preferred = candidates.find((value) => /h3-image|图生图/i.test(`${value} ${channelModelOf(config, value)?.model.label || ""}`) && supportsImage(value));
    return preferred || candidates.find(supportsImage);
}

type CanvasNodePromptPanelProps = {
    node: CanvasNodeData;
    isRunning: boolean;
    onPromptChange: (nodeId: string, prompt: string) => void;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => void;
    onGenerate: (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => void;
    onStop: (nodeId: string) => void;
    mentionReferences?: CanvasResourceReference[];
    /** 设定卡（角色/场景/道具）的 @ 引用条目，只进 @ 菜单，不自动拼进提示词 */
    entityReferences?: CanvasResourceReference[];
    /** 设定卡本体，生成时用来把 @名称 展开成卡片当前内容 */
    entities?: StudioEntity[];
    /** 设定卡主图（实体 id → 图片 URL），给 @ 引用显示小缩略图 */
    entityThumbs?: Record<string, string>;
    nodes: CanvasNodeData[];
    connectedNodes?: CanvasNodeData[];
    onDisconnectReference?: (fromNodeId: string, toNodeId: string) => void;
    onStartReferenceSelection?: (nodeId: string) => void;
    onImageSettingsOpenChange?: (open: boolean) => void;
    onOpenMaskEditor?: (nodeId: string) => void;
    onOpenOutpaintEditor?: (nodeId: string) => void;
    onOpenMossLayoutEditor?: (nodeId: string) => void;
    modeOverride?: CanvasNodeGenerationMode; // Plugin nodes set their generation type through useBuiltinPanel.mode.
};

export function CanvasNodePromptPanel({ node, nodes, isRunning, onPromptChange, onConfigChange, onGenerate, onStop, mentionReferences = [], entityReferences = [], entities = [], entityThumbs = {}, connectedNodes = [], onDisconnectReference, onStartReferenceSelection, onImageSettingsOpenChange, onOpenMaskEditor, onOpenOutpaintEditor, onOpenMossLayoutEditor, modeOverride }: CanvasNodePromptPanelProps) {
    const { t } = useTranslation();
    const globalConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const { capabilities, engineAvailable } = usePromptCapabilities();
    const theme = useCanvasTheme();
    const mode = modeOverride ?? defaultMode(node.type);
    const config = buildNodeConfig(globalConfig, node, mode);
    // 默认不自动带设定卡：正文提到名字不再追加卡片块，只有显式 @卡名 才展开。
    // 自动追加会把【人物·X】拼到提示词末尾，覆盖正文人物设定（老头被写成壮汉）；需要的节点可单独打开。
    const entityAutoRefs = node.metadata?.entityAutoRefs === true;
    const inheritedReferenceNodes = useMemo(() => {
        const references = node.metadata?.references || [];
        if (!references.length) return [];
        const keys = new Set(references);
        return nodes.filter((candidate) => {
            if (candidate.id === node.id) return false;
            const candidateKeys = [candidate.metadata?.storageKey, candidate.metadata?.content, ...(candidate.metadata?.images || []).flatMap((image) => [image.storageKey, image.content])].filter((key): key is string => Boolean(key));
            return candidateKeys.some((key) => keys.has(key));
        });
    }, [node.id, node.metadata?.references, nodes]);
    const hasTextContent = node.type === CanvasNodeType.Text && Boolean(node.metadata?.content?.trim());
    const hasImageContent = node.type === CanvasNodeType.Image && Boolean(node.metadata?.content);
    const isEditingExistingContent = hasTextContent || hasImageContent;
    const [prompt, setPrompt] = useState(node.metadata?.composerContent ?? node.metadata?.prompt ?? "");
    const [negative, setNegative] = useState(node.metadata?.negativePrompt ?? "");
    const [draft, setDraft] = useState(prompt);
    const draftRef = useRef(draft);
    const promptRef = useRef(prompt);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    draftRef.current = draft;
    promptRef.current = prompt;
    const [expanded, setExpanded] = useState(false);
    const [optimizeOptionsOpen, setOptimizeOptionsOpen] = useState(false);
    const lastAutoPromptRef = useRef("");
    const imageReferences = mentionReferences.filter((reference) => reference.kind === "image");
    const referencePrompt = mentionReferences
        .filter((reference) => reference.kind === "text" && reference.text?.trim())
        .map((reference) => reference.text!.trim())
        .join("\n\n");
    const captionEngine = node.metadata?.captionEngine;
    const rawWorkflowId = channelModelOf(config, config.model)?.model.workflowId || modelOptionName(config.model);
    const workflowId = baseVideoWorkflowId(rawWorkflowId);
    const isNoVdnModel = rawWorkflowId !== workflowId;
    const isH3T2V = mode === "video" && workflowId === "video-h3-t2v";
    const isH3Reference = workflowId === "video" || workflowId === "video-h3-ref2va" || workflowId === "video-h3-character-swap";
    const isCharacterSwap = workflowId === "video-h3-character-swap";
    const sourceVideoReference = mentionReferences.find((reference) => reference.kind === "video");
    const sourceVideoNode = sourceVideoReference ? nodes.find((item) => item.id === sourceVideoReference.nodeId) : undefined;
    const sourceVideoDurationSeconds = sourceVideoNode?.metadata?.durationMs && sourceVideoNode.metadata.durationMs > 0 ? sourceVideoNode.metadata.durationMs / 1000 : undefined;
    const isH3 = mode === "video" && (workflowId === "video" || workflowId === "video-h3-t2v" || workflowId === "video-h3-frames" || workflowId === "video-h3-fast" || isH3Reference);
    const isImage = mode === "image";
    const [optimizeTarget, setOptimizeTarget] = useState<PromptOptimizeTarget>(isImage ? "image" : "h3");
    const [h3TaskType, setH3TaskType] = useState<PromptOptimizeMode>("全参考模式(Reference to Video)");
    const [h3Duration, setH3Duration] = useState(5);
    const [h3ReferenceNote, setH3ReferenceNote] = useState("");
    const imageInputLimit = modelImageInputs(config, config.model || config.imageModel) ?? (workflowId === "video" ? 9 : undefined);
    const imageModeValue = String(config.imageMode || "").trim();
    const textOnlyImageMode = isImage && imageModeValue === "t2i";
    const usesImageReferences = textOnlyImageMode ? false : imageInputLimit === undefined ? !isH3T2V : imageInputLimit > 0;
    const optimizeStatus = node.metadata?.promptOptimizeStatus;
    const optimizeRunning = optimizeStatus === "running";
    const optimizeResult = node.metadata?.promptOptimizePrompt || "";
    const optimizeError = node.metadata?.promptOptimizeError || "";
    const originalPrompt = node.metadata?.promptOptimizeSource?.trim() || "";
    const promptPlaceholder =
        workflowId === "video-h3-character-swap"
            ? t("canvas.promptPanel.characterSwapHint")
            : t(`canvas.promptPanel.${mode === "image" && hasImageContent ? "editImage" : mode === "text" && hasTextContent ? "editText" : mode}`);
    const canOptimize = isH3 && Boolean(draft.trim()) && !isRunning && !optimizeRunning;
    const canOptimizeImage = isImage && Boolean(draft.trim()) && !isRunning && !optimizeRunning;
    const optimizeEngine = config.promptApiEngine === "cloud" ? "cloud" : "local";
    const optimizeLanguage = config.promptOptimizeLanguage === "en" ? "en" : "zh";
    const optimizeCloudReady = Boolean((config.promptCloudBaseUrl || "").trim() && (config.promptCloudApiKey || "").trim() && (config.promptCloudModel || "").trim());
    const captionReady = mode === "text" && Boolean(captionEngine);
    const captionStatus = mode === "text" ? node.metadata?.captionStatus : undefined;
    const captionRunning = mode === "text" && captionStatus === "running";
    const captionResult = mode === "text" ? node.metadata?.captionPrompt || "" : "";
    const captionError = mode === "text" ? node.metadata?.captionError || "" : "";
    const captionEngineUsed = node.metadata?.captionEngineUsed || captionEngine || "qwen35";
    const captionQwenReady = engineAvailable("qwen");
    const captionFlorenceReady = engineAvailable("florence");
    const captionLocalCapability = captionEngine === "qwen35" ? capabilities?.engines.qwen : captionEngine === "florence" ? capabilities?.engines.florence : null;
    const captionLocalReady = captionEngine === "cloud" ? true : captionEngine === "qwen35" ? captionQwenReady : captionEngine === "florence" ? captionFlorenceReady : true;
    const canCaption = mode === "text" && Boolean(captionEngine) && captionLocalReady && (captionEngine !== "cloud" || optimizeCloudReady) && imageReferences.length > 0 && !isRunning && !captionRunning;
    const hasMediaReferences = mentionReferences.some((reference) => reference.kind !== "text");
    const textVideoHasReferences = isH3T2V && hasMediaReferences;
    const refsWarningDismissed = Boolean(node.metadata?.refsWarningDismissed);
    const sourceVideoTooLong = Boolean(sourceVideoNode?.metadata?.durationMs && sourceVideoNode.metadata.durationMs > 15000);
    const frameMode: "first" | "last" | "both" =
        node.metadata?.frameMode === "last" || node.metadata?.frameMode === "both" || node.metadata?.frameMode === "first"
            ? node.metadata.frameMode
            : imageReferences.length >= 2
              ? "both"
              : "first";
    const changeVideoMode = (value: "text" | "frames" | "reference") => {
        if (workflowId === "video") {
            onConfigChange(node.id, { videoMode: "reference" });
            return;
        }
        if (workflowId === "video-h3-fast") {
            onConfigChange(node.id, { videoMode: value, ...(value === "frames" ? { frameMode } : {}) });
            return;
        }
        const baseId = value === "reference" ? "video-h3-ref2va" : value === "frames" ? "video-h3-frames" : "video-h3-t2v";
        const nextModel = videoModelForWorkflow(config, baseId, { noVdn: isNoVdnModel });
        onConfigChange(node.id, { ...(nextModel ? { model: nextModel } : {}), videoMode: value, ...(value === "frames" ? { frameMode } : {}) });
    };

    // Restore prompts only when switching nodes; preserve the current input after generation on the same node.
    useEffect(() => {
        const initial = node.metadata?.composerContent ?? node.metadata?.prompt ?? "";
        setPrompt(initial);
        setDraft(initial);
        setNegative(node.metadata?.negativePrompt ?? "");
        setOptimizeTarget(isImage ? "image" : "h3");
        setH3TaskType(isImage ? "全参考模式(Reference to Video)" : optimizeDefaults().taskType);
        setH3Duration(isImage ? 5 : optimizeDefaults().duration);
        setH3ReferenceNote("");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.id, isImage]);

    useEffect(() => {
        const off = onCanvasEvent("canvas:h3-prompt", (payload) => {
            const payloadNodeId = (payload as { nodeId?: string } | undefined)?.nodeId;
            if (payloadNodeId !== node.id || !isImage) return;
            setOptimizeTarget("h3");
            setH3TaskType("全参考模式(Reference to Video)");
            setOptimizeOptionsOpen(true);
        });
        return () => {
            off();
        };
    }, [node.id, isImage]);

    const commitPrompt = (value = textareaRef.current?.value ?? draft) => {
        if (value === promptRef.current) return;
        setPrompt(value);
        if (isEditingExistingContent) onConfigChange(node.id, { composerContent: value });
        else onPromptChange(node.id, value);
    };

    const commitPromptRef = useRef(commitPrompt);
    commitPromptRef.current = commitPrompt;

    useEffect(() => {
        const commitOnOutsidePointer = (event: PointerEvent) => {
            if (panelRef.current?.contains(event.target as Node)) return;
            commitPromptRef.current();
        };
        document.addEventListener("pointerdown", commitOnOutsidePointer, true);
        return () => document.removeEventListener("pointerdown", commitOnOutsidePointer, true);
    }, []);

    const updatePrompt = (value: string) => {
        setDraft(value);
        setPrompt(value);
        if (isEditingExistingContent) onConfigChange(node.id, { composerContent: value });
        else onPromptChange(node.id, value);
    };

    const applyPromptResult = (value: string) => {
        setDraft(value);
        setPrompt(value);
        if (mode === "text" && node.type === CanvasNodeType.Text) {
            const texts = node.metadata?.texts || [];
            const primaryId = node.metadata?.primaryTextId || texts[0]?.id;
            const nextTexts = texts.length ? texts.map((text) => (text.id === primaryId ? { ...text, content: value } : text)) : undefined;
            onConfigChange(node.id, { content: value, prompt: value, composerContent: value, ...(nextTexts ? { texts: nextTexts } : {}) });
            return;
        }
        if (isEditingExistingContent) onConfigChange(node.id, { composerContent: value });
        else onPromptChange(node.id, value);
    };

    useEffect(() => {
        if (mode !== "image" && mode !== "video") return;
        const next = referencePrompt.trim();
        if (!next) return;
        const previous = lastAutoPromptRef.current;
        if (next === previous) return;
        const current = draftRef.current.trim();
        lastAutoPromptRef.current = next;
        if (!current) {
            updatePrompt(next);
            return;
        }
        if (previous && current.includes(previous)) {
            updatePrompt(current.replace(previous, next));
            return;
        }
        if (!current.includes(next)) updatePrompt(`${current}\n\n${next}`);
        // Sync on connection and when the source text changes, without dropping manual additions.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, referencePrompt]);

    useEffect(() => {
        if (!textVideoHasReferences && node.metadata?.refsWarningDismissed) onConfigChange(node.id, { refsWarningDismissed: undefined });
    }, [node.id, node.metadata?.refsWarningDismissed, onConfigChange, textVideoHasReferences]);

    const submit = () => {
        const raw = draft.trim();
        if (!raw || isRunning) return;
        // 正文里若已存着卡片块，先切掉再展开——避免【人物·X】被一路带进生成；@名称 仍原地展开。
        const expanded = resolveEntityPrompt(stripEntityBlocks(raw), entities, { auto: entityAutoRefs });
        const text = expanded.text.trim();
        if (expanded.unresolved.length) {
            message.warning(`未找到设定卡：${expanded.unresolved.map((name) => `@${name}`).join("、")}`);
        }
        if (textVideoHasReferences) {
            message.warning(t("canvas.promptPanel.videoTextRefsWarning"));
            return;
        }
        commitPrompt(draft);
        if (isImage && negative.trim() !== String(node.metadata?.negativePrompt ?? "").trim()) {
            onConfigChange(node.id, { negativePrompt: negative.trim() });
        }
        if (mode === "image" && workflowId === "image-qwen21") {
            const baseAvailable = imageReferences.length > 0 || Boolean(node.metadata?.content);
            // 遮罩导出节点本身没有底图，但存了「底图 + 遮罩」两条参考；直接按原参考重跑。
            const storedMask = !node.metadata?.content && (node.metadata?.references?.length || 0) >= 2;
            if (config.imageMode === "inpaint" || config.imageMode === "remove") {
                if (!baseAvailable) {
                    message.warning(t("canvas.promptPanel.imageBaseRequired"));
                    return;
                }
                if (storedMask) {
                    onGenerate(node.id, mode, text);
                    return;
                }
                onOpenMaskEditor?.(node.id);
                return;
            }
            if (config.imageMode === "outpaint") {
                if (!baseAvailable) {
                    message.warning(t("canvas.promptPanel.imageBaseRequired"));
                    return;
                }
                onOpenOutpaintEditor?.(node.id);
                return;
            }
        }
        onGenerate(node.id, mode, text);
    };

    const optimizeDefaults = () => {
        const refLimit = imageInputLimit ?? (isH3Reference ? 6 : 2);
        const selectedRefs = usesImageReferences ? imageReferences.slice(0, Math.max(1, refLimit)) : [];
        const videoCount = Math.min(1, mentionReferences.filter((reference) => reference.kind === "video").length);
        const audioCount = Math.min(workflowId === "video" ? 3 : 2, mentionReferences.filter((reference) => reference.kind === "audio").length);
        const referenceNote =
            isH3Reference
                ? [`参考图片 ${selectedRefs.length} 张`, videoCount ? `参考视频 ${videoCount} 段` : "", audioCount ? `参考音频 ${audioCount} 段` : ""].filter(Boolean).join("；")
                : "";
        const taskType: PromptOptimizeMode =
            isH3Reference
                ? "全参考模式(Reference to Video)"
                : workflowId === "video-h3-t2v"
                  ? "文生视频(T2VA)"
                  : frameMode === "last"
                    ? "尾帧图生视频(L2VA)"
                    : frameMode === "both" && selectedRefs.length >= 2
                      ? "首尾帧视频(FL2VA)"
                      : "首帧图生视频(I2VA)";
        return { selectedRefs, referenceNote, taskType, duration: isCharacterSwap ? sourceVideoDurationSeconds ?? (Number(config.videoSeconds) || 5) : Number(config.videoSeconds) || 5 };
    };

    const openOptimizeOptions = () => {
        setOptimizeOptionsOpen(true);
    };

    const optimizePrompt = async (overrides?: { taskType?: PromptOptimizeMode; duration?: number; referenceNote?: string; includeSelf?: boolean }) => {
        const text = resolveEntityPrompt(draft.trim(), entities, { auto: entityAutoRefs }).text.trim();
        if (!text || optimizeRunning) return;
        commitPrompt(draft);
        const defaults = optimizeDefaults();
        const taskType = overrides?.taskType ?? defaults.taskType;
        const duration = overrides?.duration ?? defaults.duration;
        let referenceNote = overrides?.referenceNote?.trim() || defaults.referenceNote;
        let selectedRefs = defaults.selectedRefs;
        if (overrides?.includeSelf && isImage && node.metadata?.content) {
            const selfRef: CanvasResourceReference = {
                id: `canvas:${node.id}`,
                nodeId: node.id,
                kind: "image",
                label: t("canvas.composer.resources.image", { index: 1 }),
                title: node.title || node.id,
                previewUrl: node.metadata.content,
                active: true,
            };
            selectedRefs = [selfRef, ...selectedRefs.filter((reference) => reference.nodeId !== node.id)].slice(0, Math.max(1, imageInputLimit ?? 8));
            // 自己插到首位后整组按新顺序重编号：否则原来那张「图片 1」变到第二位却仍叫图片 1，和 <Picture N> 全错位
            selectedRefs = selectedRefs.map((reference, index) => (reference.kind === "image" ? { ...reference, label: t("canvas.composer.resources.image", { index: index + 1 }) } : reference));
            if (!referenceNote) {
                const imageCount = selectedRefs.filter((reference) => reference.kind === "image").length;
                referenceNote =
                    imageCount > 1
                        ? `参考图片 ${imageCount} 张：<Picture 1> 为当前图片，其余按挂载顺序编号（<Picture 2> 起），提供人物/场景外观与构图锚点。`
                        : "参考图片 1 张：<Picture 1> 为当前图片，提供人物/场景外观与构图锚点。";
            }
        }
        const cloud = {
            baseUrl: (config.promptCloudBaseUrl || "").trim(),
            apiKey: (config.promptCloudApiKey || "").trim(),
            model: (config.promptCloudModel || "").trim(),
        };
        if (optimizeEngine === "cloud" && !(cloud.baseUrl && cloud.apiKey && cloud.model)) {
            message.warning(t("canvas.promptPanel.optimizeCloudMissing"));
            return;
        }
        setOptimizeOptionsOpen(false);
        const controller = new AbortController();
        registerPromptOptimizeJob(node.id, controller);
        onConfigChange(node.id, { promptOptimizeStatus: "running", promptOptimizeKind: "h3", promptOptimizeSource: originalPrompt || text, promptOptimizePrompt: undefined, promptOptimizeError: undefined });
        try {
            const images = selectedRefs.length ? await resolveCanvasReferenceImages(selectedRefs, nodes) : [];
            const result = await requestPromptOptimize(config, {
                prompt: text,
                mode: taskType,
                duration,
                referenceNote,
                language: optimizeLanguage,
                images,
                engine: optimizeEngine,
                cloud: optimizeEngine === "cloud" ? cloud : undefined,
            }, { signal: controller.signal });
            onConfigChange(node.id, { promptOptimizeStatus: "done", promptOptimizePrompt: result.prompt });
        } catch (error) {
            if (controller.signal.aborted) clearOptimizePreview();
            else onConfigChange(node.id, { promptOptimizeStatus: "error", promptOptimizeError: error instanceof Error ? error.message : t("canvas.promptPanel.optimizeFailed") });
        } finally {
            releasePromptOptimizeJob(node.id, controller);
        }
    };

    const optimizeImagePrompt = async () => {
        const text = draft.trim();
        if (!text || optimizeRunning) return;
        commitPrompt(draft);
        setOptimizeOptionsOpen(false);
        const selectedRefs = usesImageReferences ? imageReferences.slice(0, Math.max(1, imageInputLimit ?? 8)) : [];
        const useCloud = optimizeEngine === "cloud";
        const controller = new AbortController();
        registerPromptOptimizeJob(node.id, controller);
        onConfigChange(node.id, { promptOptimizeStatus: "running", promptOptimizeKind: "image", promptOptimizeSource: originalPrompt || text, promptOptimizePrompt: undefined, promptOptimizeError: undefined });
        try {
            const images = !useCloud && selectedRefs.length ? await resolveCanvasReferenceImages(selectedRefs, nodes) : [];
            const result = await requestImagePromptOptimize(config, {
                prompt: text,
                mode: selectedRefs.length ? "image" : "text",
                language: optimizeLanguage,
                images,
                imageCount: selectedRefs.length,
                engine: optimizeEngine,
                cloud: useCloud
                    ? {
                          baseUrl: (config.promptCloudBaseUrl || "").trim(),
                          apiKey: (config.promptCloudApiKey || "").trim(),
                          model: (config.promptCloudModel || "").trim(),
                      }
                    : undefined,
            }, { signal: controller.signal });
            // 生图优化没有“追加”语义：直接回填到输入框，原手打提示词继续保留。
            applyPromptResult(result.prompt);
            onConfigChange(node.id, { promptOptimizeStatus: undefined, promptOptimizeKind: undefined, promptOptimizePrompt: undefined, promptOptimizeError: undefined, promptOptimizeSource: originalPrompt || text });
        } catch (error) {
            if (controller.signal.aborted) clearOptimizePreview();
            else onConfigChange(node.id, { promptOptimizeStatus: "error", promptOptimizeError: error instanceof Error ? error.message : t("canvas.promptPanel.optimizeFailed") });
        } finally {
            releasePromptOptimizeJob(node.id, controller);
        }
    };

    const startOptimize = () => {
        if (optimizeTarget === "h3") {
            void optimizePrompt({
                taskType: h3TaskType,
                duration: h3Duration,
                referenceNote: h3ReferenceNote.trim() || undefined,
                includeSelf: isImage && !/文生视频|T2VA/i.test(h3TaskType),
            });
            return;
        }
        void optimizeImagePrompt();
    };

    useEffect(() => {
        if (node.metadata?.promptOptimizeStatus !== "running" || hasPromptOptimizeJob(node.id)) return;
        clearOptimizePreview();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [node.id, node.metadata?.promptOptimizeStatus]);

    const clearCaptionPreview = () => {
        onConfigChange(node.id, { captionStatus: undefined, captionPrompt: undefined, captionError: undefined });
    };

    const clearOptimizePreview = () => {
        // 原手打提示词不随预览关闭/生成清理；只有下一次优化才会覆盖。
        onConfigChange(node.id, {
            promptOptimizeStatus: undefined,
            promptOptimizeKind: undefined,
            promptOptimizePrompt: undefined,
            promptOptimizeError: undefined,
        });
    };

    const stopOptimize = () => {
        abortPromptOptimizeJob(node.id);
        clearOptimizePreview();
    };

    const captionPrompt = async () => {
        if (!captionEngine || !canCaption) return;
        const controller = new AbortController();
        registerCaptionJob(node.id, controller);
        onConfigChange(node.id, { captionStatus: "running", captionEngineUsed: captionEngine, captionPrompt: undefined, captionError: undefined });
        try {
            const images = await resolveCanvasReferenceImages(imageReferences.slice(0, 1), nodes);
            if (!images.length) throw new Error(t("canvas.promptPanel.captionNoImage"));
            const result = await requestImageCaption(config, { images, language: "zh", engine: captionEngine, cloud: captionEngine === "cloud" ? { baseUrl: (config.promptCloudBaseUrl || "").trim(), apiKey: (config.promptCloudApiKey || "").trim(), model: (config.promptCloudModel || "").trim() } : undefined }, { signal: controller.signal });
            onConfigChange(node.id, { captionStatus: "done", captionPrompt: result.prompt, captionEngineUsed: result.engine || captionEngine });
        } catch (error) {
            if (controller.signal.aborted) clearCaptionPreview();
            else onConfigChange(node.id, { captionStatus: "error", captionError: error instanceof Error ? error.message : t("canvas.promptPanel.optimizeFailed") });
        } finally {
            releaseCaptionJob(node.id, controller);
        }
    };

    const stopCaption = () => {
        abortCaptionJob(node.id);
        clearCaptionPreview();
    };

    useEffect(() => {
        if (mode !== "text" || node.metadata?.captionStatus !== "running" || hasCaptionJob(node.id)) return;
        // A page reload loses the in-memory controller; do not leave a stale running state.
        clearCaptionPreview();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, node.id, node.metadata?.captionStatus]);

    const openExpandedEditor = () => {
        setExpanded(true);
    };

    return (
        <div
            ref={panelRef}
            data-canvas-no-zoom
            data-onboarding="prompt-panel"
            className="rounded-2xl border p-3 shadow-2xl backdrop-blur"
            style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <CanvasNodeReferenceBar nodeId={node.id} nodes={nodes} connectedNodes={connectedNodes} inheritedNodes={inheritedReferenceNodes} onDisconnect={onDisconnectReference} onStartSelection={onStartReferenceSelection} addDisabled={isH3T2V} addDisabledHint={t("canvas.promptPanel.videoTextAddDisabled")} />
            {textVideoHasReferences && !refsWarningDismissed ? (
                <div className="mb-2 flex items-start gap-2 rounded-lg bg-amber-500/10 px-2 py-1 text-xs leading-4 text-amber-700 dark:text-amber-300">
                    <span className="min-w-0 flex-1">{t("canvas.promptPanel.videoTextRefsWarning")}</span>
                    <button type="button" className="shrink-0 opacity-70 hover:opacity-100" aria-label={t("canvas.promptPanel.dismissHint")} onClick={() => onConfigChange(node.id, { refsWarningDismissed: true })}>
                        <X className="size-3.5" />
                    </button>
                </div>
            ) : null}
            {sourceVideoTooLong && !textVideoHasReferences ? <div className="mb-2 text-xs leading-4 text-amber-600 dark:text-amber-400">{t("canvas.promptPanel.sourceVideoLimit")}</div> : null}
            <CanvasResourceMentionTextarea
                ref={textareaRef}
                value={draft}
                data-onboarding="prompt-input"
                references={mentionReferences}
                extraReferences={entityReferences}
                highlightLabels
                onChange={setDraft}
                onBlur={() => commitPrompt()}
                onSubmit={submit}
                onKeyDown={(event) => event.stopPropagation()}
                containerClassName="!h-40"
                className="thin-scrollbar h-full w-full cursor-text resize-none rounded-xl px-3 py-2 text-sm leading-5 outline-none"
                style={{ background: "transparent", color: theme.node.text }}
                placeholder={promptPlaceholder}
            />
            <EntityMentionHint draft={draft} entities={entities} thumbs={entityThumbs} theme={theme} auto={entityAutoRefs} onToggleAuto={() => onConfigChange(node.id, { entityAutoRefs: !entityAutoRefs })} />

            {isImage ? (
                <div className="mt-2 rounded-xl border px-2.5 py-1.5" style={{ borderColor: "#f59e0b66", background: "rgba(245,158,11,0.06)" }}>
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium" style={{ color: "#f59e0b" }}>
                            {t("canvas.promptPanel.negativePrompt")}
                        </span>
                        {negative.trim() ? (
                            <button type="button" className="text-[10px] opacity-60 hover:opacity-100" style={{ color: theme.node.muted }} onClick={() => { setNegative(""); onConfigChange(node.id, { negativePrompt: "" }); }}>
                                {t("canvas.promptPanel.negativeClear")}
                            </button>
                        ) : null}
                    </div>
                    <textarea
                        className="mt-1 h-9 w-full resize-none bg-transparent text-xs leading-4 outline-none"
                        style={{ color: theme.node.text }}
                        value={negative}
                        placeholder={t("canvas.promptPanel.negativePlaceholder")}
                        onChange={(event) => setNegative(event.target.value)}
                        onBlur={(event) => onConfigChange(node.id, { negativePrompt: event.target.value.trim() })}
                        onKeyDown={(event) => event.stopPropagation()}
                    />
                </div>
            ) : null}

            <div className="mt-2 flex min-w-0 items-center gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Tooltip title={t("canvas.promptPanel.expandEditor")}>
                        <Button type="text" className="!h-8 !w-8 !min-w-8 shrink-0 !rounded-full !bg-transparent !p-0" style={{ color: theme.node.text }} icon={<Maximize2 className="size-3.5" />} onClick={openExpandedEditor} aria-label={t("canvas.promptPanel.expandEditor")} />
                    </Tooltip>
                    {isH3 ? (
                        <Tooltip title={t("canvas.promptPanel.optimizeHint")}>
                            <Button
                                type="text"
                                className="!h-8 shrink-0 !rounded-full !px-2 text-xs"
                                style={{ color: theme.node.text }}
                                icon={optimizeRunning ? <LoaderCircle className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                                disabled={!canOptimize}
                                onClick={() => (optimizeOptionsOpen ? setOptimizeOptionsOpen(false) : openOptimizeOptions())}
                                aria-label={t("canvas.promptPanel.optimize")}
                            >
                                {optimizeRunning ? t("canvas.promptPanel.optimizing") : t("canvas.promptPanel.optimize")}
                            </Button>
                        </Tooltip>
                    ) : null}
                    {isImage ? (
                        <Tooltip title={t("canvas.promptPanel.optimizeImageHint")}>
                            <Button
                                type="text"
                                className="!h-8 shrink-0 !rounded-full !px-2 text-xs"
                                style={{ color: theme.node.text }}
                                icon={optimizeRunning ? <LoaderCircle className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                                disabled={!canOptimizeImage}
                                onClick={() => (optimizeOptionsOpen ? setOptimizeOptionsOpen(false) : openOptimizeOptions())}
                                aria-label={t("canvas.promptPanel.optimizeImage")}
                            >
                                {optimizeRunning ? t("canvas.promptPanel.optimizing") : t("canvas.promptPanel.optimizeImage")}
                            </Button>
                        </Tooltip>
                    ) : null}
                    {mode === "image" ? (
                        <>
                            <div data-onboarding="image-model-picker" className="flex min-w-0 items-center gap-2">
                                <WorkflowModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="image" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                                <BaseModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} className="max-w-[140px]" />
                            </div>
                            <CanvasImagePresetsPopover
                                prompt={draft}
                                onApply={(patch) => {
                                    updatePrompt(patch.prompt);
                                    const configPatch: Partial<CanvasNodeData["metadata"]> = {
                                        ...(patch.size ? { size: patch.size } : {}),
                                        ...(patch.count ? { count: patch.count } : {}),
                                    };
                                    const hasRefs = imageReferences.length > 0;
                                    if (patch.needsReference && !hasRefs) {
                                        message.info("该预设以当前画面为起点，请先连一张参考图再生成");
                                    }
                                    if (hasRefs) {
                                        const inputs = modelImageInputs(config, config.model || config.imageModel);
                                        if (inputs === 0) {
                                            const i2iModel = findImageToImageModel(config);
                                            if (i2iModel) {
                                                configPatch.model = i2iModel;
                                                if (String(config.imageMode || "") === "t2i") configPatch.imageMode = "edit";
                                                message.success(`已连参考图，自动切换到图生图模型：${modelOptionLabel(config, i2iModel)}`);
                                            } else {
                                                message.warning("当前模型不支持图生图，请手动选择支持图生图的模型");
                                            }
                                        }
                                    }
                                    onConfigChange(node.id, configPatch);
                                }}
                            />
                            <CanvasImageSettingsPopover
                                config={config}
                                placement="topLeft"
                                buttonClassName="!h-10 !max-w-[170px] !justify-start !rounded-full !px-3"
                                onConfigChange={(key, value) => onConfigChange(node.id, key === "count" ? { count: Number(value) || 1 } : { [key]: value })}
                                onParamsChange={(params) => onConfigChange(node.id, { params: mergeNodeParams(node.metadata?.params, params) })}
                                onMissingConfig={() => openConfigDialog(true)}
                                onOpenChange={onImageSettingsOpenChange}
                                onOpenMaskEditor={() => onOpenMaskEditor?.(node.id)}
                                onOpenOutpaintEditor={() => onOpenOutpaintEditor?.(node.id)}
                                onOpenMossLayoutEditor={() => onOpenMossLayoutEditor?.(node.id)}
                            />
                        </>
                    ) : mode === "video" ? (
                        <>
                            <WorkflowModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, videoModelModePatch(config, model))} capability="video" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <BaseModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} className="max-w-[140px]" />
                            <CanvasVideoSettingsPopover
                                config={config}
                                buttonClassName="!h-10 !min-w-0 !max-w-[200px] !justify-start !rounded-full !px-2"
                                onConfigChange={(key, value) => onConfigChange(node.id, videoConfigPatch(key, value))}
                                onParamsChange={(params) => onConfigChange(node.id, { params: mergeNodeParams(node.metadata?.params, params) })}
                                frameMode={frameMode}
                                onFrameModeChange={(value) => onConfigChange(node.id, { frameMode: value })}
                                onModeChange={changeVideoMode}
                                audioNames={mentionReferences.filter((reference) => reference.kind === "audio").map((reference) => reference.title)}
                                durationLocked={isCharacterSwap}
                                sourceDurationSeconds={sourceVideoDurationSeconds}
                            />
                            <CanvasContinuationQuickButton node={node} config={config} onConfigChange={onConfigChange} />
                        </>
                    ) : mode === "audio" ? (
                        <>
                            <ModelPicker config={config} value={config.model} onChange={(model) => onConfigChange(node.id, { model })} capability="audio" onMissingConfig={() => openConfigDialog(true)} className="max-w-[190px]" />
                            <CanvasAudioSettingsPopover config={config} buttonClassName="!h-10 !max-w-[170px] !justify-start !rounded-full !px-3" onConfigChange={(key, value) => onConfigChange(node.id, audioConfigPatch(key, value))} />
                        </>
                    ) : (
                        <>
                            <ModelPicker
                                config={config}
                                value={captionEngine ? `caption:${captionEngine}` : config.model}
                                onChange={(model) => {
                                    if (model === "caption:qwen35" || model === "caption:florence" || model === "caption:cloud") onConfigChange(node.id, { captionEngine: model.slice(8) as ImageCaptionEngine });
                                    else onConfigChange(node.id, { model, captionEngine: undefined });
                                }}
                                capability="text"
                                extraOptions={[
                                    { value: "caption:qwen35", label: `反推 · Qwen3.5-9B${captionQwenReady ? "" : `（${t("canvas.promptPanel.captionNotInstalled")}）`}`, disabled: !captionQwenReady },
                                    { value: "caption:florence", label: `反推 · Florence-2 PromptGen${captionFlorenceReady ? "" : `（${t("canvas.promptPanel.captionNotInstalled")}）`}`, disabled: !captionFlorenceReady },
                                    { value: "caption:cloud", label: `反推 · ${t("canvas.promptPanel.optimizeEngineCloud")}${optimizeCloudReady ? `（${config.promptCloudModel}）` : `（${t("canvas.promptPanel.captionCloudNotConfigured")}）`}` },
                                ]}
                                onMissingConfig={() => openConfigDialog(true)}
                                className="max-w-[190px]"
                            />
                            <CanvasTextSettingsPopover config={config} count={node.metadata?.textCount || 1} onConfigChange={(_, value) => onConfigChange(node.id, { reasoningEffort: value })} onCountChange={(textCount) => onConfigChange(node.id, { textCount })} />
                        </>
                    )}
                </div>
                <Button
                    type="primary"
                    data-onboarding="generate-button"
                    className={`!h-10 shrink-0 !rounded-full ${isRunning || captionRunning ? "!min-w-10 !px-2" : "!min-w-16 !px-3"}`}
                    danger={isRunning || captionRunning}
                    disabled={!isRunning && !captionRunning && !(captionReady ? imageReferences.length : draft.trim())}
                    title={captionRunning ? t("canvas.promptPanel.captionStop") : captionReady ? (imageReferences.length ? t("canvas.promptPanel.captionHint") : t("canvas.promptPanel.captionNoImage")) : isRunning ? t("canvas.promptPanel.stop") : undefined}
                    onClick={() => {
                        if (isRunning) {
                            onStop(node.id);
                            return;
                        }
                        if (captionRunning) {
                            stopCaption();
                            return;
                        }
                        if (captionReady) {
                            void captionPrompt();
                            return;
                        }
                        submit();
                    }}
                    aria-label={t(isRunning || captionRunning ? "canvas.promptPanel.captionStop" : captionReady ? "canvas.promptPanel.caption" : "canvas.promptPanel.generate")}
                >
                    <span className="flex items-center gap-1.5">
                        {isRunning || captionRunning ? (
                            <>
                                <LoaderCircle className="size-4 animate-spin" />
                                <Square className="size-3.5 fill-current" />
                            </>
                        ) : captionReady ? (
                            <ScanText className="size-4" />
                        ) : (
                            <ArrowUp className="size-4" />
                        )}
                    </span>
                </Button>
            </div>
            {mode === "text" && captionEngine && captionEngine !== "cloud" && captionLocalCapability && !captionLocalCapability.available ? (
                <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                    <span className="min-w-0 truncate" title={captionLocalCapability.reasons.join("；")}>
                        {t("canvas.promptPanel.captionLocalMissing")}
                    </span>
                    <button type="button" className="shrink-0 underline underline-offset-2" onClick={() => openConfigDialog(false, "resources")}>
                        {t("canvas.promptPanel.captionInstall")}
                    </button>
                </div>
            ) : null}
            {mode === "text" && captionEngine === "cloud" && !optimizeCloudReady ? (
                <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                    <span className="min-w-0 truncate">{t("canvas.promptPanel.captionCloudMissing")}</span>
                    <button type="button" className="shrink-0 underline underline-offset-2" onClick={() => openConfigDialog(false, "cloud-api")}>
                        {t("canvas.promptPanel.optimizeOpenSettings")}
                    </button>
                </div>
            ) : null}
            {(isH3 || isImage) && optimizeOptionsOpen ? (
                <PromptOptimizeOptions
                    className="mt-2"
                    title={isImage && optimizeTarget !== "h3" ? t("canvas.promptPanel.optimizeImageTitle") : undefined}
                    engine={optimizeEngine}
                    language={optimizeLanguage}
                    cloudReady={optimizeCloudReady}
                    cloudModel={config.promptCloudModel}
                    localReady={optimizeTarget === "h3" ? engineAvailable("h3Local") : engineAvailable("imagePe")}
                    target={optimizeTarget}
                    showTarget={isImage}
                    h3Mode={h3TaskType}
                    h3Duration={h3Duration}
                    h3ReferenceNote={h3ReferenceNote}
                    onTargetChange={setOptimizeTarget}
                    onH3ModeChange={setH3TaskType}
                    onH3DurationChange={setH3Duration}
                    onH3ReferenceNoteChange={setH3ReferenceNote}
                    onEngineChange={(engine) => updateConfig("promptApiEngine", engine)}
                    onLanguageChange={(language) => updateConfig("promptOptimizeLanguage", language)}
                    onOpenSettings={() => openConfigDialog(true, "cloud-api")}
                    onOpenLocalSettings={() => openConfigDialog(false, "resources")}
                    onStart={startOptimize}
                    onClose={() => setOptimizeOptionsOpen(false)}
                />
            ) : null}
            {(() => {
                const previewRunning = mode === "text" ? captionRunning : optimizeRunning;
                const previewPrompt = mode === "text" ? captionResult : optimizeResult;
                const previewError = mode === "text" ? captionError : optimizeError;
                const previewVisible = Boolean(previewRunning || previewPrompt || previewError) && !(mode !== "text" && optimizeOptionsOpen);
                if (!previewVisible) return null;
                const clearPreview = () => {
                    if (mode === "text") clearCaptionPreview();
                    else clearOptimizePreview();
                };
                return (
                <div className="mt-2 rounded-xl border p-2" style={{ borderColor: theme.toolbar.border, background: theme.toolbar.panel }}>
                    <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-xs font-medium">{t(isImage && optimizeTarget !== "h3" ? "canvas.promptPanel.optimizeImageTitle" : mode === "text" ? "canvas.promptPanel.captionTitle" : "canvas.promptPanel.optimizeTitle")}{mode === "text" ? ` · ${captionEngineUsed === "florence" ? "Florence" : captionEngineUsed === "cloud" ? t("canvas.promptPanel.optimizeEngineCloud") : "Qwen3.5-9B"}` : ""}</span>
                        <Button
                            type="text"
                            size="small"
                            className="!h-6 !w-6 !min-w-6 !rounded-full !p-0"
                            icon={<X className="size-3.5" />}
                            onClick={() => {
                                if (mode === "text" && captionRunning) stopCaption();
                                else if (mode !== "text" && optimizeRunning) stopOptimize();
                                else clearPreview();
                            }}
                            aria-label={t(mode === "text" && captionRunning ? "canvas.promptPanel.captionStop" : "canvas.promptPanel.optimizeCancel")}
                        />
                    </div>
                    {previewRunning ? (
                        <div className="flex items-center gap-2 text-xs opacity-70">
                            <LoaderCircle className="size-3.5 animate-spin" />
                            <span>{t(mode === "text" ? "canvas.promptPanel.captioning" : "canvas.promptPanel.optimizing")}</span>
                        </div>
                    ) : null}
                    {previewError ? <div className="text-xs text-[#ef4444]">{previewError}</div> : null}
                    {mode !== "text" && originalPrompt ? <OriginalPromptDisclosure text={originalPrompt} label={t("canvas.promptPanel.originalPrompt")} hint={t("canvas.promptPanel.originalPromptHint")} theme={theme} /> : null}
                    {previewPrompt ? (
                        <>
                            <textarea
                                readOnly
                                value={previewPrompt}
                                className="thin-scrollbar mt-2 h-40 w-full resize-none rounded-lg border p-2 text-xs leading-5 outline-none"
                                style={{ borderColor: theme.toolbar.border, background: "transparent", color: theme.node.text }}
                                onWheel={(event) => event.stopPropagation()}
                            />
                            <div className="mt-2 flex justify-end gap-2">
                                <Button
                                    size="small"
                                    onClick={() => clearPreview()}
                                >
                                    {t("canvas.promptPanel.optimizeCancel")}
                                </Button>
                                <Button
                                    size="small"
                                    onClick={() => {
                                        applyPromptResult(draft.trim() ? `${draft.trim()}\n\n${previewPrompt}` : previewPrompt);
                                        clearPreview();
                                    }}
                                >
                                    {t("canvas.promptPanel.appendPrompt")}
                                </Button>
                                <Button
                                    size="small"
                                    type="primary"
                                    onClick={() => {
                                        applyPromptResult(previewPrompt);
                                        clearPreview();
                                    }}
                                >
                                    {t("canvas.promptPanel.replacePrompt")}
                                </Button>
                            </div>
                        </>
                    ) : null}
                </div>
                );
            })()}
            {mode !== "text" && originalPrompt ? (
                <OriginalPromptDisclosure key={`${node.id}:${originalPrompt}`} text={originalPrompt} label={t("canvas.promptPanel.originalPrompt")} hint={t("canvas.promptPanel.originalPromptHint")} theme={theme} />
            ) : null}
            <Modal title={t("canvas.promptPanel.editorTitle")} open={expanded} centered width={760} footer={null} onCancel={() => { commitPrompt(); setExpanded(false); }} destroyOnHidden>
                <div data-canvas-no-zoom className="pt-2" onWheelCapture={(event) => event.stopPropagation()}>
                    <CanvasNodeReferenceBar nodeId={node.id} nodes={nodes} connectedNodes={connectedNodes} inheritedNodes={inheritedReferenceNodes} onDisconnect={onDisconnectReference} onStartSelection={(nodeId) => { setExpanded(false); onStartReferenceSelection?.(nodeId); }} addDisabled={isH3T2V} addDisabledHint={t("canvas.promptPanel.videoTextAddDisabled")} />
                    {textVideoHasReferences && !refsWarningDismissed ? (
                        <div className="mb-2 flex items-start gap-2 rounded-lg bg-amber-500/10 px-2 py-1 text-xs leading-4 text-amber-700 dark:text-amber-300">
                            <span className="min-w-0 flex-1">{t("canvas.promptPanel.videoTextRefsWarning")}</span>
                            <button type="button" className="shrink-0 opacity-70 hover:opacity-100" aria-label={t("canvas.promptPanel.dismissHint")} onClick={() => onConfigChange(node.id, { refsWarningDismissed: true })}>
                                <X className="size-3.5" />
                            </button>
                        </div>
                    ) : null}
                    {sourceVideoTooLong && !textVideoHasReferences ? <div className="mb-2 text-xs leading-4 text-amber-600 dark:text-amber-400">{t("canvas.promptPanel.sourceVideoLimit")}</div> : null}
                    <CanvasResourceMentionTextarea
                        value={draft}
                        references={mentionReferences}
                        extraReferences={entityReferences}
                        highlightLabels
                        onChange={setDraft}
                        onBlur={() => commitPrompt()}
                        onSubmit={submit}
                        onKeyDown={(event) => event.stopPropagation()}
                        containerClassName="!h-[52dvh] min-h-80"
                        className="thin-scrollbar h-full w-full resize-none rounded-xl border p-4 text-[15px] leading-6 outline-none"
                        style={{ background: "transparent", borderColor: theme.toolbar.border, color: theme.node.text }}
                        placeholder={promptPlaceholder}
                    />
                    <EntityMentionHint draft={draft} entities={entities} thumbs={entityThumbs} theme={theme} auto={entityAutoRefs} onToggleAuto={() => onConfigChange(node.id, { entityAutoRefs: !entityAutoRefs })} />
                </div>
            </Modal>
        </div>
    );
}

const ENTITY_KIND_TINT: Record<StudioEntity["kind"], string> = {
    character: "#4f7cf7",
    scene: "#17a2a2",
    prop: "#d99a2b",
};

function EntityMentionHint({ draft, entities, thumbs, theme, auto, onToggleAuto }: { draft: string; entities: StudioEntity[]; thumbs: Record<string, string>; theme: ReturnType<typeof useCanvasTheme>; auto: boolean; onToggleAuto: () => void }) {
    const result = useMemo(() => resolveEntityPrompt(stripEntityBlocks(draft), entities, { auto }), [draft, entities, auto]);
    if (!entities.length) return null;
    const injected = Math.max(0, result.text.trim().length - draft.trim().length);
    const empty = !result.used.length && !result.auto.length && !result.unresolved.length;
    return (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4">
            {empty ? (
                <span style={{ color: theme.node.faint }}>{auto ? "直接写「母亲」「院子」这样的名字，或输入 @，生成时自动带上设定卡内容" : "输入 @ 可引用设定卡（人物 / 场景 / 道具），生成时自动展开成卡片当前内容"}</span>
            ) : (
                <>
                    <span style={{ color: theme.node.faint }}>已带上设定{injected > 0 ? `（展开 +${injected} 字）` : ""}</span>
                    {result.used.map((entity) => (
                        <EntityMentionChip key={`used-${entity.id}`} entity={entity} thumb={thumbs[entity.id]} theme={theme} />
                    ))}
                    {result.auto.map((entity) => (
                        <EntityMentionChip key={`auto-${entity.id}`} entity={entity} thumb={thumbs[entity.id]} theme={theme} badge="自动" />
                    ))}
                    {result.unresolved.map((name) => (
                        <span key={name} style={{ color: "#f59e0b" }}>
                            @{name}（未找到设定卡）
                        </span>
                    ))}
                </>
            )}
            <button
                type="button"
                onClick={onToggleAuto}
                className="ml-auto shrink-0"
                title="开启后，提示词里直接提到设定卡名字（或别名）就会自动带上卡片内容"
                style={{ background: "transparent", border: "none", padding: 0, cursor: "pointer", fontSize: 11, color: auto ? theme.node.muted : theme.node.faint }}
            >
                自动识别：{auto ? "开" : "关"}
            </button>
        </div>
    );
}

/** 引用小标签：带卡片主图缩略图，悬停弹出大图预览（角色可看服装/长相，场景可看环境）。 */
function EntityMentionChip({ entity, thumb, theme, badge }: { entity: StudioEntity; thumb?: string; theme: ReturnType<typeof useCanvasTheme>; badge?: string }) {
    const [anchor, setAnchor] = useState<DOMRect | null>(null);
    const tint = ENTITY_KIND_TINT[entity.kind];
    const cardWidth = 224;
    const above = Boolean(anchor && anchor.top > 240);
    return (
        <span
            className="inline-flex items-center gap-1 rounded-md border px-1 py-[1px] align-middle"
            style={{ borderColor: `${tint}55`, background: `${tint}14`, cursor: "help" }}
            onMouseEnter={(event) => setAnchor(event.currentTarget.getBoundingClientRect())}
            onMouseLeave={() => setAnchor(null)}
        >
            {thumb ? <img src={thumb} alt="" className="size-4 shrink-0 rounded object-cover" /> : <span className="size-4 shrink-0 rounded" style={{ background: `${tint}44` }} />}
            <span style={{ color: tint }}>@{entity.name}</span>
            {badge ? (
                <span className="shrink-0 rounded px-1 text-[9px] leading-[13px]" style={{ background: `${tint}22`, color: tint }}>
                    {badge}
                </span>
            ) : null}
            {anchor
                ? createPortal(
                      <div
                          className="pointer-events-none fixed z-[130] overflow-hidden rounded-xl border shadow-2xl"
                          style={{
                              left: Math.min(Math.max(8, anchor.left), window.innerWidth - cardWidth - 8),
                              top: above ? anchor.top - 6 : anchor.bottom + 6,
                              transform: above ? "translateY(-100%)" : undefined,
                              width: cardWidth,
                              background: theme.toolbar.panel,
                              borderColor: theme.toolbar.border,
                              color: theme.node.text,
                          }}
                      >
                          {thumb ? <img src={thumb} alt="" className="max-h-52 w-full object-contain" style={{ background: "rgba(0,0,0,0.28)" }} /> : null}
                          <div className="flex items-center gap-1.5 px-2 py-1.5">
                              <span className="shrink-0 rounded px-1 py-[1px] text-[10px]" style={{ background: `${tint}33`, color: tint }}>
                                  {STUDIO_ENTITY_KIND_LABEL[entity.kind]}
                              </span>
                              <span className="truncate text-[11px]">{entity.name}</span>
                          </div>
                          {entity.prompt ? <div className="max-h-16 overflow-hidden px-2 pb-1.5 text-[10px] leading-4 opacity-60">{entity.prompt}</div> : null}
                      </div>,
                      document.body,
                  )
                : null}
        </span>
    );
}

function OriginalPromptDisclosure({ text, label, hint, theme }: { text: string; label: string; hint: string; theme: ReturnType<typeof useCanvasTheme> }) {
    const [open, setOpen] = useState(false);
    return (
        <div className="mt-2 rounded-lg border" style={{ borderColor: theme.toolbar.border }}>
            <button type="button" className="flex w-full items-center gap-1 px-2 py-1.5 text-left text-[11px] font-medium" style={{ color: theme.node.muted }} onClick={() => setOpen((value) => !value)} aria-expanded={open}>
                <ChevronRight className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} />
                <span>{label}</span>
                <span className="ml-auto text-[10px] font-normal opacity-60">{hint}</span>
            </button>
            {open ? (
                <textarea
                    readOnly
                    value={text}
                    className="thin-scrollbar h-28 w-full resize-none border-t bg-transparent p-2 text-xs leading-5 outline-none"
                    style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                    onWheel={(event) => event.stopPropagation()}
                />
            ) : null}
        </div>
    );
}

function defaultMode(type: CanvasNodeData["type"]): CanvasNodeGenerationMode {
    return type === CanvasNodeType.Text ? "text" : type === CanvasNodeType.Video ? "video" : type === CanvasNodeType.Audio ? "audio" : "image";
}

function buildNodeConfig(globalConfig: AiConfig, node: CanvasNodeData, mode: CanvasNodeGenerationMode): AiConfig {
    return {
        ...globalConfig,
        model: resolveModelForCapability(globalConfig, node.metadata?.model, mode),
        reasoningEffort: node.metadata?.reasoningEffort || globalConfig.reasoningEffort || defaultConfig.reasoningEffort,
        quality: node.metadata?.quality || globalConfig.quality || defaultConfig.quality,
        size: node.metadata?.size || globalConfig.size || defaultConfig.size,
        background: node.metadata?.background ?? "",
        videoSeconds: node.metadata?.seconds || globalConfig.videoSeconds || defaultConfig.videoSeconds,
        vquality: node.metadata?.vquality || globalConfig.vquality || defaultConfig.vquality,
        videoGenerateAudio: node.metadata?.generateAudio || globalConfig.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node.metadata?.watermark || globalConfig.videoWatermark || defaultConfig.videoWatermark,
        videoMode: node.metadata?.videoMode || globalConfig.videoMode || defaultConfig.videoMode,
        videoInterpolation: node.metadata?.videoInterpolation || globalConfig.videoInterpolation || "off",
        videoSelfLiftMode: node.metadata?.videoSelfLiftMode || globalConfig.videoSelfLiftMode || "fast",
        frameMode: node.metadata?.frameMode,
        imageMode: node.metadata?.imageMode || globalConfig.imageMode || "",
        outpaint: node.metadata?.outpaint || globalConfig.outpaint,
        layout: node.metadata?.layout || globalConfig.layout,
        audioVoice: node.metadata?.audioVoice || globalConfig.audioVoice || defaultConfig.audioVoice,
        audioFormat: node.metadata?.audioFormat || globalConfig.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node.metadata?.audioSpeed || globalConfig.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node.metadata?.audioInstructions || globalConfig.audioInstructions || defaultConfig.audioInstructions,
        count: String(node.metadata?.count || (mode === "image" ? globalConfig.canvasImageCount || globalConfig.count : globalConfig.count) || defaultConfig.count),
        seed: node.metadata?.seed || globalConfig.seed || "",
        seedFixed: node.metadata?.seedFixed ?? globalConfig.seedFixed ?? "false",
        params: node.metadata?.params || globalConfig.params,
    };
}

function videoConfigPatch(key: keyof AiConfig, value: string) {
    if (key === "videoSeconds") return { seconds: value };
    if (key === "videoGenerateAudio") return { generateAudio: value };
    if (key === "videoWatermark") return { watermark: value };
    if (key === "videoMode") return { videoMode: value };
    if (key === "videoInterpolation") return { videoInterpolation: value };
    if (key === "videoSelfLiftMode") return { videoSelfLiftMode: value };
    return { [key]: value };
}

function audioConfigPatch(key: CanvasAudioSettingKey, value: string) {
    if (key === "audioVoice") return { audioVoice: value };
    if (key === "audioFormat") return { audioFormat: value };
    if (key === "audioSpeed") return { audioSpeed: value };
    return { audioInstructions: value };
}
