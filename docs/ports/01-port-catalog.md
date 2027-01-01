# Port Catalog

ArtGod-owned development, desktop, deploy, and observability ports live in the `427xx` range. The range reads as "art" in leet and keeps app services, local infra, and metrics endpoints visually grouped.

The runtime env defaults are sourced from `config/settings.manifest.toml` and generated into `.env.example` plus `shared/config/generated-settings-defaults.ts`. Docker/container listeners are declared in the compose and observability config files listed below.

Local collector ports can be overridden with repeatable
`yarn observability:up --port NAME=PORT` arguments. Local scrape ports use
`--metrics-port RUNTIME=PORT`, matching the exporter configured in the app.
See [local infrastructure](../development/01-local-development.md#local-infrastructure)
and `.env.observability.example`. The tables below list default ports.

## Installed Desktop Binding Scope

Native owns the installation’s browser-facing HTTPS origin on
`127.0.0.1:42710` by default. The default hostname is `artgod.localhost`. A developer can select a
[separate hostname](../development/01-local-development.md#development-browser-identity). The private backend and native authority each use a separate
OS-assigned IPv4 loopback port. Native passes those endpoints to the services
with their credentials for the current runtime epoch.

Bundled NATS uses `127.0.0.1:42720` by default. Native generates a loopback-only
configuration that requires TLS and maps authenticated client identities to
their role permissions. The desktop does not start the NATS monitoring listener.

The gateway and NATS ports are configurable. Rust requires the numeric IPv4
loopback address before launching children. The optional bidding metrics endpoint
also binds `127.0.0.1`, on `42753` by default, with only its port configurable.
Production desktop builds omit backend and indexer metrics and all profiling
and tracing exporters. Compose and hosted deployments configure their own
listeners.

The opt-in [local desktop build](../desktop/01-tauri-build-and-runtime.md#local-desktop-build-contract)
also includes the existing backend/indexer metrics endpoints on `42740`–`42752`
when enabled. Rust forces their hosts to `127.0.0.1`. Its existing trace and
profile exporters use the configured Tempo and Pyroscope URLs.

## App Layer

| Port    | Surface                            | Used By                                                           | Source                                                   |
| ------- | ---------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------- |
| `42700` | Frontend SSR web server            | Deploy `frontend-web` container `PORT`                            | `docker-compose.deploy.yml`                              |
| `42701` | Frontend dev/admin app             | Vite dev server, Tauri `devUrl`, attached Playwright              | `frontend/package.json`, `src-tauri/tauri.conf.json`     |
| `42702` | Private bidding automation E2E app | Vite E2E server                                                   | `frontend/package.json`                                  |
| `42703` | Public bidding automation E2E app  | Vite E2E public server                                            | `frontend/package.json`                                  |
| `42704` | Terraforms Hypercastle E2E app     | Vite E2E server                                                   | `frontend/package.json`                                  |
| `42705` | Bootstrap probe E2E app            | Vite E2E server                                                   | `frontend/package.json`                                  |
| `42706` | Bidding wallet E2E app      | Vite E2E server                                                   | `frontend/package.json`                                  |
| `42707` | Supervisor recovery E2E app        | Synthetic Admin runtime harness                                   | `frontend/package.json`                                  |
| `42708` | Admin observability E2E app        | Vite E2E server                                                   | `frontend/e2e/config-observability-harness.mjs`          |
| `42709` | Two-host public web E2E edge       | Built SSR handler and production backend with disposable fixtures | `shared/testing/public-web.ts`                           |
| `42710` | Desktop HTTPS or backend HTTP      | Native desktop gateway, or the development and hosted backend     | `config/settings.manifest.toml`, `backend/src/config.ts` |
| `42711` | Browser session E2E app            | Isolated browser and Admin UI harness                             | `frontend/src/lib/e2e/browser-session-fixtures.ts`       |
| `42712` | Collection views E2E app           | Built Userland collection and token preview fixtures              | `frontend/playwright.collection-views.config.ts`         |

## Local Infra

| Port    | Surface                    | Used By                                                                             | Source                                                                                        |
| ------- | -------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `42720` | NATS JetStream client port | Desktop bundled NATS, dev compose NATS, deploy NATS, smoke-test NATS container port | `config/settings.manifest.toml`, `docker-compose*.yml`, `src-tauri/src/runtime/supervisor.rs` |
| `42721` | Local RPC HTTP endpoint    | Default one-entry `RPC_URL_LIST`, smoke-test RPC URL, benchmark helper              | `config/settings.manifest.toml`, `.env.test.example`                                          |
| `42723` | NATS monitoring endpoint   | Dev/deploy compose NATS monitoring listener                                         | `docker-compose*.yml`                                                                         |
| `42724` | Smoke-test NATS host port  | Testcontainers host binding                                                         | `.env.test.example`                                                                           |

## External Node RPC

| Port   | Surface                | Used By                                          | Source                                        |
| ------ | ---------------------- | ------------------------------------------------ | --------------------------------------------- |
| `8545` | Ethereum JSON-RPC HTTP | Deploy one-entry `RPC_URL_LIST` endpoint pool    | External node compose + `.env.deploy.example` |
| `8546` | Ethereum JSON-RPC WS   | Deploy one-entry `RPC_WS_URL_LIST` endpoint pool | External node compose + `.env.deploy.example` |

## Observability Services

| Port    | Surface                | Used By                                                 | Source                                                                   |
| ------- | ---------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------ |
| `42730` | Loki HTTP API          | Local/deploy Loki, Alloy push URL, Grafana datasource   | `observability/loki/loki-config.yaml`                                    |
| `42731` | Tempo query/API HTTP   | Local/deploy Tempo, Grafana datasource                  | `observability/tempo/tempo-config.yaml`                                  |
| `42732` | Tempo OTLP HTTP ingest | Backend/indexer APM exporters                           | `config/settings.manifest.toml`, `observability/tempo/tempo-config.yaml` |
| `42733` | Pyroscope HTTP API     | Backend/indexer profile exporters, Grafana datasource   | `config/settings.manifest.toml`, `docker-compose*.yml`                   |
| `42734` | Prometheus HTTP UI/API | Local/deploy Prometheus, Grafana datasource             | `docker-compose*.yml`                                                    |
| `42735` | Grafana HTTP UI        | Local host-network Grafana and private deploy host bind | `docker-compose*.yml`                                                    |
| `42736` | Alloy HTTP endpoint    | Local/deploy Alloy listener                             | `docker-compose*.yml`                                                    |

## Metrics Endpoints

| Port    | Runtime                                 | Source                          |
| ------- | --------------------------------------- | ------------------------------- |
| `42740` | backend-api                             | `config/settings.manifest.toml` |
| `42741` | scheduler-worker                        | `config/settings.manifest.toml` |
| `42742` | sync-worker                             | `config/settings.manifest.toml` |
| `42743` | reorg-worker                            | `config/settings.manifest.toml` |
| `42744` | domain-worker                           | `config/settings.manifest.toml` |
| `42745` | offchain-ingest-worker                  | `config/settings.manifest.toml` |
| `42746` | opensea-stream-worker                   | `config/settings.manifest.toml` |
| `42747` | bootstrap-worker                        | `config/settings.manifest.toml` |
| `42748` | dead-letter-worker                      | `config/settings.manifest.toml` |
| `42749` | opensea-bootstrap-worker                | `config/settings.manifest.toml` |
| `42750` | opensea-reconcile-worker                | `config/settings.manifest.toml` |
| `42751` | opensea-reconcile-scheduler-worker      | `config/settings.manifest.toml` |
| `42752` | collection-extension-worker             | `config/settings.manifest.toml` |
| `42753` | bidding-bot (optional desktop loopback) | `config/settings.manifest.toml` |

## Public Edge Exception

The optional bundled Caddy service still publishes `80/tcp`, `443/tcp`, and `443/udp`. Those are public web ingress ports, not ArtGod service ports. Keeping them standard avoids requiring nonstandard public URLs and preserves automatic HTTP-to-HTTPS/ACME behavior.
