# Desktop Strict-Composition Security Plan

Status: discovery complete; implementation not started.

This document is the canonical plan for authenticating and reducing authority
inside the installed desktop composition. It incorporates and supersedes the
former local-runtime identity and browser-trust backlog at this path. The
current wallet custody and bidding enforcement contract remains in
`docs/desktop/03-wallet-keystore-and-bot-unlock.md`; completed wallet rollout
history remains in `docs/progress/desktop/01-wallet-keystore-implementation-plan.md`.

## Decision Summary

ArtGod must not make an entire Userland UI trusted. A UI can be compromised by
its own code, a dependency, browser extensions, or a future rendering defect.
The target is narrower:

- Rust owns desktop composition identity and the privileged control ingress.
- Each runtime receives only its required credentials, configuration, and
  message-bus permissions.
- System-browser Userland remains an untrusted client and loses direct access to
  privileged mutations.
- A future bundled Userland WebView may receive narrowly named capabilities only
  after its window identity, shipped artifacts, and command boundary are
  enforced independently from Admin.
- Public reads and local control traffic use separate ingress boundaries even
  when they ultimately drive the same application use cases.
- CSRF remains browser cross-site protection. It is not process identity,
  runtime authentication, or authorization.

This is a public-alpha hardening program. Clean breaking changes are preferable
to keeping an anonymous compatibility path that silently restores the old
authority.

## Scope

The primary objective is to stop unrelated loopback clients and compromised
system-browser Userland JavaScript from mutating ArtGod state or participating
as an ArtGod runtime, then confine a bundled control WebView to explicitly
admitted capabilities. The plan also reduces same-user process blast radius
where practical, but it does not claim that an application can defend its
secrets from an administrator, root, the kernel, or a fully compromised user
account.

### Threat tiers

| Tier | Attacker capability                                                                                                   | Required target outcome                                                                                                                                            |
| ---- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T0   | Ordinary remote web page                                                                                              | Existing Host, Origin, CSP, and CSRF defenses continue to reject cross-site mutations.                                                                             |
| T1a  | Compromised system-browser Userland JavaScript or browser extension                                                   | It can read admitted read models but cannot invoke native commands or backend control mutations.                                                                   |
| T1b  | Compromised bundled Userland-control WebView                                                                          | It can exercise only reviewed context-read and proposal capabilities granted to that window; it cannot reach Admin, wallet, runtime, config, or generic transport. |
| T2   | Arbitrary process that can connect to loopback listeners but cannot read ArtGod-owned private files or process memory | It cannot impersonate a supervised runtime, mutate through the control plane, publish or consume unauthorized NATS subjects, or satisfy readiness.                 |
| T3   | Same-user process with filesystem, environment, or process-inspection access                                          | Least privilege, short-lived credentials, containment, and narrow process inputs reduce exposure; no absolute confidentiality guarantee is claimed.                |
| T4   | Administrator, root, kernel, or compromised signed release pipeline                                                   | Outside the application security boundary. Release, host, and supply-chain controls remain the relevant defenses.                                                  |

T1a and T2 are release-gating prevention targets. T1b is a release-gating
confinement target: compromised code must not escape the exact capabilities
granted to its WebView, but it cannot be prevented from repeatedly exercising a
capability it legitimately owns. Before bidding proposals are granted to that
WebView, ArtGod must enforce an aggregate admission/budget policy in the
trading/application domain and signer path, require native user review per
action, or keep those actions Admin-only. The Rust broker may authenticate and
forward a reviewed policy but must not own this business rule. Shipping the
current unlimited aggregate proposal authority into a hostile-code T1b model
would not be a strict boundary. T3 hardening remains defense in depth and must
be described honestly on each implementation slice.

## Already Enforced

The strict-composition work starts from the current `main` behavior and must not
reimplement completed wallet hardening.

| Existing control                                          | Current evidence                                        | Boundary it provides                                                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Installed listeners bind only numeric IPv4 loopback       | `docs/ports/01-port-catalog.md`                         | Removes wildcard, LAN, hostname, and public binding from the installed composition.                                  |
| Browser mutation checks                                   | `backend/src/http/common/security.ts`                   | Rejects normal cross-site requests through Host, Origin, and double-submit CSRF checks.                              |
| Hosted public route reduction                             | `backend/src/http-app.ts`, `backend/src/http-routes.ts` | Public single-collection mode omits Admin routes and the CSRF issuance route.                                        |
| Admin WebView capability baseline                         | `src-tauri/capabilities/default.json`                   | The only configured window receives the core default capability and no shell-plugin permission.                      |
| Key-bearing recipient integrity and secret handoff        | `docs/desktop/03-wallet-keystore-and-bot-unlock.md`     | Keeps private keys out of normal WebView/backend state and binds unlock to the reviewed trading runtime closure.     |
| Restricted bidding signer                                 | `docs/trading/01-bidding-runtime-and-jobs.md`           | Enforces the native-reviewed collection, price, quantity, approval, fee, and nonce limits at signing time.           |
| Key-bearing child environment replacement and containment | `src-tauri/src/runtime/supervisor.rs`                   | Clears ambient variables for the bidding bot and applies the current parent-liveness and process-hardening controls. |

These controls are necessary but do not authenticate the backend, NATS, or a
raw loopback client.

## Installed Desktop Topology

The installed composition has two persistent inbound TCP listeners:

- backend API and Userland static content on `127.0.0.1:42710` by default
- NATS JetStream client traffic on `127.0.0.1:42720` by default

The installed build does not start the NATS monitoring port, and desktop
metrics/APM implementations are compile-time no-ops. Development Vite, compose,
hosted deploy, RPC, and observability listeners are separate operating modes and
must not be mistaken for installed desktop exposure.

```mermaid
flowchart LR
    BR[System browser Userland] -->|reads and mutations| HTTP[Backend HTTP and static Userland]
    ADMIN[Admin WebView] -->|Tauri invoke| RUST[Rust desktop core]
    LOCAL[Other loopback process] --> HTTP
    LOCAL --> NATS[NATS JetStream]
    RUST -->|spawn and port/HTTP readiness| HTTP
    RUST -->|spawn and TCP readiness| NATS
    HTTP --> DB[(SQLite and app data)]
    HTTP --> NATS
    WORKERS[Indexer and trading runtimes] --> NATS
    WORKERS --> DB
```

The arrows from the unrelated loopback process are connectivity facts, not
intended permissions.

## Surface Inventory

