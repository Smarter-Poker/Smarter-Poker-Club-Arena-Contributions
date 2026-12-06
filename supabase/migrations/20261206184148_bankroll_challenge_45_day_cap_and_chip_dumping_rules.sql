-- Hard-code the 45-day cap and chip-dumping contingencies for the 25 To 1K Bankroll Challenge.
-- Owner order: Dan, 2026-12-06.
--   1. The Bankroll Challenge is capped at 45 days from when the 25 signup chips
--      are paid. If the player does not reach 1,000 chips within 45 days, the
--      challenge ends ('expired') and the player is not eligible for the 2,500
--      chip bonus.
--   2. Chip dumping contingency: if a player is caught dumping chips OR
--      receiving dumped chips (via collusion_tracking CHIP_DUMP, anti_cheat_flags
--      chip_dump/chip_dumping, unreleased ca_promo_integrity_cases, or explicit
--      owner disqualification), the challenge ends immediately ('chip_dumping'),
--      the 2,500 bonus is refused, and the player is ineligible for the promo.
--
-- @live-proof: to_regprocedure('smarter_private.bankroll_challenge_has_chip_dumping(uuid)') IS NOT NULL AND to_regprocedure('public.fn_bankroll_challenge_disqualify_chip_dumping(uuid,text)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.ca_bankroll_challenge_entries'::regclass AND conname='bankroll_challenge_45_day_cap' AND convalidated) AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.ca_bankroll_challenge_entries'::regclass AND conname='bankroll_challenge_ended_reason_check' AND convalidated) AND position('45_day_cap_exceeded' IN pg_get_functiondef('public.fn_ca_bankroll_challenge_on_ledger()'::regprocedure)) > 0 AND position('chip_dumping_disqualified' IN pg_get_functiondef('public.fn_ca_bankroll_challenge_pay_bonus(uuid)'::regprocedure)) > 0 AND position('bankroll_challenge_has_chip_dumping' IN pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon','public.fn_bankroll_challenge_disqualify_chip_dumping(uuid,text)'::regprocedure,'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- 1. Schema: 45-day cap column and expanded ended_reason values ('expired', 'chip_dumping').
ALTER TABLE public.ca_bankroll_challenge_entries
  ADD COLUMN IF NOT EXISTS time_limit_days integer NOT NULL DEFAULT 45;

DO $constraints$
DECLARE
  v_con record;
BEGIN
  -- Replace the original ended_reason CHECK constraint (whatever auto-name it received)
  -- with an explicitly named constraint that includes 'expired' and 'chip_dumping'.
  FOR v_con IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'public.ca_bankroll_challenge_entries'::regclass
       AND c.contype = 'c'
       AND c.conname <> 'bankroll_challenge_ended_reason_check'
       AND pg_get_constraintdef(c.oid) LIKE '%ended_reason%'
  LOOP
    EXECUTE format('ALTER TABLE public.ca_bankroll_challenge_entries DROP CONSTRAINT %I', v_con.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.ca_bankroll_challenge_entries'::regclass
       AND conname = 'bankroll_challenge_ended_reason_check'
  ) THEN
    ALTER TABLE public.ca_bankroll_challenge_entries
      ADD CONSTRAINT bankroll_challenge_ended_reason_check
      CHECK (
        ended_reason IS NULL
        OR ended_reason IN ('transfer', 'diamond_purchase', 'diamond_transfer', 'busted', 'expired', 'chip_dumping')
      ) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.ca_bankroll_challenge_entries'::regclass
       AND conname = 'bankroll_challenge_45_day_cap'
  ) THEN
    ALTER TABLE public.ca_bankroll_challenge_entries
      ADD CONSTRAINT bankroll_challenge_45_day_cap
      CHECK (
        time_limit_days = 45
        AND (
          status <> 'completed'
          OR (completed_at IS NOT NULL AND completed_at <= started_at + interval '45 days')
        )
      ) NOT VALID;
  END IF;
END
$constraints$;

ALTER TABLE public.ca_bankroll_challenge_entries VALIDATE CONSTRAINT bankroll_challenge_ended_reason_check;
ALTER TABLE public.ca_bankroll_challenge_entries VALIDATE CONSTRAINT bankroll_challenge_45_day_cap;

