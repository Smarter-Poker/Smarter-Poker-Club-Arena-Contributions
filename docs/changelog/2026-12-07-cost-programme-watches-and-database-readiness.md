# 2026-12-07 - cost programme watches, report cost, and smaller-compute readiness

Read-only work; nothing in production was changed.

- `scripts/audit/cost-programme-watches.sql` (new): four statements watching
  last night's changes. A: PLO6 0.10/0.25 Classic play by people per day, 30
  days. B: horse-only cash tables above the hourly cap, 5-minute buckets. C:
  same-hour cash hands against the previous six days (what
  HorseFleetThroughputRelativeDrop would compare without its policy cohort).
  D: cash hands per cash player and tournament entries by people, last 14 days
  against ordinary November (Thanksgiving 11-26..29 excluded). Each carries its
  measured cost.
- `scripts/audit/cost-programme-weekly.sql`: measured with EXPLAIN ANALYZE.
  Every part is 1-2 s except the 7-day all-cash table-hours, 55 s and about
  700 MB read from disk; the whole statement passed 120 s once, so its budget
  is now 300 s and the cost is written in its header. Manual use only.
- `docs/audits/2026-12-07-smaller-compute-readiness.md`: what Supabase sets per
  compute size and what this project pins, today's measured headroom against a
  2XL, what to watch for a week, and the exact steps (not taken).
- Monitoring: no rule change. HorseFleetThroughputRelativeDrop compares only
  days with the same cash admission policy fingerprint, and today's two cap
  migrations changed two of its inputs, so it cannot page against the
  pre-change days; HorseFleetThroughputBaselineWarming (warning) is expected
  for about three days.

To undo: delete the new SQL file and the audit note, and put
`SET statement_timeout = '120s';` back in the weekly file.
