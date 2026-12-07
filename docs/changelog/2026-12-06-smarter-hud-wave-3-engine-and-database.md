# 2026-12-06: Smarter HUD wave 3, lane A (engine and database)

## Sample bands

An exact lifetime hand count told a sharp player which seats are house-operated (median 7,902 lifetime hands
against 66 for people, measured in production today). Every /hud/table and /hud/player packet now passes through
`server/src/services/playerHud/PlayerHudSampleBands.ts` just before it is sent: `hands` stops at 500 and every
statistic `n` at 200, for every seat, by one formula. Rates, tones, trends and the confidence meter are still made
from the full sample. /hud/me (the viewer's own profile) is sent with its true counts (lead ruling: his own numbers
cannot tell him which seat is which, and two own-leak rules need 300 chances). The constants are
`PLAYER_HUD_HANDS_SHOWN_CAP` and `PLAYER_HUD_SAMPLE_SHOWN_CAP` in the server contract and mirrored in
`src/services/playerHud/playerHudTypes.ts`; the client prints a value at the cap as "500+" / "200+".
Pinned by `aPlayerHudCountNeverPassesItsBand.law.test.ts`.

## Staff tools, revocation, problem reports, plate preferences

Migration `20261207014051_player_hud_staff_tools_revocation_reports_and_preferences.sql` (one transaction, four new
tables with RLS on and no direct grants, no foreign keys, nine functions with function probes):
staff overview / find player / set beta / set revoked / reports (staff = `fn_is_platform_admin()`, every change
audited), a player's problem report (1,000 characters, 4 KB context, 10 an hour) and his own plate preferences
(4 KB). The beta list is now changed by staff instead of only by a migration.

## The engine reads the revoked list

`PlayerHudRevokedList.ts` reads `fn_player_hud_revoked_users()` with the beta list's loader (once a minute, one
read at a time, last good list keeps charge; no list ever read means no HUD). `PlayerHudEntitlement.access`
answers a revoked viewer `locked` before reading anything else, clears his served state and grants, so nothing is
metered or spent; the HTTP answer is byte-identical to a viewer with no access (tested on all three routes).

## Versus You growth

Pinned that `player_hud_versus_profiles` holds one row per (family, viewer, opponent), updated in place over its
own revision and never appended (`PlayerHudFormatStore.test.ts`). It already held; the test is the deliverable.
