The security gate uses the production native issuer, broker configuration renderer,
TypeScript TLS options, and worker consumer adapter against the manifest-pinned NATS
binary. It runs only in new directories under the active worktree's `tmp/`; no
application database, wallet, host trust store, or indexer network worker is used.

Prepare two distinct runtime generations with unused loopback ports:

```sh
cargo run --locked --offline --manifest-path src-tauri/crates/artgod-runtime-authority/Cargo.toml --example nats_fixture -- "$PWD/tmp/nats-security-prior" 45563 artgod-test 1
cargo run --locked --offline --manifest-path src-tauri/crates/artgod-runtime-authority/Cargo.toml --example nats_fixture -- "$PWD/tmp/nats-security-current" 45564 artgod-test 1
yarn workspace @artgod/indexer test:nats:security "$ARTGOD_TEST_NATS_BINARY" "$PWD/tmp/nats-security-current/manifest.json" artgod-test 1 "$PWD/tmp/nats-security-prior/manifest.json"
```

Set `ARTGOD_TEST_NATS_BINARY` to the binary staged by the maintained desktop runtime
preparation workflow; its
official release checksum must already have been verified. Use fresh fixture names
for each complete run. The command fails if required arguments are absent. It retains
the broker log and `nats-security-evidence.json` next to the current manifest.
Certificates and private keys remain in the fixture directory and must not be copied
into documentation evidence.

The assertions cover authenticated role positives, ordinary-role stream-management
denial, queue and inbox isolation, maintenance provisioning, denial of consumer
creation and updates for all nine consuming roles, token/lifecycle queue delivery,
pending/removed maker-publication recovery,
explicit publish/subscribe denial for zero-rights roles, and missing-client,
wrong-server, plaintext, and previous-generation TLS
negatives. The production broker ACL is generated with `yarn security:generate` and
checked with `yarn check:runtime-security`.

The gate checks delivery and ACK progress after a same-epoch worker reconnect.
It also simulates saved delivery addresses on the pinned broker. It leaves one
sync job unacknowledged and another queued on a legacy inbox, and a bidding
wake-up pending on a previous generation's inbox. The production adapters must
resume the original durables and advance their ACK floors while direct
subscriptions to the old addresses remain denied. The offline packaged
orderbook check also restarts the workers on the same store with a new identity.

The venue checks deliver OpenSea and VVV fetches from the scheduler and a VVV
fetch from collection activation. Both readers use their original chain-scoped
durable names. Raw stream events reach offchain ingest directly or through the
domain drainer. Ingest can reread original bytes before acknowledgement. NATS
scopes this lookup to the entire jobs stream. The gate checks that ingest cannot
purge jobs or read trading signals.

Sync, domain, bootstrap, collection-extension, OpenSea stream and offchain ingest
can each wake the domain drainer. A sync worker cannot subscribe to those wakes,
wake a different namespace or bypass SQLite to publish token updates. The gate
also verifies standalone extension stats and legacy inline order delivery, and
denies gap subjects for main-only event and failure queues.

The same gate exercises main and gap-work delivery through the production worker
adapter and authenticated RPC allocation across all six participating roles. RPC
allocation uses a separate protocol inbox on each native role connection. Only the
scheduler serves it. The scheduler allocates locally for itself. Other roles can
publish requests only on their own action subjects. The scheduler verifies the
reply address against the requesting role and epoch. Static permissions limit
budget replies to six dedicated prefixes. The gate checks that receiving a
request grants no extra publication rights. Source/public behavior is tested
separately by unit tests.
The domain-role probe also uses a fresh migrated SQLite store, actual sync-range
commits and the production outbox drainer. It consumes six range projection jobs,
four raw collection/global maker hints across main/gap work, and four durable
maker continuations. Continuations are intentionally promoted to main work by
the owning maker contract. All eight queue/work-class consumers have persisted
receipt counts and acknowledgement checks. The probe executes two real activity
projections and four empty-order maker completions. It also verifies a retained
publication after injected acceptance-reply loss, database/connection reopen and
broker deduplication. `domain-outbox-evidence.json` records those assertions.

Orders/metadata and raw-maker delivery use receipt handlers; this is not complete
domain projection, populated-order/RPC, abrupt-process-crash, gap/reorg cursor or
deduplication-window-expiry qualification. No blockchain RPC or live application
state is used. Startup maintenance is trusted to choose the consumer settings
inside management payloads. Workers can only inspect and bind their assigned
consumers and acknowledge deliveries.
