# AGENTS.md

Agent-specific guidance. Project overview and documentation navigation belong in
`README.md`.

## Scope and authorization

- Do not edit files on `main` or `dev` unless the user explicitly overrides this
  restriction. Honor expressly permitted read-only work on those branches.
  Create or switch branches/worktrees only on direct user instruction.
- Investigation, analysis, review, and report requests are diagnostic-only unless
  implementation is explicitly authorized. Symptoms, logs, screenshots, and
  queue output alone do not authorize edits or remedies. Report evidence,
  uncertainty, and proposed next steps. Branch/worktree preferences alone do not
  authorize implementation.
- For authorized implementation, carry the requested change through relevant
  verification, correcting failures caused by the change without repeated
  approval. Make routine implementation decisions within scope; respect
  review-first stopping points and explicitly excluded files or workflows.
- Ask when a required decision or permission is missing; continue independent
  authorized work. If guidance blocks progress, cite its file and exact
  instruction and explain what remains unresolved.
- Keep machine-specific filesystem paths out of code, comments, and tracked
  documentation. Use workspace-relative paths or environment variables.

## GUI automation safety

- Do not create or run ad hoc scripts that capture, inspect, or control host GUI
  windows through system/display-server APIs, X11/Wayland, or driver-level input.
- Automated GUI coverage must use a maintained, project-owned harness: Playwright
  for web/WebView flows, or an appropriate native framework. Keep test code
  reusable and reviewable in the repository, run through a documented command.
- Creating or extending a harness is implementation work and requires that scope.
  If no suitable harness exists, defer rendered inspection to user QA and report
  the gap; do not improvise host-display automation.

## Engineering judgment

- Before making changes or implementation decisions not explicitly directed by
  the user, read the relevant domain/topic documentation. Trace the affected
  end-to-end use case and justify the change by its concrete user value or benefit
  to the overall system design. Do not infer purpose from local code alone or
  implement changes without that justification.
- Apply the same scrutiny to the user's claims, your own recommendations and
  established practice. Before relying on a factual premise, diagnosis or
  proposed solution that matters to the outcome, seek the strongest credible
  counterexample or competing explanation. Check it against primary evidence
  such as the relevant contract, actual code path or a focused reproduction.
- State material disagreements plainly, show the evidence and explain the
  practical consequence. If the evidence is inconclusive, say what would
  settle the question. Revise your position when contrary evidence warrants
  it and direct any fix at the demonstrated problem. Respect explicit user
  goals, preferences, scope and authorization. If a decision rests on a
  mistaken premise, explain the conflict so the user can make an informed
  choice.
- Before implementing behavior, search the repository, including shared packages
  and other consumers, for existing implementations. Read their contracts and
  call sites before deciding they cannot be reused. This check is mandatory
  before writing code.
- Reuse or extend the owning implementation. Do not duplicate existing behavior
  in feature-local helpers or create a parallel implementation for convenience.
  If reusable behavior is missing or scattered, add or consolidate it in the
  established owning module (`shared/` for behavior used across packages), and
  make the affected consumers use it in the same change. Preserve domain and
  dependency boundaries; explain any concrete incompatibility that requires
  separate implementations. Do not defer consolidation as follow-up cleanup.
- ArtGod has no centralized servers: backend, workers, and database run locally.
  Use peer-to-peer communication and/or public blockchain/marketplace APIs, and
  preserve offline-capable behavior where feasible.
- Prefer cursor/streamed iteration for large datasets; justify large allocations
  with business need or performance evidence.

## Initial discovery and system design

- Start with one concrete user outcome. Trace its current path through the
  code and domain documentation. Identify who first observes each fact, where
  it is stored or queued, what survives a restart, who applies it, and when
  the user sees the result. Include work that has been accepted but is still
  waiting to run.
- Deliver the smallest end-to-end change that meets the agreed requirement
  through its existing owner. Once that path passes the relevant check, keep
  it and stop. Hypothetical failures and possible future uses do not expand
  the task.
- If the simple path fails, demonstrate the specific failure or measured cost
  in the normal review of that increment. Make the narrowest in-scope fix
  that satisfies the requirement. Evidence of a defect does not authorize a
  new subsystem, additional durable state, coordination or cross-domain
  dependencies beyond the agreed design. If the fix would require that
  expansion, bring the evidence to the user before making it.
- Try to disprove the recommendation before presenting it. Compare it with
  the strongest simpler alternative on the same ordinary case and the failure
  most likely to distinguish them. Use a code trace, existing test or focused
  experiment that can settle the question. Keep verification on the affected
  path.
- When a decision changes what a component knows, owns or guarantees, revisit
  earlier decisions that depended on the old assumption. Remove complexity
  whose original justification no longer holds.
