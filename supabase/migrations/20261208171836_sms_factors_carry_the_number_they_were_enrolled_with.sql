-- 20261208171836_sms_factors_carry_the_number_they_were_enrolled_with.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- SMS FACTORS CARRY THE NUMBER THEY WERE ENROLLED WITH (2026-12-08).
-- Security review finding F2.3 (accounts lane), data half.
--
-- The World Hub server now stores the enrolled number on the factor itself,
-- user_mfa_factors.secret = 'sms:+1XXXXXXXXXX', and sends codes only there.
-- A factor enrolled before that holds the bare word 'sms'. This binds each
-- such ENABLED factor to the number its account has verified today, when that
-- number is a verified +1 number in E.164 form. A factor whose account has no
-- such number is left as it is: the server refuses to text it and the account
-- uses a backup code.
--
-- MEASURED ON PRODUCTION 2026-12-08 (counts only, no row read): the table holds
-- 1 factor; 0 are enabled with secret = 'sms'. So this writes 0 rows today. It
-- is kept because the server release that writes the new form is not live yet:
-- MERGE THIS AFTER THAT RELEASE, or a factor enrolled in between keeps 'sms'.
--
-- One statement on a table no live path holds; no schema change, so no
-- schema-cache reload. periodic-work: none added.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.user_mfa_factors f JOIN public.profiles p ON p.id = f.user_id WHERE f.enabled IS TRUE AND f.secret = 'sms' AND p.phone_verified IS TRUE AND p.phone ~ '^\+1[0-9]{10}$')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $backfill$
DECLARE
  v_expected bigint;
  v_written bigint;
  v_left bigint;
BEGIN
  SELECT count(*) INTO v_expected
    FROM public.user_mfa_factors f
    JOIN public.profiles p ON p.id = f.user_id
   WHERE f.enabled IS TRUE
     AND f.secret = 'sms'
     AND p.phone_verified IS TRUE
     AND p.phone ~ '^\+1[0-9]{10}$';

  -- A bound this small table cannot honestly exceed. More than this means the
  -- table is not what was measured, and nothing is written.
  IF v_expected > 5000 THEN
    RAISE EXCEPTION 'SMS_FACTOR_BACKFILL_UNEXPECTED_SIZE: % factors qualify, expected a handful', v_expected;
  END IF;

  UPDATE public.user_mfa_factors f
     SET secret = 'sms:' || p.phone
    FROM public.profiles p
   WHERE p.id = f.user_id
     AND f.enabled IS TRUE
     AND f.secret = 'sms'
     AND p.phone_verified IS TRUE
     AND p.phone ~ '^\+1[0-9]{10}$';
  GET DIAGNOSTICS v_written = ROW_COUNT;

  IF v_written <> v_expected THEN
    RAISE EXCEPTION 'SMS_FACTOR_BACKFILL_COUNT_MISMATCH: wrote % rows, counted %', v_written, v_expected;
  END IF;

  SELECT count(*) INTO v_left
    FROM public.user_mfa_factors f
    JOIN public.profiles p ON p.id = f.user_id
   WHERE f.enabled IS TRUE
     AND f.secret = 'sms'
     AND p.phone_verified IS TRUE
     AND p.phone ~ '^\+1[0-9]{10}$';
  IF v_left <> 0 THEN
    RAISE EXCEPTION 'SMS_FACTOR_BACKFILL_INCOMPLETE: % qualifying factors still hold the bare form', v_left;
  END IF;

  RAISE NOTICE 'sms factor backfill: % factor(s) bound to their verified number', v_written;
END
$backfill$;

COMMIT;
