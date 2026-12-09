-- 20261209025630_messenger_attachments_are_private.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- MESSENGER ATTACHMENTS ARE PRIVATE (2026-12-08). Security review F5.10.
-- Bucket flags and storage policies read from production's catalog on
-- 2026-12-08; storage.objects held 0 objects in messenger_media that day, so no
-- existing link breaks.
--
-- ORDER: World Hub #3806 (merged 4907c0e9, live 2026-12-08) stores messenger
-- attachments as object paths and shows them through short-lived signed URLs
-- for participants, so a private bucket no longer breaks the messenger.
--
-- WHAT WAS WRONG:
--   messenger_media was created public = true, so anyone holding a link could
--   fetch an attachment with no expiry, and leaving or blocking a conversation
--   changed nothing. "Authenticated users can upload messenger media" and the
--   blanket "Authenticated upload to allowlisted buckets" let any signed-in
--   account write any path in it, including under another conversation.
--
-- WHAT THIS CHANGES:
--   1. messenger_media is private: objects are served only through signed URLs
--      or to a participant reading through the storage API.
--   2. fn_messenger_media_participant(name): the first folder of the object
--      name is a conversation the CALLER takes part in (messenger_participants
--      or social_conversation_participants).
--   3. INSERT and SELECT on messenger_media require (2); DELETE requires the
--      uploader. The blanket allowlist INSERT policy keeps its other six
--      buckets unchanged and no longer names messenger_media.
--   The storage half is skipped on a schema copy that has no storage schema
--   (the merge rehearsal), the pattern 20261208170409 uses; production always
--   has it, and the live proof below reads it there.
--
-- CALLERS TRACED: World Hub ClubArenaMessenger.jsx and
--   src/lib/messenger/privateMessengerMedia.mjs (upload path
--   "<conversationId>/<time>-<token>.<ext>"); no Club Arena or Commander code
--   reads or writes this bucket. periodic-work: none added.
--
-- @live-proof: NOT (SELECT public FROM storage.buckets WHERE id = 'messenger_media') AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Participants read messenger media') AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd IN ('INSERT', 'ALL') AND with_check ~ 'messenger_media' AND with_check !~ 'fn_messenger_media_participant')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- 1. Is the caller a participant of the conversation this object is filed under?
CREATE OR REPLACE FUNCTION public.fn_messenger_media_participant(p_name text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND split_part(COALESCE(p_name, ''), '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND (
       EXISTS (SELECT 1 FROM public.messenger_participants m
                WHERE m.conversation_id = split_part(p_name, '/', 1)::uuid AND m.user_id = auth.uid())
       OR EXISTS (SELECT 1 FROM public.social_conversation_participants s
                   WHERE s.conversation_id = split_part(p_name, '/', 1)::uuid AND s.user_id = auth.uid())
     );
$function$;
COMMENT ON FUNCTION public.fn_messenger_media_participant(text) IS
  'True when the CALLER takes part in the conversation whose id is the first folder of a messenger_media object name. Asked by the messenger_media storage policies.';
REVOKE ALL ON FUNCTION public.fn_messenger_media_participant(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_messenger_media_participant(text) TO authenticated, service_role;

-- 2. The bucket and its policies, where the storage schema exists.
DO $storage$
BEGIN
  -- A schema copy without the storage schema has no object to protect.
  IF to_regclass('storage.objects') IS NULL OR to_regclass('storage.buckets') IS NULL THEN
    RETURN;
  END IF;

  -- The policy replaced is still the one that was read.
  IF (SELECT with_check FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
        AND policyname = 'Authenticated upload to allowlisted buckets')
     IS DISTINCT FROM '(bucket_id = ANY (ARRAY[''avatars''::text, ''live-recordings''::text, ''messenger_media''::text, ''social-media''::text, ''stories''::text, ''uploads''::text, ''user-media''::text]))' THEN
    RAISE EXCEPTION 'MESSENGER_MEDIA_PREIMAGE_CHANGED: the allowlist upload policy is no longer the one this migration read'
      USING ERRCODE = '55000';
  END IF;

  UPDATE storage.buckets SET public = false WHERE id = 'messenger_media';

  EXECUTE 'DROP POLICY IF EXISTS "Authenticated upload to allowlisted buckets" ON storage.objects';
  EXECUTE $p$CREATE POLICY "Authenticated upload to allowlisted buckets" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = ANY (ARRAY['avatars'::text, 'live-recordings'::text, 'social-media'::text, 'stories'::text, 'uploads'::text, 'user-media'::text]))$p$;

  EXECUTE 'DROP POLICY IF EXISTS "Authenticated users can upload messenger media" ON storage.objects';
  EXECUTE $p$CREATE POLICY "Authenticated users can upload messenger media" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'messenger_media' AND public.fn_messenger_media_participant(name))$p$;

  EXECUTE 'DROP POLICY IF EXISTS "Participants read messenger media" ON storage.objects';
  EXECUTE $p$CREATE POLICY "Participants read messenger media" ON storage.objects
    FOR SELECT TO authenticated
    USING (bucket_id = 'messenger_media' AND public.fn_messenger_media_participant(name))$p$;

  EXECUTE 'DROP POLICY IF EXISTS "Users can delete their own messenger media" ON storage.objects';
  EXECUTE $p$CREATE POLICY "Users can delete their own messenger media" ON storage.objects
    FOR DELETE TO authenticated
    USING (bucket_id = 'messenger_media' AND owner_id = (SELECT auth.uid())::text)$p$;

  IF (SELECT public FROM storage.buckets WHERE id = 'messenger_media') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'MESSENGER_MEDIA_POSTCONDITION: messenger_media is still public';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
              AND cmd IN ('INSERT', 'ALL') AND with_check ~ 'messenger_media'
              AND with_check !~ 'fn_messenger_media_participant') THEN
    RAISE EXCEPTION 'MESSENGER_MEDIA_POSTCONDITION: a policy still lets any account write messenger_media';
  END IF;
END
$storage$;

COMMIT;
