# The Midway Free Buy watch reads the schedules, not a copy of them (2026-12-08)

Lane: daily-digest. Migration `20261208223345_the_midway_free_buy_watch_reads_the_schedules.sql`.

## What broke

`public.fn_sp_midway_free_buy_watch(timestamptz)` decides whether each Midway
Free Buy in the next 72 hours is on the board with the right format and money
settings. It took the five daily slots (name, local start time, format,
guarantee) from a `VALUES` list written into the function on 2026-11-04.

The engine spawns those events from `public.tournament_schedules` (the Midway
Union's rows whose config names a `midwayFreeBuyFormat`). The list was a copy of
those rows, and nothing tied the copy to them. When the owner changes a
guarantee, a start time, a day or a format on a schedule, the watch keeps
checking the old values: correct events are reported as having the wrong
settings or format, a slot at the new time is never checked, and a removed slot
is reported as "not on the board". It is the same defect class as the per-slot
add-on copy fixed earlier today in `20261208134440`.

## The fix

- `public.fn_ca_midway_free_buy_format_key(text)` is the one mapping from a
  schedule's `config.midwayFreeBuyFormat` to its format key.
  `fn_ca_midway_free_buy_slot_format(uuid)` held the same mapping inline; it
  now calls the new function and returns the same answer for every event.
- The watch's slots are the active schedules, read the way the scheduler reads
  them: name is `config.name` or the schedule name, guarantee is
  `config.guaranteedPrize` or `config.guarantee`, every `start_times_utc` entry
  is a wall-clock HH:MM on the schedule's own `time_zone` calendar (UTC when
  none), and `days_of_week` is read on that calendar (0 = Sunday).
- The missing-slot, wrong-format, wrong-settings and runway rules, their
  severities and their item keys are unchanged, so existing digest items do not
  churn. No event id appears in the code.

Measured before install (pg_temp read, production): the five active schedules
give the same 15 slots in the next 72 hours as the old list, with the same
formats and guarantees, and both bodies report no slot item.

## How it is pinned

`tests/the-midway-free-buy-watch-expects-the-rule-not-a-copy.law.test.ts` reads
the newest definition of the watch and refuses a `VALUES` slot list, a literal
slot time, a slot name or a literal guarantee; requires it to read
`tournament_schedules` (active, format, days, times, zone, guarantee) and the
shared format key; requires the item keys to stay as they are; and requires the
newest `fn_ca_midway_free_buy_slot_format` to call the same key, which must map
every `midwayFreeBuyFormat` the engine policy writes. Against the tree without
this migration two of its cases fail; with it all eight pass.
