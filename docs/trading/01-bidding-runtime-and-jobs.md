# Bidding Runtime and Jobs

This document is the current-state reference for ArtGod bidding.
User-facing automation capabilities and backend/API coverage are detailed in
[Bidding Automation Capabilities](02-bidding-automation-capabilities.md).
Snapshot authority, adaptive freshness, and scaling limits are detailed in
[Market Data and Scaling](03-market-data-and-scaling.md).
The opt-in metrics endpoint, Grafana dashboard, and operator recovery path are
in [Bidding Runtime Observability](03-bidding-runtime-observability.md).
Trait competition matching and immutable presets for extra targets are detailed in
[Trait Bidding Competition](04-trait-competition.md).

## Status

Bidding is the first trading runtime implemented in ArtGod.

Current implementation:

- the real bidding runtime runs from `trading/dist-desktop/bidding-bot-runtime.mjs`
- declared bidding jobs are stored in SQLite
- backend/Userland expose mutation paths for token, trait, and collection bidding jobs
- running bots reconcile DB job commands without restart
- bid-book UI reads either the bot snapshot projection or canonical orders fallback
- Userland bidding automation can draft jobs from token cards, trait filters, collection bids, and bid-book rows
- collection-scoped price tiers can resolve reusable floor/ceiling/delta settings into scalar job specs
- sniping remains staged but not functionally ported

Admin start eligibility depends on OpenSea capability. If `OPENSEA_INTEGRATION_MODE=disabled`, or `auto` has no `OPENSEA_API_KEY`, the Admin UI reports the OpenSea disabled reason and the native command refuses to start the bot. Bidding also stays disabled until `OPENSEA_STREAM_SECRET_KEY`, `OPENSEA_BIDDING_SECRET_KEY`, and `OPENSEA_SNAPSHOT_SECRET_KEY` are configured.

## Hard Invariants

- The bidding runtime keeps direct OpenSea stream, REST, SDK, and snapshot lanes.
- The bot's collection-offer snapshot is the authoritative broad competition
  view for token and collection jobs; target-specific OpenSea reads remain
  authoritative for narrow lookup and recovery.
- ArtGod `orders` rows are never used for bidder competitiveness or placement decisions.
- OpenSea stream events are wake-up hints only; missed stream events are expected.
- Broad collection/trait offer stream events and exact-token offer stream events are coalesced before bidder refresh so flood traffic cannot monopolize command processing.
- User-driven job commands stay serial at the durable command layer, but their immediate job refresh uses command-priority OpenSea reads/writes and is not queued behind hot-refresh or full-scan work for unrelated jobs.
- Command reconciliation may complete an enabled-job command without another OpenSea pass when the current bot process has already verified an active order for the same job revision.
- The snapshot lane polls at the configured cadence. Per-collection refreshes
  are serialized and deduplicated, and freshness adapts to the last successful
  fetch duration within configured minimum and maximum TTLs.
- Snapshot-backed commands reuse a usable collection snapshot and request
  background refresh; only the first missing snapshot may block when a job
  cannot be evaluated safely without it.
- Failed TTL-aware refreshes back off with jitter. Forced recovery can bypass
  the TTL gate but still uses the dedicated snapshot request limiter and
  per-collection refresh serialization.
- Job execution remains per-job serialized.
- Token trait matching reads normalized `token_attributes` joins; bidding hot-refresh does not parse `token_metadata.attributes_json` or `token_metadata.raw_json`.
- Marketplace token bidding targets must be canonical `tokens` rows. Extension-synthetic tokens can be shown in browsing surfaces, but frontend bidding selection and backend job mutation exclude them before bot commands exist.
- Human-readable config, API, UI, and logs use Ether units; low-level EVM calls and persisted amount columns may use wei strings.
- Wallet secrets never enter env, CLI args, SQLite, frontend state, or logs.
- In the installed desktop app, connected Userland saves jobs through the
  authenticated backend. Native unlock fixes the wallet, chain, allowance,
  approval and onchain cancellation fee limits, nonce policy and SignedZone
  trust for that process. An offer-capable bot can apply new accepted jobs
  and revisions while running.
- Only enabled, accepted job revisions with matching ArtGod `collectionId`,
  contract address and OpenSea slug enter market preparation and scheduling.
  Backend validates exact-token membership in the collection scope. The
  signer checks the specific token or criteria and limits of the current job.
- A running offer-capable bot can cancel a tracked order even after the job
  has been paused or archived. Background retries always use offchain
  cancellation.
- Placement caps apply to each offer. The public alpha does not enforce an aggregate job, open-order, or spend budget within an authorized collection.
- Operator-selected RPC endpoints are assumed to report chain state truthfully; ArtGod does not independently verify them.

## OpenSea SDK / API Surface

The bidding runtime uses `@opensea/sdk` `16.4.0` through the SDK's viem entrypoint.
SDK concrete types remain isolated in runtime composition and the OpenSea adapters; the bidding core consumes local ports.

For public-alpha compatibility, OpenSea still owns its existing offer build and
post flow. It does not receive ArtGod's transaction-capable wallet client. The
SDK receives ArtGod's read-only viem `PublicClient` plus a restricted wallet
facade that rejects transaction, contract write, message-signing, and
transaction-signing requests. Each placement or offchain cancellation authorizes
exactly one typed-data signature, and ArtGod validates that payload before
forwarding it to the in-memory signer. The read-only viem RPC transport rejects
state-changing JSON-RPC methods before an endpoint is selected.

