# Reorg Handling

The reorg worker verifies pending stored block hashes and retains known mismatches
until ancestor proof, atomic rollback and canonical resync resolve them. SQLite
owns unfinished checks from the block commit onward, including across downtime.

Primary file:

- `indexer/src/runtime/reorg-worker.ts`

Supporting files:

- `indexer/src/domain/canonical-check.ts`
- `indexer/src/ports/canonical-checks.ts`
- `indexer/src/infra/storage/sqlite-canonical-checks.ts`
- `indexer/src/application/reorg-fork.ts`
- `indexer/src/application/reorg-rollback.ts`
- `indexer/src/application/reorg-recovery.ts`
- `indexer/src/domain/reorg-recovery.ts`
- `indexer/src/infra/storage/sqlite-reorg-recoveries.ts`
- `indexer/src/infra/ownership/rpc-rollback-snapshot.ts`
- `indexer/src/infra/storage/sqlite.ts`

## Pending Hash Checks

Every sync range records the observed RPC HEAD before fetching blocks. Saving a
block newer than `HEAD - REORG_DEPTH + 1` sets `blocks.canonical_check_pending`
inside the same transaction as its facts, coverage and required follow-ups.
Already mature historical imports need no delayed check. Repeated imports of the
same hash preserve an unfinished check and never rearm a completed one.

An explicit disagreement with a stored header during sync rearms verification
even for mature history or a completed check. The shared sync use case retains
that check outside its failed acquisition transaction, fenced by the stored hash
and chain revision. An already pending check keeps its retry time. The sync
request remains pending until the existing reorg worker freshly verifies and,
when needed, recovers the conflicting history.

The existing depth convention is unchanged: block N becomes eligible when HEAD
reaches `N + REORG_DEPTH - 1`. This delays only verification; realtime data is
fetched and saved immediately. Pending rows remain eligible after they age beyond
today's realtime window. The scheduler neither schedules nor tracks these checks;
there is no hash-check queue, message or broker consumer.

For each eligible row, the reorg worker:

1. Captures the stored chain, height, hash and chain revision.
2. Fetches the canonical header freshly, bypassing the block cache.
3. On a match, clears the pending flag conditionally on that identity and revision.
4. On a mismatch, retains recovery and clears the pending flag in one transaction.
5. Attempts ancestor verification and rollback through the existing recovery flow.

RPC, wrong-height responses, checkpoint/header reads and retention failures leave
the check pending. `canonical_check_retry_at` supplies durable backoff with no
delivery-count limit or DLQ. A failed check does not prevent another eligible row
from being checked. Rollback deletes checks with their orphaned block rows;
replacement recent blocks retain their own checks when saved.

## Durable Recovery Lifecycle

`chain_reorg_recoveries` retains at most one unfinished workflow per chain:

- `awaiting_ancestor` holds the lowest known mismatched height and retry
  eligibility. Later checks coalesce; an earlier mismatch supersedes stale proof.
- `resync` holds one bounded required range, a captured target head, the committed
  revision. A transaction committing its data and required downstream publication
  intent advances this phase; coverage or broker acceptance alone does not.

The reorg runtime resumes due recovery before reading pending checks. It drains
eligible checks one at a time, yielding between them, and polls every 12 seconds
when idle or waiting. The sync runtime executes retained resync continuously
through its automatic executor, independently of head changes. Failed checks,
acquisition and proof retry after five minutes. Proof errors remain visible in
logs and persisted `last_error`;
no ancestor guess or hot retry loop is used. Missing-header gap repair can make
later proof succeed even when HEAD stays unchanged.

A newer mismatch during resync carries the earliest unacquired resync block into
its replacement workflow. Stale proof cannot commit over a newer recovery or
chain revision. A changed revision rearms proof while preserving that unfinished
range rather than retrying a permanently stale checkpoint.
Due canonical checks continue while recovery is retained, including deferred
ancestor proof and resync. A conflicting stored identity cannot wait for the
resync it prevents from completing.

## Recovery Decision Logs

`RecoverChainReorg` emits two structured decisions under `component=ReorgRecovery`.
The action values belong to `REORG_RECOVERY_LOG_ACTION` in
`indexer/src/domain/reorg-recovery.ts`:

- `mismatch_retained` (warn): emitted after mismatch retention succeeds. Includes
  the chain/recovery ID, checked height, stored and observed hashes, and revision.
  It records the RPC disagreement; ancestor verification still has to succeed.
- `rollback_committed` (info): emitted after the atomic rollback/resync transaction
  succeeds. Includes the retained mismatch, verified fork height/hash, rollback
  start, captured HEAD, full resync bounds/count, first batch end, configured batch
  size, affected ERC721 token count, and revisions before/after rollback.

