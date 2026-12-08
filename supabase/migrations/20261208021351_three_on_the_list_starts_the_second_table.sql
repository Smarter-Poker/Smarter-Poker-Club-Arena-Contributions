-- @live-proof: (SELECT position('IF v_full_ring AND v_waiting < 3 THEN' IN pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure)) > 0 AND position('IF v_full_ring AND v_waiting < 4 THEN' IN pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure)) = 0 AND position('horse_waitlist_trimmed' IN pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure)) > 0 AND position('fn_cash_hourly_feeder_admissible(g.id)' IN pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure)) > 0)
-- 20261208021351_three_on_the_list_starts_the_second_table.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THREE ON THE LIST STARTS THE SECOND TABLE (Dan 2026-12-07).
--
-- Dan, verbatim, 2026-12-07 20:01 Chicago:
--   "WHY THE FUCK, WOULD WE HAVE 6 PLAYERS ON THE LIST FOR A 1/2 NO LIMIT GAME,
--    INSTEAD OF AUTO STARTING ANOTHER ONE. IF THE GAME IS FULL, ONCE THERE ARE
--    3 PLAYERS ON THE LIST, THE 2ND GAME MUST AUTO START. WHY ISN'T THAT
--    HAPPENING FOR ANY OF THE LIVE GAMES?"
--
-- MEASURED (production, read-only, 2026-12-07 20:02 Chicago):
--   * NLH 1/2 Classic (bc1a347f, 9-handed) sat with 5 horses on
--     cash_game_waitlist (6 when kingfish joined at 02:00:05Z); NLH 0.05/0.10
--     Classic sat with 5, PLO6 0.10/0.25 Classic with 5, PLO4 0.25/0.50 Classic
--     with 4 - all with fn_cash_hourly_feeder_admissible(game_id) = false.
--
-- TWO CAUSES IN fn_cash_cluster_tick_uncapped:
--   1. Full-ring (9-handed) gated opening a 2nd table on `v_waiting < 4`
--      instead of `v_waiting < 3`, so even 3 real players on 1/2 NLH did not
--      auto-start a 2nd table.
--   2. At the Round 3 hourly horse-only table cap (table_cap = 4),
--      fn_cash_hourly_feeder_admissible(g.id) returns false when 0 humans are
--      waiting, yet HorseFleetManager still queued up to 5 horses on
--      cash_game_waitlist. With nothing trimming excess horse-only rows when
--      no 2nd table is admissible, full games displayed 4-6 players stuck on
--      the waitlist without auto-starting a 2nd table.
--
-- THE CHANGE (in public.fn_cash_cluster_tick_uncapped only; zero table DDL,
-- zero hot-table locks, zero money moves, hourly cost caps 100% preserved):
--   1. Lower the full-ring threshold from `v_waiting < 4` to `v_waiting < 3`
--      so once ANY full game (full-ring or 6-max) has 3 players on its list,
--      the 2nd table auto-starts whenever admissible (which is ALWAYS true
--      when any human is on the list, or when cap allows a horse-only 2nd table).
--   2. When a full game has `v_waiting >= 3` and `fn_cash_hourly_feeder_admissible(g.id)`
--      is false (0 humans waiting, floor at horse-only table_cap), cancel excess
--      horse-only `'waiting'` rows beyond 2 (newest first, preserving FIFO for
--      the oldest two). Human rows and `'notified'` offers are never touched.
--      The moment a real player joins as #3 (or cap opens),
--      fn_cash_hourly_feeder_admissible(g.id) is true and the 2nd table
--      auto-starts immediately.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $tick$
DECLARE
  s text;
  n text;
  anchor1 constant text := $a$    IF v_full_ring AND v_waiting < 4 THEN
      -- FULL-RING FEEDER START (Dan 2026-11-08): a nine-handed game opens its
      -- second table for FOUR on the list, not two buyers.
      NULL;$a$;
  repl1 constant text := $r$    IF v_full_ring AND v_waiting < 3 THEN
      -- THREE ON THE LIST STARTS THE SECOND TABLE (Dan 2026-12-07): once a
      -- full game has three players waiting on its list, its second table
      -- auto-starts (was 4 on nine-handed full-ring).
      NULL;$r$;
  anchor2 constant text := $b$      v_actions := v_actions || jsonb_build_object('feeder', 'opened', 'buyers', v_buyers);
    ELSIF v_buyers = 1 THEN$b$;
  repl2 constant text := $r2$      v_actions := v_actions || jsonb_build_object('feeder', 'opened', 'buyers', v_buyers);
    ELSIF v_waiting >= 3 AND NOT public.fn_cash_hourly_feeder_admissible(g.id) THEN
      -- NO FULL GAME CARRIES 3+ ON ITS LIST WITHOUT STARTING A SECOND TABLE
      -- (Dan 2026-12-07): when the hourly horse-only cap refuses a second
      -- table (zero humans on the list, floor at table_cap), trim excess
      -- horse-only 'waiting' rows beyond 2 (newest first, preserving FIFO for
      -- the oldest two). Human rows and 'notified' offers are never touched;
      -- the moment a real player joins as #3 (or cap opens),
      -- fn_cash_hourly_feeder_admissible(g.id) is true and the second table
      -- auto-starts immediately.
      UPDATE public.cash_game_waitlist w
         SET status = 'cancelled', updated_at = v_now
       WHERE w.id IN (
         SELECT w2.id
           FROM public.cash_game_waitlist w2
           JOIN public.profiles p2 ON p2.id = w2.user_id
          WHERE w2.game_id = g.id
            AND w2.status = 'waiting'
            AND coalesce(p2.is_horse, false) = true
          ORDER BY w2.created_at ASC, w2.id ASC
          OFFSET 2
       );
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n > 0 THEN
        v_actions := v_actions || jsonb_build_object('horse_waitlist_trimmed', v_n);
      END IF;
    ELSIF v_buyers = 1 THEN$r2$;
BEGIN
  s := pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure);
  IF md5(s) IS DISTINCT FROM 'c1535a4de3ece939d60e79af26a75679' THEN
    RAISE EXCEPTION 'three_on_list_predecessor_changed:fn_cash_cluster_tick_uncapped:%', md5(s);
  END IF;
  IF (length(s) - length(replace(s, anchor1, ''))) / length(anchor1) <> 1 THEN
    RAISE EXCEPTION 'full_ring_wait_threshold_anchor_missing';
  END IF;
  IF (length(s) - length(replace(s, anchor2, ''))) / length(anchor2) <> 1 THEN
    RAISE EXCEPTION 'feeder_open_tail_anchor_missing';
  END IF;
  n := replace(replace(s, anchor1, repl1), anchor2, repl2);
  EXECUTE n;
END $tick$;

-- @probe-for: public.fn_cash_cluster_tick_uncapped
DO $probe$
BEGIN
  PERFORM public.fn_cash_cluster_tick_uncapped(gen_random_uuid(), 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
