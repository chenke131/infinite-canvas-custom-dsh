import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { nanoid } from "nanoid";

import { StudioDirectorFlow } from "@/components/studio/studio-director-flow";
import { StudioEntityCard } from "@/components/studio/studio-entity-card";
import { StudioEntityEditor } from "@/components/studio/studio-entity-editor";
import { StudioPromptImport } from "@/components/studio/studio-prompt-import";
import { StudioStoryboard } from "@/components/studio/studio-storyboard";
import { canvasThemes } from "@/lib/canvas-theme";
import { sanitizeLookStyle, splitScenes } from "@/lib/studio/studio-extract";
import { loadDirectorManifest, runDirectorStep, SEGMENT_OUTPUT_SECONDS } from "@/lib/studio/director-flow";
import { readScriptFile, SCRIPT_FILE_ACCEPT, scriptFormatLabel } from "@/lib/studio/script-import";
import { collectPromptFiles, parsePromptFile, type ParsedPromptFile } from "@/lib/studio/prompt-file-import";
import type { PromptAssetBundle } from "@/lib/studio/prompt-import-assets";
import { resolveSkill } from "@/lib/studio/skills";
import { ENTITY_SHEET_VERSION, generateEntityImage } from "@/lib/studio/studio-generate";
import { fetchModelParams, type StudioModelParam } from "@/lib/studio/studio-model-params";
import { sendShotToCanvas } from "@/lib/studio/studio-to-canvas";
import { boardCutKind, compiledCutKind } from "@/lib/studio/studio-board";
import { assetRosterText, matchSubjects, resolveSceneEntity } from "@/lib/studio/studio-roster";
import { imageSizePresets } from "@/lib/media-size";
import { cleanSceneGroup, isLegacyFramingCard } from "@/lib/studio/scene-group";
import { resolveMediaUrl, uploadMediaFile } from "@/services/file-storage";
import { requestMossTtsAudio } from "@/services/api/audio";
import { uploadImage } from "@/services/image-storage";
import { flushCanvasPersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useEffectiveConfig, modelOptionLabel, selectableModelsByCapability } from "@/stores/use-config-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { normalizeStudio, STUDIO_ENTITY_KIND_LABEL, STUDIO_ENTITY_KINDS, type StudioData, type StudioEntity, type StudioEntityKind, type StudioShot } from "@/types/studio";

/**
 * 顶部入口按 SKILL 流程排列：1 编剧 · 2 导演 → 3 资产提取 · 4 资产生成 → 5 格式编译 → 6 闸门核对 → 出片。
 */
type StudioTab = "script" | "entities" | "shots" | "gate" | "output";

/**
 * 读项目时洗一遍 LOOK：老数据里可能存着「唯一强调色为围裙油亮棕黄」，围裙是人穿的，
 * 写进全片 LOOK 等于给每个镜头都挂一条。只在加载时洗，不拦用户手动输入。
 */
function loadStudio(value?: Partial<StudioData> | null): StudioData {
    const next = normalizeStudio(value);
    const clean = sanitizeLookStyle(next.style);
    // 页面重载/重新进入时不可能还有在途请求：遗留的「生成中」会把卡片永久锁死，这里恢复成可操作状态
    const entities = next.entities.map((entity) =>
        entity.status === "generating"
            ? { ...entity, status: (entity.coverImage ? "done" : "idle") as StudioEntity["status"], error: undefined }
            : entity,
    );
    return clean && clean !== next.style ? { ...next, entities, style: clean } : { ...next, entities };
}

const TAB_LABEL: Record<StudioTab, string> = {
    script: "编剧 · 导演",
    entities: "资产提取 · 生成",
    shots: "格式编译",
    gate: "闸门核对",
    output: "送画布 · 生视频",
};

/** 每个入口对应的 SKILL 流程步骤，显示在标签下方，让流程顺序一眼可见 */
const TAB_STAGE: Record<StudioTab, string> = {
    script: "1 编剧 → 2 导演",
    entities: "3 资产提取 → 4 资产生成",
    shots: "5 格式编译",
    gate: "6 闸门核对",
    output: "出片",
};

/** 已跑通《太极》资产文件名 → 设定卡中文名（只影响界面显示，正文和图片本体一字不动） */
const PROMPT_ASSET_NAMES: Record<string, string> = {
    SC_JKK: "清晨乡道路口", PR_Car: "银灰旧轿车", HU_Diugou: "丢狗城里人", PR_BoxFull: "完好纸箱",
    CH_Taiji: "小太极", SC_HC: "旱厕墙根", CH_Laoer: "老二", CH_Xd1: "小弟一", CH_Xd2: "小弟二",
    SC_HLJ: "黑龙家院门", HU_Linju: "邻居", SC_XD: "乡道", PR_BoxBroken: "破纸箱", SC_QT: "桥头",
};

