# A reachability failure is not counted as an engine crash (2026-12-05)

On December 4 from 08:10:49 to 08:11:30 Chicago the outside watcher's reads of
`https://engine.smarter.poker/health` failed for 41 seconds and it paged
`EngineUnreachable` (incident `937401d7-0ad1-4fb2-866a-c6d7ad7fe273`,
`ca_engine_crash_events` id 11). The engine did not stop. Read from production
on December 5:

- instance `1-9162f23f` has two `engine_lifecycle_logs` rows: boot (id 107,
  December 4 10:00:33 UTC) and shutdown_signal (id 108, December 5 19:00:22
  UTC, the planned maintenance restart, uptime 118776 seconds);
- no instance wrote a lifecycle row between 14:00 and 14:30 UTC;
- `hand_history` holds 15 hands started and 16 ended on 10 tables inside the
  41 seconds;
- the instance updated its table leases 2 seconds before detection.

The watcher's one-second TLS connect cutoff contributed and was fixed by
`20261204172049`, which also taught the watch to check the recovered instance.

Two things were still wrong. `EngineUnreachable` is incident class
`engine_crash`, so a count of engine_crash incidents counted this as a crash.
And event 11 still said `cause.kind = 'killed'`, with nothing on the incident
saying what it turned out to be.

## What changed (migration `20261205210935`)

- `smarter_private.ca_engine_crash_outcomes`: one row per crash event, written
  on recovery. `confirmed_restart`, `same_instance_kept_serving` or
  `endpoint_recovered_unconfirmed`, with the evidence. The table refuses
  UPDATE and DELETE, and its primary key allows one outcome per event.
- `fn_ca_engine_crash_watch_step` records the outcome at the point where it
  already decides it, from the instance identity, the uptimes and the numbered
  probe samples. The incident the event's own alert opened gets one appended
  `engine_crash_outcome` event. The rest of the step is the `20261204172049`
  body unchanged.
- `smarter_private.ca_engine_crash_incident_outcomes`: every engine_crash
  incident with `outcome` (its own event), `episode_outcome` (the strongest in
  its 15-minute group) and `counted_as`. A count of engine crashes reads
  `counted_as = 'confirmed_restart'`.
- History: every restart record is marked a confirmed restart, and event 11
  gets the finding above. Its own row is not changed.

## What did not change

The class rows, the critical page and its text, the one-message 15-minute
grouping (`ca_engine_crash_episode`), the 15-second probe, the 25-second
threshold and the quiet windows. An unreachable engine still pages at once.
Whether the process survived is only known when it answers again, and that is
when the outcome is written.

## Decisions

- **An outcome, not a new incident class**: the grouping trigger, the crash
  message branch and the page all key on `engine_crash`, and at page time
  nobody knows yet which kind it is. A new class would split the group or
  delay the page.
- **A separate append-only table, not columns on the event**: the original
  event row stays as first written, and "written once" is enforced by the
  database instead of by the callers.
- **The recorder catches its own errors**: it runs in the transaction that
  sends the page and the follow-up. If it fails it warns, and the incident
  reads `undecided`.
- **The December 4 finding refuses to install if the lifecycle log contradicts
  it**: the migration checks that no exit record of that instance exists inside
  the outage before it writes.
- **No change to the message text**: the recovery follow-up already says the
  same instance answered with continuous uptime (`20261204172049`).

## Checks

- In-migration probe on the drill watch key: same instance, another instance
  with long uptime, a new boot after an announced outage, and the refusals.
- `scripts/dev/rehearsals/20261205210935_a_reachability_failure_is_not_counted_as_an_engine_crash.verify.sql`
  on the schema-only copy: 20 checks through the copy's own step, grouping
  trigger, recorder and view.
- Law: `tests/a-reachability-failure-is-not-counted-as-an-engine-crash.law.test.ts`.
