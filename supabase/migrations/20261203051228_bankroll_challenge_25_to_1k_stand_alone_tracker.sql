-- 20261203051228_bankroll_challenge_25_to_1k_stand_alone_tracker.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE 25 TO 1K BANKROLL CHALLENGE (Dan, 2026-12-02 19:02 America/Chicago):
--   "WE NEED TO INSURE THAT WHEN THESE 25 CHIPS ARE GONE THEY ARE GONE, IF A
--    USER 'ADDS ON' WITH A REAL DEPOSIT OR TRANSFER FROM THERE AGENT, IT KILLS
--    THERE PROMO. THIS MUST GO FROM 25 TO 1000. THEY CAN ONLY USE ORGANIC
--    EARNED CHIPS FROM DIAMONDS, THEY CAN'T BUY ANY DIAMONDS OR RECEIVE A
--    TRANSFER, OR THERE PROMO ENDS. ... DO NOT DO WHAT WE DID BEFORE AND TRACK
--    THIS HAND BY HAND LIKE THE PROMO CHIPS, ADD A STAND ALONE WAY TO TRACK AND
--    IMPLEMENT THIS AND POST THE RULES SOMEWHERE."
--   The promo: turn the 25 KingFish signup chips into 1,000 and receive a
--   2,500 chip bonus, paid once.
--
-- WHAT THIS CHANGES, AND WHY:
--   1. public.ca_bankroll_challenge_entries: one row per player, the whole
--      tracker. Nothing reads hands, seats per hand or the promo play-through
--      tables. A player is enrolled by fn_ca_kingfish_signup_bonus at the
--      moment it pays the 25 chips (redefined here with one enrollment insert
--      after its receipt); anyone it already paid is enrolled below.
--   2. The challenge is judged only at wallet events:
--      * AFTER INSERT on chip_ledger, WHEN to_type = 'player_wallet' (a
--        trigger column test, no function call for every other row), then an
--        index lookup on the entry's primary key that returns at once for
--        every player who is not in the challenge.
--        - ALLOWED (organic): table_cashout, player_funding and bbj_payout
--          from table_stack; tournament_prize, bounty and refund from
--          prize_liability; the Diamond games prizes (wheel, plinko, crossing,
--          mines, crash) from union_wallet; leaderboard_payout.
--        - ENDS (reason 'transfer'): every other source, read from the live
--          ledger on 2026-12-02 (agent_send, club_bank_send, club_bank_claim,
--          promo_send, promo, rakeback from an agent or club, union
--          settlement, player transfer, escrow release, ticket redeem) and any
--          category added later (fail closed).
--        - ENDS (reason 'busted'): an organic inflow that arrives when the
--          KINGS CLUB wallet was already empty and the player had no chips on
--          a table and no live tournament entry, so the 25 chips were gone.
--        - COMPLETES: an organic inflow that leaves the paid club's wallet at
--          1,000 or more. The ledger trigger marks the entry completed
--          (single-row write on ca_bankroll_challenge_entries, never locking
--          shared club/union rows on the hand path), and off-hand-path
--          public.fn_ca_bankroll_challenge_pay_bonus(user_id) pays exactly
--          2,500 once from the Midway Union promo wallet through
--          fn_promo_disburse under op id md5('bankroll-challenge-bonus:'||user).
--          A refused payment leaves bonus_transaction_id NULL so the next
--          status read pays it once; nothing scheduled repairs it.
--      * AFTER INSERT on diamond_transactions, WHEN a positive 'purchase' or
--        'diamond_gift_received' row: ends the challenge ('diamond_purchase',
--        'diamond_transfer').
--      Both trigger functions swallow their own failure with a warning: a
--      challenge can never fail a ledger or diamond write.
--   3. public.fn_bankroll_challenge_my_status(): the signed-in player's entry
--      and progress, read by the rules page /hub/club-arena/bankroll-challenge.
--      The rules for both laws are also in docs/BANKROLL-CHALLENGE-RULES.md.
--   4. public.fn_bankroll_challenge_board() (Dan 23:19: "create the laws and
--      monitoring, and post it on a page"): the owner's read-only board on the
--      same page. Every KingFish signup since the law with its verification,
--      membership and bonus state (paid, or the exact reason not), every
--      challenge entry with wallet, table stack, progress and outcome, and the
--      totals with the union promo wallet now. KINGS CLUB owner, co-owners and
--      admins, or the Midway Union owner, only. LIMIT 500 each; it pays and
--      ends nothing and runs on no schedule.
--   Triggers are created with a 1 s lock_timeout (precedent 20261116160732);
--   no hot table is rewritten or scanned.
--
-- @live-proof: to_regclass('public.ca_bankroll_challenge_entries') IS NOT NULL AND to_regprocedure('public.fn_bankroll_challenge_my_status()') IS NOT NULL AND has_function_privilege('authenticated', 'public.fn_bankroll_challenge_my_status()'::regprocedure, 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_bankroll_challenge_end(uuid,text,text)'::regprocedure, 'EXECUTE') AND to_regprocedure('public.fn_ca_bankroll_challenge_pay_bonus(uuid)') IS NOT NULL AND NOT has_function_privilege('authenticated', 'public.fn_ca_bankroll_challenge_pay_bonus(uuid)'::regprocedure, 'EXECUTE') AND position('fn_promo_disburse' IN pg_get_functiondef('public.fn_ca_bankroll_challenge_on_ledger()'::regprocedure)) = 0 AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_bankroll_challenge_on_ledger' AND tgrelid = 'public.chip_ledger'::regclass) AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'zz_bankroll_challenge_on_diamonds' AND tgrelid = 'public.diamond_transactions'::regclass) AND to_regprocedure('public.fn_bankroll_challenge_board()') IS NOT NULL AND NOT has_function_privilege('anon', 'public.fn_bankroll_challenge_board()'::regprocedure, 'EXECUTE') AND position('BANKROLL_CHALLENGE_ENROLLMENT_20261202' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0 AND position('fn_ca_signup_bonus' IN pg_get_functiondef('public.fn_ca_kingfish_signup_bonus(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_signup_bonus(uuid)'::regprocedure, 'EXECUTE') AND to_regprocedure('public.fn_ca_signup_bonus_on_member()') IS NOT NULL AND position('SIGNUP_AND_CHALLENGE_BONUS_EXEMPT_20261203' IN pg_get_functiondef('public.fn_ca_promo_play_through_on_ledger()'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE IF NOT EXISTS public.ca_bankroll_challenge_entries (
  user_id uuid PRIMARY KEY,
  club_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  start_amount numeric NOT NULL DEFAULT 25,
  target_amount numeric NOT NULL DEFAULT 1000,
  bonus_amount numeric NOT NULL DEFAULT 2500,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'ended')),
  ended_reason text CHECK (ended_reason IS NULL OR ended_reason IN ('transfer', 'diamond_purchase', 'diamond_transfer', 'busted')),
  ended_detail text,
  ended_at timestamptz,
  completed_at timestamptz,
  bonus_transaction_id uuid,
  peak_balance numeric NOT NULL DEFAULT 25,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

COMMENT ON TABLE public.ca_bankroll_challenge_entries IS
  'The 25 To 1K Bankroll Challenge (Dan 2026-12-02): one row per player, judged only at wallet and diamond events. Rules: docs/BANKROLL-CHALLENGE-RULES.md.';

ALTER TABLE public.ca_bankroll_challenge_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_bankroll_challenge_entries FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.ca_bankroll_challenge_entries TO service_role;

INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
VALUES
  (
    'fn_ca_bankroll_challenge_on_ledger',
    'system',
    'Bankroll challenge ledger trigger (20261203051228, Dan 2026-12-02): ends a 25 To 1K entry on any non-organic wallet inflow or empty-wallet outflow and marks the entry completed once the paid club wallet reaches 1,000 (single-row state transition only; bonus payout runs off-hand-path via fn_ca_bankroll_challenge_pay_bonus).'
  ),
  (
    'fn_ca_bankroll_challenge_pay_bonus',
    'system',
    'Bankroll challenge completion bonus door (20261203051228, Dan 2026-12-02): pays the 2,500 chip bonus once off the hand path from the Midway Union promo wallet through sanctioned public.fn_promo_disburse for a completed unpaid entry.'
  )
ON CONFLICT (proname) DO UPDATE
  SET status = EXCLUDED.status,
      notes = EXCLUDED.notes;

CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_end(p_user_id uuid, p_reason text, p_detail text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_why text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_bankroll_challenge_end is service_role only' USING ERRCODE = '42501';
  END IF;
  UPDATE public.ca_bankroll_challenge_entries
     SET status = 'ended', ended_reason = p_reason, ended_detail = left(p_detail, 200),
         ended_at = clock_timestamp(), updated_at = clock_timestamp()
   WHERE user_id = p_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  v_why := CASE p_reason
    WHEN 'transfer' THEN 'Chips Were Transferred Into Your Wallet'
    WHEN 'diamond_purchase' THEN 'Diamonds Were Purchased On Your Account'
    WHEN 'diamond_transfer' THEN 'Diamonds Were Received That You Did Not Earn'
    WHEN 'busted' THEN 'Your 25 Starting Chips Are Gone'
    ELSE 'A Challenge Rule Was Broken' END;
  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id, 'bankroll_challenge_ended', 'Bankroll Challenge Ended',
      format('Your 25 To 1K Bankroll Challenge Has Ended Because %s. Only Chips You Win At The Tables, Tournament Prizes, Weekly Rakeback And Chips From Diamonds You Earned Count.', v_why),
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('reason', p_reason, 'promotion', 'bankroll_challenge'));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'bankroll challenge end notice for % failed: %', p_user_id, SQLERRM;
  END;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_end(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_end(uuid, text, text) TO service_role;

-- @probe-for: public.fn_ca_bankroll_challenge_end
DO $probe$
BEGIN
  IF public.fn_ca_bankroll_challenge_end(gen_random_uuid(), 'transfer', 'probe') IS NOT FALSE THEN
    RAISE EXCEPTION 'bankroll challenge end probe: a player with no entry was ended';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- BANKROLL_CHALLENGE_PAY_BONUS_20261203
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_entry     record;
  v_club_name text;
  v_payment   jsonb;
  v_err       text;
  v_state     text;
  v_try       integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_bankroll_challenge_pay_bonus is service_role only' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'missing_user');
  END IF;

  SELECT * INTO v_entry
    FROM public.ca_bankroll_challenge_entries
   WHERE user_id = p_user_id
     AND status = 'completed'
     AND bonus_transaction_id IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_payable');
  END IF;

  LOOP
    v_try := v_try + 1;
    BEGIN
      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_entry.bonus_amount,
        'Bankroll Challenge Bonus - 25 Chips Turned Into 1,000, 2,500 Chip Bonus From The Midway Union',
        v_entry.club_id, md5('bankroll-challenge-bonus:' || p_user_id::text)::uuid);
      IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Bankroll Challenge Bonus Was Refused')
          USING ERRCODE = 'PPT02';
      END IF;
      UPDATE public.ca_bankroll_challenge_entries
         SET bonus_transaction_id = NULLIF(v_payment ->> 'transaction_id', '')::uuid,
             last_error = NULL,
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id
         AND status = 'completed'
         AND bonus_transaction_id IS NULL;
      v_err := NULL;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state = '55P03' AND v_try < 4 THEN
        PERFORM pg_sleep(0.05);
        CONTINUE;
      END IF;
      EXIT;
    END;
  END LOOP;

  IF v_err IS NOT NULL THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET last_error = left('bonus: ' || v_err, 300),
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
    RETURN jsonb_build_object('success', false, 'status', 'refused', 'error', v_err);
  END IF;

  BEGIN
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_entry.club_id;
    PERFORM public.fn_raise_notification(
      p_user_id, 'bankroll_challenge_completed', 'Bankroll Challenge Complete',
      format('You Turned 25 Chips Into 1,000. Your 2,500 Chip Bonus Has Been Added To Your %s Wallet.',
             COALESCE(v_club_name, 'Club')),
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('bonus', v_entry.bonus_amount, 'promotion', 'bankroll_challenge'));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'bankroll challenge completion notice for % failed: %', p_user_id, SQLERRM;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', 'paid',
    'transaction_id', v_payment ->> 'transaction_id',
    'amount', v_entry.bonus_amount
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(uuid) TO service_role;

-- @probe-for: public.fn_ca_bankroll_challenge_pay_bonus
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  v_answer := public.fn_ca_bankroll_challenge_pay_bonus(gen_random_uuid());
  IF (v_answer ->> 'status') IS DISTINCT FROM 'not_payable' THEN
    RAISE EXCEPTION 'bankroll challenge pay bonus probe answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_ledger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- BANKROLL_CHALLENGE_LEDGER_20261202
  v_organic constant text[] := ARRAY[
    'table_stack:table_cashout', 'table_stack:player_funding', 'table_stack:bbj_payout',
    'prize_liability:tournament_prize', 'prize_liability:bounty', 'prize_liability:refund',
    'union_wallet:wheel_prize', 'union_wallet:plinko_prize', 'union_wallet:crossing_prize',
    'union_wallet:mines_prize', 'union_wallet:crash_prize',
    'leaderboard_round:leaderboard_payout',
    -- weekly rakeback is earned from the player's own play (decided 2026-12-03)
    'agent_wallet:rakeback', 'club_treasury:rakeback'];
  -- An inflow is judged for its recipient; an outflow from a wallet for its sender.
  v_inflow  boolean := NEW.to_type IN ('player_wallet', 'promo_wallet');
  v_user    uuid := CASE WHEN NEW.to_type IN ('player_wallet', 'promo_wallet')
                         THEN NEW.to_entity_id ELSE NEW.from_entity_id END;
  v_entry   record;
  v_source  text := COALESCE(NEW.from_type, '') || ':' || COALESCE(NEW.category, '');
  v_balance numeric;
  v_pre     numeric;
  v_post    numeric;
  v_claims  text;
  v_role    text;
  v_sub     text;
BEGIN
  -- Every player who is not in the challenge leaves here, on the primary key.
  IF v_user IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.ca_bankroll_challenge_entries e
     WHERE e.user_id = v_user AND e.status = 'active'
  ) THEN
    RETURN NULL;
  END IF;

  BEGIN
    SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries
     WHERE user_id = v_user AND status = 'active'
     FOR UPDATE;
    IF NOT FOUND OR COALESCE(NEW.amount, 0) <= 0 THEN
      RETURN NULL;
    END IF;

    v_claims := current_setting('request.jwt.claims', true);
    v_role := current_setting('request.jwt.claim.role', true);
    v_sub := current_setting('request.jwt.claim.sub', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

    IF NOT v_inflow THEN
      -- Chips leaving the wallet for anywhere but a table, a tournament or an
      -- escrow hold (those come back as table or prize inflows) can empty it:
      -- an empty wallet with nothing on a table or in a tournament is busted.
      IF NEW.to_type NOT IN ('table_stack', 'prize_liability', 'escrow')
         AND NEW.club_id = v_entry.club_id
         AND COALESCE((SELECT cm.chip_balance FROM public.club_members cm
                        WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_user), 0) <= 0
         AND NOT EXISTS (SELECT 1 FROM public.table_seats s
                          WHERE s.user_id = v_user AND s.left_at IS NULL AND COALESCE(s.stack, 0) > 0)
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp
                          WHERE tp.user_id = v_user AND tp.status IN ('registered', 'playing')) THEN
        PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'busted', 'outflow:' || v_source);
      END IF;
    ELSIF NEW.to_type = 'promo_wallet' OR NOT (v_source = ANY (v_organic)) THEN
      -- Promo chips and every non-organic inflow end it.
      PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'transfer', NEW.to_type || ':' || v_source);
    ELSIF NEW.club_id = v_entry.club_id THEN
      SELECT COALESCE(cm.chip_balance, 0) INTO v_balance
        FROM public.club_members cm
       WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_user;
      v_balance := COALESCE(v_balance, 0);
      -- The wallet row is normally written before its ledger row; if it was
      -- not, the balance read is still the balance before this inflow.
      v_pre := v_balance - NEW.amount;
      IF v_pre < 0 THEN
        v_pre := v_balance;
        v_post := v_balance + NEW.amount;
      ELSE
        v_post := v_balance;
      END IF;

      IF NEW.from_type NOT IN ('table_stack', 'prize_liability')
         AND v_pre <= 0
         AND NOT EXISTS (SELECT 1 FROM public.table_seats s
                          WHERE s.user_id = v_user AND s.left_at IS NULL AND COALESCE(s.stack, 0) > 0)
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp
                          WHERE tp.user_id = v_user AND tp.status IN ('registered', 'playing')) THEN
        PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'busted', v_source);
      ELSE
        UPDATE public.ca_bankroll_challenge_entries
           SET peak_balance = GREATEST(peak_balance, v_post), updated_at = clock_timestamp()
         WHERE user_id = v_user;

        IF v_post >= v_entry.target_amount THEN
          -- Mark completed inside the single-row entry; the 2,500 bonus is
          -- disbursed off the chip_ledger trigger path by
          -- public.fn_ca_bankroll_challenge_pay_bonus so no hand-path write
          -- can ever take a shared union_wallets/clubs lock.
          UPDATE public.ca_bankroll_challenge_entries
             SET status = 'completed',
                 completed_at = clock_timestamp(),
                 updated_at = clock_timestamp()
           WHERE user_id = v_user AND status = 'active';
        END IF;
      END IF;
    END IF;

    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  EXCEPTION WHEN OTHERS THEN
    -- A challenge can never fail a wallet write.
    RAISE WARNING 'bankroll challenge ledger check for % failed: %', v_user, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_on_ledger() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_diamonds()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_claims text;
  v_role   text;
  v_sub    text;
