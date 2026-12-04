import { useEffect, useState } from "react";
import { Button, Modal, Select } from "antd";
import { Maximize2 } from "lucide-react";


import type { CanvasNodeData } from "@/types/canvas";
import { useCanvasTheme } from "@/lib/canvas/use-canvas-theme";

export type CanvasVideoUpscaleParams = {
    engine: "seedvr2" | "esrgan" | "kandinsky";
    scale: 1.5 | 2;
    resolution: number;
    fps: number;
    batchSize: number;
    colorCorrection: string;
    mode: "ai2x" | "ai4x" | "fast";
    height: number;
    crf: number;
    // Kandinsky VSR 2.0 专属
    kScale: "2x" | "2.25x" | "4x";
    windowFrames: number;
    stitch: "latent" | "pixels";
    overlap: number;
};

const ENGINE_OPTIONS: { value: "seedvr2" | "esrgan" | "kandinsky"; label: string; hint: string }[] = [
    { value: "esrgan", label: "ESRGAN 流式", hint: "逐帧卷积超分 · 快 · 直接 4K" },
    { value: "seedvr2", label: "SeedVR2 扩散", hint: "时序重建 · 慢 · 2K 级" },
    { value: "kandinsky", label: "Kandinsky VSR", hint: "int8 扩散 · 短镜头精修 · 长片很慢" },
];
const MODE_OPTIONS: { value: "fast" | "ai2x" | "ai4x"; label: string; hint: string }[] = [
    { value: "fast", label: "fast", hint: "只做锐化 · 约 4 秒" },
    { value: "ai2x", label: "ai2x", hint: "等效 2× · 约 100 秒" },
    { value: "ai4x", label: "ai4x", hint: "全量 4× · 约 9 分钟" },
];
const HEIGHT_OPTIONS = [1080, 1440, 2160];

// SeedVR2 要求 4n+1 的批大小；越大时间连贯性越好、越吃显存。
const BATCH_OPTIONS = [1, 3, 5, 9, 13];
const COLOR_OPTIONS: { value: string; label: string }[] = [
    { value: "lab", label: "lab · 感知校色（推荐）" },
    { value: "wavelet", label: "wavelet · 抑制闪烁" },
    { value: "wavelet_adaptive", label: "wavelet_adaptive · 自适应" },
    { value: "hsv", label: "hsv · 色相/饱和对齐" },
    { value: "adain", label: "adain · 风格统计对齐" },
    { value: "none", label: "none · 不校色" },
];

type Props = {
    open: boolean;
    node: CanvasNodeData | null;
    onClose: () => void;
    onConfirm: (params: CanvasVideoUpscaleParams) => void;
};

