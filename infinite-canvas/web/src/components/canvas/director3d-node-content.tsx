import { useState } from "react";
import { Clapperboard } from "lucide-react";

import type { CanvasNodeContext } from "@/types/canvas-plugin";
import { normalizeDirector3DState } from "@/lib/canvas/director3d";
import { Director3DStudio } from "@/components/canvas/director3d-studio";

export function Director3DNodeContent({ ctx }: { ctx: CanvasNodeContext }) {
    const [open, setOpen] = useState(false);
    const state = normalizeDirector3DState(ctx.node.metadata?.director3d);

    return (
        <div className="relative h-full w-full overflow-hidden rounded-xl" style={{ background: "#0f172a", color: "#e2e8f0" }}>
            {state.lastCaptureUrl ? (
                <img src={state.lastCaptureUrl} alt="导演台最近构图" className="absolute inset-0 size-full object-cover opacity-75" />
            ) : null}
            <div className="relative flex h-full flex-col justify-between p-3">
                <div className="flex items-center justify-between">
                    <span className="rounded-md px-2 py-0.5 text-[11px] font-medium" style={{ background: "rgba(2, 132, 199, 0.35)", color: "#bae6fd" }}>3D 导演台</span>
                    <span className="text-[10px] opacity-60">{state.elements.length} 元素 · {state.cameras.length} 机位 · {state.aspectRatio}</span>
                </div>
                <div className="flex flex-col items-center gap-2">
                    {!state.lastCaptureUrl ? (
                        <>
                            <Clapperboard className="size-7 opacity-60" />
                            <span className="text-center text-[11px] opacity-60">摆人物站位 · 定摄像机 · 截图作构图参考</span>
                        </>
                    ) : (
                        <span className="text-[10px] opacity-70">点击下方按钮继续调度机位与站位</span>
                    )}
                    <button
                        type="button"
                        className="rounded-lg px-3 py-1.5 text-xs font-medium"
                        style={{ background: "#0284c7", color: "#fff" }}
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                            event.stopPropagation();
                            setOpen(true);
                        }}
                    >
                        打开导演台
                    </button>
                </div>
                <div className="text-[10px] opacity-45">V 移动 · R 旋转 · S 缩放 · 截图一键发回画布</div>
            </div>
            {open ? <Director3DStudio ctx={ctx} onClose={() => setOpen(false)} /> : null}
        </div>
    );
}
