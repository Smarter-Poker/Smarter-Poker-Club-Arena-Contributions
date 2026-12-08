---
group: Process Defects
options: []
guards:
  [
    tests/unit/peopleTrafficBand.test.ts,
    server/src/benchmark/MemoryOnRealNodeReplay.test.ts,
    tests/unit/horseOptionReceiptsScoreboard.test.ts,
  ]
kind: process
---

### A grade pooled over one dominant player could not say who it was good against (PLO lead-16 people-tables, adapt-audit build 1)

- Symptom: every live Omaha people table is a one-player table in PLO5 (the top person is 60-77% of each cell in the fit windows; PLO4 21-31%), and in live PLO5 cash 93% of person-hands are that one person. Grades and the receipts scoreboard pooled changed decisions over all people, so a PLO5 "pass" meant "good against him". Lead-15's per-bettor build (peopleCellsArePerBettor, 2026-12-06) could only be graded "without him" by a lane script written for the purpose, and found PLO5 n 10 and PLO4 n 1.
- Why and how: neither the per-hand option receipts nor the replay output said who the decision was against, and nothing defined "the dominant player" mechanically; each lane re-derived "with and without him" by hand, with its own unit and window, or did not split at all.
- Fix: one definition of the opponent's TRAFFIC BAND (`scripts/ops/people-traffic-band-lib.mjs`): a person's rank by contribution to the game's Omaha people fit data (postflop first wagers and first answers to a first wager), top1 / top3 (ranks 2-3) / rest; `horse` for no person, `unbanded` without a band file (never counted as rest). `scripts/ops/people-traffic-bands.mjs` writes the band file of a window from the people export (refused inside the repository: it names people). The memory-on replay (`server/scripts/horse-memory-replay.ts --bands`) writes `opponentBand` and `opponentPeople` on every line whose node was found (`server/src/benchmark/ReplayTrafficBand.ts`: the person who made the last wager on the street, else the highest band among the people still in), and `meta.bands`. The receipts scoreboard (`--bands`) splits every ON option's person receipts by the band of the hand's people (`byBand`, and a table in the report). Measurement only: no decision reads a band.
- Guard: `tests/unit/peopleTrafficBand.test.ts` (contributions, ranks, the file, the refusal inside the repository, parity of the two labellers); `server/src/benchmark/MemoryOnRealNodeReplay.test.ts` (every replayed line carries the band; `unbanded` without a file); `tests/unit/horseOptionReceiptsScoreboard.test.ts` (each receipt is in exactly one band; the bands sum to the person decisions). Each was run failing with its line of the fix removed (2026-12-08).
- Gap (open): the per-hand receipt row names no seat, so in a hand with two or more people the scoreboard's band is the highest of them, not the decision's own opponent; the replay's band is per decision.
