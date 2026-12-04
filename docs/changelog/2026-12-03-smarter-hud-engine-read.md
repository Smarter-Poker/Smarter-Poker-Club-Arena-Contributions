# The Smarter HUD: the engine read path (lane ENGINE-READ, 2026-12-03)

Owner order December 3, 2026: a built-in HUD for VIP card holders. Brief: `docs/player-hud/BRIEF.md`.
Nothing here is published, deployed or switched on. Default OFF.

## What was added

- `server/src/services/playerHud/PlayerHudBuilder.ts`: pure. From a lifetime public profile, the family's
  population priors, the table format and a clock it makes the seat plate and the popup groups of
  `PlayerHudContract.ts`. One formula for every seat, the one `hudStat` uses: `(hits + k * prior) / (n + k)` on
  `blendedCount`. Tone, trend and confidence thresholds are in the file header.
- `server/src/services/playerHud/PlayerHudEntitlement.ts`: `vip` (the rabbit hunt's membership test on
  `profiles`), else `trial` while some of 100 free hands remain, else `locked`. The trial count is in engine
  memory; it adds no database write.
- `server/src/services/playerHud/PlayerHudTable.ts`: the table record the read path may know and the format rule
  (cash, tournament, sng, spin, satellite).
- `server/src/services/playerHud/PlayerHudOption.ts`: the option `playerVipHud`, read from the engine
  environment (`PLAYER_VIP_HUD=on`). Anything else is off.
- `server/src/handlers/playerHud.ts` and three routes in `server/src/router.ts`: `POST /hud/table`,
  `POST /hud/player`, `POST /hud/me`. Option off: 404. Not seated: 403. 60 requests a minute per caller.
  A locked viewer gets an empty seats map. The viewer's own seat is never sent.
- Read-only accessors for the handler: `GameServer.playerHudTable`,
  `TournamentManagerBase.getPlayerHudTournamentRow`, `OpponentHudStore.familyPriors`.

## Laws

- `server/src/services/playerHud/aPlayerHudPacketNeverNamesAHorse.law.test.ts`
- `server/src/services/playerHud/thePlayerHudReadsNoCards.law.test.ts`

## Known limits

- Profiles exist only while the profile store is armed (option `omahaOpponentLifetimeHud` on). With it off every
  seat is left out and the packet is otherwise whole.
- The trial count is not kept across an engine restart: no durable store is wired
  (`PlayerHudTrialPersistence` is the injected dependency for one).
- The profile holds no all-in or push statistic, so tournaments print the same fourth plate statistic as cash.
- Lightning pool tables are not served (the engine holds no table engine under a pool id).