BEGIN
  IF NEW.user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.ca_bankroll_challenge_entries e
     WHERE e.user_id = NEW.user_id AND e.status = 'active'
  ) THEN
    RETURN NULL;
  END IF;
  BEGIN
    v_claims := current_setting('request.jwt.claims', true);
    v_role := current_setting('request.jwt.claim.role', true);
    v_sub := current_setting('request.jwt.claim.sub', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM public.fn_ca_bankroll_challenge_end(
      NEW.user_id,
      CASE WHEN NEW.transaction_type = 'purchase' THEN 'diamond_purchase' ELSE 'diamond_transfer' END,
      NEW.transaction_type);
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'bankroll challenge diamond check for % failed: %', NEW.user_id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_on_diamonds() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_my_status()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_entry record;
  v_club_name text;
  v_balance numeric;
  v_on_table numeric;
  v_in_event boolean;
  v_claims text;
  v_role   text;
  v_sub    text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('signed_in', false, 'enrolled', false,
      'start_amount', 25, 'target_amount', 1000, 'bonus_amount', 2500);
  END IF;

  -- A qualifying player the door has not paid yet (a verification during a
  -- freeze, a refused payment, a door that never ran) is asked again here,
  -- when the player opens Club Arena. Nothing scheduled asks.
  IF NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards a
                  WHERE a.user_id = v_uid AND a.status = 'awarded')
     AND EXISTS (SELECT 1 FROM public.profiles p
                  WHERE p.id = v_uid AND p.phone_verified IS TRUE
                    AND ((p.created_at >= '2026-12-03 05:30:00+00' AND p.created_at < '2027-01-02 05:30:00+00')
                         OR (p.created_at >= '2026-12-03 00:55:00+00'
                             AND p.referred_by = (SELECT c.owner_id FROM public.clubs c
                                                   WHERE c.id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4')))) THEN
    v_claims := current_setting('request.jwt.claims', true);
    v_role := current_setting('request.jwt.claim.role', true);
    v_sub := current_setting('request.jwt.claim.sub', true);
    BEGIN
      PERFORM set_config('request.jwt.claim.role', 'service_role', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      PERFORM public.fn_ca_signup_bonus(v_uid);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'fn_ca_signup_bonus(%) from status failed: %', v_uid, SQLERRM;
    END;
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  END IF;

  SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('signed_in', true, 'enrolled', false,
      'start_amount', 25, 'target_amount', 1000, 'bonus_amount', 2500);
  END IF;

  -- A completed challenge whose 2,500 bonus has not yet been paid (disbursed
  -- off the chip_ledger trigger path so hand-path writes never lock shared
  -- club/union rows) is paid once here, idempotently. Nothing scheduled asks.
  IF v_entry.status = 'completed' AND v_entry.bonus_transaction_id IS NULL THEN
    v_claims := current_setting('request.jwt.claims', true);
    v_role := current_setting('request.jwt.claim.role', true);
    v_sub := current_setting('request.jwt.claim.sub', true);
    BEGIN
      PERFORM set_config('request.jwt.claim.role', 'service_role', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      PERFORM public.fn_ca_bankroll_challenge_pay_bonus(v_uid);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'fn_ca_bankroll_challenge_pay_bonus(%) from status failed: %', v_uid, SQLERRM;
    END;
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
    SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
  END IF;
  SELECT COALESCE(cm.chip_balance, 0) INTO v_balance
    FROM public.club_members cm WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_uid;
  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_entry.club_id;
  SELECT COALESCE(sum(s.stack), 0) INTO v_on_table
    FROM public.table_seats s WHERE s.user_id = v_uid AND s.left_at IS NULL;
  SELECT EXISTS (SELECT 1 FROM public.tournament_players tp
                  WHERE tp.user_id = v_uid AND tp.status IN ('registered', 'playing')) INTO v_in_event;
  RETURN jsonb_build_object(
    'signed_in', true,
    'enrolled', true,
    'status', v_entry.status,
    'club_id', v_entry.club_id,
    'club_name', v_club_name,
    'ended_reason', v_entry.ended_reason,
    'started_at', v_entry.started_at,
    'ended_at', v_entry.ended_at,
    'completed_at', v_entry.completed_at,
    'start_amount', v_entry.start_amount,
    'target_amount', v_entry.target_amount,
    'bonus_amount', v_entry.bonus_amount,
    'bonus_paid', v_entry.bonus_transaction_id IS NOT NULL,
    'wallet_balance', round(COALESCE(v_balance, 0), 2),
    'on_table', round(COALESCE(v_on_table, 0), 2),
    'in_tournament', COALESCE(v_in_event, false),
    'peak_balance', round(v_entry.peak_balance, 2),
    'chips_gone', v_entry.status = 'active' AND COALESCE(v_balance, 0) <= 0
                  AND COALESCE(v_on_table, 0) <= 0 AND NOT COALESCE(v_in_event, false)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_my_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_my_status() TO authenticated, service_role;

-- @probe-for: public.fn_bankroll_challenge_my_status
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  v_answer := public.fn_bankroll_challenge_my_status();
  IF (v_answer ->> 'target_amount')::numeric IS DISTINCT FROM 1000
     OR (v_answer ->> 'bonus_amount')::numeric IS DISTINCT FROM 2500 THEN
    RAISE EXCEPTION 'bankroll challenge status probe answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;


-- THE OWNER BOARD (Dan, 2026-12-02 23:19: "i need you to create the laws and
-- monitoring, and post it on a page somewhere"). Read only: it pays nothing,
-- ends nothing and runs on no schedule. Only the KINGS CLUB owner, its
-- co-owners and admins, or the Midway Union owner may read it.
CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_board()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kings    constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_union    constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_law_from constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_uid uuid := auth.uid();
  v_kingfish uuid;
  v_signups jsonb;
  v_entries jsonb;
  v_totals jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;
  SELECT c.owner_id INTO v_kingfish FROM public.clubs c WHERE c.id = v_kings;
  IF NOT (
    v_uid = v_kingfish
    OR EXISTS (SELECT 1 FROM public.club_members cm
                WHERE cm.club_id = v_kings AND cm.user_id = v_uid
                  AND cm.role IN ('owner', 'co_owner', 'admin')
                  AND COALESCE(cm.status, 'active') IN ('active', 'approved'))
    OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)
  ) THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;

  -- Signups under either law: everyone from the open window (any agent or
  -- none), and KingFish signups since his law.
  WITH s AS (
    SELECT p.id, COALESCE(NULLIF(btrim(p.alias), ''), p.username) AS username, p.created_at,
           (p.created_at >= v_open_from AND p.created_at < v_open_to) AS open_window,
           COALESCE(NULLIF(btrim(r.alias), ''), r.username) AS signed_up_under,
           COALESCE(ac.name, mc.name) AS signup_club,
           COALESCE(p.phone_verified, false) AS phone_verified,
           (COALESCE(p.email_verified, false)
            OR (u.email_confirmed_at IS NOT NULL AND u.raw_app_meta_data ->> 'provider' IN ('google', 'apple'))) AS email_verified,
           (m.club_id IS NOT NULL) AS member,
           (at.status IN ('signed_up', 'verified')) AS invite_pending,
           EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p.id) AS real_human,
           a.status AS award_status, a.amount AS award_amount, a.awarded_at, a.last_error,
           pc.name AS paid_club,
           a.op_id = md5('kingfish-signup-bonus:' || p.id::text)::uuid AS signup_award
      FROM public.profiles p
      JOIN auth.users u ON u.id = p.id
      LEFT JOIN public.profiles r ON r.id = p.referred_by
      LEFT JOIN LATERAL (
        SELECT x.club_id, x.status FROM public.club_invite_attributions x
         WHERE x.user_id = p.id ORDER BY COALESCE(x.joined_at, x.verified_at, x.claimed_at, x.first_clicked_at) DESC NULLS LAST LIMIT 1) at ON true
      LEFT JOIN public.clubs ac ON ac.id = at.club_id
      LEFT JOIN LATERAL (
        SELECT cm.club_id FROM public.club_members cm
          JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
         WHERE cm.user_id = p.id AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
           AND COALESCE(cm.status, 'active') IN ('active', 'approved')
           AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
         ORDER BY cm.joined_at DESC NULLS LAST LIMIT 1) m ON true
      LEFT JOIN public.clubs mc ON mc.id = m.club_id
      LEFT JOIN public.sp_signup_welcome_back_awards a ON a.user_id = p.id
      LEFT JOIN public.clubs pc ON pc.id = a.club_id
     WHERE (p.created_at >= v_open_from AND p.created_at < v_open_to)
        OR (p.referred_by = v_kingfish AND p.created_at >= v_law_from)
     ORDER BY p.created_at DESC
     LIMIT 500
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', s.id, 'username', s.username, 'signed_up_at', s.created_at,
           'law', CASE WHEN s.open_window THEN 'open_signup' ELSE 'kingfish' END,
           'signed_up_under', s.signed_up_under,
           'club', COALESCE(s.paid_club, s.signup_club),
           'phone_verified', s.phone_verified, 'email_verified', s.email_verified,
           'member', s.member,
           'bonus', CASE
             WHEN s.award_status = 'awarded' AND s.signup_award THEN 'paid'
             WHEN s.award_status = 'awarded' THEN 'paid_by_signup_campaign'
             WHEN NOT s.phone_verified THEN 'phone_not_verified'
             WHEN NOT s.open_window AND NOT s.email_verified THEN 'email_not_verified'
             WHEN NOT s.real_human THEN 'ineligible_account'
             WHEN NOT s.member AND COALESCE(s.invite_pending, false) THEN 'waiting_for_club_join'
             WHEN NOT s.member AND NOT s.open_window THEN 'not_a_member_yet'
             WHEN s.award_status = 'failed' THEN 'refused'
             ELSE 'waiting' END,
           'bonus_amount', CASE WHEN s.award_status = 'awarded' THEN s.award_amount END,
           'bonus_paid_at', CASE WHEN s.award_status = 'awarded' THEN s.awarded_at END,
           'bonus_error', CASE WHEN s.award_status = 'failed' THEN left(s.last_error, 160) END)
         ORDER BY s.created_at DESC), '[]'::jsonb)
    INTO v_signups
    FROM s;

  WITH e AS (
    SELECT e.*, COALESCE(NULLIF(btrim(p.alias), ''), p.username) AS username,
           (SELECT c.name FROM public.clubs c WHERE c.id = e.club_id) AS club_name,
           (SELECT COALESCE(cm.chip_balance, 0) FROM public.club_members cm
             WHERE cm.club_id = e.club_id AND cm.user_id = e.user_id) AS wallet,
           (SELECT COALESCE(sum(ts.stack), 0) FROM public.table_seats ts
             WHERE ts.user_id = e.user_id AND ts.left_at IS NULL) AS on_table
      FROM public.ca_bankroll_challenge_entries e
      LEFT JOIN public.profiles p ON p.id = e.user_id
     ORDER BY e.started_at DESC
     LIMIT 500
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', e.user_id, 'username', e.username, 'club', e.club_name, 'started_at', e.started_at,
           'status', e.status, 'ended_reason', e.ended_reason, 'ended_detail', e.ended_detail,
           'ended_at', e.ended_at, 'completed_at', e.completed_at,
           'bonus_transaction_id', e.bonus_transaction_id, 'last_error', e.last_error,
           'wallet_balance', round(COALESCE(e.wallet, 0), 2),
           'on_table', round(COALESCE(e.on_table, 0), 2),
           'peak_balance', round(e.peak_balance, 2),
           'progress_pct', LEAST(100, round(100 * COALESCE(e.wallet, 0) / NULLIF(e.target_amount, 0), 1)))
         ORDER BY e.started_at DESC), '[]'::jsonb)
    INTO v_entries
    FROM e;

  SELECT jsonb_build_object(
    'signups', (SELECT count(*) FROM jsonb_array_elements(v_signups)),
    'verified', (SELECT count(*) FROM jsonb_array_elements(v_signups) x
                  WHERE (x ->> 'phone_verified')::boolean
                    AND (x ->> 'law' = 'open_signup' OR (x ->> 'email_verified')::boolean)),
    'paid', (SELECT count(*) FROM jsonb_array_elements(v_signups) x WHERE x ->> 'bonus' = 'paid'),
    'active', (SELECT count(*) FROM public.ca_bankroll_challenge_entries WHERE status = 'active'),
    'completed', (SELECT count(*) FROM public.ca_bankroll_challenge_entries WHERE status = 'completed'),
    'ended', (SELECT COALESCE(jsonb_object_agg(r, n), '{}'::jsonb)
                FROM (SELECT ended_reason r, count(*) n FROM public.ca_bankroll_challenge_entries
                       WHERE status = 'ended' GROUP BY 1) q),
    'signup_bonus_chips_paid', (SELECT COALESCE(sum(a.amount), 0) FROM public.sp_signup_welcome_back_awards a
                                 WHERE a.status = 'awarded'
                                   AND a.op_id = md5('kingfish-signup-bonus:' || a.user_id::text)::uuid),
    'challenge_bonus_chips_paid', (SELECT COALESCE(sum(bonus_amount), 0) FROM public.ca_bankroll_challenge_entries
                                    WHERE bonus_transaction_id IS NOT NULL),
    'union_promo_wallet', (SELECT round(w.promo_wallet, 2) FROM public.union_wallets w WHERE w.union_id = v_union)
  ) INTO v_totals;

  RETURN jsonb_build_object('allowed', true, 'read_at', clock_timestamp(),
    'totals', v_totals, 'signups', v_signups, 'entries', v_entries);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_board() TO authenticated, service_role;

-- @probe-for: public.fn_bankroll_challenge_board
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  v_answer := public.fn_bankroll_challenge_board();
  IF (v_answer ->> 'allowed')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'bankroll challenge board probe: a caller with no identity was let in';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- THE SIGNUP DOOR (two laws, one door, one op id per player):
--   * Open signup bonus (Dan, 2026-12-02 23:30 America/Chicago): "for the next
--     30 days, EVERY SINGLE PERSON who signs up for the club arena, gets the
--     25 promo chip bonus, no mater what agent the sign up under, make sure its
--     funded from the union promo wallet and given to all players who verify
--     there phone number." Accounts created 2026-12-03 05:30 UTC (23:30
--     Chicago Dec 2) until 2027-01-02 05:30 UTC (23:30 Chicago Jan 1): any
--     agent or none, phone verified.
--   * KingFish signup bonus (Dan, 2026-12-02 18:55 and 18:56), outside that
--     window and forever: signed up under KingFish since 2026-12-03 00:55 UTC,
--     phone AND email verified.
--   Both: a real human account, one lifetime award (sp_signup_welcome_back_awards),
--   one claim per verified phone and device, exactly 25 from the Midway Union
--   promo wallet through fn_promo_disburse under op id
--   md5('kingfish-signup-bonus:' || user) so nobody is ever paid by both, a
--   notification, and enrollment in the 25 To 1K Bankroll Challenge.
--   The chips land in the Midway Union club the player belongs to (the joined
--   invite's club first, else the latest active union membership). With none:
--   a pending invite waits for its join (the join trigger asks again); with no
--   invite at all, a player in the open window is joined to KINGS CLUB the way
--   fn_sp_grant_promo_signup_chips joins (lock, cap, commerce admit, zero-chip
--   row under the owner) and paid there.
INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
VALUES (
  'fn_ca_signup_bonus',
  'system',
  'Signup bonus door (20261203051228, Dan 2026-12-02 18:55 and 23:30): 25 chips once from the Midway Union promo wallet through sanctioned public.fn_promo_disburse, for every phone-verified signup through 2027-01-01 Chicago under any agent, and for KingFish signups with phone and email verified after that. fn_ca_kingfish_signup_bonus is a wrapper.'
)
ON CONFLICT (proname) DO UPDATE
  SET status = EXCLUDED.status,
      notes = EXCLUDED.notes;

CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_BONUS_FOR_EVERYONE_20261202
  -- BANKROLL_CHALLENGE_ENROLLMENT_20261202
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_amount    constant numeric := 25;
  v_kingfish uuid;
  v_kings_lifecycle text;
  v_kings_approval boolean;
  v_profile record;
  v_open boolean;
  v_kf boolean;
  v_human record;
  v_email text;
  v_email_ok boolean;
  v_club uuid;
  v_club_name text;
  v_member record;
  v_active_count integer;
  v_admission jsonb;
  v_prev_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_prev_lifecycle text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
  v_op uuid;
  v_identity jsonb;
  v_payment jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
  v_clean boolean;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_signup_bonus is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT c.owner_id, COALESCE(to_jsonb(c) ->> 'lifecycle_status', 'active'), COALESCE(c.requires_approval, false)
    INTO v_kingfish, v_kings_lifecycle, v_kings_approval
    FROM public.clubs c
   WHERE c.id = v_kings;
  IF NOT FOUND OR v_kingfish IS NULL OR v_kings_lifecycle = 'retired' THEN
    RETURN jsonb_build_object('success', false, 'status', 'club_unavailable', 'amount', 0);
  END IF;

  -- The cheap exits come first: this is asked on every phone verification,
  -- invite join and union club join.
  SELECT p.id, p.created_at, p.phone, p.phone_verified, p.email_verified, p.referred_by
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;
  v_open := v_profile.created_at >= v_open_from AND v_profile.created_at < v_open_to;
  v_kf := v_profile.referred_by = v_kingfish AND v_profile.created_at >= v_kf_from AND p_user_id <> v_kingfish;
  IF NOT COALESCE(v_open, false) AND NOT COALESCE(v_kf, false) THEN
    RETURN jsonb_build_object('success', false, 'amount', 0, 'status',
      CASE WHEN v_profile.referred_by IS DISTINCT FROM v_kingfish OR p_user_id = v_kingfish
           THEN 'not_signed_up_under_kingfish' ELSE 'signed_up_before_the_law' END);
  END IF;
  IF v_profile.phone_verified IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  -- Email: required by the KingFish law only, outside the open window. The
  -- profile trust column the verification route stamps, or an identity
  -- provider that verified the address itself. A password signup's
  -- email_confirmed_at proves nothing: confirmation at signup is off.
  SELECT u.email,
         (v_profile.email_verified IS TRUE)
         OR (u.email_confirmed_at IS NOT NULL
             AND u.raw_app_meta_data ->> 'provider' IN ('google', 'apple'))
    INTO v_email, v_email_ok
    FROM auth.users u
   WHERE u.id = p_user_id;
  IF NOT v_open AND v_email_ok IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'email_not_verified', 'amount', 0);
  END IF;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

  -- Serialize with every signup-chip and membership operation for this player.
  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  -- The one lifetime guard for signup chips, shared with the campaign door.
  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;

  -- A real human account (no horses, anonymous, disposable or internal test accounts).
  SELECT h.id, h.created_at INTO v_human
    FROM smarter_private.sp_real_humans h
   WHERE h.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
  END IF;

  -- Where the chips land: the Midway Union club of the joined invite, else the
  -- latest active union membership.
  SELECT a.club_id INTO v_club
    FROM public.club_invite_attributions a
    JOIN public.union_clubs uc ON uc.club_id = a.club_id AND uc.union_id = v_union
    JOIN public.club_members cm ON cm.club_id = a.club_id AND cm.user_id = a.user_id
   WHERE a.user_id = p_user_id AND a.status = 'joined'
     AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
     AND COALESCE(cm.status, 'active') IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
   ORDER BY a.joined_at DESC NULLS LAST
   LIMIT 1;
  IF v_club IS NULL THEN
    SELECT cm.club_id INTO v_club
      FROM public.club_members cm
      JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = p_user_id
       AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     ORDER BY cm.joined_at DESC NULLS LAST, cm.created_at DESC NULLS LAST
     LIMIT 1;
  END IF;

  IF v_club IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.club_invite_attributions a
                WHERE a.user_id = p_user_id AND a.status IN ('signed_up', 'verified')) THEN
      -- The invited club's join asks again and pays there.
      RETURN jsonb_build_object('success', false, 'status', 'waiting_for_club_join', 'amount', 0);
    END IF;
    IF NOT v_open THEN
      RETURN jsonb_build_object('success', false, 'status', 'not_a_member_yet', 'amount', 0);
    END IF;

    -- No club and no invite: join KINGS CLUB the way the campaign door does.
    SELECT cm.status, COALESCE(cm.membership_lifecycle_status::text, 'active') AS lifecycle_status, cm.role
      INTO v_member
      FROM public.club_members cm
     WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
     FOR UPDATE;
    IF NOT FOUND THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      v_admission := public.fn_ca_commerce_admit('club', v_kings, 'join_member', 'fn_ca_signup_bonus', p_user_id);
      IF NOT COALESCE((v_admission ->> 'allowed')::boolean, true) THEN
        RETURN jsonb_build_object('success', false, 'status', 'commerce_refused', 'error', v_admission ->> 'message', 'amount', 0);
      END IF;
      PERFORM set_config('app.club_membership_source', 'join_club', true);
      PERFORM set_config('app.signup_bonus_door', '1', true);
      BEGIN
        INSERT INTO public.club_members
          (club_id, user_id, role, status, tier, rank_level, orange_ball_status, chip_balance, agent_id)
        VALUES
          (v_kings, p_user_id, 'player',
           CASE WHEN NOT v_kings_approval THEN 'active' ELSE 'pending' END,
           'bronze', 0, 'cold', 0, v_kingfish)
        ON CONFLICT (club_id, user_id) DO NOTHING;
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
        RAISE;
      END;
    ELSIF v_member.lifecycle_status = 'departed' THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      PERFORM set_config('app.club_membership_source', 'join_club', true);
      PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
      PERFORM set_config('app.signup_bonus_door', '1', true);
      BEGIN
        UPDATE public.club_members cm
           SET membership_lifecycle_status = 'active',
               status = CASE WHEN NOT v_kings_approval THEN 'active' ELSE 'pending' END,
               is_active = true, departed_at = NULL, departed_by = NULL, departure_reason = NULL,
               updated_at = clock_timestamp()
         WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
           AND cm.membership_lifecycle_status = 'departed';
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
        RAISE;
      END;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = v_kings AND cm.user_id = p_user_id AND cm.role <> 'owner'
         AND COALESCE(cm.is_active, true)
         AND COALESCE(cm.status, 'active') IN ('active', 'approved')
         AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
    ) THEN
      RETURN jsonb_build_object('success', false, 'status', 'membership_not_active_player', 'amount', 0);
    END IF;
    v_club := v_kings;
  END IF;

  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
  v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;

  -- Identity claim and payment in one subtransaction, so a refused payment
  -- releases the identity. A busy cashier lane is retried here, in this
  -- transaction, and nowhere else.
  LOOP
    v_try := v_try + 1;
    BEGIN
      v_identity := public.fn_ca_signup_promo_claim_identity(p_user_id, v_op);
      IF COALESCE((v_identity ->> 'success')::boolean, false) IS NOT TRUE THEN
        RETURN jsonb_build_object(
          'success', false,
          'status', COALESCE(v_identity ->> 'error_code', 'identity_refused'),
          'error', COALESCE(v_identity ->> 'error', 'Signup Bonus Identity Refused'),
          'amount', 0
        );
      END IF;

      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_amount,
        format('Signup Bonus - 25 free chips from the Midway Union in %s', COALESCE(v_club_name, 'your club')),
        v_club, v_op
      );
      IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Signup Bonus Credit Was Refused')
          USING ERRCODE = 'PPT02';
      END IF;
      v_err := NULL;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state = '55P03' AND v_try < 8 THEN
        PERFORM pg_sleep(0.15);
        CONTINUE;
      END IF;
      EXIT;
    END;
  END LOOP;

  IF v_err IS NOT NULL THEN
    INSERT INTO public.sp_signup_welcome_back_awards AS a
      (user_id, signed_up_at, status, amount, union_id, club_id, op_id, email, phone, last_error, failed_at)
    VALUES
      (p_user_id, v_human.created_at, 'failed', v_amount, v_union, v_club, v_op, v_email,
       NULLIF(btrim(v_profile.phone), ''), 'signup bonus: ' || v_err, clock_timestamp())
    ON CONFLICT (user_id) DO UPDATE
      SET status = 'failed',
          last_error = EXCLUDED.last_error,
          failed_at = EXCLUDED.failed_at,
          updated_at = clock_timestamp()
      WHERE a.status <> 'awarded';
    RETURN jsonb_build_object('success', false, 'status', 'disburse_refused', 'error', v_err, 'amount', 0);
  END IF;

  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id, awarded_at, email, phone, last_error)
  VALUES
    (p_user_id, v_human.created_at, 'awarded',
     COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
     v_union, v_club, v_op,
     NULLIF(v_payment ->> 'transaction_id', '')::uuid,
     clock_timestamp(), v_email, NULLIF(btrim(v_profile.phone), ''), NULL)
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'awarded',
        amount = EXCLUDED.amount,
        union_id = EXCLUDED.union_id,
        club_id = EXCLUDED.club_id,
        op_id = EXCLUDED.op_id,
        transaction_id = EXCLUDED.transaction_id,
        awarded_at = EXCLUDED.awarded_at,
        email = EXCLUDED.email,
        phone = EXCLUDED.phone,
        last_error = NULL,
        failed_at = NULL,
        updated_at = clock_timestamp();

  -- The 25 chips just paid start the player's 25 To 1K Bankroll Challenge in
  -- the club they landed in. Once per player.
  -- The challenge starts from the 25 alone: chips already in the wallet,
  -- promo chips, or any earlier non-organic inflow mean it does not apply,
  -- and the entry is written already ended (the 25 chips stay paid).
  IF NOT COALESCE((v_payment ->> 'replayed')::boolean, false) THEN
    v_clean := COALESCE(NULLIF(v_payment ->> 'recipient_after', '')::numeric, v_amount) <= v_amount
      AND COALESCE((SELECT cm.promo_balance FROM public.club_members cm
                     WHERE cm.club_id = v_club AND cm.user_id = p_user_id), 0) <= 0
      AND NOT EXISTS (
        SELECT 1 FROM public.chip_ledger l
         WHERE l.to_entity_id = p_user_id
           AND l.to_type IN ('player_wallet', 'promo_wallet')
           AND l.amount > 0
           AND COALESCE(l.correlation_id::text, l.metadata ->> 'op_id', '') <> v_op::text
           AND NOT (l.to_type = 'player_wallet'
                    AND (COALESCE(l.from_type, '') || ':' || COALESCE(l.category, '')) = ANY (ARRAY[
                      'table_stack:table_cashout', 'table_stack:player_funding', 'table_stack:bbj_payout',
                      'prize_liability:tournament_prize', 'prize_liability:bounty', 'prize_liability:refund',
                      'union_wallet:wheel_prize', 'union_wallet:plinko_prize', 'union_wallet:crossing_prize',
                      'union_wallet:mines_prize', 'union_wallet:crash_prize',
                      'leaderboard_round:leaderboard_payout',
                      'agent_wallet:rakeback', 'club_treasury:rakeback'])));
    INSERT INTO public.ca_bankroll_challenge_entries
      (user_id, club_id, started_at, status, ended_reason, ended_detail, ended_at)
    VALUES (p_user_id, v_club, clock_timestamp(),
            CASE WHEN v_clean THEN 'active' ELSE 'ended' END,
            CASE WHEN v_clean THEN NULL ELSE 'transfer' END,
            CASE WHEN v_clean THEN NULL ELSE 'chips_before_signup_bonus' END,
            CASE WHEN v_clean THEN NULL ELSE clock_timestamp() END)
    ON CONFLICT (user_id) DO NOTHING;
  END IF;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'welcome_back_chips',
      format('25 Free Chips Added To Your %s Wallet', COALESCE(v_club_name, 'Club')),
      format('Your 25 Free Signup Chips From The Midway Union Are Ready In %s. Turn Them Into 1,000 To Claim A 2,500 Chip Bonus.', COALESCE(v_club_name, 'Your Club')),
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('amount', v_amount, 'club_id', v_club, 'club', v_club_name, 'op_id', v_op,
                         'promotion', CASE WHEN v_open THEN 'open_signup_bonus' ELSE 'kingfish_signup_bonus' END)
    );
    UPDATE public.sp_signup_welcome_back_awards
       SET notification_at = clock_timestamp(), updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    UPDATE public.sp_signup_welcome_back_awards
       SET last_error = 'notification: ' || v_err, updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_claimed' ELSE 'granted' END,
    'amount', COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
    'club_id', v_club,
    'club', v_club_name,
    'law', CASE WHEN v_open THEN 'open_signup' ELSE 'kingfish' END,
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus(uuid) TO service_role;

