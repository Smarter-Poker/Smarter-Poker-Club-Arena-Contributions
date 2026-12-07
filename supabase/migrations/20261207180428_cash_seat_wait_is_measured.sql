-- 20261207180428_cash_seat_wait_is_measured.sql
--
-- HOW LONG A PERSON WAITS FOR A CASH SEAT, MEASURED END TO END (2026-12-07).
--
-- An audit of expired human cash requests found every one had exactly one
-- recorded table offer, a median of 8.9 s to that offer and a p95 of 127.3 s,
-- and nothing that said whether the player's phone ever showed the offer or
-- why the request ended. The cash horse-only table caps (20261207045821) are
-- judged on whether they make anybody wait, so the wait has to be measured.
--
-- WHAT THIS ADDS (measurement only; nobody is seated differently):
--
--   smarter_private.cash_seat_receipts   append-only, one row per stage:
--       requested -> offered -> delivered -> displayed -> buy_in_submitted
--       (-> buy_in_refused) -> offer_ended -> ended
--     keyed by ONE request id carried through the whole journey:
--       game_queue  the cash_game_waitlist row (Join Game queued the player)
--       join_hold   the table_waitlist hold Join Game wrote at once
--       table_list  the table_waitlist row of a table-specific list
--     Every request ends exactly once (unique index on request_id for the
--     'ended' stage) with one reason: seated, expired_unoffered,
--     expired_unseen, expired_seen_not_accepted, declined,
--     insufficient_funds, cancelled_by_player, cancelled_by_platform,
--     superseded, table_closed.
--
--   Server stages are written by AFTER ROW triggers on public.table_waitlist
--   and public.cash_game_waitlist, inside the same transaction as the write
--   that caused them, whichever function made it (Join Game, the open-seat
--   offer, the cluster tick, the buy-in, the stale sweeps). No queue function
--   is replaced, so nothing about who is offered a seat, in what order or how
--   fast changes. The triggers never refuse: an error inside one is caught and
--   dropped, because a measurement must never cost a player a seat.
--
--   public.fn_cash_seat_receipt(offer, offered_at, stage, reason) is the one
--   door a browser has: the caller's OWN live offer only (auth.uid() must own
--   the table_waitlist row), the exact offer generation (its notified_at),
--   at most one row per offer and stage (idempotent), 'displayed' only while
--   the hold is still open, and at most 30 client receipts a minute a player.
--
--   public.fn_cash_seat_service_report(p_from, p_to) is the read-only report:
--   counts, percentiles (time to offer, to display, to seat), end reasons, by
--   Chicago hour and by game. People and horses are reported side by side;
--   the owner's question is the 'humans' section. service_role only.
--
-- NO foreign keys (rule 7), no new cron, no Realtime change, no hot-table lock
-- beyond the SHARE ROW EXCLUSIVE a CREATE TRIGGER takes on the two waitlist
-- tables, held for milliseconds under a 2 s lock_timeout. Retention: rows
-- older than 30 days are pruned 20 at a time by the request writer itself,
-- the same 30 days as cash_cluster_events and the seat occupancy history.
--
-- SWITCH OFF: `ALTER TABLE public.table_waitlist DISABLE TRIGGER
-- zz_cash_seat_receipts_offer; ALTER TABLE public.cash_game_waitlist DISABLE
-- TRIGGER zz_cash_seat_receipts_request;` stops all server recording; the
-- client calls then answer `no_offer_record` harmlessly. Undo entirely by
-- dropping the two triggers, the four functions and the table.

-- @live-proof: to_regclass('smarter_private.cash_seat_receipts') IS NOT NULL AND to_regprocedure('public.fn_cash_seat_receipt(uuid,timestamptz,text,text)') IS NOT NULL AND to_regprocedure('public.fn_cash_seat_service_report(timestamptz,timestamptz)') IS NOT NULL AND (SELECT count(*) FROM pg_trigger WHERE tgname IN ('zz_cash_seat_receipts_offer', 'zz_cash_seat_receipts_request') AND tgenabled = 'O') = 2

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $guard$
BEGIN
  -- Nothing here replaces an existing function or table.
  IF to_regclass('smarter_private.cash_seat_receipts') IS NOT NULL
     OR to_regprocedure('public.fn_cash_seat_receipt(uuid,timestamptz,text,text)') IS NOT NULL
     OR to_regprocedure('public.fn_cash_seat_service_report(timestamptz,timestamptz)') IS NOT NULL
     OR to_regprocedure('smarter_private.fn_cash_seat_receipts_from_offer()') IS NOT NULL
     OR to_regprocedure('smarter_private.fn_cash_seat_receipts_from_request()') IS NOT NULL THEN
    RAISE EXCEPTION 'cash_seat_receipts_already_installed';
  END IF;
