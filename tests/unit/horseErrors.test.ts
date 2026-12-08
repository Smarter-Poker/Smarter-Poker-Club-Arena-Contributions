// tests/unit/horseErrors.test.ts
// THE ONE READ OF HORSE ERRORS (scripts/ops/horse-errors-lib.mjs, 2026-12-08). Every "zero Horse errors" report of
// the PLO lane rested on public.horse_error_log alone, a table that has never held a row. The read has three
// sources; these hold that a failure in ANY of them is reported, that a source that was not read is never a zero,
// and that the readers of the lane all call this one read.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  HORSE_ERROR_FEATURE_PATTERN,
  HORSE_ERROR_FEATURE_TERMS,
  HORSE_ERROR_METRICS,
  evaluateHorseErrors,
  formatHorseErrors,
  horseErrorQueries,
  isHorseErrorFeature,
  parseHorseErrorMetrics,
  readHorseErrors,
} from '../../scripts/ops/horse-errors-lib.mjs';
import { parseHorseErrorsArgs, runHorseErrors } from '../../scripts/ops/horse-errors.mjs';

const SINCE = '2026-12-07T22:00:00Z';
const UNTIL = '2026-12-08T17:00:00Z';
const METRICS = (fallbacks = 0, degraded = 0) =>
  [
    '# HELP poker_horse_decision_fallbacks_total Horse turns that took the legal check/fold',
    '# TYPE poker_horse_decision_fallbacks_total counter',
    `poker_horse_decision_fallbacks_total{reason="expired"} ${fallbacks}`,
    'poker_horse_decision_fallbacks_total{reason="capacity_refused"} 0',
    'process_start_time_seconds 1796745642',
    `poker_horse_legalizer_degraded_total{variant="plo5",mode="cash",reason="pot_or_cap_max_raise"} ${degraded}`,
    'poker_horse_legalizer_degraded_total{variant="nlh",mode="cash",reason="pot_or_cap_max_raise"} 0',
    'poker_other_total 99',
  ].join('\n');
const COVERAGE = [
  { receipts: '10390', workers: '55', releases: '7', first_at: SINCE, last_at: UNTIL },
];
const clean = () => ({
  since: SINCE,
  until: UNTIL,
  errorLogRows: [] as Record<string, unknown>[],
  receiptRows: [] as Record<string, unknown>[],
  coverageRows: COVERAGE as Record<string, unknown>[],
  metricsText: METRICS() as string | null,
});

describe('the failing features', () => {
  it('are the ten terms (the liveness fallback term covers the total and every per-path counter), as one pattern PostgreSQL and JavaScript read alike', () => {
    expect([...HORSE_ERROR_FEATURE_TERMS]).toEqual([
      '_failed',
      '_threw',
      'exception',
      'illegal',
      'alarm',
      'breaker',
      'config_error',
      'self_disabled',
      'execution_fallback',
      'horse_error_log_write_exception_seen',
    ]);
    // no term holds a character that means something to a POSIX or JavaScript regular expression, or a quote
    for (const t of HORSE_ERROR_FEATURE_TERMS) expect(t).toMatch(/^[a-z0-9_]+$/);
    expect(HORSE_ERROR_FEATURE_PATTERN).toBe(`(${HORSE_ERROR_FEATURE_TERMS.join('|')})`);
  });
  it('match the features that fired in production and not the ordinary ones', () => {
    for (const f of [
      'option_shadow_stage_self_disabled_seen',
      'option_shadow_holdemTournamentIcmCacheIsTableShared_stage_self_disabled_seen',
      'opponent_hud_refresh_failed',
      'opponent_hud_prewarm_failed',
      'option_shadow_redecide_failed_seen',
      'phase15_execution_fallback',
      'phase15_worker_fallback_execution_fallback',
      'phase15_fast_execution_fallback',
      'horse_error_log_write_exception_seen',
      'omaha_math_core_threw',
      'option_switch_config_error_seen',
      'illegal_action_corrected',
      'style_breaker_open',
      'tuner_alarm_seen',
    ])
      expect([f, isHorseErrorFeature(f)]).toEqual([f, true]);
    for (const f of [
      'decide_postflop',
      'opponent_hud_load_ok',
      'option_shadow_skipped_budget_seen',
      'opponent_hud_packet_attached',
      '',
    ])
      expect([f, isHorseErrorFeature(f)]).toEqual([f, false]);
    expect(isHorseErrorFeature(undefined)).toBe(false);
  });
});

