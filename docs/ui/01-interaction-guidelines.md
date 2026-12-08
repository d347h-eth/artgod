# UI Interaction Guidelines

Scope: `frontend/src/app.css`, Userland Svelte UI, and Admin Svelte UI under
`frontend/src/lib`.

Read `docs/ui/00-user-perspective-and-language.md` first. It owns the required
user-eye workflow review, product language, identity, unit, error, and rendered
verification rules. This document owns established interaction and visual
patterns. For first-principles preview overlay behavior, see
`docs/ui/02-preview-modal-system.md`.

## Required UI Review Order

For every user-visible change:

1. walk the complete user journey using
   `docs/ui/00-user-perspective-and-language.md`
2. inspect the nearest equivalent Userland or Admin surface
3. identify the existing component and `frontend/src/app.css` class family
4. implement without introducing a parallel visual or interaction pattern
5. inspect loading, empty, disabled, editable, selected, error, in-progress, and
   active states that apply
6. reread the complete rendered surface in visual order

Native prompt language must follow the same user-perspective rules even though
its custom renderer does not share WebView CSS. Security and process-boundary
details for that surface live in
`docs/desktop/03-wallet-keystore-and-bot-unlock.md`.

## Collection Page Shell

`CollectionPageLayout.svelte` is the canonical outer shell for collection-centered userland pages.

Shared structure:

1. breadcrumbs
2. primary section tabs
3. stacked top-action rows
4. page body

Every collection page supplies the shared `CollectionJumpForm` and
`KeyboardShortcutsHelp` in the header-actions slot. Wire the existing help,
preview, and collection-navigation keyboard handlers before page-specific
shortcuts so overlays and text entry retain focus ownership.

Primary collection navigation is rendered by `CollectionSectionTabs.svelte` and currently exposes:

- grouped `explore`: `asks`, `offers`, `tokens`
- standalone `bidding`
- grouped `asset events`: `sales`, `listings`, `transfers`, `chart`
- `holders`
- `customization`

Collection cross-page navigation URLs are built by `frontend/src/lib/collection-navigation.ts`.
Collection views should pass an explicit typed navigation state into `buildCollectionNavigation(...)` and then pass the resulting `CollectionNavigation` to `CollectionPageLayout.svelte`; do not rebuild tokens / activities / bidding / holders / customization hrefs ad hoc in each view.

Within Offers, `CollectionBiddingView.svelte` defines one current query model. Filters, scope buttons, pagination, token-detail return links, and live refresh use `bidding-query.ts` with explicit overrides instead of repeating the current fields. Filter changes reset pagination; paged reads explicitly supply their limit and cursor.

The active primary tab must be rendered as non-clickable text, not as a live link, and must not use pointer/hover behavior.

Primary collection tabs wrap between groups and within each group's choices as
the available width narrows. Groups and header controls stay inside the page
content width.

Top-action rows are page chrome and should stay compact.

Rules:

- top-action rows stack vertically under the primary section tabs
- keep a compact vertical gap between action rows for the same page section
- leave a larger gap between the collection's type/block picker and the first
  section-specific row, including when the picker wraps
- controls inside one row should use the same compact horizontal gap
- left-side controls stay aligned to the left edge of the page content
- do not push buttons, tabs, or action groups to the far-right edge by spanning the whole page width
- keep controls in compact left-aligned groups unless a specific layout is explicitly approved
- bidding/filter controls belong in top-action rows, not inside token-card grids or result summaries

## Shared Page Skeleton

The userland page skeleton is shared product chrome and must stay stable across pages.

Shared skeleton includes:

- page title/header rows
- primary navigation tabs
- chain/context selectors and top control rows
- shared page-shell spacing and alignment

Rules:

- do not center, stretch, or otherwise reposition shared skeleton elements to satisfy a feature-body layout request
- when a feature body needs centered content, scope the centering to a dedicated wrapper below the relevant top controls
- preserve the existing left-aligned compact chrome unless a request explicitly names the page shell/navigation itself
- feature-specific visualizations may use their own centered grids, but their CSS must not mutate generic `.panel`, `.panel-header`, navigation tab, or shared top-action behavior
- side panels attached to a centered visualization should align through one shared layout grid, not through per-row content width
- full-width feature bodies still respect the panel's outer margin and the shared `--panel-content-padding` inset; use `.panel-content` for a body that does not already have a padded content wrapper

## Default Width Policy

Do not stretch forms, tables, or configuration panels to full available page width by default.

Default layout expectation:

- compact
- fit-to-content
- centered horizontally within the available page area

Use full-width stretching only when the user explicitly asks for it or when the content genuinely requires it.

Within compact forms and panels, visual alignment matters as much as outer width.

Rules:

- use grid-like row layouts for label/value and label/input pairs
- keep labels, inputs, and buttons on stable columns
- make repeated controls the same width when they represent the same kind of action or value
- prefer balanced label/control proportions over label-heavy or input-heavy layouts
- do not let one long label or select option push the whole form wider than its intended panel
- clip or constrain long user-provided names in controls and expose the full value through hover text when needed

## Pattern Reuse

Do not invent a new visual/control pattern when an established one already exists in the userland UI.

Default expectation:

- reuse the existing component/class family for the same kind of interaction
- preserve its current interaction contract
- active/selected items stay non-clickable when that is already the established pattern

If a new control pattern is genuinely needed, get explicit approval first instead of silently introducing a near-duplicate style or behavior.

For compact forms and operator controls, inspect all of these before adding
feature-local markup or CSS:

- bootstrap creation forms
- the shared bidding automation panel
- Admin configuration controls
- Admin wallet controls
- existing runtime status and action rows