-- 2. Chip-dumping contingency helper (covers BOTH dumping and receiving dumping).
-- Read-only STABLE SQL so it can be called safely from the hand-path ledger
-- trigger, proven-balance verifier, bonus payout door, status read, and signup door.
CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
STRICT
SET search_path = pg_catalog
AS $dumping$
  SELECT
    -- Previously disqualified for chip dumping in the Bankroll Challenge itself
    EXISTS (
      SELECT 1 FROM public.ca_bankroll_challenge_entries e
       WHERE e.user_id = p_user
         AND e.status = 'ended'
         AND e.ended_reason = 'chip_dumping'
    )
    -- Caught dumping or receiving dumped chips in collusion_tracking (player_a OR player_b)
    OR EXISTS (
      SELECT 1 FROM public.collusion_tracking ct
       WHERE (ct.player_a = p_user OR ct.player_b = p_user)
         AND ct.pattern_type = 'CHIP_DUMP'
         AND COALESCE(ct.status, 'open') IN ('open', 'reviewed', 'actioned')
    )
    -- Caught chip dumping via anti_cheat_flags (open, reviewed, or actioned; not dismissed)
    OR EXISTS (
      SELECT 1 FROM public.anti_cheat_flags f
       WHERE f.player_id = p_user
         AND lower(COALESCE(f.flag_type, '')) IN ('chip_dump', 'chip_dumping')
         AND COALESCE(f.status, 'open') <> 'dismissed'
    )
    -- Caught dumping (source_user_id) or receiving dumped chips (recipient_id)
    -- in an unreleased promo integrity case
    OR EXISTS (
      SELECT 1 FROM public.ca_promo_integrity_cases c
       WHERE (c.source_user_id = p_user OR c.recipient_id = p_user)
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_promo_integrity_releases r
            WHERE r.case_id = c.id
         )
    )
$dumping$;
REVOKE ALL ON FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) FROM PUBLIC, anon, authenticated;

-- 3. Proven balance: enforce BOTH the 45-day cap on the finishing credit AND no chip dumping.
CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_proven_balance(p_user uuid, p_club uuid, p_finish uuid)
RETURNS numeric
LANGUAGE sql
STABLE
STRICT
SET search_path = pg_catalog
AS $balance$
  WITH edges AS (
    SELECT seed.chain_seq AS start_seq, finish.chain_seq AS finish_seq
    FROM public.sp_signup_welcome_back_awards AS award
    JOIN public.chip_transactions AS tx ON tx.id = award.transaction_id
    JOIN public.chip_ledger AS seed
      ON seed.correlation_id = award.op_id AND seed.club_id = p_club
      AND seed.to_entity_id = p_user AND seed.to_type = 'player_wallet'
      AND seed.status = 'posted' AND seed.category = 'promo' AND seed.amount = 25
      AND seed.from_type = 'union_wallet' AND seed.from_entity_id = award.union_id
      AND seed.from_label = 'union_wallets.promo_wallet'
      AND seed.pre_to_balance = 0 AND seed.post_to_balance = 25
    JOIN public.chip_ledger AS finish
      ON finish.id = p_finish AND finish.chain_seq > seed.chain_seq
      AND finish.status = 'posted' AND finish.club_id = p_club
      AND finish.to_type = 'player_wallet' AND finish.to_entity_id = p_user
      AND finish.amount > 0
      AND finish.created_at <= seed.created_at + interval '45 days'
      AND smarter_private.bankroll_challenge_earned_credit(finish.from_type, finish.category)
    WHERE award.user_id = p_user AND award.club_id = p_club
      AND award.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
      AND award.status = 'awarded' AND award.amount = 25
      AND tx.club_id = p_club AND tx.to_user_id = p_user AND tx.amount = 25
      AND tx.transaction_type = 'promo_disbursement'
      AND tx.metadata ->> 'op_id' = award.op_id::text
      AND NOT COALESCE(tx.is_reversed, false) AND NOT COALESCE(tx.clawed_back, false)
      AND NOT smarter_private.bankroll_challenge_has_chip_dumping(p_user)
      AND NOT EXISTS (
        SELECT 1 FROM public.table_seats s LEFT JOIN public.tables t ON t.id = s.table_id
        WHERE s.user_id = p_user AND COALESCE(s.club_id, t.club_id, p_club) = p_club
          AND s.joined_at <= seed.created_at
          AND (s.left_at IS NULL OR s.left_at >= seed.created_at)
          AND (s.terminal_closed_at IS NULL OR s.terminal_closed_at >= seed.created_at)
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.tournament_players p LEFT JOIN public.tournaments t ON t.id = p.tournament_id
        WHERE p.user_id = p_user AND COALESCE(p.club_id, t.club_id, p_club) = p_club
          AND p.registered_at <= seed.created_at
          AND (p.eliminated_at IS NULL OR p.eliminated_at >= seed.created_at)
          AND (p.terminal_closed_at IS NULL OR p.terminal_closed_at >= seed.created_at)
          AND (t.ended_at IS NULL OR t.ended_at >= seed.created_at)
      )
  )
  SELECT CASE WHEN incoming.clean THEN 25 + incoming.credits - outgoing.debits END
  FROM edges
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(l.amount) FILTER (WHERE l.club_id = p_club), 0) AS credits,
           bool_and(l.to_type = 'player_wallet'
                    AND smarter_private.bankroll_challenge_earned_credit(l.from_type, l.category)) AS clean
    FROM public.chip_ledger l
    WHERE l.to_entity_id = p_user AND l.to_type IN ('player_wallet', 'promo_wallet')
      AND l.chain_seq > edges.start_seq AND l.chain_seq <= edges.finish_seq
      AND l.status = 'posted' AND l.amount > 0
  ) AS incoming
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(l.amount), 0) AS debits
    FROM public.chip_ledger l
    WHERE l.from_entity_id = p_user AND l.club_id = p_club AND l.from_type = 'player_wallet'
      AND l.chain_seq > edges.start_seq AND l.chain_seq <= edges.finish_seq
      AND l.status = 'posted' AND l.amount > 0
  ) AS outgoing
