import { nanoid } from "nanoid";

export const EDIT_NODE_TYPE = "edit-preview";
export const EDIT_DEFAULT_SIZE = { width: 420, height: 264 };
export const EDIT_MIN_CLIP_SECONDS = 0.2;
export const EDIT_DEFAULT_IMAGE_SECONDS = 3;
export const EDIT_DEFAULT_VIDEO_SECONDS = 5;
export const EDIT_MAX_CLIP_SECONDS = 600;
export const EDIT_FPS = 30;

export const EDIT_ASPECTS = ["16:9", "9:16", "1:1", "4:3"] as const;
export type EditAspect = (typeof EDIT_ASPECTS)[number];

export const EDIT_ASPECT_SIZES: Record<EditAspect, { width: number; height: number }> = {
    "16:9": { width: 1920, height: 1080 },
    "9:16": { width: 1080, height: 1920 },
    "1:1": { width: 1080, height: 1080 },
    "4:3": { width: 1440, height: 1080 },
};

export const EDIT_ASPECT_LABELS: Record<EditAspect, string> = {
    "16:9": "16:9 横屏",
    "9:16": "9:16 竖屏",
    "1:1": "1:1 方形",
    "4:3": "4:3 经典",
};

export type EditFit = "contain" | "cover";
export type EditMediaKind = "video" | "image" | "audio";
export type EditMediaSource = "generated" | "saved" | "uploaded" | "linked";

export type EditMedia = {
    id: string;
    kind: EditMediaKind;
    name: string;
    /** IndexedDB 媒体键：image:xxx / video:xxx / audio:xxx */
    storageKey?: string;
    /** 远程地址或当前会话 blob 地址；仅作为 storageKey 找不到时的后备 */
    url?: string;
    /** 来源画布节点，打开编辑器时用于补全可访问地址 */
    nodeId?: string;
    projectId?: string;
    projectName?: string;
    width?: number;
    height?: number;
    /** 源素材总时长（秒）；图片为空 */
    duration?: number;
    mimeType?: string;
    bytes?: number;
    source?: EditMediaSource;
    createdAt?: number;
};

/** 主轨片段：按数组顺序首尾相接，start 由前面片段时长累加得到 */
export type EditVideoClip = {
    id: string;
    mediaId: string;
    trimIn: number;
    duration: number;
    volume: number;
    muted?: boolean;
};

/** 音频轨片段：可独立摆在时间线任意位置，与视频原声混音 */
export type EditAudioClip = {
    id: string;
    mediaId: string;
    start: number;
    trimIn: number;
    duration: number;
    volume: number;
    muted?: boolean;
};

export type EditExportRecord = {
    storageKey?: string;
    url?: string;
    filename?: string;
    bytes?: number;
    durationMs?: number;
    width?: number;
    height?: number;
    exportedAt?: number;
    nodeId?: string;
};

export type EditState = {
    media: EditMedia[];
    clips: EditVideoClip[];
    audios: EditAudioClip[];
    aspect: EditAspect;
    fit: EditFit;
    background: string;
    lastExport?: EditExportRecord;
};

export type EditClipTarget = { kind: "video" | "audio"; id: string };

export type EditExportPlan = {
    width: number;
    height: number;
    fps: number;
    fit: EditFit;
    background: string;
    duration: number;
    assets: Array<{ id: string; kind: EditMediaKind; mime?: string; filename?: string }>;
    clips: Array<{ mediaId: string; trimIn: number; duration: number; volume: number; muted: boolean }>;
    audioClips: Array<{ mediaId: string; start: number; trimIn: number; duration: number; volume: number; muted: boolean }>;
};

export const clampNumber = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const roundTime = (value: number) => Math.round(value * 1000) / 1000;

export function editId(prefix: string) {
    return `${prefix}-${nanoid(10)}`;
}

export function createEditState(): EditState {
    return {
        media: [],
        clips: [],
        audios: [],
        aspect: "16:9",
        fit: "contain",
        background: "#000000",
    };
}

