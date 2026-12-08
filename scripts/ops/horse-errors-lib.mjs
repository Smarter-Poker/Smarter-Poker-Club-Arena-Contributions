// scripts/ops/horse-errors-lib.mjs
// THE ONE READ OF "DID THE HORSES ERR IN THIS WINDOW" (2026-12-08, PLO lead-16).
//
// Every "zero Horse errors" this lane reported until today was a count of public.horse_error_log alone, a table
// that has never held a row. A zero there says one thing (no coalesced fallback row was written); it does not say
// that no failure counter fired or that the running engine took no fallback. The read has THREE sources, and a
// report that names fewer than three has not read Horse errors:
//
//   1. errorLog   public.horse_error_log rows in the window (services/HorseErrorLog.ts: one row per type, reason,
//                 game and mode per minute, carrying `occurrences`).
//   2. receipts   public.horse_brain_flush_receipts in the window: the fires of every feature that names a failure
//                 (HORSE_ERROR_FEATURE_PATTERN). Per worker, per minute, per release: the durable record.
//   3. metrics    the running engine's /metrics counters poker_horse_decision_fallbacks_total and
//                 poker_horse_legalizer_degraded_total. They are since the last cutover (they reset when the engine
//                 restarts), so they say what the CURRENT process took, whatever the window.
//
// The three are returned apart and never summed into one number (they overlap: a fallback is a log row, a fire and a
// counter). The combined verdict is ERRORS when any source shows one, UNKNOWN when none shows one but a source could
// not be read or held nothing to read (no receipt in the window is not a zero), and CLEAN only when all three were
// read and all three are zero.
//
// Read-only: SELECTs and one GET. Pure functions plus readHorseErrors, which takes its database and HTTP readers
// from the caller (scripts/ops/horse-errors.mjs, horse-option-shadow-watch.mjs, shadow-read-report.mjs).

export const HORSE_ERROR_FEATURE_TERMS = Object.freeze([
  '_failed',
  '_threw',
  'exception',
  'illegal',
  'alarm',
  'breaker',
  'config_error',
  'self_disabled',
  // every liveness fallback counter: phase15_execution_fallback (the total) and its per-path forms
  // (phase15_worker_fallback_execution_fallback, phase15_fast_execution_fallback, ...)
  'execution_fallback',
  'horse_error_log_write_exception_seen',
]);
/** POSIX (PostgreSQL `~`) and JavaScript: the same alternation, no metacharacter in any term. */
export const HORSE_ERROR_FEATURE_PATTERN = `(${HORSE_ERROR_FEATURE_TERMS.join('|')})`;
const FEATURE_RE = new RegExp(HORSE_ERROR_FEATURE_PATTERN);
export function isHorseErrorFeature(feature) {
  return typeof feature === 'string' && FEATURE_RE.test(feature);
}

export const HORSE_ERROR_METRICS = Object.freeze([
  'poker_horse_decision_fallbacks_total',
  'poker_horse_legalizer_degraded_total',
]);
export const DEFAULT_METRICS_URL = 'https://engine.smarter.poker/metrics';

function isoOf(raw, label) {
  const ms = Date.parse(String(raw ?? ''));
  if (!Number.isFinite(ms))
    throw new Error(`${label} must be an ISO 8601 time, got ${String(raw)}`);
  return new Date(ms).toISOString();
}
const lit = (iso) => `'${iso}'::timestamptz`;

/**
 * The SELECTs of sources 1 and 2 for [since, until] (until omitted: no upper bound). Each is one statement that
 * starts with SELECT; `coverage` says how many receipts the window holds at all, so an empty window is not a zero.
 */
export function horseErrorQueries({ since, until = null }) {
  const from = isoOf(since, 'since');
  const to = until === null || until === undefined ? null : isoOf(until, 'until');
  if (to !== null && to < from) throw new Error('until is before since');
  const logWindow = `created_at >= ${lit(from)}${to ? ` AND created_at <= ${lit(to)}` : ''}`;
  const receiptWindow = `r.collected_at >= ${lit(from)}${to ? ` AND r.collected_at <= ${lit(to)}` : ''}`;
  return {
    errorLog: `SELECT error_type, context->>'reason' AS reason, count(*) AS log_rows, COALESCE(sum(CASE WHEN context->>'occurrences' ~ '^[0-9]{1,9}$' THEN (context->>'occurrences')::bigint ELSE 1 END), 0) AS occurrences, min(created_at) AS first_at, max(created_at) AS last_at FROM public.horse_error_log WHERE ${logWindow} GROUP BY 1, 2 ORDER BY 4 DESC, 1, 2;`,
    receipts: `SELECT e->>'feature' AS feature, sum((e->>'fires')::bigint) AS fires, count(DISTINCT r.worker_id) AS workers, count(DISTINCT r.source_release) AS releases, min(r.collected_at) AS first_at, max(r.collected_at) AS last_at FROM public.horse_brain_flush_receipts r, LATERAL jsonb_array_elements(r.fires) e WHERE ${receiptWindow} AND e->>'feature' ~ '${HORSE_ERROR_FEATURE_PATTERN}' GROUP BY 1 HAVING sum((e->>'fires')::bigint) > 0 ORDER BY 2 DESC, 1;`,
    coverage: `SELECT count(*) AS receipts, count(DISTINCT r.worker_id) AS workers, count(DISTINCT r.source_release) AS releases, min(r.collected_at) AS first_at, max(r.collected_at) AS last_at FROM public.horse_brain_flush_receipts r WHERE ${receiptWindow};`,
  };
}

