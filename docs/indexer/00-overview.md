# ArtGod Indexer Overview

This document describes the current indexer architecture and the main invariants the system relies on. It is meant to give a new contributor a complete mental model before diving into individual components.

## Purpose and Scope

The indexer is a local-first pipeline that reads blockchain data and marketplace data and builds a local queryable state for the ArtGod app.

Current scope:

- All processing runs locally on the user's machine.
- Cross-process jobs use NATS JetStream; SQLite owns automatic repair and pending hash checks.
- All persisted state lives in SQLite (`better-sqlite3`).
- Onchain ownership, metadata, and activities are maintained from RPC data.
- OpenSea orders are ingested from stream, bootstrap and reconciliation paths.
  VVV's current 111K ETH listings come from its HTTP listings endpoint.
- Collection-specific extensions can enrich indexing and presentation without changing canonical metadata or order storage.
- Every job is idempotent; at-least-once delivery is assumed.

## Runtime Topology

Each runtime is an independent Node.js process. There is no shared memory across runtimes.

OpenSea runtimes are optional in desktop composition. `OPENSEA_INTEGRATION_MODE=auto` starts them only when `OPENSEA_API_KEY` is configured; `enabled` makes the key mandatory; `disabled` always skips them.

- Scheduler-worker runtime (`indexer/src/runtime/scheduler-worker.ts`)
    - Tracks chain head via WebSocket (optional) and HTTP polling.
    - Schedules realtime block sync within the latest `REORG_DEPTH` blocks.

- Collection bootstrap runtime (`indexer/src/runtime/bootstrap-worker.ts`)
    - Consumes collection bootstrap jobs.
    - Auto-installs embedded collection extensions during bootstrap start when the bootstrap request matches a known embedded extension by contract plus token scope.
    - Orchestrates per-collection metadata snapshot, taskized ownership snapshot, short backfill, non-blocking image-cache side-lane work, and conditional OpenSea bootstrap job emission.

