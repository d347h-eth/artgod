import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import {
    CSS2DObject,
    CSS2DRenderer,
} from "three/examples/jsm/renderers/CSS2DRenderer.js";
import type {
    TimelineDocument,
    TimelineFrame,
    Vec3Tuple,
} from "../protocol/timeline";
import { createConduitSystem, type ConduitSystem } from "./conduits";
import { createMaterialBank, type MaterialBank } from "./materials";
import { ARTGOD_PALETTE as P } from "./palette";
import { buildComponentRig, type ComponentRig } from "./rigs";

export type LabelMode = "hover" | "all" | "off";

export interface CameraPreset {
    id: string;
    label: string;
    pos: Vec3Tuple;
    target: Vec3Tuple;
    fov: number;
}

export const CAMERA_PRESETS: CameraPreset[] = [
    {
        id: "overview",
        label: "MAP",
        pos: [19.8, 16.5, 25.2],
        target: [-0.8, 2.2, 0.0],
        fov: 32,
    },
    {
        id: "vault",
        label: "VAULT",
        pos: [13.5, 6.8, 12.2],
        target: [6.5, 1.9, 3.1],
        fov: 32,
    },
    {
        id: "hypercastle",
        label: "HYPERCASTLE",
        pos: [-14.8, 8.6, 1.4],
        target: [-5.8, 3.0, -6.4],
        fov: 32,
    },
    {
        id: "core",
        label: "SQLITE+NATS",
        pos: [5.5, 7.2, 11.4],
        target: [-0.2, 1.8, 0.2],
        fov: 32,
    },
    {
        id: "backend",
        label: "BACKEND",
        pos: [11.6, 8.8, -10.8],
        target: [4.2, 3.1, -3.5],
        fov: 32,
    },
    {
        id: "top",
        label: "TOP",
        pos: [0.0, 29.5, 10.5],
        target: [-0.8, 1.0, -0.4],
        fov: 34,
    },
];

export interface EngineCallbacks {
    onHoverChange?: (componentId: string | null) => void;
    onSelectChange?: (componentId: string | null) => void;
}

export class MotherboardEngine {
    private readonly container: HTMLElement;
    private readonly callbacks: EngineCallbacks;

    private readonly renderer: THREE.WebGLRenderer;
    private readonly labelRenderer: CSS2DRenderer;
    private readonly scene: THREE.Scene;
    private readonly camera: THREE.PerspectiveCamera;
    private readonly controls: OrbitControls;
    private readonly composer: EffectComposer;
    private readonly bloomPass: UnrealBloomPass;
    private readonly mats: MaterialBank;
    private readonly rigs = new Map<string, ComponentRig>();
    private readonly labels = new Map<string, { obj: CSS2DObject; el: HTMLDivElement }>();
    private readonly conduits: ConduitSystem;
    private readonly pickTargets: THREE.Object3D[] = [];
    private readonly raycaster = new THREE.Raycaster();
    private readonly pointer = new THREE.Vector2(-10, -10);
    private readonly clock = new THREE.Clock();
    private natsLight!: THREE.PointLight;
    private moatLight!: THREE.PointLight;
    private extLight!: THREE.PointLight;

    private currentFrame: TimelineFrame | null = null;
    private hoveredId: string | null = null;
    private selectedId: string | null = null;
    private labelMode: LabelMode = "hover";
    private bloomEnabled = true;
    private autoOrbit = false;

    // Smooth camera preset glide state
    private flyActive = false;
    private flyT = 0;
    private readonly flyStartPos = new THREE.Vector3();
    private readonly flyStartTarget = new THREE.Vector3();
    private readonly flyEndPos = new THREE.Vector3();
    private readonly flyEndTarget = new THREE.Vector3();

    private pointerDownPos = { x: 0, y: 0 };
    private rafId = 0;
    private disposed = false;

