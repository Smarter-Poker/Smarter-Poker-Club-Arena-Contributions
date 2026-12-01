# Agent and Club Data pages refresh quietly (2026-11-29)

Dan reported Player Management "KEEPS RESETTING" and ordered every bug of that
family found, fixed at the root and pinned. Five operator pages had it. Each
was re-read against main `e464c9788` before it was changed.

## What was measured

| Page                                     | Trigger                                                               | What the operator saw                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent Network (`SuperAgentDashboard`)    | tab return, every BALANCE_UPDATED, every club_members row in the club | "Reading Your Agent Network" over the whole page; the Credit widget remounted (and was re-keyed a second time because `canReview` was reset to false at the start of every read), so a credit request being typed was lost                                                                                             |
| Agent Team (`AgentDashboardPage`)        | every BALANCE_UPDATED (unfiltered), tab return, cashout_requests rows | the same loader; Load More commission and transaction pages collapsed to page one                                                                                                                                                                                                                                      |
| Agent Management (`AgentManagementPage`) | any member's chip_balance row, BALANCE_UPDATED, CLUB_UPDATED          | "Reading The Agent Network"; the Transfer / Commission / Invite dialogs unmounted mid-entry and came back empty; a failed reload replaced the page with an error; every card faded out and back in on each reload                                                                                                      |
| Club Data (`ClubDataPage`)               | the 60 s poll (also while hidden), every club_members row             | ledger, players and union statement re-read about every 5 s in a busy club, and every cached view wiped each time                                                                                                                                                                                                      |
| Club Dashboard (`ClubDashboard`)         | every club_members row                                                | the five-read load ran at once for every row, a row during a load queued another, so a busy club re-read back to back for ever, visible or hidden; the bus debounce restarted on every HAND_COMPLETED and never fired, and its club filter read `event.clubId` instead of `event.payload.clubId`, so it never filtered |

A club runs ~1000 horses, and every buy-in and cash-out writes
`club_members.chip_balance`, so these signals are constant.

## The cause, and the fix

- The page-level loading flag was raised by every reload. It is now raised by
  the first read only; background reads keep the verified page on screen and,
  when they fail, keep it and say so ("Could Not Refresh. Showing The Last
  Verified Figures/Roster.", or on the dashboard's freshness line).
- Every background signal now asks one coalescer (`useCoalescedRefresh`, the
  rule ClubHomePage already uses for the same feed): at most one read per floor,
  the first signal after a quiet floor at once, nothing while the tab is hidden,
  one read on return. Floors: 30 s for the agent pages and the dashboard (the
  ClubHomePage club_members floor), 60 s for Club Data (its stated refresh,
  shared by the poll, realtime, bus and tab return). A completed action
  elsewhere (a send, cashout, agent or credit change) reads at once while the
  page is in view.
- Loaders run one at a time with one read queued behind (Agent Network used to
  drop the signal; Agent Management used to let a newer read discard an older
  one's answer).
- `useVisibilityRefresh` is declared before the coalescer so a tab return costs
  one read (`tests/unit/aTabReturnCostsOneQuietRead.test.tsx`).
- Agent Network ignores member rows that are not the agent's own, a downline
  player's or a sub-agent's, and no longer resets review authority mid-read.
- Agent Team re-reads the window Load More has reached (plus one row to tell
  whether more exist), and keeps listing verified cashout rows with their
  actions held while a re-read is out instead of flashing "Could Not Be
  Verified".
- Agent Management keys the card stagger on who is listed, and treats a 42501
  on a background read as a revocation, as its other readers do.
- Club Data: no cache wipe on events (the 2-minute caches expire on their own),
  a queued refresh is never re-armed by a later row, the statement re-reads with
  the ledger on return instead of on every return.
- `CreditRequestWidget` re-reads after CREDIT_UPDATED without swapping the open
  form for "Loading Credit Requests...".
- Dead joins removed: `chip_transactions` (Agent Network, Agent Team), `tables`
  and `tournaments` (Club Data, Club Dashboard). All three left the realtime
  publication in `20260919141903`; the joins answered SUBSCRIBED and delivered
  nothing, and Club Data counted two of them as live feeds ("4 / 4"; now "2 / 2").

## What pins it

- `tests/a-background-refresh-never-blanks-an-operator-page.law.test.tsx`
  (registry `docs/laws.d/a-background-refresh-never-blanks-an-operator-page.md`):
  by behaviour, for each page, a typed draft / open dialog / loaded pages stay
  through the background signals, failures keep the page, streams are floored,
  hidden tabs read nothing and read once on return; and no page listens on an
  unpublished table. 18 of its 19 cases fail on the old code.
- Updated in the same change because they pinned the replaced mechanism:
  `tests/club-data-query-performance-contract.test.ts` (the 5 s ceiling is now
  the never-re-armed floored schedule), `tests/components/club-data-page-renders.test.tsx`,
  `tests/components/club-data-rake-refresh.test.tsx`,
  `tests/components/simple-club-data-page.test.tsx` (two feeds, the 60 s floor),
  and `tests/a-stale-read-never-lands.law.test.ts`, whose count of one call
  shape is now a check that every `setAgents(data)` in the file is fenced.
