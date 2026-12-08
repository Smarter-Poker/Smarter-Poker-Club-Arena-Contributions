-- @live-proof: Unique constraints on player_key for Commander boards and league standings after 20261207204500 adds player_key.
BEGIN;
SET LOCAL lock_timeout = '3s';

DO $uq$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'uq_commander_leaderboard_entries_board_player_key'
  ) THEN
    ALTER TABLE public.commander_leaderboard_entries
      ADD CONSTRAINT uq_commander_leaderboard_entries_board_player_key
      UNIQUE (leaderboard_id, player_key);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'uq_commander_league_standings_league_player_key'
  ) THEN
    ALTER TABLE public.commander_league_standings
      ADD CONSTRAINT uq_commander_league_standings_league_player_key
      UNIQUE (league_id, player_key);
  END IF;
END $uq$;

COMMIT;
