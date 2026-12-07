# Smarter HUD wave 3 lane D: By Position, Today, and the stand-out audit (2026-12-06)

## What was built

- **By Position.** VPIP, PFR and 3-Bet for Early, Middle, Cutoff, Button, Small Blind and Big Blind, counted from
  public actions only by one formula for every seat (`server/src/services/playerHud/PlayerHudPositionToday.ts`).
  Groups come from the button and who posted the blinds; six-max is EP, MP, CO, BTN, SB, BB, nine-handed is three
  early and two middle, a short table loses Middle first.
- **Today.** VPIP, PFR, 3-Bet, WTSD and the hands since 00:00 America/Chicago. One stored row per player and
  family carrying its day; a hand of a later day starts it again. A profile of an earlier day reads as no hand
  today.
- Both are add-on counter profiles beside the format and versus profiles in `PlayerHudFormatStore.ts`: counted in
  memory from the same deltas (no second parse), saved on the 30-minute timer and at the graceful stop, merged by
  revision with more than one writer (a stored today row of an earlier day is replaced whole), read back by the
  boot catch-up, and optional: until migration `20261207014843_player_hud_position_and_today_profiles.sql` is
  installed the store keeps neither and nothing else changes. OpponentHudStore, the lifetime profile and every
  Horse decision input are untouched.
- **Packet.** `PlayerHudPlayerPacket.byPosition` (six rows of compact `{pct, n}` rates) and `.today`. Raw rates
  under the 20-chance minimum; hands capped at 500 and every n at 200 (the shared sample bands).
- **Client.** `src/components/hud/HudPositionToday.tsx`: a "Today And Position" key in the player sheet shows a
  Today column beside Lifetime and the By Position table; a count at the cap prints with a plus.
- **Load.** `playerHudLoad.test.ts` now counts and serves both; every figure stays inside the unchanged budgets
  (`docs/player-hud/LOAD.md`: recorder worst 0.58 ms against 1.2, popup 5,203 bytes against 5,600).
- **Stand-out audit.** `scripts/ops/hud-horse-standout-report.mjs` (read-only) compares every displayed figure
  between Horse seats and people's seats and names the ones that separate them (`docs/player-hud/STANDOUT.md`).

## Not covered

- A format-only family (limit, hi-lo, six cards) has no showdown statistic, so its Today WTSD stays empty.
- My Stats (the viewer's own sheet) does not show the new sections yet; `/hud/me` already sends them.
