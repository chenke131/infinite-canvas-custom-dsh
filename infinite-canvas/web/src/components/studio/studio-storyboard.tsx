import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    boardSegment,
    checkPrompt,
    planSegments,
    shotsFromPlan,
    SEGMENT_SECONDS,
    tailOf,
    writeSegment,
} from "@/lib/studio/storyboard";
import { DEFAULT_VIDEO_MODEL, generateShotVideo } from "@/lib/studio/studio-direct-video";
import { orderedShotEntities } from "@/lib/studio/studio-to-canvas";
import { resolveMediaUrl } from "@/services/file-storage";
import type { AiConfig } from "@/stores/use-config-store";
import type { StudioEntity, StudioScene, StudioShot } from "@/types/studio";

type Props = {
    shots: StudioShot[];
    scenes: StudioScene[];
    entities: StudioEntity[];
    script: string;
    style: string;
    config: AiConfig;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    onChange: (shots: StudioShot[]) => void;
    onOpenEntities: () => void;
    /** 把这段送到画布：铺参考图 + 建一个视频节点，返回一句给用户看的结果 */
    onSendToCanvas?: (shot: StudioShot) => Promise<string>;
};

function parseBoard(board: string) {
    const lines = board.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("|"));
    if (lines.length < 2) return null;
    const rows = lines.map((line) =>
        line
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim()),
    );
    const header = rows[0];
    const body = rows.slice(1).filter((row) => !row.every((cell) => /^:?-{2,}:?$/.test(cell) || cell === ""));
    return { header, body };
}