    constructor(
        container: HTMLElement,
        timeline: TimelineDocument,
        callbacks: EngineCallbacks = {},
    ) {
        this.container = container;
        this.callbacks = callbacks;

        const w = Math.max(1, container.clientWidth);
        const h = Math.max(1, container.clientHeight);

        this.renderer = new THREE.WebGLRenderer({
            antialias: true,
            powerPreference: "high-performance",
        });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.setSize(w, h);
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.12;
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        container.appendChild(this.renderer.domElement);

        this.labelRenderer = new CSS2DRenderer();
        this.labelRenderer.setSize(w, h);
        this.labelRenderer.domElement.style.position = "absolute";
        this.labelRenderer.domElement.style.inset = "0";
        this.labelRenderer.domElement.style.pointerEvents = "none";
        container.appendChild(this.labelRenderer.domElement);

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(P.bgDeep);
        this.scene.fog = new THREE.FogExp2(P.bgDeep, 0.0115);

        // Studio metallic reflections via RoomEnvironment PMREM
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        this.scene.environment = envTex;
        this.scene.environmentIntensity = 0.55;
        pmrem.dispose();

        const initCam = CAMERA_PRESETS[0];
        this.camera = new THREE.PerspectiveCamera(initCam.fov, w / h, 0.2, 220);
        this.camera.position.set(...initCam.pos);

        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.07;
        this.controls.maxPolarAngle = Math.PI * 0.485;
        this.controls.minDistance = 7;
        this.controls.maxDistance = 68;
        this.controls.target.set(...initCam.target);
        this.controls.update();

        // Cancel smooth fly-to immediately if user grabs camera
        this.controls.addEventListener("start", () => {
            this.flyActive = false;
        });

        // Studio lighting & soft shadows
        this.setupLightsAndFloor();

        // Post-processing: selective HDR bloom for glowing conduits & beacons
        this.composer = new EffectComposer(this.renderer);
        this.composer.addPass(new RenderPass(this.scene, this.camera));
        this.bloomPass = new UnrealBloomPass(
            new THREE.Vector2(w, h),
            0.22, // refined subtle glow without blowing out details
            0.36,
            0.96,
        );
        this.composer.addPass(this.bloomPass);
        this.composer.addPass(new OutputPass());

        // Materials, persistent component rigs, CSS2D labels, and conduits
        this.mats = createMaterialBank();
        for (const spec of Object.values(timeline.catalog.components)) {
            const rig = buildComponentRig(
                spec,
                this.mats,
                timeline.hypercastleDimensions,
            );
            this.scene.add(rig.root);
            this.rigs.set(spec.id, rig);
            this.pickTargets.push(...rig.pickMeshes);

            // Crisp DOM label attached via CSS2DRenderer (hidden by default unless hovered/selected/all!)
            const el = document.createElement("div");
            el.className = "tag-3d";
            el.style.borderLeftColor = spec.color;
            el.innerHTML = `<span class="tag-3d-name" style="color:${spec.color}">${spec.shortLabel}</span><span class="tag-3d-meta">${spec.port}</span>`;
            const labelObj = new CSS2DObject(el);
            labelObj.position.copy(rig.anchorWorld);
            labelObj.visible = false;
            this.scene.add(labelObj);
            this.labels.set(spec.id, { obj: labelObj, el });
        }

        this.conduits = createConduitSystem(
            timeline.catalog.components,
            timeline.catalog.edges,
        );
        this.scene.add(this.conduits.group);

        // Pointer + resize listeners
        this.renderer.domElement.addEventListener(
            "pointermove",
            this.onPointerMove,
        );
        this.renderer.domElement.addEventListener(
            "pointerdown",
            this.onPointerDown,
        );
        this.renderer.domElement.addEventListener("pointerup", this.onPointerUp);
        window.addEventListener("resize", this.onResize);

        this.animate();
    }

    private setupLightsAndFloor(): void {
        const hemi = new THREE.HemisphereLight(0xf6efe6, 0x223045, 0.55);
        this.scene.add(hemi);

        const key = new THREE.DirectionalLight(0xfff4e4, 2.2);
        key.position.set(16, 26, 12);
        key.castShadow = true;
        key.shadow.mapSize.set(2048, 2048);
        key.shadow.camera.near = 4;
        key.shadow.camera.far = 65;
        const d = 17;
        key.shadow.camera.left = -d;
        key.shadow.camera.right = d;
        key.shadow.camera.top = d;
        key.shadow.camera.bottom = -d;
        key.shadow.bias = -0.0005;
        this.scene.add(key);

        const fill = new THREE.DirectionalLight(P.cyan, 0.85);
        fill.position.set(-20, 12, 10);
        this.scene.add(fill);

        const rim = new THREE.DirectionalLight(P.pink, 0.52);
        rim.position.set(4, 10, -22);
        this.scene.add(rim);

        // Local architectural bounce lights (intensity scales with live subsystem presence!)
        this.natsLight = new THREE.PointLight(P.cyan, 0, 14, 1.8);
        this.natsLight.position.set(-0.5, 2.2, 0.2);
        this.scene.add(this.natsLight);

        this.moatLight = new THREE.PointLight(P.orangeEmber, 0, 11, 1.8);
        this.moatLight.position.set(6.5, 2.7, 3.3);
        this.scene.add(this.moatLight);

        this.extLight = new THREE.PointLight(P.pink, 0, 10, 1.8);
        this.extLight.position.set(-6.0, 3.8, -6.2);
        this.scene.add(this.extLight);

        // Studio matte dark reflective floor + subtle radial coordinate grid
        const floor = new THREE.Mesh(
            new THREE.PlaneGeometry(140, 140),
            new THREE.MeshStandardMaterial({
                color: 0x151313,
                metalness: 0.22,
                roughness: 0.62,
            }),
        );
        floor.rotation.x = -Math.PI / 2;
        floor.position.y = -0.02;
        floor.receiveShadow = true;
        floor.raycast = () => {};
        this.scene.add(floor);

        const grid = new THREE.GridHelper(64, 32, 0x3b4d6a, 0x26282b);
        grid.position.y = 0.0;
        const gMats = Array.isArray(grid.material)
            ? grid.material
            : [grid.material];
        for (const m of gMats) {
            m.transparent = true;
            m.opacity = 0.35;
        }
        grid.raycast = () => {};
        this.scene.add(grid);
    }