- Keep the handoff short. Give the recommendation, the strongest alternative
  examined, the evidence that decided between them and any material
  uncertainty. Resolve engineering questions during discovery. Ask the user
  to choose when the options change the user experience and their priorities
  decide the tradeoff.

## Persistent data and queued work

- During alpha, make schema changes directly within the approved feature scope.
  Carrying existing data forward is opt-in, including data from intermediate
  builds of an unreleased feature branch. Before writing a backfill or other
  data migration, explicitly ask the operator which records exist and need to
  survive. Migrate only the data the operator explicitly asks to preserve.
- Always flag in responses and handoffs any change that would corrupt existing
  data or make it incompatible with the new code. Identify the affected records
  and explain what would happen if the operator reused that database.
- Keep migration execution generic. Never hard-code migration filenames, versions,
  or per-migration callbacks in the runner or application startup code.

- For every new or expanded persistent data set, identify its owner, what adds
  rows or bytes, and when they can be reclaimed safely. Specify retention,
  compaction or capacity limits for disposable data, including indexes,
  receipts, retries and dead letters. Exercise duplicates, peak churn and a
  stalled consumer. Ship low-cost size, growth and cleanup-lag measurements
  with actionable early warnings before disk exhaustion. When all valid live
  or permanent records must be kept, document that exposure and how intake
  behaves under pressure.
- Give queued work an enforceable deadline per attempt and a finite retry
  budget appropriate to the operation. Back off transient failures and release
  the consumer slot between attempts. Abort or isolate hung work, release its
  capacity and fence late writes. Durably dead-letter malformed, poisoned or
  exhausted deliveries before acknowledging them. Retain bounded, replayable
  evidence for any business obligation that still needs to be applied.
  Separate a logical change from its delivery attempts. A failed delivery must
  allow a newer valid event or a justified resend of unapplied work to proceed.
  Test idempotency and progress of unrelated work through a hang, retry
  exhaustion and redelivery.

## Bug triage and fix selection

- Before assigning severity or recommending a merge hold, estimate how often
  users encounter the failure in normal use. Give the affected share of all
  requests and of requests on the affected path (or equivalent operations).
  Estimate how many distinct users encounter it at least once over a stated
  long-term horizon at realistic traffic and user volumes. Account for repeated
  failures concentrated on the same users.
  A forced reproduction establishes the trigger. If field rates are unknown,
  give a reasoned range or bound where possible and identify the missing inputs.
- Describe what the user sees, what they can still do, how long the effect
  lasts, and the action or intervention that restores service. Distinguish a
  disturbance cleared by the next action from loss of a capability, downtime,
  or lasting harm such as an incorrect bid or lost data. Use both exposure and
  consequence to justify urgency. Rare irreversible harm can warrant priority.
- For a bug that warrants a fix, measure current behavior and credible fixes
  on the same representative data and workloads before choosing one. Include
  a narrower remedy when feasible. Exercise both the failure condition and
  ordinary use. Compare the user-visible improvement and relevant costs such
  as latency under load, contention, or resource use. Report the tradeoffs
  and any evidence still missing before recommending a solution.

## Context and skills

Read only what the current task needs, using these entry points as relevant.

- Use `README.md` for orientation and its Documentation Map for component docs.
- Use `docs/project/01-public-alpha-scope.md` for feature-scope decisions.
- Use `docs/development/01-local-development.md` for setup and local verification.
- Add or amend changelog entries only on an explicit user request. Do not
  update the changelog automatically after completing a task.
