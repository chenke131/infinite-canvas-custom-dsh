import { useEffect, useState } from "react";
import { Box, Group, Mountain } from "lucide-react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { resolveImageUrl } from "@/services/image-storage";
import { STUDIO_ENTITY_KIND_LABEL, type StudioEntity } from "@/types/studio";

const KIND_COLOR: Record<StudioEntity["kind"], string> = {
    character: "#4f7cf7",
    scene: "#17a2a2",
    prop: "#d99a2b",
};

const KIND_ICON: Record<StudioEntity["kind"], typeof Group> = {
    character: Group,
    scene: Mountain,
    prop: Box,
};

function useStoredImage(storageKey?: string) {
    const [state, setState] = useState<{ url: string; missing: boolean }>({ url: "", missing: false });
    useEffect(() => {
        let alive = true;
        if (!storageKey) {
            setState({ url: "", missing: false });
            return;
        }
        setState((prev) => ({ url: prev.url, missing: false }));
        resolveImageUrl(storageKey)
            .then((value) => {
                if (alive) setState({ url: value, missing: !value });
            })
            .catch(() => {
                if (alive) setState({ url: "", missing: true });
            });
        return () => {
            alive = false;
        };
    }, [storageKey]);
    return state;
}

type Props = {
    entity: StudioEntity;
    theme: CanvasTheme;
    onGenerate: (entity: StudioEntity) => void;
    onEdit: (entity: StudioEntity) => void;
    onDelete: (entity: StudioEntity) => void;
    /** 上传本地图片当这张卡的资产图（不重新生成） */
    onUploadCover?: (entity: StudioEntity) => void;
    /** 点图放大看细节（没有图时不触发） */
    onPreview?: (url: string, name: string) => void;
    /** 绑音色（四卡型的音色卡，先记在卡上，出片时按人取） */
    onSetVoice?: (entity: StudioEntity, value: string) => void;
    /** 上传本地音频当配音 / 试听已绑的音频 */
    onUploadVoice?: (entity: StudioEntity) => void;
    onPlayVoice?: (entity: StudioEntity) => void;
};

