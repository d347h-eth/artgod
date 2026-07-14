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
Userland JavaScript from mutating ArtGod state or participating as an ArtGod
runtime. The plan also reduces same-user process blast radius where practical,
but it does not claim that an application can defend its secrets from an
administrator, root, the kernel, or a fully compromised user account.

### Threat tiers

| Tier | Attacker capability                                                                                                   | Required target outcome                                                                                                                             |
| ---- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| T0   | Ordinary remote web page                                                                                              | Existing Host, Origin, CSP, and CSRF defenses continue to reject cross-site mutations.                                                              |
| T1   | Compromised Userland JavaScript or browser extension                                                                  | It can read public/local read models but cannot invoke privileged native commands or backend control mutations.                                     |
| T2   | Arbitrary process that can connect to loopback listeners but cannot read ArtGod-owned private files or process memory | It cannot impersonate a supervised runtime, mutate through the control plane, publish or consume unauthorized NATS subjects, or satisfy readiness.  |
| T3   | Same-user process with filesystem, environment, or process-inspection access                                          | Least privilege, short-lived credentials, containment, and narrow process inputs reduce exposure; no absolute confidentiality guarantee is claimed. |
| T4   | Administrator, root, kernel, or compromised signed release pipeline                                                   | Outside the application security boundary. Release, host, and supply-chain controls remain the relevant defenses.                                   |

T1 and T2 are release-gating targets. T3 hardening is defense in depth and must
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
| Tauri invoke boundary                                   | Configured Admin WebView                                       | One `main` window and the current capability file                                                       | Runtime lifecycle, config, filesystem-opening, wallet, and bot commands                                                 | There is no second Userland WebView today. Adding one without separate command admission would expand native authority and is forbidden by this plan.                                                                             |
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
  Production desktop config should not retain development trust entries.
- The bootstrap image-cache estimator accepts a caller-provided HTTP(S) source
  and fetches it server-side. Its current validation does not reject loopback,
  private, link-local, metadata-service, or redirect-to-private destinations.
  This is an SSRF and resource-consumption boundary, not an identity fix.
- Hosted public mode removes the write plane, but the current operator procedure
  temporarily switches the live backend to standard mode for bootstrap. Unless
  the public edge is separately withdrawn, that exposes the standard control
  routes beyond loopback. Bootstrap needs a private one-shot control path so the
  public route composition never changes to standard mode.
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

| Priority | Finding                                                                                                | Why it is ordered here                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| P0       | Browser-exposed desktop control routes have no ArtGod client identity.                                 | Any T2 process can reproduce the CSRF flow and reach high-impact local mutations.                                         |
| P0       | Desktop NATS has no client authentication or role permissions.                                         | It is a second anonymous control/data plane shared by every runtime.                                                      |
| P0       | Startup checks establish liveness, not child or boot identity.                                         | A stale/fake listener can be accepted as part of the new composition.                                                     |
| P0       | Hosted bootstrap temporarily enables standard mode on the public backend.                              | A local control workflow must not make the complete mutation plane publicly reachable.                                    |
| P1       | Core children inherit ambient variables and share a broad environment.                                 | It increases pre-start injection risk and cross-runtime secret/config exposure.                                           |
| P1       | Reads, Userland assets, health, and privileged writes share one HTTP listener.                         | Browser convenience currently determines control-plane reachability.                                                      |
| P1       | A future Userland WebView could inherit more native authority than intended.                           | Tauri window/capability separation must precede any bundled mutation UI.                                                  |
| P1       | Caller-controlled media estimation lacks private-address egress rejection.                             | An admitted request can turn the backend into an SSRF/resource-consumption primitive.                                     |
| P1       | Production desktop retains development origins and broad Admin loopback CSP access.                    | Unneeded trust entries enlarge the browser-origin and WebView network boundaries.                                         |
| P1       | Integrity and environment hardening do not cover the complete runtime/prompt closure.                  | Strict composition must authenticate what Rust launches and minimize every child input, not only the key-bearing runtime. |
| P2       | Bidding aggregate budget, exact-token enforcement, cleanup, and RPC trust remain accepted policy gaps. | They matter to security but require domain decisions beyond local transport identity.                                     |
| P2       | System-browser TLS identity remains unresolved.                                                        | It is unnecessary for the recommended read-only browser path and should not block higher-value control-plane removal.     |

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
