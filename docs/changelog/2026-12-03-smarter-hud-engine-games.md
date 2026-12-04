# The Smarter HUD: seated players only, every game, a club's off switch, the plate choice (lane ENGINE-GAMES, 2026-12-03)

Owner, December 3, 2026: "AUDIENCE NEVER GETS TO SEE THAT STATS, ITS FOR INGAME USE ONLY." Brief:
`docs/player-hud/BRIEF.md`. Nothing here is published, deployed, applied, merged or switched on; the HUD stays OFF
(`playerHud.rollout` compiled 0).

## 1. The rollout switch is `playerHud.rollout` (rename finished)

`server/src/services/playerHud/PlayerHudRollout.ts` (0 off, 1 platform staff only, 2 every entitled seated
player); `PlayerHudAudience.ts` does not exist; registry key, consumer text, law test and laws.d file name
`playerHud.rollout`. The word survives only inside the owner's quoted order. Two mentions outside this lane's
paths were left for their owners: `docs/player-hud/TERMS-NOTE.md:183` ("audience setting", lane TERMS) and one
comment in `server/src/services/OpponentHudStore.ts:1874` ("follows the HUD audience"); the edit was refused by
the session's permission check, not attempted again.

## 2. Seated players only

`server/src/services/playerHud/PlayerHudSeated.ts` holds the rule and its table. The seat-holder list now comes
from `ServerTableEngineBase.playerHudSeatHolderIds()` (new, read-only), handed over by
`GameServer.playerHudTable`: every chair of the roster, sitting out included, less a TOURNAMENT chair with no
chips that is not in the hand being dealt (busted, not yet stood up). Decided:

| Caller                                     | Answer                                                       |
| ------------------------------------------ | ------------------------------------------------------------ |
| seated, in a hand or between hands         | served                                                       |
| seated and sitting out                     | served (holds the chair)                                     |
| cash, no chips, rebuy window               | served (holds the chair)                                     |
| tournament, all-in in the hand being dealt | served                                                       |
| observer                                   | 403 `Only Seated Players Can See This`                       |
| player seated at another table             | 403                                                          |
| waiting-list player                        | 403 (not in the roster)                                      |
| busted tournament player not yet stood up  | 403                                                          |
| tournament player moved to another table   | 403 here (removed from this roster); served at his new table |
| platform staff not seated                  | 403 at rollout 1 and 2                                       |

The seated check runs before entitlement, the game check and the club switch, so a refused caller learns
nothing about the table. Pinned by `server/src/services/playerHud/thePlayerHudIsForSeatedPlayersOnly.law.test.ts`
(8 tests; it calls the engine method on a stand-in `this` for cash and tournament cases) and
`docs/laws.d/server-src-services-playerHud-thePlayerHudIsForSeatedPlayersOnly.md`.

## 3. Every game the engine deals

The engine deals nine rulesets (`server/src/types.ts` GameVariant). The lifetime profile
(`engine/opponentHud/**`, `OpponentHudStore.ts`) is unchanged and keeps plo4, plo5, nlh. The six others, plo6,
plo8, flh, flo8, pineapple and short_deck, are served from the player HUD's own format profiles:

- `PlayerHudFamilies.ts` (pure list), `PlayerHudGames.ts` (row parser for those six, by the lifetime parser over a
  view with game_variant 'nlh' and the family put back; preflop counter `playerHudPreflopDeltas` with the four
  definitions of `PlayerHudFormatProfile.ts` section A; the tournament groups also get the short-stack set by the
  existing code).
- Correctness: limit betting reads raises as "above the standing bet" from the street total, as in no-limit;
  split pots, six cards and the showdown are never read (preflop only). Refused by name and counted in the
  recorder's `stats()`: `gameRefusedBombPot`, `gameRefusedMultiBoard`, `gameRefusedUnknownAction` (a preflop word
  outside the known set), `gameRefusedUnknownVariant`, `gameRefusedBadRow` (each also counts in `refusedRows`);
  counted hands in `formatOnlyHands`.
