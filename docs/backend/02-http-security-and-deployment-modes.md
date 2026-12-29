# Backend HTTP Security and Deployment Modes

The backend has local and public compositions with deliberately different route surfaces:

- `standard` serves the local Admin/Userland application and includes operator
  mutations;
- `public_single_collection` serves a read-only view constrained to one
  configured chain and collection;
- `public_read_only` serves the explicitly published collections in runtime
  hostname bindings (`PUBLIC_APP_SITES`).

Changing the frontend navigation alone cannot turn one mode into the other. The
backend route registry and scope guards enforce the server-side boundary.

Transport authentication is a separate choice. Installed artifacts require native
bootstrap and private mutual TLS. Full/source artifacts explicitly select
development or public runtime mode. A public flag cannot downgrade an installed
artifact's immutable authentication policy.

## Installed Desktop Transport

The browser reaches the native HTTPS gateway at the configured workspace address.
Native owns trust, pairing, scoped sessions, expiry and revocation. The gateway
strips supplied authority headers and forwards the real session over private
mutual TLS; backend application ports request native permission/operation
acceptance before domain execution. Host/Origin/CSRF remain additional controls.
Installed composition derives its canonical origin and secure cookie settings
from native bootstrap.

Private backend routes allow only their permitted service roles. Supervisor
readiness requires the current certificate identity, epoch and nonce. The private
backend port comes from bootstrap; the configured public desktop port belongs
to native HTTPS. The [request diagram](../diagrams/04-desktop-userland-request-path.md)
and [runtime trust contract](../desktop/07-local-runtime-trust.md) describe that path.

Browser reads of `/health/runtime` require **View runtime status** and cached
token images require **View collections**. Fastify's matched route determines
these checks even when a client percent-encodes a static path segment. Only the
Supervisor's private readiness request receives the runtime epoch and nonce.

Bootstrap contract discovery, sample inspection, image-cache estimation and
OpenSea slug resolution require **Manage collections**. These setup actions
can initiate external calls, including RPC requests. **View collections**
still permits browsing bootstrap runs and their progress. Permission checks
do not restrict fetch destinations for an authorized operator.

Installed Userland sends each write with a stable operation ID. After an
ambiguous response it can ask the same endpoint for the stored result, using the
same method, input, ID and normal admission checks. That lookup cannot start
work. An authenticated CSRF exchange confirms lookup support through the native
gateway before use. A backend without installed receipt support rejects requests
marked as recovery. The [shared contract](../../shared/security/runtime-contract.json)
owns the headers and outcome values. Streamed bootstrap commands carry their
outcome in the terminal record.

New installed writes use the browser's creation time in Unix milliseconds,
an underscore and a random UUID v4. Backend looks up an admitted existing
result first. If none exists, an undated, malformed, future or at least
30-day-old ID cannot execute a mutation. Earlier plain UUIDs can only recover
an existing result. Reload an older tab before making new changes. Backend
returns the `expired` outcome for a retired ID with no result. Userland
releases that ID and reports the failure without resubmitting. Check the
current state and any marketplace effects before starting a new operation.

New DTO digests use UTF-16 code-unit ordering for object keys. A reserved
string prefix distinguishes bigint values from ordinary objects and strings.
Only lookup of undated browser requests uses the earlier JSON ordering.

Backend admits bidding writes from connected Userland with the required
permission and validates the job or command. It commits the request receipt,
job revision and command rows together. Trading reads durable work from
SQLite after unlock. NATS wakes it after commit. Browser status comes from
the job, bot heartbeat, tracked order and cancellation evidence.

## Standard API and Non-Installed Local Transport

Standard mode registers the full local read surface, the CSRF issuer, and Admin
mutation routes.
Every `POST`, `PUT`, `PATCH`, or `DELETE` request must pass all of these checks
before its handler runs, regardless of the URL spelling:

1. the normalized `Host` header is in `BACKEND_ALLOWED_HOSTS`;
2. the normalized `Origin` header is in `BACKEND_ALLOWED_ORIGINS`;
3. the `X-ArtGod-CSRF` header is present;
4. the trimmed header token matches the `artgod_csrf` cookie.

`GET /api/security/csrf` returns the token in the response body and sets a
32-hex-character, `HttpOnly`, `SameSite=Strict`, 24-hour cookie. Set
`BACKEND_CSRF_COOKIE_SECURE=true` when the browser reaches the backend over
HTTPS.

Allowed-origin CORS responses echo only a configured origin, enable credentials,
and set `Vary: Origin`. There is no wildcard credentialed CORS policy.

## Public Read-Only Modes

Public mode does not register the CSRF issuer or any Admin routes. Its read
surface includes health/config reads plus collection, token, activity, trait,
holder, preview, tokenURI, bid-book, owner-resolution, and blockspace reads that
are useful to the public site.

