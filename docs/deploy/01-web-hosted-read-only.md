# Web-Hosted Read-Only Instance

This document describes the current hosted deployment for a public, read-only ArtGod instance.

`public_read_only` supports one SSR process for several hostname-bound
collections, sharing the backend, workers, SQLite and NATS. Each hostname keeps
flat URLs. The backend admits only the configured public collection set.
Collection preparation is independent operator work; a hostname binding does
not bootstrap a collection or prove its readiness.

The existing `public_single_collection` mode remains supported without URL or
scope changes. For example, Terraforms retains:

- `terraforms.artgod.network/` -> Terraforms tokens
- `terraforms.artgod.network/activity` -> Terraforms activities
- `terraforms.artgod.network/bidding` -> Terraforms offers and bid-book views
- `terraforms.artgod.network/holders` -> Terraforms holders
- `terraforms.artgod.network/holders/:owner_ref` -> Terraforms owner tokens
- `terraforms.artgod.network/blockspace` -> Terraforms blockspace coverage
- `terraforms.artgod.network/extensions/terraforms/hypercastle` -> Hypercastle explorer
- `terraforms.artgod.network/:token_ref` -> Terraforms token detail

## Shape

- By default, the ArtGod deploy stack is prepared to sit behind an already-running VPS-wide Caddy or other reverse proxy.
- The deploy compose also includes an optional bundled Caddy service behind the `bundled-caddy` compose profile.
- The browser-facing UI is the SSR web frontend (`frontend/build-web`).
- The backend API is a separate service.
- NATS and all indexer workers run alongside them in Docker.

The deploy compose intentionally keeps public writes/admin surfaces disabled by route registration:

- backend runs in `public_read_only` or legacy `public_single_collection` mode
- collection and chain data routes are read-only and reject references outside
  the explicitly published set
- read-only health, default-chain, and runtime-config routes also remain
  registered
- bootstrap and customization routes are not registered
- collection-list routes are not registered
- CSRF issuance route is not registered

This is the intended mode for a public browse-only instance that you administer manually under the hood.

See the [hosted read-only topology](../diagrams/08-hosted-read-only-topology.md)
for the ingress, SSR, API, worker, RPC, and observability boundaries.

## Files

- `docker-compose.deploy.yml`
- `Dockerfile.deploy`
- `Caddyfile.deploy`
- `.env.deploy.example`

## Shared Docker Edge Network

To let an existing Caddy container from another compose project reach ArtGod directly by container DNS name, create a shared external Docker network once on the VPS:

```sh
docker network create public-edge
```

ArtGod joins that network with stable aliases:

- `artgod-backend`
- `artgod-frontend`

If you want a different network name, set `PUBLIC_EDGE_NETWORK` in `.env.deploy` and use the same name from the other compose project.

## Shared Ethereum RPC Network

If the Ethereum node runs in a separate Docker compose project on the same VPS, create a second shared external Docker network for RPC traffic:

```sh
docker network create ethereum-rpc
```

Attach the node container and ArtGod runtimes to that network. The node should expose a stable Docker DNS alias that matches the deploy RPC URLs:

- `RPC_URL_LIST=[{"url":"http://ethereum-rpc:8545","weight":1}]`
- `RPC_WS_URL_LIST=[{"url":"ws://ethereum-rpc:8546","weight":1}]`

Keep this network separate from `public-edge`. The public edge network is for Cloudflare/Caddy-to-ArtGod web ingress; the RPC network is for private backend/indexer-to-node traffic.
`RPC_URL_LIST` is a weighted endpoint pool; for one same-host node, use `[{"url":"http://ethereum-rpc:8545","weight":1}]`.

## Public Routing

### Reusing an Existing VPS Caddy

If you already have a Caddy container running from another compose project, connect that Caddy service to the same external network and route:

- `/api/*`, `/health/*`, and `/media/token-images/*` -> `artgod-backend:42710`
- everything else -> `artgod-frontend:42700`

Example Caddy site block:

```caddy
terraforms.artgod.network, 111k.artgod.network {
  encode zstd gzip

  @backend path /api/* /health/* /media/token-images/*
  reverse_proxy @backend artgod-backend:42710

  reverse_proxy artgod-frontend:42700
}
```

