-- Behavioural proof for 20261207192637 in the schema-only copy. An advertiser cancels a paid
-- advert and platform staff reject another, each with their own JWT through the
-- function the browser calls. Everything rolls back: the pass is the final error.
DO $verify$
DECLARE
  u1 uuid := gen_random_uuid(); u2 uuid := gen_random_uuid(); adv uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid(); r jsonb; b integer; n integer; refused boolean := false;
BEGIN
  SET LOCAL session_replication_role = replica; -- fixtures only
  INSERT INTO auth.users (id, email) VALUES (u1, 'verify-one@players.example'), (u2, 'verify-two@players.example');
  INSERT INTO public.profiles (id, username, diamonds, diamond_balance, role)
  VALUES (u1, 'verifyone', 0, 0, NULL), (u2, 'verifytwo', 0, 0, 'admin');
  INSERT INTO public.ad_rate_card (slot, diamonds_per_day, creative_width, creative_height, label)
  VALUES ('lobby_strip', 50, 100, 100, 'Verify') ON CONFLICT (slot) DO NOTHING;
  INSERT INTO public.ad_advertiser (id, kind, name, owner_user_id, self_serve) VALUES (adv, 'sponsor', 'Verify', u1, true);
  INSERT INTO public.ad_campaign (id, advertiser_id, name, slot, starts_at, ends_at, days, image_url, target_url, headline, diamonds_charged, submitted_by)
  SELECT c, adv, 'Verify', 'lobby_strip', now(), now() + interval '1 day', 1, '/a.png', '/a', 'Verify', d, u1
    FROM (VALUES (c1, 50), (c2, 70)) v(c, d);
  INSERT INTO public.diamond_transactions (user_id, amount, transaction_type, type, balance_after, reference_id, issuance_class, counterparty)
  VALUES (u1, -50, 'ad_purchase', 'ad_purchase', 70, 'adcamp:' || c1, 'spend', 'revenue:ad_purchase'),
         (u1, -70, 'ad_purchase', 'ad_purchase', 0, 'adcamp:' || c2, 'spend', 'revenue:ad_purchase');
  INSERT INTO public.ca_emergency_stops (path, stopped) VALUES ('positive_issuance', false) ON CONFLICT (path) DO NOTHING;
  SET LOCAL session_replication_role = origin;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u2, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', u2::text, true);
  r := public.fn_club_ad_cancel(c1);
  IF (r->>'ok')::boolean THEN RAISE EXCEPTION 'VERIFY FAILED somebody else cancelled the advert: %', r; END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u1, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', u1::text, true);
  r := public.fn_ad_campaign_review(c2, 'reject', 'no');
  IF (r->>'ok')::boolean THEN RAISE EXCEPTION 'VERIFY FAILED an advertiser reviewed an advert: %', r; END IF;
  r := public.fn_club_ad_cancel(c1);
  SELECT diamonds INTO b FROM public.profiles WHERE id = u1;
  IF b <> 50 THEN RAISE EXCEPTION 'VERIFY FAILED cancel: balance %, answer %', b, r; END IF;
  r := public.fn_club_ad_cancel(c1);
  SELECT diamonds INTO b FROM public.profiles WHERE id = u1;
  IF b <> 50 THEN RAISE EXCEPTION 'VERIFY FAILED a second cancel moved the balance to %', b; END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', u2, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', u2::text, true);
  r := public.fn_ad_campaign_review(c2, 'reject', 'no');
  SELECT diamonds INTO b FROM public.profiles WHERE id = u1;
  IF b <> 120 THEN RAISE EXCEPTION 'VERIFY FAILED reject: balance %, answer %', b, r; END IF;
  r := public.fn_ad_campaign_review(c2, 'reject', 'no');
  SELECT diamonds INTO b FROM public.profiles WHERE id = u1;
  SELECT count(*) INTO n FROM public.diamond_transactions WHERE user_id = u1 AND amount > 0;
  IF b <> 120 OR n <> 2 THEN RAISE EXCEPTION 'VERIFY FAILED a second reject: balance %, credits %', b, n; END IF;

  BEGIN
    UPDATE public.profiles SET diamonds = 999999, diamond_balance = 999999 WHERE id = u2;
  EXCEPTION WHEN insufficient_privilege THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'VERIFY FAILED a player session wrote its own balance'; END IF;

  RAISE EXCEPTION 'VERIFY PASSED a cancelled advert returned 50 once, a rejected one returned 70 once, a direct write was refused';
END $verify$;
