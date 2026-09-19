# Experiment and acceptance record

## Production identity follow-up, 2026-09-19

The production Rust [identity crate](../../../src-tauri/crates/artgod-runtime-identity/README.md)
has ten passing lifecycle tests and a separate
[32-assertion Chromium/Firefox record](evidence/linux-production-identity.json).
The maintained command is
`yarn node src-tauri/crates/artgod-runtime-identity/tests/browser-trust.mjs`.
The retained run is `tmp/runtime-identity/browser-a34oLi/evidence.json`;
the snapshot includes SHA-256 hashes of its five identity/harness source files.

This fixture calls production certificate generation and production NSS trust
enrollment. Chromium 148 and Firefox 155 accept its exact installation hostname
as a secure context and reject other DNS names, child hostnames, IPv4 and IPv6
certificates. The same-key unconstrained root accepts those controls, attributing
rejection to name constraints. Firefox reports `SEC_ERROR_CERT_NOT_IN_NAME_SPACE`.
Both browsers use isolated profiles/stores with certificate validation enabled;
no host trust, personal profile, or real wallet is used.

The lifecycle suite covers stable identity and offline leaf renewal, expiry and
damaged-secret recovery, key mismatch, private file permissions, symlinks,
stale fingerprints, exact removal preserving unrelated trust, remembered Firefox
targets, and exclusion of concurrent enrollment during replacement. This result
does **not** establish packaged installer, macOS, wallet, complete native GUI,
gateway/backend authorization, or live runtime readiness. The discovery evidence
and implementation staging below are distinct records.

## Original discovery experiment

This discovery tests a Linux feasibility boundary. It does not enable trusted
sessions in the production desktop. The
[recommendation](README.md), [protocol](01-session-protocol.md),
[platform matrix](02-tls-and-platforms.md), and
[independent review](04-adversarial-review.md) define the claims and limitations.

## Reproduce

From this feature worktree with its installed Yarn PnP dependencies:

```sh
yarn test:security:trusted-userland
```

Prerequisites: Linux with working unprivileged bubblewrap namespaces, Rust,
Python 3 with `cryptography`, NSS `certutil`, repository Playwright 1.60.0 and
its installed Chromium browser. The harness fails if these are missing; it does
not skip a required test, enable package lifecycle scripts, install host
dependencies, download certificates or modify browser trust outside its isolated
environment. Process-spawn and loopback permissions are necessary. The first
restricted run reported `spawnSync python3 EPERM`; the same authorized isolated
command ran with the execution environment's permitted process/network access.

The command compiles and runs the Rust tests, generates fresh test-only keys,
creates three NSS databases and browser profiles, starts only a synthetic native
authority and HTTPS gateway, and runs the browser/API adversarial cases. Ports
are dynamically allocated on numeric loopback. The restart test reuses only its
own released port. No live ArtGod service, database, wallet or broker is opened.

The runner creates a fresh `tmp/trusted-userland-poc/run-*` directory for each
attempt. It retains keys with owner-only permissions, public certificates,
isolated profiles, wrapper, test binaries, screenshots and `evidence.json` there.
CA signing keys never persist. Session/ticket secrets remain in private channels
and the disposable profile; no traces or URLs containing them are committed.
Failed attempts remain available as diagnostic artifacts. Do not remove them
without the user's request. Only the sanitized successful
[evidence snapshot](evidence/linux-chromium.json) belongs in Git.

The browser wrapper mounts the normal filesystem read-only, hides the entire
personal home behind a private tmpfs, and restores only this run plus the browser
binary directory. It mounts a test NSS database at Chromium's expected legacy
location inside that namespace. `HOME` is unchanged. Browser temporary sockets
use a short path within that private home, backed by the worktree's run directory;
the original long worktree path exceeded Unix socket limits. It does not create
that short path in the real home or use the host's temporary/trust directories.
Chromium runs headless with its sandbox enabled, `ignoreHTTPSErrors: false`, and
no certificate-ignore, SPKI-ignore or insecure-localhost exception flags.

## Executed result

The successful record is Linux x64 / Fedora Linux 43, Chromium
`148.0.7778.96`, Playwright `1.60.0`, Node `24.3.0`, with TLS 1.3. The final
snapshot records **42 behavioral assertions and 10 Rust tests passed**, plus
SHA-256 hashes of every PoC source/contract file. Hashes bind evidence to the
reviewed implementation; a later source change requires re-execution before
using this snapshot to claim the new behavior.

