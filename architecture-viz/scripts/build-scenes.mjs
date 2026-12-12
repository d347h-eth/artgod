#!/usr/bin/env node
/**
 * Procedurally builds 3 refined 3D architectural compositions from
 * architecture-viz/data/architecture.json:
 *   1. citadel     - Vertical Sovereign Hypercastle (telephoto architectural cutaway)
 *   2. motherboard - Sovereign Machine / Die-Shot Hardware Cityscape
 *   3. reactor     - Inside-Out Radial Core & Exoskeleton
 *
 * Emits both canonical JSON (for WebGL2 viewer + Blender RTX exporter)
 * and .artscene files (for the multi-threaded Rust PBR raytracer).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIZ_ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(VIZ_ROOT, "data");

const arch = JSON.parse(
    fs.readFileSync(path.join(DATA_DIR, "architecture.json"), "utf8"),
);

function hexToRgb01(hex) {
    const h = hex.replace("#", "");
    return [
        parseInt(h.slice(0, 2), 16) / 255,
        parseInt(h.slice(2, 4), 16) / 255,
        parseInt(h.slice(4, 6), 16) / 255,
    ];
}

// ArtGod official UI chrome colors from frontend/src/app.css
const PAL = {
    bg: hexToRgb01("#292726"),
    cyan: hexToRgb01("#93d1de"),
    blue: hexToRgb01("#718dbc"),
    pink: hexToRgb01("#f9a4cb"),
    sand: hexToRgb01("#dad7cc"),
    ice: hexToRgb01("#f8fefe"),
    yellow: hexToRgb01("#f6e518"),
    orange: hexToRgb01("#ec7e15"),
    orangeEmber: hexToRgb01("#ff5e0a"), // deeper linear ember so ACES keeps saturated #ec7e15 orange!
    obsidian: hexToRgb01("#252322"),
    obsidianDark: hexToRgb01("#191717"),
    slateBlue: hexToRgb01("#3b4d6a"),
    deepBlue: hexToRgb01("#27354b"),
    warmBronze: hexToRgb01("#663c20"),
    mutedRose: hexToRgb01("#a86584"),
    dormant: hexToRgb01("#2d2a29"),
};

function createMaterialLibrary() {
    const list = [];
    const byName = {};
    function add(name, opts) {
        const idx = list.length;
        const m = {
            name,
            albedo: opts.albedo ?? PAL.obsidian,
            emission: opts.emission ?? [0, 0, 0],
            emissionStrength: opts.emissionStrength ?? 0,
            metallic: opts.metallic ?? 0.2,
            roughness: opts.roughness ?? 0.45,
            opacity: opts.opacity ?? 1.0,
            edgeColor: opts.edgeColor ?? PAL.blue,
            edgeStrength: opts.edgeStrength ?? 0.35,
            gridScale: opts.gridScale ?? 0.0,
        };
        list.push(m);
        byName[name] = idx;
        return idx;
    }

    add("obsidian_plinth", {
        albedo: PAL.obsidianDark,
        metallic: 0.22,
        roughness: 0.54,
        edgeColor: PAL.blue,
        edgeStrength: 0.48,
        gridScale: 1.0,
    });
    add("obsidian_struct", {
        albedo: PAL.obsidian,
        metallic: 0.32,
        roughness: 0.42,
        edgeColor: PAL.sand,
        edgeStrength: 0.38,
    });
    add("obsidian_dark", {
        albedo: PAL.obsidianDark,
        metallic: 0.38,
        roughness: 0.38,
        edgeColor: PAL.blue,
        edgeStrength: 0.42,
    });
    add("ceramic_sand", {
        albedo: PAL.sand,
        metallic: 0.06,
        roughness: 0.52,
        edgeColor: PAL.ice,
        edgeStrength: 0.32,
    });
    add("steel_blue", {
        albedo: PAL.blue,
        metallic: 0.48,
        roughness: 0.36,
        edgeColor: PAL.cyan,
        edgeStrength: 0.55,
    });
    add("slate_blue", {
        albedo: PAL.slateBlue,
        metallic: 0.44,
        roughness: 0.38,
        edgeColor: PAL.cyan,
        edgeStrength: 0.5,
        gridScale: 2.0,
    });
    add("deep_blue", {
        albedo: PAL.deepBlue,
        metallic: 0.42,
        roughness: 0.42,
        edgeColor: PAL.blue,
        edgeStrength: 0.44,
    });
    add("cyan_metal", {
        albedo: PAL.cyan,
        metallic: 0.55,
        roughness: 0.3,
        edgeColor: PAL.ice,
        edgeStrength: 0.55,
    });
    add("cyan_glow", {
        albedo: PAL.cyan,
        emission: PAL.cyan,
        emissionStrength: 1.95,
        metallic: 0.1,
        roughness: 0.2,
        edgeColor: PAL.ice,
        edgeStrength: 0.2,
    });
    add("cyan_glow_soft", {
        albedo: PAL.cyan,
        emission: PAL.cyan,
        emissionStrength: 1.05,
        metallic: 0.2,
        roughness: 0.25,
        edgeColor: PAL.ice,
        edgeStrength: 0.2,
    });
    add("blue_glow", {
        albedo: PAL.blue,
        emission: PAL.blue,
        emissionStrength: 1.25,
        metallic: 0.2,
        roughness: 0.25,
        edgeColor: PAL.cyan,
        edgeStrength: 0.2,
    });
    add("yellow_glow", {
        albedo: PAL.yellow,
        emission: PAL.yellow,
        emissionStrength: 1.9,
        metallic: 0.1,
        roughness: 0.2,
        edgeColor: PAL.ice,
        edgeStrength: 0.2,
    });
    add("yellow_metal", {
        albedo: hexToRgb01("#d4c42a"),
        metallic: 0.62,
        roughness: 0.32,
        edgeColor: PAL.yellow,
        edgeStrength: 0.55,
    });
    add("orange_glow", {
        albedo: PAL.orange,
        emission: PAL.orangeEmber,
        emissionStrength: 2.25,
        metallic: 0.1,
        roughness: 0.18,
        edgeColor: PAL.orange,
        edgeStrength: 0.3,
    });
    add("orange_armor", {
        albedo: PAL.warmBronze,
        metallic: 0.64,
        roughness: 0.34,
        edgeColor: PAL.orange,
        edgeStrength: 0.72,
    });
    add("pink_glow", {
        albedo: PAL.pink,
        emission: PAL.pink,
        emissionStrength: 1.85,
        metallic: 0.1,
        roughness: 0.2,
        edgeColor: PAL.ice,
        edgeStrength: 0.25,
    });
    add("pink_metal", {
        albedo: PAL.mutedRose,
        metallic: 0.52,
        roughness: 0.34,
        edgeColor: PAL.pink,
        edgeStrength: 0.6,
    });
    add("ice_chrome", {
        albedo: PAL.ice,
        metallic: 0.72,
        roughness: 0.24,
        edgeColor: PAL.ice,
        edgeStrength: 0.42,
    });
    add("ice_glow", {
        albedo: PAL.ice,
        emission: PAL.ice,
        emissionStrength: 2.1,
        metallic: 0.1,
        roughness: 0.15,
        edgeColor: PAL.ice,
        edgeStrength: 0.2,
    });
    add("ice_glass", {
        albedo: PAL.ice,
        metallic: 0.1,
        roughness: 0.12,
        opacity: 0.22,
        edgeColor: PAL.cyan,
        edgeStrength: 0.76,
    });
    add("cyan_glass", {
        albedo: PAL.cyan,
        metallic: 0.1,
        roughness: 0.15,
        opacity: 0.24,
        edgeColor: PAL.cyan,
        edgeStrength: 0.82,
    });
    add("orange_glass", {
        albedo: PAL.orange,
        metallic: 0.1,
        roughness: 0.14,
        opacity: 0.22,
        edgeColor: PAL.orange,
        edgeStrength: 0.95,
    });
    add("pink_glass", {
        albedo: PAL.pink,
        metallic: 0.1,
        roughness: 0.15,
        opacity: 0.22,
        edgeColor: PAL.pink,
        edgeStrength: 0.85,
    });
    add("dormant_dark", {
        albedo: PAL.dormant,
        metallic: 0.28,
        roughness: 0.62,
        edgeColor: PAL.sand,
        edgeStrength: 0.22,
    });

    return { list, idx: byName };
}

class SceneBuilder {
    constructor(name, title, subtitle) {
        this.name = name;
        this.title = title;
        this.subtitle = subtitle;
        this.mats = createMaterialLibrary();
        this.camera = {
            pos: [24, 18, 25],
            target: [0, 5, 0],
            fov: 27,
            orthoScale: 0,
        };
        this.bg = {
            bottom: hexToRgb01("#161414"),
            top: hexToRgb01("#292726"),
            fog: hexToRgb01("#1d1b1a"),
            fogDensity: 0.0068,
            groundY: 0,
            groundEnabled: true,
        };
        this.dirLights = [];
        this.pointLights = [];
        this.prims = [];
        this.anchors = [];
    }

    m(name) {
        const i = this.mats.idx[name];
        if (i === undefined) throw new Error(`Unknown material: ${name}`);
        return i;
    }

    addDirLight(dir, hex, intensity, softness = 0.04) {
        this.dirLights.push({
            dir,
            color: hexToRgb01(hex),
            intensity,
            softness,
        });
    }

    addPointLight(pos, hex, intensity, radius = 4.5) {
        this.pointLights.push({
            pos,
            color: hexToRgb01(hex),
            intensity,
            radius,
        });
    }

    addBox(matName, cx, cy, cz, hx, hy, hz, rotY = 0, tag = null) {
        this.prims.push({
            type: "box",
            mat: this.m(matName),
            matName,
            c: [cx, cy, cz],
            h: [hx, hy, hz],
            rotY,
            tag,
        });
    }

    addHex(matName, cx, cy, cz, radius, halfH, rotY = 0, tag = null) {
        this.prims.push({
            type: "hex",
            mat: this.m(matName),
            matName,
            c: [cx, cy, cz],
            r: radius,
            hh: halfH,
            rotY,
            tag,
        });
    }

    addCyl(matName, cx, cy, cz, radius, halfH, tag = null) {
        this.prims.push({
            type: "cyl",
            mat: this.m(matName),
            matName,
            c: [cx, cy, cz],
            r: radius,
            hh: halfH,
            tag,
        });
    }

    addTube(matName, a, b, radius, tag = null) {
        this.prims.push({
            type: "tube",
            mat: this.m(matName),
            matName,
            a,
            b,
            r: radius,
            tag,
        });
    }

    addSphere(matName, cx, cy, cz, radius, tag = null) {
        this.prims.push({
            type: "sphere",
            mat: this.m(matName),
            matName,
            c: [cx, cy, cz],
            r: radius,
            tag,
        });
    }

    addPolyline(matName, points, radius, addJoints = true, tag = null) {
        for (let i = 0; i < points.length - 1; i++) {
            this.addTube(matName, points[i], points[i + 1], radius, tag);
            if (addJoints && i > 0) {
                const p = points[i];
                this.addSphere(matName, p[0], p[1], p[2], radius * 1.4, tag);
            }
        }
    }

    addRing(matName, cx, cy, cz, radius, tubeRadius, segments = 32, yRotOffset = 0, tag = null) {
        for (let i = 0; i < segments; i++) {
            const a0 = (i / segments) * Math.PI * 2 + yRotOffset;
            const a1 = ((i + 1) / segments) * Math.PI * 2 + yRotOffset;
            this.addTube(
                matName,
                [cx + Math.cos(a0) * radius, cy, cz + Math.sin(a0) * radius],
                [cx + Math.cos(a1) * radius, cy, cz + Math.sin(a1) * radius],
                tubeRadius,
                tag,
            );
        }
    }

    addArc(matName, cx, cy, cz, radius, tubeRadius, startDeg, endDeg, segments = 20, tag = null) {
        const s = (startDeg * Math.PI) / 180;
        const e = (endDeg * Math.PI) / 180;
        for (let i = 0; i < segments; i++) {
            const a0 = s + ((e - s) * i) / segments;
            const a1 = s + ((e - s) * (i + 1)) / segments;
            this.addTube(
                matName,
                [cx + Math.cos(a0) * radius, cy, cz + Math.sin(a0) * radius],
                [cx + Math.cos(a1) * radius, cy, cz + Math.sin(a1) * radius],
                tubeRadius,
                tag,
            );
        }
    }

    addAnchor(id, label, sublabel, colorHex, side, pos) {
        this.anchors.push({ id, label, sublabel, colorHex, side, pos });
    }

    /**
     * Miniature 20-level Terraforms Hypercastle spire (ArtGod's signature bundled extension).
     */
    addHypercastleSpire(cx, baseY, cz, scale = 1.0, tag = "ext-terraforms") {
        const levels = 20;
        const levelMats = ["slate_blue", "steel_blue", "ceramic_sand", "pink_metal", "cyan_metal"];
        this.addBox("obsidian_struct", cx, baseY + 0.1 * scale, cz, 1.25 * scale, 0.1 * scale, 1.25 * scale, 45, tag);
        for (let i = 0; i < levels; i++) {
            const t = i / (levels - 1);
            const w = (1.06 - t * 0.58 + Math.sin(t * Math.PI * 3.5) * 0.08) * scale;
            const y = baseY + (0.24 + i * 0.175) * scale;
            const mat = levelMats[i % levelMats.length];
            this.addBox(mat, cx, y, cz, w, 0.056 * scale, w, 45, tag);
            if (i % 4 === 1) {
                this.addBox(
                    i >= 16 ? "yellow_glow" : "pink_glow",
                    cx,
                    y + 0.058 * scale,
                    cz,
                    w * 0.42,
                    0.016 * scale,
                    w * 0.42,
                    45,
                    tag,
                );
            }
        }
        this.addCyl("pink_glow", cx, baseY + 1.95 * scale, cz, 0.05 * scale, 1.85 * scale, tag);
        this.addSphere("yellow_glow", cx, baseY + 3.85 * scale, cz, 0.13 * scale, tag);
    }

    /**
     * Miniature 3D Isometric Blockspace Explorer grid (ArtGod's signature coverage UI)
     * with synced/partial/empty tiles + deployment & anchor markers!
     */
    addBlockspaceMiniGrid(cx, baseY, cz, gridN = 7, tileSize = 0.28, rotY = 0, tag = "ui-userland") {
        const rad = (rotY * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const step = tileSize * 1.18;
        const halfSpan = ((gridN - 1) * step) / 2;
        for (let r = 0; r < gridN; r++) {
            for (let col = 0; col < gridN; col++) {
                const lx = col * step - halfSpan;
                const lz = r * step - halfSpan;
                const wx = cx + lx * c + lz * s;
                const wz = cz - lx * s + lz * c;
                const idx = r * gridN + col;
                let mat = "slate_blue";
                let h = 0.04;
                if (idx >= gridN * gridN - 9) {
                    mat = "cyan_glow_soft";
                    h = 0.088;
                } else if (idx > 14 && idx % 5 !== 0) {
                    mat = "steel_blue";
                    h = 0.068;
                } else if (idx > 10 && idx % 3 === 0) {
                    mat = "ceramic_sand";
                    h = 0.052;
                } else {
                    mat = "obsidian_struct";
                    h = 0.032;
                }
                if (r === 2 && col === 2) {
                    mat = "pink_glow"; // deployment marker
                    h = 0.16;
                } else if (r === 4 && col === 4) {
                    mat = "yellow_glow"; // anchor marker
                    h = 0.16;
                } else if (r === 5 && col === 3) {
                    mat = "orange_glow"; // selected backfill range
                    h = 0.13;
                }
                this.addBox(mat, wx, baseY + h, wz, tileSize * 0.48, h, tileSize * 0.48, rotY, tag);
            }
        }
    }

    addWorkerTower(cx, baseY, cz, w, h, d, bodyMat, accentMat, rotY = 0, tag = null) {
        this.addBox("obsidian_struct", cx, baseY + 0.09, cz, w * 1.08, 0.09, d * 1.08, rotY, tag);
        this.addBox(bodyMat, cx, baseY + 0.18 + h * 0.5, cz, w, h * 0.5, d, rotY, tag);
        const bands = Math.max(2, Math.min(6, Math.floor(h * 1.65)));
        for (let i = 1; i < bands; i++) {
            const by = baseY + 0.18 + (h * i) / bands;
            this.addBox("obsidian_dark", cx, by, cz, w * 1.05, 0.025, d * 1.05, rotY, tag);
        }
        // Subtle vertical side cooling fin on larger workers
        if (h >= 2.2) {
            this.addBox("obsidian_dark", cx, baseY + 0.18 + h * 0.5, cz, w * 1.12, h * 0.42, d * 0.18, rotY, tag);
        }
        this.addBox(accentMat, cx, baseY + 0.18 + h + 0.05, cz, w * 0.72, 0.045, d * 0.72, rotY, tag);
    }

    serializeArtscene() {
        const lines = [];
        lines.push(`# ArtGod 3D Scene: ${this.name} — ${this.title}`);
        lines.push(
            `CAM ${this.camera.pos.join(" ")} ${this.camera.target.join(" ")} ${this.camera.fov} ${this.camera.orthoScale}`,
        );
        lines.push(
            `BG ${this.bg.bottom.join(" ")} ${this.bg.top.join(" ")} ${this.bg.fog.join(" ")} ${this.bg.fogDensity} ${this.bg.groundY} ${this.bg.groundEnabled ? 1 : 0}`,
        );
        for (const dl of this.dirLights) {
            lines.push(
                `DLIGHT ${dl.dir.join(" ")} ${dl.color.join(" ")} ${dl.intensity} ${dl.softness}`,
            );
        }
        for (const pl of this.pointLights) {
            lines.push(
                `PLIGHT ${pl.pos.join(" ")} ${pl.color.join(" ")} ${pl.intensity} ${pl.radius}`,
            );
        }
        for (const m of this.mats.list) {
            lines.push(
                `MAT ${m.albedo.map((n) => n.toFixed(4)).join(" ")} ${m.emission.map((n) => n.toFixed(4)).join(" ")} ${m.emissionStrength.toFixed(3)} ${m.metallic.toFixed(3)} ${m.roughness.toFixed(3)} ${m.opacity.toFixed(3)} ${m.edgeColor.map((n) => n.toFixed(4)).join(" ")} ${m.edgeStrength.toFixed(3)} ${m.gridScale.toFixed(3)}`,
            );
        }
        for (const p of this.prims) {
            if (p.type === "box") {
                lines.push(
                    `BOX ${p.mat} ${p.c.map((n) => n.toFixed(4)).join(" ")} ${p.h.map((n) => n.toFixed(4)).join(" ")} ${p.rotY.toFixed(2)}`,
                );
            } else if (p.type === "hex") {
                lines.push(
                    `HEX ${p.mat} ${p.c.map((n) => n.toFixed(4)).join(" ")} ${p.r.toFixed(4)} ${p.hh.toFixed(4)} ${p.rotY.toFixed(2)}`,
                );
            } else if (p.type === "cyl") {
                lines.push(
                    `CYL ${p.mat} ${p.c.map((n) => n.toFixed(4)).join(" ")} ${p.r.toFixed(4)} ${p.hh.toFixed(4)}`,
                );
            } else if (p.type === "tube") {
                lines.push(
                    `TUBE ${p.mat} ${p.a.map((n) => n.toFixed(4)).join(" ")} ${p.b.map((n) => n.toFixed(4)).join(" ")} ${p.r.toFixed(4)}`,
                );
            } else if (p.type === "sphere") {
                lines.push(
                    `SPHERE ${p.mat} ${p.c.map((n) => n.toFixed(4)).join(" ")} ${p.r.toFixed(4)}`,
                );
            }
        }
        for (const a of this.anchors) {
            lines.push(
                `ANCHOR ${a.id}|${a.label}|${a.sublabel}|${a.colorHex}|${a.side}|${a.pos[0].toFixed(3)}|${a.pos[1].toFixed(3)}|${a.pos[2].toFixed(3)}`,
            );
        }
        return lines.join("\n") + "\n";
    }

    toJSON() {
        return {
            name: this.name,
            title: this.title,
            subtitle: this.subtitle,
            meta: arch.meta,
            camera: this.camera,
            bg: this.bg,
            dirLights: this.dirLights,
            pointLights: this.pointLights,
            materials: this.mats.list,
            prims: this.prims,
            anchors: this.anchors,
        };
    }
}

