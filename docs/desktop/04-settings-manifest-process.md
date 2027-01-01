# Settings Manifest Process

ArtGod runtime settings are manifest-first. The canonical editable source for setting keys, labels, defaults, Admin UI metadata, and launch requirements is:

- `config/settings.manifest.toml`

Generated artifacts are committed so runtime packages and operators do not parse TOML at startup:

- `.env.example`
- `.env.deploy.example`
- `Caddyfile.deploy` (the backend media prefix comes from its shared path contract)
- `shared/config/generated-settings-defaults.ts`
- `shared/config/generated-settings-validation-rules.ts`
- `frontend/src/lib/e2e/generated-desktop-admin-config.ts`
- `frontend/src/lib/e2e/generated-local-desktop-observability.ts` (local desktop fixture)

Do not edit generated artifacts directly. Update the manifest, run generation, and commit the manifest plus generated outputs together.

## Runtime Contract

The manifest has three consumers:

- Rust desktop Admin config loads the embedded manifest through `src-tauri/src/runtime/app_config_manifest.rs`.
- Desktop persistence in `src-tauri/src/runtime/app_config.rs` stores only operator overrides in app-data `settings.json`.
- TypeScript runtime config modules import generated defaults from `@artgod/shared/config/generated-settings-defaults`.

The desktop settings file is not a full default snapshot. If a key is missing from `settings.json`, desktop `.env` rendering uses the current manifest default without mutating `settings.json`. Resetting defaults clears overrides instead of writing every default into the settings file.

Rust builds the desktop process environment in memory from the same values
it writes to the private `.env` file. The file can contain secrets. Neither the
supervisor nor the installed children reload it. Values must be single-line
strings without CR, LF or NUL. Use compact JSON in text fields. The source is:

```text
settings.manifest.toml defaults + settings.json overrides
```

For bidding starts, Rust freezes that in-memory process config before prompting
and derives the immutable `biddingStartPolicy` from the same snapshot. Node
requires the typed security-relevant settings to agree exactly with the
reviewed limits before runtime composition, then enforces those limits. Editing Admin settings while a generation is active affects only a
later start. Fee-history block count, reward percentile, and base-fee multiplier
remain runtime estimator tuning; offer expiration remains Config-only.

Admin-only desktop settings may still live in the manifest when they control
desktop configuration actions rather than child-process runtime behavior.
`RPC_AUTO_SOURCING_TRACKING_POLICY` is one such setting: it controls the Admin
Chainlist endpoint sourcing action, defaults to no-tracking endpoints, and is
targeted only at `desktop`.

Bundled executable-resource locations are not settings. Node, NATS, runtime
artifact paths, and package-local dependency paths are owned by the desktop
build/runtime contract and must not be exposed through this manifest or
persisted Admin overrides.

Public web deployment manages public-hosting-only values directly through deployment env files. `PUBLIC_APP_SITES` is backend runtime publication configuration for `public_read_only`; the web artifact compiles its permission mode but resolves the hostname scope from runtime configuration. Those settings remain in the manifest for `.env.example` and generated defaults, but should be marked `desktop_managed = false` when they do not belong in the desktop Admin UI or desktop-rendered `.env`.

The root manifest `default` is the local developer `.env.example` baseline.
Use the nested `defaults` table when a setting needs context-specific values.
Values that only make sense in another runtime context should stay blank locally and be supplied by the context that owns them.
For example, hosted Docker deploy provides `INTERNAL_BACKEND_ORIGIN=http://backend:42710` through `defaults.deploy`. The local backend can use `USERLAND_UI_DIST_DIR`. Desktop builds always select the bundled `frontend/userland` directory through the native resource contract.

## Manifest Fields

Each setting entry must include:

- `key`: env var name.
- `group`: one of the manifest group ids.
- `label`: Admin UI label.
- `default`: local default used by `.env.example` and generated TS defaults, unless `defaults.local` is set instead.

Optional fields:

- `defaults`: inline table for context-specific defaults. Supported keys are `local`, `deploy`, and `desktop`.
- `targets`: emitted contexts for the setting. Supported values are `local`, `deploy`, and `desktop`; absent settings target all three.
- `desktop_default`: desktop-specific default used for Admin-rendered `.env`.
- `help`: Admin info-tip text.
- `view`: `basic` or `advanced`; absent settings default to advanced-only UI.
- `input`: `text`, `password`, `checkbox`, `textarea`, `select`, or `weighted_endpoint_list`.
- `options`: allowed values for `select`.
- `validation`: one of the values owned by `config/settings-validation-rules.json`, including URL, positive-number, positive-integer, TCP-port, RPC endpoint-list, and block-explorer rules.
- `required_for_launch`: blocks `start infra` when the effective desktop value is empty or invalid.
- `desktop_managed`: set `false` for settings that are known to the app but should not be shown or rendered by desktop Admin.
- `secret`: marks sensitive settings in the Admin schema.

