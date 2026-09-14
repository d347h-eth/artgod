# Independent Adversarial Review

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
