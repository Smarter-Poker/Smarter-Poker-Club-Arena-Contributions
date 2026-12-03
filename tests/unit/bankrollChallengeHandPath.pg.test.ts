/**
 * Native PostgreSQL 17 proof for the 20261203051228 Bankroll Challenge
 * hand-path isolation fix:
 *
 *   1. handPathGuardSQL (the exact inline applier guard from
 *      scripts/ci/hand-path-shared-writes.mjs) MUST accept the fixed
 *      zz_bankroll_challenge_on_ledger + fn_ca_bankroll_challenge_on_ledger +
 *      fn_ca_bankroll_challenge_pay_bonus definitions with ZERO new shared-row
 *      writes on fn_ca_process_hand_post_commit_obligations ->
 *      promo_apply_playthrough -> chip_ledger.
 *   2. Negative control: putting fn_promo_disburse back inside
 *      fn_ca_bankroll_challenge_on_ledger MUST be refused by handPathGuardSQL
 *      with migration_adds_a_shared_write_to_the_hand_path.
 *   3. End-to-end runtime execution: an organic chip_ledger inflow reaching
 *      1,000 marks status='completed' without calling fn_promo_disburse; then
 *      fn_bankroll_challenge_my_status() invokes fn_ca_bankroll_challenge_pay_bonus,
 *      pays 2,500 once with deterministic op_id, records bonus_transaction_id,
 *      and repeat calls are strictly idempotent.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { handPathGuardSQL } from '../../scripts/ci/hand-path-shared-writes.mjs';

const ROOT = resolve(__dirname, '../..');
const MIGRATION_PATH = resolve(
  ROOT,
  'supabase/migrations/20261203051228_bankroll_challenge_25_to_1k_stand_alone_tracker.sql'
);
const MIGRATION_SQL = readFileSync(MIGRATION_PATH, 'utf8');

function extractBlock(sql: string, marker: string, endMarker: string): string {
  const start = sql.indexOf(marker);
  if (start === -1) throw new Error(`Missing marker: ${marker}`);
  const end = sql.indexOf(endMarker, start);
  if (end === -1) throw new Error(`Missing end marker ${endMarker} after ${marker}`);
  return sql.slice(start, end + endMarker.length);
}

function findPgBin(): string | null {
  for (const dir of [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/bin',
  ]) {
    try {
      execFileSync(join(dir, 'initdb'), ['--version'], { stdio: 'ignore' });
      return dir;
    } catch {
      // try next
    }
  }
  return null;
}

const PG_BIN = findPgBin();
const maybeDescribe = PG_BIN ? describe : describe.skip;

maybeDescribe('20261203051228 bankroll challenge off-hand-path (native PG17 proof)', () => {
  let tmpDir = '';
  let sockDir = '';
  let dataDir = '';
  let qSeq = 0;

  const psql = (sqlText: string, expectFail = false): string => {
    const sqlFile = join(tmpDir, `q-${++qSeq}.sql`);
    writeFileSync(sqlFile, sqlText, 'utf8');
    try {
      return execFileSync(
        join(PG_BIN!, 'psql'),
        [
          '-q',
          '-h',
          sockDir,
          '-p',
          '5432',
          '-d',
          'postgres',
          '-v',
          'ON_ERROR_STOP=1',
          '-At',
          '-f',
          sqlFile,
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
    } catch (err: any) {
      if (expectFail) return String(err?.stderr ?? err?.message ?? err);
      throw new Error(`psql failed:\n${err?.stderr ?? err?.message ?? err}`);
    }
  };

  beforeAll(() => {
    const baseTmp =
      process.env.PG_SCRATCH_PARENT ||
      process.env.RUNNER_TEMP ||
      (existsSync('/Volumes/SmarterWork/agent-work/extreme-capacity')
        ? '/Volumes/SmarterWork/agent-work/extreme-capacity'
        : tmpdir());
    tmpDir = mkdtempSync(join(baseTmp, 'pg-bc-'));
    sockDir = join(tmpDir, 's');
    dataDir = join(tmpDir, 'd');
    execFileSync('mkdir', ['-p', sockDir]);
    execFileSync(
      join(PG_BIN!, 'initdb'),
      ['-D', dataDir, '-A', 'trust', '--no-locale', '--encoding=UTF8'],
      {
        stdio: 'ignore',
      }
    );
    execFileSync(
      join(PG_BIN!, 'pg_ctl'),
      [
        '-D',
        dataDir,
        '-o',
        `-k '${sockDir}' -c listen_addresses='' -F`,
        '-l',
        join(tmpDir, 'pg.log'),
        'start',
      ],
      { stdio: 'ignore' }
    );

    // Build minimal catalog fixture mirroring production's hand path and promo disburse chain.
    psql(`
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE service_role NOLOGIN;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS smarter_private;

      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), '');
      $$;
      CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT current_setting('request.jwt.claim.role', true) = 'service_role'
            OR (COALESCE(current_setting('request.jwt.claim.role', true), '') = '' AND current_user = 'postgres');
      $$;

      CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text NOT NULL, owner_id uuid);
      CREATE TABLE public.union_wallets (union_id uuid PRIMARY KEY, promo_wallet numeric NOT NULL DEFAULT 100000);
      CREATE TABLE public.union_rake_weekly (union_id uuid NOT NULL, week_start date NOT NULL, amount numeric NOT NULL DEFAULT 0, PRIMARY KEY (union_id, week_start));
      CREATE TABLE public.club_members (club_id uuid NOT NULL, user_id uuid NOT NULL, chip_balance numeric NOT NULL DEFAULT 0, promo_balance numeric NOT NULL DEFAULT 0, PRIMARY KEY (club_id, user_id));
      CREATE TABLE public.table_seats (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, stack numeric NOT NULL DEFAULT 0, left_at timestamptz);
      CREATE TABLE public.tournament_players (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, status text NOT NULL);
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, phone_verified boolean DEFAULT true, created_at timestamptz DEFAULT now(), referred_by uuid);
      CREATE TABLE public.sp_signup_welcome_back_awards (user_id uuid PRIMARY KEY, status text NOT NULL, club_id uuid, op_id uuid, awarded_at timestamptz);
      CREATE TABLE public.chip_ledger (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        from_type text,
        from_entity_id uuid,
        to_type text,
        to_entity_id uuid,
        amount numeric NOT NULL,
        category text,
        club_id uuid,
        correlation_id uuid,
        metadata jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, kind text NOT NULL, title text, body text);
      CREATE TABLE public.disburse_log (op_id uuid PRIMARY KEY, user_id uuid NOT NULL, amount numeric NOT NULL, tx_id uuid NOT NULL);

      CREATE OR REPLACE FUNCTION public.fn_raise_notification(
        p_user_id uuid, p_kind text, p_title text, p_body text, p_link text, p_meta jsonb
      ) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO public.notifications(user_id, kind, title, body)
        VALUES (p_user_id, p_kind, p_title, p_body);
      END;
      $$;

      CREATE OR REPLACE FUNCTION public.trg_union_rake_weekly() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO public.union_rake_weekly(union_id, week_start, amount)
        VALUES (NEW.union_id, CURRENT_DATE, 0)
        ON CONFLICT (union_id, week_start) DO UPDATE SET amount = public.union_rake_weekly.amount;
        RETURN NEW;
      END;
      $$;

      CREATE TRIGGER zz_union_rake_weekly
        AFTER UPDATE ON public.union_wallets
        FOR EACH ROW EXECUTE FUNCTION public.trg_union_rake_weekly();

      CREATE OR REPLACE FUNCTION public.fn_promo_disburse(
        p_from_kind text, p_from_id uuid, p_to_kind text, p_to_id uuid,
        p_amount numeric, p_note text, p_club_id uuid, p_op_id uuid
      ) RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE
        v_tx uuid := gen_random_uuid();
      BEGIN
        PERFORM 1 FROM public.clubs WHERE id = p_club_id FOR UPDATE;
        UPDATE public.clubs SET name = name WHERE id = p_club_id;
        PERFORM 1 FROM public.union_wallets WHERE union_id = p_from_id FOR UPDATE;
        UPDATE public.union_wallets SET promo_wallet = promo_wallet - p_amount WHERE union_id = p_from_id;

        INSERT INTO public.disburse_log(op_id, user_id, amount, tx_id)
        VALUES (p_op_id, p_to_id, p_amount, v_tx)
        ON CONFLICT (op_id) DO NOTHING;

        UPDATE public.club_members
           SET chip_balance = chip_balance + p_amount
         WHERE club_id = p_club_id AND user_id = p_to_id;

        INSERT INTO public.chip_ledger(from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, correlation_id)
        VALUES ('union_wallet', p_from_id, 'player_wallet', p_to_id, p_amount, 'promo', p_club_id, p_op_id);

        RETURN jsonb_build_object('success', true, 'transaction_id', v_tx::text);
      END;
      $$;

      CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus(p_user_id uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
      BEGIN
        RETURN jsonb_build_object('success', true, 'status', 'already_claimed');
      END;
      $$;

      -- Hand path doors matching production's exact closure:
      CREATE OR REPLACE FUNCTION public.fn_ca_commit_hand_settlement() RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_commit_hand_submission() RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
      CREATE OR REPLACE FUNCTION public.promo_apply_playthrough(p_club_id uuid, p_user_id uuid, p_wagered numeric) RETURNS jsonb LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO public.chip_ledger(from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id)
        VALUES ('promo_wallet', p_user_id, 'player_wallet', p_user_id, p_wagered, 'promo_release', p_club_id);
        RETURN jsonb_build_object('applied', true);
      END;
      $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_process_hand_post_commit_obligations(p_club_id uuid, p_user_id uuid) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM public.promo_apply_playthrough(p_club_id, p_user_id, 1);
      END;
      $$;
    `);
  });

  afterAll(() => {
    if (PG_BIN && dataDir) {
      try {
        execFileSync(join(PG_BIN, 'pg_ctl'), ['-D', dataDir, '-m', 'immediate', 'stop'], {
          stdio: 'ignore',
        });
      } catch {
        // best effort
      }
    }
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it('passes handPathGuardSQL with zero new shared writes and completes + pays 2,500 once off-hand-path', () => {
    const createTable = extractBlock(
      MIGRATION_SQL,
      'CREATE TABLE IF NOT EXISTS public.ca_bankroll_challenge_entries',
      ');'
    );
    const fnEnd = extractBlock(
      MIGRATION_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_end(',
      '$function$;'
    );
    const fnPayBonus = extractBlock(
      MIGRATION_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(',
      '$function$;'
    );
    const fnOnLedger = extractBlock(
      MIGRATION_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_ledger(',
      '$function$;'
    );
    const fnMyStatus = extractBlock(
      MIGRATION_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_my_status(',
      '$function$;'
    );
    const createTrigger = extractBlock(
      MIGRATION_SQL,
      'CREATE TRIGGER zz_bankroll_challenge_on_ledger',
      'EXECUTE FUNCTION public.fn_ca_bankroll_challenge_on_ledger();'
    );

    const candidateBody = [
      'BEGIN;',
      createTable,
      fnEnd,
      fnPayBonus,
      fnOnLedger,
      fnMyStatus,
      'DROP TRIGGER IF EXISTS zz_bankroll_challenge_on_ledger ON public.chip_ledger;',
      createTrigger,
      'COMMIT;',
    ].join('\n\n');

    const guarded = handPathGuardSQL(
      'supabase/migrations/20261203051228_bankroll_challenge_25_to_1k_stand_alone_tracker.sql',
      candidateBody,
      candidateBody
    );

    // 1. Must install cleanly through the exact production applier hand-path guard!
    psql(guarded);

    // 2. End-to-end runtime proof: organic inflow -> completed (no bonus paid inside trigger),
    //    then fn_bankroll_challenge_my_status() -> pays 2,500 once and is strictly idempotent.
    const out = psql(`
      DO $$
      DECLARE
        v_union uuid := 'fade0000-0000-0000-0000-000000000001';
        v_club  uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
        v_user  uuid := '11111111-2222-3333-4444-555555555555';
        v_status1 jsonb;
        v_status2 jsonb;
        v_disburse_count int;
        v_status_after_trigger text;
        v_tx_after_trigger uuid;
        v_notif_count int;
      BEGIN
        INSERT INTO public.clubs(id, name) VALUES (v_club, 'KINGS CLUB');
        INSERT INTO public.union_wallets(union_id, promo_wallet) VALUES (v_union, 100000);
        INSERT INTO public.profiles(id, phone_verified) VALUES (v_user, true);
        INSERT INTO public.sp_signup_welcome_back_awards(user_id, status, club_id) VALUES (v_user, 'awarded', v_club);
        INSERT INTO public.club_members(club_id, user_id, chip_balance) VALUES (v_club, v_user, 1050);
        INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id) VALUES (v_user, v_club);

        -- Organic table_cashout brings wallet >= 1,000: trigger marks completed WITHOUT calling fn_promo_disburse.
        INSERT INTO public.chip_ledger(from_type, to_type, to_entity_id, amount, category, club_id)
        VALUES ('table_stack', 'player_wallet', v_user, 1025, 'table_cashout', v_club);

        SELECT status, bonus_transaction_id INTO v_status_after_trigger, v_tx_after_trigger
          FROM public.ca_bankroll_challenge_entries WHERE user_id = v_user;
        IF v_status_after_trigger <> 'completed' OR v_tx_after_trigger IS NOT NULL THEN
          RAISE EXCEPTION 'expected completed+unpaid after trigger, got % / %', v_status_after_trigger, v_tx_after_trigger;
        END IF;

        SELECT count(*) INTO v_disburse_count FROM public.disburse_log;
        IF v_disburse_count <> 0 THEN
          RAISE EXCEPTION 'trigger must not call fn_promo_disburse, got % rows', v_disburse_count;
        END IF;

        -- Off-hand-path status call pays the 2,500 bonus once!
        PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
        v_status1 := public.fn_bankroll_challenge_my_status();
        IF (v_status1 ->> 'status') <> 'completed' OR (v_status1 ->> 'bonus_paid')::boolean IS NOT TRUE THEN
          RAISE EXCEPTION 'expected paid after first status read, got %', v_status1;
        END IF;
        IF (v_status1 ->> 'wallet_balance')::numeric <> 3550 THEN
          RAISE EXCEPTION 'expected wallet_balance 3550 (1050 + 2500), got %', v_status1 ->> 'wallet_balance';
        END IF;

        -- Second status read is strictly idempotent: still exactly 1 disbursement and 1 notification.
        v_status2 := public.fn_bankroll_challenge_my_status();
        SELECT count(*) INTO v_disburse_count FROM public.disburse_log;
        SELECT count(*) INTO v_notif_count FROM public.notifications WHERE user_id = v_user AND kind = 'bankroll_challenge_completed';
        IF v_disburse_count <> 1 OR v_notif_count <> 1 OR (v_status2 ->> 'wallet_balance')::numeric <> 3550 THEN
          RAISE EXCEPTION 'idempotency broken: disburse=%, notif=%, status2=%', v_disburse_count, v_notif_count, v_status2;
        END IF;
      END $$;
      SELECT 'OK';
    `);
    expect(out.trim()).toBe('OK');

    // 3. Negative control: putting fn_promo_disburse back inside fn_ca_bankroll_challenge_on_ledger
    //    MUST be refused by handPathGuardSQL with migration_adds_a_shared_write_to_the_hand_path.
    const regressed = `
      BEGIN;
      CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_ledger() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        PERFORM public.fn_promo_disburse('union', gen_random_uuid(), 'player', gen_random_uuid(), 2500, 'x', gen_random_uuid(), gen_random_uuid());
        RETURN NULL;
      END;
      $fn$;
      COMMIT;
    `;
    const regressedGuarded = handPathGuardSQL(
      'supabase/migrations/20261203051228_bankroll_challenge_25_to_1k_stand_alone_tracker.sql',
      regressed,
      regressed
    );
    const err = psql(regressedGuarded, true);
    expect(err).toContain('migration_adds_a_shared_write_to_the_hand_path');
  });
});
