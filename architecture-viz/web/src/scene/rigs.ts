import * as THREE from "three";
import type {
    ComponentRuntimeState,
    ComponentSpec,
} from "../protocol/timeline";
import { addCrispEdges, type MaterialBank } from "./materials";
import { ARTGOD_PALETTE as P } from "./palette";

export interface ComponentRig {
    id: string;
    spec: ComponentSpec;
    root: THREE.Group;
    pickMeshes: THREE.Object3D[];
    anchorWorld: THREE.Vector3;
    presence: number; // 0 (absent) .. 1 (fully deployed)
    highlightPulse: number; // decays after component changes in timeline
    setTargetState: (
        state: ComponentRuntimeState | undefined,
        changedInStep: boolean,
        immediate?: boolean,
    ) => void;
    update: (
        dt: number,
        elapsed: number,
        focusDim: number,
        isHovered: boolean,
        isSelected: boolean,
    ) => void;
    dispose: () => void;
}

const DUMMY = new THREE.Object3D();

function tagPickable(
    obj: THREE.Object3D,
    componentId: string,
    bucket: THREE.Object3D[],
): void {
    obj.userData.componentId = componentId;
    bucket.push(obj);
}

function makeHighlightWire(
    w: number,
    h: number,
    d: number,
    yOffset = 0,
): THREE.LineSegments {
    const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d));
    const mat = new THREE.LineBasicMaterial({
        color: P.yellow,
        transparent: true,
        opacity: 0,
        depthWrite: false,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.position.y = yOffset;
    lines.raycast = () => {};
    return lines;
}

/**
 * Builds one persistent, smoothly animated 3D rig for each motherboard component.
 */
export function buildComponentRig(
    spec: ComponentSpec,
    mats: MaterialBank,
    hypercastleDimensions: number[],
): ComponentRig {
    const root = new THREE.Group();
    root.name = `rig-${spec.id}`;
    root.position.set(spec.bay[0], spec.bay[1], spec.bay[2]);

    const pickMeshes: THREE.Object3D[] = [];
    const ownedGeos: THREE.BufferGeometry[] = [];
    const ownedMats: THREE.Material[] = [];

    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
        ownedGeos.push(g);
        return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
        ownedMats.push(m);
        return m;
    };

    const addBox = (
        parent: THREE.Object3D,
        w: number,
        h: number,
        d: number,
        mat: THREE.Material,
        x: number,
        y: number,
        z: number,
        edgeColor?: number,
        edgeOpacity = 0.48,
        pick = true,
    ) => {
        const mesh = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w, h, d)), mat);
        mesh.position.set(x, y, z);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        if (edgeColor !== undefined) {
            const e = addCrispEdges(mesh, edgeColor, edgeOpacity);
            ownedGeos.push(e.geometry);
            ownedMats.push(e.material as THREE.Material);
        }
        if (pick) tagPickable(mesh, spec.id, pickMeshes);
        parent.add(mesh);
        return mesh;
    };

    const addHex = (
        parent: THREE.Object3D,
        radius: number,
        height: number,
        mat: THREE.Material,
        x: number,
        y: number,
        z: number,
        rotY = 0,
        edgeColor?: number,
        edgeOpacity = 0.55,
        pick = true,
    ) => {
        const mesh = new THREE.Mesh(
            trackGeo(new THREE.CylinderGeometry(radius, radius, height, 6)),
            mat,
        );
        mesh.position.set(x, y, z);
        mesh.rotation.y = rotY;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        if (edgeColor !== undefined) {
            const e = addCrispEdges(mesh, edgeColor, edgeOpacity);
            ownedGeos.push(e.geometry);
            ownedMats.push(e.material as THREE.Material);
        }
        if (pick) tagPickable(mesh, spec.id, pickMeshes);
        parent.add(mesh);
        return mesh;
    };

    const bodyGroup = new THREE.Group();
    root.add(bodyGroup);

    let targetState: ComponentRuntimeState | undefined;
    let presence = 0;
    let highlightPulse = 0;
    let immediateSnap = false;
    let currentScale = 0.4;
    let currentCount = 1;
    let highlightBox = makeHighlightWire(2.2, 2.2, 2.2, 1.1);
    let anchorHeight = 2.4;
    let customUpdate: ((dt: number, elapsed: number) => void) | null = null;

    // -------------------------------------------------------------------------
    // ARCHETYPE BUILDERS (Permanent motherboard slots, in-place growth/upgrades)
    // -------------------------------------------------------------------------
    switch (spec.archetype) {
        case "chassis": {
            // Reset root to world origin for full board chassis
            root.position.set(0, 0, 0);
            // Main left+north substrate (@artgod/shared PCB backplane)
            addBox(bodyGroup, 14.8, 0.5, 13.8, mats.obsidianPlinth, -2.2, 0.25, -0.4, P.blue, 0.36, true);
            addBox(bodyGroup, 7.0, 0.5, 7.2, mats.obsidianPlinth, 5.2, 0.25, -3.7, P.blue, 0.36, true);
            // Machined perimeter titanium rails
            addBox(bodyGroup, 0.28, 0.64, 14.1, mats.steelBlue, -9.65, 0.32, -0.4, P.cyan, 0.55, false);
            addBox(bodyGroup, 18.4, 0.64, 0.28, mats.steelBlue, -0.5, 0.32, -7.35, P.cyan, 0.55, false);
            // Subtle PCB etching grid on board top
            const gridMat = trackMat(
                new THREE.LineBasicMaterial({
                    color: P.blue,
                    transparent: true,
                    opacity: 0.18,
                }),
            );
            const gPts: number[] = [];
            for (let gx = -9; gx <= 8; gx += 1.0) {
                const zEnd = gx > 4.8 ? -0.2 : 6.4;
                gPts.push(gx, 0.515, -7.1, gx, 0.515, zEnd);
            }
            for (let gz = -7; gz <= 6; gz += 1.0) {
                const xEnd = gz > -0.2 ? 5.0 : 8.6;
                gPts.push(-9.4, 0.515, gz, xEnd, 0.515, gz);
            }
            const gGeo = trackGeo(new THREE.BufferGeometry());
            gGeo.setAttribute("position", new THREE.Float32BufferAttribute(gPts, 3));
            const gridLines = new THREE.LineSegments(gGeo, gridMat);
            gridLines.raycast = () => {};
            bodyGroup.add(gridLines);

            // Carved dark security moat recess (Southeast quadrant)
            addBox(bodyGroup, 7.8, 0.1, 6.8, mats.obsidianDark, 6.2, 0.05, 3.4, P.orange, 0.22, false);
            // Glowing ember security boundary lip along the moat split
            const lipA = addBox(bodyGroup, 3.6, 0.07, 0.08, mats.orangeGlow, 6.95, 0.54, -0.1, undefined, 0, false);
            const lipB = addBox(bodyGroup, 0.08, 0.07, 6.65, mats.orangeGlow, 5.2, 0.54, 3.2, undefined, 0, false);
            lipA.castShadow = false;
            lipB.castShadow = false;

            highlightBox = makeHighlightWire(18.8, 0.8, 14.3, 0.35);
            anchorHeight = 1.0;
            presence = 1; // Chassis is always grounded
            break;
        }

        case "edge_connector": {
            const colHex = Number(spec.color.replace("#", "0x"));
            const glowMat =
                spec.id === "ext-rpc"
                    ? mats.cyanGlow
                    : spec.id === "ext-opensea"
                      ? mats.yellowGlow
                      : spec.id === "ext-vvv"
                        ? mats.pinkGlow
                        : mats.ceramicSand;
            addBox(bodyGroup, 1.7, 1.1, 1.9, mats.obsidianStruct, 0, 0.0, 0, colHex, 0.55);
            const cap = addBox(bodyGroup, 0.72, 0.9, 1.25, glowMat, 0, 0.65, 0, P.ice, 0.25);
            for (const dz of [-0.42, 0, 0.42]) {
                addBox(bodyGroup, 2.2, 0.08, 0.08, glowMat, 1.9, 0.05, dz, undefined, 0, false);
            }
            highlightBox = makeHighlightWire(2.1, 1.9, 2.2, 0.35);
            anchorHeight = 1.45;
            customUpdate = (_dt, elapsed) => {
                cap.position.y = 0.62 + Math.sin(elapsed * 2.2 + spec.bay[2]) * 0.035;
            };
            break;
        }

        case "sqlite_monolith": {
            // Plinth base
            addBox(bodyGroup, 3.7, 0.24, 6.1, mats.slateBlue, 0, 0.06, 0, P.cyan, 0.5);
            // Instanced stacked migration plates (up to 46 visual plates = 92 migrations!)
            const MAX_PLATES = 46;
            const plateGeo = trackGeo(new THREE.BoxGeometry(1, 1, 1));
            const plateMat = trackMat(
                new THREE.MeshStandardMaterial({
                    color: 0xffffff,
                    metalness: 0.46,
                    roughness: 0.34,
                }),
            );
            const inst = new THREE.InstancedMesh(plateGeo, plateMat, MAX_PLATES);
            inst.castShadow = true;
            inst.receiveShadow = true;
            tagPickable(inst, spec.id, pickMeshes);
            bodyGroup.add(inst);

            // Color each stratum (alternating steel-blue / obsidian / glowing cyan WAL seams)
            const cBlue = new THREE.Color(P.blue);
            const cObs = new THREE.Color(P.obsidian);
            const cCyan = new THREE.Color(P.cyan).multiplyScalar(1.6);
            for (let i = 0; i < MAX_PLATES; i++) {
                const isWal = i % 7 === 3;
                inst.setColorAt(i, isWal ? cCyan : i % 2 === 0 ? cBlue : cObs);
            }
            if (inst.instanceColor) inst.instanceColor.needsUpdate = true;

            // Frosted top schema tablet floating cleanly on top of the active stack
            const topCap = addBox(bodyGroup, 2.55, 0.16, 4.1, mats.iceGlass, 0, 0.6, 0, P.cyan, 0.72);
            highlightBox = makeHighlightWire(4.0, 3.8, 6.4, 1.8);
            anchorHeight = 3.5;

            let shownPlates = 1;
            customUpdate = (dt) => {
                const targetMig = Math.max(1, targetState?.count ?? 1);
                const targetPlates = Math.max(
                    2,
                    Math.min(MAX_PLATES, Math.round(targetMig * 0.5)),
                );
                shownPlates = immediateSnap
                    ? targetPlates
                    : shownPlates + (targetPlates - shownPlates) * Math.min(1, dt * 7);
                const visCount = Math.max(1, Math.ceil(shownPlates));
                for (let i = 0; i < MAX_PLATES; i++) {
                    if (i < visCount) {
                        const frac = i === visCount - 1 ? Math.min(1, shownPlates - i) : 1;
                        const shrink = i > 32 ? (i - 32) * 0.032 : 0;
                        const y = 0.24 + i * 0.064;
                        DUMMY.position.set(0, y, 0);
                        DUMMY.rotation.set(0, 0, 0);
                        DUMMY.scale.set(
                            (3.15 - shrink) * (0.85 + 0.15 * frac),
                            0.044 * Math.max(0.05, frac),
                            (5.15 - shrink * 1.45) * (0.85 + 0.15 * frac),
                        );
                    } else {
                        DUMMY.position.set(0, -10, 0);
                        DUMMY.scale.set(0.001, 0.001, 0.001);
                    }
                    DUMMY.updateMatrix();
                    inst.setMatrixAt(i, DUMMY.matrix);
                }
                inst.instanceMatrix.needsUpdate = true;
                const stackTop = 0.24 + shownPlates * 0.064 + 0.14;
                topCap.position.y = stackTop;
                anchorHeight = stackTop + 0.45;
            };
            break;
        }

        case "media_vault": {
            addBox(bodyGroup, 2.9, 1.0, 1.9, mats.obsidianStruct, 0, 0.5, 0, P.sand, 0.45);
            for (let i = 0; i < 4; i++) {
                addBox(bodyGroup, 2.45, 0.1, 1.5, mats.ceramicSand, 0, 0.22 + i * 0.23, 0, P.ice, 0.35);
            }
            addBox(bodyGroup, 2.1, 0.06, 1.25, mats.cyanGlowSoft, 0, 1.05, 0, undefined, 0, false);
            highlightBox = makeHighlightWire(3.2, 1.4, 2.2, 0.6);
            anchorHeight = 1.4;
            break;
        }

        case "nats_spine": {
            // Base channel housing
            addBox(bodyGroup, 1.95, 0.3, 12.5, mats.obsidianDark, 0, 0.02, 0, P.cyan, 0.45);
            // 22 physical luminous queue rails (11 dual-tier pairs across X!)
            const MAX_RAILS = 22;
            const railGeo = trackGeo(new THREE.BoxGeometry(0.036, 0.034, 12.0));
            const railMat = trackMat(
                new THREE.MeshStandardMaterial({
                    color: 0xffffff,
                    emissive: 0x3b6e82,
                    emissiveIntensity: 0.75,
                    metalness: 0.25,
                    roughness: 0.28,
                }),
            );
            const rails = new THREE.InstancedMesh(railGeo, railMat, MAX_RAILS);
            tagPickable(rails, spec.id, pickMeshes);
            bodyGroup.add(rails);

            const cCyan = new THREE.Color(P.cyan);
            const cBlue = new THREE.Color(P.blue);
            const cOrange = new THREE.Color(P.orangeEmber);
            const cPink = new THREE.Color(P.pink);
            for (let i = 0; i < MAX_RAILS; i++) {
                const col =
                    i === 21
                        ? cPink
                        : i === 20
                          ? cOrange
                          : i % 2 === 0
                            ? cCyan
                            : cBlue;
                rails.setColorAt(i, col);
            }
            if (rails.instanceColor) rails.instanceColor.needsUpdate = true;

            // Translucent cyan bridge arches
            for (const az of [-3.9, 0, 3.9]) {
                addBox(bodyGroup, 2.12, 0.5, 0.44, mats.cyanGlass, 0, 0.42, az, P.cyan, 0.65);
            }
            highlightBox = makeHighlightWire(2.3, 1.0, 12.8, 0.35);
            anchorHeight = 1.1;

            let activeRails = 1;
            customUpdate = (dt) => {
                const targetQ = Math.max(0, Math.min(MAX_RAILS, targetState?.count ?? 0));
                activeRails = immediateSnap
                    ? targetQ
                    : activeRails + (targetQ - activeRails) * Math.min(1, dt * 8);
                for (let i = 0; i < MAX_RAILS; i++) {
                    const colIdx = Math.floor(i / 2);
                    const tier = i % 2;
                    const rx = -0.78 + colIdx * 0.156;
                    const ry = tier === 0 ? 0.28 : 0.20;
                    const lit = Math.max(0, Math.min(1, activeRails - i));
                    DUMMY.position.set(rx, ry, 0);
                    DUMMY.rotation.set(0, 0, 0);
                    DUMMY.scale.set(
                        0.4 + 0.6 * lit,
                        0.3 + 0.7 * lit,
                        Math.max(0.001, lit),
                    );
                    DUMMY.updateMatrix();
                    rails.setMatrixAt(i, DUMMY.matrix);
                }
                rails.instanceMatrix.needsUpdate = true;
            };
            break;
        }

        case "worker_die": {
            const bodyMat =
                spec.id === "idx-bootstrap"
                    ? mats.ceramicSand
                    : spec.id === "idx-ext"
                      ? mats.pinkMetal
                      : spec.id === "idx-dlq"
                        ? mats.obsidianStruct
                        : spec.id === "idx-sync" ||
                            spec.id === "idx-domain" ||
                            spec.id === "idx-os-reconcile"
                          ? mats.steelBlue
                          : spec.id === "idx-os-stream" ||
                              spec.id === "idx-os-boot"
                            ? mats.deepBlue
                            : mats.slateBlue;
            const capMat =
                spec.color === "#f6e518"
                    ? mats.yellowGlow
                    : spec.color === "#ec7e15"
                      ? mats.orangeGlow
                      : spec.color === "#f9a4cb"
                        ? mats.pinkGlow
                        : spec.color === "#f8fefe"
                          ? mats.iceGlow
                          : mats.cyanGlow;
            const baseHeight =
                spec.id === "idx-domain"
                    ? 2.95
                    : spec.id === "idx-sync"
                      ? 2.45
                      : spec.id === "idx-bootstrap"
                        ? 2.15
                        : spec.id === "idx-os-stream"
                          ? 2.1
                          : spec.id === "idx-dlq"
                            ? 1.15
                            : 1.85;

            // Plinth collar
            addBox(bodyGroup, 1.56, 0.18, 1.56, mats.obsidianStruct, 0, 0.09, 0, P.blue, 0.4);
            // Scalable silicon tower
            const towerGroup = new THREE.Group();
            towerGroup.position.y = 0.18;
            bodyGroup.add(towerGroup);

            addBox(towerGroup, 1.38, baseHeight, 1.38, bodyMat, 0, baseHeight * 0.5, 0, P.cyan, 0.42);
            const bands = Math.max(2, Math.floor(baseHeight * 1.6));
            for (let i = 1; i < bands; i++) {
                addBox(
                    towerGroup,
                    1.46,
                    0.055,
                    1.46,
                    mats.obsidianDark,
                    0,
                    (baseHeight * i) / bands,
                    0,
                    undefined,
                    0,
                    false,
                );
            }
            if (baseHeight >= 2.2) {
                addBox(
                    towerGroup,
                    1.56,
                    baseHeight * 0.8,
                    0.24,
                    mats.obsidianDark,
                    0,
                    baseHeight * 0.5,
                    0,
                    undefined,
                    0,
                    false,
                );
            }
            addBox(towerGroup, 0.98, 0.1, 0.98, capMat, 0, baseHeight + 0.05, 0, undefined, 0, false);

            // PCB trace line to NATS spine at X = -2.2
            const traceLen = Math.max(0.2, -2.25 - (spec.bay[0] + 0.78));
            if (traceLen > 0.25) {
                addBox(
                    bodyGroup,
                    traceLen,
                    0.045,
                    0.07,
                    mats.cyanGlowSoft,
                    0.78 + traceLen * 0.5,
                    0.12,
                    0,
                    undefined,
                    0,
                    false,
                );
            }

            highlightBox = makeHighlightWire(1.85, baseHeight + 0.6, 1.85, (baseHeight + 0.4) * 0.5);
            anchorHeight = baseHeight + 0.65;

            customUpdate = () => {
                const sy = 0.55 + 0.45 * currentScale;
                towerGroup.scale.y = sy;
                anchorHeight = 0.25 + baseHeight * sy + 0.45;
            };
            break;
        }

        case "hypercastle": {
            // CONTRACT-ACCURATE 20-LEVEL TERRAFORMS HYPERCASTLE!
            // Uses TERRAFORMS_LEVEL_DIMENSIONS directly:
            // [4, 8, 8, 16, 16, 24, 24, 24, 16, 32, 32, 16, 48, 48, 24, 24, 16, 8, 8, 4]
            const dims = hypercastleDimensions;
            const maxDim = Math.max(...dims, 48);
            const footprintMax = 2.75; // 48x48 wide mid-section in world units
            const levelPitch = 0.23;
            const levelHeight = 0.145;

            // Raised terraced pavilion plinth so all 20 levels read clearly above neighboring dies
            addBox(bodyGroup, 3.1, 0.48, 3.1, mats.obsidianStruct, 0, 0.12, 0, P.pink, 0.55);
            addBox(bodyGroup, 2.35, 0.2, 2.35, mats.obsidianDark, 0, 0.46, 0, P.cyan, 0.4);

            const levelMeshes: THREE.Mesh[] = [];
            const levelMatCycle = [
                mats.slateBlue,
                mats.steelBlue,
                mats.ceramicSand,
                mats.pinkMetal,
                mats.cyanMetal,
            ];

            for (let i = 0; i < dims.length; i++) {
                const dim = dims[i];
                const worldW = (dim / maxDim) * footprintMax;
                // Keep narrow 4x4 tip cleanly readable (minimum visual slab width 0.34)
                const w = Math.max(0.34, worldW);
                const y = 0.68 + i * levelPitch;
                const mat =
                    i === 12 || i === 13
                        ? mats.pinkMetal // signature 48x48 widest levels!
                        : i === 0 || i === 19
                          ? mats.yellowGlow
                          : levelMatCycle[i % levelMatCycle.length];
                const slab = addBox(
                    bodyGroup,
                    w,
                    levelHeight,
                    w,
                    mat,
                    0,
                    y,
                    0,
                    i === 12 || i === 13 ? P.pink : P.ice,
                    i === 12 || i === 13 ? 0.85 : 0.48,
                );
                slab.rotation.y = Math.PI / 4; // iconic diamond isometric orientation!
                levelMeshes.push(slab);
            }

            const totalH = dims.length * levelPitch;
            highlightBox = makeHighlightWire(
                3.4,
                totalH + 0.75,
                3.4,
                0.45 + totalH * 0.5,
            );
            anchorHeight = 0.68 + totalH + 0.35;

            let shownLevels = 6;
            customUpdate = (dt) => {
                const targetLevels =
                    targetState?.variant === "hypercastle_20" ? dims.length : 6;
                shownLevels = immediateSnap
                    ? targetLevels
                    : shownLevels + (targetLevels - shownLevels) * Math.min(1, dt * 6);
                for (let i = 0; i < levelMeshes.length; i++) {
                    const f = Math.max(0, Math.min(1, shownLevels - i));
                    const m = levelMeshes[i];
                    m.visible = f > 0.02;
                    m.scale.set(0.3 + 0.7 * f, Math.max(0.01, f), 0.3 + 0.7 * f);
                }
                const topY = 0.68 + Math.max(1, shownLevels) * levelPitch;
                anchorHeight = topY + 0.35;
            };
            break;
        }

        case "ext_crystal": {
            addBox(bodyGroup, 1.9, 0.26, 1.9, mats.obsidianStruct, 0, 0.0, 0, P.pink, 0.5);
            const inner = addHex(bodyGroup, 0.64, 2.05, mats.pinkMetal, 0, 1.15, 0, 0, P.pink, 0.65);
            const shell = addHex(bodyGroup, 0.88, 2.38, mats.pinkGlass, 0, 1.25, 0, Math.PI / 6, P.pink, 0.82);
            const gem = new THREE.Mesh(
                trackGeo(new THREE.OctahedronGeometry(0.22)),
                mats.yellowGlow,
            );
            gem.position.y = 2.65;
            bodyGroup.add(gem);
            highlightBox = makeHighlightWire(2.2, 3.1, 2.2, 1.45);
            anchorHeight = 3.05;
            customUpdate = (_dt, elapsed) => {
                gem.rotation.y = elapsed * 1.4;
                shell.rotation.y = Math.PI / 6 + Math.sin(elapsed * 0.6) * 0.1;
                inner.scale.y = 0.75 + 0.25 * currentScale;
            };
            break;
        }

        case "hex_backend": {
            // Plinth
            addHex(bodyGroup, 2.6, 0.36, mats.slateBlue, 0, 0.15, 0, 0, P.cyan, 0.52);

            // Variant A: Early pre-hexagonal monolithic API block (Jan - Feb 22, 2026)
            const monolithGroup = new THREE.Group();
            addBox(monolithGroup, 2.6, 1.65, 2.6, mats.obsidianStruct, 0, 1.15, 0, P.ice, 0.5);
            addBox(monolithGroup, 1.8, 0.12, 1.8, mats.cyanGlowSoft, 0, 2.04, 0, undefined, 0, false);
            bodyGroup.add(monolithGroup);

            // Variant B: Hexagonal Ports & Adapters Glass Prism (Feb 23, 2026 -> Now)
            const hexGroup = new THREE.Group();
            bodyGroup.add(hexGroup);
            addHex(hexGroup, 2.36, 2.35, mats.iceGlass, 0, 1.55, 0, 0, P.cyan, 0.78);
            // Glowing top & bottom hex rings
            const ringGeo = trackGeo(new THREE.TorusGeometry(2.34, 0.042, 8, 6));
            const topRing = new THREE.Mesh(ringGeo, mats.cyanGlow);
            topRing.rotation.x = Math.PI / 2;
            topRing.position.y = 2.72;
            hexGroup.add(topRing);
            const botRing = new THREE.Mesh(ringGeo, mats.cyanGlowSoft);
            botRing.rotation.x = Math.PI / 2;
            botRing.position.y = 0.4;
            hexGroup.add(botRing);

            // Central core prism + 12 dynamic chrome use-case pillars growing with real use-case count!
            addHex(hexGroup, 0.66, 2.05, mats.iceChrome, 0, 1.48, 0, Math.PI / 6, P.ice, 0.45);
            const pillars: THREE.Mesh[] = [];
            for (let i = 0; i < 12; i++) {
                const a = (i / 12) * Math.PI * 2;
                const r = 1.38;
                const h = 1.05 + (i % 3) * 0.36;
                const m = addBox(
                    hexGroup,
                    0.34,
                    h,
                    0.34,
                    i % 2 === 0 ? mats.iceChrome : mats.steelBlue,
                    Math.cos(a) * r,
                    0.38 + h * 0.5,
                    Math.sin(a) * r,
                    P.cyan,
                    0.4,
                );
                m.rotation.y = -a;
                pillars.push(m);
            }

            highlightBox = makeHighlightWire(5.2, 3.2, 5.2, 1.55);
            anchorHeight = 3.1;

            let hexMix = 0;
            customUpdate = (dt) => {
                const isHex = targetState?.variant === "hexagonal";
                hexMix = immediateSnap
                    ? isHex
                        ? 1
                        : 0
                    : hexMix + ((isHex ? 1 : 0) - hexMix) * Math.min(1, dt * 6);
                monolithGroup.visible = hexMix < 0.95;
                monolithGroup.scale.setScalar(Math.max(0.001, 1 - hexMix));
                hexGroup.visible = hexMix > 0.05;
                hexGroup.scale.setScalar(Math.max(0.001, hexMix));

                const ucRatio = Math.min(1, (targetState?.count ?? 6) / 85);
                const visiblePillars = Math.max(2, Math.round(ucRatio * pillars.length));
                for (let i = 0; i < pillars.length; i++) {
                    const p = pillars[i];
                    const show = i < visiblePillars;
                    const targetSy = show ? 0.45 + 0.55 * ucRatio : 0.001;
                    p.scale.y += (targetSy - p.scale.y) * Math.min(1, dt * 7);
                    p.visible = p.scale.y > 0.02;
                }
            };
            break;
        }

        case "cache_buffer": {
            addBox(bodyGroup, 1.5, 0.22, 2.2, mats.obsidianStruct, 0, 0.11, 0, P.cyan, 0.5);
            for (const dz of [-0.55, 0.55]) {
                addBox(bodyGroup, 0.95, 1.25, 0.85, mats.cyanGlass, 0, 0.85, dz, P.cyan, 0.78);
                addBox(bodyGroup, 0.44, 0.82, 0.44, mats.cyanGlowSoft, 0, 0.82, dz, undefined, 0, false);
            }
            highlightBox = makeHighlightWire(1.8, 1.8, 2.5, 0.85);
            anchorHeight = 1.8;
            break;
        }

        case "userland_deck": {
            // Floating frosted glass deck
            addBox(bodyGroup, 5.2, 0.16, 4.7, mats.iceGlass, 0, 0, 0, P.cyan, 0.72);
            addBox(bodyGroup, 5.0, 0.09, 4.5, mats.obsidianStruct, 0, -0.11, 0, P.blue, 0.45);

            // 7x7 Miniature 3D Isometric Blockspace Explorer grid (sprouts when Blockspace lands!)
            const gridGroup = new THREE.Group();
            gridGroup.position.y = 0.08;
            bodyGroup.add(gridGroup);

            const N = 7;
            const step = 0.58;
            const half = ((N - 1) * step) / 2;
            const tileGeo = trackGeo(new THREE.BoxGeometry(0.49, 1, 0.49));
            const tileMat = trackMat(
                new THREE.MeshStandardMaterial({
                    color: 0xffffff,
                    metalness: 0.25,
                    roughness: 0.36,
                }),
            );
            const tiles = new THREE.InstancedMesh(tileGeo, tileMat, N * N);
            tagPickable(tiles, spec.id, pickMeshes);
            gridGroup.add(tiles);

            const tileHeights: number[] = [];
            for (let r = 0; r < N; r++) {
                for (let c = 0; c < N; c++) {
                    const idx = r * N + c;
                    let col = new THREE.Color(P.slateBlue);
                    let h = 0.1;
                    if (idx >= N * N - 9) {
                        col = new THREE.Color(P.cyan).multiplyScalar(1.35);
                        h = 0.2;
                    } else if (idx > 14 && idx % 5 !== 0) {
                        col = new THREE.Color(P.blue);
                        h = 0.15;
                    } else if (idx > 10 && idx % 3 === 0) {
                        col = new THREE.Color(P.sand);
                        h = 0.12;
                    } else {
                        col = new THREE.Color(P.obsidian);
                        h = 0.07;
                    }
                    if (r === 2 && c === 2) {
                        col = new THREE.Color(P.pink).multiplyScalar(1.65); // deployment marker
                        h = 0.36;
                    } else if (r === 4 && c === 4) {
                        col = new THREE.Color(P.yellow).multiplyScalar(1.65); // anchor marker
                        h = 0.36;
                    } else if (r === 5 && c === 3) {
                        col = new THREE.Color(P.orangeEmber).multiplyScalar(1.65); // selected range
                        h = 0.28;
                    }
                    tiles.setColorAt(idx, col);
                    tileHeights.push(h);
                }
            }
            if (tiles.instanceColor) tiles.instanceColor.needsUpdate = true;

            // Simple pre-Blockspace UI tiles
            const simpleBars = new THREE.Group();
            addBox(simpleBars, 3.6, 0.08, 0.55, mats.steelBlue, 0, 0.14, -1.2, P.cyan, 0.5, false);
            addBox(simpleBars, 3.6, 0.08, 2.2, mats.slateBlue, 0, 0.14, 0.45, P.blue, 0.4, false);
            bodyGroup.add(simpleBars);

            highlightBox = makeHighlightWire(5.5, 0.9, 5.0, 0.15);
            anchorHeight = 0.7;

            let bsMix = 0;
            customUpdate = (dt) => {
                const hasBs =
                    targetState?.variant === "blockspace" ||
                    targetState?.variant === "blockspace_and_bidding";
                bsMix = immediateSnap
                    ? hasBs
                        ? 1
                        : 0
                    : bsMix + ((hasBs ? 1 : 0) - bsMix) * Math.min(1, dt * 6);
                simpleBars.visible = bsMix < 0.92;
                simpleBars.scale.y = Math.max(0.01, 1 - bsMix);
                gridGroup.visible = bsMix > 0.04;
                for (let r = 0; r < N; r++) {
                    for (let c = 0; c < N; c++) {
                        const idx = r * N + c;
                        const h = tileHeights[idx] * Math.max(0.01, bsMix);
                        DUMMY.position.set(c * step - half, h * 0.5, r * step - half);
                        DUMMY.rotation.set(0, 0, 0);
                        DUMMY.scale.set(1, h, 1);
                        DUMMY.updateMatrix();
                        tiles.setMatrixAt(idx, DUMMY.matrix);
                    }
                }
                tiles.instanceMatrix.needsUpdate = true;
            };
            break;
        }

        case "hosted_deck": {
            addBox(bodyGroup, 3.2, 0.14, 2.2, mats.iceGlass, 0, 0, 0, P.cyan, 0.72);
            addBox(bodyGroup, 3.0, 0.08, 2.0, mats.steelBlue, 0, -0.09, 0, P.blue, 0.45);
            addBox(bodyGroup, 2.1, 0.07, 1.15, mats.cyanGlowSoft, 0, 0.12, 0, undefined, 0, false);
            highlightBox = makeHighlightWire(3.5, 0.65, 2.5, 0.05);
            anchorHeight = 0.55;
            break;
        }

        case "admin_deck": {
            addBox(bodyGroup, 2.75, 0.14, 2.3, mats.orangeGlass, 0, 0, 0, P.orange, 0.85);
            addBox(bodyGroup, 2.6, 0.08, 2.16, mats.obsidianDark, 0, -0.09, 0, P.orange, 0.4);
            addBox(bodyGroup, 1.45, 0.08, 0.85, mats.yellowGlow, 0, 0.12, -0.35, undefined, 0, false);
            const walletTab = addBox(bodyGroup, 0.9, 0.08, 0.55, mats.pinkGlow, -0.5, 0.12, 0.52, undefined, 0, false);
            const botTab = addBox(bodyGroup, 0.9, 0.08, 0.55, mats.orangeGlow, 0.55, 0.12, 0.52, undefined, 0, false);
            highlightBox = makeHighlightWire(3.0, 0.7, 2.6, 0.05);
            anchorHeight = 0.55;
            customUpdate = () => {
                const full = targetState?.variant === "full_control_plane";
                walletTab.visible = full;
                botTab.visible = full;
            };
            break;
        }

        case "obs_gantry": {
            // Reset root to world origin so stanchions ground directly to motherboard back corners!
            root.position.set(0, 0, 0);
            const gY = 6.2;
            const gZ = -7.25;
            // Left and right grounded dark steel stanchions
            const makeStrut = (x0: number, x1: number) => {
                const a = new THREE.Vector3(x0, 0.5, gZ);
                const b = new THREE.Vector3(x1, gY, gZ);
                const len = a.distanceTo(b);
                const m = new THREE.Mesh(
                    trackGeo(new THREE.CylinderGeometry(0.13, 0.15, len, 10)),
                    mats.obsidianStruct,
                );
                m.position.copy(a).add(b).multiplyScalar(0.5);
                m.quaternion.setFromUnitVectors(
                    new THREE.Vector3(0, 1, 0),
                    b.clone().sub(a).normalize(),
                );
                m.castShadow = true;
                tagPickable(m, spec.id, pickMeshes);
                bodyGroup.add(m);
            };
            makeStrut(-9.2, -8.6);
            makeStrut(8.3, 7.8);

            // Overhead beam + blue telemetry bus rail
            addBox(bodyGroup, 16.6, 0.22, 0.42, mats.obsidianDark, -0.4, gY, gZ, P.blue, 0.55);
            addBox(bodyGroup, 16.2, 0.07, 0.07, mats.blueGlow, -0.4, gY + 0.15, gZ, undefined, 0, false);

            // 6 telemetry pods (Grafana, Loki, Alloy, Prometheus, Tempo, Pyroscope) lighting up by real history!
            const pods: THREE.Group[] = [];
            for (let i = 0; i < 6; i++) {
                const pg = new THREE.Group();
                const ox = -6.4 + i * 2.4;
                pg.position.set(ox, gY + 0.18, gZ);
                addHex(pg, 0.36, 0.34, mats.slateBlue, 0, 0, 0, 0, P.cyan, 0.6);
                const led = new THREE.Mesh(
                    trackGeo(new THREE.SphereGeometry(0.1, 12, 10)),
                    i % 2 === 0 ? mats.cyanGlow : mats.yellowGlow,
                );
                led.position.y = 0.26;
                pg.add(led);
                bodyGroup.add(pg);
                pods.push(pg);
            }

            highlightBox = makeHighlightWire(17.2, 1.1, 1.1, gY + 0.1);
            highlightBox.position.set(-0.4, gY + 0.1, gZ);
            anchorHeight = gY + 0.85;
            // Override anchorWorld X/Z cleanly in update
            customUpdate = (dt) => {
                const activePods = Math.max(1, Math.min(6, targetState?.count ?? 6));
                for (let i = 0; i < pods.length; i++) {
                    const targetS = i < activePods ? 1 : 0.001;
                    const p = pods[i];
                    const next = p.scale.x + (targetS - p.scale.x) * Math.min(1, dt * 7);
                    p.scale.setScalar(next);
                    p.visible = next > 0.04;
                }
            };
            break;
        }

        case "rust_vault": {
            addBox(bodyGroup, 3.1, 0.7, 2.7, mats.obsidianDark, 0, 0, 0, P.orange, 0.55);
            addBox(bodyGroup, 2.45, 1.5, 2.1, mats.orangeArmor, 0, 1.1, 0, P.orange, 0.78);
            // Armored vertical fortress ribs
            for (const rx of [-0.95, 0, 0.95]) {
                addBox(bodyGroup, 0.18, 1.62, 0.12, mats.obsidianDark, rx, 1.1, 1.09, undefined, 0, false);
                addBox(bodyGroup, 0.18, 1.62, 0.12, mats.obsidianDark, rx, 1.1, -1.09, undefined, 0, false);
            }
            const seal = new THREE.Mesh(
                trackGeo(new THREE.SphereGeometry(0.4, 18, 14)),
                mats.pinkGlow,
            );
            seal.position.y = 1.15;
            bodyGroup.add(seal);
            highlightBox = makeHighlightWire(3.4, 2.5, 3.0, 0.95);
            anchorHeight = 2.05;
            break;
        }

        case "prompt_cube": {
            addBox(bodyGroup, 1.65, 0.98, 1.52, mats.orangeGlass, 0, 0.55, 0, P.orange, 0.92);
            addBox(bodyGroup, 1.0, 0.54, 0.92, mats.obsidianStruct, 0, 0.55, 0, P.pink, 0.6);
            const core = addBox(bodyGroup, 0.62, 0.16, 0.62, mats.pinkGlow, 0, 0.58, 0, undefined, 0, false);
            highlightBox = makeHighlightWire(2.0, 1.35, 1.85, 0.55);
            anchorHeight = 1.35;
            customUpdate = (_dt, elapsed) => {
                core.position.y = 0.58 + Math.sin(elapsed * 3.0) * 0.04;
            };
            break;
        }

        case "secret_bridge": {
            // Reset root to world origin so the arch spans exactly Vault -> Bot across the moat!
            root.position.set(0, 0, 0);
            const pts = [
                new THREE.Vector3(7.7, 1.55, 2.7),
                new THREE.Vector3(7.7, 2.68, 3.15),
                new THREE.Vector3(5.6, 2.68, 3.98),
                new THREE.Vector3(5.6, 2.25, 4.3),
            ];
            const outerSegs: THREE.Mesh[] = [];
            const innerSegs: THREE.Mesh[] = [];
            for (let i = 0; i < pts.length - 1; i++) {
                const a = pts[i];
                const b = pts[i + 1];
                const len = a.distanceTo(b);
                const mid = a.clone().add(b).multiplyScalar(0.5);
                const q = new THREE.Quaternion().setFromUnitVectors(
                    new THREE.Vector3(0, 1, 0),
                    b.clone().sub(a).normalize(),
                );
                const mOuter = new THREE.Mesh(
                    trackGeo(new THREE.CylinderGeometry(0.115, 0.115, len, 12)),
                    mats.orangeGlow,
                );
                mOuter.position.copy(mid);
                mOuter.quaternion.copy(q);
                tagPickable(mOuter, spec.id, pickMeshes);
                bodyGroup.add(mOuter);
                outerSegs.push(mOuter);

                const mInner = new THREE.Mesh(
                    trackGeo(new THREE.CylinderGeometry(0.042, 0.042, len, 10)),
                    mats.iceGlow,
                );
                mInner.position.copy(mid);
                mInner.quaternion.copy(q);
                bodyGroup.add(mInner);
                innerSegs.push(mInner);
            }
            for (let i = 1; i < pts.length - 1; i++) {
                const j = new THREE.Mesh(
                    trackGeo(new THREE.SphereGeometry(0.16, 14, 12)),
                    mats.orangeGlow,
                );
                j.position.copy(pts[i]);
                tagPickable(j, spec.id, pickMeshes);
                bodyGroup.add(j);
            }
            highlightBox = makeHighlightWire(2.6, 1.5, 2.0, 0);
            highlightBox.position.set(6.65, 2.35, 3.5);
            anchorHeight = 3.05;

            customUpdate = (_dt, elapsed) => {
                const isV3 = targetState?.variant?.startsWith("v3") ?? false;
                const isV2 = targetState?.variant?.startsWith("v2") ?? false;
                const radScale = isV3 ? 1.12 : isV2 ? 0.92 : 0.72;
                const pulse = 1.0 + Math.sin(elapsed * 4.2) * 0.08;
                for (const m of outerSegs) {
                    m.scale.set(radScale * pulse, 1, radScale * pulse);
                }
                for (const m of innerSegs) {
                    m.visible = isV2 || isV3;
                }
            };
            break;
        }

        case "bidding_bot": {
            addBox(bodyGroup, 3.2, 0.7, 2.7, mats.obsidianDark, 0, 0, 0, P.cyan, 0.45);
            addBox(bodyGroup, 2.5, 0.92, 2.1, mats.slateBlue, 0, 0.8, 0, P.cyan, 0.58);
            // Rotating Mandate-Restricted EIP-712 Signer Crystal suspended in orange glass!
            const crystal = addHex(bodyGroup, 0.46, 1.12, mats.yellowGlow, 0, 1.9, 0, 0, P.ice, 0.3);
            const shield = addHex(bodyGroup, 0.92, 1.52, mats.orangeGlass, 0, 1.9, 0, Math.PI / 6, P.orange, 0.92);
            highlightBox = makeHighlightWire(3.5, 3.2, 3.0, 1.3);
            anchorHeight = 2.95;
            customUpdate = (_dt, elapsed) => {
                crystal.rotation.y = elapsed * 0.9;
                crystal.position.y = 1.92 + Math.sin(elapsed * 2.2) * 0.06;
                shield.visible = targetState?.variant === "mandate_restricted" || targetState?.variant === "live_bidder";
                const shieldScale = targetState?.variant === "mandate_restricted" ? 1.0 : 0.78;
                shield.scale.setScalar(shieldScale);
            };
            break;
        }

        case "dormant_dock": {
            addBox(bodyGroup, 0.95, 0.72, 1.0, mats.dormantDark, 0, 0.36, 0, P.sand, 0.25);
            highlightBox = makeHighlightWire(1.25, 1.0, 1.3, 0.4);
            anchorHeight = 1.05;
            break;
        }
    }

    root.add(highlightBox);

    const anchorWorld = new THREE.Vector3(
        spec.bay[0],
        spec.bay[1] + anchorHeight,
        spec.bay[2],
    );

    const rig: ComponentRig = {
        id: spec.id,
        spec,
        root,
        pickMeshes,
        anchorWorld,
        presence,
        highlightPulse,
        setTargetState(state, changedInStep, immediate = false) {
            const wasActive = Boolean(targetState?.active);
            const isNowActive = Boolean(state?.active);
            targetState = state;
            if (immediate) {
                immediateSnap = true;
                presence = isNowActive ? 1 : 0;
                rig.presence = presence;
                currentScale = state?.scale ?? 0.5;
                currentCount = state?.count ?? 1;
                highlightPulse = 0;
                rig.highlightPulse = 0;
            } else if (
                isNowActive &&
                spec.archetype !== "chassis" &&
                (!wasActive || changedInStep)
            ) {
                highlightPulse = 1.0;
            }
        },
        update(dt, elapsed, _focusDim, isHovered, isSelected) {
            const wantPresence = targetState?.active ? 1 : 0;
            const speed = wantPresence > presence ? 6.5 : 7.5;
            presence += (wantPresence - presence) * Math.min(1, dt * speed);
            if (Math.abs(wantPresence - presence) < 0.002) {
                presence = wantPresence;
            }
            rig.presence = presence;

            const wantScale = targetState?.scale ?? 0.5;
            currentScale += (wantScale - currentScale) * Math.min(1, dt * 6);
            const wantCount = targetState?.count ?? 1;
            currentCount += (wantCount - currentCount) * Math.min(1, dt * 6);

            highlightPulse = Math.max(0, highlightPulse - dt * 0.95);
            rig.highlightPulse = highlightPulse;

            const visible = presence > 0.015;
            root.visible = visible;
            if (!visible) return;

            // Smooth ease-out rise out of the motherboard without shifting fixed XZ bay coordinates!
            if (
                spec.archetype !== "chassis" &&
                spec.archetype !== "obs_gantry" &&
                spec.archetype !== "secret_bridge"
            ) {
                const eased = 1 - Math.pow(1 - presence, 3);
                bodyGroup.scale.set(
                    0.82 + 0.18 * eased,
                    Math.max(0.01, eased),
                    0.82 + 0.18 * eased,
                );
                bodyGroup.position.y = (1 - eased) * -0.45;
            } else {
                bodyGroup.scale.setScalar(1);
                bodyGroup.position.y = 0;
            }

            if (customUpdate) {
                customUpdate(dt, elapsed);
                immediateSnap = false;
            }

            // Update crisp yellow/orange selection + change highlight wireframe
            const hMat = highlightBox.material as THREE.LineBasicMaterial;
            if (isSelected) {
                hMat.color.setHex(P.orange);
                hMat.opacity = 0.92;
            } else if (isHovered) {
                hMat.color.setHex(P.yellow);
                hMat.opacity = 0.85;
            } else if (highlightPulse > 0.04) {
                hMat.color.setHex(P.yellow);
                hMat.opacity = highlightPulse * 0.72;
            } else {
                hMat.opacity = 0;
            }
            highlightBox.visible = hMat.opacity > 0.01;

            // Keep world anchor updated dynamically as stacked cores/Hypercastle grow
            if (spec.archetype === "obs_gantry") {
                anchorWorld.set(-0.4, anchorHeight, -7.25);
            } else if (spec.archetype === "secret_bridge") {
                anchorWorld.set(6.65, anchorHeight, 3.5);
            } else if (spec.archetype === "chassis") {
                anchorWorld.set(-3.2, 1.0, 5.8);
            } else {
                anchorWorld.set(
                    spec.bay[0],
                    spec.bay[1] + anchorHeight,
                    spec.bay[2],
                );
            }
        },
        dispose() {
            for (const g of ownedGeos) g.dispose();
            for (const m of ownedMats) m.dispose();
            highlightBox.geometry.dispose();
            (highlightBox.material as THREE.Material).dispose();
        },
    };

    return rig;
}
