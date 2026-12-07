---
group: Over-Folding In PLO
options: [omahaFlopPressureCapIsPriced]
guards: [anOmahaFlopPressureCapIsPriced.law.test.ts]
---

### omahaFlopPressureCapIsPriced

- Symptom: heads-up PLO4 flop facing one bet over 0.8 pot, Horses folded 72.9% where people fold 49.4% (n 144 / 81, z 3.5). 75 of 76 such folds were the reference brain's call-or-fold check (`v38_ev_fold`); the V40 Omaha pressure cap cut the equity in 53.
- Why: `v40_omaha_pressure_cap` is a fixed equity ceiling per made-hand class (one pair or air 0.28, top two 0.34 / 0.50, a set 0.62, minus 0.05 per pressure signal), a number per class, not an equity against the bettor's range. Class K1.
- How it got there: 844341f556af (#2975, 2026-09-04, "V40 Omaha is not hold'em ... pressure cap").
- Fix: the cap is priced on the bettor's range from people's flop bets and his own record (`HorseOmahaFlopPressureCapPriced.ts`, #12184 and follow-ups).
- Guard: `anOmahaFlopPressureCapIsPriced.law.test.ts` section 4 "the audited heads-up flop decisions" (people bets over 0.8 pot are folded less, two audited hands decide as stated) and section 5 (nothing else moves). Bypass: 5 tests fail.
- Gaps: none found.
