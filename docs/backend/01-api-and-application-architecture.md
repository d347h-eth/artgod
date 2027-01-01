# Backend API and Application Architecture

The backend exposes local read models and operator actions over Fastify. It is an
inbound adapter around concrete application use cases; it is not a second
indexer, a trading bot, or a centralized ArtGod service.

## Dependency Flow

```mermaid
flowchart LR
    Client[Admin, Userland, or SSR client]
    Route[Route registration]
    Http[HTTP adapter]
    UseCase[Concrete use case]
    Domain[Domain contracts]
    Port[Application outbound port]
    Adapter[SQLite, NATS, RPC, media, or cache adapter]

    Client --> Route --> Http --> UseCase
    UseCase --> Domain
    UseCase --> Port
    Adapter -. implements .-> Port
```

The dependency rules are strict:

- `backend/src/http-routes.ts` registers methods and paths and attaches
  route-specific deployment-scope guards and observability metadata.
- `backend/src/http/handlers/*` owns request DTO parsing and response mapping.
- `backend/src/application/use-cases/*` owns business actions and orchestration.
- Use cases receive constructor-injected application ports. Some current
  bootstrap and trading ports are shared by several related use cases, while
  use-case input and output types do not expose Fastify, SQLite rows, NATS
  envelopes, or SDK payloads.
- `backend/src/infra/*` implements database, queue, RPC, cache, media, and trading
  ports.
- `backend/src/index.ts` wires concrete outbound adapters and use cases.
  `backend/src/http-app.ts` constructs the inbound HTTP adapters, common hooks,
  and route registry.

See the [backend request-flow diagram](../diagrams/07-backend-hexagonal-request-flow.md)
for the runtime call flow and layer boundaries together.

## Composition Order

`backend/src/index.ts` keeps construction explicit:

1. Load typed configuration and open the local SQLite database.
2. Create observability, chain/RPC, queue, read-model, cache, media, collection,
   bootstrap, and trading adapters one by one.
3. Construct concrete use-case classes with their application ports.
4. Pass each use case to `createApiApp()`.
5. In `backend/src/http-app.ts`, construct the route-specific HTTP adapters,
   register common hooks and API routes, then add cached-media and optional
   Userland static routes.
6. Start collection-detail cache maintenance around listener startup. Public
   blockspace loads on demand and stops admission/owned reads in `preClose`;
   other cache and queue cleanup completes when the app closes.

Grouped dependency containers are intentionally absent. A new route should make
its dependency path visible rather than expanding a general-purpose object.

## API Subjects

The current route set covers:

- liveness and dependency health;
- default-chain and sanitized runtime configuration reads;
- ENS/address owner resolution;
- collection, token, holder, trait, activity, preview, tokenURI, and blockspace
  reads;
- collection bootstrap probing, creation, status, durable run inspection,
  pause/resume, and terminal retry;
- manual blockspace backfill and OpenSea collection controls;
- collection customization;
- bidding bid books, job target lookup, exact-token/batch/trait/collection jobs,
  price tiers, collection settings, and archive/reapply actions.

The machine-readable method, path, parameter, and response contract is
[OpenAPI](openapi.yaml). `yarn check:docs` compares its non-wildcard method/path
set to route registration and the shared route-template owners.

## Read Models and Writes

Most collection, token, activity, holder, trait, bid-book, and blockspace
presentation comes from materialized local state. Specific endpoints also make
current dependency reads: owner resolution and tokenURI use RPC, bootstrap
probes inspect contracts or OpenSea, and runtime health checks SQLite and NATS.
The backend may compose or cache reads, but it does not replay chain history in
an HTTP request.

Mutation workflows include:

- a use case performs a local transactional state change through an application
  repository port;
- a use case persists command intent in SQLite and publishes a NATS wake-up;
  the trading recovery scan handles a missed wake-up;
- a use case validates input, creates a durable bootstrap run, and lets an
  indexer runtime claim the work;
