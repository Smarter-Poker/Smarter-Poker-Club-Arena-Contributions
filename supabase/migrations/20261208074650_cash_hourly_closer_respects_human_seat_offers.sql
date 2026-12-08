-- 20261208074650_cash_hourly_closer_respects_human_seat_offers
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-08 07:46:50 UTC.
--
-- CASH HOURLY CLOSER RESPECTS ACTIVE HUMAN SEAT OFFERS ON THE SAME TABLE LOCK
-- (2026-12-08).
--
-- Previously, the hourly closer (fn_cash_hourly_table_close) and its census
-- (fn_cash_hourly_table_census) checked only seated humans and departure dwell,
-- so a table could be closed after a human received an active waitlist seat
-- offer (table_waitlist.status = 'notified' and hold unexpired) before their
-- buy-in completed.
--
-- This migration:
--   1. Updates public.fn_cash_hourly_table_census() to count any active human
--      seat offer on table_waitlist as human-protected (including shared
--      Lightning cluster protection).
--   2. Updates public.fn_cash_hourly_table_close() to refuse closing a table
--      that holds an active human seat offer (checked both in fast-path and
--      after acquiring FOR NO KEY UPDATE NOWAIT on public.tables).
--   3. Adds a BEFORE INSERT OR UPDATE trigger on public.table_waitlist so
--      creating or refreshing a 'notified' offer acquires FOR NO KEY UPDATE on
--      public.tables and refuses closed tables - serializing offer, refresh,
--      and hourly close on the exact same table row lock.
--
-- periodic-work: none added.
--
-- @live-proof: COALESCE((SELECT position('table_waitlist' IN pg_get_functiondef('public.fn_cash_hourly_table_census()'::regprocedure)) > 0 AND position('table_waitlist' IN pg_get_functiondef('public.fn_cash_hourly_table_close(uuid,uuid,text,uuid)'::regprocedure)) > 0 AND EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'public.table_waitlist'::regclass AND t.tgname = 'trg_ca_table_waitlist_offer_locks_table' AND NOT t.tgisinternal)), false)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Verify exact live preimages of census and closer before updating.
DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_census()'::regprocedure))
     IS DISTINCT FROM '7ccccec48694e133d191314636be26b2'
  THEN
    RAISE EXCEPTION 'CASH_HOURLY_CENSUS_PREIMAGE_CHANGED';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_hourly_table_close(uuid,uuid,text,uuid)'::regprocedure))
     IS DISTINCT FROM '8e95989fffdb5ad8fe15a5b7072190f3'
  THEN
    RAISE EXCEPTION 'CASH_HOURLY_CLOSE_PREIMAGE_CHANGED';
  END IF;
END
$preimage$;

-- 2. Update fn_cash_hourly_table_census() to protect tables with an active
--    human seat offer (status = 'notified', hold unexpired).
CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_census()
 RETURNS TABLE(table_id uuid, occupied bigint, humans bigint, opened_at timestamp with time zone)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
 WITH base AS (
  SELECT t.id AS table_id,
         t.cluster_id,
         count(*)::bigint AS occupied,
         (count(*) FILTER (WHERE p.is_horse IS DISTINCT FROM true))::bigint AS direct_humans,
         coalesce(t.last_human_seen_at > clock_timestamp() - public.fn_cash_human_departure_dwell(t.id), false) AS human_dwell,
         EXISTS (
           SELECT 1
           FROM public.table_waitlist w
           LEFT JOIN public.profiles wp ON wp.id = w.user_id
           WHERE w.table_id = t.id
             AND w.status = 'notified'
             AND (w.hold_expires_at IS NULL OR w.hold_expires_at > clock_timestamp())
             AND wp.is_horse IS DISTINCT FROM true
         ) AS human_offer,
         coalesce(t.live_at, t.opened_at, t.created_at) AS opened_at
  FROM public.table_seats s
  JOIN public.tables t ON t.id = s.table_id
  LEFT JOIN public.profiles p ON p.id = s.user_id
  WHERE s.left_at IS NULL
    AND t.tournament_id IS NULL
    AND NOT coalesce(t.is_spins, false)
    AND NOT coalesce(t.is_template, false)
    AND NOT coalesce(t.is_deleted, false)
    AND t.status IN ('waiting', 'running')
  GROUP BY t.id
 ),
 lightning_clusters AS (
  SELECT g.id FROM public.cash_games g WHERE g.cluster_mode = 'lightning'
 )
 SELECT b.table_id,
        b.occupied,
        greatest(
          b.direct_humans,
          CASE WHEN b.human_dwell OR b.human_offer THEN 1::bigint ELSE 0::bigint END,
          CASE WHEN lc.id IS NOT NULL
               AND bool_or(b.direct_humans > 0 OR b.human_dwell OR b.human_offer) OVER (PARTITION BY b.cluster_id)
               THEN 1::bigint ELSE 0::bigint END
        ) AS humans,
        b.opened_at
 FROM base b
 LEFT JOIN lightning_clusters lc ON lc.id = b.cluster_id;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_census() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_census() TO service_role;

