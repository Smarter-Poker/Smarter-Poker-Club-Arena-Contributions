-- @live-proof: Measured on production 2026-12-09 (read-only): satellite 414b178c (Satellite Into 25 Chip Bankroll Builder, pool 477, plan 19 seats at 25 and 2 left over at place 20) recorded KingFish's bust at 22:53:48Z as provisional place 19, prize 0, and the satellite settlement restamped it 20th and paid the 2 chips 40 s later; replaying the settlement's own ranking at every bust of 414b178c (24 busts) and 8c42f15e (21 busts) gives the settled place at the bust for all 45 (0 disagree); the 19 seat winners of 414b178c and the 17 of 8c42f15e received no notification of any kind.
-- 20261209012814_a_satellite_pays_its_place_and_left_over_at_the_bust.sql
--
-- A SATELLITE PAYS ITS PLACE AND ITS LEFT OVER AT THE BUST (Dan 2026-12-08).
--
-- Dan, satellite 414b178c: "IT SAID THE BUBBLE BURST AND WE WERE IN THE
-- MONEY, THEN AWARDED ME ZERO PRIZE?" and "there should be ZERO HANDS DEALT
-- AFTER". Ordinary MTTs are PAID AT THE BUST (Dan 2026-10-21):
-- fn_ca_pay_tournament_finishers_now runs at every bust commit once the pool
-- is final and restamps place and prize from the locked ladder. A satellite
-- returned 'skipped satellite' there, so the bust kept the engine's
-- provisional place (19th) and prize 0 until fn_ca_settle_satellite_cohort
-- re-ranked every bust and paid the left over (20th, 2 chips) 40 s later.
--
-- 1. THE BUST RECORDS THE TRUE PLACE AND PAYS THE LEFT OVER. Once the plan is
--    frozen (tournament_satellite_entitlements), the bust commit hands a
--    satellite to fn_ca_satellite_record_bust_places: every eliminated player
--    is ranked by the settlement's own rule (fn_ca_tournament_bust_at, then
--    eliminated_at, newest first, then elimination_sequence; place = players
--    still holding chips + rank), so the settlement never changes a place. A
--    bust that lands on the plan's 'cash' row (seats + 1) is paid its
--    remainder_value in that commit by fn_ca_satellite_pay_left_over_locked,
--    the same obligation, key, payout row and promo earning source the
--    settlement wrote. The settlement now calls the same door: it adopts the
--    paid left over (exact user, place and amount or it refuses), writes the
--    receipt row (tournament_satellite_remainders needs the header) and never
--    pays twice. Its fresh-settlement and escrow checks admit exactly that
--    one prepaid obligation, payout and prize cache. Chip satellites only: a
--    Diamond satellite still pays its left over in the settlement (Diamond
--    custody opens there).
-- 2. ZERO HANDS AFTER THE SEATS. Inside the settlement transaction,
--    fn_ca_satellite_flag_hands_after_seats finds the moment the field first
--    reached the seat count (the bust ranked seats + 1) and any hand of this
--    tournament that STARTED after it. The settlement still completes; one
--    critical financial_alerts row names the tournament and the first such
--    hand.
-- 3. WINNERS ARE TOLD. The existing route (a notifications row, mirrored to
--    push_outbox and shown in Messenger) now carries "You Won A Seat Into
--    <Target>" for every awarded seat or ticket (new trigger on
--    tournament_satellite_awards, same transaction as the award) and "<n>
--    Chips Left Over Credited From <Satellite>" for the left over (the
--    existing obligation notice). One notice per tournament, user and kind
--    (notice_key), never a rollback of the money.
--
-- Functions changed in place start from their CURRENT production definition
-- (pg_get_functiondef) and replace exact anchors, each required to occur
-- exactly once, so a drifted body refuses the whole migration.
-- No table DDL on a live table; one trigger on tournament_satellite_awards
-- (written only inside a settlement). periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '1s';

-- Money movers are registered before they exist (ab_ca_money_rpc_registered).
INSERT INTO public.ca_money_rpc_registry (proname, status, notes)
SELECT v.proname, 'approved', v.notes
  FROM (VALUES
    ('fn_ca_satellite_pay_left_over_locked',
     'Pays a satellite left over once: one satellite_remainder obligation, key tourney:<id>:satellite_remainder:place:<n>, fn_credit_and_log under money_path fn_settle_satellite_tournament; a second call verifies and returns the same receipt.'),
    ('fn_ca_satellite_record_bust_places',
     'Bust commit of a frozen satellite: restamps true places and pays the left over through fn_ca_satellite_pay_left_over_locked under the tournament settlement lane.')
  ) v(proname, notes)
 WHERE NOT EXISTS (SELECT 1 FROM public.ca_money_rpc_registry g WHERE g.proname = v.proname);

