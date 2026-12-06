-- 20261205191108_a_hand_settlement_is_written_once_not_seven_times
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-05 19:11:08 UTC.
--
-- A HAND SETTLEMENT ROW IS WRITTEN TWICE, NOT SEVEN TIMES (2026-12-05, owner
-- order: cut Supabase cost; "FULLY BUILD, FIX AND ENHANCE ALL OF THESE").
--
-- WHAT WAS MEASURED (production, read-only, 2026-12-05):
--   public.ca_settlements is 40 GB. Since the stats reset it took 39.2 M
--   inserts and 235.4 M updates, 0 of them HOT: every update changes
--   updated_at (indexed) and the state (in a partial index), so each one is a
--   new heap tuple plus an entry in each of the five indexes, and each is a
--   full-page image after a checkpoint. Six of those updates per hand come
--   from public.fn_ca_settle_hand_stacks_absolute (every cash, Lightning and
--   tournament hand goes through it): open -> locked_for_calculation ->
--   calculated -> validated -> ledger_posted -> post_commit_verified -> final,
--   all inside the hand's own subtransaction. No other session can ever see
--   an intermediate state: they commit together or roll back together, and
--   every reader (fn_cash_accept_hand_provenance, fn_pnl_cash_hand_evidence,
--   fn_settlement_health, the union P&L proofs) reads 'final' or 'failed'.
--
-- WHAT THIS CHANGES
--   1. fn_ca_settle_hand_stacks_absolute keeps the 'open' insert exactly where
--      it was (it is the row a failure is recorded on) and replaces the six
--      transitions with ONE update at the point the 'final' transition was
--      made: state -> 'final', and the 'calculated' totals, computed at the
--      same point of the function as before from the same variables. The
--      update is guarded exactly as the chain was: a row the chain would have
--      walked to final is walked to final, the totals are written only where
--      the chain's 'calculated' step would have written them, and a row the
--      chain would not have touched is not touched. Every other line of the
--      function (locks, seat writes, conservation, tournament sync, departed
--      seats, rebases, receipts, replay, failure path) is byte-identical.
--   2. fn_ca_settlement_transition_guard still refuses every transition it
--      refused, with one addition: a forward jump to 'final' from any earlier
--      forward state is allowed for exactly the row this transaction named in
--      the transaction-local setting app.ca_settlement_one_write, which only
--      the settlement core sets, immediately before its single update, and
--      clears immediately after. 'final' stays immutable; 'failed' still
--      resumes only at or before ledger_posted.
--   Per hand: 7 ca_settlements row versions -> 2 (and their WAL records and
--   full-page images). Until 20261205145717 installs (04:00 window) each
--   update is also five index entries; after it the updates are heap-only,
--   and this still removes five of the six heap versions per hand. Same
--   final row (state, totals, error_detail, updated_at = the transaction's
--   now()), same returned result, same receipt.
--
-- CLAUDE.md 10.5: nothing here reads horse identity; every hand is settled
--   the same way. 10.9/10.11/10.12: no money moves differently, no repair job,
--   no compensating write. Tournament hands use this function: the tournament
--   branch is untouched and the proof replays tournament hands too.
-- 11.5: proved in disposable PostgreSQL, never against production:
--   scripts/ci/test-a-hand-settlement-is-written-once.py runs the production
--   function and guard and the shipped migration side by side over cash
--   delta, cash absolute, tournament (with a zero-stack vacate), departed seat,
--   rebased seat, replay, conservation failure and failed-row resume, and
--   requires identical seats, players, wallets, receipts, settlements and
--   results, and two settlement row versions per hand instead of seven.
--
-- LOCK FOOTPRINT. CREATE OR REPLACE FUNCTION only: no table or row lock, no
-- install window, one transaction, one schema reload.
--
-- Grants restated from production: fn_ca_settle_hand_stacks_absolute
-- {postgres=X/postgres}; fn_ca_settlement_transition_guard
-- {postgres=X/postgres,service_role=X/postgres}.
--
-- @replaces-md5: public.fn_ca_settle_hand_stacks_absolute(uuid,bigint,jsonb,numeric,numeric,text,numeric)=23ca2aeef6fb62b0f329d52bf838217b
-- @replaces-md5: public.fn_ca_settlement_transition_guard()=c69ec19d86f2184422769187b08191ea

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.fn_ca_settlement_transition_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  ord_old int; ord_new int;
BEGIN
  IF NEW.state = OLD.state THEN RETURN NEW; END IF;
  ord_old := array_position(ARRAY['open','locked_for_calculation','calculated',
              'validated','ledger_posted','post_commit_verified','final'], OLD.state);
  ord_new := array_position(ARRAY['open','locked_for_calculation','calculated',
              'validated','ledger_posted','post_commit_verified','final'], NEW.state);
  IF OLD.state = 'final' THEN
    RAISE EXCEPTION 'settlement % is final and cannot change state', OLD.id;
  END IF;
  IF NEW.state = 'failed' THEN
    NEW.updated_at := now(); RETURN NEW;
  END IF;
  IF OLD.state = 'failed' THEN  -- resume: re-enter anywhere at or before ledger_posted
    IF ord_new IS NULL OR ord_new > 5 THEN
      RAISE EXCEPTION 'failed settlement % may only resume at or before ledger_posted', OLD.id;
    END IF;
    NEW.updated_at := now(); RETURN NEW;
  END IF;
  -- ONE WRITE PER HAND (2026-12-05): the hand settlement core walks every
  -- forward step inside one transaction and records the walk as one update,
  -- for exactly the row it names in this transaction-local setting.
  IF NEW.state = 'final' AND ord_old IS NOT NULL AND ord_old < 7
     AND current_setting('app.ca_settlement_one_write', true) = OLD.id::text THEN
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF ord_old IS NULL OR ord_new IS NULL OR ord_new <> ord_old + 1 THEN
    RAISE EXCEPTION 'invalid settlement transition % -> % for %', OLD.state, NEW.state, OLD.id;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_settlement_transition_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_settlement_transition_guard() TO service_role;

