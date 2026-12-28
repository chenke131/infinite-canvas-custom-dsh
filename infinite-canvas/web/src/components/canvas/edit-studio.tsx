import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useParams } from "react-router-dom";
import { message } from "antd";
import {
    Clapperboard,
    Copy,
    Download,
    Film,
    Image as ImageIcon,
    Library,
    LoaderCircle,
    Music2,
    Pause,
    Play,
    Plus,
    Redo2,
    Scissors,
    SkipBack,
    Sparkles,
    Trash2,
    Undo2,
    Upload,
    Volume2,
    VolumeX,
    X,
    ZoomIn,
    ZoomOut,
} from "lucide-react";

import { LOCAL_GATEWAY_BASE_URL } from "@/constant/app-mode";
import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { CanvasNodeContext } from "@/types/canvas-plugin";
import {
    addUploadedEditRecords,
    editMediaFileExtension,
    editMediaFromLibraryItem,
    editMediaFromNode,
    editUploadRecordFromMedia,
    getEditMediaBlob,
    probeEditMedia,
    resolveEditMediaUrl,
    type EditLibraryItem,
} from "@/lib/canvas/edit-library";
import {
    appendMedia,
    buildEditExportPlan,
    clampNumber,
    duplicateAudioClip,
    duplicateVideoClip,
    EDIT_ASPECT_LABELS,
    EDIT_ASPECT_SIZES,
    EDIT_ASPECTS,
    editId,
    editTotalDuration,
    effectiveAudioClips,
    findSameMedia,
    formatEditPrecise,
    formatEditTime,
    getEditMedia,
    locateVideoClip,
    moveAudioClip,
    normalizeEditState,
    patchAudioClip,
    patchVideoClip,
    pickSceneCuts,
    removeClip,
    removeVideoClip,
    reorderIndexAtTime,
    reorderVideoClip,
    splitAtPlayhead,
    splitVideoClipAtPoints,
    trimAudioClipBy,
    trimVideoClipBy,
    videoClipStart,
    type EditAspect,
    type EditAudioClip,
    type EditClipTarget,
    type EditMedia,
    type EditMediaKind,
    type EditState,
    type EditVideoClip,
} from "@/lib/canvas/edit-timeline";
import { EditAssetLibrary } from "@/components/canvas/edit-asset-library";

type Props = { ctx: CanvasNodeContext; onClose: () => void };
type DragInfo =
    | { type: "trim-video"; id: string; edge: "left" | "right"; startX: number; pps: number; base: EditState }
    | { type: "trim-audio"; id: string; edge: "left" | "right"; startX: number; pps: number; base: EditState }
    | { type: "move-audio"; id: string; startX: number; pps: number; baseStart: number; base: EditState }
    | { type: "reorder"; id: string; startX: number; pps: number; base: EditState; targetIndex: number; moved: boolean };

const PREVIEW_SIZES: Record<EditAspect, { width: number; height: number }> = {
    "16:9": { width: 960, height: 540 },
    "9:16": { width: 540, height: 960 },
    "1:1": { width: 720, height: 720 },
    "4:3": { width: 960, height: 720 },
};

const OUTPUT_NODE_SIZES: Record<EditAspect, { width: number; height: number }> = {
    "16:9": { width: 360, height: 203 },
    "9:16": { width: 216, height: 384 },
    "1:1": { width: 280, height: 280 },
    "4:3": { width: 320, height: 240 },
};

function drawMediaFit(ctx: CanvasRenderingContext2D, source: CanvasImageSource, sourceWidth: number, sourceHeight: number, width: number, height: number, fit: EditState["fit"]) {
    if (!sourceWidth || !sourceHeight) return;
    try {
        if (fit === "cover") {
            const scale = Math.max(width / sourceWidth, height / sourceHeight);
            const sw = width / scale;
            const sh = height / scale;
            const sx = (sourceWidth - sw) / 2;
            const sy = (sourceHeight - sh) / 2;
            ctx.drawImage(source, sx, sy, sw, sh, 0, 0, width, height);
        } else {
            const scale = Math.min(width / sourceWidth, height / sourceHeight);
            const dw = sourceWidth * scale;
            const dh = sourceHeight * scale;
            ctx.drawImage(source, (width - dw) / 2, (height - dh) / 2, dw, dh);
        }
    } catch {
        // 视频还没解出首帧时忽略这一帧
    }
}

function roundTime(value: number) {
    return Math.round(value * 1000) / 1000;
}

function NumberField({
    value,
    min,
    max,
    step = 0.1,
    testId,
    onCommit,
    width = 86,
}: {
    value: number;
    min: number;
    max: number;
    step?: number;
    testId?: string;
    onCommit: (value: number) => void;
    width?: number;
}) {
    const [draft, setDraft] = useState(() => String(roundTime(value)));
    useEffect(() => {
        setDraft(String(roundTime(value)));
    }, [value]);
    const commit = () => {
        const parsed = Number(draft);
        if (!Number.isFinite(parsed)) {
            setDraft(String(roundTime(value)));
            return;
        }
        const clamped = roundTime(clampNumber(parsed, min, max));
        setDraft(String(clamped));
        if (Math.abs(clamped - value) > 0.0005) onCommit(clamped);
    };
    return (
        <input
            data-testid={testId}
            type="number"
            value={draft}
            min={min}
            max={max}
            step={step}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
                if (event.key === "Enter") (event.currentTarget as HTMLInputElement).blur();
                if (event.key === "Escape") {
                    setDraft(String(roundTime(value)));
                    (event.currentTarget as HTMLInputElement).blur();
                }
            }}
            className="h-7 rounded-md border px-2 text-right text-xs tabular-nums outline-none focus:border-orange-400"
            style={{ width, background: "#111114", borderColor: "#33333a", color: "#f4f4f5" }}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
        />
    );
}

function detectSceneCuts(url: string, trimIn: number, duration: number): Promise<number[]> {
    return new Promise((resolve) => {
        const video = document.createElement("video");
        video.preload = "auto";
        video.muted = true;
        video.playsInline = true;
        let settled = false;
        const finish = (cuts: number[]) => {
            if (settled) return;
            settled = true;
            video.pause();
            video.removeAttribute("src");
            video.load();
            resolve(cuts);
        };
        const timer = window.setTimeout(() => finish([]), 20000);
        const cleanupFinish = (cuts: number[]) => {
            window.clearTimeout(timer);
            finish(cuts);
        };
        video.onerror = () => cleanupFinish([]);
        video.onloadedmetadata = () => {
            void (async () => {
                try {
                    const sourceDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : trimIn + duration;
                    const usable = Math.max(0, Math.min(duration, sourceDuration - trimIn));
                    if (usable < 0.8) return cleanupFinish([]);
                    const step = clampNumber(Math.max(0.35, usable / 70), 0.35, 1.2);
                    const canvas = document.createElement("canvas");
                    canvas.width = 48;
                    canvas.height = 27;
                    const ctx = canvas.getContext("2d", { willReadFrequently: true });
                    if (!ctx) return cleanupFinish([]);
                    const seekTo = (time: number) =>
                        new Promise<void>((done) => {
                            let finished = false;
                            const complete = () => {
                                if (finished) return;
                                finished = true;
                                video.removeEventListener("seeked", complete);
                                done();
                            };
                            video.addEventListener("seeked", complete);
                            video.currentTime = Math.max(0, Math.min(sourceDuration - 0.02, time));
                            window.setTimeout(complete, 1500);
                        });
                    const grab = () => {
                        ctx.drawImage(video, 0, 0, 48, 27);
                        return ctx.getImageData(0, 0, 48, 27).data;
                    };
                    await seekTo(trimIn + 0.02);
                    let previous = grab();
                    const samples: Array<{ time: number; diff: number }> = [];
                    for (let local = step; local < usable - 0.08; local += step) {
                        if (settled) return;
                        await seekTo(trimIn + local);
                        const current = grab();
                        let sum = 0;
                        for (let i = 0; i < current.length; i += 4) {
                            sum += Math.abs(current[i] - previous[i]) + Math.abs(current[i + 1] - previous[i + 1]) + Math.abs(current[i + 2] - previous[i + 2]);
                        }
                        samples.push({ time: local, diff: sum / ((current.length / 4) * 3) });
                        previous = current;
                    }
                    const cuts = pickSceneCuts(samples, { minGap: 0.7, maxCuts: 12 }).map((item) => item.time);
                    cleanupFinish(cuts);
                } catch {
                    cleanupFinish([]);
                }
            })();
        };
        video.src = url;
    });
}

async function uploadFilesAsEditMedia(files: File[]): Promise<EditMedia[]> {
    const result: EditMedia[] = [];
    const records = [];
    for (const file of files) {
        if (file.type.startsWith("image/")) {
            const image = await uploadImage(file);
            const media: EditMedia = {
                id: editId("media"),
                kind: "image",
                name: file.name || "图片素材",
                storageKey: image.storageKey,
                url: image.url,
                width: image.width,
                height: image.height,
                mimeType: image.mimeType || "image/png",
                bytes: image.bytes,
                source: "uploaded",
                createdAt: Date.now(),
            };
            result.push(media);
            const record = editUploadRecordFromMedia(media);
            if (record) records.push(record);
        } else if (file.type.startsWith("video/")) {
            const video = await uploadMediaFile(file, "video");
            const media: EditMedia = {
                id: editId("media"),
                kind: "video",
                name: file.name || "视频素材",
                storageKey: video.storageKey,
                url: video.url,
                duration: video.durationMs ? video.durationMs / 1000 : undefined,
                width: video.width,
                height: video.height,
                mimeType: video.mimeType || "video/mp4",
                bytes: video.bytes,
                source: "uploaded",
                createdAt: Date.now(),
            };
            result.push(media);
            const record = editUploadRecordFromMedia(media);
            if (record) records.push(record);
        } else if (file.type.startsWith("audio/")) {
            const audio = await uploadMediaFile(file, "audio");
            const media: EditMedia = {
                id: editId("media"),
                kind: "audio",
                name: file.name || "音频素材",
                storageKey: audio.storageKey,
                url: audio.url,
                duration: audio.durationMs ? audio.durationMs / 1000 : undefined,
                mimeType: audio.mimeType || "audio/mpeg",
                bytes: audio.bytes,
                source: "uploaded",
                createdAt: Date.now(),
            };
            result.push(media);
            const record = editUploadRecordFromMedia(media);
            if (record) records.push(record);
        }
    }
    addUploadedEditRecords(records);
    return result;
}

