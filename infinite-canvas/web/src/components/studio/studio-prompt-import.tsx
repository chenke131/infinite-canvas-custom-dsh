import { useRef, useState } from "react";

import { collectPromptFiles, parsePromptFile, type ParsedPromptFile } from "@/lib/studio/prompt-file-import";
import { DEFAULT_PROMPT_ASSET_DIR, loadPromptAssets, loadPromptAssetsFromFiles, type PromptAssetBundle } from "@/lib/studio/prompt-import-assets";

type Props = {
    theme: { node: { panel: string; text: string; muted: string; faint: string; stroke: string; fill: string } };
    onClose: () => void;
    onImport: (parsed: ParsedPromptFile, assets: PromptAssetBundle) => void;
};

export function StudioPromptImport({ theme, onClose, onImport }: Props) {
    const [text, setText] = useState("");
    const [dir, setDir] = useState(DEFAULT_PROMPT_ASSET_DIR);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState("");
    const [error, setError] = useState("");
    const txtRef = useRef<HTMLInputElement | null>(null);
    const folderRef = useRef<HTMLInputElement | null>(null);

    const parsed = parsePromptFile(text);
    const files = collectPromptFiles(parsed);
    const inputStyle = {
        width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${theme.node.stroke}`,
        background: theme.node.fill, color: theme.node.text, fontSize: 12, outline: "none", fontFamily: "inherit",
    };
    const button = (color = theme.node.text, border = theme.node.stroke) => ({
        padding: "0 12px", height: 32, borderRadius: 8, border: `1px solid ${border}`,
        background: "transparent", color, fontSize: 12, cursor: "pointer", flex: "none",
    });

    const runImport = async (fromFiles?: File[]) => {
        if (!parsed.segments.length) { setError("没识别到「## 段XX」分镜段，先选文件或把提示词粘进来。"); return; }
        setBusy(true);
        setError("");
        try {
            const assets = fromFiles
                ? await loadPromptAssetsFromFiles(fromFiles, files.pictures, files.audios, setStatus)
                : await loadPromptAssets(files.pictures, files.audios, dir, setStatus);
            onImport(parsed, assets);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : String(caught));
        } finally {
            setBusy(false);
            setStatus("");
        }
    };

    return (
        <div
            onClick={() => !busy && onClose()}
            style={{ position: "fixed", inset: 0, zIndex: 90, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}
        >
            <div
                onClick={(event) => event.stopPropagation()}
                style={{ width: 680, maxWidth: "100%", maxHeight: "90vh", overflow: "auto", padding: 20, borderRadius: 12, border: `1px solid ${theme.node.stroke}`, background: theme.node.panel, color: theme.node.text, display: "flex", flexDirection: "column", gap: 12 }}
            >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                    <div style={{ fontSize: 15, fontWeight: 600 }}>导入已跑通的分镜提示词</div>
                    <button type="button" onClick={onClose} disabled={busy} style={{ ...button(theme.node.faint), border: "none", fontSize: 18 }}>×</button>
                </div>
                <div style={{ fontSize: 12, color: theme.node.muted, lineHeight: 1.6 }}>
                    按《前18段已经跑完.txt》这类六段式文件导入：正文一字不改，续接/硬切按段头「续接：」还原，资产图按【挂图】顺序与原图文件名自动对号。
                </div>

                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <button type="button" disabled={busy} onClick={() => txtRef.current?.click()} style={{ ...button("#34d399", "#34d399"), fontWeight: 600 }}>
                        选择提示词 TXT
                    </button>
                    <span style={{ fontSize: 11, color: theme.node.faint }}>
                        {parsed.segments.length ? `已识别 ${parsed.segments.length} 段 · ${files.pictures.length} 张图 · ${files.audios.length} 个音色` : "也可以直接把全文粘到下面"}
                    </span>
                </div>
                <input
                    ref={txtRef}
                    type="file"
                    accept=".txt,.md,text/plain"
                    style={{ display: "none" }}
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = "";
                        if (!file) return;
                        void file.text().then((content) => { setText(content); setError(""); });
                    }}
                />
                <textarea
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    rows={6}
                    placeholder="把六段式提示词全文粘贴到这里，或点上方选择 TXT 文件…"
                    style={{ ...inputStyle, resize: "vertical", lineHeight: 1.5 }}
                />

                <label style={{ fontSize: 12, color: theme.node.muted, display: "flex", flexDirection: "column", gap: 6 }}>
                    本机资产图目录（图片在目录内，音色自动找上级目录）
                    <input value={dir} onChange={(event) => setDir(event.target.value)} style={inputStyle} placeholder="C:\Users\Administrator\Desktop\太极\_参考图" />
                </label>

                {parsed.warnings.length ? (
                    <div style={{ fontSize: 11, color: "#fbbf24", lineHeight: 1.6 }}>
                        解析提示：{parsed.warnings.slice(0, 4).join("；")}{parsed.warnings.length > 4 ? `（共 ${parsed.warnings.length} 条）` : ""}
                    </div>
                ) : null}
                {status ? <div style={{ fontSize: 12, color: "#34d399" }}>{status}</div> : null}
                {error ? <div style={{ fontSize: 12, color: "#f87171", lineHeight: 1.6 }}>{error}</div> : null}

                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
                    <button type="button" disabled={busy} onClick={() => folderRef.current?.click()} style={button()}>
                        手动选「太极」文件夹挂图
                    </button>
                    <input
                        ref={folderRef}
                        type="file"
                        multiple
                        // @ts-expect-error 浏览器目录选择属性
                        webkitdirectory=""
                        directory=""
                        style={{ display: "none" }}
                        onChange={(event) => {
                            const list = [...(event.target.files || [])];
                            event.target.value = "";
                            if (list.length) void runImport(list);
                        }}
                    />
                    <button type="button" disabled={busy || !parsed.segments.length} onClick={() => void runImport()} style={{ ...button("#34d399", "#34d399"), fontWeight: 600 }}>
                        {busy ? "导入中…" : `导入 ${parsed.segments.length || ""} 段并挂图`}
                    </button>
                </div>
            </div>
        </div>
    );
}
