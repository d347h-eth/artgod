import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VIZ_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(VIZ_ROOT, "..");

const timeline = JSON.parse(
    fs.readFileSync(path.join(VIZ_ROOT, "data", "timeline.json"), "utf8"),
);
const publicTimeline = JSON.parse(
    fs.readFileSync(
        path.join(VIZ_ROOT, "web", "public", "data", "timeline.json"),
        "utf8",
    ),
);

test("data/timeline.json and web/public/data/timeline.json stay in sync", () => {
    assert.deepEqual(publicTimeline, timeline);
});

test("hypercastleDimensions matches TERRAFORMS_LEVEL_DIMENSIONS contract verbatim", () => {
    const src = fs.readFileSync(
        path.join(REPO_ROOT, "shared/extensions/terraforms-structure.ts"),
        "utf8",
    );
    const match = src.match(/TERRAFORMS_LEVEL_DIMENSIONS\s*=\s*\[([^\]]+)\]/s);
    assert.ok(match, "TERRAFORMS_LEVEL_DIMENSIONS not found in source");
    const expected = match[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map(Number);
    assert.deepEqual(timeline.hypercastleDimensions, expected);
    assert.equal(timeline.hypercastleDimensions.length, 20);
    assert.equal(timeline.hypercastleDimensions[0], 4);
    assert.equal(timeline.hypercastleDimensions[12], 48);
    assert.equal(timeline.hypercastleDimensions[13], 48);
    assert.equal(timeline.hypercastleDimensions[19], 4);
});

test("timeline starts at Dec 2025 foundation and has zero dead/empty frames", () => {
    assert.ok(timeline.frames.length >= 40);
    assert.ok(timeline.frames[0].date >= "2025-12-30");
    for (let i = 0; i < timeline.frames.length; i++) {
        const f = timeline.frames[i];
        assert.equal(f.index, i);
        assert.ok(
            f.changedIds.length > 0,
            `Frame ${i} (${f.date} ${f.title}) has empty changedIds`,
        );
        if (i > 0) {
            assert.ok(
                f.date >= timeline.frames[i - 1].date,
                `Out-of-order date at frame ${i}`,
            );
        }
    }
});

test("every active edge connects only active components in the same frame", () => {
    for (const f of timeline.frames) {
        for (const edgeId of f.edges) {
            const spec = timeline.catalog.edges[edgeId];
            assert.ok(spec, `Unknown edge ${edgeId} at frame ${f.index}`);
            assert.ok(
                f.components[spec.from]?.active,
                `Edge ${edgeId} source ${spec.from} inactive at frame ${f.index}`,
            );
            assert.ok(
                f.components[spec.to]?.active,
                `Edge ${edgeId} target ${spec.to} inactive at frame ${f.index}`,
            );
        }
    }
});

test("all catalog components exist in the final frame with valid firstSeenFrame", () => {
    const last = timeline.frames[timeline.frames.length - 1];
    for (const comp of Object.values(timeline.catalog.components)) {
        assert.ok(
            last.components[comp.id]?.active,
            `Component ${comp.id} missing in final frame`,
        );
        const birth = timeline.frames[comp.firstSeenFrame];
        assert.ok(
            birth?.components[comp.id]?.active,
            `Component ${comp.id} inactive at its firstSeenFrame ${comp.firstSeenFrame}`,
        );
        if (comp.firstSeenFrame > 0) {
            const before = timeline.frames[comp.firstSeenFrame - 1];
            assert.ok(
                !before.components[comp.id]?.active,
                `Component ${comp.id} already active before firstSeenFrame ${comp.firstSeenFrame}`,
            );
        }
    }
});

test("milestones are strictly ordered and cover major architectural eras", () => {
    const ids = timeline.milestones.map((m) => m.id);
    for (const required of [
        "ms-genesis",
        "ms-nats-sync",
        "ms-hexagonal",
        "ms-desktop",
        "ms-terraforms",
        "ms-vault",
        "ms-bidding",
        "ms-hypercastle",
        "ms-envelope-v3",
        "ms-111k-vvv",
        "ms-now",
    ]) {
        assert.ok(ids.includes(required), `Missing milestone ${required}`);
    }
    for (let i = 1; i < timeline.milestones.length; i++) {
        assert.ok(
            timeline.milestones[i].frameIndex >
                timeline.milestones[i - 1].frameIndex,
            "Milestones must have strictly increasing frameIndex",
        );
    }
});
