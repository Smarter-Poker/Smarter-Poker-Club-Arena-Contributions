-- Read-only pg_get_functiondef capture. These functions execute only in the local synthetic database.
CREATE OR REPLACE FUNCTION public.fn_arena_name(p_alias text, p_username text, p_display_name text, p_first_name text, p_last_name text, p_full_name text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH real_name AS (
    SELECT COALESCE(
             NULLIF(btrim(p_full_name), ''),
             NULLIF(btrim(concat_ws(' ',
               NULLIF(btrim(p_first_name), ''),
               NULLIF(btrim(p_last_name),  ''))), '')
           ) AS rn
  )
  SELECT COALESCE(
           NULLIF(btrim(p_alias), ''),
           NULLIF(btrim(p_username), ''),
           CASE
             WHEN NULLIF(btrim(p_display_name), '') IS NOT NULL
              AND (SELECT rn FROM real_name) IS NOT NULL
              AND lower(btrim(p_display_name)) = lower((SELECT rn FROM real_name))
             THEN NULL
             ELSE NULLIF(btrim(p_display_name), '')
           END,
           'Player')
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_autoledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  spec text; col text; acct text;
  o jsonb; nn jsonb;
  d numeric; oldv numeric; newv numeric;
  cat text; cp text; cpid uuid; cplbl text;
  v_club uuid; v_union uuid; v_entity uuid; v_guc_club uuid;
  actor uuid;
  v_st text; v_msg text;
BEGIN
  IF current_setting('app.ledger_autoskip_' || TG_TABLE_NAME, true) = '1' THEN
    RETURN NEW;
  END IF;

  o  := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  nn := to_jsonb(NEW);

  cat := COALESCE(NULLIF(current_setting('app.ledger_category', true), ''), 'adjustment');
  cp  := COALESCE(NULLIF(current_setting('app.ledger_counterparty', true), ''), 'settlement_suspense');
  BEGIN
    cpid := NULLIF(current_setting('app.ledger_counterparty_entity', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN cpid := NULL;
  END;
  /* THE COUNTERPARTY NAMES ITS COLUMN (2026-10-04). A union wallet holds six
     balances and a promo bank lives on three kinds of owner, so the side this
     trigger writes for a declared union_wallet or promo_wallet counterparty
     carries the column the caller declared on app.ledger_counterparty_label.
     A label that cannot belong to the declared counterparty is not written:
     a stale declaration never names the wrong account. */
  cplbl := NULLIF(current_setting('app.ledger_counterparty_label', true), '');
  cplbl := CASE
    WHEN cp = 'union_wallet' AND cplbl LIKE 'union_wallets.%' THEN cplbl
    WHEN cp = 'bbj_pool' AND cplbl = 'bbj_pools.main_balance' THEN cplbl
    WHEN cp = 'promo_wallet' AND cplbl IN ('clubs.promo_balance', 'agents.promo_wallet_balance',
                                           'union_wallets.promo_wallet') THEN cplbl
    ELSE NULL END;
  actor := COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);

  /* THE JOURNAL LEG NAMES THE CLUB THE MONEY LANDED IN (2026-09-20).
     union_wallets and unions are the only autoledgered tables with no
     club_id column - `nn ? 'club_id'` is key EXISTENCE, so a table
     that has the column takes the arm above even when it is NULL. Before
     today every leg journalled from those two was written club-less, and
     fn_chip_drift_since_baseline filters movements on club_id IS NOT
     NULL while counting the balance they explain, so correctly paid
     union-hosted prizes were reported as member drift.
     A payer that knows the club declares it on
     app.ledger_autoledger_club_id, transaction-scoped, and clears it
     beside the autoskips. It is deliberately NOT app.ledger_club_id:
     that name is taken and decides which club a WALLET credit is paid
     into (atomic_credit_wallet_and_log, atomic_deduct_wallet_and_log,
     log_wallet_transaction), so borrowing it would let a rakeback
     close's club leak onto a union leg and would move real money when
     cleared. Read through an exception guard exactly as cpid is above:
     a malformed value must never abort a chip movement. */
  BEGIN
    v_guc_club := NULLIF(current_setting('app.ledger_autoledger_club_id', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN v_guc_club := NULL;
  END;
  v_club := CASE
    WHEN TG_TABLE_NAME = 'clubs' THEN (nn->>'id')::uuid
    WHEN nn ? 'club_id' THEN NULLIF(nn->>'club_id','')::uuid
    ELSE v_guc_club END;
  v_union := CASE
    WHEN TG_TABLE_NAME = 'unions' THEN (nn->>'id')::uuid
    WHEN nn ? 'union_id' THEN NULLIF(nn->>'union_id','')::uuid
    ELSE NULL END;
  v_entity := CASE
    WHEN TG_TABLE_NAME = 'agents' THEN NULLIF(nn->>'user_id','')::uuid
    WHEN TG_TABLE_NAME = 'club_members' THEN NULLIF(nn->>'user_id','')::uuid
    ELSE COALESCE(NULLIF(nn->>'id','')::uuid, v_club, v_union) END;

  FOR i IN 0 .. TG_NARGS - 1 LOOP
    spec := TG_ARGV[i];
    col  := split_part(spec, '=', 1);
    acct := split_part(spec, '=', 2);
    oldv := COALESCE(NULLIF(o->>col,'')::numeric, 0);
    newv := COALESCE(NULLIF(nn->>col,'')::numeric, 0);
    d := round(newv - oldv, 2);
    CONTINUE WHEN d = 0;
    /* THE AUTOLEDGER NEVER JOURNALS AN ACCOUNT TO ITSELF (2026-10-15). A leg
       whose counterparty is this very account, unlabelled, is from and to the
       same account (2026-10-06 15:42 KF player to three club treasuries;
       2026-09-17 16:39/16:41 treasury to promo). It nets to zero in every
       tally, so it is not written. A bbj_pool, a union_wallet and a promo bank
       off a club hold more than one column under one key, and their bare
       self-legs are the only record of which column moved: kept. */
    CONTINUE WHEN cp = acct AND cpid IS NOT DISTINCT FROM v_entity AND cplbl IS NULL
              AND acct NOT IN ('bbj_pool', 'union_wallet')
              AND (acct <> 'promo_wallet' OR TG_TABLE_NAME = 'clubs');

    BEGIN
      INSERT INTO public.chip_ledger
        (performed_by, from_type, from_entity_id, from_label,
         to_type, to_entity_id, to_label,
         amount, category, club_id, union_id, description,
         pre_from_balance, post_from_balance, pre_to_balance, post_to_balance)
      VALUES (actor,
        CASE WHEN d > 0 THEN cp   ELSE acct END,
        CASE WHEN d > 0 THEN cpid ELSE v_entity END,
        CASE WHEN d > 0 THEN cplbl ELSE TG_TABLE_NAME || '.' || col END,
        CASE WHEN d > 0 THEN acct ELSE cp END,
        CASE WHEN d > 0 THEN v_entity ELSE cpid END,
        CASE WHEN d > 0 THEN TG_TABLE_NAME || '.' || col ELSE cplbl END,
        abs(d), cat, v_club, v_union,
        'auto-ledgered ' || TG_TABLE_NAME || '.' || col || ' delta ' || d::text,
        CASE WHEN d < 0 THEN oldv END, CASE WHEN d < 0 THEN newv END,
        CASE WHEN d > 0 THEN oldv END, CASE WHEN d > 0 THEN newv END);
    EXCEPTION WHEN OTHERS THEN
      -- A journal failure must abort the enclosing chip movement.
      -- Preserve SQLSTATE so the existing caller can retry the whole operation.
      RAISE;
    END;
  END LOOP;

  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_declare_ledger(p_category text, p_counterparty text, p_counterparty_entity uuid DEFAULT NULL::uuid, p_settlement_id uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_autoskip_tables text[] DEFAULT NULL::text[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_t text;
BEGIN
  -- validate against the LIVE vocabulary so this can never lag a CHECK change
  IF p_category IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.chip_ledger'::regclass
       AND conname = 'chip_ledger_category_check'
       AND pg_get_constraintdef(oid) LIKE '%''' || p_category || '''%') THEN
    RAISE EXCEPTION 'fn_ca_declare_ledger: category % is not in the ledger vocabulary - add it to chip_ledger_category_check FIRST, then declare it', p_category;
  END IF;
  IF p_counterparty IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.chip_ledger'::regclass
       AND conname = 'chip_ledger_from_type_check'
       AND pg_get_constraintdef(oid) LIKE '%''' || p_counterparty || '''%') THEN
    RAISE EXCEPTION 'fn_ca_declare_ledger: counterparty % is not in the ledger vocabulary - add it to the from/to type CHECKs FIRST, then declare it', p_counterparty;
  END IF;

  PERFORM set_config('app.ledger_category', p_category, true);
  PERFORM set_config('app.ledger_counterparty', p_counterparty, true);
  PERFORM set_config('app.ledger_counterparty_entity',
                     COALESCE(p_counterparty_entity::text, ''), true);
  /* A COUNTERPARTY NAMES ITS COLUMN, AND A NEW DECLARATION FORGETS THE LAST
     ONE'S (2026-10-04). A union wallet holds six balances; the caller whose
     counterparty is one of them names it on app.ledger_counterparty_label
     after this call, and fn_ca_autoledger writes it on that side. */
  PERFORM set_config('app.ledger_counterparty_label', '', true);
  IF p_settlement_id IS NOT NULL THEN
    PERFORM set_config('app.ledger_settlement', p_settlement_id::text, true);
  END IF;
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM set_config('app.ledger_idempotency_key', p_idempotency_key, true);
  END IF;
  IF p_autoskip_tables IS NOT NULL THEN
    FOREACH v_t IN ARRAY p_autoskip_tables LOOP
      IF v_t !~ '^[a-z_]+$' THEN
        RAISE EXCEPTION 'fn_ca_declare_ledger: bad autoskip table name %', v_t;
      END IF;
      PERFORM set_config('app.ledger_autoskip_' || v_t, '1', true);
    END LOOP;
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_ledger_declaration_restore(p_saved jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT key, value FROM jsonb_each_text(COALESCE(p_saved, '{}'::jsonb)) LOOP
    IF r.key !~ '^app\.ledger_(category|counterparty|counterparty_entity|counterparty_label|autoskip_[a-z_]+)$' THEN
      RAISE EXCEPTION 'fn_ca_ledger_declaration_restore: % is not a ledger declaration setting', r.key;
    END IF;
    PERFORM set_config(r.key, COALESCE(r.value, ''), true);
  END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_ledger_declaration_save(p_autoskip_tables text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v jsonb;
  t text;
BEGIN
  v := jsonb_build_object(
    'app.ledger_category',            COALESCE(current_setting('app.ledger_category', true), ''),
    'app.ledger_counterparty',        COALESCE(current_setting('app.ledger_counterparty', true), ''),
    'app.ledger_counterparty_entity', COALESCE(current_setting('app.ledger_counterparty_entity', true), ''),
    'app.ledger_counterparty_label',  COALESCE(current_setting('app.ledger_counterparty_label', true), ''));
  IF p_autoskip_tables IS NOT NULL THEN
    FOREACH t IN ARRAY p_autoskip_tables LOOP
      IF t !~ '^[a-z_]+$' THEN
        RAISE EXCEPTION 'fn_ca_ledger_declaration_save: bad autoskip table name %', t;
      END IF;
      v := v || jsonb_build_object('app.ledger_autoskip_' || t,
                                   COALESCE(current_setting('app.ledger_autoskip_' || t, true), ''));
    END LOOP;
  END IF;
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cash_fee_clock_missing(p_hand uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN RAISE EXCEPTION 'promo_cash_fee_original_hand_clock_missing: %',p_hand USING ERRCODE='23514';END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_events(p_club uuid, p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(earned_at timestamp with time zone, fee_credit numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH cash AS MATERIALIZED (
  -- Choose between the member's own postings and the global clock window by
  -- measuring both, at every history size. Until 20261122 a member with 16,385
  -- lifetime fees was sent to the clock window unmeasured: 271 of 558 open
  -- accounts then probed every hand the platform accepted since their first
  -- grant (1,001,547 clocks for 1,483 of their own fees) and timed out inside
  -- hand post-commit envelopes (incident 9408cfd4).
  -- A fee is posted after its hand is accepted, never before it (70,590 of
  -- 70,590 measured; the latest clock trails its posting by 0.24 s), so the
  -- member's postings are read from one day before the earliest instant this
  -- reader can use: the interval start or the enforcement start, whichever is
  -- earlier. Older postings can neither fall in the interval nor be refused.
  WITH posting_floor AS MATERIALIZED (
    SELECT LEAST(p_from,(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id))
           - interval '1 day' AS posted_from
  ), member_size AS MATERIALIZED (
    SELECT count(*) AS n FROM (
      SELECT 1 FROM public.rake_attributions
      WHERE player_id=p_user AND created_at>=(SELECT posted_from FROM posting_floor) LIMIT 16385
    ) probe
  ), route AS MATERIALIZED (
    SELECT CASE
      WHEN n<257 THEN false
      ELSE NOT EXISTS (
        SELECT 1 FROM public.hand_atomic_commits c WHERE c.committed_at>=p_from AND c.committed_at<p_to
        OFFSET (SELECT n FROM member_size) LIMIT 1
      ) AND NOT EXISTS (
        SELECT 1 FROM public.ca_promo_cash_hand_clocks c WHERE c.accepted_at>=p_from AND c.accepted_at<p_to
        OFFSET (SELECT n FROM member_size) LIMIT 1
      )
    END AS use_clock_window FROM member_size
  )
  SELECT COALESCE(h.accepted_at,CASE WHEN isfinite(original.committed_at) THEN original.committed_at END,a.created_at) AS earned_at,
    CASE WHEN h.hand_id IS NULL AND (original.committed_at IS NULL OR NOT isfinite(original.committed_at))
      AND a.rake_amount<>0 AND a.created_at>=(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id)
      THEN public.fn_ca_promo_cash_fee_clock_missing(a.hand_id) ELSE a.rake_amount END AS fee_credit
  FROM public.rake_attributions a
  LEFT JOIN public.ca_promo_cash_hand_clocks h ON h.hand_id=a.hand_id
  LEFT JOIN LATERAL (
    SELECT o.committed_at FROM public.hand_atomic_commits o
    WHERE h.hand_id IS NULL AND o.hand_id=a.hand_id
    LIMIT 1
  ) original ON true
  WHERE NOT (SELECT use_clock_window FROM route) AND a.player_id=p_user AND a.club_id=p_club
    AND a.created_at>=(SELECT posted_from FROM posting_floor)
    AND (a.created_at<p_to OR h.accepted_at<p_to OR original.committed_at<p_to)
  UNION ALL
  SELECT by_clock.earned_at,by_clock.fee_credit FROM (
    -- A retained clock outranks the original commit, even if that commit is
    -- outside the interval or was pruned. Seek by the actual earned timestamp.
    SELECT clock.earned_at,a.rake_amount AS fee_credit
    FROM (
      SELECT h.hand_id,h.accepted_at AS earned_at
      FROM public.ca_promo_cash_hand_clocks h
      WHERE h.accepted_at>=p_from AND h.accepted_at<p_to
      UNION ALL
      SELECT original.hand_id,original.committed_at
      FROM public.hand_atomic_commits original
      WHERE original.committed_at>=p_from AND original.committed_at<p_to
        AND isfinite(original.committed_at)
        AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h
                       WHERE h.hand_id=original.hand_id)
      -- Visit adjacent B-tree keys together across the global time window.
      ORDER BY hand_id
    ) clock
    CROSS JOIN LATERAL (
      -- Probe the unique (hand_id,player_id) key for each clock in the window.
      -- Keep the parameterized lookup so a skewed player cardinality cannot
      -- pull that player's entire attribution history through both clock joins.
      SELECT r.rake_amount FROM public.rake_attributions r
      WHERE r.hand_id=clock.hand_id AND r.player_id=p_user AND r.club_id=p_club
      OFFSET 0
    ) a
    UNION ALL
    -- Without either clock the attribution timestamp is the legacy fallback.
    -- A nonzero post-enforcement fee with no clock must still refuse even
    -- when its posting predates this grant. Retain the materialization barrier
    -- so the caller's earned-at filter cannot erase the integrity check.
    SELECT a.created_at,
      CASE WHEN a.rake_amount<>0 AND a.created_at>=s.enforced_from
           THEN public.fn_ca_promo_cash_fee_clock_missing(a.hand_id)
           ELSE a.rake_amount END
    FROM public.rake_attributions a
    CROSS JOIN (SELECT (SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id) AS enforced_from) s
    WHERE a.player_id=p_user AND a.club_id=p_club
      AND a.created_at>=LEAST(p_from,s.enforced_from) AND a.created_at<p_to
      AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h WHERE h.hand_id=a.hand_id)
      AND NOT EXISTS(SELECT 1 FROM public.hand_atomic_commits original WHERE original.hand_id=a.hand_id
                     AND isfinite(original.committed_at))
    UNION ALL
    -- The old upper bound also admitted a missing clock with a minus-infinity
    -- original before p_to even when its attribution was posted later.
    SELECT a.created_at,public.fn_ca_promo_cash_fee_clock_missing(a.hand_id)
    FROM public.hand_atomic_commits original
    JOIN public.rake_attributions a ON a.hand_id=original.hand_id
    WHERE original.committed_at='-infinity'::timestamptz AND original.committed_at<p_to
      AND a.created_at>=p_to AND a.created_at>=(SELECT enforced_from FROM public.ca_promo_play_through_settings WHERE id)
      AND a.player_id=p_user AND a.club_id=p_club AND a.rake_amount<>0
      AND NOT EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks h WHERE h.hand_id=original.hand_id)
  ) by_clock WHERE (SELECT use_clock_window FROM route)
 ), sources AS MATERIALIZED (
  SELECT s.id,s.rake_record_id,s.tournament_id,s.charged_at,s.rake_credit
   FROM public.accounting_tournament_fee_sources s
   WHERE s.club_id=p_club AND s.player_id=p_user AND s.charged_at>=p_from AND s.charged_at<p_to AND NOT EXISTS(SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts fee WHERE fee.charge_ledger_id=s.source_charge_ledger_id)
 ), unregistered AS MATERIALIZED (
  SELECT u.tournament_id,u.fee_source_rake_record_ids,r.metadata
   FROM public.tournament_unregistration_receipts u
   CROSS JOIN LATERAL unnest(u.fee_reversal_ids) n(id)
   JOIN public.rake_records r ON r.id=n.id
   WHERE u.user_id=p_user AND u.fees_reversed>0
    AND u.tournament_id IN(SELECT s.tournament_id FROM sources s)
    AND r.tournament_id=u.tournament_id AND r.is_tournament AND r.rake_amount<0
    AND r.source='fn_unregister_from_tournament' AND r.metadata->>'user_id'=p_user::text
 ), cancelled AS MATERIALIZED (
  SELECT c.tournament_id,r.metadata FROM public.tournament_cancellation_receipts c
   CROSS JOIN LATERAL unnest(c.fee_reversal_ids) n(id)
   JOIN public.rake_records r ON r.id=n.id
   WHERE c.total_rake_after=0 AND c.fees_reversed=c.total_rake_before
    AND c.tournament_id IN(SELECT s.tournament_id FROM sources s)
    AND r.tournament_id=c.tournament_id AND r.is_tournament AND r.rake_amount<0
    AND r.source IN('atomic_cancel_tournament','operator_abort_tournament')
    AND r.metadata->>'user_id'=p_user::text
 )
 SELECT c.earned_at,c.fee_credit FROM cash c WHERE c.earned_at>=p_from AND c.earned_at<p_to
 UNION ALL
 SELECT s.charged_at,s.rake_credit FROM sources s
  WHERE NOT EXISTS(SELECT 1 FROM unregistered u WHERE u.tournament_id=s.tournament_id
   AND s.rake_record_id=ANY(u.fee_source_rake_record_ids)
   AND (u.metadata->>'original_rake_record_id'=s.rake_record_id::text
    OR COALESCE((u.metadata->'original_rake_record_ids') ? s.rake_record_id::text,false)))
  AND NOT EXISTS(SELECT 1 FROM cancelled c WHERE c.tournament_id=s.tournament_id
   AND (c.metadata->>'original_rake_record_id'=s.rake_record_id::text
    OR COALESCE((c.metadata->'original_rake_record_ids') ? s.rake_record_id::text,false)))
 UNION ALL SELECT paid.earned_at,paid.fee_credit FROM public.fn_ca_promo_original_entry_fee_events(p_club,p_user,p_from,p_to) paid;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_is_current(p_club uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT COALESCE(current_setting('app.ca_promo_fee_state',true),'') IS DISTINCT FROM 'live'
  AND EXISTS(SELECT 1 FROM public.ca_promo_fee_state_cache k
   WHERE k.club_id=p_club AND k.user_id=p_user
    AND k.valid_until>clock_timestamp()
    AND k.computed_at>clock_timestamp()-interval '2 hours'
    AND k.signature=public.fn_ca_promo_fee_state_signature(p_club,p_user));
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT md5(COALESCE(string_agg(jsonb_build_array(g.id,g.amount,g.fee_target,g.closed_at,g.close_reason,g.expires_at,
   w.unlocked_at,o.overridden_at,p.id,p.source_kind,p.activated_at,p.closed_at,
   -- Held winnings only change the answer once the grant has expired.
   CASE WHEN g.expires_at<=clock_timestamp() THEN EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id=g.id AND c.amount>0) END)::text,
   ';' ORDER BY p.activated_at,p.id),''))
 FROM public.ca_promo_profit_fee_phases p JOIN public.ca_promo_play_through_grants g ON g.id=p.grant_id
 JOIN public.ca_promo_profit_gates w ON w.grant_id=g.id
 LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id=g.id
 WHERE g.club_id=p_club AND g.user_id=p_user;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_lock_grant_funds(p_grants uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE f record;
BEGIN
 IF p_grants IS NULL OR cardinality(p_grants)>1000 THEN RAISE EXCEPTION 'invalid_promo_return_fund_scope'; END IF;
 FOR f IN SELECT DISTINCT g.funded_from_type,
   CASE WHEN g.funded_from_type='union_wallet'
        THEN COALESCE((SELECT uw.union_id FROM public.union_wallets uw
                        WHERE uw.union_id=g.funded_from_id OR uw.id=g.funded_from_id
                        LIMIT 1), g.funded_from_id)
        ELSE g.funded_from_id END AS funded_from_id,
   g.club_id
  FROM public.ca_promo_play_through_grants g WHERE g.id=ANY(p_grants)
  ORDER BY 1,2,3 LOOP
  IF f.funded_from_type='union_wallet' THEN
   PERFORM 1 FROM public.union_wallets WHERE union_id=f.funded_from_id FOR UPDATE;
  ELSIF f.funded_from_type='promo_wallet' AND EXISTS(SELECT 1 FROM public.clubs WHERE id=f.funded_from_id) THEN
   PERFORM 1 FROM public.clubs WHERE id=f.funded_from_id FOR UPDATE;
  ELSIF f.funded_from_type='promo_wallet' THEN
   PERFORM 1 FROM public.agents WHERE club_id=f.club_id AND user_id=f.funded_from_id FOR UPDATE;
  ELSE RAISE EXCEPTION 'promo_return_original_fund_type_unproven';
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'promo_return_original_fund_missing'; END IF;
 END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_original_entry_fee_events(p_club uuid, p_user uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(earned_at timestamp with time zone, fee_credit numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT fee.earned_at,greatest(0,fee.gross_fee-GREATEST(COALESCE((SELECT sum(tr.refund_fee) FROM public.tournament_refund_tranches tr
  WHERE tr.entitlement_id=e.id AND tr.tournament_id=e.tournament_id AND tr.user_id=e.user_id AND tr.source_wallet_club_id=e.refund_wallet_club_id),0),
  COALESCE((SELECT r.fee FROM public.ca_promo_profit_ticket_fee_returns r WHERE r.entitlement_id=e.id AND r.charge_ledger_id=fee.charge_ledger_id),0)))
 FROM public.ca_promo_event_fee_consumption_receipts fee JOIN public.tournament_refund_entitlements e
  ON e.id=fee.entitlement_id AND e.source_ledger_id=fee.charge_ledger_id
 WHERE fee.club_id=p_club AND fee.player_id=p_user AND e.user_id=fee.player_id AND fee.earned_at>=p_from AND fee.earned_at<p_to;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_state(p_club_id uuid, p_user_id uuid)
 RETURNS TABLE(grant_id uuid, amount numeric, remaining numeric, fee_target numeric, cum_target numeric, cycle_started_at timestamp with time zone, cycle_fees numeric, granted_at timestamp with time zone, expires_at timestamp with time zone, state text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH shared AS MATERIALIZED(SELECT * FROM public.fn_ca_promo_shared_fee_state(p_club_id,p_user_id)),
 current_principal AS MATERIALIZED(
 SELECT g.*,s.fee_start,s.fees,s.principal_state FROM public.ca_promo_play_through_grants g JOIN shared s ON s.grant_id=g.id
 WHERE s.phase_kind='gift' AND g.club_id=p_club_id AND g.user_id=p_user_id AND g.closed_at IS NULL),
 baseline AS(SELECT min(c.fee_start) FILTER(WHERE c.principal_state IN('locked','met_pending')) value, max(c.fees+c.fee_start) total FROM current_principal c)
 SELECT c.id,c.amount,c.remaining,c.fee_target,CASE WHEN c.principal_state IN('locked','met_pending') THEN c.fee_start+c.fee_target-b.value ELSE 0 END,c.cycle_started_at,
 GREATEST(COALESCE(b.total-b.value,0),0),c.granted_at,c.expires_at,c.principal_state
 FROM current_principal c CROSS JOIN baseline b ORDER BY c.granted_at,c.id;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_return_principal(p_grant_id uuid, p_wallet text, p_reason text, p_amount numeric DEFAULT NULL::numeric, p_operation_ref text DEFAULT NULL::text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 g public.ca_promo_play_through_grants%ROWTYPE;
 prior public.ca_promo_principal_return_receipts%ROWTYPE;
 source_kind text;source_label text;source_id uuid;fund_balance numeric;wallet_balance numeric;holder_club uuid;refund_credit uuid;
 principal numeric;amount_to_return numeric;receipt_id uuid:=gen_random_uuid();ledger_id uuid;
 fee_mode boolean:=p_reason IN('fee_refund','loss_refund');fee_entitlement uuid;fee_credit uuid;fee_charge uuid;fee_principal numeric;
 operation text;saved jsonb;context_saved jsonb;context_key text;member_after numeric;fund_after numeric;state text;
BEGIN
 IF p_grant_id IS NULL OR p_wallet IS NULL OR p_wallet NOT IN('player_wallet','agent_wallet')
  OR p_reason IS NULL OR p_reason NOT IN('expired','left_club','returned','fee_refund','loss_refund')
  OR (p_amount IS NOT NULL AND (p_amount<=0 OR p_amount<>round(p_amount,2)
      OR p_amount::text IN('NaN','Infinity','-Infinity'))) THEN RAISE EXCEPTION 'invalid_promo_principal_return'; END IF;
 SELECT * INTO g FROM public.ca_promo_play_through_grants WHERE id=p_grant_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'promo_return_original_grant_missing'; END IF;
 holder_club:=g.club_id;
 operation:=COALESCE(NULLIF(btrim(p_operation_ref),''),p_reason||':'||p_wallet||':'||g.remaining::text);
 IF length(operation)>300 THEN RAISE EXCEPTION 'promo_return_operation_reference_too_long'; END IF;
 IF fee_mode THEN
  IF p_wallet<>'player_wallet' OR split_part(operation,':',1)<>p_reason OR p_amount IS NULL THEN RAISE EXCEPTION 'invalid_original_promo_fee_refund'; END IF;
  fee_credit:=split_part(operation,':',2)::uuid;fee_entitlement:=split_part(operation,':',3)::uuid;
  SELECT source_ledger_id,refund_wallet_club_id INTO fee_charge,holder_club FROM public.tournament_refund_entitlements WHERE id=fee_entitlement;
  IF p_reason='fee_refund' THEN
  SELECT sum(fs.amount) INTO fee_principal
   FROM public.tournament_refund_entitlements e JOIN public.tournament_refund_tranches tr ON tr.entitlement_id=e.id
   JOIN public.chip_ledger credit ON credit.id=tr.credit_ledger_id
   JOIN public.ca_promo_event_fee_consumption_receipts fee ON fee.charge_ledger_id=e.source_ledger_id AND fee.entitlement_id=e.id
   JOIN public.ca_promo_event_fee_consumption_slices fs ON fs.charge_ledger_id=fee.charge_ledger_id AND fs.grant_id=g.id
   WHERE e.id=fee_entitlement AND tr.credit_ledger_id=fee_credit
    AND e.user_id=g.user_id AND fee.club_id=g.club_id AND fee.player_id=g.user_id
    AND tr.user_id=e.user_id AND tr.source_wallet_club_id=e.refund_wallet_club_id
    AND tr.tournament_id=e.tournament_id AND tr.amount_paid_now=e.gross AND tr.refund_fee=e.refund_fee
    AND credit.from_type='prize_liability' AND credit.from_entity_id=e.tournament_id
    AND credit.to_type='player_wallet' AND credit.to_entity_id=e.user_id AND credit.club_id=e.refund_wallet_club_id
    AND credit.category IN('refund','tournament_refund') AND credit.amount=e.gross;
  ELSE
  SELECT sum(fs.amount) INTO fee_principal
   FROM public.tournament_refund_entitlements e JOIN public.tournament_refund_tranches tr ON tr.entitlement_id=e.id
   JOIN public.chip_ledger credit ON credit.id=tr.credit_ledger_id
   JOIN public.ca_promo_event_fee_consumption_receipts fee ON fee.charge_ledger_id=e.source_ledger_id AND fee.entitlement_id=e.id
   JOIN public.ca_promo_original_entry_loss_basis fs ON fs.charge_ledger_id=fee.charge_ledger_id AND fs.grant_id=g.id
   WHERE e.id=fee_entitlement AND tr.credit_ledger_id=fee_credit
    AND e.user_id=g.user_id AND fee.club_id=g.club_id AND fee.player_id=g.user_id
    AND tr.user_id=e.user_id AND tr.source_wallet_club_id=e.refund_wallet_club_id
    AND tr.tournament_id=e.tournament_id AND tr.amount_paid_now=e.gross AND tr.refund_fee=e.refund_fee
    AND credit.from_type='prize_liability' AND credit.from_entity_id=e.tournament_id
    AND credit.to_type='player_wallet' AND credit.to_entity_id=e.user_id AND credit.club_id=e.refund_wallet_club_id
    AND credit.category IN('refund','tournament_refund') AND credit.amount=e.gross;
  END IF;
  IF fee_principal IS NULL OR fee_principal<=0 OR fee_principal IS DISTINCT FROM p_amount
   OR fee_principal>(SELECT CASE WHEN p_reason='fee_refund' THEN refund_fee ELSE refund_prize+refund_bounty END FROM public.tournament_refund_entitlements WHERE id=fee_entitlement) THEN
   RAISE EXCEPTION 'promo_fee_refund_lost_original_source'; END IF;
 END IF;
 IF NOT fee_mode AND p_reason='returned' AND split_part(operation,':',1)='event_refund' THEN
  refund_credit:=split_part(operation,':',2)::uuid;
  SELECT tr.source_wallet_club_id INTO holder_club
   FROM public.tournament_refund_tranches tr JOIN public.tournament_refund_entitlements e ON e.id=tr.entitlement_id
   JOIN public.chip_ledger credit ON credit.id=tr.credit_ledger_id
   JOIN public.ca_promo_event_realization_slices slice ON slice.ledger_id=credit.id AND slice.grant_id=g.id
   WHERE credit.id=refund_credit AND credit.to_type='player_wallet' AND credit.to_entity_id=g.user_id
    AND credit.from_type='prize_liability' AND credit.from_entity_id=e.tournament_id AND credit.club_id=tr.source_wallet_club_id
    AND credit.amount=tr.amount_paid_now AND tr.entitlement_id=e.id AND e.source_ledger_id IN(SELECT lot.charge_ledger_id FROM public.ca_promo_event_principal_lots lot WHERE lot.grant_id=g.id)
    AND tr.user_id=g.user_id AND e.user_id=g.user_id AND slice.amount=p_amount;
  IF holder_club IS NULL THEN RAISE EXCEPTION 'promo_refund_return_lost_original_wallet'; END IF;
 END IF;
 SELECT * INTO prior FROM public.ca_promo_principal_return_receipts WHERE grant_id=p_grant_id AND operation_ref=operation;
 IF FOUND THEN
  IF prior.wallet<>p_wallet OR prior.holder_club_id<>holder_club OR prior.reason<>p_reason OR prior.requested_amount IS DISTINCT FROM p_amount THEN
   RAISE EXCEPTION 'promo_return_retry_intent_changed' USING ERRCODE='22023';
  END IF;
  RETURN prior.amount;
 END IF;
 IF g.closed_at IS NOT NULL AND NOT fee_mode THEN RETURN 0; END IF;

 -- Match original disbursement ownership: the source promo fund is locked
 -- before the holder's wallet. Retired agent rows still own their promo fund.
 source_id:=g.funded_from_id;
 IF g.funded_from_type='union_wallet' THEN
  source_kind:='union_wallet';source_label:='union_wallets.promo_wallet';
  SELECT union_id,promo_wallet INTO source_id,fund_balance
    FROM public.union_wallets
   WHERE union_id=g.funded_from_id OR id=g.funded_from_id
   FOR UPDATE;
 ELSIF g.funded_from_type='promo_wallet' THEN
  source_kind:='promo_wallet';
  IF EXISTS(SELECT 1 FROM public.clubs WHERE id=source_id) THEN
   source_label:='clubs.promo_balance';
   SELECT promo_balance INTO fund_balance FROM public.clubs WHERE id=source_id FOR UPDATE;
  ELSE
   source_label:='agents.promo_wallet_balance';
   SELECT promo_wallet_balance INTO fund_balance FROM public.agents WHERE club_id=g.club_id AND user_id=source_id FOR UPDATE;
  END IF;
 ELSE RAISE EXCEPTION 'promo_return_original_fund_type_unproven';
 END IF;
 IF source_id IS NULL OR fund_balance IS NULL THEN RAISE EXCEPTION 'promo_return_original_fund_missing'; END IF;
 IF p_wallet='player_wallet' THEN
  SELECT chip_balance INTO wallet_balance FROM public.club_members WHERE club_id=holder_club AND user_id=g.user_id FOR UPDATE;
 ELSE
  SELECT agent_wallet_balance INTO wallet_balance FROM public.agents WHERE club_id=g.club_id AND user_id=g.user_id FOR UPDATE;
 END IF;
 IF wallet_balance IS NULL THEN RAISE EXCEPTION 'promo_return_holder_wallet_missing'; END IF;
 SELECT * INTO g FROM public.ca_promo_play_through_grants WHERE id=p_grant_id FOR UPDATE;
 SELECT * INTO prior FROM public.ca_promo_principal_return_receipts WHERE grant_id=p_grant_id AND operation_ref=operation;
 IF FOUND THEN
  IF prior.wallet<>p_wallet OR prior.holder_club_id<>holder_club OR prior.reason<>p_reason OR prior.requested_amount IS DISTINCT FROM p_amount THEN RAISE EXCEPTION 'promo_return_retry_intent_changed'; END IF;
  RETURN prior.amount;
 END IF;
 IF g.closed_at IS NOT NULL AND NOT fee_mode THEN RETURN 0; END IF;
 IF fee_mode THEN
  -- The actual original refund just credited this exact fee. Return it to
  -- its original fund even when that grant is already closed; never reopen
  -- the grant, manufacture custody, or take another deposit's principal.
  IF wallet_balance<fee_principal THEN RAISE EXCEPTION 'original_promo_fee_refund_credit_missing'; END IF;
  amount_to_return:=fee_principal;
 ELSE
 SELECT s.state INTO state FROM public.fn_ca_promo_play_through_state(g.club_id,g.user_id) s WHERE s.grant_id=g.id;
 IF state IS NULL OR state NOT IN('locked','expired_pending') THEN RETURN 0; END IF;
 IF p_reason='expired' AND state<>'expired_pending' THEN RETURN 0; END IF;
 SELECT amount INTO principal FROM public.ca_promo_principal_custody
  WHERE grant_id=g.id AND kind=p_wallet AND entity_id=g.user_id FOR UPDATE;
 amount_to_return:=LEAST(COALESCE(principal,0),COALESCE(p_amount,principal),wallet_balance);
 IF amount_to_return<=0 OR amount_to_return IS NULL THEN RETURN 0; END IF;

 END IF;

 saved:=public.fn_ca_ledger_declaration_save(ARRAY['clubs','agents','club_members','union_wallets']);
 -- The shared declaration saver deliberately excludes operation context.
 -- This nested reversal owns a fresh key and must restore the original
 -- departure/refund owner's key before that owner writes its next leg.
 SELECT jsonb_object_agg(k,COALESCE(current_setting(k,true),'')) INTO context_saved
  FROM unnest(ARRAY['app.ledger_idempotency_key','app.ledger_tournament',
   'app.ledger_tournament_id','app.ledger_hand_id',
   'app.ledger_settlement','app.ledger_correlation']) AS context(k);
 PERFORM set_config('app.ledger_tournament','',true);
 PERFORM set_config('app.ledger_tournament_id','',true);
 PERFORM set_config('app.ledger_hand_id','',true);
 PERFORM set_config('app.ledger_settlement','',true);
 PERFORM set_config('app.ledger_correlation','',true);
 PERFORM public.fn_ca_declare_ledger('reversal',source_kind,source_id,NULL,
  'promo_principal_return:'||receipt_id::text,ARRAY['clubs','agents','club_members','union_wallets']);
 PERFORM set_config('app.ledger_counterparty_label',source_label,true);
 IF p_wallet='player_wallet' THEN
  UPDATE public.club_members SET chip_balance=chip_balance-amount_to_return,updated_at=now()
   WHERE club_id=holder_club AND user_id=g.user_id RETURNING chip_balance INTO member_after;
 ELSE
  UPDATE public.agents SET agent_wallet_balance=agent_wallet_balance-amount_to_return,updated_at=now()
   WHERE club_id=g.club_id AND user_id=g.user_id RETURNING agent_wallet_balance INTO member_after;
 END IF;
 IF source_label='union_wallets.promo_wallet' THEN
  UPDATE public.union_wallets SET promo_wallet=promo_wallet+amount_to_return,updated_at=now()
   WHERE union_id=source_id RETURNING promo_wallet INTO fund_after;
 ELSIF source_label='clubs.promo_balance' THEN
  UPDATE public.clubs SET promo_balance=promo_balance+amount_to_return,updated_at=now()
   WHERE id=source_id RETURNING promo_balance INTO fund_after;
 ELSE
  UPDATE public.agents SET promo_wallet_balance=promo_wallet_balance+amount_to_return,updated_at=now()
   WHERE club_id=g.club_id AND user_id=source_id RETURNING promo_wallet_balance INTO fund_after;
 END IF;
 IF member_after IS NULL OR fund_after IS NULL THEN RAISE EXCEPTION 'promo_return_credit_landed_nowhere'; END IF;
 IF NOT fee_mode THEN
 WITH returned AS (
  UPDATE public.ca_promo_principal_custody SET amount=amount-amount_to_return
   WHERE grant_id=g.id AND kind=p_wallet AND entity_id=g.user_id RETURNING grant_id
 )
 UPDATE public.ca_promo_play_through_grants SET remaining=remaining-amount_to_return,
  closed_at=CASE WHEN remaining=amount_to_return THEN clock_timestamp() ELSE NULL END,
  close_reason=CASE WHEN remaining=amount_to_return THEN p_reason ELSE NULL END,
  close_note=CASE WHEN remaining=amount_to_return THEN 'Original Principal Returned: '||operation ELSE close_note END
  WHERE id=g.id AND EXISTS(SELECT 1 FROM returned);
 END IF;
 -- The general nine-argument post helper cannot name a union wallet column.
 -- Post the same single original journal leg with both explicit labels,
 -- through all existing enrichment, epoch, tally and conservation guards.
 INSERT INTO public.chip_ledger(performed_by,from_type,from_entity_id,to_type,to_entity_id,
  from_label,to_label,amount,category,club_id,description,idempotency_key)
 VALUES(COALESCE(auth.uid(),'2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),p_wallet,g.user_id,source_kind,source_id,
  CASE p_wallet WHEN 'player_wallet' THEN 'club_members.chip_balance' ELSE 'agents.agent_wallet_balance' END,
  source_label,round(amount_to_return,2),'reversal',holder_club,'Promo Principal Returned To Original Fund',
  'promo_principal_return:'||receipt_id::text) RETURNING id INTO ledger_id;
 PERFORM public.fn_ca_ledger_declaration_restore(saved);
 FOR context_key IN SELECT jsonb_object_keys(context_saved) LOOP
  PERFORM set_config(context_key,context_saved->>context_key,true);
 END LOOP;
 INSERT INTO public.ca_promo_principal_return_receipts(id,grant_id,operation_ref,holder_club_id,wallet,reason,requested_amount,amount,funded_from_type,funded_from_id,ledger_id,fee_refund_entitlement_id,fee_refund_credit_ledger_id,fee_refund_charge_ledger_id)
 VALUES(receipt_id,g.id,operation,holder_club,p_wallet,p_reason,p_amount,amount_to_return,source_kind,source_id,ledger_id,fee_entitlement,fee_credit,fee_charge);
 INSERT INTO public.chip_transactions(club_id,from_user_id,amount,transaction_type,notes,metadata,balance_after)
 VALUES(holder_club,g.user_id,amount_to_return,'promo_reversal','Promo Principal Returned To Original Fund',
  jsonb_build_object('grant_id',g.id,'operation_ref',operation,'reason',p_reason,'source',p_wallet,
   'funded_from_type',source_kind,'funded_from_id',source_id,'ledger_id',ledger_id),member_after);
 IF source_kind='union_wallet' THEN
  INSERT INTO public.union_wallet_transactions(union_id,club_id,wallet,direction,amount,balance_after,tx_type,notes)
  VALUES(source_id,holder_club,'promo_wallet','credit',amount_to_return,fund_after,'promo_reversal','Promo Principal Returned To Original Fund');
 END IF;
 RETURN amount_to_return;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_shared_fee_state(p_club uuid, p_user uuid)
 RETURNS TABLE(grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric, principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 IF public.fn_ca_promo_fee_state_is_current(p_club,p_user) THEN
  RETURN QUERY SELECT x.grant_id,x.fee_start,x.fees,x.principal_target,x.profit_target,x.principal_state,x.profit_state,
    x.consumed_prefix,x.phase_id,x.phase_kind,x.profit_earned
   FROM public.ca_promo_fee_state_cache k
   CROSS JOIN LATERAL ROWS FROM(jsonb_to_recordset(k.state) AS (grant_id uuid,fee_start numeric,fees numeric,principal_target numeric,
    profit_target numeric,principal_state text,profit_state text,consumed_prefix numeric,phase_id uuid,phase_kind text,profit_earned numeric))
    WITH ORDINALITY AS x(grant_id,fee_start,fees,principal_target,profit_target,principal_state,profit_state,consumed_prefix,phase_id,phase_kind,profit_earned,ord)
   WHERE k.club_id=p_club AND k.user_id=p_user ORDER BY x.ord;
  RETURN;
 END IF;
 RETURN QUERY SELECT * FROM public.fn_ca_promo_shared_fee_state_live(p_club,p_user);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_shared_fee_state_live(p_club uuid, p_user uuid)
 RETURNS TABLE(grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric, principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;observed jsonb;credited jsonb:='{}';prefix numeric:=0;start_at numeric;at_start numeric;
 p_end timestamptz;w_end timestamptz;p_cap numeric;w_cap numeric;at_end numeric;prior_profit numeric;
 block_earned numeric;profit_earned numeric;total numeric:=0;now_at timestamptz:=clock_timestamp();from_at timestamptz;
 rows jsonb:='[]';
BEGIN
 SELECT min(p.activated_at) INTO from_at FROM public.ca_promo_profit_fee_phases p
 JOIN public.ca_promo_play_through_grants g ON g.id=p.grant_id WHERE g.club_id=p_club AND g.user_id=p_user;
 IF from_at IS NULL THEN RETURN;END IF;
 WITH events AS MATERIALIZED(
  SELECT e.earned_at at,e.fee_credit credit FROM public.fn_ca_promo_fee_events(p_club,p_user,from_at,now_at)e
 ), phases AS MATERIALIZED(
  SELECT p.*,g.closed_at principal_closed_at,g.expires_at,w.unlocked_at,o.overridden_at,
   EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id=g.id AND c.amount>0) has_profit
  FROM public.ca_promo_profit_fee_phases p JOIN public.ca_promo_play_through_grants g ON g.id=p.grant_id
  JOIN public.ca_promo_profit_gates w ON w.grant_id=g.id
  LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id=g.id WHERE g.club_id=p_club AND g.user_id=p_user
 ), boundaries AS(
  SELECT now_at at,'now'::text key
  UNION ALL SELECT p.activated_at,'a:'||p.id FROM phases p
  UNION ALL SELECT COALESCE(LEAST(p.principal_closed_at,p.expires_at),now_at),'p:'||p.id FROM phases p
  UNION ALL SELECT COALESCE(p.closed_at,p.unlocked_at,p.overridden_at,CASE WHEN p.source_kind='gift' AND NOT p.has_profit AND p.expires_at<=now_at THEN p.expires_at END,now_at),'w:'||p.id FROM phases p
 ), observations AS(
  SELECT x.key,sum(x.credit) OVER(ORDER BY x.at,x.ordinal ROWS UNBOUNDED PRECEDING) value
  FROM(SELECT e.at,1 ordinal,e.credit,NULL::text key FROM events e
   UNION ALL SELECT b.at,0,0::numeric,b.key FROM boundaries b)x
 ) SELECT jsonb_object_agg(x.key,COALESCE(x.value,0)) INTO observed FROM observations x WHERE x.key IS NOT NULL;
 total:=COALESCE((observed->>'now')::numeric,0);
 FOR r IN SELECT g.*,w.unlocked_at,o.overridden_at,p.id phase_id,p.source_kind phase_kind,p.activated_at,p.closed_at phase_closed_at,
 EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id=g.id AND c.amount>0) has_profit
 FROM public.ca_promo_profit_fee_phases p JOIN public.ca_promo_play_through_grants g ON g.id=p.grant_id
 JOIN public.ca_promo_profit_gates w ON w.grant_id=g.id
 LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id=g.id
 WHERE g.club_id=p_club AND g.user_id=p_user ORDER BY p.activated_at,p.id LOOP
  -- Idle fees before the authoritative source activates cannot pay a later
  -- block. A late original earning receives no retroactive FIFO priority.
  at_start:=COALESCE((observed->>('a:'||r.phase_id))::numeric,0);
  start_at:=GREATEST(prefix,at_start);
  prior_profit:=COALESCE((credited->>r.id::text)::numeric,0);
  p_cap:=0;principal_state:='closed';p_end:=LEAST(r.closed_at,r.expires_at);
  IF r.phase_kind='gift' THEN
   p_cap:=r.fee_target;principal_state:='locked';
   IF r.closed_at IS NOT NULL OR r.expires_at<=now_at THEN
    at_end:=COALESCE((observed->>('p:'||r.phase_id))::numeric,0);
    p_cap:=LEAST(r.fee_target,GREATEST(at_end-start_at,0));
    principal_state:=CASE WHEN r.close_reason='met' THEN 'met'
     WHEN r.closed_at IS NOT NULL THEN 'closed'
     WHEN p_cap>=r.fee_target THEN 'met_pending' ELSE 'expired_pending' END;
   ELSIF total-start_at>=r.fee_target THEN principal_state:='met_pending';END IF;
  END IF;
  -- All realization phases share the same original two-times threshold.
  -- Refunds before completion reduce the valid credit of their exact phase;
  -- the immutable completed release remains final after later refunds.
  w_cap:=GREATEST(r.amount*2-prior_profit,0);w_end:=COALESCE(r.phase_closed_at,r.unlocked_at,r.overridden_at,CASE WHEN r.phase_kind='gift' AND NOT r.has_profit AND r.expires_at<=now_at THEN r.expires_at END);
  profit_state:='locked';
  IF w_end IS NOT NULL THEN
   at_end:=COALESCE((observed->>('w:'||r.phase_id))::numeric,0);
   w_cap:=LEAST(w_cap,GREATEST(at_end-start_at,0));
   profit_state:=CASE WHEN r.unlocked_at IS NOT NULL THEN 'met' WHEN r.overridden_at IS NOT NULL THEN 'override' ELSE 'lost' END;
  ELSIF total-start_at+prior_profit>=r.amount*2 THEN profit_state:='met_pending';END IF;
  block_earned:=LEAST(GREATEST(p_cap,w_cap),GREATEST(total-start_at,0));
  profit_earned:=LEAST(GREATEST(r.amount*2-prior_profit,0),block_earned);
  credited:=jsonb_set(credited,ARRAY[r.id::text],to_jsonb(prior_profit+profit_earned));
  prefix:=start_at+GREATEST(p_cap,w_cap);
  rows:=rows||jsonb_build_array(jsonb_build_object('grant_id',r.id,'fee_start',start_at,
   'fees',GREATEST(total-start_at,0),'principal_target',r.fee_target,'profit_target',r.amount*2,
   'principal_state',principal_state,'profit_state',profit_state,'consumed_prefix',prefix,
   'phase_id',r.phase_id,'phase_kind',r.phase_kind,'profit_earned',prior_profit+profit_earned,'phase_closed_at',r.phase_closed_at));
 END LOOP;
 RETURN QUERY SELECT x.grant_id,x.fee_start,x.fees,x.principal_target,x.profit_target,x.principal_state,x.profit_state,x.consumed_prefix,x.phase_id,x.phase_kind,x.profit_earned
 FROM jsonb_to_recordset(rows)x(grant_id uuid,fee_start numeric,fees numeric,principal_target numeric,profit_target numeric,
 principal_state text,profit_state text,consumed_prefix numeric,phase_id uuid,phase_kind text,profit_earned numeric,phase_closed_at timestamptz);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_club_members_ledger_writer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_original_ledger uuid;
  d     numeric;
  actor uuid;
  cat   text;
  tid   uuid;
  st    text;
  msg   text;
  cp    text;
  cpid  uuid;
  cplbl text;
BEGIN
  /* THE AUTOSKIP CONTRACT IS ONE CONTRACT (2026-09-09). Every other journal
     writer on this platform stands down when the caller sets
     app.ledger_autoskip_<table>, because the caller is writing the leg itself
     with the period, the key and the metadata that only it knows. This writer
     never learned that clause. So a settlement that suppressed the clubs
     trigger and wrote its own named leg still got an anonymous twin from this
     side, and the movement reached the journal twice: on 2026-09-09 round 2
     moved 20,377.49 of commission and recorded 40,754.98 of legs. Standing
     down here is what makes one movement, one leg true for the busiest
     balance column on the platform. */
  IF current_setting('app.ledger_autoskip_club_members', true) = '1' THEN
    RETURN NEW;
  END IF;

  d := COALESCE(NEW.chip_balance, 0) - COALESCE(OLD.chip_balance, 0);

  IF d = 0 THEN
    RETURN NEW;
  END IF;

  actor := COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);

  cat := COALESCE(NULLIF(current_setting('app.ledger_category', true), ''), 'adjustment');

  /* RAKEBACK IS NOT JOURNALLED FROM HERE (2026-09-21). This trigger takes the
     category from app.ledger_category and the counterparty from
     app.ledger_counterparty, and it knows no period, certificate, payout row,
     settlement run or document. On 2026-09-14 that produced 420 anonymous
     rakeback legs moving 84,041.00 into 420 player wallets with no invoice, no
     receipt and no run to tie them to. Rakeback is paid by
     public.fn_settle_accounting_rakeback_stage, which stands this journal down
     with app.ledger_autoskip_club_members and writes its own leg carrying all
     of those facts. A caller that reaches this line with rakeback declared is
     by construction a caller that has none of them, so it refuses instead of
     minting an anonymous twin. The 420 historical rows are left exactly as
     they are. */
  IF cat = 'rakeback' THEN
    RAISE EXCEPTION 'rakeback_requires_accounting_authority'
      USING ERRCODE = '42501',
            DETAIL  = 'club_members.chip_balance moved under app.ledger_category=rakeback outside public.fn_settle_accounting_rakeback_stage',
            HINT    = 'The weekly accounting authority stands this journal down with app.ledger_autoskip_club_members and writes its own documented, period- and run-identified rakeback leg.';
  END IF;

  BEGIN
    tid := NULLIF(current_setting('app.ledger_tournament', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    tid := NULL;
  END;

  /* THE COUNTERPARTY IS DECLARED, NEVER INFERRED (2026-08-31). */
  cp := COALESCE(NULLIF(current_setting('app.ledger_counterparty', true), ''), 'settlement_suspense');
  BEGIN
    cpid := NULLIF(current_setting('app.ledger_counterparty_entity', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    cpid := NULL;
  END;

  cplbl := NULLIF(current_setting('app.ledger_counterparty_label', true), '');
  cplbl := CASE
    WHEN cp = 'union_wallet' AND cplbl LIKE 'union_wallets.%' THEN cplbl
    WHEN cp = 'promo_wallet' AND cplbl IN ('clubs.promo_balance', 'agents.promo_wallet_balance',
                                           'union_wallets.promo_wallet') THEN cplbl
    ELSE NULL END;

  BEGIN
    INSERT INTO public.chip_ledger
      (performed_by, from_type, from_entity_id, from_label, to_type, to_entity_id, to_label,
       amount, category, club_id, tournament_id, description)
    VALUES (
      actor,
      CASE WHEN d > 0 THEN cp              ELSE 'player_wallet' END,
      CASE WHEN d > 0 THEN cpid            ELSE NEW.user_id     END,
      CASE WHEN d > 0 THEN cplbl ELSE 'club_members.chip_balance' END,
      CASE WHEN d > 0 THEN 'player_wallet' ELSE cp              END,
      CASE WHEN d > 0 THEN NEW.user_id     ELSE cpid            END,
      CASE WHEN d > 0 THEN 'club_members.chip_balance' ELSE cplbl END,
      abs(d), cat, NEW.club_id, tid,
      'auto-audited club_members.chip_balance delta ' || d::text)
    RETURNING id INTO v_original_ledger;
    -- Private original-debit callers read this immediately after their UPDATE.
    PERFORM set_config('app.cash_original_debit_ledger',v_original_ledger::text,true);

  EXCEPTION WHEN OTHERS THEN
      -- A journal failure must abort the enclosing chip movement.
      -- Preserve SQLSTATE so the existing caller can retry the whole operation.
      RAISE;
    END;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_player_display_name(p_user_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT public.fn_arena_name(p.alias, p.username, p.display_name,
                              p.first_name, p.last_name, p.full_name)
    FROM public.profiles p
   WHERE p.id = p_user_id;
$function$;
