-- 20261208204131_table_voice_and_club_presence_are_private_channels.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- TABLE VOICE AND CLUB PRESENCE ARE PRIVATE CHANNELS (2026-12-08).
-- Security review F5.8. realtime.messages policies read from production's
-- catalog on 2026-12-08 (eleven, none for these topics).
--
-- WHAT WAS WRONG (both opened without private: true, so no policy applied):
--   table-voice:<table>  WebRTC signalling for table voice
--     (src/services/VoiceSignalService.ts). Presence keyed on the account id is
--     the peer roster; offers, answers and ICE candidates (which carry network
--     addresses) are broadcast. The "seated, cash table, not silenced" rule was
--     checked only in the browser, so anyone with the table id could list the
--     voice room, read every peer's connection details, and inject offers or
--     answers under any "from".
--   club:<club>  club online presence (src/services/PresenceService.ts, used by
--     ClubDetailPage), keyed on the account id with username and avatar: anyone
--     with a club id could watch who of its members is online.
--
-- WHAT THIS CHANGES (the client opens both with private: true in the same
-- branch):
--   1. fn_ca_realtime_voice_member(topic): the caller holds a live seat at the
--      cash table named by a table-voice topic and is not silenced there
--      (fn_table_chat_is_silenced, the rule the browser already asked).
--   2. fn_ca_realtime_club_member(topic): the caller is an active or approved
--      member, or the owner, of the club named by a club topic.
--   3. realtime.messages SELECT and INSERT policies for those two topics, for
--      broadcast and presence. Nothing else changes for other topics: every
--      existing policy names its own topic prefix.
--
-- CALLERS TRACED: VoiceSignalService (seated cash players), PresenceService
--   (ClubDetailPage). World Hub and Commander open neither topic. The engine
--   does not send on either. Horses have no browser and use neither.
--
-- CREATE POLICY on realtime.messages takes a short ACCESS EXCLUSIVE lock on a
-- table only private broadcasts write; lock_timeout bounds it. Ordinary
-- install. periodic-work: none added.
--
-- @live-proof: (SELECT count(*) FROM pg_policies WHERE schemaname = 'realtime' AND tablename = 'messages' AND policyname IN ('seated players use table voice', 'seated players signal table voice', 'club members see club presence', 'club members share club presence')) = 4

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.fn_ca_realtime_voice_member(p_topic text)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_table uuid;
  v_silenced boolean;
BEGIN
  IF auth.uid() IS NULL
     OR p_topic IS NULL
     OR p_topic !~ '^table-voice:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;
  v_table := split_part(p_topic, ':', 2)::uuid;
  IF NOT EXISTS (
    SELECT 1
      FROM public.table_seats s
      JOIN public.tables t ON t.id = s.table_id
     WHERE s.table_id = v_table
       AND s.user_id = auth.uid()
       AND s.left_at IS NULL
       AND t.tournament_id IS NULL
  ) THEN
    RETURN false;
  END IF;
  -- Could not tell whether the player is silenced: refuse, as the browser does.
  BEGIN
    v_silenced := public.fn_table_chat_is_silenced(v_table);
  EXCEPTION WHEN OTHERS THEN
    RETURN false;
  END;
  RETURN v_silenced IS FALSE;
END
$function$;
COMMENT ON FUNCTION public.fn_ca_realtime_voice_member(text) IS
  'True when the CALLER may use table voice on a "table-voice:<table>" topic: a live seat at that cash table and not silenced there. Asked by the realtime.messages policies for that topic.';
REVOKE ALL ON FUNCTION public.fn_ca_realtime_voice_member(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_realtime_voice_member(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_realtime_club_member(p_topic text)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND p_topic ~ '^club:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND (
       EXISTS (SELECT 1 FROM public.club_members m
                WHERE m.club_id = split_part(p_topic, ':', 2)::uuid
                  AND m.user_id = auth.uid()
                  AND COALESCE(m.status, 'approved') IN ('active', 'approved'))
       OR EXISTS (SELECT 1 FROM public.clubs c
                   WHERE c.id = split_part(p_topic, ':', 2)::uuid AND c.owner_id = auth.uid())
     );
$function$;
COMMENT ON FUNCTION public.fn_ca_realtime_club_member(text) IS
  'True when the CALLER is an active or approved member, or the owner, of the club named by a "club:<club>" realtime topic. Asked by the realtime.messages policies for club presence.';
REVOKE ALL ON FUNCTION public.fn_ca_realtime_club_member(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_realtime_club_member(text) TO authenticated, service_role;

-- @probe-for: public.fn_ca_realtime_voice_member
DO $probe$
BEGIN
  -- A signed-in caller with no seat at a table that does not exist reaches the seat query.
  PERFORM set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
  IF public.fn_ca_realtime_voice_member('table-voice:00000000-0000-0000-0000-000000000000') THEN
    RAISE EXCEPTION 'VOICE_POSTCONDITION: a caller with no seat was admitted to table voice';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DROP POLICY IF EXISTS "seated players use table voice" ON realtime.messages;
CREATE POLICY "seated players use table voice" ON realtime.messages
  FOR SELECT TO authenticated
  USING (extension IN ('broadcast', 'presence') AND topic = realtime.topic()
         AND public.fn_ca_realtime_voice_member(realtime.topic()));

DROP POLICY IF EXISTS "seated players signal table voice" ON realtime.messages;
CREATE POLICY "seated players signal table voice" ON realtime.messages
  FOR INSERT TO authenticated
  WITH CHECK (extension IN ('broadcast', 'presence') AND topic = realtime.topic()
              AND public.fn_ca_realtime_voice_member(realtime.topic()));

DROP POLICY IF EXISTS "club members see club presence" ON realtime.messages;
CREATE POLICY "club members see club presence" ON realtime.messages
  FOR SELECT TO authenticated
  USING (extension = 'presence' AND topic = realtime.topic()
         AND public.fn_ca_realtime_club_member(realtime.topic()));

DROP POLICY IF EXISTS "club members share club presence" ON realtime.messages;
CREATE POLICY "club members share club presence" ON realtime.messages
  FOR INSERT TO authenticated
  WITH CHECK (extension = 'presence' AND topic = realtime.topic()
              AND public.fn_ca_realtime_club_member(realtime.topic()));

COMMIT;
