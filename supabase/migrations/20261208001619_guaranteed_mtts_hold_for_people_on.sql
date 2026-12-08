-- 20261208001619_guaranteed_mtts_hold_for_people_on.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Owner cost programme, December 7, 2026 (Dan: "YOU OWN THIS CODE BASE AND ANY
-- AND ALL CHOICES AND DECISIONS INSIDE OF IT"). PR #12887 built value 2 of the
-- engine runtime setting tournamentSupply.guaranteedMttWaitsForHuman and shipped
-- it compiled OFF (0). This publishes 2.
--
-- Value 2: an ordinary paid GUARANTEED MTT that reaches its advertised start with
-- only horses entered is neither dealt nor cancelled. It stays open to enter for
-- exactly as long as its late registration would have been open had it started
-- on time. The moment a person enters, it starts fresh at level 1 with full
-- stacks and normal late registration, rebuys and add-on from the real start;
-- the guarantee is covered by the existing overlay logic. If that period closes
-- with no person, one atomic_cancel_tournament refunds every entry in full,
-- horses exactly as people (CLAUDE.md 10.5). Exempt and unchanged: free-entry
-- events, Nightly 20K, 40 Chip Freezeouts, "Sunday" events, pinned events,
-- satellites, Spins, Sit & Gos, events with no guarantee, multi-day events, and
-- any event someone holds a satellite seat or ticket for. Anything the engine
-- cannot read starts the event as today. Details and proofs:
-- docs/changelog/2026-12-07-a-guaranteed-mtt-nobody-entered-is-held-through-late-registration.md
--
-- WHY 2 AND NOT 1: value 1 cancels at the start. Measured over 21 days, 44 of
-- the 54 in-scope events a person played were first entered AFTER the start by
-- late registration. Under value 2 none of those 44 is lost (tightest margin
-- 3.6 minutes, median entry 34.7 minutes after the start); each would instead
-- start fresh at level 1. Expected saving about 14,400 horse-only hands a day
-- (7-day production read, PR #12887).
--
-- ORDER: this file merges only after the engine release that registers value 2
-- of this key (PR #12887, merge e6b82890) is SEALED and serving. An engine that
-- does not register the value refuses the WHOLE settings version and keeps its
-- last good version, so publishing early would leave the platform on stale
-- settings, not break it. The guard below also refuses unless the hold's table
-- (public.tournament_demand_holds, installed 2026-12-07 16:10 Chicago) exists.
--
-- Every existing key of the active version is carried unchanged; only
-- tournamentSupply.guaranteedMttWaitsForHuman is added or set. No DDL, no lock
-- on a live table, no money row.
-- To turn it off: publish the active settings with the key at 0 (or 1), or roll
-- back to the version this replaces (fn_ca_engine_runtime_settings_rollback; its
-- number is in the publish result). docs/COST-PROGRAMME-UNDO.md has the row.
--
-- @live-proof: EXISTS(SELECT 1 FROM public.ca_engine_runtime_settings_active a JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version WHERE a.singleton AND (v.settings ->> 'tournamentSupply.guaranteedMttWaitsForHuman')::numeric = 2)
-- @rehearsal-schema-only-exempt: reads the live active engine settings version; a schema-only restore holds no active version row, so the publish there has nothing to carry and the guard on the hold table and the active row refuses by design.

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- The publisher's own lock first, so the active version read below is the one
-- this publish replaces.
SELECT pg_advisory_xact_lock(hashtext('ca_engine_runtime_settings_publish'));

DO $probe$
DECLARE
  v_before jsonb;
  v_result jsonb;
  v_after jsonb;
BEGIN
  IF to_regclass('public.tournament_demand_holds') IS NULL THEN
    RAISE EXCEPTION 'public.tournament_demand_holds is missing; the hold cannot be recorded, so value 2 is refused';
  END IF;

  SELECT v.settings INTO v_before
    FROM public.ca_engine_runtime_settings_active a
    JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version
   WHERE a.singleton;

  IF v_before IS NULL THEN
    RAISE EXCEPTION 'no active engine runtime settings version to carry; refusing to publish a partial version';
  END IF;

  v_result := public.fn_ca_engine_runtime_settings_publish(
    v_before || jsonb_build_object('tournamentSupply.guaranteedMttWaitsForHuman', 2),
    'Guaranteed MTTs nobody entered are held through late registration, not dealt (value 2, PR #12887)',
    'migration 20261208001619'
  );

  SELECT v.settings INTO v_after
    FROM public.ca_engine_runtime_settings_active a
    JOIN public.ca_engine_runtime_settings_versions v ON v.version = a.version
   WHERE a.singleton;

  IF (v_after ->> 'tournamentSupply.guaranteedMttWaitsForHuman')::numeric IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'the active version does not carry tournamentSupply.guaranteedMttWaitsForHuman 2: %', v_after;
  END IF;
  IF (v_after - 'tournamentSupply.guaranteedMttWaitsForHuman')
     IS DISTINCT FROM (v_before - 'tournamentSupply.guaranteedMttWaitsForHuman') THEN
    RAISE EXCEPTION 'an existing setting changed: before %, after %', v_before, v_after;
  END IF;

  RAISE NOTICE 'published %', v_result;
END
$probe$;

COMMIT;
