# Bootstrap Execution and Concurrency

This document explains how durable collection-bootstrap steps execute, where
concurrency exists, and which ownership and ordering guarantees a change must
preserve. Bounded concurrency within one step is distinct from distributing
that step's tasks across independently claiming workers.

Values below are the manifest/generated defaults used by typed config loaders when no runtime override is present. Local desktop settings can render different env overrides at launch time.
Pool widths apply to one claimed step's batch, not to aggregate work across
runs, scheduler entry points, or processes.

## Owning Source

- Config manifest: `config/settings.manifest.toml`
- Generated defaults: `shared/config/generated-settings-defaults.ts`
- Indexer config loader: `indexer/src/config/index.ts`
- OpenSea config loader: `indexer/src/config/opensea.ts`
- Bootstrap worker: `indexer/src/runtime/bootstrap-worker.ts`
- Collection-extension worker: `indexer/src/runtime/collection-extension-worker.ts`
- Sync worker: `indexer/src/runtime/sync-worker.ts`
- OpenSea bootstrap worker: `indexer/src/runtime/opensea-bootstrap-worker.ts`
- Queue runtime: `indexer/src/application/worker-runner.ts`, `indexer/src/infra/queue/nats.ts`
- Bootstrap step scheduler: `indexer/src/application/bootstrap-step-scheduler.ts`, `indexer/src/application/bootstrap-step-orchestrator.ts`
- Bootstrap step planner: `backend/src/application/use-cases/bootstrap/bootstrap-pipeline-planner.ts`
- Deployment search: `shared/evm/contract-deployment.ts`
- Deployment enrichment: `indexer/src/application/bootstrap-deployment-executor.ts`, `indexer/src/infra/bootstrap/sqlite-deployment.ts`
- Anchored inventory: `indexer/src/application/bootstrap-token-enumeration.ts`, `indexer/src/infra/bootstrap/sqlite-inventory.ts`
- Ownership settlement: `indexer/src/application/bootstrap-ownership-executor.ts`
- Bootstrap storage adapter: `indexer/src/infra/bootstrap/sqlite.ts`

## Current Configured Values

| Setting                                                 | Current default | Main config surface                                              | Notes                                                                     |
| ------------------------------------------------------- | --------------: | ---------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `BOOTSTRAP_OWNERSHIP_CONCURRENCY`                       |               5 | `IndexerConfig.bootstrap.ownershipConcurrency`                   | Parallel individual token reads within one enumeration or ownership step. |
| `BOOTSTRAP_METADATA_CONCURRENCY`                        |               8 | `IndexerConfig.bootstrap.metadataConcurrency`                    | Local worker-pool width inside the metadata step.                         |
| `BOOTSTRAP_METADATA_BATCH_SIZE`                         |             200 | `IndexerConfig.bootstrap.metadataBatchSize`                      | Maximum enumeration page or metadata work batch.                          |
| `BOOTSTRAP_SNAPSHOT_BATCH_SIZE`                         |             200 | `IndexerConfig.bootstrap.snapshotBatchSize`                      | Maximum ownership work batch.                                             |
| `BOOTSTRAP_IMAGE_CACHE_BATCH_SIZE`                      |              50 | `IndexerConfig.bootstrap.imageCacheBatchSize`                    | Due image-cache task read batch size.                                     |
| `BOOTSTRAP_IMAGE_CACHE_CONCURRENCY`                     |               4 | `IndexerConfig.bootstrap.imageCacheConcurrency`                  | Local worker-pool width inside the image-cache step.                      |
| `BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY`   |               2 | `IndexerConfig.bootstrap.collectionExtensionArtifactConcurrency` | Queue max-in-flight for collection-extension artifact jobs.               |
| `BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_TASK_LEASE_MS` |           60000 | `IndexerConfig.bootstrap.collectionExtensionArtifactTaskLeaseMs` | Per artifact task lease duration.                                         |
| `BACKFILL_BATCH_SIZE`                                   |              10 | `IndexerConfig.sync.backfillBatchSize`                           | Bootstrap catchup range chunk size.                                       |
| `BACKFILL_WORKER_COUNT`                                 |               1 | `IndexerConfig.sync.backfillWorkerCount`                         | Backfill sync queue max-in-flight.                                        |

