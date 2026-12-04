-- Tier 2. Club welcomes belong to a membership admission. Agent introductions
-- belong to an actual downline assignment, which can change during an admission.
-- Keep existing pending receipts valid. No backfill or historical messages.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
DO $$ BEGIN
 IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_capture_club_messenger_admission()'::regprocedure) <> '01736c12ae1f32073fe40611f16ac6a5'
 OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_deliver_club_messenger_welcome()'::regprocedure) <> '0a95c7ce4879483f00628b081b655402'
 OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_dispatch_club_owner_welcomes(integer)'::regprocedure) <> 'bd437f5a0d3f6ddd4853c5d52f7da313'
 THEN RAISE EXCEPTION 'Welcome routine preimage changed'; END IF;
END $$;

ALTER TABLE public.club_messenger_admissions ADD COLUMN owner_generation uuid;

CREATE OR REPLACE FUNCTION public.fn_capture_club_messenger_admission()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions AS $$
DECLARE v_active boolean; v_previous boolean:=false; v_assignment_changed boolean:=false;
BEGIN
 v_active:=NEW.is_active=true AND NEW.status IN ('active','approved') AND NEW.membership_lifecycle_status='active';
 IF TG_OP='UPDATE' THEN
  v_previous:=OLD.is_active=true AND OLD.status IN ('active','approved') AND OLD.membership_lifecycle_status='active';
  v_assignment_changed:=NEW.agent_id IS DISTINCT FROM OLD.agent_id;
 END IF;
 IF v_active AND (NOT v_previous OR v_assignment_changed) THEN
  INSERT INTO public.club_messenger_admissions AS current_admission(club_id,user_id,active) VALUES(NEW.club_id,NEW.user_id,true)
  ON CONFLICT(club_id,user_id) DO UPDATE SET generation=EXCLUDED.generation,
   owner_generation=CASE WHEN v_previous
     THEN coalesce(current_admission.owner_generation,current_admission.generation)
     ELSE EXCLUDED.generation END,
   active=true,transaction_id=txid_current(),started_at=now();
 ELSIF NOT v_active THEN
  UPDATE public.club_messenger_admissions SET active=false WHERE club_id=NEW.club_id AND user_id=NEW.user_id;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.fn_deliver_club_messenger_welcome()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions AS $$
