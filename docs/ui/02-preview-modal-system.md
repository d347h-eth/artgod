# Preview Modal System

Scope: fullscreen token-media preview overlays in the userland UI.

This document defines the implemented preview modal and the invariants future
changes must preserve.
Apply `docs/ui/00-user-perspective-and-language.md` to the complete open,
loading, navigation, error, and close journey, and use
`docs/ui/01-interaction-guidelines.md` for shared controls and page chrome.

## Goal

When a user invokes token preview, the system should render:

1. a fullscreen backdrop layer over the current viewport
2. a centered media box above that backdrop
3. a sandboxed iframe inside that box

The preview box and its iframe viewport must always fit within the visible viewport. They must not overflow outside the screen and must remain centered horizontally and vertically across viewport resize, orientation change, and device differences.

## Non-Negotiable Security Rule

Preview media must always be rendered in a sandboxed iframe.

Reason:

- preview media may come from mutable smart-contract logic
- preview media may come from IPFS or other untrusted sources
- the preview system must enforce a top-down browser isolation boundary

The preview system must not relax this requirement for convenience.

## Layer Model

Think about preview rendering as four layers:

1. viewport layer
    - the actual visible screen area
2. modal layer
    - fullscreen backdrop plus centered content slot
3. media box layer
    - the box that constrains preview size
4. iframe document layer
    - the HTML/media rendered inside the iframe

The preview system directly controls layers 1 through 3.

Layer 4 is separate and must be treated as untrusted isolated content.

## Core Invariants

These are the core invariants the implementation must preserve:

- the backdrop covers the visual viewport
- the media box never exceeds the usable viewport
- the media box stays centered on both axes
- the iframe viewport never exceeds the media box
- preview sizing is continuous and viewport-driven, not threshold-driven
- resize behavior must be dynamic and responsive
- background page scrolling should be locked while the preview modal is open
- preview layout must not depend on incidental ancestor page layout

## Sizing Model

Do not model the preview as fixed `90vw` and `90vh` CSS alone.

The correct model is:

1. measure the usable viewport
2. subtract modal padding and safe-area insets
3. apply user-selected preview scale
4. fit media into that resulting box with contain-fit behavior

The preview preference is a single scalar percent in the range `5..100`.

Interpretation:

- default = `100`
- `5` = use 5% of the usable viewport box
- `100` = use the full usable viewport box

This preference is a scale factor, not independent width and height settings.

The preview system should persist that single scalar in local storage and recompute the actual box size from current viewport dimensions on every render/resize.

## Viewport Rules

Use the visible viewport, not a stale layout viewport assumption.

Requirements:

- use dynamic viewport sizing behavior
- account for safe-area insets on mobile/notched devices
- recompute on viewport resize and orientation change
- never rely on ad-hoc width thresholds to switch layout modes

The media box should always be derived from the currently available viewport rectangle.

## Centering Rules

Centering must be explicit and owned by the modal root itself.

Requirements:

- the modal root should be the containing block for the preview
- the media box should be centered horizontally and vertically inside it
- centering should not rely on incidental margins or ancestor flow layout
- the preview should ideally render at top level, equivalent to a body-level portal

The preview system should not be vulnerable to ancestor overflow, width expansion, or unrelated page layout rules.

## Media Fit Rule

The preview system must use contain-fit behavior.

Meaning:

- media should scale down to fit both available width and available height
- no cropping is allowed by default
- no clipping outside the viewport is allowed by default

This applies to the media box and to the iframe viewport.

Opening a preview uses the thumbnail’s aspect ratio as an initial size hint.
During adjacent navigation the displayed artwork, its size and its token links
stay together while the next sandboxed frame loads. At most one replacement
loads out of sight. Its browser load event switches the visible frame and
links together. A superseded or closed preview cannot reveal a late frame.
The new frame fits the new token’s image dimensions at the selected scale.

## Iframe Content Contract

There are two fundamentally different content modes:

1. responsive-document mode
2. fixed-layout scaled mode

### Responsive-document mode

This is the primary supported mode.

In this mode:

- the iframe document is expected to behave responsively
- the document should fit a changing iframe viewport without horizontal overflow
- the preview system only needs to size the iframe viewport correctly

This is the first-class mode the system is designed to optimize for.

### Fixed-layout scaled mode

This is the fallback/secondary mode for future support.

In this mode:

