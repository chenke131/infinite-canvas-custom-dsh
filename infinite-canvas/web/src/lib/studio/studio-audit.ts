import { checkPrompt, carryOverIssues, closingFrameIssues } from "@/lib/studio/prompt-check";
import { checkBoard } from "@/lib/studio/studio-board";
import { sceneAnchors, tailOf } from "@/lib/studio/storyboard";
import type { StudioEntity, StudioScene, StudioShot } from "@/types/studio";

/**
 * 出片体检：把全剧每段的机械闸门结果聚合成「按段打分 + 逐条建议」。
 *
 * 判据完全来自工作台自己的闸门（checkBoard / checkPrompt / carryOver / closingFrame），
 * 不引入弃淤的三段式 audit——它的口径和 h3-manga 六段式冲突。
 * 纯函数、零副作用、可单测；点某条建议只定位到该段，真正的修复仍走组件里既有的一键纠错/重出。
 */

export type AuditSeverity = "blocker" | "warning";

export type AuditIssue = {
    /** 归属段号，如 S01 */
    no: string;
    /** 段 id，供 UI 定位 */
    shotId: string;
    /** 根因层：回到哪一层修 */
    layer: "board" | "prompt" | "assets";
    severity: AuditSeverity;
    /** 闸门原文 */
    message: string;
    /** 人话建议：怎么改 */
    suggestion: string;
};

export type ShotAudit = {
    no: string;
    shotId: string;
    title: string;
    score: number;
    issues: AuditIssue[];
    stage: "empty" | "board" | "prompt" | "passed";
};

export type StudioAuditReport = {
    score: number;
    total: number;
    passed: number;
    shots: ShotAudit[];
    issues: AuditIssue[];
    checkedAt: string;
};

/** 把闸门原文归到根因层 + 给出改法。用词保守，不替用户改内容。 */
function classifyIssue(message: string, no: string, shotId: string, layerHint: "board" | "prompt"): AuditIssue {
    const layer: AuditIssue["layer"] = /Subject|资产|设定卡|对号|缺图/.test(message) ? "assets" : layerHint;
    let severity: AuditSeverity = "warning";
    let suggestion: string;
    if (/没交代旧人怎么离场|没写新人怎么入画/.test(message)) {
        severity = "blocker";
        suggestion = "回分镜表第 1 镜动作链写清旧人怎么离场（走出画面哪侧／退到陈设后／转身出门）或新人从哪入画（推门进来／从哪侧走进），再点「自动纠错」；离场的人不许再写进收束。";
    } else if (/排了 \d+ 镜|末镜|1\.2|1\.5|9\.6|时间|续接段第一镜|断面/.test(message)) {
        severity = "blocker";
        suggestion = "回分镜表改时间/镜数：合并碎镜到 3 镜以内，首镜按段界起点、末镜收束，然后重出本段。";
    } else if (/六段|顺序|summary|台词|。|中文|混/.test(message)) {
        severity = "blocker";
        suggestion = "重出本段正文，按六段式固定顺序写，summary 不写台词，句末用句号。";
    } else if (/Subject|资产|设定卡|对号|缺图/.test(message)) {
        severity = "blocker";
        suggestion = "回「设定」按分镜提示词反推设定卡，给本段每个在场主体补齐一张卡和一张图，再重出本段对号。";
    } else if (/承接|尾帧|收束|closing|carry/i.test(message)) {
        suggestion = "只补收束/承接句即可，不必整段重出；或重出本段让末镜定格与上段收束对齐。";
    } else {
        suggestion = "选中本段看具体问题，点「自动纠错」或重出本段。";
    }
    return { no, shotId, layer, severity, message, suggestion };
}

export type AuditInput = {
    shots: StudioShot[];
    entities: StudioEntity[];
    scenes: StudioScene[];
};

/**
 * 跑一遍全剧体检。每段先查分镜表结构，再查正文六段/收束/承接；
 * 分数按问题加权（blocker 扣 20、warning 扣 8），最低 0，全过 100。
 */
export function auditStoryboard({ shots, entities, scenes }: AuditInput): StudioAuditReport {
    const audits: ShotAudit[] = shots.map((shot, index) => {
        const scene = scenes.find((entry) => entry.index === shot.sceneIndex);
        const anchors = sceneAnchors(entities, scene);
        const board = (shot.board || "").trim();
        const text = (shot.text || "").trim();
        const issues: AuditIssue[] = [];
        let stage: ShotAudit["stage"] = "passed";

        if (!board) {
            issues.push({ no: shot.no, shotId: shot.id, layer: "board", severity: "blocker", message: "本段没有分镜表", suggestion: "先给本段排镜，再出词。" });
            stage = "empty";
        } else {
            const prevShot = index > 0 ? shots[index - 1] : undefined;
            const prevBoard = prevShot && prevShot.sceneIndex === shot.sceneIndex ? prevShot.board || "" : "";
            for (const message of checkBoard(board, { anchors, prevBoard })) issues.push(classifyIssue(message, shot.no, shot.id, "board"));
        }

        if (!text) {
            if (board) {
                issues.push({ no: shot.no, shotId: shot.id, layer: "prompt", severity: "blocker", message: "本段没有六段式正文", suggestion: "点「出词（本段）」编译正文。" });
                if (stage === "passed") stage = "board";
            }
        } else {
            const prev = index > 0 ? shots[index - 1] : undefined;
            const sameScene = Boolean(prev && prev.sceneIndex === shot.sceneIndex && prev.text);
            const prevTail = sameScene ? tailOf(prev!) : "";
            const gateMessages = [...checkPrompt(text), ...closingFrameIssues(text), ...(prevTail ? carryOverIssues(text, prevTail) : [])];
            for (const message of gateMessages) issues.push(classifyIssue(message, shot.no, shot.id, "prompt"));
            if (stage === "passed" && gateMessages.length) stage = "prompt";
        }

        const penalty = issues.reduce((sum, issue) => sum + (issue.severity === "blocker" ? 20 : 8), 0);
        return { no: shot.no, shotId: shot.id, title: shot.title || "", score: Math.max(0, 100 - penalty), issues, stage };
    });

    const allIssues = audits.flatMap((item) => item.issues);
    const passed = audits.filter((item) => !item.issues.length).length;
    const overall = shots.length ? Math.round(audits.reduce((sum, item) => sum + item.score, 0) / shots.length) : 100;
    return { score: overall, total: shots.length, passed, shots: audits, issues: allIssues, checkedAt: new Date().toISOString() };
}
