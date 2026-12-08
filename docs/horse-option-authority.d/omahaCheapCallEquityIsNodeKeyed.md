# omahaCheapCallEquityIsNodeKeyed: Authority For The Live Switch

**State: LIVE ON since audit #275, 2026-12-08T02:29:58Z.** **Evidence MET for PLO5; Evidence MET for PLO4** (PLO6 never: owner 2026-11-19). Every bar of the lane's grade written before the build passed (lane record `plo-lead7-01TLQer8/l15-find/BARS.md`, sha256 5b372e752ee308c0263da1d850b1bd7e9ef8a620dde6e2e574513995be2dcd5a, graded once). Per game, 14 days of real person-present token-price nodes x 30 node-mixed seeds: PLO5 n = 322 nodes (9,660 node-seeds), judged against the 20x node-keyed reference newly wrong 0 / fixed 2, seed-dependent fold-vs-continue nodes 12 -> 0; PLO4 n = 89 nodes (2,670 node-seeds), newly wrong 0 / fixed 8, seed-dependent 14 -> 1. The repo's audited-decision replay (two PLO hand-audit sets, opponent memory ON as of each decision, node-mixed seeds) has newly wrong 0 <= fixed 0 in every row: PLO5 2,651 audited decisions, PLO4 915. Caveats: the audited replay is nearly uninformative for this option (changed 0 in every set; the option moves only the seed split at 109 of 3,566 nodes, never the majority action); the lane's no-harm judge is the same model's equity at 20x budget, not realised chips per changed node; the cost bar (median 1.65, p99 2.59) and the out-of-scope bar were graded on PLO4 and PLO5 pooled.

Built 2026-12-05 by PLO-OWNER lead-15 worker FIND15 (session 01Gw7aDs); lane record `plo-lead7-01TLQer8/l15-find/BUILD.md`.