Do not fall back to raw browser-default inputs, fieldsets, checkboxes, or number
spinners when an established ArtGod control family already exists.

`InfoTooltip` keeps its popup inside the visible viewport on activation,
scrolling and resizing, while preserving its placement beside the trigger.
Clicking or tapping keeps help open after pointer focus is released. Selecting
another control, clicking or tapping elsewhere, or pressing `Escape` dismisses it.

Never show native increment/decrement spinners on numeric inputs by default.
Use the shared `app.css` rule; retain number validation and keyboard stepping.

### Admin setting summaries

Read-only summaries of Admin configuration must remain visibly connected to the
Config surface they explain:

- resolve field order, labels, and help from the Admin config schema instead of
  hard-coding aliases or inventing synthetic settings
- use the shared `.admin-setting-row`, `.admin-setting-label-cell`, and
  `.admin-setting-value` class family for the same label/value grid as Config
- use `InfoTooltip` for the same help text and keep its popup available through
  both pointer hover and keyboard focus; `Escape` dismisses a focused popup
- render values as text rather than disabled or read-only inputs when the user
  is reviewing, not editing, configuration
- allow long security-sensitive values to wrap and remain completely readable
- omit settings that do not belong in the user journey instead of translating
  them into an unexplained product concept such as a synthetic mode

## Page Composition Rules

Collection pages should compose the shared shell like this:

1. `CollectionDetailView.svelte`
    - row 1: trait panel controls
    - body: `TokenBrowserView.svelte`

2. `CollectionActivitiesView.svelte`
    - row 1: trait panel controls
    - body: activities table

3. `CollectionHoldersView.svelte`
    - row 1: holders summary
    - body: holders leaderboard

4. `HolderTokensView.svelte`
    - row 1: owner context text
    - row 2: trait panel controls
    - row 3: token-scoped bidding controls when admin write controls are available
    - body: `TokenBrowserView.svelte`

5. `CollectionCustomizationView.svelte`
    - no stacked top-action rows by default
    - body: collection-scoped customization panels
    - implemented sections:
        - trait filter presentation
        - token card trait summary template
        - activity row trait summary template
    - each section uses a compact three-column grid:
        - setting label / trait key
        - user-defined setting
        - extension-defined setting

6. `CollectionPriceChartView.svelte`
    - row 1: shared trait panel controls, reset, and selected-trait pills
    - body: shared trait sidebar beside the chart and sales list

Do not reintroduce page-level action rows inside leaf views once the action belongs to the shared page shell.

Token status, collection activity kind, and bidding view navigation belong to `CollectionSectionTabs.svelte`.
Do not re-add duplicate secondary controls for those promoted main-navigation choices inside leaf views.

## Inner Content Toolbars

`TokenBrowserView.svelte` owns an inner `results-toolbar`.

That toolbar is local content chrome, not page chrome. It is the correct place for:

- results summary
- `load previous`
- display mode tabs (`grid` / `table`)
- media source tabs (`snapshot` / extension-provided sources such as `live`)
- an extension-provided media preference toggle when the collection exposes one

Keep the source tabs and preference toggle in the same horizontal control group
with a visible gap between them. The preference must not create a new toolbar row
or push the token results downward.

Do not name these inner toolbars `panel-top-actions`; reserve that name for page-level action rows owned by `CollectionPageLayout`.

## Control Categories

### Primary section tabs

- Component/class family: `CollectionSectionTabs.svelte`, `.runtime-tabs`
- Scope: top-level collection page navigation
- Includes grouped collection choices: `explore` (`asks`, `offers`, `tokens`) and `asset events` (`sales`, `listings`, `transfers`, `chart`)
- Visual contract:
    - active/selected: orange
    - hover/focus: yellow
    - active tab is not clickable and uses default cursor

### Secondary filter tabs

- Component/class family: `.secondary-tabs`
- Scope:
    - token display mode
    - token media source
    - bid scope filters
- Visual contract:
    - active/selected: orange
    - hover/focus: yellow
    - active item is not clickable
    - active item uses default cursor and must not expose hover/active link behavior
    - do not replace active text with clickable active buttons in one-off pages

### Transient action links/buttons

- Class family: `.button-link`
- Scope:
    - `load next`
    - `load previous`
    - `older`
    - `newer`
- Visual contract:
    - default: orange
    - hover/focus: yellow

### Help modal

- Components:
    - `KeyboardShortcutsHelp.svelte`
    - `keyboard-shortcuts-help-controller.ts`
- Scope:
    - collection page shell header
- Visual contract:
    - `?` trigger sits on the far right of the shared `panel-header`
    - trigger uses the same button treatment as other normal action buttons
    - modal is a centered floating overlay with a light backdrop
    - `F1` opens/closes the modal
    - `Esc`, backdrop click, and the `x` button close the modal

### Trait panel controls

- Components:
    - `TraitFacetPanelControls.svelte`
    - `SelectedTraitFilterSlugs.svelte`
    - `TraitFacetPanel.svelte`
    - `trait-facet-panel-controller.ts`
- Base action class: `.facet-panel-action-button`

Specific controls:

- `filter`
    - structural toggle for the sidebar
    - lives in its own top-action row
    - uses the active orange state while the trait panel is open
- trait join mode
    - optional compact fixed-width `OR` / `AND` button beside `filter`
    - changes the current page's trait-filter join mode without clearing selected filters
- `reset`
    - clears current trait filters in the current page scope
    - default color is pink
    - hover/focus is yellow, aligned with other interactive controls
- selected trait slugs
    - render inline after `filter` / `reset`
    - use compact `key=value` labels clipped to 20 characters
    - wrap naturally only when viewport width requires it
    - clicking one slug removes only that applied filter

### Bidding selection controls

