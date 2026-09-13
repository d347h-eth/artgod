# Local Runtime Trust

ArtGod runs its backend, workers, database, broker, and desktop UI on the user's
machine. This document owns the current trust boundary and the proposed design
for reducing authority inside that composition. The
[unified backlog](../planning/01-unified-backlog.md) owns priority and status;
authenticated composition and the browser mutation boundary remain `BKL-052`.

Source review: 2026-09-14, against `main` at `adc549a2`. The proposed controls
below are not implemented. This is a source and design review, not evidence
from an exploit test or a packaged security test.

## Current Boundary

The installed desktop has two persistent inbound TCP listeners: backend HTTP
with Userland assets, and NATS JetStream. Both bind numeric IPv4 loopback. The
[port catalog](../ports/01-port-catalog.md) and settings manifest own their
addresses and defaults. Installed desktop does not enable NATS monitoring or
the backend/indexer metrics listeners. Development Vite and hosted deployment
are separate compositions.

Standard backend mode serves reads, the CSRF issuer, and local control routes.
Mutating API requests require an allowed Host, an allowed Origin, and a CSRF
header matching the cookie. A raw loopback client can obtain its own cookie and
token, set both headers, and submit requests without controlling the browser
origin. These checks protect normal cross-site browser requests; they do not
authenticate an ArtGod process. GET requests do not receive the same Host check.
See [backend security](../backend/02-http-security-and-deployment-modes.md).

Public single-collection mode omits the CSRF issuer and control routes, and
constrains collection-scoped API reads to the configured collection.
Health/config, chain-level reads, and cached-media delivery have separate scopes.
The
[Userland request diagram](../diagrams/04-desktop-userland-request-path.md)
describes the current standard-mode path accurately.

### Evidence and authority inventory

| Boundary                   | Current behavior                                                                                                                                                                                                                    | Owning evidence                                                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Browser to backend         | Reads and guarded indexing, collection, customization, ingestion, and bidding mutations share HTTP.                                                                                                                                 | [Route registry](../../backend/src/http-routes.ts), [request checks](../../backend/src/http/common/security.ts), [browser client](../../frontend/src/lib/backend-api.ts) |
| NATS                       | Rust starts a loopback server with JetStream and storage arguments, without authorization or TLS. Clients share a URL without distinct role credentials.                                                                            | [Supervisor](../../src-tauri/src/runtime/supervisor.rs), [queue adapter](../../indexer/src/infra/queue/nats.ts)                                                          |
| Readiness                  | TCP probes and unauthenticated runtime-health JSON establish responsiveness, not the identity of the current child.                                                                                                                 | [Supervisor](../../src-tauri/src/runtime/supervisor.rs)                                                                                                                  |
| Core child environment     | Core spawns inherit ambient variables and overlay the broad desktop configuration map. Bot spawns clear ambient variables but still receive that broad configured map.                                                              | [Runtime config](../../src-tauri/src/runtime/config.rs), [supervisor](../../src-tauri/src/runtime/supervisor.rs)                                                         |
| Native prompt              | Rust owns prompt launch, bounded requests, secret handling, and owner liveness. Its launcher still inherits environment; native shell-plugin sidecar resolution is actively used.                                                   | [Wallet security](03-wallet-keystore-and-bot-unlock.md), [runtime pipeline](01-tauri-build-and-runtime.md)                                                               |
| Admin WebView              | One configured window receives core-default permissions and no shell permission. Application commands are globally registered; there is no application-command permission manifest. Runtime logs and status also use global events. | [Capabilities](../../src-tauri/capabilities/default.json), [app registration](../../src-tauri/src/lib.rs), [supervisor](../../src-tauri/src/runtime/supervisor.rs)       |
| Release integrity          | Runtime hashes protect the key-bearing Node/trading closure. macOS also signs the app and nested artifacts and verifies the finalized Universal 2 package. Other runtimes lack that same inner hash admission check.                | [Build/runtime contract](01-tauri-build-and-runtime.md), [wallet recipient boundary](03-wallet-keystore-and-bot-unlock.md)                                               |
| Native authorization reads | Rust loads canonical bidding collection data over backend HTTP before and after native review. Those reads are security inputs even though they do not mutate state.                                                                | [Bot commands](../../src-tauri/src/wallet/tauri/bot_commands.rs)                                                                                                         |

A stale or hostile listener can answer a port/health probe. Release signatures
authenticate distributed artifacts, not the process currently serving a port.
A role or build identifier returned by an unauthenticated endpoint adds no
identity proof.

### Wallet and bidding guarantees

Wallet passphrases and private keys do not cross HTTP. Rust owns encrypted
keystores, native review, and one-shot secret delivery into the integrity-checked
trading recipient. The signer enforces the reviewed collection and per-offer
limits. Existing bot-start generation fencing and prompt containment must remain
intact throughout this work.

