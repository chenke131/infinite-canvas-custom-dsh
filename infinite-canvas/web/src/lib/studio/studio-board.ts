// 分镜表的机械校验：只管结构，不管文采。纯字符串进出，零依赖，可单独跑自检。
// 数值判据统一取自 h3-rules（唯一可执行源），本文件不再硬编码秒数/镜数/容差。
import {
    CONTINUE_LEAD as RULES_CONTINUE_LEAD,
    TIME_MAX_END,
    TIME_MIN_LAST,
    TIME_MIN_SHOT,
    MAX_SHOTS_PER_SEGMENT,
    END_LIMIT_WITH_TOLERANCE,
    LEAD_TOLERANCE,
    CUT_TOLERANCE,
    MIN_SHOT_FILL,
} from "./h3-rules";

/** 同场续接段内扣起点（保留本模块导出名，值来自规则清单）。换场/同场硬切从 0 起。 */
export const CONTINUE_LEAD = RULES_CONTINUE_LEAD;
/** 段界→时间轴起点：只有「续接上一段」内扣，其余都从 0 起 */
export function boardLeadIn(board?: string): number {
    return boardCutKind(board) === "continue" ? CONTINUE_LEAD : 0;
}
/**
 * 本场实有陈设的关键词表。判「方位有没有真的定下来」不能只查禁用词——
 * 模型会把「基准墙」换成「抹灰墙」顶上，词表追不完。这里改成「必须命中本场陈设」：
 * 关键词从场景卡的陈设清单／稳定地标里来，卡上没有的东西，写了也不算方位。
 */
function anchorKeys(list: string[]): string[] {
    const keys = new Set<string>();
    for (const raw of list) {
        const text = String(raw || "")
            .replace(/[（(][^）)]*[)）]/g, "")
            .trim();
        if (text.length < 2) continue;
        keys.add(text);
        // 「一米八长木柜台」这种带修饰的名词，正文里常只写「木柜台」——取尾三字兜住
        if (text.length > 4) keys.add(text.slice(-3));
    }
    return [...keys];
}

/** 正文里有没有落到本场陈设上（命中全名或名词尾部即可） */
function hasAnchor(text: string, keys: string[]): boolean {
    return keys.some((key) => (key.length >= 3 ? text.includes(key) || text.includes(key.slice(-2)) : text.includes(key)));
}

/** 出口、门口、左右墙这类是场面本身就有的参照，不必进卡片；「某面墙」不在其列 */
const GENERIC_ANCHOR_RE = /(巷口|巷尾|门口|门洞|入口|出口|画外|院门|街上|街口|路面|地面|[左右前后侧]墙|墙根|墙头)/;

/** 方位子句（朝/靠/面朝/背对…）里必须有一个真参照，否则等于没定方位 */
function vagueDirectionClause(text: string, keys: string[]): string | null {
    for (const clause of String(text || "").split(/[、，,；;。]/)) {
        if (!/(朝|靠|面朝|面向|背对|对着)/.test(clause)) continue;
        if (hasAnchor(clause, keys) || GENERIC_ANCHOR_RE.test(clause)) continue;
        return clause.trim();
    }
    return null;
}

/**
 * 纯画面方位子句：只写了「画面左/右」、没挂任何实参照的那种。
 * 带光影方向的不算——「光从画面左前方45°照入」是灯位描述，有用的；
 * 带本场陈设的也不算——「摊车在画面右后」属于附带说明，主参照已经有了。
 * 判据和自动修表用同一把尺子：能判出来的，就能机械删掉。
 */
function pureScreenSideClause(text: string, keys: string[]): string | null {
    for (const clause of String(text || "").split(/[、，,；;。]/)) {
        if (!/画面\s*[左右]/.test(clause)) continue;
        if (/[光影照投]/.test(clause)) continue;
        if (hasAnchor(clause, keys) || GENERIC_ANCHOR_RE.test(clause)) continue;
        return clause.trim();
    }
    return null;
}

export type BoardCheckOptions = {
    /** 本场陈设（场景卡陈设清单／稳定地标拆出来的条目）；不给就退回通用锚点词，不做严格判定 */
    anchors?: string[];
    /** 上一段的分镜表：段界是续接上一段时，查换人有没有交代旧人离场／新人入画 */
    prevBoard?: string;
};

export type BoardRow = {
    no: string;
    start: number;
    end: number;
    framing: string;
    stage: string;
    chainMax: number | null;
    chainText: string;
    /** 「台词」格原文（没这列时为空串）；同一句台词只许写一镜 */
    dialogue: string;
    /** 「主体」格里的编号（S1／S2…）；没这列或没写编号时为空数组 */
    subjects: string[];
};

/** 主体格 → 编号（S1／S2…）。只认 S＋数字；「S1 手部」也算 S1。 */
export function subjectIds(cell: string): string[] {
    const ids = [...String(cell || "").matchAll(/S\s*(\d+)/gi)].map((m) => `S${Number(m[1])}`);
    return [...new Set(ids)];
}

/** 上一段末镜（最后一行）在场的编号；读不到返回空数组 */
export function lastShotSubjects(board?: string): string[] {
    const rows = parseBoardRows(board || "");
    return rows.length ? rows[rows.length - 1].subjects : [];
}

/**
 * 表头 → 列号。判据一律按**表头文字**找列，不按固定列号：
 * 模型照 SKILL 写就该是七列，少写一列（比如漏掉「镜头运动」）时，按列号会把台词读成动作链，
 * 判据报的是错位的假问题、返修又按错列去改，点多少次都不归零。
 * 找不到表头的老表退回原来的列位，保持旧行为。
 */
export function boardColumns(board: string): {
    cols: { time: number; framing: number; stage: number; chain: number; dialogue: number; subjects: number };
    missing: string[];
} {
    const header = String(board || "")
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.startsWith("|") && /^[|\s]*(镜|镜号|镜头|shot)/i.test(line));
    if (!header) {
        // 没表头：按老列位读，不报缺列（老表本来就没有表头可核）
        return { cols: { time: 1, framing: 2, stage: 4, chain: 5, dialogue: 6, subjects: -1 }, missing: [] };
    }
    const cells = header
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim());
    const find = (...res: RegExp[]) => {
        for (const re of res) {
            const index = cells.findIndex((cell) => re.test(cell));
            if (index >= 0) return index;
        }
        return -1;
    };
    // 「起幅」必须优先找「起幅画面」：镜头运动那一列表头是「起幅→落幅·焦点」，直接搜“起幅”会先撞上它
    const cols = {
        time: find(/时间/),
        framing: find(/机位|景别/),
        stage: find(/起幅画面/, /^起幅/),
        chain: find(/动作/),
        dialogue: find(/台词/),
        subjects: find(/主体/),
    };
    const missing: string[] = [];
    if (cols.time < 0) missing.push("时间");
    if (cols.framing < 0) missing.push("景别与机位");
    if (cols.stage < 0) missing.push("起幅画面");
    if (cols.chain < 0) missing.push("动作链");
    return { cols, missing };
}