/* ============================================================================
 * DRAFT 01 — "THE SOVEREIGN HYPERCASTLE" (Vertical Architectural Cutaway)
 * ============================================================================ */
function buildCitadelScene() {
    const s = new SceneBuilder(
        "citadel",
        "ARTGOD // SOVEREIGN HYPERCASTLE",
        `v${arch.meta.version} · ${arch.meta.commitCount} commits · ${arch.meta.totalProdLines.toLocaleString()} prod LOC · zero centralized servers`,
    );

    // Generously framed telephoto-isometric angle showing full vertical stratification + both flanking wings
    s.camera = {
        pos: [26.0, 19.2, 27.5],
        target: [0.1, 5.5, 0.2],
        fov: 28,
        orthoScale: 0,
    };

    // Studio 3-point lighting with subtle color separation
    s.addDirLight([0.62, 0.88, 0.42], "#fff4e6", 2.65, 0.045);
    s.addDirLight([-0.75, 0.44, 0.55], "#93d1de", 1.15, 0.08);
    s.addDirLight([-0.25, 0.55, -0.88], "#f9a4cb", 0.72, 0.06);

    // Focused architectural bounce lights (tighter radii so floor stays clean dark charcoal!)
    s.addPointLight([0, 1.8, 2.2], "#93d1de", 3.4, 4.8); // SQLite bedrock & NATS waist uplight
    s.addPointLight([7.2, 5.2, 0.6], "#ff5e0a", 3.8, 3.8); // Ember-orange Secret-Envelope v3 glow
    s.addPointLight([0, 7.6, 0], "#f8fefe", 2.5, 4.8); // Backend hexagonal core
    s.addPointLight([-6.8, 5.2, 2.2], "#f9a4cb", 2.8, 4.4); // Terraforms Hypercastle pink glow
    s.addPointLight([0, 10.6, 0], "#f6e518", 2.1, 4.5); // Crown Userland glow

    // -------------------------------------------------------------------------
    // STRATUM 0: EXTERNAL PUBLIC WORLD PERIMETER (Inside frame, clean boundary gap!)
    // -------------------------------------------------------------------------
    const extNodes = [
        { id: "rpc", pos: [-7.4, 0.35, 5.8], col: "cyan_glow" },
        { id: "os", pos: [0.4, 0.35, 7.6], col: "yellow_glow" },
        { id: "vvv", pos: [5.4, 0.35, 6.2], col: "pink_glow" },
        { id: "ipfs", pos: [-8.4, 0.35, -1.6], col: "ceramic_sand" },
    ];
    for (const en of extNodes) {
        const [x, , z] = en.pos;
        s.addHex("obsidian_plinth", x, 0.16, z, 1.05, 0.16, 30, `ext-${en.id}`);
        s.addHex("slate_blue", x, 0.4, z, 0.72, 0.11, 30, `ext-${en.id}`);
        s.addCyl(en.col, x, 0.82, z, 0.15, 0.34, `ext-${en.id}`);
        s.addSphere(en.col, x, 1.26, z, 0.19, `ext-${en.id}`);
        const angle = Math.atan2(-z, -x);
        const ix = Math.cos(angle) * 4.8;
        const iz = Math.sin(angle) * 4.8;
        s.addPolyline(
            en.col === "ceramic_sand" ? "cyan_glow_soft" : en.col,
            [
                [x, 0.62, z],
                [x * 0.72, 0.62, z * 0.72],
                [x * 0.72, 1.55, z * 0.72],
                [ix, 1.55, iz],
            ],
            0.05,
            true,
            `ext-${en.id}`,
        );
    }

    // -------------------------------------------------------------------------
    // STRATUM 1: BEDROCK — LOCAL PLINTH, @artgod/shared & SQLITE 92 MIGRATIONS
    // -------------------------------------------------------------------------
    s.addBox("obsidian_plinth", 0, 0.18, 0, 5.2, 0.18, 5.2, 0, "shared-core");
    s.addBox("slate_blue", 0, 0.42, 0, 4.85, 0.08, 4.85, 0, "shared-core");
    for (let i = -3; i <= 3; i++) {
        s.addBox("steel_blue", i * 1.32, 0.53, 0, 0.065, 0.045, 4.75, 0, "shared-core");
        s.addBox("steel_blue", 0, 0.53, i * 1.32, 4.75, 0.045, 0.065, 0, "shared-core");
    }

    // Prominent SQLite Canonical Core: 30 stacked strata plates clearly visible from front!
    const strataCount = 30;
    for (let i = 0; i < strataCount; i++) {
        const y = 0.65 + i * 0.072;
        const w = 3.05 - (i % 5 === 0 ? 0.1 : 0.0) - (i / strataCount) * 0.25;
        const isWalSeam = i % 6 === 2;
        const mat = isWalSeam
            ? "cyan_glow"
            : i % 2 === 0
              ? "steel_blue"
              : "obsidian_struct";
        s.addBox(mat, 0, y, 0, w, 0.028, w, 0, "db-sqlite");
    }
    // Corner anchor pillars (recessed slightly so SQLite front face gleams unimpeded!)
    for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
            s.addBox("obsidian_struct", sx * 4.55, 2.05, sz * 4.55, 0.22, 1.5, 0.22, 0, "shared-core");
            s.addBox("cyan_glow_soft", sx * 4.55, 2.05, sz * 4.55, 0.055, 1.35, 0.26, 0, "shared-core");
        }
    }
    // Local Token Image Cache vault (Sharp/libvips) on front-left of bedrock
    s.addBox("obsidian_struct", -3.65, 1.12, 3.25, 0.85, 0.52, 0.78, 0, "db-media");
    for (let i = 0; i < 4; i++) {
        s.addBox("ceramic_sand", -3.65, 0.82 + i * 0.22, 3.25, 0.7, 0.045, 0.62, 0, "db-media");
    }
    s.addBox("cyan_glow_soft", -3.65, 1.68, 3.25, 0.58, 0.03, 0.48, 0, "db-media");

    // -------------------------------------------------------------------------
    // STRATUM 2: NATS JETSTREAM CIRCULATORY RING (:42720 — 22 QUEUES)
    // -------------------------------------------------------------------------
    const natsY = 3.05;
    s.addCyl("obsidian_dark", 0, natsY, 0, 4.35, 0.24, "nats-broker");
    const qCount = arch.queues.length;
    s.addRing("cyan_glow", 0, natsY + 0.14, 0, 4.48, 0.062, 44, 0, "nats-broker");
    s.addRing("cyan_glow_soft", 0, natsY - 0.14, 0, 4.48, 0.045, 44, 0, "nats-broker");
    s.addRing("blue_glow", 0, natsY, 0, 4.66, 0.038, 44, 0, "nats-broker");
    for (let i = 0; i < qCount; i++) {
        const a = (i / qCount) * Math.PI * 2;
        const px = Math.cos(a) * 4.48;
        const pz = Math.sin(a) * 4.48;
        s.addBox(
            i === qCount - 1 ? "orange_glow" : i % 5 === 0 ? "yellow_glow" : "ice_chrome",
            px,
            natsY,
            pz,
            0.09,
            0.22,
            0.14,
            (-a * 180) / Math.PI,
            "nats-broker",
        );
    }
    s.addCyl("cyan_glass", 0, natsY, 0, 3.9, 0.36, "nats-broker");

    // -------------------------------------------------------------------------
    // STRATUM 3: MULTI-RUNTIME INDEXER ENGINE FLOOR (12 INDEPENDENT WORKERS)
    // -------------------------------------------------------------------------
    const idxY = 3.65;
    s.addBox("obsidian_plinth", 0, idxY, 0, 4.75, 0.14, 4.75, 0, "indexer-floor");

    const workers = [
        { id: "idx-scheduler", x: -3.2, z: 2.8, w: 0.44, h: 1.95, d: 0.44, body: "slate_blue", acc: "cyan_glow" },
        { id: "idx-sync", x: -2.0, z: 3.2, w: 0.62, h: 2.35, d: 0.56, body: "steel_blue", acc: "cyan_glow" },
        { id: "idx-reorg", x: -3.4, z: 1.5, w: 0.48, h: 1.75, d: 0.48, body: "slate_blue", acc: "orange_glow" },
        { id: "idx-bootstrap", x: -2.9, z: -2.4, w: 0.85, h: 2.05, d: 0.85, body: "ceramic_sand", acc: "cyan_glow" },
        { id: "idx-domain", x: 0.1, z: -3.0, w: 1.05, h: 2.65, d: 0.78, body: "steel_blue", acc: "ice_glow" },
        { id: "idx-offchain", x: 0.5, z: 3.3, w: 0.58, h: 1.9, d: 0.52, body: "slate_blue", acc: "yellow_glow" },
        { id: "idx-os-stream", x: 1.9, z: 3.2, w: 0.44, h: 2.1, d: 0.44, body: "deep_blue", acc: "yellow_glow" },
        { id: "idx-os-boot", x: 3.1, z: 2.6, w: 0.46, h: 1.65, d: 0.46, body: "deep_blue", acc: "cyan_glow_soft" },
        { id: "idx-os-reconcile", x: 3.4, z: 1.3, w: 0.52, h: 1.85, d: 0.48, body: "steel_blue", acc: "pink_glow" },
        { id: "idx-os-sched", x: 3.3, z: -0.1, w: 0.4, h: 1.35, d: 0.4, body: "slate_blue", acc: "cyan_glow_soft" },
        { id: "idx-ext", x: -3.2, z: -0.2, w: 0.52, h: 1.85, d: 0.52, body: "pink_metal", acc: "pink_glow" },
        { id: "idx-dlq", x: 3.0, z: -2.8, w: 0.55, h: 1.15, d: 0.55, body: "obsidian_struct", acc: "orange_glow" },
    ];
    for (const wk of workers) {
        s.addWorkerTower(wk.x, idxY + 0.14, wk.z, wk.w, wk.h, wk.d, wk.body, wk.acc, 0, wk.id);
        s.addTube("cyan_glow_soft", [wk.x, natsY + 0.15, wk.z], [wk.x, idxY + 0.2, wk.z], 0.045, wk.id);
    }
    s.addCyl("orange_glow", -3.55, idxY + 2.35, 1.5, 0.04, 0.35, "idx-reorg");
    s.addCyl("cyan_glow", -3.25, idxY + 2.35, 1.5, 0.04, 0.35, "idx-reorg");
    s.addCyl("ice_chrome", -3.2, idxY + 2.65, 2.8, 0.035, 0.45, "idx-scheduler");
    s.addSphere("cyan_glow", -3.2, idxY + 3.15, 2.8, 0.12, "idx-scheduler");

    // Central vertical data trunk
    s.addCyl("steel_blue", 0, 5.25, 0, 0.92, 2.25, "shared-core");
    for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        s.addTube(
            "cyan_glow",
            [Math.cos(a) * 1.12, 3.0, Math.sin(a) * 1.12],
            [Math.cos(a) * 1.12, 6.95, Math.sin(a) * 1.12],
            0.048,
            "nats-broker",
        );
    }

    // -------------------------------------------------------------------------
    // STRATUM 4 (LEFT CANTILEVER — FULLY UNOBSTRUCTED!): TERRAFORMS HYPERCASTLE & 111K
    // -------------------------------------------------------------------------
    // Bring the Terraforms Hypercastle forward-left (-7.2, z=+2.0) so its 20-level silhouette shines in full view!
    const tfX = -7.1;
    const tfZ = 2.0;
    // Grounded sleek dark side-path pylon
    s.addBox("obsidian_plinth", tfX, 0.18, tfZ, 1.6, 0.18, 1.6, 0, "ext-terraforms");
    s.addBox("obsidian_struct", tfX, 1.95, tfZ, 0.38, 1.75, 0.38, 0, "ext-terraforms");
    s.addBox("pink_glow", tfX, 1.95, tfZ, 0.08, 1.6, 0.42, 0, "ext-terraforms");
    s.addBox("obsidian_struct", tfX, 3.78, tfZ, 1.55, 0.14, 1.55, 0, "ext-terraforms");
    s.addTube("pink_glow", [-4.6, 4.1, 0.8], [tfX + 1.4, 3.9, tfZ], 0.055, "ext-terraforms");
    s.addHypercastleSpire(tfX, 3.92, tfZ, 1.24, "ext-terraforms");

    // 111K Extension Crystal Pod perched behind-left of Terraforms
    const kX = -6.7;
    const kZ = -1.6;
    s.addBox("obsidian_struct", kX, 3.78, kZ, 0.95, 0.12, 0.95, 0, "ext-111k");
    s.addTube("obsidian_struct", [kX, 0.2, kZ], [kX, 3.72, kZ], 0.18, "ext-111k");
    s.addHex("pink_metal", kX, 4.78, kZ, 0.62, 0.85, 0, "ext-111k");
    s.addHex("pink_glass", kX, 4.88, kZ, 0.84, 1.02, 30, "ext-111k");
    s.addSphere("yellow_glow", kX, 6.08, kZ, 0.14, "ext-111k");
    s.addTube("pink_glow", [-4.6, 4.1, -0.8], [kX + 0.9, 4.0, kZ], 0.048, "ext-111k");

    // -------------------------------------------------------------------------
    // STRATUM 4 (RIGHT AIR-GAPPED ENCLAVE — GROUNDED ACROSS SECURITY MOAT!)
    // -------------------------------------------------------------------------
    // Dedicated separate dark island baseplate on the right (+X = 7.4) with clear empty air-gap from main core!
    const vx = 7.5;
    const vy = 4.65;
    const vz = -2.0;
    const bx = 7.5;
    const by = 4.65;
    const bz = 3.1;

    // Grounded separate obsidian security pylons (visibly isolated from main SQLite/Userland plinth!)
    s.addBox("obsidian_plinth", vx, 0.18, vz, 1.75, 0.18, 1.75, 0, "rust-supervisor");
    s.addBox("obsidian_dark", vx, 2.35, vz, 0.48, 2.15, 0.48, 0, "rust-supervisor");
    s.addBox("orange_glow", vx, 2.35, vz, 0.07, 1.95, 0.52, 0, "rust-supervisor");

    s.addBox("obsidian_plinth", bx, 0.18, bz, 1.65, 0.18, 1.65, 0, "bot-engine");
    s.addBox("obsidian_dark", bx, 2.35, bz, 0.45, 2.15, 0.45, 0, "bot-engine");
    s.addBox("yellow_glow", bx, 2.35, bz, 0.065, 1.95, 0.49, 0, "bot-engine");

    // Rust Armored Wallet Vault + Keystore
    s.addBox("obsidian_dark", vx, vy - 0.15, vz, 1.68, 0.18, 1.68, 0, "rust-supervisor");
    s.addBox("orange_armor", vx, vy + 0.78, vz, 1.32, 0.78, 1.32, 0, "rust-keystore");
    for (const rx of [-1.02, 0, 1.02]) {
        s.addBox("obsidian_dark", vx + rx, vy + 0.8, vz + 1.34, 0.12, 0.86, 0.08, 0, "rust-keystore");
        s.addBox("obsidian_dark", vx + rx, vy + 0.8, vz - 1.34, 0.12, 0.86, 0.08, 0, "rust-keystore");
    }
    s.addSphere("pink_glow", vx, vy + 0.88, vz, 0.44, "rust-keystore");
    // Native Secret-Prompt Sidecar in translucent ember-orange glass
    s.addBox("orange_glass", vx, vy + 2.35, vz, 0.94, 0.62, 0.94, 0, "rust-prompt");
    s.addBox("obsidian_struct", vx, vy + 2.35, vz, 0.56, 0.34, 0.56, 0, "rust-prompt");
    s.addBox("pink_glow", vx, vy + 2.38, vz, 0.34, 0.08, 0.34, 0, "rust-prompt");

    // Non-secret supervisor tether into NATS/Core
    s.addPolyline(
        "orange_armor",
        [
            [vx - 1.65, vy, vz],
            [5.0, vy, vz],
            [4.55, natsY, vz],
        ],
        0.06,
        true,
        "rust-supervisor",
    );

    // Competitive Bidding Bot + Mandate-Restricted Signer Chamber
    s.addBox("obsidian_dark", bx, by - 0.15, bz, 1.55, 0.18, 1.55, 0, "bot-engine");
    s.addBox("slate_blue", bx, by + 0.48, bz, 1.25, 0.46, 1.25, 0, "bot-engine");
    s.addHex("yellow_glow", bx, by + 1.52, bz, 0.44, 0.52, 0, "bot-signer");
    s.addHex("orange_glass", bx, by + 1.52, bz, 0.88, 0.72, 30, "bot-signer");
    s.addBox("dormant_dark", bx + 1.55, by + 0.12, bz + 0.35, 0.42, 0.25, 0.48, 0, "bot-sniping");

    // THE HERO FEATURE: Blazing ember-orange Secret-Envelope v3 umbilical conduit across open air!
    s.addTube("orange_glow", [vx, vy + 0.88, vz + 1.34], [bx, by + 1.52, bz - 0.88], 0.11, "rust-containment");
    s.addTube("ice_glow", [vx, vy + 0.88, vz + 1.34], [bx, by + 1.52, bz - 0.88], 0.036, "rust-containment");
    for (const frac of [0.25, 0.5, 0.75]) {
        const py = vy + 0.88 + (by + 1.52 - (vy + 0.88)) * frac;
        const pz = vz + 1.34 + (bz - 0.88 - (vz + 1.34)) * frac;
        s.addSphere("orange_glow", vx, py, pz, 0.16, "rust-containment");
    }
    // Direct Bot -> OpenSea signed offer beam
    s.addPolyline(
        "yellow_glow",
        [
            [bx, by + 0.5, bz + 1.25],
            [bx, by + 0.5, 5.8],
            [2.4, 1.15, 7.1],
            [0.4, 1.15, 7.6],
        ],
        0.048,
        true,
        "bot-signer",
    );

    // -------------------------------------------------------------------------
    // STRATUM 5: HEXAGONAL FASTIFY BACKEND GATEWAY (:42710)
    // -------------------------------------------------------------------------
    const beY = 7.45;
    s.addHex("ice_glass", 0, beY, 0, 3.65, 0.88, 0, "be-routes");
    s.addRing("cyan_glow_soft", 0, beY + 0.88, 0, 3.62, 0.045, 6, 0, "be-routes");
    s.addRing("cyan_glow_soft", 0, beY - 0.88, 0, 3.62, 0.045, 6, 0, "be-routes");
    s.addHex("obsidian_struct", 0, beY - 0.55, 0, 2.85, 0.24, 30, "be-usecases");
    for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const r = 1.65;
        const h = 0.45 + ((i * 7) % 5) * 0.14;
        s.addBox(
            i % 3 === 0 ? "ice_chrome" : "steel_blue",
            Math.cos(a) * r,
            beY - 0.3 + h,
            Math.sin(a) * r,
            0.22,
            h,
            0.22,
            (-a * 180) / Math.PI,
            "be-usecases",
        );
    }
    s.addHex("ice_chrome", 0, beY + 0.12, 0, 0.92, 0.72, 0, "be-usecases");
    s.addHex("yellow_glow", 0, beY + 0.88, 0, 0.55, 0.06, 0, "be-usecases");
    for (const aDeg of [60, 180, 300]) {
        const a = (aDeg * Math.PI) / 180;
        const cx = Math.cos(a) * 3.15;
        const cz = Math.sin(a) * 3.15;
        s.addBox("cyan_glass", cx, beY, cz, 0.48, 0.42, 0.48, -aDeg, "be-caches");
        s.addBox("cyan_glow_soft", cx, beY, cz, 0.2, 0.24, 0.2, -aDeg, "be-caches");
    }

    // -------------------------------------------------------------------------
    // STRATUM 6: CROWN — USER SURFACES & SLEEK OBSERVABILITY HALO
    // -------------------------------------------------------------------------
    const uiY = 9.85;
    s.addBox("ice_glass", -0.4, uiY, 0.4, 2.75, 0.08, 2.55, 0, "ui-userland");
    s.addBox("obsidian_struct", -0.4, uiY - 0.11, 0.4, 2.65, 0.05, 2.45, 0, "ui-userland");
    s.addBlockspaceMiniGrid(-0.4, uiY + 0.09, 0.4, 7, 0.31, 0, "ui-userland");
    for (const ox of [-1.2, 0.4]) {
        s.addTube("cyan_glow", [ox, beY + 0.88, 0.4], [ox, uiY - 0.12, 0.4], 0.055, "ui-userland");
    }

    // Desktop Admin Tauri Deck (right, linked to Rust Supervisor)
    s.addBox("orange_glass", 4.6, uiY + 0.15, -1.6, 1.55, 0.08, 1.25, 0, "ui-admin");
    s.addBox("obsidian_dark", 4.6, uiY + 0.04, -1.6, 1.48, 0.05, 1.18, 0, "ui-admin");
    s.addBox("yellow_glow", 3.95, uiY + 0.26, -1.9, 0.52, 0.04, 0.18, 0, "ui-admin");
    s.addBox("orange_glow", 5.15, uiY + 0.26, -1.35, 0.38, 0.04, 0.42, 0, "ui-admin");
    s.addBox("cyan_metal", 4.0, uiY + 0.26, -1.25, 0.58, 0.04, 0.35, 0, "ui-admin");
    s.addPolyline(
        "yellow_glow",
        [
            [4.9, uiY, -1.6],
            [vx, uiY, vz],
            [vx, vy + 3.0, vz],
        ],
        0.048,
        true,
        "ui-admin",
    );

    // Hosted Read-Only SSR + Caddy Deck (rear-left)
    s.addBox("ice_glass", -3.9, uiY + 0.1, -2.2, 1.25, 0.07, 0.95, 0, "ui-hosted");
    s.addBox("steel_blue", -3.9, uiY + 0.0, -2.2, 1.18, 0.04, 0.88, 0, "ui-hosted");
    s.addBox("cyan_glow_soft", -3.9, uiY + 0.2, -2.2, 0.85, 0.03, 0.55, 0, "ui-hosted");
    s.addTube("cyan_glow_soft", [-1.6, beY + 0.85, -1.5], [-3.6, uiY, -2.1], 0.04, "ui-hosted");

    // Refined Sleek Observability Telemetry Halo (octagonal sensor pods + hairline risers)
    const obsY = 11.45;
    s.addRing("blue_glow", 0, obsY, 0, 5.4, 0.022, 54, 0, "obs-stack");
    for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.45;
        const ox = Math.cos(a) * 5.4;
        const oz = Math.sin(a) * 5.4;
        s.addHex("slate_blue", ox, obsY, oz, 0.32, 0.14, 0, "obs-stack");
        s.addHex("cyan_glass", ox, obsY + 0.14, oz, 0.38, 0.08, 30, "obs-stack");
        s.addSphere(i % 2 === 0 ? "cyan_glow" : "yellow_glow", ox, obsY + 0.26, oz, 0.08, "obs-stack");
    }

    // Precision callout anchors
    s.addAnchor("ui-userland", "USERLAND + BLOCKSPACE", "SvelteKit · Isometric Explorer · Bid Books", "#f6e518", "left", [-0.4, uiY + 0.3, 0.4]);
    s.addAnchor("ui-admin", "DESKTOP ADMIN (TAURI)", "Privileged IPC · Zero Key Access", "#f6e518", "right", [4.6, uiY + 0.3, -1.6]);
    s.addAnchor("obs-stack", "OBSERVABILITY HALO", "Grafana · Prometheus · Loki · Tempo · Pyroscope", "#93d1de", "right", [4.8, obsY + 0.1, 2.4]);
    s.addAnchor("be-usecases", "HEXAGONAL BACKEND (:42710)", `${arch.meta.httpRouteCount} HTTP Routes · ${arch.useCases.totalFiles} Use-Case Modules`, "#f8fefe", "left", [-2.2, beY + 0.2, 1.2]);
    s.addAnchor("ext-terraforms", "EXTENSIONS: TERRAFORMS + 111K", "20-Level Hypercastle · Non-Blocking Side Paths", "#f9a4cb", "left", [tfX, 6.4, tfZ]);
    s.addAnchor("rust-keystore", "RUST VAULT + PROMPT SIDECAR", "eth-keystore (scrypt 2^18) · Dump-Hardened", "#ec7e15", "right", [vx, vy + 2.3, vz]);
    s.addAnchor("rust-containment", "SECRET-ENVELOPE v3 LEASE", "One-Shot Stdin Handoff · Fail-Closed Containment", "#ec7e15", "right", [vx, vy + 1.2, 0.6]);
    s.addAnchor("bot-signer", "COMPETITIVE BIDDING BOT", "Mandate-Restricted EIP-712 Signer · Seaport 1.6", "#f6e518", "right", [bx, by + 1.5, bz]);
    s.addAnchor("indexer", "12 INDEXER WORKER RUNTIMES", "Sync · Reorg · Bootstrap DAG · Domain · OpenSea/VVV", "#93d1de", "left", [-2.0, idxY + 2.3, 3.2]);
    s.addAnchor("nats-broker", "NATS JETSTREAM BUS (:42720)", `${arch.queues.length} Contract Queues · max_age=0 Workqueue`, "#93d1de", "left", [-4.4, natsY, 1.0]);
    s.addAnchor("db-sqlite", "SQLITE CANONICAL BEDROCK", `${arch.migrations.count} Migrations · ${arch.migrations.tableCount} Tables · WAL`, "#718dbc", "left", [-1.5, 1.6, 2.9]);
    s.addAnchor("external", "PUBLIC CHAIN & MARKET INPUTS", "ETH RPC/WS · OpenSea · VVV 111K · IPFS", "#dad7cc", "right", [0.4, 1.2, 7.6]);

    return s;
}

