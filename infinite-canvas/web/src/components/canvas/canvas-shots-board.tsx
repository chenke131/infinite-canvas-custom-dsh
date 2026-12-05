import { useMemo, useState } from "react";
import { CircleAlert, CircleCheck, CircleDashed, Image as ImageIcon, Loader, Music2, Search, Video } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { getNodeDefinition } from "@/lib/canvas/node-registry";
import { cn } from "@/lib/utils";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

// ---------------------------------------------------------------------------
// Shots board: read-only production view of the canvas.
// Orders nodes as shots, shows generation status and a progress summary.
// It never edits, generates or reorders anything on the canvas.
// ---------------------------------------------------------------------------

type ShotStatus = "pending" | "running" | "done" | "failed";

type Props = {
    nodes: CanvasNodeData[];
    onFocusNode: (nodeId: string) => void;
    theme: CanvasTheme;
};

const SHOT_TYPES: string[] = [CanvasNodeType.Video, CanvasNodeType.Image, CanvasNodeType.Audio];

const STATUS_ORDER: ShotStatus[] = ["pending", "running", "done", "failed"];

const STATUS_COLOR: Record<ShotStatus, string> = {
    pending: "#a8a29e",
    running: "#f59e0b",
    done: "#22c55e",
    failed: "#ef4444",
};

const TYPE_ICON: Record<string, typeof Video> = {
    [CanvasNodeType.Video]: Video,
    [CanvasNodeType.Image]: ImageIcon,
    [CanvasNodeType.Audio]: Music2,
};

// Pull a shot number out of the node title. Accepts "P01", "EP3", "SHOT 12",
// "第7段" and a leading plain number such as "07_xxx". Returns null when the
// title carries no usable number, so the caller can fall back to canvas order.
function shotNumber(title: string): number | null {
    const text = (title || "").trim();
    if (!text) return null;
    const prefixed = text.match(/(?:^|[^0-9a-z])(?:p|ep|shot|sc|seg|第)\s*0*(\d{1,3})(?![0-9])/i);
    if (prefixed) return Number(prefixed[1]);
    const leading = text.match(/^0*(\d{1,3})(?![0-9])/);
    if (leading) return Number(leading[1]);
    return null;
}

function hasRenderableContent(node: CanvasNodeData): boolean {
    const meta = node.metadata;
    if (!meta) return false;
    return Boolean(meta.content || meta.storageKey || (meta.images && meta.images.length));
}

function shotStatus(node: CanvasNodeData): ShotStatus {
    const status = node.metadata?.status;
    if (status === "loading") return "running";
    if (status === "error") return "failed";
    if (status === "success") return "done";
    // idle but already carrying a result counts as done; a bare node is pending.
    return hasRenderableContent(node) ? "done" : "pending";
}

function shotDuration(node: CanvasNodeData): string {
    const meta = node.metadata;
    if (!meta) return "";
    if (typeof meta.durationMs === "number" && meta.durationMs > 0) {
        return `${(meta.durationMs / 1000).toFixed(1)}s`;
    }
    const seconds = Number(meta.seconds);
    if (Number.isFinite(seconds) && seconds > 0) return `${seconds}s`;
    return "";
}

function shotSize(node: CanvasNodeData): string {
    const meta = node.metadata;
    const width = meta?.naturalWidth;
    const height = meta?.naturalHeight;
    if (typeof width === "number" && typeof height === "number" && width > 0 && height > 0) {
        return `${width}×${height}`;
    }
    return "";
}

