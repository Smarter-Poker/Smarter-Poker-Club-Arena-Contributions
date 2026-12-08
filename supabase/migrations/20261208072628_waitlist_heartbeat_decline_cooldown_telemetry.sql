-- @live-proof: (EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'cash_game_waitlist' AND column_name = 'last_heartbeat_at') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'cash_game_waitlist' AND column_name = 'keep_other_waitlists') AND to_regprocedure('public.fn_cash_waitlist_heartbeat()') IS NOT NULL AND to_regprocedure('public.fn_decline_cash_seat_offer(uuid,text)') IS NOT NULL AND position('buyin_opened' IN pg_get_functiondef('public.fn_cash_seat_receipt(uuid,timestamptz,text,text)'::regprocedure)) > 0 AND position('waitlist_cooldown' IN pg_get_functiondef('public.fn_cash_game_join(uuid)'::regprocedure)) > 0 AND position('keep_other_waitlists' IN pg_get_functiondef('public.fn_seat_insert_cancel_waitlist()'::regprocedure)) > 0 AND position('last_heartbeat_at' IN pg_get_functiondef('public.fn_sweep_stale_waitlists(interval,interval)'::regprocedure)) > 0 AND position('last_heartbeat_at' IN pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure)) > 0)
-- 20261208072628_waitlist_heartbeat_decline_cooldown_telemetry.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- CASH GAME WAITLIST LIFECYCLE HARDENING (2026-12-08):
--   1. Ghost / disconnected waiter pruning:
--      - Add cash_game_waitlist.last_heartbeat_at (NOT NULL DEFAULT now()).
--      - Add public.fn_cash_waitlist_heartbeat() for authenticated clients to
--        refresh last_heartbeat_at on their waiting rows.
--      - Auto-cancel non-horse waiting rows with last_heartbeat_at older than
--        10 minutes in both fn_sweep_stale_waitlists and
--        fn_cash_cluster_tick_uncapped. Horses (profiles.is_horse = true) are
--        never pruned by browser heartbeat.
--   2. Instant seat release on decline / cancel:
--      - Add public.fn_decline_cash_seat_offer(p_table_id, p_reason) to
--        release active notified/waiting holds for auth.uid() on p_table_id
--        (table_waitlist + matching cash_game_waitlist), record stage =
--        'declined' in smarter_private.cash_seat_receipts, and immediately
--        promote waiter #2 via fn_offer_open_seat(p_table_id).
--   3. Auto-cancel other waitlists on seat-in ("First Seat Wins"):
--      - Add cash_game_waitlist.keep_other_waitlists (NOT NULL DEFAULT false).
--      - Extend fn_seat_insert_cancel_waitlist() so when a human sits at a
--        cash table, the same game's waitlist row is marked 'seated' and any
--        other waiting cash_game_waitlist rows for that user_id are cancelled
--        unless keep_other_waitlists = true.
--   4. Consecutive-timeout anti-stall cooldown:
--      - In fn_cash_game_join(p_game_id), before queuing a human into
--        cash_game_waitlist, check smarter_private.cash_seat_receipts over the
--        last 10 minutes: if the last 2 terminal offer_ended rows for this
--        user + game were expired_unseen / expired / expired_seen_not_accepted
--        with no seated/accepted receipt since, and the latest was < 120s ago,
--        return { ok: false, error: 'waitlist_cooldown', cooldown_seconds }.
--   5. End-to-end funnel telemetry:
--      - Extend smarter_private.cash_seat_receipts CHECK constraints and
--        public.fn_cash_seat_receipt so stages buyin_opened, seated, declined,
--        and insufficient_chips are accepted cleanly alongside existing stages.

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- 1 & 3. Additive columns on public.cash_game_waitlist
-- ---------------------------------------------------------------------------
ALTER TABLE public.cash_game_waitlist
  ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now();

ALTER TABLE public.cash_game_waitlist
  ADD COLUMN IF NOT EXISTS keep_other_waitlists BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- 5. Extend smarter_private.cash_seat_receipts constraints for funnel stages
-- ---------------------------------------------------------------------------
ALTER TABLE smarter_private.cash_seat_receipts
  DROP CONSTRAINT IF EXISTS cash_seat_receipts_stage_check;

