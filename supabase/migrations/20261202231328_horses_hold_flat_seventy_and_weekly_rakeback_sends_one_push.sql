-- 20261202231328_horses_hold_flat_seventy_and_weekly_rakeback_sends_one_push.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: position('HORSES ARE A FLAT SEVENTY' in pg_get_functiondef('public.fn_member_rakeback_explicit_guard()'::regprocedure)) > 0 AND position('push_outbox' in pg_get_functiondef('smarter_private.prepare_weekly_rakeback_credit_notices()'::regprocedure)) = 0
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.club_members cm JOIN public.profiles p ON p.id = cm.user_id JOIN public.clubs c ON c.id = cm.club_id WHERE p.is_horse AND cm.role = 'player' AND cm.status IN ('active','approved') AND c.retired_at IS NULL AND (cm.player_rakeback_pct IS DISTINCT FROM 0.7000 OR cm.player_rakeback_explicit IS NOT TRUE OR cm.rakeback_rate IS DISTINCT FROM 0.70))
--
-- WHAT THIS CHANGES, AND WHY:
--
-- 1. Every horse playing in a club earns a flat 70% rakeback (Dan; set for the
--    fleet in 20261102142544). That migration fixed the rows that existed at
--    the time and nothing that came after. Forty minutes later the horse club
--    split (fn_ca_horse_club_split_execute) inserted horses into Deep Stack
--    Society with the column defaults: player_rakeback_pct 0, explicit false.
--    fn_rakeback_split_write then paid those 22 horses on the volume ladder
--    (5% / 10% / 15%) for four weeks instead of 70%. Read from production on
--    2026-12-02: 22 Deep Stack Society horse memberships at 0, every other
--    active horse player (978 rows) at 0.7000.
--
--    The cause is that the rate was a one-time data write, not a rule of the
--    row. fn_member_rakeback_explicit_guard already runs BEFORE every INSERT
--    into club_members and every UPDATE of the rate columns. It now also
--    writes the flat rate onto any horse player row, so no insert path, today's
--    or a future one, can create a horse at another rate. CREATE OR REPLACE
--    FUNCTION takes no lock on club_members.
--
-- 2. The 22 rows are corrected here, through the same rule. No money moves:
--    weeks already paid stay as paid; any back-pay is a separate owner decision.
--
-- 3. No net is added. Departed horse rows (162 in live clubs, 191 in retired
--    ones) are frozen history: fn_guard_membership_lifecycle_write refuses to
--    touch them, and a horse never returns to a club it is not assigned to
--    (20261102141229), so a rejoin that keeps an old rate cannot happen. Every
--    new horse row is an INSERT, and the trigger writes the rate on it.
--
-- 4. One rakeback push per person, not two. Every weekly rakeback credit
--    queued a 'weekly_rakeback_credit' push from
--    prepare_weekly_rakeback_credit_notices, and weekly_payout_finalize sends
--    'rakeback_received' to the same people half an hour later (Nov 30: 1,039
--    and 1,043 recipients). The credit notice and its email stay; only the
--    duplicate push is removed. The 'rakeback_received' push is the one every
--    recipient keeps (Dan: push to every rakeback recipient once rakeback is
--    sent).

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '10s';

DO $preimage$
DECLARE v record;
BEGIN
 FOR v IN SELECT * FROM (VALUES
   ('public.fn_member_rakeback_explicit_guard()', '7afde97b841511ee0553beeb6a703bc7'),
   ('smarter_private.prepare_weekly_rakeback_credit_notices()', 'c92e7b0a5c5774df6402c8f6cbbaf1f7')) AS x(sig, digest)
 LOOP
  IF to_regprocedure(v.sig) IS NULL OR
     md5(pg_get_functiondef(v.sig::regprocedure)) IS DISTINCT FROM v.digest THEN
   RAISE EXCEPTION 'horse_flat_seventy_predecessor_changed:%', v.sig;
  END IF;
 END LOOP;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_member_rakeback_explicit_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE changed boolean;
BEGIN
 IF TG_OP='INSERT' THEN changed:=coalesce(NEW.player_rakeback_pct,0)<>0 OR NEW.player_rakeback_explicit;
 ELSE changed:=NEW.player_rakeback_pct IS DISTINCT FROM OLD.player_rakeback_pct OR NEW.player_rakeback_explicit IS DISTINCT FROM OLD.player_rakeback_explicit; END IF;
 IF changed AND current_user NOT IN ('postgres','supabase_admin','service_role') THEN
  RAISE EXCEPTION 'Individual Rakeback Must Be Set Through Its Agreement RPC' USING ERRCODE='42501'; END IF;
 -- HORSES ARE A FLAT SEVENTY (Dan): every horse playing in a club earns 70%,
 -- however the row was written. This is the rule of the row, not a one-time fix.
 IF NEW.role='player' AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=NEW.user_id AND p.is_horse) THEN
  NEW.player_rakeback_pct:=0.7000; NEW.player_rakeback_explicit:=true; NEW.rakeback_rate:=0.70;
 END IF;
 RETURN NEW;
END
$function$;

