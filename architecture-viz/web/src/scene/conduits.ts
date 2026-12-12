import * as THREE from "three";
import type { ComponentSpec, EdgeSpec } from "../protocol/timeline";
import { ARTGOD_PALETTE as P } from "./palette";

interface ConduitPath {
    spec: EdgeSpec;
    curve: THREE.CurvePath<THREE.Vector3>;
    tubeMesh: THREE.Mesh;
    tubeMat: THREE.MeshStandardMaterial;
    active: boolean;
    speed: number;
    phaseOffset: number;
    color: THREE.Color;
}

export interface ConduitSystem {
    group: THREE.Group;
    setActiveEdges: (edgeIds: string[], selectedComponentId: string | null) => void;
    setFlowEnabled: (enabled: boolean) => void;
    update: (dt: number, elapsed: number) => void;
    dispose: () => void;
}

function buildOrthogonalWaypoints(
    a: ComponentSpec,
    b: ComponentSpec,
    kind: string,
): THREE.Vector3[] {
    const start = new THREE.Vector3(a.bay[0], Math.max(0.75, a.bay[1] + 0.55), a.bay[2]);
    const end = new THREE.Vector3(b.bay[0], Math.max(0.75, b.bay[1] + 0.55), b.bay[2]);

    // Tailored clean architectural routing so conduits never stab awkwardly through monoliths
    if (a.id === "db-sqlite" && b.id === "be-routes") {
        return [
            new THREE.Vector3(2.9, 1.35, -1.6),
            new THREE.Vector3(3.75, 1.35, -3.9),
            new THREE.Vector3(4.2, 1.35, -3.9),
        ];
    }
    if (a.id === "be-routes" && b.id === "ui-userland") {
        return [
            new THREE.Vector3(4.6, 3.2, -3.4),
            new THREE.Vector3(4.1, 4.3, -3.1),
            new THREE.Vector3(3.8, 5.15, -2.9),
        ];
    }
    if (a.id === "be-routes" && b.id === "ui-hosted") {
        return [
            new THREE.Vector3(4.3, 3.2, -4.4),
            new THREE.Vector3(1.8, 4.4, -4.8),
            new THREE.Vector3(0.4, 5.05, -5.0),
        ];
    }
    if (a.id === "ui-admin" && b.id === "rust-supervisor") {
        return [
            new THREE.Vector3(7.8, 4.65, -0.5),
            new THREE.Vector3(7.7, 3.3, 1.65),
        ];
    }
    if (a.id === "rust-keystore" && b.id === "bot-engine") {
        return [
            new THREE.Vector3(7.7, 1.55, 2.7),
            new THREE.Vector3(7.7, 2.68, 3.15),
            new THREE.Vector3(5.6, 2.68, 3.98),
            new THREE.Vector3(5.6, 2.25, 4.3),
        ];
    }
    if (a.id === "bot-engine" && b.id === "db-sqlite") {
        // Exit Bidding Bot's north face into the open east PCB corridor (x = 4.55),
        // well clear of Image Cache (xMax = 2.80), then turn directly into SQLite Core's east face.
        return [
            new THREE.Vector3(4.55, 0.8, 4.1),
            new THREE.Vector3(4.55, 0.8, 1.2),
            new THREE.Vector3(2.95, 0.8, 1.2),
        ];
    }
    if (a.id === "bot-engine" && b.id === "ext-opensea") {
        return [
            new THREE.Vector3(4.3, 0.72, 5.85),
            new THREE.Vector3(-9.9, 0.72, 5.85),
            new THREE.Vector3(-9.9, 0.72, 1.5),
            new THREE.Vector3(-10.1, 0.72, 1.5),
        ];
    }
    if (a.id === "nats-broker" && b.id === "db-sqlite") {
        return [
            new THREE.Vector3(-0.45, 0.85, 0.0),
            new THREE.Vector3(0.1, 0.85, 0.0),
        ];
    }

    // Default clean Manhattan elbow along PCB level
    const deckY =
        kind === "http" || kind === "ipc"
            ? Math.max(start.y, end.y) - 0.5
            : Math.min(start.y, end.y, 0.82);
    const midX = (start.x + end.x) * 0.5;
    return [
        start,
        new THREE.Vector3(midX, deckY, start.z),
        new THREE.Vector3(midX, deckY, end.z),
        end,
    ];
}

