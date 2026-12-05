import { useCallback, useState } from "react";

import { runAutopilot, type AutopilotError, type AutopilotResult, type Leg } from "@/lib/studio/autopilot";
import type { StudioSkill } from "@/types/studio";
import type { AiConfig } from "@/stores/use-config-store";
import { canvasThemes } from "@/lib/canvas-theme";

type Props = {
    config: AiConfig;
    skill: StudioSkill;
    style: string;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    onDone: (result: AutopilotResult) => void;
    onClose: () => void;
};

const GENRE_KEY = "infinite-canvas:studio-genre";

const MINUTES = [2, 3, 5, 8];
const COUNTS = [1, 2, 3];

const MARK: Record<Leg["status"], string> = {
    pending: "○",
    running: "◐",
    done: "●",
    failed: "✕",
};

function readGenre() {
    try {
        return localStorage.getItem(GENRE_KEY) || "H · 微电影（5–30 分钟）";
    } catch {
        return "H · 微电影（5–30 分钟）";
    }
}

/**
 * 原创试跑：不用现成剧本，给一句灵感，让系统自己写剧本并一路走到出词。
 */
export function StudioAutopilot({ config, skill, style, theme, onDone, onClose }: Props) {
    const [idea, setIdea] = useState("");
    const [minutes, setMinutes] = useState(3);
    const [writeCount, setWriteCount] = useState(2);
    const [keepEntities, setKeepEntities] = useState(false);
    const [running, setRunning] = useState(false);
    const [legs, setLegs] = useState<Leg[]>([]);
    const [stream, setStream] = useState("");
    const [logs, setLogs] = useState<string[]>([]);
    const [error, setError] = useState("");
    const [partial, setPartial] = useState<AutopilotResult | null>(null);

    const border = `1px solid ${theme.node.stroke}`;
    const field = {
        borderRadius: 8,
        border,
        background: "transparent",
        color: theme.node.text,
        fontSize: 12,
        outline: "none",
        height: 30,
        padding: "0 10px",
    } as const;

    const start = useCallback(async () => {
        if (running) return;
        setRunning(true);
        setError("");
        setPartial(null);
        setLogs([]);
        setStream("");
        try {
            const result = await runAutopilot(
                config,
                {
                    idea: idea.trim(),
                    minutes,
                    genre: readGenre(),
                    style,
                    writeCount,
                    keepEntities,
                },
                skill,
                {
                    onLeg: setLegs,
                    onStream: (text) => setStream(text.slice(-320)),
                    onLog: (line) => setLogs((prev) => [...prev, line]),
                },
            );
            onDone(result);
        } catch (err) {
            const wrapped = err as AutopilotError;
            setError(wrapped instanceof Error ? wrapped.message : String(err));
            if (wrapped.partial && (wrapped.partial.script || wrapped.partial.shots.length)) {
                setPartial(wrapped.partial);
            }
        } finally {
            setRunning(false);
            setStream("");
        }
    }, [config, idea, keepEntities, minutes, onDone, running, skill, style, writeCount]);

    return (
        <div style={{ padding: 14, borderRadius: 12, border, background: theme.node.panel, display: "flex", flexDirection: "column", gap: 10, flex: "none" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 500, color: theme.node.text }}>原创试跑</span>
                <span style={{ fontSize: 11, color: theme.node.faint }}>
                    给一句灵感（或留空）→ 自己写剧本 → 切场 → 提取设定 → 拆 10.125 秒段 → 出词
                </span>
                <span style={{ fontSize: 11, color: "#f59e0b" }}>会覆盖当前剧本与段表</span>
                <button
                    type="button"
                    onClick={onClose}
                    disabled={running}
                    style={{ marginLeft: "auto", border: "none", background: "transparent", color: theme.node.muted, fontSize: 12, cursor: running ? "default" : "pointer" }}
                >
                    收起
                </button>
            </div>

            <textarea
                value={idea}
                onChange={(event) => setIdea(event.target.value)}
                disabled={running}
                rows={2}
                placeholder="留空就让它自己定题材。想指定就写一句：谁、在哪儿、碰上一件什么事。\n例如：县城开锁铺的中年人深夜被叫去开一把打不开的锁，进屋才发现是他二十年没见的女儿。"
                style={{ resize: "vertical", minHeight: 54, padding: "8px 10px", borderRadius: 8, border, background: theme.node.fill, color: theme.node.text, fontSize: 12, lineHeight: 1.7, outline: "none", fontFamily: "inherit" }}
            />

            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: theme.node.faint }}>
                    片长
                    <select value={minutes} onChange={(event) => setMinutes(Number(event.target.value))} disabled={running} style={field}>
                        {MINUTES.map((item) => (
                            <option key={item} value={item} style={{ background: theme.node.panel, color: theme.node.text }}>
                                {item} 分钟 · 约 {Math.round((item * 60) / 10.125)} 段
                            </option>
                        ))}
                    </select>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: theme.node.faint }}>
                    先出几段词
                    <select value={writeCount} onChange={(event) => setWriteCount(Number(event.target.value))} disabled={running} style={field}>
                        {COUNTS.map((item) => (
                            <option key={item} value={item} style={{ background: theme.node.panel, color: theme.node.text }}>
                                前 {item} 段
                            </option>
                        ))}
                    </select>
                </label>
                <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: theme.node.faint, cursor: running ? "default" : "pointer" }}>
                    <input type="checkbox" checked={keepEntities} onChange={(event) => setKeepEntities(event.target.checked)} disabled={running} style={{ accentColor: theme.node.activeStroke }} />
                    保留已有设定卡
                </label>
                <span style={{ fontSize: 11, color: theme.node.faint }}>解析方案：{skill.name}</span>
                <button
                    type="button"
                    onClick={() => void start()}
                    disabled={running}
                    style={{
                        marginLeft: "auto",
                        height: 32,
                        padding: "0 16px",
                        borderRadius: 8,
                        border: "none",
                        background: running ? theme.node.fill : theme.node.activeStroke,
                        color: running ? theme.node.muted : theme.node.panel,
                        fontSize: 13,
                        cursor: running ? "default" : "pointer",
                    }}
                >
                    {running ? "跑着呢…" : "开始试跑"}
                </button>
            </div>

            {legs.length ? (
                <div style={{ display: "flex", gap: 14, flexWrap: "wrap", padding: "8px 10px", borderRadius: 8, border, background: theme.node.fill }}>
                    {legs.map((leg) => (
                        <span key={leg.key} style={{ fontSize: 11, color: leg.status === "failed" ? "#f87171" : leg.status === "running" ? theme.node.text : leg.status === "done" ? theme.node.text : theme.node.faint }}>
                            {MARK[leg.status]} {leg.label}
                            {leg.detail ? <span style={{ color: theme.node.faint }}>（{leg.detail}）</span> : null}
                        </span>
                    ))}
                </div>
            ) : null}

            {running && stream ? (
                <div style={{ fontSize: 11, color: theme.node.faint, maxHeight: 44, overflow: "hidden", lineHeight: 1.5 }}>{stream}</div>
            ) : null}

            {logs.length ? (
                <div style={{ fontSize: 11, color: theme.node.muted, lineHeight: 1.8, maxHeight: 96, overflowY: "auto" }}>
                    {logs.map((line, index) => (
                        <div key={`${index}-${line}`}>· {line}</div>
                    ))}
                </div>
            ) : null}

            {error ? (
                <div style={{ fontSize: 12, color: "#f87171", lineHeight: 1.7 }}>
                    出错：{error}
                    {partial ? (
                        <button
                            type="button"
                            onClick={() => onDone(partial)}
                            style={{ marginLeft: 10, height: 26, padding: "0 10px", borderRadius: 6, border, background: "transparent", color: theme.node.text, fontSize: 12, cursor: "pointer" }}
                        >
                            只采纳已完成的部分
                        </button>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
