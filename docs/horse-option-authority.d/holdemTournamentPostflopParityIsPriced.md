# holdemTournamentPostflopParityIsPriced: Authority For The Live Switch

**State: OFF.** Evidence NOT MET: default OFF (ships dark at `shadow` cap; read strictly `=== true`); offline league grade and real-card replay are pending. Registered in `supabase/migrations/20261206204502_horse_option_register_nlh_tourn_burls_parity.sql`.

## What It Does

Single-board 2-card No-Limit Hold'em tournaments (MTT, PKO, mystery bounty, SNG, Spin, heads-up; never All-In-Or-Fold), postflop (`server/src/engine/HorseHoldemTournamentPostflopParity.ts` wired into `HorseLogic.ts`):

1. **Two-Sided Turn & River Facing-Bet / Raise Pricing (with ICM & PKO)**: prices both `call -> fold` (folding marginal bluff-catchers against honest low-bluff bettors and 100%-value raisers) and `fold -> call` (calling evidenced bluffers), weighting losses by the live (PKO-weighted) ICM bubble factor and adding exact PKO bounty chip overlay when covering an all-in bettor.
2. **Deterministic Recency-Weighted & Lifetime Opponent Reads**: blends decayed recent counters (12-hour timestamp-derived half-life + `z^2` regime-shift acceleration, zero `Date.now()`) with lifetime HUD counts so opponent reads adapt rapidly and never suffer 72-hour amnesia.
3. **PKO / Bounty Style Unblock**: replaces the blanket `!styleBountyContext(trustedTournament)` stand-down on `styleTightPlayerExploit`, `styleBigBetHonesty`, `styleFoldBluff`, `styleValueExtraction`, and `styleValueBettorNotManiac` (which previously stood down on 59% of person-present tournament hands) with bounty-adjusted thresholds (`styleKnockoutCredit` / `holdemTourneyBountyBluffDiscount`).
4. **Wave-2 Parity in NLH Tournaments**: adds per-opponent sizing fold elasticity (`holdemTourneySizingFoldElasticity`), small-bet range protection (`holdemTourneySmallBetRangeProtection`), and seat-relative IP/OOP aggression (`holdemTourneySeatRelativeAdjustment` via `actsAfterPostflop`) to tournament flop/turn/river betting and bluff pricing.

Zero `Math.random()`, zero `Date.now()`, zero unshown opponent hole cards, zero player-identity keys. Byte-identical when OFF.

## Prior anchor

- Baseline: equilibrium bluff ratio `r / (1 + 2r)` and tournament MDF small/big fold anchors (`flop 0.31/0.47`, `turn 0.34/0.49`, `river 0.33/0.49`), with raise-bluff ratio `0.42` and ICM bubble factor `>= 1`.
- Population weight: people-only measured river first-bet 6-region priors (`HorseHoldemFacingBetPeoplePrior`) and tournament first-bet people fold tables (`HorseHoldemTournamentFirstBet`), shrunk toward equilibrium by `k = 8` (bets), `k = 6` (raises), and `k = 20` (elasticity / small-bet bands).
- Own record: each opponent's recency-blended + lifetime public shown-bet honesty, river 6-region record, small/big fold counts, and seat-relative IP aggression stats shift the prior continuously without sample cliffs; unread opponents resolve cleanly to the anchored baseline.
- No unshown cards: every opponent statistic is derived exclusively from public actions and unmucked showdown reveals; only the deciding Horse's own hole cards are read.

## Replay

- Replay: NOT RUN (default OFF dark registration; real-card audited-decision replay waits for offline league grade)

## Guards

- `server/src/engine/aHoldemTournamentParityIsPriced.law.test.ts`
- `server/src/engine/aHoldemTournamentParityIsFast.law.test.ts`
- `docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md`
