import { expect, test } from "bun:test";

import { checkProjectReferences, collectProjectStorageKeys } from "../src/lib/canvas/project-references";

test("collects clip keys from videoUrl and multi-version images[] beyond storageKey", () => {
    const project = {
        nodes: [
            {
                metadata: {
                    storageKey: "image:cover00001",
                    videoUrl: "shot-S01:clipkey123456",
                    voiceKey: "voice:audiokey654321",
                    images: [{ storageKey: "image:altversion0001" }, "image:altversion0002"],
                    references: ["shot-S02:clipkey999999"],
                },
            },
        ],
        studio: { shots: [{ videoUrl: "shot-S03:clipkey888888" }] },
    };
    const keys = collectProjectStorageKeys(project);
    expect(keys).toContain("image:cover00001");
    expect(keys).toContain("shot-S01:clipkey123456");
    expect(keys).toContain("voice:audiokey654321");
    expect(keys).toContain("image:altversion0001");
    expect(keys).toContain("image:altversion0002");
    expect(keys).toContain("shot-S02:clipkey999999");
    expect(keys).toContain("shot-S03:clipkey888888");
});

test("does not treat http/blob/data URLs as local storage keys", () => {
    const project = {
        videoUrl: "https://cdn.example.com/a.mp4",
        url: "blob:http://127.0.0.1/uuid",
        dataUrl: "data:image/png;base64,AAAA",
        storageKey: "image:realkey000001",
    };
    expect(collectProjectStorageKeys(project)).toEqual(["image:realkey000001"]);
});

test("splits present and missing references so export can surface lost clips", () => {
    const project = { shots: [{ videoUrl: "shot-S01:clipkey123456" }, { videoUrl: "shot-S02:clipkey654321" }] };
    const available = new Set(["shot-S01:clipkey123456"]);
    const check = checkProjectReferences(project, (key) => available.has(key));
    expect(check.referenced.length).toBe(2);
    expect(check.present).toEqual(["shot-S01:clipkey123456"]);
    expect(check.missing).toEqual(["shot-S02:clipkey654321"]);
});
