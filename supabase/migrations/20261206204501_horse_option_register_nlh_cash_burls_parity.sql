-- 20261206204501_horse_option_register_nlh_cash_burls_parity.sql
-- @live-proof: (SELECT count(*) FROM public.ca_horse_option_whitelist WHERE option IN ('holdemFacingBetIsTwoSidedAndRecencyPriced', 'holdemCashAdaptationParityIsPriced')) = 2
--
-- HORSE OPTION SWITCH: 2 OPTIONS REGISTERED
--
-- Generated from the engine registry (server/src/engine/HorseOptionSwitch.ts, derived from HORSE_DATA_LEDGER).
-- The database whitelist is the rows of public.ca_horse_option_whitelist (20261125234502_a_horse_option_registers_itself.sql);
-- this file adds the rows the registry has and the whitelist lacks. everyUpgradeHasALiveSwitch.law.test.ts requires
-- the whitelist of all migrations together to equal OPTION_SWITCH_REGISTRY.
--
-- WHAT IT DOES: one fn_ca_horse_option_register call per option at shadow cap, default OFF (plain, false, shadow).
-- Registering an option ENABLES NOTHING: no switch row is the release default.
--
-- COST: one primary-key write per option on the whitelist table; each call takes SHARE ROW EXCLUSIVE on the switch
-- table (one row per switched option, read once per 30 seconds; reads are not blocked). No DDL.
BEGIN;

-- One attempt, no retry.
SET LOCAL lock_timeout = '3s';

SELECT public.fn_ca_horse_option_register('holdemFacingBetIsTwoSidedAndRecencyPriced', 'plain', false, 'shadow', '20261206204501_horse_option_register_nlh_cash_burls_parity');
SELECT public.fn_ca_horse_option_register('holdemCashAdaptationParityIsPriced', 'plain', false, 'shadow', '20261206204501_horse_option_register_nlh_cash_burls_parity');

COMMIT;
