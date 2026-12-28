import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Camera, Copy, Eye, EyeOff, ImagePlus, Layers, Plus, Trash2, Upload, X } from "lucide-react";
import { message } from "antd";

import { uploadImage } from "@/services/image-storage";
import type { CanvasNodeContext } from "@/types/canvas-plugin";
import {
    createDirector3DCamera,
    createDirector3DElement,
    DIRECTOR3D_ASPECT_SIZES,
    DIRECTOR3D_HUMAN_COLORS,
    DIRECTOR3D_KIND_LABELS,
    DIRECTOR3D_POSE_LABELS,
    director3dId,
    normalizeDirector3DState,
    updateDirector3DCamera,
    updateDirector3DElement,
    type Director3DAspect,
    type Director3DElement,
    type Director3DState,
    type Director3DTool,
} from "@/lib/canvas/director3d";

type ViewMode = "director" | "camera";

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function buildHumanFigure(element: Director3DElement, THREE_NS: typeof THREE, material: THREE.MeshStandardMaterial): THREE.Group {
    const group = new THREE_NS.Group();
    const limb = (radius: number, length: number, x: number, y: number, z: number, rx = 0, rz = 0) => {
        const mesh = new THREE_NS.Mesh(new THREE_NS.CapsuleGeometry(radius, length, 4, 8), material);
        mesh.position.set(x, y, z);
        mesh.rotation.set(rx, 0, rz);
        return mesh;
    };
    const head = new THREE_NS.Mesh(new THREE_NS.SphereGeometry(0.13, 12, 10), material);
    head.position.set(0, 1.66, 0);
    group.add(head);
    group.add(limb(0.17, 0.44, 0, 1.16, 0)); // torso
    const pose = element.pose;
    const armAngle = pose === "wave" ? -2.4 : pose === "aim" ? -1.45 : pose === "cross" ? -0.9 : 0.08;
    const rightArmAngle = pose === "aim" ? -1.45 : pose === "cross" ? 0.9 : 0.08;
    group.add(limb(0.055, 0.44, -0.24, 1.12, 0, armAngle, pose === "cross" ? 0.6 : 0.06));
    group.add(limb(0.055, 0.44, 0.24, 1.12, 0, rightArmAngle, pose === "cross" ? -0.6 : -0.06));
    const seated = pose === "sit";
    const walk = pose === "walk";
    group.add(limb(0.07, 0.58, -0.1, seated ? 0.52 : 0.42, seated ? 0.22 : walk ? 0.16 : 0, seated ? -1.45 : walk ? 0.35 : 0));
    group.add(limb(0.07, 0.58, 0.1, seated ? 0.52 : 0.42, seated ? 0.22 : walk ? -0.16 : 0, seated ? -1.45 : walk ? -0.35 : 0));
    return group;
}

function buildElementObject(element: Director3DElement, THREE_NS: typeof THREE, selected: boolean): THREE.Group {
    const group = new THREE_NS.Group();
    const material = new THREE_NS.MeshStandardMaterial({
        color: new THREE_NS.Color(element.color),
        roughness: 0.62,
        metalness: 0.06,
        emissive: new THREE_NS.Color(selected ? "#38bdf8" : "#000000"),
        emissiveIntensity: selected ? 0.35 : 0,
    });
    if (element.kind === "human") {
        group.add(buildHumanFigure(element, THREE_NS, material));
    } else if (element.kind === "crowd") {
        const count = clamp(element.crowdCount || 5, 2, 25);
        const cols = Math.ceil(Math.sqrt(count));
        for (let i = 0; i < count; i += 1) {
            const figure = buildHumanFigure(element, THREE_NS, material);
            figure.position.set((i % cols - (cols - 1) / 2) * 0.55, 0, Math.floor(i / cols) * 0.55);
            group.add(figure);
        }
    } else if (element.kind === "box") {
        const mesh = new THREE_NS.Mesh(new THREE_NS.BoxGeometry(0.8, 0.8, 0.8), material);
        mesh.position.y = 0.4;
        group.add(mesh);
    } else if (element.kind === "sphere") {
        const mesh = new THREE_NS.Mesh(new THREE_NS.SphereGeometry(0.45, 16, 12), material);
        mesh.position.y = 0.45;
        group.add(mesh);
    } else if (element.kind === "cylinder") {
        const mesh = new THREE_NS.Mesh(new THREE_NS.CylinderGeometry(0.35, 0.35, 1.1, 16), material);
        mesh.position.y = 0.55;
        group.add(mesh);
    } else {
        const mesh = new THREE_NS.Mesh(new THREE_NS.PlaneGeometry(1.6, 1.6), material);
        mesh.position.y = 0.02;
        mesh.rotation.x = -Math.PI / 2;
        group.add(mesh);
    }
    group.userData.elementId = element.id;
    group.traverse((child) => {
        child.userData.elementId = element.id;
    });
    group.visible = element.visible;
    group.position.set(element.position.x, element.position.y, element.position.z);
    group.rotation.y = element.rotation;
    group.scale.setScalar(element.scale);
    return group;
}

