# Smarter HUD wave 3, lane C: player improvements (2026-12-06)

Client only. What a player sees and can do:

1. **Sample bands.** The engine stops counting an OPPONENT at 500 lifetime hands and 200 chances per
   statistic (an exact count of thousands of hands would let a sharp player tell who plays around the clock).
   The opponent plate and the opponent sheet print a value at the band as "500+" / "200+"
   (`src/services/playerHud/hudSampleBands.ts`). The player's own numbers are not banded (lead ruling,
   2026-12-06): My Stats (`own` on the stat board), the Leaks section and the weekly card print true counts.
2. **Tap a statistic for its meaning.** In the player sheet and My Stats, a statistic's name is a button: it
   opens its one-line meaning under the number (`hudStatExplanations.ts`, shared with lane B), one at a time,
   with `aria-expanded`.
3. **Plate stats saved to the account.** The plate picker's choice is saved with `fn_player_hud_prefs_set` and
   read once per session with `fn_player_hud_prefs_get` (lane A's migration). This device keeps the offline
   copy; when the two differ the account copy wins. Unknown ids are dropped and a game trims the rest, so a
   stale choice still falls back to the standard plate. Until lane A's functions are installed the read fails
   quietly and the device copy works as before.
4. **My Notes.** Every opponent the player has noted or tagged, searchable by name, tag or word
   (`src/components/hud/HudMyNotes.tsx`, through the notes library reader; the HUD quick tags are now
   searchable). Opened from the HUD Notes tab and from a new My Notes card on the player's own Player Stats.
   The cash lobby marks a game where a player the viewer tagged is seated with the plate's lavender tag mark
   (`useTaggedPlayersLobbyMarks.ts`: one read of the viewer's own tagged ids, then the noted-players seat read
   with its anonymity and Lightning gates). No statistic in the lobby.
5. **Numbers kept through a reconnect.** While the table's socket reconnects, or a HUD read could not be
   answered, each plate keeps its last numbers, dimmed and spoken as Not Live, until a fresh packet arrives.
   Numbers are keyed by the seated player's id, so a new occupant of the chair never shows the last one's.
6. **Accessibility.** The plate reads "<name> Smarter HUD. Opponent Stats: VPIP 42 Loose, PFR 9 ...". The app
   pins `html` at 16px, so `rem` never follows the phone's text size; each HUD surface starts from `medium`
   (the browser default the setting moves) and every text size is `N * var(--hud-px)`, exactly N px at the
   default (the plate grows at most 25 percent, a sheet at most 60 percent). Sheet tabs have one tab stop and
   arrow, Home and End keys.
7. **Your Leaks This Week** on Player Stats: the player's own leaks read against each statistic's seven-day
   trend (closer to typical, further, steady), each with its existing training key. Same packet as the Leaks
   section, no new request.

Tests: `tests/unit/playerHudWave3PlayerUx.test.tsx`; the render harness adds My Notes, tap-to-explain and the
not-live plates, and its overlap audit stays clean at 375x812.
