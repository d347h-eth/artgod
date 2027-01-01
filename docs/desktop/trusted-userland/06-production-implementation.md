# Installed runtime implementation

This record describes production code added after the September discovery.
The earlier experiment remains historical evidence. Platform qualification and
packaged release QA remain separate gates; this work does not authorize a release.

## Runtime and browser boundary

The native [runtime authority](../../../src-tauri/crates/artgod-runtime-authority/src/lib.rs)
terminates public HTTPS at the [configured workspace address](../07-local-runtime-trust.md#browser-trust-and-workspace-address). Its constrained
[browser identity](../../../src-tauri/crates/artgod-runtime-identity/README.md)
persists across restarts. A different private CA authenticates each runtime epoch,
backend, gateway, supervisor, worker and broker role. Readiness checks require the
expected certificate identity, epoch and nonce.

Native startup requires a valid browser identity and issues private service
certificates for the configured epoch (365 days by default). During operation
the 30-day browser certificate renews in place from day 23. Browser renewal
errors trigger a warning and retry, preserving the gateway, private authority
and bot processes. Private epoch expiry or rollback before its validity window
still forces a [core restart](../01-tauri-build-and-runtime.md#restart-strategy).

[The shared contract](../../../shared/security/runtime-contract.json) owns scopes,
roles, routes, headers and lifecycle vocabulary. Only composed scopes can be
admitted. `yarn check:runtime-security` checks generated TypeScript bindings and
broker permissions; `yarn security:generate` regenerates them. Installed artifacts
select an immutable build policy: an environment variable cannot remove installed
authentication. Source development and public deployments select modes explicitly.
The desktop build checks the actual backend, indexer and trading dependency
metafiles for the immutable policy and rejects the environment-selectable policy.

Admin displays the canonical HTTPS origin, issuer fingerprint, trust targets,
scope names and session deadlines. Enrollment, repair and removal identify the
exact issuer. [Replace trust](../07-local-runtime-trust.md#browser-trust-and-workspace-address)
switches one store from a previous installation to the current CA after
confirmation. Native rechecks both fingerprints and the constrained hostname.
Replacing the installation identity itself requires stopped infrastructure and
removal of every recorded trust enrollment. An unavailable store blocks identity
replacement. The supervisor excludes Start and Restart during that operation.
Native credentials never enter Admin JS.

**Enter the Userland** is the only Admin action that launches a browser.
It opens **Browser** inside Admin if no enrolled profile is confirmed.
**Copy address** copies the public workspace origin for another profile.
The two system tray shortcuts remain separate. A profile can also open the
workspace address directly. **Connect browser** approves the code displayed
in that profile. No browser launch, return URL or fragment is involved.

1. The native gateway sets a random HttpOnly proof cookie and returns its
   SHA-256 digest as the connection code. The request belongs to this runtime
   epoch and expires after five minutes. A new code replaces the request
   identified by that profile's previous proof, including a pending approval.
2. Admin sends the code and exact permissions over native IPC. The authority
   records one approval against the existing request for up to 30 seconds,
   capped by the code deadline. Duplicate approval cannot change the scopes
   or renew the deadline. Admin waits for that request without holding the
   authority lock or rechecking certificate stores.
3. While displaying the code, the original tab posts it to the redeem route
   every second or on focus. The gateway checks the exact origin and the
   matching proof cookie. A waiting request returns 204. A mismatched or
   stale request returns 401 without consuming a different approval.
   A match consumes the approval, replaces any previous session and exchanges
   the proof cookie for a Secure, HttpOnly, host-only, SameSite Strict session
   cookie. The gateway sets its `Max-Age` from the active authority's absolute
   lifetime, which defaults to 31,536,000 seconds. Admin receives the public
   session list after issuance.
4. The tab returns to passive session checks after connection or invalidation.
   These reads never extend idle expiry. On a lost response it can recover a
   delivered cookie from session status. If the cookie never arrived, create
   a new code. Revoke all and runtime shutdown clear pending approvals.
   A locked workspace keeps drafts mounted while blocking interaction.

The in-memory authority enforces the absolute deadline using monotonic time.
By default `idleSeconds` is zero, `idleExpiresAt` is null and Userland sends
no activity heartbeats. With a positive idle timeout, user interaction can
extend the idle deadline up to the absolute deadline. Session status polling
continues in both modes so a tab detects revocation or an epoch change.

Only approve a code visible in your own tab at the exact workspace address.
A local client can request its own code. Approving a substituted code grants
that client the chosen permissions. Knowing another browser's displayed code
alone cannot redeem its approval.

Native acceptance is the linearization point for a new interactive operation.
Revocation denies subsequent admissions; accepted work may still finish. Backend
retains operation receipts separately from bidding commands. Stopping the
bot and settling outstanding orders have separate domain semantics.

Catalog mutations commit desired state, the final response and queued work in one
SQLite transaction. External identity probes run before that transaction, then
the owning use case rechecks mutable identity and status inside it. The durable
outbox preserves per-collection order and message identity, quarantines invalid
provenance and resumes interrupted claims under a new owner. Unrelated work
continues during retry backoff. See [Backend catalog delivery](../../backend/01-api-and-application-architecture.md#backend-catalog-delivery)
for deadlines, terminal failure evidence and cache cleanup.

## Private services and broker

Children receive private service credentials in bounded bootstrap frames over
inherited stdin. Supervisor separately limits configured marketplace keys and
RPC endpoints to the roles that use them. Trading carries bootstrap in its existing secret
envelope. Parent EOF closes child lifetime. NATS has a native parent guard to cover
platforms without Linux PDEATHSIG. Broker permissions are generated from owning
queue and consumer definitions, including exact management, delivery, reply and
acknowledgment subjects. Startup maintenance owns streams and
[durable consumer provisioning](../07-local-runtime-trust.md#nats-consumer-provisioning).
RPC allocation requests use role-specific subjects. The scheduler serves its
own requests locally and can publish replies only under the six participants'
dedicated budget prefixes. The reviewed
[runtime input manifest](../../../config/desktop-runtime-inputs.json) owns the
bundled NATS version. Anonymous operator CLIs are excluded from installed composition.

Private backend ports enforce their permitted service roles. Browser operations
enter the common application authority through the gateway, which preserves CSRF
and operation IDs, strips supplied authority headers and injects the actual session.

## Bidding and command recovery

Backend checks the installed Userland session and permission through native
authority, validates the input and commits the request receipt, result,
job revision and durable commands in one transaction. Replaying an operation
returns the original result. Its digest compares inputs for deduplication.
It provides no independent proof of authenticity to Trading.

### Browser commands

Userland holds conflicting actions on the same target while a write is pending.
Backend independently checks for an existing result after admission and prevents
overlapping execution on that resource. Other targets can proceed. An operation
ID identifies one submission across retries and reloads. A new ID after commit
is a separate command. A stored result describes what committed at that time.
Later edits from other tabs may have changed the current state.

A definitive first rejection releases the browser entry. A lost or truncated
reply prompts one authenticated receipt lookup on the original endpoint, with
two seconds for the capability check and result together.
It reuses the captured input and ID and cannot execute a new mutation. The
backend matches the installation principal, action, resource and input digest.
Pending work, an absent receipt or loss of permission on a retry leaves the
earlier result unconfirmed. The user can check status and retry. A later
confirmed state change can supersede an older edit to the same target.

Tab storage retains hashes and IDs. Each tab allows 128 current entries and
keeps up to 128 older entries separately so a previously full store can accept
new work. A retry of a job edit includes the observed job ID and revision in
its local identity. A later edit after reactivation gets its own ID.
Read-only POSTs use no recovery slots. Missing browser storage limits recovery
to the in-memory lifetime of the tab.

Mass pause, activation and archive send up to 16 independent job commands at
a time. A failure stops further groups after the current group settles. The
panel reports confirmed changes and the counts still unconfirmed or skipped.
OpenSea collection identity verification has a deadline before the mutation
transaction. A late response cannot start that transaction after timeout.

### Job processing and wallet limits

Admin requests a manual start. Native unlock freezes the recipient, wallet,
chain, WETH allowance, fees, nonce behavior and SignedZone trust. The v5
handoff carries these settings and the service identity. There is no job
list, collection selection, startup grant or periodic synchronization.

Trading loads enabled declarations from SQLite after unlock. New Userland
writes wake it over authenticated NATS. Startup and polling also read pending
commands. Polling also removes jobs that disappeared during purge. A strategy
pass checks its own enabled revision before placement and at offer signing.
Later edits produce another command and leave other jobs alone. The bot checks the SDK
order against that job and the frozen wallet limits. Its unlocked wallet key
signs EIP-712 Seaport order data for submission to OpenSea. Backend never
receives that key or signs on the wallet's behalf.

Stopping the bot leaves cancellation commands pending. A normal manual
start processes them even with no enabled jobs. In that case live startup
can reduce or revoke the WETH allowance. An increase waits for a live bidding
decision. Normal market discovery and tracked-order
recovery remain. If OpenSea receives an offer but Trading misses its response,
there may be no local order ID to cancel. See the [runtime contract](../../trading/01-bidding-runtime-and-jobs.md).

Ordinary jobs, job revisions, commands and tracked orders survive the
upgrade without a re-save. Intermediate policy and unresolved submission
records are discarded. Terminal command failures stay terminal.

Installed Userland exposes **purge** in the collection list. The operator
must type `purge` and the session must have **Manage collections**.
The [Backend transaction](../../backend/01-api-and-application-architecture.md#collection-lifecycle-controls-and-purge)
deletes local data, including unfinished bidding commands and pending
cancellations, and schedules media cleanup. A purge does not cancel live
offers or stop in-flight work. BKL-065 remains open.

## Content and subsystem boundaries

Application CSP permits hashed trusted bootstrap scripts and blocks arbitrary
inline scripts, handlers, eval, external connections, forms, workers and objects.
Cached originals have their own passive response sandbox and no-sniff header;
direct SVG navigation cannot acquire application-origin scripting authority.
Original bytes and benign image rendering are preserved. This response policy
does not impose a blanket passive-resource egress restriction.
The opaque renderer accepts one bounded message from the exact parent. Active
artwork runs in another sandboxed child. For cached previews and token detail,
the admitted page fetches a same-origin cache path once and passes the bytes to
the renderer for passive image decoding. The transfer limit is 25 MiB even if
the operator raises the acquisition limit. The renderer reports completion and
image dimensions through a private message port. Artwork cannot read application
cookies, storage or DOM, open popups, navigate the application or register
service workers.

The text-chat reuse gate is an adapter boundary, not a shipped chat product. It
uses the common native authority and bounded text-only peer transport with distinct
peer credentials. Chat scopes remain unavailable in installed product composition.
Future chain and bot work retains its existing backlog scope.

## Local gates and remaining evidence

The September implementation used a temporary, exact-version exception for Rustls
0.23.45 through October 15, 2026. That release fixes
[GHSA-2mjx-qc3c-rqvc](https://github.com/rustls/rustls/security/advisories/GHSA-2mjx-qc3c-rqvc):
earlier 0.23 versions could accept TLS 1.3 handshake messages at the wrong
encryption level. The maintainer states that handshake authentication remains
intact. The November rebase retains main's newer Rustls 0.23.46, reviewed public
roots and exact current security exceptions in
[the Cargo policy](../../../config/cargo-age-gate.json); the expired September
exception is removed. Historical tables below describe the policy at their dates.

Run from the workspace root. Fixtures use fresh state under worktree `tmp/` and
preserve artifacts. Browser namespaces enroll isolated stores, never host trust
or personal profiles. Existing browser, NSS and namespace tooling are prerequisites.

```sh
yarn check:runtime-security
yarn build:userland
yarn build:desktop-runtime
yarn test:security:browser-ui
yarn test:bidding:wallet
yarn test:security:content
yarn node src-tauri/crates/artgod-runtime-identity/tests/browser-trust.mjs
yarn test:security:installed-runtime "$ARTGOD_TEST_NATS_BINARY"
```

`ARTGOD_TEST_NATS_BINARY` names the verified manifest-pinned test artifact. The installed gate
uses production native authority, compiled backend, SQLite migrations and real
NATS. Two isolated Chromium profiles exercise wrong-profile rejection and
same-tab completion. Add `--firefox` after the broker path to exercise the
installed Firefox application with an isolated profile while Chromium remains
open. Never copy credentials or browser profiles into tracked evidence. See the [native driver contract](../../../src-tauri/crates/artgod-runtime-authority/examples/installed_fixture.md).

The installed gate sends an authenticated job edit through the real browser,
Backend and NATS listener to the Trading command reconciler. Its synthetic
marketplace returns a tracked order. The browser pauses the job while Trading
is stopped. The next start with no enabled jobs must cancel it exactly once.

The dated records below describe earlier builds. Their collection review,
schedule revision and submission recovery mechanisms have since been retired.

### December 15 historical policy and command verification

The Linux x64 no-bundle release build at `720bf91f` passed release-adjacent
runtime comparison, native dependency loads and staged NATS loopback checks.
The public single-collection SSR build passed separately.

- **SL-003.** A disposable copy of the November review database upgraded from
  076 to 077 with the same digest, 2,500 jobs, authorizations and commands, and
  one receipt. The former 1,269,463-byte snapshot became a 282-byte summary and
  20 enabled-job pages. The largest page was 65,146 bytes. SQLite integrity
  and repeated migration checks passed.
- **SL-004.** Browser client tests covered 130 definite rejections followed by
  a valid command, the earlier full tab store, lost and truncated replies,
  permission loss, overlapping targets and stale job revisions. Seven Chromium
  session and command scenarios used installed Userland with simulated HTTP
  responses. They included a dropped reply followed by one lookup and an
  unresolved pause followed by a manual retry. Sixteen Admin scenarios and ten
  focused desktop/mobile bidding scenarios also passed.
- **Installed runtime.** All 44 assertions passed with the native gateway,
  compiled backend, SQLite, NATS 2.14.9 and Chromium. The trading client loaded
  2,501 enabled jobs over mutual TLS, rejected stale pages and signing admission
  after an archive, and recovered 33 pending submissions over two passes after
  restart. The gate verified receipt-only lookup, missing and conflicting IDs,
  revocation and real token-job save/archive replay.

The installed gate uses synthetic jobs and chain finality. The separate
recovery-only runtime test uses a simulated provider. Live trading, packaged
platform journeys and remote CI still require qualification. See
[BKL-083 and BKL-084](../../planning/01-unified-backlog.md#correctness-and-safety)
for the current status of the two findings still open at that point.

### November 10 independent-review remediation

The independent whole-branch review assessed `48851d96` against main `24cff044`.
Its four high-priority source findings have narrow repairs in five unsigned
commits through `f7b66d78`; documentation follows separately. The original review
is preserved. The [dated remediation evidence](evidence/linux-security-remediation-2026-11-10.json)
records source, input and artifact hashes independently of November 7 evidence.

| Finding                           | Source correction and bounded verification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SL-001: active cached SVG         | The cache response owner applies a passive CSP sandbox and `nosniff` to cached originals. Six HTTP/content unit tests pass. The real-writer Chromium gate passes 42 assertions, including an unsafe-response positive control. The rebuilt installed HTTPS gate passes 26 assertions: an admitted profile receives unchanged SVG bytes, cannot execute its script or commit its valid command, still displays it as an image, and subsequently performs a valid authorized mutation.                                                                          |
| SL-002: signal-started inspection | The shared native Node argument owner puts `--disable-sigusr1` before every native-owned Node artifact, including general services, trading and the inner SQLite guard. Supervisor tests pass 13 with three existing ignored fixtures, the guard test passes, and sensitive-process tests pass eight with five existing ignored fixtures. Eighteen pinned-Node synthetic role cases preserve liveness without opening inspection. Four native fixture/example targets compile offline.                                                                        |
| SL-006: outbox publication rights | A single supported outbox-destination contract feeds insertion validation and the domain role's generated concrete main/gap publish rights. The verified NATS 2.14.9 gate passes 49 assertions; 43 focused outbox, metadata, sync and maker tests pass. The real SQLite/drainer probe consumes 14 persisted jobs through eight consumers, executes two activity projections and four empty-order maker completions, and proves acknowledgement-loss retry after database/connection reopen without duplicate broker delivery inside the deduplication window. |
| SL-008: hosted Node pin           | Both hosted Docker stages use the manifest/package-owned Node 24.22.1. The existing runtime-input suite now checks both stages against that owner. The recipe repair does not qualify a rebuilt/deployed hosted image: no Docker image was pulled, built or launched.                                                                                                                                                                                                                                                                                         |

Public `/connect` now rejects targets other than installed Userland; all seven
target-loader cases pass. A fresh SSR public single-collection build passes
separately from native composition. Current runtime-trust, backend-security and browser-request documents
now describe implemented HTTPS/admission rather than the historical plaintext
design.

The fresh canonical Linux x64 no-bundle release build passes at `f7b66d78` with
Admin/Userland metadata at that SHA. Explicit release-adjacent comparison, staged
and adjacent native imports, wallet-recipient integrity and NATS loopback checks
pass. All three runtime trees load SQLite 3.53.2; backend/indexer Sharp imports
pass. The code uses the already verified Node 24.22.1 and NATS 2.14.9 inputs; no
new download or admission exception was introduced. The release contract suite
passes 289 tests. The maintained listener gate executes both exact Rust tests,
passes ten socket/parser tests and the backend loopback smoke. Backend TypeScript,
generated security, runtime registry and version checks pass.

A separate fixture-only commit after `f7b66d78` gives native-launched fixture
children explicit worktree-owned `TMPDIR`/`SQLITE_TMPDIR`. The final installed run
checks those actual backend-child values after launch and restart. Production
artifacts are unchanged from the recorded build; earlier installed runs lack
these two assertions.

These runs use synthetic state and private browser stores. Initial sandbox
process/socket restrictions are retained separately from successful unchanged
host-context runs. They establish no host-trust installation, GUI launch, signed
package, hosted image, live wallet/order or exact-commit remote CI result.

Four medium findings were deferred on November 10. The current
[bidding and recovery contracts](#bidding-and-command-recovery) supersede the
first two historical limitations.

- **SL-003:** policy snapshots can exceed the mandatory reader cap. A bounded
  summary plus revision-pinned job/lease retrieval requires coordinated
  backend/native/trading contracts and recovery for existing oversized state.
- **SL-004:** definite rejected drafts can exhaust browser recovery slots.
  Outcome resolution must distinguish proven nonacceptance from an earlier
  uncertain attempt; deleting identities based only on a later HTTP status is
  unsafe. The authoritative outcome and recovery interaction remain a decision.
- **SL-005:** inherited untrusted-resource destination, redirect/DNS and body/JSON
  bounds need a shared policy that preserves explicitly trusted local RPC and
  private gateway configuration.
- **SL-007:** exact consumer API/filter subjects do not enforce the JSON delivery
  destination. Authority-owned provisioning or another broker-enforced design is
  needed; a worker-helper check cannot constrain stolen role credentials.

The review withheld merge readiness pending those decisions and regressions,
exact-commit CI and the outstanding
synthetic worker/bidding, existing-data upgrade and packaged platform campaigns.
The outbox probe's orders/metadata/raw-maker handlers are delivery receipts, its
maker fixture has no populated orders/RPC, and reopen is not abrupt process death.
It does not establish full domain crash/redelivery, gap/reorg cursor behavior or
retry beyond the deduplication window. The scheduler response grant was
unconfirmed in this review. The subsequent real-broker regression confirmed
the excess publish permission. Static budget reply grants now replace it.

### November 7 rebase verification

All 23 existing feature commits were replayed onto local `main` `24cff044`,
preserving its current build/CI owners and security fixes. The rebase retains
main's protected wallet-key ownership, bounded keystore reader, Tauri channel
isolation, reviewed public TLS roots, dependency checks, signing-output redaction
and sparse-index Cargo admission with progress reporting. Private epoch clients
continue to use their own CA and exact runtime identity.

Main's migrations now reach 073. The feature migrations therefore follow as
074 (accepted operations), 075 (canonical bidding policy) and 076 (command outbox).
The rollback regression injects failure after main's atomic requested-to-queued
transition, proving that the receipt, desired state, event and outbox still roll
back together.

Main's normal/gap work separation and RPC allocation remain in their owning
implementations. Generated broker permissions consume the shared work-class
subjects and durable consumer names. The retired block-check queue is removed.
RPC allocation reuses native TLS and the existing inbox owner with a separate
protocol scope. Only its scheduler can serve requests; replies must target a
concrete current-epoch participant inbox for that protocol before any allocation
or response. Its one-response, expiring broker grant is derived from the existing
allocation wait policy. Independent review found no material preservation or
reply-isolation defect in these changes.

| Gate                   | Result and boundary                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Build and CI contracts | 288 desktop release unit checks and 16 local desktop checks pass. Userland, Admin, pruned desktop runtime and full local observability runtime artifacts build successfully. Remote CI and signed packaging were not run.                                                                                                                                                                                          |
| Application behavior   | 175 backend tests cover accepted transactions, bootstrap/API behavior and public blockspace demand caching. 99 trading tests cover canonical job/signature policy, command reconciliation, refresh and wallet boundaries. Frontend session, API, media and readiness checks pass 37 tests.                                                                                                                         |
| Native security        | 191 tests pass, with 13 existing ignored fixtures, across desktop library, wallet reader, dependency security, mock WebView isolation, identity, authority and process containment. The final authority suite passes after the broker response-permission renderer change. Protected wallet-key/keystore implementations, public TLS policy and upstream security tests were independently verified unchanged.     |
| Broker boundaries      | 41 assertions pass against the verified NATS 2.14.9 binary, including isolated main/gap delivery, all six RPC participant roles, restart fencing, forged-reply rejection before allocation and one-response broker grants. The 23 shared and 19 indexer unit tests also pass. See the [dated broker evidence](evidence/linux-runtime-nats-2026-11-07.json).                                                        |
| Installed runtime      | All 21 assertions pass with production native HTTPS authority, compiled backend, SQLite migrations 074–076, NATS 2.14.9 and Chromium. Admission, replay, outbox publication, revocation, restart/re-admission and hard-parent-death containment pass. Bidding remains paused; no domain worker, wallet or external RPC runs. See the [dated installed evidence](evidence/linux-installed-runtime-2026-11-07.json). |
| Staged runtime         | Resource staging and both maintained resource checks pass with Node 24.22.1 and NATS 2.14.9. The bundled Node loads SQLite 3.53.2 through better-sqlite3 12.11.1 in all three runtime trees. Staged SQLite crash recovery passes interrupted-batch resume, idempotence, integrity, preserved settings, compaction skip and missing-bootstrap rejection.                                                            |
| Native build           | The canonical Linux x64 release-mode no-bundle build passes. The maintained checker explicitly compares its release-adjacent runtime with the staged tree, including bytes, entry types and executable modes. Final staged dependency and NATS loopback checks also pass. No GUI launch, signed bundle or installer is covered.                                                                                    |
| Browser and content    | Four browser-session and 16 canonical Admin bidding scenarios pass. Desktop and narrow screenshots were inspected, including active, failure and recovery states. All 35 Chromium content assertions pass against the rebuilt Userland. No host trust store or personal browser profile was used.                                                                                                                  |
| Dependency admission   | The actual five-root Cargo age check passes 804 distinct registry versions, including 11 existing exact exceptions, against checksum-matched official sparse-cache metadata. Advisory/yank state was not refreshed. The crypto guard passes 70 enabled dependency graphs. The rebuilt project-local SQLite binding loads SQLite 3.53.2.                                                                            |
| Static checks          | Backend, trading, shared and indexer application TypeScript checks pass after rebuilding shared declarations. Svelte reports zero errors and 87 warnings. Generated contract, documentation and final Git checks are recorded with the local verification artifacts.                                                                                                                                               |

The old NATS 2.14.7 age boundary has elapsed, and its actual November 7 policy
check passes. Current main already selects Node 24.22.1 and NATS 2.14.9 for newer
security fixes. Their unchanged exact exceptions, expiring November 30, admit
those inputs on November 7; no new exception or clock override was introduced.
The existing feature container image pins follow the same current NATS release.

After explicit user approval, the maintained staging owner downloaded main's
pinned official Linux x64 Node and NATS archives. Provenance, sizes, archive
checksums and executable hashes pass; no admission exception or host tooling was
added. Current-version broker, installed-runtime and staged-resource coverage now
comes from these verified inputs. The installed browser gate uses an isolated
trust namespace; it does not modify host trust or personal browser profiles.
The [dated runtime evidence](evidence/linux-runtime-resources-2026-11-07.json)
records the pinned inputs, staged recovery and release no-bundle checks separately
from the earlier installed gate's artifact hashes.

Independent review found that the listener preflight retained a Rust selector
from before native TLS configuration was introduced. Cargo accepts a selector
that matches zero tests. The helper now selects the current owning test and
requires its exact passing result and a one-test, zero-failure, zero-ignored
summary. Negative regressions cover absent, ignored, different and incomplete
results. The earlier zero-match preflight result is superseded.

The corrected maintained preflight passes all 10 NATS socket/parser checks, both
genuinely executed exact Rust tests and the backend source loopback smoke. A real
misspelled selector returns zero Cargo tests and is rejected by the repaired
helper. Its CI contract suite passes 34 tests, including three new regressions;
the release-unit aggregate above includes those additions. Independent review
confirmed the helper and its evidence.

Exact-commit remote CI, active bidding through submission/recovery, actual domain
worker effects and crash/redelivery, existing SQLite/JetStream upgrades and packaged
trust/browser journeys retain their earlier qualification requirements. The rebase
does not authorize live wallets, shared state, trust installation, delivery or release.

### October 9 historical rebase verification

The 19 discovery and implementation commits were rebased onto local `main`
`d2f7ca68`. Compatibility fixes retain main's versioning, streaming bootstrap,
durable queue recovery, locked Cargo roots, build launchers, dependency admission
and release workflows. Accepted-operation, canonical bidding and native authority
controls remain in force.

Installed authentication now has its own export condition. Both the pruned desktop
build and the full local observability build select it and check their actual
dependency metafiles; exporter selection cannot choose development authentication.
The health route remains owned by the shared HTTP contract. Generated browser
bindings and the native contract compose that owner without requiring a browser
test runner to load JSON modules.

Admin probes readiness through native IPC and private epoch-authenticated HTTPS.
Workers start only after that semantic health check passes. NATS and store-preparation
children receive their start marker after process containment is attached. SQLite
maintenance receives native bootstrap before opening a database. Broker roles cover
main's token/lifecycle consumers and maker-publication recovery; roles with no broker
rights have explicit publish and subscribe denial. Independent reviewers checked
the changed backend, native and build boundaries; their startup, containment and
cross-lockfile checksum findings were corrected.

The October 9 checks use disposable local state and existing tooling:

| Gate                          | Result and boundary                                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build and CI contracts        | 220 desktop release tests and 16 local desktop tests pass. Userland, Admin, pruned desktop runtime and full local observability runtime builds pass. These compile project artifacts; they do not stage a complete desktop resource tree.                                                                                             |
| Application compatibility     | Focused backend tests: 180 pass. Focused trading tests: 52 pass. Backend, trading, shared and indexer TypeScript checks pass. Frontend API, media and native-readiness tests: 23 pass; Svelte reports zero errors and 86 existing warnings.                                                                                           |
| Native lifetime and authority | 142 desktop library tests pass, with eight ignored fixtures; seven sensitive-process tests pass, with five ignored fixtures. Eight authority tests and seven native HTTP retry/deadline tests pass. Executed coverage includes the unread bootstrap pipe, start-marker rejection and hard-parent-death containment.                   |
| Broker roles                  | 34 assertions pass against the verified existing NATS 2.14.7 executable, including real token/lifecycle delivery, pending/removed maker-publication recovery and zero-rights role denial.                                                                                                                                             |
| Installed runtime             | 21 assertions pass with the rebuilt backend, native HTTPS authority, SQLite and real NATS: admission, replay, outbox publication, revocation, restart, workspace rendering and hard-parent-death containment. Bidding remains paused and no domain worker runs.                                                                       |
| Content and rendered journeys | 35 Chromium content assertions pass, including inert metadata previews through the isolated relay. Four browser-session and 16 canonical Admin bidding scenarios pass; screenshots of normal, failure and recovery states were inspected at representative desktop and narrow widths.                                                 |
| SQLite recovery               | The maintained harness passes interruption, persisted-cursor resume, idempotence, integrity and preserved-setting checks, plus compaction skip and missing-bootstrap rejection. It uses the compiled installed artifact with existing project-local dependencies, rather than staged or packaged resources.                           |
| Dependency admission          | The default Cargo gate checks all five maintained roots: 835 unique registry versions pass against checksum-matched cached official publication metadata. Conflicting checksums across roots fail before metadata lookup. This does not refresh advisory or yank status; the exact Rustls exception above remains the only exception. |
| Static contracts              | Generated security bindings and broker permissions, runtime registry, version and documentation checks pass.                                                                                                                                                                                                                          |

The [runtime input manifest](../../../config/desktop-runtime-inputs.json) pins all
six official NATS 2.14.7 assets with verified release metadata, sizes and checksums.
The existing Linux archive and executable were rehashed. Its publication time is
September 15, 2026 at 15:10:36 UTC, so main's unchanged 30-day admission rule rejects
resource staging until **October 15, 2026 at 15:10:36 UTC**. The wall-clock rejection
was verified. No age exception or clock override was introduced. Complete resource
staging, native no-bundle builds and packaged builds remain blocked by this input.

These results establish local rebase compatibility, not merge readiness. Exact-commit
remote CI is unrun. Active bidding through signing, submission and recovery; actual
worker effects and crash/redelivery; upgrades from existing SQLite/JetStream state;
and packaged Admin trust enrollment and browser pairing on Linux and both macOS
architectures remain composed merge gates. The September browser-identity and
text-transport results below were not rerun during this rebase. Broader release and
platform qualification remain as described at the end of this record.

### September 19 historical verification

The September 19 local verification includes:

| Gate                                                        | Result and boundary                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Installed runtime](evidence/linux-installed-runtime.json)  | 21 assertions: production native HTTPS, compiled backend, fresh migrated SQLite, actual broker publication, scope denial, response replay, workspace rendering without unavailable purge, revocation, epoch restart and hard-parent-death containment. Bidding stays paused; no domain worker or wallet runs.                   |
| [Broker roles](evidence/linux-runtime-nats.json)            | 21 assertions against NATS 2.14.7: anonymous/stale-generation and cross-role denial, malicious consumer-filter/update denial, actual queue delivery and role-owned follow-up publication.                                                                                                                                       |
| [Browser identity](evidence/linux-production-identity.json) | 32 Chromium/Firefox assertions against the final locked certificate graph, with isolated constrained and unconstrained issuer controls.                                                                                                                                                                                         |
| [Content isolation](evidence/linux-content-security.json)   | 32 Chromium assertions for application CSP, hostile artwork and synthetic wallet-provider compatibility.                                                                                                                                                                                                                        |
| [Text transport](evidence/linux-text-chat.json)             | 16 assertions against actual native mTLS authority and two peer TLS streams; six use-case unit tests also pass.                                                                                                                                                                                                                 |
| Application suites                                          | Backend: 417 tests / 65 files. Frontend: 457 tests / 83 files, followed by 15 passing API/recovery tests covering the six added review regressions. Trading: 353 tests / 48 files. Shared contracts: 206 tests / 35 files.                                                                                                      |
| Offline indexer                                             | 396 tests / 68 files. The Docker/live-chain smoke test was excluded; no shared chain or storage fixture was used.                                                                                                                                                                                                               |
| Rendered journeys                                           | Four browser-session and 16 canonical Admin bidding scenarios pass. Screenshots were inspected at desktop and narrow widths.                                                                                                                                                                                                    |
| Build and static checks                                     | Userland/Admin builds, desktop backend/indexer/trading artifacts, TypeScript checks, native all-target checks, new native-crate Clippy checks, runtime registry, generated contracts/ACLs, config, version and documentation checks pass. Svelte reports zero errors and 86 existing warnings.                                  |
| Native and release inputs                                   | 96 runtime tests pass (five platform/manual fixtures intentionally ignored), eight authority tests, 11 identity tests and 63 release-input tests pass.                                                                                                                                                                          |
| Cargo dependency age                                        | All 701 main, 228 authority and 111 identity locked registry versions pass using checksum-matched cached publication metadata. Live crates.io requests were rate-limited; this verifies age, not current advisory or yank status. The exact Rustls exception above is the only fresh-version exception used by the final graph. |

The [independent review record](04-adversarial-review.md#production-review-2026-09-19)
records author/reviewer separation and the corrected findings. Raw local logs and
screenshots remain under worktree `tmp/`; tracked evidence contains nonsecret
assertions and source/artifact hashes.

The installed-runtime replay checks reuse a committed operation ID to model a
retry; they do not interrupt its HTTP response. Browser API tests separately
inject lost/truncated responses and expired-session retries. Broker acknowledgment
and completed outbox state establish publication, not downstream worker execution.

Certificate constraints have Linux Chromium and Firefox evidence. The content gate
covers the production Userland build and hostile srcdoc, data and HTTPS artwork
in Chromium. Wallet-provider coverage is synthetic. Packaged Admin/native prompts,
fresh installation, upgrade/uninstall, both macOS architectures, Safari and real
extension journeys retain their explicit platform gates. Windows remains deferred
with its ACL/containment requirements. These checks use no wallets, real funds,
shared databases or public services.
