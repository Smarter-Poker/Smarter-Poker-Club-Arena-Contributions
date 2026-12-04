-- @install-window: daily-maintenance
-- @locks: public.profiles
-- @live-proof: to_regclass('public.accounting_receipt_corrections') IS NOT NULL AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.accounting_receipt_corrections'::regclass AND tgname='accounting_receipt_correction_immutable' AND tgenabled='O') AND NOT has_table_privilege('service_role','public.accounting_receipt_corrections','INSERT,UPDATE,DELETE,TRUNCATE') AND EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.accounting_receipt_corrections'::regclass AND confrelid='public.profiles'::regclass AND contype='f')
-- The profile FK protects the identity on every correction. Adding it takes a
-- writer-conflicting lock on profiles. The daily frozen installer owns this DDL.
-- No historic invoices, payments or chip movements are written.
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';
CREATE TABLE public.accounting_receipt_corrections (
 operation_id uuid PRIMARY KEY,
 invoice_id uuid NOT NULL REFERENCES public.settlement_invoices(id),
 receipt_id uuid NOT NULL,
 actor_id uuid NOT NULL REFERENCES public.profiles(id),
 previous_amount numeric(18,2) NOT NULL CHECK(previous_amount >= 0 AND previous_amount < 'Infinity'::numeric),
 corrected_amount numeric(18,2) NOT NULL CHECK(corrected_amount >= 0 AND corrected_amount < 'Infinity'::numeric AND corrected_amount <> previous_amount),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 256),
 corrected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 revision bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 result jsonb NOT NULL
);
CREATE INDEX accounting_receipt_corrections_invoice_receipt ON public.accounting_receipt_corrections(invoice_id,receipt_id,revision);
CREATE INDEX accounting_receipt_corrections_actor ON public.accounting_receipt_corrections(actor_id);
ALTER TABLE public.accounting_receipt_corrections ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_correction_read ON public.accounting_receipt_corrections FOR SELECT TO service_role USING(true);
REVOKE ALL ON public.accounting_receipt_corrections FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.accounting_receipt_corrections TO service_role;
CREATE TRIGGER accounting_receipt_correction_immutable BEFORE UPDATE OR DELETE ON public.accounting_receipt_corrections
 FOR EACH ROW EXECUTE FUNCTION public.fn_accounting_received_payment_immutable();
COMMIT;
