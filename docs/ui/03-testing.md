# UI Testing

UI verification has four layers. Each owns a different kind of confidence; no
single layer replaces the others.

## Static and Unit Tests

Svelte/TypeScript checks cover component/type contracts and static accessibility
diagnostics. Unit tests exercise helper behavior, request mapping, and state
transitions without launching a browser; neither proves rendered accessibility.

```sh
yarn workspace @artgod/frontend check
yarn workspace @artgod/frontend test
```

Keep business behavior in shared components/helpers and test it there. A route
test should not copy pricing, media, filtering, pagination, or selection logic.

## Deterministic Playwright Harnesses

Dedicated fixture-backed routes under `/e2e-harness` render production
components with compact typed data. Collection bidding and Terraforms media use
`/e2e-harness/collection`, authorization uses `/e2e-harness/admin/bots`, and
bootstrap coverage uses `/e2e-harness/bootstrap-runs`, with late OpenSea setup
on `/e2e-harness/collections`. The harnesses do not run
OpenSea, the bidding bot, or depend on whichever rows happen to be in the
developer's SQLite database.

Vite development servers include fixture routes. Static Admin and Userland
builds stage the normal routes without `e2e-harness` under SvelteKit's output
directory and reject fixture modules in the build graph. The compiled
collection-view tests use client-side navigation to the actual application
page, with data supplied by Playwright.

The harness is appropriate for:

- bidding target gestures, drafts, panel state, tiers, price fields, and outgoing
  request shapes;
- public read-only guardrails;
- bootstrap probe states;
- live setup output framing, exact failed URLs, retained history, bounded
  scrolling and sandboxed metadata;
- token preview source/variant behavior;
- Terraforms media and Hypercastle interactions.

Current repository commands include:

```sh
yarn test:bidding:automation
yarn test:collection:views
yarn test:bidding:automation:public
yarn test:bidding:authorization
yarn test:runtime:recovery
yarn test:listings:history
yarn test:prices:history
yarn test:bootstrap:probe
yarn test:terraforms:media
yarn test:preview:traits
yarn test:terraforms:hypercastle
```

Use accessible roles and names first. Add a domain-named `data-testid` only when
repeated controls cannot be selected unambiguously. Avoid assertions against
volatile CSS internals unless geometry itself is the contract.

