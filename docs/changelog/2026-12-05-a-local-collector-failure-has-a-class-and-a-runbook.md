# A local collector failure has a class and a runbook (2026-12-05)

When a Poker Near Me collector on the Mac exits, its supervisor (World Hub
`scripts/local_scraper_runtime.py`) posts `LocalScraperRuntimeFailure`,
severity critical, from `local.<collector>-runtime`. No row of
`smarter_private.reliability_alert_classes` named any of those four sources
(pokeratlas, series, tournaments, tours), so every one fell to the
priority-1000 fallback: class `unclassified`, no runbook, no triage hint.
Seven incidents since 2026-11-13 opened that way, the latest the PokerAtlas
incident of December 4 (`6047448f-f458-4bc3-8ea9-96db60e7c4fe`).

Migration `20261205152317` adds two class rows, both `product_health`,
default severity critical, a real incident, quiet window 1800 seconds,
runbook `Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md`:

- priority 140, `local.pokeratlas-runtime`: the hint names
  `terminal_observation`, which only the PokerAtlas collector writes;
- priority 150, `local.%-runtime`: every other collector of the same
  supervisor, with the hint that holds for all of them.

Decisions:

- **Class `product_health`**: a stopped collector makes the Poker Near Me
  pages go stale. It is not the monitoring watching itself.
- **`escalate_immediately` false**: as on every other critical class row
  except the drill and the fallback. A critical incident with no automatic
  recovery already escalates on arrival.
- **One pattern for the other three collectors**: all four are produced by
  the same `queue_fault` call (`'local.' + component + '-runtime'`), all
  four fell to the fallback, and one runbook documents them.
- **Open incidents are not re-keyed**: a resolved twin finds its incident
  through its member row (`source:` plus the firing event key), and the
  controller reads the fingerprint from that member, so an incident opened
  under the fallback still resolves on the path it opened on.
- **Closed incidents are not rewritten**: the precedent (`20261125022248`)
  re-classed only incidents that were neither closed nor recovered.

The rehearsal query
`scripts/dev/rehearsals/20261205152317_a_local_collector_failure_has_a_class_and_a_runbook.verify.sql`
runs both orders against the schema-only copy of production: a failure that
fires before the rows exist and resolves after, and one that fires and
resolves after.

`docs/reliability-controller/alert-producer-resolution.json` now declares
`local.pokeratlas-runtime` (it was the only one of the four missing).
