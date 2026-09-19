# Native-owned browser session protocol

This is the recommended protocol and its bounded
[experiment](05-experiment.md). Values below are proposed contracts, not existing
production APIs. The test harness owns its vocabulary in
[contracts.mjs](../../../scripts/security/trusted-userland-poc/contracts.mjs) and
[native.rs](../../../scripts/security/trusted-userland-poc/native.rs). Production
Rust/TypeScript bindings must be generated from one wire-contract owner.

## Installation identity and trust boundary

Native setup generates installation-specific keys and an unpredictable hostname
under `.localhost` where resolution is verified. It enrolls only the installation's
public trust material before any browser handoff. The gateway binds numeric
loopback; the URL uses the canonical certificate hostname and reserved port.
Browser TLS validates the chain, time, and hostname normally on every connection.
Native recovery is available without a working browser session.

Native owns the issuer and runtime identity lifecycle. Prefer TLS termination
inside Rust in production to avoid distributing the browser-server key. The
experiment uses a native-spawned Node HTTPS child and private inherited pipes;
that child and its TLS key are explicitly in the trusted computing base. It is
a credible alternative boundary, not proof that arbitrary gateway code can be
confined by session authentication. Native readiness uses the owned pipe, not
an unauthenticated port probe. Production must verify resource integrity and
current child ownership before trusting that pipe endpoint.

The intended protected principal is one admitted browser profile at the exact
installation origin, with a random session ID, generation, expiration and allowed
action families. It is not a tab or an individual click. Cookies are host-scoped,
not port-scoped: enforce one canonical gateway origin and do not issue the same
hostname/key to unrelated services. Separate installation hostnames avoid cookie
collisions. Browser sessions never confer Tauri IPC, wallet export, generic shell,
SQL, or broker administration permissions.

## Bootstrap ceremony

1. The operator opens verified native ArtGod. Native verifies its gateway and
   opens the canonical HTTPS origin. A bookmark may also open the locked page.
   No HTTP discovery redirect, downloaded unauthenticated script, warning bypass,
   query bearer, or server key shared between installations is involved.
2. Over validated HTTPS the gateway creates a random 256-bit browser pairing
   proof in a Secure, HttpOnly, SameSite=Strict, host-only `__Host-` cookie. The
   locked page displays its SHA-256 challenge. The proof never enters page script.
3. The operator transfers/selects that displayed challenge in native session
   controls. Native shows the canonical installation/origin, scope and duration,
   then grants one session. This is a once-per-session control, not approval of
   every bot or command. The experiment's Playwright operator reads the visible
   challenge and drives the actual Rust control pipe in place of an unimplemented
   native dialog. It does not claim to test Tauri IPC or the system browser opener.
4. Rust generates a 256-bit, single-use ticket bound to that challenge, scope,
   native generation and deadline. A native launch/return URL carries it in the
   fragment to the same browser profile. The bundled page reads the fragment,
   immediately removes it with `history.replaceState`, then sends an HTTPS JSON
   POST to exchange it. No request URL, referrer, or application log contains it.
5. The gateway hashes the HttpOnly pairing cookie and forwards ticket plus
   challenge over its private channel. Rust consumes the ticket before checking
   the proof. A mismatch, expiry, previous generation or reuse fails closed.
   Failed redemption consumes the ticket; native must issue a fresh one.
6. On success the gateway sets a separate random opaque HttpOnly secure session
   cookie. It returns no reusable session secret to JavaScript or local storage.
   Every protected read and action resolves the session in native authority and
   checks its scope and current state before reaching the use case.

The prototype displays the full challenge; a production ceremony needs native
UX validation for transfer/selection and wrong-profile recovery. A short display
code must not silently replace the proof's entropy or enable guessed admission.
The simplest release candidate uses copy/paste or a native-owned pending-request
selection with exact challenge comparison. An unsolicited request does not gain
authority merely by appearing in a pending list. Native selection must remain an
intentional operator action tied to the trusted browser page.

The ticket is bound to the browser proof: stealing only the native return URL
cannot redeem it in a different client. It can still cause denial of service by
consuming it. A malicious browser profile that steals both cookies, an extension
with cookie access, or memory/descriptor access to the native process falls into
the explicit credential-access cases below. Clipboard, OS launch, and browser
history behavior are separate leakage surfaces to test during productization;
fragment cleanup does not guarantee erasure of every external history observer.

## Lifecycle and operation semantics