There is no dedicated OpenSea bootstrap concurrency setting. The OpenSea bootstrap worker currently subscribes with `maxInFlight: 1`.

## Shared Concurrency Primitives

Queue workers use NATS JetStream durable consumers. `runWorker` forwards each worker's `maxInFlight` into the queue adapter, and the NATS adapter enforces it both as `maxAckPending` on the durable consumer and as an in-process limiter.

The bootstrap worker also runs three durable step scheduler lanes:

- main lane: anchor, enumeration, metadata, ownership, backfill, collection live, collection-extension artifact step coordination, and OpenSea step coordination
- image-cache lane: image-cache step only
- deployment lane: deployment-block enrichment only, starting when the necessary lookup input is available

Each lane's poller prevents overlap between its own timer callbacks. Queue
handlers can enter the same lane independently, so there is no process-wide
one-call-at-a-time lane lock. Each scheduler invocation visits due run ids
serially in oldest-due order, with run ID breaking ties. A run occupies one slot
using its earliest due step; an abandoned running step becomes due at lease
expiry. Waiting or page-yielding work moves behind older due work when it is
rescheduled, so the oldest run IDs cannot monopolize the bounded selection.
Startup-sweep candidates fill only slots left after due work. The orchestrator
claims ready steps using persisted step leases. `BOOTSTRAP_STEP_CLAIM_LIMIT` is currently `1`, so
a lane claims at most one step per run iteration. Step leases are renewed while
the processor runs only for the unexpired owner, and lease release is fenced by owner. Generic progress and
terminal-settlement writes do not carry that owner predicate.
Temporary shared-RPC allocation deferrals release the step back to ready at the
allocator's retry time, preserving its failure allowance and saved progress.

This coordinates the normal duplicate-delivery and repeated-poll path through
the durable step row, but it is not a complete stale-owner settlement fence.

Deployment enrichment separately fences result settlement by unexpired owner
lease and collection contract identity, saving the marker and terminal step in
one write transaction. Mint requests and writes also recheck enumeration's exact
token and anchor confirmation; replacing or removing it invalidates the attempt.
Its poller runs independently with one search at a time
and one outstanding RPC query. Mint searches perform one bounded successful
page per pass, starting at the contract deployment block found by the shared
historical code search. That bound and the verified empty prefix are persisted
before releasing the lease; each page does not repeat the code search.
The code search checkpoints every successful binary-search probe too. Shared
quota deferral or restart resumes its remaining probes for both code markers and
mint lower bounds, without spending the same successful requests again.
Retries and restart resume that cursor; rejected or timed-out pages do not
advance it. A changed pinned hash invalidates the code-search position, bound,
and mint cursor together. A mint retry must still match enumeration's confirmed
history; it cannot replace that hash with the new canonical hash. A confirmation
for the same token at another anchor starts a fresh search.
Unavailable code history remains an error rather than falling back to genesis
event queries. The configured log cap and learned reductions are shared with
ordinary log acquisition. It shares the bootstrap RPC provider's endpoint
budget and resilience policy. Neither collection liveness
nor run completion depends on its result; pause/retry and restart recovery use
the existing durable-step controls.

## Pipeline Steps

### 1. Register Collection / Create Run

Current concurrency setting: no dedicated knob.

Typed runtime config: no.

Current model:

- Backend use case validates the request, resolves embedded extension eligibility,
  checks for any non-failed prior run before changing the collection definition,
  upserts the collection, creates a bootstrap run plus planned steps, then
  publishes one `bootstrap.collection.start` job.
- Any non-failed run, including `completed`, prevents creating another run for
  that collection. The SQLite adapter repeats the check inside the definition
  and run-creation write transactions; prepared startup uses the same rule.
  The existing partial unique index covers only legacy active statuses, so the
  transaction check enforces the broader admission rule.
- The queue publish uses a start scope plus timestamp. JetStream deduplicates
  only an exactly reused generated job id; a fresh publication gets a fresh id.
  Run creation and queue publication are not one transactional boundary.
- Startup acknowledgement changes a run from `requested` to `queued` and records
  its queued event in one conditional transaction. If the indexer has already
  progressed, failed or completed the run, the acknowledgement preserves that
  state and records no queued event. The response reads the requested run's
  status, even if a newer attempt exists. Prepared startup uses the same
  conditional transition before publishing.

