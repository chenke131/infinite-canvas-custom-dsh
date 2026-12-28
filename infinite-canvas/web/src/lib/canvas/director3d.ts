export const DIRECTOR3D_NODE_TYPE = "director3d";
export const DIRECTOR3D_DEFAULT_SIZE = { width: 360, height: 240 };

export type Director3DElementKind = "human" | "box" | "sphere" | "cylinder" | "plane" | "crowd";
export type Director3DPose = "stand" | "sit" | "walk" | "wave" | "aim" | "cross";
export type Director3DAspect = "16:9" | "9:16" | "1:1" | "4:3";
export type Director3DSceneMode = "none" | "flat" | "panorama";
export type Director3DTool = "move" | "rotate" | "scale";

export type Director3DTransform = { x: number; y: number; z: number };

export type Director3DElement = {
    id: string;
    name: string;
    kind: Director3DElementKind;
    color: string;
    visible: boolean;
    group?: string;
    pose: Director3DPose;
    position: Director3DTransform;
    rotation: number;
    scale: number;
    crowdCount?: number;
    modelUrl?: string;
};

export type Director3DCamera = {
    id: string;
    name: string;
    position: Director3DTransform;
    target: Director3DTransform;
    fov: number;
};

export type Director3DState = {
    elements: Director3DElement[];
    cameras: Director3DCamera[];
    activeCameraId: string | null;
    sceneUrl?: string;
    sceneMode: Director3DSceneMode;
    aspectRatio: Director3DAspect;
    lastCaptureUrl?: string;
    lastCaptureTime?: number;
};

export const DIRECTOR3D_HUMAN_COLORS = ["#f97316", "#38bdf8", "#a855f7", "#22c55e", "#ef4444", "#eab308"];

export const DIRECTOR3D_POSE_LABELS: Record<Director3DPose, string> = {
    stand: "站立",
    sit: "坐姿",
    walk: "行走",
    wave: "挥手",
    aim: "前指",
    cross: "抱臂",
};

export const DIRECTOR3D_KIND_LABELS: Record<Director3DElementKind, string> = {
    human: "人体素模",
    box: "立方体",
    sphere: "球体",
    cylinder: "圆柱",
    plane: "平面",
    crowd: "群众阵列",
};

export const DIRECTOR3D_ASPECT_SIZES: Record<Director3DAspect, { width: number; height: number }> = {
    "16:9": { width: 1280, height: 720 },
    "9:16": { width: 720, height: 1280 },
    "1:1": { width: 1024, height: 1024 },
    "4:3": { width: 1024, height: 768 },
};

let seq = 0;
export function director3dId(prefix: string) {
    seq += 1;
    return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}`;
}

export function createDirector3DElement(kind: Director3DElementKind, index = 0, overrides: Partial<Director3DElement> = {}): Director3DElement {
    const isHuman = kind === "human" || kind === "crowd";
    return {
        id: director3dId("el"),
        name: `${DIRECTOR3D_KIND_LABELS[kind]} ${index + 1}`,
        kind,
        color: isHuman ? DIRECTOR3D_HUMAN_COLORS[index % DIRECTOR3D_HUMAN_COLORS.length] : "#64748b",
        visible: true,
        pose: "stand",
        position: { x: (index % 3 - 1) * 0.6, y: 0, z: 0 },
        rotation: 0,
        scale: 1,
        crowdCount: kind === "crowd" ? 5 : undefined,
        ...overrides,
    };
}

export function createDirector3DCamera(index = 0, overrides: Partial<Director3DCamera> = {}): Director3DCamera {
    const name = index === 0 ? "主机位" : index === 1 ? "俯拍机位" : `机位 ${index + 1}`;
    return {
        id: director3dId("cam"),
        name,
        position: index === 1 ? { x: 3.2, y: 4.5, z: 3.2 } : { x: 0, y: 1.6, z: 4.2 },
        target: { x: 0, y: 0.9, z: 0 },
        fov: 45,
        ...overrides,
    };
}

export function createDirector3DState(): Director3DState {
    const main = createDirector3DCamera(0);
    const overhead = createDirector3DCamera(1);
    return {
        elements: [],
        cameras: [main, overhead],
        activeCameraId: main.id,
        sceneMode: "none",
        aspectRatio: "16:9",
    };
}

export function normalizeDirector3DState(value: unknown): Director3DState {
    const base = createDirector3DState();
    if (!value || typeof value !== "object") return base;
    const raw = value as Partial<Director3DState>;
    const elements = Array.isArray(raw.elements) ? raw.elements.filter((item): item is Director3DElement => Boolean(item && typeof item.id === "string" && typeof item.kind === "string")) : [];
    const cameras = Array.isArray(raw.cameras) && raw.cameras.length ? raw.cameras.filter((item): item is Director3DCamera => Boolean(item && typeof item.id === "string" && item.position && item.target)) : base.cameras;
    return {
        elements,
        cameras,
        activeCameraId: cameras.some((cam) => cam.id === raw.activeCameraId) ? raw.activeCameraId! : cameras[0]?.id || null,
        sceneUrl: typeof raw.sceneUrl === "string" ? raw.sceneUrl : undefined,
        sceneMode: raw.sceneMode === "flat" || raw.sceneMode === "panorama" ? raw.sceneMode : "none",
        aspectRatio: raw.aspectRatio && raw.aspectRatio in DIRECTOR3D_ASPECT_SIZES ? raw.aspectRatio : "16:9",
        lastCaptureUrl: typeof raw.lastCaptureUrl === "string" ? raw.lastCaptureUrl : undefined,
        lastCaptureTime: typeof raw.lastCaptureTime === "number" ? raw.lastCaptureTime : undefined,
    };
}

export function updateDirector3DElement(state: Director3DState, id: string, patch: Partial<Director3DElement>): Director3DState {
    return { ...state, elements: state.elements.map((item) => (item.id === id ? { ...item, ...patch } : item)) };
}

export function updateDirector3DCamera(state: Director3DState, id: string, patch: Partial<Director3DCamera>): Director3DState {
    return { ...state, cameras: state.cameras.map((item) => (item.id === id ? { ...item, ...patch } : item)) };
}
