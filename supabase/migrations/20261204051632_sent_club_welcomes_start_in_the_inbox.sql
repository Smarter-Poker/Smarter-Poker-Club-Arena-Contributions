-- Existing unanswered threads belong in the sender's inbox. The recipient and sender
-- could already read both messages, but the list hid the sender's own welcomes.
-- Live MD5 after removing only the November filter equals the retained reader below.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
DO $preflight$
BEGIN
 IF md5(pg_get_functiondef('public.fn_get_user_conversations(uuid,uuid)'::regprocedure)) <> '478a2af653f3f321bcdbfe053151d669' THEN
  RAISE EXCEPTION 'Messenger inbox preimage changed';
 END IF;
END $preflight$;

-- Deliberate restoration requested by the club owner: the November 19 removal
-- of unanswered outgoing welcomes is the only change between the pinned bodies.
-- Declare that intent for this function alone, inside this transaction.
SET LOCAL ca.allow_function_rollback = 'public.fn_get_user_conversations';

CREATE OR REPLACE FUNCTION public.fn_get_user_conversations(p_user_id uuid, p_context_entity_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(conversation_id uuid, title text, is_group boolean, last_message_at timestamp with time zone, unread_count bigint, other_user_id uuid, other_user_username text, other_user_avatar text, context_entity_id uuid, context_entity_type text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
    IF NOT public.fn_caller_is_engine() AND (auth.uid() IS NULL OR ( auth.uid() IS DISTINCT FROM p_user_id)) THEN
        RAISE EXCEPTION 'fn_get_user_conversations: not authorized to read another user''s inbox';
    END IF;

    RETURN QUERY
    SELECT inbox.* FROM (
    SELECT
        c.id AS conversation_id,
        COALESCE(c.group_name, NULL) AS title,
        c.is_group,
        c.last_message_at,
        (
            SELECT COUNT(*)
              FROM social_messages m
             WHERE m.conversation_id = c.id
               AND m.sender_id != p_user_id
               AND COALESCE(m.is_deleted, false) = false
               AND NOT EXISTS(SELECT 1 FROM public.messenger_hidden_messages hidden WHERE hidden.user_id=p_user_id AND hidden.message_id=m.id)
               AND (p.last_read_at IS NULL OR m.created_at > p.last_read_at)
        ) AS unread_count,
        ou.id AS other_user_id,
        -- Never nameless: every profile carries a player number.
        COALESCE(
            NULLIF(btrim(ou.display_name), ''),
            NULLIF(btrim(ou.username), ''),
            NULLIF(btrim(ou.alias), ''),
            CASE WHEN ou.id IS NOT NULL THEN 'Player #' || COALESCE(NULLIF(btrim(ou.player_number), ''), left(ou.id::text, 8)) END
        ) AS other_user_username,
        ou.avatar_url AS other_user_avatar,
        p.context_entity_id,
        p.context_entity_type
    FROM social_conversations c
    JOIN social_conversation_participants p
      ON p.conversation_id = c.id AND p.user_id = p_user_id
    LEFT JOIN social_conversation_participants op
      ON op.conversation_id = c.id AND op.user_id <> p_user_id
    LEFT JOIN profiles ou ON ou.id = op.user_id
    WHERE p.context_entity_id IS NOT DISTINCT FROM p_context_entity_id
      -- A one-to-one thread whose other person no longer exists (deleted
      -- account) is never listed or counted: it would render as "Unknown".
      AND (COALESCE(c.is_group, false) OR ou.id IS NOT NULL)
      AND (COALESCE(c.is_group, false) OR NOT EXISTS (
           SELECT 1 FROM auth.users counterpart_account
           WHERE counterpart_account.id = ou.id
             AND counterpart_account.deleted_at IS NOT NULL))
      AND (COALESCE(c.is_group, false)
           OR NOT public.fn_ca_is_cert_account(ou.id)
           OR public.fn_ca_is_cert_account(p_user_id))
      AND EXISTS (
        SELECT 1 FROM public.social_messages m
        WHERE m.conversation_id = c.id
          AND NOT EXISTS (
            SELECT 1 FROM public.accounting_invoice_deliveries d
            JOIN public.settlement_invoices si ON si.id = d.invoice_id
            WHERE d.message_id = m.id
              AND COALESCE(si.invoice_type, '') NOT IN ('cashier_cashout', 'union_weekly_squareup', 'union_weekly_credit_note')
              AND NOT EXISTS(SELECT FROM smarter_private.weekly_club_rakeback_documents wd
                WHERE wd.invoice_id=si.id AND d.recipient_id=p_user_id AND p_user_id=ANY(wd.audience))
              AND NOT EXISTS(SELECT FROM public.credit_invoices ci JOIN public.agents a ON a.id=ci.agent_id
                JOIN public.agent_credit_weekly_basis b ON b.agent_id=ci.agent_id AND b.club_id=a.club_id
                  AND b.period_start=ci.period_start AND b.period_end=ci.period_end AND b.credit_line>0
                WHERE ci.id=si.source_credit_invoice_id AND si.club_id=a.club_id
                  AND si.from_entity_type='club' AND si.from_entity_id=a.club_id::text AND si.to_entity_type='agent'
                  AND si.to_entity_id=a.user_id::text AND si.breakdown->>'kind'='credit_invoice'
                  AND d.recipient_id=p_user_id AND p_user_id=a.user_id)
          )
      )
    ) inbox
    ORDER BY (inbox.unread_count > 0) DESC, inbox.last_message_at DESC NULLS LAST;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_get_user_conversations(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_get_user_conversations(uuid,uuid) TO service_role, authenticated;

DO $postflight$
BEGIN
 IF md5(pg_get_functiondef('public.fn_get_user_conversations(uuid,uuid)'::regprocedure)) <> '30f13b0dd7777dd94fb9f363aa8c846f' THEN
  RAISE EXCEPTION 'Unexpected installed inbox definition';
 END IF;
END $postflight$;

-- @probe-for: public.fn_get_user_conversations
DO $probe$
BEGIN
  BEGIN
    PERFORM * FROM public.fn_get_user_conversations(gen_random_uuid(), NULL);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'fn_get_user_conversations: not authorized to read another user''s inbox' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