-- A declared guard change is recorded, not raised (20260910143032).
DO $declare$
BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_settlement_transition_guard',
    'migration 20261205191108_a_hand_settlement_is_written_once_not_seven_times');
END $declare$;

DO $subs$
DECLARE
  c_sig CONSTANT text :=
    'public.fn_ca_settle_hand_stacks_absolute(uuid,bigint,jsonb,numeric,numeric,text,numeric)';
  c_pre CONSTANT text := '23ca2aeef6fb62b0f329d52bf838217b';
  c_post CONSTANT text := '21d1cd232cb8d2383f074d24656b05f0';
  v_olds text[] := ARRAY[
$o1$  v_lightning_seats jsonb := '{}'::jsonb;
BEGIN$o1$,
$o2$    UPDATE public.ca_settlements SET state='locked_for_calculation' WHERE id = v_ca_id AND state='open';
$o2$,
$o3$    UPDATE public.ca_settlements SET state='calculated',
      totals = jsonb_build_object('players', v_n, 'net_deltas', round(v_delta_sum,2),
                                  'rake', p_rake, 'bbj', p_bbj, 'inflow', p_inflow,
                                  'mode', CASE WHEN v_delta_mode THEN 'delta' ELSE 'absolute' END,
                                  'rebased', v_rebased, 'ref', p_ref, 'departed', v_departed)
      WHERE id = v_ca_id AND state='locked_for_calculation';$o3$,
$o4$    UPDATE public.ca_settlements SET state='validated' WHERE id = v_ca_id AND state='calculated';
$o4$,
$o5$    UPDATE public.ca_settlements SET state='ledger_posted' WHERE id = v_ca_id AND state='validated';
$o5$,
$o6$    UPDATE public.ca_settlements SET state='post_commit_verified' WHERE id = v_ca_id AND state='ledger_posted';
$o6$,
$o7$    UPDATE public.ca_settlements SET state='final' WHERE id = v_ca_id AND state='post_commit_verified';$o7$
  ];
  v_news text[] := ARRAY[
$n1$  v_lightning_seats jsonb := '{}'::jsonb;
  -- ONE SETTLEMENT WRITE PER HAND (20261205191108): the 'calculated' totals,
  -- computed where they always were and written with the single final update.
  v_settlement_totals jsonb;
BEGIN$n1$,
'',
$n3$    v_settlement_totals := jsonb_build_object('players', v_n, 'net_deltas', round(v_delta_sum,2),
                                  'rake', p_rake, 'bbj', p_bbj, 'inflow', p_inflow,
                                  'mode', CASE WHEN v_delta_mode THEN 'delta' ELSE 'absolute' END,
                                  'rebased', v_rebased, 'ref', p_ref, 'departed', v_departed);$n3$,
'',
'',
'',
$n7$    /* ONE SETTLEMENT WRITE PER HAND (20261205191108). The six forward
       transitions all happened inside this subtransaction, invisible to every
       other session, each a new tuple in all five indexes. They are one update
       now, guarded exactly as the chain was: a row the chain walked to final
       is walked to final, the totals land only where its 'calculated' step
       wrote them, and any other row is left alone. The guard admits the jump
       for this row only while the setting names it. */
    PERFORM set_config('app.ca_settlement_one_write', v_ca_id::text, true);
    UPDATE public.ca_settlements
       SET state='final',
           totals = CASE WHEN state IN ('open','locked_for_calculation')
                         THEN v_settlement_totals ELSE totals END
     WHERE id = v_ca_id
       AND state IN ('open','locked_for_calculation','calculated','validated',
                     'ledger_posted','post_commit_verified');
    PERFORM set_config('app.ca_settlement_one_write', '', true);$n7$
  ];
  v_sig regprocedure;
  v_def text;
  v_n integer;
  v_acl text; v_owner oid; v_definer boolean; v_config text[];
