-- Shared database routines read 2026-12-04, before the independent owner welcome.
CREATE OR REPLACE FUNCTION public.fn_capture_club_messenger_admission()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_active boolean; v_previous boolean:=false; v_assignment_changed boolean:=false;
BEGIN
 v_active:=NEW.is_active=true AND NEW.status IN ('active','approved') AND NEW.membership_lifecycle_status='active';
 IF TG_OP='UPDATE' THEN
  v_previous:=OLD.is_active=true AND OLD.status IN ('active','approved') AND OLD.membership_lifecycle_status='active';
  v_assignment_changed:=NEW.agent_id IS DISTINCT FROM OLD.agent_id;
 END IF;
 IF v_active AND (NOT v_previous OR v_assignment_changed) THEN
  INSERT INTO public.club_messenger_admissions(club_id,user_id,active) VALUES(NEW.club_id,NEW.user_id,true)
  ON CONFLICT(club_id,user_id) DO UPDATE SET generation=gen_random_uuid(),active=true,transaction_id=txid_current(),started_at=now();
 ELSIF NOT v_active THEN
  UPDATE public.club_messenger_admissions SET active=false WHERE club_id=NEW.club_id AND user_id=NEW.user_id;
 END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_club_messenger_staff_role(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
 SELECT public.fn_club_notice_role(p_club,p_user)
$function$;

CREATE OR REPLACE FUNCTION public.fn_deliver_club_messenger_welcome()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_member record; v_admission record; v_sender uuid; v_owner uuid; v_template record; v_result jsonb;
BEGIN
 SELECT * INTO v_member FROM public.club_members WHERE club_id=NEW.club_id AND user_id=NEW.user_id;
 IF NOT FOUND OR v_member.is_active IS NOT TRUE OR v_member.status NOT IN ('active','approved') OR v_member.membership_lifecycle_status<>'active' THEN RETURN NEW; END IF;
 IF public.fn_ca_is_cert_account(NEW.user_id) THEN RETURN NEW; END IF;
 SELECT * INTO v_admission FROM public.club_messenger_admissions WHERE club_id=NEW.club_id AND user_id=NEW.user_id AND active AND transaction_id=txid_current() FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public.club_messenger_welcome_deliveries WHERE generation=v_admission.generation) THEN RETURN NEW; END IF;
 SELECT owner_id INTO v_owner FROM public.clubs WHERE id=NEW.club_id;
 v_sender:=v_member.agent_id;
 IF v_sender IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.agents WHERE club_id=NEW.club_id AND user_id=v_sender AND status='active') THEN v_sender:=NULL; END IF;
 IF v_sender IS NULL OR public.fn_club_messenger_staff_role(NEW.club_id,v_sender) IS NULL THEN v_sender:=v_owner; END IF;
 IF v_sender IS NULL OR v_sender=NEW.user_id THEN RETURN NEW; END IF;
 SELECT * INTO v_template FROM public.club_messenger_welcome_templates WHERE club_id=NEW.club_id AND user_id=v_sender AND enabled FOR SHARE;
 IF NOT FOUND THEN RETURN NEW; END IF;
 v_result:=public.fn_send_club_welcome_text(NEW.club_id,NEW.user_id,v_sender,v_template.content,v_template.revision,'downline');
 IF v_result->>'status'='cancelled' THEN RETURN NEW; END IF;
 INSERT INTO public.club_messenger_welcome_deliveries(generation,club_id,recipient_id,sender_id,template_revision,conversation_id,message_id,status)
 VALUES(v_admission.generation,NEW.club_id,NEW.user_id,v_sender,v_template.revision,(v_result->>'conversation_id')::uuid,(v_result->>'message_id')::uuid,v_result->>'status');
 IF v_result->>'status'='sent' AND v_owner<>NEW.user_id THEN
  INSERT INTO public.club_messenger_owner_followups(generation,club_id,recipient_id,sender_id,content,template_revision,due_at)
  SELECT v_admission.generation,NEW.club_id,NEW.user_id,v_owner,t.content,t.revision,clock_timestamp()+interval '10 minutes'
  FROM public.club_messenger_owner_welcome_templates t WHERE t.club_id=NEW.club_id AND t.user_id=v_owner AND t.enabled
  ON CONFLICT(generation) DO NOTHING;
 END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_dispatch_club_owner_welcomes(p_limit integer DEFAULT 200)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE r record; v_result jsonb; v_sent integer:=0; v_cancelled integer:=0; v_blocked integer:=0;
