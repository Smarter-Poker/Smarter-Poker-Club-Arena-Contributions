-- 20261209071525_discretionary_promo_reversals_do_not_fund_recurring_runway.sql
-- Correct the Midway promo runway projection. A credit that reverses a
-- discretionary disbursement is a one-time receipt. The reversal writer
-- identifies it independently of amount, date, member and free-text notes.
-- Only the read-only report changes. No ledger or balance writes.
-- periodic-work: none added.
-- @live-proof: (SELECT md5(prosrc) = 'ed297fd6ad4b9b589024a8081f4a3e0d' FROM pg_proc WHERE oid = 'public.fn_sp_midway_free_buy_watch(timestamptz)'::regprocedure) AND jsonb_typeof(public.fn_sp_midway_free_buy_watch()) = 'array'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_sp_midway_free_buy_watch(timestamptz)'::regprocedure)
     IS DISTINCT FROM '05ff7860e818ad972efba302ec608c72' THEN
    RAISE EXCEPTION 'MIDWAY_WATCH_PREIMAGE_DRIFT';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_sp_midway_free_buy_watch(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  a jsonb := '[]'::jsonb;
  r record;
  v_balance numeric;
  v_wallet_id uuid;
  v_spend7 numeric;
  v_disbursed7 numeric;
  v_income7 numeric;
  v_promo_reversals7 numeric;
  v_discretionary_principal7 numeric;
  v_unclassified_principal7 numeric;
  v_club_alloc7 numeric;
  v_rate numeric;
  v_days numeric;
BEGIN
  -- The slots are the active Midway Free Buy schedules themselves
  -- (2026-12-08): a tournament_schedules row of the Midway Union whose config
  -- names a midwayFreeBuyFormat. Each one's days, local start times, time
  -- zone, event name, guarantee and format are read off that row exactly as
  -- the engine's scheduler reads them (ScheduledTournamentService: name is
  -- config.name or the schedule name, guarantee is config.guaranteedPrize or
  -- config.guarantee, days and HH:MM are on the zone's own calendar,
  -- 0 = Sunday). A copy of the five slots kept here went stale the day the
  -- owner changed one, and reported correct events as wrong. The format key
  -- comes from fn_ca_midway_free_buy_format_key, the one mapping
  -- fn_ca_midway_free_buy_slot_format also reads. An event carries no add-on
  -- expectation of its own: every Midway Free Buy is a rebuy event, and every
  -- rebuy tournament includes an add-on (owner 2026-12-07, 20261208055653).
  FOR r IN
    WITH slots AS (
      SELECT COALESCE(NULLIF(btrim(s.config->>'name'), ''), s.name) AS name,
             COALESCE(public.fn_ca_midway_free_buy_format_key(s.config->>'midwayFreeBuyFormat'),
                      s.config->>'midwayFreeBuyFormat') AS fmt,
             COALESCE(s.config->>'guaranteedPrize', s.config->>'guarantee', '0')::numeric AS guarantee,
             COALESCE(NULLIF(s.time_zone, ''), 'UTC') AS zone,
             s.days_of_week, st.hhmm
        FROM public.tournament_schedules s
       CROSS JOIN LATERAL unnest(s.start_times_utc) AS st(hhmm)
       WHERE s.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
         AND s.active
         AND s.config ? 'midwayFreeBuyFormat'
    ), due AS (
      SELECT s.name, s.fmt, s.guarantee, ((dd.d + s.hhmm::time) AT TIME ZONE s.zone) AS starts
        FROM slots s
       CROSS JOIN LATERAL (
         SELECT (p_now AT TIME ZONE s.zone)::date + g AS d FROM generate_series(0, 3) g
       ) dd
       WHERE extract(dow FROM dd.d)::int = ANY (s.days_of_week)
    )
    SELECT due.name, due.fmt, due.guarantee, due.starts, ev.id, ev.guaranteed_prize, ev.add_on_available,
           ev.is_rebuy, ev.rebuy_cost, ev.buy_in_fee,
           CASE WHEN ev.id IS NULL THEN NULL ELSE public.fn_ca_midway_free_buy_format(ev.id) END AS got,
           COALESCE(ev.players, 0) AS players
      FROM due
      LEFT JOIN LATERAL (
        SELECT t.id, t.guaranteed_prize, t.add_on_available, t.is_rebuy, t.rebuy_cost, t.buy_in_fee,
               (SELECT count(*) FROM public.tournament_players tp WHERE tp.tournament_id = t.id) AS players
          FROM public.tournaments t
         WHERE t.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           AND t.name = due.name
           AND t.start_time = due.starts
           AND upper(COALESCE(t.status, '')) <> 'CANCELLED'
         ORDER BY t.created_at
         LIMIT 1
      ) ev ON true
     WHERE due.starts > p_now + interval '1 hour'
       AND due.starts <= p_now + interval '72 hours'
     ORDER BY due.starts, due.name
  LOOP
    -- Slots 48-72 hours out may not be spawned yet; only their format and
    -- settings are checked once they exist.
    IF r.id IS NULL AND r.starts > p_now + interval '48 hours' THEN
      NULL;
    ELSIF r.id IS NULL THEN
      a := a || jsonb_build_object(
        'rule', 'midway_free_buy_missing',
        'severity', CASE WHEN r.starts <= p_now + interval '12 hours' THEN 'critical' ELSE 'warning' END,
        'title', format('Midway %s for %s is not on the board', r.name,
                        to_char(r.starts AT TIME ZONE 'America/Chicago', 'Dy Mon DD HH12:MI AM')),
        'detail', jsonb_build_object('name', r.name, 'starts', r.starts, 'expected_format', r.fmt),
        'key', r.name || '@' || r.starts::text);
    ELSIF r.got IS DISTINCT FROM r.fmt THEN
      a := a || jsonb_build_object(
        'rule', 'midway_free_buy_wrong_format',
        -- With no entries it can still be reshaped, so it is urgent near the
        -- start; with entries the players' terms stand and it is a warning.
        'severity', CASE WHEN r.players = 0 AND r.starts <= p_now + interval '12 hours' THEN 'critical' ELSE 'warning' END,
        'title', format('Midway %s for %s is %s, not %s', r.name,
                        to_char(r.starts AT TIME ZONE 'America/Chicago', 'Dy Mon DD HH12:MI AM'),
                        COALESCE(r.got, 'no Free Buy format'), r.fmt),
        'detail', jsonb_build_object('tournament_id', r.id, 'name', r.name, 'starts', r.starts,
                                     'expected_format', r.fmt, 'format', r.got, 'players', r.players),
        'key', r.id::text);
    -- The format is right; its material money settings must be too.
    -- Add-ons: on for every rebuy event (owner 2026-12-07). An event that
    -- already has entries keeps the add-on terms it was posted with
    -- (20261208055653 never changes a registered or started event), so a
    -- missing add-on is reported only while the event can still be reshaped.
    ELSIF r.guaranteed_prize IS DISTINCT FROM r.guarantee
       OR (r.add_on_available IS DISTINCT FROM true AND r.players = 0)
       OR r.is_rebuy IS DISTINCT FROM true OR r.rebuy_cost IS DISTINCT FROM 1 OR COALESCE(r.buy_in_fee, 0) <> 0 THEN
      a := a || jsonb_build_object(
        'rule', 'midway_free_buy_wrong_settings',
        'severity', CASE WHEN r.players = 0 AND r.starts <= p_now + interval '12 hours' THEN 'critical' ELSE 'warning' END,
        'title', format('Midway %s for %s has the wrong settings (guarantee %s, add-ons %s, rebuy %s at %s, fee %s)', r.name,
                        to_char(r.starts AT TIME ZONE 'America/Chicago', 'Dy Mon DD HH12:MI AM'),
                        r.guaranteed_prize, CASE WHEN r.add_on_available THEN 'on' ELSE 'off' END,
                        CASE WHEN r.is_rebuy THEN 'on' ELSE 'off' END, r.rebuy_cost, r.buy_in_fee),
        'detail', jsonb_build_object('tournament_id', r.id, 'name', r.name, 'starts', r.starts,
                                     'guarantee', r.guaranteed_prize, 'expected_guarantee', r.guarantee,
                                     'add_ons', r.add_on_available, 'expected_add_ons', true,
                                     'rebuy', r.is_rebuy, 'rebuy_cost', r.rebuy_cost, 'fee', r.buy_in_fee,
                                     'players', r.players),
        'key', r.id::text || ':settings');
    END IF;
  END LOOP;

  -- Promo runway (owner 2026-11-05), one ledger window: the last 7 days.
  --   Category 'promo' is discretionary: the weekly Union Promo Disbursement,
  --   which pays out HALF of the wallet each week (20261016132743) and so can
  --   never empty it, and one-time credits such as the 2026-11-04 relaunch
  --   25s. It is reported, not projected. Everything else that leaves the
  --   wallet (Free Buy entries, game prizes, leaderboards) is recurring spend; what comes in (the Bad Beat Jackpot promo share - ledgered with
  --   no destination label, verified 2026-11-05 to land in this wallet - and
  --   unplayed Free Buy returns) is recurring income. The wallet is ledgered
  --   under the union id or its wallet row id.
  --   An owner allocation into a club's own promo wallet
  --   (to_label clubs.promo_balance) is discretionary too (2026-12-08): the
  --   only one in sixty days, 25,000 to one club on 2026-12-02, was projected
  --   as 3,571 a day of recurring spend for a week. It is reported, not
  --   projected, like the weekly disbursement.
  --   The reversal of a discretionary union promo disbursement credits the
  --   same wallet. The reversal writer identifies it by category and a
  --   dedicated idempotency-key prefix. Report it with the other one-time
  --   flows. A grant principal return follows its original funding debit. If
  --   its original funding cannot be proved, report it separately. Ordinary
  --   tournament refunds and jackpot income remain recurring.
  --   Runway = balance / ((recurring spend - recurring income) / 7 days).
  SELECT w.promo_wallet, w.id INTO v_balance, v_wallet_id
    FROM public.union_wallets w WHERE w.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid;
  SELECT COALESCE(sum(CASE WHEN l.from_label = 'union_wallets.promo_wallet' AND l.category <> 'promo'
                            AND l.to_label IS DISTINCT FROM 'clubs.promo_balance' THEN l.amount END), 0),
         COALESCE(sum(CASE WHEN l.from_label = 'union_wallets.promo_wallet' AND l.category = 'promo' THEN l.amount END), 0),
         COALESCE(sum(CASE WHEN l.from_label = 'union_wallets.promo_wallet' AND l.category <> 'promo'
                            AND l.to_label = 'clubs.promo_balance' THEN l.amount END), 0),
         COALESCE(sum(CASE WHEN l.from_label IS DISTINCT FROM 'union_wallets.promo_wallet'
                            AND credit.kind = 'recurring' THEN l.amount END), 0),
         COALESCE(sum(CASE WHEN l.from_label IS DISTINCT FROM 'union_wallets.promo_wallet'
                            AND credit.kind = 'disbursement_reversal' THEN l.amount END), 0),
         COALESCE(sum(CASE WHEN l.from_label IS DISTINCT FROM 'union_wallets.promo_wallet'
                            AND credit.kind = 'discretionary_principal' THEN l.amount END), 0),
         COALESCE(sum(CASE WHEN l.from_label IS DISTINCT FROM 'union_wallets.promo_wallet'
                            AND credit.kind = 'unclassified_principal' THEN l.amount END), 0)
    INTO v_spend7, v_disbursed7, v_club_alloc7, v_income7, v_promo_reversals7,
         v_discretionary_principal7, v_unclassified_principal7
    FROM public.chip_ledger l
   CROSS JOIN LATERAL (
     SELECT CASE
       WHEN l.category IS NOT DISTINCT FROM 'reversal'
         AND COALESCE(starts_with(l.idempotency_key, 'promo_reverse:'), false)
       THEN 'disbursement_reversal'
       WHEN l.category IS NOT DISTINCT FROM 'reversal'
         AND COALESCE(starts_with(l.idempotency_key, 'promo_principal_return:'), false)
       THEN COALESCE((
         -- Three unique point lookups, even when the grant predates the seven-day window.
         SELECT CASE
           WHEN origin.category = 'promo' OR origin.to_label = 'clubs.promo_balance'
             THEN 'discretionary_principal'
           WHEN origin.category IS NOT NULL THEN 'recurring'
         END
           FROM public.ca_promo_principal_return_receipts receipt
           JOIN public.ca_promo_play_through_grants grant_row ON grant_row.id = receipt.grant_id
           JOIN public.chip_ledger origin ON origin.id = grant_row.source_ledger_id
          WHERE receipt.ledger_id = l.id
            AND l.idempotency_key = 'promo_principal_return:' || receipt.id::text
            AND l.to_type = 'union_wallet' AND l.to_label = 'union_wallets.promo_wallet'
            AND l.to_entity_id IN ('fade0000-0000-0000-0000-000000000001'::uuid, v_wallet_id)
            AND receipt.amount = l.amount AND receipt.funded_from_type = 'union_wallet'
            AND receipt.funded_from_id IN ('fade0000-0000-0000-0000-000000000001'::uuid, v_wallet_id)
            AND grant_row.funded_from_type = 'union_wallet'
            AND grant_row.funded_from_id IN ('fade0000-0000-0000-0000-000000000001'::uuid, v_wallet_id)
            AND origin.from_type = 'union_wallet' AND origin.from_label = 'union_wallets.promo_wallet'
            AND origin.from_entity_id IN ('fade0000-0000-0000-0000-000000000001'::uuid, v_wallet_id)
            AND origin.status = 'posted' AND origin.created_at <= l.created_at
       ), 'unclassified_principal')
       ELSE 'recurring'
     END AS kind
   ) credit
   WHERE l.created_at > p_now - interval '7 days' AND l.created_at <= p_now
     AND ((l.from_label = 'union_wallets.promo_wallet'
           AND l.from_entity_id IN ('fade0000-0000-0000-0000-000000000001'::uuid, v_wallet_id))
       OR (l.to_label = 'union_wallets.promo_wallet'
           AND l.to_entity_id IN ('fade0000-0000-0000-0000-000000000001'::uuid, v_wallet_id))
       OR (l.to_label IS NULL AND l.from_type = 'bbj_pool' AND l.to_type = 'union_wallet'
           AND l.to_entity_id IN ('fade0000-0000-0000-0000-000000000001'::uuid, v_wallet_id)));
  v_rate := (v_spend7 - v_income7) / 7;
  IF v_balance IS NOT NULL AND v_rate > 0 THEN
    v_days := v_balance / v_rate;
    IF v_days < 30 THEN
      a := a || jsonb_build_object(
        'rule', 'midway_promo_runway_low',
        'severity', CASE WHEN v_days < 7 THEN 'critical' ELSE 'warning' END,
        'title', format('Midway promo funds cover about %s days of recurring spend (%s chips left, %s a day net)',
                        round(v_days), to_char(v_balance, 'FM999,999,990'), to_char(v_rate, 'FM999,999,990')),
        'detail', jsonb_build_object('balance', v_balance, 'spend_7d', v_spend7, 'income_7d', v_income7,
                                     'net_per_day', round(v_rate, 2), 'days_left', round(v_days, 1),
                                     'weekly_disbursement_7d', v_disbursed7,
                                     'club_promo_allocations_7d', v_club_alloc7,
                                     'promo_disbursement_reversals_7d', v_promo_reversals7,
                                     'discretionary_principal_returns_7d', v_discretionary_principal7,
                                     'unclassified_principal_returns_7d', v_unclassified_principal7,
                                     'rule', 'balance / ((7-day spend excluding the weekly half-wallet disbursement and owner allocations to club promo wallets - 7-day income excluding discretionary reversals and principal returns with discretionary or unproved funding) / 7); warn under 30 days, page under 7'),
        'key', 'midway_promo_runway:' || (p_now AT TIME ZONE 'America/Chicago')::date::text);
    END IF;
  END IF;

  RETURN a;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_midway_free_buy_watch(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_midway_free_buy_watch(timestamptz) TO service_role;

-- @probe-for: public.fn_sp_midway_free_buy_watch
DO $probe$
DECLARE result jsonb;
BEGIN
  result := public.fn_sp_midway_free_buy_watch('1970-01-01'::timestamptz);
  IF jsonb_typeof(result) IS DISTINCT FROM 'array'
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(result) item WHERE item->>'rule' IS DISTINCT FROM 'midway_free_buy_missing') THEN
    RAISE EXCEPTION 'MIDWAY_WATCH_EMPTY_WINDOW_PROBE_FAILED';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_sp_midway_free_buy_watch(timestamptz)'::regprocedure)
     IS DISTINCT FROM 'ed297fd6ad4b9b589024a8081f4a3e0d' THEN
    RAISE EXCEPTION 'MIDWAY_WATCH_POSTIMAGE_MISMATCH';
  END IF;
END $post$;
COMMIT;