Admin positive-integer validation and the shared runtime `parsePositiveInteger`
parser use the same decimal safe-integer rule. Values must be greater than zero
and at most `Number.MAX_SAFE_INTEGER`, without exponent, hexadecimal, sign, or
leading-zero notation. Surrounding whitespace is trimmed; an absent or blank
runtime override uses its validated default.

Admin positive-number validation and shared `parsePositiveNumber` use the same
finite decimal rule. Rates may be fractional (for example `1.5` or `0.05`) and
must be greater than zero. Zero, negative values, infinity, exponent and
hexadecimal notation are invalid. Blank runtime overrides use validated defaults.

### Rate and concurrency settings

Represent policy choices with a named mode selector, rather than numeric
sentinels or overlapping enable/unlimited flags:

- Use `limited` when positive rate/concurrency numbers apply.
- Offer `disabled` only when the feature can pause. Document how unfinished work
  is retained and which work remains available.
- Offer `unlimited` only for resources the user can control. Document which caps
  it removes and any limits or scheduling priorities that still apply.
- Validate saved numeric fields in every mode; omit inactive limits from the
  typed runtime policy. Share mode constants and parsers through the owning
  module so consumers do not reinterpret values.
- Keep numeric fields strictly positive. `0` and `-1` never change the mode.

RPC uses `RPC_RATE_LIMIT_MODE=limited|unlimited` for the endpoint rate and burst.
Automatic repair uses `GAP_FILL_MODE=disabled|limited|unlimited`; unlimited removes
both its rate and in-flight caps, while a finite overall RPC cap and main priority
still apply. OpenSea always retains finite limits because the app cannot remove
that provider's service limits. The existing Admin select and numeric controls
render these modes; a future form may conditionally present the inactive fields.

For ordinary app settings, keep the short `default = "..."` form. Use `defaults = { local = "...", deploy = "...", desktop = "..." }` only when at least one context needs a different value. Use `targets = ["deploy"]` for deploy orchestration keys that should appear only in `.env.deploy.example`.

Backend/indexer-specific override URLs such as `BACKEND_APM_OTLP_HTTP_URL`,
`BACKEND_APM_PYROSCOPE_URL`, `INDEXER_APM_OTLP_HTTP_URL`, and
`INDEXER_APM_PYROSCOPE_URL` intentionally keep blank defaults. Runtime config
falls back to the root `OBSERVABILITY_*` settings, so defaults stay centralized
while component-specific overrides remain available. Backend/indexer metrics
and every APM/profile setting target only `local` and `deploy`; those groups do
not appear in production desktop Admin or its rendered `.env`.

Trading metrics are the narrow desktop exception. Admin renders
`TRADING_METRICS_ENABLED` and `TRADING_METRICS_PORT_BIDDING_BOT`, but not
`TRADING_METRICS_HOST`. Rust writes that host as `127.0.0.1` into the child
environment regardless of persisted input. The production desktop artifact admits only
the reviewed trading Prometheus facade and continues to reject the full metrics
barrel, tracing, and profiling implementations.

Validation rule names are defined once in `config/settings-validation-rules.json`.
`yarn config:generate` emits the typed shared contract consumed by Admin, while
the desktop embeds the same JSON file when validating the manifest. The same
command generates `frontend/src/lib/e2e/generated-desktop-admin-config.ts`, so
the maintained browser harness renders the desktop-managed schema and defaults
from the manifest instead of maintaining a parallel fixture. Run `yarn
config:check` after generation to catch drift.

## Deferred validation between settings

Admin validates fields individually, reusing shared parsers for RPC endpoints,
block-explorer settings and numeric values. It does not validate relationships
between settings. Its launch checks consider only fields marked
`required_for_launch`; native settings persistence does not enforce the RPC
allocation relationship either.

When `RPC_RATE_LIMIT_MODE=limited` and `GAP_FILL_MODE=limited`, the gap rate must
be strictly below the overall RPC rate. Equal or higher gap rates cause indexer
configuration loading to fail before processing starts. Admin can currently save
such a pair; the rate tooltips explain the constraint and startup consequence.
Lower the gap rate or raise the overall rate before starting the indexer.

