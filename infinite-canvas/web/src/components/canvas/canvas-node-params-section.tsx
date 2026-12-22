import { useEffect, useMemo, useState } from "react";
import { InputNumber, Select, Switch } from "antd";
import { ChevronDown, RotateCcw, Search } from "lucide-react";

import { fetchModelSchemas, schemaForModel, type NodeParameter } from "@/services/api/model-params";
import type { AiConfig } from "@/stores/use-config-store";

type ThemeLike = {
    node: { text: string; muted: string };
    toolbar?: { panel?: string; border?: string };
};

/**
 * 卡片上的“节点参数”。
 * - 「常用」：网关 registry 里人工挑过的旋钮（steps/cfg/采样器…）。
 * - 「全部节点」：工作流里每个节点能直接改的原始输入，key 形如 "175.steps"，
 *   覆盖范围包括音频上下文、Motion Context、注意力分块等没有专门 UI 的节点。
 * 改动写回卡片 metadata.params，随生成请求发给网关，最终落到对应节点输入上。
 */
export function CanvasNodeParamsSection({
    config,
    values,
    onChange,
    theme,
    className = "",
}: {
    config: AiConfig;
    values?: Record<string, unknown>;
    onChange?: (patch: Record<string, unknown>) => void;
    theme: ThemeLike;
    className?: string;
}) {
    const [curated, setCurated] = useState<NodeParameter[]>([]);
    const [nodes, setNodes] = useState<NodeParameter[]>([]);
    const [curatedOpen, setCuratedOpen] = useState(true);
    const [nodesOpen, setNodesOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

    useEffect(() => {
        let alive = true;
        fetchModelSchemas(config).then((schemas) => {
            if (!alive) return;
            setCurated(schemaForModel(schemas.parameters, config.model) || []);
            setNodes(schemaForModel(schemas.nodeParameters, config.model) || []);
        });
        return () => {
            alive = false;
        };
    }, [config.baseUrl, config.model, config.apiKey]);

    const params = values || {};
    const patch = (key: string, value: unknown) => onChange?.({ [key]: value });

    const groups = useMemo(() => {
        const keyword = query.trim().toLowerCase();
        const buckets = new Map<string, NodeParameter[]>();
        for (const parameter of nodes) {
            if (keyword) {
                const haystack = `${parameter.group || ""} ${parameter.key} ${parameter.label || ""}`.toLowerCase();
                if (!haystack.includes(keyword)) continue;
            }
            const group = parameter.group || "其他节点";
            const list = buckets.get(group);
            if (list) list.push(parameter);
            else buckets.set(group, [parameter]);
        }
        return [...buckets.entries()];
    }, [nodes, query]);

    // 带 section 的常用参数（例如镜头衔接）提到最上面单独成块，其余仍是普通「常用参数」。
    const plainCurated = useMemo(() => curated.filter((parameter) => !parameter.section), [curated]);
    const quickSections = useMemo(() => {
        const buckets = new Map<string, NodeParameter[]>();
        for (const parameter of curated) {
            if (!parameter.section) continue;
            const list = buckets.get(parameter.section);
            if (list) list.push(parameter);
            else buckets.set(parameter.section, [parameter]);
        }
        return [...buckets.entries()];
    }, [curated]);
    const plainDirty = plainCurated.some((parameter) => parameter.key in params);
    const nodesDirty = nodes.some((parameter) => parameter.key in params);

    if (!onChange) return null;
    if (!curated.length && !nodes.length) return null;

    const resetKeys = (list: NodeParameter[]) => {
        const reset: Record<string, unknown> = {};
        for (const parameter of list) if (parameter.key in params) reset[parameter.key] = undefined;
        if (Object.keys(reset).length) onChange(reset);
    };

    const renderRow = (parameter: NodeParameter, label: string, title?: string) => {
        const value = parameter.key in params ? params[parameter.key] : parameter.default;
        return (
            <div key={parameter.key} className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs" style={{ color: theme.node.text }} title={title || parameter.description || label}>
                    {label}
                </span>
                <div className="shrink-0">
                    {parameter.type === "select" ? (
                        <Select
                            size="small"
                            showSearch
                            optionFilterProp="label"
                            popupMatchSelectWidth={240}
                            style={{ width: 124 }}
                            value={value === undefined || value === null ? undefined : String(value)}
                            options={(parameter.options || []).map((option) => ({ value: option, label: option }))}
                            onChange={(next) => patch(parameter.key, next)}
                        />
                    ) : parameter.type === "boolean" ? (
                        <Switch size="small" checked={Boolean(value)} onChange={(next) => patch(parameter.key, next)} />
                    ) : parameter.type === "number" ? (
                        <InputNumber
                            size="small"
                            style={{ width: 124 }}
                            min={parameter.min}
                            max={parameter.max}
                            step={parameter.step ?? 1}
                            value={value === undefined || value === null ? undefined : Number(value)}
                            onChange={(next) => patch(parameter.key, next === null ? undefined : next)}
                        />
                    ) : (
                        <input
                            className="w-[124px] rounded border px-2 py-1 text-xs"
                            style={{ borderColor: theme.toolbar?.border || "rgba(0,0,0,.12)", background: "transparent", color: theme.node.text }}
                            value={value === undefined || value === null ? "" : String(value)}
                            onChange={(event) => patch(parameter.key, event.target.value)}
                        />
                    )}
                </div>
            </div>
        );
    };

    const headerButton = (label: string, hint: string, open: boolean, toggle: () => void) => (
        <button type="button" className="flex items-center gap-1.5 text-xs font-medium" style={{ color: theme.node.muted }} onClick={toggle}>
            <ChevronDown size={12} style={{ transform: open ? "none" : "rotate(-90deg)", transition: "transform .15s" }} />
            <span>{label}</span>
            <span className="text-[10px] opacity-70">{hint}</span>
        </button>
    );

    return (
        <div className={`space-y-3 ${className}`}>
            {quickSections.map(([section, list]) => {
                // 同一 section 内再按节点分组，顺序沿用 registry 里的排列（Load → Save）。
                const buckets = new Map<string, NodeParameter[]>();
                for (const parameter of list) {
                    const group = parameter.group || section;
                    const bucket = buckets.get(group);
                    if (bucket) bucket.push(parameter);
                    else buckets.set(group, [parameter]);
                }
                return (
                    <div key={section} className="space-y-2 rounded-md border p-2.5" style={{ borderColor: theme.toolbar?.border || "rgba(0,0,0,.12)", background: "rgba(127,127,127,.06)" }}>
                        <div className="flex items-center justify-between">
                            <span className="text-xs font-medium" style={{ color: theme.node.text }}>
                                {section} <span className="text-[10px] font-normal opacity-60">{list.length} 项</span>
                            </span>
                            {list.some((parameter) => parameter.key in params) ? (
                                <button type="button" className="flex items-center gap-1 text-[11px] opacity-70 hover:opacity-100" style={{ color: theme.node.muted }} onClick={() => resetKeys(list)}>
                                    <RotateCcw size={11} /> 恢复默认
                                </button>
                            ) : null}
                        </div>
                        <div className="space-y-2.5">
                            {[...buckets.entries()].map(([group, items]) => (
                                <div key={group} className="space-y-1.5">
                                    <div className="text-[11px] font-medium opacity-80" style={{ color: theme.node.muted }}>{group}</div>
                                    <div className="space-y-2 pl-2">{items.map((parameter) => renderRow(parameter, parameter.label || parameter.key))}</div>
                                </div>
                            ))}
                        </div>
                        {section === "镜头衔接" ? (
                            <div className="text-[11px] leading-relaxed" style={{ color: theme.node.muted }}>
                                衔接下一镜：把「衔接片段号」填成上一镜的「本镜保存号」，两边路径保持一致。
                                <br />
                                号段规则：100 + 段号。P07 本镜存 107、衔接读 106（送画布和直出会自动填好）。
                                只有同一场的相邻段才接；换场把「衔接片段号」留空或填 0，当新场景第一镜跑。
                            </div>
                        ) : null}
                    </div>
                );
            })}

            {plainCurated.length ? (
                <div className="space-y-2">
                    <div className="flex items-center justify-between">
                        {headerButton("常用参数", `${plainCurated.length} 项`, curatedOpen, () => setCuratedOpen((value) => !value))}
                        {plainDirty ? (
                            <button type="button" className="flex items-center gap-1 text-[11px] opacity-70 hover:opacity-100" style={{ color: theme.node.muted }} onClick={() => resetKeys(plainCurated)}>
                                <RotateCcw size={11} /> 恢复默认
                            </button>
                        ) : null}
                    </div>
                    {curatedOpen ? <div className="space-y-2">{plainCurated.map((parameter) => renderRow(parameter, parameter.label || parameter.key))}</div> : null}
                </div>
            ) : null}

            {nodes.length ? (
                <div className="space-y-2">
                    <div className="flex items-center justify-between">
                        {headerButton("全部节点参数", `${nodes.length} 项`, nodesOpen, () => setNodesOpen((value) => !value))}
                        {nodesDirty ? (
                            <button type="button" className="flex items-center gap-1 text-[11px] opacity-70 hover:opacity-100" style={{ color: theme.node.muted }} onClick={() => resetKeys(nodes)}>
                                <RotateCcw size={11} /> 全部还原
                            </button>
                        ) : null}
                    </div>
                    {nodesOpen ? (
                        <div className="space-y-2">
                            <div className="flex items-center gap-1.5 rounded-md border px-2 py-1" style={{ borderColor: theme.toolbar?.border || "rgba(0,0,0,.12)" }}>
                                <Search size={12} style={{ color: theme.node.muted }} />
                                <input
                                    className="w-full bg-transparent text-xs outline-none"
                                    style={{ color: theme.node.text }}
                                    placeholder="搜节点 / 输入名"
                                    value={query}
                                    onChange={(event) => setQuery(event.target.value)}
                                />
                            </div>
                            <div className="max-h-[320px] space-y-2 overflow-y-auto pr-1">
                                {groups.map(([group, list]) => {
                                    const collapsed = collapsedGroups[group];
                                    return (
                                        <div key={group} className="space-y-1.5">
                                            <button
                                                type="button"
                                                className="flex w-full items-center gap-1 text-[11px] font-medium"
                                                style={{ color: theme.node.muted }}
                                                onClick={() => setCollapsedGroups((prev) => ({ ...prev, [group]: !prev[group] }))}
                                            >
                                                <ChevronDown size={11} style={{ transform: collapsed ? "rotate(-90deg)" : "none" }} />
                                                <span className="min-w-0 truncate">{group}</span>
                                                <span className="opacity-60">{list.length}</span>
                                            </button>
                                            {collapsed ? null : <div className="space-y-1.5 pl-3">{list.map((parameter) => renderRow(parameter, parameter.label || parameter.key, `${group} · ${parameter.key}`))}</div>}
                                        </div>
                                    );
                                })}
                                {!groups.length ? <div className="py-2 text-center text-[11px] opacity-60" style={{ color: theme.node.muted }}>没有匹配的节点参数</div> : null}
                            </div>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
