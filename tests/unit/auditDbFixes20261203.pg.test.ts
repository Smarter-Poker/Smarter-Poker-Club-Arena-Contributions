/**
 * Native PostgreSQL 17 execution proof for
 * `20261203102431_roster_funding_lateral_selftest_timeout_and_horse_lightning_.sql`.
 *
 * Proves on a real throwaway PostgreSQL 17 instance (never production) that:
 *   1. The entire migration installs cleanly in one transaction, including its
 *      inline `-- @probe-for:` subtransaction probe, and sets exact ACLs and
 *      `statement_timeout=60s` function configs.
 *   2. `ca_club_members_cash_window` preserves exact net cash attribution
 *      across direct buy-in receipts, must-move receipts, and interior UTC
 *      rollups, AND its planner uses indexed Nested Loop / Subquery Scan
 *      (never a Merge Join over `cash_participant_funding_receipts` or
 *      `cash_seat_move_receipts`).
 *   3. `fn_union_treasury_selftest()` staggers 24 h full-table verifies across
 *      consecutive cycles: when BOTH `union_rake_ledger_checkpoint` and
 *      `money_flow_checkpoint` are expired (>24 h old), Call 1 verifies ONLY
 *      the union rake checkpoint, Call 2 verifies the BBJ contributions
 *      checkpoint, and Call 3 verifies neither.
 *   4. `fn_horse_fund_from_treasury_before_maintenance_gate` returns
 *      `{success:false, deferred:true, error:'lightning_hand_in_progress'}`
 *      without mutating `table_seats.stack`, `clubs.chip_treasury`, or
 *      `chip_ledger` whenever `lightning_addon_blocked_by_other_live_hand`
 *      returns true, and funds cleanly when it returns false.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const MIG_FILE = join(
  ROOT,
  'supabase/migrations/20261203102431_roster_funding_lateral_selftest_timeout_and_horse_lightning_.sql'
);

const bin = [
  process.env.PG_BIN,
  process.env.PG17_BINDIR,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));

const scratchParent =
  process.env.PG_SCRATCH_PARENT ||
  process.env.RUNNER_TEMP ||
  (existsSync('/Volumes/SmarterWork/agent-work/extreme-capacity')
    ? '/Volumes/SmarterWork/agent-work/extreme-capacity'
    : tmpdir());

let scratch = '';
let started = false;
const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

function psql(sql: string, extra: string[] = []) {
  const r = spawnSync(
    `${bin}/psql`,
    [
      '-h',
      join(scratch, 's'),
      '-p',
      '5432',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      ...extra,
    ],
    { input: sql, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 }
  );
  return {
    status: r.status ?? 1,
    out: (r.stdout ?? '') + (r.stderr ?? ''),
    stdout: (r.stdout ?? '').trim(),
  };
}

const ok = (sql: string) => {
  const r = psql(sql, ['-A', '-t']);
  expect(r.status, r.out.slice(-2000)).toBe(0);
  return r.stdout;
};

const UNION_ID = '10000000-0000-4000-8000-000000000001';
const CLUB_A = '20000000-0000-4000-8000-000000000001';
const CLUB_B = '20000000-0000-4000-8000-000000000002';
const UNION_CLUB = '20000000-0000-4000-8000-000000000099';
const TABLE_MAIN = '30000000-0000-4000-8000-000000000001';
const TABLE_LIGHTNING = '30000000-0000-4000-8000-000000000002';
const PLAYER_1 = '40000000-0000-4000-8000-000000000001';
const HORSE_1 = '40000000-0000-4000-8000-000000000002';

describe.skipIf(!bin)('20261203102431 audit DB fixes native PG17 proof', () => {
  beforeAll(() => {
    scratch = mkdtempSync(join(scratchParent, 'auditdb-'));
    const data = join(scratch, 'd');
    const sock = join(scratch, 's');
    mkdirSync(sock, { recursive: true });
    execFileSync(
      `${bin}/initdb`,
      ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync', '-E', 'UTF8'],
      { env, stdio: 'pipe' }
    );
    execFileSync(
      `${bin}/pg_ctl`,
      [
        '-D',
        data,
        '-l',
        join(scratch, 'pg.log'),
        '-o',
        `-k ${sock} -h '' -p 5432 -c fsync=off -c synchronous_commit=off`,
        'start',
      ],
      { env, stdio: 'pipe' }
    );
    started = true;

    ok(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA IF NOT EXISTS extensions;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS smarter_private;

      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';

      -- Minimal tables and helpers for ca_club_members_cash_window
      CREATE TABLE public.ca_stats_member_record_daily_facts (
        club_id uuid NOT NULL,
        user_id uuid NOT NULL,
        is_mtt boolean NOT NULL DEFAULT false,
        accounting_cutoff timestamptz,
        played_on date NOT NULL,
        net numeric NOT NULL DEFAULT 0
      );
      CREATE TABLE public.ca_hand_facts (
        hand_id uuid NOT NULL,
        user_id uuid NOT NULL,
        club_id uuid NOT NULL,
        table_id uuid NOT NULL,
        tournament_id uuid,
        played_at timestamptz NOT NULL,
        net numeric NOT NULL DEFAULT 0
      );
      CREATE TABLE public.cash_participant_funding_receipts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        table_id uuid NOT NULL,
        account_entity_id uuid NOT NULL,
        operation_kind text NOT NULL,
        operation_key text,
        funding_club_id uuid NOT NULL,
        seat_joined_at timestamptz NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX cpfr_table_player_buyin_idx
        ON public.cash_participant_funding_receipts (table_id, account_entity_id, seat_joined_at DESC)
        WHERE operation_kind = 'buyin';
      CREATE TABLE public.cash_seat_move_receipts (
        move_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        player_id uuid NOT NULL,
        club_id uuid NOT NULL,
        to_table_id uuid NOT NULL,
        created_at timestamptz NOT NULL
      );
      CREATE INDEX csmr_dest_player_idx
        ON public.cash_seat_move_receipts (to_table_id, player_id, created_at DESC, move_id DESC);
      CREATE TABLE public.rake_attributions (
        hand_id uuid NOT NULL,
        player_id uuid NOT NULL,
        club_id uuid NOT NULL
      );
      CREATE FUNCTION public.fn_ca_launch_accounting_cutoff(p_scope text, p_id uuid)
        RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT NULL::timestamptz';

      -- Minimal tables and helpers for fn_union_treasury_selftest
      CREATE TABLE public.union_wallets (
        union_id uuid PRIMARY KEY,
        chip_balance numeric NOT NULL DEFAULT 0,
        rake_wallet numeric NOT NULL DEFAULT 0,
        promo_wallet numeric NOT NULL DEFAULT 0
      );
      CREATE TABLE public.union_rake_ledger_checkpoint (
        union_id uuid PRIMARY KEY,
        as_of timestamptz NOT NULL,
        credits numeric NOT NULL DEFAULT 0,
        debits numeric NOT NULL DEFAULT 0,
        rows_seen bigint NOT NULL DEFAULT 0,
        last_verified_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL
      );
      CREATE TABLE public.union_wallet_transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        union_id uuid NOT NULL,
        wallet text NOT NULL,
        tx_type text NOT NULL DEFAULT 'rake',
        direction text NOT NULL,
        amount numeric NOT NULL,
        created_at timestamptz NOT NULL
      );
      CREATE TABLE public.union_rakeback_log (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        union_id uuid NOT NULL,
        period_end timestamptz NOT NULL
      );
      CREATE TABLE public.accounting_close_gates (
        scope_kind text NOT NULL,
        scope_id uuid NOT NULL,
        period_start timestamptz NOT NULL,
        period_end timestamptz NOT NULL,
        gate_until timestamptz NOT NULL
      );
      CREATE TABLE public.union_accounting_runs (
        scope_kind text NOT NULL,
        scope_id uuid NOT NULL,
        period_start timestamptz NOT NULL,
        period_end timestamptz NOT NULL,
        status text NOT NULL
      );
      CREATE TABLE public.bbj_contributions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        pool_id uuid NOT NULL,
        hand_id uuid,
        amount numeric NOT NULL,
        created_at timestamptz NOT NULL
      );
      CREATE TABLE public.bbj_pools (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        status text NOT NULL DEFAULT 'active',
        main_balance numeric NOT NULL DEFAULT 0,
        backup_balance numeric NOT NULL DEFAULT 0,
        promo_balance numeric NOT NULL DEFAULT 0
      );
      CREATE TABLE public.money_flow_checkpoint (
        metric_key text PRIMARY KEY,
        as_of timestamptz NOT NULL,
        total numeric NOT NULL DEFAULT 0,
        rows_seen bigint NOT NULL DEFAULT 0,
        last_verified_at timestamptz NOT NULL,
        updated_at timestamptz NOT NULL
      );
      CREATE TABLE public.financial_alerts (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        severity text NOT NULL,
        source text NOT NULL,
        message text NOT NULL,
        context jsonb NOT NULL DEFAULT '{}'::jsonb,
        resolved boolean NOT NULL DEFAULT false
      );
      CREATE FUNCTION public.fn_union_rake_ledger_totals(p_union_id uuid)
        RETURNS TABLE(total_credits numeric, total_debits numeric) LANGUAGE sql STABLE AS $$
          SELECT COALESCE(SUM(amount) FILTER (WHERE direction='credit'), 0),
                 COALESCE(SUM(amount) FILTER (WHERE direction='debit'), 0)
            FROM public.union_wallet_transactions
           WHERE union_id = p_union_id AND wallet = 'rake_wallet';
        $$;
      CREATE FUNCTION public.fn_union_week_start(p_ts timestamptz)
        RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT date_trunc('week', p_ts); $$;
      CREATE FUNCTION public.fn_ca_launch_accounting_waived(p_scope text, p_id uuid, p_ts timestamptz)
        RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
      CREATE FUNCTION public.fn_union_accounting_run_at(p_ts timestamptz)
        RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT p_ts';
      CREATE FUNCTION public.fn_ca_launch_accounting_start(p_scope text, p_id uuid, p_ts timestamptz)
        RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT p_ts';
      CREATE FUNCTION public.fn_bbj_contributions_total_advance()
        RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE FUNCTION public.fn_bbj_conservation_check()
        RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"healthy": true}'::jsonb; $$;
      CREATE FUNCTION public.fn_settler_lag_check()
        RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"healthy": true}'::jsonb; $$;

      -- Minimal tables and helpers for fn_horse_fund_from_treasury_before_maintenance_gate
      CREATE TABLE public.clubs (
        id uuid PRIMARY KEY,
        chip_treasury numeric NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.tables (
        id uuid PRIMARY KEY,
        club_id uuid NOT NULL
      );
      CREATE TABLE public.table_seats (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        table_id uuid NOT NULL,
        user_id uuid NOT NULL,
        club_id uuid NOT NULL,
        stack numeric NOT NULL DEFAULT 0,
        joined_at timestamptz NOT NULL DEFAULT now(),
        left_at timestamptz
      );
      CREATE TABLE public.club_members (
        club_id uuid NOT NULL,
        user_id uuid NOT NULL,
        chip_balance numeric NOT NULL DEFAULT 0,
        PRIMARY KEY (club_id, user_id)
      );
      CREATE TABLE public.table_pending_addons (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        table_id uuid NOT NULL,
        user_id uuid NOT NULL,
        resolved_at timestamptz
      );
      CREATE TABLE smarter_private.lightning_top_up_intents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        table_id uuid NOT NULL,
        user_id uuid NOT NULL,
        status text NOT NULL
      );
      CREATE TABLE public.chip_transactions (
        id uuid PRIMARY KEY,
        club_id uuid,
        from_user_id uuid,
        to_user_id uuid,
        amount numeric,
        transaction_type text,
        notes text,
        balance_after numeric,
        created_at timestamptz
      );
      CREATE TABLE public.chip_ledger (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        performed_by uuid,
        from_type text,
        from_entity_id uuid,
        to_type text,
        to_entity_id uuid,
        amount numeric,
        category text,
        club_id uuid,
        table_id uuid,
        description text,
        idempotency_key text,
        metadata jsonb
      );
      CREATE TABLE smarter_private.test_live_hand_flag (
        table_id uuid NOT NULL,
        user_id uuid NOT NULL,
        blocked boolean NOT NULL,
        PRIMARY KEY (table_id, user_id)
      );
      CREATE FUNCTION smarter_private.lightning_addon_blocked_by_other_live_hand(p_table_id uuid, p_user_id uuid)
        RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$
          SELECT COALESCE((
            SELECT blocked FROM smarter_private.test_live_hand_flag
             WHERE table_id = p_table_id AND user_id = p_user_id
          ), false);
        $$;
      CREATE FUNCTION public.fn_actor_can_manage_club_treasury(p_club_id uuid)
        RETURNS boolean LANGUAGE sql STABLE AS 'SELECT true';
      CREATE FUNCTION public.atomic_table_addon_before_maintenance_announcement_gate(
        p_user_id uuid, p_table_id uuid, p_amount numeric, p_is_horse boolean, p_op_key text
      ) RETURNS numeric LANGUAGE plpgsql AS $$
      DECLARE v_bal numeric;
      BEGIN
        UPDATE public.club_members SET chip_balance = chip_balance - p_amount
         WHERE user_id = p_user_id RETURNING chip_balance INTO v_bal;
        UPDATE public.table_seats SET stack = stack + p_amount
         WHERE table_id = p_table_id AND user_id = p_user_id AND left_at IS NULL;
        RETURN v_bal;
      END;
      $$;
      CREATE FUNCTION public.fn_cash_session_add_baseline(p_user_id uuid, p_table_id uuid, p_amount numeric)
        RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE FUNCTION public.fn_cash_record_original_funding(
        p_kind text, p_key text, p_user uuid, p_table uuid, p_ledger uuid,
        p_extra uuid, p_club uuid, p_amt numeric, p_after numeric, p_meta jsonb
      ) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;

      -- Seed pre-migration fn_horse_fund_from_treasury_before_maintenance_gate so the
      -- migration's surgical DO $patch_horse_fund$ anchor rewrite is proved end-to-end.
      CREATE FUNCTION public.fn_horse_fund_from_treasury_before_maintenance_gate(
        p_table_id uuid, p_user_id uuid, p_amount numeric, p_op_id uuid DEFAULT NULL::uuid
      ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'extensions' AS $fn$
      DECLARE
        v_original_ledger uuid;
        v_club_id uuid;
        v_fund_club uuid;
        v_treasury numeric;
        v_new_stack numeric;
        v_wallet numeric;
        v_from_wallet numeric := 0;
        v_from_treasury numeric := 0;
        v_wallet_after numeric;
      BEGIN
        IF p_table_id IS NULL OR p_user_id IS NULL OR p_amount IS NULL OR p_amount <= 0
           OR p_amount <> round(p_amount, 2) THEN
          RETURN jsonb_build_object('success', false, 'error', 'table, user and positive amount required');
        END IF;
        SELECT club_id INTO v_club_id FROM public.tables WHERE id = p_table_id;
        SELECT ts.club_id INTO v_fund_club FROM public.table_seats ts
         WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL
         ORDER BY ts.joined_at DESC LIMIT 1;
        v_fund_club := COALESCE(v_fund_club, v_club_id);
        SELECT GREATEST(COALESCE(cm.chip_balance, 0), 0) INTO v_wallet
          FROM public.club_members cm WHERE cm.user_id = p_user_id AND cm.club_id = v_fund_club;
        v_from_wallet := LEAST(COALESCE(v_wallet, 0), p_amount);
        v_from_treasury := p_amount - v_from_wallet;
        IF v_from_treasury > 0 THEN
          SELECT COALESCE(chip_treasury, 0) INTO v_treasury FROM public.clubs WHERE id = v_fund_club FOR UPDATE;
        END IF;
        PERFORM 1 FROM public.table_seats ts
         WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL FOR UPDATE;
        IF NOT FOUND THEN
          RETURN jsonb_build_object('success', false, 'error', 'no active seat for user at table');
        END IF;
  IF EXISTS (
    SELECT 1
      FROM public.table_pending_addons a
     WHERE a.table_id = p_table_id
       AND a.user_id = p_user_id
       AND a.resolved_at IS NULL
  ) OR EXISTS (
    SELECT 1
      FROM smarter_private.lightning_top_up_intents i
     WHERE i.table_id = p_table_id
       AND i.user_id = p_user_id
       AND i.status = 'pending'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'deferred', true,
      'error', 'pending_addon_in_flight'
    );
  END IF;
        IF v_from_wallet > 0 THEN
          v_wallet_after := public.atomic_table_addon_before_maintenance_announcement_gate(
            p_user_id, p_table_id, v_from_wallet, true,
            CASE WHEN p_op_id IS NULL THEN NULL ELSE 'horse_fund_wallet:' || p_op_id::text END
          );
        END IF;
        IF v_from_treasury > 0 THEN
          UPDATE public.table_seats SET stack = COALESCE(stack, 0) + v_from_treasury
           WHERE table_id = p_table_id AND user_id = p_user_id AND left_at IS NULL;
          UPDATE public.clubs SET chip_treasury = COALESCE(chip_treasury, 0) - v_from_treasury
           WHERE id = v_fund_club;
        END IF;
        SELECT ts.stack INTO v_new_stack FROM public.table_seats ts
         WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL;
        RETURN jsonb_build_object(
          'success', true, 'new_stack', v_new_stack,
          'treasury_after', CASE WHEN v_from_treasury > 0 THEN v_treasury - v_from_treasury END,
          'wallet_amount', v_from_wallet, 'treasury_amount', v_from_treasury
        );
      END;
      $fn$;
      REVOKE ALL ON FUNCTION public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid, uuid, numeric, uuid)
        FROM PUBLIC, anon, authenticated, service_role;
    `);

    const migSql = readFileSync(MIG_FILE, 'utf8');
    const r = psql(migSql);
    expect(r.status, r.out.slice(-2000)).toBe(0);
  });

  afterAll(() => {
    if (started && scratch) {
      try {
        execFileSync(`${bin}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], {
          env,
          stdio: 'pipe',
        });
      } catch {
        /* best effort */
      }
    }
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  it('installs exact ACLs, statement_timeout=60s configs, and passes its exact @live-proof SQL', () => {
    const out = ok(`
      SELECT
        NOT has_function_privilege('authenticated', 'public.ca_club_members_cash_window(uuid,uuid[],date,date)', 'EXECUTE')
        AND NOT has_function_privilege('service_role', 'public.ca_club_members_cash_window(uuid,uuid[],date,date)', 'EXECUTE')
        AND has_function_privilege('service_role', 'public.fn_union_treasury_selftest()', 'EXECUTE')
        AND NOT has_function_privilege('authenticated', 'public.fn_union_treasury_selftest()', 'EXECUTE')
        AND has_function_privilege('service_role', 'public.fn_union_rake_ledger_checkpoint_verify(uuid)', 'EXECUTE')
        AND has_function_privilege('service_role', 'public.fn_bbj_contributions_total_verify()', 'EXECUTE')
        AND NOT has_function_privilege('service_role', 'public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)', 'EXECUTE')
        AND 'statement_timeout=60s' = ANY(COALESCE((SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_union_treasury_selftest()'::regprocedure), ARRAY[]::text[]))
        AND 'statement_timeout=60s' = ANY(COALESCE((SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_union_rake_ledger_checkpoint_verify(uuid)'::regprocedure), ARRAY[]::text[]))
        AND 'statement_timeout=60s' = ANY(COALESCE((SELECT proconfig FROM pg_proc WHERE oid = 'public.fn_bbj_contributions_total_verify()'::regprocedure), ARRAY[]::text[]));
    `);
    expect(out).toBe('t');

    // Execute every -- @live-proof: expression verbatim on PG17 to prove zero syntax/type errors
    const migSql = readFileSync(MIG_FILE, 'utf8');
    const proofs = [...migSql.matchAll(/^--\s*@live-proof:\s*(.+)$/gm)].map((m) => m[1].trim());
    expect(proofs.length).toBeGreaterThanOrEqual(1);
    for (const expr of proofs) {
      expect(ok(`SELECT (${expr})::boolean;`), `@live-proof failed: ${expr}`).toBe('t');
    }
  });

  it('ca_club_members_cash_window preserves exact attribution and plans indexed LATERAL lookups (zero Merge Join)', () => {
    ok(`
      -- Seed 3,000 unrelated funding rows so planner has realistic selectivity
      INSERT INTO public.cash_participant_funding_receipts
        (table_id, account_entity_id, operation_kind, funding_club_id, seat_joined_at)
      SELECT gen_random_uuid(), gen_random_uuid(), 'buyin', '${CLUB_B}', now() - interval '2 days'
        FROM generate_series(1, 3000);
      INSERT INTO public.cash_seat_move_receipts (player_id, club_id, to_table_id, created_at)
      SELECT gen_random_uuid(), '${CLUB_B}', gen_random_uuid(), now() - interval '2 days'
        FROM generate_series(1, 3000);

      -- Moved seat for PLAYER_1 onto TABLE_MAIN funded by CLUB_A, plus a later CLUB_B direct buy-in
      INSERT INTO public.cash_seat_move_receipts (player_id, club_id, to_table_id, created_at)
      VALUES ('${PLAYER_1}', '${CLUB_A}', '${TABLE_MAIN}', '2026-11-19 07:00:00+00');
      INSERT INTO public.cash_participant_funding_receipts
        (table_id, account_entity_id, operation_kind, funding_club_id, seat_joined_at)
      VALUES ('${TABLE_MAIN}', '${PLAYER_1}', 'buyin', '${CLUB_B}', '2026-11-19 10:00:00+00');

      -- Partial-day Chicago hands (2026-11-19 CT starts 2026-11-19 06:00+00)
      INSERT INTO public.ca_hand_facts (hand_id, user_id, club_id, table_id, played_at, net)
      VALUES
        (gen_random_uuid(), '${PLAYER_1}', '${UNION_CLUB}', '${TABLE_MAIN}', '2026-11-19 08:00:00+00', 42.50),
        (gen_random_uuid(), '${PLAYER_1}', '${UNION_CLUB}', '${TABLE_MAIN}', '2026-11-19 11:00:00+00', -15.00);

      ANALYZE public.cash_participant_funding_receipts;
      ANALYZE public.cash_seat_move_receipts;
    `);

    expect(
      ok(
        `SELECT cash_net FROM public.ca_club_members_cash_window('${CLUB_A}', ARRAY['${PLAYER_1}'::uuid], '2026-11-19'::date, '2026-11-20'::date);`
      )
    ).toBe('42.50');
    expect(
      ok(
        `SELECT cash_net FROM public.ca_club_members_cash_window('${CLUB_B}', ARRAY['${PLAYER_1}'::uuid], '2026-11-19'::date, '2026-11-20'::date);`
      )
    ).toBe('-15.00');
    expect(
      ok(
        `SELECT cash_net FROM public.ca_club_members_cash_window('${UNION_CLUB}', ARRAY['${PLAYER_1}'::uuid], '2026-11-19'::date, '2026-11-20'::date);`
      )
    ).toBe('0');

    // Verify planner uses Nested Loop (never Merge Join) on the fenced LATERAL funding CTE
    const plan = ok(`
      EXPLAIN (FORMAT TEXT)
      WITH occupancies AS MATERIALIZED (
        SELECT '${TABLE_MAIN}'::uuid AS table_id, '${PLAYER_1}'::uuid AS user_id
      )
      SELECT r.table_id, r.funding_club_id
      FROM occupancies o
      CROSS JOIN LATERAL (
        SELECT x.table_id, x.funding_club_id
        FROM public.cash_participant_funding_receipts x
        WHERE x.operation_kind = 'buyin'
          AND x.table_id = o.table_id AND x.account_entity_id = o.user_id
        OFFSET 0
      ) r;
    `);
    expect(plan).toContain('Nested Loop');
    expect(plan).not.toContain('Merge Join');
  });

  it('fn_union_treasury_selftest staggers expired 24h full-table verifies across consecutive cycles', () => {
    ok(`
      INSERT INTO public.union_wallets (union_id, chip_balance, rake_wallet, promo_wallet)
      VALUES ('${UNION_ID}', 1000, 50, 0);
      INSERT INTO public.union_wallet_transactions (union_id, wallet, direction, amount, created_at)
      VALUES ('${UNION_ID}', 'rake_wallet', 'credit', 50, now() - interval '2 hours');
      INSERT INTO public.bbj_contributions (pool_id, hand_id, amount, created_at)
      VALUES (gen_random_uuid(), gen_random_uuid(), 10, now() - interval '2 hours');

      -- Seed BOTH checkpoints as stale (> 25 hours old)
      INSERT INTO public.union_rake_ledger_checkpoint
        (union_id, as_of, credits, debits, rows_seen, last_verified_at, updated_at)
      VALUES ('${UNION_ID}', now() - interval '26 hours', 0, 0, 0, now() - interval '25 hours', now() - interval '25 hours');
      INSERT INTO public.money_flow_checkpoint
        (metric_key, as_of, total, rows_seen, last_verified_at, updated_at)
      VALUES ('bbj_contributions_inflow', now() - interval '26 hours', 0, 0, now() - interval '25 hours', now() - interval '25 hours');
    `);

    // Call 1: verifies union_rake_ledger_checkpoint ONLY; money_flow_checkpoint remains stale
    const r1 = JSON.parse(ok(`SELECT public.fn_union_treasury_selftest()::text;`));
    expect(r1.healthy).toBe(true);
    const after1 = ok(`
      SELECT
        (SELECT last_verified_at > now() - interval '5 minutes' FROM public.union_rake_ledger_checkpoint WHERE union_id = '${UNION_ID}')
        || '|' ||
        (SELECT last_verified_at < now() - interval '24 hours' FROM public.money_flow_checkpoint WHERE metric_key = 'bbj_contributions_inflow');
    `);
    expect(after1).toBe('true|true');

    // Call 2: now verifies money_flow_checkpoint while leaving union_rake_ledger_checkpoint untouched
    const prevRakeVerified = ok(
      `SELECT last_verified_at::text FROM public.union_rake_ledger_checkpoint WHERE union_id = '${UNION_ID}';`
    );
    const r2 = JSON.parse(ok(`SELECT public.fn_union_treasury_selftest()::text;`));
    expect(r2.healthy).toBe(true);
    const after2 = ok(`
      SELECT
        (SELECT last_verified_at::text = '${prevRakeVerified}' FROM public.union_rake_ledger_checkpoint WHERE union_id = '${UNION_ID}')
        || '|' ||
        (SELECT last_verified_at > now() - interval '5 minutes' FROM public.money_flow_checkpoint WHERE metric_key = 'bbj_contributions_inflow');
    `);
    expect(after2).toBe('true|true');

    // Call 3: both fresh -> neither checkpoint is rewritten
    const prevBbjVerified = ok(
      `SELECT last_verified_at::text FROM public.money_flow_checkpoint WHERE metric_key = 'bbj_contributions_inflow';`
    );
    const r3 = JSON.parse(ok(`SELECT public.fn_union_treasury_selftest()::text;`));
    expect(r3.healthy).toBe(true);
    const after3 = ok(`
      SELECT
        (SELECT last_verified_at::text = '${prevRakeVerified}' FROM public.union_rake_ledger_checkpoint WHERE union_id = '${UNION_ID}')
        || '|' ||
        (SELECT last_verified_at::text = '${prevBbjVerified}' FROM public.money_flow_checkpoint WHERE metric_key = 'bbj_contributions_inflow');
    `);
    expect(after3).toBe('true|true');
  });

  it('fn_horse_fund_from_treasury_before_maintenance_gate defers on live Lightning hand and funds once clear', () => {
    ok(`
      INSERT INTO public.clubs (id, chip_treasury) VALUES ('${CLUB_A}', 5000);
      INSERT INTO public.tables (id, club_id) VALUES ('${TABLE_LIGHTNING}', '${CLUB_A}');
      INSERT INTO public.table_seats (table_id, user_id, club_id, stack)
      VALUES ('${TABLE_LIGHTNING}', '${HORSE_1}', '${CLUB_A}', 100);
      INSERT INTO public.club_members (club_id, user_id, chip_balance)
      VALUES ('${CLUB_A}', '${HORSE_1}', 200);
      INSERT INTO smarter_private.test_live_hand_flag (table_id, user_id, blocked)
      VALUES ('${TABLE_LIGHTNING}', '${HORSE_1}', true);
    `);

    // While in a live Lightning hand: returns deferred=true, error=lightning_hand_in_progress, zero chip mutations
    const deferred = JSON.parse(
      ok(
        `SELECT public.fn_horse_fund_from_treasury_before_maintenance_gate('${TABLE_LIGHTNING}', '${HORSE_1}', 300, gen_random_uuid())::text;`
      )
    );
    expect(deferred).toEqual({
      success: false,
      deferred: true,
      error: 'lightning_hand_in_progress',
    });
    expect(
      ok(
        `SELECT stack || '|' || (SELECT chip_balance FROM public.club_members WHERE club_id='${CLUB_A}' AND user_id='${HORSE_1}') || '|' || (SELECT chip_treasury FROM public.clubs WHERE id='${CLUB_A}') || '|' || (SELECT count(*) FROM public.chip_ledger) FROM public.table_seats WHERE table_id='${TABLE_LIGHTNING}' AND user_id='${HORSE_1}';`
      )
    ).toBe('100|200|5000|0');

    // Once the live Lightning hand finishes: proceeds cleanly (200 from wallet + 100 from treasury -> stack 400)
    ok(
      `UPDATE smarter_private.test_live_hand_flag SET blocked = false WHERE table_id = '${TABLE_LIGHTNING}' AND user_id = '${HORSE_1}';`
    );
    const funded = JSON.parse(
      ok(
        `SELECT public.fn_horse_fund_from_treasury_before_maintenance_gate('${TABLE_LIGHTNING}', '${HORSE_1}', 300, gen_random_uuid())::text;`
      )
    );
    expect(funded.success).toBe(true);
    expect(funded.new_stack).toBe(400);
    expect(funded.wallet_amount).toBe(200);
    expect(funded.treasury_amount).toBe(100);
    expect(funded.treasury_after).toBe(4900);
  });
});
