# Local Runtime Trust

ArtGod's installed desktop keeps its backend, workers, broker, database and native
services on the user's machine. Native owns installation identity, browser
admission, service identity, runtime lifecycle and wallet custody. Userland
configures collections and bidding; backend use cases own domain validation and
durable state.

The [implementation record](trusted-userland/06-production-implementation.md)
describes current source and dated evidence. Earlier
[discovery and experiments](trusted-userland/README.md) preserve design history;
their pre-implementation inventories are not the current transport contract.
[BKL-052](../planning/01-unified-backlog.md) remains partial. This document does
not establish merge or release readiness.

## Current Boundary

The browser connects to the native HTTPS gateway at a stable, installation-specific
hostname. Its listener binds numeric IPv4 loopback. Native provisions separate
private HTTPS listeners for backend/authority traffic and a role-authenticated
NATS TLS listener. The [port catalog](../ports/01-port-catalog.md) and settings
manifest own configured ports; private endpoints come from native bootstrap.

There are two distinct identity lifetimes:

- The browser identity persists in application data. Explicit native trust controls
  enroll its constrained issuer; normal leaf renewal preserves hostname and trust.
  Repair/removal/replacement identify the exact issuer and retain cleanup evidence.
- A new private CA and service identities belong to each runtime epoch. Gateway,
  backend, supervisor, workers and broker authenticate permitted peers. Restart
  invalidates old service credentials and interactive admission. This CA is never
  enrolled in browsers or OS trust stores.

The [identity contract](../../src-tauri/crates/artgod-runtime-identity/README.md)
owns constraints, storage, renewal and supported trust adapters.

### Startup and browser operations

Only the supervisor starts the HTTPS gateway and private authority. While
infra is stopped, Browser settings can inspect or replace the installation
identity and manage trust. Status shows the configured address, an empty epoch
and no sessions. Opening Userland and issuing bot credentials require a live
runtime. A failed startup also closes the gateway before a retry.

1. Native launches the current epoch in dependency order. Node children receive
   bounded bootstrap over inherited channels; NATS uses native-owned guarded
   configuration. Credentials do not enter browser JavaScript, argv or child
   environment values.
2. Supervisor checks backend TLS identity, epoch, nonce and semantic health before
   starting normal workers. An open port alone is insufficient.
3. Native approval binds a short-lived, single-use ticket to a browser pairing
   proof and selected permissions. The native command opens the return URL without
   exposing its ticket to Admin JavaScript. Userland removes the fragment before
   redemption. The workspace starts with collection discovery, which requires
   View collections. Admin warns before granting API access without it.
   Userland shows the granted permissions and offers reconnection in that case.
   Granting another permission never adds View collections implicitly.
4. The gateway owns Secure, HttpOnly, host-only, SameSite Strict session cookies.
   It preserves CSRF/operation identity, strips supplied authority headers and
   forwards the actual caller over private mutual TLS.
5. Backend application ports request native scope/operation acceptance and enforce
   domain rules. Accepted writes, final receipts and queued commands share their
   owning transaction. Publication and downstream effects have separate
   acknowledgement and recovery contracts.

The [request diagram](../diagrams/04-desktop-userland-request-path.md) shows this
flow. The [backend guide](../backend/02-http-security-and-deployment-modes.md)
distinguishes transport authentication from API deployment scope.

### Evidence and authority inventory

| Boundary                | Current owner and behavior                                                                                                                                                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser ingress         | Native authority/gateway owns HTTPS, pairing, admission, expiry, revocation and bounded streaming connections. Backend operations enforce admitted permissions.                                                                                |
| Private HTTP            | Exact epoch and permitted client/server identities protect backend, native authority, readiness and signing-policy reads.                                                                                                                      |
| NATS/RPC                | Generated permissions consume queue/consumer contracts. The domain worker's actual global outbox destinations determine its concrete publication rights, including main/gap work. Consumer payload isolation has the limitation below.         |
| Process launch/lifetime | Native containment and parent channels fence managed children. Shared protected Node arguments disable signal-started inspection for backend, workers, maintenance and bots. Packaged child environments remove ambient Node loader variables. |
| Admin/native            | Local Tauri capabilities govern trust, admission, runtime and wallet actions. Browser Userland has no generic native bridge.                                                                                                                   |
| Signing                 | Rust retains keystores, unlock and recipient integrity. The signer checks canonical job/revision/policy and the final typed order before acquiring a durable lease.                                                                            |
| Images/artwork          | Cached originals carry a passive response sandbox and no-sniff header, including direct SVG navigation. Script-enabled artwork uses a separate opaque renderer. Passive resource loading is not a blanket egress sandbox.                      |
| Build policy            | Installed artifacts select immutable native authentication. Full/public artifacts have a separate policy and explicit mode. Child environment changes cannot downgrade installed authentication.                                               |

Implementation owners include the [shared contract](../../shared/security/runtime-contract.json),
[supervisor](../../src-tauri/src/runtime/supervisor.rs),
[application authority](../../backend/src/application/security/authorized-application.ts)
and [broker renderer](../../scripts/security/generate-nats-role-permissions.ts).
Release signatures authenticate distributed artifacts; service identities
separately authenticate live endpoints.