Scaling boundary:

- No throughput setting is needed for normal registration. User-triggered run creation is not a heavy pipeline stage.
- If this path needs stronger crash recovery, the clean improvement is a transactional queue outbox for bootstrap start publication, not higher concurrency. The backend would commit run creation and outbox intent together, and a publisher would drain the outbox idempotently.
- If many collections are registered at once, concurrency should be governed by durable run and step leases downstream, not by allowing multiple active runs for one collection.

### 2. Pick Anchor Block

Current concurrency setting: serial per scheduler invocation, not a global lane cap.

Typed runtime config: no.

Current model:

- The bootstrap worker consumes the `collection-bootstrap` queue with `maxInFlight: 1`.
- Each main-scheduler invocation claims at most one ready step per run
  iteration; timer and queue-triggered invocations can overlap.
- Anchor work reads current head, subtracts reorg depth, persists the anchor block/hash/timestamp, and marks the step terminal.
- Embedded extension installation runs immediately after successful anchoring when the run requested an embedded extension.

Scaling boundary:

- Deliberate multi-run scaling needs a bounded lane-concurrency policy covering
  both timer and queue entry points. Keep run state isolated and preserve
  per-step ownership, including stale-owner fencing, rather than assuming
  `maxInFlight: 1` also serializes the poller.
- No per-token or batch taskization is useful for anchoring itself.

### 3. Auto-Install Embedded Collection Extension

Current concurrency setting: coupled to each claimed anchor step.

Typed runtime config: no.

Current model:

- Request-time planning stores the requested extension key when collection contract plus token scope matches an embedded extension.
- Anchor success calls the extension install upsert for that collection.
- The install must exist before the later collection-extension step seeds and
  publishes artifact refresh work from the settled metadata snapshot.

Scaling boundary:

- Keep this coupled to the anchored step. It is a small idempotent DB action and is semantically part of starting the run against a concrete collection id.
- Repeating the same install is an idempotent upsert. Multi-run execution must
  also prevent a stale processor from replacing a newer collection install;
  the presence of a step lease alone does not prove that fence.

### 4. Token Enumeration

One lease holder advances the configured scope in pages of up to
`BOOTSTRAP_METADATA_BATCH_SIZE` tokens. `BOOTSTRAP_OWNERSHIP_CONCURRENCY`
bounds simultaneous individual token reads. The default is 5 per bootstrap.
In Admin Config, open Advanced and set **parallel token reads per bootstrap**
under **Indexer**. The worker applies the saved value on restart. All reads
share the configured RPC endpoint budget.

- **Enumerable.** Read `totalSupply` and `tokenByIndex` at the exact canonical
  anchor hash. Results may arrive out of order. Only a contiguous prefix in
  enumeration order advances the saved index.
- **Manual range or list.** Generate range candidates lazily or walk the
  configured list in its declared order. The anchored ERC721 reader identifies
  a present holder or a recognized absence. Uncertain errors interrupt the step.
  The configured tracking scope still admits later mints.