function normalizeMedia(raw: unknown): EditMedia | null {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as Partial<EditMedia>;
    if (typeof item.id !== "string" || !item.id) return null;
    if (item.kind !== "video" && item.kind !== "image" && item.kind !== "audio") return null;
    const duration = Number(item.duration);
    return {
        id: item.id,
        kind: item.kind,
        name: typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.kind === "video" ? "视频素材" : item.kind === "image" ? "图片素材" : "音频素材",
        storageKey: typeof item.storageKey === "string" && item.storageKey ? item.storageKey : undefined,
        url: typeof item.url === "string" && item.url ? item.url : undefined,
        nodeId: typeof item.nodeId === "string" && item.nodeId ? item.nodeId : undefined,
        projectId: typeof item.projectId === "string" && item.projectId ? item.projectId : undefined,
        projectName: typeof item.projectName === "string" && item.projectName ? item.projectName : undefined,
        width: Number.isFinite(Number(item.width)) && Number(item.width) > 0 ? Number(item.width) : undefined,
        height: Number.isFinite(Number(item.height)) && Number(item.height) > 0 ? Number(item.height) : undefined,
        duration: Number.isFinite(duration) && duration > 0 ? duration : undefined,
        mimeType: typeof item.mimeType === "string" && item.mimeType ? item.mimeType : undefined,
        bytes: Number.isFinite(Number(item.bytes)) && Number(item.bytes) > 0 ? Number(item.bytes) : undefined,
        source: item.source === "saved" || item.source === "uploaded" || item.source === "linked" || item.source === "generated" ? item.source : undefined,
        createdAt: Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : undefined,
    };
}

export function normalizeEditState(value: unknown): EditState {
    const base = createEditState();
    if (!value || typeof value !== "object") return base;
    const raw = value as Partial<EditState>;
    const media = Array.isArray(raw.media) ? raw.media.map(normalizeMedia).filter((item): item is EditMedia => Boolean(item)) : [];
    const seen = new Set<string>();
    const uniqueMedia = media.filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
    });
    const mediaById = new Map(uniqueMedia.map((item) => [item.id, item]));

    const clips: EditVideoClip[] = [];
    for (const item of Array.isArray(raw.clips) ? raw.clips : []) {
        if (!item || typeof item !== "object") continue;
        const clip = item as Partial<EditVideoClip>;
        const media = typeof clip.mediaId === "string" ? mediaById.get(clip.mediaId) : undefined;
        if (!media || (media.kind !== "video" && media.kind !== "image")) continue;
        const trimIn = media.kind === "image" ? 0 : Math.max(0, roundTime(Number(clip.trimIn) || 0));
        const sourceDuration = media.duration && media.duration > 0 ? media.duration : undefined;
        const maxDuration = media.kind === "image" ? EDIT_MAX_CLIP_SECONDS : Math.max(EDIT_MIN_CLIP_SECONDS, (sourceDuration || trimIn + (Number(clip.duration) || EDIT_DEFAULT_VIDEO_SECONDS)) - trimIn);
        clips.push({
            id: typeof clip.id === "string" && clip.id ? clip.id : editId("clip"),
            mediaId: media.id,
            trimIn,
            duration: roundTime(clampNumber(Number(clip.duration) || (media.kind === "image" ? EDIT_DEFAULT_IMAGE_SECONDS : EDIT_DEFAULT_VIDEO_SECONDS), EDIT_MIN_CLIP_SECONDS, Math.min(EDIT_MAX_CLIP_SECONDS, maxDuration))),
            volume: clampNumber(Number.isFinite(Number(clip.volume)) ? Number(clip.volume) : 1, 0, 1),
            muted: Boolean(clip.muted),
        });
    }

    const audios: EditAudioClip[] = [];
    for (const item of Array.isArray(raw.audios) ? raw.audios : []) {
        if (!item || typeof item !== "object") continue;
        const clip = item as Partial<EditAudioClip>;
        const media = typeof clip.mediaId === "string" ? mediaById.get(clip.mediaId) : undefined;
        if (!media || media.kind !== "audio") continue;
        const trimIn = Math.max(0, roundTime(Number(clip.trimIn) || 0));
        const sourceDuration = media.duration && media.duration > 0 ? media.duration : undefined;
        const maxDuration = Math.max(EDIT_MIN_CLIP_SECONDS, (sourceDuration || trimIn + (Number(clip.duration) || EDIT_DEFAULT_VIDEO_SECONDS)) - trimIn);
        audios.push({
            id: typeof clip.id === "string" && clip.id ? clip.id : editId("aclip"),
            mediaId: media.id,
            start: Math.max(0, roundTime(Number(clip.start) || 0)),
            trimIn,
            duration: roundTime(clampNumber(Number(clip.duration) || EDIT_DEFAULT_VIDEO_SECONDS, EDIT_MIN_CLIP_SECONDS, Math.min(EDIT_MAX_CLIP_SECONDS, maxDuration))),
            volume: clampNumber(Number.isFinite(Number(clip.volume)) ? Number(clip.volume) : 1, 0, 1),
            muted: Boolean(clip.muted),
        });
    }

    const aspect = EDIT_ASPECTS.includes(raw.aspect as EditAspect) ? (raw.aspect as EditAspect) : "16:9";
    const background = typeof raw.background === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.background) ? raw.background : "#000000";
    const lastExport = raw.lastExport && typeof raw.lastExport === "object" ? raw.lastExport : undefined;

    return {
        media: uniqueMedia,
        clips,
        audios,
        aspect,
        fit: raw.fit === "cover" ? "cover" : "contain",
        background,
        ...(lastExport ? { lastExport } : {}),
    };
}

