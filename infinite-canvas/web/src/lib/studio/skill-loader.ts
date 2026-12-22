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
    routes: Record<string, { packs: string[]; files: string[]; keywords: string; must?: string[]; budget?: number }>;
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
let indexFetchedAt = 0;
/** 索引缓存的有效期：重建技能包后，最迟一分钟内本轮就能读到新规则，不必重启页面 */
const INDEX_TTL = 60_000;

/** skill 静态资源的根：跟着 vite base 走，部署到子路径也不会 404 */
function skillBase() {
    const base = String((import.meta as any).env?.BASE_URL || "/").replace(/\/+$/, "");
    return `${base}/skills`;
}

/** 读索引；失败只返回 null，绝不抛错——调用方据此回退到内置规则 */
export async function loadSkillIndex(): Promise<SkillIndex | null> {
    if (indexCache && Date.now() - indexFetchedAt < INDEX_TTL) return indexCache;
    if (indexPromise) return indexPromise;
    indexPromise = (async () => {
        const prevVersion = indexCache?.builtAt;
        for (const url of [`${skillBase()}/index.json?t=${Date.now()}`, "skills/index.json"]) {
            try {
                const res = await fetch(url, { headers: { accept: "application/json" }, cache: "no-store" });
                if (!res.ok) continue;
                const data = (await res.json()) as SkillIndex;
                if (!data?.files || !data?.routes) continue;
                indexCache = data;
                indexFetchedAt = Date.now();
                // 版本变了就把正文缓存清掉，否则页面里还留着上一版规则
                if (prevVersion && prevVersion !== data.builtAt) fileCache.clear();
                // 版本必须打出来：规则改了但页面没刷、或浏览器缓存了旧包时，看这一行就知道模型读到的是哪一版
                console.info(`[skill-loader] 技能索引版本 ${data.builtAt}（${Object.keys(data.files).length} 份）`);
                return data;
            } catch {
                // 换下一个地址
            }
        }
        // 两个地址都取不到索引：显式告警，回退到工作台内置规则，不再静默
        console.warn(
            "[skill-loader] skill 索引 index.json 读不到（网络/路径/未构建），本轮已回退到工作台内置规则；判据可能不全，请检查 public/skills 是否由 build-skill-index 生成。",
        );
        return null;
    })();
    // 取完就松手，否则 indexPromise 一直挂着，TTL 到期也拿不回新版
    indexPromise.finally(() => {
        indexPromise = null;
    });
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
    if (!route) {
        console.warn(`[skill-loader] 动作「${action}」在路由表里没有条目，回退到工作台内置规则`);
        return null;
    }

    // 预算优先级：调用方显式指定 > 路由数据层配置（如 extract.entities 全读）> 默认值
    const budget = opts.budget ?? route.budget ?? DEFAULT_BUDGET;
    const hint = opts.hint || "";
    const rawKeywords = route.keywords as unknown;
    const keywords = (Array.isArray(rawKeywords) ? rawKeywords.join(" ") : String(rawKeywords || ""))
        .split(/\s+/)
        .filter(Boolean);
    // "文件::前缀1/前缀2" 的写法只取该文件里标题命中任一前级的节
    const parseSpec = (spec: string) => {
        const [file, prefixRaw] = spec.split("::");
        const prefixes = prefixRaw ? prefixRaw.split("/").map((p) => norm(p)).filter(Boolean) : null;
        return { file, prefixes };
    };
    // must = 承重内容：小节无条件保底装入，不参与分数竞争，防止被小节点挤掉
    const mustMap = new Map<string, string[] | null>();
    for (const spec of route.must || []) {
        const { file, prefixes } = parseSpec(spec);
        mustMap.set(file, prefixes);
    }
    const optionalSpecs = [...new Set([...(opts.extra || []), ...route.files.map((f) => parseSpec(f).file)])];

    type Pick = { file: string; sec: SkillSection; score: number; order: number; must: boolean };
    const picks: Pick[] = [];
    const skipped: string[] = [];

    const matchPrefix = (title: string, prefixes: string[] | null) =>
        !prefixes || prefixes.some((p) => norm(title).startsWith(p));

    const pushSections = (file: string, sections: SkillSection[], prefixes: string[] | null, order: number, must: boolean) => {
        const ranked = sections
            .filter((sec) => matchPrefix(sec.title, prefixes))
            .map((sec) => ({ file, sec, score: scoreSection(sec, keywords, hint), order, must }))
            .sort((a, b) => b.score - a.score || a.sec.i - b.sec.i);
        if (!ranked.length) return;
        if (must) {
            // 必读文件：该前缀下所有小节保底装入，不只取得分最高的一节
            for (const item of ranked) picks.push(item);
            return;
        }
        // 备选文件：至少取一节，其余只收得分大于 0 的
        picks.push(ranked[0]);
        for (const item of ranked.slice(1)) {
            if (item.score > 0) picks.push(item);
        }
    };

    [...mustMap.keys()].forEach((file, order) => {
        const meta = index.files[file];
        if (!meta) {
            skipped.push(`${file}（索引里没有这份）`);
            return;
        }
        pushSections(file, meta.sections, mustMap.get(file) || null, order, true);
    });
    optionalSpecs.forEach((file, fileOrder) => {
        const meta = index.files[file];
        if (!meta) {
            skipped.push(`${file}（索引里没有这份）`);
            return;
        }
        pushSections(file, meta.sections, null, mustMap.size + fileOrder, false);
    });

    // 装填：必读节先占预算，备选节再按分数补；输出时按原顺序拼，保证读起来连贯
    picks.sort((a, b) => Number(b.must) - Number(a.must) || b.score - a.score || a.order - b.order);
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
            // 带上索引版本：重新构建后 builtAt 变了，浏览器缓存里的旧正文自动作废
            const ver = encodeURIComponent(String(index.builtAt || ""));
            const res = await fetch(`${skillBase()}/${file}${ver ? `?v=${ver}` : ""}`);
            if (!res.ok) throw new Error(String(res.status));
            lines = (await res.text()).split("\n");
            fileCache.set(file, lines);
        } catch (err) {
            console.warn(`[skill-loader] 技能节文本读取失败：${file}`, err);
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

/** "文件::前缀" 的 spec 只取文件部分 */
const specFile = (spec: string) => spec.split("::")[0];

/** 汇总所有动作路由实际引用到的文件（files 与 must 都算有路），供覆盖率与单测复用 */
export function collectRoutedFiles(routes: SkillIndex["routes"]): Set<string> {
    const routed = new Set<string>();
    for (const r of Object.values(routes)) {
        for (const f of r.files) routed.add(specFile(f));
        for (const m of r.must || []) routed.add(specFile(m));
    }
    return routed;
}

/** 覆盖率：每份文件是否至少被一个动作路由引用（files 与 must 都算有路） */
export async function coverageReport() {
    const index = await loadSkillIndex();
    if (!index) return null;
    const routed = collectRoutedFiles(index.routes);
    const all = Object.keys(index.files);
    return {
        total: all.length,
        routed: all.filter((f) => routed.has(f)).length,
        manualOnly: all.filter((f) => !routed.has(f)),
        detail: index,
    };
}
