# Desktop Runtime Registry Maintenance

This document is a maintainer guide for adding/removing desktop-managed runtimes.

Goal: keep all explicit runtime lists/maps in sync across build, supervisor, dev launchers, and observability.

This now covers two runtime families:

- fail-fast core composition runtimes (`backend`, `indexer/*`, `nats`)
- wallet-bound trading bot runtimes (`trading/*`)

Short-lived startup prerequisites use the separate
[startup recovery task recipe](08-startup-recovery-tasks.md). Their artifact and
log registration overlaps this guide, but they are not long-running workers.

## Why This Exists

Runtime composition is currently explicit, not auto-discovered.

That is intentional for clarity and fail-fast behavior, but it means adding or removing a worker requires touching multiple files. If one list is missed, desktop startup/build/monitoring can drift.

## Runtime Registry Touchpoints

Treat the following files as the full runtime registry surface.

### 1) Production Runtime Artifact Build Map

File:

- `scripts/build/build-runtime-artifacts.mjs`

What is explicit here:

- backend runtime entrypoint (`server`)
- indexer worker artifact entrypoints (`entryPoints` object keys)
- trading bot artifact entrypoints (`entryPoints` object keys)

If a worker is missing here, no `dist-desktop` artifact is produced for desktop runtime mode.

### 2) Desktop Supervisor Launch Map

File:

- `src-tauri/src/runtime/process_registry.rs`
- `src-tauri/src/runtime/supervisor.rs`

What is explicit here:

- `BACKEND_ARTIFACT`
- `INDEXER_WORKERS` list of `(process_name, artifact_relative_path)`
- `BOT_RUNTIME_SPECS` list of wallet-bound bot process names, artifacts, and critical dependencies
- expected app-data log filenames are derived from the same registry so
  late-started wallet-bound bot logs exist before Alloy tails them

Supervisor uses these lists to spawn, monitor, and log runtime processes.

The supervisor uses the role names in `shared/security/runtime-contract.json`.
An installed entrypoint must accept only its own role during native bootstrap.
Declare broker access in `scripts/security/generate-nats-role-permissions.ts`
using the queue and consumer owners. Run `yarn security:generate` and review the
resulting grants, including delivery subjects and any outbox notifications.

The OpenSea stream and bootstrap workers require an enabled OpenSea integration.
The reconciliation scheduler and worker also serve VVV, so both start when
OpenSea is disabled. All four remain in the build and process registries.

If a worker is missing here, desktop app will not start it even if artifact exists.

### 3) Tauri Build Composition Hook

File:

- `src-tauri/tauri.conf.json`

What is explicit here:

- `beforeBuildCommand = "yarn build:sqlite-native --if-needed && yarn build:admin && yarn build:userland && yarn build:desktop-runtime && yarn build:desktop-runtime-resources && yarn build:desktop-sidecars --profile release && node ./scripts/build/macos-code-signing.mjs sign-staged"`

This must continue to build the target-matching SQLite binding before runtime
resource staging and sign final staged macOS Mach-O files before desktop
packaging.
Staging must include both runtime artifacts and runtime dependencies:

- bundled Node runtime (`resources/runtime/node/node(.exe)`)
- bundled NATS runtime (`resources/runtime/nats/nats-server(.exe)`)
- reviewed package-local native dependencies (`backend/node_modules`,
  `indexer/node_modules`, and the SQLite-only `trading/node_modules`)
- no project Yarn cache, install state, or PnP hooks

An explicit distribution target must agree with any active Tauri/Cargo target
context. If only one is present it owns resolution; with neither, resolution
falls back to the build host. For `universal-apple-darwin`, Node, NATS, the
native prompt, and `better-sqlite3` are fat `x86_64` + `arm64` binaries; backend
and indexer each stage both official Darwin Sharp/libvips package pairs for
process-architecture selection. Keep this one target contract shared when a
runtime adds or removes native dependencies.

### 4) Root Build Command Wiring

File:

- `package.json` (root)

What is explicit here:

- `build:runtime`
- `build:desktop-runtime`
- `build:desktop-runtime-resources`
- `build:desktop:no-bundle`
- `clean:build`
- root workspace list, which must include `trading` once wallet-bound bot runtimes exist

