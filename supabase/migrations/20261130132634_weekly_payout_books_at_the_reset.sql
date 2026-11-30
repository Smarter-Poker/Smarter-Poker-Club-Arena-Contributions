-- 20261130132634_weekly_payout_books_at_the_reset.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE WEEKLY PAYOUT BOOKS AT THE FIRST MINUTE AFTER THE 04:00 RESET
-- (Monday 2026-11-30: due 04:00 Chicago, frozen to 04:05 as designed, booked 04:17).
--
-- WHAT HAPPENED (production, read only, 2026-11-30).
--   * Every book of the week (union fade0000-...-0001 and the standalone clubs
--     581bec62, 8791a0ab, df6d2983) was prepared by 02:47 and certified by
--     03:37, and smarter_private.weekly_prepared_payout_plans is true for all
--     four. No proof, partial, certificate, clean window, agent plan,
--     recompute request, source change or blocked cash source changed between
--     03:37 and 04:20.
--   * Job 528 (weekly_payout_next_round) was frozen 04:00-04:05. From 04:06
--     every tick ran ~2.8 s and returned without booking (04:10 and 04:15
--     lost the scheduler key to job 272 instead). 04:17 booked in 6.4 s with
--     nothing in the data different.
--   * Job 528 and the four weekly-prep-shard jobs (523-526) all start at
--     :00.1 and all spend their first ~1.4 s computing the same
--     weekly_payout_scope_plan (measured 1.43 s), which lists the union
--     first. So at ~:01.6 every minute the booking try-locked the union
--     book's 'union-accounting:' key in the same instant the shards recorded
--     their runs and started on the union: shard 0 refreshes it under the
--     exclusive key, every preparation unit takes the key shared, shard 1
--     publishes its player plan under the exclusive key. The single try-lock
--     lost, the union was left out, and with one book missing before
--     due+45 minutes the payout waits ('rounds_waiting_for_preparation').
--     Postgres logged the other half of the race: from 04:06 to 04:16 shard 1
--     waited ~1.2 s each minute for club 581bec62's key
--     [5,2051908880,3900341594,1], which the payout had taken after losing
--     the union (weekly_prep_shard_runs: shard 1 ran :01.6 to :03.0 on
--     exactly those minutes, 0.2 s otherwise; every run prepared 0 units).
--   * The reason was never kept: a lost lock is a silent CONTINUE and every
--     other refusal ends in EXCEPTION WHEN OTHERS THEN NULL, so the green
--     03:30 readiness check was the last signal and nothing fired at 04:06.
--   Earlier Mondays have the same shape: 2026-11-16 prepared by 02:49 and
--   booked 04:32; 2026-11-09 booked 04:47.
--
-- THE FIX (root cause first, then hardening).
--   1. weekly_prep_shard stands aside from a book whose payout plans are
--      already prepared: it filters the plan through
--      weekly_prepared_payout_plans (a STABLE read that takes no lock) before
--      it records a run, so once the week is prepared the shards take no book
--      key at all. A book becomes unprepared again the moment anything it
--      rests on changes (an unrecomputed weekly_payout_source_changes row, a
--      clean window older than a source change, an expired certificate or
--      proof), and the shards pick it up on their next minute.
--   2. The booking no longer loses the minute to a key held for a moment:
--      weekly_payout_next_round tries the scheduler key for up to 20 s and
--      each book's key for up to 10 s (0.25 s steps, try-locks only, so no
--      lock queue and no deadlock), then proves the plans exactly as before
--      through weekly_lock_prepared_payout.
--   3. Every book left out of a booking tick is recorded with its reason
--      (scope_lock_busy, plans_not_prepared, preparation_refused with the
--      preparation's answer, close_windows_pending, or the error's SQLSTATE
--      and message) in the tick's result instead of being swallowed.
--   4. Two alerts, both resolving themselves:
--      WeeklyPayoutNotReadyAtReset (job 527, its 04:05 slot): a book of the
--      week is not prepared five minutes after the payout time and nothing
--      is booked. WeeklyPayoutNotBookedAfterReset (job 528, any tick from
--      due+5 minutes that does not book): carries the per-book reasons of
--      the first such tick. The booking resolves both.
--
-- Nothing else changes: the gates, the prepared-plan proof, the 45-minute
-- partial-booking rule, rounds 1-3 and finalize are byte-identical. Each
-- function is rewritten from its own live definition: the preimage md5 is
-- pinned, each anchor must occur exactly once, owner/ACL/security/config are
-- proven unchanged, and the postimage must equal the intended text. It takes
-- no table lock (not a window file), touches no table and writes no data:
-- the week of 2026-11-23 is paid and is not replayed. Horses are players:
-- nothing here reads is_horse.
--
-- @live-proof: position('BOOK AT THE RESET (20261130)' IN pg_get_functiondef('smarter_private.weekly_prep_shard(integer,integer)'::regprocedure)) > 0 AND position('BOOK AT THE RESET (20261130)' IN pg_get_functiondef('smarter_private.weekly_payout_next_round()'::regprocedure)) > 0 AND position('WeeklyPayoutNotReadyAtReset' IN pg_get_functiondef('smarter_private.weekly_payout_readiness_check()'::regprocedure)) > 0 AND NOT has_function_privilege('service_role','smarter_private.weekly_payout_next_round()','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

DO $rewrite_weekly_payout_books_at_the_reset$
DECLARE
  targets text[] := ARRAY[
    'smarter_private.weekly_prep_shard(integer,integer)',
    'smarter_private.weekly_payout_next_round()',
    'smarter_private.weekly_payout_readiness_check()'
  ];
  pins text[] := ARRAY[
    'c14b5c71d91f0119865cf0f64300f55e',
    '92fdeabcb6e44cb9b216446c60798774',
    '59496ce422e881212b1474fcddd003f3'
  ];
  -- anchors[t][j] / repls[t][j]: the j-th edit of target t (NULL: no edit).
  anchors text[];
  repls text[];
  d text;
  p text;
  m jsonb;
  m2 jsonb;
  k int;
  i int;
  j int;
BEGIN
  anchors := ARRAY[
    -- weekly_prep_shard
    [$a$ IF plan IS NULL OR jsonb_array_length(plan)=0 THEN RETURN; END IF;
 INSERT INTO smarter_private.weekly_prep_shard_runs$a$,
     NULL, NULL, NULL, NULL, NULL],
    -- weekly_payout_next_round
    [$a$budget interval; policy smarter_private.daily_window_policy%ROWTYPE;$a$,
     $a$ IF NOT pg_try_advisory_xact_lock(hashtextextended('union-accounting-scheduler',0)) THEN RETURN jsonb_build_object('stage','scheduler_busy'); END IF;$a$,
     $a$    IF NOT smarter_private.weekly_lock_prepared_payout(item->>'kind',(item->>'id')::uuid,(item->>'period_start')::timestamptz,(item->>'period_end')::timestamptz) THEN
     PERFORM public.fn_weekly_accounting_attempt_end();
     CONTINUE;$a$,
     $a$    IF prep->>'success'='true' AND NOT pending THEN ready:=ready||jsonb_build_array(item); END IF;
   EXCEPTION WHEN OTHERS THEN NULL;$a$,
     $a$   RETURN jsonb_build_object('stage','rounds_waiting_for_preparation','ready',ready,'owed',plan);$a$,
     $a$  RETURN jsonb_build_object('stage','rounds_booked','run_id',r.run_id,'scopes',ready);$a$],
    -- weekly_payout_readiness_check
    [$a$ IF n<due-interval '30 minutes' OR n>=due-interval '25 minutes' THEN RETURN NULL; END IF;$a$,
     $a$ev.event_key = 'not-ready-at-0330:' || e::text$a$,
     $a$'not-ready-at-0330:'||e::text,'WeeklyPayoutNotReadyHalfHourBefore'$a$,
     NULL, NULL, NULL]
  ];
  repls := ARRAY[
    [$r$ -- BOOK AT THE RESET (20261130): a book whose payout plans are already prepared has no
 -- preparation left, yet every unit and publish of it takes the book's key, and the payout
 -- booking try-locks that key in the same second (both spend ~1.4 s on this plan first and
 -- both start with the union). On 2026-11-30 the shards took the union key at :01.6 every
 -- minute from 04:06, the booking lost it, and the payout waited until 04:17. Stand aside
 -- from prepared books (a lock-free STABLE read); a book that anything changes under is
 -- unprepared again and comes back here on the next minute.
 SELECT COALESCE(jsonb_agg(x ORDER BY o),'[]'::jsonb) INTO plan FROM jsonb_array_elements(plan) WITH ORDINALITY a(x,o)
  WHERE smarter_private.weekly_prepared_payout_plans(x->>'kind',(x->>'id')::uuid,(x->>'period_start')::timestamptz,(x->>'period_end')::timestamptz) IS NOT TRUE;
 IF plan IS NULL OR jsonb_array_length(plan)=0 THEN RETURN; END IF;
 INSERT INTO smarter_private.weekly_prep_shard_runs$r$,
     NULL, NULL, NULL, NULL, NULL],
    [$r$budget interval; policy smarter_private.daily_window_policy%ROWTYPE;
 tries int; got boolean; why jsonb:='[]'::jsonb;$r$,
     $r$ -- BOOK AT THE RESET (20261130): job 272 holds the scheduler key ~1.5 s in its :x0/:x5
 -- slots (04:10 and 04:15 on 2026-11-30). Wait for it briefly, try-locks only, instead of
 -- losing the minute.
 FOR tries IN 1..80 LOOP
  EXIT WHEN pg_try_advisory_xact_lock(hashtextextended('union-accounting-scheduler',0));
  IF tries=80 THEN RETURN jsonb_build_object('stage','scheduler_busy'); END IF;
  PERFORM pg_sleep(0.25);
 END LOOP;$r$,
     $r$    -- BOOK AT THE RESET (20261130): a book's key held for a moment by another job is not a
    -- book that is unready. Try it for up to 10 s, then prove the plans exactly as before.
    got:=false;
    FOR tries IN 1..40 LOOP
     got:=pg_try_advisory_xact_lock(hashtextextended(CASE WHEN item->>'kind'='union' THEN 'union-accounting:' ELSE 'club-accounting:' END
       ||((item->>'id')::uuid)::text||':'||extract(epoch FROM (item->>'period_start')::timestamptz)::text||':'||extract(epoch FROM (item->>'period_end')::timestamptz)::text,0));
     EXIT WHEN got;
     PERFORM pg_sleep(0.25);
    END LOOP;
    IF NOT got OR NOT smarter_private.weekly_lock_prepared_payout(item->>'kind',(item->>'id')::uuid,(item->>'period_start')::timestamptz,(item->>'period_end')::timestamptz) THEN
     PERFORM public.fn_weekly_accounting_attempt_end();
     why:=why||jsonb_build_array(jsonb_build_object('scope',item,'reason',CASE WHEN got THEN 'plans_not_prepared' ELSE 'scope_lock_busy' END,'at',clock_timestamp()));
     CONTINUE;$r$,
     $r$    IF prep->>'success'='true' AND NOT pending THEN ready:=ready||jsonb_build_array(item);
    ELSE why:=why||jsonb_build_array(jsonb_build_object('scope',item,'reason',CASE WHEN pending THEN 'close_windows_pending' ELSE 'preparation_refused' END,
      'preparation',left(prep::text,500),'at',clock_timestamp()));
    END IF;
   EXCEPTION WHEN OTHERS THEN
    why:=why||jsonb_build_array(jsonb_build_object('scope',item,'reason','error','sqlstate',SQLSTATE,'error',left(SQLERRM,300),'at',clock_timestamp()));$r$,
     $r$   -- BOOK AT THE RESET (20261130): from five minutes after the payout time, a tick that does
   -- not book says so, with each left-out book's reason (the first tick's evidence is kept).
   IF n>=due+interval '5 minutes' THEN
    BEGIN
     PERFORM public.fn_record_operational_alert('weekly-payout','not-booked-after-reset:'||e::text,'WeeklyPayoutNotBookedAfterReset','firing','critical',
      jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','period_end',e,'due',due,'ready',ready,'owed',plan,'waiting',why,'observed_at',n));
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
   END IF;
   RETURN jsonb_build_object('stage','rounds_waiting_for_preparation','ready',ready,'owed',plan,'waiting',why);$r$,
     $r$  -- BOOK AT THE RESET (20261130): the booking resolves this week's not-booked/not-ready alerts.
  UPDATE public.operational_alert_events ev
     SET status='resolved',payload=ev.payload||jsonb_build_object('resolved_at',clock_timestamp(),'resolution','the weekly payout was booked','run_id',r.run_id)
   WHERE ev.source='weekly-payout' AND ev.event_key IN('not-booked-after-reset:'||e::text,'not-ready-at-0405:'||e::text) AND ev.status='firing';
  RETURN jsonb_build_object('stage','rounds_booked','run_id',r.run_id,'scopes',ready,'waiting',why);$r$],
    [$r$ -- BOOK AT THE RESET (20261130): a second look in the 04:05 slot, five minutes after the
 -- payout time, unless the payout is already booked.
 IF NOT ((n>=due-interval '30 minutes' AND n<due-interval '25 minutes')
   OR (n>=due+interval '5 minutes' AND n<due+interval '10 minutes'
     AND NOT EXISTS(SELECT FROM public.weekly_accounting_payout_pauses p WHERE p.period_end=e AND p.instance_id='weekly-payout-rounds'))) THEN RETURN NULL; END IF;$r$,
     $r$ev.event_key IN ('not-ready-at-0330:' || e::text, 'not-ready-at-0405:' || e::text)$r$,
     $r$CASE WHEN n<due THEN 'not-ready-at-0330:' ELSE 'not-ready-at-0405:' END||e::text,CASE WHEN n<due THEN 'WeeklyPayoutNotReadyHalfHourBefore' ELSE 'WeeklyPayoutNotReadyAtReset' END$r$,
     NULL, NULL, NULL]
  ];
  FOR i IN 1..3 LOOP
    d := pg_get_functiondef(targets[i]::regprocedure);
    IF md5(d) IS DISTINCT FROM pins[i] THEN
      RAISE EXCEPTION 'BOOK_AT_THE_RESET_PREIMAGE % %', targets[i], md5(d) USING ERRCODE = '55000';
    END IF;
    SELECT jsonb_build_object('o', proowner, 'a', proacl, 's', prosecdef, 'c', proconfig, 'v', provolatile, 'k', prokind)
      INTO m FROM pg_proc WHERE oid = targets[i]::regprocedure;
    p := d;
    FOR j IN 1..6 LOOP
      CONTINUE WHEN anchors[i][j] IS NULL;
      k := (length(p) - length(replace(p, anchors[i][j], ''))) / length(anchors[i][j]);
      IF k <> 1 THEN
        RAISE EXCEPTION 'BOOK_AT_THE_RESET_ANCHOR_COUNT % % %', targets[i], j, k USING ERRCODE = '55000';
      END IF;
      p := replace(p, anchors[i][j], repls[i][j]);
    END LOOP;
    EXECUTE p;
    SELECT jsonb_build_object('o', proowner, 'a', proacl, 's', prosecdef, 'c', proconfig, 'v', provolatile, 'k', prokind)
      INTO m2 FROM pg_proc WHERE oid = targets[i]::regprocedure;
    IF m2 IS DISTINCT FROM m OR pg_get_functiondef(targets[i]::regprocedure) <> p THEN
      RAISE EXCEPTION 'BOOK_AT_THE_RESET_POSTIMAGE %', targets[i] USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$rewrite_weekly_payout_books_at_the_reset$;

COMMIT;
