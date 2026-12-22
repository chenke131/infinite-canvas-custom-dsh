import type { CanvasProject } from "@/stores/canvas/use-canvas-store";
import type { ReferenceCheckRecord } from "@/lib/canvas/project-references";

export type CanvasExportFile = {
    app: "infinite-canvas";
    version: 3 | 4;
    exportedAt: string;
    projects: CanvasProjectExportItem[];
    /** v4 起携带导出时的引用检查结论；旧包没有该字段 */
    referenceChecks?: ReferenceCheckRecord[];
};

export type CanvasProjectExportItem = {
    project: CanvasProject;
    files: CanvasExportAsset[];
    /** v4 起每个项目单独记录缺失文件；旧包没有该字段 */
    referenceCheck?: ReferenceCheckRecord;
};

export type CanvasExportAsset = {
    storageKey: string;
    path: string;
    mimeType: string;
    bytes: number;
};
