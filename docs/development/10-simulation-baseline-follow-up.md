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

## Start Now

These four items are the current implementation scope. Run runtime diagnosis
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

## Next Decision

The owner will decide whether to implement or defer the following items after
the current scope is reviewed.

| Work                                            | Value and completion evidence                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exact early resync                              | Exercise the fixed schema at the actual runtime boundary. Stage a supported early rollback, witness a nonempty recovery row with outstanding resync work, then heal and verify convergence. The hosted weighted fork took the retained A105 check path instead.                                                                                                                                                                             |
| Coherent validation fork against persisted sync | Hold persisted A and its revision steady while validation coherently observes B at the same height. Witness the actual commit, heal to A without rollback and observe what is scheduled. Exercise convergence after a real eligible nonterminal source observation and fair head progress. Set expectations for the split and recovery before judging results. Immediate redrive on healing and terminal revival require product decisions. |
| Uninterrupted reorg polling                     | Verify the old result is rejected while the Reorg worker follows its normal polling and the original RPC lifetime. Record the reached rejection boundary. Keep deeper generation, lease and SQL fence claims tied to independent evidence at those boundaries.                                                                                                                                                                              |
| Compact CI comparison                           | Summarize each declared case with its source, engine, reached phase, assertion and replay results, and artifact. Compare against a pinned previous result and identify profile differences and missing cases.                                                                                                                                                                                                                               |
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
