import localforage from "localforage";
import { nanoid } from "nanoid";

import { withLocalProxy } from "@/stores/use-config-store";

export type UploadedFile = { url: string; storageKey: string; bytes: number; mimeType: string; width?: number; height?: number; durationMs?: number };

const store = localforage.createInstance({ name: "infinite-canvas", storeName: "media_files" });
const objectUrls = new Map<string, string>();

export async function uploadMediaFile(input: string | Blob, prefix = "file"): Promise<UploadedFile> {
    const blob = typeof input === "string" ? await (await fetch(withLocalProxy(input))).blob() : input;
    const storageKey = `${prefix}:${nanoid()}`;
    await store.setItem(storageKey, blob);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    const meta = blob.type.startsWith("video/") ? await readVideoMeta(url) : blob.type.startsWith("audio/") ? await readAudioMeta(url) : {};
    return { url, storageKey, bytes: blob.size, mimeType: blob.type || "application/octet-stream", ...meta };
}

export async function resolveMediaUrl(storageKey?: string, fallback = "") {
    if (!storageKey) return fallback;
    const cached = objectUrls.get(storageKey);
    if (cached) return cached;
    const blob = await store.getItem<Blob>(storageKey);
    if (!blob) return fallback;
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function getMediaBlob(storageKey: string) {
    return store.getItem<Blob>(storageKey);
}

export async function setMediaBlob(storageKey: string, blob: Blob) {
    await store.setItem(storageKey, blob);
    const url = URL.createObjectURL(blob);
    objectUrls.set(storageKey, url);
    return url;
}

export async function deleteStoredMedia(keys: Iterable<string>) {
    await Promise.all(
        Array.from(new Set(keys)).map(async (key) => {
            const url = objectUrls.get(key);
            if (url) URL.revokeObjectURL(url);
            objectUrls.delete(key);
            await store.removeItem(key);
        }),
    );
}

type CleanupUsedData = unknown | (() => unknown);

function currentCleanupData(usedData: CleanupUsedData) {
    return typeof usedData === "function" ? (usedData as () => unknown)() : usedData;
}

/**
 * 存档里可能携带媒体键的字段名。
 * 注意：分镜段的成片键存在 `videoUrl`（不是 storageKey），早先漏了这个字段，
 * 一触发媒体清理（删画布节点/清画布/删资产/删项目）就把工作台已出的成片当无主文件清掉了。
 * 所以除了字段白名单，还对「长得像 storageKey 的字符串」兜底，避免以后再加新字段又忘登记。
 */
const MEDIA_KEY_FIELDS = ["storageKey", "voiceKey", "audioKey", "mediaKey", "videoUrl", "videoKey", "audioUrl"] as const;

/**
 * storageKey 形如 `shot-S01:V1StGXR8_Z5jdHi6B-myT`（前缀:nanoid）。
 * 前缀允许大写/数字（段号 S01 就是大写 S），否则成片键会被判成普通文本漏掉。
 * 值段不含 `/` `:` `;` `,`，所以 http://、blob:、data: 这类 URL 仍被排除。
 */
export function looksLikeStorageKey(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]*:[A-Za-z0-9_-]{6,}$/.test(value);
}

export function collectMediaStorageKeys(value: unknown, keys = new Set<string>()): Set<string> {
    if (typeof value === "string") {
        if (looksLikeStorageKey(value)) keys.add(value);
        return keys;
    }
    if (!value || typeof value !== "object") return keys;
    const record = value as Record<string, unknown>;
    for (const field of MEDIA_KEY_FIELDS) {
        const raw = record[field];
        if (typeof raw === "string" && raw.includes(":")) keys.add(raw);
    }
    Object.values(record).forEach((item) => (Array.isArray(item) ? item.forEach((child) => collectMediaStorageKeys(child, keys)) : collectMediaStorageKeys(item, keys)));
    return keys;
}

// 视频生成日志也存着 media_files 键（video.storageKey / 参考音频等），
// 不把它们算进「在用」，删一次资产或节点就会顺手把视频历史里的成片清空。
const videoLogStore = localforage.createInstance({ name: "infinite-canvas", storeName: "video_generation_logs" });
const imageLogStore = localforage.createInstance({ name: "infinite-canvas", storeName: "image_generation_logs" });

async function collectUsedMediaKeys(usedData: CleanupUsedData) {
    const usedKeys = collectMediaStorageKeys(currentCleanupData(usedData));
    await Promise.all([
        videoLogStore.iterate((value) => {
            collectMediaStorageKeys(value, usedKeys);
        }),
        imageLogStore.iterate((value) => {
            collectMediaStorageKeys(value, usedKeys);
        }),
    ]);
    return usedKeys;
}

export async function cleanupUnusedMedia(usedData: CleanupUsedData) {
    const usedKeys = await collectUsedMediaKeys(usedData);
    const unused: string[] = [];
    await store.iterate((_value, key) => {
        if (!usedKeys.has(key)) unused.push(key);
    });
    // Recheck live references immediately before deletion so late additions survive GC.
    const latestUsedKeys = await collectUsedMediaKeys(usedData);
    await deleteStoredMedia(unused.filter((key) => !latestUsedKeys.has(key)));
}

function readVideoMeta(url: string) {
    return new Promise<{ width: number; height: number; durationMs?: number }>((resolve) => {
        const video = document.createElement("video");
        const done = () => resolve({ width: video.videoWidth || 1280, height: video.videoHeight || 720, durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : undefined });
        video.onloadedmetadata = done;
        video.onerror = done;
        video.src = url;
    });
}

function readAudioMeta(url: string) {
    return new Promise<{ durationMs?: number }>((resolve) => {
        const audio = document.createElement("audio");
        const done = () => resolve({ durationMs: Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : undefined });
        audio.onloadedmetadata = done;
        audio.onerror = done;
        audio.src = url;
    });
}
