-- 20261208223345_the_midway_free_buy_watch_reads_the_schedules.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE MIDWAY FREE BUY WATCH READS THE SCHEDULES, NOT A COPY OF THEM
-- (2026-12-08). No balance moves, no table is locked, no tournament or
-- schedule row is touched.
--
-- WHAT WAS WRONG: public.fn_sp_midway_free_buy_watch(timestamptz) carried its
-- own VALUES list of the five daily slots (name, local time, format,
-- guarantee), written 2026-11-04. The schedules the engine spawns from
-- (public.tournament_schedules rows of the Midway Union whose config names a
-- midwayFreeBuyFormat) are the rule. When the owner changes a guarantee, a
-- start time, a day or a format there, the copy does not move: a correct
-- event is reported as having the wrong settings or format, a real slot at
-- the new time is never checked, and a slot that no longer exists is
-- reported "not on the board". It is the same defect class 20261208134440
-- fixed for the add-on expectation (a per-slot copy that went stale the day
-- the rule changed).
--
-- FIX:
--  1. public.fn_ca_midway_free_buy_format_key(text): the one mapping from a
--     schedule's config.midwayFreeBuyFormat to its format key (pko, aiof,
--     mystery, regular). fn_ca_midway_free_buy_slot_format(uuid) held that
--     mapping inline; it now calls this function, with the same answer for
--     every event, so the watch and the built-event guard cannot part.
--  2. The watch's slots are the active schedules themselves, read the way
--     the engine scheduler reads them (ScheduledTournamentService and
--     scheduleWallClock): event name config.name or the schedule name,
--     guarantee config.guaranteedPrize or config.guarantee, every entry of
--     start_times_utc as a wall-clock HH:MM on the schedule's own time_zone
--     calendar (UTC when none), on the days_of_week of that calendar
--     (0 = Sunday). Missing-slot, wrong-format, wrong-settings and runway
--     rules, their severities and their keys are unchanged (a missing slot
--     keys on name@start, an event on its id), so existing digest items do
--     not churn. No event id appears in the code.
--
-- MEASURED BEFORE (production, 2026-12-08 22:3x UTC, pg_temp read): the five
-- active schedules give the same 15 slots in the next 72 hours as the old
-- list, every one posted, with the same format and guarantee, and the
-- installed watch reports no slot item; the new body agrees.
--
-- HARDENING: tests/the-midway-free-buy-watch-expects-the-rule-not-a-copy.law.test.ts
-- now refuses a slot list (VALUES rows of names and times) in the newest
-- watch, requires it to read tournament_schedules and the shared format key,
-- and requires fn_ca_midway_free_buy_slot_format to use the same key.
--
-- periodic-work: none added.
--
-- @live-proof: (SELECT md5(prosrc) = '05ff7860e818ad972efba302ec608c72' FROM pg_proc WHERE oid = 'public.fn_sp_midway_free_buy_watch(timestamptz)'::regprocedure) AND (SELECT md5(prosrc) = '83cda16591f9ce2966d076ff4d7fb598' FROM pg_proc WHERE oid = 'public.fn_ca_midway_free_buy_slot_format(uuid)'::regprocedure) AND jsonb_typeof(public.fn_sp_midway_free_buy_watch()) = 'array'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_sp_midway_free_buy_watch(timestamptz)'::regprocedure)
     IS DISTINCT FROM '1d26492e70b70d7aff18656c990ba8ef' THEN
    RAISE EXCEPTION 'MIDWAY_WATCH_PREIMAGE_DRIFT fn_sp_midway_free_buy_watch(timestamptz)';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_ca_midway_free_buy_slot_format(uuid)'::regprocedure)
     IS DISTINCT FROM '320502c8f5c97e853956824ed2b02a74' THEN
    RAISE EXCEPTION 'MIDWAY_SLOT_FORMAT_PREIMAGE_DRIFT fn_ca_midway_free_buy_slot_format(uuid)';
  END IF;
  IF to_regprocedure('public.fn_ca_midway_free_buy_format_key(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'MIDWAY_FORMAT_KEY_ALREADY_EXISTS fn_ca_midway_free_buy_format_key(text)';
  END IF;
END $pre$;

-- The one mapping from a schedule's config.midwayFreeBuyFormat to its format
-- key. Mirrors midwayFreeBuySlotFormatOf in server/src/tournament/midwayFreeBuyPolicy.ts.
CREATE FUNCTION public.fn_ca_midway_free_buy_format_key(p_config_format text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT CASE p_config_format
   WHEN 'promo-pko-v1' THEN 'pko'
   WHEN 'midway-free-buy-aiof-v1' THEN 'aiof'
   WHEN 'midway-free-buy-mystery-v1' THEN 'mystery'
   WHEN 'midway-free-buy-regular-v1' THEN 'regular' END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_free_buy_format_key(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_free_buy_format_key(text) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_midway_free_buy_slot_format(p_tournament_id uuid)
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT public.fn_ca_midway_free_buy_format_key(s.config->>'midwayFreeBuyFormat')
 FROM public.tournaments t JOIN public.tournament_schedules s ON s.id=t.schedule_id
 WHERE t.id=p_tournament_id
   AND (t.union_id='fade0000-0000-0000-0000-000000000001'::uuid
        OR t.club_id='fade0000-0000-0000-0000-000000000001'::uuid)
   AND t.free_buy;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_free_buy_slot_format(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_free_buy_slot_format(uuid) TO service_role;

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
  --   Runway = balance / ((recurring spend - recurring income) / 7 days).
  SELECT w.promo_wallet, w.id INTO v_balance, v_wallet_id
    FROM public.union_wallets w WHERE w.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid;
  SELECT COALESCE(sum(CASE WHEN l.from_label = 'union_wallets.promo_wallet' AND l.category <> 'promo'
                            AND l.to_label IS DISTINCT FROM 'clubs.promo_balance' THEN l.amount END), 0),
         COALESCE(sum(CASE WHEN l.from_label = 'union_wallets.promo_wallet' AND l.category = 'promo' THEN l.amount END), 0),
         COALESCE(sum(CASE WHEN l.from_label = 'union_wallets.promo_wallet' AND l.category <> 'promo'
                            AND l.to_label = 'clubs.promo_balance' THEN l.amount END), 0),
         COALESCE(sum(CASE WHEN l.from_label IS DISTINCT FROM 'union_wallets.promo_wallet' THEN l.amount END), 0)
    INTO v_spend7, v_disbursed7, v_club_alloc7, v_income7
    FROM public.chip_ledger l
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
                                     'rule', 'balance / ((7-day spend excluding the weekly half-wallet disbursement and owner allocations to club promo wallets - 7-day income) / 7); warn under 30 days, page under 7'),
        'key', 'midway_promo_runway:' || (p_now AT TIME ZONE 'America/Chicago')::date::text);
    END IF;
  END IF;

  RETURN a;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_sp_midway_free_buy_watch(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_midway_free_buy_watch(timestamptz) TO service_role;

-- @probe-for: public.fn_sp_midway_free_buy_watch
-- The probe runs the new body at an instant with no events and no ledger
-- rows (1970), so it executes every branch's SQL without reading a live
-- production window inside the install transaction. Every slot the active
-- schedules give for that board is "not on the board"; nothing can be a
-- settings or runway item. The format key must map all four formats.
DO $probe_midway_watch$
DECLARE
  v jsonb;
BEGIN
  IF public.fn_ca_midway_free_buy_format_key('promo-pko-v1') IS DISTINCT FROM 'pko'
     OR public.fn_ca_midway_free_buy_format_key('midway-free-buy-aiof-v1') IS DISTINCT FROM 'aiof'
     OR public.fn_ca_midway_free_buy_format_key('midway-free-buy-mystery-v1') IS DISTINCT FROM 'mystery'
     OR public.fn_ca_midway_free_buy_format_key('midway-free-buy-regular-v1') IS DISTINCT FROM 'regular'
     OR public.fn_ca_midway_free_buy_format_key('not-a-format') IS NOT NULL THEN
    RAISE EXCEPTION 'MIDWAY_FORMAT_KEY_PROBE mapping is wrong';
  END IF;
  v := public.fn_sp_midway_free_buy_watch('1970-01-01 00:00:00+00'::timestamptz);
  IF jsonb_typeof(v) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'MIDWAY_WATCH_PROBE not an array: %', jsonb_typeof(v);
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v) AS w(x)
     WHERE w.x->>'rule' IS DISTINCT FROM 'midway_free_buy_missing'
  ) THEN
    RAISE EXCEPTION 'MIDWAY_WATCH_PROBE an empty board must report only missing slots: %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_midway_watch$;

DO $post$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_sp_midway_free_buy_watch(timestamptz)'::regprocedure)
     IS DISTINCT FROM '05ff7860e818ad972efba302ec608c72' THEN
    RAISE EXCEPTION 'MIDWAY_WATCH_POSTIMAGE_MISMATCH fn_sp_midway_free_buy_watch(timestamptz)';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_ca_midway_free_buy_slot_format(uuid)'::regprocedure)
     IS DISTINCT FROM '83cda16591f9ce2966d076ff4d7fb598' THEN
    RAISE EXCEPTION 'MIDWAY_SLOT_FORMAT_POSTIMAGE_MISMATCH fn_ca_midway_free_buy_slot_format(uuid)';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_ca_midway_free_buy_format_key(text)'::regprocedure)
     IS DISTINCT FROM '1a5190e6af02b95f76c115e1234e4f95' THEN
    RAISE EXCEPTION 'MIDWAY_FORMAT_KEY_POSTIMAGE_MISMATCH fn_ca_midway_free_buy_format_key(text)';
  END IF;
END $post$;

COMMIT;