BEGIN
  v_sig := to_regprocedure(c_sig);
  IF v_sig IS NULL THEN
    RAISE EXCEPTION 'one settlement write: missing function %', c_sig;
  END IF;
  SELECT p.proowner, p.prosecdef, p.proconfig, COALESCE(p.proacl::text, '')
    INTO v_owner, v_definer, v_config, v_acl
    FROM pg_catalog.pg_proc p WHERE p.oid = v_sig;
  v_def := pg_get_functiondef(v_sig);
  IF md5(v_def) IS DISTINCT FROM c_pre THEN
    RAISE EXCEPTION 'one settlement write: % pre-image drifted: got %, expected %',
      c_sig, md5(v_def), c_pre;
  END IF;
  FOR i IN 1..array_length(v_olds, 1) LOOP
    v_n := (length(v_def) - length(replace(v_def, v_olds[i], ''))) / length(v_olds[i]);
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'one settlement write: anchor % occurred % times (expected 1)', i, v_n;
    END IF;
    v_def := replace(v_def, v_olds[i], v_news[i]);
  END LOOP;
  IF position('UPDATE public.ca_settlements SET state=' IN v_def) > 0
     AND (length(v_def) - length(replace(v_def, 'UPDATE public.ca_settlements SET state=', '')))
           / length('UPDATE public.ca_settlements SET state=') <> 1 THEN
    RAISE EXCEPTION 'one settlement write: a forward transition survived';
  END IF;
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_sig)) IS DISTINCT FROM c_post THEN
    RAISE EXCEPTION 'one settlement write: post-image mismatch: got %, expected %',
      md5(pg_get_functiondef(v_sig)), c_post;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
     WHERE p.oid = v_sig
       AND (p.proowner IS DISTINCT FROM v_owner
            OR p.prosecdef IS DISTINCT FROM v_definer
            OR p.proconfig IS DISTINCT FROM v_config
            OR COALESCE(p.proacl::text, '') IS DISTINCT FROM v_acl)) THEN
    RAISE EXCEPTION 'one settlement write: % metadata changed', c_sig;
  END IF;
END $subs$;

REVOKE ALL ON FUNCTION public.fn_ca_settle_hand_stacks_absolute(uuid,bigint,jsonb,numeric,numeric,text,numeric)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
