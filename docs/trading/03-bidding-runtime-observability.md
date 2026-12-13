# Bidding Runtime Observability

This document is the operator reference for the local bidding metrics endpoint
and the provisioned `ArtGod Bidding Runtime Overview` Grafana dashboard. The
bidding runtime and its safety boundaries remain documented in
`docs/trading/01-bidding-runtime-and-jobs.md`.

## Public-Alpha Scope and Safety

Bidding metrics are an opt-in diagnostic surface. They are disabled by default
and do not change bidding decisions, wallet authorization, or OpenSea request
policy.

For installed desktop builds:

- Admin exposes only the `bidding metrics endpoint` toggle and the
  `bidding metrics TCP port`.
- Rust always binds the endpoint to numeric IPv4 loopback `127.0.0.1`; the host
  is not editable in Admin, and a persisted non-loopback value is overwritten
  before the bot starts.
- The endpoint serves `GET /healthz` and `GET /metrics` only on this computer.
- A bind or metrics-initialization failure does not block the fund-sensitive
  bidding runtime. The bot logs an actionable warning and continues without
  metrics for that process.

The production desktop exception is narrow. Backend and indexer metrics, and
all tracing and profiling exporters, remain disabled in production desktop
artifacts. Only the trading metrics facade may reach the reviewed Prometheus
runtime; the desktop build rejects bypasses into the full metrics barrel or APM
implementations.

