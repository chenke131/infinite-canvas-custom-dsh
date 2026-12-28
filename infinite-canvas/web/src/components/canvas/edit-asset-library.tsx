import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useParams } from "react-router-dom";
import { message } from "antd";
import { Bookmark, Check, Film, History, Image as ImageIcon, LoaderCircle, Music2, Play, Upload, UploadCloud, Video, X } from "lucide-react";

import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import {
    addUploadedEditRecords,
    editMediaPreviewUrl,
    editUploadRecordFromMedia,
    loadEditLibrary,
    readUploadedEditRecords,
    resolveEditMediaUrl,
    type EditLibraryItem,
    type EditLibraryScope,
    type EditLibrarySide,
    type EditLibrarySnapshot,
} from "@/lib/canvas/edit-library";
import { formatEditTime, type EditMediaKind } from "@/lib/canvas/edit-timeline";
import type { CanvasNodeContext } from "@/types/canvas-plugin";

type Props = {
    ctx: CanvasNodeContext;
    onAdd: (items: EditLibraryItem[]) => void | Promise<void>;
    onClose: () => void;
};

const SIDE_ITEMS: Array<{ id: EditLibrarySide; label: string; icon: React.ReactNode }> = [
    { id: "history", label: "生成历史", icon: <History className="size-4" /> },
    { id: "saved", label: "我保存的", icon: <Bookmark className="size-4" /> },
    { id: "uploaded", label: "我上传的", icon: <UploadCloud className="size-4" /> },
];

const KIND_ITEMS: Array<{ id: EditMediaKind; label: string; icon: React.ReactNode }> = [
    { id: "image", label: "图片", icon: <ImageIcon className="size-3.5" /> },
    { id: "video", label: "视频", icon: <Video className="size-3.5" /> },
    { id: "audio", label: "音频", icon: <Music2 className="size-3.5" /> },
];

const EMPTY_TEXT: Record<EditLibrarySide, { title: string; hint: string }> = {
    history: { title: "暂无历史记录", hint: "画布里的图片、视频、音频成片，以及图片/视频生成日志都会出现在这里" },
    saved: { title: "暂无保存素材", hint: "在画布节点悬浮工具栏点「收录到资产库」后，可在这里找到" },
    uploaded: { title: "暂无上传素材", hint: "点击右上角「上传素材」导入本地视频、图片或音频" },
};

function useResolvedEditUrl(item: EditLibraryItem) {
    const [url, setUrl] = useState(() => editMediaPreviewUrl({ kind: item.kind, storageKey: item.storageKey, url: item.url }));
    useEffect(() => {
        let cancelled = false;
        const sync = editMediaPreviewUrl({ kind: item.kind, storageKey: item.storageKey, url: item.url });
        if (sync) setUrl(sync);
        void resolveEditMediaUrl(item).then((resolved) => {
            if (!cancelled && resolved) setUrl(resolved);
        });
        return () => {
            cancelled = true;
        };
    }, [item.kind, item.storageKey, item.url]);
    return url;
}

function kindBadge(kind: EditMediaKind) {
    if (kind === "video") return { label: "视频", color: "#fb923c", bg: "rgba(251, 146, 60, 0.16)" };
    if (kind === "image") return { label: "图片", color: "#34d399", bg: "rgba(52, 211, 153, 0.14)" };
    return { label: "音频", color: "#c084fc", bg: "rgba(192, 132, 252, 0.16)" };
}

function itemMeta(item: EditLibraryItem) {
    const parts: string[] = [kindBadge(item.kind).label];
    if (item.kind === "image" && item.width && item.height) parts.push(`${item.width}×${item.height}`);
    if (item.kind !== "image" && item.duration) parts.push(formatEditTime(item.duration, true));
    else if (item.duration) parts.push(formatEditTime(item.duration, true));
    if (item.projectName && item.origin !== "log") parts.push(item.projectName);
    return parts.join(" · ");
}