| Event                             | Recommended production contract                                                                                                                                                                                                                                                                                                             | Experiment evidence boundary                                                                                                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope                             | Installation/workspace, native epoch, explicit action families; backend resolves object/chain/collection context and validates domain policy. One session can configure bidding and use chat.                                                                                                                                               | Two scopes and independent harmless state counters; cross-scope denial.                                                                                                         |
| Expiry                            | Initial proposal: 8-hour absolute lifetime and 30-minute interactive idle limit, using monotonic deadlines. Stream heartbeats and background bot work do not refresh interactive idle. Native UI shows actual duration.                                                                                                                     | Configurable absolute 1 ms–1 hour from native ADMIT, including ticket exchange. No idle implementation claim.                                                                   |
| Bootstrap lifetime                | At most 30 seconds, one use, challenge-bound, bounded pending storage; no extension by polling.                                                                                                                                                                                                                                             | Executed short-TTL expiry, mismatch consumption and reuse tests; 30-second ceiling in native source.                                                                            |
| Renewal                           | New native admission at expiry; before expiry the UI can request it without losing drafts. Rotate credentials and retire superseded session atomically. Do not extend forever with background activity.                                                                                                                                     | Fresh admission restores access after expiry/restart. Session replacement/idle policy is a production gate.                                                                     |
| Revoke one / all                  | Native can invalidate one session or all sessions plus pending admission tickets. Reject subsequent checks across every subsystem. Clearing browser cookies is insufficient.                                                                                                                                                                | Actual Rust REVOKE and per-operation checks; native tests cover ALL.                                                                                                            |
| Gateway/native restart            | Fresh epoch and session/ticket stores; no session resurrection from browser storage. Close owned sockets and authenticate new service channels. Require admission again.                                                                                                                                                                    | Same port, certificate and persisted profile; old cookie and ticket rejected, new admission succeeds. Native hard death closes gateway.                                         |
| Persistent connection             | Validate on connect and before each message/subscription/data delivery. Revocation notification closes WS/SSE promptly; do not rely on reconnect alone. Bound in-flight delivery and stale authorization caches.                                                                                                                            | SSE checks before each heartbeat and closes within polling/test deadline. A frame already admitted before revoke can still arrive afterward. WS/P2P transport is unimplemented. |
| Harmless immediate write          | Admission and effect share a defined linearization point. A write completed before revoke stays completed; a later request is denied.                                                                                                                                                                                                       | Rust serial event loop owns both synthetic effect and revoke, avoiding check-then-write races.                                                                                  |
| Queued command                    | Persist immutable principal/policy revision, payload identity and result receipt in the domain transaction. Workers revalidate before effect under a defined fence. Session expiry alone does not identify whether work committed.                                                                                                          | Planned in BKL-052 with BKL-064; no production queue/receipt test claim.                                                                                                        |
| Running automation                | An authenticated Userland command may create durable automation using canonical versioned job configuration. It continues according to its explicit start/stop policy after interactive session expiry. Native "revoke session" stops new interactive commands; "stop automation and revoke" is a separate operation with progress/results. | Recommendation only; no real bots run. This avoids silently stopping or silently granting endless interactive authority.                                                        |
| External effect already submitted | Revocation cannot retract a transaction, signed/broadcast offer, or delivered peer message. Cancel/reconcile only where the domain supports it; preserve uncertain results and lookup IDs.                                                                                                                                                  | Existing bidding limitations retained; experiment has no external effects.                                                                                                      |

### Production acceptance and durable work

The production native authority serializes session acceptance with revocation.
That acceptance is the interactive command's linearization point. An operation
accepted before revocation may finish its database transaction afterward;
revocation rejects subsequent admissions. Backend operation receipts commit with
the owning domain effect and preserve replay across response loss. This is not a
claim that the revocation acknowledgement waits for all previously accepted
database transactions or external effects to finish.

Bidding configuration is authoritative in Userland. Immediately before signing,
the worker validates the current accepted job and acquires a durable lease bound
to the job revision and full policy digest. The lease remains unresolved through
submission. Requested and effective policy revisions are separate while older
signatures or submissions remain unresolved. Session expiry does not stop that
accepted automation; native stop and order reconciliation retain their own
lifecycle and recovery boundaries.

The durations are implementation proposals, not a hidden product dependency of
this feasibility conclusion. The security requirements are bounded expiry,
explicit renewal, no stale epochs, and honest operation/stream semantics.
Changing durations must not change those guarantees.

## Attacker capabilities and residual risk

