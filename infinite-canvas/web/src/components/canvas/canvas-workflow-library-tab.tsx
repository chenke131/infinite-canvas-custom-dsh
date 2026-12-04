import { useCallback, useEffect, useMemo, useState } from "react";
import { App, Checkbox, Empty, Input, Modal, Spin } from "antd";
import { Check, ChevronDown, ChevronRight, Image as ImageIcon, Loader2, Pencil, Plus, RefreshCw, Search, Sparkles, Star, Trash2, Upload, Video } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { fetchFreeWorkflowSources, fetchFreeWorkflows, importFreeWorkflow, promoteFreeWorkflow, renameFreeWorkflow, deleteFreeWorkflow, type FreeWorkflowSource, type FreeWorkflowSummary } from "@/services/api/free-workflow";
import { useEffectiveConfig } from "@/stores/use-config-store";

type Props = {
    theme: CanvasTheme;
    onAdd?: (workflow: FreeWorkflowSummary) => void;
};

type Bucket = "image" | "video" | "tool";

const BUCKET_ORDER: Bucket[] = ["image", "video", "tool"];

function bucketOf(item: FreeWorkflowSummary): Bucket {
    if (item.outputType === "video") return "video";
    if (item.outputType === "image") return "image";
    return "tool";
}

function BucketIcon({ bucket, className }: { bucket: Bucket; className?: string }) {
    if (bucket === "video") return <Video className={className} />;
    if (bucket === "image") return <ImageIcon className={className} />;
    return <Sparkles className={className} />;
}