ALTER TABLE smarter_private.cash_seat_receipts
  ADD CONSTRAINT cash_seat_receipts_stage_check CHECK (
    stage = ANY (ARRAY[
      'requested'::text,
      'offered'::text,
      'delivered'::text,
      'displayed'::text,
      'buyin_opened'::text,
      'buy_in_submitted'::text,
      'buy_in_refused'::text,
      'seated'::text,
      'declined'::text,
      'insufficient_chips'::text,
      'offer_ended'::text,
      'ended'::text
    ])
  ) NOT VALID;

ALTER TABLE smarter_private.cash_seat_receipts
  VALIDATE CONSTRAINT cash_seat_receipts_stage_check;

ALTER TABLE smarter_private.cash_seat_receipts
  DROP CONSTRAINT IF EXISTS cash_seat_receipts_reason_check;

ALTER TABLE smarter_private.cash_seat_receipts
  ADD CONSTRAINT cash_seat_receipts_reason_check CHECK (
    reason IS NULL OR reason = ANY (ARRAY[
      'seated'::text,
      'expired_unoffered'::text,
      'expired_unseen'::text,
      'expired_seen_not_accepted'::text,
      'declined'::text,
      'insufficient_funds'::text,
      'insufficient_chips'::text,
      'cancelled_by_player'::text,
      'cancelled_by_platform'::text,
      'superseded'::text,
      'table_closed'::text,
      'other'::text
    ])
  ) NOT VALID;

ALTER TABLE smarter_private.cash_seat_receipts
  VALIDATE CONSTRAINT cash_seat_receipts_reason_check;

ALTER TABLE smarter_private.cash_seat_receipts
  DROP CONSTRAINT IF EXISTS cash_seat_receipts_check;

ALTER TABLE smarter_private.cash_seat_receipts
  ADD CONSTRAINT cash_seat_receipts_check CHECK (
    ((stage = ANY (ARRAY['offer_ended'::text, 'ended'::text])) = (reason IS NOT NULL))
    OR (stage = ANY (ARRAY['buy_in_refused'::text, 'declined'::text, 'insufficient_chips'::text]))
  ) NOT VALID;

ALTER TABLE smarter_private.cash_seat_receipts
  VALIDATE CONSTRAINT cash_seat_receipts_check;

-- ---------------------------------------------------------------------------
-- 1a. public.fn_cash_waitlist_heartbeat()
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_cash_waitlist_heartbeat()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_n   integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  END IF;

  UPDATE public.cash_game_waitlist
     SET last_heartbeat_at = now(),
         updated_at = now()
   WHERE user_id = v_uid
     AND status = 'waiting';
  GET DIAGNOSTICS v_n = ROW_COUNT;

  RETURN jsonb_build_object('ok', true, 'updated', v_n);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_waitlist_heartbeat() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cash_waitlist_heartbeat() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. public.fn_decline_cash_seat_offer(p_table_id uuid, p_reason text)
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
  IF v_game_id IS NOT NULL THEN
    UPDATE public.cash_game_waitlist
       SET status = 'cancelled',
           updated_at = now()
     WHERE game_id = v_game_id
       AND user_id = v_uid
       AND status IN ('waiting', 'notified');
    GET DIAGNOSTICS v_released_game = ROW_COUNT;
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
-- 3. public.fn_seat_insert_cancel_waitlist() - First Seat Wins
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_seat_insert_cancel_waitlist()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_game_id       uuid;
  v_tournament_id uuid;
