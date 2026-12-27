import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { canvasThemes } from "@/lib/canvas-theme";
import { autoFixMechanical, checkDirectorGate, loadDirectorManifest, repairDirectorText, runDirectorChat, runDirectorStep, type DirectorChatMessage, type DirectorManifest, type GateResult } from "@/lib/studio/director-flow";
import type { AiConfig } from "@/stores/use-config-store";
import type { StudioData } from "@/types/studio";

/** 编剧终稿判据：SKILL 规定 Stage 3 唯一终稿标题带【…MASTER_SCRIPT…】；中间回复（提问/梗概/纯台词）不得出现 */
function isMasterScript(text: string): boolean {
    return text.length >= 400 && /^\s*[#>*\s]{0,8}【[^】\n]*MASTER_SCRIPT[^】\n]*】/m.test(text);
}

type FlowState = NonNullable<StudioData["directorFlow"]>;

type Props = {
    config: AiConfig;
    theme: (typeof canvasThemes)[keyof typeof canvasThemes];
    script: string;
    flowState?: FlowState;
    onFlowState?: (next: FlowState) => void;
    /** 本页签装载的 SKILL 步骤，顺序来自 manifest */
    steps: string[];
    showPresets?: boolean;
    onApplyScript?: (text: string) => void;
    onApplyAssets?: (text: string) => string;
    onGenerateAssets?: () => Promise<string>;
    onImportSegments?: () => void;
    /** 单框模式：不渲染输入/输出双框，直接以页面剧本框为输入，执行结果写回该框 */
    singleBox?: boolean;
    /** 只留本步输出框：隐藏承接上一步的输入框，执行时仍自动取上一步结果或剧本 */
    hideInput?: boolean;
    /** 追加到本步输入的权威上下文（如编译步骤的【资产编号表】） */
    roster?: string;
    height?: number | string;
};

/**
 * 嵌入原有页签的 SKILL 步骤面板。
 * 不再自带标签条：由顶部页签（编剧·导演 / 资产提取·生成 / 格式编译 / 闸门核对）决定装载哪几个步骤。
 */
export function StudioDirectorFlow({
    config, theme, script, flowState, onFlowState, steps, showPresets,
    onApplyScript, onApplyAssets, onGenerateAssets, onImportSegments, singleBox, hideInput, roster,
    height = "100%",
}: Props) {
    const [manifest, setManifest] = useState<DirectorManifest | null>(null);
    const [error, setError] = useState("");
    const [stream, setStream] = useState("");
    const [busy, setBusy] = useState(false);
    // 编译/提取这类文字步骤模型要跑 30～90 秒才回：显示已等待秒数，点了能看到在跑、不是没反应
    const [elapsed, setElapsed] = useState(0);
    // 「1.5 定稿」编辑框草稿：只有点保存才落盘，避免边打字边整份持久化
    const [reviewDraft, setReviewDraft] = useState("");
    // 「1 编剧」共创回复框草稿（同样不逐字落盘）
    const [replyDraft, setReplyDraft] = useState("");
    const chatListRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (!busy) {
            setElapsed(0);
            return;
        }
        const started = Date.now();
        setElapsed(0);
        const timer = window.setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [busy]);

    useEffect(() => {
        loadDirectorManifest().then(setManifest).catch((e) => setError(e instanceof Error ? e.message : String(e)));
    }, []);

    const presetId = flowState?.presetId || "general";
    const activeStepId = steps.includes(flowState?.stepId || "") ? flowState!.stepId : (steps[0] || "");
    const outputs = flowState?.outputs || {};
    const manual = flowState?.manual || {};
    const note = flowState?.note || "";
    const chat: DirectorChatMessage[] = flowState?.chat || [];

    const priorFor = useCallback((id: string) => {
        if (!manifest) return "";
        const idx = manifest.steps.findIndex((s) => s.id === id);
        const prior = manifest.steps.slice(0, idx).filter((s) => s.mode !== "generate");
        // 定稿后导演/编译只读定稿那份，不再把编剧初稿重复拼进去
        const locked = Boolean(outputs.review) && prior.some((s) => s.id === "review");
        return prior
            .filter((s) => !(locked && s.id === "script"))
            .map((s) => outputs[s.id])
            .filter(Boolean)
            .join("\n\n");
    }, [manifest, outputs]);

    /** 显示与执行同源：手工改写优先 → 上一步输出 → 剧本正文 */
    const input = flowState?.input ?? (priorFor(activeStepId || "") || script);

    // input 只在用户手工改写输入框时才落盘；保持未设就让输入自动跟随正文/上一步结果
    const patch = useCallback((next: Partial<FlowState>) => {
        onFlowState?.({
            stepId: activeStepId,
            presetId,
            input: hideInput ? undefined : flowState?.input,
            outputs,
            manual,
            note,
            chat,
            ...next,
        });
    }, [onFlowState, activeStepId, presetId, flowState?.input, hideInput, outputs, manual, note, chat]);

    const preset = useMemo(() => manifest?.presets.find((p) => p.id === presetId) || manifest?.presets[0], [manifest, presetId]);
    const step = useMemo(() => manifest?.steps.find((s) => s.id === activeStepId) || manifest?.steps[0], [manifest, activeStepId]);
    const output = step ? outputs[step.id] || "" : "";
    const isGate = Boolean(step?.gate);
    const gateSource = outputs.compile || outputs.assets || outputs.direct || input;
    const gateResults: GateResult[] = useMemo(() => (manifest && isGate ? checkDirectorGate(manifest, gateSource, manual) : []), [manifest, isGate, gateSource, manual]);

    // 1.5 定稿：人工可编辑步骤，不调模型。切到本步时把草稿同步成当前可用稿（已定稿 > 编剧输出 > 正文框）
    const isReview = step?.mode === "review";
    const reviewBase = outputs.review ?? outputs.script ?? script;
    useEffect(() => {
        setReviewDraft(reviewBase);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeStepId]);

    // 1 编剧：多轮共创（提问 / 梗概 / 纯台词各自停住等用户回复，只有终稿写正文）
    const isChat = step?.mode === "chat";
    const lastAssistant = [...chat].reverse().find((m) => m.role === "assistant");
    useEffect(() => {
        const el = chatListRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [chat.length, busy, stream]);

    const border = `1px solid ${theme.node.stroke}`;
    const buttonBase = {
        height: 28,
        padding: "0 10px",
        borderRadius: 8,
        border,
        background: "transparent",
        color: theme.node.muted,
        fontSize: 12,
        cursor: "pointer",
    } as const;

    const run = useCallback(async (targetId?: string) => {
        if (!manifest || !preset || busy) return;
        const id = (targetId && steps.includes(targetId) ? targetId : activeStepId) || "";
        const target = manifest.steps.find((s) => s.id === id);
        if (!target || target.gate || target.mode === "review") return;
        setBusy(true);
        setStream("");
        setError("");
        try {
            if (target.mode === "generate") {
                const result = onGenerateAssets ? await onGenerateAssets() : "未配置资产生成回调";
                patch({ stepId: id, note: result, outputs: { ...outputs, [id]: result } });
                return;
            }
            const baseSource = (singleBox ? script : hideInput ? priorFor(id) || script : flowState?.input ?? (priorFor(id) || script)).trim();
            // 编译步骤必须看到已建设定卡的真实编号表，否则会把没卡的角色/场景号写混
            const source = id === "compile" && roster?.trim() ? `${baseSource}\n\n${roster.trim()}` : baseSource;
            const text = await runDirectorStep(config, manifest, target, preset, source, (delta) => setStream(delta));
            const nextOutputs = { ...outputs, [id]: text };
            // 重出编剧稿 = 换稿：上一次的定稿锁定作废，否则导演还会读旧定稿
            if (id === "script" && nextOutputs.review) delete nextOutputs.review;
            patch({ stepId: id, note: id === "script" && outputs.review ? "已重出编剧稿，上一次的「1.5 定稿」已作废，需重新定稿" : "", outputs: nextOutputs });
            if (onApplyScript && (singleBox || id === manifest.steps[0].id)) onApplyScript(text);
            if (target.mode === "assets" && onApplyAssets) patch({ note: onApplyAssets(text), outputs: nextOutputs });
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setStream("");
            setBusy(false);
        }
    }, [manifest, preset, busy, steps, activeStepId, flowState?.input, script, singleBox, hideInput, roster, priorFor, config, onApplyScript, onApplyAssets, onGenerateAssets, patch, outputs]);

    /** 1.5 定稿：把编辑框内容写回剧本正文并锁定为导演输入；内容有改动时清掉基于旧稿生成的导演/编译产物 */
    const applyReview = useCallback(() => {
        if (!isReview) return;
        const text = reviewDraft.trim();
        if (!text) {
            setError("定稿内容为空：先点「1 编剧」生成，或把完整剧本粘贴进定稿框，再保存");
            return;
        }
        setError("");
        const changed = text !== reviewBase.trim();
        const nextOutputs: Record<string, string> = { ...outputs, review: text };
        const cleared: string[] = [];
        if (changed) {
            if (nextOutputs.direct) {
                delete nextOutputs.direct;
                cleared.push("2 导演");
            }
            if (nextOutputs.compile) {
                delete nextOutputs.compile;
                cleared.push("5 格式编译");
            }
        }
        const note = changed
            ? `已定稿（${text.length} 字）并写回剧本正文${cleared.length ? `；旧稿生成的 ${cleared.join("、")} 已清掉，请重出` : ""}；导演与后续步骤按这份执行`
            : `定稿与当前稿一致（${text.length} 字），已写回剧本正文；导演与后续步骤按这份执行`;
        setReviewDraft(text);
        patch({ stepId: activeStepId, outputs: nextOutputs, note });
        onApplyScript?.(text);
    }, [isReview, reviewDraft, reviewBase, outputs, activeStepId, patch, onApplyScript]);

    /** 1 编剧 · 三阶共创：opening=true 用正文框内容开第 1 轮（先提问）；否则把回复接在对话后面续推到下一阶 */
    const sendChat = useCallback(async (raw: string, opening: boolean) => {
        if (busy) return;
        if (!manifest || !preset || !step || step.mode !== "chat") {
            setError("流程清单还没加载好（或本步不是共创模式），请稍等一秒再点；还不行就强刷页面");
            return;
        }
        const text = raw.trim();
        if (!text) {
            setError(
                opening
                    ? "还没有大纲：请先在下方的「剧本正文」框里写下大纲或贴入剧本，或直接写进下面的回复框，再点「开始共创（先提问）」"
                    : "回复内容为空：先在下方回复框写你的选择或意见（例：1A 2B，时长 45 秒）",
            );
            if (opening) document.getElementById("studio-script-input")?.focus();
            return;
        }
        setBusy(true);
        setStream("");
        setError("");
        const history: DirectorChatMessage[] = opening
            ? [{ role: "user", content: `【本步输入】\n${text}\n\n请按上面的判据执行「1 编剧」：这是第 1 轮，只做 Phase 0 破题提问——按 SKILL 第二轨用 A/B/C 纯文本选项提 2–4 题，输出完问题就立刻停住等我回复；这一轮不要写梗概或剧本。` }]
            : [...chat, { role: "user", content: text }];
        // 开新一轮共创 = 换稿：上一稿在流程里生成的产物一起清掉（与手改正文同规则），请求成功才落盘
        const baseOutputs: Record<string, string> = opening ? {} : outputs;
        const baseManual: Record<string, boolean> = opening ? {} : manual;
        try {
            const out = (await runDirectorChat(config, manifest, step, preset, history, (delta) => setStream(delta))).trim();
            if (!out) throw new Error("模型没有返回内容，请再发一次");
            const nextChat: DirectorChatMessage[] = [...history, { role: "assistant", content: out }];
            if (isMasterScript(out)) {
                const nextOutputs: Record<string, string> = { ...baseOutputs, script: out };
                const cleared: string[] = [];
                if (nextOutputs.review) {
                    delete nextOutputs.review;
                    cleared.push("1.5 定稿");
                }
                // 终稿内容与上一版不同 = 换稿：旧的导演 / 编译是照旧稿写的，一并作废
                if (baseOutputs.script && baseOutputs.script !== out) {
                    for (const [key, label] of [["direct", "2 导演"], ["compile", "5 格式编译"]] as const) {
                        if (nextOutputs[key]) {
                            delete nextOutputs[key];
                            cleared.push(label);
                        }
                    }
                }
                patch({ chat: nextChat, outputs: nextOutputs, manual: baseManual, note: `已出【MASTER_SCRIPT】终稿（${out.length} 字）并写入剧本正文${cleared.length ? `；旧稿的 ${cleared.join("、")} 已作废，需重出` : ""}；可继续回复修改，或直接点「2 导演」` });
                onApplyScript?.(out);
            } else {
                patch({ chat: nextChat, outputs: baseOutputs, manual: baseManual, note: "已停住等你回复：在下方回复框作答后点「回复并继续」" });
            }
            setReplyDraft("");
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setStream("");
            setBusy(false);
        }
    }, [manifest, preset, step, busy, chat, outputs, manual, patch, onApplyScript, config]);

    /** 兜底：任意一条编剧回复都可手动采用为剧本正文（模型偶尔漏写【MASTER_SCRIPT】标题时用） */
    const adoptLastAssistant = useCallback(() => {
        if (!lastAssistant) return;
        const nextOutputs: Record<string, string> = { ...outputs, script: lastAssistant.content };
        if (nextOutputs.review) delete nextOutputs.review;
        patch({ outputs: nextOutputs, note: `已把最近一条编剧回复采用为剧本正文（${lastAssistant.content.length} 字）；若它是提问/中间稿，请到「1.5 定稿」改好再给导演` });
        onApplyScript?.(lastAssistant.content);
    }, [lastAssistant, outputs, patch, onApplyScript]);

    const restartChat = useCallback(() => {
        if (chat.length > 1 && !window.confirm(`清空当前编剧对话（${chat.length} 条）？正文框内容与已有输出保留。`)) return;
        patch({ chat: [], manual: manual, note: "已清空编剧对话，可重新开始共创（点「开始共创」会以正文框当前内容为大纲）" });
    }, [chat.length, manual, patch]);

    /** 闸门修复结果统一覆盖回编译稿（闸门核对读的就是 outputs.compile） */
    const applyGateFixed = useCallback((nextText: string, noteMsg: string) => {
        patch({ outputs: { ...outputs, compile: nextText }, note: noteMsg });
    }, [outputs, patch]);

    const mechanicalFix = useCallback(() => {
        if (!isGate || !gateSource || busy) return;
        const fixed = autoFixMechanical(gateSource);
        setError("");
        if (fixed === gateSource) {
            setError("台词标点已经合规，没有可机械修正的内容；剩余项属于语义问题，请用「AI 自动返修」或手工改原文");
            return;
        }
        applyGateFixed(fixed, "已机械修正台词标点（[Chinese] 标签 / 问号感叹号半角点 → 全角句号 / 句末句号），未通过的语义项请再点「AI 自动返修」");
    }, [isGate, gateSource, busy, applyGateFixed]);

    const aiRepair = useCallback(async () => {
        if (!manifest || !isGate || !gateSource || busy) return;
        const fails = gateResults.filter((g) => g.kind === "check" && !g.ok);
        if (!fails.length) return;
        setBusy(true);
        setStream("");
        setError("");
        try {
            const text = await repairDirectorText(config, manifest, gateSource, gateResults, (delta) => setStream(delta));
            if (!text.trim()) throw new Error("返修模型没有返回内容，请重试或手工修改");
            applyGateFixed(text.trim(), `AI 已按 ${fails.length} 项未通过项返修并覆盖编译稿，请复核下方闸门`);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setStream("");
            setBusy(false);
        }
    }, [manifest, isGate, gateSource, busy, gateResults, config, applyGateFixed]);

    if (error && !manifest) return <div style={{ padding: 20, color: theme.node.text, fontSize: 13 }}>流程加载失败：{error}</div>;
    if (!manifest || !step || !preset) return <div style={{ padding: 20, color: theme.node.muted, fontSize: 13 }}>正在装载 SKILL 流程…</div>;

    return (
        <div style={{ height, display: "flex", flexDirection: "column", minHeight: 0, padding: 12, gap: 8, overflow: "hidden" }}>
            {showPresets ? (
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", flex: "none" }}>
                    <span style={{ fontSize: 11, color: theme.node.faint }}>题材预设</span>
                    {manifest.presets.map((p) => (
                        <button
                            key={p.id}
                            type="button"
                            title={p.hint}
                            onClick={() => patch({ presetId: p.id })}
                            style={{
                                ...buttonBase,
                                border: p.id === preset.id ? `1px solid ${theme.node.activeStroke}` : buttonBase.border,
                                background: p.id === preset.id ? theme.node.fill : "transparent",
                                color: p.id === preset.id ? theme.node.text : theme.node.muted,
                            }}
                        >
                            {p.label}
                        </button>
                    ))}
                    <span style={{ fontSize: 11, color: theme.node.faint, marginLeft: 6 }}>{preset.hint}</span>
                </div>
            ) : null}

            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", flex: "none" }}>
                {steps.length > 1 ? steps.map((id) => {
                    const s = manifest.steps.find((item) => item.id === id);
                    if (!s) return null;
                    const active = s.id === step.id;
                    return (
                        <button
                            key={s.id}
                            type="button"
                            title={s.hint}
                            onClick={() => patch({ stepId: s.id })}
                            style={{
                                ...buttonBase,
                                border: active ? `1px solid ${theme.node.activeStroke}` : buttonBase.border,
                                background: active ? theme.node.fill : "transparent",
                                color: active ? theme.node.text : theme.node.muted,
                            }}
                        >
                            {s.label}{outputs[s.id] ? (s.mode === "review" ? " · 已定稿" : s.mode === "chat" ? " · 已出终稿" : " · 已生成") : s.mode === "chat" && chat.length ? " · 共创中" : ""}
                        </button>
                    );
                }) : null}
                {isGate ? (
                    <span style={{ fontSize: 11, color: theme.node.faint, marginLeft: 4 }}>闸门自动核对，无需执行</span>
                ) : isChat ? (
                    chat.length ? (
                        <button
                            type="button"
                            onClick={restartChat}
                            disabled={busy}
                            title="清空当前编剧对话，从正文框里的大纲重新开始三阶共创"
                            style={{ ...buttonBase, marginLeft: "auto" }}
                        >
                            重新开始共创
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={() => void sendChat(script.trim() || replyDraft, true)}
                            disabled={busy}
                            title="以下方剧本正文框当前内容（正文框空时取回复框里写的大纲）为输入开始第 1 轮：主笔编剧先提 2–4 个问题并停住等你回复"
                            style={{ ...buttonBase, marginLeft: "auto", border: `1px solid ${theme.node.activeStroke}`, color: theme.node.text, opacity: busy ? 0.6 : 1 }}
                        >
                            {busy ? `正在生成… 已等待 ${elapsed} 秒` : "开始共创（先提问）"}
                        </button>
                    )
                ) : isReview ? (
                    <>
                        <button
                            type="button"
                            onClick={() => setReviewDraft(reviewBase)}
                            title="丢掉定稿框里未保存的改动，重新载入当前可用稿（已定稿 > 编剧输出 > 正文框）"
                            style={{ ...buttonBase, marginLeft: "auto" }}
                        >
                            载入当前稿
                        </button>
                        <button
                            type="button"
                            onClick={applyReview}
                            title="把定稿框内容写回剧本正文并锁定：导演与后续步骤只读这份；改动过会清掉旧的导演/编译产物"
                            style={{ ...buttonBase, border: `1px solid ${theme.node.activeStroke}`, color: theme.node.text }}
                        >
                            保存定稿并写回正文
                        </button>
                    </>
                ) : (
                    <button
                        type="button"
                        onClick={() => void run()}
                        disabled={busy || (step.mode === "generate" && !onGenerateAssets)}
                        style={{ ...buttonBase, marginLeft: "auto", border: `1px solid ${theme.node.activeStroke}`, color: theme.node.text }}
                    >
                        {busy ? (step.mode === "generate" ? "生成中…" : `正在生成… 已等待 ${elapsed} 秒`) : step.mode === "generate" ? "生成全部资产图" : `执行「${step.label}」`}
                    </button>
                )}
                {onImportSegments && outputs.compile ? (
                    <button
                        type="button"
                        onClick={onImportSegments}
                        title="按 ===== SEGMENT N ===== 把编译好的分段提示词灌进段列表，随后可在「送画布 · 生视频」逐段送画布或直出视频"
                        style={{ ...buttonBase, marginLeft: isGate ? "auto" : 0, border: "1px solid #34d399", color: "#34d399" }}
                    >
                        导入到段 → 送画布/生视频
                    </button>
                ) : null}
            </div>

            {isChat && error ? <div style={{ flex: "none", fontSize: 12, color: "#f87171", padding: "6px 10px", borderRadius: 8, background: theme.node.fill }}>{error}</div> : null}

            {singleBox ? <div style={{ fontSize: 11, color: theme.node.faint, flex: "none" }}>{step.hint}</div> : null}

            {isChat ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: "none" }}>
                    <div ref={chatListRef} style={{ height: 230, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, padding: "8px 10px", borderRadius: 8, border, background: theme.node.fill }}>
                        {!chat.length && !busy ? (
                            <span style={{ fontSize: 12, color: script.trim() ? theme.node.faint : "#fbbf24", lineHeight: 1.7 }}>
                                {script.trim()
                                    ? `还没有对话。点右上「开始共创（先提问）」：以下方剧本正文框当前内容（${script.length} 字）为大纲 / 原稿，主笔编剧先提 2–4 个问题并停住等你回复；你回复后再逐阶推进——梗概 → 纯台词 → 全量导演版剧本，每一阶都由你确认才往下走。终稿出现【MASTER_SCRIPT】标题时自动写入剧本正文。`
                                    : "剧本正文框现在是空的（0 字）：请先在下方的「剧本正文」框写下大纲或贴入剧本（也可以直接写进下面的回复框），再点右上「开始共创（先提问）」。"}
                            </span>
                        ) : null}
                        {chat.map((m, i) => (
                            <div
                                key={i}
                                style={{
                                    alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                                    maxWidth: "94%",
                                    padding: "6px 9px",
                                    borderRadius: 8,
                                    border: m.role === "user" ? border : "none",
                                    background: m.role === "user" ? theme.node.panel : "transparent",
                                    fontSize: 12,
                                    lineHeight: 1.65,
                                    color: m.role === "user" ? theme.node.muted : theme.node.text,
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-word",
                                }}
                            >
                                <span style={{ display: "block", fontSize: 10, color: theme.node.faint, marginBottom: 2 }}>{m.role === "user" ? "我" : "主笔编剧"}</span>
                                {m.content}
                            </div>
                        ))}
                        {busy ? (
                            <div style={{ alignSelf: "flex-start", maxWidth: "94%", fontSize: 12, lineHeight: 1.65, color: theme.node.faint, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                                <span style={{ display: "block", fontSize: 10, color: theme.node.faint, marginBottom: 2 }}>主笔编剧 · 正在写（已等待 {elapsed} 秒）</span>
                                {stream}
                            </div>
                        ) : null}
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "stretch" }}>
                        <textarea
                            value={replyDraft}
                            onChange={(e) => setReplyDraft(e.target.value)}
                            placeholder={chat.length ? "回复主笔编剧（例：1A 2B，时长 45 秒，结局要反杀），回车换行，点右侧发送…" : "还没开始共创：也可以把大纲 / 想法直接写在这里，再点右侧按钮开始第 1 轮（主笔编剧先提问并停住）"}
                            onKeyDown={(e) => {
                                // Ctrl/Cmd+Enter 发送，普通回车留给换行
                                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                                    e.preventDefault();
                                    void sendChat(chat.length ? replyDraft : replyDraft || script, chat.length === 0);
                                }
                            }}
                            style={{ flex: 1, height: 52, resize: "vertical", padding: "8px 10px", borderRadius: 8, border, background: theme.node.panel, color: theme.node.text, fontSize: 12, lineHeight: 1.5, outline: "none", fontFamily: "inherit" }}
                        />
                        <button
                            type="button"
                            onClick={() => (chat.length ? void sendChat(replyDraft, false) : void sendChat(replyDraft || script, true))}
                            disabled={busy || (chat.length ? !replyDraft.trim() : !(replyDraft.trim() || script.trim()))}
                            title={chat.length ? "把回复接在对话后面发给主笔编剧，推进到下一个确认点" : "对话还没开始：以回复框或正文框内容开始第 1 轮共创（先提问并停住）"}
                            style={{ ...buttonBase, border: "1px solid #34d399", color: "#34d399", opacity: busy ? 0.6 : 1 }}
                        >
                            {busy ? "生成中…" : chat.length ? "回复并继续" : "开始共创"}
                        </button>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11, color: theme.node.faint }}>
                        <button
                            type="button"
                            onClick={() => void sendChat("不用分步确认了，直接按判据一次输出 Stage 3【全量导演版完整剧本 / MASTER_SCRIPT】。", false)}
                            disabled={busy || !chat.length}
                            title="跳过剩下的确认点，让主笔编剧一次写出全量导演版终稿"
                            style={{ ...buttonBase, height: 24 }}
                        >
                            跳过确认，直接出终稿
                        </button>
                        <button type="button" onClick={adoptLastAssistant} disabled={busy || !lastAssistant} title="把最近一条编剧回复当作剧本正文并锁定给导演（模型漏写 MASTER_SCRIPT 标题时兜底）" style={{ ...buttonBase, height: 24 }}>
                            把最近回复用为正文
                        </button>
                        <span>{chat.length ? `共 ${chat.length} 条${outputs.script ? ` · 正文已是终稿（${outputs.script.length} 字）` : ""}` : ""}</span>
                    </div>
                </div>
            ) : null}

            {isReview ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: "none" }}>
                    <textarea
                        value={reviewDraft}
                        onChange={(e) => setReviewDraft(e.target.value)}
                        placeholder="还没有编剧稿：先点「1 编剧」生成，或把你的完整剧本（带场次 / 台词 / 动作）直接粘贴到这里，再点右上方「保存定稿并写回正文」。"
                        style={{ height: 300, minHeight: 140, resize: "vertical", padding: "10px 12px", borderRadius: 8, border, background: theme.node.panel, color: theme.node.text, fontSize: 12, lineHeight: 1.7, outline: "none", fontFamily: "inherit" }}
                    />
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 11, color: theme.node.faint }}>
                        <span>定稿框 {reviewDraft.length} 字 · 剧本正文 {script.length} 字</span>
                        <span>{outputs.review ? "已定稿：导演与后续步骤读这份定稿；继续改定稿后要再点一次保存" : "尚未定稿：导演读的是编剧输出或正文框内容"}</span>
                    </div>
                </div>
            ) : null}

            {!isGate && !singleBox && step.mode !== "generate" && busy ? (
                <div style={{ flex: "none", fontSize: 12, color: theme.node.muted, padding: "6px 10px", borderRadius: 8, background: theme.node.fill }}>
                    正在调用文本模型生成「{step.label}」正文…已等待 {elapsed} 秒（通常 30～90 秒，完成后结果显示在下方）
                </div>
            ) : null}
            {!isGate && !singleBox && step.mode !== "generate" && !busy && output ? (
                <div
                    title="本步输出正文"
                    style={{ flex: "none", maxHeight: 110, overflowY: "auto", padding: "8px 10px", borderRadius: 8, border, background: theme.node.fill, color: theme.node.text, fontSize: 12, lineHeight: 1.5, whiteSpace: "pre-wrap", wordBreak: "break-word" }}
                >
                    {output}
                </div>
            ) : null}
            {!isGate && !singleBox && step.mode !== "generate" && !busy && !output && !error ? (
                <div style={{ flex: "none", fontSize: 11, color: theme.node.faint }}>尚未执行：点右上方「执行「{step.label}」」生成正文</div>
            ) : null}

            {error && !isChat ? <div style={{ flex: "none", fontSize: 12, color: "#f87171", padding: "6px 10px", borderRadius: 8, background: theme.node.fill }}>{error}</div> : null}
            {note ? <div style={{ fontSize: 12, color: "#34d399", padding: "6px 10px", borderRadius: 8, background: theme.node.fill }}>{note}</div> : null}

            {!singleBox && isGate ? (
                <div style={{ flex: 1, overflowY: "auto", padding: 10, borderRadius: 8, border, display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ fontSize: 11, color: theme.node.faint }}>
                        {gateResults.filter((g) => g.ok).length} / {gateResults.length} 项通过 · 核对来源 format-h3-six-section/H3 提示词模版.txt
                        {gateResults.some((g) => g.kind === "check" && !g.ok) ? (
                            <span style={{ display: "block", color: "#f87171" }}>
                                机械项未通过 {gateResults.filter((g) => g.kind === "check" && !g.ok).length} 项——逐条位置、原文与改法见下方红字明细；可直接点下方按钮自动修，不必手改
                            </span>
                        ) : null}
                    </div>
                    {gateSource && gateResults.some((g) => g.kind === "check" && !g.ok) ? (
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <button
                                type="button"
                                onClick={mechanicalFix}
                                disabled={busy}
                                title="只做确定性归一：台词补 [Chinese]、问号/感叹号/半角点 → 全角句号、句末补句号；不改文字、不改镜号"
                                style={{ ...buttonBase, border: `1px solid ${theme.node.activeStroke}`, color: theme.node.text }}
                            >
                                一键机械修正（标点）
                            </button>
                            <button
                                type="button"
                                onClick={() => void aiRepair()}
                                disabled={busy}
                                title="把未通过项逐条交给编译模型返修：拆镜解决叠话、把否定词改成正面描述；其余内容逐字保留"
                                style={{ ...buttonBase, border: "1px solid #f59e0b", color: "#fbbf24" }}
                            >
                                {busy ? "AI 返修中…" : "AI 自动返修未通过项"}
                            </button>
                            <span style={{ fontSize: 11, color: theme.node.faint }}>修完自动覆盖回编译稿，再复核本页</span>
                        </div>
                    ) : null}
                    {busy && stream ? (
                        <div style={{ fontSize: 11, color: theme.node.muted, maxHeight: 90, overflowY: "auto", whiteSpace: "pre-wrap", padding: "4px 8px", borderRadius: 6, background: theme.node.fill }}>
                            {stream.slice(-400)}
                        </div>
                    ) : null}
                    {gateResults.map((g) => {
                        const fail = g.kind === "check" && !g.ok;
                        return (
                            <div
                                key={g.id}
                                style={{
                                    display: "flex",
                                    alignItems: "flex-start",
                                    gap: 8,
                                    fontSize: 12,
                                    color: theme.node.text,
                                    lineHeight: 1.5,
                                    padding: "4px 8px",
                                    ...(fail ? { borderLeft: "2px solid #f87171", background: "rgba(248,113,113,0.07)", borderRadius: 4 } : {}),
                                }}
                            >
                                {g.kind === "manual" ? (
                                    <input
                                        type="checkbox"
                                        checked={g.ok}
                                        style={{ marginTop: 3 }}
                                        onChange={(e) => patch({ manual: { ...manual, [g.id]: e.target.checked } })}
                                    />
                                ) : (
                                    <span style={{ flex: "none", width: 14, textAlign: "center", marginTop: 1, color: g.ok ? "#34d399" : "#f87171", fontWeight: 700 }}>{g.ok ? "✓" : "✗"}</span>
                                )}
                                <span style={{ minWidth: 0 }}>
                                    <span style={{ color: fail ? "#f87171" : theme.node.text, fontWeight: fail ? 600 : undefined }}>{g.label}</span>
                                    <span style={{ display: "block", fontSize: 11, color: g.ok ? theme.node.faint : "#fca5a5", whiteSpace: "pre-line", wordBreak: "break-word" }}>{g.detail}</span>
                                </span>
                            </div>
                        );
                    })}
                    <div style={{ fontSize: 11, color: theme.node.faint, marginTop: "auto" }}>机械项自动判定；收束定格与段间对账需人工确认。</div>
                </div>
            ) : null}
        </div>
    );
}
