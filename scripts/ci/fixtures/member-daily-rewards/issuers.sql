-- Isolated Seams For The Canonical Issuer, Including Its Ordinary VIP Multiplier.
CREATE FUNCTION public.award_diamonds_v2(p_user_id uuid,p_action_key text,p_reference_id text,p_target_id text,p_metadata jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_metadata jsonb; v_requested int; v_multiplier numeric;
BEGIN
    v_metadata     := COALESCE(p_metadata, '{}'::jsonb);
    SELECT diamonds INTO v_requested FROM public.diamond_reward_catalog WHERE action_key=p_action_key;
    SELECT diamond_multiplier INTO v_multiplier FROM public.profiles WHERE id=p_user_id FOR UPDATE;
        v_requested := GREATEST(ROUND(v_requested * v_multiplier)::int, 1);
    IF EXISTS(SELECT FROM public.ca_payout_freeze WHERE scope='diamond_issuance' AND cleared_at IS NULL) THEN
     RETURN jsonb_build_object('success',false,'reason','diamond_issuance_frozen');
    END IF;
    UPDATE public.profiles SET diamonds=diamonds+v_requested WHERE id=p_user_id;
    INSERT INTO public.diamond_transactions(user_id,amount,reference_id,transaction_type) VALUES(p_user_id,v_requested,p_reference_id,p_action_key);
    RETURN jsonb_build_object('success',true,'awarded',v_requested);
END $$;
CREATE FUNCTION public.fn_ca_daily_bonus_eligibility(p_user_id uuid) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS(SELECT FROM public.profiles WHERE id=p_user_id) THEN RETURN 'no_profile'; END IF;
  RETURN 'ok';
END $$;
CREATE FUNCTION public.claim_daily_challenges(p_user_id uuid,p_challenge_row_ids uuid[],p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_uid uuid:=auth.uid(); v_result jsonb;
BEGIN
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'A claim request id is required'; END IF;
  v_result := public.claim_daily_challenges_serialized_body(p_user_id,p_challenge_row_ids,p_request_id);
  RETURN v_result;
END $$;
