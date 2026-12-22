import { useEffect, useState } from "react";
import { Button, Input, InputNumber, Modal, Segmented, Select, Slider } from "antd";
import { RotateCcw, WandSparkles } from "lucide-react";
import { useTranslation } from "react-i18next";

import { computeMediaSize, inferMediaRatio, mediaRatioOptions } from "@/lib/media-size";
import { buildAnglePrompt } from "@/lib/canvas/canvas-generation-helpers";
import { CameraOrbitPreview } from "./camera-orbit-preview";

export type CanvasImageAngleParams = {
    horizontalAngle: number;
    pitchAngle: number;
    cameraDistance: number;
    wideAngle: boolean;
    angleScope: "scene" | "character";
    promptOverride?: string;
    size?: string;
};

const defaultParams: CanvasImageAngleParams = {
    horizontalAngle: 0,
    pitchAngle: 9,
    cameraDistance: 4.8,
    wideAngle: false,
    angleScope: "scene",
};

export function CanvasNodeAngleDialog({ dataUrl, open, onClose, onConfirm }: { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (params: CanvasImageAngleParams) => void }) {
    const { t } = useTranslation();
    const [params, setParams] = useState(defaultParams);
    const [promptText, setPromptText] = useState(() => buildAnglePrompt(defaultParams));
    const [promptDirty, setPromptDirty] = useState(false);
    const [scale, setScale] = useState("1k");
    const [ratio, setRatio] = useState("source");
    const [sourceRatio, setSourceRatio] = useState("1:1");

    useEffect(() => {
        if (open) {
            setParams(defaultParams);
            setPromptDirty(false);
            setPromptText(buildAnglePrompt(defaultParams));
            setScale("1k");
            setRatio("source");
        }
    }, [dataUrl, open]);

    useEffect(() => {
        if (!open || !dataUrl) return;
        const image = new Image();
        image.onload = () => setSourceRatio(inferMediaRatio(`${image.naturalWidth}x${image.naturalHeight}`, "1:1"));
        image.src = dataUrl;
    }, [dataUrl, open]);

    const resolvedRatio = ratio === "source" ? sourceRatio : ratio;
    const resolvedSize = computeMediaSize(scale, resolvedRatio);

    const update = <Key extends keyof CanvasImageAngleParams>(key: Key, value: CanvasImageAngleParams[Key]) => {
        setParams((current) => {
            const next = { ...current, [key]: value };
            if (!promptDirty) setPromptText(buildAnglePrompt(next));
            return next;
        });
    };

    return (
        <Modal title={null} open={open && Boolean(dataUrl)} onCancel={onClose} footer={null} width={1000} centered destroyOnHidden>
            <div className="space-y-5">
                <div>
                    <h2 className="text-xl font-semibold">{t("canvas.editors.angleTitle")}</h2>
                    <p className="mt-1 text-sm opacity-60">{t("canvas.editors.angleDescription")}</p>
                </div>
                <div className="grid gap-6 md:grid-cols-[minmax(380px,1fr)_360px]">
                    <div className="flex min-h-[380px] flex-col overflow-hidden rounded-xl border">
                        <CameraOrbitPreview dataUrl={dataUrl} params={params} onChange={setParams} />
                        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-black/10 px-3 py-2 dark:border-white/10">
                            <Button size="small" className="w-fit" icon={<RotateCcw className="size-4" />} onClick={() => { setParams(defaultParams); setPromptDirty(false); setPromptText(buildAnglePrompt(defaultParams)); setScale("1k"); setRatio("source"); }}>
                                {t("canvas.editors.reset")}
                            </Button>
                            <span className="text-[11px] opacity-50">{t("canvas.editors.orbitHint")}</span>
                        </div>
                    </div>
                    <div className="space-y-6 py-2">
                        <div className="grid grid-cols-[88px_1fr] items-center gap-4">
                            <span className="font-medium opacity-75">{t("canvas.editors.scope")}</span>
                            <Segmented
                                className="w-fit"
                                value={params.angleScope}
                                options={[
                                    { label: t("canvas.editors.scopeScene"), value: "scene" },
                                    { label: t("canvas.editors.scopeCharacter"), value: "character" },
                                ]}
                                onChange={(value) => update("angleScope", value as "scene" | "character")}
                            />
                        </div>
                        <AngleSlider label={t("canvas.editors.horizontal")} value={params.horizontalAngle} min={0} max={360} step={1} precision={0} suffix="deg" onChange={(value) => update("horizontalAngle", value)} />
                        <AngleSlider label={t("canvas.editors.pitch")} value={params.pitchAngle} min={-30} max={60} step={1} precision={0} suffix="deg" onChange={(value) => update("pitchAngle", value)} />
                        <AngleSlider label={t("canvas.editors.distance")} value={params.cameraDistance} min={1} max={10} step={0.1} precision={1} onChange={(value) => update("cameraDistance", value)} />
                        <div className="grid grid-cols-[88px_1fr_72px] items-center gap-4">
                            <span className="font-medium opacity-75">{t("canvas.editors.lens")}</span>
                            <Segmented
                                className="w-fit"
                                value={params.wideAngle ? "wide" : "standard"}
                                options={[
                                    { label: t("canvas.editors.standard"), value: "standard" },
                                    { label: t("canvas.editors.wide"), value: "wide" },
                                ]}
                                onChange={(value) => update("wideAngle", value === "wide")}
                            />
                        </div>
                        <div className="grid grid-cols-[88px_1fr] items-center gap-4">
                            <span className="font-medium opacity-75">{t("canvas.editors.scaleLabel")}</span>
                            <Segmented
                                className="w-fit"
                                value={scale}
                                options={[
                                    { label: "1K", value: "1k" },
                                    { label: "2K", value: "2k" },
                                    { label: "4K", value: "4k" },
                                ]}
                                onChange={(value) => setScale(value)}
                            />
                        </div>
                        <div className="grid grid-cols-[88px_1fr] items-center gap-4">
                            <span className="font-medium opacity-75">{t("canvas.editors.ratioLabel")}</span>
                            <Select
                                className="w-full"
                                value={ratio}
                                onChange={(value) => setRatio(value)}
                                options={[
                                    { label: t("canvas.editors.ratioSource"), value: "source" },
                                    ...mediaRatioOptions.filter((item) => item.value !== "auto").map((item) => ({ label: item.value, value: item.value })),
                                ]}
                            />
                        </div>
                        <div className="space-y-2">
                            <span className="font-medium opacity-75">{t("canvas.editors.promptLabel")}</span>
                            <Input.TextArea
                                rows={5}
                                value={promptText}
                                placeholder={t("canvas.editors.promptPlaceholder")}
                                onChange={(event) => { setPromptText(event.target.value); setPromptDirty(true); }}
                            />
                        </div>
                    </div>
                </div>
                <div className="flex justify-end">
                    <Button type="primary" size="large" icon={<WandSparkles className="size-4" />} onClick={() => onConfirm({ ...params, promptOverride: promptDirty ? promptText : undefined, size: resolvedSize })}>
                        {t("canvas.editors.aiGenerate")}
                    </Button>
                </div>
            </div>
        </Modal>
    );
}

function AngleSlider({ label, value, min, max, step, precision = 0, suffix = "", onChange }: { label: string; value: number; min: number; max: number; step: number; precision?: number; suffix?: string; onChange: (value: number) => void }) {
    return (
        <div className="grid grid-cols-[88px_1fr_96px] items-center gap-4">
            <span className="font-medium opacity-75">{label}</span>
            <Slider min={min} max={max} step={step} value={value} onChange={onChange} />
            <InputNumber
                size="small"
                style={{ width: 90 }}
                min={min}
                max={max}
                step={step}
                precision={precision}
                value={value}
                suffix={suffix || undefined}
                onChange={(next) => onChange(Number(next ?? min))}
            />
        </div>
    );
}
