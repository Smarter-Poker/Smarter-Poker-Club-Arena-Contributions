BEGIN;
SET CONSTRAINTS ALL IMMEDIATE;
-- Fixtures from the original contract include Shark Club and its active agents.
DO $$
DECLARE
 club uuid := '00000000-0000-4000-8000-000000000100';
 owner_id uuid := '00000000-0000-4000-8000-000000000001';
 agent uuid := '00000000-0000-4000-8000-000000000003';
 unassigned uuid := gen_random_uuid();
 downline uuid := gen_random_uuid();
 direct uuid := gen_random_uuid();
 departed uuid := gen_random_uuid();
 blocked uuid := gen_random_uuid();
 muted uuid := gen_random_uuid();
 receipt record;
BEGIN
 INSERT INTO clubs VALUES(club,'Fixture club',owner_id);
 INSERT INTO club_members(club_id,user_id,role) VALUES(club,owner_id,'owner'),(club,agent,'agent');
 INSERT INTO agents(id,user_id,club_id,role) VALUES(gen_random_uuid(),agent,club,'agent');
 INSERT INTO club_messenger_welcome_templates(club_id,user_id,content,enabled,revision,request_id,request_hash)
 VALUES(club,owner_id,'Owner downline',true,1,gen_random_uuid(),'fixture');
 INSERT INTO club_messenger_owner_welcome_templates(club_id,user_id,content,enabled,revision,request_id,request_hash)
 VALUES(club,owner_id,'Independent owner',true,1,gen_random_uuid(),'fixture');
 INSERT INTO club_members(club_id,user_id,agent_id) VALUES
   (club,downline,agent),(club,unassigned,NULL),(club,direct,owner_id),(club,departed,NULL),(club,blocked,NULL);
 IF (SELECT count(*) FROM club_messenger_owner_followups WHERE club_id=club AND content='Independent owner')<>5
 THEN RAISE EXCEPTION 'Missing independent owner welcomes'; END IF;
 IF (SELECT count(*) FROM club_messenger_welcome_deliveries WHERE recipient_id IN (downline,unassigned,departed,blocked))<>0
 OR NOT EXISTS(SELECT FROM club_messenger_welcome_deliveries WHERE recipient_id=direct AND sender_id=owner_id AND status='sent')
 THEN RAISE EXCEPTION 'Agent message escaped its enabled downline'; END IF;

 SELECT * INTO STRICT receipt FROM club_messenger_owner_followups WHERE recipient_id=unassigned;
 IF receipt.due_at NOT BETWEEN clock_timestamp()+interval '9 minutes 59 seconds' AND clock_timestamp()+interval '10 minutes'
 THEN RAISE EXCEPTION 'Incorrect owner due time'; END IF;
 UPDATE club_members SET agent_id=owner_id WHERE user_id=unassigned AND club_id=club;
 IF NOT EXISTS(SELECT FROM club_messenger_welcome_deliveries WHERE recipient_id=unassigned AND sender_id=owner_id AND status='sent')
 OR (SELECT count(*) FROM club_messenger_owner_followups WHERE recipient_id=unassigned)<>1
 THEN RAISE EXCEPTION 'Reassignment lost the introduction or duplicated the club welcome'; END IF;

 UPDATE club_members SET is_active=false WHERE user_id=departed AND club_id=club;
 INSERT INTO messenger_blocked VALUES(blocked,owner_id);
 PERFORM fn_dispatch_club_owner_welcomes(200);
 IF EXISTS(SELECT FROM club_messenger_owner_followups WHERE content='Independent owner' AND status<>'pending')
 THEN RAISE EXCEPTION 'Early dispatch'; END IF;
 UPDATE club_messenger_owner_followups SET due_at=clock_timestamp() WHERE content='Independent owner';
 PERFORM fn_dispatch_club_owner_welcomes(200);
 PERFORM fn_dispatch_club_owner_welcomes(200);
 IF (SELECT count(*) FROM social_messages WHERE content='Independent owner')<>3
 OR NOT EXISTS(SELECT FROM club_messenger_owner_followups WHERE generation=receipt.generation AND status='sent')
 OR NOT EXISTS(SELECT FROM club_messenger_owner_followups WHERE recipient_id=departed AND status='cancelled')
 OR NOT EXISTS(SELECT FROM club_messenger_owner_followups WHERE recipient_id=blocked AND status='blocked')
 THEN RAISE EXCEPTION 'Independent delivery, block, departure or idempotency failed'; END IF;
 -- The club toggle and downline toggle remain independently effective.
 UPDATE club_messenger_owner_welcome_templates SET enabled=false WHERE club_id=club;
 INSERT INTO club_members(club_id,user_id,agent_id) VALUES(club,muted,owner_id);
 IF EXISTS(SELECT FROM club_messenger_owner_followups WHERE recipient_id=muted)
 OR NOT EXISTS(SELECT FROM club_messenger_welcome_deliveries WHERE recipient_id=muted AND status='sent')
 THEN RAISE EXCEPTION 'Disabling the club welcome changed the downline welcome'; END IF;
END $$;
ROLLBACK;
