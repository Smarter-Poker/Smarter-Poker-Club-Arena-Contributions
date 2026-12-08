/**
 * HARDENING LAW — CASH GAME WAITLIST LIFECYCLE HARDENING (2026-12-08)
 *
 * Pins all 5 hard-coded DB waitlist safeguards introduced in
 * `20261208072628_waitlist_heartbeat_decline_cooldown_telemetry.sql`:
 *   1. Ghost / disconnected waiter pruning (`last_heartbeat_at`,
 *      `fn_cash_waitlist_heartbeat`, 10-minute non-horse pruning in both
 *      `fn_sweep_stale_waitlists` and `fn_cash_cluster_tick_uncapped`).
 *   2. Instant seat release on decline (`fn_decline_cash_seat_offer`) that
 *      releases active holds, records `stage = 'declined'` in
 *      `smarter_private.cash_seat_receipts`, and immediately promotes waiter #2.
 *   3. Auto-cancel other waitlists on seat-in ("First Seat Wins") via
 *      `keep_other_waitlists` in `fn_seat_insert_cancel_waitlist`.
 *   4. Consecutive-timeout anti-stall cooldown in `fn_cash_game_join`
 *      returning `waitlist_cooldown` + `cooldown_seconds` when the last 2
 *      terminal offers in 10 minutes expired (< 120s ago, no seated/accepted).
 *   5. End-to-end funnel telemetry accepting `buyin_opened`, `seated`,
 *      `declined`, and `insufficient_chips` in `cash_seat_receipts` and
 *      `fn_cash_seat_receipt`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationFiles, migrationNames } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const MIG_NAME = '20261208072628_waitlist_heartbeat_decline_cooldown_telemetry.sql';
const MIG = readFileSync(join(ROOT, 'supabase/migrations', MIG_NAME), 'utf8');
const END_REASON_MIG_NAME = '20261208125040_waitlist_decline_end_reason.sql';
const END_REASON_MIG = readFileSync(join(ROOT, 'supabase/migrations', END_REASON_MIG_NAME), 'utf8');

describe('cash game waitlist lifecycle hardening (2026-12-08)', () => {
  it('1. adds last_heartbeat_at, fn_cash_waitlist_heartbeat, and 10m non-horse ghost pruning', () => {
    expect(MIG).toContain(
      'ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now()'
    );
    expect(MIG).toContain('CREATE OR REPLACE FUNCTION public.fn_cash_waitlist_heartbeat()');
    expect(MIG).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cash_waitlist_heartbeat() FROM PUBLIC, anon;'
    );
    expect(MIG).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_cash_waitlist_heartbeat() TO authenticated, service_role;'
    );
    expect(MIG).toContain("w.last_heartbeat_at < now() - interval '10 minutes'");
    expect(MIG).toContain("w.last_heartbeat_at < v_now - interval '10 minutes'");
    expect(MIG).toContain('coalesce(p.is_horse, false) = true');
    expect(MIG).toContain("'ghosts_pruned', v_ghosts_pruned");
    expect(MIG).toContain("'ghost_waiters_pruned', v_n");
  });

  it('2. adds fn_decline_cash_seat_offer with hold release, declined receipt, and immediate promotion', () => {
    expect(MIG).toContain('CREATE OR REPLACE FUNCTION public.fn_decline_cash_seat_offer(');
    expect(MIG).toContain(
      'REVOKE ALL ON FUNCTION public.fn_decline_cash_seat_offer(uuid, text) FROM PUBLIC, anon;'
    );
    expect(MIG).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_decline_cash_seat_offer(uuid, text) TO authenticated, service_role;'
    );
    expect(MIG).toContain("SET status = 'left'");
    expect(MIG).toContain("SET status = 'cancelled'");
    expect(MIG).toContain("'declined', v_reason, 'client'");
    expect(MIG).toContain('public.fn_offer_open_seat(p_table_id)');
    expect(MIG).not.toContain('fn_auto_promote_waitlist');
  });

  it('3. implements First Seat Wins in fn_seat_insert_cancel_waitlist with keep_other_waitlists opt-out', () => {
    expect(MIG).toContain(
      'ADD COLUMN IF NOT EXISTS keep_other_waitlists BOOLEAN NOT NULL DEFAULT false'
    );
    expect(MIG).toContain('CREATE OR REPLACE FUNCTION public.fn_seat_insert_cancel_waitlist()');
    expect(MIG).toContain('IF v_tournament_id IS NULL THEN');
    expect(MIG).toContain('AND coalesce(keep_other_waitlists, false) = false');
  });

  it('4. enforces consecutive-timeout anti-stall cooldown in fn_cash_game_join', () => {
    expect(MIG).toContain("r.at >= now() - interval '10 minutes'");
    expect(MIG).toContain("r.stage = 'offer_ended'");
    expect(MIG).toContain("r.reason IN ('expired_unseen', 'expired', 'expired_seen_not_accepted')");
    expect(MIG).toContain("v_last_expired_at > now() - interval '120 seconds'");
    expect(MIG).toContain("r2.stage = 'seated' OR r2.reason IN ('seated', 'accepted')");
    expect(MIG).toContain("'error', 'waitlist_cooldown'");
    expect(MIG).toContain("'cooldown_seconds', v_cooldown_seconds");
  });

  it('5. accepts buyin_opened, seated, declined, and insufficient_chips funnel stages', () => {
    for (const stage of ['buyin_opened', 'seated', 'declined', 'insufficient_chips']) {
      expect(MIG, stage).toContain(`'${stage}'`);
    }
    expect(MIG).toContain('DROP CONSTRAINT IF EXISTS cash_seat_receipts_stage_check');
    expect(MIG).toContain('ADD CONSTRAINT cash_seat_receipts_stage_check CHECK');
    expect(MIG).toContain(') NOT VALID;');
    expect(MIG).toContain('VALIDATE CONSTRAINT cash_seat_receipts_stage_check;');
    expect(MIG).toContain(
      "pg_get_functiondef('public.fn_cash_seat_receipt(uuid,timestamptz,text,text)'::regprocedure)"
    );
    expect(MIG).toContain(
      'REVOKE ALL ON FUNCTION public.fn_sweep_stale_waitlists(interval, interval) FROM PUBLIC, anon, authenticated;'
    );
  });

  it('uses a single transaction, bounded timeouts, probes every definer RPC, and touches no money path', () => {
    expect(MIG.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(MIG.match(/^COMMIT;$/gm)?.length).toBe(1);
    expect(MIG).toContain("SET LOCAL lock_timeout = '1s';");
    expect(MIG).toContain("SET LOCAL statement_timeout = '8s';");
    expect(MIG).toContain('-- @live-proof:');
    for (const fn of [
      'public.fn_cash_waitlist_heartbeat',
      'public.fn_decline_cash_seat_offer',
      'public.fn_sweep_stale_waitlists',
      'public.fn_cash_cluster_tick_uncapped',
      'public.fn_cash_game_join',
      'public.fn_cash_seat_receipt',
    ]) {
      expect(MIG, fn).toContain(`-- @probe-for: ${fn}`);
    }
    expect(MIG).not.toMatch(/[\u2013\u2014]/);
    expect(MIG).not.toMatch(/chip_balance|fn_credit|fn_add_chips|chip_ledger/);
  });

  it('no later migration removes waitlist_cooldown or ghost waiter pruning', () => {
    const later = migrationFiles(migrationNames().filter((n) => n > MIG_NAME));
    for (const m of later) {
      if (m.sql.includes('CREATE OR REPLACE FUNCTION public.fn_cash_game_join(')) {
        expect(m.sql, m.name).toContain('waitlist_cooldown');
      }
      if (m.sql.includes('CREATE OR REPLACE FUNCTION public.fn_sweep_stale_waitlists(')) {
        expect(m.sql, m.name).toContain('last_heartbeat_at');
      }
    }
  });

  it('6. preserves decline/insufficient_* end reason across cash_game_waitlist cancellation trigger', () => {
    expect(END_REASON_MIG).toContain(
      "PERFORM set_config('app.cash_waitlist_end_reason', v_reason, true);"
    );
    expect(END_REASON_MIG).toContain(
      "PERFORM set_config('app.cash_waitlist_end_reason', '', true);"
    );
    expect(END_REASON_MIG).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_cash_seat_receipts_from_request()'
    );
    expect(END_REASON_MIG).toContain(
      "NULLIF(current_setting('app.cash_waitlist_end_reason', true), '')"
    );
    expect(END_REASON_MIG).toContain(
      "v_guc_reason IN ('declined', 'insufficient_funds', 'insufficient_chips', 'cancelled_by_player')"
    );
    expect(END_REASON_MIG).toContain(
      'REVOKE ALL ON FUNCTION public.fn_decline_cash_seat_offer(uuid, text) FROM PUBLIC, anon;'
    );
    expect(END_REASON_MIG).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_decline_cash_seat_offer(uuid, text) TO authenticated, service_role;'
    );
    expect(END_REASON_MIG).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.fn_cash_seat_receipts_from_request() FROM PUBLIC, anon, authenticated;'
    );
    expect(END_REASON_MIG.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(END_REASON_MIG.match(/^COMMIT;$/gm)?.length).toBe(1);
    expect(END_REASON_MIG).toContain("SET LOCAL lock_timeout = '1s';");
    expect(END_REASON_MIG).toContain("SET LOCAL statement_timeout = '8s';");
    expect(END_REASON_MIG).toContain('-- @live-proof:');
    expect(END_REASON_MIG).toContain('-- @probe-for: public.fn_decline_cash_seat_offer');
    expect(END_REASON_MIG).not.toMatch(/[\u2013\u2014]/);
    expect(END_REASON_MIG).not.toMatch(/chip_balance|fn_credit|fn_add_chips|chip_ledger/);

    // Verify set_config(..., v_reason, true) precedes the cash_game_waitlist UPDATE
    // and set_config(..., '', true) follows it so the GUC never leaks.
    const setIdx = END_REASON_MIG.indexOf(
      "PERFORM set_config('app.cash_waitlist_end_reason', v_reason, true);"
    );
    const updIdx = END_REASON_MIG.indexOf('UPDATE public.cash_game_waitlist');
    const resetIdx = END_REASON_MIG.lastIndexOf(
      "PERFORM set_config('app.cash_waitlist_end_reason', '', true);"
    );
    expect(setIdx).toBeGreaterThan(-1);
    expect(updIdx).toBeGreaterThan(setIdx);
    expect(resetIdx).toBeGreaterThan(updIdx);

    // No later migration drops the GUC propagation from either function.
    const later = migrationFiles(migrationNames().filter((n) => n > END_REASON_MIG_NAME));
    for (const m of later) {
      if (m.sql.includes('CREATE OR REPLACE FUNCTION public.fn_decline_cash_seat_offer(')) {
        expect(m.sql, m.name).toContain('app.cash_waitlist_end_reason');
      }
      if (
        m.sql.includes(
          'CREATE OR REPLACE FUNCTION smarter_private.fn_cash_seat_receipts_from_request('
        )
      ) {
        expect(m.sql, m.name).toContain('app.cash_waitlist_end_reason');
      }
    }
  });
});
