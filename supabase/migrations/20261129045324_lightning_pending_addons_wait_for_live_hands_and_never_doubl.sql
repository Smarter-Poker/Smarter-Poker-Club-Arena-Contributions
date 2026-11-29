-- 20261129045324_lightning_pending_addons_wait_for_live_hands_and_never_doubl.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- LIGHTNING PENDING ADD-ONS WAIT FOR LIVE HANDS AND NEVER DOUBLE-FUND
-- (Reliability incident b1d02d32-69a7-47ce-a6d8-4f502eee678d, recurrence 11,
--  fn_ca_post_commit_lag_watch critical on table 0183f083, Cluster c79d8ec2)
--
-- WHAT WENT WRONG (verified live from club-arena-engine logs 2026-11-29 04:27-04:29Z):
--   1. At 04:27:40Z on Lightning anchor 0183f083 (1/2 cash, max_buy_in=400),
--      player 41dc33a2 busted to 0 and fn_lightning_auto_rebuy debited 400.00
--      via atomic_table_rebuy into an unresolved table_pending_addons row,
--      leaving table_seats.stack = 0. Seconds later, recoverBustedHorsesWhileHalted
--      called fn_horse_fund_from_treasury_before_maintenance_gate, which did NOT
--      check table_pending_addons (or pending lightning_top_up_intents), so it
--      double-funded 400.00 straight onto table_seats.stack while the first
--      400.00 row stayed unresolved in table_pending_addons (the same gap
--      20261119050653 closed in fn_lightning_top_up_request).
--   2. smarter_private.lightning_top_up_pending(anchor_seat_id) checked only
--      smarter_private.lightning_top_up_intents and ignored table_pending_addons,
--      so fn_lightning_form_hand immediately dealt 41dc33a2 into continuous
--      back-to-back Lightning hands (ff080099 -> b11e9109 -> f1989198) while the
--      table_pending_addons row was still unresolved.
--   3. When other Lightning hands settled on host_table_id 0183f083 at 04:28:10Z,
--      04:28:24Z and 04:28:36Z, fn_ca_commit_hand_settlement blindly froze every
--      unresolved table_pending_addons row on 0183f083 into their
--      post_commit_payload -> pending_addons -> ids, even while 41dc33a2 was in
--      another live Lightning hand.
--   4. The post-commit obligation processor / fn_project_hand_side_effects
--      called resolve_pending_addon -> UPDATE table_seats SET stack = 399->400
--      (later 395->400), which trg_table_seats_lightning_anchor_guard refused
--      with SQLSTATE PLT01 (LIGHTNING_HAND_IN_PROGRESS) 45+ times over 27 s
--      (04:28:10Z-04:28:37Z). Each rollback left post_commit_completed_at NULL,
--      stalling every subsequent hand at 0183f083 behind predecessor_pending and
--      firing critical fn_ca_post_commit_lag_watch at 04:29:00Z.
--
-- ROOT-CAUSE FIX (six interlocking database invariants, zero watchers/crons):
--   1. smarter_private.lightning_addon_blocked_by_other_live_hand(table, user):
--      read-only check returning true when the player's open Lightning anchor on
--      that table has a live Lightning hand (committed reservation or
--      lightning_hand_player, folded hands included) other than the hand this
--      transaction is settling in public.lightning_settlement_marker.
--   2. smarter_private.lightning_top_up_pending(anchor): returns true for an
--      unresolved table_pending_addons row as well as a pending
--      lightning_top_up_intents row, so fn_lightning_form_hand and
--      fn_lightning_player_legality hold any player (human or horse) out of new
--      Lightning hands until their pending add-on resolves.
--   3. public.fn_horse_fund_from_treasury_before_maintenance_gate: under the
--      active seat lock, returns {success:false, deferred:true,
--      error:'pending_addon_in_flight'} when an unresolved table_pending_addons
--      row or pending lightning_top_up_intents row already exists for that seat
--      (serving engine autoRebuyHorse already treats deferred=true as unknown and
--      preserves the seat without double-funding or standing the player up).
--   4. public.fn_ca_commit_hand_settlement: excludes pending add-ons blocked by
--      another live Lightning hand from being frozen into post_commit_payload.
--      Classic (non-Lightning) tables are unaffected (no open pool session).
--   5. public.fn_ca_resolve_unbound_pending_addons: skips pending add-ons
--      blocked by a live Lightning hand instead of aborting the batch with PLT01.
--   6. smarter_private.lightning_pending_addons_finish +
--      public.fn_lightning_instance_releases_its_reservations: at the exact
--      terminal hand boundary (complete or abandoned), resolves any unbound
--      table_pending_addons row on any anchor table in the cluster (host or
--      secondary) once fn_lightning_player_live_hand is NULL, obeying the
--      platform seat-before-addon lock order (20261123023325).
--
-- Ordinary migration: function DDL only, no table or trigger DDL locks, single
-- bounded transaction (lock_timeout 1s, statement_timeout 8s), N-1 safe.
--
-- @live-proof: (SELECT to_regprocedure('smarter_private.lightning_addon_blocked_by_other_live_hand(uuid,uuid)') IS NOT NULL AND NOT has_function_privilege('anon', 'smarter_private.lightning_addon_blocked_by_other_live_hand(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.lightning_addon_blocked_by_other_live_hand(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'smarter_private.lightning_addon_blocked_by_other_live_hand(uuid,uuid)', 'EXECUTE') AND position('table_pending_addons' IN pg_get_functiondef('smarter_private.lightning_top_up_pending(uuid)'::regprocedure)) > 0 AND has_function_privilege('service_role', 'smarter_private.lightning_top_up_pending(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'smarter_private.lightning_top_up_pending(uuid)', 'EXECUTE') AND to_regprocedure('smarter_private.lightning_pending_addons_finish(uuid,uuid[],uuid)') IS NOT NULL AND NOT has_function_privilege('service_role', 'smarter_private.lightning_pending_addons_finish(uuid,uuid[],uuid)', 'EXECUTE') AND position('pending_addon_in_flight' IN pg_get_functiondef('public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)'::regprocedure)) > 0 AND position('lightning_addon_blocked_by_other_live_hand' IN pg_get_functiondef('public.fn_ca_commit_hand_settlement(uuid,bigint,jsonb,numeric,numeric,text,numeric,jsonb,jsonb,text,uuid,jsonb)'::regprocedure)) > 0 AND position('lightning_addon_blocked_by_other_live_hand' IN pg_get_functiondef('public.fn_ca_resolve_unbound_pending_addons(uuid,numeric,text,uuid)'::regprocedure)) > 0 AND position('lightning_pending_addons_finish' IN pg_get_functiondef('public.fn_lightning_instance_releases_its_reservations()'::regprocedure)) > 0)

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- ===========================================================================
-- 1. READ-ONLY HELPER: IS A PENDING ADD-ON BLOCKED BY ANOTHER LIVE LIGHTNING HAND?
-- ===========================================================================
CREATE OR REPLACE FUNCTION smarter_private.lightning_addon_blocked_by_other_live_hand(
  p_table_id uuid,
  p_user_id  uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'smarter_private', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.table_seats s
      JOIN public.lightning_pool_session ps
        ON ps.anchor_seat_id = s.id
       AND ps.player_id = p_user_id
       AND ps.exited_at IS NULL
     WHERE s.table_id = p_table_id
       AND s.user_id = p_user_id
       AND s.left_at IS NULL
       AND (
         EXISTS (
           SELECT 1
             FROM public.lightning_reservation r
             JOIN public.lightning_instance i
               ON i.id = r.lightning_instance_id
            WHERE r.cluster_id = ps.cluster_id
              AND r.player_id = p_user_id
              AND r.state = 'committed'
              AND i.state IN ('forming', 'reserved', 'dealing', 'settling')
              AND NOT EXISTS (
                SELECT 1
                  FROM public.lightning_settlement_marker m
                 WHERE m.txid = pg_current_xact_id_if_assigned()
                   AND m.seat_id = s.id
                   AND m.hand_id = i.hand_id
              )
         )
         OR EXISTS (
           SELECT 1
             FROM public.lightning_instance i
             JOIN public.lightning_hand_player hp
               ON hp.hand_id = i.hand_id
              AND hp.player_id = p_user_id
            WHERE i.cluster_id = ps.cluster_id
              AND i.state IN ('forming', 'reserved', 'dealing', 'settling')
              AND NOT EXISTS (
                SELECT 1
                  FROM public.lightning_settlement_marker m
                 WHERE m.txid = pg_current_xact_id_if_assigned()
                   AND m.seat_id = s.id
                   AND m.hand_id = i.hand_id
              )
         )
       )
  );
$function$;

REVOKE ALL ON FUNCTION smarter_private.lightning_addon_blocked_by_other_live_hand(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ===========================================================================
-- 2. MATCHER GATE: HOLD ANY ANCHOR WITH AN UNRESOLVED TABLE_PENDING_ADDONS ROW
-- ===========================================================================
CREATE OR REPLACE FUNCTION smarter_private.lightning_top_up_pending(p_anchor uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'smarter_private', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM smarter_private.lightning_top_up_intents i
     WHERE i.anchor_seat_id = p_anchor
       AND i.status = 'pending'
  )
  OR EXISTS (
    SELECT 1
      FROM public.table_seats s
      JOIN public.table_pending_addons a
        ON a.table_id = s.table_id
       AND a.user_id = s.user_id
     WHERE s.id = p_anchor
       AND s.left_at IS NULL
       AND a.resolved_at IS NULL
  );
$function$;

REVOKE ALL ON FUNCTION smarter_private.lightning_top_up_pending(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.lightning_top_up_pending(uuid)
  TO service_role;

-- ===========================================================================
-- 3. TERMINAL HAND BOUNDARY: RESOLVE UNBOUND PENDING ADD-ONS ON ANY CLUSTER ANCHOR
-- ===========================================================================
CREATE OR REPLACE FUNCTION smarter_private.lightning_pending_addons_finish(
  p_cluster_id uuid,
  p_players    uuid[],
  p_hand_id    uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'smarter_private', 'pg_temp'
AS $function$
DECLARE
  v_caller_lock_timeout text := current_setting('lock_timeout', true);
  v_candidates          uuid[];
  v_addon               record;
  v_max_buy             numeric;
BEGIN
  IF p_cluster_id IS NULL OR public.fn_platform_frozen() THEN
    RETURN;
  END IF;

  -- Fast read-only pre-check: 99.99% of Lightning hand completions have zero
  -- unbound pending add-ons and take zero locks here.
  SELECT array_agg(DISTINCT a.id)
    INTO v_candidates
    FROM public.lightning_pool_session ps
    JOIN public.table_seats s
      ON s.id = ps.anchor_seat_id
     AND s.user_id = ps.player_id
     AND s.left_at IS NULL
    JOIN public.table_pending_addons a
      ON a.table_id = s.table_id
     AND a.user_id = s.user_id
     AND a.resolved_at IS NULL
   WHERE ps.cluster_id = p_cluster_id
     AND ps.exited_at IS NULL
     AND (
       ps.player_id = ANY (COALESCE(p_players, ARRAY[]::uuid[]))
       OR (
         p_hand_id IS NOT NULL
         AND EXISTS (
           SELECT 1
             FROM public.lightning_hand_player hp
            WHERE hp.hand_id = p_hand_id
              AND hp.player_id = ps.player_id
         )
       )
     )
     AND public.fn_lightning_player_live_hand(ps.player_id, p_cluster_id) IS NULL
     AND NOT EXISTS (
       SELECT 1
         FROM public.hand_atomic_commits c
        WHERE c.table_id = a.table_id
          AND c.post_commit_payload IS NOT NULL
          AND c.post_commit_completed_at IS NULL
          AND jsonb_typeof(c.post_commit_payload #> '{pending_addons,ids}') = 'array'
          AND (c.post_commit_payload #> '{pending_addons,ids}') ? a.id::text
     );

  IF v_candidates IS NULL OR cardinality(v_candidates) = 0 THEN
    RETURN;
  END IF;

  -- Seat-before-addon lock order (20261123023325), bounded so lock contention
  -- never rolls back an otherwise valid settled Lightning hand.
  BEGIN
    PERFORM set_config('lock_timeout', '1s', true);

    PERFORM 1
      FROM public.table_pending_addons a
      JOIN public.table_seats s
        ON s.table_id = a.table_id
       AND s.user_id = a.user_id
       AND s.left_at IS NULL
     WHERE a.id = ANY (v_candidates)
       AND a.resolved_at IS NULL
     ORDER BY s.id
       FOR UPDATE OF s;

    FOR v_addon IN
      SELECT a.id, a.table_id, a.user_id
        FROM public.table_pending_addons a
       WHERE a.id = ANY (v_candidates)
         AND a.resolved_at IS NULL
       ORDER BY a.created_at, a.id
         FOR UPDATE OF a
    LOOP
      IF public.fn_lightning_player_live_hand(v_addon.user_id, p_cluster_id) IS NOT NULL THEN
        CONTINUE;
      END IF;
      IF EXISTS (
        SELECT 1
          FROM public.hand_atomic_commits c
         WHERE c.table_id = v_addon.table_id
           AND c.post_commit_payload IS NOT NULL
           AND c.post_commit_completed_at IS NULL
           AND jsonb_typeof(c.post_commit_payload #> '{pending_addons,ids}') = 'array'
           AND (c.post_commit_payload #> '{pending_addons,ids}') ? v_addon.id::text
      ) THEN
        CONTINUE;
      END IF;
      SELECT NULLIF(t.max_buy_in, 0)
        INTO v_max_buy
        FROM public.tables t
       WHERE t.id = v_addon.table_id;
      PERFORM *
        FROM public.resolve_pending_addon(v_addon.id, v_max_buy);
    END LOOP;

    PERFORM set_config('lock_timeout', COALESCE(v_caller_lock_timeout, '0'), true);
  EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
    PERFORM set_config('lock_timeout', COALESCE(v_caller_lock_timeout, '0'), true);
    RETURN;
  END;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.lightning_pending_addons_finish(uuid, uuid[], uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- ===========================================================================
-- 4. NEVER DOUBLE-FUND OVER AN UNRESOLVED PENDING ADD-ON / TOP-UP INTENT
-- ===========================================================================
DO $patch_horse_fund$
DECLARE
  v_fn   regprocedure := 'public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)'::regprocedure;
  v_def  text := pg_get_functiondef('public.fn_horse_fund_from_treasury_before_maintenance_gate(uuid,uuid,numeric,uuid)'::regprocedure);
  v_acl  text := (SELECT proacl::text FROM pg_proc WHERE oid = v_fn);
  v_sec  boolean := (SELECT prosecdef FROM pg_proc WHERE oid = v_fn);
  v_old  text := $o$  PERFORM 1
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'no active seat for user at table'
    );
  END IF;
$o$;
  v_new  text := $r$  PERFORM 1
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id
     AND ts.user_id = p_user_id
     AND ts.left_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'no active seat for user at table'
    );
  END IF;

  /* ONE PURCHASE AT A TIME ACROSS EVERY RELOAD DOOR (20261129045324): never
     buy over an unresolved table_pending_addons row or a pending Lightning
     top-up intent on this seat (incident b1d02d32). Return deferred=true so
     the caller preserves the seat without double-funding or standing it up. */
  IF EXISTS (
    SELECT 1
      FROM public.table_pending_addons a
     WHERE a.table_id = p_table_id
       AND a.user_id = p_user_id
       AND a.resolved_at IS NULL
  ) OR EXISTS (
    SELECT 1
      FROM smarter_private.lightning_top_up_intents i
     WHERE i.table_id = p_table_id
       AND i.user_id = p_user_id
       AND i.status = 'pending'
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'deferred', true,
      'error', 'pending_addon_in_flight'
    );
  END IF;
$r$;
BEGIN
  IF position('pending_addon_in_flight' IN v_def) > 0 THEN
    RAISE EXCEPTION 'fn_horse_fund_from_treasury_before_maintenance_gate already carries pending_addon_in_flight: re-read before editing';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'fn_horse_fund_from_treasury_before_maintenance_gate seat-lock anchor expected exactly once';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF (SELECT proacl::text FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_acl
     OR (SELECT prosecdef FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_sec THEN
    RAISE EXCEPTION 'fn_horse_fund_from_treasury_before_maintenance_gate security metadata changed';
  END IF;
END
$patch_horse_fund$;

-- ===========================================================================
-- 5. HAND COMMIT NEVER FREEZES AN ADD-ON BLOCKED BY ANOTHER LIVE LIGHTNING HAND
-- ===========================================================================
DO $patch_commit_door$
DECLARE
  v_fn   regprocedure := 'public.fn_ca_commit_hand_settlement(uuid,bigint,jsonb,numeric,numeric,text,numeric,jsonb,jsonb,text,uuid,jsonb)'::regprocedure;
  v_def  text := pg_get_functiondef('public.fn_ca_commit_hand_settlement(uuid,bigint,jsonb,numeric,numeric,text,numeric,jsonb,jsonb,text,uuid,jsonb)'::regprocedure);
  v_acl  text := (SELECT proacl::text FROM pg_proc WHERE oid = v_fn);
  v_sec  boolean := (SELECT prosecdef FROM pg_proc WHERE oid = v_fn);
  v_old  text := $o$      PERFORM 1
        FROM public.table_pending_addons a
       WHERE a.table_id = p_table_id
         AND a.resolved_at IS NULL
         AND a.created_at <= transaction_timestamp()
       ORDER BY a.created_at, a.id
       FOR UPDATE;
      v_payload := jsonb_set(
        v_payload,
        '{pending_addons,ids}',
        COALESCE((
          SELECT jsonb_agg(a.id ORDER BY a.created_at, a.id)
            FROM public.table_pending_addons a
           WHERE a.table_id = p_table_id
             AND a.resolved_at IS NULL
             AND a.created_at <= transaction_timestamp()
        ), '[]'::jsonb),
        true
      );
$o$;
  v_new  text := $r$      /* LIGHTNING PENDING ADD-ONS WAIT FOR LIVE HANDS (20261129045324):
         never freeze a row whose player is in ANOTHER live Lightning hand,
         because post-commit resolve_pending_addon would hit PLT01 and stall
         every hand on this host table behind predecessor_pending (incident
         b1d02d32). Non-Lightning tables have no open pool session and pass
         unchanged. */
      PERFORM 1
        FROM public.table_pending_addons a
       WHERE a.table_id = p_table_id
         AND a.resolved_at IS NULL
         AND a.created_at <= transaction_timestamp()
         AND NOT smarter_private.lightning_addon_blocked_by_other_live_hand(p_table_id, a.user_id)
       ORDER BY a.created_at, a.id
       FOR UPDATE;
      v_payload := jsonb_set(
        v_payload,
        '{pending_addons,ids}',
        COALESCE((
          SELECT jsonb_agg(a.id ORDER BY a.created_at, a.id)
            FROM public.table_pending_addons a
           WHERE a.table_id = p_table_id
             AND a.resolved_at IS NULL
             AND a.created_at <= transaction_timestamp()
             AND NOT smarter_private.lightning_addon_blocked_by_other_live_hand(p_table_id, a.user_id)
        ), '[]'::jsonb),
        true
      );
$r$;
BEGIN
  IF position('lightning_addon_blocked_by_other_live_hand' IN v_def) > 0 THEN
    RAISE EXCEPTION 'fn_ca_commit_hand_settlement already filters blocked Lightning add-ons: re-read before editing';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_commit_hand_settlement pending_addons freeze anchor expected exactly once';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF (SELECT proacl::text FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_acl
     OR (SELECT prosecdef FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_sec THEN
    RAISE EXCEPTION 'fn_ca_commit_hand_settlement security metadata changed';
  END IF;
END
$patch_commit_door$;

-- ===========================================================================
-- 6. UNBOUND ADD-ON RESOLVER SKIPS PLAYERS CURRENTLY IN A LIVE LIGHTNING HAND
-- ===========================================================================
DO $patch_unbound_resolver$
DECLARE
  v_fn   regprocedure := 'public.fn_ca_resolve_unbound_pending_addons(uuid,numeric,text,uuid)'::regprocedure;
  v_def  text := pg_get_functiondef('public.fn_ca_resolve_unbound_pending_addons(uuid,numeric,text,uuid)'::regprocedure);
  v_acl  text := (SELECT proacl::text FROM pg_proc WHERE oid = v_fn);
  v_sec  boolean := (SELECT prosecdef FROM pg_proc WHERE oid = v_fn);
  v_old  text := $o$            AND (c.post_commit_payload #> '{pending_addons,ids}') ? a.id::text
       )
     ORDER BY a.created_at, a.id
     FOR UPDATE
$o$;
  v_new  text := $r$            AND (c.post_commit_payload #> '{pending_addons,ids}') ? a.id::text
       )
       AND NOT smarter_private.lightning_addon_blocked_by_other_live_hand(p_table_id, a.user_id)
     ORDER BY a.created_at, a.id
     FOR UPDATE
$r$;
BEGIN
  IF position('lightning_addon_blocked_by_other_live_hand' IN v_def) > 0 THEN
    RAISE EXCEPTION 'fn_ca_resolve_unbound_pending_addons already filters blocked Lightning add-ons: re-read before editing';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_resolve_unbound_pending_addons cursor anchor expected exactly once';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF (SELECT proacl::text FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_acl
     OR (SELECT prosecdef FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_sec THEN
    RAISE EXCEPTION 'fn_ca_resolve_unbound_pending_addons security metadata changed';
  END IF;
END
$patch_unbound_resolver$;

-- ===========================================================================
-- 7. LIGHTNING TERMINAL TRIGGER FINISHES UNBOUND PENDING ADD-ONS AT HAND END
-- ===========================================================================
DO $patch_release_trigger$
DECLARE
  v_fn   regprocedure := 'public.fn_lightning_instance_releases_its_reservations()'::regprocedure;
  v_def  text := pg_get_functiondef('public.fn_lightning_instance_releases_its_reservations()'::regprocedure);
  v_acl  text := (SELECT proacl::text FROM pg_proc WHERE oid = v_fn);
  v_sec  boolean := (SELECT prosecdef FROM pg_proc WHERE oid = v_fn);
  v_old  text := $o$    ORDER BY r.user_id,r.table_id) q;
  RETURN NULL;$o$;
  v_new  text := $r$    ORDER BY r.user_id,r.table_id) q;
  PERFORM smarter_private.lightning_pending_addons_finish(NEW.cluster_id, v_players, NEW.hand_id);
  RETURN NULL;$r$;
BEGIN
  IF position('lightning_pending_addons_finish' IN v_def) > 0 THEN
    RAISE EXCEPTION 'fn_lightning_instance_releases_its_reservations already calls lightning_pending_addons_finish: re-read before editing';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'fn_lightning_instance_releases_its_reservations terminal anchor expected exactly once';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
  IF (SELECT proacl::text FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_acl
     OR (SELECT prosecdef FROM pg_proc WHERE oid = v_fn) IS DISTINCT FROM v_sec THEN
    RAISE EXCEPTION 'fn_lightning_instance_releases_its_reservations security metadata changed';
  END IF;
END
$patch_release_trigger$;

-- ===========================================================================
-- 8. PRE-COMMIT PROBES (UNWOUND SUBTRANSACTIONS; EVERY NEW/REDEFINED BODY RUNS)
-- ===========================================================================

-- @probe-for: smarter_private.lightning_addon_blocked_by_other_live_hand
DO $probe$
DECLARE v_b boolean;
BEGIN
  v_b := smarter_private.lightning_addon_blocked_by_other_live_hand(gen_random_uuid(), gen_random_uuid());
  IF v_b IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe expected false for unknown table/user, got %', v_b;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.lightning_top_up_pending
DO $probe$
DECLARE v_b boolean;
BEGIN
  v_b := smarter_private.lightning_top_up_pending(gen_random_uuid());
  IF v_b IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'probe expected false for unknown anchor, got %', v_b;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.lightning_pending_addons_finish
DO $probe$
BEGIN
  PERFORM smarter_private.lightning_pending_addons_finish(gen_random_uuid(), ARRAY[gen_random_uuid()], gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_horse_fund_from_treasury_before_maintenance_gate
DO $probe$
DECLARE v_r jsonb;
BEGIN
  v_r := public.fn_horse_fund_from_treasury_before_maintenance_gate(gen_random_uuid(), gen_random_uuid(), 10, gen_random_uuid());
  IF v_r->>'success' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'probe expected false for unknown table, got %', v_r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_commit_hand_settlement
DO $probe$
DECLARE
  v_t uuid := gen_random_uuid();
  v_u uuid := gen_random_uuid();
  v_r jsonb;
BEGIN
  v_r := public.fn_ca_commit_hand_settlement(
    v_t, 1000000,
    jsonb_build_array(jsonb_build_object('user_id', v_u, 'stack', 0, 'stack_before', 0)),
    0, 0, 'migration-probe', 0,
    jsonb_build_object(
      'table_id', v_t, 'hand_number', 1000000, 'pot_size', 0, 'big_blind', 2,
      '_accepted_post_commit_facts', jsonb_build_object(
        'contributions', '{}'::jsonb, 'returned_uncalled', '{}'::jsonb, 'insurance', '[]'::jsonb
      )
    ),
    '[]'::jsonb,
    'migration-probe', gen_random_uuid(),
    jsonb_build_object(
      'version', 1, 'time_banks', '[]'::jsonb, 'rake', NULL,
      'bbj_contribution', NULL, 'promo_playthrough', '[]'::jsonb,
      'insurance', '[]'::jsonb, 'pending_addons', NULL
    )
  );
  IF COALESCE((v_r->>'success')::boolean, false) IS NOT FALSE THEN
    RAISE EXCEPTION 'probe expected non-success for unknown table, got %', v_r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_resolve_unbound_pending_addons
DO $probe$
DECLARE v_r jsonb;
BEGIN
  v_r := public.fn_ca_resolve_unbound_pending_addons(gen_random_uuid(), NULL, 'migration-probe', gen_random_uuid());
  IF v_r->>'reason' IS DISTINCT FROM 'lease_lost' THEN
    RAISE EXCEPTION 'probe expected lease_lost, got %', v_r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_lightning_instance_releases_its_reservations Trigger function cannot be invoked directly; covered by plpgsql_check and lightning_pending_addons_finish probe

COMMIT;
