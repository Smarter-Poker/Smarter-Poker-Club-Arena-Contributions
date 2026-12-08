-- 20261208170409_messenger_commander_and_club_card_writes_check_authority.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- MESSENGER, COMMANDER AND CLUB CARD WRITES CHECK AUTHORITY (2026-12-08).
-- Security review findings F5.1, F5.4, F5.5, F5.6, F5.7, part of F5.12, and the
-- second-factor table grants reported by the accounts fixer the same day.
-- Every policy and grant below was read from production on 2026-12-08.
--
-- WHAT WAS WRONG:
--   F5.1  messenger_participants: "Users can join conversations" checked only
--         user_id = auth.uid(), so any signed-in account could insert itself
--         into any conversation (with role 'owner') and then read it. The own
--         row UPDATE policy had no WITH CHECK and the whole table was writable,
--         so a participant could also move a row to another conversation.
--   F5.4  commander_shift_handoffs, commander_staff_shifts, commander_time_clock,
--         commander_seat_preferences and commander_venue_settings were
--         SELECT ... USING (true) with SELECT granted to anon.
--   F5.5  Every active staff member of a room could select colleagues'
--         pin_hash, pin_code, identity document fields and birth date from
--         commander_staff; a manager could write any column from the browser.
--   F5.6  A player could update their own commander_waitlist position, their
--         own commander_tournament_entries payout fields, and insert their own
--         commander_player_sessions and commander_comp_redemptions rows with
--         any amounts.
--   F5.7  "club cards owner update" on storage.objects let any signed-in
--         account overwrite any club's card image in the club-assets bucket.
--   F5.12 seed_reveals (seed_plaintext) and hands (player_cards) were readable
--         with the public key and have no reader in any client.
--   MFA   user_mfa_factors granted INSERT, UPDATE and DELETE to anon and
--         authenticated behind own-row policies, so a password-only session
--         could delete or disable its own second factor, replace backup_codes
--         or rewrite secret (which now carries the enrolled number), and could
--         read secret and backup_codes. sms_otp_codes is keyed by phone alone.
--
-- CALLERS TRACED (all three repositories, 2026-12-08):
--   messenger_participants: only World Hub src/hooks/useMessengerService.js.
--     It inserts participants in createGroupConversation and addGroupMember
--     (the creator or an admin adding people) and updates only last_read_at,
--     last_read_message_id and settings on the caller's own row. Direct
--     messages run on social_conversations through server routes.
--   The Commander tables: every read and write in Commander and World Hub goes
--     through an API route or a server library holding the service role. The
--     browser only opens realtime subscriptions on them (none of these tables
--     is in the realtime publication) and reads the caller's own
--     commander_tournament_entries row (World Hub
--     pages/hub/commander/tournament/[id]/my-status.js), which still works.
--     47 policies on other Commander tables read commander_staff(venue_id,
--     user_id, is_active, role) as the querying role, so those columns stay
--     selectable; the credential and identity columns do not.
--   club-assets/club-cards: Club Arena ClubsService (the owner at club
--     creation) and ClubCardBackfill (any viewer, first write for a club with
--     no card, upsert). First writes are unchanged. An overwrite now needs the
--     original uploader or authority over the club named in the object path.
--
--   user_mfa_factors and sms_otp_codes: only World Hub API routes and server
--     libraries (pages/api/auth/mfa/*, pages/api/sms/*, src/lib/mfaGate.js,
--     src/lib/mfaSmsCode.js), all with the service role. No browser code reads
--     or writes either table. fn_sync_mfa_required_on_role_change (a profiles
--     trigger that runs as the updating role) reads user_mfa_factors(user_id,
--     enabled), so those columns stay selectable on the caller's own row.
--
-- LOCKS: CREATE/DROP POLICY takes a brief ACCESS EXCLUSIVE lock on
-- messenger_participants, eight Commander tables, user_mfa_factors and
-- storage.objects, and ADD COLUMN does on sms_otp_codes (a scratch table). None is
-- held by live play (no engine path touches them); lock_timeout is 2 s and
-- nothing is retried. GRANT and REVOKE take no table lock.
-- periodic-work: none added.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'messenger_participants' AND policyname = 'messenger_participants_added_by_creator_or_admin') AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'messenger_participants' AND policyname = 'Users can join conversations') AND NOT has_column_privilege('authenticated', 'public.commander_staff', 'pin_hash', 'SELECT') AND NOT has_table_privilege('anon', 'public.commander_shift_handoffs', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.commander_waitlist', 'UPDATE') AND NOT has_table_privilege('authenticated', 'public.seed_reveals', 'SELECT') AND NOT has_any_column_privilege('authenticated', 'public.user_mfa_factors', 'INSERT, UPDATE') AND NOT has_column_privilege('authenticated', 'public.user_mfa_factors', 'secret', 'SELECT') AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'sms_otp_codes' AND column_name = 'user_id')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- ---------------------------------------------------------------------------
-- F5.1  A participant row is added by the conversation's creator or by one of
--       its owners or admins. Nobody adds themselves to a stranger's thread.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_messenger_may_add_participant(p_conversation_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL AND p_conversation_id IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.messenger_conversations c
       WHERE c.id = p_conversation_id AND c.created_by = auth.uid()
    )
    OR EXISTS (
      SELECT 1 FROM public.messenger_participants mp
       WHERE mp.conversation_id = p_conversation_id
         AND mp.user_id = auth.uid()
         AND mp.role IN ('owner', 'admin')
    )
  );
$function$;

COMMENT ON FUNCTION public.fn_messenger_may_add_participant(uuid) IS
  'True when the CALLER created this messenger conversation or is one of its owners or admins. The INSERT policy on messenger_participants asks nothing else.';

REVOKE ALL ON FUNCTION public.fn_messenger_may_add_participant(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_messenger_may_add_participant(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS "Users can join conversations" ON public.messenger_participants;
DROP POLICY IF EXISTS messenger_participants_added_by_creator_or_admin ON public.messenger_participants;
CREATE POLICY messenger_participants_added_by_creator_or_admin
  ON public.messenger_participants
  FOR INSERT TO authenticated
  WITH CHECK (public.fn_messenger_may_add_participant(conversation_id));

-- A participant edits only their own read state and settings: never the
-- conversation, the user or the role of the row.
REVOKE INSERT, UPDATE, DELETE ON public.messenger_participants FROM anon;
REVOKE UPDATE ON public.messenger_participants FROM authenticated;
GRANT UPDATE (last_read_at, last_read_message_id, is_muted, settings)
  ON public.messenger_participants TO authenticated;

-- ---------------------------------------------------------------------------
-- F5.4  Staff-only Commander tables are read by the room's active staff (and,
--       for seat preferences, by the player the row is about). Never by anon.
--       venue_id is integer, bigint or text depending on the table; a value
--       that is not a positive 32-bit venue number matches no room.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS commander_shift_handoffs_select ON public.commander_shift_handoffs;
CREATE POLICY commander_shift_handoffs_select
  ON public.commander_shift_handoffs
  FOR SELECT TO authenticated
  USING (public.fn_user_is_active_staff_at_venue(venue_id));

DROP POLICY IF EXISTS commander_staff_shifts_select ON public.commander_staff_shifts;
CREATE POLICY commander_staff_shifts_select
  ON public.commander_staff_shifts
  FOR SELECT TO authenticated
  USING (
    CASE WHEN venue_id ~ '^[0-9]{1,9}$'
         THEN public.fn_user_is_active_staff_at_venue(venue_id::integer)
         ELSE false END
  );

DROP POLICY IF EXISTS commander_time_clock_select ON public.commander_time_clock;
CREATE POLICY commander_time_clock_select
  ON public.commander_time_clock
  FOR SELECT TO authenticated
  USING (
    CASE WHEN venue_id BETWEEN 1 AND 2147483647
         THEN public.fn_user_is_active_staff_at_venue(venue_id::integer)
         ELSE false END
  );

DROP POLICY IF EXISTS commander_seat_preferences_select ON public.commander_seat_preferences;
CREATE POLICY commander_seat_preferences_select
  ON public.commander_seat_preferences
  FOR SELECT TO authenticated
  USING (
    player_id = (SELECT auth.uid())
    OR public.fn_user_is_active_staff_at_venue(venue_id)
  );

DROP POLICY IF EXISTS commander_venue_settings_select ON public.commander_venue_settings;
CREATE POLICY commander_venue_settings_select
  ON public.commander_venue_settings
  FOR SELECT TO authenticated
  USING (
    CASE WHEN venue_id BETWEEN 1 AND 2147483647
         THEN public.fn_user_is_active_staff_at_venue(venue_id::integer)
         ELSE false END
  );

REVOKE ALL ON public.commander_shift_handoffs,
              public.commander_staff_shifts,
              public.commander_time_clock,
              public.commander_seat_preferences,
              public.commander_venue_settings
  FROM anon;

-- ---------------------------------------------------------------------------
-- F5.5  commander_staff: the browser roles keep exactly the columns other
--       policies and staff lists need. pin_hash, pin_code, id_type, id_number,
--       id_state, id_expiry, date_of_birth, email, phone and qr_code are read
--       by the server only. No browser role writes the table.
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.commander_staff FROM anon, authenticated;
GRANT SELECT (id, venue_id, user_id, role, is_active)
  ON public.commander_staff TO anon;
GRANT SELECT (id, venue_id, user_id, role, permissions, is_active, hired_at,
              created_at, display_name, photo_url, member_id, linked_user_id)
  ON public.commander_staff TO authenticated;

-- ---------------------------------------------------------------------------
-- F5.6  A player's own Commander rows are changed by the room, through the
--       server. The browser roles keep SELECT (own rows, or the room's staff).
-- ---------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE
  ON public.commander_waitlist,
     public.commander_tournament_entries,
     public.commander_player_sessions,
     public.commander_comp_redemptions
  FROM anon, authenticated;

-- The policies say the same thing, so a later grant cannot reopen the hole.
DROP POLICY IF EXISTS captain_waitlist_update ON public.commander_waitlist;
CREATE POLICY captain_waitlist_update
  ON public.commander_waitlist
  FOR UPDATE TO authenticated
  USING (public.fn_user_is_active_staff_at_venue(venue_id))
  WITH CHECK (public.fn_user_is_active_staff_at_venue(venue_id));

DROP POLICY IF EXISTS captain_entries_update ON public.commander_tournament_entries;
CREATE POLICY captain_entries_update
  ON public.commander_tournament_entries
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.commander_tournaments ct
       WHERE ct.id = commander_tournament_entries.tournament_id
         AND public.fn_user_is_active_staff_at_venue(ct.venue_id)
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.commander_tournaments ct
       WHERE ct.id = commander_tournament_entries.tournament_id
         AND public.fn_user_is_active_staff_at_venue(ct.venue_id)
    )
  );

DROP POLICY IF EXISTS captain_sessions_update ON public.commander_player_sessions;
CREATE POLICY captain_sessions_update
  ON public.commander_player_sessions
  FOR UPDATE TO authenticated
  USING (public.fn_user_is_active_staff_at_venue(venue_id))
  WITH CHECK (public.fn_user_is_active_staff_at_venue(venue_id));

DROP POLICY IF EXISTS captain_sessions_insert ON public.commander_player_sessions;
CREATE POLICY captain_sessions_insert
  ON public.commander_player_sessions
  FOR INSERT TO authenticated
  WITH CHECK (public.fn_user_is_active_staff_at_venue(venue_id));

DROP POLICY IF EXISTS comp_redemptions_insert ON public.commander_comp_redemptions;
CREATE POLICY comp_redemptions_insert
  ON public.commander_comp_redemptions
  FOR INSERT TO authenticated
  WITH CHECK (public.fn_user_is_active_staff_at_venue(venue_id));

-- ---------------------------------------------------------------------------
-- F5.7  A club card is overwritten by whoever uploaded it or by someone with
--       authority over the club its path names (club-cards/<club number>-card...).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_ca_can_overwrite_club_card(p_object_name text, p_object_owner uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL AND (
    p_object_owner = auth.uid()
    OR EXISTS (
      SELECT 1
        FROM public.clubs c
       WHERE c.club_id::text = substring(p_object_name FROM '^club-cards/([0-9]{1,12})-card')
         AND (
           c.owner_id = auth.uid()
           OR EXISTS (
             SELECT 1 FROM public.club_members cm
              WHERE cm.club_id = c.id
                AND cm.user_id = auth.uid()
                AND cm.role IN ('owner', 'co_owner', 'admin')
                AND COALESCE(cm.status, 'approved') IN ('active', 'approved')
           )
         )
    )
  );
$function$;

COMMENT ON FUNCTION public.fn_ca_can_overwrite_club_card(text, uuid) IS
  'True when the CALLER uploaded this club-assets object or owns or administers the club whose number its club-cards/ path names. Asked by the storage UPDATE policy for club cards.';

REVOKE ALL ON FUNCTION public.fn_ca_can_overwrite_club_card(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_can_overwrite_club_card(text, uuid) TO authenticated, service_role;

DO $storage$
BEGIN
  -- A schema copy without the storage schema has no object to protect.
  IF to_regclass('storage.objects') IS NOT NULL THEN
    EXECUTE 'DROP POLICY IF EXISTS "club cards owner update" ON storage.objects';
    EXECUTE $policy$
      CREATE POLICY "club cards owner update"
        ON storage.objects
        FOR UPDATE TO authenticated
        USING (
          bucket_id = 'club-assets'
          AND name LIKE 'club-cards/%'
          AND public.fn_ca_can_overwrite_club_card(name, owner)
        )
        WITH CHECK (
          bucket_id = 'club-assets'
          AND name LIKE 'club-cards/%'
          AND public.fn_ca_can_overwrite_club_card(name, owner)
        )
    $policy$;
  END IF;
END
$storage$;

-- ---------------------------------------------------------------------------
-- MFA   The second factor is written by the server only. A signed-in account
--       reads whether its own factor is enabled; never secret or backup_codes.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS users_insert_own_mfa ON public.user_mfa_factors;
DROP POLICY IF EXISTS users_update_own_mfa ON public.user_mfa_factors;
DROP POLICY IF EXISTS users_delete_own_mfa ON public.user_mfa_factors;
REVOKE ALL ON public.user_mfa_factors FROM anon, authenticated;
GRANT SELECT (id, user_id, enabled, disabled_at, created_at, updated_at)
  ON public.user_mfa_factors TO authenticated;

-- A code belongs to the account that asked for it. Additive and nullable: the
-- server route starts writing and filtering on it in a follow-up, and a code
-- written before that carries NULL.
ALTER TABLE public.sms_otp_codes ADD COLUMN IF NOT EXISTS user_id uuid;
COMMENT ON COLUMN public.sms_otp_codes.user_id IS
  'The signed-in account that requested this code (auth.users.id), NULL for a code requested before sign-in or before the server recorded it. No foreign key: this is a scratch table.';
REVOKE ALL ON public.sms_otp_codes FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- F5.12 Two legacy tables with secrets in them and no reader in any client.
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.seed_reveals, public.hands FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- The installed result is what this migration meant to install.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  v_bad text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'messenger_participants'
              AND cmd = 'INSERT' AND policyname <> 'messenger_participants_added_by_creator_or_admin') THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: another INSERT policy remains on messenger_participants';
  END IF;
  IF has_column_privilege('authenticated', 'public.messenger_participants', 'role', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.messenger_participants', 'conversation_id', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.messenger_participants', 'user_id', 'UPDATE') THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: a participant can still rewrite the identity of its row';
  END IF;
  SELECT string_agg(tablename || '/' || policyname, ', ') INTO v_bad
    FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename IN ('commander_shift_handoffs', 'commander_staff_shifts', 'commander_time_clock',
                       'commander_seat_preferences', 'commander_venue_settings')
     AND cmd IN ('SELECT', 'ALL')
     AND NOT (roles = ARRAY['service_role']::name[])
     AND COALESCE(qual, 'true') !~ 'fn_user_is_active_staff_at_venue';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: Commander read policy does not ask for the room''s staff: %', v_bad;
  END IF;
  IF has_column_privilege('authenticated', 'public.commander_staff', 'pin_hash', 'SELECT')
     OR has_column_privilege('authenticated', 'public.commander_staff', 'id_number', 'SELECT')
     OR has_column_privilege('anon', 'public.commander_staff', 'display_name', 'SELECT')
     OR has_any_column_privilege('authenticated', 'public.commander_staff', 'INSERT, UPDATE')
     OR has_table_privilege('authenticated', 'public.commander_staff', 'DELETE') THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: commander_staff is still open to a browser role';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.commander_staff', 'venue_id', 'SELECT')
     OR NOT has_column_privilege('anon', 'public.commander_staff', 'is_active', 'SELECT') THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: the columns other Commander policies read are no longer selectable';
  END IF;
  IF has_table_privilege('authenticated', 'public.commander_waitlist', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.commander_tournament_entries', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.commander_player_sessions', 'INSERT')
     OR has_table_privilege('authenticated', 'public.commander_comp_redemptions', 'INSERT') THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: a player can still write Commander rows from the browser';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'user_mfa_factors'
              AND cmd <> 'SELECT' AND NOT (roles = ARRAY['service_role']::name[]))
     OR has_any_column_privilege('authenticated', 'public.user_mfa_factors', 'INSERT, UPDATE')
     OR has_table_privilege('authenticated', 'public.user_mfa_factors', 'DELETE')
     OR has_column_privilege('authenticated', 'public.user_mfa_factors', 'secret', 'SELECT')
     OR has_column_privilege('authenticated', 'public.user_mfa_factors', 'backup_codes', 'SELECT')
     OR has_any_column_privilege('anon', 'public.user_mfa_factors', 'SELECT, INSERT, UPDATE') THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: a browser role can still write or read the secrets of user_mfa_factors';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.user_mfa_factors', 'enabled', 'SELECT') THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: the profiles role-change trigger can no longer read user_mfa_factors(enabled)';
  END IF;
  IF to_regclass('storage.objects') IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects'
          AND policyname = 'club cards owner update'
          AND qual ~ 'fn_ca_can_overwrite_club_card' AND with_check ~ 'fn_ca_can_overwrite_club_card') THEN
    RAISE EXCEPTION 'ACCESS_RULES_POSTCONDITION: the club card overwrite policy does not ask for authority';
  END IF;
END
$post$;

COMMIT;