Route guards admit only configured public chain/collection pairs. In
`public_read_only`, those pairs are the deduplicated union of `PUBLIC_APP_SITES`
bindings; the API can serve that union through either site hostname. Hostnames
select frontend page context, not an API authentication tenant. An unpublished
collection remains inaccessible even when its database row is live.

In legacy `public_single_collection`, guards still require `PUBLIC_APP_CHAIN_REF`
and `PUBLIC_APP_COLLECTION_REF`. Blockspace ignores caller selection and fixes
that collection, including when `collection=other` is supplied. In
`public_read_only`, both blockspace endpoints require an explicit published
`collection` query: missing selection returns 400; `any`, unknown, unpublished
selections and wrong chains return 404 before coverage work. Responses expose
only the selected context. Cache-disabled reads retain these guards.

Both public modes omit private bidding context, job attribution, settings and
pricing-tier controls. Collection-specific media, traits and presentation remain
extension-owned. No collection-specific contract is imported by public hosting.

The shared deployment parser rejects unknown modes, malformed or empty binding
arrays, duplicate normalized hosts and invalid references. Host bindings accept
DNS names without schemes, ports, paths or wildcards; case and a trailing dot
normalize. Both public modes accept collection slugs under the bootstrap rules,
including leading, trailing or consecutive hyphens. Chain references use chain
slugs or decimal IDs and match textually: configuring `ethereum` does not also
admit `1`. Use the same canonical pair for every alias of a collection.

See the [hosted topology](../diagrams/08-hosted-read-only-topology.md) and
[deployment runbook](../deploy/01-web-hosted-read-only.md).

## Listener and Network Boundary

Installed desktop exposes native HTTPS on loopback and keeps backend/authority
services private and mutually authenticated. NATS uses native-provisioned TLS
roles. Source development uses its explicitly selected listener configuration.
The [port catalog](../ports/01-port-catalog.md) is canonical.

In the hosted Docker composition:

- the backend and `frontend-web` listeners remain on private Compose networks;
- `frontend-web` uses the private backend origin for server-side requests;
- the public edge proxy is the browser-facing ingress;
- SQLite, NATS, indexer workers, and observability services are not public API
  endpoints.

The hosted composition builds SSR web and the full runtime with explicit public
mode. Visitors do not use native installation trust or browser pairing. Its
private Compose network does not inherit desktop epoch PKI.

Host/origin/CSRF checks are defense in depth, not a reason to expose standard
mode directly to an untrusted network.

## Cached Media

The backend serves `/media/token-images/...` from the configured token-image
cache through a dedicated static route. Public requests must resolve to a
currently published numeric chain/collection identity. Missing or unpublished
collections return 404, including after deletion/recreation changes their IDs.
The proxy must forward this prefix to backend as well as API and health paths.
The route rejects encoded separators, dot segments and malformed storage IDs
before public admission. The route resolves the configured cache root and
target to their canonical paths and serves regular files inside that root.
Public requests also reject aliases to a different cache path, including
another collection. The cache can be created after Backend starts. Its owner
must still protect it from concurrent filesystem tampering.

Cached responses carry a passive CSP sandbox, `nosniff`, `no-referrer` and
the same Permissions Policy as Userland static responses. Original SVG bytes
remain renderable as images and cannot gain application-origin scripting when
opened directly. Script-enabled artwork uses the separate opaque renderer. This
passive image policy is not a blanket egress policy.

## Observability and Sensitive Data

HTTP metrics and spans use registered route templates rather than raw URLs.
Query-cache response diagnostics may retain allowlisted query keys, but they
drop query values.
Secrets, CSRF tokens, wallet material, raw keystore passwords, and full
marketplace credentials must never be logged or added as telemetry attributes.

## What This Boundary Does Not Prove

Host/origin/CSRF checks in non-installed local transport do not provide native
session admission. Installed transport adds that authority but retains its
credential-theft and same-origin-script limits. HttpOnly does not stop session
riding. Wallet keys remain in Rust/native custody and one-shot secret handoff,
not browser HTTP responses.

Acceptance, database commit, publication and external settlement are distinct.
Revocation blocks later admissions and does not retract earlier accepted work.
For untrusted resource fetching and broker permissions, see
[Local Runtime Trust](../desktop/07-local-runtime-trust.md#current-limits-and-future-direction).
`BKL-052` remains partial in the [backlog](../planning/01-unified-backlog.md).

## Verification

Use repository-owned checks:

```sh
yarn workspace @artgod/backend test
yarn test:desktop:listener-boundaries
yarn check:docs
```

For the hosted composition, use the internal frontend probe described in the
[deployment runbook](../deploy/01-web-hosted-read-only.md); a host-side backend
`curl` is not expected when the service has no published host port.
