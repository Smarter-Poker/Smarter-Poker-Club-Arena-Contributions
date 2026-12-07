---
group: Over-Folding In PLO
options: [omahaPeoplePriorCountsHiddenBets]
guards: [anOmahaPeoplePriorCountsHiddenBets.law.test.ts]
---

### omahaPeoplePriorCountsHiddenBets (A, PR #12237)

- Symptom: of people's called flop and turn bets only 37 to 57% were shown (PLO5 turn heads-up 0.7 pot and over: 329 called, 171 shown, 16 mucked, 47 folded later, 95 won with no showdown). A persistent air barreller who mucks won +1.58 +/- 0.60 bb per line against the Horses (out of position +2.17 +/- 0.84).
- Why: the people cells of #12116 and of the flop cap, and the bettor's own record, were measured on SHOWN bets only; the folded and mucked bets are the weak end and the fit never saw them. Class K2.
- How it got there: a design choice of #12116 (78b0793877d3) and of the flop cap fit (#12184): a non-value share needs the cards, and only shown cards are lawful, so the unshown bets were dropped instead of being counted by their public outcome.
- Fix: the split cells (flop by pot type, turn by the bettor's flop line) count a voluntary give-up or a showdown muck as non-value, never a fold to a raise; his record counts his hidden bets the same way; re-raised pots keep the shown-only cell (correction inside #12237: PLO5 turn re-raised fold 42.0% to 28.5% with 27 added calls already under break-even).
- Guard: `anOmahaPeoplePriorCountsHiddenBets.law.test.ts` (cells, keys, the give-up definition, "a fold facing a raise of his own wager is not a give-up"). Bypass: its own law passed; 9 tests of the options built on it failed (E, the give-up indifference call, the checked-flop line cell, the flop people-priced equity).
- Gap (closed in this change): no test of this option ran the engine's decide. Added to its law: "the hidden-bets prior reaches the engine decision (real turn nodes)": on real heads-up turn decisions facing a person's first bet, the option turns folds into calls and nothing else, and a re-raised pot decides exactly as off (the #12237 correction at concrete nodes).