$balance$;
REVOKE ALL ON FUNCTION smarter_private.bankroll_challenge_proven_balance(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- 4. End helper: add clear notifications for 'expired' and 'chip_dumping'.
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
    WHEN 'expired' THEN 'The 45-Day Challenge Time Limit Expired Before Reaching 1,000 Chips'
    WHEN 'chip_dumping' THEN 'Chip Dumping Or Receiving Dumped Chips Was Detected, Disqualifying The Account From The Promotion And Bonus'
    ELSE 'A Challenge Rule Was Broken' END;
  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id, 'bankroll_challenge_ended', 'Bankroll Challenge Ended',
      format('Your 25 To 1K Bankroll Challenge Has Ended Because %s.', v_why),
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
  IF public.fn_ca_bankroll_challenge_end(gen_random_uuid(), 'expired', 'probe') IS NOT FALSE THEN
    RAISE EXCEPTION 'bankroll challenge end probe: a player with no entry was ended';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 5. Ledger trigger: enforce 45-day cap and chip-dumping disqualification on every
-- wallet event for an active entry, keeping zero shared-row writes on the hand path.
CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_ledger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- BANKROLL_CHALLENGE_LEDGER_20261202
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
  v_inflow  boolean := NEW.to_type IN ('player_wallet', 'promo_wallet');
  v_user    uuid := CASE WHEN NEW.to_type IN ('player_wallet', 'promo_wallet')
                         THEN NEW.to_entity_id ELSE NEW.from_entity_id END;
  v_entry   record;
  v_source  text := COALESCE(NEW.from_type, '') || ':' || COALESCE(NEW.category, '');
  v_balance numeric;
  v_pre     numeric;
  v_post    numeric;
  v_proven  numeric;
  v_claims  text;
  v_role    text;
  v_sub     text;
BEGIN
  -- Every player who is not in the challenge leaves here, on the primary key.
  IF NEW.status IS DISTINCT FROM 'posted' OR v_user IS NULL OR NOT EXISTS (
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

    IF COALESCE(NEW.created_at, clock_timestamp()) > v_entry.started_at + interval '45 days'
       OR clock_timestamp() > v_entry.started_at + interval '45 days' THEN
      -- Hard-coded 45-day cap: if they do not reach 1,000 within 45 days, they are not eligible.
      PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'expired', '45_day_cap_exceeded');
    ELSIF smarter_private.bankroll_challenge_has_chip_dumping(v_user) THEN
      -- Hard-coded chip-dumping contingency: dumping or receiving dumping disqualifies the player.
      PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'chip_dumping', 'chip_dumping_detected');
    ELSIF NOT v_inflow THEN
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
    ELSIF NEW.to_type = 'promo_wallet' OR NOT smarter_private.bankroll_challenge_earned_credit(NEW.from_type, NEW.category) THEN
      PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'transfer', NEW.to_type || ':' || v_source);
    ELSIF NEW.club_id = v_entry.club_id THEN
      SELECT COALESCE(cm.chip_balance, 0) INTO v_balance
        FROM public.club_members cm
       WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_user;
      v_balance := COALESCE(v_balance, 0);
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

        IF GREATEST(v_post, v_balance + NEW.amount) >= v_entry.target_amount THEN
          v_proven := smarter_private.bankroll_challenge_proven_balance(v_user, v_entry.club_id, NEW.id);
        END IF;
        IF v_proven >= v_entry.target_amount THEN
          UPDATE public.ca_bankroll_challenge_entries
             SET status = 'completed',
                 qualifying_ledger_id = NEW.id,
                 peak_balance = GREATEST(peak_balance, v_proven),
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
GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_on_ledger() TO service_role;

