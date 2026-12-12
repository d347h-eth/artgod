# ArtGod Interactive 3D Architecture & History Studio — Living Plan

Mutable design, implementation, and progress document for the interactive
web-based 3D architectural visualization of ArtGod's internals and commit
history.

## Vision and Product Direction

Create a fast, interactive, web-based 3D architectural motherboard depicting
ArtGod's internal software architecture from inside out, driven by real
repository structure and `main` branch history from December 2025 to now.

Core priorities (agreed with maintainer):

1. Motherboard layout as the primary spatial metaphor: map-like, permanent
   domain bays, immediately legible orientation, minimal spatial churn during
   history playback.
2. Interactive inspection over static annotation clutter: clean 3D view by
   default, hover/click raypicking directly on components, on-demand inspector
   drawer, and toggleable label modes (`Hover` / `All` / `Off`).
3. Historical evolution driven by real `main` history: start at the real
   foundation (`2025-12-30`, skipping initial June/July 2025 scaffolding and
   `PGlite`), parse first-parent commits prior to the merge-workflow era
   (`2026-04-14`) and merges (plus genuine structural commits) afterward,
   filtering out no-op doc/test/version-bump commits so every timeline step
   represents real architectural progress.
4. In-place evolution within domain slots: components stay in their fixed
   motherboard bay and grow, stack, light up, or upgrade in place (for example
   SQLite migrations `1 -> 92`, NATS rails `1 -> 22`, `secret-envelope v1 -> v2 -> v3`,
   Terraforms -> 20-level Hypercastle).
5. Contract-accurate Terraforms Hypercastle geometry: read
   `TERRAFORMS_LEVEL_DIMENSIONS` directly from
   `shared/extensions/terraforms-structure.ts`
   (`[4, 8, 8, 16, 16, 24, 24, 24, 16, 32, 32, 16, 48, 48, 24, 24, 16, 8, 8, 4]`)
   so the 20-level spire depicts its authentic pinched diamond/spindle profile.
6. Real hardware-accelerated web target: Three.js (`WebGLRenderer` / WebGL2)
   with PBR materials, studio `RoomEnvironment` IBL, soft shadows, selective
   HDR bloom (`UnrealBloomPass`), `EdgesGeometry` architectural crispness,
   instanced rendering, smooth damped `OrbitControls`, and animated data-flow
   pulses.

## System Architecture

### 1. Decoupled Protocol (`timeline.json`)

The history extractor and the 3D web renderer communicate strictly through one
declarative JSON schema (`schemaVersion: 1`):

- `project`: repo metadata, date range, commit counts, frame count.
- `hypercastleDimensions`: exact 20-level width array imported from
  `shared/extensions/terraforms-structure.ts`.
- `catalog`:
  - `zones`: architectural domains and ArtGod chrome palette colors.
  - `components`: static permanent slot layout (`id`, `label`, `shortLabel`,
    `zone`, `port`, `role`, `bay`, `archetype`, `invariants`).
  - `edges`: static conduit topology (`id`, `from`, `to`, `kind`, `label`).
- `milestones`: curated major architectural inflection points referencing exact
  frame indexes.
- `frames`: ordered full-state snapshots for O(1) random timeline scrubbing.
  Each frame carries commit metadata (`sha`, `date`, `title`, `isMerge`,
  `releaseTag`, `milestoneId`), `changedIds`, repo-wide `metrics`, active
  `components` map (`scale`, `count`, `variant`, `files`, `detail`), and active
  `edges` list.

The Three.js renderer maintains one persistent GPU rig per `ComponentId` and
smoothly reconciles `prevFrame -> targetFrame` on every step or slider scrub
(ease-out rise on appear, smooth height/stack growth, highlight pulse on changed
components, and clean retract on removal).

### 2. Directory Layout (Isolated Inside `architecture-viz/`)

Keep ArtGod's root `package.json`, `yarn.lock`, and workspaces completely
untouched:

- `architecture-viz/PLAN.md`: this live plan and progress tracker.
- `architecture-viz/scripts/extract-timeline.mjs`: fast single-pass git history
  extractor producing `architecture-viz/data/timeline.json` and syncing into
  `architecture-viz/web/public/data/timeline.json`.
- `architecture-viz/web/`: standalone Vite + TypeScript + Three.js application
  with its own isolated `package.json` and `dist/` static build output.
- `architecture-viz/renderer/` & `architecture-viz/blender/`: retained from
  Phase 1 static-draft exploration (still usable for offline stills/RTX export).

## Live Progress Log

- [x] Phase 1 complete: repository ingestion, live architecture extractor,
  multi-threaded Rust PBR raytracer, three initial static 3D drafts (`citadel`,
  `motherboard`, `reactor`), Blender OptiX exporter, and direction alignment on
  the interactive Motherboard + History pivot.
- [x] Step 1: Persist living plan document (`architecture-viz/PLAN.md`).
- [x] Step 2: Scaffold isolated `architecture-viz/web/` package (`three` r176,
  `@types/three`, `vite` 6, `typescript` 5.8) without modifying ArtGod's root
  `package.json` or `yarn.lock`.
