# Configuration and Environment

This document describes the explicit configuration model used by the indexer and how environment variables are loaded into runtime config objects. Default values are manifest-sourced from `config/settings.manifest.toml` through `shared/config/generated-settings-defaults.ts`; update the manifest and regenerate artifacts instead of editing fallback literals in config modules.

## Runtime Config Loader

Config is loaded in `indexer/src/config/index.ts` (core indexer workers) and `indexer/src/config/opensea.ts` (OpenSea bootstrap/stream/reconcile workers). Backend uses `backend/src/config.ts`, and shared integration capability semantics live in `shared/config/opensea-integration.ts`. There are no scattered `process.env` reads in runtime logic; values are pulled once and passed through.

- Development and public launches can load `.env` via `dotenv`. Installed processes receive their settings from the supervisor and never reload the file.
- RPC workers use `loadConfig()`. Dead-letter and offchain ingest workers use `loadQueueWorkerConfig()` and `loadIngestConfig()` so neither requires RPC credentials.
- Installed collection bootstrap and reconciliation scheduling receive an OpenSea key-presence flag. They still validate integration mode and settings. Only the OpenSea readers use the key itself.
- Errors are thrown immediately for missing required values. Optional integrations are represented as typed capability state instead of implicit defaults.

- `IndexerConfig`:
    - `chainId`
    - `rpc`: weighted HTTP endpoint pool, optional weighted backfill endpoint pool, optional weighted WebSocket endpoint pool
    - `tokens`: `wethAddress`
    - `queue`: NATS URL and stream prefix
- `sync`: reorg depth, backfill batch size, backfill worker count, log chunk size
- `cache`: max entries and TTL
- `offchain`: raw observation persistence toggle
- collections are stored in SQLite (`collections` table), not in env

## Environment Variables (.env)

The indexer reads these variables from the root `.env`:

- `ARTGOD_DB_PATH` (required)
    - Path to SQLite file. Relative paths are resolved from repo root.
- `CHAIN_ID` (default: 1)
- `BLOCK_EXPLORER_BASE_URL` (default: `https://etherscan.io`)
- `BLOCK_EXPLORER_TX_PATH_TEMPLATE` (default: `/tx/{tx_hash}`)
- `BLOCK_EXPLORER_ADDRESS_PATH_TEMPLATE` (default: `/address/{address}`)
- `BLOCK_EXPLORER_BLOCK_PATH_TEMPLATE` (default: `/block/{block_number}`)
    - Path/query templates used for userland explorer links.
    - Each template must include its placeholder so the frontend can substitute the lookup value.
- `RPC_URL_LIST` (required)
    - HTTP JSON-RPC endpoint pool used by backend, indexer, and trading runtimes.
    - Supply a JSON array of endpoint objects, for example `[{"url":"https://rpc-a.example","weight":2},{"url":"https://rpc-b.example","weight":1}]`.
    - `weight` is optional and defaults to `1`.
    - Desktop Admin can generate this list by benchmarking the embedded or
      locally refreshed Chainlist Ethereum HTTP RPC payload before startup.
- `RPC_BACKFILL_URL_LIST` (optional)
    - Optional JSON array of weighted HTTP JSON-RPC endpoints used by backfill sync jobs.
- `RPC_WS_URL_LIST` (optional)
    - Optional JSON array of weighted WebSocket RPC endpoints used by the scheduler as a single-active new-head listener with fallback.
- `RPC_HTTP_MAX_RESPONSE_BODY_SIZE_BYTES` (default: 10485760, or 10 MiB)
    - Positive byte limit for viem HTTP RPC responses in backend and indexer,
      including backfill and token URI reads. Desktop Admin exposes it under
      Advanced → Chain and RPC; saved changes apply after runtime restart.
    - Log-range recovery uses this configured limit when subdividing requests.