export function CanvasWorkflowLibraryTab({ theme, onAdd }: Props) {
    const { t } = useTranslation();
    const { message, modal } = App.useApp();
    const config = useEffectiveConfig();

    const [items, setItems] = useState<FreeWorkflowSummary[]>([]);
    const [sources, setSources] = useState<FreeWorkflowSource[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [keyword, setKeyword] = useState("");
    const [collapsed, setCollapsed] = useState<Bucket[]>([]);
    const [deletingId, setDeletingId] = useState("");
    const [promotingId, setPromotingId] = useState("");
    const [editingId, setEditingId] = useState("");
    const [nameDraft, setNameDraft] = useState("");

    const [importOpen, setImportOpen] = useState(false);
    const [importKeyword, setImportKeyword] = useState("");
    const [picked, setPicked] = useState<string[]>([]);
    const [importing, setImporting] = useState(false);
    const [importDone, setImportDone] = useState(0);
    const [importTotal, setImportTotal] = useState(0);

    const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const [list, src] = await Promise.all([fetchFreeWorkflows(config, false), fetchFreeWorkflowSources(config).catch(() => [] as FreeWorkflowSource[])]);
            setItems(list);
            setSources(src);
        } catch (reason) {
            setError(reason instanceof Error ? reason.message : t("canvas.workflowLibrary.loadFailed"));
        } finally {
            setLoading(false);
        }
    }, [config, t]);

    useEffect(() => {
        void load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [config.baseUrl]);

    const groups = useMemo(() => {
        const needle = keyword.trim().toLowerCase();
        const filtered = needle ? items.filter((item) => item.name.toLowerCase().includes(needle) || item.sourceRel.toLowerCase().includes(needle)) : items;
        return BUCKET_ORDER.map((bucket) => ({ bucket, list: filtered.filter((item) => bucketOf(item) === bucket) })).filter((group) => group.list.length > 0);
    }, [items, keyword]);

    const importedRels = useMemo(() => new Set(items.map((item) => item.sourceRel)), [items]);

    const importCandidates = useMemo(() => {
        const needle = importKeyword.trim().toLowerCase();
        return sources.filter((source) => (needle ? source.name.toLowerCase().includes(needle) : true));
    }, [sources, importKeyword]);

    const toggleBucket = (bucket: Bucket) => setCollapsed((current) => (current.includes(bucket) ? current.filter((item) => item !== bucket) : [...current, bucket]));

    const startRename = (item: FreeWorkflowSummary) => {
        setEditingId(item.id);
        setNameDraft(item.name);
    };

    const commitRename = async (item: FreeWorkflowSummary) => {
        const name = nameDraft.replace(/\s+/g, " ").trim();
        if (!name || name === item.name) {
            setEditingId("");
            return;
        }
        try {
            const updated = await renameFreeWorkflow(config, item.id, name);
            setItems((current) => current.map((entry) => (entry.id === item.id ? { ...entry, name: updated.name } : entry)));
            setEditingId("");
        } catch (reason) {
            message.error(reason instanceof Error ? reason.message : t("canvas.sidePanel.freeCardRenameFailed"));
        }
    };

    const remove = async (item: FreeWorkflowSummary) => {        setDeletingId(item.id);
        try {
            await deleteFreeWorkflow(config, item.id);
            setItems((current) => current.filter((entry) => entry.id !== item.id));
            message.success(t("canvas.sidePanel.freeCardDeleted", { name: item.name }));
        } catch (reason) {
            message.error(reason instanceof Error ? reason.message : t("canvas.sidePanel.freeCardDeleteFailed"));
        } finally {
            setDeletingId("");
        }
    };

    // 把这张工作流注册成卡片模型，之后新建卡片时能在模型下拉里直接选。
    const promote = async (item: FreeWorkflowSummary) => {
        if (item.outputType !== "image") {
            message.warning(t("canvas.workflowLibrary.promoteImageOnly"));
            return;
        }
        setPromotingId(item.id);
        try {
            const model = await promoteFreeWorkflow(config, item.id, item.name);
            message.success(t("canvas.workflowLibrary.promoted", { name: model.label }));
        } catch (reason) {
            message.error(reason instanceof Error ? reason.message : t("canvas.workflowLibrary.promoteFailed"));
        } finally {
            setPromotingId("");
        }
    };

    const runImport = async () => {
        if (!picked.length || importing) return;
        setImporting(true);
        setImportTotal(picked.length);
        setImportDone(0);
        const failed: string[] = [];
        for (const relative of picked) {
            try {
                const created = await importFreeWorkflow(config, relative);
                setItems((current) => [created, ...current]);
            } catch {
                failed.push(relative.replace(/\.json$/i, ""));
            }
            setImportDone((value) => value + 1);
        }
        setImporting(false);
        setPicked([]);
        void load();
        if (failed.length) {
            message.warning(t("canvas.workflowLibrary.importPartial", { ok: picked.length - failed.length, failed: failed.length }));
        } else {
            message.success(t("canvas.workflowLibrary.importSuccess", { count: picked.length }));
            setImportOpen(false);
        }
    };

    const openImport = () => {
        setImportOpen(true);
        setImportKeyword("");
        setPicked([]);
        setImportDone(0);
        setImportTotal(0);
    };

    const renderRow = (item: FreeWorkflowSummary, bucket: Bucket) => {
        const editing = editingId === item.id;
        return (
            <div key={item.id} className="group flex items-center gap-2 rounded-lg px-1.5 py-1.5 transition hover:bg-black/5 dark:hover:bg-white/5">
                <span className="grid size-7 shrink-0 place-items-center rounded-md" style={{ background: theme.node.panel }}>
                    <BucketIcon bucket={bucket} className="size-3.5 opacity-65" />
                </span>
                {editing ? (
                    <Input
                        autoFocus
                        size="small"
                        value={nameDraft}
                        maxLength={80}
                        className="h-7 min-w-0 flex-1 text-sm"
                        onChange={(event) => setNameDraft(event.target.value)}
                        onPressEnter={() => void commitRename(item)}
                        onBlur={() => void commitRename(item)}
                        onKeyDown={(event) => {
                            if (event.key === "Escape") setEditingId("");
                        }}
                    />
                ) : (
                    <button type="button" className="min-w-0 flex-1 text-left" title={item.sourceRel} onClick={() => onAdd?.(item)} disabled={!onAdd}>
                        <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium leading-5">{item.name}</span>
                            {item.sourceChanged ? <span className="size-1.5 shrink-0 rounded-full bg-amber-500" /> : null}
                        </div>
                    </button>
                )}
                {!editing ? (
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
                        <button
                            type="button"
                            className="grid size-6 place-items-center rounded opacity-55 hover:bg-amber-500/15 hover:text-amber-500 hover:opacity-100"
                            title={t("canvas.workflowLibrary.promote")}
                            disabled={promotingId === item.id}
                            onClick={() => void promote(item)}
                        >
                            {promotingId === item.id ? <Loader2 className="size-3 animate-spin" /> : <Star className="size-3" />}
                        </button>
                        <button type="button" className="grid size-6 place-items-center rounded opacity-55 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10" title={t("canvas.sidePanel.renameFreeCard")} onClick={() => startRename(item)}>
                            <Pencil className="size-3" />
                        </button>
                        <button
                            type="button"
                            className="grid size-6 place-items-center rounded opacity-55 hover:bg-red-500/10 hover:text-red-500 hover:opacity-100"
                            title={t("canvas.sidePanel.deleteFreeCard")}
                            disabled={deletingId === item.id}
                            onClick={() => {
                                modal.confirm({
                                    title: t("canvas.sidePanel.deleteFreeCardTitle", { name: item.name }),
                                    content: t("canvas.sidePanel.deleteFreeCardDescription"),
                                    okText: t("common.delete"),
                                    cancelText: t("common.cancel"),
                                    okButtonProps: { danger: true },
                                    onOk: () => remove(item),
                                });
                            }}
                        >
                            <Trash2 className="size-3" />
                        </button>
                        <button type="button" className="grid size-6 place-items-center rounded opacity-70 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/10" style={{ color: theme.toolbar.activeText }} title={t("canvas.sidePanel.addFreeCard")} onClick={() => onAdd?.(item)}>
                            <Plus className="size-3.5" />
                        </button>
                    </div>
                ) : null}
            </div>
        );
    };

    return (
        <div className="flex h-full flex-col">
            <div className="flex items-center gap-1.5 px-2.5 pb-2 pt-1">
                <Input
                    allowClear
                    size="small"
                    prefix={<Search className="size-3.5 opacity-45" />}
                    placeholder={t("canvas.workflowLibrary.search")}
                    value={keyword}
                    onChange={(event) => setKeyword(event.target.value)}
                    className="h-7 min-w-0 flex-1 text-xs"
                />
                <button type="button" className="grid size-7 shrink-0 place-items-center rounded-md opacity-55 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10" title={t("canvas.workflowLibrary.refresh")} onClick={() => void load()}>
                    <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
                </button>
                <button
                    type="button"
                    className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition hover:brightness-110"
                    style={{ background: theme.toolbar.activeBg, color: theme.toolbar.activeText }}
                    title={t("canvas.workflowLibrary.import")}
                    onClick={openImport}
                >
                    <Upload className="size-3.5" />
                    {t("canvas.workflowLibrary.import")}
                </button>
            </div>

            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
                {loading ? (
                    <div className="grid h-28 place-items-center">
                        <Spin size="small" />
                    </div>
                ) : error ? (
                    <div className="grid h-28 place-items-center px-4 text-center text-xs opacity-60">{error}</div>
                ) : groups.length ? (
                    <div className="space-y-1.5">
                        {groups.map(({ bucket, list }) => {
                            const isCollapsed = collapsed.includes(bucket);
                            return (
                                <div key={bucket}>
                                    <button type="button" className="flex w-full items-center gap-1 rounded-md px-1.5 py-1 text-left" onClick={() => toggleBucket(bucket)}>
                                        {isCollapsed ? <ChevronRight className="size-3 opacity-45" /> : <ChevronDown className="size-3 opacity-45" />}
                                        <span className="text-[11px] font-semibold tracking-wide opacity-60">{t(`canvas.workflowLibrary.bucket.${bucket}`)}</span>
                                        <span className="text-[11px] opacity-35">{list.length}</span>
                                    </button>
                                    {isCollapsed ? null : <div className="space-y-0.5">{list.map((item) => renderRow(item, bucket))}</div>}
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span className="text-xs opacity-55">{keyword ? t("canvas.workflowLibrary.noMatch") : t("canvas.workflowLibrary.empty")}</span>}>
                        <button type="button" className="rounded-md border px-3 py-1 text-xs opacity-80 transition hover:opacity-100" style={{ borderColor: theme.node.stroke }} onClick={openImport}>
                            {t("canvas.workflowLibrary.import")}
                        </button>
                    </Empty>
                )}
            </div>

            <Modal
                open={importOpen}
                title={t("canvas.workflowLibrary.importTitle")}
                width={560}
                footer={null}
                onCancel={() => {
                    if (!importing) setImportOpen(false);
                }}
                destroyOnHidden
            >
                <div className="mb-2 flex items-center gap-2">
                    <Input allowClear size="small" prefix={<Search className="size-3.5 opacity-45" />} placeholder={t("canvas.workflowLibrary.searchFile")} value={importKeyword} onChange={(event) => setImportKeyword(event.target.value)} className="h-8 text-xs" />
                    <button
                        type="button"
                        className="shrink-0 text-xs underline-offset-2 hover:underline"
                        onClick={() => {
                            const selectable = importCandidates.filter((source) => !importedRels.has(source.relative));
                            setPicked((current) => (current.length === selectable.length ? [] : selectable.map((source) => source.relative)));
                        }}
                    >
                        {t("canvas.workflowLibrary.selectAll")}
                    </button>
                </div>
                <div className="thin-scrollbar max-h-[46vh] min-h-[220px] overflow-y-auto rounded-lg border" style={{ borderColor: theme.node.stroke }}>
                    {importCandidates.length ? (
                        importCandidates.map((source) => {
                            const already = importedRels.has(source.relative);
                            const checked = picked.includes(source.relative);
                            return (
                                <label key={source.id} className={`flex items-center gap-2 border-b px-2.5 py-2 last:border-b-0 ${already ? "opacity-45" : "cursor-pointer"}`} style={{ borderColor: theme.node.stroke }}>
                                    <Checkbox
                                        checked={already || checked}
                                        disabled={already || importing}
                                        onChange={(event) =>
                                            setPicked((current) => (event.target.checked ? [...current, source.relative] : current.filter((item) => item !== source.relative)))
                                        }
                                    />
                                    <span className="min-w-0 flex-1 truncate text-[13px]">{source.name}</span>
                                    {source.folder ? <span className="shrink-0 text-[10px] opacity-45">{source.folder}</span> : null}
                                    {already ? <span className="shrink-0 rounded bg-black/5 px-1.5 py-0.5 text-[10px] opacity-70 dark:bg-white/10">{t("canvas.workflowLibrary.imported")}</span> : null}
                                </label>
                            );
                        })
                    ) : (
                        <div className="grid h-[220px] place-items-center text-xs opacity-55">{t("canvas.workflowLibrary.noSources")}</div>
                    )}
                </div>
                <div className="mt-3 flex items-center justify-between">
                    <span className="text-xs opacity-55">
                        {importing ? `${t("canvas.workflowLibrary.importing")} ${importDone}/${importTotal}` : t("canvas.workflowLibrary.sourceHint", { count: sources.length })}
                    </span>
                    <div className="flex items-center gap-2">
                        <button type="button" className="rounded-md border px-3 py-1.5 text-xs" style={{ borderColor: theme.node.stroke }} onClick={() => setImportOpen(false)} disabled={importing}>
                            {t("common.cancel")}
                        </button>
                        <button
                            type="button"
                            className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                            style={{ background: theme.toolbar.activeBg, color: theme.toolbar.activeText }}
                            disabled={!picked.length || importing}
                            onClick={() => void runImport()}
                        >
                            {importing ? <Loader2 className="size-3.5 animate-spin" /> : picked.length ? <Check className="size-3.5" /> : null}
                            {t("canvas.workflowLibrary.importCount", { count: picked.length })}
                        </button>
                    </div>
                </div>
            </Modal>
        </div>
    );
}