Note that the SSR frontend itself should not call the backend through the public site origin during server-side rendering. In deploy mode it uses a separate internal origin (`INTERNAL_BACKEND_ORIGIN`, default `http://backend:42710`) so SSR requests go straight to the backend container instead of being treated as same-origin internal frontend requests.

### Optional Bundled Caddy

The bundled Caddy service exposes:

- `http://:80`
- `https://:443`

Its routing is:

- `/api/*`, `/health/*`, and `/media/token-images/*` -> `backend:42710`
- everything else -> `frontend-web:42700`

ArtGod `backend` and `frontend-web` are not published to host ports by default. They are reachable only on the Docker networks (`default` and the shared `public-edge` network), which avoids host-port conflicts with other stacks on the VPS.

`nats` is also internal-only and not published to the host.

## DNS And Firewall

Before starting the stack:

- point every published hostname at the VPS with an `A` / `AAAA` record
- for bundled Caddy, set `PUBLIC_SITE_HOST` to its comma-separated hostnames
  (for example `terraforms.artgod.network, 111k.artgod.network`)
- open inbound `80/tcp`, `443/tcp`, and `443/udp`
- retain a valid `PUBLIC_BACKEND_ORIGIN` fallback, e.g. `https://terraforms.artgod.network`;
  browsers use same-origin API paths for each site
- create the shared Docker edge network before starting the stack

## Build And Start