describe('the queries', () => {
  it('are three single SELECTs over the window, and the receipt read carries the pattern', () => {
    const q = horseErrorQueries({ since: SINCE, until: UNTIL });
    expect(Object.keys(q)).toEqual(['errorLog', 'receipts', 'coverage']);
    for (const sql of Object.values(q)) {
      expect(sql.startsWith('SELECT ')).toBe(true);
      expect(sql.trim().endsWith(';')).toBe(true);
      expect(sql.slice(0, -1)).not.toContain(';');
      expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|GRANT|CREATE)\b/i);
      expect(sql).toContain(`'2026-12-07T22:00:00.000Z'::timestamptz`);
      expect(sql).toContain(`'2026-12-08T17:00:00.000Z'::timestamptz`);
    }
    expect(q.errorLog).toContain('FROM public.horse_error_log');
    expect(q.errorLog).toContain(`context->>'occurrences'`);
    expect(q.receipts).toContain('FROM public.horse_brain_flush_receipts');
    expect(q.receipts).toContain(`~ '${HORSE_ERROR_FEATURE_PATTERN}'`);
    expect(q.coverage).toContain('FROM public.horse_brain_flush_receipts');
    expect(horseErrorQueries({ since: SINCE }).errorLog).not.toContain('<=');
  });
  it('refuse a time that is not one (nothing a caller types reaches the SQL as text)', () => {
    expect(() => horseErrorQueries({ since: "x'; DROP TABLE t; --" })).toThrow(/ISO 8601/);
    expect(() => horseErrorQueries({ since: SINCE, until: 'yesterday' })).toThrow(/ISO 8601/);
    expect(() => horseErrorQueries({ since: UNTIL, until: SINCE })).toThrow(/before since/);
  });
});

describe('the live counters', () => {
  it('are summed over their label sets, with the process start, and a counter not exported is absent', () => {
    const m = parseHorseErrorMetrics(METRICS(3, 2));
    expect(m.startedAt).toBe('2026-12-08T16:00:42.000Z');
    expect(m.counters.poker_horse_decision_fallbacks_total).toEqual({
      absent: false,
      total: 3,
      series: [{ labels: '{reason="expired"}', value: 3 }],
    });
    expect(m.counters.poker_horse_legalizer_degraded_total.total).toBe(2);
    const none = parseHorseErrorMetrics('poker_other_total 1\n');
    for (const name of HORSE_ERROR_METRICS) expect(none.counters[name].absent).toBe(true);
  });
});