export function CanvasNodeVideoUpscaleDialog({ open, node, onClose, onConfirm }: Props) {
    const theme = useCanvasTheme();
    const [engine, setEngine] = useState<"seedvr2" | "esrgan" | "kandinsky">("esrgan");
    const [mode, setMode] = useState<"fast" | "ai2x" | "ai4x">("ai2x");
    const [height, setHeight] = useState(2160);
    const [scale, setScale] = useState<1.5 | 2>(1.5);
    const [batchSize, setBatchSize] = useState(5);
    const [colorCorrection, setColorCorrection] = useState("lab");
    const [kScale, setKScale] = useState<"2x" | "2.25x" | "4x">("2x");
    const [windowFrames, setWindowFrames] = useState(81);
    const [stitch, setStitch] = useState<"latent" | "pixels">("latent");
    const [overlap, setOverlap] = useState(0.1);
    const [sourceSize, setSourceSize] = useState({ width: 0, height: 0 });

    useEffect(() => {
        if (!open || !node) return;
        setEngine("esrgan");
        setMode("ai2x");
        setHeight(2160);
        setScale(1.5);
        setBatchSize(5);
        setColorCorrection("lab");
        setKScale("2x");
        setWindowFrames(81);
        setStitch("latent");
        setOverlap(0.1);
        setSourceSize({
            width: node.metadata?.naturalWidth || node.width || 0,
            height: node.metadata?.naturalHeight || node.height || 0,
        });
    }, [node, open]);

    if (!node) return null;

    const sourceWidth = sourceSize.width;
    const sourceHeight = sourceSize.height;
    const hasVideo = Boolean(node.metadata?.content);
    const shortest = Math.min(sourceWidth, sourceHeight);
    const resolution = shortest ? Math.min(4096, Math.max(256, Math.round(shortest * scale))) : 1104;
    const outputWidth = sourceWidth ? Math.round((sourceWidth * height) / (sourceHeight || 1)) : 0;
    const outputHeight = height;
    const ksrFactor = kScale === "2x" ? 2 : kScale === "2.25x" ? 2.25 : 4;
    const ksrWidth = sourceWidth ? Math.round(sourceWidth * ksrFactor) : 0;
    const ksrHeight = sourceHeight ? Math.round(sourceHeight * ksrFactor) : 0;
    const ksrFrames = windowFrames;

    return (
        <Modal
            open={open}
            onCancel={onClose}
            footer={null}
            width={560}
            centered
            destroyOnHidden
            transitionName=""
            maskTransitionName=""
            title={
                <span className="flex items-center gap-2">
                    <Maximize2 className="size-4" />
                    {engine === "esrgan" ? "视频超分 · ESRGAN 流式" : engine === "kandinsky" ? "视频超分 · Kandinsky VSR 2.0" : "SeedVR2 视频超分"}
                </span>
            }
        >
            <div className="space-y-4" style={{ color: theme.node.text }}>
                <div className="overflow-hidden rounded-2xl border bg-black" style={{ borderColor: theme.node.stroke }}>
                    {hasVideo ? (
                        <video
                            src={node.metadata?.content}
                            controls
                            playsInline
                            className="max-h-[260px] w-full bg-black object-contain"
                            onLoadedMetadata={(event) =>
                                setSourceSize({
                                    width: event.currentTarget.videoWidth || sourceWidth,
                                    height: event.currentTarget.videoHeight || sourceHeight,
                                })
                            }
                        />
                    ) : (
                        <div className="flex h-40 items-center justify-center text-xs" style={{ color: theme.node.muted }}>
                            源视频还没有内容
                        </div>
                    )}
                </div>

                <div className="text-xs" style={{ color: theme.node.muted }}>
                    源尺寸 {sourceWidth || "?"} × {sourceHeight || "?"} · 24fps · 保留原音频
                </div>

                <div className="space-y-2">
                    <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                        超分引擎
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                        {ENGINE_OPTIONS.map((item) => (
                            <button
                                key={item.value}
                                type="button"
                                className="h-14 rounded-xl border px-3 text-left transition"
                                style={{
                                    borderColor: engine === item.value ? theme.node.text : theme.node.stroke,
                                    background: engine === item.value ? `${theme.node.text}12` : "transparent",
                                    color: theme.node.text,
                                }}
                                onClick={() => setEngine(item.value)}
                            >
                                <div className="text-sm font-medium">{item.label}</div>
                                <div className="text-[11px]" style={{ color: theme.node.muted }}>
                                    {item.hint}
                                </div>
                            </button>
                        ))}
                    </div>
                </div>

                {engine === "esrgan" ? (
                    <>
                        <div className="space-y-2">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                处理模式
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                                {MODE_OPTIONS.map((item) => (
                                    <button
                                        key={item.value}
                                        type="button"
                                        className="h-14 rounded-xl border px-2 text-left transition"
                                        style={{
                                            borderColor: mode === item.value ? theme.node.text : theme.node.stroke,
                                            background: mode === item.value ? `${theme.node.text}12` : "transparent",
                                            color: theme.node.text,
                                        }}
                                        onClick={() => setMode(item.value)}
                                    >
                                        <div className="text-sm font-medium">{item.label}</div>
                                        <div className="text-[11px]" style={{ color: theme.node.muted }}>
                                            {item.hint}
                                        </div>
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="space-y-2">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                目标高度
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                                {HEIGHT_OPTIONS.map((value) => (
                                    <button
                                        key={value}
                                        type="button"
                                        className="h-10 rounded-xl border text-sm font-medium transition"
                                        style={{
                                            borderColor: height === value ? theme.node.text : theme.node.stroke,
                                            background: height === value ? `${theme.node.text}12` : "transparent",
                                            color: theme.node.text,
                                        }}
                                        onClick={() => setHeight(value)}
                                    >
                                        {value}p
                                    </button>
                                ))}
                            </div>
                            <div className="text-[11px] leading-4" style={{ color: theme.node.muted }}>
                                ai2x / ai4x 用 4x-UltraSharp 逐帧超分后在本地 Lanczos 落到目标高度；fast 不跑 AI，只做 Lanczos + 锐化。
                            </div>
                        </div>
                    </>
                ) : engine === "kandinsky" ? (
                    <>
                        <div className="space-y-2">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                放大倍率
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                                {(["2x", "2.25x", "4x"] as const).map((value) => (
                                    <button
                                        key={value}
                                        type="button"
                                        className="h-10 rounded-xl border text-sm font-medium transition"
                                        style={{
                                            borderColor: kScale === value ? theme.node.text : theme.node.stroke,
                                            background: kScale === value ? `${theme.node.text}12` : "transparent",
                                            color: theme.node.text,
                                        }}
                                        onClick={() => setKScale(value)}
                                    >
                                        {value}
                                    </button>
                                ))}
                            </div>
                            <div className="text-[11px] leading-4" style={{ color: theme.node.muted }}>
                                最低就是 2x，没有 1x；4x 的显存和时间大约翻倍。
                            </div>
                        </div>

                        <div className="space-y-2">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                窗口帧数
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                                {([81, 121, 361] as const).map((value) => (
                                    <button
                                        key={value}
                                        type="button"
                                        className="h-10 rounded-xl border text-sm font-medium transition"
                                        style={{
                                            borderColor: windowFrames === value ? theme.node.text : theme.node.stroke,
                                            background: windowFrames === value ? `${theme.node.text}12` : "transparent",
                                            color: theme.node.text,
                                        }}
                                        onClick={() => setWindowFrames(value)}
                                    >
                                        {value}
                                    </button>
                                ))}
                            </div>
                            <div className="text-[11px] leading-4" style={{ color: theme.node.muted }}>
                                必须 1+8k。窗口小只省显存、不省时间：片长超过窗口就会被切段，段数×分块×3 才是总步数。
                            </div>
                        </div>

                        <div className="space-y-2">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                拼接方式
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                {(["latent", "pixels"] as const).map((value) => (
                                    <button
                                        key={value}
                                        type="button"
                                        className="h-10 rounded-xl border text-sm font-medium transition"
                                        style={{
                                            borderColor: stitch === value ? theme.node.text : theme.node.stroke,
                                            background: stitch === value ? `${theme.node.text}12` : "transparent",
                                            color: theme.node.text,
                                        }}
                                        onClick={() => setStitch(value)}
                                    >
                                        {value}
                                    </button>
                                ))}
                            </div>
                            <div className="text-[11px] leading-4" style={{ color: theme.node.muted }}>
                                latent 先拼再解码，快一倍；pixels 每段都解码，接缝略稳但慢。
                            </div>
                        </div>

                        <div className="space-y-2">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                段间重叠
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                {([0.1, 0.2] as const).map((value) => (
                                    <button
                                        key={value}
                                        type="button"
                                        className="h-10 rounded-xl border text-sm font-medium transition"
                                        style={{
                                            borderColor: overlap === value ? theme.node.text : theme.node.stroke,
                                            background: overlap === value ? `${theme.node.text}12` : "transparent",
                                            color: theme.node.text,
                                        }}
                                        onClick={() => setOverlap(value)}
                                    >
                                        {value}
                                    </button>
                                ))}
                            </div>
                        </div>
                    </>
                ) : (
                    <>
                        <div className="space-y-2">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                放大倍数
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                {([1.5, 2] as const).map((value) => (
                                    <button
                                        key={value}
                                        type="button"
                                        className="h-10 rounded-xl border text-sm font-medium transition"
                                        style={{
                                            borderColor: scale === value ? theme.node.text : theme.node.stroke,
                                            background: scale === value ? `${theme.node.text}12` : "transparent",
                                            color: theme.node.text,
                                        }}
                                        onClick={() => setScale(value)}
                                    >
                                        {value}×
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div className="space-y-2">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                批大小（每批帧数）
                            </div>
                            <div className="grid grid-cols-5 gap-2">
                                {BATCH_OPTIONS.map((value) => (
                                    <button
                                        key={value}
                                        type="button"
                                        className="h-9 rounded-xl border text-sm font-medium transition"
                                        style={{
                                            borderColor: batchSize === value ? theme.node.text : theme.node.stroke,
                                            background: batchSize === value ? `${theme.node.text}12` : "transparent",
                                            color: theme.node.text,
                                        }}
                                        onClick={() => setBatchSize(value)}
                                    >
                                        {value}
                                    </button>
                                ))}
                            </div>
                            <div className="text-[11px] leading-4" style={{ color: theme.node.muted }}>
                                越大时间连贯性越好、越吃显存。8G 卡实测：目标短边 ≤512 可跑 9 帧，≤768 可跑 5 帧，再往上只能 1 帧（超了服务端会自动下调）。
                            </div>
                        </div>

                        <div className="space-y-2">
                            <div className="text-xs font-medium" style={{ color: theme.node.muted }}>
                                色彩校正
                            </div>
                            <Select
                                value={colorCorrection}
                                onChange={setColorCorrection}
                                options={COLOR_OPTIONS}
                                style={{ width: "100%" }}
                                size="middle"
                            />
                        </div>
                    </>
                )}

                <div className="space-y-1 rounded-xl border p-3 text-xs" style={{ borderColor: theme.node.stroke, color: theme.node.muted }}>
                    {engine === "kandinsky" ? (
                        <div>
                            输出尺寸 <span style={{ color: theme.node.text }}>{ksrWidth || "?"} × {ksrHeight || "?"}</span>
                        </div>
                    ) : (
                        <div>
                            输出尺寸 <span style={{ color: theme.node.text }}>{outputWidth || "?"} × {outputHeight || "?"}</span>
                        </div>
                    )}
                    {engine === "esrgan" ? (
                        <>
                            <div>
                                模式 <span style={{ color: theme.node.text }}>{mode}</span> · 目标高度{" "}
                                <span style={{ color: theme.node.text }}>{height}</span> · CRF{" "}
                                <span style={{ color: theme.node.text }}>19</span>
                            </div>
                            <div>4x-UltraSharp 逐帧 · HEVC 硬编 · 原音频直通</div>
                        </>
                    ) : engine === "kandinsky" ? (
                        <>
                            <div>
                                倍率 <span style={{ color: theme.node.text }}>{kScale}</span> · 窗口{" "}
                                <span style={{ color: theme.node.text }}>{windowFrames}</span> 帧 · 拼接{" "}
                                <span style={{ color: theme.node.text }}>{stitch}</span> · 重叠{" "}
                                <span style={{ color: theme.node.text }}>{overlap}</span>
                            </div>
                            <div>Kandinsky 6.0 VSR 2.0 int8 · 原音频直通</div>
                        </>
                    ) : (
                        <>
                            <div>
                                目标短边 <span style={{ color: theme.node.text }}>{resolution}px</span>
                            </div>
                            <div>
                                批大小 <span style={{ color: theme.node.text }}>{batchSize}</span> · 校色{" "}
                                <span style={{ color: theme.node.text }}>{colorCorrection}</span>
                            </div>
                            <div>SeedVR2 3B · H.264 · 原音频直通</div>
                        </>
                    )}
                </div>

                <div className="text-[11px] leading-5" style={{ color: theme.node.muted }}>
                    {engine === "esrgan"
                        ? "逐帧处理、显存恒定，多长的片段都能跑完；ai4x 最清晰但慢，赶时间用 ai2x。"
                        : engine === "kandinsky"
                          ? `本机实测：2x、81 窗口时 ${ksrFrames} 帧一个窗口；10 秒素材约 1.5-2 小时，≤3.4 秒才划算。长片交付请走 ESRGAN 流式。`
                          : "耗时随分辨率/时长增长；生成期间请保持画布打开。1.5× 适合 720p→1080p，2× 更慢。"}
                </div>

                <div className="flex justify-end gap-2">
                    <Button onClick={onClose}>取消</Button>
                    <Button
                        type="primary"
                        disabled={!hasVideo}
                        onClick={() =>
                            onConfirm({ engine, scale, resolution, fps: 24, batchSize, colorCorrection, mode, height, crf: 19, kScale, windowFrames, stitch, overlap })
                        }
                    >
                        开始超分
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
