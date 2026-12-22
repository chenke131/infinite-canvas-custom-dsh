import { useEffect, useMemo, useRef, useState } from "react";

import { buildEntityImagePrompt } from "@/lib/studio/studio-generate";
import { hasLatinAlias } from "@/lib/studio/entity-mentions";
import { CHARACTER_FIELD_LABELS, PROP_FIELD_LABELS, SCENE_FIELD_LABELS } from "@/lib/studio/skills";
import type { CanvasTheme } from "@/lib/canvas-theme";
import { resolveImageUrl } from "@/services/image-storage";
import { STUDIO_ENTITY_KIND_LABEL, type StudioEntity, type StudioEntityField } from "@/types/studio";

type Props = {
    entity: StudioEntity | null;
    theme: CanvasTheme;
    style: string;
    /** 全片 LOOK（导演风格包），与出图时一致，不传则只按项目风格 */
    look?: string;
    onClose: () => void;
    onGenerate: (entity: StudioEntity, promptOverride?: string) => void;
    /** 写回卡片：改名、别名、字段、提示词都走这里（落进项目存档） */
    onPatch?: (id: string, patch: Partial<StudioEntity>) => void;
};

function compileDraft(entity: StudioEntity | null, style: string, look?: string): string {
    if (!entity) return "";
    if (entity.promptLocked) return entity.prompt;
    try {
        return buildEntityImagePrompt(entity, style, look);
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}

/** 字段模板：新增字段时的候选项，与提取端同源（改名会让出图/配音静默取空） */
const LABELS_OF: Record<StudioEntity["kind"], readonly string[]> = {
    character: CHARACTER_FIELD_LABELS,
    scene: SCENE_FIELD_LABELS,
    prop: PROP_FIELD_LABELS,
};

export function StudioEntityEditor({ entity, theme, style, look, onClose, onGenerate, onPatch }: Props) {
    const [imageUrl, setImageUrl] = useState("");
    const [draft, setDraft] = useState(() => compileDraft(entity, style, look));
    const [name, setName] = useState(entity?.name || "");
    const [aliasText, setAliasText] = useState((entity?.aliases || []).join("，"));
    const aliasParts = aliasText.split(/[,，、/\s]+/).map((item) => item.trim()).filter(Boolean);
    const aliasMissingLatin = !hasLatinAlias(aliasParts);
    const [fields, setFields] = useState<StudioEntityField[]>(entity?.fields || []);
    const [newLabel, setNewLabel] = useState("");
    const [newValue, setNewValue] = useState("");
    const textRef = useRef<HTMLTextAreaElement>(null);
    /** 卡面改动标记：关闭前要拦一道，避免改了一半就丢 */
    const dirtyRef = useRef(false);
    const [dirty, setDirty] = useState(false);
    const markDirty = () => {
        dirtyRef.current = true;
        setDirty(true);
    };

    // 卡片切换时同步封面图与定稿文本；同一张卡被外部改（重新生成出图）时不重置正在编辑的内容
    useEffect(() => {
        if (!entity) return;
        let alive = true;
        setImageUrl("");
        if (entity.coverImage) {
            resolveImageUrl(entity.coverImage)
                .then((value) => {
                    if (alive) setImageUrl(value);
                })
                .catch(() => undefined);
        }
        setDraft(compileDraft(entity, style, look));
        setName(entity.name);
        setAliasText((entity.aliases || []).join("，"));
        setFields(entity.fields || []);
        dirtyRef.current = false;
        setDirty(false);
        return () => {
            alive = false;
        };
        // 只按卡片 id 重置：改字段会更新 entity 对象，不能因此清掉未保存的草稿
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [entity?.id, style, look]);

    // 框高度随文字实时自适应：内容多就撑高，不在 textarea 内部出滚动条
    const resizeTextarea = () => {
        const el = textRef.current;
        if (!el) return;
        el.style.height = "auto";
        el.style.height = `${el.scrollHeight}px`;
    };
    useEffect(() => {
        resizeTextarea();
    }, [draft]);
    // 挂载后字体与换行落定，再兜底量一次，避免重开时停在最小高度
    useEffect(() => {
        if (!entity) return;
        resizeTextarea();
        const raf = requestAnimationFrame(resizeTextarea);
        const timer = setTimeout(resizeTextarea, 120);
        return () => {
            cancelAnimationFrame(raf);
            clearTimeout(timer);
        };
    }, [entity]);

    const labelOptions = useMemo(() => (entity ? [...LABELS_OF[entity.kind]] : []), [entity?.kind]);

    /** 资产画廊：封面 + 所有已生成/已上传的图，去重后按封面优先排 */
    const gallery = useMemo(
        () => Array.from(new Set([entity?.coverImage, ...(entity?.images || [])].filter(Boolean) as string[])),
        [entity?.coverImage, entity?.images],
    );
    const [thumbs, setThumbs] = useState<Record<string, string>>({});
    useEffect(() => {
        let alive = true;
        for (const key of gallery) {
            if (thumbs[key] !== undefined) continue;
            resolveImageUrl(key)
                .then((url) => {
                    if (alive) setThumbs((current) => ({ ...current, [key]: url || "" }));
                })
                .catch(() => undefined);
        }
        return () => {
            alive = false;
        };
        // 只按画廊清单重跑：thumbs 是它自己的产物，不能进依赖，否则每次都重解析
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [gallery]);

    if (!entity) return null;

    const requestClose = () => {
        if (dirtyRef.current && !window.confirm("卡面还有没保存的改动，关闭会丢掉。确定关闭？")) return;
        onClose();
    };

    // 审核微调：draft 只用于本次出图，立即生效；不写回卡片、不置 promptLocked，因此不影响以后重新提取/出图。
    const generateWithDraft = () => onGenerate(entity, draft.trim());

    const saveFields = () => {
        if (!onPatch) return;
        const clean = fields
            .map((field) => ({ label: String(field.label || "").trim(), value: String(field.value || "").trim() }))
            .filter((field) => field.label && field.value);
        const aliases = aliasText
            .split(/[,，、/\s]+/)
            .map((item) => item.trim())
            .filter(Boolean);
        onPatch(entity.id, { name: name.trim() || entity.name, aliases, fields: clean });
        dirtyRef.current = false;
        setDirty(false);
    };

    const savePrompt = () => {
        if (!onPatch) return;
        // 明确保存过的整段提示词置 promptLocked：以后重新提取不会把它覆盖掉
        onPatch(entity.id, { prompt: draft.trim(), promptLocked: true });
        dirtyRef.current = false;
        setDirty(false);
    };

    const patchField = (index: number, value: string) => {
        setFields((current) => current.map((field, at) => (at === index ? { ...field, value } : field)));
        markDirty();
    };

    const removeField = (index: number) => {
        setFields((current) => current.filter((_field, at) => at !== index));
        markDirty();
    };

    const addField = () => {
        const label = newLabel.trim();
        const value = newValue.trim();
        if (!label || !value) return;
        setFields((current) => {
            const at = current.findIndex((field) => String(field.label || "").trim() === label);
            return at >= 0 ? current.map((field, index) => (index === at ? { ...field, value } : field)) : [...current, { label, value }];
        });
        setNewLabel("");
        setNewValue("");
        markDirty();
    };

    /** 删一张资产图：封面被删就顺位拿下一张，图没了卡面也不会指着空文件 */
    const removeImage = (key: string) => {
        if (!onPatch) return;
        if (!window.confirm("删除这张资产图？删掉要重新出图或重新上传，不可恢复。")) return;
        const rest = (entity.images || []).filter((item) => item !== key);
        const cover = entity.coverImage === key ? rest[0] : entity.coverImage;
        onPatch(entity.id, { images: rest, coverImage: cover || undefined });
        setThumbs((current) => {
            const next = { ...current };
            delete next[key];
            return next;
        });
        setImageUrl(cover ? thumbs[cover] || "" : "");
    };

    const inputStyle = {
        width: "100%",
        boxSizing: "border-box",
        background: theme.node.fill,
        border: `1px solid ${theme.node.stroke}`,
        borderRadius: 8,
        color: theme.node.text,
        fontSize: 12,
        padding: "7px 9px",
        outline: "none",
        fontFamily: "inherit",
    } as const;

    const smallBtn = {
        height: 26,
        padding: "0 10px",
        borderRadius: 6,
        border: `1px solid ${theme.node.stroke}`,
        background: "transparent",
        color: theme.node.muted,
        fontSize: 11,
        cursor: "pointer",
        whiteSpace: "nowrap",
    } as const;

    return (
        <>
            <div onClick={requestClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.32)", zIndex: 60 }} />
            <div
                style={{
                    position: "fixed",
                    top: 0,
                    right: 0,
                    bottom: 0,
                    width: 460,
                    maxWidth: "94vw",
                    background: theme.node.panel,
                    borderLeft: `1px solid ${theme.node.stroke}`,
                    zIndex: 61,
                    display: "flex",
                    flexDirection: "column",
                }}
            >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderBottom: `1px solid ${theme.node.stroke}` }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <span style={{ fontSize: 14, fontWeight: 500, color: theme.node.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entity.name}</span>
                        <span style={{ fontSize: 11, color: theme.node.muted, border: `1px solid ${theme.node.stroke}`, borderRadius: 999, padding: "1px 8px", flex: "none" }}>
                            {STUDIO_ENTITY_KIND_LABEL[entity.kind]}
                        </span>
                    </div>
                    <button type="button" onClick={requestClose} style={{ border: "none", background: "transparent", color: theme.node.muted, cursor: "pointer", fontSize: 18, lineHeight: 1 }}>
                        ×
                    </button>
                </div>

                <div style={{ flex: 1, overflowY: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
                    <div style={{ borderRadius: 10, overflow: "hidden", background: theme.node.fill, aspectRatio: "3 / 4", display: "flex", alignItems: "center", justifyContent: "center", flex: "0 0 auto", maxHeight: 300 }}>
                        {imageUrl ? <img src={imageUrl} alt={entity.name} style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : <span style={{ fontSize: 12, color: theme.node.placeholder }}>还没有生成图</span>}
                    </div>

                    {gallery.length ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            <span style={{ fontSize: 11, color: theme.node.muted }}>
                                资产图 {gallery.length} 张 · 点缩略图放大看；卡面、送画布、参考图都按「封面」那张走
                            </span>
                            <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
                                {gallery.map((key) => {
                                    const isCover = key === entity.coverImage;
                                    return (
                                        <div
                                            key={key}
                                            style={{
                                                position: "relative",
                                                width: 76,
                                                height: 76,
                                                flex: "0 0 auto",
                                                borderRadius: 8,
                                                overflow: "hidden",
                                                border: `1px solid ${isCover ? theme.node.activeStroke : theme.node.stroke}`,
                                                background: theme.node.fill,
                                            }}
                                        >
                                            {thumbs[key] ? (
                                                <img
                                                    src={thumbs[key]}
                                                    alt={entity.name}
                                                    onClick={() => setImageUrl(thumbs[key])}
                                                    title="点一下在左边大图看"
                                                    style={{ width: "100%", height: "100%", objectFit: "cover", cursor: "zoom-in" }}
                                                />
                                            ) : (
                                                <span style={{ display: "flex", width: "100%", height: "100%", alignItems: "center", justifyContent: "center", fontSize: 10, color: theme.node.placeholder }}>读取中</span>
                                            )}
                                            {onPatch && !isCover ? (
                                                <button
                                                    type="button"
                                                    onClick={() => onPatch(entity.id, { coverImage: key })}
                                                    title="设为封面（卡面、送画布、参考图都用这张）"
                                                    style={{ position: "absolute", left: 2, bottom: 2, height: 18, padding: "0 5px", border: "none", borderRadius: 4, background: "rgba(0,0,0,.62)", color: "#fff", fontSize: 10, cursor: "pointer" }}
                                                >
                                                    设为封面
                                                </button>
                                            ) : null}
                                            {onPatch ? (
                                                <button
                                                    type="button"
                                                    onClick={() => removeImage(key)}
                                                    title="删除这张图"
                                                    style={{ position: "absolute", top: 2, right: 2, width: 18, height: 18, border: "none", borderRadius: 4, background: "rgba(0,0,0,.62)", color: "#f87171", fontSize: 12, lineHeight: 1, cursor: "pointer", padding: 0 }}
                                                >
                                                    ×
                                                </button>
                                            ) : null}
                                        </div>
                                    );
                                })}
                            </div>
                            {entity.voiceKey ? (
                                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: theme.node.muted }}>
                                    <span>配音：{entity.voiceName || entity.voiceKey}</span>
                                    {onPatch ? (
                                        <button type="button" onClick={() => onPatch(entity.id, { voiceKey: undefined, voiceName: undefined })} style={{ ...smallBtn, height: 22, color: "#f87171" }}>
                                            清除配音
                                        </button>
                                    ) : null}
                                </div>
                            ) : null}
                        </div>
                    ) : null}

                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ fontSize: 11, color: theme.node.muted }}>卡面（改名／别名／字段会直接写进项目）</span>
                            {onPatch ? (
                                <button type="button" onClick={saveFields} disabled={!dirty} style={{ ...smallBtn, marginLeft: "auto", borderColor: dirty ? "#34d399" : undefined, color: dirty ? "#34d399" : theme.node.faint, opacity: dirty ? 1 : 0.6 }}>
                                    保存卡面
                                </button>
                            ) : null}
                        </div>
                        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <span style={{ fontSize: 11, color: theme.node.faint }}>名称（正文、配音、送画布都按这个名字找卡）</span>
                            <input
                                value={name}
                                onChange={(event) => {
                                    setName(event.target.value);
                                    markDirty();
                                }}
                                style={inputStyle}
                            />
                        </label>
                        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                            <span style={{ fontSize: 11, color: theme.node.faint }}>英文名／其他叫法（逗号分隔；出词靠它把 Subject 对回这张卡）</span>
                            <input
                                value={aliasText}
                                onChange={(event) => {
                                    setAliasText(event.target.value);
                                    markDirty();
                                }}
                                placeholder="例：A Xing，阿星，星子"
                                style={inputStyle}
                            />
                            {aliasMissingLatin ? (
                                <span style={{ fontSize: 11, color: "#f59e0b", lineHeight: 1.5 }}>
                                    至少补一个英文/拼音写法：正文是英文，只有中文名对不上 Subject 编号，送画布会被身份闸拦住。
                                </span>
                            ) : null}
                        </label>

                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2 }}>
                            <span style={{ fontSize: 11, color: theme.node.muted }}>字段（label 是下游取值键，改名会让出图/配音取空）</span>
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            {fields.length ? (
                                fields.map((field, index) => (
                                    <div key={`${field.label}-${index}`} style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
                                        <span style={{ width: 104, flex: "none", fontSize: 11, color: theme.node.muted, paddingTop: 8, lineHeight: 1.4, wordBreak: "break-all" }}>{field.label}</span>
                                        <textarea
                                            value={field.value}
                                            onChange={(event) => patchField(index, event.target.value)}
                                            rows={2}
                                            spellCheck={false}
                                            style={{ ...inputStyle, flex: 1, resize: "vertical", lineHeight: 1.6 }}
                                        />
                                        <button type="button" onClick={() => removeField(index)} title="删掉这一栏" style={{ ...smallBtn, height: 30, padding: "0 8px", color: "#f87171" }}>
                                            ×
                                        </button>
                                    </div>
                                ))
                            ) : (
                                <span style={{ fontSize: 11, color: theme.node.faint }}>这张卡还没有字段，可在下面补。</span>
                            )}
                        </div>
                        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <input
                                value={newLabel}
                                onChange={(event) => setNewLabel(event.target.value)}
                                list={`labels-${entity.id}`}
                                placeholder="字段名"
                                style={{ ...inputStyle, width: 116, flex: "none" }}
                            />
                            <datalist id={`labels-${entity.id}`}>
                                {labelOptions.map((label) => (
                                    <option key={label} value={label} />
                                ))}
                            </datalist>
                            <input value={newValue} onChange={(event) => setNewValue(event.target.value)} placeholder="字段值" style={{ ...inputStyle, flex: 1 }} />
                            <button type="button" onClick={addField} disabled={!newLabel.trim() || !newValue.trim()} style={{ ...smallBtn, height: 30, opacity: !newLabel.trim() || !newValue.trim() ? 0.5 : 1 }}>
                                加
                            </button>
                        </div>
                    </div>

                    <label style={{ display: "flex", flexDirection: "column", gap: 6, flex: "0 0 auto" }}>
                        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            <span style={{ fontSize: 11, color: theme.node.muted }}>出图提示词（与生成图片时一字不差）</span>
                            {onPatch ? (
                                <button type="button" onClick={savePrompt} style={{ ...smallBtn, marginLeft: "auto" }}>
                                    保存提示词到卡片
                                </button>
                            ) : null}
                        </span>
                        <textarea
                            ref={textRef}
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                            spellCheck={false}
                            style={{ ...inputStyle, resize: "none", lineHeight: 1.6, minHeight: 96, overflowY: "hidden", flexShrink: 0 }}
                        />
                        <span style={{ fontSize: 10, color: theme.node.faint, lineHeight: 1.6 }}>
                            「用改后内容生成」只对本次出图生效、不改卡；要让以后的提取与出图都用这版，点「保存提示词到卡片」。
                        </span>
                    </label>
                </div>

                <div style={{ display: "flex", gap: 8, padding: 14, borderTop: `1px solid ${theme.node.stroke}` }}>
                    <button
                        type="button"
                        onClick={generateWithDraft}
                        title="用当前文本框里的内容立即出图，只影响本次，不改卡片、不锁定以后"
                        style={{ flex: 1, height: 34, borderRadius: 8, border: "none", background: theme.node.activeStroke, color: theme.node.panel, cursor: "pointer", fontSize: 13 }}
                    >
                        {entity.status === "generating" ? "生成中…" : "用改后内容生成"}
                    </button>
                    <button
                        type="button"
                        onClick={requestClose}
                        style={{ width: 72, height: 34, borderRadius: 8, border: `1px solid ${theme.node.stroke}`, background: "transparent", color: theme.node.text, cursor: "pointer", fontSize: 13 }}
                    >
                        关闭
                    </button>
                </div>
            </div>
        </>
    );
}
