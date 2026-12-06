/**
 * PRE-DDL TRANSIENT LOCK-CONTENTION BACKOFF & BOUNDED 55P03 RECOVERY
 *
 * Before opening BEGIN on a migration that alters or locks an existing table,
 * performs a read-only check on pg_locks + pg_stat_activity for conflicting
 * active locks (AccessExclusiveLock, ShareLock, ExclusiveLock, or long-running
 * DDL / autovacuum / maintenance) on the migration's target tables.
 *
 * If a conflicting lock is actively held, waits with ZERO open transaction and
 * ZERO locks held before opening BEGIN, logging blocking PID and wait_event
 * cleanly:
 * - Non-autovacuum / gameplay blockers: fast bounded cap
 *   (PRE_DDL_LOCK_MAX_CHECKS = 3 checks x PRE_DDL_LOCK_INTERVAL_MS = 5000ms = 15s).
 * - Autovacuum / maintenance-only blockers (backend_type matching /autovacuum/i
 *   or query matching /^\s*(VACUUM|ANALYZE)\b/i holding ShareUpdateExclusiveLock):
 *   expanded pre-BEGIN budget (PRE_DDL_LOCK_AUTOVACUUM_MAX_CHECKS = 36 checks x
 *   5000ms = 180s), reverting immediately to the fast cap if any non-autovacuum
 *   blocker appears.
 *
 * For ordinary single-transaction migrations, executeWithLockTimeoutRetry also
 * provides bounded transient SQLSTATE 55P03 (lock_timeout) recovery after a
 * clean ROLLBACK (zero committed work): up to 2 retries (10s, 20s backoff)
 * with a fresh pre-DDL lock wait and admission/freeze re-check before each
 * retry. Non-55P03 errors, committed work, and aborted/frozen runs never retry.
 */

export const PRE_DDL_LOCK_MAX_CHECKS = 3;
export const PRE_DDL_LOCK_AUTOVACUUM_MAX_CHECKS = 36;
export const PRE_DDL_LOCK_INTERVAL_MS = 5_000;
export const PRE_DDL_LOCK_QUERY_TIMEOUT_MS = 2_000;

export const LOCK_TIMEOUT_RETRY_BACKOFFS_MS = Object.freeze([10_000, 20_000]);
export const LOCK_TIMEOUT_MAX_RETRIES = LOCK_TIMEOUT_RETRY_BACKOFFS_MS.length;

export const PRE_DDL_LOCK_CHECK_SQL = `
SELECT
  l.pid,
  l.relation::regclass::text AS relation,
  l.mode,
  COALESCE(a.wait_event_type, '') AS wait_event_type,
  COALESCE(a.wait_event, '') AS wait_event,
  COALESCE(a.state, '') AS state,
  COALESCE(a.backend_type, '') AS backend_type,
  COALESCE(a.application_name, '') AS application_name,
  LEFT(COALESCE(a.query, ''), 120) AS query,
  EXTRACT(EPOCH FROM (clock_timestamp() - COALESCE(a.query_start, a.xact_start, clock_timestamp())))::integer AS age_seconds
FROM pg_catalog.pg_locks l
JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
WHERE l.locktype = 'relation'
  AND l.database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
  AND l.relation = ANY(
    ARRAY(
      SELECT to_regclass(t)
      FROM unnest($1::text[]) AS t
      WHERE to_regclass(t) IS NOT NULL
    )
  )
  AND l.pid IS DISTINCT FROM pg_catalog.pg_backend_pid()
  AND l.granted = true
  AND (
    l.mode IN ('AccessExclusiveLock', 'ShareLock', 'ExclusiveLock')
    OR (a.backend_type = 'autovacuum worker' AND a.query ILIKE '%to prevent wraparound%')
    OR (
      l.mode = 'ShareUpdateExclusiveLock'
      AND a.state = 'active'
      AND (
        a.backend_type ILIKE '%autovacuum%'
        OR a.query ~* '^\\s*(VACUUM|ANALYZE)\\b'
        OR (
          a.query_start < clock_timestamp() - interval '5 seconds'
          AND a.query ~* '^\\s*(ALTER|CREATE\\s+INDEX|REINDEX|CLUSTER)\\b'
        )
      )
    )
  )
ORDER BY l.pid, l.relation;
`.trim();

