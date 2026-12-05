/**
 * A REACHABILITY FAILURE IS NOT COUNTED AS AN ENGINE CRASH (2026-12-05).
 *
 * On 2026-12-04 the outside watcher's reads of engine.smarter.poker/health
 * failed for 41 seconds and it paged EngineUnreachable (incident 937401d7,
 * ca_engine_crash_events id 11). The engine never stopped: the same instance
 * kept dealing and ran until the next planned restart. EngineUnreachable is
 * incident class engine_crash, so every count of engine_crash incidents
 * counted that failed public read as a crash, and the record still said
 * "killed".
 *
 * Migration 20261205210935 keeps the page exactly as it is (same class, same
 * 15-minute group, same text) and records, on recovery, what the event turned
 * out to be: smarter_private.ca_engine_crash_outcomes, written once by the
 * watch step from the instance identity and uptime it already verifies, with
 * one appended event on the incident and a view that counts read.
 *
 * This law keeps four things: the outcome is written by the step that
 * observes the recovery; it can never be overwritten; recording it can never
 * stop a page; and the page, class and grouping are not touched.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = join(__dirname, '..');
const DIR = join(ROOT_DIR, 'supabase', 'migrations');
const FILE = '20261205210935_a_reachability_failure_is_not_counted_as_an_engine_crash.sql';
const BEFORE = '20261204172049_engine_reachability_requires_observed_evidence.sql';
const CRASH_ROOT = '20261203042144_an_engine_crash_reaches_the_owner_with_its_cause.sql';
const VERIFY =
  'scripts/dev/rehearsals/20261205210935_a_reachability_failure_is_not_counted_as_an_engine_crash.verify.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const sql = readFileSync(join(DIR, FILE), 'utf8');
const before = readFileSync(join(DIR, BEFORE), 'utf8');
const STEP = 'public.fn_ca_engine_crash_watch_step';
const OUTCOMES = [
  'confirmed_restart',
  'same_instance_kept_serving',
  'endpoint_recovered_unconfirmed',
];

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

describe('LAW: a reachability failure is not counted as an engine crash', () => {
  it('is one transaction with a live proof that names the December 4 record', () => {
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trim()).toMatch(/COMMIT;$/);
    expect(sql).not.toMatch(/[–—]/);
    const proof = /^-- @live-proof: (.*)$/m.exec(sql)![1];
    expect(proof).toContain("WHERE o.event_id = 11) = 'same_instance_kept_serving'");
    // The original record still says what it said.
    expect(proof).toContain("WHERE e.id = 11) = 'killed'");
    expect(proof).toContain(
      "'937401d7-0ad1-4fb2-866a-c6d7ad7fe273' AND x.kind = 'engine_crash_outcome'"
    );
    expect(proof).toContain("r.alertname_pattern = 'EngineUnreachable') = 'engine_crash'");
  });

  it('an outcome is one of three, one per event, with no foreign key, and append-only', () => {
    const table = sql.slice(
      sql.indexOf('CREATE TABLE smarter_private.ca_engine_crash_outcomes ('),
      sql.indexOf('ALTER TABLE smarter_private.ca_engine_crash_outcomes ENABLE ROW LEVEL SECURITY;')
    );
    expect(table).toContain('event_id bigint PRIMARY KEY');
    expect(table).toContain(`CHECK (outcome IN (${OUTCOMES.map((o) => `'${o}'`).join(', ')}))`);
    expect(table).not.toMatch(/REFERENCES/i);
    expect(sql).toContain(
      'BEFORE UPDATE OR DELETE ON smarter_private.ca_engine_crash_outcomes\n  FOR EACH ROW EXECUTE FUNCTION smarter_private.ca_engine_crash_outcomes_append_only();'
    );
    expect(body(sql, 'smarter_private.ca_engine_crash_outcomes_append_only')).toContain(
      'RAISE EXCEPTION'
    );
    expect(sql).toContain(
      'REVOKE ALL ON smarter_private.ca_engine_crash_outcomes FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('the watch step is the 20261204172049 body plus the outcome, nothing removed', () => {
    const was = body(before, STEP).split('\n');
    const now = body(sql, STEP).split('\n');
    // Every earlier line is still there, in order.
    let at = 0;
    for (const line of was) {
      const found = now.indexOf(line, at);
      expect(found, `kept: ${line.trim().slice(0, 80)}`).toBeGreaterThanOrEqual(at);
      at = found + 1;
    }
    const added = now.length - was.length;
    expect(added).toBeGreaterThan(0);
    expect(added).toBeLessThan(40);
    // The thresholds and the alert names the page depends on are untouched.
    const step = body(sql, STEP);
    expect(step).toContain('st.down_failures >= 2 AND v_down_s >= 25');
    expect(step).toContain("'EngineUnreachable'");
    expect(step).toContain("'EngineCrashed'");
  });

  it('the step records the outcome it verified, after the page and before the follow-up', () => {
    const step = body(sql, STEP);
    expect(step).toContain(
      "CASE WHEN v_same_process THEN 'same_instance_kept_serving' ELSE 'endpoint_recovered_unconfirmed' END"
    );
    // Identity and uptime, as 20261204172049 defines continuity.
    expect(step).toContain(
      "v_same_process := st.instance_id = v_instance AND v_instance NOT LIKE 'pid-%'"
    );
    for (const k of [
      "'instance', v_instance",
      "'uptime_s', round(v_uptime)",
      "'previous_instance', st.instance_id",
      "'previous_uptime_s', st.uptime_s",
    ]) {
      expect(step.split(k).length - 1, k).toBeGreaterThanOrEqual(2);
    }
    expect(step).toContain('|| v_recovery_evidence');
    const restart = step.indexOf(
      "PERFORM smarter_private.ca_engine_crash_record_outcome(v_event, 'confirmed_restart', v_outcome, 'watch', p_now);"
    );
    const ended = step.indexOf(
      "PERFORM smarter_private.ca_engine_crash_record_outcome(st.down_event_id, 'confirmed_restart',"
    );
    const page = step.indexOf(
      "CASE WHEN p_key = 'drill' THEN 'EngineCrashAlarmDrill' ELSE 'EngineCrashed' END,"
    );
    expect(page).toBeGreaterThan(0);
    expect(restart).toBeGreaterThan(page);
    expect(ended).toBeGreaterThan(restart);
    const recovered = step.indexOf(
      'PERFORM smarter_private.ca_engine_crash_record_outcome(st.down_event_id,\n'
    );
    const followup = step.indexOf(
      'PERFORM smarter_private.ca_engine_crash_followup(st.down_event_id, st.down_event_id, NULL);'
    );
    expect(recovered).toBeGreaterThan(ended);
    expect(followup).toBeGreaterThan(recovered);
  });

  it('recording an outcome never raises, writes once, and appends to the incident', () => {
    const rec = body(sql, 'smarter_private.ca_engine_crash_record_outcome');
    expect(rec).toContain('ON CONFLICT (event_id) DO NOTHING;');
    expect(rec).toMatch(/IF v_rows = 0 THEN\s+RETURN false;/);
    expect(rec).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING[^;]+;\s+RETURN false;/);
    expect(rec).toContain(
      'INSERT INTO smarter_private.reliability_incident_events (incident_id, kind, detail)'
    );
    expect(rec).toContain("'engine_crash_outcome'");
    expect(rec).toContain('o.inbox_event_id = e.alert_event_id');
    expect(rec).not.toMatch(/UPDATE\s+smarter_private\.ca_engine_crash_events/);
  });

  it('counts read one view: its own outcome, else the episode, else open or undecided', () => {
    const view = sql.slice(
      sql.indexOf('CREATE VIEW smarter_private.ca_engine_crash_incident_outcomes'),
      sql.indexOf('REVOKE ALL ON smarter_private.ca_engine_crash_incident_outcomes')
    );
    expect(view).toContain('WITH (security_invoker = true)');
    expect(view).toContain("WHERE i.incident_class = 'engine_crash'");
    expect(view).toContain('coalesce(oc.outcome, ep.episode_outcome)');
    expect(view).toContain("WHEN e.id IS NOT NULL AND e.back_at IS NULL THEN 'open'");
    expect(view).toContain("ELSE 'undecided' END AS counted_as");
    expect(view).toContain('GROUP BY l.group_key');
  });

  it('the page, the class, the grouping and the schedule are not touched', () => {
    const c = code(sql);
    for (const fn of [
      'smarter_private.ca_engine_crash_episode',
      'smarter_private.ca_engine_crash_emit',
      'smarter_private.ca_engine_crash_followup',
      'smarter_private.ca_engine_crash_render_event',
      'smarter_private.ca_engine_crash_render',
      'smarter_private.reliability_render_escalation',
      'public.fn_ca_engine_crash_watch_tick',
      'public.fn_ca_engine_crash_watch_selfcheck',
      'public.fn_ca_engine_exit_cause',
      'public.fn_ca_engine_quiet_reason',
    ]) {
      expect(c, fn).not.toContain(`FUNCTION ${fn}(`);
    }
    expect(c).not.toMatch(
      /(INSERT INTO|UPDATE|DELETE FROM)\s+smarter_private\.reliability_alert_classes/
    );
    expect(c).not.toMatch(/cron\.(schedule|unschedule|alter_job)/);
    expect(c).not.toMatch(/(UPDATE|DELETE FROM)\s+smarter_private\.reliability_incidents/);
    // EngineUnreachable is still the engine_crash class the grouping trigger reads.
    const root = readFileSync(join(DIR, CRASH_ROOT), 'utf8');
    expect(root).toContain("'engine-crash-alarm', 'EngineUnreachable', '%', '%', 'engine_crash',");
    expect(body(root, 'smarter_private.ca_engine_crash_episode')).toContain(
      "IF NEW.incident_class IS DISTINCT FROM 'engine_crash' THEN"
    );
  });

  it('December 4 gets its finding appended, and its record is never rewritten', () => {
    const outside = code(sql.replace(body(sql, STEP), ''));
    // Outside the watch step, no statement changes or removes a crash event.
    expect(outside).not.toMatch(/(UPDATE|DELETE FROM)\s+smarter_private\.ca_engine_crash_events/);
    const finding = sql.slice(sql.indexOf('DO $finding$'), sql.indexOf('$finding$;'));
    expect(finding).toContain(
      "smarter_private.ca_engine_crash_record_outcome(11, 'same_instance_kept_serving'"
    );
    expect(finding).toContain("e.id = 11 AND e.watch_key = 'live' AND e.kind = 'outage'");
    expect(finding).toContain("c_instance constant text := '1-9162f23f'");
    // It refuses when the engine's own lifecycle log says the instance stopped.
    expect(finding).toMatch(/l\.event <> 'boot'[\s\S]+RAISE EXCEPTION 'event 11 finding refused/);
    expect(finding).toContain("'review:20261205210935'");
  });

  it('carries a probe and a rehearsal verify query that speaks the verdict words', () => {
    expect(sql).toContain(`-- @probe-for: ${STEP}\nDO $probe$`);
    expect(sql).toContain("RAISE EXCEPTION 'probe-unwind';");
    expect(existsSync(join(ROOT_DIR, VERIFY))).toBe(true);
    const verify = readFileSync(join(ROOT_DIR, VERIFY), 'utf8');
    expect(verify).toContain("RAISE EXCEPTION 'VERIFY PASSED:");
    expect(verify).toContain("RAISE EXCEPTION 'VERIFY FAILED:");
    expect(verify).toContain("RAISE NOTICE 'VERIFY ERROR:");
    expect(verify).toContain('VERIFY COULD NOT RUN: this database holds incidents or crash events');
  });

  it('no later migration drops the record, opens it to rewriting, or redefines the step without it', () => {
    const index = files.indexOf(FILE);
    expect(index).toBeGreaterThanOrEqual(0);
    for (const f of files.slice(index + 1)) {
      const later = code(readFileSync(join(DIR, f), 'utf8'));
      expect(later, f).not.toMatch(
        /DROP\s+(TABLE|VIEW|TRIGGER|FUNCTION)\s+(IF\s+EXISTS\s+)?[^;]*ca_engine_crash_(outcomes|incident_outcomes|record_outcome|outcome_text)/i
      );
      expect(later, f).not.toMatch(/DISABLE\s+TRIGGER\s+[^;]*ca_engine_crash_outcomes/i);
      expect(later, f).not.toMatch(/TRUNCATE[^;]*ca_engine_crash_outcomes/i);
      if (later.includes(`CREATE OR REPLACE FUNCTION ${STEP}(`)) {
        expect(later, `${f} redefines the watch step without recording the outcome`).toContain(
          'smarter_private.ca_engine_crash_record_outcome('
        );
        expect(later, f).toContain("'same_instance_kept_serving'");
      }
    }
  });
});