`forkToCheckedBlocks` is the distance from the verified fork to the checked height,
not a measured total of orphaned chain blocks. `resyncBlocks` is the complete
refill range; it can include already canonical blocks and downtime gaps. Resync
may start before the rollback boundary when it preserves unfinished earlier
work. A fork-only rollback with no remaining work records null resync bounds and
zero blocks. Failed transactions never emit a committed decision, and ordinary
matching checks add no log volume.

These records retain the decision context in logs after completed recovery state
is removed from SQLite. See the
[Loki queries](10-observability-and-metrics.md#log-pipeline) for bounded inspection.

## Fork Point Search

The fork point search (`findCommonAncestor()`):

- Captures the sparse local headers and chain revision over the entire
  `reorgDepth` window through the mismatched block in one read transaction.
- Reads a fresh, parent-linked canonical RPC window and rechecks its tip, reusing
  the sync pipeline's header acquisition contract.
- Compares every stored header and parent identity. A parent mismatch can reveal
  divergence at a height whose local header is missing.
- Returns the most recent matching stored header below every observed divergence,
  together with its local history evidence. A canonical header inserted by gap
  repair above an earlier orphan cannot authorize an incomplete rollback.
- Returns `null` when no such header exists inside the bound. Recovery remains
  pending without changing facts, balances or revision. Gap repair can still fill
  missing proof headers; ancestor search does not reject those sparse repairs.

## Rollback Strategy

If a fork point is found:

- Roll back from `forkPoint + 1` in SQLite.
- Delete blocks, transfer events, and activity rows from the rollback block onward.
- Delete metadata rows tied to orphaned blocks.
- Delete on-chain orders created in orphaned blocks.
- Best-effort reset of orders invalidated by rolled-back transfers.
- Restore affected ERC721 owners from `ownerOf` reads pinned to the fork block.
- Reverse ERC1155 balance deltas using the orphaned transfer history.
- Delete persisted transactions for orphaned blocks.

`RollbackChainRange` first prepares the distinct affected ERC721 tokens, including
tokens known only through a previous ownership checkpoint. Ancestor discovery
passes the verified chain ID, height, hash and header into rollback preparation.
The consolidated bootstrap/rollback ownership reader uses `readContractAtBlock`,
whose RPC adapter sends EIP-1898 `eth_call` with that exact `blockHash` and
`requireCanonical: true`. Every endpoint retry retains the hash; an unsupported,
unavailable or noncanonical block is a failure, never a height-only fallback or
token absence. Fresh header checks before and after the reads also verify the
requested fork. Unknown RPC failures leave local state untouched; only a
recognized nonexistent-token revert establishes absent ownership.

One SQLite transaction validates that the recovery and rollback plan are still
current and that the complete local proof window is unchanged, including newly
filled holes and parent metadata. It writes the fork ownership checkpoints (including absent tokens), removes
orphaned facts and coverage, advances the chain sync revision, retains resync
progress. Failure retaining the resync state rolls back every part of the
transaction. RPC remains outside the
writer. A sync worker captures the chain
revision before fetching RPC data; work fetched before a committed rollback is
rejected when it tries to persist. An affected token added while RPC reads are in
progress also invalidates the rollback plan and requires a fresh attempt.

Fork checkpoints describe ownership at the end of their block. Historical repair
facts at that block or earlier cannot replace the checkpoint; newer transfers
can. This keeps ownership correct even when the rollback encountered missing
history and canonical resync produces no transfer events. Bootstrap finalization
replaces the collection's checkpoints along with its ownership snapshot.

## Resync After Rollback

Rollback captures the current head and starts resync over:

```
rollbackFrom -> currentHead
```

The workflow retains one range capped by `BACKFILL_BATCH_SIZE`. The sync worker's
`AutomaticSyncExecutor` reads it directly, reloads live and bootstrapping
collections through the existing backfill selection after entering the
current-state gate, and uses the shared sync pipeline. Selection does not require
a bootstrap anchor; current-state projection remains anchor-gated. An empty
eligible set leaves recovery pending.

One transaction revalidates recovery ID, revision and exact range; persists
canonical data/coverage/balances; retains every required follow-up in the outbox;
and advances the next bounded range or clears recovery. Failure in any part
leaves the previous range intact. A crash before commit retries acquisition;
a crash afterward retries publications from the outbox without another RPC read.
No automatic range publication, broker lease, delivery generation or continuation
message is needed. Old queued `reorg_recovery` hints are ACKed without acquisition.

The domain worker retries required publications indefinitely with capped backoff
and stable, revision-qualified IDs. Acquisition completion means publication
intent is durable; it does not mean the broker or domain consumers have finished.
Rollback drops orphan event-specific intent, and domain consumers reject already
published event hints whose originating block hash is no longer stored. Pending
range follow-ups survive rollback because they reread canonical persisted facts;
this also preserves unfinished pre-fork projection when a newer mismatch occurs.
Event-triggered metadata range continuations retain that block identity and the
revision-qualified root publication ID through every cursor. Replacement tails
therefore remain distinct from tails already accepted for an orphaned root.

A head behind the verified fork defers rollback. If the head is exactly the fork
and no interrupted earlier acquisition remains, rollback completes recovery
without inventing a range. A newer mismatch or revision change rearms bounded
proof and preserves the earliest unacquired range.

Normal composition requires the reorg worker for proof/rollback, sync worker for
acquisition, and domain worker for outbox publication. Restart does not repeat a
committed rollback. Realtime remains outside the backfill gate; transaction-time
revision checks reject pre-rollback RPC results. Full pause/shutdown/purge
coordination for already admitted work remains deferred.

## Safety Rules

- The worker never schedules ranges that start at or below block 0.
- When a realtime block's predecessor is stored, its parent must match that
  predecessor even when a later header arrived first. A mismatch rejects
  the entire write and retains the predecessor for canonical verification.
  If the stored tip is above `HEAD - REORG_DEPTH`, a newer block cannot
  skip a missing predecessor above that tip. A linked batch can supply the
  predecessor atomically. An empty database or a tip at or below that bound
  can start a new recent window after downtime.
- Retaining a mismatch leaves the revision unchanged. The range writer checks
  recovery in its transaction and rejects realtime deliveries during
  `awaiting_ancestor`, even when their blocks have aged out of the current
  window. No facts, collection coverage or follow-ups commit for those jobs.
  Sparse historical repairs remain possible. After rollback, `resync` owns
  its range and linked realtime work may proceed on the new revision.
- If no common ancestor is verified, keep recovery pending and warn.
- Rollback at or below any retained collection bootstrap anchor is refused,
  before ownership RPC and again inside the atomic rollback writer. State and
  revision remain intact; the retained recovery records the refusal for retry.
  Automatic
  recovery of that case is outside the current contract; purge and rebootstrap
  the affected collection.

## Current Limits and Future Direction

Pending checks provide one delayed verification for blocks saved before maturity.
There are no medium- or long-horizon rechecks of completed blocks. A reorg deeper
than the configured confirmation depth remains outside this guarantee. Any future
tiers must preserve bounded ancestor search and idempotent retained resync.

### Ownership Workload Scaling

Rollback prepares the distinct affected ERC721 tokens outside the SQLite
writer. `REORG_OWNERSHIP_CONCURRENCY` sets the concurrent exact-hash owner
reads per rollback and defaults to 1. Each read consumes the existing RPC
budget. An uncertain result stops new reads and drains outstanding work. The
final fresh-header check, affected-set and revision checks, and atomic rollback
still gate publication.

A local comparison used the 59 distinct token IDs in the captured 111K
warehouse-opening block, reconstructed fork owners, a migrated temporary
SQLite database and a controlled 60 ms delay per RPC. Each run performed 59
owner reads and two header reads. Over three runs the median read phase took
3.684 s at width 1, 1.933 s at 2, 1.028 s at 4 and 0.605 s at 8 with an
uncapped endpoint. With one endpoint capped at 5 requests/s and a burst of 5,
widths 1 and 4 both took 11.26 s. For one affected token both took about
0.18 s. Higher widths help when latency leaves RPC capacity idle.

At 10,000 and 50,000 synthetic affected tokens, the plan and owners retained
about 3.9 and 19.5 MiB of additional JavaScript heap after GC at widths 1 and 4. SQLite commit took 0.23–0.24 s and 1.10–1.13 s respectively. Both the
current plan and the atomic commit require memory proportional to the affected
set. The probe uses isolated checkpoint rows, a local token bucket and
controlled responses. Live RPC quotas, broker contention and the distribution
of real reorg sizes require operator measurements.

From a prepared checkout, reproduce a case with
`yarn node --expose-gc --import tsx indexer/benchmarks/rollback-ownership.mjs opening 4 60 5`.
The arguments select the workload, concurrent reads, delay in milliseconds and
RPC requests/s (0 for unlimited). Use `one` or a positive token count for the
other workloads. Each invocation writes a disposable database under `tmp/`.