export function Director3DStudio({ ctx, onClose }: { ctx: CanvasNodeContext; onClose: () => void }) {
    const [state, setState] = useState<Director3DState>(() => normalizeDirector3DState(ctx.node.metadata?.director3d));
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [tool, setTool] = useState<Director3DTool>("move");
    const [viewMode, setViewMode] = useState<ViewMode>("director");
    const [capturing, setCapturing] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const ctxRef = useRef(ctx);
    ctxRef.current = ctx;
    const stateRef = useRef(state);
    const selectedIdRef = useRef(selectedId);
    const toolRef = useRef(tool);
    const viewModeRef = useRef(viewMode);
    const threeRef = useRef<{
        renderer: THREE.WebGLRenderer;
        scene: THREE.Scene;
        camera: THREE.PerspectiveCamera;
        controls: OrbitControls;
        elementsGroup: THREE.Group;
        sceneGroup: THREE.Group;
        selectionRing: THREE.Mesh;
        render: () => void;
    } | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const glbInputRef = useRef<HTMLInputElement>(null);

    stateRef.current = state;
    selectedIdRef.current = selectedId;
    toolRef.current = tool;
    viewModeRef.current = viewMode;

    const commit = useCallback((next: Director3DState) => {
        stateRef.current = next;
        setState(next);
        ctxRef.current.updateMetadata({ director3d: next });
    }, []);

    // Initialize the three.js viewport once.
    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const width = Math.max(1, container.clientWidth);
        const height = Math.max(1, container.clientHeight);
        const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(width, height, false);
        renderer.setClearColor(0x0d1117, 1);
        renderer.domElement.style.width = "100%";
        renderer.domElement.style.height = "100%";
        renderer.domElement.style.display = "block";
        container.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x0d1117);
        scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 2.2));
        const key = new THREE.DirectionalLight(0xffffff, 1.8);
        key.position.set(4, 7, 4);
        scene.add(key);
        const fill = new THREE.DirectionalLight(0x93c5fd, 0.65);
        fill.position.set(-4, 3, -3);
        scene.add(fill);
        const grid = new THREE.GridHelper(12, 24, 0x475569, 0x1e293b);
        scene.add(grid);
        const elementsGroup = new THREE.Group();
        const sceneGroup = new THREE.Group();
        scene.add(sceneGroup, elementsGroup);
        const selectionRing = new THREE.Mesh(
            new THREE.RingGeometry(0.34, 0.4, 32),
            new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.9 }),
        );
        selectionRing.rotation.x = -Math.PI / 2;
        selectionRing.visible = false;
        scene.add(selectionRing);

        const camera = new THREE.PerspectiveCamera(45, width / height, 0.05, 200);
        camera.position.set(0, 1.6, 4.2);
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.target.set(0, 0.9, 0);
        controls.update();

        const render = () => {
            controls.update();
            renderer.render(scene, camera);
        };
        threeRef.current = { renderer, scene, camera, controls, elementsGroup, sceneGroup, selectionRing, render };

        let raf = 0;
        const loop = () => {
            raf = requestAnimationFrame(loop);
            render();
        };
        loop();

        const resizeObserver = new ResizeObserver(() => {
            const rect = container.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            camera.aspect = rect.width / rect.height;
            camera.updateProjectionMatrix();
            renderer.setSize(rect.width, rect.height, false);
        });
        resizeObserver.observe(container);

        // Drag selected elements on the ground plane with V / R / S.
        const raycaster = new THREE.Raycaster();
        const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
        const pointer = new THREE.Vector2();
        let drag: { mode: Director3DTool; startX: number; startY: number; startPos: THREE.Vector3; startRotation: number; startScale: number; offset: THREE.Vector3; moved: boolean } | null = null;

        const toPointer = (event: PointerEvent) => {
            const rect = renderer.domElement.getBoundingClientRect();
            pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
            return pointer;
        };
        const groundPoint = (event: PointerEvent) => {
            raycaster.setFromCamera(toPointer(event), camera);
            const point = new THREE.Vector3();
            return raycaster.ray.intersectPlane(ground, point) ? point : null;
        };

        const onPointerDown = (event: PointerEvent) => {
            if (event.button !== 0 || viewModeRef.current !== "director") return;
            raycaster.setFromCamera(toPointer(event), camera);
            const hits = raycaster.intersectObjects(elementsGroup.children, true);
            const hitId = hits.find((hit) => hit.object.userData.elementId)?.object.userData.elementId as string | undefined;
            if (!hitId) {
                setSelectedId(null);
                return;
            }
            setSelectedId(hitId);
            const current = stateRef.current.elements.find((item) => item.id === hitId);
            if (!current) return;
            const point = groundPoint(event);
            drag = {
                mode: toolRef.current,
                startX: event.clientX,
                startY: event.clientY,
                startPos: new THREE.Vector3(current.position.x, current.position.y, current.position.z),
                startRotation: current.rotation,
                startScale: current.scale,
                offset: point ? new THREE.Vector3(current.position.x - point.x, 0, current.position.z - point.z) : new THREE.Vector3(),
                moved: false,
            };
            controls.enabled = false;
            renderer.domElement.setPointerCapture(event.pointerId);
        };
        const onPointerMove = (event: PointerEvent) => {
            if (!drag) return;
            const current = stateRef.current.elements.find((item) => item.id === selectedIdRef.current);
            const object = elementsGroup.children.find((child) => child.userData.elementId === selectedIdRef.current);
            if (!current || !object) return;
            const dx = event.clientX - drag.startX;
            const dy = event.clientY - drag.startY;
            if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;
            if (drag.mode === "move") {
                const point = groundPoint(event);
                if (!point) return;
                const x = clamp(point.x + drag.offset.x, -6, 6);
                const z = clamp(point.z + drag.offset.z, -6, 6);
                object.position.x = x;
                object.position.z = z;
                current.position = { ...current.position, x, z };
            } else if (drag.mode === "rotate") {
                object.rotation.y = drag.startRotation + dx * 0.012;
                current.rotation = object.rotation.y;
            } else {
                const scale = clamp(drag.startScale * Math.exp(-dy * 0.006 + dx * 0.003), 0.2, 5);
                object.scale.setScalar(scale);
                current.scale = scale;
            }
            selectionRing.position.set(object.position.x, object.position.y + 0.02, object.position.z);
            selectionRing.scale.setScalar(Math.max(0.6, current.scale));
        };
        const onPointerUp = (event: PointerEvent) => {
            if (!drag) return;
            const moved = drag.moved;
            drag = null;
            controls.enabled = viewModeRef.current === "director";
            if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId);
            if (moved && selectedIdRef.current) {
                const current = stateRef.current.elements.find((item) => item.id === selectedIdRef.current);
                if (current) commit(updateDirector3DElement(stateRef.current, current.id, { position: current.position, rotation: current.rotation, scale: current.scale }));
            }
        };
        renderer.domElement.addEventListener("pointerdown", onPointerDown);
        renderer.domElement.addEventListener("pointermove", onPointerMove);
        renderer.domElement.addEventListener("pointerup", onPointerUp);

        return () => {
            cancelAnimationFrame(raf);
            resizeObserver.disconnect();
            renderer.domElement.removeEventListener("pointerdown", onPointerDown);
            renderer.domElement.removeEventListener("pointermove", onPointerMove);
            renderer.domElement.removeEventListener("pointerup", onPointerUp);
            controls.dispose();
            renderer.dispose();
            renderer.domElement.remove();
            threeRef.current = null;
        };
    }, []);

    // Sync elements into the 3D scene.
    useEffect(() => {
        const three = threeRef.current;
        if (!three) return;
        three.elementsGroup.clear();
        for (const element of state.elements) {
            if (!element.visible) continue;
            const object = buildElementObject(element, THREE, element.id === selectedId);
            if (element.modelUrl) {
                void new GLTFLoader().load(element.modelUrl, (gltf) => {
                    object.clear();
                    object.add(gltf.scene);
                });
            }
            three.elementsGroup.add(object);
        }
        const selected = state.elements.find((item) => item.id === selectedId && item.visible);
        three.selectionRing.visible = Boolean(selected);
        if (selected) {
            three.selectionRing.position.set(selected.position.x, selected.position.y + 0.02, selected.position.z);
            three.selectionRing.scale.setScalar(Math.max(0.6, selected.scale));
        }
    }, [state.elements, selectedId]);

    // Sync scene background (flat image or 720 panorama sphere).
    useEffect(() => {
        const three = threeRef.current;
        if (!three) return;
        three.sceneGroup.clear();
        if (!state.sceneUrl || state.sceneMode === "none") return;
        const texture = new THREE.TextureLoader().load(state.sceneUrl);
        texture.colorSpace = THREE.SRGBColorSpace;
        if (state.sceneMode === "panorama") {
            const sphere = new THREE.Mesh(new THREE.SphereGeometry(9, 32, 24), new THREE.MeshBasicMaterial({ map: texture, side: THREE.BackSide }));
            three.sceneGroup.add(sphere);
        } else {
            const plane = new THREE.Mesh(new THREE.PlaneGeometry(8, 4.5), new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide }));
            plane.position.set(0, 2.2, -3.2);
            three.sceneGroup.add(plane);
        }
    }, [state.sceneUrl, state.sceneMode]);

    // Sync camera view mode and active camera.
    useEffect(() => {
        const three = threeRef.current;
        if (!three) return;
        three.controls.enabled = viewMode === "director";
        if (viewMode === "camera") {
            const camera = state.cameras.find((item) => item.id === state.activeCameraId) || state.cameras[0];
            if (!camera) return;
            three.camera.fov = camera.fov;
            three.camera.position.set(camera.position.x, camera.position.y, camera.position.z);
            three.controls.target.set(camera.target.x, camera.target.y, camera.target.z);
            three.camera.updateProjectionMatrix();
            three.controls.update();
        }
    }, [viewMode, state.cameras, state.activeCameraId]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement | null;
            if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
            if (event.key === "v" || event.key === "V") setTool("move");
            else if (event.key === "r" || event.key === "R") setTool("rotate");
            else if (event.key === "s" || event.key === "S") setTool("scale");
            else if (event.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [onClose]);

    const selectedElement = state.elements.find((item) => item.id === selectedId) || null;
    const activeCamera = state.cameras.find((item) => item.id === state.activeCameraId) || state.cameras[0] || null;

    const addElement = (kind: Director3DElement["kind"]) => {
        const next = createDirector3DElement(kind, state.elements.length);
        commit({ ...state, elements: [...state.elements, next] });
        setSelectedId(next.id);
    };

    const captureToCanvas = async () => {
        const three = threeRef.current;
        if (!three || capturing) return;
        setCapturing(true);
        try {
            const size = DIRECTOR3D_ASPECT_SIZES[state.aspectRatio];
            const prevSize = new THREE.Vector2();
            three.renderer.getSize(prevSize);
            const prevAspect = three.camera.aspect;
            three.camera.aspect = size.width / size.height;
            three.camera.updateProjectionMatrix();
            three.renderer.setSize(size.width, size.height, false);
            three.renderer.render(three.scene, three.camera);
            const dataUrl = three.renderer.domElement.toDataURL("image/png");
            three.renderer.setSize(prevSize.x, prevSize.y, false);
            three.camera.aspect = prevAspect;
            three.camera.updateProjectionMatrix();
            three.renderer.render(three.scene, three.camera);
            const uploaded = await uploadImage(dataUrl);
            const fit = Math.min(1, 440 / Math.max(uploaded.width, uploaded.height));
            ctx.applyOps([
                {
                    type: "add_node",
                    nodeType: "image",
                    title: "导演台构图参考",
                    position: { x: ctx.node.position.x + ctx.node.width + 48, y: ctx.node.position.y },
                    width: Math.max(120, Math.round(uploaded.width * fit)),
                    height: Math.max(90, Math.round(uploaded.height * fit)),
                    metadata: {
                        content: uploaded.url,
                        storageKey: uploaded.storageKey,
                        mimeType: uploaded.mimeType,
                        naturalWidth: uploaded.width,
                        naturalHeight: uploaded.height,
                        bytes: uploaded.bytes,
                        status: "success",
                        prompt: "",
                    },
                },
            ]);
            commit({ ...stateRef.current, lastCaptureUrl: uploaded.url, lastCaptureTime: Date.now() });
            message.success("构图参考已发送到画布");
        } catch (error) {
            console.error("[director3d] capture failed", error);
            message.error("截图发送失败");
        } finally {
            setCapturing(false);
        }
    };

    const uploadSceneImage = async (file: File) => {
        const reader = new FileReader();
        reader.onload = async () => {
            try {
                const uploaded = await uploadImage(String(reader.result));
                commit({ ...stateRef.current, sceneUrl: uploaded.url, sceneMode: "flat" });
                message.success("场景图已载入，可切换平面/全景模式");
            } catch (error) {
                console.error("[director3d] scene upload failed", error);
                message.error("场景图载入失败");
            }
        };
        reader.readAsDataURL(file);
    };

    const uploadGlbModel = async (file: File) => {
        const url = URL.createObjectURL(file);
        const next = createDirector3DElement("human", state.elements.length, { name: file.name.replace(/\.[^.]+$/, ""), modelUrl: url });
        commit({ ...stateRef.current, elements: [...stateRef.current.elements, next] });
        setSelectedId(next.id);
    };

    const saveCurrentViewAsCamera = () => {
        const three = threeRef.current;
        if (!three) return;
        const camera = createDirector3DCamera(state.cameras.length, {
            name: `机位 ${state.cameras.length + 1}`,
            position: { x: three.camera.position.x, y: three.camera.position.y, z: three.camera.position.z },
            target: { x: three.controls.target.x, y: three.controls.target.y, z: three.controls.target.z },
            fov: three.camera.fov,
        });
        commit({ ...state, cameras: [...state.cameras, camera], activeCameraId: camera.id });
        setViewMode("camera");
        message.success("已保存当前导演视角为新机位");
    };

    const overwriteActiveCamera = () => {
        const three = threeRef.current;
        if (!three || !activeCamera) return;
        commit(
            updateDirector3DCamera(state, activeCamera.id, {
                position: { x: three.camera.position.x, y: three.camera.position.y, z: three.camera.position.z },
                target: { x: three.controls.target.x, y: three.controls.target.y, z: three.controls.target.z },
                fov: three.camera.fov,
            }),
        );
        message.success("已用当前视角覆盖该机位");
    };

    const panelBg = "rgba(15, 23, 42, 0.96)";
    const borderColor = "rgba(148, 163, 184, 0.24)";
    const btn = (active = false) => ({
        background: active ? "#0284c7" : "rgba(30, 41, 59, 0.9)",
        color: active ? "#fff" : "#e2e8f0",
        border: `1px solid ${active ? "#38bdf8" : borderColor}`,
    });
    const inputStyle = { background: "#0f172a", border: `1px solid ${borderColor}`, color: "#e2e8f0" };

    return createPortal(
        <div className="fixed inset-0 z-[1500] flex flex-col" style={{ background: "rgba(2, 6, 23, 0.82)", color: "#e2e8f0" }}>
            <div className="flex h-12 shrink-0 items-center justify-between px-3" style={{ background: panelBg, borderBottom: `1px solid ${borderColor}` }}>
                <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">3D 导演台</span>
                    <span className="text-[11px] opacity-55">摆人物 · 定机位 · 截图作构图参考</span>
                </div>
                <div className="flex items-center gap-2">
                    <button type="button" className="rounded-lg px-2.5 py-1 text-xs" style={btn(viewMode === "director")} onClick={() => setViewMode("director")}>导演视角</button>
                    <button type="button" className="rounded-lg px-2.5 py-1 text-xs" style={btn(viewMode === "camera")} onClick={() => setViewMode("camera")}>机位视角</button>
                    <span className="mx-1 h-5 w-px opacity-25" style={{ background: borderColor }} />
                    {(["move", "rotate", "scale"] as Director3DTool[]).map((item) => (
                        <button key={item} type="button" className="rounded-lg px-2 py-1 text-xs" style={btn(tool === item)} onClick={() => setTool(item)}>
                            {item === "move" ? "V 移动" : item === "rotate" ? "R 旋转" : "S 缩放"}
                        </button>
                    ))}
                    <select className="rounded-lg px-2 py-1 text-xs" style={inputStyle} value={state.aspectRatio} onChange={(event) => commit({ ...state, aspectRatio: event.target.value as Director3DAspect })}>
                        {Object.keys(DIRECTOR3D_ASPECT_SIZES).map((ratio) => <option key={ratio} value={ratio}>{ratio}</option>)}
                    </select>
                    <button type="button" className="rounded-lg px-3 py-1 text-xs font-medium" style={btn(true)} disabled={capturing} onClick={() => void captureToCanvas()}>
                        <Camera className="mr-1 inline size-3.5" />{capturing ? "发送中..." : "截图发回画布"}
                    </button>
                    <button type="button" className="grid size-7 place-items-center rounded-lg" style={btn()} onClick={onClose} aria-label="关闭导演台"><X className="size-4" /></button>
                </div>
            </div>

            <div className="flex min-h-0 flex-1">
                {/* Left: element list */}
                <div className="flex w-52 shrink-0 flex-col gap-2 overflow-y-auto p-2.5" style={{ background: panelBg, borderRight: `1px solid ${borderColor}` }}>
                    <div className="text-[11px] font-medium opacity-60">添加元素</div>
                    <div className="grid grid-cols-2 gap-1.5">
                        {(["human", "crowd", "box", "sphere", "cylinder", "plane"] as Director3DElement["kind"][]).map((kind) => (
                            <button key={kind} type="button" className="rounded-lg px-1.5 py-1.5 text-[11px]" style={btn()} onClick={() => addElement(kind)}>
                                <Plus className="mr-0.5 inline size-3" />{DIRECTOR3D_KIND_LABELS[kind]}
                            </button>
                        ))}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                        <button type="button" className="rounded-lg px-1.5 py-1.5 text-[11px]" style={btn()} onClick={() => fileInputRef.current?.click()}><ImagePlus className="mr-0.5 inline size-3" />场景图</button>
                        <button type="button" className="rounded-lg px-1.5 py-1.5 text-[11px]" style={btn()} onClick={() => glbInputRef.current?.click()}><Upload className="mr-0.5 inline size-3" />GLB模型</button>
                    </div>
                    <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadSceneImage(file); event.target.value = ""; }} />
                    <input ref={glbInputRef} type="file" accept=".glb,.gltf" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadGlbModel(file); event.target.value = ""; }} />
                    <div className="mt-1 flex items-center justify-between text-[11px] font-medium opacity-60">
                        <span>元素清单 ({state.elements.length})</span>
                        {selectedId ? <button type="button" className="opacity-70 hover:opacity-100" onClick={() => setSelectedId(null)}>取消选中</button> : null}
                    </div>
                    <div className="flex flex-col gap-1">
                        {state.elements.map((element) => (
                            <div key={element.id} className="flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px]" style={{ background: element.id === selectedId ? "rgba(2, 132, 199, 0.35)" : "rgba(30, 41, 59, 0.7)" }}>
                                <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => setSelectedId(element.id)}>
                                    <span className="mr-1 inline-block size-2 rounded-full" style={{ background: element.color }} />{element.name}
                                </button>
                                <button type="button" className="opacity-65 hover:opacity-100" title={element.visible ? "隐藏" : "显示"} onClick={() => commit(updateDirector3DElement(state, element.id, { visible: !element.visible }))}>
                                    {element.visible ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
                                </button>
                                <button type="button" className="opacity-65 hover:opacity-100" title="复制" onClick={() => {
                                    const copy = createDirector3DElement(element.kind, state.elements.length, { ...element, id: director3dId("el"), name: `${element.name} 副本`, position: { ...element.position, x: element.position.x + 0.5 } });
                                    commit({ ...state, elements: [...state.elements, copy] });
                                    setSelectedId(copy.id);
                                }}><Copy className="size-3" /></button>
                                <button type="button" className="opacity-65 hover:opacity-100" title="删除" onClick={() => {
                                    commit({ ...state, elements: state.elements.filter((item) => item.id !== element.id) });
                                    if (selectedId === element.id) setSelectedId(null);
                                }}><Trash2 className="size-3" /></button>
                            </div>
                        ))}
                        {!state.elements.length ? <div className="rounded-lg p-3 text-[11px] opacity-45">点击上方按钮添加人体素模或道具，在 3D 视口中拖拽摆位</div> : null}
                    </div>
                </div>

                {/* Center: 3D viewport */}
                <div className="relative min-w-0 flex-1">
                    <div ref={containerRef} className="absolute inset-0" />
                    <div className="pointer-events-none absolute bottom-3 left-3 rounded-lg px-2.5 py-1 text-[11px]" style={{ background: "rgba(15,23,42,0.8)", border: `1px solid ${borderColor}` }}>
                        {viewMode === "director" ? "左键选中元素并拖拽调整 · 空白处拖拽旋转视角 · 滚轮缩放" : "机位视角预览中 · 切回导演视角可自由调整"}
                    </div>
                </div>

                {/* Right: scene / element / camera */}
                <div className="flex w-64 shrink-0 flex-col gap-3 overflow-y-auto p-2.5 text-xs" style={{ background: panelBg, borderLeft: `1px solid ${borderColor}` }}>
                    <section className="space-y-1.5">
                        <div className="flex items-center gap-1 font-medium opacity-80"><Layers className="size-3.5" />场景</div>
                        {state.sceneUrl ? (
                            <>
                                <select className="w-full rounded-lg px-2 py-1 text-xs" style={inputStyle} value={state.sceneMode} onChange={(event) => commit({ ...state, sceneMode: event.target.value as Director3DState["sceneMode"] })}>
                                    <option value="none">不显示背景</option>
                                    <option value="flat">平面背景图</option>
                                    <option value="panorama">720° 全景球</option>
                                </select>
                                <button type="button" className="w-full rounded-lg px-2 py-1 text-[11px]" style={btn()} onClick={() => commit({ ...state, sceneUrl: undefined, sceneMode: "none" })}>移除场景图</button>
                            </>
                        ) : (
                            <button type="button" className="w-full rounded-lg px-2 py-1 text-[11px]" style={btn()} onClick={() => fileInputRef.current?.click()}>上传场景图 / 720° 全景图</button>
                        )}
                        {ctx.getUpstream().some((node) => node.type === "image" && node.metadata?.content) ? (
                            <button type="button" className="w-full rounded-lg px-2 py-1 text-[11px]" style={btn()} onClick={() => {
                                const upstream = ctx.getUpstream().find((node) => node.type === "image" && node.metadata?.content);
                                if (upstream?.metadata?.content) commit({ ...state, sceneUrl: upstream.metadata.content, sceneMode: "flat" });
                            }}>使用连入的场景图</button>
                        ) : null}
                    </section>

                    <section className="space-y-1.5" style={{ borderTop: `1px solid ${borderColor}`, paddingTop: 10 }}>
                        <div className="font-medium opacity-80">角色 / 元素属性</div>
                        {selectedElement ? (
                            <>
                                <input className="w-full rounded-lg px-2 py-1 text-xs" style={inputStyle} value={selectedElement.name} onChange={(event) => commit(updateDirector3DElement(state, selectedElement.id, { name: event.target.value }))} />
                                <div className="flex items-center gap-2">
                                    <span className="opacity-60">颜色</span>
                                    <input type="color" className="size-6 cursor-pointer rounded" value={selectedElement.color} onChange={(event) => commit(updateDirector3DElement(state, selectedElement.id, { color: event.target.value }))} />
                                    <div className="flex gap-1">
                                        {DIRECTOR3D_HUMAN_COLORS.slice(0, 4).map((color) => (
                                            <button key={color} type="button" className="size-4 rounded-full" style={{ background: color }} onClick={() => commit(updateDirector3DElement(state, selectedElement.id, { color }))} />
                                        ))}
                                    </div>
                                </div>
                                {(selectedElement.kind === "human" || selectedElement.kind === "crowd") ? (
                                    <div className="flex items-center gap-2">
                                        <span className="opacity-60">姿势</span>
                                        <select className="flex-1 rounded-lg px-2 py-1 text-xs" style={inputStyle} value={selectedElement.pose} onChange={(event) => commit(updateDirector3DElement(state, selectedElement.id, { pose: event.target.value as Director3DElement["pose"] }))}>
                                            {Object.entries(DIRECTOR3D_POSE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                                        </select>
                                    </div>
                                ) : null}
                                {selectedElement.kind === "crowd" ? (
                                    <div className="flex items-center gap-2">
                                        <span className="opacity-60">人数</span>
                                        <input type="number" min={2} max={25} className="w-16 rounded-lg px-2 py-1 text-xs" style={inputStyle} value={selectedElement.crowdCount || 5} onChange={(event) => commit(updateDirector3DElement(state, selectedElement.id, { crowdCount: clamp(Number(event.target.value) || 5, 2, 25) }))} />
                                    </div>
                                ) : null}
                                <div className="grid grid-cols-3 gap-1">
                                    {(["x", "y", "z"] as const).map((axis) => (
                                        <label key={axis} className="flex items-center gap-1">
                                            <span className="opacity-55">{axis.toUpperCase()}</span>
                                            <input type="number" step="0.1" className="w-full rounded px-1 py-0.5 text-[11px]" style={inputStyle} value={selectedElement.position[axis]} onChange={(event) => commit(updateDirector3DElement(state, selectedElement.id, { position: { ...selectedElement.position, [axis]: Number(event.target.value) || 0 } }))} />
                                        </label>
                                    ))}
                                </div>
                                <div className="flex items-center gap-2">
                                    <span className="opacity-60">朝向°</span>
                                    <input type="number" step="15" className="w-16 rounded-lg px-2 py-1 text-xs" style={inputStyle} value={Math.round((selectedElement.rotation * 180) / Math.PI)} onChange={(event) => commit(updateDirector3DElement(state, selectedElement.id, { rotation: ((Number(event.target.value) || 0) * Math.PI) / 180 }))} />
                                    <span className="opacity-60 ml-1">缩放</span>
                                    <input type="number" step="0.1" min="0.2" max="5" className="w-16 rounded-lg px-2 py-1 text-xs" style={inputStyle} value={selectedElement.scale} onChange={(event) => commit(updateDirector3DElement(state, selectedElement.id, { scale: clamp(Number(event.target.value) || 1, 0.2, 5) }))} />
                                </div>
                                <input className="w-full rounded-lg px-2 py-1 text-[11px]" style={inputStyle} placeholder="分组名（用于整理元素清单）" value={selectedElement.group || ""} onChange={(event) => commit(updateDirector3DElement(state, selectedElement.id, { group: event.target.value || undefined }))} />
                            </>
                        ) : <div className="opacity-45 text-[11px]">在左侧清单或 3D 视口中选中一个元素以调整属性</div>}
                    </section>

                    <section className="space-y-1.5" style={{ borderTop: `1px solid ${borderColor}`, paddingTop: 10 }}>
                        <div className="flex items-center justify-between font-medium opacity-80">
                            <span>摄像机 ({state.cameras.length})</span>
                            <button type="button" className="rounded px-1.5 py-0.5 text-[11px]" style={btn()} onClick={saveCurrentViewAsCamera}>+ 存当前视角</button>
                        </div>
                        {state.cameras.map((camera) => (
                            <div key={camera.id} className="flex items-center gap-1 rounded-lg px-1.5 py-1" style={{ background: camera.id === state.activeCameraId ? "rgba(2, 132, 199, 0.35)" : "rgba(30, 41, 59, 0.7)" }}>
                                <button type="button" className="min-w-0 flex-1 truncate text-left text-[11px]" onClick={() => { commit({ ...state, activeCameraId: camera.id }); setViewMode("camera"); }}>{camera.name}</button>
                                <button type="button" className="text-[10px] opacity-65 hover:opacity-100" title="用当前导演视角覆盖" onClick={overwriteActiveCamera}>覆盖</button>
                                {state.cameras.length > 1 ? (
                                    <button type="button" className="opacity-65 hover:opacity-100" title="删除机位" onClick={() => {
                                        const cameras = state.cameras.filter((item) => item.id !== camera.id);
                                        commit({ ...state, cameras, activeCameraId: state.activeCameraId === camera.id ? cameras[0]?.id || null : state.activeCameraId });
                                    }}><Trash2 className="size-3" /></button>
                                ) : null}
                            </div>
                        ))}
                        {activeCamera ? (
                            <>
                                <input className="w-full rounded-lg px-2 py-1 text-[11px]" style={inputStyle} value={activeCamera.name} onChange={(event) => commit(updateDirector3DCamera(state, activeCamera.id, { name: event.target.value }))} />
                                <div className="flex items-center gap-2">
                                    <span className="opacity-60">FOV°</span>
                                    <input type="range" min={20} max={90} className="flex-1" value={activeCamera.fov} onChange={(event) => commit(updateDirector3DCamera(state, activeCamera.id, { fov: Number(event.target.value) }))} />
                                    <span className="w-7 text-right text-[11px]">{activeCamera.fov}</span>
                                </div>
                            </>
                        ) : null}
                    </section>
                </div>
            </div>
        </div>,
        document.body,
    );
}
