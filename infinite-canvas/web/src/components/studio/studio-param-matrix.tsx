import { useCallback, useMemo, useState } from "react";
import { nanoid } from "nanoid";

import { diffParams, isDiffering, snapshotParams, unionParamKeys, type ParamSnapshot } from "@/lib/studio/param-matrix";

type Theme = { node: { stroke: string; fill: string; text: string; muted: string; faint: string; panel: string } };

type Props = {
    /** 出片模型名 */
    model: string;
    /** 直出参数覆盖（成套参数） */
    overrides: Record<string, unknown>;
    /** 生成参数（seed/steps/cfg 等） */
    params: Record<string, unknown>;
    theme: Theme;
    onAdopt: (snapshot: ParamSnapshot) => void;
};

const STORE_KEY = "studio:param-matrix:v1";

function loadAll(): Record<string, ParamSnapshot[]> {
    try {
        return JSON.parse(localStorage.getItem(STORE_KEY) || "{}") as Record<string, ParamSnapshot[]>;
    } catch {
        return {};
    }
}

/** 参数矩阵：存当前参数为快照，多版本并排、差异高亮、一键采用写回 */
export function StudioParamMatrix({ model, overrides, params, theme, onAdopt }: Props) {
    const [versionKey] = useState(() => `${String(model || "")}|${Object.keys(params || {}).length}`);
    const [all, setAll] = useState<Record<string, ParamSnapshot[]>>(loadAll);
    const snapshots = useMemo(() => all[versionKey] || [], [all, versionKey]);
    const border = `1px solid ${theme.node.stroke}`;
    const btn = { padding: "4px 10px", borderRadius: 6, border, background: theme.node.panel, color: theme.node.text, fontSize: 11, cursor: "pointer" } as const;

    const persist = useCallback(
        (next: ParamSnapshot[]) => {
            const updated = { ...all, [versionKey]: next };
            setAll(updated);
            try {
                localStorage.setItem(STORE_KEY, JSON.stringify(updated));
            } catch {
                // 存储不可用时仍在本次会话内可见
            }
        },
        [all, versionKey],
    );

    const current = useMemo(
        () => snapshotParams([{ model }, overrides || {}, params || {}]),
        [model, overrides, params],
    );
    const keys = useMemo(() => unionParamKeys([...snapshots, { id: "cur", label: "当前", createdAt: "", params: current }]), [snapshots, current]);

    const saveCurrent = () => {
        const snapshot: ParamSnapshot = { id: nanoid(), label: `版本 ${snapshots.length + 1}`, createdAt: new Date().toISOString(), params: { ...current } };
        persist([...snapshots, snapshot]);
    };

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: 12, border, borderRadius: 10, background: theme.node.fill }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div>
                    <div style={{ fontSize: 13, fontWeight: 500 }}>参数矩阵 · 版本对比</div>
                    <div style={{ fontSize: 11, color: theme.node.muted, marginTop: 2 }}>存下每次出片参数，并排看差异；采用某版即把参数写回，不必靠记忆。</div>
                </div>
                <button type="button" onClick={saveCurrent} style={btn}>存当前参数为版本</button>
            </div>

            {!snapshots.length ? (
                <div style={{ fontSize: 12, color: theme.node.faint }}>还没有快照。调整好一组参数后点「存当前参数为版本」，再多存一组即可对比。</div>
            ) : (
                <div style={{ overflow: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
                        <thead>
                            <tr>
                                <th style={{ textAlign: "left", padding: "6px 8px", border, color: theme.node.muted }}>参数</th>
                                {snapshots.map((snap) => (
                                    <th key={snap.id} style={{ textAlign: "left", padding: "6px 8px", border, whiteSpace: "nowrap" }}>
                                        {snap.label}
                                        <button
                                            type="button"
                                            onClick={() => persist(snapshots.filter((item) => item.id !== snap.id))}
                                            style={{ ...btn, padding: "1px 6px", marginLeft: 6 }}
                                            title="删除这个快照"
                                        >
                                            ×
                                        </button>
                                    </th>
                                ))}
                                <th style={{ textAlign: "left", padding: "6px 8px", border, whiteSpace: "nowrap", color: theme.node.muted }}>当前</th>
                            </tr>
                        </thead>
                        <tbody>
                            {keys.map((key) => {
                                const differs = isDiffering(snapshots, key);
                                return (
                                    <tr key={key} style={{ background: differs ? theme.node.panel : undefined }}>
                                        <td style={{ padding: "5px 8px", border, color: theme.node.muted, whiteSpace: "nowrap" }}>{key}</td>
                                        {snapshots.map((snap) => (
                                            <td key={snap.id} style={{ padding: "5px 8px", border, wordBreak: "break-all" }}>{snap.params?.[key] ?? "—"}</td>
                                        ))}
                                        <td style={{ padding: "5px 8px", border, wordBreak: "break-all" }}>{current[key] ?? "—"}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            {snapshots.length ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {snapshots.map((snap) => {
                        const diff = diffParams(snapshots[0], snap);
                        return (
                            <button key={snap.id} type="button" onClick={() => onAdopt(snap)} style={btn} title={diff.length ? `相对首版差异：${diff.join("、")}` : "与首版一致"}>
                                采用 {snap.label}{diff.length ? `（${diff.length} 项差异）` : ""}
                            </button>
                        );
                    })}
                </div>
            ) : null}
        </div>
    );
}
