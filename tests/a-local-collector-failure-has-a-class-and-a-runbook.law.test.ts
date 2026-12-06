/**
 * A LOCAL COLLECTOR FAILURE HAS A CLASS AND A RUNBOOK (2026-12-05).
 *
 * The four Poker Near Me collectors on the Mac (pokeratlas, series,
 * tournaments, tours) run under one supervisor, World Hub
 * scripts/local_scraper_runtime.py. When one exits it posts
 * `LocalScraperRuntimeFailure`, severity critical, from
 * `local.<collector>-runtime`, and later the resolved twin
 * (`payload.resolves` = the firing event key). No class row named any of the
 * four sources, so every incident opened as `unclassified` with no runbook:
 * seven of them from 2026-11-13 to the PokerAtlas incident of December 4
 * (6047448f-f458-4bc3-8ea9-96db60e7c4fe).
 *
 * Migration 20261205152317 adds the two class rows. This law keeps them:
 *   1. the rows are product_health, critical, real incidents, with the
 *      30-minute quiet window, the World Hub runbook and a triage hint;
 *   2. matched the way smarter_private.reliability_classify matches (ILIKE,
 *      lowest priority first), all four sources reach them on the firing AND
 *      the resolved path, and nothing else does;
 *   3. the migration writes two configuration rows and nothing else: no
 *      incident, no member row, no function, no schedule. An incident already
 *      open keeps resolving through its member row (proved against the
 *      schema-only copy by the rehearsal query beside this migration);
 *   4. all four sources declare their resolved twin;
 *   5. no later migration deletes the rows, drops their runbook or sends the
 *      sources back to the unclassified class.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, migrationNames } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const NAME = '20261205152317_a_local_collector_failure_has_a_class_and_a_runbook.sql';
const RUNBOOK = 'Smarter-Poker-World-Hub/docs/runbooks/pnm-local-collectors.md';
const ALERT = 'LocalScraperRuntimeFailure';
const SOURCES = [
  'local.pokeratlas-runtime',
  'local.series-runtime',
  'local.tournaments-runtime',
  'local.tours-runtime',
];
const VERIFY = join(
  ROOT,
  'scripts',
  'dev',
  'rehearsals',
  '20261205152317_a_local_collector_failure_has_a_class_and_a_runbook.verify.sql'
);

const names = migrationNames();
/** One file, read directly: this law never needs the whole corpus. */
const read = (name: string): string => readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
const sql = read(NAME);
/** The statements, without the header comment that describes them. */
const body = sql.slice(sql.indexOf('\nBEGIN;'));

type Row = {
  priority: number;
  source: string;
  alertname: string;
  severity: string;
  job: string;
  incidentClass: string;
  defaultSeverity: string;
  escalateImmediately: boolean;
  isIncident: boolean;
  quiet: number;
  runbook: string;
  hint: string;
};

/** The two rows exactly as the INSERT writes them. */
function seededRows(): Row[] {
  const rows: Row[] = [];
  const re =
    /\(\s*(\d+),\s*'([^']+)',\s*'([^']+)',\s*'([^']+)',\s*'([^']+)',\s*'([^']+)',\s*'([^']+)',\s*(true|false),\s*(true|false),\s*(\d+),\s*'([^']+)',\s*'([^']+)',\s*'[^']+'\)/g;
  for (const m of body.matchAll(re)) {
    rows.push({
      priority: Number(m[1]),
      source: m[2],
      alertname: m[3],
      severity: m[4],
      job: m[5],
      incidentClass: m[6],
      defaultSeverity: m[7],
      escalateImmediately: m[8] === 'true',
      isIncident: m[9] === 'true',
      quiet: Number(m[10]),
      runbook: m[11],
      hint: m[12],
    });
  }
  return rows;
}