Complete [SQLite storage initialization or upgrade](#sqlite-storage-upgrade)
before the first start or an upgrade. The recovery executable also creates the
indexes required by a fresh database.

1. Copy the deploy env template:

```sh
cp .env.deploy.example .env.deploy
```

2. Fill the required values in `.env.deploy`:

- `PUBLIC_SITE_HOST`
- `PUBLIC_BACKEND_ORIGIN`
- `INTERNAL_BACKEND_ORIGIN=http://backend:42710`
- `PUBLIC_EDGE_NETWORK=public-edge`
- `ETHEREUM_RPC_NETWORK=ethereum-rpc`
- `PUBLIC_APP_DEPLOYMENT_MODE=public_read_only`
- `PUBLIC_APP_SITES` with the prepared collection bindings shown below
- `BACKEND_QUERY_CACHE_PROVIDER=memory`
- `BACKEND_PUBLIC_BLOCKSPACE_CACHE_REFRESH_MS=60000`
- `BACKEND_QUERY_CACHE_TOKEN_PREVIEW_FRESH_MS=600000`
- `BACKEND_QUERY_CACHE_TOKEN_PREVIEW_STALE_MS=1200000`
- `RPC_URL_LIST=[{"url":"http://ethereum-rpc:8545","weight":1}]`
- `RPC_WS_URL_LIST=[{"url":"ws://ethereum-rpc:8546","weight":1}]` if using the node WebSocket endpoint
- `OPENSEA_API_KEY`

Example runtime binding configuration in `.env.deploy`:

```dotenv
PUBLIC_APP_DEPLOYMENT_MODE=public_read_only
PUBLIC_APP_SITES='[{"hostname":"terraforms.artgod.network","chainRef":"ethereum","collectionRef":"terraforms"},{"hostname":"111k.artgod.network","chainRef":"ethereum","collectionRef":"second-collection"}]'
```

Replace `second-collection` with the slug of the prepared collection in this
instance. For 111K, see the [embedded mainnet bootstrap contract](../extensions/03-111k-bootstrap.md)
and [collection views and trait catalogs](../extensions/04-111k-trait-catalogs.md).
Host aliases for the same chain and collection share their caches. `PUBLIC_APP_CHAIN_REF` and
`PUBLIC_APP_COLLECTION_REF` apply only to legacy singleton mode and are ignored
in `public_read_only`; leave `PUBLIC_APP_SITES` blank in other modes.

This composition still indexes its configured chain. A binding with a different
chain reference does not create another chain runtime.

Bindings are read by backend at startup. To add, change or withdraw a published
site in an existing `public_read_only` deployment, update bindings and the
operator's Caddy routes, then recreate backend using the same Compose project,
profiles and volumes. Frontend does not need a per-collection rebuild; reload
existing browser pages after applying bindings. There is no hot configuration
reload. Changing the compiled deployment mode, legacy scope or fallback origin
still requires rebuilding the shared image and recreating its consumers.

Keep the original Host header through the page proxy and leave adapter-node
`ORIGIN` unset: a fixed ORIGIN would collapse hostname selection. The checked-in
Caddyfile does not rewrite Host. Do not enable forwarded-host processing from
untrusted sources. SSR uses `INTERNAL_BACKEND_ORIGIN`; the API publication guard
uses explicit scope, not the SSR connection's internal Host. Unknown page hosts
return 404 and a multi-site artifact paired with an incompatible backend mode
returns 503. Missing collections return 404 on direct/cold reads, without
selecting another collection. Cache owners keep their existing failure policies:
page refresh failures retain that scope's last successful page, while blockspace
retires an observed missing/ineligible scope at refresh. Temporary blockspace
failures retain prior success and cold failures return 503.

If enabling deploy observability, also set:

- `INDEXER_METRICS_ENABLED=true`
- `BACKEND_METRICS_ENABLED=true`
- `INDEXER_APM_ENABLED=true`
- `BACKEND_APM_ENABLED=true`
- `OBSERVABILITY_OTLP_HTTP_URL=http://tempo:42732/v1/traces`
- `OBSERVABILITY_PYROSCOPE_URL=http://pyroscope:42733`
- `OBSERVABILITY_GRAFANA_HOST_BIND_IP=10.77.0.1` or the private WireGuard/listen IP for the VPS
- `OBSERVABILITY_GRAFANA_HOST_BIND_PORT=42735`
- `OBSERVABILITY_GRAFANA_ADMIN_PASSWORD` to a non-default value

3. Follow [SQLite storage upgrade](#sqlite-storage-upgrade) to build the image,
   initialize or recover the database, and start services. Include any profiles
   selected below throughout that procedure. The following startup variants
   assume recovery has already succeeded.

To start the same stack with Loki, Alloy, Prometheus, Tempo, Pyroscope, and Grafana:

```sh
yarn observability:fix-permissions
docker compose --env-file .env.deploy -f docker-compose.deploy.yml --profile observability up --build -d
```

If you want to use the bundled Caddy instead of an existing VPS proxy:

```sh
docker compose --env-file .env.deploy -f docker-compose.deploy.yml --profile bundled-caddy up --build -d
```

Profiles can be combined:

```sh
yarn observability:fix-permissions
docker compose --env-file .env.deploy -f docker-compose.deploy.yml --profile bundled-caddy --profile observability up --build -d
```

If you need temporary direct host access to backend/frontend for debugging, use a one-off compose override or `docker exec`/`docker compose exec` inside the stack rather than permanent host port bindings.

4. Inspect logs:

```sh
docker compose --env-file .env.deploy -f docker-compose.deploy.yml logs -f caddy
docker compose --env-file .env.deploy -f docker-compose.deploy.yml logs -f backend
docker compose --env-file .env.deploy -f docker-compose.deploy.yml logs -f indexer-sync-worker
```

Verify SSR from inside `frontend-web`. Run this once per published hostname,
using its exact DNS name as the final argument:

```sh
docker compose --env-file .env.deploy -f docker-compose.deploy.yml exec -T frontend-web \
    node -e 'const host = process.argv[1];
      require("node:http").get("http://127.0.0.1:42700/", { headers: { Host: host } }, res => {
        console.log(host, res.statusCode);
        res.resume();
        process.exitCode = res.statusCode === 200 ? 0 : 1;
      }).on("error", err => { console.error(err.message); process.exitCode = 1; });' terraforms.artgod.network
```

Expect the hostname and `200`. The HTTP request connects over loopback and
sends the published Host for collection selection. Check backend health separately:

```sh
docker compose --env-file .env.deploy -f docker-compose.deploy.yml exec -T backend \
    node -e "fetch('http://127.0.0.1:42710/health/runtime').then((response) => { console.log(response.status); process.exit(response.ok ? 0 : 1); })"
```

Expect `200`. Open a token through each public hostname and verify the collection
and token displayed. For cached media, request an actual `/media/token-images/...`
URL from the page **through the public hostname** and verify its image response.
To isolate a proxy problem, request the same path directly from the backend
inside its container at `http://127.0.0.1:42710`.

## SQLite Storage Upgrade

Use this manual procedure for a first installation or an existing deployment's
storage upgrade. On an existing database, it removes obsolete market data and
old listing history while preserving current valid orders, user state and lifetime
data. Read the
[storage changes](../development/03-sqlite-storage-and-recovery.md#1-what-users-keep-and-lose)
before proceeding.

Use the same Compose project name, profiles, overrides and `.env.deploy` as the
running deployment for every command. The one-off container inherits its
`artgod-data` volume and `ARTGOD_DB_PATH` (normally `/data/sqlite/main/db`).
Do not substitute a new project/volume or run this while app services are active.

1. Check out the upgraded release and build its shared app image. This can run
   before downtime:

    ```sh
    docker compose --env-file .env.deploy -f docker-compose.deploy.yml build backend
    ```

2. Stop the deployment, keeping its data volumes:

    ```sh
    docker compose --env-file .env.deploy -f docker-compose.deploy.yml stop
    ```

3. Run recovery in the foreground, without starting dependencies:

    ```sh
    docker compose --env-file .env.deploy -f docker-compose.deploy.yml run --rm --no-deps backend \
      ./scripts/deploy/run-node-runtime.sh \
      indexer/dist-desktop/sqlite-market-data-maintenance.mjs
    ```

    Wait for exit code **0** and the final `recovery` output with stage `complete`.
    On failure, leave services stopped, inspect the error and rerun this command
    after resolving it. Committed recovery progress is reused.

4. Only after recovery succeeds, start services from the upgraded image:

    ```sh
    docker compose --env-file .env.deploy -f docker-compose.deploy.yml up -d
    ```

    Run the frontend and `/health/runtime` checks under [Build And Start](#build-and-start).

This command performs logical recovery and its final checkpoint, **not** optional
`VACUUM` compaction. Freed pages can be reused even if the main file stays large.
Do not delete SQLite sidecars or use `down -v`. Compose does not enforce this
sequence automatically; the operator owns it. The procedure has been checked
against the image, wrapper and volume configuration but not executed on the
managed deployment as part of this branch.

## Observability

The deploy compose defines an `observability` profile with:

- Loki for log storage.
- Alloy for Docker log discovery and forwarding to Loki.
- Prometheus scraping backend and indexer worker `/metrics` endpoints over the compose network.
- Tempo receiving OTLP HTTP traces at `http://tempo:42732/v1/traces`.
- Pyroscope receiving profiles at `http://pyroscope:42733`.
- Grafana published only on the configured host interface as `OBSERVABILITY_GRAFANA_HOST_BIND_IP:OBSERVABILITY_GRAFANA_HOST_BIND_PORT`, default `10.77.0.1:42735`.

Alloy reads Docker logs through a read-only `/var/run/docker.sock` mount and keeps only containers labeled with `com.artgod.observability.logs=true`. The app, NATS, and bundled Caddy services carry that label; observability service logs are intentionally not scraped by default.

Grafana uses deploy-specific datasource provisioning under `observability/grafana/provisioning-deploy/datasources` because deploy containers talk to each other by compose service name instead of localhost.

## Manual Admin

Because public write/admin routes are not exposed in this deployment mode, run
initial collection bootstrap before switching the stack to
`PUBLIC_APP_DEPLOYMENT_MODE=public_single_collection`.

For the first Terraforms load, run the deploy stack with
`PUBLIC_APP_DEPLOYMENT_MODE=standard` only while the public reverse proxy is
disabled or otherwise prevented from reaching the admin-capable backend. Then
trigger bootstrap from inside the `backend` container. The trigger uses the
backend API contract: it probes the contract, resolves the same
extension/image-cache submit body as the frontend form, fetches CSRF, and posts
the durable bootstrap create request.

```sh
docker compose --env-file .env.deploy -f docker-compose.deploy.yml exec backend \
    node --require /app/.pnp.cjs \
    --experimental-loader /app/.pnp.loader.mjs \
    --import tsx \
    /app/indexer/scripts/trigger-bootstrap.ts \
    --chain-id 1 \
    --slug terraforms \
    --opensea-slug terraforms \
    --address 0x4e1f41613c9084fdb9e34e11fae9412427480e56 \
    --deployment-block 13823015 \
    --metadata-mode strict
```

After operator-owned preparation completes, configure the intended public mode,
rebuild the shared app image, and recreate its consumers before enabling public
ingress. For an existing `public_read_only` image, later site bindings are a
runtime backend change; no bootstrap or CLI change is part of public serving.
The existing legacy singleton switch still requires rebuilding frontend and
backend:

```sh
docker compose --env-file .env.deploy -f docker-compose.deploy.yml up --build -d backend frontend-web
```

The rebuild is required because the deployment mode and public scope are
frontend build inputs as well as backend runtime inputs. Do not expose
`standard` mode as a public hosted deployment; it registers local operator
mutations that are intentionally absent from the public mode.

## Notes

- Project versioning is documented in `docs/development/01-local-development.md`.
- The deploy stack does not take a separate app-version env override; the frontend build reads the root workspace version directly.
- `PUBLIC_BACKEND_ORIGIN` is a compiled SSR fallback. Browser reads use their
  current origin; this value never selects a collection. Keep
  `INTERNAL_BACKEND_ORIGIN` configured for hosted SSR.
- `INTERNAL_BACKEND_ORIGIN` is the runtime-only backend origin used by the SSR frontend server process itself; in the default compose setup it should stay `http://backend:42710`.
- `PUBLIC_SITE_HOST` is consumed by optional bundled Caddy and accepts a
  comma-separated hostname list. External Caddy remains operator-managed.
  `Caddyfile.deploy` is generated by `yarn config:generate` so its media prefix
  follows the shared backend path contract.
- `PUBLIC_EDGE_NETWORK` is the shared external Docker network used to reach `artgod-backend` and `artgod-frontend` from another compose project.
- `ETHEREUM_RPC_NETWORK` is the shared external Docker network used by backend/indexer runtimes to reach a same-host Ethereum node without publishing RPC beyond the host.
- In same-host reth deployments, use `RPC_URL_LIST=[{"url":"http://ethereum-rpc:8545","weight":1}]` and `RPC_WS_URL_LIST=[{"url":"ws://ethereum-rpc:8546","weight":1}]`; the reth container must join `ETHEREUM_RPC_NETWORK` with the `ethereum-rpc` alias.
- `OBSERVABILITY_GRAFANA_HOST_BIND_IP` and `OBSERVABILITY_GRAFANA_HOST_BIND_PORT` publish deploy Grafana privately on the host, for example `http://10.77.0.1:42735` over WireGuard. Grafana is not joined to `public-edge` by default.
- `PUBLIC_APP_DEPLOYMENT_MODE` is a frontend build input and backend runtime
  input. The legacy chain/collection refs are also compiled. `PUBLIC_APP_SITES`
  is backend runtime configuration returned through the sanitized runtime-config
  use case and resolved independently for each SSR/hydration load.
- `BACKEND_QUERY_CACHE_PROVIDER`, `BACKEND_PUBLIC_COLLECTION_*`, `BACKEND_PUBLIC_BLOCKSPACE_CACHE_REFRESH_MS`, and `BACKEND_QUERY_CACHE_TOKEN_PREVIEW_*` are backend runtime-only env vars. They do not affect the frontend image build. Recreating only the `backend` container is enough after changing them.
- `BACKEND_QUERY_CACHE_PROVIDER=memory` enables the backend in-memory query cache for the public VPS deployment.
- `BACKEND_PUBLIC_COLLECTION_CACHE_REFRESH_MS` controls how often the backend refreshes the cached public collection page (`listed`, first page, no filters) in the background.
- With the memory provider, the same setting controls the collection chart's
  fills snapshot TTL (default 30 seconds). That snapshot loads on request,
  expires without a stale fallback, and retains one entry per distinct published
  collection with at most 100,000 observations each. Range/bucket changes reuse it; manual refresh may
  still see the cached snapshot until expiry. Desktop chart reads are uncached.
  Trait-filtered chart requests bypass the snapshot and match current token attributes.
- `BACKEND_PUBLIC_COLLECTION_PREVIEW_WARM_REFRESH_MS` controls how often each
  background collection refresh also triggers preview warmup for its current
  250 visible tokens. Collections with mapped views, including 111K, skip this
  warmup and resolve each token's current catalog when its preview is requested.
  Warmup batches for eligible collections run serially. The
  `BACKEND_QUERY_CACHE_TOKEN_PREVIEW_WARMUP_CONCURRENCY` default of 3 is a
  process-wide warmup budget. Foreground preview reads retain their existing
  behavior. The default 250 preview entries are shared across the process,
  so two full warmups compete for retention; this deliberately preserves the
  existing memory bound rather than multiplying it by collection count.
- `BACKEND_PUBLIC_BLOCKSPACE_CACHE_REFRESH_MS` controls the shared freshness of
  coverage and saved blockspace responses independently for each configured
  public collection. The
  first request loads coverage; the first request after expiry starts a full
  refresh while previous success remains available. Idle time does no work.
  See [blockspace caching](../indexer/16-blockspace-exploration.md#public-single-collection-cache).
- `BACKEND_QUERY_CACHE_TOKEN_PREVIEW_*` controls the preview-modal cache itself. That cache stores only default-media token previews, serves stale responses during the grace window, and refreshes them in the background when an individual preview entry goes stale.
- `INDEXER_METRICS_ENABLED=true` starts per-worker Prometheus HTTP endpoints; `BACKEND_METRICS_ENABLED=true` starts the backend API Prometheus endpoint on `BACKEND_METRICS_PORT` (`42740` by default).
- `INDEXER_METRICS_HOST=0.0.0.0` and `BACKEND_METRICS_HOST=0.0.0.0` are required so Prometheus can scrape across the compose network.
- `INDEXER_APM_ENABLED=true` starts indexer trace/profile exporters; `BACKEND_APM_ENABLED=true` starts backend API trace/profile exporters. In deploy mode `OBSERVABILITY_OTLP_HTTP_URL` and `OBSERVABILITY_PYROSCOPE_URL` must be the service-name URLs `http://tempo:42732/v1/traces` and `http://pyroscope:42733`, not localhost.
- The deploy image relies on the repo’s Yarn allowlist policy during `yarn install --immutable --inline-builds`: `enableScripts: false` stays in effect globally, while allowlisted packages such as `esbuild` are still built through `dependenciesMeta.built: true`. `better-sqlite3` is then built explicitly and narrowly through `yarn build:sqlite-native`, which invokes its trusted package-local `install` script from inside the unplugged package directory and hard-fails if the native SQLite binding is still missing from `.yarn/unplugged`.
- The deploy image keeps `sharp` external to the runtime bundle so Yarn PnP resolves it from the indexer package boundary and its optional `@img/*` native packages remain visible. After `yarn build:runtime`, the image runs `scripts/build/check-native-runtime-dependencies.mjs` to require `better-sqlite3` and `sharp` from runtime-artifact issuers before the final image is assembled.
- The deploy image and desktop build reuse the same backend/indexer entrypoints
  and artifact builder, but select different release profiles: deploy retains
  the full observability graph and Yarn PnP, while desktop keeps
  backend/indexer metrics and every APM/profile path on no-op adapters, admits
  only the narrow loopback trading Prometheus facade, and uses isolated
  package-local native dependencies.
- SQLite is persisted in the named Docker volume mounted at `/data`.
- Bundled Caddy certificates and config state are persisted in the named Docker volumes `caddy-data` and `caddy-config`.
- Deploy observability data is persisted in the named Docker volumes `loki-data`, `tempo-data`, `pyroscope-data`, `prometheus-data`, and `grafana-data`.

## Capacity and Serving Verification

Page/blockspace instances exist only for configured distinct scopes, with aliases
sharing an instance. Each page keeps one default snapshot of up to 250 tokens. Each
blockspace instance retains at most 64 responses, admits 64 requests with 8
distinct pending responses, and can use up to 32 MiB of bitmap membership plus
prefix data. Two published scopes therefore permit two such bounds; this is not
a process memory estimate. Chart retention is one bounded snapshot per scope.
Preview entry capacity remains process-wide. Keep existing freshness settings
and choose deployment capacities against the operator's measured headroom.
The controlled harness records memory after loading both coverage scopes in
`tmp/public-web-memory.json`. Its combined source backend, SSR and TypeScript
loader process is not a sizing estimate for separate deploy containers or large
production collections.

Run the repository-owned checks:

```sh
yarn config:check
yarn test:deploy:config
yarn test:public:web
yarn test:bidding:automation:public
yarn check:docs
```

The built web test exercises actual SSR and Chromium hydration through a
controlled edge and production backend with disposable prepared collections.
Backend integration additionally checks unpublished media/API denial, independent
historical-coverage refresh/failure and all-scope shutdown. It does not build or
start Docker, qualify a live Caddy, measure public-traffic capacity, or establish
111K readiness. A real rollout must verify both hosts through the actual proxy
and retain the existing Compose project, profiles, networks, backups and volumes.
Withdraw a failed site binding/route without purging its collection or removing
volumes. Image/schema rollback needs its separately qualified recovery procedure.
