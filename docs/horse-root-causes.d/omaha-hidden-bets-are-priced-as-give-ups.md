---
group: Over-Folding In PLO
options: [omahaHiddenBetsArePricedAsGiveUps]
guards: [anOmahaHiddenBetsArePricedAsGiveUps.law.test.ts]
---

### omahaHiddenBetsArePricedAsGiveUps (E, PRs #12259, #12347, #12428)

- Symptom: with A and B on, the heads-up 0.7 to 1.1 pot turn bet after a checked-through flop still folded PLO5 Horses 58% against 48% (+6.36 +/- 1.66 bb per bet, n 634).
- Why (#12259): the turn verdict priced people's hidden bets like any non-value holding at the turn realization, so the one-pair range folded 85 to 90%. Class K2.
- Why (#12347): E's give-up share was added AFTER the whole equity was multiplied by the turn realization, at realization 1; that factor already averages over the bettor's check-downs and give-ups, so the give-up class was granted those rivers twice (over-calls against the bettor who also bet the flop: a value-only bettor gained PLO4 +1.71 +/- 0.58, PLO5 +4.33 +/- 1.20). Class K5.
- Why (#12428): as merged, E keyed a re-raised pot whose flop checked through and priced it with the checked-line cell; the evidence for that key was a replay WITHOUT opponent memory (added calls +9.3 +/- 16.7 bb, n 22), and the production-shaped replay with memory on did not support it. Process P6.
- How it got there: #12259 (9dc33428ad8f) wrote the give-up term after the realization line and added the re-raised key on a memory-off replay.
- Fix: `pWin += g x (bottom.win - other.win) x realization` (f6ba3b40cc5e); re-raised pots never keyed (db3435909547).
- Guard: `anOmahaHiddenBetsArePricedAsGiveUps.law.test.ts` "the give-up class takes the verdict realization, never a second one (bettor who also bet the flop)" (revert of #12347: fails), "never prices a re-raised pot, its flop checked through or not (correction 2026-11-29)", "only ever turns a fold into a call" (bypass: fails).
- Gaps: none for the option. The double count and the re-raised key were found only by a memory-on replay (Process P6).
