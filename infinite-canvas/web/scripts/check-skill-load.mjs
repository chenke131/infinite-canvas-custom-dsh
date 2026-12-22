/**
 * 装载检查：不跑浏览器，直接把每个动作在预算内的实际装载结果打出来。
 * 用来回答两个问题：一次到底塞了多少字？哪一节没挤进去？
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.resolve(HERE, "..");
const INDEX = path.join(WEB, "public", "skills", "index.json");
const BUDGET = Number(process.env.SKILL_BUDGET || 22000);

const normSpec = (s) => String(s || "").replace(/\s+/g, "");
function parseSpec(spec) {
    const [file, prefixRaw] = spec.split("::");
    const prefixes = prefixRaw ? prefixRaw.split("/").map((p) => normSpec(p)).filter(Boolean) : null;
    return { file, prefixes };
}

const norm = (s) => String(s || "").replace(/\s+/g, "");

function scoreSection(sec, keywords, hint) {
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
    if (sec.i === 0) score += 4;
    if (sec.chars > 400 && sec.chars < 1800) score += 2;
    if (sec.chars > 6000) score -= 2;
    return score;
}

function simulate(index, action, hint = "") {
    const route = index.routes[action];
    const budget = route.budget ?? BUDGET;
    const keywords = (Array.isArray(route.keywords) ? route.keywords.join(" ") : String(route.keywords || ""))
        .split(/\s+/).filter(Boolean);
    const picks = [];
    // 与运行时 skill-loader.ts 一致：must 文件无条件保底（全部小节），files 备选按命中补
    const matchPrefix = (title, prefixes) => !prefixes || prefixes.some((p) => normSpec(title).startsWith(p));
    const pushSections = (file, sections, prefixes, order, must) => {
        const ranked = sections
            .filter((sec) => matchPrefix(sec.title, prefixes))
            .map((sec) => ({ file, sec, score: scoreSection(sec, keywords, hint), order, must }))
            .sort((a, b) => b.score - a.score || a.sec.i - b.sec.i);
        if (!ranked.length) return;
        if (must) { for (const item of ranked) picks.push(item); return; }
        picks.push(ranked[0]);
        for (const item of ranked.slice(1)) if (item.score > 0) picks.push(item);
    };
    const mustMap = new Map();
    for (const spec of route.must || []) { const { file, prefixes } = parseSpec(spec); mustMap.set(file, prefixes); }
    [...mustMap.keys()].forEach((file, order) => {
        const meta = index.files[file];
        if (meta) pushSections(file, meta.sections, mustMap.get(file) || null, order, true);
    });
    [...new Set((route.files || []).map((f) => parseSpec(f).file))].forEach((file, fileOrder) => {
        const meta = index.files[file];
        if (meta) pushSections(file, meta.sections, null, mustMap.size + fileOrder, false);
    });
    picks.sort((a, b) => Number(b.must) - Number(a.must) || b.score - a.score || a.order - b.order);
    const chosen = [];
    const skipped = [];
    let used = 0;
    for (const p of picks) {
        if (used + p.sec.chars > budget) {
            skipped.push(p);
            continue;
        }
        if (chosen.some((c) => c.file === p.file && c.sec.i === p.sec.i)) continue;
        chosen.push(p);
        used += p.sec.chars;
    }
    // 必读被跳过＝链路缺环（新包是环环相扣的，缺一节下游就少一条判据）；
    // 备选被跳过是正常的：那是词库与旧包补充，预算紧时本来就该让位给必读。
    const mustSkipped = skipped.filter((p) => p.must);
    const mustLost = mustSkipped.reduce((s, p) => s + p.sec.chars, 0);
    return { used, chosen, skipped, budget, mustSkipped, mustLost, total: picks.reduce((s, p) => s + p.sec.chars, 0) };
}

const index = JSON.parse(fs.readFileSync(INDEX, "utf8"));
console.log(`预算 ${BUDGET} 字/次　索引 ${Object.keys(index.files).length} 份　动作 ${Object.keys(index.routes).length} 个\n`);

let worst = 0;
const SHOW_SKIP = process.argv.includes("--skip");
const rows = [];
for (const action of Object.keys(index.routes)) {
    const { used, chosen, skipped, total, budget, mustSkipped, mustLost } = simulate(index, action);
    worst = Math.max(worst, used);
    const lost = skipped.reduce((s, p) => s + p.sec.chars, 0);
    const budgetTag = budget !== BUDGET ? ` [路由预算 ${budget}]` : "";
    const margin = budget - used;
    rows.push({ action, used, total, budget, margin, skipped: skipped.length, lost, mustSkipped: mustSkipped.length, mustLost });
    console.log(
        `【${action}】装载 ${used} 字（候选 ${total}）　${chosen.length} 节　未装 ${skipped.length} 节 / ${lost} 字　余量 ${margin} 字（${((margin / budget) * 100).toFixed(1)}%）${budgetTag}` +
            (mustSkipped.length ? `　✗ 必读被跳 ${mustSkipped.length} 节 / ${mustLost} 字` : "　必读 0 跳"),
    );
    if (!SHOW_SKIP) {
        for (const c of chosen) {
            console.log(`   ${String(c.sec.chars).padStart(6)}  ${c.file} § ${c.sec.title}`);
        }
    } else {
        for (const c of [...skipped].sort((a, b) => b.sec.chars - a.sec.chars).slice(0, 12)) {
            console.log(`   ${String(c.sec.chars).padStart(6)}  ${c.file} § ${c.sec.title}`);
        }
    }
    console.log("");
}
const routedBudgets = Object.values(index.routes).map((r) => r.budget ?? BUDGET);
const maxBudget = Math.max(...routedBudgets);
console.log(`最大单次装载 ${worst} 字，${worst <= maxBudget ? "在全局预算内" : "超全局预算"}（各路由预算以行内标注为准，extract.entities 为全读）`);

// 余量最紧的三条：任何一条余量见底，下一次往 SKILL 加字就会静默截断
const tight = [...rows].sort((a, b) => a.margin - b.margin).slice(0, 3);
console.log("\n余量最紧：" + tight.map((r) => `${r.action} 剩 ${r.margin} 字（${((r.margin / r.budget) * 100).toFixed(1)}%）`).join("　|　"));

// 字数不是 token：中文按 1 字 ≈ 0.75 token 粗估，只用来判断离模型窗口还有多远
const worstRow = rows.find((r) => r.used === worst);
console.log(`最重一次约 ${Math.round(worst * 0.75)} token（中文粗估 1 字≈0.75 token），加 maxTokens 16384 输出，模型窗口需 ≥ ${Math.round(worst * 0.75) + 16384} 才不截。`);

const truncated = rows.filter((r) => r.mustSkipped > 0);
if (truncated.length) {
    console.error(`\n✗ 有 ${truncated.length} 条链路的必读判据被预算截掉：${truncated.map((r) => `${r.action}（${r.mustSkipped} 节 / ${r.mustLost} 字）`).join("、")}。` +
        "这些节在真实调用里读不到，链路就缺这一环——抬该路由 budget，或把该表切得更细。");
    process.exitCode = 1;
} else {
    console.log(`\n✓ ${rows.length} 条链路的必读判据全部装入（0 节被跳）；备选被跳属正常，命中才装。`);
}
