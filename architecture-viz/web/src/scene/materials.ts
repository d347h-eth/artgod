import * as THREE from "three";
import { ARTGOD_PALETTE as P } from "./palette";

export interface MaterialBank {
    obsidianPlinth: THREE.MeshStandardMaterial;
    obsidianStruct: THREE.MeshStandardMaterial;
    obsidianDark: THREE.MeshStandardMaterial;
    ceramicSand: THREE.MeshStandardMaterial;
    steelBlue: THREE.MeshStandardMaterial;
    slateBlue: THREE.MeshStandardMaterial;
    deepBlue: THREE.MeshStandardMaterial;
    cyanMetal: THREE.MeshStandardMaterial;
    pinkMetal: THREE.MeshStandardMaterial;
    orangeArmor: THREE.MeshStandardMaterial;
    iceChrome: THREE.MeshStandardMaterial;
    dormantDark: THREE.MeshStandardMaterial;

    cyanGlow: THREE.MeshStandardMaterial;
    cyanGlowSoft: THREE.MeshStandardMaterial;
    blueGlow: THREE.MeshStandardMaterial;
    yellowGlow: THREE.MeshStandardMaterial;
    orangeGlow: THREE.MeshStandardMaterial;
    pinkGlow: THREE.MeshStandardMaterial;
    iceGlow: THREE.MeshStandardMaterial;

    iceGlass: THREE.MeshPhysicalMaterial;
    cyanGlass: THREE.MeshPhysicalMaterial;
    orangeGlass: THREE.MeshPhysicalMaterial;
    pinkGlass: THREE.MeshPhysicalMaterial;

    dispose: () => void;
}

export function createMaterialBank(): MaterialBank {
    const all: THREE.Material[] = [];
    const track = <T extends THREE.Material>(m: T): T => {
        all.push(m);
        return m;
    };

    const std = (
        color: number,
        metalness: number,
        roughness: number,
        emissive = 0x000000,
        emissiveIntensity = 0,
    ) =>
        track(
            new THREE.MeshStandardMaterial({
                color,
                metalness,
                roughness,
                emissive,
                emissiveIntensity,
            }),
        );

    const glow = (color: number, intensity: number) =>
        track(
            new THREE.MeshStandardMaterial({
                color,
                emissive: color,
                emissiveIntensity: intensity,
                metalness: 0.12,
                roughness: 0.24,
                toneMapped: true,
            }),
        );

    const glass = (color: number, opacity: number, emissiveIntensity = 0.12) =>
        track(
            new THREE.MeshPhysicalMaterial({
                color,
                emissive: color,
                emissiveIntensity,
                metalness: 0.08,
                roughness: 0.09,
                transparent: true,
                opacity,
                clearcoat: 0.9,
                clearcoatRoughness: 0.08,
                reflectivity: 0.9,
                depthWrite: false,
            }),
        );

    return {
        obsidianPlinth: std(P.obsidianDark, 0.28, 0.56),
        obsidianStruct: std(P.obsidian, 0.38, 0.42),
        obsidianDark: std(0x161414, 0.45, 0.36),
        ceramicSand: std(P.sand, 0.08, 0.52),
        steelBlue: std(P.blue, 0.55, 0.32),
        slateBlue: std(P.slateBlue, 0.5, 0.36),
        deepBlue: std(P.deepBlue, 0.48, 0.4),
        cyanMetal: std(P.cyan, 0.62, 0.28),
        pinkMetal: std(P.mutedRose, 0.52, 0.34),
        orangeArmor: std(P.bronzeArmor, 0.68, 0.32, P.orangeEmber, 0.08),
        iceChrome: std(P.ice, 0.84, 0.2),
        dormantDark: std(P.dormant, 0.3, 0.68),

        cyanGlow: glow(P.cyan, 1.35),
        cyanGlowSoft: glow(P.cyan, 0.72),
        blueGlow: glow(P.blue, 0.85),
        yellowGlow: glow(P.yellow, 1.25),
        orangeGlow: glow(P.orangeEmber, 1.65),
        pinkGlow: glow(P.pink, 1.25),
        iceGlow: glow(P.ice, 1.45),

        iceGlass: glass(P.ice, 0.22, 0.08),
        cyanGlass: glass(P.cyan, 0.24, 0.12),
        orangeGlass: glass(P.orange, 0.22, 0.16),
        pinkGlass: glass(P.pink, 0.24, 0.12),

        dispose: () => {
            for (const m of all) m.dispose();
        },
    };
}

export function addCrispEdges(
    mesh: THREE.Mesh,
    color: number,
    opacity = 0.5,
): THREE.LineSegments {
    const geo = new THREE.EdgesGeometry(mesh.geometry, 24);
    const mat = new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity,
        depthWrite: false,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.raycast = () => {};
    mesh.add(lines);
    return lines;
}