- `WETH_ADDRESS` (required)
- `NATS_URL` (default: `nats://127.0.0.1:42720`)
- `NATS_STREAM_PREFIX` (default: `artgod`)
- `REORG_DEPTH` (default: 32)
- `BACKFILL_BATCH_SIZE` (default: 10)
    - Caps automatic collection gap repairs as well as explicit backfill chunks.
    - Controls logical job size, not response bytes. RPC log acquisition can
      subdivide an existing job without changing its retained range or progress.
    - Perpetual repair is enabled by default for live, anchored collections;
      bounded scan and retry policy is described in [scheduler behavior](03-scheduler-worker.md#perpetual-collection-gap-repair).
- `BACKFILL_WORKER_COUNT` (default: 1)
    - Controls how many backfill sync jobs may be in flight in the sync worker.
    - Only fully pre-anchor facts-only ranges run concurrently; ranges that may touch current state are serialized by the worker.
- `RPC_RATE_LIMIT_MODE` (default: `limited`)
    - `limited` applies the per-endpoint rate and burst below. `unlimited`
      removes local RPC rate throttling; provider limits still apply.
- `RPC_RATE_LIMIT_REQUESTS_PER_SECOND` (default: 5 locally/desktop, 50 in deploy)
    - Positive number of HTTP RPC attempts per second per endpoint. In the
      indexer this caps total pipeline traffic, including automatic gaps.
- `RPC_RATE_LIMIT_BURST` (default: 5 locally/desktop, 50 in deploy)
    - Positive integer bucket capacity in limited mode.
- `GAP_FILL_MODE` (default: `limited`)
    - `disabled` pauses automatic discovery/repair and defers background RPC
      follow-ups without discarding retained work. Realtime, manual, bootstrap,
      reorg recovery and admitted current-order validation remain main work.
    - `limited` reserves the per-endpoint gap rate below, subject to the total
      RPC allowance. Main work uses the remaining and unused gap capacity.
    - `unlimited` removes both gap-specific rate and concurrency caps. Gaps yield
      to eligible waiting main requests and still obey a limited overall RPC rate.
- `GAP_FILL_RPC_REQUESTS_PER_SECOND` (default: 1.5)
    - Positive per-endpoint allowance shared across pipeline workers in limited
      gap mode. Must be smaller than the overall rate when both modes are limited.
      With the default 5 RPS overall limit, this reserves 30% for gaps.
    - Equal or higher limited gap rates prevent indexer startup. Admin currently
      accepts this combination; its tooltips explain how to correct it. Shared
      save/launch policy validation is [deferred](../desktop/04-settings-manifest-process.md#deferred-validation-between-settings).
- `GAP_FILL_RPC_MAX_IN_FLIGHT` (default: 3)
    - Positive integer cap on simultaneous gap RPC attempts across all pipeline
      workers and endpoint pools in limited gap mode.
    - All rate and concurrency numbers must remain positive in every mode;
      `0` and `-1` are invalid. Inactive numbers are saved configuration only.
      To remove both overall and gap throttling, select `unlimited` for both modes.
      These are startup settings; saved changes require runtime restart.
- `LOG_CHUNK_SIZE` (default: 2000)
    - Maximum block span per RPC log request. On viem's response-size limit,
      the provider halves the failed span and retries from the same block.
      It keeps the smaller cap for subsequent calls during its lifetime;
      other provider instances learn independently and restart resets the cap.
    - Size-limit failures produce an error log recommending a lower
      `BACKFILL_BATCH_SIZE` or `LOG_CHUNK_SIZE`. Saved settings are not rewritten.
      A single oversized block fails explicitly because it cannot be subdivided.
- `CACHE_MAX_ENTRIES` (default: 5000)
- `CACHE_TTL_MS` (default: 30000)
- `BACKEND_PUBLIC_BLOCKSPACE_CACHE_REFRESH_MS` (default: 60000)
    - Public single-collection blockspace cache rebuild cadence when backend query caching is enabled.
- `OFFCHAIN_PERSIST_RAW_OBSERVATIONS` (default: `false`)
    - Controls whether `offchain-ingest-worker` persists raw OpenSea payloads into `offchain_order_observations`.
    - Set to `true` when raw audit payload history is needed.
- `PERSIST_RAW_DEBUG_PAYLOADS` (default: `false`)
    - Controls whether runtime writers persist large raw/debug payload columns such as inline data in `token_metadata.uri`, `token_metadata.raw_json`, `token_metadata.attributes_json`, `token_extension_artifacts.uri`, `token_extension_artifacts.raw_json`, `token_extension_artifacts.attributes_json`, `orders.raw_rest_data`, and `orders.raw_stream_data`.
    - Token detail retains external HTTP(S) and IPFS metadata references even with debug persistence disabled.
    - Set to `true` only when source-normalization debugging needs those payloads retained in SQLite.
    - Does not control `offchain_order_observations.payload_json`; that append-only offchain audit table remains controlled by `OFFCHAIN_PERSIST_RAW_OBSERVATIONS`.
- `COMMON_IPFS_GATEWAY_ORIGIN` (default: `https://ipfs.filebase.io`)
    - Default origin for `ipfs://` metadata and media. A collection base URL overrides it for that collection.
    - `/ipfs` suffixes are accepted in config but normalized away before requests are built.
- `COMMON_MEDIA_CACHE_DIR` (optional)
    - Filesystem root for locally cached token images.
    - When omitted, resolves beside `ARTGOD_DB_PATH` as `../media-cache/token-images`.
- `COMMON_HTTP_FETCH_TIMEOUT_MS` (default: 10000)
    - Per-attempt timeout for ordinary metadata and media HTTP fetches.
- `COMMON_HTTP_FETCH_RETRY_MAX_ATTEMPTS` (default: 3)
    - Maximum attempts for ordinary metadata and media HTTP fetches.
- `COMMON_HTTP_FETCH_RETRY_BASE_DELAY_MS` (default: 250)
    - Initial exponential-backoff delay for ordinary metadata and media HTTP retries.
- `COMMON_HTTP_FETCH_RETRY_MAX_DELAY_MS` (default: 2000)
    - Maximum exponential-backoff delay for ordinary metadata and media HTTP retries.
- `BOOTSTRAP_SNAPSHOT_BATCH_SIZE` (default: 200)
- `BOOTSTRAP_METADATA_BATCH_SIZE` (default: 200)
- `BOOTSTRAP_METADATA_CONCURRENCY` (default: 8)
    - Controls how many bootstrap metadata tasks a leased metadata step may process concurrently inside the bootstrap worker.
- `BOOTSTRAP_METADATA_PROCESS_POLL_MS` (default: 5000)
    - Poll cadence while a metadata step has durable work to drain.
- `BOOTSTRAP_SCHEDULER_POLL_MIN_MS` (default: 250)
- `BOOTSTRAP_SCHEDULER_POLL_MAX_MS` (default: 5000)
    - Bounds the durable bootstrap lane poller between ready-work and idle waits.
- `BOOTSTRAP_STEP_LEASE_MS` (default: 60000)
    - Lease duration for one claimed bootstrap run step.
- `BOOTSTRAP_STEP_PROGRESS_STALE_MS` (default: 1800000)
    - No-progress interval after which a claimed step is eligible for recovery.
- `BOOTSTRAP_METADATA_RETRY_MAX_ATTEMPTS` (local/desktop default: 3; deploy default: 5)
- `BOOTSTRAP_METADATA_RETRY_BASE_DELAY_MS` (default: 100)
- `BOOTSTRAP_METADATA_RETRY_MAX_DELAY_MS` (local/desktop default: 1000; deploy default: 3000)
    - Shared bounded retry policy for bootstrap metadata, ownership, and image-cache tasks.
- `BOOTSTRAP_IMAGE_CACHE_BATCH_SIZE` (default: 50)
- `BOOTSTRAP_IMAGE_CACHE_CONCURRENCY` (default: 4)
- `BOOTSTRAP_IMAGE_CACHE_MAX_SOURCE_BYTES` (default: 26214400)
- `BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY` (default: 2)
    - Controls how many collection-extension artifact refresh jobs the
      collection-extension worker may process at once.
    - Bootstrap artifact task rows use persisted leases, so duplicate queue
      messages cannot settle the same logical task concurrently.
- `BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_TASK_LEASE_MS` (default: 60000)
    - Lease duration for one bootstrap collection-extension artifact task
      execution. Workers renew this lease while rendering/fetching artifacts.
- `SEAPORT_CONDUIT_CONTROLLER` (required)

`RPC_BACKFILL_URL_LIST`, when set, is used by backfill sync jobs; realtime sync continues to use `RPC_URL_LIST`.
Endpoint weights define the baseline request share. Runtime adapters lower an endpoint's effective weight after observed request failures and recover it after successful requests; these adjusted weights are process-local and are not persisted.

### OpenSea Integration Mode (.env)

OpenSea integration is controlled by `OPENSEA_INTEGRATION_MODE`:

- `auto` (default): OpenSea is enabled only when `OPENSEA_API_KEY` is present. Missing key disables OpenSea workers, OpenSea bootstrap, and OpenSea-dependent Admin bot starts without failing core backend/indexer startup.
- `enabled` requests OpenSea. An unavailable key disables that venue and reports its configuration error while other readers and the app continue.
- `disabled`: OpenSea is intentionally disabled even if `OPENSEA_API_KEY` is present.

Backend exposes the resolved capability at `GET /api/runtime/config` so userland can disable OpenSea-only bootstrap fields. Desktop Rust resolves the same capability before supervisor composition and before Admin bot starts.

### OpenSea Offchain (.env)

The VVV listings reader accepts a positive `VVV_RECONCILE_INTERVAL_MS` between successful reads (default `900000`). Its independent HTTP rate limit remains in effect.

The OpenSea workers use a separate config loader (`indexer/src/config/opensea.ts`) and require enabled OpenSea integration:

- `WETH_ADDRESS` (required): returned as `tokens.wethAddress`, matching the core
  indexer config. Bootstrap and reconcile workers use it with native ETH for
  daily listing-price refreshes.
- `OPENSEA_INTEGRATION_MODE` (default: `auto`)
- `OPENSEA_API_KEY` (required when OpenSea integration is enabled)
- `OPENSEA_SNAPSHOT_PAGE_SIZE` (default: `200`, the OpenSea endpoint maximum;
  also used by bidding offer reads)
- `OPENSEA_RECONCILE_INTERVAL_MS` (default: `900000`)
- `OPENSEA_STALE_START_THRESHOLD_MS` (default: `1800000`)
- `OPENSEA_STREAM_SUBSCRIPTION_POLL_MS` (default: `5000`)
- `OPENSEA_HTTP_RETRY_MAX_ATTEMPTS` (default: `5`)
- `OPENSEA_HTTP_RETRY_BASE_DELAY_MS` (default: `500`)
- `OPENSEA_HTTP_RETRY_MAX_DELAY_MS` (default: `10000`)
- `OPENSEA_HTTP_RETRY_JITTER_RATIO` (default: `0.2`)
- `OPENSEA_RATE_LIMIT_GET_MAX` (default: `4`)
- `OPENSEA_RATE_LIMIT_GET_REFILL_PER_SECOND` (default: `1`)
- `OPENSEA_RATE_LIMIT_POST_MAX` (default: `2`)
- `OPENSEA_RATE_LIMIT_POST_REFILL_PER_SECOND` (default: `0.5`)

Example (from `.env.example`):

```
ARTGOD_DB_PATH=database/sqlite/main/db
CHAIN_ID=1
RPC_URL_LIST=[{"url":"http://127.0.0.1:42721","weight":1}]
WETH_ADDRESS=0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2
NATS_URL=nats://127.0.0.1:42720
NATS_STREAM_PREFIX=artgod
REORG_DEPTH=32
BACKFILL_BATCH_SIZE=10
BACKFILL_WORKER_COUNT=1
LOG_CHUNK_SIZE=2000
CACHE_MAX_ENTRIES=5000
CACHE_TTL_MS=30000
BACKEND_PUBLIC_BLOCKSPACE_CACHE_REFRESH_MS=60000
OFFCHAIN_PERSIST_RAW_OBSERVATIONS=false
PERSIST_RAW_DEBUG_PAYLOADS=false
COMMON_IPFS_GATEWAY_ORIGIN=https://ipfs.filebase.io
COMMON_MEDIA_CACHE_DIR=
COMMON_HTTP_FETCH_TIMEOUT_MS=10000
COMMON_HTTP_FETCH_RETRY_MAX_ATTEMPTS=3
COMMON_HTTP_FETCH_RETRY_BASE_DELAY_MS=250
COMMON_HTTP_FETCH_RETRY_MAX_DELAY_MS=2000
BOOTSTRAP_SNAPSHOT_BATCH_SIZE=200
BOOTSTRAP_METADATA_BATCH_SIZE=200
BOOTSTRAP_METADATA_CONCURRENCY=8
BOOTSTRAP_METADATA_PROCESS_POLL_MS=5000
BOOTSTRAP_SCHEDULER_POLL_MIN_MS=250
BOOTSTRAP_SCHEDULER_POLL_MAX_MS=5000
BOOTSTRAP_STEP_LEASE_MS=60000
BOOTSTRAP_STEP_PROGRESS_STALE_MS=1800000
BOOTSTRAP_METADATA_RETRY_MAX_ATTEMPTS=3
BOOTSTRAP_METADATA_RETRY_BASE_DELAY_MS=100
BOOTSTRAP_METADATA_RETRY_MAX_DELAY_MS=1000
BOOTSTRAP_IMAGE_CACHE_BATCH_SIZE=50
BOOTSTRAP_IMAGE_CACHE_CONCURRENCY=4
BOOTSTRAP_IMAGE_CACHE_MAX_SOURCE_BYTES=26214400
BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_CONCURRENCY=2
BOOTSTRAP_COLLECTION_EXTENSION_ARTIFACT_TASK_LEASE_MS=60000
SEAPORT_CONDUIT_CONTROLLER=0x00000000f9490004c11cef243f5400493c00ad63
OPENSEA_INTEGRATION_MODE=auto
OPENSEA_API_KEY=
OPENSEA_SNAPSHOT_PAGE_SIZE=200
OPENSEA_RECONCILE_INTERVAL_MS=900000
OPENSEA_STALE_START_THRESHOLD_MS=1800000
OPENSEA_STREAM_SUBSCRIPTION_POLL_MS=5000
OPENSEA_HTTP_RETRY_MAX_ATTEMPTS=5
OPENSEA_HTTP_RETRY_BASE_DELAY_MS=500
OPENSEA_HTTP_RETRY_MAX_DELAY_MS=10000
OPENSEA_HTTP_RETRY_JITTER_RATIO=0.2
OPENSEA_RATE_LIMIT_GET_MAX=4
OPENSEA_RATE_LIMIT_GET_REFILL_PER_SECOND=1
OPENSEA_RATE_LIMIT_POST_MAX=2
OPENSEA_RATE_LIMIT_POST_REFILL_PER_SECOND=0.5
```

## Test Environment (.env.test)

The smoke tests use a separate `.env.test` file loaded by `indexer/tests/helpers/test-env.ts`. This file is required to run smoke tests and must include:

- `ARTGOD_DB_PATH` (required)
- `SMOKE_NATS_PORT` (required, host port for the NATS container)
- `SMOKE_RPC_URL_LIST` (required)
- `WETH_ADDRESS` (required)
- `SMOKE_TARGET_COLLECTIONS` (required JSON string)
- `SMOKE_RANGE_FROM` (required)
- `SMOKE_RANGE_TO` (required)
- `SMOKE_CHAIN_ID` (optional, default 1)
- `SEAPORT_CONDUIT_CONTROLLER` (required)

`SMOKE_TARGET_COLLECTIONS` is used to seed the `collections` table before the smoke test runs.

Example (from `.env.test.example`):

```
ARTGOD_DB_PATH=database/sqlite/test/db
OPENSEA_INTEGRATION_MODE=auto
OPENSEA_API_KEY=test-opensea-api-key
SMOKE_NATS_PORT=42724
SMOKE_RPC_URL_LIST=[{"url":"http://127.0.0.1:42721","weight":1}]
WETH_ADDRESS=0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2
SEAPORT_CONDUIT_CONTROLLER=0x00000000f9490004c11cef243f5400493c00ad63
SMOKE_TARGET_COLLECTIONS='[{"id":"terraforms","address":"0x4E1f41613c9084FdB9E34E11fAE9412427480e56","deploymentBlock":13823015}]'
SMOKE_RANGE_FROM=24193425
SMOKE_RANGE_TO=24193425
SMOKE_CHAIN_ID=1
```

## Database Path Resolution

`ARTGOD_DB_PATH` is required by the app config loaders (`indexer/src/config/index.ts`, `backend/src/config.ts`). Runtime entrypoints pass this value into `@artgod/shared/database` via `setDbPath(...)` before migrations or repository/read-model usage.

- Absolute paths are used as-is.
- Relative paths are resolved from the repo root.
- The database file directory is created if it does not exist.
- SQLite is configured with WAL mode, normal synchronous, and a busy timeout.
- The default token-image cache directory is derived from this path, so database and local media can be moved together unless `COMMON_MEDIA_CACHE_DIR` overrides it.

See `shared/database/db.ts` for details.

## Current Limits and Future Direction

- Well-known WETH and Seaport addresses are typed settings today. A future
  canonical address registry would need an explicit chain-and-role domain
  contract and migration; it must not become another scattered environment read.
- Bootstrap metadata and image-cache concurrency are local pools inside one
  leased step. Raising process count is not equivalent to raising these values;
  see [bootstrap execution](17-bootstrap-execution-and-concurrency.md).
- The settings manifest owns defaults and help text. Add or change a setting in
  `config/settings.manifest.toml`, regenerate artifacts with
  `yarn config:generate`, and update this reference in the same change.
