# Queues and Jobs

This document covers the queue contract, job envelopes, and the NATS JetStream adapter used for durable job delivery.

## Queue Names

Queue names are defined in `indexer/src/domain/queues.ts`:

- `events-sync-realtime`
- `events-sync-backfill`
- `collection-bootstrap`
- `collection-bootstrap-image-cache`
- `opensea-bootstrap`
- `opensea-reconcile`
- `vvv-reconcile`
- `offchain-orders-raw`
- `orders-domain`
- `orders-upsert`
- `order-updates-by-maker`
- `order-updates-by-token`
- `order-updates-by-id`
- `order-lifecycle-updates`
- `activity-upsert`
- `collection-extension-artifacts`
- `token-image-cache`
- `metadata-domain`
- `metadata-refresh`
- `metadata-stats`
- `activity-domain`
- `dead-letter`

These are treated as contract-level identifiers and are used across all runtimes.

## Job Envelope

Every job uses a shared envelope in `indexer/src/domain/jobs.ts`:

```
type JobEnvelope<TPayload> = {
  jobId: string;
  kind: string;
  queue: QueueName;
  payload: TPayload;
  attempt: number;
  scheduledAt: number;
  traceId?: string;
  collectionId?: number;
  chainId: number;
  workClass?: "main" | "gap_repair";
  onchainBlock?: { chainId: number; blockNumber: number; blockHash: string };
}
```

Key details:

- `jobId` is required and used for dedupe.
- `attempt` is updated by the queue adapter from delivery count.
- `scheduledAt` allows scheduling in the future by re-nacking with a delay.
- `onchainBlock` identifies event-specific sync hints. Domain-worker checks the
  stored canonical hash before handler admission; a late orphan hint is ACKed
  without processing. Range projection jobs reread persisted facts instead.

Automatic gap history processing retains `gap_repair`. The orders domain checks
relevance and saved validation results before admitting unmet current-order
validation to `main`; maker/token continuations and both ordinary demand
executors use main capacity. Legacy envelopes default to `main`.
Main uses the existing exact queue subject; background appends
`.gap_repair` with a separate durable consumer named `<main-consumer>-gap_repair`.
Both execute the same handler with separate slots. Quota waits are local
deferrals, retained without terminal delivery-count exhaustion. Maker recovery
uses the persisted publication's class and checks both consumers' ACK floors.
The backlog inspector includes both exact subjects when selecting a logical
queue; an explicit `--subject` still selects only that subject.

## Queue Port (Interface)

All queue implementations must match `indexer/src/ports/queue.ts`:

- `publish(queue, message)`
- `subscribe(queue, handler, options)`
- `close()`

The handler receives `QueueMessage` with `ack`, `nack`, and `touch` functions.

## NATS JetStream Adapter

Implementation: `indexer/src/infra/queue/nats.ts`.

Behavior:

- Creates a single JetStream stream per `streamPrefix`.
    - Stream name: `${streamPrefix}-jobs`
    - Subjects: `${streamPrefix}.jobs.>`
- Retention policy: `Workqueue` (each message consumed once).
- Storage type: file-backed.
- No age expiry (`max_age: 0`). Valid pending work survives time offline.
- Installed workers and backend publishers check the shared stream policy.
  The supervised startup maintenance role provisions and updates streams.
  Development and public runtimes can still reconcile their own streams.

Startup maintenance runs on every desktop runtime start/restart, before normal
producers and consumers. It removes retained records only for an exact subject
owned by one durable, explicit-ACK, deliver-all consumer whose delivered prefix
is fully acknowledged. Retained records must be at or below that ACK floor;
pending records above it remain intact. In-flight, redelivering, ambiguous,
uncovered, or unsupported consumer state is never used to authorize cleanup.
The adapter rechecks stream/consumer identity and positions immediately before
a subject-and-sequence-bounded purge. Healthy queues require no cleanup.

Storage pressure or record age alone never permits deletion. If writes cannot
recover by removing acknowledged leftovers, startup fails and preserves queued
work. A generic `503`, unrelated API error, or probe-cleanup failure also fails
maintenance without deleting jobs. Failed connection initialization closes its
connection before returning the failure.

