# The lone-human rescue test pins its clock inside the horse's shift

**2026-12-06, engine cutover custody.**

## What broke

`server/src/engine/phase2-engine-hardening.test.ts`, "noteLoneHumanSeated
triggers debounced targeted rescue and calls wakeCashTable right after
seating" (added by #12816 at 19:35 Chicago), failed with
`expected "seatHorse" to be called 1 times, but got 0 times` on every run
started after 23:00 Chicago: CI runs 47752893535 (twice) and 47753373379.

## Cause

`rescueLoneHumanOnArrival` seats only a horse that is on duty
(`HorseWorkSchedule.onDuty` -> `HorseRegulars.availableNow`). The test's horse,
`horse-1`, is off shift from 05:00 to 15:00 UTC every day, measured hour by
hour. The test called `vi.useFakeTimers()` without setting a time, so it read
the real clock: green from 09:00 to 23:00 Chicago, red for the other ten hours.

A red engine test fails engine prequalification, so no engine build merged
between 23:00 and 09:00 Chicago could be certified: the 04:00 and 07:00
cutovers would have had nothing new to ship, every night.

Reproduced: main's copy of the test, run at 05:27 UTC, fails; the fixed copy
passes at the same minute.

## The fix

Test only. The clock is pinned to 2026-12-06T18:00:00Z, inside the horse's
shift, and the shift is asserted first, so a later schedule change fails on
that line with its reason instead of on "called 0 times".

No engine behaviour changed: an off-shift horse is still not seated.
