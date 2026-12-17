# Wallet Keystore and Bot Unlock Model

This document defines the canonical desktop wallet custody model for ArtGod.
It covers private-key import/export/remove, encrypted local keystore storage,
native secret-entry flows, and the single-frame secret handoff and parent-liveness
channel used by trading bot runtimes.

This is intentionally stricter than a typical desktop wallet UX.

The current implementation follows Foundry-like operational semantics:

- import existing private keys only
- keep keys encrypted at rest
- prompt for the passphrase each time a wallet is unlocked
- keep decrypted keys out of normal app state
- treat process restart as a fresh lock boundary

The storage and crypto path aligns with Foundry/Paradigm primitives while
keeping ArtGod-owned bounds explicit:

- standard Ethereum keystore JSON files at rest
- the source-pinned `eth-keystore` decrypt primitive with immediate zeroizing ownership of returned plaintext
- k256 scalar validation and Alloy address derivation after decrypt
- a source-pinned `eth-keystore` writer with explicit ArtGod-owned scrypt work parameters
- the same bounded unlock behavior at the desktop core-process boundary

ArtGod still keeps its own wallet metadata index for UI and bot assignment state.

Related docs:

- `docs/ui/00-user-perspective-and-language.md`
- `docs/ui/01-interaction-guidelines.md`
- `docs/desktop/01-tauri-build-and-runtime.md`
- `docs/desktop/02-runtime-registry-maintenance.md`
- `docs/diagrams/00-desktop-components.md`
- `docs/trading/01-bidding-runtime-and-jobs.md`
- `docs/desktop/07-local-runtime-trust.md`

## Decision Summary

ArtGod uses a hybrid desktop model:

- wallet listing, labels, addresses, and bot assignment live in the privileged admin UI
- raw private-key entry, passphrase entry, and plaintext export display do not live in the WebView
- those secret-entry flows are owned by Rust via a dedicated native secret-prompt helper sidecar
- encrypted wallet storage is owned by Rust and kept in desktop app-data as standard Ethereum keystore JSON files, outside backend/indexer SQLite
- trading bot runtimes receive decrypted key material only once at startup in one
  framed stdin write; Rust retains the pipe afterward only as a parent-liveness
  lease
- bidding starts receive a native-reviewed mandate in that frame. Its start
  policy fixes the WETH allowance, approval and onchain cancellation fee limits,
  nonce policy and trait-offer trust. The collection list records the startup
  review. Connected Userland owns subsequent changes to jobs and bid limits.
- one composition-owned coordinator permits only one native wallet prompt across
  import, export, remove, and bot unlock flows at a time
- any bot restart requires a fresh passphrase prompt

This design explicitly rejects all session unlock caching.

## Alignment With Foundry, Alloy, and Geth

ArtGod does not use a custom wallet cryptography format. A future change would
require a compelling security reason that established Ethereum V3
implementations and primitives cannot satisfy.

Current implementation:

- use standard Ethereum keystore JSON for secret storage
- use the source-pinned `eth-keystore` primitive for decrypt operations and immediately wrap its returned plaintext allocation in `Zeroizing`
- use k256 `SecretKey` for scalar validation and public-key derivation, then Alloy's public-key address helper
- use the same underlying `eth-keystore` construction through a narrow, source-pinned explicit-parameter writer
- own the production scrypt work policy in the source-pinned writer rather than in Admin or environment configuration
- keep an ArtGod-owned metadata index for label, assignment, and status

This keeps ArtGod aligned with the standard Ethereum V3 format and Foundry-compatible decrypt path without inheriting the upstream writer's weak default work factor.

### Direct Implementation Comparison

The remediation was reviewed directly against exact upstream sources on 2026-07-12:

