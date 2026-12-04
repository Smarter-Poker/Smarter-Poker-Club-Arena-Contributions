-- 20261203213645_player_notes_keep_their_history_and_tell_other_devices_when_.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY (owner order 2026-12-03, player notes wave 2):
--
-- 1. public.player_note_revisions. One row per saved change of the text,
--    tags or colour of an ONLINE note (target_user_id is not null), written by
--    a trigger on player_notes. The newest row is the note as it stands; the
--    rows before it are what the note said earlier. A last_seen_at stamp or
--    any other write that leaves text, tags and colour alone writes nothing.
--    Capped inside the trigger at the newest 50 rows per note, so the table
--    is bounded with no scheduled job. Deleting a note deletes its history in
--    the same statement: a deleted note's text does not linger. Each note
--    that exists today is seeded with one row (its current content), so the
--    first edit after this installs still has a "before".
--
-- 2. public.player_note_removals. One row per (owner, opponent) whose note
--    was just removed, ids only, never text. Written by the same trigger when
--    an online note is deleted (or stops being an online note because its
--    target was cleared), and cleared when a note on that opponent is written
--    again. It is on the realtime publication, so the post-it leaves the
--    seat on the owner's OTHER devices live. player_notes DELETE events stay
--    unsubscribed and its replica identity stays DEFAULT (Supabase applies
--    no RLS to DELETE events; see 20261104193818 and
--    tests/the-post-it-marks-a-noted-opponent.law.test.ts). A removal row is
--    only needed for the moment it is broadcast (a device that was away reads
--    the whole set when it returns), so the trigger also prunes rows older
--    than one day; a note cascaded away because its OWNER's account is being
--    deleted writes no removal row and clears that owner's rows instead.
--
-- 3. public.player_notes.kind: 'online' when target_user_id is not null,
--    else 'live' (the World Hub notebook's rows). DERIVED BY A TRIGGER, NOT A
--    GENERATED COLUMN, on purpose: this table is shared with World Hub, whose
--    code this repository cannot read. A generated column refuses any INSERT
--    or UPDATE that names it, so a World Hub edit that writes back a row it
--    fetched with select=* would start failing. The trigger overwrites
--    whatever was sent, so readers get the same always-true value and no
--    writer can break or falsify it.
--
-- 4. Drops idx_player_notes_online_unique, the partial UNIQUE (user_id,
--    target_user_id) WHERE target_user_id IS NOT NULL. The full unique index
--    uq_player_notes_user_target on the same two columns already refuses the
--    same duplicates (NULL targets stay distinct in both), no constraint or
--    foreign key depends on the partial one (pg_constraint.conindid and
--    pg_depend read 2026-12-03), and PostgREST upserts with
--    on_conflict=user_id,target_user_id carry no predicate, so they could
--    only ever infer the full one.
--
-- NOT CHANGED, ON PURPOSE: the four foreign keys. Each column has one to
-- profiles(id) and one to auth.users(id), and on target_user_id they disagree
-- (CASCADE via profiles, SET NULL via auth.users). fn_delete_user_gdpr sets
-- target_user_id = NULL itself before the account goes, so today the outcome
-- is "the note survives without its target" whichever key fires first.
-- Dropping either key would change what happens to World Hub rows on a
-- deletion path this lane cannot see, and dropping a key takes ACCESS
-- EXCLUSIVE on profiles or auth.users, which are never idle. No new table
-- here carries a foreign key at all (production DDL policy rule 7).
--
-- LOCKS: everything is on player_notes (19 rows, 96 kB, written by no engine
-- and no cron) and on two tables this file creates. ADD COLUMN with a
-- constant default does not rewrite; the 18-row backfill and the index drop
-- finish in milliseconds. No hot relation is locked or referenced by a key,
-- so this installs during play without the maintenance window.
--
-- @live-proof: to_regclass('public.player_note_revisions') IS NOT NULL AND to_regclass('public.player_note_removals') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.player_notes'::regclass AND tgname='player_notes_history_and_removals' AND NOT tgisinternal) AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.player_notes'::regclass AND tgname='player_notes_kind_is_derived' AND NOT tgisinternal) AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='player_notes' AND column_name='kind' AND is_nullable='NO') AND to_regclass('public.idx_player_notes_online_unique') IS NULL AND to_regclass('public.uq_player_notes_user_target') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='player_note_removals') AND (SELECT relreplident FROM pg_class WHERE oid='public.player_notes'::regclass)='d' AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.player_note_revisions'::regclass) AND (SELECT relrowsecurity FROM pg_class WHERE oid='public.player_note_removals'::regclass)
--
-- Wrap ALL DDL for one change in ONE transaction: every DDL statement fires
-- Supabase's schema-cache reload, which takes ~28s on this database, and ten
-- loose statements mean ten reloads (club-arena CLAUDE.md, production DDL policy).

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- ── 1. History ──────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.player_note_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id uuid NOT NULL,
  user_id uuid NOT NULL,
  target_user_id uuid NOT NULL,
  notes text,
  tags text[],
  color_label text,
  saved_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.player_note_revisions IS
  'One row per saved change of an online player note''s text, tags or colour, written only by the trigger on player_notes. Newest row is the current note. Capped at 50 per note; removed with the note. Owner-only SELECT; no client writes.';

