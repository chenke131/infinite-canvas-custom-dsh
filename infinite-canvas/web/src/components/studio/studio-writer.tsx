import { useCallback, useEffect, useMemo, useState } from "react";

import {
    applyScenePatches,
    diffLines,
    findUnchangedPatches,
    findWriterAction,
    looksTruncated,
    runWriter,
    verifyFixClaims,
    WRITER_ACTIONS,
    type WriterActionId,
    type WriterOutput,
} from "@/lib/studio/screenwriting";
import type { StudioScene, StudioSkill } from "@/types/studio";
import { buildDirectorLook, DIRECTOR_OPTIONS } from "@/lib/studio/director-looks";
import type { AiConfig } from "@/stores/use-config-store";
import { resolveStudioTextModel } from "@/lib/studio/studio-extract";
import { canvasThemes } from "@/lib/canvas-theme";

const GENRES = [
    "A · AI 情绪短片（30 秒–3 分钟）",
    "B · 反转短片（30 秒–3 分钟）",
    "C · 梗／二创／喜剧（15 秒–1 分钟）",
    "D · 人物致敬／纪实向（30 秒–3 分钟）",
    "G · 竖屏短剧（每集 1–3 分钟）",
    "H · 微电影（5–30 分钟）",
];

/** 片型选择按浏览器记住，不用每次重选 */
const GENRE_KEY = "infinite-canvas:studio-genre";
const DEFAULT_GENRE = GENRES.find((item) => item.startsWith("H")) || GENRES[0];

function readGenre() {
    try {
        const saved = localStorage.getItem(GENRE_KEY);
        if (saved && GENRES.includes(saved)) return saved;
    } catch {
        // 隐私模式读不到 localStorage，用默认值
    }
    return DEFAULT_GENRE;
}

type Props = {
    /** 项目 id：用来缓存「已经跑出来、还没采纳」的改稿结果，切页签/回画布再进来不白跑一遍模型 */
    cacheKey?: string;
    script: string;
    scenes: StudioScene[];
    style: string;
    /** 选中的导演风格包（导演id::预设id），空＝不指定 */
    director?: string;
    skill: StudioSkill;
    config: AiConfig;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    onApply: (nextScript: string) => void;
    /** 手动选导演风格包：写进项目，出图时作全片 LOOK 第一级 */
    onChangeDirector: (director?: string, directorLook?: string) => void;
};

/**
 * 已跑完但还没采纳的结果缓存。
 * 放在模块作用域而不是组件 state：切到别的页签、点「返回画布」再进来，diff 还在，
 * 不用把两万字的稿子重跑一遍模型。刷新页面即失效（它只是预览，落库以「采纳」为准）。
 */
type WriterCache = {
    actionId: WriterActionId;
    targetId: string;
    input: string;
    genre: string;
    result: WriterOutput;
    diagnosis: string;
    note: string;
};
const RESULT_CACHE = new Map<string, WriterCache>();

