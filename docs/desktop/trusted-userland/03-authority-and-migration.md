# Common Authority and Bidding Migration

This preserves the source-backed discovery proposal and its historical inventory.
See the [implementation record](06-production-implementation.md) for the subsequent
production HTTP, NATS, native and bidding changes. The authoritative configuration
target is authenticated Userland; the prior recommendation to make the browser
read-only or require native consent for every use case is superseded.

Source review: 2026-09-14, rebased discovery HEAD `a68b661e`. The
[unified backlog](../../planning/01-unified-backlog.md) remains the work ledger;
this document refines `BKL-052` and identifies dependencies rather than creating
competing task IDs.

## Entry points observed during discovery

| Surface                           | Verified current behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Required authority boundary                                                                                                                                                                                                                                 |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend HTTP and shipped Userland | [Security hooks](../../../backend/src/http/common/security.ts) check Host, Origin and matching CSRF header/cookie only for mutating `/api/` requests. The CSRF issuer needs no caller credential. [Route composition](../../../backend/src/http-app.ts) registers standard-mode controls, static Userland and cached media in the same Fastify app.                                                                                                                                                                                                                                                                                                         | A session guard covering classified reads, writes, static/bootstrap exceptions and every method. The guard must not trust a caller-supplied identity header.                                                                                                |
| Backend route families            | [Registry](../../../backend/src/http-routes.ts) includes bidding jobs, price tiers/settings, customization, bootstrap/retry, OpenSea ingestion, backfill and purge. The `includeAdminRoutes` flag groups private reads and mutations.                                                                                                                                                                                                                                                                                                                                                                                                                       | Explicit backend-owned operation classification and permission mapping; caller authentication does not replace collection scope or domain validation.                                                                                                       |
| Broker and backend publishers     | [Supervisor](../../../src-tauri/src/runtime/supervisor.rs), `build_nats_process_args`, starts JetStream with address, port and storage arguments, without authentication/TLS configuration. [Bootstrap](../../../backend/src/infra/bootstrap/sqlite-bootstrap-command-queue.ts), [backfill](../../../backend/src/infra/sync-backfill/sqlite-sync-backfill-command-queue.ts), [offchain](../../../backend/src/infra/offchain/sqlite-opensea-command-queue.ts), [media](../../../backend/src/infra/media/sqlite-token-image-cache-command-queue.ts), and [trading](../../../backend/src/infra/trading/nats-trading-job-command-signals.ts) publishers connect by URL. | Supervisor-issued per-service identities, server authentication, exact publish/subscribe/management permissions, and no anonymous broker admission. Browser credentials never become broker credentials.                                                    |
| Worker queue adapters             | [NatsJetStreamQueue](../../../indexer/src/infra/queue/nats.ts) connects by URL and creates/reconciles streams and consumers. Roles are not separated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Inventory actual JetStream management, delivery, acknowledgment and reply subjects using integration traces; centralize privileged provisioning where feasible, and reject cross-role use. A wildcard inbox or management grant can undo subject isolation. |
| Bidding command consumption       | [Signal listener](../../../trading/src/adapters/jobs/nats-bidding-job-command-signal-listener.ts) receives wake-ups. [Periodic reconciliation](../../../trading/src/runtime/bidding-command-reconciliation-loop.ts) and [command reconciler](../../../trading/src/application/use-cases/bidding/bidding-job-command-reconciler.ts) independently claim durable SQLite command rows.                                                                                                                                                                                                                                                                         | Admission and immutable authorization provenance belong on the durable command/policy transaction. Securing NATS wake-ups alone cannot establish command authority.                                                                                         |
| CLI operator tools                | [Backfill trigger](../../../indexer/scripts/trigger-backfill.ts) and [extension artifact trigger](../../../indexer/scripts/trigger-collection-extension-artifacts-range.ts) directly publish jobs. [Bootstrap trigger](../../../indexer/src/application/bootstrap-api-trigger.ts) obtains CSRF, sets its own Origin/cookie and submits HTTP.                                                                                                                                                                                                                                                                                                                | Give supported tools an explicitly admitted operator identity and the same use-case permissions, or exclude them from the strict installed composition. Do not ship a universal fallback broker credential.                                                 |
| Native controls                   | [Application registration](../../../src-tauri/src/lib.rs) exposes runtime, config, wallet and bot commands. The [capability file](../../../src-tauri/capabilities/default.json) selects the `main` window and core permissions; application-command permissions are not separately declared. Runtime logs/status use global events.                                                                                                                                                                                                                                                                                                                         | Keep native admission, custody and recovery as a separate operator role, with explicit command and event audiences. Userland must not receive generic native HTTP, shell, filesystem or broker forwarding.                                                  |
| Native security-input reads       | [Authenticated canonical bidding policy](../../../src-tauri/src/runtime/backend_bidding_policy.rs) supplies canonical identities to [bot start](../../../src-tauri/src/wallet/tauri/bot_commands.rs). [Runtime configuration](../../../src-tauri/src/runtime/config.rs) supplies the native gateway origin; policy reads use the authenticated private runtime channel.                                                                                                                                                                                                                                                                                                                                                    | Authenticate the backend peer and current runtime generation before consuming security-input reads, including policy snapshots.                                                                                                                             |
| Readiness and secondary listeners | Supervisor `wait_for_port` and `probe_backend_runtime_health` use TCP/plain HTTP. [Runtime-health adapter](../../../backend/src/infra/runtime-health/nats-runtime-health.ts) checks the broker by URL. [Metrics server](../../../shared/observability/metrics/server.ts) is a separate HTTP listener when enabled.                                                                                                                                                                                                                                                                                                                                          | Readiness proves role and generation as well as health. Apply deployment-specific exposure controls to metrics/monitoring; they must not expose credentials or control functions.                                                                           |

