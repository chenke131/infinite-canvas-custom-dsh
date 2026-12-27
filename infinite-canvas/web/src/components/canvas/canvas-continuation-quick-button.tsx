import { useEffect, useState } from "react";
import { Button, Tooltip } from "antd";
import { Minus } from "lucide-react";

import { mergeNodeParams } from "@/lib/canvas/canvas-generation-helpers";
import { useCanvasTheme } from "@/lib/canvas/use-canvas-theme";
import { fetchModelSchemas, schemaForModel, type NodeParameter } from "@/services/api/model-params";
import type { AiConfig } from "@/stores/use-config-store";
import type { CanvasNodeData } from "@/types/canvas";

const SAVE_KEY = "502.clip_index";
const LOAD_KEY = "503.clip_index";

/**
 * 视频卡工具栏上的「镜头衔接」快捷按钮：点文字 +1、点左侧 − −1，把 #502 保存号与 #503 读取号同步增减（1/0 → 2/1 → 3/2）。
 * 只有当前工作流的节点参数里同时存在这两个 clip_index 时才显示；减到工作流下限（保存 1 / 读取 0）后不再继续减。
 */
export function CanvasContinuationQuickButton({
    node,
    config,
    onConfigChange,
}: {
    node: CanvasNodeData;
    config: AiConfig;
    onConfigChange: (nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => void;
}) {
    const theme = useCanvasTheme();
    const [schema, setSchema] = useState<NodeParameter[]>([]);

    useEffect(() => {
        let alive = true;
        fetchModelSchemas(config)
            .then((schemas) => {
                if (!alive) return;
                setSchema([...(schemaForModel(schemas.parameters, config.model) || []), ...(schemaForModel(schemas.nodeParameters, config.model) || [])]);
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, [config.baseUrl, config.model, config.apiKey]);

    const saveDef = schema.find((parameter) => parameter.key === SAVE_KEY);
    const loadDef = schema.find((parameter) => parameter.key === LOAD_KEY);
    if (!saveDef || !loadDef) return null;

    const params = node.metadata?.params || {};
    const current = (definition: NodeParameter) => {
        const raw = definition.key in params ? params[definition.key] : definition.default;
        const value = Number(raw);
        return Number.isFinite(value) ? Math.round(value) : Math.round(Number(definition.default) || 0);
    };
    const save = current(saveDef);
    const load = current(loadDef);
    const clamp = (definition: NodeParameter, value: number) => Math.max(Number(definition.min ?? 0), Math.min(Number(definition.max ?? 999), value));
    const nextSave = clamp(saveDef, save + 1);
    const nextLoad = clamp(loadDef, load + 1);
    // 减号下限取「工作流最小值」与「默认值」的较大者，避免减出 0/-1 这类无效衔接号
    const floor = (definition: NodeParameter) => Math.max(0, Number(definition.min ?? 0), Math.round(Number(definition.default) || 0));
    const prevSave = Math.max(floor(saveDef), save - 1);
    const prevLoad = Math.max(floor(loadDef), load - 1);
    const canDecrease = prevSave < save || prevLoad < load;

    const increaseTip = `保存号 #502：${save} → ${nextSave} · 读取号 #503：${load} → ${nextLoad}（点一次两个 clip_index 各 +1）`;
    const decreaseTip = canDecrease
        ? `保存号 #502：${save} → ${prevSave} · 读取号 #503：${load} → ${prevLoad}（点一次两个 clip_index 各 −1）`
        : `已是最小衔接号 ${save}/${load}，无需再减`;

    return (
        <div className="flex h-10 shrink-0 items-center rounded-full" style={{ background: theme.node.fill, color: theme.node.text }}>
            <Tooltip title={decreaseTip}>
                <Button
                    size="small"
                    type="text"
                    disabled={!canDecrease}
                    className="!h-10 !w-7 !min-w-0 !rounded-full !p-0"
                    style={{ color: theme.node.text }}
                    icon={<Minus className="size-3.5" />}
                    onClick={() => onConfigChange(node.id, { params: mergeNodeParams(node.metadata?.params, { [SAVE_KEY]: prevSave, [LOAD_KEY]: prevLoad }) })}
                    aria-label="镜头衔接号 -1"
                />
            </Tooltip>
            <Tooltip title={increaseTip}>
                <Button
                    size="small"
                    type="text"
                    className="!h-10 shrink-0 !rounded-full !px-2 text-xs"
                    style={{ color: theme.node.text }}
                    onClick={() => onConfigChange(node.id, { params: mergeNodeParams(node.metadata?.params, { [SAVE_KEY]: nextSave, [LOAD_KEY]: nextLoad }) })}
                    aria-label="镜头衔接号 +1"
                >
                    衔接 {save}/{load} → {nextSave}/{nextLoad}
                </Button>
            </Tooltip>
        </div>
    );
}