const num = (v) => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Source 3 from the text of /metrics. A counter that the text does not carry is `absent` (the source is then not
 * read: an engine that does not export the counter has not said zero).
 */
export function parseHorseErrorMetrics(text) {
  const counters = {};
  for (const name of HORSE_ERROR_METRICS) counters[name] = { absent: true, total: 0, series: [] };
  let startedAt = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_:][A-Za-z0-9_:]*)(\{[^}]*\})?\s+(\S+)/.exec(line);
    if (!m) continue;
    const value = Number(m[3]);
    if (m[1] === 'process_start_time_seconds' && Number.isFinite(value) && value > 0) {
      startedAt = new Date(value * 1000).toISOString();
      continue;
    }
    const c = counters[m[1]];
    if (!c || !Number.isFinite(value)) continue;
    c.absent = false;
    c.total += value;
    if (value > 0) c.series.push({ labels: m[2] ?? '', value });
  }
  return { startedAt, counters };
}

/**
 * THE VERDICT of the three sources. Pure. `errorLogRows`, `receiptRows`, `coverageRows`: the rows of
 * horseErrorQueries (null or undefined: that query was not read). `metricsText`: the body of /metrics (null: not
 * read; `metricsError` then says why).
 */
export function evaluateHorseErrors({
  since,
  until = null,
  errorLogRows,
  receiptRows,
  coverageRows,
  metricsText = null,
  metricsError = null,
  metricsUrl = null,
}) {
  const reasons = [];
  const unread = [];

  const errorLog = { read: Array.isArray(errorLogRows), logRows: 0, occurrences: 0, byReason: [] };
  if (errorLog.read) {
    for (const r of errorLogRows) {
      const row = {
        errorType: String(r.error_type),
        reason: r.reason ?? null,
        logRows: num(r.log_rows),
        occurrences: num(r.occurrences),
        firstAt: r.first_at ?? null,
        lastAt: r.last_at ?? null,
      };
      errorLog.logRows += row.logRows;
      errorLog.occurrences += row.occurrences;
      errorLog.byReason.push(row);
    }
    if (errorLog.logRows > 0)
      reasons.push(`horse_error_log=${errorLog.occurrences} (${errorLog.logRows} rows)`);
  } else unread.push('horse_error_log not read');

  const cover = Array.isArray(coverageRows) ? (coverageRows[0] ?? {}) : null;
  const receipts = {
    read: Array.isArray(receiptRows) && cover !== null,
    receipts: num(cover?.receipts),
    workers: num(cover?.workers),
    releases: num(cover?.releases),
    firstAt: cover?.first_at ?? null,
    lastAt: cover?.last_at ?? null,
    fires: 0,
    features: [],
  };
  if (receipts.read) {
    for (const r of receiptRows) {
      const feature = String(r.feature);
      // the database filtered by the same pattern; a row that does not match it is not counted on its say-so
      if (!isHorseErrorFeature(feature)) continue;
      const fires = num(r.fires);
      if (!(fires > 0)) continue;
      receipts.fires += fires;
      receipts.features.push({
        feature,
        fires,
        workers: num(r.workers),
        releases: num(r.releases),
        firstAt: r.first_at ?? null,
        lastAt: r.last_at ?? null,
      });
    }
    receipts.features.sort((a, b) => b.fires - a.fires || a.feature.localeCompare(b.feature));
    if (receipts.fires > 0)
      reasons.push(
        `flush_receipts=${receipts.fires} (${receipts.features
          .slice(0, 5)
          .map((f) => `${f.feature}=${f.fires}`)
          .join(
            ', '
          )}${receipts.features.length > 5 ? `, +${receipts.features.length - 5} more` : ''})`
      );
    else if (receipts.receipts === 0) unread.push('no flush receipt in the window');
  } else unread.push('flush receipts not read');

  const metrics = {
    read: false,
    url: metricsUrl,
    error: metricsError ? String(metricsError) : null,
    startedAt: null,
    total: 0,
    counters: {},
  };
  if (typeof metricsText === 'string') {
    const parsed = parseHorseErrorMetrics(metricsText);
    metrics.startedAt = parsed.startedAt;
    const absent = [];
    for (const name of HORSE_ERROR_METRICS) {
      const c = parsed.counters[name];
      metrics.counters[name] = c.absent
        ? { absent: true, total: null, series: [] }
        : { absent: false, total: c.total, series: c.series };
      if (c.absent) absent.push(name);
      else metrics.total += c.total;
    }
    metrics.read = absent.length === 0;
    if (absent.length) {
      metrics.error = `/metrics does not carry ${absent.join(', ')}`;
      unread.push(metrics.error);
    }
    for (const name of HORSE_ERROR_METRICS) {
      const c = metrics.counters[name];
      if (!c.absent && c.total > 0)
        reasons.push(
          `${name}=${c.total} since ${metrics.startedAt ?? 'the last cutover'} (${c.series
            .map((s) => `${s.labels}=${s.value}`)
            .join(', ')})`
        );
    }
  } else unread.push(`/metrics not read${metrics.error ? ` (${metrics.error})` : ''}`);

  const verdict = reasons.length > 0 ? 'ERRORS' : unread.length > 0 ? 'UNKNOWN' : 'CLEAN';
  return {
    window: { since: since ?? null, until: until ?? null },
    verdict,
    reasons,
    unread,
    sources: { errorLog, receipts, metrics },
  };
}

