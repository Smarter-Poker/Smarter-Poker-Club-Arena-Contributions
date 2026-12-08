-- 20261208134440_the_midway_free_buy_watch_expects_the_addon_rule_and_project.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- NEEDS YOUR ATTENTION, 2026-12-08: SEVEN MIDWAY ITEMS, TWO SOURCE DEFECTS IN
-- public.fn_sp_midway_free_buy_watch(timestamptz). No balance moves, no table
-- is locked, no tournament row is touched.
--
-- 1. SIX "Midway <slot> Free Buy has the wrong settings (... add-ons t ...)"
--    ITEMS (Midday, Afternoon and Midnight for 2026-12-09 and 2026-12-10).
--    WHAT WAS TRUE: the six events are correct. Owner 2026-12-07: every rebuy
--    tournament includes an add-on. 20261208055653 turned add-ons on for the
--    Midday, Afternoon and Midnight Free Buy schedules and for their posted
--    events with no entries, and the engine policy
--    (server/src/tournament/midwayFreeBuyPolicy.ts) says the same.
--    WHY IT BROKE: the watch kept its own per-slot copy of the add-on
--    expectation (false for the pko and aiof slots, written 2026-11-05) and
--    nothing tied that copy to the rule. The rule changed, the copy did not,
--    and every event the rule fixed was reported as wrong.
--    FIX: the slot table no longer carries an add-on column. The expectation
--    is the rule itself: a Midway Free Buy is a rebuy event, so its add-on is
--    on. An event that already has entries keeps the add-on terms it was
--    posted with (20261208055653 never changes a registered or started
--    event), so a missing add-on is reported only while the event has no
--    entries and can still be reshaped. Guarantee, rebuy, rebuy cost and fee
--    are checked exactly as before. The title prints on/off, not t/f.
--
-- 2. "Midway promo funds cover about 18 days of recurring spend".
--    WHAT WAS TRUE (chip_ledger, 2026-11-23 to 2026-12-08): recurring spend
--    from the promo wallet is steady at about 1,550 to 1,800 a day (Free Buy
--    promo heads about 1,250, entries at cutoff about 250, game and
--    leaderboard prizes the rest). Recurring income (the Bad Beat Jackpot
--    promo share) fell from 6,500 to 8,100 a day through 2026-12-02 to 1,200
--    to 1,700 a day from 2026-12-04, when 20261203194215 (owner 2026-12-03,
--    cash tables follow human play) cut horse-only cash tables from 477 to
--    112 table-hours a weekday. That part of the alert is real and is the
--    owner's to rule on; this file does not change any payout, price or
--    disbursement.
--    WHY THE NUMBER WAS WRONG: the 7-day window also held one owner
--    allocation of 25,000 from the union promo wallet into KINGS CLUB's own
--    promo wallet (2026-12-02 21:19 UTC, to_label clubs.promo_balance, the
--    only such transfer in sixty days). The formula projected it as 3,571 a
--    day of recurring spend, two thirds of the "spend" it reported.
--    FIX: an allocation into a club promo wallet is classified with the
--    weekly disbursement as discretionary: reported in the item's detail
--    (club_promo_allocations_7d), not projected. The WHERE clause and its
--    three leg shapes are unchanged, so the partial index
--    idx_chip_ledger_union_promo_runway_legs (20261107203405) still serves
--    the read; to_label is in its INCLUDE list.
--
-- HARDENING: tests/the-midway-free-buy-watch-expects-the-rule-not-a-copy.law.test.ts
-- reads the newest definition of the watch and refuses a per-slot add-on
-- expectation, an add-on check that ignores standing entries, and a runway
-- that projects a club promo allocation; it also keeps the engine policy's
-- four formats on add-ons so the rule and its reader cannot part again.
--
-- periodic-work: none added.
--
-- @live-proof: (SELECT md5(prosrc) = '1d26492e70b70d7aff18656c990ba8ef' FROM pg_proc WHERE oid = 'public.fn_sp_midway_free_buy_watch(timestamptz)'::regprocedure) AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.fn_sp_midway_free_buy_watch()) AS w(x) WHERE w.x->>'rule' = 'midway_free_buy_wrong_settings' AND COALESCE((w.x->'detail'->>'add_ons')::boolean, false) AND (w.x->'detail'->>'guarantee')::numeric = (w.x->'detail'->>'expected_guarantee')::numeric AND COALESCE((w.x->'detail'->>'rebuy')::boolean, false) AND (w.x->'detail'->>'rebuy_cost')::numeric = 1 AND COALESCE((w.x->'detail'->>'fee')::numeric, 0) = 0)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- The body rewritten here is the one 20261105233756 installed; refuse if
-- production holds anything else.
DO $pre$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.fn_sp_midway_free_buy_watch(timestamptz)'::regprocedure)
     IS DISTINCT FROM '8fa551cca52e2053857ac1bab99ed942' THEN
    RAISE EXCEPTION 'MIDWAY_WATCH_PREIMAGE_DRIFT fn_sp_midway_free_buy_watch(timestamptz)';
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
  v_club_alloc7 numeric;
  v_rate numeric;
  v_days numeric;