export default function StudioPage() {
    const { id = "" } = useParams();
    const navigate = useNavigate();
    const project = useCanvasStore((state) => state.projects.find((item) => item.id === id) || null);
    const updateProject = useCanvasStore((state) => state.updateProject);
    const config = useEffectiveConfig();
    const themeName = useThemeStore((state) => state.theme);
    const theme = canvasThemes[themeName] || canvasThemes.dark;

    const [studio, setStudio] = useState<StudioData>(() => {
        const base = loadStudio(project?.studio);
        try {
            const raw = id ? window.localStorage.getItem(`director-flow:${id}`) : null;
            if (raw) return { ...base, directorFlow: JSON.parse(raw) as StudioData["directorFlow"] };
        } catch {
            // 忽略损坏的本地缓存，回退到项目数据
        }
        return base;
    });
    const [tab, setTab] = useState<StudioTab>("script");
    const [filter, setFilter] = useState<"all" | StudioEntityKind>("all");
    const [editing, setEditing] = useState<StudioEntity | null>(null);
    const [extracting, setExtracting] = useState(false);
    const [extractNote, setExtractNote] = useState("");
    const [extractStream, setExtractStream] = useState("");
    const [paramOpen, setParamOpen] = useState(false);
    const [paramList, setParamList] = useState<StudioModelParam[]>([]);
    const [paramLoading, setParamLoading] = useState(false);
    const [paramError, setParamError] = useState("");
    const [paramQuery, setParamQuery] = useState("");
    const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
    const [voiceDraft, setVoiceDraft] = useState<{ entity: StudioEntity; line: string; instruction: string; error: string; busy: boolean } | null>(null);
    const [importOpen, setImportOpen] = useState(false);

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

    // 唯一解析方案：决定「怎么切场、按什么规范提取」
    const skill = useMemo(() => resolveSkill(), []);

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

    /** 改稿/换剧本：清掉流程里旧稿的产物（3 资产提取、5 格式编译等），别让旧输出残留在步骤卡片里 */
    const resetDirectorOutputs = useCallback(
        (flow: StudioData["directorFlow"]): StudioData["directorFlow"] => {
            if (!flow) return flow;
            const cleared = { ...flow, input: undefined, outputs: {}, manual: {}, note: "" };
            try {
                if (id) window.localStorage.setItem(`director-flow:${id}`, JSON.stringify(cleared));
            } catch {
                // 本地存储不可用时仅写项目数据
            }
            return cleared;
        },
        [id],
    );

    const handleScriptChange = useCallback(
        (value: string) => {
            // 场次表跟着正文同步重切，否则改稿按旧场次表合并会残留旧场
            // 正文改动后清掉流程里手工改过的输入，让「1 编剧」直接吃最新正文
            const prev = studioRef.current;
            const directorFlow = resetDirectorOutputs(prev.directorFlow);
            const next = { ...prev, script: value, scenes: splitScenes(value, skill), directorFlow };
            studioRef.current = next;
            setStudio(next);
            if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = window.setTimeout(() => {
                persist(studioRef.current);
            }, 700);
        },
        [persist, resetDirectorOutputs, skill],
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

    const handleImportFile = useCallback(
        async (file: File) => {
            try {
                const result = await readScriptFile(file);
                if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
                const prev = studioRef.current;
                const directorFlow = resetDirectorOutputs(prev.directorFlow);
                const next = { ...prev, script: result.text, scenes: splitScenes(result.text, skill), directorFlow };
                persist(next);
                setTab("script");
                const extra = [result.warning, `${next.scenes.length} 个场次`].filter(Boolean).join(" · ");
                setExtractNote(`已导入 ${file.name}（${scriptFormatLabel(result.format)}，${result.text.length} 字${extra ? `，${extra}` : ""}）`);
            } catch (error) {
                setExtractNote(`导入失败：${error instanceof Error ? error.message : String(error)}`);
            }
        },
        [persist, resetDirectorOutputs, skill],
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

    // 每张卡最多一个在途出图请求：取消按钮靠它中断请求，批次循环靠 canceledRef 判断「这张是用户主动取消的」
    const genAbortRef = useRef<Map<string, AbortController>>(new Map());
    const canceledRef = useRef<Set<string>>(new Set());

    const handleGenerate = useCallback(
        async (entity: StudioEntity, promptOverride?: string) => {
            // 旧版同空间视角卡（沙发高台 / 茶几平视…）已停用：场景只保留每个空间一张全景母图，这类卡拒出图并提示删卡
            if (entity.kind === "scene" && isLegacyFramingCard(entity.name)) {
                patchEntity(entity.id, {
                    status: "failed",
                    error: `旧版同空间视角卡已停用：场景只保留每个空间一张「<空间名>全景」母图，请删除「${entity.name}」（重跑「3 资产提取」会自动清掉这类旧卡）`,
                });
                return;
            }
            genAbortRef.current.get(entity.id)?.abort();
            const controller = new AbortController();
            genAbortRef.current.set(entity.id, controller);
            canceledRef.current.delete(entity.id);
            patchEntity(entity.id, { status: "generating", error: undefined });
            try {
                const picked = studioRef.current.imageModel || "";
                const params: Record<string, unknown> = { ...(config.params || {}), ...(studioRef.current.imageParams || {}) };
                const imageConfig = {
                    ...config,
                    ...(picked ? { model: picked } : {}),
                    ...(studioRef.current.imageSize ? { size: studioRef.current.imageSize } : {}),
                    ...(Object.keys(params).length ? { params } : {}),
                };
                const result = await generateEntityImage(imageConfig, entity, studioRef.current.style, {
                    promptOverride,
                    look: studioRef.current.directorLook,
                    signal: controller.signal,
                });
                if (controller.signal.aborted) return;
                patchEntity(entity.id, { status: "done", coverImage: result.storageKey, sheetVer: ENTITY_SHEET_VERSION, error: undefined });
            } catch (error) {
                // 用户点「取消生成」或又点了新的一次生成：旧请求的失败/取消不覆盖卡片状态
                if (controller.signal.aborted) return;
                patchEntity(entity.id, { status: "failed", error: error instanceof Error ? error.message : "生成失败" });
            } finally {
                if (genAbortRef.current.get(entity.id) === controller) genAbortRef.current.delete(entity.id);
            }
        },
        [config, patchEntity],
    );

    // 取消生成：中断在途请求（本地网关会随连接断开取消 ComfyUI 任务），卡片立刻恢复到能再次点的状态
    const handleCancelGenerate = useCallback(
        (entity: StudioEntity) => {
            canceledRef.current.add(entity.id);
            const controller = genAbortRef.current.get(entity.id);
            if (controller) {
                genAbortRef.current.delete(entity.id);
                controller.abort();
            }
            const live = studioRef.current.entities.find((item) => item.id === entity.id) || entity;
            patchEntity(entity.id, {
                status: live.coverImage ? "done" : "idle",
                error: undefined,
            });
        },
        [patchEntity],
    );

    // 导演助理流程：把「资产提取」输出的 JSON 清单写入设定卡
    const handleApplyDirectorAssets = useCallback((text: string): string => {
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");
        if (start < 0 || end <= start) return "资产提取未返回有效 JSON，清单未写入设定卡";
        let parsed: { assets?: Array<{ subject?: unknown; picture?: unknown; audio?: unknown; kind?: unknown; species?: unknown; name?: unknown; needImage?: unknown; prompt?: unknown; sceneGroup?: unknown }> };
        try {
            parsed = JSON.parse(text.slice(start, end + 1));
        } catch {
            return "资产清单 JSON 解析失败，未写入设定卡";
        }
        const rawList = Array.isArray(parsed.assets) ? parsed.assets : [];
        if (!rawList.length) return "资产清单为空（无参考资产，对应 T2VA 三核模式），未写入设定卡";
        const now = new Date().toISOString();
        const prev = studioRef.current;
        // 场景卡 prompt 里已经出现的物件 = 场景陈设，不另建道具卡（机械兜底，防模型重复提取）
        const nameKey = (value: string) => String(value || "").replace(/[\s\u200B-\u200D\uFEFF\u00A0()（）]/g, "");
        const sceneText = nameKey([
            ...rawList.filter((item) => item.kind === "scene").map((item) => `${item.name || ""} ${item.prompt || ""}`),
            ...prev.entities.filter((e) => e.kind === "scene").map((e) => `${e.name} ${e.prompt}`),
        ].join("\n"));
        const list = rawList.filter((item) => {
            if (item.kind !== "prop") return true;
            const key = nameKey(String(item.name || ""));
            return key.length < 2 || !sceneText.includes(key);
        });
        const dupIncoming = rawList.length - list.length;
        const entities = [...prev.entities];
        const mapping: string[] = [];
        let added = 0;
        let updated = 0;
        let refreshed = 0;
        for (const item of list) {
            const kind: StudioEntityKind = item.kind === "character" || item.kind === "prop" ? item.kind : "scene";
            const name = String(item.name || "").trim();
            const prompt = String(item.prompt || "").trim();
            if (!name || !prompt || item.needImage === false) continue;
            // 同一空间的多张场景卡都写入：全景卡作母图，其余（特写/高台/平视/反打等）是派生视角卡，生成时自动挂本空间母图图生图
            // 多空间（客厅 / 卧室 / 厨房 / 室外…）各有各的母图：sceneGroup 字段（或卡名/提示词里的空间名）区分归属
            const sceneGroup: string | undefined = kind === "scene" ? cleanSceneGroup(typeof item.sceneGroup === "string" ? item.sceneGroup : "") || undefined : undefined;
            // 宠物兜底识别：模型漏标 species 时按名称/提示词判定，避免再套人形四视图
            const species: "human" | "animal" | undefined =
                kind === "character"
                    ? item.species === "animal" || item.species === "human"
                        ? item.species
                        : /cat|dog|kitten|puppy|pet|猫|狗|犬|宠物|兔|鸟|马|仓鼠/i.test(`${name} ${prompt}`)
                          ? "animal"
                          : "human"
                    : undefined;
            const tags = [
                item.subject ? `<Subject ${String(item.subject).trim()}>` : "",
                item.picture ? `<Picture ${String(item.picture).trim()}>` : "",
                item.audio ? `<Audio ${String(item.audio).trim()}>` : "",
            ].filter(Boolean).join(" / ");
            if (tags) mapping.push(`${tags} ${name}`);
            const found = entities.find((e) => e.name === name);
            if (found) {
                const changed = found.prompt !== prompt || found.species !== species;
                entities[entities.indexOf(found)] = {
                    ...found,
                    prompt,
                    promptLocked: true,
                    species,
                    sceneGroup,
                    sourceText: tags || found.sourceText,
                    // 描述或物种改过：旧图作废，等「4 资产生成」按新模板重出
                    ...(changed ? { coverImage: undefined, sheetVer: undefined, status: "idle" as const } : {}),
                    updatedAt: now,
                };
                updated++;
                if (changed) refreshed++;
            } else {
                entities.push({ id: nanoid(), kind, name, species, sceneGroup, sourceText: tags, prompt, promptLocked: true, fields: [], images: [], status: "idle", createdAt: now, updatedAt: now });
                added++;
            }
        }
        // 旧版同空间视角卡（沙发高台 / 茶几平视…）与「已在场景图里、却仍单建」的重复道具卡：重提资产时一并清掉
        const incoming = new Set(list.map((item) => String(item.name || "").trim()).filter(Boolean));
        const dropped = entities.filter((e) =>
            (e.kind === "scene" && isLegacyFramingCard(e.name) && !incoming.has(e.name)) ||
            (e.kind === "prop" && nameKey(e.name).length >= 2 && sceneText.includes(nameKey(e.name))),
        );
        const kept = dropped.length ? entities.filter((e) => !dropped.includes(e)) : entities;
        persist({ ...prev, entities: kept, sceneMasterId: undefined, sceneMasterIds: undefined });
        const lines = mapping.length ? `；编号对照：${mapping.join("；")}` : "";
        const dropNote = dropped.length ? `；已移除 ${dropped.length} 张重复/停用卡（${dropped.map((e) => e.name).join("、")}）——场景只保留每个空间一张全景母图，场景陈设不另建道具卡` : "";
        const dedupNote = dupIncoming ? `；已剔除与场景陈设重复的道具 ${dupIncoming} 项` : "";
        const refreshNote = refreshed ? `；其中 ${refreshed} 张描述已更新、旧图作废，点「4 资产生成」重出` : "";
        return `已写入设定卡 ${added + updated} 张（新建 ${added} / 更新 ${updated}）${lines}${dedupNote}${refreshNote}${dropNote}`;
    }, [persist]);

    // 导演助理流程：按设定卡提示词逐张调用当前出图工作流（跳过已有图，不覆盖既定资产）
    const handleGenerateDirectorAssets = useCallback(async (): Promise<string> => {
        const all = studioRef.current.entities;
        // 缺图、或主图是旧版设定模板出的（sheetVer 过期）都要重出；已按当前模板出好的才跳过
        const pending = all.filter((e) => (e.prompt || "").trim() && (!e.coverImage || e.sheetVer !== ENTITY_SHEET_VERSION || e.status !== "done"));
        if (!pending.length) return "没有待生成的设定卡（已全部出图或缺少提示词）";
        let done = 0;
        let failed = 0;
        let canceledName = "";
        for (const entity of pending) {
            await handleGenerate(entity);
            if (canceledRef.current.has(entity.id)) {
                canceledName = entity.name;
                break;
            }
            const after = studioRef.current.entities.find((e) => e.id === entity.id);
            if (after?.status === "done") done++;
            else failed++;
        }
        if (canceledName) return `资产生成已取消（取消于「${canceledName}」）：此前成功 ${done} 张，失败 ${failed} 张；剩余卡片未生成`;
        return `资产生成完成：成功 ${done} 张，失败 ${failed} 张；缺图与旧模板的图已重出，已是当前模板的卡跳过（单张重出请到「资产提取 · 生成」页签）`;
    }, [handleGenerate]);

    // SKILL 流程状态：一次落盘，所有页签共用同一份，切页/刷新不丢
    const patchDirectorFlow = useCallback((next: NonNullable<StudioData["directorFlow"]>) => {
        try {
            if (id) window.localStorage.setItem(`director-flow:${id}`, JSON.stringify(next));
        } catch {
            // 本地存储不可用时仍写入项目数据
        }
        persist({ ...studioRef.current, directorFlow: next });
    }, [id, persist]);

    // 把「5 格式编译」的分段结果按 ===== SEGMENT N ===== 灌进段列表，直接接送画布/直出
    const handleImportCompiledSegments = useCallback(() => {
        const compiled = studioRef.current.directorFlow?.outputs?.compile || "";
        const parts = compiled
            .split(/^=====\s*SEGMENT\s+\d+\s*=====$/m)
            .map((part) => part.trim())
            .filter(Boolean);
        if (!parts.length) {
            window.alert("还没有格式编译结果：先在「格式编译」页签执行「5 格式编译」。");
            return;
        }
        const prev = studioRef.current;
        if (prev.shots.length && !window.confirm(`将用编译出的 ${parts.length} 段替换当前 ${prev.shots.length} 段分镜，继续？`)) return;
        // 场景表：同一张场景卡的段归同一场；场景卡换了就是换场硬切（场次序号顺次编排）
        const sceneOrder = new Map<string, number>();
        let prevSceneId = "";
        const shots: StudioShot[] = parts.map((text, index) => {
            // 正文定义了几号主体就绑几张卡，顺序照正文号序；对不上任何主体时才退回场景卡兜底
            const ids = [...new Set(matchSubjects(text, prev.entities).filter(Boolean))];
            const scene = ids.length ? undefined : resolveSceneEntity({ text, entityNames: [] }, prev.entities);
            const entityIds = ids.length ? ids : scene ? [scene.id] : [];
            const sceneCard = entityIds
                .map((eid) => prev.entities.find((entity) => entity.id === eid))
                .find((entity) => entity?.kind === "scene");
            let cutKind: StudioShot["cutKind"];
            let sceneIndex = 1;
            if (index === 0) {
                cutKind = "cut";
            } else {
                // 段界自动判定：换场（换了场景卡）必硬切；同场则看编译稿 summary 前缀——续接段带 video continuation，硬切段不带
                cutKind = sceneCard && prevSceneId && sceneCard.id !== prevSceneId ? "cut" : compiledCutKind(text);
            }
            if (sceneCard) {
                if (!sceneOrder.has(sceneCard.id)) sceneOrder.set(sceneCard.id, sceneOrder.size + 1);
                sceneIndex = sceneOrder.get(sceneCard.id) || 1;
                prevSceneId = sceneCard.id;
            } else {
                sceneIndex = prevSceneId ? sceneOrder.get(prevSceneId) || 1 : 1;
            }
            return {
                id: nanoid(),
                no: `S${String(index + 1).padStart(2, "0")}`,
                duration: SEGMENT_OUTPUT_SECONDS,
                text,
                entityIds,
                entityNames: entityIds.map((eid) => prev.entities.find((entity) => entity.id === eid)?.name || "").filter(Boolean),
                sceneIndex,
                cutKind,
                status: "written",
            };
        });
        persist({ ...prev, shots });
        setTab("output");
        window.alert(`已导入 ${shots.length} 段到「送画布 · 生视频」：选中任意段即可「送画布」或「直出视频（本段）」。`);
    }, [persist]);

    // 外部已跑通提示词导入：按【挂图】锁槽位，保住正文与续接/硬切一键可用
    const handleImportPromptFile = useCallback((parsed: ParsedPromptFile, assets: PromptAssetBundle) => {
        const prev = studioRef.current;
        const fileNames = collectPromptFiles(parsed).pictures;
        const now = new Date().toISOString();
        const cardsByFile = new Map<string, StudioEntity>();
        for (const file of fileNames) {
            const key = assets.images[file];
            if (!key) continue;
            const stem = file.replace(/\.[^.]+$/, "");
            const kind: StudioEntityKind = /^SC_/i.test(stem) ? "scene" : /^PR_/i.test(stem) ? "prop" : "character";
            const name = PROMPT_ASSET_NAMES[stem] || stem;
            cardsByFile.set(file, {
                id: nanoid(),
                kind,
                name,
                aliases: [file, stem],
                sourceText: "",
                prompt: "",
                fields: [],
                coverImage: key,
                status: "done",
                sheetVer: ENTITY_SHEET_VERSION,
                images: [],
                createdAt: now,
                updatedAt: now,
            });
        }
        const entities = [...cardsByFile.values()];
        let sceneIndex = 0;
        const shots: StudioShot[] = parsed.segments.map((seg, index) => {
            if (seg.cutKind === "cut") sceneIndex += 1;
            const cardIdsBySlot = seg.pictures.map((pic) => cardsByFile.get(pic.file)?.id || "");
            const audioOwner = new Map<number, number>();
            for (const match of seg.text.matchAll(/^<Audio\s+(\d+)> is the voice-timbre reference for <Subject\s+(\d+)> \(S\d+\)/gm)) {
                audioOwner.set(Number(match[1]), Number(match[2]));
            }
            const voiceKeys = seg.pictures.map((pic) => {
                const audioNo = [...audioOwner.entries()].find(([, subjectNo]) => subjectNo === pic.no)?.[0];
                const file = audioNo ? seg.audios.find((item) => item.no === audioNo)?.file : undefined;
                return file ? assets.audios[file] : undefined;
            });
            const entityIds = [...new Set(cardIdsBySlot.filter(Boolean))];
            return {
                id: nanoid(),
                no: `S${String(index + 1).padStart(2, "0")}`,
                duration: seg.duration,
                text: seg.text,
                title: `${seg.no} ${seg.title}`,
                entityIds,
                entityNames: entityIds.map((eid) => entities.find((entity) => entity.id === eid)?.name || "").filter(Boolean),
                sceneIndex,
                cutKind: seg.cutKind,
                cardIdsBySlot,
                voiceKeys,
                preservePrompt: true,
                status: "written",
            };
        });
        if ((prev.shots.length || prev.entities.length) && !window.confirm(`将用导入的 ${shots.length} 段、${entities.length} 张设定卡替换当前 ${prev.shots.length} 段、${prev.entities.length} 张卡，继续？`)) return;
        persist({ ...prev, entities, shots });
        setImportOpen(false);
        setTab("output");
        const missing = assets.missing.length ? `；缺 ${assets.missing.length} 个文件：${assets.missing.slice(0, 4).join("、")}` : "";
        window.alert(`已导入 ${shots.length} 段、${entities.length} 张资产卡（续接 ${shots.filter((s) => s.cutKind === "continue").length} 段 / 硬切 ${shots.filter((s) => s.cutKind === "cut").length} 段）${missing}`);
    }, [persist]);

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

    // 配音：按角色卡上的音色提示词生成台词语音，生成后直接绑到角色卡并试听
    const handleGenerateVoice = useCallback((entity: StudioEntity) => {
        const voice = entity.fields.find((field) => String(field.label || "").trim() === "音色")?.value?.trim() || "";
        setVoiceDraft({ entity, line: "", instruction: voice, error: "", busy: false });
    }, []);

    const submitVoiceDraft = useCallback(async () => {
        if (!voiceDraft || voiceDraft.busy) return;
        const text = voiceDraft.line.trim();
        if (!text) {
            setVoiceDraft({ ...voiceDraft, error: "台词不能为空。" });
            return;
        }
        setVoiceDraft({ ...voiceDraft, busy: true, error: "" });
        try {
            const blob = await requestMossTtsAudio(text, voiceDraft.instruction.trim() || "自然清晰的中文人声", config.audioFormat);
            const name = `${voiceDraft.entity.name}_配音`;
            const uploaded = await uploadMediaFile(blob, "audio");
            patchEntity(voiceDraft.entity.id, { voiceKey: uploaded.storageKey, voiceName: name });
            const url = await resolveMediaUrl(uploaded.storageKey);
            setVoiceDraft(null);
            if (url) {
                if (audioRef.current) audioRef.current.pause();
                const audio = new Audio(url);
                audioRef.current = audio;
                void audio.play().catch(() => window.alert("配音已生成并绑定到角色卡，但浏览器暂时播不了，可点卡片试听。"));
            }
        } catch (error) {
            setVoiceDraft((prev) => prev ? { ...prev, busy: false, error: error instanceof Error ? error.message : "配音生成失败" } : null);
        }
    }, [voiceDraft, config.audioFormat, patchEntity]);

    // 送画布：本段正文 + 本段参考图 → 右侧铺一组节点，视频节点可直接改参数跑
    const handleSendToCanvas = useCallback(
        async (shot: StudioShot) => {
            const current = useCanvasStore.getState().projects.find((item) => item.id === id);
            if (!current) throw new Error("项目没找到，回画布列表重进一次。");
            const list = studioRef.current.shots;
            const at = list.findIndex((item) => item.id === shot.id);
            const prev = at > 0 ? list[at - 1] : null;
            const cut = boardCutKind(shot.board) ?? shot.cutKind ?? null;
            const result = await sendShotToCanvas({
                nodes: current.nodes,
                connections: current.connections,
                shot,
                entities: studioRef.current.entities,
                text: shot.text,
                videoModel: config.videoModel,
                // 段长就是 10.125 秒：送出去的节点必须同长，否则末帧对不上、latent 接上去也是跳的
                seconds: String(SEGMENT_OUTPUT_SECONDS),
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

    /** 提取设定：走新 SKILL 的「3 资产提取」步骤，把资产清单写入设定卡 */
    const handleExtract = useCallback(async () => {
        const script = studioRef.current.script;
        if (!script.trim() || extracting) return;
        setExtracting(true);
        setExtractNote('');
        setExtractStream('');
        try {
            const manifest = await loadDirectorManifest();
            const step = manifest.steps.find((item) => item.mode === "assets");
            if (!step) throw new Error("清单里没有资产提取步骤");
            const preset = manifest.presets.find((item) => item.id === "general") || manifest.presets[0];
            const text = await runDirectorStep(config, manifest, step, preset, script, (delta) => setExtractStream(delta.slice(-400)));
            setExtractNote(handleApplyDirectorAssets(text));
            setTab("entities");
        } catch (error) {
            setExtractNote(error instanceof Error ? error.message : "提取失败");
        } finally {
            setExtracting(false);
            setExtractStream("");
        }
    }, [config, extracting, handleApplyDirectorAssets]);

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

    const directorPane = (steps: string[], opts?: { showPresets?: boolean; height?: number | string; onImportSegments?: () => void; singleBox?: boolean; hideInput?: boolean; roster?: string }) => (
        <StudioDirectorFlow
            config={config}
            theme={theme}
            script={studio.script}
            flowState={studio.directorFlow}
            onFlowState={patchDirectorFlow}
            steps={steps}
            showPresets={opts?.showPresets}
            height={opts?.height}
            singleBox={opts?.singleBox}
            hideInput={opts?.hideInput}
            roster={opts?.roster}
            onImportSegments={opts?.onImportSegments}
            onApplyScript={(text) => {
                const prev = studioRef.current;
                const directorFlow = prev.directorFlow && prev.directorFlow.input !== undefined ? { ...prev.directorFlow, input: undefined } : prev.directorFlow;
                persist({ ...prev, script: text, scenes: splitScenes(text, skill), directorFlow });
            }}
            onApplyAssets={handleApplyDirectorAssets}
            onGenerateAssets={handleGenerateDirectorAssets}
        />
    );

    const storyboard = (stage: "shots" | "output", hideLegacyShotsTools = false) => (
        <StudioStoryboard
            stage={stage}
            hideLegacyShotsTools={hideLegacyShotsTools}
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
    );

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
                    <button
                        type="button"
                        data-testid="studio-import-prompts"
                        onClick={() => setImportOpen(true)}
                        style={{ ...buttonBase, padding: "0 10px", borderColor: "#34d399", color: "#34d399", flex: "none" }}
                        title="导入已跑通的 H3 六段式提示词 TXT，并按【挂图】自动挂本机资产图"
                    >
                        导入提示词
                    </button>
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
                            patchEntity(target.id, { coverImage: uploaded.storageKey, status: "done", sheetVer: ENTITY_SHEET_VERSION, error: undefined });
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
                            <div style={{ fontSize: 12, color: theme.node.faint, lineHeight: 1.6 }}>还没有场次。导入或粘贴剧本后自动切分。</div>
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
                            <button
                                type="button"
                                onClick={handleExtract}
                                disabled={extracting}
                                style={{ height: 32, padding: "0 14px", borderRadius: 8, border: "none", background: extracting ? theme.node.fill : theme.node.activeStroke, color: extracting ? theme.node.muted : theme.node.panel, fontSize: 13, cursor: extracting ? "default" : "pointer" }}
                            >
                                {extracting ? "提取中…" : "提取设定（人物/场景/道具）"}
                            </button>
                            <span style={{ fontSize: 11, color: theme.node.faint, marginLeft: "auto" }}>{studio.script.length} 字 · 自动保存</span>
                        </div>

                        <div style={{ flex: "none", borderBottom: border, overflow: "hidden" }}>
                            {directorPane(["script", "review", "direct"], { showPresets: true, singleBox: true, height: "auto" })}
                        </div>
                        <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: 16, gap: 10 }}>
                            <textarea
                                id="studio-script-input"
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

            {tab === "entities" ? (
                <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
                    <div style={{ height: 260, flex: "none", borderBottom: border, overflow: "hidden" }}>
                        {directorPane(["assets", "generate"], { height: "auto", hideInput: true })}
                    </div>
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
                                    <StudioEntityCard key={entity.id} entity={entity} theme={theme} onGenerate={handleGenerate} onCancel={handleCancelGenerate} onEdit={setEditing} onDelete={handleDelete} onUploadCover={handleUploadCover} onPreview={(url, name) => setPreview({ url, name })} onSetVoice={handleSetVoice} onUploadVoice={handleUploadVoice} onGenerateVoice={handleGenerateVoice} onPlayVoice={handlePlayVoice} />
                                ))}
                            </div>
                        ) : (
                            <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, color: theme.node.faint, fontSize: 13 }}>
                                <span>还没有设定卡</span>
                                <span style={{ fontSize: 12 }}>点上方「3 资产提取」按 SKILL 模板生成设定卡清单，再点「4 资产生成」逐张出图；也可在这里手动新建</span>
                            </div>
                        )}
                    </div>
                </div>
            ) : null}

            {tab === "shots" ? (
                <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
                    <div style={{ height: 260, flex: "none", borderBottom: border, overflow: "hidden" }}>
                        {directorPane(["compile"], { showPresets: true, height: "auto", hideInput: true, roster: assetRosterText(studio.entities), onImportSegments: handleImportCompiledSegments })}
                    </div>
                    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>{storyboard("shots", true)}</div>
                </div>
            ) : null}

            {tab === "gate" ? directorPane(["gate"]) : null}

            {tab === "output" ? (
                <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0 }}>
                    {studio.directorFlow?.outputs?.compile ? (
                        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 14px", borderBottom: border, flex: "none", fontSize: 12, color: theme.node.muted }}>
                            <span>格式编译结果已就绪，导入分段后即可逐段送画布或直出视频</span>
                            <button type="button" onClick={handleImportCompiledSegments} style={{ ...buttonBase, borderColor: "#34d399", color: "#34d399" }}>
                                导入编译结果到段
                            </button>
                        </div>
                    ) : null}
                    <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>{storyboard("output", true)}</div>
                </div>
            ) : null}

            <StudioEntityEditor entity={editing} theme={theme} style={studio.style} look={studio.directorLook} onClose={() => setEditing(null)} onGenerate={handleGenerate} onPatch={patchEntity} />

            {importOpen ? (
                <StudioPromptImport theme={theme} onClose={() => setImportOpen(false)} onImport={handleImportPromptFile} />
            ) : null}

            {voiceDraft ? (
                <div
                    onClick={() => !voiceDraft.busy && setVoiceDraft(null)}
                    style={{ position: "fixed", inset: 0, zIndex: 75, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}
                >
                    <div
                        onClick={(event) => event.stopPropagation()}
                        style={{ width: 440, maxWidth: "100%", padding: 20, borderRadius: 12, border: `1px solid ${theme.node.stroke}`, background: theme.node.panel, color: theme.node.text, display: "flex", flexDirection: "column", gap: 12 }}
                    >
                        <div style={{ fontSize: 14, fontWeight: 600 }}>给「{voiceDraft.entity.name}」生成配音</div>
                        <label style={{ fontSize: 12, color: theme.node.muted, display: "flex", flexDirection: "column", gap: 6 }}>
                            台词（角色要念的内容）
                            <textarea
                                value={voiceDraft.line}
                                onChange={(event) => setVoiceDraft({ ...voiceDraft, line: event.target.value, error: "" })}
                                placeholder="例如：妈妈，我在这儿呢。"
                                rows={3}
                                style={{ width: "100%", resize: "vertical", padding: 10, borderRadius: 8, border: `1px solid ${theme.node.stroke}`, background: theme.node.fill, color: theme.node.text, fontSize: 13, outline: "none", fontFamily: "inherit" }}
                            />
                        </label>
                        <label style={{ fontSize: 12, color: theme.node.muted, display: "flex", flexDirection: "column", gap: 6 }}>
                            音色提示词（决定声音像谁，不是台词）
                            <input
                                type="text"
                                value={voiceDraft.instruction}
                                onChange={(event) => setVoiceDraft({ ...voiceDraft, instruction: event.target.value, error: "" })}
                                placeholder="例如：3岁男童，童声，稚嫩清脆，音区高"
                                style={{ width: "100%", height: 34, padding: "0 10px", borderRadius: 8, border: `1px solid ${theme.node.stroke}`, background: theme.node.fill, color: theme.node.text, fontSize: 13, outline: "none" }}
                            />
                        </label>
                        {voiceDraft.error ? <div style={{ fontSize: 12, color: "#f87171" }}>{voiceDraft.error}</div> : null}
                        <div style={{ fontSize: 11, color: theme.node.faint, lineHeight: 1.5 }}>
                            音色提示词已自动带入角色卡的 🎙 字段，可直接修改；留空则用「自然清晰的中文人声」。首次生成需加载本地模型约 20 秒。
                        </div>
                        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
                            <button type="button" disabled={voiceDraft.busy} onClick={() => setVoiceDraft(null)} style={{ height: 32, padding: "0 14px", borderRadius: 8, border: `1px solid ${theme.node.stroke}`, background: "transparent", color: theme.node.text, fontSize: 13, cursor: "pointer" }}>取消</button>
                            <button type="button" disabled={voiceDraft.busy} onClick={submitVoiceDraft} style={{ height: 32, padding: "0 16px", borderRadius: 8, border: "none", background: theme.node.activeStroke, color: theme.node.panel, fontSize: 13, cursor: voiceDraft.busy ? "default" : "pointer" }}>{voiceDraft.busy ? "生成中…" : "生成配音"}</button>
                        </div>
                    </div>
                </div>
            ) : null}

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
