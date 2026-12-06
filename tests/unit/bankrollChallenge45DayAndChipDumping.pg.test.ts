/**
 * Native PostgreSQL 17 behavioral & hand-path proof for migration
 * 20261206184148_bankroll_challenge_45_day_cap_and_chip_dumping_rules.sql:
 *
 *   1. Passes handPathGuardSQL with ZERO new shared-row writes on the hand path.
 *   2. 45-day cap:
 *      - Reaching 1,000 within 45 days completes and pays 2,500.
 *      - Reaching 1,000 after 45 days ends with 'expired' and pays 0.
 *      - Active entry past 45 days ends with 'expired' on fn_bankroll_challenge_my_status().
 *      - CHECK constraint bankroll_challenge_45_day_cap rejects completed_at > started_at + 45 days.
 *   3. Chip dumping contingencies (dumper AND receiver):
 *      - collusion_tracking CHIP_DUMP ends active entry for BOTH player_a and player_b and blocks payout.
 *      - ca_promo_integrity_cases ends/blocks BOTH source_user_id (dumper) and recipient_id (receiver).
 *      - anti_cheat_flags chip_dumping ends/blocks the flagged player.
 *      - Cleared collusion_tracking, dismissed anti_cheat_flags, and released promo integrity cases
 *        do NOT falsely disqualify an innocent player.
 *      - fn_bankroll_challenge_disqualify_chip_dumping disqualifies an active or unpaid completed entry.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { handPathGuardSQL } from '../../scripts/ci/hand-path-shared-writes.mjs';

const ROOT = resolve(__dirname, '../..');
const BASE_SQL = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261203051228_bankroll_challenge_25_to_1k_stand_alone_tracker.sql'
  ),
  'utf8'
);
const MILESTONE_SQL = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261206044437_bankroll_milestone_requires_proof_of_25_earned_to_1000.sql'
  ),
  'utf8'
);
const NEW_MIGRATION_PATH =
  'supabase/migrations/20261206184148_bankroll_challenge_45_day_cap_and_chip_dumping_rules.sql';
const NEW_SQL = readFileSync(resolve(ROOT, NEW_MIGRATION_PATH), 'utf8');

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

maybeDescribe(
  '20261206184148 bankroll challenge 45-day cap and chip dumping (native PG17 proof)',
  () => {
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
      tmpDir = mkdtempSync(join(baseTmp, 'pg-bc45-'));
      sockDir = join(tmpDir, 's');
      dataDir = join(tmpDir, 'd');
      execFileSync('mkdir', ['-p', sockDir]);
      execFileSync(
        join(PG_BIN!, 'initdb'),
        ['-D', dataDir, '-A', 'trust', '--no-locale', '--encoding=UTF8'],
        { stdio: 'ignore' }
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

      const createEntriesTable = extractBlock(
        BASE_SQL,
        'CREATE TABLE IF NOT EXISTS public.ca_bankroll_challenge_entries',
        ');'
      );
      const earnedCreditFn = extractBlock(
        MILESTONE_SQL,
        'CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_earned_credit',
        '$earned$;'
      );
      const createTrigger = extractBlock(
        BASE_SQL,
        'CREATE TRIGGER zz_bankroll_challenge_on_ledger',
        'EXECUTE FUNCTION public.fn_ca_bankroll_challenge_on_ledger();'
      );

      psql(`
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE service_role NOLOGIN;
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE SCHEMA IF NOT EXISTS smarter_private;
      CREATE SCHEMA IF NOT EXISTS extensions;

      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT current_setting('request.jwt.claim.role', true) = 'service_role'
            OR (COALESCE(current_setting('request.jwt.claim.role', true), '') = '' AND current_user = 'postgres');
      $$;

      CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, created_at timestamptz DEFAULT now(), email_confirmed_at timestamptz, raw_app_meta_data jsonb DEFAULT '{}'::jsonb);
      CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text NOT NULL, owner_id uuid, requires_approval boolean DEFAULT false);
      CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
      CREATE TABLE public.union_clubs (union_id uuid NOT NULL, club_id uuid NOT NULL, PRIMARY KEY (union_id, club_id));
      CREATE TABLE public.union_wallets (union_id uuid PRIMARY KEY, promo_wallet numeric NOT NULL DEFAULT 100000);
      CREATE TABLE public.club_members (club_id uuid NOT NULL, user_id uuid NOT NULL, role text DEFAULT 'player', status text DEFAULT 'active', is_active boolean DEFAULT true, membership_lifecycle_status text DEFAULT 'active', chip_balance numeric NOT NULL DEFAULT 0, promo_balance numeric NOT NULL DEFAULT 0, joined_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now(), PRIMARY KEY (club_id, user_id));
      CREATE TABLE public.tables (id uuid PRIMARY KEY, club_id uuid);
      CREATE TABLE public.table_seats (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, club_id uuid, user_id uuid NOT NULL, stack numeric NOT NULL DEFAULT 0, joined_at timestamptz DEFAULT now(), left_at timestamptz, terminal_closed_at timestamptz);
      CREATE TABLE public.tournaments (id uuid PRIMARY KEY, club_id uuid, ended_at timestamptz);
      CREATE TABLE public.tournament_players (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, club_id uuid, user_id uuid NOT NULL, status text NOT NULL, registered_at timestamptz DEFAULT now(), eliminated_at timestamptz, terminal_closed_at timestamptz);
      CREATE TABLE public.profiles (id uuid PRIMARY KEY, username text, alias text, phone text, phone_verified boolean DEFAULT true, email_verified boolean DEFAULT true, created_at timestamptz DEFAULT now(), referred_by uuid);
      CREATE TABLE public.club_invite_attributions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, club_id uuid, status text, joined_at timestamptz, verified_at timestamptz, claimed_at timestamptz, first_clicked_at timestamptz);
      CREATE TABLE public.ca_signup_bonus_reviews (user_id uuid PRIMARY KEY, decision text, decided_at timestamptz);
      CREATE TABLE smarter_private.sp_real_humans (id uuid PRIMARY KEY, created_at timestamptz DEFAULT now());
      CREATE TABLE public.chip_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, to_user_id uuid, amount numeric, transaction_type text, metadata jsonb DEFAULT '{}'::jsonb, is_reversed boolean DEFAULT false, clawed_back boolean DEFAULT false);
      CREATE TABLE public.sp_signup_welcome_back_awards (user_id uuid PRIMARY KEY, signed_up_at timestamptz, status text NOT NULL, amount numeric DEFAULT 25, union_id uuid, club_id uuid, op_id uuid, transaction_id uuid, awarded_at timestamptz, email text, phone text, last_error text, failed_at timestamptz, notification_at timestamptz, updated_at timestamptz DEFAULT now());
      CREATE SEQUENCE public.chip_ledger_chain_seq;
      CREATE TABLE public.chip_ledger (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        chain_seq bigint NOT NULL DEFAULT nextval('public.chip_ledger_chain_seq'),
        status text NOT NULL DEFAULT 'posted',
        from_type text,
        from_entity_id uuid,
        from_label text,
        to_type text,
        to_entity_id uuid,
        pre_to_balance numeric DEFAULT 0,
        post_to_balance numeric DEFAULT 0,
        amount numeric NOT NULL,
        category text,
        club_id uuid,
        correlation_id uuid,
        metadata jsonb DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, kind text NOT NULL, title text, body text);
      CREATE TABLE public.disburse_log (op_id uuid PRIMARY KEY, user_id uuid NOT NULL, amount numeric NOT NULL, tx_id uuid NOT NULL);

      -- Chip-dumping authoritative tables:
      CREATE TABLE public.collusion_tracking (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        player_a uuid NOT NULL,
        player_b uuid,
        pattern_type text NOT NULL,
        status text NOT NULL DEFAULT 'open',
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.anti_cheat_flags (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        player_id uuid NOT NULL,
        flag_type text NOT NULL,
        status text NOT NULL DEFAULT 'open',
        created_at timestamptz DEFAULT now()
      );
      CREATE TABLE public.ca_promo_integrity_cases (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        hand_id uuid NOT NULL DEFAULT gen_random_uuid(),
        source_club_id uuid NOT NULL,
        source_user_id uuid NOT NULL,
        club_id uuid NOT NULL,
        recipient_id uuid NOT NULL,
        amount numeric NOT NULL DEFAULT 100,
        evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.ca_promo_integrity_releases (
        case_id uuid PRIMARY KEY,
        reviewed_by uuid NOT NULL,
        reason text NOT NULL,
        released_amount numeric NOT NULL DEFAULT 0,
        reviewed_at timestamptz NOT NULL DEFAULT now()
      );

      ${createEntriesTable}
      ALTER TABLE public.ca_bankroll_challenge_entries ADD COLUMN IF NOT EXISTS qualifying_ledger_id uuid;
      ${earnedCreditFn}

      CREATE OR REPLACE FUNCTION public.fn_raise_notification(p_user_id uuid, p_kind text, p_title text, p_body text, p_link text, p_meta jsonb) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO public.notifications(user_id, kind, title, body) VALUES (p_user_id, p_kind, p_title, p_body);
      END;
      $$;
      CREATE OR REPLACE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false; $$;
      CREATE OR REPLACE FUNCTION public.fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false; $$;
      CREATE OR REPLACE FUNCTION public.fn_club_membership_lock(uuid) RETURNS void LANGUAGE sql AS $$ SELECT; $$;
      CREATE OR REPLACE FUNCTION public.fn_club_membership_count(uuid, uuid) RETURNS integer LANGUAGE sql AS $$ SELECT 0; $$;
      CREATE OR REPLACE FUNCTION public.fn_club_membership_cap() RETURNS integer LANGUAGE sql AS $$ SELECT 50; $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_commerce_admit(text, uuid, text, text, uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"allowed":true}'::jsonb; $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_existing_player(uuid) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text; $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_same_network(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false; $$;
      CREATE OR REPLACE FUNCTION public.fn_ca_signup_promo_claim_identity(uuid, uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"success":true}'::jsonb; $$;
      CREATE OR REPLACE FUNCTION public.fn_promo_disburse(p_from_kind text, p_from_id uuid, p_to_kind text, p_to_id uuid, p_amount numeric, p_note text, p_club_id uuid, p_op_id uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
      DECLARE v_tx uuid := gen_random_uuid();
      BEGIN
        INSERT INTO public.disburse_log(op_id, user_id, amount, tx_id) VALUES (p_op_id, p_to_id, p_amount, v_tx) ON CONFLICT (op_id) DO NOTHING;
        UPDATE public.club_members SET chip_balance = chip_balance + p_amount WHERE club_id = p_club_id AND user_id = p_to_id;
        RETURN jsonb_build_object('success', true, 'transaction_id', v_tx::text, 'amount', p_amount);
      END;
      $$;

      -- Hand path doors for handPathGuardSQL:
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

      CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_ledger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END; $$;
      ${createTrigger}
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

    it('installs through handPathGuardSQL and enforces 45-day cap and chip-dumping contingencies end to end', () => {
      // 1. Install the exact migration wrapped by production handPathGuardSQL!
      const guarded = handPathGuardSQL(NEW_MIGRATION_PATH, NEW_SQL, NEW_SQL);
      psql(guarded);

      // 2. Seed union + club + test scenarios and verify every contingency.
      const out = psql(`
      DO $$
      DECLARE
        v_union  uuid := 'fade0000-0000-0000-0000-000000000001';
        v_club   uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
        v_owner  uuid := '00000000-0000-0000-0000-000000000001';

        -- Players:
        u_ok        uuid := '10000000-0000-0000-0000-000000000001'; -- completes within 45 days, clean
        u_late      uuid := '10000000-0000-0000-0000-000000000002'; -- reaches 1,000 on day 46 -> expired
        u_status46  uuid := '10000000-0000-0000-0000-000000000003'; -- active on day 46 -> expired on my_status
        u_dumper    uuid := '10000000-0000-0000-0000-000000000004'; -- collusion_tracking CHIP_DUMP player_a
        u_receiver  uuid := '10000000-0000-0000-0000-000000000005'; -- collusion_tracking CHIP_DUMP player_b
        u_ic_dump   uuid := '10000000-0000-0000-0000-000000000006'; -- ca_promo_integrity_cases source_user_id
        u_ic_recv   uuid := '10000000-0000-0000-0000-000000000007'; -- ca_promo_integrity_cases recipient_id
        u_flag      uuid := '10000000-0000-0000-0000-000000000008'; -- anti_cheat_flags chip_dumping
        u_cleared   uuid := '10000000-0000-0000-0000-000000000009'; -- cleared/dismissed/released -> NOT disqualified
        u_manual    uuid := '10000000-0000-0000-0000-000000000010'; -- owner-disqualified via RPC

        v_op uuid;
        v_tx uuid;
        v_res jsonb;
        v_st text;
        v_reason text;
        v_case_id uuid;
      BEGIN
        INSERT INTO public.clubs(id, name, owner_id) VALUES (v_club, 'KINGS CLUB', v_owner);
        INSERT INTO public.unions(id, owner_id) VALUES (v_union, v_owner);
        INSERT INTO public.union_clubs(union_id, club_id) VALUES (v_union, v_club);
        INSERT INTO public.union_wallets(union_id, promo_wallet) VALUES (v_union, 1000000);
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);

        -- Helper setup for u_ok (started 10 days ago, clean 0->25 receipt, earns 975 today -> 1,000 -> PAID)
        v_op := md5('kingfish-signup-bonus:' || u_ok::text)::uuid;
        v_tx := gen_random_uuid();
        INSERT INTO public.profiles(id) VALUES (u_ok);
        INSERT INTO public.club_members(club_id, user_id, chip_balance) VALUES (v_club, u_ok, 1000);
        INSERT INTO public.chip_transactions(id, club_id, to_user_id, amount, transaction_type, metadata)
        VALUES (v_tx, v_club, u_ok, 25, 'promo_disbursement', jsonb_build_object('op_id', v_op::text));
        INSERT INTO public.sp_signup_welcome_back_awards(user_id, status, amount, union_id, club_id, op_id, transaction_id)
        VALUES (u_ok, 'awarded', 25, v_union, v_club, v_op, v_tx);
        INSERT INTO public.chip_ledger(from_type, from_entity_id, from_label, to_type, to_entity_id, pre_to_balance, post_to_balance, amount, category, club_id, correlation_id, created_at)
        VALUES ('union_wallet', v_union, 'union_wallets.promo_wallet', 'player_wallet', u_ok, 0, 25, 25, 'promo', v_club, v_op, now() - interval '10 days');
        INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, started_at)
        VALUES (u_ok, v_club, now() - interval '10 days');

        INSERT INTO public.chip_ledger(from_type, to_type, to_entity_id, amount, category, club_id, created_at)
        VALUES ('table_stack', 'player_wallet', u_ok, 975, 'table_cashout', v_club, now());

        SELECT status INTO v_st FROM public.ca_bankroll_challenge_entries WHERE user_id = u_ok;
        IF v_st <> 'completed' THEN RAISE EXCEPTION 'u_ok expected completed, got %', v_st; END IF;
        v_res := public.fn_ca_bankroll_challenge_pay_bonus(u_ok);
        IF (v_res ->> 'status') <> 'paid' THEN RAISE EXCEPTION 'u_ok expected paid, got %', v_res; END IF;

        -- Scenario 2: u_late started 46 days ago, wins 975 today -> MUST end as 'expired', NOT completed!
        INSERT INTO public.profiles(id) VALUES (u_late);
        INSERT INTO public.club_members(club_id, user_id, chip_balance) VALUES (v_club, u_late, 1000);
        INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, started_at)
        VALUES (u_late, v_club, now() - interval '46 days');

        INSERT INTO public.chip_ledger(from_type, to_type, to_entity_id, amount, category, club_id, created_at)
        VALUES ('table_stack', 'player_wallet', u_late, 975, 'table_cashout', v_club, now());

        SELECT status, ended_reason INTO v_st, v_reason FROM public.ca_bankroll_challenge_entries WHERE user_id = u_late;
        IF v_st <> 'ended' OR v_reason <> 'expired' THEN
          RAISE EXCEPTION 'u_late expected ended/expired, got %/%', v_st, v_reason;
        END IF;

        -- Scenario 3: u_status46 started 46 days ago, opens page -> fn_bankroll_challenge_my_status ends as 'expired'
        INSERT INTO public.profiles(id) VALUES (u_status46);
        INSERT INTO public.sp_signup_welcome_back_awards(user_id, status, club_id) VALUES (u_status46, 'awarded', v_club);
        INSERT INTO public.club_members(club_id, user_id, chip_balance) VALUES (v_club, u_status46, 200);
        INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, started_at)
        VALUES (u_status46, v_club, now() - interval '46 days');

        PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', u_status46::text, true);
        v_res := public.fn_bankroll_challenge_my_status();
        IF (v_res ->> 'status') <> 'ended' OR (v_res ->> 'ended_reason') <> 'expired' THEN
          RAISE EXCEPTION 'u_status46 expected ended/expired, got %', v_res;
        END IF;
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);
        PERFORM set_config('request.jwt.claim.sub', '', true);

        -- Scenario 4: collusion_tracking CHIP_DUMP disqualifies BOTH player_a (dumper) and player_b (receiver)
        INSERT INTO public.collusion_tracking(player_a, player_b, pattern_type, status)
        VALUES (u_dumper, u_receiver, 'CHIP_DUMP', 'open');

        IF NOT smarter_private.bankroll_challenge_has_chip_dumping(u_dumper) THEN
          RAISE EXCEPTION 'u_dumper must be flagged for chip dumping';
        END IF;
        IF NOT smarter_private.bankroll_challenge_has_chip_dumping(u_receiver) THEN
          RAISE EXCEPTION 'u_receiver must be flagged for chip dumping';
        END IF;

        -- Active receiver hitting 1,000 on ledger MUST end as chip_dumping (not completed)
        INSERT INTO public.profiles(id) VALUES (u_receiver);
        INSERT INTO public.club_members(club_id, user_id, chip_balance) VALUES (v_club, u_receiver, 1000);
        INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, started_at)
        VALUES (u_receiver, v_club, now() - interval '2 days');
        INSERT INTO public.chip_ledger(from_type, to_type, to_entity_id, amount, category, club_id, created_at)
        VALUES ('table_stack', 'player_wallet', u_receiver, 975, 'table_cashout', v_club, now());

        SELECT status, ended_reason INTO v_st, v_reason FROM public.ca_bankroll_challenge_entries WHERE user_id = u_receiver;
        IF v_st <> 'ended' OR v_reason <> 'chip_dumping' THEN
          RAISE EXCEPTION 'u_receiver expected ended/chip_dumping, got %/%', v_st, v_reason;
        END IF;

        -- Completed unpaid dumper MUST be refused and ended as chip_dumping by pay_bonus
        INSERT INTO public.profiles(id) VALUES (u_dumper);
        INSERT INTO public.club_members(club_id, user_id, chip_balance) VALUES (v_club, u_dumper, 1000);
        INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, started_at, status, peak_balance, completed_at, qualifying_ledger_id)
        VALUES (u_dumper, v_club, now() - interval '2 days', 'completed', 1000, now(), gen_random_uuid());
        v_res := public.fn_ca_bankroll_challenge_pay_bonus(u_dumper);
        IF (v_res ->> 'status') <> 'chip_dumping_disqualified' THEN
          RAISE EXCEPTION 'u_dumper pay_bonus expected chip_dumping_disqualified, got %', v_res;
        END IF;

        -- Scenario 5: ca_promo_integrity_cases flags BOTH source_user_id and recipient_id
        INSERT INTO public.ca_promo_integrity_cases(source_club_id, source_user_id, club_id, recipient_id, amount)
        VALUES (v_club, u_ic_dump, v_club, u_ic_recv, 50);
        IF NOT smarter_private.bankroll_challenge_has_chip_dumping(u_ic_dump)
           OR NOT smarter_private.bankroll_challenge_has_chip_dumping(u_ic_recv) THEN
          RAISE EXCEPTION 'ca_promo_integrity_cases must flag both dumper and receiver';
        END IF;

        -- Scenario 6: anti_cheat_flags chip_dumping flags player
        INSERT INTO public.anti_cheat_flags(player_id, flag_type, status)
        VALUES (u_flag, 'chip_dumping', 'actioned');
        IF NOT smarter_private.bankroll_challenge_has_chip_dumping(u_flag) THEN
          RAISE EXCEPTION 'anti_cheat_flags chip_dumping must flag player';
        END IF;

        -- Scenario 7: Cleared/dismissed/released records do NOT falsely disqualify
        INSERT INTO public.collusion_tracking(player_a, player_b, pattern_type, status)
        VALUES (u_cleared, gen_random_uuid(), 'CHIP_DUMP', 'cleared');
        INSERT INTO public.anti_cheat_flags(player_id, flag_type, status)
        VALUES (u_cleared, 'chip_dumping', 'dismissed');
        INSERT INTO public.ca_promo_integrity_cases(source_club_id, source_user_id, club_id, recipient_id, amount)
        VALUES (v_club, u_cleared, v_club, gen_random_uuid(), 50)
        RETURNING id INTO v_case_id;
        INSERT INTO public.ca_promo_integrity_releases(case_id, reviewed_by, reason, released_amount)
        VALUES (v_case_id, v_owner, 'cleared after review', 50);
        IF smarter_private.bankroll_challenge_has_chip_dumping(u_cleared) THEN
          RAISE EXCEPTION 'u_cleared should NOT be flagged when all records are cleared/dismissed/released';
        END IF;

        -- Scenario 8: Owner disqualification RPC disqualifies u_manual
        INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, started_at)
        VALUES (u_manual, v_club, now() - interval '1 day');
        PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
        PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
        v_res := public.fn_bankroll_challenge_disqualify_chip_dumping(u_manual, 'confirmed receiving dumped chips');
        IF (v_res ->> 'status') <> 'disqualified' THEN
          RAISE EXCEPTION 'u_manual expected disqualified, got %', v_res;
        END IF;
        SELECT status, ended_reason INTO v_st, v_reason FROM public.ca_bankroll_challenge_entries WHERE user_id = u_manual;
        IF v_st <> 'ended' OR v_reason <> 'chip_dumping' THEN
          RAISE EXCEPTION 'u_manual expected ended/chip_dumping, got %/%', v_st, v_reason;
        END IF;
        IF NOT smarter_private.bankroll_challenge_has_chip_dumping(u_manual) THEN
          RAISE EXCEPTION 'u_manual must remain flagged after disqualification';
        END IF;
      END $$;
      SELECT 'ALL_OK';
    `);
      expect(out.trim()).toBe('ALL_OK');

      // 3. Negative control: CHECK constraint bankroll_challenge_45_day_cap rejects completed_at > started_at + 45 days!
      const constraintErr = psql(
        `
      INSERT INTO public.ca_bankroll_challenge_entries(user_id, club_id, started_at, status, completed_at)
      VALUES (gen_random_uuid(), 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', now() - interval '46 days', 'completed', now());
      `,
        true
      );
      expect(constraintErr).toContain('bankroll_challenge_45_day_cap');
    });
  }
);
