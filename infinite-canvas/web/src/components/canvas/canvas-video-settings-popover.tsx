import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Settings2 } from "lucide-react";
import { Button } from "antd";

import { VideoSettingsPanel, videoInterpolationLabel, videoModeLabel, videoResolutionLabel, videoSecondsLabel, videoSelfLiftLabel, videoSizeLabel, videoUiCaps } from "@/components/video-settings-panel";
import i18n from "@/i18n";
import { isCustomVideoSize } from "@/lib/media-size";
import { baseVideoWorkflowId, videoWorkflowId } from "@/lib/canvas/video-model-mode";
import { canvasThemes } from "@/lib/canvas-theme";
import { useCanvasTheme } from "@/lib/canvas/use-canvas-theme";
import { fetchModelSchemas, schemaForModel } from "@/services/api/model-params";
import type { AiConfig } from "@/stores/use-config-store";

import { CanvasNodeParamsSection } from "./canvas-node-params-section";

type CanvasVideoSettingsPopoverProps = {
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onParamsChange?: (params: Record<string, unknown>) => void;
    buttonClassName?: string;
    placement?: "topLeft" | "top" | "topRight" | "bottomLeft" | "bottom" | "bottomRight";
    frameMode?: "first" | "last" | "both";
    onFrameModeChange?: (value: "first" | "last" | "both") => void;
    onModeChange?: (value: "text" | "frames" | "reference") => void;
    durationLocked?: boolean;
    sourceDurationSeconds?: number;
    audioNames?: string[];
};

export function CanvasVideoSettingsPopover({ config, onConfigChange, onParamsChange, buttonClassName, placement = "topLeft", frameMode, onFrameModeChange, onModeChange, durationLocked = false, sourceDurationSeconds, audioNames = [] }: CanvasVideoSettingsPopoverProps) {
    const theme = useCanvasTheme();
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);
    const [audioTrackSupported, setAudioTrackSupported] = useState(false);
    const [paramCount, setParamCount] = useState(0);

    useEffect(() => {
        let alive = true;
        fetchModelSchemas(config)
            .then((schemas) => {
                if (!alive) return;
                setAudioTrackSupported(Boolean(schemaForModel(schemas.audioTrack, config.model)));
                setParamCount((schemaForModel(schemas.parameters, config.model)?.length || 0) + (schemaForModel(schemas.nodeParameters, config.model)?.length || 0));
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, [config.baseUrl, config.model, config.apiKey]);

    useEffect(() => {
        if (!open) return;
        const syncPosition = () => setButtonRect(buttonRef.current?.getBoundingClientRect() || null);
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            setOpen(false);
        };

        syncPosition();
        window.addEventListener("resize", syncPosition);
        window.addEventListener("scroll", syncPosition, true);
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        return () => {
            window.removeEventListener("resize", syncPosition);
            window.removeEventListener("scroll", syncPosition, true);
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
        };
    }, [open]);

    const panel = open && buttonRect ? <VideoSettingsPortal buttonRect={buttonRect} panelRef={panelRef} placement={placement} theme={theme} config={config} onConfigChange={onConfigChange} onParamsChange={onParamsChange} frameMode={frameMode} onFrameModeChange={onFrameModeChange} onModeChange={onModeChange} durationLocked={durationLocked} sourceDurationSeconds={sourceDurationSeconds} audioTrackSupported={audioTrackSupported} paramCount={paramCount} audioNames={audioNames} /> : null;
    const durationSummary = durationLocked ? `${i18n.t("settingsPanels.video.followSource")}${sourceDurationSeconds != null ? ` · ${sourceDurationSeconds.toFixed(1)}s` : ""}` : videoSecondsLabel(config.videoSeconds);
    const customSize = isCustomVideoSize(config.size || "auto", config.vquality);
    const sizeSummary = customSize
        ? `${i18n.t("settingsPanels.video.customSize")} ${videoSizeLabel(config.size, config.vquality)}`
        : `${videoResolutionLabel(config.vquality)} · ${videoSizeLabel(config.size, config.vquality)}`;
    const workflowId = baseVideoWorkflowId(videoWorkflowId(config, config.model));
    const uiCaps = videoUiCaps(workflowId);
    const isNativeH3Workflow = workflowId === "video" || workflowId.startsWith("video-h3");

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0">
                <Button size="small" type="text" className={buttonClassName || "!h-8 !max-w-[220px] !justify-start !rounded-full !px-2.5"} style={{ background: theme.node.fill, color: theme.node.text }} icon={<Settings2 className="size-3.5" />} onClick={() => setOpen((current) => !current)}>
                    <span className="truncate">
                        {!uiCaps.size ? "输出跟随源视频" : `${sizeSummary} · ${durationSummary}`}
                        {isNativeH3Workflow ? ` · ${videoModeLabel(config.videoMode)}` : ""}
                        {videoInterpolationLabel(config.videoInterpolation) ? ` · ${videoInterpolationLabel(config.videoInterpolation)}` : ""}{videoSelfLiftLabel(config.videoSelfLiftMode) ? ` · ${videoSelfLiftLabel(config.videoSelfLiftMode)}` : ""}
                    </span>
                </Button>
            </span>
            {panel}
        </>
    );
}