## Wallet and Durable-Work Semantics

Userland saves canonical bidding jobs/policy through backend use cases. Admin does
not maintain a duplicate job manifest. Native startup still owns wallet unlock,
approved recipients and native startup limits. The
[wallet threat model](03-wallet-keystore-and-bot-unlock.md) and
[bidding runtime](../trading/01-bidding-runtime-and-jobs.md) own those limits.

Native acceptance serializes with revocation. A command accepted first may finish
its database transaction afterward. Revocation rejects later admissions; it does
not retract accepted work, signatures/orders or establish settlement. Interactive
expiry is distinct from stopping durable automation. Requested/effective policy
revisions preserve unresolved signing/submission obligations.

Direct app-data/SQLite and process-memory access are separate capabilities from an
unauthorized loopback client. File permissions do not isolate arbitrary same-user
processes. Broker credentials do not restrict a trusted child's direct database
or filesystem authority. A stolen valid session is a bearer; arbitrary script in
the authenticated origin can use its scopes. HttpOnly does not prevent session
riding.

## Other Compositions

Public hosted web uses the SSR web frontend and full runtime with explicit public
mode. Its edge proxy owns ordinary public HTTPS. Public single-collection scope
omits operator/CSRF routes and private bidding context; visitors do not enroll an
installation issuer or pair with native. Private Compose networking does not
inherit native epoch PKI merely by using the same packages.

The [hosted runbook](../deploy/01-web-hosted-read-only.md) still requires closing
public ingress during standard-mode bootstrap and rebuilding both mode-specific
artifacts before reopening it. A permanent private operator adapter is separate
work. Enabled metrics also need actual per-network listener checks; attaching an
observability network alone does not isolate a wildcard container listener.

Source development is selected separately. Neither its debugging surface nor
public routing can disable installed authentication. Collection count, URL layout
and public authorization must remain distinct in the separate multi-collection
follow-up.

## Current Limits and Future Direction

The November 10 review identified source defects and evidence gaps. Narrow
remediation covers passive cached SVG responses, protected Node arguments, the
actual outbox publisher's rights and the hosted Node pin. The
[implementation record](trusted-userland/06-production-implementation.md) records
verification separately from historical gates.

The [policy and recovery contracts](trusted-userland/06-production-implementation.md#canonical-bidding-and-recovery)
address SL-003 and SL-004. The bot reads individual jobs before signing and
uses bounded pages for synchronization. Userland releases confirmed rejections
and checks for a committed receipt when a response is lost.

Two high-priority findings remain open.

- **SL-005** tracks [untrusted resource fetching](#untrusted-resource-fetching).
- **SL-007** tracks [NATS consumer provisioning](#nats-consumer-provisioning).

Installed purge remains hidden/rejected until producer/effect quiescence is
proven. BKL-064/065 remain partial. Credential theft, same-origin script and
trusted-core compromise retain the stated threat-model limits; no full-machine
compromise prevention is claimed.

Local checks do not establish live bidding, full worker crash/redelivery,
existing SQLite/JetStream upgrades, exact-commit CI or packaged trust/Admin/browser
journeys. macOS adapters need qualification on both architectures. Windows/Safari
and real wallet extensions retain their support/evidence limits. Text-chat
fixtures are an adapter proof, not a shipped namespace-chat product.

### Untrusted resource fetching

[BKL-083](../planning/01-unified-backlog.md#correctness-and-safety) tracks SL-005.
Backend collection inspection and indexer metadata and image fetching accept
collection-supplied URLs. Direct requests and redirects can reach local or
private services. The current timeout ends at response headers, and metadata
JSON decoding lacks a byte limit.

Use a shared policy for untrusted resources in desktop and hosted deployments.
Validate the connected address on every attempt and redirect, including IPv6
and DNS changes. Bound redirects, streamed and decoded bytes, total time and
idle time, and cancel stalled reads. Cover oversized data URIs and JSON as well
as normal artwork. Preserve local RPC and private gateway access through
explicit operator configuration. Collection input must never grant that access.

### NATS consumer provisioning

[BKL-084](../planning/01-unified-backlog.md#correctness-and-safety) tracks SL-007.
An installed worker's current credential can use an allowed JetStream consumer
API with a delivery destination outside its role. The review demonstrated
delivery to a different role's inbox. The broker checks the API subject and
filter, while the client chooses the delivery destination inside the payload.

Enforce the destination even when a caller uses the credential directly.
Consider having native-supervised maintenance provision consumers and letting
workers attach to their assigned consumers. Verify denied cross-role, management
and job destinations alongside successful delivery and acknowledgement. Preserve
main and gap consumers, bidding signals, pending work and acknowledgement
progress across reconnects, runtime epoch changes and existing-store upgrades.

## Verification

Use maintained commands in the implementation/build records. Distinguish source,
real browser/broker fixtures, installed/staged resources, native packages and CI.
Record pinned inputs, exact sources, ignored/skipped cases and unexecuted gates.
Documentation checks remain `yarn check:docs` and `yarn test:docs`.
