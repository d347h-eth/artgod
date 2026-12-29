# Metadata Domain

The metadata domain resolves token URIs and fetches token metadata for assets observed in transfer events.

Primary files:

- `indexer/src/application/metadata/refresh-range.ts`
- `indexer/src/domain/metadata-refresh-range.ts`
- `indexer/src/application/metadata/domain.ts`
- `indexer/src/infra/metadata/sqlite-metadata-store.ts`
- `indexer/src/infra/metadata/viem-token-uri.ts`
- `indexer/src/infra/metadata/http-fetcher.ts`

Schema:

- `database/migrations/004_metadata_schema.sql`

## Inputs

The metadata domain consumes `domain.metadata.sync` jobs with a block range plus an explicit projection contract.

Current behavior:

- `projection = current_state`
    - scans `nft_transfer_events` to discover tokens in the requested range
    - only considers transfer rows whose block is strictly after the owning collection's `bootstrap_anchor_block`
- `projection = facts_only`
    - no-op for canonical metadata writes

This keeps historical backfill before the bootstrap anchor from rewriting current metadata/materialized token state.

## Refresh Triggers

Initial attempts retain a per-token obligation in SQLite before RPC/HTTP work.
Unavailable URIs, failed fetches and extension-classified incomplete responses
remain in the [permanent pending backlog](20-metadata-pending-backlog.md).
Domain-worker polls and executes that work directly; pending tokens do not
become delayed broker messages. Ordinary successful JSON is ready by default;
an enabled extension can provide a stricter content-readiness rule.
It can also bound incomplete-content retries by absolute ages. Exhausted rows
remain stored, outside automatic work, and later metadata events or explicit
refreshes reassess them. URI/HTTP/RPC failures retain recovery without an age
cutoff.

Canonical refresh work enters through current-state metadata sync ranges,
ERC-4906 token/range events, collection-extension watch specs, OpenSea metadata
events, and bootstrap snapshot tasks. Runtime jobs support exact-token and
chunked range shapes, but there is not yet a general Admin API for an
operator-selected token, range, or whole-collection refresh.

