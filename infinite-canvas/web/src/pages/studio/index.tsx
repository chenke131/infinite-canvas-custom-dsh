import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { nanoid } from "nanoid";

import { StudioAutopilot } from "@/components/studio/studio-autopilot";
import { StudioEntityCard } from "@/components/studio/studio-entity-card";
import { StudioEntityEditor } from "@/components/studio/studio-entity-editor";
import { StudioSkillEditor } from "@/components/studio/studio-skill-editor";
import { StudioStoryboard } from "@/components/studio/studio-storyboard";
import { StudioWriter } from "@/components/studio/studio-writer";
import { canvasThemes } from "@/lib/canvas-theme";
import { mergeAutopilot, type AutopilotResult } from "@/lib/studio/autopilot";
import { extractByModel, mergeExtracted, sanitizeLookStyle, shotsDigest, splitScenes } from "@/lib/studio/studio-extract";
import { readScriptFile, SCRIPT_FILE_ACCEPT, scriptFormatLabel } from "@/lib/studio/script-import";
import { allSkills, resolveSkill } from "@/lib/studio/skills";
import { generateEntityImage } from "@/lib/studio/studio-generate";
import { fetchModelParams, type StudioModelParam } from "@/lib/studio/studio-model-params";
import { sendShotToCanvas } from "@/lib/studio/studio-to-canvas";
import { SEGMENT_SECONDS } from "@/lib/studio/storyboard";
import { boardCutKind } from "@/lib/studio/studio-board";
import { matchSubjects, resolveSceneEntity } from "@/lib/studio/studio-roster";
import { imageSizePresets } from "@/lib/media-size";
import { resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import { uploadImage } from "@/services/image-storage";
import { flushCanvasPersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useEffectiveConfig, modelOptionLabel, selectableModelsByCapability } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { normalizeStudio, STUDIO_ENTITY_KIND_LABEL, STUDIO_ENTITY_KINDS, type StudioData, type StudioEntity, type StudioEntityKind, type StudioShot, type StudioSkill } from "@/types/studio";

/**
 * 顶部入口按新包十九环节的流程排列：
 * 剧本·改编（保留的独立编剧能力）→ 改稿 → 故事链·拆段 → 排镜·出词 → 资产反推 → 闸门 → 生成·收束。
 * 关键差异：资产反推排在出词之后（新包铁律 A14→A15，先有号才有图）。
 */
type StudioTab = "script" | "write" | "plan" | "shots" | "entities" | "gate" | "output";

/**
 * 读项目时洗一遍 LOOK：老数据里可能存着「唯一强调色为围裙油亮棕黄」，围裙是人穿的，
 * 写进全片 LOOK 等于给每个镜头都挂一条。只在加载时洗，不拦用户手动输入。
 */
function loadStudio(value?: Partial<StudioData> | null): StudioData {
    const next = normalizeStudio(value);
    const clean = sanitizeLookStyle(next.style);
    return clean && clean !== next.style ? { ...next, style: clean } : next;
}

const TAB_LABEL: Record<StudioTab, string> = {
    script: "剧本·改编",
    write: "改稿·扩写",
    plan: "故事链·拆段",
    shots: "排镜·出词",
    entities: "资产反推",
    gate: "闸门核对",
    output: "生成·收束",
};

/** 每个入口对应的新包环节，显示在标签下方，让流程顺序一眼可见 */
const TAB_STAGE: Record<StudioTab, string> = {
    script: "编剧 · 独立",
    write: "A1–A2",
    plan: "A0–A2",
    shots: "A3–A14",
    entities: "A13 / A15",
    gate: "A16",
    output: "A17–A18",
};

export default function StudioPage() {
    const { id = "" } = useParams();
    const navigate = useNavigate();
    const project = useCanvasStore((state) => state.projects.find((item) => item.id === id) || null);
    const updateProject = useCanvasStore((state) => state.updateProject);
    const config = useEffectiveConfig();
    const themeName = useThemeStore((state) => state.theme);
    const theme = canvasThemes[themeName] || canvasThemes.dark;

    const [studio, setStudio] = useState<StudioData>(() => loadStudio(project?.studio));
    const [tab, setTab] = useState<StudioTab>("script");
    const [filter, setFilter] = useState<"all" | StudioEntityKind>("all");
    const [editing, setEditing] = useState<StudioEntity | null>(null);
    const [editingSkill, setEditingSkill] = useState<StudioSkill | null>(null);
    const [extracting, setExtracting] = useState(false);
    const [extractNote, setExtractNote] = useState("");
    const [extractStream, setExtractStream] = useState("");
    const [showAutopilot, setShowAutopilot] = useState(false);
    const [paramOpen, setParamOpen] = useState(false);
    const [paramList, setParamList] = useState<StudioModelParam[]>([]);
    const [paramLoading, setParamLoading] = useState(false);
    const [paramError, setParamError] = useState("");
    const [paramQuery, setParamQuery] = useState("");
    const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);

    const studioRef = useRef(studio);
    const syncedRef = useRef("");
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const voiceInputRef = useRef<HTMLInputElement | null>(null);
    const coverInputRef = useRef<HTMLInputElement | null>(null);
    const coverTargetRef = useRef<StudioEntity | null>(null);
    const voiceTargetRef = useRef<StudioEntity | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const saveTimerRef = useRef<number | null>(null);

    useEffect(() => {
        studioRef.current = studio;
    }, [studio]);

    useEffect(() => {
        if (!project) return;
        if (syncedRef.current === project.id) return;
        syncedRef.current = project.id;
        const next = loadStudio(project.studio);
        studioRef.current = next;
        setStudio(next);
    }, [project]);

    // 解析方案：内置 + 自定义，当前选中的决定「怎么切场、按什么规范提取」
    const skills = useMemo(() => allSkills(studio), [studio.customSkills]);
    const skill = useMemo(() => resolveSkill(studio), [studio.skillId, studio.customSkills]);

    const persist = useCallback(
        (next: StudioData) => {
            const stamped = { ...next, updatedAt: new Date().toISOString() };
            studioRef.current = stamped;
            setStudio(stamped);
            if (id) updateProject(id, { studio: stamped });
        },
        [id, updateProject],
    );

    // 返回画布前先把待存的剧本编辑落库，再跳转，避免回到画布再进来只剩旧稿
    const goBackToCanvas = useCallback(() => {
        if (saveTimerRef.current) {
            window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
        }
        persist(studioRef.current);
        void flushCanvasPersistence();
        navigate(`/canvas/${project?.id ?? ""}`);
    }, [persist, navigate, project?.id]);

    const handleScriptChange = useCallback(
        (value: string) => {
            // 场次表跟着正文同步重切，否则改稿按旧场次表合并会残留旧场
            const next = { ...studioRef.current, script: value, scenes: splitScenes(value, skill) };
            studioRef.current = next;
            setStudio(next);
            if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = window.setTimeout(() => {
                persist(studioRef.current);
            }, 700);
        },
        [persist, skill],
    );

    useEffect(() => {
        // 防抖里的正文要落库的三个时机：组件卸载（返回画布/切路由）、页面隐藏、关标签页。
        // 少任何一个，最后 700ms 敲的字就只活在内存里，刷新/关闭即丢。
        const commitPending = () => {
            if (saveTimerRef.current) {
                window.clearTimeout(saveTimerRef.current);
                saveTimerRef.current = null;
                persist(studioRef.current);
            }
            void flushCanvasPersistence();
        };
        window.addEventListener("pagehide", commitPending);
        window.addEventListener("beforeunload", commitPending);
        return () => {
            window.removeEventListener("pagehide", commitPending);
            window.removeEventListener("beforeunload", commitPending);
            // 卸载前把还在 700ms 防抖里的编辑立即写回 store，再刷到 IndexedDB，避免返回画布后新稿丢失
            commitPending();
        };
    }, [persist]);

    // 出图工作流：直接用配置里的图片模型清单（本地网关的工作流都在这份清单里）
    const imageModels = useMemo(() => selectableModelsByCapability(config, "image"), [config]);
    const activeImageModel = studio.imageModel || config.model || config.imageModel || "";

    const handleSaveSkill = useCallback(
        (next: StudioSkill) => {
            const prev = studioRef.current;
            const custom = prev.customSkills || [];
            const exists = custom.some((item) => item.id === next.id);
            const nextCustom = exists ? custom.map((item) => (item.id === next.id ? next : item)) : [...custom, next];
            persist({ ...prev, skillId: next.id, customSkills: nextCustom });
            setExtractNote(`已保存解析方案「${next.name}」并设为当前方案`);
        },
        [persist],
    );

    const handleDeleteSkill = useCallback(
        (target: StudioSkill) => {
            if (target.builtin) return;
            if (!window.confirm(`删除解析方案「${target.name}」？\n剧本、设定卡与分镜都不受影响，只是以后不能用这套切场规则。`)) return;
            const prev = studioRef.current;
            const nextCustom = (prev.customSkills || []).filter((item) => item.id !== target.id);
            persist({ ...prev, customSkills: nextCustom, skillId: prev.skillId === target.id ? undefined : prev.skillId });
            setEditingSkill((current) => (current && current.id === target.id ? null : current));
            setExtractNote(`已删除解析方案「${target.name}」，已切回内置方案`);
        },
        [persist],
    );


    const handleImportFile = useCallback(
        async (file: File) => {
            try {
                const result = await readScriptFile(file);
                if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
                const next = { ...studioRef.current, script: result.text, scenes: splitScenes(result.text, skill) };
                persist(next);
                setTab("script");
                const extra = [result.warning, `${next.scenes.length} 个场次`].filter(Boolean).join(" · ");
                setExtractNote(`已导入 ${file.name}（${scriptFormatLabel(result.format)}，${result.text.length} 字${extra ? `，${extra}` : ""}）· 切场方案：${skill.name}`);
            } catch (error) {
                setExtractNote(`导入失败：${error instanceof Error ? error.message : String(error)}`);
            }
        },
        [persist, skill],
    );

    const patchEntity = useCallback(
        (entityId: string, patch: Partial<StudioEntity>) => {
            const prev = studioRef.current;
            const entities = prev.entities.map((item) => (item.id === entityId ? { ...item, ...patch, updatedAt: new Date().toISOString() } : item));
            persist({ ...prev, entities });
            setEditing((current) => (current && current.id === entityId ? { ...current, ...patch } : current));
        },
        [persist],
    );

    const counts = useMemo(() => {
        const result: Record<StudioEntityKind, number> = { character: 0, scene: 0, prop: 0 };
        for (const entity of studio.entities) result[entity.kind] += 1;
        return result;
    }, [studio.entities]);

    const visibleEntities = useMemo(() => (filter === "all" ? studio.entities : studio.entities.filter((item) => item.kind === filter)), [filter, studio.entities]);

    const handleGenerate = useCallback(
        async (entity: StudioEntity, promptOverride?: string) => {
            patchEntity(entity.id, { status: "generating", error: undefined });
            try {
                const picked = studioRef.current.imageModel || "";
                const overrides = studioRef.current.imageParams || {};
                const imageConfig = {
                    ...config,
                    ...(picked ? { model: picked } : {}),
                    ...(studioRef.current.imageSize ? { size: studioRef.current.imageSize } : {}),
                    ...(Object.keys(overrides).length ? { params: { ...(config.params || {}), ...overrides } } : {}),
                };
                const result = await generateEntityImage(imageConfig, entity, studioRef.current.style, {
                    promptOverride,
                    look: studioRef.current.directorLook,
                });
                patchEntity(entity.id, { status: "done", coverImage: result.storageKey, error: undefined });
            } catch (error) {
                patchEntity(entity.id, { status: "failed", error: error instanceof Error ? error.message : "生成失败" });
            }
        },
        [config, patchEntity],
    );

    // 本地现成图片上传：直接当资产图，不重新生成
    const handleUploadCover = useCallback((entity: StudioEntity) => {
        coverTargetRef.current = entity;
        coverInputRef.current?.click();
    }, []);

    // 打开「参数」面板时按当前工作流拉一遍可调项；工作流换了要重新拉
    const activeImageModelValue = studio.imageModel || config.model || config.imageModel || "";
    const loadParams = useCallback(
        async (modelValue: string) => {
            if (!modelValue) {
                setParamList([]);
                setParamError("还没有选工作流");
                return;
            }
            setParamLoading(true);
            setParamError("");
            try {
                setParamList(await fetchModelParams(config, modelValue));
            } catch (error) {
                setParamList([]);
                setParamError(error instanceof Error ? error.message : "取参数失败");
            } finally {
                setParamLoading(false);
            }
        },
        [config],
    );

    // 出图尺寸：比例 + 档位两箱，合成像素串（如 2048x1152）传给生成
    const SIZE_SCALES = ["1k", "2k", "4k"] as const;
    const SIZE_RATIOS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"] as const;
    const currentSize = useMemo(() => {
        const raw = String(studio.imageSize || "").trim();
        if (!raw) return { scale: "", ratio: "" };
        for (const scale of SIZE_SCALES) {
            const table = imageSizePresets[scale];
            if (!table) continue;
            for (const ratio of SIZE_RATIOS) {
                if (table[ratio] === raw) return { scale: scale as string, ratio: ratio as string };
            }
        }
        return { scale: "", ratio: "" };
    }, [studio.imageSize]);
    const applySize = useCallback(
        (scale: string, ratio: string) => {
            const preset = scale && ratio ? imageSizePresets[scale]?.[ratio] : "";
            persist({ ...studioRef.current, imageSize: preset || undefined });
        },
        [persist],
    );

    const setImageParam = useCallback(
        (key: string, value: string) => {
            const prev = studioRef.current;
            const next = { ...(prev.imageParams || {}) };
            if (value === "") delete next[key];
            else next[key] = value;
            persist({ ...prev, imageParams: Object.keys(next).length ? next : undefined });
        },
        [persist],
    );

    // 音色：四卡型的 VOX 先挂在人物卡上（字段 音色），出片时按人取，不再单独建卡
    const handleSetVoice = useCallback(
        (entity: StudioEntity, value: string) => {
            const fields = [...entity.fields];
            const index = fields.findIndex((field) => String(field.label || "").trim() === "音色");
            if (index >= 0) {
                if (value) fields[index] = { ...fields[index], value };
                else fields.splice(index, 1);
            } else if (value) {
                fields.push({ label: "音色", value } as (typeof fields)[number]);
            }
            patchEntity(entity.id, { fields });
        },
        [patchEntity],
    );

    // 配音：本地上传音频绑到人物卡，卡片上点一下试听
    const handleUploadVoice = useCallback((entity: StudioEntity) => {
        voiceTargetRef.current = entity;
        voiceInputRef.current?.click();
    }, []);

    const handlePlayVoice = useCallback(async (entity: StudioEntity) => {
        if (!entity.voiceKey) return;
        const url = await resolveMediaUrl(entity.voiceKey);
        if (!url) {
            window.alert("音频文件没找到（可能被清理过），重新上传一次。");
            return;
        }
        if (audioRef.current) audioRef.current.pause();
        const audio = new Audio(url);
        audioRef.current = audio;
        void audio.play().catch(() => window.alert("这个音频浏览器播不了，换 mp3/wav 试试。"));
    }, []);

    // 送画布：本段正文 + 本段参考图 → 右侧铺一组节点，视频节点可直接改参数跑
    const handleSendToCanvas = useCallback(
        async (shot: StudioShot) => {
            const current = useCanvasStore.getState().projects.find((item) => item.id === id);
            if (!current) throw new Error("项目没找到，回画布列表重进一次。");
            const list = studioRef.current.shots;
            const at = list.findIndex((item) => item.id === shot.id);
            const prev = at > 0 ? list[at - 1] : null;
            const cut = boardCutKind(shot.board);
            const result = await sendShotToCanvas({
                nodes: current.nodes,
                connections: current.connections,
                shot,
                entities: studioRef.current.entities,
                text: shot.text,
                videoModel: config.videoModel,
                // 段长就是 10.125 秒：送出去的节点必须同长，否则末帧对不上、latent 接上去也是跳的
                seconds: String(SEGMENT_SECONDS),
                // 段界以分镜表那行为准（续接／换场硬切／同场硬切）；表里没写才按场次判
                prevShot: prev
                    ? { no: prev.no, sceneIndex: prev.sceneIndex, continues: cut ? cut === "continue" : undefined }
                    : null,
            });
            updateProject(id, { nodes: result.nodes, connections: result.connections });
            const dropped = result.dropped.length ? `；删掉 ${result.dropped.length} 处没素材的引用（${result.dropped.join("、")}）` : "";
            const voiceNote = result.audios ? ` + ${result.audios} 段配音` : "";
            const pad = (n: number) => String(n).padStart(5, "0");
            const linkNote = result.prevClipIndex ? `，衔接号已填 ${result.prevClipIndex}（读上一镜 clip_${pad(result.prevClipIndex)}）` : "，首镜/换场，衔接号留空不接上一镜";
            const clipNote = result.clipIndex ? `，本镜 latent 存 clip_${pad(result.clipIndex)}` : "";
            return `已送到画布右侧：${result.pictures} 张参考图${voiceNote} + 1 个视频节点${dropped}${linkNote}${clipNote}。点右上「返回画布」就能看到。`;
        },
        [config.videoModel, id, updateProject],
    );

    const handleExtract = useCallback(async () => {
        const script = studioRef.current.script;
        if (!script.trim() || extracting) return;
        setExtracting(true);
        setExtractNote("");
        setExtractStream("");
        try {
            const result = await extractByModel(config, script, { skill, onDelta: (text) => setExtractStream(text.slice(-400)) });
            const prev = studioRef.current;
            // 同名同类覆盖内容（旧卡重提后才会带上新字段），不新建重复卡
            const merged = mergeExtracted(prev.entities, result.entities);
            persist({
                ...prev,
                style: result.style,
                scenes: splitScenes(script, skill),
                entities: merged.entities,
            });
            setExtractNote(
                result.engine === "model"
                    ? (() => {
                          const total = merged.entities.length;
                          const over =
                              total > skill.maxEntities
                                  ? ` · 已超建卡上限 ${skill.maxEntities}（现 ${total} 张）：司机／侍者／管家／前台这类一次性的先删，戴在身上的礼帽领带扳指也属于人物卡「配饰」，不单建道具卡`
                                  : "";
                          const change = merged.updated ? `（新建 ${merged.added}、更新 ${merged.updated}）` : "";
                          // 资产卡闸门（A15）报出来的缺栏／混人物／形容词，当场给，不等出图才被拦
                          const warn = result.warnings?.length
                              ? `\n闸门：${result.warnings.slice(0, 4).join("；")}${result.warnings.length > 4 ? ` 等 ${result.warnings.length} 项` : ""}`
                              : "";
                          return `已用文本模型提取 ${merged.added + merged.updated} 个实体${change} · 方案：${skill.name}${over}${warn}`;
                      })()
                    : (() => {
                          const added = { character: 0, scene: 0, prop: 0 };
                          for (const item of merged.entities.slice(prev.entities.length)) added[item.kind] += 1;
                          const total = merged.added + merged.updated;
                          const reason = result.modelError ? `文本模型没走通：${result.modelError}` : "文本模型不可用";
                          const body = total ? `规则提取：人物 ${added.character}、场景 ${added.scene}、道具 ${added.prop}（靠关键词和人物动作反推，漏掉的角色请手动「+ 人物」补）` : "规则提取没认出实体，请手动「+ 人物」新建，或修好文本模型后重新提取";
                          return `${reason}；已降级 ${body}`;
                      })(),
            );
            setTab("entities");
        } catch (error) {
            setExtractNote(error instanceof Error ? error.message : "提取失败");
        } finally {
            setExtracting(false);
            setExtractStream("");
        }
    }, [config, extracting, persist, skill]);

    /** 按已出的分镜表／提示词反推设定卡：不回剧本页，直接认人、认场景、认道具，并把段上的卡片号绑回去 */
    const handleExtractFromShots = useCallback(async () => {
        const source = shotsDigest(studioRef.current.shots);
        if (!source.trim() || extracting) return;
        setExtracting(true);
        setExtractNote("");
        setExtractStream("");
        try {
            const result = await extractByModel(config, source, {
                skill,
                sourceLabel: "分镜表与提示词",
                onDelta: (text) => setExtractStream(text.slice(-400)),
            });
            const prev = studioRef.current;
            const merged = mergeExtracted(prev.entities, result.entities);
            // 段上原来没有卡号（先出词后建卡会这样）：照提示词的 <Subject N> 行序把卡片绑回去，
            // 不绑的话送画布时每一段都会被当成"没参考图"
            const shots = prev.shots.map((shot) => {
                if (!(shot.text || "").trim()) return shot;
                const aliveIds = merged.entities.map((entity) => entity.id);
                const existing = (shot.entityIds || []).filter((id) => aliveIds.includes(id));
                const hasScene = existing.some((id) => merged.entities.find((entity) => entity.id === id)?.kind === "scene");
                // 已经绑全（有场景卡且 id 都有效）的不动
                if (existing.length === (shot.entityIds || []).length && hasScene) return shot;
                let ids = existing.length ? [...existing] : matchSubjects(shot.text, merged.entities).filter(Boolean);
                // 场景卡永远第 1 位（<Picture 1> = LOCATION）；反推后场景卡重建过，旧段上的 id 会失效，这里用名字兜底找回
                const scene = resolveSceneEntity(shot, merged.entities);
                if (scene) ids = [scene.id, ...ids.filter((id) => id !== scene.id)];
                if (!ids.length) return shot;
                const names = ids
                    .map((id) => merged.entities.find((entity) => entity.id === id)?.name || "")
                    .filter(Boolean);
                return { ...shot, entityIds: ids, entityNames: names };
            });
            persist({ ...prev, entities: merged.entities, shots });
            const total = merged.entities.length;
            const over =
                total > skill.maxEntities
                    ? ` · 已超建卡上限 ${skill.maxEntities}（现 ${total} 张）：一次性的过场角色先删，戴在身上的配饰不单建道具卡`
                    : "";
            const change = merged.updated ? `（新建 ${merged.added}、更新 ${merged.updated}）` : "";
            const warn = result.warnings?.length
                ? `\n闸门：${result.warnings.slice(0, 4).join("；")}${result.warnings.length > 4 ? ` 等 ${result.warnings.length} 项` : ""}`
                : "";
            const bound = shots.filter((shot, i) => (shot.entityIds || []).length && !(prev.shots[i]?.entityIds || []).length).length;
            setExtractNote(
                result.engine === "model"
                    ? `已按分镜表与提示词反推 ${merged.added + merged.updated} 张设定卡${change} · 方案：${skill.name}${bound ? ` · 已给 ${bound} 段绑回参考卡` : ""}${over}${warn}`
                    : `规则提取（模型没走通${result.modelError ? `：${result.modelError}` : ""}）· 新建 ${merged.added}、更新 ${merged.updated}；漏掉的角色请手动「+ 人物」补`,
            );
            setTab("entities");
        } catch (error) {
            setExtractNote(error instanceof Error ? error.message : "反推失败");
        } finally {
            setExtracting(false);
            setExtractStream("");
        }
    }, [config, extracting, persist, skill]);

    const handleAutopilotDone = useCallback(
        (result: AutopilotResult) => {
            const prev = studioRef.current;
            const merged = mergeAutopilot(
                { script: prev.script, entities: prev.entities, shots: prev.shots },
                result,
                { keepEntities: result.keepEntities },
            );
            persist({ ...prev, ...merged });
            setShowAutopilot(false);
            const written = result.shots.filter((item) => item.text).length;
            setTab(written ? "shots" : "script");
            setExtractNote(
                `原创试跑完成：剧本 ${result.script.length} 字 · ${result.scenes.length} 场 · 设定卡 ${merged.entities.length} 张 · ${result.shots.length} 段，已出词 ${written} 段`,
            );
        },
        [persist],
    );

    const handleCreate = useCallback(
        (kind: StudioEntityKind) => {
            const now = new Date().toISOString();
            const entity: StudioEntity = {
                id: nanoid(),
                kind,
                name: `新${STUDIO_ENTITY_KIND_LABEL[kind]}`,
                sourceText: "",
                prompt: "",
                fields: [],
                images: [],
                status: "idle",
                createdAt: now,
                updatedAt: now,
            };
            const prev = studioRef.current;
            persist({ ...prev, entities: [entity, ...prev.entities] });
            setEditing(entity);
        },
        [persist],
    );

    const handleDelete = useCallback(
        (entity: StudioEntity) => {
            const prev = studioRef.current;
            // 已经出过词的段，正文里的 <Subject N> 还指着这张卡；删卡不提示，重出词会直接缺人缺景
            const used = prev.shots.filter((shot) => (shot.entityIds || []).includes(entity.id) || (shot.entityNames || []).includes(entity.name));
            const usedNote = used.length
                ? `\n\n有 ${used.length} 段正文引用了它（${used.slice(0, 6).map((shot) => shot.no).join("、")}${used.length > 6 ? " 等" : ""}），删除后这些段要重新出词。`
                : "";
            if (!window.confirm(`删除「${entity.name}」（${STUDIO_ENTITY_KIND_LABEL[entity.kind]}）？${usedNote}\n\n卡片内容、已生成的图与配音会从项目里移除，不可恢复。`)) return;
            const shots = prev.shots.map((shot) => ({
                ...shot,
                entityIds: (shot.entityIds || []).filter((id) => id !== entity.id),
                entityNames: (shot.entityNames || []).filter((name) => name !== entity.name),
            }));
            persist({ ...prev, entities: prev.entities.filter((item) => item.id !== entity.id), shots });
            setEditing((current) => (current && current.id === entity.id ? null : current));
        },
        [persist],
    );

    if (!project) {
        return (
            <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16, background: theme.canvas.background, color: theme.node.text }}>
                <span style={{ fontSize: 14 }}>项目不存在或已被删除</span>
                <button type="button" onClick={() => navigate("/canvas")} style={{ height: 32, padding: "0 16px", borderRadius: 8, border: `1px solid ${theme.node.stroke}`, background: "transparent", color: theme.node.text, cursor: "pointer", fontSize: 13 }}>
                    返回画布列表
                </button>
            </div>
        );
    }

    const border = `1px solid ${theme.node.stroke}`;
    const buttonBase = {
        height: 30,
        padding: "0 12px",
        borderRadius: 8,
        border,
        background: "transparent",
        color: theme.node.muted,
        fontSize: 12,
        cursor: "pointer",
    } as const;

    return (
        <div style={{ height: "100%", overflow: "hidden", display: "flex", flexDirection: "column", background: theme.canvas.background, color: theme.node.text }}>
            <header style={{ display: "flex", alignItems: "center", gap: 12, height: 58, padding: "0 16px", borderBottom: border, flex: "none" }}>
                <button type="button" onClick={goBackToCanvas} style={{ ...buttonBase, padding: "0 10px", flex: "none" }}>
                    ← 返回画布
                </button>
                <span style={{ fontSize: 14, fontWeight: 500, maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: "none" }}>{project.title}</span>
                <div style={{ display: "flex", gap: 2, marginLeft: 4, minWidth: 0, overflowX: "auto" }}>
                    {(Object.keys(TAB_LABEL) as StudioTab[]).map((key) => {
                        const active = tab === key;
                        return (
                            <button
                                key={key}
                                type="button"
                                onClick={() => setTab(key)}
                                title={`${TAB_LABEL[key]}（${TAB_STAGE[key]}）`}
                                style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    alignItems: "flex-start",
                                    justifyContent: "center",
                                    height: 42,
                                    padding: "0 12px",
                                    borderRadius: 8,
                                    border: active ? `1px solid ${theme.node.activeStroke}` : "1px solid transparent",
                                    background: active ? theme.node.fill : "transparent",
                                    color: active ? theme.node.text : theme.node.muted,
                                    cursor: "pointer",
                                    flex: "none",
                                    gap: 1,
                                }}
                            >
                                <span style={{ fontSize: 13, lineHeight: 1.2 }}>{TAB_LABEL[key]}</span>
                                <span style={{ fontSize: 10, lineHeight: 1.2, color: active ? theme.node.muted : theme.node.faint }}>{TAB_STAGE[key]}</span>
                            </button>
                        );
                    })}
                </div>
                <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ fontSize: 11, color: theme.node.faint }}>
                        人物 {counts.character} · 场景 {counts.scene} · 道具 {counts.prop}
                    </span>
                    <input
                        value={studio.style}
                        onChange={(event) => persist({ ...studioRef.current, style: event.target.value })}
                        style={{ width: 132, height: 30, padding: "0 10px", borderRadius: 8, border, background: "transparent", color: theme.node.text, fontSize: 12, outline: "none" }}
                    />
                </div>
            </header>

            {/* 音频选择框常驻挂载：设定页人物卡也要能唤起，不能只挂在剧本页分支里 */}
            {/* 图片选择框常驻挂载：设定页任意资产卡都能上传本地现成图，走出图同一套存储 */}
            <input
                ref={coverInputRef}
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    const target = coverTargetRef.current;
                    if (!file || !target) return;
                    void (async () => {
                        try {
                            const uploaded = await uploadImage(file);
                            if (!uploaded.storageKey) throw new Error("图片没存下来");
                            patchEntity(target.id, { coverImage: uploaded.storageKey, status: "done", error: undefined });
                        } catch (error) {
                            window.alert(error instanceof Error ? error.message : "图片上传失败");
                        }
                    })();
                }}
            />

            <input
                ref={voiceInputRef}
                type="file"
                accept="audio/*"
                style={{ display: "none" }}
                onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    const target = voiceTargetRef.current;
                    if (!file || !target) return;
                    void (async () => {
                        try {
                            const uploaded = await uploadMediaFile(file, "audio");
                            patchEntity(target.id, { voiceKey: uploaded.storageKey, voiceName: file.name.replace(/\.[^.]+$/, "") });
                        } catch (error) {
                            window.alert(error instanceof Error ? error.message : "音频上传失败");
                        }
                    })();
                }}
            />

            {tab === "script" ? (
                <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
                    <aside style={{ width: 220, flex: "none", borderRight: border, padding: 14, overflowY: "auto" }}>
                        <div style={{ fontSize: 11, color: theme.node.faint, marginBottom: 10 }}>场次目录</div>
                        {studio.scenes.length ? (
                            studio.scenes.map((scene) => (
                                <div key={scene.id} style={{ fontSize: 12, color: theme.node.muted, padding: "6px 8px", borderRadius: 6, background: theme.node.fill, marginBottom: 6, lineHeight: 1.4 }}>
                                    {scene.index}. {scene.title}
                                </div>
                            ))
                        ) : (
                            <div style={{ fontSize: 12, color: theme.node.faint, lineHeight: 1.6 }}>还没有场次。导入或粘贴剧本后点「保存并切分场次」。</div>
                        )}
                    </aside>

                    <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, minHeight: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 16px", borderBottom: border, flex: "none", flexWrap: "wrap" }}>
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept={SCRIPT_FILE_ACCEPT}
                                style={{ display: "none" }}
                                onChange={(event) => {
                                    const file = event.target.files?.[0];
                                    event.target.value = "";
                                    if (file) void handleImportFile(file);
                                }}
                            />
                            <button type="button" onClick={() => fileInputRef.current?.click()} style={{ height: 32, padding: "0 14px", borderRadius: 8, border, background: "transparent", color: theme.node.text, fontSize: 13, cursor: "pointer" }}>
                                导入剧本文件
                            </button>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, height: 32, padding: "0 8px", borderRadius: 8, border, background: theme.node.fill }}>
                                <span style={{ fontSize: 11, color: theme.node.faint, whiteSpace: "nowrap" }}>解析方案</span>
                                <select
                                    value={skill.id}
                                    onChange={(event) => persist({ ...studioRef.current, skillId: event.target.value })}
                                    title={skill.description}
                                    style={{ height: 24, border: "none", background: "transparent", color: theme.node.text, fontSize: 12, outline: "none", cursor: "pointer", maxWidth: 190 }}
                                >
                                    {skills.map((item) => (
                                        <option key={item.id} value={item.id} style={{ background: theme.node.panel, color: theme.node.text }}>
                                            {item.name}
                                            {item.builtin ? "" : "（自定义）"}
                                        </option>
                                    ))}
                                </select>
                                <button
                                    type="button"
                                    onClick={() => setEditingSkill(skill)}
                                    title="编辑当前方案（内置方案保存后另存为自定义）"
                                    style={{ border: "none", background: "transparent", color: theme.node.muted, fontSize: 12, cursor: "pointer", padding: 0, whiteSpace: "nowrap" }}
                                >
                                    编辑
                                </button>
                                {skill.builtin ? null : (
                                    <button
                                        type="button"
                                        onClick={() => handleDeleteSkill(skill)}
                                        title="删除这个自定义方案（剧本与设定卡不受影响）"
                                        style={{ border: "none", background: "transparent", color: "#f87171", fontSize: 12, cursor: "pointer", padding: 0, whiteSpace: "nowrap" }}
                                    >
                                        删除
                                    </button>
                                )}
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, height: 32, padding: "0 8px", borderRadius: 8, border, background: theme.node.fill }}>
                                <span style={{ fontSize: 11, color: theme.node.faint, whiteSpace: "nowrap" }}>出图工作流</span>
                                <select
                                    value={imageModels.includes(activeImageModel) ? activeImageModel : ""}
                                    onChange={(event) => persist({ ...studioRef.current, imageModel: event.target.value || undefined })}
                                    title="本项目出图用哪个工作流；「跟配置走」= 用配置页的默认生图模型"
                                    style={{ height: 24, border: "none", background: "transparent", color: theme.node.text, fontSize: 12, outline: "none", cursor: "pointer", maxWidth: 230 }}
                                >
                                    <option value="" style={{ background: theme.node.panel, color: theme.node.text }}>
                                        跟配置走（{modelOptionLabel(config, activeImageModel) || "未设置"}）
                                    </option>
                                    {imageModels.map((value) => (
                                        <option key={value} value={value} style={{ background: theme.node.panel, color: theme.node.text }}>
                                            {modelOptionLabel(config, value)}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <button
                                type="button"
                                onClick={() => persist({ ...studioRef.current, scenes: splitScenes(studioRef.current.script, skill) })}
                                style={{ height: 32, padding: "0 14px", borderRadius: 8, border, background: "transparent", color: theme.node.text, fontSize: 13, cursor: "pointer" }}
                            >
                                保存并切分场次
                            </button>
                            <button
                                type="button"
                                onClick={handleExtract}
                                disabled={extracting}
                                style={{ height: 32, padding: "0 14px", borderRadius: 8, border: "none", background: extracting ? theme.node.fill : theme.node.activeStroke, color: extracting ? theme.node.muted : theme.node.panel, fontSize: 13, cursor: extracting ? "default" : "pointer" }}
                            >
                                {extracting ? "提取中…" : "提取设定（人物/场景/道具）"}
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowAutopilot((prev) => !prev)}
                                style={{
                                    height: 32,
                                    padding: "0 14px",
                                    borderRadius: 8,
                                    border,
                                    background: showAutopilot ? theme.node.fill : "transparent",
                                    color: theme.node.text,
                                    fontSize: 13,
                                    cursor: "pointer",
                                }}
                            >
                                原创试跑
                            </button>
                            <span style={{ fontSize: 11, color: theme.node.faint, marginLeft: "auto" }}>{studio.script.length} 字 · 自动保存</span>
                        </div>

                        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: 16, gap: 10 }}>
                            {showAutopilot ? (
                                <StudioAutopilot
                                    config={config}
                                    skill={skill}
                                    style={studio.style}
                                    theme={theme}
                                    onDone={handleAutopilotDone}
                                    onClose={() => setShowAutopilot(false)}
                                />
                            ) : null}
                            <textarea
                                value={studio.script}
                                onChange={(event) => handleScriptChange(event.target.value)}
                                placeholder="把剧本粘贴到这里，或点上方「导入剧本文件」（TXT / MD / Fountain / docx / fdx）。支持场次标题、角色台词、动作描述。"
                                style={{ flex: 1, minHeight: 0, resize: "none", padding: 16, borderRadius: 12, border, background: theme.node.panel, color: theme.node.text, fontSize: 13, lineHeight: 1.9, outline: "none", fontFamily: "inherit" }}
                            />
                            {extracting && extractStream ? <div style={{ fontSize: 11, color: theme.node.faint, maxHeight: 48, overflow: "hidden", lineHeight: 1.5, flex: "none" }}>{extractStream}</div> : null}
                            {extractNote ? <div style={{ fontSize: 12, color: theme.node.muted, lineHeight: 1.6, flex: "none" }}>{extractNote}</div> : null}
                        </div>
                    </div>
                </div>
            ) : null}

            {tab === "write" ? (
                <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 16px", borderBottom: border, flex: "none", fontSize: 12, color: theme.node.faint }}>
                        <span>当前正稿 {studio.script.length} 字 · {studio.scenes.length} 场</span>
                        <button type="button" onClick={() => setTab("script")} style={{ ...buttonBase, height: 26, padding: "0 10px", fontSize: 12 }}>
                            查看剧本正文 →
                        </button>
                        <span>本页只动已有稿，不显示正文</span>
                    </div>
                    <StudioWriter
                        cacheKey={id}
                        script={studio.script}
                        scenes={studio.scenes}
                        style={studio.style}
                        director={studio.director}
                        skill={skill}
                        config={config}
                        theme={theme}
                        onChangeDirector={(director, directorLook) => {
                            persist({ ...studioRef.current, director, directorLook });
                        }}
                        onApply={(nextScript) => {
                            const next = { ...studioRef.current, script: nextScript, scenes: splitScenes(nextScript, skill) };
                            persist(next);
                            setExtractNote(`编剧层已写回：${nextScript.length} 字，${next.scenes.length} 个场次（设定卡需按新稿重新提取）`);
                        }}
                    />
                </div>
            ) : null}

            {tab === "entities" ? (
                <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 16px", borderBottom: border, flex: "none" }}>
                        <button
                            type="button"
                            onClick={() => setFilter("all")}
                            style={{ ...buttonBase, background: filter === "all" ? theme.node.fill : "transparent", color: filter === "all" ? theme.node.text : theme.node.muted }}
                        >
                            全部 {studio.entities.length}
                        </button>
                        {STUDIO_ENTITY_KINDS.map((kind) => (
                            <button
                                key={kind}
                                type="button"
                                onClick={() => setFilter(kind)}
                                style={{ ...buttonBase, background: filter === kind ? theme.node.fill : "transparent", color: filter === kind ? theme.node.text : theme.node.muted }}
                            >
                                {STUDIO_ENTITY_KIND_LABEL[kind]} {counts[kind]}
                            </button>
                        ))}
                        <div style={{ marginLeft: "auto", display: "flex", gap: 6, alignItems: "center" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, height: 30, padding: "0 8px", borderRadius: 8, border, background: theme.node.fill }}>
                                <span style={{ fontSize: 11, color: theme.node.faint, whiteSpace: "nowrap" }}>出图工作流</span>
                                <select
                                    value={imageModels.includes(activeImageModel) ? activeImageModel : ""}
                                    onChange={(event) => persist({ ...studioRef.current, imageModel: event.target.value || undefined })}
                                    title="本项目出图用哪个工作流；「跟配置走」= 用配置页的默认生图模型"
                                    style={{ height: 24, border: "none", background: "transparent", color: theme.node.text, fontSize: 12, outline: "none", cursor: "pointer", maxWidth: 230 }}
                                >
                                    <option value="" style={{ background: theme.node.panel, color: theme.node.text }}>
                                        跟配置走（{modelOptionLabel(config, activeImageModel) || "未设置"}）
                                    </option>
                                    {imageModels.map((value) => (
                                        <option key={value} value={value} style={{ background: theme.node.panel, color: theme.node.text }}>
                                            {modelOptionLabel(config, value)}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setParamOpen(true);
                                    void loadParams(activeImageModelValue);
                                }}
                                title="调这个工作流的参数：步数、比例、种子等"
                                style={{ ...buttonBase }}
                            >
                                参数
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleExtractFromShots()}
                                disabled={extracting || !shotsDigest(studio.shots).trim()}
                                title={
                                    shotsDigest(studio.shots).trim()
                                        ? "按已出的分镜表与提示词反推人物／场景／道具卡，并把每段的参考卡绑回去；不用回「剧本·改编」"
                                        : "还没有分镜表或提示词：先去「排镜·出词」出好，或回「剧本·改编」用「提取设定」"
                                }
                                style={{ ...buttonBase, borderColor: "#34d399", color: "#34d399", opacity: extracting || !shotsDigest(studio.shots).trim() ? 0.5 : 1 }}
                            >
                                {extracting ? "反推中…" : "按分镜提示词反推设定卡"}
                            </button>
                            {studio.entities.length ? (
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (!window.confirm(`清空全部 ${studio.entities.length} 张设定卡？\n剧本不会删，可重新提取；已出词的段会失去卡片绑定，需要重出。`)) return;
                                        const shots = studioRef.current.shots.map((shot) => ({ ...shot, entityIds: [], entityNames: [] }));
                                        persist({ ...studioRef.current, entities: [], shots });
                                        setEditing(null);
                                    }}
                                    style={{ ...buttonBase, color: "#f87171" }}
                                >
                                    清空全部
                                </button>
                            ) : null}
                            {STUDIO_ENTITY_KINDS.map((kind) => (
                                <button key={kind} type="button" onClick={() => handleCreate(kind)} style={buttonBase}>
                                    + {STUDIO_ENTITY_KIND_LABEL[kind]}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div style={{ flex: 1, overflowY: "auto", padding: 16 }}>
                        {visibleEntities.length ? (
                            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 14 }}>
                                {visibleEntities.map((entity) => (
                                    <StudioEntityCard key={entity.id} entity={entity} theme={theme} onGenerate={handleGenerate} onEdit={setEditing} onDelete={handleDelete} onUploadCover={handleUploadCover} onPreview={(url, name) => setPreview({ url, name })} onSetVoice={handleSetVoice} onUploadVoice={handleUploadVoice} onPlayVoice={handlePlayVoice} />
                                ))}
                            </div>
                        ) : (
                            <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, color: theme.node.faint, fontSize: 13 }}>
                                <span>还没有设定卡</span>
                                <span style={{ fontSize: 12 }}>已出好分镜／提示词就点「按分镜提示词反推设定卡」；剧本在「剧本·改编」里的可点「提取设定」；也可在这里手动新建</span>
                                <button
                                    type="button"
                                    onClick={() => void handleExtractFromShots()}
                                    disabled={extracting || !shotsDigest(studio.shots).trim()}
                                    style={{ ...buttonBase, borderColor: "#34d399", color: "#34d399", opacity: extracting || !shotsDigest(studio.shots).trim() ? 0.5 : 1 }}
                                >
                                    {extracting ? "反推中…" : "按分镜提示词反推设定卡"}
                                </button>
                                {!shotsDigest(studio.shots).trim() ? (
                                    <span style={{ fontSize: 11 }}>（还没有分镜表或提示词：先回「排镜·出词」出好再来）</span>
                                ) : null}
                            </div>
                        )}
                    </div>
                </div>
            ) : null}

            {(tab === "plan" || tab === "shots" || tab === "gate" || tab === "output") ? (
                <StudioStoryboard
                    stage={tab}
                    shots={studio.shots}
                    scenes={studio.scenes}
                    entities={studio.entities}
                    script={studio.script}
                    style={studio.style}
                    config={config}
                    theme={theme}
                    onChange={(shots) => persist({ ...studioRef.current, shots })}
                    onOpenEntities={() => setTab("entities")}
                    onSendToCanvas={handleSendToCanvas}
                    videoModel={studio.videoModel}
                    videoOverrides={studio.videoOverrides}
                    videoParams={studio.videoParams}
                    onVideoModelChange={(value) => persist({ ...studioRef.current, videoModel: value })}
                    onVideoOverridesChange={(patch) => persist({ ...studioRef.current, videoOverrides: { ...(studioRef.current.videoOverrides || {}), ...patch } })}
                    onVideoParamsChange={(patch) => persist({ ...studioRef.current, videoParams: { ...(studioRef.current.videoParams || {}), ...patch } })}
                />
            ) : null}

            <StudioEntityEditor entity={editing} theme={theme} style={studio.style} look={studio.directorLook} onClose={() => setEditing(null)} onGenerate={handleGenerate} onPatch={patchEntity} />
            <StudioSkillEditor skill={editingSkill} theme={theme} onClose={() => setEditingSkill(null)} onSave={handleSaveSkill} />

            {preview ? (
                <div
                    onClick={() => setPreview(null)}
                    style={{ position: "fixed", inset: 0, zIndex: 80, background: "rgba(0,0,0,.88)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 24, cursor: "zoom-out" }}
                >
                    <img src={preview.url} alt={preview.name} style={{ maxWidth: "100%", maxHeight: "calc(100vh - 90px)", objectFit: "contain", background: "#fff", borderRadius: 6 }} />
                    <div style={{ marginTop: 12, fontSize: 13, color: "#fff", opacity: 0.85 }}>
                        {preview.name} · 点任意处关闭 · 右键可另存
                    </div>
                </div>
            ) : null}

            {paramOpen ? (
                <div
                    onClick={() => setParamOpen(false)}
                    style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", display: "flex", justifyContent: "flex-end", zIndex: 60 }}
                >
                    <div
                        onClick={(event) => event.stopPropagation()}
                        style={{ width: 380, height: "100%", background: theme.node.panel, borderLeft: `1px solid ${theme.node.stroke}`, display: "flex", flexDirection: "column", minHeight: 0 }}
                    >
                        <div style={{ padding: "12px 14px", borderBottom: `1px solid ${theme.node.stroke}`, flex: "none" }}>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                                <div style={{ fontSize: 13, color: theme.node.text }}>工作流参数</div>
                                <button type="button" onClick={() => setParamOpen(false)} style={{ ...buttonBase, padding: "0 8px" }}>
                                    关闭
                                </button>
                            </div>
                            <div style={{ marginTop: 6, fontSize: 11, color: theme.node.faint, lineHeight: 1.5 }}>
                                {modelOptionLabel(config, activeImageModelValue) || "未选工作流"}
                                {paramLoading ? " · 读取中…" : paramList.length ? ` · ${paramList.length} 项` : ""}
                            </div>
                            <div style={{ marginTop: 8, display: "flex", gap: 6 }}>
                                <select
                                    value={currentSize.ratio}
                                    onChange={(event) => applySize(currentSize.scale || "2k", event.target.value)}
                                    style={{ flex: 1, height: 28, borderRadius: 6, border: `1px solid ${theme.node.stroke}`, background: theme.node.fill, color: theme.node.text, fontSize: 12, padding: "0 6px", outline: "none" }}
                                >
                                    <option value="">比例（跟配置走）</option>
                                    {SIZE_RATIOS.map((ratio) => (
                                        <option key={ratio} value={ratio}>
                                            {ratio}
                                        </option>
                                    ))}
                                </select>
                                <select
                                    value={currentSize.scale}
                                    onChange={(event) => applySize(event.target.value, currentSize.ratio || "16:9")}
                                    style={{ width: 110, height: 28, borderRadius: 6, border: `1px solid ${theme.node.stroke}`, background: theme.node.fill, color: theme.node.text, fontSize: 12, padding: "0 6px", outline: "none" }}
                                >
                                    <option value="">档位</option>
                                    {SIZE_SCALES.map((scale) => (
                                        <option key={scale} value={scale}>
                                            {scale.toUpperCase()}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div style={{ marginTop: 4, fontSize: 11, color: theme.node.faint }}>
                                {studio.imageSize ? `本卡出图 = ${studio.imageSize}` : "本卡出图尺寸跟配置走"}
                            </div>
                            <input
                                value={paramQuery}
                                onChange={(event) => setParamQuery(event.target.value)}
                                placeholder="搜参数名，如 比例 / steps / 种子"
                                style={{ marginTop: 8, width: "100%", height: 28, borderRadius: 6, border: `1px solid ${theme.node.stroke}`, background: theme.node.fill, color: theme.node.text, fontSize: 12, padding: "0 8px", outline: "none", boxSizing: "border-box" }}
                            />
                        </div>
                        <div style={{ flex: 1, overflow: "auto", padding: "10px 14px", minHeight: 0 }}>
                            {paramLoading ? (
                                <div style={{ fontSize: 12, color: theme.node.faint }}>正在向网关要这个工作流的参数表…</div>
                            ) : paramError ? (
                                <div style={{ fontSize: 12, color: "#f87171", lineHeight: 1.6 }}>{paramError}</div>
                            ) : paramList.length ? (
                                paramList
                                    .filter((param) => {
                                        const query = paramQuery.trim().toLowerCase();
                                        if (!query) return true;
                                        return `${param.label} ${param.key} ${param.group || ""}`.toLowerCase().includes(query);
                                    })
                                    .map((param) => {
                                        const value = studio.imageParams?.[param.key] ?? "";
                                        const fieldStyle = { width: "100%", height: 26, borderRadius: 6, border: `1px solid ${theme.node.stroke}`, background: theme.node.fill, color: theme.node.text, fontSize: 12, padding: "0 6px", outline: "none", boxSizing: "border-box" as const };
                                        return (
                                            <div key={param.key} style={{ marginBottom: 10 }}>
                                                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 3 }}>
                                                    <span style={{ fontSize: 12, color: theme.node.text }}>{param.label}</span>
                                                    <span style={{ fontSize: 10, color: theme.node.faint }}>{param.group || param.key}</span>
                                                </div>
                                                {param.type === "select" ? (
                                                    <select value={value} onChange={(event) => setImageParam(param.key, event.target.value)} style={fieldStyle}>
                                                        <option value="">默认（{param.default ?? "工作流自带"}）</option>
                                                        {param.options.map((option) => (
                                                            <option key={option} value={option}>
                                                                {option}
                                                            </option>
                                                        ))}
                                                    </select>
                                                ) : param.type === "boolean" ? (
                                                    <select value={value} onChange={(event) => setImageParam(param.key, event.target.value)} style={fieldStyle}>
                                                        <option value="">默认（{param.default ?? "工作流自带"}）</option>
                                                        <option value="true">开</option>
                                                        <option value="false">关</option>
                                                    </select>
                                                ) : (
                                                    <input
                                                        value={value}
                                                        onChange={(event) => setImageParam(param.key, event.target.value)}
                                                        placeholder={param.default !== undefined ? `默认 ${param.default}` : "留空=工作流自带"}
                                                        inputMode={param.type === "number" ? "decimal" : undefined}
                                                        style={fieldStyle}
                                                    />
                                                )}
                                                {param.description ? <div style={{ marginTop: 2, fontSize: 10, color: theme.node.faint, lineHeight: 1.4 }}>{param.description}</div> : null}
                                            </div>
                                        );
                                    })
                            ) : (
                                <div style={{ fontSize: 12, color: theme.node.faint, lineHeight: 1.6 }}>这个工作流没报可调参数（它可能把尺寸和步数写死在节点里）。换一个工作流，或直接用「跟配置走」。</div>
                            )}
                        </div>
                        <div style={{ padding: "10px 14px", borderTop: `1px solid ${theme.node.stroke}`, flex: "none", display: "flex", gap: 8 }}>
                            <button
                                type="button"
                                onClick={() => persist({ ...studioRef.current, imageParams: undefined })}
                                style={{ ...buttonBase, flex: 1 }}
                            >
                                清空覆盖
                            </button>
                            <button type="button" onClick={() => void loadParams(activeImageModelValue)} style={{ ...buttonBase, flex: 1 }}>
                                重新读取
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
