-- 20261130214012_closed_table_held_obligations_rejoin_the_projection_pass.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A held obligation on a closed table is still asked again after a money-law
-- change. This projection-only companion to 20261130132056 preserves the
-- worker's nonqueueing-lock law. The existing two LIMIT 4 passes, epoch
-- eligibility, FOR UPDATE SKIP LOCKED bankers, and original financial routes
-- are unchanged. Open tables continue to re-ask only their own obligations.
-- No runtime call or financial row is changed by installation.
--
-- @live-proof: (SELECT position('A HELD OBLIGATION ON A CLOSED TABLE' IN pg_get_functiondef('public.fn_project_hand_side_effects(uuid)'::regprocedure)) > 0 AND position('t.id = bp.table_id AND t.status IS DISTINCT FROM ''closed''' IN pg_get_functiondef('public.fn_project_hand_side_effects(uuid)'::regprocedure)) > 0)

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_project_hand_side_effects(uuid)'::regprocedure)) IS DISTINCT FROM '1053959db07dd87a835362df2de93951' THEN
    RAISE EXCEPTION 'preimage of fn_project_hand_side_effects changed: re-read before editing' USING ERRCODE = '55000'; END IF;
END $preimage$;

DO $edits$
DECLARE
  v_def text;
  v_edit record;
BEGIN
  FOR v_edit IN SELECT * FROM (VALUES
    -- 3a/3b. re-ask held obligations of closed tables too.
    ('public.fn_project_hand_side_effects(uuid)',
     $o$       WHERE rp.table_id = v_table_id AND rp.hand_id <> p_hand_id$o$,
     $n$       /* A HELD OBLIGATION ON A CLOSED TABLE IS STILL ASKED AGAIN (20261130214012) */
       WHERE (rp.table_id = v_table_id
              OR NOT EXISTS (SELECT 1 FROM public.tables t WHERE t.id = rp.table_id AND t.status IS DISTINCT FROM 'closed'))
         AND rp.hand_id <> p_hand_id$n$),
    ('public.fn_project_hand_side_effects(uuid)',
     $o$       WHERE bp.table_id = v_table_id AND bp.hand_id <> p_hand_id$o$,
     $n$       WHERE (bp.table_id = v_table_id
              OR NOT EXISTS (SELECT 1 FROM public.tables t WHERE t.id = bp.table_id AND t.status IS DISTINCT FROM 'closed'))
         AND bp.hand_id <> p_hand_id$n$)
  ) e(sig, old_text, new_text)
  LOOP
    v_def := pg_get_functiondef(v_edit.sig::regprocedure);
    IF (length(v_def) - length(replace(v_def, v_edit.old_text, ''))) / length(v_edit.old_text) <> 1 THEN
      RAISE EXCEPTION '% must hold exactly one occurrence of the edited text: re-read before editing', v_edit.sig
        USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(v_def, v_edit.old_text, v_edit.new_text);
  END LOOP;
END
$edits$;

COMMIT;
