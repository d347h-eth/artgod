# Hosted Read-Only Topology

The hosted deployment is a self-operated, explicitly published collection read surface. Only
the reverse proxy is public; application services remain on Docker networks and
state remains in private volumes.

```mermaid
flowchart TB
    Visitor[Public browser]
    Proxy[Existing or bundled Caddy<br/>ports 80 and 443]

    subgraph Edge[public-edge network]
        Frontend[frontend-web<br/>SvelteKit SSR :42700<br/>request-local hostname scope]
        Backend[backend<br/>public read-only :42710]
    end

    subgraph Internal[private compose services and storage]
        NATS[NATS JetStream :42720]
        Workers[Indexer and bootstrap workers]
        Data[(artgod-data volume<br/>SQLite and token image cache)]
    end

    subgraph RpcNet[ethereum-rpc network]
        RPC[Operator Ethereum node<br/>HTTP :8545 / WS :8546]
    end

    subgraph PrivateOps[private observability bind]
        Grafana[Grafana :42735]
        Telemetry[Loki, Prometheus, Tempo,<br/>Pyroscope, and Alloy]
    end

    OpenSea[OpenSea APIs]
    Metadata[Metadata HTTP and IPFS]

    Visitor --> Proxy
    Proxy -->|page routes, original Host| Frontend
    Proxy -->|API, health, cached media| Backend
    Frontend -->|INTERNAL_BACKEND_ORIGIN| Backend

    Backend --> Data
    Backend --> RPC
    NATS --> Workers
    Workers --> NATS
    Workers --> Data
    Workers --> RPC
    Workers --> OpenSea
    Workers --> Metadata

    Backend -. logs and optional metrics, traces, profiles .-> Telemetry
    Workers -. logs and optional metrics, traces, profiles .-> Telemetry
    Telemetry --> Grafana
```

## Exposure Contract

- `frontend-web`, backend, NATS, and worker services have no permanent host port
  publication in the default deploy composition; SQLite and cached media remain
  inside the shared `artgod-data` volume.
- Public mode keeps health, default-chain, and runtime-config reads plus
  scope-guarded collection and chain reads. It omits collection listing,
  bootstrap, customization routes, trading mutations, and CSRF issuance.
- `PUBLIC_APP_SITES` binds each hostname to its prepared chain/collection.
  Unknown hosts return 404. The backend admits the union of published scopes;
  aliases share cache owners, and an unavailable scope cannot replace another's
  state. Legacy `public_single_collection` retains compiled singleton routing.
- The frontend server uses `INTERNAL_BACKEND_ORIGIN` for SSR. Browser API reads
  use the public same-origin proxy path.
- Grafana is published only on the explicitly configured private host address;
  it does not join `public-edge`.

See the [hosted deployment runbook](../deploy/01-web-hosted-read-only.md) and
[HTTP security modes](../backend/02-http-security-and-deployment-modes.md).