Userland and loopback requests remain untrusted job proposals. Current
authorization does not bound the aggregate number of jobs, outstanding offers,
or cumulative spending. Pausing or archiving may enqueue cancellation, which is
intentionally available for previously tracked orders outside the placement
mandate. An accepted API mutation does not prove marketplace cancellation
completed. The [wallet threat model](03-wallet-keystore-and-bot-unlock.md) and
[bidding runtime](../trading/01-bidding-runtime-and-jobs.md) own these guarantees
and accepted alpha risks.

Direct writes to SQLite/app-data, access to process memory, arbitrary execution
in privileged Rust/Admin, and replacement of both trusted executable and runtime
are outside the current public-alpha security boundary. A restricted NATS
credential cannot restrict a runtime's direct SQLite or filesystem authority.

### Adjacent findings

- Installed allowed origins still include Vite development origins. Remove
  them from release configuration only after giving Tauri development an
  explicit owned configuration path.
- Untrusted media-source reads have byte limits, but no complete private-address
  policy. The shared request timeout ends at response headers; body consumption
  also needs a deadline and cancellation. Cover redirects, DNS changes,
  oversized/stalled bodies, decoding, and concurrency. Reuse
  [media source handling](../../shared/media/token-image-cache-source.ts) and
  [HTTP resilience](../../shared/network/http-fetch-resilience.ts).
- The [hosted runbook](../deploy/01-web-hosted-read-only.md) already requires
  disabling public ingress during standard-mode bootstrap and rebuilding both
  frontend and backend before reopening it. The remaining gap is enforced
  isolation, not missing instructions. A permanent private operator adapter
  would avoid switching the public composition.
- Enabled local/deploy metrics need a network-specific exposure review. A
  wildcard listener in a container attached to several networks remains
  reachable on every interface; adding an observability network alone does not
  isolate it from public-edge peers.
- The installed Admin CSP allows loopback connections on arbitrary ports.
  Moving private reads and controls to native transport creates an opportunity
  to remove this network authority.

Private-address rejection applies to untrusted media/metadata fetches. It must
preserve explicitly configured operator-owned local RPC nodes and private
gateways through their own typed policies. A blanket ban across all outbound
networking would break supported local operation.

## Current Limits and Future Direction

The recommended direction is a read-only system-browser surface plus separately
admitted native controls, with Rust owning authenticated composition identity.
It avoids installing browser trust roots. It remains a proposal: the transport,
control-surface isolation, bidding consent policy, and platform lifecycle spikes
below must settle their concrete contracts before dependent code is written.

Keep the current alpha's accepted risks visible until each replacement gate
actually passes. Completing environment cleanup or introducing TLS alone does
not establish strict composition.

### Threat model for the proposed boundary

| Principal or attacker                                                          | Target guarantee                                                                                        | Explicit limit                                                                                                               |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Ordinary remote page (T0)                                                      | Cannot invoke privileged local actions.                                                                 | Browser protections remain necessary during migration; read workloads still need limits.                                     |
| Compromised system-browser Userland or extension (T1a)                         | Can use admitted reads, but cannot invoke backend controls, native commands, or NATS.                   | Local browser HTTP still lacks authenticated server identity and can present deceptive content.                              |
| Compromised bundled control JavaScript (T1b)                                   | Can exercise only granted context/action capabilities, within enforced domain policy or native consent. | It can invoke every granted command without a real user click. Capability confinement does not make its content trustworthy. |
| Loopback client without private-file/process-memory access (T2)                | Cannot impersonate a current service, satisfy readiness, or gain control/NATS permissions.              | Private directories and credential secrecy are assumptions of this tier, not defenses against arbitrary same-user malware.   |
| Same-user filesystem/process access or compromised runtime (T3)                | Narrow inputs, permissions, and containment reduce exposure.                                            | Shared process memory, SQLite, host credentials, and authorized effects remain outside ingress isolation.                    |
| Root, kernel, privileged Rust compromise, or compromised release pipeline (T4) | No application-level prevention claim.                                                                  | Host and supply-chain controls are separate boundaries.                                                                      |

A compromised Admin WebView already has powerful capabilities and is not granted
the T1b confinement guarantee. New controls must not inherit that authority.
JavaScript compromise is distinct from a native WebView-engine escape.

### Proposed topology and capability ownership

```mermaid
flowchart LR
    B[System browser] -->|admitted reads| R[Loopback read adapter]
    A[Admin WebView] -->|runtime and wallet commands| S[Rust native services]
    A -->|typed operator queries and actions| G[Rust control client]
    U[Restricted control WebView] -->|typed context and admitted actions| G
    S -->|owns caller admission and current generation| G
    G -->|authenticated private transport| C[Backend control adapter]
    R --> UC[Existing application use cases]
    C --> UC
    UC --> D[(SQLite)]
    UC --> Q[NATS outbound adapter]
    S -->|launch identity and role configuration| N[NATS]
    Q -->|role authentication and pinned TLS| N
    W[Workers and trading] -->|scoped role connections| N
    W --> D
```

This is an ingress separation within the existing backend process and use-case
graph. It does not create memory isolation between its read/control adapters.
Splitting the backend into separate OS principals or database roles is separate
work requiring its own threat and storage design.