- manual historical backfill validates and splits a range, then queues the chunks
  for publication without a durable parent run. Its partial-publication and recovery
  limits are documented in [sync](../indexer/04-sync-pipeline.md#large-manual-backfills).

HTTP handlers do not open transactions or call concrete repositories directly.
Cross-row atomicity belongs behind the use case's outbound port.

### Backend catalog delivery

Backend commits each catalog command in `backend_command_outbox` with the
accepted change. Queued means accepted for delivery. Only a broker acknowledgement
or successful filesystem cleanup completes delivery. Worker execution has its
own lifecycle. Retries keep the original message ID. An acknowledgement lost
outside the broker's deduplication window can still cause redelivery.

The single publisher selects the oldest eligible command. It keeps order within
each chain and collection, with a separate sequence for chain-wide backfills.
An idle poll reads without taking the writer lock. A failed attempt releases
its slot and waits from one second to one minute with exponential backoff.
The publisher allows ten attempts of up to 15 seconds each. A clean stop
releases the interrupted claim for immediate retry and refunds that attempt.
After a crash the next owner reclaims outstanding work with its attempt
count intact. Invalid or
exhausted commands remain in `rejected` with their payload, ID, attempt count,
failure and timestamp for operator review. The publisher logs the command ID.
Inspect the cause and downstream state before resubmitting through the owning
action. An accepted browser receipt never proves downstream delivery.

Cache removal moves the directory to a command-specific sibling before recursive
deletion. Retried or late removals can only delete the detached copy. Failed
cleanup can leave that copy on disk. Inspect rejected cleanup records before
reclaiming it. Outstanding work, oldest age and rejected counts appear in the
Backend storage sample. The delivery scope index contains only outstanding
commands. Backend prunes completed delivery copies after seven days. The
publisher runs cleanup at startup and every 20 minutes in batches of 250,
yielding for one second between full batches. Unsettled commands and rejected
evidence keep their payloads and pin their receipts. The storage sample reports
retained row counts, logical JSON bytes and cleanup lag alongside free disk
space and WAL allocation. Deleting rows releases space for SQLite reuse.

Backend keeps new request results for at least 30 days after acceptance.
After each delivery cleanup it removes up to 250 expired receipts that no
remaining delivery references. In the same transaction, it advances one
`app_settings` value to cover the creation times of the retired IDs. If
the clock moves back, an ID at or before that time can recover an existing
result but cannot start a new write. Older undated receipts and unresolved or
rejected delivery records have no automatic expiry. The submitted ID also
limits [replay after deletion](02-http-security-and-deployment-modes.md).
Cleanup never changes a job, cancellation, order or worker obligation.

The storage sampler reports `backend_command_retained_rows`,
`backend_command_payload_bytes`, `backend_receipt_retained_rows` and
`backend_receipt_result_bytes`. The byte gauges measure JSON content, excluding
index and storage overhead. Check disk space, rejected commands and publisher
errors if cleanup lag exceeds two sampling intervals. Storage failures roll
back new transactional writes. Keep the original ID for recovery.

## Collection Lifecycle Controls and Purge

An installed browser with **Manage collections** can purge a prepared or live
collection after typing `purge`. The same deletion rules apply in development.
The earlier blanket refusal described in BKL-065 has been lifted. Verified
shutdown remains outstanding.

**Cancel outstanding marketplace orders and verify cancellation before purging.**
Purge proceeds even with active jobs and unfinished work. It deletes local job
specs, commands, order tracking and pending cancellations. A live offer can
still be filled after ArtGod loses the records needed to track or cancel it.

`PurgeCollectionUseCase` commits database deletion, the installed request
receipt and a durable image-cache cleanup command together. A retry of that
operation returns its saved result. Already accepted Backend commands and
messages published to NATS can still run. Workers may recreate data after
the transaction commits.

Purge does not publish a bidding command wake. Its transaction deletes the
commands for that collection. Trading checks the durable job revision before
placement and at offer signing. The existing command poll also removes purged
jobs and releases unused collection watches even when no command remains.
There is no cross-process stop acknowledgement. An offer signed before the
deletion can still reach OpenSea.

### Deferred Design Constraints

The [unified backlog](../planning/01-unified-backlog.md) tracks independent
collection controls (`BKL-064`) and safe purge (`BKL-065`). These are future
design work, outside the regular SQLite contention baseline. The proposed
"valves" are a starting idea to scrutinize, not an accepted architecture.

- Model desired admission separately from observed shutdown completion for
  bidding, orderbook reconciliation, event streams, and other collection
  ingress/egress. Report pending commands, live marketplace bids, active leases,
  and other unfinished work; closing admission must preserve cancellation and
  cleanup paths.
- For indexer pause, define whether already admitted RPC/sync work may finish
  and what completion means before adding stronger cancellation. Gap jobs
  currently reload collection liveness, anchor, and repair identity at admission;
  this does not establish shutdown of every producer or callback already in
  flight. Future cancellation and commit rules must follow the declared lifecycle
  across restarts rather than adding independent pause flags. This broader
  design remains deferred under `BKL-064`/`BKL-065`.
- Define how queued deliveries, retries, already-running callbacks, external
  effects, and persistence are fenced across processes and restarts. An entry
  check alone cannot prevent a write racing with purge. Decide how stale
  messages are discarded and how reopening or re-importing a collection avoids
  reviving old work. Consider shared-contract and multi-collection work too.
- Require evidence that producers and external orders have settled before
  deleting their recovery records. An unavailable marketplace cannot be treated
  as proof that offers are absent.
- Evaluate durable operations, deletion markers or generations, and bounded
  deletion batches versus an explicit maintenance window. Preserve dependency
  ordering, restart recovery, filesystem cleanup, and final verification. Keep
  database space reclamation a separate maintenance decision.

Validate the eventual design with concurrent deliveries, restart during
shutdown/deletion, and late messages after purge. `BKL-065` remains open. The maintenance
transaction remains a documented
[SQLite policy outlier](../development/02-sqlite-write-contention.md#collection-purge-transaction).

## Query Caching

The query-cache port supports `disabled` and bounded in-memory modes. The public
read-only compositions can additionally maintain:

- a periodically refreshed collection-detail snapshot for each published scope;
- bounded token-preview entries with stale-while-refresh behavior and warmup
  concurrency;
- demand-loaded collection coverage and bounded complete blockspace responses,
  refreshed on the first request after their shared refresh interval expires.

Configured aliases share scope owners. `PublicCollectionDetailCaches` and
`PublicBlockspaceCaches` dispatch only to startup-configured instances; requests
never allocate new scope caches. Each page has its own default-media resolver,
freshness and failure state. Shutdown stops every owner in `preClose`, prevents
late page refresh publication/warmup, and drains admitted preview work.
Preview retention is bounded per process and warmup batches share one concurrency
budget. Price-history snapshots retain one entry per published scope, bounded at
100,000 observations each. See the [hosted runbook](../deploy/01-web-hosted-read-only.md)
for aggregate limits and capacity qualifications.

`GetRuntimeConfigUseCase` also returns the nonsecret deployment descriptor.
The web layout resolves the request URL's hostname against this configuration
and passes only the selected scope to child loaders. Universal loading preserves
static desktop targets and SvelteKit's SSR-fetch replay during hydration; there
is no mutable process-wide current collection. Admin skips public site loading
so its startup controls remain available before backend readiness.

Cache values are derived from local read models. A cache miss or refresh does
not change domain state. Debug response headers are emitted only when a query
cache records an event for the request, and query-cache response logging drops
query values while retaining only allowlisted query keys.

## Error Boundary

HTTP adapters map known validation, conflict, missing-record, and unavailable
conditions to stable response shapes. Unexpected details stay in structured
logs and traces. User-facing callers should display the concise recovery action,
not raw database, transport, RPC, or marketplace errors.

## Adding a Backend Capability

1. Define or update the use-case input, output, method, and narrow outbound
   contracts in the owning use-case or subject boundary.
2. Implement or extend a concrete outbound adapter.
3. Wire the adapter and use case explicitly in `backend/src/index.ts`.
4. Add a transport mapper in `backend/src/http/handlers/<subject>/`.
5. Register the method/path in `backend/src/http-routes.ts`.
6. Update [OpenAPI](openapi.yaml), domain prose, and any affected diagrams.
7. Add use-case unit tests, HTTP adapter tests, and a vertical integration test
   when real adapter interaction is the behavior under test.

## Current Limits

- The OpenAPI document describes registered non-wildcard HTTP routes, not the
  wildcard API `OPTIONS` handler, cached media, or built frontend static-file
  paths.
- Public hosting admits an explicitly configured collection set. Host selection
  is page context rather than tenant authentication. See
  [deployment modes](02-http-security-and-deployment-modes.md).
- Loopback browser mutation protection is not proof that the browser belongs to
  the supervised desktop runtime. See [local runtime trust](../desktop/07-local-runtime-trust.md).
