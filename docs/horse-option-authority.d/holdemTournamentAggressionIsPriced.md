# holdemTournamentAggressionIsPriced: Authority For The Live Switch

**State: OFF.** Evidence NOT MET: default OFF (ships dark; read strictly `=== true`; staged in `OPTION_SHADOW_STAGE` for `nlh_tournament` flop/turn/river). Passed pre-registered offline league evaluation (`v57-tournament-aggression-priced`, grade #17) at `+1.053 +/- 0.374 bb/100` (`z = +2.814`), but real-card audited-decision replay is not yet recorded; registered in `supabase/migrations/20261206204502_horse_option_register_nlh_tourn_burls_parity.sql` and removed from `OPTION_SWITCH_REFUSED`.

Owner orders it rests on: 2026-11-17 11:49 America/Chicago (verbatim): "a blanket rule shouldn't be allowed to effect a decision, they must all be done by math, gto, players hand or preceived range of hands as well as the opponents range of hand, equity, EV etc."; and of the same day, the size of a bet may only feed the range and the price. Built by the Horse Switch lane on 2026-11-22, Wave 10.1 (graded HEAD `d61bd7f824efa924f831044c627552cdc6feb30b`).

## What It Does

Single-board 2-card No-Limit Hold'em tournaments, postflop (`server/src/engine/HorseHoldemTournamentAggressionPriced.ts` wired into `HorseLogic.ts`): replaces the four `v57TournamentAggression` blanket / random postflop coin flips (`planBarrel` 0.50 coin flip, `v58_low_spr_stack_off` blanket jam, V7 turn/river barrel continuation coin flips and `initiativeTurn57` turn-cell bypass, and `v58_one_card_low_flush_fold` unconditional fold) with deterministic EV + ICM + bounty-adjusted pricing (`priceHoldemTournamentBarrelPlan`, `priceHoldemTournamentLowSprDecision`, `priceHoldemTournamentBarrelContinue`, `priceHoldemTournamentOneCardFlushCall`). Preflop `tournamentAggression`, `v58MadeHandCellSkip`, cash, Lightning, Omaha, Short Deck, Fixed Limit, Pot Limit, multi-board, bomb pots, and All-In-Or-Fold are untouched.

Zero `Math.random()`, zero `Date.now()`, zero unshown opponent hole cards, zero player-identity keys. Byte-identical when OFF.

## Prior anchor

- Baseline: equilibrium fold/continuation thresholds and ICM survival loss weighting (`computeTournamentIcmLossMult`), with zero random draws.
- Population weight: empirical NLH postflop response priors (`holdemEmpiricalPriors.ts`), shrunk toward equilibrium priors by empirical-Bayes pseudo-counts.
- Own record: each opponent's decayed postflop exploit counters (`foldToBet`, `riverCall`), sized shown-strength bucket (`shownBySize`), and river fold rate shift the calling/folding response continuously.
- No unshown cards: reads only public action history, public tournament/stack state, unmucked showdown strength, and the deciding Horse's own hole cards.

## Grade (2026-11-22, `v57-tournament-aggression-priced`, grade #17)

Evidence: `/Volumes/SmarterWork/agent-work/extreme-capacity/horse-switch-013U37bWhV/grade-runs/v57-tournament-aggression-priced/` (`VERDICT.md`, `verdict.json`, `results.jsonl` sha256 `b29db1eb55a549e1652d5d1d615c945470bb143f7a665e46e8680746bd31ef84`). Pre-registered manifest `grade-manifests/v57-tournament-aggression-priced.manifest.json` (sha256 `fec0e8025239c210cca49731ec5b8694ef0f4babe0ea97470b3629c0f968e69f`) and criteria `grade-manifests/CRITERIA-holdem-tournament-aggression-is-priced.md` (sha256 `d2e788a5ab0be3f4812f3387e3a0c64d17ab867c170d1c6e713f8b93bb67780a`). Harness `scripts/ops/grade-holdem-option.mjs` (schema `holdem-grade-harness/v1`, pinned HEAD `d61bd7f824ef`, offline solver stores, 6,000 pairs per seed, seeds `20261122` to `20261125`).

Arms: A `{ v57TournamentAggression: true, holdemTournamentAggressionIsPriced: true }` vs B `{ v57TournamentAggression: true }`.

- **Verdict: PASS.** All `13` cell exit codes `0`.
- PRIMARY `mtt6_holdem_tournament_aggression_is_priced` (6-max 30bb big-blind-ante MTT): equal-weight pooled **`+1.053 +/- 0.374 bb/100` (`z = +2.814`)**; inverse-variance cross-check `+1.044 +/- 0.373` (`z = +2.798`). Seeds: `+0.592 +/- 0.763`, `+0.785 +/- 0.747`, `+1.061 +/- 0.703`, `+1.772 +/- 0.778`. `1,601` divergent pairs.
- GUARD `mtt6_ft_holdem_tournament_aggression_is_priced` (6-max 25bb final-table ICM MTT): pooled inverse-variance `+0.609 +/- 0.252` (`z = +2.412`), equal-weight `+0.627 +/- 0.253`. Worst guarded cell: seed `20261122`, `-0.057 +/- 0.475` (`z = -0.120`).
- GUARD `mtt_hu_holdem_tournament_aggression_is_priced` (2-max 25bb heads-up MTT): pooled inverse-variance `+2.814 +/- 1.004` (`z = +2.802`), equal-weight `+2.756 +/- 1.008`.
- CONTROL (`a = b = { v57TournamentAggression: true }`, seed `20261122`): `0` parted hands, `0` divergent pairs, `0.000 bb/100` (inert).
- Hard flags: `0` illegal, `0` truncated, `0` brain fallbacks.

## Replay

- Replay: NOT RUN (offline league grade #17 passed at +1.053 +/- 0.374 bb/100; real-card audited-decision replay pending switch-on qualification)

## Receipts

`holdem_tourney_aggro_priced_plan_yes_seen`, `holdem_tourney_aggro_priced_plan_no_seen`, `holdem_tourney_aggro_priced_low_spr_jam_seen`, `holdem_tourney_aggro_priced_low_spr_bet_seen`, `holdem_tourney_aggro_priced_low_spr_check_seen`, `holdem_tourney_aggro_priced_turn_cell_skip_seen`, `holdem_tourney_aggro_priced_barrel_bet_seen`, `holdem_tourney_aggro_priced_barrel_check_seen`, `holdem_tourney_aggro_priced_one_card_flush_fold_seen`, `holdem_tourney_aggro_priced_one_card_flush_call_seen` (registered in `HorseDataLedger.ts`).

## Guards

- `server/src/engine/AHoldemTournamentAggressionIsPriced.law.test.ts`
- `server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts`
- `server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`
- `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`

## Rollback

Switch off via `node scripts/ops/horse-option-switch.mjs set holdemTournamentAggressionIsPriced off --rollback --reason <text> --authority <ref> --changed-by <actor>` (`fn_ca_horse_option_switch_set('holdemTournamentAggressionIsPriced', 'off', '<actor>', '<reason>')`). Off is byte-identical to the base brain; no data migration. Rollback triggers: any `horse_decision_refused_isolated` or `phase15_execution_fallback` row, `recoverableRequestErrors > 0`, or new `horse_error_log` rows tied to its receipts or module.