- Component family: `BiddingSelectionControls.svelte` plus the shared token-selection controller state.
- Scope:
    - collection `asks`
    - collection `tokens`
    - holder-token browser
    - collection bidding `bid_scope=token`
    - collection bidding `bid_scope=traits`
    - collection bidding `bid_scope=collection`
- Placement:
    - always render in a page-level top-action row
    - keep `tiers` in the same row as bid-target actions
    - keep these controls out of result summaries and token-card grids

Control rules:

- `tiers` toggles collection price-tier management.
- `extra targets` toggles collection extra-target presets only in the Offers
  `traits` view. Its editor reuses price-tier headers, tables, field columns and
  armed action buttons. Sources have at most two unique keys; source and extra
  dropdowns distinguish `any (all)` from quoted literal metadata values, with
  flat options. Field labels align with their first input row; form reset uses
  the same button treatment as tiers and the bidding panel.
  Editing disables source key, value, add and remove controls while leaving
  source help available and extras editable. Reset returns to creation mode;
  another source requires a new preset.
  A preset's `reapply` action uses the same preview table, changed-job selection,
  counts and armed apply control as tiers. Show old/new revisions and extras,
  job quantity and status, and unavailable-target reasons. Preselect only
  eligible changed jobs; leave current or ineligible rows visible but disabled.
  A stale selection requires a fresh preview through `reapply`. Keep the action
  read-only when trait-offer trust is disabled.
- `bid on traits` drafts a trait-scoped bidding target from the current trait filter or selected trait bucket.
- `bid on all tokens` drafts token-scoped bidding targets for every token matching the current filters across the full result set.
- On holder-token pages, `bid on all tokens` is additionally constrained to tokens currently held by that owner.
- `bid on this page` narrows an all-pages token draft to the currently loaded page only and should only appear when it is meaningfully different.
- `place collection bid` drafts a collection-scoped bidding target from the current collection bid context.
- selected-count text is plain text, not a button.
- `clear` removes only the current bidding target and must not reset trait filters.
- asks, tokens, holder-token pages, and offers must share this component instead of each implementing their own action row.
- public single-collection deployments may show read-only offers, but must not expose bidding job or tier write controls.

### Bid-book maker identity

- A local declared bidding job is owned by the user even before any bidding runtime or marketplace maker address is known.
- Render an identityless `own_job_intent` as plain `You` in the maker column while preserving its own-row treatment, lifecycle badge, token-card state, and edit action.
- Do not make identityless `You` text a dead maker link or attach an empty address title, holder route, maker-filter route, or hover/focus highlighting.
- Render maker navigation and cross-row maker highlighting only when the row carries an observed marketplace address.
- Maker-address filters exclude identityless own-job intent; they must not use a zero address, empty string, current runtime address, or any other placeholder to make local intent filterable.
- The private `my bids` shortcut uses local ownership, remains available before passive market identity is known, and includes both own market bids and addressless own-job intent.
- In trait-demand summaries, count addressless own intent as one local actor without inventing an address.

### Button and focus behavior

Action polarity and placement:

- negative, cancel, discard, or exit buttons go on the left side of the action group and use the orange control family
- positive, accept, confirm, commit, or submit buttons go on the right side of the action group and use the cyan control family
- when the row is compact instead of full-width, keep a significant visual gap between the negative-left and positive-right buttons
- do not render a positive/confirm button before the matching negative/cancel button
- use the shared `.action-button-negative` and `.action-button-positive` classes unless a component has an existing documented equivalent
- use `.action-button-neutral` for ice-colored secondary actions

Button-like controls should not retain pointer focus after mouse or touch activation.

Rules:

- keyboard focus must remain available for keyboard navigation
- pointer activation may release focus after the click action
- do not add one-off `blur()` calls inside individual buttons
- if this behavior is needed globally, use a shared pointer-focus helper
- active/selected navigation controls must be visually selected but inert, with no pointer cursor and no hover affordance
- stateful toggles such as `filter`, `tiers`, and `traits` remain clickable while active and should keep the normal hover/focus color behavior
- reset or clear-state controls must use `.facet-panel-action-button.facet-reset-button`; they are pink by default and must not use orange, which is reserved for selected or active toggle and enum states

### Bootstrap setup

The creation form uses ordered sections: Contract, Token
scope, Collection details, Image cache, and OpenSea. Required sections show
completion independently of optional network checks. Field errors and recovery
instructions belong in their section; probe feedback stays beside the contract
controls. Optional check failures never gate a complete manual definition.
The contract-safety acknowledgement precedes and unlocks the entire form;
unchecking it locks the controls again without discarding the entered definition.
The contract input also accepts a pasted NFT URL. Read only its
`<contract address>/<decimal token ID>` path pair, regardless of hostname or
preceding path, and immediately fill the address and sample inputs together.
Pasting does not change the selected chain or token scope, or make network
requests. Clear superseded findings just as for an address edit. Invalid input
stays editable with validation beside the field; manually typed URLs settle when
the edit is committed so a partial token ID is never applied during typing.

