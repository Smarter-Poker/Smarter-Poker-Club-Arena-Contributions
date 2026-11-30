# Player Management is not restarted by a tab return (2026-11-29)

Dan: "THE PLYER MANAGEMENT PAGE IS DOING THIS WEIRD THING WHERE IT 'KEEPS
RESETTING' AND LIKE GLITCHING OVER AND OVER... HARD CODE FIX IT AT ITS ROOT
CAUSE".

## What was measured

On production (client 43ea93c0d), with the KINGS CLUB Players page open in
Dan's browser: every time the tab came back into view, `.club-members-page`
was removed and a new one mounted in its place. The list dropped to one busy
row and refilled, and every roster read (`ca_club_members_summary`,
`ca_club_members_page`, both period summaries, presence, live seats) was sent
again at once. Reproduced twice in a row by switching away and back. MAIN and
the app layout stayed; only the page under the club guards was rebuilt.

## The cause

`ProfileAccountSync` (src/hooks/useProfileAccountSync.ts) announces
`GAME_MANAGEMENT_ACCESS_CHANGED { userId }` with no club on every tab return,
every network return and every rejoin of the account channel, because a
signal may have been missed while away. `ClubPrivateDataBoundary`, which
wraps every private club route (`members`, `data`, `agents`, `operations`,
`finance`, `control`), answered by bumping the key of everything under it, so
the page was thrown away and rebuilt: search, scroll position and every card
lost, and Dan's 180-second refresh floor skipped because a new mount reads at
once.

The bus also relays that announcement to every other open Smarter.Poker tab
(MasterBus cross-tab channel). With tables, the hub and the magazine open
beside Player Management, switching between any of them, or any of their
sockets rejoining, restarted the page while it sat on screen: the "over and
over". `AgentDashboardPage` had the same restart on the same signal.

## The fix

- The no-club announcement now carries `recheck: true`
  (`GAME_MANAGEMENT_ACCESS_CHANGED` payload type in src/core/MasterBus.ts).
  A real change from the database (`member_scope_changed` with a club,
  `management_access_changed`) never carries it.
- `ClubPrivateDataBoundary` and `AgentDashboardPage` still clear their private
  caches on a recheck but no longer restart the page for it. The workspace
  still re-verifies the viewer's membership and role on the same signal and
  its guards still close the page if access was lost; the page's own
  automatic reads keep the 180-second floor.
- A real access change still restarts the private page exactly as before.

## Pinned by

`tests/player-management-is-not-restarted-by-a-tab-return.law.test.tsx`
(real MasterBus: three rechecks and a relayed recheck leave the page mounted
with its search; a real club access change restarts it; the carrier marks
every no-club announcement as a recheck; neither restarting listener restarts
on one). Red against the old boundary, green with the fix.
`tests/unit/clubPrivateDataBoundary.test.tsx` and
`tests/unit/ProfileAccountSync.test.tsx` updated to the new contract.
