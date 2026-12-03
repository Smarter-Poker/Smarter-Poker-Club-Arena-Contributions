-- 20261203060615_dss_pays_its_22_horses_the_seventy_percent_back_pay.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- AUTHORITY. The owner's rule is that a horse holds a flat 70% player
-- rakeback. 20261202231328 (merged 2026-12-03 04:10 UTC) fixed the line that
-- let a horse's member row fall back to the volume ladder, so hands earned from
-- 2026-12-03 04:12 UTC on pay 70%. The owner then ordered the back pay for the
-- closed weeks in his own words, "PAY THEM" (2026-12-02 23:51 America/Chicago,
-- 2026-12-03 05:51 UTC), in answer to the question naming the 22 Deep Stack
-- Society horses and the 31,781.41 they were short for the weeks of Nov 2 to
-- Nov 23. Settled under CLAUDE.md 10.9 as well.
--
-- WHAT IS OWED (read from rows, 2026-12-03 06:00 UTC). For the four closed and
-- paid weeks starting 2026-11-02, 11-09, 11-16 and 11-23, 22 horses in Deep
-- Stack Society (club 2a1132b9) were paid by the weekly round from the club
-- bank at ladder rates of 5% to 20% instead of 70%. Per paid payout row the
-- shortfall is round(user_rake_contribution * 0.70, 2) - payout_amount; summed
-- per horse over the four weeks it is the list in c_cases below, 88 rows,
-- 31,781.45 in all. The owner's figure, 31,781.41, came from the unrounded
-- weekly calculation; the 0.04 is cent rounding per row, and the per-row
-- figure is what each horse was actually short. Three other horses were short
-- 0.94 together in the week of Nov 2 only; they were not in the order and are
-- not paid here.
--
-- THE TREATMENT. One credit per horse from the Deep Stack Society club bank,
-- the same payer the weekly round used, into the horse's Deep Stack Society
-- player wallet (its home club, checked), journaled as a settlement with the
-- club bank as counterparty (the rakeback category belongs to the weekly
-- accounting round alone, and the member journal refuses it anywhere else),
-- through the credit door fn_credit_and_log under one key per horse. Each credit carries a settled ca_manual_adjustments row and
-- the whole settlement one resolved financial_alerts row. No payout row,
-- period or earlier ledger entry is rewritten: the paid weeks stay as they
-- were paid, and this is the difference.
--
-- NO ONE IS PAID TWICE. The block refuses if any of its keys or adjustments
-- exist, if any horse's four-week shortfall no longer reads as listed, or if
-- any rakeback, settlement or adjustment credit other than a weekly round
-- payout reached one of these horses after the order.
--
-- THIS WEEK (Nov 30 to Dec 7) is not paid here: its rate for the hands before
-- the fix is the volume ladder, which reads the whole week's rake, so the
-- shortfall is not final until the Monday 2026-12-07 payout.
--
-- Probe (rolled back): SET LOCAL ca.horse_seventy_backpay_probe = 'on'; then
-- the DO block in one call.
--
-- @already-made-whole-guard: refuses if any rakeback, settlement or adjustment credit other than a weekly round payout reached any of the 22 horses after the owner's order at 2026-12-03 05:51 UTC.
-- @rehearsal-schema-only-exempt: pays 22 live horses from live weekly rakeback rows and a live club bank; a schema-only restore holds none of those rows, so the population check refuses by design.
-- @live-proof: (SELECT count(*) FROM public.ca_manual_adjustments WHERE decision_note = 'migration 20261203060615_dss_pays_its_22_horses_the_seventy_percent_back_pay' AND status = 'settled') = 22 AND (SELECT sum(amount) FROM public.ca_manual_adjustments WHERE decision_note = 'migration 20261203060615_dss_pays_its_22_horses_the_seventy_percent_back_pay' AND status = 'settled') = 31781.45 AND (SELECT count(*) FROM public.ca_manual_adjustments a JOIN public.chip_ledger l ON l.idempotency_key = 'horse_seventy_backpay:20261102-20261123:' || a.target_id::text WHERE a.decision_note = 'migration 20261203060615_dss_pays_its_22_horses_the_seventy_percent_back_pay' AND l.amount = a.amount AND l.category = 'settlement' AND l.from_type = 'club_treasury' AND l.from_entity_id = '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3' AND l.to_type = 'player_wallet' AND l.to_entity_id = a.target_id) = 22

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $settle$
DECLARE
  c_mig    constant text := '20261203060615_dss_pays_its_22_horses_the_seventy_percent_back_pay';
  c_actor  constant uuid := '2d1cd6c3-5700-4af9-a271-d4863fdab20d';
  c_club   constant uuid := '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';
  c_order  constant timestamptz := '2026-12-03 05:51:00+00';
  c_weeks  constant date[] := ARRAY['2026-11-02','2026-11-09','2026-11-16','2026-11-23']::date[];
  c_total  constant numeric := 31781.45;
  c_desc   constant text := 'Rakeback Back Pay At The Horse 70% Rate, Weeks Of Nov 2 Through Nov 23';
  c_cases  constant jsonb := '[
    ["b1dd1863-7dab-47b5-b35e-548f951a7619", 258.60],
    ["8ac71583-0d59-47af-899e-b4cea19e1fc6", 265.89],
    ["fc82ea80-c4cd-48d8-b8c5-43c01e38140c", 305.58],
    ["7e4ba828-ba3c-43ca-a9f7-8a697be64c15", 407.92],
    ["92ecbaed-bdec-49ae-96db-90e3d61a8f7b", 414.92],
    ["890b3040-18ae-4cdf-a7c8-c2df3336765b", 553.84],
    ["61e51804-44c0-466d-a5d8-e9e5316f9f8c", 597.24],
    ["8c3ac914-6aae-4937-b438-ba1def687aef", 714.43],
    ["036f0b55-c601-4d09-982a-5294cf4ea15d", 1175.92],
    ["93ecbb64-e602-47f1-a314-056504d6b3be", 1477.97],
    ["8703e327-5739-475e-b256-8eca013b9b7b", 1663.61],
    ["2610f833-88cd-4a55-b255-75b75070b5da", 1708.61],
    ["ed3f0662-8da7-4c24-b8d7-a1000d60cb1f", 1751.00],
    ["2de00543-57b1-425e-8ea0-66cb294c1de9", 1819.58],
    ["de0fe8e7-d317-43b7-bd5f-82dbac01418a", 1830.18],
    ["387b6e20-0019-429c-b8c1-e6bf5f8e7538", 1920.40],
    ["476de23f-010f-4bd2-84d0-c0519f532dce", 2045.05],
    ["d9025f02-260a-4c89-9311-e00b792d35c4", 2065.67],
    ["edd28444-0a9a-4eb4-acb1-4136f6d71af2", 2157.12],
    ["99079d3e-4df5-411c-be9c-77878eebf5f9", 2451.46],
    ["2f957a53-4316-49a2-8ca3-efe437a315cb", 2571.97],
    ["9ecd6262-2315-4bc6-a77c-d842033c08bd", 3624.49]
  ]'::jsonb;
  v_probe  boolean := COALESCE(current_setting('ca.horse_seventy_backpay_probe', true), '') = 'on';
  v_users  uuid[];
  v_case   jsonb; v_user uuid; v_amount numeric; v_owed numeric; v_rows integer; v_name text;
  v_key    text; v_reason text; v_adj uuid; v_leg uuid;
  v_wallet numeric; v_after numeric; v_bank numeric; v_bank_after numeric; v_bank_open numeric;
  v_paid   numeric := 0; v_receipts jsonb := '[]'::jsonb;