The desktop workspace divides equally between the left-aligned form and a
read-only setup output log on the right. Every form section shares one
three-column grid: label, input, action/status. Inputs start at the same column
and are sized for their content; counts and dimensions stay compact. Inputs and
their first action or standalone status share a vertical centerline. Additional
actions and status text occupy later rows in the same action column, so they
cannot shift the input away from its button. Field messages stay in that right
column and cover only validation, constraints, or recovery. Do not repeat the
field help already available through the info pop-up. Omit idle field notes such
as `required`, `optional` and `not checked`; section headings retain required or
optional labels. Omit short status notes beneath actions, including checked,
confirmed, detected and estimated labels; keep only actionable explanations,
validation and scope constraints there. The dark section fill belongs only to the
heading, without a bottom rule. Incomplete sections use the existing filled yellow
status badge with dark text for `needs input` or `check settings`, fitted to its
label and aligned to the action column. Completed required sections show cyan `✓ complete`; optional
sections do not repeat configured/resolved status in their headings.
Actions use the standard form buttons: probe contract, inspect token, estimate,
OpenSea resolve and queue bootstrap use the cyan `.action-button-positive` family;
per-field apply and the log's latest action use the ice `.action-button-neutral` family.
Bootstrap's resolve button includes the sample token ID used for the lookup,
including while it is resolving.
New or changed apply suggestions use the shared update flash from the bid book,
colored cyan.
Action labels are lowercase, and
pending text and `LoadingBladeBar` appear inside the initiating button. A resolved
OpenSea slug replaces resolve with the existing cyan status badge; editing it
restores the action. If its sample is outside the entered scope, retain the slug
and show a yellow `check scope` link to the scope section. Correcting the range
or list restores `resolved` without another lookup or inspection. The scope
section explains that the slug will be omitted until the conflict is corrected.
The sample identity in the scope warning links directly to its OpenSea token page.
A confirmed OpenSea slug is also offered beside Collection slug through its own
apply button. Preserve the contract-name suggestion for standalone contracts;
detected shared contracts offer only a confirmed OpenSea slug or manual entry.
Successful OpenSea resolution fills an empty Collection slug. Clear that automatic
value when the sample or scope changes, or probe contract or inspect token runs
again; preserve manually entered or applied local slugs. A pending lookup cannot
refill the field after those changes. Scope edits retain completed OpenSea evidence.
Omit duplicate values and remove the OpenSea suggestion when its resolution is invalidated. Applying a
local slug never changes the resolved OpenSea association.
Compact bracketed collection and sample-token links in the OpenSea section use
the current slug and token inputs, including before resolution or without an API
key. Allow manual slug entry without the key; keep resolution disabled. Omit a
link until its target is available and keep both behind the contract acknowledgement.
Action widths follow their shared column; labels do not wrap.
Long suggested values use the shared
`.action-button-value` clipping treatment with a complete accessible name and
hover title. Narrow screens stack the workspace and, when necessary, label,
input, then action without squeezing controls or causing horizontal overflow.

The desktop log fills the first screen from its initial top edge to the bottom
page gutter. Its height follows viewport resizing and stays stable as the form
and output grow. It stays beside the form during page scrolling. On narrow
screens, the stacked log uses the viewport height minus page gutters. Output
scrolls inside that bounded box and cannot increase its outer height.
It uses the shared runtime log chrome, explicit step
statuses and exact selectable resource URLs. It has no visible heading or copy
buttons. It
follows incoming output only while the reader is at the bottom; `latest` resumes
following. Retain at most 400 entries and 12 MiB of text and show when older
entries were removed. It has no command input, terminal escape processing or
evaluation. Streaming, retries and completed checks all remain visible together.

The log formats metadata as escaped text in `TokenMediaFrame` with scripts
disabled and a restrictive content policy. Large keys and values use expandable
masks. It never renders metadata HTML or follows its media URLs. The inspector
uses the separate sample-inspection output. Address/chain changes or removing
acknowledgement clear history. Sample edits invalidate current findings while
retaining earlier output labeled with its token ID. Media-field and scope edits
retain the text. Superseded requests cannot append late output.

Contract findings appear before sample inspection finishes. The address action
checks the contract, then inspects a sample; the sample's `inspect token` action retries
only that operation and is disabled while the sample input is empty. Automatic
inspection fills an empty sample input as soon as the backend selects the token,
before downloading metadata. It preserves any entered sample ID. Field selectors
re-evaluate the retained JSON locally.
Scope edits retain usable image measurements and recalculate totals; a sample
outside the new scope remains inspectable but cannot supply its collection
estimate or OpenSea association. Pending responses cannot replace newer edits.
Repeating token inspection clears measurements and the cached preview. Estimate
stays disabled until inspection finishes, and replacement sample findings
invalidate any intervening measurement, even when the token ID is unchanged.

Detailed probe results, sample media and cached-image previews appear as soon as
available, without expand/collapse actions. Scope choices remain editable without
probing. Both the whole-contract suggestion and selected scope show the detected
contract-wide token count in yellow and use neutral wording about including all
tokens on the contract. Generic scope messages and help must not imply a shared
contract. Reserve explicit project/shared warnings for positive findings.
Positive on-chain multi-project evidence replaces the whole-contract suggestion
with a likely-shared warning and the contract token count. It asks the user to
specify a manual range or list; it never selects or edits that scope. OpenSea
does not participate in contract classification.
When inspection identifies a supported Art Blocks project, show its name and
project ID on one line beside the scope selector, with the contract-wide count
on the next line labeled as tokens across all projects on the contract. Offer its
range through the existing
per-field apply controls. Project start/count replace contract-wide suggestions;
recognized shared contracts never suggest their global supply as one project's
count. Separate minted and maximum choices when they differ, explaining only
that the maximum includes unminted IDs. Metadata failure does not discard project
facts. Editing the sample clears its project suggestions; changing scope keeps
them. No suggestion silently changes entered values.
First token ID starts empty and is filled only by typing or applying a suggestion.
Its apply suggestion requires confirmed ownership of that ID. When the boundary
is uncertain, show compact `[token #0]` and `[token #1]` OpenSea links in its action
column, below any apply button. Keep them for a conventional start of 1 because
current absence of 0 cannot establish its history. Hide them for an owned 0 or an
ownership-confirmed project start. Links need a valid acknowledged address and
use the selected chain without an API key or an API call. Manual entry does not
silently turn an uncertain boundary into a confirmed one.
If supply is unavailable, say so. A whole-contract choice is explicit and carries
a warning when support is unconfirmed. It never follows automatically from a
contract-wide capability or supply read.
Sample image, animation and cached-image previews share a square media viewport
up to 400 px per side, shrinking to fit narrow screens. The image card must not
inherit the browsing grid's fixed height or padding. The cache preview's recovery
message has one line of space above it.
Highlight the estimated cache size for the selected scope in yellow.
Image cache mode help warns that onchain collections often need caching off and
asks the user to verify the resized preview through estimate.