function LibraryCard({ item, selected, onToggle, onDoubleClick }: { item: EditLibraryItem; selected: boolean; onToggle: () => void; onDoubleClick: () => void }) {
    const url = useResolvedEditUrl(item);
    const badge = kindBadge(item.kind);
    return (
        <button
            type="button"
            data-testid="edit-lib-item"
            data-key={item.key}
            data-kind={item.kind}
            data-selected={selected ? "true" : "false"}
            onClick={onToggle}
            onDoubleClick={onDoubleClick}
            className="group relative flex w-full flex-col overflow-hidden rounded-xl border text-left transition"
            style={{
                borderColor: selected ? "#f97316" : "#2a2a2e",
                background: selected ? "rgba(249, 115, 22, 0.08)" : "#1a1a1d",
            }}
        >
            <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden" style={{ background: "#0d0d0f" }}>
                {item.kind === "image" && url ? <img src={url} alt={item.name} className="size-full object-cover" draggable={false} /> : null}
                {item.kind === "video" && url ? <video src={`${url}#t=0.1`} muted playsInline preload="metadata" className="pointer-events-none size-full object-cover" /> : null}
                {item.kind === "video" && !url ? <Video className="size-8 opacity-30" /> : null}
                {item.kind === "audio" ? (
                    <div className="flex flex-col items-center gap-2" style={{ color: badge.color }}>
                        <div className="flex h-9 items-end gap-1">
                            {[7, 14, 26, 18, 32, 22, 12, 24, 16, 9].map((h, index) => (
                                <span key={index} className="w-1 rounded-full" style={{ height: h, background: "currentColor", opacity: 0.55 }} />
                            ))}
                        </div>
                        <Music2 className="size-4 opacity-70" />
                    </div>
                ) : null}
                {item.kind === "video" ? (
                    <span className="pointer-events-none absolute bottom-1.5 right-1.5 grid size-7 place-items-center rounded-full bg-black/60 text-white backdrop-blur-sm">
                        <Play className="size-3.5 fill-current" />
                    </span>
                ) : null}
                <span className="absolute left-1.5 top-1.5 rounded-md px-1.5 py-0.5 text-[10px] font-medium" style={{ color: badge.color, background: badge.bg, backdropFilter: "blur(4px)" }}>
                    {badge.label}
                </span>
                <span
                    className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full border transition"
                    style={{
                        borderColor: selected ? "#f97316" : "rgba(255,255,255,0.35)",
                        background: selected ? "#f97316" : "rgba(0,0,0,0.35)",
                        color: "#fff",
                        opacity: selected ? 1 : undefined,
                    }}
                >
                    {selected ? <Check className="size-3.5" /> : null}
                </span>
            </div>
            <div className="min-w-0 px-2.5 py-2">
                <div className="truncate text-xs font-medium text-zinc-100">{item.name}</div>
                <div className="mt-0.5 truncate text-[10px] text-zinc-500">{itemMeta(item)}</div>
            </div>
            <span className="pointer-events-none absolute inset-x-0 bottom-0 flex translate-y-2 items-center justify-center bg-gradient-to-t from-black/80 to-transparent pb-2 pt-5 text-[11px] font-medium text-white opacity-0 transition group-hover:translate-y-0 group-hover:opacity-100">
                点击选择 · 双击直接添加
            </span>
        </button>
    );
}

