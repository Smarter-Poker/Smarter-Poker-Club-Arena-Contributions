CREATE OR REPLACE FUNCTION public.fn_cash_cluster_lightning_state(p_game_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  g        record;
  v_live   integer;
  v_th     jsonb;
  v_open   integer;
  v_pool   integer;
  v_on     integer;
  v_off    integer;
BEGIN
  SELECT id, cluster_mode, cluster_epoch, lightning_enabled, must_move, enabled, handedness
    INTO g FROM public.cash_games WHERE id = p_game_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_live := public.fn_cash_cluster_live_eligible(g.id);
  v_th   := public.fn_cash_cluster_lightning_thresholds(g.id);
  v_on   := (v_th ->> 'on')::integer;
  v_off  := (v_th ->> 'off')::integer;

  SELECT count(*)::integer INTO v_open
    FROM public.cash_player_session s
   WHERE s.cluster_id = g.id AND s.closed_at IS NULL;

  -- AND THE ONE THAT IS EPOCH-SCOPED, BESIDE THE ONE THAT IS NOT (2026-09-25).
  -- v_open above counts cash sessions and carries NO epoch, and it cannot:
  -- cash_player_session has no cluster_epoch column, because "a Lightning Pool
  -- Session is subordinate to the continuous Cash Player Session. Entering/
  -- exiting Lightning does not create a new cash session." The cash session
  -- outlives the epoch on purpose. Reading that count beside cluster_epoch and
  -- beside a live_eligible that IS epoch-scoped invited exactly the wrong
  -- conclusion, so the epoch-scoped count now sits next to it and says so.
  SELECT count(*)::integer INTO v_pool
    FROM public.lightning_pool_session ps
   WHERE ps.cluster_id = g.id AND ps.cluster_epoch = g.cluster_epoch
     AND ps.exited_at IS NULL;

  RETURN jsonb_build_object(
    'game_id',               g.id,
    'cluster_mode',          g.cluster_mode,
    'cluster_epoch',         g.cluster_epoch,
    'lightning_enabled',     g.lightning_enabled,
    'must_move',             g.must_move,
    'enabled',               g.enabled,
    'handedness',            g.handedness,
    'open_cluster_sessions', v_open,
    'open_pool_sessions',    v_pool,
    'thresholds',            v_th,
    'verdict', jsonb_build_object(
      -- Trigger, MUST-MOVE -> LIGHTNING. pending_on is admitted because the
      -- specification re-asks this question there, at the conversion-safe hand
      -- boundary, to decide whether to commit or abort.
      'would_turn_on',
        g.lightning_enabled
        AND g.cluster_mode IN ('must_move', 'pending_on')
        -- g.enabled, not coalesce(g.enabled, false): cash_games.enabled is NOT
        -- NULL DEFAULT true, so the coalesce was dead cover, and this file's own
        -- header criticises the first cut for exactly that.
        AND g.enabled
        AND v_live >= v_on,
      -- Trigger, LIGHTNING -> MUST-MOVE. pending_off is admitted for the
      -- mirror reason: a population that recovers during the drain CANCELS it,
      -- and a verdict that cannot answer in pending_off cannot say so.
      --
      -- Not gated on enabled, deliberately and unlike the ON side: a disabled
      -- Cluster must not be allowed INTO Lightning and must always be allowed
      -- to drain OUT of it.
      'would_turn_off',
        g.cluster_mode IN ('lightning', 'pending_off')
        AND v_live <= v_off,
      'live_eligible', v_live,
      'to_on',  GREATEST(0, v_on - v_live),
      'to_off', GREATEST(0, v_live - v_off),
      -- No disconnect count reaches this path, so the number here is always
      -- the partial one. fn_cash_cluster_population says the same in its own
      -- answer; spec Phase 14 is what changes it.
      'confidence', 'partial'),
    -- LIGHTNING PHASE 13 (20261009235505): whether the pool takes new
    -- players (an operator can close it while seated players play on).
    'joins_enabled', public.fn_lightning_joins_enabled(g.id));
END;
$function$