DECLARE v_member record; v_admission record; v_sender uuid; v_owner uuid; v_template record; v_result jsonb;
BEGIN
 SELECT * INTO v_member FROM public.club_members WHERE club_id=NEW.club_id AND user_id=NEW.user_id;
 IF NOT FOUND OR v_member.is_active IS NOT TRUE OR v_member.status NOT IN ('active','approved') OR v_member.membership_lifecycle_status<>'active' THEN RETURN NEW; END IF;
 IF public.fn_ca_is_cert_account(NEW.user_id) THEN RETURN NEW; END IF;
 SELECT * INTO v_admission FROM public.club_messenger_admissions WHERE club_id=NEW.club_id AND user_id=NEW.user_id AND active AND transaction_id=txid_current() FOR UPDATE;
 IF NOT FOUND THEN RETURN NEW; END IF;
 SELECT owner_id INTO v_owner FROM public.clubs WHERE id=NEW.club_id;
 IF v_owner<>NEW.user_id AND (TG_OP='INSERT' OR
     (OLD.is_active AND OLD.status IN ('active','approved') AND OLD.membership_lifecycle_status='active') IS NOT TRUE) THEN
  INSERT INTO public.club_messenger_owner_followups(generation,club_id,recipient_id,sender_id,content,template_revision,due_at)
  SELECT coalesce(v_admission.owner_generation,v_admission.generation),NEW.club_id,NEW.user_id,v_owner,t.content,t.revision,clock_timestamp()+interval '10 minutes'
  FROM public.club_messenger_owner_welcome_templates t WHERE t.club_id=NEW.club_id AND t.user_id=v_owner AND t.enabled
  ON CONFLICT(generation) DO NOTHING;
 END IF;

 IF EXISTS(SELECT 1 FROM public.club_messenger_welcome_deliveries WHERE generation=v_admission.generation) THEN RETURN NEW; END IF;
 v_sender:=v_member.agent_id;
 IF v_sender IS NULL OR v_sender=NEW.user_id OR public.fn_club_messenger_staff_role(NEW.club_id,v_sender) IS NULL
  OR (v_sender IS DISTINCT FROM v_owner AND NOT EXISTS(
   SELECT 1 FROM public.agents WHERE club_id=NEW.club_id AND user_id=v_sender AND status='active'
  )) THEN RETURN NEW; END IF;
 SELECT * INTO v_template FROM public.club_messenger_welcome_templates WHERE club_id=NEW.club_id AND user_id=v_sender AND enabled FOR SHARE;
 IF NOT FOUND THEN RETURN NEW; END IF;
 v_result:=public.fn_send_club_welcome_text(NEW.club_id,NEW.user_id,v_sender,v_template.content,v_template.revision,'downline');
 IF v_result->>'status'='cancelled' THEN RETURN NEW; END IF;
 INSERT INTO public.club_messenger_welcome_deliveries(generation,club_id,recipient_id,sender_id,template_revision,conversation_id,message_id,status)
 VALUES(v_admission.generation,NEW.club_id,NEW.user_id,v_sender,v_template.revision,(v_result->>'conversation_id')::uuid,(v_result->>'message_id')::uuid,v_result->>'status');
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.fn_dispatch_club_owner_welcomes(p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,extensions AS $$
DECLARE r record; v_result jsonb; v_sent integer:=0; v_cancelled integer:=0; v_blocked integer:=0;
BEGIN
 FOR r IN SELECT * FROM public.club_messenger_owner_followups WHERE status='pending' AND due_at<=clock_timestamp()
  ORDER BY due_at,generation LIMIT greatest(1,least(coalesce(p_limit,200),1000)) FOR UPDATE SKIP LOCKED
 LOOP
  IF NOT EXISTS(SELECT 1 FROM public.club_messenger_admissions a WHERE a.club_id=r.club_id AND a.user_id=r.recipient_id AND coalesce(a.owner_generation,a.generation)=r.generation AND a.active)
   OR NOT EXISTS(SELECT 1 FROM public.clubs WHERE id=r.club_id AND owner_id=r.sender_id)
   OR NOT EXISTS(SELECT 1 FROM public.club_messenger_owner_welcome_templates WHERE club_id=r.club_id AND user_id=r.sender_id AND enabled) THEN
   v_result:=jsonb_build_object('status','cancelled');
  ELSE
   v_result:=public.fn_send_club_welcome_text(r.club_id,r.recipient_id,r.sender_id,r.content,r.template_revision,'club_owner');
  END IF;
  UPDATE public.club_messenger_owner_followups SET status=v_result->>'status',conversation_id=(v_result->>'conversation_id')::uuid,message_id=(v_result->>'message_id')::uuid,completed_at=clock_timestamp() WHERE generation=r.generation;
  IF v_result->>'status'='sent' THEN v_sent:=v_sent+1; ELSIF v_result->>'status'='blocked' THEN v_blocked:=v_blocked+1; ELSE v_cancelled:=v_cancelled+1; END IF;
 END LOOP;
 RETURN jsonb_build_object('sent',v_sent,'blocked',v_blocked,'cancelled',v_cancelled);
END $$;

-- Preserve the installed service-only execution boundary in source.
REVOKE ALL ON FUNCTION public.fn_capture_club_messenger_admission() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_capture_club_messenger_admission() TO service_role;
REVOKE ALL ON FUNCTION public.fn_deliver_club_messenger_welcome() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_deliver_club_messenger_welcome() TO service_role;
REVOKE ALL ON FUNCTION public.fn_dispatch_club_owner_welcomes(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_dispatch_club_owner_welcomes(integer) TO service_role;

-- @probe-for: public.fn_dispatch_club_owner_welcomes
DO $probe$
DECLARE
 probe_generation uuid := gen_random_uuid();
 result jsonb;
BEGIN
 -- The dispatcher takes exactly one row in due-time order. Reserve the earliest
 -- possible timestamp so the rolled-back probe never dispatches a member's message.
 IF EXISTS(SELECT FROM public.club_messenger_owner_followups WHERE status='pending' AND due_at='-infinity')
 THEN RAISE EXCEPTION 'Owner welcome probe timestamp already in use'; END IF;
 INSERT INTO public.club_messenger_owner_followups(generation,club_id,recipient_id,sender_id,content,template_revision,due_at)
 VALUES(probe_generation,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'Installation probe',1,'-infinity');
 result := public.fn_dispatch_club_owner_welcomes(1);
 IF result IS DISTINCT FROM '{"sent":0,"cancelled":1,"blocked":0}'::jsonb OR NOT EXISTS(
   SELECT FROM public.club_messenger_owner_followups WHERE generation=probe_generation AND status='cancelled' AND message_id IS NULL
 ) THEN RAISE EXCEPTION 'Dispatcher did not cancel the isolated absent admission'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.club_messenger_admissions'::regclass
    AND attname='owner_generation' AND NOT attisdropped)
 OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.club_members'::regclass
    AND tgname='deliver_club_messenger_welcome' AND tginitdeferred AND tgenabled='O')
 THEN RAISE EXCEPTION 'Independent welcome installation incomplete'; END IF;
END $$;
COMMIT;
