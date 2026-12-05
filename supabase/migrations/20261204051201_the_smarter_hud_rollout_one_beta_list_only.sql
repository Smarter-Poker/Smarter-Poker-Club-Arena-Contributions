-- 20261204051201_the_smarter_hud_rollout_one_beta_list_only.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Owner order, December 3, 2026 (Dan): "LAUNCH THIS, PUSH AND PUBLISH BUT ONLY
-- ACTIVATE FOR ME AT THE MOMENT, I'LL BETA TEST EVERYTHING". The Smarter HUD
-- (#12666) shipped dark: the engine runtime setting playerHud.rollout defaults
-- to 0, and at 0 every HUD route is the same 404 before authentication. This
-- publishes rollout 1, the beta list only: the HUD answers only the accounts in
-- public.player_hud_beta_users, which holds exactly one row, the owner's playing
-- account KingFish (47965354-0e56-43ef-931c-ddaab82af765), seeded by
-- 20261203195942. Every other caller still receives the rollout-0 bytes.
--
-- ORDER (docs/player-hud/OWNER-VERIFICATION.md, section 4): this file merges
-- only after the engine release that registers playerHud.rollout is SEALED and
-- serving. An engine that does not register the key refuses the WHOLE settings
-- version naming it and keeps its last good version, so publishing early would
-- leave the platform on stale settings, not break it, but it would not turn the
-- HUD on either. Before any engine rollback below that release, publish a
-- version without this key first (fn_ca_engine_runtime_settings_rollback).
--
-- Every existing key of the active version is carried unchanged; only
-- playerHud.rollout is added. No DDL, no lock on a live table, no money row.
-- To turn it off: publish the active settings with playerHud.rollout 0, or roll
-- back to the version this replaces (its number is in the publish result).
--
-- @live-proof: EXISTS(SELECT 1 FROM public.ca_engine_runtime_settings_versions WHERE actor = 'migration 20261204051201' AND (settings ->> 'playerHud.rollout')::numeric = 1)
-- @rehearsal-schema-only-exempt: reads the live beta list (exactly KingFish) and the live active engine settings version; a schema-only restore holds neither row, so the owner-only guard refuses there by design and still refuses in production unless KingFish is the only beta member.

BEGIN;

SET LOCAL lock_timeout = '2s';

-- The publisher's own lock first, so the active version read below is the one
-- this publish replaces.
SELECT pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'));

DO $probe$
DECLARE
  v_before jsonb;
  v_result jsonb;
  v_after jsonb;
  v_beta int;
BEGIN
  SELECT count(*) INTO v_beta FROM public.player_hud_beta_users;
  IF v_beta <> 1 OR NOT EXISTS (
    SELECT 1 FROM public.player_hud_beta_users
     WHERE user_id = '47965354-0e56-43ef-931c-ddaab82af765'::uuid
  ) THEN
    RAISE EXCEPTION 'the beta list must hold exactly the owner (KingFish) before rollout 1; it holds % rows', v_beta;
  END IF;

  SELECT v.settings INTO v_before
    FROM public.ca_engine_runtime_settings_active a
    JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version
   WHERE a.singleton;

  v_result := public.fn_ca_engine_runtime_settings_publish(
    coalesce(v_before, '{}'::jsonb) || jsonb_build_object('playerHud.rollout', 1),
    'The Smarter HUD: rollout 1, beta list only (owner KingFish), for owner verification',
    'migration 20261204051201'
  );

  SELECT v.settings INTO v_after
    FROM public.ca_engine_runtime_settings_active a
    JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version
   WHERE a.singleton;

  IF (v_after ->> 'playerHud.rollout')::numeric IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'the active version does not carry playerHud.rollout 1: %', v_after;
  END IF;
  IF (v_after - 'playerHud.rollout') IS DISTINCT FROM (coalesce(v_before, '{}'::jsonb) - 'playerHud.rollout') THEN
    RAISE EXCEPTION 'an existing setting changed: before %, after %', v_before, v_after;
  END IF;

  RAISE NOTICE 'published %', v_result;
END
$probe$;

COMMIT;
