-- 20261206204502_horse_option_register_nlh_tourn_burls_parity.sql
-- @live-proof: (SELECT count(*) FROM public.ca_horse_option_whitelist WHERE option IN ('holdemTournamentPostflopParityIsPriced', 'holdemTournamentShortStackAndBountyIsPriced', 'holdemTournamentIcmCacheIsTableShared', 'holdemTournamentAggressionIsPriced')) = 4
--
-- HORSE OPTION SWITCH: 4 OPTIONS REGISTERED (ALL DEFAULT OFF AT SHADOW CAP)
--
-- Registers the NLH tournament Burls & Wave-2 parity options, the MTT ICM cache Step 2 + Step 3
-- table-shared cache option, and the league-verified holdemTournamentAggressionIsPriced option in
-- public.ca_horse_option_whitelist at shadow cap, release default OFF.
--
-- WHAT IT DOES: one fn_ca_horse_option_register call per option. Adds no DDL, switches nothing,
-- and enables nothing (no switch row is the release default). Idempotent and order-independent.
BEGIN;

-- One attempt, no retry.
SET LOCAL lock_timeout = '3s';

SELECT public.fn_ca_horse_option_register('holdemTournamentPostflopParityIsPriced', 'plain', false, 'shadow', '20261206204502_horse_option_register_nlh_tourn_burls_parity');
SELECT public.fn_ca_horse_option_register('holdemTournamentShortStackAndBountyIsPriced', 'plain', false, 'shadow', '20261206204502_horse_option_register_nlh_tourn_burls_parity');
SELECT public.fn_ca_horse_option_register('holdemTournamentIcmCacheIsTableShared', 'plain', false, 'shadow', '20261206204502_horse_option_register_nlh_tourn_burls_parity');
SELECT public.fn_ca_horse_option_register('holdemTournamentAggressionIsPriced', 'plain', false, 'shadow', '20261206204502_horse_option_register_nlh_tourn_burls_parity');

COMMIT;
