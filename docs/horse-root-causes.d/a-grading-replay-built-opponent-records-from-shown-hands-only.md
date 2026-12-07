---
legacy-id: P6
group: Process Defects
options: []
guards: [server/src/benchmark/MemoryOnRealNodeReplay.test.ts]
kind: process
---

### P6. A grading replay built opponent records from shown hands only, with opponent memory OFF (lead-10 "replay flaw")

- Symptom: the PLO flop c-bet over-fold (+2.69 / +2.30 bb per bet), E's double count and E's re-raised key were invisible with memory off; memory-off grades passed options that over-called with memory on.
- Why: the production engine learns every opponent's public actions (HorseMind, the bet-read learner); a replay that builds records from shown hands, or none, does not reproduce production.
- Guard: the lane grading law (lead-10): every grade includes a memory-ON real-node replay with the production-shaped learner.
- Gap (closed 2026-12-01, second change): the replay is in the repository. `server/src/benchmark/MemoryOnRealNodeReplay.ts` (from `l10-plx/src/replayD.mts`) holds the as-of opponent history, the bet-read learner fed as production feeds it (`productionBetReadHandOf`: every hand; the showdown list built from the players who never folded, a live player not shown listed as mucked) and the replay of a job per arm; `memoryModeOf` refuses a run without both memories unless memory-off is asked for by name, and every output's first line names the mode (`meta.memory`, `meta.betRead`). CLI: `server/scripts/horse-memory-replay.ts` (run from server/ in the checkout under test). Guard: `server/src/benchmark/MemoryOnRealNodeReplay.test.ts`: a give-up with no card shown is learned (a shown-only feed drops it), a live player who did not show is listed as mucked, a day is learned only two days after it, a run without memory is refused unless asked by name, a memory-on run stamps its mode and learns up to each decision, and a decision without its recorded time is refused rather than replayed without memory. The lane precheck runs it.
- Still open: a grade written from a lane script can still choose memory off; the rule that a grade cites a `meta.memory: on` replay line is the lane grading law, not a repository law.