The [bootstrap regression cases](../indexer/11-testing.md#bootstrap-regression-cases)
map standard, shared-contract, partially minted, and late OpenSea setup flows
to their owning deterministic suites and optional manual fixtures.

### Collection views

`yarn test:collection:views` exercises collection-wide entry, all artwork
blocks, individual blocks, the scope controls above the section tabs, the scoped gallery,
trait bid review, rebuild controls and token detail at 1920 × 1080, 1267 × 712
and the Pixel 7 viewport. The Plane of Existence fixture uses the 111K mapper.
The grid refresh cases hold the query and image responses separately. They cover
rapid trait switches, retry, holder pagination, media failures and late Offers
polls. The public bidding suite covers a delayed collection-view switch on the
public root route.
Screenshots are written to `tmp/collection-views-playwright/`. To review local
artwork, set `ARTGOD_E2E_PLANE_MEDIA_DIR` to a directory containing `585.webp`,
`1880.webp`, `34273.webp` and the Film Clips still `31815.webp`. An optional
`34273.json` in that directory supplies the token’s full array of normalized
key/value pairs for the field layout check. Ordinary runs use offline fixtures.
To exercise the compiled Userland frontend, run
`yarn build:userland` followed by
`ARTGOD_E2E_BUILT_USERLAND=1 yarn test:collection:views`. Its screenshots go
to `tmp/collection-views-userland-playwright/`.

### Preview Traits

`yarn test:preview:traits` reuses the collection harness at desktop and narrow
touch viewports. It covers summary/page/hidden cycling, exact-page restoration
after reload, clamping across tokens, empty traits/templates, filtering with
unabridged values, muted link focus/hover, loading/retry, resize and preview scale.
It also follows an empty summary's `customize` link to the template editor anchor,
checks the example reference, and saves a template before reopening the preview.
It preserves screenshots and diagnostics for every run under
`tmp/preview-traits-playwright/`. Media and control geometry are checked across
the complete trait cycle; rendered screenshots still require visual review.
The 111K collection-view journey checks that structured tokens use the flat
preview controls and expose their projection tree on the detail page.

### Runtime Recovery

`yarn test:runtime:recovery` renders the production Admin shell and retained
standalone lifecycle drawer through typed synthetic runtime/configuration ports.
It covers manual/automatic start, attachment to recovery, extended checking,
service startup, API readiness, failure/timeout, Stop, cleanup, and retry at
768x1024 and 480x1024. Configuration, logs, and Userland controls use the same
production components. No existing application database or NATS store is opened.
The development-only route is `/e2e-harness/admin/runtime`; its dedicated Vite
server listens on loopback port 42707.

`yarn test:listings:history` uses the same isolated server, with its own
`listing-history.spec.ts`. It checks pinned listing timestamps, retained prices,
pagination, empty history and navigation to current asks. It does not launch infra.

Screenshots and failure diagnostics are preserved under
`tmp/runtime-recovery-playwright/`. The Rust recovery and supervisor test modules
exercise real synthetic child exits, timeout, cancellation, cleanup, controller
reaping, wire serialization, and bot gating; their retained fixtures live in
`tmp/recovery-native-tests/`. Run them with:

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked runtime::recovery::tests --lib
cargo test --manifest-path src-tauri/Cargo.toml --locked runtime::supervisor::tests --lib
```

These checks do not launch the packaged native Tauri WebView or simulate a large
real application store. Native rendered QA remains a separate release check.

### Bidding Scenario Ownership

`frontend/e2e/bidding-automation.spec.ts` covers the settled user interactions
across token browsers, token-offer scope, trait buckets, collection scope, token
detail, automation panel states, and price-tier management. The public spec
proves that offer reads remain visible while jobs, tiers, and mutation controls
do not.

The holder fixture at `/e2e-harness/collection/holders/[owner_ref]` reuses the
collection token-browser data and renders `HolderTokensView`. Tests for extra
targets cover delayed lookup during price edits and inventory
loading/failure/refresh through token browser, holder, token detail, and Offers
entry points.

The bidding fixture scenario is retained in browser session storage when
production links omit its test query parameter. Scope-reload checks hold
background bid-book reads until completion, so an API refresh cannot hide a
different initial fixture after reload. These routes remain development-only.

Important boundaries:

- token-card selection gestures must not hijack token-ID or price links;
- filtered/all/page/exact selection must produce distinct typed API intent;
- trait bucket filtering and bidding are separate actions;
- collection bid rows do not gain row-level placement actions;
- create, modify, activate, pause, archive, and double-confirm states are tested
  independently from the page that opened the panel;
- delta warnings appear while the field remains focused, preserve invalid typed
  text, show exact nearest values, and block saving until correction;
- delta reconciliation covers price-step boundaries, compatible defaults,
  resolved parent/percent tier prices, and manual recovery from an incompatible
  persisted tier;
- fixture amounts and assertion names use human-readable Ether; persistence/EVM
  conversion remains backend/trading coverage.

## Built Public Web Verification

`yarn test:public:web` builds the web artifact in `public_read_only` mode, then
runs Playwright against its adapter-node handler and the production backend with
a disposable SQLite/media fixture. Two prepared generic collections share token
IDs and have separate owners, media, activity and coverage; a third remains unpublished.
The maintained edge forwards API, health and cached-image paths and preserves
Host for page requests. No live collection, queue, bootstrap or marketplace is
required. The edge listens on loopback `42709`; other fixture listeners use
assigned ephemeral ports. An installed Playwright Chromium is required.

The suite covers concurrent Host-specific SSR, flat page sections, scoped aliases
and queries, hydration, same-origin media/navigation, public control suppression,
and unknown/missing collection failures. Screenshots and traces live under
`tmp/public-web-playwright/`. This qualifies the built handler and controlled
edge, not a Docker image, real Caddy, production traffic or target collection
readiness. Existing public bidding guardrails separately exercise the legacy
singleton at desktop and narrow mobile viewports.

## Attached-App Smoke Tests

Attached suites run against an already-started local application. They are kept
small because real database contents and runtime state are intentionally not a
stable exhaustive fixture.

Use attached coverage for:

- hydration and route reachability;
- critical geometry in the real composition;
- a small representative interaction that can reveal wiring drift.

```sh
yarn dev
yarn test:preview:attached
yarn test:bidding:attached
```

For a running public single-collection composition with the memory cache enabled,
set its `PUBLIC_APP_*` scope in `.env.yarn` and run the attached blockspace smoke:

```sh
ARTGOD_E2E_BASE_URL=http://127.0.0.1:42710 yarn workspace @artgod/frontend exec playwright test \
  -c playwright.public-blockspace-attached.config.ts --project desktop-1080p
```

This verifies public scope, hydration, the rendered grid, and a cache hit after
reload against the existing backend. It performs reads only. Cold-build
deduplication, refresh coherence, and cancellation have separate backend tests.

Headed and artifact variants are exposed by the corresponding package scripts.
Do not expand attached smoke into a duplicate of deterministic coverage.

## Rendered Inspection

Automated assertions cannot establish the complete user-perspective reading
order, visual hierarchy, clipping, touch fit, or whether error recovery is
understandable. Every user-visible change still requires inspection of all
material states at representative viewports, following
[User Perspective and Language](00-user-perspective-and-language.md) and
[Interaction Guidelines](01-interaction-guidelines.md).

Use the project-owned Playwright harness for repeatable WebView/browser states.
Do not create ad hoc scripts that inspect the host display server, synthesize
system input, or capture unrelated native windows. If no maintained native
harness exists and building one is outside scope, leave native rendered QA to
the user and report the gap.

## Failure Diagnostics

Suites that install the shared E2E diagnostics helper attach browser console
errors and page errors when a test fails. Playwright configuration and
individual specs retain or attach screenshots, traces, video, and other
artifacts according to each suite's policy. Preserve those diagnostics when
adding a new suite. Expected product failures should be asserted through their
user-visible action and recovery; raw transport details belong in logs, not in
screenshot text.

## Current Limits

- These Playwright configurations run browser-rendered components, including
  components shared with the Admin WebView. They do not launch the packaged
  Tauri WebView or verify native secret-prompt rendering.
- Attached tests prove a thin integration path, not exhaustive correctness over
  live marketplace or chain state.
- Marketplace placement, WETH approval, cancellation, and bot reconciliation
  belong to backend/trading tests and native boundary tests, not UI fixtures.

### Live bootstrap metadata check

The live tests use the bootstrap form with Ethereum mainnet RPC. The AEON #1
case reads the real contract URI and serves fixture metadata, a test PNG and
an animation from a temporary loopback HTTP mirror under `/static/`. It checks
that the metadata and media CIDs survive without an extra `/ipfs/` segment.
Use `--grep AEON` to select this case.

The other cases fetch public metadata and media
for Amazônia #1 on Arweave and ArDrive, including the ArDrive `/raw/` base path. Set `RPC_URL_LIST` to a JSON array of HTTP endpoints with
`url` and `weight`. The test uses the first endpoint for both inspection and
the worker. It uses the production form and isolated Fastify adapters, with
local chain routing and CSRF fixtures. It checks the image, cache preview and
animation URL, and checks the MP4 response on ArDrive. The Arweave gateway
can redirect to an unavailable video. A separate metadata refresh reads
the same contract and verifies both stored media URLs in a disposable SQLite
database. No jobs are enqueued and the operator database is never opened.

```sh
yarn workspace @artgod/frontend prepare
yarn workspace @artgod/frontend playwright test -c playwright.bootstrap-probe.config.ts e2e/bootstrap-metadata-live.spec.ts --project=desktop-1080p
```
