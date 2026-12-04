SET LOCAL lock_timeout = '4s';
/* Incident 8839f006: BBJ recipient club resolution learns Lightning.
   Rake attribution -> canonical fn_cash_earning_club (Lightning anchor chairs)
   -> buy-in receipt at the table -> membership check. Ambiguity = NULL (share parks). */
CREATE OR REPLACE FUNCTION public.fn_bbj_recipient_club(p_payout_id uuid, p_table_id uuid, p_user_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_club uuid; v_hand uuid; v_created timestamptz; v_tclub uuid; v_union uuid;
BEGIN
  IF NOT (current_user IN ('postgres','supabase_admin') OR COALESCE(auth.role(),'')='service_role') THEN
    RAISE EXCEPTION 'fn_bbj_recipient_club is service only' USING ERRCODE='42501';
  END IF;
  SELECT bp.hand_id, bp.created_at INTO v_hand, v_created
    FROM public.bbj_payouts bp WHERE bp.id=p_payout_id AND bp.table_id=p_table_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_hand IS NOT NULL THEN
    SELECT ra.club_id INTO v_club FROM public.rake_attributions ra
     WHERE ra.hand_id=v_hand AND ra.player_id=p_user_id AND ra.club_id IS NOT NULL
     ORDER BY ra.created_at DESC, ra.id DESC LIMIT 1;
  END IF;
  IF v_club IS NULL AND v_hand IS NOT NULL THEN
    SELECT t.club_id, t.union_id INTO v_tclub, v_union FROM public.tables t WHERE t.id=p_table_id;
    IF v_tclub IS NOT NULL THEN
      BEGIN
        v_club := public.fn_cash_earning_club(v_hand, p_table_id, p_user_id, v_tclub, v_union);
      EXCEPTION WHEN OTHERS THEN
        v_club := NULL;
      END;
    END IF;
  END IF;
  IF v_club IS NULL THEN
    SELECT x.funding_club_id INTO v_club FROM public.cash_participant_funding_receipts x
     WHERE x.operation_kind='buyin' AND x.table_id=p_table_id
       AND x.account_entity_id=p_user_id AND x.funding_club_id IS NOT NULL
       AND x.seat_joined_at<=v_created
     ORDER BY x.seat_joined_at DESC, x.recorded_at DESC, x.id DESC LIMIT 1;
  END IF;
  IF v_club IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.club_members cm
                                         WHERE cm.user_id=p_user_id AND cm.club_id=v_club) THEN
    v_club := NULL;
  END IF;
  RETURN v_club;
END $function$;
REVOKE ALL ON FUNCTION public.fn_bbj_recipient_club(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_bbj_recipient_club(uuid,uuid,uuid) TO service_role;
INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
VALUES ('fn_bbj_recipient_club','approved','Read-only BBJ recipient club resolver (rake attribution, canonical fn_cash_earning_club incl. Lightning anchors, table buy-in receipt, membership). Incident 8839f006.')
ON CONFLICT (proname) DO UPDATE SET status=EXCLUDED.status, notes=EXCLUDED.notes;