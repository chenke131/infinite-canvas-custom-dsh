import { expect, test } from "bun:test";
import { checkBoard } from "../src/lib/studio/studio-board";
import { checkPrompt } from "../src/lib/studio/prompt-check";

const BOARD_HEAD = `镜头数：1
空间基准：进门左手贴墙是木柜台；折叠桌在柜台正对面，长凳在桌外侧。

| 镜 | 时间 | 景别与机位 | 镜头运动（起幅→落幅·焦点） | 起幅画面 | 动作链（含物理结果） | 台词 |
|---|---|---|---|---|---|---|`;

test("翻车 BOARD：发力动作缺触点/支撑重心/位移结果，被闸门报出", () => {
    const board = `${BOARD_HEAD}
| 1 | 0.0–9.6s | 中景，机位齐胸，站在长凳外侧朝折叠桌 | 固定，焦点在壮汉上半身 | 壮汉站桌右端，面朝柜台后的摊主 | 壮汉推了一下桌子，桌上的碗掉下来 | (S1) 低声：“来。” |`;
    const issues = checkBoard(board);
    const forceIssues = issues.filter((i) => /触点|发力／受力方向|支撑与重心|位移与结束/.test(i));
    expect(forceIssues.length).toBeGreaterThan(0);
    expect(forceIssues.some((i) => i.includes("触点"))).toBe(true);
    expect(forceIssues.some((i) => i.includes("支撑与重心"))).toBe(true);
    expect(forceIssues.some((i) => i.includes("位移与结束"))).toBe(true);
});

test("补齐 BOARD：五件写全后，不再报发力线索 issue", () => {
    const board = `${BOARD_HEAD}
| 1 | 0.0–9.6s | 中景，机位贴地，站在长凳外侧朝折叠桌 | 固定后缓推，焦点在壮汉上半身与桌腿 | 壮汉站桌右端，面朝柜台后的摊主 | 0.5–1.0s 后脚后撤半步蹬地、屈膝沉腰，双掌扣住桌沿；1.0–2.0s 腿蹬伸、腰胯前顶、肩臂把力传到桌上，桌腿在砖地滞重一顿后擦地向左滑出；2.0–3.0s 桌角撞到长凳顿住回弹，陶罐因急停向前甩出滚落；3.0–4.0s 壮汉被反作用力带得一晃，前一步抵住、双手撑桌稳住，胸口起伏 | (S1) 低声：“来。” |`;
    const issues = checkBoard(board);
    const forceIssues = issues.filter((i) => /触点|发力／受力方向|支撑与重心|位移与结束/.test(i));
    expect(forceIssues).toEqual([]);
});

const PROMPT_HEAD = `subject_definitions:
<Subject 1> is the LOCATION in <Picture 1>.
<Subject 3> is the Big Guy in <Picture 3>.

summary:
[reference generation] The segment opens on the carried-over closing frame.

retention_analysis:
[Shot 1] first frame: fully_preserved.

detailed_description:
Photorealistic cinematic; 16:9.
`;

test("翻车英文正文：发力动作缺身体支撑与物体结果线索，被 checkPrompt 报出", () => {
    const text = `${PROMPT_HEAD}[Shot 1] At 00:00.000 the camera holds fixed. The Big Guy presses both palms onto the tabletop and flips it over; the jars fall off onto the ground.

overall_soundscape:
Alley ambience; jar clatter.

non_diegetic_music:
N/A`;
    const issues = checkPrompt(text);
    expect(issues.some((i) => i.includes("身体支撑链"))).toBe(true);
});

test("补齐英文正文：身体链与物体结果齐全后，不报发力线索 issue", () => {
    const text = `${PROMPT_HEAD}[Shot 1] At 00:00.000 the camera holds fixed. The Big Guy braces his rear foot, bends his knee and waist, then drives his legs and hip forward, his shoulders and arms transferring the weight onto the table edge; the table legs scrape and slide across the brick floor, crash into the bench and come to a stop, the jars bounce and roll half a meter and rest. He lurches half a step forward and braces himself on the table, his chest heaving.

overall_soundscape:
Alley ambience; table leg scrape; jar clatter.

non_diegetic_music:
N/A`;
    const issues = checkPrompt(text);
    expect(issues.some((i) => i.includes("身体支撑链"))).toBe(false);
    expect(issues.some((i) => i.includes("位移与结束结果"))).toBe(false);
});