/** The report as lines; the last line is the one-line verdict. */
export function formatHorseErrors(rep) {
  const L = [];
  const { errorLog, receipts, metrics } = rep.sources;
  L.push(
    `Horse errors, three sources (${rep.window.since ?? '?'} to ${rep.window.until ?? 'now'})`
  );
  L.push(
    errorLog.read
      ? `  1. horse_error_log: ${errorLog.occurrences} occurrences in ${errorLog.logRows} rows`
      : '  1. horse_error_log: NOT READ'
  );
  for (const r of errorLog.byReason)
    L.push(
      `       ${r.errorType}/${r.reason ?? '-'} occurrences=${r.occurrences} rows=${r.logRows} last=${r.lastAt}`
    );
  L.push(
    receipts.read
      ? `  2. flush receipts: ${receipts.fires} failing fires in ${receipts.features.length} features (${receipts.receipts} receipts, ${receipts.workers} workers, ${receipts.releases} releases read)`
      : '  2. flush receipts: NOT READ'
  );
  for (const f of receipts.features)
    L.push(
      `       ${f.feature} = ${f.fires} (workers ${f.workers}, releases ${f.releases}, last ${f.lastAt})`
    );
  if (metrics.read || Object.keys(metrics.counters).length) {
    L.push(
      `  3. live /metrics since ${metrics.startedAt ?? 'the last cutover (start time not exported)'}:`
    );
    for (const name of HORSE_ERROR_METRICS) {
      const c = metrics.counters[name];
      L.push(
        c.absent
          ? `       ${name}: NOT EXPORTED`
          : `       ${name} = ${c.total}${c.series.length ? ` (${c.series.map((s) => `${s.labels}=${s.value}`).join(', ')})` : ''}`
      );
    }
  } else L.push(`  3. live /metrics: NOT READ${metrics.error ? ` (${metrics.error})` : ''}`);
  L.push(
    `HORSE_ERRORS=${rep.verdict}${rep.reasons.length ? ` reasons=${rep.reasons.join('; ')}` : ''}${rep.unread.length ? ` unread=${rep.unread.join('; ')}` : ''}`
  );
  return L;
}

export async function defaultFetchMetricsText(url) {
  const res = await fetch(url, {
    method: 'GET',
    headers: { accept: 'text/plain', 'User-Agent': 'horse-errors-cli/1' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return await res.text();
}

/**
 * THE ONE SHARED FUNCTION. Reads the three sources and returns them apart with the combined verdict.
 * `queryDb(sql)` returns the rows of one SELECT (the switch CLI's defaultQueryDb, or shadow-read-report's
 * querySupabaseReadOnly). A database read that fails is rethrown (the caller cannot have a report without it); a
 * /metrics read that fails is a source NOT READ, so the verdict is UNKNOWN at best, never CLEAN.
 * `skipMetrics`: the caller asked not to reach the engine (the verdict is then UNKNOWN at best, and says so).
 */
export async function readHorseErrors({
  since,
  until = null,
  queryDb,
  fetchMetricsText = defaultFetchMetricsText,
  metricsUrl = DEFAULT_METRICS_URL,
  skipMetrics = false,
}) {
  if (typeof queryDb !== 'function') throw new Error('readHorseErrors needs queryDb');
  const queries = horseErrorQueries({ since, until });
  const rows = {};
  for (const [name, sql] of Object.entries(queries)) {
    if (!/^SELECT /.test(sql)) throw new Error(`refusing a non-SELECT query (${name})`);
    const out = await queryDb(sql);
    rows[name] = Array.isArray(out) ? out : [];
  }
  let metricsText = null;
  let metricsError = null;
  if (skipMetrics) metricsError = 'skipped by the caller';
  else {
    try {
      const text = await fetchMetricsText(metricsUrl);
      if (typeof text === 'string') metricsText = text;
      else metricsError = 'no text returned';
    } catch (err) {
      metricsError = err?.message || String(err);
    }
  }
  return evaluateHorseErrors({
    since,
    until,
    errorLogRows: rows.errorLog,
    receiptRows: rows.receipts,
    coverageRows: rows.coverage,
    metricsText,
    metricsError,
    metricsUrl,
  });
}
