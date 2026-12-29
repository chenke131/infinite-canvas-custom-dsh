import { describe, expect, it } from "bun:test";

import { collectPromptFiles, parsePromptFile } from "@/lib/studio/prompt-file-import";

const SAMPLE = `《太极》第一集 · H3 六段式分镜提示词

---
## 段01｜清晨弃狗·车进乡道｜10s｜2镜｜续接：无
【挂图】1=SC_JKK.png｜2=PR_Car.png

\`\`\`text
subject_definitions:

<Subject 1> is the junction in <Picture 1>.

<Subject 2> is the car in <Picture 2>.

summary:
[reference generation] A car arrives.

retention_analysis:
<Subject 1> stays.

detailed_description:
[Shot 1] Wide shot.

overall_soundscape:
Engine.

non_diegetic_music:
N/A
\`\`\`

---
## 段02｜拎箱丢进草堆｜10s｜2镜｜续接：01
【挂图】1=SC_JKK.png｜2=HU_Diugou.png｜3=PR_BoxFull.png
【挂音】Audio1=老二.wav（S2·<Subject 2>）

\`\`\`text
subject_definitions:

<Subject 1> is the junction in <Picture 1>.

<Subject 2> is the man in <Picture 2>.

<Subject 3> is the box in <Picture 3>.

summary:
[reference generation] He drops the box.

retention_analysis:
<Subject 1> stays.

detailed_description:
[Shot 1] Medium shot.

overall_soundscape:
Grass.

non_diegetic_music:
N/A
\`\`\`
`;

describe("parsePromptFile", () => {
    it("拆出段头、时长、镜数、续接与挂图挂音", () => {
        const parsed = parsePromptFile(SAMPLE);
        expect(parsed.segments.length).toBe(2);
        expect(parsed.segments[0]).toMatchObject({
            no: "01",
            title: "清晨弃狗·车进乡道",
            duration: 10,
            shotCount: 2,
            continuesFrom: "",
            cutKind: "cut",
        });
        expect(parsed.segments[1]).toMatchObject({
            no: "02",
            title: "拎箱丢进草堆",
            continuesFrom: "01",
            cutKind: "continue",
        });
        expect(parsed.segments[0].pictures).toEqual([
            { no: 1, file: "SC_JKK.png" },
            { no: 2, file: "PR_Car.png" },
        ]);
        expect(parsed.segments[1].audios).toEqual([{ no: 1, file: "老二.wav" }]);
        expect(parsed.warnings).toEqual([]);
    });

    it("正文只剥代码围栏，六段式原文保持不动", () => {
        const parsed = parsePromptFile(SAMPLE);
        expect(parsed.segments[0].text.startsWith("subject_definitions:\n")).toBe(true);
        expect(parsed.segments[0].text.endsWith("N/A")).toBe(true);
        expect(parsed.segments[0].text).not.toContain("```");
        expect(parsed.segments[1].text).toContain("[reference generation] He drops the box.");
    });

    it("汇总去重后的图片与音色文件名", () => {
        const files = collectPromptFiles(parsePromptFile(SAMPLE));
        expect(files.pictures).toEqual(["SC_JKK.png", "PR_Car.png", "HU_Diugou.png", "PR_BoxFull.png"]);
        expect(files.audios).toEqual(["老二.wav"]);
    });

    it("缺六段式字段或挂图数量对不上时给出警告", () => {
        const bad = `## 段01｜测试｜10s｜1镜｜续接：无\n【挂图】1=A.png｜2=B.png\n\`\`\`text\nsubject_definitions:\n\n<Subject 1> is A.\n\nsummary:\nhi\n\`\`\``;
        const parsed = parsePromptFile(bad);
        expect(parsed.warnings.length).toBeGreaterThanOrEqual(2);
    });

    it("「【挂音】无」不产生音色引用", () => {
        const text = `## 段01｜测试｜10s｜1镜｜续接：无\n【挂图】1=A.png\n【挂音】无（本段说话人均无参考 wav，走文字音色锁）\n\`\`\`text\nsubject_definitions:\n\n<Subject 1> is A.\n\nsummary:\nhi\n\nretention_analysis:\nok\n\ndetailed_description:\nok\n\noverall_soundscape:\nok\n\nnon_diegetic_music:\nN/A\n\`\`\``;
        expect(parsePromptFile(text).segments[0].audios).toEqual([]);
    });
});
