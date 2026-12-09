-- @live-proof: Dec 8, 2026 at 23:33 Chicago. Two post-install satellites produced 12 matched target registrations and 2 exact remainder receipts, with 14 tournament notifications. Their writer only inserts notifications. The official Messenger service sender is configured; all 14 phone pushes were skipped (no subscription).
-- periodic-work: none added.
-- Future insertions only. Receipts and their existing bell/push notices keep
-- their own delivery paths. There is no financial write or historical replay.
BEGIN;
SET LOCAL lock_timeout = '1s';

-- Write only to this private queue during settlement. The existing World Hub
-- delivery worker takes rows only after the financial transaction commits.
CREATE TABLE smarter_private.satellite_award_messages (
  payout_id uuid PRIMARY KEY,
  tournament_id uuid NOT NULL,
  user_id uuid NOT NULL,
  place integer NOT NULL,
  amount numeric NOT NULL,
  delivery_kind text NOT NULL CHECK (delivery_kind IN ('seat','ticket','cash','remainder')),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);
ALTER TABLE smarter_private.satellite_award_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.satellite_award_messages FROM PUBLIC, anon, authenticated;
CREATE INDEX satellite_award_messages_due ON smarter_private.satellite_award_messages(next_attempt_at,payout_id);

-- @probe-exempt: smarter_private.enqueue_satellite_award_message a settlement receipt trigger. The native rehearsal proves it only enqueues, then faults and retries the separate delivery.
CREATE FUNCTION smarter_private.enqueue_satellite_award_message()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE kind text;
BEGIN
  IF TG_ARGV[0]='remainder' THEN kind := 'remainder'; ELSE kind := NEW.delivery_kind; END IF;
  INSERT INTO smarter_private.satellite_award_messages(payout_id,tournament_id,user_id,place,amount,delivery_kind)
    VALUES(NEW.payout_id,NEW.tournament_id,NEW.user_id,NEW.place,NEW.amount,kind)
    ON CONFLICT (payout_id) DO NOTHING;
  RETURN NULL;
END $body$;
REVOKE ALL ON FUNCTION smarter_private.enqueue_satellite_award_message() FROM PUBLIC, anon, authenticated;

CREATE FUNCTION smarter_private.deliver_satellite_award_message(job smarter_private.satellite_award_messages)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
DECLARE
  sender uuid;
  thread uuid;
  satellite_name text;
  target_name text;
  message_text text;
  award_asset text;
BEGIN
  SELECT system_sender_id INTO STRICT sender
    FROM public.invoice_reminder_settings WHERE id;
  IF sender = job.user_id OR EXISTS (
    SELECT 1 FROM public.messenger_blocked b
    WHERE (b.blocker_id = job.user_id AND b.blocked_id = sender)
       OR (b.blocker_id = sender AND b.blocked_id = job.user_id)
  ) THEN RETURN 'skipped'; END IF;

  BEGIN
    PERFORM public.fn_ca_assert_player_action(job.user_id, 'social', 'satellite_award_messenger');
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM LIKE 'PLAYER_RESTRICTED:%' THEN RETURN 'skipped'; END IF;
    RAISE;
  END;
  SELECT sat.name, target.name INTO STRICT satellite_name, target_name
    FROM public.tournaments sat LEFT JOIN public.tournaments target
      ON target.id = coalesce(sat.satellite_target_id, sat.satellite_target)
    WHERE sat.id = job.tournament_id;
  award_asset := CASE WHEN public.fn_poker_diamond_tournament(job.tournament_id)
    THEN 'Diamonds' ELSE 'Chips' END;
  message_text := CASE job.delivery_kind
    WHEN 'remainder' THEN format('%s %s Left Over Credited From %s.', trim_scale(job.amount), award_asset, satellite_name)
    WHEN 'seat' THEN format('You Won A Seat Into %s. You Are Registered.', coalesce(target_name, 'The Target Event'))
    WHEN 'ticket' THEN format('You Won A Seat Into %s. Your Ticket Is Ready To Use.', coalesce(target_name, 'The Target Event'))
    WHEN 'cash' THEN format('%s %s Credited From %s In Place Of A Seat.', trim_scale(job.amount), award_asset, satellite_name)
  END;

  -- Use an ordinary private pair thread, as fn_send_club_welcome_text does.
  -- Invoice Reminders and owner operations have separate, named group threads.
  PERFORM pg_advisory_xact_lock(hashtextextended('club-welcome-pair:' ||
    least(sender::text, job.user_id::text) || ':' || greatest(sender::text, job.user_id::text), 0));
  SELECT c.id INTO thread FROM public.social_conversations c
    JOIN public.social_conversation_participants self ON self.conversation_id=c.id AND self.user_id=sender
    JOIN public.social_conversation_participants member ON member.conversation_id=c.id AND member.user_id=job.user_id
    WHERE NOT c.is_group AND NOT c.is_request AND c.context_entity_id IS NULL
      AND self.context_entity_id IS NULL AND member.context_entity_id IS NULL
      AND (SELECT count(*) FROM public.social_conversation_participants p WHERE p.conversation_id=c.id)=2
    ORDER BY c.created_at,c.id LIMIT 1 FOR UPDATE OF c;
  IF thread IS NULL THEN
    INSERT INTO public.social_conversations(is_group,is_request)
      VALUES(false,false) RETURNING id INTO thread;
    INSERT INTO public.social_conversation_participants(conversation_id,user_id)
      VALUES(thread,sender),(thread,job.user_id);
  END IF;

  -- Each receipt already owns a unique payout row for this delivery, including
  -- tickets, seats and separately paid remainders. Reuse it as the request UUID.
  PERFORM public.fn_send_message_once(thread,sender,job.payout_id,message_text,'system',
    jsonb_build_object('kind','satellite_award','delivery_kind',job.delivery_kind,
      'tournament_id',job.tournament_id,'place',job.place,'amount',job.amount,'asset',lower(award_asset)));
  RETURN 'sent';
