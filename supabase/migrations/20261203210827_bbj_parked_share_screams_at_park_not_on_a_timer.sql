SET LOCAL lock_timeout = '4s';
/* Incident 8839f006, CLAUDE.md 10.12. The 15-minute re-drive added earlier
   today (ca-bbj-unclaimed-redrive-15m / fn_bbj_redrive_unclaimed_shares) was
   compensation: with the Lightning club resolution fixed at the source, the
   only share that still parks is one whose recipient holds no member record in
   the club the hand was played through. A timer cannot create that record, so
   retrying on a schedule pays nothing and only hides the debt. Removed.
   Instead the park itself raises a financial alert in the same transaction:
   a REAL player's parked share is a warning (pushed once); a cert/horse
   payee's is info (tracked, never paged), the established containment for
   horse prize failures. An owed share is still redeemed exactly once by the
   payout's own replay path through bbj_credit_one_recipient. */
SELECT cron.unschedule('ca-bbj-unclaimed-redrive-15m')
 WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname='ca-bbj-unclaimed-redrive-15m');
DROP FUNCTION IF EXISTS public.fn_bbj_redrive_unclaimed_shares();
UPDATE public.ca_money_rpc_registry SET status='retired',
  notes='Retired same day (CLAUDE.md 10.12, band-aid gate): a timer cannot create the missing membership; the park now alerts at source. Incident 8839f006.'
 WHERE proname='fn_bbj_redrive_unclaimed_shares';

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
      -- The owed share is announced where it is created, not found later by a timer.
      INSERT INTO public.financial_alerts (severity, source, message, context)
      VALUES (CASE WHEN public.fn_ca_is_cert_account(p_user_id) THEN 'info' ELSE 'warning' END,
        'bbj_share_parked',
        format('Bad Beat Jackpot share %s owed to %s is parked: no member record in the club the hand was played through. Funds are back in the jackpot bank; the payout replay redeems it once a receiving club exists.', p_amount, p_user_id),
        jsonb_build_object('payout_id', p_payout_id, 'table_id', p_table_id, 'user_id', p_user_id,
                           'amount', p_amount, 'pool_id', v_park_pool));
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

CREATE OR REPLACE FUNCTION public.fn_ca_guard_watchlist()
 RETURNS text[]
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT ARRAY(
    SELECT DISTINCT x FROM unnest(ARRAY[
      'fn_ca_raise_drift_incident','fn_ca_incident_notify','fn_ca_incident_action',
      'fn_ca_incident_escalation_tick','fn_ca_incident_recipient_ids',
      'fn_ca_quick_reconcile','fn_ca_supply_snapshot','fn_ca_diamond_snapshot',
      'fn_ca_suspense_regression_check','fn_ca_settlement_correctness_check',
      'fn_ca_autoledger','fn_ca_autoledger_delete','fn_ca_chip_ledger_enrich',
      'fn_ca_journal_append_only','fn_ca_is_midway_scope',
      'fn_ca_negative_balance_watch','fn_ca_mint_velocity_watch',
      'fn_ca_cron_failure_watch','fn_ca_burnin_gate_tick','fn_ca_midway_burnin_gate',
      'fn_ca_epoch3_preflight','fn_ca_execute_epoch3_reset',
      'fn_club_members_ledger_writer','fn_ca_financial_alert_to_incident',
      'fn_ca_settlement_transition_guard','fn_ca_guard_defs_watch',
      'fn_ca_post_correction','fn_ca_repair_write_failure',
      -- The Diamond money doors (2026-09-12).
      'fn_poker_diamond_reserve','fn_poker_diamond_release',
      'fn_poker_diamond_cashout','fn_poker_diamond_settle_cash_hand',
      'fn_poker_diamond_buyin','fn_poker_diamond_top_up',
      'fn_poker_diamond_seat_keeps_custody','fn_poker_diamond_plain_cash_table',
      -- The unit rules (2026-09-12).
      'fn_ca_unit_floor_cents','fn_ca_tournament_unit_cents',
      'fn_ca_prize_ladder','fn_ca_recovery_fee_cents',
      -- The seat guards that know a tournament seat (2026-09-13).
      'fn_poker_guard_chip_seat','fn_poker_bind_diamond_seat',
      'fn_poker_diamond_entry_custody_is_the_entry',
      -- The Diamond tournament money doors (Phase 8, 2026-09-14): an entry
      -- into custody, an add to it, its refund, its unregistration and
      -- cancellation, the drain, the prize, the fee, the close, the shadow.
      'fn_poker_diamond_tournament_charge','fn_poker_diamond_tournament_custody_add',
      'fn_poker_diamond_tournament_refund','fn_poker_diamond_tournament_unregister',
      'fn_poker_diamond_tournament_cancel','fn_poker_diamond_tournament_drain',
      'fn_poker_diamond_tournament_pay','fn_poker_diamond_tournament_settle_fee',
      'fn_poker_diamond_tournament_close_custody','fn_poker_diamond_tournament_open_shadow',
      -- The two guards Phase 8 taught new names, and the two chip readers it
      -- routes by asset. The wallet guard is the one thing between a browser
      -- and profiles.diamonds.
      'fn_guard_profile_privileged_columns','fn_poker_guard_arena_structure',
      'fn_ca_escrow_can_pay','fn_ca_tournament_escrow',
      -- The Diamond satellite seat door (Phase 9, 2026-09-21): a satellite
      -- seat moved custody to custody, out of one prize bank into an entry.
      'fn_poker_diamond_tournament_seat_transfer',
      -- A balance never moves without its ledger row (2026-10-01): the tally,
      -- its two sides, the account key and the commit-time check.
      'fn_ca_ledger_tally_add','fn_ca_ledger_tally_key','fn_ca_felt_counts_table',
      'fn_ca_tally_balance_move','fn_ca_tally_ledger_leg','fn_ca_balance_has_its_ledger_row',
      -- Every chip store balances with its ledger row (2026-10-02): the store
      -- side of the tally, its pair helper and the Diamond-event scope.
      'fn_ca_tally_store_move','fn_ca_tally_pair','fn_ca_tournament_counts',
      -- The BBJ ledger doors (incident 8839f006, 2026-12-03): the append-only
      -- guard, the recipient credit that decides before it claims and alerts
      -- when it parks, and its Lightning-aware club resolver.
      'fn_bbj_ledger_delete_guard','bbj_credit_one_recipient','fn_bbj_recipient_club',
      -- And the list itself.
      'fn_ca_guard_watchlist'
    ]) x)
$function$;

DELETE FROM public.ca_guard_defs WHERE proname='fn_bbj_redrive_unclaimed_shares';
INSERT INTO public.ca_guard_defs (proname, def_hash, updated_at, declared_ref, declared_at)
SELECT p.proname, md5(string_agg(pg_get_functiondef(p.oid), '|' ORDER BY p.oid)), now(),
       'migration bbj_parked_share_screams_at_park_not_on_a_timer (incident 8839f006)', now()
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.proname IN ('bbj_credit_one_recipient','fn_ca_guard_watchlist')
 GROUP BY p.proname
ON CONFLICT (proname) DO UPDATE SET def_hash=EXCLUDED.def_hash, updated_at=EXCLUDED.updated_at,
  declared_ref=EXCLUDED.declared_ref, declared_at=EXCLUDED.declared_at;