export function getEditMedia(state: EditState, mediaId: string) {
    return state.media.find((item) => item.id === mediaId);
}

export function totalVideoDuration(clips: EditVideoClip[]) {
    return roundTime(clips.reduce((sum, clip) => sum + clip.duration, 0));
}

export function editTotalDuration(state: EditState) {
    return totalVideoDuration(state.clips);
}

export function videoClipStart(clips: EditVideoClip[], index: number) {
    let start = 0;
    for (let i = 0; i < index && i < clips.length; i += 1) start += clips[i].duration;
    return roundTime(start);
}

export function locateVideoClip(clips: EditVideoClip[], time: number) {
    let start = 0;
    for (let index = 0; index < clips.length; index += 1) {
        const clip = clips[index];
        const end = start + clip.duration;
        if (time >= start && (time < end || (index === clips.length - 1 && time <= end))) {
            return { index, clip, start: roundTime(start), local: clampNumber(roundTime(time - start), 0, clip.duration) };
        }
        start = end;
    }
    return null;
}

export function locateAudioClip(audios: EditAudioClip[], time: number) {
    return audios.find((clip) => time >= clip.start && time < clip.start + clip.duration) || null;
}

/** 素材源是否已存在（按键 / 节点身份判重），用于连线自动导入与重复添加去重媒体本体 */
export function findSameMedia(state: EditState, media: Pick<EditMedia, "kind" | "storageKey" | "nodeId" | "projectId" | "url">) {
    return (
        state.media.find((item) => {
            if (item.kind !== media.kind) return false;
            if (media.storageKey && item.storageKey === media.storageKey) return true;
            if (media.nodeId && item.nodeId === media.nodeId && (item.projectId || "") === (media.projectId || "")) return true;
            if (media.url && item.url === media.url) return true;
            return false;
        }) || null
    );
}

/**
 * 把素材加入媒体库并追加到时间线（视频/图片进主轨末尾，音频按 start 放到音频轨）。
 * 同一个 storageKey 再次添加时复用媒体记录，但会新增一个片段，方便同一镜头重复使用。
 */
export function appendMedia(state: EditState, input: EditMedia, options?: { start?: number }): { state: EditState; mediaId: string; clipId?: string } {
    const existing = findSameMedia(state, input);
    const media = existing || input;
    const mediaList = existing ? state.media : [...state.media, input];

    if (media.kind === "image") {
        const clip: EditVideoClip = { id: editId("clip"), mediaId: media.id, trimIn: 0, duration: EDIT_DEFAULT_IMAGE_SECONDS, volume: 1, muted: true };
        return { state: { ...state, media: mediaList, clips: [...state.clips, clip] }, mediaId: media.id, clipId: clip.id };
    }
    if (media.kind === "video") {
        const duration = clampNumber(media.duration || EDIT_DEFAULT_VIDEO_SECONDS, EDIT_MIN_CLIP_SECONDS, EDIT_MAX_CLIP_SECONDS);
        const clip: EditVideoClip = { id: editId("clip"), mediaId: media.id, trimIn: 0, duration: roundTime(duration), volume: 1, muted: false };
        return { state: { ...state, media: mediaList, clips: [...state.clips, clip] }, mediaId: media.id, clipId: clip.id };
    }

    const timeline = totalVideoDuration(state.clips);
    const maxStart = timeline > 0 ? Math.max(0, timeline - EDIT_MIN_CLIP_SECONDS) : Math.max(0, options?.start || 0);
    const start = roundTime(clampNumber(options?.start ?? 0, 0, maxStart));
    const duration = clampNumber(media.duration || EDIT_DEFAULT_VIDEO_SECONDS, EDIT_MIN_CLIP_SECONDS, EDIT_MAX_CLIP_SECONDS);
    const clip: EditAudioClip = { id: editId("aclip"), mediaId: media.id, start, trimIn: 0, duration: roundTime(duration), volume: 1, muted: false };
    return { state: { ...state, media: mediaList, audios: [...state.audios, clip] }, mediaId: media.id, clipId: clip.id };
}

