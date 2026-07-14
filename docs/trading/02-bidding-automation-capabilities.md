# Bidding Automation Capabilities

This document is the current-state feature reference for bidding automation UI/UX and its backend API surface.
All bidding surfaces follow the user-perspective and product-language contract in
`docs/ui/00-user-perspective-and-language.md` and the shared control/layout
contract in `docs/ui/01-interaction-guidelines.md`.

## Core Invariants

- SQLite is the authoritative declared-state store for bidding jobs, price tiers, collection settings, and durable bot command signals.
- The bidding bot owns marketplace side effects, active-offer cancellation, OpenSea snapshot refreshes, and runtime bid decisions.
- The Userland bidding UI creates or edits declared intent; it never bypasses backend use cases or calls trading adapters directly.
- Bot snapshot projection is a display read model and never replaces the runtime's own authoritative snapshot for bidding decisions.
- `orders` fallback data is passive bid-book display only and never feeds bidder competitiveness or placement decisions.
- Public single-collection mode may expose read-only offers and token bid books, but it must not expose bidding jobs, price tiers, presets for extra targets, or write controls.
- Amounts shown in UI/API fields use Ether units; persisted EVM-facing amount columns use wei strings.
- Userland can create or edit valid job specs without current collection
  authorization and still emits the normal durable commands. The current bot
  skips those create/update commands and all bidding work until a boot authorizes
  that collection. Explicit cancellation remains available for tracked bids.

## Public-Alpha Control Boundary

Userland browser sessions, extensions, and raw loopback clients remain
untrusted job-proposal sources, including on admin mutation paths protected by
the normal host, origin, and CSRF checks. Those checks block normal cross-site
requests; they do not authenticate which local process owns a trusted origin or
confer wallet authority. Within a collection included in the active bidding
authorization, such a client may create, revise, pause, or archive any number
of jobs. The restricted signer enforces the reviewed per-offer price and
quantity caps, but there is no aggregate strategy budget or balance reservation
across jobs and open orders. Aggregate strategy abuse within those per-offer
limits is an accepted public-alpha risk.

Pause and archive actions request active-offer cancellation for tracked orders:
free offchain cancellation by default, with direct Seaport 1.6 onchain fallback
when an explicit pause/archive hits OpenSea's 5-minute recent-order window and
`BIDDING_ONCHAIN_CANCEL_MAX_GAS_FEE_ETH` is above `0`. Cancellation
intentionally remains available outside the placement mandate so previously
tracked orders can still be handled. The canonical custody and threat-model
boundary is in
[Wallet Keystore and Bot Unlock](../desktop/03-wallet-keystore-and-bot-unlock.md);
the local-origin trust boundary is in
[Local Runtime Trust](../desktop/07-local-runtime-trust.md).
The proposed [strict-composition roadmap](../desktop/08-strict-composition-roadmap.md)
defines the future mutation boundary and its bidding admission gates.

## User-Facing Surfaces

| Surface                              | Capability                                                                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `asks`                               | Token-card browsing with bidding target controls when admin write controls are available.                         |
| `tokens`                             | Token-card browsing with the same token/trait bidding target controls as `asks`.                                  |
| Holder-token browser                 | Owner-constrained token-card browsing with token-scoped bidding controls when admin write controls are available. |
| `offers` with `bid_scope=token`      | Explicit token-scoped offers shown as token cards with ask/bid prices and token-bidding controls.                 |
| `offers` with `bid_scope=traits`     | Trait-demand buckets, trait filtering, maker filtering, and per-bucket bid drafting.                              |
| `offers` with `bid_scope=collection` | Collection-wide bids and collection-level bid drafting.                                                           |
| Token detail                         | Inline shared bidding panel for the exact token plus the token's applicable bid book.                             |
| `bidding` jobs page                  | Read-only declared-job/runtime overview; mutation flows stay in shared bidding surfaces.                          |
| Admin `Bots`                         | Bidding authorization setup, canonical collection limits, wallet assignment, and bot lifecycle controls.          |

The `offers` page is the primary bidding operations surface.
It combines the bid book, maker filter, bid-scope controls, trait filters where relevant, bidding target controls, tier management, and the floating automation panel.

### Admin Bidding Authorization

The Admin setup surface, native wallet prompt, and active bot summary are one
user-visible authorization lifecycle:

1. `bidding authorization request` shows the canonical named chain, qualified
   chain ID, global approval policy, eligible collections, and proposed limits
2. the native prompt reviews the same canonical identity and limits before
   accepting the wallet passphrase
