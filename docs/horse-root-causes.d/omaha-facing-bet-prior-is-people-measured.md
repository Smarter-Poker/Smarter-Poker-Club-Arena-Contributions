---
group: Over-Folding In PLO
options: [omahaFacingBetPriorIsPeopleMeasured]
guards: [server/src/engine/anOmahaFacingBetPriorIsPeopleMeasured.law.test.ts]
---

### omahaFacingBetPriorIsPeopleMeasured (PR #12116)

- Symptom: facing a winning regular's turn and river bets the Horses folded 64 to 81% where a pure bluff breaks even at 39 to 54% (daily audit 2026-11-26). 99% of those folds came from one verdict, `omahaFacingBetEv` (`HorseLogic.omahaFacingBetEvRule` to `HorseOmahaFacingBetEv.omahaFacingBetEvVerdict`).
- Why: the bettor's non-value share was the constant `OMAHA_EV_PRIOR_BLUFF`, fitted on 41 to 179 hands of Nov 10 to 15 (turn 0.22 at 0.7 pot and over, river 0.13 to 0.19), then moved by public reads measured against the HORSE mean, a field that almost never bluffs (1 bluff among 148 shown Horse bettors in the audited cell). People's own big heads-up turn bets are 0.39 non-value (n 297). On the river the bettor was modelled as a value region plus a bluff pool; the middle hands were absent. Classes K1, K7.
- How it got there: `OMAHA_EV_PRIOR_BLUFF` and `omahaFacingBetEvVerdict` came in with f4d314ca0b65 (#11020, 2026-11-15, "32 default-off options"), fitted on the pooled field when most hands were Horse against Horse.
- Fix: a people-only measured cell per street and size, weighted toward the balanced share by its n, moved only by his own shown bets (`HorseOmahaFacingBetPeoplePrior.ts`, `omahaPeoplePriorShare`).
- Guard: `server/src/engine/anOmahaFacingBetPriorIsPeopleMeasured.law.test.ts`, "real audited hands (public action and the deciding Horse own cards only)": ten audited decisions are a call with the option on and a fold with it off; "the population is people only"; the source law "no identity input". Bypass: 15 tests fail.
- Gaps: none found.
