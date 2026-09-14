# Local Runtime Trust

ArtGod runs its backend, workers, database, broker, and desktop UI on the user's
machine. This document owns the current trust boundary and the proposed design
for reducing authority inside that composition. The
[unified backlog](../planning/01-unified-backlog.md) owns priority and status;
authenticated composition and the browser mutation boundary remain `BKL-052`.

Source review: 2026-09-14, rebased onto verified current `main` at `96286094`.
The controls described in Current Boundary remain unchanged in production. A
separate [trusted writable Userland discovery](trusted-userland/README.md) contains
the proposed replacement and isolated browser experiment; it is not a packaged
security cutover.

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

The recommended replacement is **trusted, HTTPS-protected, writable Userland in
ordinary browsers**, with native-controlled session admission shared across
backend subsystems. Authenticated Userland configuration is authoritative,
subject to backend permissions and domain/signer validation. Native Admin must
not become a duplicate per-bot configuration manifest.

The previous read-only-browser and separate native-controls recommendation is
superseded. Its independently useful composition findings remain valid: loopback
alone is not identity, anonymous NATS bypasses an HTTP boundary, plaintext
readiness is impersonable, and direct database authority is a separate capability.
The [new discovery index](trusted-userland/README.md) owns the recommendation,
[session protocol](trusted-userland/01-session-protocol.md),
[TLS/platform choices](trusted-userland/02-tls-and-platforms.md),
[source inventory and migration](trusted-userland/03-authority-and-migration.md),
[independent review](trusted-userland/04-adversarial-review.md), and
[experiment evidence](trusted-userland/05-experiment.md).

### Retained composition requirements

These useful unimplemented requirements survive the changed browser product
boundary; none is established by a browser TLS proof alone:

- **Runtime identity and private transport:** native owns installation and fresh
  generation identity; authenticate readiness and internal peers using inherited
  channels, owner-restricted local IPC with demonstrated peer admission, or pinned
  loopback mTLS. Do not trust a socket filename, returned boot ID or open port.
  Verify stale endpoints, reconnect, child death and cleanup on each platform.
- **NATS least privilege:** authenticate each role and restrict publish, subscribe,
  reply/delivery, consumer/filter mutation, acknowledgement and management subjects.
  Test real JetStream reconnect, redelivery and inbox behavior; no anonymous or
  fallback broad role. Broker credentials do not restrict direct SQLite access.
- **Process and package closure:** clear ambient launch environments, inject typed
  role-minimal settings, preserve secret-recipient integrity and owner-loss fencing,
  and verify executable/resource closure without hash/signing cycles. macOS gates
  must run the same finalized Universal 2 app on both architectures. Windows needs
  explicit DACL, pipe and containment evidence.
- **Native capability isolation:** restrict command/window callers, events, remote
  navigation, frames, popups and storage/message channels. Admin retains powerful
  wallet/runtime authority; browser admission does not expose a generic native
  request tunnel. Packaged WebView isolation requires a maintained native harness.
- **Command lifecycle:** own operation IDs, immutable input/policy revision, atomic
  admission/write and result receipts at use-case boundaries; test response loss,
  retry, restart, changed payload, revocation, cancellation and uncertain effects.
  Keep session lifetime distinct from explicitly durable automation.
- **Content and egress:** protect authenticated Userland from script injection and
  peer/media content. Bound untrusted fetch redirects, DNS/private addresses,
  bytes, bodies, decoding and concurrency; preserve typed operator-local RPC and
  gateway configuration. Do not replace that distinction with a global IP ban.
- **Alternate compositions:** classify every route by data, effects and cost,
  including GET/HEAD/OPTIONS, health, static media and error paths. Public hosted
  mode remains separately scoped and must never expose operator admission;
  optional metrics/observability networks need actual listener exposure checks.
- **Evidence:** preserve existing wallet guarantees until replacement tests pass.
  Scope local structured logs to generation/role/result, without keys, tickets,
  session credentials, full environments or private command bodies. Distinguish
  instrumented browser/native tests from exact-release packaging checks.

[BKL-052](../planning/01-unified-backlog.md) remains Open. Its staged work now
starts with TLS trust, the native session ceremony, shared ingress/service
identity and canonical Userland policy migration. BKL-064/BKL-065 retain ownership
of work shutdown and purge/recovery rather than being silently absorbed into an
authentication task. Documentation verification remains `yarn check:docs` and
`yarn test:docs`; production/runtime gates belong to their implementing slice.