BEGIN
  UPDATE public.table_waitlist
     SET status = 'seated'
   WHERE table_id = NEW.table_id
     AND user_id  = NEW.user_id
     AND status IN ('waiting', 'notified');

  IF NEW.user_id IS NOT NULL AND NEW.left_at IS NULL THEN
    SELECT t.cluster_id, t.tournament_id
      INTO v_game_id, v_tournament_id
      FROM public.tables t
     WHERE t.id = NEW.table_id;

    IF v_tournament_id IS NULL THEN
      IF v_game_id IS NOT NULL THEN
        UPDATE public.cash_game_waitlist
           SET status = 'seated',
               updated_at = now()
         WHERE game_id = v_game_id
           AND user_id = NEW.user_id
           AND status IN ('waiting', 'notified');
      END IF;

      -- First Seat Wins: when a player sits at a cash table, cancel any other
      -- waiting rows in cash_game_waitlist unless opted into
      -- keep_other_waitlists = true.
      UPDATE public.cash_game_waitlist
         SET status = 'cancelled',
             updated_at = now()
       WHERE user_id = NEW.user_id
         AND status = 'waiting'
         AND (v_game_id IS NULL OR game_id <> v_game_id)
         AND coalesce(keep_other_waitlists, false) = false;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 1b. public.fn_sweep_stale_waitlists - prune disconnected human waiters
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_sweep_stale_waitlists(
  p_offer_ttl interval DEFAULT '00:01:00'::interval,
  p_entry_ttl interval DEFAULT '24:00:00'::interval
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_offers_expired  int := 0;
  v_entries_expired int := 0;
  v_seated_retired  int := 0;
  v_ghosts_pruned   int := 0;
  v_reoffered       int := 0;
  v_tables          uuid[] := '{}';
  v_tid             uuid;
  v_res             jsonb;
BEGIN
  -- 1. LAPSED OFFERS. Judged by the row's own hold_expires_at, falling back to
  --    notified_at + TTL for rows written before the hold column existed.
  WITH dead AS (
    UPDATE public.table_waitlist w
       SET status = 'expired'
     WHERE w.status = 'notified'
       AND COALESCE(w.hold_expires_at, w.notified_at + p_offer_ttl) < now()
    RETURNING w.user_id, w.table_id
  )
  -- A lapsed hold is not a notification (Dan 2026-10-14).
  SELECT (SELECT count(*) FROM dead),
         COALESCE((SELECT array_agg(DISTINCT d.table_id) FROM dead d), '{}')
    INTO v_offers_expired, v_tables;

  -- 2. ABANDONED PLACES IN LINE.
  UPDATE public.table_waitlist
     SET status = 'expired'
   WHERE status = 'waiting'
     AND created_at < now() - p_entry_ttl;
  GET DIAGNOSTICS v_entries_expired = ROW_COUNT;

  -- 2b. GHOST / DISCONNECTED HUMAN WAITERS (2026-12-08): auto-cancel non-horse
  --     waiting rows in cash_game_waitlist whose last_heartbeat_at is older
  --     than 10 minutes. Horses are never pruned by browser heartbeat.
  UPDATE public.cash_game_waitlist w
     SET status = 'cancelled',
         updated_at = now()
   WHERE w.status = 'waiting'
     AND w.last_heartbeat_at < now() - interval '10 minutes'
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = w.user_id
          AND coalesce(p.is_horse, false) = true
     );
  GET DIAGNOSTICS v_ghosts_pruned = ROW_COUNT;

  -- 3. ALREADY SITTING.
  UPDATE public.table_waitlist w
     SET status = 'seated'
   WHERE w.status = 'waiting'
     AND EXISTS (
       SELECT 1 FROM public.table_seats s
        WHERE s.table_id = w.table_id
          AND s.left_at IS NULL
          AND s.user_id = w.user_id
     );
  GET DIAGNOSTICS v_seated_retired = ROW_COUNT;

  -- 4. STALLED QUEUES. Any table with people waiting and no live hold is a
  --    queue that is not moving. Include the tables we just expired an offer
  --    on, so the "went to the next player" notification is true.
  SELECT COALESCE(array_agg(DISTINCT tid), '{}')
    INTO v_tables
    FROM (
      SELECT unnest(v_tables) AS tid
      UNION
      SELECT w.table_id
        FROM public.table_waitlist w
       WHERE w.status = 'waiting'
         AND NOT EXISTS (
           SELECT 1 FROM public.table_waitlist h
            WHERE h.table_id = w.table_id
              AND h.status = 'notified'
              AND COALESCE(h.hold_expires_at, h.notified_at + p_offer_ttl) > now()
         )
       LIMIT 200
    ) s;

  -- 5. ADVANCE THE QUEUE through the ONE function that makes an offer.
  FOREACH v_tid IN ARRAY v_tables LOOP
    v_res := public.fn_offer_open_seat(v_tid, p_offer_ttl, p_entry_ttl);
    IF COALESCE((v_res ->> 'ok')::boolean, false) THEN
      v_reoffered := v_reoffered + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'offers_expired', v_offers_expired,
    'entries_expired', v_entries_expired,
    'ghosts_pruned', v_ghosts_pruned,
    'seated_retired', v_seated_retired,
    'seats_reoffered', v_reoffered,
    'tables_scanned', COALESCE(array_length(v_tables, 1), 0)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_sweep_stale_waitlists(interval, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sweep_stale_waitlists(interval, interval) TO service_role;

-- ---------------------------------------------------------------------------
-- 1c. public.fn_cash_cluster_tick_uncapped - prune disconnected human waiters
-- ---------------------------------------------------------------------------
DO $tick$
DECLARE
  s text;
  n text;
  anchor constant text := $a$  UPDATE public.cash_game_waitlist w SET status = 'expired', updated_at = v_now
   WHERE w.game_id = g.id AND w.status = 'notified' AND w.updated_at < v_now - interval '3 minutes';$a$;
  repl constant text := $r$  UPDATE public.cash_game_waitlist w SET status = 'expired', updated_at = v_now
   WHERE w.game_id = g.id AND w.status = 'notified' AND w.updated_at < v_now - interval '3 minutes';
  -- GHOST WAITER PRUNING (2026-12-08): auto-cancel disconnected human waiting
  -- rows whose last_heartbeat_at is older than 10 minutes. Horses are never
  -- pruned by browser heartbeat.
  UPDATE public.cash_game_waitlist w SET status = 'cancelled', updated_at = v_now
   WHERE w.game_id = g.id AND w.status = 'waiting'
     AND w.last_heartbeat_at < v_now - interval '10 minutes'
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = w.user_id AND coalesce(p.is_horse, false) = true);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n > 0 THEN v_actions := v_actions || jsonb_build_object('ghost_waiters_pruned', v_n); END IF;$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure);
  IF position('ghost_waiters_pruned' IN s) = 0 THEN
    IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
      RAISE EXCEPTION 'ghost_waiter_pruning_tick_anchor_missing';
    END IF;
    n := replace(s, anchor, repl);
    EXECUTE n;
  END IF;
