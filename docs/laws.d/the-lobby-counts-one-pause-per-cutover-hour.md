# tests/the-lobby-counts-one-pause-per-cutover-hour.law.test.ts

The lobby late-registration countdown counts one pause in each of the eight cutover hours, starting at the engine last-hand call (LAST_HAND_LEAD_MS before the cycle) and ending with the maintenance window (BREAK_DURATION_MS), and the ordinary :55 ten-minute stop in every other hour.
