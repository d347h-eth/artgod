# Passive market prices

Collection and token reads select from applied OpenSea and VVV placements. A
collection with enabled bidding jobs and an active bot heartbeat uses its
OpenSea bot snapshot, including a stale or empty snapshot. The bot keeps its own
market acquisition and trading controls.

## From observation to price

An OpenSea book is scoped by chain, local collection, slug and NFT contract.
The 111K extension supplies the Ethereum mainnet VVV binding. A successful
`collection_live` finalization makes the initial read due. The scheduler also
recognizes completed bootstraps from `bootstrap_runs.request_extension_key`,
so a failed scheduling handoff can recover without repeating bootstrap.

The shared reconciler has one reader per eligible venue. The market schedule
and `opensea_orderbook_runs` own each logical fetch. A broker wake, startup,
reconnect and a five-second idle check enter the same claim operation. A
successful read commits its cutoff and completion for the claimed attempt.
Venue failures back off under that fetch ID. When local intake pauses for
settlement, the same fetch becomes eligible again after one second. The next
wake or idle check can reclaim it. The pause preserves the count of earlier
venue failures. The normal VVV refresh interval is 15 minutes. The VVV
infrastructure adapter makes one request to `/api/{slug}/listings` per read.
Its serialized HTTP token bucket allows at most one request per second, below
VVV's published 60-request-per-minute limit. The adapter validates the complete
response before admitting any rows, with a 64 MiB decompressed-body limit.
On HTTP 429, the shared HTTP reader caps a server's `Retry-After` at one hour
before the market run persists the later of that delay and its local backoff.
This limit applies to new responses. It leaves existing retry timestamps intact.

The endpoint reports currently fillable single-artwork ETH listings. It
provides the seller's listed amount as `priceWei` and the fee-inclusive buyer
cost as `buyerPaysWei`. Orders preserves `priceWei` in `orders.price`;
settled placements expose `buyerPaysWei` through `orderbook_placements.price`
so ask reads rank and display the buyer's cost. Its `updatedAt` timestamp can
lag behind current VVV state by up to about 15 minutes. The API omits signed
Seaport terms, so Orders uses VVV's fillability result without local Seaport
validation. A filled or cancelled ask can remain visible until a later VVV read
or its expiry.

A complete VVV read reconciles the listings returned by this endpoint. Any
previous VVV placement absent from it is withdrawn, including offers, bundles,
crates, warehouses, and relics. OpenSea reconciliation continues independently.
The earlier Chromium reader remains packaged for compatibility but is no longer
started by the runtime reconciler.

OpenSea accepts a listing while the offers cursor is still open. Both cursors
must finish for the exact book before absence can be inferred. Intake compares
the most recent applied placement and its own pending observations, including
a creation still waiting to run. The signed expiry, confirmation time and
material change position have independent meanings. A completed poll can
confirm many placements with one market timestamp. An omitted placement
cannot gain a new confirmation while its withdrawal is in flight.

The source workers record an accepted observation in `orderbook_changes` with its local
collection, market, original position, time and evidence. `indexer-offchain-ingest-worker`
reads unprepared positive observations directly from SQLite, verifies the marketplace terms
and stores `terms_json`. `indexer-domain-worker` reads prepared rows and plain withdrawals
directly. In one SQLite transaction Orders applies the current parts, updates the canonical
order, admits validation demand, passes eligible introductions to Activities,
refreshes today's seller price and marks work settled. A paired withdrawal
waits while its replacement can still be prepared. If that replacement enters quarantine,
Orders settles the confirmed withdrawal and retains the replacement for correction or replay.
A ready pair commits together and resolves today's seller price once, after
both parts apply. A delayed introduction can supply historical evidence for
its own posting day. Current-price refreshes affect only today's existing row.
Committing a newer position can finish older price-only work for the same venue order.

Both workers discover outstanding rows on startup and yield between individual changes.
They can prepare and settle during a JetStream outage. A fenced attempt which finishes
after replay, supersession or collection purge cannot write the price. The scheduler and
venue readers discover and claim durable fetches independently of their optional broker
wakes. The initial OpenSea bootstrap request still travels via `opensea-bootstrap`.