BEGIN
 FOR r IN SELECT * FROM public.club_messenger_owner_followups WHERE status='pending' AND due_at<=clock_timestamp()
  ORDER BY due_at,generation LIMIT greatest(1,least(coalesce(p_limit,200),1000)) FOR UPDATE SKIP LOCKED
 LOOP
  IF NOT EXISTS(SELECT 1 FROM public.club_messenger_admissions a WHERE a.club_id=r.club_id AND a.user_id=r.recipient_id AND a.generation=r.generation AND a.active)
   OR NOT EXISTS(SELECT 1 FROM public.clubs WHERE id=r.club_id AND owner_id=r.sender_id)
   OR NOT EXISTS(SELECT 1 FROM public.club_messenger_owner_welcome_templates WHERE club_id=r.club_id AND user_id=r.sender_id AND enabled)
   OR NOT EXISTS(SELECT 1 FROM public.club_messenger_welcome_deliveries d JOIN public.social_messages m ON m.id=d.message_id WHERE d.generation=r.generation AND d.status='sent' AND NOT coalesce(m.is_deleted,false)) THEN
   v_result:=jsonb_build_object('status','cancelled');
  ELSE
   v_result:=public.fn_send_club_welcome_text(r.club_id,r.recipient_id,r.sender_id,r.content,r.template_revision,'club_owner');
  END IF;
  UPDATE public.club_messenger_owner_followups SET status=v_result->>'status',conversation_id=(v_result->>'conversation_id')::uuid,message_id=(v_result->>'message_id')::uuid,completed_at=clock_timestamp() WHERE generation=r.generation;
  IF v_result->>'status'='sent' THEN v_sent:=v_sent+1; ELSIF v_result->>'status'='blocked' THEN v_blocked:=v_blocked+1; ELSE v_cancelled:=v_cancelled+1; END IF;
 END LOOP;
 RETURN jsonb_build_object('sent',v_sent,'blocked',v_blocked,'cancelled',v_cancelled);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_send_club_welcome_text(p_club uuid, p_recipient uuid, p_sender uuid, p_content text, p_revision bigint, p_kind text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE v_conversation uuid; v_message uuid:=gen_random_uuid();
BEGIN
 IF p_sender=p_recipient OR public.fn_club_messenger_staff_role(p_club,p_sender) IS NULL OR NOT EXISTS(
  SELECT 1 FROM public.club_members WHERE club_id=p_club AND user_id=p_recipient AND is_active=true AND status IN ('active','approved') AND membership_lifecycle_status='active'
 ) THEN RETURN jsonb_build_object('status','cancelled'); END IF;
 BEGIN
  PERFORM public.fn_ca_assert_player_action(p_sender,'social','club_messenger_welcome');
  PERFORM public.fn_ca_assert_player_action(p_recipient,'social','club_messenger_welcome');
 EXCEPTION WHEN insufficient_privilege THEN RETURN jsonb_build_object('status','blocked'); END;
 IF EXISTS(SELECT 1 FROM public.messenger_blocked WHERE (blocker_id=p_sender AND blocked_id=p_recipient) OR (blocker_id=p_recipient AND blocked_id=p_sender)) THEN
  RETURN jsonb_build_object('status','blocked'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('club-welcome-pair:'||least(p_sender::text,p_recipient::text)||':'||greatest(p_sender::text,p_recipient::text),0));
 SELECT c.id INTO v_conversation FROM public.social_conversations c WHERE NOT c.is_group AND NOT c.is_request AND c.context_entity_id IS NULL
 AND EXISTS(SELECT 1 FROM public.social_conversation_participants p WHERE p.conversation_id=c.id AND p.user_id=p_sender AND p.context_entity_id IS NULL)
 AND EXISTS(SELECT 1 FROM public.social_conversation_participants p WHERE p.conversation_id=c.id AND p.user_id=p_recipient AND p.context_entity_id IS NULL)
 AND (SELECT count(*) FROM public.social_conversation_participants p WHERE p.conversation_id=c.id)=2 ORDER BY c.created_at,c.id LIMIT 1;
 IF v_conversation IS NULL THEN
  INSERT INTO public.social_conversations(is_group,is_request) VALUES(false,false) RETURNING id INTO v_conversation;
  INSERT INTO public.social_conversation_participants(conversation_id,user_id) VALUES(v_conversation,p_sender),(v_conversation,p_recipient);
 END IF;
 INSERT INTO public.social_messages(id,conversation_id,sender_id,content,message_type,media_metadata)
 VALUES(v_message,v_conversation,p_sender,p_content,'text',jsonb_build_object('club_welcome',true,'club_id',p_club,'template_revision',p_revision,'welcome_kind',p_kind));
 RETURN jsonb_build_object('status','sent','conversation_id',v_conversation,'message_id',v_message);
END $function$;

CREATE TRIGGER capture_club_messenger_admission AFTER INSERT OR UPDATE OF status,is_active,membership_lifecycle_status,agent_id ON public.club_members
 FOR EACH ROW EXECUTE FUNCTION public.fn_capture_club_messenger_admission();
CREATE CONSTRAINT TRIGGER deliver_club_messenger_welcome AFTER INSERT OR UPDATE OF status,is_active,membership_lifecycle_status,agent_id ON public.club_members
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fn_deliver_club_messenger_welcome();
