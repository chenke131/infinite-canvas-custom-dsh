/**
 * 把 H3 四包 skill 同步进 public/skills，并生成可检索的小节索引。
 *
 * 为什么要有索引：四个包合计 32 万字，任何一次调用都不可能全塞进上下文。
 * 索引把每份文件切成小节，记录「哪一节、多少字、讲什么」，运行时才能按动作
 * 精确装载，且能校验「有没有哪一节永远读不到」。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const SRC = process.env.H3_SKILLS_SRC || "G:\\豆包和WorkBuddy知识库\\02.输出区\\WorkBuddy\\H3链路四拆_20261204\\skills";
const OUT = path.join(WEB, "public", "skills");

/** 每个动作读哪些文件。路径相对 skills 根目录。 */
const ROUTES = {
    /* must = 本动作的承重内容，按顺序先装，不参与分数竞争（防止被小节点挤掉）
       files = 备选，按命中分数补到预算为止
       "文件::标题前缀" 表示只取该文件里标题以该前缀开头的节 */
    "writer.outline": {
        packs: ["h3-screenwriting"],
        must: [
            "h3-screenwriting/SKILL.md",
            "h3-screenwriting/references/02_构思与淘汰.md",
            "h3-screenwriting/references/03_结构与人物.md",
        ],
        files: [
            "h3-screenwriting/references/04_单场与对白.md",
            "h3-screenwriting/references/13_剧本层必写清单.md",
            "h3-screenwriting/references/08_大师卡.md",
            "h3-screenwriting/references/09_类型与长篇.md",
        ],
        keywords: "构思 淘汰 第一反应 结构 人物 钩子 单场 对白 十类 必写",
    },
    "writer.diagnose": {
        packs: ["h3-screenwriting"],
        must: [
            "h3-screenwriting/SKILL.md",
            "h3-screenwriting/references/05_会诊与修订.md",
            "h3-screenwriting/references/11_样板与闸门记录.md",
        ],
        files: [
            "h3-screenwriting/references/12_下游对齐_十类字段与段节奏.md",
            "h3-screenwriting/references/13_剧本层必写清单.md",
        ],
        keywords: "诊断 会诊 路人复述 症状 修订 判断改到什么程度 判据",
    },
    "writer.checkup": {
        packs: ["h3-screenwriting"],
        must: [
            "h3-screenwriting/SKILL.md",
            "h3-screenwriting/references/06_交付与门.md",
            "h3-screenwriting/references/13_剧本层必写清单.md",
        ],
        files: [
            "h3-screenwriting/references/11_样板与闸门记录.md",
            "h3-screenwriting/references/12_下游对齐_十类字段与段节奏.md",
            "h3-screenwriting/references/10_H3适配裁剪表.md",
        ],
        keywords: "交付门 判据 打勾 十类 必写 四闸门 体检 退回",
    },
    "writer.fix": {
        packs: ["h3-screenwriting"],
        must: [
            "h3-screenwriting/SKILL.md",
            "h3-screenwriting/references/05_会诊与修订.md",
            "h3-screenwriting/references/13_剧本层必写清单.md",
        ],
        files: [
            "h3-screenwriting/references/11_样板与闸门记录.md",
            "h3-screenwriting/references/12_下游对齐_十类字段与段节奏.md",
            "h3-screenwriting/references/10_H3适配裁剪表.md",
        ],
        keywords: "修稿 按诊断改 症状 最小修法 十类 必写 台词 闸门",
    },
    "writer.expand": {
        packs: ["h3-screenwriting"],
        must: [
            "h3-screenwriting/SKILL.md",
            "h3-screenwriting/references/03_结构与人物.md",
            "h3-screenwriting/references/04_单场与对白.md",
        ],
        files: [
            "h3-screenwriting/references/13_剧本层必写清单.md",
            "h3-screenwriting/references/02_构思与淘汰.md",
        ],
        keywords: "扩写 单场 对白 人物 价值转变 动作 可拍",
    },
    "writer.polish": {
        packs: ["h3-screenwriting"],
        must: [
            "h3-screenwriting/SKILL.md",
            "h3-screenwriting/references/04_单场与对白.md",
        ],
        files: [
            "h3-screenwriting/references/13_剧本层必写清单.md",
            "h3-screenwriting/references/11_样板与闸门记录.md",
        ],
        keywords: "台词 对白 打磨 闸门 句长 设定句 承重物件 末句翻面",
    },
    "writer.rewrite": {
        packs: ["h3-screenwriting"],
        must: [
            "h3-screenwriting/SKILL.md",
            "h3-screenwriting/references/03_结构与人物.md",
            "h3-screenwriting/references/04_单场与对白.md",
        ],
        files: [
            "h3-screenwriting/references/13_剧本层必写清单.md",
            "h3-screenwriting/references/02_构思与淘汰.md",
            "h3-screenwriting/references/11_样板与闸门记录.md",
        ],
        keywords: "重写 单场 结构 人物 价值转变 十类 必写 母稿",
    },
    "extract.entities": {
        packs: ["h3-character-bible"],
        must: [
            "h3-character-bible/SKILL.md",
            "h3-character-bible/references/角色圣经卡.md",
        ],
        files: [
            "h3-character-bible/references/资产卡四卡型.md",
            "h3-character-bible/references/物件初始状态.md",
            "h3-character-bible/references/音色卡与配音.md",
            "h3-character-bible/references/场景模板库.md",
            "h3-character-bible/references/空间类型拓扑.md",
            "h3-character-bible/references/房型标配填充.md",
        ],
        keywords: "人物 场景 道具 音色 卡头 起手态 满缺假 形容词 四卡型",
    },
    "shots.plan": {
        packs: ["h3-prompt"],
        must: [
            "h3-prompt/SKILL.md",
            "h3-prompt/references/段落切分与时长预算.md",
            "h3-prompt/references/内容拆解总表.md",
        ],
        files: [
            "h3-prompt/references/时长界定法.md",
            "h3-prompt/references/场景划分与生产批次.md",
        ],
        keywords: "切段 段表 时长 容器 动作链 承接 甜区",
    },
    "shots.write": {
        packs: ["h3-prompt", "h3-storyboard"],
        must: [
            "h3-prompt/references/出词模板.md",
            "h3-storyboard/references/camera-movement.md",
            "h3-storyboard/references/composition.md",
            "h3-storyboard/references/acting.md::J-1",
            "h3-storyboard/references/acting.md::J-2",
            "h3-storyboard/references/acting.md::J-3",
        ],
        files: [
            "h3-prompt/SKILL.md",
            "h3-prompt/references/交付前自检表.md",
            "h3-prompt/references/出片踩坑登记册.md",
            "h3-storyboard/references/acting.md",
            "h3-storyboard/references/18_景别与表演承载.md",
        ],
        keywords: "六段式 锚点卡 事实稿 分镜表 承接 锁定词 自检 塌点 运镜 表演",
    },
    "storyboard.stage": {
        packs: ["h3-storyboard"],
        must: [
            "h3-storyboard/references/17_情绪具象化词典.md",
            "h3-storyboard/references/18_景别与表演承载.md",
            "h3-storyboard/references/camera-movement.md",
            "h3-storyboard/references/composition.md",
            "h3-storyboard/references/acting.md::J-1",
            "h3-storyboard/references/acting.md::J-2",
            "h3-storyboard/references/acting.md::J-3",
        ],
        files: [
            "h3-storyboard/SKILL.md",
            "h3-storyboard/references/directors.md",
            "h3-storyboard/references/acting.md",
            "h3-storyboard/references/appendix.md",
            "h3-storyboard/references/genre-packs.md",
        ],
        keywords: "景别 站位 运镜 构图 表演 光线 镜头 调度 机位",
    },
};