-- ---------------------------------------------------------------------------
-- The one door that pays a satellite left over.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_satellite_pay_left_over_locked(
  p_tournament_id uuid, p_user_id uuid, p_place integer, p_amount numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_key text;
  v_count integer;
  v_obligation public.tournament_obligations%ROWTYPE;
  v_payout_id uuid;
  v_payouts integer;
  v_paid_now boolean := false;
  v_prior_path text;
  v_promo_prior text;
  v_credited boolean;
  v_rows integer;
BEGIN
  IF p_tournament_id IS NULL OR p_user_id IS NULL OR p_place IS NULL OR p_place < 1
     OR p_amount IS NULL OR p_amount::text IN ('NaN','Infinity','-Infinity')
     OR p_amount <= 0 OR p_amount IS DISTINCT FROM round(p_amount, 2) THEN
    RAISE EXCEPTION 'satellite left over needs a tournament, player, place and whole-cent amount'
      USING ERRCODE = '22023';
  END IF;
  v_key := 'tourney:' || p_tournament_id::text || ':satellite_remainder:place:' || p_place::text;

  SELECT count(*)::integer INTO v_count
    FROM public.tournament_obligations o
   WHERE o.tournament_id = p_tournament_id AND o.kind = 'satellite_remainder';
  IF v_count > 1 THEN
    RAISE EXCEPTION 'satellite % holds % left over obligations', p_tournament_id, v_count
      USING ERRCODE = 'P0404';
  END IF;

  IF v_count = 1 THEN
    -- Paid already (at the bust, or by an earlier statement of this
    -- settlement). It must be exactly this finisher, place and amount.
    SELECT * INTO v_obligation
      FROM public.tournament_obligations o
     WHERE o.tournament_id = p_tournament_id AND o.kind = 'satellite_remainder'
     FOR UPDATE;
    IF v_obligation.user_id IS DISTINCT FROM p_user_id
       OR v_obligation.place IS DISTINCT FROM p_place
       OR v_obligation.amount_owed IS DISTINCT FROM p_amount
       OR v_obligation.amount_paid IS DISTINCT FROM p_amount
       OR v_obligation.settled_at IS NULL
       OR v_obligation.source IS DISTINCT FROM 'engine.fn_settle_satellite_tournament' THEN
      RAISE EXCEPTION
        'satellite % left over was paid to % at place % (% of %), not to % at place % (%)',
        p_tournament_id, v_obligation.user_id, v_obligation.place,
        v_obligation.amount_paid, v_obligation.amount_owed, p_user_id, p_place, p_amount
        USING ERRCODE = 'P0404';
    END IF;
  ELSE
    INSERT INTO public.tournament_obligations
      (tournament_id, kind, place, user_id, amount_owed, amount_paid,
       source, settled_at)
    VALUES
      (p_tournament_id, 'satellite_remainder', p_place,
       p_user_id, p_amount, 0,
       'engine.fn_settle_satellite_tournament', NULL)
    RETURNING * INTO v_obligation;

    v_prior_path := COALESCE(current_setting('app.money_path', true), '');
    PERFORM set_config('app.money_path', 'fn_settle_satellite_tournament', true);
    -- satellite_remainder_original_earning: prepare in the original payment.
    v_promo_prior := current_setting('app.ca_promo_profit_earning_source', true);
    PERFORM set_config('app.ca_promo_profit_earning_source',
      COALESCE(public.fn_ca_promo_profit_prepare_tournament_credit(
        v_obligation.id, v_key, p_amount)::text, ''), true);
    BEGIN
      v_credited := public.fn_credit_and_log(
        p_user_id => p_user_id,
        p_amount => p_amount,
        p_idempotency_key => v_key,
        p_category => 'prize',
        p_description => 'Satellite pool remainder paid to the single bubble',
        p_related_entity_id => p_tournament_id,
        p_wallet_type => 'PLAYER',
        p_table_id => NULL,
        p_hand_id => NULL,
        p_payout_position => p_place,
        p_payout_source => 'satellite_remainder');
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.ca_promo_profit_earning_source', COALESCE(v_promo_prior, ''), true);
      PERFORM set_config('app.money_path', v_prior_path, true);
      RAISE;
    END;
    PERFORM set_config('app.ca_promo_profit_earning_source', COALESCE(v_promo_prior, ''), true);
    PERFORM set_config('app.money_path', v_prior_path, true);
    IF v_credited IS NOT TRUE THEN
      RAISE EXCEPTION 'satellite % remainder credit was not a new exact credit',
        p_tournament_id USING ERRCODE = 'P0404';
    END IF;

    UPDATE public.tournament_obligations
       SET amount_paid = p_amount, settled_at = now(), updated_at = now()
     WHERE id = v_obligation.id
       AND tournament_id = p_tournament_id
       AND kind = 'satellite_remainder' AND place = p_place
       AND user_id = p_user_id
       AND amount_owed = p_amount
       AND amount_paid = 0;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'satellite % could not close one exact remainder debt',
        p_tournament_id USING ERRCODE = 'P0404';
    END IF;
    v_paid_now := true;
  END IF;

  SELECT count(*)::integer, (array_agg(p.id ORDER BY p.id))[1]
    INTO v_payouts, v_payout_id
    FROM public.tournament_payouts p
   WHERE p.tournament_id = p_tournament_id
     AND p.source = 'satellite_remainder';
  IF v_payouts <> 1 OR NOT EXISTS (
       SELECT 1 FROM public.tournament_payouts p
        WHERE p.id = v_payout_id
          AND p.user_id = p_user_id
          AND p."position" = p_place
          AND p.amount = p_amount
          AND p.idempotency_key = v_key) THEN
    RAISE EXCEPTION 'satellite % remainder has no exact payout row', p_tournament_id
      USING ERRCODE = 'P0404';
  END IF;

  RETURN jsonb_build_object(
    'obligation_id', v_obligation.id, 'payout_id', v_payout_id,
    'idempotency_key', v_key, 'user_id', p_user_id, 'place', p_place,
    'amount', p_amount, 'paid_now', v_paid_now);
END;
$function$;

COMMENT ON FUNCTION public.fn_ca_satellite_pay_left_over_locked(uuid, uuid, integer, numeric) IS
  'The one door that pays a satellite left over (remainder_value of the plan''s cash row): pays once, then verifies and returns the same receipt. Called at the bust commit and by the satellite settlement. Caller holds the tournament settlement lane.';
REVOKE ALL ON FUNCTION public.fn_ca_satellite_pay_left_over_locked(uuid, uuid, integer, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_satellite_pay_left_over_locked(uuid, uuid, integer, numeric)
  TO service_role;

-- Refuses an invalid request and pays nothing for an unknown event, then unwinds.
-- @probe-for: public.fn_ca_satellite_pay_left_over_locked
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_satellite_pay_left_over_locked(gen_random_uuid(), gen_random_uuid(), 0, 1);
    RAISE EXCEPTION 'left over door accepted place 0';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- What the bust already paid, for the settlement's fresh-evidence checks.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_satellite_left_over_paid_at_bust(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
           'obligation_id', o.id, 'user_id', o.user_id, 'place', o.place,
           'amount', o.amount_paid,
           'payout_id', (SELECT p.id FROM public.tournament_payouts p
                          WHERE p.tournament_id = o.tournament_id
                            AND p.source = 'satellite_remainder'
                            AND p.user_id = o.user_id
                            AND p."position" = o.place
                            AND p.amount = o.amount_paid
                            AND p.idempotency_key = 'tourney:' || o.tournament_id::text
                                  || ':satellite_remainder:place:' || o.place::text))
    FROM public.tournament_obligations o
   WHERE o.tournament_id = p_tournament_id
     AND o.kind = 'satellite_remainder'
     AND o.source = 'engine.fn_settle_satellite_tournament'
     AND o.settled_at IS NOT NULL
     AND o.amount_paid = o.amount_owed
     AND o.amount_paid > 0
     AND NOT EXISTS (SELECT 1 FROM public.tournament_satellite_settlements h
                      WHERE h.tournament_id = o.tournament_id)
     AND (SELECT count(*) FROM public.tournament_obligations x
           WHERE x.tournament_id = p_tournament_id AND x.kind = 'satellite_remainder') = 1
$function$;

COMMENT ON FUNCTION public.fn_ca_satellite_left_over_paid_at_bust(uuid) IS
  'Read-only: the satellite left over the bust commit paid (obligation, payout, user, place, amount) before the settlement header exists, else NULL. The settlement admits exactly these rows as prior evidence and fn_ca_satellite_pay_left_over_locked proves them exact.';
REVOKE ALL ON FUNCTION public.fn_ca_satellite_left_over_paid_at_bust(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_satellite_left_over_paid_at_bust(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 1. The bust commit of a satellite whose plan is frozen.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_satellite_record_bust_places(p_tournament_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t record;
  v_seats integer;
  v_cash_place integer;
  v_cash_amount numeric;
  v_live integer;
  v_field integer;
  v_rows jsonb;
  v_mismatch integer;
  v_normalized integer := 0;
  v_left_user uuid;
  v_paid jsonb;
  v_prior public.tournament_obligations%ROWTYPE;
  v_diamond boolean;
BEGIN
  IF p_tournament_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'skipped', 'no_tournament');
  END IF;
  SELECT t.status, t.prize_pool_finalized INTO v_t
    FROM public.tournaments t WHERE t.id = p_tournament_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'skipped', 'tournament_not_found');
  END IF;
  IF upper(COALESCE(v_t.status, '')) NOT IN ('RUNNING', 'COMPLETING') THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'not_running');
  END IF;
  IF NOT COALESCE(v_t.prize_pool_finalized, false) THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'pool_not_finalized');
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_satellite_settlements h
              WHERE h.tournament_id = p_tournament_id) THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'satellite_settled');
  END IF;

  -- The same lane and row lock the ordinary bust payer takes; the satellite
  -- settlement takes this lane first, so the two never interleave.
  PERFORM public.fn_ca_lock_settlement_lane_for_tournament(p_tournament_id);
  SELECT t.id, t.status, t.prize_pool_finalized INTO v_t
    FROM public.tournaments t
   WHERE t.id = p_tournament_id FOR NO KEY UPDATE;
  IF upper(COALESCE(v_t.status, '')) NOT IN ('RUNNING', 'COMPLETING')
     OR NOT COALESCE(v_t.prize_pool_finalized, false) THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'not_running');
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_satellite_settlements h
              WHERE h.tournament_id = p_tournament_id) THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'satellite_settled');
  END IF;

  SELECT count(*) FILTER (WHERE e.award_kind = 'seat_or_cash')::integer,
         min(e.position) FILTER (WHERE e.award_kind = 'cash' AND e.remainder_value > 0),
         max(e.remainder_value) FILTER (WHERE e.award_kind = 'cash' AND e.remainder_value > 0)
    INTO v_seats, v_cash_place, v_cash_amount
    FROM public.tournament_satellite_entitlements e
   WHERE e.tournament_id = p_tournament_id;
  IF COALESCE(v_seats, 0) < 1 THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'satellite_plan_not_frozen');
  END IF;

  -- A bust that happened but is not recorded yet may rank between recorded
  -- ones. Place nobody until every bust of the hand is recorded; each
  -- recording commit calls this again.
  IF EXISTS (SELECT 1 FROM public.tournament_players tp
              WHERE tp.tournament_id = p_tournament_id
                AND ((tp.status::text = 'playing' AND COALESCE(tp.chips, 0) <= 0)
                  OR tp.status::text = 'registered'))
     OR EXISTS (SELECT 1 FROM public.tournament_knockout_candidates c
                 WHERE c.tournament_id = p_tournament_id AND c.state = 'pending') THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'bust_not_recorded_yet');
  END IF;

  -- Players still holding chips: the settlement's own qualifier count.
  SELECT count(*) FILTER (WHERE tp.status::text = 'playing' AND tp.chips > 0)::integer,
         count(*)::integer
    INTO v_live, v_field
    FROM public.tournament_players tp
   WHERE tp.tournament_id = p_tournament_id;
  IF v_live < 1 THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'no_live_survivor');
  END IF;

  /* The settlement's ranking, verbatim (fn_ca_settle_satellite_cohort): the
     newest bust first by fn_ca_tournament_bust_at, then eliminated_at, then
     elimination_sequence, each place = live + rank. A later bust always ranks
     above every earlier one, so the place stamped here is the place the
     settlement stamps. */
  WITH ranked AS (
    SELECT tp.id, tp.user_id, tp.position,
           (row_number() OVER (
              ORDER BY COALESCE(public.fn_ca_tournament_bust_at(tp.tournament_id, tp.user_id),
                                tp.eliminated_at) DESC NULLS LAST,
                       tp.elimination_sequence DESC NULLS LAST, tp.id)
            + v_live)::integer AS place
      FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.status::text = 'eliminated')
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', r.id, 'user_id', r.user_id, 'position', r.position, 'place', r.place)
           ORDER BY r.place), '[]'::jsonb)
    INTO v_rows
    FROM ranked r;

  v_diamond := public.fn_poker_diamond_tournament(p_tournament_id);
  IF v_cash_place IS NOT NULL AND v_cash_place = v_seats + 1 AND v_cash_place <= v_field
     AND NOT v_diamond THEN
    SELECT (e->>'user_id')::uuid INTO v_left_user
      FROM jsonb_array_elements(v_rows) e
     WHERE (e->>'place')::integer = v_cash_place;
  END IF;

  -- A left over already paid is never moved to another finisher.
  SELECT * INTO v_prior FROM public.tournament_obligations o
   WHERE o.tournament_id = p_tournament_id AND o.kind = 'satellite_remainder'
   ORDER BY o.id LIMIT 1;
  IF v_prior.id IS NOT NULL
     AND (v_prior.user_id IS DISTINCT FROM v_left_user
          OR v_prior.place IS DISTINCT FROM v_cash_place) THEN
    RETURN jsonb_build_object('ok', false, 'skipped', 'paid_left_over_out_of_order',
                              'paid_user_id', v_prior.user_id, 'paid_place', v_prior.place,
                              'ranked_user_id', v_left_user);
  END IF;

  -- Restamp every standing that differs: clear first, then stamp, so the
  -- one-finish-position index never sees two players on one place.
  SELECT count(*)::integer INTO v_mismatch
    FROM jsonb_array_elements(v_rows) e
   WHERE (e->>'position')::integer IS DISTINCT FROM (e->>'place')::integer;
  IF v_mismatch > 0 THEN
    UPDATE public.tournament_players tp
       SET position = NULL
      FROM jsonb_array_elements(v_rows) e
     WHERE tp.id = (e->>'id')::uuid
       AND tp.tournament_id = p_tournament_id
       AND (e->>'position')::integer IS DISTINCT FROM (e->>'place')::integer;
    UPDATE public.tournament_players tp
       SET position = (e->>'place')::integer
      FROM jsonb_array_elements(v_rows) e
     WHERE tp.id = (e->>'id')::uuid
       AND tp.tournament_id = p_tournament_id
       AND (e->>'position')::integer IS DISTINCT FROM (e->>'place')::integer;
    GET DIAGNOSTICS v_normalized = ROW_COUNT;
    IF v_normalized <> v_mismatch THEN
      RAISE EXCEPTION 'satellite % restamped % of % standings',
        p_tournament_id, v_normalized, v_mismatch USING ERRCODE = 'P0404';
    END IF;
  END IF;

  IF v_left_user IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'restamped', v_normalized, 'live', v_live,
                              'seats', v_seats, 'left_over_place', v_cash_place);
  END IF;

  PERFORM public.fn_lock_accounting_tournament_recognition_week(p_tournament_id, transaction_timestamp());
  v_paid := public.fn_ca_satellite_pay_left_over_locked(
    p_tournament_id, v_left_user, v_cash_place, round(v_cash_amount, 2));
  UPDATE public.tournament_players tp
     SET prize = round(v_cash_amount, 2)
   WHERE tp.tournament_id = p_tournament_id
     AND tp.user_id = v_left_user
     AND tp.prize IS DISTINCT FROM round(v_cash_amount, 2);

  RETURN jsonb_build_object('ok', true, 'restamped', v_normalized, 'live', v_live,
                            'seats', v_seats, 'left_over_place', v_cash_place,
                            'left_over', v_paid);