END $guard$;

CREATE TABLE smarter_private.cash_seat_receipts (
  id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id   uuid        NOT NULL,
  request_kind text        NOT NULL CHECK (request_kind IN ('game_queue', 'join_hold', 'table_list')),
  offer_id     uuid,
  offered_at   timestamptz,
  user_id      uuid        NOT NULL,
  is_horse     boolean     NOT NULL,
  game_id      uuid,
  table_id     uuid,
  stage        text        NOT NULL CHECK (stage IN (
                 'requested', 'offered', 'delivered', 'displayed',
                 'buy_in_submitted', 'buy_in_refused', 'offer_ended', 'ended')),
  reason       text        CHECK (reason IS NULL OR reason IN (
                 'seated', 'expired_unoffered', 'expired_unseen',
                 'expired_seen_not_accepted', 'declined', 'insufficient_funds',
                 'cancelled_by_player', 'cancelled_by_platform', 'superseded',
                 'table_closed', 'other')),
  source       text        NOT NULL CHECK (source IN ('server', 'client')),
  at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((stage IN ('offer_ended', 'ended')) = (reason IS NOT NULL) OR stage = 'buy_in_refused'),
  CHECK ((stage IN ('requested', 'ended')) OR offer_id IS NOT NULL)
);
-- One row per request, stage and offer generation: duplicates are no-ops.
CREATE UNIQUE INDEX cash_seat_receipts_once_uidx
  ON smarter_private.cash_seat_receipts (request_id, stage, offer_id, offered_at) NULLS NOT DISTINCT;
-- EVERY REQUEST ENDS EXACTLY ONCE.
CREATE UNIQUE INDEX cash_seat_receipts_one_end_uidx
  ON smarter_private.cash_seat_receipts (request_id) WHERE stage = 'ended';
CREATE INDEX cash_seat_receipts_offer_idx
  ON smarter_private.cash_seat_receipts (offer_id, offered_at) WHERE offer_id IS NOT NULL;
CREATE INDEX cash_seat_receipts_at_idx ON smarter_private.cash_seat_receipts (at);
CREATE INDEX cash_seat_receipts_client_rate_idx
  ON smarter_private.cash_seat_receipts (user_id, at) WHERE source = 'client';
ALTER TABLE smarter_private.cash_seat_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.cash_seat_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON smarter_private.cash_seat_receipts TO service_role;

CREATE FUNCTION smarter_private.fn_cash_seat_receipts_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  -- Append-only. Only the 30-day retention may remove a row.
  IF TG_OP = 'DELETE' AND OLD.at < now() - interval '30 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'cash_seat_receipts_is_append_only' USING ERRCODE = '55000';
END $function$;
REVOKE ALL ON FUNCTION smarter_private.fn_cash_seat_receipts_immutable() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER cash_seat_receipts_append_only
  BEFORE UPDATE OR DELETE ON smarter_private.cash_seat_receipts
  FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_cash_seat_receipts_immutable();
CREATE TRIGGER cash_seat_receipts_no_truncate
  BEFORE TRUNCATE ON smarter_private.cash_seat_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION smarter_private.fn_cash_seat_receipts_immutable();

