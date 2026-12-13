# Activities Domain

The activities domain is a feed-oriented historical projection.

It is not the system of record for ownership, fills, or offchain orders. Those
raw facts remain in their source tables and streams. The activities projection
exists to provide a product-facing historical feed shape for collection/token
activity.

Primary files:

- `indexer/src/domain/activities.ts`
- `indexer/src/domain/activity-jobs.ts`
- `indexer/src/infra/domain/activities.ts`
- `shared/market-data/storage-policy.ts`
- `shared/database/current-asks.ts`
- `indexer/src/infra/storage/sqlite-daily-listing-prices.ts`

Schema:

- `database/migrations/005_activities_schema.sql`
- `database/migrations/055_market_data_storage_lifecycle.sql`

## Projection Role

Raw source facts remain authoritative:

- `nft_transfer_events` for transfers
- `fills` for sales
- OpenSea stream events and applied OpenSea and VVV asks for listings

`activities` is the historical feed projection built from those sources.

## Inputs

The activities domain consumes three inputs.

1. `domain.activity.sync`
    - block-range sync input from the onchain pipeline
    - projects onchain activity from persisted raw facts
    - currently always published with `projection = facts_only`

2. `activities.upsert`
    - immutable normalized activity input from non-block-range producers
    - currently used by offchain dispatch for OpenSea stream-derived activity

3. `SqliteActivityDomain.projectListing`
    - synchronous projection of a newly applied snapshot ask inside Orders settlement

## Activity Shape

Activities are normalized into a feed-ready record with:

- scope (`token`, `collection`, `attribute`)
- product-facing kind
- occurred-at timestamp
- provenance (`sourceKind`, `sourceName`)
- optional order / tx / block references
- participants (`from`, `to`, `maker`, `taker`)
- economics (`amount`, `price`, `currency`)
- JSON payload for future extension-specific detail

The schema already supports broader scope kinds, but current emission is focused
on token-scoped core activity.

## Current Kinds

Retained core activity kinds are:

- `transfer`
- `sale`
- `listing_created`

The older bid-create/cancel and listing-cancel wire kinds remain recognizable
for compatibility, but offchain dispatch no longer publishes their activity
jobs and the projector rejects already-queued deliveries. The generic activity
API excludes that removed offchain history too. Independent order-state
updates still consume cancellation, invalidation and bid inputs.

Custom extension activity is emitted from persisted `collection_extension_events` rows. The generic activity row keeps `kind = "custom"`, `source_kind = "extension"`, `source_name = <extension key>`, and extension-owned payload JSON.

## Onchain Projection

`domain.activity.sync` reads persisted raw rows in the requested block range and
projects:

- `transfer` from `nft_transfer_events`
- `sale` from `fills`
- `custom` extension activity from `collection_extension_events`

Important behavior:

- sales and transfers remain separate feed items
- sales retain execution currency and fill timestamp; price is the conserved
  total attributed to that NFT item, with its quantity in `amount`
- sales use the concrete NFT item's recipient as buyer while retaining the
  protocol maker/taker identities, including purchases through routers
- projection uses idempotent insert semantics via dedupe keys
- historical backfill before the bootstrap anchor is still valid here because activities are a feed projection over append-only facts, not a current-state table

