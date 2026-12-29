import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nanoid } from "nanoid";

import { canvasThemes } from "@/lib/canvas-theme";
import {
    addClosing,
    boardSegment,
    carryOverIssues,
    checkPrompt,
    closingFrameIssues,
    diagnoseIssue,
    planSegments,
    repairBoard,
    sceneAnchors,
    shotsFromPlan,
    SEGMENT_SECONDS,
    tailOf,
    writeSegment,
} from "@/lib/studio/storyboard";
import { boardCutKind, checkBoard } from "@/lib/studio/studio-board";
import { auditStoryboard, type StudioAuditReport } from "@/lib/studio/studio-audit";
import { StudioParamMatrix } from "@/components/studio/studio-param-matrix";
import type { ParamSnapshot } from "@/lib/studio/param-matrix";
import { generateShotVideo } from "@/lib/studio/studio-direct-video";
import { shotVoiceKeys } from "@/lib/studio/studio-roster";
import { orderedShotEntities } from "@/lib/studio/studio-to-canvas";
import { SEGMENT_OUTPUT_SECONDS } from "@/lib/studio/director-flow";
import { resolveMediaUrl } from "@/services/file-storage";
import { resolveImageUrl } from "@/services/image-storage";
import { flushCanvasPersistence } from "@/stores/canvas/use-canvas-store";
import { modelOptionLabel, selectableModelsByCapability, type AiConfig } from "@/stores/use-config-store";
import type { StudioEntity, StudioScene, StudioShot, StudioVideoOverrides } from "@/types/studio";
import { CanvasVideoSettingsPopover } from "@/components/canvas/canvas-video-settings-popover";

/** 参考图缩略图：直出/送画布时实际会挂的每张图（按 <Picture N> 号序），缺图显示占位 */
function RefThumb({ entity, index, theme }: { entity: StudioEntity; index: number; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    const [url, setUrl] = useState("");
    useEffect(() => {
        let alive = true;
        setUrl("");
        if (!entity.coverImage) return;
        resolveImageUrl(entity.coverImage)
            .then((value) => {
                if (alive) setUrl(value);
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, [entity.coverImage]);
    return (
        <span
            title={`<Picture ${index + 1}> ${entity.name}${entity.coverImage ? "" : "（缺图）"}`}
            style={{
                position: "relative",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 34,
                height: 34,
                borderRadius: 6,
                overflow: "hidden",
                border: entity.coverImage ? `1px solid ${theme.node.stroke}` : "1px solid #f59e0b",
                background: theme.node.fill,
                color: "#f59e0b",
                fontSize: 10,
                flexShrink: 0,
            }}
        >
            {url ? (
                <img src={url} alt={entity.name} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
            ) : entity.coverImage ? (
                "…"
            ) : (
                "缺图"
            )}
            <span
                style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    padding: "0 3px",
                    fontSize: 9,
                    lineHeight: "12px",
                    background: "rgba(0,0,0,0.6)",
                    color: "#fff",
                    borderBottomRightRadius: 4,
                }}
            >
                {index + 1}
            </span>
        </span>
    );
}

/** 出片中的实时采样预览帧（网关代理 ComfyUI preview）；没有预览或取不到就不显示 */
function LivePreview({ src, theme }: { src: string; theme: (typeof canvasThemes)[keyof typeof canvasThemes] }) {
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        setFailed(false);
    }, [src]);
    if (failed) return null;
    return (
        <img
            src={src}
            alt="出片实时预览"
            onError={() => setFailed(true)}
            title="采样实时预览帧（ComfyUI 每出新一帧就换）"
            style={{ maxWidth: 240, maxHeight: 135, borderRadius: 6, border: `1px solid ${theme.node.stroke}`, objectFit: "contain", background: "#000", display: "block" }}
        />
    );
}

/** 单段视频生成的实时状态（排队 / 出片中进度+预览 / 失败原因）；成片仍落在 shot.videoUrl */
type VideoGenState = {
    status: "queued" | "running" | "failed";
    percent: number;
    detail: string;
    error?: string;
    preview?: string;
};

/** 入口阶段：同一条流水线按新包流程切成四段，各段只显示本阶段要用的工具 */
export type StudioStage = "plan" | "shots" | "gate" | "output";

const STAGE_HINT: Record<StudioStage, string> = {
    plan: "故事链 · 拆段（A0–A2）：把剧本按动作单元切成段，一段 = 一条提示词。先在「剧本·改编」把戏写好，再回来拆段。",
    shots: "排镜 · 出词（A3–A14）：排镜定机位/景别/镜数/切点，出词把分镜表编译成六段式。世界坐标、空间、动线、动作链、表情链、接触、光、镜头、时间、声音都在这一步落位。先排镜，再出词。",
    gate: "闸门核对（A16）：逐段看判据缺陷清单；不过的用「一键纠错」退回一层修，只退一层。",
    output: "生成 · 收束（A17–A18）：直出视频或送画布组接。素材只能多不能少，剩下的在画布里剪。",
};

type Props = {
    stage?: StudioStage;
    /** 新 SKILL 流程已接管排镜/出词时，隐藏旧的一排镜/出词按钮，只保留段列表与正文编辑 */
    hideLegacyShotsTools?: boolean;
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
    /** 本项目选中的视频工作流（模型选项值），留空跟配置走 */
    videoModel?: string;
    /** 视频参数覆盖 */
    videoOverrides?: StudioVideoOverrides;
    /** 节点参数覆盖（h3_context 衔接、采样步数等），键形如 "503.h3_context" */
    videoParams?: Record<string, unknown>;
    onVideoModelChange?: (value: string | undefined) => void;
    onVideoOverridesChange?: (patch: Partial<StudioVideoOverrides>) => void;
    onVideoParamsChange?: (patch: Record<string, unknown>) => void;
};

/**
 * 这一段在全剧里的续接关系。
 * 同一场 = 同一个空间、同一套光位与站位，latent 才接得上；换场必须重新起头，
 * 硬接上一场的 latent 只会把上一场的墙、灯、机位习惯带进新场景。
 */
function neighborChain(list: StudioShot[], shot: StudioShot): { kind: "head" | "cont" | "cut" | "same"; prev: StudioShot | null } {
    const index = list.findIndex((item) => item.id === shot.id);
    const prev = index > 0 ? list[index - 1] : null;
    if (!prev) return { kind: "head", prev: null };
    // 段界以分镜表那行为准：续接＝接上一镜 latent；换场硬切／同场硬切都不接。
    // 同场硬切在同空间里跳机位或跳时间，靠「场次相同」会误判成续接。
    // 新流程导入的编译稿没有分镜表，段界看导入时自动判定的 cutKind（续接 / 硬切）
    const cut = boardCutKind(shot.board) ?? shot.cutKind ?? null;
    if (cut === "continue") return { kind: "cont", prev };
    if (cut === "same") return { kind: "same", prev };
    if (cut === "cut") return { kind: "cut", prev };
    return { kind: (prev.sceneIndex ?? 1) === (shot.sceneIndex ?? 1) ? "cont" : "cut", prev };
}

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

