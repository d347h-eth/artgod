# Bidding Command and Offer Lifecycle

SQLite owns declared jobs and command state. JetStream reduces reaction latency,
while the bot's recovery scan makes command delivery durable.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant UI as Userland bidding controls
    participant API as Backend use case
    participant DB as SQLite jobs, commands, and runtime state
    participant Q as JetStream command signal
    participant Bot as Bidding bot
    participant Snap as Authoritative OpenSea snapshot lane
    participant Signer as Bot wallet
    participant SDK as OpenSea SDK
    participant OS as OpenSea
    participant Read as Bid-book read model

    User->>UI: Create, revise, pause, or archive a job
    UI->>API: Submit job change with operation ID
    API->>API: Check native admission and validate job input
    API->>DB: Commit receipt, job revision and command rows together
    API->>Q: Publish wake only after commit
    API-->>UI: Return declared job state

    alt Wake arrives
        Q-->>Bot: Command signal
    else Wake is lost or duplicated
        Bot->>DB: Read durable commands at startup and on each poll
    end

    Bot->>DB: Claim next ordered command
    Bot->>DB: Reload authoritative job revision

    alt Create or update for an inactive or unschedulable job
        Bot->>Bot: Complete without placement
    else Enabled create or update
        Bot->>Snap: Load or refresh usable collection market view
        Snap->>OS: Paginated REST snapshot as needed
        OS-->>Snap: Current offers
        Bot->>Bot: Process this job revision using market state
        alt Place or replace offer
            Bot->>SDK: Create offer
            SDK->>Signer: Present EIP-712 Seaport OrderComponents
            Signer->>Signer: Check chain, job target, quantity, ceiling, spend and allowance
            Signer-->>SDK: Sign this Seaport order with the unlocked wallet key
            SDK->>OS: Submit offer with wallet signature
            OS-->>SDK: Active order identity
            SDK-->>Bot: Return active order identity
            Bot->>DB: Persist active-order and decision state
        else Policy deferral
            Bot->>DB: Persist durable deferral reason and resume time without blocking unrelated commands
        else No marketplace change
            Bot->>DB: Persist verified command completion
        end
    else Pause or archive command
        Bot->>Bot: Remove job from live scheduling
    else Separate cancel-active-offer command
        Bot->>SDK: Discover and request offchain cancellation for tracked order
        SDK->>Signer: Request offchain cancellation for the order hash
        Signer->>Signer: Enforce tracked protocol and order identity
        Signer-->>SDK: Sign the cancellation for OpenSea with the wallet key
        SDK->>OS: Submit offchain cancellation
        alt Accepted offchain or already absent
            OS-->>SDK: Cancellation result
            SDK-->>Bot: Return cancellation result
        else Rejected by 5m recent-order window and explicit cancel cap > 0
            Bot->>Bot: Verify OrderComponents hash and submit direct Seaport 1.6 cancel tx
        else Rejected by 5m window with cap = 0
            Bot->>DB: Schedule deferred free offchain retry after 5m window
        end
        Bot->>DB: Persist completed, deferred, retryable, or terminal cancellation state
    end

    Bot->>DB: Complete or reschedule command row

    par Steady-state recovery
        Bot->>Snap: Poll snapshot-backed collections with adaptive cadence
    and Event-driven pressure
        OS-->>Bot: Stream event wake-up hint
        Bot->>Bot: Coalesce enabled job events by collection and scope
        Bot->>Snap: Refresh collection snapshot when event criteria require it
    and Snapshot projection
        Snap-->>Read: Notify after a successful snapshot refresh
        Read->>DB: Replace collection bid-book projection transactionally
    and UI refresh
        UI->>API: Read jobs and bid books
        API->>DB: Select fresh bot projection or indexed-orders fallback
        API-->>UI: Market rows plus private own-job lifecycle context
    end
```

A manual start can process tracked cancellations even if all jobs are paused
or archived. Inside
OpenSea's 5-minute recent-order window, only explicit inbound
`cancel_active_offer` commands fall back to direct Seaport 1.6 onchain
`cancel(OrderComponents[])` (bounded by `BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ETH`);
automatic strategy cancels and `cap = 0` explicit cancels defer free offchain
retry until after the 5-minute window via `FailedOfferCancellationReconciler`.
Stopping the bot does not itself cancel existing OpenSea orders or revoke WETH
allowance. Pause/archive and cancellation are separate durable commands;
cancellation can retry after the job has already left live scheduling. A
cancellation command with no tracked active order completes without a
marketplace call. OpenSea policy deferrals (`OfferPolicyGate`) record per-job
retry timing and complete the command without blocking unrelated jobs.
An edit after strategy entry queues another revision. The order in progress
keeps its original revision. Backend retains tracked order identity and price
for cancellation. If OpenSea receives an offer but the response is lost, the
local record may be missing.

See [bidding runtime and jobs](../trading/01-bidding-runtime-and-jobs.md) and
[automation capabilities](../trading/02-bidding-automation-capabilities.md).