-- 6. Bonus payout door: refuse and end the entry if chip dumping is detected or the 45-day cap was exceeded.
CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- BANKROLL_CHALLENGE_PAY_BONUS_20261203
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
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

  -- Chip dumping (dumper or receiver) disqualifies the player from receiving the bonus.
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET status = 'ended',
           ended_reason = 'chip_dumping',
           ended_detail = COALESCE(ended_detail, 'chip_dumping_detected_before_payout'),
           ended_at = clock_timestamp(),
           completed_at = NULL,
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id
       AND status = 'completed'
       AND bonus_transaction_id IS NULL;
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified');
  END IF;

  -- 45-day cap: completion after 45 days is never eligible for the bonus.
  IF v_entry.completed_at IS NULL
     OR v_entry.completed_at > v_entry.started_at + interval '45 days' THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET status = 'ended',
           ended_reason = 'expired',
           ended_detail = COALESCE(ended_detail, '45_day_cap_exceeded_before_payout'),
           ended_at = clock_timestamp(),
           completed_at = NULL,
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id
       AND status = 'completed'
       AND bonus_transaction_id IS NULL;
    RETURN jsonb_build_object('success', false, 'status', 'expired');
  END IF;

  -- Recheck the posted starter, 45-day window, clean provenance, and qualifying movement.
  IF v_entry.start_amount <> 25 OR v_entry.target_amount <> 1000 OR v_entry.bonus_amount <> 2500
     OR v_entry.peak_balance < 1000 OR v_entry.completed_at IS NULL
     OR COALESCE(smarter_private.bankroll_challenge_proven_balance(
          p_user_id, v_entry.club_id, v_entry.qualifying_ledger_id), 0) < 1000 THEN
    RETURN jsonb_build_object('success', false, 'status', 'qualification_unverified');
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
      IF NULLIF(v_payment ->> 'transaction_id', '') IS NULL THEN
        RAISE EXCEPTION 'Bankroll challenge bonus has no transaction receipt' USING ERRCODE = 'PPT02';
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
  answer jsonb;
BEGIN
  answer := public.fn_ca_bankroll_challenge_pay_bonus(NULL::uuid);
  IF answer ->> 'status' IS DISTINCT FROM 'missing_user' THEN
    RAISE EXCEPTION 'Unexpected result from the bankroll payment probe: %', answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 7. Player status RPC: enforce 45-day expiration & chip-dumping disqualification on read,
