The `installed_fixture` example runs the production native gateway/session authority,
installed backend, and bundled NATS against a synthetic directory inside worktree
`tmp/`. It never invokes Tauri, opens a wallet or changes host trust. The default
security check starts no indexer network workers. Build it with:

```sh
cargo build --offline --manifest-path src-tauri/crates/artgod-runtime-authority/Cargo.toml --example installed_fixture
```

Pass one JSON configuration file with `directory`, absolute `nodeBinary`,
`backendArtifact`, `maintenanceArtifact`, `natsBinary`, `environment` (the complete
explicit fixture environment), `chainId`, and `streamPrefix`. Supply fresh synthetic
database/media paths and explicit `TMPDIR`/`SQLITE_TMPDIR` inside that fixture;
the driver clears child environments. The maintained Linux runner checks those
two variables on its own backend child after launch and restart without logging
other process-environment values. The driver forces installed security mode, issues production
epoch identities, provisions streams through the installed maintenance artifact,
and requires authenticated NATS and backend readiness. Child logs stay in private
epoch directories. Tests retain their temporary artifacts for diagnosis.

Only the packaged orderbook check sets `orderbookWorkers` to true. After backend
readiness, the native driver starts the reconciler, its scheduler, offchain ingest,
domain and dead-letter workers alongside the supplied maintenance artifact.
Each gets its own installed role and private stdin. The check admits a session
with only catalog read access and verifies a token card through trusted HTTPS.
Run the offline check against staged Linux resources from the repository root

```sh
runtime="$PWD/src-tauri/resources/runtime"
yarn node --import tsx indexer/scripts/qualify-packaged-orderbook.ts \
  "$runtime" "$runtime/node/node" "$runtime/nats/nats-server" \
  "$PWD/tmp/packaged-orderbook" --offline
```

The offline collection has no market binding or completed bootstrap. Omitting
`--offline` selects the manual live VVV listings check. Both use disposable
SQLite data and an empty OpenSea key. Neither exercises a Chromium renderer.

Control uses bounded, newline-delimited JSON on private stdin/stdout pipes. The
first response is `{event:"ready",status:{...}}`. Commands are `status`, `admit`
with `challenge` and `scopes`, `revoke` with `sessionId`, `revokeAll`, `restart`, and
`stop`. The synthetic `restart` command accepts optional `absoluteSeconds`
and `idleSeconds` to exercise session deadlines and cookie lifetime under
a different policy. Omitting them uses the default settings.
Each reply is `{ok:true,result:...}` or `{ok:false,error:...}`. Admission
records the selected permissions in native memory and returns an empty result.
The additional
`biddingBootstrap` command issues a synthetic credential for the fixed bidding
service role. The runner must never print or persist either reply, expose bidder
credentials to the browser or include them in test diagnostics. Status contains only public origin,
issuer metadata, session handles/scopes, and managed child PIDs.

The browser saves a job via the installed Backend. Trading's authenticated NATS
listener wakes its command reconciler. The strategy uses an in-memory marketplace
and records the synthetic order in the same disposable SQLite store. The browser
reads the order and pauses the job while Trading is stopped. A fresh reconciler
starts with no enabled jobs and drains the cancellation. The fixture uses no
wallet and sends no marketplace or Ethereum requests.

The browser runner may enroll `browser-root.pem` only in isolated test NSS/profile
stores, using the maintained identity browser-test namespace pattern. It must not
disable certificate verification. Use the displayed pairing challenge, request
native admission and wait for the originating page to connect in place.
The runner also checks a second profile and stale codes in overlapping tabs.
Use `--firefox` after the broker path to include Firefox on Linux.
Restart preserves the origin and synthetic database but replaces the
epoch and rejects prior cookies. EOF stops the fixture; a hard-killed driver closes
the actual backend liveness pipe and the native NATS guard pipe.