- Collection extension runtime (`indexer/src/runtime/collection-extension-worker.ts`)
    - Consumes collection-extension artifact refresh jobs.
    - Loads enabled collection-extension installs and executes extension-specific artifact refresh logic.
    - Persists extension-owned token artifacts without blocking canonical metadata progress.
    - Projects local trait catalogs and checks [111K eggs](../extensions/01-collection-extensions.md#egg-hatches) for offchain artwork changes.

- Sync worker runtime (`indexer/src/runtime/sync-worker.ts`)
    - Consumes realtime/backfill sync jobs.
    - Fetches logs, decodes transfers/fills/cancels/counters, persists blocks/transfers/balances.
    - Executes retained automatic gap/reorg ranges in one bounded serial loop.
    - Discovers missing live-collection coverage from `HEAD - REORG_DEPTH` through each anchor.
    - Retains delayed hash checks atomically when saving recent blocks.
    - Atomically retains domain and order follow-ups with data and acquisition progress.

- Reorg worker runtime (`indexer/src/runtime/reorg-worker.ts`)
    - Drains eligible pending hash checks from SQLite, including after downtime.
    - Retains known mismatches and retries ancestor proof at startup and periodically.
    - Atomically rolls back orphaned blocks and retains bounded canonical resync.
    - The sync runtime executes those ranges directly; the domain runtime publishes required follow-ups.

- Domain worker runtime (`indexer/src/runtime/domain-worker.ts`)
    - Consumes domain jobs plus order upsert/update jobs.
    - Persists canonical orders, metadata, and activities. Settles local market
      changes and eligible snapshot listings together, even while waiting for
      JetStream. Consumes stream listing activity separately.
    - Polls the [permanent pending metadata backlog](20-metadata-pending-backlog.md)
      directly from SQLite, with extension-defined readiness and bounded background pace.
    - Publishes retained sync follow-ups without reacquiring RPC data.
    - Commits per-order validation demand with canonical changes, then drains it
      through bounded validation batches.
    - Services broad-maker and token scans through saved cursors and durable
      continuations; lifecycle updates apply without waiting for RPC validation.
    - Runs order-demand polling, maker recovery, outbox publication and
      market-data maintenance inside the same process. See
      [order processing ownership](07-domain-orders.md#processing-ownership-and-retained-state).

- Offchain ingest runtime (`indexer/src/runtime/offchain-ingest-worker.ts`)
    - Consumes raw offchain order payloads.
    - Skips queued OpenSea stream payloads when the collection stream ingestion
      gate is paused.
    - Optionally stores raw observations for accepted payloads.
    - Prepares accepted OpenSea and VVV price observations in SQLite for Orders.
      Older inline orders still use the queue path.

- OpenSea stream runtime (`indexer/src/runtime/opensea-stream-worker.ts`)
    - Maintains per-collection stream subscriptions using persisted OpenSea slug
      and the operator-controlled stream ingestion gate.
    - Commits price observations and applicable listing or seller jobs together.
      Other raw events still use the offchain queue.
    - Tracks collection-level stream health timestamps.

- OpenSea bootstrap runtime (`indexer/src/runtime/opensea-bootstrap-worker.ts`)
    - Uses the persisted OpenSea slug from the collection row.
    - Starts initial full orderbook snapshot for a collection.
    - Marks OpenSea offchain readiness when the first snapshot run succeeds.

- Marketplace reconcile runtime (`indexer/src/runtime/opensea-reconcile-worker.ts`)
    - Runs one durable reader per eligible venue. OpenSea uses listings and offers
      pages; VVV uses its single 111K listings response.
    - Settles the returned venue sightings and absence updates through the shared
      orderbook, ingest and Orders workers.

- Marketplace reconcile scheduler runtime (`indexer/src/runtime/opensea-reconcile-scheduler-worker.ts`)
    - Schedules periodic venue fetches.
    - Schedules immediate reconcile on startup for stale markets.

- Dead-letter runtime (`indexer/src/runtime/dead-letter-worker.ts`)
    - Consumes dead-letter jobs and logs terminal failures.

Queue broker:

- NATS + JetStream (external to the Node runtimes).

Database:

- SQLite, accessed through `@artgod/shared/database`.

## Core Invariants

These assumptions are relied on by the implementation and should be preserved in future work:

1. Only the scheduler-worker publishes realtime sync jobs.
2. Job handling is idempotent everywhere; at-least-once delivery is assumed.
3. Live collections receive perpetual, bounded gap repair from `HEAD - REORG_DEPTH` through their own bootstrap anchor, inclusive. Coverage comes from `collection_sync_blocks`, independent of global blocks and bootstrap progress. History before that anchor remains user-triggered.
4. Runtime logic depends on ports (`indexer/src/ports/`); infra adapters implemented in `indexer/src/infra/`.
5. Configuration is explicit and loaded through typed env/config modules.
6. Raw OpenSea payloads persisted into SQLite are audit/debug-only for indexer/order validation and passive troubleshooting. Runtime read paths consume normalized order fields and canonical Seaport data instead of reparsing `raw_rest_data` or `raw_stream_data`.
7. `fillability_status` and `source_status` are separate concerns.
    - `fillability_status` is protocol/onchain executability.
    - `source_status` is source-visible activity from OpenSea snapshot/stream/reconcile.
8. OpenSea readiness is separate from collection `status = live`.
    - onchain `live` means bootstrap ownership/backfill is done.
    - OpenSea `ready` means the initial offchain snapshot has succeeded.
    - a live collection with a persisted OpenSea slug can start the OpenSea
      bootstrap snapshot later through the collection-table action after
      OpenSea credentials are configured.
9. Collection extensions are build-bundled and DB-activated.
    - v1 supports at most one enabled extension install per collection.
    - bootstrap auto-installs known embedded extensions by `chain_id + contract + token_scope`.
10. Canonical metadata remains authoritative.
    - `token_metadata` and normalized attributes are the source of truth for token identity and traits.
    - extension artifact rows are secondary caches used for collection-specific behavior such as media overrides.
11. Collection-extension jobs are non-blocking side-effects.
    - extension failures must never fail canonical metadata writes, ownership bootstrap, or collection liveness.
12. Collection-extension sync hooks are intentionally narrow in v1.
    - extension watch specs may currently normalize only into metadata refresh events/ranges.

## High-Level Data Flow

### Onchain flow

1. Scheduler-worker observes head updates.
2. Scheduler-worker publishes `events-sync-realtime` jobs for each new block.
3. Sync worker consumes sync jobs:
    - fetches blocks/logs/transactions/receipts
    - decodes transfers, fills, cancels, and maker triggers
    - atomically writes blocks/transfers/fills/balances and required follow-up intent
    - executes retained gap and reorg ranges in the same acquisition pipeline
4. Domain worker publishes retained sync follow-ups and consumes domain/order jobs:
    - orders domain persists canonical orders and updates `fillability_status`
    - metadata domain fetches and stores token metadata
    - activity domain writes activity rows
    - successful metadata writes fan out collection-extension artifact refresh jobs when an enabled install exists
5. Saving recent blocks atomically retains pending hash checks. The reorg worker verifies them at the configured depth, even after downtime moves them outside the realtime tail.
6. A mismatch atomically hands off to retained rollback and canonical resync.
7. The sync worker continuously revisits live collection coverage in bounded descending windows. Durable scan cursors and one pending repair per collection survive restart; 30-minute checks give newer holes priority, and completed cycles wait until their next check.

### OpenSea offchain flow

1. Bootstrap completes local metadata + ownership capture for a collection.
2. Bootstrap schedules short onchain backfill and, when OpenSea is enabled, an OpenSea bootstrap job in parallel.
3. The OpenSea bootstrap worker reads the initial book. The reconciler handles
   subsequent OpenSea reads and the independent VVV market, including its first read.
   Each first complete book establishes a baseline for [snapshot listing history](21-market-order-ingestion-and-prices.md#snapshot-listing-history).
4. If OpenSea was skipped during bootstrap, the backend can enqueue the same OpenSea bootstrap job later for a live collection with a persisted slug.
5. The stream worker subscribes while the collection gate is enabled.
   A captured listing has its own durable activity job even if price intake pauses.
6. The ingest worker prepares positive market changes. The domain worker settles
   them and confirmed withdrawals locally, including the daily Listings merge.
   Validation proceeds asynchronously from canonical Seaport data.

### Collection extension flow

1. Bootstrap request resolution checks whether the collection contract plus token scope matches an embedded extension definition, persists the requested extension key on the run, and bootstrap start upserts a `collection_extension_installs` row before metadata snapshot work begins.
2. Any successful canonical metadata write persists a metadata-refresh follow-up run. If an enabled extension exists, that run owns extension artifact jobs; otherwise it enqueues final stats recompute immediately.
3. Collection extension worker resolves the enabled install and executes extension-specific artifact refresh logic against normalized token state and onchain/metadata ports.
4. Extension artifact results are upserted into `token_extension_artifacts`, extension-owned normalized rows are written into `token_attributes`, and the follow-up run enqueues final stats recompute once every required extension artifact job is terminal.
5. Token image cache jobs remain independent side effects and upsert settled `token_image_cache` rows when collection policy asks for it.
6. Backend read paths can resolve effective collection-specific presentation from extension artifacts while frontend components remain generic.

Bootstrap adds one exception for user-facing availability: metadata snapshot completion enqueues a canonical metadata stats checkpoint before extension artifacts finish. The extension-artifact side lane still enqueues the final stats recompute after extension-owned normalized rows are terminal.

Current embedded extensions:

- `111k`
    - enumerates the mainnet inventory, classifies accepted metadata and checks live eggs for hatches

- `terraforms`
    - watches collection-specific onchain events and normalizes them into metadata refresh triggers
    - caches Terraforms version-2 renderer artifacts in `token_extension_artifacts`
    - drives backend media overrides for token cards and token detail pages

## Eventual Consistency Notes

OpenSea snapshot completion means that both REST cursors finished and the
market cutoff committed. Positive changes can settle earlier, including
before an offers-page failure. Outstanding prices, daily listing projections
and validation demand can still be waiting in SQLite after a successful
fetch. Convergence also depends on stream deliveries and
unfinished maker scans after queue admission. A maker scan may finish after
durably handing a failed order to demand. Neither an empty broker queue nor a
completed source run proves that validation is caught up; use the
[order progress measurements](18-order-queue-recovery.md#failure-and-progress-interpretation).

Collection-extension artifact completion is similarly eventual:

- canonical metadata is committed first
- extension jobs run afterward on their own queue when an enabled install exists
- bootstrap collection stats recompute once for canonical metadata snapshot readiness, then again after extension-owned rows are covered
- non-bootstrap collection stats recompute is guarded by the metadata-refresh follow-up run so normalized canonical and extension-owned rows are covered together
- backend overrides converge once the artifact refresh worker completes

## Current Limits and Future Direction

Collection extensions intentionally ship as a narrow first pass:

- one enabled extension install per collection
- build-bundled code only; no remote or onchain-loaded extension source yet
- bootstrap auto-install exists, but operator-driven install/uninstall flows are not implemented yet
- sync hooks currently emit only metadata refresh triggers
- metadata-refresh follow-up runs track extension job terminality only to guard stats recompute; they are not a general operator-facing artifact readiness model yet

## Code Map

The most important directories:

- `indexer/src/runtime/`: process entrypoints and orchestration
- `indexer/src/application/`: worker logic, normalization, validation, scheduling helpers
- `indexer/src/domain/`: job and data model definitions
- `indexer/src/ports/`: contracts used across runtimes
- `indexer/src/infra/`: queue, RPC, storage, cache, OpenSea, and domain adapters
- `database/migrations/`: SQLite schema
- `indexer/tests/`: unit, DB-backed, and smoke tests

See [collection bootstrap](14-collection-bootstrap.md) for the per-collection
pipeline, [fill decoding](15-fill-decoding.md) for sale semantics,
[blockspace exploration](16-blockspace-exploration.md) for coverage views and
the public cache, [bootstrap execution](17-bootstrap-execution-and-concurrency.md)
for concurrency boundaries, and [sequence diagrams](13-sequence-diagrams.md)
for the key end-to-end flows.
