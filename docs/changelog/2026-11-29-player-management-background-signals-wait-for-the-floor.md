# 2026-11-29 - Player Management: every background signal waits for the floor

Dan, 2026-11-29: Player Management "KEEPS RESETTING" and glitches over and
over; fix it at the root. Dan, 2026-10-25: "STOP AUTO REFRESHING THE PLAYER
MANAGEMENT PAGE. ONCE EVERY 180 SECONDS IS FINE, NOTHING SOONER."

Two fixes shipped earlier the same night (the private-data boundary ignores a
`recheck`, and the wallet channel's rejoin waits for the floor). An audit of
`src/pages/ClubMembersPage.tsx` and its hooks then found eleven more ways a
background event reached the network, cancelled a read or moved the list.
Each was read against the code before it was changed.

## What was wrong, and what changed

| id  | cause (line that produced it)                                                                                                                                                                                                                                                                      | fix                                                                                                                                                                                                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L1  | `BALANCE_UPDATED` with a club and no player called `wallets.refresh(undefined)`, which read every loaded wallet, one `getMemberDetail` each. Claim-backs and marketplace purchases emit exactly that, and the bus relays them from every tab. An empty `userId` (`user?.id \|\| ''`) did the same. | A signal that names a player re-reads that row; a club-wide one asks for the floored structural refresh (one page read). `useRosterWalletUpdates.refresh` now requires an id and reads nothing without one.                                                                                                                 |
| L2  | The record and wallet channel errors set `dataFreshness` to `stale`; only the next page read (up to 180 s away) cleared it, and `stale` outranks every other state, so each tab return put "Live Sync Failed" above the list.                                                                      | A channel error degrades the channel (`recordDegraded` is now state, not a ref read in render), SUBSCRIBED restores `live` at once, and data is stale only when a read failed. A channel interruption is announced only after `REALTIME_INTERRUPTION_NOTICE_MS` (10 s) on screen, so a routine rejoin never moves the list. |
| L3  | `online` re-read at once and bumped every channel's restart key, tearing down healthy channels.                                                                                                                                                                                                    | Re-read at once only a read the offline event cut short, or a directory never verified; otherwise the floored refresh. Only feeds that reported a failure are rebuilt; the aggregate is recomputed from the feeds.                                                                                                          |
| L4  | `useRosterWinLoss` had `members` in its effect deps; every wallet patch republished the array, aborted the win / loss read in flight and resent it, so rows sat on "..." in a busy club (both period instances).                                                                                   | The effect is keyed on the sorted set of financially visible ids (`askKey`). A legacy caller without a revision keeps its array-plus-TTL behaviour.                                                                                                                                                                         |
| L5  | The structural-refresh timer fired while the tab was hidden, so a forgotten tab in a busy club re-read the whole window every 180 s for ever.                                                                                                                                                      | Nothing is scheduled while hidden and a timer that comes due hidden reads nothing; the tab-return handler asks again and the floor has passed, so the owed read lands 1.2 s after return.                                                                                                                                   |
| L6  | A `Date.UTC` midnight timer re-read the window at 6 PM Chicago daily.                                                                                                                                                                                                                              | Removed. The roster page carries no day-bounded figure; Today / Week / Month figures rotate at 12 AM America/Chicago in `useRosterWinLoss` through `useChicagoStatsDay`.                                                                                                                                                    |
| L7  | A failing win / loss read retried every 5 s doubling to 60 s, for ever, hidden or not.                                                                                                                                                                                                             | `WIN_LOSS_MAX_RETRIES` (5) automatic retries, none sent from a hidden tab (it waits for the next visibilitychange). Rows keep "Unavailable" and any verified figure.                                                                                                                                                        |
| L8  | The workspace save effect depended on the raw search, so each keystroke was an account write (`fn_save_page_preferences`).                                                                                                                                                                         | The search is saved as the debounced value; filter, sort and columns still save at once.                                                                                                                                                                                                                                    |
| L9  | A cached open asked `ca_club_live_seats` twice: the seat watch on start, then `loadFirstPage`'s recheck.                                                                                                                                                                                           | `loadFirstPage` rechecks seats only on a re-read of the same window (`preserveWindow`).                                                                                                                                                                                                                                     |
| L10 | `onSelect={() => {}}` was a new function every render, so `memo(MemberRow)` re-rendered every visible row on every page render.                                                                                                                                                                    | A module-level `NO_SELECTION`.                                                                                                                                                                                                                                                                                              |
| L11 | `RosterConnectionStatus` printed the last verified read in UTC.                                                                                                                                                                                                                                    | Printed on the Chicago clock, "Aug 30, 2026 3:15:00 PM Chicago Time".                                                                                                                                                                                                                                                       |

Found while fixing these, same class. "Live Sync Failed" had two more
sources that were not failures: the browser's offline event marked verified
rows and totals stale even when no read was in flight (so the banner stayed
for up to 180 seconds after the network came back), and a return to the page
from the roster cache set the rows stale for the one frame before its first
read started. Now only a read the offline event actually cut short marks
anything stale, and a cache restore stays "loading". Also: when a floored timer came due during
another read, the page re-read the moment that read answered (two full reads
back to back), and reverting a settling search did the same. Both now ask
`scheduleStructuralRefresh`, so the floor is measured from the read that just
ran. The roster is now read directly from exactly three places: Refresh /
Retry Live Sync, the floored timer, and a network return that owes a cut-short
read.

## What pins it

- `tests/player-management-background-signals-wait-for-the-floor.law.test.tsx`
  (law, registered in `docs/laws.d/`): club-wide `BALANCE_UPDATED` makes zero
  member reads and one floored page read; a channel error then SUBSCRIBED
  leaves no "Live Sync Failed" and state `live`, as do a network blip and a
  cached return to the page; a wallet patch does not abort
  an in-flight win / loss read; a network return restarts no healthy channel
  and waits for the floor; hidden tabs read nothing.
- `tests/unit/playerManagementRefreshesAtMostEvery180Seconds.test.ts`: by
  source, every `latestLoadRef.current(` call sits in one of the three allowed
  paths, `loadFirstPage(` runs only from the query effect, every
  `wallets.refresh(` names a player, the timer checks visibility twice, and no
  UTC day timer exists.
- `tests/unit/playerManagementBackgroundRefreshHardening.test.tsx`: L4, L7,
  L8, L9, L10 and L11 one by one.
- Updated in the same commit because they pinned the replaced behaviour:
  `clubRosterReadOwnership` (owed reads wait on the timer; no UTC midnight
  read), `clubRosterResilience` (Chicago timestamps), `simpleClubMembers`
  (interruptions announced after the notice period; the audit-feed case uses a
  membership event instead of a network return; search saved once settled).

Every new case was run against the previous sources and failed there.