| Capability assessed separately                                                                                                         | Expected protection                                                                                                                                                | Explicit limit                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hostile website in another origin                                                                                                      | TLS, exact Host/Origin/SNI, SameSite cookies, JSON/content-type and Fetch Metadata checks deny cross-site commands. Verify backend state, not merely fetch errors. | Browser local-network permission prompts are extra friction, not authentication. Resource abuse still needs admission budgets.                                                                                                                |
| Traffic interception or loopback port takeover without installation keys                                                               | Browser rejects untrusted/wrong/expired identity before delivering its bootstrap/session. Native refuses wrong child readiness and private-channel generation.     | Denial of service is possible. TLS authenticates a name and key, not an arbitrary process label.                                                                                                                                              |
| Unauthorized local client, no credential/file/memory access                                                                            | Forged allowed Host/Origin, independent pairing cookies and API requests cannot create native admission. Private native control is not a TCP endpoint.             | A local client can ask for pairing or consume a stolen ticket; it cannot force native selection.                                                                                                                                              |
| Stolen return ticket only                                                                                                              | Challenge binding denies redemption without the correct browser proof. Ticket replay or probing cannot yield an additional session.                                | Ticket theft can cancel the legitimate handoff; reapprove in native.                                                                                                                                                                          |
| Stolen session cookie or browser profile access                                                                                        | Revocation/expiry bounds future use; domain/signer checks still apply.                                                                                             | A copied valid bearer cookie plus forged Origin succeeds in a raw client, demonstrated intentionally. HttpOnly is a JavaScript-read control, not proof-of-possession against local malware.                                                   |
| Gateway/server-key or issuer-key access                                                                                                | Native protected key APIs, installer integrity and narrower issuance reduce exposure; rotate identity/re-enroll on compromise.                                     | The server key enables TLS impersonation; issuer signing access grants its accepted name authority. File mode 0600 does not isolate arbitrary same-user processes. Same-name key theft is outside the claimed listener-impersonation defense. |
| Arbitrary script execution in authenticated Userland                                                                                   | Prevention, media/peer isolation, scope limits and domain/signer validation reduce opportunities/effects.                                                          | Script can issue any request permitted by the live session. This is command-authorizing trust, not untrusted proposals awaiting native review.                                                                                                |
| Compromised privileged native core, browser engine escape, trusted-root-store rewrite, release signing compromise, root/kernel control | No application-level prevention claim.                                                                                                                             | Full-machine compromise excluded. The preceding credential cases are narrower and must not be relabeled as full-machine compromise.                                                                                                           |

Ordinary same-user malware often can read files, process memory, descriptors or
browser credentials without root. The protected-local-client claim deliberately
excludes those capabilities and the experiment demonstrates the consequence of
one stolen credential. Production OS key storage/ACL/containment must identify
which capabilities it actually excludes on each platform.

## Script and peer-content trust

Ship immutable bundled Userland code from the HTTPS origin, with restrictive CSP,
no inline/eval script policy, no external script/CDN dependency, no generic native
bridge and no remotely supplied application modules. Apply Trusted Types where
supported; retain safe construction and sanitization when unsupported. Build and
dependency integrity are part of this boundary. The Svelte production CSP and
existing active media need a dedicated compatibility/security migration gate.

Render P2P text with text nodes. Do not interpret HTML, SVG, Markdown HTML, URLs
or peer messages as local commands. If richer previews are later needed, isolate
them in an opaque-origin sandbox without cookies, scripts, navigation, popups or
native capabilities; use narrow typed messages with source/origin validation.
Keep media on a different credential-free origin or use a nonactive decoding
pipeline. Restrict MIME types, sizes, URL protocols, private-network fetching,
redirects and stalled bodies at the owning adapter. P2P identity authenticates a
peer, not its text or authority to run a local bot.

The proof executes text-rendering and Trusted Types negative checks against
hostile markup. It does not certify the existing frontend, active collection
extensions or real chat UI. A compromised permitted script still has full session
authority; acknowledge that accepted trust decision without reinstating blanket
per-use-case native approvals.

## Protocol sources

The design uses ordinary browser mechanisms documented in
[RFC 6265 cookie semantics](https://www.rfc-editor.org/rfc/rfc6265),
[Fetch Metadata](https://www.w3.org/TR/fetch-metadata/),
[CSP Level 3](https://www.w3.org/TR/CSP3/), and
[Trusted Types](https://www.w3.org/TR/trusted-types/). Session authentication,
runtime generation and application scope remain ArtGod-owned contracts; these
browser standards do not supply native admission or domain authorization.