export function appendMediaBatch(state: EditState, items: Array<{ media: EditMedia; start?: number }>): { state: EditState; added: number } {
    let next = state;
    let added = 0;
    for (const item of items) {
        const result = appendMedia(next, item.media, { start: item.start });
        next = result.state;
        added += 1;
    }
    return { state: next, added };
}

export function patchVideoClip(state: EditState, clipId: string, patch: Partial<Omit<EditVideoClip, "id" | "mediaId">>): EditState {
    return {
        ...state,
        clips: state.clips.map((clip) => {
            if (clip.id !== clipId) return clip;
            const media = getEditMedia(state, clip.mediaId);
            const isImage = media?.kind === "image";
            const srcDuration = media?.duration && media.duration > 0 ? media.duration : isImage ? EDIT_MAX_CLIP_SECONDS : clip.trimIn + clip.duration;
            let trimIn = isImage ? 0 : clampNumber(patch.trimIn ?? clip.trimIn, 0, Math.max(0, srcDuration - EDIT_MIN_CLIP_SECONDS));
            let duration = patch.duration ?? clip.duration;
            const maxDuration = isImage ? EDIT_MAX_CLIP_SECONDS : Math.max(EDIT_MIN_CLIP_SECONDS, srcDuration - trimIn);
            duration = clampNumber(duration, EDIT_MIN_CLIP_SECONDS, Math.min(EDIT_MAX_CLIP_SECONDS, maxDuration));
            if (!isImage && trimIn + duration > srcDuration) duration = Math.max(EDIT_MIN_CLIP_SECONDS, srcDuration - trimIn);
            return {
                ...clip,
                trimIn: roundTime(trimIn),
                duration: roundTime(duration),
                volume: clampNumber(patch.volume ?? clip.volume, 0, 1),
                muted: patch.muted ?? clip.muted ?? false,
            };
        }),
    };
}

export function patchAudioClip(state: EditState, clipId: string, patch: Partial<Omit<EditAudioClip, "id" | "mediaId">>): EditState {
    const timeline = totalVideoDuration(state.clips) || EDIT_MAX_CLIP_SECONDS;
    return {
        ...state,
        audios: state.audios.map((clip) => {
            if (clip.id !== clipId) return clip;
            const media = getEditMedia(state, clip.mediaId);
            const srcDuration = media?.duration && media.duration > 0 ? media.duration : clip.trimIn + clip.duration;
            const trimIn = clampNumber(patch.trimIn ?? clip.trimIn, 0, Math.max(0, srcDuration - EDIT_MIN_CLIP_SECONDS));
            const maxDuration = Math.min(EDIT_MAX_CLIP_SECONDS, Math.max(EDIT_MIN_CLIP_SECONDS, srcDuration - trimIn));
            const duration = clampNumber(patch.duration ?? clip.duration, EDIT_MIN_CLIP_SECONDS, maxDuration);
            const maxStart = Math.max(0, (totalVideoDuration(state.clips) || timeline) - EDIT_MIN_CLIP_SECONDS);
            const start = clampNumber(patch.start ?? clip.start, 0, timeline > 0 ? maxStart : Math.max(0, patch.start ?? clip.start));
            return {
                ...clip,
                start: roundTime(start),
                trimIn: roundTime(trimIn),
                duration: roundTime(duration),
                volume: clampNumber(patch.volume ?? clip.volume, 0, 1),
                muted: patch.muted ?? clip.muted ?? false,
            };
        }),
    };
}

