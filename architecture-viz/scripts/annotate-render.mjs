#!/usr/bin/env node
/**
 * Projects camera-matched 3D anchor points from project-<name>.json onto
 * a crisp architectural blueprint SVG overlay, rasterizes via rsvg-convert,
 * and composites onto the raytraced PNG via ImageMagick.
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIZ_ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(VIZ_ROOT, "data");
const RENDERS_DIR = path.join(VIZ_ROOT, "renders");

function escXml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function layoutColumn(items, minY, maxY, minGap) {
    if (items.length === 0) return [];
    const sorted = [...items].sort((a, b) => a.y - b.y);
    const placed = sorted.map((it) => ({ ...it, ly: Math.max(minY, Math.min(maxY, it.y)) }));

    // Forward pass: push overlapping labels down
    for (let i = 1; i < placed.length; i++) {
        if (placed[i].ly < placed[i - 1].ly + minGap) {
            placed[i].ly = placed[i - 1].ly + minGap;
        }
    }
    // If bottom overflows, pull upward cleanly
    const overflow = placed[placed.length - 1].ly - maxY;
    if (overflow > 0) {
        for (const p of placed) p.ly -= overflow;
        for (let i = placed.length - 2; i >= 0; i--) {
            if (placed[i].ly > placed[i + 1].ly - minGap) {
                placed[i].ly = placed[i + 1].ly - minGap;
            }
        }
        // Clamp top if extremely crowded
        if (placed[0].ly < minY) {
            const span = maxY - minY;
            const step = placed.length > 1 ? span / (placed.length - 1) : 0;
            for (let i = 0; i < placed.length; i++) {
                placed[i].ly = minY + i * step;
            }
        }
    }
    return placed;
}

function buildOverlaySvg(scene, proj) {
    const W = proj.width;
    const H = proj.height;
    const scale = W / 1440;
    const padX = Math.round(28 * scale);
    const boxW = Math.round(318 * scale);
    const boxH = Math.round(44 * scale);
    const minGap = Math.round(54 * scale);

    const leftAnchors = layoutColumn(
        proj.anchors.filter((a) => a.side === "left"),
        Math.round(115 * scale),
        H - Math.round(92 * scale),
        minGap,
    );
    const rightAnchors = layoutColumn(
        proj.anchors.filter((a) => a.side !== "left"),
        Math.round(115 * scale),
        H - Math.round(92 * scale),
        minGap,
    );

    const parts = [];
    parts.push(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    );
    parts.push(`<defs>
  <style>
    .mono { font-family: "DejaVu Sans Mono", "Courier New", Menlo, Monaco, monospace; }
  </style>
  <filter id="glow" x="-40%" y="-40%" width="180%" height="180%">
    <feGaussianBlur stdDeviation="${(2.2 * scale).toFixed(1)}" result="blur"/>
    <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
</defs>`);

    // Subtle crisp architectural corner brackets
    const m = Math.round(16 * scale);
    const bLen = Math.round(24 * scale);
    parts.push(`<g stroke="#718dbc" stroke-opacity="0.55" stroke-width="${(1.2 * scale).toFixed(1)}" fill="none">
  <path d="M ${m} ${m + bLen} L ${m} ${m} L ${m + bLen} ${m}"/>
  <path d="M ${W - m - bLen} ${m} L ${W - m} ${m} L ${W - m} ${m + bLen}"/>
  <path d="M ${m} ${H - m - bLen} L ${m} ${H - m} L ${m + bLen} ${H - m}"/>
  <path d="M ${W - m - bLen} ${H - m} L ${W - m} ${H - m} L ${W - m} ${H - m - bLen}"/>
</g>`);

    // Top-left ArtGod Title Header (sized dynamically so subtitle never overflows)
    const titleX = padX;
    const titleY = Math.round(44 * scale);
    const titleBoxW = Math.round(
        Math.max(
            540,
            scene.title.length * 12.6 + 44,
            scene.subtitle.length * 6.8 + 44,
        ) * scale,
    );
    parts.push(`<rect x="${titleX - Math.round(8 * scale)}" y="${Math.round(22 * scale)}" width="${titleBoxW}" height="${Math.round(58 * scale)}" fill="#1c1a19" fill-opacity="0.76" stroke="#718dbc" stroke-opacity="0.55" stroke-width="${(1 * scale).toFixed(1)}"/>`);
    parts.push(`<rect x="${titleX - Math.round(8 * scale)}" y="${Math.round(22 * scale)}" width="${Math.round(4 * scale)}" height="${Math.round(58 * scale)}" fill="#f6e518"/>`);
    parts.push(
        `<text x="${titleX + Math.round(8 * scale)}" y="${titleY}" class="mono" font-size="${Math.round(17 * scale)}" font-weight="700" letter-spacing="${(1.8 * scale).toFixed(1)}" fill="#f6e518">${escXml(scene.title)}</text>`,
    );
    parts.push(
        `<text x="${titleX + Math.round(8 * scale)}" y="${titleY + Math.round(22 * scale)}" class="mono" font-size="${Math.round(10.5 * scale)}" letter-spacing="${(0.5 * scale).toFixed(1)}" fill="#dad7cc">${escXml(scene.subtitle)}</text>`,
    );

    // Top-right Live Codebase Telemetry Strip
    const meta = scene.meta;
    const badgeW = Math.round(375 * scale);
    const badgeX = W - padX - badgeW;
    parts.push(`<rect x="${badgeX}" y="${Math.round(22 * scale)}" width="${badgeW}" height="${Math.round(58 * scale)}" fill="#1c1a19" fill-opacity="0.72" stroke="#718dbc" stroke-opacity="0.55" stroke-width="${(1 * scale).toFixed(1)}"/>`);
    parts.push(
        `<text x="${badgeX + Math.round(12 * scale)}" y="${Math.round(42 * scale)}" class="mono" font-size="${Math.round(10.5 * scale)}" fill="#93d1de">LOCAL-FIRST ARCHITECTURE // PORT RANGE 427xx</text>`,
    );
    parts.push(
        `<text x="${badgeX + Math.round(12 * scale)}" y="${Math.round(62 * scale)}" class="mono" font-size="${Math.round(10 * scale)}" fill="#dad7cc">${meta.workerRuntimeCount} WORKERS · ${meta.queueCount} QUEUES · ${meta.migrationCount} MIGRATIONS · ${meta.httpRouteCount} ROUTES</text>`,
    );

    // Render left and right callouts
    const renderSide = (items, isLeft) => {
        for (const a of items) {
            const bx = isLeft ? padX : W - padX - boxW;
            const by = Math.round(a.ly - boxH / 2);
            const connX = isLeft ? bx + boxW : bx;
            const elbowX = isLeft
                ? connX + Math.round(24 * scale)
                : connX - Math.round(24 * scale);

            // Leader polyline
            parts.push(
                `<polyline points="${connX},${a.ly.toFixed(1)} ${elbowX},${a.ly.toFixed(1)} ${a.x.toFixed(1)},${a.y.toFixed(1)}" fill="none" stroke="${escXml(a.color)}" stroke-opacity="0.78" stroke-width="${(1.25 * scale).toFixed(1)}"/>`,
            );
            // Target anchor halo + crisp core dot
            parts.push(
                `<circle cx="${a.x.toFixed(1)}" cy="${a.y.toFixed(1)}" r="${(5.2 * scale).toFixed(1)}" fill="none" stroke="${escXml(a.color)}" stroke-opacity="0.85" stroke-width="${(1.2 * scale).toFixed(1)}" filter="url(#glow)"/>`,
            );
            parts.push(
                `<circle cx="${a.x.toFixed(1)}" cy="${a.y.toFixed(1)}" r="${(2.4 * scale).toFixed(1)}" fill="#f8fefe"/>`,
            );

            // Label plate
            parts.push(
                `<rect x="${bx}" y="${by}" width="${boxW}" height="${boxH}" fill="#1d1b1a" fill-opacity="0.82" stroke="${escXml(a.color)}" stroke-opacity="0.65" stroke-width="${(1 * scale).toFixed(1)}"/>`,
            );
            const barX = isLeft ? bx : bx + boxW - Math.round(3.5 * scale);
            parts.push(
                `<rect x="${barX}" y="${by}" width="${Math.round(3.5 * scale)}" height="${boxH}" fill="${escXml(a.color)}"/>`,
            );
            const tx = bx + Math.round((isLeft ? 12 : 10) * scale);
            parts.push(
                `<text x="${tx}" y="${by + Math.round(18 * scale)}" class="mono" font-size="${Math.round(11 * scale)}" font-weight="700" letter-spacing="${(0.7 * scale).toFixed(1)}" fill="${escXml(a.color)}">${escXml(a.label)}</text>`,
            );
            parts.push(
                `<text x="${tx}" y="${by + Math.round(34 * scale)}" class="mono" font-size="${Math.round(9.4 * scale)}" fill="#dad7cc">${escXml(a.sublabel)}</text>`,
            );
        }
    };

    renderSide(leftAnchors, true);
    renderSide(rightAnchors, false);

    // Bottom subtle color-code legend bar
    const legY = H - Math.round(28 * scale);
    const legendItems = [
        { c: "#718dbc", t: "SQLITE & SHARED BEDROCK" },
        { c: "#93d1de", t: "NATS BUS & INDEXER ENGINE" },
        { c: "#f9a4cb", t: "TERRAFORMS & 111K EXTENSIONS" },
        { c: "#ec7e15", t: "RUST VAULT & SECRET-ENVELOPE v3" },
        { c: "#f6e518", t: "BIDDING BOT & USER SURFACES" },
        { c: "#f8fefe", t: "HEXAGONAL FASTIFY BACKEND" },
    ];
    let lx = padX;
    for (const item of legendItems) {
        parts.push(
            `<rect x="${lx}" y="${legY - Math.round(8 * scale)}" width="${Math.round(9 * scale)}" height="${Math.round(9 * scale)}" fill="${item.c}"/>`,
        );
        parts.push(
            `<text x="${lx + Math.round(14 * scale)}" y="${legY}" class="mono" font-size="${Math.round(9.2 * scale)}" fill="#dad7cc">${escXml(item.t)}</text>`,
        );
        lx += Math.round((item.t.length * 6.4 + 34) * scale);
    }

    parts.push(`</svg>\n`);
    return parts.join("\n");
}

const names = process.argv.slice(2);
const targets = names.length > 0 ? names : ["citadel", "motherboard", "reactor"];

for (const name of targets) {
    const scene = JSON.parse(
        fs.readFileSync(path.join(DATA_DIR, `scene-${name}.json`), "utf8"),
    );
    const proj = JSON.parse(
        fs.readFileSync(path.join(DATA_DIR, `project-${name}.json`), "utf8"),
    );
    const svg = buildOverlaySvg(scene, proj);
    const svgPath = path.join(DATA_DIR, `overlay-${name}.svg`);
    const overlayPng = path.join(DATA_DIR, `overlay-${name}.png`);
    const basePng = path.join(RENDERS_DIR, `draft-${name}.png`);
    const outPng = path.join(RENDERS_DIR, `draft-${name}-annotated.png`);

    fs.writeFileSync(svgPath, svg, "utf8");
    execFileSync("rsvg-convert", ["-o", overlayPng, svgPath]);
    execFileSync("magick", [basePng, overlayPng, "-composite", outPng]);
    console.log(`Annotated render -> ${path.relative(VIZ_ROOT, outPng)}`);
}