Final run: `tmp/trusted-userland-poc/run-NkZf0H/evidence.json`. Documentation
verification passed for 76 Markdown files; all 14 documentation-verifier tests
passed with child-process access. Changed Markdown and JavaScript formatting,
Rust formatting, source/evidence hashes and whitespace were checked. These
checks support the delivered discovery and harness, not production readiness.

| Boundary                    | Executed observations                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TLS establishment           | Enrolled browser loads the HTTPS locked page and secure context. A clean unenrolled profile rejects it. Unknown issuer, expired certificate and valid certificate at a wrong hostname are rejected.                                                                                                                                                                                     |
| Issuer confinement          | Matching-host DNS, IPv4 and subordinate-DNS certificates outside the root constraints fail in the enrolled profile. The exact same leaves succeed in a separate profile with the same issuer key/name but an unconstrained root. This isolates constraints from malformed certificate/hostname failures. IPv6 exclusion is in certificate source; no IPv6 listener behavior was tested. |
| Raw client boundary         | A client forging allowed Host/Origin without a session cannot write. Wrong Host on GET, missing SNI, wrong Origin and absent Origin are denied. Missing-SNI testing uses a fresh TLS connection with normal certificate verification.                                                                                                                                                   |
| Native bootstrap            | Playwright transfers the displayed browser challenge to a real Rust authority through its native-control pipe. The native-issued fragment ticket is exchanged for an HttpOnly session cookie and cleared from the address; request URLs contain no ticket. The gateway cannot mint native admission through its own channel.                                                            |
| Shared authorization        | One session writes independent synthetic bidding configuration and chat state. A restricted session cannot use the other scope. Domain validation still rejects invalid configuration.                                                                                                                                                                                                  |
| Failure/recovery            | Ticket reuse, expiry, wrong proof, consumed failed proof, old runtime ticket and old browser cookie are denied. New admission restores access after expiry/restart. Two runtime instances using the same test TLS identity do not share tickets.                                                                                                                                        |
| Revocation and lifetime     | A native revoke rejects later writes and private reads; a connected SSE stream closes. Native restart changes generation on the same port/profile/certificate. Killing the native supervisor closes the owned gateway listener.                                                                                                                                                         |
| Hostile content and origins | Valid JSON and simple cross-site browser requests leave backend state unchanged. Peer HTML/script markup stays text. Trusted Types blocks a string HTML sink. These are targeted fixtures, not a full application XSS audit.                                                                                                                                                            |
| Explicit credential limit   | A copied live session cookie plus forged allowed Origin works in a raw local client. This intentional positive test prevents overclaiming resistance to local credential theft.                                                                                                                                                                                                         |

The native tests additionally cover bounded frames, partial-frame rejection,
gateway/native channel separation, malformed admission input, shared scope
contract validation, and revoke-all invalidating outstanding tickets. The
harmless write and revocation share one Rust event loop, so rejected writes
cannot reach an independent gateway-owned effect path.

Rendered artifacts are 1100 × 780 browser screenshots: locked, approved,
hostile-content and revoked states. These show the synthetic test surface only.
Native dialog rendering, default-browser selection and extension wallet UI are
not shown or claimed. The test operator substitutes for those unimplemented
native UI actions; Rust itself performs the admission and authorization.

## Requirement-by-requirement discovery acceptance

