# Background events never tear down club pages (2026-11-29)

Dan, the same evening: the Player Management page "KEEPS RESETTING" and
glitches over and over; find every bug of that family, fix it at the root,
harden it and test it. This change is the shared-layer slice of that work:
the identity, realtime and access signals every club page sits on.

## What was measured

- `@supabase/auth-js` 2.90.1 announces `SIGNED_IN` for the stored session on
  every hidden-to-visible switch (`GoTrueClient._recoverAndRefresh`, its
  final branch) and relays it over its BroadcastChannel to every open tab.
- `IdentityDNA` treated each one as a fresh sign-in: `AUTH_STATE_CHANGED`
  again (the bus then resets the union store and re-reads memberships and
  wallets), the login achievement RPC, and a re-hydrated user record.
  `TOKEN_REFRESHED` announced `AUTH_STATE_CHANGED` hourly as well.
- `useMasterBusBroadcastChannel` tore down and rebound every private record
  channel on each `AUTH_STATE_CHANGED`, so every page's live channel went
  live, Connecting, live on each tab return.
- `PostgresSyncHooks` cleared its club_members baseline on every `SUBSCRIBED`
  (every tab return rejoins the channel) and on every reconnect, so the next
  ordinary write to the viewer's row, a buy-in moving `chip_balance`, went out
  as `CLUB_UPDATED`: every open tab re-verified the club, the cashier
  statement revoked itself and the operations figures re-read.
- `ClubWorkspaceProvider`: a background re-check that failed after its
  retries cleared the club and set `status: 'error'`; every guard unmounts its
  page on that. Overlapping reads had no ordering.
- `ArenaAccessBoundary` kept a verified page only for timeout and connection
  failures; an edge 502/504 HTML page or an unreadable answer replaced it with
  "Access Not Verified".
- Every `GAME_MANAGEMENT_ACCESS_CHANGED` recheck (tab return, network return,
  rejoin, relayed to every tab): blanked the Club Operations readings
  (`invalidateScope`), revoked the cashier statement and cancelled a download
  being prepared on the server, sent Table Management's five board reads past
  its rate limit and visibility gate, and cleared the menu and rail doors
  before re-reading them.
- `TransactionHistoryPage` re-keyed the statement on every tab return and on
  the `BALANCE_UPDATED` every rejoin sent, dropping Load More pages and scroll.

## What `club_identity_changed` means (read from supabase/migrations)

The clubs trigger (`fn_emit_management_content_event`, 20260906144315) writes
it for a tagline, lobby message or description edit as a SCOPE event with no
recipient, payload `{operation: 'update'}`; it never reaches the recipient
filter in PostgresSyncHooks, and `useGameManagementRealtime` already turns it
into `CLUB_UPDATED` alone. Only a retirement addresses each member by
recipient (20261002152925, 20261031184340), payload
`{operation: 'retire', lifecycle_status: 'retired'}`. So the recipient path
keeps removing the club for a retirement (and for an event with no payload
detail, the current contract), and a presentation edit, if one is ever
addressed there, is `CLUB_UPDATED` only.

## The fixes

- `IdentityDNA`: a `SIGNED_IN` or `TOKEN_REFRESHED` for the account this tab
  already holds (status and user store agree) announces nothing and records
  no login. `SIGNED_IN` only refreshes the status and makes sure the sync
  channel exists (`init` is a no-op while it is live). `TOKEN_REFRESHED` keeps
  its deliberate channel replacement, now `postgresSyncHooks.reconnect`.
- `PostgresSyncHooks`: the membership baseline outlives a reconnect of the
  same account and is forgotten only when the account changes or on
  `destroy()`. `SUBSCRIBED` reads the account's own club_members rows once
  (18 columns, all granted to `authenticated`, checked against production)
  and reports only differences: `CLUB_UPDATED` for a changed membership or a
  vanished row, `BALANCE_UPDATED` for a moved balance or a first sighting. A
  failed read changes nothing and sends only the balance catch-up. Values are
  compared canonically, because PostgREST and the realtime feed spell numerics
  and timestamps differently. A live event during the read wins over it.
- `useMasterBusBroadcastChannel`: rebinds only when the account or the
  authentication state changes (seeded from the stored session).
- `ClubWorkspaceProvider`: a failed re-check of the verified pair keeps the
  answer, marks it stale (`isStale`) and retries on tab or network return;
  only a server answer replaces it. Reads run one at a time; a signal during a
  read queues exactly one more, and a membership signal keeps refusing the
  cache fallback.
- `ArenaAccessBoundary`: any failed re-read of a verified key and account
  keeps the page and reads again in 15 seconds. `arenaAccessFailure` reads an
  edge gateway page as `connection`, so a first read of one re-reads by itself.
- `useClubOperationsOverview`: a recheck, or an auth event for the same
  account, re-reads quietly through the coalesced nudge (reusing a 15-second
  shared answer, skipped in a hidden tab) and keeps the figures on screen; a
  refusal is asked again. A real access change, a role change or another
  account still clears them.
- `useCashierStatement`: a recheck is ignored; every page, total and export
  read still asks the server, which refuses on its own.
- `GameManagementPage`: a recheck uses the coalesced, visibility-gated
  `requestBoardRefresh`; a real change, remembered as it arrives so a debounced
  burst cannot hide it, still refreshes at once.
- `HamburgerMenu`, `ArenaSectionRail`: a recheck bumps its own counter; when
  nothing else moved the doors stay up while re-reading, and stay if the read
  fails. A real change closes them first, as before.
- `TransactionHistoryPage`: reads the statement again only for a known wallet
  change (`WALLET_REFRESHED`, `BALANCE_UPDATED`, `CHIPS_ADDED`); a change while
  hidden is read once on return. The re-read is still a remount of
  `ChipStatement`: an in-place re-read needs a refresh input on that component,
  which is outside this slice.

## What pins it

- `tests/a-same-account-sign-in-is-not-an-identity-change.law.test.ts`
- `tests/a-failed-recheck-keeps-the-verified-club.law.test.tsx`
- `tests/a-recheck-never-tears-down-what-it-rechecks.law.test.ts` (scans every
  `GAME_MANAGEMENT_ACCESS_CHANGED` subscriber in `src/`)
- `tests/unit/aRejoinComparesTheMembershipBaseline.test.ts`
- `tests/unit/aRecheckWaitsForTheBoardRefresh.test.tsx`
- new cases in `tests/hooks/useMasterBusBroadcastChannel.test.tsx`,
  `tests/components/ArenaAccessBoundary.test.tsx`,
  `tests/unit/arenaAccessFailure.test.ts`,
  `tests/unit/clubOperationsOverviewLifecycle.test.ts`,
  `tests/unit/useCashierStatement.test.tsx`,
  `tests/unit/arenaSectionRailUnionAuthority.test.tsx`,
  `tests/components/TransactionHistoryRefresh.test.tsx`

Replaced pins, in the same commit: two ArenaAccessBoundary cases that removed
a verified page on a failed re-check, the TransactionHistory case that re-read
on a tab return, and the membershipBalanceSignals case named "forgets
pre-disconnect field baselines" (renamed; it now covers a failed rejoin read).
