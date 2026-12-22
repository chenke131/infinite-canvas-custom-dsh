/**
 * 把外部 SKILL 正本拍一份进项目：web/skills-src/legacy 与 web/skills-src/h3-manga。
 *
 * 目的：换环境（另一台机器、另一台电脑、CI）时没装 SKILL 也能构建和跑漂移守卫。
 * 有外部正本时构建优先用外部正本（保持你编辑 SKILL 的习惯）；项目快照只是兜底。
 * 想打包带走或提交前更新快照，跑：npm run skills:snapshot
 */
import fs from "node:fs";
import path from "node:path";
import { resolveSkillSources, formatMissing, SNAPSHOT, WEB_DIR } from "./skill-sources.mjs";

function walk(dir, base = dir) {
    const out = [];
    for (const name of fs.readdirSync(dir)) {
        if (name.startsWith("_") || name.startsWith(".")) continue;
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        if (st.isDirectory()) out.push(...walk(full, base));
        else if (name.endsWith(".md") || name.endsWith(".txt")) out.push(path.relative(base, full));
    }
    return out;
}

function copyInto(srcDir, destDir) {
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(destDir, { recursive: true });
    let files = 0;
    let bytes = 0;
    for (const rel of walk(srcDir)) {
        const from = path.join(srcDir, rel);
        const to = path.join(destDir, rel);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
        files += 1;
        bytes += fs.statSync(to).size;
    }
    return { files, bytes };
}

const sources = resolveSkillSources();
// 快照只从「外部正本 / 显式 env」拍，不拿快照覆盖快照
const missing = [sources.legacy, sources.manga].filter((s) => !s.dir || s.origin === "snapshot");
if (missing.length) {
    console.error("拍快照失败：找不到可用的外部 SKILL 正本（或当前只命中了项目快照）。");
    console.error("请先设置 H3_SKILLS_SRC / H3_MANGA_SRC，或确认外部正本目录存在。");
    console.error(formatMissing(missing));
    process.exit(1);
}

const legacy = copyInto(sources.legacy.dir, SNAPSHOT.legacy);
const manga = copyInto(sources.manga.dir, SNAPSHOT.manga);
const rel = (p) => path.relative(WEB_DIR, p).split(path.sep).join("/");
console.log(`项目快照已更新：`);
console.log(`  旧四包 ${String(legacy.files).padStart(3)} 份 / ${legacy.bytes} 字节 → ${rel(SNAPSHOT.legacy)}  （源 ${sources.legacy.origin}: ${sources.legacy.dir}）`);
console.log(`  新包   ${String(manga.files).padStart(3)} 份 / ${manga.bytes} 字节 → ${rel(SNAPSHOT.manga)}  （源 ${sources.manga.origin}: ${sources.manga.dir}）`);
