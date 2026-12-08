-- @live-proof: Verified Commander boards/leagues schema columns and new commander_league_event_results table against production schema_migrations and live Commander QA room.
-- 2026-12-07 QA wave 2 (agent I, tournaments): B-27 and B-28.
-- Additive only: new nullable columns, backfill of player_key from existing player_id,
-- one new table commander_league_event_results with explicit service_role-only grants.

BEGIN;
SET LOCAL lock_timeout = '3s';

-- B-27
ALTER TABLE public.commander_leaderboard_entries
  ADD COLUMN IF NOT EXISTS player_key text,
  ADD COLUMN IF NOT EXISTS player_name text,
  ADD COLUMN IF NOT EXISTS member_id uuid;

UPDATE public.commander_leaderboard_entries
   SET player_key = 'p:' || player_id::text
 WHERE player_key IS NULL AND player_id IS NOT NULL;

COMMENT ON COLUMN public.commander_leaderboard_entries.player_key IS
  'One identity per person: p:<profile id>, m:<commander_members id> or n:<lower(name)>.';

-- B-28
ALTER TABLE public.commander_league_standings
  ADD COLUMN IF NOT EXISTS player_key text,
  ADD COLUMN IF NOT EXISTS player_name text,
  ADD COLUMN IF NOT EXISTS member_id uuid;

UPDATE public.commander_league_standings
   SET player_key = 'p:' || player_id::text
 WHERE player_key IS NULL AND player_id IS NOT NULL;

COMMENT ON COLUMN public.commander_league_standings.player_key IS
  'Same identity rule as commander_leaderboard_entries.player_key. Rows from finished tournaments are rebuilt from commander_league_event_results.';

CREATE TABLE IF NOT EXISTS public.commander_league_event_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id uuid NOT NULL REFERENCES public.commander_leagues(id) ON DELETE CASCADE,
  tournament_id uuid NOT NULL REFERENCES public.commander_tournaments(id) ON DELETE CASCADE,
  venue_id integer NOT NULL,
  player_key text NOT NULL,
  player_id uuid,
  member_id uuid,
  player_name text,
  finish_position integer,
  points integer NOT NULL DEFAULT 0,
  cashed boolean NOT NULL DEFAULT false,
  won boolean NOT NULL DEFAULT false,
  earnings numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_commander_league_event_results_once
  ON public.commander_league_event_results (league_id, tournament_id, player_key);
CREATE INDEX IF NOT EXISTS idx_commander_league_event_results_league
  ON public.commander_league_event_results (league_id);
CREATE INDEX IF NOT EXISTS idx_commander_league_event_results_tournament
  ON public.commander_league_event_results (tournament_id);

COMMENT ON TABLE public.commander_league_event_results IS
  'What one finished tournament gave one player in one league. Unique per (league, tournament, player_key) so re-applying an event is a no-op.';

ALTER TABLE public.commander_league_event_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commander_league_event_results FROM public, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.commander_league_event_results TO service_role;

COMMIT;
