// 出词后机械自检：按新包《H3 多参考提示词骨架》全局规则 + 《33 六段式闸门检查表》逐项查。
// 纯字符串进出，零依赖，可单独跑自检（与 studio-board.ts 同构，避免测试拖浏览器链）。
// 每条判据结尾带「回哪一层／哪一环」，闸门报错自己就能追到上游，不必再猜。
// 数值判据统一取自 h3-rules（唯一可执行源），本文件不再硬编码秒数/镜数。

import {
    CONTINUE_LEAD,
    TIME_MAX_END,
    TIME_MIN_LAST,
    TIME_MIN_SHOT,
    MAX_SHOTS_PER_SEGMENT,
    timecode,
} from "./h3-rules";

const SEGMENT_KEYS = [
    "subject_definitions",
    "summary",
    "retention_analysis",
    "detailed_description",
    "overall_soundscape",
    "non_diegetic_music",
] as const;

/** 六段闸门：每段都要有；报错按新包链路写明回哪一环（A14 出词 / A11 时间 / A6 动作链 / A15 资产…） */
export function checkPrompt(text: string): string[] {
    const issues: string[] = [];
    const raw = String(text || "");

    /* ---------- 一、六段骨架（骨架·全局规则：顺序固定、段名不译、不新增段） ---------- */
    const positions: Record<string, number> = {};
    for (const key of SEGMENT_KEYS) {
        const m = new RegExp(`^\\s*${key}\\s*[:：]`, "im").exec(raw);
        if (!m) issues.push(`缺 ${key}（回 A14 出词：六段一段不许少，段名不译）`);
        else positions[key] = m.index ?? 0;
    }
    const present = SEGMENT_KEYS.filter((key) => positions[key] !== undefined);
    if (present.length === SEGMENT_KEYS.length) {
        const ordered = [...present].sort((a, b) => positions[a] - positions[b]);
        if (ordered.join(",") !== SEGMENT_KEYS.join(",")) {
            issues.push("六段顺序不对——固定 subject_definitions → summary → retention_analysis → detailed_description → overall_soundscape → non_diegetic_music（回 A14 重排）");
        }
    }
    const between = (from: string, to: string) => {
        const a = positions[from];
        const b = positions[to];
        if (a === undefined) return "";
        return raw.slice(a, b !== undefined && b > a ? b : undefined);
    };

    /* ---------- 二、第六段不许空（33 表六段检查单·第六段） ---------- */
    if (positions.non_diegetic_music !== undefined) {
        const music = raw
            .slice(positions.non_diegetic_music)
            .replace(/^\s*non_diegetic_music\s*[:：]/im, "")
            .trim();
        if (!music) issues.push("non_diegetic_music 不许空——没有配乐就写 N/A（33 表第六段；回 A14）");
    }

    /* ---------- 三、summary 不写台词原文（骨架 summary 规则） ---------- */
    const summary = between("summary", "retention_analysis");
    if (/<d>|\[Chinese\]/i.test(summary)) issues.push("summary 不写台词原文——台词只进 detailed_description 的 <d>（回 A14）");

    /* ---------- 四、时间轴（33 表【四】时间戳求和 / 骨架全局规则） ---------- */
    const times = [...raw.matchAll(/At\s+(\d{2}):(\d{2})\.(\d{3})/g)].map((m) => Number(m[1]) * 60 + Number(m[2]) + Number(m[3]) / 1000);
    if (/\[Shot\s+1\][^\n]*\bAt\s+\d{2}:\d{2}\.\d{3}/i.test(raw)) {
        issues.push("[Shot 1] 不带时间戳——后续镜才写 [Shot N] At 00:XX.XXX（骨架·全局规则；回 A14）");
    }
    // 同场续接段内扣（骨架「时间戳内扣」）：段首起幅句出现即按续接算，时间轴从 CONTINUE_LEAD 起步
    const lead = /The segment opens on the carried-over closing frame of the previous segment/i.test(raw) ? CONTINUE_LEAD : 0;
    // 段内「一镜到底」是合法结构（新包骨架：单 shot 不带 At 时间戳），只有切了镜才必须有时间块
    const detailBody = between("detailed_description", "overall_soundscape");
    const shotMarks = [...detailBody.matchAll(/^\s*\[Shot\s+(\d+)\]/gm)].map((m) => Number(m[1]));
    const multiShot = shotMarks.length > 1;
    if (multiShot && times.length < shotMarks.length - 1) issues.push("切了镜却没有时间块（多镜段除首镜外每个切点都要 At 00:XX.XXX；回 A11 时间）");
    for (let i = 1; i < times.length; i += 1) {
        if (times[i] < times[i - 1]) {
            issues.push("时间码倒退了（回 A11 时间）");
            break;
        }
    }
    if (times.length && Math.max(...times) > TIME_MAX_END) issues.push(`最后一个时间点晚于 ${timecode(TIME_MAX_END)}，H3 会吃掉收尾（回 A11 时间）`);
    // 镜数与每镜时长（判据见 h3-rules：最多 MAX_SHOTS_PER_SEGMENT 镜、末镜 ≥ TIME_MIN_LAST 秒）
    // 出词模型常为了「给下一段留尾帧」私自加一个尾巴镜，只剩半秒的镜头会被 H3 压成一闪，整段像快进。
    if (shotMarks.length > MAX_SHOTS_PER_SEGMENT) {
        issues.push(`正文排了 ${shotMarks.length} 个 [Shot]——一段最多 ${MAX_SHOTS_PER_SEGMENT} 镜（台词扳机／动作爆发／对手反应）；多出来的并进相邻镜或拆到下一段，收束定格写在末镜句尾，不许另起一镜给下一段留尾帧（回 A10 镜头／A14 编译不许增镜）`);
    }
    if (multiShot && times.length) {
        const sorted = [...times].sort((a, b) => a - b);
        // 续接段时间轴从 CONTINUE_LEAD 起：切点跟着顺延；首镜时长 = 第一个切点 − CONTINUE_LEAD
        const early = lead > 0 && sorted[0] < lead;
        if (early) {
            issues.push(`续接段第一个切点早于内扣起点 ${CONTINUE_LEAD}s（写的是 ${sorted[0].toFixed(3)}s）——续接段时间轴从 ${CONTINUE_LEAD} 起步、切点在这个基数上顺延，不是从 0 起（回 A11 时间）`);
        }
        for (let i = 0; i < sorted.length && !early; i += 1) {
            const start = i === 0 ? lead : sorted[i - 1];
            const span = sorted[i] - start;
            if (span < TIME_MIN_SHOT) {
                issues.push(`第 ${i + 1} 镜只有 ${span.toFixed(1)} 秒（不足 ${TIME_MIN_SHOT} 秒）——切太碎 H3 会压成一闪、整段像快进；并进相邻镜或把时间点重分（回 A11 时间／A10 镜头）`);
                break;
            }
        }
        const lastStart = sorted[sorted.length - 1];
        const lastSpan = TIME_MAX_END - lastStart;
        if (lastSpan < TIME_MIN_LAST) {
            const stamp = timecode(lastStart);
            issues.push(`最后一镜从 ${stamp} 才起，只分到 ${lastSpan.toFixed(1)} 秒（末镜要 ≥${TIME_MIN_LAST} 秒）——H3 只能闪帧，整段像被快进；把这一镜并进上一镜或整体重分时间（回 A11 时间／A10 镜头）`);
        }
    }
    // 33 表【四】2「时间戳求和」比的是本段自己的段长，不是固定 10.125 秒：
    // 32 表明说「段长由动作链收束点定，10 秒是容器上限不是配额，走不满照实写、不凑数」，
    // 35 表也说 3–5 秒静镜常见；所以这里不再设 8.6 秒这类固定下限，短段不报。
    if (!/\[Shot\s+1\]/.test(raw)) issues.push("缺 [Shot 1]（回 A14）");

    /* ---------- 五、格式硬项（33 表第一段“写成清单”；骨架·全局规则） ---------- */
    if (/^```/m.test(raw)) issues.push("带代码围栏（回 A14 去围栏）");
    if (/^\s*\|.*\|\s*$/m.test(raw)) issues.push("正文混了表格竖线（回 A14 去表）");

    /* ---------- 六、台词块：<d>[Chinese] …。</d> 句末一律「。」（35 表 + 骨架） ---------- */
    for (const m of raw.matchAll(/<d>([\s\S]*?)<\/d>/g)) {
        const body = m[1].trim();
        const spoken = body.replace(/^\[[^\]]*\]\s*/, "").trim();
        if (!spoken) continue;
        if (/[？！?!]/.test(spoken) || /\.\s*$/.test(spoken) || !spoken.endsWith("。")) {
            issues.push(`台词标点不合规（句末一律全角「。」，不用问号／感叹号／半角句点）：${spoken.slice(0, 18)}…（回 A12 台词）`);
            break;
        }
    }

    /* ---------- 六之二、同一句台词只出一次（收口表 02 三·3 / A12 台词） ---------- */
    // 排镜表把一句词抄进多镜、或出词自己重复时，H3 会把这句念两遍/三遍；这里按原文（去空白标点）查重。
    {
        const shots = [...detailBody.matchAll(/^\s*\[Shot\s+(\d+)\]/gm)].map((m) => ({ no: Number(m[1]), at: m.index ?? 0 }));
        const shotOf = (pos: number) => {
            let no = 1;
            for (const shot of shots) {
                if (shot.at <= pos) no = shot.no;
                else break;
            }
            return no;
        };
        const seen = new Map<string, { no: number }>();
        for (const m of detailBody.matchAll(/<d>([\s\S]*?)<\/d>/g)) {
            const line = m[1].replace(/^\s*\[[^\]]*\]\s*/, "").trim();
            const norm = line.replace(/[\s\u3000]/g, "").replace(/[，。！？、；：,.!?;:"“”'‘’（）()《》〈〉【】\[\]…—\-–~·]/g, "");
            if (norm.length < 2) continue;
            const shotNo = shotOf(m.index ?? 0);
            const first = seen.get(norm);
            if (!first) {
                seen.set(norm, { no: shotNo });
                continue;
            }
            const where = first.no === shotNo ? `第 ${shotNo} 镜内` : `第 ${shotNo} 镜与第 ${first.no} 镜`;
            issues.push(`${where}重复了同一句台词「${line.slice(0, 24)}」——同一句台词只写进它实际开口的那一镜，另一处删掉（收口表 02·三·3 台词只出一次；回 A12 台词）`);
            break;
        }
    }

    /* ---------- 七、引用完整性（33 表【四】名词比对 / 第三段“不许引用不存在的图”） ---------- */
    const defs = between("subject_definitions", "summary");
    if (defs) {
        const ids = (chunk: string, tag: string) => new Set([...chunk.matchAll(new RegExp(`<${tag}\\s+(\\d+)>`, "g"))].map((m) => m[1]));
        const definedSubjects = ids(defs, "Subject");
        const definedPictures = ids(defs, "Picture");
        const definedAudios = ids(defs, "Audio");
        const outside = raw.replace(defs, " ");
        for (const no of ids(outside, "Subject")) {
            if (!definedSubjects.has(no)) {
                issues.push(`正文用了未定义的 <Subject ${no}>——subject_definitions 里没这一号（回 A14；无图人物不占 <Subject> 号）`);
                break;
            }
        }
        for (const no of ids(outside, "Audio")) {
            if (!definedAudios.has(no)) {
                issues.push(`正文用了未定义的 <Audio ${no}>——subject_definitions 里没这一路音频（回 A13 音频资产）`);
                break;
            }
        }
        for (const no of ids(raw, "Picture")) {
            if (!definedPictures.has(no)) {
                issues.push(`引用了不存在的 <Picture ${no}>——图没号就别写（33 表第三段；回 A15 资产）`);
                break;
            }
        }
        const subject1 = /<Subject\s+1>[^\n]*/i.exec(defs)?.[0] || "";
        if (!subject1) issues.push("subject_definitions 缺 <Subject 1>（场景必须第 1 号；回 A14）");
        else if (!/\bLOCATION\b/i.test(subject1)) issues.push("<Subject 1> 必须写成 LOCATION（<Subject 1> is the LOCATION in <Picture 1>；回 A14）");
    }

    /* ---------- 八、收束定格（骨架「编译前自检闸门」：逐段检查结尾是否写了收束定格） ---------- */
    // 33 表【四】4「主体计数」不在此做机械拦截：新包说的是「一个 shot 一个主动作焦点主体」，
    // 不是「画面里只能出现一个人」；双人对白／一人说一人听都是合法镜头，靠编号机械计数会误杀。
    // 这条留在 33 表第四段自检里由模型审查判定。
    const detailed = between("detailed_description", "overall_soundscape");
    if (detailed) {
        if (!/closing\s+(freeze|state)/i.test(detailed)) {
            issues.push("本段缺失收束——结尾没写 Closing freeze（站位／视线／双手持物／躯干体态／面部状态／背景残局，续接段含光线、景别；回 A6/A7 表演）");
        }
    }

    /* ---------- 九、除台词原句外不许有中文（骨架·全局规则） ---------- */
    const cleaned = raw
        .replace(/\(S\d+\)[^\n]*/g, "")
        .replace(/<d>[\s\S]*?<\/d>/g, "")
        .replace(/<Audio\s+\d+>[^\n]*/g, "")
        .replace(/["“][^"”]*["”]/g, "");
    if (/[\u4e00-\u9fa5]/.test(cleaned)) issues.push("英文段落里混了中文（回 A14；除台词与原文引号文字外全英文）");

    /* ---------- 十、发力动作兜底（33 表第四段动作链 / 03 物理接触） ---------- */
    const bodyText = raw
        .replace(/<d>[\s\S]*?<\/d>/g, "")
        .replace(/\b(camera\s+)?(pushes?\s+in|push\s+in|tracks?|tracking|pans?|arc|tilts?|crane|dolly)\b/gi, " ");
    if (/\b(push|pull|grab|grip|press|shove|slam|strike|hit|carry|lift|throw|flip|wrestle|grapple|pry|drag|haul)s?\b/i.test(bodyText)) {
        if (!/(leg|foot|knee|waist|hip|shoulder|arm|weight|brac|lurch|stagger|stead|heel|toe)/i.test(bodyText)) {
            issues.push("发力动作缺身体支撑链线索（腿／脚／腰／肩／重心／蹬伸／稳住；回 A6 动作链／A8 接触）");
        }
        if (!/(slide|scrape|skid|tilt|tip|topple|stop|bounce|roll|rest|crash|bang|recoil|shift|drop|fall)/i.test(bodyText)) {
            issues.push("受力对象缺位移与结束结果线索（滑动／擦地／撞停／回弹／滚落／静止；回 A6 动作链／A8 接触）");
        }
    }
    return issues;
}

/**
 * 同场续接 —— 口径按新包 01_H3多参考提示词骨架 §八「续接段的四处差别」：
 *   1) retention 首帧登记： [Shot 1] first frame: fully_preserved - [上段尾帧逐条复述].
 *   2) 起幅句三处同文（summary 首句 / retention 首帧行 / detailed 开头）：
 *      The segment opens on the carried-over closing frame of the previous segment:
 *      后接九项字段复述：站位/朝向/视线对象/双手与持物/躯干体态/面部状态/背景残局/光线/景别，三处必须一致。
 *   3) 上一段交出尾帧句（见 closingFrameIssues），否则本段无据可抄。
 * 新包不用旧版的机位高度/景别档位照抄口径（eye level / close shot 那套），故不再比对档位词。
 */
const OPEN_SENTENCE = /The segment opens on the carried-over closing frame of the previous segment/i;
const TAIL_SENTENCE = /this frame is wide enough to serve as the first frame of the next segment/i;

export function carryOverIssues(text: string, prevTail: string): string[] {
    if (!prevTail) return [];
    const issues: string[] = [];
    const hits = [...text.matchAll(new RegExp(OPEN_SENTENCE.source, "gi"))];
    if (!hits.length) {
        issues.push("同场续接缺起幅句：The segment opens on the carried-over closing frame of the previous segment: …（summary 首句 / retention 首帧行 / detailed 开头三处都要写；回 A14／上段尾帧）");
        return issues;
    }
    if (hits.length < 3) {
        issues.push(`续接起幅句只出现 ${hits.length} 处（要 3 处：summary 首句 / retention 首帧行 / detailed 开头，九项字段逐条一致；回 A14）`);
    }
    if (!TAIL_SENTENCE.test(prevTail)) {
        issues.push("上一段没交出尾帧句 this frame is wide enough to serve as the first frame of the next segment.：本段续接无据可抄，先补上一段或把本段改成硬切（回上段 A14）");
    }
    return issues;
}

/**
 * 尾帧句自检（新包 §七.5）：续接段靠这句交接——
 *   this frame is wide enough to serve as the first frame of the next segment.
 * 缺它等于没给下一段交接单；新包尾帧句不含机位高度/景别档位词，故不再检查那两项。
 */
export function closingFrameIssues(text: string): string[] {
    if (!TAIL_SENTENCE.test(text)) {
        return ["缺尾帧句：this frame is wide enough to serve as the first frame of the next segment.（下一段同场续接无据可抄；回 A14）"];
    }
    return [];
}

/**
 * 只补收束：把一行 Closing freeze 句插到 detailed_description 末尾（overall_soundscape 之前）。
 * 已有不完整 closing 残句（如 "Closing shot …"）就原地换掉；已有合规收束则原样返回，不动正文。
 */
export function withClosing(text: string, line: string): string {
    const raw = String(text || "");
    let body = String(line || "")
        .replace(/^\s*closing\s+(?:freeze|state)\s*[:：-]?\s*/i, "")
        .replace(/\s+/g, " ")
        .trim();
    if (!body) return raw;
    if (!/[.!?]$/.test(body)) body += ".";
    const full = `Closing freeze: ${body}`;
    if (/closing\s+(freeze|state)/i.test(raw)) return raw;
    if (/\bclosing\b[^.\n]*\./i.test(raw)) return raw.replace(/\bclosing\b[^.\n]*\./i, full);
    const idx = raw.search(/^\s*overall_soundscape\s*[:：]/im);
    if (idx >= 0) return `${raw.slice(0, idx).replace(/\s+$/, "")} ${full}\n\n${raw.slice(idx)}`;
    return `${raw.replace(/\s+$/, "")}\n${full}`;
}
