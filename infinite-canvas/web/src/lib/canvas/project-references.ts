import { collectMediaStorageKeys, looksLikeStorageKey } from "@/services/file-storage";
import { collectImageStorageKeys } from "@/services/image-storage";

/**
 * 项目迁移的引用完整性检查（纯逻辑，零浏览器 API，可单测）。
 *
 * 背景：项目导出早先只认 `storageKey` 字段，漏了成片用的 `videoUrl` 和设定卡多版本图 `images[]`。
 * 结果 S01 成片在本地被清掉后，导出包里没有它、也不报错——换环境导入就是一个空壳。
 * 这里统一用存储层同一套收集器，把「项目里被引用、但本地文件已不存在」的键找出来。
 */

export type ReferenceCheck = {
    /** 项目里被引用的全部媒体/图片键 */
    referenced: string[];
    /** 本地能取到文件、可随包带走的键 */
    present: string[];
    /** 被引用但本地文件缺失的键——打包前必须让用户看到 */
    missing: string[];
};

/** 收集一个项目对象里引用的所有本地媒体键（media_files 与 image_files 两套命名空间） */
export function collectProjectStorageKeys(value: unknown): string[] {
    const keys = collectMediaStorageKeys(value);
    collectImageStorageKeys(value, keys);
    // 媒体层收集器对白名单字段只判断「含冒号」，会把 http:/blob: 也收进来。
    // 项目迁移只带走本地存储键，严格按 `前缀:nanoid` 过滤。
    return [...keys].filter(looksLikeStorageKey);
}

/**
 * 按「键是否存在」回调判定引用完整性。
 * hasBlob(key) 由调用方注入（浏览器里查 IndexedDB，测试里用 Set），保持本模块无副作用。
 */
export function checkProjectReferences(value: unknown, hasBlob: (key: string) => boolean): ReferenceCheck {
    const referenced = collectProjectStorageKeys(value);
    const present: string[] = [];
    const missing: string[] = [];
    for (const key of referenced) {
        (hasBlob(key) ? present : missing).push(key);
    }
    return { referenced, present, missing };
}

/** 导出包里记录检查结论的字段，供导入端提示用户「这个包本来就缺文件」 */
export type ReferenceCheckRecord = {
    checkedAt: string;
    missing: string[];
    missingCount: number;
};

export function makeReferenceCheckRecord(check: ReferenceCheck, checkedAt = new Date().toISOString()): ReferenceCheckRecord {
    return { checkedAt, missing: check.missing, missingCount: check.missing.length };
}