These commands are the stable interface used by Tauri build and developers.
`build:runtime` keeps the full local/deploy observability graph;
`build:desktop-runtime` is the only artifact profile accepted by desktop
resource staging. That desktop profile keeps backend/indexer metrics and every
APM/profile path on no-op adapters. Its only exporter exception is the reviewed
trading Prometheus facade used by the opt-in loopback bidding endpoint.

### 5) Indexer Dev Runtime Script Registry

Files:

- `indexer/package.json` (`dev:*` scripts)
- `scripts/indexer-dev.sh` (`start_worker` list)

What is explicit here:

- dev command name per runtime
- dev launcher process names and startup list order

This is separate from Tauri production composition, but should stay aligned with runtime topology.

Trading bot runtimes do not currently have a parallel standalone dev launcher.
They are desktop-managed only.

### 6) Worker Identity + Metrics Port Mapping

Files:

- `indexer/src/runtime/*.ts` (worker string in APM/Metrics setup)
- `indexer/src/config/observability-env.ts` (`metrics.ports.*` map)
- `config/settings.manifest.toml` (source for matching `INDEXER_METRICS_PORT_*` vars)
- `.env.example` and `shared/config/generated-settings-defaults.ts` (generated from the settings manifest)
- `observability/prometheus/targets.json` (scrape targets + job/runtime labels)

What is explicit here:

- runtime worker identifier strings
- metric port assignment per runtime
- Prometheus target list

If this drifts, metrics dashboards and scrape health will be incomplete even if runtime is running.

### 7) Human Runtime Topology Docs

Files:

- `README.md` (runtime list + common commands)
- `docs/indexer/00-overview.md` (runtime topology)
- `docs/indexer/10-observability-and-metrics.md` (metrics port map)

These are not runtime code, but should be updated in the same PR to prevent operator confusion.

### 8) Runtime Readiness and Simulation Composition

`shared/runtime/readiness.ts` owns the readiness log labels shared by production
entrypoints and the deterministic simulation. Keep a runtime's existing label
there when adding it to the simulation; the simulation acknowledges its actual
structured `info` readiness log after normal startup.

`scripts/simulation/guest/runtime-manifest.mjs` selects the production entrypoints
used by each simulation journey. The guest builds these under a separate
`simulation` profile with development transport and desktop exporter limits.
Actor aliases belong to the harness.

## Add Runtime Checklist

When adding a new indexer runtime (example `foo-worker`):

1. Add runtime entrypoint.
   : Create `indexer/src/runtime/foo-worker.ts` with explicit `worker` identity for metrics/APM.

2. Add dev script.
   : Add `dev:foo-worker` in `indexer/package.json`.

3. Add artifact build entrypoint.
   : Add `foo-worker` in `scripts/build/build-runtime-artifacts.mjs` `entryPoints`.

4. Ensure runtime resource staging includes the new artifact.
   : Validate `scripts/build/prepare-desktop-runtime-resources.mjs` copies `indexer/dist-desktop/*` (all workers are included by directory copy), stages bundled Node+NATS runtimes (`resources/runtime/node/node(.exe)`, `resources/runtime/nats/nats-server(.exe)`), and materializes only the indexer's reviewed package-local native dependency closure.

5. Add supervisor launch mapping.
   Use the generated `runtime_roles` constant and the artifact path in
   `INDEXER_WORKERS`. Use the matching shared role for the worker’s bootstrap
   check. Regenerate the contract and broker permissions with `yarn security:generate`.

6. Add dev launcher wiring (optional but expected).
   : Add `start_worker "indexer-foo-worker" "dev:foo-worker"` in `scripts/indexer-dev.sh`.

7. Wire metrics config.
   : Add `metrics.ports.fooWorker` in `indexer/src/config/index.ts`.
   : Add env var parse and default port.

8. Wire observability scrape target.
   : Add a target group in `observability/prometheus/targets.json` with the matching `job` and `runtime` labels.

9. Sync docs.
   : Update runtime lists/commands in `README.md`.
   : Update topology in `docs/indexer/00-overview.md`.
   : Update metrics ports in `docs/indexer/10-observability-and-metrics.md`.

