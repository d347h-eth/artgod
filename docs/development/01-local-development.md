# Local Development

This document owns the long-form setup, configuration, and command reference
that used to live in the root README. Keep the README short; add detailed
local development workflow notes here.

## Quick Start

After selecting the Node version required by `package.json`, enable Corepack
for that installation. With NVM, repeat this after switching Node installations:
the Yarn command belongs to the selected Node installation. Corepack uses the
repository's `packageManager` field to select the pinned Yarn version.

Local web/indexer development:

```sh
corepack enable yarn

# Install Yarn Berry/PnP dependencies exactly from yarn.lock.
yarn install --immutable

# Build the trusted native SQLite dependency; package scripts stay disabled globally.
yarn build:sqlite-native

# Start the local backend, indexer launcher, and frontend dev server.
yarn dev
```

Desktop dev from a clean checkout:

```sh
corepack enable yarn

# Install Yarn Berry/PnP dependencies and materialize the PnP runtime files.
yarn install --immutable

# Build the trusted native SQLite dependency; package scripts stay disabled globally.
yarn build:sqlite-native

# Prepare the full instrumented runtime and start the debug desktop composition.
yarn dev:composition:observability
```

`yarn dev:composition:observability` prepares the userland UI, full runtime
artifacts, local dependencies and debug sidecar, then starts locked Tauri
development with the managed Admin frontend server. It uses
`src-tauri/target-local/debug` and the same application data as other desktop
builds. Enable the existing exporters in Admin as described in
[Local Desktop With Observability](#local-desktop-with-observability).

To test the pruned production runtime in a debug desktop composition, run:

```sh
yarn dev:composition:pruned
```

That command runs:

```sh
yarn build:userland
yarn build:desktop-runtime
yarn build:desktop-runtime-resources
yarn dev:desktop:pruned
```

`yarn dev:desktop:pruned` runs the locked Tauri development owner with `--no-watch`, which does not run
`beforeBuildCommand`, so
`frontend/dist-userland` and `src-tauri/resources/runtime` must already exist
after a clean checkout or `yarn clean:build`. The debug sidecar is built by
`beforeDevCommand` before the admin frontend dev server starts.

The older `dev:composition` and `dev:desktop` names delegate to these explicit
pruned commands for compatibility. `yarn dev` remains the separate web/indexer
development composition. Both desktop dev paths use `--no-watch`: Admin has
frontend reload, while Rust and runtime changes require restarting the command.

Desktop no-bundle build from a clean checkout:

```sh
# Install Yarn Berry/PnP dependencies exactly from yarn.lock.
yarn install --immutable

# Build the trusted native SQLite dependency; package scripts stay disabled globally.
yarn build:sqlite-native

# Prove native listener config/argv before building release-like output.
yarn test:desktop:listener-boundaries

# Build a release-mode executable and adjacent runtime resources without packaging a bundle.
yarn build:desktop:no-bundle

# Exercise the staged bundled Node/native dependencies and NATS socket.
yarn check:desktop-runtime-resources
```

`yarn build:desktop:no-bundle` is the canonical local release-like QA path. It
exercises wallet-recipient integrity validation and supports repeated builds
without `yarn clean:build`: the Rust build step removes only Tauri's prior
copied `resources/runtime` tree and writes the freshly staged tree beside the
Linux executable after Tauri's build step.
Cargo dependencies, incremental outputs, executables, and bundle artifacts are
preserved. Pass `--debug` for a faster debug no-bundle build; debug builds do
not enforce release runtime hashes. After a debug build, run
`yarn check:desktop-no-bundle-runtime` to compare its actual adjacent runtime
with staging exactly; this is the same one-build output check used by CI.

## Build From Source

Use this path when you want a real desktop bundle built on your own machine
instead of downloading GitHub Release artifacts.

Prerequisites:

- Node `24.22.1` with Corepack enabled.
- Yarn `4.12.0` from the checked-in `packageManager` field.
- Rust toolchain matching `rust-toolchain.toml`.
- Linux: Tauri WebKit/GTK dependencies plus `libfuse2`, `libssl-dev`,
  `libxdo-dev`, `patchelf`, `file`, `xdg-utils`, `python3`, `make`, and `g++`.
- Linux browser trust and bundle preparation use `certutil` from NSS tools, GNU `ar`, `tar`, `xz` and a C compiler.
- Linux bundle verification: `unsquashfs` from `squashfs-tools` and `dpkg-deb`
  to extract the AppImage and `.deb` with their stored permissions.
- macOS: Xcode Command Line Tools.
- Windows: Microsoft C++ Build Tools / Visual Studio Build Tools with the MSVC
  toolchain and Windows SDK.

Build on the target operating system. Official CI release packaging currently
targets Linux and macOS only, but source builds are supported for Linux, macOS,
and Windows.

Fresh checkout host-runtime and listener verification:

```sh
corepack enable
yarn install --immutable
yarn build:sqlite-native
yarn test:desktop:listener-boundaries
```

Each Tauri build below independently runs the target-aware native SQLite
preparation through `beforeBuildCommand`. Native compilation and runtime staging
resolve package sources through the locked Yarn PnP installation and validate
their package identity; they do not scan `.yarn/unplugged`. Run preparation
through Yarn so its PnP API is available, including with a custom unplugged path.

Linux x64 bundle:

```sh
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libfuse2 libssl-dev libxdo-dev patchelf squashfs-tools libnss3-tools xz-utils file xdg-utils python3 make g++
yarn build:desktop:linux-bundle
yarn check:desktop-runtime-resources
yarn check:linux-bundled-runtime src-tauri/target/x86_64-unknown-linux-gnu/release/bundle
```

The AppImage also carries a [private NSS tool and libraries](../desktop/01-tauri-build-and-runtime.md#linux-browser-trust-packaging).
The Debian package requires `libnss3-tools`. Installed users choose a browser
in Admin before opening Userland.

The bundle command prepares all six packaging inputs from
`config/tauri-linux-bundler-tools.json`, enforces their 30-day minimum age, and
checks exact sizes and SHA-256 values before launching Tauri. Binary URLs select
fixed asset IDs from retained releases; script URLs select exact commits. New
downloads also require matching GitHub release/commit metadata. An old release
tag does not qualify a newly uploaded binary. Deleted assets, changed metadata,
and changed bytes fail preparation without selecting replacements.

The same command supplies `LDAI_RUNTIME_FILE` to make the plugin's bundled
`appimagetool` embed the verified runtime instead of fetching its `continuous`
default. It refreshes execution copies in Cargo's `target/.tauri` directory and
selects Tauri's supported `bundle.useLocalToolsDir=true` option. Cargo metadata
resolves that directory, including `CARGO_TARGET_DIR` or Cargo configuration;
the caller's `XDG_CACHE_HOME` and Corepack cache remain unchanged. The command
passes `--locked` to Cargo. Before the pinned output plugin creates the AppImage, the maintained
adapter omits Wayland runtime libraries so they resolve from the target system
alongside its Mesa/EGL drivers. The final bundle verifier rejects any bundled
Wayland copies. The Ubuntu 22 release job and the Docker reproduction helper
use this command too. Raw `yarn tauri build` bypasses these packaging controls.
See [build input controls and remaining gaps](#build-input-controls-and-remaining-gaps).

`yarn prepare:tauri-linux-tools` only verifies and prefetches the pinned inputs.
Use `yarn build:desktop:linux-bundle` for packaging; it also refreshes execution
copies, selects the embedded runtime and applies the final Wayland policy.

If `linuxdeploy` fails while stripping `.relr.dyn` sections on a newer Linux
distribution, skip its symbol-stripping step for that local build:

```sh
NO_STRIP=1 yarn build:desktop:linux-bundle
```

`yarn check:linux-release-build` runs the maintained Linux prerequisites,
debug no-bundle checks, and full AppImage/`.deb` build with staged and packaged
runtime verification. The Ubuntu build-check workflow calls the same owner in
three phases, preserving security checks before compilation and final artifact
checks after packaging. Reports are retained under `tmp/linux-release-checks-*`.
This command requires an installed project and Linux x64 build tools.
It selects the Linux x64 Cargo target for tests and both build profiles, and
resolves output paths through Cargo metadata. `CARGO_TARGET_DIR` and Cargo's
`target-dir` configuration therefore apply to both packaging and verification.

Ubuntu 22 release-lane reproduction in Docker:

```sh
scripts/build/reproduce-linux-release-docker.sh "$ARTGOD_REPRO_REVISION"
```

Set `ARTGOD_REPRO_REVISION` to the full 40-character SHA of a commit reachable
in the public ArtGod repository. The revision must contain the dedicated
`scripts/build/linux-release-reproduction/` recipe and job. The helper does not
publish branches or accept a local checkout/archive as replacement input.

The host needs Bash, Docker with Buildx, and ordinary file utilities. Docker
fetches the recipe from that committed revision, builds a fresh Linux amd64
Ubuntu 22 runner image, and starts a new job as its own `runner` account. That
container uses Docker's `--init` for signal forwarding and orphan reaping,
including the security tests that deliberately kill a child process's parent.
The job performs its own Git checkout and verifies `HEAD`, acquires canonical Node
through the shared reviewed archive owner, enables its Corepack, installs Rust
from `rust-toolchain.toml`, and runs immutable Yarn installation. Project checks
and packaging use `check:linux-release-build`, the same owner as Ubuntu CI.

The dedicated recipe pins official Ubuntu and Node bootstrap image digests.
Its publication evidence is linked in the Dockerfile; the source tests and job
apply the shared minimum-age policy. Only the initial Node executable is copied
from the bootstrap image. Compilation uses the verified canonical distribution,
not the bootstrap image's Yarn or other files.

There are no host checkout/Git, cache, native-library, credential, socket or
display mounts, and no host ownership repair. Development/deployment Docker
configuration is separate. A qualifying run executes image provisioning with
`--no-cache` and starts with fresh project/tool caches. The selected Ubuntu
userspace shares the host kernel; it does not reproduce the GitHub VM or its
preinstalled image inventory. Moving apt repositories, rustup and Yarn bootstrap
remain explicit build-input gaps below.

Each invocation retains a new `tmp/linux-release-reproduction.*` directory with
image-build and job logs, image identity, source/tool/package inventory, Cargo
lock digests, check results and available AppImage/`.deb` files. Available files
from a failed job are diagnostics, not qualified artifacts. `docker cp` gives
exports to the invoking user. The helper collects a stopped job before removing
only that container; failed collection retains it and prints its ID. It preserves
the build's failure status and collects diagnostics after interruption. It never
prunes Docker or deletes prior evidence.

After a runner image has been produced, the maintained native boundary checks
exercise orphan reaping, revision mismatch and internal source-fetch failure
without host mounts:

```sh
ARTGOD_REPRO_TEST_RUNNER_IMAGE="$(cat "$ARTGOD_REPRO_RESULT_DIR/runner-image-id.txt")" \
ARTGOD_REPRO_TEST_REVISION="$ARTGOD_REPRO_REVISION" \
yarn test:desktop:linux-reproduction
```

`ARTGOD_REPRO_RESULT_DIR` selects that run's evidence directory. These Docker
checks require both inputs and preserve failure evidence; the normal source
suite does not start containers. Native checks complement the launcher fixtures
and do not replace a full successful Ubuntu package build or actual GitHub CI.

macOS Universal 2 app in a DMG:

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
yarn node ./scripts/build/build-tauri.mjs --ci --target universal-apple-darwin --bundles dmg
```

The ordinary macOS build-check job preserves its host listener and secret-prompt
containment checks, then runs the same universal packaging command with
`--no-sign`. It verifies the mounted DMG with the existing verifier:

```sh
node ./scripts/build/macos-code-signing.mjs verify-unsigned-dmg src-tauri/target/universal-apple-darwin/release/bundle/dmg src-tauri/target
```

Unsigned verification requires both concrete Rust integrity snapshots. It checks
universal architectures, both Sharp package pairs, deployment targets, packaged
runtime bytes and host runtime operations. This lane adds both Rust release
compilations and DMG packaging to PR checks; it uses no signing secrets. Signed
release verification and execution on both native architectures remain release
gates.

After `yarn install --immutable`, that Tauri command is sufficient. Its
target-aware `beforeBuildCommand` runs `yarn build:sqlite-native --if-needed`,
and runtime resource preparation consumes the same Tauri/Cargo target context.
The result contains fat `x86_64` + `arm64` Tauri, Node, NATS, native prompt, and
`better-sqlite3` binaries plus both official macOS Sharp/libvips package pairs;
Sharp selects the pair matching the running Node architecture. The DMG is only
the container for that Universal 2 app. See
`docs/desktop/01-tauri-build-and-runtime.md` for the assembly and verification
contract.

Windows x64 NSIS installer:

```powershell
rustup target add x86_64-pc-windows-msvc
yarn node ./scripts/build/build-tauri.mjs --ci --target x86_64-pc-windows-msvc --bundles nsis
```

`yarn build:sqlite-native` is required after a fresh install for ordinary
host-target development because `.yarnrc.yml` keeps `enableScripts: false`.
The command runs only the trusted `better-sqlite3` package-local build path and
fails if the required native binding is missing. Tauri builds call the same
target-aware command with `--if-needed` before runtime resources are staged, so
the universal command above does not require a separate architecture-specific
SQLite preparation step.

Locally built bundles are not equivalent to official release artifacts unless
you also provide the same signing/notarization setup. Windows source-built
installers are expected to be unsigned unless the builder provides their own
code-signing setup. The official release pipeline remains documented in
`docs/desktop/06-release-signing-runbook.md`.

## Local Desktop With Observability

Start the debug desktop composition with the existing backend/indexer metrics,
tracing, profiling and bidding metrics dependencies:

```sh
yarn dev:composition:observability
```

For an optimized, non-bundled executable using the same observability capability:

```sh
yarn build:desktop:local
yarn check:desktop:local
```

The default is an optimized, non-bundled executable at
`src-tauri/target-local/release/artgod-desktop` (`.exe` on Windows). Stop the
other desktop instance before launching it. It uses the same app identity,
settings, databases, wallets, and logs as the ordinary desktop app.

In native Config, select **advanced** and enable `BACKEND_METRICS_ENABLED`,
`INDEXER_METRICS_ENABLED`, `BACKEND_APM_ENABLED`, `INDEXER_APM_ENABLED` and
`TRADING_METRICS_ENABLED`. Save and restart the affected processes. All five
enable flags remain false by default. Keep tracing and profiling enabled,
and leave workspace-specific exporter URL overrides blank to inherit the
shared URLs. Shared exporter URLs default to Tempo at
`http://127.0.0.1:42732/v1/traces` and Pyroscope at `http://127.0.0.1:42733`.
Metrics use the existing scrape ports `42740`–`42753` and bind to `127.0.0.1`.
Metrics appear for processes that are running; bidding metrics start with the
operator-started bidding runtime.

The desktop build does not start collectors. Start them from your regular
checkout and pass the desktop app-data log directory directly:

```sh
yarn observability:up --logs-dir "${XDG_DATA_HOME:-$HOME/.local/share}/network.artgod.desktop/logs"
```

This example uses Linux's default data directory unless `XDG_DATA_HOME` is set.
Use the exact logs directory for your app installation on other platforms.
No log symlink is needed. See
[Local Infrastructure](#local-infrastructure) for port overrides and saved
machine-local defaults.

Optional local bundling uses the same path. On Linux:

```sh
yarn build:desktop:local:bundle --bundles deb
```

Bundles appear under `src-tauri/target-local/release/bundle`. Existing production,
signing, and GitHub release commands retain their current behavior. Host/target
selection uses the existing native mappings; staging fails if the locked
profiler lacks a matching native prebuild.

Focused checks:

```sh
yarn test:desktop:local
yarn check:desktop:local:dev-build
yarn check:desktop:local --debug
yarn test:desktop:local:exporters
yarn config:check:desktop-local
yarn workspace @artgod/frontend test:config:observability
```

The dev-build check uses Tauri's real preparation and Cargo invocation with a
build-only runner; it does not launch the native app against shared data.
`check:desktop:local --debug` verifies adjacent debug resources and imports.
Release checks additionally verify the embedded wallet-recipient hashes.

The exporter smoke uses the packaged Node and dependencies with temporary
loopback receivers. It checks disabled/enabled behavior and a fresh process
restart. To verify stored signals with the existing Compose collectors, keep
the default backend metrics port free and run:

```sh
yarn test:desktop:local:exporters --compose src-tauri/target-local/release/resources/runtime-local
```

This check queries Prometheus for scraped metrics, Tempo for the probe trace,
and Pyroscope for nonempty wall profile samples from each enabled process.
Probe traffic uses `artgod.local-build-test`; no application database or wallet
is opened. Each child has a unique verification worker/service identity, so
store queries cannot reuse samples from an earlier probe. Collector endpoints
come from the settings manifest and Grafana datasource files. Native supervisor
operation against your saved data and
rendered Grafana inspection remain separate runtime checks. Linux x64
no-bundle, `.deb` resources and Compose delivery have been exercised;
AppImage and other hosts need native QA.

See [the local build contract](../desktop/01-tauri-build-and-runtime.md#local-desktop-build-contract)
and [local settings selection](../desktop/04-settings-manifest-process.md#local-desktop-selection).

## Bidding And Extension UI Tests

```sh
# Run deterministic browser tests for bidding automation flows with fixture-backed UI routes.
yarn test:bidding:automation

# Run fixture-backed 111K view selection, bidding, rebuild and structured token journeys.
yarn test:collection:views

# Run deterministic public single-collection guardrails; verifies bid books stay visible while local bidding writes stay hidden.
yarn test:bidding:automation:public

# Build and exercise two-host SSR plus hydration against disposable prepared collections.
yarn test:public:web

# Run deterministic Terraforms media source, preference, version, retry, and responsive-layout checks.
yarn test:terraforms:media

# Refresh the Operator Guide screenshots using the isolated Playwright fixtures.
yarn docs:operator-guide:screenshots

# Run deterministic Terraforms Hypercastle page checks with browser probing and screenshot artifacts.
yarn test:terraforms:hypercastle

# Run realized-price collection/token chart checks with synthetic sales.
yarn test:prices:history

# Run Blockspace anchor markers, collection switching and backfill selection.
yarn test:blockspace

# Start the local app before running attached smoke tests against live local data.
yarn dev

# In another terminal, run the small attached smoke suite for bidding panel geometry and representative live wiring.
yarn test:bidding:attached
```

The deterministic suites use `/e2e-harness/collection` routes, do not require
OpenSea, the bidding bot runtime, or a local SQLite dataset, and are the primary
coverage for bidding automation and extension-page UI behavior. The Terraforms
media suite exercises the production toolbar, preview modal, and token-detail
surface at desktop and touch viewports, including live request retries and
no-cache behavior. The Terraforms Hypercastle suite mounts the production
collection extension page shell with fixture data, performs an in-browser
SVG/interaction probe, and writes full-page default/hover screenshots plus
`terraforms-hypercastle-probe.json` under
`frontend/test-results/playwright-terraforms-hypercastle/` for visual iteration.
The attached smoke suite intentionally stays small because it depends on
whatever local app/data is currently running.

### Operator Guide screenshots

Run `yarn docs:operator-guide:screenshots` from the repository root with
Playwright Chromium available. It uses the browser session test server on
port 42711 and writes directly to `docs/assets/operator-guide/`. Run it
separately from `yarn test:security:browser-ui`.

The scenarios in `frontend/e2e/operator-guide/` use the production components,
simulated services and local copies of Milady Maker images 0–2. No installed
app, wallet, network provider or live order is needed. When a screen changes,
update its scenario and the matching [guide step](../project/02-public-alpha-starter-guide.md),
inspect the regenerated images and run `yarn check:docs`.

## Ad-Hoc Web-Hosted Deploy

```sh
cp .env.deploy.example .env.deploy
docker compose --env-file .env.deploy -f docker-compose.deploy.yml up --build -d
```

Hosted deployment supports runtime hostname bindings for one or more explicitly
published collections, as well as legacy fixed-collection hosting. It can sit
behind an existing VPS reverse proxy, with an optional bundled Caddy
profile in the deploy compose. For the exact env contract, routing shape, and
manual admin model, see:

- `docs/deploy/01-web-hosted-read-only.md`

## Versioning

Starting with `0.1.3-alpha`, the public-alpha convention is
`0.<milestone>.<shipped-update>-alpha`, with no additional `.N` alpha counter.
Version selection is manual: increment the patch for shipped incremental
updates, including packaging fixes; increment the minor and reset the patch for
substantial milestones or breaking data, configuration, or API changes.
Ordinary development commits do not need a version bump or release tag.
Published versions and their artifacts are not replaced; a correction that
needs another download receives a new version. Earlier version names are retained.

The canonical project version lives in the root `package.json` `version` field.

When you bump the version, update it there first, then run:

```sh
yarn sync:version
yarn check:version
```

That propagates the root version into the places that require materialized
version fields:

- workspace `package.json` files
- `src-tauri/tauri.conf.json`
- `src-tauri/Cargo.toml`
- `src-tauri/Cargo.lock`
- `docs/backend/openapi.yaml`

Notes:

- The frontend build reads the app version directly from the root workspace
  version. There is no separate app-version deploy env override.
- Admin, the Userland chain header, and the About modal show the first seven
  characters of the checkout's `HEAD` beside the version, for example
  `v0.1.2-alpha.3 (abcdef0)`.
  Vite records the full commit
  when the frontend build or dev server starts. Admin builds require a Git
  checkout with a committed `HEAD`; web builds from source archives may omit it.
  Verify checkout/worktree resolution with
  `node --test scripts/build/frontend-build-metadata.test.mjs`; the same tests
  also run through the CI desktop gate `yarn test:desktop:admin-manifest`.
- Desktop release tags should match the root version with a leading `v`, for
  example root `0.1.3-alpha` -> shipped tag `v0.1.3-alpha`. Dry-run tags append
  `-test.N`, where `N` is a positive integer, to that exact tag. Those tags still
  publish public test artifacts; the new alpha convention does not change the
  signed-tag admission or publication-channel policy.
- Run `yarn sync:version` before building release artifacts or pushing a
  release tag so Tauri, Cargo, workspace manifests, and OpenAPI stay aligned.
- `yarn check:version` performs the same contract check without modifying any
  file. The release workflow runs this through its signed-tag admission gate.

## Changelog

The root [CHANGELOG.md](../../CHANGELOG.md) is the authoritative editable record
of notable changes for users, following Keep a Changelog 1.1.0. Curated coverage
starts with `0.1.3-alpha`, compared with the preceding published application
release, `v0.1.1-alpha.3`; internal version bumps and test tags are not separate
shipped-release baselines.

During development, accumulate noteworthy changes under `Unreleased`. Group
related commits by their observable effect under `Added`, `Changed`,
`Deprecated`, `Removed`, `Fixed`, or `Security`, including only categories with
entries. Include packaging-only releases and explain whether users with working
installations need the new download. Routine refactors, tests, and formatting
belong in Git history unless they change something users need to know.

Every changelog entry and release-summary bullet must be short and simple,
explaining only the value for someone using the app. State what users can do
or benefit from, and combine related changes into one concise feature entry.

For release preparation:

1. Move the accumulated notes into a newest-first section headed
   `## <version> - YYYY-MM-DD`, leaving a fresh `Unreleased` section. While the
   version has only preview tags, append `(pre-release)` after the date. Finalize
   the actual publication date and remove that marker for the official release.
2. Describe changes since the preceding published application release. Add
   prominent `Upgrade notes` for required operator actions, data loss, or
   configuration/API compatibility changes.
3. Include exactly one `### Release summary` in the version section, with a few
   short `- ` bullets covering the main user-visible changes. Keep them
   self-contained; Markdown line wrapping is allowed, nested lists are not.
   These bullets become the GitHub Release description.
4. Update the root version, run `yarn sync:version` and `yarn check:version`, and
   commit the synchronized version files with that version's changelog entry.
   Run `yarn check:docs` and check formatting before review.

The automated release workflow validates the dated version section and its
nonempty summary during signed-tag admission, before builds or signing. Assembly
exports only the summary bullets and a full `CHANGELOG.md` link pinned to the
signed tag's commit SHA. The notes file travels with the release-ready workflow
artifact into draft staging; it is not a downloadable release asset. Publication
checks that the staged and published bodies match that file. Detailed categories
and upgrade notes remain in the linked changelog; no generic upgrade prompt is
added. Test tags reuse the application-version summary with a test-build heading.

The [release signing runbook](../desktop/06-release-signing-runbook.md#release-tag-procedure)
owns signed tags and publication. Changelog preparation does not publish a
release or authorize replacing existing artifacts.

## Node Dependency Security Verification

Yarn dependency updates keep install scripts disabled and use the checked-in
30-day npm age gate. For dependency-update review and release verification, run
the hardened lockfile metadata check, local security patch tests, and advisory
audit at every severity:

```sh
yarn security:yarn:verify-lockfile
yarn security:yarn:audit
yarn security:yarn:verify
```

- `yarn security:yarn:verify-lockfile` runs `yarn install` with immutable,
  refresh-lockfile, check-resolutions, and skip-build flags. It keeps the final
  lockfile fixed while forcing Yarn to validate package metadata and resolution
  coherence against the registry.
- `yarn security:yarn:audit` runs the npm advisory audit across all workspaces
  and transitive dependencies, including low-severity issues. Deprecation notices
  are separate from vulnerability findings.
- `yarn security:yarn:test-patches` tests the actual patched dependency used by
  the Svelte build plugin, glob cancellation, minimatch expansion limits, and
  compatibility of the security overrides with ESLint and Testcontainers' Archiver.
  The exact deepmerge advisory exclusion in `.yarnrc.yml`
  is justified by that regression test and its committed Yarn patch; it does not
  exclude other packages or advisories.
- `yarn security:yarn:verify` runs these checks in sequence and is the default
  local command before committing broad Node/Yarn lockfile updates.
- `.github/workflows/dependency-security-check.yml` runs these checks for
  dependency-touching pull requests and `main` pushes. The release workflow also
  gates tag builds on the same checks.
- CI runs `yarn install --immutable --mode=skip-build` before these aliases,
  because GitHub's fresh checkout cannot run package scripts until Yarn has
  created the project install state.

## Cargo Dependency Age Gate

Rust dependency updates use a best-effort age gate to mirror Yarn's minimum-age
policy without running a custom crates.io mirror.

```sh
yarn cargo:update-aged --dry-run
yarn cargo:update-aged
yarn cargo:age-gate
```

- `yarn cargo:update-aged` reads `src-tauri/Cargo.lock`, queries crates.io, and
  steers each locked crates.io package toward the newest non-yanked,
  Cargo-caret-compatible version that is at least the configured age.
- `yarn cargo:age-gate` is read-only and checks every independent Cargo root in
  `scripts/build/cargo-projects.mjs`: desktop, native secret prompt, sensitive
  process, runtime authority and runtime identity. Their lockfiles are tracked;
  a missing lockfile fails admission. Shared crate versions are checked once,
  after conflicting locked checksums have been rejected.
- The age gate prints one line per checked package version with the completed
  count, selected total, percentage, and admission result. Fresh-version
  exceptions and violations include their details on that same line; the final
  summary does not repeat individual packages. A failed metadata request prints
  its package and error before stopping the check.
- `config/cargo-age-gate.json` owns the minimum age and explicit fresh-version
  exceptions for urgent security or release-readiness cases.
- Use `--package <name>` or `--package <name@version>` to scope either command
  to one package while investigating an alert.
- Use `--manifest-path src-tauri/sidecars/artgod-secret-prompt/Cargo.toml` to
  admit or promote that independent root. An explicit manifest or lockfile
  selection derives its adjacent counterpart; mismatched roots are rejected.
- Exact version requirements can prevent individual updates of coupled crates.
  Use Cargo's supported multi-package update to unlock that group together and
  pin its root to a reviewed eligible version. Run the age gate afterward:
  Cargo can also reselect transitive versions that need an aged update.
- Both commands use the shared registry reader's streamed sparse-index metadata,
  including publication timestamps and checksums. The age gate uses up to eight
  workers and verifies each locked version's checksum against `Cargo.lock`.
  [crates.io permits concurrent sparse-index reads](https://crates.io/data-access#crate-index).
  Missing publication timestamps or a selected version absent from the index
  use the crates.io API as a fallback. Those API requests share one sequential
  queue with a one-second interval after every response, including failures,
  following the [API access policy](https://crates.io/data-access#api).
  Malformed metadata, checksum conflicts, and unavailable metadata fail admission;
  an exception cannot bypass those checks. A metadata read error stops scheduling
  new work and drains requests already in flight before returning the error.
- Maintained Cargo commands use `--locked`. Tauri entry points share
  `scripts/build/build-tauri.mjs` for builds and development. It preserves Tauri
  flags such as no-bundle `--debug` and appends `--locked` to Cargo arguments.
  Development application arguments stay after their second `--` separator;
  `yarn dev:desktop:pruned -- --features <feature> -- <app-args>` keeps those boundaries.
  Run standalone invocations through `yarn node` to load the locked dependencies.
  The Linux bundle
  wrapper retains its additional pinned packaging-input controls.
- If crates.io metadata is rate-limited, `yarn cargo:age-gate --sparse-index
  "$CARGO_SPARSE_INDEX"` checks an existing official Cargo sparse-index cache.
  Set that variable to the registry directory containing `.cache` under your
  Cargo home. Its configuration must name the official crates.io download and API
  endpoints. Use the official index previously populated by Cargo; the caller
  selects and trusts this local provenance. Checksums bind crate content, not the
  cached publication timestamp. The offline check requires each locked crate's
  checksum and valid immutable publication time; missing or mismatched records
  fail closed. It uses
  the same age policy and dated exceptions, and does not refresh advisory or yank
  status. The default checks all five maintained roots. Use `--lockfile` only
  when intentionally limiting a diagnostic to one root.
- Run `node --test scripts/security/cargo-age-gate.test.mjs
  scripts/security/cargo-age-gate-utils.test.mjs` for registry transport, progress
  and offline-cache policy regressions.
- CI runs `yarn install --immutable --mode=skip-build` before this alias for
  the same fresh-checkout package-script install-state reason.

## Development Browser Identity

Default desktop launches share the installed application data and use
`https://artgod.localhost:42710` for new identities. To isolate a developer's
browser identity, set the suffix on a debug or local-observability launch.

```sh
ARTGOD_DEV_USERLAND_SUFFIX=qa yarn dev:composition:observability
```

This selects `https://artgod-qa.localhost:42710` and stores its own CA, keys and
enrollment history under `security/userland-qa` in application data. Use 1–56
lowercase ASCII letters, digits or internal hyphens. Select the same suffix
on subsequent launches. Remove the development issuer in Admin before
discarding its data. Omit the variable to return to the standard identity.
Production release builds ignore the variable. The setting only separates
browser identities. It does not change wallets, jobs, databases or ports.
Stop the other composition before using the same data and listeners.

## Build Input Controls And Remaining Gaps

The dependency policy applies to build tools and their nested downloads as well
as application libraries. Routine upgrades require an explicit reviewed change
to an exact version/revision, digest, and publication date after at least 30
days. A moving tag, automatic latest-version selection, or a newly rebuilt
artifact from an old commit does not satisfy that policy. Existing version-specific
Yarn/Cargo security exceptions remain separate from the packaging-input gate.

`config/tauri-linux-bundler-tools.json` owns the six Tauri tools for the maintained
Linux x64 AppImage/`.deb` command:

| Input                                               | Retained reference                                | Publication evidence                                           |
| --------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------- |
| AppRun                                              | Tauri `apprun-old`, asset `274691722`             | July 2025 release/asset                                        |
| linuxdeploy                                         | Tauri `linuxdeploy`, asset `182515537`            | July 2024 asset; the release tag is older                      |
| GTK plugin                                          | Commit `b5eb8d05b4c0ed40107fe2158c5d8527f94568ef` | January 2024 commit                                            |
| GStreamer plugin                                    | Commit `2a2e67491c32995a3f279ad0ecbe77abd512b42a` | March 2024 commit                                              |
| AppImage plugin, including its bundled appimagetool | Release `1-alpha-20250213-1`, asset `228937581`   | February 2025 release/asset                                    |
| Embedded AppImage runtime                           | Release `20251108`, asset `326011592`             | December 2025 upload; the tag name is not its publication date |

The manifest owns exact hashes, sizes, and timestamps. Cached bytes are
rechecked on every build and can be reused offline. New downloads must also
match the selected release asset or script commit metadata. Known binary release
revisions must match the release metadata; the Tauri mirror's repository commit
is not treated as the source revision of its uploaded binaries. GitHub does not
mark these releases immutable; upstream deletion can still break availability.
Preparation fails without fetching a replacement. Guaranteed retention would
require a separately controlled archive of the reviewed bytes.

`config/desktop-runtime-inputs.json` owns reviewed Node/NATS archive hashes,
sizes and publication evidence for every concrete desktop target. Node pins
must match canonical `package.json` `engines.node`; NATS version changes
require a manifest update and cannot bypass review through
`DESKTOP_NATS_VERSION`. Admission enforces 30 days before inspecting caches, except for exact, expiring
security entries in the manifest's `freshVersionExceptions` list. Those exceptions
waive age only; checksum, size, target and publication checks remain required.
Every cached archive is rehashed; staging freshly extracts only the declared
executable and recreates macOS universal assemblies. Extracted/assembled caches
from earlier builds are ignored.

For Node, reviewed publication evidence is the official release page and its
checksum block, the release-index date, and each archive's HTTP modification
timestamp. The gate conservatively uses the later of the release day's end and
that timestamp. New downloads must match the release index and pinned archive
metadata. For NATS, fixed GitHub asset IDs must retain their release membership,
size and publication/upload timestamps. Sizes and SHA-256 pins remain mandatory
even when upstream metadata matches. Both owners reuse the packaging helper's
bounded download and atomic cache publication behavior; verified archives work
offline. Docker reproduction uses the same Node acquisition owner.

To promote either runtime, review the official checksum and publication
evidence, update all six target records in the manifest, and update
`engines.node` for Node. Run `yarn test:desktop:runtime-packaging` and the
maintained platform bundle checks. This is repository-owned artifact admission;
HTTPS publication metadata is not an independently archived first-publication
record, and the build does not verify upstream checksum signatures.

The October 2026 source audit found these remaining gaps. They are open; the
packaging/runtime pins do not establish complete supply-chain lockdown.

| Surface                                                        | Remaining gap                                                                                                                                                                                                                                                                        | Required control                                                                                                                                                        |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub runner environment in `.github/workflows/*.yml`         | `ubuntu-latest`, `macos-latest`, and `windows-latest` move. Even a named OS runner image such as `ubuntu-22.04` receives image/tool updates outside ArtGod's age gate.                                                                                                               | A controlled, versioned runner image/tool inventory with reviewed promotion. An OS label alone is insufficient.                                                         |
| Linux CI and `scripts/build/reproduce-linux-release-docker.sh` | `apt-get update` plus unversioned package installs consumes the current repositories and dependency closure.                                                                                                                                                                         | Reviewed repository snapshots and exact package/closure versions, including build and verification tools.                                                               |
| Rust bootstrap                                                 | The commit-pinned `dtolnay/rust-toolchain` Action conditionally executes current `sh.rustup.rs` or `win.rustup.rs` when rustup is absent. The Docker helper always pipes the current installer into `sh`. Existing runner rustup is inherited from the moving runner image.          | Pin and verify the installer/manager and full toolchain artifacts, with publication-age controls.                                                                       |
| CI Node bootstrap                                              | The pinned `actions/setup-node` Action selects an exact Node version but its download/extraction path has no repository-owned binary digest or publication-age check.                                                                                                                | Pin the consumed Node distribution bytes and age, including cache and fallback paths.                                                                                   |
| Docker development and deployment                              | Compose uses `latest` and minor tags such as `nats:2.10` and `caddy:2.10`. Exact-looking tags in Compose and `Dockerfile.deploy` also lack image digests. Dedicated release reproduction pins its reviewed Ubuntu/bootstrap image digests.                                           | Approved image digests, publication evidence, and controlled age-qualified updates.                                                                                     |
| Yarn/Corepack bootstrap in `package.json` and CI               | `yarn@4.12.0` pins the version, but `packageManager` has no repository-owned distribution hash. Corepack and other machine tools come from the host/runner environment.                                                                                                              | Pin distribution integrity and the tool-provisioning inputs alongside versions.                                                                                         |
| Packaging entry points                                         | Raw `yarn tauri build` can bypass the maintained Linux packaging-input gate.                                                                                                                                                                                                         | Use `yarn build:desktop:linux-bundle` for the supported Linux bundle lane; further direct-entry enforcement remains open.                                               |
| Upgrade timing beyond libraries                                | External Actions use full commit SHAs, but Action upgrades, runner tools, container images, and OS packages have no shared enforced publication-age admission gate.                                                                                                                  | Extend reviewed age-qualified promotion to each input owner. Keep existing exact-version security exceptions explicit.                                                  |
| Source script age evidence                                     | The packaging gate uses GitHub's committer timestamp for the two source scripts. That timestamp does not independently establish when the revision first became publicly available.                                                                                                  | Require trusted publication or first-observation evidence when promoting a new source revision; a commit timestamp alone is insufficient for complete timing assurance. |
| Windows source bundles (official releases are deferred)        | The pinned Tauri bundler's WebView bootstrapper/offline-installer paths use moving Microsoft redirect URLs and accept an existing cached installer without checking an ArtGod-owned digest. Its NSIS/plugin downloads have fixed versions but use SHA-1 and have no ArtGod age gate. | Pin and verify Windows packaging inputs and a fixed WebView runtime before qualifying that lane under the same policy.                                                  |
| Browser test provisioning                                      | The locked Playwright package selects browser revisions, but its browser-archive downloader checks response length and an installation marker without an ArtGod-owned archive digest. Browser binaries are separate from the Yarn-verified package.                                  | Pin browser archive integrity/publication evidence and control browser provisioning alongside the test framework.                                                       |

The desktop workflows' JavaScript Actions now use their reviewed Node 24
generation at full commit SHAs. The October 29 review admits `setup-node` 7.1.0
(October 8), `upload-artifact` 7.0.2 and `download-artifact` 8.0.2 (October 7)
as exact fresh security inputs. Their runtime generation replaces the older
Node 20 Actions; setup-node's automatic package-manager cache is disabled so
the explicit Yarn cache remains authoritative. Checkout 7.0.1, cache 5.1.0,
attest-build-provenance 4.2.2 and action-gh-release 3.0.3 were already 30 days
old. Direct references and the attestation Action's nested references use full
SHAs. There is no automated Action publication-age gate; this admission does
not cover future upgrades, runner-provided Node patch versions or external
tool downloads.

## Native SQLite Security Admission

The desktop binding is `better-sqlite3` 12.11.1 with SQLite 3.53.2. It includes
the [FTS5 memory-safety fixes](https://sqlite.org/cves.html) for CVE-2026-11822
and CVE-2026-11824. Those issues require arbitrary SQL with defensive mode
disabled; the update removes the affected native code regardless of that
configuration.

Both the workspace native check and each staged desktop runtime execute
`sqlite_version()` and require the fixed version or newer. The check is owned
by `scripts/build/sqlite-runtime-security.mjs`, so an old cached native binding
cannot pass solely because its npm package metadata changed. The maintained
runtime-packaging suite also tests rejection of a pre-fix staged library.

## GLib Advisory Exception

On 2026-09-13, the project owner accepted the risk of
[RUSTSEC-2024-0429 / GHSA-wrw7-89jp-8q8g](https://rustsec.org/advisories/RUSTSEC-2024-0429.html)
for [Dependabot alert #75](https://github.com/d347h-eth/artgod/security/dependabot/75).
The desktop keeps the original, unpatched `glib` 0.18.5 from crates.io. Tauri's
GTK3 dependency chain requires the 0.18 series; the published fix starts at 0.20.

Source review found no callers of `Variant::array_iter_str` or `VariantStrIter`
in ArtGod or its resolved Linux Rust dependencies outside GLib's implementation,
documentation, and tests. This is bounded source evidence, not proof of
unreachability. [Tauri's audit configuration](https://github.com/tauri-apps/tauri/blob/dev/.cargo/audit.toml)
also ignores this advisory.

This exception accepts the affected dependency; it does not claim a fix or
disable other security checks. Reassess it when desktop dependencies change,
the affected iterator gains a caller, or new exposure evidence appears.

## Rust Security Patches

Wallet validation now uses `k256` 0.14 directly, including the fixed
`crypto-bigint` 0.7 arithmetic. Keystore compatibility, scalar rejection and
known Ethereum address vectors are covered by the wallet tests. The optional
`alloy-primitives/k256` feature still resolves legacy `crypto-bigint` 0.5.5 in
the lockfile, but it is absent from the compiled graph, including all targets.
Do not enable that optional feature without resolving
[RUSTSEC-2026-0387](https://rustsec.org/advisories/RUSTSEC-2026-0387.html).

Run `yarn cargo:crypto-check` to enforce the `crypto-bigint >= 0.7.6` fixed
floor and the `aes/zeroize` feature. The check uses `cargo tree --locked
--target all` for each maintained Cargo root, with both default and all root
features, including build and development dependencies. It also checks each
native desktop target separately so features combined across platforms cannot
hide a missing AES feature on one platform. It examines enabled edges;
lockfile entries and `cargo metadata` resolution edges alone include
inactive optional dependencies. CI runs this guard for dependency changes and
before release builds. Use `--offline` after fetching the locked dependencies
for every target.

The wallet owns plaintext in zeroizing heap buffers; the bounded V3 reader
checks document shape and KDF resource budgets before derivation and uses
constant-time MAC comparison. See the
[wallet cryptography requirements](../desktop/03-wallet-keystore-and-bot-unlock.md#cryptography-requirements)
and [vendored patch record](../../src-tauri/vendor/eth-keystore/ARTGOD-PATCH.md)
for the accepted file limits and the remaining unwiped scrypt working buffers.

After the documented native build prerequisites are available, run:

```sh
yarn build:desktop-sidecars --profile debug
yarn test:desktop:wallet-crypto
yarn cargo:crypto-check
```

The wallet command runs the vendored reader tests and the desktop wallet
suite. It covers public scrypt/PBKDF2 fixtures, scalar boundaries, malformed
and oversized documents, resource limits, wrong passphrases, tampered MACs,
wallet identity binding, protected allocation ownership and export formatting.
The guard's own regression tests run in `yarn test:desktop:release-inputs`.

The older `block-buffer` 0.10.4 used by keystore hashing has a separate cursor
field. It does not use the inline cursor described by
[GHSA-qwgh-2vcv-g2f7](https://github.com/RustCrypto/utils/security/advisories/GHSA-qwgh-2vcv-g2f7).
The consuming regression catches a compression callback panic, then checks
cursor safety and subsequent block contents. The newer 0.12 branch is updated
to 0.12.1. This is a version-specific source assessment, not a general advisory
ignore. Unmaintained transitive crates such as `derivative`, `paste`,
`proc-macro-error` and `unic-*` remain maintenance warnings without patched
compatible releases.

## Local Infrastructure

Start local infra with NATS and JetStream:

```sh
docker compose up -d
```

Start the optional observability stack with Grafana, Loki, Alloy, Prometheus,
Tempo, and Pyroscope:

```sh
yarn observability:up
```

Use `yarn observability:stop` to stop those containers and
`yarn observability:down` to remove only those observability service containers.
Both preserve collector volumes. These shortcuts use the stable Compose
project `artgod-observability`, separate from the app's NATS project; switching
checkouts no longer creates another stack. Running `up` from another checkout
updates that project's configuration mounts to the invoking checkout. Use one
checkout as its regular home. Existing projects named after old worktrees are
independent; stop them before starting a stack on the same ports.

On a fresh Grafana volume, open `http://127.0.0.1:42735` with `admin` / `admin`.
All published collector ports bind to numeric IPv4 loopback. Grafana and
Prometheus retain host networking so Prometheus can scrape desktop exporters
bound to `127.0.0.1`. This requires Docker Engine on Linux, or Linux containers
on Docker Desktop 4.34+ with host networking enabled; it does not support a
remote Docker host. See [Docker host networking](https://docs.docker.com/engine/network/drivers/host/).

Override conflicting collector ports and select the app's existing log directory:

```sh
yarn observability:up --port grafana=42755 --port prometheus=42834 --logs-dir "$HOME/.local/share/network.artgod.desktop/logs"
```

Repeat `--port NAME=PORT` for `grafana`, `prometheus`, `loki`, `tempo` (query
API), `otlp` (trace ingestion), or `pyroscope`. Container ports and Alloy's
internal Loki destination stay fixed; Grafana's data-source URLs follow the
host overrides automatically. Alloy's internal diagnostics port is not
published. If `otlp` or `pyroscope` changes, update the app's trace or profile
exporter URL to the printed URL, save and restart the affected runtimes. The
launcher does not modify app settings.

Match custom app metrics ports with repeatable `--metrics-port RUNTIME=PORT`:

```sh
yarn observability:up --port grafana=42755 --metrics-port bidding-bot=42754 --logs-dir "$HOME/.local/share/network.artgod.desktop/logs"
```

Runtime names come from `observability/prometheus/targets.json`. Each override
changes the collector's scrape target, so configure the matching exporter port
in the app separately. Missing directories, unknown names and invalid or
duplicate port assignments fail before Docker starts. Only the default
`tmp/logs` directory is created automatically; selected app logs are mounted
read-only. Alloy collects standalone and desktop backend logs, indexer and
trading logs, native app/lifecycle and supervisor logs, and NATS logs including
store preparation. Newly discovered files start at the end, intentionally
skipping existing contents to avoid large historical imports. Alloy periodically
checkpoints read positions in its named volume and resumes from those saved
positions for files already collected after a restart.

Save repeated options locally:

```sh
cp .env.observability.example .env.observability
# Edit the copied file, then use the ordinary shortcuts.
yarn observability:up
yarn observability:stop
```

`.env.observability` is ignored by Git. CLI arguments override shell environment
variables, then this file, then repository defaults. Relative paths resolve
from the invoking checkout, including paths in an explicit `--env-file PATH`;
`~/` is supported, but env-file values do not perform shell expansion. The
app's `.env` and ambient Compose file/project selections do not select this
stack. Use `--project-name NAME` consistently on all commands for an additional
isolated stack, with different ports. The shortcuts select the repository's
Compose file explicitly; arbitrary Compose override files are not loaded.

Inspect the resolved configuration without starting containers, or show help:

```sh
yarn observability:config --port grafana=42755
yarn observability:up --help
yarn observability:test
```

The configuration check prepares local mount inputs under `tmp/observability/`
and validates the log path. The tests need Node and Docker Compose, but do not
contact the Docker daemon. `up --pull never` uses only already cached images.

Verify log collection with real Alloy and Loki using disposable containers and
cached images:

```sh
yarn observability:test:logs
```

This check derives desktop filenames from their Rust owners and standalone
filenames from the dev launchers, then verifies that existing contents are
skipped, newly appended output is collected, and file rotation, labels,
timestamps and restart offsets work. It uses
separate ports and volumes; its evidence stays under `tmp/observability-log-test-*`.
It requires a local Docker daemon, host port access and cached `grafana/alloy`
and `grafana/loki` images matching `docker-compose.yml`.

After editing the Alloy configuration, restart that collector to load it:

```sh
docker compose --project-name artgod-observability --profile observability restart alloy
```

Use the configured project name if you selected another one.

Use the local launchers to produce runtime log files under `tmp/logs/*.log`:

```sh
./scripts/backend-dev.sh
./scripts/indexer-dev.sh
```

Run indexer runtimes as needed:

```sh
yarn workspace @artgod/indexer run dev:scheduler-worker
yarn workspace @artgod/indexer run dev:sync-worker
yarn workspace @artgod/indexer run dev:reorg-worker
yarn workspace @artgod/indexer run dev:domain-worker
yarn workspace @artgod/indexer run dev:bootstrap-worker
yarn workspace @artgod/indexer run dev:collection-extension-worker
yarn workspace @artgod/indexer run dev:offchain-ingest-worker
yarn workspace @artgod/indexer run dev:opensea-stream-worker
yarn workspace @artgod/indexer run dev:opensea-bootstrap-worker
yarn workspace @artgod/indexer run dev:opensea-reconcile-worker
yarn workspace @artgod/indexer run dev:opensea-reconcile-scheduler-worker
yarn workspace @artgod/indexer run dev:dead-letter-worker
```

## Configuration

Create env files:

```sh
yarn config:check
cp .env.example .env
cp .env.test.example .env.test
```

`.env.example`, `.env.deploy.example`,
`shared/config/generated-settings-defaults.ts`, and
`frontend/src/lib/e2e/generated-desktop-admin-config.ts` are generated from
`config/settings.manifest.toml`.
`shared/config/generated-settings-validation-rules.ts` is generated from
`config/settings-validation-rules.json`. Edit the owning source first, then run
`yarn config:generate` and commit the source plus every generated file together.
See `docs/desktop/04-settings-manifest-process.md` for the full process.

The generated `.env.example` is the local web/indexer development baseline.
Keep deploy-only and desktop-only values such as `INTERNAL_BACKEND_ORIGIN` and
`USERLAND_UI_DIST_DIR` blank there unless local dev is intentionally serving a
built static userland bundle. Hosted Docker deploy values belong in generated
`.env.deploy.example`; desktop runtime values come from manifest desktop
defaults and Admin-rendered app-data env.

Required core env:

```sh
ARTGOD_DB_PATH=database/sqlite/main/db
BACKEND_HOST=127.0.0.1
RPC_URL_LIST=[{"url":"http://127.0.0.1:42721","weight":1}]
WETH_ADDRESS=0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2
SEAPORT_CONDUIT_CONTROLLER=0x00000000f9490004c11cef243f5400493c00ad63
```

Useful optional env groups:

- Backend HTTP/security: `BACKEND_HOST`, `BACKEND_ALLOWED_HOSTS`,
  `BACKEND_ALLOWED_ORIGINS`, `BACKEND_CSRF_COOKIE_SECURE`,
  `PUBLIC_BACKEND_ORIGIN`.
- Block explorer links: `BLOCK_EXPLORER_BASE_URL`,
  `BLOCK_EXPLORER_*_PATH_TEMPLATE`.
- Backend query cache: `BACKEND_QUERY_CACHE_PROVIDER`,
  `BACKEND_PUBLIC_COLLECTION_*`, `BACKEND_QUERY_CACHE_TOKEN_PREVIEW_*`.
- Observability signal-store endpoints: `OBSERVABILITY_OTLP_HTTP_URL`,
  `OBSERVABILITY_PYROSCOPE_URL`.
- Backend observability: `BACKEND_METRICS_*`, `BACKEND_APM_*`.
- RPC endpoint pools and resilience: `RPC_URL_LIST`,
  `RPC_BACKFILL_URL_LIST`, `RPC_HTTP_REQUEST_TIMEOUT_MS`, `RPC_RETRY_*`,
  `RPC_RATE_LIMIT_*`, `RPC_CIRCUIT_BREAKER_*`.
- Metadata and bootstrap media tuning: `METADATA_REFRESH_RANGE_CHUNK_SIZE`,
  `BOOTSTRAP_METADATA_*`, `BOOTSTRAP_IMAGE_CACHE_*`.
- IPFS/media cache and HTTP fetch resilience: `COMMON_IPFS_GATEWAY_ORIGIN`,
  `COMMON_MEDIA_CACHE_DIR`, `COMMON_HTTP_FETCH_*`.
- Offchain storage: `OFFCHAIN_PERSIST_RAW_OBSERVATIONS`.
- Debug payload storage: `PERSIST_RAW_DEBUG_PAYLOADS`.
- OpenSea integration: `OPENSEA_INTEGRATION_MODE`, `OPENSEA_API_KEY`.
- Trading bot OpenSea lanes: `OPENSEA_STREAM_SECRET_KEY`,
  `OPENSEA_BIDDING_SECRET_KEY`, `OPENSEA_SNAPSHOT_SECRET_KEY`.
- Trading bot command reconciliation and bid-book freshness/live refresh:
  `BIDDING_COMMAND_*`, `BIDDING_BID_BOOK_*`,
  `BIDDING_RUNTIME_HEARTBEAT_*`.
- Trading bot transaction policy: `BIDDING_TX_MIN_PRIORITY_FEE_GWEI`,
  `BIDDING_TX_FEE_HISTORY_*`, `BIDDING_TX_BASE_FEE_MULTIPLIER`,
  `BIDDING_TX_MAX_FEE_GWEI`, `BIDDING_TX_PENDING_NONCE_POLICY`.
- Indexer metrics: `INDEXER_METRICS_ENABLED`, `INDEXER_METRICS_HOST`,
  `INDEXER_METRICS_PORT_*`.
- Indexer APM: `INDEXER_APM_ENABLED`, `INDEXER_APM_*`.

See `config/settings.manifest.toml`, the generated `.env.example`, generated
`.env.deploy.example`, `shared/config/generated-settings-defaults.ts`,
`docs/desktop/04-settings-manifest-process.md`, and
`docs/indexer/01-config-and-env.md` for full definitions.

`BACKEND_QUERY_CACHE_PROVIDER=memory` enables a lightweight in-memory cache for
expensive backend read queries. The current cached paths are:

- the default collection browser request for the public collection page
  (`listed`, first page, no filters)
- eligible snapshot requests for the token preview modal, keyed by source,
  preference, and token-local variant, with stale-while-revalidate warmup from
  the default collection page

Request-time live media is never eligible for backend preview caching or
frontend adjacent-token prefetch.

Leave it `disabled` for local/admin setups unless you explicitly want that
behavior.

## Desktop Runtime Configuration

Desktop runtime configuration is managed from the native Admin UI `config`
section. The Rust app embeds `config/settings.manifest.toml` as the Admin config
schema/default source, stores only operator overrides in a versioned app-data
JSON file, and renders the runtime `.env` from effective manifest defaults plus
overrides only after the operator chooses defaults, saves configuration, or
launches from saved configuration. Rust supplies validated settings directly to
installed children. The generated file is a private copy, never a startup input.

Executable resources are not configurable through Admin. Desktop Node, NATS,
runtime artifacts, and their isolated package-local dependencies always come
from the staged Tauri `runtime` resources built by
`yarn build:desktop-runtime-resources`.

A stale `.env` without `settings.json` is treated as an inactive legacy file:
Admin can show that it exists, but the supervisor will not boot from it.

On first launch, Admin can populate an empty `RPC_URL_LIST` automatically by
benchmarking the embedded Chainlist Ethereum HTTP RPC payload. The config form
also exposes manual Chainlist benchmark actions and a tracking-policy selector
before the generated endpoint list is saved.

Rendered desktop runtime env file:

- Linux: `~/.local/share/network.artgod.desktop/config/.env`
- macOS: `~/Library/Application Support/network.artgod.desktop/config/.env`
- Windows: `%APPDATA%\\network.artgod.desktop\\config\\.env`

Versioned Admin settings file:

- Linux: `~/.local/share/network.artgod.desktop/config/settings.json`
- macOS: `~/Library/Application Support/network.artgod.desktop/config/settings.json`
- Windows: `%APPDATA%\\network.artgod.desktop\\config\\settings.json`

Desktop-first path defaults:

- `ARTGOD_DB_PATH=sqlite/main/db`, resolved relative to app-data dir unless
  absolute.
- Desktop serves only the bundled `frontend/userland` directory. If an older
  installation saved another `USERLAND_UI_DIST_DIR`, save Config again to clear
  the override before launching.
- `OPENSEA_INTEGRATION_MODE=auto`, so OpenSea workers start only when
  `OPENSEA_API_KEY` is configured.

## Desktop Release Builds

Desktop release artifacts are built publicly in GitHub Actions.

- Main release workflow: `.github/workflows/tauri-release.yml`
- Reproducibility workflow: `.github/workflows/tauri-repro-check.yml`, unsigned
  Linux parity, temporarily disabled while byte-for-byte reproducible builds are
  deferred. Both tag-triggered and manual runs skip the parity job.
- Trigger: push a GitHub-verified OpenPGP annotated tag that exactly matches
  `v<root-package-version>` or appends the dry-run suffix `-test.N`, where `N`
  is a positive integer.
- Targets: Linux x64 and one macOS Universal 2 app distributed in a DMG.
  Required Apple silicon and Intel gates run the same mounted DMG; exact runner
  contracts live in `docs/desktop/01-tauri-build-and-runtime.md`. Windows
  release packaging remains deferred for the public alpha; Windows source
  builds are still supported.
- Outputs: signed release bundles, `SHA256SUMS.txt`, `SHA256SUMS.txt.asc`, the
  public release key, Linux detached signatures, and GitHub build provenance
  attestation.

Keep the release tag aligned with the root `package.json` version as described
in `Versioning` above.

For all desktop release details, signing/notarization setup, required secrets,
verification commands, and CI flow, see:

- `docs/desktop/01-tauri-build-and-runtime.md`
- `docs/desktop/05-linux-gpg-release-signing.md`
- `docs/desktop/06-release-signing-runbook.md`

For the current hosted Docker deployment shape, public reads, local-only writes,
external shared proxy, and optional bundled Caddy, see:

- `docs/deploy/01-web-hosted-read-only.md`

## VSCode

Yarn PnP SDK setup:

```sh
yarn dlx @yarnpkg/sdks vscode
```

## Common Commands

```sh
# Start backend, indexer launcher, and frontend dev server.
yarn dev

# Build staged desktop resources and start the desktop dev shell.
yarn dev:composition:observability

# Build the release-like no-bundle desktop executable for local QA.
yarn build:desktop:no-bundle

# Build the separate local desktop with existing metrics/APM available.
yarn build:desktop:local

# Verify installed desktop listener config/argv and the staged NATS socket.
yarn test:desktop:listener-boundaries
yarn check:desktop-runtime-resources

# Start only the backend workspace dev server.
yarn workspace @artgod/backend run dev

# Start only the backend workspace dev server with a local observability log file.
./scripts/backend-dev.sh

# Start only the frontend workspace dev server.
yarn workspace @artgod/frontend run dev

# Start only the indexer workspace dev entrypoint.
yarn workspace @artgod/indexer run dev

# Inspect a JetStream queue backlog without consuming or acknowledging messages.
yarn workspace @artgod/indexer run inspect:queue -- --queue order-updates-by-maker --limit 10000

# Validate runtime registry consistency across build maps, supervisor mappings, dev launchers, and observability mappings.
yarn check:runtime-registry

# Remove all generated build artifacts and caches for broad recovery.
yarn clean:build
```

## SQLite storage recovery verification

The desktop supervisor runs logical market-data recovery before database writers
and offers a separate best-effort startup compaction stage. `yarn dev` runs the
logical preflight too. If starting backend/indexer separately, stop all clients
first and run `yarn storage:recover` with the intended `ARTGOD_DB_PATH`; this is
a mutating maintenance command, not a read-only inspection tool. For Docker, use
the [manual deployment procedure](../deploy/01-web-hosted-read-only.md#sqlite-storage-upgrade).

Maintained synthetic and copy-only verification:

```sh
mkdir -p tmp/tooling
export TMPDIR="$PWD/tmp/tooling"
export SQLITE_TMPDIR="$TMPDIR"

# Staged resources must already have been prepared through the normal build.
yarn test:sqlite:recovery-runtime

# Compiled installed artifact with existing project-local dependencies, without
# claiming staged or packaged coverage. Native bootstrap remains mandatory.
yarn test:sqlite:recovery-runtime \
  --artifact indexer/dist-desktop/sqlite-market-data-maintenance.mjs \
  --node "$ARTGOD_TEST_NODE_BINARY"

# Explicit disposable COPY only; originals and any WAL must first be copied
# together while quiescent. No command here chooses a real app-data path.
yarn node --import tsx indexer/scripts/verify-sqlite-market-data-recovery.ts \
  tmp/sqlite-storage-qa/copy/db --mutate-copy --skip-read-baseline --compact \
  --chain-id 1 --weth-address 0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2 \
  --runtime-root src-tauri/resources/runtime

# EXPLAIN the actual current collection read-model statements without running them.
yarn node --import tsx indexer/scripts/profile-collection-storage.ts \
  tmp/sqlite-storage-qa/copy/db 1 --copied-db --plan-only \
  --chain-id 1 --weth-address 0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2

# Listing-history UI coverage is separate from runtime lifecycle coverage.
yarn test:listings:history
```

The CLI examples explicitly select Ethereum mainnet and collection ID 1.
Supply the chain, WETH address and collection appropriate to your copy. These
inputs are required; neither script derives market configuration from environment
settings or database contents. The verifier's chain selects read measurements,
not the scope of recovery: recovery and preservation checks still cover the whole copy.

For `--runtime-root`, place each copied database and its WAL in a dedicated
directory below `tmp/sqlite-storage-qa/`. Use independent regular files.
Both bundled checks build the native SQLite guard with locked, offline Cargo.
The guard supplies a private startup frame and holds the maintenance process
open while the verifier runs. No wallet or trust enrollment is involved.

The runtime harness creates only synthetic data under `tmp/sqlite-storage-qa/`.
It kills its own fixture writer to leave a committed WAL, interrupts bundled
recovery after a committed batch, then verifies resume and a second successful
retry. The copy verifier fingerprints all protected tables row-by-row before
and after recovery, checks `quick_check`, records allocation/reclamation and
times collection reads. `quick_check` is not a full index/UNIQUE consistency
proof. The optional source mode omits `--runtime-root`; it is not a substitute
for bundled Node/native-dependency coverage.

Use `--skip-read-baseline` for legacy-scale copies: an expensive synchronous
baseline query cannot be stopped by an in-process JavaScript timer. Run the
separate profiler under an external time budget when actual execution is needed.
Keep original data untouched and account for copies, WALs, VACUUM scratch space
and build/dependency storage before starting. No harness deletes retained
fixtures. See [measured results](04-sqlite-wal-activities-storage-investigation.md#recovery-benchmarks)
and [remaining release checks](03-sqlite-storage-and-recovery.md#6-verification-and-remaining-work).

## NATS startup recovery regression harness

```sh
yarn test:nats:recovery
```

This maintained harness builds the native desktop executable, invokes its
preparation child without opening Tauri, and uses the staged pinned NATS binary.
Prepare runtime resources with `yarn build:desktop-runtime-resources` first if
that binary is absent. All stores, logs and evidence remain in a new directory
under `tmp/nats-startup-recovery/`; existing application data is never loaded.

Coverage includes legacy age-policy migration before restore, an unmigrated
expiry control, actual delivery after restart, refusal of an active listener,
acknowledged leftovers mixed with pending/in-flight/unowned work, physical block
reclamation, idempotence, and a full healthy queue that must fail without loss.
The mixed store combines real acknowledged consumer state with earlier message
blocks in a new synthetic directory. It recreates the observed retained-state
invariant, not the original defect's unknown trigger. The age-expiry test uses a
short limit and real offline time instead of waiting a day.

`yarn test:runtime:recovery` separately renders the production Admin recovery,
Stop, failure/retry, and readiness journeys through the maintained Playwright
harness. It uses a synthetic bridge, so it does not establish native WebView or
packaged end-to-end coverage. Cross-platform metadata replacement and packaged
Stop/retry still need native QA; current local integration evidence is Linux.

The recovery harness also intercepts a real browser readiness fetch to verify
saved exception/origin/request context through failure, Stop and a successful
retry. It attaches the collected JSON diagnostics to the Playwright results;
the file sink and native status/CORS comparison are verified separately by
Rust tests with disposable loopback HTTP fixtures. Packaged AppImage/WebKit
reproduction remains an affected-machine check. See
[Admin readiness diagnostics](../desktop/01-tauri-build-and-runtime.md#admin-readiness-diagnostics)
for the saved record contract and collection procedure.
