import localforage from "localforage";

import { previewUrlFor, resolveImageUrl } from "@/services/image-storage";
import { getMediaBlob, resolveMediaUrl } from "@/services/file-storage";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useAssetStore } from "@/stores/use-asset-store";
import { getImageBlob } from "@/services/image-storage";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import type { EditMedia, EditMediaKind } from "@/lib/canvas/edit-timeline";

export type EditLibrarySide = "history" | "saved" | "uploaded";
export type EditLibraryScope = "current" | "all";

export type EditLibraryItem = {
    key: string;
    kind: EditMediaKind;
    name: string;
    storageKey?: string;
    url?: string;
    nodeId?: string;
    projectId?: string;
    projectName?: string;
    duration?: number;
    width?: number;
    height?: number;
    mimeType?: string;
    bytes?: number;
    createdAt?: number;
    sourceKind: "generated" | "saved" | "uploaded";
    origin: "node" | "log" | "asset" | "upload";
};

export type EditLibrarySnapshot = {
    history: { current: EditLibraryItem[]; all: EditLibraryItem[] };
    saved: EditLibraryItem[];
    uploaded: EditLibraryItem[];
};

export type UploadedEditRecord = {
    id: string;
    kind: EditMediaKind;
    name: string;
    storageKey: string;
    duration?: number;
    width?: number;
    height?: number;
    mimeType?: string;
    bytes?: number;
    createdAt: number;
};

const UPLOAD_STORAGE_KEY = "infinite-canvas:edit_uploads_v1";
const imageLogStore = localforage.createInstance({ name: "infinite-canvas", storeName: "image_generation_logs" });
const videoLogStore = localforage.createInstance({ name: "infinite-canvas", storeName: "video_generation_logs" });

