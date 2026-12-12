# ArtGod Interactive 3D Architecture & History Studio

Self-contained, codebase-driven 3D architectural visualization and commit-history
studio for ArtGod, isolated inside `architecture-viz/` without modifying
ArtGod's root `package.json` or `yarn.lock`.

## Primary Interactive Web Studio (`web/`)

A Three.js (`WebGLRenderer` / WebGL2) + TypeScript + Vite interactive 3D
motherboard driven by ArtGod's real `main` branch history (`2025-12-31` through
present):

- Permanent domain-mapped motherboard layout with in-place component growth and
  upgrades (SQLite stacking 1 to 92 migrations, NATS JetStream lighting 1 to 22
  rails, 12 indexer worker dies, Hexagonal Fastify Backend morphing from early
  API to Ports & Adapters, Isometric Blockspace sprouting on Userland, Rust
  Vault + `secret-envelope v1 -> v2 -> v3` bridge across the Southeast security
  moat into the Mandate-Restricted Bidding Bot, 111K + VVV multi-venue).
- Contract-accurate 20-level Terraforms Hypercastle geometry imported directly
  from `shared/extensions/terraforms-structure.ts`
  (`TERRAFORMS_LEVEL_DIMENSIONS`).
- Interactive hover/click 3D raypicking, on-demand component inspector drawer,
  toggleable labels (`HOVER` / `ALL` / `OFF`), smooth camera preset fly-to
  (`MAP`, `VAULT`, `HYPERCASTLE`, `SQLITE+NATS`, `BACKEND`, `TOP`), selective
  HDR bloom, animated data-flow pulses, and a full historical timeline scrubber
  with playback speed and milestone pins.

### Quick Start

1. Extract the live git-history timeline (`data/timeline.json` and
   `web/public/data/timeline.json`):

```sh
node architecture-viz/scripts/extract-timeline.mjs
```

2. Install local web dependencies (first time only, isolated in
   `architecture-viz/web/`):

```sh
npm --prefix architecture-viz/web install
```

3. Run the interactive studio in development or preview mode:

```sh
npm --prefix architecture-viz/web run dev
```

Or build the standalone static site (`architecture-viz/web/dist/`) and preview:

```sh
npm --prefix architecture-viz/web run build
npm --prefix architecture-viz/web run preview
```

### Verification

Run timeline schema and history invariant tests:

```sh
node --test architecture-viz/scripts/verify-timeline.test.mjs
```

Run the maintained Playwright WebGL2 runtime and screenshot verifier (writes
screenshots into `architecture-viz/renders/web-verify/`):

```sh
node architecture-viz/scripts/verify-web-render.mjs
```

## Living Plan and Phase 1 Tools

- `architecture-viz/PLAN.md`: living plan, design decisions, progress log, and
  future extension backlog.
- `architecture-viz/renderer/artgod_ray.rs`: zero-dependency multi-threaded
  Rust PBR raytracer from Phase 1 static drafts (`renders/draft-*.png`).
- `architecture-viz/blender/export_to_blender.py`: Blender 4.x Cycles OptiX
  Python importer for optional offline 4K/8K GPU path-traced stills.
