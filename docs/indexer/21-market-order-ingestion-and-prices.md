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
Failures back off under that fetch ID. The normal VVV refresh interval is 15
minutes. A browser starts on first use and closes with the reconciler. The VVV
reader checks the complete public orders array and transfers it from Chromium
in pages of 100. Its 64 MiB decompressed response limit allows over four times
the 15,121,020-byte captured response used for qualification.

OpenSea accepts a listing while the offers cursor is still open. Both cursors
must finish for the exact book before absence can be inferred. Intake compares
the most recent applied placement and its own pending observations, including
a creation still waiting to run. The signed expiry, confirmation time and
material change position have independent meanings. A completed poll can
confirm many placements with one market timestamp. An omitted placement
cannot gain a new confirmation while its withdrawal is in flight.

Intake writes the change and a reference publication in one SQLite transaction.
The offchain ingest worker normalizes the named change, retains the terms and
forwards its reference directly to Orders. A plain withdrawal uses
`order-lifecycle-updates`. Other changes and ready seller replacements use
`orders-upsert`. Orders checks the delivered positions against committed
placements and settles each group with its seller price update. Activities
creates permanent daily rows. Publication receipts can be removed after
broker acceptance, including when a consumer has already acknowledged.

For an identified OpenSea stream listing or sale, the stream worker commits
the applicable listing activity or seller recheck to the SQLite outbox in the
same transaction as price intake. An unchanged price still permits the event
job. If price intake is full, the stream worker queues the event job and makes
a new price read due. The domain worker publishes the queued envelopes to
JetStream. The offchain ingest worker normalizes the price reference, and the
domain worker handles the activity, seller recheck, and final price separately.

The outbox keeps one compact event envelope per source event and destination
until JetStream accepts it. The publisher retries with backoff across restarts
and then removes its row. Collection purge removes that collection's pending
publications. A prolonged broker outage with ongoing live events can grow
this backlog without a hard count limit. The first publication failure names
the event, both workers and the queue. In `inspect:orders --counts`, compare
`requiredStreamPublications` samples for outstanding jobs, envelope bytes
and oldest age by destination.
Check the domain worker and JetStream if that age keeps increasing.

A chain, exchange address, signed order hash and recovered signer establish
shared execution identity. Ordinary venue withdrawals remain scoped to one
placement. Full fills and protocol cancellations apply to the matching
execution. A protocol cancellation that precedes a listing uses the existing
expiry and reorg-aware retirement store. It keeps one marker per chain,
exchange and hash for a captured cancellation. Unknown expiries use the
24-hour window. A later verified sighting can supply the signed expiry.
Older inline jobs retain their
original admission time and local collection identity. Purging and
bootstrapping the same contract creates a new local identity.

## Price selection

Each token selects its own lowest eligible buyer cost before listed counts,
sorting and pagination. Native ETH and the configured WETH are comparable at
1:1. The winning route supplies the currency, venue, confirmation time and
marketplace link. VVV opens the selected NFT on the verified 111K floor using
`?item=<token ID>`. A collection-wide offer viewed at collection level opens the floor.

Cash offers use seller proceeds after required fees. The canonical order keeps
the gross funding requirement. One verified execution counts once. Public
OpenSea offers using its pinned mainnet signed zone and a zero zone hash retain
their optimistic quote. An open
offer with usable terms remains visible during validation. An uncertain signed
seller restriction stays identifiable in the collection book and is excluded
from seller quotes. The unsigned VVV counterparty field does not impose a
signed restriction.

## Admission and recovery

Intake checks durable unfinished **changes per market**. The first 128 admit
unrelated new orders. Corrections, withdrawals and candidate replacements can
use the remaining capacity up to 256. Duplicate evidence creates no new
obligation. A reader under pressure waits briefly for settlement, then releases
the attempt with a short backoff. An incomplete read keeps its previous
cutoff. Other markets have independent admission. Live orders have no count
ceiling.

A short delivery has a 30-second attempt deadline and a shared generation
budget of five failures or 15 minutes. A fresh confirmation can resend an
unresolved change once per market interval, preserving its original ID, time
and position. Deterministic malformed evidence stays parked. After an operator
repairs the cause, a single quarantined change can be replayed explicitly.

```sh
yarn workspace @artgod/indexer inspect:orders --db "$ARTGOD_DB_PATH" --chain-id 1
yarn workspace @artgod/indexer replay:market-change --db "$ARTGOD_DB_PATH" --collection 7 --change 42
```

Successful settlement releases raw and normalized payloads. Indexed cleanup
retains settled receipts for up to 24 hours within targets of 100,000 per
market and 200,000 overall. Pending changes are excluded from receipt pruning.
The order inspection shows pending changes, distinct IDs, oldest observation
and quarantined references. Intake reports pressure per market. Backend
infrastructure health measures WAL allocation and filesystem headroom.
Offline recovery owns physical compaction.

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

Ordinary migrations retain tracked collections and adopt their existing
OpenSea orders into applied placements. Pending queue delivery and validation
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

At the selected limits, the VVV revision workload stopped at 256 changes for
one ID. It used 1,236,992 additional database bytes before normalization and
2,146,304 bytes with the terms retained. The pending raw outbox held 55,848
bytes of references. OpenSea used 692,224 and 1,077,248 database bytes. The
larger candidate retained 512 revisions and used 4,308,992 and 2,183,168 bytes
after normalization for VVV and OpenSea respectively. Unrelated new orders
stopped at 128 IDs with the selected setting. After normalization those orders
used 1,069,056 bytes on VVV and 536,576 bytes on OpenSea.

A Linux replay used a private NATS 2.14.9 WorkQueue stream, SQLite, the
production normalization and settlement handlers and the public token-card
handler. The workload contained 2,316 captured VVV listings. The comparison
target was settlement within 30 seconds with arrivals continuing. Limits of
128 and 256 unrelated pending changes settled the same workload in 17.24 and
18.27 seconds respectively. The smaller setting used less storage under a
stall. These individual measurements have run-to-run variation. The earlier
15.35-second result in the design came from a different implementation and
deployment.

With settlement stopped and normalization still running, the real broker test
held 256 changes for 128 IDs. SQLite retained 192,914 bytes of source evidence
and 202,898 bytes of normalized terms. JetStream held 256 references occupying
87,040 bytes and zero publications were waiting in the outbox. The other
collection's withdrawal settled during the stall. After settlement resumed,
128 further orders arrived and the book caught up in 766 ms. Source acquisition
and each short handler used one active slot per subscription.

A separate run delivered the first OpenSea fixture price over the public API in
56 ms while its offers cursor was held open. The first captured VVV price appeared at 127 ms and all 2,316 listings
settled in 15.38 seconds. The first captured OpenSea seller quote appeared at
70 ms and all 998 offers settled in 2.91 seconds. The publisher
observed the raw broker ACK before recording its own confirmation. An
independent fetch wake and 2,216 normalized updates published while more than
100 changes were outstanding.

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


On Linux, the Compose image and the extracted Debian and AppImage bundles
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
