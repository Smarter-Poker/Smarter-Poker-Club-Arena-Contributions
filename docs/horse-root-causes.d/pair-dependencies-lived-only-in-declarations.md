---
legacy-id: P9
group: Process Defects
options: []
guards:
  [
    server/src/engine/aPairedOptionActsOnlyWithItsParents.law.test.ts,
    anOmahaTurnFacingBetPriorIsLineSplit.law.test.ts,
    anOmahaHiddenBetsArePricedAsGiveUps.law.test.ts,
    HorseOmahaBluffRollIsPriced.law.test.ts,
    anOmahaAcesFoldReraisesWhenCommitted.law.test.ts,
    tests/unit/horseOptionSwitchCli.test.ts,
    tests/unit/horseOptionPairsMatchTheDatabase.test.ts,
  ]
kind: process
---

### P9. Pair dependencies lived only in declarations

- Symptom: four options were graded only with other options on, and their declarations said "never ON alone", but the engine and the switch allowed each alone: B `omahaTurnFacingBetPriorIsLineSplit` acted heads-up without A (its heads-up bars failed alone), R `omahaRiverBluffRollIsPriced` could act without C (R alone failed its cards), E needed B as well as A, and the aces fold twin needed the call twin.
- Why: a dependency between options was a sentence in an off-repo declaration and an authority file, not a condition in code; nothing read it.
- Fix: WIRING's pairs change (branch `agent/plo-lead12-01BNteGY/wiring`, commit b1e1bb77, lead-12 ruling 2026-12-01): in the engine B needs A, E needs A and B, R needs C, the aces fold twin needs the call twin; the shadow stage passes each child's parents as companions; the switch tool refuses PAIRED_PARENT_NOT_READY and PAIRED_CHILD_STILL_UP. Flag-off with production's rows: 0 differences in 28,000.
- Guard: `server/src/engine/aPairedOptionActsOnlyWithItsParents.law.test.ts` (#12464: the shadow stage re-decides each child with its parents true, so a child's shadow measures the pair; the engine behaviour of each pair is pinned in the child's own law file: `anOmahaTurnFacingBetPriorIsLineSplit.law.test.ts`, `anOmahaHiddenBetsArePricedAsGiveUps.law.test.ts`, `HorseOmahaBluffRollIsPriced.law.test.ts`, `anOmahaAcesFoldReraisesWhenCommitted.law.test.ts`) and the switch tool tests in `tests/unit/horseOptionSwitchCli.test.ts` (`PAIRED_OPTION_PARENTS` in `scripts/ops/horse-option-switch-lib.mjs`: parent before child, child down first). The database set function enforces the same order once migration 20261201194358 (PR #12509) is installed.
- Database (2026-12-01, lead-12 worker CRON, migration `20261201194358_the_horse_option_switch_keeps_paired_options_in_order.sql`): the delivery wrapper (`switch-l8.sh`) calls `fn_ca_horse_option_switch_set` directly and never read the pairs table. Its dry run of R's ON passed preflight with C in shadow, and only the authority file stopped it. The set function now applies the same rule as `checkPairedOptionOrder` for every writer, under one advisory lock (`ca_horse_option_switch:pairs`). A follower goes on/on_shadow only while every leader is on/on_shadow, and shadow only while every leader is shadow or up. A leader goes off only once every follower is off, and shadow only once no follower is on/on_shadow. A rollback of both stays possible: follower first in two calls, or both in one `DO` block, follower first. The pairs live in `public.fn_ca_horse_option_pairs()`. `tests/unit/horseOptionPairsMatchTheDatabase.test.ts` fails the build when that list and `PAIRED_OPTION_PARENTS` differ, when the set function loses the rule or its lock, or when the two rules disagree on any pair and state (4 x 4 x 4 cases, both sides). The install refuses if a live row already breaks the order.
- Gap: a new pair must be written into both lists (the unit test fails the build until it is). A declaration alone still enforces nothing.