The [port catalog](../../ports/01-port-catalog.md) distinguishes the installed
backend/NATS listeners from development Vite, optional hosted SSR, observability
and test listeners. Installed strict composition must not silently retain the old
plaintext control listener as a compatibility path. Hosted public read-only mode
is a separate deployment and must not obtain a local operator session through
its SSR proxy. Development tooling receives isolated state and explicit
development admission rather than an installed-origin exception.

Source searches found no browser WebSocket/SSE server in the current backend,
trading or indexer source. OpenSea/RPC WebSockets are outbound integrations. This
does not validate future persistent connections: chat and future live browser
transports require new connection and message-level gates.

## One Session Authority, Multiple Domain Owners

Native core owns session admission, runtime generation and revocation. The
browser-facing session mechanism translates a verified session into an internal
caller context. It does not accept principal, role, expiry or permission claims
from HTTP bodies, headers chosen by a browser, queue payloads or peer messages.

Application permission checks consume a narrow injected authority port and a
verified context. The context identifies the session/principal, runtime
generation and granted operation scope; each use case resolves canonical
resources and validates the operation with its owning domain. HTTP, native IPC
and admitted CLI adapters must all enter through this boundary. Shared wire
vocabulary has one owner; transport types and certificate details remain outside
business input/output models.

The product grants one native-admitted Userland control session access to its
intended feature set. Backend-owned permission definitions can distinguish
operator recovery from ordinary control without asking the user to maintain a
second collection/bot authorization manifest. A newly installed subsystem cannot
self-register additional privilege merely by choosing an existing session ID.
Changes to the product permission set require the native admission contract to
present the expanded scope.

