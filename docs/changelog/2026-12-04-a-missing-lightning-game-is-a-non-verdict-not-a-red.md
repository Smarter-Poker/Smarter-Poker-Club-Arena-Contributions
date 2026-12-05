# 2026-12-04 - A missing Lightning game is a recorded non-verdict, not a red

## What failed

Post-Deploy E2E run 47247083652 (job 144753724867, "Client browser
verification", specs from 63c7977da) failed four tests on "the member lobby
lists a Lightning game":

- `production-freeze-entry-door.spec.ts` lines 152, 187 and 217;
- `production-lightning-lobby-join.spec.ts:31`.

Each waited 45 s for
`[data-testid="lobby-game-row"][data-kind="cash"][data-lightning="on"]:visible, .club-home__games .lt-row[data-kind="cash"][data-lightning="on"]:visible`
and found nothing. The plain lobby readiness wait just before it (any visible
game row) passed in every case.

## Cause, read from source and production rows

Neither selector drift nor a product regression.

- The marker is intact. `LobbyTable.tsx` still renders
  `data-lightning="on"` on both row renderers (the desktop `lt-row` and the
  phone `lobby-game-row`) whenever `entry.game.lightning` is set.
  `lobbyEntries.ts` sets it only while the cluster is in `lightning` mode with
  Join Lightning on offer. Neither file changed in the Streamlined Chrome
  redesign (#12582), and `tests/unit/lobbyRowMarksLiveLightning.test.tsx`
  still passes.
- Production had no Lightning game. #12640 ("a horse-only Lightning pool stands
  down to must-move", Dan's 2026-12-03 Supabase cost order) merged at
  22:11 UTC. The last `lightning_hand` was formed at 2026-12-03 22:14:59 UTC.
  At 04:25 UTC on 2026-12-04, no row in `cash_games` had
  `cluster_mode = 'lightning'`. The two pools that had dealt Lightning all day
  (563279fc NLH 1/2 and 705270cd PLO4 .25/.50) were back in `must_move`.

Since #12640, a Lightning game exists only while a person is in its pool. The
post-deploy account never buys in, so these specs normally find none.

## What changed

- `src/components/lobby/lobbyLightningMarker.ts`: the attribute, its value,
  the phone row test id, the desktop row class and the games container class
  are now one exported definition. `lobbyLightningMarker(entry)` is spread on
  both LobbyTable rows in place of the two inline copies, with identical
  output.
- `tests/e2e/support/lightningLobbyRowProof.ts` (pure) builds the one
  Lightning row selector from those constants and decides what an empty list
  means. `tests/e2e/support/lightningLobbyRows.ts` waits for the rows. If none
  appear, it reads `cash_games` through the service role already set on the
  Lightning step, and compares against the cluster ids from the lobby's own
  `tables` read:
  - **absent**: no game is in `lightning` mode. The test records a non-verdict
    (`support/nonVerdict.ts`: `::warning::UNKNOWN`, job summary paragraph,
    `non-verdict` annotation, attached evidence) and skips;
  - **missed**: the lobby lists a game in Lightning mode and marks no row.
    The test fails with `SELECTOR_MISSED_FIXTURE`;
  - **unproven**: the read failed, the lobby read was not seen, or Lightning
    runs somewhere this lobby does not list. The test fails with
    `FIXTURE_ABSENCE_UNPROVEN`.
- Both specs use the helper, and neither types its own selector any more.
- `scripts/ci/e2e-may-skip-entirely.json` lists both files with the reason
  (4 of the ceiling of 6). The recorded absence skips each test on its own,
  so one missing fixture does not turn the whole client lane into a
  non-verdict. A lane-wide non-verdict would have stopped that certificate
  from closing anything on almost every run, because Lightning is now usually
  absent.
- `tests/a-lightning-lobby-row-is-marked-in-one-place.law.test.tsx` pins the
  marker, both spreads, the selector against a rendered LobbyTable, the
  absence of hand-typed copies in `tests/e2e`, the three verdicts and the two
  ratchet entries.

## Not verified here

Playwright browsers cannot be downloaded in the cloud container, so the
browser specs were reasoned against source and production rows, not run. The
next Post-Deploy E2E run is their proof: with no Lightning game it should show
two NON-VERDICT lines per Lightning spec file and a green client step.
