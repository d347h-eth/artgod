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

New standard installations serve Userland at `https://artgod.localhost:42710`
by default. The gateway binds only to IPv4 loopback. Native provisions separate
private HTTPS listeners for backend/authority traffic and a role-authenticated
NATS TLS listener. The [port catalog](../ports/01-port-catalog.md) and settings
manifest own configured ports; private endpoints come from native bootstrap.

There are two distinct identity lifetimes:

- The browser identity persists in application data. Explicit native trust controls
  enroll its constrained three-year issuer. The 30-day server certificate renews
  seven days before expiry, preserving the hostname and trust. Live renewal
  failures appear in Admin and the supervisor log. The runtime keeps trading
  and retries each minute, even if the browser can no longer connect.
  Repair/removal/replacement identify the exact issuer and retain cleanup evidence.
- A new private CA and service identities belong to each runtime epoch. Gateway,
  backend, supervisor, workers and broker authenticate permitted peers. Restart
  invalidates old service credentials and interactive admission. The private CA
  defaults to 365 days. The supervisor restarts the core five minutes before
  expiry, stopping bots until the operator unlocks them again. This CA is
  never enrolled in browsers or OS trust stores.

The [identity contract](../../src-tauri/crates/artgod-runtime-identity/README.md)
owns constraints, storage, renewal and supported trust adapters.

### Browser trust and workspace address

The first Browser status check or infrastructure start generates an
installation ID, a local certificate authority (CA) and an HTTPS server
certificate. The ID and keys are random even when the address is familiar.
Admin's **Browser → Install** adds just the public CA certificate to the
selected store. The server certificate is limited to the exact workspace
hostname. Trust lets that browser verify HTTPS. Connecting the browser
separately grants application permissions.

Admin checks trust when it opens. The **Browser** warning flags missing trust,
conflicting certificates or a failed check. Starting infrastructure works
independently. Once the runtime is ready, **Enter the Userland** takes you to
**Browser** if no profile has confirmed trust. Enrollment in any one profile
allows the default-browser shortcut. ArtGod cannot tell which profile the OS
will open. Use **Copy address** to open the workspace in a different profile.

