# Simulation Baseline Follow-up

This plan captures the 11 November 2026 follow-up to the deterministic simulation
review. The reviewed PR head was `5cb9d178`. The [hosted run](https://github.com/d347h-eth/artgod/actions/runs/42767665781)
passed all fourteen named cases with exact serial replay and complete guest-disk
parity. Both shards passed 510 supporting tests and all eight substrate checks.
The original hosted failure recording was also relocated and replayed with its
original failed property intact. The [closure record](09-simulation-qualification-closure.md)
preserves the prior source and evidence limits.

The demonstrated mixed-RPC snapshot, maintenance proof loss, CI preparation,
recovery-row schema, untouched Seaport status, final HTTP assertions and shared
proof-predicate defects have corrections within their tested scope. The two
provider-disagreement cases and maintenance passed hosted validation. The
additional twelve campaign histories remain open on final source. The previous
26-case cohort, including five failed campaign histories, retains its original
verdicts.

## December baseline review

The [current checks](07-deterministic-system-testing-scenarios.md#passive-orderbook-scenarios)
supersede the earlier acceptance criteria. The 13 December receipts below
pre-date unsigned REST admission, stronger delivery and drain checks,
mutable VVV snapshots and refusal checks. In particular, the earlier weighted
fork could release after a transport timeout. The earlier deep-fork run
stored a replacement header over a conflicting parent. Its success cannot
qualify either of those properties.

### Local verification on 14 December 2026

Executable source `12a15b51` produced `guest-c3sVYQ`. All 83 host SQLite
package files retained identical contents and modification times. The
eight substrate checks passed in `run-dpdGPa`. The first pass of the 18
named cases took 43 minutes with four local workers. **The gate failed.**
Seventeen cases passed. Sync exited with `SIGSEGV` after the initial
checkpoint in `baseline` (`run-ex1Uxy`). Runtime liveness failed and the
four outstanding checks remained unreached. A separate recording on the
same guest (`run-ZLrnyI`) passed all five. This leaves the failure
unattributed. The repeat cannot replace the first result.

All 20 pairs, including the failure, M0 and the repeat, reproduced the
exact serial bytes and complete visible guest disk. Read-only extraction
and `e2fsck -fn` passed on every record disk. The longest individual phase
took 419.088 seconds against the 1,800-second phase limit. The local
receipt `tmp/dst-grill/vm-verification.json` keeps the first attempts and
the separate repeat. This is local evidence for these named inputs only.

- `run-OCERZh` delivered the held A105 validation in 47 ms while providers
  disagreed. `run-3YcqL8` delivered it after rollback in 3,170 ms.
- `run-dgkPAp` restored the verified OpenSea ask after an unsigned sighting,
  switched to a lower VVV buyer cost, then restored OpenSea on VVV withdrawal.
- `run-P7Q4NY` retained minimum block 104 before maintenance, after
  maintenance and at reopen. Proof at 111 settled the demand. The pair took
  631.97 seconds with four listings polls. `run-Va44FC` separately removed
  one expired order and detached its placement.
- `run-DZq5Ws` retained the A108 owner and sale with one recovery record.
  B109 could not extend A108. The independently delivered B110 header had
  its exact B parent hash with no stored predecessor at 109.

## December rebase

The first December rebase integrated `98262c23`. The [current scenario descriptions](07-deterministic-system-testing-scenarios.md#passive-orderbook-scenarios)
cover SQLite price preparation, venue settlement, source hydration, inline
broker work and route selection. The default [CI plan](08-simulation-workbench-execution.md#continuous-integration)
discovers 18 named cases. The extra twelve manual campaign histories remain a
separate decision. The November results below retain their original scope.

The automatic merge combined two approaches to replacing the orders table.
With foreign keys suspended, a retired order could leave a placement pointing
to a missing order and abort recovery. The new two-venue test reproduced this.
The branch now uses main's maintenance implementation. The same fixture
preserves demand and links for surviving orders and detaches retired ones.

### Local verification

Executable source `99efbf0b` produced full guest `guest-UMZnFq`. Its eight
substrate checks passed in `run-cCtAf7` with exact serial replay and complete
disk equality. All 538 supporting checks passed without skips.

On 13 December 2026 all 18 named PR scenarios passed their 105 declared
checks on this guest. Each case used a fresh machine recording and replay.
All pairs passed exact serial and full guest-disk comparison. The local
runner used up to four concurrent guests and took about 41 minutes for the
18 pairs, excluding guest build and preflight. The local receipt at
`tmp/dst-rebase/vm-verification.json` identifies each report and its hashes.
These are local results. Hosted CI and the twelve additional campaign
histories have not run on this source.

- In `run-wBFisx`, twelve real actors bootstrapped the 111K fixture at block
  26,387,162. The displayed ask changed from 1 WETH on OpenSea to 1.0149 ETH
  on VVV and back. The VVV seller amount of 0.995 ETH never substituted for
  buyer cost. The unrelated indexed bid returned 1 WETH gross and 0.99 WETH
  in seller proceeds.
- In `run-S9oA31`, the first validation finished while the second generation
  remained pending on the same order revision, then a distinct proof settled
  it. In `run-yQBI9k`, the held pre-rollback attempt failed without consuming
  the newer signed stream revision. This case still restarts the Reorg worker.
- In `run-aNr5zv`, generation 2 retained its minimum block of 104 before and
  after offline maintenance and at reopen. Proof at block 120 completed it.
  Broker restart `run-zz58ne` and ingest restart `run-zjpeII` both recovered
  the original SQLite change and the retained metadata notification.
- Weighted fork `run-TfZuth` took the retained A105 check path. The distinct
  early-resync case remains open. These executions do not attribute the
  historical native failures.

The initial OpenSea snapshot scheduled a read 900,000 ms later. Binding a
shorter refresh interval did not move that saved deadline. The two-venue
fixture uses genuine revalidation notices to request fresh reads. It verifies
the responses and market cutoffs, without asserting a shorter polling cadence.
Successful bootstrap tasks are reclaimed, so the test checks retained metadata
and the completed step. On reopen the driver witnesses the retained listing
before the next REST poll can replace it. The earlier diagnostic runs retain
their original failure or incomplete status.

## Start Now

These four items were selected on 11 November. Run runtime diagnosis
and engine pinning alongside the new production histories where the inputs and
file ownership allow it.

| Work                                          | Priority and value                                                                                          | Completion evidence                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker crash attribution                      | Highest runtime reliability risk. Historical SIGSEGVs stopped core recovery cases before their assertions.  | Use one preserved, replayable worker crash and its exact saved engine. Obtain a useful fault observation or controlled comparison that supports an attributed correction or a justified profile, or document the exact observation limit. Preserve the historical failures. The two startup crypto exceptions are a separate, lower-priority symptom after the final run passed both affected cases. |
| Complete engine pin                           | Comparable fresh runs and predictable preparation. A saved capsule already pins one recording.              | Choose an immutable complete engine image for both hosted lanes, including its emulator, firmware and userspace dependencies. Document publication and intentional updates. Admit and qualify the selected image with the existing substrate checks and strict replay.                                                                                                                               |
| Positive event height and pending maintenance | Highest application coverage value. Detect lost validation obligations or completion from inadequate proof. | Create a real post-ready event at height H. Observe H in production maker or token work, a lagging attempt that leaves the requirement outstanding, then adequate proof and retirement. Reuse the setup for maintenance once a real pending per-order handoff carries H. Observe retained state across offline maintenance and reopen, followed by production completion.                            |
| Same-chain source race                        | Detect older validation clearing a newer requirement during ordinary ingestion.                             | Hold an old response with a witnessed attempt, admit genuine newer source work on the same chain, then release the old response while holding fresh work. Observe the old attempt's durable outcome and newer pending requirement, then prove completion with adequate fresh evidence.                                                                                                               |

The production worker topology, RPC deadlines, and current validation and
visibility contracts govern these histories. Record actual reached boundaries
and distinguish runtime, setup, assertion and replay outcomes. Reuse the
existing fixture, runtime, capture and report owners.

## Listing history and run reporting

The next rebase integrated `db699ed6`. On `ae54668c` the new guest
`guest-TdCwTt` passed qualification and four focused local VM pairs with
exact serial and disk parity. The source race and two-venue runs checked
post-baseline listings, and both fork variants checked retained listing
history after rollback. The [CI report](08-simulation-workbench-execution.md#continuous-integration)
summarizes a single run. Comparison with a pinned previous run remains open.

## Next Decision

The owner will decide whether to implement or defer the following items after
the current scope is reviewed.

| Work                                            | Value and completion evidence                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exact early resync                              | Exercise the fixed schema at the actual runtime boundary. Stage a supported early rollback, witness a nonempty recovery row with outstanding resync work, then heal and verify convergence. The hosted weighted fork took the retained A105 check path instead.                                                                                                                                                                             |
| Coherent validation fork against persisted sync | Hold persisted A and its revision steady while validation coherently observes B at the same height. Witness the actual commit, heal to A without rollback and observe what is scheduled. Exercise convergence after a real eligible nonterminal source observation and fair head progress. Set expectations for the split and recovery before judging results. Immediate redrive on healing and terminal revival require product decisions. |
| Uninterrupted reorg polling                     | Verify the old result is rejected while the Reorg worker follows its normal polling and the original RPC lifetime. Record the reached rejection boundary. Keep deeper generation, lease and SQL fence claims tied to independent evidence at those boundaries.                                                                                                                                                                              |
| Compact CI comparison                           | Extend the single-run summary with source, engine and phase details. Compare against a pinned previous result and identify profile differences and missing cases.                                                                                                                                                                                                                               |
| Full corpus qualification                       | Freeze the final candidate and execute the named cases and both six-history campaigns. Account for every history and the five previously failed campaign cases. The [original execution criteria](09-simulation-qualification-closure.md#4-final-source-execution-and-ci) govern the qualification claim.                                                                                                                                   |

## Coverage Expansion

Apply the same decision point to these additions. The order below reflects
current workflow risk and opportunities to extend already reached cases.

1. **Marketplace chronology.** Exercise an incomplete REST traversal with
   newer stream input and late duplicates. Test source cancellation of the
   same orphan-filled order through rollback and verify its final visibility.
2. **Durable work under failure.** Observe a real commit/ACK or outbox boundary
   and preserve work across publication loss or restart, then complete deferred
   acquisition. Add bounded per-request RPC outage and failover with actual
   request, retry and provider observations.
3. **Continued operation and collection isolation.** Extend baseline with a
   post-ready business change. Cover full-contract bootstrap discovery followed
   by live mint, burn or transfer. Verify retained orders and progress of a
   second collection during rollback and safe refusal.
4. **Token and protocol variants.** Add an ERC1155 batch rollback, then one
   nonzero-conduit order. Track HTTP activity feed, pagination, history and
   public-cache coverage separately.

The [unified backlog](../planning/01-unified-backlog.md#simulation-qualification)
tracks status. Record current-scope outcomes here with the source, reached
assertions, artifact provenance and any remaining limits before the next owner
decision.

## 11 November Execution

The new histories run through the existing regression discovery and the same
production actors. Local execution used the complete saved engine from
[hosted run 42745082425](https://github.com/d347h-eth/artgod/actions/runs/42745082425).
The archive SHA-256 is
`657631ab72b9a0946f4b3a99bd3b7d36ddb039a287167e06c990e281c176ac86`.
Both substrate pairs passed all eight checks, exact serial replay and complete
disk comparison (`run-sfFRSL` on `ab3dc6fe` and `run-WtXT0p` on `2f552595`).
The final supporting suite passed all 530 tests with zero skips. The initial
parallel build and supporting run overlapped SQLite binding recreation and
reported five missing-binding failures. The sequential run at `2f552595`
passed all 528 tests before the fixture correction added two tests.

| History                | Executed source and artifact | Reached evidence                                                                                                                                                                                                                                                                                        |
| ---------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Same-chain source race | `2f552595`, `run-QXR33k`     | Two real reconcile observations advanced the source-time requirement while the order and chain revision stayed fixed. The older proof completed while generation 2 remained pending and the next response was held. Fresh proof settled that same requirement. All six checks and strict replay passed. |
| Positive event height  | `c1de1a4e`, `run-vSo1Xf`     | Sync acquired the B104 approval. A finished B103 head read left the actual maker requirement and its cursor outstanding. Healing and cache expiry allowed a fresh proof at B109. All six checks and strict replay passed.                                                                               |
| Pending maintenance    | `c1de1a4e`, `run-H3rpnx`     | An isolated maker read created a real pending per-order requirement for B104. The complete stopped row matched before and after maintenance. The same requirement remained pending at reopen and settled with proof at B120. All seven checks and strict replay passed.                                 |

The earlier positive-height recording `run-rHz6mv` reached adequate proof at
B111 and failed the final queue drain. The corresponding native maintenance
control `control-vsYd2u` retained the pending row through maintenance and reopen,
then left a dead-letter envelope for the lagging-head error. The SDK cached the
low head through successive retries. That revision paused Domain after the refusal to
wait for cache expiry. The December follow-up removes that pause. Maker and
token queues use the existing one-second delayed retry with their bounded
attempt count. Height-bound snapshots request fresh heads. The original
failed outcomes remain retained.

### Worker Reliability

The retained `run-hWnwIL` exit was Domain SIGSEGV during the A104 sale, before
the held validation or fork actions. A new Domain SIGSEGV in `run-K4Mn9S` occurred
after the B104 approval and maker enqueue, before the lag refusal and maintenance
cut. Both reproduce with strict replay. The exact-source native maintenance
control reached the later retention boundary with the worker alive. CPU,
kernel, storage and realized timing differ across these profiles. The crash
cause remains open, and the existing CPU and storage controls do not establish
a single-variable correction.

### Engine Activation

The complete archive and its tool bytes passed local load, admission and
substrate qualification. The [published engine loader](08-simulation-workbench-execution.md#consume-a-published-engine)
reuses the repository's pinned release download and the existing capsule
admission. Tests cover provenance, archive bytes and OCI identity before Docker
load. The engine remains unpublished. CI still builds the tool image for
each lane. The rebase changes commit identities. Retain the original build
provenance and reassess the target after maintainer signing before tagging
or activating a release pin.

The local verification receipt is `tmp/start-now-app/verification.json`.
The earlier hosted result and the later decision scope are recorded separately
above.

## Round 2 verification on 14 December 2026

Local guest `guest-N1MYKV` at `cfa60797` built with `tmp/tooling` absent.
The build removed its private scratch and preserved the bytes and modification
times of all 83 host SQLite package files. M0 passed 8/8 checks. The five
requested cases passed 27/27 checks on their first recordings. All six
pairs reproduced exact serial bytes and complete guest disks. Each extracted
record disk passed `e2fsck -fn`. The longest phase took 397.683 seconds.

- `refused-deep-fork` (`run-9csYBq`) delivered ten B110 header responses.
  Headers and coverage stayed at 100–108 with zero checks or facts above 108.
  One ancestor proof remained pending. This corrects the earlier `run-DZq5Ws`
  acceptance of B110 with a missing predecessor.
- `fork` and `weighted-fork` reached revision 1 with no outstanding recovery.
  `multi-venue` restored the verified OpenSea price and passed all five
  selections. `baseline` passed this time. The earlier crash remains unexplained.

All 454 supporting tests ran without skips. The indexer passed 1,583 tests
including smoke with the local simulation RPC. Shared passed 691. Backend
passed 738 of 740. Both failures reproduced at `3fe1c03b`. The image cache
test expects the previous default and the bidding adapter test omits the
nullable price tier filter. The full repository gate remains red.
See `tmp/dst-grill/round2-verification.json` for the local receipt.
