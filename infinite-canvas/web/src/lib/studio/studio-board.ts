// 分镜表的机械校验：只管结构，不管文采。纯字符串进出，零依赖，可单独跑自检。
export type BoardRow = { no: string; start: number; end: number; framing: string; chainMax: number | null };

/** 把分镜表解析成可校验的行 */
export function parseBoardRows(board: string): BoardRow[] {
    const rows: BoardRow[] = [];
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
        if (/^(镜|镜头|shot)$/i.test(cells[0])) continue;
        const span = cells[1].match(/(\d+(?:\.\d+)?)\s*[–\-~—]\s*(\d+(?:\.\d+)?)/);
        if (!span) continue;
        const chainCell = cells[5] ?? "";
        let chainMax: number | null = null;
        for (const m of chainCell.matchAll(/(\d+(?:\.\d+)?)\s*[–\-~—]\s*(\d+(?:\.\d+)?)\s*s/g)) {
            const value = Number(m[2]);
            if (chainMax == null || value > chainMax) chainMax = value;
        }
        rows.push({
            no: cells[0] || String(rows.length + 1),
            start: Number(span[1]),
            end: Number(span[2]),
            framing: cells[2] || "",
            chainMax,
        });
    }
    return rows;
}

/** 世界锚点：机位必须挂在陈设/墙面上，不许只给一个角度 */
const ANCHOR_RE = /(门|柜|墙|入口|窗|炉|桌|架|台|案|床|炕|灶|巷|院|廊|柱|梁|梯|吧)/;

/** 分镜表的机械校验：时间有没有断、有没有洞、镜数是不是硬切出来的、机位有没有世界基准 */
export function checkBoard(board: string): string[] {
    const issues: string[] = [];
    const rows = parseBoardRows(board);
    if (!rows.length) return ["分镜表里读不出镜头行（时间列要写成 0.0–9.6s 这种格式）"];
    if (rows.length > 2) issues.push(`排了 ${rows.length} 镜——一段最多 2 镜，多出来的合并回运镜`);
    if (rows[0].start > 0.15) issues.push(`第一镜不是从 0.0 起（写的是 ${rows[0].start}s）`);
    for (let i = 1; i < rows.length; i += 1) {
        if (Math.abs(rows[i].start - rows[i - 1].end) > 0.15) {
            issues.push(`第 ${rows[i - 1].no} 镜出点 ${rows[i - 1].end}s 与第 ${rows[i].no} 镜进点 ${rows[i].start}s 对不上，时间断面了`);
        }
    }
    const last = rows[rows.length - 1];
    if (last.end > 9.65) issues.push(`末镜出点 ${last.end}s 超过 9.6——再靠后 H3 会吃掉收尾`);
    if (rows.length > 1 && last.end - last.start < 1.5) {
        issues.push(`末镜只有 ${(last.end - last.start).toFixed(1)} 秒，短于 1.5 秒，应当并进前一镜而不是硬切出来`);
    }
    for (const row of rows) {
        if (row.chainMax != null && row.end - row.chainMax > 1.0) {
            issues.push(`第 ${row.no} 镜动作链写到 ${row.chainMax}s 就停了，出点是 ${row.end}s，中间 ${(row.end - row.chainMax).toFixed(1)} 秒是空的——把动作的物理过程排细，不许加新动作`);
        }
    }
    // 空间基准：没有这一行，机位和站位就没有参照，模型会把机位甩到房间另一侧，左右整个翻过来
    const anchorLine = String(board || "").split("\n").find((line) => /空间基准\s*[:：]/.test(line)) || "";
    if (!anchorLine) {
        issues.push("缺【空间基准】一行——先以主入口为原点把陈设定位写出来（进门左手/右手/正对面 + 靠哪面墙 + 离门几米），机位和人物站位才有依据");
    } else {
        // 一条轴不够：只说"柜台对着门"，房间可以整个 180° 翻转还成立，左右照样翻
        const axes = new Set<string>();
        for (const word of anchorLine.match(/左|右|东|西|南|北/g) || []) axes.add(word);
        if (/正对面|背后/.test(anchorLine)) axes.add("front");
        if (axes.size < 2) {
            issues.push("空间基准只有一条轴——只写「柜台对着门」的话，房间整个转 180° 仍然成立，人物左右还是会翻。必须两条轴都写：门在哪面墙 + 进门店左手/右手是哪件陈设");
        }
    }
    for (const row of rows) {
        if (row.framing && !ANCHOR_RE.test(row.framing)) {
            issues.push(`第 ${row.no} 镜的「景别与机位」没有世界锚点（只写了角度）——补上：机位在门的哪一侧、朝哪件陈设`);
        }
        if (/画面\s*[左右]/.test(row.framing)) {
            issues.push(`第 ${row.no} 镜的机位用了「画面左/右」——画面方位随机位翻转，改用进门左/右手或靠哪面墙`);
        }
    }
    if (rows.length === 2) {
        const a = rows[0].framing.replace(/[\d.]+/g, "").replace(/\s+/g, "");
        const b = rows[1].framing.replace(/[\d.]+/g, "").replace(/\s+/g, "");
        if (a && a === b) issues.push("两镜的景别与机位一字不差——这是同机位切镜，应该用推近/跟拍连成一镜");
    }
    return issues;
}