export function CanvasShotsBoard({ nodes, onFocusNode, theme }: Props) {
    const { t } = useTranslation();
    const [keyword, setKeyword] = useState("");
    const [statusFilter, setStatusFilter] = useState<ShotStatus | "all">("all");

    const shots = useMemo(() => {
        const candidates = nodes.filter((node) => SHOT_TYPES.includes(node.type));
        const withMeta = candidates.map((node) => ({
            node,
            number: shotNumber(node.title),
            status: shotStatus(node),
        }));
        withMeta.sort((a, b) => {
            if (a.number !== null && b.number !== null && a.number !== b.number) return a.number - b.number;
            if (a.number !== null && b.number === null) return -1;
            if (a.number === null && b.number !== null) return 1;
            // Same row tolerance keeps a horizontal storyboard readable.
            if (Math.abs(a.node.position.y - b.node.position.y) > 60) return a.node.position.y - b.node.position.y;
            return a.node.position.x - b.node.position.x;
        });
        return withMeta;
    }, [nodes]);

    const summary = useMemo(() => {
        const counts: Record<ShotStatus, number> = { pending: 0, running: 0, done: 0, failed: 0 };
        shots.forEach((shot) => { counts[shot.status] += 1; });
        return counts;
    }, [shots]);

    const visible = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return shots.filter((shot) => {
            if (statusFilter !== "all" && shot.status !== statusFilter) return false;
            if (!query) return true;
            const haystack = [shot.node.title, shot.node.metadata?.prompt, shot.node.metadata?.content].filter(Boolean).join(" ").toLowerCase();
            return haystack.includes(query);
        });
    }, [shots, statusFilter, keyword]);

    const total = shots.length;

    return (
        <div className="flex h-full flex-col">
            <div className="px-3 pb-2 pt-1">
                <div className="flex items-baseline gap-2">
                    <span className="min-w-0 truncate text-xs font-medium opacity-60">{t("canvas.shots.title")}</span>
                    <span className="shrink-0 text-xs opacity-35">{total}</span>
                </div>
                <div className="mt-2 grid grid-cols-4 gap-1">
                    {STATUS_ORDER.map((status) => {
                        const active = statusFilter === status;
                        return (
                            <button
                                key={status}
                                type="button"
                                onClick={() => setStatusFilter(active ? "all" : status)}
                                className={cn("flex flex-col items-center rounded-md px-1 py-1.5 transition", active ? "opacity-100" : "opacity-75 hover:opacity-100")}
                                style={{ background: active ? theme.toolbar.activeBg : "transparent" }}
                                title={t(`canvas.shots.status.${status}`)}
                            >
                                <span className="text-sm font-semibold leading-none" style={{ color: STATUS_COLOR[status] }}>{summary[status]}</span>
                                <span className="mt-1 text-[10px] leading-none opacity-60">{t(`canvas.shots.status.${status}`)}</span>
                            </button>
                        );
                    })}
                </div>
                <div className="relative mt-2">
                    <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 opacity-40" />
                    <input
                        value={keyword}
                        onChange={(event) => setKeyword(event.target.value)}
                        placeholder={t("canvas.shots.search")}
                        className="w-full rounded-md border bg-transparent py-1.5 pl-7 pr-2 text-xs outline-none placeholder:opacity-40"
                        style={{ borderColor: theme.toolbar.border, color: theme.node.text }}
                    />
                </div>
                {statusFilter !== "all" ? (
                    <button type="button" onClick={() => setStatusFilter("all")} className="mt-1.5 text-[11px] opacity-55 transition hover:opacity-90">
                        {t("canvas.shots.clearFilter")}
                    </button>
                ) : null}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
                {visible.length ? (
                    <div className="flex flex-col">
                        {visible.map((shot, index) => {
                            const Icon = TYPE_ICON[shot.node.type] || ImageIcon;
                            const label = shot.node.title || getNodeDefinition(shot.node.type)?.title || t("canvas.node.untitled");
                            const duration = shotDuration(shot.node);
                            const size = shotSize(shot.node);
                            return (
                                <button
                                    key={shot.node.id}
                                    type="button"
                                    onClick={() => onFocusNode(shot.node.id)}
                                    className="group flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition hover:bg-black/5 dark:hover:bg-white/10"
                                    title={label}
                                >
                                    <span className="w-6 shrink-0 text-right text-[11px] tabular-nums opacity-45">
                                        {shot.number !== null ? String(shot.number).padStart(2, "0") : String(index + 1).padStart(2, "0")}
                                    </span>
                                    <span
                                        className="size-1.5 shrink-0 rounded-full"
                                        style={{ background: STATUS_COLOR[shot.status] }}
                                        aria-label={t(`canvas.shots.status.${shot.status}`)}
                                    />
                                    <Icon className="size-3.5 shrink-0 opacity-50" />
                                    <span className="min-w-0 flex-1 truncate text-xs">{label}</span>
                                    <span className="shrink-0 text-[10px] tabular-nums opacity-40">
                                        {[duration, size].filter(Boolean).join(" · ")}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                ) : (
                    <div className="flex flex-col items-center gap-1 px-3 py-10 text-center">
                        <CircleDashed className="size-5 opacity-25" />
                        <span className="text-xs opacity-45">{total ? t("canvas.shots.noMatch") : t("canvas.shots.empty")}</span>
                    </div>
                )}
            </div>

            <div className="border-t px-3 py-2" style={{ borderColor: theme.toolbar.border }}>
                <div className="flex items-center gap-2 text-[10px] opacity-45">
                    {summary.done > 0 ? <CircleCheck className="size-3" style={{ color: STATUS_COLOR.done }} /> : null}
                    {summary.running > 0 ? <Loader className="size-3 animate-spin" style={{ color: STATUS_COLOR.running }} /> : null}
                    {summary.failed > 0 ? <CircleAlert className="size-3" style={{ color: STATUS_COLOR.failed }} /> : null}
                    <span>{t("canvas.shots.hint")}</span>
                </div>
            </div>
        </div>
    );
}
