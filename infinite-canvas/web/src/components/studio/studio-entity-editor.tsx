import { useEffect, useState } from "react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { resolveImageUrl } from "@/services/image-storage";
import { STUDIO_ENTITY_KIND_LABEL, type StudioEntity, type StudioEntityField } from "@/types/studio";

type Props = {
    entity: StudioEntity | null;
    theme: CanvasTheme;
    onClose: () => void;
    onSave: (patch: Partial<StudioEntity>) => void;
    onGenerate: (entity: StudioEntity) => void;
};

export function StudioEntityEditor({ entity, theme, onClose, onSave, onGenerate }: Props) {
    const [name, setName] = useState("");
    const [aliases, setAliases] = useState("");
    const [prompt, setPrompt] = useState("");
    const [fields, setFields] = useState<StudioEntityField[]>([]);
    const [imageUrl, setImageUrl] = useState("");

    useEffect(() => {
        if (!entity) return;
        setName(entity.name);
        setAliases((entity.aliases || []).join("，"));
        setPrompt(entity.prompt);
        setFields(entity.fields.length ? entity.fields : [{ label: "", value: "" }]);
        let alive = true;
        setImageUrl("");
        if (entity.coverImage) {
            resolveImageUrl(entity.coverImage)
                .then((value) => {
                    if (alive) setImageUrl(value);
                })
                .catch(() => undefined);
        }
        return () => {
            alive = false;
        };
    }, [entity]);

    if (!entity) return null;

    const updateField = (index: number, patch: Partial<StudioEntityField>) => {
        setFields((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
    };

    const save = () => {
        onSave({
            name: name.trim() || entity.name,
            aliases: aliases
                .split(/[,，、/\n]/)
                .map((item) => item.trim())
                .filter(Boolean),
            prompt: prompt.trim(),
            fields: fields.filter((item) => item.label.trim() && item.value.trim()),
        });
        onClose();
    };

    const inputStyle = {
        width: "100%",
        background: theme.node.fill,
        border: `1px solid ${theme.node.stroke}`,
        borderRadius: 8,
        color: theme.node.text,
        fontSize: 12,
        padding: "7px 9px",
        outline: "none",
        fontFamily: "inherit",
    } as const;

    return (
        <>
            <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.32)", zIndex: 60 }} />
            <div
                style={{
                    position: "fixed",
                    top: 0,
                    right: 0,
                    bottom: 0,
                    width: 420,
                    maxWidth: "92vw",
                    background: theme.node.panel,
                    borderLeft: `1px solid ${theme.node.stroke}`,
                    zIndex: 61,
                    display: "flex",
                    flexDirection: "column",
                }}
            >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderBottom: `1px solid ${theme.node.stroke}` }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 14, fontWeight: 500, color: theme.node.text }}>{entity.name}</span>
                        <span style={{ fontSize: 11, color: theme.node.muted, border: `1px solid ${theme.node.stroke}`, borderRadius: 999, padding: "1px 8px" }}>
                            {STUDIO_ENTITY_KIND_LABEL[entity.kind]}
                        </span>
                    </div>
                    <button type="button" onClick={onClose} style={{ border: "none", background: "transparent", color: theme.node.muted, cursor: "pointer", fontSize: 18, lineHeight: 1 }}>
                        ×
                    </button>
                </div>

                <div style={{ flex: 1, overflowY: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
                    <div style={{ borderRadius: 10, overflow: "hidden", background: theme.node.fill, aspectRatio: "3 / 4", display: "flex", alignItems: "center", justifyContent: "center" }}>
                        {imageUrl ? <img src={imageUrl} alt={entity.name} style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : <span style={{ fontSize: 12, color: theme.node.placeholder }}>还没有生成图</span>}
                    </div>

                    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span style={{ fontSize: 11, color: theme.node.muted }}>名称</span>
                        <input value={name} onChange={(event) => setName(event.target.value)} style={inputStyle} />
                    </label>

                    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span style={{ fontSize: 11, color: theme.node.muted }}>别名（英文名 / 其他叫法，逗号分隔）</span>
                        <input value={aliases} placeholder="Mother，妈，母亲大人" onChange={(event) => setAliases(event.target.value)} style={inputStyle} />
                        <span style={{ fontSize: 10, color: theme.node.faint, lineHeight: 1.5 }}>提示词里出现主名或任一个别名，生成时会自动带上这张卡的内容。</span>
                    </label>

                    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span style={{ fontSize: 11, color: theme.node.muted }}>出图提示词</span>
                        <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={6} style={{ ...inputStyle, resize: "vertical", lineHeight: 1.6 }} />
                    </label>

                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                            <span style={{ fontSize: 11, color: theme.node.muted }}>结构化字段</span>
                            <button
                                type="button"
                                onClick={() => setFields((prev) => [...prev, { label: "", value: "" }])}
                                style={{ border: "none", background: "transparent", color: theme.node.muted, cursor: "pointer", fontSize: 11 }}
                            >
                                + 添加字段
                            </button>
                        </div>
                        {fields.map((field, index) => (
                            <div key={index} style={{ display: "flex", gap: 6 }}>
                                <input
                                    value={field.label}
                                    placeholder="字段名"
                                    onChange={(event) => updateField(index, { label: event.target.value })}
                                    style={{ ...inputStyle, width: 96, flex: "none" }}
                                />
                                <input value={field.value} placeholder="内容" onChange={(event) => updateField(index, { value: event.target.value })} style={inputStyle} />
                                <button
                                    type="button"
                                    onClick={() => setFields((prev) => prev.filter((_, i) => i !== index))}
                                    style={{ border: "none", background: "transparent", color: theme.node.faint, cursor: "pointer", fontSize: 12, flex: "none" }}
                                >
                                    删除
                                </button>
                            </div>
                        ))}
                    </div>

                    {entity.sourceText ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            <span style={{ fontSize: 11, color: theme.node.muted }}>剧本原文</span>
                            <div style={{ fontSize: 12, lineHeight: 1.7, color: theme.node.muted, background: theme.node.fill, borderRadius: 8, padding: "8px 10px", maxHeight: 140, overflowY: "auto" }}>{entity.sourceText}</div>
                        </div>
                    ) : null}
                </div>

                <div style={{ display: "flex", gap: 8, padding: 14, borderTop: `1px solid ${theme.node.stroke}` }}>
                    <button
                        type="button"
                        onClick={() => onGenerate(entity)}
                        style={{ flex: 1, height: 34, borderRadius: 8, border: "none", background: theme.node.activeStroke, color: theme.node.panel, cursor: "pointer", fontSize: 13 }}
                    >
                        {entity.status === "generating" ? "生成中…" : "生成图片"}
                    </button>
                    <button
                        type="button"
                        onClick={save}
                        style={{ width: 96, height: 34, borderRadius: 8, border: `1px solid ${theme.node.stroke}`, background: "transparent", color: theme.node.text, cursor: "pointer", fontSize: 13 }}
                    >
                        保存
                    </button>
                </div>
            </div>
        </>
    );
}