10. Verify.
    : `yarn install --immutable`
    : `yarn build:sqlite-native`
    : `yarn build:runtime` to verify the full local/deploy metrics and APM graph.
    : `yarn build:desktop-runtime`
    : `yarn build:desktop-runtime-resources`
    : `yarn build:desktop:no-bundle`
    : Start desktop app and confirm process appears in runtime state/logs.
    : Start the worker through the full local/deploy flow with observability enabled, then verify `up{job="artgod-indexer",runtime="foo-worker"}` in Prometheus/Grafana. Desktop backend/indexer observability is intentionally no-op and cannot verify this signal; the narrow trading metrics exception does not apply to indexer workers.

When adding a new trading bot runtime (example `foo-bot`):

1. Add runtime entrypoint.
   : Create `trading/src/runtime/foo-bot-runtime.ts`.

2. Add artifact build entrypoint.
   : Add `foo-bot-runtime` in `scripts/build/build-runtime-artifacts.mjs`.

3. Ensure runtime resource staging includes the new artifact.
   : Validate `scripts/build/prepare-desktop-runtime-resources.mjs` copies `trading/dist-desktop/*`.

4. Add supervisor bot spec.
   Add the generated process role, artifact path and critical dependencies in
   `src-tauri/src/runtime/bot_runtime.rs`. Bind the same role to the recipient
   of the native secret envelope. `BOT_RUNTIME_SPECS` provisions the app-data log.

5. Sync admin/UI contracts if needed.
   : Update `src-tauri/src/wallet/tauri/bot_commands.rs` and `frontend/src/lib/admin/bots/**` if the new bot kind must be operator-visible.

6. Sync docs.
   : Update `README.md` and desktop wallet/bot docs if the operator model changes.

7. Extend trading observability only when the new bot has a real operator need.
   : Reuse the narrow trading metrics facade and add a bounded worker identity,
   typed port setting, Prometheus scrape target, and generated dashboard
   coverage. Do not widen the exception to APM, profiling, or the full shared
   metrics barrel.

8. Verify.
   : `yarn install --immutable`
   : `yarn build:sqlite-native`
   : `yarn build:desktop-runtime`
   : `yarn build:desktop-runtime-resources`
   : `yarn build:desktop:no-bundle`
   : Start desktop app and confirm the bot can be assigned, unlocked, started, and stopped without secrets leaking to env or CLI.

## Remove Runtime Checklist

When removing a runtime:

1. Remove runtime entrypoint and references in runtime code.
2. Remove `dev:*` script (`indexer/package.json`).
3. Remove dev launcher entry (`scripts/indexer-dev.sh`).
4. Remove artifact entrypoint (`scripts/build/build-runtime-artifacts.mjs`).
5. Keep runtime resource staging aligned (`scripts/build/prepare-desktop-runtime-resources.mjs` copies `indexer/dist-desktop/*`).
6. Remove supervisor mapping (`INDEXER_WORKERS`).
7. Remove metrics port mapping and env var references.
8. Remove Prometheus scrape target.
9. Update README and indexer docs runtime lists.
10. Verify no stale references via grep.

## Quick Drift Audit Commands

Use these checks before merging runtime topology changes:

```sh
yarn config:check
yarn check:runtime-registry
rg -n "dev:.*worker" indexer/package.json
rg -n "start_worker" scripts/indexer-dev.sh
rg -n "entryPoints|worker" scripts/build/build-runtime-artifacts.mjs
rg -n "INDEXER_WORKERS|BACKEND_ARTIFACT" src-tauri/src/runtime/process_registry.rs
rg -n "INDEXER_METRICS_PORT_|metrics\\.ports" indexer/src/config/observability-env.ts config/settings.manifest.toml .env.example
rg -n '"runtime"|427' observability/prometheus/targets.json
```

`yarn config:check` guards generated settings artifacts. The desktop CI lanes
run `yarn check:runtime-registry` to check runtime topology. That command also
runs `yarn check:runtime-security` to catch stale generated contracts and
broker permissions.

## Current Limitation

Runtime registry is duplicated by design across:

- build map
- supervisor map
- dev launcher map
- metrics/observability maps

This keeps each layer explicit, but requires disciplined updates. If runtime churn grows, consider introducing one canonical runtime manifest and generating these lists from it.