BEGIN
  -- The five daily slots (owner 2026-11-04), America/Chicago. A slot carries
  -- no add-on expectation of its own: every Midway Free Buy is a rebuy event,
  -- and every rebuy tournament includes an add-on (owner 2026-12-07,
  -- 20261208055653), so the expectation is that one rule, read off the
  -- event's own is_rebuy below. A per-slot copy went stale the day the rule
  -- changed and reported six correct events as wrong.
  FOR r IN
    WITH slots(name, local_time, fmt, guarantee) AS (
      VALUES ('Morning Free Buy (NLH)',    time '08:30', 'regular', 250::numeric),
             ('Midday Free Buy (NLH)',     time '12:30', 'pko',     0::numeric),
             ('Afternoon Free Buy (NLH)',  time '16:30', 'aiof',    500::numeric),
             ('Prime Time Free Buy (NLH)', time '20:30', 'mystery', 0::numeric),
             ('Midnight Free Buy (NLH)',   time '00:30', 'pko',     0::numeric)
    ), days AS (
      SELECT (p_now AT TIME ZONE 'America/Chicago')::date + g AS d FROM generate_series(0, 3) g
    ), due AS (
      SELECT s.name, s.fmt, s.guarantee, ((dd.d + s.local_time) AT TIME ZONE 'America/Chicago') AS starts
        FROM slots s CROSS JOIN days dd
    )
    SELECT due.name, COALESCE(ev.slot_fmt, due.fmt) AS fmt, due.guarantee, due.starts, ev.id, ev.guaranteed_prize, ev.add_on_available,
           ev.is_rebuy, ev.rebuy_cost, ev.buy_in_fee,
           CASE WHEN ev.id IS NULL THEN NULL ELSE public.fn_ca_midway_free_buy_format(ev.id) END AS got,
           COALESCE(ev.players, 0) AS players
      FROM due
      LEFT JOIN LATERAL (
        SELECT t.id, t.guaranteed_prize, t.add_on_available, t.is_rebuy, t.rebuy_cost, t.buy_in_fee,
               public.fn_ca_midway_free_buy_slot_format(t.id) AS slot_fmt,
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
     ORDER BY due.starts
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
-- production window inside the install transaction (migration-cost-shape,
-- PR #12217). Every slot of an empty board is "not on the board"; nothing can
-- be a settings or runway item. The live answer is the @live-proof above.
DO $probe_midway_watch$
DECLARE
  v jsonb;
BEGIN
  v := public.fn_sp_midway_free_buy_watch('1970-01-01 00:00:00+00'::timestamptz);
  IF jsonb_typeof(v) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'MIDWAY_WATCH_PROBE not an array: %', jsonb_typeof(v);
  END IF;
  IF jsonb_array_length(v) = 0 OR EXISTS (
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
     IS DISTINCT FROM '1d26492e70b70d7aff18656c990ba8ef' THEN
    RAISE EXCEPTION 'MIDWAY_WATCH_POSTIMAGE_MISMATCH fn_sp_midway_free_buy_watch(timestamptz)';
  END IF;
END $post$;

COMMIT;