    public applyFrame(frame: TimelineFrame, immediate = false): void {
        const isFirst = this.currentFrame === null || immediate;
        this.currentFrame = frame;
        const changedSet = new Set(frame.changedIds);
        for (const [id, rig] of this.rigs.entries()) {
            rig.setTargetState(frame.components[id], changedSet.has(id), isFirst);
        }
        // Clear selection if selected component does not exist yet in this earlier frame
        if (this.selectedId && !frame.components[this.selectedId]) {
            this.setSelected(null);
        } else {
            this.conduits.setActiveEdges(frame.edges, this.selectedId);
        }
    }

    public setLabelMode(mode: LabelMode): void {
        this.labelMode = mode;
    }

    public setFlowEnabled(enabled: boolean): void {
        this.conduits.setFlowEnabled(enabled);
    }

    public setBloomEnabled(enabled: boolean): void {
        this.bloomEnabled = enabled;
    }

    public setAutoOrbit(enabled: boolean): void {
        this.autoOrbit = enabled;
        this.controls.autoRotate = enabled;
        // OrbitControls with deltaTime rotates by (2*PI / 60 * autoRotateSpeed) rad/s.
        // autoRotateSpeed = 2.0 completes one exact 360-degree orbit in 30 seconds.
        this.controls.autoRotateSpeed = 2.0;
    }

    public setSelected(componentId: string | null): void {
        if (this.selectedId === componentId) return;
        this.selectedId = componentId;
        if (this.currentFrame) {
            this.conduits.setActiveEdges(this.currentFrame.edges, this.selectedId);
        }
        this.callbacks.onSelectChange?.(componentId);
    }

    public focusComponent(componentId: string): void {
        const rig = this.rigs.get(componentId);
        if (!rig || !this.currentFrame?.components[componentId]) return;
        this.setSelected(componentId);
        const anchor = rig.anchorWorld.clone();
        const target = new THREE.Vector3(anchor.x, Math.max(1.2, anchor.y - 0.6), anchor.z);
        const offset = new THREE.Vector3(6.8, 5.4, 8.2);
        if (componentId === "ext-terraforms" || componentId === "ext-111k") {
            offset.set(-6.5, 4.6, 7.5);
        } else if (componentId === "obs-stack") {
            offset.set(4.0, 4.0, 14.5);
        } else if (componentId === "shared-core") {
            this.flyToPreset("overview");
            return;
        }
        this.startFly(target.clone().add(offset), target);
    }

    public flyToPreset(presetId: string, immediate = false): void {
        const preset = CAMERA_PRESETS.find((p) => p.id === presetId);
        if (!preset) return;
        this.camera.fov = preset.fov;
        this.camera.updateProjectionMatrix();
        const endPos = new THREE.Vector3(...preset.pos);
        const endTarget = new THREE.Vector3(...preset.target);
        if (immediate) {
            this.flyActive = false;
            this.camera.position.copy(endPos);
            this.controls.target.copy(endTarget);
            this.controls.update();
            return;
        }
        this.startFly(endPos, endTarget);
    }

    private startFly(endPos: THREE.Vector3, endTarget: THREE.Vector3): void {
        this.flyStartPos.copy(this.camera.position);
        this.flyStartTarget.copy(this.controls.target);
        this.flyEndPos.copy(endPos);
        this.flyEndTarget.copy(endTarget);
        this.flyT = 0;
        this.flyActive = true;
    }

    public getCameraSnapshot(): { pos: number[]; target: number[]; fov: number } {
        return {
            pos: [
                Number(this.camera.position.x.toFixed(2)),
                Number(this.camera.position.y.toFixed(2)),
                Number(this.camera.position.z.toFixed(2)),
            ],
            target: [
                Number(this.controls.target.x.toFixed(2)),
                Number(this.controls.target.y.toFixed(2)),
                Number(this.controls.target.z.toFixed(2)),
            ],
            fov: this.camera.fov,
        };
    }