END;
$function$;

COMMENT ON FUNCTION public.fn_ca_satellite_record_bust_places(uuid) IS
  'Bust commit of a satellite whose award plan is frozen: stamps every eliminated player''s true place by the settlement''s own ranking and pays the plan''s left over to the bust on its cash place, once. Called by fn_ca_pay_tournament_finishers_now.';
REVOKE ALL ON FUNCTION public.fn_ca_satellite_record_bust_places(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_satellite_record_bust_places(uuid) TO service_role;

-- An unknown event is reported, never paid; then unwinds.
-- @probe-for: public.fn_ca_satellite_record_bust_places
DO $probe$
BEGIN
  IF public.fn_ca_satellite_record_bust_places(gen_random_uuid())->>'skipped'
       IS DISTINCT FROM 'tournament_not_found' THEN
    RAISE EXCEPTION 'bust places answered an unknown event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- 2. Zero hands after the seats, checked inside the settlement.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_satellite_flag_hands_after_seats(
  p_tournament_id uuid, p_seats integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_seat_line_user uuid;
  v_reached_at timestamptz;
  v_table_ids uuid[];
  v_hand record;
  v_count integer;
  v_state text;
  v_message text;
BEGIN
  IF p_tournament_id IS NULL OR p_seats IS NULL OR p_seats < 1 THEN
    RETURN jsonb_build_object('ok', true, 'checked', false);
  END IF;
  BEGIN
    -- The bust ranked seats + 1 is the one that took the field to the seats.
    SELECT tp.user_id,
           COALESCE(public.fn_ca_tournament_bust_at(tp.tournament_id, tp.user_id), tp.eliminated_at)
      INTO v_seat_line_user, v_reached_at
      FROM public.tournament_players tp
     WHERE tp.tournament_id = p_tournament_id
       AND tp.status::text = 'eliminated'
       AND tp.position = p_seats + 1;
    IF v_reached_at IS NULL THEN
      RETURN jsonb_build_object('ok', true, 'checked', true, 'reached_at', NULL);
    END IF;

    SELECT COALESCE(array_agg(tb.id), ARRAY[]::uuid[]) INTO v_table_ids
      FROM public.tables tb WHERE tb.tournament_id = p_tournament_id;

    WITH hands AS (
      SELECT h.id, h.table_id, h.hand_number, COALESCE(h.started_at, h.created_at) AS started_at
        FROM public.hand_history h
       WHERE h.tournament_id = p_tournament_id
         AND h.created_at > v_reached_at
      UNION
      SELECT h.id, h.table_id, h.hand_number, COALESCE(h.started_at, h.created_at)
        FROM public.hand_history h
       WHERE h.table_id = ANY (v_table_ids)
         AND h.created_at > v_reached_at)
    SELECT count(*) OVER ()::integer AS n, x.*
      INTO v_hand
      FROM hands x
     WHERE x.started_at > v_reached_at
     ORDER BY x.started_at, x.id
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', true, 'checked', true, 'reached_at', v_reached_at,
                                'hands_after', 0);
    END IF;
    v_count := v_hand.n;

    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'satellite.hand_dealt_after_seats',
           format('Satellite %s dealt hand %s (table %s, hand %s) after its field reached its %s seats.',
                  p_tournament_id, v_hand.id, v_hand.table_id, v_hand.hand_number, p_seats),
           jsonb_build_object(
             'tournament_id', p_tournament_id, 'hand_id', v_hand.id,
             'table_id', v_hand.table_id, 'hand_number', v_hand.hand_number,
             'hand_started_at', v_hand.started_at, 'seats', p_seats,
             'seats_reached_at', v_reached_at, 'seat_line_bust_user_id', v_seat_line_user,
             'hands_started_after', v_count)
     WHERE NOT EXISTS (
       SELECT 1 FROM public.financial_alerts fa
        WHERE fa.source = 'satellite.hand_dealt_after_seats'
          AND fa.context->>'tournament_id' = p_tournament_id::text);
    RETURN jsonb_build_object('ok', false, 'checked', true, 'reached_at', v_reached_at,
                              'hands_after', v_count, 'first_hand_id', v_hand.id);
  EXCEPTION WHEN OTHERS THEN
    -- The check never costs a player a seat: the settlement completes and the
    -- unchecked satellite is reported by name instead.
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    INSERT INTO public.financial_alerts (severity, source, message, context)
    VALUES ('warning', 'satellite.hand_dealt_after_seats_unchecked',
            format('Satellite %s settled without its hands-after-seats check.', p_tournament_id),
            jsonb_build_object('tournament_id', p_tournament_id, 'sqlstate', v_state,
                               'error', left(v_message, 1000)));
    RETURN jsonb_build_object('ok', false, 'checked', false, 'sqlstate', v_state);
  END;
