import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Clock3, Grid2X2, LayoutGrid, Sparkles } from "lucide-react";
import { Button } from "antd";

import { canvasThemes } from "@/lib/canvas-theme";
import { useCanvasTheme } from "@/lib/canvas/use-canvas-theme";

type ImagePreset = {
    id: string;
    label: string;
    hint: string;
    icon: ReactNode;
    prompt: string;
    /** replace = 整段替换提示词；append = 追加到现有提示词（质感调节） */
    apply: "replace" | "append";
    /** 是否以当前画面为起点，必须有参考图才有意义 */
    needsReference?: boolean;
    size?: string;
    count?: number;
};

type PresetGroup = {
    title: string;
    items: ImagePreset[];
};

export const PRESET_GROUPS: PresetGroup[] = [
    {
        title: "宫格分镜",
        items: [
            {
                id: "storyboard-25",
                label: "25宫格连贯分镜",
                hint: "5×5 连续镜头板 · 方形单张",
                icon: <LayoutGrid className="size-4" />,
                apply: "replace",
                size: "2048x2048",
                count: 1,
                prompt: "5×5 宫格连贯分镜板：把同一段戏按时间顺序切成 25 个连续镜头，整齐排成 5 行 5 列；每格保持同一角色造型、服装、场景、陈设与光线一致，镜头之间动作、视线与物件状态连贯递进，不重复同一画面；格与格之间用细白线分隔，格内不写任何文字。整体为电影分镜故事板，不是拼贴海报。",
            },
            {
                id: "storyboard-4",
                label: "剧情推演四宫格",
                hint: "2×2 起承转合 · 方形单张",
                icon: <Grid2X2 className="size-4" />,
                apply: "replace",
                size: "2048x2048",
                count: 1,
                prompt: "2×2 四宫格剧情推演板：以同一场景与同一角色为基础，四格依次呈现起、承、转、合四个连续瞬间（或因果/分支的清晰变化）；人物造型、服装、场景与光线严格一致，动作与情绪有明显递进；四格等大整齐排列，格间留细白分隔线，格内不写文字。",
            },
            {
                id: "multi-camera-9",
                label: "多机位九宫格",
                hint: "3×3 同场多机位 · 方形单张",
                icon: <Grid2X2 className="size-4" />,
                apply: "replace",
                size: "2048x2048",
                count: 1,
                prompt: "3×3 多机位九宫格：同一场景、同一时刻、同一组人物，以 9 个不同机位与景别同时呈现（全景、中景、近景、特写、俯拍、过肩、正反打等）；空间方位、人物站位、服装、道具与光线严格一致；九格等大整齐排列，格间留细白分隔线，格内不写文字。",
            },
        ],
    },
    {
        title: "画面推演",
        items: [
            {
                id: "infer-3s",
                label: "画面推演 - 3秒后",
                hint: "以当前画面为起点，推演下一瞬",
                icon: <Clock3 className="size-4" />,
                apply: "replace",
                needsReference: true,
                count: 1,
                prompt: "同一场戏 3 秒之后的下一瞬间，画面必须与参考图相比出现明显可见的新变化：主体从当前姿态自然推进到下一个动作（起身、转身、迈步、伸手、抬头或回望等，按画面情境选择最合理的一种），头发、衣摆、烟尘、水花与随身物件随动作产生相应位移，镜头可有轻微推拉摇移；人物长相与服装、场景陈设与光线风格保持一致。不要复刻或轻微重绘参考图，必须画出时间流逝后的新瞬间，写实电影质感。",
            },
            {
                id: "infer-5s",
                label: "画面推演 - 5秒前",
                hint: "由当前画面倒推 5 秒前的前因",
                icon: <Clock3 className="size-4" />,
                apply: "replace",
                needsReference: true,
                count: 1,
                prompt: "同一场戏 5 秒之前的前一瞬间，画面必须与参考图相比出现明显可见的不同状态：主体处于导致当前姿态与物件状态的前一个动作中（起身、迈步、转身、伸手、抬头或回望等，按画面情境选择最合理的一种），头发、衣摆与场景细节呈现前一刻的状态，镜头可有轻微变化；人物长相与服装、场景陈设与光线风格保持一致。不要复刻或轻微重绘参考图，必须画出前因瞬间，写实电影质感。",
            },
        ],
    },
    {
        title: "质感调节",
        items: [
            {
                id: "portrait-texture",
                label: "人像质感调节",
                hint: "追加到现有提示词",
                icon: <Sparkles className="size-4" />,
                apply: "append",
                prompt: "人像质感强化：真实皮肤质感与细腻毛孔、自然肤色层次与次表面散射、柔和电影布光、清晰眼神光与发丝细节，35mm 胶片颗粒，浅景深但焦点眼部锐利；不做磨皮，不塑料感、不蜡像感，不过度锐化或重调色。",
            },
            {
                id: "cinematic-light",
                label: "电影级光影校正",
                hint: "追加到现有提示词",
                icon: <Sparkles className="size-4" />,
                apply: "append",
                prompt: "电影级光影校正：按电影摄影布光重整画面，明确主光方向与明暗层次，保留高光与暗部细节，统一色彩基调、胶片对比度与轻微 35mm 颗粒及自然暗角；保持原有构图、人物造型与场景内容不变，不改写画面元素。",
            },
        ],
    },
];

