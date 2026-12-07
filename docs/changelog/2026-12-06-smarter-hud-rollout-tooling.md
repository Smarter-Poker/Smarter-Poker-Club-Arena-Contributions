# Smarter HUD wave 3, lane B: rollout tooling and safety (2026-12-06)

The client side of the Smarter HUD's gradual introduction. Lane A builds the database functions
(`fn_player_hud_staff_*`, `fn_player_hud_report_problem`); this lane calls them through `supabase.rpc`
with the exact names and shapes in the wave 3 brief.

## What was built

- **Smarter HUD Desk** (`/hud-staff-desk`, `src/pages/admin/HudStaffDeskPage.tsx`): platform staff only
  (`AuthGuard` + `PlatformStaffGuard`; every database door checks staff again). Shows the beta list and the
  HUD Removed list, a player search with Add To Beta / Remove From Beta and Remove HUD / Restore HUD (removal
  needs a short reason, kept in the audit), and the latest 50 problem reports with their table, hand and
  context. Listed in the Financial Admin hub beside the other staff desks. #SmarterDesign, mobile first.
- **Report A HUD Problem**: a key at the foot of the HUD player sheet opens one text box and Send in place
  of the numbers (`src/components/hud/HudReportProblem.tsx`). It sends the table id, hand number, the
  opponent the sheet is open on and a small context (app build, viewport size, format, game). Title Case
  toasts, plus an inline line so the answer is visible without the toast layer. Only an entitled viewer
  reaches it, because the sheet renders only for one.
- **Hide HUD / Show HUD**: a second chrome key above the table's HUD key. One tap hides every plate (the
  existing `PLAYER_HUD_SWITCH_STORAGE_KEY` switch), one tap shows them again.
- **Hidden while live**: while the signed-in player has an active Smarter.Poker live stream, the HUD draws
  nothing (no plates, no sheet, no numbers) and the key reads Live
  (`src/services/playerHud/hudStreamerHide.ts`, decided once in `usePlayerHud`). It reads the player's own
  row in `public.live_streams` (`broadcaster_id`, `status = 'live'`, `ended_at is null`), checked on
  production 2026-12-06: the "Public read access" SELECT policy and column SELECT grants to
  `authenticated` already let a player read it, so no RLS or grant changed. It re-reads every 60 seconds
  while an entitled table is open and when the tab comes back into view; a failed read keeps the last
  answer. Pinned by `tests/the-smarter-hud-hides-while-its-viewer-is-live.law.test.tsx`.
- **What Is The Smarter HUD** (`/smarter-hud`, `src/pages/SmarterHudHelpPage.tsx`): one plain sentence per
  stat, who can see your numbers, that your own stats are free, that notes and tags are private, and how to
  hide the HUD. Linked from both HUD key panels (new tab, so the table keeps running) and from Player Stats.
- **One explanation map**: `src/services/playerHud/hudStatExplanations.ts` now holds the sentences the
  sheet's "?" used to keep privately in `playerHudText.ts`. The sheet, tap-to-explain (lane C) and the help
  page all read it.
- **Club owner notice**: `PLAYER_HUD_OWNER_NOTICE` beside "Allow Smarter HUD In This Club" on club settings
  and beside the tournament switch in both tournament editors: what the HUD is, that it is being introduced
  gradually, and that the owner can switch it off there.

## Not changed

`HudSeatPlate.tsx` and `HudStatBoard.tsx` (lane C). The plate hides for a stream through `seatFor`, which
answers null while hidden.
