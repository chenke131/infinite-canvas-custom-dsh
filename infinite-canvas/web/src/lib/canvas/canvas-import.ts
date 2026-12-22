import { nanoid } from "nanoid";

import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { CanvasExportAsset, CanvasExportFile } from "@/types/canvas-export";
import { collectProjectStorageKeys } from "@/lib/canvas/project-references";

type CanvasImportDependencies = {
    importProject: (project: Partial<CanvasProject>) => string;
    deleteProjects: (ids: string[]) => void;
    setImageBlob: (storageKey: string, blob: Blob) => Promise<unknown>;
    setMediaBlob: (storageKey: string, blob: Blob) => Promise<unknown>;
    deleteStoredImages: (keys: Iterable<string>) => Promise<unknown>;
    deleteStoredMedia: (keys: Iterable<string>) => Promise<unknown>;
};

type PreparedImport = {
    project: CanvasProject;
    files: Array<CanvasExportAsset & { blob: Blob }>;
    /** 项目引用了、但包里没有对应文件（导出时已缺失）——允许导入，汇总提示 */
    missingRefs: string[];
};

export type CanvasImportResult = {
    importedIds: string[];
    /** 导出时就已经缺失、无法随包带走的引用（换环境后这些成片/图片会显示为空） */
    missingAtExport: string[];
};

export async function importCanvasProjects(zip: Map<string, Blob>, dependencies: CanvasImportDependencies): Promise<CanvasImportResult> {
    const projectFile = zip.get("projects.json");
    if (!projectFile) throw new Error("Missing projects.json");
    const data = parseCanvasExport(await projectFile.text());

    // Validate the complete archive before writing any blobs or projects.
    const prepared = data.projects.map((item) => prepareProject(item.project, item.files, zip));
    const importedIds: string[] = [];
    const imageKeys: string[] = [];
    const mediaKeys: string[] = [];
    try {
        for (const item of prepared) {
            for (const file of item.files) {
                const keys = file.storageKey.startsWith("image:") ? imageKeys : mediaKeys;
                keys.push(file.storageKey);
                await (file.storageKey.startsWith("image:") ? dependencies.setImageBlob : dependencies.setMediaBlob)(file.storageKey, file.blob);
            }
        }
        for (const item of prepared) importedIds.push(dependencies.importProject(item.project));
        const missingAtExport = [...new Set([...prepared.flatMap((item) => item.missingRefs), ...(data.referenceChecks || []).flatMap((record) => record?.missing || [])])];
        return { importedIds, missingAtExport };
    } catch (error) {
        if (importedIds.length) {
            try {
                dependencies.deleteProjects(importedIds);
            } catch {
                // Preserve the original import error and still roll back newly written blobs.
            }
        }
        await Promise.all([dependencies.deleteStoredImages(imageKeys).catch(() => undefined), dependencies.deleteStoredMedia(mediaKeys).catch(() => undefined)]);
        throw error;
    }
}

function parseCanvasExport(text: string): CanvasExportFile {
    const data = JSON.parse(text) as Partial<CanvasExportFile> | null;
    if (!data || data.app !== "infinite-canvas" || !Array.isArray(data.projects)) throw new Error("Invalid canvas export");
    for (const item of data.projects) {
        if (!item || typeof item !== "object" || !item.project || typeof item.project !== "object" || !Array.isArray(item.files)) throw new Error("Invalid canvas project");
    }
    return data as CanvasExportFile;
}

function prepareProject(project: CanvasProject, files: CanvasExportAsset[], zip: Map<string, Blob>): PreparedImport {
    const referencedKeys = collectProjectStorageKeys(project);
    const keys = new Map<string, string>();
    const preparedFiles = files.map((file) => {
        if (!file || typeof file.storageKey !== "string" || !file.storageKey.includes(":") || typeof file.path !== "string") throw new Error("Invalid canvas media");
        if (keys.has(file.storageKey)) throw new Error("Duplicate canvas media");
        const archived = zip.get(file.path);
        if (!archived) throw new Error(`Missing canvas media: ${file.path}`);
        const prefix = file.storageKey.slice(0, file.storageKey.indexOf(":") + 1);
        const storageKey = `${prefix}${nanoid()}`;
        keys.set(file.storageKey, storageKey);
        const blob = (archived.type ? archived : archived.slice(0, archived.size, file.mimeType)) as Blob;
        return { ...file, storageKey, blob };
    });
    // 引用了但包里没有：不在导出时就缺失（换环境后这些成片会显示为空）。
    // 允许导入并回到 UI 提示，绝不静默——但要区分：包内声明了路径却找不到文件仍是硬错误（见上方 archived 检查）。
    const missingRefs = referencedKeys.filter((key) => !keys.has(key));
    return { project: remapStorageKeys(project, keys), files: preparedFiles, missingRefs };
}

/** 把所有存本地键的字段都重映射到新键：不止 storageKey，还有 videoUrl / images[] / 音频键等 */
const STORAGE_VALUE_FIELDS = new Set(["storageKey", "videoUrl", "videoKey", "audioUrl", "audioKey", "voiceKey", "mediaKey", "previewStorageKey", "coverImage", "imageKey"]);

function remapStorageKeys<T>(value: T, keys: Map<string, string>): T {
    if (typeof value === "string") return (keys.get(value) || value) as T;
    if (Array.isArray(value)) return value.map((item) => remapStorageKeys(item, keys)) as T;
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
        Object.entries(value).map(([key, child]) => {
            if (STORAGE_VALUE_FIELDS.has(key) && typeof child === "string") return [key, keys.get(child) || child];
            if (key === "images" && Array.isArray(child)) return [key, child.map((item) => (typeof item === "string" ? keys.get(item) || item : remapStorageKeys(item, keys)))];
            return [key, remapStorageKeys(child, keys)];
        }),
    ) as T;
}