| Principal               | Authority source                                                  | Examples and limits                                                                                                                                                                                                          |
| ----------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authenticated Userland  | Native session admission plus backend permission definitions      | Configure/start/stop supported bots, edit validated bidding configuration, and use local chat controls within the granted feature set. The browser session has no wallet private key or broker credential.                   |
| Native operator         | The native application and explicitly permitted IPC caller        | Admit/revoke sessions, provision local runtime identity, unlock custodial wallets and recover/stop the composition. Session admission is reusable; ordinary configuration edits do not prompt again in native UI.            |
| Backend service         | Supervisor-issued current-generation role                         | Translate admitted operations into canonical durable commands and publish only its required work. It cannot mint new native sessions.                                                                                        |
| Trading/indexer service | Its own current-generation role plus admitted durable work/policy | Execute bounded domain operations, consume assigned queues and access required adapters. A valid service identity alone is not permission to execute arbitrary browser-shaped commands.                                      |
| Future P2P service      | Supervisor-issued local service role                              | Transport and store validated peer text under local chat policy. Remote peer identity grants no authority over local bots, config or wallets. The contract is independent of whether the service is Rust or another runtime. |
| Admitted CLI            | Explicit native-issued operator admission                         | Invoke supported typed operations through the common authorization boundary; it must not recover ambient installed credentials or bypass use cases.                                                                          |

Do not forward a browser bearer token through every subsystem. Internal peers
authenticate themselves independently. Durable work records carry immutable
references to the accepted operation, canonical input/policy revision and its
authorization decision; only authorized producers can create those records.
Consumers load canonical work and enforce their service and domain scope.
Cryptographically signing every job is not required if the trusted producer,
authenticated transport and trusted database already establish that boundary;
signatures would not protect a process that can also rewrite trusted policy or
steal its signing credential.

SQLite/app-data access is a separate assumption. Per-service NATS credentials
cannot constrain a process that can directly rewrite job and policy tables.
Ingress protection therefore excludes arbitrary access to application-private
files, process memory and executable replacement. If a later requirement includes
mutually hostile local services, use separate OS principals and mediated storage;
do not claim that HTTP sessions or broker roles provide that isolation.

## Accepted Commands and Revocation

Session lifecycle is defined by the main discovery protocol. Every effectful
use-case gate must nevertheless define an admission linearization point. Check
permission, canonical revision and session validity before committing an
operation receipt, requested state and outbox work in one application-owned
transaction. Revocation that wins before this point rejects the operation.
Revocation after a committed decision follows the documented accepted-operation
policy; a lost HTTP response or disconnected tab is not proof of rollback.

Use a client operation ID with principal scope and a canonical payload digest.
An identical retry returns the accepted result; changed input under the same ID
fails. Result lookup is independently authenticated. Retain operation identity
across runtime restart while rejecting prior runtime transport credentials.
The existing bidding outbox is a useful execution mechanism, but it does not
provide this inbound HTTP receipt contract.

Distinguish browser access revocation from stopping autonomous work. If a bot is
configured to outlive a browser session, its continued authority derives from the
durably accepted bot policy, not a stale browser cookie. Native recovery must
offer a separately enforceable stop/revoke-work action. Revoking bot authority
must fence new signing/admission, reconcile queued work and report previously
published offers, submitted transactions and unfinished cancellations. Existing
marketplace effects cannot be retroactively erased by expiring a session.

For future WebSocket/SSE/chat streams, bind the connection to the admitted
session and current runtime, recheck authorization for each command, and close
or invalidate connections on expiry/revocation. Heartbeats must not silently
renew absolute session lifetime. Read subscriptions need bounded buffering and
must cease protected disclosure after revocation. Peer transport reconnect is
separate from renewing a local browser's command authority.

## Bidding: Change Policy Provenance, Preserve Validation

Today, [bot start](../../../src-tauri/src/wallet/tauri/bot_commands.rs) resolves an
Admin-proposed `BiddingMandateDraftDto` against the canonical backend catalog,
freezes it before native review, re-resolves it before decryption, and delivers
the accepted mandate in the one-shot secret envelope. That creates the duplicate
native collection/cap configuration the new requirement removes.

