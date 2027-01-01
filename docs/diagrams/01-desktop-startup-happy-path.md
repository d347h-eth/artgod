# Desktop Startup Happy Path

Boot sequence from app launch to runtime readiness.

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant A as Admin UI (WebView)
    participant T as Tauri JS Bridge
    participant R as Rust Runtime
    participant S as Supervisor
    participant B as Private backend
    participant W as Indexer + NATS Stack

    U->>R: Launch app
    R->>R: Initialize tray + commands
    R->>A: Show admin window
    A->>A: Mount admin shell with no active tab

    A->>T: Wait bridge, then invoke runtime_auto_start
    T->>R: runtime_auto_start
    alt settings.json missing or autostart infra disabled
        R-->>A: status=stopped
        A->>A: Show Browser → Start infra → Enter the Userland
        opt Set up browser trust
            U->>A: Choose a browser profile and install trust
            A->>T: userland_enroll_trust
            T->>R: Enroll the installation CA for that profile
            R-->>A: Updated browser trust
        end
        U->>A: Boot defaults or saved settings
        A->>T: Save/render config, then runtime_start
        T->>R: runtime_start
        R->>S: Start supervisor
    else autostart infra enabled
        R->>S: Start supervisor
    end

    S->>S: Load installation identity, start gateway and rotate private credentials
    S->>R: startup=recovery, task=natsMaintenance, fixed deadline
    R-->>A: Checking queued work, Stop available
    S->>W: Prepare store, start TLS NATS
    S->>W: Require authenticated PONG, run API maintenance
    Note over S,W: One shared 15-minute deadline
    W-->>S: Successful final publish/delete probe
    S->>W: Recover SQLite, then attempt compaction
    Note over S,W: Separate shared 45-minute deadline
    S->>R: startup=services, fresh deadline
    S->>B: Start with private identity and endpoint
    S->>B: GET /health/runtime over mutual TLS
    B-->>S: Confirm epoch, nonce and service health
    S->>W: Start enabled indexer workers with role identities
    S->>B: Repeat authenticated health probe
    B-->>S: Semantic health ok
    S->>R: status=running + processes
    R-->>A: runtime-state-changed(running)

    loop readiness probe window
        A->>T: runtime_probe_backend
        T->>S: Check the current runtime operation
        S->>B: Authenticated health probe
        alt success
            B-->>S: Current epoch is healthy
            S-->>A: Native readiness result
            A->>A: lifecycle phase = ready
        else transient startup error
            A->>A: retry after delay
        end
    end
```

## Result

- Runtime is running and semantically healthy.
- Admin lifecycle transitions to `ready`.
- Wallet-bound bot runtimes remain stopped/locked until the operator assigns a wallet and starts them explicitly.
