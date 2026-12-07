---
legacy-id: P19
group: Process Defects
options: []
guards:
  [
    server/src/engine/horseDecision/aRareSpotIsAdmittedToTheShadowStage.test.ts,
    server/src/testing/theServerSuiteAssertsNoTightWallClockBound.law.test.ts,
  ]
kind: process
---

### P19. The shadow stage could not measure a rare spot (aces-fold 0 changed in 3 hours)

- Symptom: `omahaAcesFoldReraisesWhenCommitted` in shadow 11:06-13:40Z Dec 1 read 0 changed of about 539 re-decisions, while a replay of the real commit-zone aces folds changed 3 of 3 (fold to pot re-raise, every seed). Its pre-registered shadow bar could not be measured.
- Why (WIRING, `l12-wiring/BUILD.md`): the stage SAMPLES. A hand with no person dealt in got at most `OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE` (2) staged re-decisions per worker per minute, and a staged pick was dropped whenever a request was waiting. In that window the option logged 1,754 Horse-only skips and 92 backlog skips beside 539 re-decisions: about 74% of its in-scope preflop picks were never re-decided. Its target spot is about 1 in 2,400 preflop picks and mostly Horse-only, so its target spots were among the skipped. The sampler was built (2026-11-20/21) for options that act on common spots, where any sample measures them; no option declared WHERE it can act, so a rare spot had the same small chance as any other pick.
- Fix (RARE-SPOT ADMISSION, `server/src/engine/HorseOptionShadowStage.ts` + `server/src/engine/horseDecision/workerRuntime.ts`, telemetry only): a stage entry may declare `eligible(player, gameState, acted)`, a cheap check run only after the answer ("could this option act here"); the aces pair asks its own rule switched on whether it would change the answered call or fold. An eligible pick is picked ahead of the decision's other options, is admitted ahead of the Horse-only cap and the shared per-minute budget under its own hard ceiling (`OPTION_SHADOW_STAGE_ELIGIBLE_PER_MINUTE` = 6 per worker per minute), and is held across a backlog (at most 2 per worker, 60 s) and re-decided at the next idle moment, from its decision's own frozen read frame when other jobs ran in between. Nothing runs before the answer or while a request waits; the acted-time budget, the scale check and the latency breaker are unchanged. New counters: `option_shadow_<option>_eligible_seen`, `_eligible_held_seen`, `_eligible_redecided_seen`, `_eligible_redecided_from_frame_seen`, `_eligible_changed_seen`, `_eligible_skipped_<reason>_seen` (each `+ _person_seen`), and `option_shadow_<option>_admitted_second_look_<same|moved_<from>_to_<to>|moved_size>_seen` (extends P1: whether the acted second look moved off the fast answer for a pick the stage actually re-decided).
- Guard: `server/src/engine/horseDecision/aRareSpotIsAdmittedToTheShadowStage.test.ts` (13 tests; the three real folds in `server/src/engine/HorseOmahaAcesFoldCommitZone.fixture.json` are admitted with the Horse-only cap spent and with work queued, and counted changed; acted decisions equal the no-row run; the check runs after the answer; no re-decision before the last answer under a backlog; ceiling, overflow, TTL and breaker counted; the check costs under 5% of the decision, held as the quotient of `measureRelativeCost` against the production decision on the same nodes: the first form, two loops each timed once by the real clock, was refused on CI by `server/src/testing/theServerSuiteAssertsNoTightWallClockBound.law.test.ts`). On the code before the fix the admission tests fail (the folds are skipped as horse_only or backlog).
- Gap: a new rare-spot option must declare its own `eligible` check; an option without one keeps the sampled path (not a defect for options on common spots).