export function StudioStoryboard({ stage = "shots", hideLegacyShotsTools, shots, scenes, entities, script, style, config, theme, onChange, onOpenEntities, onSendToCanvas, videoModel, videoOverrides, videoParams, onVideoModelChange, onVideoOverridesChange, onVideoParamsChange }: Props) {
    const [planning, setPlanning] = useState(false);
    const [boarding, setBoarding] = useState(false);
    const [repairing, setRepairing] = useState(false);
    /** 批量纠错是否在跑：只用来让按钮在跑完前不被「目标段已清零」抽走 */
    const [repairAllRunning, setRepairAllRunning] = useState(false);
    const [writing, setWriting] = useState(false);
    const [sending, setSending] = useState(false);
    const [generating, setGenerating] = useState(false);
    /** 一键生成所有片段：按段序逐段直出，正在跑时与单段直出互斥 */
    const [batchGenerating, setBatchGenerating] = useState(false);
    /** 各段出片的实时状态：段列表与详情面板据此实时刷新进度，出片结果写回 shot.videoUrl */
    const [videoGen, setVideoGen] = useState<Record<string, VideoGenState>>({});
    /** 视频任务的取消控制器：点「取消生成」立刻中断当前段并让网关停掉 ComfyUI 任务 */
    const genAbortRef = useRef<AbortController | null>(null);
    const [genText, setGenText] = useState("");
    const [videoSrc, setVideoSrc] = useState("");
    /** 已查完本地库的成片键：查完之前显示「读取中」，不闪「没找到」 */
    const [videoCheckedKey, setVideoCheckedKey] = useState("");
    const [activeNo, setActiveNo] = useState("");
    const [selectedId, setSelectedId] = useState("");
    const [note, setNote] = useState("");
    const [error, setError] = useState("");
    const [stream, setStream] = useState("");
    const [editingText, setEditingText] = useState("");
    const [dirty, setDirty] = useState(false);
    const [editingBoard, setEditingBoard] = useState<string | null>(null);
    /** 重拆段时是否先清空旧段（默认追加；勾选后覆盖式重拆） */
    const [replanClear, setReplanClear] = useState(false);
    /** A16/A17/A18 出片归因：症状 → 回退层（新包 31 表） */
    const [diagnoseSymptom, setDiagnoseSymptom] = useState("");
    const [diagnoseText, setDiagnoseText] = useState("");
    const [diagnosing, setDiagnosing] = useState(false);
    /** 只补收束（轻量修补）：正文只缺 Closing freeze 时不整段重出 */
    const [closing, setClosing] = useState(false);
    /** 出片体检报告：按段打分 + 建议，点建议定位到段，修复仍走既有按钮 */
    const [auditReport, setAuditReport] = useState<StudioAuditReport | null>(null);
    /** 参数矩阵面板显隐：存快照、并排对比、采用某一版 */
    const [showParamMatrix, setShowParamMatrix] = useState(false);

    /** 采用参数快照：把扁平参数拆回模型 / overrides / params 三处写回 */
    const adoptParams = useCallback(
        (snapshot: ParamSnapshot) => {
            const flat = snapshot.params || {};
            const overrideKeys = new Set(["vquality", "size", "videoSeconds", "videoMode", "videoGenerateAudio", "videoWatermark", "videoInterpolation", "videoSelfLiftMode", "seed", "seedFixed"]);
            const overridesPatch: Record<string, unknown> = {};
            const paramsPatch: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(flat)) {
                if (key === "model") {
                    onVideoModelChange?.(value || undefined);
                } else if (overrideKeys.has(key)) {
                    overridesPatch[key] = value;
                } else {
                    paramsPatch[key] = value;
                }
            }
            if (Object.keys(overridesPatch).length) onVideoOverridesChange?.({ ...(videoOverrides || {}), ...overridesPatch } as Partial<StudioVideoOverrides>);
            if (Object.keys(paramsPatch).length) onVideoParamsChange?.({ ...(videoParams || {}), ...paramsPatch });
            setNote(`已采用「${snapshot.label}」的参数；重新直出本段即按这一版走`);
            setShowParamMatrix(false);
        },
        [onVideoModelChange, onVideoOverridesChange, onVideoParamsChange, videoOverrides, videoParams],
    );

    const shotsRef = useRef(shots);
    const stopRef = useRef(false);
    const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
    /** 卸载/切页时的兜底写回：正文框与分镜表框里的未保存内容不能跟着组件一起消失 */
    const applyRef = useRef<(id: string, patch: Partial<StudioShot>) => void>(() => undefined);
    /** 这次正在编辑的是哪一段：切段后 state 还没清，兜底写回必须认段号，不能写到新选中的段上 */
    const editOwnerRef = useRef("");
    const liveEditRef = useRef<{ id: string; text: string; board: string | null; dirty: boolean }>({ id: "", text: "", board: null, dirty: false });

    useEffect(() => {
        shotsRef.current = shots;
    }, [shots]);

    const selected = useMemo(() => shots.find((shot) => shot.id === selectedId) || null, [shots, selectedId]);
    /** 选中段的续接关系：同场续上一段 / 换场重新起头 */
    const selectedChain = useMemo(() => (selected ? neighborChain(shots, selected) : null), [shots, selected]);
    /** 当前这段所在场景的陈设清单：判据拿它核「机位有没有落到本场真有的东西上」 */
    const boardAnchors = useMemo(() => {
        const scene = scenes.find((entry) => entry.index === selected?.sceneIndex);
        return sceneAnchors(entities, scene);
    }, [entities, scenes, selected?.sceneIndex]);
    /** 当前这段分镜表没过机械判据的项；有就出「自动纠错」按钮，没有就不出 */
    const boardIssues = useMemo(() => {
        if (!selected?.board) return [];
        const at = shots.findIndex((item) => item.id === selected.id);
        const prevBoard = at > 0 && shots[at - 1].sceneIndex === selected.sceneIndex ? shots[at - 1].board || "" : "";
        return checkBoard(selected.board, { anchors: boardAnchors, prevBoard });
    }, [selected, boardAnchors, shots]);
    /** 一段正文的闸门问题：六段硬项 + 尾帧句 + 续接四处（没正文不算，缺正文是另一条） */
    const promptIssuesOf = useCallback((shot: StudioShot, prevTail: string) => {
        const text = (shot.text || "").trim();
        if (!text) return [];
        return [...checkPrompt(text), ...closingFrameIssues(text), ...carryOverIssues(text, prevTail)];
    }, []);
    /** 正文闸门里根因在分镜表的那几项：末点超 9.6／时间倒退——只改正文治不好，必须回表 */
    const tableBoundIssues = (issues: string[]) =>
        issues.filter((item) => /00:09\.600|时间码倒退/.test(item));
    /** 全剧「没过闸门」的段：缺表 / 表没过判据 / 缺正文 / 正文没过闸门——一键纠错按它算要跑几段 */
    const repairTargets = useMemo(
        () =>
            shots.filter((shot, i) => {
                const board = (shot.board || "").trim();
                if (!board) return true;
                const scene = scenes.find((entry) => entry.index === shot.sceneIndex);
                const prev = i > 0 ? shots[i - 1] : undefined;
                const prevBoard = prev && prev.sceneIndex === shot.sceneIndex ? prev.board || "" : "";
                if (checkBoard(board, { anchors: sceneAnchors(entities, scene), prevBoard }).length) return true;
                if (!(shot.text || "").trim()) return true;
                const prevTail = prev && prev.sceneIndex === shot.sceneIndex && prev.text ? tailOf(prev) : "";
                return promptIssuesOf(shot, prevTail).length > 0;
            }),
        [entities, promptIssuesOf, scenes, shots],
    );

    const videoOptions = useMemo(() => selectableModelsByCapability(config, "video"), [config]);
    const effectiveVideoConfig = useMemo<AiConfig>(
        () => ({
            ...config,
            model: videoModel || config.videoModel || config.model,
            videoModel: videoModel || config.videoModel,
            ...(videoOverrides || {}),
            params: { ...(config.params || {}), ...(videoParams || {}) },
        }),
        [config, videoModel, videoOverrides, videoParams],
    );
    const patchVideoOverrides = useCallback(
        (patch: Partial<StudioVideoOverrides>) => onVideoOverridesChange?.({ ...(videoOverrides || {}), ...patch }),
        [onVideoOverridesChange, videoOverrides],
    );
    const patchVideoParams = useCallback(
        (patch: Record<string, unknown>) => onVideoParamsChange?.({ ...(videoParams || {}), ...patch }),
        [onVideoParamsChange, videoParams],
    );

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
        editOwnerRef.current = "";
    }, [selected?.id, selected?.text]);

    // 正文框随内容自适应高度：框体按文字撑开，框内不再出滚动条，整栏外层负责滚动
    useEffect(() => {
        const el = promptTextareaRef.current;
        if (!el) return;
        el.style.height = "auto";
        el.style.height = `${el.scrollHeight}px`;
    }, [editingText, selected?.id]);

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
    applyRef.current = applyShot;

    /** 段号全剧连续：删段后剩余段按顺序重排 S01、S02…（新包段表口径） */
    const renumber = useCallback((list: StudioShot[]) => list.map((shot, index) => ({ ...shot, no: `S${String(index + 1).padStart(2, "0")}` })), []);

    const busy = planning || writing || boarding || repairing || generating || batchGenerating;

    const deleteShot = useCallback(
        (id: string) => {
            const target = shotsRef.current.find((item) => item.id === id);
            if (!target || busy) return;
            const writtenMark = target.text.trim() ? "（已出词）" : "";
            const videoMark = target.videoUrl ? "，本段成片会一并移除" : "";
            if (!window.confirm(`删除 ${target.no}${target.title ? ` ${target.title}` : ""}${writtenMark}？\n正文、分镜表、成片${videoMark}一并移除，不可恢复。`)) return;
            const next = renumber(shotsRef.current.filter((item) => item.id !== id));
            shotsRef.current = next;
            onChange(next);
            setNote(`已删除 ${target.no}${target.title ? ` ${target.title}` : ""}，剩余 ${next.length} 段已连续重排`);
        },
        [busy, onChange, renumber],
    );

    /** 手动新增一段：模型漏拆、或想单独补一段时用；插在选中段之后，段号随全剧重排 */
    const addShot = useCallback(() => {
        if (busy) return;
        const list = shotsRef.current;
        const at = list.findIndex((item) => item.id === selectedId);
        const anchor = at >= 0 ? list[at] : list[list.length - 1];
        const sceneIndex = anchor?.sceneIndex ?? scenes[0]?.index ?? 1;
        const shot: StudioShot = {
            id: nanoid(),
            no: "",
            sceneId: anchor?.sceneId ?? scenes.find((scene) => scene.index === sceneIndex)?.id,
            sceneIndex,
            duration: SEGMENT_SECONDS,
            text: "",
            board: "",
            entityIds: [...(anchor?.entityIds || [])],
            entityNames: [...(anchor?.entityNames || [])],
            title: "",
            status: "planned",
        };
        const next = [...list];
        next.splice(at >= 0 ? at + 1 : list.length, 0, shot);
        const renumbered = renumber(next);
        shotsRef.current = renumbered;
        onChange(renumbered);
        setSelectedId(shot.id);
        setNote(`已新增 1 段（插在 ${anchor?.no ?? "末尾"} 之后），段号已连续重排。把标题写成「这一段拍什么」，再点「排镜（本段）」`);

    }, [busy, onChange, renumber, scenes, selectedId]);

    const clearShots = useCallback(() => {
        if (busy || !shotsRef.current.length) return;
        if (!window.confirm(`清空全部 ${shotsRef.current.length} 段分镜？\n剧本和设定卡不会删，清空后可重新拆段。`)) return;
        shotsRef.current = [];
        onChange([]);
        setSelectedId("");
        setNote("已清空全部分镜，可重新拆段");
    }, [busy, onChange]);

    const handlePlan = useCallback(async () => {
        if (planning || writing) return;
        setError("");
        setNote("");
        setPlanning(true);
        try {
            const existing = replanClear ? [] : shotsRef.current;
            const startNo = existing.length
                ? `S${String(existing.length + 1).padStart(2, "0")}`
                : undefined;
            const result = await planSegments(config, { script, scenes, entities, startNo }, (text) =>
                setStream(text.slice(-300)),
            );
            const incoming = shotsFromPlan(result.segments, scenes, existing.length + 1);
            const next = replanClear ? incoming : [...existing, ...incoming];
            shotsRef.current = next;
            onChange(next);
            setSelectedId(incoming[0]?.id || "");
            setNote(
                replanClear
                    ? `已清空旧段并重新拆出 ${incoming.length} 段（每段 ${SEGMENT_SECONDS} 秒）`
                    : `已拆出 ${incoming.length} 段（每段 ${SEGMENT_SECONDS} 秒），点「出词」逐段编译六段式，或直接「批量出词」`,
            );
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setPlanning(false);
            setStream("");
        }
    }, [config, entities, onChange, planning, replanClear, scenes, script, writing]);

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
            if (!targets.length || boarding || writing || planning || repairing) return;
            setError("");
            setNote("");
            setBoarding(true);
            stopRef.current = false;
            let done = 0;
            const failed: string[] = [];
            const residuals: string[] = [];
            for (const shot of targets) {
                if (stopRef.current) break;
                setActiveNo(shot.no);
                setStream("");
                try {
                    const list = shotsRef.current;
                    const index = list.findIndex((item) => item.id === shot.id);
                    const prev = index > 0 ? list[index - 1] : undefined;
                    const scene = scenes.find((entry) => entry.index === shot.sceneIndex);
                    const prevBoard = prev && prev.sceneIndex === shot.sceneIndex ? prev.board || "" : "";
                    const board = await boardSegment(
                        config,
                        {
                            shot,
                            script,
                            scene,
                            entities,
                            prevTail: prevTailOf(prev, shot),
                            prevBoard,
                            style,
                            index,
                            onIssues: (issues) => residuals.push(...issues.map((item) => `${shot.no}：${item}`)),
                        },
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
            if (residuals.length) parts.push(`${residuals.length} 处没过机械判据，选中那段点「自动纠错」`);
            if (failed.length) parts.push(`需复查：${failed.slice(0, 6).join("；")}${failed.length > 6 ? " 等" : ""}`);
            setNote(parts.join("，"));
        },
        [applyShot, boarding, config, entities, planning, prevTailOf, repairing, scenes, script, style, writing],
    );

    const runWrite = useCallback(
        async (targets: StudioShot[]) => {
            if (!targets.length || writing || boarding || planning || repairing) return;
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
                    const live = list[index] || shot;
                    const prev = index > 0 ? list[index - 1] : undefined;
                    // 同一场次才做首尾帧承接；换场景从新场景重起，不写承接句
                    const prevTail = prevTailOf(prev, live);
                    const prevBoard = prev && prev.sceneIndex === live.sceneIndex ? prev.board || "" : "";
                    const scene = scenes.find((entry) => entry.index === live.sceneIndex);
                    const prevText = (live.text || "").trim();
                    const prevIssues = prevText ? promptIssuesOf(live, prevTail) : [];
                    let board = (live.board || "").trim();
                    // 正文没过闸门且错在表（时间求和／超时／倒退）：先回改表，再带着问题清单重出正文，不用跑回去手动纠错
                    const tableHints = prevIssues.length ? tableBoundIssues(prevIssues) : [];
                    if (tableHints.length && board) {
                        setStream("正文报出的时间问题根因在分镜表，先回改表…");
                        const fixed = await repairBoard(
                            config,
                            { shot: live, script, scene, entities, prevTail, prevBoard, style, index, board, extra: tableHints },
                            (text) => setStream(text.slice(-240)),
                        );
                        if (fixed.board.trim() && fixed.board !== board) {
                            board = fixed.board;
                            applyShot(live.id, { board });
                        }
                    }
                    const result = await writeSegment(
                        config,
                        {
                            shot: live,
                            script,
                            scene,
                            entities,
                            prevTail,
                            prevBoard,
                            style,
                            index,
                            board,
                            fixPrevious: prevText || undefined,
                            fixIssues: prevText ? prevIssues : [],
                        },
                        (text) => setStream(text.slice(-240)),
                        () => {
                            planned += 1;
                        },
                    );
                    applyShot(shot.id, {
                        text: result.prompt,
                        board: result.board || board,
                        entityIds: result.entityIds,
                        status: "written",
                    });
                    done += 1;
                    const issues = [
                        ...checkPrompt(result.prompt),
                        ...closingFrameIssues(result.prompt),
                        ...carryOverIssues(result.prompt, prevTail),
                    ];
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
        [applyShot, boarding, config, entities, planning, prevTailOf, promptIssuesOf, repairing, scenes, script, style, writing],
    );

    const pending = useMemo(() => shots.filter((shot) => !shot.text.trim()), [shots]);
    const written = useMemo(() => shots.filter((shot) => shot.text.trim()), [shots]);
    const unboarded = useMemo(() => shots.filter((shot) => !(shot.board || "").trim()), [shots]);
    const rendered = useMemo(() => shots.filter((shot) => Boolean(shot.videoUrl)), [shots]);
    const totalSeconds = shots.length * SEGMENT_SECONDS;
    /** 正在出片的那一段实时状态（批量/单段共用）：工具条进度条与按钮文字据此刷新 */
    const runningGen = Object.values(videoGen).find((state) => state.status === "running") || null;
    const batchLeft = Object.values(videoGen).filter((state) => state.status === "queued" || state.status === "running").length;

    const saveText = () => {
        if (!selected) return;
        applyShot(selected.id, { text: editingText, status: editingText.trim() ? "written" : "planned" });
        setDirty(false);
        editOwnerRef.current = "";
        setNote(`${selected.no} 正文已保存`);
    };

    /** 分镜表落库：保存按钮与失焦自动保存共用一条路径，判据结果照报 */
    const commitBoard = () => {
        if (!selected || editingBoard === null) return;
        const next = editingBoard;
        applyShot(selected.id, { board: next });
        setEditingBoard(null);
        editOwnerRef.current = "";
        const at = shots.findIndex((item) => item.id === selected.id);
        const prevBoard = at > 0 && shots[at - 1].sceneIndex === selected.sceneIndex ? shots[at - 1].board || "" : "";
        const left = checkBoard(next, { anchors: boardAnchors, prevBoard });
        setNote(left.length ? `${selected.no} 分镜表已保存，还有 ${left.length} 处没过判据，点「自动纠错」` : `${selected.no} 分镜表已保存，判据全过，下次出词按改后的编译`);
    };

    /** 按机械判据报出的问题定点纠错：点一下按钮就跑，跑完把问题最少的一版写回这一段 */
    const runRepair = useCallback(async () => {
        if (!selected || !boardIssues.length || repairing || boarding || writing) return;
        setError("");
        setNote("");
        setRepairing(true);
        setActiveNo(selected.no);
        setStream("");
        try {
            const list = shotsRef.current;
            const index = list.findIndex((item) => item.id === selected.id);
            const prev = index > 0 ? list[index - 1] : undefined;
            const prevBoard = prev && prev.sceneIndex === selected.sceneIndex ? prev.board || "" : "";
            const scene = scenes.find((entry) => entry.index === selected.sceneIndex);
            const result = await repairBoard(
                config,
                {
                    shot: selected,
                    script,
                    scene,
                    entities,
                    prevTail: prevTailOf(prev, selected),
                    prevBoard,
                    style,
                    index,
                    board: selected.board || "",
                },
                (text) => setStream(text.slice(-240)),
            );
            applyShot(selected.id, { board: result.board });
            setEditingBoard(null);
            const before = boardIssues.length;
            // 只有「起幅接不上 / 上一段末帧没写」这类才真需要回上一段；发力、机位、时间都在本段表内
            const needsPrev = (item: string) => /上一段|上一镜|承接|末帧没写/.test(item);
            const prevish = result.remaining.filter(needsPrev);
            const inTable = result.remaining.filter((item) => !needsPrev(item));
            const parts: string[] = [];
            if (!result.remaining.length) {
                parts.push(`${selected.no} 已按 ${before} 条问题自动纠错，分镜表过关`);
            } else {
                parts.push(`${selected.no} 原有 ${before} 处，还剩 ${result.remaining.length} 处`);
                if (result.board === (selected.board || "")) {
                    parts.push(
                        result.reason === "unparsed"
                            ? "模型没按改动清单返回，这一轮没生效，再点一次"
                            : "模型交回的内容和现文一样，没真改；再点一次会带着那几格的现文重逼它",
                    );
                }
                if (inTable.length) parts.push(`本段表内可改的 ${inTable.length} 处：${inTable.slice(0, 3).join("；")}`);
                if (prevish.length) parts.push(`另有 ${prevish.length} 处要回上一段补末帧：${prevish.slice(0, 2).join("；")}`);
            }
            setNote(parts.join("。"));
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setRepairing(false);
            setActiveNo("");
            setStream("");
        }
    }, [applyShot, boarding, boardIssues, config, entities, prevTailOf, repairing, scenes, script, selected, style, writing]);

    /** A16/A17/A18 出片归因：把"看着不对劲"的症状按新包 31 表定位到该回的层。只读诊断，不改正文。 */
    const runDiagnose = useCallback(async () => {
        const symptom = diagnoseSymptom.trim();
        if (!symptom || diagnosing) return;
        setDiagnosing(true);
        setDiagnoseText("");
        setError("");
        try {
            const result = await diagnoseIssue(config, {
                symptom,
                title: selected ? `${selected.no} ${selected.title || ""}`.trim() : undefined,
                board: selected?.board,
                prompt: selected?.text,
            });
            setDiagnoseText(result);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setDiagnosing(false);
        }
    }, [config, diagnoseSymptom, diagnosing, selected]);

    /**
     * 一键把全剧有问题的段跑完：缺表先排镜 → 表没过判据就改表 → 缺正文就出词 → 正文没过闸门就按问题清单重出。
     * 必须按段序串行：后一段的承接句要读前一段改后的末帧，并发跑会读到旧表，接缝更乱。
     * 每跑完一段立刻写回，中途可按「停止」；跑完汇总哪几段过关、哪几段还剩几处。
     */
    const runRepairAll = useCallback(async () => {
        if (repairing || boarding || writing || planning) return;
        if (editingBoard !== null) {
            setNote("先把正在编辑的分镜表保存或取消，再跑一键纠错，免得改到一半被覆盖");
            return;
        }
        const targets = [...shotsRef.current];
        if (!targets.length) return;
        setError("");
        setNote("");
        setRepairing(true);
        stopRef.current = false;
        setRepairAllRunning(true);
        const passed: string[] = [];
        const residual: string[] = [];
        let touched = 0;
        try {
            for (let i = 0; i < targets.length; i += 1) {
                if (stopRef.current) break;
                const list = shotsRef.current;
                const index = list.findIndex((item) => item.id === targets[i].id);
                if (index < 0) continue;
                let live = list[index];
                const scene = scenes.find((entry) => entry.index === live.sceneIndex);
                const anchors = sceneAnchors(entities, scene);
                const prev = index > 0 ? list[index - 1] : undefined;
                const prevTail = prevTailOf(prev, live);
                const prevBoard = prev && prev.sceneIndex === live.sceneIndex ? prev.board || "" : "";
                const boardNow = (live.board || "").trim();
                const textNow = (live.text || "").trim();
                const boardIssues = boardNow ? checkBoard(boardNow, { anchors, prevBoard }) : [];
                const textIssues = promptIssuesOf(live, prevTail);
                // 该段全过就直接跳过，不白烧一轮
                if (boardNow && !boardIssues.length && textNow && !textIssues.length) continue;
                setActiveNo(`${live.no}（${i + 1}/${targets.length}）`);
                setStream("");
                const left: string[] = [];
                let board = boardNow;
                let touchedHere = false;
                try {
                    // 第一层：缺表就排镜；表没过判据就改表（只改点到的格）
                    if (!board) {
                        setStream("还没排镜，先排镜…");
                        board = await boardSegment(
                            config,
                            { shot: live, script, scene, entities, prevTail, prevBoard, style, index },
                            (text) => setStream(text.slice(-240)),
                        );
                        if (board.trim()) {
                            applyShot(live.id, { board });
                            live = { ...live, board };
                            touchedHere = true;
                        } else left.push("排镜没出表");
                    } else if (boardIssues.length) {
                        const result = await repairBoard(
                            config,
                            { shot: live, script, scene, entities, prevTail, prevBoard, style, index, board },
                            (text) => setStream(text.slice(-240)),
                        );
                        board = result.board;
                        applyShot(live.id, { board });
                        live = { ...live, board };
                        touchedHere = true;
                        if (result.remaining.length) left.push(`分镜表剩 ${result.remaining.length} 处`);
                    }
                    // 第二层：缺正文 → 出词；正文没过闸门 → 表级错先回改表（时间），其余带着上版与问题清单重出（只修这几条）
                    const latestText = (live.text || "").trim();
                    const latestIssues = latestText ? promptIssuesOf(live, prevTail) : [];
                    if (!latestText || latestIssues.length) {
                        const tableHints = latestIssues.length ? tableBoundIssues(latestIssues) : [];
                        if (tableHints.length && board) {
                            setStream("正文报出的时间问题根因在分镜表，先回改表…");
                            const fixed = await repairBoard(
                                config,
                                { shot: live, script, scene, entities, prevTail, prevBoard, style, index, board, extra: tableHints },
                                (text) => setStream(text.slice(-240)),
                            );
                            if (fixed.board.trim() && fixed.board !== board) {
                                board = fixed.board;
                                applyShot(live.id, { board });
                                live = { ...live, board };
                            }
                        }
                        setStream("");
                        const result = await writeSegment(
                            config,
                            {
                                shot: live,
                                script,
                                scene,
                                entities,
                                prevTail,
                                prevBoard,
                                style,
                                index,
                                board,
                                fixPrevious: latestText || undefined,
                                fixIssues: latestText ? latestIssues : [],
                            },
                            (text) => setStream(text.slice(-240)),
                        );
                        applyShot(live.id, {
                            text: result.prompt,
                            board: result.board || board,
                            entityIds: result.entityIds,
                            status: "written",
                        });
                        touchedHere = true;
                        const after = result.issues || [];
                        if (after.length) left.push(`正文剩 ${after.length} 处：${after.slice(0, 2).join("、")}`);
                    }
                } catch (err) {
                    left.push(err instanceof Error ? err.message : String(err));
                }
                if (touchedHere) touched += 1;
                if (left.length) residual.push(`${live.no} ${left.join("；")}`);
                else if (touchedHere) passed.push(live.no);
            }
        } finally {
            setRepairing(false);
            setRepairAllRunning(false);
            setActiveNo("");
            setStream("");
        }
        const parts = [`一键纠错跑完 ${touched} 段`];
        if (passed.length) parts.push(`已过关：${passed.join("、")}`);
        if (residual.length) parts.push(`仍有剩余：${residual.slice(0, 6).join("；")}${residual.length > 6 ? " 等" : ""}`);
        if (stopRef.current) parts.unshift("已中途停止");
        setNote(parts.join("，"));
        stopRef.current = false;
    }, [applyShot, boarding, config, editingBoard, entities, planning, prevTailOf, promptIssuesOf, repairing, scenes, script, style, writing]);

    /** 只补收束：正文只缺结尾一句时，让模型只交这一行插回去，其他段一概不碰 */
    const runAddClosing = useCallback(async () => {
        if (!selected || closing) return;
        const target = selected;
        if (!(target.text || "").trim()) return;
        setClosing(true);
        setError("");
        setNote("");
        try {
            const next = await addClosing(
                config,
                { shot: target, board: target.board },
                (text) => setStream(text.slice(-160)),
            );
            applyShot(target.id, { text: next, status: "written" });
            setNote(`${target.no} 已只补收束句，前面的正文与分镜表都没动`);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setClosing(false);
            setStream("");
        }
    }, [applyShot, closing, config, selected, setStream]);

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

    /** 写某一段的出片实时状态：null = 清掉（成片看 shot.videoUrl / 失败改为保留） */
    const patchVideoGen = (id: string, value: VideoGenState | null) => {
        setVideoGen((prev) => {
            const next = { ...prev };
            if (value) next[id] = value;
            else delete next[id];
            return next;
        });
    };

    /** 取消视频生成：立刻中断当前网关任务并停止批量后续段（已出的成片保留） */
    const handleCancelVideo = () => {
        stopRef.current = true;
        setNote("已取消生成：正在中断当前视频任务…");
        genAbortRef.current?.abort();
    };

    // 直出：走本机网关 /v1/videos，跑完把成片写回这一段；生成期间实时刷新进度，可随时「取消生成」
    const handleGenerateVideo = async () => {
        if (!selected?.text || generating) return;
        const target = selected;
        const chain = selectedChain;
        genAbortRef.current?.abort();
        const controller = new AbortController();
        genAbortRef.current = controller;
        setGenerating(true);
        setActiveNo(target.no);
        setError("");
        setNote("");
        setGenText(`${target.no} 准备中…`);
        patchVideoGen(target.id, { status: "running", percent: 0, detail: "准备中" });
        try {
            const cut = boardCutKind(target.board);
            const result = await generateShotVideo({
                shot: target,
                entities,
                config,
                videoModel,
                overrides: videoOverrides,
                params: videoParams,
                // 上一段只作候选：接不接看本段分镜表的段界（续接／换场硬切／同场硬切），
                // 表里没写才退回按场次判——同场硬切是同空间但跳机位，接上去照样串味
                prevShot: chain?.prev
                    ? { ...chain.prev, continues: cut ? cut === "continue" : undefined }
                    : null,
                signal: controller.signal,
                onProgress: (progress) => {
                    const percent = Math.max(0, Math.min(1, progress.percent));
                    setGenText(`${progress.detail || "生成中"} · ${Math.round(percent * 100)}%`);
                    patchVideoGen(target.id, { status: "running", percent, detail: progress.detail || "生成中", preview: progress.preview });
                },
            });
            applyShot(target.id, { videoUrl: result.storageKey });
            patchVideoGen(target.id, null);
            const pad = (n: number) => String(n).padStart(5, "0");
            const clip = result.clipIndex ? ` · 本镜 latent 存 clip_${pad(result.clipIndex)}` : "";
            const link = result.prevClipIndex
                ? ` · 衔接上一段 clip_${pad(result.prevClipIndex)}`
                : chain?.kind === "same"
                  ? " · 同场硬切起头，不接上一镜"
                  : chain?.kind === "cut"
                    ? " · 换场起头，不接上一镜"
                    : "";
            setNote(`${target.no} 出片了：${result.seconds}s · ${result.images} 张参考图${result.audios ? ` + ${result.audios} 段音色` : ""}${link}${clip}`);
        } catch (caught) {
            if (controller.signal.aborted) {
                patchVideoGen(target.id, null);
                setNote(`${target.no} 已取消生成`);
            } else {
                const message = caught instanceof Error ? caught.message : "直出失败";
                setError(message);
                patchVideoGen(target.id, { status: "failed", percent: 0, detail: "生成失败", error: message });
            }
        } finally {
            if (genAbortRef.current === controller) genAbortRef.current = null;
            setGenerating(false);
            setActiveNo("");
            setGenText("");
        }
    };

    // 一键生成所有片段：按段序逐段直出，每段沿用「直出视频（本段）」同一套工作流/参数，
    // 衔接照各段自己分镜表的段界（续接带上一段 latent／同场硬切与换场起头不接），跑完写回各段；
    // 每段跑完立刻落盘并实时刷新；点「取消生成」立刻中断当前任务，后续段不再开始。
    const handleGenerateAllVideos = async () => {
        if (generating || batchGenerating) return;
        const targets = shotsRef.current.filter((shot) => (shot.text || "").trim());
        if (!targets.length) return;
        genAbortRef.current?.abort();
        const controller = new AbortController();
        genAbortRef.current = controller;
        setBatchGenerating(true);
        stopRef.current = false;
        setError("");
        setNote("");
        const queued: Record<string, VideoGenState> = {};
        for (const shot of targets) queued[shot.id] = { status: "queued", percent: 0, detail: "排队中" };
        setVideoGen(queued);
        const done: string[] = [];
        const failed: string[] = [];
        const total = targets.length;
        let cancelled = false;
        const pad = (n: number) => String(n).padStart(5, "0");
        try {
            for (const target of targets) {
                if (stopRef.current || controller.signal.aborted) {
                    cancelled = true;
                    break;
                }
                const liveShots = shotsRef.current;
                const live = liveShots.find((shot) => shot.id === target.id) || target;
                const chain = neighborChain(liveShots, live);
                const cut = boardCutKind(live.board);
                setSelectedId(live.id);
                setActiveNo(live.no);
                setGenText(`${live.no} 准备中…`);
                patchVideoGen(live.id, { status: "running", percent: 0, detail: "准备中" });
                try {
                    const result = await generateShotVideo({
                        shot: live,
                        entities,
                        config,
                        videoModel,
                        overrides: videoOverrides,
                        params: videoParams,
                        prevShot: chain.prev
                            ? { ...chain.prev, continues: cut ? cut === "continue" : undefined }
                            : null,
                        signal: controller.signal,
                        onProgress: (progress) => {
                            const percent = Math.max(0, Math.min(1, progress.percent));
                            setGenText(`${live.no} · 第 ${done.length + 1}/${total} 段 · ${progress.detail || "生成中"} · ${Math.round(percent * 100)}%`);
                            patchVideoGen(live.id, { status: "running", percent, detail: progress.detail || "生成中", preview: progress.preview });
                        },
                    });
                    applyShot(live.id, { videoUrl: result.storageKey });
                    patchVideoGen(live.id, null);
                    const link = result.prevClipIndex ? `续 clip_${pad(result.prevClipIndex)}` : chain.kind === "head" ? "起头" : "硬切起头";
                    done.push(`${live.no}（${result.seconds}s · ${result.images}图 · ${link}）`);
                    setNote(`已出片 ${done.length}/${total}：${live.no}（${result.seconds}s · ${result.images} 图 · ${link}）`);
                } catch (caught) {
                    if (controller.signal.aborted || stopRef.current) {
                        cancelled = true;
                        patchVideoGen(live.id, null);
                        break;
                    }
                    const message = caught instanceof Error ? caught.message : String(caught);
                    failed.push(`${live.no}：${message}`);
                    patchVideoGen(live.id, { status: "failed", percent: 0, detail: "生成失败", error: message });
                }
            }
        } finally {
            if (genAbortRef.current === controller) genAbortRef.current = null;
            setBatchGenerating(false);
            setActiveNo("");
            setGenText("");
            // 收尾：清掉排队/运行中的临时状态，失败原因留着（重跑该段会被覆盖）
            setVideoGen((prev) => {
                const next: Record<string, VideoGenState> = {};
                for (const [genId, genState] of Object.entries(prev)) if (genState.status === "failed") next[genId] = genState;
                return next;
            });
        }
        const head = cancelled ? `已取消生成：本轮已出片 ${done.length} 段` : `一键生成结束：成功 ${done.length} 段`;
        const parts = [head];
        if (done.length) parts.push(`已出片 ${done.join("、")}`);
        if (failed.length) parts.push(`失败 ${failed.length} 段——${failed.join("；")}`);
        setNote(parts.join("；"));
        stopRef.current = false;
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
            setVideoCheckedKey("");
            return () => {
                alive = false;
            };
        }
        setVideoSrc("");
        setVideoCheckedKey("");
        void resolveMediaUrl(key, "").then((url) => {
            if (!alive) return;
            setVideoSrc(url);
            setVideoCheckedKey(key);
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
            ordered,
            total: ordered.length,
            images: ordered.filter((entity) => Boolean(entity.coverImage)).length,
            voices: shotVoiceKeys(selected, entities).filter(Boolean).length,
        };
    }, [selected, entities]);

    /** 可直出的段（有正文的段）：一键生成所有片段按这个清单依段序跑 */
    const videoTargets = useMemo(() => shots.filter((shot) => (shot.text || "").trim()), [shots]);

    const board = selected?.board ? parseBoard(selected.board) : null;
    const issues = selected?.text ? checkPrompt(selected.text) : [];
    /** 本阶段才显示对应工具；默认 shots 阶段保持旧界面全量可见 */
    const show = (...stages: StudioStage[]) => stages.includes(stage);

    // 每次渲染把「当前段 + 两个框的现文」存进 ref：切到别的页签/返回画布时组件会卸载，
    // 卸载前把没点保存的正文与分镜表写回项目，不能让已经改好的字跟着组件一起没。
    liveEditRef.current = { id: editOwnerRef.current || selected?.id || "", text: editingText, board: editingBoard, dirty };
    useEffect(() => {
        const writeBack = () => {
            const pending = liveEditRef.current;
            if (!pending.id) return;
            const patch: Partial<StudioShot> = {};
            if (pending.dirty) {
                patch.text = pending.text;
                patch.status = pending.text.trim() ? "written" : "planned";
            }
            if (pending.board !== null) patch.board = pending.board;
            if (Object.keys(patch).length) applyRef.current(pending.id, patch);
        };
        // 关标签页/刷新也算「退出」：先把框里的字写回项目，再刷一次盘，
        // 否则最后那几笔没失焦的改动会跟着页面一起没。
        const flush = () => {
            writeBack();
            void flushCanvasPersistence();
        };
        window.addEventListener("pagehide", flush);
        window.addEventListener("beforeunload", flush);
        return () => {
            window.removeEventListener("pagehide", flush);
            window.removeEventListener("beforeunload", flush);
            writeBack();
        };
    }, []);

    return (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, position: "relative" }}>
            {STAGE_HINT[stage] ? (
                <div style={{ padding: "6px 14px", borderBottom: border, fontSize: 11, color: theme.node.muted, lineHeight: 1.6, flexShrink: 0 }}>
                    {hideLegacyShotsTools
                        ? stage === "output"
                            ? "送画布 · 生视频：逐段把正文与参考图送画布，或直出视频。"
                            : "格式编译：上方执行「5 格式编译」后点「导入到段」，逐段正文与参考图在此核对；再到「送画布 · 生视频」送画布或直出视频。"
                        : STAGE_HINT[stage]}
                </div>
            ) : null}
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
                {show("plan") ? (
                    <>
                        <button type="button" onClick={handlePlan} disabled={busy} style={{ ...btn, opacity: busy ? 0.5 : 1 }}>
                            {planning ? "拆段中…" : replanClear ? "清空重拆" : shots.length ? "续拆段" : `拆成 ${SEGMENT_SECONDS} 秒段`}
                        </button>
                        <label
                            style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: theme.node.faint, cursor: "pointer", whiteSpace: "nowrap" }}
                            title="勾选后拆段会先清空旧段再拆，不追加；留空则接在现有段后面"
                        >
                            <input type="checkbox" checked={replanClear} onChange={(event) => setReplanClear(event.target.checked)} style={{ accentColor: theme.node.activeStroke }} />
                            先清旧段再拆
                        </label>
                    </>
                ) : null}
                {show("shots") && !hideLegacyShotsTools ? (
                    <>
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
                    </>
                ) : null}
                {show("output") ? (
                    <>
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
                        <select
                            value={videoModel || ""}
                            onChange={(event) => onVideoModelChange?.(event.target.value || undefined)}
                            title="直出视频用哪个工作流；留空跟配置默认视频模型"
                            style={{ ...btn, maxWidth: 210, cursor: "pointer" }}
                        >
                            <option value="" style={{ background: theme.node.panel, color: theme.node.text }}>
                                跟配置走（{modelOptionLabel(config, config.videoModel || "") || "未设置"}）
                            </option>
                            {videoOptions.map((value) => (
                                <option key={value} value={value} style={{ background: theme.node.panel, color: theme.node.text }}>
                                    {modelOptionLabel(config, value)}
                                </option>
                            ))}
                        </select>
                        <CanvasVideoSettingsPopover
                            config={effectiveVideoConfig}
                            onConfigChange={(key, value) => patchVideoOverrides({ [key]: value } as Partial<StudioVideoOverrides>)}
                            onParamsChange={patchVideoParams}
                            onModeChange={(value) => patchVideoOverrides({ videoMode: value })}
                            placement="bottomLeft"
                        />
                        <button
                            type="button"
                            onClick={() => setShowParamMatrix((value) => !value)}
                            title="把当前出片参数存成快照，多版本并排对比差异，一键采用某一版"
                            style={{ ...btn, borderColor: showParamMatrix ? "#60a5fa" : undefined, color: showParamMatrix ? "#60a5fa" : undefined }}
                        >
                            参数矩阵
                        </button>
                        <button
                            type="button"
                            onClick={() => void handleGenerateVideo()}
                            disabled={!selected?.text || generating || batchGenerating}
                            title={selected?.text ? "按所选工作流和参数直出本段，出完写回这一段" : "先出词，再直出"}
                            style={{ ...btn, borderColor: selected?.text ? "#22c55e" : undefined, color: selected?.text ? "#22c55e" : undefined, opacity: !selected?.text || generating || batchGenerating ? 0.5 : 1 }}
                        >
                            {generating ? "出片中…" : "直出视频（本段）"}
                        </button>
                        <button
                            type="button"
                            onClick={() => void handleGenerateAllVideos()}
                            disabled={!videoTargets.length || generating || batchGenerating}
                            title={`按段序依次直出全部 ${videoTargets.length} 段（只跑有正文的段），与你逐段点「直出视频（本段）」完全同一套工作流/参数；每段自动按自己分镜表的段界走「续接上一段 latent」或「同场/换场硬切起头」，每段出完立刻写回并刷新，可随时点「取消生成」立刻中断当前段、后续段不再开始。后期要改某段续接/硬切或参数，照旧选中该段调整后重新直出即可`}
                            style={{ ...btn, borderColor: videoTargets.length ? "#22c55e" : undefined, color: videoTargets.length ? "#22c55e" : undefined, opacity: !videoTargets.length || generating || batchGenerating ? 0.5 : 1 }}
                        >
                            {batchGenerating ? `批量出片中… 剩 ${batchLeft} 段${activeNo ? `（${activeNo}）` : ""}` : `一键生成所有片段（${videoTargets.length}）`}
                        </button>
                        {genText ? (
                            <span style={{ fontSize: 11, color: generating || batchGenerating ? "#22c55e" : theme.node.muted, fontWeight: generating || batchGenerating ? 600 : 400 }}>
                                {genText}
                            </span>
                        ) : null}
                        {runningGen ? (
                            <span
                                title="当前段出片进度（实时刷新）"
                                style={{ display: "inline-block", width: 96, height: 6, borderRadius: 3, background: theme.node.stroke, overflow: "hidden" }}
                            >
                                <span style={{ display: "block", width: `${Math.round(runningGen.percent * 100)}%`, height: "100%", background: "#22c55e", transition: "width .5s ease" }} />
                            </span>
                        ) : null}
                    </>
                ) : null}
                {show("output") && coverage ? (
                    <span style={{ fontSize: 11, display: "flex", gap: 6, alignItems: "center" }} title="直出 / 送画布时实际挂的参考图，按 <Picture N> 号序；缺图会直接跑不了；音色缺也能跑，H3 会自己按提示词编声">
                        <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                            {coverage.ordered.map((entity, index) => (
                                <RefThumb key={entity.id} entity={entity} index={index} theme={theme} />
                            ))}
                        </span>
                        <span style={{ color: coverage.images === coverage.total ? theme.node.muted : "#f59e0b" }}>
                            图 {coverage.images}/{coverage.total}
                        </span>
                        <span style={{ color: theme.node.faint }}>音色 {coverage.voices}/{coverage.total}</span>
                    </span>
                ) : null}
                {show("shots") && !hideLegacyShotsTools ? (
                    <>
                        <button
                            type="button"
                            onClick={() => runBoard(unboarded)}
                            disabled={!unboarded.length || boarding || writing || planning || repairing}
                            style={{ ...btn, opacity: !unboarded.length || boarding || writing || planning || repairing ? 0.5 : 1 }}
                        >
                            批量排镜（{unboarded.length} 段待排）
                        </button>
                        <button
                            type="button"
                            onClick={() => runWrite(pending)}
                            disabled={!pending.length || boarding || writing || planning || repairing}
                            style={{ ...btn, opacity: !pending.length || boarding || writing || planning || repairing ? 0.5 : 1 }}
                        >
                            批量出词（{pending.length} 段待写）
                        </button>
                        <button
                            type="button"
                            onClick={() => runWrite(written)}
                            disabled={!written.length || boarding || writing || planning || repairing}
                            style={{ ...btn, opacity: !written.length || boarding || writing || planning || repairing ? 0.5 : 1 }}
                        >
                            全部重出（{written.length}）
                        </button>
                    </>
                ) : null}
                {show("shots", "gate") && !hideLegacyShotsTools ? (
                    <button
                        type="button"
                        onClick={() => void runRepairAll()}
                        disabled={!repairTargets.length || repairing || boarding || writing || planning}
                        title={
                            repairTargets.length
                                ? `一键把全剧没过闸门的 ${repairTargets.length} 段按段序逐段补齐：缺排镜先排镜、表没过判据改表、缺正文出词、正文没过闸门按问题清单重出；每段改完立刻写回，可点「停止」`
                                : "全剧都过了闸门（有表、有正文、判据全过），没有要纠的段"
                        }
                        style={{
                            ...btn,
                            borderColor: repairTargets.length ? "#f59e0b" : undefined,
                            color: repairTargets.length ? "#f59e0b" : theme.node.faint,
                            opacity: !repairTargets.length || repairing || boarding || writing || planning ? 0.5 : 1,
                        }}
                    >
                        {repairAllRunning
                            ? "一键纠错中…"
                            : repairTargets.length
                              ? `一键纠错（${repairTargets.length} 段）`
                              : "一键纠错（全剧过闸）"}
                    </button>
                ) : null}
                {show("shots", "gate") && !hideLegacyShotsTools ? (
                    <button
                        type="button"
                        onClick={() => setAuditReport(auditStoryboard({ shots, entities, scenes }))}
                        disabled={!shots.length || busy}
                        title="全剧体检：按段打分、逐条列出没过闸门的问题和建议；点某条只定位到那一段，修复仍用既有的一键纠错/重出"
                        style={{ ...btn, opacity: !shots.length || busy ? 0.5 : 1 }}
                    >
                        出片体检
                    </button>
                ) : null}
                {writing || boarding || repairing ? (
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
                {generating || batchGenerating ? (
                    <button
                        type="button"
                        onClick={handleCancelVideo}
                        title="立刻中断当前视频任务（网关侧同步取消 ComfyUI 任务，不等这一段跑完）；批量时后续段不再开始，已出片的段保留"
                        style={{ ...btn, borderColor: "#f87171", color: "#f87171", fontWeight: 600 }}
                    >
                        取消生成
                    </button>
                ) : null}
                {show("plan", "shots") ? (
                    <button
                        type="button"
                        onClick={addShot}
                        disabled={busy}
                        title="手动加一段：插在当前选中段之后（没选中就加在末尾），段号自动连续重排；适合模型漏拆或想单独补一段"
                        style={{ ...btn, opacity: busy ? 0.5 : 1 }}
                    >
                        + 新增一段
                    </button>
                ) : null}
                {shots.length ? (
                    <button
                        type="button"
                        onClick={clearShots}
                        disabled={busy}
                        title="删除全部分镜段；剧本和设定卡保留，可重新拆段"
                        style={{ ...btn, color: "#f87171", opacity: busy ? 0.5 : 1 }}
                    >
                        清空全部
                    </button>
                ) : null}

                <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10, fontSize: 12, color: theme.node.faint }}>
                    <span>
                        {shots.length} 段 · 合计 {(totalSeconds / 60).toFixed(1)} 分 · 已排镜 {shots.length - unboarded.length} · 已出词 {written.length} · 已出片 {rendered.length}
                    </span>
                    {boarding ? <span style={{ color: "#60a5fa" }}>正在排镜 {activeNo}</span> : null}
                    {repairing ? <span style={{ color: "#f59e0b" }}>正在纠错 {activeNo}</span> : null}
                    {writing ? <span style={{ color: "#f59e0b" }}>正在写词 {activeNo}</span> : null}
                    {generating || batchGenerating ? (
                        <span style={{ color: "#22c55e" }}>
                            正在出片 {activeNo}
                            {runningGen ? ` · ${Math.round(runningGen.percent * 100)}%` : ""}
                        </span>
                    ) : null}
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
                    <span style={{ fontSize: 12 }}>
                        {hideLegacyShotsTools
                            ? "先在上方执行「5 格式编译」，再点「导入到段 → 送画布/生视频」；也可点「+ 新增一段」手工补段"
                            : "先到「格式编译」执行「5 格式编译」并点「导入到段」"}
                    </span>
                    {!entities.length ? (
                        <button type="button" onClick={onOpenEntities} style={{ ...btn, marginTop: 4 }}>
                            先去「资产提取 · 生成」建卡
                        </button>
                    ) : null}
                </div>
            ) : (
                <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
                    {/* 段列表 */}
                    <div style={{ width: 240, borderRight: border, overflowY: "auto", flexShrink: 0 }}>
                        {shots.map((shot) => {
                            const on = shot.id === selectedId;
                            const gen = videoGen[shot.id];
                            const isWriting = writing && shot.no === activeNo;
                            const chain = neighborChain(shots, shot);
                            return (
                                <div key={shot.id} style={{ position: "relative", borderBottom: `1px solid ${theme.node.stroke}` }}>
                                    <button
                                        type="button"
                                        onClick={() => setSelectedId(shot.id)}
                                        style={{
                                            display: "block",
                                            width: "100%",
                                            textAlign: "left",
                                            padding: "8px 28px 8px 10px",
                                            border: "none",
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
                                            {chain.kind === "cont" ? (
                                                <span title={`与本段同场，可接 ${chain.prev?.no} 的 latent 续拍`} style={{ fontSize: 10, color: "#60a5fa" }}>
                                                    ↳ 续{chain.prev?.no}
                                                </span>
                                            ) : chain.kind === "same" ? (
                                                <span title="同场硬切：同空间但跳机位/跳时间，不接上一镜 latent" style={{ fontSize: 10, color: "#f59e0b" }}>
                                                    同场切
                                                </span>
                                            ) : chain.kind === "cut" ? (
                                                <span title="换场：不与上一段接续，按新场景第一镜起头" style={{ fontSize: 10, color: "#f59e0b" }}>
                                                    换场
                                                </span>
                                            ) : (
                                                <span title="全片第一段，不接上一镜" style={{ fontSize: 10, color: theme.node.faint }}>
                                                    起头
                                                </span>
                                            )}
                                            {isWriting ? (
                                                <span style={{ marginLeft: "auto", fontSize: 10, color: "#f59e0b" }}>写…</span>
                                            ) : gen?.status === "running" ? (
                                                <span style={{ marginLeft: "auto", fontSize: 10, color: "#22c55e", fontVariantNumeric: "tabular-nums" }}>出片 {Math.round(gen.percent * 100)}%</span>
                                            ) : gen?.status === "queued" ? (
                                                <span style={{ marginLeft: "auto", fontSize: 10, color: theme.node.faint }}>排队中</span>
                                            ) : gen?.status === "failed" ? (
                                                <span style={{ marginLeft: "auto", fontSize: 10, color: "#f87171" }} title={gen.error}>失败</span>
                                            ) : shot.text ? (
                                                <span style={{ marginLeft: "auto", fontSize: 10, color: "#34d399" }}>已写</span>
                                            ) : null}
                                            {shot.videoUrl ? (
                                                <span title={gen?.status === "running" ? "重新生成中，成片出来后替换" : "本段成片"} style={{ fontSize: 10, color: "#60a5fa" }}>
                                                    成片
                                                </span>
                                            ) : null}
                                        </div>
                                        <div style={{ fontSize: 12, marginTop: 2, color: theme.node.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                            {shot.title || "（未命名）"}
                                        </div>
                                        {gen?.status === "running" ? (
                                            <div style={{ marginTop: 4, height: 2, borderRadius: 1, background: theme.node.stroke, overflow: "hidden" }}>
                                                <div style={{ width: `${Math.round(gen.percent * 100)}%`, height: "100%", background: "#22c55e", transition: "width .5s ease" }} />
                                            </div>
                                        ) : null}
                                        {gen?.status === "failed" && gen.error ? (
                                            <div style={{ fontSize: 10, marginTop: 2, color: "#f87171", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={gen.error}>
                                                {gen.error}
                                            </div>
                                        ) : null}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => deleteShot(shot.id)}
                                        disabled={busy}
                                        title={`删除 ${shot.no}${shot.title ? ` ${shot.title}` : ""}`}
                                        style={{
                                            position: "absolute",
                                            top: 7,
                                            right: 6,
                                            border: "none",
                                            background: "transparent",
                                            color: busy ? theme.node.faint : theme.node.muted,
                                            cursor: busy ? "not-allowed" : "pointer",
                                            fontSize: 13,
                                            lineHeight: 1,
                                            padding: "2px 4px",
                                        }}
                                    >
                                        ×
                                    </button>
                                </div>
                            );
                        })}
                    </div>

                    {/* 详情 */}
                    <div style={{ flex: 1, minWidth: 0, overflowY: "auto", padding: 14 }}>
                        {selected ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                    <span style={{ fontFamily: "ui-monospace, monospace", fontSize: 14, color: theme.node.text }}>{selected.no}</span>
                                    {/* 段标题就地改：只给段列表与进度表看，不进提示词 */}
                                    <input
                                        key={selected.id}
                                        defaultValue={selected.title || ""}
                                        onBlur={(event) => {
                                            const value = event.target.value.trim();
                                            if (value !== (selected.title || "")) applyShot(selected.id, { title: value });
                                        }}
                                        onKeyDown={(event) => {
                                            if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                                        }}
                                        placeholder="（未命名 · 点这里写这一段叫什么）"
                                        title="段标题：只给段列表和进度表看，不进提示词"
                                        style={{
                                            width: 220,
                                            height: 24,
                                            padding: "0 8px",
                                            borderRadius: 6,
                                            border,
                                            background: "transparent",
                                            color: theme.node.text,
                                            fontSize: 12,
                                            outline: "none",
                                        }}
                                    />
                                    <span style={{ fontSize: 11, color: theme.node.faint }}>
                                        {SEGMENT_OUTPUT_SECONDS} 秒 · 第 {selected.sceneIndex ?? 1} 场
                                    </span>
                                    {selectedChain?.kind === "cont" ? (
                                        <span style={{ fontSize: 11, color: "#60a5fa" }}>
                                            同场续 {selectedChain.prev?.no}（接上一镜 latent）
                                        </span>
                                    ) : selectedChain?.kind === "same" ? (
                                        <span style={{ fontSize: 11, color: "#f59e0b" }}>
                                            同场硬切起头（不接 {selectedChain.prev?.no} 的 latent）
                                        </span>
                                    ) : selectedChain?.kind === "cut" ? (
                                        <span style={{ fontSize: 11, color: "#f59e0b" }}>
                                            换场起头（不接 {selectedChain.prev?.no}）
                                        </span>
                                    ) : (
                                        <span style={{ fontSize: 11, color: theme.node.faint }}>全片首镜</span>
                                    )}
                                    <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                                        <button type="button" onClick={copyText} disabled={!selected.text} style={{ ...btn, opacity: selected.text ? 1 : 0.5 }}>
                                            复制正文
                                        </button>
                                    </div>
                                </div>

                                {selected.turn || selected.detail ? (
                                    <div style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 11, color: theme.node.muted, lineHeight: 1.6 }}>
                                        {selected.turn ? <span>段卡 10 · 结束时什么变了：{selected.turn}</span> : null}
                                        {selected.detail ? <span>段卡 12 · 那个细节：{selected.detail}</span> : null}
                                    </div>
                                ) : null}

                                {/* 本段参考图到底传谁：按正文 <Subject N> 的真实号序排，与正文同号 */}
                                {(() => {
                                    const ordered = orderedShotEntities(selected, entities);
                                    if (!ordered.length) return null;
                                    return (
                                        <div style={{ fontSize: 11, color: theme.node.muted, lineHeight: 1.6 }} title="送画布 / 直出时按这个顺序上传参考图，与正文 <Subject N> 同号">
                                            参考图号：
                                            {ordered.map((entity, index) => (
                                                <span key={entity.id} style={{ color: entity.coverImage ? theme.node.muted : "#f59e0b" }}>
                                                    {index ? " · " : ""}
                                                    &lt;Picture {index + 1}&gt; {entity.name}
                                                    {entity.coverImage ? "" : "（缺图）"}
                                                </span>
                                            ))}
                                        </div>
                                    );
                                })()}

                                {(() => {
                                    const gen = videoGen[selected.id];
                                    if (!gen) return null;
                                    const pct = Math.round(gen.percent * 100);
                                    return (
                                        <div style={{ border, borderRadius: 8, padding: "8px 10px", background: theme.node.fill, display: "flex", flexDirection: "column", gap: 6, maxWidth: 560 }}>
                                            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: gen.status === "failed" ? "#f87171" : "#22c55e" }}>
                                                <span style={{ fontWeight: 600 }}>
                                                    {gen.status === "failed"
                                                        ? `出片失败：${gen.error || "未知原因"}`
                                                        : gen.status === "queued"
                                                          ? "排队中，等前面的段跑完"
                                                          : `正在出片 · ${gen.detail || "生成中"}`}
                                                </span>
                                                {gen.status !== "failed" ? <span style={{ marginLeft: "auto", fontVariantNumeric: "tabular-nums" }}>{pct}%</span> : null}
                                                {gen.status === "failed" && selected.text ? (
                                                    <button type="button" onClick={() => void handleGenerateVideo()} disabled={generating || batchGenerating} style={{ ...miniBtn, marginLeft: "auto" }}>
                                                        重新生成本段
                                                    </button>
                                                ) : null}
                                            </div>
                                            {gen.status !== "failed" ? (
                                                <div style={{ height: 5, borderRadius: 3, background: theme.node.stroke, overflow: "hidden" }}>
                                                    <div style={{ width: `${pct}%`, height: "100%", background: "#22c55e", transition: "width .5s ease" }} />
                                                </div>
                                            ) : null}
                                            {gen.preview ? <LivePreview src={gen.preview} theme={theme} /> : null}
                                        </div>
                                    );
                                })()}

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
                                        ) : videoCheckedKey !== selected.videoUrl ? (
                                            <div style={{ fontSize: 11, color: theme.node.muted }}>读取成片中…</div>
                                        ) : (
                                            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 11, color: theme.node.muted }}>
                                                <span>成片文件没找到（本地媒体库里的这一条已被清掉）。重新点「直出视频（本段）」跑一次即可。</span>
                                                <button
                                                    type="button"
                                                    onClick={() => applyShot(selected.id, { videoUrl: undefined })}
                                                    title="去掉这条失效的成片标记，段列表不再显示「成片」"
                                                    style={{ ...btn, fontSize: 11 }}
                                                >
                                                    清除失效标记
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                ) : null}

                                {!hideLegacyShotsTools && issues.length ? (
                                    <div style={{ fontSize: 11, color: "#f59e0b", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                                        {issues.map((issue) => (
                                            <span key={issue}>· {issue}</span>
                                        ))}
                                        {issues.some((issue) => issue.includes("缺失收束")) ? (
                                            <button
                                                type="button"
                                                onClick={() => void runAddClosing()}
                                                disabled={closing || writing}
                                                title="只让模型补结尾这一行 Closing freeze 插回 detailed_description 末尾，正文其余句子和分镜表一字不动，不整段重出"
                                                style={{
                                                    ...miniBtn,
                                                    borderColor: "#f59e0b",
                                                    color: "#f59e0b",
                                                    opacity: closing || writing ? 0.5 : 1,
                                                }}
                                            >
                                                {closing ? "补收束中…" : "只补收束（不重出正文）"}
                                            </button>
                                        ) : null}
                                    </div>
                                ) : null}

                                {!hideLegacyShotsTools ? (
                                <div>
                                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                                        <span style={{ fontSize: 11, color: theme.node.faint }}>
                                            分镜表（排镜产物 · 可改 · 不进提示词，出词照它编译）
                                        </span>
                                        {selected?.board ? (
                                            editingBoard === null ? (
                                                <>
                                                    <button type="button" onClick={() => setEditingBoard(selected.board || "")} style={miniBtn}>
                                                        改分镜
                                                    </button>
                                                    {boardIssues.length ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => void runRepair()}
                                                            disabled={repairing || boarding || writing}
                                                            title={`按下面列出的 ${boardIssues.length} 条问题自动改表；镜数与时间区间不动`}
                                                            style={{
                                                                ...miniBtn,
                                                                borderColor: "#f59e0b",
                                                                color: "#f59e0b",
                                                                opacity: repairing || boarding || writing ? 0.5 : 1,
                                                            }}
                                                        >
                                                            {repairing ? "纠错中…" : `自动纠错（${boardIssues.length} 处）`}
                                                        </button>
                                                    ) : null}
                                                </>
                                            ) : (
                                                <>
                                                    <button
                                                        type="button"
                                                        onClick={commitBoard}
                                                        style={{ ...miniBtn, borderColor: "#34d399", color: "#34d399" }}
                                                    >
                                                        保存分镜
                                                    </button>
                                                    <button type="button" data-board-cancel="1" onClick={() => setEditingBoard(null)} style={miniBtn}>
                                                        取消
                                                    </button>
                                                </>
                                            )
                                        ) : null}
                                    </div>
                                    {boardIssues.length && editingBoard === null ? (
                                        <div style={{ fontSize: 11, color: "#f59e0b", display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 4 }}>
                                            <span>没过判据：</span>
                                            {boardIssues.map((issue) => (
                                                <span key={issue}>· {issue}</span>
                                            ))}
                                        </div>
                                    ) : null}
                                    {editingBoard !== null ? (
                                        <textarea
                                            value={editingBoard}
                                            onChange={(event) => {
                                                editOwnerRef.current = selected?.id || "";
                                                setEditingBoard(event.target.value);
                                            }}
                                            // 点到别的段/别的页签就先落库；点「取消」不算改（relatedTarget 带标记）
                                            onBlur={(event) => {
                                                const next = event.relatedTarget as HTMLElement | null;
                                                if (next?.dataset?.boardCancel === "1") return;
                                                commitBoard();
                                            }}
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
                                ) : null}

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
                                        ref={promptTextareaRef}
                                        value={editingText}
                                        onChange={(event) => {
                                            editOwnerRef.current = selected?.id || "";
                                            setEditingText(event.target.value);
                                            setDirty(true);
                                        }}
                                        // 离开这一段就自动保存：改完直接点别的段/页签也不丢字
                                        onBlur={() => {
                                            if (dirty) saveText();
                                        }}
                                        placeholder="还没出词。先「排镜」定机位，再「出词」编译六段式正文。"
                                        spellCheck={false}
                                        style={{
                                            width: "100%",
                                            minHeight: 120,
                                            overflow: "hidden",
                                            resize: "none",
                                            padding: 10,
                                            borderRadius: 8,
                                            border,
                                            background: theme.node.fill,
                                            color: theme.node.text,
                                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                                            fontSize: 12,
                                            lineHeight: 1.6,
                                            outline: "none",
                                            boxSizing: "border-box",
                                        }}
                                    />
                                </div>

                                {/* A16/A17/A18 出片归因诊断：机械判据查不出的"看着不对劲"，按新包 31 表定位该回哪一层 */}
                                {show("gate") ? (
                                    <div style={{ borderTop: `1px solid ${theme.node.stroke}`, paddingTop: 10 }}>
                                        <div style={{ fontSize: 11, color: theme.node.faint, marginBottom: 6 }}>
                                            出片归因（新包 31 表）：成片"看着不对劲"却查不出是哪错了？描述症状，按三问定位到该回退的层，只退一层。
                                        </div>
                                        <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
                                            <input
                                                value={diagnoseSymptom}
                                                onChange={(event) => setDiagnoseSymptom(event.target.value)}
                                                onKeyDown={(event) => {
                                                    if (event.key === "Enter") void runDiagnose();
                                                }}
                                                placeholder="例：这段看完没感觉 / 两人像对着空气说话 / 换镜就换人"
                                                style={{
                                                    flex: 1,
                                                    height: 30,
                                                    padding: "0 10px",
                                                    borderRadius: 8,
                                                    border,
                                                    background: theme.node.fill,
                                                    color: theme.node.text,
                                                    fontSize: 12,
                                                    outline: "none",
                                                }}
                                            />
                                            <button
                                                type="button"
                                                onClick={() => void runDiagnose()}
                                                disabled={!diagnoseSymptom.trim() || diagnosing}
                                                style={{ ...btn, opacity: !diagnoseSymptom.trim() || diagnosing ? 0.5 : 1 }}
                                            >
                                                {diagnosing ? "诊断中…" : "归因诊断"}
                                            </button>
                                        </div>
                                        {diagnoseText ? (
                                            <pre
                                                style={{
                                                    margin: "8px 0 0",
                                                    padding: 10,
                                                    borderRadius: 8,
                                                    border,
                                                    background: theme.node.fill,
                                                    color: theme.node.text,
                                                    fontSize: 12,
                                                    lineHeight: 1.7,
                                                    whiteSpace: "pre-wrap",
                                                    wordBreak: "break-word",
                                                }}
                                            >
                                                {diagnoseText}
                                            </pre>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>
                        ) : (
                            <div style={{ fontSize: 12, color: theme.node.faint }}>左侧选一段</div>
                        )}
                    </div>
                </div>
            )}

            {show("output") && showParamMatrix ? (
                <div style={{ position: "absolute", inset: 0, zIndex: 29, overflow: "auto", background: theme.node.fill, padding: 16 }}>
                    <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 8 }}>
                        <button type="button" onClick={() => setShowParamMatrix(false)} style={{ ...btn }}>返回</button>
                    </div>
                    <StudioParamMatrix model={videoModel || ""} overrides={videoOverrides || {}} params={videoParams || {}} theme={theme} onAdopt={adoptParams} />
                </div>
            ) : null}

            {auditReport ? (
                <div
                    style={{
                        position: "absolute",
                        inset: 0,
                        zIndex: 30,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: "rgba(0,0,0,0.42)",
                    }}
                    onClick={() => setAuditReport(null)}
                >
                    <div
                        style={{
                            width: "min(760px, 92%)",
                            maxHeight: "82%",
                            overflow: "auto",
                            borderRadius: 12,
                            border,
                            background: theme.node.fill,
                            color: theme.node.text,
                            padding: 18,
                            fontSize: 12,
                        }}
                        onClick={(event) => event.stopPropagation()}
                    >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                            <div>
                                <div style={{ fontSize: 15, fontWeight: 500 }}>出片体检 · {auditReport.score} 分</div>
                                <div style={{ marginTop: 4, color: theme.node.muted }}>
                                    {auditReport.total} 段中 {auditReport.passed} 段全过 · 共 {auditReport.issues.length} 条待修 · 判据来自工作台自己的闸门
                                </div>
                            </div>
                            <button type="button" onClick={() => setAuditReport(null)} style={{ ...btn }}>关闭</button>
                        </div>
                        <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                            {auditReport.shots.map((item) => (
                                <div key={item.shotId} style={{ borderRadius: 8, border, overflow: "hidden" }}>
                                    <div
                                        role="button"
                                        tabIndex={0}
                                        onClick={() => {
                                            setSelectedId(item.shotId);
                                            setAuditReport(null);
                                        }}
                                        style={{ display: "flex", justifyContent: "space-between", padding: "8px 10px", cursor: "pointer", background: theme.node.panel }}
                                    >
                                        <span>{item.no}{item.title ? ` · ${item.title}` : ""}</span>
                                        <span style={{ color: item.issues.length ? "#f59e0b" : "#4ade80" }}>
                                            {item.issues.length ? `${item.score} 分 · ${item.issues.length} 条` : "过闸"}
                                        </span>
                                    </div>
                                    {item.issues.length ? (
                                        <div style={{ padding: "6px 10px 10px", display: "flex", flexDirection: "column", gap: 6 }}>
                                            {item.issues.map((issue, idx) => (
                                                <div key={idx} style={{ lineHeight: 1.6 }}>
                                                    <span style={{ color: issue.severity === "blocker" ? "#f87171" : "#f59e0b" }}>
                                                        [{issue.layer}·{issue.severity === "blocker" ? "阻断" : "提醒"}]
                                                    </span>{" "}
                                                    {issue.message}
                                                    <div style={{ color: theme.node.muted }}>↳ {issue.suggestion}</div>
                                                </div>
                                            ))}
                                        </div>
                                    ) : null}
                                </div>
                            ))}
                        </div>
                        <div style={{ marginTop: 12, color: theme.node.faint }}>
                            点段号回到分镜页；修完再点「出片体检」复检。修复动作与一键纠错共用同一套逻辑。
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
