---
group: Over-Folding In PLO
options: [omahaReraisedFlopFoldIsRealisedPrice]
guards:
  [
    server/src/engine/anOmahaReraisedFlopFoldIsRealisedPrice.law.test.ts,
    server/src/engine/anOmahaReraisedFlopRealisedPriceIsFast.law.test.ts,
  ]
---

### omahaReraisedFlopFoldIsRealisedPrice (lead-13 FLOP3B, ships dark)

- Symptom: lead-12 AUDITALL ranked the PLO5 re-raised flop fold facing a person's wager as the largest proven live leak: matched calls +45.3 +/- 9.3 bb (n 870), +65.8 +/- 25.6 against people other than the most frequent one (n 72). Two re-pricing builds of those folds (`omahaReraisedFlopFoldIsPriced` v1, v2) over-called (P16).
- Why two re-pricings failed (model error, not sample error): both priced the call with the flop verdict's stated value share and its realization fitted on the Horses' own calls. Where the edge is wide that model is right on average; at the margin it is wrong, and no error term built from the cells' n can see it (v2 kept 428 of 448 changes). The fix had to stop asking the model.
- Correction to the leak's size (why audit-equity bands overstated it): the +45 bb was measured by matching folds and calls in the same audit-equity band. The hand audit prices one street, so a band mixes made hands that realise very differently over three streets. Matched instead by made class (made type x draw x board texture x stack-to-pot band) on the Horses' own realised calls (Nov 18-26), the classes the pressure-cap, V40 and V38 branches fold realise about 0 when called (+1.0 +/- 12.3, +9.1 +/- 12.3, -8.0 +/- 21.0 bb per fold, matched class); the +45 bb is the stronger classes the Horses already call. The proven remainder is narrow: two pair on a flop-paired board at low stack-to-pot, and pair or top pair with a draw. On this data that remainder is one frequent player's: 440 of 442 held-out calls faced him; without him the flipped classes read +2.85 +/- 60.44 bb in sample (n 15).
- Fix: `HorseOmahaReraisedFlopRealisedPrice.ts`, after every flop rule (and after `omahaReraisedFlopFoldIsPriced`): a re-raised flop fold becomes a call only where the class's realised call value (`HorseOmahaReraisedFlopRealisedPrice.data.ts`: chips realised from the call on over the pot after the call, people's wagers only, empirical-Bayes shrunk to the fold paths' level by the measured between-class variance, pooled within-class spread) is above 0 by more than its SE. Deterministic, no model, no identity; PLO5 table only.
- Guard: `server/src/engine/anOmahaReraisedFlopFoldIsRealisedPrice.law.test.ts` "on, real folds become calls through the engine decide, fast and second look, tables and Lightning" and "every change is a fold that becomes a call where the table calls; a fold the table does not call stands" (an always-off gate fails both); "the table is the fitted one" fails if the table is replaced by a blanket call. Cost: `server/src/engine/anOmahaReraisedFlopRealisedPriceIsFast.law.test.ts`.
- Gaps: the fold-rate instrument (RR-FLOP bar part (i) and V1) fails, as it must for any fold -> call change in cells the serving build already folds below break-even; the realised instrument passes on held-out days that are one player's. Evidence per game and reading: `docs/horse-option-authority.d/omahaReraisedFlopFoldIsRealisedPrice.md`.
