# A scope change below you never restarts Player Management (2026-12-01)

## What Dan saw

Player Management still "reset" now and then after the tab-return fix: the list emptied and refilled, the search cleared and the scroll jumped to the top.

## Measured

Production, KINGS CLUB, the owner's own Players page on bundle 5bb6ba7, sitting idle: twelve complete rebuilds in 100 seconds (saved workspace, access check, roster page, summary, live seats, presence and period figures each read again). Instrumented: a cross-tab `GAME_MANAGEMENT_ACCESS_CHANGED` arrived at 103.0 s; at 103.3 s the page's search box was a new element. A synthetic tab return changed nothing, so the tab-return fix held.

## Why it broke

`fn_publish_club_member_scope` sends `member_scope_changed` to EVERY upline of a member whose role, status, active flag or agent changed. For an owner that is every join, leave and agent move in the club: 50 in three hours for Dan, most of them Post-Deploy check accounts joining KINGS CLUB as admins. ProfileAccountSync announced each one as an access change of the viewer's own (a club id and no `recheck`), and ClubPrivateDataBoundary answered any such announcement by re-keying everything under it. The same misreading made the cashier statement revoke and reload, the hamburger close and reopen its doors, and the Agent Dashboard rebuild itself. The 2026-11-29 fix had pinned "a club-scoped signal restarts the page" as correct.

## The fix

- ProfileAccountSync marks every announcement as a recheck; a club scope change also carries `members`.
- ClubPrivateDataBoundary keys a private reporting page on the workspace's VERIFIED role, membership status and staff flag. The workspace re-verifies on every access signal and on the viewer's own `club_members` row (PostgresSyncHooks), so a real change still restarts the page and a lost membership or capability still closes it through the guards. Cashier, tables and one player's record keep their drafts, as before.
- The roster re-reads on its 180-second floor for a `members` signal in its club; the player record and Player Statistics check access at once (the player on screen may be the one who moved); the Agent Dashboard re-reads in place.

## Hardened by

- `tests/a-scope-change-below-you-never-restarts-player-management.law.test.tsx`: twenty scope changes through the real account carrier and the real bus keep the page, its search and its mount (fails on the old source); a change of the verified role still restarts it; each listener's handling is pinned.
- `tests/unit/clubPrivateDataBoundary.test.tsx` and `tests/player-management-is-not-restarted-by-a-tab-return.law.test.tsx` now pin "only the verified answer restarts", replacing the rule that encoded this defect.
