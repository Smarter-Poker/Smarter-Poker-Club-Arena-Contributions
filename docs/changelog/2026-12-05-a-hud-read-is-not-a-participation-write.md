# A HUD read is not a participation write (2026-12-05)

Lane: release-custody

## What was wrong

The "Live-table and engine verification" job of Post-Deploy E2E failed on every
push to main from 2026-12-04 (runs 47274283388 to 47421470707). One test:
`production-seat-move-announcement.spec.ts:75`, `expect(writes).toEqual([])`
received `{ transport: 'http', operation: 'POST', path: '/hud/table' }`.

The spectator proofs refuse anything that could seat a player or move a chip,
and read every non-GET to the engine host except `/heartbeat` as that. The
Smarter HUD client (2026-12-03) reads its packets with POST. The table page
asked for `/hud/table`, the proof aborted it and counted it as a refused
participation write.

## What changed

- `tests/e2e/support/engineDoorsThatAreNotParticipation.ts` names the HUD read
  doors once.
- `production-seat-move-announcement.spec.ts` and
  `production-natural-board-reveal.spec.ts` use it. A HUD read is still
  aborted (the controlled browser sends the engine nothing); it is no longer
  counted as participation.
- Law `tests/a-hud-read-is-not-a-participation-write.law.test.ts`: the doors
  equal the routes `routePlayerHud` serves, are matched exactly, and no e2e
  spec spells its own engine exception.

Tests only. No client, engine, database or release-control change.