export function readUploadedEditRecords(): UploadedEditRecord[] {
    try {
        const raw = window.localStorage.getItem(UPLOAD_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((item) => item && typeof item.id === "string" && typeof item.storageKey === "string" && (item.kind === "video" || item.kind === "image" || item.kind === "audio"));
    } catch {
        return [];
    }
}

export function addUploadedEditRecords(records: UploadedEditRecord[]) {
    if (!records.length) return;
    try {
        const existing = readUploadedEditRecords();
        const seen = new Set(records.map((item) => item.id));
        const next = [...records, ...existing.filter((item) => !seen.has(item.id))].slice(0, 300);
        window.localStorage.setItem(UPLOAD_STORAGE_KEY, JSON.stringify(next));
    } catch {
        // localStorage 不可用时，本次会话仍可直接使用上传得到的素材。
    }
}

function kindLabel(kind: EditMediaKind) {
    return kind === "video" ? "视频" : kind === "image" ? "图片" : "音频";
}

function normalizeName(value: string | undefined, fallback: string) {
    const name = String(value || "").trim();
    return name || fallback;
}

/** 把画布图片/视频/音频节点转成剪辑媒体（未连接的普通节点也可作为素材库来源）。 */
export function editMediaFromNode(node: CanvasNodeData, projectId?: string, projectName?: string): EditMedia | null {
    const md = node.metadata || {};
    if (node.type === CanvasNodeType.Video) {
        if (!md.content) return null;
        const duration = md.durationMs && md.durationMs > 0 ? md.durationMs / 1000 : undefined;
        return {
            id: "",
            kind: "video",
            name: normalizeName(md.prompt?.trim().slice(0, 28) || node.title, "视频素材"),
            storageKey: md.storageKey,
            url: md.content,
            nodeId: node.id,
            projectId,
            projectName,
            width: md.naturalWidth || node.width,
            height: md.naturalHeight || node.height,
            duration,
            mimeType: md.mimeType || "video/mp4",
            bytes: md.bytes,
            source: "generated",
            createdAt: Number(md.generationStartedAt) || undefined,
        };
    }
    if (node.type === CanvasNodeType.Image) {
        const primary = md.images?.find((item) => item.id === md.primaryImageId) || md.images?.[0];
        const content = primary?.content || md.content || "";
        const storageKey = primary?.storageKey || md.storageKey;
        if (!content && !storageKey) return null;
        const width = primary?.naturalWidth || md.naturalWidth || node.width;
        const height = primary?.naturalHeight || md.naturalHeight || node.height;
        return {
            id: "",
            kind: "image",
            name: normalizeName(md.prompt?.trim().slice(0, 28) || node.title, "图片素材"),
            storageKey,
            url: content,
            nodeId: node.id,
            projectId,
            projectName,
            width,
            height,
            mimeType: primary?.mimeType || md.mimeType || "image/png",
            bytes: primary?.bytes || md.bytes,
            source: "generated",
            createdAt: Number(md.generationStartedAt) || undefined,
        };
    }
    if (node.type === CanvasNodeType.Audio) {
        if (!md.content) return null;
        const duration = md.durationMs && md.durationMs > 0 ? md.durationMs / 1000 : undefined;
        return {
            id: "",
            kind: "audio",
            name: normalizeName(md.prompt?.trim().slice(0, 28) || node.title, "音频素材"),
            storageKey: md.storageKey,
            url: md.content,
            nodeId: node.id,
            projectId,
            projectName,
            duration,
            width: 0,
            height: 0,
            mimeType: md.mimeType || "audio/mpeg",
            bytes: md.bytes,
            source: "generated",
            createdAt: Number(md.generationStartedAt) || undefined,
        };
    }
    return null;
}

function itemFromMedia(media: EditMedia, params: { key: string; sourceKind: EditLibraryItem["sourceKind"]; origin: EditLibraryItem["origin"]; projectName?: string }): EditLibraryItem {
    return {
        key: params.key,
        kind: media.kind,
        name: media.name || kindLabel(media.kind),
        storageKey: media.storageKey,
        url: media.url,
        nodeId: media.nodeId,
        projectId: media.projectId,
        projectName: params.projectName || media.projectName,
        duration: media.duration,
        width: media.width,
        height: media.height,
        mimeType: media.mimeType,
        bytes: media.bytes,
        createdAt: media.createdAt,
        sourceKind: params.sourceKind,
        origin: params.origin,
    };
}

function dedupeItems(items: EditLibraryItem[]) {
    const seen = new Set<string>();
    const result: EditLibraryItem[] = [];
    for (const item of items) {
        const dedupeKey = item.storageKey ? `${item.kind}:${item.storageKey}` : item.key;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        result.push(item);
    }
    return result;
}

/** 收集本项目/全部项目的画布成片、图片、音频，以及图片/视频生成日志（用于「生成历史」）。 */
export async function loadEditLibrary(params: { currentProjectId?: string; currentProjectTitle?: string; currentNodes: CanvasNodeData[] }): Promise<EditLibrarySnapshot> {
    const { currentProjectId, currentProjectTitle, currentNodes } = params;
    const storeProjects = useCanvasStore.getState().projects;
    const projects: Array<{ id?: string; title: string; nodes: CanvasNodeData[]; updatedAt?: string }> = [
        { id: currentProjectId, title: currentProjectTitle || "本项目", nodes: currentNodes },
        ...storeProjects.filter((project) => project.id !== currentProjectId).map((project) => ({ id: project.id, title: project.title, nodes: project.nodes, updatedAt: project.updatedAt })),
    ];

    const currentItems: EditLibraryItem[] = [];
    const allItems: EditLibraryItem[] = [];
    for (const project of projects) {
        for (const node of project.nodes) {
            const media = editMediaFromNode(node, project.id);
            if (!media) continue;
            const item = itemFromMedia(media, {
                key: `node:${project.id || "current"}:${node.id}`,
                sourceKind: "generated",
                origin: "node",
                projectName: project.title,
            });
            allItems.push(item);
            if (project.id === currentProjectId) currentItems.push(item);
        }
    }

    // 生成日志里可能有已经不在画布上的历史作品，补进「全部项目」。
    const logItems: EditLibraryItem[] = [];
    try {
        await imageLogStore.iterate((value: unknown) => {
            const log = value as { id?: string; title?: string; createdAt?: number; prompt?: string; images?: Array<Record<string, unknown>> };
            if (!log || !Array.isArray(log.images)) return;
            log.images.forEach((image, index) => {
                const storageKey = typeof image?.storageKey === "string" ? image.storageKey : undefined;
                const dataUrl = typeof image?.dataUrl === "string" ? image.dataUrl : undefined;
                if (!storageKey && !dataUrl) return;
                const media: EditMedia = {
                    id: "",
                    kind: "image",
                    name: normalizeName(image?.prompt as string || log.prompt?.slice(0, 28) || log.title || `生成图片 ${index + 1}`, "生成图片"),
                    storageKey,
                    url: dataUrl,
                    width: Number(image?.width) || undefined,
                    height: Number(image?.height) || undefined,
                    mimeType: (image?.mimeType as string) || "image/png",
                    bytes: Number(image?.bytes) || undefined,
                    createdAt: Number(log.createdAt) || undefined,
                };
                logItems.push(itemFromMedia(media, { key: `ilog:${log.id || "log"}:${index}:${storageKey || ""}`, sourceKind: "generated", origin: "log" }));
            });
        });
        await videoLogStore.iterate((value: unknown) => {
            const log = value as { id?: string; title?: string; createdAt?: number; prompt?: string; status?: string; video?: Record<string, unknown>; error?: string };
            if (!log || log.status !== "success" || !log.video) return;
            const video = log.video as Record<string, unknown>;
            const storageKey = typeof video.storageKey === "string" ? video.storageKey : undefined;
            const url = typeof video.url === "string" ? video.url : undefined;
            if (!storageKey && !url) return;
            const durationMs = Number(video.durationMs) || 0;
            const media: EditMedia = {
                id: "",
                kind: "video",
                name: normalizeName(log.prompt?.slice(0, 28) || log.title, "生成视频"),
                storageKey,
                url,
                width: Number(video.width) || undefined,
                height: Number(video.height) || undefined,
                duration: durationMs > 0 ? durationMs / 1000 : undefined,
                mimeType: (video.mimeType as string) || "video/mp4",
                bytes: Number(video.bytes) || undefined,
                createdAt: Number(log.createdAt) || undefined,
            };
            logItems.push(itemFromMedia(media, { key: `vlog:${log.id || "log"}:${storageKey || ""}`, sourceKind: "generated", origin: "log" }));
        });
    } catch {
        // 日志读取失败不影响画布节点来源。
    }
    logItems.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const allWithLogs = dedupeItems([...allItems, ...logItems]);
    const all = [
        ...allWithLogs.filter((item) => item.projectId === currentProjectId),
        ...allWithLogs.filter((item) => item.projectId !== currentProjectId),
    ];
    const current = dedupeItems(currentItems);

    const saved: EditLibraryItem[] = [];
    for (const asset of useAssetStore.getState().assets) {
        if (asset.kind === "image") {
            const media: EditMedia = {
                id: "",
                kind: "image",
                name: normalizeName(asset.title, "图片素材"),
                storageKey: asset.data.storageKey,
                url: asset.data.dataUrl,
                width: asset.data.width,
                height: asset.data.height,
                mimeType: asset.data.mimeType || "image/png",
                bytes: asset.data.bytes,
                source: "saved",
                createdAt: Date.parse(asset.createdAt) || undefined,
            };
            saved.push(itemFromMedia(media, { key: `saved:${asset.id}`, sourceKind: "saved", origin: "asset" }));
        } else if (asset.kind === "video") {
            const media: EditMedia = {
                id: "",
                kind: "video",
                name: normalizeName(asset.title, "视频素材"),
                storageKey: asset.data.storageKey,
                url: asset.data.url,
                width: asset.data.width,
                height: asset.data.height,
                mimeType: asset.data.mimeType || "video/mp4",
                bytes: asset.data.bytes,
                source: "saved",
                createdAt: Date.parse(asset.createdAt) || undefined,
            };
            saved.push(itemFromMedia(media, { key: `saved:${asset.id}`, sourceKind: "saved", origin: "asset" }));
        }
    }

    const uploaded: EditLibraryItem[] = readUploadedEditRecords().map((record) =>
        itemFromMedia(
            {
                id: "",
                kind: record.kind,
                name: record.name,
                storageKey: record.storageKey,
                duration: record.duration,
                width: record.width,
                height: record.height,
                mimeType: record.mimeType,
                bytes: record.bytes,
                source: "uploaded",
                createdAt: record.createdAt,
            },
            { key: `uploaded:${record.id}`, sourceKind: "uploaded", origin: "upload" },
        ),
    );

    return { history: { current, all }, saved: dedupeItems(saved), uploaded: dedupeItems(uploaded) };
}

export function editMediaFromLibraryItem(item: EditLibraryItem): EditMedia {
    return {
        id: "",
        kind: item.kind,
        name: item.name,
        storageKey: item.storageKey,
        url: item.url,
        nodeId: item.nodeId,
        projectId: item.projectId,
        projectName: item.projectName,
        duration: item.duration,
        width: item.width,
        height: item.height,
        mimeType: item.mimeType,
        bytes: item.bytes,
        source: item.sourceKind === "saved" ? "saved" : item.sourceKind === "uploaded" ? "uploaded" : "generated",
        createdAt: item.createdAt,
    };
}

export function editUploadRecordFromMedia(media: EditMedia): UploadedEditRecord | null {
    if (!media.storageKey) return null;
    return {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        kind: media.kind,
        name: media.name,
        storageKey: media.storageKey,
        duration: media.duration,
        width: media.width,
        height: media.height,
        mimeType: media.mimeType,
        bytes: media.bytes,
        createdAt: Date.now(),
    };
}

/** 解析媒体可播放地址：优先 IndexedDB（storageKey），避免 blob URL 过期。 */
export async function resolveEditMediaUrl(media: Pick<EditMedia, "storageKey" | "url" | "kind">): Promise<string> {
    if (media.storageKey) {
        try {
            const resolved = media.kind === "image" ? await resolveImageUrl(media.storageKey, "") : await resolveMediaUrl(media.storageKey, "");
            if (resolved) return resolved;
        } catch {
            // 回退到已保存地址
        }
    }
    return media.url || "";
}

export function editMediaPreviewUrl(media: Pick<EditMedia, "storageKey" | "url" | "kind">): string {
    if (media.kind === "image") {
        const preview = previewUrlFor(media.storageKey);
        if (preview) return preview;
    }
    return media.url || "";
}

/** 读取导出所需的原始 Blob；先 storageKey，再按 URL fetch。 */
export async function getEditMediaBlob(media: Pick<EditMedia, "storageKey" | "url" | "kind" | "mimeType">): Promise<Blob> {
    if (media.storageKey) {
        const stored = media.kind === "image" ? await getImageBlob(media.storageKey) : await getMediaBlob(media.storageKey);
        if (stored) return stored;
    }
    const url = await resolveEditMediaUrl(media);
    if (!url) throw new Error(`找不到素材文件：${media.storageKey || media.url || "未知来源"}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`读取素材失败（HTTP ${response.status}）`);
    return response.blob();
}

export function editMediaFileExtension(media: Pick<EditMedia, "mimeType" | "kind" | "name">, blobType?: string) {
    const mime = String(media.mimeType || blobType || "").toLowerCase();
    if (mime.includes("webm")) return "webm";
    if (mime.includes("quicktime")) return "mov";
    if (mime.includes("mp4")) return media.kind === "audio" ? "m4a" : "mp4";
    if (mime.includes("png")) return "png";
    if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
    if (mime.includes("webp")) return "webp";
    if (mime.includes("gif")) return "gif";
    if (mime.includes("wav")) return "wav";
    if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
    if (mime.includes("ogg")) return "ogg";
    if (mime.includes("flac")) return "flac";
    if (mime.includes("aac")) return "aac";
    const nameExt = /\.([A-Za-z0-9]{2,5})$/.exec(media.name || "")?.[1]?.toLowerCase();
    if (nameExt && ["mp4", "webm", "mov", "png", "jpg", "jpeg", "webp", "mp3", "wav", "m4a", "ogg", "aac"].includes(nameExt)) return nameExt;
    return media.kind === "image" ? "png" : media.kind === "audio" ? "mp3" : "mp4";
}

/** 浏览器端读取素材时长 / 尺寸（补全素材库里缺失的信息）。 */
export function probeEditMedia(url: string, kind: EditMediaKind): Promise<{ duration?: number; width?: number; height?: number }> {
    if (!url) return Promise.resolve({});
    return new Promise((resolve) => {
        let settled = false;
        const done = (info: { duration?: number; width?: number; height?: number }) => {
            if (settled) return;
            settled = true;
            resolve(info);
        };
        if (kind === "image") {
            const image = new Image();
            image.onload = () => done({ width: image.naturalWidth || undefined, height: image.naturalHeight || undefined });
            image.onerror = () => done({});
            image.src = url;
            return;
        }
        const element = document.createElement(kind === "video" ? "video" : "audio");
        element.preload = "metadata";
        element.onloadedmetadata = () => {
            const duration = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : undefined;
            if (kind === "video") {
                const video = element as HTMLVideoElement;
                done({ duration, width: video.videoWidth || undefined, height: video.videoHeight || undefined });
            } else {
                done({ duration });
            }
            element.removeAttribute("src");
        };
        element.onerror = () => done({});
        element.src = url;
        window.setTimeout(() => done({}), 8000);
    });
}
