# holdemTournamentAggressionIsPriced: Authority For The Live Switch

**State: OFF.** Evidence NOT MET: default OFF (ships dark at `shadow` cap; read strictly `=== true`). Passed offline league evaluation at `+1.053 ± 0.374 bb/100` (`z = +2.814`), but real-card replay is not yet recorded; registered in `supabase/migrations/20261206204502_horse_option_register_nlh_tourn_burls_parity.sql` and removed from `OPTION_SWITCH_REFUSED`.

## What It Does

Single-board 2-card No-Limit Hold'em tournaments, postflop (`server/src/engine/HorseHoldemTournamentAggressionPriced.ts` wired into `HorseLogic.ts`): replaces the four `v57TournamentAggression` blanket / random postflop coin flips (`planBarrel` 0.50 coin flip, `v58_low_spr_stack_off` blanket jam, V7 turn/river barrel continuation coin flips, and `v58_one_card_low_flush_fold` unconditional fold) with deterministic EV + ICM + bounty-adjusted pricing. Preflop `tournamentAggression`, `v58MadeHandCellSkip`, cash, Lightning, Omaha, Short Deck, Fixed Limit, Pot Limit, multi-board, bomb pots, and All-In-Or-Fold are untouched.

Zero `Math.random()`, zero `Date.now()`, zero unshown opponent hole cards, zero player-identity keys. Byte-identical when OFF.

## Prior anchor

- Baseline: equilibrium fold/continuation thresholds and ICM survival loss weighting (`computeTournamentIcmLossMult`), with zero random draws.
- Population weight: empirical NLH postflop response priors (`holdemEmpiricalPriors.ts`), shrunk toward equilibrium priors by empirical-Bayes pseudo-counts.
- Own record: each opponent's decayed postflop exploit counters (`foldToBet`, `riverCall`), sized shown-strength bucket (`shownBySize`), and river fold rate shift the calling/folding response continuously.
- No unshown cards: reads only public action history, public tournament/stack state, unmucked showdown strength, and the deciding Horse's own hole cards.

## Replay

- Replay: NOT RUN (offline league grade passed at +1.053 +/- 0.374 bb/100; real-card audited-decision replay pending switch-on qualification)

## Guards

- `server/src/engine/AHoldemTournamentAggressionIsPriced.law.test.ts`
- `server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts`
- `server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`
- `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`
