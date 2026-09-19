# Trusted, writable browser Userland

The September 14 discovery is followed by the
[installed runtime implementation](06-production-implementation.md). Platform
qualification remains open under [BKL-052](../../planning/01-unified-backlog.md). The requirement
is ordinary-browser Userland as the primary writable control interface for
bidding, future bots, and P2P text chat. The earlier read-only browser/native
control-surface recommendation is superseded.

## Recommendation

Use a unique per-install HTTPS identity, enrolled through native setup, and one
native-owned session admission service. Serve trusted Userland assets and its
API from the same authenticated HTTPS origin. The browser configures subsystems
directly after admission; backend use cases enforce permissions and domain
invariants. Native Admin owns trust repair, session admission/revocation, runtime
lifecycle, and wallet custody. It does not maintain a second list of bot/job
configuration or approve every use case.

The preferred TLS candidate is a locally generated issuing CA whose authority
is constrained to the installation's local DNS identity, with private issuing
access confined to native lifecycle services. This avoids ArtGod-operated DNS,
enrollment, or certificate-renewal services. It is conditional on real browser
constraint enforcement, key protection, installation/recovery, and platform
testing. Direct leaf trust is the fallback to evaluate where issuing authority
cannot be constrained safely. Do not silently substitute an unconstrained
host-wide CA. Production issuer constraints have Linux Chromium and Firefox
evidence; cross-platform readiness still requires the platform gates.

```mermaid
flowchart LR
    B[Ordinary browser and wallet extension] -->|HTTPS assets and API| G[Native-owned HTTPS gateway]
    A[Native session controls] --> S[Rust session authority]
    G -->|private inherited channel| S
    S -->|principal, epoch, scoped admission| U[Backend use cases]
    U --> D[(Local database)]
    U -->|role-authenticated jobs| Q[NATS]
    Q --> W[Workers and bots]
    W --> V[Domain and signer validation]
    P[Untrusted P2P peers] --> T[Text/chat adapter]
    T --> U
```

The diagram describes the architecture. The historical isolated proof placed harmless
synthetic state beside Rust's authorization decision to demonstrate atomic
revocation/write ordering. The [implementation record](06-production-implementation.md)
distinguishes that proof from the later backend, NATS, database and trading changes.

## Read in this order

1. [Session protocol and threat model](01-session-protocol.md): concrete bootstrap,
   lifecycle, attacker capabilities, script trust, and residual limits.
2. [TLS options and platform matrix](02-tls-and-platforms.md): alternatives,
   installation/recovery, offline dependencies, browser support and gaps.
3. [Authority inventory and migration](03-authority-and-migration.md): current
   source evidence, alternate entrypoints, bidding migration, and backlog gates.
4. [Independent adversarial review](04-adversarial-review.md): findings,
   resolutions, and the boundary of the evidence.
5. [Experiment and acceptance record](05-experiment.md): reproducible command,
   executed results, retained artifacts, and requirement-by-requirement audit.
6. [Installed runtime implementation](06-production-implementation.md): current
   composition, canonical policy, recovery semantics and production-code gates.

## Decision boundaries

- Authenticated Userland script is command-authorizing code. Arbitrary script
  execution in that origin can exercise its session's granted permissions.
  HttpOnly cookies do not prevent same-origin session riding. Treat untrusted
  metadata, media, and peer content as data, with prevention and isolation gates.
- TLS protects against interception and listeners without the correct private
  identity. A client without credentials cannot obtain authority by forging
  Host/Origin headers. A client that steals the session cookie can act as that
  session; a process that steals the gateway key can impersonate its TLS server.
  These are distinct attacker capabilities, not all full-machine compromise.
- Sessions govern interactive commands. Durable automation needs explicit job
  ownership and policy revision, plus a separate stop/fencing contract. Expiry
  must not be described as undoing already broadcast transactions or offers.
- macOS/Safari resolution, browser trust enrollment, OS key protection, wallet
  integration, renewal, and packaged native UX remain staged gates. One Linux
  browser result does not settle them.

The [unified backlog](../../planning/01-unified-backlog.md) remains the only task
ledger. These documents refine BKL-052 and its existing dependencies; they do
not claim any production security cutover or introduce a competing backlog.