describe('the verdict', () => {
  it('CLEAN only when all three sources were read and all three are zero', () => {
    const rep = evaluateHorseErrors(clean());
    expect(rep.verdict).toBe('CLEAN');
    expect(rep.reasons).toEqual([]);
    expect(rep.unread).toEqual([]);
    expect(rep.sources.errorLog).toMatchObject({ read: true, logRows: 0, occurrences: 0 });
    expect(rep.sources.receipts).toMatchObject({ read: true, receipts: 10390, fires: 0 });
    expect(rep.sources.metrics).toMatchObject({ read: true, total: 0 });
    expect(formatHorseErrors(rep).at(-1)).toBe('HORSE_ERRORS=CLEAN');
  });

  it('THE PLANTED FAILURE: horse_error_log is empty and a failing feature fired in the receipts: it is reported', () => {
    // production on 2026-12-08: the table held no row while these fired (read by this function, SELECT only)
    const input = clean();
    input.receiptRows = [
      {
        feature: 'option_shadow_holdemTournamentIcmCacheIsTableShared_stage_self_disabled_seen',
        fires: '16',
        workers: '16',
        releases: '3',
        last_at: '2026-12-08 15:02:24.824+00',
      },
      { feature: 'planted_decision_threw', fires: '1', workers: '1', releases: '1' },
      // a row the pattern does not match is not counted on the database's say-so
      { feature: 'decide_postflop', fires: '500' },
      { feature: 'option_shadow_redecide_failed_seen', fires: '0' },
    ];
    const rep = evaluateHorseErrors(input);
    expect(rep.sources.errorLog.occurrences).toBe(0);
    expect(rep.verdict).toBe('ERRORS');
    expect(rep.sources.receipts.fires).toBe(17);
    expect(rep.sources.receipts.features.map((f) => f.feature)).toEqual([
      'option_shadow_holdemTournamentIcmCacheIsTableShared_stage_self_disabled_seen',
      'planted_decision_threw',
    ]);
    const text = formatHorseErrors(rep).join('\n');
    expect(text).toContain('1. horse_error_log: 0 occurrences in 0 rows');
    expect(text).toContain('planted_decision_threw = 1');
    expect(text.split('\n').at(-1)).toMatch(/^HORSE_ERRORS=ERRORS reasons=flush_receipts=17 /);
  });

  it('each source alone makes it ERRORS, and the three are reported apart', () => {
    const log = clean();
    log.errorLogRows = [
      { error_type: 'decision_fallback', reason: 'expired', log_rows: '2', occurrences: '41' },
      { error_type: 'worker_failed', reason: 'replaced_alone', log_rows: '1', occurrences: '1' },
    ];
    const a = evaluateHorseErrors(log);
    expect(a.verdict).toBe('ERRORS');
    expect(a.sources.errorLog).toMatchObject({ logRows: 3, occurrences: 42 });
    expect(a.sources.receipts.fires).toBe(0);
    expect(a.sources.metrics.total).toBe(0);
    expect(a.reasons).toEqual(['horse_error_log=42 (3 rows)']);

    const live = clean();
    live.metricsText = METRICS(0, 5);
    const b = evaluateHorseErrors(live);
    expect(b.verdict).toBe('ERRORS');
    expect(b.sources.errorLog.occurrences).toBe(0);
    expect(b.sources.metrics.counters.poker_horse_legalizer_degraded_total.total).toBe(5);
    expect(b.reasons[0]).toMatch(
      /^poker_horse_legalizer_degraded_total=5 since 2026-12-08T16:00:42.000Z /
    );

    const fb = clean();
    fb.metricsText = METRICS(7, 0);
    expect(evaluateHorseErrors(fb).reasons[0]).toMatch(/^poker_horse_decision_fallbacks_total=7 /);
  });

  it('a source that was not read is never a zero: UNKNOWN, and it says which', () => {
    const noMetrics = clean();
    noMetrics.metricsText = null;
    const a = evaluateHorseErrors({ ...noMetrics, metricsError: 'HTTP 502' });
    expect(a.verdict).toBe('UNKNOWN');
    expect(a.unread).toEqual(['/metrics not read (HTTP 502)']);
    expect(formatHorseErrors(a).join('\n')).toContain('3. live /metrics: NOT READ (HTTP 502)');

    const noCounter = clean();
    noCounter.metricsText = 'poker_horse_decision_fallbacks_total{reason="expired"} 0\n';
    const b = evaluateHorseErrors(noCounter);
    expect(b.verdict).toBe('UNKNOWN');
    expect(b.unread[0]).toContain('poker_horse_legalizer_degraded_total');

    const noReceipts = clean();
    noReceipts.coverageRows = [{ receipts: '0', workers: '0', releases: '0' }];
    expect(evaluateHorseErrors(noReceipts).unread).toEqual(['no flush receipt in the window']);
    expect(evaluateHorseErrors(noReceipts).verdict).toBe('UNKNOWN');

    const noLog = clean();
    (noLog as { errorLogRows: unknown }).errorLogRows = null;
    expect(evaluateHorseErrors(noLog).unread).toEqual(['horse_error_log not read']);

    // an error in one source is ERRORS even when another could not be read
    const both = clean();
    both.metricsText = null;
    both.receiptRows = [{ feature: 'x_failed', fires: '1' }];
    const c = evaluateHorseErrors(both);
    expect(c.verdict).toBe('ERRORS');
    expect(c.unread).toHaveLength(1);
  });
});