For an identified OpenSea stream listing or sale, the stream worker commits
the applicable listing activity or seller recheck to the SQLite outbox in the
same transaction as price intake. An unchanged price still permits the event
job. If price intake is full, the stream worker queues the event job and makes
a new price read due. The domain worker publishes the queued envelopes to
JetStream on `activity-upsert` or `order-updates-by-token`. The domain worker owns both consumers.
These durable stream obligations can outlive a superseded price.

The outbox keeps one compact event envelope per source event and destination
until JetStream accepts it. The publisher retries with backoff across restarts
and then removes its row. Collection purge removes that collection's pending
publications. A prolonged broker outage with ongoing live events can grow
this backlog without a hard count limit. The first publication failure names
the event, both workers and the queue. In `inspect:orders --counts`, compare
`requiredStreamPublications` samples for outstanding jobs, envelope bytes
and oldest age by destination.
Check the domain worker and JetStream if that age keeps increasing.

While the stream worker is starting without JetStream, inline events such as
metadata and transfer notifications can also wait in `queue_outbox` for
`offchain-orders-raw`. Inspection includes their full envelope bytes and oldest
age. Broker acceptance lets the publisher reclaim those disposable rows.

A chain, exchange address, signed order hash and recovered signer establish
shared execution identity. Ordinary venue withdrawals remain scoped to one
placement. If a verified OpenSea order returns after an omission, unsigned
terms can restore a missing quote when the components recompute to the
verified hash on the same exchange. An intervening unpriced sighting may
already have restored presence. A weaker report preserves an existing price,
the verified link and terminal state. With Seaport components, the payment
leg must establish a nonempty fixed-currency total. Outer price summaries
cannot supply the quote or change the unit scale.
Full fills and protocol cancellations apply to the matching
execution. For a source-only OpenSea order, matching chain, emitting exchange
and recomputed component hash establish a terminal fact. Linking placements across venues
still requires signer verification. A protocol cancellation that precedes a listing uses the existing
expiry and reorg-aware retirement store. It keeps one marker per chain,
exchange and hash for a captured cancellation. Unknown expiries use the
24-hour window. A later verified sighting can supply the signed expiry.
Older inline jobs retain their
original admission time and local collection identity. Purging and
bootstrapping the same contract creates a new local identity.

## Snapshot listing history

The first successful read of each exact market establishes a baseline, even
for an empty book. Aborted or paused attempts before it contribute prices
only. Workers capture the committed cutoff when the read starts. A late
baseline settlement therefore cannot create history.

After that baseline, intake checks the native ID against both applied and
unsettled state. The first positive listing carries an optional
`snapshotListing` value in its existing raw and prepared evidence. A pending
correction inherits the original posting time, including when a stream price
wins the race to settlement. To replace a pending snapshot introduction,
a stream listing must have cash terms, match the market contract and pass
normal order admission with its actual expiry. Malformed positives that
fail activity normalization stay out of price intake. Identified withdrawals
still enter intake if the seller recheck cannot be built.

Only the first applied placement can contribute snapshot history or a
date-issue count, and only if the final route is eligible. An applied
order, confirmation, withdrawal or approval change supplies no new
introduction. A different ID at the same price can qualify. An accepted
positive can settle even if a later page fails and the previous absence
cutoff stays in force.

OpenSea history uses numeric `order_created_at` seconds from the collection
listings response. Seaport `startTime` continues to govern validity.
VVV uses `listedAt` and `buyerPaysWei`. At intake, posting metadata must
be ten-digit Unix seconds no later than local receipt. A slow local clock
can therefore exclude a freshly posted listing. Reconfirmation cannot
recover it. Correlation and settlement reuse the admitted time across
small clock corrections. Activities still applies its normal admission guard.

VVV's `updatedAt` only helps establish the listing history boundary.
Missing, malformed or future build times leave prices, withdrawals and
cutoff advancement intact. The first complete read uses the cached build
time when it is a ten-digit Unix second no later than completion. Otherwise
it uses the local read start, as OpenSea does. This fallback can miss a
cached posting at or before that start. It never supplies a posting date.
A valid stored boundary survives subsequent reads. Completion and scheduling
share one clock sample clamped to the read start to tolerate clock rollback.