An enabled extension can also check an accepted representation directly.
The [111K egg sweep](../extensions/01-collection-extensions.md#egg-hatches)
passes confirmed artwork to the canonical store without a second fetch.
It keeps the collection URL override and uses ordinary live image and
animation selection. Bootstrap field choices apply only to the snapshot and
its retries. An unsuccessful check leaves the existing metadata and pending
retry schedule intact.

## Metadata Refresh Jobs

Metadata refreshes are handled out-of-band via `domain.metadata.refresh` jobs. These jobs are produced by:

- **On-chain triggers**: the sync pipeline decodes ERC‑4906 `MetadataUpdate` / `BatchMetadataUpdate` logs via the trigger registry in `indexer/src/application/metadata/refresh-triggers.ts`.
- `MetadataUpdate` publishes token-level refresh jobs.
- `BatchMetadataUpdate` publishes collection-scoped range refresh jobs (`domain.metadata.refresh-range`) with a queue cursor.
- The domain worker uses the application range handler to process chunks (`METADATA_REFRESH_RANGE_CHUNK_SIZE`) and re-enqueue the next cursor until complete.
- **Offchain triggers**: the OpenSea stream `item_metadata_updated` event is normalized into a refresh job with a known `collectionId + tokenId`.

Range chunks select known canonical token IDs from the token catalog and balance
inventory, including balance-only tokens whose first metadata fetch has not
succeeded. Synthetic browse-only records are excluded. Selection seeks by
numeric decimal ID, deduplicates holders/catalog entries and overfetches one
known ID to determine continuation. No URI lookup is issued for an unminted gap,
even when an event spans the entire uint256 range. Confirmed burns and collection
lifecycle checks remain enforced by the metadata use case.

The cursor is an inclusive numeric lower bound, advanced to one above the last
selected ID. Existing numeric continuations resume from the same bound and can
finish immediately when no known IDs remain. Each page closes its SQLite reader
before network work; catalog and balance indexes keep page reads bounded.

The refresh job payload carries a reason/source string so the metadata domain can log what triggered the refresh. `collectionId` is the authoritative job anchor; contract address is derived from the collection row only when the metadata domain needs onchain reads such as `tokenURI(...)`.

Every range continuation retains the root publication ID in `rootJobId`, the
collection scope and any originating `onchainBlock`. Its publication ID is the
fixed root ID plus the next cursor, rather than a nested sequence of parent IDs.
On-chain roots are revision-qualified by the sync outbox, so a replacement event
has distinct continuation IDs inside the broker dedupe window. Worker admission
rejects newly delivered orphan continuations before URI reads. Ordinary ranges
carry no invented event origin; initial and legacy envelopes without `rootJobId`
seed it from their own job ID. Context already absent from a pre-upgrade queued
continuation cannot be reconstructed. This fences new deliveries, without
cancelling a chunk that was already admitted before rollback.

Collection extensions already participate in this path in v1, but through sync-worker enrichment rather than through the core ERC-4906 trigger registry:

- sync-worker resolves enabled extension watch specs for the tracked collections
- extension-specific logs are normalized into the same collection-scoped metadata refresh job shapes
- domain-worker consumes those jobs exactly like any other metadata refresh trigger

## Extension trait catalogs

An installed extension can classify accepted observations and project saved normalized traits into a versioned catalog. Source replacement retains local work in the same transaction. The collection-extension worker processes leased projections and rebuilds. See the [111K catalog lifecycle](../extensions/04-111k-trait-catalogs.md#source-and-projection).

## Trait Stats Recompute

An enabled extension with a trait catalog mapper supplies counts for every
scope, including **All**. Canonical reads count the saved metadata pairs in
scope. Derived reads count distinct tokens in the selected view's active
generation. [111K](../extensions/04-111k-trait-catalogs.md#source-and-projection)
uses this path from the first accepted bootstrap observation.

These collections skip both bootstrap stats checkpoints and all subsequent
recounts, including refreshes, pending retries, extension work and reorg
resync. The domain worker checks the current install before taking the SQLite
writer, so it can acknowledge previously queued jobs without rewriting counts.
Any existing `collection_trait_stats` rows are unused and can become stale.
Removing a mapper while keeping the collection would require a full recount
before serving the ordinary stored counts again.

All other collections, including extensions without a mapper, maintain
`collection_trait_stats` through `domain.metadata.stats-recompute` jobs on
`metadata-stats`. Jobs for the same chain, collection and reason share a
ten-second window.

- Metadata sync enqueues recompute per touched collection.
- Metadata refresh (single and range/cursor mode) enqueues recompute on successful token updates.
- Bootstrap metadata snapshot completion enqueues recompute with reason `bootstrap-metadata-snapshot`.
- Bootstrap finalization or extension-artifact terminality enqueues recompute with reason `bootstrap-finalized`.
- Reorg backfill metadata sync is classified as `reorg-resync` for stats recompute jobs.
- Recompute strategy is replace-in-transaction for deterministic correctness:
    - delete existing stats rows for the collection.
    - insert fresh counts from normalized `token_attributes` + `attributes`.

## Token Discovery

For each block range:

- Query `nft_transfer_events` grouped by `(collection_id, token_id, kind)`.
- For each token, skip if metadata already exists in `token_metadata`.
- Ignore rows that are not anchor-eligible current-state events for the target collection(s).

## URI Resolution

`ViemTokenUriResolver` reads on-chain metadata:

- ERC721: calls `tokenURI(tokenId)`.
- ERC1155: calls `uri(tokenId)` and expands `{id}` placeholders to 64-char hex.

Metrics are recorded for latency and failures.

Bootstrap inspection and canonical ingestion share `resolveMetadataSource`.
The optional `metadataUrlOverride` is stored in `collections.metadata_url_override`
at bootstrap and cannot be changed on a retry or resubmission. Without it,
the existing marketplace URL and contract URI selection applies. With it,
marketplace events trigger a fresh resolution under the collection setting.
An HTTP(S) base URL replaces the original origin and can add a path prefix.
For example, `https://mirror.example/static/` and `https://mirror.example/static`
both map `https://old.example/items/7?v=1` to
`https://mirror.example/static/items/7?v=1`.
A base URL also replaces the Admin IPFS gateway for `ipfs://` metadata and
media. The base receives each CID and path directly, including when images or
animations use different CIDs. Only the default gateway resolver adds `/ipfs/`
automatically. A base ending in `/ipfs/` supplies that prefix explicitly.
HTTP media matching the original metadata origin use the same base. Other
HTTP origins and inline media stay intact. Paths, queries and media fragments
survive. A template substitutes the decimal `{tokenId}` in the path or query
and skips the URI call. Templates affect only the metadata URL.
Raw debug JSON keeps its source URLs. Pending retries read the setting from
the collection when claimed.

Inspection and ordinary ingestion use the same metadata GET. Fetch follows HTTP
redirects. If a gateway responds to JSON negotiation with HTTP 302 but omits
`Location`, repeat the same GET once with `Accept: */*` under the original
attempt deadline. Redirect destinations are never taken from JSON bodies.
The single-request extension probe reports redirects as failures and never follows them.

## Metadata Fetching

Ordinary transfer-driven sync retains image-cache jobs in the same transaction
as each canonical metadata write, using the shared refresh policy/job builder.
A token ready on its first fetch therefore reaches image caching without a
metadata retry or later refresh event. Failure to retain the job rolls back that
observation, allowing replay or the pending worker to recover it. Existing
explicit cache policies still apply.

`HttpMetadataFetcher` fetches JSON metadata from a resolved URI:

- Supports `http://`, `https://`, and `ipfs://` (via gateway).
- Supports `data:application/json` URIs.
- Normalizes IPFS references through `COMMON_IPFS_GATEWAY_ORIGIN`.
- Enforces a configurable timeout (default 10s).
- Retries ordinary HTTP fetch failures with bounded exponential backoff via
  `COMMON_HTTP_FETCH_RETRY_*`.
- Normalizes attribute structures to a standard shape.

Declared `attributes` arrays may contain several values for one trait name.
All values are preserved; canonical persistence deduplicates only identical
key/value pairs. The `traits` fallback also preserves multiple values when no
usable `features` object map is present. If `traits` repeats a generic label and
`features` supplies named traits, the existing richer `features` fallback takes
precedence. Unrecognized containers still require unambiguous trait names
before heuristic detection accepts them.

Previously missing trait links are restored by the normal token or range
metadata refresh path. Upgrading the parser does not replay completed refresh
jobs, and existing order token-set links are not automatically rematerialized;
see [order token sets](07-domain-orders.md#token-set-materialization).

Results are stored in `token_metadata`, and normalized traits are stored in `token_attributes`.
Each successful write replaces the previous metadata source in `token_metadata.uri`.
Token detail links to that reference and the selected `image` and `animation_url`
sources, resolving IPFS through the current gateway. Cached images still display
locally. Redirect destinations are not recorded. Existing missing references
remain absent until a successful refresh.

- with `PERSIST_RAW_DEBUG_PAYLOADS=false` (default), only external HTTP(S) references without embedded credentials and IPFS references are retained in `uri`. Inline data, raw JSON and attributes JSON are omitted.
- with `PERSIST_RAW_DEBUG_PAYLOADS=true`, `token_metadata.uri`, `token_metadata.raw_json`, and `token_metadata.attributes_json` retain the fetched source payload data for source-normalization debugging

Bootstrap token-image caching is intentionally downstream from this metadata write:

- the cache reads canonical `token_metadata.image`
- bootstrap runs may override which source metadata field is normalized into
  canonical `token_metadata.image` through `request_image_source_field`
- bootstrap runs may override which source metadata field is normalized into
  canonical `token_metadata.animation_url` through `request_animation_source_field`
- a null `request_animation_source_field` disables animation capture for that
  bootstrap run
- it does not cache `animation_url`
- cache output affects read-model presentation through `/media/token-images/...`, without mutating canonical metadata
- when no cached image is available, backend read models resolve IPFS image and
  animation references through `COMMON_IPFS_GATEWAY_ORIGIN` for browser
  presentation while preserving raw canonical metadata

## Canonical Metadata First, Extension Artifacts Second

Collection extensions do **not** replace the canonical metadata domain.

Ordinary bootstrap and domain refreshes follow these steps.

1. canonical metadata resolution/fetch/normalization completes first
2. `token_metadata` and metadata-sourced normalized attribute rows are committed
3. for collections using stored counts, bootstrap-worker retains an early stats checkpoint when the metadata snapshot completes
4. bootstrap-worker or domain-worker publishes `collection-extension.refresh-artifacts` as a side-effect if the collection has an enabled install
5. bootstrap-worker can also seed extension-owned artifact tasks that do not come from canonical metadata rows, in the same transaction as metadata-derived extension tasks
6. collection-extension-worker performs extension-specific artifact refresh
7. collection-extension-worker replaces any extension-owned normalized traits and writes `token_extension_artifacts`

An extension poll that declares `refreshArtifacts: false` bypasses the artifact
queue. Its canonical transaction retains a stats job only for collections
using stored counts. Image refresh remains subject to collection policy.

This split is intentional:

- canonical metadata stays authoritative for token identity and normalized traits
- extension-owned traits are first-class normalized traits, but do not mutate `token_metadata.attributes_json`
- extension-owned synthetic rows can participate in token browsing without creating canonical `token_metadata`
- extension logic can fail/retry independently
- bootstrap readiness and canonical metadata refreshes do not wait on extension artifact completion

## Terraforms-Specific Metadata Behavior

The first embedded extension, `terraforms`, shadows the metadata path in a very specific way:

- it always targets the Terraforms version-2 renderer artifacts, regardless of the token owner-selected renderer version
- for minted canonical tokens, it reads the normalized `Mode` attribute from SQLite joins over `attribute_keys`, `attributes`, and `token_attributes`
- for minted canonical tokens, it does **not** parse `token_metadata.raw_json` to determine token state
- for minted canonical tokens, it reads `tokenToPlacement(tokenId)` from the main Terraforms contract
- for settled but unminted placements, bootstrap reads the current minted supply and `tokenToPlacement(1..totalSupply)`, then computes the placement complement inside the Terraforms max supply
- unminted placements use extension-owned synthetic token ids from `buildTerraformsUnmintedTokenId(...)`
- synthetic unminted rows write `tokens` with `record_kind = "extension_synthetic"`, `token_extension_artifacts`, and extension-owned normalized traits, but do **not** write canonical `token_metadata`
- it reconstructs the renderer inputs and fetches:
    - v2 `tokenURI(...)`
    - v2 `tokenHTML(...)`
- for `Daydream` and `Origin Daydream` modes it follows the canvas-override path before calling the v2 renderer
- for non-Terrain minted tokens it also writes a second artifact that forces the V2 renderer through Terrain status (`terraforms-v2-lost-terrain`)
- Terraforms mode transitions are one-way away from Terrain, so a Terrain refresh is not expected to remove an older lost-terrain artifact
- it derives the hidden renderer seed from placement -> level/tile and writes:
    - `Minted` as an extension-owned categorical trait
    - `Mode = Terrain` for every synthetic unminted row
    - `Seed` as a range trait
    - `Seed Class` for `X-Seed`, `Y-Seed`, and `Godmode` buckets
    - `Seasons = Season 0` when Beacon state shows the token's first antenna-on mutation happened before the fixed Season 0 cutoff
- Season 0 derivation reads current Beacon contract state during the Terraforms extension artifact refresh:
    - `getNumberOfAntennaModifications(tokenId)` gates the read
    - `getFirstAntennaModification(tokenId)` provides the earliest antenna mutation timestamp
    - the cutoff is fixed in the past, so the indexer does not add a separate historical Beacon log replay path for this trait
- real-token artifact refresh atomically writes the real token's extension artifacts and `Minted=true` traits while recording a durable retirement for the matching synthetic id
- delayed synthetic task retries no-op after that retirement marker instead of recreating the synthetic row

The resulting extension artifact rows become token-local choices under the
backend's snapshot media source. The read path can prefer or explicitly select
one of them to override effective `image` and `animationUrl` while leaving
canonical `token_metadata` untouched. Live renderer requests do not mutate or
reuse these artifact rows.

## Failure Behavior

- URI resolution, fetch and invalid-JSON failures retain the durable pending
  obligation; bootstrap's initial settlement remains best-effort.
- An incomplete successful response can initialize metadata but preserves any
  prior observation. Extension content policy determines its next check or
  exhaustion; transport recovery remains independent.
- A ready response writes canonical metadata and clears pending intent.
- Ordinary transfer discovery skips existing metadata; refresh events and
  pending work reassess it through their dedicated paths.

This is intentionally conservative and idempotent.

Collection-extension artifact failures are handled separately:

- the canonical metadata write is already committed
- the extension job retries on its own queue
- a terminal extension failure does not roll back the canonical metadata row

## Current Limits and Future Direction

- Mint-origin initialization is not a distinct domain trigger; current transfer,
  refresh-event, offchain, and bootstrap paths supply metadata work.
- Attribute values are normalized as categorical strings. The system does not
  classify high-cardinality or scalar keys before normalization.
- Range-trait filtering parses string values in the read path. A future numeric
  projection needs extension/config-owned key selection, a backfill/rebuild
  path, and targeted repair when a live key changes from set to range.
- Manual operator refresh hooks should drive the same typed refresh jobs and
  follow-up run/outbox boundary, not bypass it.

### Retained Numeric Range Projection

Normalized string-valued traits remain canonical. If range-query cost becomes
material, add a derived `token_numeric_attributes` projection with one parsed
value per chain, collection, attribute key, and token. Its useful access paths
are collection/key/value ordering for range reads and collection/key/token for
incremental repair.

Materialization must follow explicit product semantics:

- project only keys whose effective user or extension configuration is
  `range`; do not infer numeric meaning for every parseable string;
- when a live key changes from set to range, rebuild only that collection and
  key from canonical normalized attributes;
- on later metadata refreshes, delete and replace affected token/key projection
  rows within the normal metadata follow-up boundary;
- retain the current unsigned-integer policy and ignore non-numeric values;
  any later signed or decimal policy requires a deterministic rebuild;
- switch range filters and min/max reads only after the target projection is
  complete, while set filters, trait templates, and media behavior continue to
  use their existing paths.

The projection is a query optimization, never a second metadata authority.