-- The 22 Deep Stack Society horses (and anything else off the rate) now.
-- The trigger above writes the flat rate on this UPDATE, and the explicit SET
-- says the same thing, so the row is right whichever one a reader looks at.
UPDATE public.club_members cm
   SET player_rakeback_pct=0.7000, player_rakeback_explicit=true, rakeback_rate=0.70
  FROM public.profiles p, public.clubs c
 WHERE p.id=cm.user_id AND c.id=cm.club_id AND p.is_horse AND cm.role='player'
   AND cm.status IN ('active','approved') AND c.retired_at IS NULL
   AND (cm.player_rakeback_pct IS DISTINCT FROM 0.7000 OR cm.player_rakeback_explicit IS NOT TRUE
        OR cm.rakeback_rate IS DISTINCT FROM 0.70);

CREATE OR REPLACE FUNCTION smarter_private.prepare_weekly_rakeback_credit_notices()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE batch record; credit record; headline text; notice_body text;
BEGIN
 -- ONE PUSH PER RECIPIENT: the rakeback push is weekly_payout_finalize's
 -- 'rakeback_received'. This prepares the statement notice and its email only.
 FOR batch IN SELECT q.*,r.receipt, (sc.item->>'period_start')::timestamptz starts,(sc.item->>'period_end')::timestamptz ends
 FROM smarter_private.weekly_rakeback_notice_rounds q
 JOIN smarter_private.weekly_payout_round_receipts r USING(run_id,scope_kind,scope_id,round_no)
 JOIN public.weekly_accounting_payout_pauses p USING(run_id) CROSS JOIN LATERAL jsonb_array_elements(p.scope_plan) sc(item)
 WHERE q.prepared_at IS NULL AND sc.item->>'kind'=q.scope_kind AND sc.item->>'id'=q.scope_id::text
 ORDER BY r.paid_at LIMIT 1 FOR UPDATE OF q SKIP LOCKED LOOP
  FOR credit IN SELECT x.*,c.name,
   smarter_private.weekly_rakeback_email_destination(x.user_id,x.club_id,x.kind) destination
  FROM smarter_private.weekly_posted_rakeback_credits(batch.scope_kind,batch.scope_id,batch.round_no,batch.receipt,batch.starts,batch.ends) x
  JOIN public.clubs c ON c.id=x.club_id JOIN public.profiles pf ON pf.id=x.user_id
  WHERE NOT public.fn_ca_is_cert_account(x.user_id) LOOP
   headline:=CASE credit.kind WHEN 'club' THEN 'Club Rakeback' WHEN 'agent' THEN 'Agent Rakeback' ELSE 'Player Rakeback' END;
   notice_body:=credit.name||' credited '||to_char(credit.amount,'FM999,999,999,999,990.00')||' chips for the week ending '||
     to_char((batch.ends AT TIME ZONE 'America/Los_Angeles')::date-1,'Mon DD, YYYY')||'.';
   INSERT INTO smarter_private.weekly_rakeback_credit_notices(receipt_id,kind,user_id,club_id,amount,title,body,push_id,email_status,email_reason)
    VALUES(credit.receipt_id,credit.kind,credit.user_id,credit.club_id,credit.amount,headline,notice_body,gen_random_uuid(),
     CASE WHEN credit.destination IS NULL THEN 'skipped' ELSE 'pending' END,
     CASE WHEN credit.destination IS NULL THEN 'no_eligible_verified_destination' END)
    ON CONFLICT DO NOTHING;
  END LOOP;
  UPDATE smarter_private.weekly_rakeback_notice_rounds SET prepared_at=now()
   WHERE (run_id,scope_kind,scope_id,round_no)=(batch.run_id,batch.scope_kind,batch.scope_id,batch.round_no);
 END LOOP;
END $function$;

-- Runs the new body once (no rounds are pending outside Monday's payout, so it
-- reads and returns; on a Monday it prepares and then unwinds them).
-- @probe-for: smarter_private.prepare_weekly_rakeback_credit_notices
DO $probe$
BEGIN
  PERFORM smarter_private.prepare_weekly_rakeback_credit_notices();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $verify$
BEGIN
 IF position('HORSES ARE A FLAT SEVENTY' in pg_get_functiondef('public.fn_member_rakeback_explicit_guard()'::regprocedure)) = 0 THEN
  RAISE EXCEPTION 'HORSE_FLAT_SEVENTY_GUARD';
 END IF;
 IF position('push_outbox' in pg_get_functiondef('smarter_private.prepare_weekly_rakeback_credit_notices()'::regprocedure)) > 0 THEN
  RAISE EXCEPTION 'WEEKLY_RAKEBACK_DUPLICATE_PUSH';
 END IF;
 IF EXISTS (SELECT 1 FROM public.club_members cm JOIN public.profiles p ON p.id=cm.user_id JOIN public.clubs c ON c.id=cm.club_id
   WHERE p.is_horse AND cm.role='player' AND cm.status IN ('active','approved') AND c.retired_at IS NULL
     AND (cm.player_rakeback_pct IS DISTINCT FROM 0.7000 OR cm.player_rakeback_explicit IS NOT TRUE OR cm.rakeback_rate IS DISTINCT FROM 0.70)) THEN
  RAISE EXCEPTION 'HORSE_FLAT_SEVENTY_ROWS';
 END IF;
END $verify$;

COMMIT;