export function StudioWriter({ cacheKey, script, scenes, style, director, skill, config, theme, onApply, onChangeDirector }: Props) {
    const cached = cacheKey ? RESULT_CACHE.get(cacheKey) : undefined;
    const [actionId, setActionId] = useState<WriterActionId>(cached?.actionId || "diagnose");
    const [targetId, setTargetId] = useState(cached?.targetId || "");
    const [input, setInput] = useState(cached?.input || "");
    const [genre, setGenre] = useState(cached?.genre || readGenre);
    const [running, setRunning] = useState(false);
    const [stream, setStream] = useState("");
    const [result, setResult] = useState<WriterOutput | null>(cached?.result || null);
    const [note, setNote] = useState(cached?.note || "");
    const [error, setError] = useState("");
    const [elapsed, setElapsed] = useState(0);
    /** 上一轮诊断／体检的报告，供「按诊断修稿」使用 */
    const [diagnosis, setDiagnosis] = useState(cached?.diagnosis || "");

    useEffect(() => {
        if (!running) return;
        setElapsed(0);
        const startedAt = Date.now();
        const timer = window.setInterval(() => setElapsed(Math.round((Date.now() - startedAt) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [running]);

    // 结果一出来就写缓存：切页签、回画布再进来，diff 与诊断报告还在，不用重跑模型
    useEffect(() => {
        if (!cacheKey) return;
        if (!result) {
            RESULT_CACHE.delete(cacheKey);
            return;
        }
        RESULT_CACHE.set(cacheKey, { actionId, targetId, input, genre, result, diagnosis, note });
    }, [cacheKey, actionId, targetId, input, genre, result, diagnosis, note]);

    const action = findWriterAction(actionId);
    const targetScene = useMemo(() => scenes.find((item) => item.id === targetId) || null, [scenes, targetId]);
    const modelHint = useMemo(() => {
        const resolved = resolveStudioTextModel(config);
        if (resolved?.model) return `${resolved.model}（${resolved.baseUrl}）`;
        return "浏览器里没配，将使用本机已存的云端配置";
    }, [config]);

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

    const run = useCallback(
        async (override?: { actionId?: WriterActionId; diagnosis?: string }) => {
            if (running) return;
            const nextAction = findWriterAction(override?.actionId || actionId);
            const nextDiagnosis = override?.diagnosis !== undefined ? override.diagnosis : diagnosis;
            if (nextAction.needTarget && !targetScene) {
                setError(`「${nextAction.label}」需要先在下面选一个场次`);
                return;
            }
            if (nextAction.id === "outline" && !input.trim()) {
                setError("「从灵感写」需要在输入框里给一句灵感或大纲");
                return;
            }
            if (nextAction.id === "fix" && !nextDiagnosis.trim()) {
                setError("「按诊断修稿」需要一份诊断报告：先跑一次「诊断」，再点报告下方那个按钮");
                return;
            }
            setRunning(true);
            setError("");
            setNote("");
            setResult(null);
            setStream("");
            try {
                const out = await runWriter(
                    config,
                    {
                        action: nextAction.id,
                        script,
                        targetScene,
                        input,
                        genre,
                        style,
                        diagnosis: nextDiagnosis,
                        scenes,
                    },
                    skill,
                    (text) => setStream(text.slice(-500)),
                );
                setResult(out);
                if (nextAction.mode === "patch" && !out.patches.length) {
                    setError("模型没按「===SCENE n===」格式输出，无法自动应用。原始返回在下方，可以手工复制。");
                }
            } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
            } finally {
                setRunning(false);
                setStream("");
            }
        },
        [actionId, config, diagnosis, genre, input, running, scenes, script, skill, style, targetScene],
    );

    const preview = useMemo(() => {
        if (!result || action.mode !== "patch" || !result.patches.length) return null;
        // 从灵感写 = 整篇重写，直接替换全文；按场合并会残留旧稿多出来的场次
        const whole = actionId === "outline";
        const applied = whole
            ? {
                  script: result.patches.map((item) => `${item.title}\n${item.body}`.trim()).join("\n\n"),
                  changed: result.patches.map((item) => item.index),
                  missed: [] as number[],
              }
            : applyScenePatches(script, scenes, result.patches);
        return {
            ...applied,
            diff: diffLines(script, applied.script),
            unchanged: whole ? [] : findUnchangedPatches(scenes, result.patches),
            claims: verifyFixClaims(result.notes, scenes, result.patches),
            deleted: result.patches.filter((item) => item.deleted).map((item) => item.index),
            truncated: result.patches.filter((item) => !item.deleted && looksTruncated(item.body)).map((item) => item.index),
        };
    }, [result, action.mode, script, scenes, actionId]);

    const apply = () => {
        if (!preview) return;
        const changed = preview.changed.join("、");
        const missed = preview.missed.length ? `；未匹配场次：${preview.missed.join("、")}` : "";
        // 覆盖保护：写回后正文骤减，通常是补丁只匹配到部分场次，先拦一道
        if (script.length > 200 && preview.script.length < script.length * 0.6) {
            const ok = window.confirm(
                `注意：写回后正文会从 ${script.length} 字变成 ${preview.script.length} 字，少了 ${script.length - preview.script.length} 字。\n\n`
                + `这通常意味着只匹配到部分场次，其余场次会被一起删掉。\n\n先复制一份原稿再确认。确定覆盖吗？`,
            );
            if (!ok) return;
        }
        const whole = actionId === "outline";
        const ask = whole
            ? `把这份新稿整篇写入剧本页？\n\n${script.length} 字 → ${preview.script.length} 字，原剧本会被替换（可先复制备份）。`
            : `把改动写回剧本？\n\n将替换／新增场次：${changed}${missed}\n原剧本会被覆盖（可在剧本页撤销前先复制一份）。`;
        if (!window.confirm(ask)) return;
        onApply(preview.script);
        if (cacheKey) RESULT_CACHE.delete(cacheKey);
        setNote(`已应用：替换／新增场次 ${changed}${missed}`);
        setResult(null);
    };

    const diffStats = useMemo(() => {
        if (!preview) return null;
        let add = 0;
        let del = 0;
        for (const line of preview.diff) {
            if (line.type === "add") add += 1;
            if (line.type === "del") del += 1;
        }
        return { add, del };
    }, [preview]);

    return (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
            {/* 动作条 */}
            <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "10px 16px", borderBottom: border, flex: "none", flexWrap: "wrap" }}>
                {WRITER_ACTIONS.map((item) => {
                    const active = item.id === actionId;
                    return (
                        <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                                setActionId(item.id);
                                setResult(null);
                                setError("");
                                setNote("");
                            }}
                            title={item.hint}
                            style={{
                                ...btn,
                                border: active ? `1px solid ${theme.node.activeStroke}` : border,
                                background: active ? theme.node.fill : "transparent",
                                color: active ? theme.node.text : theme.node.muted,
                                cursor: "pointer",
                            }}
                        >
                            {item.label}
                        </button>
                    );
                })}
                <span style={{ fontSize: 11, color: theme.node.faint, marginLeft: "auto", maxWidth: 380, lineHeight: 1.5 }}>{action.hint}</span>
            </div>

            {/* 参数行 */}
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 16px", borderBottom: border, flex: "none", flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, height: 32, padding: "0 8px", borderRadius: 8, border, background: theme.node.fill }}>
                    <span style={{ fontSize: 11, color: theme.node.faint, whiteSpace: "nowrap" }}>目标场次</span>
                    <select
                        value={targetId}
                        onChange={(event) => setTargetId(event.target.value)}
                        style={{ height: 24, border: "none", background: "transparent", color: theme.node.text, fontSize: 12, outline: "none", cursor: "pointer", maxWidth: 220 }}
                    >
                        <option value="" style={{ background: theme.node.panel, color: theme.node.text }}>
                            {action.needTarget ? "（必须选择）" : "全篇"}
                        </option>
                        {scenes.map((scene) => (
                            <option key={scene.id} value={scene.id} style={{ background: theme.node.panel, color: theme.node.text }}>
                                {scene.index}. {scene.title.slice(0, 28)}
                            </option>
                        ))}
                    </select>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 6, height: 32, padding: "0 8px", borderRadius: 8, border, background: theme.node.fill }}>
                    <span style={{ fontSize: 11, color: theme.node.faint, whiteSpace: "nowrap" }}>片型</span>
                    <select
                        value={genre}
                        onChange={(event) => {
                            const next = event.target.value;
                            setGenre(next);
                            try {
                                localStorage.setItem(GENRE_KEY, next);
                            } catch {
                                // 存不了不影响本次使用
                            }
                        }}
                        style={{ height: 24, border: "none", background: "transparent", color: theme.node.text, fontSize: 12, outline: "none", cursor: "pointer", maxWidth: 210 }}
                    >
                        {GENRES.map((item) => (
                            <option key={item} value={item} style={{ background: theme.node.panel, color: theme.node.text }}>
                                {item}
                            </option>
                        ))}
                    </select>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 6, height: 32, padding: "0 8px", borderRadius: 8, border, background: theme.node.fill }}>
                    <span style={{ fontSize: 11, color: theme.node.faint, whiteSpace: "nowrap" }}>导演风格</span>
                    <select
                        value={director || ""}
                        onChange={(event) => {
                            const next = event.target.value;
                            onChangeDirector(next || undefined, next ? buildDirectorLook(next) : undefined);
                        }}
                        title="选定后光与色彩全片统一：资产出图以该 LOOK 为第一级，卡片只写当场光态"
                        style={{ height: 24, border: "none", background: "transparent", color: theme.node.text, fontSize: 12, outline: "none", cursor: "pointer", maxWidth: 210 }}
                    >
                        <option value="" style={{ background: theme.node.panel, color: theme.node.text }}>
                            不指定（按项目风格）
                        </option>
                        {DIRECTOR_OPTIONS.map((item) => (
                            <option key={item.value} value={item.value} style={{ background: theme.node.panel, color: theme.node.text }}>
                                {item.label}
                            </option>
                        ))}
                    </select>
                </div>

                {action.inputLabel ? (
                    <input
                        value={input}
                        onChange={(event) => setInput(event.target.value)}
                        placeholder={action.inputPlaceholder}
                        style={{ flex: 1, minWidth: 220, height: 32, padding: "0 12px", borderRadius: 8, border, background: "transparent", color: theme.node.text, fontSize: 12, outline: "none" }}
                    />
                ) : null}

                <button
                    type="button"
                    onClick={() => void run()}
                    disabled={running}
                    style={{
                        height: 32,
                        padding: "0 18px",
                        borderRadius: 8,
                        border: "none",
                        background: running ? theme.node.fill : theme.node.activeStroke,
                        color: running ? theme.node.muted : theme.node.panel,
                        fontSize: 13,
                        cursor: running ? "default" : "pointer",
                        marginLeft: action.inputLabel ? 0 : "auto",
                    }}
                >
                    {running ? "编剧层工作中…" : `执行：${action.label}`}
                </button>
            </div>

            <div style={{ fontSize: 11, color: theme.node.faint, marginBottom: 10 }}>
                文本模型：{modelHint}
            </div>

            {/* 结果区 */}
            <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 16 }}>
                {running ? (
                    <div style={{ fontSize: 12, color: theme.node.faint, lineHeight: 1.7 }}>
                        <div>{action.mode === "report" ? "正在做诊断，不改动原文…" : "正在写稿，完成后会先给你看 diff，不会直接覆盖…"}</div>
                        <div style={{ marginTop: 6, color: theme.node.faint }}>已用时 {elapsed}s，模型仍在生成，最长等 180 秒</div>
                        {stream ? <div style={{ marginTop: 8, opacity: 0.7, whiteSpace: "pre-wrap", maxHeight: 160, overflow: "hidden" }}>{stream}</div> : null}
                    </div>
                ) : null}

                {error ? <div style={{ fontSize: 12, color: "#f59e0b", lineHeight: 1.7, marginBottom: 12 }}>{error}</div> : null}
                {note ? <div style={{ fontSize: 12, color: "#4ade80", lineHeight: 1.7, marginBottom: 12 }}>{note}</div> : null}

                {/* report */}
                {result && action.mode === "report" && result.report ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                        <div
                            style={{
                                padding: 16,
                                borderRadius: 12,
                                border,
                                background: theme.node.panel,
                                fontSize: 13,
                                lineHeight: 1.9,
                                color: theme.node.text,
                                whiteSpace: "pre-wrap",
                                fontFamily: "inherit",
                            }}
                        >
                            {result.report}
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                            <button
                                type="button"
                                onClick={() => {
                                    const report = result.report;
                                    setDiagnosis(report);
                                    setActionId("fix");
                                    void run({ actionId: "fix", diagnosis: report });
                                }}
                                style={{ height: 32, padding: "0 16px", borderRadius: 8, border: "none", background: theme.node.activeStroke, color: theme.node.panel, fontSize: 12, cursor: "pointer" }}
                            >
                                按这份诊断修稿 →
                            </button>
                            <span style={{ fontSize: 11, color: theme.node.faint, lineHeight: 1.6, maxWidth: 470 }}>
                                只改报告点到的场次，报告没点到的一字不动；改完先出 diff，你点采纳才写回，原文现在不会被覆盖。
                            </span>
                        </div>
                    </div>
                ) : null}

                {/* patch diff */}
                {preview ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                            <span style={{ fontSize: 12, color: theme.node.text }}>
                                改动场次：<b>{preview.changed.join("、") || "无"}</b>
                                {preview.deleted.length ? `｜整场删除：${preview.deleted.join("、")}` : ""}
                                {preview.missed.length ? `｜未匹配：${preview.missed.join("、")}` : ""}
                            </span>
                            {preview.unchanged.length ? (
                                <span style={{ fontSize: 11, color: "#f59e0b", lineHeight: 1.6 }}>
                                    第 {preview.unchanged.join("、")} 场正文与原文一字不差：模型说改了但没落地，这几场先别采纳
                                </span>
                            ) : null}
                            {diffStats ? (
                                <span style={{ fontSize: 11, color: theme.node.faint }}>
                                    +{diffStats.add} 行 / −{diffStats.del} 行
                                </span>
                            ) : null}
                            <span style={{ fontSize: 11, color: theme.node.faint }}>
                                {script.length} 字 → {preview.script.length} 字
                            </span>
                            <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (cacheKey) RESULT_CACHE.delete(cacheKey);
                                        setResult(null);
                                        setNote("已丢弃本次改动，剧本未动");
                                    }}
                                    style={btn}
                                >
                                    丢弃
                                </button>
                                <button
                                    type="button"
                                    onClick={apply}
                                    style={{ height: 30, padding: "0 16px", borderRadius: 8, border: "none", background: theme.node.activeStroke, color: theme.node.panel, fontSize: 12, cursor: "pointer" }}
                                >
                                    {actionId === "outline" ? "采纳并写入剧本页" : "采纳并写回剧本"}
                                </button>
                            </div>
                        </div>

                        {preview.truncated.length ? (
                            <div
                                style={{
                                    padding: "10px 12px",
                                    borderRadius: 10,
                                    border: "1px solid rgba(245,158,11,0.4)",
                                    background: "rgba(245,158,11,0.10)",
                                    fontSize: 12,
                                    lineHeight: 1.8,
                                    color: "#f59e0b",
                                }}
                            >
                                第 {preview.truncated.join("、")} 场正文末尾没有收尾标点，很可能被截断了。这几场先别采纳——用「重写这一场」单独跑一次，或者重跑「按诊断修稿」。
                            </div>
                        ) : null}

                        {preview.claims.claimed.length ? (
                            preview.claims.unfulfilled.length || preview.claims.missing.length ? (
                                <div
                                    style={{
                                        padding: "10px 12px",
                                        borderRadius: 10,
                                        border: "1px solid rgba(248,113,113,0.35)",
                                        background: "rgba(248,113,113,0.10)",
                                        fontSize: 12,
                                        lineHeight: 1.8,
                                        color: "#f87171",
                                    }}
                                >
                                    销账核对不符 {preview.claims.unfulfilled.length + preview.claims.missing.length} 条：
                                    {[
                                        ...preview.claims.unfulfilled.map((item) => `第${item.no}条称改第${item.scene}场（正文未变）`),
                                        ...preview.claims.missing.map((item) => `第${item.no}条称改第${item.scene}场（没交这一场）`),
                                    ].join("；")}
                                    <br />
                                    下面「变更说明」是模型自述，与实际 diff 不一致的地方以 diff 为准。
                                </div>
                            ) : (
                                <div style={{ fontSize: 12, color: "#4ade80", lineHeight: 1.7 }}>
                                    销账核对通过：{preview.claims.claimed.length} 条声称改动都已落到正文上
                                </div>
                            )
                        ) : null}

                        {result?.notes ? (
                            <div style={{ padding: 12, borderRadius: 10, border, background: theme.node.fill, fontSize: 12, lineHeight: 1.8, color: theme.node.muted, whiteSpace: "pre-wrap" }}>
                                <div style={{ fontSize: 11, color: theme.node.faint, marginBottom: 6 }}>变更说明</div>
                                {result.notes}
                            </div>
                        ) : null}
                        <div style={{ padding: 14, borderRadius: 12, border, background: theme.node.panel, fontSize: 12, lineHeight: 1.8, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}>
                            {preview.diff.map((line, index) => {
                                if (line.type === "same") {
                                    return (
                                        <div key={index} style={{ color: theme.node.faint, whiteSpace: "pre-wrap" }}>
                                            {line.text || " "}
                                        </div>
                                    );
                                }
                                const isAdd = line.type === "add";
                                return (
                                    <div
                                        key={index}
                                        style={{
                                            color: isAdd ? "#4ade80" : "#f87171",
                                            background: isAdd ? "rgba(74,222,128,0.10)" : "rgba(248,113,113,0.10)",
                                            whiteSpace: "pre-wrap",
                                        }}
                                    >
                                        {(isAdd ? "+ " : "− ") + (line.text || " ")}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ) : null}

                {/* 兜底：模型没按格式输出 */}
                {result && action.mode === "patch" && !result.patches.length && result.raw ? (
                    <div style={{ marginTop: 12, padding: 14, borderRadius: 12, border, background: theme.node.panel, fontSize: 12, lineHeight: 1.8, color: theme.node.muted, whiteSpace: "pre-wrap", maxHeight: 420, overflowY: "auto" }}>
                        {result.raw}
                    </div>
                ) : null}

                {!running && !result && !error ? (
                    <div style={{ fontSize: 12, color: theme.node.faint, lineHeight: 1.9 }}>
                        编剧层（H3-33 · L1）在这里接手你的剧本。七件事：
                        <br />
                        <b style={{ color: theme.node.muted }}>诊断</b> 只挑问题不动原文 · <b style={{ color: theme.node.muted }}>按诊断修稿</b> 照报告逐条改、逐条销账
                        <br />
                        <b style={{ color: theme.node.muted }}>体检</b> 故事链三问／段卡十二栏／台词排布逐场打勾，空栏标出回退
                        <br />
                        <b style={{ color: theme.node.muted }}>扩写</b> 按目标时长扩，补因果链和动作链，不是加形容词 · <b style={{ color: theme.node.muted }}>压缩</b> 删交代不删转折
                        <br />
                        <b style={{ color: theme.node.muted }}>重写这一场</b> 前后场一字不动 · <b style={{ color: theme.node.muted }}>台词打磨</b> 设定句清零、峰值≤12 字、末句翻面
                        <br />
                        <b style={{ color: theme.node.muted }}>从灵感写</b> 一句话写成完整可拍母稿
                        <br />
                        <br />
                        除「诊断」和「体检」外，其余动作都先给你看 diff，点「采纳」才写回剧本。
                        <br />
                        诊断出问题不用你自己改：点报告下方「按这份诊断修稿」，它照报告逐条改，改完仍出 diff 等你确认。
                    </div>
                ) : null}
            </div>
        </div>
    );
}
