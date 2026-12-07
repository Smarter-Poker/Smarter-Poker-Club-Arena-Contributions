/**
 * EVERY CASH SEAT REQUEST ENDS EXACTLY ONCE, WITH A REASON (2026-12-07)
 *
 * The cash horse-only table caps are judged on whether they make a person wait
 * for a seat. migration 20261207180428 records one request id from Join Game
 * (or a table list) through offer, delivery, display and buy-in to a seat or an
 * explicit end reason. A request with no end, or with two, makes the report
 * lie, so the shape that guarantees exactly one is pinned here, and the native
 * proof (scripts/ci/test-cash-seat-receipts-postgres.mjs) drives every reason.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const SQL = readFileSync(
  join(ROOT, 'supabase/migrations/20261207180428_cash_seat_wait_is_measured.sql'),
  'utf8'
);
const REASONS = [
  'seated',
  'expired_unoffered',
  'expired_unseen',
  'expired_seen_not_accepted',
  'declined',
  'insufficient_funds',
  'cancelled_by_player',
  'cancelled_by_platform',
  'superseded',
  'table_closed',
];

describe('a cash seat request ends exactly once', () => {
  it('the database refuses a second end for one request', () => {
    expect(SQL).toMatch(
      /CREATE UNIQUE INDEX cash_seat_receipts_one_end_uidx\s+ON smarter_private\.cash_seat_receipts \(request_id\) WHERE stage = 'ended'/
    );
    expect(SQL).toMatch(/CHECK \(\(stage IN \('offer_ended', 'ended'\)\) = \(reason IS NOT NULL\)/);
  });

  it('every end is written idempotently', () => {
    const endInserts = SQL.split(/INSERT INTO smarter_private\.cash_seat_receipts/).slice(1);
    expect(endInserts.length).toBeGreaterThan(5);
    for (const stmt of endInserts) {
      expect(stmt.slice(0, stmt.indexOf(';'))).toMatch(/ON CONFLICT DO NOTHING/);
    }
  });

  it('both queues end their requests whatever function writes the row', () => {
    expect(SQL).toMatch(
      /CREATE TRIGGER zz_cash_seat_receipts_offer\s+AFTER INSERT OR DELETE OR UPDATE OF status, notified_at ON public\.table_waitlist/
    );
    expect(SQL).toMatch(
      /CREATE TRIGGER zz_cash_seat_receipts_request\s+AFTER INSERT OR UPDATE OF status ON public\.cash_game_waitlist/
    );
  });

  it('names every end reason the owner asked for and produces each one', () => {
    for (const reason of REASONS) {
      expect(SQL, reason).toContain(`'${reason}'`);
      // produced, not only allowed: appears again after the CHECK list
      expect(SQL.split(`'${reason}'`).length, reason).toBeGreaterThan(2);
    }
  });

  it('measures and never changes who is seated', () => {
    // No queue function is replaced; the recorders swallow their own errors.
    expect(SQL).not.toMatch(
      /CREATE OR REPLACE FUNCTION public\.fn_(offer_open_seat|cash_game_join|cash_cluster_tick)/
    );
    expect(SQL.match(/EXCEPTION WHEN OTHERS THEN/g)?.length).toBe(2);
    expect(SQL).not.toMatch(/REFERENCES/);
    expect(SQL).not.toMatch(/cron\.schedule/);
    expect(SQL).not.toMatch(/supabase_realtime/);
  });

  it('a browser reaches the receipts only through its own offer', () => {
    expect(SQL).toMatch(/WHERE w\.id = p_offer_id AND w\.user_id = v_uid/);
    expect(SQL).toMatch(
      /REVOKE ALL ON smarter_private\.cash_seat_receipts FROM PUBLIC, anon, authenticated/
    );
    expect(SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_cash_seat_service_report\(timestamptz,timestamptz\) FROM PUBLIC, anon, authenticated/
    );
    expect(SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_cash_seat_receipt\(uuid,timestamptz,text,text\) FROM PUBLIC, anon;/
    );
  });

  it('people and horses are reported side by side, never filtered out', () => {
    expect(SQL).toMatch(/'humans', coalesce\(\(SELECT body FROM section WHERE NOT is_horse\)/);
    expect(SQL).toMatch(/'horses', coalesce\(\(SELECT body FROM section WHERE is_horse\)/);
  });

  it('the native proof exists and hosted CI runs it through the cash proof chain', () => {
    expect(existsSync(join(ROOT, 'scripts/ci/test-cash-seat-receipts-postgres.mjs'))).toBe(true);
    const chain = readFileSync(join(ROOT, 'scripts/ci/test-hourly-cash-caps-postgres.py'), 'utf8');
    expect(chain).toContain(
      "'node','--test',str(ROOT/'scripts/ci/test-cash-seat-receipts-postgres.mjs')"
    );
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    expect(ci).toContain('run: python3 -B scripts/ci/test-hourly-cash-caps-postgres.py');
  });
});