- Foundry [`v1.7.1` at `4072e48705af9d93e3c0f6e29e93b5e9a40caed8`](https://github.com/foundry-rs/foundry/tree/4072e48705af9d93e3c0f6e29e93b5e9a40caed8), released 2026-05-08
- Geth [`v1.17.4` at `36a7dc72e96b3f42846be925cfeb2fad18489917`](https://github.com/ethereum/go-ethereum/tree/36a7dc72e96b3f42846be925cfeb2fad18489917), released 2026-06-22

Supplemental checks against Foundry master
[`61a1bb421e4aa5c4ce38da57f5e9064b0aff3330`](https://github.com/foundry-rs/foundry/tree/61a1bb421e4aa5c4ce38da57f5e9064b0aff3330)
and Geth master
[`3ab52d837d7baec73b53cdfbdb3bfb5fee6a81fe`](https://github.com/ethereum/go-ethereum/tree/3ab52d837d7baec73b53cdfbdb3bfb5fee6a81fe)
confirmed the same relevant behavior.

Foundry uses the same Ethereum V3/Alloy read path but still writes the weak
`eth-keystore` default. Geth does not patch scrypt: it owns a parameterized
keystore wrapper around the unmodified Go scrypt implementation and uses
`N=2^18`, `r=8`, `p=1`, `dklen=32` as its standard profile. ArtGod likewise
keeps the scrypt primitive unchanged; the source-pinned patch restores the
missing parameter control in the Rust wrapper and enforces the Geth-standard
profile on every ArtGod writer path.

The detailed source, dependency, and before/after inventory is recorded in the
[`eth-keystore` patch record](../../src-tauri/vendor/eth-keystore/ARTGOD-PATCH.md).

## Scope

This specification covers:

- importing one or more existing EVM private keys into the desktop app
- exporting a stored private key back to plaintext on explicit operator request
- removing a stored wallet
- assigning wallets to the operator-visible `bidding` bot runtime
- decrypting a wallet only for explicit export or bot startup
- keeping wallet storage and runtime wiring local-only

This specification does not cover:

- wallet generation
- mnemonic generation or mnemonic import
- browser userland wallet management
- backend HTTP wallet APIs
- remote custody or synchronized cloud state
- unattended bot restart with cached secrets
- session unlock TTLs, temporary unlock windows, or background auto-unlock

The internal bot-kind and containment contracts also recognize `sniping`, and a
bundled recipient currently proves the generic handoff/liveness path. The Admin
surface deliberately hides it because no sniping strategy or operator workflow
is implemented. It is retained infrastructure, not a product capability.

## Core Security Invariants

These are hard rules, not suggestions.

1. Raw private keys must never enter the unprivileged browser userland UI.
2. Raw private keys must never be stored in backend/indexer SQLite.
3. Raw private keys must never be written to `.env`, process env, CLI args, or logs.
4. Raw private keys must never be sent over backend HTTP routes.
5. Raw private keys must never be stored in browser storage (`localStorage`, `sessionStorage`, IndexedDB).
6. Raw private keys must never be rendered inside the Tauri WebView.
7. Raw private keys may exist only in:
   : the native secret prompt
   : Rust keystore service memory during import/export/unlock
   : bot runtime memory after the single-frame startup handoff
8. Every bot start and every bot restart is a fresh unlock event.
9. There is no session unlock cache, no unlock TTL, and no silent reuse after restart.
10. If decryption or prompt flow fails, the bot remains stopped and locked.
11. The bot recipient is a fixed bundled Node/loader/artifact launch snapshot
    resolved before the prompt; Admin configuration cannot redirect it.
12. Release builds verify the exact key-bearing runtime code and dependency
    file set against hashes embedded in the Rust desktop executable before
    prompting.
13. Key-bearing Node processes clear the parent environment and receive only
    the frozen, Rust-resolved ArtGod child-process map.
14. Rust derives the native bidding review from the frozen process config and
    the backend's current accepted policy. A recovery-only start with no
    enabled jobs requires outstanding signing work and grants no placement,
    cancellation or transaction authority.
15. Before signing each offer, the installed bot must validate the approved
    chain, allowance and trait-offer trust, the current job revision, ArtGod
    collection ID, contract, OpenSea slug, target, quantity and per-NFT ceiling.
    Backend must grant a lease for that exact order. Approval and onchain
    cancellation use separate fee caps and the native nonce policy.
16. Native wallet prompts are serialized by one composition-owned coordinator;
    overlapping requests fail closed instead of opening independently. Every
    helper is contained before request bytes, retains stdin as the portable
    desktop-liveness lease, and is killed and reaped before that coordinator
    lease is released.
17. Every bot start owns one monotonic lifecycle generation from before dependency
    stabilization through prompt, decrypt, process publication, and secret
    handoff. Stop or core shutdown cancels that generation and prevents stale work
    from becoming active.
18. A bot process must not outlive the desktop parent. The retained stdin lease
    provides the portable liveness boundary, reinforced by platform process
    containment where available.
19. Production prompt responses must follow one bounded stdin request and native
    interaction. Environment variables cannot submit a helper response. The
    helper must close without success when stdin reaches EOF or errors and must
    reject any byte after the one request.
20. The Tauri process and native prompt helper must install supported current-
    process dump hardening before accepting wallet secrets.
21. Sensitive Unix child preparation must set both core limits to zero, and the
    key-bearing Node command must include `--disable-sigusr1` exactly once.

## Threat Model

This design is intended to reduce exposure to:

- accidental secret exposure through the Admin DOM, frontend state, logs,
  environment variables, command-line arguments, SQLite, or ordinary crash
  files
- read-only local filesystem disclosure of encrypted keystore material at rest
- untrusted Userland browser sessions, extensions, or raw loopback clients that
  invoke bidding-job mutation routes
- malformed, stale, duplicated, wrong-chain, or out-of-policy placement jobs
- policy or config drift between native review, decryption, secret handoff,
  Node startup, and active runtime state
- OpenSea SDK behavior that requests signing authority outside the restricted
  offer and offchain-cancellation surface
- parent shutdown, process death, task cancellation, or failed secret handoff
  leaving a key-bearing child process alive
- a dry-run path accidentally reaching a live signing operation
- inherited Node environment variables reopening code injection or inspector
  startup

Raw secret entry and reveal remain outside the WebView, and Tauri command
results never carry raw secrets. That is an exposure-reduction design fact, not
a claim that this boundary defeats arbitrary code execution in the privileged
Admin WebView or Tauri core.

This design does not claim to protect against:

- arbitrary code execution in the privileged Admin WebView or Tauri core
- a malicious or dishonest operator-selected RPC; public-alpha operation
  assumes the operator selects truthful endpoints
- direct writes to ArtGod SQLite, app-data, or keystore files; those are
  host-compromise capabilities in this local-only model
- same-user debugger, `ptrace`, or process-memory access
- aggregate strategy abuse across multiple offers within the accepted job
  and native startup limits
- continued exposure from existing orders or allowance after a bot stops, a
  process dies, or a mandate generation ends; ArtGod does not automatically
  cancel those orders or revoke that allowance
- protection of more WETH or ETH than the operator intentionally funds into
  the dedicated bidding wallet
- a fully compromised machine
- root/admin-level local malware
- kernel compromise
- hardware keyloggers
- OS screenshots or screen recording outside app control

Release builds separately validate the exact key-bearing runtime file set and
hashes against a manifest embedded in the desktop executable. That check fails
closed on runtime-only modification, missing or unexpected files, and symlinks;
it does not protect against an attacker able to replace both the trusted desktop
executable and its staged runtime closure.

The objective is to make the wallet boundary materially narrower and more auditable, not to solve full host compromise.

The installed gateway requires an authorized browser session for bidding
changes. Arbitrary script executing in that session can use its granted
permissions, including creating or changing jobs during an offer-capable run.
Limits apply to each offer. There is no aggregate strategy budget. Backend
checks exact-token membership in the displayed collection scope. The signer
compares the final order against the current accepted job and native limits.

Pausing or archiving a job can request cancellation of a tracked offer.
An explicit cancellation command can spend gas within the native cap if
OpenSea requires immediate onchain cancellation. A zero cap disables that
fallback. Automatic retries always use free offchain cancellation.

Existing signed OpenSea orders and the onchain conduit allowance survive bot
stop, process death, and mandate-generation end. ArtGod does not promise
automatic order cancellation or allowance revocation. The operational
assumption is a dedicated bidding wallet funded only with the WETH and ETH the
operator is prepared to expose to alpha automation risk.

## Why Hybrid Instead of WebView-Only

Even with a strict CSP and a minimal admin bundle, a WebView-only design still leaves the highest-value secret-entry path inside:

- frontend dependencies
- DOM/input handling
- Tauri JS bridge payloads
- general-purpose app state

That is the wrong place to keep the most sensitive flow if the project is deliberately aiming for paranoid custody.

The hybrid model keeps:

- WebView for non-secret control-plane UX
- Rust-only prompt path for raw secret entry and reveal

This reduces the number of layers that can mishandle a raw private key.

## High-Level Architecture

```mermaid
flowchart LR
    U[User]
    W[Admin UI<br/>Tauri WebView<br/>metadata only]
    C[Tauri Command Adapter]
    P[Native Secret Prompt Helper<br/>Rust only]
    K[Rust Keystore Service]
    S[(Wallet Store<br/>app-data)]
    B[Bot Supervisor]
    N[Node Bot Runtime]

    U --> W
    W --> C
    C --> P
    C --> K
    K --> S
    C --> B
    B --> N
```

Boundary rules:

- WebView can request wallet operations, but it never receives raw private-key material.
- Secret prompt helper is the only UI surface allowed to capture or reveal raw secrets.
- Keystore service is the only component allowed to encrypt/decrypt wallet files.
- Bot supervisor is the only component allowed to hand decrypted key material to Node bots.

## Component and Process Ownership

ArtGod uses three distinct component roles for wallet and bot startup flows.

### 1) Tauri Wallet/Bot Commands

These are part of the main Tauri core process.

Responsibilities:

- receive admin UI requests over Tauri IPC
- map transport DTOs into use-case input
- call the Rust keystore service or bot supervisor
- return sanitized status back to the WebView

These commands are inbound adapters only.
They are analogous to the existing runtime commands in `src-tauri/src/lib.rs`.

Desktop composition creates the wallet command state first and derives bot
command state from it. Both therefore share the same prompt adapter and prompt
coordinator; importing, exporting, removing, and unlocking cannot open
independent native wallet prompts concurrently.

### 2) Rust Keystore Service

This is also part of the main Tauri core process.

Responsibilities:

- list wallets from metadata
- import wallets
- export wallets
- remove wallets
- unlock a wallet for bot startup
- call the source-pinned `eth-keystore` implementation for encryption and decryption, then use k256 to validate recovered key material and Alloy to derive its address from the public key
- own all plaintext key handling inside the main app process

This is the core business service for wallet custody inside the desktop app.

### 3) Secret Prompt Helper

This is a separate bundled Rust sidecar process.

Responsibilities:

- collect raw private keys and passphrases through a native UI
- show plaintext export reveal UI
- communicate prompt results back to the main Tauri process over stdio

It does not own keystore files, metadata, or bot supervision.

## Bounded Unlock Behavior

Bounded unlock behavior in ArtGod means:

- the main Tauri core process does not keep a reusable unlocked wallet session
- the prompt helper returns the passphrase only for the current operation
- the Rust keystore service decrypts only for that operation
- the passphrase and decrypted key are dropped from the main Rust process as soon as the operation completes

For import, the bounded operation is:

- collect private key and passphrase
- encrypt and persist keystore
- drop plaintext buffers

For export, the bounded operation is:

- collect passphrase
- decrypt key
- reveal once in the helper
- drop plaintext buffers

For bot startup, the bounded operation is:

- reserve the bot's next lifecycle generation before any asynchronous work
- resolve and freeze the trusted bundled bot recipient before prompting
- collect passphrase
- revalidate core health, runtime config, wallet assignment, and canonical
  bidding authorization after the prompt
- decrypt key
- repeat the same revalidation after decrypt
- publish the generation-tagged controller before releasing its worker to spawn
- attach platform process containment before writing the secret
- send one exact frame over stdin/pipe and retain the now-idle writer as the
  parent-liveness lease
- drop plaintext buffers in the main Rust process

The handoff uses secret-envelope version 4. Bidding metadata must contain the
complete `startPolicy` (including `onchainCancelMaxGasFeeWei`); version 3 and
missing-policy frames are rejected without a compatibility path. Sniping
metadata still rejects bidding-only fields.

Important:

- the running bot still keeps the key in its own process memory for as long as the bot is active
- bounded unlock applies to the keystore boundary in the main desktop process, not to the live bot runtime

## Runtime Boundary Model

ArtGod desktop treats the runtime as two groups:

### 1) Core Composition

This is the existing always-on local stack:

- NATS
- backend
- indexer workers

Current fail-fast behavior is appropriate here.

### 2) Trading Bots

These are desktop-managed optional runtimes:

- `bidding`, which is the current operator-visible runtime
- the internal `sniping` recipient scaffold, which has no strategy or Admin
  workflow and is not a current product capability

Bots must not share the same restart policy as the core composition.

Current behavior:

- a bot failure must not tear down the full core composition
- the supervisor can stop a bot when a declared critical dependency becomes
  unhealthy; the current bot specifications declare no process-specific
  dependencies, so core-generation invalidation is the active dependency fence
- Stop remains available while a native authorization prompt or startup work is
  pending; it cancels that start generation and waits for the pending operation
  to unwind before completing
- an unexpected bot exit is reported as `error`; bots are not restarted
  automatically
- every later start reserves a fresh lifecycle generation and requires a fresh
  passphrase prompt

This keeps bot custody strict without making the entire desktop stack unusable.

## Wallet Storage Location

Wallet storage lives in desktop app-data under a Rust-owned directory, separate
from the shared application database.

Current layout:

```text
<app-data>/
  wallets/
    index.json
    <wallet-id>.json
    <other-wallet-id>.json
```

Why not backend/indexer SQLite:

- backend and indexer are Node runtimes with broader file/database access
- the admin UI can query Tauri directly, so backend does not need wallet reads
- keeping wallet storage outside shared database reduces accidental coupling and leak surface

## Wallet Metadata Model

`index.json` stores non-secret metadata only.

Current metadata fields:

- `walletId`
- `label`
- `address`
- `createdAt`
- `updatedAt`
- `keystoreVersion`
- `storageFormat`
- `assignedBotKinds`
- `status`

Metadata rules:

- address is not treated as secret
- labels are operator-defined and must be unique
- metadata must not include passphrases, ciphertext keys, plaintext key bytes, or recovery data
- metadata must be enough for the admin UI to list and manage wallets without querying Node services

## Ethereum Keystore File Format

ArtGod stores private keys using the standard Ethereum keystore JSON format
rather than a custom sealed file format.

Reason:

- this interoperates with Foundry's Ethereum V3 read path
- this lets ArtGod reuse the Ethereum V3 construction used by Alloy, Foundry, and Geth
- this avoids custom cryptography design and maintenance work
- this keeps the on-disk format recognizable and auditable

Implementation rule:

- use the source-pinned `eth-keystore` implementation for encryption and decryption
- take immediate `Zeroizing` ownership of the plaintext allocation returned by decrypt before constructing the zeroizing k256 scalar
- pass the compile-time ArtGod scrypt policy explicitly on every write
- do not reimplement keystore cryptography unless there is a compelling reviewed reason
- keep the Ethereum keystore file and ArtGod metadata file separate

Expected characteristics of the stored keystore file:

- JSON document
- standard Ethereum keystore structure
- versioned as part of the keystore format itself
- includes cipher/KDF parameters required for later decrypt
- contains no plaintext private-key material

## Cryptography Requirements

The keystore service must:

- validate private keys in Rust
- derive the wallet address in Rust
- use the source-pinned `eth-keystore` encryption and decryption primitives
- emit the exact ArtGod-owned scrypt work policy on every new import
- reject decrypted key material unless its derived address matches the stored wallet metadata
- zeroize passphrase and plaintext key buffers after use
- zeroize derived KDF key buffers after encryption and decryption
- enable zeroizing drop for the AES key schedule
- validate document shape and resource limits before running a KDF
- compare equal-length MACs with `subtle::ConstantTimeEq`

Current baseline:

- standard Ethereum keystore JSON
- the Foundry-compatible Ethereum V3 format and RustCrypto primitives inside `eth-keystore`
- passphrase confirmation on import
- strict tamper detection on decrypt
- decrypted private-key binding to the canonical stored wallet address

The implementation treats the Ethereum V3 format and the pinned
`eth-keystore` primitives as the source of truth for the file crypto path.
ArtGod owns wallet orchestration, metadata, runtime boundaries, and the work-factor policy.

### Private-Key Ownership and Memory Limits

`WalletPrivateKey` owns one exact-length `Zeroizing<Vec<u8>>` allocation.
Import decodes directly into that protected allocation. Decrypt immediately
wraps the library's returned allocation, validates the borrowed bytes through
k256 `SecretKey`, checks the wallet address, and returns the same protected
allocation. Native export formats directly into a preallocated
`Zeroizing<String>`, avoiding an intermediate plaintext hex string.

k256 owns and erases its scalar on drop. Alloy receives only public-key bytes;
its optional `k256` feature must remain disabled while it would enable the
vulnerable legacy arithmetic. `yarn cargo:crypto-check` checks the enabled
dependency graphs and the AES `zeroize` feature; see
[Rust security verification](../development/01-local-development.md#rust-security-patches).

These controls reduce secret copies and erase the buffers they own. They do
not guarantee that all process memory is erased: the unmodified scrypt 0.10
implementation leaves internal working buffers unwiped, and compiler spills
and dependency intermediates are outside these ownership guarantees. The
running Node bot also retains signing material for its lifetime. The
[vendored patch record](../../src-tauri/vendor/eth-keystore/ARTGOD-PATCH.md#bounded-reader-and-secret-memory-hardening)
records the dependency limitation and the exact hardening scope.

### Bounded Ethereum V3 Reader

The source-pinned reader validates the document before deriving a key. Its
policy is owned by `vendor/eth-keystore/src/validation.rs`:

| Input                 | Accepted limit                                                         |
| --------------------- | ---------------------------------------------------------------------- |
| File                  | At most 16 KiB, bounded during the read before JSON/hex decoding       |
| Format                | Version 3, `aes-128-ctr`, matching KDF label and parameters            |
| IV / ciphertext / MAC | Exactly 16 / 32 / 32 bytes                                             |
| Derived key / salt    | 32–255 / 1–64 bytes                                                    |
| PBKDF2                | `hmac-sha256`, `c >= 1`, `c * ceil(dklen / 32) <= 1,000,000`           |
| Scrypt                | Power-of-two `N >= 2`, valid RustCrypto parameters, both budgets below |
| Scrypt working memory | `128 * r * (N + p + 1) <= 268,437,504` bytes                           |
| Scrypt work           | `N * r * p <= 2,097,152`                                               |

The two scrypt budgets derive from the production writer profile, include its
scratch allocations, and also bound the parameterized writer. Checked integer
arithmetic rejects overflow. Unknown or ambiguous KDF parameter fields,
unsupported values and excessive costs fail without changing the keystore.
Files within these limits retain Ethereum V3 interoperability, including the
Foundry scrypt fixture and the published Ethereum PBKDF2 vector. A V3 file with
a higher work factor or larger salt/document is deliberately rejected by this
desktop reader.

### Scrypt Work Policy

The source-pinned writer owns one compile-time production policy through `ARTGOD_SCRYPT_KDF_PARAMS`.
The hardening changes both the parameter values and the production write path:

| Concern                    | Before hardening                                                               | After hardening                                                        |
| -------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `N`                        | `2^13` (`8,192`)                                                               | `2^18` (`262,144`)                                                     |
| `r`                        | `8`                                                                            | `8`                                                                    |
| `p`                        | `1`                                                                            | `1`                                                                    |
| `dklen`                    | `32`                                                                           | `32`                                                                   |
| Approximate scrypt memory  | 8 MiB                                                                          | 256 MiB                                                                |
| Parameter ownership        | Private upstream default inside `eth-keystore`                                 | Exported ArtGod policy in the source-pinned writer                     |
| Import encryption call     | Alloy convenience writer with no parameter input                               | Explicit in-memory writer receiving the ArtGod policy                  |
| Alloy convenience fallback | Weak upstream default                                                          | The same ArtGod policy, preventing an accidental bypass                |
| Production persistence     | Dependency wrote the destination file before ArtGod restricted its permissions | ArtGod serializes in memory and performs an atomic owner-private write |
| Unlock/export behavior     | Decrypt only                                                                   | Decrypt only; no migration or rewrite path exists                      |

Before hardening, the production call path was:

```text
AlloyKeystore::write_keystore
  -> PrivateKeySigner::encrypt_keystore
  -> eth_keystore::encrypt_key
  -> DEFAULT_KDF_PARAMS_LOG_N / DEFAULT_KDF_PARAMS_R / DEFAULT_KDF_PARAMS_P
     (N=2^13, r=8, p=1; dklen=DEFAULT_KDF_PARAMS_DKLEN=32)
  -> direct destination-file write
```

After hardening, the production call path is:

```text
AlloyKeystore::write_keystore
  -> eth_keystore::encrypt_key_to_keystore(..., ARTGOD_SCRYPT_KDF_PARAMS)
  -> serde_json::to_vec
  -> write_private_file_atomic
```

The after profile is Geth's [standard](https://geth.ethereum.org/docs/developers/dapp-developer/native-accounts), roughly 256 MiB profile.
The same parameters appear in the [Ethereum V3 scrypt test vector](https://ethereum.org/developers/docs/data-structures-and-encoding/web3-secret-storage/) and in a keystore sample committed in Foundry's tests; those samples demonstrate read compatibility, not Foundry's writer policy.
It exceeds the current [OWASP minimum](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) of `N=2^17`, `r=8`, `p=1`.
The values must not be exposed through Admin config or environment variables.

There are no persisted desktop ArtGod keystores that require preservation, so the implementation deliberately contains no legacy migration or compatibility path.
Unlock and export remain read-only keystore operations.

Development and test profiles optimize only the `scrypt` dependency so production-strength parameters remain practical in local checks.
The release profile has no special override and uses the same ArtGod KDF policy through normally optimized dependencies.
The Ethereum V3 cryptographic construction remains unchanged.

### Decrypted Wallet Identity Binding

Every successful decrypt derives the address from the recovered private key and compares it through the canonical wallet-address matching rule with the address stored in wallet metadata.
A mismatch is rejected at the shared Rust keystore adapter before key material can reach export, remove verification, or bot-unlock callers.
The trading runtime keeps its independent key-to-envelope-address check as defense in depth.

## Passphrase Policy

The wallet passphrase is part of the threat boundary.

Required policy:

- minimum 12 characters
- confirmation required on import
- hidden input in native prompt
- exact match required on unlock

Operator guidance:

- prefer a long unique sentence instead of a short password
- do not reuse exchange, email, or laptop login passwords

The implementation must reject weak empty/short input rather than merely warn.

## Native Secret Prompt Helper

Raw secrets must be handled by a dedicated Rust-only prompt path, not by the WebView.

Implementation shape:

- bundle a tiny helper binary with the desktop app
- register it as a Tauri sidecar
- launch it only from Rust through `ShellExt` for secret-entry or secret-reveal flows
- keep every `shell:*` permission out of every WebView capability
- pass only non-secret context in command arguments
- exchange structured request/response payloads over stdin/stdout pipes

The helper is responsible for:

- private-key input during import
- passphrase input during import
- passphrase input during unlock
- passphrase input during remove
- passphrase input and danger confirmation during export
- plaintext private-key reveal during export

The helper is not responsible for:

- storing wallet files
- decrypting wallet files long-term
- supervisor policy

Those remain in the main Rust runtime.

### Why a Helper Binary

Tauri itself is still a WebView application shell.
If the goal is to avoid web components for raw secret entry, the cleanest strict boundary is a separate bundled Rust-native helper with no JS dependency path.

This is not because the main Tauri core process is untrusted.
It is because:

- Tauri windows are WebView-driven UI surfaces
- Tauri's native dialog support does not provide a dedicated secure password-entry UI flow for this use case
- Tauri officially supports bundled external binaries as sidecars
- a sidecar gives ArtGod a minimal native UI process dedicated only to secret input/output

The main Tauri core process remains the trusted owner of wallet state and decryption logic.
The helper exists only to keep raw secret input and reveal out of the WebView.

The current helper is:

- visually minimal
- isolated from normal app UI
- small enough to audit
- free of telemetry and debug logging in release builds
- implemented as a tiny custom Rust window on `winit + softbuffer`
- rendered only from baked bitmap glyph constants generated at compile time by the helper crate `build.rs` from a pinned Cozette hi-DPI BDF asset
- free of runtime font parsing, system font lookup, and WebView involvement

## Prompt Helper Communication Model

The prompt helper talks back to the main Rust process over stdio.

Canonical model:

- non-secret action selection travels in command arguments
- structured request payloads may be written to helper stdin when needed
- structured result payloads are read from helper stdout
- stderr is treated as diagnostic only and must not contain secrets

Example directions:

- import
  : helper -> main app returns label, private key, and passphrase
- unlock
  : helper -> main app returns passphrase
- export reveal
  : main app -> helper sends plaintext key only after successful decrypt
  : helper -> main app returns acknowledgement on close

The helper never talks to the WebView directly.

The production helper reads one size-bounded request from stdin and validates
its action before opening native interaction. It has no environment-controlled
response path, test mode, or release feature that can supply import, unlock,
remove, export-confirm, or export-reveal output. Release-input tests reject the
retired environment keys and production environment-value reads; automation
must use test-only fixtures or protocol seams.

The prompt adapter is shared by desktop composition and admits one prompt at a
time across every wallet action. It resolves the canonical Tauri-bundled helper,
prepares and attaches shared sensitive-process containment, then writes the
bounded zeroizing request from a separate cancellable task. The process owner
retains stdin after flush, reads bounded zeroizing stdout/stderr, and owns the
only kill/reap path. Cancellation, timeout, protocol failure, blocked I/O, task
drop, app exit, and Bot Stop for unlock all finish process and I/O cleanup before
the global coordinator lease is released.

After reading the exact newline-delimited request, the helper watches that same
stdin before and throughout native interaction. EOF or read error means its
desktop owner is gone and closes the window without a success response; any
additional byte fails the protocol. UI completion and owner loss share one
atomic terminal decision. Forced closure scrubs input, validation, output,
render scratch, and export-reveal private-key state before destroying the
window. A bot lifecycle cancellation terminates its active unlock prompt; later
prompt output cannot revive the cancelled start.

## WebView Responsibilities

The admin WebView remains the operator control plane.

It may show:

- wallet labels
- addresses
- wallet assignment to bots
- wallet locked/running status
- buttons such as `Import`, `Export`, `Remove`, `Start Bot`, `Stop Bot`

It must not:

- render raw private keys
- collect private keys in HTML forms
- collect passphrases in HTML forms
- spawn the secret-prompt helper or write to its stdin through the shell plugin
- receive the helper child handle, stdout, or stderr through Tauri IPC
- persist any secret in frontend state stores
- receive raw secret payloads from Tauri commands

The WebView command result for secret operations contains only:

- success/failure status
- sanitized error code or message
- non-secret metadata updates

## Import Flow

Import currently supports raw private keys only.

Mnemonic import is out of scope.

Sequence:

```mermaid
sequenceDiagram
    participant U as User
    participant W as Admin WebView
    participant T as Tauri Wallet Command
    participant P as Secret Prompt Helper
    participant K as Rust Keystore Service
    participant S as Wallet Store

    U->>W: Click Import Wallet
    W->>T: request import flow
    T->>P: launch native import prompt
    P-->>T: label + private key + passphrase
    T->>K: validate and encrypt
    K->>S: write metadata + Ethereum keystore JSON
    T-->>W: sanitized wallet metadata
```

Import rules:

- prompt for label, private key, passphrase, and passphrase confirmation
- validate private key in Rust before writing anything
- derive address in Rust and show success using address only
- never echo the private key back to WebView
- fail closed on malformed key, duplicate label, duplicate address, or write error

Current limit and possible future extension:

- import encrypted JSON keystore files

Encrypted JSON keystore import is not implemented.

## Export Flow

Export is a high-risk operation and must be intentionally cumbersome.

Sequence:

```mermaid
sequenceDiagram
    participant U as User
    participant W as Admin WebView
    participant T as Tauri Wallet Command
    participant P as Secret Prompt Helper
    participant K as Rust Keystore Service

    U->>W: Click Export Wallet
    W->>T: request export for walletId
    T->>P: passphrase + danger confirmation prompt
    P-->>T: passphrase
    T->>K: decrypt wallet
    K-->>T: plaintext key
    T->>P: launch reveal window
    P-->>U: display plaintext key once
```

Export rules:

- require the wallet to be unlocked via native passphrase prompt
- require an explicit danger confirmation before reveal
- do not send plaintext key to WebView
- do not place plaintext key in the system clipboard
- do not write plaintext key to disk
- reveal plaintext only inside the native prompt helper
- zeroize buffers immediately after reveal window closes

Current confirmation policy:

- type `EXPORT`
- show wallet label and address
- explain that anyone with the key fully controls the wallet

## Remove Flow

Remove permanently deletes the local encrypted wallet record.

Sequence:

```mermaid
sequenceDiagram
    participant U as User
    participant W as Admin WebView
    participant T as Tauri Wallet Command
    participant P as Secret Prompt Helper
    participant K as Rust Keystore Service
    participant S as Wallet Store

    U->>W: Click Remove Wallet
    W->>T: request removal for walletId
    T->>P: passphrase + typed confirmation prompt
    P-->>T: passphrase
    T->>K: verify passphrase by decrypt
    K->>S: delete keystore file + metadata entry
    T-->>W: success/failure
```

Remove rules:

- require passphrase verification
- require the final six characters of the wallet address as typed confirmation
- block removal while the wallet remains assigned to any bot until the operator detaches it first
- perform metadata delete and keystore file delete atomically as much as practical

## Bot Assignment Model

The system supports multiple stored wallets and explicit wallet-to-bot
assignment.

Current assignment model:

- one bot process uses one wallet
- one wallet may be assigned to one or more bots if the operator chooses

Security rule:

- assignment metadata is non-secret
- assignment does not imply unlock
- a bot marked `enabled` is still `locked` until passphrase entry succeeds

## Unlock and Bot Startup Flow

Bots unlock only after the core composition is healthy and stable.

Current policy:

- start NATS, backend, and indexer normally
- wait for semantic runtime health
- evaluate the selected bot kind against its own declared critical dependencies
- keep bots in `awaiting_unlock` until the core composition remains healthy for the configured stabilization delay
- then prompt for the wallet passphrase

The delay exists only to avoid needless repeated prompts during boot instability.
It is not a session unlock cache and does not weaken the restart=prompt rule.

Sequence:

```mermaid
sequenceDiagram
    participant U as User
    participant W as Admin WebView
    participant T as Tauri Bot Command
    participant A as Authenticated Backend
    participant P as Secret Prompt Helper
    participant K as Rust Keystore Service
    participant B as Bot Supervisor
    participant N as Node Bot

    U->>W: Start bidding bot
    W->>T: start bot(botKind)
    T->>B: reserve lifecycle generation
    T->>A: Read accepted job summary and pinned collection pages
    A-->>T: Policy revision, digest, identities and limits
    T->>P: review frozen policy and enter passphrase
    P-->>T: passphrase
    T->>A: Recheck accepted policy after review
    T->>T: revalidate config, wallet, authorization, and core
    T->>K: decrypt wallet
    K-->>T: plaintext key bytes
    T->>A: Recheck accepted policy after decrypt
    T->>T: repeat full revalidation
    T->>B: publish generation-tagged controller
    B->>N: spawn contained bot and write one exact frame
    B-->>N: retain stdin as parent-liveness lease
    N->>A: Read accepted workload over mutual TLS
    A-->>N: Enabled job identities and revisions
    N-->>B: startup success/failure
```

Unlock rules:

- passphrase prompt is always native
- one composition-owned prompt coordinator serializes import, export, remove,
  and unlock prompts; an overlapping request fails closed
- bidding policy review is always native and precedes passphrase submission
- Admin displays the backend-owned accepted Userland job policy. Rust reads the
  same canonical revision through the private authenticated backend and derives
  the displayed collection identity, token-scope summary, OpenSea slug, price
  ceiling and fixed one-NFT offer quantity. Admin supplies no duplicate caps or
  collection checklist.
- Rust parses the global bidding policy from the same frozen config used for the
  child process, validates its exact base-unit values, and builds the native
  display from the immutable mandate itself
- Enabled, accepted jobs define the reviewed collection set and maximum
  ceiling per collection. The native review orders ceilings from highest to
  lowest. A changed contract or OpenSea slug invalidates the old job identity
  until the user reviews and saves the job again.
- Rust reads canonical policy over mutual TLS with bounded request deadlines.
  Each page must match the requested revision and digest. Startup reads
  aggregated limits. The Admin catalog also reads jobs and unresolved leases.
- a per-bot monotonic lifecycle generation is reserved before dependency waiting,
  prompt, decrypt, or spawn work begins
- Stop remains available during authorization review and startup; it cancels the
  pending generation, terminates an active prompt, and waits for decrypt or
  spawn work already in progress to unwind safely
- after prompt completion and again after decrypt, Rust rechecks the exact
  runtime config and recipient, wallet assignment, every global and collection
  authorization field, lifecycle generation, core generation, and critical
  dependencies
- decrypt happens in Rust only
- decrypted key lifetime in Rust must be as short as practical
- controller publication and generation ownership are committed before the
  worker barrier is released, so Stop can always find a worker that may consume
  wallet material
- the secret payload is a single exact frame written by a bounded, cancellable
  task; Rust sends no later bytes and retains stdin only as the parent-liveness
  lease
- Stop, core invalidation, recipient exit, or handoff timeout terminates the
  recipient and joins the secret writer before the worker returns
- if bot startup fails, the decrypted key is discarded and the bot remains locked

User-facing authorization review:

- Admin displays `Userland bidding policy` with requested and effective revisions
- the trusted prompt calls the reviewed state `Bidding authorization`
- the running summary calls granted authority `active bidding authorization`
- the authorization prompt assumes live placement and does not display the
  runtime dry-run setting
- enabled trait offers explicitly state that the pinned OpenSea SignedZone is
  trusted
- the global review states the WETH allowance cap, minimum priority fee and
  maximum fee in Gwei per gas, separate ETH fee caps per approval and per
  onchain cancellation, pending-transaction behavior and trait-offer trust
- every review field label is cyan; only each exact WETH, ETH, or Gwei amount
  together with its unit is yellow, while ordinary values and scope text remain
  plain
- the canonical human-readable network name appears before `chain ID #N`
- collection identity explicitly distinguishes the ArtGod collection ID,
  OpenSea slug, contract address, and token scope
- caps state both unit and denominator: `max WETH for any one NFT` and
  `max NFTs per offer`
- Admin shows the accepted quantity for each job. The current native startup
  review accepts only a maximum quantity of one NFT per offer. The WebView
  supplies no quantities to the start command.
- Admin, prompt, and active summary must show the same Rust-resolved identity and
  limits in the same terms
- the active global policy comes from the supervisor mandate for the current
  generation. Admin displays updated Config as next-start settings and current
  accepted jobs separately under Userland bidding policy.
- offer expiration remains an Admin-only operational setting and is not part of
  native authorization
- bidding authorization opens a resizable 768 × 666 physical-pixel window with
  a 640 × 460 minimum, independent of the Admin launch dimensions and desktop
  scaling; those dimensions also apply to its subsequent passphrase entry
- review content is paginated above the always-visible Next and Cancel controls;
  Next shows the remaining content before advancing to another policy or
  collection page, and passphrase entry follows completion of every review
- rows that fit in one view keep their labels and values together; continuation
  views repeat the canonical network or collection identity when it fits
- resizing restarts the current review from its first line to avoid skipping
  values after rewrapping; confirmation waits for content rendered at the current
  dimensions and is blocked if no review line fits

The helper's Rust tests exercise the production bitmap renderer and retain
policy, collection-scope, and passphrase previews at the default and minimum
sizes under `tmp/secret-prompt-rendering/`:

```sh
cargo test --manifest-path src-tauri/sidecars/artgod-secret-prompt/Cargo.toml --locked
```

These headless previews cover content, control geometry, and input transitions.
Native window decorations and mouse-driven resizing still require desktop QA.

The word `native` remains appropriate when explaining the trusted prompt boundary
to developers. It is not a substitute for explaining the user's bidding task in
the UI. Follow `docs/ui/00-user-perspective-and-language.md` for the complete
cross-surface review method.

Current dependency rule:

- every bot start requires the core runtime to be `running` for the configured
  stabilization delay;
- both current bot specifications declare an empty process-specific dependency
  list;
- a full core stop or restart invalidates the core lifecycle generation, which
  cancels every active bot lease and stops its recipient;
- the supervisor retains per-bot critical-dependency support for future
  runtimes. A future non-core dependency must be declared by its owning bot and
  must stop only that affected bot.

## Bot Secret Handoff Protocol

The supervisor must never pass secrets through:

- CLI arguments
- environment variables
- temp files
- shared database rows

The canonical handoff is one framed stdin/pipe payload followed by a retained,
otherwise-idle parent-liveness lease on the same pipe.

Current frame shape:

1. fixed magic bytes
2. protocol version
3. metadata length
4. metadata JSON
5. 32 raw private-key bytes

The public bidding metadata fields are shown below. Installed frames also
carry a private `runtimeBootstrap` field in the same JSON object.

```json
{
    "walletId": "uuid",
    "address": "0x...",
    "botKind": "bidding",
    "chainId": 1,
    "biddingMandate": {
        "chainId": 1,
        "startPolicy": {
            "wethAllowanceCapWei": "500000000000000000",
            "trustOpenSeaSignedZoneTraitOffers": true,
            "onchainCancelMaxGasFeeWei": "10000000000000000",
            "wethApproval": {
                "minPriorityFeePerGasWei": "100000000",
                "maxFeePerGasWei": "10000000000",
                "maxTotalGasFeeWei": "10000000000000000",
                "pendingNoncePolicy": "fail"
            }
        },
        "collections": [
            {
                "collectionId": 7,
                "artgodSlug": "example",
                "contractAddress": "0x...",
                "openseaSlug": "example-opensea",
                "tokenScope": {
                    "label": "token range",
                    "items": []
                },
                "maxUnitBidWei": "1250000000000000000",
                "maxQuantity": 1
            }
        ]
    }
}
```

Protocol requirements:

- protocol version 4 requires the complete `startPolicy` including
  `onchainCancelMaxGasFeeWei`; version 3 and a missing policy are rejected
  without fallback
- Rust and TypeScript validate the same committed version-4 golden frame
- installed recipients require the expected native service identity. The
  private bootstrap contains credentials and is separated from the public
  metadata before lifecycle events or status reporting.
- raw key bytes are binary, not hex text
- child process derives the exact frame length from the bounded header and does
  not wait for EOF before parsing it
- child process must reject malformed, partial, or overlong payloads
- bidding child process must reject a missing, duplicate, malformed, or
  wrong-chain mandate or start policy; sniping envelopes must not carry bidding
  metadata
- parent writes and flushes exactly one frame, then keeps its stdin writer open
  without sending any additional data
- after accepting the frame, the child exits if stdin closes, errors, or
  supplies any extra data; closure therefore means the desktop parent is gone
- child must not persist the payload anywhere

## Node Bot Bootstrap Rules

The bot entrypoint must:

- block normal startup until the secret payload is read
- read the exact framed payload into a `Buffer` before stdin reaches EOF
- parse and validate the metadata and immutable bidding mandate before runtime composition
- load typed Config and reject any disagreement in allowance, trait trust,
  onchain-cancel gas cap, approval per-gas or total-fee caps, or pending-nonce
  policy; after that check, the mandate remains the authority
- construct exactly one viem private-key account at the Node entry boundary
- verify the account address against the envelope metadata
- install the service identity for the expected bot role only after these checks
- overwrite the aliased key bytes and every byte of the original mutable frame
  in `finally`, on success and every failure, before config or long-running
  runtime bootstrap begins
- return only validated non-secret metadata and the account capability from the
  entry boundary; raw private-key bytes and hex never pass into runtime
  composition
- refuse to start if stdin is empty, malformed, truncated, or contains bytes
  beyond the declared frame
- retain stdin liveness listeners for the full bot lifetime and exit immediately
  if the parent channel closes, errors, or receives later data
- compose allowance, approval transaction, policy-wallet, trait-trust,
  lifecycle, and logging adapters from mandate values
- immediately before an approval `writeContract`, reassert the maximum fee,
  priority relationship, worst-case total fee, pinned WETH and conduit, and
  exact allowance calldata
- emit `bot_bootstrapping` after config, jobs, wallet, and adapter setup succeeds but before mandate-authorized WETH allowance approval or long snapshot/current-price warmup can block startup
- emit `bot_bootstrap_progress` while long warmup and startup command-replay phases are advancing
- emit `bot_ready` only after authoritative snapshot bootstrap, current-price bootstrap, and startup command replay complete
- keep lifecycle event payloads limited to non-secret runtime metadata
- write only non-secret heartbeat/state rows to `trading_bot_runtime_state`
- load bidding jobs from SQLite after secret handoff; the DB contains declared job config, not wallet material
- admit only enabled SQLite jobs matching accepted backend revisions and
  collection identities before market preparation and scheduling
- retain tracked active-order evidence for display and explicit cancellation,
  including orders from an older spec revision, without scheduling unauthorized jobs
- carry `collectionId` on every runtime job and require an OpenSea slug for every enabled placement job
- re-read the exact job before signing and acquire a backend lease tied to its
  revision, maker, order hash, payload digest and expiry. Treat a missing or
  mismatched reply after signing as uncertain. See the
  [bidding runtime](../trading/01-bidding-runtime-and-jobs.md#opensea-sdk--api-surface).
- keep cancellation of tracked orders independent of current placement authority.
  A recovery-only boot checks finalized orders without constructing the SDK,
  a transaction client or a command consumer.
- never log the payload or derived private-key hex

Important limitation:

- viem necessarily retains one immutable private-key representation inside the
  account closure for the bot process lifetime
- JavaScript cannot reliably erase that closure or prove complete Node heap
  zeroization

The implemented guarantee is narrower: ArtGod erases the mutable frame and
aliased key bytes immediately, retains no outer raw-key variable, constructs no
second account, and passes capabilities rather than key material downstream.
The key still does not enter Node until the exact startup moment.

Bootstrap lifecycle:

- `starting` means the process was spawned and must quickly emit its first lifecycle signal
- `bootstrapping` means the process is live and handling allowance approval or warming required runtime state under a stall watchdog
- `running` means the bot finished required bootstrap and regular job ticks may start

The heartbeat table is safe for backend read-source decisions because it stores only bot kind, chain, wallet id, public address, state, timestamps, and last error.

## Parent-Death Containment

The retained stdin writer is the portable parent-liveness lease for both bots
and native prompts. Normal bot shutdown still uses the supervisor's graceful-
stop path; an unexpected EOF, stream error, or extra byte on the bot parent
channel makes the Node runtime exit. For prompts, owner loss or later input
closes native interaction immediately; export reveal produces no success reply
and scrubs its plaintext display state.

The desktop process also applies platform containment before it may send wallet
material:

- Linux installs `PR_SET_PDEATHSIG` with `SIGKILL` in the child before `exec` and
  rechecks the expected parent PID to close the fork-to-`prctl` race
- Windows assigns the child to a non-inheritable Job Object configured with
  `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`
- macOS and other platforms use the retained pipe as the portable hard-parent-
  death boundary

The OS preparation/attachment primitives live in the shared internal
`artgod-sensitive-process` crate. Both the bot supervisor and the prompt process
owner use that crate directly. Import, unlock, remove-confirm, export-confirm,
and export-reveal share one spawn/write/liveness/kill/reap implementation; there
is no action-specific supervisor.

Containment setup is fail-closed. If the platform control cannot be prepared or
attached, the child is terminated before secret bytes are written. Linux build
checks, an ordinary required macOS job, and Linux/macOS release builds run the
prompt pipe and hard-parent-death proofs. They cover every action plus blocked
writing, bounded output, timeout, task drop, app exit, stdin owner loss, terminal
races, and export reveal. The bot proof separately launches the built Node bot,
waits for its real `bot_ready` event, proves graceful `SIGTERM` exit while stdin
remains open, then hard-kills a nested desktop-parent harness and requires the
bot PID to disappear. The ordinary build workflow compiles the Windows WER
no-heap and Job Object paths on a Windows runner; Windows prompt/bot containment
remains compile-only until an executed Windows proof and public release lane are
added.

## Crash and Inspection Hardening

The current release baseline disables ordinary secret-bearing crash material:

- Tauri core and the prompt helper set Unix soft and hard `RLIMIT_CORE` to zero
  before secret handling
- Linux Tauri core and prompt helper additionally set and verify
  `PR_SET_DUMPABLE=0`
- supported Windows desktop processes set and verify the Windows Error
  Reporting no-heap flag
- sensitive Unix child preparation repeats the zero core limit before `exec`,
  so Node inherits it
- the key-bearing Node command fixes `--disable-sigusr1` once before its
  artifact; package-local dependencies require no executable loader hook

This does not expand the public-alpha threat model to same-user debuggers or
full-host compromise. Linux resets dumpability when Rust executes Node, so the
pre-exec call is not a Node nondumpability guarantee. A trusted post-exec native
Node bootstrap would add native build, integrity, signing, and notarization
surface and remains explicitly deferred. `LD_PRELOAD`, host sysctls, shell
limits, and global user configuration are not used.

## Restart Policy

This project explicitly chooses the simplest strict rule:

- restart = prompt

That applies to:

- manual bot restart
- crash restart
- desktop app relaunch
- core composition relaunch after shutdown

Rejected alternatives:

- session unlock cache
- unlock TTL
- memory-only session key
- silent bot restart while core composition remains up

If a bot exits unexpectedly:

1. mark the bot in an error state
2. discard any decrypted material in Rust
3. require a fresh passphrase prompt before the next start
4. clear controller and status only when the exiting worker still owns the
   matching lifecycle generation

## Future Idea: OS-Native Wrapping

OS-native keychain or wrapper integration is not part of the current wallet subsystem.

It may be explored later as an additive hardening idea only.

Examples:

- macOS Keychain
- Windows DPAPI / user-bound protected storage
- Linux Secret Service

If this is ever explored later, the rules remain:

- app passphrase still stays mandatory
- restart still means prompt
- OS-native wrapping must not silently unlock wallets by itself
- the base passphrase-encrypted Ethereum keystore path remains the canonical cross-platform baseline

## Logging and Error Handling Rules

Logs must never include:

- private-key bytes
- passphrases
- keystore ciphertext
- prompt return payloads

Logs may include:

- wallet IDs
- addresses, if needed
- bot kinds
- locked/unlocked status transitions
- sanitized error categories

Current Tauri commands return short sanitized messages rather than a stable
serialized error-code vocabulary. If structured categories are added later,
their values must be defined once in the owning Rust/TypeScript boundary rather
than copied into documentation first.

Release builds of the secret prompt helper emit no structured telemetry.

## File and Permission Rules

Wallet files are created through the shared atomic private-file writer.

Current behavior:

- Unix wallet directories are forced to mode `0700` and wallet/index files to
  mode `0600`.
- Writes use UUID-named, create-new temporary files, flush them, replace the
  destination, and reapply private-file permissions.
- Removal stages the keystore before changing the index and reconciles an
  interrupted staged removal when the store reopens.
- Windows currently inherits the desktop app-data ACL. Explicit current-user
  ACL application and verification remain future hardening tracked by
  `BKL-059`.

The keystore file path and metadata path may be logged for diagnostics only if the log is guaranteed not to leak secrets.

## Current Rust Module Layout

The implementation follows the same explicit boundary style used elsewhere in
the repository.

Current structure:

```text
src-tauri/src/
  wallet/
    mod.rs
    domain/
      wallet.rs
      passphrase_policy.rs
    application/
      use_cases/
        assign_wallet_to_bot.rs
        import_wallet.rs
        export_wallet.rs
        remove_wallet.rs
        list_wallets.rs
        unlock_wallet_for_bot_start.rs
    infra/
      storage/
        fs_wallet_store.rs
      keystore/
        alloy_keystore.rs
      prompt/
        secret_prompt_sidecar.rs
    tauri/
      bot_commands.rs
      commands.rs
```

Design rules:

- use-case modules own their outbound port traits
- Tauri commands stay thin and map transport to use-case input/output
- composition root in `src-tauri/src/lib.rs` wires concrete adapters
- business rules stay out of the command registration layer

## Frontend/Admin UI Placement

Admin UI owns the wallet-management and bot-control surfaces, but only for non-secret operations and status.

Current responsibilities:

- wallet import, list, one-time export, and remove controls
- address display
- bidding-bot wallet assignment and start/stop controls
- current Userland policy and active native authorization display
- locked/running/error state display

Current frontend organization:

```text
frontend/src/lib/admin/components/
frontend/src/lib/admin/runtime/
frontend/src/lib/admin/wallets/
frontend/src/lib/admin/bots/
frontend/src/routes/+layout.svelte
```

These surfaces are mounted in the Admin shell and call explicit Tauri command
adapters. They are not backend HTTP routes and are not mounted in Userland.

## Supervisor and Composition Model

The desktop runtime keeps an explicit distinction between:

- core runtimes
- wallet-bound bot runtimes

Supervisor behavior:

- core runtime startup remains explicit and fail-fast
- bot runtimes are started separately after core health is stable
- bot crashes do not force full desktop composition restart
- bot status is surfaced independently in the admin UI
- all wallet prompts are serialized through the composition-owned Rust prompt
  adapter
- each bot start and stop is serialized by a monotonic generation reservation
- stop and core shutdown cancel pending starts before waiting for them to finish
- controller publication is atomic with generation ownership and precedes the
  worker start barrier
- worker status updates and cleanup are generation-fenced so an older exit
  cannot erase a newer controller or state
- supervisor status publishes and clears the generation-frozen bidding policy
  only for its owning generation; Admin never substitutes newly edited Config
  for active authority

Wallet-bound bots therefore remain separate from `INDEXER_WORKERS` and do not
share core restart semantics.

## Config Requirements

Wallet-related config is loaded through typed Rust config rather than ad hoc
environment reads.

Current settings:

- `DESKTOP_WALLET_STORE_DIR`: wallet store directory, relative to app-data
  unless explicitly absolute
- `DESKTOP_BOT_UNLOCK_STABILIZATION_DELAY_MS`: healthy-core stabilization delay
  before the native unlock prompt

The secret prompt helper is addressed through Tauri's bundled sidecar
identifier, not through a runtime environment path override.

Rules:

- no passphrases in config
- no private keys in config
- no executable, loader, or trading-artifact path overrides in Admin config
- freeze one validated bundled-runtime launch snapshot before prompting and use
  that same snapshot through child spawn
- parse security-relevant bidding policy from that frozen snapshot; Rust prompt
  display, the version-4 envelope, Node policy, and active supervisor DTO all use
  the same immutable values
- keep fee-history block count, reward percentile, and base-fee multiplier as
  estimator tuning bounded by the reviewed transaction caps; keep offer
  expirations outside native authorization
- fail fast on missing required wallet runtime config

## Verification Coverage and Release Matrix

### Rust Unit Tests

- private-key validation
- address derivation
- exact scrypt parameters on every newly written keystore
- the `eth-keystore` compatibility writer uses the same strong policy
- Foundry-compatible keystore decrypt without file mutation
- published Ethereum PBKDF2 vector decryption
- malformed fields, ambiguous KDF parameters and excessive KDF costs rejected before derivation
- bounded file reads and rejected-file preservation
- protected key ownership across validation and direct export formatting
- k256 scalar and AES key-schedule zeroizing-drop contracts
- mismatched keystore and wallet-metadata addresses fail closed
- tamper detection
- wrong-passphrase rejection
- duplicate wallet detection
- remove flow behavior
- same-bot start exclusion, cross-bot independence, stop cancellation, core
  generation invalidation, and stale-controller fencing
- complete start-policy validation, post-prompt/decrypt equality, and stale
  generation policy publication/clearing
- complete native prompt protocol policy serialization
- key-bearing bot command environment replacement
- exact key-bearing Node arguments and disabled signal-started inspection
- isolated current-process core-limit and Linux nondumpability controls
- sensitive-child inherited core limits

Run the wallet and vendored-keystore suites with
`yarn test:desktop:wallet-crypto` after preparing the desktop sidecars. The
Linux build prerequisite lane and desktop release builds run this command.
The dependency-security and release gates also run `yarn cargo:crypto-check`.

### Rust Integration Tests

- app-data wallet store layout
- command -> use-case wiring
- prompt cancellation handling
- helper stdio protocol handling
- every prompt action kill/reap and shared-coordinator exclusion
- blocked writer, malformed/oversized output, timeout, task-drop, app-exit, and
  response/cancellation race cleanup
- stdin owner loss before and after request read, later-byte rejection, and
  export-reveal forced-state scrubbing
- production helper rejection of retired environment-submitted responses
- WebView capability policy rejects every `shell:*` permission
- main WebView raw shell spawn and stdin-write calls are denied by the resolved ACL
- Admin configuration mutation during an open prompt cannot change the frozen recipient
- modified, added, unpinned, and symbolic-link runtime files fail integrity validation
- the staged release recipient matches the hashes embedded by the release build
- bot start requiring fresh unlock after restart
- one shared prompt coordinator rejects overlapping wallet operations
- stop cancels prompt/decrypt/start and cannot be followed by stale controller
  publication
- hard parent death removes bot and export-reveal helper PIDs and stops bot
  heartbeat activity

### Node Bot Tests

- stdin secret envelope parsing
- shared Rust/TypeScript version-4 golden frame and fail-closed version-3 or
  missing-policy rejection
- malformed envelope rejection
- startup failure on missing secret
- complete mutable-frame and aliased-key-buffer erasure before long-running
  bootstrap work, on success and every parse, kind, address, key, mandate, or
  later bootstrap failure
- signer operation after source-buffer erasure
- one account construction with no returned or downstream raw-key fields
- restricted OpenSea signing capability and narrow transaction adapters
  (WETH allowance reconciliation plus explicit-only Seaport 1.6 onchain cancel
  when enabled by mandate)
- exact typed-Config agreement followed by mandate-owned allowance, approval,
  nonce, trait-trust, lifecycle, and logging behavior
- final pre-write target, calldata, per-gas, priority, and total-fee assertions
- tracked cancellation without matching placement authority
- exact frame parsing before EOF
- rejection of bytes after the frame and exit on parent-channel close/error
- bounded Stop while a recipient leaves the secret pipe unread

### Manual Desktop Release Verification

- Linux
- macOS on Apple silicon and Intel
- Windows

The Apple silicon and Intel release gates defined in
`docs/desktop/01-tauri-build-and-runtime.md` mount the same Universal 2 DMG.
Both verify the native prompt's architecture and execute the bundled Node,
SQLite, and Sharp runtime paths; checking only the Tauri shell is not sufficient
for wallet or bot acceptance.

The manual matrix should explicitly verify:

- no secrets in logs
- no secrets in env
- no secrets in process list
- `plugin:shell|spawn` and `plugin:shell|stdin_write` are denied from the main WebView
- restart=prompt behavior
- bot crash -> error state, followed by a fresh unlock on the next start
- Stop remains usable during authorization review, decrypt, and startup
- hard-killing the desktop process cannot leave the bot PID or heartbeat active
- Admin policy, trusted prompt, and active authorization use the same named
  chain, qualified IDs, collection identity, units, and limits
- stopped, native review, awaiting unlock, bootstrapping, active, recovery-only,
  config-changed-while-active, and validation-error states at representative and
  narrow Admin widths; inspect the native client at its actual 768x1024 pixels
- global policy, all-contract, token-range, and explicit-token-ID review pages
  show every value with the native prompt action controls still visible
- loading, disabled, infrastructure-offline, validation, and active states are
  read end to end from the operator's perspective

## Current Implementation

The current desktop composition includes:

- Rust wallet domain, encrypted keystore storage, and metadata index;
- the bundled native secret-prompt helper;
- import, list, remove, and one-time export flows;
- Admin wallet state and explicit bot assignment;
- bot-start passphrase review and immutable bidding authorization review;
- a single framed stdin handoff followed by a retained parent-liveness lease;
- independent sensitive-process supervision, bounded Stop, and hard-parent-death
  containment;
- platform-specific secret-output, packaging, and runtime-boundary coverage
  described above; Windows prompt/bot containment remains compile-only.

## Current Limits and Future Direction

- Mnemonic and encrypted-JSON import are not implemented.
- Plaintext export is display-only in the native reveal window; there is no
  clipboard or disk export path.
- OS-native keychain or hardware-backed wrapping is not implemented. Any future
  layer must preserve portable Ethereum V3 recovery and must not create a
  prompt-once/session-unlock shortcut.
- The Admin surface exposes bidding only. The bundled sniping recipient has no
  strategy or operator workflow and must remain hidden until `BKL-050` is
  completed.
- Windows wallet files inherit app-data permissions; explicit current-user ACL
  application and verification remain tracked by `BKL-059`.
- Wallet decryption and browser authentication have separate lifetimes.
  Session revocation stops new admissions. Accepted commands and unresolved
  signatures can outlive the session. See [Local Runtime Trust](07-local-runtime-trust.md).

## Explicit Rejections

The following are explicitly out of scope for this design:

- WebView password entry for import/unlock/export
- backend-managed wallet APIs
- storing wallet metadata and ciphertext inside shared application SQLite
- env-var private key injection into bots
- CLI-arg private key injection into bots
- automatic bot restart without a fresh prompt
- ephemeral unlock sessions
- prompt-once-use-many-times shortcuts

## Final Design Rule

If there is a conflict between convenience and custody, custody wins.

For this subsystem, the intended operator experience is simple:

- import through a native prompt
- unlock through a native prompt
- restart means prompt again
- WebView never sees the raw key

That simplicity is the security model.
