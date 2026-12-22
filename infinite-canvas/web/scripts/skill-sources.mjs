/**
 * SKILL 源定位——build-skill-index.mjs 与 tests/skill-rule-drift.test.ts 共用的唯一入口。
 *
 * 为什么要有这个文件：
 *   以前源路径写死在脚本里（G:\... 和 C:\Users\Administrator\.workbuddy\...）。
 *   换一台机器、换一个用户，路径就不存在；而构建脚本又「静默沿用已有索引」，
 *   于是你以为用着新规则，实际服务的是几个月前生成的副本——这就是「换环境遗留」。
 *
 * 解析顺序（每一类各自独立）：
 *   1. 环境变量 H3_SKILLS_SRC / H3_MANGA_SRC —— 显式指定，只认这一个；
 *      指向不存在的目录直接判为缺失，不再偷偷回退。
 *   2. 外部正本（SKILL 日常编辑处）：
 *        旧四包：G:\豆包和WorkBuddy知识库\...\skills（仅 Windows 默认候选）
 *        新包  ：~/.workbuddy/skills/h3-manga-pipeline/references（用 os.homedir()，不写死用户名）
 *   3. 项目内快照 web/skills-src/legacy 与 web/skills-src/h3-manga —— 跟着仓库走，
 *      新环境没装 SKILL 也能构建/跑守卫测试。
 *
 * 哪一类源缺失都不允许静默降级：调用方必须显式处理（构建脚本直接失败）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = path.resolve(HERE, "..");

/** 项目内快照位置（随仓库走，换环境仍在） */
export const SNAPSHOT = {
    legacy: path.join(WEB_DIR, "skills-src", "legacy"),
    manga: path.join(WEB_DIR, "skills-src", "h3-manga"),
};

/** 外部正本默认候选（按机器/用户自适应，不写死绝对用户名） */
export function externalDefaults() {
    const home = os.homedir();
    return {
        legacy:
            process.platform === "win32"
                ? "G:\\豆包和WorkBuddy知识库\\02.输出区\\WorkBuddy\\H3链路四拆_20261204\\skills"
                : null,
        manga: path.join(home, ".workbuddy", "skills", "h3-manga-pipeline", "references"),
    };
}

function isDir(p) {
    try {
        return fs.statSync(p).isDirectory();
    } catch {
        return false;
    }
}

function resolveOne({ envKey, env, externalDir, snapshotDir }) {
    const explicit = env[envKey];
    if (explicit && explicit.trim()) {
        if (isDir(explicit)) return { dir: path.resolve(explicit), origin: "env", envKey };
        return {
            dir: null,
            origin: "env",
            envKey,
            reason: `${envKey} 指向的目录不存在：${explicit}（显式指定时不回退快照）`,
            candidates: [explicit],
        };
    }
    if (externalDir && isDir(externalDir)) {
        return { dir: externalDir, origin: "external", envKey, candidates: [externalDir, snapshotDir] };
    }
    if (isDir(snapshotDir)) {
        return { dir: snapshotDir, origin: "snapshot", envKey, candidates: [snapshotDir] };
    }
    return {
        dir: null,
        origin: null,
        envKey,
        reason: `${envKey} 未设置，外部正本与项目快照都不存在`,
        candidates: [externalDir, snapshotDir].filter(Boolean),
    };
}

/**
 * 解析两类源目录。
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveSkillSources(env = process.env) {
    const ext = externalDefaults();
    const legacy = resolveOne({
        envKey: "H3_SKILLS_SRC",
        env,
        externalDir: ext.legacy,
        snapshotDir: SNAPSHOT.legacy,
    });
    const manga = resolveOne({
        envKey: "H3_MANGA_SRC",
        env,
        externalDir: ext.manga,
        snapshotDir: SNAPSHOT.manga,
    });
    return {
        legacy,
        manga,
        /** 两类源都可用时才为 true */
        ready: Boolean(legacy.dir && manga.dir),
        missing: [legacy, manga].filter((s) => !s.dir),
    };
}

/** 缺失时的统一可操作提示 */
export function formatMissing(missing, indent = "  ") {
    return missing
        .map((s) => {
            const tried = s.candidates && s.candidates.length ? `\n${indent}  找过：${s.candidates.join(" / ")}` : "";
            return `${indent}- ${s.reason}${tried}`;
        })
        .join("\n");
}
