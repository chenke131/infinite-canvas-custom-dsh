import { Button, Input, InputNumber, Select } from "antd";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useCanvasTheme } from "@/lib/canvas/use-canvas-theme";
import type { PromptOptimizeMode } from "@/services/api/image";

export type PromptOptimizeEngine = "local" | "cloud";
export type PromptOptimizeLanguage = "zh" | "en";
export type PromptOptimizeTarget = "image" | "h3";

const H3_MODES: Array<{ value: PromptOptimizeMode; labelKey: string }> = [
    { value: "全参考模式(Reference to Video)", labelKey: "canvas.promptPanel.optimizeModeRef2VA" },
    { value: "文生视频(T2VA)", labelKey: "canvas.promptPanel.optimizeModeT2VA" },
    { value: "首帧图生视频(I2VA)", labelKey: "canvas.promptPanel.optimizeModeI2VA" },
    { value: "尾帧图生视频(L2VA)", labelKey: "canvas.promptPanel.optimizeModeL2VA" },
    { value: "首尾帧视频(FL2VA)", labelKey: "canvas.promptPanel.optimizeModeFL2VA" },
];

type PromptOptimizeOptionsProps = {
    engine: PromptOptimizeEngine;
    language: PromptOptimizeLanguage;
    cloudReady: boolean;
    cloudModel?: string;
    localReady?: boolean;
    title?: string;
    disabled?: boolean;
    className?: string;
    target?: PromptOptimizeTarget;
    showTarget?: boolean;
    h3Mode?: PromptOptimizeMode;
    h3Duration?: number;
    h3ReferenceNote?: string;
    onTargetChange?: (target: PromptOptimizeTarget) => void;
    onH3ModeChange?: (mode: PromptOptimizeMode) => void;
    onH3DurationChange?: (duration: number) => void;
    onH3ReferenceNoteChange?: (note: string) => void;
    onEngineChange: (engine: PromptOptimizeEngine) => void;
    onLanguageChange: (language: PromptOptimizeLanguage) => void;
    onOpenSettings: () => void;
    onOpenLocalSettings?: () => void;
    onStart: () => void;
    onClose: () => void;
};

