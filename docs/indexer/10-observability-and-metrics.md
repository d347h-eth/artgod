# Observability, Metrics, Tracing, and Profiling

This document captures the current shared observability implementation for the
backend API, indexer, and trading runtime after these foundational commits:

- `1fa7406` - observability stack (Loki/Grafana/Alloy).
- `a5271fc` - Prometheus metrics export + dashboard wiring.
- `49db764` - OpenTelemetry tracing + Pyroscope profiling.
- `233b2b8` - profile attribution improvements + trace-to-profile mapping tuning.

It also records known limitations and what is still missing for complete trace-to-profile linking at span granularity.

## Architecture Summary

Current setup is local-first and split by signal type:

- Logs: standalone local launchers write JSON log files to `tmp/logs/*.log`;
  desktop runtimes use the app-data logs directory selected with `--logs-dir`.
  Deploy containers are discovered by Alloy through Docker labels.
- Metrics: backend API, indexer runtimes, and the bidding bot expose `/metrics`
  over HTTP when enabled; Prometheus scrapes them and Grafana reads Prometheus.
- Traces: backend API and indexer runtimes send OTLP traces directly to Tempo (`:42732`), and Grafana reads Tempo.
- Profiles: backend API and indexer runtimes send profiles directly to Pyroscope (`:42733`), and Grafana reads Pyroscope.

This complete exporter graph applies to the full local/deploy runtime profile.
Production desktop backend/indexer metrics and every APM/profile path still resolve
to compile-time no-op adapters. The desktop trading artifact has one narrow
exception: an opt-in Prometheus endpoint for the bidding bot, forced by Rust to
`127.0.0.1` and exposed in Admin as only an enable toggle and TCP port. Desktop
build validation rejects full metrics-barrel or APM access through that
exception.