## Replay

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 406; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z plo5 (AsOf memory, node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 406 of 406
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2245; unjudged 0; set PLO-hand-audit-2026-11-20-to-24 plo5 (AsOf memory, node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 2245 of 2245
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 463; unjudged 0; set PLO-hand-audit-daily-2026-11-25T230000Z plo4 (AsOf memory, node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 463 of 463
- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 452; unjudged 0; set PLO-hand-audit-2026-11-20-to-24 plo4 (AsOf memory, node-mixed seeds); scorer a65e649867c; source placed verdict-only; arm on vs off; replayed 452 of 452

Run once, 2026-12-05T23:43-23:46Z, checkout 20e48833e2b5 (this branch with the one-size 4-bet branch merged), from `server/`, `EQUITY_GOVERNOR=off`. The two standing PLO hand-audit sets (`plo-postflop/aud-daily` 869 placed decisions, `plo-postflop/aud-first` 2,697) were split by the hand's game into four jobs; for each: `npx tsx scripts/audited-node-option-replay.ts --job <set>-<game>.job.json --switch switch-rows-live-20261205T2315Z.json --history <has_human hand_history public columns, Jul 22 - Dec 1> --arms on=omahaCheapCallEquityIsNodeKeyed --out <replay.jsonl> --seeds 1,7,42` (base arm = the 101 live switch rows read 2026-12-05T23:15Z; opponent memory ON as of each decision on every row; seeds through harnessStreamSeedFor, node-mixed), then `npx tsx scripts/audited-decision-replay.ts --placed <set>-<game>.nodes.jsonl --replay <replay.jsonl> --line on --row on --set "..." --allow-unchanged on`. Unedited scorer lines (`on`): daily plo5 `changed 0 resized 0 | fixed 0 newly wrong 0 | unchanged 406 (bad unchanged 226)`; first plo5 `changed 0 resized 1 | fixed 0 newly wrong 0 | unchanged 2245 (bad unchanged 1247)`; daily plo4 `changed 0 resized 0 | fixed 0 newly wrong 0 | unchanged 463 (bad unchanged 209)`; first plo4 `changed 0 resized 0 | fixed 0 newly wrong 0 | unchanged 452 (bad unchanged 178)` (illegal, refused, errors 0 everywhere). Newly-wrong nodes: none.

## What It Does

PLO4/PLO5 high cash, one ordinary board, no bomb pot, a postflop bet faced at an effective price under 0.15 (the token-call scope of `tokenCallPriceApplies`): the equity estimate the decision prices is drawn from a stream keyed by the node (its public state and the Horse's own cards; `HorseTokenCallNodeKeyedEquity.ts`), bracketed by save/restore of the shared stream, at 3x the variant's sample budget without the adaptive early exit. The same node always gets the same estimate. Without the option the estimate is a 120-220 sample draw on the shared stream whose error (about 0.03) is as large as the margin to the token-price bar, so the same node called in one stream and folded in another. Receipt: `omaha_token_call_equity_node_keyed` (per-hand acted receipt).

## Prior anchor

- Baseline: none is read. The option prices no opponent: it changes only which number the existing rule reads (one rule-2 size instead of a drawn size; a node-keyed estimate instead of a shared-stream draw).
- Population weight: none (no people or Horse population table is read).
- Own record: none.
- No unshown cards: only the deciding Horse's own cards and public table state are read.

## What Was Measured (graded once)

- B1 law, the three derived token spots, 200 node-mixed seeds, 6 profiles: one action per spot and profile, 0 folds (off: plo5 6d Qs 4d 9c Jd folds 16 of 200). PASS.
- B2 out of scope (PLO6, price 0.15 or more, tournaments): identical on and off. PASS.
- B3 flag-off: 0 differences in 28,000 (see the PR).
- B4 cost: per-node on/off median 1.65, p99 2.59 (law: measureRelativeCost < 3). PASS.
- B5 no-harm, 14 days of person-present PLO4/PLO5 token-price nodes (411 nodes x 30 seeds), judged against a 20x-budget node-keyed estimate: on newly wrong 0, fixed 10; without the most frequent person 0 / 8. PASS.
- B6 direction: 408 of 12,330 node-seeds changed (fold->call 76, call->fold 70, raise<->call 244, call<->jam 18); 0 changes at 6,108 out-of-scope nodes and 80 PLO6 nodes. PASS.
- B7 nodes whose fold-or-continue depends on the stream: off 26, on 1. PASS.
- B8 receipt: law `server/src/engine/aCheapCallEquityIsNodeKeyed.law.test.ts`. PASS.
- Live (14 days, read only): 70 recorded token-price folds in scope; 17 of them a 20x estimate calls; those 17 hands realised -180.93 +/- 26.53 bb each (-3,075.7 bb).

## Re-grade On The Live Code (2026-12-08, PLO-OWNER lead-16)

Why: #12873 (`276ce82972c5`, 2026-12-07) changed this option's node seed (v1 to v2 key, adding dealer seat, big blind, all-in and sit-out flags, dead cards and the full action history) and its sample budget (`max(iters, ceil(3*iters/depth))`) after the 2026-12-05 grade above, while the option was going on. A grade on older code does not describe the live option, so it was re-graded once on the code that is live.

How: the same bars (`plo-lead7-01TLQer8/l15-find/BARS.md`, sha256 5b372e752ee308c0263da1d850b1bd7e9ef8a620dde6e2e574513995be2dcd5a), the same harness (`l15-find/diag/__find15/grade.test.ts`) and node extraction, run once on main `8e754ed18220b992aaf5f8d60a9d015f2130877f`, 2026-12-08 17:05-17:08Z. Results: lane record `plo-lead16-01BNteGa/validation/out/an-new/out/gradeB.json` (sha256 9055d453d90ff019ea6b6b334b9c4250cf3871e60e929d46075fcf1d47be44be), compared with the original run in `an-orig`.

| Bar | Result on live code | Verdict |
| --- | --- | --- |
| B1, B2, B8 (off identity, determinism, receipts) | `aCheapCallEquityIsNodeKeyed.law.test.ts` and `HorseTokenCallPriceVariants` 19 of 19 | PASS |
| B4 cost | 1.65x and 2.57x a normal decision, limit 3 | PASS |
| B5 judged decisions | 0 newly wrong, 10 fixed (without the most frequent person: 0 newly wrong, 8 fixed) | PASS |
| B6 scope | 396 changes, 0 outside the documented scope, 0 in PLO6 | PASS |
| B7 stream-dependent nodes | 26 to 1 | PASS |

Verdict: **Evidence MET for PLO5 and PLO4 holds on the live code.** The option stays on.
