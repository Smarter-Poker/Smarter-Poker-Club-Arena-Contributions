# Horse journal retirement pace: a live setting for the single largest WAL writer (2026-12-07)

## What was measured (production, read-only)

- `fn_prune_horse_adaptive_journal` is about 37% of all database WAL (lead's measurement earlier today, about
  9.5 MB per call while hands are retiring). Cumulative `pg_stat_statements` since 2026-10-04 00:09 UTC, read at
  19:18 UTC today: 298,742 calls, 1,252 GB of WAL, 4.19 MB per call on average, mean 1.8 s per call.
- An observation batch holds about 161 hands (about 36 KB). Each pass rewrites every batch it touched once. Since
  2026-10-04: 317,754 batches inserted and 11,672,140 batch updates (about 37 rewrites per batch).
- `retirementPending` is true whenever any qualified certificate is waiting, and hands qualify all the time, so the
  engine loop (`server/src/services/horseAdaptiveJournal/loop.ts`, `ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS = 1000`)
  revisits about every second and each pass finds only one or two new hands per batch.
- Local Postgres model (lead's measurement), WAL per 10,000 retired hands: rewrite on every pass 241 MB; at most once
  per 30 minutes per batch 38 MB; once per 60 minutes 18 MB.
- Read at 19:18-19:23 UTC: no certificate qualified in that window (insert and update counters unchanged), the
  45 calls in about 5 minutes wrote 0.47 MB each, and statistics expiry was about one hour behind (oldest statistic
  2026-11-07 18:23 UTC against a cutoff of 19:23 UTC), deleting its 1,000-row cap on every pass. Retirement arrives
  in bursts; the heavy calls are the ones in those bursts.

## What it changes

A live runtime setting, `horseAdaptiveJournal.minRetirementPassGapMs` (integer, 1,000 to 3,600,000 ms, compiled
default 1,000): the least time between two COMPLETE retention passes.

- A pass is complete when it ran to the end of its scan window and hit none of its bounds: not its 2 s budget, fewer
  than 250 hands, fewer than 100 completed work rows, fewer than 1,000 expired statistics, fewer than 1,000 observations,
  legacy membership not pending, and a readable v3 receipt.
- After a complete pass the next pass waits `max(today's delay, gap)`. After any other pass (a bound reached, unknown,
  busy) the next pass follows today's delay, so no backlog of any kind can grow because of this setting.
- The compiled default 1,000 ms equals today's shortest delay; every delay the loop takes today is 1,000, 5,000 or
  60,000 ms, so `max(delay, 1000)` is today's delay exactly. With nothing published nothing changes (proven in
  `retirementPace.test.ts`: the same pass trace with the dependency absent and at 1,000 ms, and the hand-computed
  trace of today's rule).

How the value travels: the engine's runtime settings store (main thread, read every 30 s) -> `HorseAdaptiveJournalWorker`
posts `{ type: 'SETTINGS', retirementPassGapMs }` to the journal worker thread when it spawns it and whenever the value
changes (checked on its existing one-second watchdog tick, no new timer) -> the worker holds the number in memory ->
the loop reads it once per adaptive pass. A published change applies from the next pass.

## What it does not change

- WHAT is kept: the database alone decides which hands qualify and which are protected (a human in the hand, a
  report, unresolved cards, a movement boundary, a bad-beat payout, an open projection, a pending knockout, unfinished
  journal work). Nothing in the engine touches that.
- Retirement moves a hand's raw journal rows into `smarter_private.horse_adaptive_statistics` with the same counts.
  The only reader of both, `fn_claim_horse_journaled_model_statistics`, counts raw rows plus statistics, so the
  population it reports is the same before and after retirement; only its byte size and evidence digest differ for
  the hands still raw. Those reports are diagnostics (`activationAuthorized: false`). No horse decision reads the
  journal: `readAdaptiveJournalSnapshot` has no production caller. A delay of up to one hour cannot change a decision.
- Money, seats, hand history, stats a player sees, timers, horse behaviour: none of them are read or written here.
  `fn_prune_horse_adaptive_journal` writes only the horse adaptive journal tables, so the maintenance freeze (which
  guards the seven money and seat tables) is not involved; the loop never had a freeze gate and needs none. A longer
  gap only means fewer calls.
- Statistics expiry (30 days) and completed work deletion (32 days) still continue at today's pace while they have a
  backlog, because a pass that deletes its cap is not complete.

## Backlog, memory and restarts

- Engine memory: nothing waits in the engine. The queue is the pending certificates in the database
  (`horse_adaptive_disposal_pending` partial index). At about 120,000 hands a day qualifying, a 60-minute gap leaves at
  most about 5,000 certificates pending (30 minutes: about 2,500), cleared by about 20 (10) back-to-back passes of
  250 hands at today's one-second continuation, each bounded by its existing 2 s budget and 7.5 s client timeout.
- Three-hourly engine restart: the gap lives only in the loop's memory. A new worker starts with no deadline, so its
  first pass runs on its first cycle (promptly). The scan cursor is durable in
  `smarter_private.horse_adaptive_retention_activation` and each pass is one transaction under the
  `horse-adaptive-work-capacity-v1` advisory lock, so a pass interrupted by a restart is neither lost nor doubled:
  the next pass continues the same window. Cost: at most one extra complete pass per restart (about one per three hours).

## Expected saving (estimate, not yet measured on production)

Only the batch rewrites change. With database WAL at about 120-190 GB a day and this function at about 37% of it
(about 44-70 GB a day), and the model's ratios applied to it: a 30-minute gap saves about 84% of it (about 37-59 GB a
day), a 60-minute gap about 93% (about 41-65 GB a day). Caveat, read today: while statistics expiry is behind (as it
was at 19:23 UTC, about one hour behind and deleting its 1,000-row cap every pass), passes are not complete, the gap
does not hold, and each continuation pass still retires whatever qualified since the last one. The saving is real
only once statistics expiry has caught up. Splitting statistics expiry from retirement needs a database change and is
a follow-up, not part of this engine-only change.

