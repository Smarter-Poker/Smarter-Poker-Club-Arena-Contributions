import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = join(__dirname, '..');
const MIGRATION = join(
  ROOT_DIR,
  'supabase',
  'migrations',
  '20261206055414_engine_crash_outcomes_reach_owner_digest_and_resolution.sql'
);

describe('LAW: engine crash outcomes reach owner, digest, and resolution proof', () => {
  it('ships a single-transaction migration with live proof and zero em dashes', () => {
    expect(existsSync(MIGRATION)).toBe(true);
    const sql = readFileSync(MIGRATION, 'utf8');
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trim()).toMatch(/COMMIT;$/);
    expect(sql).not.toMatch(/[–—]/);
    expect(sql).toContain('-- @live-proof:');
    expect(sql).not.toMatch(/cron\.(schedule|unschedule|alter_job)/);
  });

  it('proves engine-crash-alarm :resolved twins in fn_sp_original_alert_proof and reliability_proved_source_resolution', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain(
      "ELSIF original.source='engine-crash-alarm' AND original.status='firing' THEN"
    );
    expect(sql).toContain("AND closed.event_key=original.event_key||':resolved'");
    expect(sql).toContain("AND closed.payload->>'resolves'=original.event_key");
    expect(sql).toContain("kind:='engine_crash_alarm_resolved'");
    expect(sql).toContain("i.source IN ('sp-daily-digest','engine-crash-alarm')");
    expect(sql).toContain(
      "'verified_fixed','local_runtime_resolved','engine_crash_alarm_resolved'"
    );
  });

  it('excludes engine-crash-alarm :resolved twins from digest failure counts and tracks confirmed vs blip outcomes', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain(
      "(source LIKE 'local.%-runtime' OR source = 'engine-crash-alarm') AND status='resolved' AND jsonb_typeof(payload->'resolves')='string'"
    );
    expect(sql).toContain("'engine_crashes_confirmed'");
    expect(sql).toContain("'engine_reachability_blips'");
    expect(sql).toContain("v.counted_as = 'confirmed_restart'");
    expect(sql).toContain("v.counted_as = 'same_instance_kept_serving'");
  });

  it('wires status_change follow-ups and engine_crash_outcome into owner incident read and render_event', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    expect(sql).toContain("n.kind IN ('escalation', 'reminder', 'status_change')");
    expect(sql).toContain("'engine_crash_outcome', v_crash_outcome");
    expect(sql).toContain("'player_path_statement', v.player_path_evidence->>'statement'");
    expect(sql).toContain('Outcome: ');
    expect(sql).toContain('Player path: ');
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_reliability_incident_for_owner(uuid) TO authenticated;'
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.ca_engine_crash_render_event(bigint, uuid, text) FROM PUBLIC, anon, authenticated;'
    );
  });
});
