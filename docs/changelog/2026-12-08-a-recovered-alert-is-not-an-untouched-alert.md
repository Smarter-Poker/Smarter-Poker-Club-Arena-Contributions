# A recovered alert is not an untouched alert (2026-12-08)

Lane: daily-digest. Migration `20261208224511_a_recovered_alert_is_not_an_untouched_alert.sql`.

## What broke

The 2026-12-08 digest said "Not Yet Picked Up - 0 of 4 linked original alert
records are resolved or reviewed" for alert events 454442 (HostHeartbeatMissing,
ops-mac-studio) and 454517, 454546, 454574 (ScraperDead). All four had cleared
hours earlier:

- 454442 was resolved in place by host-heartbeat ("heartbeat resumed",
  2026-12-07 16:11 UTC);
- each ScraperDead firing had a resolved twin from workers.scraper-watchdog
  (454624, 454625, 454626 at 18:00 UTC, `event_key || ':resolved'`,
  `payload.resolves = event_key`).

`fn_sp_original_alert_proof` answers only `reviewed` and `verified` (a verified
fix or a written review). `fn_sp_daily_digest` called every other alert that
nobody had marked investigating `not_picked_up`, so an alert that recovered on
its own read as if nothing had happened.

## The fix

- `fn_sp_original_alert_proof` also answers `recovered`, `recovered_at` and
  `recovery` when the alert is neither verified nor reviewed and its source
  reported it cleared after its last firing (resolved in place, or the
  `:resolved` twin from the same source and alert). It sets no kind or
  reference and never changes `verified` or `reviewed`: recovery is not a fix,
  and every caller that reads those keys (the reliability controller's
  `reliability_proved_source_resolution` included) answers as before.
- `fn_sp_daily_digest` counts recovered members. When every member is
  reviewed or recovered and none is under investigation the item is
  `recovered` and its resolution reads "... N recovered on their own, cause not
  yet verified fixed". `attention_status` gains a `recovered` bucket. Nothing
  marks an alert verified_fixed or resolved.
- The World Hub renderer labels the status "Recovered; Cause Not Yet Verified
  Fixed" (World Hub change prepared the same day).

Measured before install with pg_temp copies of both bodies: the four alerts
answer `recovered: true, verified: false, reviewed: false`; the 2026-12-07
grouped item reads "0 of 4 ... ; 4 recovered on their own, cause not yet
verified fixed". Its status is `in_progress` now because all four were marked
investigating at 17:22 UTC; at digest time (none investigating) it is
`recovered`.

## How it is pinned

`tests/a-recovered-alert-is-not-an-untouched-alert.law.test.ts`: recovery is
read only from the source's own evidence after the last firing; it never
assigns verified, reviewed, kind or reference; the digest ranks it below a fix
and an investigation and above untouched; the install pins its pre and post
images. `tests/attention-four-root-causes-20261202.law.test.ts` LAW 1 now
reads the newest file that carries the local-runtime proof branch, so an
anchored edit elsewhere in the function does not hide it.
