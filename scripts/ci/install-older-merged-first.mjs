#!/usr/bin/env node
/**
 * AN OLDER MERGED MIGRATION INSTALLS FIRST, BY CONSTRUCTION
 * (incident 90972d77, 2026-11-21).
 *
 * Every merged migration file gets its own Apply Merged Migration run, and
 * that workflow's queue step runs them one at a time in RUN-ID order, which is
 * DISPATCH order. Dispatch order is not version order: merges held behind the
 * same boundary wake together, and at 04:15 UTC on 2026-11-21 the run for
 * 20261121024624 was created before the run for 20261121005533, installed
 * first, and 20261121005533's own chain guard then refused it.
 *
 * PR #11619 answered with a dispatcher-side wait (await-older-merged-applies)
 * bounded at 300 s. That made the race rarer, not impossible: an older run
 * slower than the budget, or an older dispatch that had not been sent yet,
 * still inverted the order. This replaces it with a rule that does not depend
 * on any clock:
 *
 *   When a run is asked to install version V, it first installs every OLDER
 *   ordinary migration on main that production does not hold, oldest first,
 *   each exactly once through the same applier (apply-recorded-migration.mjs),
 *   and only then V.
 *
 * Because the applier runs are already serialized (the queue step), whichever
 * run reaches the database first installs the older file before the newer one.
 * The older file's own run later answers ALREADY-APPLIED and sends nothing.
 * tests/an-older-merged-migration-installs-first.law.test.ts proves this for
 * every dispatch order.
 *
 * WHAT COUNTS AS "OLDER AND PENDING" (pendingOlderFiles):
 *   - a 14-digit migration file in supabase/migrations on this checkout of
 *     main, with ORDER_FLOOR <= version < V;
 *   - not held by production the way the applier itself reads it (version, or
 *     name, or the name's 55-character truncation), so this never picks a file
 *     the applier would answer ALREADY-APPLIED;
 *   - not a "-- @install-window: daily-maintenance" file: those stay QUEUED for
 *     the 04:00 window route and are never sent here, exactly as before, and
 *     they do not hold a later ordinary file back (only the files' own chain
 *     guards decide that, unchanged);
 *   - not marked "SUPERSEDED BY <version>": such a file must never run
 *     (check-migrations-are-live.mjs supersededBy, the applier's own parser).
 *
 * ORDER_FLOOR. Before November 2026 some migrations were recorded under a
 * version or name Supabase stamped, not the file's own (the reason
 * check-migrations-are-live.mjs does not trust names). Re-sending one of those
 * would apply it twice. 20261110000000 is the first version wholly inside the
 * era of migration-install-watch (20261109182123), which pages any merged
 * ordinary file that is neither installed by its exact version, retired nor
 * superseded; every file from the floor on is therefore installed, queued for
 * the window, superseded, or already paging.
 *
 * OUTCOMES (CLAUDE.md 10.86 rule 1), the applier's own codes:
 *   0  every older file APPLIED or ALREADY-APPLIED (or none was pending);
 *      the workflow then installs V.
 *   1  REFUSED: an older file was refused, or production's history could not
 *      be read, or more than MAX_OLDER files are pending. V is NOT sent: sending
 *      it would be exactly the inversion this exists to prevent. The fix for a
 *      refused older file is the file (fix it in place, or mark it SUPERSEDED BY
 *      its successor), never sending V over it.
 *   3  UNKNOWN: an older file's outcome is unknown. V is not sent.
 *
 * Not a watcher, timer, retry or repair job (CLAUDE.md 10.11, 10.12): it runs
 * only inside a dispatched applier run, sends each file at most once, and
 * retries nothing.
 *
 * usage: DATABASE_URL=... node scripts/ci/install-older-merged-first.mjs \
 *          --migration <file> --ssl-root-cert <path> [--dry-run]
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { supersededBy } from './check-migrations-are-live.mjs';
import { declaresMaintenanceWindow } from './maintenance-window-migrations.mjs';
import {
  inReleaseSchemaFreeze,
  threeHourlyDeferralWindow,
  THREE_HOURLY_PRE_CUTOFF_DEFER_MINUTES,
} from './merged-migration-dispatch.mjs';
import { declaredCutoverCadence } from './release-freeze-admission.mjs';

export const ORDER_FLOOR = '20261110000000';
// One run installs at most this many older files before V, so the applier
// job's 35-minute timeout (queue 15 + one DDL admission wait 12 + sends) holds.
// A longer backlog is REFUSED with nothing sent and names the oldest file:
// dispatching that one first drains the backlog in order.
export const MAX_OLDER = 5;
const FILE = /^(\d{14})_([a-z0-9_]+)\.sql$/;

/**
 * The older ordinary files production does not hold, oldest first.
 * `installed` is the rows of supabase_migrations.schema_migrations ({version, name}).
 */
