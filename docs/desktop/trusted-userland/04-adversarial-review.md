# Independent Adversarial Review

The findings below refer to the reviewed versions. P3 through P5 and the
recovery-only startup check describe code retired with the global bidding
policy. P10 describes the earlier blanket refusal of installed purge.
The [current implementation](06-production-implementation.md#bidding-and-command-recovery)
defines job revisions, wallet limits, the response-loss boundary and current purge behavior.

## Production review, 2026-09-19

This record covers the subsequent authorized production implementation. The
September 14 proof-of-concept review below is preserved as historical evidence;
its conclusions and test counts do not establish production readiness.

The implementation used separate authoring and review assignments within the
agent team. This is a bounded source and regression review, not an external
security audit or a claim that every ArtGod path was examined.

| Production area | Implementation owner | Independent review |
| --- | --- | --- |
| Persistent browser identity, trust lifecycle, native identity recovery | TLS/identity agent | Native-runtime agent inspected constraints, exact issuer checks, renewal, and trust removal/replacement. |
| Native authority, public gateway, private mTLS and child bootstrap | Native-runtime agent | TLS/identity and backend-authority agents inspected admission, role separation, stream revocation, deadlines and process ownership; coordinating agent reviewed composition. |
| Backend application authority, accepted operations, catalog transactions, durable outbox and broker ACLs | Backend-authority agent | TLS/identity and coordinating agents inspected replay, commit boundaries, async probes, provenance, ordering, recovery and cleanup. |
| Canonical bidding, final signing fence and finalized-order recovery | Coordinating agent, with backend-authority agent owning SQL persistence | TLS/identity agent inspected the final typed order, lease acquisition, effective policy, completion uncertainty and recovery-only startup; backend-authority agent reviewed the shared contracts. |
| Browser reconnect, operation recovery, Admin sessions and canonical policy display | Coordinating agent | TLS/identity and native-runtime agents inspected ticket handling, public DTOs, safe rendering, reconnect and recovery semantics. |
| Content isolation and text-chat transport reuse gate | TLS/identity agent | Coordinating and native-runtime agents independently inspected CSP, opaque media frames, peer authentication, resource bounds and delivery admission. |

### Production findings and resolutions

The following findings concern production source. The linked tests exercise the
specific correction; a unit test using a double is not represented as a real
browser, broker, marketplace or packaged-runtime result.

| Finding | Resolution and verification boundary |
| --- | --- |
| P1: Gateway connections, bodies and idle streams lacked complete resource bounds. | The native server now applies contract-owned connection and request limits, bounded upstream waits, stream idle expiry and periodic session revalidation even without events. Native server tests and the separate installed-runtime gate own execution evidence. Revalidation does not retract bytes already admitted or buffered. |
| P2: Nested accepted writes could cache an intermediate repository result and skip later writes on replay. | [Accepted-operation persistence](../../../backend/src/infra/security/sqlite-accepted-operation.ts) now keeps the complete synchronous use-case result with the outer transaction. Repositories participate through subtransactions; asynchronous work cannot escape that boundary. [SQLite regressions](../../../backend/src/infra/security/sqlite-accepted-operation.test.ts) and [canonical-policy tests](../../../backend/src/infra/security/bidding-transactions.test.ts) cover atomic multi-write behavior and receipt replay. |
| P3: A same-revision change of canonical collection identity could invalidate a signed policy without blocking its effective display. | The signing lease binds the full policy digest and job revision in the acquisition transaction. Changed collection identity invalidates jobs, and old-digest leases block acknowledgement/effective status even if the numeric revision is unchanged. Canonical-policy tests exercise identity drift between acknowledgement and acquisition and while a lease is active. |
| P4: A finalized block-number read could use a different fork through weighted RPC endpoints. | Order-finality reads bind the contract call itself to the finalized block hash with `requireCanonical: true`, verify the chain, and check endpoint agreement. Tests cover hash binding, wrong chain, disagreement and unsupported hash-bound calls with no height fallback. This retains trust in configured RPC responses; no live-chain transaction was performed. |
| P5: A late uncertain/rejected completion after chain reconciliation could remain in the signer's retry queue forever. | Lease completion returns the already resolved expired/cancelled/filled outcome for late completion retries. Canonical-policy tests preserve the terminal chain result across late submitted, uncertain and rejected-before-sign reports. Unknown outcomes remain blocking until actual evidence resolves them. |
| P6: An external OpenSea identity probe left an ownership/rebinding race before commit. | [Sync orchestration](../../../backend/src/application/use-cases/collections/start-opensea-collection-sync.ts) rechecks chain, collection ID, contract address, mutable status and slug ownership inside the mutation unit. [Regressions](../../../backend/src/application/use-cases/collections/start-opensea-collection-sync.test.ts) claim the slug or replace the collection between probe and commit and verify no state/queue mutation. |
| P7: Outbox ordering, provenance and message identities could fail across retries. | [The durable outbox](../../../backend/src/infra/queue/sqlite-backend-command-outbox.ts) orders by a SQLite sequence, adds a persisted unique command ID to broker message IDs, quarantines malformed or unrelated provenance, and uses owner/generation fences for settlement. [Catalog tests](../../../backend/src/infra/security/catalog-accepted-operation.test.ts) cover same-timestamp ordering/identity, rollback, restart replay, stale-owner settlement and invalid-head progress. Broker delivery remains at-least-once; bounded broker deduplication is not an exactly-once effect guarantee. |
| P8: Mutable invocation input could change between digest admission and execution. | [Application authorization](../../../backend/src/application/security/authorized-application.ts) snapshots input before awaiting acceptance. Its [regression](../../../backend/src/application/security/authorized-application.test.ts) mutates a nested caller object while acceptance waits and verifies the admitted snapshot is executed. Browser requests likewise serialize their input before asynchronous work and reuse those exact bytes on retry. |
| P9: Publisher errors and shutdown could strand work or a connection created after stop. | [Publisher ownership](../../../backend/src/infra/queue/backend-command-publisher.ts) catches claim/settlement failures, retains durable work, bounds connection establishment and closes again after its loop joins. The [delayed-connect regression](../../../backend/src/infra/queue/backend-command-publisher.test.ts) stops during connection establishment and verifies closure without publication. Backend cleanup is registered before publisher construction and closes on listener/startup failure. |
| P10: Purge could race queued work or erase recovery evidence. | [Purge persistence](../../../backend/src/infra/collections/sqlite-collection-purge-repository.ts) blocks pending/claimed backend commands in source development and retains accepted bidding history. Installed purge is explicitly unavailable until a supervisor-owned quiescence protocol proves worker/effect settlement. [Tests](../../../backend/src/infra/collections/sqlite-collection-purge-repository.test.ts) cover retained records and outstanding commands. This is an unresolved product capability, not a completed purge protocol. |
| P11: Text-chat lifecycle could retain a listener after synchronous closure, and SNI admission referenced mutable construction input. | The [application subscription](../../../backend/src/application/use-cases/chat/text-chat.ts) handles synchronous close before starting its timer, with a [regression](../../../backend/src/application/use-cases/chat/text-chat.test.ts). The [peer adapter](../../../backend/src/infra/chat/pinned-tls-text-transport.ts) checks its frozen identity. Validation is per-delivery admission; an already admitted message may arrive after revoke acknowledgement. |
| P12: A later rejected retry or truncated success response could discard an uncertain browser operation ID. | [The browser API](../../../frontend/src/lib/backend-api.ts) retains the ID until a valid successful JSON response, including across session rejection and reload. [Browser API regressions](../../../frontend/src/lib/backend-api-browser.test.ts) exercise lost-response retries followed by 401/403/404/409, truncated successful JSON and mutable input during CSRF retry. Only input hashes and nonsecret operation IDs are retained in tab storage. |
| P13: A forked child could temporarily extend an identity/trust file lock after the owner left its critical section. | [Storage guards](../../../src-tauri/crates/artgod-runtime-identity/src/storage.rs) now explicitly unlock before closing their descriptor. A deterministic duplicated-descriptor regression reproduces the inherited open-file-description behavior: a second owner is rejected while the guard lives and can acquire immediately after it drops. The test failed before the correction; all eleven identity tests then passed. |

The review also checked that an empty installed bidding grant selects a read-only
recovery loop before creating the writable wallet client, allowance action,
marketplace SDK or command consumer. Recovery does not sign a cancellation and
does not abandon leases based on local time or a timeout. A new native bot start
is needed when previously empty authority later gains enabled jobs.

Browser ticket redemption removes the fragment before its asynchronous redemption
request. Native admission opens the ticket URL itself and returns only status
metadata to Admin; it does not return the URL, a session token, bootstrap material
or private keys through the WebView DTO. Admin renders identity, scope and policy
values as text. The locked browser workspace stays mounted for draft recovery,
while authorization continues to be enforced by native/backend owners.

### Production evidence and remaining limits

The reviewer inspected the focused backend security output in
`tmp/backend-authority-final-tests.log`: five files and 22 tests passed, including
the delayed-connection shutdown case. The additional OpenSea ownership/rebinding
regressions appear in the passing `tmp/catalog-security-new-tests.log` run.
The coordinating agent reports 15 passing browser API/recovery tests after the
operation-ID and input-snapshot corrections; their implementation was independently
inspected. Full suite and installed-runtime results belong to the
[production implementation record](06-production-implementation.md), so an
earlier targeted count is not substituted for those later gates.

Five bounded production fixtures have separate retained evidence:

- [Browser identity](evidence/linux-production-identity.json): 32 assertions using
  production certificate issuance and NSS enrollment in isolated Linux Chromium
  and Firefox profiles, including constrained/unconstrained controls for unrelated
  DNS names, child names, IPv4 and IPv6. Certificate validation and browser
  sandboxing stay enabled; host trust and personal profiles are untouched.
- [Content isolation](evidence/linux-content-security.json): 32 Chromium assertions
  against production static-response functions, a built connection page, hostile
  srcdoc/data/HTTPS media and a synthetic wallet provider. The harness uses HTTP
  loopback for this CSP test; it does not establish a real extension journey.
- [Text transport](evidence/linux-text-chat.json): 16 assertions against the actual
  native authority mTLS listener and two real mutually authenticated peer streams,
  with separate peer credentials, role/pin failures, bounded text frames and
  revocation. Chat scopes are fixture-only and absent from installed product
  composition; no chat UI, discovery service or broker credential is exposed.
- [Installed runtime](evidence/linux-installed-runtime.json): 21 assertions against
  the built Userland, native HTTPS authority, compiled backend, synthetic migrated
  SQLite and real NATS. The gate checks actual policy state after a hostile-origin
  mutation, preserves operation/command identity across retries and restart, and
  verifies hard-parent-death containment. Repeated IDs model response-loss replay;
  the separate browser API tests inject network loss and truncated response bodies.
  No domain worker, wallet or external RPC runs.
- [Broker roles](evidence/linux-runtime-nats.json): 21 assertions against pinned
  NATS 2.14.7, including actual permission violations for cross-role subjects,
  inbox access, malicious consumer filter/update payloads and stale credentials.
  Positive controls exercise production queue delivery and metadata follow-ups.

The [experiment record](05-experiment.md) gives reproduction commands, source
hashes and fixture-specific limits. None of these fixtures alone proves the
complete native approval, packaged installation and normal wallet journey.
Linux Chrome packaging, both macOS architectures, native OS prompts, fresh
installation, upgrade/uninstall, Safari, and real wallet extensions retain their
explicit platform gates. Windows remains unsupported by the trust/containment
implementation. No live wallets, funds, marketplace orders or shared data were
used. Installed collection purge remains blocked, and accepted work can finish
after browser revocation. Same-user credential theft, trusted-process compromise
and same-origin script compromise retain the threat-model limits stated in the
protocol and implementation records.

## Original discovery review, 2026-09-14

Review date: 2026-09-14. An agent independent of the proof-of-concept authors
reviewed the source of [the browser runner](../../../scripts/security/trusted-userland-poc/run.mjs),
[gateway](../../../scripts/security/trusted-userland-poc/gateway.mjs),
[native authority](../../../scripts/security/trusted-userland-poc/native.rs),
[certificate generator](../../../scripts/security/trusted-userland-poc/certificates.py)
and [wire constants](../../../scripts/security/trusted-userland-poc/contracts.mjs),
plus the final recommendation, protocol, TLS/platform and authority/migration
documents. The reviewer authored
the authority/migration inventory earlier; its review is a consistency check,
not a second independent opinion on that document. This is bounded source and
evidence review, not a general security audit of ArtGod.

## Findings and Resolutions

### R1: DNS constraints leave IP-address certificate authority unrestricted

The initial `authority()` certificate builder placed only a DNS permitted subtree
on the test root. That does not constrain an IP-address SAN. A root able to issue
certificates for arbitrary IP literals has greater HTTPS authority than the
single installation identity described by the recommendation. The existing
wrong-DNS-name fixture therefore cannot prove that the root is constrained to
its intended HTTPS identity.

This follows from the separate name-form treatment in
[RFC 5280 section 4.2.1.10](https://www.rfc-editor.org/rfc/rfc5280#section-4.2.1.10).
The issue is the issuer's capability if its signing key is available or stolen;
the initial harness deliberately discards that key and adds trust only inside a
disposable browser environment. No host trust-store exposure was established.

Required resolution: explicitly exclude both IPv4 and IPv6 SAN ranges when the
product intends only a DNS origin, generate otherwise-valid IP-SAN negative
fixtures and verify rejection using the enrolled browser. Keep DNS constraints
and exact origin checks. A DNS subtree permits subordinate names, so document
that capability rather than claiming a root can issue only one exact leaf.
Check relevant certificate purposes and browser enforcement on each platform;
one Chromium result cannot establish OS-wide constraint enforcement.

Resolution: the generator now excludes both complete IP-address ranges and DNS
subdomains beneath the intended hostname. The reviewer inspected the correction
and the passing `run-NkZf0H` result. The same otherwise-valid disallowed DNS,
subdomain and IPv4 leaves fail under the constrained root and succeed under a
separate isolated control root with the same issuer name/key and no constraints.
This isolates the constraint change even where Chromium reports the generic
`ERR_CERT_INVALID`. A separate ordinary hostname-mismatch test also passes.

Status: closed for the tested Linux Chromium experiment. IPv6 exclusion is
verified in certificate-generation source; no IPv6 leaf/browser fixture ran.
Other platforms, certificate purposes and persistent issuer storage remain
explicit production gates. No generalized OS-wide constraint claim is made.

### R2: Exact SNI policy is proposed but not enforced by the initial gateway

The initial gateway validates HTTP Host and Origin but creates its TLS server
without checking `req.socket.servername` or an equivalent SNI admission hook.
The TLS/platform proposal calls for exact Host/Origin/SNI handling. The mismatch
does not, by itself, bypass the session check: a raw client still needs an admitted
session, and an ordinary browser still validates the server certificate. It is
nevertheless an unimplemented boundary and missing negative test.

Required resolution: define and enforce the canonical SNI policy, including
missing SNI for non-browser clients, or explicitly narrow the experiment's claim
and retain the policy as an implementation gate. Test wrong and absent SNI with
the correct HTTP Host so the Host check cannot conceal the missing check.

Resolution: the gateway now rejects `req.socket.servername !== HOST`. The raw
test makes a fresh TLS connection without SNI while retaining normal certificate
verification against the intended DNS hostname, then sends the correct HTTP
Host. It receives 403 in the passing `run-NkZf0H` evidence. Disabling connection
reuse prevents a prior SNI-bearing TLS connection from hiding the negative case.

Status: closed for this implementation and bounded test. A different nonempty
SNI follows the same rejecting comparison in source; that separate HTTP case
was not executed. An ordinary validating client using the wrong server name
rejects the certificate before HTTP, so certificate validation must not be
disabled merely to force a gateway response.

### R3: Browser fetch failure alone could conceal a successful mutation

The initial hostile-origin test sent an invalid empty object and accepted a
browser fetch error as rejection. CORS can block reading a response after a
mutation succeeds; invalid domain input could also hide an absent authorization
check. That test did not establish that a valid hostile command left state
unchanged.

Resolution: the runner now submits valid scope/value JSON from the hostile page,
reads protected state through the admitted browser before and after the attempt,
and compares the complete result. It also sends a simple `no-cors` request with
the otherwise-valid payload and verifies unchanged state. Both assertions pass
in `run-NkZf0H`. Separate raw requests carrying a valid session cookie but wrong
or missing Origin are rejected, covering the server check independently of
browser CORS, SameSite or local-network permission enforcement.

Status: closed for the exercised mutation and browser cases. This is not blanket
coverage of production routes or every cross-origin request variant.

## What the Experiment Can Establish

The structure supports a real, bounded native-controlled experiment:

- Rust owns admission, tickets, scopes, expiry, revocation and synthetic state.
  It processes authorization and each harmless write in one event loop. A write
  admitted after a processed revocation cannot succeed through a gateway-only
  storage path because the gateway has no such path.
- Native control and gateway requests arrive on different inherited pipes.
  `dispatch` rejects gateway attempts to admit/revoke sessions or control the
  native process. This demonstrates a capability boundary under the assumption
  that the attacker cannot inspect or steal those pipe descriptors or control
  the trusted processes.
- A browser receives its pairing proof in a Secure, HttpOnly host cookie. Native
  admission binds a single-use ticket to the proof's hash. Redeeming a captured
  ticket with another browser proof fails and consumes the ticket. This prevents
  ticket-only theft from granting a different client a session, while permitting
  denial of service by someone who obtains the ticket.
- The same admitted session can request two different synthetic subsystem
  operations; native scope checks can deny one while allowing the other. This
  demonstrates reusable session authorization without another Admin manifest.
- Native restart loses the in-memory tickets/sessions, and native death closes
  the gateway's authority pipe. A passing browser/process run can substantiate
  rejection of old cookies/tickets and listener closure.

The runner explicitly identifies the harness parent as a **test operator** on
the native control pipe. `admit()` reads the pairing challenge using Playwright,
sends `ADMIT` to Rust and drives the ticket URL with `page.goto()`. This is actual
native authorization, but it does not implement Tauri command permissions, a
human approval dialog, a default-browser launcher or a production pairing UX.
The passing real-browser sequence satisfies the requested isolated
native-authority feasibility slice; it cannot be presented as a tested Tauri UI
flow.

The harmless backend writes are in-memory synthetic configuration/message
records inside Rust. They demonstrate enforcement at an effect owner, not
integration with ArtGod's TypeScript use cases, SQLite transactions, signer,
broker or future P2P runtime. The migration plan must retain those distinctions.

## Residual Risks and Untested Cases

| Boundary                              | Source/evidence assessment                                                                                                                                                                                 | Required claim limit or production gate                                                                                                                                                                                                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client credential theft               | The runner deliberately copies a live cookie and shows a raw client can use it with forged Origin. Pairing proof and ticket together likewise permit redemption.                                           | An unauthorized local client with network access is distinct from a client that can read browser cookies/profile, native pipes, process memory or server keys. Same-user filesystem access is not excluded merely by saying full-machine compromise is excluded.                             |
| Trusted gateway compromise            | The gateway receives both proof and session cookie, serves authorized scripts and has the server key.                                                                                                      | It is part of the trusted computing base. Rust admission prevents the gateway from minting arbitrary native grants, but cannot stop a compromised gateway from exercising sessions that traverse it.                                                                                         |
| Native-to-browser ceremony            | Test automation obtains the challenge from the correct browser, then sends the ticket to that same browser context.                                                                                        | Production must authenticate this association and show the canonical installation/scope. A user tricked into approving an attacker's challenge is outside what the automated association proves. Launch-channel theft alone is mitigated by proof binding; complete credential theft is not. |
| Browser profile scope                 | Cookies are host-scoped and shared across tabs; ports do not isolate them. The two-runtime fixture intentionally reuses one test hostname/certificate.                                                     | Describe the scope as the selected profile and canonical origin, not a single tab. Production uses a unique installation hostname and one canonical origin; this harness does not establish independent installations sharing a hostname are isolated.                                       |
| Streams and revocation                | The SSE loop checks native authorization before each heartbeat and eventually closes on rejection. A `CHECK` response and the later HTTP frame are separate events.                                        | Do not claim zero bytes or zero frames after a revocation acknowledgment. Reads already admitted or bytes already buffered can arrive later. Define bounded closure and prevent newly admitted protected frames after revocation; test expiry, restart and slow-client behavior separately.  |
| Accepted work                         | Rust linearizes its synthetic writes with revoke and retains prior effects during that process.                                                                                                            | This does not prove an atomic distributed authorization/SQLite commit boundary, durable operation receipts, cancellation, outstanding-offer handling or signing fences. Keep `BKL-064`/`BKL-065` dependencies open.                                                                          |
| Certificate renewal                   | The test issuer key is never persisted, and each run creates a new disposable root.                                                                                                                        | Offline leaf renewal, safe persistent issuer storage, installer consent, upgrade, expiry repair and trust removal remain design/platform gates.                                                                                                                                              |
| Hostile content                       | The runner checks one peer-markup fixture rendered as text and a Trusted Types string sink.                                                                                                                | Useful targeted checks, not an audit of production Userland, all DOM sinks, rich text, extensions, media frames or service workers. Same-origin injected script can use the admitted session without reading its HttpOnly cookie.                                                            |
| Wallet compatibility                  | The runner starts no wallet extension and performs no provider discovery.                                                                                                                                  | State source-supported browser-extension feasibility; do not claim a tested normal-wallet journey. A disposable extension/provider discovery and rejected-request test is still needed for supported product browsers.                                                                       |
| Internal services and alternate lanes | The PoC owns only its gateway child and native synthetic state.                                                                                                                                            | It does not authenticate real NATS roles, worker/CLI entry points, readiness or direct SQLite consumers. The [authority inventory](03-authority-and-migration.md) identifies the production cutover gates.                                                                                   |
| Availability                          | Native frame size, record count and reader queue are bounded, but the gateway RPC pending map and concurrent connections/streams have no explicit admission cap. An RPC wait lacks an independent timeout. | No denial-of-service resistance claim. Add bounded request/concurrency admission, deadlines, backpressure, reserved recovery capacity and load tests before production use.                                                                                                                  |
| Child environment                     | The proof launches trusted local executables using inherited environment.                                                                                                                                  | It does not validate production environment sanitization, executable integrity or key-store isolation. Retain existing secret-recipient checks and add generation/role admission.                                                                                                            |

## Evidence Acceptance

The reviewer inspected `tmp/trusted-userland-poc/run-NkZf0H/evidence.json` and the
retained [successful snapshot](evidence/linux-chromium.json): all 42
browser/process assertions passed on Linux x64 using Chromium 148.0.7778.96,
Playwright 1.60.0 and TLS 1.3. Its native test output records ten passing tests.
The reviewer independently recomputed the six source/contract SHA-256 hashes and
confirmed each matches this evidence. This binds the verified result to the
delivered PoC source, including the shared scope contract. Initial failed runs
remain retained diagnostics, not evidence of a verified browser chain.

A source assertion named `PASS` is not execution evidence. The reviewer compared
the assertions with their implementation, including the constrained/unconstrained
root control, fresh missing-SNI connection, state comparison for hostile writes,
actual native control channel, expiry/replay checks and restart/parent-death
paths. The final revision contains a shared scope vocabulary consumed by
both Rust and JavaScript rather than a separately maintained permission list.

The claimed browser chain must include a clean browser rejecting unenrolled
trust, an enrolled browser loading the locked page with certificate validation
enabled, native admission, successful harmless writes, and revoked-session
rejection. Wrong issuer, expiry, name mismatch and root-constraint rejection are
different TLS checks. In particular, testing a wrong DNS leaf against the intended
host can fail hostname validation before exercising name constraints; the
separate matching-outside-host test is necessary.

The run's explicit `ignoreHTTPSErrors: false`, absence of certificate-bypass
flags, project-owned profile and namespace-mounted NSS database are appropriate
test design. The namespace hides the personal home and restores only experiment
state and browser binaries. The supported production browser's trust-store
enrollment and sandbox remain separate acceptance criteria.

The final recommendation, protocol and
[requirement-by-requirement acceptance record](05-experiment.md) retain these
limits. The three material findings are resolved for the reviewed experiment;
no additional native-admission bypass was found in this bounded review. This is
not a proof that no vulnerability exists.

The evidence supports discovery acceptance: demonstrated Linux feasibility, a
conditional architecture recommendation, explicit residual assumptions and an
implementation plan. No production security cutover is authorized or justified.
Production readiness, other platforms, real wallets and the Tauri approval/launch
ceremony remain unproven until their named gates pass.