3. `active bidding authorization` shows the authority held by the running bot

Private Userland bid-book reads project that same active authority as a compact
collection status. The projection is session-bound and display-only: it can
explain whether a job can be placed by the current process, but it never grants
wallet authority or replaces the in-memory signer policy.

A collection is eligible for the request when it is live, has a persisted
OpenSea slug, and has previously completed its initial OpenSea snapshot, recorded
by non-null `opensea_ready_at`. Current reconciliation may temporarily report
`retrying` without removing that durable readiness. It must also have at least
one enabled or paused bidding job. Archived-only collections and collections
without jobs are omitted from the checklist.

Identity and limits must remain explicit across all three states:

- human-readable chain name before `chain ID #N`
- ArtGod collection slug before qualified ArtGod collection ID
- `OpenSea slug` and `contract address`, not ambiguous shortened labels
- `max WETH for any one NFT`
- `max NFTs per offer`, shown as a read-only input with value `1` in Admin

The global policy states the exact WETH allowance for the OpenSea conduit,
minimum priority fee and maximum fee in Gwei per gas, maximum network fee in ETH
per one WETH approval transaction, maximum network fee in ETH per explicit
onchain cancel transaction (`0` disables onchain cancel fallback), fail-only
pending-transaction behavior, and whether the pinned OpenSea SignedZone is
trusted for trait offers.

The NFT count is a per-offer cap, not cumulative exposure across jobs or open
orders. Userland currently creates only one-NFT offers, so Admin does not send
this quantity: Rust fixes it at one before the native review and signer
enforcement. The native prompt and active summary show the same value.

Each Admin collection section places the shared help icon beside both limits.
The price help explains that signed offers are rejected above the per-NFT limit
multiplied by quantity. The quantity help explains that Rust currently fixes the
limit to one NFT, making the reviewed per-NFT limit the total limit for every
offer today. Both describe these as safety bounds against unexpected bidding
changes, not as cumulative spend protection.

For each eligible collection, Admin prefills `max WETH for any one NFT` with the
highest ceiling among that collection's enabled or paused token, trait, and
collection jobs. The same enabled-or-paused set defines checklist membership, so
every displayed collection has a prefill and no collection is selected
automatically. Admin lists collections from highest to lowest and highlights
each prefilled value consistently with other bid prices. The value remains
editable. Refresh updates untouched, unchecked prefills from current jobs
without overwriting a checked or operator-edited authorization draft while that
collection remains eligible. Archiving its final current job removes the
collection and its draft from the refreshed request. The native review
independently orders the final edited caps from highest to lowest.

The read-only `BIDDING SETTINGS` summary uses the same field order, labels, help
popups, and effective values as Config. In Config order, it shows trait
SignedZone trust, the WETH allowance cap, minimum priority fee, maximum fee per
gas, maximum total WETH-approval network fee, maximum total onchain-cancel
network fee, pending-nonce policy, item offer expiration, and collection/trait
offer expiration. Offer expirations are the lifetimes in seconds for newly
created item vs. collection/trait offers. The summary shows the exact seconds
followed by the equivalent days, hours, and minutes, omitting day or hour chunks
below those thresholds. This display does not change already signed offers or
imply a separate product hard maximum. Offer expirations remain operational
Config settings rather than part of the native bidding authorization review. The
summary does not display the dry-run setting.
When the bot is bootstrapping or active, `active bidding authorization` renders
the frozen global policy and collection limits held by that exact generation.
Newly edited Config is shown separately and compactly as `next-start bidding
settings`; it never replaces the active policy. Offer expirations appear only
in that Config summary, not in the active or native authorization.

Admin does not render controls for staged or nonexistent bot kinds. The local
collection catalog uses the shared `COMMON_HTTP_FETCH_*` timeout and bounded
retry policy. If infrastructure is stopped, local bot state and wallet
assignment remain available while the authorization request directs the
operator to start infra and Start remains disabled. Other exhausted catalog
failures provide the relevant restart, refresh, or desktop-log recovery without
exposing raw loopback request details.

## Targeting Capabilities

Userland drafts offers for one NFT each (`quantity=1`), including when the
selected opponent bid requests multiple NFTs.

Token targets:

- `bid on all tokens` creates or updates token jobs for every token matching the current filter across the full result set.
- On holder-token pages, the same action is constrained to the current owner in addition to trait and token-status filters.
- `bid on this page` narrows token-job creation to the currently loaded token cards.
- `Ctrl` + left click or middle click on non-link token-card areas toggles individual selected-token targets.
- Token-card links preserve browser-native `Ctrl` / middle-click new-tab behavior.
- Token job targets are limited to canonical marketplace-addressable token rows; extension-synthetic token cards remain browseable but are disabled for bidding selection and rejected by backend job mutation.

