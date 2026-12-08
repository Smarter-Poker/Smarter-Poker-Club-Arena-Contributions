# holdemJamOverThreeBetIsPricedOneSize: Authority For The Live Switch

**State: OFF** (dark; default OFF in source, read `=== true`; OFF ONLY under the owner preflop range hold, so the switch refuses `on`; no switch row). **Evidence NOT MET**: nothing here was ever graded. This option holds the behaviour that #12873 (276ce82972c5, 2026-12-07) added under the name of holdemPremiumFourBetIsOneSize after that option's grade; it was live under that name from audit #278 (2026-12-08T05:41:53Z) until that switch row was turned off. It is registered so the behaviour has a name, a receipt and a hold, not because it is ready: one of its two arms is a blanket rule.

Built 2026-12-08 by PLO lead-16 worker holdem-regrade (session_01BNteGaom7BMrGxsikVsRt3); lane record `plo-lead16-01BNteGa/holdem-regrade/LOG.md`. Root cause: `docs/horse-root-causes.d/an-option-was-regraded-by-nobody-after-its-code-changed.md`.

## What It Does

NLH preflop, in `HorseHoldemPremiumAggression.ts` (the premium rules `HorseLogic.decide` applies last). Two arms:

1. The depth test of rule 4a reads ANY live opponent. Without the option, the "sized re-raise over a 3-bet or more" block is entered only when the Horse is deeper than push/fold (20 bb effective) against the LAST RAISER. With it, the block is entered when any opponent still in the hand is that deep. So over a short 3-bet (20 bb or less) with a deeper player live: a hand below QQ+/AK that the brain re-raises is made a flat call, and a premium is priced by rule 4a against every jammer.
2. A premium (QQ+, AK) whose brain answer is ALL IN over exactly a 3-bet is made the one rule-2 size (2.3x the 3-bet plus one per caller) when that size is a legal raise short of all in and commits against every jammer, or a flat call when it does not commit.

Calls it makes carry their amount. It reads only public state and the Horse's own cards and draws nothing. Receipt: `holdem_jam_over_three_bet_priced_one_size` (fired for every verdict that exists only because this option is on, and written per decision when the action or amount changed), never `holdem_no_four_bet_bluff` or `holdem_premium_four_bet_one_size`.

## Is Arm 1 A Rule Worth Grading? No: It Is A Blanket Flat

Read from the code, arm 1 for a hand below QQ+/AK is: "if anyone still in the hand has more than 20 bb, never re-raise a 3-bet, call instead". It reads no price, no pot odds, no position, no range and no count of players behind. The spot it newly covers is the isolation re-raise over a short stack's 3-bet or jam: the Horse's re-raise there shuts out the deeper players and plays the short stack heads-up for a known amount. Flatting instead leaves the deeper opener free to re-raise behind the Horse, at a worse price for a hand that wanted to isolate; with JJ, TT or AQs against a 10 bb jam that is the opposite of what the spot asks. The existing rule 4a ("no 4-bet made to fold") was written and measured for 4-bets against a deep 3-bettor who can jam over them; a short all-in 3-bettor cannot. Extending the rule by widening its depth test carries none of that reasoning over.

It is recorded here as a blanket rule (lane method: no blanket rules), left OFF, and no grade is planned for it in this form. A version worth grading would price the isolation re-raise against the flat for the actual stacks.

## How Often It Fired (measured 2026-12-08, no verdict)

Real decisions of 2026-11-24 17:00Z to 2026-12-08 17:00Z, every recorded Horse preflop decision facing a 3-bet or more, replayed through `HorseLogic.decide` with this option alone against all options off (5 node-mixed seeds per decision, opponent memory off, live hybrid profile; `plo-lead16-01BNteGa/holdem-regrade/jobA/out/measure-MH.json` and `measure-MO.json`). "Decisions" below is changed node-seeds divided by 5. People-present is every such hand; Horse-only is a fixed 1-in-20 sample of 153,149 hand rows, so its 14-day figure is the sample times 20.

| Slice                     | Decisions facing a 3-bet or more | Arm 1, hand below QQ+/AK: raise made a call       | Arm 2, premium all-in made the 2.3x raise            |
| ------------------------- | -------------------------------- | ------------------------------------------------- | ---------------------------------------------------- |
| People-present cash       | 2,562 (1,071 hands)              | 0                                                 | 0.8 decisions (2 nodes), 0.31 per 1,000              |
| People-present tournament | 4,812 (2,224 hands)              | 5.0 decisions (5 nodes), 1.04 per 1,000           | 24.6 decisions (28 nodes), 5.11 per 1,000            |
| Horse-only cash           | 4,038 sampled (1,546 hands)      | 0                                                 | 4.6 sampled, about 92 in 14 days, 1.14 per 1,000     |
| Horse-only tournament     | 13,423 sampled (5,785 hands)     | 8.2 sampled, about 164 in 14 days, 0.61 per 1,000 | 86.6 sampled, about 1,732 in 14 days, 6.45 per 1,000 |

- Arm 1 changed only hands below QQ+/AK in this sample, only in tournaments, and every change is a sized re-raise made a flat call. Nodes where the last raiser is at push/fold depth and a deeper opponent is live: people-present cash 22, tournament 396; Horse-only sample cash 3, tournament 1,134.
- Arm 2 changed only premium all-ins, and in this sample every one became the 2.3x raise; none became a flat.
- With holdemPremiumFourBetIsOneSize also on (what production ran on 2026-12-08), a further 22 people-present and 44 sampled Horse-only tournament node-seeds change: premiums re-sized inside the deep-field entry of arm 1.
- The receipt count equals the changed node-seeds in every slice (people-present 4 and 148; Horse-only 23 and 474): every change is attributed.
- What these counts are not: a value. No chips were measured.

## Prior anchor

- Baseline: none is read. Arm 1 reads a stack depth; arm 2 reads rule 4a's fixed jam-call equity table (`fiveBetJamEquity`), which is opponent-blind.
- Population weight: none (no people or Horse population table is read).
- Own record: none.
- No unshown cards: only the deciding Horse's own cards and public table state are read.

## Replay

- Replay: NOT RUN (2026-12-08: no replay of this option on audited decisions is recorded and none is planned in this form; it is off-only under the owner preflop range hold and its first arm is a blanket rule. The counts above are a firing measurement, not a grade.)

## What Would Be Needed To Turn It On

The owner lifting the preflop range hold for it by name; arm 1 replaced by a priced decision; bars written and hashed before a grade; one grade per game mode on the exact code; an audited-decision replay row per mode; a `- Graded-Code:` line. None of these exists.
