// 剧本导入：把用户手上的文件统一读成纯文本。
// 纯文本类（txt/md/fountain）直接解码（UTF-8 读不通时回退 GBK，中文 Windows 的老 txt 常是 GBK）；
// docx 是 zip 包，用 fflate 解出 word/document.xml 再抽段落；fdx 是 Final Draft 的 XML。
import { strFromU8, unzipSync } from "fflate";

export type ScriptFileFormat = "txt" | "md" | "fountain" | "docx" | "fdx";

export type ScriptFileResult = {
    text: string;
    format: ScriptFileFormat;
    /** 读取时的降级说明（比如编码回退、段落数异常），没有则不显示 */
    warning?: string;
};

const PLAIN_TEXT_FORMATS: Record<string, ScriptFileFormat> = {
    txt: "txt",
    text: "txt",
    md: "md",
    markdown: "md",
    fountain: "fountain",
};

const FORMAT_LABEL: Record<ScriptFileFormat, string> = {
    txt: "TXT",
    md: "Markdown",
    fountain: "Fountain",
    docx: "Word (.docx)",
    fdx: "Final Draft (.fdx)",
};

export function scriptFormatLabel(format: ScriptFileFormat) {
    return FORMAT_LABEL[format] || format;
}

export const SCRIPT_FILE_ACCEPT = ".txt,.md,.markdown,.fountain,.fdx,.docx,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function extensionOf(name: string) {
    const index = name.lastIndexOf(".");
    return index >= 0 ? name.slice(index + 1).toLowerCase() : "";
}

/** UTF-8 解出来有替换符（说明不是 UTF-8）就按 GBK 再解一次 */
async function readPlainText(file: File) {
    const buffer = await file.arrayBuffer();
    const utf8 = new TextDecoder("utf-8").decode(buffer).replace(/^\uFEFF/, "");
    if (!utf8.includes("\uFFFD")) return { text: utf8, warning: undefined as string | undefined };
    try {
        const gbk = new TextDecoder("gbk").decode(buffer).replace(/^\uFEFF/, "");
        return { text: gbk, warning: "按 GBK 编码读取（文件不是 UTF-8）" };
    } catch {
        return { text: utf8, warning: "文件编码无法识别，可能有乱码，建议另存为 UTF-8" };
    }
}

function decodeXmlEntities(value: string) {
    return value.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (raw, code: string) => {
        switch (code) {
            case "lt":
                return "<";
            case "gt":
                return ">";
            case "amp":
                return "&";
            case "quot":
                return '"';
            case "apos":
                return "'";
            default: {
                const point = code.startsWith("#x") ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
                return Number.isFinite(point) ? String.fromCodePoint(point) : raw;
            }
        }
    });
}

/** 从 word/document.xml 里按段落抽文字；<w:br/> 当软换行，<w:tab/> 当制表符 */
export function docxXmlToText(xml: string) {
    const prepared = xml.replace(/<w:tab[^>]*\/>/g, "<w:t>\t</w:t>").replace(/<w:br[^>]*\/>/g, "<w:t>\n</w:t>");
    const lines = prepared.split(/<\/w:p>/).map((paragraph) => Array.from(paragraph.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)).map((match) => decodeXmlEntities(match[1])).join(""));
    return lines
        .join("\n")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

async function readDocx(file: File) {
    const zip = unzipSync(new Uint8Array(await file.arrayBuffer()));
    const entry = zip["word/document.xml"];
    if (!entry) throw new Error("这个 .docx 里没有 word/document.xml，可能不是 Word 文档");
    const text = docxXmlToText(strFromU8(entry));
    if (!text.trim()) throw new Error("docx 里没有读到文字（可能是纯图片扫描件）");
    return text;
}

/** Final Draft：每个 <Paragraph> 一行，内部多个 <Text> 拼接 */
function readFdx(xml: string) {
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("这个 .fdx 解析失败，文件可能损坏");
    const lines = Array.from(doc.getElementsByTagName("Paragraph")).map((paragraph) =>
        Array.from(paragraph.getElementsByTagName("Text"))
            .map((text) => text.textContent || "")
            .join(""),
    );
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 统一入口：按扩展名选读取方式，读不出来直接抛错，交给调用方提示用户 */
export async function readScriptFile(file: File): Promise<ScriptFileResult> {
    const ext = extensionOf(file.name);
    const plain = PLAIN_TEXT_FORMATS[ext];
    if (plain) {
        const { text, warning } = await readPlainText(file);
        if (!text.trim()) throw new Error("文件是空的");
        return { text, format: plain, warning };
    }
    if (ext === "docx") {
        return { text: await readDocx(file), format: "docx" };
    }
    if (ext === "fdx") {
        const { text } = await readPlainText(file);
        return { text: readFdx(text), format: "fdx" };
    }
    if (ext === "doc") throw new Error("旧版 .doc 是二进制格式读不了，请在 Word 里另存为 .docx 或 .txt");
    if (ext === "pdf") throw new Error("PDF 请先把文字复制出来，或转成 .docx / .txt");
    if (ext === "wps") throw new Error("WPS 格式请另存为 .docx 或 .txt");
    throw new Error(`不支持 .${ext || "未知"} 格式，可用 TXT / MD / Fountain / docx / fdx`);
}