END $tick$;

-- ---------------------------------------------------------------------------
-- 4. public.fn_cash_game_join - consecutive-timeout anti-stall cooldown
-- ---------------------------------------------------------------------------
DO $join$
DECLARE
  s text;
  n text;
  decl_anchor constant text := $da$  v_need numeric;
  v_never_moves boolean := false;$da$;
  decl_repl constant text := $dr$  v_need numeric;
  v_never_moves boolean := false;
  v_is_horse boolean := false;
  v_recent_terminal integer := 0;
  v_recent_expired integer := 0;
  v_last_expired_at timestamptz;
  v_cooldown_seconds integer;$dr$;
  body_anchor constant text := $ba$  -- Nothing open anywhere: hold the place. One live row per game per player.
  INSERT INTO public.cash_game_waitlist (game_id, user_id, status)
  VALUES (g.id, v_uid, 'waiting')
  ON CONFLICT DO NOTHING;$ba$;
  body_repl constant text := $br$  -- CONSECUTIVE-TIMEOUT ANTI-STALL COOLDOWN (2026-12-08): before queuing a
  -- human into cash_game_waitlist, check smarter_private.cash_seat_receipts
  -- for this user + game over the last 10 minutes. If the last 2 terminal
  -- offer_ended rows were expired_unseen / expired / expired_seen_not_accepted
  -- with no seated/accepted receipt since, and the most recent was < 120s ago,
  -- return waitlist_cooldown instead of re-queuing.
  SELECT coalesce(p.is_horse, false) INTO v_is_horse
    FROM public.profiles p WHERE p.id = v_uid;
  IF NOT coalesce(v_is_horse, false) THEN
    SELECT count(*),
           count(*) FILTER (WHERE r.reason IN ('expired_unseen', 'expired', 'expired_seen_not_accepted')),
           max(r.at)
      INTO v_recent_terminal, v_recent_expired, v_last_expired_at
      FROM (
        SELECT r.reason, r.at
          FROM smarter_private.cash_seat_receipts r
         WHERE r.user_id = v_uid
           AND r.game_id = g.id
           AND r.at >= now() - interval '10 minutes'
           AND r.stage = 'offer_ended'
           AND r.reason IS DISTINCT FROM 'superseded'
         ORDER BY r.at DESC, r.id DESC
         LIMIT 2
      ) r;
    IF v_recent_terminal = 2
       AND v_recent_expired = 2
       AND v_last_expired_at > now() - interval '120 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM smarter_private.cash_seat_receipts r2
          WHERE r2.user_id = v_uid
            AND r2.game_id = g.id
            AND r2.at >= v_last_expired_at
            AND (r2.stage = 'seated' OR r2.reason IN ('seated', 'accepted'))
       ) THEN
      v_cooldown_seconds := GREATEST(
        1,
        CEIL(EXTRACT(EPOCH FROM (v_last_expired_at + interval '120 seconds' - now())))::integer
      );
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'waitlist_cooldown',
        'cooldown_seconds', v_cooldown_seconds
      );
    END IF;
  END IF;

  -- Nothing open anywhere: hold the place. One live row per game per player.
  INSERT INTO public.cash_game_waitlist (game_id, user_id, status, last_heartbeat_at)
  VALUES (g.id, v_uid, 'waiting', now())
  ON CONFLICT DO NOTHING;
  UPDATE public.cash_game_waitlist
     SET last_heartbeat_at = now(),
         updated_at = now()
   WHERE game_id = g.id
     AND user_id = v_uid
     AND status = 'waiting';$br$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_game_join(uuid)'::regprocedure);
  IF position('waitlist_cooldown' IN s) = 0 THEN
    IF (length(s) - length(replace(s, decl_anchor, ''))) / length(decl_anchor) <> 1 THEN
      RAISE EXCEPTION 'waitlist_cooldown_join_decl_anchor_missing';
    END IF;
    IF (length(s) - length(replace(s, body_anchor, ''))) / length(body_anchor) <> 1 THEN
      RAISE EXCEPTION 'waitlist_cooldown_join_body_anchor_missing';
    END IF;
    n := replace(replace(s, decl_anchor, decl_repl), body_anchor, body_repl);
    EXECUTE n;
  END IF;