function VideoSettingsPortal({
    buttonRect,
    panelRef,
    placement,
    theme,
    config,
    onConfigChange,
    onParamsChange,
    frameMode,
    onFrameModeChange,
    onModeChange,
    durationLocked,
    sourceDurationSeconds,
    audioTrackSupported,
    paramCount = 0,
    audioNames = [],
}: {
    buttonRect: DOMRect;
    panelRef: RefObject<HTMLDivElement | null>;
    placement: CanvasVideoSettingsPopoverProps["placement"];
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    config: AiConfig;
    onConfigChange: (key: keyof AiConfig, value: string) => void;
    onParamsChange?: (params: Record<string, unknown>) => void;
    frameMode?: "first" | "last" | "both";
    onFrameModeChange?: (value: "first" | "last" | "both") => void;
    onModeChange?: (value: "text" | "frames" | "reference") => void;
    durationLocked?: boolean;
    sourceDurationSeconds?: number;
    audioTrackSupported?: boolean;
    paramCount?: number;
    audioNames?: string[];
}) {
    const width = 356;
    const gap = 8;
    const margin = 12;
    const [tab, setTab] = useState<"settings" | "params">("settings");
    const alignRight = placement?.endsWith("Right");
    const alignCenter = placement === "top" || placement === "bottom";
    const left = alignCenter ? buttonRect.left + buttonRect.width / 2 - width / 2 : alignRight ? buttonRect.right - width : buttonRect.left;
    const topPlacement = placement?.startsWith("top");
    const style = {
        position: "fixed",
        zIndex: 1200,
        width,
        left: Math.max(margin, Math.min(window.innerWidth - width - margin, left)),
        ...(topPlacement ? { bottom: window.innerHeight - buttonRect.top + gap, maxHeight: Math.max(260, buttonRect.top - margin * 2) } : { top: buttonRect.bottom + gap, maxHeight: Math.max(260, window.innerHeight - buttonRect.bottom - margin * 2) }),
        background: theme.toolbar.panel,
        borderRadius: 18,
        boxShadow: "0 18px 54px rgba(28, 25, 23, 0.16)",
        padding: 18,
        overflowY: "auto",
        color: theme.node.text,
    } as const;

    return createPortal(
        <div
            ref={panelRef}
            className="canvas-image-settings-popover"
            style={style}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        >
            {onParamsChange && paramCount ? (
                <div className="mb-3 flex gap-1 rounded-full p-0.5" style={{ background: "rgba(0,0,0,0.05)" }}>
                    {([
                        { key: "settings" as const, label: "视频设置" },
                        { key: "params" as const, label: `节点参数 ${paramCount}` },
                    ]).map((item) => (
                        <button
                            key={item.key}
                            type="button"
                            className="flex-1 rounded-full py-1 text-xs transition-colors"
                            style={tab === item.key ? { background: theme.node.fill, color: theme.node.text, boxShadow: "0 1px 3px rgba(0,0,0,.12)" } : { color: theme.node.muted }}
                            onClick={() => setTab(item.key)}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
            ) : null}
            {tab === "settings" || !onParamsChange || !paramCount ? (
                <VideoSettingsPanel config={config} onConfigChange={(key, value) => onConfigChange(key, value)} theme={theme} className="space-y-4" frameMode={frameMode} onFrameModeChange={onFrameModeChange} onModeChange={onModeChange} durationLocked={durationLocked} sourceDurationSeconds={sourceDurationSeconds} />
            ) : (
                <CanvasNodeParamsSection config={config} values={config.params as Record<string, unknown> | undefined} onChange={onParamsChange} theme={theme} />
            )}
            {audioTrackSupported || audioNames.length ? (
                <div className="mt-3 border-t pt-2 text-[11px] leading-relaxed" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                    {audioNames.length
                        ? `已接入音频：${audioNames.join("、")}。最多 3 段，作为参考音频提交；想把成片音轨换成其中一段，在「节点参数」里把 audioTrack 设为 replace。`
                        : "音频接入：画布上新建「音频」节点，拖一条线连到本卡片，最多 3 段。默认作为参考音频，不影响模型自己生成的音轨。"}
                </div>
            ) : null}
        </div>,
        document.body,
    );
}