export function createConduitSystem(
    components: Record<string, ComponentSpec>,
    edges: Record<string, EdgeSpec>,
): ConduitSystem {
    const group = new THREE.Group();
    group.name = "motherboard-conduits";

    const paths = new Map<string, ConduitPath>();
    const ownedGeos: THREE.BufferGeometry[] = [];
    const ownedMats: THREE.Material[] = [];

    let idx = 0;
    for (const edge of Object.values(edges)) {
        const a = components[edge.from];
        const b = components[edge.to];
        if (!a || !b) continue;

        const pts = buildOrthogonalWaypoints(a, b, edge.kind);
        const curve = new THREE.CurvePath<THREE.Vector3>();
        for (let i = 0; i < pts.length - 1; i++) {
            if (pts[i].distanceToSquared(pts[i + 1]) > 1e-4) {
                curve.add(new THREE.LineCurve3(pts[i], pts[i + 1]));
            }
        }
        if (curve.curves.length === 0) continue;

        const colNum = Number(edge.color.replace("#", "0x"));
        const isSecret = edge.kind === "secret";
        const tubeGeo = new THREE.TubeGeometry(
            curve,
            Math.max(12, curve.curves.length * 8),
            isSecret ? 0.045 : 0.026,
            6,
            false,
        );
        const tubeMat = new THREE.MeshStandardMaterial({
            color: colNum,
            emissive: colNum,
            emissiveIntensity: isSecret ? 1.3 : 0.62,
            transparent: true,
            opacity: 0.72,
            roughness: 0.3,
            toneMapped: false,
        });
        ownedGeos.push(tubeGeo);
        ownedMats.push(tubeMat);

        const mesh = new THREE.Mesh(tubeGeo, tubeMat);
        mesh.visible = false;
        mesh.raycast = () => {};
        group.add(mesh);

        paths.set(edge.id, {
            spec: edge,
            curve,
            tubeMesh: mesh,
            tubeMat,
            active: false,
            speed: isSecret ? 0.42 : edge.kind === "queue" ? 0.34 : 0.25,
            phaseOffset: (idx * 0.173) % 1,
            color: new THREE.Color(colNum)
                .lerp(new THREE.Color(P.ice), 0.55)
                .multiplyScalar(1.35),
        });
        idx++;
    }

    // Instanced glowing energy pulses gliding smoothly along active conduits (2 pulses per conduit)
    const PULSES_PER_EDGE = 2;
    const maxPulses = Math.max(1, paths.size * PULSES_PER_EDGE);
    const pulseGeo = new THREE.SphereGeometry(0.095, 10, 8);
    const pulseMat = new THREE.MeshBasicMaterial({
        color: P.ice,
        toneMapped: false,
    });
    ownedGeos.push(pulseGeo);
    ownedMats.push(pulseMat);
    const pulseInst = new THREE.InstancedMesh(pulseGeo, pulseMat, maxPulses);
    // Instances move dynamically across the whole motherboard; never cull against
    // the initial pre-frame bounding sphere.
    pulseInst.frustumCulled = false;
    pulseInst.raycast = () => {};
    // Pre-allocate instanceColor before the first render to avoid lazy shader recompiles.
    const defaultPulseColor = new THREE.Color(P.ice);
    for (let i = 0; i < maxPulses; i++) {
        pulseInst.setColorAt(i, defaultPulseColor);
    }
    if (pulseInst.instanceColor) {
        pulseInst.instanceColor.needsUpdate = true;
    }
    group.add(pulseInst);

    const dummy = new THREE.Object3D();
    const tmpPos = new THREE.Vector3();
    let flowEnabled = true;
    let focusedCompId: string | null = null;

    return {
        group,
        setActiveEdges(edgeIds, selectedComponentId) {
            focusedCompId = selectedComponentId;
            const activeSet = new Set(edgeIds);
            for (const cp of paths.values()) {
                cp.active = activeSet.has(cp.spec.id);
                cp.tubeMesh.visible = cp.active;
                if (!cp.active) continue;
                const related =
                    !focusedCompId ||
                    cp.spec.from === focusedCompId ||
                    cp.spec.to === focusedCompId;
                cp.tubeMat.opacity = related ? 0.68 : 0.14;
                cp.tubeMat.emissiveIntensity = related
                    ? cp.spec.kind === "secret"
                        ? 1.35
                        : 0.56
                    : 0.16;
            }
        },
        setFlowEnabled(enabled) {
            flowEnabled = enabled;
            pulseInst.visible = enabled;
        },
        update(_dt, elapsed) {
            if (!flowEnabled) return;
            let pIdx = 0;
            for (const cp of paths.values()) {
                const related =
                    !focusedCompId ||
                    cp.spec.from === focusedCompId ||
                    cp.spec.to === focusedCompId;
                for (let k = 0; k < PULSES_PER_EDGE; k++) {
                    if (cp.active && related) {
                        const t =
                            (elapsed * cp.speed +
                                cp.phaseOffset +
                                k / PULSES_PER_EDGE) %
                            1;
                        cp.curve.getPointAt(t, tmpPos);
                        dummy.position.copy(tmpPos);
                        dummy.scale.setScalar(
                            cp.spec.kind === "secret" ? 1.25 : 1.0,
                        );
                        pulseInst.setColorAt(pIdx, cp.color);
                    } else {
                        dummy.position.set(0, 0, 0);
                        dummy.scale.setScalar(0);
                    }
                    dummy.updateMatrix();
                    pulseInst.setMatrixAt(pIdx, dummy.matrix);
                    pIdx++;
                }
            }
            pulseInst.instanceMatrix.needsUpdate = true;
            if (pulseInst.instanceColor) {
                pulseInst.instanceColor.needsUpdate = true;
            }
        },
        dispose() {
            for (const g of ownedGeos) g.dispose();
            for (const m of ownedMats) m.dispose();
        },
    };
}
