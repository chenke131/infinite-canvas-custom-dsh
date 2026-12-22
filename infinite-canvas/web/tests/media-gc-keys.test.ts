import { describe, expect, test } from "bun:test";

import { collectMediaStorageKeys } from "../src/services/file-storage";
import { collectImageStorageKeys } from "../src/services/image-storage";

// 归档清理（删画布节点 / 清画布 / 删资产 / 删项目）会按「在用键」清掉没引用的媒体。
// 分镜段的成片键存在 videoUrl、设定卡多版本图存在 images[]，漏收一个就会把成片/四视图误删。
describe("媒体清理：在用键收集", () => {
    test("分镜段 videoUrl 里的成片键算在用，不会被当无主文件清掉", () => {
        const project = {
            id: "p1",
            studio: {
                shots: [
                    { id: "a", no: "S01", videoUrl: "shot-S01:V1StGXR8_Z5jdHi6B-myT" },
                    { id: "b", no: "S02", videoUrl: "shot-S02:abcDEF1234567890" },
                ],
                entities: [{ id: "e1", voiceKey: "audio:voiceKEY12345" }],
            },
        };
        const keys = collectMediaStorageKeys(project);
        expect(keys.has("shot-S01:V1StGXR8_Z5jdHi6B-myT")).toBe(true);
        expect(keys.has("shot-S02:abcDEF1234567890")).toBe(true);
        expect(keys.has("audio:voiceKEY12345")).toBe(true);
    });

    test("以后新加的字段名（不在白名单）只要值像 storageKey 也算在用", () => {
        const keys = collectMediaStorageKeys({ nested: { whateverKey: "video:AbCdEf123456" } });
        expect(keys.has("video:AbCdEf123456")).toBe(true);
    });

    test("普通文本/中文/URL 不会被误认成 storageKey", () => {
        const keys = collectMediaStorageKeys({
            script: "第一场 夜 内",
            url: "https://example.com/a.png",
            time: "10:30:00",
            dataUrl: "data:image/png;base64,AAAA",
        });
        expect(keys.size).toBe(0);
    });

    test("设定卡 images[] 里的 image: 键算在用，不会被图片清理误删", () => {
        const keys = collectImageStorageKeys({
            studio: { entities: [{ id: "e1", coverImage: "image:coverAAAA11", images: ["image:turnBBBB22", "image:turnCCCC33"] }] },
        });
        expect(keys.has("image:coverAAAA11")).toBe(true);
        expect(keys.has("image:turnBBBB22")).toBe(true);
        expect(keys.has("image:turnCCCC33")).toBe(true);
    });
});
