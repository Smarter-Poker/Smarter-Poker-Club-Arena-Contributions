# preflopDecisionIsDeterministic: Authority For The Live Switch

**State: OFF.** Source default OFF (`OPTION_SWITCH_RELEASE_DEFAULT_OFF`, read `=== true`), registered by migration `20261207223001_horse_option_register_preflop_decision_is_deterministic`; switchable `off / shadow / on_shadow / on`. **Evidence MET for PLO5; Evidence NOT MET for PLO4 and NLH (corrected re-grade 2026-12-05, lead-15 ruling of 5:05 PM CST).** Graded once on 2026-12-04 on bars written before the build (lane `plo-lead7-01TLQer8/l14-pfroll/BARS.md`, sha256 efba4c1700a1aae66607ce8b33ad3ab35baec3f2adf83a9bd65175e4e9d376ab), then re-graded once on 2026-12-05 on the same bars, nodes, switch rows and memory. Why the re-grade: the 2026-12-04 replay re-seeded the strategy stream at every node with the raw seeds 1, 7 and 42, whose first draws are 0.00006, 0.00044 and 0.00264, so every roll of the form rand() < p fired in the option-off arm; that instrument defect was fixed by #12701 (one helper, harnessStreamSeed, with a law), and the re-grade seeds every node through it (30 node-mixed seed indices per preflop node, indices 1, 7, 42 postflop). Both grades stay on record (Grades On Record below). PLO5, corrected: every bar passes; the range band B4 holds in every seat cell (largest move HJ VPIP +0.64 +/- 0.19 points); B1 0 differences in 28,000; B5 -5.24 +/- 10.21 bb; B8 0 nondeterministic nodes. PLO4: B4 now passes, but the 3-seat mirror card B6 fails (-10.06 +/- 3.80 bb/100; the league harness seeds once per hand, so it was not re-run). NLH: B4 fails: the 3-bet bluff share rule removes blind 3-bets (big blind -1.2, small blind -1.6 points) and bluff raises in the other seats, and the removed strength jitter adds UTG raises (+1.6 points). Caveats: 67.6 PLO5 decisions a day with a person present go through deterministic share rules that are not prices yet; the 2026-12-04 grade failed B4 in every game because the old replay seeds fired every roll at every node. Game scope: the option CANNOT be confined to PLO5 today: it is not in the omaha game-scope list (`HorseOmahaOptionGameScope`), the runtime settings hold no `horse.omahaGameScope` key for it, and that scope never applies to hold'em; one switch row acts in PLO4, PLO5 and NLH cash alike. So it is not to be switched (watch-only or on) until PLO4 and NLH are MET or the option gains a PLO5-only scope by PR; the database refuses an on write meanwhile (PLO5-only evidence with no scope key it can read). Watch-only bars for PLO5 were written before any live data and are not in the repo: lane `plo-lead7-01TLQer8/l15-regrade/SHADOW-BARS-preflopDecisionIsDeterministic.md`, sha256 45df8d3cf48b514e32d485cf667aeb36f99f57c9652b8313f2bd272e8289ee68.

Built 2026-12-04 by PLO-OWNER lead-14 lane PREFLOPROLL (session 013U37bY) on Dan's order of 2026-12-03 5:49 PM and 6:16 PM CST: "there must NEVER be random coin flips; every decision decided by math". Lane record: `plo-lead7-01TLQer8/l14-pfroll/BUILD.md` (bars `BARS.md`, sha256 efba4c17, written before the build).

## The Defect It Answers

The census of every Horse decision roll (lane ROLLCENSUS, main 652cdc5f) found twenty preflop sites where a draw decides an action or a size: the V7 strength jitter (+/-0.03 on every preflop hand; 3,645 people-present decisions a day), the V38 call/fold coin within 1.5 equity points of the price (PLO5 81 a day, 66 action changes), the PLO 3-bet mix hash (keyed on the player id), the squeeze, 3-bet, 4-bet bluff, trap and limp rolls injected into HorsePreflop as rand(), the VPIP-floor call, and the open, 3-bet, 4-bet and pot-limit raise size draws. Person-present decisions whose action changed between two runs of the same node: PLO5 306 a day (all streets).

