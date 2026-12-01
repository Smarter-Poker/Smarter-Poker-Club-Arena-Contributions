# omahaRaiseFoldIsPeopleMeasured: Authority For The Live Switch

**State: OFF (ships dark).** **Evidence NOT MET for PLO4; Evidence NOT MET for PLO5.** The measured fold leg moves the raise prices toward people's answers, but at the decisions it would open (non-nut turn/river raises, out-of-position draw raises) the price and the realised result of the same raises disagree (below), and the owner rules that forbid those raises stay on and run after it. In the memory-on replay of the live switch rows it changes 3 of the Horse decisions facing a person's wager in 7 days (PLO5 flop call to raise 2 on tables, all-in to pot raise 1 on Lightning). This file does not authorize switching the option on: switches are made only by the lead through the delivery path. Game scope key: `horse.omahaGameScope.omahaRaiseFoldIsPeopleMeasured`.

Built 2026-12-01 by PLO-OWNER lead-12 worker VALUE (session 01BNteGY; scratch `plo-lead7-01TLQer8/l12-value/`, BUILD.md, bars written before any read).

## What It Does

PLO4/PLO5 cash, facing a wager. Every Omaha raise price folds the answerer with PEOPLE's measured fold to a postflop raise for the raise's cell instead of the equilibrium share: the heads-up flop raise price (`HorseOmahaFlopRaisePriced.ts`, X / (P + A + X) before), the turn/river raise price (`HorseOmahaPricedRules.omahaPricedRaise`, 1 - the price the raise lays him before; his own fold-to-raise cell is read against the people figure as it was read against the equilibrium) and the sampled flop/turn raise price (the fold to a bet times a fixed scale before). The people figure (`HorseOmahaPeopleRaiseFold.ts`, table `HorseOmahaPeopleRaiseFold.data.ts`): game | street | heads-up or multiway | pot type (limped, single-raised, 3-bet+) | size of the raise's added chips over the pot raise (under 0.70, 0.70 to 0.85, 0.85 and over, all-in) | the answerer's position to the raiser, each level shrunk toward its parent by 20 pseudo-answers and the root toward the equilibrium share of the raise. Evidence order: his own record (where a price reads one), then people, then the equilibrium anchor. A price only: omahaTurnRiverRaiseNeedsNuts, omahaPricedRaiseNeverMakesNonNutRaise and omahaNoDrawRaiseOutOfPosition still decide after it. Receipts `omaha_raise_fold_people_measured_flop`, `_turn_river`, `_sampled`.

## What Was Measured

People's answers (public actions only; 1,340 first answers of people to postflop raises in people-present PLO4/PLO5 cash hands, Oct 27 to Dec 1 15:00Z; `l12-value/out/p1-tables.md`): heads-up flop 25.5% +/- 1.7 (n 627) against the equilibrium 27.6%; single-raised pots 20.4% (n 289) against 29.5%; 3-bet pots 31.3% (n 310) against 25.8%; heads-up turn 34.5% (n 284) against 25.8%; heads-up river 42.9% (n 91) against 24.3%; each answerer of a multiway raise 48.8% (flop, n 160), 58.0% (turn, n 131), 66.0% (river, n 47) against about 30%. Horse heads-up flop raises against people: zero-equity -45.54 +/- 4.23 bb a raise (n 607, fold-through 26.4%).

The owner-rule questions (memory-on capture of the prices at every real Horse decision facing a person's wager, Nov 24 to Dec 1, `l12-value/out/cap-table.md`; realised raise against call of the Horses, their own cards, Oct 27 to Dec 1, `l12-value/out/p1b-table.md`):

| cell                                                      | price with the people leg: best raise minus best other, bb a decision | price with the equilibrium leg | realised raise minus call, bb                                          |
| --------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------- |
| river heads-up non-nut made, Horse in position            | +17.49 +/- 4.93 (n 182; PLO5 +22.64 +/- 6.29, PLO4 -0.22 +/- 1.43)    | -59.30 +/- 4.78                | -1.50 +/- 27.96 (47 raises / 585 calls, both positions)                |
| river heads-up non-nut made, out of position              | +7.71 +/- 3.28 (n 147)                                                | -47.68 +/- 4.32                | (above)                                                                |
| turn heads-up non-nut made, in position / out of position | +0.53 +/- 1.79 (n 287) / -7.52 +/- 1.97 (n 235)                       | -25.82 / -29.28                | +35.31 +/- 15.97 (129 / 1,026; stronger hands raised inside the class) |
| flop heads-up draw, out of position                       | +15.25 +/- 2.28 (n 189)                                               | +10.91 +/- 1.98                | -31.07 +/- 29.68 (27 / 423)                                            |
| turn heads-up draw, out of position                       | -12.96 +/- 2.51 (n 116)                                               | -32.91 +/- 3.79                | +11.14 +/- 37.26 (16 / 177)                                            |

Read: no cell has the price and the realised result agreeing on a raise; people's 42.9% river fold to a raise was measured against Horse river raises that are nut-only since 2026-11-20, so it may not hold for non-nut raises. Both owner rules stand.

Flag-off: see the pull request (scripts/ops/horse-flag-off-check.sh origin/main HEAD --set full). Law tests: `HorseOmahaPeopleRaiseFold.law.test.ts` (27 real decisions, tables and Lightning, fast and second look; fails when the price ignores the leg), `anOmahaRaiseFoldIsPeopleMeasuredIsFast.law.test.ts`.

## Prior anchor

- Baseline: the equilibrium fold share of each raise (the price's own figure before this option).
- Own record: unchanged; where a price reads his fold-to-raise cell it is shrunk toward the people figure.
- Population weight: people's answers only (no Horse answer enters the table), each cell shrunk toward its parent by 20 pseudo-answers.
- No unshown cards: the table is public actions only.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer fb71286dad8; source placed verdict-only; arm P vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 1; unchanged 2696; unjudged 1; set PLO-hand-audit-2026-11-20-to-24; scorer fb71286dad8; source placed verdict-only; arm P vs off; replayed 2697 of 2697
- Note (2026-12-01): arm P is this option alone on the live switch rows of 2026-12-01 05:3xZ (seeds 1, 7, 42; plo-lead7-01TLQer8/l12-value/aud/rows.rf.txt); resized 1 and 3 raises the verdict-only scorer does not judge. The rows say almost nothing: the option moves prices that the owner rules then bound. In the memory-on real-node replay of the people-present facing-wager decisions of Nov 24 to Dec 1 it changes 3 of 2,903 (PLO5 flop: call to raise 2 on tables, all-in to pot raise 1 on Lightning), judged by realised results only (n too small).
