# holdemPremiumFourBetIsOneSize: Authority For The Live Switch

**State: OFF since audit #283, 2026-12-08T17:07:22Z.** **Evidence NOT MET** in either game mode (re-graded per mode on 2026-12-08 on the exact code of this change; bars written and hashed before the grade, `plo-lead16-01BNteGa/holdem-regrade/BARS-REGRADE.md`, sha256 8b851e8de25845b7f9aae1e2e7a67d0afafa68441e8c1e9df5326c964597a801; graded once). NLH cash: too few to judge (79 real in-scope nodes against a minimum of 100; 23 of them changed against a minimum of 30). NLH tournament: the determinism bar fails as written (at 11 of 161 in-scope nodes the Horse still makes more than one size; all 11 are at push/fold depth, where the option does not act) and only 77 nodes are at the depth it acts in. The verdict "met for NLH" of 2026-12-05 is withdrawn: it was one pooled verdict for two modes, tournaments were never replayed against audited decisions, and on 2026-12-07 #12873 changed this option's decision code after the grade (see "What Changed After The Grade"). In source the option is refused in both modes (`server/src/engine/HorseOptionModeEvidence.ts`): with its switch row on it decides exactly as off.

Built 2026-12-05 by PLO-OWNER lead-15 worker FIND15 (session 01Gw7aDs); lane record `plo-lead7-01TLQer8/l15-find/BUILD.md`.

## Mode Evidence (2026-12-08 Re-Grade)

- Mode evidence: NLH cash NOT MET; NLH tournament NOT MET

The line above is machine-read: `anOptionActsOnlyInAModeItsEvidenceIsMetFor.law.test.ts` holds it equal to `HORSE_OPTION_MODE_EVIDENCE.holdemPremiumFourBetIsOneSize`, and `aPremiumFourBetOneSizeStaysInItsGradedScope.law.test.ts` proves on the engine's call site and on `HorseLogic.decide` that the option changes nothing in a mode that is NOT MET.

