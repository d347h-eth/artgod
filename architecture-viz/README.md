# ArtGod Interactive 3D Architecture & History Studio

Self-contained, codebase-driven 3D architectural visualization and commit-history
studio for ArtGod, organized under `architecture-viz/` with its web app wired as
the `@artgod/architecture-viz` Yarn workspace.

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

1. Install root workspace dependencies (if not already installed):

```sh
yarn install --immutable
```

2. Run the interactive studio in development mode (automatically extracts fresh
   `timeline.json` from `main`):

```sh
yarn workspace @artgod/architecture-viz dev
```

Or build the standalone static site (`architecture-viz/web/dist/`), preview it,
or stage it for `landing-worker`:

```sh
yarn workspace @artgod/architecture-viz build
yarn workspace @artgod/architecture-viz preview
yarn build:landing:timeline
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