export function pendingOlderFiles({ target, files, readSql, installed }) {
  const t = FILE.exec(target);
  if (!t) throw new Error(`"${target}" is not a migration filename`);
  const versions = new Set();
  const names = new Set();
  for (const r of installed) {
    versions.add(String(r.version));
    names.add(String(r.name));
  }
  const install = [];
  const windowQueued = [];
  const superseded = [];
  for (const f of [...files].sort()) {
    const m = FILE.exec(f);
    if (!m) continue;
    const [, version, slug] = m;
    if (version < ORDER_FLOOR || version >= t[1]) continue;
    if (versions.has(version) || names.has(slug) || names.has(slug.slice(0, 55))) continue;
    const sql = readSql(f);
    if (supersededBy(sql, files)) {
      superseded.push(f);
      continue;
    }
    if (declaresMaintenanceWindow(sql)) {
      windowQueued.push(f);
      continue;
    }
    install.push(f);
  }
  return { install, windowQueued, superseded };
}

/**
 * Send each older pending file once, oldest first, through `send` (the
 * applier); stop at the first that does not install. Returns the run's code:
 * 0 means the target may be sent next, anything else means it must not be.
 */
export function installOlderFirst({ target, plan, send, log }) {
  if (plan.install.length === 0) {
    log(`[order] no older ordinary migration is pending; installing ${target}.`);
    return 0;
  }
  if (plan.install.length > MAX_OLDER) {
    log(
      `[order] REFUSED: ${plan.install.length} older migrations are pending (${plan.install.join(', ')}), more than one run installs (${MAX_OLDER}). Nothing was sent. Dispatch apply-merged-migration for ${plan.install[0]} first; each run installs the oldest pending files in order.`
    );
    return 1;
  }
  log(
    `[order] ${plan.install.length} older migration(s) pending; installing them first, oldest first: ${plan.install.join(', ')}`
  );
  for (const f of plan.install) {
    log(`[order] --- older ${f} ---`);
    const code = send(f);
    if (code !== 0) {
      const verdict = code === 1 ? 'REFUSED' : 'UNKNOWN';
      log(
        `[order] ${verdict}: older ${f} did not install (exit ${code}), so ${target} was NOT sent: installing it over a missing older file is the inversion this order prevents. Fix ${f} in place or mark it SUPERSEDED BY its successor; its fix's run then installs both in order.`
      );
      return code === 1 ? 1 : 3;
    }
  }
  log(`[order] every older pending migration is installed; installing ${target}.`);
  return 0;
}

/** Format epoch ms as a 14-digit UTC migration version string (YYYYMMDDHHMMSS). */
export function utcVersionAt(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    String(d.getUTCFullYear()) +
    pad(d.getUTCMonth() + 1) +
    pad(d.getUTCDate()) +
    pad(d.getUTCHours()) +
    pad(d.getUTCMinutes()) +
    pad(d.getUTCSeconds())
  );
}