The logical groups and explicit optional stages follow the
[W3C form guidance](https://www.w3.org/WAI/tutorials/forms/multi-page/); labels,
colors and controls remain ArtGod's existing visual system.

## Trait Panel Behavior

On collections with a view picker, place it between the collection breadcrumb
and the section tabs. The first choice, **All**, opens the current section for
the whole collection. Choosing a group opens that section across all its
children. Picking a specific child narrows it further.

On token detail, show the standard traits table before the structured tree.
Center both within the page gutters. The tree starts with its top-level groups
open and nested entries collapsed. The button immediately above the tree shows
**Expand all** whenever any branch is closed. When every branch is open, the
same button shows **Collapse all** and closes every level. Expanding a branch
renders all its immediate entries. Collapsing it removes its descendants from the page.

Trait panel behavior is centralized in `trait-facet-panel-controller.ts`.

The controller owns:

- collapsed state
- persisted collapsed preference
- root-class syncing
- `F` hotkey for panel toggle
    - pages can override this for page-specific shortcut behavior
- `R` hotkey for trait reset

The split of responsibilities is:

- `TraitFacetPanel.svelte`
    - independently scrollable trait list sized to the space below the collection controls
    - search across traits or within a single trait, with an in-field clear button that preserves other searches and selected filters
    - checkbox and label activation for the exact discrete trait value, including its capitalization
    - inclusive `from` / `to` range UI for scalar traits
- `TraitFacetPanelControls.svelte`
    - route-agnostic top-action controls
    - selected filter slug rendering via `SelectedTraitFilterSlugs.svelte`
    - selected filter removal as route-agnostic selected-filter state mutation
- page wrappers
    - URL construction
    - reset navigation behavior
    - applying changed selected-filter state to the current route

Bidding-specific trait behavior:

- collection bidding offers use `OR` trait join by default for trait discovery
- `OR` join means any selected `key=value` match can keep a trait bucket visible
- `AND` join means each selected `key=value` must be present in the trait bucket
- when filters are active, do not silently cycle the join mode unless the user explicitly clicks the join-mode control
- `bid_scope=collection` does not render the trait facet panel because collection-wide bids are not trait-filtered
- the bucket’s bid action opens a draft for its complete marketplace target. The filter action applies its criteria to the visible trait filters and URL

### Collection Query-Control Preferences and Shortcuts

- `1` opens `asks`.
- `2` opens `offers`.
- `3` opens `tokens`.
- `4` opens `bidding`.
- `S` cycles the `bid_scope` query control using the ordered values defined in `bidding-query.ts` (`token`, `traits`, `collection`).
- `T` toggles collection price-tier management where bidding controls are available.
- `B` collapses or expands the bidding job panel where the panel is available.
- `C` clears the current bidding target where bidding controls are available.
- Collection and bidding shortcuts must not fire while a text-entry target is focused.
- Checkbox and radio focus must not trap page-level shortcuts after pointer activation.
- Last selected `bid_scope` is a global local UI navigation preference stored in `localStorage`.
- Bidding route load applies stored `bid_scope` before backend fetches during browser-side navigation when the URL omits `bid_scope`.
- Explicit `bid_scope` URL params always override stored bidding navigation preferences.
- New scoped query-control preferences should use `query-control-preferences.ts` instead of one-off `localStorage` helpers.

## Navigation State Ownership

Choose the smallest state ownership model that preserves correct navigation behavior.

URL-owned state:

- Use for filters, scopes, sorts, pagination, sub-pages, and any control that changes fetched data or the semantic content of the page.
- Benefits: correct SSR, refresh, browser history, copy/paste, and shareable links.
- Implementation: parse in route load, pass through page data, and preserve through `collection-navigation.ts` when cross-page links should carry it.

Browser preference state:

- Use for local defaults that improve return navigation inside an ongoing browser session but do not need shareable URLs.
- Benefits: avoids polluting unrelated URLs with page-specific controls.
- Limitation: not authoritative for hard reload / SSR because `localStorage` is unavailable on the server.
- Implementation: read in browser-side route load before data fetch when the preference changes backend query inputs; otherwise keep it in component/controller state.
- Frontend `localStorage` key literals must be defined in `frontend/src/lib/local-storage-keys.ts`, not scattered through feature files.

Cookie preference state:

- Use only when a hidden preference must affect SSR and the same URL rendering differently per user is acceptable.
- Prefer this for presentation defaults, not data-shaping controls.
- Avoid cookies for filters/scopes that should be visible, shareable, and easy to debug from the URL.

Component-only state:

- Use for transient interaction state that does not need navigation persistence, such as open menus or in-flight UI affordances.

Trait value selection rules:

- plain click toggles trait values additively within the same trait key
- `Ctrl` + click isolates the clicked value within that trait key and clears the others in that group

Trait presentation rules:

- default facet rendering is `set`
- collection customization can mark individual trait keys as `range`
- range traits render `from` / `to` inputs with inclusive bounds
- range traits show numeric `min` / `max` hints from the current page scope
- owner-token pages use owner-scoped range hints
- collection tokens and collection activities use collection-scoped range hints
- non-numeric stored trait values are ignored for range bounds and range filtering

Trait summary template rules:

- token card compact summary is backend-rendered from the effective token-card template
- activity-row trait summary is backend-rendered from the effective activity-row template
- empty template means “render no summary”
- token browser no longer falls back to dumping all trait values on split lines when the template is empty
- activities page shows the `traits` column only when the activity-row template feature is enabled for the current collection
- template syntax is placeholder substitution mixed with literal text, for example `{Zone}/B{Biome}/{Chroma}/L{Level}`
- missing placeholders render as empty strings
- templates may include line breaks; token cards and activity rows preserve those line breaks
- templates support constrained conditional sections:
    - `{{#if Trait}}text{{/if}}` renders `text` when `Trait` has a non-empty value
    - `{{#if Trait=Value}}text{{/if}}` renders `text` when `Trait` exactly matches `Value`
- trait summary templates must not evaluate JavaScript or arbitrary expressions

## Trait Filter State

Trait selection is URL-driven, not hidden client-only state.

Both discrete and range filters are URL-driven.

Trait-aware pages:

- collection tokens
- collection activities
- collection sale chart
- collection bidding `bid_scope=token`
- collection bidding `bid_scope=traits`
- holder-token page

The collection holders leaderboard is intentionally not trait-aware and acts as the reset boundary.

Navigation rules:

- primary collection navigation built through `collection-navigation.ts` preserves trait filters for trait-aware destinations
- collection `tokens` <-> collection `activities` <-> collection `chart` <-> collection bidding preserve trait filters
- holder-token page -> collection `tokens` / `activities` / bidding preserves trait filters
- collection `tokens` / `activities` -> holder-token page does not carry trait filters
- collection `holders` leaderboard does not preserve trait filters

Trait filter query families:

- discrete values: repeated `traits=key:value`
- scalar ranges: repeated `trait_ranges=key:from..to`

### Token grid refresh

Asks, Tokens, holder-token pages and token Offers keep the trait sidebar usable
while a filter changes. The checkbox and selected filter chip follow the latest
choice immediately. Hide the previous cards, result count and pagination in
place, and disable bid actions that depend on those results. Keep their space
so the sidebar and scroll position stay steady. Only a settled result can show
the empty state or reconcile a bidding selection.

Show current token links and prices as soon as the query returns. Each thumbnail
fills its reserved space independently. Media-only changes keep card details
available. Loading an adjacent page or polling the same Offers query keeps the
current cards visible. One bottom-left Terraforms blade appears after 120 ms of
continuous loading and covers the active query and unresolved thumbnails in the
viewport. Reduced motion uses a stationary glyph.

## Bidding Bid Book Presentation

Bid-book surfaces should be reusable across collection bidding pages and token detail pages.

General rules:

- bid-book metadata renders as one compact horizontal chip row
- metadata labels use `key: value` formatting
- the source label is `bid-book feed`
- user-facing feed values are `bidding bot` and `indexed orders`
- show the independent `bidding bot` lifecycle beside the feed as `starting`, `active`, or `inactive`
- `starting` means a fresh bootstrapping heartbeat, `active` means a fresh running heartbeat, and `inactive` means a stopped, missing, or stale heartbeat
- timing/projection diagnostics belong in logs, not in the bid-book metadata row
- bid rows should not use table row borders for visual grouping
- use spacing, buckets, and muted state instead of heavy separators
- prices align consistently and should not gain extra decimal precision from hidden or collapsed rows
- display `WETH` only where currency disambiguation is useful
- own bids should be visually marked and labeled as the user when the wallet identity is known
- own-bid badges cover waiting for bot, authorization availability, queued, paused, unconfirmed, verifying, replacing, canceling, cancel failed, cancelled, winning, draw, losing, hit ceiling, at floor, and unknown; unknown means no current lifecycle or bot-decision evidence is available
- saved order evidence is `unconfirmed` when this boot cannot verify the collection; preserve that phase in cards, rows, and the job panel, including after spec edits, until explicit cancellation supplies its normal lifecycle evidence
- `winning`, `draw`, and `losing` must come from fresh bot runtime decision feedback, never from frontend/backend price inference
- stale active orders must remain visible with lifecycle badges until backend cancellation evidence confirms they can disappear

Scope rules:

- collection-wide scope may render as compact `C`
- hide the scope column when the current view can only contain one obvious scope
- token detail bid books should keep the scope column because the token can receive collection, trait, token, and token-set offers
- trait scope views group individual bids under canonical trait-combination buckets; do not replace the individual bid list with aggregate-only rows
- show `View match unknown` on each offer whose match to the selected view is unresolved
- trait bucket titles should display selected tab trait keys first, then remaining keys in stable order
- show every criterion in a trait bucket title or token-detail offer scope, including traits absent from the sidebar
- All and parent group views filter by marketplace traits directly. In a derived view, link an exact value through its matching catalog filter. Show the original marketplace criterion as plain text when no unambiguous mapping exists

Own-state filters:

- private collection bidding in token and trait scope shows a centered secondary row with `active` and every own-bid state that has matching rows; the selected tab remains visible at zero, while other zero-count tabs are hidden
- each count is an own bid row within the current scope and trait/bidder filters, across all pages under the selected pricing tier and before the own-state filter; overlapping position and constraint badges count in each matching tab
- `active` includes every own row outside the `paused` filter; their counts partition all own rows, while individual badge filters can overlap; the aggregate adds no row badge
- lifecycle phases have their own matching tabs; `paused` also matches declared paused status during other phases, and `unknown` covers own rows without current state evidence
- an empty selected state stays in the URL and the results remain empty; its selected tab shows a zero count without automatic navigation, and the user can choose another state or reset manually
- `paused` follows all other status tabs, before the pink `reset` button; the centered status row caps at 67rem and wraps within the available width
- the pink `reset` button follows the status tabs when a state is selected and clears only `own_state`, preserving other filters and resetting pagination
- ownership controls show `my bids` before `all bids`; fresh private Offers navigation and unfiltered direct token/trait entry default to `my bids` and `active` before browser-side data reads; direct entry applies these defaults only without maker/ownership/status URL parameters or a remembered ownership/status choice, including legacy scope-only preferences; explicit and remembered choices take precedence, including an intentional reset; public Offers navigation and entry do not initialize private filters
- selecting a state preserves ownership and maker filters and resets pagination; the state is URL-owned and preserved in filtered batch selection and live refresh
- collection scope temporarily omits `own_state` from URLs and reads; the existing navigation preference retains the last selection, and scope buttons restore it when returning to token or trait scope, including a selected zero-count state; an explicit reset remains cleared; direct collection URLs with `own_state` fail validation
- counts and results update together through the existing bid-book refresh; public read-only views do not expose own-state controls or counts
- token-offer batch selections use the token cards' existing trait matching rule: OR within a key and AND across keys; the trait-discovery OR/AND control does not change token-offer matching

Pricing-tier filters:

- private token and trait Offers views place a second centered secondary row below the own-state row, reusing `BidBookFilterTabs`, its 67rem width cap, wrapping, active text and pink reset controls
- `manual` is first, then attributed tiers in configured order; include archived tiers with an `(archived)` suffix, and retain choices at zero while filtering; clip long tier labels with the full label available on hover, keeping counts visible
- show the row when the collection has tier-attributed jobs or a selected pricing filter; a known manual job has no tier, while an own market bid without a job is not manual
- selecting a tier combines with own state using AND on the same own row, preserving opponent context in its token or trait group when ownership permits it
- each row's counts apply the other row's selection across all pages; counts measure own bid rows rather than distinct jobs, and both summaries update with results
- each reset clears only its row's filter and restarts pagination; selected empty combinations remain visible and require an explicit reset or another selection
- pricing is URL-owned, including pagination, token-detail return links, live refresh and filtered batch selection; scope buttons temporarily suspend it in collection scope within the browser document and restore it only for that collection, without changing global Offers defaults
- public read-only views expose neither pricing controls nor private count summaries

Muted and collapsed rows:

- muted bids remain useful for debugging but should be hidden by default
- `show_muted=true` in the URL may reveal muted rows for diagnostics
- token-scoped offers and trait-scoped bid rows below 10% of the top collection-wide bid are hidden unless they are own rows
- muted bids should not contribute to user-facing bucket summary stats
- the bottom price percentile may be collapsed by default when the list is large, but expansion should not alter the primary top-row decimal formatting

Time display:

- `placed` and `valid` default to relative time
- the time value itself toggles between relative and absolute display
- do not add separate `REL` / `ABS` links beside time values
- use RFC 3339 without sub-second precision for absolute timestamps

## Token Card Bidding Selection

Token cards can participate in bidding selection without changing their normal navigation behavior.

Rules:

- `Ctrl` + left click on token-card non-link areas toggles token selection
- middle click on token-card non-link areas toggles token selection
- token ID links and marketplace price links must keep browser-native `Ctrl` / middle-click open-in-new-tab behavior
- media preview clicks keep their existing behavior unless the selection gesture is active
- selected cards show a clear selected background/effect without relying on a loud orange border
- selected cards may expose a small deselect affordance so users do not need the modifier key to remove one card
- token selection state must be one shared source of truth for selection count, card visuals, and bidding draft data
- broad filtered-token selection should mean all matching tokens across the full filtered result set, not only currently rendered cards

Token-card market labels:

- asks, tokens, offers, and future token-card market surfaces should reuse the same ask/bid price label component
- ask and bid icons should use the shared market icon treatment and palette
- ask and bid price groups should have enough spacing to read as separate market sides
- adding bid labels later must not require a separate token-card layout fork

## Bidding Job Panel

The bidding job panel is a reusable form surface for floating browser-page bidding flows and inline token-detail bidding.

General rules:

- use one shared component for floating and inline rendering
- token detail inline rendering must not show the floating-only `hide` control
- floating panel `hide` collapses the panel without clearing current draft state
- panel controls should sit flush in the bottom-right corner when floating
- forms should use a balanced label/control grid with consistent inner padding
- labels should be visually quieter than values and inputs
- labels and inputs should align to one clean grid, not drift into independent columns
- form rows should use one consistent label column width and one consistent control column width
- labels should align to the control edge in dense forms so the label/input relationship is clear
- inputs that represent the same kind of scalar value should share the same width
- action buttons in the same form should share the same width unless their role genuinely requires otherwise
- left and right button groups should align to the same row grid and keep a stable gap between groups
- single right-side actions should align to the bottom of the left action stack instead of floating at the top
- feedback/status text should align to the form grid or center of the panel, not drift toward one edge
- avoid status dropdowns; expose user intent through action buttons instead
- the panel state row must reuse the same own-bid badge contract as the bid book
- queued jobs stay `queued` until a fresh bot-snapshot market row or runtime-backed own row has a bot-persisted `winning`, `draw`, or `losing` decision
- raw runtime fields such as current price and active order id are diagnostics, not primary panel state

Action rules:

- new job state uses `create` as the positive action
- existing active job state uses `modify`, `pause`, and `archive`
- paused job state uses `modify`, `activate`, and `archive`
- ineligible actions stay visible only when useful, but disabled and muted
- positive job actions use the cyan control family
- negative job actions use the orange control family
- job state-changing actions require double-click confirmation
- the armed confirmation state clears on outside click, focus change, or another interaction

Pricing rules:

- manual pricing and tier pricing use explicit selection controls
- tier button labels are fixed width and clipped to protect panel layout
- long tier names may be exposed through a hover title, still clipped to a safe length
- selecting a tier fills floor, ceiling, and delta from that tier
- tier-selected prices are visible but not directly editable
- switching back to manual keeps the last resolved values for reuse
- collection settings may switch tier selection from inline buttons to a dropdown when a collection has many tiers

## Media Selection State

Collection media selection is URL-driven and extension-aware. Source,
preference, and token-local variant are separate concepts:

- `media_mode` selects the collection media source, currently `snapshot` plus
  extension-provided sources such as Terraforms `live`
- `media_preference` carries an extension-owned preference; Terraforms uses
  `enabled|disabled` for `prefer V2`
- `media_variant` selects one exact media choice for a token response and must
  not become collection-wide state

Collection-level rules:

- backend returns one effective media set per token response, not all media
  payloads in parallel
- collection pages receive `media.selectedMode`, `media.defaultMode`,
  `media.availableModes`, and nullable `media.preference`
- token browser and holder-token browser expose source tabs in the inner
  `results-toolbar`
- when a preference exists, its toggle follows the source tabs on the same row
  with approximately one compact source-button width between the groups
- `prefer V2` is enabled by default; generated URLs omit the default and
  preserve explicit `media_preference=disabled`
- media preference is URL state, not a `localStorage` fallback
- token cards do not perform live renderer calls; live collection browsing keeps
  their canonical metadata image

Token-level rules:

- token preview and token detail responses add `selectedVariant`,
  `defaultVariant`, and `availableVariants`
- token preview opens with the page source and preference, then lets the backend
  choose the token's initial variant
- preview controls render source choices first and the available variants for
  that source in a second row
- token detail uses the same source-first, variant-second control order
- changing source clears an explicit variant and reapplies the current media
  preference to the new source
- choosing a variant affects only the current token; it does not change the
  collection browser's source or preference
- adjacent-token preview keeps source and preference; an explicitly chosen
  variant is requested for the next token and falls back through that token's
  backend default when unavailable, while a preference-selected default remains
  unset in the request so each token resolves independently
- token-local controls must not render choices that do not exist for that token
- request failures keep the modal stable and provide a compact retry action

Terraforms-specific selection rules:

- snapshot can expose `V2 artifact`, `V2 lost terrain`, canonical `V2`, and the
  temporary canonical `V0` approximation
- canonical V2 requires both canonical animation media and normalized
  `Version = 2.0`; canonical animation without that trait is labeled V0 because
  current normalized state cannot distinguish V0 from V1
- V2 artifact and canonical V2 may both be present and must remain separately
  selectable
- canonical preference enabled selects V2 artifact before canonical V2 and
  canonical V0
- canonical preference disabled selects canonical V2 before canonical V0 and
  never auto-selects an artifact
- V2 lost terrain is exposed only for canonical tokens and is never selected
  automatically
- synthetic tokens expose only their V2 artifact, keep it selected regardless
  of the preference, and do not expose live
- live exposes explicit V2, V1, and V0 renders from one pinned chain state; it
  does not use snapshot artifacts or artifact-only canvas overrides
- preference enabled opens live on V2; preference disabled opens live on the
  token's owner-selected renderer
- live preview requests bypass backend/frontend caches and adjacent-token
  prefetch

Shortcut and navigation rules:

- `V` cycles the token-local variant while token preview or token detail owns
  focus
- activity-event previews keep their existing flat extension render-mode cycle
- when no token-local media surface owns the shortcut, `V` affects the page-level
  media source in token-browser surfaces
- when token preview is open in token-browser surfaces, `A` / `ArrowLeft` opens
  the previous token and `D` / `ArrowRight` opens the next token
- collection page navigation preserves `media_mode` and `media_preference`
  across:
    - tokens
    - activities
    - chart
    - holders
    - holder-token pages
    - token detail
- pages that do not render token media may still carry the source and preference
  forward as navigation state
- collection navigation does not carry `media_variant`; token detail may accept
  it as initial token-local URL state, while in-page source/version inspection
  remains local to the open detail page

## Pagination Patterns

Choose one of these patterns and do not invent a fourth.

### 1. Bidirectional accumulated window pagination

Use when the user needs backward and forward traversal while keeping an accumulated visible window in browser state.

Canonical examples:

- collection token browser
- holder-token browser

Contract:

- backend page includes `prevCursor` and `nextCursor`
- frontend keeps an accumulated visible window in browser state
- UI may expose both `load previous` and `load next`

### 2. Bidirectional page navigation

Use when the user moves newer/older across discrete cursor pages and the UI does not keep an accumulated local window.

Canonical example:

- collection activities page

Contract:

- backend page includes `prevCursor` and `nextCursor`
- frontend navigates page-to-page via URL
- UI may expose `newer` / `older`

### 3. Forward-only append pagination

Use when the user starts at the top and only keeps moving downward through a ranked list.

Canonical example:

- collection holders leaderboard

Contract:

- backend page includes `nextCursor` only
- frontend keeps an append-only accumulated visible window in browser state
- UI may expose `load next` and/or auto-load on scroll reach

Selection rule:

- If revisiting earlier rows inside the same visible window matters, use bidirectional accumulated window pagination.
- If the user just moves across newer/older pages, use bidirectional page navigation.
- If the surface is naturally top-to-bottom and append-only, use forward-only append pagination.
- Keep pagination cursor-based and URL-driven in every case.