- **Extension.** The run's requested, enabled install can supply an inventory
  hook. The [111K extension](../extensions/03-111k-bootstrap.md#111k-inventory-algorithm)
  saves distinct issued IDs and the next log block after each successful range,
  including empty ranges. It reads candidates in numeric order and checkpoints
  positional owner batches of at most 150. A fresh anchor header and a repeated
  exact-hash supply checksum gate completion.

#### Anchored ownership reuse

The checkpoint identifies the run, chain, collection, contract, height, hash
and timestamp. A confirmed page saves its cursor, metadata tasks and ownership
tasks together. A verified manual or extension holder travels with its
ownership task. Generic Enumerable tasks leave the owner empty for the later
exact-hash lookup. A confirmed absent candidate advances the cursor without
creating either task.

After a restart, a new lease holder resumes the last committed prefix. Local
RPC-budget deferral preserves confirmed work and retry allowances. A replaced
anchor starts a fresh inventory. Contradictory inventory, such as a supply
mismatch, discards the staged set before an explicit retry. All admissions
and page writes check the active claim. Enumeration retains the first present
token in source order for optional deployment lookup.

Generic and manual paths update progress at page boundaries and at whole 1%
increments rounded down, capped at 1,000 tokens. Run events retain intermediate
1,000-token checkpoints. During 111K discovery the block cursor keeps the lease
watchdog informed. Its token progress uses checked candidates as the denominator.

### 5. Metadata Task Seeding

SQLite enforces uniqueness per run and token. Before releasing metadata, one
writer checks that the source reached its total and both task sets contain
exactly the same present IDs at the run's anchor. It records enumeration
completion and the first confirmed token, updates metadata progress, emits the
handoff events and removes temporary discovery rows. A worker exit leaves
either a resumable cursor or a complete handoff.

Migration 079 reopens an identifiable partial handoff from an older worker
when dependent work is still pending. If an older run already advanced with
incomplete coverage, finalization fails with a request to start a new bootstrap.
Completed runs can have cleaned their task rows.

### 6. Metadata Fetch / Store

Current concurrency setting: `BOOTSTRAP_METADATA_CONCURRENCY=8`.

Typed runtime config: yes.

Current model:

- The metadata step is one leased bootstrap step.
- Each pass reads up to `BOOTSTRAP_METADATA_BATCH_SIZE` due metadata tasks.
- The step processes the due tasks through an in-process bounded worker pool with width `BOOTSTRAP_METADATA_CONCURRENCY`.
- Each token calls the metadata domain refresh path, which transactionally
  stores canonical `tokens`, `token_metadata`, and normalized attributes.
- Once task counts satisfy the metadata snapshot mode, bootstrap records the
  early canonical stats follow-up and queue-outbox intent before marking the
  metadata step succeeded. The later collection-extension step owns artifact
  task seeding.
- Failed tasks are moved to retry or terminal failure according to the bootstrap metadata retry policy and snapshot mode.
- Completion is derived from persisted metadata task counts.

Scaling boundary:

- The local pool selects one due batch inside the owning metadata step. The
  step lease is intended to exclude another processor for that run; it does not
  fence every write after lease expiry (see `BKL-063`).
- Processing different runs concurrently can retain step-level ownership.
  Splitting one run's due tasks across independent workers needs exclusive
  task claims and fenced writes/settlement, or an equivalent ownership design.
- More queue consumers are not a substitute for that design: local
  `mapWithConcurrency` bounds one processor's batch, not overlapping processors
  after a lost lease.

### 7. Token Image Cache Side Lane

Current concurrency setting: `BOOTSTRAP_IMAGE_CACHE_CONCURRENCY=4`.

Typed runtime config: yes.

Current model:

- The image-cache step is a non-blocking side lane that depends on metadata.
- The bootstrap worker has a separate `collection-bootstrap-image-cache` queue consumer, but it is subscribed with `maxInFlight: 1`.
- The image-cache lane claims one image-cache step with a persisted step lease.
- Each pass reads up to `BOOTSTRAP_IMAGE_CACHE_BATCH_SIZE=50` due image-cache tasks.
- The due batch is processed through an in-process bounded worker pool with width `BOOTSTRAP_IMAGE_CACHE_CONCURRENCY`.
- Success writes the settled `token_image_cache` row transactionally with task success. If the task settlement loses the race, the newly written file is deleted.
- Image cache failures can become terminal without failing collection liveness.

Scaling boundary:

- The local pool is coordinated by the image-cache step lease, with the same
  stale-step-owner limitation as metadata.
- Tasks are not individually claimed before external fetch/resize work. To
  distribute one run's tasks, introduce exclusive task ownership and fenced
  success/retry writes; collection-extension task lifecycle is one existing
  model to evaluate. Different runs need not share a task pool.

### 8. Collection-Extension Artifacts

Current concurrency setting: `BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY=2`.

Typed runtime config: yes.

Current model:

- Metadata completion makes the collection-extension artifact step ready when the run has an embedded extension.
- The main bootstrap lane seeds metadata-derived artifact tasks and extension-owned artifact tasks in one SQLite transaction.
- For Terraforms, extension-owned tasks include synthetic unminted-placement artifact tasks.
- The main lane publishes due artifact tasks to the dedicated `collection-extension-artifacts` queue.
- The collection-extension worker subscribes with `maxInFlight` equal to `BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY`.
- Each bootstrap artifact task has `lease_owner` and `lease_until`.
- Workers claim pending/retry tasks with a persisted lease, renew that lease
  while rendering/fetching, and only the current lease owner can settle success,
  retry, or terminal failure.
- Extension artifact and trait writes happen before that fenced task settlement;
  the writes are not themselves conditioned on the lease owner.
- Completion and final stats release are derived from persisted artifact task counts.
- Synthetic Terraforms rows are published atomically with their extension artifact and trait writes, and synthetic identities are tombstoned when retired so delayed bootstrap tasks cannot recreate them after a real mint refresh.

Scaling boundary:

- This is the strongest concurrency model in the bootstrap pipeline today.
- Increasing `BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY` remains
  bounded by RPC capacity, renderer cost, HTTP fetch rate, and SQLite write
  pressure.
- Before increasing worker count across processes, prove extension writes are
  idempotent and current, or bring those writes under the same lease fence as
  task settlement.

### 9. Ownership Snapshot

After metadata settles, the lease holder processes up to
`BOOTSTRAP_SNAPSHOT_BATCH_SIZE` due tokens per pass. It reuses an owner
verified for this exact run and anchor. Remaining tokens use exact-hash
`ownerOf` with up to `BOOTSTRAP_OWNERSHIP_CONCURRENCY` in flight. Older runs
recover missing tasks from metadata in bounded batches and retain prior
successful ownership reads.

A successful task and its temporary balance commit together. A late result or
error after pause, expiry or claim replacement cannot change tasks or balances.
Terminal failures block backfill and liveness. Once every token succeeds, the
worker rechecks the canonical header outside the writer. A final lease-fenced
transaction verifies one matching balance per expected token, replaces current
balances, advances the collection checkpoint and completes the ownership step.
A collection already beyond the anchor retains its newer balances.

### 10. Short Backfill

Current concurrency setting: `BACKFILL_WORKER_COUNT=1`.

Typed runtime config: yes, under sync config rather than bootstrap config.

Current model:

- The bootstrap backfill step schedules collection-scoped current-state catchup ranges from `anchor + 1` to current head.
- Range size is `BACKFILL_BATCH_SIZE=10`.
- Jobs go to the shared `events-sync-backfill` queue.
- The sync worker subscribes with `maxInFlight` equal to `BACKFILL_WORKER_COUNT`.
- `BackfillExecutionGate` allows fully pre-anchor facts-only ranges to run in
  parallel and serializes current-state-capable ranges within one sync-worker
  process, in the order they enter that gate.
- Bootstrap catchup is post-anchor and uses current-state order maintenance.
  The gate does not sort by block number, coordinate other worker processes,
  or prevent an earlier retried range from arriving after a later range.
  Serialization is not proof of chronological apply order.

Scaling boundary:

- Raising `BACKFILL_WORKER_COUNT` allows overlapping pre-anchor facts-only
  imports within the process. It does not parallelize that process's
  current-state gate or establish cross-process ordering. Check resource
  pressure and retry/idempotency behavior for the intended workload.
- Clean current-state backfill parallelism needs a fetch/apply split:
    - fetch logs/blocks in parallel for ranges,
    - persist raw/fact data idempotently,
    - apply current-state projections through an ordered per-collection barrier by block/log order,
    - commit coverage only after ordered apply completes.
- Another clean option is per-collection current-state lanes where independent collections can apply in parallel, but any shared contract/order side effects must be proven collection-scoped first.
- Do not bypass `BackfillExecutionGate` just to make bootstrap faster. That would weaken ownership/order projection correctness.

### 11. Collection Live

Current concurrency setting: serial per scheduler invocation, not a global lane cap.

Typed runtime config: no.

Current model:

- The collection-live step depends on backfill.
- It reads the backfill live block from step result, marks the collection bootstrap finished, marks the run completed, and cleans successful temporary data.
- For runs without collection extensions, it records the final stats follow-up
  and queue-outbox intent during collection-live processing.
- For runs with collection extensions, extension artifact terminality records
  that final follow-up instead, so extension-owned traits are included.

Scaling boundary:

- No dedicated concurrency is needed. This is a small finalization step.
- Collection-live uses its step lease and collection/run checks, with the
  stale-owner write limitation described below. Do not treat this as a complete
  finalization fence when changing concurrency.
- If this multi-call finalization is hardened later, the important boundary is
  one transaction after backfill coverage, not higher throughput.

### 12. OpenSea Bootstrap

Current concurrency setting: 1.

Typed runtime config: no. The OpenSea runtime has page size, retry, stale-start, subscription poll, and rate-limit settings, but no bootstrap concurrency setting.

Current model:

- Bootstrap plans OpenSea side-lane steps only when OpenSea integration is enabled and an explicit slug exists.
- After metadata and ownership, bootstrap schedules one OpenSea bootstrap job.
- The OpenSea bootstrap worker subscribes with `maxInFlight: 1`.
- The worker marks identity running/succeeded, snapshot running, then calls `OpenSeaOrderbookSync.syncCollection`.
- The orderbook sync paginates listings serially, then offers serially.
- Each REST record is published to the offchain raw queue.
- When the REST snapshot completes, the source-state store marks missing orders
  inactive for the run's active order id set, the collection OpenSea state is
  marked ready, and the source run is completed.

Scaling boundary:

- A dedicated `OPENSEA_BOOTSTRAP_CONCURRENCY` setting could be added, but only with per-collection snapshot ownership guarantees.
- Clean requirements:
    - prevent two OpenSea snapshot runs for the same collection from concurrently marking missing orders inactive,
    - fence work by latest bootstrap/reconcile run id,
    - share API rate limiting across concurrent snapshots,
    - keep OpenSea bootstrap step terminality tied to the correct run,
    - preserve idempotent raw observation dedupe keys.
- Page-level parallelism is not obviously clean because pagination cursors are sequential. The safe first concurrency boundary is collection-level, not page-level.

### 13. Metadata Stats Follow-Ups

Current concurrency setting: effectively 1 in the domain worker.

Typed runtime config: no.

Current model:

- Metadata task completion records an early canonical stats follow-up and outbox
  job.
- Collection-extension artifact terminality records final stats follow-up and
  outbox work for extension collections.
- Non-extension collection-live processing records the final follow-up itself.
- The domain worker subscribes to the metadata-stats queue with
  `maxInFlight: 1`.

Scaling boundary:

- If stats recompute becomes expensive, add per-collection stats leases or versioned recompute rows before raising worker concurrency.
- Independent collections can have separate recompute ownership. Overlapping
  recomputes for the same collection need serialization or a currentness fence
  so an older calculation cannot replace newer statistics.

## Current Concurrency Model

The pipeline already has three different concurrency tiers:

1. Durable step leases for bootstrap phase orchestration.
2. Bounded token reads within enumeration, ownership, metadata and image-cache steps.
3. Durable per-task leases for collection-extension artifacts.

Enumeration and ownership commit under their active step lease. RPC calls run
outside the writer. Each process holds a bounded working page while SQLite
retains the verified prefix. Metadata and image cache use their existing local
pools. Extension artifact data writes precede task settlement.

## Current Limits and Future Direction

- The node's shared RPC capacity limits throughput. Increasing the ownership
  pool can reduce latency when capacity is available. The
  [rollback measurements](06-reorg-handling.md#ownership-workload-scaling)
  illustrate both regimes.
- Step lease renewal and release are owner-fenced, but generic progress and
  terminal-settlement writes are not. A processor that outlives its lease can
  still update the step row, so those writes need the active lease owner or an
  equivalent generation fence.
- Metadata and image caching are bounded local pools, not independently claimed
  task pools. Scaling must preserve per-run step ownership or introduce
  exclusive ownership of individual tasks, including stale-owner fencing.
- OpenSea bootstrap is serialized at the collection snapshot boundary. Safe
  collection-level concurrency must fence missing-order reconciliation by the
  owning run and share API rate limits.
- Collection-extension task settlement is fenced, but artifact and trait writes
  occur first. Multi-process scaling needs idempotency/currentness proof or a
  fenced write boundary.
- Current-state catch-up is serialized within one process, not ordered by a
  durable block-range barrier. Retry and multi-process ordering remain concerns;
  parallel fetch/apply work must preserve projection currentness explicitly.

The [unified backlog](../planning/01-unified-backlog.md) owns priority for these
directions; this document owns the invariants any implementation must preserve.
