import { useCallback, useEffect, useState } from "react";
import { Scissors } from "lucide-react";

import type { CanvasNodeContext } from "@/types/canvas-plugin";
import { editTotalDuration, formatEditTime, normalizeEditState } from "@/lib/canvas/edit-timeline";
import { EditStudio } from "@/components/canvas/edit-studio";

const OPEN_EDIT_STUDIO_EVENT = "infinite-canvas:open-edit-studio";
// 画布顶栏「剪辑」按钮可能紧跟着新建节点就请求打开；节点组件挂载前先记下来，挂载后消费。
const pendingOpenEditNodeIds = new Set<string>();

/** 从画布任意位置（顶栏按钮等）请求打开某个「剪辑预览」节点的全屏剪辑器。 */
export function requestOpenEditStudio(nodeId: string) {
    pendingOpenEditNodeIds.add(nodeId);
    window.dispatchEvent(new CustomEvent(OPEN_EDIT_STUDIO_EVENT, { detail: { nodeId } }));
}

export function EditNodeContent({ ctx }: { ctx: CanvasNodeContext }) {
    const [open, setOpen] = useState(false);
    const closeStudio = useCallback(() => setOpen(false), []);
    const nodeId = ctx.node.id;

    useEffect(() => {
        if (pendingOpenEditNodeIds.delete(nodeId)) setOpen(true);
        const handleOpen = (event: Event) => {
            const detail = (event as CustomEvent<{ nodeId?: string }>).detail;
            if (detail?.nodeId !== nodeId) return;
            pendingOpenEditNodeIds.delete(nodeId);
            setOpen(true);
        };
        window.addEventListener(OPEN_EDIT_STUDIO_EVENT, handleOpen);
        return () => window.removeEventListener(OPEN_EDIT_STUDIO_EVENT, handleOpen);
    }, [nodeId]);

    const state = normalizeEditState(ctx.node.metadata?.edit);
    const total = editTotalDuration(state);
    const exported = state.lastExport;
    const cover = exported?.url || "";

    return (
        <div className="relative h-full w-full overflow-hidden rounded-xl" style={{ background: "#111114", color: "#e4e4e7" }}>
            {cover ? <video src={cover} muted playsInline preload="metadata" className="pointer-events-none absolute inset-0 size-full object-cover opacity-55" /> : null}
            <div className="relative flex h-full flex-col justify-between p-3">
                <div className="flex items-center justify-between gap-2">
                    <span className="rounded-md px-2 py-0.5 text-[11px] font-medium" style={{ background: "rgba(249, 115, 22, 0.28)", color: "#fdba74" }}>
                        剪辑预览
                    </span>
                    <span className="truncate text-[10px] text-zinc-400">
                        {state.clips.length} 段 · {formatEditTime(total, true)} · {state.aspect}
                    </span>
                </div>
                <div className="flex flex-col items-center gap-2">
                    {!cover ? (
                        <>
                            <Scissors className="size-7 opacity-60" />
                            <span className="text-center text-[11px] text-zinc-400">连线或上传素材 · 排时间线 · 一键导出 MP4</span>
                        </>
                    ) : (
                        <span className="text-[10px] text-zinc-400">
                            最近导出 {exported?.durationMs ? formatEditTime(exported.durationMs / 1000, true) : "成片"}
                            {exported?.width && exported?.height ? ` · ${exported.width}×${exported.height}` : ""}
                        </span>
                    )}
                    <button
                        type="button"
                        data-testid="edit-node-open"
                        className="rounded-lg px-3 py-1.5 text-xs font-medium"
                        style={{ background: "#f97316", color: "#1c1917" }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            setOpen(true);
                        }}
                    >
                        打开剪辑器
                    </button>
                </div>
                <div className="text-[10px] text-zinc-500">上游视频/图片/音频自动进入时间线 · 成片回到画布</div>
            </div>
            {open ? <EditStudio ctx={ctx} onClose={closeStudio} /> : null}
        </div>
    );
}