type CanvasImagePresetsPopoverProps = {
    prompt: string;
    onApply: (patch: { prompt: string; size?: string; count?: number; needsReference?: boolean }) => void;
};

export function CanvasImagePresetsPopover({ prompt, onApply }: CanvasImagePresetsPopoverProps) {
    const theme = useCanvasTheme();
    const buttonRef = useRef<HTMLSpanElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [buttonRect, setButtonRect] = useState<DOMRect | null>(null);

    useEffect(() => {
        if (!open) return;
        const syncPosition = () => setButtonRect(buttonRef.current?.getBoundingClientRect() || null);
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
            setOpen(false);
        };
        syncPosition();
        window.addEventListener("resize", syncPosition);
        window.addEventListener("scroll", syncPosition, true);
        window.addEventListener("pointerdown", closeOnOutsidePointer, true);
        return () => {
            window.removeEventListener("resize", syncPosition);
            window.removeEventListener("scroll", syncPosition, true);
            window.removeEventListener("pointerdown", closeOnOutsidePointer, true);
        };
    }, [open]);

    const applyPreset = (preset: ImagePreset) => {
        const current = prompt.trim();
        const nextPrompt = preset.apply === "append" && current && !current.includes(preset.prompt) ? `${current}\n${preset.prompt}` : preset.prompt;
        onApply({ prompt: nextPrompt, size: preset.size, count: preset.count, needsReference: preset.needsReference });
        setOpen(false);
    };

    const panel = open && buttonRect ? <ImagePresetsPortal buttonRect={buttonRect} panelRef={panelRef} theme={theme} onApply={applyPreset} /> : null;

    return (
        <>
            <span ref={buttonRef} className="inline-flex min-w-0">
                <Button
                    size="small"
                    type="text"
                    className="!h-10 !min-w-0 !rounded-full !px-3"
                    style={{ background: theme.node.fill, color: theme.node.text }}
                    icon={<LayoutGrid className="size-3.5" />}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={() => setOpen((value) => !value)}
                >
                    预设
                </Button>
            </span>
            {panel}
        </>
    );
}

function ImagePresetsPortal({ buttonRect, panelRef, theme, onApply }: { buttonRect: DOMRect; panelRef: React.RefObject<HTMLDivElement | null>; theme: (typeof canvasThemes)[keyof typeof canvasThemes]; onApply: (preset: ImagePreset) => void }) {
    const width = 460;
    const gap = 8;
    const margin = 12;
    const left = Math.max(margin, Math.min(window.innerWidth - width - margin, buttonRect.left));
    const bottom = window.innerHeight - buttonRect.top + gap;
    const maxHeight = Math.max(260, buttonRect.top - margin * 2);

    return createPortal(
        <div
            ref={panelRef}
            data-canvas-no-zoom=""
            className="overflow-y-auto rounded-2xl p-3 shadow-2xl"
            style={{ position: "fixed", zIndex: 1200, width, left, bottom, maxHeight, background: theme.toolbar.panel, border: `1px solid ${theme.toolbar.border}`, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
        >
            <div className="grid grid-cols-2 gap-3">
                {PRESET_GROUPS.map((group) => (
                    <div key={group.title} className="space-y-1">
                        <div className="px-1 pb-1 text-[11px] font-medium opacity-55">{group.title}</div>
                        {group.items.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                title={item.prompt}
                                onClick={() => onApply(item)}
                                className="flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition hover:opacity-85"
                                style={{ background: theme.node.fill }}
                            >
                                <span className="grid size-8 shrink-0 place-items-center rounded-xl" style={{ background: theme.toolbar.panel, color: theme.node.activeStroke }}>
                                    {item.icon}
                                </span>
                                <span className="min-w-0">
                                    <span className="block truncate text-xs font-medium">{item.label}</span>
                                    <span className="block truncate text-[10px] opacity-55">{item.hint}</span>
                                </span>
                            </button>
                        ))}
                    </div>
                ))}
            </div>
        </div>,
        document.body,
    );
}