const NAME_RE = String.raw`((?:"?[A-Za-z_][A-Za-z0-9_$]*"?\.)?"?[A-Za-z_][A-Za-z0-9_$]*"?)`;
const SAFE_QUALIFIED = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

function qualifyTable(raw) {
  const clean = String(raw || '')
    .replace(/"/g, '')
    .trim()
    .toLowerCase();
  if (!clean) return null;
  const full = clean.includes('.') ? clean : `public.${clean}`;
  if (full.startsWith('pg_temp.')) return null;
  return SAFE_QUALIFIED.test(full) ? full : null;
}

/**
 * Strip SQL comments, single-quoted string literals, and CREATE FUNCTION /
 * PROCEDURE bodies while descending into DO blocks so only install-time
 * table-locking DDL targets are returned.
 */
function installTimeDdlText(sql) {
  const s = String(sql);
  let out = '';
  let i = 0;
  let stmtStart = 0;
  while (i < s.length) {
    const c = s[i];
    const n = s[i + 1];
    if (c === '-' && n === '-') {
      const e = s.indexOf('\n', i);
      i = e < 0 ? s.length : e;
      continue;
    }
    if (c === '/' && n === '*') {
      const e = s.indexOf('*/', i + 2);
      i = e < 0 ? s.length : e + 2;
      out += ' ';
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      for (;;) {
        const k = s.indexOf("'", j);
        if (k < 0) {
          j = s.length;
          break;
        }
        if (s[k + 1] === "'") {
          j = k + 2;
          continue;
        }
        j = k + 1;
        break;
      }
      out += "''";
      i = j;
      continue;
    }
    if (c === '$' && !/[A-Za-z0-9_$]/.test(s[i - 1] ?? ' ')) {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i, i + 80));
      if (m) {
        const tag = m[0];
        const close = s.indexOf(tag, i + tag.length);
        const body = s.slice(i + tag.length, close < 0 ? s.length : close);
        const stmtHeader = out.slice(stmtStart).trim();
        if (/^DO\b/i.test(stmtHeader)) {
          out = out.slice(0, stmtStart) + ' ' + installTimeDdlText(body) + ';';
          stmtStart = out.length;
        } else if (/^CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b/i.test(stmtHeader)) {
          out = out.slice(0, stmtStart);
        } else {
          out += '$$';
        }
        i = close < 0 ? s.length : close + tag.length;
        continue;
      }
    }
    if (c === ';') stmtStart = out.length + 1;
    out += c;
    i++;
  }
  return out;
}

/**
 * Extract schema-qualified target tables that install-time DDL in `sql` will
 * alter or lock.
 */
export function extractLockTargetTables(sql) {
  const text = installTimeDdlText(sql);
  const targets = new Set();
  const add = (raw) => {
    const q = qualifyTable(raw);
    if (q) targets.add(q);
  };

  const singleTablePatterns = [
    new RegExp(`\\bALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${NAME_RE}`, 'gi'),
    new RegExp(
      `\\bCREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:[A-Za-z0-9_"]+\\s+)?ON\\s+(?:ONLY\\s+)?${NAME_RE}`,
      'gi'
    ),
    new RegExp(
      `\\bCREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?TRIGGER\\s+[A-Za-z0-9_"]+\\s+(?:BEFORE|AFTER|INSTEAD\\s+OF)\\s+[^;]*?\\bON\\s+${NAME_RE}`,
      'gi'
    ),
    new RegExp(
      `\\bDROP\\s+TRIGGER\\s+(?:IF\\s+EXISTS\\s+)?[A-Za-z0-9_"]+\\s+ON\\s+${NAME_RE}`,
      'gi'
    ),
    new RegExp(`\\bREINDEX\\s+TABLE\\s+(?:CONCURRENTLY\\s+)?${NAME_RE}`, 'gi'),
    new RegExp(`\\bCLUSTER\\s+(?:VERBOSE\\s+)?${NAME_RE}`, 'gi'),
  ];
  for (const re of singleTablePatterns) {
    for (const m of text.matchAll(re)) add(m[1]);
  }

  // Multi-table statements: DROP TABLE ..., TRUNCATE [TABLE] ..., LOCK [TABLE] ...
  const multiPatterns = [
    /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([^;]+)/gi,
    /\bTRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?([^;]+)/gi,
    /\bLOCK\s+(?:TABLE\s+)?(?:ONLY\s+)?([^;]+)/gi,
  ];
  for (const re of multiPatterns) {
    for (const m of text.matchAll(re)) {
      const head = m[1]
        .replace(
          /\b(?:IN\s+[A-Z ]+\s+MODE|NOWAIT|CASCADE|RESTRICT|RESTART\s+IDENTITY|CONTINUE\s+IDENTITY)\b[\s\S]*/i,
          ''
        )
        .trim();
      for (const item of head.split(',')) {
        const nm = new RegExp(`^(?:ONLY\\s+)?${NAME_RE}$`, 'i').exec(item.trim());
        if (nm) add(nm[1]);
      }
    }
  }

  return [...targets];
}