Meanwhile, [UpsertTokenBiddingJobUseCase](../../../backend/src/application/use-cases/trading/upsert-token-bidding-job.ts)
already resolves chain, collection, token support and pricing before persisting
desired job state with an outbox command. Collection, trait, batch, tier and
settings mutations have parallel use-case entry points. Preserve and strengthen
these owners; adding authentication must not move business validation into a
TLS gateway or duplicate it in native UI.

The target is one canonical, versioned bidding configuration entered in
authenticated Userland. Admission records its authorized revision. Native
wallet unlock can load that authenticated configuration and display a concise
custody/start summary; it must not require a second manually entered collection
or ceiling list. Secret custody, explicit wallet unlock and key-recipient
integrity remain native responsibilities.

The signer consumes policy derived from that same accepted configuration. At
startup, bind the snapshot to wallet, chain, bot and runtime generation. During
runtime edits, use a typed authenticated update channel with monotonic policy
revisions and explicit acknowledgment. Serialize revision changes with final
signing admission; reject missing, stale, reordered or mismatched revisions.
Do not claim active changes have applied merely because the backend committed
them. A requested restrictive update must fence stale signing before it is
reported as effective. A grant increase is effective only after the signer has
accepted that authorized revision. This supports ordinary Userland changes
without native review for each job and without reading arbitrary mutable DB
values as authority.

| Existing check                                    | Source and preservation requirement                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Canonical collection, quantity and per-NFT amount | [BiddingMandate.assertOfferAuthorized](../../../trading/src/domain/bidding-mandate.ts) checks collection ID/address/OpenSea slug, quantity, positivity and amount against the unit cap. Replace native-only provenance with accepted canonical policy while retaining these checks.                                                      |
| Valid final order and one-signature scope         | [OpenSeaPolicyWallet](../../../trading/src/adapters/opensea/open-sea-policy-wallet.ts) checks policy, allowance cap, expiration and trait trust, validates EIP-712 shape and pinned identities, permits one signature and rejects generic SDK wallet actions. Retain the validation independently of SDK behavior.                       |
| Protocol identities                               | [OpenSea mainnet security policy](../../../shared/trading/open-sea-mainnet-security-policy.ts) owns chain, Seaport, SignedZone, conduit and WETH pins. Future chains need explicit domain policies; a generic session grant does not establish protocol safety.                                                                          |
| Approval transaction scope                        | [WETH approval service](../../../trading/src/adapters/wallet/viem-weth-allowance-approval-service.ts) reasserts amount/spender/fee/nonce policy immediately before submission. Preserve final-call validation under the accepted policy revision.                                                                                        |
| Wallet recipient and generation                   | [Signing-authority consumption](../../../trading/src/runtime/trading-signing-authority.ts) checks bot kind, wallet address and key-derived address and erases owned key buffers. Preserve native start fencing and the integrity-checked one-shot secret channel described in [wallet custody](../03-wallet-keystore-and-bot-unlock.md). |
| Cancellation and observable state                 | [Command reconciliation](../../../trading/src/application/use-cases/bidding/bidding-job-command-reconciler.ts) tracks durable retries and cancellation failures. Retain cancellation of tracked old offers outside the current placement policy; expose accepted request separately from completed marketplace effects.                  |

Per-offer ceilings and a WETH allowance cap are not aggregate exposure or
cumulative spending guarantees. The migration must preserve that limitation in
product language. If aggregate budgeting is added, it requires atomic
reservations and reconciliation of prior, partially filled, unresolved and
cancellation-pending offers; session authentication alone supplies none of them.

## Authenticated Content Is Command-Authorizing Code

A compromised authenticated Userland script can exercise all authority granted
to that session. HttpOnly cookies prevent ordinary cookie reads, but do not stop
same-origin injected code from sending commands. This residual risk is accepted
only with explicit prevention and containment work; it must not be hidden by
claiming native admission proves each later click.

