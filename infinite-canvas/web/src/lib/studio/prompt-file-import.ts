// 外部 H3 六段式分镜提示词文件 → 工作台段列表。
// 只读文本、不生成、不改原文；段号/时长/镜数/续接/挂图/挂音/六段式全部照原文件解析出来。

export type PromptFilePicture = { no: number; file: string };
export type PromptFileAudio = { no: number; file: string };

export type ParsedPromptSegment = {
    /** 原段号，如 01 / 04A / 18 */
    no: string;
    /** 段标题，如 清晨弃狗·车进乡道 */
    title: string;
    /** 段长（秒），如 10 / 8 */
    duration: number;
    /** 镜数 */
    shotCount: number;
    /** 续接的段号；空串表示硬切起头 */
    continuesFrom: string;
    /** 续接 = continue（接上一段 latent），硬切 = cut */
    cutKind: "continue" | "cut";
    /** 【挂图】按 N 排序 */
    pictures: PromptFilePicture[];
    /** 【挂音】按 AudioN 排序 */
    audios: PromptFileAudio[];
    /** 六段式正文（不含 ``` 围栏，内容与原文一致） */
    text: string;
    /** subject_definitions 里定义的 Subject 编号 */
    subjectNos: number[];
};

export type ParsedPromptFile = {
    header: string;
    segments: ParsedPromptSegment[];
    warnings: string[];
};

const SECTIONS = [
    "subject_definitions",
    "summary",
    "retention_analysis",
    "detailed_description",
    "overall_soundscape",
    "non_diegetic_music",
] as const;

function parsePictureLine(line: string): PromptFilePicture[] {
    return line
        .replace(/^【挂图】\s*/, "")
        .split(/[｜|]/)
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => {
            const m = /^(\d+)\s*[=＝]\s*(.+)$/.exec(item);
            return m ? { no: Number(m[1]), file: m[2].trim() } : null;
        })
        .filter((item): item is PromptFilePicture => Boolean(item))
        .sort((a, b) => a.no - b.no);
}

function parseAudioLine(line: string): PromptFileAudio[] {
    const body = line.replace(/^【挂音】\s*/, "").trim();
    if (!body || /^无(?:$|[（(])/.test(body)) return [];
    return body
        .split(/[｜|]/)
        .map((item) => item.trim())
        .filter(Boolean)
        .map((item) => {
            const m = /^Audio\s*(\d+)\s*[=＝]\s*([^\s（(]+)/i.exec(item);
            return m ? { no: Number(m[1]), file: m[2].trim() } : null;
        })
        .filter((item): item is PromptFileAudio => Boolean(item))
        .sort((a, b) => a.no - b.no);
}

/** 取代码围栏里的六段式正文；没有围栏时退回整段去掉非六段式前后说明 */
function extractSixSectionBody(body: string): string {
    const fenced = /```(?:text)?\s*\n([\s\S]*?)\n```/i.exec(body);
    const raw = fenced ? fenced[1] : body;
    const start = raw.search(/^\s*subject_definitions\s*[:：]/im);
    if (start < 0) return raw.trim();
    return raw.slice(start).trim();
}

/**
 * 解析六段式分镜提示词文件。
 * 兼容 `## 段01｜标题｜10s｜2镜｜续接：无` 与 `-----` 分隔的常见写法；
 * 正文一字不改，只剥掉 Markdown 代码围栏。
 */
export function parsePromptFile(input: string): ParsedPromptFile {
    const text = String(input || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const warnings: string[] = [];
    const headEnd = text.search(/^##\s*段/m);
    const header = headEnd >= 0 ? text.slice(0, headEnd).trim() : "";
    if (headEnd < 0) return { header, segments: [], warnings: ["没找到「## 段XX」段头"] };

    const chunks = text.slice(headEnd).split(/^##\s*段/m).slice(1);
    const segments: ParsedPromptSegment[] = [];

    for (const chunk of chunks) {
        const lines = chunk.split("\n");
        const headLine = lines[0] || "";
        const noMatch = /^([^｜|\s]+)/.exec(headLine.trim());
        const no = noMatch ? noMatch[1].trim() : "";
        const titleMatch = /[｜|]\s*([^｜|\n]+?)\s*[｜|]/.exec(headLine);
        const title = titleMatch ? titleMatch[1].trim() : "";
        const durMatch = /(\d+(?:\.\d+)?)\s*s\b/i.exec(headLine);
        const duration = durMatch ? Number(durMatch[1]) : 10;
        const shotsMatch = /(\d+)\s*镜/.exec(headLine);
        const shotCount = shotsMatch ? Number(shotsMatch[1]) : 0;
        const contMatch = /续接\s*[:：]\s*([^\n｜|]*)/.exec(headLine);
        const contRaw = contMatch ? contMatch[1].trim() : "";
        const continuesFrom = contRaw && contRaw !== "无" ? contRaw : "";

        const pictureLine = lines.find((line) => /^【挂图】/.test(line.trim())) || "";
        const audioLine = lines.find((line) => /^【挂音】/.test(line.trim())) || "";
        const pictures = parsePictureLine(pictureLine);
        const audios = parseAudioLine(audioLine);
        const body = extractSixSectionBody(chunk);
        const missing = SECTIONS.filter((section) => !new RegExp(`^\\s*${section}\\s*[:：]`, "im").test(body));
        if (missing.length) warnings.push(`段${no} 缺少六段式字段：${missing.join("、")}`);

        const defStart = body.search(/^\s*subject_definitions\s*[:：]/im);
        const defEnd = body.search(/^\s*summary\s*[:：]/im);
        const defBlock = defStart >= 0 ? body.slice(defStart, defEnd > defStart ? defEnd : undefined) : body;
        const subjectNos = [...new Set([...defBlock.matchAll(/^\s*<Subject\s+(\d+)>/gm)].map((m) => Number(m[1])))];
        if (pictures.length && subjectNos.length !== pictures.length) {
            warnings.push(`段${no} 挂图 ${pictures.length} 张、<Subject> 定义 ${subjectNos.length} 个，数量不一致`);
        }
        if (pictures.some((pic) => pic.no > subjectNos.length)) {
            warnings.push(`段${no} 存在超出 <Subject> 编号范围的挂图`);
        }

        segments.push({
            no,
            title,
            duration,
            shotCount,
            continuesFrom,
            cutKind: segments.length === 0 || !continuesFrom ? "cut" : "continue",
            pictures,
            audios,
            text: body,
            subjectNos,
        });
    }
    return { header, segments, warnings };
}

/** 汇总整份文件用到的资产文件名（按首次出现顺序） */
export function collectPromptFiles(parsed: ParsedPromptFile): {
    pictures: string[];
    audios: string[];
} {
    const pictures: string[] = [];
    const audios: string[] = [];
    for (const seg of parsed.segments) {
        for (const pic of seg.pictures) if (!pictures.includes(pic.file)) pictures.push(pic.file);
        for (const audio of seg.audios) if (!audios.includes(audio.file)) audios.push(audio.file);
    }
    return { pictures, audios };
}