- Plate: VPIP, PFR, 3-Bet and Fold To 3-Bet at cash, Shove in place of the fourth at a tournament format; raw rate
  with the 20-opportunity floor; tone and mid null; hands and confidence from the format profile. Popup: Preflop
  (and Short Stack at a tournament). No Versus You for these six (its definitions read postflop and showdown).
- The format table's family CHECK and the upsert function's family test in the UNAPPLIED migration
  `supabase/migrations/20261203195942_player_hud_format_and_versus_profiles.sql` were widened to the nine families
  (header note added). The migration guards were not re-run after this edit.

## 4. A club's HUD off switch

Superseded the same day by lane CLUB-SWITCH (docs/changelog/2026-12-03-smarter-hud-club-toggle.md). The
`tables.settings` / `tournaments.settings` read described in an earlier draft of this section is gone:
production has no `tournaments.settings` column, and nothing in the cash create path can write a new
`tables.settings` key without rewriting the table-creation functions. The switch now lives in its own table,
`player_hud_table_switches`, keyed by the cash game id (`tables.cluster_id`) or else the table id, set by
club staff through `fn_player_hud_set_table_switch` (authority `fn_can_create_games`) and read by the engine
through `fn_player_hud_table_switch_read`. The refusal text is unchanged: "HUD Is Off At This Table".

## 5. Plate choice

`/hud/table` body may carry `plate: string[]`, at most four distinct ids from
`PlayerHudFormatBuilder.playerHudPlateAllowList(family, format)`; anything else is 400 (`Invalid Plate Choice`,
`Too Many Plate Statistics`), never trimmed; absent or empty is the default; nothing is stored.

- plo4, plo5, nlh, cash: vpip pfr threeBet foldTo3Bet fourBet open limp coldCall blindFoldToRaise af cbetFlop
  foldToCbetFlop wtsd wsd
- plo4, plo5, nlh, tournament formats: the cash list plus shove callShove restealShove foldBbToRaise
- the six format-only families: vpip pfr threeBet foldTo3Bet (plus the four short-stack ids at tournament formats)

## Owner verification document

`docs/player-hud/OWNER-VERIFICATION.md`: new sections "Release order for `playerHud.rollout`" (seal everywhere
including the rollback target before publishing; before any rollback below this release publish a version without
the key, confirm accepted, then roll back) and "Before rollout goes above 0 while the Horse option
`omahaOpponentLifetimeHud` is off" (the read-only SQL on `opponent_hud_profiles` rows `'#sync'` and `'*'`); the
phone steps name the seated rule, the new games and the switch.

## Files

New: `server/src/services/playerHud/{PlayerHudFamilies,PlayerHudGames,PlayerHudSeated,PlayerHudTableSwitch}.ts`,
tests `PlayerHudGames.test.ts`, `PlayerHudTableSwitch.test.ts`, `thePlayerHudIsForSeatedPlayersOnly.law.test.ts`,
its laws.d file. Changed: `PlayerHudFormatProfile.ts`, `PlayerHudFormatStore.ts`, `PlayerHudFormatBuilder.ts`,
`PlayerHudTable.ts`, `server/src/handlers/playerHud.ts` and its test, the two existing HUD law tests and their
laws.d files (scans now cover the new files), `server/src/GameServer.ts` (the record's seat list, table and
tournament ids), `server/src/engine/ServerTableEngineBase.ts` (one read-only method), the unapplied migration.

## Not done

- A format-only family's hands cut off by an engine stop are not caught up: the catch-up source
  `fn_opponent_hud_hands_page` returns plo4, plo5 and nlh only.
- Client control, 403 handling and `plate` were built by lanes CLUB-SWITCH and CLIENT-POLISH.
- Nothing ran against a real database, engine or phone.
