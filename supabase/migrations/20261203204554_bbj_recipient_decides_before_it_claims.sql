SET LOCAL lock_timeout = '4s';
/* Incident 8839f006: the recipient row used to be written as a scratch claim
   before the club was known, then removed when the share parked. Now the
   decision comes first; the append-only row is written only when a credit is
   certain; a park writes no claim at all. The pool row lock serializes all
   transitions; a concurrent claim raises instead of paying twice. */
CREATE OR REPLACE FUNCTION public.bbj_credit_one_recipient(p_payout_id uuid, p_table_id uuid, p_user_id uuid, p_amount numeric, p_seated boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_claimed integer; v_club uuid; v_after numeric; v_key text; v_park_pool uuid; v_kind text; v_parked numeric; v_paid_at timestamptz;
  v_on_felt boolean := false; v_profit_hand uuid;
BEGIN
  IF NOT (current_user IN ('postgres', 'supabase_admin') OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'bbj_credit_one_recipient is service only' USING ERRCODE = '42501';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN false;
  END IF;

  v_profit_hand:=public.fn_ca_promo_profit_prepare_bbj(p_payout_id,p_table_id);
  SELECT bp.pool_id, bp.kind INTO v_park_pool, v_kind
    FROM public.bbj_payouts bp WHERE bp.id=p_payout_id AND bp.table_id=p_table_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'jackpot payout/table identity mismatch'; END IF;
  PERFORM 1 FROM public.bbj_pools WHERE id=v_park_pool FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'jackpot funding pool missing'; END IF;
  SELECT u.amount,u.paid_at INTO v_parked,v_paid_at
    FROM public.bbj_unclaimed_shares u
   WHERE u.payout_id=p_payout_id AND u.user_id=p_user_id FOR UPDATE;
  IF v_parked IS NOT NULL AND v_parked <> p_amount THEN
    RAISE EXCEPTION 'parked jackpot amount cannot change on replay';
  END IF;
  IF v_paid_at IS NOT NULL THEN RETURN false; END IF;

  -- DECIDE FIRST, CLAIM SECOND. Under the pool lock an existing row = already credited.
  IF EXISTS (SELECT 1 FROM public.bbj_payout_recipients r
              WHERE r.payout_id=p_payout_id AND r.user_id=p_user_id) THEN
    RETURN false;
  END IF;

  IF p_seated THEN
    IF v_profit_hand IS NULL THEN
    UPDATE table_seats
       SET stack = COALESCE(stack, 0) + p_amount
     WHERE table_id = p_table_id AND user_id = p_user_id AND left_at IS NULL RETURNING club_id INTO v_club;
    ELSE
      WITH locked AS MATERIALIZED (
       SELECT s.ctid FROM public.table_seats s
       WHERE s.table_id=p_table_id AND s.user_id=p_user_id AND s.left_at IS NULL
        AND public.fn_ca_promo_profit_try_member(COALESCE(s.club_id,
         (SELECT x.funding_club_id FROM public.cash_participant_funding_receipts x
          WHERE x.operation_kind='buyin' AND x.table_id=p_table_id AND x.account_entity_id=p_user_id
           AND x.seat_joined_at<=now() ORDER BY x.seat_joined_at DESC,x.recorded_at DESC,x.id DESC LIMIT 1)),p_user_id)
       FOR UPDATE OF s NOWAIT
      ) UPDATE public.table_seats s SET stack=COALESCE(s.stack,0)+p_amount
       FROM locked l WHERE s.ctid=l.ctid RETURNING s.club_id INTO v_club;
    END IF;
    GET DIAGNOSTICS v_claimed = ROW_COUNT;
    IF v_claimed > 1 THEN RAISE EXCEPTION 'multiple active seats for jackpot recipient'; END IF;
    IF v_claimed = 1 THEN
      v_on_felt := true;
      INSERT INTO public.bbj_payout_recipients (payout_id, user_id, amount)
      VALUES (p_payout_id, p_user_id, p_amount) ON CONFLICT (payout_id, user_id) DO NOTHING;
      GET DIAGNOSTICS v_claimed = ROW_COUNT;
      IF v_claimed = 0 THEN RAISE EXCEPTION 'jackpot recipient claimed concurrently despite the pool lock'; END IF;
    END IF;
  END IF;

  IF NOT v_on_felt THEN
  v_key := 'bbj:' || p_payout_id::text || ':' || p_user_id::text;
  IF EXISTS (SELECT 1 FROM public.wallet_credit_idempotency w WHERE w.key = v_key) THEN
    RETURN false;
  END IF;
  v_club := public.fn_bbj_recipient_club(p_payout_id, p_table_id, p_user_id);

  IF v_club IS NULL THEN
    INSERT INTO public.bbj_unclaimed_shares (payout_id,pool_id,table_id,user_id,amount,reason)
    VALUES (p_payout_id,v_park_pool,p_table_id,p_user_id,p_amount,
      'no member record in the club the hand was played through; share returned once to its funding bank and remains owed')
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_claimed = ROW_COUNT;
    IF v_claimed = 1 THEN
      PERFORM public.fn_ca_declare_ledger('bbj_payout','table_stack',p_table_id,NULL,
        'bbj_park:' || v_key,NULL);
      UPDATE public.bbj_pools
         SET main_balance=main_balance + CASE WHEN v_kind='mini' THEN 0 ELSE p_amount END,
             backup_balance=backup_balance + CASE WHEN v_kind='mini' THEN p_amount ELSE 0 END,
             total_paid_out=total_paid_out-p_amount, updated_at=now()
       WHERE id=v_park_pool;
      PERFORM set_config('app.ledger_category','',true);
      PERFORM set_config('app.ledger_counterparty','',true);
      PERFORM set_config('app.ledger_counterparty_entity','',true);
      PERFORM set_config('app.ledger_idempotency_key','',true);
    END IF;
    RAISE WARNING 'bbj_credit_one_recipient: parked % for % (no club wallet resolves at table %); the rest of the payout stands',
      p_amount, p_user_id, p_table_id;
    RETURN false;
  END IF;

  INSERT INTO public.wallet_credit_idempotency (key, user_id, amount)
  VALUES (v_key, p_user_id, p_amount)
  ON CONFLICT (key) DO NOTHING;
  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  IF v_claimed = 0 THEN
    RETURN false;
  END IF;
  INSERT INTO public.bbj_payout_recipients (payout_id, user_id, amount)
  VALUES (p_payout_id, p_user_id, p_amount) ON CONFLICT (payout_id, user_id) DO NOTHING;
  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  IF v_claimed = 0 THEN RAISE EXCEPTION 'jackpot recipient claimed concurrently despite the pool lock'; END IF;

  PERFORM public.fn_ensure_club_wallet(p_user_id, v_club);
  PERFORM public.fn_ca_declare_ledger('bbj_payout', 'table_stack', p_table_id, NULL, v_key, NULL);
  IF v_profit_hand IS NULL THEN
  UPDATE public.club_members
     SET chip_balance = COALESCE(chip_balance, 0) + p_amount, updated_at = now()
   WHERE user_id = p_user_id AND club_id = v_club
   RETURNING chip_balance INTO v_after;
  ELSE
    WITH locked AS MATERIALIZED (
     SELECT cm.ctid FROM public.club_members cm WHERE cm.user_id=p_user_id AND cm.club_id=v_club
      AND public.fn_ca_promo_profit_try_member(v_club,p_user_id) FOR UPDATE OF cm NOWAIT
    ) UPDATE public.club_members cm SET chip_balance=COALESCE(cm.chip_balance,0)+p_amount,updated_at=now()
     FROM locked l WHERE cm.ctid=l.ctid RETURNING cm.chip_balance INTO v_after;
  END IF;
  PERFORM set_config('app.ledger_category', '', true);
  PERFORM set_config('app.ledger_counterparty', '', true);
  PERFORM set_config('app.ledger_counterparty_entity', '', true);
  PERFORM set_config('app.ledger_idempotency_key', '', true);
  IF v_after IS NULL THEN
    RAISE EXCEPTION 'bbj_credit_one_recipient: the club wallet for % in % did not take the credit', p_user_id, v_club;
  END IF;
  INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after, table_id)
  VALUES (v_club, NULL, p_user_id, p_amount, 'bbj_payout',
          'Bad Beat Jackpot share paid to your club wallet (you had left the table)', v_after, p_table_id);
  END IF;

  IF v_parked IS NOT NULL THEN
    PERFORM public.fn_ca_declare_ledger('bbj_payout','table_stack',p_table_id,NULL,
      'bbj_redeem:' || p_payout_id::text || ':' || p_user_id::text,NULL);
    UPDATE public.bbj_pools
       SET main_balance=main_balance - CASE WHEN v_kind='mini' THEN 0 ELSE p_amount END,
           backup_balance=backup_balance - CASE WHEN v_kind='mini' THEN p_amount ELSE 0 END,
           total_paid_out=total_paid_out+p_amount, updated_at=now()
     WHERE id=v_park_pool
       AND CASE WHEN v_kind='mini' THEN backup_balance ELSE main_balance END >= p_amount;
    IF NOT FOUND THEN RAISE EXCEPTION 'parked jackpot share lacks its original funding'; END IF;
    PERFORM set_config('app.ledger_category','',true);
    PERFORM set_config('app.ledger_counterparty','',true);
    PERFORM set_config('app.ledger_counterparty_entity','',true);
    PERFORM set_config('app.ledger_idempotency_key','',true);
    UPDATE public.bbj_unclaimed_shares SET paid_at=now(),
      paid_note=CASE WHEN v_on_felt THEN 'credited to table seat; funding reclaimed once'
                    ELSE 'credited to club wallet; funding reclaimed once' END
     WHERE payout_id=p_payout_id AND user_id=p_user_id;
  END IF;

  IF v_club IS NULL THEN
    v_club := public.fn_bbj_recipient_club(p_payout_id, p_table_id, p_user_id);
  END IF;
  IF v_club IS NULL THEN RAISE EXCEPTION 'Paid jackpot reporting requires its receiving club'; END IF;
  PERFORM public.fn_ca_promo_profit_realize_bbj(p_payout_id,p_table_id,p_user_id,p_amount,v_club,v_on_felt);
  INSERT INTO public.bbj_recipient_reporting_owners(payout_id,user_id,club_id,game_variant,source)
  SELECT b.id,p_user_id,v_club,lower(coalesce(b.metadata->>'variant',h.game_variant,t.game_variant,t.game_type)),
    CASE WHEN v_on_felt THEN 'committed_seat_credit' ELSE 'committed_wallet_credit' END
  FROM public.bbj_payouts b LEFT JOIN public.hand_history h ON h.id=b.hand_id
  LEFT JOIN public.tables t ON t.id=p_table_id WHERE b.id=p_payout_id;
  PERFORM public.fn_publish_member_record_user(p_user_id);
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.bbj_credit_one_recipient(uuid,uuid,uuid,numeric,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bbj_credit_one_recipient(uuid,uuid,uuid,numeric,boolean) TO service_role;