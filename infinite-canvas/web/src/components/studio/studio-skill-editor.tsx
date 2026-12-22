import { useEffect, useState } from "react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { cloneSkillAsCustom } from "@/lib/studio/skills";
import type { StudioSkill } from "@/types/studio";

type Props = {
    skill: StudioSkill | null;
    theme: CanvasTheme;
    onClose: () => void;
    /** 保存：内置方案会自动另存为自定义副本 */
    onSave: (skill: StudioSkill) => void;
};

const splitList = (text: string) => text.split(/[,，、/\n]/).map((item) => item.trim()).filter(Boolean);

/** 解析方案编辑器：场次头规则 + 提取提示词 + 字段模板 + 输出约束 */
export function StudioSkillEditor({ skill, theme, onClose, onSave }: Props) {
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [patterns, setPatterns] = useState("");
    const [systemPrompt, setSystemPrompt] = useState("");
    const [characterFields, setCharacterFields] = useState("");
    const [sceneFields, setSceneFields] = useState("");
    const [propFields, setPropFields] = useState("");
    const [maxEntities, setMaxEntities] = useState(30);
    const [includeProps, setIncludeProps] = useState(true);
    const [bilingualNames, setBilingualNames] = useState(false);

    useEffect(() => {
        if (!skill) return;
        setName(skill.name);
        setDescription(skill.description);
        setPatterns(skill.scenePatterns.join("\n"));
        setSystemPrompt(skill.systemPrompt);
        setCharacterFields(skill.fieldTemplates.character.join("，"));
        setSceneFields(skill.fieldTemplates.scene.join("，"));
        setPropFields(skill.fieldTemplates.prop.join("，"));
        setMaxEntities(skill.maxEntities);
        setIncludeProps(skill.includeProps);
        setBilingualNames(skill.bilingualNames);
    }, [skill]);

    if (!skill) return null;

    const save = () => {
        const base = skill.builtin ? cloneSkillAsCustom(skill) : { ...skill };
        onSave({
            ...base,
            name: name.trim() || base.name,
            description: description.trim(),
            scenePatterns: patterns.split("\n").map((item) => item.trim()).filter(Boolean),
            systemPrompt,
            fieldTemplates: {
                character: splitList(characterFields),
                scene: splitList(sceneFields),
                prop: splitList(propFields),
            },
            maxEntities: Math.max(1, Math.min(200, Number(maxEntities) || 30)),
            includeProps,
            bilingualNames,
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
        lineHeight: 1.7,
    } as const;

    const labelStyle = { fontSize: 11, color: theme.node.muted } as const;
    const hintStyle = { fontSize: 10, color: theme.node.faint, lineHeight: 1.6 } as const;

    const toggle = (checked: boolean, onChange: (value: boolean) => void, text: string) => (
        <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
            <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
            <span style={{ fontSize: 12, color: theme.node.text }}>{text}</span>
        </label>
    );

    return (
        <>
            <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.32)", zIndex: 60 }} />
            <div
                style={{
                    position: "fixed",
                    top: 0,
                    right: 0,
                    bottom: 0,
                    width: 560,
                    maxWidth: "94vw",
                    background: theme.node.panel,
                    borderLeft: `1px solid ${theme.node.stroke}`,
                    zIndex: 61,
                    display: "flex",
                    flexDirection: "column",
                }}
            >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 16px", borderBottom: `1px solid ${theme.node.stroke}` }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 14, fontWeight: 500, color: theme.node.text }}>解析方案</span>
                        <span style={{ fontSize: 11, color: theme.node.muted, border: `1px solid ${theme.node.stroke}`, borderRadius: 999, padding: "1px 8px" }}>
                            {skill.builtin ? "内置 · 保存后另存为自定义" : "自定义"}
                        </span>
                    </div>
                    <button type="button" onClick={onClose} style={{ border: "none", background: "transparent", color: theme.node.muted, cursor: "pointer", fontSize: 18, lineHeight: 1 }}>
                        ×
                    </button>
                </div>

                <div style={{ flex: 1, overflowY: "auto", padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
                    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span style={labelStyle}>方案名称</span>
                        <input value={name} onChange={(event) => setName(event.target.value)} style={inputStyle} />
                    </label>

                    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span style={labelStyle}>一句话说明</span>
                        <input value={description} onChange={(event) => setDescription(event.target.value)} style={inputStyle} />
                    </label>

                    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span style={labelStyle}>场次头识别规则（一行一条正则，留空用通用规则）</span>
                        <textarea value={patterns} onChange={(event) => setPatterns(event.target.value)} rows={5} spellCheck={false} style={{ ...inputStyle, resize: "vertical", fontFamily: "ui-monospace, Consolas, monospace", fontSize: 11 }} />
                        <span style={hintStyle}>例：<code>^S\s*\d{"{1,3}"}\b</code> 认 S01/S02（旧稿 P01 同一段）；<code>^第\s*\d+\s*段</code> 认「第 3 段」；<code>^分场\s*\d+[：:]</code> 认「分场1：」。写错的正则会自动跳过。</span>
                    </label>

                    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span style={labelStyle}>提取提示词（基础规则部分）</span>
                        <textarea value={systemPrompt} onChange={(event) => setSystemPrompt(event.target.value)} rows={14} style={{ ...inputStyle, resize: "vertical" }} />
                        <span style={hintStyle}>下面的字段模板、数量上限、英文别名会自动追加到这段提示词后面，不用在这里重复写。</span>
                    </label>

                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        <span style={labelStyle}>字段模板（逗号分隔）</span>
                        <input value={characterFields} onChange={(event) => setCharacterFields(event.target.value)} placeholder="人物：身份锚点，剪影，全身服装" style={inputStyle} />
                        <input value={sceneFields} onChange={(event) => setSceneFields(event.target.value)} placeholder="场景：空间结构，陈设与起手状态，光源光" style={inputStyle} />
                        <input value={propFields} onChange={(event) => setPropFields(event.target.value)} placeholder="道具：唯一识别点，尺寸参照，起手状态" style={inputStyle} />
                    </div>

                    <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        <span style={labelStyle}>实体数量上限</span>
                        <input type="number" min={1} max={200} value={maxEntities} onChange={(event) => setMaxEntities(Number(event.target.value))} style={{ ...inputStyle, width: 120 }} />
                    </label>

                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {toggle(includeProps, setIncludeProps, "抽取道具（关掉只出人物和场景）")}
                        {toggle(bilingualNames, setBilingualNames, "要求英文别名（提示词是全英文时必须开）")}
                    </div>
                </div>

                <div style={{ display: "flex", gap: 8, padding: 16, borderTop: `1px solid ${theme.node.stroke}` }}>
                    <button
                        type="button"
                        onClick={save}
                        style={{ flex: 1, height: 36, borderRadius: 9, border: "none", background: theme.node.activeStroke, color: theme.node.panel, fontSize: 13, cursor: "pointer" }}
                    >
                        保存方案
                    </button>
                    <button type="button" onClick={onClose} style={{ height: 36, padding: "0 18px", borderRadius: 9, border: `1px solid ${theme.node.stroke}`, background: "transparent", color: theme.node.text, fontSize: 13, cursor: "pointer" }}>
                        取消
                    </button>
                </div>
            </div>
        </>
    );
}
