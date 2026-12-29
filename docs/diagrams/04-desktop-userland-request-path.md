# Userland Browser Request Path

Installed desktop flow for trusted assets, native browser admission, protected
reads and durable commands. Native gateway and authority run in the Rust desktop
process; backend and broker are separate managed services.

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant A as Admin UI
    participant N as Native gateway / authority
    participant BR as Chosen browser profile
    participant BE as Private backend HTTPS
    participant DB as SQLite
    participant Q as NATS JetStream

    U->>A: Open Userland
    A->>N: Native IPC: open canonical workspace
    N->>BR: Open installation HTTPS origin
    BR->>N: GET /connect and trusted assets
    N->>BE: Fetch assets over private mutual TLS
    BE-->>N: Built Userland assets
    N-->>BR: HTTPS response

    BR->>N: Create pairing proof
    N-->>BR: HttpOnly proof cookie and displayed challenge
    U->>A: Approve challenge with permissions
    A->>N: Native IPC: admit browser session
    Note over A,N: Approval stays in native memory
    BR->>N: Check approval with code and HttpOnly pairing cookie
    N-->>BR: Secure HttpOnly session cookie in the same profile
    N-->>A: Updated session list

    BR->>N: HTTPS application read
    N->>BE: Mutual TLS with actual session identity
    BE->>N: Private mutual TLS: scope / operation acceptance
    N-->>BE: Accepted caller and operation provenance
    BE->>DB: Read domain state
    DB-->>BE: Result
    BE-->>N: Application response
    N-->>BR: HTTPS response

    opt Supported admitted command
        BR->>N: Fetch CSRF token
        N->>BE: Private authenticated request
        BE-->>N: CSRF token and cookie
        N-->>BR: HTTPS response
        U->>BR: Change collection or bidding configuration
        BR->>N: Command with session, CSRF and stable operation ID
        N->>BE: Strip supplied authority and forward actual caller
        BE->>N: Accept scope, resource, ID and payload digest
        N-->>BE: Accepted provenance
        BE->>DB: Atomically commit desired state, receipt and command
        DB-->>BE: Commit
        BE-->>N: Final response or replayed receipt
        N-->>BR: HTTPS response
        opt Reply lost or incomplete
            BR->>N: Confirm lookup support and refresh CSRF
            N->>BE: Authenticated CSRF request
            BE-->>N: Token and lookup support
            N-->>BR: HTTPS response
            BR->>N: Lookup only, original method, input and ID
            N->>BE: Forward lookup with actual session
            BE->>N: Recheck permission for original command
            N-->>BE: Admission result
            BE->>DB: Read matching receipt if admitted
            DB-->>BE: Stored result or absent
            BE-->>N: Committed result, pending, unknown or rejection
            N-->>BR: Show confirmed result or recovery action
        end
        opt Independent asynchronous outbox publication
            BE->>Q: Role-authenticated publication
            Q-->>BE: Broker acknowledgement
        end
        Note over BE,Q: Publication can precede or follow the HTTP response
    end

    U->>A: Revoke browser access
    A->>N: Native IPC: revoke session
    Note over N,DB: Later admissions fail; previously accepted work may finish
```

## Boundary

- Userland has no Tauri bridge. Native Admin controls trust, session admission,
  runtime lifecycle and wallet custody; backend owns permissioned domain behavior.
- Native gateway validates browser ingress and removes supplied authority headers.
  Backend independently requires its allowed private TLS peer and native
  acceptance for protected application operations. CSRF remains an extra control.
- Stable browser identity is separate from private per-epoch service credentials.
  Runtime restart invalidates prior credentials and interactive sessions.
- Durable receipt replay, outbox delivery, downstream effect and external
  settlement have separate contracts. Broker deduplication is not exactly-once
  external execution; session revocation is not automation stop or order retraction.
- Cached images remain passive under direct navigation. Script-enabled artwork
  uses an opaque renderer; ordinary app-origin script remains command-authorizing.
- Public single-collection web uses SSR and its edge proxy with a read-only API
  surface. It does not use native trust/admission. Source development is another
  explicit composition.
- See [runtime trust](../desktop/07-local-runtime-trust.md#current-limits-and-future-direction)
  for outstanding resource-fetch and consumer-delivery
  limits, and the [implementation record](../desktop/trusted-userland/06-production-implementation.md)
  for dated execution and platform qualification.
