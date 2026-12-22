/**
 * Skill 工具层
 *
 * 解决的是「系统提示词有上限、技能内容没上限」这一对矛盾：
 * 技能正文不预先塞进提示词，而是让模型自己调 skill_list / skill_read 去查。
 * 工具返回值不占系统提示词的配额，所以装多少份、多少字都不受限制。
 *
 * 只读 public/skills 下索引里登记过的文件，路径不走 `..`，出不了这个目录。
 */

import { loadSkillIndex, type SkillIndex } from "./skill-loader";

export type SkillToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

/** 单次读取上限：超过就要求用 section 缩小范围，防止一次把上下文灌满 */
const MAX_READ_CHARS = 40000;

function skillBase() {
    const base = String((import.meta as any).env?.BASE_URL || "/").replace(/\/+$/, "");
    return `${base}/skills`;
}

/** 给模型看的工具声明（OpenAI 标准格式） */
export function skillTools() {
    return [
        {
            type: "function" as const,
            function: {
                name: "skill_list",
                description:
                    "列出项目技能包以及每个包里有哪些文件。不确定某件事该查哪份文件时，先调这个。不传参数则列出全部包。",
                parameters: {
                    type: "object",
                    properties: {
                        pack: { type: "string", description: "包名，如 h3-screenwriting；留空则列出全部" },
                    },
                    required: [],
                },
            },
        },
        {
            type: "function" as const,
            function: {
                name: "skill_read",
                description:
                    "读取技能包里的文件正文。先用 skill_list 看清有哪些文件。文件很长时，用 section 只取某一节（标题关键词匹配）。",
                parameters: {
                    type: "object",
                    properties: {
                        pack: { type: "string", description: "包名，如 h3-manga" },
                        file: { type: "string", description: "包内相对路径，如 豆包交付给buddy_总纲与闸门卷/33_六段式闸门检查表.txt" },
                        section: { type: "string", description: "可选。只要标题包含这个词的那一节，如「六段正文骨架」" },
                    },
                    required: ["pack", "file"],
                },
            },
        },
    ];
}

type IndexFile = SkillIndex["files"][string];

function filesOfPack(index: SkillIndex, pack: string) {
    const key = String(pack || "").trim().replace(/\/+$/, "");
    const hit = Object.keys(index.packs || {}).find((p) => p === key || p.replace(/^h3-/, "") === key.replace(/^h3-/, ""));
    const root = hit || key;
    return Object.keys(index.files)
        .filter((f) => f.startsWith(`${root}/`))
        .sort();
}

function describePack(index: SkillIndex, pack: string) {
    const files = filesOfPack(index, pack);
    if (!files.length) return null;
    const total = files.reduce((s, f) => s + (index.files[f]?.chars || 0), 0);
    const lines = files.map((f) => {
        const meta = index.files[f];
        const titles = meta.sections
            .map((s) => s.title)
            .filter((t) => t && t !== "（前言）")
            .slice(0, 12);
        return `- ${f.replace(`${pack}/`, "")}（${meta.chars} 字）${titles.length ? `\n  含：${titles.join(" / ")}` : ""}`;
    });
    return `【${pack}】共 ${files.length} 份 / ${total} 字\n${lines.join("\n")}`;
}

async function readSkillFile(index: SkillIndex, file: string): Promise<string> {
    const lines: string[] = [];
    const meta: IndexFile | undefined = index.files[file];
    if (!meta) throw new Error(`技能库里没有这份文件：${file}`);
    const res = await fetch(`${skillBase()}/${file}`);
    if (!res.ok) throw new Error(`读取失败（${res.status}）：${file}`);
    const text = await res.text();
    const all = text.split("\n");
    return all.join("\n");
}

function pickSection(text: string, section: string) {
    const lines = text.split("\n");
    const heads: Array<{ i: number; title: string }> = [];
    lines.forEach((ln, i) => {
        if (/^#{1,3}\s+\S/.test(ln)) heads.push({ i, title: ln.replace(/^#+\s*/, "").trim() });
    });
    const kw = String(section || "").replace(/\s+/g, "");
    if (!kw) return text;
    const idx = heads.findIndex((h) => h.title.replace(/\s+/g, "").includes(kw));
    if (idx < 0) {
        throw new Error(`这份文件里没有标题包含「${section}」的小节。可用小节：${heads.map((h) => h.title).slice(0, 20).join(" / ")}`);
    }
    const start = heads[idx].i;
    const end = idx + 1 < heads.length ? heads[idx + 1].i : lines.length;
    return lines.slice(start, end).join("\n");
}

/** 执行一次工具调用，返回给模型的文本 */
export async function runSkillTool(name: string, rawArgs: string): Promise<string> {
    let args: Record<string, unknown> = {};
    try {
        args = rawArgs ? JSON.parse(rawArgs) : {};
    } catch {
        return `参数不是合法 JSON：${rawArgs}`;
    }
    const index = await loadSkillIndex();
    if (!index) return "技能库索引读不到（/skills/index.json 不可用），本轮请按已有常识作答。";

    try {
        if (name === "skill_list") {
            const pack = String(args.pack || "").trim();
            if (pack) {
                const one = describePack(index, pack);
                if (!one) return `没有这个包：${pack}。现有包：${Object.keys(index.packs || {}).join(" / ")}`;
                return one;
            }
            return Object.keys(index.packs || {})
                .map((p) => describePack(index, p))
                .filter(Boolean)
                .join("\n\n");
        }
        if (name === "skill_read") {
            const pack = String(args.pack || "").trim();
            let file = String(args.file || "").trim();
            if (!pack || !file) return "skill_read 需要 pack 和 file 两个参数。先调 skill_list 看清单。";
            if (!file.startsWith(`${pack}/`)) file = `${pack}/${file.replace(/^\/+/, "")}`;
            if (!index.files[file]) {
                const near = Object.keys(index.files)
                    .filter((f) => f.startsWith(`${pack}/`))
                    .slice(0, 15);
                return `没有这份文件：${file}。这个包里可选：${near.join(" / ")}`;
            }
            let text = await readSkillFile(index, file);
            const section = String(args.section || "").trim();
            if (section) text = pickSection(text, section);
            if (text.length > MAX_READ_CHARS) {
                return `${text.slice(0, MAX_READ_CHARS)}\n\n（已截断：全文 ${text.length} 字，只给了前 ${MAX_READ_CHARS} 字。要看后面，请用 section 参数指定小节标题。）`;
            }
            return text || "（这份文件是空的）";
        }
        return `没有这个工具：${name}`;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}
