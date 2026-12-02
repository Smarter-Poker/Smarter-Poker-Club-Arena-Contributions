/**
 * WEEKLY P&L PRECERTIFY ALERTS CLOSE ON VERIFIED UNION WEEK COMPLETION (2026-12-01).
 *
 * Incident 59818085-696e-4fa5-a39a-b41bcf390ab4: smarter_private.weekly_pnl_precertify
 * (added 2026-11-26) raises a critical financial_alerts row when a closed week's
 * union P&L is blocked before payout, and never runs again for that week once the
 * payout window begins. When the blocked union week later completed cleanly
 * (fade0000 2026-11-23..2026-11-30 after #12490), union_accounting_scheduler alerts
 * resolved automatically, while weekly_pnl_precertify (11cdb291) stayed open
 * because smarter_private.financial_alerts_proven_over (last updated 2026-11-24)
 * had no union_week_complete branch for weekly_pnl_precertify.
 *
 * Migration 20261202013927 adds that branch via a counted edit of the exact
 * production body, requiring a complete, successful union_accounting_runs row
 * for the exact (union_id, period_start, period_end) finished after alert creation.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const MIGRATION = '20261202013927_weekly_pnl_precertify_alerts_close_on_completed_week.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const sql = readFileSync(join(DIR, MIGRATION), 'utf8');

describe('weekly_pnl_precertify alerts close only on a verified completed union week', () => {
  it('pins the exact pre-image and post-image hashes and revokes public/API EXECUTE', () => {
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toContain("md5(v_def) IS DISTINCT FROM '984d813efc32298ec48def9cba9cb1c4'");
    expect(sql).toContain(
      "md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '3864bdeea6cd29ea317fe46fac63a544'"
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.financial_alerts_proven_over(boolean,integer) FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(sql).toContain('-- @probe-for: smarter_private.financial_alerts_proven_over');
  });

  it('requires exact union_id, period_start, period_end, status=complete, success=true, and finished_at > created_at', () => {
    expect(sql).toContain("WHEN a.source='weekly_pnl_precertify'");
    expect(sql).toContain("a.context->>'union_id' ~ c_uuid");
    expect(sql).toContain("a.context->>'period_start' ~ c_ts");
    expect(sql).toContain("a.context->>'period_end' ~ c_ts");
    expect(sql).toContain("r.scope_kind='union' AND r.scope_id=(a.context->>'union_id')::uuid");
    expect(sql).toContain(
      "r.status='complete' AND r.result->>'success'='true' AND r.finished_at>a.created_at"
    );
    expect(sql).toContain("'kind','union_week_complete'");
    expect(sql).toContain("WHEN 'union_week_complete' THEN 'verified: union '");
    expect(sql).toContain("'weekly_pnl_precertify'");
  });

  it('no later migration drops union_week_complete or weekly_pnl_precertify from financial_alerts_proven_over', () => {
    const idx = files.indexOf(MIGRATION);
    expect(idx).toBeGreaterThanOrEqual(0);
    for (const f of files.slice(idx + 1)) {
      const body = readFileSync(join(DIR, f), 'utf8');
      if (
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+smarter_private\.financial_alerts_proven_over\b/i.test(
          body
        )
      ) {
        expect(
          body,
          `${f} redefines financial_alerts_proven_over without weekly_pnl_precertify / union_week_complete`
        ).toContain('union_week_complete');
        expect(body).toContain('weekly_pnl_precertify');
      }
    }
  });
});
