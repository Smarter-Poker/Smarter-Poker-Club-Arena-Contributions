-- @live-proof: 2026-12-09 01:39 CST, tournament 8353cc2f-f2dc-469b-8b3c-94234b60a2dd.
-- The third-place remainder and notice data recorded 17.20 chips. Both the
-- bell title and body said 17 Chips. The phone outbox copies those strings.
-- periodic-work: none added.
BEGIN;
SET LOCAL lock_timeout = '1s';

CREATE OR REPLACE FUNCTION smarter_private.satellite_award_amount_text(p_amount numeric, p_is_diamond boolean)
RETURNS text LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $format$
  SELECT to_char(p_amount, CASE
    WHEN p_is_diamond OR p_amount = trunc(p_amount) THEN 'FM99,999,999,999,990'
    ELSE 'FM99,999,999,999,990.00'
  END)
$format$;
REVOKE ALL ON FUNCTION smarter_private.satellite_award_amount_text(numeric,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.satellite_award_amount_text(numeric,boolean) TO postgres;

-- Patch the recorded definitions in place. Their existing grants, ownership
-- and notification policies survive. The preceding Messenger migration owns
-- the private writer. A missing dependency or a changed anchor stops install.
DO $patch$
DECLARE
  bell text := pg_get_functiondef('public.trg_ca_notify_tournament_cash()'::regprocedure);
  messenger text := pg_get_functiondef('smarter_private.deliver_satellite_award_message(smarter_private.satellite_award_messages)'::regprocedure);
  branch text := '    ELSIF NEW.kind = ''satellite_remainder'' THEN';
  assignment text := '      v_amount_text := smarter_private.satellite_award_amount_text(NEW.amount_paid, v_diamond);';
  old_amount text := 'trim_scale(job.amount)';
  new_amount text := 'smarter_private.satellite_award_amount_text(job.amount, award_asset = ''Diamonds'')';
BEGIN
  IF position(assignment IN bell) = 0 THEN
    IF length(bell) - length(replace(bell, branch, '')) <> length(branch) THEN
      RAISE EXCEPTION 'Expected one satellite remainder branch in the cash notification';
    END IF;
    EXECUTE replace(bell, branch, branch || E'\n' || assignment);
  END IF;
  IF position(new_amount IN messenger) = 0 THEN
    IF length(messenger) - length(replace(messenger, old_amount, '')) <> 2 * length(old_amount) THEN
      RAISE EXCEPTION 'Expected both Messenger amount labels in the private satellite writer';
    END IF;
    EXECUTE replace(messenger, old_amount, new_amount);
  END IF;
END $patch$;

-- @probe-for: smarter_private.satellite_award_amount_text
DO $probe$
BEGIN
  IF smarter_private.satellite_award_amount_text(17.20, false) IS DISTINCT FROM '17.20'
      OR smarter_private.satellite_award_amount_text(1234.50, false) IS DISTINCT FROM '1,234.50'
      OR smarter_private.satellite_award_amount_text(1234, true) IS DISTINCT FROM '1,234' THEN
    RAISE EXCEPTION 'Satellite receipt formatting failed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.trg_ca_notify_tournament_cash trigger exercised with its real phone mirror in the disposable rehearsal.
-- @probe-exempt: smarter_private.deliver_satellite_award_message effectful Messenger writer exercised through its protected dispatcher in the disposable rehearsal.
COMMIT;
