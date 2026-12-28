import { describe, expect, it } from "bun:test";

import {
    appendMedia,
    buildEditExportPlan,
    createEditState,
    editTotalDuration,
    EDIT_ASPECT_SIZES,
    effectiveAudioClips,
    formatEditTime,
    normalizeEditState,
    patchAudioClip,
    patchVideoClip,
    pickSceneCuts,
    reorderIndexAtTime,
    reorderVideoClip,
    splitAtPlayhead,
    splitVideoClipAtPoints,
    trimAudioClipBy,
    trimVideoClipBy,
    videoClipStart,
    type EditMedia,
} from "@/lib/canvas/edit-timeline";

function media(id: string, kind: EditMedia["kind"], duration?: number): EditMedia {
    return { id, kind, name: id, duration, storageKey: `${kind}:${id}` };
}

describe("edit timeline", () => {
    it("appends video/image to main track and audio to audio track at playhead", () => {
        let state = createEditState();
        state = appendMedia(state, media("v1", "video", 4)).state;
        state = appendMedia(state, media("i1", "image")).state;
        const audio = appendMedia(state, media("a1", "audio", 8), { start: 1 });
        state = audio.state;
        expect(state.clips.length).toBe(2);
        expect(state.clips[0].duration).toBe(4);
        expect(state.clips[1].duration).toBe(3);
        expect(editTotalDuration(state)).toBe(7);
        expect(state.audios.length).toBe(1);
        expect(state.audios[0].start).toBe(1);
        expect(audio.clipId).toBe(state.audios[0].id);
        expect(effectiveAudioClips(state)[0].duration).toBe(6);
    });

    it("dedupes same source media by storageKey but still allows a second clip", () => {
        let state = createEditState();
        state = appendMedia(state, media("v1", "video", 4)).state;
        state = appendMedia(state, { ...media("v1-again", "video", 4), storageKey: "video:v1" }).state;
        expect(state.media.length).toBe(1);
        expect(state.clips.length).toBe(2);
        expect(state.clips[0].mediaId).toBe(state.clips[1].mediaId);
    });

    it("splits a video clip at playhead and preserves trims", () => {
        let state = createEditState();
        state = appendMedia(state, media("v1", "video", 10)).state;
        state = appendMedia(state, media("v2", "video", 10)).state;
        state = patchVideoClip(state, state.clips[0].id, { trimIn: 2, duration: 6 });
        state = patchAudioClip(state, appendMedia(state, media("a1", "audio", 8)).state.audios[0].id, { start: 1 });
        const target = state.clips[0].id;
        const result = splitAtPlayhead(state, 4, { kind: "video", id: target });
        expect(result.split).toBe(true);
        expect(result.state.clips.length).toBe(3);
        expect(result.state.clips[0].duration).toBeCloseTo(4, 3);
        expect(result.state.clips[0].trimIn).toBe(2);
        expect(result.state.clips[1].trimIn).toBeCloseTo(6, 3);
        expect(result.state.clips[1].duration).toBeCloseTo(2, 3);
        expect(videoClipStart(result.state.clips, 2)).toBeCloseTo(6, 3);
    });

    it("refuses to split at clip edges and splits audio when playhead is inside audio", () => {
        let state = createEditState();
        state = appendMedia(state, media("v1", "video", 5)).state;
        state = appendMedia(state, media("a1", "audio", 5), { start: 1 }).state;
        expect(splitAtPlayhead(state, 0.02).split).toBe(false);
        const result = splitAtPlayhead(state, 3, { kind: "audio", id: state.audios[0].id });
        expect(result.split).toBe(true);
        expect(result.state.audios.length).toBe(2);
        expect(result.state.audios[0].start).toBe(1);
        expect(result.state.audios[0].duration).toBeCloseTo(2, 3);
        expect(result.state.audios[1].start).toBeCloseTo(3, 3);
        expect(result.state.audios[1].trimIn).toBeCloseTo(2, 3);
        expect(result.target?.kind).toBe("audio");
    });

    it("trims clips within source bounds and reports no-op split when duration hits minimum", () => {
        let state = createEditState();
        state = appendMedia(state, media("v1", "video", 4)).state;
        const clipId = state.clips[0].id;
        state = trimVideoClipBy(state, clipId, "right", 10);
        expect(state.clips[0].duration).toBe(4);
        state = trimVideoClipBy(state, clipId, "left", 1.5);
        expect(state.clips[0].trimIn).toBe(1.5);
        expect(state.clips[0].duration).toBe(2.5);
        state = trimVideoClipBy(state, clipId, "left", -5);
        expect(state.clips[0].trimIn).toBe(0);
        expect(state.clips[0].duration).toBe(4);
        state = trimVideoClipBy(state, clipId, "right", -99);
        expect(state.clips[0].duration).toBe(0.2);

        state = createEditState();
        state = appendMedia(state, media("a1", "audio", 6), { start: 2 }).state;
        const audioId = state.audios[0].id;
        state = trimAudioClipBy(state, audioId, "left", 1);
        expect(state.audios[0].start).toBe(3);
        expect(state.audios[0].trimIn).toBe(1);
        expect(state.audios[0].duration).toBeCloseTo(5, 3);
        state = trimAudioClipBy(state, audioId, "left", -10);
        expect(state.audios[0].start).toBe(2);
        expect(state.audios[0].trimIn).toBe(0);
        expect(state.audios[0].duration).toBeCloseTo(6, 3);
        state = trimAudioClipBy(state, audioId, "right", -99);
        expect(state.audios[0].duration).toBe(0.2);
    });

    it("reorders main track and computes insertion index from pointer time", () => {
        let state = createEditState();
        for (const id of ["v1", "v2", "v3"]) state = appendMedia(state, media(id, "video", 2)).state;
        const [c1, c2, c3] = state.clips;
        expect(reorderIndexAtTime(state.clips, c1.id, 0.5)).toBe(0);
        expect(reorderIndexAtTime(state.clips, c1.id, 1.5)).toBe(1);
        expect(reorderIndexAtTime(state.clips, c1.id, 3.5)).toBe(2);
        expect(reorderIndexAtTime(state.clips, c2.id, 0.5)).toBe(0);
        const reordered = reorderVideoClip(state, c3.id, 0);
        expect(reordered.clips.map((clip) => clip.id)).toEqual([c3.id, c1.id, c2.id]);
        const last = reorderVideoClip(reordered, c3.id, 2);
        expect(last.clips.map((clip) => clip.id)).toEqual([c1.id, c2.id, c3.id]);
    });

    it("splits a clip into multiple pieces by local cut points", () => {
        let state = createEditState();
        state = appendMedia(state, media("v1", "video", 10)).state;
        const clipId = state.clips[0].id;
        state = splitVideoClipAtPoints(state, clipId, [0.5, 1.5, 3.25, 3.3, 9.95]);
        expect(state.clips.length).toBe(4);
        expect(state.clips.map((clip) => clip.duration)).toEqual([0.5, 1, 1.75, 6.75]);
        expect(state.clips[1].trimIn).toBe(0.5);
        expect(state.clips[3].trimIn).toBe(3.25);
    });

    it("builds export plan only with used assets and clamps audio to timeline", () => {
        let state = createEditState();
        state = { ...state, aspect: "9:16", fit: "cover", background: "#112233" };
        state = appendMedia(state, media("v1", "video", 3)).state;
        state = appendMedia(state, media("i1", "image")).state;
        state = { ...state, media: [...state.media, media("u1", "audio", 5)] }; // unused library item
        state = appendMedia(state, media("a1", "audio", 8), { start: 4 }).state;
        state = appendMedia(state, media("a2", "audio", 8), { start: 5 }).state;
        state = patchAudioClip(state, state.audios[1].id, { muted: true });
        const plan = buildEditExportPlan(state);
        expect(plan.width).toBe(1080);
        expect(plan.height).toBe(1920);
        expect(plan.duration).toBe(6);
        expect(plan.fit).toBe("cover");
        expect(plan.background).toBe("#112233");
        expect(plan.clips.length).toBe(2);
        expect(plan.audioClips.length).toBe(1);
        expect(plan.audioClips[0].duration).toBeCloseTo(2, 3);
        expect(plan.assets.map((item) => item.id).sort()).toEqual(["a1", "i1", "v1"]);
    });

    it("normalizes stale state and formats time", () => {
        const normalized = normalizeEditState({
            media: [{ id: "v1", kind: "video", name: "clip", duration: 4, durationMs: 4000 }],
            clips: [
                { id: "c1", mediaId: "v1", trimIn: 9, duration: 99 },
                { id: "c2", mediaId: "missing", duration: 2 },
            ],
            audios: [{ id: "a1", mediaId: "missing", duration: 2 }],
            aspect: "bogus",
            fit: "weird",
            background: "red",
        });
        expect(normalized.clips.length).toBe(1);
        expect(normalized.clips[0].duration).toBe(0.2);
        expect(normalized.aspect).toBe("16:9");
        expect(normalized.fit).toBe("contain");
        expect(normalized.background).toBe("#000000");
        expect(formatEditTime(65.44, true)).toBe("01:05.4");
        expect(formatEditTime(0)).toBe("00:00");
    });

    it("picks scene cuts from sampled frame differences", () => {
        const samples = [
            { time: 0.5, diff: 1 },
            { time: 1.0, diff: 2 },
            { time: 1.5, diff: 80 },
            { time: 2.0, diff: 3 },
            { time: 2.5, diff: 75 },
            { time: 3.0, diff: 2 },
        ];
        expect(pickSceneCuts(samples).map((item) => item.time)).toEqual([1.5, 2.5]);
        expect(pickSceneCuts(samples, { minGap: 1.2 }).map((item) => item.time)).toEqual([1.5]);
        expect(pickSceneCuts([{ time: 0.5, diff: 1 }, { time: 1, diff: 2 }])).toEqual([]);
    });
});
