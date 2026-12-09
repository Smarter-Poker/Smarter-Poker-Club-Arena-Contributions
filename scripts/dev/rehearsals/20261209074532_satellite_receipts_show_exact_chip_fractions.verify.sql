-- Disposable schema-only copy. Send the settled-row shape through the real
-- cash notice trigger, its installed phone mirror, and the real Messenger
-- queue and writer. The success exception rolls back every synthetic record.
DO $verify$
DECLARE
  sender uuid := gen_random_uuid();
  chip_sat uuid := gen_random_uuid();
  diamond_sat uuid := gen_random_uuid();
  diamond_club uuid := gen_random_uuid();
  uid uuid;
  payout uuid;
  v record;
  event_id uuid;
  unit text;
  event_name text;
  expected_title text;
  expected_body text;
  result jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.tournaments LIMIT 1) THEN
    RAISE EXCEPTION 'VERIFY COULD NOT RUN: expected an empty schema-only copy';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.tournament_obligations'::regclass
      AND tgfoid='public.trg_ca_notify_tournament_cash()'::regprocedure AND tgenabled='O')
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.notifications'::regclass
      AND tgname='trg_mirror_notification_to_push_outbox' AND tgenabled='O') THEN
    RAISE EXCEPTION 'VERIFY FAILED: production bell or phone mirror is not attached';
  END IF;

  ALTER TABLE public.clubs DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.tournaments DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  SET LOCAL session_replication_role=replica;
  INSERT INTO auth.users(id,email) VALUES(sender,sender::text||'@players.example');
  INSERT INTO public.profiles(id,username,display_name) VALUES(sender,'receipt_sender','Receipt Test');
  INSERT INTO public.invoice_reminder_settings(id,system_sender_id) VALUES(true,sender);
  INSERT INTO public.clubs(id,name,asset,is_platform,chip_treasury,chip_pool,promo_balance,insurance_balance)
    VALUES(diamond_club,'Receipt Fixture','diamonds',true,0,0,0,0);
  -- The misleading name verifies that the product contract determines the asset.
  INSERT INTO public.tournaments(id,name,buy_in_amount,buy_in_fee,start_time,variant,club_id,ban_chat,max_players)
    VALUES(chip_sat,'Diamond Named Chip Event',25,0,now(),'satellite',NULL,false,9),
          (diamond_sat,'Platform Event',25,0,now(),'satellite',diamond_club,false,9);
  SET LOCAL session_replication_role=origin;
  ALTER TABLE public.clubs ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.tournaments ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;

  CREATE TEMP TABLE settled_notice(id uuid, tournament_id uuid, user_id uuid, kind text, place int, amount_paid numeric, settled_at timestamptz);
  CREATE TRIGGER settled_notice AFTER INSERT ON settled_notice FOR EACH ROW EXECUTE FUNCTION public.trg_ca_notify_tournament_cash();
  CREATE TEMP TABLE messenger_receipt(tournament_id uuid, user_id uuid, payout_id uuid, place int, amount numeric, delivery_kind text);
  CREATE TRIGGER messenger_receipt AFTER INSERT ON messenger_receipt FOR EACH ROW EXECUTE FUNCTION smarter_private.enqueue_satellite_award_message('award');

  FOR v IN SELECT * FROM (VALUES
    (false,17.20::numeric,'17.20'),(false,10.50,'10.50'),(false,40.00,'40'),
    (false,0.01,'0.01'),(false,1234.50,'1,234.50'),(true,160,'160'),(true,2160,'2,160')
  ) AS examples(diamond,amount,amount_text) LOOP
    uid := gen_random_uuid();
    payout := gen_random_uuid();
    SET LOCAL session_replication_role=replica;
    INSERT INTO auth.users(id,email) VALUES(uid,uid::text||'@players.example');
    INSERT INTO public.profiles(id,username,display_name) VALUES(uid,'test'||left(uid::text,8),'Receipt Test');
    SET LOCAL session_replication_role=origin;
    event_id := CASE WHEN v.diamond THEN diamond_sat ELSE chip_sat END;
    unit := CASE WHEN v.diamond THEN 'Diamonds' ELSE 'Chips' END;
    event_name := CASE WHEN v.diamond THEN 'Platform Event' ELSE 'Diamond Named Chip Event' END;
    expected_title := v.amount_text||' '||unit||' Left Over Credited From '||event_name;
    expected_body := expected_title||'. It Is Already In Your Wallet.';
    INSERT INTO settled_notice VALUES(payout,event_id,uid,'satellite_remainder',3,v.amount,now());
    IF NOT EXISTS (SELECT 1 FROM public.notifications n JOIN public.push_outbox p ON p.related_entity_id=n.id
      WHERE n.user_id=uid AND n.type='tournament_cash' AND n.title=expected_title AND n.message=expected_body
        AND n.data->>'asset'=lower(unit) AND (n.data->>'amount')::numeric=v.amount
        AND p.recipient_user_id=uid AND p.title=expected_title AND p.body=expected_body) THEN
      RAISE EXCEPTION 'VERIFY FAILED: expected bell and phone amount % %',v.amount_text,unit;
    END IF;
    INSERT INTO messenger_receipt VALUES(event_id,uid,payout,3,v.amount,'remainder');
    result := public.fn_ca_dispatch_satellite_award_messages();
    IF result IS DISTINCT FROM '{"sent":1,"skipped":0,"deferred":0}' OR NOT EXISTS (
      SELECT 1 FROM public.social_messages WHERE request_id=payout AND sender_id=sender AND content=expected_title||'.'
    ) THEN RAISE EXCEPTION 'VERIFY FAILED: expected Messenger amount % % (%).',v.amount_text,unit,result; END IF;
  END LOOP;

  payout := gen_random_uuid();
  INSERT INTO messenger_receipt VALUES(chip_sat,uid,payout,1,1234.50,'cash');
  PERFORM public.fn_ca_dispatch_satellite_award_messages();
  IF NOT EXISTS (SELECT 1 FROM public.social_messages WHERE request_id=payout
     AND content='1,234.50 Chips Credited From Diamond Named Chip Event In Place Of A Seat.') THEN
    RAISE EXCEPTION 'VERIFY FAILED: cash in place of a seat lost its cents';
  END IF;
  INSERT INTO settled_notice VALUES(gen_random_uuid(),chip_sat,uid,'place',1,10.50,now());
  IF NOT EXISTS (SELECT 1 FROM public.notifications WHERE user_id=uid AND title='You Won The Tournament'
    AND message='You Won 11 Chips For First Place In Diamond Named Chip Event. It Is Already In Your Wallet.') THEN
    RAISE EXCEPTION 'VERIFY FAILED: regular tournament cash wording changed';
  END IF;
  RAISE EXCEPTION 'VERIFY PASSED: correct exact Chip and Diamond amounts in bell, phone payload and Messenger';
END $verify$;
