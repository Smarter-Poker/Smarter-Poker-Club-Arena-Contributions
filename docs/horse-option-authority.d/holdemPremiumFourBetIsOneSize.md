# holdemPremiumFourBetIsOneSize: Authority For The Live Switch

**State: OFF (ships dark; no switch row). Switchable on/off since 2026-12-05: the owner preflop range hold is lifted for this option by name (see "Owner order and the lift").** **Evidence MET for NLH**: every bar of the lane's grade written before the build passed (lane record `plo-lead7-01TLQer8/l15-find/BARS.md`, sha256 5b372e752ee308c0263da1d850b1bd7e9ef8a620dde6e2e574513995be2dcd5a, graded once), and the repo's audited-decision replay (HVH48-D, NLH cash vs people, opponent memory ON as of each decision, node-mixed seeds) has newly wrong 0 <= fixed 0. Caveats: the audited replay is nearly uninformative for this option (it differs from the base arm at 3 of 2,734 nodes, 2 of them a 4-bet re-sized to the rule-2 size, none a change of action: changed 0); on 14 days of real person-present NLH nodes the option only re-sized 4-bets (1,134 node-seeds, mean -1.84 bb; no 4-bet became a flat), so the realised no-harm bar for a removed 4-bet had nothing to read (n = 0); HVH48-E (tournaments) was not replayed.

Built 2026-12-05 by PLO-OWNER lead-15 worker FIND15 (session 01Gw7aDs); lane record `plo-lead7-01TLQer8/l15-find/BUILD.md`.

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

## What Was Measured (graded once)

- A1 QQ complaint law (hand d4ec1ccd), 200 node-mixed seeds, 6 profiles: option on, no profile takes the path (off: balanced, 26 of 200 streams 4-bet). PASS.
- A2 Phase 3 law (83 real 4-bet-then-fold hands x 5 styles), 200 node-mixed seeds: off 13 hand-style paths, on 0. PASS.
- A3 flag-off: 0 differences in 28,000 (see the PR).
- A4 cost: per-node on/off median 0.98, p99 1.22 (law: measureRelativeCost < 3). PASS.
- A5 no-harm, 14 days of person-present NLH hands where a Horse faced a 3-bet with QQ+/AK (296 hands, 1,636 Horse nodes x 30 seeds): 1,134 node-seeds changed, every one a 4-bet re-sized to the rule-2 size (mean -1.84 bb); 0 to a flat, 0 to a fold, 0 new raises, 0 outside the scope; without the most frequent person 956, same kind. PASS.
- A6 direction: 4-bets get smaller (2.3x instead of 2.2-2.6x x the style's sizing multiplier); at deep spots where only the larger drawn sizes committed, the Horse now flats.
- A7 receipt: law `server/src/engine/aPremiumFourBetIsOneSize.law.test.ts`. PASS.