function formatBlocker(row) {
  const wait =
    row.wait_event_type || row.wait_event
      ? `${row.wait_event_type || 'none'}:${row.wait_event || 'none'}`
      : 'none';
  return (
    `pid=${row.pid} relation=${row.relation} mode=${row.mode} ` +
    `wait_event=${wait} state=${row.state || 'unknown'} backend=${row.backend_type || 'unknown'} ` +
    `age=${row.age_seconds ?? 0}s`
  );
}

/**
 * True when a blocking lock row is strictly an autovacuum / maintenance worker
 * (backend_type matching /autovacuum/i or query matching /^\s*(VACUUM|ANALYZE)\b/i)
 * holding ShareUpdateExclusiveLock.
 */
export function isAutovacuumMaintenanceBlocker(row) {
  if (!row || typeof row !== 'object') return false;
  if (String(row.mode ?? '') !== 'ShareUpdateExclusiveLock') return false;
  const backendType = String(row.backend_type ?? '');
  const query = String(row.query ?? '');
  return /autovacuum/i.test(backendType) || /^\s*(?:VACUUM|ANALYZE)\b/i.test(query);
}

/**
 * True only for PostgreSQL SQLSTATE 55P03 (lock_not_available / lock timeout).
 * Never matches statement_timeout (57014), guard/invariant refusals (55000,
 * 42501, P0001), syntax errors (42601), transaction_timeout (25P04), or
 * transport disconnects (08*, 57P01/02/03, missing code).
 */
export function isRetryableLockTimeoutError(err) {
  return Boolean(err && typeof err === 'object' && String(err.code ?? '') === '55P03');
}