The [local desktop build](../desktop/01-tauri-build-and-runtime.md#local-desktop-build-contract)
includes existing backend/indexer exporters separately. Bidding metrics follow
the same enable, port and loopback rules described here.

Local and deploy runtime profiles still use the typed env settings
`TRADING_METRICS_ENABLED`, `TRADING_METRICS_HOST`, and
`TRADING_METRICS_PORT_BIDDING_BOT`. The native loopback override applies to the
installed desktop composition, not those separately operated profiles.

## Enable Metrics in Desktop Admin

The complete desktop journey is:

1. Open Admin `config`, select the `advanced` view, and find
   `Trading Observability`.
2. Turn on `bidding metrics endpoint`.
3. Keep `bidding metrics TCP port` at `42753` unless another local process owns
   that port. The value is one local TCP port and must be a whole number from
   `1` through `65535`.
4. Save the configuration.
5. Ensure ArtGod infrastructure is running, then finish the normal wallet
   assignment and collection/cap selection.
6. If the bidding bot is already running, stop it. A bot process reads this
   setting only at start, so saving does not retrofit an endpoint into the
   active process.
7. Start the bot and complete the normal native unlock and bidding-authorization
   review. Metrics become available while that new process is running.

An invalid port highlights the setting, shows the exact recovery message in its
warning tip, and disables `save`. If a valid port is already occupied, the bot
continues bidding without the endpoint. Free the port and restart the bidding
bot to retry. Disabling the toggle and restarting the bot removes the optional
listener.

The default Prometheus target is `127.0.0.1:42753`. If an operator chooses a
different port in Admin, match it when starting or updating the collector:

```sh
yarn observability:up --metrics-port bidding-bot=42754
```

Save `ARTGOD_OBSERVABILITY_METRICS_PORTS=bidding-bot=42754` in the ignored
`.env.observability` file to keep that target for later starts. See
[local infrastructure](../development/01-local-development.md#local-infrastructure)
for collector port overrides, desktop logs and the separate Compose project.

## Start the Local Dashboard

The repository-owned observability stack supplies Prometheus and Grafana:

```sh
yarn observability:up
```

Then verify the path in order:

1. Open `http://127.0.0.1:42753/healthz`; it should return `ok` while the
   metrics-enabled bot is running.
2. Open `http://127.0.0.1:42753/metrics`; it should include
   `artgod_trading_bidding_...` series.
3. In Prometheus, query
   `up{job="artgod-trading",runtime="bidding-bot"}` and require a value of
   `1`.
4. Open Grafana at `http://127.0.0.1:42735` and select
   `ArtGod Bidding Runtime Overview`.
5. Use the `worker` and `chain_id` dashboard selectors when more than one
   series is present.

Use `yarn observability:stop` to stop the local observability containers and
`yarn observability:down` to remove only those service containers. These
commands do not stop the ArtGod desktop runtime or bidding bot.

## Reading the Dashboard

The dashboard starts with unfinished work and collector health, then durable
backlog, market-data/display freshness, and bidding decisions. Historical
latency, throughput, capacity, and process-resource panels follow.

### Current Work and Progress

`Current Scan Progress` shows active status, the scan's captured inventory, and
settled jobs. Settled means the refresh finished, failed, or was discarded on
Stop; it is not a count of successful bids. The counts reset at each scan start.
The scan-age panel separates elapsed scan time, time without settled-job
progress, and time since the last fully successful scan.

Active stages cover startup phases, balance and market reads, own-order
recovery, job preparation, durable commands, placement/cancellation, full offer
fetches, and bid-book publication. Stages may nest; their summed count is not a
distinct-job count. OpenSea in-flight counts and oldest-call age additionally
split calls by lane, operation, and request priority, after local rate-limit
admission. Use rate-limit queue metrics for work waiting before an API call.

The exporter publishes start/progress/success timestamps in seconds. PromQL
computes age with `time()` so an unfinished await remains visible without new
events. A zero timestamp means no active work or no successful observation;
age queries omit it. Failed completion advances progress but not last success.
Stage progress means a start or finish, not every page or internal substep;
inspect child stages and OpenSea calls during long operations. Inactive stages
retain their last-progress/success history and do not raise no-progress warnings.

`Work With No Progress` shows active scans without settled-job progress and
active stages without start/finish progress for more than 10 minutes. The
generated Prometheus warning rules require this condition for another 2
minutes. These conservative inspection thresholds are owned by
`BIDDING_PROGRESS_WARNING` in the dashboard generator; change that owner and
regenerate to tune them. A warning is not proof of a deadlock: a long crawl or
admitted marketplace request can be legitimate. These rules do not retry,
cancel, or time out work. They appear in Prometheus's alert state; external
notification delivery requires separately configured routing and is not
provided by this change.

### Collector Health and Sampled State

Health sampling starts before snapshot/price/command bootstrap and runs
independently of command processing. Each pass reads command backlog, snapshot
freshness, publication health, and job positions through their owners. A single
non-overlapping loop waits `BIDDING_RUNTIME_HEARTBEAT_INTERVAL_MS` after a pass finishes;
the effective cadence is exported as `health_poll_ms`. Reads are not performed
inside scrape callbacks. This is enabled only when runtime metrics are enabled.

`Latest Health Sample Succeeded` distinguishes a successful owner read (1), a
failed read (0), and no observation yet (absent). After failure, the last good
counts/timestamps remain; check their last-success age before interpreting them
as current. A held sampler can leave the previous success flag at 1 while its
last-success age grows. Collector success, scrape availability, and bidding
progress are three separate signals. Missing data must not be interpreted as
healthy zero activity.

`Durable Command Backlog` counts pending, retryable, processing, and terminal
failure rows, excluding completed history. Stale processing is the reclaimable
subset under the same claim-timeout policy as admission. Oldest pending age
covers pending and retryable commands before claim, not processing work.

`Market Data Freshness` classifies watched collections using the actual adaptive
TTL: fresh, stale, or missing complete data. Backoff overlaps these categories;
it is not an additional mutually exclusive state. Oldest-complete age excludes
missing collections, which remain visible in the missing count. Base/maximum
TTL and the fetch-duration multiplier are shown separately with their units.

Bid-book publication is independent of fetching. Missing means this process
has not observed a successful publication for a watched collection; it is not
proof that no older persisted display data exists. Lagging means newer complete
market data has been requested but not successfully published. These counts
can overlap. Publication age and published-market-data age have separate
timestamps; failed or skipped writes update neither. A missing local collection
skips publication and retains missing/lagging health; it reports `skipped`, not
`success` or `failure`, in projection result metrics. Successfully publishing an
empty snapshot still counts as success because the empty bid book was persisted.
Removed collections leave the sampled scope. Check collector health for all these
last-sampled aggregates.

### Decisions, Positions, and Effects

Decision counters record strategy intent before effects: placing, renewing,
adjusting up/down, maintaining winning/capped offers, reusing an existing target
offer, or skipping/cancelling at an effective zero ceiling. They are split by
target type and dry-run state. A maintain decision may also cancel redundant
offers; a place decision may fail. Neither is silently counted as a successful
marketplace placement.

The separate marketplace-action outcomes retain successful/failed placement
and cancellation attempts and dry-run mode. A successful dry-run is simulated.
A failed action can include local tracking failure after an external effect;
do not infer that the provider definitely did nothing, or automatically retry.

`OpenSea Policy Deferrals` (`bidding_policy_deferrals_total`, labelled by
bounded `outcome` and `target_type`) records strategy and command deferrals
caused by OpenSea orderbook rules (`repost_cooldown`, `rate_limited`,
`credits_exhausted`, `active_offer_cap`, `duration_too_soon`,
`onchain_cancel_required`). `Explicit Onchain Cancel Outcomes`
(`bidding_onchain_cancels_total`, labelled by bounded `outcome`: `cancelled`,
`already_inactive`, `dry_run`, `disabled`, `gas_cap_exceeded`, `failed`) tracks
direct Seaport 1.6 onchain cancel fallbacks triggered by explicit user
pause/archive commands inside OpenSea's 5-minute recent-order window.

`Bidding Strategy Safeguards` (`bidding_strategy_safeguards_total`, labelled by
`safeguard` and `target_type`) records OpenSea compliance behaviors that do not
produce a new failure: anti-bait downward holds (`anti_bait_hold`), dead-zone
ceiling draws (`dead_zone_draw`), natural-expiry ERC-721 renewals
(`erc721_natural_renewal`), `ORDER_ALREADY_EXISTS` adoptions
(`adopt_existing_order`), and deferred `< 5m` offchain cancels
(`strategy_cancel_deferred_offchain`, `explicit_cancel_opted_out_deferred`).
`OpenSea Errors by Category` (`bidding_opensea_errors_total`, labelled by
`lane`, `operation`, and bounded `category`) isolates orderbook-rule rejections
and unmapped `unknown` errors (paired with bounded `openSeaErrorCodes` arrays in
structured logs). `Effective Offer Duration`
(`bidding_offer_duration_effective_seconds`, labelled by `order_type`) and
`Offer Duration Sync and Adjustments` (`bidding_offer_duration_events_total`,
labelled by `order_type` and `outcome`) track startup/hourly `duration_limits`
sync health and reactive `TOO_SOON`/`TOO_DISTANT` self-healing. Prometheus alert
rules in `observability/prometheus/bidding-runtime-alerts.json` additionally
warn on failed/gas-capped explicit onchain cancels, sustained wallet policy
deferrals, and repeated unmapped or duration/outbid rule rejections.

Job positions and constraints describe last-known bot-owned observations for
currently scheduled jobs, including unobserved positions. They may have been
restored from persistence or become stale, so they do not independently prove
current leadership. One job can have multiple constraints. All counters are
process-lifetime observations, not durable audit totals across restarts.

### Runtime Health, Capacity, and Dynamic Scans

After current health, inspect runtime state, time to ready, bootstrap phase duration,
process-lifetime failures, active pressure, and the critical-path comparison.
The capacity panels place live concurrency, queue caps, and cadences beside
current job counts. Startup phase duration is the current bot process's
lifetime average for each completed phase, not a rate-window percentile. A
startup failure can close the optional endpoint before Prometheus scrapes it,
so the structured startup log remains authoritative for failed bootstrap.
Time to ready starts on entering `startBiddingRuntime`, after secret intake,
configuration, policy agreement, and metrics initialization. It is runtime
bootstrap time, not the full process-start interval.

The process-lifetime failure panel uses raw counters rather than rates. That
keeps a first or singleton failure visible even if it happened before the first
Prometheus baseline scrape. These totals reset with the bidding bot process.
Scan and reconciliation failures include both operational `failure` and
`completed_with_failures`, with separate result legends. The latter means the
pass completed with failed job/command work, not an infrastructure exception.
Command failures in this panel count failed processing attempts, including
attempts scheduled for retry.

Long-operation and event-age histograms cover sub-second observations through
24 hours. `Measurements Beyond Histogram Range` shows the percentage of
completed observations above each measurement's largest finite bucket, per bot
and chain, with the measurement unit and boundary in its legend. Only positive
overflow appears. A percentile outside its recorded range is omitted from the
p95 charts, so it cannot appear as a misleading fixed latency. Compare a missing
p95 with this overflow panel before treating it as an idle runtime. A hung
operation has not completed a duration observation; use current progress,
in-flight ages, active pressure, and logs to inspect work that is still running.

This guard is needed because classic Prometheus histograms otherwise return the
highest finite boundary when the requested quantile falls in the infinite
bucket. See [Prometheus histogram quantiles](https://prometheus.io/docs/prometheus/latest/querying/functions/#histogram_quantile).

`Job Scan Duration p95` measures a complete dynamic scan of the current job
inventory. `Jobs Found in Latest Scan` shows its size. Scan results distinguish
a fully successful pass, a pass that completed with one or more job failures,
an operational failure, and a scan stopped during shutdown. Rising scan time
with a stable job count points to slower per-job work; rising scan size and
refresh pressure points to inventory growth or insufficient configured concurrency.

### Commands to Strategy

Three timings separate durable command backlog from strategy contention:

- `Command Queue Wait p95`: command creation to claim.
- `Command Claimed to Strategy Start p95`: claim to the actual start of that
  job's strategy work.
- `Command Created to Strategy Start p95`: the complete creation-to-strategy
  interval.

High queue wait with low claimed-to-strategy time indicates polling, batch, or
durable backlog pressure. Low queue wait with high claimed-to-strategy time
indicates contention after claim, such as job refresh concurrency or other
admitted work. Compare both with command attempt duration, reconciliation
pass duration, batch size, and commands in flight before changing a cadence.

`Command Processing Attempts` and `Command Attempt Duration p95` describe one
processing attempt, not the final outcome of a unique durable command. The
`bidding_command_attempts_total` counter records two failures and one success
when one command fails twice before succeeding. Both retryable and terminal
attempt failures use the failure result. `Durable Command Outcomes` separately
counts completion, retry scheduling, terminal failure, and stale-claim recovery
only after the corresponding repository operation succeeds. A single command
can contribute several transitions. Structured logs and SQLite retain the
per-command detail; the metric does not replace that history.

### Job Refreshes and Marketplace Actions

Refresh request outcomes show whether a refresh was admitted or coalesced behind
work for the same job. Shutdown rejects new background refreshes. Queue wait,
duration, and active/waiting/pending gauges expose concurrency pressure without
identifying a job. Marketplace action rate and duration are split by bounded
action, target type, result, and dry-run state.

### Inbound Marketplace Pressure

Inbound event rate, event age, dispatch duration, and active dispatches show
whether OpenSea events arrive late or occupy the process for too long. The
hot-refresh panels then show bounded broad/item lanes, pending events and
signals, active and known lanes, queue wait, pass duration, and events/signals
coalesced into each pass.

Hot-refresh pass concurrency uses `BIDDING_MAX_CONCURRENT_JOBS`. For either
lane kind, let `M` be that kind's configured maximum pending signatures and
let `C` be `BIDDING_MAX_CONCURRENT_JOBS`; known lane identity is bounded by
`2 * M + C` across retained cooldowns, pending work, and active passes. The
cooldown registry retains at most `M` recently completed identities. Under a
sustained unique-identity flood, retaining a newer cooldown forgets the oldest
one, so that oldest identity may run before its prior cooldown would have
expired. This deliberate pressure trade-off keeps memory bounded while the
active-pass and pending-signature limits continue to cap expensive work.

Sustained pending or known-lane growth while active work stays flat means
inbound pressure is accumulating. Coalesced outcomes are expected under repeat
traffic. Dropped or evicted outcomes mean a configured pending-signal cap was
reached; use the event rate, pass duration, process CPU, and event-loop delay to
decide whether the source is a short burst or resource monopolization.

### OpenSea Work and Local Rate Limits

OpenSea operation duration measures the API/SDK call itself. Local rate-limit
wait and queue depth are separate, so provider latency is not confused with
ArtGod's own rate limiter. The panels split operations, retries, and waits by
the bounded OpenSea lane, operation, request priority, and result.

An expected OpenSea absence, such as no best offer or an order that is already
missing, is a normal business result. It is not counted as a provider failure
or retry. Malformed stream payloads are counted as normalization failures and
kept out of the bidding pipeline.

High rate-limit wait with ordinary operation duration points to local request
pressure. High operation duration with little rate-limit wait points to the
OpenSea or network path. Command-priority and background work remain visible as
separate priority series.

### Marketplace Offer Sync and Bid-Book Updates

Offer-sync panels report request decisions, duration, page and offer counts,
in-flight/pending work, and aggregate watched collections. Finished syncs are
split into `complete`, `partial`, and `error`.

A response that OpenSea marks incomplete, or whose cursor repeats, fails
closed and is recorded as `partial`. A page request that exhausts retries is
recorded as `error` while preserving the completed page and offer counts. In
both cases the result is not stored or published as a fresh authoritative
snapshot, cannot replace the previous complete snapshot, and cannot trigger a
bid-book update. The collection enters the existing refresh-failure backoff
and retries later. This keeps an interrupted pagination walk from being
mistaken for a complete market view.

Bid-book update panels show request decisions, queue wait for every pass,
duration, rows written, and active/pending reruns. Queue wait includes both
immediate and coalesced work. Compare these with offer-sync completion and size
to separate marketplace fetch cost from local bid-book update cost.

### Shutdown and Process Resources

Shutdown first closes background bidder, durable-command, and failed-cancellation
remediation admission. It discards coalesced bidder reruns. Background work waiting
on concurrency or a job lock rechecks admission before strategy execution and is
discarded. Remediation cancels future polls and rechecks admission after reading
a batch and between records. An already-admitted record may finish recovery and
cancellation under the existing retry policy; the remainder of its batch cannot
start. Shutdown finishes admitted commands, including their required strategy work,
before removing stream subscriptions and draining captured callbacks.
Active event batches and job refreshes settle before active offer syncs, and
active offer syncs settle before active bid-book writes. Work that is still
queued or coalesced in background stages is discarded when that stage closes
admission. Already-executing strategy work may finish its placement or cancellation.
The shared OpenSea stream disconnects only after those ordered drain
attempts finish. This prevents a durable command from being acknowledged while
its strategy work is abandoned without making shutdown wait for superseded
background signals.

Runtime state changes to `shutting_down` and remains the last pull-based state;
there is no reliable final sample after the exporter exits. The final duration,
result, error count, and primary error are instead written to the structured
`shutdownComplete` log, which is authoritative for shutdown completion.

Process uptime, resident memory, CPU usage, and p99 event-loop delay provide the
resource context for every queue and latency panel. Metrics reset when the bot
process restarts, so compare a pressure event with the dashboard time range and
uptime before treating a counter reset as recovery.

## Metric Identity and Cardinality

Bidding-specific metrics use the `artgod_trading_` prefix and the shared
`worker=bidding-bot` and `chain_id` labels. Runtime labels are bounded enums or
aggregate values such as action, command kind, event type/scope, lane,
operation, priority, result, target type, and trigger.
The additional stage, status, component, decision, position, and constraint
labels also use owner-defined finite vocabulary; timestamps are sample values,
never labels.

Metrics and dashboard queries intentionally do not label or group by wallet,
address, collection id/slug, job id, order id/hash, or token id. Those values
would create unbounded Prometheus series and expose user-specific identities in
an aggregate diagnostic surface. Use structured bidding logs for a specific
job, collection, token, order, or failure, then return to metrics to determine
whether it is isolated or system-wide.

The dashboard generator rejects unknown bidding metric names, queries that use
the forbidden high-cardinality labels above (including negative matchers), and
legends that omit worker or chain identity under multi-value selectors.

## Dashboard Generation and Drift Check

The editable source is
`scripts/observability/generate-bidding-runtime-dashboard.ts`. It owns the
PromQL, layout, panel text, allowed metric vocabulary, and cardinality check.
The generated Grafana artifact is
`observability/grafana/provisioning/dashboards/bidding-runtime-overview.json`.
The same generator owns
`observability/prometheus/bidding-runtime-alerts.json`, mounted by both existing
Compose profiles. The generate/check commands cover both artifacts. Reload or
restart an already running Prometheus through the established workflow after
updating rule files; generating files does not modify a running stack.
When first adopting the added rule-file mount, rerun `yarn observability:up`
to apply the Compose change; a container restart alone does not add a mount.

Regenerate after an intentional metric or dashboard change:

```sh
yarn observability:bidding-dashboard:generate
```

Verify that the committed dashboard is current without writing it:

```sh
yarn observability:bidding-dashboard:check
```

Run the dashboard vocabulary checks and the pinned Prometheus query tests:

```sh
yarn observability:bidding-dashboard:test
yarn observability:bidding-dashboard:test-promql <promtool-path> <project-artifact-directory>
```

Use `promtool` from the Prometheus version pinned in `docker-compose.yml`.
The query test requires both arguments, saves its synthetic scrape fixture in
the chosen project directory, evaluates every generated query, and verifies
30-minute, multi-hour, and overflowing observations with independent chain
selectors. Populated scrapes from the real metrics adapter/exporter verify
failed batches, held-operation ages, collector failure/recovery, queue and
freshness aggregates, decision/effect separation, zero-timestamp handling,
chain isolation, and warning timing. It needs no live bot, marketplace,
database, Docker access, or rendered dashboard. Use already provisioned tools;
an unavailable tool is a reported verification gap, not permission to download
or bootstrap a replacement stack.

Rendered Grafana QA is a separate final step. Inspect the generated dashboard
in the existing stack with healthy, stalled, failed-sampling, recovered, and
empty states; verify selectors, legends, units, reading order, and no-data
behavior. Passing query tests is not evidence that this visual inspection has
been completed.

Do not hand-edit the generated JSON. Update the generator and metric owner
contracts together, regenerate, and review the resulting PromQL and panel
reading order.

## Recovery Checklist

If every bidding panel is empty:

1. Confirm the Admin toggle was saved and the bidding bot was restarted after
   the save.
2. Check `/healthz`, then `/metrics`, then the Prometheus `up` query in that
   order.
3. Read the `trading-bidding-bot` log. A metrics-endpoint warning means the bot
   deliberately continued without metrics; free the configured port and
   restart it. If the Admin port was intentionally changed, also update and
   restart Prometheus as described above.
4. If the endpoint works but Prometheus is down, confirm the repository
   observability stack is running and that the `artgod-trading` target matches
   the configured loopback port.
5. If only one metric family is empty, perform the corresponding action during
   the selected dashboard time range. Some series do not exist until that work
   occurs.

Keep the endpoint on loopback. Do not solve a scrape problem by exposing the
installed desktop listener to a LAN or public interface.
