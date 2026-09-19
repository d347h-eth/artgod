# Pinned text peer adapter

This is a bounded reuse gate for the common application authority. It has no
production routes, chat UI, peer directory, discovery, message database or public
service. Native installed scope choices omit chat until a feature composes it.

`TextChatApplication` accepts the existing effect-admission port and its separate
session-validation port. A send is admitted before the peer adapter receives the
immutable message. Read subscriptions validate before each delivery and during
idle periods. Validation creates no effect receipt and does not refresh session
idle time. Revocation rejects new admissions and closes the subscription; a
message already validated may finish delivery across revocation. It does not
retract a message already sent or close peer connections shared by other users.

`PinnedTlsTextTransport` receives independently supplied local peer credentials
and an explicit peer allowlist. Each peer has a numeric network endpoint, an
expected DNS name, an issuer, and exact SHA-256 leaf pins for its separate server
and client certificates. TLS 1.3 verifies the chain, server name and EKUs before
the additional pin check. The adapter never accepts `RuntimeBootstrap` or sends
browser sessions, broker credentials or native service credentials to a peer.
See Node's [TLS identity verification contract](https://nodejs.org/docs/latest-v24.x/api/tls.html#tlscheckserveridentityhostname-cert).

The domain accepts bounded UTF-8 text and message UUIDs. The adapter's strict
wire parser accepts only text frames and transport acknowledgments; additional
fields, command variants, invalid UTF-8 and oversized frames close the channel.
Strings containing JSON, HTML or command-looking text remain plain data. There
is no dispatch or evaluation function. Explicit peer, connection, frame, rate,
write-buffer, pending-send and subscriber queue limits bound resource use.

A transport acknowledgment means the authenticated peer accepted the frame,
not durable storage or human delivery. A lost acknowledgment reports uncertainty;
the adapter does not retry automatically. Persistent delivery, deduplication,
certificate provisioning/rotation and a real chat product remain future work.

## Reproduce the security gate

```sh
cargo build --offline --manifest-path src-tauri/crates/artgod-runtime-authority/Cargo.toml --example text_chat_fixture --target-dir tmp/runtime-authority/target
yarn workspace @artgod/backend test src/application/use-cases/chat/text-chat.test.ts
yarn workspace @artgod/backend exec node --import tsx scripts/verify-text-chat-security.ts
```

The maintained fixture starts the production native authority on loopback and
composes chat scopes only inside that fixture. Separate synthetic peer issuers
come from the production identity crate. The Node harness uses the native
backend service certificate for authority calls and separate peer certificates
for two actual TLS streams. It checks scopes, idle/per-message revocation,
same-issuer pin mismatch, wrong issuer, missing certificate, server pin mismatch,
and hostile frames. No live database, broker, wallet or host trust is opened.
Private fixture material and diagnostics stay under the worktree's `tmp/`.
