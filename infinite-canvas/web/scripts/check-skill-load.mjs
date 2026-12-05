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
    const keywords = route.keywords.split(/\s+/).filter(Boolean);
    const picks = [];
    route.files.forEach((file, order) => {
        const meta = index.files[file];
        if (!meta) return;
        const ranked = meta.sections
            .map((sec) => ({ file, sec, score: scoreSection(sec, keywords, hint), order }))
            .sort((a, b) => b.score - a.score || a.sec.i - b.sec.i);
        if (ranked[0]) picks.push(ranked[0]);
        for (const item of ranked.slice(1)) if (item.score > 0) picks.push(item);
    });
    picks.sort((a, b) => b.score - a.score || a.order - b.order);
    const chosen = [];
    const skipped = [];
    let used = 0;
    for (const p of picks) {
        if (used + p.sec.chars > BUDGET) {
            skipped.push(p);
            continue;
        }
        if (chosen.some((c) => c.file === p.file && c.sec.i === p.sec.i)) continue;
        chosen.push(p);
        used += p.sec.chars;
    }
    return { used, chosen, skipped, total: picks.reduce((s, p) => s + p.sec.chars, 0) };
}

const index = JSON.parse(fs.readFileSync(INDEX, "utf8"));
console.log(`预算 ${BUDGET} 字/次　索引 ${Object.keys(index.files).length} 份　动作 ${Object.keys(index.routes).length} 个\n`);

let worst = 0;
const SHOW_SKIP = process.argv.includes("--skip");
for (const action of Object.keys(index.routes)) {
    const { used, chosen, skipped, total } = simulate(index, action);
    worst = Math.max(worst, used);
    const lost = skipped.reduce((s, p) => s + p.sec.chars, 0);
    console.log(
        `【${action}】装载 ${used} 字（候选 ${total}）　${chosen.length} 节　未装 ${skipped.length} 节 / ${lost} 字`,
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
console.log(`最大单次装载 ${worst} 字，${worst <= BUDGET ? "在预算内" : "超预算"}`);