| Surface                                                 | Intended callers                                               | Current admission control                                                                               | Current authority or data                                                                                               | Residual hole                                                                                                                                                                                                                     |
| ------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend TCP listener                                    | System-browser Userland, frontend SSR, supervisor health probe | Loopback bind; Host/Origin/CSRF on mutating `/api/*` requests                                           | Public/private reads; bootstrap, backfill, collection, customization, ingestion, and bidding mutations; Userland assets | A raw local client controls its Host and Origin headers and can obtain its own CSRF cookie/token pair. GET requests do not receive the same Host/Origin checks, and there is no process or session identity.                      |
| NATS TCP listener                                       | Backend, indexer workers, bidding bot                          | Loopback bind only; one unauthenticated `nats://` endpoint                                              | Work scheduling, JetStream streams/consumers, command subjects, and runtime health dependencies                         | Clients have no distinct identity or subject permissions. An unrelated loopback client is not separated from ArtGod runtimes.                                                                                                     |
| Supervisor readiness                                    | Rust supervisor                                                | TCP connect for NATS/backend, then unauthenticated `GET /health/runtime` with an `{ ok }` response      | Decides whether composition startup succeeded and Userland may open                                                     | A stale or fake listener can satisfy a port probe or return a compatible health body. The response is not bound to the spawned child or current boot.                                                                             |
| Core child-process launch                               | Bundled NATS, backend, indexer workers                         | Bundled paths plus shared `process_env` overlay                                                         | Database path, NATS URL, RPC and integration configuration, and runtime paths                                           | Core children inherit ambient launcher variables and receive one broad shared environment instead of process-specific projections.                                                                                                |
| Trading bot launch                                      | Rust supervisor after native review                            | Integrity-checked recipient; cleared/frozen environment; framed secret and mandate handoff; containment | One wallet key, one bidding authorization, and the current shared configured environment                                | This is the strongest current child boundary, but its environment must still become a bot-specific projection rather than the broad desktop map.                                                                                  |
| Native secret-prompt launch                             | Rust wallet service                                            | Bounded protocol, parent ownership, cancellation, and sensitive-process hardening                       | Private-key/passphrase input or plaintext export review                                                                 | The sidecar launcher does not clear/filter its environment, and this executable is outside the current runtime-recipient hash closure.                                                                                            |
| Tauri invoke boundary                                   | Configured Admin WebView                                       | One `main` window; core-default capability; globally registered application commands                    | Runtime lifecycle, config, filesystem-opening, wallet, and bot commands                                                 | There is no app-command permission manifest or second Userland WebView today. Adding one without generated app permissions plus authoritative command-side label admission would expand native authority and is forbidden.        |
| SQLite, keystore, runtime resources, and app-data files | Supervised runtimes and Rust services                          | OS filesystem permissions and wallet-specific integrity/private-write controls                          | Durable declared state, projections, credentials, binaries, and configuration                                           | Direct same-user file access is a T3 capability. The wallet recipient hash closure does not currently cover backend, indexer, NATS, or the prompt sidecar. Network credentials stored here alone do not defend against that tier. |

## Browser Mutation Path

The current browser controls are useful against T0 but not T2:

1. Userland requests `GET /api/security/csrf`.
2. The backend returns a token body and sets the matching cookie.
3. Userland sends the token in the CSRF header and the cookie with each write.
4. The backend checks the allowed Host, allowed Origin, and token equality.

`frontend/src/lib/backend-api.ts` implements this exact flow. A raw loopback
client is not governed by browser CORS and can reproduce the request sequence
while supplying an allowed Host and Origin. The token therefore proves request
continuity, not ArtGod process identity.

### Browser-reachable mutation classes

`backend/src/http-routes.ts` registers these control classes in standard desktop
mode on the same listener that serves reads and Userland assets:

| Class                     | Examples of effect                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Indexing and maintenance  | Schedule blockspace backfill, create/start/retry bootstrap work, apply bootstrap step actions, start OpenSea sync, toggle stream ingestion. |
| Collection administration | Purge a collection and update collection customization.                                                                                     |
| Bidding declared state    | Create, modify, pause, activate, or archive token, trait, batch-token, and collection jobs.                                                 |
| Bidding policy data       | Create/archive price tiers, update collection bidding settings, and apply tier changes to jobs.                                             |

These handlers correctly call application use cases rather than adapters or
SQLite directly. The defect is admission to the inbound control adapter, not
the use-case boundary. The strict design must preserve Hexagonal Architecture:
native mediation may drive use-case contracts or a dedicated authenticated
inbound adapter, but must not call database or marketplace adapters directly.

The current public-alpha bidding threat model explicitly accepts that raw
loopback clients may propose unlimited jobs within an already authorized
collection and that signer enforcement is per offer, not an aggregate strategy
budget. Transport lockdown removes the anonymous proposal path; aggregate
budget, exact-token membership, old-order cleanup, and RPC truth are separate
domain-policy decisions and must not be misrepresented as transport fixes.

## NATS and Service Identity

Rust currently starts NATS with JetStream, loopback address, port, and store
directory arguments. It does not supply a server authorization/TLS
configuration. Backend, indexer, and trading clients connect with only the
shared NATS URL.

Consequences:

- the backend, every worker, the bidding bot, and an unrelated loopback client
  are indistinguishable at the NATS admission boundary
- subject publishing, subscriptions, and JetStream API access are not scoped by
  runtime role
- one compromised non-key-bearing runtime can reach more message-bus capability
  than its job requires
- port-only NATS readiness cannot prove that the listener is the NATS child Rust
  just launched

NATS already supports authenticated users, subject-level publish/subscribe
permissions, account isolation, TLS client-certificate verification, and pinned
certificates. The design should use those owned primitives instead of building a
parallel authorization protocol.

## Composition and Environment Findings

`DesktopRuntimeConfig` loads one process environment, resolves desktop paths and
loopback endpoints, then keeps the merged map as `process_env`. The generic core
spawn path overlays that complete map without clearing inherited variables. By
contrast, the key-bearing bidding bot calls `env_clear()` before installing its
frozen environment.

This creates two distinct problems:

1. ambient variables such as Node and dynamic-loader controls can reach core
   children before ArtGod configuration is considered
2. every core child receives variables owned by unrelated runtimes, so a breach
   exposes avoidable configuration and integration secrets

The fix is not a second generic environment object. Each runtime must own an
explicit projection from typed desktop configuration, and every spawn primitive
must replace the ambient environment before applying that projection. The
prompt sidecar needs a deliberately small cross-platform GUI environment
contract rather than either the full parent environment or a Unix-only
assumption.

## Adjacent Exposure Findings

The installed listener inventory exposed several related paths that need their
own gates:

- Desktop allowed origins still include the development Vite origins on port
  `42701`, even though installed Userland is served from the backend origin.
  The settings contract has no separate Tauri-development target today, so the
  implementation must add an owned debug overlay or explicit manifest profile
  before removing those origins from installed defaults.
- The bootstrap image-cache estimator accepts a caller-provided HTTP(S) source
  and fetches it server-side. Its current validation does not reject loopback,
  private, link-local, metadata-service, or redirect-to-private destinations.
  This is an SSRF and resource-consumption boundary, not an identity fix.
- Hosted public mode removes the write plane. The documented initial-bootstrap
  procedure uses standard mode before the site is shared, so its safety depends
  on operational sequencing and an unreachable/withdrawn public edge. If the
  edge remains reachable or the procedure is reused later, the standard control
  routes are exposed. Bootstrap needs an enforced edge-withdrawn interim mode
  and then a private one-shot control path so public route composition never
  changes to standard mode.
- Local/deploy metrics endpoints are unauthenticated and default to wildcard
  binds when enabled. Installed desktop implementations are no-ops, but local
  and deploy profiles still require loopback or dedicated observability-network
  binding and explicit operator access decisions.
- The Admin CSP currently permits connections to every loopback TCP/WebSocket
  port. Its present script policy and single-window model reduce exposure, but a
  strict capability design should narrow connect targets to the exact protocols
  and endpoints each WebView actually requires.
- Runtime recipient integrity currently protects the key-bearing Node/trading
  closure. Backend, indexer, NATS, and the native prompt sidecar need an explicit
  release artifact-integrity decision before they can be treated as members of
  an authenticated composition.