For existing installations, a native child disables the saved age limit before
NATS starts: NATS otherwise expires old records during restore, before the API
is available. This narrowly scoped metadata migration verifies NATS checksums
and journals the two-file update so an interrupted attempt can finish on retry.
It never changes message blocks or consumer state. See the
[desktop recovery lifecycle](../desktop/01-tauri-build-and-runtime.md#supervisor-runtime-composition).

This is startup recovery, not live repair or a durability guarantee for manual
backfills. No job is deleted merely because a manual backfill is older than a day.

Publishing:

- Each job is published to a subject derived from the queue name.
- `msgID` is set to the jobId for broker-level dedupe.
- Publication can return a stream-incarnation/sequence receipt. Durable maker
  continuations record it in the outbox so recovery can distinguish pending
  broker work from a publication whose delivery has already been acknowledged.

The domain worker publishes all rows from the indexer SQLite outbox.
`indexer/src/domain/queue-outbox.ts` defines both the allowed inserts and the
concrete publish grants generated for main and gap work. Stream activities, raw
events, retained inline orders and failure reports use main delivery only.
Sync, domain, bootstrap, collection-extension, OpenSea stream and offchain
ingest can send a transient `artgod.outbox-wake.${streamPrefix}` hint after a
write. Only domain listens for that hint. Its poll recovers missed wakes.
On shutdown the drainer settles the current publication and leaves the rest
of its page in SQLite.

Subscribing:

- Durable consumer with explicit ack.
- Supports `maxInFlight` (maxAckPending).
- Supports `ackWaitMs`.
- Reconciles durable `maxAckPending` and `ackWaitMs` at startup so changes take effect after relaunch.
- A simple limiter controls concurrency in-process.

JetStream stores a push delivery inbox alongside each durable cursor. In the
installed desktop, only startup maintenance can create or update consumers.
After stream recovery it provisions the [registered job consumers](../../indexer/src/domain/nats-consumers.ts)
and bidding signal listener. Each delivery subject is
`_INBOX.<epoch>.<role>.consumer.<durable>`. Maintenance moves legacy or
previous-generation inboxes in place and verifies the stored configuration.
It never deletes a consumer to repair it. Active or incompatible consumers
block startup. Acknowledged progress, unacknowledged deliveries and queued
work survive an address change.

Installed workers and the bidding signal listener check their durable's
filter, delivery policy, inbox and limits, then bind without management
rights. Reconnecting within an epoch uses the same address. Source and public
deployments still provision their own consumers and keep existing inboxes.
The trading wake consumer has one pending ACK slot. Its listener also awaits
each reconciliation before reading another hint. Trading still polls its
durable SQLite commands independently.

The reconciliation scheduler can publish `orderbook.fetch` to the OpenSea and
VVV queues. Collection activation also wakes VVV. The reconciliation worker
uses one in-flight job per venue, a 30-second ACK deadline and 10-second lease
renewals. Readers check SQLite for eligible work at startup, after reconnect
and when idle. See [passive market prices](21-market-order-ingestion-and-prices.md).

## Queue Backlog Inspection

Use the read-only inspector when a JetStream consumer is backed up and the goal is to understand stored message shape without advancing a durable cursor:

```sh
yarn workspace @artgod/indexer run inspect:queue -- --queue order-updates-by-maker --limit 10000
```

The inspector reads stored messages through JetStream direct lookup (`STREAM.MSG.GET` with `next_by_subj`). It does not create a consumer, ack, nack, or change any existing consumer state. The JSON output groups decoded job envelopes by kind, queue, scope, reason, collection, block number, maker, transaction hash, and includes first/last samples for payload layout review.

## Retry and Dead-Letter Handling

Worker retry and DLQ behavior are handled in `indexer/src/application/worker-runner.ts`:

- If a job's `scheduledAt` is in the future, the worker nacks with delay.
- If a handler throws, the message is nacked.
- A delivery with lease renewal has a one-hour ceiling per attempt. This is
  a last resort for stalled asynchronous handlers, well beyond the five-minute
  market fetch timeout and typical RPC or SQLite retries. On expiry the runtime
  stops the worker process without acknowledging the message. The old handler
  cannot keep a writer or an in-process gate alive after redelivery. The desktop
  supervisor restarts core services and a running trading bot needs a fresh
  manual unlock. A standalone worker needs a process restart. A legitimately
  slow backfill or RPC quota wait can also hit this limit. Use smaller ranges
  or review provider capacity if the same job repeatedly expires. This timer
  cannot interrupt synchronous code that blocks the Node event loop.
- The by-ID consumer retries application failures. For malformed envelopes and
  selected orderbook failures, the queue adapter can transfer the original
  into SQLite before acknowledging. Domain and offchain ingest have
  `STREAM.MSG.GET` on the jobs stream to verify original bytes. That permission
  covers any job sequence and excludes trading signals and stream mutation.
  See [broker custody limits](21-market-order-ingestion-and-prices.md#outstanding-broker-custody-check).
- The NATS adapter uses the SDK's one-based `deliveryCount` for `attempt` (the
  first delivery is attempt 1). Successful maker continuations are separate
  step messages; many successful steps do not exhaust a retry limit.
- A deferred maker lease wait nacks with delay without entering the DLQ path.
- Reorg checks keep their own durable recovery state in SQLite.
- Maker admission failures also retain the original delivery with a one-second
  delay, including unavailable replay metadata or SQLite persistence. Before
  admission commits there may be no run for durable recovery to find.
- On terminal failure, a worker acknowledges the original after broker acceptance
  of the dead-letter job or durable SQLite handoff to the domain drainer.

DLQ payload:

- Defined in `indexer/src/domain/dead-letter.ts`.

## Current Job Types

- Sync jobs (`indexer/src/domain/sync-jobs.ts`):
    - `sync.realtime.block`
    - `sync.backfill.range`

`sync.backfill.range` payloads carry explicit origin and order-maintenance
intent:

```ts
type BackfillRange = {
    fromBlock: number;
    toBlock: number;
    orderMaintenancePolicy: "current_state" | "skip_global_maker_revalidation";
};
type BackfillSyncPayload = BackfillRange &
    (
        | { source: "manual_historical" | "bootstrap_catchup" }
        | {
              source: "gap_repair";
              repairs: Array<{
                  collectionId: number;
                  repairId: string;
                  anchorBlock: number;
                  fromBlock: number;
                  toBlock: number;
              }>;
          }
        | {
              source: "reorg_recovery";
              recovery: { recoveryId: string; revision: number };
          }
    );
```

Manual historical backfills use `skip_global_maker_revalidation`, which
preserves raw facts and activity projection while suppressing WETH/counter
maker-wide order revalidation fanout. Reorg recovery, collection gap repair,
bootstrap catch-up, and realtime processing use `current_state`.

The sync worker decodes backfill source, range, policy and member/recovery shape
before choosing a lane or selecting collections. Explicit `repairs` belong only
to `gap_repair`; managed recovery identity belongs only to `reorg_recovery`.
Unknown sources and inconsistent combinations are rejected without acquisition
or fanout. Manual/bootstrap jobs keep global and collection-scoped routing.
Automatic `gap_repair` and `reorg_recovery` shapes remain decodable for upgrade
compatibility, but the handler ACKs them without acquisition or completion.
SQLite owns their unfinished intent; no new automatic range is published.

The sync runtime reads `collection_sync_gap_scans` and `chain_reorg_recoveries`
directly. Its one bounded serial executor shares a common pending gap suffix,
prioritizes ready canonical resync and revalidates the retained members/range.
The acquisition transaction writes data, required downstream outbox envelopes
and matching progress together. See [gap scheduling](03-scheduler-worker.md#perpetual-collection-gap-repair)
and [resync](06-reorg-handling.md#resync-after-rollback).

Required sync follow-ups use `retry_policy = required` and stable IDs qualified
by the chain revision. The outbox publisher retries transient failures with
capped backoff. An invalid envelope, oversized publication, bad subject or
explicit publish permission rejection is retained as `failed_terminal` with
the original bytes and error in `queue_outbox`. Affected follow-ups require
operator repair and replay. A lost broker reply retries the same identity without remote
acquisition. Accepted sync follow-ups are removed; ordinary workflows keep their
bounded retry policy and sent receipts. Event-specific rows retain originating
block identity and are removed by rollback; DB range projections remain pending
because they reread canonical facts, including unfinished pre-fork work.

Recent stored blocks retain hash checks in SQLite; the reorg worker reads them
directly. A failed header read or mismatch-retention transaction leaves the
check pending with durable backoff. Recovery handoff consumes it atomically,
without a check queue or DLQ. Manual/bootstrap backfills still renew long-running
broker leases through `touch`.

- Domain jobs (`indexer/src/domain/domain-jobs.ts`):
    - `domain.orders.sync`
    - `domain.metadata.sync`
    - `domain.metadata.refresh`
    - `domain.metadata.refresh-range`
    - `domain.metadata.stats-recompute`
    - `domain.activity.sync`

Domain sync payloads also carry an explicit projection contract:

- `projection = facts_only`
    - historical-safe projection only
    - used today for `domain.activity.sync`
- `projection = current_state`
    - may mutate current-state/materialized tables
    - used today for metadata and order-maintenance fanout

This split matters for historical backfill. Pre-anchor ranges are still imported as raw facts, but only anchor-eligible post-anchor windows are allowed to publish current-state work.

- Order update jobs (`indexer/src/domain/order-jobs.ts`):
    - `orders.upsert`
    - `orders.update-by-maker`
    - `orders.update-by-id`

Order update jobs are emitted by the sync worker whenever maker state changes (NFT transfers, NFT approvals, or WETH transfers/approvals when the bidder index is active) or when explicit fill/cancel/on-chain order events are detected. Offchain ingest also emits order update jobs for OpenSea fill/transfer side-effects and explicit order status changes.

`orders.update-by-maker` now uses a scoped payload contract:

- token-scoped updates include `scope = token`, `collectionId`, and `tokenId`
- collection-scoped updates include `scope = collection` and `collectionId`
- global updates include `scope = global` and omit collection/token attribution

Maker continuation envelopes retain that full payload and add a run/step
reference. Each delivery resolves a bounded step, commits its results, cursor
and next outbox wakeup atomically, then ACKs. A bounded recovery poll checks
unfinished runs and broker publication evidence. See
[durable maker progress](07-domain-orders.md#durable-maker-progress).

Ordinary by-ID validation hints admit one durable demand per current order before
ACK; they no longer hold the mixed consumer across RPC. Upserts persist that
demand in their own transaction without another queue envelope. A separate
bounded poller validates captured revisions/generations and resumes expired
leases after restart. Explicit fill/cancel/source updates retain their domain
handlers. See [coalesced validation](07-domain-orders.md#coalesced-ordinary-validation).

New token-scoped hints and their continuations use `order-updates-by-token`;
collection/global sweeps use `order-updates-by-maker`. New explicit fill/cancel
and OpenSea source observations use `order-lifecycle-updates`. Both legacy
consumers remain active and accept their original mixed payloads. No queue reset
or bulk republish is part of this upgrade.

Lifecycle handling applies existing domain transitions without RPC. Broad maker,
targeted token and ordinary-demand validation share FIFO admission with at most
two active contexts per chain worker, preserving the previous aggregate capacity.
Maker/token consumers are single-flight. Two bounded demand executors may use
idle validation capacity; each yields and rejoins FIFO admission after its batch.
Admission waits occur before claiming demand, and shutdown cancels queued waits.
SQLite transactions remain synchronous
and short; no transaction is held while waiting for RPC or an admission permit.
Unknown order job kinds/reasons fail visibly and retain their original envelope.
The new routes protect newly produced work; they do not let an old buried fill
jump ahead of its legacy consumer's durable cursor.

Legacy by-ID admission is paced at one envelope per five milliseconds (at most
200/second before processing cost). Durable demand is bounded by live identities,
not a fixed pending-row limit that would block later mixed-queue terminal facts.
See the [operator procedure](18-order-queue-recovery.md) for bounded inspection,
pause/resume, unknown input and useful-work measurements.

- OpenSea jobs (`indexer/src/domain/opensea-jobs.ts`):
    - `opensea.collection.bootstrap`
    - `opensea.collection.reconcile`

- Offchain ingestion jobs (`indexer/src/domain/offchain-jobs.ts`):
    - `offchain.order.raw`

- Activity projection jobs (`indexer/src/domain/activity-jobs.ts`):
    - `activities.upsert`

Offchain stream dispatch publishes `activities.upsert` to `activity-upsert`.
The domain worker consumes it separately from historical-safe
`domain.activity.sync` so source-event idempotency and open-row coalescing have a
dedicated boundary.

Collections that [maintain stored trait counts](08-domain-metadata.md#trait-stats-recompute)
use `domain.metadata.stats-recompute` on `metadata-stats`. Bootstrap and
metadata refresh runs release this job through the outbox when the relevant
checkpoint or last required artifact task settles. Standalone artifact changes
can also publish it directly. An enabled catalog mapper suppresses both paths.
A confirmed [111K hatch](../extensions/01-collection-extensions.md#egg-hatches)
retains only the local projection work and any required image job.

The OpenSea stream worker sends `offchain.order.raw` jobs to offchain ingest.
Until NATS attaches, the domain worker can publish them from the outbox.
Bootstrap and reconciliation now record placements directly in SQLite.
Offchain ingest still accepts older inline deliveries with these fields.

- `channel` (`stream`, `snapshot`, `reconcile`)
- `eventType`
- optional `orderId`
- optional `runId`
- `receivedAt` (local observation time)
- `sourceEventAt` (source-derived timestamp or `null`)
- raw source payload

For incomplete OpenSea sold events, validated seller/token identifiers can still
produce an `orders.update-by-maker` hint on `order-updates-by-token` without an
exact-order filled update. Hashless sales use distinct NFT/seller/transaction
identities for stream deduplication; see
[OpenSea Sale Hints](07-domain-orders.md#opensea-sale-hints).

- Bootstrap jobs (`indexer/src/domain/bootstrap-jobs.ts`):
    - `bootstrap.collection.start`
    - `bootstrap.collection.metadata-process`
    - `bootstrap.collection.ownership-process`
    - `bootstrap.collection.image-cache-process`
    - `bootstrap.collection.backfill-check`

- Collection extension jobs (`indexer/src/domain/collection-extension-jobs.ts`):
    - `collection-extension.refresh-artifacts`
- Token image cache jobs (`shared/media/token-image-cache-jobs.ts`):
    - `token-image-cache.refresh-token`
    - `token-image-cache.refresh-collection`

`bootstrap.collection.start` jobs are produced by the backend after it creates a
durable run and planned steps. Admin creates that run through the bootstrap API;
the bootstrap worker consumes the wakeup and claims persisted work.
`bootstrap.collection.metadata-process` jobs drain durable metadata snapshot tasks from `bootstrap_metadata_snapshot_tasks`.
`bootstrap.collection.ownership-process` jobs drain durable ownership snapshot tasks from `bootstrap_ownership_snapshot_tasks`; ownership terminal failures fail collection bootstrap because ownership is required for liveness.
`bootstrap.collection.image-cache-process` jobs drain durable image-cache tasks from `bootstrap_image_cache_tasks` on the separate `collection-bootstrap-image-cache` queue so slow remote media hosts do not block ownership/backfill/live progress.
`bootstrap.collection.backfill-check` jobs are produced by the bootstrap worker to verify short backfill completion before switching a collection to `live`.

`collection-extension.refresh-artifacts` jobs are produced in two flows:

- by `bootstrap-worker` from the dedicated collection-extension step after the
  metadata snapshot settles, for metadata-derived and extension-owned tasks
- by `domain-worker` after canonical metadata writes during
  `domain.metadata.sync` and token or range refresh handling

These jobs are consumed by `collection-extension-worker` and carry:

- `chainId`
- `collectionId`
- `contract`
- `tokenId`
- `reason`
- optional `source`

The dedicated queue keeps collection-specific artifact retries isolated from canonical metadata throughput.

`token-image-cache.refresh-token` jobs are produced by `domain-worker` after
metadata sync, token/range refresh and pending completion when the collection
image cache mode is `refresh_on_metadata`. Initial sync and pending completion
retain required image jobs with the canonical write through the SQLite outbox,
so first-fetch success and delayed metadata both populate the cache.
The collection-extension worker also retains an image job on a confirmed
hatch under the same cache policy. The domain worker publishes and consumes it.

`token-image-cache.refresh-collection` jobs are produced by the backend when a collection image cache policy switches to an active mode or changes max dimension. They are consumed by `domain-worker` in cursor pages and produce settled `token_image_cache` rows.

OpenSea job production/consumption:

- `opensea.collection.bootstrap`
    - produced by `bootstrap-worker`
    - consumed by `opensea-bootstrap-worker`
- `opensea.collection.reconcile`
    - produced by `opensea-reconcile-scheduler-worker`
    - consumed by `opensea-reconcile-worker`

Collection extension job production/consumption:

- `collection-extension.refresh-artifacts`
    - produced by `bootstrap-worker` and `domain-worker`
    - consumed by `collection-extension-worker`

These jobs are produced by backend use cases and the scheduler, bootstrap, sync,
domain, collection-extension, OpenSea, and offchain-ingest runtimes. They are
consumed by the sync, domain, bootstrap, collection-extension, offchain-ingest,
OpenSea and dead-letter runtimes.

## Current Limits and Future Direction

- Retry policy is bounded in the queue adapter and in several domain-owned task
  lifecycles, but it is not one universal policy. A future unification must keep
  domain terminality and operator recovery explicit rather than hiding them
  behind broker redelivery.
- Most consumers handle one envelope at a time. Queue-specific batch pulls are a
  future throughput tool only where handler idempotency, ordering, and ack
  semantics remain clear.
- The OpenSea stream worker refreshes per-slug subscriptions on a timer, but its
  event callback starts asynchronous queue publication without a project-owned
  bounded ingress buffer or explicit SDK connection-heartbeat supervisor.
- The read-only queue inspector reports stored-message counts and first/last
  message timestamps; there is no automatic queue-depth admission policy yet.