/** 拖拽片段边缘裁剪：delta>0 表示向右拖。主轨任意裁剪后会自然推动后续片段。 */
export function trimVideoClipBy(state: EditState, clipId: string, edge: "left" | "right", delta: number): EditState {
    const clip = state.clips.find((item) => item.id === clipId);
    if (!clip) return state;
    const media = getEditMedia(state, clip.mediaId);
    if (edge === "right") return patchVideoClip(state, clipId, { duration: clip.duration + delta });
    if (media?.kind === "image") return patchVideoClip(state, clipId, { duration: clip.duration - delta });
    const srcDuration = media?.duration && media.duration > 0 ? media.duration : clip.trimIn + clip.duration;
    const nextTrim = clampNumber(clip.trimIn + delta, 0, Math.max(0, srcDuration - EDIT_MIN_CLIP_SECONDS));
    const actual = nextTrim - clip.trimIn;
    return patchVideoClip(state, clipId, { trimIn: nextTrim, duration: Math.max(EDIT_MIN_CLIP_SECONDS, clip.duration - actual) });
}

export function trimAudioClipBy(state: EditState, clipId: string, edge: "left" | "right", delta: number): EditState {
    const clip = state.audios.find((item) => item.id === clipId);
    if (!clip) return state;
    if (edge === "right") return patchAudioClip(state, clipId, { duration: clip.duration + delta });
    let shift = delta;
    if (shift < 0) shift = Math.max(shift, -clip.start);
    const media = getEditMedia(state, clip.mediaId);
    const srcDuration = media?.duration && media.duration > 0 ? media.duration : clip.trimIn + clip.duration;
    const nextTrim = clampNumber(clip.trimIn + shift, 0, Math.max(0, srcDuration - EDIT_MIN_CLIP_SECONDS));
    const actual = nextTrim - clip.trimIn;
    return patchAudioClip(state, clipId, { trimIn: nextTrim, start: clip.start + actual, duration: Math.max(EDIT_MIN_CLIP_SECONDS, clip.duration - actual) });
}

export function removeVideoClip(state: EditState, clipId: string): EditState {
    return { ...state, clips: state.clips.filter((clip) => clip.id !== clipId) };
}

export function removeAudioClip(state: EditState, clipId: string): EditState {
    return { ...state, audios: state.audios.filter((clip) => clip.id !== clipId) };
}

export function removeClip(state: EditState, target: EditClipTarget): EditState {
    return target.kind === "video" ? removeVideoClip(state, target.id) : removeAudioClip(state, target.id);
}

export function splitVideoClipAt(state: EditState, clipId: string, timelineTime: number): { state: EditState; split: boolean } {
    const index = state.clips.findIndex((clip) => clip.id === clipId);
    if (index < 0) return { state, split: false };
    const start = videoClipStart(state.clips, index);
    const clip = state.clips[index];
    const local = timelineTime - start;
    const margin = 0.15;
    if (local < margin || local > clip.duration - margin) return { state, split: false };
    const leftDuration = roundTime(local);
    const rightDuration = roundTime(clip.duration - local);
    const left: EditVideoClip = { ...clip, duration: leftDuration };
    const right: EditVideoClip = { ...clip, id: editId("clip"), trimIn: roundTime(clip.trimIn + local), duration: rightDuration };
    const clips = [...state.clips.slice(0, index), left, right, ...state.clips.slice(index + 1)];
    return { state: { ...state, clips }, split: true };
}

export function splitVideoClipAtPoints(state: EditState, clipId: string, localTimes: number[], maxPieces = 24): EditState {
    const index = state.clips.findIndex((clip) => clip.id === clipId);
    if (index < 0) return state;
    const clip = state.clips[index];
    const margin = 0.15;
    const sorted = Array.from(new Set(localTimes.map((value) => roundTime(value)).filter((value) => value > margin && value < clip.duration - margin))).sort((a, b) => a - b);
    const cuts: number[] = [];
    for (const value of sorted) {
        if (value - (cuts[cuts.length - 1] ?? 0) < margin) continue;
        if (clip.duration - value < margin) continue;
        cuts.push(value);
    }
    if (!cuts.length) return state;
    const limited = cuts.slice(0, maxPieces - 1);
    const boundaries = [0, ...limited, clip.duration];
    const pieces: EditVideoClip[] = [];
    for (let i = 0; i < boundaries.length - 1; i += 1) {
        const start = boundaries[i];
        const end = boundaries[i + 1];
        if (end - start < 0.05) continue;
        pieces.push({
            ...clip,
            id: i === 0 ? clip.id : editId("clip"),
            trimIn: roundTime(clip.trimIn + start),
            duration: roundTime(end - start),
        });
    }
    return { ...state, clips: [...state.clips.slice(0, index), ...pieces, ...state.clips.slice(index + 1)] };
}

