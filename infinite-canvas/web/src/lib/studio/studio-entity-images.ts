// 设定卡图片：把项目存档里的 storageKey 解析成可显示的 URL，供 @ 引用的缩略图使用。
// 只在内存里缓存，不往项目存档写任何东西。
import { useEffect, useState } from "react";

import { resolveImageUrl } from "@/services/image-storage";
import type { StudioEntity } from "@/types/studio";

const cache = new Map<string, string>();

/** 按实体 id 返回已解析好的主图 URL（没出图 / 解析失败则为空） */
export function useEntityThumbs(entities: StudioEntity[]): Record<string, string> {
    const signature = entities.map((entity) => `${entity.id}:${entity.coverImage || ""}`).join("|");
    const [thumbs, setThumbs] = useState<Record<string, string>>({});

    useEffect(() => {
        let alive = true;
        const immediate: Record<string, string> = {};
        for (const entity of entities) {
            const key = entity.coverImage;
            if (key && cache.has(key)) immediate[entity.id] = cache.get(key) as string;
        }
        setThumbs(immediate);

        const pending = entities.filter((entity) => entity.coverImage && !cache.has(entity.coverImage));
        if (!pending.length) return () => { alive = false; };

        void Promise.all(
            pending.map(async (entity) => {
                try {
                    const url = await resolveImageUrl(entity.coverImage as string);
                    if (url) cache.set(entity.coverImage as string, url);
                    return [entity.id, url] as const;
                } catch {
                    return null;
                }
            }),
        ).then((entries) => {
            if (!alive) return;
            setThumbs((prev) => {
                const next = { ...prev };
                for (const entry of entries) {
                    if (entry && entry[1]) next[entry[0]] = entry[1];
                }
                return next;
            });
        });

        return () => { alive = false; };
        // signature 覆盖了 id 与 coverImage 的变化，避免每次渲染都重新解析
    }, [signature]);

    return thumbs;
}