describe('readHorseErrors, the one shared function', () => {
  const db = (rows: { errorLog?: unknown[]; receipts?: unknown[]; coverage?: unknown[] }) => {
    const sent: string[] = [];
    const queryDb = async (sql: string) => {
      sent.push(sql);
      if (sql.includes('FROM public.horse_error_log')) return rows.errorLog ?? [];
      if (sql.includes("e->>'feature' ~ ")) return rows.receipts ?? [];
      return rows.coverage ?? COVERAGE;
    };
    return { sent, queryDb };
  };
  it('sends three SELECTs and one GET and returns the three sources with the verdict', async () => {
    const { sent, queryDb } = db({ receipts: [{ feature: 'planted_illegal_seen', fires: '2' }] });
    const got: string[] = [];
    const rep = await readHorseErrors({
      since: SINCE,
      until: UNTIL,
      queryDb,
      fetchMetricsText: async (url: string) => {
        got.push(url);
        return METRICS();
      },
    });
    expect(sent).toHaveLength(3);
    for (const s of sent) expect(s.startsWith('SELECT ')).toBe(true);
    expect(got).toEqual(['https://engine.smarter.poker/metrics']);
    expect(rep.verdict).toBe('ERRORS');
    expect(rep.sources.receipts.features).toEqual([
      expect.objectContaining({ feature: 'planted_illegal_seen', fires: 2 }),
    ]);
    expect(Object.keys(rep.sources)).toEqual(['errorLog', 'receipts', 'metrics']);
  });
  it('a /metrics read that fails or is skipped is UNKNOWN at best; a database read that fails is thrown', async () => {
    const { queryDb } = db({});
    const down = await readHorseErrors({
      since: SINCE,
      queryDb,
      fetchMetricsText: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    expect(down.verdict).toBe('UNKNOWN');
    expect(down.sources.metrics).toMatchObject({ read: false, error: 'connect ECONNREFUSED' });
    let called = false;
    const skipped = await readHorseErrors({
      since: SINCE,
      queryDb,
      skipMetrics: true,
      fetchMetricsText: async () => {
        called = true;
        return METRICS();
      },
    });
    expect(called).toBe(false);
    expect(skipped.verdict).toBe('UNKNOWN');
    await expect(
      readHorseErrors({
        since: SINCE,
        queryDb: async () => {
          throw new Error('Supabase query failed');
        },
        fetchMetricsText: async () => METRICS(),
      })
    ).rejects.toThrow('Supabase query failed');
  });
  it('the CLI: exit 0 CLEAN, 1 ERRORS, 3 UNKNOWN, 2 on bad input; the last line is the verdict', async () => {
    const run = async (
      rows: Parameters<typeof db>[0],
      metrics: string | null,
      argv = ['--since', SINCE]
    ) => {
      const out: string[] = [];
      const res = await runHorseErrors(argv, {
        queryDb: db(rows).queryDb,
        fetchMetricsText: async () => {
          if (metrics === null) throw new Error('down');
          return metrics;
        },
        stdout: (s: string) => out.push(s),
      });
      return { ...res, text: out.join('\n') };
    };
    const ok = await run({}, METRICS());
    expect(ok.exitCode).toBe(0);
    expect(ok.text.split('\n').at(-1)).toBe('HORSE_ERRORS=CLEAN');
    expect(
      (await run({ receipts: [{ feature: 'a_breaker_seen', fires: '1' }] }, METRICS())).exitCode
    ).toBe(1);
    expect((await run({}, null)).exitCode).toBe(3);
    expect((await run({}, METRICS(), [])).exitCode).toBe(2);
    const json = await run({}, METRICS(), ['--since', SINCE, '--json']);
    expect(JSON.parse(json.text.slice(0, json.text.lastIndexOf('\n'))).verdict).toBe('CLEAN');
    expect(() =>
      parseHorseErrorsArgs(['--since', SINCE, '--metrics-url', 'http://evil.example/m'])
    ).toThrow(/https/);
  });
});

describe('every reader of Horse errors in the lane calls the one read', () => {
  const src = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8');
  it('the shadow watch and the shadow read report call readHorseErrors and count horse_error_log nowhere themselves', () => {
    for (const runner of [
      'scripts/ops/horse-option-shadow-watch.mjs',
      'scripts/ops/shadow-read-report.mjs',
      'scripts/ops/horse-errors.mjs',
    ]) {
      expect([runner, /\breadHorseErrors\(\{/.test(src(runner))]).toEqual([runner, true]);
    }
    for (const lib of [
      'scripts/ops/horse-option-shadow-watch-lib.mjs',
      'scripts/ops/shadow-read-report-lib.mjs',
      'scripts/ops/horse-option-shadow-watch.mjs',
      'scripts/ops/shadow-read-report.mjs',
    ]) {
      expect([lib, /FROM\s+(public\.)?horse_error_log/i.test(src(lib))]).toEqual([lib, false]);
      expect([
        lib,
        src(lib).includes('formatHorseErrors') || src(lib).includes('readHorseErrors'),
      ]).toEqual([lib, true]);
    }
  });
  it('no other script under scripts/ops reads horse_error_log on its own', () => {
    const dir = resolve(__dirname, '../../scripts/ops');
    const own = readdirSync(dir)
      .filter((f) => /\.(mjs|js|ts|sh|py|sql)$/.test(f))
      .filter((f) =>
        /FROM\s+(public\.)?horse_error_log/i.test(readFileSync(resolve(dir, f), 'utf8'))
      );
    expect(own).toEqual(['horse-errors-lib.mjs']);
  });
});