Trait targets:

- `bid on traits` creates or updates one trait-scoped collection job from the current trait filter.
- In the trait bid book, the bucket’s bid action drafts the original marketplace target. The separate filter action requires the current view to represent every criterion.
- Trait criteria are canonicalized before persistence so the same key/value set resolves to the same declared job regardless of UI order.
- OR-mode filter exploration remains a display/search aid; a drafted trait job stores the selected traits as a concrete AND target.

Trait-job competition:

- Every trait job considers collection-wide bids and bids whose nonempty trait
  criteria are a subset of its target. A `Mode=Terrain` + `Zone=Kairo` job
  therefore considers each single trait as well as that exact pair. A narrower
  or conflicting combination is excluded by default.
- Observed marketplace offers preserve numeric intervals alongside exact traits.
  For example, `Mode=Terrain + Level=1–2` and `Mode=Terrain + Level=19–20`
  are separate demand buckets. A ranged offer competes only when every criterion
  is satisfied by the job's exact target; a plain `Mode=Terrain` job does not
  absorb either narrower scope. Standalone extras retain the same matching rule.
- Ranged offer scopes display their bounds and can navigate to existing unsigned
  integer browse filters when those filters can represent the complete scope.
  They do not offer exact-trait job drafting controls. Job declarations remain
  exact targets.
- Token bid books use a finite OpenSea encoded-token list when supplied. Otherwise,
  token metadata must satisfy all exact traits and inclusive numeric intervals.
- Manage collection-scoped presets in the expandable `extra targets` section
  beside `tiers`, available only in Offers' `traits` view. The form and table
  reuse price-tier controls and armed create/modify/archive actions.
- `source target` contains one or two distinct keys with exact or any values;
  it must match the complete key combination of the concrete job target.
  The source is fixed after creation; editing allows changes only to extras.
  Use `reset` to create a different preset for another source.
  `extra targets` contains up to 64 independent exact or whole-key selectors,
  each adding standalone single-trait bids. Extras cannot require a trait pair.
- Both dropdowns distinguish `any (all)` from a quoted literal metadata value
  named `any`. Source and extra field labels have help popups explaining
  applicability and competition from the user's perspective.
- The shared trait-job panel defaults to `none` for new jobs and shows compact
  buttons for matching presets, such as `Mode=Terrain` or `Biome=any`. Saved
  jobs retain their selected version, including older or archived versions.
- Select a newer version and confirm `modify` to update a job explicitly.
  Select `none` and confirm `modify` to remove its extras. Preset edits do not
  silently affect jobs; pricing edits and price-tier reapply keep the selection.
- A preset's `reapply` action previews enabled and paused jobs, preselects
  eligible jobs on older versions, and uses the price-tier selection and armed
  `apply` controls. It preserves targets, quantities, prices, pricing provenance,
  and job status. Stale preset or job snapshots reject the entire batch;
  preview again with `reapply`. Current and ineligible rows cannot be selected.
  Trait-offer trust being disabled keeps this action read-only in the UI.
- The picker exposes inventory loading, failed-load feedback, and `refresh`
  across Offers, token-browser, holder, and token-detail journeys. Refresh
  retries the shared inventory read and retains unsaved prices and the selected
  version; late target lookup also preserves user edits.
- Extras affect competition only. Submitted targets, quantity, price limits,
  authorization, and exact own-order management remain unchanged.

