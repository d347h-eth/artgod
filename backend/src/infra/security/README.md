The installed backend accepts only the current native runtime's mTLS identities.
Gateway requests carry an opaque session reference; application ports ask native
authority to accept the required subsystem scope before reading or changing state.
The accepted DTO snapshot supplies the operation digest and execution input.

`acceptedWriteTransaction` commits the request receipt, desired state, durable commands and
the final application result together. Nested repository writes share the outer
operation result. A matching principal and operation ID replays the stored result;
changed input or resource conflicts. Replay happens before state-dependent checks,
so a completed request remains recoverable after response loss, session replacement,
or runtime restart. Native acceptance is the admission point: already accepted work
can complete after session revocation.

Catalog use cases inject the synchronous `MutationUnitOfWorkPort`. OpenSea identity
probes finish before the transaction and revalidate collection and slug ownership
inside it. Queue ports synchronously append serialized work to
`backend_command_outbox`; NATS and filesystem cleanup happen after commit. Source
development uses the same transaction/outbox behavior with explicit development
mode and no fabricated native receipt.

The backend publisher preserves enqueue order and a persisted, unique job ID. Claims
carry owner and generation fences; restart recovers older claims, and stale completion
cannot settle the replacement claim. Invalid provenance is retained in rejected
state without starving later work. Valid pending work survives publication failures.
NATS deduplication has a finite window: this is durable at-least-once delivery, and
consumers must retain their own idempotent behavior. A publish acknowledgement means
broker acceptance, not completion of downstream indexer work.

For bidding, Backend accepts the browser session and validates the job or
command before committing the change. The receipt supports operation replay.
Trading reads the saved job revision and durable commands directly from SQLite.
The NATS message wakes the consumer. Startup and polling also drain pending work,
including cancellations for paused and archived jobs. Changing jobs in Userland
does not replace the running wallet's allowance or transaction limits.

Installed collection purge requires a session with collection management
permission and explicit confirmation. The receipt and media cleanup command
commit with the deletion. Already published work can still recreate data.

Focused checks (from the worktree root):

```sh
TMPDIR="$PWD/tmp" yarn workspace @artgod/backend test --configLoader runner src/application/security/authorized-application.test.ts src/infra/security src/infra/queue/backend-command-publisher.test.ts
yarn tsc -b shared backend indexer trading --pretty false
```

The separate maintained installed-runtime browser fixture verifies real native
admission, mTLS forwarding, durable mutation receipts, restart replay and containment.
The NATS role gate is documented in
[`indexer/scripts/verify-runtime-nats-security.md`](../../../../indexer/scripts/verify-runtime-nats-security.md).