The separate `yarn build:desktop:local` path includes this existing full exporter
graph and its native profiler dependencies in a real desktop executable. Its
native Config exposes the existing backend/indexer metrics and APM settings;
enable flags remain false by default. Metrics listeners use `127.0.0.1`, and
shared exporter defaults point to the existing local Compose stack. See
[local desktop setup](../development/01-local-development.md#local-desktop-with-observability).
This build adds no instrumentation and does not change the trace/profile
correlation limitations documented below.

Observability containers run behind the `observability` compose profile in `docker-compose.yml` for local dev and `docker-compose.deploy.yml` for the public deploy stack.

## Components and Wiring

### Collection metadata polling

Open **ArtGod Runtime Metrics Overview → Indexer Cache and Metadata → Collection
Metadata Polling**. The left axis shows requests per second averaged over
five minutes. The right axis shows three counts since worker startup.

- **HTTP 429** means the metadata host is throttling the
  [egg sweep](../extensions/01-collection-extensions.md#egg-hatches). Check
  `delayMs` in the worker warning. Consecutive throttles increase the local
  delay from one to five minutes. A longer server hint can extend it to one hour.
- **failed** counts failed probes and writes. The first probe failure in a
  streak and each cooldown produce a `CollectionMetadataPoll` warning with
  `tokenId`, `failure`, sanitized error detail and the HTTP status if received.
  Look for `redirect`, `http_error`, `timeout`, `transport`, `invalid_json` or
  `invalid_metadata`. A 200 with invalid JSON still counts as a failure.
  Storage failures identify the read or write. Reads skipped before a GET
  appear in logs only.
- **rejected** counts parsed responses that cannot replace the egg, such as a
  placeholder, missing block or conflicting traits. Each reason logs one
  example token per sweep. Check the source metadata if this count keeps
  rising. The worker continues without a transport cooldown.

The worker exports `artgod_indexer_metadata_poll_requests_total` by `extension`
and `result` alongside the runtime's worker and chain labels. Results are
`unchanged`, `updated`, `superseded`, `rate_limited`, `failed` and `rejected`.
Token IDs and URLs are excluded from labels. RPC allocation deferrals use a
debug log. Each completed sweep logs candidates, updates, rejections and
duration. Warnings and summaries remain available when metrics are disabled.

### Passive orderbooks

Open **ArtGod Runtime Metrics Overview → Passive orderbooks** in Grafana for
OpenSea and VVV. The panels show snapshot age, active fetch time, fetch outcomes,
reader time by phase, source row volume, and unfinished price changes. These
measurements use the existing optional indexer metrics and APM exporters.

- `indexer-opensea-reconcile-worker` starts a Tempo span named
  `orderbook.fetch.attempt` when it claims an `opensea_orderbook_runs` row.
  Startup, idle, reconnect and broker-triggered attempts all appear. Search
  by `fetchId` to see retries. `eligibleAt` is the stored instant (Unix
  milliseconds) when that attempt became eligible. The interval from the
  previous failure to eligibility is backoff. The interval from eligibility
  to the next start appears in `orderbook_fetch_claim_delay_seconds`. The
  failed-attempt log also reports the persisted status, `nextEligibleAt`
  and `retryInMs` when the worker still owned its claim.
- Both readers trace `orderbook.snapshot` and its final omission scan and
  cutoff commit, `orderbook.snapshot.finalize`. The initial OpenSea read in
  `indexer-opensea-bootstrap-worker` uses the same spans. For OpenSea, each
  listings or offers page shows its GET credit wait, each SDK request, any
  retry sleep, and local page intake. For VVV, the reader traces the API rate
  limit wait, listings request and response decoding. The first intake span
  records response-header, body-read and JSON-parse times
  (`headersMs`, `bodyMs`, `parseMs`). Its byte counter measures the
  decompressed listings response. A failed VVV request records its HTTP status,
  bounded `Retry-After` delay on HTTP 429, Vercel challenge marker and request ID
  in the `Orderbook fetch failed` warning. The shared HTTP reader logs
  `HTTP Retry-After delay capped` with requested and capped milliseconds
  when a VVV or metadata hint exceeds one hour. Source row counters include repeat
  sightings. The capacity-wait counter measures sleep within page intake.
- `indexer-opensea-stream-worker` traces the price and associated event-job
  transaction as `orderbook.stream.price`. A committed deferral under capacity
  pressure has the metric result `intake_paused`. The existing outbox publication
  and JetStream consumer spans cover the listing-activity and seller-recheck jobs.
- `indexer-offchain-ingest-worker` traces claimed preparations as
  `orderbook.change.prepare`. `indexer-domain-worker` traces claimed Orders
  settlements as `orderbook.change.settle`. A withdrawal can go straight to
  settlement. These are independent traces across the durable SQLite handoff.
  A poll and its changes share the venue, collection and position. A stream
  sighting and its change share the collection and observation time. Use
  `changeId` to match preparation to settlement, including after a restart.
  `orderbook_change_age_at_claim_seconds` measures time since intake or
  explicit replay. The domain worker records `orderbook_intake_to_settlement_seconds` after the
  Orders transaction commits for its claimed change.
  Superseded work can close without a separate worker attempt.
- After commit, `orderbook_snapshot_listings_total` counts settlement outcomes
  by `venue` and `outcome`. The values `created` and `merged` distinguish a new
  permanent row from evidence for an existing day. Rising `missing_date` or
  `invalid_date` counts warrant checking the venue's posting metadata and
  local clock. These counts cover only eligible asks, once per introduction
  even if several revisions waited for settlement. Baselines and unchanged
  pages generate no listing work.
  Compare `inspect:orders --counts` samples of `dailyListings` for actual
  retained rows on the selected chain. The count is opt-in and uses the daily
  index. Monitor filesystem headroom and WAL warnings as permanent history grows.

The metric prefix is `artgod_indexer_`. For example, compare
`orderbook_operation_duration_seconds_sum` for
`orderbook.opensea.rateLimit`, `orderbook.opensea.request`,
`orderbook.vvv.rateLimit`, `orderbook.vvv.request` and
`orderbook.intake.page` over the same time window.
In Tempo, search `{ name = "orderbook.fetch.attempt" }` and open an attempt
for the individual page timings. Parent spans include their children.

`indexer-opensea-reconcile-scheduler-worker` samples the eligible markets and
the indexed unfinished rows in `orderbook_changes` on its existing five-second
tick when metrics are enabled. Rising `orderbook_oldest_outstanding_seconds`
identifies waiting preparations, settlements or quarantined changes, including
when the owning worker has stopped. For freshness, check
`orderbook_oldest_snapshot_age_seconds` together with
`orderbook_markets_awaiting_first_snapshot`. Check the scheduler scrape and
`orderbook_health_sample_timestamp_seconds` if those values stop updating.
Numeric market, fetch and change references are confined to traces and logs.

The packaged Chromium resources and deprecated reader remain for compatibility.
This intercepted-response coverage exercises that legacy reader and the OTLP
exporter; runtime VVV reconciliation uses the listings API adapter.

```sh
yarn workspace @artgod/indexer exec node --import tsx --test integration/orderbook-telemetry.test.ts
```

### Order mutation progress

The domain worker emits `Order mutation progress` (`component=OrdersDomain`,
`action=order_mutation_progress`) once per 60-second active window for its
configured chain. This replaces the routine `Orders upsert applied` and
`Orders source update-by-id applied` lines. Each group reports `processed`,
`changed` and `unchanged` after the transaction commits. Upsert `unchanged`
includes ignored stale/retired observations and inputs that did not change the
canonical order; it does not mean validation ran. Source updates also count the
incoming source statuses and reasons. Unknown reasons use one `other` bucket.
These counts describe processed observations, not distinct orders, validations
or the current global inventory. Validation results have their own report below.

Storage is fixed-size counters with no identifiers, arbitrary keys or event
buffers. Idle windows emit nothing, a timer reports the last active window and
graceful stop flushes any partial window. Failures and warnings remain immediate;
diagnostic sink failures cannot turn committed mutations into retries.

### Order validation demand progress

The domain worker emits `Order validation demand progress` through the ordinary
structured logger, including in desktop builds. One bounded aggregate covers a
60-second window; a timer flushes the last active window, and graceful stop
flushes remaining observations. It holds counters only, without per-order or
per-wallet arrays. `chainId` and `component = OrderValidationDemand` identify it.

- `scanned` / `claimed`: bounded DB selection and acquired order leases.
- `validated`: full per-order checks returned a result; snapshot verification or
  the DB commit may still reject it. This is not a durable-completion counter.
- `applied`: validation effects committed, including those with newer follow-up
  demand. `covered`: the captured demand completed without a follow-up.
- `resolvedUnneeded`: current-state skips, including expiry, cancellation and
  anchor changes. These can occur before RPC or at guarded completion.
- `followup`, `retried`, `released`, `lostClaims`: work retained for newer state,
  retry after failure/uncovered trigger, unused budget/shutdown claims, and results
  rejected by ownership fences respectively. Applied/follow-up counts can overlap.
- `contractReads`: logical `perOrder`, shared wallet, other reads and status
  aggregates. Logical status reads are not a count of HTTP requests; block/head
  lookups, adapter retries and provider billing are outside these counters.
- `windowMs`: wall time for rates. `batchDurationMs` sums concurrent batch
  durations and can exceed that window; `maximumBatchDurationMs` is one batch.
- `oldestSampledRequiredAt`: oldest requirement among the scanned rows in that
  window, not the global oldest pending request or its DB admission time.

`inspect:orders --counts` additionally reports pending demand's due/leased/backoff
counts, rows with failures, and global oldest requirement timestamp/age. Due work
can still be resolved without RPC after current-state eligibility is rechecked.
The default bounded inspector sample does not run these aggregate queries.
Compare these snapshots with durable completion and skip counts over a full
reconciliation cycle. Net pending-row change alone is not an admission or
validation execution counter; maker coverage, re-admission and retirement can
also change it.

### Maker scan progress

`Maker revalidation checkpoint` reports `resolved` and `deferred` separately,
with cumulative `totalResolved` / `totalDeferred`. Deferred entries own durable
per-order demand; they are not successful validations. `status=completed` means
the finite maker scan finished resolving/admitting its work. It can coexist with
pending demand. `validated` still excludes failed reads and is not durable proof
by itself. The bounded maker inspector includes `isolateOrderId` and
`deferredOrders`; the latter is cumulative across generations, not remaining work.
Inspect pending demand to establish whether delegated validation has completed.

### Order processing metrics and APM

The domain-worker composition injects the existing shared `Metrics` and `ApmPort`
into demand validation, maker/token scans, lifecycle application, fair validation
admission, continuation recovery and the queue-outbox drainer. Instrumentation is
present independently of exporter configuration. The existing build/configuration
adapters determine where signals are exported; no separate order-specific
exporter or collector is used.

Contracts and implementation:

- `indexer/src/application/orders/observability.ts` owns order operation names,
  demand outcomes and the progress observer port.
- `indexer/src/application/queue-outbox/drainer.ts` owns outbox operation names
  and its publication observer port.
- `indexer/src/application/processing-observability.ts` wraps the shared APM
  boundary and makes metric callbacks best effort. A metric failure cannot turn
  an already committed effect into a retry.
- `indexer/src/infra/observability/domain-processing-metric-contract.ts` and
  `domain-processing-metrics.ts` own metric names, labels, buckets and translation
  to the shared metrics adapter. Runtime wiring lives in
  `indexer/src/runtime/domain-worker.ts`.

The following names use the shared runtime's default `artgod_indexer_` prefix.
All series inherit `worker` and `chain_id`. Additional labels have finite values;
there are no maker, order, token, run, job, error-text or RPC-URL metric labels.
Duration and age histograms use explicit **seconds** buckets.

| Metric suffix                                                                      | Additional labels     | Meaning                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `processing_operations_total`                                                      | `operation`, `result` | Completed instrumented operations, success/failure before retry catches.                                                                                                                                                                                                 |
| `processing_duration_seconds`                                                      | `operation`, `result` | Duration of those operations. Nested stage durations overlap; do not add them together.                                                                                                                                                                                  |
| `processing_active`                                                                | `operation`           | Concurrent calls to each instrumented operation.                                                                                                                                                                                                                         |
| `order_demand_batches_total`                                                       | —                     | Nonempty bounded demand reports, including current-state skips and retries. Idle claims do not increment it.                                                                                                                                                             |
| `order_demand_orders_total`                                                        | `outcome`             | `scanned`, `claimed`, `validated`, `applied`, `covered`, `resolvedUnneeded`, `followup`, `retried`, `released`, `lostClaims`, with the same meanings and overlaps as the progress log above.                                                                             |
| `order_demand_batch_duration_seconds`                                              | —                     | Report duration, including selection and retry bookkeeping, excluding capacity wait.                                                                                                                                                                                     |
| `order_demand_sampled_age_seconds`                                                 | —                     | One observation per nonempty report: age of its oldest sampled requirement at report time. Not global oldest backlog age; repeated attempts can resample a requirement.                                                                                                  |
| `order_maker_checkpoints_total`                                                    | `end`                 | Successful atomic checkpoints by `completed`, `count_budget`, `time_budget`, `followup_generation`. Completion means the finite scan ended.                                                                                                                              |
| `order_maker_checkpoint_orders_total`                                              | `outcome`             | `resolved`, `deferred`, `validated` at committed checkpoints. Deferred means durable demand handoff; validated means returned validation results in that checkpoint, not necessarily applied current-state changes. Rolled-back checkpoints increment none of these.     |
| `order_validation_contract_reads_total`                                            | `path`, `kind`        | Demand/maker logical read accounting, including failed attempts with an established snapshot. `kind` is `perOrder`, `shared`, `other` or `statusBatches`; the last counts aggregate port calls, not individual logical reads. These are not HTTP/billing request totals. |
| `order_validation_active`, `order_validation_waiting`, `order_validation_capacity` | —                     | O(1) in-memory FIFO capacity/pressure, shared by demand, maker and token work.                                                                                                                                                                                           |
| `order_validation_wait_seconds`                                                    | `result`              | Time to `granted` capacity, including immediate grants, or `cancelled` waiting. Graceful shutdown cancellation is expected.                                                                                                                                              |
| `order_maker_recovery_total`                                                       | `outcome`             | Bounded wakeup checks: `checked`, `recovered`, `failed`. Counts can overlap; a recovered row had its replacement wakeup committed.                                                                                                                                       |
| `order_maker_receipts_cleaned_total`                                               | —                     | Completed run receipts actually removed after replay-boundary proof, through admission or periodic recovery cleanup.                                                                                                                                                     |
| `queue_outbox_publications_total`                                                  | `queue`, `status`     | Persisted `sent`, `failed_retry` and `failed_terminal` outcomes, including maker continuations and metadata publications. Sent means publication receipt persisted, not consumer completion.                                                                             |

Metrics are process-local observations, not a transactional audit ledger. An
abrupt exit can lose an observation immediately after a DB commit. A successful
poll/recovery/drain operation also does not imply every order validated or every
publication succeeded: use the durable outcome counters and child failures.
`orders.validationDemand.admit` measures the by-ID admission use case; atomic
upsert/checkpoint admissions also exist, so it is not a global admission counter.
No new DB-wide count or age scan runs on the metrics path. Use `inspect:orders`
for durable inventory, including explicit `--counts` when needed.

APM uses the same stable operation names as the operation metrics:

- `orders.validationDemand.{admit,claim,batch,snapshot,validate,verify,commit}`:
  covers background validation after broker ACK, with child phases under each
  claimed batch. Claim spans also cover idle and skip-only selection.
- `orders.maker.{admit,step,snapshot,validate,verify,checkpoint}`: covers bounded
  maker/token work, with run/step attributes for correlation to checkpoint logs.
- `orders.maker.{recover,recoverWakeup,cleanup}`: covers periodic recovery,
  individual bounded broker probes and replay-safe receipt removal.
- `orders.lifecycle.apply`: covers the lifecycle use case independently of
  validation permits and makes its failures visible before consumer retry logic.
- `queueOutbox.{drain,publish}`: covers bounded publication and sent-state writes.
- `orders.validationAdmission.wait`: a span only while contended; this uses the
  dedicated wait histogram/gauges rather than the generic operation metrics.

Validation, snapshot verification, checkpoint, publication and recovery-check
spans see errors **before** existing catches convert them into retry or handoff.
For an isolated failing maker order, the validation child fails while its parent
step can succeed by committing durable demand. No per-order validation span is
created inside a batch. Shared APM supplies the established trace/profile context.

Useful PromQL queries with the default runtime prefix:

```promql
# Demand completion and current-state retirement, kept separate from attempts.
sum by (chain_id, outcome) (
  rate(artgod_indexer_order_demand_orders_total{outcome=~"covered|resolvedUnneeded|retried|lostClaims"}[5m])
)

# Maker progress, including obligations delegated to demand validation.
sum by (chain_id, outcome) (
  rate(artgod_indexer_order_maker_checkpoint_orders_total{outcome=~"resolved|deferred"}[5m])
)

# Shared capacity pressure and p95 granted wait.
artgod_indexer_order_validation_waiting
histogram_quantile(0.95, sum by (chain_id, le) (
  rate(artgod_indexer_order_validation_wait_seconds_bucket{result="granted"}[5m])
))

# Failing phases even when a worker handles the error and retains durable work.
sum by (chain_id, operation) (
  rate(artgod_indexer_processing_operations_total{result="failure"}[5m])
)
```

Local checks exercise actual shared Prometheus serialization and a recording
`ApmPort` around real disposable SQLite workflows: rollback versus coverage,
isolated handoff versus completion, recovery, outbox retry, FIFO cancellation and
failure-neutral metric callbacks. They do not certify live Tempo/Prometheus
ingestion or rendered Grafana panels.

### Docker Compose

`docker-compose.yml` defines:

- `loki` (log store), bound to `127.0.0.1:42730`.
- `alloy` (log shipper/processor), reads the selected logs directory as read-only
  (default `./tmp/logs`) and persists file positions in `alloy-data`.
- `prometheus` (metrics scraping), host network mode for host runtime scrape.
- `tempo` (trace ingest/query), OTLP HTTP on `127.0.0.1:42732`, API on `127.0.0.1:42731`.
- `pyroscope` (profiles), bound to `127.0.0.1:42733`.
- `grafana` (UI), host network mode, bound to `127.0.0.1:42735`.

These are default ports. The local launcher uses the stable Compose project
`artgod-observability`, supports collector and metrics-target port overrides,
and updates Grafana's data-source URLs to match. See
[local infrastructure](../development/01-local-development.md#local-infrastructure)
for arguments, machine-local defaults and host-networking requirements.

`docker-compose.deploy.yml` defines the same signal stores behind its own `observability` profile, but uses deploy-specific wiring:

- `grafana` is exposed by host bind only and listens on container port `42735`.
- Prometheus scrapes `backend:42740` and indexer worker service names such as `indexer-sync-worker:42742` using `observability/prometheus/deploy-prometheus.yml`.
- Grafana datasources use compose service names from `observability/grafana/provisioning-deploy/datasources`.
- Alloy uses Docker discovery through a read-only Docker socket and keeps only containers labeled `com.artgod.observability.logs=true`.

### Log Pipeline

- Backend launcher script `scripts/backend-dev.sh` truncates and rewrites `tmp/logs/backend-api.log`.
- Frontend launcher script `scripts/frontend-dev.sh` truncates and rewrites `tmp/logs/frontend-web.log`.
- Indexer launcher script `scripts/indexer-dev.sh` truncates and rewrites one file per worker under `tmp/logs`.
- Desktop app-data logs are split by UTC day and retained through
  `DESKTOP_LOG_RETENTION_HOURS`. They also use JSON Lines: structured
  backend/indexer/trading payloads stay parseable at line start, and plain
  child-process output is wrapped before it is written.
  Start local observability with `--logs-dir` pointing to that directory so
  trading bot files such as `trading-bidding-bot-YYYY-MM-DD.log` are visible to
  Alloy through its read-only `/var/log/artgod` mount. No symlink is required.
  Known desktop runtime log files are provisioned when the app-data log
  directory is initialized and during periodic maintenance, without truncating
  existing files.

Alloy's file discovery in `observability/alloy/config.alloy` covers these paths
under the selected logs directory:

| Filename pattern                                                   | Loki `runtime` label |
| ------------------------------------------------------------------ | -------------------- |
| `backend*.log` (standalone `backend-api`, desktop `backend`)       | `backend-api`        |
| `frontend-web*.log`                                                | `frontend-web`       |
| `indexer-*.log` (workers and startup maintenance)                  | `indexer`            |
| `trading-*.log`                                                    | `trading-bot`        |
| `desktop-app*.log` (includes native/WebView lifecycle diagnostics) | `desktop-app`        |
| `desktop-supervisor*.log`                                          | `desktop-supervisor` |
| `nats*.log` (includes store preparation)                           | `nats`               |

The patterns cover both legacy undated and current daily files. Each
`loki.source.file` reader starts newly discovered files at the end, avoiding
potentially large historical imports. Records written before first discovery
are intentionally skipped. Readers resume from saved positions in `alloy-data`
for files already collected on restart. See
[Alloy file positions](https://grafana.com/docs/alloy/latest/reference/components/loki/loki.source.file/#component-behavior).

JSON parsing preserves the original `t` timestamp and extracts `level`,
`component`, and `action` as labels. Diagnostic payloads remain in the JSON
body. Native lifecycle records can be queried with:

```logql
{app="artgod",runtime="desktop-app",component="DesktopLifecycle"}
```

`yarn observability:test:logs` exercises these file families through disposable
Alloy and Loki containers, including skipped history, new output, rotation, and restart offsets;
see [local infrastructure](../development/01-local-development.md#local-infrastructure).

The shared `observability/loki/loki-config.yaml` enables Compactor retention:
`level=debug` streams keep 72 hours; `info`, `warn`, `error` and other streams
keep seven days (`168h`). Both Compose stacks already persist `/loki`, including
the Compactor's markers and filesystem delete-request store. A running Loki
instance reads this configuration on restart. Chunk deletion is asynchronous;
see [Loki retention](https://grafana.com/docs/loki/latest/operations/storage/retention/)
for policy changes and existing ingested data. Desktop file rotation is separate
from Loki retention.

For indexed investigation, use Grafana Explore or the Loki read-only
`/loki/api/v1/query_range` endpoint with explicit time bounds and a result limit.
Filter the existing component/action labels before parsing JSON. Log files remain
the fallback for periods outside ingestion or retention. Recovery decisions and
their block processing can be queried separately:

```logql
{app="artgod",component="ReorgRecovery",action=~"mismatch_retained|rollback_committed"}
```

```logql
{app="artgod",component="AutomaticSyncExecutor",action="range"} | json | kind="reorg_resync"
```

Decision fields and their meaning are defined in
[reorg handling](06-reorg-handling.md#recovery-decision-logs). Recovery IDs, hashes
and heights stay in JSON fields rather than indexed labels.

### Metrics Pipeline

- Prometheus config in `observability/prometheus/prometheus.yml` discovers the
  loopback targets in `observability/prometheus/targets.json`, preserving the
  `artgod-backend`, `artgod-indexer`, and `artgod-trading` job labels. Defaults:
    - `42740` backend-api
    - `42741` scheduler-worker
    - `42742` sync-worker
    - `42743` reorg-worker
    - `42744` domain-worker
    - `42745` offchain-ingest-worker
    - `42746` opensea-stream-worker
    - `42747` bootstrap-worker
    - `42748` dead-letter-worker
    - `42749` opensea-bootstrap-worker
    - `42750` opensea-reconcile-worker
    - `42751` opensea-reconcile-scheduler-worker
    - `42752` collection-extension-worker
    - `42753` bidding-bot
- Runtime metrics bootstrap:
    - `shared/observability/metrics/runtime.ts` initializes generic runtime metrics only when enabled.
    - `backend/src/observability/metrics.ts` initializes backend-specific metrics with the `artgod_backend_` prefix.
    - `trading/src/runtime/bot-runtime.ts` initializes bidding-bot metrics with the `artgod_trading_` prefix.
    - `shared/observability/metrics/prometheus.ts` lazily imports `prom-client`.
    - `shared/observability/metrics/server.ts` exposes `/metrics` and `/healthz`.

### Trace Pipeline

- Runtime APM bootstrap:
    - `shared/observability/apm.ts` lazily imports OpenTelemetry packages.
    - `withSpan(name, attributes, run)` is the single tracing API.
    - backend spans wrap registered API route handlers.
    - indexer spans are created around scheduler-worker actions and queue-consumer handlers.
    - exports via OTLP HTTP to `INDEXER_APM_OTLP_HTTP_URL`, or the composition-level `OBSERVABILITY_OTLP_HTTP_URL` when the indexer-specific override is omitted.

### Profile Pipeline

- Same `apm.ts` lazily imports `@pyroscope/nodejs`.
- profiler uses app name `${INDEXER_APM_SERVICE_NAMESPACE}.${worker}`.
- base tags: `service_name`, `worker`, `chain_id`.
- span profile linking mode adds dynamic labels via `wrapWithLabels`:
    - `profile_id=<spanId>`
    - `service_name`, `worker`, `chain_id`
- traces also get span attribute: `pyroscope.profile.id=<spanId>` when enabled.

## Runtime Config

Main env flags (declared in `config/settings.manifest.toml`, generated into `.env.example` and `shared/config/generated-settings-defaults.ts`, and loaded through typed config):

- `OBSERVABILITY_OTLP_HTTP_URL`
- `OBSERVABILITY_PYROSCOPE_URL`
- `INDEXER_METRICS_ENABLED`
- `INDEXER_METRICS_HOST` (default `0.0.0.0`)
- `INDEXER_METRICS_PORT_*` for each runtime
- `BACKEND_METRICS_ENABLED`
- `BACKEND_METRICS_HOST`
- `BACKEND_METRICS_PORT`
- `TRADING_METRICS_ENABLED`
- `TRADING_METRICS_HOST`
- `TRADING_METRICS_PORT_BIDDING_BOT`
- `INDEXER_APM_ENABLED`
- `INDEXER_APM_SERVICE_NAMESPACE`
- `INDEXER_APM_TRACES_ENABLED`
- `INDEXER_APM_OTLP_HTTP_URL` (optional override)
- `INDEXER_APM_PROFILES_ENABLED`
- `INDEXER_APM_PYROSCOPE_URL` (optional override)
- `INDEXER_APM_SPAN_PROFILES_ENABLED`
- `BACKEND_APM_ENABLED`
- `BACKEND_APM_SERVICE_NAMESPACE`
- `BACKEND_APM_TRACES_ENABLED`
- `BACKEND_APM_OTLP_HTTP_URL` (optional override)
- `BACKEND_APM_PROFILES_ENABLED`
- `BACKEND_APM_PYROSCOPE_URL` (optional override)
- `BACKEND_APM_SPAN_PROFILES_ENABLED`

Design notes:

- backend/indexer metrics and all APM settings target only local and deploy
  runtimes.
- trading metrics target local, deploy, and desktop. `TRADING_METRICS_HOST`
  remains local/deploy-only; installed desktop forces the child process value
  to `127.0.0.1` and exposes only enable/port settings in Admin.
- in the full local/deploy profile, exporters are optional and degrade to no-op paths when disabled.
- full-profile exporter packages are loaded lazily at runtime; missing packages do not crash observability-disabled runs.
- the desktop profile keeps backend/indexer metrics and all APM/profile modules
  out of staged resources. Its reviewed trading metrics facade admits only the
  Prometheus runtime needed by the bidding endpoint.
- Observability config accepts workspace-specific names (`INDEXER_*`, `BACKEND_*`, `TRADING_*`) and composition-level endpoint names (`OBSERVABILITY_*`) only.

## What Is Instrumented Today

### Backend API Metrics

Fastify lifecycle hooks in `backend/src/http/common/observability.ts` emit:

- `http.requests` counter by method, route, and status class
- `http.request.duration_ms` histogram for total request latency
- `http.pre_handler.duration_ms` histogram for routing, security, and pre-handler work
- `http.handler.duration_ms` histogram for HTTP adapter and use-case work
- `http.response_send.duration_ms` histogram for response serialization/send time
- `http.inflight.requests` gauge by method and route
- `http.request.errors` exception counter by method, route, and error class
- `query_cache.requests`, `query_cache.age_ms`, `query_cache.ttl_ms` for cached backend query paths that set cache debug context

These export with the `artgod_backend_` Prometheus prefix.

### Backend API Query-Cache Logs

Backend API responses that touch query-cache-aware paths emit structured logs from `backend/src/http/common/observability.ts` with:

- `component=BackendApi`
- `action=query_cache_response`
- sanitized `path`, allowlisted `queryKeys`, `queryParamCount`, and `redactedQueryParamCount`
- `ssrBackendRequestId` when the request came through frontend SSR
- query cache status, age, ttl, event count, per-request events, and the actual response headers set on the backend reply

The backend intentionally avoids logging raw URLs, query values, and unrecognized query keys for these diagnostics.

### Frontend SSR Backend API Logs

Frontend SSR backend fetches emit structured logs from `frontend/src/lib/backend-api.ts` with:

- `component=FrontendSSR`
- `action=backend_api_response` or `action=backend_api_failure`
- sanitized `path`, allowlisted `queryKeys`, `queryParamCount`, and `redactedQueryParamCount`
- request duration and `ssrBackendRequestId`
- cache debug headers observed on the backend response

The SSR request id is sent to the backend with `X-ArtGod-SSR-Backend-Request-Id`, which lets Grafana/Loki queries join frontend SSR fetch logs to backend API response logs without relying on browser-visible response headers.

### SSR Backend Cache Diagnostics

The public web frontend is SSR-rendered. During SSR, the browser does not call
the backend API directly; the SvelteKit server calls the backend and then returns
the rendered page to the browser. That means browser DevTools cannot show the
original backend API subrequest as a normal browser network entry.

The durable debugging path is:

1. Frontend SSR adds `X-ArtGod-SSR-Backend-Request-Id` to each backend fetch.
2. Backend HTTP observability logs the same id, sanitized request metadata,
   query-cache state, cache age/ttl, cache event count, and the actual query-cache
   response headers that were set on the Fastify reply.
3. Frontend SSR logs the backend response it observed, including sanitized
   request metadata and the query-cache headers returned by the backend.
4. SSR route loads forward an aggregate query-cache summary onto the page
   response via `frontend/src/lib/query-cache-response-headers.ts`.

Only the stable query-cache debug headers are forwarded from SSR page loads:

- `X-ArtGod-Query-Cache`
- `X-ArtGod-Query-Cache-Age-Ms`
- `X-ArtGod-Query-Cache-Ttl-Ms`
- `X-ArtGod-Query-Cache-Events`

When a page load performs multiple backend calls, the forwarded page response
headers represent the aggregate cache state. Mixed hit/miss/bypass state is
reported as `mixed`; event counts are summed; age uses the maximum observed age
and ttl uses the minimum observed ttl when all calls share the same cache state.
The exact per-backend-call headers remain available in Loki logs through the
`responseHeaders` field.

### HTTP Log Sanitization Registry

Backend API and frontend SSR logs both use the shared request-target sanitizer in
`shared/observability/http.ts`.

The sanitizer keeps:

- path only, never the origin
- allowlisted query parameter names
- total query parameter count
- redacted query parameter count

The sanitizer drops:

- raw URLs
- query parameter values
- query parameter names that are not in the allowlist

The allowlist is the registry that controls which query keys can appear in
Grafana logs. It is assembled in `shared/observability/http.ts` from exported
query-param constants owned by their feature modules:

- blockspace params from `shared/config/blockspace.ts`
- pagination params from `shared/config/pagination.ts`
- collection media params from `shared/extensions/index.ts`
- collection detail and trait params from `shared/types/browse.ts`
- activity params from `shared/types/activity-feed.ts`
- bidding params from `shared/types/trading.ts`
- small generic params from `HTTP_OBSERVABILITY_GENERIC_QUERY_PARAMS`

When adding a new safe query key, define it in the owning feature/domain module,
then import that exported constant into the sanitizer registry. Do not add raw
string literals directly in frontend/server call sites, and do not log values.

### Backend API Traces

Registered backend API and health handlers are wrapped in `backend.http.route` spans with:

- `http.method`
- `http.route`
- `artgod.deployment_mode`

The collection detail route adds low-cardinality request-shape attributes:

- `artgod.collection.limit`
- `artgod.collection.limit_present`
- `artgod.collection.cursor_present`
- `artgod.collection.token_status`
- `artgod.collection.owner_present`
- `artgod.collection.trait_filters_count`
- `artgod.collection.trait_ranges_count`
- `artgod.collection.media_mode_present`

The collection activity route also adds low-cardinality request-shape attributes:

- `artgod.activity.limit`
- `artgod.activity.limit_present`
- `artgod.activity.cursor_present`
- `artgod.activity.kind`
- `artgod.activity.extension_event`
- `artgod.activity.extension_event_present`
- `artgod.activity.traits_count`
- `artgod.activity.trait_ranges_count`
- `artgod.activity.token_filter_present`
- `artgod.activity.maker_filter_present`
- `artgod.activity.content_hash_filter_present`
- `artgod.activity.event_group_filter_present`
- `artgod.activity.media_mode_present`

The activity event preview route adds request-shape attributes for extension-owned preview rendering:

- `artgod.activity.id`
- `artgod.activity.render_mode`
- `artgod.activity.render_mode_present`

The activity use case and SQLite read model add child spans for the slow path:

- `backend.activity.media_state`
- `backend.activity.feed`
- `backend.activity.trait_facets`
- `backend.activity.trait_filter_presentation`
- `backend.activity.trait_summary_template`
- `backend.activity.token_includes`
- `backend.activity.event_media`
- `backend.activity.db.query_rows`
- `backend.activity.db.count`
- `backend.activity.db.prev_cursor`
- `backend.activity.db.event_media`

Collection-extension activity feed and preview paths add child spans around extension-specific work:

- `backend.extension.install_lookup`
- `backend.extension.resolve`
- `backend.extension.activity_event_feeds`
- `backend.extension.activity_event_preview.db_activity`
- `backend.extension.activity_event_preview.install_lookup`
- `backend.extension.activity_event_preview.modes`
- `backend.extension.activity_event_preview.resolve`

The collection detail use case and SQLite read model add child spans around the token-browser slow path:

- `backend.collection_detail.chain`
- `backend.collection_detail.collection`
- `backend.collection_detail.media_state`
- `backend.collection_detail.tokens`
- `backend.collection_detail.trait_facets`
- `backend.collection_detail.trait_filter_presentation`
- `backend.collection_detail.token_summary_template`
- `backend.collection_detail.token_summary_render`
- `backend.collection.db.tokens_page`
- `backend.collection.db.tokens_listing_hydration`
- `backend.collection.db.tokens_prev_cursor`
- `backend.collection.db.tokens_count`
- `backend.collection.db.trait_facets`
- `backend.collection.db.trait_range_facets`
- `backend.extension.artifacts_batch`

The trait catalog read contract adds child spans around exact minted trait counts for requested keys and optional trait scopes:

- `backend.collection_trait_catalog.chain`
- `backend.collection_trait_catalog.collection`
- `backend.collection_trait_catalog.facets`
- `backend.collection.db.trait_catalog`

Effective range facets, whether selected from extension defaults or user
customization, skip the high-cardinality value list and return only numeric range
bounds for UI range filtering.

The backend APM service name is `${BACKEND_APM_SERVICE_NAMESPACE}.api`; by default that is `artgod.backend.api`.

### Bidding Runtime Metrics

The bidding bot exports end-to-end lifecycle and pressure metrics with the
`artgod_trading_` prefix. Coverage includes bootstrap and time to ready,
dynamic job scans, refresh concurrency, marketplace actions, durable commands
from creation/claim through strategy start, inbound OpenSea event pressure,
hot-refresh queue decisions, OpenSea operation and rate-limit timing,
collection-offer syncs, bid-book updates, shutdown entry, and Node process
resources. The durable `shutdownComplete` log records the final runtime-drain
duration and result before exporter cleanup. The final log remains authoritative
because Prometheus may not scrape the last state before the exporter closes.

The dedicated `ArtGod Bidding Runtime Overview` dashboard preserves this
reading order and compares the main handoff latencies directly. Metric labels
are bounded; identifiers such as wallet, address, collection, job, order, and
token are reserved for structured logs. Complete setup, interpretation,
cardinality, fail-closed partial-snapshot behavior, and recovery are documented
in `docs/trading/03-bidding-runtime-observability.md`.

### RPC Logs and Metrics

Backend, indexer, and trading RPC adapters emit dedicated structured logs and matching
Prometheus metrics for JSON-RPC calls, endpoint attempts, retry scheduling,
rate-limit waits, circuit-open events, endpoint weight drift, and websocket
failover. Trading records the bidding viem transport separately from the
OpenSea SDK bridge lane so SDK-driven Seaport RPC calls do not disappear into
the generic bidding metrics.

The full HTTP JSON-RPC interaction map, including retry and circuit-breaker
coverage by workspace and runtime lane, is maintained in
`docs/rpc/01-http-rpc-interaction-catalog.md`.

Routine RPC attempts, successful calls, quota waits and WebSocket heads are
counted in `RPC activity progress` (`action=rpc_progress`) once per 60-second
active window per adapter lane. The report includes calls and attempts started,
succeeded and failed, retry/circuit/head counts, wait count/total/maximum, and
call/attempt duration totals and maxima in milliseconds. Duration totals can
exceed `windowMs` when calls overlap. Started and completed counts can belong to
different windows when a request crosses a boundary.

Counters have fixed size: no methods, endpoints, wallets or individual requests
are retained. Idle windows emit nothing; a timer flushes the last active window,
and graceful runtime shutdown flushes a partial window. Reports work without a
metrics exporter, including in desktop builds. Per-event metrics remain
unchanged. Failures, retries, circuit openings and connection lifecycle events
keep their immediate detail. A caller can explicitly set
`RpcObservabilityConfig.detailedLogs` to also emit routine detail for diagnosis;
normal runtime composition leaves it disabled.

Immediate RPC logs use stable fields:

- `workspace`: `backend`, `indexer`, or `trading`
- `rpcComponent`: low-cardinality adapter lane, such as `backend-rpc`,
  `primary-http-rpc`, `backfill-http-rpc`, `metadata-rpc`,
  `scheduler-ws-rpc`, `bidding-read-only-viem-rpc`, or
  `bidding-write-capable-viem-rpc`
- `protocol`: `http` or `websocket`
- `method`: RPC method or websocket watch operation
- `workClass`: `main` or `gap_repair` for allocated indexer requests, taken from
  their execution scope rather than inferred from the adapter/endpoint pool
- `endpointId`: low-cardinality configured endpoint id
- `endpointOrigin`: URL origin only; paths, query strings, credentials, and raw
  API-key-bearing URLs are not logged
- `configuredWeight` and `effectiveWeight`
- `attempt`, `durationMs`, `error`, `errorClass`, and retry delay fields where
  applicable

Deterministic contract-call failures such as missing methods, zero returned
data, and EVM reverts are normalized as `RpcDeterministicContractError`. They
are logged as failed RPC calls, but they do not schedule adapter retries, demote
the selected endpoint, or open the endpoint circuit.

RPC metrics export with the workspace runtime prefixes:

- backend: `artgod_backend_...`
- indexer: `artgod_indexer_...`
- trading: `artgod_trading_...`

The canonical RPC metrics are:

- `rpc.call` counter by `component`, `protocol`, `method`, `endpoint`,
  `result`, `error_class`, and `work_class`
- `rpc.call.duration_ms` histogram with the same labels
- `rpc.endpoint.attempt` counter by endpoint attempt result
- `rpc.endpoint.attempt.duration_ms` histogram with the same labels
- `rpc.endpoint.event` counter for lifecycle events such as `configured`,
  `attempt_started`, `attempt_succeeded`, `attempt_failed`,
  `retry_scheduled`, `connect_started`, `connected`, `head_received`,
  `connection_failed`, `reconnect_scheduled`, and `connection_stopped`
- `rpc.endpoint.configured_weight` and `rpc.endpoint.effective_weight` gauges
- `rpc.retry.attempt` counter for retry attempts scheduled after failed
  endpoint attempts; this is not a "retry succeeded" metric
- `rpc.circuit_open` counter
- `rpc.rate_limiter.wait_ms` histogram

For pipeline calls using the shared main/background allocation, endpoint-attempt
timing starts after local quota admission. Quota waits use the existing
`rpc.rate_limiter.wait_ms` observation; whole-call duration still includes them.
Local allocation deferral records no provider failure, retry or weight penalty.
Legacy per-client limiter timing in backend/trading is unchanged. Calls, attempts,
retries, circuit events and wait histograms retain the allocated `work_class`.
Unclassified requests/events use `none`, including backend/trading and WebSocket
events; endpoint-weight gauges remain independent of work class. Needed current-order
validation records `main` even when historical gap work supplied its hint.
Measure consumed RPS from endpoint attempts, including retries, rather than
logical calls. For example, across all allocated indexer workers/endpoints:

```promql
sum by (work_class) (
  rate(artgod_indexer_rpc_endpoint_attempt_total{work_class=~"main|gap_repair"}[5m])
)
```

The runtime metrics dashboard's indexer HTTP attempt panel and RPC
failure/latency/retry/wait panels group by work class. The attempt panel counts
HTTP requests per second across each selected worker/component's endpoints;
the configured rate ceilings apply per endpoint. The existing custom-gauge
and counter tables also expose allocation policy/pressure and automatic progress.

### Allocation and Automatic Sync Progress

Only the scheduler-worker's allocation owner exports `rpc.budget.*` gauges,
sampled every second from bounded in-memory transport state. No coverage query
or additional RPC request is required:

- `rpc.budget.policy`: value one, with `overall_mode` and `gap_mode` labels.
- `rpc.budget.total_rate_limit_requests_per_second` and
  `rpc.budget.gap_rate_limit_requests_per_second`: active per-endpoint ceilings.
- `rpc.budget.gap_in_flight_limit`: the active background concurrency ceiling,
  across all workers/endpoints.
- `rpc.budget.waiting_requests`, `rpc.budget.in_flight_requests` and
  `rpc.budget.oldest_wait_seconds`: split by `work_class`, summed across endpoints.

Inactive numeric ceilings are absent; use the mode gauge to distinguish unlimited
or disabled policies. A transport waiter's age starts on admission and resets
when the client rejoins after its 30-second transport timeout. Each quota-wait
observation includes the wait across those rejoins. These gauges are not durable
queue depth, oldest order requirement age, or the number of historical gaps.
Expired transport waiters/leases are excluded from snapshots.

The sync worker exports `automatic_sync.*`, split by completion `kind`
(`gap_repair` or `reorg_resync`), only after successful atomic range commits:

- `automatic_sync.ranges`, `automatic_sync.blocks` and
  `automatic_sync.collection_blocks`: committed processing counters. A shared
  N-block range for C collections counts N blocks and N\*C collection-blocks.
  Revisited blocks count again; these are not unique stored coverage totals.
- `automatic_sync.range_duration_seconds`: fetch/save duration including quota wait.
- `automatic_sync.last_completed_timestamp_seconds` and
  `automatic_sync.last_completed_block`: the last successful range per kind.

These exports reuse completion reports and do not scan the database. Failed
commits emit no success progress; telemetry failure cannot retry a committed range.
Reliable durable backlog ages, realtime coverage lag, overdue canonical-check
gauges and newer-gap check ages remain separate follow-up work for automatic
allocation qualification; see `BKL-071` in the unified backlog.

### RPC Coordination Health

Each metrics-enabled RPC budget client exports transport health on its existing
runtime metrics endpoint. Samples run every five seconds on its existing NATS
connection, independently of configured Ethereum RPC allowances:

- `rpc.budget.round_trip_seconds`, with `target=broker|coordinator` and
  `result=success|timeout|unavailable|error`. Broker samples use native PING/PONG;
  coordinator samples use a Core NATS request/reply whose handler bypasses
  permission allocation. Both include local event-loop/transport delay; neither
  includes intentional quota waiting. Durations use a monotonic clock and buckets
  from 100 microseconds through five seconds.
- `rpc.budget.probes`: completed samples by target/result.
- `rpc.budget.last_probe_success_timestamp_seconds`: last successful sample
  per target. A stale timestamp matters even after failures leave a rolling window.
- `rpc.budget.transport_events`, with `work_class` and `event`: permission
  grants, 30-second permission-wait timeouts, missing owners, main fallback and
  other transport request errors. A wait timeout can be normal at low configured
  rates; it does not alone establish broker overload.

Every target allows only one pending sample and reports its one-second deadline
once. A native PING that remains unresolved occupies that slot until it settles,
so an outage cannot accumulate PING promises. Failed samples emit no successful
timestamp; shutdown cancels sampling without waiting for a stuck probe. Metrics
are optional and their failures cannot change permission or RPC execution.

The Runtime Metrics dashboard's Indexer RPC section shows coordination p95,
problems in the last five minutes and time since each target last replied.
For example, quota-independent p95 uses:

```promql
histogram_quantile(0.95,
  sum by (le, worker, target) (
    rate(artgod_indexer_rpc_budget_round_trip_seconds_bucket{result="success"}[5m])
  )
)
```

High quota wait with healthy probe latency indicates allowance pressure. Rising
broker latency/failures suggests broker, connection or local process scheduling
pressure. A healthy broker probe with slower coordinator replies points toward
the owner path. Compare these with existing Node process CPU/event-loop metrics;
probe latency alone cannot attribute a delay exclusively to NATS. The samples
cover budget connections, not all broker clients or sustained maximum-throughput
qualification. Broker-wide server counters/profiling remain separate work.

### RPC Interpretation

RPC timeout labels are normalized to `RpcRequestTimeoutError` across viem-backed
and custom fetch-backed paths so timeout dashboards do not split by provider
implementation detail.

The canonical metrics above are the only RPC metric model. Do not add parallel
RPC counters or histograms with overlapping semantics; extend the shared RPC
observer vocabulary instead.

Cache (`indexer/src/infra/cache/memory.ts`):

- `cache.hit`, `cache.miss`, `cache.set`, `cache.eviction` counters
- `cache.entries` gauge

Metadata fetch/resolve:

- `metadata.resolve.latency` histogram
- `metadata.resolve.failure` counter
- `metadata.fetch.latency` histogram
- `metadata.fetch.success`, `metadata.fetch.failure` counters

### Traces

Scheduler-worker spans in `indexer/src/application/scheduler-worker.ts`:

- `scheduler-worker.bootstrap.realtime`
- `scheduler-worker.head.poll`
- `scheduler-worker.head.ws`

Queue consumer spans via `runWorker` in `indexer/src/application/worker-runner.ts`:

- `worker.realtimeSync.consume`
- `worker.backfillSync.consume`
- `worker.reorgCheck.consume`
- `worker.bootstrap.consume`
- `worker.ordersDomain.consume`
- `worker.ordersUpdateByMaker.consume`
- `worker.ordersUpdateById.consume`
- `worker.ordersUpsert.consume`
- `worker.metadataDomain.consume`
- `worker.metadataRefresh.consume`
- `worker.metadataStats.consume`
- `worker.activityDomain.consume`
- `worker.collectionExtension.consume`
- `worker.offchainIngest.consume`
- `worker.openseaBootstrap.consume`
- `worker.openseaReconcile.consume`
- `worker.deadLetter.consume`

OpenSea stream publish path has explicit span:

- `worker.openseaStream.publish`

The OpenSea reconcile scheduler currently runs on a timer loop and logs directly rather than through `runWorker`.

## Grafana Provisioning

Provisioned datasources:

- Loki: `observability/grafana/provisioning/datasources/loki.yaml`
- Prometheus: `observability/grafana/provisioning/datasources/prometheus.yaml`
- Tempo: `observability/grafana/provisioning/datasources/tempo.yaml`
- Pyroscope: `observability/grafana/provisioning/datasources/pyroscope.yaml`

Provisioned dashboards:

- `observability/grafana/provisioning/dashboards/runtime-metrics-overview.json`
- `observability/grafana/provisioning/dashboards/bidding-runtime-overview.json`

Use `yarn observability:up` for local startup so Grafana provisioning
permissions are normalized before Docker mounts the dashboard and datasource
files. Use `yarn observability:stop` to stop the local observability containers,
and `yarn observability:down` to remove only those service containers. Use
`yarn observability:fix-permissions` before raw compose commands.

The runtime metrics dashboard has separate RPC sections for indexer, backend,
and trading workspaces. Each section shows call rate by result, endpoint failure
counts, endpoint failure percentage, call latency p95, retry-attempt counts,
effective endpoint weight, endpoint failures by error class, circuit-open
counts, and rate-limit wait p95. The indexer section also includes
websocket endpoint events because websocket failover is currently indexer-owned.

The bidding runtime dashboard is generated from
`scripts/observability/generate-bidding-runtime-dashboard.ts`. Run
`yarn observability:bidding-dashboard:generate` after an intentional dashboard
or metric-contract change and
`yarn observability:bidding-dashboard:check` to reject drift. The generator also
rejects unknown bidding metrics and high-cardinality identity labels in its
queries.

Current Tempo `tracesToProfiles` mapping is:

- `service.name -> service_name`
- `worker -> worker`
- `chainId -> chain_id`
- `profileTypeId = wall:cpu:nanoseconds:wall:nanoseconds`

The profile type is intentionally `wall:cpu...` for Node workers, not `process_cpu...`.
`profile_id` mapping is intentionally omitted right now because strict profile-id selectors produced empty jumps during validation.

## Operational Insights and Pitfalls

### Logs

- If logs do not appear in Grafana Explore, verify `scripts/backend-dev.sh`, `scripts/frontend-dev.sh`, `scripts/indexer-dev.sh`, and/or the desktop supervisor are writing into `tmp/logs` and Alloy is mounted to that same host path.
- After triggering a frontend SSR page that calls the backend API, run `./scripts/check-observability-log-ingestion.sh` to verify Loki has both frontend SSR backend-fetch logs and backend API query-cache logs.
- Use `ssrBackendRequestId` in Loki to correlate `FrontendSSR/backend_api_response` entries with `BackendApi/query_cache_response` entries for the same backend call.
- Browser response headers on an SSR-rendered page show the aggregate query-cache summary forwarded by the SSR route load. Exact backend subrequest headers are recorded in the backend and frontend SSR Loki log payloads.
- Because worker logs are truncated on worker start, tail behavior is easiest to reason about when observability stack is already running before worker startup.

### Metrics

- `up{job="artgod-backend"}` should show the backend API scrape target when `BACKEND_METRICS_ENABLED=true`.
- `up{job="artgod-indexer"}` should show runtimes as healthy once workers are up and `INDEXER_METRICS_ENABLED=true`.
- `up{job="artgod-trading",runtime="bidding-bot"}` should be `1` while a
  metrics-enabled bidding bot is running. Installed desktop requires saving the
  Admin setting and restarting that bot process first.
- if `/metrics` works locally but Prometheus is empty, check host/container networking and host firewall policy (especially custom Docker/DOCKER-USER rules).
- `INDEXER_METRICS_HOST=0.0.0.0` is required for host-based scraping setups used here.

### Pyroscope and Explore

- Pyroscope Explore requires the correct profile type selected; label selector alone is insufficient.
- for Node workers, using `process_cpu:*` can appear empty; use `wall:cpu:*`.
- service labels can differ between Drilldown and Explore expectations if selector/profile type do not match active series.

### Dashboard Query Gotcha

- The "All Custom Counter Rates (5m)" panel requires aggregation preserving a unique label set.
- avoid queries that collapse different metrics into identical labels; keep `metric` in the group-by.

## Current Trace-to-Profile Linking Status

What works now:

- Traces and profiles are both collected per runtime.
- Tempo "Related Profiles" can jump by stable labels (`service_name`, `worker`, `chain_id`).
- spans include `pyroscope.profile.id` when span profile linking is enabled.

What is still missing for complete linking:

- true span-level guaranteed jump (trace span -> exact profile slice keyed by `profile_id`) is not fully reliable yet.
- even though `pyroscope.profile.id` is emitted on spans and `wrapWithLabels` is used, `profile_id` is not yet consistently queryable/indexed as a first-class label in Pyroscope series for this runtime path.
- result: profile navigation is currently best-effort at service/worker/chain granularity, not strict one-span isolation.

## Current Limits and Future Direction

To reach full trace-profile correlation:

- validate and enforce `profile_id` presence as an indexed/queryable label in
  stored Pyroscope series for Node runtime profiles;
- once confirmed, re-enable strict `profile_id` mapping in Tempo
  `tracesToProfiles` tags, which is currently omitted to avoid no-result jumps;
- add targeted integration checks for the span attribute, matching profile
  series, and non-empty Grafana Related Profiles result.

### Retained Exact-Linking Design

The required identity chain is exact: the span carries
`pyroscope.profile.id=<spanId>`, the corresponding Pyroscope series carries
`profile_id=<spanId>`, and Tempo maps the former to the latter. The current
Node SDK's `wrapWithLabels` data is encoded on profile samples, while the ingest
request's series identity is built from application-level tags. That mismatch,
not the Tempo attribute itself, is the unresolved boundary.

The retained implementation direction is an opt-in SDK or narrowly maintained
fork feature for wall profiles:

1. During flush, group samples by an allowed profile-id sample label.
2. Export each bounded group as a derived profile with per-export series tags.
3. Optionally retain the aggregate service profile for broad exploration.
4. Leave heap profiles aggregate-only.

The feature must be cheap when disabled and enforce a hex-only identifier
policy, a maximum number of derived series per flush, and explicit cap/drop logs
and metrics. Stable service, worker, and chain labels stay low-cardinality; no
secrets, wallet data, RPC credentials, raw URLs, or query values may enter any
profile label.

End-to-end acceptance requires all of the following for the same span and time
window:

- Pyroscope label discovery includes `profile_id`;
- a series query returns the matching value;
- a stacktrace query scoped to that value returns samples;
- Grafana Related Profiles opens a non-empty result;
- aggregate service exploration still works;
- disabled mode remains behaviorally and operationally unchanged.

Cardinality, upload overhead, and dependency-fork drift remain the main risks.
Implementation must explicitly decide whether to keep aggregate uploads, the
per-flush cap, which span classes are eligible, and which runtimes enter the
first rollout.

The read-only JetStream inspector reports stored-message counts and first/last
message timestamps, but the runtime does not yet apply automatic admission
control from those signals. Profile correlation work must preserve the current
low-cardinality service/worker/chain labels and must not put secrets, wallet
data, RPC credentials, raw URLs, or query values into telemetry.

## Quick Verification Checklist

- Run focused unit tests for SSR/backend cache diagnostics:
    - `yarn workspace @artgod/shared test observability/http.test.ts`
    - `yarn workspace @artgod/backend test src/http/common/observability.test.ts src/utils/query-cache-debug.test.ts`
    - `yarn workspace @artgod/frontend test src/lib/backend-api.test.ts src/lib/backend-api-browser.test.ts src/lib/query-cache-response-headers.test.ts src/lib/blockspace-page-load.test.ts`
    - These tests are part of their normal workspace test suites; the commands above are just the focused subset for this observability path.
- Start stack:
    - `yarn observability:up`
- Start runtimes with file logs:
    - `./scripts/backend-dev.sh`
    - `./scripts/frontend-dev.sh`
    - `./scripts/indexer-dev.sh`
- Check Loki ingestion for SSR/backend cache diagnostics:
    - `./scripts/check-observability-log-ingestion.sh`
- Check metrics endpoint:
    - `curl http://127.0.0.1:42740/metrics`
    - `curl http://127.0.0.1:42742/metrics`
    - `curl http://127.0.0.1:42752/metrics`
    - `curl http://127.0.0.1:42753/metrics`
- Check Grafana:
    - logs in Loki Explore
    - `up{job="artgod-backend"}` in Prometheus Explore
    - `up{job="artgod-indexer"}` in Prometheus Explore
    - `up{job="artgod-trading"}` in Prometheus Explore
    - traces visible in Tempo
    - profiles visible in Pyroscope with `wall:cpu` profile type