CREATE INDEX IF NOT EXISTS player_note_revisions_owner_target_saved_idx
  ON public.player_note_revisions (user_id, target_user_id, saved_at DESC);
CREATE INDEX IF NOT EXISTS player_note_revisions_note_saved_idx
  ON public.player_note_revisions (note_id, saved_at DESC);

ALTER TABLE public.player_note_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_note_revisions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.player_note_revisions TO authenticated;

DROP POLICY IF EXISTS player_note_revisions_owner_select ON public.player_note_revisions;
CREATE POLICY player_note_revisions_owner_select ON public.player_note_revisions
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- ── 2. Removals ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.player_note_removals (
  user_id uuid NOT NULL,
  target_user_id uuid NOT NULL,
  removed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, target_user_id)
);

COMMENT ON TABLE public.player_note_removals IS
  'Ids only: the owner''s note on this opponent was just removed. Written and cleared only by the trigger on player_notes, broadcast to the owner''s other devices, pruned after one day. Owner-only SELECT; no client writes.';

CREATE INDEX IF NOT EXISTS player_note_removals_removed_at_idx
  ON public.player_note_removals (removed_at);

ALTER TABLE public.player_note_removals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_note_removals FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.player_note_removals TO authenticated;

DROP POLICY IF EXISTS player_note_removals_owner_select ON public.player_note_removals;
CREATE POLICY player_note_removals_owner_select ON public.player_note_removals
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- ── 3. kind ─────────────────────────────────────────────────────────────────

ALTER TABLE public.player_notes
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'live';

COMMENT ON COLUMN public.player_notes.kind IS
  'Derived, never chosen: ''online'' when target_user_id is not null, else ''live''. Set by trigger player_notes_kind_is_derived on every insert and update; a value sent by a client is overwritten.';

CREATE OR REPLACE FUNCTION public.fn_player_notes_kind_is_derived()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $fn$
BEGIN
  NEW.kind := CASE WHEN NEW.target_user_id IS NOT NULL THEN 'online' ELSE 'live' END;
  RETURN NEW;
END;
$fn$;

REVOKE ALL ON FUNCTION public.fn_player_notes_kind_is_derived() FROM PUBLIC, anon, authenticated;

-- The existing rows, before either trigger exists: nothing else fires on this.
UPDATE public.player_notes
   SET kind = 'online'
 WHERE target_user_id IS NOT NULL
   AND kind IS DISTINCT FROM 'online';

ALTER TABLE public.player_notes
  DROP CONSTRAINT IF EXISTS player_notes_kind_matches_target;
ALTER TABLE public.player_notes
  ADD CONSTRAINT player_notes_kind_matches_target
  CHECK (kind = CASE WHEN target_user_id IS NOT NULL THEN 'online' ELSE 'live' END) NOT VALID;
ALTER TABLE public.player_notes
  VALIDATE CONSTRAINT player_notes_kind_matches_target;

DROP TRIGGER IF EXISTS player_notes_kind_is_derived ON public.player_notes;
CREATE TRIGGER player_notes_kind_is_derived
  BEFORE INSERT OR UPDATE ON public.player_notes
  FOR EACH ROW EXECUTE FUNCTION public.fn_player_notes_kind_is_derived();

-- ── 4. The trigger that writes history and removals ─────────────────────────

