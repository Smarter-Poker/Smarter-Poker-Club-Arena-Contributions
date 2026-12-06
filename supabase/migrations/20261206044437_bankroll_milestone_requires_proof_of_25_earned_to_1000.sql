-- Require the 25-chip signup receipt and 1,000 earned balance before paying the 2,500 bonus.
-- @live-proof: to_regprocedure('smarter_private.bankroll_challenge_proven_balance(uuid,uuid,uuid)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.ca_bankroll_challenge_entries'::regclass AND conname='bankroll_challenge_completed_evidence' AND convalidated) AND position('qualification_unverified' IN pg_get_functiondef('public.fn_ca_bankroll_challenge_pay_bonus(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated','public.fn_ca_bankroll_challenge_pay_bonus(uuid)'::regprocedure,'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- Uses the existing once-per-player challenge and its existing payout operation.
-- Preserve the approved sources of table winnings, prizes, rakeback and earned diamonds.
ALTER TABLE public.ca_bankroll_challenge_entries ADD COLUMN IF NOT EXISTS qualifying_ledger_id uuid;

CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_earned_credit(p_from text, p_category text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $earned$
  SELECT COALESCE(p_from || ':' || p_category = ANY(ARRAY[
    'table_stack:table_cashout', 'table_stack:player_funding', 'table_stack:bbj_payout',
    'prize_liability:tournament_prize', 'prize_liability:bounty', 'prize_liability:refund',
    'union_wallet:wheel_prize', 'union_wallet:plinko_prize', 'union_wallet:crossing_prize',
    'union_wallet:mines_prize', 'union_wallet:crash_prize', 'leaderboard_round:leaderboard_payout',
    'agent_wallet:rakeback', 'club_treasury:rakeback']), false)
$earned$;
REVOKE ALL ON FUNCTION smarter_private.bankroll_challenge_earned_credit(text,text) FROM PUBLIC, anon, authenticated;

-- Replay only this player's journal, bounded by the starter and the finishing credit.
-- A clean start must have a real 0-to-25 receipt. Credits funded from elsewhere
-- disqualify the player. All debits count, including chips committed to play.
CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_proven_balance(p_user uuid, p_club uuid, p_finish uuid)
RETURNS numeric LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $balance$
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
      AND smarter_private.bankroll_challenge_earned_credit(finish.from_type, finish.category)
    WHERE award.user_id = p_user AND award.club_id = p_club
      AND award.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
      AND award.status = 'awarded' AND award.amount = 25
      AND tx.club_id = p_club AND tx.to_user_id = p_user AND tx.amount = 25
      AND tx.transaction_type = 'promo_disbursement'
      AND tx.metadata ->> 'op_id' = award.op_id::text
      AND NOT COALESCE(tx.is_reversed, false) AND NOT COALESCE(tx.clawed_back, false)
      -- A zero ordinary wallet can still have a funded seat or tournament
      -- entry. Its later return did not come from these 25 signup chips.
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
REVOKE ALL ON FUNCTION smarter_private.bankroll_challenge_proven_balance(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- BANKROLL_CHALLENGE_LEDGER_20261202
  -- An inflow is judged for its recipient; an outflow from a wallet for its sender.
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
    ELSIF NEW.to_type = 'promo_wallet' OR NOT smarter_private.bankroll_challenge_earned_credit(NEW.from_type, NEW.category) THEN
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

        -- A few wallet writers append the journal before updating the balance.
        -- Reconcile both orders against the posted journal when near the target.
        IF GREATEST(v_post, v_balance + NEW.amount) >= v_entry.target_amount THEN
          v_proven := smarter_private.bankroll_challenge_proven_balance(v_user, v_entry.club_id, NEW.id);
        END IF;
        IF v_proven >= v_entry.target_amount THEN
          -- Mark completed inside the single-row entry; the 2,500 bonus is
          -- disbursed off the chip_ledger trigger path by
          -- public.fn_ca_bankroll_challenge_pay_bonus so no hand-path write
          -- can ever take a shared union_wallets/clubs lock.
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

  -- Recheck the posted starter and qualifying movement under the locked entry.
  -- Later play cannot take away a legitimately completed challenge.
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

-- On a retry these constraints may already exist. Existing completed entries
-- must be reconciled explicitly if any appear before the deployment window.
DO $checks$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.ca_bankroll_challenge_entries'::regclass AND conname='bankroll_challenge_fixed_terms') THEN
    ALTER TABLE public.ca_bankroll_challenge_entries ADD CONSTRAINT bankroll_challenge_fixed_terms
      CHECK (start_amount = 25 AND target_amount = 1000 AND bonus_amount = 2500) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.ca_bankroll_challenge_entries'::regclass AND conname='bankroll_challenge_completed_evidence') THEN
    ALTER TABLE public.ca_bankroll_challenge_entries ADD CONSTRAINT bankroll_challenge_completed_evidence
      CHECK (status <> 'completed' OR
             (qualifying_ledger_id IS NOT NULL AND completed_at IS NOT NULL AND peak_balance >= target_amount)) NOT VALID;
  END IF;
END
$checks$;
ALTER TABLE public.ca_bankroll_challenge_entries VALIDATE CONSTRAINT bankroll_challenge_fixed_terms;
ALTER TABLE public.ca_bankroll_challenge_entries VALIDATE CONSTRAINT bankroll_challenge_completed_evidence;


COMMIT;
