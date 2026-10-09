The security gate uses the production native issuer, broker configuration renderer,
TypeScript TLS options, and worker consumer adapter against the pinned NATS 2.14.7
binary. It runs only in new directories under the active worktree's `tmp/`; no
application database, wallet, host trust store, or indexer network worker is used.

Prepare two distinct runtime generations with unused loopback ports:

```sh
cargo run --locked --offline --manifest-path src-tauri/crates/artgod-runtime-authority/Cargo.toml --example nats_fixture -- "$PWD/tmp/nats-security-prior" 45563 artgod-test 1
cargo run --locked --offline --manifest-path src-tauri/crates/artgod-runtime-authority/Cargo.toml --example nats_fixture -- "$PWD/tmp/nats-security-current" 45564 artgod-test 1
yarn workspace @artgod/indexer test:nats:security "$PWD/tmp/nats-production-2.14.7/nats-server-v2.14.7-linux-amd64/nats-server" "$PWD/tmp/nats-security-current/manifest.json" artgod-test 1 "$PWD/tmp/nats-security-prior/manifest.json"
```

The binary is staged by the maintained desktop sidecar preparation workflow; its
official release checksum must already have been verified. Use fresh fixture names
for each complete run. The command fails if required arguments are absent. It retains
the broker log and `nats-security-evidence.json` next to the current manifest.
Certificates and private keys remain in the fixture directory and must not be copied
into documentation evidence.

The assertions cover authenticated role positives, ordinary-role stream-management
denial, queue and inbox isolation, consumer-filter substitution through an allowed
API subject, wildcard broadening of an existing consumer, actual worker consumer
updates, token/lifecycle queue delivery, pending/removed maker-publication recovery,
explicit publish/subscribe denial for zero-rights roles, and missing-client,
wrong-server, plaintext, and previous-generation TLS
negatives. The production broker ACL is generated with `yarn security:generate` and
checked with `yarn check:runtime-security`.