- the iframe document does not behave responsively by itself
- the preview system must still force the result to fit within the viewport
- the preview system must not defer to the document’s preferred layout width or height

Because preview media is always sandboxed in an iframe, the system must not rely on runtime DOM inspection or mutation inside that iframe.

Therefore, fixed-layout scaling must be driven from outer-box math plus known intrinsic media dimensions.

Implication:

- if fixed-layout mode is supported, the preview system needs declared intrinsic dimensions or another explicit size contract for that media
- the implementation must not assume it can inspect or repair the iframe document after load

## Implementation Boundary

The current preview system has these responsibilities:

- manage open/close state
- manage persisted preview scale
- derive current usable viewport box
- derive current preview box from viewport box plus scale
- center the preview box
- render sandboxed iframe content inside that box

Backend/read-contract notes:

- the preview modal uses a dedicated lightweight backend read contract, not the full token-detail endpoint
- the token payload contains `tokenId`, `image`, `animationUrl`, normalized
  `attributes`, and `traitSummary` rendered with the effective token-card
  template; it does not read detail-page market or rarity data. The response
  also carries collection source/preference state and token-local variant state
- activity-event preview keeps its separate extension render-mode contract
- only snapshot token previews are eligible for preview caching
- request-time live media must bypass backend/frontend preview caches and
  adjacent-token prefetch
- The shared preview controller retains up to 128 snapshots and activity
  previews within a 16 MiB estimated UTF-16 payload budget. The least
  recently used entries leave first. Larger previews can still open.
- Static image fallbacks and metadata previews use script-free child
  documents. In installed Userland the isolated relay itself still needs
  scripts to receive the preview and notify the parent of success or failure.

It should not take on responsibilities that belong to the iframe document, except for enforcing outer-box sizing and future explicit fixed-layout scaling.

## Media Selection Controls

Token media source and exact token media are separate control rows:

1. source row: `snapshot` and extension-provided sources such as `live`
2. variant row: only the choices available for the current token and source

The modal inherits the collection page's source and media preference when it
opens. The preference chooses the initial variant but is not duplicated as a
third modal control. Switching source clears the explicit variant and asks the
backend to apply the same preference to the new source. Explicit lost-terrain
media is never an automatic choice.

Both rows belong to the modal control overlay and must not alter the centered
preview-box calculation. On touch layouts, render them only where the measured
backdrop space can contain the complete control stack.

Activity-event previews are a distinct flow. Their extension-provided render
modes remain one flat row and must not be presented as token source/variant
choices.

## Trait Controls

Token previews show `traits` in the bottom-right control corner, including
when a token has no source or version choices. A single muted line below
`traits` and above the navigation arrows shows the current listing price
followed by the linked token number. It uses the grid card’s destinations,
currency and price format. Unlisted tokens show only the token link. Long
prices clip inside the line. Previews opened without card data read the current ask
separately from cached media. On touch screens the corner sits above the
centered controls when the two would overlap. Activity-event previews retain
their media-only controls.

The initial output uses the effective token-card trait summary template, including
its line breaks. When that summary has no text, local deployments show a muted
`customize` link to the token-card template section of collection customization.
The link opens the template that supplied the preview summary, including the
token’s block template when browsing the whole collection or a parent group.
That editor provides compact examples of the supported template syntax. Public
deployments omit the link because they do not expose the editor. Clicking `traits`
cycles through pages of at most 20 flat key/value pairs,
then no output, then the summary again. Tokens without traits skip the key/value pages.

The key/value text is one compact column. Keys are cut to 10 Unicode code points
and values to 15, without ellipses or masks; whitespace within a key or value
stays on one line. Only values in these pages link to matching collection tokens,
using the complete key/value and current media selection. Values that cannot
round-trip through the existing trait-filter query grammar remain plain text.
The template summary has no filter links.

The token-detail page owns the projection tree. Preview requests, including
adjacent-token prefetches, read the flat trait fields for this overlay.
Trait links use the catalog that supplied the displayed value.

The intentional hidden mode stays completely empty. Saving customization clears
the frontend preview cache, including pending prefetches, so the next preview
uses the saved template.

The text uses smaller muted type with no panel, border, background, or row chrome.
It floats above the button within a fixed width and viewport-bounded height,
outside the control stack's layout. Neither long traits nor template text can
resize or reposition the centered media or its controls. Trait links inherit the
muted text color and use the normal yellow hover/focus treatment.