export function splitAudioClipAt(state: EditState, clipId: string, timelineTime: number): { state: EditState; split: boolean } {
    const index = state.audios.findIndex((clip) => clip.id === clipId);
    if (index < 0) return { state, split: false };
    const clip = state.audios[index];
    const local = timelineTime - clip.start;
    const margin = 0.15;
    if (local < margin || local > clip.duration - margin) return { state, split: false };
    const left: EditAudioClip = { ...clip, duration: roundTime(local) };
    const right: EditAudioClip = { ...clip, id: editId("aclip"), start: roundTime(clip.start + local), trimIn: roundTime(clip.trimIn + local), duration: roundTime(clip.duration - local) };
    const audios = [...state.audios.slice(0, index), left, right, ...state.audios.slice(index + 1)];
    return { state: { ...state, audios }, split: true };
}

/** 在当前播放头处分割：优先切选中的片段；未选中时切播放头所在的主轨片段，其次切音频片段。 */
export function splitAtPlayhead(state: EditState, time: number, selected?: EditClipTarget | null): { state: EditState; split: boolean; target?: EditClipTarget } {
    if (selected?.kind === "video") {
        const result = splitVideoClipAt(state, selected.id, time);
        if (result.split) return { ...result, target: selected };
    }
    if (selected?.kind === "audio") {
        const result = splitAudioClipAt(state, selected.id, time);
        if (result.split) return { ...result, target: selected };
    }
    const located = locateVideoClip(state.clips, time);
    if (located) {
        const result = splitVideoClipAt(state, located.clip.id, time);
        if (result.split) return { ...result, target: { kind: "video", id: located.clip.id } };
        // 播放头正好在视频片段边缘时，允许继续尝试切同位置的音频片段。
    }
    const audio = locateAudioClip(state.audios, time);
    if (audio) {
        const result = splitAudioClipAt(state, audio.id, time);
        if (result.split) return { ...result, target: { kind: "audio", id: audio.id } };
    }
    return { state, split: false };
}

/** 主轨排序： draggedId 放到移除后数组的 targetIndex 位置（0..剩余片段数） */
export function reorderVideoClip(state: EditState, draggedId: string, targetIndex: number): EditState {
    const from = state.clips.findIndex((clip) => clip.id === draggedId);
    if (from < 0) return state;
    const next = [...state.clips];
    const [moved] = next.splice(from, 1);
    const index = Math.round(clampNumber(targetIndex, 0, next.length));
    next.splice(index, 0, moved);
    return { ...state, clips: next };
}

/** 根据拖拽指针的横向时间落点计算主轨插入索引（与片段中点比较） */
export function reorderIndexAtTime(clips: EditVideoClip[], draggedId: string, pointerLocalTime: number) {
    const others = clips.filter((clip) => clip.id !== draggedId);
    let cursor = 0;
    for (let index = 0; index < others.length; index += 1) {
        const middle = cursor + others[index].duration / 2;
        if (pointerLocalTime < middle) return index;
        cursor += others[index].duration;
    }
    return others.length;
}

export function duplicateVideoClip(state: EditState, clipId: string): { state: EditState; clipId?: string } {
    const index = state.clips.findIndex((clip) => clip.id === clipId);
    if (index < 0) return { state };
    const copy: EditVideoClip = { ...state.clips[index], id: editId("clip") };
    const clips = [...state.clips.slice(0, index + 1), copy, ...state.clips.slice(index + 1)];
    return { state: { ...state, clips }, clipId: copy.id };
}