/**
 * Newer already-merged ordinary migrations on main that were stranded behind a
 * broken head-of-queue migration (incidents 13ba4d28 / c1b92486, 2026-12-02:
 * fixing 20261202003500..20261202003520 left 20261202013927 stranded past the
 * 23:45 Chicago freeze, blocking Backup certification and causing the 4 AM
 * cutover miss).
 *
 * Safety boundaries:
 *   - Never drains inside the 23:45-04:15 Chicago nightly freeze without an
 *     explicit outage override.
 *   - Inside a three-hourly pre-cutoff deferral window without an override,
 *     only drains migrations whose version timestamp strictly predates the
 *     deferral start (already merged before the hold, stranded behind an older
 *     head-of-queue failure); never steals a newly-merged deferred migration.
 *   - Never touches window-queued or SUPERSEDED files.
 */
export function pendingNewerDrainFiles({
  target,
  files,
  readSql,
  installed,
  nowMs = Date.now(),
  override = '',
  cadence = declaredCutoverCadence(),
}) {
  const t = FILE.exec(target);
  if (!t) throw new Error(`"${target}" is not a migration filename`);
  const hasOverride = Boolean(String(override || '').trim());
  if (!hasOverride && inReleaseSchemaFreeze(nowMs)) {
    return {
      install: [],
      windowQueued: [],
      superseded: [],
      deferredByCycle: [],
      heldByFreeze: true,
    };
  }
  const cycleWin =
    !hasOverride && cadence === 'three-hourly' ? threeHourlyDeferralWindow(nowMs) : null;
  const deferralStartVersion = cycleWin
    ? utcVersionAt(cycleWin.cycleStartMs - THREE_HOURLY_PRE_CUTOFF_DEFER_MINUTES * 60_000)
    : null;

  const versions = new Set();
  const names = new Set();
  for (const r of installed) {
    versions.add(String(r.version));
    names.add(String(r.name));
  }
  const install = [];
  const windowQueued = [];
  const superseded = [];
  const deferredByCycle = [];
  for (const f of [...files].sort()) {
    const m = FILE.exec(f);
    if (!m) continue;
    const [, version, slug] = m;
    if (version < ORDER_FLOOR || version <= t[1]) continue;
    if (versions.has(version) || names.has(slug) || names.has(slug.slice(0, 55))) continue;
    const sql = readSql(f);
    if (supersededBy(sql, files)) {
      superseded.push(f);
      continue;
    }
    if (declaresMaintenanceWindow(sql)) {
      windowQueued.push(f);
      continue;
    }
    if (deferralStartVersion && version >= deferralStartVersion) {
      deferredByCycle.push(f);
      continue;
    }
    install.push(f);
  }
  return { install, windowQueued, superseded, deferredByCycle, heldByFreeze: false };
}

/**
 * Drain stranded newer pending migrations after `target` succeeded, oldest
 * first, capped at MAX_OLDER per run so the job timeout always holds.
 */
export function drainNewerBlocked({ target, plan, send, log }) {
  if (plan.heldByFreeze) {
    log(
      `[drain] nightly release schema freeze is active; leaving any newer pending migrations after ${target} for the post-freeze window.`
    );
    return 0;
  }
  if (plan.install.length === 0) {
    if (plan.deferredByCycle?.length) {
      log(
        `[drain] no pre-deferral stranded migration after ${target} (${plan.deferredByCycle.length} newer file(s) stay held for the active cutover cycle: ${plan.deferredByCycle.join(', ')}).`
      );
    } else {
      log(`[drain] no newer stranded ordinary migration pending after ${target}.`);
    }
    return 0;
  }
  const batch = plan.install.slice(0, MAX_OLDER);
  const remaining = plan.install.length - batch.length;
  log(
    `[drain] ${plan.install.length} stranded newer ordinary migration(s) pending after ${target}; draining ${batch.length} oldest first: ${batch.join(', ')}${remaining > 0 ? ` (${remaining} more left for next run)` : ''}`
  );
  for (const f of batch) {
    log(`[drain] --- newer ${f} ---`);
    const code = send(f);
    if (code !== 0) {
      const verdict = code === 1 ? 'REFUSED' : 'UNKNOWN';
      log(
        `[drain] ${verdict}: newer ${f} did not install (exit ${code}); stopping drain so later migrations stay in version order.`
      );
      return code === 1 ? 1 : 3;
    }
  }
  log(`[drain] drained ${batch.length} stranded newer migration(s) after ${target}.`);
  return 0;
}