-- 3. Patch fn_cash_hourly_table_close() to check for an active human offer in
--    fast-path and again after locking public.tables FOR NO KEY UPDATE NOWAIT.
DO $patch_close$
DECLARE
  v_src text;
  v_orig text := $before$  OR EXISTS(SELECT 1 FROM public.table_seats hs LEFT JOIN public.profiles hp ON hp.id=hs.user_id
            WHERE hs.table_id=p_table_id AND hs.left_at IS NULL AND hp.is_horse IS DISTINCT FROM true) THEN$before$;
  v_repl text := $after$  OR EXISTS(SELECT 1 FROM public.table_seats hs LEFT JOIN public.profiles hp ON hp.id=hs.user_id
            WHERE hs.table_id=p_table_id AND hs.left_at IS NULL AND hp.is_horse IS DISTINCT FROM true)
  OR EXISTS(SELECT 1 FROM public.table_waitlist hw LEFT JOIN public.profiles hwp ON hwp.id=hw.user_id
            WHERE hw.table_id=p_table_id AND hw.status='notified'
              AND (hw.hold_expires_at IS NULL OR hw.hold_expires_at>clock_timestamp())
              AND hwp.is_horse IS DISTINCT FROM true) THEN$after$;
  v_lock_orig text := $lbefore$ PERFORM 1 FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE NOWAIT;$lbefore$;
  v_lock_repl text := $lafter$ PERFORM 1 FROM public.tables WHERE id=p_table_id FOR NO KEY UPDATE NOWAIT;
 IF EXISTS(SELECT 1 FROM public.table_waitlist hw LEFT JOIN public.profiles hwp ON hwp.id=hw.user_id
           WHERE hw.table_id=p_table_id AND hw.status='notified'
             AND (hw.hold_expires_at IS NULL OR hw.hold_expires_at>clock_timestamp())
             AND hwp.is_horse IS DISTINCT FROM true) THEN
  RETURN jsonb_build_object('closed',false,'reason','human_seat_offer_reserved'); END IF;$lafter$;
BEGIN
  v_src := pg_get_functiondef('public.fn_cash_hourly_table_close(uuid,uuid,text,uuid)'::regprocedure);
  IF (length(v_src) - length(replace(v_src, v_orig, ''))) / length(v_orig) <> 1
     OR (length(v_src) - length(replace(v_src, v_lock_orig, ''))) / length(v_lock_orig) <> 1
  THEN
    RAISE EXCEPTION 'CASH_HOURLY_CLOSE_ANCHOR_CHANGED';
  END IF;
  v_src := replace(replace(v_src, v_orig, v_repl), v_lock_orig, v_lock_repl);
  EXECUTE v_src;
END
$patch_close$;

REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_close(uuid,uuid,text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_close(uuid,uuid,text,uuid) TO service_role;

-- 4. Serialize waitlist seat offers and refreshes on the exact same
--    public.tables FOR NO KEY UPDATE lock that fn_cash_hourly_table_close uses.
CREATE OR REPLACE FUNCTION smarter_private.fn_ca_table_waitlist_offer_locks_table()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_status text;
  v_lifecycle text;
  v_deleted boolean;
BEGIN
  IF NEW.status = 'notified' AND (
    TG_OP = 'INSERT'
    OR OLD.status IS DISTINCT FROM 'notified'
    OR NEW.hold_expires_at IS DISTINCT FROM OLD.hold_expires_at
    OR NEW.notified_at IS DISTINCT FROM OLD.notified_at
  ) THEN
    SELECT t.status::text, t.lifecycle::text, coalesce(t.is_deleted, false)
      INTO v_status, v_lifecycle, v_deleted
      FROM public.tables t
     WHERE t.id = NEW.table_id
     FOR NO KEY UPDATE;
    IF NOT FOUND OR v_deleted OR v_status IN ('closed', 'deleted') OR coalesce(v_lifecycle, '') = 'closed' THEN
      RAISE EXCEPTION 'WAITLIST_OFFER_TABLE_CLOSED: table % is closed and cannot issue or refresh a seat offer', NEW.table_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_table_waitlist_offer_locks_table() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_ca_table_waitlist_offer_locks_table ON public.table_waitlist;
CREATE TRIGGER trg_ca_table_waitlist_offer_locks_table
  BEFORE INSERT OR UPDATE ON public.table_waitlist
  FOR EACH ROW
  EXECUTE FUNCTION smarter_private.fn_ca_table_waitlist_offer_locks_table();

-- @probe-for: public.fn_cash_hourly_table_close
DO $probe$
DECLARE v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_res := public.fn_cash_hourly_table_close(
    '00000000-0000-4000-8000-000000000001'::uuid,
    '00000000-0000-4000-8000-000000000002'::uuid,
    'probe-instance',
    '00000000-0000-4000-8000-000000000003'::uuid
  );
  IF v_res->>'reason' IS DISTINCT FROM 'not_cash' THEN
    RAISE EXCEPTION 'probe_unexpected_close_result: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