/** PostgreSQL ILIKE: % any run, _ any one character, everything else literal. */
function ilike(value: string, pattern: string): boolean {
  const re = pattern
    .split('')
    .map((ch) => (ch === '%' ? '.*' : ch === '_' ? '.' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${re}$`, 'is').test(value);
}

/** smarter_private.reliability_classify(source, alertname, severity, resolved), over these rows plus the fallback. */
function classify(source: string, alertname: string, severity: string, resolved: boolean): Row {
  const fallback: Row = {
    priority: 1000,
    source: '%',
    alertname: '%',
    severity: '%',
    job: '%',
    incidentClass: 'unclassified',
    defaultSeverity: 'warning',
    escalateImmediately: true,
    isIncident: true,
    quiet: 1800,
    runbook: '',
    hint: '',
  };
  return [...seededRows(), fallback]
    .filter(
      (r) =>
        ilike(source, r.source) &&
        ilike(alertname, r.alertname) &&
        (resolved ? r.isIncident : ilike(severity.toLowerCase(), r.severity)) &&
        r.job === '%'
    )
    .sort((a, b) => a.priority - b.priority)[0];
}

describe('a local collector failure has a class and a runbook', () => {
  it('seeds two product_health rows: critical, a real incident, 30-minute quiet window, runbook and hint', () => {
    const rows = seededRows();
    expect(rows.map((r) => [r.priority, r.source])).toEqual([
      [140, 'local.pokeratlas-runtime'],
      [150, 'local.%-runtime'],
    ]);
    for (const r of rows) {
      expect(r.alertname).toBe(ALERT);
      expect([r.severity, r.job]).toEqual(['%', '%']);
      expect(r.incidentClass).toBe('product_health');
      expect(r.defaultSeverity).toBe('critical');
      expect(r.isIncident).toBe(true);
      // Critical already escalates on arrival; only the drill and the fallback set this.
      expect(r.escalateImmediately).toBe(false);
      expect(r.quiet).toBe(1800);
      expect(r.runbook).toBe(RUNBOOK);
      expect(r.hint).toContain('detected_at');
      expect(r.hint).toContain('runtime.log');
      expect(r.hint).toContain('the inbox receipt can arrive after recovery');
      // reliability_class_runbook_line cuts the hint at 200 characters.
      expect(r.hint.length).toBeLessThanOrEqual(200);
    }
    // Only the PokerAtlas collector writes terminal_observation.
    expect(rows[0].hint).toContain('terminal_observation');
    expect(rows[0].hint).toMatch(/stale data from a connect or fetch timeout/);
    expect(rows[1].hint).not.toContain('terminal_observation');
    expect(body).toContain(
      'ON CONFLICT (source_pattern, alertname_pattern, severity_pattern, job_pattern) DO UPDATE'
    );
  });

  it('every collector reaches the rows on the firing and the resolved path, and nothing else does', () => {
    for (const source of SOURCES) {
      for (const resolved of [false, true]) {
        const hit = classify(source, ALERT, resolved ? 'info' : 'critical', resolved);
        expect(hit.incidentClass, `${source} resolved=${resolved}`).toBe('product_health');
        expect(hit.runbook).toBe(RUNBOOK);
        expect(hit.priority).toBe(source === 'local.pokeratlas-runtime' ? 140 : 150);
      }
    }
    // A collector added to the same supervisor later is covered by the same producer line.
    expect(classify('local.newcollector-runtime', ALERT, 'critical', false).priority).toBe(150);
    // Not another alert of these sources, and not this alert name from another source.
    expect(
      classify('local.pokeratlas-runtime', 'SomethingElse', 'critical', false).incidentClass
    ).toBe('unclassified');
    expect(classify('alertmanager', ALERT, 'critical', false).incidentClass).toBe('unclassified');
    expect(classify('localXpokeratlas-runtime', ALERT, 'critical', false).incidentClass).toBe(
      'unclassified'
    );
  });

  it('is one bounded transaction that proves the contract before COMMIT and carries a live proof', () => {
    expect((sql.match(/^BEGIN;$/gm) ?? []).length).toBe(1);
    expect((sql.match(/^COMMIT;$/gm) ?? []).length).toBe(1);
    expect(sql.trim()).toMatch(/COMMIT;$/);
    expect(sql).toContain("SET LOCAL lock_timeout = '3s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
    expect(sql).not.toMatch(/[–—]/);
    const proof = /^-- @live-proof: (.+)$/m.exec(sql)?.[1] ?? '';
    for (const source of SOURCES) expect(proof).toContain(`'${source}', '${ALERT}'`);
    expect(proof).toContain(".incident_class = 'product_health'");
    expect(proof).toContain(`.runbook_ref = '${RUNBOOK}'`);
    expect(proof).toContain('.quiet_window_seconds = 1800');
    // The resolved path (p_resolved = true) is proved too.
    expect(proof).toMatch(
      /'local\.pokeratlas-runtime', 'LocalScraperRuntimeFailure', 'info', true\)\)\.incident_class = 'product_health'/
    );
    expect(body).toContain('LOCAL_COLLECTOR_CLASS_PROOF');
    expect(body).toContain('FOREACH v_resolved IN ARRAY ARRAY[false, true] LOOP');
  });

  it('writes two configuration rows and nothing else, so an incident in flight is not disturbed', () => {
    expect((body.match(/\bINSERT\s+INTO\b/gi) ?? []).length).toBe(1);
    expect(body).toContain('INSERT INTO smarter_private.reliability_alert_classes');
    expect(body).not.toMatch(/\b(UPDATE|DELETE\s+FROM|TRUNCATE)\s+(?:ONLY\s+)?[a-z_]+\.[a-z_]+/i);
    expect(body).not.toMatch(
      /reliability_(incidents|alert_members|observations|incident_events|notifications)\b/
    );
    expect(body).not.toMatch(
      /\b(CREATE|ALTER|DROP)\s+(OR\s+REPLACE\s+)?(TABLE|FUNCTION|TRIGGER|INDEX|VIEW|POLICY)\b/i
    );
    expect(body).not.toMatch(/\bcron\.(schedule|alter_job|unschedule)\b/i);
    expect(body).not.toMatch(/reliability_transition\s*\(/);
  });

  it('the rehearsal query proves both orders through the real intake', () => {
    expect(existsSync(VERIFY)).toBe(true);
    const verify = readFileSync(VERIFY, 'utf8');
    expect(verify).toContain("'verify-a-before'");
    expect(verify).toContain("'verify-b-after'");
    expect(verify).toContain("'verify-c-before'");
    expect(verify).toContain('public.fn_record_operational_alert(');
    expect(verify).toContain("jsonb_build_object('resolves', 'verify-a-before'");
    expect(verify).toContain('VERIFY PASSED');
    // Its verdict is a NOTICE, so psql exits 0 and the run summary shows it.
    expect(verify).toContain("RAISE NOTICE '%', SQLERRM;");
    expect(verify).toContain('END checks;');
    // On a copy with no rows it writes the two rows exactly as the migration does.
    for (const r of seededRows()) expect(verify).toContain(r.hint);
    // It never runs where real incidents live.
    expect(verify).toContain('it is not the schema-only rehearsal copy');
  });

  it('all four sources declare their resolved twin', () => {
    const registry = JSON.parse(
      readFileSync(
        join(ROOT, 'docs', 'reliability-controller', 'alert-producer-resolution.json'),
        'utf8'
      )
    ).sources as Record<string, { kind: string; via?: string }>;
    for (const source of SOURCES) {
      expect(registry[source]?.kind, source).toBe('twin-event');
      expect(registry[source]?.via, source).toContain('scripts/local_scraper_runtime.py');
    }
  });

  it('no later migration deletes the rows, drops their runbook or sends them back to unclassified', () => {
    const at = names.indexOf(NAME);
    expect(at).toBeGreaterThanOrEqual(0);
    for (const later of names.slice(at + 1)) {
      const text = read(later);
      if (!text.includes('reliability_alert_classes')) continue;
      if (/'local\.(?:pokeratlas|series|tournaments|tours|%)-runtime'/.test(text)) {
        expect(text, later).not.toMatch(
          /DELETE\s+FROM\s+smarter_private\.reliability_alert_classes/i
        );
        expect(text, `${later} keeps the runbook`).toContain(RUNBOOK);
        expect(text, later).not.toMatch(
          /'local\.(?:pokeratlas|%)-runtime',\s*'LocalScraperRuntimeFailure',\s*'%',\s*'%',\s*'unclassified'/
        );
      }
      // Guard against a later broad wildcard rule at priority <= 150 shadowing
      // any of the four local.*-runtime sources on LocalScraperRuntimeFailure.
      const rowTupleRe =
        /\(\s*(\d+)\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']+)'/g;
      for (const m of text.matchAll(rowTupleRe)) {
        const prio = Number(m[1]);
        const srcPat = m[2];
        const alertPat = m[3];
        const sevPat = m[4];
        const clsOrNote = m[5];
        const sixth = m[6];
        if (prio > 150) continue;
        const matchesLocalCollector = SOURCES.some(
          (src) =>
            ilike(src, srcPat) &&
            ilike(ALERT, alertPat) &&
            (ilike('critical', sevPat) || ilike('info', sevPat))
        );
        if (matchesLocalCollector) {
          expect(
            [clsOrNote, sixth],
            `${later} inserts priority ${prio} rule (${srcPat}, ${alertPat}) shadowing local collectors`
          ).toContain('product_health');
          expect(text, `${later} shadowing rule must retain ${RUNBOOK}`).toContain(RUNBOOK);
        }
      }
    }
  });
});