CREATE OR REPLACE FUNCTION public.fn_player_notes_history_and_removals()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_ended boolean := false;   -- the online note on OLD.target_user_id is gone
  v_began boolean := false;   -- an online note on NEW.target_user_id now exists where none did
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_ended := OLD.target_user_id IS NOT NULL;
  ELSIF TG_OP = 'INSERT' THEN
    v_began := NEW.target_user_id IS NOT NULL;
  ELSE
    IF NEW.target_user_id IS DISTINCT FROM OLD.target_user_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      v_ended := OLD.target_user_id IS NOT NULL;
      v_began := NEW.target_user_id IS NOT NULL;
    END IF;
  END IF;

  IF v_ended THEN
    -- A removed note's text does not linger.
    DELETE FROM public.player_note_revisions WHERE note_id = OLD.id;

    IF EXISTS (SELECT 1 FROM auth.users u WHERE u.id = OLD.user_id) THEN
      INSERT INTO public.player_note_removals AS r (user_id, target_user_id, removed_at)
      VALUES (OLD.user_id, OLD.target_user_id, clock_timestamp())
      ON CONFLICT (user_id, target_user_id) DO UPDATE SET removed_at = EXCLUDED.removed_at;

      -- Bounded without a scheduled job: a removal matters only while it is
      -- being broadcast. Rows another transaction holds are left for next time.
      DELETE FROM public.player_note_removals d
       WHERE (d.user_id, d.target_user_id) IN (
               SELECT s.user_id, s.target_user_id
                 FROM public.player_note_removals s
                WHERE s.removed_at < clock_timestamp() - interval '1 day'
                ORDER BY s.removed_at
                LIMIT 200
                  FOR UPDATE SKIP LOCKED);
    ELSE
      -- The owner's account is being deleted: nobody is left to tell.
      DELETE FROM public.player_note_removals WHERE user_id = OLD.user_id;
    END IF;
  END IF;

  IF TG_OP <> 'DELETE' AND NEW.target_user_id IS NOT NULL THEN
    IF v_began THEN
      DELETE FROM public.player_note_removals
       WHERE user_id = NEW.user_id AND target_user_id = NEW.target_user_id;
    END IF;

    IF v_began
       OR NEW.notes IS DISTINCT FROM OLD.notes
       OR NEW.tags IS DISTINCT FROM OLD.tags
       OR NEW.color_label IS DISTINCT FROM OLD.color_label THEN
      INSERT INTO public.player_note_revisions
        (note_id, user_id, target_user_id, notes, tags, color_label, saved_at)
      VALUES
        (NEW.id, NEW.user_id, NEW.target_user_id, NEW.notes, NEW.tags, NEW.color_label, clock_timestamp());

      DELETE FROM public.player_note_revisions
       WHERE id IN (
               SELECT v.id
                 FROM public.player_note_revisions v
                WHERE v.note_id = NEW.id
                ORDER BY v.saved_at DESC, v.id DESC
               OFFSET 50);
    END IF;
  END IF;

  RETURN NULL;
END;
$fn$;

REVOKE ALL ON FUNCTION public.fn_player_notes_history_and_removals() FROM PUBLIC, anon, authenticated;

-- Seed: every online note that exists today starts its history with what it
-- says now. Before the trigger exists, and only where no history exists yet.
INSERT INTO public.player_note_revisions
  (note_id, user_id, target_user_id, notes, tags, color_label, saved_at)
SELECT n.id, n.user_id, n.target_user_id, n.notes, n.tags, n.color_label,
       COALESCE(n.updated_at, n.created_at, now())
  FROM public.player_notes n
 WHERE n.target_user_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM public.player_note_revisions r WHERE r.note_id = n.id);

DROP TRIGGER IF EXISTS player_notes_history_and_removals ON public.player_notes;
CREATE TRIGGER player_notes_history_and_removals
  AFTER INSERT OR UPDATE OR DELETE ON public.player_notes
  FOR EACH ROW EXECUTE FUNCTION public.fn_player_notes_history_and_removals();

-- ── 5. Removals reach the owner's other devices ─────────────────────────────

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'player_note_removals'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.player_note_removals;
  END IF;
END $$;

-- ── 6. The redundant partial unique index ───────────────────────────────────

DROP INDEX IF EXISTS public.idx_player_notes_online_unique;

COMMIT;