export function StudioEntityCard({ entity, theme, onGenerate, onEdit, onDelete, onUploadCover, onPreview, onSetVoice, onUploadVoice, onPlayVoice }: Props) {
    const [hovered, setHovered] = useState(false);
    const [copied, setCopied] = useState(false);
    const { url: imageUrl, missing } = useStoredImage(entity.coverImage);
    const Icon = KIND_ICON[entity.kind];
    const accent = KIND_COLOR[entity.kind];
    const generating = entity.status === "generating";
    const mention = `@${entity.name}`;
    const voice = entity.fields.find((field) => String(field.label || "").trim() === "音色")?.value || "";

    const copyMention = async () => {
        try {
            await navigator.clipboard.writeText(mention);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1400);
        } catch {
            setCopied(false);
        }
    };

    return (
        <div
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            style={{
                position: "relative",
                display: "flex",
                flexDirection: "column",
                borderRadius: 12,
                overflow: "hidden",
                background: theme.node.panel,
                border: `1px solid ${hovered ? theme.node.activeStroke : theme.node.stroke}`,
                transition: "border-color .15s ease",
            }}
        >
            <div
                onClick={() => (imageUrl && onPreview ? onPreview(imageUrl, entity.name) : onEdit(entity))}
                title={imageUrl ? "点一下放大看细节" : undefined}
                style={{
                    position: "relative",
                    aspectRatio: "16 / 9",
                    background: theme.node.fill,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    overflow: "hidden",
                }}
            >
                {imageUrl ? (
                    <img
                        src={imageUrl}
                        alt={entity.name}
                        style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                    />
                ) : (
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, color: theme.node.placeholder }}>
                        <Icon size={26} strokeWidth={1.5} />
                        <span style={{ fontSize: 12 }}>{generating ? "生成中…" : missing ? "原图已丢失" : "未生成"}</span>
                        {missing ? <span style={{ fontSize: 11, opacity: 0.75 }}>点「重新生成」补回</span> : null}
                    </div>
                )}
                {generating ? (
                    <div
                        style={{
                            position: "absolute",
                            inset: 0,
                            background: "rgba(0,0,0,.38)",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            color: "#fff",
                            fontSize: 12,
                            letterSpacing: 1,
                        }}
                    >
                        生成中…
                    </div>
                ) : null}
                {entity.status === "failed" ? (
                    <div
                        style={{
                            position: "absolute",
                            left: 0,
                            right: 0,
                            bottom: 0,
                            padding: "6px 8px",
                            background: "rgba(220,38,38,.86)",
                            color: "#fff",
                            fontSize: 11,
                            lineHeight: 1.4,
                            maxHeight: 48,
                            overflow: "hidden",
                        }}
                    >
                        {entity.error || "生成失败"}
                    </div>
                ) : null}
                <div
                    style={{
                        position: "absolute",
                        top: 8,
                        left: 8,
                        padding: "2px 8px",
                        borderRadius: 999,
                        fontSize: 11,
                        color: "#fff",
                        background: accent,
                    }}
                >
                    {STUDIO_ENTITY_KIND_LABEL[entity.kind]}
                </div>
            </div>

            <div style={{ padding: "8px 10px 10px", display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 500, color: theme.node.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entity.name}</span>
                    <div style={{ display: "flex", alignItems: "center", gap: 4, flex: "none" }}>
                        {entity.kind === "character" && onSetVoice ? (
                            <button
                                type="button"
                                onClick={() => {
                                    const current = entity.fields.find((field) => String(field.label || "").trim() === "音色")?.value || "";
                                    const next = window.prompt("这个角色的音频提示词／音色（只写音色：性别年龄感、音区厚薄、音质、音量、咬字、口音，60–120 字；不写情绪、停顿、表演指令。如：中年男声，音区中偏低，胸腔共鸣，音质偏亮，音量中等偏大，咬字清楚偏硬，北方口音）", current);
                                    if (next === null) return;
                                    onSetVoice(entity, next.trim());
                                }}
                                title={voice || "还没绑音色描述"}
                                style={{
                                    height: 20,
                                    padding: "0 6px",
                                    borderRadius: 5,
                                    border: `1px solid ${voice ? accent : theme.node.stroke}`,
                                    background: "transparent",
                                    color: voice ? accent : theme.node.faint,
                                    fontSize: 10,
                                    cursor: "pointer",
                                }}
                            >
                                🎙
                            </button>
                        ) : null}
                        {entity.kind === "character" && onUploadVoice ? (
                            <button
                                type="button"
                                onClick={() => {
                                    if (entity.voiceKey) onPlayVoice?.(entity);
                                    else onUploadVoice(entity);
                                }}
                                title={entity.voiceKey ? `已绑配音：${entity.voiceName || "本地音频"}（点一下试听；再点「⤴」换）` : "上传本地音频当这个角色的配音"}
                                style={{
                                    maxWidth: 130,
                                    height: 20,
                                    padding: "0 6px",
                                    borderRadius: 5,
                                    border: `1px solid ${entity.voiceKey ? accent : theme.node.stroke}`,
                                    background: "transparent",
                                    color: entity.voiceKey ? accent : theme.node.faint,
                                    fontSize: 10,
                                    cursor: "pointer",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                    whiteSpace: "nowrap",
                                }}
                            >
                                {entity.voiceKey ? `🎵 ${entity.voiceName || "本地音频"}` : "⤴ 本地上传"}
                            </button>
                        ) : null}
                        {entity.kind === "character" && entity.voiceKey && onUploadVoice ? (
                            <button
                                type="button"
                                onClick={() => onUploadVoice(entity)}
                                title="换一个音频"
                                style={{ height: 20, width: 20, borderRadius: 5, border: `1px solid ${theme.node.stroke}`, background: "transparent", color: theme.node.faint, fontSize: 10, cursor: "pointer", padding: 0 }}
                            >
                                ⤴
                            </button>
                        ) : null}
                        <button
                            type="button"
                            onClick={copyMention}
                            title={`复制 ${mention}，粘到画布提示词里即可引用这张卡`}
                            style={{
                                flex: "none",
                                height: 20,
                                padding: "0 6px",
                                borderRadius: 5,
                                border: `1px solid ${copied ? accent : theme.node.stroke}`,
                                background: "transparent",
                                color: copied ? accent : theme.node.faint,
                                fontSize: 10,
                                cursor: "pointer",
                            }}
                        >
                            {copied ? "已复制" : "@引用"}
                        </button>
                    </div>
                </div>
                <div
                    style={{
                        fontSize: 11,
                        color: theme.node.muted,
                        lineHeight: 1.45,
                        height: 32,
                        overflow: "hidden",
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                    }}
                >
                    {entity.prompt || "还没有出图提示词"}
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                    <button
                        type="button"
                        onClick={() => onGenerate(entity)}
                        disabled={generating}
                        style={{
                            flex: 1,
                            height: 26,
                            borderRadius: 6,
                            border: "none",
                            cursor: generating ? "default" : "pointer",
                            background: generating ? theme.node.fill : accent,
                            color: generating ? theme.node.muted : "#fff",
                            fontSize: 12,
                        }}
                    >
                        {entity.coverImage ? "重新生成" : "生成"}
                    </button>
                    {onUploadCover ? (
                        <button
                            type="button"
                            onClick={() => onUploadCover(entity)}
                            title="上传本地现成的图片当这张卡的资产图，不重新生成"
                            style={{
                                width: 46,
                                height: 26,
                                borderRadius: 6,
                                cursor: "pointer",
                                border: `1px solid ${theme.node.stroke}`,
                                background: "transparent",
                                color: theme.node.muted,
                                fontSize: 12,
                            }}
                        >
                            上传
                        </button>
                    ) : null}
                    <button
                        type="button"
                        onClick={() => onEdit(entity)}
                        style={{
                            width: 46,
                            height: 26,
                            borderRadius: 6,
                            cursor: "pointer",
                            border: `1px solid ${theme.node.stroke}`,
                            background: "transparent",
                            color: theme.node.muted,
                            fontSize: 12,
                        }}
                    >
                        编辑
                    </button>
                    <button
                        type="button"
                        onClick={() => onDelete(entity)}
                        style={{
                            width: 46,
                            height: 26,
                            borderRadius: 6,
                            cursor: "pointer",
                            border: `1px solid ${theme.node.stroke}`,
                            background: "transparent",
                            color: theme.node.muted,
                            fontSize: 12,
                        }}
                    >
                        删除
                    </button>
                </div>
            </div>
        </div>
    );
}