Posting must be strictly later than the original boundary second.
This excludes old baseline orders after withdrawal cleanup while admitting
a cached VVV listing first seen after a later local poll. A posting during a multi-page OpenSea baseline can be newer than its
start. After all identity evidence has expired, the time boundary alone
cannot identify every such return.

Only an applied, eligible token ask can create a snapshot row. A withdrawal
that wins before application leaves no snapshot history. Expiry, terminal
orders and the existing 24-hour admission limit on queued observations still
apply. Replaying a quarantined change preserves its original clocks. A local
failure rolls the whole transaction back for bounded retry. Snapshot history
requires no broker job. [Activities](09-domain-activities.md#permanent-daily-listings)
owns the daily merge, including seller price and source attribution.

A stream introduction already represented in the book suppresses synthesis
for that ID. For a snapshot seen first, stream intake checks the exact market
and hash against pending and applied posting evidence. If the dates disagree
across UTC midnight it pins the activity to that posting time **before**
publication. Replaying the same job preserves its day even if its price
overtakes the pending snapshot. Stream price clocks stay independent.

An ask created and removed between reads during a stream outage is invisible.
Exact cross-day correlation requires identity evidence at intake. A refused
stream price can leave none, and a withdrawn placement can be pruned after
24 hours. No receipt ledger or retained outbox is used to extend that window.

### OpenSea listing timestamp checks

On 2026-12-13 two read-only samples used the installed OpenSea SDK's
`api.listings.getAllListings(slug, 100, undefined, false)` with
`camelizeResponse: false`. Each sampled the first page for Terraforms,
111K, Milady and eight collections selected from a 45-second
`item_listed` stream window. Counts describe returned listing rows, with
possible overlap across samples. Both checks matched by collection and order
hash and rounded the parsed stream timestamp down to whole Unix seconds.

- Before implementation, all 1,100 rows supplied positive integer
  `order_created_at` seconds at or before receipt. All 205 matched events
  agreed with that second. For the three named collections, Seaport
  `startTime` preceded creation by up to 159, 15 and 685 seconds respectively.
  The eight other pages had no start more than 60 seconds after creation.
- The follow-up checked all 1,100 rows for field presence, ten-digit
  numeric seconds and start offsets. All passed the date checks. Every one
  of the 204 matched events agreed to the second, including one of three
  orders starting one second after creation. Across the sample, starts ranged
  from 685 seconds before creation to one second after it.

These are live collection listings. The nullable API schema alone cannot
establish coverage. Neither sample established intentional future scheduling
or a real cross-midnight disagreement. Those cases have fixture coverage.
The samples do not establish availability on later pages or for every market.

## Price selection

Each token selects its own lowest eligible buyer cost before listed counts,
sorting and pagination. Native ETH and the configured WETH are comparable at
1:1. The winning route supplies the currency, venue, confirmation time and
marketplace link. VVV listing links open the selected NFT on the verified 111K
floor using `?item=<token ID>`. The bid book displays offer prices as plain text.

For cash offers, Orders settles the maker's original bid in `orders.price` and
the seller's proceeds after required fees in `orderbook_placements.price`.
The `orderbook_routes` view exposes both as `gross_price` and `price` respectively.
The bid book displays and sorts by the maker's bid. Both indexed offers and bot
snapshots return it in `price`. Indexed offers also return `sellerProceedsWei`
at the same unit scale. The token endpoint ranks indexed seller quotes by those proceeds.
One verified execution counts once. Public OpenSea offers using its pinned
mainnet signed zone and a zero zone hash retain
their optimistic quote. An open
offer with usable terms remains visible during validation. An uncertain signed
seller restriction stays identifiable in the collection book and is excluded
from seller quotes. The unsigned VVV counterparty field does not impose a
signed restriction.

## Admission and recovery

Intake paces each market at 128 active changes for unrelated introductions and 256 total
outstanding changes including retained failures. Corrections, withdrawals and ready
replacements can use the reserve. If an introduction must wait, the pollers keep
examining the remaining source pages for corrections. A skipped introduction makes the
read incomplete and keeps its previous absence cutoff. Live orders have no count limit.

Each stage has a 30-second attempt deadline and five attempts with durable backoff.
A crash spends an attempt and makes the row reclaimable after its reservation expires.
Deterministic invalid input or exhausted attempts retain the evidence for explicit
repair. An identical poll never renews the retry budget. After repairing the cause an
operator can replay the same observation and position. The domain worker can settle
a newer withdrawal even if the ingest worker is down.

```sh
yarn workspace @artgod/indexer inspect:orders --db "$ARTGOD_DB_PATH" --chain-id 1
yarn workspace @artgod/indexer replay:market-change --db "$ARTGOD_DB_PATH" --collection 7 --change 42
```

Successful settlement releases raw and normalized payloads. The domain worker starts
SQLite maintenance alongside settlement, including when its first NATS connection
is still pending. Indexed cleanup retains settled receipts for up to 24 hours
within targets of 100,000 per
market and 200,000 overall. Pending changes are excluded from receipt pruning.
The order inspection shows changes awaiting preparation and settlement, distinct IDs,
oldest observation and quarantined changes. Intake reports pressure per market. Backend
infrastructure health measures WAL allocation and filesystem headroom.
Offline recovery owns physical compaction.

Grafana and Tempo expose reader throttling, fetch failures, unfinished changes
and intake-to-settlement latency. The Passive orderbooks section in
`docs/indexer/10-observability-and-metrics.md` lists the signals and queries.

On `activity-upsert` and `order-updates-by-token`, a malformed envelope is archived
by stream identity and sequence before the final ACK. The next valid job can then run.
The generic failure reporter retains original inline evidence. If a failure
envelope would exceed the NATS limit, it looks up the original stream
incarnation and sequence and verifies SHA-256 before committing its bytes and
the report. Repeated reports for one origin share one archive. Unrepaired
archived originals require operator custody. The inspection shows the archive
identity, byte count and digest. Each archived original fits the broker's
message limit. The total storage exposure depends on the number of distinct
unrepaired legacy deliveries. Monitor the archive and backend headroom while
repairing these obligations. Collection purge removes its scoped evidence.

## Outstanding broker custody check

On an existing push consumer with `max_ack_pending=1`, a delayed negative ACK
still occupies the broker credit. In a NATS 2.14.9 fixture a 1.8-second retry
delayed the next ready message until 1.814 seconds. Two retained failures
exhausted two credits in the comparison. The real-broker acceptance case
keeps both originals recoverable and requires unrelated lifecycle work to
finish before their archive can be repaired. That case currently fails.

With unlimited push credit, the broker dispatched all 256 queued messages
before the application acknowledged one. Lowering the delivery limit parked
an older message with three prior deliveries outside the normal consumer's
ready set. It remained available by stream sequence.

JetStream rejected conversion of a push durable to pull in place. Terminating
a test delivery removed its original bytes. In a stopped, disposable
WorkQueue consumer replacement, the new pull consumer received all three
original messages with stream sequences 1, 2 and 3. Changing the upgrade of
existing durables requires a separate scope decision.

## Upgrade and explicit alpha reset

Migration 085 adds nullable timestamps without rewriting existing data.
Existing markets with a positive cutoff collect new identities immediately.
Until the first successful upgraded read records a source horizon, the
previous completed poll start (`polled_at` in milliseconds) bounds history.
This one-time fallback can miss a cached posting at or before the old poll,
but prevents importing older orders whose placements have been pruned.
A stored horizon outside the supported seconds range or later than both
recorded endpoints of the last complete read uses the same fallback.
The next successful read replaces it. Without either time, that read is
baseline work only.
Earlier raw and prepared work stays price-only. Existing daily rows
remain readable. There is no historical import. A passive reset also clears
the horizon and starts each market with a new baseline.

Ordinary migrations retain tracked collections and adopt their existing
OpenSea orders into applied placements. Previously queued price references can drain as redundant notices. Pending inline delivery and validation
remain recoverable. For an intentional offline rebuild of passive market
state, stop the writers and invoke the existing maintenance entry point with
the reset flag.

```sh
ARTGOD_DB_PATH=path/to/offline.sqlite yarn storage:recover --reset-passive
```

The reset clears passive orders, placements, pending market changes and fetch
runs. Its market epoch fences older inline observations. Collections,
completed bootstraps, balances, permanent activities, fills, wallets, settings
and bot jobs retain their existing owners.

## Capacity evidence

The stalled SQLite fixture replayed up to 4,096 observations per pattern and
venue. Each revision changed a source field on the same ID. Repeating the
identical record 4,096 times left one change. With the intake limit set above
the workload, 4,096 VVV revisions used 19,984,384 additional SQLite bytes
before normalization and 34,615,296 bytes with both raw evidence and terms
retained. OpenSea used 11,317,248 and 17,575,936 bytes on the same two
measurements. These are database page allocations including indexes. The WAL
was measured separately at about 4 MiB.

The real-worker outage test starts the domain process without JetStream or an ingest
process. It accepts withdrawals for 128 stranded introductions, closes the superseded
prices, then restarts the domain process and settles terms prepared in its absence.

The Linux integration replay exercised public HTTP reads, SQLite price processing and
JetStream stream-side jobs. A held OpenSea offers cursor still allowed the first listing
to appear in 103 ms. The 2,316 captured VVV listings settled in 14.93 seconds and the
998 captured OpenSea offers in 3.07 seconds. During a settlement stall, 256 accepted
changes for 128 IDs occupied 192,914 raw bytes and 208,274 normalized bytes. JetStream
held zero price messages. An independent withdrawal settled during the stall and the
market caught up with 128 additional orders in 1.43 seconds. These timings describe
one disposable replay.

The real-broker failure check archived 1,048,480 original bytes on a broker
with a 1,048,576-byte limit. It checked the stored digest and the original
consumer's ACK floor. Missing-original, digest-mismatch and failed-storage
paths use fault injection. Inline evidence has one retained copy per original
delivery until an operator verifies repair. An archive write failure keeps
the original in JetStream and raises a custody alert. Filesystem headroom and
the archive inspection are the early warnings for accumulating unrepaired work.

The gate for repeat reads seeds 100,000 applied and previously validated bids.
It requires zero new changes, broker publications and validation demand after
the full repeat read. The separate real-queue replay also accepts captured
OpenSea offers. Use public response fixtures and a disposable pinned broker.

```sh
OPENSEA_RECONCILE_TEST_NATS_BINARY=path/to/nats-server \
ORDERBOOK_VVV_CAPTURE=path/to/vvv-state.json \
ORDERBOOK_OPENSEA_CAPTURE=path/to/opensea-offers.json \
yarn workspace @artgod/indexer test:passive-markets
```

The following VVV runtime results are historical Chromium-reader qualification.
With the SQLite processing stages, the staged Linux desktop runtime and freshly built
worker bundles in the cached Compose image both returned 301,350,000,000,000 wei
for VVV token 12112 without an OpenSea key, with 2,068 priceable routes. Starting the
staged price workers and HTTP server with the fixture broker already stopped produced
the same public price from a fresh live fetch.

In earlier Linux qualification, the Compose image and the extracted Debian and AppImage bundles
ran their scheduler, reconciler, raw ingest worker, Orders worker and public
HTTP server on disposable SQLite. VVV was live. With OpenSea explicitly
enabled and its key absent, the public token-card endpoint returned
301,350,000,000,000 wei for token 118. The committed Compose build at
`0ed4ed1a` used the deployment's NATS 2.10.29 and settled 2,299 changes
with zero outstanding. Two reads in the earlier Compose comparison reused
the same Chromium processes and added zero order changes on the second pass.

The extracted desktop bundles used their own Node 24.22.1, NATS 2.14.9 and
Chromium headless shell. The AppImage used the documented `NO_STRIP=1`
build option for Fedora `.relr.dyn` libraries. The UI journey uses Playwright
fixtures. The cash-term and throughput checks use captured OpenSea data.