- Before writing changelog entries or release summaries, follow the
  [changelog guidance](docs/development/01-local-development.md#changelog). Its
  language rules require short, simple explanations of value to app users.
- For indexer work, use `docs/indexer/README.md` to locate relevant design
  guidance and `docs/planning/01-unified-backlog.md` for planned work.
- Before UI changes, consult the relevant guidance in
  `docs/ui/00-user-perspective-and-language.md` and
  `docs/ui/01-interaction-guidelines.md`.
- Use a skill when the user names it or its specific workflow fits the task.
  Load only relevant supporting resources. Skill guidance must respect the
  user's explicit scope and authorization.
- Add a skill only when a recurring workflow benefits from reusable guidance
  beyond these conditional sections. Keep its trigger precise and its body
  limited to useful constraints, outcomes, and references.

## Domain and contract ownership

- Put business rules and validation in the owning domain model. Expose named
  behavior for business decisions; keep raw persistence/serialization values
  private when callers can use that behavior. Model declared state separately
  from downstream/materialized state when both exist.
- Define semantic contract values once in the owning domain, adapter, extension,
  or config module. This includes vocabulary another module, test, UI, or
  operator must recognize: statuses, events/actions, metrics/log labels,
  routes/parameters, config/query/cache/storage keys, protocol labels, and UI
  state/selector tokens. Export constants when consumers need that vocabulary;
  otherwise expose the owner's behavior. Resolve ownership within the requested
  change before introducing a value.
- This applies across production code, tests, fixtures, scripts, config,
  observability, and documentation defining code contracts. Tests consume the
  same public constants/contracts unless deliberately asserting wire or storage
  serialization at the boundary.
- Keep ordinary fields, properties, method names, variables, and language syntax
  readable. Centralize a field name only when it is shared wire vocabulary and
  doing so clarifies the boundary contract.
- Keep collection-specific values and rules inside their extension. Generic
  modules consume extension-provided data through generic contracts; they must
  not import extension-specific constants or move them into shared/core.
- Load environment configuration through typed config modules. Required runtime
  and test inputs must fail clearly when absent; do not hide missing config with
  defaults or skipped tests.
- Comment non-obvious intent, constraints, and behavior, including public
  contracts and port calls when their purpose needs explanation.

## Backend changes

Apply SOLID and Ports & Adapters consistently to keep business behavior
independent of transport and storage. Preserve domain/use-case ownership and
dependency direction as the implementation evolves:

- Keep responsibilities focused, interfaces narrow, and implementations faithful
  to their contracts. Extend behavior through the owning abstractions while
  keeping business rules in their domain.
- Use cases own business orchestration and depend on domain models and injected
  outbound ports. Their input/output contracts must not expose HTTP, SQL-row,
  SDK, or driver types.
- Inbound adapters map transport input to use-case input, call the use case, and
  map its output to a response. They must not call concrete DB/RPC adapters.
  Keep route registration focused on paths/methods and handler registration.
- Outbound adapters implement core ports and own persistence, RPC, and SDK
  translation. Keep transaction requirements in use-case port contracts.
- Construct and wire concrete adapters and use cases in the composition root.
  Inject only collaborators each consumer needs; keep the business flow linear
  and readable, with helpers for distinct actions.
- Prefer use-case-local outbound ports and adapter-local inbound contracts.
  Share contracts when reuse is established; export only what consumers need.
- Choose classes, functions, and file organization to fit the behavior and
  surrounding code while preserving these boundaries. Add an abstraction only
  for a concrete responsibility or variation.

## UI changes

- Verify the affected journey from entry through action, result, and recovery.
  Review the whole affected rendered surface in reading order, including all
  materially different states at a representative viewport. Automated checks
  alone do not replace rendered inspection. For screenshot reproduction, read
  the image's actual dimensions.
- Use product/task language. Show recognizable names before qualified technical
  IDs. Keep quantities explicit about units and scope, and ratios about their
  denominator; distinguish limits per NFT, offer, transaction, or cumulative.
- Keep expected errors brief and actionable, with the exact recovery action.
  Leave transport/internal detail in logs and do not present an unknown failure
  as a known cause.
- Keep setup, prompts, active states, validation, and errors consistent across
  Admin and Userland. Security-sensitive review must show the canonical identity
  and limits that enforcement receives.
- Default forms, tables, and configuration to compact, fit-to-content widths,
  centered horizontally, with controls in compact left-aligned groups. Use
  full-width layouts or far-right controls only when requested.
- Reuse existing control families for established interactions. For authorized
  new interactions, choose appropriate controls within the existing visual
  system and interaction conventions.
- Use the UI chrome colors owned by `frontend/src/app.css`: `--c-bg`,
  `--c-cyan`, `--c-blue`, `--c-pink`, `--c-sand`, `--c-ice`, `--c-yellow`,
  and `--c-orange`. Do not add raw colors or feature-local palettes. Normal links
  are cyan, hover/focus yellow, and selected/active states orange.
- Do not add unsolicited helper prose, feature explanations, implementation
  notes, or redundant instructions to the UI. Prefer clear labels, units, state,
  and controls. Explanatory copy requires an explicit user request or a concrete
  user decision, safety need, or recovery action that those elements cannot
  communicate. Before handoff, review every added or changed user-facing string
  against the [mandatory UI copy check](docs/ui/00-user-perspective-and-language.md#mandatory-ui-copy-check)
  and remove copy that fails it.
- Keep labels and controls compact. Do not expose placeholder or unimplemented
  capabilities.

## Verification and handoff

- Choose checks for the changed behavior and its risks; complete required
  repository checks. Add tests when they verify meaningful behavior or
  invariants, rather than mirroring implementation or wording.
- Select backend test coverage for the behavior and boundary being changed.
  Examples include isolated domain/use-case tests with test doubles, HTTP
  mapping/error checks through `app.inject()`, and integration tests with real
  adapters.
- Once affected checks and required gates pass, broaden or repeat verification
  only for new changes, failures, or unresolved concerns. Authorization for local
  checks does not extend to unrequested changes to live or shared data.
- Report the result, relevant verification, and remaining gaps concisely.
  Distinguish confirmed evidence from inference and unverified behavior.
