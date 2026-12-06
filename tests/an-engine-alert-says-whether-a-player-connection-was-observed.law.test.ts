/**
 * AN ENGINE ALERT SAYS WHETHER A PLAYER CONNECTION WAS OBSERVED (2026-12-05).
 *
 * On 2026-12-04 the outside watcher's reads of engine.smarter.poker/health
 * failed for 41 seconds (ca_engine_crash_events id 11, incident 937401d7).
 * The table-socket-probe, which signs in, opens a real WebSocket to a dealing
 * table and waits for the first SNAPSHOT, ran at 08:08:01 and 08:13:01
 * Chicago: before and after, never inside. The incident did not carry those
 * samples and did not say that nobody had observed the player path.
 *
 * Migration 20261205235402 writes, once per alerted crash event, the probe
 * samples around its interval and one of player_connected,
 * player_connection_failed, mixed or unobserved, appended to the incident.
 * The record is written by the arrival of the first probe sample after the
 * interval (a trigger on public.probe_heartbeats), never by a schedule.
 *
 * This law keeps five things: the record is written by the probe's own
 * sample; an interval with no sample inside says so in fixed words; the
 * record can never be overwritten; writing it can never refuse a heartbeat
 * or touch the page; and nothing is scheduled or requested over the network.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = join(__dirname, '..');
const DIR = join(ROOT_DIR, 'supabase', 'migrations');
const FILE = '20261205235402_an_engine_alert_says_whether_a_player_connection_was_observe.sql';
const OUTCOMES = '20261205210935_a_reachability_failure_is_not_counted_as_an_engine_crash.sql';
const VERIFY =
  'scripts/dev/rehearsals/20261205235402_an_engine_alert_says_whether_a_player_connection_was_observe.verify.sql';
const UNOBSERVED = 'player connection unobserved during this interval';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const sql = readFileSync(join(DIR, FILE), 'utf8');
const outcomes = readFileSync(join(DIR, OUTCOMES), 'utf8');
const OBSERVATIONS = ['player_connected', 'player_connection_failed', 'mixed', 'unobserved'];

function body(source: string, name: string): string {
  const start = source.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThanOrEqual(0);
  const end = source.indexOf('$function$;', start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}
const code = (s: string) =>
  s
    .split('\n')
    .filter((l) => !/^\s*--/.test(l))
    .join('\n');
/** The select list of the counting view, one trimmed entry per line. */
function viewColumns(source: string, create: string): string[] {
  const start = source.indexOf(create);
  expect(start).toBeGreaterThanOrEqual(0);
  const from = source.indexOf('\nSELECT i.id AS incident_id,', start);
  const end = source.indexOf(
    '\n  FROM linked l\n  JOIN smarter_private.reliability_incidents i',
    from
  );
  expect(from).toBeGreaterThan(start);
  expect(end).toBeGreaterThan(from);
  return source
    .slice(from, end)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

describe('LAW: an engine alert says whether a player connection was observed', () => {
  it('is one transaction with a live proof that names the December 4 record', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trim()).toMatch(/COMMIT;$/);
    expect(sql).not.toMatch(/[–—]/);
    const proof = /^-- @live-proof: (.*)$/m.exec(sql)![1];
    expect(proof).toContain("WHERE p.event_id = 11) = 'unobserved'");
    expect(proof).toContain(`= '${UNOBSERVED}'`);
    expect(proof).toContain(
      "'937401d7-0ad1-4fb2-866a-c6d7ad7fe273' AND x.kind = 'engine_crash_player_path') = 1"
    );
    expect(proof).toContain(
      "t.tgname = 'ca_engine_crash_player_path_on_sample' AND t.tgenabled = 'O'"
    );
    expect(proof).toContain(
      "NOT has_table_privilege('authenticated', 'smarter_private.ca_engine_crash_player_path', 'SELECT')"
    );
    // The original record still says what it said.
    expect(proof).toContain("WHERE e.id = 11) = 'killed'");
  });

  it('a record is one of four observations, one per event, with no foreign key, and append-only', () => {
    const table = sql.slice(
      sql.indexOf('CREATE TABLE smarter_private.ca_engine_crash_player_path ('),
      sql.indexOf(
        'ALTER TABLE smarter_private.ca_engine_crash_player_path ENABLE ROW LEVEL SECURITY;'
      )
    );
    expect(table).toContain('event_id bigint PRIMARY KEY');
    expect(table).toContain(
      `CHECK (observation IN (${OBSERVATIONS.map((o) => `'${o}'`).join(', ')}))`
    );
    // Unobserved means exactly: no sample observed anything inside the interval.
    expect(table).toContain("CHECK ((observation = 'unobserved') = (samples_inside = 0))");
    expect(table).not.toMatch(/REFERENCES/i);
    expect(sql).toContain(
      'BEFORE UPDATE OR DELETE ON smarter_private.ca_engine_crash_player_path\n  FOR EACH ROW EXECUTE FUNCTION smarter_private.ca_engine_crash_player_path_append_only();'
    );
    expect(body(sql, 'smarter_private.ca_engine_crash_player_path_append_only')).toContain(
      'RAISE EXCEPTION'
    );
    expect(sql).toContain(
      'REVOKE ALL ON smarter_private.ca_engine_crash_player_path FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('the samples are the existing probe rows, and no sample inside reads unobserved in fixed words', () => {
    const read = body(sql, 'smarter_private.ca_engine_crash_player_path_read');
    expect(read).toContain("c_probe constant text := 'table-socket-probe';");
    expect(read.split('FROM public.probe_heartbeats h').length - 1).toBe(3);
    expect(read).toContain("WHEN v_ok = 0 AND v_failed = 0 THEN 'unobserved'");
    expect(read).toContain(`WHEN 'unobserved' THEN '${UNOBSERVED}'`);
    // A sample is inside when its own span overlaps the interval.
    expect(read).toContain(
      'h.occurred_at - make_interval(secs => greatest(coalesce(h.duration_ms, 0), 0) / 1000.0) <= p_to'
    );
    // A skipped run observed nothing: listed inside, never counted, and never masks real before/after samples.
    expect(read).toContain("ELSIF r.status = 'skipped' THEN v_skipped := v_skipped + 1;");
    expect(read.split("AND h.status <> 'skipped'").length - 1).toBe(2);
    expect(read).toContain("interval '10 minutes'");
    expect(read).toContain("'samples_inside', v_ok + v_failed,");
    expect(read).toContain("'sample_before', v_before,");
    expect(read).toContain("'sample_after', v_after));");
    expect(read).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
  });

  it('the record is written by the first non-skipped probe sample after the interval, for the live watch only', () => {
    expect(sql).toContain(
      "CREATE TRIGGER ca_engine_crash_player_path_on_sample\n  AFTER INSERT ON public.probe_heartbeats\n  FOR EACH ROW WHEN (NEW.probe_name = 'table-socket-probe' AND NEW.status <> 'skipped')\n  EXECUTE FUNCTION smarter_private.ca_engine_crash_player_path_on_sample();"
    );
    const fn = body(sql, 'smarter_private.ca_engine_crash_player_path_on_sample');
    expect(fn).toContain('SECURITY DEFINER');
    expect(fn).toContain("SET search_path TO 'pg_catalog', 'public', 'smarter_private'");
    for (const k of [
      "e.watch_key = 'live'",
      'e.alert_event_id IS NOT NULL',
      'e.back_at IS NOT NULL',
      'e.back_at < v_started',
      "e.back_at >= NEW.occurred_at - interval '7 days'",
      'NOT EXISTS (SELECT 1 FROM smarter_private.ca_engine_crash_player_path p WHERE p.event_id = e.id)',
    ]) {
      expect(fn, k).toContain(k);
    }
    // A heartbeat is never refused because of it.
    expect(fn).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING[^;]+;\s+END;\s+RETURN NULL;/);
    expect(fn).not.toMatch(/RAISE EXCEPTION/);
  });

  it('recording never raises, writes once, and appends to the incident without touching the event', () => {
    const rec = body(sql, 'smarter_private.ca_engine_crash_record_player_path');
    expect(rec).toContain('ON CONFLICT (event_id) DO NOTHING;');
    expect(rec).toMatch(/IF v_rows = 0 THEN\s+RETURN false;/);
    expect(rec).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING[^;]+;\s+RETURN false;/);
    expect(rec).toContain('e.back_at IS NULL');
    expect(rec).toContain(
      'INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)'
    );
    expect(rec).toContain("'engine_crash_player_path'");
    expect(rec).toContain('o.inbox_event_id = e.alert_event_id');
    expect(rec).not.toMatch(/UPDATE\s+smarter_private\.ca_engine_crash_events/);
    expect(rec).not.toContain('ca_engine_crash_outcomes');
  });

  it('the page, the watch, the probe schedule and the network are not touched', () => {
    const c = code(sql);
    for (const fn of [
      'public.fn_ca_engine_crash_watch_step',
      'public.fn_ca_engine_crash_watch_tick',
      'public.fn_ca_engine_crash_watch_selfcheck',
      'smarter_private.ca_engine_crash_episode',
      'smarter_private.ca_engine_crash_emit',
      'smarter_private.ca_engine_crash_followup',
      'smarter_private.ca_engine_crash_render_event',
      'smarter_private.ca_engine_crash_render',
      'smarter_private.ca_engine_crash_record_outcome',
      'public.fn_ca_engine_exit_cause',
      'public.fn_ca_engine_quiet_reason',
      'public.fn_probe_table_candidate',
    ]) {
      expect(c, fn).not.toContain(`FUNCTION ${fn}(`);
    }
    // No schedule, no watcher, and no request for an extra probe run.
    expect(c).not.toMatch(/cron\.(schedule|unschedule|alter_job)/);
    expect(c).not.toMatch(/\bnet\.http_|extensions\.http|pg_net|vault\./i);
    expect(c).not.toMatch(
      /(INSERT INTO|UPDATE|DELETE FROM)\s+smarter_private\.reliability_alert_classes/
    );
    expect(c).not.toMatch(/(UPDATE|DELETE FROM)\s+smarter_private\.reliability_incidents/);
    expect(c).not.toMatch(/(UPDATE|DELETE FROM)\s+smarter_private\.ca_engine_crash_outcomes/);
    // Outside the self-undoing probe, no statement changes a crash event or a heartbeat.
    const outside = code(sql.slice(0, sql.indexOf('DO $probe$')));
    expect(outside).not.toMatch(
      /(INSERT INTO|UPDATE|DELETE FROM)\s+smarter_private\.ca_engine_crash_events/
    );
    expect(outside).not.toMatch(/(INSERT INTO|UPDATE|DELETE FROM)\s+public\.probe_heartbeats/);
  });

  it('the counting view keeps every 20261205210935 column in place and appends three', () => {
    const was = viewColumns(
      outcomes,
      'CREATE VIEW smarter_private.ca_engine_crash_incident_outcomes'
    );
    const now = viewColumns(
      sql,
      'CREATE OR REPLACE VIEW smarter_private.ca_engine_crash_incident_outcomes'
    );
    const wasText = was.join('\n');
    const nowText = now.join('\n');
    expect(nowText.startsWith(`${wasText},`)).toBe(true);
    const added = nowText.slice(wasText.length + 1);
    expect(added).toContain("ELSE 'not_recorded' END AS player_path,");
    expect(added).toContain("WHEN e.id IS NOT NULL THEN 'pending'");
    expect(added).toContain('pp.samples_inside AS player_path_samples_inside,');
    expect(added.trim().endsWith('pp.evidence AS player_path_evidence')).toBe(true);
    expect(sql).toContain('WITH incident_events AS (');
    expect(sql).toContain(
      'CREATE OR REPLACE VIEW smarter_private.ca_engine_crash_incident_outcomes\nWITH (security_invoker = true) AS'
    );
  });

  it('December 4 gets its two real samples and the gap, or the install is refused', () => {
    const history = sql.slice(sql.indexOf('DO $history$'), sql.indexOf('$history$;'));
    expect(history).toContain("e.id = 11 AND e.watch_key = 'live' AND e.kind = 'outage'");
    expect(history).toContain('e.alert_event_id = 453119');
    expect(history).toContain(
      "smarter_private.ca_engine_crash_record_player_path(11, 'review:20261205235402')"
    );
    expect(history).toContain("r.observation <> 'unobserved' OR r.samples_inside <> 0");
    expect(history).toContain('IS DISTINCT FROM 99496');
    expect(history).toContain('IS DISTINCT FROM 99497');
    expect(history).toMatch(/RAISE EXCEPTION 'event 11 player-path record refused/);
    expect(history).toMatch(/RAISE EXCEPTION 'event 11 player-path record was not appended/);
  });

  it('carries a probe on a timeline no real sample shares and a verify query that speaks the verdict words', () => {
    expect(sql).toContain(
      '-- @probe-for: smarter_private.ca_engine_crash_player_path_on_sample\nDO $probe$'
    );
    expect(sql).toContain("v_t timestamptz := '2001-01-01 00:00:00+00';");
    expect(sql).toContain("RAISE EXCEPTION 'probe-unwind';");
    expect(existsSync(join(ROOT_DIR, VERIFY))).toBe(true);
    const verify = readFileSync(join(ROOT_DIR, VERIFY), 'utf8');
    expect(verify).toContain("RAISE EXCEPTION 'VERIFY PASSED:");
    expect(verify).toContain("RAISE EXCEPTION 'VERIFY FAILED:");
    expect(verify).toContain("RAISE NOTICE 'VERIFY ERROR:");
    expect(verify).toContain(
      'VERIFY COULD NOT RUN: this database holds incidents, crash events or probe heartbeats'
    );
    expect(verify).toContain(UNOBSERVED);
  });

  it('no later migration drops the record, opens it to rewriting, or removes the trigger', () => {
    const index = files.indexOf(FILE);
    expect(index).toBeGreaterThanOrEqual(0);
    for (const f of files.slice(index + 1)) {
      const later = code(readFileSync(join(DIR, f), 'utf8'));
      expect(later, f).not.toMatch(
        /DROP\s+(TABLE|TRIGGER|FUNCTION)\s+(IF\s+EXISTS\s+)?[^;]*ca_engine_crash_(player_path|record_player_path)/i
      );
      expect(later, f).not.toMatch(/DISABLE\s+TRIGGER\s+[^;]*ca_engine_crash_player_path/i);
      expect(later, f).not.toMatch(/TRUNCATE[^;]*ca_engine_crash_player_path/i);
      if (later.includes('VIEW smarter_private.ca_engine_crash_incident_outcomes')) {
        expect(later, `${f} redefines the counting view without the player path`).toContain(
          'AS player_path,'
        );
      }
    }
  });
});