Grade (one run, 2026-12-08T17:14Z, `plo-lead16-01BNteGa/holdem-regrade/jobA/out/gradeA.json`, sha256 754c0556a4f6b489fcf13ce1c38984090814fd2f3c50e1badeeae197db8c2453 after the people's ids in it were replaced by truncated hashes; the per-node results are unchanged): the original harness (30 node-mixed seeds per node, opponent memory OFF, live hybrid profile), on every recorded Horse preflop decision of the 284 people-present NLH hands of 2026-11-24 17:00Z to 2026-12-08 17:00Z in which a Horse faced a 3-bet holding QQ+ or AK. Graded source: `HorseHoldemPremiumAggression.ts` sha256 d8a68eafabed8da461d5d1efef5fff8205b0eb2eff16b21f9a8198bcf4c0a7ad, with the mode table at MET for both modes during the grade (the only later change is the table, which narrows).

| Bar                                                                    | NLH cash                                              | NLH tournament                                                    |
| ---------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------- |
| Sample                                                                 | 79 hands, 439 preflop nodes, 16 people (top 45.1%)    | 205 hands, 999 preflop nodes, 28 people (top 28.4%)               |
| M0 minimum sample (100 in-scope nodes, 30 changed)                     | 79 in scope, 23 changed: FAIL (too few to judge)      | 161 in scope, 42 changed: pass                                    |
| A5a kind of change (node-seeds changed; disallowed)                    | 390 of 13,170, all raise to raise; 0 disallowed: pass | 743 of 29,970, all raise to raise; 0 disallowed: pass             |
| A5a without the most frequent person                                   | 256, 0 disallowed: pass                               | 568, 0 disallowed: pass                                           |
| A5b removed 4-bets                                                     | 0 (nothing removed): pass                             | 0 (nothing removed): pass                                         |
| A1m determinism (in-scope nodes with more than one action or size, ON) | 0 (OFF control 23): pass                              | 11 (OFF control 41): FAIL                                         |
| A4 cost (ON / OFF per in-scope node)                                   | median 0.98, p99 1.13: pass                           | median 0.98, p99 1.16: pass                                       |
| A9 audited-decision replay of the mode's set                           | not run (the mode had already failed)                 | not run (the mode had already failed; HVH48-E was never replayed) |
| Verdict                                                                | NOT MET                                               | NOT MET                                                           |

- A6 direction, no bar: the re-sized 4-bet is larger in cash (+5.08 +/- 0.12 bb per changed node-seed, n 390) and smaller in tournaments (-3.95 +/- 0.30 bb, n 743). No 4-bet became a flat in either mode. No bar here or on 2026-12-05 measures the value in chips of the re-sized 4-bet.
- The 11 failing tournament nodes: the last raiser's effective stack is 5 to 20 bb at every one. Rule 4a, and with it this option, starts above 20 bb, so the brain's drawn 4-bet size stands there. The bar counted them because it defined "in scope" without the depth; it is recorded as a fail and not re-read. At the 77 tournament nodes deeper than push/fold the option leaves 0 nodes with more than one size (OFF 30), and 77 is below the minimum sample as well.
- Once-for-the-option bars, run with the option acting: A1 (QQ complaint law, 200 node-mixed seeds) pass, A2 (83 real 4-bet-then-fold hands, 200 node-mixed seeds, 0 paths) pass, A7 receipt pass, A3 flag-off 0 differences in 28,000 (see the pull request). They do not make a mode MET by themselves.

## What Changed After The Grade (2026-12-07, #12873) And Where It Went

Commit 276ce82972c5 (#12873) changed `HorseHoldemPremiumAggression.ts` two days after the grade and one day before the switch-on, under this option's name:

1. The depth test of rule 4a (`deepEnough`) read ANY live opponent instead of the last raiser when this option was on. That test gates the whole "raise over a 3-bet or more" block, so hands that are not QQ+/AK changed too: a re-raise over a short 3-bet with a deeper player still live became a flat call, counted under `holdem_no_four_bet_bluff`.
2. A premium all-in over a 3-bet became the 2.3x raise, or a flat call when that size does not commit.
3. Calls made by the module carried an amount when this option was on.

None of the three was in the scope written below or in the bars of 2026-12-05, and none was graded. Since this change they belong to `holdemJamOverThreeBetIsPricedOneSize` (default OFF, off-only under the owner preflop range hold, Evidence NOT MET; `docs/horse-option-authority.d/holdemJamOverThreeBetIsPricedOneSize.md`), with their own receipt `holdem_jam_over_three_bet_priced_one_size`. This option is back to exactly the code path graded on 2026-12-05.

## To Grade It Again

Write and hash the bars first. On a branch, set the mode under test to MET in `HorseOptionModeEvidence.ts` (the option does nothing otherwise), run ONE grade per mode, and record the result here with a `- Graded-Code:` line (`node scripts/ops/horse-option-graded-code.mjs server/src/engine/HorseHoldemPremiumAggression.ts`). Fourteen days of people-present hands hold about 80 in-scope nodes per mode at the depth the option acts in.

## Owner order and the lift

The owner preflop range hold (`HorseOptionSwitch.ts`, PREFLOP_HOLD_SOURCE) held this option off-only from its build. On 2026-12-05 PLO-OWNER lead-15 (session_01Gw7aDs3gSs5zFi5SRKA8Hn) lifted it for this option by name, under the owner's order of 2026-12-03 18:16 America/Chicago, recorded verbatim by PLO-OWNER lead-14 (`plo-lead7-01TLQer8/LEAD14-STATE.md`, sha256 29ebca6b18f02daf74c9a6f06f64e3cbef57d0a12d5089a9bfd1de98beed21b6 read 2026-12-05T23:27:31Z): "you never ask me, you tell me... you are running this, not me", with the owner rule of the same day that there are no coin flips (every decision priced; preflop coin flips are replaced). The lift is recorded in source (`OPTION_SWITCH_PREFLOP_HOLD_LIFTED.holdemPremiumFourBetIsOneSize`, pinned by `HorseOptionSwitchPreflopHoldLift.test.ts`); it makes the switch accept `on` and `off` and turns nothing on. Migration `20261205213034_horse_option_register_holdem_premium_four_bet_is_one_size` registers it switchable (not off-only).

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2734; unjudged 0; set HVH48-D Hold'em cash vs people 48h (AsOf memory, node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 2734 of 3891

Run once, 2026-12-05T23:37Z, checkout 8929e9c3aa9a plus the lift above (the registry refuses an off-only option in an arm), from `server/`, `EQUITY_GOVERNOR=off`:

- `python3 scripts/hvh48-audit-nodes.py --set D --csv <hvh48-audit-01TLQer7J/D/decisions.csv> --work <hvh48-audit-01TLQer7J/D> --out <dir>` (decisions.csv sha256 0e36700096a0906d07a5e1ecd0829c35f1ad6abe423f16543103541899c521f0: 3,891 audited NLH cash decisions, 372 bad, 1,542 ok, 1,977 unjudged; 2,734 replayable)
- `npx tsx scripts/audited-node-option-replay.ts --job D.job.json --switch switch-rows-live-20261205T2315Z.json --history <has_human NLH hand_history public columns, Oct 15 - Nov 27> --arms on=holdemPremiumFourBetIsOneSize --out <replay.jsonl> --seeds 1,7,42` (base arm = the 101 live switch rows read 2026-12-05T23:15Z; opponent memory ON as of each decision, 39,837+ hands learned; seeds through harnessStreamSeedFor, node-mixed)
- `npx tsx scripts/audited-decision-replay.ts --placed D.nodes.jsonl --replay <replay.jsonl> --line on --row on --set "..." --allow-unchanged on`
- Unedited scorer line: `on changed 0 (up 0, down 0) resized 2 illegal 0 refused 0 errors 0 | fixed 0 newly wrong 0 still wrong 0 ok->ok 0 unjudged 0 | unchanged 2734 (bad unchanged 213)`. The two resizes: preflop 4-bets 36 -> 41.4 and 23.8 -> 27.6 (receipt `holdem_premium_four_bet_one_size`). Newly-wrong nodes: none.

## What It Does

NLH, preflop, a premium (QQ+, AK) facing exactly a 3-bet, deeper than push/fold (rule 4a territory of `HorseHoldemPremiumAggression`): the 4-bet is priced by rule 4a and made at the one owner-ruled rule-2 size (2.3x the 3-bet plus one per caller), whichever layer proposed it. If that size commits against every jammer the Horse 4-bets to it; otherwise it flats. Without the option the brain's own 4-bet size is a draw (PF-4bet-size, 2.2-2.6x) and its wish to 4-bet rides the preflop strength jitter (V7-strength-jitter); rule 4a priced the drawn size, so the same node 4-bet or flatted by a coin flip. No draw is read by the option. Receipt: `holdem_premium_four_bet_one_size` (per-hand acted receipt).

## Prior anchor

- Baseline: none is read. The option prices no opponent: it changes only which number the existing rule reads (one rule-2 size instead of a drawn size; a node-keyed estimate instead of a shared-stream draw).
- Population weight: none (no people or Horse population table is read).
- Own record: none.
- No unshown cards: only the deciding Horse's own cards and public table state are read.

## What Was Measured On 2026-12-05 (graded once, on the code before #12873; superseded by the re-grade above)

- A1 QQ complaint law (hand d4ec1ccd), 200 node-mixed seeds, 6 profiles: option on, no profile takes the path (off: balanced, 26 of 200 streams 4-bet). PASS.
- A2 Phase 3 law (83 real 4-bet-then-fold hands x 5 styles), 200 node-mixed seeds: off 13 hand-style paths, on 0. PASS.
- A3 flag-off: 0 differences in 28,000 (see the PR).
- A4 cost: per-node on/off median 0.98, p99 1.22 (law: measureRelativeCost < 3). PASS.
- A5 no-harm, 14 days of person-present NLH hands where a Horse faced a 3-bet with QQ+/AK (296 hands, 1,636 Horse nodes x 30 seeds): 1,134 node-seeds changed, every one a 4-bet re-sized to the rule-2 size (mean -1.84 bb); 0 to a flat, 0 to a fold, 0 new raises, 0 outside the scope; without the most frequent person 956, same kind. PASS.
- A6 direction: 4-bets get smaller (2.3x instead of 2.2-2.6x x the style's sizing multiplier); at deep spots where only the larger drawn sizes committed, the Horse now flats.
- A7 receipt: law `server/src/engine/aPremiumFourBetIsOneSize.law.test.ts`. PASS.
