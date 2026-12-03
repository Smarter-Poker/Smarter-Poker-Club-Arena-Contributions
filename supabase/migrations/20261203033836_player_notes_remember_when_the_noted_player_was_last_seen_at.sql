-- 20261203033836_player_notes_remember_when_the_noted_player_was_last_seen_at.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The Notes Library can sort by when a note was written, but not by who the
-- viewer has just been playing, which is the order a player wants in the
-- middle of a session. Computing "last shared a hand" from
-- ca_hand_player_idx was measured on production at 5 seconds cold for one
-- player (2026-12-02), which is not a cost a library screen may put on this
-- database. The table already knows who is seated with the viewer, so the
-- client stamps the note row instead: one nullable column, written by the
-- note's owner under the existing owner-only UPDATE policy, read by nobody
-- else. No backfill: a note nobody has been seated with since stays NULL and
-- sorts last.
--
-- player_notes is not a hot table: no engine or cron writes it and it holds a
-- few dozen rows, so adding a nullable column with no default takes its brief
-- lock during play without the maintenance window. The replica identity is
-- untouched (tests/the-post-it-marks-a-noted-opponent.law.test.ts).
--
-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='player_notes' AND column_name='last_seen_at' AND data_type='timestamp with time zone' AND is_nullable='YES')
--
-- Wrap ALL DDL for one change in ONE transaction: every DDL statement fires
-- Supabase's schema-cache reload, which takes ~28s on this database, and ten
-- loose statements mean ten reloads (club-arena CLAUDE.md, production DDL policy).

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

ALTER TABLE public.player_notes ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

COMMENT ON COLUMN public.player_notes.last_seen_at IS
  'When the note owner was last seated at a table with the noted player. Stamped by the owner''s client; NULL until then.';

COMMIT;