Sale payloads retain execution identity/total/NFT quantity, exact rational unit
price and price basis. Unpriceable executions retain the exclusion reason with
no fabricated monetary price. Bundle totals are allocated through the same
shared owner as the chart; token/collection scope never changes the denominator.
Sale dedupe keys include raw item index so repeated NFT identifiers in one
execution remain distinct. See [fill pricing](15-fill-decoding.md#execution-facts-and-prices).

## Offchain Projection

OpenSea stream intake queues a normalized `activities.upsert` through
`indexer/src/application/offchain/dispatch.ts`. It preserves short-lived
listings even during the initial read or a pause in price intake. Stream
time falls back to the original receipt time when the source supplies no
parseable time. Invalid times and times over five minutes ahead are rejected.

Each market's first successful snapshot establishes its baseline for Asks.
Subsequent reads can contribute a newly discovered listing through
[local settlement](21-market-order-ingestion-and-prices.md#snapshot-listing-history).
OpenSea supplies `order_created_at` and VVV supplies `listedAt`, both in Unix
seconds. Missing or invalid optional posting data contributes no history.
Neither poll time nor the start of Seaport validity substitutes for posting time.

## Permanent Daily Listings

- Chain, local collection, token, normalized seller and UTC day identify one
  permanent `listing_created` row. Another currency, venue or order ID can
  contribute evidence to that row. Cancellation, sale and expiry preserve it.
- The earliest occurrence determines position and provenance. For equal
  timestamps the lexicographically earlier venue name wins. Price changes
  and reconfirmations leave the position alone.
- Today's price is the lowest eligible buyer cost for that seller and NFT
  across venues, including a cheaper order posted earlier. The price winner
  supplies the order reference, quantity and currency. If none remains, keep
  the last price. The order reference can change independently of provenance.
  An applied price records the canonical `orders.id` of its route, including
  delayed snapshot projections. The native venue hash identifies the source
  event. A standalone stream event can supply only its native order reference
  when no applied price is used.
- Delayed historical listings carry their own price. The latest applicable
  price observation wins even when it repeats an earlier amount. Today's
  winner never supplies yesterday's price.
- Storage has no age or count cap. An idle day creates no row. There is no
  per-event archive, payload or relisting count.

## Source Attribution vs Idempotency

There are two separate concepts:

1. Activity row provenance
    - `sourceKind` / `sourceName`
    - answers "where did this feed row come from?"

2. Upstream event identity
    - `sourceKind` / `sourceName` / `sourceEventKey` in `activities.upsert`
    - identifies the incoming event; it is not a separate receipt ledger

Daily identity is independent of transport aliases. Exact duplicates do not
rewrite the row or advance AUTOINCREMENT. A newer observation advances
`listing_price_at` even at the same price: dropping that timestamp would let a
delayed older price overwrite it. A timestamp-only update leaves `updated_at`
unchanged. Price updates never move the row's pinned feed position.
Onchain/extension events retain their fact-derived dedupe keys.

The legacy `activity_sources` table was bookkeeping for the removed mutable
projector, not user-facing market information. No new receipts are written;
startup recovery removes the table after rebuilding retained activities.

## Read-Model Note

Collection, token and maker-filtered feeds read the same stored daily rows.
There is no request-time grouping of listing history. Cursor order and exact
totals count daily rows, not raw listing events.

Daily price updates and card-grid reads share the current-ask eligibility query:
active source, fillable token ask, supported native ETH/WETH currency, valid
start time and strictly future expiry. Decimal integer prices are compared
exactly, without floating point. Daily updates select within a seller; cards select
across sellers. Card reads check validity even before order maintenance runs.
Price-ordered token and seller indexes avoid sorting the full orderbook.
The feed API reads its stored historical prices without an orderbook join.

Migration 055 initializes startup recovery, which resets legacy listing history
once. Daily rows created under the new model survive later recovery.
The domain worker continuously retires obsolete orders, never daily rows.

Extension content-hash/event-group queries explicitly constrain `kind=custom`
to match the narrowed expression indexes. Three obsolete open-row/order/contract
activity indexes are removed; feed and unique deduplication indexes remain.

## Current Limits and Future Direction

- Holder totals are queried from current balances; there is no separately
  scheduled collection owner-count projection.
- Activity projection is intentionally facts-first. Search-specific external
  indexing or analytics fan-out is not part of the local public-alpha runtime.
- Daily history can grow with distinct active token/seller/days; current valid
  orders are not capped. Neither store has a fixed byte ceiling. See the
  [product contract](../development/03-sqlite-storage-and-recovery.md#2-listings-permanent-history-current-orderbook).
