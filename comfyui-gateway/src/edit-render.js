import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const FPS_DEFAULT = 30;
const MIN_CLIP_SECONDS = 0.1;
const MAX_TOTAL_SECONDS = 3600;
const MAX_CLIPS = 80;
const MAX_AUDIO_CLIPS = 40;
const MAX_ASSETS = 100;

function invalid(message, code = "invalid_edit_plan", status = 400) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function roundTime(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function sanitizeColor(value) {
  const raw = String(value || "#000000").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return `0x${raw.slice(1)}`;
  return "0x000000";
}

function extensionFor(asset) {
  const fromName = path.extname(String(asset.filename || "")).replace(/^\./, "").toLowerCase();
  const allowed = ["mp4", "webm", "mov", "mkv", "m4v", "png", "jpg", "jpeg", "webp", "bmp", "gif", "mp3", "wav", "m4a", "aac", "ogg", "flac"];
  if (allowed.includes(fromName)) return fromName;
  const mime = String(asset.mime || "").toLowerCase();
  if (mime.includes("webm")) return "webm";
  if (mime.includes("quicktime")) return "mov";
  if (mime.includes("mp4")) return asset.kind === "audio" ? "m4a" : "mp4";
  if (mime.includes("png")) return "png";
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("flac")) return "flac";
  if (mime.includes("aac")) return "aac";
  return asset.kind === "image" ? "png" : asset.kind === "audio" ? "mp3" : "mp4";
}

function ffmpegCandidates(config) {
  const exe = process.platform === "win32" ? ".exe" : "";
  const list = [];
  const push = (value) => {
    if (value && !list.includes(value)) list.push(value);
  };
  if (process.env.FFMPEG_PATH) push(process.env.FFMPEG_PATH);
  push(`ffmpeg${exe}`);
  const roots = [];
  if (config?.comfyDir) roots.push(path.join(config.comfyDir, "ffmpeg"), config.comfyDir);
  roots.push(path.resolve(config?.rootDir || process.cwd(), "..", "..", "MiniMaxH3", "ffmpeg"));
  roots.push("E:/MiniMaxH3/ffmpeg", "D:/MiniMaxH3/ffmpeg", "C:/ffmpeg");
  for (const root of roots) {
    try {
      if (!fs.existsSync(root)) continue;
      const direct = [path.join(root, "bin", `ffmpeg${exe}`), path.join(root, `ffmpeg${exe}`)];
      for (const item of direct) if (fs.existsSync(item)) push(item);
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const nested = path.join(root, entry.name, "bin", `ffmpeg${exe}`);
        if (fs.existsSync(nested)) push(nested);
      }
    } catch {
      // Ignore unreadable fallback directories.
    }
  }
  return list;
}

function ffprobeCandidates(config) {
  const exe = process.platform === "win32" ? ".exe" : "";
  const list = [];
  const push = (value) => {
    if (value && !list.includes(value)) list.push(value);
  };
  if (process.env.FFPROBE_PATH) push(process.env.FFPROBE_PATH);
  push(`ffprobe${exe}`);
  const roots = [];
  if (config?.comfyDir) roots.push(path.join(config.comfyDir, "ffmpeg"), config.comfyDir);
  roots.push(path.resolve(config?.rootDir || process.cwd(), "..", "..", "MiniMaxH3", "ffmpeg"));
  roots.push("E:/MiniMaxH3/ffmpeg", "D:/MiniMaxH3/ffmpeg", "C:/ffmpeg");
  for (const root of roots) {
    try {
      if (!fs.existsSync(root)) continue;
      const direct = [path.join(root, "bin", `ffprobe${exe}`), path.join(root, `ffprobe${exe}`)];
      for (const item of direct) if (fs.existsSync(item)) push(item);
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const nested = path.join(root, entry.name, "bin", `ffprobe${exe}`);
        if (fs.existsSync(nested)) push(nested);
      }
    } catch {
      // Ignore unreadable fallback directories.
    }
  }
  return list;
}

let binaryCache = null;

async function resolveBinary(candidates, versionFlag) {
  for (const bin of candidates) {
    try {
      await execFileAsync(bin, [versionFlag], { timeout: 8000, maxBuffer: 1024 * 1024 });
      return bin;
    } catch {
      // Try the next candidate.
    }
  }
  throw invalid("找不到可用的 ffmpeg/ffprobe，无法导出成片。请确认本机 FFmpeg 已安装。", "ffmpeg_missing", 500);
}

