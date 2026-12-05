/**
 * Skill 装载器
 *
 * 解决的问题：四个包合计 32 万字，全塞进一次请求必爆上下文；只读固定几份，又有内容永远读不到。
 *
 * 做法是三层：
 *   1 常驻 —— 每个包的 SKILL.md（入口，永远读）
 *   2 动作必读 —— routes[action] 指定的文件，按小节打分装填
 *   3 检索补充 —— 用当前输入（剧本/灵感）命中的小节，补到预算为止
 *
 * 覆盖率不靠"全都读"，靠"全都有路"：
 *   - 自动路：11 个动作覆盖主线
 *   - 手动路：searchSections() 可检索全库任何小节，点名就注入
 *   - 审计：每次返回 report，记录读了哪些文件、哪些节、哪些因预算没读
 */

export type SkillSection = {
    i: number;
    title: string;
    start: number;
    end: number;
    chars: number;
    keywords: string[];
    summary: string;
};

export type SkillIndex = {
    builtAt: string;
    source: string;
    files: Record<string, { chars: number; sections: SkillSection[] }>;
    routes: Record<string, { packs: string[]; files: string[]; keywords: string; must?: string[] }>;
    packs: Record<string, { files: string[]; chars: number }>;
};

export type SkillLoadReport = {
    action: string;
    budget: number;
    chars: number;
    files: string[];
    sections: Array<{ file: string; title: string; chars: number }>;
    skipped: string[];
};

export type SkillLoadResult = { text: string; report: SkillLoadReport };

const DEFAULT_BUDGET = 22000;
let indexCache: SkillIndex | null = null;
let indexPromise: Promise<SkillIndex | null> | null = null;

/** skill 静态资源的根：跟着 vite base 走，部署到子路径也不会 404 */
function skillBase() {
    const base = String((import.meta as any).env?.BASE_URL || "/").replace(/\/+$/, "");
    return `${base}/skills`;
}

/** 读索引；失败只返回 null，绝不抛错——调用方据此回退到内置规则 */
export async function loadSkillIndex(): Promise<SkillIndex | null> {
    if (indexCache) return indexCache;
    if (indexPromise) return indexPromise;
    indexPromise = (async () => {
        for (const url of [`${skillBase()}/index.json`, "skills/index.json"]) {
            try {
                const res = await fetch(url, { headers: { accept: "application/json" } });
                if (!res.ok) continue;
                const data = (await res.json()) as SkillIndex;
                if (!data?.files || !data?.routes) continue;
                indexCache = data;
                return data;
            } catch {
                // 换下一个地址
            }
        }
        return null;
    })();
    return indexPromise;
}

const norm = (s: string) => String(s || "").replace(/\s+/g, "");

/** 一节值多少分：标题命中权重最高，其次关键词与摘要 */
function scoreSection(sec: SkillSection, keywords: string[], hint: string) {
    let score = 0;
    const title = norm(sec.title);
    for (const raw of keywords) {
        const kw = norm(raw);
        if (!kw) continue;
        if (title.includes(kw)) score += 12;
        else if (sec.keywords.some((k) => norm(k).includes(kw) || kw.includes(norm(k)))) score += 5;
        else if (norm(sec.summary).includes(kw)) score += 2;
        if (hint && norm(hint).includes(kw)) score += 3;
    }
    if (sec.i === 0) score += 4; // 前言通常是总纲
    if (sec.chars > 400 && sec.chars < 1800) score += 2; // 中小节性价比高
    if (sec.chars > 6000) score -= 2; // 超长节容易挤爆预算
    return score;
}

function sectionKey(file: string, sec: SkillSection) {
    return `${file} · ${sec.title}`;
}

/**
 * 按动作装载。
 * @param action routes 里的键，如 "writer.diagnose"
 * @param hint 当前输入（剧本片段、灵感、段内容），用于把命中内容排前面
 * @param extra 点名要读的文件（手动路），会插到必读前面
 */