## Prioritized Findings

| Priority | Finding                                                                                                   | Why it is ordered here                                                                                                    |
| -------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| P0       | Browser-exposed desktop control routes have no ArtGod client identity.                                    | Any T2 process can reproduce the CSRF flow and reach high-impact local mutations.                                         |
| P0       | Desktop NATS has no client authentication or role permissions.                                            | It is a second anonymous control/data plane shared by every runtime.                                                      |
| P0       | Startup checks establish liveness, not child or boot identity.                                            | A stale/fake listener can be accepted as part of the new composition.                                                     |
| P1       | Manual hosted bootstrap relies on standard mode being complete before the public edge is shared.          | The current runbook is conditionally safe, but an enforced private operator path should replace reliance on sequencing.   |
| P1       | Core children inherit ambient variables and share a broad environment.                                    | It increases pre-start injection risk and cross-runtime secret/config exposure.                                           |
| P1       | Reads, Userland assets, health, and privileged writes share one HTTP listener.                            | Browser convenience currently determines control-plane reachability.                                                      |
| P1       | A future Userland WebView could inherit more native authority than intended.                              | Tauri window/capability separation must precede any bundled mutation UI.                                                  |
| P1       | Caller-controlled media estimation lacks private-address egress rejection.                                | An admitted request can turn the backend into an SSRF/resource-consumption primitive.                                     |
| P1       | Production desktop retains development origins and broad Admin loopback CSP access.                       | Unneeded trust entries enlarge the browser-origin and WebView network boundaries.                                         |
| P1       | Integrity and environment hardening do not cover the complete ArtGod-owned staged runtime/prompt closure. | Strict composition must authenticate what Rust launches and minimize every child input, not only the key-bearing runtime. |
| P1       | Bidding has no aggregate proposal admission/budget.                                                       | It is separate from transport identity but blocks granting proposal commands to a WebView modeled as hostile.             |
| P2       | Exact-token signer enforcement, cleanup, and RPC trust remain accepted policy gaps.                       | They matter to security but require domain decisions beyond local transport identity.                                     |
| P2       | System-browser TLS identity remains unresolved.                                                           | It is unnecessary for the recommended read-only browser path and should not block higher-value control-plane removal.     |

## Documentation Correction

`docs/diagrams/04-desktop-userland-request-path.md` previously said all
privileged operations remained in the native Admin/tray surface. Current
Userland bidding and other mutation helpers disprove that statement. The diagram
now distinguishes direct browser-to-backend mutations from wallet, config, bot,
and runtime authority that remains native.

## Planning Invariants

Every implementation slice that follows must preserve these rules:

- No anonymous fallback for backend control or NATS access.
- No credential exposed to system-browser JavaScript or embedded in static
  Userland assets.
- No adapter-to-adapter shortcut around application use cases.
- No generic native `fetch`, SQL, NATS, shell, or filesystem command exposed to
  a UI.
- No UI trust decision based only on Origin, port ownership, a bearer value
  returned to JavaScript, or release signing.
- No readiness result accepted without current-boot service identity.
- No process receives another runtime's secrets merely because both are desktop
  children.
- No claim that a T2 control also defeats a T3/T4 attacker.
- Public single-collection deployments remain read-only and independently
  tested.

The phased implementation sequence and release gates build on these findings.

## Target Composition

The target has an explicitly public/read ingress and a separate local control
ingress. The backend application use cases remain the core; trust is enforced by
the inbound adapters and composition root before a use case is called.

```mermaid
flowchart LR
    BR[System browser Userland] -->|low-risk reads only| READ[Loopback read HTTP adapter]
    ADMIN[Admin WebView] -->|native runtime/config/wallet commands| RUST[Rust native services and supervisor]
    ADMIN -->|typed backend-domain queries/actions| BROKER[Rust capability broker]
    USERLAND[Bundled Userland control WebView] -->|typed context queries/proposals| BROKER
    BROKER -->|authenticated private IPC| CONTROL[Backend control inbound adapter]
    READ --> USECASES[Application use cases]
    CONTROL --> USECASES
    USECASES --> DB[(SQLite and app data)]
    USECASES --> BUS[NATS adapter]
    RUST -->|owns| BROKER
    RUST -->|per-boot identity and scoped config| READ
    RUST -->|per-boot identity and scoped config| CONTROL
    RUST -->|generated server config and identities| NATS[NATS JetStream]
    BUS -->|role-scoped TLS connection| NATS
    WORKERS[Indexer and trading runtimes] -->|role-scoped TLS connections| NATS
```

The diagram shows trust direction, not a permission to collapse the two backend
adapters into one listener. The read adapter must not import or register control
handlers. The control adapter must not be reachable through the system-browser
TCP origin.

### Target capability matrix

| Principal                        | Target capabilities                                                                                                                                          | Explicit denials                                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| System-browser Userland          | Shipped Userland assets and explicitly classified low-risk read models                                                                                       | CSRF issuance, private control reads, every mutation, Tauri IPC, NATS, filesystem, wallet, runtime lifecycle, and configuration                                                      |
| Bundled Userland control WebView | Reviewed control-context reads and capability-scoped Userland proposal actions explicitly granted to its window through typed native commands                | Generic HTTP forwarding, arbitrary paths/methods, operator/destructive actions, Admin config/runtime commands, wallet import/export/remove, shell, filesystem, NATS, and raw secrets |
| Admin WebView                    | Explicit runtime, configuration, wallet-metadata, wallet-prompt, bot, and operator capabilities                                                              | Generic shell/process/HTTP/SQL/NATS access and every capability not required by Admin                                                                                                |
| Rust supervisor/broker           | Composition identity, artifact verification, process launch/lifecycle, credential issuance/revocation, typed control forwarding, and native secret workflows | Business persistence or marketplace logic that belongs in application use cases/adapters                                                                                             |
| Backend read adapter             | Classified reads and static Userland delivery                                                                                                                | Control handler registration, control credentials in responses, NATS administration, and direct UI trust decisions                                                                   |
| Backend control adapter          | Authenticated typed control protocol mapped to application use cases                                                                                         | Public TCP admission, browser cookies/CSRF as identity, adapter-to-adapter calls, and unclassified operations                                                                        |
| Backend NATS role                | Only the subjects and JetStream API operations required by backend outbound ports                                                                            | Worker subscriptions, unrelated stream administration, and wildcard subjects                                                                                                         |
| Each worker NATS role            | Its queue subscriptions, replies, and required downstream publishes                                                                                          | Other workers' consumers/streams and wildcard administration                                                                                                                         |
| Bidding bot                      | Its command signal, runtime feedback, required reads, reviewed signer, and marketplace/RPC dependencies                                                      | Indexer queues, unrelated control operations, other wallets, and authority beyond the active native authorization                                                                    |

No new route, command, subject, stream, query, or process role may ship without
an owning capability classification and a deny test from an adjacent principal.
The bundled control WebView is capability-limited, not trusted code. Actions
that can purge broad state, alter operator configuration, cross a native bidding
authorization, or trigger cancellation outside reviewed authority stay in Admin
or require an explicit native review policy. Compromised code in that WebView
can still abuse any proposal capability it owns. Aggregate admission/budget or
native per-action review is therefore a Phase 5 prerequisite for bidding
proposal grants, not an optional transport follow-up.