END $body$;
REVOKE ALL ON FUNCTION smarter_private.deliver_satellite_award_message(smarter_private.satellite_award_messages) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.fn_ca_dispatch_satellite_award_messages()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp SET lock_timeout = '100ms' AS $body$
DECLARE
  job smarter_private.satellite_award_messages;
  outcome text;
  sent integer := 0;
  skipped integer := 0;
  deferred integer := 0;
BEGIN
  FOR job IN SELECT * FROM smarter_private.satellite_award_messages
    WHERE next_attempt_at <= statement_timestamp()
    ORDER BY next_attempt_at,payout_id LIMIT 16 FOR UPDATE SKIP LOCKED
  LOOP
    BEGIN
      outcome := smarter_private.deliver_satellite_award_message(job);
      DELETE FROM smarter_private.satellite_award_messages WHERE payout_id=job.payout_id;
      IF outcome='sent' THEN sent := sent+1; ELSE skipped := skipped+1; END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Retry on the next eligible tick, backing off to at most 32 minutes.
      -- Cancellation of the whole RPC also leaves every uncommitted job due.
      UPDATE smarter_private.satellite_award_messages
        SET attempts=least(attempts+1,1000000), last_error=left(SQLSTATE || ': ' || SQLERRM,300),
            next_attempt_at=statement_timestamp() + interval '1 minute' * (1 << least(attempts,5))
        WHERE payout_id=job.payout_id;
      deferred := deferred+1;
    END;
  END LOOP;
  RETURN jsonb_build_object('sent',sent,'skipped',skipped,'deferred',deferred);
END $body$;
REVOKE ALL ON FUNCTION public.fn_ca_dispatch_satellite_award_messages() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_dispatch_satellite_award_messages() TO service_role;

-- @probe-for: public.fn_ca_dispatch_satellite_award_messages
-- At install the new private queue is empty and no producer is attached yet.
DO $probe$
BEGIN
  IF public.fn_ca_dispatch_satellite_award_messages() IS DISTINCT FROM '{"sent":0,"skipped":0,"deferred":0}'::jsonb THEN
    RAISE EXCEPTION 'new satellite award queue was not empty';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE TRIGGER satellite_award_messenger AFTER INSERT ON public.tournament_satellite_awards
  FOR EACH ROW EXECUTE FUNCTION smarter_private.enqueue_satellite_award_message('award');
CREATE TRIGGER satellite_remainder_messenger AFTER INSERT ON public.tournament_satellite_remainders
  FOR EACH ROW EXECUTE FUNCTION smarter_private.enqueue_satellite_award_message('remainder');
COMMIT;