export function duplicateAudioClip(state: EditState, clipId: string): { state: EditState; clipId?: string } {
    const index = state.audios.findIndex((clip) => clip.id === clipId);
    if (index < 0) return { state };
    const source = state.audios[index];
    const timeline = totalVideoDuration(state.clips);
    const maxStart = Math.max(0, timeline - EDIT_MIN_CLIP_SECONDS);
    const nextStart = timeline > 0 ? Math.min(source.start + source.duration, maxStart) : source.start + source.duration;
    const copy: EditAudioClip = { ...source, id: editId("aclip"), start: roundTime(nextStart) };
    const audios = [...state.audios.slice(0, index + 1), copy, ...state.audios.slice(index + 1)];
    return { state: { ...state, audios }, clipId: copy.id };
}

export function moveAudioClip(state: EditState, clipId: string, start: number): EditState {
    return patchAudioClip(state, clipId, { start });
}

/** 时间线里所有待叠加的音频（含被主轨总时长截断的有效时长），导出与预览共用。 */
export function effectiveAudioClips(state: EditState) {
    const total = editTotalDuration(state);
    return state.audios
        .map((clip) => {
            const start = Math.max(0, clip.start);
            const duration = Math.min(clip.duration, Math.max(0, total - start));
            return { ...clip, start, duration: roundTime(duration) };
        })
        .filter((clip) => clip.start < total - 0.01 && clip.duration >= 0.05);
}

export function buildEditExportPlan(state: EditState): EditExportPlan {
    const normalized = normalizeEditState(state);
    const size = EDIT_ASPECT_SIZES[normalized.aspect];
    const total = totalVideoDuration(normalized.clips);
    const usedIds = new Set<string>();
    const clips = normalized.clips.map((clip) => {
        usedIds.add(clip.mediaId);
        return { mediaId: clip.mediaId, trimIn: clip.trimIn, duration: clip.duration, volume: clip.volume, muted: Boolean(clip.muted) };
    });
    const audioClips = effectiveAudioClips(normalized)
        .filter((clip) => !clip.muted && clip.volume > 0.0001)
        .map((clip) => {
            usedIds.add(clip.mediaId);
            return { mediaId: clip.mediaId, start: clip.start, trimIn: clip.trimIn, duration: clip.duration, volume: clip.volume, muted: false };
        });
    const mediaById = new Map(normalized.media.map((item) => [item.id, item]));
    const assets = Array.from(usedIds)
        .map((id) => mediaById.get(id))
        .filter((item): item is EditMedia => Boolean(item))
        .map((item) => ({ id: item.id, kind: item.kind, mime: item.mimeType, filename: item.name }));
    return {
        width: size.width,
        height: size.height,
        fps: EDIT_FPS,
        fit: normalized.fit,
        background: normalized.background,
        duration: total,
        assets,
        clips,
        audioClips,
    };
}

/** 从连续采样差分里挑镜头切换点（智能分割）。返回 time 仍为采样对应的时间。 */
export function pickSceneCuts(samples: Array<{ time: number; diff: number }>, options?: { threshold?: number; minGap?: number; maxCuts?: number }) {
    const threshold = options?.threshold ?? 20;
    const minGap = options?.minGap ?? 0.8;
    const maxCuts = options?.maxCuts ?? 12;
    if (!samples.length) return [];
    const diffs = samples.map((item) => item.diff).sort((a, b) => a - b);
    const median = diffs[Math.floor(diffs.length / 2)] || 0;
    const limit = Math.max(threshold, median * 4 + 6);
    const candidates = samples
        .map((item, index) => ({ ...item, index }))
        .filter((item) => item.diff >= limit)
        .sort((a, b) => b.diff - a.diff);
    const picked: Array<{ time: number; diff: number }> = [];
    for (const candidate of candidates) {
        if (picked.length >= maxCuts) break;
        if (picked.some((item) => Math.abs(item.time - candidate.time) < minGap)) continue;
        picked.push({ time: candidate.time, diff: candidate.diff });
    }
    return picked.sort((a, b) => a.time - b.time);
}

export function formatEditTime(seconds: number, withTenths = false) {
    const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    const totalTenths = Math.round(safe * 10);
    const minutes = Math.floor(totalTenths / 600);
    const secs = Math.floor((totalTenths % 600) / 10);
    const tenths = totalTenths % 10;
    const base = `${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    return withTenths ? `${base}.${tenths}` : base;
}

export function formatEditPrecise(seconds: number, digits = 2) {
    const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    const rounded = Number(safe.toFixed(digits));
    const text = String(rounded);
    return text.includes(".") ? `${text}s` : `${text}.0s`;
}
