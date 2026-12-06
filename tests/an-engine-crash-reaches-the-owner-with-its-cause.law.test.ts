/**
 * AN ENGINE CRASH REACHES THE OWNER WITH ITS CAUSE, INSIDE A MINUTE
 * (owner order 2026-12-03).
 *
 * Migration 20261203042144 watches the live engine from OUTSIDE its host
 * (pg_cron reads https://engine.smarter.poker/health every 15 seconds), reads
 * the stopped instance's own exit record from engine_lifecycle_logs, and sends
 * one Club Arena Messenger message per crash through the Reliability
 * Controller, with a follow-up when the engine comes back. Alertmanager also
 * emails the owner for the three engine crash alerts.
 *
 * This law keeps the alarm from silently stopping: the 15-second job, the
 * self-check that pages when that job stops, the engine_crash class for every
 * engine crash signal, the crash message branch in the escalation renderer,
 * the one-message-per-crash grouping trigger, the quiet windows (maintenance
 * breaks and 4 to 6 AM Chicago, never anything wider), the drill, the email
 * route, and that no later migration unschedules or drops any of it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sliceBetween, sliceYamlEntry } from './helpers/sourceWindow';

const ROOT_DIR = join(__dirname, '..');
const DIR = join(ROOT_DIR, 'supabase', 'migrations');
const ROOT = '20261203042144_an_engine_crash_reaches_the_owner_with_its_cause.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const sql = readFileSync(join(DIR, ROOT), 'utf8');
const AM = readFileSync(join(ROOT_DIR, 'infra', 'monitoring', 'alertmanager.yml'), 'utf8');
const LAW_DOC = readFileSync(
  join(ROOT_DIR, 'docs', 'laws.d', 'an-engine-crash-reaches-the-owner-with-its-cause.md'),
  'utf8'
);
const ROUTES = readFileSync(
  join(ROOT_DIR, 'infra', 'monitoring', 'test-tournament-routes.sh'),
  'utf8'
);

function body(name: string): string {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
  expect(start, `${name} is defined`).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf('$function$;', start);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end);
}

describe('an engine crash reaches the owner with its cause', () => {
  it('is one transaction with a live proof, and pins the renderer it patches', () => {
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trim()).toMatch(/COMMIT;$/);
    expect(sql).not.toMatch(/[–—]/);
    expect(sql).toContain("IF md5(v_def) <> '85527cebffa438a34d06cd359557b79d' THEN");
    expect(sql).toContain('reliability_render_escalation anchor is not unique');
  });

  it('watches from outside every 15 seconds, and a self-check pages when the watch stops', () => {
    expect(sql).toContain(
      "SELECT cron.schedule('ca-engine-crash-watch-15s', '15 seconds', 'SELECT public.fn_ca_engine_crash_watch_tick()');"
    );
    expect(sql).toContain(
      "SELECT cron.schedule('ca-engine-crash-watch-selfcheck', '* * * * *', 'SELECT public.fn_ca_engine_crash_watch_selfcheck()');"
    );
    const tick = body('public.fn_ca_engine_crash_watch_tick');
    expect(tick).toContain("'GET', 'https://engine.smarter.poker/health'");
    expect(tick).toContain("extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '5000')");
    const self = body('public.fn_ca_engine_crash_watch_selfcheck');
    expect(self).toContain("jobname = 'ca-engine-crash-watch-15s' AND active");
    expect(self).toContain("interval '90 seconds'");
    expect(self).toContain("'EngineCrashAlarmSilent', 'firing', 'critical'");
  });

  it('pages a restart and an outage, each inside a minute, with the cause and what was running', () => {
    const step = body('public.fn_ca_engine_crash_watch_step');
    // A restart is a process younger than the time since the last healthy read.
    expect(step).toContain('v_uptime < extract(epoch FROM (p_now - st.last_ok_at)) + 5');
    // An outage pages after two failed reads spanning 25 seconds.
    expect(step).toContain('st.down_failures >= 2 AND v_down_s >= 25');
    expect(step).toContain('public.fn_ca_engine_exit_cause(st.instance_id, st.snapshot)');
    expect(step).toContain("'EngineCrashed'");
    expect(step).toContain("'EngineUnreachable'");
    // The single follow-up after a DOWN page.
    expect(step).toContain('smarter_private.ca_engine_crash_followup(st.down_event_id');
    for (const k of ["'games'", "'tables_dealing'", "'players_seated'", "'rss_mb'", "'release'"]) {
      expect(step).toContain(k);
    }
  });

  it('reads the cause from the stopped instance own exit record, and says so when there is none', () => {
    const cause = body('public.fn_ca_engine_exit_cause');
    for (const ev of [
      'fatal_error',
      'leadership_shutdown',
      'shutdown_failed',
      'shutdown_deadline',
      'shutdown_signal',
    ]) {
      expect(cause).toContain(`'${ev}'`);
    }
    expect(cause).toContain(
      'killed outright (out of memory or SIGKILL) or the host itself restarted'
    );
    expect(cause).toContain("r.detail->>'stack'");
  });

  it('quiet windows are the maintenance breaks and 4 to 6 AM Chicago, nothing wider', () => {
    const quiet = body('public.fn_ca_engine_quiet_reason');
    expect(quiet).toContain('FROM public.engine_maintenance_break b');
    expect(quiet).toContain('FROM public.engine_maintenance_break_log l');
    expect(quiet).toContain("time '04:00'");
    expect(quiet).toContain("time '06:00'");
    expect(quiet).toContain("'America/Chicago'");
    expect(quiet).not.toMatch(/interval '(1[3-9]|[2-9]\d) minutes'/);
  });

  it('every engine crash signal is one class, one group per 15 minutes, one crash message', () => {
    for (const a of ['EngineCrashed', 'EngineUnreachable', 'EngineCrashAlarmDrill']) {
      expect(sql).toContain(`'engine-crash-alarm', '${a}', '%', '%', 'engine_crash',`);
    }
    expect(sql).toContain(
      "'engine-crash-alarm', 'EngineCrashAlarmSilent', '%', '%', 'monitoring_self',"
    );
    for (const a of ['EngineDown', 'EngineScrapeDown', 'EngineRestartedOutsideTheBreak']) {
      expect(sql).toContain(
        `SET incident_class = 'engine_crash', note = left(coalesce(note, '') || '; engine_crash since 20261203042144', 500)\n WHERE source_pattern = '%' AND alertname_pattern = '${a}' AND severity_pattern = '%' AND job_pattern = '%';`
      );
    }
    expect(sql).toContain(
      'BEFORE INSERT OR UPDATE OF recurrence_count, severity ON smarter_private.reliability_incidents'
    );
    const episode = body('smarter_private.ca_engine_crash_episode');
    expect(episode).toContain("interval '15 minutes'");
    expect(sql).toContain("IF i.incident_class = ''engine_crash'' THEN");
    expect(sql).toContain('ENGINE CRASH MESSAGE (20261203042144)');
    const emit = body('smarter_private.ca_engine_crash_emit');
    // A crash whose escalation attached to an earlier message still gets its own.
    expect(emit).toContain(
      "v_incident, 'status_change', smarter_private.ca_engine_crash_render_event(e.id, v_incident, NULL)"
    );
    expect(emit).toContain('smarter_private.reliability_deliver_notifications(5, v_note)');
  });

  it('the drill runs on its own watch key with made-up readings and says DRILL', () => {
    const drill = body('public.fn_ca_engine_crash_watch_drill');
    expect(drill).toContain("fn_ca_engine_crash_watch_step('drill'");
    expect(drill).not.toContain("fn_ca_engine_crash_watch_step('live'");
    expect(drill).not.toMatch(/engine\.smarter\.poker/);
    expect(body('smarter_private.ca_engine_crash_render_event')).toContain(
      "'DRILL, not a real crash. '"
    );
  });

  it('nothing here is callable by anon or authenticated', () => {
    for (const fn of [
      'public.fn_ca_engine_crash_watch_tick()',
      'public.fn_ca_engine_crash_watch_selfcheck()',
      'public.fn_ca_engine_crash_watch_drill()',
      'public.fn_ca_engine_crash_watch_step(text, jsonb, timestamptz)',
      'public.fn_ca_engine_exit_cause(text, jsonb)',
    ]) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon, authenticated;`);
    }
  });

  it('Alertmanager emails the owner for the three engine crash alerts, then keeps the critical email', () => {
    expect(AM).toContain('alertname=~"EngineDown|EngineScrapeDown|EngineRestartedOutsideTheBreak"');
    expect(AM).toContain('receiver: email-engine-crash');
    // The recipient is named once, in the law's own entry (docs/laws.d), and
    // the email-engine-crash receiver must send to exactly that address.
    const owner = /Alertmanager also emails (\S+@\S+) for/.exec(LAW_DOC)?.[1];
    expect(owner, 'docs/laws.d entry names the owner address').toBeTruthy();
    expect(sliceYamlEntry(AM, '- name: email-engine-crash')).toContain(`- to: '${owner}'`);
    // The route entry runs from its receiver line to the next sibling route.
    const route = sliceBetween(AM, 'receiver: email-engine-crash', '\n    - matchers:');
    expect(route).toContain('continue: true');
    expect(AM.indexOf('receiver: email-engine-crash')).toBeLessThan(
      AM.lastIndexOf('receiver: email-critical\n      group_wait: 10s')
    );
    expect(ROUTES).toContain('--verify.receivers=codex-inbox,email-engine-crash,email-critical');
  });

  it('no later migration unschedules the watch, drops its functions, or removes the crash branch', () => {
    const rootIndex = files.indexOf(ROOT);
    expect(rootIndex).toBeGreaterThanOrEqual(0);
    for (const f of files.slice(rootIndex + 1)) {
      const later = readFileSync(join(DIR, f), 'utf8');
      expect(later, f).not.toMatch(/cron\.unschedule\([^)]*ca-engine-crash-watch/);
      expect(later, f).not.toMatch(
        /DROP\s+(FUNCTION|TABLE|TRIGGER)\s+(IF\s+EXISTS\s+)?[^;]*ca_engine_crash/i
      );
      expect(later, f).not.toMatch(
        /DROP\s+FUNCTION\s+(IF\s+EXISTS\s+)?public\.fn_ca_engine_(crash_watch|exit_cause|quiet_reason)/i
      );
      if (
        /CREATE OR REPLACE FUNCTION smarter_private\.reliability_render_escalation\(/.test(later)
      ) {
        expect(later, `${f} redefines the renderer without the engine crash branch`).toContain(
          "incident_class = 'engine_crash'"
        );
      }
    }
  });

  it('the external watcher keeps the full connection timeout, records elapsed_ms, and leaves missing exit records as unknown rather than killed (20261204172049)', () => {
    const reachFile = '20261204172049_engine_reachability_requires_observed_evidence.sql';
    const reachIdx = files.indexOf(reachFile);
    expect(reachIdx).toBeGreaterThan(files.indexOf(ROOT));

    const latestTickSql = [reachFile, ...files.slice(reachIdx + 1)]
      .map((f) => readFileSync(join(DIR, f), 'utf8'))
      .filter((txt) =>
        /CREATE OR REPLACE FUNCTION public\.fn_ca_engine_crash_watch_tick\(/.test(txt)
      )
      .at(-1)!;
    expect(latestTickSql).toContain('CURLOPT_CONNECTTIMEOUT');
    expect(latestTickSql).toContain('CURLOPT_TIMEOUT_MS');
    expect(latestTickSql).toContain("current_setting('http.timeout_msec', true)");
    expect(latestTickSql).toContain("'elapsed_ms', v_elapsed_ms");

    const latestCauseSql = [reachFile, ...files.slice(reachIdx + 1)]
      .map((f) => readFileSync(join(DIR, f), 'utf8'))
      .filter((txt) => /CREATE OR REPLACE FUNCTION public\.fn_ca_engine_exit_cause\(/.test(txt))
      .at(-1)!;
    const causeStart = latestCauseSql.indexOf(
      'CREATE OR REPLACE FUNCTION public.fn_ca_engine_exit_cause('
    );
    const causeBody = latestCauseSql.slice(
      causeStart,
      latestCauseSql.indexOf('$function$;', causeStart)
    );
    expect(causeBody).toContain("'kind', 'unknown'");
    expect(causeBody).toContain('the engine restarted without a recorded exit reason');
    expect(causeBody).not.toContain("'kind', 'killed'");
  });
});