-- and return time_limit_days + expires_at.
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
      'start_amount', 25, 'target_amount', 1000, 'bonus_amount', 2500, 'time_limit_days', 45);
  END IF;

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
      'start_amount', 25, 'target_amount', 1000, 'bonus_amount', 2500, 'time_limit_days', 45);
  END IF;

  -- Enforce chip-dumping disqualification and 45-day cap on status read as well,
  -- so an expired or disqualified active entry ends without any scheduled job.
  IF v_entry.status = 'active' THEN
    IF smarter_private.bankroll_challenge_has_chip_dumping(v_uid) THEN
      v_claims := current_setting('request.jwt.claims', true);
      v_role := current_setting('request.jwt.claim.role', true);
      v_sub := current_setting('request.jwt.claim.sub', true);
      BEGIN
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);
        PERFORM set_config('request.jwt.claim.sub', '', true);
        PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
        PERFORM public.fn_ca_bankroll_challenge_end(v_uid, 'chip_dumping', 'chip_dumping_detected_on_status');
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'fn_ca_bankroll_challenge_end(%) chip_dumping from status failed: %', v_uid, SQLERRM;
      END;
      PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
    ELSIF clock_timestamp() > v_entry.started_at + interval '45 days' THEN
      v_claims := current_setting('request.jwt.claims', true);
      v_role := current_setting('request.jwt.claim.role', true);
      v_sub := current_setting('request.jwt.claim.sub', true);
      BEGIN
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);
        PERFORM set_config('request.jwt.claim.sub', '', true);
        PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
        PERFORM public.fn_ca_bankroll_challenge_end(v_uid, 'expired', '45_day_cap_exceeded');
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'fn_ca_bankroll_challenge_end(%) expired from status failed: %', v_uid, SQLERRM;
      END;
      PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
    END IF;
  END IF;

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
    'expires_at', v_entry.started_at + interval '45 days',
    'time_limit_days', COALESCE(v_entry.time_limit_days, 45),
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
     OR (v_answer ->> 'bonus_amount')::numeric IS DISTINCT FROM 2500
     OR (v_answer ->> 'time_limit_days')::integer IS DISTINCT FROM 45 THEN
    RAISE EXCEPTION 'bankroll challenge status probe answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 8. Signup bonus door: refuse players caught dumping or receiving dumped chips.
CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_BONUS_FOR_EVERYONE_20261202
  -- BANKROLL_CHALLENGE_ENROLLMENT_20261202
  -- NEW_PLAYERS_ONLY_20261203
  -- OWNER_REVIEW_20261203
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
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
  v_auth_created timestamptz;
  v_existing text;
  v_review text;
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

  SELECT p.id, p.created_at, p.phone, p.phone_verified, p.email_verified, p.referred_by
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT u.created_at INTO v_auth_created FROM auth.users u WHERE u.id = p_user_id;
  v_open := v_auth_created IS NOT NULL
    AND LEAST(v_profile.created_at, v_auth_created) >= v_open_from
    AND GREATEST(v_profile.created_at, v_auth_created) < v_open_to;
  v_kf := v_auth_created IS NOT NULL
    AND v_profile.referred_by = v_kingfish
    AND LEAST(v_profile.created_at, v_auth_created) >= v_kf_from
    AND p_user_id <> v_kingfish;
  IF NOT COALESCE(v_open, false) AND NOT COALESCE(v_kf, false) THEN
    RETURN jsonb_build_object('success', false, 'amount', 0, 'status',
      CASE WHEN v_profile.referred_by IS DISTINCT FROM v_kingfish OR p_user_id = v_kingfish
           THEN 'not_signed_up_under_kingfish' ELSE 'signed_up_before_the_law' END);
  END IF;
  IF v_profile.phone_verified IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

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

  -- Players caught dumping or receiving dumped chips are not eligible for the promo.
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0);
  END IF;

  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;

  SELECT h.id, h.created_at INTO v_human
    FROM smarter_private.sp_real_humans h
   WHERE h.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
  END IF;

  SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
  IF v_review = 'denied' THEN
    RETURN jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
  END IF;
  IF v_review IS DISTINCT FROM 'approved' THEN
    v_existing := public.fn_ca_signup_bonus_existing_player(p_user_id);
    IF v_existing IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'status', 'existing_player', 'reason', v_existing, 'amount', 0);
    END IF;
  END IF;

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
      RETURN jsonb_build_object('success', false, 'status', 'waiting_for_club_join', 'amount', 0);
    END IF;
    IF NOT v_open THEN
      RETURN jsonb_build_object('success', false, 'status', 'not_a_member_yet', 'amount', 0);
    END IF;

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
                    AND smarter_private.bankroll_challenge_earned_credit(l.from_type, l.category)));
    INSERT INTO public.ca_bankroll_challenge_entries
      (user_id, club_id, started_at, time_limit_days, status, ended_reason, ended_detail, ended_at)
    VALUES (p_user_id, v_club, clock_timestamp(), 45,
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
      format('Your 25 Free Signup Chips From The Midway Union Are Ready In %s. Turn Them Into 1,000 Within 45 Days To Claim A 2,500 Chip Bonus.', COALESCE(v_club_name, 'Your Club')),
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
  v_answer := public.fn_ca_signup_bonus(gen_random_uuid());
  IF v_answer ->> 'status' NOT IN ('invalid_user', 'club_unavailable')
     OR (v_answer ->> 'success')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'signup bonus probe: unknown account answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 9. Owner monitoring board: include expires_at and time_limit_days (remains strictly read-only).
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
  ),
  t AS (
    SELECT s.*,
           CASE WHEN s.phone_verified AND s.real_human AND s.award_status IS DISTINCT FROM 'awarded'
                THEN public.fn_ca_signup_bonus_existing_player(s.id) END AS existing_reason,
           CASE WHEN s.phone_verified AND s.real_human AND s.award_status IS DISTINCT FROM 'awarded'
                THEN public.fn_ca_signup_bonus_same_network(s.id) END AS same_network,
           CASE WHEN s.award_status IS DISTINCT FROM 'awarded'
                THEN smarter_private.bankroll_challenge_has_chip_dumping(s.id) ELSE false END AS chip_dumping,
           rv.decision AS review_decision, rv.decided_at AS review_decided_at
      FROM s
      LEFT JOIN public.ca_signup_bonus_reviews rv ON rv.user_id = s.id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', s.id, 'username', s.username, 'signed_up_at', s.created_at,
           'law', CASE WHEN s.open_window THEN 'open_signup' ELSE 'kingfish' END,
           'signed_up_under', s.signed_up_under,
           'club', COALESCE(s.paid_club, s.signup_club),
           'phone_verified', s.phone_verified, 'email_verified', s.email_verified,
           'member', s.member,
           'existing_reason', s.existing_reason,
           'same_network', COALESCE(s.same_network, false),
           'review', CASE WHEN s.review_decision IS NOT NULL
                          THEN jsonb_build_object('decision', s.review_decision, 'decided_at', s.review_decided_at) END,
           'bonus', CASE
             WHEN s.award_status = 'awarded' AND s.signup_award THEN 'paid'
             WHEN s.award_status = 'awarded' THEN 'paid_by_signup_campaign'
             WHEN COALESCE(s.chip_dumping, false) THEN 'chip_dumping_disqualified'
             WHEN NOT s.phone_verified THEN 'phone_not_verified'
             WHEN NOT s.open_window AND NOT s.email_verified THEN 'email_not_verified'
             WHEN NOT s.real_human THEN 'ineligible_account'
             WHEN s.review_decision = 'denied' THEN 'review_denied'
             WHEN s.existing_reason IS NOT NULL AND s.review_decision IS DISTINCT FROM 'approved' THEN 'existing_player'
             WHEN NOT s.member AND COALESCE(s.invite_pending, false) THEN 'waiting_for_club_join'
             WHEN NOT s.member AND NOT s.open_window THEN 'not_a_member_yet'
             WHEN s.award_status = 'failed' THEN 'refused'
             WHEN s.review_decision = 'approved' THEN 'approved_by_owner'
             ELSE 'waiting' END,
           'bonus_amount', CASE WHEN s.award_status = 'awarded' THEN s.award_amount END,
           'bonus_paid_at', CASE WHEN s.award_status = 'awarded' THEN s.awarded_at END,
           'bonus_error', CASE WHEN s.award_status = 'failed' THEN left(s.last_error, 160) END)
         ORDER BY s.created_at DESC), '[]'::jsonb)
    INTO v_signups
    FROM t s;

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
           'user_id', e.user_id, 'username', e.username, 'club', e.club_name,
           'started_at', e.started_at,
           'expires_at', e.started_at + interval '45 days',
           'time_limit_days', COALESCE(e.time_limit_days, 45),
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
    'can_review', (v_uid = v_kingfish
                   OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)),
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

