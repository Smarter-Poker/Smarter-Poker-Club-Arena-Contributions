# Smarter HUD: Whole-Club, Tournament, Schedule & Lineage Switches SQL (`20261206004054`, 2026-12-06)

## Summary

Installs `supabase/migrations/20261206004054_player_hud_club_and_tournament_switches.sql` (split from the non-migration engine/client package on `#12747` so non-migration work merges outside the nightly schema window):

1. **Club Staff & Creator Authorization (`fn_player_hud_set_table_switch`, `fn_player_hud_get_table_switch`):**
   - Authorizes `coalesce(public.fn_club_is_staff(v_club, v_uid), false) OR coalesce(public.fn_can_create_games(v_club, v_uid), false)` when `p_key` resolves to `public.clubs.id`, enabling club owners, co-owners, and admins of both standalone and union-affiliated clubs to govern their own club's Smarter HUD switch.
   - Resolves `p_key` across `public.clubs.id`, `public.tournaments.id`, `public.tournament_schedules.id`, `public.cash_games.id`, and `public.tables.id` (`coalesce(t.cluster_id, t.tournament_id, p_key)`).
   - Returns `'club_hud_off', coalesce(v_club_off, false)` on `fn_player_hud_get_table_switch` when `v_key IS DISTINCT FROM v_club`.

2. **Full Tournament & Schedule Lineage Resolution (`fn_player_hud_table_switch_read`):**
   - Resolves governing switches across `p_key`, `tables.cluster_id`, `tables.tournament_id`, `tournaments.schedule_id`, `tournaments.restart_source_id`, `tournaments.parent_tournament_id`, `ca_heads_up_rematches.source_tournament_id` (up to 8 bounded lineage hops), and `clubs.id` via `bool_or(s.hud_off)`.
   - Performs a bounded (`LIMIT 500` PK lookup) one-time backfill copying existing tournament table switch rows onto their parent `tournaments.id`.

3. **Law Guard (`PlayerHudFormatVersus.law.test.ts`):**
   - Extends `server/src/services/playerHud/PlayerHudFormatVersus.law.test.ts` to scan and pin both `20261203195942` and `20261206004054` (single transaction, zero foreign keys/indexes/triggers/publications, exact function grants, probes, and lineage checks).