/* ============================================================================
 * DRAFT 02 — "THE SOVEREIGN MACHINE" (Die-Shot Silicon Motherboard Cityscape)
 * ============================================================================ */
function buildMotherboardScene() {
    const s = new SceneBuilder(
        "motherboard",
        "ARTGOD // SOVEREIGN MACHINE DIE-SHOT",
        `Full-stack local hardware topology · ${arch.meta.totalProdFiles} prod modules · ${arch.meta.migrationCount} SQLite migrations · ${arch.meta.queueCount} NATS lanes`,
    );

    // Generous framing so West edge connectors and right enclave clear both annotation columns cleanly
    s.camera = {
        pos: [20.4, 17.6, 26.8],
        target: [-0.9, 2.2, 0.1],
        fov: 31,
        orthoScale: 0,
    };

    s.addDirLight([0.55, 0.85, 0.35], "#fff2e0", 2.75, 0.04);
    s.addDirLight([-0.82, 0.48, 0.38], "#93d1de", 1.2, 0.075);
    s.addDirLight([0.1, 0.45, -0.9], "#f9a4cb", 0.72, 0.06);

    s.addPointLight([0.6, 2.2, 0.2], "#93d1de", 3.6, 6.2); // Central SQLite + NATS spine
    s.addPointLight([6.4, 2.6, 3.2], "#ff5e0a", 4.2, 4.0); // Saturated ember-orange bridge glow
    s.addPointLight([5.4, 4.8, -3.9], "#f8fefe", 2.8, 5.0); // Hexagonal Backend tower
    s.addPointLight([-6.4, 3.6, -6.2], "#f9a4cb", 2.6, 4.6); // Extension pavilion

    // -------------------------------------------------------------------------
    // MAIN CHASSIS BASEPLATE WITH CARVED SECURITY MOAT ON SOUTHEAST QUADRANT
    // -------------------------------------------------------------------------
    s.addBox("obsidian_plinth", -2.2, 0.25, -0.4, 7.4, 0.25, 6.9, 0, "shared-core");
    s.addBox("obsidian_plinth", 5.2, 0.25, -3.7, 3.5, 0.25, 3.6, 0, "shared-core");
    // Machined titanium perimeter rails + subtle cyan sovereignty trim
    s.addBox("steel_blue", -9.65, 0.32, -0.4, 0.14, 0.32, 7.05, 0, "shared-core");
    s.addBox("steel_blue", -0.5, 0.32, -7.35, 9.2, 0.32, 0.14, 0, "shared-core");
    s.addTube("cyan_glow_soft", [-9.65, 0.65, -7.35], [8.7, 0.65, -7.35], 0.028, "shared-core");
    s.addTube("cyan_glow_soft", [-9.65, 0.65, -7.35], [-9.65, 0.65, 6.5], 0.028, "shared-core");
    // Carved security moat floor
    s.addBox("obsidian_dark", 6.2, 0.05, 3.4, 3.9, 0.05, 3.4, 0, "rust-containment");
    // Glowing ember moat boundary lip along the split!
    s.addTube("orange_glow", [5.2, 0.52, -0.1], [8.7, 0.52, -0.1], 0.032, "rust-containment");
    s.addTube("orange_glow", [5.2, 0.52, -0.1], [5.2, 0.52, 6.5], 0.032, "rust-containment");

    // -------------------------------------------------------------------------
    // WEST EDGE CONNECTORS: PUBLIC EXTERNAL INPUTS
    // -------------------------------------------------------------------------
    const edgeInputs = [
        { id: "ext-rpc", z: -4.2, col: "cyan_glow", h: 1.05 },
        { id: "ext-metadata", z: -1.4, col: "ceramic_sand", h: 0.85 },
        { id: "ext-opensea", z: 1.5, col: "yellow_glow", h: 1.0 },
        { id: "ext-vvv", z: 4.3, col: "pink_glow", h: 0.9 },
    ];
    for (const inp of edgeInputs) {
        s.addBox("obsidian_struct", -10.8, 0.55, inp.z, 0.85, 0.55, 0.95, 0, inp.id);
        s.addBox(inp.col === "ceramic_sand" ? "ceramic_sand" : inp.col, -10.8, 0.55 + inp.h * 0.55, inp.z, 0.35, inp.h * 0.45, 0.65, 0, inp.id);
        for (const dz of [-0.35, 0, 0.35]) {
            s.addTube(
                inp.col === "ceramic_sand" ? "cyan_glow_soft" : inp.col,
                [-9.95, 0.58, inp.z + dz],
                [-7.8, 0.58, inp.z + dz],
                0.042,
                inp.id,
            );
        }
    }

    // -------------------------------------------------------------------------
    // WEST DISTRICT: 12 INDEXER WORKER SILICON DIES
    // -------------------------------------------------------------------------
    const idxGrid = [
        { id: "idx-scheduler", x: -7.1, z: -4.4, h: 1.75, body: "slate_blue", acc: "cyan_glow" },
        { id: "idx-sync", x: -5.2, z: -4.4, h: 2.45, body: "steel_blue", acc: "cyan_glow" },
        { id: "idx-reorg", x: -7.1, z: -2.2, h: 1.65, body: "slate_blue", acc: "orange_glow" },
        { id: "idx-bootstrap", x: -5.2, z: -2.2, h: 2.1, body: "ceramic_sand", acc: "cyan_glow" },
        { id: "idx-domain", x: -5.2, z: 0.2, h: 2.95, body: "steel_blue", acc: "ice_glow" },
        { id: "idx-ext", x: -7.1, z: 0.2, h: 1.85, body: "pink_metal", acc: "pink_glow" },
        { id: "idx-offchain", x: -5.2, z: 2.5, h: 1.95, body: "slate_blue", acc: "yellow_glow" },
        { id: "idx-os-stream", x: -7.1, z: 2.5, h: 2.15, body: "deep_blue", acc: "yellow_glow" },
        { id: "idx-os-boot", x: -7.1, z: 4.6, h: 1.55, body: "deep_blue", acc: "cyan_glow_soft" },
        { id: "idx-os-reconcile", x: -5.2, z: 4.6, h: 1.9, body: "steel_blue", acc: "pink_glow" },
        { id: "idx-os-sched", x: -3.4, z: 4.6, h: 1.25, body: "slate_blue", acc: "cyan_glow_soft" },
        { id: "idx-dlq", x: -3.4, z: -4.4, h: 1.15, body: "obsidian_struct", acc: "orange_glow" },
    ];
    for (const d of idxGrid) {
        s.addWorkerTower(d.x, 0.5, d.z, 0.72, d.h, 0.72, d.body, d.acc, 0, d.id);
        s.addPolyline(
            "cyan_glow_soft",
            [
                [d.x + 0.72, 0.64, d.z],
                [-2.2, 0.64, d.z],
            ],
            0.038,
            false,
            d.id,
        );
    }

    // -------------------------------------------------------------------------
    // CENTRAL SPINE: 22-LANE NATS JETSTREAM HIGHWAY (:42720)
    // -------------------------------------------------------------------------
    s.addBox("obsidian_dark", -1.45, 0.62, 0.0, 0.95, 0.16, 6.2, 0, "nats-broker");
    for (let i = 0; i < 11; i++) {
        const rx = -2.2 + i * 0.15;
        const mat = i === 10 ? "orange_glow" : i % 3 === 0 ? "cyan_glow" : "cyan_glow_soft";
        s.addTube(mat, [rx, 0.84, -6.0], [rx, 0.84, 6.0], 0.026, "nats-broker");
        s.addTube("blue_glow", [rx, 0.76, -6.0], [rx, 0.76, 6.0], 0.018, "nats-broker");
    }
    for (const az of [-3.8, 0.0, 3.8]) {
        s.addBox("cyan_glass", -1.45, 1.05, az, 1.05, 0.26, 0.22, 0, "nats-broker");
    }

    // -------------------------------------------------------------------------
    // DEAD CENTER: STACKED SQLITE CANONICAL MONOLITH (92 MIGRATIONS, 87 TABLES)
    // -------------------------------------------------------------------------
    s.addBox("slate_blue", 1.35, 0.58, 0.0, 1.85, 0.12, 3.05, 0, "db-sqlite");
    for (let i = 0; i < 28; i++) {
        const y = 0.74 + i * 0.088;
        const isSeam = i % 7 === 3;
        const mat = isSeam ? "cyan_glow_soft" : i % 2 === 0 ? "steel_blue" : "obsidian_struct";
        const shrink = i > 20 ? (i - 20) * 0.045 : 0;
        s.addBox(mat, 1.35, y, 0.0, 1.55 - shrink, 0.032, 2.55 - shrink * 1.4, 0, "db-sqlite");
    }
    s.addBox("ice_glass", 1.35, 3.35, 0.0, 1.25, 0.08, 1.95, 0, "db-sqlite");
    s.addBox("obsidian_struct", 1.35, 1.0, 4.4, 1.45, 0.5, 0.95, 0, "db-media");
    for (let i = 0; i < 4; i++) {
        s.addBox("ceramic_sand", 1.35, 0.75 + i * 0.22, 4.4, 1.22, 0.045, 0.75, 0, "db-media");
    }

    // -------------------------------------------------------------------------
    // NORTH-WEST PAVILION: EXTENSIONS — PROMINENT 20-LEVEL TERRAFORMS HYPERCASTLE & 111K
    // -------------------------------------------------------------------------
    s.addBox("obsidian_struct", -5.5, 0.64, -6.5, 2.6, 0.16, 1.3, 0, "ext-terraforms");
    s.addHypercastleSpire(-6.6, 0.8, -6.5, 1.25, "ext-terraforms");
    s.addHex("pink_metal", -3.9, 1.85, -6.5, 0.68, 1.05, 0, "ext-111k");
    s.addHex("pink_glass", -3.9, 1.95, -6.5, 0.9, 1.2, 30, "ext-111k");
    s.addSphere("yellow_glow", -3.9, 3.3, -6.5, 0.16, "ext-111k");

    // -------------------------------------------------------------------------
    // NORTH-EAST PLATEAU: HEXAGONAL BACKEND TOWER + SUSPENDED USER SURFACES
    // -------------------------------------------------------------------------
    const beX = 5.4;
    const beZ = -3.9;
    s.addHex("slate_blue", beX, 0.7, beZ, 2.55, 0.22, 0, "be-routes");
    s.addHex("ice_glass", beX, 2.15, beZ, 2.35, 1.18, 0, "be-routes");
    s.addRing("cyan_glow", beX, 3.32, beZ, 2.34, 0.045, 6, 0, "be-routes");
    s.addRing("cyan_glow_soft", beX, 0.98, beZ, 2.34, 0.04, 6, 0, "be-routes");
    for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const h = 0.65 + (i % 3) * 0.24;
        s.addBox(
            i % 2 === 0 ? "ice_chrome" : "steel_blue",
            beX + Math.cos(a) * 1.15,
            0.95 + h,
            beZ + Math.sin(a) * 1.15,
            0.2,
            h,
            0.2,
            (-a * 180) / Math.PI,
            "be-usecases",
        );
    }
    s.addHex("ice_chrome", beX, 2.15, beZ, 0.65, 1.05, 0, "be-usecases");
    s.addPolyline(
        "ice_glow",
        [
            [2.9, 1.5, -1.5],
            [3.8, 1.5, -3.9],
            [beX - 2.35, 1.5, beZ],
        ],
        0.055,
        true,
        "be-usecases",
    );

    const deckY = 5.35;
    s.addBox("ice_glass", 3.5, deckY, -2.9, 2.65, 0.08, 2.35, 0, "ui-userland");
    s.addBox("obsidian_struct", 3.5, deckY - 0.1, -2.9, 2.56, 0.045, 2.26, 0, "ui-userland");
    s.addBlockspaceMiniGrid(3.5, deckY + 0.09, -2.9, 7, 0.29, 0, "ui-userland");
    s.addTube("cyan_glow", [beX - 0.8, 3.35, beZ + 0.5], [4.3, deckY - 0.12, -3.2], 0.055, "ui-userland");
    s.addTube("cyan_glow", [beX - 1.5, 3.35, beZ + 1.0], [2.7, deckY - 0.12, -2.5], 0.055, "ui-userland");

    s.addBox("orange_glass", 7.8, deckY - 0.55, -0.5, 1.35, 0.07, 1.15, 0, "ui-admin");
    s.addBox("obsidian_dark", 7.8, deckY - 0.64, -0.5, 1.28, 0.04, 1.08, 0, "ui-admin");
    s.addBox("yellow_glow", 7.8, deckY - 0.44, -0.5, 0.72, 0.035, 0.45, 0, "ui-admin");

    // -------------------------------------------------------------------------
    // SOUTHEAST FORTIFIED ENCLAVE (ACROSS MOAT): RUST VAULT -> SECRET BRIDGE -> BIDDING BOT
    // -------------------------------------------------------------------------
    const vx = 7.7;
    const vz = 1.65;
    s.addBox("obsidian_dark", vx, 0.35, vz, 1.55, 0.35, 1.35, 0, "rust-supervisor");
    s.addBox("orange_armor", vx, 1.45, vz, 1.22, 0.75, 1.05, 0, "rust-keystore");
    s.addSphere("pink_glow", vx, 1.5, vz, 0.38, "rust-keystore");
    s.addBox("orange_glass", vx, 2.85, vz, 0.8, 0.46, 0.74, 0, "rust-prompt");
    s.addBox("pink_glow", vx, 2.85, vz, 0.3, 0.08, 0.3, 0, "rust-prompt");
    s.addTube("yellow_glow", [7.8, deckY - 0.65, -0.5], [vx, 3.32, vz], 0.045, "ui-admin");

    const bx = 5.6;
    const bz = 5.15;
    s.addBox("obsidian_dark", bx, 0.35, bz, 1.6, 0.35, 1.35, 0, "bot-engine");
    s.addBox("slate_blue", bx, 1.15, bz, 1.25, 0.46, 1.05, 0, "bot-engine");
    s.addHex("yellow_glow", bx, 2.25, bz, 0.46, 0.55, 0, "bot-signer");
    s.addHex("orange_glass", bx, 2.25, bz, 0.88, 0.76, 30, "bot-signer");
    s.addBox("dormant_dark", bx + 1.95, 0.75, bz + 0.2, 0.46, 0.35, 0.5, 0, "bot-sniping");

    // Blazing ember-orange Secret-Envelope v3 arch spanning the moat!
    s.addPolyline(
        "orange_glow",
        [
            [vx, 1.55, vz + 1.05],
            [vx, 2.65, vz + 1.5],
            [bx, 2.65, bz - 1.15],
            [bx, 2.25, bz - 0.85],
        ],
        0.1,
        true,
        "rust-containment",
    );
    s.addPolyline(
        "ice_glow",
        [
            [vx, 1.55, vz + 1.05],
            [vx, 2.65, vz + 1.5],
            [bx, 2.65, bz - 1.15],
            [bx, 2.25, bz - 0.85],
        ],
        0.035,
        false,
        "rust-containment",
    );
    s.addPolyline(
        "yellow_glow",
        [
            [bx - 1.25, 1.2, bz],
            [2.4, 1.2, bz],
            [2.4, 1.2, 2.55],
        ],
        0.048,
        true,
        "bot-engine",
    );

    // Anchored Architectural Observability Telemetry Gantry (grounded to rear chassis corners!)
    const gY = 6.2;
    const gZ = -7.25;
    s.addTube("obsidian_struct", [-9.2, 0.55, gZ], [-8.6, gY, gZ], 0.14, "obs-stack");
    s.addTube("obsidian_struct", [8.3, 0.55, gZ], [7.8, gY, gZ], 0.14, "obs-stack");
    s.addBox("obsidian_dark", -0.4, gY, gZ, 8.3, 0.1, 0.2, 0, "obs-stack");
    s.addTube("blue_glow", [-8.6, gY + 0.12, gZ], [7.8, gY + 0.12, gZ], 0.032, "obs-stack");
    for (let i = 0; i < 6; i++) {
        const ox = -6.4 + i * 2.4;
        s.addHex("slate_blue", ox, gY + 0.16, gZ, 0.34, 0.16, 0, "obs-stack");
        s.addSphere(i % 2 === 0 ? "cyan_glow" : "yellow_glow", ox, gY + 0.4, gZ, 0.09, "obs-stack");
    }

    // Callout anchors
    s.addAnchor("external", "PUBLIC CHAIN & MARKET INPUTS", "ETH RPC/WS · OpenSea · VVV · IPFS", "#dad7cc", "left", [-10.8, 1.1, 1.5]);
    s.addAnchor("indexer", "12 INDEXER WORKER DIES", "Sync · Reorg · Bootstrap · Domain · Offchain", "#93d1de", "left", [-6.2, 2.9, 0.2]);
    s.addAnchor("ext-terraforms", "TERRAFORMS + 111K EXTENSIONS", "20-Level Hypercastle · Anchored Inventory", "#f9a4cb", "left", [-6.6, 4.4, -6.5]);
    s.addAnchor("nats-broker", "22-LANE NATS JETSTREAM SPINE", ":42720 File-Backed Workqueue", "#93d1de", "left", [-1.45, 1.1, 4.8]);
    s.addAnchor("db-sqlite", "SQLITE CANONICAL CORE", `${arch.migrations.count} Migrations · ${arch.migrations.tableCount} Tables · WAL`, "#718dbc", "left", [1.35, 3.35, 0.0]);
    s.addAnchor("obs-stack", "LOCAL OBSERVABILITY GANTRY", "Grafana · Prometheus · Loki · Tempo · Pyroscope", "#93d1de", "right", [3.2, gY + 0.3, gZ]);
    s.addAnchor("ui-userland", "USERLAND + BLOCKSPACE DECK", "Isometric Blockspace · Tokens · Bid Books", "#f6e518", "right", [3.5, deckY + 0.3, -2.9]);
    s.addAnchor("be-usecases", "HEXAGONAL FASTIFY BACKEND", `${arch.meta.httpRouteCount} Routes · ${arch.useCases.totalFiles} Use Cases · :42710`, "#f8fefe", "right", [5.4, 2.6, -3.9]);
    s.addAnchor("ui-admin", "DESKTOP ADMIN (TAURI)", "Privileged Local Control Plane", "#f6e518", "right", [7.8, deckY - 0.4, -0.5]);
    s.addAnchor("rust-keystore", "AIR-GAPPED RUST WALLET VAULT", "Keystore (scrypt 2^18) · Native Secret Prompt", "#ec7e15", "right", [vx, 2.85, vz]);
    s.addAnchor("rust-containment", "SECRET-ENVELOPE v3 BRIDGE", "Single-Frame Stdin + Live Parent Lease", "#ec7e15", "right", [6.6, 2.65, 3.5]);
    s.addAnchor("bot-signer", "BIDDING BOT + MANDATE SIGNER", "Seaport 1.6 · Per-NFT WETH Caps", "#f6e518", "right", [bx, 2.5, bz]);

    return s;
}