Preview buttons and links highlight under a cursor and return to their resting
colors when it leaves. A touch tap clears hover, including on devices with a
trackpad. Keyboard focus remains visible as the user tabs through the controls.

The display mode and exact zero-based trait page are a global browser preference,
registered in `local-storage-keys.ts`. Opening another token restores that
preference and clamps a remembered page to the token's last available page;
with no trait pages it becomes hidden. Clamping waits for a successful response,
so loading and request errors do not erase the remembered choice. Storage
failures leave the in-memory preference usable.

## Current UX Behavior

- open onto a dimmed backdrop
- center the preview immediately
- preserve the last chosen preview scale
- respond smoothly to resize/orientation changes
- keep the preview visually stable while loading
- keep the preview centered in loading, loaded, and error states
- keep the current source and variant controls available during a recoverable
  request failure
- provide a compact retry action for expected preview request failures
- do not stretch or crop content merely to fill space

## Things To Avoid

- hard-coded device thresholds as the main layout strategy
- separate persisted width and height preferences
- preview sizing that depends on ancestor layout quirks
- relying on `iframe` document internals at runtime
- assuming arbitrary iframe HTML is responsive
- allowing the preview box to exceed the visible viewport

## Current Implementation Map

- `frontend/src/routes/+layout.svelte` owns the single shared modal host.
- `frontend/src/lib/components/TokenPreviewOverlay.svelte` owns overlay layout,
  controls, focus, scroll lock, touch gestures, and visible request states.
- `frontend/src/lib/components/TokenPreviewTraits.svelte` renders the compact
  floating summary and trait pages. `token-preview-traits.ts` owns the display
  cycle and limits; `token-preview-traits-browser.ts` owns persistence and links.
- `frontend/src/lib/components/token-preview-controller.ts` owns requests,
  adjacent navigation, source/variant state, cache eligibility, retry, and
  shortcuts.
- `frontend/src/lib/components/TokenMediaFrame.svelte` owns the sandboxed iframe
  boundary.
  It also supports inert text inspection with `allowScripts={false}`. The
  bootstrap JSON inspector uses that stricter sandbox, escaped text, and a CSP
  denying network access. Token media retains its existing script allowance.
- The chart's `SaleCardPreview.svelte` renders the grid's `TokenCardTile.svelte`
  at its normal media height. It has no added border, caption, or backdrop.
  Hover cards disappear on pointer exit; pinned cards remain interactive until
  selection is cleared. Clicking card media opens this same fullscreen preview
  through the shared controller and sandboxed iframe boundary. The grid-card
  read contract is separate from the lightweight fullscreen-media contract.
- `frontend/src/app.css` owns viewport, contain-fit, controls, and request-state
  styling through the shared chrome color contract.

The controller has explicit closed, loading, ready, and error states. The host
is fixed to the visual viewport, observes resize/visual-viewport changes, locks
background scroll, and exposes keyboard/touch navigation without moving media
selection into page-specific components.

Terraforms snapshot variants may include the normal V2 artifact, explicit lost
terrain, and canonical animation variants. Live Terraforms requests expose the
supported renderer versions as request-time choices. Live requests bypass
backend/frontend preview caches and adjacent-token prefetch; failures remain
visible with retry instead of silently falling back to snapshot media.

## Verification Contract

Preview changes require unit/component coverage and rendered inspection at a
representative desktop and narrow touch viewport. Review the complete journey:

- initial open and stable loading geometry;
- every materially different source/variant combination;
- source switching with extension preference enabled and disabled;
- adjacent tokens with different variant availability;
- recoverable request failure and retry;
- minimum and maximum scale, resize/orientation, and background scroll lock;
- desktop two-row controls and touch states where the complete control stack
  does or does not fit.

Use the durable Playwright suites described in [UI Testing](03-testing.md).
Native/system display automation is not an acceptable substitute for that
harness or for user rendered QA.

## Current Limits and Future Direction

If fixed-layout scaled mode is implemented later, the media pipeline must define how intrinsic size is known.

Possible examples:

- extension-provided intrinsic width and height
- known renderer canvas size
- declared aspect ratio plus native render width

Without that explicit contract, the preview system can guarantee viewport-fitting iframe boxes, but not perfect fitting of arbitrary fixed-layout iframe content.