-- The end reason of an offer that lapsed or was taken away. Reads only this
-- offer's own receipts and the table row by primary key.
CREATE FUNCTION smarter_private.fn_cash_seat_offer_end_reason(
  p_old_status text, p_new_status text, p_offer_id uuid, p_offered_at timestamptz,
  p_hold_expires_at timestamptz, p_table_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE
    WHEN p_new_status = 'seated' THEN 'seated'
    WHEN p_new_status = 'left' THEN 'declined'
    WHEN EXISTS (SELECT 1 FROM public.tables t WHERE t.id = p_table_id
                  AND (t.lifecycle = 'closed' OR coalesce(t.is_deleted, false))) THEN 'table_closed'
    WHEN p_new_status = 'expired' AND p_hold_expires_at IS NOT NULL AND p_hold_expires_at > now()
      THEN 'superseded'   -- taken away before its deadline: the one-hold-per-game rule moved it
    WHEN p_new_status = 'expired' AND EXISTS (
      SELECT 1 FROM smarter_private.cash_seat_receipts r
       WHERE r.offer_id = p_offer_id AND r.offered_at = p_offered_at
         AND r.stage = 'buy_in_refused' AND r.reason = 'insufficient_funds') THEN 'insufficient_funds'
    WHEN p_new_status = 'expired' AND EXISTS (
      SELECT 1 FROM smarter_private.cash_seat_receipts r
       WHERE r.offer_id = p_offer_id AND r.offered_at = p_offered_at AND r.stage = 'displayed')
      THEN 'expired_seen_not_accepted'
    WHEN p_new_status = 'expired' THEN 'expired_unseen'
    ELSE 'cancelled_by_platform'
  END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_cash_seat_offer_end_reason(text,text,uuid,timestamptz,timestamptz,uuid)
  FROM PUBLIC, anon, authenticated;

-- table_waitlist: an offer starts (a row becomes 'notified', or a notified row
-- gets a new notified_at) and an offer ends (a notified row stops being
-- notified, or is deleted). Also the start of a table-specific list request.
CREATE FUNCTION smarter_private.fn_cash_seat_receipts_from_offer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_row     public.table_waitlist%ROWTYPE;
  v_game    uuid;
  v_horse   boolean;
  v_req     uuid;
  v_kind    text;
  v_reason  text;
  v_end_old boolean := false;
  v_start   boolean := false;
  v_tournament boolean := false;
BEGIN
  BEGIN
    IF TG_OP = 'DELETE' THEN v_row := OLD; ELSE v_row := NEW; END IF;
    SELECT t.cluster_id, t.tournament_id IS NOT NULL INTO v_game, v_tournament
      FROM public.tables t WHERE t.id = v_row.table_id;
    IF coalesce(v_tournament, false) THEN RETURN NULL; END IF;
    SELECT coalesce(p.is_horse, false) INTO v_horse FROM public.profiles p WHERE p.id = v_row.user_id;
    v_horse := coalesce(v_horse, false);

    IF TG_OP = 'INSERT' AND NEW.status = 'waiting' AND coalesce(NEW.position, 0) > 0 THEN
      -- A table-specific list join. Position 0 rows are written by the
      -- platform on a game queue's behalf and belong to that request.
      INSERT INTO smarter_private.cash_seat_receipts
        (request_id, request_kind, user_id, is_horse, game_id, table_id, stage, source, at)
      VALUES (NEW.id, 'table_list', NEW.user_id, v_horse, v_game, NEW.table_id, 'requested', 'server',
              coalesce(NEW.created_at, clock_timestamp()))
      ON CONFLICT DO NOTHING;
    END IF;

    IF TG_OP <> 'INSERT' AND OLD.status = 'notified' AND OLD.notified_at IS NOT NULL THEN
      v_end_old := TG_OP = 'DELETE' OR NEW.status IS DISTINCT FROM 'notified'
                   OR NEW.notified_at IS DISTINCT FROM OLD.notified_at;
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.status = 'notified' AND NEW.notified_at IS NOT NULL THEN
      v_start := TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'notified'
                 OR NEW.notified_at IS DISTINCT FROM OLD.notified_at;
    END IF;

    IF v_end_old THEN
      SELECT r.request_id, r.request_kind INTO v_req, v_kind
        FROM smarter_private.cash_seat_receipts r
       WHERE r.offer_id = OLD.id AND r.offered_at = OLD.notified_at AND r.stage = 'offered'
       LIMIT 1;
      IF v_req IS NOT NULL THEN
        v_reason := CASE
          WHEN TG_OP = 'DELETE' THEN 'cancelled_by_platform'
          WHEN NEW.status = 'notified' THEN 'superseded'   -- a fresh hold replaced this one
          ELSE smarter_private.fn_cash_seat_offer_end_reason(
                 OLD.status, NEW.status, OLD.id, OLD.notified_at, OLD.hold_expires_at, OLD.table_id)
        END;
        INSERT INTO smarter_private.cash_seat_receipts
          (request_id, request_kind, offer_id, offered_at, user_id, is_horse, game_id, table_id,
           stage, reason, source)
        VALUES (v_req, v_kind, OLD.id, OLD.notified_at, OLD.user_id, v_horse, v_game, OLD.table_id,
                'offer_ended', v_reason, 'server')
        ON CONFLICT DO NOTHING;
        -- A request that IS this hold ends with it, unless the hold was
        -- refreshed in place (the same request continues on the new
        -- generation). A game queue request ends when its queue row ends,
        -- except that a seat ends it at once.
        IF v_reason = 'seated'
           OR (v_kind <> 'game_queue'
               AND (TG_OP = 'DELETE' OR NEW.status IS DISTINCT FROM 'notified')) THEN
          INSERT INTO smarter_private.cash_seat_receipts
            (request_id, request_kind, user_id, is_horse, game_id, table_id, stage, reason, source)
          VALUES (v_req, v_kind, OLD.user_id, v_horse, v_game, OLD.table_id, 'ended', v_reason, 'server')
          ON CONFLICT DO NOTHING;
        END IF;
      END IF;
    END IF;

    IF v_start THEN
      v_req := NULL;
      IF v_game IS NOT NULL THEN
        SELECT w.id INTO v_req FROM public.cash_game_waitlist w
         WHERE w.game_id = v_game AND w.user_id = NEW.user_id AND w.status IN ('waiting', 'notified')
         LIMIT 1;
      END IF;
      IF v_req IS NOT NULL THEN
        v_kind := 'game_queue';
      ELSIF TG_OP = 'UPDATE' AND OLD.status = 'notified' THEN
        -- The same hold refreshed in place: same request as before.
        SELECT r.request_id, r.request_kind INTO v_req, v_kind
          FROM smarter_private.cash_seat_receipts r
         WHERE r.offer_id = NEW.id AND r.stage = 'offered'
         ORDER BY r.offered_at DESC LIMIT 1;
      END IF;
      IF v_req IS NULL THEN
        v_req := NEW.id;
        v_kind := CASE WHEN coalesce(NEW.position, 0) > 0 THEN 'table_list' ELSE 'join_hold' END;
        INSERT INTO smarter_private.cash_seat_receipts
          (request_id, request_kind, user_id, is_horse, game_id, table_id, stage, source, at)
        VALUES (v_req, v_kind, NEW.user_id, v_horse, v_game, NEW.table_id, 'requested', 'server',
                CASE WHEN v_kind = 'table_list' THEN coalesce(NEW.created_at, NEW.notified_at)
                     ELSE NEW.notified_at END)
        ON CONFLICT DO NOTHING;
      END IF;
      INSERT INTO smarter_private.cash_seat_receipts
        (request_id, request_kind, offer_id, offered_at, user_id, is_horse, game_id, table_id, stage, source, at)
      VALUES (v_req, v_kind, NEW.id, NEW.notified_at, NEW.user_id, v_horse, v_game, NEW.table_id,
              'offered', 'server', NEW.notified_at)
      ON CONFLICT DO NOTHING;
    END IF;

    IF TG_OP <> 'INSERT' AND OLD.status = 'waiting' AND coalesce(OLD.position, 0) > 0
       AND (TG_OP = 'DELETE' OR NEW.status NOT IN ('waiting', 'notified')) THEN
      -- A table list request that ended before any offer.
      INSERT INTO smarter_private.cash_seat_receipts
        (request_id, request_kind, user_id, is_horse, game_id, table_id, stage, reason, source)
      VALUES (OLD.id, 'table_list', OLD.user_id, v_horse, v_game, OLD.table_id, 'ended',
              CASE WHEN TG_OP = 'DELETE' THEN 'cancelled_by_platform'
                   WHEN NEW.status = 'seated' THEN 'seated'
                   WHEN NEW.status = 'left' THEN 'cancelled_by_player'
                   WHEN NEW.status = 'expired' THEN 'expired_unoffered'
                   ELSE 'cancelled_by_platform' END, 'server')
      ON CONFLICT DO NOTHING;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- A measurement never refuses or rolls back a seat.
    NULL;
  END;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.fn_cash_seat_receipts_from_offer() FROM PUBLIC, anon, authenticated;

-- cash_game_waitlist: Join Game queued the player (requested) and the queue
-- row ended (seated, expired, cancelled).
CREATE FUNCTION smarter_private.fn_cash_seat_receipts_from_request()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_horse  boolean;
  v_reason text;
  v_open   boolean;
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
      v_reason := CASE
        WHEN NEW.status = 'seated' THEN 'seated'
        WHEN EXISTS (SELECT 1 FROM public.cash_games g WHERE g.id = NEW.game_id
                      AND (NOT g.enabled OR g.closed_at IS NOT NULL)) THEN 'table_closed'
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

CREATE TRIGGER zz_cash_seat_receipts_offer
  AFTER INSERT OR DELETE OR UPDATE OF status, notified_at ON public.table_waitlist
  FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_cash_seat_receipts_from_offer();
CREATE TRIGGER zz_cash_seat_receipts_request
  AFTER INSERT OR UPDATE OF status ON public.cash_game_waitlist
  FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_cash_seat_receipts_from_request();

-- The browser's door: delivered, displayed, buy-in submitted, buy-in refused.
CREATE FUNCTION public.fn_cash_seat_receipt(
  p_offer_id uuid, p_offered_at timestamptz, p_stage text, p_reason text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_offer public.table_waitlist%ROWTYPE;
  v_off   smarter_private.cash_seat_receipts%ROWTYPE;
  v_rows  integer;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  END IF;
  IF p_stage IS NULL OR p_stage NOT IN ('delivered', 'displayed', 'buy_in_submitted', 'buy_in_refused') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_stage');
  END IF;
  IF p_stage = 'buy_in_refused' THEN
    IF p_reason IS NULL OR p_reason NOT IN ('insufficient_funds', 'other') THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'invalid_reason');
    END IF;
  ELSIF p_reason IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_reason');
  END IF;
  IF p_offer_id IS NULL OR p_offered_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_your_offer');
  END IF;

  -- Only the caller's own offer; another player's reads exactly like none.
  SELECT * INTO v_offer FROM public.table_waitlist w
   WHERE w.id = p_offer_id AND w.user_id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_your_offer');
  END IF;
  -- The exact offer generation (a browser clock and JSON keep milliseconds).
  IF v_offer.notified_at IS NULL
     OR abs(extract(epoch FROM v_offer.notified_at - p_offered_at)) >= 0.001 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stale_offer');
  END IF;
  IF v_offer.notified_at < now() - interval '30 minutes' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_old');
  END IF;
  -- Seen means seen while it could still be taken.
  IF p_stage = 'displayed' AND (v_offer.status <> 'notified'
       OR coalesce(v_offer.hold_expires_at, v_offer.notified_at + interval '60 seconds') <= now()) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'offer_closed');
  END IF;

  SELECT * INTO v_off FROM smarter_private.cash_seat_receipts r
   WHERE r.offer_id = v_offer.id AND r.offered_at = v_offer.notified_at AND r.stage = 'offered'
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_offer_record');
  END IF;

  IF (SELECT count(*) FROM smarter_private.cash_seat_receipts r
       WHERE r.user_id = v_uid AND r.source = 'client' AND r.at > now() - interval '1 minute') >= 30 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rate_limited');
  END IF;

  INSERT INTO smarter_private.cash_seat_receipts
    (request_id, request_kind, offer_id, offered_at, user_id, is_horse, game_id, table_id,
     stage, reason, source)
  VALUES (v_off.request_id, v_off.request_kind, v_off.offer_id, v_off.offered_at, v_uid,
          v_off.is_horse, v_off.game_id, v_off.table_id, p_stage, p_reason, 'client')
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'recorded', v_rows = 1, 'request_id', v_off.request_id);
END $function$;
REVOKE ALL ON FUNCTION public.fn_cash_seat_receipt(uuid,timestamptz,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cash_seat_receipt(uuid,timestamptz,text,text) TO authenticated, service_role;

-- @probe-for: public.fn_cash_seat_receipt
DO $probe$
DECLARE v jsonb;
BEGIN
  -- A signed-in caller naming an offer that is not theirs reaches the owner check.
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  v := public.fn_cash_seat_receipt(gen_random_uuid(), now(), 'displayed', NULL);
  IF v ->> 'reason' IS DISTINCT FROM 'not_your_offer' THEN
    RAISE EXCEPTION 'fn_cash_seat_receipt probe answered %', v USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The owner's report. Read-only; a window of at most 31 days.
CREATE FUNCTION public.fn_cash_seat_service_report(p_from timestamptz, p_to timestamptz)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
WITH win AS (
  SELECT p_from AS f, p_to AS t,
         p_from IS NOT NULL AND p_to IS NOT NULL AND p_to > p_from
           AND p_to - p_from <= interval '31 days' AS valid
), req AS MATERIALIZED (
  SELECT r.request_id, r.request_kind, r.is_horse, r.game_id, r.at AS requested_at
    FROM smarter_private.cash_seat_receipts r, win
   WHERE win.valid AND r.stage = 'requested' AND r.at >= win.f AND r.at < win.t
), per AS MATERIALIZED (
  SELECT q.*,
         (SELECT min(x.at) FROM smarter_private.cash_seat_receipts x
           WHERE x.request_id = q.request_id AND x.stage = 'offered') AS first_offer,
         (SELECT count(*) FROM smarter_private.cash_seat_receipts x
           WHERE x.request_id = q.request_id AND x.stage = 'offered') AS offers,
         (SELECT min(x.at) FROM smarter_private.cash_seat_receipts x
           WHERE x.request_id = q.request_id AND x.stage = 'delivered') AS first_delivered,
         (SELECT min(x.at) FROM smarter_private.cash_seat_receipts x
           WHERE x.request_id = q.request_id AND x.stage = 'displayed') AS first_displayed,
         e.reason AS end_reason, e.at AS ended_at
    FROM req q
    LEFT JOIN smarter_private.cash_seat_receipts e ON e.request_id = q.request_id AND e.stage = 'ended'
), stat AS (
  SELECT is_horse,
         count(*) AS requests,
         count(*) FILTER (WHERE offers > 0) AS offered,
         count(*) FILTER (WHERE offers > 1) AS offered_more_than_once,
         count(*) FILTER (WHERE first_delivered IS NOT NULL) AS delivered,
         count(*) FILTER (WHERE first_displayed IS NOT NULL) AS displayed,
         count(*) FILTER (WHERE end_reason = 'seated') AS seated,
         count(*) FILTER (WHERE end_reason IS NULL) AS still_open,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_offer - requested_at))
           FILTER (WHERE first_offer >= requested_at) AS offer_p50_s,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM first_offer - requested_at))
           FILTER (WHERE first_offer >= requested_at) AS offer_p95_s,
         max(extract(epoch FROM first_offer - requested_at)) FILTER (WHERE first_offer >= requested_at) AS offer_max_s,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_displayed - first_offer))
           FILTER (WHERE first_displayed >= first_offer) AS display_after_offer_p50_s,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM first_displayed - first_offer))
           FILTER (WHERE first_displayed >= first_offer) AS display_after_offer_p95_s,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - requested_at))
           FILTER (WHERE end_reason = 'seated' AND ended_at >= requested_at) AS seat_p50_s,
         percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - requested_at))
           FILTER (WHERE end_reason = 'seated' AND ended_at >= requested_at) AS seat_p95_s
    FROM per GROUP BY is_horse
), reasons AS (
  SELECT is_horse, jsonb_object_agg(coalesce(end_reason, 'still_open'), n) AS by_reason
    FROM (SELECT is_horse, end_reason, count(*) AS n FROM per GROUP BY 1, 2) s GROUP BY is_horse
), kinds AS (
  SELECT is_horse, jsonb_object_agg(request_kind, n) AS by_kind
    FROM (SELECT is_horse, request_kind, count(*) AS n FROM per GROUP BY 1, 2) s GROUP BY is_horse
), hourly AS (
  SELECT is_horse, jsonb_agg(jsonb_build_object(
           'chicago_hour', h, 'requests', n, 'offered', o, 'seated', s, 'not_seated', ns,
           'offer_p50_s', p50, 'offer_p95_s', p95, 'seat_p50_s', s50, 'seat_p95_s', s95) ORDER BY h) AS by_hour
    FROM (SELECT is_horse, extract(hour FROM requested_at AT TIME ZONE 'America/Chicago')::int AS h,
                 count(*) AS n, count(*) FILTER (WHERE offers > 0) AS o,
                 count(*) FILTER (WHERE end_reason = 'seated') AS s,
                 count(*) FILTER (WHERE end_reason IS NOT NULL AND end_reason <> 'seated') AS ns,
                 percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_offer - requested_at))
                   FILTER (WHERE first_offer >= requested_at) AS p50,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM first_offer - requested_at))
                   FILTER (WHERE first_offer >= requested_at) AS p95,
                 percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - requested_at))
                   FILTER (WHERE end_reason = 'seated' AND ended_at >= requested_at) AS s50,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - requested_at))
                   FILTER (WHERE end_reason = 'seated' AND ended_at >= requested_at) AS s95
            FROM per GROUP BY 1, 2) s GROUP BY is_horse
), by_game AS (
  SELECT is_horse, jsonb_agg(jsonb_build_object(
           'game_id', game_id, 'game', label, 'requests', n, 'offered', o, 'seated', s,
           'not_seated', ns, 'offer_p50_s', p50, 'offer_p95_s', p95, 'seat_p95_s', s95) ORDER BY n DESC) AS by_game
    FROM (SELECT per.is_horse, per.game_id,
                 (SELECT coalesce(g.name, g.template_name || ' ' || g.variant) FROM public.cash_games g WHERE g.id = per.game_id) AS label,
                 count(*) AS n, count(*) FILTER (WHERE offers > 0) AS o,
                 count(*) FILTER (WHERE end_reason = 'seated') AS s,
                 count(*) FILTER (WHERE end_reason IS NOT NULL AND end_reason <> 'seated') AS ns,
                 percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_offer - requested_at))
                   FILTER (WHERE first_offer >= requested_at) AS p50,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM first_offer - requested_at))
                   FILTER (WHERE first_offer >= requested_at) AS p95,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM ended_at - requested_at))
                   FILTER (WHERE end_reason = 'seated' AND ended_at >= requested_at) AS s95
            FROM per GROUP BY 1, 2) s GROUP BY is_horse
), section AS (
  SELECT st.is_horse, to_jsonb(st) - 'is_horse'
         || jsonb_build_object('end_reasons', coalesce(r.by_reason, '{}'::jsonb),
                               'request_kinds', coalesce(k.by_kind, '{}'::jsonb),
                               'by_chicago_hour', coalesce(h.by_hour, '[]'::jsonb),
                               'by_game', coalesce(g.by_game, '[]'::jsonb)) AS body
    FROM stat st
    LEFT JOIN reasons r USING (is_horse) LEFT JOIN kinds k USING (is_horse)
    LEFT JOIN hourly h USING (is_horse) LEFT JOIN by_game g USING (is_horse)
)
SELECT jsonb_build_object(
  'valid_window', win.valid, 'from', win.f, 'to_exclusive', win.t, 'observed_at', now(),
  'recording_since', (SELECT min(r.at) FROM smarter_private.cash_seat_receipts r),
  'note', 'Requests are counted by when they were made. Times are seconds. A request still open at observed_at has no end reason yet. delivered and displayed come from the player''s device and are missing for an older app or a device that never came back online.',
  'humans', coalesce((SELECT body FROM section WHERE NOT is_horse), '{"requests":0}'::jsonb),
  'horses', coalesce((SELECT body FROM section WHERE is_horse), '{"requests":0}'::jsonb))
FROM win
$function$;
REVOKE ALL ON FUNCTION public.fn_cash_seat_service_report(timestamptz,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_seat_service_report(timestamptz,timestamptz) TO service_role;

COMMIT;