/**
 * 台词格归一化（判「同一句台词抄进多镜」）。
 * 只剥「S1：」这类型号前缀与空白、标点——原文一字不改；空占位（— / 无 / N/A）不算台词。
 * 短句（去掉标点后 <4 字）可能两个说话人各说一次（「嗯。」），带上说话人才判重；长句一律按原文判。
 */
export function dialogueInfo(cell: string): { speaker: string; text: string; key: string } | null {
    const raw = String(cell || "").trim();
    if (!raw || /^[—–\-－~～/／]+$/.test(raw) || /^(?:无|空|none|n\/a|na)$/i.test(raw)) return null;
    const prefix = /^\s*((?:S\s*\d+)|(?:画外(?:音)?(?:\s*[（(][^）)]*[）)])?)|(?:旁白))\s*[：:]\s*/i;
    const pm = prefix.exec(raw);
    const speaker = pm ? pm[1].replace(/\s+/g, "").toUpperCase() : "";
    const text = (pm ? raw.slice(pm[0].length) : raw).trim();
    const norm = text.replace(/[\s\u3000]/g, "").replace(/[，。！？、；：,.!?;:"“”'‘’（）()《》〈〉【】\[\]…—\-–~·]/g, "");
    if (!norm) return null;
    return { speaker, text, key: norm.length >= 4 ? norm : `${speaker}|${norm}` };
}

/** 一段内同一句台词只许出现一次（收口表 02 三·3「台词只出一次」） */
export function duplicateDialogueIssues(rows: BoardRow[]): string[] {
    const issues: string[] = [];
    const seen = new Map<string, BoardRow>();
    for (const row of rows) {
        const info = dialogueInfo(row.dialogue);
        if (!info) continue;
        const first = seen.get(info.key);
        if (first) {
            issues.push(
                `第 ${row.no} 镜的台词与第 ${first.no} 镜重复：「${info.text.slice(0, 24)}」——同一句台词只写进它实际开口的那一镜，其余镜「台词」格写 —（收口表 02·三·3 台词只出一次；回 A12 台词）`,
            );
        } else {
            seen.set(info.key, row);
        }
    }
    return issues;
}

/**
 * 分镜表里写明的段界（表头上方那一行）：续接上一段／换场硬切／同场硬切。
 * 新包三选一，其中「同场硬切」在画面上是同空间、但机位与时间都跳——latent 不能接，
 * 只靠「场次相同」判会把它错当续接，把上一镜的墙和光带进来。取不到就返回 null，交回按场次判。
 */
export function boardCutKind(board?: string): "continue" | "cut" | "same" | null {
    const head = String(board || "")
        .split("\n")
        .slice(0, 8)
        .join("\n");
    if (!head) return null;
    if (/同场硬切/.test(head)) return "same";
    if (/换场/.test(head)) return "cut";
    if (/续接/.test(head)) return "continue";
    return null;
}

/**
 * 编译稿（六段式）的段界机器判据：summary 前缀含 `video continuation` = 续接上一段；
 * 不含（keyframe completion / reference generation 等）= 硬切起头（换场或同场硬切）。
 * 与 5 格式编译指令第 10 条配套：续接段必须写 video continuation，硬切段不许写。
 */
export function compiledCutKind(text: string): "continue" | "cut" {
    const summary = /summary:\s*([^\n]+)/i.exec(String(text || ""))?.[1] || "";
    return /\bvideo continuation\b/i.test(summary) ? "continue" : "cut";
}

/**
 * 判据 → 改法：把每一条报错翻成「这一格补什么、判据认哪些词」。
 * 纠错时逐条附给模型——只把报错原话再念一遍，模型只能猜怎么写算过，于是来回试五轮。
 */
export function fixGuide(issue: string): string {
    if (/没交代旧人怎么离场/.test(issue)) return "在第 1 镜「动作链」里补上旧人离场的动作与去向：走出画面哪一侧／退到哪件陈设后／转身进哪扇门／走出画框（必须出现 走出／退到／离场／出画 之一）；离场后不许再写进收束六字段";
    if (/没写新人怎么入画/.test(issue)) return "在第 1 镜「动作链」或「起幅画面」里补上新人入画的来路：推门进来／从画面哪侧走进／从哪件陈设后起身（必须出现 走进／进门／推门／入画／起身 之一）";
    if (/台词与第\s*\d+\s*镜重复|同一句台词/.test(issue)) return "同一句台词只留在它实际开口的那一镜：把重复镜的「台词」格整格改成「—」；若这句其实是在别的镜说的，就保留真正开口那镜、改错的那镜";
    if (/没写触点/.test(issue)) return "动作链里给这个发力动作补「（触点：身体哪部分碰哪件东西）」，必须出现「手／掌／拳／肩／肘／膝／指／抓／按／握／顶／碰／攥」之一";
    if (/没写发力／受力方向/.test(issue)) return "补「（发力：往哪个方向）」：水平推／垂直掀／向下砸／向后拽／向前顶，必须出现「推／拉／拽／掀／砸／顶／蹬／撞／滑／向前／向后／向上／向下／水平」之一";
    if (/没写支撑与重心/.test(issue)) return "补「（支撑：站哪、重心压哪条腿）」并写怎么做完稳住，必须出现「站定／直立／重心／腿／脚／蹬／屈膝／沉腰／腰／稳住／抵住／撑」之一";
    if (/没写位移与结束方式/.test(issue)) return "补受力对象最后怎么了：必须出现「滑／移／撞／停／倒／翻／滚／落／回弹／脱／松开／甩出／弹」之一；若是静态对抗（顶住、托住不动），写「抵住／顶住／撑住／托住」即算交代";
    if (/没有世界锚点/.test(issue)) return "「景别与机位」整格重写：机位在〈某件陈设〉的〈哪一侧〉约N米、朝〈某件陈设〉——机位必须落到本场陈设上";
    if (/没落到本场陈设上|这半句没指明哪件东西/.test(issue)) return "把空泛方位换成上面词表里某一件的整词照抄（如「机位在折叠小桌外侧约2米、朝摊车」），不许写「朝某某方向／靠某侧」";
    if (/机位用了「画面左\/右」/.test(issue)) return "机位句里的画面前后左右整句换成世界方位：进门左手／右手、靠哪面墙、某件陈设的哪一侧";
    if (/起幅站位用了「画面左\/右」/.test(issue)) return "起幅画面里人物的画面前后左右换成世界站位：靠某件陈设的哪一侧、进门左手／右手、离某件几步";
    if (/用了剧本里没有的/.test(issue)) return "把那个不存在的参照物换成本场已有的陈设或边界（面朝／背对巷口、靠摊车哪一侧、离折叠小桌几步）";
    if (/景别只准四档/.test(issue)) return "把混合景别整词换成四档之一：全景／中景／近景·特写／强调角度";
    if (/全段只有一个景别/.test(issue)) return "按三个关键拍给至少两镜换成不同景别或不同机位（台词扳机／动作爆发／对手反应各一拍）";
    if (/两镜的景别与机位一字不差/.test(issue)) return "给第 2 镜换景别或机位（推近／换高度／换朝向至少一项），两镜不能同机位";
    if (/起幅画面是第 1 镜原样复制/.test(issue)) return "第 2 镜「起幅画面」整格重写：机位高度、离主体距离、构图层次、留白方向至少两项和上一镜不同";
    if (/否定式/.test(issue)) return "把那句否定式备注（并不存在／不拍／无需…）整句删掉；表里只写画面真实存在的东西";
    if (/动作链里写了镜头运动/.test(issue)) return "把动作链里「镜头…／机位…」那半句删掉（镜头运动只写在「镜头运动」列），动作链只留人和物";
    if (/动作链写到 .* 就停了/.test(issue)) return "把这个动作的物理过程拆细到出点前 0.2 秒以内，补齐空缺的秒数；不加新动作、不加人";
    if (issue.includes(`超过本段末点 ${TIME_MAX_END}`)) return `把动作链最后一个时间点压回 ${TIME_MAX_END} 以内，收在末镜出点上`;
    if (/缺【空间基准】/.test(issue)) return "在表格上方补一行「空间基准：门在哪面墙；进门店左手／右手是哪件陈设、离门几米；再补另一条轴（正对面／背后／靠哪面墙）」，陈设名照场景卡原文";
    if (/空间基准只有一条轴/.test(issue)) return "把「空间基准」那行补成两条轴：门在哪面墙 ＋ 进门店左手／右手（或正对面）是哪件陈设、各离门几米";
    if (/排了 \d+ 镜/.test(issue)) return `合并到 ${MAX_SHOTS_PER_SEGMENT} 镜以内（能并成一镜就一镜），重排后时间区间首尾相接：首镜按段界起步（换场／同场硬切 0.0，续接上一段 ${CONTINUE_LEAD}）、末镜 ${TIME_MAX_END}、中间不空不叠`;
    if (/第一镜不是从 0\.0 起/.test(issue)) return "把第 1 镜进点改成 0.0，后面各镜时间顺次补齐";
    if (issue.includes(`续接段第一镜要从 ${CONTINUE_LEAD} 起`)) return `这是续接上一段的段（时间轴内扣上段 24 帧）：把第 1 镜进点改成 ${CONTINUE_LEAD}，后面各镜时间在这个基数上顺次补齐；别改成 0.0，那是硬切段的起点`;
    if (/时间断面了/.test(issue)) return `把相邻两镜的接点改成同一数值（上镜出点＝下镜进点）；全段起点照段界：换场／同场硬切 0.0、续接上一段 ${CONTINUE_LEAD}，末镜 ${TIME_MAX_END} 收`;
    if (issue.includes(`超过 ${TIME_MAX_END}`)) return `把末镜出点压回 ${TIME_MAX_END}，前序时间随之顺次重排`;
    if (/短于 1\.5 秒/.test(issue)) return `把末镜并进前一镜（改成一镜到底），或重新分配时长让末镜不少于 ${TIME_MIN_LAST} 秒`;
    if (/缺【段界】/.test(issue)) return "在表格上方补一行：段界：续接上一段／换场硬切／同场硬切（按本段实际三选一，写在「空间基准」行上面即可）";
    if (/缺【段内】/.test(issue)) return "补一行段内：一镜到底（表里只有 1 镜）或 段内硬切（表里 2–3 镜），写在段界同一行或下一行";
    if (/段内写「一镜到底」却排了/.test(issue)) return "表里多镜就改「段内：段内硬切」；要一镜到底就把余下镜并进第 1 镜，并完只能剩 1 镜";
    if (/段内写「段内硬切」却只有/.test(issue)) return "只有 1 镜就改「段内：一镜到底」；或按台词扳机／动作爆发／对手反应补第 2 镜";
    if (/景别都是/.test(issue)) return "把相邻两镜里的一镜换景别档（全景／中景／近景·特写／强调角度），相邻不能同景别";
    if (/分镜表表头缺列/.test(issue)) return "把表头逐字补成八列：镜｜时间｜景别与机位｜镜头运动｜起幅画面｜动作链｜台词｜主体";
    if (/读不出镜头行/.test(issue)) return "时间列必须写成 0.0–3.2s 这种区间格式，每行以 | 开头";
    return "只改这一条涉及的那一格，其余逐字照抄";
}

export type BoardPatch = { row: string; col: string; value: string };

/**
 * 纠错返回的改动清单：模型只交「哪一镜哪一列 → 整格新内容」，
 * 不交整张表——整表往返一次，模型常把没问题的格顺手改了、把表上方的空间基准丢了，
 * 于是旧问题没消、新问题又来。改动清单由代码落到表上，别的格一个字节都不动。
 */
export function parseBoardPatches(raw: string): BoardPatch[] {
    const text = String(raw || "");
    const start = text.indexOf("===PATCH===");
    const endTag = start >= 0 ? text.indexOf("===END===", start + 1) : -1;
    const body = (start >= 0 ? text.slice(start + "===PATCH===".length, endTag > start ? endTag : undefined) : text)
        .replace(/```[a-zA-Z]*/g, "")
        .trim();
    const candidates: string[] = [];
    const first = body.indexOf("[");
    const last = body.lastIndexOf("]");
    if (first >= 0 && last > first) candidates.push(body.slice(first, last + 1));
    const obj = body.match(/\{[\s\S]*\}/);
    if (obj) candidates.push(obj[0]);
    const pick = (list: unknown[]) => {
        const out: BoardPatch[] = [];
        for (const item of list) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            const row = String(rec.row ?? rec.no ?? rec["镜"] ?? "").trim();
            const col = String(rec.col ?? rec.column ?? rec["列"] ?? "").trim();
            const value = String(rec.value ?? rec.text ?? rec["内容"] ?? "")
                .replace(/\|/g, "／")
                .replace(/\r?\n/g, " ")
                .trim();
            if (col && value) out.push({ row, col, value });
        }
        return out;
    };
    for (const candidate of candidates) {
        try {
            const parsed = JSON.parse(candidate.replace(/[“”]/g, '"'));
            const list = Array.isArray(parsed)
                ? parsed
                : Array.isArray((parsed as { patches?: unknown }).patches)
                  ? ((parsed as { patches: unknown[] }).patches as unknown[])
                  : [];
            const out = pick(list);
            if (out.length) return out;
        } catch {
            // 换下一个候选再试
        }
    }
    // 模型给的 JSON 坏了（多逗号、外面裹了解释）：按对象碎片逐个捞
    const out: BoardPatch[] = [];
    for (const m of body.matchAll(/\{[^{}]*\}/g)) {
        const frag = m[0];
        const row = frag.match(/"(?:row|no|镜)"\s*:\s*"?([^"',}]*)"?/)?.[1]?.trim() ?? "";
        const col = frag.match(/"(?:col|column|列)"\s*:\s*"([^"]+)"/)?.[1]?.trim() ?? "";
        const value = frag
            .match(/"(?:value|text|内容)"\s*:\s*"(.*?)"\s*[,}]/)
            ?.[1]?.replace(/\|/g, "／")
            .replace(/\\n/g, " ")
            .trim() ?? "";
        if (col && value) out.push({ row, col, value });
    }
    return out;
}

/** 把改动清单落到分镜表上：只换点到的格，其余原样；表上方多出一行「空间基准」就插在表头前 */
export function applyBoardPatches(board: string, raw: string): { board: string; changed: boolean; parsed: boolean } {
    const patches = parseBoardPatches(raw);
    if (!patches.length) return { board, changed: false, parsed: false };
    const lines = String(board || "").split("\n");
    const headIdx = lines.findIndex((line) => line.trim().startsWith("|"));
    if (headIdx < 0) return { board, changed: false, parsed: false };
    const cellsOf = (line: string) =>
        line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
    const header = cellsOf(lines[headIdx]);
    const norm = (value: string) => value.replace(/\s+/g, "");
    const digits = (value: string) => value.replace(/\D/g, "").replace(/^0+/, "");
    let changed = false;
    let matched = 0;
    for (const patch of patches) {
        if (/^(段界|段内)$/.test(patch.col.trim())) {
            const label = patch.col.trim();
            const clean = patch.value.replace(/^\s*(段界|段内)\s*[:：]\s*/, "").trim();
            if (!clean) continue;
            const next = `${label}：${clean}`;
            const idx = lines.findIndex((line) => new RegExp(`^\\s*${label}\\s*[:：]`).test(line));
            matched += 1;
            if (idx >= 0) {
                if (lines[idx].trim() !== next) {
                    lines[idx] = next;
                    changed = true;
                }
            } else {
                lines.splice(headIdx, 0, next);
                changed = true;
            }
            continue;
        }
        if (/空间基准/.test(patch.col)) {
            const next = /^\s*空间基准/.test(patch.value) ? patch.value : `空间基准：${patch.value}`;
            const idx = lines.findIndex((line) => /空间基准\s*[:：]/.test(line));
            matched += 1;
            if (idx >= 0) {
                if (lines[idx].trim() !== next) {
                    lines[idx] = next;
                    changed = true;
                }
            } else {
                lines.splice(headIdx, 0, next);
                changed = true;
            }
            continue;
        }
        const key = norm(patch.col);
        let col = header.findIndex((cell) => norm(cell) === key);
        if (col < 0) {
            col = header.findIndex((cell) => {
                const h = norm(cell);
                return !!h && (h.includes(key) || key.includes(h));
            });
        }
        if (col < 0 && /时间/.test(key)) col = 1;
        if (col < 0) continue;
        const rowKey = digits(patch.row);
        if (!rowKey) continue;
        const rowLine = lines.findIndex(
            (line, i) => i > headIdx && line.trim().startsWith("|") && digits(cellsOf(line)[0] || "") === rowKey,
        );
        if (rowLine < 0) continue;
        const cells = cellsOf(lines[rowLine]);
        if (col >= cells.length) continue;
        matched += 1;
        if (cells[col] !== patch.value) {
            cells[col] = patch.value;
            lines[rowLine] = `| ${cells.join(" | ")} |`;
            changed = true;
        }
    }
    return { board: changed ? lines.join("\n") : board, changed, parsed: matched > 0 };
}

/** 把分镜表解析成可校验的行 */
export function parseBoardRows(board: string): BoardRow[] {
    const rows: BoardRow[] = [];
    const { cols } = boardColumns(board);
    for (const line of String(board || "").split("\n")) {
        const text = line.trim();
        if (!text.startsWith("|")) continue;
        const cells = text
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim());
        if (cells.length < 3) continue;
        if (cells.every((cell) => /^:?-{2,}:?$/.test(cell) || cell === "")) continue;
        if (/^(镜|镜号|镜头|shot)$/i.test(cells[0])) continue;
        const span = cells[cols.time]?.match(/(\d+(?:\.\d+)?)\s*[–\-~—]\s*(\d+(?:\.\d+)?)/);
        if (!span) continue;
        const chainCell = cells[cols.chain] ?? "";
        // 动作链两种写法都要认：「0.5–1.2s」这种区间，以及「第10秒：……」这种单点
        const chainTimes: number[] = [];
        for (const m of chainCell.matchAll(/(\d+(?:\.\d+)?)\s*[–\-~—]\s*(\d+(?:\.\d+)?)\s*s/g)) chainTimes.push(Number(m[2]));
        for (const m of chainCell.matchAll(/第\s*(\d+(?:\.\d+)?)\s*秒/g)) chainTimes.push(Number(m[1]));
        const chainMax: number | null = chainTimes.length ? Math.max(...chainTimes) : null;
        rows.push({
            no: cells[0] || String(rows.length + 1),
            start: Number(span[1]),
            end: Number(span[2]),
            framing: cells[cols.framing] || "",
            stage: cells[cols.stage] || "",
            chainMax,
            chainText: chainCell,
            dialogue: cols.dialogue >= 0 ? cells[cols.dialogue] || "" : "",
            subjects: cols.subjects >= 0 ? subjectIds(cells[cols.subjects] || "") : [],
        });
    }
    return rows;
}

/**
 * 机械去重：同一句台词抄进多镜时，只留第一次出现的那一镜，后面镜的「台词」格改回占位「—」。
 * 不改镜数、时间、动作链与其他列（谁开口在哪一镜本来就在动作链里）；宁可留空也不替它编词。
 */
export function dedupeBoardDialogue(board: string): { board: string; changed: boolean } {
    const src = String(board || "");
    const { cols } = boardColumns(src);
    const col = cols.dialogue;
    if (col < 0 || cols.time < 0) return { board: src, changed: false };
    const lines = src.split("\n");
    const seen = new Set<string>();
    let changed = false;
    for (let i = 0; i < lines.length; i += 1) {
        const text = lines[i].trim();
        if (!text.startsWith("|")) continue;
        const cells = text
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((cell) => cell.trim());
        if (cells.length < 3 || col >= cells.length) continue;
        if (cells.every((cell) => /^:?-{2,}:?$/.test(cell) || cell === "")) continue;
        if (/^(镜|镜号|镜头|shot)$/i.test(cells[0])) continue;
        // 只处理真镜头行（时间格可解析）；表头／说明行不动
        if (!/\d+(?:\.\d+)?\s*[–\-~—]\s*\d+(?:\.\d+)?/.test(cells[cols.time] || "")) continue;
        const info = dialogueInfo(cells[col]);
        if (!info) continue;
        if (seen.has(info.key)) {
            cells[col] = "—";
            lines[i] = `| ${cells.join(" | ")} |`;
            changed = true;
        } else {
            seen.add(info.key);
        }
    }
    return { board: changed ? lines.join("\n") : src, changed };
}

/** 时间列数值：保留到毫秒（内扣起点 0.917 不能被四舍五入成 0.9），整数补一位小数 */
function stampNum(value: number): string {
    const fixed = Math.round(value * 1000) / 1000;
    return Number.isInteger(fixed) ? `${fixed}.0` : String(Number(fixed.toFixed(3)));
}

/**
 * 机械返修：只动「时间」这一列。
 * 断面、起点不对（硬切 0.0／续接 0.917）、末镜压过 9.6——这几类是纯算术错，模型看不见，交给人手改更没道理，
 * 这里按行首尾相接重排一遍；文字内容一个字不改，改完再跑 checkBoard。
 */
export function snapBoardTimes(board: string): { board: string; changed: boolean } {
    const lines = String(board || "").split("\n");
    let changed = false;
    let cursor = boardLeadIn(board);
    for (let i = 0; i < lines.length; i += 1) {
        const text = lines[i].trim();
        if (!text.startsWith("|")) continue;
        const cells = text.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
        if (cells.length < 3) continue;
        if (cells.every((cell) => /^:?-{2,}:?$/.test(cell) || cell === "")) continue;
        if (/^(镜|镜头|shot)$/i.test(cells[0])) continue;
        const span = cells[1].match(/(\d+(?:\.\d+)?)\s*[–\-~—]\s*(\d+(?:\.\d+)?)/);
        if (!span) continue;
        const start = cursor;
        let end = Number(span[2]);
        if (end <= start) end = Math.min(start + MIN_SHOT_FILL, TIME_MAX_END);
        if (end > TIME_MAX_END) end = TIME_MAX_END;
        cursor = end;
        const stamp = `${stampNum(start)}–${stampNum(end)}s`;
        if (cells[1] !== stamp) {
            cells[1] = stamp;
            lines[i] = `| ${cells.join(" | ")} |`;
            changed = true;
        }
    }
    return { board: changed ? lines.join("\n") : board, changed };
}

/**
 * 机械去掉「画面左/右」这种随镜头翻转的方位。
 * 模型改这类句子经常改不干净（一格几百字，它只改前半句），所以能算的直接算：
 *   · 括号里的画面方位整段删掉——它本来就是附注；
 *   · 独立子句里只写了画面方位的删掉；
 *   · 带光影方向的（光从画面左前方照入）不动，那是合法的灯位描述；
 *   · 子句里还带着本场陈设的也不动，删了会丢信息，留给模型重写。
 * 删完这格要是反而没有参照了，就不动原文。
 */
function dropScreenSideClauses(cell: string, keys: string[]): string {
    const before = cell;
    const keepAnchor = (text: string) => hasAnchor(text, keys) || GENERIC_ANCHOR_RE.test(text);
    let out = cell.replace(/[（(][^）)]*画面\s*[左右][^）)]*[)）]/g, "");
    const parts = out.split(/([、，,；;。])/);
    for (let i = 0; i < parts.length; i += 2) {
        const clause = parts[i];
        if (!clause || !/画面\s*[左右]/.test(clause)) continue;
        if (/[光影照投]/.test(clause)) continue;
        if (keepAnchor(clause)) continue;
        parts[i] = "";
        if (i + 1 < parts.length) parts[i + 1] = "";
        else if (i > 0) parts[i - 1] = "";
    }
    out = parts
        .join("")
        .replace(/^[、，,；;。\s]+/, "")
        .replace(/([、，,；;])[、，,；;]+/g, "$1")
        .trim();
    if (!out) return before;
    // 原来有参照、删完没了，说明删过头，保留原文交给模型
    if (keepAnchor(before) && !keepAnchor(out)) return before;
    return out;
}

/** 把分镜表里能机械修的方位一并修掉（画面左/右），返回新表 */
export function stripFrameSides(board: string, opts: BoardCheckOptions = {}): { board: string; changed: boolean } {
    const keys = anchorKeys(opts.anchors || []);
    const cols = boardColumns(board).cols;
    // 只剥「景别与机位」「起幅画面」两格；按表头找列，列序变了也不会剥错格
    const targets = [...new Set([cols.framing, cols.stage])].filter((idx) => idx >= 0);
    const lines = String(board || "").split("\n");
    let changed = false;
    for (let i = 0; i < lines.length; i += 1) {
        const text = lines[i].trim();
        if (!text.startsWith("|")) continue;
        const cells = text.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
        if (cells.length < 3) continue;
        if (cells.every((cell) => /^:?-{2,}:?$/.test(cell) || cell === "")) continue;
        let dirty = false;
        for (const idx of targets) {
            const cell = cells[idx] || "";
            if (!/画面\s*[左右]/.test(cell)) continue;
            const next = dropScreenSideClauses(cell, keys);
            if (next !== cell) {
                cells[idx] = next;
                dirty = true;
            }
        }
        if (dirty) {
            lines[i] = `| ${cells.join(" | ")} |`;
            changed = true;
        }
    }
    return { board: changed ? lines.join("\n") : board, changed };
}

/** 世界锚点：机位必须挂在陈设/墙面上，不许只给一个角度 */const ANCHOR_RE = /(门|柜|墙|入口|窗|炉|桌|架|台|案|床|炕|灶|巷|院|廊|柱|梁|梯|吧|摊|车|凳|桶|罐|袋|牌|黑板|檐)/;

/**
 * 剧本里根本不存在的参照物：模型为了绕开「画面左/右」现编的词。
 * 「面朝摊车（基准墙一侧）」这种写法照样让判据过，但没人知道基准墙是哪面——
 * 等于把方位换了个词，没有真的定下来。方位只准挂剧本实有的陈设（巷口、摊车、折叠小桌、哪面墙）。
 */
const FAKE_ANCHOR_RE = /(基准墙|基准线|基准面|主基准|视觉基准|参考墙)/;

/** 发力对抗线索：只有对抗／重物动作才要五件（触点、方向、支撑重心、位移结束）。翻／压／掰／拧／握／抓属轻物与铺垫，只要求触点＋结果，不进这条 */
const FORCE_RE = /(推|拉|承托|搡|撞|砸|扛|掀|扳|拽|顶|撬|受击|跌倒|摔打)/;
const CONTACT_RE = /(手|掌|拳|肩|肘|腿|膝|指|抓|按|握|顶|碰|攥)/;
const DIRECTION_RE = /(推|拉|拽|掀|砸|顶|蹬|撞|滑|向后|向前|向上|向下|水平)/;
const SUPPORT_RE = /(重心|腿|脚|蹬|屈膝|沉腰|腰|踉跄|稳住|抵住|撑|直立|站定|站直|站住|坐稳|半蹲|弓步|马步|屈髋|扎稳)/;
const RESULT_RE = /(滑|移|撞|停|倒|翻|滚|落|回弹|脱|松开|甩出|弹)/;
/** 静态对抗：顶住门、抵住柜、托住盘——力量一直在，但受力对象不动，硬要「位移」只能逼模型编 */
const STATIC_HOLD_RE = /(抵住|顶住|撑住|托住|按住|压住|扶住|挡住|卡住|承托|抱住|攥住)/;
/**
 * 关键拍标签：「台词扳机」「视线扳机」是新包《分镜预写表》要求写在动作链里的标记，
 * 里面的「扳」会被 FORCE_RE 当成扳重物，于是纯抬眼／说台词的镜也被索要触点、重心、位移，
 * 模型只能给眼神戏编「重心压右腿、后脚蹬地、移动三厘米」——这就是提示词污染。
 * 判发力前先把标签整词剥掉（标签不是动作）。
 */
const PLAN_LABEL_RE = /[（(]?\s*(?:台词|视线|动作|情绪|对抗)?扳机\s*[）)]?/g;
/** 动作链只该有人和物；「镜头极缓向前推进」属镜头运动列，混进来会让「推」被当成推箱子 */
const CAM_CLAUSE_RE = /[^；;。]*(?:镜头|机位)[^；;。]*/g;
const CAM_MOVE_RE = /(推进|推近|缓推|拉远|拉开|摇|移镜|升降|跟拍|绕弧|俯|仰|固定不动)/;

/** 否定式备注：写了"并不存在的烟"，下游会把"烟"当锚点照抄，画面里就真多出一样东西 */
const NEGATION_RE = /(并不存在|不存在|不入画|不拍|不需要|无需|不用拍)/;

/** 离场动词：走出去／退到陈设后／转身出门／出画 */
const EXIT_ACTION_RE = /(走出|走开|离场|离开|退出|出画|出框|退到|退向|退进|退回|跨出|迈出|让开|闪开|躲开|绕开|逃开|跑开|溜走|走掉|走远|夺门|消失在|移出画面|背身走|转身走|转身进|转身出)/;
/** 入画动词：推门进来／从画面哪侧走进／从陈设后起身 */
const ENTER_ACTION_RE = /(入画|入镜|走进|走入|进来|进门|进店|进屋|推门|跨进|迈进|踏进|闯进|冲进|扑进|探进|探出|闪出|冒出|现身|出现|起身|站起|直起身|直起腰|迎上|迎进|从.{0,10}(门|帘|窗|墙|巷口|街口|拐角|角落|画外|外面|屋外|里屋|后厨|摊车|车后|桌后|台后|灶台|三轮|背后|身后|身旁|一侧).{0,8}(走|跑|冲|钻|迈|跨|转|站|起|探|冒|进|来|出))/;

/** 分镜表的机械校验：时间有没有断、有没有洞、镜数是不是硬切出来的、机位有没有世界基准 */
export function checkBoard(board: string, opts: BoardCheckOptions = {}): string[] {
    const issues: string[] = [];
    const rows = parseBoardRows(board);
    if (!rows.length) return [`分镜表里读不出镜头行（时间列要写成 0.0–${TIME_MAX_END}s 这种格式）`];
    // 表头缺列就先报这个：列少了，下面按列读出来的每一格都不可信
    const { missing } = boardColumns(board);
    if (missing.length) {
        issues.push(
            `分镜表表头缺列：${missing.join("、")}——表头要逐字照《分镜预写表》＋本层八列写（镜／时间／景别与机位／镜头运动／起幅画面／动作链／台词／主体），少一列下游读格就错位，整表判据都作废`,
        );
    }
    // 段头（新包《分镜预写表》自查第 1 条：每个段都填了段头，段界与段内都写了）
    const headText = String(board || "").split("\n").slice(0, 10).join("\n");
    const inKind = /段内\s*[:：]?\s*(一镜到底|段内硬切)/.exec(headText)?.[1] || "";
    if (!boardCutKind(board)) {
        issues.push("缺【段界】行——表头上方要写「段界：续接上一段／换场硬切／同场硬切」三选一（决定 latent 接不接；回 A2 分段／骨架「段间接续」）");
    }
    if (!inKind) {
        issues.push("缺【段内】——段头要写「段内：一镜到底」或「段内：段内硬切」（决定正文一镜还是多镜；回 A2 分段／A10 镜头）");
    } else if (inKind === "一镜到底" && rows.length > 1) {
        issues.push(`段内写「一镜到底」却排了 ${rows.length} 镜——一镜到底只许一个 shot，改成「段内硬切」或并回一镜（回 A10 镜头）`);
    } else if (inKind === "段内硬切" && rows.length < 2) {
        issues.push("段内写「段内硬切」却只有 1 镜——没切就是「一镜到底」，两处改一致（回 A10 镜头）");
    }
    // 本场陈设关键词；少于 3 条说明卡片没写细，退回通用锚点词，免得拿一张空卡去卡人
    const keys = anchorKeys(opts.anchors || []);
    const strict = keys.length >= 3;
    // 新包预写表：镜数按「台词扳机／动作爆发／对手反应」三个关键拍定（判据见 h3-rules）
    if (rows.length > MAX_SHOTS_PER_SEGMENT) issues.push(`排了 ${rows.length} 镜——一段最多 ${MAX_SHOTS_PER_SEGMENT} 镜（台词扳机／动作爆发／对手反应），多出来的并进相邻镜或拆段（回 A10 镜头）`);
    // 同一句台词抄进多镜：短视频里一句词只能在一镜开口，重复会被 H3 念两遍/三遍（收口表 02 三·3）
    issues.push(...duplicateDialogueIssues(rows));
    // 段界换人（同场续接）：首帧接的是上一段末帧，旧人不会自己消失、新人不会凭空出现。
    // 上一段末镜在场的人在本段彻底没了 → 必须写他怎么离场；新人进了本段首镜 → 必须写他从哪入画。
    const prevRows = opts.prevBoard ? parseBoardRows(opts.prevBoard) : [];
    if (prevRows.length && boardCutKind(board) === "continue") {
        const prevLast = prevRows[prevRows.length - 1];
        const first = rows[0];
        if (prevLast.subjects.length && first.subjects.length) {
            const hereAll = new Set(rows.flatMap((row) => row.subjects));
            const prevLastSet = new Set(prevLast.subjects);
            const gone = prevLast.subjects.filter((id) => !hereAll.has(id));
            if (gone.length) {
                const exitText = `${prevLast.chainText} ${first.chainText} ${first.stage}`;
                if (!EXIT_ACTION_RE.test(exitText)) {
                    issues.push(
                        `续接换人没交代旧人怎么离场：上一段末镜在场的 ${gone.join("、")} 到本段第 ${first.no} 镜已不在画面里，第 ${first.no} 镜「动作链」却没写他怎么离场（走出画面哪一侧／退到哪件陈设后／转身进哪扇门／走出画框）——接上一段尾帧的人不会自己消失；在第 ${first.no} 镜动作链写他走出画面，或回上一段末镜先把他送走（回 A6 表演／A10 镜头）`,
                    );
                }
            }
            const added = first.subjects.filter((id) => !prevLastSet.has(id));
            if (added.length) {
                const enterText = `${first.chainText} ${first.stage}`;
                if (!ENTER_ACTION_RE.test(enterText)) {
                    issues.push(
                        `续接换人没写新人怎么入画：${added.join("、")} 上一段末镜不在场，本段第 ${first.no} 镜的动作链／起幅画面却没写从哪入画（推门进来／从画面哪侧走进／从哪件陈设后起身）——不许无动作直接出现（回 A6 表演／A10 镜头）`,
                    );
                }
            }
        }
    }
    const leadIn = boardLeadIn(board);
    if (Math.abs(rows[0].start - leadIn) > LEAD_TOLERANCE) {
        issues.push(
            leadIn
                ? `续接段第一镜要从 ${CONTINUE_LEAD} 起（写的是 ${rows[0].start}s）——时间轴内扣上段 24 帧再起步，H3 才不从 0 重起（回 A11 时间）`
                : `第一镜不是从 0.0 起（写的是 ${rows[0].start}s；回 A11 时间）`,
        );
    }
    for (let i = 1; i < rows.length; i += 1) {
        if (Math.abs(rows[i].start - rows[i - 1].end) > CUT_TOLERANCE) {
            issues.push(`第 ${rows[i - 1].no} 镜出点 ${rows[i - 1].end}s 与第 ${rows[i].no} 镜进点 ${rows[i].start}s 对不上，时间断面了（回 A11 时间）`);
        }
    }
    const last = rows[rows.length - 1];
    if (last.end > END_LIMIT_WITH_TOLERANCE) issues.push(`末镜出点 ${last.end}s 超过 ${TIME_MAX_END}——再靠后 H3 会吃掉收尾（回 A11 时间）`);
    if (rows.length > 1 && last.end - last.start < TIME_MIN_LAST) {
        issues.push(`末镜只有 ${(last.end - last.start).toFixed(1)} 秒，短于 ${TIME_MIN_LAST} 秒，应当并进前一镜而不是硬切出来（回 A10 镜头／A11 时间）`);
    }
    for (const row of rows) {
        if (row.chainMax != null && row.end - row.chainMax > 1.0) {
            issues.push(`第 ${row.no} 镜动作链写到 ${row.chainMax}s 就停了，出点是 ${row.end}s，中间 ${(row.end - row.chainMax).toFixed(1)} 秒是空的——把动作的物理过程排细，不许加新动作（回 A6 动作链）`);
        }
        if (row.chainMax != null && row.chainMax > TIME_MAX_END) {
            issues.push(`第 ${row.no} 镜动作链写到了 ${row.chainMax}s，超过本段末点 ${TIME_MAX_END}——${TIME_MAX_END} 之后 H3 会吃掉收尾，把最后一个时间点压回 ${TIME_MAX_END} 以内（回 A11 时间）`);
        }
        const neg = [row.framing, row.stage, row.chainText].map((cell) => cell.match(NEGATION_RE)).find(Boolean);
        if (neg) {
            issues.push(`第 ${row.no} 镜写了「${neg[0]}」——表里只写画面里真实存在的东西，否定式备注会被下游当锚点照抄进正文；剧本没有就整句删掉，不许用"没有/不存在"来交代（本层删句）`);
        }
        const camClause = (row.chainText.match(CAM_CLAUSE_RE) || []).find((c) => CAM_MOVE_RE.test(c));
        if (camClause) {
            issues.push(`第 ${row.no} 镜动作链里写了镜头运动「${camClause.trim()}」——镜头怎么动归「镜头运动」列，动作链只写人和物；混进来下游会把"推"当成推箱子，反过来要求写重心（本层错列，镜头运动归 A10）`);
        }
    }
    // 空间基准：没有这一行，机位和站位就没有参照，模型会把机位甩到房间另一侧，左右整个翻过来
    const anchorLine = String(board || "").split("\n").find((line) => /空间基准\s*[:：]/.test(line)) || "";
    if (!anchorLine) {
        issues.push("缺【空间基准】一行——先以主入口为原点把陈设定位写出来（进门左手/右手/正对面 + 靠哪面墙 + 离门几米），机位和人物站位才有依据（回 A3/A4 空间：场景卡陈设清单 + 空间拓扑）");
    } else {
        // 一条轴不够：只说"柜台对着门"，房间可以整个 180° 翻转还成立，左右照样翻
        const axes = new Set<string>();
        for (const word of anchorLine.match(/左|右|东|西|南|北/g) || []) axes.add(word);
        if (/正对面|背后/.test(anchorLine)) axes.add("front");
        if (axes.size < 2) {
            issues.push("空间基准只有一条轴——只写「柜台对着门」的话，房间整个转 180° 仍然成立，人物左右还是会翻。必须两条轴都写：门在哪面墙 + 进门店左手/右手是哪件陈设（回 A4 空间拓扑）");
        }
    }
    for (const row of rows) {
        if (row.framing && !ANCHOR_RE.test(row.framing)) {
            issues.push(`第 ${row.no} 镜的「景别与机位」没有世界锚点（只写了角度）——补上：机位在门的哪一侧、朝哪件陈设（回 A4 空间／A10 镜头）`);
        }
        // 严格口径：机位必须落到本场陈设上。空写「朝某墙」「靠一侧」这种，没有卡上的陈设名就不算方位
        if (strict && row.framing && !hasAnchor(row.framing, keys)) {
            issues.push(
                `第 ${row.no} 镜的机位没落到本场陈设上——本场能用的词只有：${(opts.anchors || []).join("、")}；写「朝某某方向／靠某侧」不算，必须整词照抄其中一件，再加方位（如：机位在折叠小桌外侧约2米、朝摊车）（回 A4 空间：场景卡陈设清单）`,
            );
        }
        // 逐个子句核：整格里有陈设还不够，「朝某面墙方向」这半句照样是空话
        if (strict) {
            const vague = vagueDirectionClause(row.framing, keys);
            if (vague) {
                issues.push(
                    `第 ${row.no} 镜的机位写了「${vague}」——这半句没指明哪件东西；只能从本场这些词里挑一件照抄：${(opts.anchors || []).join("、")}（回 A4 空间）`,
                );
            }
        }
        if (pureScreenSideClause(row.framing, keys)) {
            issues.push(`第 ${row.no} 镜的机位用了「画面左/右」——画面方位随机位翻转，改用进门左/右手或靠哪面墙（回 A4 空间：世界方位）`);
        }
        if (pureScreenSideClause(row.stage, keys)) {
            issues.push(`第 ${row.no} 镜的起幅站位用了「画面左/右」——人物世界站位改挂陈设、写进门左/右手或靠哪面墙（回 A4 空间：世界站位）`);
        }
        for (const field of [row.framing, row.stage]) {
            const fake = field.match(FAKE_ANCHOR_RE);
            if (fake) {
                issues.push(
                    `第 ${row.no} 镜用了剧本里没有的「${fake[0]}」——这种词不指任何一面墙，等于没定方位；改成剧本实有的参照：面朝/背对巷口、靠摊车哪一侧、离折叠小桌几步（回 A4 空间：只准用本场陈设）`,
                );
            }
        }
    }
    for (const row of rows) {
        // 先剔掉关键拍标签（台词扳机）与夹在动作链里的镜头运动句，再判发力：
        // 「镜头推进」的"推"、「台词扳机」的"扳"都不是动作，误判会让模型给眼神戏编重心和位移
        const chain = row.chainText.replace(PLAN_LABEL_RE, " ").replace(CAM_CLAUSE_RE, " ");
        if (!FORCE_RE.test(chain)) continue;
        if (!CONTACT_RE.test(chain)) issues.push(`第 ${row.no} 镜发力动作没写触点（身体哪部分碰受力对象哪里；回 A6 动作链／A8 接触）`);
        if (!DIRECTION_RE.test(chain)) issues.push(`第 ${row.no} 镜发力动作没写发力／受力方向（水平推／垂直掀／向下砸／向后拽；回 A6 动作链／A8 接触）`);
        if (!SUPPORT_RE.test(chain)) issues.push(`第 ${row.no} 镜发力动作没写支撑与重心（站在哪、重心压哪条腿、后脚怎么蹬、做完怎么稳住；回 A6 动作链／A8 接触）`);
        // 静态对抗（顶住／托住／按住）不需要位移，写了「抵住」就算交代完，别再逼它编「移动多少」
        if (!RESULT_RE.test(chain) && !STATIC_HOLD_RE.test(chain)) issues.push(`第 ${row.no} 镜受力对象没写位移与结束方式（移动多少、撞到什么、怎么停、何时脱开；回 A6 动作链／A8 接触）`);
    }
    // 景别口径（新包预写表）：只能四档，混合词与"一段一档到底"都要打回
    for (const row of rows) {
        if (/(中近景|中全景|大全景|远景|大特写|半身|中特写)/.test(row.framing)) {
            issues.push(`第 ${row.no} 镜用了「${(row.framing.match(/(中近景|中全景|大全景|远景|大特写|半身|中特写)/) || [""])[0]}」——景别只准四档：全景／中景／近景·特写／强调角度，混合词下游没法对景别承载（回 A10 镜头）`);
        }
    }
    const sizeTag = (framing: string) => {
        // 混合词（中近景等）已在上一闸报过，这里不重复计数
        if (/(中近景|中全景|大全景|远景|大特写|半身|中特写)/.test(framing)) return "";
        return (framing.match(/全景|中景|近景|特写|强调角度/) || [""])[0];
    };
    const sizeTags = rows.map((row) => sizeTag(row.framing));
    if (new Set(sizeTags.filter(Boolean)).size > 1) {
        for (let i = 1; i < rows.length; i += 1) {
            if (sizeTags[i] && sizeTags[i] === sizeTags[i - 1]) {
                issues.push(`第 ${rows[i - 1].no} 镜与第 ${rows[i].no} 镜景别都是「${sizeTags[i]}」——相邻镜头景别要差一档或角度差 30° 以上（33 表【四】景别序列；回 A10 镜头）`);
            }
        }
    }
    if (rows.length >= 3) {
        const tierOf = (row: BoardRow) =>
            /全景/.test(row.framing) ? "全景" : /中景/.test(row.framing) ? "中景" : /(近景|特写)/.test(row.framing) ? "近特" : /强调/.test(row.framing) ? "强调" : row.framing.slice(0, 6);
        if (new Set(rows.map(tierOf)).size < 2) {
            issues.push("全段只有一个景别——这是没分镜；台词扳机／动作爆发／对手反应三个关键拍各要换一次景别或机位（33 表【四】景别序列；回 A10 镜头）");
        }
    }
    if (rows.length === 2) {
        const a = rows[0].framing.replace(/[\d.]+/g, "").replace(/\s+/g, "");
        const b = rows[1].framing.replace(/[\d.]+/g, "").replace(/\s+/g, "");
        if (a && a === b) issues.push("两镜的景别与机位一字不差——这是同机位切镜，应该用推近/跟拍连成一镜（回 A10 镜头）");
        const sa = rows[0].stage.replace(/[\d.]+/g, "").replace(/\s+/g, "");
        const sb = rows[1].stage.replace(/[\d.]+/g, "").replace(/\s+/g, "");
        if (sa && sa === sb) {
            issues.push("第 2 镜的起幅画面是第 1 镜原样复制，只改了数字——换镜必须整格重写：机位高度、离主体距离、构图层次、留白方向至少两项跟上一镜不同（回 A10 镜头）");
        }
    }
    return issues;
}
