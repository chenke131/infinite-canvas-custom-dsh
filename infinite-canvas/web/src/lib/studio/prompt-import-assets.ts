// 导入已跑通提示词时，把本机现成资产图/音色按【挂图】【挂音】文件名传进工作台本地存储。
// 本机网关只在回环地址提供目录读取；浏览器拿不到任意本地路径，所以走 8190 的 /api/local-assets。

import { uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";

export const DEFAULT_PROMPT_ASSET_DIR = "C:\\Users\\Administrator\\Desktop\\太极\\_参考图";
export const LOCAL_GATEWAY_ROOT = "http://127.0.0.1:8190";

export type PromptAssetBundle = {
    /** 文件名 → image_files storageKey */
    images: Record<string, string>;
    /** 文件名 → media_files storageKey */
    audios: Record<string, string>;
    /** 目录里找不到的文件名 */
    missing: string[];
    dir: string;
};

type LocalAssetEntry = { name: string; size: number; mime: string };

async function listLocalAssets(dir: string): Promise<LocalAssetEntry[]> {
    const url = new URL(`${LOCAL_GATEWAY_ROOT}/api/local-assets/list`);
    url.searchParams.set("dir", dir);
    const response = await fetch(url.toString());
    if (!response.ok) {
        let detail = "";
        try { detail = (await response.json())?.error?.message || ""; } catch { /* 忽略非 JSON 错误体 */ }
        throw new Error(detail || `读取资产目录失败（HTTP ${response.status}）`);
    }
    const data = (await response.json()) as { ok?: boolean; files?: LocalAssetEntry[] };
    return Array.isArray(data.files) ? data.files : [];
}

async function fetchLocalAsset(dir: string, name: string, mime?: string): Promise<File> {
    const url = new URL(`${LOCAL_GATEWAY_ROOT}/api/local-assets/file`);
    url.searchParams.set("dir", dir);
    url.searchParams.set("name", name);
    const response = await fetch(url.toString());
    if (!response.ok) throw new Error(`读取 ${name} 失败（HTTP ${response.status}）`);
    const blob = await response.blob();
    return new File([blob], name, { type: blob.type || mime || "application/octet-stream" });
}

function parentDir(dir: string): string {
    const clean = dir.replace(/[\\/]+$/, "");
    const parts = clean.split(/[\\/]/);
    parts.pop();
    return parts.join("\\") || clean;
}

function findFile(entries: LocalAssetEntry[], name: string): LocalAssetEntry | undefined {
    const target = name.toLowerCase();
    return entries.find((entry) => entry.name.toLowerCase() === target);
}

/**
 * 从本机目录读图并上传；音色先找资产目录，找不到再去上级目录（太极 根目录的 wav）。
 */
export async function loadPromptAssets(
    pictures: string[],
    audios: string[],
    dir: string,
    onProgress?: (detail: string) => void,
): Promise<PromptAssetBundle> {
    const cleanDir = dir.trim().replace(/[\\/]+$/, "");
    const needAudio = audios.length > 0;
    onProgress?.("读取本机资产目录…");
    const [imageEntries, audioEntries] = await Promise.all([
        listLocalAssets(cleanDir),
        needAudio ? listLocalAssets(parentDir(cleanDir)).catch(() => [] as LocalAssetEntry[]) : Promise.resolve([] as LocalAssetEntry[]),
    ]);
    const bundle: PromptAssetBundle = { images: {}, audios: {}, missing: [], dir: cleanDir };
    const total = pictures.length + audios.length;
    let done = 0;

    for (const name of pictures) {
        const entry = findFile(imageEntries, name);
        if (!entry) {
            bundle.missing.push(name);
            done += 1;
            continue;
        }
        onProgress?.(`上传资产图 ${++done}/${total}：${name}`);
        const file = await fetchLocalAsset(cleanDir, entry.name, entry.mime);
        const uploaded = await uploadImage(file);
        if (!uploaded.storageKey) throw new Error(`${name} 没存下来`);
        bundle.images[name] = uploaded.storageKey;
    }

    for (const name of audios) {
        const inDir = findFile(imageEntries, name);
        const inParent = findFile(audioEntries, name);
        const entry = inDir || inParent;
        if (!entry) {
            bundle.missing.push(name);
            done += 1;
            continue;
        }
        onProgress?.(`上传音色 ${++done}/${total}：${name}`);
        const file = await fetchLocalAsset(inDir ? cleanDir : parentDir(cleanDir), entry.name, entry.mime);
        const uploaded = await uploadMediaFile(file, "audio");
        bundle.audios[name] = uploaded.storageKey;
    }
    return bundle;
}

/** 网关不可用时，用户手动选「太极」文件夹（webkitdirectory）同样能自动按文件名挂图 */
export async function loadPromptAssetsFromFiles(
    files: File[],
    pictures: string[],
    audios: string[],
    onProgress?: (detail: string) => void,
): Promise<PromptAssetBundle> {
    const byName = new Map(files.map((file) => [file.name.toLowerCase(), file]));
    const bundle: PromptAssetBundle = { images: {}, audios: {}, missing: [], dir: "本地文件夹" };
    const total = pictures.length + audios.length;
    let done = 0;
    for (const name of pictures) {
        const file = byName.get(name.toLowerCase());
        if (!file) { bundle.missing.push(name); done += 1; continue; }
        onProgress?.(`上传资产图 ${++done}/${total}：${name}`);
        const uploaded = await uploadImage(file);
        if (!uploaded.storageKey) throw new Error(`${name} 没存下来`);
        bundle.images[name] = uploaded.storageKey;
    }
    for (const name of audios) {
        const file = byName.get(name.toLowerCase());
        if (!file) { bundle.missing.push(name); done += 1; continue; }
        onProgress?.(`上传音色 ${++done}/${total}：${name}`);
        bundle.audios[name] = (await uploadMediaFile(file, "audio")).storageKey;
    }
    return bundle;
}