[Trait Bidding Competition](04-trait-competition.md) owns the matching examples,
source validation, immutable version and mutation contracts, and
[upgrade procedure](04-trait-competition.md#upgrade-and-development-schema-rollback).

The legacy competitive-trait job kind retains its existing behavior. The new
settings belong to ordinary trait-scoped collection jobs.

Bid-book discovery remains available by default, but trait job creation and
live trait or multi-trait placement require the operator to explicitly enable
`BIDDING_TRUST_OPENSEA_SIGNED_ZONE_FOR_TRAIT_OFFERS` in Admin Config and restart
infra. Without that effective opt-in, a resolved new trait target shows the
enablement notice instead of job inputs. Existing trait jobs remain visible
with saved values read-only and only pause/archive actions available. The
opt-in accepts OpenSea SignedZone as the service-enforced target boundary; the
trait criteria are not represented as a cryptographic claim by ArtGod.

Collection targets:

- `place collection bid` creates or updates the collection-wide job.
- Collection-wide jobs are represented as collection jobs with empty trait criteria and an explicit quantity.

Existing-job resolution:

- The shared automation panel resolves the draft target before showing actions.
- Existing targets show `modify`, `activate`, `pause`, and `archive` where eligible instead of blindly creating duplicates.
- Token targets resolve by token id.
- Collection targets resolve by collection-wide target identity.
- Trait targets resolve by canonicalized trait criteria and quantity.

## Bidding Automation Panel

The automation panel is the single reusable bidding form surface.
It renders as a floating bottom-right panel on browser-style pages and inline on token detail.

Panel behavior:

- `create` is shown for new targets.
- `modify` is shown for existing targets.
- `activate`, `pause`, and `archive` are enabled only when valid for the current job state.
- All job-state-changing actions except `reset` require a two-click arm/confirm interaction.
- `hide` collapses only the floating panel; token detail does not render a hide control.
- `B` toggles the floating panel where available.
- `C` clears the current bidding target where available.

Panel layout:

- Data rows are compact `label: value` rows.
- Label/input rows use grid-aligned columns.
- Repeated action buttons use stable widths and stable left/right action sections.
- Tier-selected prices remain visible but are not editable; switching back to manual keeps the last resolved values for reuse.
- A unified structured notice area displays concise OpenSea policy deferrals (such as repost cooldown, rate limit, offer credits, active offer cap, or deferred cancel window), non-blocking `< 5m` onchain-cancel notices when pausing or archiving recent offers, and condensed runtime errors with expandable full detail. Bid-book badges and filter tabs stay unchanged.

## Price Tiers

Price tiers are collection-scoped reusable pricing definitions.
They resolve to scalar floor, ceiling, and delta values before a job is persisted.

Implemented tier capabilities:

- Root tiers use user-entered scalar floor values.
- Child tiers can derive floor and ceiling from a parent or from the tier floor by absolute or percent delta.
- Multiple child tiers can share the same parent, so a shared root can anchor independent branches such as zone, chroma, and level.
- Each tier owns an explicit delta.
- Tiers can be created, modified, paused, activated, archived, and sorted.
- Tier-backed jobs keep their own scalar values until the user explicitly reapplies a changed tier.
- Staged reapply previews affected jobs and applies only explicitly selected changes.

Collection-scoped bidding settings are stored through the generic `collection_settings` table.
Bidding owns typed setting keys and mapping logic, but persistence remains collection-generic.

Current settings:

- tier selector presentation: fixed-width buttons or dropdown
- default delta for new jobs and tiers in Ether units, applied only when compatible
  with their resolved floor and ceiling

Job and tier delta inputs use the shared OpenSea WETH price-step rules: 0.0001 ETH
below 0.1 ETH, 0.001 ETH from 0.1 ETH to below 1 ETH, and 0.01 ETH at 1 ETH or
above. A range crossing these boundaries uses its coarser endpoint step. Deltas
must be positive multiples of that step; they may exceed the range width,
including for jobs with equal floor and ceiling.

Range endpoints use the backend's Ether-to-wei conversion, including rounding
sub-wei digits, so the required step remains consistent after saving. Delta input
must remain exactly representable in wei.

Changing a manual floor or ceiling, or a tier's resolved prices, reconciles an
incompatible delta to the nearest valid value. An incompatible default is ignored
in favor of the range's minimum step. Typing an invalid delta keeps the entered
text, immediately shows the nearest valid value (rounding ties upward), and blocks
saving until corrected. Incomplete or nonnumeric input shows the required step.
Accepted delta text is serialized as canonical Ether decimals when saved.
Existing incompatible tier deltas remain visible with a warning; job forms can
recover by selecting manual pricing, or the operator can correct the tier itself.
Tier previews and persistence share the same absolute/percent price calculations.

## Bid Book Capabilities

Backend source selection:

- use `bot_snapshot` when the collection has enabled bidding jobs, the bot lifecycle resolves to active from a fresh running heartbeat, and projection metadata is fresh
- otherwise use `orders`
- standard/admin bid-book reads include own declared-job overlays when the bot has not yet produced or reobserved the matching market bid, including before any runtime maker address is known
- public single-collection mode keeps bid-book reads market-only and never exposes local own-job or active-authorization context

Frontend feed, lifecycle, and authorization labels:

- `bot_snapshot` displays as `bid-book feed: bidding bot`
- `orders` displays as `bid-book feed: indexed orders`
- a fresh bootstrapping heartbeat displays as `bidding bot: starting`
- a fresh running heartbeat displays as `bidding bot: active`
- a stopped, missing, or stale heartbeat displays as `bidding bot: inactive`
- a fresh session that includes the current canonical collection displays as `bidding authorization: included`
- a fresh session without the collection displays as `bidding authorization: not included`
- changed canonical collection identity displays as `bidding authorization: update required`
- no fresh session displays as `bidding authorization: inactive`
- a fresh runtime row without a usable session id, or with incomplete identity or limit fields in its matched authorization row, displays as `bidding authorization: unavailable`
- feed source, bot lifecycle, and collection authorization remain independent

Bid-book filters:

- `bid_scope=token` shows token-scoped offers as token cards.
- `bid_scope=traits` shows trait/criteria bid buckets.
- `bid_scope=collection` shows collection-wide bids.
- `maker` filters addressed market rows to one observed maker address; identityless local job intents are excluded from maker-address-filtered results.
- Trait filters support OR and AND join modes where trait bid discovery needs them.
- Private token and trait views have a centered own-state filter row with `active`, every lifecycle phase, winning, losing, draw, at ceiling, at floor, and unknown. Positive-count tabs and the selected tab appear, including a selected zero count. `own_state` matches the shared own-bid classifier, including addressless intent, before pagination. Collection scope rejects `own_state` with HTTP 400; its URLs and reads omit the filter. The navigation preference retains the selection, and scope buttons restore it on returning to token or trait scope, including a selected zero-count state. An explicit reset remains cleared.
- `ownBidStateCounts` counts own bid rows within the current scope, maker/ownership and trait filters under the selected pricing tier, before the selected state filter or pagination. `active` matches every own row outside the `paused` filter, including unknown state. Their counts partition the total own rows; individual position, limit, and lifecycle filters can overlap. `active` is an aggregate filter and adds no row badge. Public reads expose no own-state summary and reject state filtering.
- `paused` matches declared paused status independently of the displayed offer phase, including cancellation in progress or failure. `unknown` identifies own rows with no current lifecycle or bot-decision evidence; it never infers competitiveness from price. Badges, counts, and filtering share the same classification.
- Ownership and own state are independent controls. Selecting a state preserves ownership; changing between `all bids` and `my bids` preserves the selected state. With `all bids`, matching own rows keep opponent rows in the same complete trait bucket or token group. Other own states and groups without matching own rows are excluded. `my bids` limits the same selection to own rows.
- Private token and trait views also have a separate pricing row, combining with `own_state` using AND on the same own row. `price_tier=manual` matches known jobs without a tier, including older manual jobs; other values identify a tier in this collection. Unassociated wallet offers do not count as manual. Filtering does not resolve prices again or modify jobs.
- The pricing row appears when the collection has tier-attributed jobs or a pricing selection. `manual` is first, followed by attributed tiers in their configured order, including archived tiers with their names marked accordingly. Choices remain available at zero across state changes. A selected tier remains available even after its last job leaves it. Unknown collection tier ids are rejected by bid-book reads.
- State counts apply the selected pricing tier; pricing counts apply the selected state. Each row ignores its own current selection, counts own bid rows across all pages, and excludes opponents. A job may have multiple lifecycle rows, so counts are not distinct jobs. Both summaries refresh with the result data.
- Each row has its own pink `reset`, clearing only that selection and restarting pagination. Tier selection is URL-owned and carried through pagination, live refresh and all-results token lookup/apply. Within a browser document, scope buttons suspend it in collection scope and restore it for the same collection; it is not a global Offers preference. Reloading a token or trait URL preserves its explicit tier. Public reads and collection-scoped reads reject tier filtering.
- A selected state whose count drops to zero remains selected in the URL and keeps empty results; its tab stays visible at zero without automatic navigation. The `paused` tab follows all other states, before the pink `reset` button that clears only the state and resets pagination. Without a selected state, all matching rows remain visible.
- Ownership controls show `my bids` before `all bids`. Main Offers navigation and unfiltered direct entry default to `my bids` and `active` when no explicit or remembered selection exists; collection scope omits the unsupported state filter. Navigation preferences remember scope, ownership, and state, including an intentional All-bids or reset selection. Route loads restore scope before browser-side reads and initialize the private defaults only when no maker, ownership, or state parameter and no remembered ownership/state choice exists, including legacy scope-only preferences. After a choice exists, absent ownership/state URL parameters remain authoritative for All bids/reset. If persistence fails, the current document retains its choice in memory. Public Offers navigation and entry do not initialize private filters.
- All-results token bidding carries the same state filter as token-offer display; pagination and result totals use the matching offers. The compact tab labels `waiting for bot` and `at ceiling` correspond to the row badges `waiting for bidding bot` and `hit ceiling`.
- Token-scoped offers and trait-scoped bid rows below 10% of the top collection-wide bid are hidden unless they are own rows.

Own-bid display:

- `ownMakerAddress` remains passive market identity for recognizing observed own market rows; `my bids` uses the separate local-ownership filter and does not require that address.
- Own declared-job rows are marked as `You` from local job ownership even when no runtime maker address exists.
- Private `ownership=own` reads include both own market rows and addressless own declared-job rows, while exact maker filters continue to exclude addressless intent.
- Own market rows can carry position signals: `winning`, `draw`, or `losing`, but only from a fresh bot-snapshot read and the bot-persisted runtime decision for the active order id.
- Own market rows can carry bot-owned strategy-limit signals rendered as `hit ceiling` and `at floor`.
- Own declared jobs can appear as `own_job_intent` rows with `queued`, `waiting for bidding bot`, `authorization required`, `authorization unavailable`, `paused`, or `verifying` phase.
- `authorization required` replaces an enabled job's indefinite `queued` state when the current process omits the collection or its approved identity is stale. The bidding panel directs the user to stop and start the bot in Admin and include or review the collection in the new bidding authorization.
- Own active-order lifecycle rows can appear as `own_job_intent` rows with `unconfirmed`, `verifying`, `replacing`, `canceling`, `cancel failed`, or `cancelled` phase.
- Saved order evidence is `unconfirmed` when this boot cannot verify the collection. The job remains editable, and its explicit pause/archive action follows the normal cancellation flow. Cancellation evidence takes precedence over authorization messages in the panel.
- Own-intent rows without active-order evidence use range pricing; runtime/cancellation-backed rows use exact order pricing.
- Own-intent rows carry no marketplace maker address and render plain `You`; maker navigation, address titles, and maker highlighting remain available only for observed market rows.
- Bid-book floor and ceiling columns are shown only when visible rows have bid-limit or range values.
- Backend and frontend code must not infer own bid position from passive order rows, exact-scope grouping, or local price comparisons.

Ranged bid-book scopes navigate with AND across their complete criteria.
Identical criteria are deduplicated. Distinct same-key conjunctions omit the
filter action because browse filters cannot represent them faithfully.
Scopes whose trait text changes through the existing browse query format also
omit that action; the complete observed scope remains visible.
Individual bid-book trait values with unrepresentable text remain plain labels.

Orders fallback mapper:

- fallback bid-book reads map normalized `orders` columns into bid-book rows
- invalid normalized scope rows are logged and skipped
- raw REST/stream payload columns remain audit/debug-only
- there is no legacy fallback scope parser on the bid-book path
- previously flattened numeric scopes are replaced when ordinary OpenSea REST
  ingestion or reconciliation upserts the order again; no raw-payload fallback
  or destructive database migration is needed

## Backend API Surface

Public read endpoints:

| Method | Path                                                      | Capability                                                                             |
| ------ | --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET`  | `/api/:chain_ref/:collection_ref/bidding/bids`            | Collection bid book for token, trait, and collection scopes.                           |
| `GET`  | `/api/:chain_ref/:collection_ref/:token_ref/bidding/bids` | Token-applicable bid book across collection, trait, token-set, and exact-token scopes. |

Admin read endpoints:

| Method | Path                                                                                     | Capability                                                                        |
| ------ | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `GET`  | `/api/:chain_ref/:collection_ref/:token_ref/bidding/job`                                 | Get the exact-token bidding job, if one exists.                                   |
| `POST` | `/api/:chain_ref/:collection_ref/bidding/jobs/target-lookup`                             | Resolve a token, trait, or collection draft target into an existing declared job. |
| `POST` | `/api/:chain_ref/:collection_ref/bidding/jobs/tokens/lookup`                             | Expand a batch token selection and return its existing declared jobs.             |
| `GET`  | `/api/:chain_ref/:collection_ref/bidding/price-tiers`                                    | List tiers plus collection bidding settings.                                      |
| `GET`  | `/api/:chain_ref/:collection_ref/bidding/competition-presets`                            | List current, unarchived preset versions for extra targets.                       |
| `GET`  | `/api/:chain_ref/:collection_ref/bidding/competition-presets/:preset_id/reapply-preview` | Preview eligible older-version jobs and unchanged or ineligible rows.             |
| `GET`  | `/api/:chain_ref/:collection_ref/bidding/price-tiers/:tier_id/reapply-preview`           | Preview changed tier-backed jobs before applying a tier update.                   |
| `GET`  | `/api/:chain_ref/bidding/jobs/ceiling-prefills`                                          | Batch current-job authorization membership and maximum ceiling per collection.    |

Admin mutation endpoints:

| Method   | Path                                                                             | Capability                                                                                      |
| -------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `PUT`    | `/api/:chain_ref/:collection_ref/:token_ref/bidding/job`                         | Create, modify, activate, or pause an exact-token job.                                          |
| `DELETE` | `/api/:chain_ref/:collection_ref/:token_ref/bidding/job`                         | Archive an exact-token job and enqueue active-offer cancellation.                               |
| `PUT`    | `/api/:chain_ref/:collection_ref/bidding/jobs/traits`                            | Create, modify, activate, or pause a trait-scoped job.                                          |
| `PUT`    | `/api/:chain_ref/:collection_ref/bidding/jobs/tokens/batch`                      | Create or update token jobs from explicit token ids, filtered tokens, or token-offer selection. |
| `PUT`    | `/api/:chain_ref/:collection_ref/bidding/jobs/collection`                        | Create, modify, activate, or pause the collection-wide job.                                     |
| `DELETE` | `/api/:chain_ref/:collection_ref/bidding/jobs/:job_id`                           | Archive a token, trait, or collection job by job id.                                            |
| `PUT`    | `/api/:chain_ref/:collection_ref/bidding/price-tiers`                            | Create, modify, activate, or pause a price tier.                                                |
| `DELETE` | `/api/:chain_ref/:collection_ref/bidding/price-tiers/:tier_id`                   | Archive a price tier.                                                                           |
| `PUT`    | `/api/:chain_ref/:collection_ref/bidding/competition-presets`                    | Create a preset for extra targets or a new immutable version.                                   |
| `POST`   | `/api/:chain_ref/:collection_ref/bidding/competition-presets/:preset_id/reapply` | Atomically upgrade selected reviewed jobs to the current preset version.                        |
| `DELETE` | `/api/:chain_ref/:collection_ref/bidding/competition-presets/:preset_id`         | Archive a preset while retaining saved job references.                                          |
| `PUT`    | `/api/:chain_ref/:collection_ref/bidding/settings`                               | Update collection-scoped bidding settings.                                                      |
| `POST`   | `/api/:chain_ref/:collection_ref/bidding/price-tiers/:tier_id/reapply`           | Apply selected staged tier changes to jobs and publish runtime wake-ups.                        |

Every admin `POST`, `PUT`, and `DELETE` route is protected by the local
host/origin/CSRF boundary. That includes the two structured read-only lookup
operations because the common guard intentionally treats their HTTP method the
same as a mutation.

## Verification Coverage

Current coverage is maintained by behavior, not a checked-in percentage snapshot.
The backend suite covers:

- trading use-case validation, tier resolution, target lookup, archive, and reapply behavior;
- preset inventory, immutable version selection, source applicability, pricing-only reference preservation, and bulk reapply snapshot checks and rollback;
- HTTP request/response mapping and error shapes across the bidding mutation routes;
- SQLite job, command, price-tier, bid-book, runtime-authorization, and cancellation state;
- NATS command-signal publication and retry-safe command ordering;
- bot-snapshot versus indexed-orders fallback, freshness, scopes, maker filters, and token-set matching.

The trading suite covers restricted OpenSea adapters, snapshot freshness and
backoff, hot-refresh pressure, command reconciliation, bidder decisions, wallet
policy, cancellation recovery, runtime liveness, and bid-book projection. The
frontend unit and Playwright suites cover the shared bidding UI, deterministic
private/public bidding flows, authorization, and a separate attached-app smoke
flow.

The focused strategy gate runs the trading suite and shared OpenSea price and
offer-parsing tests. It enforces per-file coverage minimums in
[`vitest.bidding-strategy.config.ts`](../../vitest.bidding-strategy.config.ts),
including full coverage of price rounding, and runs in the pull-request build
check. JSON and HTML reports are written to `tmp/bidding-strategy-coverage/`.
Strategy scenarios cover bid adjustment versus renewal, tied and capped
positions, constraint precedence, and wallet-balance failures and recovery.

Run the owning suites instead of relying on an old coverage table:

```sh
yarn workspace @artgod/backend test
yarn workspace @artgod/trading test
yarn workspace @artgod/shared test trading/trait-competition.test.ts
yarn test:bidding:strategy
yarn test:bidding:automation
yarn test:bidding:automation:public
yarn test:bidding:authorization
```

The attached bidding smoke requires an already-running local application and
uses `yarn test:bidding:attached`; it is not part of the deterministic command
set above.

## Current Limits and Future Direction

- Sniping is not exposed or functionally ported. It must reuse the durable
  job/command, restricted-wallet, mandate, cancellation, and observability
  boundaries before it can become a product capability. Its strategy-specific
  configuration and any intent-signal monitor belong behind isolated sniping
  ports/specification rather than in the common job envelope.
- Public-alpha authorization caps each offer, not aggregate jobs, open orders,
  or wallet exposure. The UI and native review state this explicitly.
- Deep token-offer views are bounded in application memory; SQL keyset
  pagination is retained work for materially larger offer books.
- Price tiers currently use explicit fixed, floor-relative, and parent-relative
  values. A future live ask-floor or current-bid anchor must be a distinct
  configuration kind rather than a hidden meaning of a fixed scalar. Current
  ordering updates one tier's sort position; any atomic multi-row reorder must
  be a transactional backend use case, not coordinated by the frontend.
- Tier edits currently affect jobs only through the explicit staged preview and
  selected apply flow. Any future automatic reapply must be an opt-in user
  preference with an equally clear funds-impact boundary; it must not become a
  silent default cascade.
- Browser-origin job proposals are not local-runtime authentication. See
  [Local Runtime Trust](../desktop/07-local-runtime-trust.md).
- The signer validates mandate identity and offer shape, but an independent
  signer-side proof of exact-token membership in the displayed ArtGod scope is
  still deferred; backend mutation validation remains the canonical membership
  gate.

### Bidding Delta Validation Follow-up

The independent delta review on 2026-10-04 inspected `6118d0b4` and found one
confirmed defect, BDV-001. Commit `dff73580` aligned manual price conversion with
backend rounding and added regression tests for validation before and after
saving, including browser save/reload. The remaining items below are test gaps, a product decision, or
pre-existing behavior; they are not additional confirmed branch regressions.
`BKL-070` retains this follow-up work.

- **Settings refresh and edited text:** Decide whether an untouched inferred
  new job draft should adopt a changed collection default immediately. Currently
  it reads the latest default on a range edit, while an untouched new tier draft
  reacts to incoming settings. The [tier panel](../../frontend/src/lib/components/BiddingPriceTierPanel.svelte)
  also reassigns the settings editor's `defaultDeltaEth` from incoming settings,
  even during editing; that assignment predates this branch. Reproduce an actual
  settings-prop refresh sequence in the maintained harness before changing it.
  Test compatible/incompatible defaults and invalid text while focused, then
  assert the chosen refresh behavior, preservation of edited text, immediate
  warning, and save eligibility.
- **Saved-tier correction and reapply:** Existing browser coverage shows the
  warning, blocked tier save, and recovery through manual pricing. Add the
  complete journey: correct the tier delta, save and reload it, preview reapply,
  and apply only selected jobs. Verify returned and persisted prices/deltas;
  unselected jobs must retain their stored pricing.
- **Resolved prices and persistence:** The [Playwright API mock](../../frontend/e2e/helpers/bidding-automation-api.ts)
  returns baseline resolved prices for relative tier configurations, and the
  incompatible-tier scenario retains cached child prices after changing its
  root. Make parent/child fixtures reflect their declarations and verify saved
  resolution with production backend use-case/repository or HTTP fixtures and
  independent expected amounts. The manual-price responses added for BDV-001
  do not establish a general browser-to-production-HTTP round trip.
- **Coverage gates:** The [strategy gate](../../vitest.bidding-strategy.config.ts)
  requires full coverage of `shared/trading/open-sea-offer-price.ts`, but does
  not measure or gate `shared/trading/bidding-price-tier-pricing.ts`. Add
  independent tier-math measurement and a coverage gate; do not infer tier-math
  or frontend delta/draft-state percentages from the offer-price gate.
- **Refresh races and rendered interaction:** Extend the bounded test matrix
  for settings changes while invalid text is focused, touched/untouched drafts,
  same-target refresh, target switches, and reset. Some established tests force
  clicks, so representative actions also need normal pointer-hit checks.
  Screen-reader announcements, native soft keyboards, and packaged WebView
  rendering remain verification gaps for maintained automation or user QA.

These follow-ups remain scoped to quantity-one jobs. Live wallet/OpenSea bidding,
remote CI, delivery, and release qualification were outside the review's
evidence boundary and remain separate verification work.

The [unified backlog](../planning/01-unified-backlog.md) owns priority for the
retained work.