export function StudioStoryboard({ shots, scenes, entities, script, style, config, theme, onChange, onOpenEntities, onSendToCanvas }: Props) {
    const [planning, setPlanning] = useState(false);
    const [boarding, setBoarding] = useState(false);
    const [writing, setWriting] = useState(false);
    const [sending, setSending] = useState(false);
    const [generating, setGenerating] = useState(false);
    const [genText, setGenText] = useState("");
    const [videoSrc, setVideoSrc] = useState("");
    const [activeNo, setActiveNo] = useState("");
    const [selectedId, setSelectedId] = useState("");
    const [note, setNote] = useState("");
    const [error, setError] = useState("");
    const [stream, setStream] = useState("");
    const [editingText, setEditingText] = useState("");
    const [dirty, setDirty] = useState(false);
    const [editingBoard, setEditingBoard] = useState<string | null>(null);

    const shotsRef = useRef(shots);
    const stopRef = useRef(false);

    useEffect(() => {
        shotsRef.current = shots;
    }, [shots]);

    const selected = useMemo(() => shots.find((shot) => shot.id === selectedId) || null, [shots, selectedId]);

    useEffect(() => {
        if (!selected) {
            setEditingText("");
            setDirty(false);
            setEditingBoard(null);
            return;
        }
        setEditingText(selected.text || "");
        setDirty(false);
        setEditingBoard(null);
    }, [selected?.id, selected?.text]);

    useEffect(() => {
        if (!shots.length) {
            setSelectedId("");
            return;
        }
        if (!shots.some((shot) => shot.id === selectedId)) setSelectedId(shots[0].id);
    }, [shots, selectedId]);

    const border = `1px solid ${theme.node.stroke}`;
    const btn = {
        height: 30,
        padding: "0 12px",
        borderRadius: 8,
        border,
        background: "transparent",
        color: theme.node.muted,
        fontSize: 12,
        cursor: "pointer",
    } as const;

    const miniBtn = {
        height: 22,
        padding: "0 10px",
        borderRadius: 6,
        border,
        background: "transparent",
        color: theme.node.muted,
        fontSize: 11,
        cursor: "pointer",
    } as const;

    const applyShot = useCallback(
        (id: string, patch: Partial<StudioShot>) => {
            const next = shotsRef.current.map((shot) => (shot.id === id ? { ...shot, ...patch } : shot));
            shotsRef.current = next;
            onChange(next);
        },
        [onChange],
    );

    const handlePlan = useCallback(async () => {
        if (planning || writing) return;
        setError("");
        setNote("");
        setPlanning(true);
        try {
            const existing = shotsRef.current;
            const startNo = existing.length
                ? `P${String(existing.length + 1).padStart(2, "0")}`
                : undefined;
            const result = await planSegments(config, { script, scenes, entities, startNo }, (text) =>
                setStream(text.slice(-300)),
            );
            const incoming = shotsFromPlan(result.segments, scenes, existing.length + 1);
            const next = [...existing, ...incoming];
            shotsRef.current = next;
            onChange(next);
            setSelectedId(incoming[0]?.id || "");
            setNote(`已拆出 ${incoming.length} 段（每段 ${SEGMENT_SECONDS} 秒），点「出词」逐段编译六段式，或直接「批量出词」`);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setPlanning(false);
            setStream("");
        }
    }, [config, entities, onChange, planning, scenes, script, writing]);

    /** 上一段的落幅：已出词用正文末帧；只排了镜就用分镜表里那行末帧 */
    const prevTailOf = useCallback((prev?: StudioShot, current?: StudioShot) => {
        if (!prev || !current) return "";
        if (prev.sceneIndex !== current.sceneIndex) return "";
        if (prev.text) return tailOf(prev);
        const line = (prev.board || "")
            .split("\n")
            .filter((row) => row.includes("末帧"))
            .join(" ")
            .trim();
        return line ? `${prev.no} 末帧（据分镜表）：${line}` : "";
    }, []);

    /** 第一步：只排镜，产出中文分镜表 */
    const runBoard = useCallback(
        async (targets: StudioShot[]) => {
            if (!targets.length || boarding || writing || planning) return;
            setError("");
            setNote("");
            setBoarding(true);
            stopRef.current = false;
            let done = 0;
            const failed: string[] = [];
            for (const shot of targets) {
                if (stopRef.current) break;
                setActiveNo(shot.no);
                setStream("");
                try {
                    const list = shotsRef.current;
                    const index = list.findIndex((item) => item.id === shot.id);
                    const prev = index > 0 ? list[index - 1] : undefined;
                    const scene = scenes.find((entry) => entry.index === shot.sceneIndex);
                    const board = await boardSegment(
                        config,
                        { shot, script, scene, entities, prevTail: prevTailOf(prev, shot), style, index },
                        (text) => setStream(text.slice(-240)),
                    );
                    applyShot(shot.id, { board });
                    done += 1;
                } catch (err) {
                    failed.push(`${shot.no}（${err instanceof Error ? err.message : String(err)}）`);
                }
            }
            setBoarding(false);
            setActiveNo("");
            setStream("");
            const parts = [`已排镜 ${done} / ${targets.length} 段`];
            if (failed.length) parts.push(`需复查：${failed.slice(0, 6).join("；")}${failed.length > 6 ? " 等" : ""}`);
            setNote(parts.join("，"));
        },
        [applyShot, boarding, config, entities, planning, prevTailOf, scenes, script, style, writing],
    );

    const runWrite = useCallback(
        async (targets: StudioShot[]) => {
            if (!targets.length || writing || boarding || planning) return;
            setError("");
            setNote("");
            setWriting(true);
            stopRef.current = false;
            let done = 0;
            let planned = 0;
            const failed: string[] = [];
            for (const shot of targets) {
                if (stopRef.current) break;
                setActiveNo(shot.no);
                setStream("");
                try {
                    const list = shotsRef.current;
                    const index = list.findIndex((item) => item.id === shot.id);
                    const prev = index > 0 ? list[index - 1] : undefined;
                    // 同一场次才做首尾帧承接；换场景从新场景重起，不写承接句
                    const prevTail = prevTailOf(prev, shot);
                    const scene = scenes.find((entry) => entry.index === shot.sceneIndex);
                    const result = await writeSegment(
                        config,
                        { shot, script, scene, entities, prevTail, style, index, board: shot.board },
                        (text) => setStream(text.slice(-240)),
                        () => {
                            planned += 1;
                        },
                    );
                    applyShot(shot.id, {
                        text: result.prompt,
                        board: result.board || shot.board,
                        entityIds: result.entityIds,
                        status: "written",
                    });
                    done += 1;
                    const issues = checkPrompt(result.prompt);
                    if (issues.length) failed.push(`${shot.no}（${issues.join("、")}）`);
                } catch (err) {
                    failed.push(`${shot.no}（${err instanceof Error ? err.message : String(err)}）`);
                }
            }
            setWriting(false);
            setActiveNo("");
            setStream("");
            const parts = [`已完成 ${done} / ${targets.length} 段`];
            if (planned) parts.push(`其中 ${planned} 段是现排镜再编译`);
            if (failed.length) parts.push(`需复查：${failed.slice(0, 6).join("；")}${failed.length > 6 ? " 等" : ""}`);
            setNote(parts.join("，"));
        },
        [applyShot, boarding, config, entities, planning, prevTailOf, scenes, script, style, writing],
    );

    const pending = useMemo(() => shots.filter((shot) => !shot.text.trim()), [shots]);
    const written = useMemo(() => shots.filter((shot) => shot.text.trim()), [shots]);
    const unboarded = useMemo(() => shots.filter((shot) => !(shot.board || "").trim()), [shots]);
    const totalSeconds = shots.length * SEGMENT_SECONDS;

    const saveText = () => {
        if (!selected) return;
        applyShot(selected.id, { text: editingText, status: editingText.trim() ? "written" : "planned" });
        setDirty(false);
        setNote(`${selected.no} 正文已保存`);
    };

    const handleSendToCanvas = async () => {
        if (!selected?.text || !onSendToCanvas || sending) return;
        setSending(true);
        setError("");
        setNote("");
        try {
            setNote(await onSendToCanvas(selected));
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : "送画布失败");
        } finally {
            setSending(false);
        }
    };

    // 直出：走本机网关 /v1/videos，跑完把成片写回这一段
    const handleGenerateVideo = async () => {
        if (!selected?.text || generating) return;
        setGenerating(true);
        setError("");
        setNote("");
        setGenText("准备中…");
        try {
            const configured = (config.videoModel || "").split("::").pop() || "";
            const result = await generateShotVideo({
                shot: selected,
                entities,
                model: /全能参考/.test(configured) ? configured : DEFAULT_VIDEO_MODEL,
                seconds: SEGMENT_SECONDS,
                onProgress: (progress) => setGenText(`${progress.detail || "生成中"} · ${Math.round(progress.percent * 100)}%`),
            });
            applyShot(selected.id, { videoUrl: result.storageKey });
            const clip = result.clipIndex ? ` · 本镜 latent 存 clip_${String(result.clipIndex).padStart(5, "0")}` : "";
            setNote(`${selected.no} 出片了：${result.seconds}s · ${result.images} 张参考图${result.audios ? ` + ${result.audios} 段音色` : ""}${clip}`);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : "直出失败");
        } finally {
            setGenerating(false);
            setGenText("");
        }
    };

    const copyText = async () => {
        const text = (selected?.text || editingText || "").trim();
        if (!text) return;
        try {
            await navigator.clipboard.writeText(text);
            setNote(`${selected?.no || ""} 正文已复制，可直接粘进 H3`);
        } catch {
            setError("复制失败：浏览器不允许写剪贴板，请在正文框里全选手动复制");
        }
    };

    // 段上存的是 media_files 的 key，预览要换回 blob URL
    useEffect(() => {
        let alive = true;
        const key = selected?.videoUrl;
        if (!key) {
            setVideoSrc("");
            return () => {
                alive = false;
            };
        }
        void resolveMediaUrl(key, "").then((url) => {
            if (alive) setVideoSrc(url);
        });
        return () => {
            alive = false;
        };
    }, [selected?.videoUrl]);

    // 直出前先看清这段到底缺什么：图几张、音色几段
    const coverage = useMemo(() => {
        if (!selected) return null;
        const ordered = orderedShotEntities(selected, entities);
        return {
            total: ordered.length,
            images: ordered.filter((entity) => Boolean(entity.coverImage)).length,
            voices: ordered.filter((entity) => Boolean(entity.voiceKey)).length,
        };
    }, [selected, entities]);

    const board = selected?.board ? parseBoard(selected.board) : null;
    const issues = selected?.text ? checkPrompt(selected.text) : [];

    return (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
            {/* 工具条 */}
            <div
                style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                    padding: "8px 14px",
                    borderBottom: border,
                    flexShrink: 0,
                }}
            >
                <button type="button" onClick={handlePlan} disabled={planning || writing || boarding} style={{ ...btn, opacity: planning || writing || boarding ? 0.5 : 1 }}>
                    {planning ? "拆段中…" : shots.length ? "续拆段" : `拆成 ${SEGMENT_SECONDS} 秒段`}
                </button>
                <button
                    type="button"
                    onClick={() => selected && runBoard([selected])}
                    disabled={!selected || boarding || writing || planning}
                    style={{ ...btn, opacity: !selected || boarding || writing || planning ? 0.5 : 1 }}
                >
                    {boarding ? "排镜中…" : "排镜（本段）"}
                </button>
                <button
                    type="button"
                    onClick={() => selected && runWrite([selected])}
                    disabled={!selected || boarding || writing || planning}
                    style={{ ...btn, opacity: !selected || boarding || writing || planning ? 0.5 : 1 }}
                >
                    出词（本段）
                </button>
                {onSendToCanvas ? (
                    <button
                        type="button"
                        onClick={() => void handleSendToCanvas()}
                        disabled={!selected?.text || sending}
                        title={selected?.text ? "把这段正文和本段参考图铺到画布上，生成一个视频节点" : "先出词，再送画布"}
                        style={{ ...btn, borderColor: selected?.text ? "#60a5fa" : undefined, color: selected?.text ? "#60a5fa" : undefined, opacity: !selected?.text || sending ? 0.5 : 1 }}
                    >
                        {sending ? "送出中…" : "送画布"}
                    </button>
                ) : null}
                <button
                    type="button"
                    onClick={() => void handleGenerateVideo()}
                    disabled={!selected?.text || generating}
                    title={selected?.text ? `直接跑本机网关 8190 的 ${DEFAULT_VIDEO_MODEL}，出完写回这一段` : "先出词，再直出"}
                    style={{ ...btn, borderColor: selected?.text ? "#22c55e" : undefined, color: selected?.text ? "#22c55e" : undefined, opacity: !selected?.text || generating ? 0.5 : 1 }}
                >
                    {generating ? "出片中…" : "直出视频（本段）"}
                </button>
                {genText ? <span style={{ fontSize: 11, color: theme.node.muted }}>{genText}</span> : null}
                {coverage ? (
                    <span style={{ fontSize: 11, display: "flex", gap: 8 }} title="图缺会直接跑不了；音色缺也能跑，H3 会自己按提示词编声">
                        <span style={{ color: coverage.images === coverage.total ? theme.node.muted : "#f59e0b" }}>
                            图 {coverage.images}/{coverage.total}
                        </span>
                        <span style={{ color: theme.node.faint }}>音色 {coverage.voices}/{coverage.total}</span>
                    </span>
                ) : null}
                <button
                    type="button"
                    onClick={() => runBoard(unboarded)}
                    disabled={!unboarded.length || boarding || writing || planning}
                    style={{ ...btn, opacity: !unboarded.length || boarding || writing || planning ? 0.5 : 1 }}
                >
                    批量排镜（{unboarded.length} 段待排）
                </button>
                <button
                    type="button"
                    onClick={() => runWrite(pending)}
                    disabled={!pending.length || boarding || writing || planning}
                    style={{ ...btn, opacity: !pending.length || boarding || writing || planning ? 0.5 : 1 }}
                >
                    批量出词（{pending.length} 段待写）
                </button>
                <button
                    type="button"
                    onClick={() => runWrite(written)}
                    disabled={!written.length || boarding || writing || planning}
                    style={{ ...btn, opacity: !written.length || boarding || writing || planning ? 0.5 : 1 }}
                >
                    全部重出（{written.length}）
                </button>
                {writing || boarding ? (
                    <button
                        type="button"
                        onClick={() => {
                            stopRef.current = true;
                            setNote("已请求停止：当前这段跑完就停");
                        }}
                        style={{ ...btn, color: "#f87171" }}
                    >
                        停止
                    </button>
                ) : null}

                <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10, fontSize: 12, color: theme.node.faint }}>
                    <span>
                        {shots.length} 段 · 合计 {(totalSeconds / 60).toFixed(1)} 分 · 已排镜 {shots.length - unboarded.length} · 已出词 {written.length}
                    </span>
                    {boarding ? <span style={{ color: "#60a5fa" }}>正在排镜 {activeNo}</span> : null}
                    {writing ? <span style={{ color: "#f59e0b" }}>正在写词 {activeNo}</span> : null}
                </div>
            </div>

            {(note || error || stream) && (
                <div style={{ padding: "6px 14px", fontSize: 12, borderBottom: border, flexShrink: 0 }}>
                    {error ? <div style={{ color: "#f87171" }}>{error}</div> : null}
                    {note ? <div style={{ color: theme.node.muted }}>{note}</div> : null}
                    {stream ? (
                        <div style={{ color: theme.node.faint, fontFamily: "ui-monospace, monospace", fontSize: 11, marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                            {stream}
                        </div>
                    ) : null}
                </div>
            )}

            {!shots.length ? (
                <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, color: theme.node.faint, fontSize: 13 }}>
                    <span style={{ fontSize: 14, color: theme.node.muted }}>还没有段</span>
                    <span style={{ fontSize: 12 }}>点左上「拆成 {SEGMENT_SECONDS} 秒段」，模型会按动作单元把剧本切段</span>
                    {!entities.length ? (
                        <button type="button" onClick={onOpenEntities} style={{ ...btn, marginTop: 4 }}>
                            先去「设定」建卡
                        </button>
                    ) : null}
                </div>
            ) : (
                <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
                    {/* 段列表 */}
                    <div style={{ width: 240, borderRight: border, overflowY: "auto", flexShrink: 0 }}>
                        {shots.map((shot) => {
                            const on = shot.id === selectedId;
                            const isActive = writing && shot.no === activeNo;
                            return (
                                <button
                                    key={shot.id}
                                    type="button"
                                    onClick={() => setSelectedId(shot.id)}
                                    style={{
                                        display: "block",
                                        width: "100%",
                                        textAlign: "left",
                                        padding: "8px 10px",
                                        border: "none",
                                        borderBottom: `1px solid ${theme.node.stroke}`,
                                        background: on ? theme.node.fill : "transparent",
                                        cursor: "pointer",
                                        color: theme.node.text,
                                    }}
                                >
                                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                                        <span style={{ fontFamily: "ui-monospace, monospace", color: shot.text ? "#34d399" : theme.node.faint }}>
                                            {shot.no}
                                        </span>
                                        <span style={{ fontSize: 11, color: theme.node.faint }}>第 {shot.sceneIndex ?? 1} 场</span>
                                        {isActive ? <span style={{ marginLeft: "auto", fontSize: 10, color: "#f59e0b" }}>写…</span> : null}
                                        {!isActive && shot.text ? <span style={{ marginLeft: "auto", fontSize: 10, color: "#34d399" }}>已写</span> : null}
                                    </div>
                                    <div style={{ fontSize: 12, marginTop: 2, color: theme.node.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                        {shot.title || "（未命名）"}
                                    </div>
                                </button>
                            );
                        })}
                    </div>

                    {/* 详情 */}
                    <div style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: 14 }}>
                        {selected ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                    <span style={{ fontFamily: "ui-monospace, monospace", fontSize: 14, color: theme.node.text }}>{selected.no}</span>
                                    <span style={{ fontSize: 13, color: theme.node.muted }}>{selected.title}</span>
                                    <span style={{ fontSize: 11, color: theme.node.faint }}>
                                        {SEGMENT_SECONDS} 秒 · 第 {selected.sceneIndex ?? 1} 场
                                    </span>
                                    <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                                        <button type="button" onClick={copyText} disabled={!selected.text} style={{ ...btn, opacity: selected.text ? 1 : 0.5 }}>
                                            复制正文
                                        </button>
                                    </div>
                                </div>

                                {selected.videoUrl ? (
                                    <div>
                                        <div style={{ fontSize: 11, color: theme.node.faint, marginBottom: 4 }}>本段成片</div>
                                        {videoSrc ? (
                                            <video
                                                src={videoSrc}
                                                controls
                                                playsInline
                                                style={{ width: "100%", maxWidth: 560, borderRadius: 6, background: "#000", display: "block" }}
                                            />
                                        ) : (
                                            <div style={{ fontSize: 11, color: theme.node.muted }}>成片文件没找到（可能被清理过），重跑一次。</div>
                                        )}
                                    </div>
                                ) : null}

                                {issues.length ? (
                                    <div style={{ fontSize: 11, color: "#f59e0b", display: "flex", gap: 8, flexWrap: "wrap" }}>
                                        {issues.map((issue) => (
                                            <span key={issue}>· {issue}</span>
                                        ))}
                                    </div>
                                ) : null}

                                <div>
                                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                                        <span style={{ fontSize: 11, color: theme.node.faint }}>
                                            分镜表（排镜产物 · 可改 · 不进提示词，出词照它编译）
                                        </span>
                                        {selected?.board ? (
                                            editingBoard === null ? (
                                                <button type="button" onClick={() => setEditingBoard(selected.board || "")} style={miniBtn}>
                                                    改分镜
                                                </button>
                                            ) : (
                                                <>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            applyShot(selected.id, { board: editingBoard || "" });
                                                            setEditingBoard(null);
                                                            setNote(`${selected.no} 分镜表已保存，下次出词按改后的编译`);
                                                        }}
                                                        style={{ ...miniBtn, borderColor: "#34d399", color: "#34d399" }}
                                                    >
                                                        保存分镜
                                                    </button>
                                                    <button type="button" onClick={() => setEditingBoard(null)} style={miniBtn}>
                                                        取消
                                                    </button>
                                                </>
                                            )
                                        ) : null}
                                    </div>
                                    {editingBoard !== null ? (
                                        <textarea
                                            value={editingBoard}
                                            onChange={(event) => setEditingBoard(event.target.value)}
                                            spellCheck={false}
                                            style={{
                                                width: "100%",
                                                minHeight: 220,
                                                resize: "vertical",
                                                padding: 10,
                                                borderRadius: 8,
                                                border,
                                                background: theme.node.fill,
                                                color: theme.node.text,
                                                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                                                fontSize: 12,
                                                lineHeight: 1.6,
                                                outline: "none",
                                            }}
                                        />
                                    ) : board ? (
                                        <div style={{ overflowX: "auto", border, borderRadius: 8 }}>
                                            <table style={{ borderCollapse: "collapse", width: "100%", fontSize: 12 }}>
                                                <thead>
                                                    <tr>
                                                        {board.header.map((cell, index) => (
                                                            <th
                                                                key={index}
                                                                style={{
                                                                    textAlign: "left",
                                                                    padding: "6px 8px",
                                                                    color: theme.node.muted,
                                                                    borderBottom: `1px solid ${theme.node.stroke}`,
                                                                    whiteSpace: "nowrap",
                                                                }}
                                                            >
                                                                {cell}
                                                            </th>
                                                        ))}
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {board.body.map((row, rowIndex) => (
                                                        <tr key={rowIndex}>
                                                            {row.map((cell, cellIndex) => (
                                                                <td
                                                                    key={cellIndex}
                                                                    style={{
                                                                        padding: "6px 8px",
                                                                        color: theme.node.text,
                                                                        borderBottom: `1px solid ${theme.node.stroke}`,
                                                                        verticalAlign: "top",
                                                                    }}
                                                                >
                                                                    {cell}
                                                                </td>
                                                            ))}
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    ) : (
                                        <div style={{ fontSize: 12, color: theme.node.faint }}>
                                            还没排镜。点上方「排镜（本段）」——机位、景别、镜数、切点都在这一步定下来，出词那一步只照着它编译成英文。
                                        </div>
                                    )}
                                </div>

                                <div>
                                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                                        <span style={{ fontSize: 11, color: theme.node.faint }}>六段式正文（英文，可直接粘进 H3）</span>
                                        {dirty ? (
                                            <button
                                                type="button"
                                                onClick={saveText}
                                                style={{ height: 22, padding: "0 10px", borderRadius: 6, border: "1px solid #34d399", background: "transparent", color: "#34d399", fontSize: 11, cursor: "pointer" }}
                                            >
                                                保存修改
                                            </button>
                                        ) : null}
                                        <span style={{ marginLeft: "auto", fontSize: 11, color: theme.node.faint }}>
                                            {editingText.length} 字符
                                        </span>
                                    </div>
                                    <textarea
                                        value={editingText}
                                        onChange={(event) => {
                                            setEditingText(event.target.value);
                                            setDirty(true);
                                        }}
                                        placeholder="还没出词。先「排镜」定机位，再「出词」编译六段式正文。"
                                        spellCheck={false}
                                        style={{
                                            width: "100%",
                                            minHeight: 420,
                                            resize: "vertical",
                                            padding: 10,
                                            borderRadius: 8,
                                            border,
                                            background: theme.node.fill,
                                            color: theme.node.text,
                                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                                            fontSize: 12,
                                            lineHeight: 1.6,
                                            outline: "none",
                                        }}
                                    />
                                </div>
                            </div>
                        ) : (
                            <div style={{ fontSize: 12, color: theme.node.faint }}>左侧选一段</div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