- [x] Step 3: Build real git-history-to-timeline preprocessor
  (`architecture-viz/scripts/extract-timeline.mjs`) scanning 458 first-parent
  commits from `2025-12-31` (`64c25c7f`) through `main` and importing
  `TERRAFORMS_LEVEL_DIMENSIONS` directly from
  `shared/extensions/terraforms-structure.ts`.
- [x] Step 4: Verify extracted timeline (`72` structural frames, `0` empty
  frames, `33` permanent motherboard components, `13` milestones, `303.6 KB`
  compact JSON) via `scripts/verify-timeline.test.mjs` (`6/6` tests passing).
- [x] Step 5: Build Three.js WebGL2 Motherboard 3D engine (`web/src/scene/`)
  with PBR materials, `RoomEnvironment` IBL, soft shadows, selective HDR bloom,
  instanced 46-plate SQLite stack (92 migrations), 22-rail NATS spine, 12
  indexer worker dies, contract-accurate 20-level Terraforms Hypercastle,
  Hexagonal Fastify Backend in-place morph, 49-tile Isometric Blockspace deck,
  Southeast security moat with Rust Vault + `secret-envelope v1 -> v2 -> v3` +
  Bidding Bot Mandate prism, animated conduit pulses, and presence-modulated
  regional lighting.
- [x] Step 6: Build interactive ArtGod UI/UX (`web/index.html`, `src/styles.css`,
  `src/main.ts`) with hover/click 3D raypicking, on-demand slide-in Inspector
  Drawer, camera presets (`MAP`, `VAULT`, `HYPERCASTLE`, `SQLITE+NATS`,
  `BACKEND`, `TOP`), toggleable labels (`HOVER` / `ALL` / `OFF`), playback speed
  (`1x`–`8x`), milestone jump pins, keyboard controls, and changed-component
  focus chips.
- [x] Step 7: Verified strict `tsc --noEmit`, `vite build` (154 KB gzipped
  bundle), `6/6` timeline contract tests, and Playwright headless WebGL2
  runtime + 5 rendered milestone screenshots (`0` console/page errors). Visual
  review drove refinements for clean initial-frame snapping, sharp individual
  NATS rails without bloom blowout, raised Hypercastle framing, removal of
  double-pass glass transmission overhead, and presence-modulated regional
  lighting.
- [x] Hypercastle refinement: removed the vertical central spine and floating
  summit orb from `web/src/scene/rigs.ts` so the 20 contract-sized levels stand
  as a pure architectural silhouette (`tsc --noEmit && vite build` re-verified).
- [x] Orbit speed tuning: updated `web/src/scene/motherboard-engine.ts` to call
  `controls.update(dt)` with `autoRotateSpeed = 2.0` (exact 30-second
  frame-rate-independent 360-degree orbit).
- [x] Cloudflare Landing Worker integration (`landing-worker/`): added the
  public read-only instance callout (Terraforms + 111K), the new-tab
  `/timeline/` interactive 3D timeline callout, `308` `/timeline` -> `/timeline/`
  canonical redirect, gitignored build-time staging into
  `landing-worker/public/timeline/` via `yarn build:landing:timeline`
  (`architecture-viz/scripts/stage-landing-timeline.mjs`, 5 files / 884.9 KB
  uncompressed, sourcemaps excluded), Worker unit tests (`landing-worker/src/index.test.mjs`),
  and Playwright landing render verification (`verify-landing-render.mjs`).

## Post-Polish Verification Note

After the final visual polish (adjusting the `HYPERCASTLE` camera preset framing,
modulating regional bounce light intensity by component presence, and refining
the Genesis frame display title), `extract-timeline.mjs`,
`verify-timeline.test.mjs`, and `npm run build` all re-ran and passed. The
Playwright screenshot suite (`scripts/verify-web-render.mjs`) passed on the
previous build immediately before those three minor tweaks and can be re-run
anytime to refresh `renders/web-verify/*.png`.

## Design Extensions and Future Ideas (Backlog)

- **Audio-reactive / subtle procedural soundscape toggle**: optional muted-by-default
  soft synth pulse when major milestones or migrations land during fast playback.
- **Live local runtime telemetry mode**: optional toggle connecting read-only to
  a local running ArtGod instance (`127.0.0.1:42710` / Prometheus metrics) so
  conduit pulse speed reflects actual live RPC, NATS, SQLite, and Bidding Bot
  throughput.
- **Per-commit diff drill-down / GitHub commit links**: deep-link each timeline
  step to its GitHub commit/PR URL and display top changed files inside the
  inspector.
- **Embeddable widget mode**: query param (`?embed=1`) hiding outer chrome for
  embedding inside `artgod.network` or `landing-worker`.
- **WebGPURenderer upgrade path**: swap `WebGLRenderer` for Three.js
  `WebGPURenderer` + TSL once Firefox/Linux/Safari WebGPU parity stabilizes,
  keeping `timeline.json` unchanged.
- **Export current timeline frame to Blender OptiX**: button exporting any
  scrubbed historical timestamp into `scene-<sha>.json` for 4K/8K RTX 2080 Super
  stills or turntable renders.
