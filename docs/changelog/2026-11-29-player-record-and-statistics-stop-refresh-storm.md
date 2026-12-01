# The player record and Player Statistics stop refreshing themselves (2026-11-29)

Dan, 2026-11-29: Player Management "KEEPS RESETTING" and glitches over and
over. His standing rule (2026-10-25): "STOP AUTO REFRESHING THE PLAYER
MANAGEMENT PAGE. ONCE EVERY 180 SECONDS IS FINE, NOTHING SOONER." The player
record (`/clubs/:club/members/:user`) and Player Statistics
(`.../statistics`) are part of Player Management.

## What was measured

On production, Dan viewing his own KINGS CLUB record (top of the agent chain,
about 1,000 horses below him), nobody touching the page, the tab hidden:

- the record reloaded itself 23 times in 20 seconds: 52 `ca_club_member_detail`
  calls, plus the upline chain, transaction history, win/loss, downline and a
  `club_members` role read on every cycle;
- Player Statistics ran `ca_club_member_statistics` 59 times in 20 seconds.

## The cause

The database sends `record_changed` on `member-record:<club>:<user>` for the
member and for every agent above them (`fn_publish_member_record_user` walks
the chain), on every hand of the member or anyone below them, and on profile
heartbeats. Each signal, and each channel SUBSCRIBED, read the whole record at
once: a detail read with the range, the downline, the role row, and a revision
bump that made five child cards read again. Player Statistics did the same for
two channels plus focus, online and visibilitychange (a tab return read twice).

The audit of the same pages found the rest of the "glitching":

| Id  | Where                                            | Cause                                                                                                         | Fix                                                                                                |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| R1  | MemberManagementPage                             | every record_changed / SUBSCRIBED ran the full reload                                                         | all automatic triggers go through one floored refresh (180 s, waits while hidden)                  |
| R2  | MemberManagementPage                             | `if (!live() \|\| owner.queued) return;` threw away a finished read whenever another signal had arrived       | a finished read is always applied; signals during it get one follow-up, on the floor               |
| R3  | MemberManagementPage                             | a signal during the first read aborted it, blanked the page and read again (3 to 4 reads before paint)        | the first answer waits, unseen, for a pending access check, then is admitted narrowed by it        |
| R4  | MemberManagementPage                             | the authority check read the all-history totals only to read capabilities                                     | it reads one Chicago day                                                                           |
| R5  | MemberManagementPage                             | identity, role and presence were taken from the first read for ever                                           | a verified read carries identity, role and presence; the note editor still protects unsaved drafts |
| R6  | MemberWatchAtTable                               | every refresh cleared the buttons and cancelled a tap mid "Verifying Access"                                  | a refresh re-reads in place; only a new member or seat cancels a tap                               |
| R7  | MemberManagementPage                             | a failed background role read reset the role to player, removing the Role section and its drafts              | a failed role read keeps the last verified role                                                    |
| R8  | MemberTransactionHistory, MemberCreditWalletRows | a failed background read replaced loaded data with "Could Not Be Loaded"                                      | the last data stays under a stale note with Retry; a definite server answer still withdraws        |
| R9  | MemberManagementPage                             | "Today" was computed once at mount                                                                            | it moves at 12 AM America/Chicago (a hidden tab moves at its next visible moment)                  |
| R10 | PlayerStatisticsPage                             | the same storm on two channels plus focus/online/visibility                                                   | the same floor; a role change, leaving the club or a real access change still re-checks at once    |
| R11 | MemberIntegrityReview, useRequestedPromoRead     | the parent re-read set its snapshot to null and unmounted the review before "Source Review Recorded" rendered | a re-read of the same request keeps its snapshot; the confirmation is also toasted                 |
| R12 | MemberAssignAgent                                | a failed permission or agent-list read hid the control with no retry                                          | a recoverable "Could Not Be Loaded" state with Retry; a refusal still hides it                     |

## The two lanes on the record

- **Automatic (floored):** record_changed, the SUBSCRIBED of all three channels,
  and a `recheck` access announcement call `automaticRefresh.request()`. The
  read runs once, no sooner than 180 seconds after the last read began, never
  while hidden, and never aborts a read in flight.
- **Authority (prompt, cheap):** the viewer's own membership row, CLUB_UPDATED,
  MEMBER_ROLE_CHANGED, AGENT_UPDATED and a real GAME_MANAGEMENT_ACCESS_CHANGED
  run one one-day detail read plus the viewer's role row, coalesced (one in
  flight, one queued), and only ever narrow what is shown.

Explicit actions (a range, Retry, Try Again, a role change, a processed cash
out) still read at once.

## What pins it

- `tests/player-record-automatic-refreshes-wait-for-the-floor.law.test.tsx`
  (law, registered in `docs/laws.d/`): source routing on both pages, and fake
  timer behaviour: 50 signals in 10 seconds read nothing before the floor and
  once after it, a hidden tab reads nothing, a read signalled during is applied.
- `tests/components/playerRecordKeepsItsVerifiedState.test.tsx` (R3, R5, R7, R9),
  `tests/components/sourceReviewConfirmationIsSeen.test.tsx` (R11),
  `tests/unit/flooredRefresh.test.ts`, and new cases in
  `MemberWatchAtTable.test.tsx` (R6), `PlayerAssignAgent.test.tsx` (R12),
  `memberCreditWalletRows.test.tsx` and `memberTransactionHistory.test.tsx` (R8).
- Existing cases that pinned the replaced behaviour were updated in the same
  commit: `playerCommandActionOwnership.test.tsx` (identity is no longer frozen;
  drafts are what is protected; the authority read is one day; the first read is
  held rather than restarted), `playerCommandMetricScope.test.tsx` and
  `players-casino-realism-pages.test.tsx` (they pin what a refresh does with the
  floor set to zero; the law pins when).

## Not in this change

`useRosterWalletUpdates` still answers a single wallet broadcast with an
all-history (`RANGE_OVERALL`) detail read; it is outside this slice.
