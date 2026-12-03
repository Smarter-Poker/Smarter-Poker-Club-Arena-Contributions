/**
 * A HORSE MEMBERSHIP IS A FLAT SEVENTY, AND WEEKLY RAKEBACK PUSHES ONCE (2026-12-02).
 *
 * Pinned on migration
 * 20261202231328_horses_hold_flat_seventy_and_weekly_rakeback_sends_one_push.sql.
 *
 * Dan: every horse earns a flat 70% rakeback. 20261102142544 wrote that onto
 * the rows that existed, and the horse club split inserted 22 Deep Stack
 * Society horses forty minutes later at the column default of 0, so for four
 * weeks they were paid on the volume ladder. The rate is now written by the
 * BEFORE INSERT trigger on club_members, so no insert path can create a horse
 * player at another rate.
 *
 * Every weekly rakeback recipient also got two pushes for one credit: one from
 * prepare_weekly_rakeback_credit_notices and 'rakeback_received' from
 * weekly_payout_finalize. Only the second one stays.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const sql = readFileSync(
  join(
    process.cwd(),
    'supabase/migrations/20261202231328_horses_hold_flat_seventy_and_weekly_rakeback_sends_one_push.sql'
  ),
  'utf8'
);

const body = (name: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
  expect(start).toBeGreaterThan(-1);
  const end = sql.indexOf('$function$;', start);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end);
};

describe('a horse membership is a flat seventy, and weekly rakeback pushes once', () => {
  it('is one transaction guarded by its predecessors and proven live', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toMatch(/SET LOCAL lock_timeout/);
    expect(sql.match(/^-- @live-proof: /gm)?.length).toBe(2);
    expect(sql).toContain("'7afde97b841511ee0553beeb6a703bc7'");
    expect(sql).toContain("'c92e7b0a5c5774df6402c8f6cbbaf1f7'");
  });

  it('writes the flat 70% on every horse player row in the trigger, after the permission check', () => {
    const guard = body('public.fn_member_rakeback_explicit_guard');
    const permission = guard.indexOf("RAISE EXCEPTION 'Individual Rakeback Must Be Set Through Its Agreement RPC'");
    const horse = guard.indexOf('p.is_horse');
    expect(permission).toBeGreaterThan(-1);
    expect(horse).toBeGreaterThan(permission);
    expect(guard).toMatch(/NEW\.role='player'/);
    expect(guard).toMatch(/NEW\.player_rakeback_pct:=0\.7000/);
    expect(guard).toMatch(/NEW\.player_rakeback_explicit:=true/);
    expect(guard).toMatch(/NEW\.rakeback_rate:=0\.70/);
  });

  it('corrects the active horse player rows that missed it, and only those', () => {
    const update = sql.slice(sql.indexOf('UPDATE public.club_members cm'));
    expect(update).toMatch(/p\.is_horse AND cm\.role='player'/);
    expect(update).toMatch(/cm\.status IN \('active','approved'\) AND c\.retired_at IS NULL/);
    expect(update).toMatch(/SET player_rakeback_pct=0\.7000, player_rakeback_explicit=true, rakeback_rate=0\.70/);
  });

  it('moves no money', () => {
    expect(sql).not.toMatch(/chip_balance\s*=/i);
    expect(sql).not.toMatch(/chip_transactions/i);
    expect(sql).not.toMatch(/fn_ca_mint|wallet_leg/i);
  });

  it('keeps the credit notice and its email, and queues no push for it', () => {
    const notices = body('smarter_private.prepare_weekly_rakeback_credit_notices');
    expect(notices).toContain('INSERT INTO smarter_private.weekly_rakeback_credit_notices');
    expect(notices).toMatch(/email_status/);
    expect(notices).not.toMatch(/push_outbox/);
    expect(notices).not.toMatch(/weekly_rakeback_credit'/);
  });
});
