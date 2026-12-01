# A Parked Source Is Moved By The Sweep That Holds The Manager (2026-12-01)

Incident 5dce66d5 (`fn_ca_hand_gap_watch`, CRITICAL). Continues the hand-gap programme of incident 1e532243 (#12180, #12224, #12236, #12298, #12318, #12407).

## What Was Wrong

19:10-19:40 UTC: tournament hands whose next hand followed a balance seat move ran `after_seat_move_unintended_p95_ms` of 977 to 10,203 ms, while `neither_unintended_p95_ms` stayed at 4-16 ms and cash was healthy. Almost every slow gap was Midday Free Buy `0e8805aa` (60 tables, 2,099 hands and roughly one bust per second in the window). The slow gaps were on the move SOURCE: its next hand started about 650 ms after its move receipt, and the receipt landed 8-18 s after its previous hand ended.

Engine logs and Prometheus for 19:05-19:45 (70 parked sources, 59 waited over 1 s):

- `poker_tournament_gap_balance_parked_oldest_ms` peaked at 9.2 s (5-minute max), and elimination sweep p95 sat at the 5 s top bucket (0.85 s at 19:05).
- Parked to planned was the bulk of the wait (mean 4.3 s for sources that waited over 2 s). `83a0e3ad` parked at 19:31:13.75 and was planned and moved at 19:31:26.8, while the sweep recorded 13 busts (`eliminatePlayer` averaged 1.4 s in the window).
- Planned to moved was the rest (mean 1.2 s). Sources were moved strictly one after another: at 19:22:20 three parked sources were planned together, and their moves were certified at 19:22:24.1, 19:22:26.6 and 19:22:27.8, so `ff072565` sat 13.5 s.

## Why It Broke

A parked source asks for its move through `drainBoundaryBalance`, which never runs beside a sweep (`isProcessingEliminations`), and the sweep yielded to a parked source only after `balanceStage` (#12298). On a small field a sweep is short and rare, so the wait was hidden. On a 60-table field busting every second a sweep is nearly always in flight and lasts 5 s or more, and its bust stage records up to 20 busts at about 1.4 s each, so the parked table waited for all of it.

Nothing caught it sooner because every earlier law drove the boundary drain with no sweep in flight. The grader split (`after_seat_move_*`) showed the same tail on smaller fields all day (1-3 s), below the paging threshold.

## The Change

**`server/src/tournament/TournamentManagerEliminations.ts`:** the sweep calls `serveParkedBoundaryBalanceWithinSweep()` at the top of the bust, finish, final-deal and add-on stages, and between two busts of one recorded batch.

**`server/src/tournament/TournamentManager.ts`:** `serveParkedBoundaryBalanceWithinSweep()` runs the existing `balanceParkedGapSources()` (same board, same planner, same atomic door) when a fenced source is already parked. The sweep already owns the manager, so no second planner runs beside it. With nothing parked it does nothing. The work budget keeps its vote outside the bust batch: an expired budget leaves the source parked, and the drain serves it when the sweep yields, as before. A thrown move is reported and redriven without ending the sweep.

Unchanged: owed beats, the 1,500 ms rest, the grader and its 250 ms budget, the atomic move door and every refusal path, and the one-source-at-a-time move order.

## Hardening

`server/src/tournament/aParkedSourceIsMovedInsideTheSweep.law.test.ts` (6 cases; 5 fail on the old code, and the sixth pins the budget rule both before and after):

- A source parked during a sweep is moved at the sweep's next yield point, and the drain afterwards has nothing left to move.
- With nothing parked, the hook reads nothing.
- An expired budget keeps the park instead of releasing the table unbalanced.
- A failed move is redriven.
- `runEliminationSweep` calls the hook before the final-deal and add-on stages and before `checkTableBalance`. A source contract pins the call between busts and at the top of every pre-balance stage.

## Considered And Left Out

Moving several parked sources at once (sources whose tables are disjoint) would cut the rest of the wait (planned to moved, mean 1.2 s, worst 7.75 s for the third of three sources). It was built and tested, then withdrawn: `TournamentMoveManagerBoundary.test.ts` pins that no later source is claimed while an earlier source's move outcome is unknown, and this incident does not change that safety rule. Serving sources as each one parks, instead of after the sweep, also means fewer sources wait together in one pass.

## Verification Plan

Live proof after the engine release that contains this change: `public.ca_hand_gap_watch_history` tournament rows with `after_seat_move_unintended_p95_ms` within budget on a 40+ table field, `poker_tournament_gap_balance_parked_oldest_ms` 5-minute max under 1 s during bust-heavy play, and engine logs showing "Balanced at the hand boundary" inside the sweep instead of after it.