const STOP = new Set(["的", "和", "与", "是", "在", "了", "一", "不", "有", "这", "那", "什么", "怎么", "如何", "以及"]);

function walk(dir, base = dir) {
    const out = [];
    for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) out.push(...walk(full, base));
        else if (name.endsWith(".md")) out.push(path.relative(base, full).split(path.sep).join("/"));
    }
    return out;
}

/** 按标题切小节：## 与 ### 都切；文件开头到第一个标题算第 0 节 */
function splitSections(text) {
    const lines = text.split("\n");
    const heads = [];
    lines.forEach((ln, i) => {
        if (/^#{1,3}\s+\S/.test(ln)) heads.push({ i, title: ln.replace(/^#+\s*/, "").trim() });
    });
    if (!heads.length) return [{ title: "全文", start: 0, end: lines.length, chars: text.length }];

    const marks = heads[0].i === 0 ? heads : [{ i: 0, title: "（前言）" }, ...heads];
    return marks.map((h, k) => {
        const end = k + 1 < marks.length ? marks[k + 1].i : lines.length;
        const body = lines.slice(h.i, end).join("\n");
        return { title: h.title, start: h.i + 1, end, chars: body.length };
    });
}

function keywordsOf(title, body) {
    const bag = new Set();
    title
        .replace(/^[一二三四五六七八九十]+[、.．]/, "")
        .replace(/[（(].*?[)）]/g, "")
        .split(/[\s、，,。·／/|＋+—\-]+/)
        .forEach((w) => {
            const t = w.trim();
            if (t.length >= 2 && t.length <= 8 && !STOP.has(t)) bag.add(t);
        });
    const first = body.split("\n").map((s) => s.replace(/^[>\-\*\s]+/, "").trim()).find((s) => s.length > 12) || "";
    const summary = first.slice(0, 70);
    return { keywords: [...bag].slice(0, 8), summary };
}

function main() {
    if (!fs.existsSync(SRC)) {
        const built = path.join(OUT, "index.json");
        if (fs.existsSync(built)) {
            console.warn(`源目录不可用（${SRC}），沿用已有索引：${built}`);
            return;
        }
        console.error(`源目录不存在，且没有已生成的索引：${SRC}`);
        process.exit(1);
    }
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(OUT, { recursive: true });

    const files = walk(SRC);
    const index = { builtAt: new Date().toISOString(), source: SRC, files: {}, routes: ROUTES, packs: {} };
    let total = 0;

    for (const rel of files) {
        const text = fs.readFileSync(path.join(SRC, rel), "utf8");
        total += text.length;
        const dest = path.join(OUT, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, text, "utf8");

        const sections = splitSections(text).map((s, i) => {
            const body = text.split("\n").slice(s.start - 1, s.end).join("\n");
            const { keywords, summary } = keywordsOf(s.title, body);
            return { i, title: s.title, start: s.start, end: s.end, chars: s.chars, keywords, summary };
        });
        index.files[rel] = { chars: text.length, sections };
        const pack = rel.split("/")[0];
        index.packs[pack] = index.packs[pack] || { files: [], chars: 0 };
        index.packs[pack].files.push(rel);
        index.packs[pack].chars += text.length;
    }

    fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify(index), "utf8");

    // 覆盖率：每一节都要有可达路径
    const routed = new Set();
    for (const r of Object.values(ROUTES)) for (const f of r.files) routed.add(f);
    const orphans = [];
    for (const [rel, meta] of Object.entries(index.files)) {
        if (!routed.has(rel)) orphans.push({ file: rel, reason: "no-route" });
    }

    console.log(`同步 ${files.length} 份 / ${total} 字 → ${OUT}`);
    console.log("各包：");
    for (const [p, m] of Object.entries(index.packs)) console.log(`  ${p.padEnd(22)} ${String(m.files.length).padStart(3)} 份 ${String(m.chars).padStart(7)} 字`);
    console.log(`动作路由：${Object.keys(ROUTES).length} 个`);
    if (orphans.length) {
        console.log(`未进任何动作路由的参考（只能手动点名查，仍可读）：`);
        for (const o of orphans) console.log(`  - ${o.file}`);
    } else {
        console.log("全部文件都有动作路由。");
    }
    const routeChars = {};
    for (const [k, r] of Object.entries(ROUTES)) {
        routeChars[k] = r.files.reduce((s, f) => s + (index.files[f]?.chars || 0), 0);
    }
    console.log("单次必读体量（未含检索补充）：");
    for (const [k, v] of Object.entries(routeChars)) console.log(`  ${k.padEnd(20)} ${String(v).padStart(7)} 字`);
}

main();
