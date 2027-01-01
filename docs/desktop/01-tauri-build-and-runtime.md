# Tauri Build and Runtime Pipeline

This document describes the current desktop pipeline end-to-end:

1. how artifacts are built
2. how Tauri assembles the app
3. how the desktop runtime supervisor launches backend/indexer/NATS
4. how shutdown, restart, and cleanup behave
5. how release bundles are produced in CI

It is the canonical technical reference for desktop composition in this repository.

The production pipeline described here keeps its release dependency policy.
The opt-in [local desktop build](#local-desktop-build-contract) has separate
artifacts and resources for testing the existing observability integrations.

Project versioning is documented in `docs/development/01-local-development.md`.
For desktop releases, keep the shipped tag aligned with the root `package.json`
version (`v<root-version>`) and run `yarn sync:version` plus
`yarn check:version` before publishing release artifacts. Dry-run tags append
`-test.N`, where `N` is a positive integer, to the exact shipped tag.

For add/remove runtime registry maintenance, see:

- `docs/desktop/02-runtime-registry-maintenance.md`

For desktop wallet custody, native secret prompts, and bot unlock policy, see:

- `docs/desktop/03-wallet-keystore-and-bot-unlock.md`

For the opt-in desktop bidding metrics endpoint and Grafana workflow, see:

- `docs/trading/03-bidding-runtime-observability.md`

For the current local runtime trust boundary and retained identity direction, see:

- `docs/desktop/07-local-runtime-trust.md`

For release signing procurement and CI secret setup, see:

- `docs/desktop/06-release-signing-runbook.md`

For detailed Linux GPG release-key setup, rotation, and GitHub Actions secret
handling, see:

- `docs/desktop/05-linux-gpg-release-signing.md`

## Native HTTP Certificate Trust

Public native HTTP consumers share `runtime/http_client.rs` for TLS. RPC probes,
Chainlist downloads and development catalog requests use the same explicit Rustls
provider and reviewed Mozilla roots. Their existing timeout, retry, proxy and
redirect policies remain at each consumer. Installed backend clients and native
readiness instead authenticate the private runtime epoch with its dedicated CA,
service identity and readiness nonce.

The locked `rustls-webpki` 0.103.16 verifier blocks compromised eMudhra
intermediate public keys, including cross-signs. `webpki-roots` 1.0.11 removes
retired roots independently of the host CA store. Tests verify retired roots
are absent and that the public certificate from Mozilla incident 2083449 is
rejected specifically for key distrust. Rustls 0.23.46 includes the October
session-secret, certificate-decompression and handshake security fixes.

The Linux WebView still uses system WebKitGTK and its TLS stack. Users must
update the operating system's WebView, NSS/CA certificates and Brotli packages;
updating the bundled Node or native HTTP verifier does not update those system
components. On Qubes, provision these updates through the TemplateVM.

## WebView IPC Isolation

The Rust desktop shell requires Tauri 2.11.6 or newer for
[GHSA-w28w-mhc8-qvjv](https://github.com/tauri-apps/tauri/security/advisories/GHSA-w28w-mhc8-qvjv).
Earlier versions let another WebView retrieve or drain pending large channel
responses. The maintained `webview_capability_security` integration test sends
a real large channel payload, rejects a foreign WebView's fetch, and verifies
the owning WebView can still retrieve it exactly once. Keep vendor-advisory
review alongside registry audits: OSV did not report this advisory during the
October 29 audit.

## Scope and Goals

The desktop build/runtime pipeline is designed to:

- keep frontend/backend/indexer/trading in one local executable wrapper
- keep core-composition runtime behavior explicit and fail-fast
- avoid relying on development launch commands in production desktop mode
- build and verify release artifacts in public CI

The desktop shell does not replace backend/indexer/trading logic. It orchestrates existing runtimes.

## Local Desktop Build Contract

`yarn dev:composition:observability` selects the local capability for a real
Tauri debug composition. It prepares the userland frontend, full runtime
closure and debug prompt, then uses the managed Admin dev server and locked
Cargo launcher. Output is under `src-tauri/target-local/debug`. It uses the same
app-data as the production desktop. The existing enable flags are configured
through native Admin.

`yarn dev:composition:pruned` and `yarn dev:desktop:pruned` explicitly select
the production runtime policy for debug testing. The older unqualified names
delegate to those commands. Production build, bundle and release commands keep
their existing behavior.

`yarn build:desktop:local` selects the non-default Cargo feature
`desktop-local-observability` and a local Tauri configuration overlay together.
It replaces the before-build hook with `prepare-local-desktop.mjs`, builds the
normal Admin/Userland frontends, and uses dedicated local runtime, dependency,
resource, and sidecar scripts. The application identifier stays
`network.artgod.desktop`.

| Output                  | Local location                                  |
| ----------------------- | ----------------------------------------------- |
| Full runtime JavaScript | `dist-desktop-local/{backend,indexer,trading}`  |
| Staged runtime          | `src-tauri/resources/runtime-local`             |
| Native prompt staging   | `src-tauri/binaries-local`                      |
| Cargo output            | `src-tauri/target-local`                        |
| Default executable      | `src-tauri/target-local/release/artgod-desktop` |

The native resource contract owns the local profile identity and resource path;
the local JavaScript tools read it. Native build and startup reject missing or
production profile markers. Entrypoint names and the supervisor stay the same.
Release-mode wallet-recipient integrity hashes cover the selected local
Node/trading closure.

Debug compilation validates the same resource selection and profile markers as
release compilation. Native tests of the local feature also require the paired
local overlay and staged profiles; an empty resource list alone is insufficient.

OpenTelemetry and Prometheus code are bundled by esbuild. Dynamically loaded
Pyroscope and its locked dependencies are staged beside backend and indexer,
with pprof prebuilds for the target and bundled Node ABI. SQLite/Sharp retain
their reviewed file selections. Packaged runtimes use ordinary Node package
resolution without workspace PnP hooks. The production stager still rejects
local profile markers.

The local entry point uses the shared locked Tauri launcher, and its prompt
build consumes the tracked Cargo lockfile with `--locked`. Runtime acquisition
uses `desktop-runtime-inputs.mjs` to verify the pinned Node/NATS archives and
extract fresh executables. Package sources use the same validated locked PnP
resolver as native compilation. Local artifact selection and dependency staging
remain separate from the production profile.

On Linux, the local overlay replaces inherited production resource mappings:
AppImage resources go under `/usr/share/ArtGod/resources/runtime-local`, and
`.deb` resources under `/usr/lib/ArtGod/resources/runtime-local`. Rust also
copies the selected tree beside the non-bundled executable. Local AppImage
selection prepares the reviewed packaging tools in the local Cargo output and
supplies the pinned AppImage runtime through the existing tool owner.

`yarn check:desktop:local` compares staged and adjacent runtime bytes and modes,
checks the release integrity snapshot, and executes native imports with the
packaged Node. Its optional arguments are a release output directory followed
by an extracted bundle runtime directory. `--debug` selects the debug output
and omits release-only integrity hashes; file bytes, modes and native imports
are still checked. `yarn check:desktop:local:dev-build` compiles the real Tauri
development composition through a build-only Cargo runner without launching
the native app. The exporter smoke additionally
checks the existing adapters against temporary loopback receivers. With
`--compose`, it forwards that probe traffic to the repository's collectors and
queries Prometheus, Tempo and Pyroscope for stored signals from each enabled
process. It reserves the manifest's backend metrics port before use and fails
if another process owns it.

`yarn build:desktop:local:bundle --bundles <formats>` uses the same local path
for host-supported bundles. These commands do not invoke the production signing
scripts or GitHub release flow. Normal desktop commands and
`src-tauri/tauri.conf.json` remain unchanged. For settings and collector setup,
see [local development](../development/01-local-development.md#local-desktop-with-observability).

## macOS Universal 2 Contract

Universal 2 has the normal macOS meaning: the shipped application supports
Intel `x86_64` and Apple silicon `arm64` natively. A fat Mach-O contains both
architecture slices. The `.dmg` is only a distribution container around the
`.app`; it is not itself a universal binary. Apple documents this model in
[Building a universal macOS
binary](https://developer.apple.com/documentation/apple-silicon/building-a-universal-macos-binary).

ArtGod applies that contract to its complete executable runtime:

- the Tauri executable, bundled Node, bundled NATS, native secret prompt, and
  every staged `better-sqlite3` add-on are fat `x86_64` + `arm64` Mach-O files
- backend and indexer each carry the official Sharp and libvips packages for
  both macOS architectures; Sharp selects the pair matching `process.arch`
- the indexer carries Playwright’s pinned Chromium headless shell for each CPU.
  The DMG verifier checks both shell executables and the architecture of each
  paired Mach-O companion, then starts the host’s packaged browser and runs
  JavaScript in a local page
- the same DMG is mounted and exercised by required `macos-15` arm64 and
  `macos-15-intel` x64 release gates

The paired Sharp packages follow Sharp's documented
[cross-platform installation](https://sharp.pixelplumbing.com/install/)
contract rather than combining independently distributed package trees with
`lipo`. Tauri's target-aware packaging and sidecar naming are documented in its
[macOS build guidance](https://v2.tauri.app/distribute/app-store/) and
[external-binary guide](https://v2.tauri.app/develop/sidecar/).

## Executable Lifecycle Summary

1. Rust app process initializes and exposes runtime commands. Startup is
   deferred; there is no immediate supervisor auto-start in `setup`.
2. System tray is initialized with native actions: `open ArtGod in browser`,
   `open admin UI`, and `shutdown`.
3. Admin runs in the native Tauri window. Its header offers browser setup,
   startup, Userland entry, configuration, stop and shutdown. The Runtime,
   Wallets and Bots tabs expose the other desktop controls.
4. Userland runs in a regular browser tab. Native serves the installation’s
   HTTPS origin and proxies requests to the private backend.
5. Frontend boot lifecycle orchestrator initializes, waits for Tauri bridge
   readiness, then invokes `runtime_auto_start`; unconfigured installs and
   installs with `autostart infra` disabled stay stopped behind the Admin header
   action sequence.
6. The supervisor starts a fresh runtime epoch with a native gateway and
   private service identities. It runs a native store-preservation child,
   starts bundled NATS, then runs the jobs-stream maintenance artifact.
   Preparation disables a saved age limit before NATS can expire valid jobs
   during restore. Maintenance removes only retained records below a fully
   acknowledged consumer position and verifies a publish/delete before normal
   producers start. Healthy pending work is preserved regardless of age; an
   unrecoverable full store fails startup instead of dropping jobs. SQLite recovery
   runs next. The supervisor authenticates backend health before starting
   workers. Stream and bootstrap workers for OpenSea require a key. Shared
   orderbook reconciliation remains available for VVV. Wallet-bound bots
   start only on explicit operator action after unlock.
7. Boot lifecycle console stays visible until lifecycle backend readiness probe
   succeeds, not merely until process state is `running`.
8. Any core composition process exit triggers fail-fast full stack restart.
   A core restart stops wallet-bound trading bots and waits for their
   controllers before starting the next epoch. Starting a bot again requires
   a fresh unlock.
9. Bot starts are generation-fenced from before unlock through controller
   publication. Stop remains available during wallet review and startup,
   cancels pending work, and waits for that generation to unwind.
10. Trading bots are parent-contained: stdin remains open after one exact
    secret frame as a portable liveness lease, with Linux and Windows native
    containment reinforcing parent death.
11. Every native wallet prompt is likewise a contained sensitive child. Its
    stdin stays open after one exact request so loss of the desktop owner closes
    import, unlock, remove, export-confirm, or export-reveal immediately.
12. Closing the admin window hides it. The runtime keeps running in the tray.
    Graceful runtime shutdown is triggered explicitly via tray `shutdown` or app
    exit.

## Build Commands

Root build/helper commands:

```sh
yarn install --immutable
yarn build:sqlite-native
yarn build:web
yarn build:userland
yarn build:admin
yarn build:desktop
yarn build:desktop:no-bundle
yarn check:linux-release-build
yarn build:runtime
yarn build:desktop-runtime
yarn build:desktop-runtime-resources
yarn build:desktop-sidecars --profile release
yarn test:desktop:listener-boundaries
yarn check:desktop-runtime-resources
yarn check:desktop-no-bundle-runtime
yarn check:linux-bundled-runtime <bundle-directory>
yarn prepare:tauri-linux-tools
yarn check:runtime-registry
yarn clean:build
yarn build:desktop:no-bundle --debug
```

`yarn tauri ...` resolves the project-pinned `@tauri-apps/cli` binary. The
desktop workflows do not require the separate Cargo `tauri` subcommand.

What each command does:

- `yarn build:sqlite-native [--if-needed]`
  : Runs `scripts/build/build-sqlite-native-binding.mjs`.
  : Uses the Tauri/Cargo target context when present and otherwise targets the build host.
  : Invokes only the trusted `better-sqlite3` package-local build path, produces a fat `x86_64` + `arm64` binding for the macOS universal target, and fails if the required output is missing or has the wrong architecture.
  : `--if-needed` reuses only an existing binding whose architecture, exact
  `better-sqlite3` version, Node version, and Node module ABI satisfy the
  active target.

- `yarn build:web`
  : Runs `scripts/build/build-frontend-target.mjs web`.
  : Uses `@sveltejs/adapter-node` and produces web/server artifacts under `frontend/build-web`.

- `yarn build:userland`
  : Runs `scripts/build/build-frontend-target.mjs userland`.
  : Uses `@sveltejs/adapter-static` and writes browser userland static output to `frontend/dist-userland`.

- `yarn build:admin`
  : Runs `scripts/build/build-frontend-target.mjs admin`.
  : Uses `@sveltejs/adapter-static` and writes native admin static output to `frontend/dist`.

- `yarn build:desktop`
  : Alias for `yarn build:admin`.

- `yarn build:desktop:no-bundle`
  : Runs the project-pinned Tauri CLI with `build --no-bundle --ci`.
  : Produces a release-mode executable and adjacent resources by default; optional Tauri arguments such as `--debug` and `--target` are forwarded by Yarn.
  : The Rust build reconciles only Tauri's copied runtime destination before the fresh staged resources are installed, so repeated builds do not require the broad `clean:build` command.

- `yarn build:desktop:linux-bundle`
  : Prepares the manifest-pinned Linux x64 packaging inputs, enforces their 30-day age gate, and builds the AppImage and `.deb` with Cargo's `--locked` flag.
  : Supplies the verified runtime through `LDAI_RUNTIME_FILE`, so the plugin's embedded `appimagetool` cannot use its default live runtime download. Local builds, CI, and the Docker reproduction helper use this command.

- `yarn build:runtime`
  : Runs `scripts/build/build-runtime-artifacts.mjs`.
  : Produces the full local/deploy backend, indexer, and trading runtime artifacts, including optional observability exporters, under workspace-local `dist-desktop` folders.

- `yarn build:desktop-runtime`
  : Runs the same artifact builder with the explicit desktop profile.
  : Keeps backend/indexer metrics and every APM/profile path on no-op adapters.
  : The trading artifact may reach only the reviewed Prometheus metrics runtime
  through its narrow facade; the build rejects APM, profiling, the full metrics
  barrel, and any alternate path into that exception.

- `yarn build:desktop-runtime-resources`
  : Runs `scripts/build/prepare-desktop-runtime-resources.mjs`.
  : Copies desktop-profile runtime artifacts and materializes only their reviewed native runtime dependencies into `src-tauri/resources/runtime`:
    - `backend/dist-desktop/*`
    - `backend/node_modules/*` (`better-sqlite3`, `sharp`, and their reviewed runtime closures)
    - `indexer/dist-desktop/*`
    - `indexer/node_modules/*` (`better-sqlite3`, `sharp`, and their reviewed runtime closures)
    - `trading/dist-desktop/*`
    - `trading/node_modules/*` (`better-sqlite3` and its reviewed runtime closure only)
      : Rejects Yarn project PnP hooks/state, unexpected dependency files, symbolic links, and full-profile artifacts.

- `yarn build:desktop-sidecars --profile release`
  : Runs `scripts/build/prepare-desktop-sidecars.mjs`.
  : Builds the native secret-prompt sidecar and stages the target-specific binary under `src-tauri/binaries`.

- `yarn check:desktop-runtime-resources`
  : Starts the staged bundled Node with ambient PnP variables removed and executes SQLite/Sharp smoke operations through every package-local runtime dependency tree.
  : Starts the staged bundled NATS, requires its ports file and initial client `INFO` frame to report exactly `127.0.0.1` with the same valid port, and verifies that socket accepts a connection.

- `yarn test:desktop:runtime-environment`
  : Requires already staged runtime resources. Exercises the supervisor's environment setup with an injected build loader, then imports staged Sharp and verifies a real WebP conversion under bundled Node. The supervisor removes `NODE_OPTIONS` and `NODE_PATH` from packaged children so `yarn dev:desktop` cannot redirect their dependency resolution through the development workspace.

- `yarn test:desktop:listener-boundaries`
  : Tests the native IPv4 loopback configuration and the supervisor’s generated NATS TLS configuration. A separate Fastify smoke test verifies the configured interface on an OS-assigned port.

- `yarn check:desktop-no-bundle-runtime`
  : Compares the complete staged runtime with the adjacent runtime produced by the preceding debug no-bundle build, including entry types, executable modes, and SHA-256 bytes.

- `yarn check:linux-bundled-runtime <bundle-directory>`
  : Extracts exactly one AppImage and `.deb`, rejects links, executable-mode changes, or file-set drift, and compares every packaged runtime file's SHA-256 with `src-tauri/resources/runtime`.
  : Uses `unsquashfs` and `dpkg-deb` to preserve stored permissions; the AppImage runtime's own extractor rewrites directory modes.
  : Also verifies the staged and packaged wallet-recipient closures against the immutable snapshot emitted when Rust generated the embedded integrity manifest.

- `node scripts/build/macos-code-signing.mjs verify-dmg <dmg-directory> <cargo-target-root>`
  : Mounts the signed DMG before notarization, requires both concrete-architecture snapshots to declare the same protected roots/files/hashes, and requires the packaged `runtime/node` and `runtime/trading` bytes to match that contract.
  : Verifies signatures, entitlements, Mach-O architecture coverage, and deployment targets, then exercises Node, NATS, the native secret prompt, SQLite, Sharp and the packaged headless Chromium renderer.

- `yarn prepare:tauri-linux-tools`
  : Runs `scripts/build/prepare-tauri-linux-bundler-tools.mjs`.
  : Materializes the six AppImage packaging inputs declared by `config/tauri-linux-bundler-tools.json` only after publication-age, size, and SHA-256 verification. New downloads also require matching GitHub metadata.

- `yarn check:runtime-registry`
  : Runs `scripts/build/check-runtime-registry.mjs`.
  : Verifies runtime registry consistency across desktop build maps, supervisor mappings, dev launchers, and observability/metrics mappings.

- `yarn clean:build`
  : Runs `scripts/build/clean-build-artifacts.mjs`.
  : Removes dist and cache outputs across workspaces (`dist*`, `.vite`, `.vitest`, `.svelte-kit`, generated package-local runtime `node_modules`, `src-tauri/target`, `src-tauri/resources/runtime`, `src-tauri/binaries`, sidecar crate `target/*`).
  : Use this broad cleanup for recovery or deliberately cold builds, not as a prerequisite for repeated no-bundle QA.

GitHub build-input requests use `scripts/build/github-api.mjs`. CI supplies its
read-only `GITHUB_TOKEN` to the build steps; local builds can omit it. Credentials
are sent only to the GitHub API and removed before following asset redirects.
GET/HEAD requests allow at most three attempts and 60 seconds of total retry
waiting for network/transient failures or identified rate limits. Provider
`Retry-After` and reset hints are respected in full; waits beyond that budget
fail with numeric rate-limit diagnostics. Response bodies and tokens are never
included in those errors. Release mutations are never automatically retried.
Publication-age, provenance, size, SHA-256 and offline cache checks still apply.
See [GitHub's rate-limit guidance](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).

## Tauri Build Hooking

`src-tauri/tauri.conf.json` contains:

- `beforeDevCommand = "node ./scripts/build/dev-frontend-target.mjs admin --prepare-desktop-sidecars=debug"`
- `beforeBuildCommand = "yarn build:sqlite-native --if-needed && yarn build:admin && yarn build:userland && yarn build:desktop-runtime && yarn build:desktop-runtime-resources && yarn build:desktop-sidecars --profile release && node ./scripts/build/macos-code-signing.mjs sign-staged"`
- `frontendDist = "../frontend/dist"`

This ensures `yarn tauri build ...` always has:

1. a native SQLite binding matching the active Tauri target
2. desktop frontend static output
3. browser userland static output
4. backend/indexer runtime `.mjs` artifacts
5. staged runtime resources under `src-tauri/resources/runtime`
6. staged native sidecar binaries under `src-tauri/binaries`
7. macOS signatures on staged Mach-O runtime resources and sidecars before
   Rust embeds the wallet-recipient integrity manifest

before final Tauri bundle generation starts.

During Rust compilation, `src-tauri/build.rs` derives the active Cargo profile
output from `OUT_DIR` and removes only its prior `resources/runtime` copy. On
Linux it then copies the validated staged tree beside the executable so
`--no-bundle` keeps the normal `resources/runtime` layout even though Linux
bundles use format-specific resource destinations. This applies equally to
default or custom Cargo target directories, explicit target triples, and debug
or release profiles. It preserves compiled dependencies, incremental caches,
executables, sidecars, and unrelated bundle output.
Release compilation also writes a deterministic wallet-recipient hash snapshot
beside each concrete-architecture executable at the same moment the hashes are
embedded. The final Linux bundle verifier uses its target snapshot. A universal
macOS build produces separate `aarch64-apple-darwin` and
`x86_64-apple-darwin` snapshots before Tauri merges the executables; the
pre-notarization DMG verifier requires the two snapshot contracts to agree and
the packaged protected closure to match both. A later staging change therefore
cannot make either package gate approve bytes that the executable would reject.

## Embedded Build Inputs

Rust currently embeds the settings manifest, validation rules, NATS jobs policy,
readiness routes and default Chainlist payload through `include_str!`. The
cross-directory includes couple runtime source modules to the repository layout;
the installed application consumes compiled data and does not read these source
files from its bundle.

`BKL-068` defers consolidating input resolution and validation in the desktop
build boundary, with named compiled inputs for runtime consumers. Preserve each
contract's canonical JSON/TOML owner and reuse the existing generated-build-output
pattern. Verification must cover clean checkouts, linked worktrees and the
packaged desktop profile. Embedded input generation must not introduce mutable
runtime configuration or executable path overrides; bundled executable
resolution and wallet-recipient integrity remain separate contracts.

## Build Helper Scripts

### `scripts/build/build-frontend-target.mjs`

Responsibilities:

- receives explicit target (`web`, `userland`, or `admin`; `desktop` remains legacy alias to `admin`)
- exports target via:
    - `FRONTEND_BUILD_TARGET`
    - `VITE_FRONTEND_BUILD_TARGET`
- runs frontend workspace build
- SvelteKit adapter selection is handled in `frontend/svelte.config.js`:
    - `FRONTEND_BUILD_TARGET=admin` -> `@sveltejs/adapter-static` (`frontend/dist`)
    - `FRONTEND_BUILD_TARGET=userland` -> `@sveltejs/adapter-static` (`frontend/dist-userland`)
    - `FRONTEND_BUILD_TARGET=web` -> `@sveltejs/adapter-node` (`frontend/build-web`)

### `scripts/build/build-runtime-artifacts.mjs`

Responsibilities:

- cleans old full or desktop outputs, and requires fresh scratch for simulation
- builds backend/indexer/trading runtime entrypoints with `esbuild`
- writes a versioned `full`, `desktop` or `simulation` profile marker into every artifact directory
- validates the pruned profiles' dependency and security policies before marking artifacts
- writes:
    - `backend/dist-desktop/server.mjs`
    - `indexer/dist-desktop/*.mjs` (startup maintenance and all worker entrypoints)
    - `trading/dist-desktop/*.mjs` (wallet-bound bot runtimes)

Current build strategy details:

- `bundle: true`, `format: "esm"`, `platform: "node"`
- packages declared by `scripts/build/native-runtime-dependencies.mjs` are externalized (`better-sqlite3`, `sharp`, `playwright-core`)
- the default full profile retains optional metrics/tracing/profiling exporters for local and deploy runtimes
- the desktop profile requires native admission. The simulation guest uses
  the same exporter limits with standalone development transport and builds
  under its own scratch directory. Desktop staging rejects simulation markers
- the explicit desktop profile resolves backend/indexer metrics and all APM to
  no-op adapters. The trading artifact alone may include `prom-client` and its
  exact OpenTelemetry API dependency when they are reachable through
  `shared/observability/metrics/trading.ts`; the profile rejects APM/profiling,
  full metrics-barrel access, and facade bypasses
- Node `require` shim banner is injected for CJS dependencies bundled into ESM output
- explicit `tsconfigRaw` is provided so runtime build does not depend on frontend `.svelte-kit` TS config state

Native package note:

- `better-sqlite3` and `sharp` stay external so their package-local loaders can access the reviewed native files staged in each runtime's isolated `node_modules` tree.
- `.yarnrc.yml` keeps `enableScripts: false`; CI must not override it with `YARN_ENABLE_SCRIPTS=true`.
- `.yarnrc.yml` `supportedArchitectures` keeps the current host plus `x64` and `arm64` package variants available, so one immutable install can supply both reviewed macOS Sharp/libvips pairs.
- `better-sqlite3` is built through the explicit trusted step `yarn build:sqlite-native`, which targets the build host by default and builds then merges both macOS slices when the Tauri/Cargo target is `universal-apple-darwin`.
- the target-aware Tauri build hook uses `yarn build:sqlite-native --if-needed`
  so it reuses only a binding that satisfies the requested architecture,
  package version, Node version, and Node module ABI contract.
- `sharp` uses its optional `@img/*` prebuilt packages; universal macOS staging carries the official Darwin `x64` and `arm64` Sharp/libvips pairs and lets Sharp select by `process.arch`. It is not enabled through a broad post-install script policy.
- `scripts/build/check-native-runtime-dependencies.mjs` verifies the full PnP local/deploy build; desktop staging separately starts bundled Node and executes real SQLite and Sharp smoke operations through each isolated staged dependency tree.

### `scripts/build/prepare-desktop-runtime-resources.mjs`

Responsibilities:

- stages runtime resources for Tauri bundling under `src-tauri/resources/runtime`
- downloads/verifies the Node distribution for the target platform and stages bundled Node under `src-tauri/resources/runtime/node`
  : source of truth for Node version is `package.json` `engines.node`
  : `config/desktop-runtime-inputs.json` pins archive hashes, sizes and
  publication evidence for all six concrete targets; admission requires 30 days
  unless an exact, expiring security exception is recorded in that manifest
  : an explicit distribution target must agree with any active Tauri/Cargo
  target context; absent either, resolution uses the other and then falls back
  to the build host
  : the universal macOS target downloads and merges the Intel and Apple silicon executables
  : downloaded archives are cached in `.cache/desktop-node-runtime` and
  rehashed on every use; each build extracts a fresh declared executable
- downloads/verifies the NATS server distribution for the target platform and stages bundled NATS under `src-tauri/resources/runtime/nats`
  : source of truth for NATS version is `config/desktop-runtime-inputs.json`;
  `DESKTOP_NATS_VERSION` may only confirm that reviewed version
  : download target uses the same target resolution as Node
  : the universal macOS target downloads and merges the Intel and Apple silicon executables
  : downloaded archives are cached in `.cache/desktop-nats-runtime` and
  rehashed on every use; universal assemblies are rebuilt from fresh slices
- delegates archive admission/acquisition and executable materialization to
  `scripts/build/desktop-runtime-inputs.mjs`, which shares byte/cache and
  GitHub asset verification with the Tauri packaging input owner
- never reads the legacy extracted/assembled executable caches; staging,
  smoke checks, macOS signing and Rust integrity snapshots retain their order
- copies:
    - `backend/dist-desktop/*`
    - `backend/node_modules/*`
    - `frontend/dist-userland/*`
    - `indexer/dist-desktop/*`
    - `indexer/node_modules/*`
    - `trading/dist-desktop/*`
    - `trading/node_modules/*`
    - `node/node` or `node/node.exe`
    - `nats/nats-server` or `nats/nats-server.exe`
- resolves locked package sources through build-time PnP using the same validated
  package-resolution boundary as native SQLite compilation, then copies only
  the explicit runtime file allowlist into package-local `node_modules`
- gives backend/indexer the SQLite and Sharp closures while keeping Sharp/libvips unresolvable from the key-bearing trading runtime
- stages the fat universal SQLite binding and both official macOS Sharp/libvips package pairs when the resolved target is `universal-apple-darwin`
- rejects project `.yarn`, `.pnp.cjs`, `.pnp.loader.mjs`, symbolic links, special files, missing packages, wrong build profiles, and unexpected package files
- starts the bundled Node executable with ambient PnP variables removed, executes an in-memory SQLite query for every runtime, and performs a real one-pixel Sharp conversion for backend/indexer
- starts the staged NATS binary with explicit numeric-loopback, JetStream, and
  isolated storage arguments on an OS-assigned port, requires its ports file and
  initial client `INFO` frame to agree on the host and valid port, and proves
  that socket accepts a connection before resource staging can succeed

### `scripts/build/prepare-desktop-sidecars.mjs`

Responsibilities:

- consumes the tracked prompt lockfile with Cargo `--locked`; default age
  admission covers it and the standalone sensitive-process test lockfile
- selects the prompt manifest through the independent Cargo-root inventory in
  `scripts/build/cargo-projects.mjs`

- builds the native secret-prompt sidecar crate for the active target triple
- stages the built binary into `src-tauri/binaries/artgod-secret-prompt-<target-triple>(.exe)`
- stages a fat `artgod-secret-prompt-universal-apple-darwin` sidecar when Tauri builds the macOS universal target
- keeps sidecar build output separate from the main `src-tauri/target` tree by using `src-tauri/target/sidecars`

### `src-tauri/build/tauri_runtime_output.rs`

Responsibilities:

- derives the exact Tauri profile output directory from Cargo's `OUT_DIR`
- removes only the previously copied `resources/runtime` destination before
  `tauri-build` copies current resources
- treats missing output as already reconciled and fails the build on any real
  inspection or removal error
- removes a file or symbolic-link leaf without following it
- validates and copies the staged runtime into Linux no-bundle profile output without following symbolic links

### `src-tauri/tauri.linux.conf.json`

Responsibilities:

- removes the base Tauri resource copy for Linux bundles so the runtime is not duplicated
- places AppImage runtime resources under `/usr/share/ArtGod/resources/runtime`, outside linuxdeploy's `/usr/lib` ELF rewrite area
- keeps `.deb` runtime resources under `/usr/lib/ArtGod/resources/runtime`
- leaves the local no-bundle layout to the Rust build copy described above

### `scripts/build/macos-code-signing.mjs`

Responsibilities:

- signs staged macOS executable/loadable Mach-O files under `src-tauri/resources/runtime` and `src-tauri/binaries` before Rust embeds release integrity hashes and Tauri generates the final bundle artifacts
- covers the bundled Node and NATS runtimes, the Chromium shells and their native libraries, staged native `.node` add-ons, and the native secret-prompt sidecar
- grants `com.apple.security.cs.allow-jit` to bundled Node and the exact arm64 and x64 Chromium headless shell executables selected by the packaged Playwright manifest
- skips non-macOS targets and local macOS builds without `APPLE_SIGNING_IDENTITY`
- mounts the produced DMG, verifies the contained `.app` signatures, and checks all three V8 executables against `src-tauri/entitlements/v8-jit.plist`
- exposes `verify-unsigned-dmg` for the secret-free PR build; the same mounted-app
  owner verifies required process entry points, universal/native-package
  architecture coverage, deployment targets and runtime operations, while
  requiring both concrete Rust integrity snapshots; signature verification
  remains the default for `verify-app` and `verify-dmg`
- before notarization, requires the mounted `runtime/node` and `runtime/trading` closure to match the build-time snapshots beside both concrete Rust executables that Tauri merged into the universal app
- starts Node far enough to initialize V8, reuses the numeric-IPv4-loopback NATS readiness probe against the mounted binary, and starts the native prompt through its silent stdin-owner-loss path before any prompt UI can open
- executes the mounted SQLite and Sharp smoke operations; finalized-DMG jobs repeat every startup/operation proof on arm64 and x64 runners

### `scripts/build/prepare-tauri-linux-bundler-tools.mjs`

Responsibilities:

- owns the complete Tauri Linux x64 AppImage tool cache contract
- without `--build`, only verifies/prefetches inputs and directs developers to
  `yarn build:desktop:linux-bundle` for the complete packaging contract
- requires the manifest CLI version to match the project-pinned Tauri CLI
- downloads binary uploads by their fixed GitHub release asset IDs rather than
  resolving moving release tags; script URLs select their declared source commits
- requires retained release provenance and publication timestamps; rejects
  `continuous` and other moving aliases even when the URL uses an asset ID
- shares Cargo's age-cutoff implementation and enforces a minimum of 30 days;
  for binary downloads, checks the latest release-publication or asset-upload
  timestamp rather than assuming an old release means an old upload
- selects the plugin release `1-alpha-20250213-1` and runtime release `20251108`;
  the plugin's bundled `appimagetool` is covered by the plugin artifact's hash
- provides the verified runtime through `LDAI_RUNTIME_FILE` when invoked with
  `--build`, and launches Tauri's locked Cargo build with
  `bundle.useLocalToolsDir=true`
- resolves `target/.tauri` from locked Cargo metadata, matching the pinned Tauri
  CLI and respecting `CARGO_TARGET_DIR` and Cargo configuration
- refreshes the six execution tools and output adapter before each sequential
  build, preserving the verified source cache when Tauri changes linuxdeploy's
  ELF header and leaving other tools in `.tauri` intact
- leaves `XDG_CACHE_HOME` and Corepack's cache unchanged; packaging tools do not
  need a generated Node package scope
- wraps the pinned AppImage output plugin with the repository-owned host-library
  policy. The adapter stages the browser trust helper after all GTK/media input plugins and then forwards
  the original arguments and verified runtime to the unchanged pinned plugin
- verifies every downloaded tool's exact size and repository-owned SHA-256 before making it executable
- atomically replaces stale or Tauri-mutated cache entries before each release bundle
- prevents missing manifest entries from falling through to Tauri's moving upstream downloads

These controls cover the maintained Linux bundle command. Other build,
development, and CI inputs still have
[documented pinning gaps](../development/01-local-development.md#build-input-controls-and-remaining-gaps).

### Linux browser trust packaging

The Debian control file must require `libnss3-tools`. The AppImage output
adapter adds a private `usr/libexec/artgod-browser-trust` directory after
linuxdeploy finishes collecting WebView libraries. Only the helper process
gets that library path. Both regular and local AppImages use the same adapter.
Development and system installs use the system utility.

Admin and tray openers launch the host `xdg-open` without loader overrides.
For AppImages, they also clear the GTK, GIO and Qt overrides and filter
bundle entries from executable, desktop registration and plugin search paths.
Host desktop session variables and host application registrations remain available.

`config/linux-browser-trust.json` pins the Ubuntu 22.04 amd64 security
snapshot, InRelease digest, main and universe indexes, and the matching
`libnss3-tools`, `libnss3` and `libnspr4` package bytes. The shared build
input owner rechecks size, SHA-256 and the minimum age before use, including
offline builds. The snapshot time is an upper bound on publication.
The package list and release metadata must agree with the pins. The build
extracts only the selected files and notices. It compiles the SQLite library
for the NSS software token from the same locked SQLite source and version
floor as the application. No package installation scripts run.

When updating, verify the Ubuntu InRelease signature against the Ubuntu archive
keyring, check its SHA-256 entries for both compressed indexes, and use the
exact amd64 filenames, versions, digests and sizes from those indexes. The
current snapshot was checked with the Ubuntu Archive Automatic Signing Key
(2018), fingerprint `F6ECB3762474EDA9D21B7022871920D1991BC93C`. Refresh the
pins and run `yarn prepare:tauri-linux-tools` and `yarn check:linux-release-build`.
The final verifier compares the extracted private files, confirms which
libraries load, exercises the native trust lifecycle in isolated stores and
checks Debian dependency metadata. Automated update monitoring is tracked as
`BKL-085`. See the [Ubuntu snapshot service](https://snapshot.ubuntu.com/).

### `scripts/build/linux-appimage-host-libraries.mjs`

Responsibilities:

- omits Wayland client, server, cursor, and EGL runtime libraries from the final
  AppDir, including versioned files and symbolic links
- leaves WebKitGTK and the application runtime bundled; the target system
  supplies the Wayland libraries used by its Mesa/EGL graphics stack
- runs immediately before AppImage creation so dependencies added by nested
  linuxdeploy calls cannot reintroduce an older Wayland library
- supplies the same policy to `check:linux-bundled-runtime`, which rejects
  prohibited libraries in the extracted final AppImage
- scans actual directories without following symbolic links outside the AppDir

The Ubuntu 22 release runner's Wayland libraries can be older than the target
system's Mesa requirements. AppRun prepends bundled library directories to
`LD_LIBRARY_PATH`, so bundling an older client can make Mesa fail with
`EGL_BAD_PARAMETER`, leaving the Admin window blank even in an X11 session.
Keeping the target system's graphics libraries together avoids this mismatch.
Verify the Ubuntu-built artifact on representative target systems during release
QA; the packaging policy alone does not prove that a native WebView renders.

### `scripts/build/macos-notarization.mjs`

Responsibilities:

- verifies and hashes the signed DMG before submission
- submits once without coupling upload to Apple's processing wait
- persists the submission ID and retries transient status-query failures
- redacts credentials from live child-process output, errors, and saved diagnostics before emission
- verifies Apple's accepted log against the preserved DMG SHA-256
- staples immediately or resumes the same submission and DMG from a later
  manual workflow run

### `scripts/build/secret-output-redaction.mjs`

Responsibilities:

- keeps raw signing-tool output internal while streaming only credential-redacted text
- decodes UTF-8 across pipe chunks before matching secret values
- redacts exact, serialized, multiline payload, plain/JSON authorization-header,
  JWT-shaped, URL user-information, and signed-URL query credential forms
- sanitizes child-process failures and diagnostic files through the same boundary

### `scripts/build/linux-gpg-signing.mjs`

Responsibilities:

- signs and verifies Linux bundles and the release checksum manifest through one implementation
- imports only the configured release key into an isolated temporary GPG home
- validates the exact primary fingerprint and available signing key/subkey before signing
- supplies the passphrase over a file descriptor rather than process arguments
- verifies GPG's `VALIDSIG` signer provenance and always removes the temporary keyring

### `scripts/build/clean-build-artifacts.mjs`

Responsibilities:

- clears stale build/caches from root and all workspaces
- keeps cleanup centralized, deterministic, and cross-platform

## Frontend TS Config Sync

`frontend/package.json` build script is:

```sh
svelte-kit sync && vite build
```

Reason:

- frontend `tsconfig.json` extends `.svelte-kit/tsconfig.json`
- `yarn clean:build` removes `.svelte-kit`
- running `svelte-kit sync` before `vite build` prevents transient missing-base-tsconfig warnings on clean builds

## Runtime Artifact Layout

Produced runtime artifacts:

- `backend/dist-desktop/server.mjs`
- `indexer/dist-desktop/nats-job-stream-maintenance.mjs`
- `indexer/dist-desktop/scheduler-worker.mjs`
- `indexer/dist-desktop/sync-worker.mjs`
- `indexer/dist-desktop/reorg-worker.mjs`
- `indexer/dist-desktop/domain-worker.mjs`
- `indexer/dist-desktop/bootstrap-worker.mjs`
- `indexer/dist-desktop/collection-extension-worker.mjs`
- `indexer/dist-desktop/offchain-ingest-worker.mjs`
- `indexer/dist-desktop/opensea-stream-worker.mjs`
- `indexer/dist-desktop/opensea-bootstrap-worker.mjs`
- `indexer/dist-desktop/opensea-reconcile-worker.mjs`
- `indexer/dist-desktop/opensea-reconcile-scheduler-worker.mjs`
- `indexer/dist-desktop/dead-letter-worker.mjs`
- `trading/dist-desktop/bidding-bot-runtime.mjs`
- `trading/dist-desktop/sniping-bot-runtime.mjs`

During Tauri build these artifacts are copied to `src-tauri/resources/runtime/...` and that staged tree is bundled into the desktop app resources.

Produced sidecar artifacts:

- `src-tauri/binaries/artgod-secret-prompt-<target-triple>(.exe)`
- `src-tauri/binaries/artgod-secret-prompt-universal-apple-darwin` for macOS universal release builds

During Tauri build the sidecar is bundled through `bundle.externalBin` and invoked only from Rust through Tauri's `ShellExt` sidecar mechanism. The shell plugin remains initialized for that native adapter, while WebView capabilities grant no `shell:*` process permission.

### Wallet Recipient Integrity

Release builds embed SHA-256 hashes for the exact code and dependency file set
that can execute inside a key-bearing bot process:

- bundled Node under `runtime/node`
- wallet-bound artifacts, chunks, and the isolated SQLite dependency tree under `runtime/trading`

`src-tauri/build/runtime_integrity.rs` generates the Rust manifest after the
resources are staged and, on macOS, after nested Mach-O signing. The manifest
is compiled into the desktop executable rather than trusted from a mutable
sidecar file. A build-time snapshot of the same protected paths and hashes is
written beside the release executable only for package verification; runtime
authorization continues to trust the compiled manifest.

For a universal macOS build, the authoritative snapshots are:

- `src-tauri/target/aarch64-apple-darwin/release/.artgod-wallet-recipient-integrity.json`
- `src-tauri/target/x86_64-apple-darwin/release/.artgod-wallet-recipient-integrity.json`

Tauri builds the two Rust executables independently and then merges them into
the universal executable, so no synthetic universal-target snapshot replaces
those two authorities. The pre-notarization gate verifies the mounted DMG
against both.

Before an unlock prompt opens, release runtime validation rejects missing,
modified, added, unpinned, or symbolic-link entries anywhere in that protected
closure. The exact Node executable, both loaders, and selected bot artifact
must also appear in the embedded manifest. Debug builds keep the same fixed
bundled paths but skip release hashing so staged resources can be rebuilt during
development.

File-set failures keep the Admin message generic while desktop-app logs report
deterministic missing and unexpected counts plus a bounded list of escaped
relative paths. Absolute install paths, hashes, environment values, and file
contents are not included in that diagnostic.

## Desktop Runtime Config Store

Desktop configuration is Admin-managed in app-data. The Rust app creates config/log directories during setup, but it does not create a runnable `.env` or start the supervisor until the operator chooses a launch path in Admin UI.

Versioned Admin settings file:

- Linux: `~/.local/share/network.artgod.desktop/config/settings.json`
- macOS: `~/Library/Application Support/network.artgod.desktop/config/settings.json`
- Windows: `%APPDATA%\network.artgod.desktop\config\settings.json`

Rendered runtime env file:

- Linux: `~/.local/share/network.artgod.desktop/config/.env`
- macOS: `~/Library/Application Support/network.artgod.desktop/config/.env`
- Windows: `%APPDATA%\network.artgod.desktop\config\.env`

The settings manifest at `config/settings.manifest.toml` is the embedded Admin schema/default source. The settings file stores only operator overrides plus desktop metadata; it is not a full default snapshot. Rust builds the launch environment directly from recognized settings and manifest defaults. It renders a private `.env` copy when defaults are applied, configuration is saved or saved configuration is launched. The copy can contain secrets. Editing it cannot change the launch environment. A stale `.env` without `settings.json` is not treated as configured and cannot drive supervisor auto-start. See `docs/desktop/04-settings-manifest-process.md` for the manifest generation and drift-control process.

Desktop-specific required keys:

- `DESKTOP_AUTO_START` (rendered from the Admin `autostart infra` checkbox)
- `DESKTOP_RESTART_BACKOFF_MS`
- `DESKTOP_RUNTIME_IDENTITY_LIFETIME_DAYS` sets the lifetime of the private
  runtime CA and its service certificates. The default is 365 days.
- `DESKTOP_BROWSER_SESSION_LIFETIME_DAYS` sets the absolute lifetime of a
  connected browser. The default is 365 days. Both day settings accept whole
  numbers from 1 through 3650.
- `DESKTOP_BROWSER_SESSION_IDLE_TIMEOUT_MINUTES` defaults to 0, disabling
  idle expiry. It accepts whole minutes up to 5,256,000. A positive timeout
  is capped at the absolute session lifetime.

Set these lifetimes in Admin under **Advanced → Desktop Runtime** before
starting infrastructure. Rust reads them at startup and keeps them out of
child environments. Changes take effect on the next explicit infrastructure
start. Stopping infrastructure ends browser sessions and stops running bots.

Desktop executable resources are not operator configuration:

- Node, NATS, runtime artifacts, and their package-local dependencies resolve
  only from the canonical `runtime` directory bundled by Tauri.
- Admin settings and the rendered `.env` cannot override executable or
  runtime-resource paths.
- Installed desktop listener ownership is Rust-side and fail-closed. Both
  `BACKEND_HOST` and the host in `NATS_URL` must be the numeric IPv4 loopback
  address `127.0.0.1`; hostnames, IPv6, wildcard, LAN, and public addresses are
  rejected before child-process startup. The configured backend port belongs
  to the native HTTPS gateway. The backend and authority receive separate
  private HTTPS ports for each runtime epoch.
- The optional bidding metrics listener is also Rust-owned at the network
  boundary. Admin exposes its enable toggle and TCP port, while Rust always
  rewrites `TRADING_METRICS_HOST` to `127.0.0.1` before a bot launch.
- The native guard starts NATS with an epoch-specific configuration that binds
  numeric loopback, requires mutual TLS and maps client identities to broker
  permissions. The supervisor removes the new credential directory on failed
  setup or after it reaps the NATS guard. After a crash, the next startup
  holds the exclusive runtime store lock and verifies that the broker is
  offline before removing stale credentials. Only directories named
  `security/runtime-` followed by 32 lowercase hexadecimal digits qualify.
  The sweep excludes the new epoch, links and browser trust directories.
  JetStream files live separately under `<app-data>/nats/jetstream`.

Userland link settings:

- `BLOCK_EXPLORER_BASE_URL` controls the explorer origin used by lookup links.
- `BLOCK_EXPLORER_TX_PATH_TEMPLATE`, `BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE`, and `BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE` control transaction, address, and block lookup paths.

Desktop-specific wallet/bot keys:

- `DESKTOP_WALLET_STORE_DIR` (defaults to `wallets`, resolved relative to app-data dir unless absolute)
- `DESKTOP_BOT_UNLOCK_STABILIZATION_DELAY_MS` (required; core runtime must remain healthy for this long before a bot unlock prompt is shown)

Trading bot runtime keys:

- `TRADING_METRICS_ENABLED` and `TRADING_METRICS_PORT_BIDDING_BOT` (opt-in
  loopback Prometheus endpoint; changes apply to the next bidding bot process)
- `OPENSEA_STREAM_SECRET_KEY` (bot stream lane; separate from indexer `OPENSEA_API_KEY`)
- `OPENSEA_BIDDING_SECRET_KEY` (bot order placement/cancellation lane)
- `OPENSEA_SNAPSHOT_SECRET_KEY` (bot collection-offer snapshot polling lane)
- `BIDDING_WETH_ALLOWANCE_ETH` (exact startup WETH approval target for the OpenSea conduit, in Ether units; `0` forces no allowance and revokes any existing approval). Rust freezes it into the reviewed wallet limits.
- `BIDDING_WETH_APPROVAL_MAX_GAS_FEE_ETH`, `BIDDING_TX_MIN_PRIORITY_FEE_GWEI`, `BIDDING_TX_MAX_FEE_GWEI`, and `BIDDING_TX_PENDING_NONCE_POLICY` are likewise frozen at start for WETH approval transactions.
- `BIDDING_TX_FEE_HISTORY_BLOCKS`, `BIDDING_TX_FEE_HISTORY_REWARD_PERCENTILE`, and `BIDDING_TX_BASE_FEE_MULTIPLIER` remain estimator tuning; they cannot exceed the reviewed per-gas and total-fee caps.
- `BIDDING_COMMAND_POLL_MS`, `BIDDING_COMMAND_BATCH_SIZE`, `BIDDING_COMMAND_MAX_ATTEMPTS`, and `BIDDING_COMMAND_CLAIM_TIMEOUT_MS` (DB Outbox recovery scan and retry policy for live job reconciliation)
- `BIDDING_BID_BOOK_*` and `BIDDING_RUNTIME_HEARTBEAT_*` (bot snapshot projection, backend source freshness, UI bid-book live-refresh cadence, and bot heartbeat liveness)
- `BIDDING_*` tuning keys for dry-run mode, poll intervals, bootstrap concurrency, offer expiration, snapshot cadence, and trait-refresh maps

OpenSea capability keys:

- `OPENSEA_INTEGRATION_MODE=auto|enabled|disabled` controls OpenSea workers and bot admission. A missing key or invalid OpenSea setting disables that venue and reports the reason. The app and other orderbook readers can start in all three modes.
- `OPENSEA_API_KEY` enables OpenSea integration in `auto` mode. OpenSea workers and bot starts require the key in `enabled` mode as well.
- With `auto` and no `OPENSEA_API_KEY`, the supervisor skips the OpenSea stream and bootstrap workers. The reconciliation worker and scheduler still start for other venues. Backend and Userland report OpenSea disabled, and Admin shows the disabled reason for bots.
- Bidding additionally requires `OPENSEA_STREAM_SECRET_KEY`, `OPENSEA_BIDDING_SECRET_KEY`, `OPENSEA_SNAPSHOT_SECRET_KEY`, and `BIDDING_ENABLED=true`.

Core runtime keys are also validated (for backend/indexer startup), for example:

- `ARTGOD_DB_PATH`
- `BACKEND_HOST` (must be exactly `127.0.0.1` for installed desktop runtime)
- `RPC_URL_LIST` (JSON array of weighted HTTP JSON-RPC endpoints)
- `NATS_URL` (must use `nats://127.0.0.1:<port>`; `localhost`, IPv6, and non-loopback hosts are rejected)
- `WETH_ADDRESS`
- `SEAPORT_CONDUIT_CONTROLLER`
- production desktop excludes backend/indexer metrics and APM/profile settings
  from Admin. Production Admin renders only the
  trading metrics enable/port settings; the host stays native-owned loopback.
  The local desktop feature also admits the existing backend/indexer exporter
  settings, as described in the local build contract above.
  See `docs/trading/03-bidding-runtime-observability.md` for the operator path.

Desktop-first default path behavior:

- `ARTGOD_DB_PATH` defaults to `sqlite/main/db` and is resolved relative to app-data dir unless absolute.
- Rust sets `USERLAND_UI_DIST_DIR` to the bundled `frontend/userland` directory. Each path component inside the runtime must be a real directory. A non-default path stored by an earlier version blocks startup. Save Config again to drop that obsolete override.
- bidding jobs are loaded from the ArtGod SQLite database.
- bidding bot heartbeat is written to SQLite as non-secret runtime state so backend reads can expose bot lifecycle independently from choosing the bot snapshot or indexed-orders bid-book feed.

Important:

- if `settings.json` has no override for a current manifest key, `.env` rendering uses the manifest default for that key without rewriting the settings file during startup
- resetting defaults clears stored overrides instead of writing all manifest defaults into `settings.json`
- Admin rejects line breaks and NUL in settings. If a saved value contains one, correct that field in Config and save again before starting infra.
- runtime artifact paths are resolved from bundled app resources, not from a workspace root path

The supervisor supplies startup settings through the child process environment. Do not move supervisor bootstrap config into the main SQLite database until Rust-owned startup and TS migrations have a shared ordering contract; the backend/indexer still own DB migrations. The Admin settings JSON is Rust-owned app-data. Native passes private endpoints and credentials separately through inherited channels and guarded NATS configuration.

## Supervisor Runtime Composition

The supervisor clears the inherited environment before each launch.
`src-tauri/src/runtime/child_environment.rs` filters the frozen settings by role
and rejects Node, TLS and dynamic-loader overrides. Installed children never
reload `.env`. The NATS guard, broker and store preparation use only their
arguments and parent channel.

Only the bidding bot receives the three bidding-specific OpenSea secrets.
The general OpenSea API key goes to Backend and the OpenSea stream, bootstrap
and reconciliation readers. Collection bootstrap and reconciliation scheduling
receive only a key-presence flag. Backend, bidding and chain RPC workers get
the primary endpoint list. Only sync and the RPC budget scheduler get backfill
endpoints. Only the scheduler gets WebSocket endpoints.

Runtime composition code lives in:

- `src-tauri/src/runtime/config.rs`
- `src-tauri/src/runtime/supervisor.rs`
- `src-tauri/src/lib.rs`

Startup trigger:

1. Rust app setup initializes commands and logs startup, but does **not** auto-start supervisor work in `setup()`.
2. Frontend lifecycle orchestrator (`runtime/lifecycle/orchestrator.ts`) waits for Tauri bridge and invokes `runtime_auto_start`.
3. `runtime_auto_start` calls `RuntimeManager::auto_start`, which checks Admin configuration state.
4. If no settings exist or `autostart infra` is disabled, the runtime stays
   stopped. Admin offers **Browser → Start infra → Enter the Userland**.
   The first start offers defaults. Browser trust is independent of startup.
5. If `autostart infra` is enabled, Rust loads saved settings, validates the launch environment, refreshes the private `.env` copy and starts the supervisor thread.

Each start rotates the private service identities, invalidates earlier sessions
and binds the native gateway at the stable installation origin. The supervisor
then runs the following steps.

1. acquire the runtime's exclusive store lease and publish the NATS recovery activity
2. run the native store-preservation child before NATS opens its files
3. start bundled NATS with the generated TLS configuration and require an authenticated PONG within the recovery deadline
4. run the jobs-stream maintenance artifact and require success: inspect stream/account/consumer state, reconcile disabled age expiry, remove only proven acknowledged leftovers, and verify a publish/delete
5. run bundled SQLite market-data recovery before any database writers: migrate,
   resume copying/pruning, reset legacy listing history, remove obsolete
   receipts/indexes, and verify a quiescent WAL checkpoint
6. run a separately presented best-effort compaction task, sharing the SQLite
   work deadline; insufficient headroom or a failed shrink does not undo logical
   readiness, and the task journals its one automatic VACUUM attempt
7. start the private backend and verify its certificate, epoch, nonce and
   semantic health over mutual TLS
8. start enabled indexer workers with role-specific identities
9. repeat the authenticated `GET /health/runtime` check after spawning workers
10. set runtime status to `running` only after semantic readiness succeeds

The NATS task shares one deadline across native preparation, broker restore,
and API maintenance. It runs on every start/restart; it does not schedule live
NATS repair. SQLite has a separate deadline and a domain-owned resume journal.
Backend/worker producers remain gated behind successful logical recovery.
Online SQLite order cleanup and filesystem-only space diagnostics are then owned
by the domain worker, not by another supervisor recovery loop. Periodic
diagnostics do not run checkpoints.

The native preparation child only supports the desktop's single-account,
unencrypted file store. It validates the jobs stream identity, shape and
HighwayHash checksum, changes only `max_age` to zero, and records an interrupted
update in a journal before atomically replacing metadata/checksum files. Retry
accepts only the original/new pair; corruption or unrelated changes fail closed.
The runtime lease stays held through service operation, cleanup and restart
backoff. Preparation refuses a live NATS listener and symlinked metadata. It
never opens a wallet, starts Tauri, or edits message blocks/consumer state.
This format adapter must be reverified when upgrading the bundled NATS version.

API maintenance authorizes cleanup only for one exact subject with fully
acknowledged durable consumer state. It rechecks that evidence, then purges
only through that consumer's ACK floor. Pending work, unacknowledged work and
uncovered subjects are preserved. A healthy queue needs no cleanup. A full
store with no safely removable leftovers fails startup without dropping work.

JetStream's specific resource errors permit this safe recovery path; a bare
`503`, unrelated failure, or probe-deletion failure does not. Failed client or
manager initialization closes the connection so the child can exit and retry
can use a fresh connection.

Wallet-bound bot runtimes are not part of the startup order above.
They stay independently managed and start only after explicit admin action,
dependency stabilization, native policy review/unlock, and one exact framed
stdin secret handoff. Desktop composition shares one prompt coordinator across
wallet import, export, remove, and bot unlock operations, so only one native
wallet prompt may be active.
For bidding, Rust reads the current collection identities and caps from the
private backend. The native prompt reviews those limits and the startup policy,
including the onchain cancellation gas cap. Trading checks the current accepted
job and policy again immediately before each offer signature.
During long bidder warmup, bots move from `starting` to `bootstrapping`; the supervisor treats that as a live runtime phase and expects periodic bootstrap progress before final `running`.

Each bot start reserves a monotonic lifecycle generation before dependency
waiting, prompt, decrypt, or process spawn. After prompt completion and again
after decrypt, Rust revalidates the exact launch config, wallet assignment,
frozen wallet limits, core generation, and critical dependencies.
The controller is published under that generation before a worker barrier lets
the bot consume wallet material; worker state updates and cleanup are accepted
only from the matching generation.

For new tasks, follow [Adding a startup recovery task](08-startup-recovery-tasks.md)
for domain, supervisor, build, UI and verification touchpoints.

Startup recovery is supervisor-owned and reusable. The first task is NATS
maintenance; its domain rules decide whether acknowledged leftovers can be
removed safely. Every startup attempt has an `operationId`. Status responses and
`runtime-state-changed` events share a monotonically increasing `revision` and a
`startup` activity with `phase`, optional `task`, `startedAtMs`, and `deadlineAtMs`.
The desktop bridge contract is mirrored in `frontend/src/lib/runtime/lifecycle/ports.ts`.
Phases are preparation, recovery, service startup, cleanup, and restart backoff.
The top-level status remains `starting` or `restarting` during recovery.

- NATS recovery gets one **15-minute** monotonic work deadline across native
  store preparation, NATS restore, and API maintenance. No prerequisite step or
  UI handshake renews it. Large stores may still exceed the cap and require
  manual retry after cleanup.
- SQLite recovery and optional compaction share a subsequent **45-minute**
  monotonic deadline. Progress never renews it. Stop/retry resumes committed
  logical batches; atomic table cutover and VACUUM are synchronous native work
  that the supervisor may need to terminate after its graceful-stop allowance.
  The budget was measured against the preserved 51.77 GiB snapshot; it is not a
  completion-time guarantee for every machine. See the
  [copy verification report](../development/04-sqlite-wal-activities-storage-investigation.md#recovery-benchmarks).
- Recovery failure or timeout stops the maintenance child and NATS before
  publishing `stopped` with a typed `recoveryFailure`. It is terminal for that
  attempt, with **no automatic recovery retry**. `retry start` reaps the finished
  controller and starts a new operation; it cannot reuse the failed controller.
  Repeated auto-start handshakes, including a UI reload, preserve an active
  operation or its terminal recovery failure instead of retrying it.
  Physical compaction is the explicit exception: after verified logical
  recovery, its failure/timeout is logged and service startup may continue.
  Stop always wins, including during that best-effort stage.
- Stop cancels recovery and cleans up without presenting a recovery error.
  The task deadline initiates cleanup, which retains the existing 30-second
  graceful-stop allowance per child (maintenance and NATS stop serially).
- After recovery, a fresh 90-second service budget covers the two authenticated
  backend health waits (30 seconds each), with an allowance for
  worker spawning. NATS preparation/restore uses the recovery budget above.
- Later service startup failures and unexpected core-process exits retain the existing
  restart/backoff policy. No wallet-bound bot starts as a recovery task.

The task work deadline does not claim a global shutdown bound: existing output
reader joins, operating-system process termination, and cleanup hooks remain
separate constraints. Stop/Restart and retry controller joins run off the IPC
thread. Live repair and recovery scheduling are outside this lifecycle.

Frontend readiness behavior:

- admin shell is shown immediately on app mount (native WebView), with no tab active by default
- the Runtime tab shows the lifecycle stream and opens the logs folder
- lifecycle reaches `ready` only after lifecycle orchestrator backend readiness probe succeeds, not merely when runtime status becomes `running`
- admin UI does not execute userland collection/token route loads
- Userland uses `backend-api.ts` for same-origin `/api/*` requests through the native gateway
- runtime readiness uses events and bounded status polling through one reconciliation path;
  older revisions cannot replace a newer phase or operation
- confirmed recovery uses the supervisor phase deadline instead of the ordinary
  30-second fallback; phase changes and UI reloads do not renew that deadline
- status calls are limited to two seconds, and five seconds without a confirmed
  status fails the readiness wait; phase expiry allows five seconds for the
  next supervisor cleanup/status response
- the separate 12-second API probe window includes hung requests; Stop aborts
  the probe and rejects late completion before Userland can become ready
- Admin shows "Checking queued work…" and elapsed time without implying damaged
  data; Stop, Config, Logs, and Shutdown remain available during recovery,
  while Start and Userland remain gated
- both embedded Admin and the standalone lifecycle drawer expose cancellation;
  failure offers `retry start` after cleanup
- **Enter the Userland** directs users without confirmed browser trust to
  **Browser**. With trust installed it opens the workspace in the default
  browser. The tray shortcuts still open the native HTTPS origin directly.
  **Connect browser** authorizes the profile already displaying the code in
  place. The gateway obtains static assets from the private backend

## Process Start Details

Node artifacts are launched directly. External native packages resolve through
the isolated `node_modules` directory beside each backend, indexer, or trading
artifact group; no Yarn loader executes in the installed application.
Before the backend is spawned, Rust requires and canonicalizes its
`BACKEND_HOST` to `127.0.0.1`; the backend cannot widen its installed-desktop
socket through Admin configuration.

Wallet-bound bot starts resolve the Node executable, exact trading artifact,
and configured child-process values into one immutable launch snapshot before
the native unlock prompt opens. Saving Admin configuration while the prompt is
open cannot redirect the process that receives the decrypted-key envelope.

The wallet-bound Node command receives the bot's subset of the frozen map.
Ambient launcher values such as
Node startup options or dynamic-loader controls therefore cannot execute code
in the key-bearing process before the stdin envelope is consumed.
All native-owned Node children use the shared protected argument policy in
`artgod-sensitive-process`: `--disable-sigusr1` appears once before the artifact.
This covers backend, workers, NATS maintenance and trading. The native SQLite
lifetime guard preserves its outer protocol and applies the policy to its inner
maintenance/compaction Node child. Signal-started inspection cannot open a second
unauthenticated control path into those credential-bearing services. The maintained
synthetic Node gate checks the pinned binary's argument placement, continued child
liveness and absent inspector after signalling only its own fixture children.

`src-tauri/crates/artgod-sensitive-process` owns sensitive-process startup and
child containment. At Tauri-core and native-prompt startup, Unix lowers both
the soft and hard `RLIMIT_CORE` values to zero. Linux additionally sets and
verifies `PR_SET_DUMPABLE=0`; Windows enables the supported WER no-heap flag
and verifies it before secret handling. A supported-platform failure stops the
Rust process before wallet services or prompt input can proceed.

The supervisor prepares parent-death containment before spawn and attaches any
post-spawn platform resource before it writes wallet material. Linux installs
`PR_SET_PDEATHSIG(SIGKILL)` and rechecks the expected parent PID; Windows uses a
non-inheritable kill-on-close Job Object. Every platform also retains the bot's
stdin writer after the single frame as a parent-liveness lease. The Node runtime
parses the declared frame length without waiting for EOF and exits if the pipe
later closes, errors, or carries extra data.

Sensitive Unix child preparation repeats the zero core limit immediately before
`exec`, so the key-bearing Node process inherits soft and hard core limits of
zero. Linux resets process dumpability across ordinary `exec`, so the Rust
pre-exec hook does not claim to make Node nondumpable. Strong post-exec Node
nondumpability would require a separately reviewed pinned native bootstrap;
that remains deferred under the accepted same-user memory and full-host
exclusions. ArtGod does not use `LD_PRELOAD`, host sysctls, shell limits, or
global user configuration for this boundary.

The secret-frame write runs in a bounded handoff task while the supervisor
retains the child handle. Stop, core invalidation, recipient exit, or handoff
timeout force-stops the child, closing the pipe so Rust can join the writer and
zeroize its envelope before the bot worker returns.

Native wallet prompts use the same containment preparation before spawn and
attachment before request bytes. One process owner runs the bounded request
writer and bounded stdout/stderr readers, retains stdin after flush as the
portable desktop-liveness lease, and kills, reaps, and joins all I/O work on
cancellation, timeout, protocol failure, app exit, or dropped prompt work. The
helper watches that same stdin after its exact newline-delimited request; EOF or
read error closes the native window without a success response, while later
bytes fail the protocol. Forced export-reveal closure scrubs the private-key UI
state before the window is destroyed.

## Shutdown and Restart Semantics

### Trigger Paths

Desktop stop is triggered by:

- explicit command (`runtime_stop`)
- tray `shutdown` menu item
- app `ExitRequested` event hook

Window close behavior:

- `CloseRequested` is prevented
- admin window is hidden
- runtime continues in background under tray control

### Stop Strategy

Supervisor stop behavior:

1. request graceful process stop (SIGTERM on Unix)
2. wait up to grace timeout (`30s`)
3. force kill remaining processes if still running, then reap them
4. close retained containment handles before joining child output threads
5. retire the stopped NATS guard's credentials and run cleanup hooks

On Unix, the NATS, store preparation and SQLite guards each lead a private
process group. The supervisor sends SIGTERM to the guard, which normally
stops and reaps its child. If the guard itself hangs, the supervisor sends
SIGKILL to the whole group before reaping the guard. On Windows, closing the
Job Object ends any remaining descendants that inherited the guard's output
pipes. Installed Node processes also treat a closed bootstrap channel as
loss of the parent, even when the stream closes without an end event.

Bot Stop is also valid before a process exists. It cancels a pending prompt or
start generation, waits for in-flight decrypt/start work to unwind, then
excludes stale controller publication and stale status cleanup before returning.
If the spawned recipient does not read stdin, Stop terminates it and joins the
blocked secret writer instead of waiting for pipe capacity.

Admin/tray shutdown and `ExitRequested` cancel the composition-owned prompt
controller before runtime shutdown waits begin. Prompt task drop has the same
kill/reap/join boundary. Bot Stop remains an additional cancellation source only
for the unlock prompt owned by that bot generation.

### Restart Strategy

Core composition is fail-fast:

- if any core process exits unexpectedly, supervisor stops all and restarts the full stack
- once a minute, native maintenance checks the private certificates. A clock
  rollback before their start or reaching the final five minutes of their
  lifetime stops the native authority and triggers the same restart path
- before the next gateway, broker or SQLite maintenance starts, the supervisor
  waits for cancelled bot controllers to finish. If they still own a process
  after 60 seconds, startup stops and reports the failure
- status and last error are emitted to frontend via runtime events

The browser needs a valid HTTPS identity at startup. During operation,
maintenance renews the 30-day browser certificate under the same three-year
issuer starting on day 23. A failed renewal or live certificate swap leaves
core services and bots running. The supervisor logs the failure and retries
each minute. Admin shows the warning in Browser until recovery. If the
certificate expires first, browser access can fail while trading continues.

Wallet-bound bot runtimes use separate restart semantics:

- a bot crash does not restart the core composition
- both bot definitions have empty `critical_processes` lists. A core restart
  still stops every bot. Long indexer jobs can keep renewing their broker
  leases without triggering a timed worker exit
- a bot restart always returns to a locked state and requires a fresh native unlock prompt
- a hard desktop-parent death closes the portable liveness lease; Linux also
  delivers the configured parent-death signal and Windows closes the retained
  kill-on-close Job Object

## Logging

Supervisor captures stdout/stderr from each child process and writes:

- `<app-data>/logs/<process>-YYYY-MM-DD.log`

The desktop app provisions expected current-day runtime log files when the
app-data log directory is initialized and during periodic log maintenance.
On Unix the `logs` and `security` directories use mode `0700`. Provisioning
and appending use `0600` for log files and tighten existing permissions
without truncating the files.
This lets Alloy attach to staged-but-not-yet-started wallet-bound bot log files
before the operator unlocks and starts the bot, including after UTC date rollover
during long-running app sessions.

Log files are JSON Lines. When backend/indexer/trading runtimes emit structured
JSON, the supervisor keeps the JSON payload at the start of the line and adds
bounded `process` and `stream` fields. It must not prepend text such as
`[stdout]` before JSON payloads because Alloy/Loki JSON parsing depends on the
first byte of each structured log line being `{`. Non-JSON child output is
wrapped in a small JSON envelope with `t`, `level`, `component`, `action`,
`process`, `stream`, and `msg`.

Desktop log files rotate by UTC day. App and supervisor log writes resolve the
current daily target on each append, so a long-running app naturally moves from
`<process>-2026-06-01.log` to `<process>-2026-06-02.log` at the UTC date
boundary. `DESKTOP_LOG_RETENTION_HOURS` controls retention for all app-data log
files and defaults to `48`, which keeps the current UTC day plus the previous UTC
day. A value of `24` keeps only the current UTC day; `72` keeps the current day
plus the previous two days. The desktop app runs periodic staging and cleanup
while it is open and also cleans up immediately after Admin config save/default
reset, so retention changes apply without requiring app relaunch.

### Admin readiness diagnostics

The Admin lifecycle stream is also persisted in
`<app-data>/logs/desktop-app-YYYY-MM-DD.log`, including release AppImages without
WebView developer tools. Records use `component: DesktopLifecycle` and preserve
the lifecycle code as `action`. `diagnostic.sessionId` identifies one mounted
Admin session; `eventId` orders its records independently of asynchronous IPC
completion, and `clientAtIso` retains the WebView timestamp alongside native `t`.
The record includes both the WebView's observed operation/revision and a native
runtime snapshot taken when the log command executes.
Every record, starting with `boot.session.started` before backend probing,
includes the compiled frontend version, full commit hash, build target,
deployment mode and public collection scope. Admin displays the same commit's
first seven characters in parentheses beside the app version.

Each API retry and final failure retains the original exception name, message,
stack and immediate cause, request/probe stage, frontend and backend origins,
frontend build target and deployment mode, public collection scope, request target,
elapsed time and remaining retry budget. Final diagnostics retain
the preceding attempt's error when the final request times out. Endpoint-resolution
diagnostics identify pending, cached and rejected resolver state, the latest
resolution time and number of actual lookups. Concurrent callers share a pending
lookup and successful origins are cached. Failed lookups are released so the next
readiness probe can retry after runtime initialization. The Admin root loader
does not request Userland data, including when public collection mode is enabled.
Native endpoint commands also log their own success or failure, including lookups
before manual Start.
Frontend deployment settings are compiled into bundled assets by Vite, so the
recorded deployment mode may reflect the build environment even when the machine
running an AppImage has no project `.env` file.
HTTP responses include status, response type, redirect state and content type.
Matching `connect-src` security-policy events are saved as `api.request.csp`,
including delayed events after a failed fetch. A generic fetch rejection alone
does not establish a CORS or CSP cause.

Admin readiness invokes the native `runtime_probe_backend` command and does not
require an admitted Userland browser session. Native checks private HTTPS with
the expected service certificate, runtime epoch and readiness nonce, and rejects
a result from an operation that changed during the request. Userland/source web
probes retain their ordinary HTTP and CSP diagnostics.

The first retry and final failure request a separate native comparison, recorded
as `api.request.native-check` and linked by session/event ID. It uses the same
bounded authenticated health client and records the result and timing. The
comparison is skipped if the runtime operation changed or is no longer running,
and snapshots before/after expose a concurrent Stop. Diagnostic comparison does
not start or recover services. Route data in `shared/http/runtime-routes.json`
is shared by backend, frontend and Rust.

Diagnostic writes do not gate readiness, Stop or shutdown. Boot records are
buffered until the bridge loads; pending/in-flight writes are bounded, and the
next saved record counts dropped diagnostics when capacity or a write fails.
An IPC or filesystem failure can still prevent persistence; the WebView console
then reports the first log-write error. Text and records are bounded. URL
credentials, query values and fragments are stripped; configuration, arbitrary
headers, cookies, response bodies and database rows are excluded. The native
comparison retains only selected HTTP headers and the health boolean.

To collect a reproduction:

1. Launch the instrumented revision through `yarn dev:composition` with the
   same frontend environment as the failing checkout. For a bundled reproduction,
   build and launch through the documented platform bundle command instead.
2. Reproduce `start infra` failure and leave the app open for a few seconds so
   the final comparison can complete. If useful, repeat Stop/Start in the same
   session, then shut down normally.
3. Use `logs` to locate the log directory and copy that UTC day's
   `desktop-app`, `desktop-supervisor` and backend logs; the full day's log set
   also retains the maintenance context. Include the build revision, launch command,
   and local time of the failed attempt. Database/NATS stores are not required for this
   first diagnostic capture.

## Runtime Operations UI

Desktop UI is split into:

- admin UI (native Tauri WebView)
- Userland UI (regular browser tab at the installation’s HTTPS origin)

Admin UI mounts a dedicated shell in root layout (`frontend/src/routes/+layout.svelte`):

- **Browser → Start infra → Enter the Userland** in the first header row
- **Config**, **Stop infra** and **Shutdown** in the second row
- **Runtime**, **Wallets** and **Bots** tabs
- Admin configuration controls: edit manifest-backed runtime settings grouped by topic, render `.env`, and toggle `autostart infra`
- live runtime state (`runtime-state-changed` event)
- **Logs ↗** beside the runtime state opens the app-data logs directory in the file manager
- wallet metadata controls: import / export / remove
- bot controls: list / assign wallet / start / stop

The Runtime tab shows lifecycle events as single-line rows with bracket
tokens (`[level] [code]`) during startup and retains that history afterward.
The ↗ symbol marks actions that open a browser or file manager.

Tauri commands used by desktop frontend runtime UI/state:

- `app_config_get`
- `app_config_save`
- `app_config_use_defaults`
- `runtime_auto_start` (boot lifecycle orchestrator startup handshake)
- `runtime_start`
- `runtime_stop`
- `runtime_shutdown`
- `runtime_restart`
- `runtime_status`
- `runtime_preflight`
- `runtime_get_endpoints`
- `runtime_log_lifecycle` (bounded persisted lifecycle diagnostics and optional
  native readiness comparison)
- `runtime_get_config_path`
- `runtime_get_logs_path`
- `runtime_get_logs_tail`
- `runtime_list_log_processes`
- `runtime_open_config_path`
- `runtime_open_logs_path`
- `runtime_open_userland_ui`
- `wallet_list`
- `wallet_get_status`
- `wallet_import`
- `wallet_export`
- `wallet_remove`
- `bot_list`
- `bot_assign_wallet`
- `bot_start`
- `bot_stop`

## Manual desktop QA builds

In GitHub **Actions → Tauri Build Check → Run workflow**, select an existing
remote branch, choose a platform and click **Run workflow**. GitHub uses the
workflow file and code on that branch. Push the workflow change to the selected
branch before requesting QA packages from it.

- **macOS** builds and verifies a DMG containing the Universal 2 app.
- **Linux** builds and verifies an x64 AppImage and `.deb`, available separately.
- **Windows** runs prerequisites, tests and `cargo check` only. It produces no
  installer.
- **All** (the default, including when omitted) runs all three jobs.

The equivalent GitHub CLI command for macOS on `main` is

```sh
gh workflow run tauri-build-check.yml --repo d347h-eth/artgod --ref main -f platform=macOS
```

Replace `main` with the branch name. Open the run's **Summary → Artifacts**
and download the `ArtGod-QA-` archive for the platform, format, commit SHA and
run attempt you tested. Each job uploads only after its package checks pass.
Extract the archive. For the AppImage, run `chmod +x ./*.AppImage` in the
extracted directory before launching it.

Artifacts are retained for seven days. Anyone signed in to GitHub can download
them from this public repository. Use only trusted revisions for QA. These
unsigned builds lack release signatures, signed checksums and release provenance.
The macOS app has no Developer ID signature or Apple notarization and Gatekeeper
may block it. Pull requests and pushes to `main` run all three checks without
uploading QA packages.

## CI Release Pipeline

Desktop workflows:

- `.github/workflows/tauri-build-check.yml` (Linux and macOS package checks, Windows checks and manual QA downloads)
- `.github/workflows/tauri-release.yml`
- `.github/workflows/tauri-repro-check.yml` (unsigned Linux reproducibility parity check; temporarily disabled)

Trigger:

- build check: pull request, push to `main`, or manual dispatch
- release: push tag `v*`
- reproducibility check: both tag pushes and manual dispatch skip the parity job

Byte-for-byte reproducible builds are deferred. The reproducibility workflow
retains its triggers and build steps; remove the job-level `if: ${{ false }}`
guard when that work resumes.

Release metadata:

- A shipped tag must exactly equal `v<root-package-version>`, such as
  `v0.0.1-pre-alpha.63` or `v1.0.0`. It publishes as a normal GitHub release
  and is marked Latest.
- A dry-run tag appends `-test.N` to the exact shipped tag, where `N` is a
  positive integer, such as `v0.0.1-pre-alpha.63-test.1`. It publishes as a
  GitHub pre-release and is not marked Latest.
- Release admission rejects version drift, lightweight or non-OpenPGP tags,
  signatures GitHub does not verify, tag/event/checkout commit mismatches, and
  commits outside `origin/main`.

Build-check trigger policy:

- The Linux job runs the no-write project version contract before package
  installation, so version drift fails on pull requests and `main`.
- Its Linux job uses Ubuntu 22.04, matching release packaging. The shared
  `check:linux-release-build` owner runs prerequisites, debug no-bundle checks,
  then the full `build:desktop:linux-bundle` lane and final AppImage/`.deb`
  integrity checks. Dedicated isolated Docker reproduction uses the same owner;
  environment provisioning is separate from local/deployment Docker setup. A
  no-bundle build alone does not exercise the packaging-tool cache or plugins.
- Its required macOS job runs the real universal `better-sqlite3` node-gyp and
  `lipo` path, so both slices are proven before a release tag.
- Do not add `paths-ignore` for version-sync files; they are build-critical
  inputs for Tauri, Cargo, and workspace packaging.
- For a version-only `yarn sync:version` commit after a green merge commit on
  `main`, use GitHub's `skip-checks: true` commit trailer only when no other
  files changed.

Build matrix:

- Linux x64 (`x86_64-unknown-linux-gnu`)
- macOS Universal 2 package (`universal-apple-darwin`)
- mounted-DMG execution on `macos-15` arm64 and `macos-15-intel` x64; GitHub
  publishes the architecture behind each label in its
  [hosted-runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)

Outputs:

- bundle artifacts uploaded to GitHub Release
- `SHA256SUMS.txt`
- `SHA256SUMS.txt.asc`
- `artgod-release-public.asc`
- Linux detached signatures (`*.AppImage.asc`, `*.deb.asc`)
- build provenance attestation

Current state:

- Yarn package lifecycle scripts stay disabled in CI. After
  `yarn install --immutable`, the target-aware Tauri `beforeBuildCommand` runs
  `yarn build:sqlite-native --if-needed` for the allowlisted `better-sqlite3`
  native binding before runtime resources are staged. Reuse requires matching
  package and Node build metadata as well as the requested architecture.
- Tauri builds use the desktop artifact profile and fail if an unapproved
  observability path enters the compiled graph or if full-profile artifacts
  reach staging. The only exporter exception is the narrow trading Prometheus
  facade used by the opt-in loopback bidding endpoint. The full
  `yarn build:runtime` profile remains available to local and deploy runtimes.
- Desktop staging contains the reviewed package-local SQLite, Sharp and Playwright dependency
  closures; project PnP hooks, the workspace Yarn cache/install state, and
  unrelated production/development packages are absent. Universal macOS
  staging includes the fat SQLite binding and the two official Darwin
  Sharp/libvips package pairs, alongside the pinned browser for each architecture.
- The existing single no-bundle/build invocation is followed by staged native
  dependency verification and a complete comparison of its actual adjacent
  runtime output. Linux release builds additionally extract the finished
  AppImage and `.deb`, compare the complete runtime file set, executable modes, and SHA-256
  bytes, and bind the protected closure back to the build-time copy of Rust's
  embedded integrity authority. The final AppImage check also rejects bundled
  Wayland libraries that could override the target system's graphics stack.
- The macOS application shell, Node, NATS, native secret prompt, and staged
  `better-sqlite3` add-ons are fat `x86_64` + `arm64` binaries. Backend and
  indexer stage both official Darwin Sharp/libvips pairs. Release gates mount
  the same DMG and execute Node, the numeric-loopback NATS readiness path, the
  native prompt's non-GUI owner-loss path, SQLite/Sharp operations and a Chromium page on
  `macos-15` arm64 and `macos-15-intel` x64. Before notarization, the build lane
  also binds the mounted `runtime/node` and `runtime/trading` files to both
  concrete-architecture copies of Rust's embedded integrity authority.
- The mounted macOS verifier requires the app's `LSMinimumSystemVersion` to
  match Tauri's configured minimum. It inspects every architecture slice's
  `LC_BUILD_VERSION` or legacy `LC_VERSION_MIN_MACOSX` command and rejects a
  deployment target above that minimum. This proves each slice declares a
  compatible deployment target; it does not replace clean-machine runtime QA
  on the oldest supported macOS.
- Linux build checks and Linux/macOS release builds launch the built Node bot
  through the production command, containment, retained-stdin, and secret-frame
  path. The proof first requires clean `SIGTERM` exit while the parent still
  owns the liveness writer, then hard-kills a nested desktop-parent harness
  after `bot_ready` and requires that exact bot PID to disappear. A separate
  containment-primitive test requires heartbeat activity to stop after its
  parent is hard-killed.
- Linux build checks, a required ordinary macOS job, and Linux/macOS release
  builds run the prompt parent-containment gate. It covers every prompt action,
  blocked request writing, bounded output, timeout, cancellation/response
  races, task drop, app-exit cleanup, stdin owner loss, and export-reveal hard
  parent death before packaging.
- Sensitive-process and parent-death gates run before no-bundle or release
  packaging. They also cover the retired prompt-response inputs, isolated
  current-process/core-limit controls, sensitive-child inheritance, fixed Node
  arguments, pinned-Node `SIGUSR1` behavior, the frozen environment, and the bot
  parent-death proofs.
- The ordinary Linux build check runs the focused runtime-output reconciliation
  test before its single no-bundle build. The test removes an obsolete runtime
  tree while proving unrelated profile output survives.
- The ordinary build workflow compiles the Windows WER no-heap and Job Object
  paths, including the prompt owner, on a Windows runner. That lane is
  compile-only; Windows release artifacts and an executed Windows prompt/bot
  containment proof remain deferred.
- Linux artifacts are GPG-signed (detached armor signatures).
- Final release assembly re-verifies downloaded AppImage and `.deb` signatures
  before signing the checksum manifest.
- The macOS app is code-signed, notarized, stapled, and distributed in one DMG.
  Before submission, the build lane verifies the fat-binary inventory, the
  final bundled Node JIT entitlement, both Rust integrity snapshots, and the
  Node/NATS/secret-prompt/SQLite/Sharp runtime probes from the mounted DMG on
  its macOS runner. Final release acceptance repeats the mounted-DMG signatures
  and runtime probes on both required macOS runner architectures.
  The workflow preserves the exact submitted DMG and Apple submission state
  before bounded polling, so delayed submissions can be resumed from the
  original release tag without rebuilding or resubmitting.
- Every external Action is pinned to a full commit SHA, checkout credentials are
  not persisted, and write/OIDC permissions exist only in the publication job.
- Release assembly holds the Linux signing secret but has read-only repository
  permissions. A separate secret-free job attests the finished bundles before
  publishing the GitHub Release.
- The publication job stages every asset on a draft release, captures the
  draft's numeric GitHub release ID, validates that exact draft, and publishes
  it by ID. It never rediscovers the release by tag, so release immutability
  cannot lock a duplicate or partially uploaded stable or test release.
- macOS `.p12`, keychain, and `.p8` material are removed before any later
  artifact Action can observe the corresponding runner filesystem state.
- Windows release builds are deferred for the first public alpha. When Windows
  releases are enabled later, signing should use SSL.com eSigner CKA with
  `signtool.exe` on the Windows runner.

Release secrets expected by CI:

Store release signing and notarization secrets as GitHub Environment secrets in
`desktop-release-signing`, not as repository-wide secrets. The release workflow
declares that environment on protected release jobs, but secrets are passed only
to the exact steps that consume them. The build-check and reproducibility
workflows do not use signing secrets.

- Linux GPG:
    - `LINUX_GPG_PRIVATE_KEY_ASC`
    - `LINUX_GPG_PASSPHRASE`
    - `LINUX_GPG_KEY_ID`
    - optional: `LINUX_GPG_OWNERTRUST`
      Detailed key-generation, subkey, rotation, and compromise-response guidance
      is in `docs/desktop/05-linux-gpg-release-signing.md`.
- macOS:
    - `APPLE_CERTIFICATE` (base64 `.p12`)
    - `APPLE_CERTIFICATE_PASSWORD`
    - `APPLE_SIGNING_IDENTITY`
    - `APPLE_API_KEY_P8_B64` (base64 `.p8`)
    - `APPLE_API_KEY_ID`
    - `APPLE_API_ISSUER`

Windows maintainer-profile note:

- The release-signing runbook treats SSL.com Personal Identity Code Signing
  with eSigner for Code as the future Windows path.
- The alpha release workflow does not build Windows artifacts.

Consumer-side verification:

```sh
gpg --show-keys --with-fingerprint --with-subkey-fingerprint artgod-release-public.asc
gpg --import artgod-release-public.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
sha256sum --ignore-missing --check SHA256SUMS.txt
gpg --verify "<linux-bundle>.asc" "<linux-bundle>"
gh attestation verify "<bundle>" -R d347h-eth/artgod
```

The root README publishes the expected primary and signing-subkey fingerprints
and owns the concise consumer flow. The signed checksum manifest covers the
macOS DMG; Gatekeeper separately evaluates its Developer ID signature and
stapled Apple notarization ticket.

## Troubleshooting

Common issues and checks:

- Runtime artifacts missing
  : Run `yarn install --immutable && yarn build:sqlite-native && yarn build:desktop-runtime && yarn build:desktop-runtime-resources`.

- Stale dist/cache state
  : Run `yarn clean:build`.

- Repeated local no-bundle QA
  : Use `yarn build:desktop:no-bundle`. The build automatically replaces only
  Tauri's copied runtime tree, so `clean:build` is unnecessary unless broader
  generated state is damaged.
  : Run `yarn check:desktop-no-bundle-runtime` after a debug no-bundle build when
  you want the same exact-copy proof used by CI.

- Desktop config key errors on startup
  : Check Admin `config`, app-data `settings.json`, the rendered `.env`, and required `DESKTOP_*` keys.

- Port already in use after abrupt stop
  : Current supervisor includes graceful stop + forced cleanup; if interrupted externally, verify no stale `nats-server`/runtime process remains before restart.

- Startup request reaches terminal API failure (`api.request.fail.final`)
  : Current boot flow does not include an automatic background recovery probe. If dependencies recover after terminal failure, trigger a manual reload/restart to resume normal route loading.
