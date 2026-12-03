# 2026-12-02 - A Low-VPIP Boot Bars The Game For One Hour

Dan, 2026-12-02 19:35 Chicago: "PLAYERS GET BOOTED WHEN THEIR VPIP ISN'T HIGH
ENOUGH TO CONTINUE IN THE GAME. CURRENTLY YOU HAVE TO SIT OUT 2 HOURS BEFORE
COMING BACK IN, CHANGE THAT TO 1 HOUR."

## What changed

A player removed from a cash game for low VPIP may sit back down in that game
after one hour. It was two hours from 2026-09-05.

## Where the two hours came from

`public.fn_cash_session_close` held one number, `v_window = 7200000` ms, and
used it for two rules:

1. the low-VPIP bar (`cash_rejoin_constraints.barred_until`), written when the
   engine cashes a seat out with `p_reason = 'vpip_evicted'`;
2. the no-rathole window (`expires_at` on `required_stack`).

Every reader takes the length of the bar from the row:
`fn_cash_rejoin_floor` (raises `VPIP_BARRED:<seconds>`),
`fn_cash_game_barred_seconds` (the lobby countdown and `GAME_BARRED`),
`cashBuyInRefusalText` (minutes, from the seconds) and the horse fleet's door
rules (`HorseRejoinConstraints`, `barred_until > now`). So the writer was the
only place the hour is decided, and no client or engine code changed.

## The fix

Migration `a_low_vpip_boot_bars_the_game_for_one_hour`:

- The bar has its own constant, `v_bar_window = 3600000` ms, and the
  `vpip_evicted` block computes `barred_until` from it.
- The no-rathole window is unchanged at two hours. A player booted with chips
  may sit down after one hour and, until the two-hour mark, buys in for at
  least the stack they were removed with. A player booted with no chips owes
  nothing after the hour.
- Bars already running were written as boot + 2 hours (measured on production
  at 19:55 Chicago: 210 active bars, every one exactly `left_at + 2:00:00`).
  Each is moved to boot + 1 hour in the same transaction. `expires_at` and
  `required_stack` are not touched.
- Horses are players: no horse predicate, the same hour for every seat.

The install refuses any body other than the one production held
(md5 `745c2ab6bb017605bcbfbbe6c0025bdb`), refuses a post-image where the
two-hour no-rathole window is gone, and keeps owner, security and grants.

## Proof

- `scripts/ci/test-rathole-floor-per-game-postgres.py` applies the exact file
  on native PostgreSQL after the three earlier rejoin migrations: a boot bars
  for exactly one hour and the door counts down from 3600 seconds; the
  no-rathole expiry is two hours for a boot with chips and for a voluntary
  leave; a bar 30 minutes old has 30 minutes left; a bar 90 minutes old is
  lifted with its floor still owed; a bar that ended yesterday is not
  rewritten.
- `tests/a-low-vpip-boot-bars-the-game-for-one-hour.law.test.ts` pins the
  writer so a later migration cannot put the bar back on the two-hour window.
- `tests/unit/cashBuyInRefusalText.test.ts`: a fresh bar reads "60 Minutes".

## Not changed

`server/src/services/HorseFleetManager.ts` still says "two hours" in two
comments about the bar. The code beside them reads `barred_until` and is
correct; the comments are left for the next engine change in that file so this
database change does not stage an engine release.