async function resolveBinaries(config) {
  if (binaryCache) return binaryCache;
  const [ffmpeg, ffprobe] = await Promise.all([
    resolveBinary(ffmpegCandidates(config), "-version"),
    resolveBinary(ffprobeCandidates(config), "-version"),
  ]);
  binaryCache = { ffmpeg, ffprobe };
  return binaryCache;
}

async function probeFile(file, ffprobe) {
  try {
    const { stdout } = await execFileAsync(
      ffprobe,
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
      { timeout: 20000, maxBuffer: 4 * 1024 * 1024 },
    );
    const data = JSON.parse(stdout || "{}");
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const video = streams.find((item) => item.codec_type === "video");
    const audio = streams.find((item) => item.codec_type === "audio");
    const duration = Number(data.format?.duration ?? video?.duration ?? audio?.duration ?? 0);
    return {
      hasVideo: Boolean(video),
      hasAudio: Boolean(audio),
      duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
      width: Number(video?.width || 0),
      height: Number(video?.height || 0),
    };
  } catch {
    return { hasVideo: false, hasAudio: false, duration: 0, width: 0, height: 0 };
  }
}

function sanitizePlan(rawPlan, buffers) {
  let plan;
  try {
    plan = typeof rawPlan === "string" ? JSON.parse(rawPlan) : rawPlan;
  } catch {
    throw invalid("剪辑计划不是合法 JSON");
  }
  if (!plan || typeof plan !== "object") throw invalid("缺少剪辑计划");

  const width = Math.round(clampNumber(plan.width, 64, 3840, 1920) / 2) * 2;
  const height = Math.round(clampNumber(plan.height, 64, 3840, 1080) / 2) * 2;
  const fps = Math.round(clampNumber(plan.fps, 12, 60, FPS_DEFAULT));
  const fit = plan.fit === "cover" ? "cover" : "contain";
  const background = sanitizeColor(plan.background);

  const rawAssets = Array.isArray(plan.assets) ? plan.assets : [];
  if (!rawAssets.length) throw invalid("剪辑计划缺少素材");
  if (rawAssets.length > MAX_ASSETS) throw invalid(`素材数量超过上限（${MAX_ASSETS}）`);
  const assets = new Map();
  for (const raw of rawAssets) {
    const id = String(raw?.id || "").trim();
    const kind = ["video", "image", "audio"].includes(raw?.kind) ? raw.kind : "";
    if (!id || !kind) throw invalid("素材定义缺少 id 或类型");
    if (assets.has(id)) continue;
    const buffer = buffers?.[id] || buffers?.get?.(id);
    if (!buffer || !buffer.length) throw invalid(`素材 ${id} 没有上传文件`);
    assets.set(id, { id, kind, mime: String(raw.mime || ""), filename: String(raw.filename || "") });
  }

  const rawClips = Array.isArray(plan.clips) ? plan.clips : [];
  if (!rawClips.length) throw invalid("时间线至少需要一个视频或图片片段");
  if (rawClips.length > MAX_CLIPS) throw invalid(`视频片段数量超过上限（${MAX_CLIPS}）`);
  const clips = rawClips.map((raw, index) => {
    const asset = assets.get(String(raw?.mediaId || ""));
    if (!asset) throw invalid(`第 ${index + 1} 个片段引用了不存在的素材`);
    if (asset.kind !== "video" && asset.kind !== "image") throw invalid(`第 ${index + 1} 个片段不是视频或图片`);
    const trimIn = Math.max(0, roundTime(raw?.trimIn ?? 0));
    const duration = roundTime(raw?.duration ?? 0);
    if (!(duration >= MIN_CLIP_SECONDS)) throw invalid(`第 ${index + 1} 个片段时长过短`);
    const volume = clampNumber(raw?.volume, 0, 2, 1);
    return { mediaId: asset.id, assetKind: asset.kind, trimIn, duration, volume, muted: Boolean(raw?.muted) };
  });

  const rawAudios = Array.isArray(plan.audioClips) ? plan.audioClips : [];
  if (rawAudios.length > MAX_AUDIO_CLIPS) throw invalid(`音频片段数量超过上限（${MAX_AUDIO_CLIPS}）`);
  const audioClips = rawAudios.map((raw, index) => {
    const asset = assets.get(String(raw?.mediaId || ""));
    if (!asset || asset.kind !== "audio") throw invalid(`第 ${index + 1} 个音频片段引用了不存在的音频素材`);
    const start = Math.max(0, roundTime(raw?.start ?? 0));
    const trimIn = Math.max(0, roundTime(raw?.trimIn ?? 0));
    const duration = roundTime(raw?.duration ?? 0);
    if (!(duration >= MIN_CLIP_SECONDS)) throw invalid(`第 ${index + 1} 个音频片段时长过短`);
    const volume = clampNumber(raw?.volume, 0, 2, 1);
    return { mediaId: asset.id, assetKind: "audio", trimIn, duration, volume, muted: Boolean(raw?.muted), start };
  });

  const totalDuration = roundTime(clips.reduce((sum, clip) => sum + clip.duration, 0));
  if (!(totalDuration >= MIN_CLIP_SECONDS)) throw invalid("成片总时长过短");
  if (totalDuration > MAX_TOTAL_SECONDS) throw invalid(`成片总时长超过上限（${MAX_TOTAL_SECONDS} 秒）`);

  return { width, height, fps, fit, background, assets, clips, audioClips, totalDuration };
}