Ship executable assets with the trusted application and serve them only through
the authenticated TLS identity. Introduce and test a browser CSP covering actual
Userland assets, script sources, framing, base URLs and connections. The current
[backend response headers](../../../backend/src/http/common/response-headers.ts)
do not establish a Userland CSP, and the CSP in Tauri configuration protects a
different rendered surface. Verify compatibility with supported extension
wallets rather than assuming a native WebView policy transfers to browsers.

Render P2P messages as escaped text. If formatting is later supported, parse it
with a restrictive maintained sanitizer and reject active URLs/elements. Remote
images, metadata, HTML previews and peer attachments must never become
same-origin executable application content. The existing
[TokenMediaFrame](../../../frontend/src/lib/components/TokenMediaFrame.svelte)
uses `sandbox="allow-scripts"` without `allow-same-origin` and a no-referrer
policy; preserve that isolation and test attempts to invoke parent commands or
forge `postMessage` actions. No peer-supplied message should select a local
command name, permission claim or native action.

Add hostile-content fixtures that attempt script injection, URL scheme abuse,
frame escape, command-shaped peer messages and resource exhaustion. A successful
benign write demonstration does not verify these controls or general XSS safety.

## Staged Integration Gates

The main design owns TLS/bootstrap experiments and browser/platform readiness.
The following gates were open at the discovery handoff. The
[production implementation record](06-production-implementation.md) describes
the implemented controls, completed local checks and remaining qualification:

| Stage                        | Deliverable and existing backlog                                                                                                                                                            | Evidence needed before the next dependent stage                                                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inventory and contracts      | `BKL-052`: classify every route/adapter, native command, broker role, CLI and optional deployment; define caller context, permission owner and accepted-command contract.                   | Registration checks cover every route/method and explicit exceptions; enumerate each direct publisher and storage consumer; verify private context cannot leak through public read mode.                                                                 |
| Composition identity         | `BKL-052`; Windows file/credential protection also depends on `BKL-059`. Authenticate runtime generation, readiness and internal peers; provision broker roles and reject anonymous access. | Real NATS tests reject unauthorized clients, cross-role subjects/management, stale generation and surviving connections after revocation; test fake listener, child death, restart and credential cleanup on each supported platform.                    |
| Common use-case admission    | `BKL-052`: apply authority checks and transactional operation receipts across HTTP, native and supported CLI adapters.                                                                      | Unauthorized principal/origin/scope, forged identity, replay, changed payload, revocation-vs-commit and response-lost-after-commit tests; verify no mutation or enqueue on rejected requests.                                                            |
| Userland policy migration    | `BKL-052`: canonical bidding configuration and signer revision protocol; remove duplicate native mandate entry only after the full path works.                                              | Real synthetic signer tests reject stale/mismatched policy and malformed final SDK payloads; browser flow covers configure, enable, edit, restrictive change, stop and recovery without duplicate configuration. Keep native wallet custody tests green. |
| Work revocation and recovery | `BKL-064`, with purge safety in `BKL-065`: distinguish session expiry, work authority revocation and terminal external effects.                                                             | Pause/update/revoke during queued work, an unresolved placement await, signature creation and submission; restart and purge preserve cancellation/receipt/recovery evidence. No claimed shutdown from admission flags alone.                             |
| Additional subsystems        | Reuse `BKL-052`; `BKL-025` for future chain identity and `BKL-050` for future sniping. Chat gets its own scoped use cases and peer-content boundary.                                        | A second harmless subsystem uses the same admission service without another Admin manifest; cross-subsystem scope denial; persistent-connection revocation; hostile peer content cannot execute commands.                                                |

Do not mark `BKL-052` complete from the isolated HTTPS experiment. Completion
requires the production inventory, common admission, internal identity, bidding
migration and applicable platform/content gates. The experiment establishes a
feasibility slice; these staged gates define the remaining implementation work.