export function EditStudio({ ctx, onClose }: Props) {
    const params = useParams<{ id: string }>();
    const currentProjectId = params.id || "";
    const projectTitle = useCanvasStore((state) => state.projects.find((project) => project.id === currentProjectId)?.title || "");
    // 剪辑器占满全屏时把全局消息条下移到顶栏下方，避免遮住顶栏按钮；同时把键盘焦点锁进剪辑器
    const studioRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
        message.config({ top: 60 });
        studioRef.current?.focus({ preventScroll: true });
        return () => {
            message.config({ top: 8 });
        };
    }, []);
    const initialRef = useRef<EditState>(normalizeEditState(ctx.node.metadata?.edit));
    const [state, setState] = useState<EditState>(initialRef.current);
    const [currentTime, setCurrentTime] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [selectedClip, setSelectedClip] = useState<EditClipTarget | null>(null);
    const [pps, setPps] = useState(84);
    const [libraryOpen, setLibraryOpen] = useState(false);
    const [previewMuted, setPreviewMuted] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [smartSplitting, setSmartSplitting] = useState(false);
    const [dragInfo, setDragInfo] = useState<DragInfo | null>(null);
    const [reorderDx, setReorderDx] = useState(0);
    const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });

    useEffect(() => {
        if (!libraryOpen) studioRef.current?.focus({ preventScroll: true });
    }, [libraryOpen]);

    const ctxRef = useRef(ctx);
    ctxRef.current = ctx;
    const stateRef = useRef(state);
    stateRef.current = state;
    const ppsRef = useRef(pps);
    ppsRef.current = pps;
    const currentTimeRef = useRef(0);
    const playingRef = useRef(false);
    const previewMutedRef = useRef(previewMuted);
    previewMutedRef.current = previewMuted;
    const exportingRef = useRef(exporting);
    exportingRef.current = exporting;
    const clockRef = useRef({ time: 0, wall: 0 });
    const historyRef = useRef<{ past: EditState[]; future: EditState[] }>({ past: [], future: [] });
    const lastHistoryKeyRef = useRef<string | null>(null);
    const lastHistoryAtRef = useRef(0);
    const selectedRef = useRef<EditClipTarget | null>(selectedClip);
    selectedRef.current = selectedClip;
    const totalRef = useRef(0);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const mediaHostRef = useRef<HTMLDivElement | null>(null);
    const elementsRef = useRef<Map<string, HTMLVideoElement | HTMLAudioElement>>(new Map());
    const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
    const currentVideoKeyRef = useRef<string | null>(null);
    // 每个媒体元素上一次「明显跑偏后强制纠偏」的时间戳：播放中只做低频纠偏，避免每帧 seek 造成画面频闪
    const mediaCorrectAtRef = useRef<Map<string, number>>(new Map());
    const playheadRef = useRef<HTMLDivElement | null>(null);
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const dragRef = useRef<DragInfo | null>(null);
    const directUploadRef = useRef<HTMLInputElement | null>(null);
    const renderFrameRef = useRef<(time: number) => void>(() => undefined);
    const syncElementsRef = useRef<(time: number, forceSeek?: boolean) => void>(() => undefined);
    const applyStateDirectRef = useRef<(next: EditState) => void>(() => undefined);

    const total = editTotalDuration(state);
    totalRef.current = total;
    const selectedVideo = selectedClip?.kind === "video" ? state.clips.find((clip) => clip.id === selectedClip.id) : undefined;
    const selectedAudio = selectedClip?.kind === "audio" ? state.audios.find((clip) => clip.id === selectedClip.id) : undefined;
    const selectedMedia = selectedVideo ? getEditMedia(state, selectedVideo.mediaId) : selectedAudio ? getEditMedia(state, selectedAudio.mediaId) : undefined;
    const selectedEffectiveAudio = selectedAudio ? effectiveAudioClips(state).find((clip) => clip.id === selectedAudio.id) : undefined;

    const syncHistoryFlags = useCallback(() => {
        setHistoryState({ canUndo: historyRef.current.past.length > 0, canRedo: historyRef.current.future.length > 0 });
    }, []);

    const applyStateDirect = useCallback((next: EditState) => {
        stateRef.current = next;
        setState(next);
        ctxRef.current.updateMetadata({ edit: next });
    }, []);
    applyStateDirectRef.current = applyStateDirect;

    const commit = useCallback(
        (next: EditState, options?: { historyKey?: string }) => {
            const previous = stateRef.current;
            if (previous === next) return;
            if (JSON.stringify(previous) === JSON.stringify(next)) return;
            const now = Date.now();
            const coalesce = Boolean(options?.historyKey) && lastHistoryKeyRef.current === options?.historyKey && now - lastHistoryAtRef.current < 650;
            if (!coalesce) {
                historyRef.current.past.push(previous);
                if (historyRef.current.past.length > 60) historyRef.current.past.shift();
                historyRef.current.future = [];
            }
            lastHistoryKeyRef.current = options?.historyKey || null;
            lastHistoryAtRef.current = now;
            applyStateDirect(next);
            syncHistoryFlags();
        },
        [applyStateDirect, syncHistoryFlags],
    );

    const pushHistoryFrom = useCallback(
        (base: EditState) => {
            historyRef.current.past.push(base);
            if (historyRef.current.past.length > 60) historyRef.current.past.shift();
            historyRef.current.future = [];
            lastHistoryKeyRef.current = null;
            syncHistoryFlags();
        },
        [syncHistoryFlags],
    );

    const undo = useCallback(() => {
        const previous = historyRef.current.past.pop();
        if (!previous) return;
        historyRef.current.future.push(stateRef.current);
        lastHistoryKeyRef.current = null;
        applyStateDirect(previous);
        syncHistoryFlags();
    }, [applyStateDirect, syncHistoryFlags]);

    const redo = useCallback(() => {
        const next = historyRef.current.future.pop();
        if (!next) return;
        historyRef.current.past.push(stateRef.current);
        lastHistoryKeyRef.current = null;
        applyStateDirect(next);
        syncHistoryFlags();
    }, [applyStateDirect, syncHistoryFlags]);

    const ensureMediaElement = useCallback((clipKey: string, media: EditMedia, clipId: string) => {
        const map = elementsRef.current;
        let element = map.get(clipKey);
        const token = `${media.id}|${media.storageKey || ""}|${media.url || ""}`;
        if (!element) {
            element = media.kind === "video" ? document.createElement("video") : document.createElement("audio");
            element.preload = "auto";
            element.setAttribute("playsinline", "");
            element.dataset.clipKey = clipKey;
            element.style.position = "fixed";
            element.style.left = "-9999px";
            element.style.top = "0";
            element.style.width = "2px";
            element.style.height = "2px";
            element.style.opacity = "0";
            element.style.pointerEvents = "none";
            const host = mediaHostRef.current || document.body;
            host.appendChild(element);
            map.set(clipKey, element);
            const current = element;
            current.addEventListener("loadedmetadata", () => {
                const snapshot = stateRef.current;
                const idNow = current.dataset.clipId || "";
                const clipNow = media.kind === "audio" ? snapshot.audios.find((item) => item.id === idNow) : snapshot.clips.find((item) => item.id === idNow);
                const mediaNow = clipNow ? getEditMedia(snapshot, clipNow.mediaId) : undefined;
                const realDuration = Number.isFinite(current.duration) && current.duration > 0 ? current.duration : undefined;
                if (mediaNow && mediaNow.kind !== "image" && (!mediaNow.duration || mediaNow.duration <= 0) && realDuration) {
                    const next: EditState = {
                        ...snapshot,
                        media: snapshot.media.map((item) =>
                            item.id === mediaNow.id
                                ? {
                                      ...item,
                                      duration: realDuration,
                                      width: item.kind === "video" ? (current as HTMLVideoElement).videoWidth || item.width : item.width,
                                      height: item.kind === "video" ? (current as HTMLVideoElement).videoHeight || item.height : item.height,
                                  }
                                : item,
                        ),
                    };
                    applyStateDirectRef.current(next);
                }
                if (playingRef.current) syncElementsRef.current(currentTimeRef.current, true);
                else if (currentVideoKeyRef.current === clipKey) requestAnimationFrame(() => renderFrameRef.current(currentTimeRef.current));
            });
            current.addEventListener("seeked", () => {
                if (!playingRef.current && currentVideoKeyRef.current === clipKey) renderFrameRef.current(currentTimeRef.current);
            });
            current.addEventListener("loadeddata", () => {
                if (currentVideoKeyRef.current === clipKey) renderFrameRef.current(currentTimeRef.current);
            });
            current.addEventListener("error", () => {
                // 素材文件缺失时保留背景画面，由导出阶段给出明确错误
            });
        }
        element.dataset.clipId = clipId;
        if (element.dataset.token !== token) {
            element.dataset.token = token;
            element.removeAttribute("src");
            element.load();
            const target = element;
            void resolveEditMediaUrl(media).then((url) => {
                if (!url || map.get(clipKey) !== target || target.dataset.token !== token) return;
                target.src = url;
                target.load();
                if (!playingRef.current && currentVideoKeyRef.current === clipKey) {
                    try {
                        target.currentTime = 0;
                    } catch {
                        // 元数据还未就绪
                    }
                }
            });
        }
        return element;
    }, []);

    const syncMediaAt = useCallback(
        (time: number, forceSeek = false) => {
            const snapshot = stateRef.current;
            const active = locateVideoClip(snapshot.clips, time);
            const activeKey = active ? `v:${active.clip.id}` : null;
            currentVideoKeyRef.current = activeKey;
            const isPlaying = playingRef.current;
            const masterMuted = previewMutedRef.current;

            for (let index = 0; index < snapshot.clips.length; index += 1) {
                const clip = snapshot.clips[index];
                const media = getEditMedia(snapshot, clip.mediaId);
                if (!media || media.kind !== "video") continue;
                const key = `v:${clip.id}`;
                const element = ensureMediaElement(key, media, clip.id) as HTMLVideoElement;
                const isActive = key === activeKey;
                element.volume = clampNumber(clip.volume, 0, 1);
                element.muted = masterMuted || Boolean(clip.muted);
                if (isActive) {
                    const start = videoClipStart(snapshot.clips, index);
                    const desired = clampNumber(clip.trimIn + (time - start), clip.trimIn, clip.trimIn + clip.duration);
                    if (isPlaying) {
                        if (forceSeek || element.paused) {
                            // 起播 / 手动定位 / 切入新片段：一次性对齐到精确位置
                            try {
                                element.currentTime = desired;
                            } catch {
                                // 尚未加载元数据
                            }
                            mediaCorrectAtRef.current.delete(key);
                        } else if (!element.seeking && Math.abs(element.currentTime - desired) > 0.35) {
                            // 正常播放时以视频自身的播放进度为准（见 tick）；只有明显跑偏才纠偏，且 1.2s 内最多一次。
                            // 不能每帧按墙钟 seek：视频会一直停在 seeking 状态，预览画面就会黑一下亮一下地频闪。
                            const nowMs = performance.now();
                            const lastCorrect = mediaCorrectAtRef.current.get(key) || 0;
                            if (nowMs - lastCorrect > 1200) {
                                mediaCorrectAtRef.current.set(key, nowMs);
                                try {
                                    element.currentTime = desired;
                                } catch {
                                    // 尚未加载元数据
                                }
                            }
                        }
                        if (element.paused && element.src) {
                            const promise = element.play();
                            if (promise?.catch) {
                                promise.catch((error: unknown) => {
                                    if ((error as { name?: string })?.name === "NotAllowedError" && !element.muted) {
                                        element.muted = true;
                                        void element.play().catch(() => undefined);
                                    }
                                });
                            }
                        }
                    } else {
                        if (!element.paused) element.pause();
                        if (forceSeek || Math.abs(element.currentTime - desired) > 0.025) {
                            try {
                                element.currentTime = desired;
                            } catch {
                                // 尚未加载元数据
                            }
                        }
                    }
                } else if (!element.paused) {
                    element.pause();
                }
            }

            for (const clip of snapshot.audios) {
                const media = getEditMedia(snapshot, clip.mediaId);
                if (!media || media.kind !== "audio") continue;
                const key = `a:${clip.id}`;
                const element = ensureMediaElement(key, media, clip.id) as HTMLAudioElement;
                const activeAudio = time >= clip.start && time < clip.start + clip.duration;
                element.volume = clampNumber(clip.volume, 0, 1);
                element.muted = masterMuted || Boolean(clip.muted);
                const desired = clampNumber(clip.trimIn + (time - clip.start), clip.trimIn, clip.trimIn + clip.duration);
                if (isPlaying) {
                    if (activeAudio) {
                        if (forceSeek || element.paused) {
                            try {
                                element.currentTime = desired;
                            } catch {
                                // 尚未加载元数据
                            }
                            mediaCorrectAtRef.current.delete(key);
                        } else if (!element.seeking && Math.abs(element.currentTime - desired) > 0.35) {
                            const nowMs = performance.now();
                            const lastCorrect = mediaCorrectAtRef.current.get(key) || 0;
                            if (nowMs - lastCorrect > 1200) {
                                mediaCorrectAtRef.current.set(key, nowMs);
                                try {
                                    element.currentTime = desired;
                                } catch {
                                    // 尚未加载元数据
                                }
                            }
                        }
                        if (element.paused && element.src) {
                            const promise = element.play();
                            if (promise?.catch) {
                                promise.catch((error: unknown) => {
                                    if ((error as { name?: string })?.name === "NotAllowedError" && !element.muted) {
                                        element.muted = true;
                                        void element.play().catch(() => undefined);
                                    }
                                });
                            }
                        }
                    } else if (!element.paused) {
                        element.pause();
                    }
                } else {
                    if (!element.paused) element.pause();
                    if (activeAudio && forceSeek) {
                        try {
                            element.currentTime = desired;
                        } catch {
                            // 尚未加载元数据
                        }
                    }
                }
            }
        },
        [ensureMediaElement],
    );
    syncElementsRef.current = syncMediaAt;

    const renderFrame = useCallback((time: number) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx2d = canvas.getContext("2d");
        if (!ctx2d) return;
        const snapshot = stateRef.current;
        const size = PREVIEW_SIZES[snapshot.aspect];
        if (canvas.width !== size.width || canvas.height !== size.height) {
            canvas.width = size.width;
            canvas.height = size.height;
        }
        const paintBackground = () => {
            ctx2d.fillStyle = snapshot.background || "#000000";
            ctx2d.fillRect(0, 0, canvas.width, canvas.height);
        };
        const active = locateVideoClip(snapshot.clips, time);
        if (!active) {
            paintBackground();
            return;
        }
        const media = getEditMedia(snapshot, active.clip.mediaId);
        if (!media) {
            paintBackground();
            return;
        }
        if (media.kind === "image") {
            const imageKey = `${media.id}:${media.storageKey || ""}:${media.url || ""}`;
            let image = imageCacheRef.current.get(imageKey);
            if (!image) {
                image = new Image();
                const img = image;
                img.onload = () => {
                    if (currentVideoKeyRef.current === `v:${active.clip.id}`) renderFrameRef.current(currentTimeRef.current);
                };
                imageCacheRef.current.set(imageKey, img);
                void resolveEditMediaUrl(media).then((url) => {
                    if (url) img.src = url;
                });
            }
            if (image.complete && image.naturalWidth > 0) {
                paintBackground();
                drawMediaFit(ctx2d, image, image.naturalWidth, image.naturalHeight, canvas.width, canvas.height, snapshot.fit);
            }
            return;
        }
        const element = elementsRef.current.get(`v:${active.clip.id}`) as HTMLVideoElement | undefined;
        if (element && element.readyState >= 2 && element.videoWidth > 0) {
            paintBackground();
            drawMediaFit(ctx2d, element, element.videoWidth, element.videoHeight, canvas.width, canvas.height, snapshot.fit);
        }
        // 视频帧还没解出来（切片段、seek 中）时保留上一帧画面，不要先刷黑底再画，否则会黑一下亮一下地闪
    }, []);
    renderFrameRef.current = renderFrame;

    const pausePlayback = useCallback(() => {
        if (!playingRef.current) return;
        const totalNow = editTotalDuration(stateRef.current);
        const exact = clampNumber(clockRef.current.time + (performance.now() - clockRef.current.wall) / 1000, 0, totalNow);
        playingRef.current = false;
        setPlaying(false);
        currentTimeRef.current = exact;
        setCurrentTime(exact);
        if (playheadRef.current) playheadRef.current.style.left = `${exact * ppsRef.current}px`;
        syncMediaAt(exact, false);
        renderFrame(exact);
    }, [renderFrame, syncMediaAt]);

    const seekTo = useCallback(
        (value: number) => {
            const totalNow = editTotalDuration(stateRef.current);
            const time = clampNumber(value, 0, totalNow);
            currentTimeRef.current = time;
            setCurrentTime(time);
            if (playheadRef.current) playheadRef.current.style.left = `${time * ppsRef.current}px`;
            if (playingRef.current) clockRef.current = { time, wall: performance.now() };
            syncMediaAt(time, true);
            renderFrame(time);
        },
        [renderFrame, syncMediaAt],
    );

    const startPlayback = useCallback(() => {
        const totalNow = editTotalDuration(stateRef.current);
        if (totalNow <= 0) {
            message.info("请先添加素材到时间线");
            return;
        }
        let start = currentTimeRef.current;
        if (start >= totalNow - 0.03) start = 0;
        currentTimeRef.current = start;
        setCurrentTime(start);
        clockRef.current = { time: start, wall: performance.now() };
        playingRef.current = true;
        setPlaying(true);
        syncMediaAt(start, true);
        renderFrame(start);
    }, [renderFrame, syncMediaAt]);

    const togglePlayback = useCallback(() => {
        if (playingRef.current) pausePlayback();
        else startPlayback();
    }, [pausePlayback, startPlayback]);

    useEffect(() => {
        if (!playing) return;
        let raf = 0;
        let lastUi = 0;
        const tick = () => {
            if (!playingRef.current) return;
            const totalNow = editTotalDuration(stateRef.current);
            const nowMs = performance.now();
            let raw = clockRef.current.time + (nowMs - clockRef.current.wall) / 1000;
            let time = clampNumber(raw, 0, totalNow);
            // 播放中若落在视频片段、且该 <video> 正在正常播放，则用视频的真实播放进度驱动时间线：
            // 画面、播放头、声音由此天然对齐，也不需要再按墙钟去 seek 视频（那是预览频闪的根源）。
            const snapshotNow = stateRef.current;
            const activeNow = locateVideoClip(snapshotNow.clips, time);
            if (activeNow) {
                const element = elementsRef.current.get(`v:${activeNow.clip.id}`) as HTMLVideoElement | undefined;
                if (element && !element.paused && !element.seeking && element.readyState >= 2 && element.videoWidth > 0) {
                    const clipStart = videoClipStart(snapshotNow.clips, activeNow.index);
                    const expected = activeNow.clip.trimIn + (time - clipStart);
                    if (Math.abs(element.currentTime - expected) < 0.6) {
                        const clipEnd = clipStart + activeNow.clip.duration;
                        time = clampNumber(clipStart + (element.currentTime - activeNow.clip.trimIn), clipStart, clipEnd);
                        raw = time;
                        clockRef.current = { time, wall: nowMs };
                    }
                }
            }
            currentTimeRef.current = time;
            if (playheadRef.current) playheadRef.current.style.left = `${time * ppsRef.current}px`;
            syncMediaAt(time, false);
            renderFrame(time);
            const now = nowMs;
            if (now - lastUi > 70 || raw >= totalNow) {
                lastUi = now;
                setCurrentTime(time);
            }
            if (raw >= totalNow) {
                playingRef.current = false;
                setPlaying(false);
                currentTimeRef.current = totalNow;
                setCurrentTime(totalNow);
                syncMediaAt(totalNow, false);
                renderFrame(totalNow);
                return;
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [playing, renderFrame, syncMediaAt]);

    useEffect(() => {
        const totalNow = editTotalDuration(state);
        if (currentTimeRef.current > totalNow + 0.001) {
            const nextTime = Math.max(0, totalNow);
            currentTimeRef.current = nextTime;
            setCurrentTime(nextTime);
            if (playingRef.current) clockRef.current = { time: nextTime, wall: performance.now() };
        }
        if (!playingRef.current) {
            const time = currentTimeRef.current;
            if (playheadRef.current) playheadRef.current.style.left = `${time * ppsRef.current}px`;
            syncMediaAt(time, false);
            renderFrame(time);
        }
    }, [state, pps, renderFrame, syncMediaAt]);

    useEffect(() => {
        setSelectedClip((previous) => {
            if (!previous) return previous;
            const exists = previous.kind === "video" ? state.clips.some((clip) => clip.id === previous.id) : state.audios.some((clip) => clip.id === previous.id);
            return exists ? previous : null;
        });
    }, [state]);

    useEffect(() => {
        const validKeys = new Set<string>();
        for (const clip of state.clips) {
            const media = getEditMedia(state, clip.mediaId);
            if (media?.kind === "video") validKeys.add(`v:${clip.id}`);
        }
        for (const clip of state.audios) validKeys.add(`a:${clip.id}`);
        for (const [key, element] of Array.from(elementsRef.current.entries())) {
            if (validKeys.has(key)) continue;
            element.pause();
            element.removeAttribute("src");
            element.load();
            element.remove();
            elementsRef.current.delete(key);
            mediaCorrectAtRef.current.delete(key);
            if (currentVideoKeyRef.current === key) currentVideoKeyRef.current = null;
        }
    }, [state]);

    // 连线自动导入：已连接的上游图片 / 视频 / 音频节点首次打开时进入时间线，不占用撤销栈
    useEffect(() => {
        let cancelled = false;
        const upstream = ctxRef.current.getUpstream();
        if (!upstream.length) return;
        void (async () => {
            let next = stateRef.current;
            let changed = false;
            const targets: EditClipTarget[] = [];
            for (const node of upstream) {
                if (cancelled) return;
                const base = editMediaFromNode(node, currentProjectId, projectTitle || undefined);
                if (!base) continue;
                if (findSameMedia(next, base)) continue;
                let media: EditMedia = { ...base, id: editId("media"), source: "linked" };
                if ((media.kind === "video" || media.kind === "audio") && !media.duration) {
                    const url = await resolveEditMediaUrl(media);
                    if (url) {
                        const info = await probeEditMedia(url, media.kind);
                        if (info.duration) media = { ...media, duration: info.duration };
                        if (media.kind === "video") {
                            media = { ...media, width: media.width || info.width, height: media.height || info.height };
                        }
                    }
                }
                const result = appendMedia(next, media, { start: media.kind === "audio" ? 0 : currentTimeRef.current });
                next = result.state;
                changed = true;
                if (result.clipId) targets.push(media.kind === "audio" ? { kind: "audio", id: result.clipId } : { kind: "video", id: result.clipId });
            }
            if (changed && !cancelled) {
                applyStateDirect(next);
                if (targets.length) setSelectedClip(targets[targets.length - 1]);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [applyStateDirect, currentProjectId, projectTitle]);

    useEffect(() => {
        return () => {
            for (const element of elementsRef.current.values()) {
                element.pause();
                element.removeAttribute("src");
                element.load();
                element.remove();
            }
            elementsRef.current.clear();
            imageCacheRef.current.clear();
        };
    }, []);

    useEffect(() => {
        if (!previewMuted && playingRef.current) return;
        syncMediaAt(currentTimeRef.current, false);
    }, [previewMuted, syncMediaAt]);

    const handleSplit = useCallback(() => {
        const result = splitAtPlayhead(stateRef.current, currentTimeRef.current, selectedRef.current);
        if (!result.split) {
            message.info("请把播放头移到片段中间再分割（距边缘至少 0.15 秒）");
            return;
        }
        commit(result.state);
        if (result.target) setSelectedClip(result.target);
    }, [commit]);

    const handleDuplicate = useCallback(() => {
        const selected = selectedRef.current;
        const snapshot = stateRef.current;
        let target = selected;
        if (!target) {
            const located = locateVideoClip(snapshot.clips, currentTimeRef.current);
            if (located) target = { kind: "video", id: located.clip.id };
            else {
                const audio = snapshot.audios.find((clip) => currentTimeRef.current >= clip.start && currentTimeRef.current < clip.start + clip.duration);
                if (audio) target = { kind: "audio", id: audio.id };
            }
        }
        if (!target) {
            message.info("请先选中要复制的片段");
            return;
        }
        const result = target.kind === "video" ? duplicateVideoClip(snapshot, target.id) : duplicateAudioClip(snapshot, target.id);
        if (!result.clipId) return;
        commit(result.state);
        setSelectedClip({ kind: target.kind, id: result.clipId });
    }, [commit]);

    const handleDelete = useCallback(() => {
        const target = selectedRef.current;
        if (!target) {
            message.info("请先选中要删除的片段");
            return;
        }
        const snapshot = stateRef.current;
        const removed = removeClip(snapshot, target);
        if (removed === snapshot) return;
        commit(removed);
        setSelectedClip(null);
    }, [commit]);

    const handleClearTimeline = useCallback(() => {
        const snapshot = stateRef.current;
        if (!snapshot.clips.length && !snapshot.audios.length) return;
        commit({ ...snapshot, clips: [], audios: [] });
        setSelectedClip(null);
        seekTo(0);
        message.success("已清空时间线（素材库保留，可随时重新添加）");
    }, [commit, seekTo]);

    const handleSmartSplit = useCallback(async () => {
        if (smartSplitting) return;
        const snapshot = stateRef.current;
        const selected = selectedRef.current;
        let target = selected?.kind === "video" ? snapshot.clips.find((clip) => clip.id === selected.id) : undefined;
        if (!target) {
            const located = locateVideoClip(snapshot.clips, currentTimeRef.current);
            target = located?.clip;
        }
        if (!target) {
            message.info("请先选中一个视频片段（智能分割只作用于视频）");
            return;
        }
        const media = getEditMedia(snapshot, target.mediaId);
        if (!media || media.kind !== "video") {
            message.info("智能分割只支持视频片段，图片/音频请用「分割」");
            return;
        }
        if (target.duration < 0.8) {
            message.info("片段太短，无需智能分割");
            return;
        }
        pausePlayback();
        setSmartSplitting(true);
        message.loading({ content: "正在分析镜头切换点...", key: "edit-smart-split", duration: 0 });
        try {
            const url = await resolveEditMediaUrl(media);
            if (!url) throw new Error("找不到视频文件");
            const cuts = await detectSceneCuts(url, target.trimIn, target.duration);
            message.destroy("edit-smart-split");
            const latest = stateRef.current;
            const currentTarget = latest.clips.find((clip) => clip.id === target!.id);
            if (!currentTarget) return;
            if (cuts.length) {
                const splitState = splitVideoClipAtPoints(latest, target.id, cuts);
                if (splitState !== latest) {
                    commit(splitState);
                    setSelectedClip({ kind: "video", id: target.id });
                    message.success(`检测到 ${cuts.length} 处镜头切换，已拆成 ${cuts.length + 1} 段`);
                    return;
                }
            }
            const index = latest.clips.findIndex((clip) => clip.id === target!.id);
            const timelineStart = videoClipStart(latest.clips, index);
            const mid = splitAtPlayhead(latest, timelineStart + currentTarget.duration / 2, { kind: "video", id: target.id });
            if (mid.split) {
                commit(mid.state);
                setSelectedClip({ kind: "video", id: target.id });
                message.info("未检测到明显镜头切换，已按中点拆成 2 段");
            } else {
                message.info("未检测到可分割的镜头切换");
            }
        } catch (error) {
            message.destroy("edit-smart-split");
            message.error(`智能分割失败：${error instanceof Error ? error.message : "未知错误"}`);
        } finally {
            setSmartSplitting(false);
        }
    }, [commit, pausePlayback, smartSplitting]);

    const addLibraryItems = useCallback(
        async (items: EditLibraryItem[]) => {
            if (!items.length) return;
            let next = stateRef.current;
            let lastTarget: EditClipTarget | null = null;
            let added = 0;
            for (const item of items) {
                const base = editMediaFromLibraryItem(item);
                let media: EditMedia = { ...base, id: editId("media") };
                if ((media.kind === "video" || media.kind === "audio") && (!media.duration || media.duration <= 0)) {
                    const url = await resolveEditMediaUrl(media);
                    if (url) {
                        const info = await probeEditMedia(url, media.kind);
                        if (info.duration) media = { ...media, duration: info.duration };
                        if (media.kind === "video") media = { ...media, width: media.width || info.width, height: media.height || info.height };
                    }
                }
                const result = appendMedia(next, media, { start: currentTimeRef.current });
                next = result.state;
                added += 1;
                if (result.clipId) lastTarget = media.kind === "audio" ? { kind: "audio", id: result.clipId } : { kind: "video", id: result.clipId };
            }
            if (added) {
                commit(next);
                if (lastTarget) setSelectedClip(lastTarget);
                message.success(`已添加 ${added} 个素材到时间线`);
            }
        },
        [commit],
    );

    const addUploadedFiles = useCallback(
        async (files: File[]) => {
            const candidates = files.filter((file) => file.type.startsWith("image/") || file.type.startsWith("video/") || file.type.startsWith("audio/"));
            if (!candidates.length) {
                if (files.length) message.warning("仅支持视频、图片、音频文件");
                return;
            }
            const hide = message.loading("正在上传素材...", 0);
            try {
                const medias = await uploadFilesAsEditMedia(candidates);
                hide();
                let next = stateRef.current;
                let lastTarget: EditClipTarget | null = null;
                for (const media of medias) {
                    const result = appendMedia(next, media, { start: currentTimeRef.current });
                    next = result.state;
                    if (result.clipId) lastTarget = media.kind === "audio" ? { kind: "audio", id: result.clipId } : { kind: "video", id: result.clipId };
                }
                if (medias.length) {
                    commit(next);
                    if (lastTarget) setSelectedClip(lastTarget);
                    message.success(`已上传并添加 ${medias.length} 个素材`);
                }
            } catch (error) {
                hide();
                message.error(`上传素材失败：${error instanceof Error ? error.message : "未知错误"}`);
            }
        },
        [commit],
    );

    const handleExport = useCallback(async () => {
        if (exportingRef.current) return;
        const snapshot = stateRef.current;
        if (!snapshot.clips.length) {
            message.info("时间线还是空的，先添加素材再导出");
            return;
        }
        pausePlayback();
        setExporting(true);
        exportingRef.current = true;
        const hide = message.loading("正在合成 MP4 成片，请稍候...", 0);
        try {
            const plan = buildEditExportPlan(snapshot);
            const mediaById = new Map(snapshot.media.map((media) => [media.id, media]));
            const formData = new FormData();
            const assetsForPlan: typeof plan.assets = [];
            for (const asset of plan.assets) {
                const media = mediaById.get(asset.id);
                if (!media) throw new Error(`素材不存在：${asset.id}`);
                const blob = await getEditMediaBlob(media);
                const ext = editMediaFileExtension(media, blob.type);
                const mime = media.mimeType || blob.type || "";
                const filename = `${asset.id}.${ext}`;
                assetsForPlan.push({ ...asset, mime, filename });
                formData.append(`asset_${asset.id}`, blob, filename);
            }
            formData.append("plan", JSON.stringify({ ...plan, assets: assetsForPlan }));
            const baseUrl = LOCAL_GATEWAY_BASE_URL.replace(/\/v1\/?$/i, "").replace(/\/+$/, "");
            const response = await fetch(`${baseUrl}/v1/edits/render`, { method: "POST", body: formData });
            if (!response.ok) {
                let detail = `HTTP ${response.status}`;
                try {
                    const data = await response.json();
                    detail = data?.error?.message || detail;
                } catch {
                    // 非 JSON 错误
                }
                throw new Error(detail);
            }
            const blob = await response.blob();
            if (!blob.size) throw new Error("导出文件为空");
            const uploaded = await uploadMediaFile(blob, "video");
            const node = ctxRef.current.node;
            const aspect = snapshot.aspect;
            const nodeSize = OUTPUT_NODE_SIZES[aspect];
            const outputId = editId("video");
            const title = `${node.title || "剪辑预览"} · 成片`;
            const durationMs = uploaded.durationMs || Math.round(plan.duration * 1000);
            const width = uploaded.width || plan.width;
            const height = uploaded.height || plan.height;
            const latest = stateRef.current;
            const nextExport = {
                storageKey: uploaded.storageKey,
                url: uploaded.url,
                filename: `${title}.mp4`,
                bytes: uploaded.bytes,
                durationMs,
                width,
                height,
                exportedAt: Date.now(),
                nodeId: outputId,
            };
            const nextState: EditState = { ...latest, lastExport: nextExport };
            // 先把新视频节点放到画布上并连好线，再更新本节点的导出记录。
            ctxRef.current.applyOps([
                {
                    type: "add_node",
                    id: outputId,
                    nodeType: CanvasNodeType.Video,
                    title,
                    position: {
                        x: node.position.x + node.width + 90,
                        y: node.position.y + Math.max(0, (node.height - nodeSize.height) / 2),
                    },
                    width: nodeSize.width,
                    height: nodeSize.height,
                    metadata: {
                        content: uploaded.url,
                        storageKey: uploaded.storageKey,
                        status: "success",
                        naturalWidth: width,
                        naturalHeight: height,
                        bytes: uploaded.bytes,
                        mimeType: uploaded.mimeType || "video/mp4",
                        durationMs,
                        prompt: `剪辑成片 · ${plan.clips.length} 段 · ${aspect} · ${formatEditTime(plan.duration, true)}`,
                        generationMode: "video",
                    },
                },
                { type: "connect_nodes", fromNodeId: node.id, toNodeId: outputId },
            ]);
            applyStateDirect(nextState);
            useAssetStore.getState().addAsset({
                kind: "video",
                title,
                coverUrl: "",
                tags: [],
                source: "Canvas",
                data: {
                    url: uploaded.url,
                    storageKey: uploaded.storageKey,
                    width,
                    height,
                    bytes: uploaded.bytes,
                    mimeType: uploaded.mimeType || "video/mp4",
                },
                metadata: { source: "canvas-edit", editorNodeId: node.id, durationMs },
            });
            hide();
            message.success(`导出成功：${formatEditTime(plan.duration, true)} 成片已生成并连接到画布视频节点`);
        } catch (error) {
            hide();
            console.error("[edit] export failed", error);
            message.error(`导出失败：${error instanceof Error ? error.message : "未知错误"}`);
        } finally {
            exportingRef.current = false;
            setExporting(false);
        }
    }, [applyStateDirect, pausePlayback]);

    // 拖拽裁剪、拖动音频、主轨排序共用的全局指针监听
    useEffect(() => {
        if (!dragInfo) return;
        const handleMove = (event: PointerEvent) => {
            const drag = dragRef.current;
            if (!drag) return;
            if (drag.type === "trim-video") {
                const delta = (event.clientX - drag.startX) / drag.pps;
                applyStateDirect(trimVideoClipBy(drag.base, drag.id, drag.edge, delta));
            } else if (drag.type === "trim-audio") {
                const delta = (event.clientX - drag.startX) / drag.pps;
                applyStateDirect(trimAudioClipBy(drag.base, drag.id, drag.edge, delta));
            } else if (drag.type === "move-audio") {
                const delta = (event.clientX - drag.startX) / drag.pps;
                applyStateDirect(patchAudioClip(drag.base, drag.id, { start: drag.baseStart + delta }));
            } else {
                const scroller = scrollRef.current;
                if (scroller) {
                    const rect = scroller.getBoundingClientRect();
                    const localTime = Math.max(0, (event.clientX - rect.left + scroller.scrollLeft) / drag.pps);
                    drag.targetIndex = reorderIndexAtTime(drag.base.clips, drag.id, localTime);
                    drag.moved = drag.moved || Math.abs(event.clientX - drag.startX) > 4;
                    setReorderDx(event.clientX - drag.startX);
                }
            }
        };
        const finish = (cancelled = false) => {
            const drag = dragRef.current;
            dragRef.current = null;
            setDragInfo(null);
            setReorderDx(0);
            if (!drag) return;
            if (drag.type === "reorder") {
                if (cancelled) return;
                const originalIndex = drag.base.clips.findIndex((clip) => clip.id === drag.id);
                if (drag.moved && drag.targetIndex !== originalIndex) {
                    const next = reorderVideoClip(drag.base, drag.id, drag.targetIndex);
                    if (JSON.stringify(next) !== JSON.stringify(drag.base)) {
                        pushHistoryFrom(drag.base);
                        applyStateDirect(next);
                    }
                }
                return;
            }
            if (cancelled) {
                applyStateDirect(drag.base);
                return;
            }
            const finalState = stateRef.current;
            if (JSON.stringify(finalState) !== JSON.stringify(drag.base)) pushHistoryFrom(drag.base);
        };
        const handleUp = () => finish(false);
        const handleCancel = () => finish(true);
        window.addEventListener("pointermove", handleMove);
        window.addEventListener("pointerup", handleUp);
        window.addEventListener("pointercancel", handleCancel);
        return () => {
            window.removeEventListener("pointermove", handleMove);
            window.removeEventListener("pointerup", handleUp);
            window.removeEventListener("pointercancel", handleCancel);
        };
    }, [applyStateDirect, dragInfo, pushHistoryFrom]);

    const beginTrim = (event: ReactPointerEvent, kind: "video" | "audio", id: string, edge: "left" | "right") => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        pausePlayback();
        setSelectedClip({ kind, id });
        const info: DragInfo =
            kind === "video"
                ? { type: "trim-video", id, edge, startX: event.clientX, pps: ppsRef.current, base: stateRef.current }
                : { type: "trim-audio", id, edge, startX: event.clientX, pps: ppsRef.current, base: stateRef.current };
        dragRef.current = info;
        setDragInfo(info);
    };

    const beginClipInteraction = (event: ReactPointerEvent, kind: "video" | "audio", clip: EditVideoClip | EditAudioClip) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        setSelectedClip({ kind, id: clip.id });
        const base = stateRef.current;
        let info: DragInfo;
        if (kind === "video") {
            const originalIndex = base.clips.findIndex((item) => item.id === clip.id);
            info = { type: "reorder", id: clip.id, startX: event.clientX, pps: ppsRef.current, base, targetIndex: originalIndex, moved: false };
        } else {
            const audio = clip as EditAudioClip;
            info = { type: "move-audio", id: clip.id, startX: event.clientX, pps: ppsRef.current, baseStart: audio.start, base };
        }
        dragRef.current = info;
        setDragInfo(info);
    };

    const startScrub = (event: ReactPointerEvent) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const scroller = scrollRef.current;
        if (!scroller) return;
        const update = (clientX: number) => {
            const rect = scroller.getBoundingClientRect();
            const time = (clientX - rect.left + scroller.scrollLeft) / ppsRef.current;
            seekTo(time);
        };
        update(event.clientX);
        const onMove = (moveEvent: PointerEvent) => update(moveEvent.clientX);
        const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
    };

    const updateProject = (patch: Partial<Pick<EditState, "aspect" | "fit" | "background">>, historyKey?: string) => {
        commit({ ...stateRef.current, ...patch }, historyKey ? { historyKey } : undefined);
    };

    const actionsRef = useRef({
        undo,
        redo,
        split: handleSplit,
        smart: () => void handleSmartSplit(),
        togglePlayback,
        deleteSelected: handleDelete,
        duplicate: handleDuplicate,
    });
    actionsRef.current = {
        undo,
        redo,
        split: handleSplit,
        smart: () => void handleSmartSplit(),
        togglePlayback,
        deleteSelected: handleDelete,
        duplicate: handleDuplicate,
    };

    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const libraryOpenRef = useRef(libraryOpen);
    libraryOpenRef.current = libraryOpen;

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const targetEl = event.target instanceof Element ? event.target : null;
            const editing = Boolean(targetEl && (targetEl.tagName === "INPUT" || targetEl.tagName === "TEXTAREA" || targetEl.tagName === "SELECT" || (targetEl as HTMLElement).isContentEditable));
            const libraryRoot = libraryOpenRef.current ? document.querySelector('[data-testid="edit-asset-library"]') : null;
            const inLibrary = Boolean(targetEl && libraryRoot && libraryRoot.contains(targetEl));
            const inStudio = Boolean(targetEl && studioRef.current && studioRef.current.contains(targetEl));
            if (libraryOpenRef.current) {
                if (event.key === "Escape") {
                    event.preventDefault();
                    setLibraryOpen(false);
                    return;
                }
                // 焦点若落在弹层之外，屏蔽画布级快捷键；弹层内部保留按钮键盘可达性
                if (!inLibrary) event.stopPropagation();
                return;
            }
            // 焦点意外落到 body 时屏蔽画布快捷键（Delete 删除画布节点、Ctrl+Z 画布撤销等）
            if (!inStudio && !editing) event.stopPropagation();
            const mod = event.ctrlKey || event.metaKey;
            if (mod && event.key.toLowerCase() === "z") {
                event.preventDefault();
                if (event.shiftKey) actionsRef.current.redo();
                else actionsRef.current.undo();
                return;
            }
            if (mod && event.key.toLowerCase() === "y") {
                event.preventDefault();
                actionsRef.current.redo();
                return;
            }
            if (editing) return;
            if (event.code === "Space") {
                event.preventDefault();
                actionsRef.current.togglePlayback();
                return;
            }
            if (event.key === "Delete" || event.key === "Backspace") {
                event.preventDefault();
                actionsRef.current.deleteSelected();
                return;
            }
            if (event.key.toLowerCase() === "s" && !mod) {
                event.preventDefault();
                actionsRef.current.split();
                return;
            }
            if (event.key === "Escape" && !exportingRef.current) onCloseRef.current();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, []);

    const contentWidth = Math.max(860, Math.ceil(total * pps) + 280);
    const tickStep = pps >= 70 ? 1 : pps >= 44 ? 2 : 5;
    const ticks = useMemo(() => {
        const count = Math.floor(contentWidth / (tickStep * pps)) + 1;
        return Array.from({ length: Math.min(count, 500) }, (_, index) => index * tickStep);
    }, [contentWidth, pps, tickStep]);
    const activeAudioClips = useMemo(() => effectiveAudioClips(state), [state]);

    const previewCanvas = (
        <canvas
            ref={canvasRef}
            data-testid="edit-preview-canvas"
            width={PREVIEW_SIZES[state.aspect].width}
            height={PREVIEW_SIZES[state.aspect].height}
            className="max-h-[44vh] max-w-full rounded-xl border border-white/10 bg-black shadow-2xl"
            style={{ display: state.clips.length ? "block" : "none" }}
        />
    );

    const panelBg = "#121215";
    const borderColor = "#26262c";
    const toolButtonClass = "inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs transition disabled:cursor-not-allowed disabled:opacity-35";

    return createPortal(
        <div
            ref={studioRef}
            tabIndex={-1}
            className="fixed inset-0 z-[1400] flex flex-col outline-none"
            style={{ background: "#09090b", color: "#e4e4e7" }}
            data-testid="edit-studio"
            data-canvas-no-zoom=""
            onPointerDownCapture={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (target && target.closest("input,textarea,select,button,a,[contenteditable='true']")) return;
                window.setTimeout(() => {
                    const root = studioRef.current;
                    const active = document.activeElement;
                    if (root && (!active || active === document.body || !root.contains(active))) root.focus({ preventScroll: true });
                }, 0);
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            {/* 顶栏 */}
            <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-3" style={{ background: panelBg, borderColor }}>
                <div className="flex min-w-0 items-center gap-2.5">
                    <span className="grid size-8 place-items-center rounded-lg" style={{ background: "rgba(249,115,22,0.15)", color: "#fb923c" }}>
                        <Clapperboard className="size-4" />
                    </span>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <span className="truncate text-[13px] font-semibold text-zinc-100">{ctx.node.title || "剪辑预览"}</span>
                            <span className="rounded px-1.5 py-0.5 text-[10px]" style={{ background: "#222227", color: "#a1a1aa" }}>{state.clips.length} 段 · {formatEditTime(total, true)}</span>
                        </div>
                        <div className="text-[10px] text-zinc-500">剪辑器 · {state.aspect} · {EDIT_ASPECT_SIZES[state.aspect].width}×{EDIT_ASPECT_SIZES[state.aspect].height} · 30fps</div>
                    </div>
                </div>

                <div className="flex items-center gap-0.5">
                    <button type="button" data-testid="edit-undo" title="撤销 (Ctrl+Z)" aria-label="撤销" disabled={!historyState.canUndo} onClick={undo} className={toolButtonClass} style={{ color: "#d4d4d8" }}>
                        <Undo2 className="size-4" />
                    </button>
                    <button type="button" data-testid="edit-redo" title="重做 (Ctrl+Shift+Z)" aria-label="重做" disabled={!historyState.canRedo} onClick={redo} className={toolButtonClass} style={{ color: "#d4d4d8" }}>
                        <Redo2 className="size-4" />
                    </button>
                    <span className="mx-1.5 h-5 w-px" style={{ background: "#2e2e35" }} />
                    <button type="button" data-testid="edit-split" title="在播放头处分割 (S)" onClick={handleSplit} disabled={!state.clips.length} className={toolButtonClass} style={{ color: "#d4d4d8" }}>
                        <Scissors className="size-4" />
                        <span className="hidden md:inline">分割</span>
                    </button>
                    <button type="button" data-testid="edit-smart-split" title="按镜头切换智能分割" onClick={() => void handleSmartSplit()} disabled={!state.clips.length || smartSplitting} className={toolButtonClass} style={{ color: "#d4d4d8" }}>
                        {smartSplitting ? <LoaderCircle className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
                        <span className="hidden md:inline">智能分割</span>
                    </button>
                    <button type="button" data-testid="edit-duplicate" title="复制片段" aria-label="复制片段" onClick={handleDuplicate} disabled={!selectedClip} className={toolButtonClass} style={{ color: "#d4d4d8" }}>
                        <Copy className="size-4" />
                    </button>
                    <button type="button" data-testid="edit-delete" title="删除片段 (Delete)" aria-label="删除片段" onClick={handleDelete} disabled={!selectedClip} className={toolButtonClass} style={{ color: "#f87171" }}>
                        <Trash2 className="size-4" />
                    </button>
                </div>

                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        data-testid="edit-open-library"
                        onClick={() => {
                            pausePlayback();
                            setLibraryOpen(true);
                        }}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs text-zinc-200 transition hover:bg-white/5"
                        style={{ borderColor: "#33333a" }}
                    >
                        <Library className="size-3.5" />
                        素材库
                    </button>
                    <button
                        type="button"
                        data-testid="edit-export"
                        disabled={exporting || !state.clips.length}
                        onClick={() => void handleExport()}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-40"
                        style={{ background: "#f97316" }}
                    >
                        {exporting ? <LoaderCircle className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                        {exporting ? "合成中..." : "导出成片"}
                    </button>
                    <button type="button" data-testid="edit-close" aria-label="关闭剪辑器" disabled={exporting} onClick={onClose} className="grid size-8 place-items-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-white disabled:opacity-35">
                        <X className="size-4" />
                    </button>
                </div>
            </header>

            <div className="flex min-h-0 flex-1">
                <div className="flex min-w-0 flex-1 flex-col">
                    {/* 预览区 */}
                    <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4" style={{ background: "radial-gradient(circle at 50% 42%, #15151a 0%, #09090b 70%)" }}>
                        {!state.clips.length ? (
                            <div className="flex flex-col items-center gap-3 text-center" data-testid="edit-preview-empty">
                                <div className="grid size-16 place-items-center rounded-2xl border border-dashed border-zinc-700 text-zinc-500">
                                    <Clapperboard className="size-7" />
                                </div>
                                <div className="text-sm text-zinc-400">连接或上传素材节点以进入剪辑器</div>
                                <button type="button" onClick={() => setLibraryOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white" style={{ background: "#f97316" }}>
                                    <Plus className="size-3.5" /> 添加素材
                                </button>
                            </div>
                        ) : (
                            previewCanvas
                        )}
                        {!state.clips.length ? previewCanvas : null}
                        {exporting ? (
                            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 backdrop-blur-sm" data-testid="edit-exporting">
                                <LoaderCircle className="size-7 animate-spin text-orange-400" />
                                <div className="text-xs text-zinc-200">正在合成 MP4 成片...</div>
                                <div className="text-[10px] text-zinc-500">按时间线裁剪、拼接画面并混入音频</div>
                            </div>
                        ) : null}
                    </div>

                    {/* 播放控制条 */}
                    <div className="flex h-12 shrink-0 items-center justify-center gap-3 border-t px-4" style={{ background: "#101013", borderColor }}>
                        <button type="button" aria-label="回到开头" title="回到开头" disabled={!state.clips.length} onClick={() => seekTo(0)} className="grid size-8 place-items-center rounded-lg text-zinc-400 transition hover:bg-white/5 hover:text-white disabled:opacity-30">
                            <SkipBack className="size-4" />
                        </button>
                        <button
                            type="button"
                            data-testid="edit-play"
                            aria-label={playing ? "暂停" : "播放"}
                            title={playing ? "暂停 (空格)" : "播放 (空格)"}
                            disabled={!state.clips.length}
                            onClick={togglePlayback}
                            className="grid size-9 place-items-center rounded-full text-white transition disabled:opacity-30"
                            style={{ background: playing ? "#27272a" : "#f97316" }}
                        >
                            {playing ? <Pause className="size-4" /> : <Play className="size-4 translate-x-[1px] fill-current" />}
                        </button>
                        <div className="min-w-[150px] text-center text-xs tabular-nums text-zinc-300" data-testid="edit-time-display">
                            {formatEditTime(currentTime, true)} <span className="text-zinc-600">/</span> {formatEditTime(total, true)}
                        </div>
                        <button
                            type="button"
                            data-testid="edit-preview-mute"
                            aria-label={previewMuted ? "恢复预览声音" : "静音预览"}
                            title={previewMuted ? "恢复预览声音" : "静音预览"}
                            onClick={() => setPreviewMuted((value) => !value)}
                            className="grid size-8 place-items-center rounded-lg text-zinc-400 transition hover:bg-white/5 hover:text-white"
                        >
                            {previewMuted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
                        </button>
                        <span className="ml-1 text-[10px] text-zinc-600">空格播放/暂停 · S 分割 · Ctrl+Z 撤销 · Delete 删除</span>
                    </div>

                    {/* 时间线 */}
                    <section className="flex h-[214px] shrink-0 flex-col border-t" style={{ background: "#0f0f12", borderColor }} data-testid="edit-timeline">
                        <div className="flex h-8 shrink-0 items-center justify-between px-3">
                            <div className="flex items-center gap-2 text-[11px] text-zinc-500">
                                <Film className="size-3.5" />
                                <span>时间线</span>
                                <span className="rounded px-1.5 py-0.5 text-[10px]" style={{ background: "#1b1b20", color: "#a1a1aa" }}>主轨 {state.clips.length} 段 · 音频 {state.audios.length} 段</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <button type="button" data-testid="edit-zoom-out" aria-label="缩小时间线" title="缩小时间线" onClick={() => setPps((value) => clampNumber(value - 16, 36, 200))} className="grid size-6 place-items-center rounded text-zinc-400 hover:bg-white/5 hover:text-white">
                                    <ZoomOut className="size-3.5" />
                                </button>
                                <input
                                    type="range"
                                    min={36}
                                    max={200}
                                    step={4}
                                    value={pps}
                                    aria-label="时间线缩放"
                                    onChange={(event) => setPps(Number(event.target.value))}
                                    className="h-1 w-24 cursor-pointer accent-orange-500"
                                />
                                <button type="button" data-testid="edit-zoom-in" aria-label="放大时间线" title="放大时间线" onClick={() => setPps((value) => clampNumber(value + 16, 36, 200))} className="grid size-6 place-items-center rounded text-zinc-400 hover:bg-white/5 hover:text-white">
                                    <ZoomIn className="size-3.5" />
                                </button>
                            </div>
                        </div>

                        <div className="flex min-h-0 flex-1">
                            {/* 轨道头 */}
                            <div className="w-[62px] shrink-0 border-r text-[11px] text-zinc-500" style={{ borderColor: "#222228", background: "#111114" }}>
                                <div className="h-6 border-b" style={{ borderColor: "#222228" }} />
                                <div className="flex h-[72px] flex-col items-center justify-center gap-1 border-b" style={{ borderColor: "#1c1c21" }}>
                                    <Film className="size-3.5 text-sky-400/80" />
                                    <span>视频</span>
                                </div>
                                <div className="flex h-[54px] flex-col items-center justify-center gap-1">
                                    <Music2 className="size-3.5 text-violet-400/80" />
                                    <span>音频</span>
                                </div>
                            </div>

                            <div ref={scrollRef} className="relative min-w-0 flex-1 overflow-x-auto overflow-y-hidden edit-timeline-scroll" data-testid="edit-timeline-scroll">
                                <div className="relative h-[152px] select-none" style={{ width: contentWidth }}>
                                    {/* 刻度尺 */}
                                    <div className="relative h-6 cursor-pointer border-b" style={{ borderColor: "#222228", background: "#111114" }} onPointerDown={startScrub} data-testid="edit-ruler">
                                        {ticks.map((tick) => (
                                            <div key={tick} className="pointer-events-none absolute top-0 flex h-full flex-col justify-end" style={{ left: tick * pps }}>
                                                <span className="absolute bottom-1 left-1 whitespace-nowrap text-[9px] tabular-nums text-zinc-500">{formatEditTime(tick)}</span>
                                                <span className="h-1.5 w-px" style={{ background: "#3f3f46" }} />
                                            </div>
                                        ))}
                                    </div>

                                    {/* 主轨 */}
                                    <div className="relative h-[72px] cursor-pointer border-b" style={{ borderColor: "#1c1c21", background: "linear-gradient(180deg, rgba(39,39,42,0.16), rgba(24,24,27,0.2))" }} onPointerDown={startScrub} data-testid="edit-video-lane">
                                        {state.clips.map((clip, index) => {
                                            const start = videoClipStart(state.clips, index);
                                            const media = getEditMedia(state, clip.mediaId);
                                            const isSelected = selectedClip?.kind === "video" && selectedClip.id === clip.id;
                                            const isDragging = dragInfo?.type === "reorder" && dragInfo.id === clip.id;
                                            const isAudio = media?.kind === "video";
                                            const left = start * pps;
                                            const width = Math.max(22, clip.duration * pps);
                                            return (
                                                <div
                                                    key={clip.id}
                                                    data-testid="edit-video-clip"
                                                    data-clip-id={clip.id}
                                                    data-start={roundTime(start)}
                                                    data-duration={roundTime(clip.duration)}
                                                    data-selected={isSelected ? "true" : "false"}
                                                    data-dragging={isDragging ? "true" : "false"}
                                                    className="group absolute top-[9px] flex h-[54px] cursor-grab items-center overflow-hidden rounded-lg border text-left active:cursor-grabbing"
                                                    style={{
                                                        left,
                                                        width,
                                                        borderColor: isSelected ? "#fb923c" : "#3b3b45",
                                                        background: isAudio ? "linear-gradient(135deg, #1e3a5f 0%, #172554 100%)" : "linear-gradient(135deg, #14532d 0%, #052e16 100%)",
                                                        boxShadow: isSelected ? "0 0 0 2px rgba(251, 146, 60, 0.35)" : undefined,
                                                        zIndex: isDragging ? 25 : isSelected ? 10 : 2,
                                                        opacity: isDragging ? 0.85 : 1,
                                                        transform: isDragging ? `translateX(${reorderDx}px)` : undefined,
                                                    }}
                                                    onPointerDown={(event) => beginClipInteraction(event, "video", clip)}
                                                >
                                                    <span className="pointer-events-none flex min-w-0 flex-1 flex-col gap-0.5 px-2">
                                                        <span className="flex min-w-0 items-center gap-1 text-[11px] font-medium text-zinc-100">
                                                            {isAudio ? <Film className="size-3 shrink-0 text-sky-300" /> : <ImageIcon className="size-3 shrink-0 text-emerald-300" />}
                                                            <span className="truncate">{media?.name || "视频片段"}</span>
                                                        </span>
                                                        <span className="truncate text-[9px] tabular-nums text-zinc-400">{formatEditTime(clip.duration, true)} · 入点 {formatPreciseShort(clip.trimIn)}{clip.volume < 0.995 || clip.muted ? ` · 音量 ${clip.muted ? "静音" : Math.round(clip.volume * 100) + "%"}` : ""}</span>
                                                    </span>
                                                    <span
                                                        data-testid="edit-clip-handle-left"
                                                        data-edge="left"
                                                        className="absolute inset-y-0 left-0 flex w-2.5 cursor-ew-resize items-center justify-center opacity-0 transition group-hover:opacity-100"
                                                        style={{ background: isSelected ? "rgba(251,146,60,0.55)" : "rgba(255,255,255,0.18)", opacity: isSelected ? 1 : undefined }}
                                                        onPointerDown={(event) => beginTrim(event, "video", clip.id, "left")}
                                                    >
                                                        <span className="h-4 w-[2px] rounded bg-white/80" />
                                                    </span>
                                                    <span
                                                        data-testid="edit-clip-handle-right"
                                                        data-edge="right"
                                                        className="absolute inset-y-0 right-0 flex w-2.5 cursor-ew-resize items-center justify-center opacity-0 transition group-hover:opacity-100"
                                                        style={{ background: isSelected ? "rgba(251,146,60,0.55)" : "rgba(255,255,255,0.18)", opacity: isSelected ? 1 : undefined }}
                                                        onPointerDown={(event) => beginTrim(event, "video", clip.id, "right")}
                                                    >
                                                        <span className="h-4 w-[2px] rounded bg-white/80" />
                                                    </span>
                                                </div>
                                            );
                                        })}
                                    </div>

                                    {/* 音频轨 */}
                                    <div className="relative h-[54px] cursor-pointer" style={{ background: "linear-gradient(180deg, rgba(39,39,42,0.12), rgba(24,24,27,0.16))" }} onPointerDown={startScrub} data-testid="edit-audio-lane">
                                        {state.audios.map((clip) => {
                                            const media = getEditMedia(state, clip.mediaId);
                                            const isSelected = selectedClip?.kind === "audio" && selectedClip.id === clip.id;
                                            const isDragging = dragInfo?.type === "move-audio" && dragInfo.id === clip.id;
                                            const visibleDuration = total > 0 ? Math.max(0, Math.min(clip.duration, total - clip.start)) : clip.duration;
                                            if (visibleDuration <= 0.001) return null;
                                            return (
                                                <div
                                                    key={clip.id}
                                                    data-testid="edit-audio-clip"
                                                    data-clip-id={clip.id}
                                                    data-start={roundTime(clip.start)}
                                                    data-duration={roundTime(clip.duration)}
                                                    data-selected={isSelected ? "true" : "false"}
                                                    data-dragging={isDragging ? "true" : "false"}
                                                    className="group absolute top-[8px] flex h-[38px] cursor-grab items-center overflow-hidden rounded-lg border active:cursor-grabbing"
                                                    style={{
                                                        left: clip.start * pps,
                                                        width: Math.max(20, visibleDuration * pps),
                                                        borderColor: isSelected ? "#fb923c" : "#4c3d6b",
                                                        background: "linear-gradient(135deg, #3b1d63 0%, #2e1065 100%)",
                                                        boxShadow: isSelected ? "0 0 0 2px rgba(251,146,60,0.35)" : undefined,
                                                        zIndex: isSelected ? 10 : 2,
                                                        opacity: isDragging ? 0.9 : 1,
                                                    }}
                                                    onPointerDown={(event) => beginClipInteraction(event, "audio", clip)}
                                                >
                                                    <span className="pointer-events-none flex min-w-0 flex-1 items-center gap-1.5 px-2 text-[11px] text-zinc-100">
                                                        <Music2 className="size-3 shrink-0 text-violet-300" />
                                                        <span className="truncate">{media?.name || "音频"}</span>
                                                        <span className="ml-auto shrink-0 text-[9px] tabular-nums text-violet-200/70">{formatEditTime(clip.duration, true)}</span>
                                                    </span>
                                                    <span
                                                        data-testid="edit-audio-handle-left"
                                                        data-edge="left"
                                                        className="absolute inset-y-0 left-0 flex w-2.5 cursor-ew-resize items-center justify-center"
                                                        style={{ background: isSelected ? "rgba(251,146,60,0.55)" : "rgba(255,255,255,0.12)", opacity: isSelected ? 1 : undefined }}
                                                        onPointerDown={(event) => beginTrim(event, "audio", clip.id, "left")}
                                                    >
                                                        <span className="h-3.5 w-[2px] rounded bg-white/80" />
                                                    </span>
                                                    <span
                                                        data-testid="edit-audio-handle-right"
                                                        data-edge="right"
                                                        className="absolute inset-y-0 right-0 flex w-2.5 cursor-ew-resize items-center justify-center"
                                                        style={{ background: isSelected ? "rgba(251,146,60,0.55)" : "rgba(255,255,255,0.12)", opacity: isSelected ? 1 : undefined }}
                                                        onPointerDown={(event) => beginTrim(event, "audio", clip.id, "right")}
                                                    >
                                                        <span className="h-3.5 w-[2px] rounded bg-white/80" />
                                                    </span>
                                                </div>
                                            );
                                        })}
                                    </div>

                                    {/* 播放头 */}
                                    <div ref={playheadRef} className="pointer-events-none absolute top-0 z-30 h-[150px]" style={{ left: currentTime * pps }} data-testid="edit-playhead">
                                        <div className="absolute left-0 top-0 h-full w-px" style={{ background: "#f97316" }} />
                                        <div className="absolute -left-[5px] top-0 h-2.5 w-2.5 rounded-sm" style={{ background: "#f97316" }} />
                                    </div>

                                    {!state.clips.length ? (
                                        <div className="pointer-events-none absolute inset-x-0 bottom-0 top-6 flex flex-col items-center justify-center gap-2 text-center" data-testid="edit-timeline-empty">
                                            <div className="text-xs text-zinc-500">拖拽素材到编辑轨道，或点击上传素材</div>
                                            <div className="pointer-events-auto flex items-center gap-2">
                                                <button type="button" onClick={() => directUploadRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-white/5" style={{ borderColor: "#3a3a42" }}>
                                                    <Upload className="size-3" /> 上传素材
                                                </button>
                                                <button type="button" onClick={() => setLibraryOpen(true)} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] text-orange-300 hover:bg-orange-500/10">
                                                    <Library className="size-3" /> 打开素材库
                                                </button>
                                            </div>
                                        </div>
                                    ) : null}
                                </div>
                            </div>
                        </div>
                    </section>
                </div>

                {/* 右侧属性栏 */}
                <aside className="flex w-[282px] shrink-0 flex-col overflow-y-auto border-l text-xs" style={{ background: panelBg, borderColor }} data-testid="edit-properties">
                    <div className="border-b px-4 py-3" style={{ borderColor }}>
                        <div className="mb-2.5 text-[11px] font-semibold tracking-wide text-zinc-400">项目设置</div>
                        <label className="flex items-center justify-between gap-2">
                            <span className="text-zinc-500">画面比例</span>
                            <select
                                data-testid="edit-aspect-select"
                                value={state.aspect}
                                onChange={(event) => updateProject({ aspect: event.target.value as EditAspect }, "project-aspect")}
                                className="h-7 rounded-md border px-2 text-xs outline-none"
                                style={{ background: "#111114", borderColor: "#33333a", color: "#f4f4f5" }}
                            >
                                {EDIT_ASPECTS.map((aspect) => (
                                    <option key={aspect} value={aspect}>
                                        {EDIT_ASPECT_LABELS[aspect]}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-500">
                            <span>导出分辨率</span>
                            <span className="tabular-nums text-zinc-300">{EDIT_ASPECT_SIZES[state.aspect].width} × {EDIT_ASPECT_SIZES[state.aspect].height} · 30fps</span>
                        </div>
                        <div className="mt-3 flex items-center justify-between gap-2">
                            <span className="text-zinc-500">画面适配</span>
                            <div className="flex overflow-hidden rounded-lg border" style={{ borderColor: "#33333a" }}>
                                {(
                                    [
                                        { id: "contain" as const, label: "完整显示" },
                                        { id: "cover" as const, label: "填满裁切" },
                                    ]
                                ).map((item) => (
                                    <button
                                        key={item.id}
                                        type="button"
                                        data-testid={`edit-fit-${item.id}`}
                                        onClick={() => updateProject({ fit: item.id }, "project-fit")}
                                        className="px-2.5 py-1 text-[11px] transition"
                                        style={{ background: state.fit === item.id ? "#f97316" : "#111114", color: state.fit === item.id ? "#fff" : "#a1a1aa" }}
                                    >
                                        {item.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="mt-3 flex items-center justify-between gap-2">
                            <span className="text-zinc-500">画布背景</span>
                            <div className="flex items-center gap-2">
                                <input
                                    data-testid="edit-bg-color"
                                    type="color"
                                    value={state.background}
                                    onChange={(event) => updateProject({ background: event.target.value }, "project-bg")}
                                    className="h-7 w-9 cursor-pointer rounded border border-transparent bg-transparent p-0"
                                />
                                <span className="w-16 text-right text-[11px] tabular-nums text-zinc-400">{state.background.toUpperCase()}</span>
                            </div>
                        </div>
                    </div>

                    <div className="flex-1 border-b px-4 py-3" style={{ borderColor }}>
                        <div className="mb-2.5 flex items-center justify-between">
                            <span className="text-[11px] font-semibold tracking-wide text-zinc-400">片段属性</span>
                            {selectedClip ? <span className="rounded px-1.5 py-0.5 text-[10px]" style={{ background: "rgba(249,115,22,0.16)", color: "#fdba74" }}>{selectedClip.kind === "video" ? "主轨片段" : "音频片段"}</span> : null}
                        </div>
                        {selectedVideo ? (
                            <div className="space-y-2.5" data-testid="edit-video-props">
                                <div className="truncate text-[12px] font-medium text-zinc-100">{selectedMedia?.name || "视频片段"}</div>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-zinc-500">入点</span>
                                    <NumberField
                                        testId="edit-prop-trim-in"
                                        value={selectedVideo.trimIn}
                                        min={0}
                                        max={selectedMedia?.kind === "video" ? Math.max(0, (selectedMedia.duration || selectedVideo.trimIn + selectedVideo.duration) - 0.2) : 0}
                                        step={0.1}
                                        onCommit={(value) => commit(patchVideoClip(stateRef.current, selectedVideo.id, { trimIn: value }), { historyKey: `video-trim:${selectedVideo.id}` })}
                                    />
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-zinc-500">片段时长</span>
                                    <NumberField
                                        testId="edit-prop-duration"
                                        value={selectedVideo.duration}
                                        min={0.2}
                                        max={selectedMedia?.kind === "image" ? 600 : Math.max(0.2, (selectedMedia?.duration || selectedVideo.trimIn + selectedVideo.duration) - selectedVideo.trimIn)}
                                        step={0.1}
                                        onCommit={(value) => commit(patchVideoClip(stateRef.current, selectedVideo.id, { duration: value }), { historyKey: `video-duration:${selectedVideo.id}` })}
                                    />
                                </div>
                                {selectedMedia?.kind === "video" ? (
                                    <>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-zinc-500">片段音量</span>
                                            <span className="tabular-nums text-zinc-300">{selectedVideo.muted ? "静音" : `${Math.round(selectedVideo.volume * 100)}%`}</span>
                                        </div>
                                        <input
                                            data-testid="edit-prop-volume"
                                            type="range"
                                            min={0}
                                            max={1}
                                            step={0.01}
                                            value={selectedVideo.volume}
                                            onChange={(event) => commit(patchVideoClip(stateRef.current, selectedVideo.id, { volume: Number(event.target.value) }), { historyKey: `video-volume:${selectedVideo.id}` })}
                                            className="w-full cursor-pointer accent-orange-500"
                                        />
                                        <label className="flex cursor-pointer items-center justify-between">
                                            <span className="text-zinc-500">静音原声</span>
                                            <input
                                                data-testid="edit-prop-muted"
                                                type="checkbox"
                                                checked={Boolean(selectedVideo.muted)}
                                                onChange={(event) => commit(patchVideoClip(stateRef.current, selectedVideo.id, { muted: event.target.checked }), { historyKey: `video-muted:${selectedVideo.id}` })}
                                                className="size-3.5 accent-orange-500"
                                            />
                                        </label>
                                    </>
                                ) : (
                                    <div className="rounded-lg px-2.5 py-2 text-[11px] leading-5 text-zinc-500" style={{ background: "#18181c" }}>图片片段默认展示 3 秒，可修改时长或拖动片段右边缘伸缩，无需入点。</div>
                                )}
                            </div>
                        ) : null}
                        {selectedAudio ? (
                            <div className="space-y-2.5" data-testid="edit-audio-props">
                                <div className="truncate text-[12px] font-medium text-zinc-100">{selectedMedia?.name || "音频片段"}</div>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-zinc-500">开始时间</span>
                                    <NumberField
                                        testId="edit-prop-start"
                                        value={selectedAudio.start}
                                        min={0}
                                        max={Math.max(0, total - 0.2)}
                                        step={0.1}
                                        onCommit={(value) => commit(patchAudioClip(stateRef.current, selectedAudio.id, { start: value }), { historyKey: `audio-start:${selectedAudio.id}` })}
                                    />
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-zinc-500">入点</span>
                                    <NumberField
                                        testId="edit-prop-trim-in"
                                        value={selectedAudio.trimIn}
                                        min={0}
                                        max={Math.max(0, (selectedMedia?.duration || selectedAudio.trimIn + selectedAudio.duration) - 0.2)}
                                        step={0.1}
                                        onCommit={(value) => commit(patchAudioClip(stateRef.current, selectedAudio.id, { trimIn: value }), { historyKey: `audio-trim:${selectedAudio.id}` })}
                                    />
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-zinc-500">片段时长</span>
                                    <NumberField
                                        testId="edit-prop-duration"
                                        value={selectedAudio.duration}
                                        min={0.2}
                                        max={Math.max(0.2, (selectedMedia?.duration || selectedAudio.trimIn + selectedAudio.duration) - selectedAudio.trimIn)}
                                        step={0.1}
                                        onCommit={(value) => commit(patchAudioClip(stateRef.current, selectedAudio.id, { duration: value }), { historyKey: `audio-duration:${selectedAudio.id}` })}
                                    />
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-zinc-500">音量</span>
                                    <span className="tabular-nums text-zinc-300">{selectedAudio.muted ? "静音" : `${Math.round(selectedAudio.volume * 100)}%`}</span>
                                </div>
                                <input
                                    data-testid="edit-prop-volume"
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.01}
                                    value={selectedAudio.volume}
                                    onChange={(event) => commit(patchAudioClip(stateRef.current, selectedAudio.id, { volume: Number(event.target.value) }), { historyKey: `audio-volume:${selectedAudio.id}` })}
                                    className="w-full cursor-pointer accent-orange-500"
                                />
                                <label className="flex cursor-pointer items-center justify-between">
                                    <span className="text-zinc-500">静音此音频</span>
                                    <input
                                        data-testid="edit-prop-muted"
                                        type="checkbox"
                                        checked={Boolean(selectedAudio.muted)}
                                        onChange={(event) => commit(patchAudioClip(stateRef.current, selectedAudio.id, { muted: event.target.checked }), { historyKey: `audio-muted:${selectedAudio.id}` })}
                                        className="size-3.5 accent-orange-500"
                                    />
                                </label>
                                <div className="text-[10px] leading-4 text-zinc-600">该音频在时间线内的有效时长为 {formatEditTime(selectedEffectiveAudio?.duration || 0, true)}；超出的部分不会导出。</div>
                            </div>
                        ) : null}
                        {!selectedClip ? (
                            <div className="space-y-2.5 text-[11px] leading-5 text-zinc-500">
                                <div className="rounded-lg px-2.5 py-2" style={{ background: "#18181c" }}>
                                    点击时间线上的片段可编辑入点、时长、音量；拖动片段中部可调整顺序（视频）或起始时间（音频）；拖动片段左右边缘可裁剪。
                                </div>
                                <div className="flex items-center justify-between rounded-lg px-2.5 py-2" style={{ background: "#18181c" }}>
                                    <span>素材总数</span>
                                    <span className="tabular-nums text-zinc-300">{state.media.length} 个</span>
                                </div>
                                <div className="flex items-center justify-between rounded-lg px-2.5 py-2" style={{ background: "#18181c" }}>
                                    <span>成片总时长</span>
                                    <span className="tabular-nums text-zinc-300">{formatEditTime(total, true)}</span>
                                </div>
                            </div>
                        ) : null}
                    </div>

                    <div className="space-y-2 px-4 py-3">
                        {state.lastExport?.storageKey ? (
                            <div className="rounded-lg border px-2.5 py-2 text-[11px] text-zinc-400" style={{ borderColor: "#2a2a31", background: "#151519" }} data-testid="edit-last-export">
                                <div className="font-medium text-zinc-200">最近导出</div>
                                <div className="mt-0.5 tabular-nums">{formatEditTime((state.lastExport.durationMs || 0) / 1000, true)} · {Math.max(1, Math.round((state.lastExport.bytes || 0) / 1024))} KB</div>
                                <div className="mt-0.5 truncate text-zinc-600">{state.lastExport.storageKey}</div>
                            </div>
                        ) : null}
                        <button
                            type="button"
                            data-testid="edit-clear-timeline"
                            disabled={!state.clips.length && !state.audios.length}
                            onClick={handleClearTimeline}
                            className="w-full rounded-lg border px-2.5 py-1.5 text-[11px] text-zinc-400 transition hover:bg-white/5 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-35"
                            style={{ borderColor: "#33333a" }}
                        >
                            清空时间线（保留素材）
                        </button>
                        <div className="text-[10px] leading-4 text-zinc-600">导出会生成 1080p 级别 MP4 成片，自动存到「我保存的」，并在画布上创建一个已连线的视频节点。</div>
                    </div>
                </aside>
            </div>

            {/* 隐藏媒体宿主：用于预览播放与取帧 */}
            <div ref={mediaHostRef} aria-hidden="true" style={{ position: "fixed", left: -9999, top: 0, width: 2, height: 2, overflow: "hidden", opacity: 0, pointerEvents: "none" }} />

            <input
                ref={directUploadRef}
                data-testid="edit-direct-upload-input"
                type="file"
                multiple
                accept="video/*,image/*,audio/*"
                className="hidden"
                onChange={(event) => {
                    const files = Array.from(event.target.files || []);
                    event.target.value = "";
                    void addUploadedFiles(files);
                }}
            />

            {libraryOpen ? <EditAssetLibrary ctx={ctxRef.current} onAdd={addLibraryItems} onClose={() => setLibraryOpen(false)} /> : null}
        </div>,
        document.body,
    );
}

function formatPreciseShort(seconds: number) {
    return formatEditPrecise(seconds, 2);
}
