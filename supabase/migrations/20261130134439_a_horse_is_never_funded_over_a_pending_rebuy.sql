-- 20261130134439_a_horse_is_never_funded_over_a_pending_rebuy.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A HORSE IS NEVER FUNDED OVER A PENDING REBUY
--
-- Reliability incident 59818085 (weekly_pnl_precertify), 2026-11-30: the union
-- P&L for the week ending 2026-11-30 08:00 UTC stays blocked on ONE hand,
-- table 85c580c7 #61255040 (2026-11-28 16:58:47 UTC).
--
-- READ FROM ROWS. Horse 13f916ec busted in hand #61254999 (16:58:17). Two doors
-- then funded that one bust:
--   16:58:18.161  table_pending_addons 3d3ff85b, kind rebuy, 400.00 (the same
--                 pending rebuy a browser leaves), wallet 6035.74 -> 5635.74;
--   16:58:19.659  fn_horse_fund_from_treasury (engine bust rebuy), 400.00
--                 straight onto the seat, wallet 5635.74 -> 5235.74, stack 0 -> 400.
-- The pending rebuy was refunded in full at 16:58:47 (applied 0.00, refunded
-- 400.00), so the horse was never short. But the hand's evidence now carries a
-- pending application and a direct pre-hand credit on one occupancy, which the
-- original-funding proof cannot certify, and the week's union statements wait.
--
-- The Lightning top-up door closed this same race on 2026-11-19
-- (20261119050653). The ordinary horse funding door did not.
--
-- THE FIX. fn_horse_fund_from_treasury takes the treasury and seat row locks
-- (the order its body already uses) and refuses,
-- before any receipt claim is kept or any debit, while the horse has an
-- unresolved table_pending_addons row on that table:
--   {success:false, pending:true, error:'rebuy_already_pending'}.
-- The pending row is the bust's rebuy, exactly as for a human (10.5: one rebuy
-- in flight per seat, whoever owns the seat). The engine maps the answer to
-- 'pending': it keeps the seat and asks the ledger sweep to deliver the row.
-- An engine still on the old build reads the answer as unknown, which also
-- keeps the seat and funds nothing, so install order does not matter.
--
-- @live-proof: (SELECT position('A HORSE IS NEVER FUNDED OVER A PENDING REBUY (20261130134439)' IN pg_get_functiondef('public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)'::regprocedure)) > 0 AND position('rebuy_already_pending' IN pg_get_functiondef('public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)'::regprocedure)) > 0)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)'::regprocedure);
  v_old text := $o$  PERFORM public.fn_assert_cash_chip_purchase_table(p_table_id);
  v_response := public.fn_horse_fund_from_treasury_before_maintenance_gate($o$;
  v_new text := $n$  /* A HORSE IS NEVER FUNDED OVER A PENDING REBUY (20261130134439). One
     rebuy in flight per seat, whoever owns it: the pending row is this bust's
     rebuy. The treasury row then the seat row are locked in the same order
     the funding body below already takes them, so no new lock order exists;
     the seat lock serializes this check with the door that writes pending
     rows. Nothing is debited and the receipt claim is released. */
  PERFORM 1 FROM public.clubs c WHERE c.id = v_fund_club FOR UPDATE;
  PERFORM 1 FROM public.table_seats ts
   WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL
   FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.table_pending_addons pa
              WHERE pa.table_id = p_table_id AND pa.user_id = p_user_id
                AND pa.resolved_at IS NULL) THEN
    PERFORM public.fn_release_entry_purchase_claim(
      'horse_funding', p_op_id::text, v_request
    );
    RETURN jsonb_build_object('success', false, 'pending', true, 'error', 'rebuy_already_pending');
  END IF;

  PERFORM public.fn_assert_cash_chip_purchase_table(p_table_id);
  v_response := public.fn_horse_fund_from_treasury_before_maintenance_gate($n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '333e4d276480e5d4cb37c0ffb970a07e' THEN
    RAISE EXCEPTION 'preimage of fn_horse_fund_from_treasury changed: re-read before editing' USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'fn_horse_fund_from_treasury must hold the edited text exactly once' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END
$edit$;

-- @probe-for: public.fn_horse_fund_from_treasury
DO $probe$
DECLARE v_r jsonb;
BEGIN
  v_r := public.fn_horse_fund_from_treasury(gen_random_uuid(), gen_random_uuid(), 10, gen_random_uuid());
  IF v_r->>'success' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'probe expected false for unknown table, got %', v_r;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
