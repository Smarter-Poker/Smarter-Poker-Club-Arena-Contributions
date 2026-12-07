-- 20261206204503_horse_option_register_mathcore_deterministic.sql
-- @live-proof: (SELECT count(*) FROM public.ca_horse_option_whitelist WHERE option = 'horseCoreEvIsDeterministic') = 1
--
-- HORSE OPTION SWITCH: 1 OPTION REGISTERED
--
-- Generated from the engine registry (server/src/engine/HorseOptionSwitch.ts, derived from HORSE_DATA_LEDGER).
-- The database whitelist is the rows of public.ca_horse_option_whitelist
-- (20261125234502_a_horse_option_registers_itself.sql); this file adds the row the registry has and the whitelist
-- lacks. everyUpgradeHasALiveSwitch.law.test.ts requires the whitelist of all migrations together to equal
-- OPTION_SWITCH_REGISTRY.
--
-- WHAT IT DOES: one fn_ca_horse_option_register call for horseCoreEvIsDeterministic (default OFF, shadow cap).
-- Adds no table, column, function or switch row and switches nothing; running it twice leaves the same state.
-- Registering an option ENABLES NOTHING: no switch row is the release default.
--
-- COST: one primary-key write on the whitelist table; SHARE ROW EXCLUSIVE on the switch table. No DDL.
BEGIN;

-- One attempt, no retry.
SET LOCAL lock_timeout = '3s';

SELECT public.fn_ca_horse_option_register('horseCoreEvIsDeterministic', 'plain', false, 'shadow', '20261206204503_horse_option_register_mathcore_deterministic');

COMMIT;
