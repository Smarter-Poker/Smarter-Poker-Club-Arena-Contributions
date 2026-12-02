/**
 * A FINANCIAL-ALERTS LATE RESOLUTION IS PROVED BY ITS VERIFIED ALERT ROWS (2026-12-02).
 *
 * Incident 24cc0da7-0ac0-4c95-b501-762ce750f5da (weekly_club_accounting):
 * all three financial_alerts members resolved cleanly with verified
 * union_accounting_runs receipts after the incident had aged into
 * stale_unverified (>24 h). The controller received all three resolve signals
 * and marked every member resolved, but never transitioned the incident out of
 * stale_unverified because smarter_private.reliability_proved_source_resolution
 * did not include 'financial-alerts'.
 *
 * Migration 20261202065752 adds a strict 'financial-alerts' proof branch
 * requiring a same-episode financial-alerts-updates resolved observation and
 * requiring EVERY member of the episode to map to a resolved public.financial_alerts
 * row carrying verified/re-measured resolution text after last_firing_at, and
 * admits already-received proved stale incidents strictly through
 * smarter_private.reliability_transition.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const MIGRATION = '20261202065752_financial_alerts_late_resolution_is_proved_by_verified_rows.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const sql = readFileSync(join(DIR, MIGRATION), 'utf8');

describe('financial-alerts late resolution is proved by verified alert rows', () => {
  it('pins exact pre-image and post-image hashes and includes probe and live-proof', () => {
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toContain("md5(v_def) IS DISTINCT FROM '205f565996a8e5b6b4c2205f2c229527'");
    expect(sql).toContain(
      "md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '5632e498e4c0bab2a7b55f3d34af3e3e'"
    );
    expect(sql).toContain('-- @probe-for: smarter_private.reliability_proved_source_resolution');
  });

  it('requires same-episode financial-alerts-updates resolve and verified/re-measured financial_alerts rows for every member', () => {
    expect(sql).toContain("i.source='financial-alerts'");
    expect(sql).toContain("e.source='financial-alerts-updates'");
    expect(sql).toContain("m.member_key LIKE 'financial-alert:%'");
    expect(sql).toContain('FROM public.financial_alerts fa');
    expect(sql).toContain('fa.resolved IS TRUE');
    expect(sql).toContain('fa.resolved_at>=m.last_firing_at');
    expect(sql).toContain("fa.resolution ILIKE 'verified%' OR fa.resolution ILIKE 're-measured%'");
  });

  it('admits already-received stale resolutions only through reliability_transition, never direct incident UPDATE', () => {
    const start = sql.indexOf('DO $received_financial_alert_resolutions$');
    const end = sql.indexOf('END $received_financial_alert_resolutions$;');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const block = sql.slice(start, end);
    expect(block).toContain("i.status = 'stale_unverified'");
    expect(block).toContain("i.source = 'financial-alerts'");
    expect(block).toContain('smarter_private.reliability_proved_source_resolution(i.id)');
    expect(block).toContain(
      "smarter_private.reliability_transition(\n      r.id,\n      'verifying',"
    );
    expect(block).not.toMatch(/UPDATE\s+smarter_private\.reliability_incidents/i);
  });

  it('no later migration redefines reliability_proved_source_resolution without the financial-alerts branch', () => {
    const idx = files.indexOf(MIGRATION);
    expect(idx).toBeGreaterThanOrEqual(0);
    for (const f of files.slice(idx + 1)) {
      const body = readFileSync(join(DIR, f), 'utf8');
      if (
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+smarter_private\.reliability_proved_source_resolution\b/i.test(
          body
        )
      ) {
        expect(
          body,
          `${f} redefines reliability_proved_source_resolution without financial-alerts`
        ).toContain("'financial-alerts'");
      }
    }
  });
});