Unlimited gaps with limited overall RPC are valid: only the gap-specific caps
are removed, and the overall limit and main-work priority still apply. The rate
comparison also does not apply when overall RPC is unlimited or gaps are
disabled. Positive saved numeric values remain required in every mode, and mode
changes preserve inactive values.

Shared validation of active configuration policies before Admin save and launch
is explicitly deferred under `BKL-072` in the [unified backlog](../planning/01-unified-backlog.md#configuration-validation).
The follow-up should:

- Expose browser-safe policy checks from their owning shared modules and reuse
  them in Admin and typed runtime configuration.
- Validate effective draft values before save and saved values before both
  manual and automatic startup, including applicable rules for optional fields.
  `required_for_launch` determines whether a value may be absent; it should not
  bypass validation of supplied values or active policy combinations.
- Present actionable field issues, preserve inactive positive values and avoid
  silently adjusting settings. Keep runtime rejection as the final guard and
  make native save/start responsibilities explicit without duplicating policy
  rules in Rust.
- Cover mode transitions, equal and higher limited gap rates, valid lower rates,
  disabled/unlimited modes and saved configuration used for startup.

## Local Desktop Selection

The non-default Cargo feature `desktop-local-observability` compiles
`app_config_local_observability.rs`. It extends the normal desktop selection
with the explicit existing keys in `config/desktop-local-observability.json`.
Labels, validation, groups, and defaults still come from the canonical manifest.
Additional fields use their local defaults; ordinary desktop fields keep their
desktop defaults. Backend/indexer metrics hosts stay native-owned `127.0.0.1`.

This selected native schema drives the generic Admin form, saved overrides, and
effective process environment together. No frontend mode flag controls the live
form. Use `yarn dev:composition:observability` or `yarn build:desktop:local`
to select both this capability and the matching instrumented resources.

Both builds share `settings.json`. Production ignores local-only overrides
when loading/rendering. Saving through production replaces the document with
recognized overrides, so it drops those local-only values. A later local run
then uses their defaults. Loading alone does not rewrite the document.

For the maintained local browser fixture, run
`yarn config:generate:desktop-local` after changing relevant manifest entries
or the local eligibility list. Commit the generated fixture with those changes.
`yarn config:check:desktop-local` checks drift; a native test also compares the
fixture against the compiled local schema.

## Change Workflow

1. Edit `config/settings.manifest.toml`.
2. If a TypeScript config module needs the default at runtime, import the generated helper from `@artgod/shared/config/generated-settings-defaults` instead of adding a literal fallback.
3. If desktop Admin needs new schema behavior, update `src-tauri/src/runtime/app_config_manifest.rs` and `src-tauri/src/runtime/app_config.rs`.
4. Run:

```sh
yarn config:generate
```

5. Commit `config/settings.manifest.toml`, `.env.example`, `.env.deploy.example`,
   `shared/config/generated-settings-defaults.ts`,
   `shared/config/generated-settings-validation-rules.ts`,
   `frontend/src/lib/e2e/generated-desktop-admin-config.ts`, and any runtime
   consumer changes together. Include `config/settings-validation-rules.json`
   when the validation vocabulary changes.

## Required Checks

Run these before review when settings change:

```sh
yarn config:check
yarn workspace @artgod/frontend check
yarn tsc -b
```

Run the frontend check first so SvelteKit generates its TypeScript config before
the root build follows the frontend project reference.

Run focused runtime tests for touched consumers:

```sh
yarn workspace @artgod/backend test src/config.test.ts
yarn workspace @artgod/indexer test tests/indexer-config.test.ts tests/opensea-config.test.ts
yarn workspace @artgod/shared test
```

When backend or indexer defaults affect broader runtime behavior, also run:

```sh
ARTGOD_DB_PATH=/tmp/artgod-backend-tests.sqlite yarn workspace @artgod/backend test
ARTGOD_DB_PATH=/tmp/artgod-indexer-tests.sqlite yarn workspace @artgod/indexer test --exclude tests/smoke.test.ts
```

The full indexer smoke suite additionally requires `SMOKE_*` env values and is not covered by the temp-DB command above.

## Drift Rules

- No hardcoded fallback default should be added to backend/indexer config if the value exists in the manifest.
- `.env.example`, `.env.deploy.example`,
  `shared/config/generated-settings-defaults.ts`,
  `shared/config/generated-settings-validation-rules.ts`, and
  `frontend/src/lib/e2e/generated-desktop-admin-config.ts` must be generated,
  not hand-edited.
- `yarn config:check` is the guard for stale generated settings artifacts.
- Update `docs/ports/01-port-catalog.md` when changing port defaults.
- Update operator docs when changing launch-required settings, Admin-visible grouping, validation, or desktop-only behavior.