export function EditAssetLibrary({ ctx, onAdd, onClose }: Props) {
    const params = useParams<{ id: string }>();
    const currentProjectId = params.id || "";
    const projectTitle = useCanvasStore((state) => state.projects.find((project) => project.id === currentProjectId)?.title || "");
    const [side, setSide] = useState<EditLibrarySide>("history");
    const [scope, setScope] = useState<EditLibraryScope>("current");
    const [kind, setKind] = useState<EditMediaKind | "all">("all");
    const [snapshot, setSnapshot] = useState<EditLibrarySnapshot | null>(null);
    const [loading, setLoading] = useState(true);
    const [uploading, setUploading] = useState(false);
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const [refreshTick, setRefreshTick] = useState(0);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const libraryRef = useRef<HTMLDivElement | null>(null);
    const ctxRef = useRef(ctx);
    ctxRef.current = ctx;

    useEffect(() => {
        libraryRef.current?.focus({ preventScroll: true });
    }, []);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        const nodes = ctxRef.current.getNodes();
        void loadEditLibrary({ currentProjectId, currentProjectTitle: projectTitle, currentNodes: nodes })
            .then((data) => {
                if (!cancelled) setSnapshot(data);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [currentProjectId, projectTitle, refreshTick]);

    const sourceItems = useMemo(() => {
        if (!snapshot) return [];
        if (side === "history") return scope === "all" ? snapshot.history.all : snapshot.history.current;
        return side === "saved" ? snapshot.saved : snapshot.uploaded;
    }, [scope, side, snapshot]);

    const items = useMemo(() => (kind === "all" ? sourceItems : sourceItems.filter((item) => item.kind === kind)), [kind, sourceItems]);

    const counts = useMemo(() => {
        const result: Record<EditMediaKind | "all", number> = { all: sourceItems.length, image: 0, video: 0, audio: 0 };
        for (const item of sourceItems) result[item.kind] += 1;
        return result;
    }, [sourceItems]);

    const selectedItems = useMemo(() => {
        const map = new Map<string, EditLibraryItem>();
        for (const pool of [snapshot?.history.current || [], snapshot?.history.all || [], snapshot?.saved || [], snapshot?.uploaded || []]) {
            for (const item of pool) if (selected.has(item.key)) map.set(item.key, item);
        }
        return Array.from(map.values());
    }, [selected, snapshot]);

    const toggleItem = useCallback((key: string) => {
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    }, []);

    const handleAdd = useCallback(
        async (list: EditLibraryItem[]) => {
            if (!list.length) return;
            await onAdd(list);
            setSelected(new Set());
            onClose();
        },
        [onAdd, onClose],
    );

    const handleUploadFiles = useCallback(
        async (files: File[]) => {
            if (!files.length)
                return;
            setUploading(true);
            const records = [];
            let failed = 0;
            try {
                for (const file of files) {
                    try {
                        if (file.type.startsWith("image/")) {
                            const image = await uploadImage(file);
                            const record = editUploadRecordFromMedia({ id: "", kind: "image", name: file.name || "图片素材", storageKey: image.storageKey, url: image.url, width: image.width, height: image.height, mimeType: image.mimeType, bytes: image.bytes, source: "uploaded" });
                            if (record) records.push(record);
                        } else if (file.type.startsWith("video/")) {
                            const video = await uploadMediaFile(file, "video");
                            const record = editUploadRecordFromMedia({ id: "", kind: "video", name: file.name || "视频素材", storageKey: video.storageKey, url: video.url, duration: video.durationMs ? video.durationMs / 1000 : undefined, width: video.width, height: video.height, mimeType: video.mimeType || "video/mp4", bytes: video.bytes, source: "uploaded" });
                            if (record) records.push(record);
                        } else if (file.type.startsWith("audio/")) {
                            const audio = await uploadMediaFile(file, "audio");
                            const record = editUploadRecordFromMedia({ id: "", kind: "audio", name: file.name || "音频素材", storageKey: audio.storageKey, url: audio.url, duration: audio.durationMs ? audio.durationMs / 1000 : undefined, mimeType: audio.mimeType || "audio/mpeg", bytes: audio.bytes, source: "uploaded" });
                            if (record) records.push(record);
                        }
                    } catch (error) {
                        failed += 1;
                        console.error("[edit] upload failed", error);
                    }
                }
                if (records.length) {
                    addUploadedEditRecords(records);
                    setSelected(new Set());
                    setSide("uploaded");
                    setKind("all");
                    setRefreshTick((value) => value + 1);
                    message.success(`已上传 ${records.length} 个素材到「我上传的」`);
                }
                if (failed) message.error(`${failed} 个文件上传失败`);
            } finally {
                setUploading(false);
            }
        },
        [],
    );

    const empty = EMPTY_TEXT[side];
    const uploadedCountBefore = readUploadedEditRecords().length;

    return createPortal(
        <div
            ref={libraryRef}
            tabIndex={-1}
            className="fixed inset-0 z-[1700] flex items-center justify-center outline-none"
            style={{ background: "rgba(0,0,0,0.66)", backdropFilter: "blur(4px)" }}
            onMouseDown={(event) => {
                event.stopPropagation();
                if (event.target === event.currentTarget) onClose();
            }}
            data-testid="edit-asset-library"
            data-canvas-no-zoom=""
            onPointerDownCapture={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (target && target.closest("input,textarea,select,button,a,[contenteditable='true']")) return;
                window.setTimeout(() => {
                    const root = libraryRef.current;
                    const active = document.activeElement;
                    if (root && (!active || active === document.body || !root.contains(active))) root.focus({ preventScroll: true });
                }, 0);
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onWheel={(event) => event.stopPropagation()}
        >
            <div
                className="flex overflow-hidden rounded-2xl border shadow-2xl"
                style={{ width: "min(1120px, 94vw)", height: "min(680px, 88vh)", background: "#151517", borderColor: "#2b2b30", color: "#e5e7eb" }}
                onMouseDown={(event) => event.stopPropagation()}
            >
                <aside className="flex w-44 shrink-0 flex-col gap-1 border-r px-2.5 py-4" style={{ borderColor: "#26262b", background: "#121214" }}>
                    <div className="px-2 pb-2 text-sm font-semibold text-zinc-200">资产库</div>
                    {SIDE_ITEMS.map((item) => {
                        const active = side === item.id;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                data-testid={`edit-lib-side-${item.id}`}
                                onClick={() => {
                                    setSide(item.id);
                                    setKind("all");
                                }}
                                className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition"
                                style={{ background: active ? "#27272c" : "transparent", color: active ? "#fff" : "#a1a1aa" }}
                            >
                                {item.icon}
                                <span className="flex-1">{item.label}</span>
                                {item.id === "uploaded" && uploadedCountBefore > 0 ? <span className="text-[10px] opacity-60">{uploadedCountBefore}</span> : null}
                            </button>
                        );
                    })}
                    <div className="mt-auto rounded-xl border px-2.5 py-2.5 text-[11px] leading-5 text-zinc-500" style={{ borderColor: "#26262b" }}>
                        支持视频、图片、音频。也可以直接从画布素材节点连线到「剪辑预览」，打开剪辑器会自动导入。
                    </div>
                </aside>

                <main className="flex min-w-0 flex-1 flex-col">
                    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b px-5" style={{ borderColor: "#26262b" }}>
                        <div className="flex items-center gap-1">
                            {(
                                [
                                    { id: "current" as const, label: "本项目" },
                                    { id: "all" as const, label: "全部项目" },
                                ]
                            ).map((tab) => {
                                const active = scope === tab.id;
                                const disabled = side !== "history";
                                return (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        data-testid={`edit-lib-scope-${tab.id}`}
                                        disabled={disabled}
                                        onClick={() => {
                                            if (!disabled) setScope(tab.id);
                                        }}
                                        className="rounded-lg px-3 py-1.5 text-[13px] font-medium transition"
                                        style={{ color: active && !disabled ? "#fff" : "#8b8b93", background: active && !disabled ? "#27272c" : "transparent", opacity: disabled && !active ? 0.4 : 1, cursor: disabled ? "default" : "pointer" }}
                                    >
                                        {tab.label}
                                    </button>
                                );
                            })}
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                data-testid="edit-lib-upload-trigger"
                                onClick={() => fileInputRef.current?.click()}
                                disabled={uploading}
                                className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs text-zinc-200 transition hover:bg-white/5 disabled:opacity-50"
                                style={{ borderColor: "#333338" }}
                            >
                                {uploading ? <LoaderCircle className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
                                {uploading ? "上传中..." : "上传素材"}
                            </button>
                            <button type="button" data-testid="edit-lib-close" onClick={onClose} className="grid size-8 place-items-center rounded-lg text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="关闭资产库">
                                <X className="size-4" />
                            </button>
                        </div>
                    </header>

                    <div className="flex shrink-0 items-center justify-between gap-3 px-5 pt-3.5">
                        <div className="flex items-center gap-1.5">
                            {[{ id: "all" as const, label: "全部", icon: <Film className="size-3.5" /> }, ...KIND_ITEMS].map((tab) => {
                                const active = kind === tab.id;
                                return (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        data-testid={`edit-lib-type-${tab.id}`}
                                        onClick={() => setKind(tab.id)}
                                        className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition"
                                        style={{ background: active ? "#2b2b31" : "transparent", color: active ? "#fff" : "#9a9aa3" }}
                                    >
                                        {tab.icon}
                                        <span>{tab.label}</span>
                                        <span className="tabular-nums opacity-65">{counts[tab.id]}</span>
                                    </button>
                                );
                            })}
                        </div>
                        <div className="text-[11px] text-zinc-500">{side === "history" ? (scope === "all" ? "本项目 + 其他项目 + 生成日志" : "仅当前画布的素材节点") : side === "saved" ? "资产库中收藏的图片 / 视频" : "从本机上传到剪辑器的素材"}</div>
                    </div>

                    <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 pt-3">
                        {loading ? (
                            <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-zinc-500">
                                <LoaderCircle className="size-5 animate-spin" />
                                正在读取素材库...
                            </div>
                        ) : items.length ? (
                            <div className="grid grid-cols-4 gap-3">
                                {items.map((item) => (
                                    <LibraryCard key={item.key} item={item} selected={selected.has(item.key)} onToggle={() => toggleItem(item.key)} onDoubleClick={() => void handleAdd([item])} />
                                ))}
                            </div>
                        ) : (
                            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                                <div className="grid size-11 place-items-center rounded-xl border border-zinc-800 bg-zinc-900/60 text-zinc-600">
                                    {side === "history" ? <Bookmark className="size-5" /> : side === "saved" ? <Bookmark className="size-5" /> : <UploadCloud className="size-5" />}
                                </div>
                                <div className="text-sm font-medium text-zinc-300">{empty.title}</div>
                                <div className="max-w-xs text-[11px] leading-5 text-zinc-500">{empty.hint}</div>
                                {side === "uploaded" ? (
                                    <button type="button" onClick={() => fileInputRef.current?.click()} className="mt-1 inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white" style={{ background: "#f97316" }}>
                                        <Upload className="size-3.5" /> 上传素材
                                    </button>
                                ) : null}
                            </div>
                        )}
                    </div>

                    <footer className="flex h-14 shrink-0 items-center justify-between border-t px-5" style={{ borderColor: "#26262b", background: "#121214" }}>
                        <div className="text-xs text-zinc-400">
                            已选 <span className="font-medium text-zinc-100 tabular-nums" data-testid="edit-lib-selected-count">{selectedItems.length}</span> 项
                            {selectedItems.length ? <span className="ml-2 text-zinc-600">{selectedItems.map((item) => item.name).slice(0, 2).join("、")}{selectedItems.length > 2 ? " 等" : ""}</span> : null}
                        </div>
                        <button
                            type="button"
                            data-testid="edit-lib-add-selected"
                            disabled={!selectedItems.length}
                            onClick={() => void handleAdd(selectedItems)}
                            className="rounded-lg px-4 py-1.5 text-xs font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-40"
                            style={{ background: "#f97316" }}
                        >
                            添加所选{selectedItems.length ? `（${selectedItems.length}）` : ""}
                        </button>
                    </footer>
                    <input
                        ref={fileInputRef}
                        data-testid="edit-lib-upload-input"
                        type="file"
                        multiple
                        accept="video/*,image/*,audio/*"
                        className="hidden"
                        onChange={(event) => {
                            const files = Array.from(event.target.files || []);
                            event.target.value = "";
                            void handleUploadFiles(files);
                        }}
                    />
                </main>
            </div>
        </div>,
        document.body,
    );
}