| Surface                    | Admitted operations                                                                         | Denied authority                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| System browser             | Classified public/local exploration reads and shipped assets.                               | Private context, control actions, credentials, Tauri IPC, and NATS.                                                            |
| Restricted control WebView | Typed canonical context reads; explicitly granted proposals or requests for native consent. | Generic network/path forwarding, wallet custody, runtime/config changes, destructive operator actions, and Admin events/state. |
| Admin                      | Existing runtime/wallet/config controls and explicitly migrated operator use cases.         | Generic shell, SQL, NATS, or arbitrary HTTP access.                                                                            |
| Rust client                | Authenticate caller, manage bounded protocol/approval lifecycle, forward typed requests.    | Business pricing, persistence, marketplace orchestration, and aggregate budget rules.                                          |
| Backend control adapter    | Authenticate Rust, enforce its admitted action/context, translate to application contracts. | Anonymous browser admission or concrete adapter shortcuts.                                                                     |
| Each NATS client           | Exact required queue, reply, delivery, and narrowly justified management subjects.          | Other roles' work, unrestricted inboxes, and broad administration.                                                             |

Do not add a generic native request tunnel whose method/path/body is chosen by
the WebView. Keep use cases transport-independent. Generate the shared
serialized control vocabulary/bindings from one owner where Rust and TypeScript
must agree; do not generate or duplicate business-domain models merely to make
their normal fields identical.

### Classify effects and cost, not HTTP verbs

Replace the broad route-registration flag with one backend-owned classification
consumed by composition and tests. Record each route's callers, deployment modes,
private/public data, durable effects, background work, and resource limits.
Suggested classes are public read, local read, private control read, proposal,
operator/destructive action, and authenticated health; implementation owns their
serialized vocabulary.

Some POSTs resolve targets or estimate media size; some GETs do RPC, probe NATS,
or populate derived caches. Here, read-only means no admitted operator, job,
policy, or marketplace mutation. Bounded derived-cache maintenance is allowed
when explicitly classified. It does not mean zero network traffic or memory
writes. Protect expensive public reads with bounded concurrency, response/body
limits, deadlines, cancellation, and cache admission.

All HTTP methods, including health/static/error paths and framework-generated
OPTIONS/HEAD routes, need an intentional Host policy. Public scope guards still
apply independently. Classify cached-media delivery separately and test its
intended scope; API collection guards do not automatically protect static routes.
Test both absence of control routes and absence of business write/enqueue calls
from read use cases. Host validation is defense in depth, not T2 identity.

## Proposed Transport and Runtime Identity

### Private control transport