## Control Transport Decision

The preferred control transport is an owner-restricted Unix domain socket on
Linux/macOS and a named pipe with an explicit current-user ACL on Windows. Rust
owns the private endpoint definition and lifecycle for the current boot, passes
only the required endpoint and identity material to the backend control process,
and connects through a typed client. The backend binds under that sealed
configuration. The transport carries no browser CORS or CSRF semantics.

This choice needs a short cross-platform spike before production work because
the exact Fastify/Node listener, Rust client, Windows ACL, stale-endpoint, and
installer behavior must be demonstrated in the repository harness. Test the
real packaged shape on the currently supported Linux/macOS release targets.
Windows may remain compile-gated with a separate named-pipe/ACL adapter while
Windows runtime support is deferred, but executed packaged Windows tests become
mandatory before any Windows release claim.

If named-pipe/Unix-socket behavior cannot meet the lifecycle and ACL gates, the
fallback is a separate numeric-loopback mTLS listener with a per-boot CA, pinned
server identity, and distinct client certificate for Rust. It must not share the
browser port or trust store. A plain bearer token over the existing browser HTTP
listener is not an acceptable fallback.

Node and Fastify already expose IPC listener primitives, but framework support
does not establish peer identity or Windows ACL correctness. Relevant upstream
references:

- [Node IPC paths](https://nodejs.org/api/net.html#ipc-support)
- [Fastify server listen options](https://fastify.dev/docs/latest/Reference/Server/#listen)

## Per-Boot Runtime Identity

Rust owns one composition identity for each start attempt. Identity material is
created in a private boot directory, never written to the editable desktop env
file, never returned to a WebView, and revoked when that composition stops.

The identity contract includes:

- unpredictable boot identifier and cryptographic identity material
- expected service role and protocol version
- release artifact digest/build identity
- supervisor-owned lifecycle and expiration
- a distinct credential for each service/role rather than one composition-wide
  bearer
- owner-only directory/file permissions, including explicit Windows ACLs
- redaction from command lines, events, logs, diagnostics, and error payloads

Authenticated readiness must prove all of the following:

1. the child handle Rust spawned is still running
2. the peer authenticates with the expected current-boot service identity
3. the peer reports the expected role, protocol version, boot identifier, and
   release/build identity
4. backend semantic health succeeds through the authenticated channel
5. NATS presents the expected pinned server identity and accepts only the
   supervisor readiness role

A wrong/stale identity is a security failure, not an ordinary retry. Rust must
stop its own composition, leave the unrelated listener untouched, keep Userland
closed, and show `Another app is using ArtGod.` followed by the recovery action
`Close it, then Start infra.` Endpoint and identity detail remains in local
logs; credentials are never exposed.

## Route and Command Classification

The existing `includeAdminRoutes` switch mixes private reads, compute-only POSTs,
durable mutations, destructive actions, and operator workflows. Replace it with
an owning backend route-capability contract. Every route is classified before
registration as one of:

- public read
- low-risk local read
- private control read
- proposal mutation
- operator/destructive mutation
- authenticated runtime health

These categories are the vocabulary of the backend HTTP/control boundary and
must be defined once there. Tests must fail when a registered route lacks a
classification. Deployment and desktop composition consume the contract; they
must not duplicate route lists in feature-specific conditionals.

The first review must classify POST endpoints by effect rather than verb. Target
lookup and image-cache estimation, for example, are compute/read operations even
though they use POST, while pause/archive may enqueue marketplace cancellation.
The image-cache estimator still needs egress policy because compute-only does not
mean harmless.

The native boundary follows the same rule. WebViews receive domain-specific,
typed commands, not a generic control request with arbitrary method/path/body.
If Rust and TypeScript need shared action identifiers or payload schemas, one
owned protocol manifest must generate both bindings; duplicated string literals
across languages are forbidden.

## NATS Authorization Model

Rust generates the desktop NATS configuration for each boot. The server must
fail closed if authorization or TLS material is missing and must have no
anonymous user. Each client receives a role-specific identity and a pinned CA or
server certificate.

Before defining permissions, inventory every operation made by
`indexer/src/infra/queue/nats.ts`, backend NATS adapters, worker runtimes, and the
bidding signal adapters. The owned authorization matrix records, per role:

- exact publish subjects
- exact subscribe subjects
- exact request/reply inbox requirements
- stream create/update/info permissions
- consumer create/info/delete permissions
- acknowledgement/termination permissions
- explicit denials for every other queue family and JetStream administration

Queue/stream/subject vocabulary remains owned by the existing queue/domain
contracts. Generate NATS permissions from those contracts or a colocated owning
manifest; do not copy subject strings into Rust config generation or tests.

Several current publishers/consumers create or ensure streams and consumers, so
ACL narrowing requires an explicit topology owner. Prefer a one-shot topology
provisioner generated from the queue contracts: it receives a short-lived
scoped management identity, creates/updates the fixed streams and consumers,
then exits and loses that identity before ordinary runtimes start. If a consumer
must remain dynamic, grant only that role's exact stream/consumer API subjects
and document why.

NATS permissions are subject rules, not abstract method permissions. The matrix
must compile each operation into exact `$JS.API...`, `$JS.ACK...`, delivery, and
`_INBOX...` grants plus denials, then exercise those concrete subjects in
integration tests. Ordinary publishers and consumers must not receive wildcard
management access. Trading wake signals remain a non-authoritative hint backed
by SQLite Outbox state, but their publish/subscribe permissions are still
narrowed for availability and isolation.

NATS provides the required primitives:

- [subject-level authorization and accounts](https://docs.nats.io/running-a-nats-service/configuration/securing_nats/authorization)
- [TLS client verification and certificate pinning](https://docs.nats.io/running-a-nats-service/configuration/securing_nats/tls)

Hosted deploy has no Rust supervisor, so it consumes the same owned role matrix
through deployment-managed per-service secret files and a fail-closed NATS
configuration. Desktop per-boot generation and deploy provisioning are separate
adapters; neither may fall back to the current anonymous URL.

## Child Process Baseline

Every Rust-launched child must pass one mandatory launch-policy contract that
replaces the ambient environment, applies a role-owned typed projection,
prepares the appropriate containment, and records expected artifact identity
before `spawn`. Keep dedicated core, key-bearing bot, and native-prompt launchers
because their stdio, secret, GUI, and containment contracts differ; share policy
helpers without collapsing the stronger boundaries.

Required changes:

- call environment replacement for backend, every indexer worker, NATS, bidding
  bot, and the native prompt sidecar
- define a minimal cross-platform baseline for OS variables actually required by
  Node, NATS, and the native GUI helper
- pass only role-owned config; a runtime must fail on a missing required value
  rather than fall back to the parent environment
- deliver credentials through bounded inherited handles where practical; where
  reconnectable private files are required, use the private per-boot directory
  and document the T2/T3 boundary
- extend parent-death/job containment and deterministic shutdown to ordinary
  core children
- design and then extend release artifact integrity across the ArtGod-owned
  staged runtime roots, native addons, external sidecars, and embedded UI assets
- keep debug bypass behavior explicit and never report debug execution as
  release integrity verification

The release-closure design must distinguish two layers:

- an inner build-generated manifest rejects missing, changed, added, or
  symlinked files under explicitly named ArtGod-owned staged runtime roots and
  external sidecar locations
- outer package/code-signing verification owns the Rust executable, embedded UI,
  bundle metadata, and platform packaging boundary

Operating-system libraries and host dependencies outside the packaged roots are
explicit exclusions governed by the host/platform trust boundary. The closure
manifest must name protected roots and exclusions so “added file” has a stable,
testable meaning and does not claim T3/T4 protection.

Shared launch-policy helpers remain infrastructure-only. Role projections are
owned near typed runtime configuration and are passed into the dedicated
launcher; those helpers must not learn backend/indexer/trading business
configuration or weaken the bot/prompt protocols.

## Userland Control Journey

The recommended product shape keeps system-browser exploration and introduces a
separately bundled Userland control WebView for mutation workflows. It reuses the
current Userland domain UI where possible but does not inherit Admin authority.

### Operation ownership at cutover

| User operation                                                                     | Target surface                                                                                            | Security condition before browser removal                                                                                                               |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public exploration, activity, token, holder, and admitted bid-book reads           | System browser; optionally mirrored through typed queries in Userland-control                             | Read classification and canonical context only                                                                                                          |
| Private own-job, tier, setting, authorization, and runtime-state reads             | Userland-control or Admin through typed native queries                                                    | No generic loopback fetch; explicit refresh/staleness/result contract                                                                                   |
| Create, modify, or activate a bidding proposal                                     | Userland-control only after the T1b admission decision; otherwise Admin/native review                     | Domain/signer-enforced aggregate admission or native user review per action; current per-offer signer caps alone are insufficient for a hostile WebView |
| Pause or archive a job and any resulting cancellation                              | Admin or an explicitly native-confirmed Userland-control action                                           | A replacement safety path is implemented before cutover and displays canonical job/collection plus cancellation effect                                  |
| Create/update/archive tiers, update settings, or bulk reapply                      | Userland-control only if the same aggregate/bulk admission policy covers downstream jobs; otherwise Admin | Bulk scope and resulting job changes are canonically reviewed; no UI-only double-click is treated as enforcement                                        |
| Collection customization                                                           | Capability-scoped Userland-control command                                                                | Backend validation and exact collection scope                                                                                                           |
| Bootstrap, backfill, purge, ingestion control, and other operator/destructive work | Admin or one-shot operator adapter                                                                        | Never granted to Userland-control                                                                                                                       |
| Runtime/config/wallet/bot authorization and lifecycle                              | Admin plus existing native review where required                                                          | Remains Rust-owned; never forwarded as a backend-domain Userland command                                                                                |

Before implementing each row, document its exact entry, loading, draft,
validation, confirmation, active/result, and recovery states. Handoff from the
system browser carries only untrusted navigation/draft proposals. The desktop
re-resolves canonical chain/collection/token/job identity, never arrives armed,
and never submits automatically. Token selections, trait filters, tier/manual
drafts, and bulk scope must either be revalidated and shown for explicit review
or intentionally remain in the originating browser.

Media needed by the bundled control surface must use an embedded/asset protocol
or a narrow read-only adapter keyed by canonical cache identity. It must not
reintroduce arbitrary loopback or remote fetch capability into the privileged
WebView.

The target user journey is:

1. The user browses collections, tokens, activity, and explicitly admitted read
   models in the system browser.
2. Mutation controls are not rendered in the system-browser build. Once the
   secure control surface exists, the relevant context may offer one compact
   action to open that exact collection/token/bidding context in ArtGod desktop.
3. The bundled control WebView shows the same human-recognizable chain,
   collection, token, wallet, units, per-offer limits, and authorization state
   that native/backend enforcement receives. It obtains the required context
   through narrow native query commands, not direct loopback fetch.
4. An admitted proposal action invokes its narrow Tauri capability. Rust
   forwards the typed request over authenticated private control IPC. Pause or
   archive does not receive this grant until its offchain-cancellation effect is
   covered by the explicit native review policy.
5. The backend control adapter maps the request to the existing application use
   case. Its result returns through the typed boundary, and read models show the
   resulting declared/runtime state.
6. Expected failures use the exact visible recovery action, such as the Start
   infra action or the Open bidding controls in ArtGod action. Transport,
   endpoint, pipe, credential, and loopback details remain in logs.
7. Existing native wallet prompts remain the only review path for key import,
   export, unlock, and bidding authorization. Moving job controls does not move
   secrets or signing into the WebView.

The cutover must review loading, empty, disabled prerequisite, editable,
validation, in-progress, success, active, and recovery states in reading order
at representative and narrow viewports. No placeholder control may ship before
the corresponding secure capability exists.

### Tauri admission rules

Before a second WebView is created:

- give Admin and Userland-control distinct stable window labels and distinct
  capability files
- add owned/generated application-command permission manifests and grant only
  the required commands to each capability; the current repository has only
  core/plugin capability permission and globally registered app commands
- add command-level window-label admission for sensitive application commands,
  and treat that Rust-side check as authoritative even when the generated Tauri
  application-command ACL also scopes the window
- prove through resolved-ACL tests that an unmatched or synthetic WebView has no
  core/plugin or application-command IPC access; distinct capability files alone
  are insufficient
- keep Userland-control CSP limited to embedded assets and required IPC; do not
  grant wildcard loopback HTTP/WebSocket access
- keep the privileged window on its embedded application origin; block top-level
  navigation, redirects, subframes, and popups to loopback or remote content
- hand validated external links to the system browser through a narrow owned
  opener capability while retaining the embedded privileged page
- keep shell, process, arbitrary URL, filesystem, wallet export/import/remove,
  runtime lifecycle, and configuration mutation outside Userland-control
- remove the shell plugin initialization if repository evidence confirms no
  owned flow needs it; otherwise retain the existing zero-permission posture and
  test it
- embed/verify the control UI as part of the signed release closure rather than
  load privileged code from the loopback read server
- test direct navigation, redirect, `window.open`, popup, and subframe attempts
  while the privileged window label is active

Tauri's current CSP configuration is application-wide, not an established
per-window policy in this repository. Phase 5 must prove either one global
least-common CSP that is strict enough for both WebViews, a separately enforced
embedded-asset/header policy, or another packaged separation. Do not assume that
adding a second capability file also creates a second CSP.

Tauri capabilities and CSP are useful defense-in-depth primitives, not a reason
to skip application command admission:

- [Tauri capabilities](https://v2.tauri.app/security/capabilities/)
- [Tauri content security policy](https://v2.tauri.app/security/csp/)

## Phased Delivery Plan

The phases are ordered by dependency and release safety. Each slice is a
reviewable branch/commit unit; releases group slices where an intermediate state
would break Userland or retain an unsafe fallback.

### Implementation ownership map

| Slice                           | Primary owning surfaces                                                                                                                            | Depends on                   | Review boundary                                                                                                                            |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 0A Route/exposure contract      | `backend/src/http-routes.ts`, `backend/src/http-app.ts`, backend security/config tests, `config/settings.manifest.toml`                            | Inventory in this plan       | Route classification, all-method Host checks, installed origin reduction, and public-mode deny tests; no business-use-case changes         |
| 0B Egress/operator quick gates  | Shared media URL policy, bootstrap image-estimate outbound adapter/use case, deploy route/bootstrap tests and docs                                 | 0A classification            | SSRF/address/redirect policy plus an enforced edge-withdrawn interim bootstrap mode; permanent private operator admission is 4B            |
| 1A Process inputs               | `src-tauri/src/runtime/config.rs`, `src-tauri/src/runtime/supervisor.rs`, prompt launcher, typed config/tests                                      | None                         | Per-role projections and environment replacement only                                                                                      |
| 1B Artifact/lifecycle closure   | Tauri build-time/runtime integrity modules, resource contract, managed-process containment, release tests                                          | 1A spawn contract            | Defined ArtGod-owned protected roots/package boundary and child lifecycle; preserve stronger wallet-recipient checks                       |
| 2A Identity/IPC substrate       | New Rust-owned runtime identity module, backend composition-health inbound adapter, supervisor readiness, platform ACL tests                       | 1A, 1B, and IPC spike        | Current-boot backend identity and readiness only; no business control routes or NATS migration                                             |
| 3A NATS roles                   | Existing queue/domain contracts, NATS queue adapter/client config, Rust NATS config generation, worker integration tests                           | 1A and 2A identity lifecycle | Generated role matrix, TLS/auth, exact subject/JetStream grants, and anonymous/cross-role denials                                          |
| 4A Backend plane split          | Backend composition root, HTTP route registration, new private control inbound adapter, API composition tests                                      | 0A and 2A                    | One use-case graph with separate read/control adapters; no UI transport fork                                                               |
| 4B Private hosted operator path | Backend one-shot inbound adapter/CLI, deploy composition and operator docs/tests                                                                   | 4A                           | Public read composition never changes; no public or anonymous compatibility path                                                           |
| 5A Native capability protocol   | One owned cross-language schema/generator, Rust broker/commands, frontend query/action ports and mapping tests                                     | 2A and 4A                    | Typed domain queries/actions with admission; no generic request forwarder                                                                  |
| 5P T1b bidding admission        | Trading/wallet domain policy, backend bidding use cases and transaction boundary, signer/runtime enforcement, native review UI only where selected | 2A and product decision      | Choose domain-owned atomic aggregate reservation/enforcement, native review per action, or Admin-only; Rust broker owns no business budget |
| 5B Userland-control WebView     | Tauri windows/app permissions/effective CSP, frontend build target/shared components, maintained E2E harness                                       | 1B, 5A, and 5P               | Separate signed UI principal, navigation confinement, deny-by-default command tests, full rendered journey                                 |
| 6A Atomic cutover               | Desktop backend/frontend composition, packaged abuse/E2E tests, canonical docs/release notes                                                       | 3A, 4A, 5B                   | Remove browser mutations/CSRF fallback and release secure control plus read-only browser together                                          |
| 7A Strict extensions            | Trading/wallet domain and OS-specific security owners chosen per workstream                                                                        | 6A unless independently safe | One threat/policy decision per slice; no transport-hardening bundle disguised as domain enforcement                                        |

If a slice needs a new semantic action, route class, subject grant, or window
identity, define it in the owning contract named in this table and consume it
from tests/runtime rather than restating the literal.

### Phase 0: Lock the current exposure contract

Goal: make future regressions visible and land low-risk reductions without
changing the main Userland journey.

1. Add route-classification coverage that enumerates every registered endpoint,
   method, deployment mode, current caller, and effect.
2. Add installed-runtime tests that assert only the backend and NATS client
   listeners exist and both use numeric IPv4 loopback.
3. Apply allowed-Host validation to every backend request, including reads and
   health, while retaining Origin/CSRF semantics for the current browser writes.
4. Add an owned Tauri-development config overlay or manifest profile for Vite
   origins, then remove those origins from generated installed-desktop defaults.
5. Add shared server-side egress policy for caller-controlled URLs, including
   DNS resolution and redirect revalidation for loopback, private, link-local,
   and metadata-service destinations.
6. Bind enabled local metrics to loopback and deploy metrics to the dedicated
   observability network; document/authenticate any intentional operator UI.
7. Add a release test proving public single-collection composition omits every
   control route and CSRF issuance.
8. Encode the interim hosted-bootstrap safeguard so standard-mode bootstrap
   cannot run while Caddy/public-edge attachment is active; Phase 4 replaces
   this sequencing guard with private one-shot admission.

Exit gate: the inventory is executable, no route/surface can appear
unclassified, SSRF regression cases fail closed, hosted standard-mode bootstrap
cannot coexist with the public edge, and the installed UI behavior is otherwise
unchanged.

### Phase 1: Minimize and authenticate launched artifacts

Goal: shrink every child before introducing credentials that broad inherited
environments could expose.

1. Add typed process-specific environment projections.
2. Replace ambient environments for every core, bot, and prompt child.
3. Establish the minimal per-platform GUI/helper baseline through maintained
   tests, not ad hoc display automation.
4. Extend managed-child containment and deterministic cleanup to the complete
   composition.
5. Define the inner protected roots/exclusions and outer package-signing
   boundary, then expand release artifact integrity to that measurable
   runtime/prompt closure.
6. Fail before any child or prompt starts on a replacement, addition, symlink,
   or missing-file mismatch inside a protected root.
7. Redact process specs and environment/credential material from all logs and
   Admin diagnostics.

Exit gate: injected launcher variables do not reach children, each runtime sees
only its owned inputs, tampering inside every named inner protected root blocks
startup, outer package/signing checks pass at release/install verification, and
existing wallet/bidding tests still prove the stronger key-bearing boundary.

### Phase 2: Establish per-boot identity and authenticated readiness

Goal: make the supervisor distinguish its current children from stale or fake
listeners.

1. Complete the cross-platform private-IPC spike and record the selected
   transport. Use separate loopback mTLS only if the IPC gates fail.
2. Add Rust-owned per-boot identity lifecycle and private storage/ACL handling.
3. Add the backend authenticated composition-health endpoint with role, boot,
   protocol, and build identity; business control handlers arrive in Phase 4.
4. Replace backend TCP/HTTP readiness with the authenticated semantic probe plus
   child-handle liveness.
5. Treat wrong/stale backend identity as fail-closed port impersonation and add the
   user-visible recovery state.
6. Revoke credentials and delete stale endpoints/material on orderly stop,
   failed startup, crash recovery, and upgrade.

Exit gate: a fake/stale backend port, dead spawned backend, replayed old backend
credentials, and missing/wrong backend identity material cannot produce backend
readiness. NATS identity/readiness moves atomically with legitimate clients in
Phase 3; the Phase 2/3 authenticated-service-mesh release does not ship between
those states.

### Phase 3: Lock NATS by runtime role

Goal: remove the anonymous service mesh before trusting it with more internal
control traffic.

1. Produce the audited role/subject/JetStream-operation matrix from the owning
   queue contracts.
2. Refactor fixed stream/consumer creation into the explicit topology owner or
   document each narrowly scoped dynamic owner.
3. Generate a fail-closed per-boot NATS config with TLS, no anonymous user, and
   a distinct identity for backend and each worker role.
4. Update all legitimate clients and the supervisor readiness probe atomically
   to use only their role credential and pinned server trust.
5. Narrow stream/consumer administration to the topology owner or exact dynamic
   owner and exact stream names; deny wildcard JetStream management to ordinary
   roles.
6. Rotate/revoke identities on restart and prevent credentials from reaching
   logs, status payloads, or unrelated children.
7. Keep deploy NATS internal but apply the same role matrix through
   deployment-managed per-service secret files, rotation guidance, and
   fail-closed startup; network placement is not identity.

Exit gate: anonymous connections fail; cross-role publish, subscribe, ack, and
management attempts fail; each legitimate worker still completes its queue
integration tests; stale identities and fake/stale NATS listeners fail
authenticated supervisor readiness after restart.

### Phase 4: Split backend read and control ingress

Goal: make it impossible for system-browser or raw read-plane clients to reach a
privileged handler.

Build and test the target read/control compositions in this phase, but do not
release the installed-desktop switch until the secure Userland-control path in
Phase 5 is complete. A development-only migration composition may keep the old
standard app available while both sides are wired; it must never become a
release compatibility mode.

1. Replace the broad Admin-route flag with the owned route-capability contract.
2. Compose a read HTTP app that registers only admitted read/static routes and
   a private control app that registers private reads and mutations.
3. Listen for control only on the authenticated private transport selected in
   Phase 2. Do not publish a control TCP port.
4. Keep application use cases and outbound ports shared through explicit
   composition; do not duplicate business logic or let the native broker call
   persistence/NATS adapters.
5. Remove CSRF issuance from the desktop read app once it has no mutating
   routes. Retain CSRF only in operating modes that still have a justified
   browser mutation flow.
6. Ensure health and diagnostics reveal only the minimum data allowed by their
   ingress.
7. Build a one-shot authenticated bootstrap/operator adapter for hosted deploy
   so its public backend stays in read-only composition permanently.

Exit gate: the target read app contains no mutation or private control read;
private control works only through current-boot authenticated IPC; hosted public
bootstrap no longer enables standard mode at the public edge. Installed desktop
does not switch to that read app until the Phase 5/6 release cutover.

### Phase 5: Add the native capability gateway and migrate Userland controls

Goal: preserve the established bidding/collection journeys without restoring
browser-origin control authority.

1. Land slice 5P before granting bidding commands. The recommended aggregate
   option uses a natively reviewed policy, but the trading/application domain
   owns atomic admission and reservation while the signer/runtime path enforces
   it. The Rust broker only authenticates and forwards the typed request. If
   that cross-job/open-order rule is not ready, require native review per action
   or keep bidding mutations Admin-only. Implement an Admin or native-confirmed
   pause/archive path before removing the browser safety controls.
2. Define the generated cross-language control protocol and narrow native
   command groups around existing use-case inputs/outputs.
3. Add the Rust broker client with payload bounds, timeouts, cancellation,
   redaction, and current-boot identity.
4. Add application-command permission manifests, partition Admin commands by
   stable window label, and add authoritative Rust-side label/admission tests.
5. Add the bundled Userland-control WebView with its own capability, proven
   CSP/navigation confinement, and no loopback network access.
6. Reuse the existing shared Userland components/controllers while replacing
   the secure surface's backend query and mutation transport behind explicit
   frontend ports. Its reviewed reads and actions both cross narrow typed native
   commands; it does not regain generic loopback fetch. Do not fork business
   rules or near-duplicate visual/control families.
7. Implement contextual handoff from the read-only browser only after the secure
   destination exists; validate chain/collection/token context natively and in
   the backend rather than trusting a deep-link payload.
8. Render-inspect the complete user journeys and recovery states required by
   the UI guides.

Exit gate: bundled Userland-control can perform only its declared actions;
system-browser and synthetic WebViews cannot invoke them; Userland-control
cannot invoke Admin/wallet/runtime/config capabilities; aggregate/native-review
admission constrains hostile repeated proposals; and pause/archive remains a
working safety path with its cancellation effect enforced outside UI-only
confirmation. All established bidding states remain understandable and
functional.

### Phase 6: Atomic browser-write cutover

Goal: ship the new boundary without an indefinite compatibility bypass.

1. Remove mutation controls and mutation client code from the system-browser
   build.
2. Remove the old mutation routes from the browser/read composition rather than
   returning a credential challenge from the same paths.
3. Remove installed CSRF issuance and desktop dev-origin allowances that no
   longer have an owner.
4. Add upgrade notes and one concise in-product handoff to secure controls where
   the action exists; do not render placeholders for unmigrated capabilities.
5. Run a raw-loopback abuse suite against the packaged composition.
6. Release the control app, native gateway, and read-plane removal together.
   Rollback means rolling back the whole release, not toggling anonymous routes
   back on.

Exit gate: no raw TCP client can create, modify, pause, archive, purge,
bootstrap, backfill, or change ingestion/customization/bidding state; normal
read-only exploration and secure desktop mutations both pass E2E coverage.

### Phase 7: Strict host and domain-policy extensions

Goal: address risks that are adjacent to, but not solved by, T1/T2 composition
identity.

Candidate workstreams:

- native or isolated signer service so a compromised trading dependency cannot
  access a general process-lifetime account object
- signer-enforced exact-token/token-set membership where product semantics
  require it
- advanced spend/open-order/job reservation semantics beyond the minimum T1b
  admission policy required for cutover
- explicit cancellation authorization and old-order/allowance cleanup policy
- independent RPC truth/cross-check policy for security-sensitive state
- symlink-safe ownership-checked file opens and Windows ACL parity
- OS sandbox profiles and separate identities where supported
- stronger macOS/unsupported-Unix child containment
- Admin prompt-abuse/rate/admission policy without weakening required recovery

Each item needs its own threat statement and user/product decision. None may be
marked complete merely because the local control transport is authenticated.

## Release Packaging

For a live public alpha, group the phases into releases that produce useful
security improvement without misleading users:

| Release                    | Included phases              | User impact                                                                        | Security outcome                                                                                                            |
| -------------------------- | ---------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Lockdown foundation        | Phase 0 and Phase 1          | No intended workflow change; stricter startup may expose invalid/tampered installs | Smaller child inputs, defined ArtGod-owned release closure, explicit route/surface baseline, early egress/config reductions |
| Authenticated service mesh | Phase 2 and Phase 3          | Fail-closed recovery when stale/fake ports or credentials are detected             | Current-boot service identity, authenticated readiness, and least-privilege NATS                                            |
| Capability cutover         | Phase 4 through Phase 6      | Mutation workflows move from system browser to a bundled desktop surface           | Browser/read plane cannot reach control use cases; WebViews receive narrow native capabilities                              |
| Strict host/domain policy  | Selected Phase 7 workstreams | Product decisions may change bidding limits, cleanup, or recovery                  | Reduces T3 and domain-policy risk beyond loopback authentication                                                            |

Do not advertise “strict lockdown” after only the foundation release. Each
release note must state exactly which threat tiers and surfaces are gated.

## Security Acceptance Suite

The following tests are release gates, not optional QA notes.

### Read and control plane

- read HTTP exposes only its classified routes and rejects invalid Host on every
  method
- CSRF issuance and every mutating/private route are absent from packaged read
  HTTP after cutover
- a raw client with forged allowed Origin/Host and a valid self-issued CSRF pair
  still cannot reach control
- private control refuses missing, malformed, wrong-role, expired, and prior-boot
  identities
- unclassified routes fail composition/tests rather than defaulting public
- public single-collection mode never registers control routes during bootstrap
  or ordinary service

### Runtime identity and lifecycle

- a fake listener bound before startup cannot satisfy backend or NATS readiness
- a stale prior ArtGod process cannot satisfy a new boot
- the expected child exiting before/during readiness fails startup even if
  another listener responds
- credentials/endpoints are revoked on stop, failed startup, crash recovery, and
  upgrade
- Rust never kills or modifies an unrelated process that owns a conflicting
  endpoint
- status/events/logs never contain private keys, passphrases, NATS credentials,
  client keys, control credentials, or full environment dumps

### NATS

- anonymous connection fails
- each role can publish/subscribe only its exact subject set
- a worker cannot consume, ack, terminate, purge, or delete another role's work
- ordinary roles cannot create/update/delete unrelated streams or consumers
- wrong or unpinned server identity fails before credentials are sent
- stale client identities fail after composition restart
- legitimate queue recovery, redelivery, dead-letter, and bidding-signal tests
  continue to pass

### Process and artifact boundary

- hostile parent `NODE_OPTIONS`, loader, tracing, and integration variables do
  not reach any child unless explicitly owned by that role
- each child fails fast when a required projected value is absent
- each child is denied representative unrelated config/secrets in tests
- replacement, addition, symlink, deletion, and digest mismatch inside every
  named protected root stop startup before execution/prompt admission; outer
  bundle/signing checks cover their separately defined package boundary
- normal stop, parent death, and crash containment leave no credential-bearing
  or service child accepting work
- Linux/macOS release gates run on their packaged targets; Windows ACL/pipe
  tests run on Windows before Windows becomes a supported runtime, because Unix
  mode/socket tests do not stand in for them

### UI and native capabilities

- system-browser builds do not render unavailable mutation controls
- bundled Userland-control renders all material states at representative and
  narrow viewports and uses the established component/control families
- repeated hostile proposal commands are bounded by the chosen aggregate
  admission policy or each requires native user review; UI double-click state is
  never counted as the security gate
- pause/archive remains available through Admin or native review and displays
  the canonical cancellation scope before any offchain cancellation request
- canonical identity, units, denominators, limits, lifecycle, result, and
  recovery wording agree across Userland-control, Admin, native prompts, and
  backend enforcement
- a Userland-control or synthetic WebView cannot call wallet import/export/remove,
  runtime lifecycle, app-config mutation, shell/process, or generic network/file
  commands
- Admin and Userland-control commands reject the wrong window label even if a
  frontend manually invokes the command name
- resolved application-command permissions deny unmatched windows, while
  Rust-side label/origin checks still fail closed if ACL configuration regresses
- the privileged WebView rejects remote/loopback top-level navigation,
  redirects, subframes, and popups; validated external links open only in the
  system browser without transferring the privileged window label
- deep-link/context inputs are treated as untrusted navigation proposals and
  resolved to canonical backend identities before action
- packaged E2E denial proves forged, replayed, stale, and bulk handoff/deep-link
  inputs cannot pre-arm confirmation, invoke native review, or execute an action
  without a fresh deliberate interaction inside Userland-control

### Egress and operator surfaces

- URL fetch policy rejects direct and redirect-resolved IPv4/IPv6 loopback,
  private, link-local, and metadata-service targets
- DNS changes between validation and connection cannot bypass the outbound
  address policy
- enabled metrics bind only to their documented loopback/private network and
  expose no credential material
- hosted bootstrap/operator actions work without making standard-mode routes
  reachable through the public edge

## Security Observability

Security logs are local, structured, bounded, and non-secret. The owning logging
contract should record:

- boot identifier in a non-secret correlation form
- expected and observed service role
- readiness stage and reason category
- capability/action category, caller principal, outcome, and duration
- NATS authentication/authorization failure category without subject payload or
  credentials
- control admission denial category without raw tokens/certificates
- endpoint conflict and cleanup outcome

Do not log full request bodies for wallet, bidding authorization, config secrets,
or control credentials. Repeated denials should be rate-limited in logs so an
unrelated local process cannot create unbounded disk growth.

## Required Decisions and Spikes

These decisions must be recorded before their dependent phase begins:

| Decision                                 | Recommendation                                                                                                                                            | Blocks                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Cross-platform private control transport | Unix socket for supported Linux/macOS; named-pipe/ACL adapter before Windows support; current-boot auth always; separate loopback mTLS only as fallback   | Phase 2 onward             |
| Privileged Userland location             | Bundled, signed, separately capability-scoped Tauri WebView; keep system browser read-only                                                                | Phase 5 and cutover        |
| Public bootstrap control                 | One-shot internal authenticated CLI/adapter while public read composition remains unchanged                                                               | Phase 4 public-deploy gate |
| NATS identity mechanism                  | Per-role current-boot identities plus TLS-pinned server; generate permissions from owned queue contracts                                                  | Phase 3                    |
| T3 protection target                     | Treat private files/env as T2 controls first; decide separately whether OS identities/sandbox/native signer are required                                  | Phase 7 claims             |
| T1b bidding admission                    | Domain/signer-enforced atomic aggregate admission from a natively reviewed policy; otherwise native review per action or keep bidding mutation Admin-only | Phase 5 and cutover        |
| Pause/archive cancellation               | Preserve pause/archive as Admin or native-confirmed safety actions with canonical cancellation scope                                                      | Phase 5 and cutover        |
| Extended bidding policy                  | Define token-scope, advanced reservation, cleanup, and RPC-trust semantics in trading/wallet domain docs                                                  | Phase 7 domain work        |

## Browser TLS Options

The initial roadmap deliberately avoids making a system browser part of the
privileged identity chain.

Rejected as initial controls:

- a secret embedded in static assets, URL query/fragment, browser storage, or a
  CSRF response
- a local proxy that injects credentials for any anonymous browser caller
- self-signed HTTPS with a click-through
- a shared public certificate/private key shipped to installations
- a public hostname resolving to loopback without per-install client identity
- release signing alone as proof that the current TCP listener is ArtGod

A per-install local trust root could give browsers normal TLS identity, but it
adds privileged installation, browser-specific trust stores, rotation, removal,
and support burden while still not making compromised Userland JavaScript safe.
It should be reconsidered only if a future product requirement demands
privileged system-browser actions that cannot use the bundled control surface.
It is not a dependency for strict local composition.

## Completion Criteria

This plan is complete only when:

1. the system-browser/read ingress has no path to privileged use cases
2. every local service and control caller has current-boot authenticated identity
   and least-privilege capability
3. NATS has no anonymous or wildcard-role path
4. supervisor readiness proves the expected current child/service rather than a
   responding port
5. every child receives a minimal replaced environment and belongs to the
   explicitly defined inner runtime or outer package-signing closure
6. Admin and bundled Userland-control have independently tested, deny-by-default
   native capabilities
7. public hosted mode never opens standard control routes for operator work
8. the raw-loopback, stale-process, cross-role, packaged-E2E, and rendered UI
   suites pass on supported Linux/macOS release targets, with the corresponding
   executed Windows gates required before Windows leaves its deferred status
9. hostile T1b proposal repetition is constrained by domain/signer-enforced
   aggregate admission or native review, and pause/archive remains an enforced
   safety path
10. current wallet/signer invariants remain intact and adjacent domain-policy
    gaps are either implemented or still documented as explicit accepted risks
11. canonical desktop, trading, deploy, port, diagram, UI, and public-alpha docs
    describe the shipped boundary rather than this future plan