END;
$function$;

COMMENT ON FUNCTION public.fn_ca_satellite_flag_hands_after_seats(uuid, integer) IS
  'Inside the satellite settlement: the moment the field first reached the seat count (the bust ranked seats + 1) and any hand of the tournament that started after it; one critical financial_alerts row (satellite.hand_dealt_after_seats) names the tournament and the first such hand. Never refuses the settlement.';
REVOKE ALL ON FUNCTION public.fn_ca_satellite_flag_hands_after_seats(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_satellite_flag_hands_after_seats(uuid, integer) TO service_role;

-- An event with no seat line is checked and clean; then unwinds.
-- @probe-for: public.fn_ca_satellite_flag_hands_after_seats
DO $probe$
BEGIN
  IF (public.fn_ca_satellite_flag_hands_after_seats(gen_random_uuid(), 2)->>'ok')::boolean
       IS NOT TRUE THEN
    RAISE EXCEPTION 'hands-after-seats check flagged an unknown event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ---------------------------------------------------------------------------
-- 3. "You Won A Seat Into <Target>", once per awarded seat or ticket.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_ca_notify_satellite_seat_award()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_key text;
  v_satellite text;
  v_target_id uuid;
  v_target text;
  v_title text;
  v_message text;
BEGIN
  -- A cash delivery is told by its own obligation notice.
  IF NEW.user_id IS NULL OR NEW.delivery_kind NOT IN ('seat', 'ticket') THEN
    RETURN NULL;
  END IF;
  /* A notice can never cost a player their seat: its own subtransaction, and
     a failure is a warning, never a rollback of the award. */
  BEGIN
    v_key := 'satellite_seat:' || NEW.tournament_id::text || ':' || NEW.user_id::text;
    IF EXISTS (SELECT 1 FROM public.notifications n
                WHERE n.user_id = NEW.user_id
                  AND n.type = 'tournament_cash'
                  AND n.data->>'notice_key' = v_key) THEN
      RETURN NULL;
    END IF;
    SELECT s.name, COALESCE(s.satellite_target_id, s.satellite_target)
      INTO v_satellite, v_target_id
      FROM public.tournaments s WHERE s.id = NEW.tournament_id;
    SELECT t.name INTO v_target FROM public.tournaments t WHERE t.id = v_target_id;
    v_title := format('You Won A Seat Into %s', COALESCE(v_target, 'The Target Event'));
    v_message := CASE WHEN NEW.delivery_kind = 'ticket'
      THEN format('You Won A Seat Into %s From %s. Your Ticket Is Ready To Use.',
                  COALESCE(v_target, 'The Target Event'), COALESCE(v_satellite, 'Your Satellite'))
      ELSE format('You Won A Seat Into %s From %s. You Are Registered.',
                  COALESCE(v_target, 'The Target Event'), COALESCE(v_satellite, 'Your Satellite'))
    END;
    INSERT INTO public.notifications(user_id, type, title, message, data, link)
    VALUES (NEW.user_id, 'tournament_cash', v_title, v_message,
      jsonb_build_object(
        'notice_key', v_key,
        'tournament_id', NEW.tournament_id,
        'target_tournament_id', v_target_id,
        'kind', 'seat',
        'delivery_kind', NEW.delivery_kind,
        'place', NEW.place,
        'amount', NEW.amount,
        'asset', CASE WHEN public.fn_poker_diamond_tournament(NEW.tournament_id)
                      THEN 'diamonds' ELSE 'chips' END),
      '/hub/club-arena/tournaments/' || COALESCE(v_target_id, NEW.tournament_id)::text);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'satellite seat notice for % in % failed: %', NEW.user_id, NEW.tournament_id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_ca_notify_satellite_seat_award() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zzz_notify_satellite_seat_award ON public.tournament_satellite_awards;
CREATE TRIGGER zzz_notify_satellite_seat_award
  AFTER INSERT ON public.tournament_satellite_awards
  FOR EACH ROW EXECUTE FUNCTION public.trg_ca_notify_satellite_seat_award();

-- @probe-exempt: public.trg_ca_notify_satellite_seat_award a row trigger runs only from a tournament_satellite_awards insert inside a satellite settlement

-- ---------------------------------------------------------------------------
-- In-place changes to current production bodies.
-- ---------------------------------------------------------------------------
DO $patch$
DECLARE
  d text;
  item record;
  v_start integer;
  v_end integer;
  c_rem_start CONSTANT text := $a$  IF v_remainder > 0 THEN
    INSERT INTO public.tournament_obligations
$a$;
  c_rem_end CONSTANT text := $a$       v_obligation.id, 'satellite_remainder', v_bubble_position, 'atomic');
  END IF;