async function renderEdit({ plan: rawPlan, buffers, config, logger } = {}) {
  const plan = sanitizePlan(rawPlan, buffers);
  const binaries = await resolveBinaries(config);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "canvas-edit-"));
  const startedAt = Date.now();
  try {
    const filePaths = new Map();
    const probeInfos = new Map();
    for (const asset of plan.assets.values()) {
      const ext = extensionFor(asset);
      const file = path.join(tempDir, `${asset.id.replace(/[^A-Za-z0-9_-]/g, "_")}.${ext}`);
      fs.writeFileSync(file, buffers?.[asset.id] || buffers?.get?.(asset.id));
      filePaths.set(asset.id, file);
    }
    for (const asset of plan.assets.values()) {
      probeInfos.set(asset.id, await probeFile(filePaths.get(asset.id), binaries.ffprobe));
    }

    const inputs = [];
    const filters = [];
    let inputIndex = 0;
    let sawAudioTrack = false;

    const clipDurations = [];
    const clipResolved = [];
    for (const clip of plan.clips) {
      const asset = plan.assets.get(clip.mediaId);
      const info = probeInfos.get(clip.mediaId);
      let duration = clip.duration;
      if (asset.kind === "video") {
        const sourceDuration = info.duration > 0 ? info.duration : clip.trimIn + clip.duration;
        const available = Math.max(0, sourceDuration - clip.trimIn);
        if (available < MIN_CLIP_SECONDS) throw invalid(`片段「${asset.filename || asset.id}」的入点超出素材时长`);
        duration = roundTime(Math.min(duration, available));
      }
      clipDurations.push(duration);
      clipResolved.push({ ...clip, duration, info });
    }
    const totalDuration = roundTime(clipDurations.reduce((sum, value) => sum + value, 0));
    if (!(totalDuration >= MIN_CLIP_SECONDS)) throw invalid("成片总时长过短");

    // Keep audio clips inside the final video duration.
    const activeAudioClips = [];
    for (const audio of plan.audioClips) {
      if (audio.muted || audio.volume <= 0.0001) continue;
      if (audio.start >= totalDuration - 0.02) continue;
      const available = Math.min(audio.duration, totalDuration - audio.start);
      const info = probeInfos.get(audio.mediaId);
      if (info.duration > 0 && audio.trimIn >= info.duration - 0.02) continue;
      const maxDur = info.duration > 0 ? Math.max(0, info.duration - audio.trimIn) : available;
      const duration = roundTime(Math.min(available, maxDur));
      if (duration < 0.05) continue;
      activeAudioClips.push({ ...audio, duration });
    }

    const scaleFilter =
      plan.fit === "cover"
        ? `scale=${plan.width}:${plan.height}:force_original_aspect_ratio=increase:flags=bicubic,crop=${plan.width}:${plan.height}`
        : `scale=${plan.width}:${plan.height}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${plan.width}:${plan.height}:(ow-iw)/2:(oh-ih)/2:color=${plan.background}`;

    for (let i = 0; i < clipResolved.length; i += 1) {
      const clip = clipResolved[i];
      const asset = plan.assets.get(clip.mediaId);
      const file = filePaths.get(clip.mediaId);
      const duration = clip.duration;
      if (asset.kind === "image") {
        inputs.push("-loop", "1", "-framerate", String(plan.fps), "-t", String(duration), "-i", file);
        filters.push(
          `[${inputIndex}:v]${scaleFilter},fps=${plan.fps},format=yuv420p,setsar=1,trim=duration=${duration},setpts=PTS-STARTPTS[v${i}]`,
        );
      } else {
        inputs.push("-i", file);
        filters.push(
          `[${inputIndex}:v]trim=start=${clip.trimIn}:duration=${duration},setpts=PTS-STARTPTS,${scaleFilter},fps=${plan.fps},format=yuv420p,setsar=1[v${i}]`,
        );
      }

      const useSourceAudio = asset.kind === "video" && clip.info.hasAudio && !clip.muted && clip.volume > 0.0001;
      if (useSourceAudio) {
        sawAudioTrack = true;
        filters.push(
          `[${inputIndex}:a]atrim=start=${clip.trimIn}:duration=${duration},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${clip.volume},apad=whole_dur=${duration},atrim=duration=${duration}[a${i}]`,
        );
      } else {
        filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${duration},asetpts=PTS-STARTPTS[a${i}]`);
      }
      inputIndex += 1;
    }

    if (activeAudioClips.length) sawAudioTrack = true;

    if (clipResolved.length === 1) {
      filters.push(`[v0]trim=duration=${totalDuration},setpts=PTS-STARTPTS[vout]`);
      filters.push(`[a0]anull[abase]`);
    } else {
      const labels = clipResolved.map((_, index) => `[v${index}]`).join("");
      filters.push(`${labels}concat=n=${clipResolved.length}:v=1:a=0,trim=duration=${totalDuration},setpts=PTS-STARTPTS[vout]`);
      const audioLabels = clipResolved.map((_, index) => `[a${index}]`).join("");
      filters.push(`${audioLabels}concat=n=${clipResolved.length}:v=0:a=1[abase]`);
    }

    const audioLabels = [];
    for (let j = 0; j < activeAudioClips.length; j += 1) {
      const audio = activeAudioClips[j];
      const file = filePaths.get(audio.mediaId);
      inputs.push("-i", file);
      const delayMs = Math.round(audio.start * 1000);
      filters.push(
        `[${inputIndex}:a]atrim=start=${audio.trimIn}:duration=${audio.duration},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${audio.volume},adelay=${delayMs}:all=1,apad=whole_dur=${totalDuration},atrim=duration=${totalDuration}[au${j}]`,
      );
      audioLabels.push(`[au${j}]`);
      inputIndex += 1;
    }

    if (audioLabels.length) {
      filters.push(
        `[abase]${audioLabels.join("")}amix=inputs=${audioLabels.length + 1}:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95:level=false,aresample=48000,atrim=duration=${totalDuration}[aout]`,
      );
    } else {
      filters.push(`[abase]apad=whole_dur=${totalDuration},atrim=duration=${totalDuration}[aout]`);
    }

    const outputFile = path.join(tempDir, "edit-output.mp4");
    const args = [
      "-hide_banner",
      "-y",
      "-loglevel",
      "error",
      ...inputs,
      "-filter_complex",
      filters.join(";"),
      "-map",
      "[vout]",
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "20",
      "-pix_fmt",
      "yuv420p",
      "-r",
      String(plan.fps),
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-t",
      String(totalDuration),
      "-movflags",
      "+faststart",
      outputFile,
    ];
    try {
      await execFileAsync(binaries.ffmpeg, args, { timeout: 15 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 });
    } catch (error) {
      const stderr = String(error?.stderr || error?.message || "ffmpeg failed").trim();
      logger?.error?.(`[edit-render] ffmpeg failed: ${stderr.slice(0, 2000)}`);
      throw invalid(`成片渲染失败：${stderr.split(/\r?\n/).slice(-3).join(" ").slice(0, 500)}`, "edit_render_failed", 500);
    }
    if (!fs.existsSync(outputFile)) throw invalid("成片渲染失败：未生成输出文件", "edit_render_failed", 500);
    const buffer = fs.readFileSync(outputFile);
    logger?.info?.(`[edit-render] ok clips=${clipResolved.length} audios=${activeAudioClips.length} ${plan.width}x${plan.height} ${totalDuration}s in ${Date.now() - startedAt}ms`);
    return {
      buffer,
      mimeType: "video/mp4",
      durationMs: Math.round(totalDuration * 1000),
      width: plan.width,
      height: plan.height,
      clips: clipResolved.length,
      audioClips: activeAudioClips.length,
      hasAudio: sawAudioTrack,
      bytes: buffer.length,
    };
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
}

export { renderEdit };
