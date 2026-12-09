-- @live-proof: Dec 8, 2026 at 23:33 Chicago. Two post-install satellites produced 12 matched target registrations and 2 exact remainder receipts, with 14 tournament notifications. Their writer only inserts notifications. The official Messenger service sender is configured; all 14 phone pushes were skipped (no subscription).
-- periodic-work: none added.
-- Future insertions only. Receipts and their existing bell/push notices keep
-- their own delivery paths. There is no financial write or historical replay.
BEGIN;
SET LOCAL lock_timeout = '1s';

-- @probe-exempt: smarter_private.message_satellite_award this row trigger runs only from the two immutable award receipt tables; the schema-copy verification exercises its delivery and refusal paths.
CREATE FUNCTION smarter_private.message_satellite_award()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $body$
DECLARE
  sender uuid;
  thread uuid;
  satellite_name text;
  target_name text;
  award_kind text;
  message_text text;
  award_asset text;
BEGIN
  SELECT system_sender_id INTO STRICT sender
    FROM public.invoice_reminder_settings WHERE id;
  IF sender = NEW.user_id OR EXISTS (
    SELECT 1 FROM public.messenger_blocked b
    WHERE (b.blocker_id = NEW.user_id AND b.blocked_id = sender)
       OR (b.blocker_id = sender AND b.blocked_id = NEW.user_id)
  ) THEN RETURN NULL; END IF;

  PERFORM public.fn_ca_assert_player_action(NEW.user_id, 'social', 'satellite_award_messenger');
  SELECT sat.name, target.name INTO STRICT satellite_name, target_name
    FROM public.tournaments sat LEFT JOIN public.tournaments target
      ON target.id = coalesce(sat.satellite_target_id, sat.satellite_target)
    WHERE sat.id = NEW.tournament_id;
  award_asset := CASE WHEN public.fn_poker_diamond_tournament(NEW.tournament_id)
    THEN 'Diamonds' ELSE 'Chips' END;
  IF TG_ARGV[0] = 'remainder' THEN
    award_kind := 'remainder';
    message_text := format('%s %s Left Over Credited From %s.', trim_scale(NEW.amount), award_asset, satellite_name);
  ELSE
    award_kind := NEW.delivery_kind;
    message_text := CASE award_kind
      WHEN 'seat' THEN format('You Won A Seat Into %s. You Are Registered.', coalesce(target_name, 'The Target Event'))
      WHEN 'ticket' THEN format('You Won A Seat Into %s. Your Ticket Is Ready To Use.', coalesce(target_name, 'The Target Event'))
      WHEN 'cash' THEN format('%s %s Credited From %s In Place Of A Seat.', trim_scale(NEW.amount), award_asset, satellite_name)
    END;
  END IF;

  -- Use an ordinary private pair thread, as fn_send_club_welcome_text does.
  -- Invoice Reminders and owner operations have separate, named group threads.
  PERFORM pg_advisory_xact_lock(hashtextextended('club-welcome-pair:' ||
    least(sender::text, NEW.user_id::text) || ':' || greatest(sender::text, NEW.user_id::text), 0));
  SELECT c.id INTO thread FROM public.social_conversations c
    JOIN public.social_conversation_participants self ON self.conversation_id=c.id AND self.user_id=sender
    JOIN public.social_conversation_participants member ON member.conversation_id=c.id AND member.user_id=NEW.user_id
    WHERE NOT c.is_group AND NOT c.is_request AND c.context_entity_id IS NULL
      AND self.context_entity_id IS NULL AND member.context_entity_id IS NULL
      AND (SELECT count(*) FROM public.social_conversation_participants p WHERE p.conversation_id=c.id)=2
    ORDER BY c.created_at,c.id LIMIT 1 FOR UPDATE OF c;
  IF thread IS NULL THEN
    INSERT INTO public.social_conversations(is_group,is_request)
      VALUES(false,false) RETURNING id INTO thread;
    INSERT INTO public.social_conversation_participants(conversation_id,user_id)
      VALUES(thread,sender),(thread,NEW.user_id);
  END IF;

  -- Each receipt already owns a unique payout row for this delivery, including
  -- tickets, seats and separately paid remainders. Reuse it as the request UUID.
  PERFORM public.fn_send_message_once(thread,sender,NEW.payout_id,message_text,'system',
    jsonb_build_object('kind','satellite_award','delivery_kind',award_kind,
      'tournament_id',NEW.tournament_id,'place',NEW.place,'amount',NEW.amount,'asset',lower(award_asset)));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- A messaging refusal or outage rolls back just the optional Messenger
  -- insert and its thread. The payout and the original notification commit.
  RAISE WARNING 'Satellite award Messenger delivery for tournament %, place % failed [%]: %',
    NEW.tournament_id, NEW.place, SQLSTATE, SQLERRM;
  RETURN NULL;
END
$body$;
REVOKE ALL ON FUNCTION smarter_private.message_satellite_award() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER satellite_award_messenger AFTER INSERT ON public.tournament_satellite_awards
  FOR EACH ROW EXECUTE FUNCTION smarter_private.message_satellite_award('award');
CREATE TRIGGER satellite_remainder_messenger AFTER INSERT ON public.tournament_satellite_remainders
  FOR EACH ROW EXECUTE FUNCTION smarter_private.message_satellite_award('remainder');
COMMIT;