function boundedIntOption(optVal, envName, min, max, fallback) {
  const raw =
    optVal !== undefined && optVal !== null
      ? optVal
      : process.env[envName] !== undefined && process.env[envName] !== ''
        ? process.env[envName]
        : fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function resolveRetryBackoffs(backoffsMs, maxRetries) {
  const maxBackoffMs = Math.max(...LOCK_TIMEOUT_RETRY_BACKOFFS_MS);
  let schedule = [...LOCK_TIMEOUT_RETRY_BACKOFFS_MS];
  if (Array.isArray(backoffsMs)) {
    schedule = backoffsMs.slice(0, LOCK_TIMEOUT_MAX_RETRIES).map((v, i) => {
      const n = Number(v);
      return Number.isFinite(n)
        ? Math.max(0, Math.min(maxBackoffMs, Math.trunc(n)))
        : LOCK_TIMEOUT_RETRY_BACKOFFS_MS[i];
    });
  } else if (
    process.env.APPLY_LOCK_TIMEOUT_RETRY_BACKOFFS_MS !== undefined &&
    process.env.APPLY_LOCK_TIMEOUT_RETRY_BACKOFFS_MS !== ''
  ) {
    const parts = process.env.APPLY_LOCK_TIMEOUT_RETRY_BACKOFFS_MS.split(',')
      .map((s) => s.trim())
      .filter((s) => s !== '');
    if (parts.length > 0) {
      schedule = parts.slice(0, LOCK_TIMEOUT_MAX_RETRIES).map((s, i) => {
        const n = Number(s);
        return Number.isFinite(n)
          ? Math.max(0, Math.min(maxBackoffMs, Math.trunc(n)))
          : LOCK_TIMEOUT_RETRY_BACKOFFS_MS[i];
      });
    }
  }
  const limit = boundedIntOption(
    maxRetries,
    'APPLY_LOCK_TIMEOUT_MAX_RETRIES',
    0,
    LOCK_TIMEOUT_MAX_RETRIES,
    schedule.length
  );
  return schedule.slice(0, limit);
}

/**
 * Check for active conflicting locks on target tables before opening BEGIN.
 * Holds ZERO open transaction and ZERO locks while waiting.
 *
 * - Non-autovacuum / gameplay blockers: fast bounded cap
 *   (`maxChecks` x `intervalMs`, default 3 x 5s = 15s).
 * - Autovacuum / maintenance-only blockers (all observed rows satisfy
 *   `isAutovacuumMaintenanceBlocker`): expanded pre-BEGIN wait budget
 *   (`maxAutovacuumChecks` x `intervalMs`, default 36 x 5s = 180s).
 *   If any non-autovacuum blocker appears on a subsequent check, the cap
 *   reverts immediately to `maxChecks`.
 */
export async function waitForPreDdlLocks(client, sql, opts = {}) {
  const targetTables = extractLockTargetTables(sql);
  if (targetTables.length === 0) {
    return {
      checked: false,
      cleared: true,
      checks: 0,
      waitedMs: 0,
      targetTables: [],
      blockers: [],
      autovacuumOnly: false,
    };
  }

  const maxChecks = boundedIntOption(
    opts.maxChecks,
    'APPLY_PRE_DDL_LOCK_MAX_CHECKS',
    1,
    PRE_DDL_LOCK_MAX_CHECKS,
    PRE_DDL_LOCK_MAX_CHECKS
  );
  const maxAutovacuumChecks = boundedIntOption(
    opts.maxAutovacuumChecks,
    'APPLY_PRE_DDL_LOCK_AUTOVACUUM_MAX_CHECKS',
    maxChecks,
    PRE_DDL_LOCK_AUTOVACUUM_MAX_CHECKS,
    PRE_DDL_LOCK_AUTOVACUUM_MAX_CHECKS
  );
  const intervalMs = boundedIntOption(
    opts.intervalMs,
    'APPLY_PRE_DDL_LOCK_INTERVAL_MS',
    0,
    PRE_DDL_LOCK_INTERVAL_MS,
    PRE_DDL_LOCK_INTERVAL_MS
  );
  const queryTimeoutMs = Number(opts.queryTimeoutMs ?? PRE_DDL_LOCK_QUERY_TIMEOUT_MS);
  const log = opts.log ?? ((msg) => console.log(msg));
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

  let waitedMs = 0;
  let lastBlockers = [];
  let checksDone = 0;
  let autovacuumOnly = false;
  let effectiveMaxChecks = maxChecks;

  for (let check = 1; ; check++) {
    checksDone = check;
    let rows;
    try {
      const res = await client.query({
        text: PRE_DDL_LOCK_CHECK_SQL,
        values: [targetTables],
        query_timeout: queryTimeoutMs,
      });
      rows = Array.isArray(res?.rows) ? res.rows : [];
    } catch (e) {
      log(
        `[apply] pre-DDL lock check skipped (${e?.message || 'query failed'}); proceeding with single transaction attempt`
      );
      return {
        checked: true,
        cleared: false,
        checks: check,
        waitedMs,
        targetTables,
        blockers: lastBlockers,
        autovacuumOnly,
        error: e?.message || String(e),
      };
    }

    if (rows.length === 0) {
      if (check > 1) {
        log(
          `[apply] pre-DDL lock contention cleared after ${waitedMs}ms (${check - 1} wait(s)); opening single transaction`
        );
      }
      return {
        checked: true,
        cleared: true,
        checks: check,
        waitedMs,
        targetTables,
        blockers: [],
        autovacuumOnly,
      };
    }

    lastBlockers = rows;
    const allMaintenance = rows.every(isAutovacuumMaintenanceBlocker);
    autovacuumOnly = allMaintenance;
    effectiveMaxChecks = allMaintenance ? maxAutovacuumChecks : maxChecks;

    if (check > effectiveMaxChecks) {
      break;
    }

    log(
      `[apply] pre-DDL lock contention check ${check}/${effectiveMaxChecks}` +
        `${allMaintenance ? ' (autovacuum/maintenance)' : ''} on [${targetTables.join(', ')}]: ` +
        `${rows.map(formatBlocker).join('; ')} — backing off ${intervalMs}ms before BEGIN`
    );
    await sleep(intervalMs);
    waitedMs += intervalMs;

    if (check >= effectiveMaxChecks) {
      break;
    }
  }

  log(
    `[apply] pre-DDL lock contention persisted after ${checksDone} checks (${waitedMs}ms max); ` +
      `proceeding to single transaction attempt (database lock_timeout will enforce): ` +
      lastBlockers.map(formatBlocker).join('; ')
  );
  return {
    checked: true,
    cleared: false,
    checks: checksDone,
    waitedMs,
    targetTables,
    blockers: lastBlockers,
    autovacuumOnly,
  };
}

/**
 * Bounded transient SQLSTATE 55P03 (lock_timeout) recovery for an ordinary
 * single-transaction migration.
 *
 * When `send()` rolls back cleanly with PostgreSQL SQLSTATE 55P03 (zero
 * committed work), issues `ROLLBACK` on the session to clear aborted
 * transaction state, re-checks admission/freeze/abort guards, sleeps the
 * bounded backoff (default [10s, 20s] — max 2 retries), runs
 * `waitForPreDdlLocks` again, and retries `send()`.
 *
 * NEVER retries:
 * - non-55P03 errors (57014, 55000, 42501, 42601, P0001, 25P04, 08*, etc.)
 * - after any committed work (`hasCommittedWork() === true`)
 * - when aborted (`signal?.aborted === true`) or blocked/frozen (`canRetry()` not ok)
 * - if `ROLLBACK` itself fails (broken transport -> surface error as UNKNOWN)
 */
export async function executeWithLockTimeoutRetry({
  client,
  sql,
  send,
  canRetry = async () => ({ ok: true }),
  hasCommittedWork = () => false,
  signal = null,
  backoffsMs,
  maxRetries,
  waitOptions = {},
  waitFn = waitForPreDdlLocks,
  log = (msg) => console.log(msg),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const schedule = resolveRetryBackoffs(backoffsMs, maxRetries);
  let attempt = 0;

  for (;;) {
    try {
      const result = await send();
      return { attempts: attempt + 1, retries: attempt, result };
    } catch (err) {
      if (!isRetryableLockTimeoutError(err)) {
        throw err;
      }
      if (attempt >= schedule.length) {
        log(
          `[apply] transient 55P03 lock timeout persisted after ${attempt} retry attempt(s); giving up`
        );
        throw err;
      }
      if (signal?.aborted) {
        log('[apply] transient 55P03 lock timeout not retried: invocation aborted');
        throw err;
      }
      if (typeof hasCommittedWork === 'function' ? hasCommittedWork() : Boolean(hasCommittedWork)) {
        log('[apply] transient 55P03 lock timeout not retried: prior work was already committed');
        throw err;
      }

      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        log(
          `[apply] transient 55P03 rollback failed (${rollbackErr?.message || rollbackErr}); aborting without retry`
        );
        throw rollbackErr;
      }

      const preSleepAdmission = await canRetry();
      if (!preSleepAdmission?.ok) {
        log(
          `[apply] transient 55P03 lock timeout not retried (${preSleepAdmission?.reason || 'blocked'})`
        );
        throw err;
      }

      const backoffMs = schedule[attempt];
      const nextRetry = attempt + 1;
      log(
        `[apply] transient 55P03 lock timeout rolled back cleanly (zero committed work); ` +
          `retry ${nextRetry}/${schedule.length} after ${backoffMs}ms backoff + pre-DDL lock wait`
      );
      await sleep(backoffMs);

      if (signal?.aborted) {
        log('[apply] transient 55P03 retry aborted after backoff sleep');
        throw err;
      }

      const postSleepAdmission = await canRetry();
      if (!postSleepAdmission?.ok) {
        log(
          `[apply] transient 55P03 retry canceled after backoff (${postSleepAdmission?.reason || 'blocked'})`
        );
        throw err;
      }

      await waitFn(client, sql, { log, sleep, ...waitOptions });

      if (signal?.aborted) {
        log('[apply] transient 55P03 retry aborted after pre-DDL lock wait');
        throw err;
      }

      const postWaitAdmission = await canRetry();
      if (!postWaitAdmission?.ok) {
        log(
          `[apply] transient 55P03 retry canceled after pre-DDL lock wait (${postWaitAdmission?.reason || 'blocked'})`
        );
        throw err;
      }

      attempt += 1;
    }
  }
}
