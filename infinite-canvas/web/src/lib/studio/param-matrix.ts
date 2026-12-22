/**
 * 参数矩阵（纯逻辑，可单测）：把多次出片参数存成快照，并排对比差异，锁定采用版本。
 *
 * 用途：重出一段/一张图时，不再靠记忆判断「哪版用的是什么参数」。
 * 存的是参数值本身，不含图/视频 blob——媒体仍走各自的 storageKey。
 */

export type ParamSnapshot = {
    id: string;
    label: string;
    createdAt: string;
    /** 归一化后的扁平参数表：key -> 字符串值 */
    params: Record<string, string>;
};

/** 把嵌套的参数对象拍平成可对比的二维表；数组/对象按 JSON 定序输出，保证同值同串 */
export function flattenParams(input: Record<string, unknown>, prefix = ""): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [rawKey, value] of Object.entries(input || {})) {
        const key = prefix ? `${prefix}.${rawKey}` : rawKey;
        if (value === null || value === undefined || value === "") continue;
        if (Array.isArray(value)) {
            out[key] = JSON.stringify(value);
        } else if (typeof value === "object" && !(value instanceof Blob)) {
            const nested = flattenParams(value as Record<string, unknown>, key);
            if (Object.keys(nested).length) Object.assign(out, nested);
            else out[key] = JSON.stringify(value);
        } else {
            out[key] = String(value);
        }
    }
    return out;
}

/** 合并「模型 + overrides + params」成一张扁平表；调用方按需传 */
export function snapshotParams(parts: Record<string, unknown>[]): Record<string, string> {
    return Object.assign({}, ...parts.map((part) => flattenParams(part)));
}

/** 所有快照出现过的参数名（并集），按字母序，保证表格列稳定 */
export function unionParamKeys(snapshots: ParamSnapshot[]): string[] {
    const keys = new Set<string>();
    snapshots.forEach((item) => Object.keys(item.params || {}).forEach((key) => keys.add(key)));
    return [...keys].sort();
}

/** 某个参数在各版本间是否有差异：缺席也算一个值（显示「—」），所以少一项也算差异 */
export function isDiffering(snapshots: ParamSnapshot[], key: string): boolean {
    if (snapshots.length < 2) return false;
    const values = snapshots.map((item) => item.params?.[key] ?? "");
    return values.some((value) => value !== values[0]);
}

/** 取某版本相对另一版本的差异参数名；base 缺席时等同于「与原参数比」 */
export function diffParams(base: ParamSnapshot, target: ParamSnapshot): string[] {
    const keys = unionParamKeys([base, target]);
    return keys.filter((key) => (base.params?.[key] ?? "") !== (target.params?.[key] ?? ""));
}

/**
 * 把快照的扁平表还原成写回用的参数对象（供「采用此版」写回 overrides/params）。
 * 只还原指定前缀的键；没有前缀的键归到 root。
 */
export function unflattenParams(params: Record<string, string>, prefix?: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(params || {})) {
        if (!prefix) {
            out[key] = value;
            continue;
        }
        const head = `${prefix}.`;
        if (key.startsWith(head)) out[key.slice(head.length)] = value;
    }
    return out;
}