/* ============================================================================
 * DRAFT 03 — "INSIDE-OUT ORBITAL CORE" (Radial Concentric Exploded Sculpture)
 * ============================================================================ */
function buildReactorScene() {
    const s = new SceneBuilder(
        "reactor",
        "ARTGOD // INSIDE-OUT SOVEREIGN CORE",
        `Radial anatomy from SQLite truth outward · ${arch.meta.commitCount} commits · ${arch.meta.totalProdLines.toLocaleString()} prod LOC`,
    );

    // Pulled back ~16% for full breathing room around outer horizon beacons and floating wings
    s.camera = {
        pos: [22.2, 15.8, 23.4],
        target: [0.2, 4.6, -0.2],
        fov: 30,
        orthoScale: 0,
    };

    s.addDirLight([0.52, 0.9, 0.45], "#fff5e8", 2.65, 0.05);
    s.addDirLight([-0.8, 0.38, 0.52], "#93d1de", 1.25, 0.08);
    s.addDirLight([-0.25, 0.5, -0.9], "#f9a4cb", 0.85, 0.06);

    s.addPointLight([0, 4.1, 0], "#93d1de", 4.8, 6.5); // Incandescent SQLite + NATS heart
    s.addPointLight([7.2, 4.8, 0.2], "#ff5e0a", 4.4, 4.4); // Ember-orange Vault & Secret cord
    s.addPointLight([-7.2, 4.4, 1.8], "#f9a4cb", 2.8, 4.8); // Terraforms spire glow
    s.addPointLight([0, 9.5, 0], "#f6e518", 2.4, 4.8); // Crown display halo

    // -------------------------------------------------------------------------
    // BASE REFLECTOR DISH & SOVEREIGNTY BOUNDARY RING
    // -------------------------------------------------------------------------
    s.addCyl("obsidian_plinth", 0, 0.16, 0, 8.2, 0.16, "shared-core");
    s.addCyl("slate_blue", 0, 0.36, 0, 6.4, 0.06, "shared-core");
    s.addRing("blue_glow", 0, 0.44, 0, 8.1, 0.045, 56, 0, "shared-core");
    s.addRing("cyan_glow_soft", 0, 0.44, 0, 4.4, 0.035, 48, 0, "shared-core");

    // -------------------------------------------------------------------------
    // RING 0 (HEART): UNOBSTRUCTED LEVITATING SQLITE CANONICAL CORE (92 MIGRATIONS)
    // -------------------------------------------------------------------------
    for (let i = 0; i < 28; i++) {
        const t = i / 27;
        const y = 2.0 + t * 3.4;
        const profile = 1.0 + Math.sin(t * Math.PI) * 0.48;
        const r = 1.2 * profile;
        const isSeam = i % 6 === 2;
        const mat = isSeam ? "cyan_glow" : i % 2 === 0 ? "steel_blue" : "obsidian_struct";
        s.addHex(mat, 0, y, 0, r, 0.042, i * 3, "db-sqlite");
    }
    s.addCyl("ice_glow", 0, 3.7, 0, 0.28, 2.1, "db-sqlite");
    s.addSphere("cyan_glow", 0, 3.7, 0, 0.72, "db-sqlite");
    s.addHex("ice_glass", 0, 3.7, 0, 2.15, 1.95, 0, "db-sqlite");

    // -------------------------------------------------------------------------
    // RING 1 (CIRCULATION): 22-CHANNEL NATS JETSTREAM ORBITAL RING (:42720)
    // -------------------------------------------------------------------------
    const natsR = 3.65;
    s.addRing("cyan_glow", 0, 3.7, 0, natsR, 0.072, 48, 0, "nats-broker");
    s.addRing("cyan_glow_soft", 0, 4.1, 0, natsR - 0.12, 0.042, 48, 0, "nats-broker");
    s.addRing("blue_glow", 0, 3.3, 0, natsR - 0.12, 0.042, 48, 0, "nats-broker");
    for (let i = 0; i < arch.queues.length; i++) {
        const a = (i / arch.queues.length) * Math.PI * 2;
        const px = Math.cos(a) * natsR;
        const pz = Math.sin(a) * natsR;
        s.addBox(
            i === arch.queues.length - 1 ? "orange_glow" : i % 4 === 0 ? "yellow_glow" : "ice_chrome",
            px,
            3.7,
            pz,
            0.11,
            0.46,
            0.14,
            (-a * 180) / Math.PI,
            "nats-broker",
        );
    }

    // -------------------------------------------------------------------------
    // RING 2 (ORBITAL WORKER ARC): 12 INDEXER PYLONS
    // -------------------------------------------------------------------------
    const workerSpecs = [
        { id: "idx-scheduler", deg: 105, h: 1.95, body: "slate_blue", acc: "cyan_glow" },
        { id: "idx-sync", deg: 124, h: 2.5, body: "steel_blue", acc: "cyan_glow" },
        { id: "idx-reorg", deg: 144, h: 1.85, body: "slate_blue", acc: "orange_glow" },
        { id: "idx-bootstrap", deg: 164, h: 2.25, body: "ceramic_sand", acc: "cyan_glow" },
        { id: "idx-domain", deg: 186, h: 2.85, body: "steel_blue", acc: "ice_glow" },
        { id: "idx-ext", deg: 208, h: 1.9, body: "pink_metal", acc: "pink_glow" },
        { id: "idx-offchain", deg: 229, h: 2.0, body: "slate_blue", acc: "yellow_glow" },
        { id: "idx-os-stream", deg: 248, h: 2.2, body: "deep_blue", acc: "yellow_glow" },
        { id: "idx-os-boot", deg: 267, h: 1.7, body: "deep_blue", acc: "cyan_glow_soft" },
        { id: "idx-os-reconcile", deg: 286, h: 1.95, body: "steel_blue", acc: "pink_glow" },
        { id: "idx-os-sched", deg: 304, h: 1.45, body: "slate_blue", acc: "cyan_glow_soft" },
        { id: "idx-dlq", deg: 85, h: 1.35, body: "obsidian_struct", acc: "orange_glow" },
    ];
    for (const wk of workerSpecs) {
        const a = (wk.deg * Math.PI) / 180;
        const r = 5.7;
        const wx = Math.cos(a) * r;
        const wz = Math.sin(a) * r;
        const baseY = 2.15;
        s.addWorkerTower(wx, baseY, wz, 0.44, wk.h, 0.44, wk.body, wk.acc, -wk.deg, wk.id);
        s.addTube("cyan_glow_soft", [Math.cos(a) * natsR, 3.7, Math.sin(a) * natsR], [wx, baseY + wk.h * 0.55, wz], 0.04, wk.id);
        s.addTube("obsidian_struct", [wx, 0.42, wz], [wx, baseY, wz], 0.06, wk.id);
    }

    // -------------------------------------------------------------------------
    // ELEVATED CONCENTRIC HEXAGONAL BACKEND COLLAR (Y=6.8 — UNOBSTRUCTED CORE BELOW!)
    // -------------------------------------------------------------------------
    const beY = 6.75;
    s.addHex("ice_glass", 0, beY, 0, 2.85, 0.72, 0, "be-routes");
    s.addRing("cyan_glow", 0, beY + 0.72, 0, 2.84, 0.04, 6, 0, "be-routes");
    s.addRing("cyan_glow_soft", 0, beY - 0.72, 0, 2.84, 0.036, 6, 0, "be-routes");
    for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        s.addBox("ice_chrome", Math.cos(a) * 1.45, beY, Math.sin(a) * 1.45, 0.22, 0.52, 0.22, (-a * 180) / Math.PI, "be-usecases");
    }
    s.addHex("ice_chrome", 0, beY, 0, 0.76, 0.58, 30, "be-usecases");
    s.addTube("ice_glow", [0, 5.65, 0], [0, beY - 0.65, 0], 0.08, "be-usecases");

    // -------------------------------------------------------------------------
    // LEFT EXTENSION SATELLITES (UNOBSTRUCTED!): 20-LEVEL TERRAFORMS HYPERCASTLE & 111K
    // -------------------------------------------------------------------------
    const tfX = -7.3;
    const tfZ = 1.9;
    s.addBox("obsidian_plinth", tfX, 0.16, tfZ, 1.45, 0.16, 1.45, 0, "ext-terraforms");
    s.addTube("obsidian_struct", [tfX, 0.32, tfZ], [tfX, 2.25, tfZ], 0.16, "ext-terraforms");
    s.addHypercastleSpire(tfX, 2.25, tfZ, 1.18, "ext-terraforms");
    s.addTube("pink_glow", [-5.4, 3.3, 1.2], [tfX + 1.1, 3.1, tfZ], 0.048, "ext-terraforms");

    const kX = -6.8;
    const kZ = -3.4;
    s.addTube("obsidian_struct", [kX, 0.32, kZ], [kX, 2.5, kZ], 0.14, "ext-111k");
    s.addHex("pink_metal", kX, 3.45, kZ, 0.62, 0.9, 0, "ext-111k");
    s.addHex("pink_glass", kX, 3.55, kZ, 0.84, 1.06, 30, "ext-111k");
    s.addSphere("yellow_glow", kX, 4.75, kZ, 0.14, "ext-111k");
    s.addTube("pink_glow", [-5.2, 3.5, -2.5], [kX + 0.7, 3.5, kZ + 0.3], 0.045, "ext-111k");

    // -------------------------------------------------------------------------
    // RING 3 (ARMORED EXOSKELETON ARC): GROUNDED RUST SUPERVISOR, VAULT & BIDDING BOT
    // -------------------------------------------------------------------------
    s.addArc("orange_armor", 0, 4.15, 0, 7.85, 0.2, -52, 48, 28, "rust-supervisor");
    s.addArc("obsidian_dark", 0, 3.6, 0, 7.85, 0.13, -52, 48, 28, "rust-supervisor");
    s.addArc("orange_glow", 0, 4.44, 0, 7.9, 0.036, -50, 46, 28, "rust-supervisor");
    // Clean tapered structural anchor legs grounding both ends of the exoskeleton arc onto the base ring!
    for (const endDeg of [-52, 48]) {
        const ea = (endDeg * Math.PI) / 180;
        const ex = Math.cos(ea) * 7.85;
        const ez = Math.sin(ea) * 7.85;
        s.addBox("obsidian_dark", ex, 0.35, ez, 0.42, 0.35, 0.42, -endDeg, "rust-supervisor");
        s.addTube("orange_armor", [ex, 0.65, ez], [ex, 4.15, ez], 0.16, "rust-supervisor");
        s.addSphere("orange_glow", ex, 4.15, ez, 0.24, "rust-supervisor");
    }

    // Armored Wallet Vault + Prompt Pod on upper-right dorsal arc (-28 deg)
    const va = (-28 * Math.PI) / 180;
    const vx = Math.cos(va) * 7.85;
    const vz = Math.sin(va) * 7.85;
    const vy = 4.6;
    s.addBox("orange_armor", vx, vy, vz, 1.28, 0.88, 1.28, 28, "rust-keystore");
    s.addSphere("pink_glow", vx, vy + 0.05, vz, 0.42, "rust-keystore");
    s.addBox("orange_glass", vx, vy + 1.55, vz, 0.84, 0.54, 0.84, 28, "rust-prompt");
    s.addBox("pink_glow", vx, vy + 1.55, vz, 0.32, 0.09, 0.32, 28, "rust-prompt");

    // Bidding Bot + Mandate Signer Pod on front-right arc (+22 deg)
    const ba = (22 * Math.PI) / 180;
    const bx = Math.cos(ba) * 7.85;
    const bz = Math.sin(ba) * 7.85;
    const by = 4.6;
    s.addBox("slate_blue", bx, by - 0.32, bz, 1.25, 0.48, 1.25, -22, "bot-engine");
    s.addHex("yellow_glow", bx, by + 0.72, bz, 0.46, 0.54, 0, "bot-signer");
    s.addHex("orange_glass", bx, by + 0.72, bz, 0.9, 0.76, 30, "bot-signer");
    s.addBox("dormant_dark", bx + 1.45, by - 0.35, bz + 0.55, 0.38, 0.25, 0.44, -22, "bot-sniping");

    // Single blazing ember-orange Secret-Envelope v3 cord bridging Vault -> Bot!
    s.addTube("orange_glow", [vx, vy + 0.1, vz], [bx, by + 0.72, bz], 0.11, "rust-containment");
    s.addTube("ice_glow", [vx, vy + 0.1, vz], [bx, by + 0.72, bz], 0.036, "rust-containment");

    // -------------------------------------------------------------------------
    // UPPER HOLOGRAPHIC CROWN: USERLAND + BLOCKSPACE + ADMIN
    // -------------------------------------------------------------------------
    const crownY = 9.25;
    s.addBox("ice_glass", 0, crownY, 0, 2.55, 0.08, 2.55, 45, "ui-userland");
    s.addBox("obsidian_struct", 0, crownY - 0.1, 0, 2.48, 0.045, 2.48, 45, "ui-userland");
    s.addBlockspaceMiniGrid(0, crownY + 0.09, 0, 7, 0.29, 45, "ui-userland");
    s.addTube("cyan_glow", [0, beY + 0.72, 0], [0, crownY - 0.12, 0], 0.075, "ui-userland");

    // Admin Tauri Wing above Vault
    s.addBox("orange_glass", 5.2, crownY - 0.65, -2.5, 1.32, 0.07, 1.05, 25, "ui-admin");
    s.addBox("obsidian_dark", 5.2, crownY - 0.74, -2.5, 1.25, 0.04, 0.98, 25, "ui-admin");
    s.addBox("yellow_glow", 5.2, crownY - 0.54, -2.5, 0.64, 0.035, 0.38, 25, "ui-admin");
    s.addTube("yellow_glow", [5.2, crownY - 0.76, -2.5], [vx, vy + 2.1, vz], 0.045, "ui-admin");

    // Outer Public World Horizon Beacons (cleanly inside frame above bottom legend)
    const horizonBeacons = [
        { deg: 132, r: 9.8, col: "cyan_glow", id: "ext-rpc" },
        { deg: 74, r: 9.1, col: "yellow_glow", id: "ext-opensea" },
        { deg: -72, r: 10.2, col: "pink_glow", id: "ext-vvv" },
        { deg: 222, r: 10.2, col: "cyan_glow_soft", id: "ext-metadata" },
    ];
    for (const hb of horizonBeacons) {
        const a = (hb.deg * Math.PI) / 180;
        const hx = Math.cos(a) * hb.r;
        const hz = Math.sin(a) * hb.r;
        s.addHex("obsidian_plinth", hx, 0.24, hz, 0.92, 0.24, 0, hb.id);
        s.addCyl(hb.col, hx, 1.0, hz, 0.14, 0.62, hb.id);
        s.addSphere(hb.col, hx, 1.75, hz, 0.19, hb.id);
        s.addTube(hb.col, [hx, 1.35, hz], [Math.cos(a) * 6.2, 2.75, Math.sin(a) * 6.2], 0.042, hb.id);
    }

    // Callout anchors
    s.addAnchor("ui-userland", "USERLAND + BLOCKSPACE CROWN", "Isometric Explorer · Bid Books · Live Preview", "#f6e518", "left", [0, crownY + 0.3, 0]);
    s.addAnchor("be-usecases", "HEXAGONAL FASTIFY COLLAR", `${arch.meta.httpRouteCount} Routes · ${arch.useCases.totalFiles} Use Cases · :42710`, "#f8fefe", "left", [-2.2, beY + 0.2, 0.8]);
    s.addAnchor("ui-admin", "DESKTOP ADMIN (TAURI)", "System · Config · Wallets · Bots", "#f6e518", "right", [5.2, crownY - 0.5, -2.5]);
    s.addAnchor("db-sqlite", "SQLITE CANONICAL HEART", `${arch.migrations.count} Migrations · ${arch.migrations.tableCount} Tables · Levitating Core`, "#718dbc", "left", [-0.6, 3.8, 0.8]);
    s.addAnchor("nats-broker", "22-QUEUE NATS ORBITAL RING", ":42720 Durable Workqueue Bus", "#93d1de", "left", [-3.5, 3.8, 0.8]);
    s.addAnchor("ext-terraforms", "TERRAFORMS HYPERCASTLE + 111K", "20-Level Isometric Extension Side-Path", "#f9a4cb", "left", [tfX, 4.9, tfZ]);
    s.addAnchor("indexer", "12 INDEXER WORKER PYLONS", "Sync · Reorg · Bootstrap · Domain · Market", "#93d1de", "left", [-3.4, 4.2, 4.6]);
    s.addAnchor("rust-keystore", "RUST EXOSKELETON & VAULT", "Supervisor · Keystore (scrypt 2^18) · Prompt Sidecar", "#ec7e15", "right", [vx, vy + 1.5, vz]);
    s.addAnchor("rust-containment", "SECRET-ENVELOPE v3 LEASE", "One-Shot Stdin Handoff · Fail-Closed", "#ec7e15", "right", [(vx + bx) * 0.5, vy + 0.4, (vz + bz) * 0.5]);
    s.addAnchor("bot-signer", "BIDDING BOT + MANDATE PRISM", "Restricted EIP-712 Signer · Seaport 1.6", "#f6e518", "right", [bx, by + 0.8, bz]);
    s.addAnchor("external", "PUBLIC EXTERNAL BEACONS", "ETH RPC/WS · OpenSea · VVV · IPFS", "#dad7cc", "right", [Math.cos((74 * Math.PI) / 180) * 9.1, 1.7, Math.sin((74 * Math.PI) / 180) * 9.1]);

    return s;
}

const scenes = [buildCitadelScene(), buildMotherboardScene(), buildReactorScene()];

for (const sc of scenes) {
    const jsonPath = path.join(DATA_DIR, `scene-${sc.name}.json`);
    const artPath = path.join(DATA_DIR, `scene-${sc.name}.artscene`);
    fs.writeFileSync(jsonPath, JSON.stringify(sc.toJSON(), null, 2) + "\n", "utf8");
    fs.writeFileSync(artPath, sc.serializeArtscene(), "utf8");
    console.log(
        `Built scene "${sc.name}" (${sc.prims.length} primitives, ${sc.anchors.length} anchors) -> ${path.relative(VIZ_ROOT, artPath)}`,
    );
}
