-- @live-proof: Verified all 13 Commander export types against pages/api/exports/index.js EXPORT_ORDER_COLUMNS and two-phase CHECK validation.
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.commander_export_jobs
  DROP CONSTRAINT IF EXISTS commander_export_jobs_export_type_check;
ALTER TABLE public.commander_export_jobs
  ADD CONSTRAINT commander_export_jobs_export_type_check CHECK (export_type = ANY (ARRAY[
    'players', 'sessions', 'waitlist', 'tournaments', 'analytics', 'promotions',
    'comps', 'audit_logs', 'full_backup',
    'cashier_ledger', 'member_roster', 'waitlist_history', 'tax_w2g'
  ]::text[])) NOT VALID;
ALTER TABLE public.commander_export_jobs
  VALIDATE CONSTRAINT commander_export_jobs_export_type_check;

COMMIT;