$a$;
BEGIN
  -- (1) The bust payer hands a frozen satellite to its own door.
  d := pg_get_functiondef('public.fn_ca_pay_tournament_finishers_now(uuid)'::regprocedure);
  IF position('fn_ca_satellite_record_bust_places' IN d) = 0 THEN
    FOR item IN SELECT * FROM (VALUES
      ($a$  -- Fast-exit before taking T(id) EXCLUSIVE or locking tournaments when the
$a$,
       $b$  -- A_SATELLITE_PAYS_AT_THE_BUST (2026-12-09): a satellite whose award plan
  -- is frozen records its true places and pays its left over at the bust.
  IF EXISTS (SELECT 1 FROM public.tournament_satellite_entitlements e
              WHERE e.tournament_id = p_tournament_id) THEN
    RETURN public.fn_ca_satellite_record_bust_places(p_tournament_id);
  END IF;

  -- Fast-exit before taking T(id) EXCLUSIVE or locking tournaments when the
$b$)
    ) AS changes(anchor, postimage) LOOP
      IF length(d) - length(replace(d, item.anchor, '')) <> length(item.anchor) THEN
        RAISE EXCEPTION 'bust payer anchor changed: %', left(item.anchor, 80);
      END IF;
      d := replace(d, item.anchor, item.postimage);
    END LOOP;
    EXECUTE d;
  END IF;

  -- (1, 2) The settlement adopts the left over the bust paid and checks hands.
  d := pg_get_functiondef('public.fn_ca_settle_satellite_cohort(uuid,uuid[])'::regprocedure);
  IF position('fn_ca_satellite_pay_left_over_locked' IN d) = 0 THEN
    v_start := position(c_rem_start IN d);
    v_end := position(c_rem_end IN d);
    IF v_start = 0 OR v_end <= v_start
       OR length(d) - length(replace(d, c_rem_start, '')) <> length(c_rem_start)
       OR length(d) - length(replace(d, c_rem_end, '')) <> length(c_rem_end) THEN
      RAISE EXCEPTION 'satellite settlement left over block changed';
    END IF;
    d := substr(d, 1, v_start - 1) || $b$  IF v_remainder > 0 THEN
    -- A_SATELLITE_PAYS_AT_THE_BUST: one door, paid once. The bust commit may
    -- already have paid it; then this verifies the exact finisher, place and
    -- amount and returns the same obligation and payout.
    v_left_over := public.fn_ca_satellite_pay_left_over_locked(
      p_tournament_id, v_bubble_user_id, v_bubble_position, v_remainder);
    v_payout_key := v_left_over->>'idempotency_key';
    v_payout_id := (v_left_over->>'payout_id')::uuid;
    SELECT * INTO v_obligation FROM public.tournament_obligations o
     WHERE o.id = (v_left_over->>'obligation_id')::uuid;

    INSERT INTO public.tournament_satellite_remainders
      (tournament_id, user_id, place, amount,
       payout_id, payout_source, payout_position, idempotency_key,
       obligation_id, obligation_kind, obligation_place, evidence_kind)
    VALUES
      (p_tournament_id, v_bubble_user_id, v_bubble_position, v_remainder,
       v_payout_id, 'satellite_remainder', v_bubble_position, v_payout_key,
       v_obligation.id, 'satellite_remainder', v_bubble_position, 'atomic');
  END IF;