-- @probe-for: public.fn_ca_signup_bonus
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  -- An account that does not exist is refused by name (a schema-only copy has
  -- no KINGS CLUB row, and that refusal comes first).
  v_answer := public.fn_ca_signup_bonus(gen_random_uuid());
  IF v_answer ->> 'status' NOT IN ('invalid_user', 'club_unavailable')
     OR (v_answer ->> 'success')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'signup bonus probe: unknown account answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The live World Hub email route calls this name; it is now the same door.
CREATE OR REPLACE FUNCTION public.fn_ca_kingfish_signup_bonus(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_kingfish_signup_bonus is service_role only' USING ERRCODE = '42501';
  END IF;
  RETURN public.fn_ca_signup_bonus(p_user_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_kingfish_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_kingfish_signup_bonus(uuid) TO service_role;

-- @probe-for: public.fn_ca_kingfish_signup_bonus
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  v_answer := public.fn_ca_kingfish_signup_bonus(gen_random_uuid());
  IF v_answer ->> 'status' NOT IN ('invalid_user', 'club_unavailable')
     OR (v_answer ->> 'success')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'kingfish signup bonus probe: unknown account answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Phone verified or invite joined: ask the door. A player outside both laws
-- leaves on the first lookup. Never undoes the write that fired it.
CREATE OR REPLACE FUNCTION public.fn_ca_kingfish_signup_bonus_on_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kings constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_claims text := current_setting('request.jwt.claims', true);
  v_role   text := current_setting('request.jwt.claim.role', true);
  v_sub    text := current_setting('request.jwt.claim.sub', true);
BEGIN
  IF TG_TABLE_NAME = 'club_invite_attributions'
     AND (to_jsonb(NEW) ->> 'status') IS DISTINCT FROM 'joined' THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = NEW.user_id
       AND ((p.created_at >= '2026-12-03 05:30:00+00' AND p.created_at < '2027-01-02 05:30:00+00')
            OR p.referred_by = (SELECT c.owner_id FROM public.clubs c WHERE c.id = v_kings))
  ) THEN
    RETURN NULL;
  END IF;

  BEGIN
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM public.fn_ca_signup_bonus(NEW.user_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fn_ca_signup_bonus(%) failed: %', NEW.user_id, SQLERRM;
  END;

  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_kingfish_signup_bonus_on_event() FROM PUBLIC, anon, authenticated;

-- A plain union club membership insert or activation (some joins carry no
-- invite row). Its trigger on club_members is created by the window
-- migration 20261203054231 in this pull request, because
-- club_members is held by every hand. Skips the door's own auto-join.
CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus_on_member()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_claims text := current_setting('request.jwt.claims', true);
  v_role   text := current_setting('request.jwt.claim.role', true);
  v_sub    text := current_setting('request.jwt.claim.sub', true);
BEGIN
  IF COALESCE(current_setting('app.signup_bonus_door', true), '') = '1'
     OR COALESCE(NEW.status, 'active') NOT IN ('active', 'approved')
     OR NOT EXISTS (SELECT 1 FROM public.union_clubs uc
                     WHERE uc.club_id = NEW.club_id AND uc.union_id = 'fade0000-0000-0000-0000-000000000001')
     OR NOT EXISTS (SELECT 1 FROM public.profiles p
                     WHERE p.id = NEW.user_id
                       AND p.created_at >= '2026-12-03 05:30:00+00' AND p.created_at < '2027-01-02 05:30:00+00')
  THEN
    RETURN NULL;
  END IF;

  BEGIN
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM public.fn_ca_signup_bonus(NEW.user_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fn_ca_signup_bonus(%) on join failed: %', NEW.user_id, SQLERRM;
  END;

  PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus_on_member() FROM PUBLIC, anon, authenticated;


-- Neither bonus is tracked hand by hand (Dan, 2026-12-02: "DO NOT DO WHAT WE
-- DID BEFORE AND TRACK THIS HAND BY HAND LIKE THE PROMO CHIPS"). The promo
-- play-through grant trigger skips the 25 signup chips and the 2,500
-- challenge bonus by their payment id; everything else is unchanged.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_AND_CHALLENGE_BONUS_EXEMPT_20261203
  -- fn_promo_disburse writes its op id to chip_ledger.correlation_id.
  v_op text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id',
                        NULLIF(current_setting('app.ledger_correlation', true), ''));
BEGIN
  IF v_op IS NOT NULL AND NEW.to_entity_id IS NOT NULL
     AND v_op IN (md5('kingfish-signup-bonus:' || NEW.to_entity_id::text)::uuid::text,
                  md5('bankroll-challenge-bonus:' || NEW.to_entity_id::text)::uuid::text) THEN
    RETURN NULL;
  END IF;
  PERFORM public.fn_ca_promo_play_through_record_grant(
    NEW.club_id,
    NEW.to_entity_id,
    NEW.amount,
    CASE
      WHEN NEW.category = 'wheel_prize' THEN 'wheel_prize'
      WHEN NEW.category LIKE '%\_prize' THEN 'other_promo'
      WHEN NEW.from_type = 'union_wallet' THEN 'union_promo'
      WHEN NEW.category = 'promo_send'
           AND COALESCE(NEW.metadata ->> 'actor_role', '') IN ('super_agent', 'agent', 'sub_agent')
        THEN 'agent_promo'
      ELSE 'club_promo'
    END,
    'chip_ledger:' || NEW.id::text,
    NEW.id,
    NEW.from_type,
    NEW.from_entity_id,
    NULL);
  RETURN NULL;
END;
$function$;

-- Anyone the door already paid starts at the moment it paid them, unless
-- other chips reached them first (then the entry is written already ended).
INSERT INTO public.ca_bankroll_challenge_entries
  (user_id, club_id, started_at, status, ended_reason, ended_detail, ended_at)
SELECT a.user_id, COALESCE(a.club_id, 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid),
       COALESCE(a.awarded_at, clock_timestamp()),
       CASE WHEN q.clean THEN 'active' ELSE 'ended' END,
       CASE WHEN q.clean THEN NULL ELSE 'transfer' END,
       CASE WHEN q.clean THEN NULL ELSE 'chips_before_signup_bonus' END,
       CASE WHEN q.clean THEN NULL ELSE clock_timestamp() END
  FROM public.sp_signup_welcome_back_awards a
  CROSS JOIN LATERAL (
    SELECT COALESCE((SELECT cm.promo_balance FROM public.club_members cm
                      WHERE cm.club_id = a.club_id AND cm.user_id = a.user_id), 0) <= 0
       AND NOT EXISTS (
         SELECT 1 FROM public.chip_ledger l
          WHERE l.to_entity_id = a.user_id
            AND l.to_type IN ('player_wallet', 'promo_wallet')
            AND l.amount > 0
            AND l.created_at < COALESCE(a.awarded_at, clock_timestamp())
            AND COALESCE(l.correlation_id::text, l.metadata ->> 'op_id', '') <> a.op_id::text
            AND NOT (l.to_type = 'player_wallet'
                     AND (COALESCE(l.from_type, '') || ':' || COALESCE(l.category, '')) = ANY (ARRAY[
                       'table_stack:table_cashout', 'table_stack:player_funding', 'table_stack:bbj_payout',
                       'prize_liability:tournament_prize', 'prize_liability:bounty', 'prize_liability:refund',
                       'union_wallet:wheel_prize', 'union_wallet:plinko_prize', 'union_wallet:crossing_prize',
                       'union_wallet:mines_prize', 'union_wallet:crash_prize',
                       'leaderboard_round:leaderboard_payout',
                       'agent_wallet:rakeback', 'club_treasury:rakeback']))) AS clean
  ) q
 WHERE a.status = 'awarded'
   AND a.op_id = md5('kingfish-signup-bonus:' || a.user_id::text)::uuid
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO public.ca_declared_money_triggers (table_name, trigger_name, note)
VALUES ('chip_ledger', 'zz_bankroll_challenge_on_ledger',
        'AFTER INSERT, player and promo wallet inflows and player wallet outflows (20261203051228, Dan 2026-12-02): judges a 25 To 1K Bankroll Challenge entry and marks it completed on ca_bankroll_challenge_entries (zero shared club/union locks; 2,500 bonus is disbursed off-hand-path by fn_ca_bankroll_challenge_pay_bonus). Leaves on a primary-key miss for anyone not in the challenge; never fails the ledger write.')
ON CONFLICT DO NOTHING;

DROP TRIGGER IF EXISTS zz_bankroll_challenge_on_ledger ON public.chip_ledger;
CREATE TRIGGER zz_bankroll_challenge_on_ledger
  AFTER INSERT ON public.chip_ledger
  FOR EACH ROW
  WHEN (NEW.to_type IN ('player_wallet', 'promo_wallet') OR NEW.from_type = 'player_wallet')
  EXECUTE FUNCTION public.fn_ca_bankroll_challenge_on_ledger();

DROP TRIGGER IF EXISTS zz_bankroll_challenge_on_diamonds ON public.diamond_transactions;
CREATE TRIGGER zz_bankroll_challenge_on_diamonds
  AFTER INSERT ON public.diamond_transactions
  FOR EACH ROW
  WHEN (NEW.amount > 0 AND NOT (
    NEW.transaction_type IN (
      'daily_challenge_claim', 'reaction', 'arena_withdraw', 'strategy_comment', 'social_post',
      'achievement', 'training_reward', 'first_training_session', 'phone_verified', 'pvp_win',
      'easter_egg', 'cash_rake_correction', 'wheel_spin', 'wheel_prize', 'rabbit_hunt',
      'profile_pic', 'profile_complete', 'share_content', 'video_watch', 'video_favorite',
      'tournament_cancel_refund', 'tournament_entry_refund')
    OR NEW.transaction_type LIKE 'daily\_%'
    OR NEW.transaction_type LIKE 'referral\_%'
    OR NEW.transaction_type LIKE 'trivia\_%'))
  EXECUTE FUNCTION public.fn_ca_bankroll_challenge_on_diamonds();

-- One settlement, at install, for players who qualified before the door
-- could see them: everyone phone verified who signed up since the open
-- window began (23:30 Chicago, 2026-12-02) and every KingFish signup since
-- his law (Johnc1969 verified his phone at 21:27 and joined at 21:28, before
-- 20261203010144 installed at 22:10). Each is asked once; the door is
-- idempotent and refuses anyone who does not qualify, and enrolls whoever it
-- pays. This runs once, here, and never on a schedule.
DO $settle$
DECLARE
  r record;
  v_answer jsonb;
  v_asked integer := 0;
  v_paid integer := 0;
BEGIN
  FOR r IN
    SELECT p.id
      FROM public.profiles p
     WHERE ((p.created_at >= '2026-12-03 05:30:00+00' AND p.phone_verified IS TRUE)
            OR (p.created_at >= '2026-12-03 00:55:00+00'
                AND p.referred_by = (SELECT c.owner_id FROM public.clubs c
                                      WHERE c.id = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4')))
       AND NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards a
                        WHERE a.user_id = p.id AND a.status = 'awarded')
     ORDER BY p.created_at
     LIMIT 500
  LOOP
    v_asked := v_asked + 1;
    v_answer := public.fn_ca_signup_bonus(r.id);
    IF v_answer ->> 'status' = 'granted' THEN
      v_paid := v_paid + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'signup bonus settlement: asked %, paid %', v_asked, v_paid;
END $settle$;

COMMIT;
