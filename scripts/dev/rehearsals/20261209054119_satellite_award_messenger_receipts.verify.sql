-- Only in the disposable schema-copy rehearsal. Check the deployed trigger
-- bindings, then deliver synthetic receipt rows to the real Messenger writer.
-- A raised pass rolls back all people, threads, messages and receipt fixtures.
DO $verify$
DECLARE
  v_sender uuid := gen_random_uuid();
  recipient uuid := gen_random_uuid();
  third_user uuid := gen_random_uuid();
  sat uuid := gen_random_uuid();
  target uuid := gen_random_uuid();
  request uuid := gen_random_uuid();
  invalid_thread uuid;
  new_thread uuid;
  uid uuid;
  result jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.tournaments LIMIT 1) THEN
    RAISE EXCEPTION 'VERIFY COULD NOT RUN: expected an empty rehearsal copy';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgfoid='smarter_private.enqueue_satellite_award_message()'::regprocedure
      AND tgenabled='O' AND (tgrelid,tgname) IN (
        ('public.tournament_satellite_awards'::regclass,'satellite_award_messenger'),
        ('public.tournament_satellite_remainders'::regclass,'satellite_remainder_messenger'))) <> 2
    OR has_function_privilege('authenticated','smarter_private.enqueue_satellite_award_message()','EXECUTE')
    OR has_function_privilege('anon','smarter_private.enqueue_satellite_award_message()','EXECUTE')
    OR has_function_privilege('authenticated','public.fn_ca_dispatch_satellite_award_messages()','EXECUTE')
    OR NOT has_function_privilege('service_role','public.fn_ca_dispatch_satellite_award_messages()','EXECUTE') THEN
    RAISE EXCEPTION 'VERIFY FAILED: wrong receipt trigger or execution grants';
  END IF;
  ALTER TABLE public.tournaments DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  SET LOCAL session_replication_role=replica;
  FOREACH uid IN ARRAY ARRAY[v_sender,recipient,third_user] LOOP
    INSERT INTO auth.users(id,email) VALUES(uid,uid::text||'@players.example');
    INSERT INTO public.profiles(id,username,display_name) VALUES(uid,'test'||left(uid::text,8),'Test Profile');
  END LOOP;
  INSERT INTO public.invoice_reminder_settings(id,system_sender_id) VALUES(true,v_sender);
  INSERT INTO public.tournaments(id,name,buy_in_amount,buy_in_fee,start_time,variant,satellite_target_id,ban_chat,max_players)
    VALUES(target,'Rehearsal Main',25,0,now(),'freezeout',NULL,false,9),(sat,'Rehearsal Satellite',2,0,now(),'satellite',target,false,9);
  -- A malformed private thread that includes a third person must never receive a payout DM.
  INSERT INTO public.social_conversations(is_group,is_request) VALUES(false,false) RETURNING id INTO invalid_thread;
  INSERT INTO public.social_conversation_participants(conversation_id,user_id)
    VALUES(invalid_thread,v_sender),(invalid_thread,recipient),(invalid_thread,third_user);
  SET LOCAL session_replication_role=origin;
  ALTER TABLE public.tournaments ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;

  CREATE TEMP TABLE seat_fixture(tournament_id uuid,user_id uuid,payout_id uuid,place int,amount numeric,delivery_kind text);
  CREATE TEMP TABLE rest_fixture(tournament_id uuid,user_id uuid,payout_id uuid,place int,amount numeric);
  CREATE TRIGGER seat_fixture AFTER INSERT ON seat_fixture FOR EACH ROW EXECUTE FUNCTION smarter_private.enqueue_satellite_award_message('award');
  CREATE TRIGGER rest_fixture AFTER INSERT ON rest_fixture FOR EACH ROW EXECUTE FUNCTION smarter_private.enqueue_satellite_award_message('remainder');
  INSERT INTO seat_fixture VALUES(sat,recipient,request,1,25,'seat'),(sat,recipient,request,1,25,'seat');
  IF (SELECT count(*) FROM smarter_private.satellite_award_messages)<>1 OR EXISTS (SELECT 1 FROM public.social_messages) THEN
    RAISE EXCEPTION 'VERIFY FAILED: Messenger delivery ran inside the payout path or retry duplicated the job';
  END IF;
  result := public.fn_ca_dispatch_satellite_award_messages();
  IF result IS DISTINCT FROM '{"sent":1,"skipped":0,"deferred":0}' THEN RAISE EXCEPTION 'VERIFY FAILED: dispatch %',result; END IF;
  -- A duplicate receipt arriving after its first delivery cannot produce another message.
  INSERT INTO seat_fixture VALUES(sat,recipient,request,1,25,'seat');
  PERFORM public.fn_ca_dispatch_satellite_award_messages();
  SELECT m.conversation_id INTO STRICT new_thread FROM public.social_messages m
    WHERE m.request_id=request AND m.sender_id=v_sender AND m.content='You Won A Seat Into Rehearsal Main. You Are Registered.';
  IF new_thread=invalid_thread OR (SELECT count(*) FROM public.social_conversation_participants
     WHERE conversation_id=new_thread AND user_id IN (recipient,v_sender))<>2 THEN
    RAISE EXCEPTION 'VERIFY FAILED: award was not private to the winner';
  END IF;
  INSERT INTO seat_fixture VALUES(sat,recipient,gen_random_uuid(),2,25,'ticket'),(sat,recipient,gen_random_uuid(),3,25,'cash');
  INSERT INTO rest_fixture VALUES(sat,recipient,gen_random_uuid(),4,2.50);
  result := public.fn_ca_dispatch_satellite_award_messages();
  IF (SELECT count(*) FROM public.social_messages WHERE conversation_id=new_thread)<>4
     OR NOT EXISTS (SELECT 1 FROM public.social_messages WHERE conversation_id=new_thread AND content LIKE '%Ticket Is Ready To Use.')
     OR NOT EXISTS (SELECT 1 FROM public.social_messages WHERE conversation_id=new_thread AND content LIKE '25 Chips Credited%In Place Of A Seat.')
     OR NOT EXISTS (SELECT 1 FROM public.social_messages WHERE conversation_id=new_thread AND content='2.50 Chips Left Over Credited From Rehearsal Satellite.') THEN
    RAISE EXCEPTION 'VERIFY FAILED: duplicate, missing or wrong Messenger award';
  END IF;
  INSERT INTO public.messenger_blocked(blocker_id,blocked_id) VALUES(recipient,v_sender);
  INSERT INTO rest_fixture VALUES(sat,recipient,gen_random_uuid(),5,1);
  result := public.fn_ca_dispatch_satellite_award_messages();
  IF (SELECT count(*) FROM public.social_messages WHERE conversation_id=new_thread)<>4 OR (SELECT count(*) FROM rest_fixture)<>2 THEN
    RAISE EXCEPTION 'VERIFY FAILED: blocked message or lost receipt';
  END IF;
  DELETE FROM public.invoice_reminder_settings;
  INSERT INTO rest_fixture VALUES(sat,third_user,gen_random_uuid(),6,1);
  result := public.fn_ca_dispatch_satellite_award_messages();
  IF result IS DISTINCT FROM '{"sent":0,"skipped":0,"deferred":1}' OR NOT EXISTS (
    SELECT 1 FROM smarter_private.satellite_award_messages WHERE attempts=1 AND next_attempt_at>statement_timestamp() AND last_error IS NOT NULL)
    OR (SELECT count(*) FROM public.social_messages)<>4 OR (SELECT count(*) FROM rest_fixture)<>3 THEN
    RAISE EXCEPTION 'VERIFY FAILED: Messenger outage affected award durability';
  END IF;
  INSERT INTO public.invoice_reminder_settings(id,system_sender_id) VALUES(true,v_sender);
  UPDATE smarter_private.satellite_award_messages SET next_attempt_at=statement_timestamp();
  result := public.fn_ca_dispatch_satellite_award_messages();
  IF result IS DISTINCT FROM '{"sent":1,"skipped":0,"deferred":0}' OR EXISTS(SELECT 1 FROM smarter_private.satellite_award_messages) THEN
    RAISE EXCEPTION 'VERIFY FAILED: recovery did not deliver the retained receipt: %',result;
  END IF;
  RAISE EXCEPTION 'VERIFY PASSED: private idempotent seat, ticket, cash substitute, remainder and blocked receipt';
END $verify$;