export function PromptOptimizeOptions({
    engine,
    language,
    cloudReady,
    cloudModel,
    localReady = true,
    title,
    disabled = false,
    className = "",
    target = "h3",
    showTarget = false,
    h3Mode = "全参考模式(Reference to Video)",
    h3Duration = 5,
    h3ReferenceNote = "",
    onTargetChange,
    onH3ModeChange,
    onH3DurationChange,
    onH3ReferenceNoteChange,
    onEngineChange,
    onLanguageChange,
    onOpenSettings,
    onOpenLocalSettings,
    onStart,
    onClose,
}: PromptOptimizeOptionsProps) {
    const { t } = useTranslation();
    const theme = useCanvasTheme();
    return (
        <div
            className={`space-y-2 rounded-xl border p-2 ${className}`}
            style={{ borderColor: theme.toolbar.border, background: theme.toolbar.panel }}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">{title || t("canvas.promptPanel.optimizeOptions")}</span>
                <Button
                    type="text"
                    size="small"
                    className="!h-6 !w-6 !min-w-6 !rounded-full !p-0"
                    icon={<X className="size-3.5" />}
                    onClick={onClose}
                    aria-label={t("canvas.promptPanel.optimizeClose")}
                />
            </div>
            {showTarget ? (
                <div>
                    <div className="mb-1 text-[11px] opacity-70">{t("canvas.promptPanel.optimizeTarget")}</div>
                    <div className="grid grid-cols-2 gap-2">
                        <Button size="small" type={target === "image" ? "primary" : "default"} onClick={() => onTargetChange?.("image")}>
                            {t("canvas.promptPanel.optimizeTargetImage")}
                        </Button>
                        <Button size="small" type={target === "h3" ? "primary" : "default"} onClick={() => onTargetChange?.("h3")}>
                            {t("canvas.promptPanel.optimizeTargetH3")}
                        </Button>
                    </div>
                </div>
            ) : null}
            {target === "h3" ? (
                <div className="space-y-2">
                    <div>
                        <div className="mb-1 text-[11px] opacity-70">{t("canvas.promptPanel.optimizeMode")}</div>
                        <Select
                            size="small"
                            className="w-full"
                            value={h3Mode}
                            popupMatchSelectWidth={false}
                            options={H3_MODES.map((item) => ({ value: item.value, label: t(item.labelKey) }))}
                            onChange={(value) => onH3ModeChange?.(value)}
                        />
                    </div>
                    <div>
                        <div className="mb-1 text-[11px] opacity-70">{t("canvas.promptPanel.optimizeDuration")}</div>
                        <InputNumber
                            size="small"
                            className="w-full"
                            min={1}
                            max={15}
                            step={1}
                            value={h3Duration}
                            addonAfter="s"
                            onChange={(value) => onH3DurationChange?.(Number(value) || 1)}
                        />
                    </div>
                    <div>
                        <div className="mb-1 text-[11px] opacity-70">{t("canvas.promptPanel.optimizeReferenceNote")}</div>
                        <Input.TextArea
                            size="small"
                            className="!text-xs"
                            rows={2}
                            value={h3ReferenceNote}
                            placeholder={t("canvas.promptPanel.optimizeNotePlaceholder")}
                            onChange={(event) => onH3ReferenceNoteChange?.(event.target.value)}
                        />
                    </div>
                    <div className="text-[11px] leading-4 opacity-60">{t("canvas.promptPanel.optimizeH3Hint")}</div>
                </div>
            ) : null}
            <div>
                <div className="mb-1 text-[11px] opacity-70">{t("canvas.promptPanel.optimizeEngine")}</div>
                <div className="grid grid-cols-2 gap-2">
                    <Button size="small" type={engine === "local" ? "primary" : "default"} onClick={() => onEngineChange("local")}>
                        {t("canvas.promptPanel.optimizeEngineLocal")}
                    </Button>
                    <Button size="small" type={engine === "cloud" ? "primary" : "default"} onClick={() => onEngineChange("cloud")}>
                        {t("canvas.promptPanel.optimizeEngineCloud")}
                    </Button>
                </div>
                {engine === "cloud" ? (
                    <div className="mt-2 flex items-center justify-between gap-2 text-[11px] opacity-70">
                        <span className="min-w-0 truncate">
                            {cloudReady
                                ? t("canvas.promptPanel.optimizeCloudReady", { model: cloudModel || "" })
                                : t("canvas.promptPanel.optimizeCloudMissing")}
                        </span>
                        {!cloudReady ? (
                            <Button size="small" className="shrink-0" onClick={onOpenSettings}>
                                {t("canvas.promptPanel.optimizeOpenSettings")}
                            </Button>
                        ) : null}
                    </div>
                ) : null}
                {engine === "local" && !localReady ? (
                    <div className="mt-2 flex items-center justify-between gap-2 text-[11px] opacity-70">
                        <span className="min-w-0 truncate">{t("canvas.promptPanel.optimizeLocalMissing")}</span>
                        <Button size="small" className="shrink-0" onClick={onOpenLocalSettings || onOpenSettings}>
                            {t("canvas.promptPanel.captionInstall")}
                        </Button>
                    </div>
                ) : null}
            </div>
            <div>
                <div className="mb-1 text-[11px] opacity-70">{t("canvas.promptPanel.optimizeLanguage")}</div>
                <div className="grid grid-cols-2 gap-2">
                    <Button size="small" type={language === "zh" ? "primary" : "default"} onClick={() => onLanguageChange("zh")}>
                        {t("canvas.promptPanel.optimizeLanguageZh")}
                    </Button>
                    <Button size="small" type={language === "en" ? "primary" : "default"} onClick={() => onLanguageChange("en")}>
                        {t("canvas.promptPanel.optimizeLanguageEn")}
                    </Button>
                </div>
            </div>
            <div className="flex justify-end gap-2">
                <Button size="small" onClick={onClose}>
                    {t("canvas.promptPanel.optimizeClose")}
                </Button>
                <Button size="small" type="primary" disabled={disabled || (engine === "cloud" && !cloudReady) || (engine === "local" && !localReady)} onClick={onStart}>
                    {t("canvas.promptPanel.optimizeStart")}
                </Button>
            </div>
        </div>
    );
}
