---
group: Hold'em
options: [horseSlowplayIsPriced]
guards: [AHorseSlowplayIsPriced.law.test.ts, HorseRunItTwicePriced.test.ts]
---

### horseSlowplayIsPriced (HORSE DECISIONS H4, registered 2026-12-06, ships dark)

- Symptom: in non-Omaha / non-Fixed-Limit flop and turn monster spots on dry boards against 1 or 2 opponents, Horses decided whether to check (slowplay) or bet via an unowned random coin flip (`V2-slowplay`: `fastRandom() < params.slowplayFreq`). In the 2026-12-05 people-only replay (15,465 Hold'em hands with a person), 20 people-only decisions flipped from coin-flip check to priced bet (`+3.13 +/- 0.81 bb` per changed decision, `+62.69 bb` total).
- Why and how it got there: the `V2-slowplay` persona slowplay frequency roll predated EV pricing (census class A-action, K6) and consulted neither fold equity, continuation sharpness, opponent stab frequency behind, nor ICM bubble factor.
- Fix (`server/src/engine/HorseSlowplayPriced.ts`, r2c, registered default OFF via `supabase/migrations/20261206235958_horse_option_register_slowplay_priced.sql` and staged in `OPTION_SHADOW_STAGE` for `nlh_cash`, `nlh_lightning`, `nlh_tournament` flop/turn): pure deterministic `EV(bet)` vs `EV(check)` comparison using measured NLH empirical fold/stab priors (`holdemEmpiricalPriors.ts`), per-opponent continuation sharpness `kappa`, `canStab` dealer-relative behind check (`B = 0` when no opponent can act behind), and `heroBubbleFactor`. Zero `fastRandom()` draw, zero opponent hole cards, zero identity keys; per-hand and acted receipts `horse_slowplay_priced_checked`, `horse_slowplay_priced_bet`.
- Guard: `AHorseSlowplayIsPriced.law.test.ts` (r2c pricing, registration, per-hand receipts, off byte-identity, relative cost `< 2x`) and `HorseRunItTwicePriced.test.ts` (roll-census scanner proves zero draws in the priced module).
- Gaps: Evidence NOT MET pending live shadow watch-only bars and audited-verdict leg; known limitations S2 (continuation sharpness convergence), S3 (measured stab fraction dominated by Horse bets), S4 (mean taken before stack cap), and S6 (single-street model) remain tracked in `docs/horse-option-authority.d/horseSlowplayIsPriced.md`.