-- 10. Owner/service disqualification RPC for confirmed chip dumping (dumper or receiver).
CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_disqualify_chip_dumping(
  p_user_id uuid,
  p_detail  text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kings    constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_union    constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_uid      uuid := auth.uid();
  v_kingfish uuid;
  v_detail   text := left(COALESCE(NULLIF(btrim(p_detail), ''), 'owner_chip_dumping_disqualification'), 200);
  v_entry    record;
  v_club     uuid;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    IF v_uid IS NULL THEN
      RETURN jsonb_build_object('success', false, 'status', 'not_allowed');
    END IF;
    SELECT c.owner_id INTO v_kingfish FROM public.clubs c WHERE c.id = v_kings;
    IF NOT (
      v_uid = v_kingfish
      OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)
    ) THEN
      RETURN jsonb_build_object('success', false, 'status', 'not_allowed');
    END IF;
  END IF;

  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user');
  END IF;

  SELECT * INTO v_entry
    FROM public.ca_bankroll_challenge_entries
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF FOUND THEN
    IF v_entry.bonus_transaction_id IS NOT NULL THEN
      RETURN jsonb_build_object('success', false, 'status', 'bonus_already_paid');
    END IF;
    UPDATE public.ca_bankroll_challenge_entries
       SET status = 'ended',
           ended_reason = 'chip_dumping',
           ended_detail = v_detail,
           ended_at = clock_timestamp(),
           completed_at = NULL,
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id
       AND bonus_transaction_id IS NULL;
  ELSE
    SELECT cm.club_id INTO v_club
      FROM public.club_members cm
      JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = p_user_id
     ORDER BY cm.joined_at DESC NULLS LAST
     LIMIT 1;
    INSERT INTO public.ca_bankroll_challenge_entries
      (user_id, club_id, started_at, time_limit_days, status, ended_reason, ended_detail, ended_at)
    VALUES
      (p_user_id, COALESCE(v_club, v_kings), clock_timestamp(), 45,
       'ended', 'chip_dumping', v_detail, clock_timestamp())
    ON CONFLICT (user_id) DO UPDATE
      SET status = 'ended',
          ended_reason = 'chip_dumping',
          ended_detail = v_detail,
          ended_at = clock_timestamp(),
          completed_at = NULL,
          updated_at = clock_timestamp()
      WHERE public.ca_bankroll_challenge_entries.bonus_transaction_id IS NULL;
  END IF;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id, 'bankroll_challenge_ended', 'Bankroll Challenge Disqualified',
      'Your 25 To 1K Bankroll Challenge Has Ended Because Chip Dumping Or Receiving Dumped Chips Was Detected. You Are Not Eligible For The Promotion Or Bonus.',
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('reason', 'chip_dumping', 'promotion', 'bankroll_challenge'));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'bankroll challenge chip_dumping notice for % failed: %', p_user_id, SQLERRM;
  END;

  RETURN jsonb_build_object('success', true, 'status', 'disqualified', 'ended_reason', 'chip_dumping');
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_disqualify_chip_dumping(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_disqualify_chip_dumping(uuid, text) TO authenticated, service_role;

-- @probe-for: public.fn_bankroll_challenge_disqualify_chip_dumping
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  v_answer := public.fn_bankroll_challenge_disqualify_chip_dumping(NULL::uuid, 'probe');
  IF (v_answer ->> 'success')::boolean IS NOT FALSE
     OR v_answer ->> 'status' NOT IN ('invalid_user', 'not_allowed') THEN
    RAISE EXCEPTION 'bankroll challenge disqualify probe answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
