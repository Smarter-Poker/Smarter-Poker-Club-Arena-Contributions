CREATE TABLE clubs(id uuid PRIMARY KEY,name text,owner_id uuid);
CREATE TABLE club_members(club_id uuid,user_id uuid,role text DEFAULT 'player',status text DEFAULT 'active',is_active boolean DEFAULT true,membership_lifecycle_status text DEFAULT 'active',agent_id uuid,PRIMARY KEY(club_id,user_id));
CREATE TABLE agents(id uuid PRIMARY KEY,user_id uuid,club_id uuid,role text,status text DEFAULT 'active',parent_agent_id uuid);
CREATE TABLE social_conversations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),is_group boolean DEFAULT false,is_request boolean DEFAULT false,context_entity_id uuid,created_at timestamptz DEFAULT now());
CREATE TABLE social_conversation_participants(conversation_id uuid,user_id uuid,context_entity_id uuid);
CREATE TABLE social_messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),conversation_id uuid,sender_id uuid,content text,message_type text,media_metadata jsonb);
CREATE TABLE messenger_blocked(blocker_id uuid,blocked_id uuid);
CREATE TABLE welcome_restricted_fixture(user_id uuid);
CREATE FUNCTION fn_ca_assert_player_action(p_user_id uuid,p_scope text,p_source text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF EXISTS(SELECT 1 FROM welcome_restricted_fixture WHERE user_id=p_user_id) THEN RAISE EXCEPTION 'PLAYER_RESTRICTED' USING ERRCODE='42501'; END IF; END $$;
CREATE TABLE public.club_messenger_welcome_templates (
 club_id uuid NOT NULL, user_id uuid NOT NULL, content text NOT NULL DEFAULT '',
 enabled boolean NOT NULL DEFAULT false, revision bigint NOT NULL CHECK(revision > 0),
 request_id uuid NOT NULL, request_hash text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(club_id,user_id),
 CHECK(length(content) <= 2000), CHECK(NOT enabled OR length(btrim(content)) > 0)
);
CREATE TABLE public.club_messenger_admissions (
 club_id uuid NOT NULL, user_id uuid NOT NULL, generation uuid NOT NULL DEFAULT gen_random_uuid(),
 active boolean NOT NULL, transaction_id bigint NOT NULL DEFAULT txid_current(), started_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(club_id,user_id)
);
CREATE TABLE public.club_messenger_welcome_deliveries (
 generation uuid PRIMARY KEY, club_id uuid NOT NULL, recipient_id uuid NOT NULL,
 sender_id uuid NOT NULL, template_revision bigint NOT NULL,
 conversation_id uuid, message_id uuid, status text NOT NULL CHECK(status IN ('sent','blocked')),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(status <> 'sent' OR (conversation_id IS NOT NULL AND message_id IS NOT NULL))
);
CREATE TABLE public.club_messenger_owner_welcome_templates (LIKE public.club_messenger_welcome_templates INCLUDING ALL);
CREATE TABLE public.club_messenger_owner_followups (
 generation uuid PRIMARY KEY, club_id uuid NOT NULL, recipient_id uuid NOT NULL, sender_id uuid NOT NULL,
 content text NOT NULL CHECK(length(content) BETWEEN 1 AND 2000), template_revision bigint NOT NULL,
 due_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sent','blocked','cancelled')),
 conversation_id uuid, message_id uuid, completed_at timestamptz,
 CHECK(status<>'sent' OR (message_id IS NOT NULL AND conversation_id IS NOT NULL))
);
CREATE INDEX club_owner_followups_due ON public.club_messenger_owner_followups(due_at,generation) WHERE status='pending';
CREATE FUNCTION public.fn_ca_is_cert_account(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
ALTER TABLE social_messages ADD COLUMN is_deleted boolean DEFAULT false;
CREATE TABLE profiles(id uuid PRIMARY KEY, status text);
CREATE OR REPLACE FUNCTION public.fn_club_notice_role(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
 SELECT CASE WHEN c.owner_id=p_user THEN 'owner' ELSE m.role END
 FROM public.clubs c JOIN public.club_members m ON m.club_id=c.id AND m.user_id=p_user
 WHERE c.id=p_club AND m.is_active AND m.status IN ('active','approved')
 AND m.membership_lifecycle_status='active'
 AND NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=p_user AND p.status='deleted')
 AND (c.owner_id=p_user OR m.role IN ('co_owner','admin') OR
 (m.role IN ('super_agent','agent','sub_agent') AND EXISTS(SELECT 1 FROM public.agents a
 WHERE a.club_id=p_club AND a.user_id=p_user AND a.status='active')))
 LIMIT 1
$function$;
