-- 20261205234135_player_hud_funnel_events.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- The Smarter HUD conversion funnel (lane 3, 2026-12-05). Before the HUD rollout
-- widens past the beta list, the owner needs to know whether the free trial turns
-- into VIP. The steps are recorded by the table client, once each, as the player
-- reaches them:
--
--   trial_started        the first table packet answered with access 'trial'
--   first_sheet_opened   the first player sheet opened (trial or VIP)
--   trial_completed      the trial ran out (100 hands: 0 hands left, or trial -> locked)
--   vip_access_seen      the first table packet answered with access 'vip'
--   vip_sheet_open       a VIP opened a player sheet (at most one row per table per hand)
--
-- "VIP purchased after trial" is not recorded by the client, which never sees a
-- purchase: the read-only summary in docs/player-hud/MEASUREMENT.md derives it
-- from vip_subscriptions / vip_lifetime_purchases / vip_access_seen after the
-- account's trial_started row.
--
-- WHY A TABLE OF ITS OWN. vip_feature_usage_monthly (the existing VIP meter) holds
-- one count per account, feature and month: it cannot say when a step happened,
-- or that a sheet was opened, and its writer accepts only the engine's two HUD
-- features. No existing analytics table records account-level product steps.
--
-- DEDUPLICATION is the table's own: UNIQUE (user_id, dedupe_key). The four
-- one-time steps use the event name as the key, so one "trial started" per
-- account however many devices, tabs or retries; vip_sheet_open uses
-- 'vip_sheet_open:<table>:<hand>'. A repeat insert is a 23505 the client treats
-- as already recorded. Nothing ever updates or deletes a row (append-only), and
-- no cron, sweep or repair job reads or writes this table.
--
-- ACCESS. Row level security on. One policy: a signed-in player may INSERT a row
-- for himself only, with a known event. No SELECT, UPDATE or DELETE for anon or
-- authenticated. The summary is run read-only by staff through a workflow
-- identity. No foreign key to any table (CLAUDE.md section 2 rule 7): an orphan
-- analytics row is harmless.
--
-- Nothing here says what kind of player a row belongs to; every account's steps
-- are recorded the same way (CLAUDE.md 10.5). New table only: no lock on any live
-- table, no money row.
--
-- @live-proof: to_regclass('public.player_hud_funnel_events') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'player_hud_funnel_events' AND policyname = 'player_hud_funnel_events_insert_own')

BEGIN;

SET LOCAL lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS public.player_hud_funnel_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL DEFAULT auth.uid(),
  event text NOT NULL,
  dedupe_key text NOT NULL,
  access text,
  table_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT player_hud_funnel_events_event_known CHECK (
    event IN ('trial_started', 'first_sheet_opened', 'trial_completed', 'vip_access_seen', 'vip_sheet_open')
  ),
  CONSTRAINT player_hud_funnel_events_access_known CHECK (access IS NULL OR access IN ('vip', 'trial')),
  CONSTRAINT player_hud_funnel_events_key_shape CHECK (
    length(dedupe_key) <= 120
    AND (event = 'vip_sheet_open' OR dedupe_key = event)
    AND (event <> 'vip_sheet_open' OR dedupe_key LIKE 'vip_sheet_open:%')
  ),
  CONSTRAINT player_hud_funnel_events_once UNIQUE (user_id, dedupe_key)
);

COMMENT ON TABLE public.player_hud_funnel_events IS
  'Smarter HUD conversion funnel steps, one row per account per one-time step (append-only, insert-own-only). Summary: docs/player-hud/MEASUREMENT.md.';

-- The summary reads by event and time.
CREATE INDEX IF NOT EXISTS player_hud_funnel_events_event_time
  ON public.player_hud_funnel_events (event, occurred_at);

ALTER TABLE public.player_hud_funnel_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_funnel_events FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT (user_id, event, dedupe_key, access, table_id) ON public.player_hud_funnel_events TO authenticated;
GRANT SELECT ON public.player_hud_funnel_events TO service_role;

DROP POLICY IF EXISTS player_hud_funnel_events_insert_own ON public.player_hud_funnel_events;
CREATE POLICY player_hud_funnel_events_insert_own
  ON public.player_hud_funnel_events
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid());

COMMIT;