$b$ || substr(d, v_end + length(c_rem_end));

    FOR item IN SELECT * FROM (VALUES
      (E'\nDECLARE\n',
       E'\nDECLARE\n  v_prepaid_left_over jsonb;\n  v_left_over jsonb;\n'),
      ($a$  v_pool := v_source.prize_pool;
$a$,
       $b$  v_pool := v_source.prize_pool;
  v_prepaid_left_over := public.fn_ca_satellite_left_over_paid_at_bust(p_tournament_id);
$b$),
      ($a$     OR v_source_escrow.prize_balance IS DISTINCT FROM v_pool
$a$,
       $b$     OR v_source_escrow.prize_balance IS DISTINCT FROM
          round(v_pool - COALESCE((v_prepaid_left_over->>'amount')::numeric, 0), 2)
$b$),
      ($a$  IF EXISTS (SELECT 1 FROM public.tournament_payouts p
              WHERE p.tournament_id = p_tournament_id)
     OR EXISTS (SELECT 1 FROM public.tournament_obligations o
$a$,
       $b$  IF EXISTS (SELECT 1 FROM public.tournament_payouts p
              WHERE p.tournament_id = p_tournament_id
                AND p.id IS DISTINCT FROM (v_prepaid_left_over->>'payout_id')::uuid)
     OR EXISTS (SELECT 1 FROM public.tournament_obligations o
$b$),
      ($a$                            AND o.settled_at IS NOT NULL AND o.amount_paid = o.amount_owed))
     OR EXISTS (SELECT 1 FROM public.tournament_rake_settlements r
$a$,
       $b$                            AND o.settled_at IS NOT NULL AND o.amount_paid = o.amount_owed)
                   AND o.id IS DISTINCT FROM (v_prepaid_left_over->>'obligation_id')::uuid)
     OR EXISTS (SELECT 1 FROM public.tournament_rake_settlements r
$b$),
      ($a$                   AND COALESCE(tp.prize, 0) <> 0)
$a$,
       $b$                   AND COALESCE(tp.prize, 0) <> 0
                   AND NOT (tp.status::text = 'eliminated'
                            AND tp.user_id = (v_prepaid_left_over->>'user_id')::uuid
                            AND tp.prize = (v_prepaid_left_over->>'amount')::numeric))
