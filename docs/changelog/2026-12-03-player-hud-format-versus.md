# 2026-12-03: the Smarter HUD, lane FORMAT-VERSUS (format and versus profiles)

Owner order December 3, 2026: a built-in heads-up display for VIP card holders in cash games, tournaments, spins,
sit and gos and satellites. Brief: `docs/player-hud/BRIEF.md`. Default OFF (engine option `playerVipHud`). Nothing
is applied, deployed or published by this lane.

## Why

The lifetime public profile (`server/src/engine/opponentHud/OpponentHudProfile.ts`) is keyed by player and game
family, counts cash and tournament hands together, and its stack-depth bands stop at "under 60 big blinds". The
player HUD needs the numbers split by format, short-stack statistics for tournaments and spins, and a "versus you"
layer. That profile, its accessor, its store and every decision input are NOT changed. This lane adds modules beside
them.

## What was added

- `server/src/services/playerHud/PlayerHudFormatCounters.ts`: the shared counter profile (integer
  `[opportunities, hits]` counters, a bounded ring of hand ids so a hand counts once, exact add and subtract).
- `server/src/services/playerHud/PlayerHudFormatProfile.ts`: one profile per player, family and format group
  (cash; tournament = scheduled, sit and go, satellite; spin). VPIP, PFR, 3-bet and fold to 3-bet in every group
  (the lifetime profile's own events); open shove, call shove, resteal shove and fold the big blind to a raise in
  the tournament and spin groups, as a total and by effective-stack band (under 10, 10-15, 15-25, 25-40, 40+ big
  blinds); every spin counter again by three-handed and heads-up. Each statistic is defined in the file's header.
- `server/src/services/playerHud/PlayerHudVersusProfile.ts`: one profile per (viewer, opponent, family): hands
  together, 3-bet of the viewer's open, fold to the viewer's 3-bet, continuation bet into the viewer, fold to the
  viewer's continuation bet, showdowns between them and who won. Recorded only for viewers who hold HUD access.
- `server/src/services/playerHud/PlayerHudFormatStore.ts`: the in-engine memory for both. Bounded least-recently-
  used caches, no write per hand, batched saves on the lifetime store's 30-minute timer, load on a seat warm or a
  player's first hand, compare-and-swap saves that merge when another engine process wrote the row, and a save token
  so a save with an unknown outcome is never counted twice. Database access only through injected dependencies.
- One call in `server/src/services/supabase/handHistory.ts`, after the authoritative commit:
  `playerHudOnAcceptedHand(row, handId, endedAtIso)`. With the option off it returns at its first line. It never
  throws and is not awaited.
- Draft migration `supabase/migrations/20261203195942_player_hud_format_and_versus_profiles.sql` (two tables, four
  service-role functions, row level security with no policy, no foreign key, no index, nothing on an existing
  relation, one transaction) and its manifest fragment
  `scripts/ci/schema-manifest.d/player-hud-format-and-versus-profiles.json`. NOT applied anywhere.
- Law `server/src/services/playerHud/PlayerHudFormatVersus.law.test.ts` with
  `docs/laws.d/server-src-services-playerHud-PlayerHudFormatVersus.md`.

## Known limits

- Lightning hands do not pass through `logHandHistory` and are not counted yet (one call site was in scope).
- The engine's graceful stop does not call `persistPlayerHudBeforeExit` yet, so hands counted after the last timer
  save are lost at an engine restart until that line is added to `server/src/index.ts`.
- The migration's SQL has not been executed on a PostgreSQL (none is installed here); rehearse it before merge with
  `bash scripts/dev/rehearse-migration.sh`.
- Counters are lifetime only (no seven-day layer), so these statistics carry no trend.