async function readInstalled() {
  const conn = new URL(process.env.DATABASE_URL);
  const sslRoot = argValue('--ssl-root-cert');
  const ssl = { rejectUnauthorized: true };
  if (sslRoot && sslRoot !== 'system') ssl.ca = readFileSync(sslRoot, 'utf8');
  for (const key of ['sslmode', 'ssl', 'sslrootcert']) conn.searchParams.delete(key);
  const { default: pg } = await import('pg');
  const client = new pg.Client({
    connectionString: conn.toString(),
    ssl,
    application_name: 'install-older-merged-first',
  });
  await client.connect();
  try {
    // A plain SELECT, never list_migrations (CLAUDE.md section 2 rule 8).
    const { rows } = await client.query(
      'SELECT version, name FROM supabase_migrations.schema_migrations'
    );
    return rows;
  } finally {
    await client.end().catch(() => {});
  }
}

const args = process.argv.slice(2);
function argValue(n) {
  const i = args.indexOf(n);
  return i === -1 ? null : args[i + 1] || null;
}

async function main() {
  const target = argValue('--migration') || '';
  const dryRun = args.includes('--dry-run');
  const drainNewer = args.includes('--drain-newer');
  const override = argValue('--release-freeze-override') || '';
  const DIR = 'supabase/migrations';
  if (!FILE.exec(target)) {
    // The applier refuses a malformed name itself, with its own sentence.
    console.log(`[order] "${target}" is not a migration filename; the applier answers for it.`);
    return 0;
  }
  let installed;
  try {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    installed = await readInstalled();
  } catch (e) {
    console.log(
      `[${drainNewer ? 'drain' : 'order'}] REFUSED: could not read production's migration history (${e.message}), so whether ${drainNewer ? 'a newer stranded' : 'an older'} file is still pending is unread. Nothing was sent; dispatch again.`
    );
    return 1;
  }
  const files = readdirSync(DIR);
  const sendFile = (f) => {
    const r = spawnSync(
      process.execPath,
      [
        'scripts/ci/apply-recorded-migration.mjs',
        '--ssl-root-cert',
        argValue('--ssl-root-cert') || 'system',
        '--migration',
        f,
        ...(dryRun ? ['--dry-run'] : []),
        ...(override ? ['--release-freeze-override', override] : []),
      ],
      { stdio: 'inherit' }
    );
    return r.status === null ? 3 : r.status;
  };
  if (drainNewer) {
    const plan = pendingNewerDrainFiles({
      target,
      files,
      readSql: (f) => readFileSync(join(DIR, f), 'utf8'),
      installed,
      override,
    });
    for (const f of plan.windowQueued)
      console.log(`[drain] newer ${f} is QUEUED for the daily maintenance window; not sent here.`);
    for (const f of plan.superseded)
      console.log(`[drain] newer ${f} is marked SUPERSEDED; it never installs.`);
    return drainNewerBlocked({
      target,
      plan,
      log: (m) => console.log(m),
      send: sendFile,
    });
  }
  const plan = pendingOlderFiles({
    target,
    files,
    readSql: (f) => readFileSync(join(DIR, f), 'utf8'),
    installed,
  });
  for (const f of plan.windowQueued)
    console.log(`[order] older ${f} is QUEUED for the daily maintenance window; not sent here.`);
  for (const f of plan.superseded)
    console.log(`[order] older ${f} is marked SUPERSEDED; it never installs.`);
  return installOlderFirst({
    target,
    plan,
    log: (m) => console.log(m),
    send: sendFile,
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      // Something failed before or between sends; an older file may have been sent.
      console.log(
        `[order] UNKNOWN: ${e?.message || e}. Inspect schema_migrations before another dispatch.`
      );
      process.exit(3);
    }
  );
}