## How to switch it on (lead only, after the serving engine carries this code)

Precondition: the serving engine must carry the key. An engine without it refuses the whole published version and
keeps its last good one (snapshot.ts), so publishing early blocks every other setting too. Check
`curl -s https://engine.smarter.poker/health` reports a `releaseSha` that contains this change.

1. `SELECT public.fn_ca_engine_runtime_settings_current();` and write its settings object to `settings.json`, adding
   `"horseAdaptiveJournal.minRetirementPassGapMs": 1800000` (30 minutes; 3600000 for an hour).
2. From `server/`: `npx tsx scripts/runtime-settings-publish.ts --check settings.json`.
3. `npx tsx scripts/runtime-settings-publish.ts --sql settings.json --note "<why>"` for a reviewed migration, or
   `--publish settings.json --note "<why>" --actor "<who>"`.
4. Read back after a few minutes: the rate of `fn_prune_horse_adaptive_journal` calls and its WAL in
   `extensions.pg_stat_statements`, and `n_tup_upd` of `horse_adaptive_observation_batches` in `pg_stat_user_tables`.

## How to switch it off or undo it

- Off: publish without the key (or with 1000), or `npx tsx scripts/runtime-settings-publish.ts --rollback <previous
version> --note "<why>" --actor "<who>"`. Engines read it within 30 seconds; the next pass follows today's pace.
- Undo the code: revert this change (registry key, `retirementPace.ts`, the loop's one call, the worker message);
  publish a version without the key BEFORE the engine without it serves, or that engine refuses the version.

## Files

- `server/src/services/horseAdaptiveJournal/retirementPace.ts` (new, a leaf: the setting, the complete-pass rule)
- `server/src/services/horseAdaptiveJournal/loop.ts` (one call at the adaptive owner's next deadline)
- `server/src/services/horseAdaptiveJournal/worker.ts` (holds the posted value)
- `server/src/services/HorseAdaptiveJournalWorker.ts` (posts it)
- `server/src/engine/runtimeSettings/registry.ts` and its compiled-defaults law test
- Tests: `retirementPace.test.ts`, law `aRetirementPaceChangesTimingOnly.law.test.ts`