$b$),
      ($a$    RAISE EXCEPTION 'satellite cohort has missing full-ticket recipients' USING ERRCODE='P0404';
  END IF;
$a$,
       $b$    RAISE EXCEPTION 'satellite cohort has missing full-ticket recipients' USING ERRCODE='P0404';
  END IF;
  -- A_SATELLITE_PAYS_AT_THE_BUST: no hand starts after the field reaches the
  -- seats; a violation still settles and raises one critical alert.
  PERFORM public.fn_ca_satellite_flag_hands_after_seats(p_tournament_id, v_ticket_award_count);
$b$)
    ) AS changes(anchor, postimage) LOOP
      IF length(d) - length(replace(d, item.anchor, '')) <> length(item.anchor) THEN
        RAISE EXCEPTION 'satellite settlement anchor changed: %', left(item.anchor, 80);
      END IF;
      d := replace(d, item.anchor, item.postimage);
    END LOOP;
    EXECUTE d;
  END IF;

  -- (3) The left over notice says what it is; a seat notice says Into.
  d := pg_get_functiondef('public.trg_ca_notify_tournament_cash()'::regprocedure);
  IF position('Left Over Credited From' IN d) = 0 THEN
    FOR item IN SELECT * FROM (VALUES
      ($a$  v_message text;
BEGIN
$a$,
       $b$  v_message text;
  v_key text;
BEGIN
$b$),
      ($a$    IF EXISTS (SELECT 1 FROM public.notifications n
                WHERE n.user_id = NEW.user_id
                  AND n.type = 'tournament_cash'
                  AND n.data->>'obligation_id' = NEW.id::text) THEN
$a$,
       $b$    -- One notice per tournament, player and satellite kind.
    v_key := CASE WHEN NEW.kind IN ('satellite_remainder', 'seat')
                  THEN NEW.kind || ':' || NEW.tournament_id::text || ':' || NEW.user_id::text END;
    IF EXISTS (SELECT 1 FROM public.notifications n
                WHERE n.user_id = NEW.user_id
                  AND n.type = 'tournament_cash'
                  AND (n.data->>'obligation_id' = NEW.id::text
                       OR (v_key IS NOT NULL AND n.data->>'notice_key' = v_key))) THEN
$b$),
      ($a$      v_title := 'You Won A Seat';
      v_message := format('You Won A Seat To %s From %s.',
$a$,
       $b$      v_title := format('You Won A Seat Into %s', COALESCE(v_target, 'The Target Event'));
      v_message := format('You Won A Seat Into %s From %s.',
$b$),
      ($a$      v_title := 'Satellite Cash Paid';
      v_message := format('You Won %s %s In %s. It Is Already In Your Wallet.',
        v_amount_text, v_unit, COALESCE(v_t.name, 'Your Satellite'));
$a$,
       $b$      v_title := format('%s %s Left Over Credited From %s',
        v_amount_text, v_unit, COALESCE(v_t.name, 'Your Satellite'));
      v_message := format('%s %s Left Over Credited From %s. It Is Already In Your Wallet.',
        v_amount_text, v_unit, COALESCE(v_t.name, 'Your Satellite'));
$b$),
      ($a$        'asset', CASE WHEN v_diamond THEN 'diamonds' ELSE 'chips' END),
$a$,
       $b$        'asset', CASE WHEN v_diamond THEN 'diamonds' ELSE 'chips' END)
        || CASE WHEN v_key IS NULL THEN '{}'::jsonb
                ELSE jsonb_build_object('notice_key', v_key) END,
$b$)
    ) AS changes(anchor, postimage) LOOP
      IF length(d) - length(replace(d, item.anchor, '')) <> length(item.anchor) THEN
        RAISE EXCEPTION 'tournament cash notice anchor changed: %', left(item.anchor, 80);
      END IF;
      d := replace(d, item.anchor, item.postimage);
    END LOOP;
    EXECUTE d;
  END IF;
END $patch$;

-- @probe-exempt: public.trg_ca_notify_tournament_cash a row trigger patched in place; it runs only from a tournament_obligations settle and the rehearsal verify query drives it end to end

-- The patched bust payer still answers an unknown event; then unwinds.
-- @probe-for: public.fn_ca_pay_tournament_finishers_now
DO $probe$
BEGIN
  IF public.fn_ca_pay_tournament_finishers_now(gen_random_uuid())->>'skipped'
       IS DISTINCT FROM 'tournament_not_found' THEN
    RAISE EXCEPTION 'bust payer answered an unknown event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The patched settlement still refuses an unknown event by name; then unwinds.
-- @probe-for: public.fn_ca_settle_satellite_cohort
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_settle_satellite_cohort(gen_random_uuid(), ARRAY[gen_random_uuid()]);
    RAISE EXCEPTION 'satellite settlement accepted an unknown event';
  EXCEPTION WHEN no_data_found OR object_not_in_prerequisite_state THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