Spike owner-restricted Unix sockets on Linux/macOS and an explicitly ACL'd named
pipe on Windows. Node supports IPC listeners and Fastify can listen on a path;
that does not itself establish caller or server identity. Verify the repository's
pinned versions and packaged Rust client together, using
[Node IPC documentation](https://nodejs.org/api/net.html#ipc-support) and
[Fastify listener documentation](https://fastify.dev/docs/latest/Reference/Server/#listen)
as implementation references.

The spike must select an actual mutual-authentication mechanism. Prefer a
standard authenticated stream protocol, such as mutual TLS over a compatible
private stream; a supervisor-created inherited channel is an alternative only
if peer ownership, framing, reconnect, and generation fencing are demonstrated.
Do not substitute a self-reported boot ID or a readable socket name for proof,
and do not invent a custom cryptographic handshake.

If private transport cannot satisfy the supported-platform gates, use a
separate numeric-loopback mTLS control listener with pinned server identity and
a distinct Rust client identity. This is the explicit fallback, never a silent
runtime downgrade. It must not share the browser listener or browser trust
store. The port catalog and exposure tests must reflect the chosen topology.

For filesystem endpoints, specify short path limits, private-parent ownership,
symlink-safe creation, permissions before admission, and safe stale-path cleanup.
Never unlink an endpoint merely because its filename looks like ArtGod. On
Windows, verify pipe creation and impersonation/squatting behavior and the
effective ACL rather than assuming Unix mode bits have equivalents.

### Generation, readiness, and shutdown

Use the existing core supervisor restart/invalidation owner. Each start attempt,
including automatic retry, receives fresh service identity and a generation
bound to existing bot-start leases; do not create an independent restart
coordinator. Credentials remain outside editable config, browser data, command
arguments, logs, and diagnostics. Prefer inherited handles; any required
reconnect files live in a private generation directory.

Each peer must prove possession of the expected current credential, role, and
protocol compatibility. The authenticated peer's build ID is consistency
evidence, not remote attestation that its memory is untampered. Artifact
verification at launch supplies the separate file-integrity check.

Readiness requires:

1. the expected spawned child is still live;
2. the private peer authenticates for the current generation and expected role;
3. backend semantic readiness succeeds;
4. the backend reports successful binding of its expected browser listener
   through that authenticated channel, and bind failure cannot report ready;
5. NATS presents the pinned server identity and authenticates the supervisor
   under its readiness-only role.

A healthy private endpoint alone does not prove the browser port was bound.
Test a fake public listener alongside an otherwise healthy private backend.
The old raw health route, frontend lifecycle probe, and Rust bidding-catalog
HTTP reads must all migrate to the appropriate admitted channel. No security
decision may fall back to the unauthenticated read listener.

For stop, startup failure, core retry, and upgrade, close admission first,
invalidate the generation and pending approvals, cancel or drain bounded
in-flight work, close owned channels/listeners, terminate and reap owned
children, then remove owned credential material. File deletion alone neither
revokes an established connection nor invalidates NATS's loaded configuration.
Previously committed business effects remain committed.

Owner death requires an independently enforced liveness/containment mechanism.
A surviving child cannot rely on the dead supervisor to delete files or revoke
it. The macOS spike must cover ordinary Node children and the upstream NATS
executable; current non-Linux Unix hardening does not establish the full
parent-death guarantee. Bound stop/owner-loss deadlines and test the claimed
cases. No credentials should be introduced under a claimed orphan-prevention
guarantee until that mechanism is proved.

Wrong identity, unsupported protocol, address in use, unhealthy own child, and
timeout are distinct failures. Stop the owned composition and keep control
admission closed, but leave unrelated processes untouched. Choose brief recovery
copy from the actual cause and visible Admin actions. An identity mismatch alone
does not establish that another app is using the port, and reinstall/retry must
never silently disable authentication.

## Proposed NATS Authorization

Use NATS's native authentication, subject permissions, and TLS instead of an
ArtGod authorization protocol. Compile permissions from the queue/domain owners,
with distinct client identities and pinned server trust. The
[upstream authorization reference](https://docs.nats.io/learn/security/authorization)
explains that permissions govern publish/subscribe subjects: omitted permission
blocks and empty lists may be unrestricted. Generate an explicit deny-all
representation for zero grants and test the actual server's behavior.

The current indexer adapter shares one jobs stream, ensures its existence at
connect, creates/updates durable consumers, and uses dynamic push inboxes.
Trading also creates reply/delivery inboxes. A role name and an allowlist of
queue publishes are therefore insufficient.

### Topology and grants

An audited matrix must cover each client's publishes, subscriptions,
request/reply inboxes, delivery subjects, acknowledgement/termination subjects,
and every stream/consumer API it uses. Derive concrete JetStream API subjects
from the existing queue contracts, including readiness and backend health clients.

Prefer a short-lived topology provisioner for fixed streams, consumer filters,
and delivery configuration, followed by bind-only ordinary clients. Startup
becomes server identity verification, authenticated topology provisioning,
provisioner credential revocation, then ordinary runtimes. Provisioner exit alone
does not revoke a server-side credential: demonstrate removal/reload or another
supported revocation mechanism before admitting ordinary clients.

Consumer creation/update permission must constrain the filter and delivery
destination as well as the consumer name. Generic/legacy API subjects can admit
broader request bodies. For any dynamic exception, prove hostile filter,
delivery, stream, and consumer changes are rejected; do not rely only on
application-side validation. If the pinned broker cannot express the desired
constraint, keep that operation in the trusted provisioner.

Allocate role-specific reply and delivery prefixes. Do not grant every client
the default unrestricted inbox wildcard, which would permit cross-role
eavesdropping. Bound any response permissions; test unexpected reply subjects,
spoofed responses, and acknowledgement of another consumer's work.

Use the actual bundled server and client versions for feasibility tests. At the
review baseline these are NATS server 2.10.17 and JavaScript client 2.29.3;
deploy uses the 2.10 image line. Current upstream documentation alone is not
proof a feature exists in those versions. Relevant protocol behavior is visible
in the [pinned JetStream API source](https://github.com/nats-io/nats-server/blob/v2.10.17/server/jetstream_api.go).

Use [TLS server/client verification](https://docs.nats.io/learn/security/encryption)
with no plaintext fallback. Verify the server before sending client credentials,
including reconnect and advertised-server discovery. Broker role grants reduce
message-bus authority; they do not restrict the shared SQLite access held by
these processes.

### Restart and deployment

Rotate identity without deleting durable streams, consumer positions, pending
work, or acknowledgement state. Test interrupted provisioning, credential
reload, old connections, restart with backlog, redelivery, dead letters, and
normal bidding wakes. Bidding wakes remain hints backed by durable commands.

Hosted deployment has no Rust supervisor. It should consume the same role
contract through deployment-managed per-service secrets and its own rotation
adapter. Document this as a hosted deliverable with its own rollout and
verification, not an implicit prerequisite that grants desktop Rust authority
over remote installations.

## Proposed Process and Artifact Boundary

Extend the existing core, bot, and prompt launchers through focused common
policy helpers. Their stdio, secret, GUI, and containment contracts differ.
Role-specific projections belong near typed configuration; the generic launcher
must not acquire business configuration logic.

Every spawn replaces ambient environment and installs only its role's required
inputs. Include an explicitly tested OS/GUI baseline instead of blindly
preserving all launcher variables. Prove that Node, dynamic-loader, tracing, and
integration variables cannot inject behavior before entry. Missing required
inputs fail clearly. The already hardened bot retains its frozen launch and
one-shot secret protocol.

Preserve native shell-plugin sidecar resolution used by the prompt, with zero
WebView shell permission. Removal of that owned dependency is not part of this
hardening.

Define two integrity layers:

- Inner build-generated manifests cover named staged runtime roots, native
  dependencies, and external sidecars. Missing, changed, added, or symlinked
  entries fail admission before the affected executable is started.
- Outer package/signature verification covers the Rust executable, embedded UI,
  bundle metadata, and distribution boundary. It is a release/install check,
  not self-authentication against an attacker replacing the whole package.

Name protected roots and exclusions. Mutable SQLite, cache, config, logs,
credentials, and keystores are not immutable release resources. OS libraries
outside packaged roots remain host dependencies. New app-owned helpers join the
appropriate closure. Pre-launch file checks do not defeat same-user replacement
after verification unless a stronger execution primitive is implemented.

On macOS, preserve the existing Universal 2 signing order: sign the staged
Mach-O artifacts before Rust embeds their hashes; both architecture snapshots
must describe the same final fat runtime bytes. Final package verification
compares against those embedded expectations rather than regenerating expected
hashes from the package being checked. Keep Node entitlements, both Sharp
package pairs, notarization, and mounted-DMG checks on both Intel and Apple
silicon. Extend the existing
[signing helper](../../scripts/build/macos-code-signing.mjs) and
[release workflow](../../.github/workflows/tauri-release.yml).

## Proposed Control Semantics

### Command outcomes and safe retries

Authenticate transport and authorize the action before dispatch, then let the
owning use case protect business invariants. For each operation, define whether
it is a retryable read, naturally idempotent action, or mutation requiring a
durable request receipt. Existing bot outbox commands do not deduplicate inbound
user requests: repeated upserts can advance job revisions and create more
commands.

For receipt-backed actions, bind the authenticated principal class, action,
canonical input, and operation identity. Reusing an identity with different
content fails. Commit the admission/expected-version checks, domain mutation,
outbox work, and receipt in one application-owned transaction port. Add a narrow
result lookup authorized to the same caller scope. Keep business operation
identity durable across composition generations while rejecting old transport
credentials.

A timeout, closed WebView, or cancelled await does not prove rollback. Do not
blindly retry an action that may have committed. Reconcile its receipt or show
an unknown outcome and the exact recovery action. Flows spanning SQLite,
filesystem, NATS, and marketplace effects need explicit durable progress and
compensation/recovery; no blanket exactly-once or distributed-rollback claim.

These requirements extend existing use cases and the
[SQLite contention policy](../development/02-sqlite-write-contention.md).
Transport cancellation controls waiting/admission; durable business cancellation
is a separate domain action.

### Bidding consent decision

Choose the policy before exposing bidding commands to T1b. These options provide
different guarantees:

| Option                                           | Required owner and guarantee                                                                                                  | Remaining limit                                                                                                                    |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Native consent for each proposal change          | Backend resolves an immutable canonical proposal; native UI approves it once; application commit verifies the approved state. | One approved job can continue placing/repricing offers. Consent does not impose aggregate spending or outstanding-exposure limits. |
| Aggregate admission under native-reviewed policy | Trading/application domain owns atomic reservation/accounting and runtime/signer enforcement across jobs and orders.          | Compromised code may consume all authority within the policy; account for that explicitly.                                         |
| Admin-only bidding changes                       | The restricted WebView has no bidding mutation capability; Admin supplies the complete workflow.                              | Existing privileged-Admin and per-offer alpha risks remain.                                                                        |

For the first capability cutover, native proposal consent or Admin-only is the
bounded path if aggregate accounting is not already defined and implemented.
Do not make financial guarantees interchangeable merely because all three
options can confine T1b authority. Product choice is still required.

Native review must bind the action, canonical chain/collection/wallet identity,
normalized values, exact expanded bulk scope or explicitly defined selection
semantics, expected revisions, expiration, and one-use approval. Resolve this
in the owning use case; Rust owns trustworthy presentation/consent and forwards
the result. Recheck or compare-and-set atomically at commit. If relevant tier,
job, selection, or policy state changed after review, require renewed review
rather than silently applying new values.

Native review of a new proposal is separate from wallet unlock and does not
justify asking for a passphrase on every job change. Reuse the maintained native
prompt infrastructure only where its protocol and UX fit; do not route ordinary
confirmation through a secret-bearing contract.

### Aggregate accounting and cancellation

If aggregate admission is selected, its prerequisite design must define wallet,
chain, collection, policy generation, currency, and time scope; distinguish
cumulative fills/spend from outstanding offer exposure; and conservatively
account for prior, unresolved, partially filled, or cancellation-pending orders.
Reserve before signing/submission, reconcile after restart, and release
reservations only on authoritative evidence. Boot rotation, pausing, archiving,
or losing a marketplace response must not reset exposure.

Reuse the collection lifecycle and purge work tracked by `BKL-064` and
`BKL-065`; current purge can delete recovery evidence while external orders
remain live. Preserve reservation/receipt/cancellation records or deny purge
until the required settlement completes. See
[collection lifecycle and purge](../backend/01-api-and-application-architecture.md#collection-lifecycle-controls-and-purge).

Choose cancellation consent explicitly: exact reviewed order identity, or the
job's tracked offer at execution time. Current reconciliation may select a newer
runtime order rather than the ID in the queued command. Exact-order consent
therefore needs runtime enforcement of the approved order/revision through
replay. Job-scoped consent must display that scope honestly.

Keep pause/archive available through Admin or an explicitly reviewed native
path before browser controls are removed. Preserve cancellation of previously
tracked orders outside the placement mandate. Show declaration, cancellation
requested/in progress, failure, and confirmed settlement separately. Stopping a
bot is not proof an external order or allowance disappeared.

## Proposed WebView Boundary and User Journey

A second WebView is a product option, not a security boundary established by
signing a second asset bundle. Prove its isolation before granting it commands.

### Commands, notifications, origin, and content

- Register application commands in Tauri's application permission manifest,
  grant exact commands to exact window/WebView identities, and check the
  framework-supplied caller identity in sensitive Rust handlers. Never accept a
  caller-supplied Admin label.
- Audit effective capability unions, not just individual files. Do not grant
  lower-trust code window creation/relabeling or other ways to acquire Admin's
  identity. Unmatched windows must fail both app and core/plugin admission.
- Private notifications use channels established by admitted commands or
  another verified recipient-admission mechanism. Do not treat
  `emit_to(label)` as recipient authorization: unrestricted listeners can
  select another target. Deny generic event listening that could observe private
  data, deny unnecessary emit/emit-to, and test disclosure and spoofing.
  Do not broadcast Admin logs/config/private status globally. Event payloads
  are data, never authorization.
- Prove cross-WebView origin and state separation: storage, cookies,
  BroadcastChannel, workers, popups, and opener access. Separate paths or
  labels alone do not prove isolation. Choose a compatible isolated or
  nonpersistent context on macOS 13.5; do not assume newer persistent data-store
  APIs exist at the minimum supported version.
- Keep privileged code on embedded application origins. Deny remote/loopback
  navigation, redirects, subframes, arbitrary evaluation, and unowned network
  access. Treat CSP as application-wide until a different enforced policy has
  been demonstrated for the pinned runtime.
- Render untrusted NFT HTML/SVG/media outside privileged origins and command
  contexts. A canonical cache key authenticates an identifier, not its content.
  Prefer passive media in control UI; full active previews need an unprivileged
  renderer or the system browser. Reusing Userland components must not import
  their active-content authority.
- External links use a narrow validated opener and never transfer the
  privileged window identity. All allowed custom schemes, IPC origins, and
  media adapters need explicit ownership and tests.

Tauri documents the default application-command behavior and capability unions
in [Capabilities](https://v2.tauri.app/security/capabilities/). Its
[event documentation](https://v2.tauri.app/develop/calling-frontend/) distinguishes
global and targeted delivery and warns that event data does not receive the
same fine-grained capability control. These are separate admission surfaces.

### Operation ownership and recovery

| User operation                                                           | Proposed destination and gate                                                                                                             |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Public exploration and admitted market reads                             | System browser, with bounded read effects.                                                                                                |
| Private jobs, tiers, settings, active authorization, and runtime context | Typed native queries to the restricted control surface or Admin. Rust authorization preparation uses authenticated canonical queries too. |
| Create/modify/activate jobs, change tiers/settings, or bulk reapply      | Chosen bidding policy; every resulting job change is covered, including indirect bulk effects.                                            |
| Pause/archive and cancellation                                           | Admin or native-consented path with declared cancellation scope and durable result tracking.                                              |
| Collection customization                                                 | Narrow collection capability with canonical validation and bounded inputs.                                                                |
| Bootstrap, backfill, ingestion, purge                                    | Admin or private operator adapter; preserve lifecycle/recovery prerequisites.                                                             |
| Wallet/config/runtime/bot lifecycle                                      | Existing Rust/Admin ownership and native review where required.                                                                           |

For each migrated operation:

1. Establish the entry state and canonical human-readable identity, including
   units, per-offer versus cumulative limits, and active authorization.
2. Obtain private context through narrow native queries and mark stale context.
3. Resolve and review the proposed action under the selected policy.
4. Submit once; display admitted/pending/committed or unresolved outcome using
   the durable result contract.
5. Refresh declared and runtime/marketplace state separately and expose the
   precise recovery action when they disagree.

Browser handoff carries bounded, untrusted navigation/draft data. Re-resolve
identity and invalidate armed/approval state. No handoff handler may directly
start a native prompt or execute an action. Test forged, replayed, stale, and
bulk inputs at this boundary.

That is distinct from hostile code already running inside T1b: it can invoke
any command granted to it and cannot attest a real click. A WebView-reported
gesture, double-click state, or focus is not native user consent. Native
approval must occur outside that WebView with bounded prompt concurrency,
cancellation, expiry, replay protection, and access to stop/recovery controls.

Follow the [UI language](../ui/00-user-perspective-and-language.md) and
[interaction](../ui/01-interaction-guidelines.md) guides. Inspect the whole
affected journey in reading order at representative and narrow viewports,
including loading, empty, unavailable prerequisite, edit, validation, review,
pending, active, failure, and recovery states. Do not render a migration
placeholder for a control whose destination is not implemented.

## Delivery Dependencies and Release Gates

These slices describe dependency and review boundaries, not separate backlog
statuses or a promise that every policy decision is settled.

| Slice                   | Owner and bounded deliverable                                                                                                                                   | Prerequisite or exit evidence                                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0A Exposure inventory   | Backend route owner/config/tests: classify callers, effects, private reads, cost, modes, Host policy, and release versus dev origins.                           | Unknown routes fail classification; current workflows and public scope remain covered.                                                                                 |
| 0B Media/network limits | Existing media/network adapters: DNS/redirect policy, whole-body deadline, cancellation, size/decode/concurrency bounds; metrics exposure by actual interfaces. | Negative resource/egress cases and explicit operator-owned private dependency exceptions.                                                                              |
| 1A Process inputs       | Typed runtime config and dedicated core/bot/prompt launchers: replace ambient environment with role projections.                                                | Missing required input fails; unrelated secrets and hostile pre-entry controls are absent.                                                                             |
| 1B Artifact admission   | Existing integrity/resource/signing owners: expand named roots without weakening wallet checks.                                                                 | Tamper tests plus exact final Linux/macOS package checks and Universal 2 signing order.                                                                                |
| 1C Owner loss           | Supervisor/containment adapters: prove bounded ordinary-child and NATS cleanup on supported targets.                                                            | Required before claiming stale credential-bearing services stop on owner death; macOS spike is a blocking deliverable.                                                 |
| 2A Identity/readiness   | Existing restart owner plus private transport adapters: current-generation mutual identity, authenticated health/catalog, binding and revocation.               | 1A/1B, transport decision, and applicable 1C guarantee; fake/stale peer and public-port conflict tests.                                                                |
| 3A NATS roles           | Queue owners, topology provisioner, clients, supervisor: authentication/TLS and concrete grants.                                                                | 2A lifecycle; real pinned-server denial tests plus interrupted provisioning/backlog/reconnect tests.                                                                   |
| 4A Backend control      | Existing use-case graph with private inbound adapter, typed protocol, receipts and result lookup.                                                               | 0A/2A; read ingress cannot drive controls; ambiguous outcomes reconcile without duplicate mutation.                                                                    |
| 5P Bidding policy       | Trading/application/wallet owners plus native consent adapter where selected.                                                                                   | Chosen consent/aggregate/Admin-only policy; frozen review/commit and cancellation semantics. Aggregate choice additionally requires durable exposure/purge safeguards. |
| 5A Native controls      | Rust commands/client plus shared frontend ports: commands, private queries, scoped notifications.                                                               | 4A and relevant 5P gates; no generic forwarding or cross-surface events.                                                                                               |
| 5B Control surface      | Frontend/Tauri composition and maintained E2E harness.                                                                                                          | Proven origin/state/CSP/admission isolation and complete operation journeys; depends on 5A.                                                                            |
| 6A Desktop cutover      | Desktop backend/frontend composition, packaged abuse checks, operator/current docs.                                                                             | 3A/4A/5P/5A and 5B if selected; remove browser controls and endpoints together, with complete native replacements.                                                     |
| Hosted operator/roles   | Deploy/private operator adapters and runbook, reusing role contracts.                                                                                           | Enforced unreachable standard-mode bootstrap interim; permanent private operator path keeps public read composition unchanged. Independently verified hosted rollout.  |

Do not force a second WebView if the chosen first cutover is Admin-only. In that
case, its complete operation journeys and strict Admin network/notification
policy still need verification, and the broader Admin compromise risk remains
explicit. No grant should appear before its policy or destination exists.

Foundational exposure/environment fixes can ship independently with accurate
release notes. Deliver 2A/3A as a coherent authenticated-runtime release; backend
identity alone does not imply authenticated NATS. Build the control adapters and
native UI before the installed browser loses writes, then ship 6A atomically.
Do not keep an anonymous production compatibility switch. Reverting that
release reintroduces the prior risk; it is not a security-preserving recovery
mechanism.

Hosted delivery does not authorize changing live deployments during desktop
implementation. A private operator CLI must still enter through an application
use case, not directly drive DB or peer adapters.

### Decisions required before dependent implementation

Record these outcomes in this document when settled:

- private transport/authentication and supported-platform cleanup mechanisms;
- restricted WebView versus complete Admin-first controls, with a proven
  origin/state/media strategy;
- native proposal consent versus aggregate admission, including bulk and
  cancellation scope;
- durable receipt retention, result lookup scope, stale approval handling, and
  recovery after uncertain effects;
- fixed NATS topology/reply ownership and supported revocation/reconnect shape;
- hosted operator admission and network enforcement;
- maintained packaged-WebView testing method and exact release verification.

Broader OS identities/sandboxing, isolated signers, exact-token signing policy,
independent RPC verification, cumulative strategy policy beyond the chosen
cutover, and allowance cleanup remain separately scoped work. Authentication
does not implement them. The baseline owner-loss guarantee required for this
release must not be deferred into that later list.

## Verification for the Proposed Boundary

The implementation must add behavioral gates at the owning boundaries.

| Boundary        | Required negative and recovery cases                                                                                                                                                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP/read       | Forged allowed Host/Origin plus an independently obtained CSRF pair cannot reach controls after cutover; private routes absent; invalid Host on all methods; read effects stay within classified costs and cannot enqueue business actions.              |
| Identity        | Wrong/missing/stale credential, unsupported protocol, fake private/public listener, dead expected child, retry overlap, and old authenticated connection cannot produce current readiness or admission.                                                  |
| Lifecycle       | Orderly stop, failed startup, forced parent death, restart, and interrupted upgrade close owned work/listeners within the stated deadline; unrelated processes and their files are untouched.                                                            |
| NATS            | Anonymous/zero-grant clients denied; cross-role publish, subscribe, inbox, delivery, ack, filter/consumer changes, and administration denied; real work, backlog, redelivery, and reconnect preserved.                                                   |
| Process/package | Hostile inherited loader/Node variables absent; role inputs minimal; protected-root replacement/addition/deletion/symlinks rejected; both macOS architectures match the embedded expectations for the same finalized DMG.                                |
| Control/consent | Response lost after commit, duplicate operation ID, changed input under same ID, restart result lookup, stale revision/tier/selection, expired/replayed approval, and cancellation during review are handled without duplicate or changed-scope effects. |
| Bidding         | Chosen policy enforced outside T1b; indirect bulk edits covered; consent is not mislabeled aggregate protection; exposure survives restart/purge if aggregate enforcement is claimed; cancellation result remains distinct from declared state.          |
| WebView         | Wrong/synthetic caller, capability union, global/targeted event abuse, storage/worker/channel crossover, remote navigation, iframe/popup, active media, and forged handoff cannot obtain higher authority.                                               |
| Egress/hosted   | Private-address redirect/DNS bypass and stalled/oversized bodies rejected within bounds; intended local RPC remains usable; actual metrics interfaces restricted; public operator exposure cannot be enabled accidentally by the supported workflow.     |

Current Playwright fixtures and mocked Tauri ACL tests do not establish packaged
WebView isolation. Extend a maintained project-owned harness and document its
command before claiming that gate. Tauri's current
[WebDriver guidance](https://v2.tauri.app/develop/tests/webdriver/) offers different
platform/instrumentation paths; prove compatibility with the pinned framework
and macOS minimum. Any embedded test driver belongs only in instrumented test
builds and must be absent from production.

Report instrumented behavioral coverage separately from exact-release artifact,
listener, and configuration checks. Rendered native/platform states need that
maintained harness or explicit user QA. An unresolved packaged-boundary gap is
not satisfied by browser fixtures; preserve it as a release limitation or
blocking gate for the claim involved. Run Linux and both supported macOS
architectures. Windows source builds remain supported; preserve compilation and
record missing runtime checks, and require executed ACL/pipe/containment tests
before claiming this boundary for Windows or publishing an official installer.

Use bounded structured local logs for generation correlation, role, admission
outcome, readiness stage, duration, and recovery category. Do not log keys,
credentials, full environments, raw action bodies, or private review data.
Rate-limit repeated denials. Keep ordinary operation IDs and generation
correlation explicitly non-secret.

For documentation changes, run `yarn check:docs` and format the changed
Markdown. Runtime implementation additionally needs the focused domain/use-case,
HTTP mapping, actual NATS, process, artifact, and UI gates for its slice; this
document review does not claim those implementation tests have run.

## Browser Trust Options and Residual Limits

A system browser on local HTTP still cannot authenticate the origin's serving
process. Removing privileged ingress bounds the consequence; it does not
prevent deceptive read content, denial of service, or phishing. Authoritative
native review re-resolves identity over its authenticated channel.

Secrets embedded in assets, query strings, browser storage, or CSRF responses
cannot solve compromised-browser authority. An anonymous proxy injecting a
credential gives that credential's authority to its anonymous callers. A shared
public certificate key, click-through self-signed HTTPS, or executable signing
alone does not establish per-install browser identity.

A per-install trust root with native lifecycle support could provide browser
TLS identity, but requires installation/removal/rotation, browser-specific trust
stores, and a separate product/security review. It is not required for the
recommended control boundary and does not make compromised browser JavaScript
trustworthy. No trust-store or live deployment change is part of this review.