The standard identity lives in `security/userland` in the application data
directory. Normal desktop development shares it with the installed app.
Multiple copies of the executable do not indicate multiple identities. There
is no reliable machine-wide installation count. Different ports on one host
still share host cookies. Reuse of the exact origin can also reuse browser
storage and site permissions. For a second independent workspace use a
[development suffix](../development/01-local-development.md#development-browser-identity)
or a separate trust store and browser profile.

After a clean reinstall, an old ArtGod certificate can remain trusted for the
same workspace address. Close the browser. In **Admin → Browser** choose
**Replace trust** for the affected store. Review the previous and current
fingerprints and confirm inline. The previous installation loses trust in
that store. Repeat for each affected store and reopen the browser. Chrome
and Chromium may share a user store. Firefox profiles use separate stores.
The macOS login Keychain applies to browsers that use it.

**Details → Remove previous trust** removes only the certificate you confirm.
If several old certificates cover the same address, review them individually.
Once only one remains, you can replace it. If removal succeeds but installation
is interrupted, refresh and choose **Install**. Keep the existing hostname.
You do not need the previous installation, a different port or a new identity.

If ArtGod cannot verify a modified trust entry, compare its fingerprint in
the browser certificate manager before removing it manually.
These checks cover recognizable ArtGod entries in accessible stores. They
cannot detect another account's data, an arbitrary renamed NSS entry or every
external trust source. They do not protect against a compromised trust store.

Opening earlier test data keeps its original address. To switch, select
**Stop infra** and wait for shutdown. In **Browser**, use **Remove** on each
installed target, then **Replace certificate identity**. Verify the new
fingerprint and select **Install** for the intended profile. Start infra and
reconnect. Removing an AppImage alone leaves the browser trust entry intact.

### Linux and macOS browser QA

1. Start the intended browser profile once, then close it. In Admin open
   **Browser**, refresh and check the workspace address and CA fingerprint.
   Choose the entry for the actual browser packaging and profile. On macOS
   choose the login Keychain entry and accept the system prompt if shown.
2. Select **Install**, confirm installed status, then start infrastructure.
   **Enter the Userland** opens the default browser. To use another browser
   or profile, select **Copy address** in Admin and paste it there. Stop on any
   certificate warning. Create a connection code and leave that tab open.
   In Admin, verify the code against the one in that tab, review permissions
   and choose **Connect browser**. The tab should connect in place, with no
   new window or navigation in the default browser. Check the permissions
   before choosing **Open workspace**. Repeat with another profile and
   verify each can be revoked independently.
3. Restart ArtGod. Verify that the address and fingerprint persist and a new
   session is required. Test **Repair** and **Remove** with the browser closed.
   After removal and browser restart, a fresh HTTPS visit should no longer be
   trusted. Reinstall only if needed. Verify unrelated trust entries remain.
4. On Snap and Flatpak, also check the selected store after a browser update.
   On macOS, verify actual browser acceptance and rejection outside the
   permitted name on both architectures before declaring support.

### Startup and browser operations

Only the supervisor starts the HTTPS gateway and private authority. While
infra is stopped, Browser settings can inspect or replace the installation
identity and manage trust. Status shows the configured address, an empty epoch
and no sessions. Opening Userland and issuing bot credentials require a live
runtime. A failed startup also closes the gateway before a retry.

Browser status shows the saved session limits while stopped and the active
limits while running. The [desktop settings](01-tauri-build-and-runtime.md)
take effect at infrastructure start. By default an approved profile can use
its permissions for up to 365 days, even after long periods without interaction.
Anyone with access to that profile can use those permissions. Set a positive
idle timeout on a shared machine or revoke the session in Admin. Logout,
revocation and the end of the runtime epoch all end access earlier. The
browser can also discard the session cookie before its deadline.

1. Native launches the current epoch in dependency order. Node children receive
   bounded bootstrap over inherited channels; NATS uses native-owned guarded
   configuration. Credentials do not enter browser JavaScript, argv or child
   environment values.
2. Supervisor checks backend TLS identity, epoch, nonce and semantic health before
   starting normal workers. An open port alone is insufficient.
3. The browser displays a connection code derived from a private HttpOnly
   cookie. The operator approves that code and the selected permissions in
   Admin. The waiting tab collects the one-use decision over the same HTTPS
   connection path. Only the matching browser profile can claim it. No URL
   carries a credential. The workspace starts with collection discovery, which requires
   View collections. Admin warns before granting API access without it.
   Userland shows the granted permissions and offers reconnection in that case.
   Granting another permission never adds View collections implicitly.
   That grant alone permits collection, token and holder browsing. A denied
   optional bidding read leaves those pages usable. Bidding controls require
   the relevant grants on the current session. Locked workspaces keep drafts
   mounted and suspend live refresh until access returns.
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
| Private HTTP            | Exact epoch and permitted client/server identities protect Backend, native authority and readiness checks.                                                                                                                      |
| NATS/RPC                | Generated permissions consume queue/consumer contracts. The domain worker's actual global outbox destinations determine its concrete publication rights, including main/gap work. Consumer payload isolation has the limitation below.         |
| Process launch/lifetime | Native containment and parent channels fence managed children. Shared protected Node arguments disable signal-started inspection for backend, workers, maintenance and bots. Packaged child environments remove ambient Node loader variables. |
| Admin/native            | Local Tauri capabilities govern trust, admission, runtime and wallet actions. Browser Userland has no generic native bridge.                                                                                                                   |
| Signing                 | Rust retains keystores, unlock and recipient integrity. The bot checks the SDK order against the strategy's job and wallet limits before using the wallet key to sign Seaport order data for OpenSea.                                                                            |
| Images/artwork          | Cached originals carry a passive response sandbox and no-sniff header, including direct SVG navigation. Script-enabled artwork uses a separate opaque renderer. Passive resource loading is not a blanket egress sandbox.                      |
| Build policy            | Installed artifacts select immutable native authentication. Full/public artifacts have a separate policy and explicit mode. Child environment changes cannot downgrade installed authentication.                                               |

Implementation owners include the [shared contract](../../shared/security/runtime-contract.json),
[supervisor](../../src-tauri/src/runtime/supervisor.rs),
[application authority](../../backend/src/application/security/authorized-application.ts)
and [broker renderer](../../scripts/security/generate-nats-role-permissions.ts).
Release signatures authenticate distributed artifacts; service identities
separately authenticate live endpoints.

## Wallet and Durable-Work Semantics

The installed Backend validates the session, permission and domain input
for each Userland job edit. Admin and native unlock review wallet settings
without querying jobs. Trading checks enabled jobs, including earlier saves
and later edits, against live collection and OpenSea readiness. The
[wallet threat model](03-wallet-keystore-and-bot-unlock.md) and
[bidding runtime](../trading/01-bidding-runtime-and-jobs.md) own those limits.

Revocation blocks subsequent admission. An accepted command may finish
afterward. Browser expiry leaves jobs and tracked orders in place. An update
arriving during strategy processing queues the next job revision. The wallet
checks that the placing revision is still enabled before signing a Seaport
offer for OpenSea. An already signed order can still reach the marketplace.
A lost response can leave an untracked order.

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

The [bidding and recovery contracts](trusted-userland/06-production-implementation.md#bidding-and-command-recovery)
address SL-003 and SL-004. There is no cross-process job catalog to exceed
the message limit. Userland releases confirmed rejections and checks for a
committed request receipt when a response is lost.

**SL-005** remains open for [untrusted resource fetching](#untrusted-resource-fetching).
Startup maintenance now owns [NATS consumer provisioning](#nats-consumer-provisioning)
for SL-007.

Installed Userland supports [collection purge](../backend/01-api-and-application-architecture.md#collection-lifecycle-controls-and-purge).
Trading checks the durable job before signing and removes purged jobs during
normal command polling. Purge cannot stop all producers or cancel marketplace orders. Work in progress
can recreate data. BKL-064/065 remain partial. Credential theft, same-origin script and
trusted-core compromise retain the stated threat-model limits; no full-machine
compromise prevention is claimed.

Local checks do not establish live bidding, full worker crash/redelivery,
existing SQLite/JetStream upgrades, exact-commit CI or packaged trust/Admin/browser
journeys. macOS adapters need qualification on both architectures. Windows/Safari
and real wallet extensions retain their support/evidence limits. Text-chat
fixtures are an adapter proof, not a shipped namespace-chat product.

### Untrusted resource fetching

[BKL-083](../planning/01-unified-backlog.md#correctness-and-safety) tracks SL-005.
Installed bootstrap probes require Manage collections. That permission controls
who may request a probe. Backend inspection and indexer metadata and image fetching accept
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

The broker checks the consumer API subject and filter. The caller controls
delivery and retry settings inside the payload. To close
[BKL-084](../planning/01-unified-backlog.md#correctness-and-safety), only the
short-lived installed maintenance role may create or update durables. It
reconciles main, gap and bidding consumers before workers start. Each delivery
address belongs to the current epoch and the consumer's role. Subscribers
verify the assigned durable, attach and acknowledge deliveries. Reconnection
uses the same address. On the next startup, maintenance updates the address
in place so queued work and acknowledgement progress survive. An incompatible
or still-bound durable blocks startup without deleting it.

## Verification

Use maintained commands in the implementation/build records. Distinguish source,
real browser/broker fixtures, installed/staged resources, native packages and CI.
Record pinned inputs, exact sources, ignored/skipped cases and unexecuted gates.
Documentation checks remain `yarn check:docs` and `yarn test:docs`.