export async function loadSkillContext(
    action: string,
    opts: { hint?: string; budget?: number; extra?: string[] } = {},
): Promise<SkillLoadResult | null> {
    const index = await loadSkillIndex();
    if (!index) return null;
    const route = index.routes[action];
    if (!route) return null;

    const budget = opts.budget ?? DEFAULT_BUDGET;
    const hint = opts.hint || "";
    const rawKeywords = route.keywords as unknown;
    const keywords = (Array.isArray(rawKeywords) ? rawKeywords.join(" ") : String(rawKeywords || ""))
        .split(/\s+/)
        .filter(Boolean);
    // "文件::标题前缀" 的写法只取该前缀的节；这里先归并成文件路径
    const plain = (spec: string) => spec.split("::")[0];
    const wanted = [...new Set([...(opts.extra || []), ...(route.must || []).map(plain), ...route.files])];

    type Pick = { file: string; sec: SkillSection; score: number; order: number };
    const picks: Pick[] = [];
    const skipped: string[] = [];

    wanted.forEach((file, fileOrder) => {
        const meta = index.files[file];
        if (!meta) {
            skipped.push(`${file}（索引里没有这份）`);
            return;
        }
        const ranked = meta.sections
            .map((sec) => ({ file, sec, score: scoreSection(sec, keywords, hint), order: fileOrder }))
            .sort((a, b) => b.score - a.score || a.sec.i - b.sec.i);
        // 至少取一节，保证这个文件不被整份跳过
        const take = ranked[0];
        if (take) picks.push(take);
        for (const item of ranked.slice(1)) {
            if (item.score > 0) picks.push(item);
        }
    });

    // 装填：分数高的先占预算，但输出时按原顺序拼，保证读起来连贯
    picks.sort((a, b) => b.score - a.score || a.order - b.order);
    const chosen: Pick[] = [];
    let used = 0;
    for (const p of picks) {
        if (used + p.sec.chars > budget) {
            skipped.push(`${sectionKey(p.file, p.sec)}（${p.sec.chars} 字，预算不足）`);
            continue;
        }
        if (chosen.some((c) => c.file === p.file && c.sec.i === p.sec.i)) continue;
        chosen.push(p);
        used += p.sec.chars;
    }
    chosen.sort((a, b) => a.order - b.order || a.sec.start - b.sec.start);

    if (!chosen.length) return null;

    const files = [...new Set(chosen.map((c) => c.file))];
    const parts: string[] = [
        `【本轮参考（按需装载，共 ${used} 字）】`,
        `以下内容摘自项目 skill 库，是本轮任务的判据来源。与后文【本项目口径】冲突时，以【本项目口径】为准。`,
    ];
    for (const file of files) {
        for (const c of chosen.filter((x) => x.file === file)) {
            parts.push("");
            parts.push(`--- ${file} § ${c.sec.title} ---`);
            const raw = await readSectionText(index, file, c.sec);
            parts.push(raw);
        }
    }

    const report: SkillLoadReport = {
        action,
        budget,
        chars: used,
        files,
        sections: chosen.map((c) => ({ file: c.file, title: c.sec.title, chars: c.sec.chars })),
        skipped,
    };
    return { text: parts.join("\n"), report };
}

const fileCache = new Map<string, string[]>();

async function readSectionText(index: SkillIndex, file: string, sec: SkillSection) {
    let lines = fileCache.get(file);
    if (!lines) {
        try {
            const res = await fetch(`${skillBase()}/${file}`);
            if (!res.ok) throw new Error(String(res.status));
            lines = (await res.text()).split("\n");
            fileCache.set(file, lines);
        } catch {
            return `（读取失败：${file}）`;
        }
    }
    return lines.slice(sec.start - 1, sec.end).join("\n").trim();
}

/** 手动路：全库检索小节，任何一节都能被点名读到 */
export async function searchSections(query: string, limit = 8) {
    const index = await loadSkillIndex();
    if (!index) return [];
    const q = String(query || "").trim();
    if (!q) return [];
    const terms = q.split(/\s+/).filter(Boolean);
    const hits: Array<{ file: string; title: string; chars: number; score: number; summary: string }> = [];
    for (const [file, meta] of Object.entries(index.files)) {
        for (const sec of meta.sections) {
            const hay = `${sec.title} ${sec.keywords.join(" ")} ${sec.summary}`;
            let score = 0;
            for (const t of terms) {
                if (norm(sec.title).includes(norm(t))) score += 10;
                else if (norm(hay).includes(norm(t))) score += 4;
            }
            if (score > 0) hits.push({ file, title: sec.title, chars: sec.chars, score, summary: sec.summary });
        }
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** 覆盖率：每份文件是否至少被一个动作路由引用 */
export async function coverageReport() {
    const index = await loadSkillIndex();
    if (!index) return null;
    const routed = new Set<string>();
    for (const r of Object.values(index.routes)) for (const f of r.files) routed.add(f);
    const all = Object.keys(index.files);
    return {
        total: all.length,
        routed: all.filter((f) => routed.has(f)).length,
        manualOnly: all.filter((f) => !routed.has(f)),
        detail: index,
    };
}