Offer signature policy pins mainnet Seaport 1.6, the OpenSea conduit key, and
OpenSea SignedZone. It also validates the maker, canonical WETH token, exact
operator-requested spend, mandate-authorized allowance cap, target collection/token and
quantity, expiration, and consideration item shape. Marketplace fee allocations
must remain WETH consideration within the exact offer spend, so they cannot
increase wallet spend beyond the requested bid amount.
Collection-offer SDK calls require the OpenSea slug to equal the job slug.
Immediately before signing, the installed bot retrieves that one job over
mutual TLS and compares its identity, revision, target, strategy, quantity and
per-NFT limit. Backend atomically checks the enabled job and requires the
current revision and digest to be acknowledged and effective in this runtime
before granting a fresh lease for the maker, signed payload digest, Seaport order
hash and expiration. Only a receipt matching that order hash and the pinned
Seaport address completes the lease as submitted. The completion transaction
records the order ID, protocol, placing revision, unit price and timestamps in
the same active-order row the bot uses for cancellation. A crash before that
commit leaves the lease unresolved. A crash after it preserves the order even
if Trading has not yet written its market decision. Replaying a committed
receipt cannot restore an order subsequently cleared by the bot.

An absent or mismatched order identity after signing leaves the result
uncertain. Even a placement retry with an adjusted duration cannot obtain
another signature for that job while its lease is unresolved. The bot checks
the assigned wallet's unresolved orders against finalized chain state. Expiry,
cancellation or a full fill can settle an unknown outcome across restarts.
See [canonical bidding and recovery](../desktop/trusted-userland/06-production-implementation.md#canonical-bidding-and-recovery).

SDK or API drift in the pinned contracts, domain, schema, or payload shape fails
the placement before signing and requires an explicit ArtGod review.
The strict alpha policy also fails closed for collection-specific custom zones
and OpenSea Shared Storefront/lazy-mint target remapping until ArtGod models and
pins those target rules explicitly.

OpenSea trait and multi-trait offers are the explicit trust exception. Their
exact trait criteria can be enforced by OpenSea SignedZone rather than committed
in the maker's EIP-712 order. Live placement is therefore disabled by default
for those targets. `BIDDING_TRUST_OPENSEA_SIGNED_ZONE_FOR_TRAIT_OFFERS=true`
consciously accepts that pinned OpenSea service boundary; discovery, bid-book
display, and negative management of existing trait jobs remain available while
placement is disabled. The bidding panel does not expose a creation form for a
new trait target in that state. Existing trait jobs show their saved inputs as
read-only and expose only pause/archive until the setting is enabled and infra
is restarted.

Current REST/SDK calls:

- exact-token offer discovery: `api.offers.getOffersByNFT(collectionSlug, tokenId, limit, next)`
- collection snapshot and recovery: `api.offers.getAllOffers(collectionSlug, limit, next)`
- collection/trait discovery: `api.offers.getCollectionOffers(...)`, `api.offers.getTraitOffers(...)`, `api.collections.getTraits(...)`
- fallback best-offer lookup: `api.offers.getBestOffer(collectionSlug, tokenId)`
- direct order recovery: `api.orders.getOrderByHash(orderHash, protocolAddress)`
- duration-limit sync: `api.orders.getDurationLimits(orderType)` at startup and hourly (`OpenSeaOfferDurationPolicy`)
- placement: `sdk.createOffer(...)`, `sdk.createCollectionOffer(...)`
- cancellation: `sdk.offchainCancelOrder(...)` by default; direct pinned Seaport 1.6 `cancel(OrderComponents[])` through `ViemSeaportOrderCancelService` only when an explicit inbound `cancel_active_offer` command hits OpenSea's 5-minute recent-order window and `BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ETH > 0`

The old `getOrders` API shape is not part of the bidding runtime contract anymore.
Maker-specific token offer recovery filters the paginated NFT-offer response in the adapter.

OpenSea response casing is normalized only at adapter/parser boundaries. The
shared bidding-offer parser and recovery adapter accept SDK camelCase and raw
API/stream snake_case shapes for order identity, protocol data, trait criteria,
and encoded token IDs; the bidding core does not branch on SDK version shapes.

## OpenSea Stream Surface

The bidding runtime uses `@opensea/stream-js` for wake-up events only.
The current package version is `0.4.0`; its SDK surface is isolated behind the
bot's OpenSea stream adapter.

The market event adapter shares envelope and NFT identity decoding with the
indexer through `shared/opensea/payload.ts`. Malformed NFT IDs yield no explicit
token ID. A missing order hash still permits a valid token wake-up hint. Price,
scope and trait mapping remain the adapter's responsibility.

Current stream calls:

- `onCollectionOffer(collectionSlug, callback)`
- `onItemListed(collectionSlug, callback)`
- `onItemSold(collectionSlug, callback)`
- `onItemTransferred(collectionSlug, callback)`
- `onItemReceivedBid(collectionSlug, callback)`
- `onTraitOffer(collectionSlug, callback)`

Stream events can include a `version` field, but bidding decisions still come from the authoritative REST snapshot lane.

## Runtime Bootstrap

The desktop supervisor starts wallet-bound trading bots only after an explicit operator unlock.
The Rust process owns keystore decryption and sends the unlocked key to the Node
bot in one exact stdin secret-envelope frame. It keeps the writer open afterward
only as the desktop parent's liveness lease.

An unlock with no enabled job is available only to recover unresolved
signatures. That runtime starts its heartbeat and checks finalized orders.
It creates no marketplace SDK, transaction client or command consumer.
Pending cancellations alone do not authorize startup. To resume normal
bidding, enable a job in connected Userland and restart the bot.

An offer-capable bot starts in this order.

1. derive the secret-envelope v4 frame length from its bounded header, read that
   exact mutable frame without waiting for EOF, validate its metadata and native
   bidding mandate including the required start policy, construct exactly one
   viem account, verify its address, install the role-specific service
   identity and erase the full frame before any later bootstrap work
2. load typed trading config and require its chain and every security-relevant
   global bidding setting to agree exactly with the native start policy
3. mark previously tracked active offers as unverified for enabled bidding jobs
4. match enabled SQLite jobs against the backend's accepted workload and
   perform the initial policy and recovery check before creating a transaction client
5. wire OpenSea lanes, metadata lookup, WETH balance/allowance, native mandate policy, transaction policy, and logging adapters
6. emit `bot_bootstrapping` before long allowance/snapshot/price bootstrap work
7. reconcile the pinned OpenSea conduit WETH allowance up or down to the exact
   mandate cap, including revocation when the cap is `0`
8. sync OpenSea duration limits and bootstrap authoritative collection-offer snapshots and current prices for admitted jobs
9. acknowledge the warmed schedule if it matches the current workload, then replay committed commands before starting streams and snapshot polling. During replay and live updates, install the changed job before checking schedule agreement. If the revision is pending, subsequent commands can proceed and the scan can evaluate the job after the revision becomes effective
10. start OpenSea stream listeners and steady-state snapshot polling from the post-command enabled-job set
11. start the continuous job scan loop, command reconciliation loop/listener, and heartbeat
12. start failed-cancellation reconciliation and regular policy checks
13. emit `bot_ready` only after bootstrap is complete

`trading_bot_runtime_state` stores non-secret bot heartbeat state and the UUID of
the exact process session publishing that heartbeat. During the first
bootstrapping write, the Node process atomically replaces its rows in
`trading_bidding_runtime_authorized_collections` with the startup review.
Standalone development reads can use those session-bound rows. Installed
bid-book reads use the current canonical collection policy, the bot's
heartbeat and the effective revision for this runtime epoch.
Backend bid-book reads also use the heartbeat to decide whether the bot snapshot projection can be treated as live.
Active-order evidence restored from a prior bot process is rendered as `verifying`
when the current boot can verify it. Without current collection authorization,
that saved evidence is `unconfirmed`; it does not assert that the bid is still
active in OpenSea. An explicit cancellation command on the existing job performs
the normal order lookup and cancellation, producing `canceling`, `cancel failed`,
or `cancelled` evidence without enabling background bidding work.

## Current Runtime Mode

The current bidding runtime is optimized around a background-maintained market
view plus narrow command and hot-refresh lanes.

Command reconciliation:

- claims ordered command rows one at a time
- reloads the authoritative job declaration before mutating in-memory bidder state
- marks installed commands without an accepted bidding operation as terminal
- skips create/update commands without a currently admitted enabled job before
  market preparation and completes those rows without retrying
- replays committed startup commands before OpenSea stream subscriptions and
  steady-state snapshot polling start
- updates watched snapshot collections and direct stream subscriptions after
  command effects
- can finish an enabled-job command idempotently when the bot already verifies
  an active order for the same job declaration

Hot refresh:

- treats stream events as signals only
- coalesces broad collection/trait events and exact-item events separately
- keeps the highest-price queued event per signature
- uses cooldowns from `BIDDING_HOT_REFRESH_*`
- criteria-offer snapshot refresh from hot-path events is opt-in through
  `BIDDING_CRITERIA_REFRESH_TRAITS_BY_COLLECTION`; the default empty map keeps
  hot refresh behind the normal coalescing and snapshot freshness gates
- cancels queued work on runtime shutdown
- summarizes no-effect logs so spammed streams stay observable without
  dominating logging or CPU

Offer discovery:

- token jobs read live exact-token offers, cached broader snapshot offers, and a
  best-offer fallback
- token jobs include collection-wide offers directly and match broader
  criteria offers against normalized token metadata unless an operator-supplied
  `BIDDING_TOKEN_CRITERIA_TRAITS_BY_COLLECTION` entry intentionally restricts
  which criteria trait types are considered for that collection
- collection jobs prefer cached collection snapshots and use live collection
  pagination only when no usable snapshot exists; trait-scoped jobs use the
  all-offers endpoint for that fallback so broader and extra standalone trait
  competition is available
- competitive trait jobs remain on live collection and trait endpoint reads
  because they need collection-wide context plus trait-bucket fan-out
- full collection all-offers snapshots still back broad competition context and
  bid-book projection, which is the next scaling boundary for heavily spammed
  collections

## Bid Price Selection

The bot calculates WETH unit offer prices in bigint wei. The marketplace adapter
supplies rounding through the bidding port; OpenSea's reusable rule lives in
`shared/trading/open-sea-offer-price.ts` and follows its
[published offer precision limits](https://docs.opensea.io/changelog/api-changes).

| Unit offer price             | Allowed price step |
| ---------------------------- | ------------------ |
| `0.0001` to below `0.1` WETH | `0.0001` WETH      |
| `0.1` to below `1` WETH      | `0.001` WETH       |
| `1` WETH and above           | `0.01` WETH        |

Configured ceilings and cached WETH balance limits round down. Configured floors
and competitor-plus-delta targets round up, then stay capped by the effective
ceiling. This preserves the existing behavior of lowering the effective floor
when the balance is below the configured floor. When that floor is affordable,
a range containing no valid price resolves to a zero effective ceiling. Limits
below the minimum positive offer also use this existing skip/cancel path.

For a `1.3`–`1.4` WETH job with a `0.01` WETH delta and a cached balance of
`1.3016563` WETH, the effective ceiling is `1.3` WETH. Placement, active-order
comparison, runtime price/constraint tracking, and hot-refresh ceiling checks
use that normalized price, preventing rejected balance tails and repeated
replacement attempts. Persisted job settings retain their declared values.

## Runtime Logging

The bidding bot emits JSON Lines through the shared ArtGod logger. Every
operator-facing runtime log sets stable `component` and `action` fields for
Alloy/Loki labels, and puts job, collection, token, offer, transaction,
snapshot, retry, and error details into dedicated JSON payload fields.

Lifecycle payloads such as `bot_bootstrapping` and `bot_ready` remain the
supervisor control protocol and are separate from diagnostic log entries.
Snapshot bootstrap emits collection start/progress events and repeats the current
collection on the bot heartbeat cadence while the initial all-offers fetch is
running.
Startup command replay emits the `command_reconciliation` bootstrap phase so the
supervisor can distinguish command work from a dead startup. During startup
command replay, each claimed command emits immediate start/finish progress and
the current command is re-emitted on the bot heartbeat cadence while it is still
running. Current-price bootstrap logs each token candidate start and completion.

No-effect hot-refresh logs are summarized per collection/scope/type/reason so
irrelevant stream flood remains visible without emitting one log line per event.

The optional Prometheus endpoint reports aggregate lifecycle, command,
job-refresh, stream, OpenSea, snapshot, bid-book, and process pressure without
using job, collection, token, order, address, or wallet identifiers as metric
labels. Use `docs/trading/03-bidding-runtime-observability.md` for the complete
operator path and dashboard interpretation.

Bot logs must never include wallet private keys, secret-envelope payloads,
OpenSea secret keys, or raw OpenSea request/stream payloads.

## Job Persistence

SQLite is the only supported declared-job source.
The temporary JSON job file source has been removed.

Primary tables:

- `trading_jobs`: common declared job envelope for bidding and future sniping
- `trading_bidding_job_specs`: bidding strategy fields (`floor_wei`, `ceiling_wei`, `delta_wei`, quantity, target trait criteria, and `competition_preset_version_id`)
- `trading_bidding_competition_presets` and `trading_bidding_competition_preset_versions`: collection inventory and immutable target/extras definitions selected by jobs
- `trading_bidding_job_runtime_state`: bot-owned active-offer/runtime state for cancellation and diagnostics
- `trading_bidding_runtime_authorized_collections`: non-secret snapshot of the native startup review for each process session
- `bidding_job_authorizations` and `bidding_policy_revisions` bind job revisions to accepted operations
- `bidding_signature_leases` records signature and submission outcomes, including unfinished work
- `bidding_policy_runtime_ack` tracks the acknowledged and effective policy revisions
- `trading_bidding_order_cancellations`: bot-owned active-offer cancellation lifecycle facts for bid-book visibility and stale-index suppression
- `trading_job_commands`: durable Outbox for bot-side effects

Trait jobs reference one immutable preset version for extra targets. Editing or
archiving a preset does not change job declarations or emit job commands;
explicit job selection changes use the declaration/outbox transaction. Backend
and bot reads resolve pinned versions through a shared joined projection. See
[Immutable Versions and Job Updates](04-trait-competition.md#immutable-versions-and-job-updates).

Admin displays the current accepted policy. Backend derives each collection's
maximum `ceiling_wei` across enabled, accepted jobs using exact integer
comparisons. Native review reads these aggregates in bounded pages pinned
to the requested revision and digest. Each individual job retains its own
ceiling for signing.

Implemented bidding UI:

- collection bidding offers page is the primary operations surface for bid display and job targeting
- asks, tokens, and offers pages expose shared bidding target controls where write controls are allowed
- token detail renders the shared bidding automation panel inline for exact-token jobs
- reusable automation panel supports create, modify, activate, pause, and archive across target kinds
- price-tier panel supports collection-scoped tier settings, tier CRUD, ordering, and staged reapply

Backend mutation contract:

- an installed write commits the desired job, policy binding, receipt and
  command rows in one SQLite transaction
- backend publishes a JetStream wake-up only after the DB transaction commits
- JetStream is a speed-up signal, not authoritative state
- bot also scans pending command rows periodically for recovery

## Runtime Reconciliation

The bot treats DB job state as authoritative declared state.
After each command wake-up or recovery scan, it reloads enabled jobs before mutating live runtime state.

Command effects:

- `job_created` / `job_updated`: add or replace an authorized enabled job and run an immediate refresh when safe; otherwise skip and complete the command without marketplace work
- `job_paused` / `job_archived`: remove the job from scheduling and request active-offer cancellation
- `cancel_active_offer`: cancel the job-scoped active offer through the bot's OpenSea adapter
- `cancel_active_offer` is idempotent when neither the command payload nor the recovered job state has a tracked active OpenSea order id; the bot completes the command without probing OpenSea by target
- `cancel_active_offer` is also idempotent when OpenSea active-offer discovery and direct order recovery prove the tracked order id is already absent; the bot records the cancellation as completed and clears runtime state
- inconclusive direct order recovery keeps the command retryable because the bot cannot prove whether the order is still live
- terminal cancellation failures are written back to `trading_bidding_order_cancellations` so the bid book renders `cancel failed` instead of leaving an unresolved `canceling` row
- failed cancellation rows are periodically rechecked by `BIDDING_FAILED_CANCELLATION_RECONCILE_MS` and marked completed only after OpenSea proves the tracked order is absent
- dry-run keeps those recovery lookups and may repair local state when OpenSea proves the order absent, but it never places a live offer or emits a cancellation signature; an active remote order remains unresolved

Skipping a command leaves its saved declaration unchanged. At a later authorized
boot, startup loads the latest enabled spec without depending on replay of the
already completed command. Cancellation reads retain the tracked order and the
revision that placed it even after later spec edits; current strategy state still
requires a matching declaration revision.

Reconciliation also updates watched collections:

- authorized enabled token and collection jobs define which collection snapshots should
  poll; competitive-trait-only collections do not use the broad snapshot lane
- authorized enabled jobs define which OpenSea stream subscriptions should be active
- snapshot polling stops when no enabled snapshot-backed job remains, and the
  stream subscription stops when no enabled job remains for the collection

OpenSea HTTP retry behavior is shared with the main app config through
`OPENSEA_HTTP_RETRY_*` and `OPENSEA_RATE_LIMIT_*`. The bidding OpenSea adapter
classifies structured OpenSea `codes` (with message/status fallbacks) so stable
target validation errors and OpenSea orderbook policy rejections do not stall
the ordered command queue behind repeated SDK retries:

- item offers enforce OpenSea's `+1%` minimum outbid increment (rounded up to
  offer precision) against another maker's best item offer while keeping
  user-configured `delta` over collection/trait offers; when the minimum legal
  outbid exceeds `effectiveCeiling`, the bidder clamps to an exact legal draw at
  the competitor's item bid and records the `Ceiling` constraint
- active item offers are held rather than cancelled to step down while
  `myPrice <= effectiveCeiling` (preventing two-wallet cooldown baiting), while
  offers above `effectiveCeiling` still cancel immediately; ERC-721 item
  renewals near expiry place a fresh offer and let the expiring one lapse
  naturally
- offer expirations combine static per-scope config bounds with startup/hourly
  `duration_limits` sync and reactive adjustment on expiration errors
- durable `OfferPolicyGate` deferrals (`repost_cooldown`, `rate_limited`,
  `credits_exhausted`, `active_offer_cap`, `duration_too_soon`,
  `onchain_cancel_required`) persist in `trading_bidding_job_runtime_state` so
  affected jobs wait safely without blocking unrelated jobs or commands
- explicit inbound `cancel_active_offer` commands fall back to pinned Seaport
  1.6 onchain `cancel(OrderComponents[])` inside OpenSea's 5-minute window when
  `BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ETH > 0`; strategy-driven cancellations
  and explicit cancels with cap `0` never send onchain transactions and instead
  schedule free offchain retry (`next_retry_at`) after the 5-minute window via
  `FailedOfferCancellationReconciler`

## Bid Book Projection

The bid-book UI uses a read model optimized for display.
It is separate from bidder decision-making.

Projection tables:

- `trading_bidding_bid_book_rows`: materialized active bids by collection, source, scope, maker, unit price, quantity, validity, placement time, and display metadata
- `trading_bidding_collection_bid_book_state`: projection freshness, row count, duration, and last error per collection/source
- `trading_bidding_job_runtime_state`: bot-owned active-offer feedback and market decision state that lets backend bid-book reads connect declared jobs to live orders

Bot snapshot projection:

- runs inside the bidding runtime as a fire-and-forget sidecar after collection-offer snapshot refreshes
- only projects collections with authorized enabled snapshot-backed bidding jobs
- coalesces concurrent notifications per collection
- throttles projection by `BIDDING_BID_BOOK_PROJECTION_THROTTLE_MS`
- selects the OpenSea snapshot while the collection has enabled jobs and the bot heartbeat is active, including stale and empty snapshots
- does full transactional replacement for one collection
- logs row count and elapsed time on every successful projection
- records projection errors without failing snapshot refresh or bidder decisions

Backend source selection:

- use `bot_snapshot` when the collection has enabled bidding jobs, the bot lifecycle resolves to active from a fresh running heartbeat, and projection metadata is fresh
- otherwise use `orders`
- standard/admin reads may overlay own declared jobs as `own_job_intent` rows before the bot has landed a matching market offer
- own declared-job overlays do not require a known runtime maker address; the declared local job is already sufficient evidence that the intent belongs to the user
- public reads stay market-only and omit local jobs and authorization details
- private desktop reads resolve authorization from the current accepted policy and bot lifecycle
- `ownMakerAddress` reports only the known passive market identity used to recognize and filter observed marketplace rows; it is not the owner identity of a local declared job and does not gate own-job visibility
- own market-position badges (`winning`, `draw`, `losing`) are attached only from the bot-persisted runtime decision for the active order id
- prior-process active-order evidence keeps an own row visible with strategy badges hidden; it is `verifying` when current authorization permits verification, or `unconfirmed` when that boot cannot verify the collection
- runtime-backed own rows prefer the bot-persisted active order timing even when the visible row is backed by a projected or indexed market order
- when a job revision supersedes an active order, the old exact order remains visible as a lifecycle own row while the current revision appears as a queued intent row
- an explicit cancellation fact exclusively owns lifecycle presentation for its exact job and order; runtime evidence for that pair stays excluded even after the completed-cancellation confirmation is no longer displayed
- completed own cancellations suppress stale indexed own order rows, with a short `cancelled` confirmation row before disappearance
- cancellation ownership and suppression use exact order identity, so an older cancellation cannot demote a newer active market bid on the same target
- each bid-book response reads declarations, runtime evidence, market bids, and cancellations in one SQLite read transaction so concurrent bot writes cannot mix lifecycle states
- the backend must not infer own bid position from bid-book rows or exact-scope price comparisons

Frontend feed, lifecycle, and authorization labels:

- `bid-book feed: bidding bot` means the visible rows come from the bot's current market snapshot projection
- `bid-book feed: indexed orders` means the visible rows come from canonical OpenSea orders populated by polling, reconciliation, and stream updates
- `bidding bot: starting` means the latest bidding bot runtime row has a fresh bootstrapping heartbeat
- `bidding bot: active` means the latest bidding bot runtime row has a fresh running heartbeat
- `bidding bot: inactive` means the latest bidding bot runtime row is stopped, missing, or stale
- `bidding authorization: included` on desktop means the bot is active and the current policy for the collection is effective
- `bidding authorization: not included` on desktop means the current policy has no enabled accepted job for the collection
- `bidding authorization: update required` on desktop means the bot is starting or the requested revision is still awaiting application or recovery
- `bidding authorization: inactive` means there is no fresh process session whose authority can be active
- `bidding authorization: unavailable` means the fresh runtime row lacks a usable session id, or its matched authorization row has incomplete identity or limit fields

Feed, lifecycle, and authorization are independent. An active bot can accompany
the indexed-orders feed when the market projection is unavailable or stale, and
a non-authorized collection can still receive the bidding bot's market feed.

Bid-book row materialization:

- `market_bid`: a real row from OpenSea order data, either the bot snapshot projection or canonical orders; it always carries the observed marketplace maker address
- `own_job_intent`: a local declared job or own active-order lifecycle row rendered from backend-owned runtime/cancellation facts; it is intrinsically local, carries no marketplace maker address, and remains visible before the bidding runtime has published an identity
- maker-address filters match only rows with that observed address, so identityless `own_job_intent` rows are excluded from address-filtered results while remaining visible in the unfiltered private bid book
- private `ownership=own` reads include both locally owned market bids and addressless `own_job_intent` rows; the ownership and maker-address filters are mutually exclusive
- the frontend renders an identityless own intent as plain `You`; maker links, address titles, and maker highlighting appear only after the row is an observed market bid with an address
- queued, waiting, authorization-required, authorization-unavailable, or paused own-intent rows without active-order evidence use a floor-ceiling price range because no single market order price exists yet
- enabled intent is `waiting for bidding bot` when no fresh process exists, `authorization required` when the collection is absent or its policy is pending, and `authorization unavailable` when authorization data is incomplete
- unconfirmed, verifying, replacing, canceling, cancel failed, and cancelled own-intent rows backed by active-order evidence use the real active order id and saved exact price
- token cards, bid-book rows, and bidding panels preserve the saved-order or cancellation phase even when an edited declaration also requires authorization
- runtime-active own-intent rows use the bot-persisted active order id and exact current price until the market row appears
- bid-book tables show floor and ceiling columns only when visible rows carry bid-limit or range data

## Bidding Automation UI

The bidding automation UI is a Userland control layer over declared DB jobs.
It does not change the bot's market-decision logic.

Targeting surfaces:

- `asks` and `tokens`: draft token or trait jobs from the current token-browser context
- holder-token browser: draft token jobs from the current owner-constrained token-browser context
- `offers` / bid book: draft token, trait, or collection jobs from bid-book context
- token detail: edit or create the exact-token job inline

Target controls:

- `bid on traits`: uses the current trait filter or selected trait bucket as the declared trait target
- `bid on all tokens`: creates token jobs for every matching token across the full filtered result set
- owner-token pages apply the current owner as an additional token-browser selection constraint for token jobs
- token-scoped bidding keeps only canonical marketplace-addressable tokens; unsupported synthetic token cards are not selectable as bidding targets
- `bid on this page`: narrows token jobs to currently loaded token cards
- `place collection bid`: creates or edits the collection-wide target
- `tiers`: opens collection price-tier management
- `extra targets`: opens versioned extra-target presets only in Offers' traits view

Selection behavior:

- token-card selection is opt-in and uses `Ctrl` + left click or middle click on non-link card areas
- token-card links preserve browser-native `Ctrl` / middle-click new-tab behavior
- selected-card state feeds the bidding draft, selected-count text, and card visuals from one controller

Keyboard shortcuts:

- `1` / `2` / `3` / `4`: asks / offers / tokens / bidding
- `F`: trait filter panel
- `S`: bid scope
- `T`: price tiers
- `B`: floating bidding panel collapse/expand
- `C`: clear current bidding target

Button focus behavior is centralized through the frontend pointer-focus-release helper so clicked controls do not trap later page hotkeys.

## Price Tiers

Price tiers are collection-scoped reusable pricing definitions.
Jobs still store scalar `floor_wei`, `ceiling_wei`, and `delta_wei` for the bot.

Implemented behavior:

- root tiers are user-entered scalar floor values in Ether units
- child tiers can derive floor/ceiling from parent or floor values by absolute or percent deltas
- multiple child tiers can share the same parent, so one root can anchor independent strategy branches
- each tier owns its own delta
- collection settings store the default new-tier delta and tier selector presentation mode
- automation panel can select `manual` or a tier
- selected tier pricing fills the panel with resolved floor, ceiling, and delta values
- tier changes do not silently cascade into jobs
- staged reapply previews affected tier-backed jobs and applies only explicitly selected changes

Collection settings are stored through generic `collection_settings`; bidding owns typed setting keys but does not own a bidding-specific settings table.

## Orders Fallback

The orders fallback is passive display only.
It must not feed bot decisions.

For buy offers, fallback bid-book reads map normalized `orders` columns into bid-book rows. It does not parse `raw_rest_data` or `raw_stream_data`.

The `orders` table also stores bid-book-relevant normalized columns:

- `quantity`
- `source_encoded_token_ids`

The fallback lookup uses an active buy-offer index so collection bid-book reads do not rely on token-listing indexes.

## Scope Semantics

Supported bid-book scopes:

- `collection`: collection-wide bids
- `trait`: trait/criteria bids that can contain one or more trait criteria
- `token`: exact token bids
- `token_set`: offers over an encoded token-id set
- `unknown`: parser could not classify the scope safely

Token detail bid books show all applicable scopes because a token can receive collection, trait, token-set, and exact-token bids.

Collection bidding page scope controls:

- `token`: default view; show explicit token-scoped bids as token cards, one card per token, sorted by the token's highest explicit offer
- `traits`: show trait-scoped bids
- `collection`: show collection-wide bids only

Collection-wide rows are intentionally not mixed into the trait view.
Trait facet controls render in the `token` view with normal token-browser semantics and in the `traits` view with demand-bucket semantics.
The collection view does not render trait facet controls because selected token traits do not affect collection-wide bids.

The trait-scoped bidding page facet panel defaults to OR matching.
In OR mode, selected trait key-values and ranges match any criterion within a trait-scoped bid, so a user can quickly find all multi-trait combinations involving a given trait.
The separate `OR` / `AND` control switches join mode without clearing selected filters.
AND mode keeps the stricter behavior where the bid's full trait criterion set must exactly match the selected filters.

Token-scoped offer cards are paginated with the same `limit` / `cursor` contract as token browsing.
For signal quality, token-scoped offers and trait-scoped bid rows below 10% of the current top collection-wide bid are hidden; token-card offer counts also exclude hidden token offers.
If no collection-wide bid exists, token-scoped offers and trait-scoped bid rows are not floor-filtered.

## Secure Wallet Boundary

Desktop wallet custody is documented in `docs/desktop/03-wallet-keystore-and-bot-unlock.md`.

Trading-specific rules:

- private keys are Rust-owned until the exact bot startup moment
- Rust passes key material, the native startup mandate and the private service
  identity to Node in one exact stdin frame. Additional parent writes are forbidden.
- the Node entry boundary creates one viem private-key account, verifies its
  address, and erases the aliased key bytes plus every byte of the mutable frame
  in `finally` before config, allowance, snapshot, price, or command bootstrap
- runtime composition receives only validated non-secret metadata and that one
  account capability; it receives no private-key bytes or hex and constructs no
  second account
- the Node process keeps monitoring stdin after it parses the frame and exits if
  the desktop parent closes the channel, the stream errors, or any extra data
  arrives
- Linux reinforces the portable pipe with `PR_SET_PDEATHSIG(SIGKILL)` plus a
  parent-PID race check; Windows uses a kill-on-close Job Object; macOS uses the
  retained pipe boundary
- bot process args and env contain no private keys
- bot startup replaces the ambient parent environment with the frozen ArtGod
  runtime map
- the fixed key-bearing Node arguments include `--disable-sigusr1` exactly once
  before the runtime artifact; installed desktop builds use package-local
  dependencies without an executable loader hook
- sensitive Unix child preparation sets both `RLIMIT_CORE` values to zero, which
  Node inherits across `exec`
- lifecycle events and runtime-state DB rows contain only non-secret metadata
- every bot restart requires a fresh unlock
- every start is generation-reserved before dependency waiting and unlock;
  config, wallet assignment, canonical bidding authorization, core generation,
  and critical dependencies are revalidated after the prompt and after decrypt
- Stop remains available throughout authorization review and startup, cancels
  the pending generation, and prevents stale worker publication or cleanup
- WETH allowance amount is configured in Ether units through
  `BIDDING_WETH_ALLOWANCE_ETH`, converted by Rust to a canonical wei string,
  and frozen into the native-reviewed start policy
- startup treats the mandate amount as an exact cap: higher and unlimited existing
  approvals are reduced, and `0` revokes instead of skipping the chain read
- after a submitted approval confirms, startup re-reads the onchain allowance
  and fails closed unless it equals the mandate cap
- OpenSea cannot create approval or cancellation transactions; only ArtGod's
  WETH allowance adapter and explicit-only Seaport 1.6 onchain-cancel adapter
  (`ViemSeaportOrderCancelService`) receive the transaction-capable wallet client
  (and onchain cancel requires `onchainCancelMaxGasFeeWei > 0`, cryptographic
  `OrderComponents` EIP-712 hash verification against the tracked order hash,
  and `offerer === makerAddress`)
- OpenSea receives only the account address and a typed-data signing closure
  behind the policy wallet. It receives no transaction sending, contract
  writing, arbitrary message signing, transaction signing, or unrestricted
  typed-data authority.
- Admin `Bots` displays the accepted Userland jobs. Rust obtains the canonical
  policy from the authenticated backend immediately before the prompt and
  checks the revision and digest again after review and decryption.
- The Admin launch-sized native prompt shows the frozen global bidding policy
  and one complete review page per collection: ArtGod id, contract, token-scope
  summary, OpenSea slug, `maximum WETH for any one NFT`, and the fixed one-NFT
  offer quantity. Oversized pages fail closed instead of clipping into the
  action controls.
- A script running inside an authenticated Userland session can use its bidding
  permissions. Ending the session blocks new requests but leaves accepted work,
  already signed orders and unresolved submissions in place.
- Offchain cancellation intentionally remains outside the placement mandate so
  tracked orders can still be handled after their collection is absent from the
  current mandate or the prior mandate generation has ended. Pinned OpenSea
  protocol and order-hash validation still applies.
- Existing signed OpenSea orders and the onchain conduit allowance survive bot
  stop, process death, and mandate-generation end. ArtGod does not promise
  automatic cancellation or allowance revocation. A later explicit start
  reviews a new policy and reconciles the allowance to that generation's exact
  mandate cap before signing.
- Public-alpha operation assumes a dedicated bidding wallet funded only with
  the WETH and ETH the operator is prepared to expose to alpha automation risk.
- Operator-selected RPC endpoints are trusted chain-state inputs. Selecting
  truthful endpoints is an operator responsibility; a malicious or dishonest
  selected RPC is outside the public-alpha threat model.
- Linux `exec` resets dumpability, so Rust child preparation does not claim
  post-exec Node nondumpability. A pinned native bootstrap remains deferred
  under the same-user process-memory and full-host exclusions.
- viem necessarily retains one immutable private-key representation inside the
  account closure for the process lifetime. JavaScript cannot reliably erase
  that closure; this boundary removes avoidable frame, string, and account
  copies but does not claim complete Node heap zeroization.
- `BIDDING_TX_MIN_PRIORITY_FEE_GWEI`, `BIDDING_TX_MAX_FEE_GWEI`,
  `BIDDING_WETH_APPROVAL_MAX_GAS_FEE_ETH`,
  `BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ETH`, and
  `BIDDING_TX_PENDING_NONCE_POLICY` are converted by Rust to canonical base-unit
  policy values and frozen into the mandate
- `BIDDING_WETH_APPROVAL_MAX_GAS_FEE_ETH` and
  `BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ETH` separately cap worst-case network gas
  fees as explicit gas limit times selected max fee per gas; they do not cap
  OpenSea or order fees. Setting `BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ETH` to `0`
  disables onchain cancel fallback entirely (deferring even explicit `< 5m`
  cancels to free offchain retry after 5 minutes). The explicit limit is the
  node estimate plus 20% headroom, and gas estimation fails closed
- onchain transactions use the shared EVM transaction policy from `@artgod/shared/evm/transactions`
- fee-history block count, reward percentile, and base-fee multiplier remain
  runtime estimator tuning because the selected transaction must still satisfy
  the mandate's per-gas and total network-fee caps
- immediately before `writeContract`, the allowance and Seaport cancel adapters
  reassert the pinned target contract, exact calldata, maximum fee per gas,
  priority-fee relationship, and worst-case total network fee
- while stopped or awaiting unlock, Admin `Bots` repeats the exact Config order,
  labels, help, and effective values
  for trait SignedZone trust, the WETH allowance cap, minimum priority fee,
  maximum fee per gas, maximum total WETH-approval network fee, maximum total
  onchain-cancel network fee, pending-nonce policy, item offer expiration, and
  collection/trait offer expiration beside the start action. Offer expirations
  are the lifetimes in seconds for newly created item vs. collection/trait
  offers. Admin shows the exact seconds followed by the equivalent days, hours,
  and minutes, omitting day or hour chunks below those thresholds. This display
  does not change already signed offers or imply a separate product hard
  maximum. Values are read-only text; the dry-run setting is not displayed.
  While bootstrapping or active, the `active bidding authorization` policy comes
  only from that generation's supervisor mandate DTO; current Config is
  separately labelled as next-start settings. Offer expirations stay Config-only
  and are never part of the native authorization.

## Config Surface

Dedicated OpenSea bot lanes:

- `OPENSEA_STREAM_SECRET_KEY`
- `OPENSEA_BIDDING_SECRET_KEY`
- `OPENSEA_SNAPSHOT_SECRET_KEY`
- `OPENSEA_SNIPER_SECRET_KEY` is reserved for later sniping work

Bidding runtime groups:

- snapshot cadence/freshness: `BIDDING_COLLECTION_OFFERS_*`
- bid-book projection, backend freshness, and UI live refresh: `BIDDING_BID_BOOK_*`
- bidding job scan sleep: `BIDDING_SCAN_SLEEP_MS`
- bidding hot-refresh backpressure: `BIDDING_HOT_REFRESH_*`
- bot runtime liveness: `BIDDING_RUNTIME_HEARTBEAT_*`
- command reconciliation: `BIDDING_COMMAND_*`
- failed cancellation recovery: `BIDDING_FAILED_CANCELLATION_RECONCILE_MS`
- WETH allowance cap: `BIDDING_WETH_ALLOWANCE_ETH`
- OpenSea SignedZone trait-placement trust:
  `BIDDING_TRUST_OPENSEA_SIGNED_ZONE_FOR_TRAIT_OFFERS`
- EIP-1559 fee/nonce policy: `BIDDING_TX_*`
- WETH approval gas-fee cap: `BIDDING_WETH_APPROVAL_MAX_GAS_FEE_ETH`
- explicit onchain-cancel gas-fee cap (`0` disables): `BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ETH`
- newly created item offer lifetime in seconds: `BIDDING_ITEM_OFFER_EXPIRATION_SECONDS`
- newly created collection/trait offer lifetime in seconds: `BIDDING_COLLECTION_TRAIT_OFFER_EXPIRATION_SECONDS`

Trading observability:

- `TRADING_METRICS_ENABLED` opts into the bidding Prometheus endpoint
- `TRADING_METRICS_PORT_BIDDING_BOT` selects its TCP port
- `TRADING_METRICS_HOST` selects the host only for local/deploy profiles;
  installed desktop always uses `127.0.0.1`

The indexer `OPENSEA_API_KEY` remains dedicated to indexer/offchain ingestion and should not be merged with bot keys by convenience.

## Current Limits and Future Direction

- sniping runtime port
- token-card best-bid projection, limited to tokens with active listings
- real-time user-controlled WETH allowance updates
- SQL-backed token-offer pagination for larger offer books

Snapshot depth cutoff is deliberately not enabled. The all-offers adapter walks
cursor pages to exhaustion because response ordering is not treated as an API
guarantee. A repeated cursor marks the traversal incomplete; the snapshot
service rejects the refresh and retains the previous complete snapshot, if any.
Trait-job all-offers fallback also rejects incomplete pagination. See
[Market Data and Scaling](03-market-data-and-scaling.md) for failure handling and
the conditions a bounded mode would need to satisfy.