| Brief requirement                                                                         | Authoritative evidence and outcome                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compare credible approaches, recommend one, explain UX/dependencies/risks                 | [TLS comparison and lifecycle](02-tls-and-platforms.md) covers seven alternatives, provisioning, trust consent, renewal, repair, uninstall, offline dependencies and issuer/credential risks. Conditional local-CA recommendation and direct-leaf fallback are explicit.                                                              |
| Real browser validated HTTPS → native admission → harmless write → revocation/rejection   | Maintained runner and successful JSON assertions cover the complete chain using actual Chromium, TLS and Rust processes. Synthetic effect owner and native test-operator boundary are explicit.                                                                                                                                       |
| Wrong runtime/certificate, unauthorized clients/origins, bootstrap reuse, expiry, restart | Executed browser/raw/native cases above and successful snapshot. Wrong-key TLS rejection is distinct from an honest fresh runtime using the same test key; hostile server-key theft is explicitly outside the claimed defense.                                                                                                        |
| Reuse across subsystems, migrate bidding away from duplicate native manifests             | Two-scope experiment plus [source-backed migration](03-authority-and-migration.md). Canonical Userland policy replaces duplicate input; domain validation, signer final-payload policy, custody and revision fences remain.                                                                                                           |
| Platform/browser matrix with tested versus source-supported versus unresolved             | [Matrix](02-tls-and-platforms.md#platform-and-browser-matrix) identifies the one executed Linux browser and untested Firefox/Chrome/Edge/Safari/macOS/Windows variants, including older Safari `.localhost` resolution and normal extension-wallet gaps.                                                                              |
| Independent adversarial review, material findings resolved, staged backlog plan           | [Review record](04-adversarial-review.md) records independent findings and evidence-based closure. [Staged gates](#staged-implementation-and-verification) and the authority document refine existing BKL IDs; BKL-052 stays Open.                                                                                                    |
| Existing worktree, current main, preserve previous work, unsigned commits                 | Remote `main` verified at `96286094`; three discovery commits rebased with `--no-gpg-sign`. `git range-diff adc549a2..eb19a349 main..a68b661e` shows all three unchanged. Prior source findings and useful composition requirements remain in [runtime trust](../07-local-runtime-trust.md); superseded control topology is replaced. |
| Isolated credentials/state/trust, no production cutover or external publication           | Source confines test state to the worktree and trust to browser namespaces; production code is unchanged. Changes consist of the PoC, one test command and discovery/backlog navigation. No wallet, live-data, host trust, public infrastructure, push, merge or release action is part of this work.                                 |

## Staged implementation and verification

The [unified backlog](../../planning/01-unified-backlog.md) remains authoritative.
All stages below are future production implementation, not unfinished actions
silently claimed by this discovery.

1. **TLS installation and native ceremony, BKL-052.** Select a tested identity
   strategy for each supported browser. Implement native key custody, unique
   hostname, trust enrollment, default-browser pairing and exact scope display.
   Execute fresh install, missing/expired trust, copied profile, wrong-profile
   handoff, upgrade/renewal, offline start, uninstall and repair. Run hostile
   issuer/name/constraint cases and normal extension provider discovery without
   real funds. Safari before macOS 26 needs its own resolver strategy or explicit
   unsupported status. Gate: no warnings/bypasses or shared keys; browser choice
   and protected-key assumptions documented from actual platform evidence.
2. **Internal composition and common authority, BKL-052 / BKL-059.** Authenticate
   runtime readiness, backend/private channels, broker roles and native/CLI
   entrypoints. Classify all routes and effects, including private reads and
   every HTTP method. Implement a narrow use-case authority port and transactional
   operation receipts. Gate: real NATS cross-role denial/reconnect tests, wrong
   listener/epoch tests, rejection without DB effects, response-loss/idempotency
   recovery, and platform ACL/owner-death tests. No legacy anonymous mutation lane.
3. **Userland and canonical bidding policy, BKL-052.** Add production session
   state/recovery, restrictive compatible CSP and hostile-media fixtures. Route
   browser config through owning use cases; derive signer policy from that same
   versioned state. Retain native unlock, final SDK payload/allowance/fee checks
   and exact chain/collection identity. Gate: browser configure/start/edit/stop
   without duplicate native entry; reject stale/reordered/restrictive policy
   races and hostile content; verify normal extension-wallet connections with
   test-only profiles/accounts and no real-wallet operations.
4. **Durable operations and shutdown, BKL-064 / BKL-065.** Implement accepted-work
   ownership and fencing separately from browser session expiry. Preserve
   cancellation/result receipts through restart and purge. Gate: revoke/stop at
   queue claim, unresolved placement, signing and broadcast boundaries; report
   uncertain/externally completed effects honestly. Do not declare shutdown from
   an admission flag or delete recovery records while effects can still occur.
5. **Subsystem reuse and release readiness, BKL-052 / BKL-025 / BKL-050.** Integrate
   a real text-chat adapter and later chain/bot policies through the same session
   authority without another Admin manifest. Gate: peer content cannot dispatch
   commands; scope and persistent-message revocation are enforced across actual
   transports. Execute Linux and both macOS architecture gates on packaged
   builds; Windows source support needs its documented ACL/transport checks.
   Independent review precedes the eventual production cutover.

No new product decision is needed to preserve the discovery's tested result.
Platform access, packaged installer/native UX, secure issuer persistence and
real wallet-extension integration are exact remaining implementation evidence
gaps; they prevent a production-readiness claim. They do not turn a single Linux
experiment into a claim of cross-platform security.