    private pickComponentAt(clientX: number, clientY: number): string | null {
        const rect = this.renderer.domElement.getBoundingClientRect();
        this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        this.raycaster.setFromCamera(this.pointer, this.camera);
        const hits = this.raycaster.intersectObjects(this.pickTargets, false);
        for (const hit of hits) {
            const id = hit.object.userData.componentId as string | undefined;
            if (!id) continue;
            const rig = this.rigs.get(id);
            if (rig && rig.root.visible && rig.presence > 0.2) {
                return id;
            }
        }
        return null;
    }

    private readonly onPointerMove = (e: PointerEvent): void => {
        const hitId = this.pickComponentAt(e.clientX, e.clientY);
        if (hitId !== this.hoveredId) {
            this.hoveredId = hitId;
            this.renderer.domElement.style.cursor = hitId ? "pointer" : "grab";
            this.callbacks.onHoverChange?.(hitId);
        }
    };

    private readonly onPointerDown = (e: PointerEvent): void => {
        this.pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    private readonly onPointerUp = (e: PointerEvent): void => {
        const dist = Math.hypot(
            e.clientX - this.pointerDownPos.x,
            e.clientY - this.pointerDownPos.y,
        );
        if (dist > 6 || e.button !== 0) return;
        const hitId = this.pickComponentAt(e.clientX, e.clientY);
        this.setSelected(hitId);
    };

    private readonly onResize = (): void => {
        const w = Math.max(1, this.container.clientWidth);
        const h = Math.max(1, this.container.clientHeight);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(w, h);
        this.composer.setSize(w, h);
        this.bloomPass.resolution.set(w, h);
        this.labelRenderer.setSize(w, h);
    };

    private readonly animate = (): void => {
        if (this.disposed) return;
        this.rafId = requestAnimationFrame(this.animate);

        const dt = Math.min(0.05, this.clock.getDelta());
        const elapsed = this.clock.elapsedTime;

        if (this.flyActive) {
            this.flyT = Math.min(1, this.flyT + dt * 1.45);
            const ease = 1 - Math.pow(1 - this.flyT, 3);
            this.camera.position.lerpVectors(
                this.flyStartPos,
                this.flyEndPos,
                ease,
            );
            this.controls.target.lerpVectors(
                this.flyStartTarget,
                this.flyEndTarget,
                ease,
            );
            if (this.flyT >= 1) this.flyActive = false;
        }

        if (this.autoOrbit && !this.flyActive) {
            this.controls.autoRotate = true;
        }
        this.controls.update(dt);

        for (const [id, rig] of this.rigs.entries()) {
            const isHovered = id === this.hoveredId;
            const isSelected = id === this.selectedId;
            const focusDim = this.selectedId && !isSelected ? 0.35 : 1.0;
            rig.update(dt, elapsed, focusDim, isHovered, isSelected);

            const label = this.labels.get(id);
            if (label) {
                label.obj.position.copy(rig.anchorWorld);
                const active = rig.presence > 0.35;
                let show = false;
                if (active) {
                    if (this.labelMode === "all") {
                        // Omit chassis baseplate in 'all' mode to reduce noise
                        show = id !== "shared-core";
                    } else if (this.labelMode === "hover") {
                        show = isHovered || isSelected;
                    }
                }
                label.obj.visible = show;
                label.el.classList.toggle("is-selected", isSelected);
                label.el.classList.toggle("is-hovered", isHovered);
            }
        }

        // Modulate regional bounce lights by actual subsystem presence across history
        this.natsLight.intensity = 14 * (this.rigs.get("nats-broker")?.presence ?? 0);
        this.moatLight.intensity = 16 * (this.rigs.get("rust-supervisor")?.presence ?? 0);
        this.extLight.intensity = 12 * (this.rigs.get("ext-terraforms")?.presence ?? 0);

        this.conduits.update(dt, elapsed);

        if (this.bloomEnabled) {
            this.composer.render();
        } else {
            this.renderer.render(this.scene, this.camera);
        }
        this.labelRenderer.render(this.scene, this.camera);
    };

    public dispose(): void {
        this.disposed = true;
        cancelAnimationFrame(this.rafId);
        this.renderer.domElement.removeEventListener(
            "pointermove",
            this.onPointerMove,
        );
        this.renderer.domElement.removeEventListener(
            "pointerdown",
            this.onPointerDown,
        );
        this.renderer.domElement.removeEventListener(
            "pointerup",
            this.onPointerUp,
        );
        window.removeEventListener("resize", this.onResize);
        this.controls.dispose();
        for (const rig of this.rigs.values()) rig.dispose();
        this.conduits.dispose();
        this.mats.dispose();
        this.composer.dispose();
        this.renderer.dispose();
        this.renderer.domElement.remove();
        this.labelRenderer.domElement.remove();
    }
}
