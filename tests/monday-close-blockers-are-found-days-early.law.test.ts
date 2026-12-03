/**
 * MONDAY CLOSE BLOCKERS ARE FOUND DAYS EARLY (2026-12-03).
 *
 * Pinned on migration
 * 20261203005800_monday_close_blockers_are_flagged_nightly_and_rehearsed_sund.sql.
 *
 * The union square-up was issued late four weeks running (Wed 3:05 AM, then
 * Mon 8:47 PM, Mon 8:04 PM and Tue 7:25 PM) because the close met its
 * blockers only at 4 AM Monday. Each one (an unproven hand, outcomes with no
 * game scope, a club statement that would not prove) could be read days
 * earlier with the predicates the close itself uses. This law keeps that
 * watch read-only, cheap on weeknights, complete on Sunday night, and wired.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sql = readFileSync(
  join(
    process.cwd(),
    'supabase/migrations/20261203005800_monday_close_blockers_are_flagged_nightly_and_rehearsed_sund.sql'
  ),
  'utf8'
);

const start = sql.indexOf('CREATE OR REPLACE FUNCTION smarter_private.weekly_close_blocker_watch(');
const end = sql.indexOf('$function$;', start);
const fn = sql.slice(start, end);

describe('Monday close blockers are found days early', () => {
  it('is one transaction, proven before commit and proven live', () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    expect(sql).toMatch(/^-- @probe-for: smarter_private\.weekly_close_blocker_watch$/m);
    expect(sql.match(/^-- @live-proof: /gm)?.length).toBe(2);
  });

  it('proves itself at install on an empty 1970 week, inside the 12 s budget', () => {
    expect(sql).toContain("SET LOCAL statement_timeout = '10s';");
    const probe = sql.slice(sql.indexOf('DO $probe$'), sql.indexOf('END $probe$;'));
    const calls = probe.match(/weekly_close_blocker_watch\(([^)]*)\)/g) ?? [];
    expect(calls.length).toBe(3);
    for (const call of calls) expect(call).toContain("'1970-01-05 12:00+00'::timestamptz");
  });

  it('runs at 10 PM Chicago every night, whatever daylight saving does', () => {
    expect(sql).toContain(
      "SELECT cron.schedule('weekly-close-blocker-watch', '0 3,4 * * *',"
    );
    expect(fn).toContain("v_local timestamp := COALESCE(p_now, clock_timestamp()) AT TIME ZONE 'America/Chicago'");
    // The cron passes no p_now, so production always reads the real clock.
    expect(sql).toContain('SELECT smarter_private.weekly_close_blocker_watch();$cron$');
    expect(fn).toContain('extract(hour FROM v_local) <> 22');
    expect(fn).toContain('pg_try_advisory_xact_lock');
  });

  it('reads the hands the P&L will refuse with the close’s own predicates', () => {
    expect(fn).toContain('public.fn_union_pnl_week_shaped_hands(u, s, w, v_proj)');
    expect(fn).toContain('NOT public.fn_union_pnl_cash_outcome_accepted(o)');
    expect(fn).toContain("public.fn_union_pnl_projection_ready('cash_outcome_touches')");
    expect(fn).toContain('public.fn_union_pnl_cash_outcome_link(q)');
    expect(fn).toContain('public.union_pnl_original_flows');
    expect(fn).toContain('smarter_private.weekly_payout_scope_plan(e, v_run_at)');
  });

  it('proves every club statement only on Sunday night, as the cascade does', () => {
    expect(fn).toContain('extract(isodow FROM v_local) = 7');
    const sunday = fn.indexOf('IF v_full THEN');
    expect(sunday).toBeGreaterThan(-1);
    expect(fn.indexOf('public.fn_accounting_tournament_week_quality(c, s, w)')).toBeGreaterThan(sunday);
  });

  it('certifies, settles and moves nothing, and never asks the heavy close reads about an open week', () => {
    for (const forbidden of [
      'fn_union_pnl_close_quality(',
      'fn_union_pnl_evidence_report(',
      'fn_union_pnl_certify_posthand_escrow(',
      'fn_accounting_close_certify(',
      'fn_union_settlement_cascade(',
      'fn_process_weekly_accounting_scope(',
      'chip_transactions',
      'chip_balance',
      'settlement_invoices',
      'INSERT INTO',
      'DELETE FROM',
    ]) {
      expect(fn, forbidden).not.toContain(forbidden);
    }
    const updates = fn.match(/UPDATE\s+[a-z_.]+/g) ?? [];
    expect(updates.length).toBeGreaterThan(0);
    for (const u of updates) expect(u).toBe('UPDATE public.operational_alert_events');
  });

  it('says so once per week, check and scope, in the weekly payout lane, and resolves what is gone', () => {
    expect(fn).toContain("'weekly-payout', v_key, 'MondayCloseBlockerFoundEarly', 'firing'");
    expect(fn).toContain("v_key := 'close-blocker:' || v_tag || ':' || (f->>'check') || ':' || (f->>'scope')");
    expect(fn).toContain("SET status = 'resolved'");
    expect(fn).toContain("'MondayCloseWatchRan', 'info', 'info'");
  });
});
