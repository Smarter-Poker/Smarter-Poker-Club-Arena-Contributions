# The Smarter HUD: does a displayed number single out Horse seats?

Wave 3 lane D, 2026-12-06. `scripts/ops/hud-horse-standout-report.mjs` is a read-only operator audit of the owner's
HUD rule: nothing may say, or let a sharp player work out, that a seat is a Horse. Every seat already goes through
the same formula; this report checks what that formula SHOWS, after the shared sample bands (hands shown at most
500, a statistic's chances at most 200) and the HUD's minimum sample (no rate below 20 chances).

## Run it

```bash
node scripts/ops/hud-horse-standout-report.mjs                 # every family, the 20,000 newest rows per source
node scripts/ops/hud-horse-standout-report.mjs --families nlh --threshold 0.3 --json
node scripts/ops/hud-horse-standout-report.mjs --sql           # print the one read-only SELECT and stop
node scripts/ops/hud-horse-standout-report.mjs --from-json saved.json   # rebuild a report from saved output
```

It reads through the linked Supabase CLI (`supabase db query --linked`), one `WITH ... SELECT` behind
`SET TRANSACTION READ ONLY` and a 60 second statement limit, the route of `person-vs-horse-results.mjs`. It never
writes, never reads `.env` or a key, and no user id, name or hand id leaves the query: each row is a group label, a
kind, a game family and the stored counters. Exit 0: nothing separates. Exit 1: at least one figure separates.
Exit 64: a wrong argument. Exit 70: the read failed.

## What it compares

From the HUD's own stored profiles (`opponent_hud_profiles`, `player_hud_format_profiles`,
`player_hud_extra_profiles`), labelled by `profiles.is_horse` (identification as data, in an operator report only):

| figure                                       | displayed as                               | effect size          |
| -------------------------------------------- | ------------------------------------------ | -------------------- |
| lifetime hands band (0, 1-99, 100-499, 500+) | the capped hand count                      | Cohen's h of shares  |
| confidence level 0 to 3                      | the sample meter                           | Cohen's h of shares  |
| format VPIP, PFR, 3-Bet, Fold To 3-Bet       | the raw rate from 20 chances               | Cohen's d and spread |
| a statistic's chances at 200+                | the capped n                               | Cohen's h of shares  |
| VPIP, PFR, 3-Bet by position                 | By Position (wave 3)                       | Cohen's d and spread |
| VPIP spread across positions                 | how uniform a seat's positions look        | Cohen's d and spread |
| Today's VPIP, PFR, 3-Bet, WTSD, 500+         | the Today column (latest Chicago day only) | d, spread, h         |

A figure **SEPARATES** the groups when its effect is at least `--threshold` (default 0.5, a medium effect) or, for
a rate, the ratio of the two groups' standard deviations is outside 0.67 to 1.5 (one group much more uniform than
the other is a tell even when the averages match). With fewer than `--min-seats` (default 10) seats in either group
it reads **too few**. Figures are listed most separating first.

## What to do with a SEPARATES line

It is a finding, not a fix. The fix is in what the HUD displays for every seat (a wider band, a later cap, a
figure left out), never a branch on who a seat is, and never a change to a Horse decision input.