BEGIN
  SELECT array_agg((c->>0)::uuid ORDER BY c->>0) INTO v_users FROM jsonb_array_elements(c_cases) c;
  IF cardinality(v_users) <> 22 OR (SELECT count(DISTINCT u) FROM unnest(v_users) u) <> 22
     OR (SELECT sum((c->>1)::numeric) FROM jsonb_array_elements(c_cases) c) <> c_total THEN
    RAISE EXCEPTION 'the case list is not 22 horses totalling %', c_total;
  END IF;

  -- 1. The outcome is read, not assumed: the whole underpaid population of the
  --    four weeks, outside the three cent-level horses, is exactly these 22,
  --    88 paid rows, 31,781.45.
  IF (SELECT count(*) || ':' || count(DISTINCT pp.user_id) || ':' || sum(round(pp.user_rake_contribution * 0.70, 2) - pp.payout_amount)::numeric(14,2)
        FROM public.rakeback_period_payouts pp JOIN public.rakeback_periods rp ON rp.id = pp.rakeback_period_id
       WHERE pp.club_id = c_club AND rp.period_start::date = ANY (c_weeks) AND pp.user_id = ANY (v_users)
         AND pp.rakeback_pct < 70 AND pp.status = 'paid' AND rp.status = 'paid')
     IS DISTINCT FROM '88:22:31781.45' THEN
    RAISE EXCEPTION 'the four-week shortfall of the 22 horses no longer reads 88 rows, 31781.45';
  END IF;

  -- 2. Nobody is paid twice: not by this file's keys or adjustments, and not
  --    by any other make-good that reached a horse after the order.
  IF EXISTS (SELECT 1 FROM public.ca_manual_adjustments WHERE decision_note = 'migration ' || c_mig)
     OR EXISTS (SELECT 1 FROM public.wallet_credit_idempotency
                 WHERE key = ANY (ARRAY(SELECT 'horse_seventy_backpay:20261102-20261123:' || u::text FROM unnest(v_users) u)))
     OR EXISTS (SELECT 1 FROM public.chip_ledger
                 WHERE idempotency_key = ANY (ARRAY(SELECT 'horse_seventy_backpay:20261102-20261123:' || u::text FROM unnest(v_users) u))) THEN
    RAISE EXCEPTION 'this back pay already exists';
  END IF;
  IF EXISTS (SELECT 1 FROM public.chip_ledger l
              WHERE l.to_type = 'player_wallet' AND l.to_entity_id = ANY (v_users)
                AND l.category IN ('rakeback', 'settlement', 'adjustment')
                AND COALESCE(l.idempotency_key, '') NOT LIKE 'round3-period:%'
                AND l.created_at > c_order) THEN
    RAISE EXCEPTION 'a rakeback, settlement or adjustment credit already reached one of these horses after the order';
  END IF;

  SELECT chip_treasury INTO STRICT v_bank_open FROM public.clubs WHERE id = c_club FOR UPDATE;
  IF v_bank_open < c_total THEN RAISE EXCEPTION 'the Deep Stack Society bank holds % of %', v_bank_open, c_total; END IF;

  FOR v_case IN SELECT c FROM jsonb_array_elements(c_cases) c ORDER BY c->>0 LOOP
    v_user := (v_case->>0)::uuid; v_amount := (v_case->>1)::numeric;
    SELECT p.username INTO STRICT v_name FROM public.profiles p WHERE p.id = v_user AND p.is_horse IS TRUE;
    IF public.fn_player_home_club(v_user, NULL) IS DISTINCT FROM c_club THEN
      RAISE EXCEPTION 'horse % does not hold its home wallet in Deep Stack Society', v_name;
    END IF;
    SELECT count(*), sum(round(pp.user_rake_contribution * 0.70, 2) - pp.payout_amount) INTO v_rows, v_owed
      FROM public.rakeback_period_payouts pp JOIN public.rakeback_periods rp ON rp.id = pp.rakeback_period_id
     WHERE pp.club_id = c_club AND pp.user_id = v_user AND rp.period_start::date = ANY (c_weeks)
       AND pp.rakeback_pct < 70 AND pp.status = 'paid' AND rp.status = 'paid';
    IF v_rows <> 4 OR v_owed IS DISTINCT FROM v_amount THEN
      RAISE EXCEPTION 'horse % reads % rows owing %, listed %', v_name, v_rows, v_owed, v_amount;
    END IF;
    SELECT chip_balance INTO STRICT v_wallet FROM public.club_members
     WHERE club_id = c_club AND user_id = v_user AND status IN ('active', 'approved') FOR UPDATE;

    v_key := 'horse_seventy_backpay:20261102-20261123:' || v_user::text;
    v_reason := v_name || ' is one of the 22 Deep Stack Society horses (alejandrohar0d5, aviator, bountyhuntr, '
      || 'brickyard_benny, check_raise_charlie, emmahayd27, evelyn_richter, floaty_flo, fresnod, gary_pena, iso_ivan, '
      || 'jeremyrad686, modestokaren, normapapffe, oasis, oc_sophia, paul_avila, philippapro2cb, tango, torch, '
      || 'twincitycaro, valuebet_val) whose weekly rakeback for the weeks of Nov 2, 9, 16 and 23 was paid at the '
      || 'volume ladder instead of the owner''s flat 70% horse rate, because the member row fell back to the ladder '
      || '(fixed by 20261202231328). This credit is the per-row difference to 70%, ' || v_amount::text
      || ' chips, paid from the Deep Stack Society club bank on the owner''s order of 2026-12-03 05:51 UTC. '
      || 'Decided under CLAUDE.md 10.9. Migration ' || c_mig;
    v_adj := public.fn_ca_adjustment_under_10_9(NULL, v_user, v_amount, v_reason, c_mig,
               'Claude on the owner''s order: horse 70% rakeback back pay, weeks of Nov 2 to Nov 23');

    PERFORM public.fn_ca_declare_ledger('settlement', 'club_treasury', c_club, NULL, v_key, ARRAY['clubs']);
    PERFORM set_config('app.ledger_correlation', v_adj::text, true);
    SELECT chip_treasury INTO STRICT v_bank FROM public.clubs WHERE id = c_club;
    UPDATE public.clubs SET chip_treasury = chip_treasury - v_amount, updated_at = now()
     WHERE id = c_club AND chip_treasury >= v_amount RETURNING chip_treasury INTO v_bank_after;
    IF v_bank_after IS NULL THEN RAISE EXCEPTION 'the club bank no longer holds % for %', v_amount, v_name; END IF;
    IF public.fn_credit_and_log(v_user, v_amount, v_key, 'settlement', c_desc, NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'the credit door did not pay %', v_name;
    END IF;
    PERFORM set_config('app.ledger_autoskip_clubs', '', true);
    PERFORM set_config('app.ledger_counterparty', '', true);
    PERFORM set_config('app.ledger_counterparty_entity', '', true);
    PERFORM set_config('app.ledger_counterparty_label', '', true);
    PERFORM set_config('app.ledger_category', '', true);
    PERFORM set_config('app.ledger_idempotency_key', '', true);
    PERFORM set_config('app.ledger_correlation', '', true);

    -- Post-image: one bank debit, one wallet credit, one journal leg, one receipt.
    SELECT chip_balance INTO STRICT v_after FROM public.club_members WHERE club_id = c_club AND user_id = v_user;
    IF round(v_after - v_wallet, 2) <> v_amount OR round(v_bank - v_bank_after, 2) <> v_amount THEN
      RAISE EXCEPTION 'conservation failed for %: wallet moved %, bank moved %', v_name, v_after - v_wallet, v_bank - v_bank_after;
    END IF;
    IF (SELECT count(*) FROM public.chip_ledger WHERE idempotency_key = v_key) <> 1 THEN
      RAISE EXCEPTION 'the credit to % wrote other than one journal leg', v_name;
    END IF;
    SELECT l.id INTO STRICT v_leg FROM public.chip_ledger l
     WHERE l.idempotency_key = v_key AND l.amount = v_amount AND l.category = 'settlement'
       AND l.from_type = 'club_treasury' AND l.from_entity_id = c_club
       AND l.to_type = 'player_wallet' AND l.to_entity_id = v_user AND l.club_id = c_club;
    IF (SELECT count(*) FROM public.wallet_credit_idempotency k
         WHERE k.key = v_key AND k.user_id = v_user AND k.amount = v_amount) <> 1 THEN
      RAISE EXCEPTION 'the idempotency receipt for % is missing', v_name;
    END IF;
    UPDATE public.ca_manual_adjustments SET status = 'settled' WHERE id = v_adj AND status = 'approved';
    IF NOT FOUND THEN RAISE EXCEPTION 'the adjustment for % did not settle', v_name; END IF;

    v_paid := v_paid + v_amount;
    v_receipts := v_receipts || jsonb_build_array(jsonb_build_object('user_id', v_user, 'username', v_name,
      'amount', v_amount, 'wallet_before', v_wallet, 'wallet_after', v_after, 'adjustment_id', v_adj, 'ledger_id', v_leg));
  END LOOP;

  IF v_paid <> c_total
     OR (SELECT chip_treasury FROM public.clubs WHERE id = c_club) <> v_bank_open - c_total
     OR (SELECT count(*) FROM public.ca_manual_adjustments WHERE decision_note = 'migration ' || c_mig AND status = 'settled') <> 22 THEN
    RAISE EXCEPTION 'settlement total failed: paid %, bank % to %', v_paid, v_bank_open,
      (SELECT chip_treasury FROM public.clubs WHERE id = c_club);
  END IF;

  INSERT INTO public.financial_alerts(severity, source, message, context, resolved, resolved_at, resolved_by, resolution)
  VALUES ('warning', 'horse_seventy_backpay',
    'Deep Stack Society Horses Paid Their 70% Rakeback Back Pay For Nov 2 To Nov 23',
    jsonb_build_object('migration', c_mig, 'club_id', c_club, 'weeks', to_jsonb(c_weeks), 'horses', 22,
      'payout_rows', 88, 'total', c_total, 'bank_before', v_bank_open, 'bank_after', v_bank_open - c_total,
      'owner_order_at', c_order, 'root_fix', '20261202231328', 'receipts', v_receipts),
    true, now(), c_actor,
    'The 22 Deep Stack Society horses were paid the volume ladder instead of the flat 70% horse rate for the four '
    || 'closed weeks of Nov 2 to Nov 23. Each was credited the per-row difference from the club bank on the owner''s '
    || 'order; 31,781.45 in all. The member-row fallback that caused it is fixed by 20261202231328. Migration ' || c_mig);

  -- The deferred conservation checks run at COMMIT. They are forced early only
  -- in a probe (forcing them in the install trips the applier's own claim check).
  IF v_probe THEN
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'PROBE OK (rolled back): 22 horses paid %, bank % -> %', v_paid, v_bank_open, v_bank_open - c_total;
  END IF;
END
$settle$;

COMMIT;