Measured cost of the preflop rolls (people-present replay, 1,398 flip nodes in 7 days joined to realised big blinds to the end of the hand): V38 band PLO5 call +15.1 +/- 13.9 (n 208), fold 0 (n 219); V7 jitter and PLO hash PLO5 raise +21.7 +/- 24.4 (n 91), call -1.2 +/- 8.2 (n 266), fold 0 (n 319); NLH squeeze / 3-bet bluff raise -2.2 +/- 4.9 (n 39), call -1.2 +/- 1.6 (n 147), fold 0 (n 25, thin); every other preflop site thin or never changed an action. No action site differs past 2 SE. Sizes: NLH opens above the centre of the drawn band realise -5.4 +/- 2.2 bb against those below (n 472 / 684).

## What It Does

PLO4 / PLO5 cash (high only, one board, no bomb pot) and NLH cash, tables and Lightning, preflop only (HorsePreflopDeterministic.ts):

- the decision is asked in a frame whose strategy stream is seeded by the node (the deciding Horse's own cards and the public state; never a player id), saved and put back, so the Monte Carlo of the preflop prices gives the same number on every run and the live stream is untouched;
- PRICED: the V38 call band calls iff the price is met (gap >= 0); receipt `preflop_deterministic_priced_call_band`;
- UNJITTERED: the V7 strength jitter is 0; `preflop_deterministic_unjittered_strength`;
- SIZE: the pot-limit raise is the pot (the code's own price; the shade was anti-tell only), the NLH open / 3-bet / 4-bet sizes the centre of today's band (card-blind, inside the owner's 2.5-4x band); `preflop_deterministic_size_*`;
- UNPRICED (deterministic, NOT a price): the bluff, trap, limp, VPIP-floor and PLO 3-bet mix sites keep only their own share p: it goes to the top share p of the site's strength band (for the PLO 3-bet mix, of the hand's own elite class, HorsePreflopEliteClassQuantiles.data.ts); `preflop_deterministic_unpriced_*`. Person-present decisions through these sites: PLO5 67.6 a day, PLO4 21.6, NLH 48.9. Pricing them is the next step;
- TIE RULE (fixed): an exact tie takes the branch with the higher measured realised value in that cell, else the equilibrium action; `preflop_deterministic_tie`;
- HorsePreflop's injected rand() is a refusing sentinel (counted; the law requires 0). Per-hand receipt `preflop_deterministic_decided`.
  Not touched: NLH tournament Nash mixes, the legacy ablation route, the persona re-raise hash (option off), every postflop decision.

## What Was Measured (bars written before the build)

- B1 flag-off: see the PR (0 differences in 28,000 required).
- B2 cost: `aPreflopDecisionIsDeterministicIsFast.law.test.ts` ratio 0.94 / 1.05 (limit 3). PASS.
- B3 no postflop change: 0 differences on 23,957 replayed postflop nodes x 3 seeds. PASS.
- B4 range band: FAIL in PLO4, PLO5 and NLH (above).
- B5 realised chips of changed decisions (ON branch minus OFF branch, recorded action): PLO5 +1.99 +/- 6.94 (168.7 changes a day), PLO4 -7.57 +/- 3.87 (20.3 a day; -1.96 SE), NLH +3.04 +/- 3.41 (47.9 a day). PASS (not below 0 by 2 SE).
- B8 determinism: 320 real nodes, 5 seeds, fast and second look: one action and size per node, 0 sentinel draws. PASS (mutation results in the lane record).
- B9 census shrink: every in-scope preflop class-A site routed through the option (source law). PASS.
- B6 harness and B7 league card: see the lane record.

## Diagnostic Note 2026-12-05 (diagnostic, NOT a re-grade; the corrected re-grade that followed is under Grades On Record)

Lead-15 worker LAND15 read why B4 failed, from the existing grade output and one diagnostic run. Nothing was re-graded and no bar was changed. Records: `l14-pfroll/out/b4-attribution.txt`, `out/b5-attribution.txt`, `diag/first-seed-bias.txt`.

- **The measuring tool (most of the B4 gap).** The replay re-seeds the strategy stream at every node with seeds 1, 7 and 42. The first outputs of xorshift32 from those seeds are 0.00006, 0.00044 and 0.00264. So the option-off arm drew a strength jitter of about -0.03, and every `rand() < p` roll fired, at every node: the off arm was tighter and bluffier than the live code. The diagnostic took the same 19,838 first decisions, memory off, and ran the off arm on 30 well-mixed seeds. On - off VPIP falls from +2.38 to +0.43 (PLO5), +2.66 to +0.22 (PLO4) and +4.82 to +0.91 (NLH). PLO5 button falls from +3.89 to +0.49. Fixing the instrument is its own lane (lead-15 INSTR15).
- **The build (real).** NLH blind 3-bets drop 4 points (big blind -4.40, small blind -4.88). The cause is the squeeze / 3-bet bluff site (receipt `preflop_deterministic_unpriced_three_bet_bluff`): the top-of-band share rule gives every hand below the bluff floor a share of 0, so the chart bluffs below it never fire. The bluffs it removed realised -6.70 +/- 5.11 bb against the kept line (1.3 SE: recorded, not relied on).
- **Residual.** The jitter removal leaves NLH UTG +2.8 VPIP / +3.0 PFR even against well-mixed seeds (diagnostic, memory off).
- The size sites (pot-limit raise, NLH band centre) cannot move B4: the replay never feeds a Horse's own size back into a replayed node. B6 PLO4 3-seat (-10.06 +/- 3.80) is one number for the whole option and cannot be split by site from this grade.

## Tests

`aPreflopDecisionIsDeterministic.law.test.ts` (320 real nodes, fast and second look, tables and Lightning, five seeds; the source law over HorsePreflop.ts and HorseLogic.ts; mutation-checked), `aPreflopDecisionIsDeterministicIsFast.law.test.ts`.

## Watch And Rollback

- PLO4 and NLH: not to be switched on (Evidence NOT MET). PLO5: watch-only first, against the pre-written shadow bars, and ON only by the lead through the delivery path; neither is possible until the option can be confined to PLO5 (see Game scope in the status) or PLO4 and NLH are MET.
- If ever trialled: any option receipt outside PLO4/PLO5/NLH cash preflop, any postflop change, any `preflop_deterministic_unpriced_refused_draw`, a VPIP/PFR/3-bet seat cell moving more than 1 point: roll back.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 869; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z; scorer a65e649867c; source placed verdict-only; arm P vs off; replayed 869 of 869
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2697; unjudged 0; set PLO-hand-audit-2026-11-20-to-24; scorer a65e649867c; source placed verdict-only; arm P vs off; replayed 2697 of 2697

The two rows above were written by the scorer (`server/scripts/audited-decision-replay.ts --row`, unedited) on 2026-12-05 by lead-15 worker MET15 (lane `plo-lead7-01TLQer8/l15-met/aud/`): the standing PLO hand-audit sets re-decided at this branch (merged with main a30ab7b0) with the live switch rows of 2026-12-05T23:15Z, off against off plus this option, seeds through harnessStreamSeed. Those sets hold postflop decisions only and the option changes preflop decisions only, so 0 changed is by construction (it agrees with bar B3: no postflop change); the rows record that, and say nothing about the preflop decisions, which the bars above grade.

## Prior anchor

- Baseline: the serving preflop policy itself (its own prices, shares and size bands); no new range.
- Population weight: none read by the option (the tie rule's measured cells only at exact ties).
- Own record: none.
- No unshown cards: the deciding Horse's own cards and the public state only. No identity input (the player-id hash is removed under the option).

## Grades On Record

- 2026-12-04 (lead-14 PREFLOPROLL; bars sha256 efba4c17; replay seeds 1, 7, 42 raw, the stream re-seeded at every node): B1, B2, B3, B5, B7-B10 PASS; B4 FAIL in PLO4, PLO5 and NLH; B6 PLO4 3-seat FAIL (-10.06 +/- 3.80 bb/100). Evidence NOT MET in every game.
- 2026-12-05 (lead-15 REGRADE15; same bars, nodes, rows and memory; seeds through harnessStreamSeed (#12701), 30 node-mixed indices per preflop node; lane record `plo-lead7-01TLQer8/l15-regrade/preflopDecisionIsDeterministic-CORRECTED.md`): B1 0/28,000 PASS; B3 PASS; B4 PLO5 PASS, PLO4 PASS, NLH FAIL; B5 PASS (PLO5 -5.24 +/- 10.21, PLO4 -6.34 +/- 7.54, NLH +3.76 +/- 5.53); B8 PASS on mixed seeds; B2, B9, B10 laws PASS; B6 and B7 carried (league harnesses seed once per hand: unaffected). Evidence MET for PLO5; NOT MET for PLO4 (B6) and NLH (B4).