END $join$;

-- ---------------------------------------------------------------------------
-- 5b. public.fn_cash_seat_receipt - accept buyin_opened, seated, declined,
--     insufficient_chips cleanly
-- ---------------------------------------------------------------------------
DO $receipt$
DECLARE
  s text;
  n text;
  anchor constant text := $a$  IF p_stage IS NULL OR p_stage NOT IN ('delivered', 'displayed', 'buy_in_submitted', 'buy_in_refused') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_stage');
  END IF;
  IF p_stage = 'buy_in_refused' THEN
    IF p_reason IS NULL OR p_reason NOT IN ('insufficient_funds', 'other') THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_reason');
    END IF;
  ELSIF p_reason IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_reason');
  END IF;$a$;
  repl constant text := $r$  IF p_stage IS NULL OR p_stage NOT IN (
    'delivered',
    'displayed',
    'buyin_opened',
    'buy_in_submitted',
    'buy_in_refused',
    'seated',
    'declined',
    'insufficient_chips'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_stage');
  END IF;
  IF p_stage = 'buy_in_refused' THEN
    IF p_reason IS NULL OR p_reason NOT IN ('insufficient_funds', 'insufficient_chips', 'other') THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_reason');
    END IF;
  ELSIF p_stage IN ('declined', 'insufficient_chips') THEN
    IF p_reason IS NOT NULL AND p_reason NOT IN (
      'declined', 'insufficient_funds', 'insufficient_chips', 'cancelled_by_player', 'other'
    ) THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_reason');
    END IF;
  ELSIF p_reason IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_reason');
  END IF;$r$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_seat_receipt(uuid,timestamptz,text,text)'::regprocedure);
  IF position('buyin_opened' IN s) = 0 THEN
    IF (length(s) - length(replace(s, anchor, ''))) / length(anchor) <> 1 THEN
      RAISE EXCEPTION 'cash_seat_receipt_stage_anchor_missing';
    END IF;
    n := replace(s, anchor, repl);
    EXECUTE n;
  END IF;
END $receipt$;

-- ---------------------------------------------------------------------------
-- Pre-commit execution probes (every non-trigger SECURITY DEFINER function)
-- ---------------------------------------------------------------------------

-- @probe-for: public.fn_cash_waitlist_heartbeat
DO $probe$
BEGIN
  PERFORM public.fn_cash_waitlist_heartbeat();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_decline_cash_seat_offer
DO $probe$
BEGIN
  PERFORM public.fn_decline_cash_seat_offer(gen_random_uuid(), 'declined');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_sweep_stale_waitlists
DO $probe$
BEGIN
  PERFORM public.fn_sweep_stale_waitlists('1 minute'::interval, '24 hours'::interval);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_cluster_tick_uncapped
DO $probe$
BEGIN
  PERFORM public.fn_cash_cluster_tick_uncapped(gen_random_uuid(), 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_game_join
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  BEGIN
    PERFORM public.fn_cash_game_join(gen_random_uuid());
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'GAME_NOT_FOUND:%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_seat_receipt
DO $probe$
BEGIN
  PERFORM public.fn_cash_seat_receipt(gen_random_uuid(), now(), 'buyin_opened', NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
