-- @live-proof: (position('app.cash_waitlist_end_reason' IN pg_get_functiondef('public.fn_decline_cash_seat_offer(uuid,text)'::regprocedure)) > 0 AND position('app.cash_waitlist_end_reason' IN pg_get_functiondef('smarter_private.fn_cash_seat_receipts_from_request()'::regprocedure)) > 0)
-- 20261208125040_waitlist_decline_end_reason.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- PRESERVE DECLINE / INSUFFICIENT-CHIPS END REASON ON CLUSTERED WAITLISTS:
--   In 20261208072628_waitlist_heartbeat_decline_cooldown_telemetry.sql,
--   public.fn_decline_cash_seat_offer(p_table_id, p_reason) recorded
--   stage = 'declined' with reason = v_reason, then updated
--   public.cash_game_waitlist SET status = 'cancelled'. That UPDATE fired
--   trigger zz_cash_seat_receipts_request (smarter_private.fn_cash_seat_receipts_from_request),
--   which unconditionally classified NEW.status = 'cancelled' with
--   auth.uid() = NEW.user_id as reason = 'cancelled_by_player', overwriting
--   'declined', 'insufficient_funds', and 'insufficient_chips' in
--   fn_cash_seat_service_report.humans.end_reasons for game_queue requests.
--
--   Fix:
--   1. In public.fn_decline_cash_seat_offer, set transaction-local GUC
--      'app.cash_waitlist_end_reason' to v_reason immediately before updating
--      public.cash_game_waitlist and clear it to '' immediately after (and on
--      exception) so it never leaks to any subsequent statement in the same
--      transaction.
--   2. In smarter_private.fn_cash_seat_receipts_from_request, when
--      NEW.status = 'cancelled', honor NULLIF(current_setting('app.cash_waitlist_end_reason', true), '')
--      when it is in ('declined', 'insufficient_funds', 'insufficient_chips',
--      'cancelled_by_player') before falling back to 'cancelled_by_player' /
--      'cancelled_by_platform'.

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- 1. public.fn_decline_cash_seat_offer(p_table_id uuid, p_reason text)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_decline_cash_seat_offer(
  p_table_id uuid,
  p_reason   text DEFAULT 'declined'::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid            uuid := auth.uid();
  v_game_id        uuid;
  v_reason         text;
  v_offer          public.table_waitlist%ROWTYPE;
  v_off            smarter_private.cash_seat_receipts%ROWTYPE;
  v_released_table integer := 0;
  v_released_game  integer := 0;
  v_promoted       jsonb := jsonb_build_object('ok', false, 'reason', 'not_attempted');
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  END IF;
  IF p_table_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_table');
  END IF;

  v_reason := CASE
    WHEN p_reason IN ('declined', 'insufficient_funds', 'insufficient_chips', 'cancelled_by_player', 'other')
      THEN p_reason
    ELSE 'declined'
  END;

  SELECT t.cluster_id INTO v_game_id
    FROM public.tables t
   WHERE t.id = p_table_id;

  -- Capture active offer before releasing so we can write the declined receipt.
  SELECT w.* INTO v_offer
    FROM public.table_waitlist w
   WHERE w.table_id = p_table_id
     AND w.user_id = v_uid
     AND w.status = 'notified'
   ORDER BY w.notified_at DESC NULLS LAST
   LIMIT 1;

  IF FOUND AND v_offer.notified_at IS NOT NULL THEN
    BEGIN
      SELECT r.* INTO v_off
        FROM smarter_private.cash_seat_receipts r
       WHERE r.offer_id = v_offer.id
         AND r.offered_at = v_offer.notified_at
         AND r.stage = 'offered'
       LIMIT 1;
      IF FOUND THEN
        INSERT INTO smarter_private.cash_seat_receipts
          (request_id, request_kind, offer_id, offered_at, user_id, is_horse,
           game_id, table_id, stage, reason, source)
        VALUES
          (v_off.request_id, v_off.request_kind, v_off.offer_id, v_off.offered_at,
           v_uid, v_off.is_horse, v_off.game_id, v_off.table_id,
           'declined', v_reason, 'client')
        ON CONFLICT DO NOTHING;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Telemetry never blocks releasing a declined seat hold.
      NULL;
    END;
  END IF;

  -- Release any active table_waitlist hold/entry for this user on p_table_id.
  UPDATE public.table_waitlist
     SET status = 'left',
         hold_expires_at = NULL
   WHERE table_id = p_table_id
     AND user_id = v_uid
     AND status IN ('waiting', 'notified');
  GET DIAGNOSTICS v_released_table = ROW_COUNT;

  -- Also retire any matching game-level waitlist entry for this user + game.
  -- Pass v_reason via transaction-local GUC so zz_cash_seat_receipts_request
  -- records the exact decline/insufficient_* reason on stage = 'ended', then
  -- reset immediately so it never leaks to subsequent statements.
  IF v_game_id IS NOT NULL THEN
    PERFORM set_config('app.cash_waitlist_end_reason', v_reason, true);
    BEGIN
      UPDATE public.cash_game_waitlist
         SET status = 'cancelled',
             updated_at = now()
       WHERE game_id = v_game_id
         AND user_id = v_uid
         AND status IN ('waiting', 'notified');
      GET DIAGNOSTICS v_released_game = ROW_COUNT;
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.cash_waitlist_end_reason', '', true);
      RAISE;
    END;
    PERFORM set_config('app.cash_waitlist_end_reason', '', true);
  END IF;

  -- Immediately promote waiter #2 on p_table_id in < 1s.
  BEGIN
    v_promoted := public.fn_offer_open_seat(p_table_id);
  EXCEPTION WHEN OTHERS THEN
    v_promoted := jsonb_build_object('ok', false, 'reason', 'promote_error');
  END;

  RETURN jsonb_build_object(
    'ok', true,
    'table_id', p_table_id,
    'reason', v_reason,
    'released_table_holds', v_released_table,
    'released_game_rows', v_released_game,
    'promoted', v_promoted
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_decline_cash_seat_offer(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_decline_cash_seat_offer(uuid, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. smarter_private.fn_cash_seat_receipts_from_request()
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.fn_cash_seat_receipts_from_request()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_horse      boolean;
  v_reason     text;
  v_open       boolean;
  v_guc_reason text;
BEGIN
  BEGIN
    SELECT coalesce(p.is_horse, false) INTO v_horse FROM public.profiles p WHERE p.id = NEW.user_id;
    v_horse := coalesce(v_horse, false);
    IF TG_OP = 'INSERT' THEN
      INSERT INTO smarter_private.cash_seat_receipts
        (request_id, request_kind, user_id, is_horse, game_id, stage, source, at)
      VALUES (NEW.id, 'game_queue', NEW.user_id, v_horse, NEW.game_id, 'requested', 'server',
              coalesce(NEW.created_at, clock_timestamp()))
      ON CONFLICT DO NOTHING;
      -- Retention, bounded and in-band: no job of its own.
      DELETE FROM smarter_private.cash_seat_receipts
       WHERE id IN (SELECT r.id FROM smarter_private.cash_seat_receipts r
                     WHERE r.at < now() - interval '30 days' - interval '1 minute'
                     ORDER BY r.at LIMIT 20);
    END IF;
    v_open := NEW.status IN ('waiting', 'notified');
    IF NOT v_open AND (TG_OP = 'INSERT' OR OLD.status IN ('waiting', 'notified')) THEN
      v_guc_reason := NULLIF(current_setting('app.cash_waitlist_end_reason', true), '');
      v_reason := CASE
        WHEN NEW.status = 'seated' THEN 'seated'
        WHEN EXISTS (SELECT 1 FROM public.cash_games g WHERE g.id = NEW.game_id
                      AND (NOT g.enabled OR g.closed_at IS NOT NULL)) THEN 'table_closed'
        WHEN NEW.status = 'cancelled'
             AND v_guc_reason IN ('declined', 'insufficient_funds', 'insufficient_chips', 'cancelled_by_player')
          THEN v_guc_reason
        WHEN NEW.status = 'cancelled' AND auth.uid() IS NOT DISTINCT FROM NEW.user_id THEN 'cancelled_by_player'
        WHEN NEW.status = 'cancelled' THEN 'cancelled_by_platform'
        WHEN NEW.status = 'expired' THEN (
          SELECT CASE
            WHEN count(*) FILTER (WHERE r.stage = 'offered') = 0 THEN 'expired_unoffered'
            WHEN bool_or(r.stage = 'buy_in_refused' AND r.reason = 'insufficient_funds') THEN 'insufficient_funds'
            WHEN bool_or(r.stage = 'displayed') THEN 'expired_seen_not_accepted'
            WHEN bool_or(r.stage = 'offer_ended' AND r.reason = 'declined') THEN 'declined'
            ELSE 'expired_unseen' END
            FROM smarter_private.cash_seat_receipts r WHERE r.request_id = NEW.id)
        ELSE 'cancelled_by_platform'
      END;
      INSERT INTO smarter_private.cash_seat_receipts
        (request_id, request_kind, user_id, is_horse, game_id, stage, reason, source)
      VALUES (NEW.id, 'game_queue', NEW.user_id, v_horse, NEW.game_id, 'ended', v_reason, 'server')
      ON CONFLICT DO NOTHING;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION smarter_private.fn_cash_seat_receipts_from_request() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Pre-commit execution probe (every non-trigger SECURITY DEFINER function)
-- ---------------------------------------------------------------------------

-- @probe-for: public.fn_decline_cash_seat_offer
DO $probe$
BEGIN
  PERFORM public.fn_decline_cash_seat_offer(gen_random_uuid(), 'declined');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
