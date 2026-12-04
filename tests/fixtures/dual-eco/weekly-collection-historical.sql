-- Create an original undelivered document with the exact previous issuer.
SELECT fn_union_eco_record('fade0000-0000-0000-0000-000000000001','2026-11-02 08:00Z','2026-11-09 08:00Z');
INSERT INTO ca_settlements(settlement_type,union_id,state,external_ref,totals) VALUES ('union_rakeback_close','fade0000-0000-0000-0000-000000000001','final','fade0000-0000-0000-0000-000000000001:2026-11-02T08:00:00Z..2026-11-09T08:00:00Z','{}');
SELECT fn_union_issue_weekly_invoices('fade0000-0000-0000-0000-000000000001','2026-11-02 08:00Z','2026-11-09 08:00Z');
CREATE TABLE historical_collection_bytes AS SELECT to_jsonb(i) AS document FROM settlement_invoices i;
