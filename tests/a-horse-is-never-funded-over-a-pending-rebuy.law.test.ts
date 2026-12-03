/**
 * LAW: A HORSE IS NEVER FUNDED OVER A PENDING REBUY (2026-11-30, migration
 * 20261130134439, incident 59818085).
 *
 * Horse 13f916ec busted on table 85c580c7 and was funded twice for that one
 * bust: a pending 400 rebuy (16:58:18) and a direct 400 from
 * fn_horse_fund_from_treasury (16:58:19). The pending one was refunded, but
 * the hand's evidence could no longer be certified and the union week stayed
 * blocked. The Lightning top-up door closed the same race on 2026-11-19.
 *
 * What this pins:
 *   1. The funding door refuses with rebuy_already_pending while an
 *      unresolved table_pending_addons row exists, before the funding body
 *      runs, after locking the treasury then the seat (the body's own order),
 *      releasing its receipt claim.
 *   2. The engine maps that answer to 'pending', keeps the seat and asks the
 *      ledger sweep to deliver; it never treats it as declined.
 *   3. Horses and humans keep one rebuy in flight per seat (10.5): the rule
 *      never reads is_horse.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const sql = readFileSync(
  join(ROOT, 'supabase/migrations/20261130134439_a_horse_is_never_funded_over_a_pending_rebuy.sql'),
  'utf8'
);
const wallets = readFileSync(join(ROOT, 'server/src/services/supabase/wallets.ts'), 'utf8');
const settlement = readFileSync(join(ROOT, 'server/src/engine/ServerTableEngineSettlement.ts'), 'utf8');
const dealing = readFileSync(join(ROOT, 'server/src/engine/ServerTableEngineDealing.ts'), 'utf8');
const code = (t: string) => t.replace(/--[^\n]*/g, '');

describe('a horse is never funded over a pending rebuy', () => {
  it('the door refuses before the funding body, locking treasury then seat', () => {
    const n = code(sql).slice(code(sql).indexOf('$n$'));
    const club = n.indexOf('FROM public.clubs c WHERE c.id = v_fund_club FOR UPDATE');
    const seat = n.indexOf('FROM public.table_seats ts');
    const pending = n.indexOf('FROM public.table_pending_addons pa');
    const body = n.indexOf('fn_horse_fund_from_treasury_before_maintenance_gate');
    expect(club).toBeGreaterThan(0);
    expect(seat).toBeGreaterThan(club);
    expect(pending).toBeGreaterThan(seat);
    expect(body).toBeGreaterThan(pending);
    expect(n).toContain("'error', 'rebuy_already_pending'");
    expect(n).toContain('fn_release_entry_purchase_claim');
    expect(n).toContain('pa.resolved_at IS NULL');
    expect(code(sql)).not.toMatch(/is_horse/);
  });

  it('the engine keeps the seat and requests the sweep at EVERY autoRebuyHorse call site, without dropping the dead-table throttle', () => {
    expect(wallets).toContain("data.error === 'rebuy_already_pending'");
    expect(wallets).toContain("return { status: 'pending' };");
    for (const [label, src] of [
      ['ServerTableEngineSettlement.ts', settlement],
      ['ServerTableEngineDealing.ts', dealing],
    ] as const) {
      const calls = [...src.matchAll(/await autoRebuyHorse\(/g)];
      expect(calls.length, `${label} must call autoRebuyHorse`).toBeGreaterThan(0);
      for (const call of calls) {
        const after = src.slice(call.index!, call.index! + 900);
        const at = after.indexOf("if (funding.status === 'pending') {");
        expect(at, `${label} call at offset ${call.index} must handle funding.status === 'pending'`).toBeGreaterThan(0);
        const block = after.slice(at, after.indexOf('}', at));
        expect(block).toContain('this.requestPendingAddOnSweep();');
        expect(block).not.toContain('releaseBustedSeat');
        expect(block).not.toContain('bustRecoveryLastAttempt.delete');
      }
    }
  });
});
