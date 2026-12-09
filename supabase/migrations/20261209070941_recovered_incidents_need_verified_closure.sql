-- Quiet time clears paging. These producers report symptoms and cannot establish a repair.
-- @live-proof: NOT smarter_private.reliability_close_permitted('alertmanager','{"kind":"closed"}'::jsonb) AND smarter_private.reliability_close_permitted('weekly-payout','{"kind":"closed"}'::jsonb) AND position('smarter_private.reliability_close_permitted(i.source' in pg_get_functiondef('smarter_private.reliability_tick(timestamptz)'::regprocedure)) > 0 AND position('smarter_private.reliability_close_permitted(v_source, v_detail)' in pg_get_functiondef('smarter_private.reliability_transition(uuid,text,text,jsonb)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.reliability_close_permitted(p_source text, p_detail jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path TO pg_catalog
AS $fn$
  SELECT CASE
    WHEN p_source IS NULL THEN false
    WHEN p_source NOT IN ('alertmanager', 'openclaw', 'engine-crash-alarm')
      AND p_source NOT LIKE 'local.%-runtime' THEN true
    ELSE coalesce(
      CASE p_detail->>'kind'
        WHEN 'operator_verified_source_fix' THEN
          p_detail->>'closure_basis' = 'operator_verified_source_fix'
          AND jsonb_typeof(p_detail->'fixing_pr') = 'string' AND nullif(btrim(p_detail->>'fixing_pr'), '') IS NOT NULL
          AND jsonb_typeof(p_detail->'installed_revision') = 'string' AND nullif(btrim(p_detail->>'installed_revision'), '') IS NOT NULL
          AND jsonb_typeof(p_detail->'verification') = 'string' AND nullif(btrim(p_detail->>'verification'), '') IS NOT NULL
        WHEN 'reconciled' THEN
          p_detail->'verified_fixed' = 'true'::jsonb
          AND jsonb_typeof(p_detail->'by') = 'string' AND nullif(btrim(p_detail->>'by'), '') IS NOT NULL
          AND jsonb_typeof(p_detail->'basis') = 'string' AND nullif(btrim(p_detail->>'basis'), '') IS NOT NULL
        ELSE false
      END, false)
  END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.reliability_close_permitted(text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.reliability_close_permitted(text,jsonb) TO service_role;

-- Apply each edit once or abort the whole transaction. Retain the live function's other
-- phases, security mode, timeouts and privileges. No historical record is rewritten.
DO $edit$
DECLARE
  v_targets regprocedure[] := ARRAY[
    'smarter_private.reliability_tick(timestamptz)'::regprocedure,
    'smarter_private.reliability_transition(uuid,text,text,jsonb)'::regprocedure
  ];
  v_source text;
  v_old text;
  v_new text;
  i integer;
BEGIN
  FOR i IN 1..2 LOOP
    v_source := pg_get_functiondef(v_targets[i]);
    IF i = 1 THEN
      v_old := $o$WHERE i.status = 'recovered' AND i.status_changed_at <= v_now - interval '24 hours'$o$;
      v_new := v_old || $n$
         AND smarter_private.reliability_close_permitted(i.source, '{"kind":"closed"}'::jsonb)$n$;
    ELSE
      -- Capture source and status in the same existing row lock. The direct service-role
      -- close and the scheduled close therefore enforce the same producer policy.
      IF cardinality(string_to_array(v_source, '  v_from text;')) <> 2
         OR cardinality(string_to_array(v_source, 'SELECT status INTO v_from FROM smarter_private.reliability_incidents')) <> 2 THEN
        RAISE EXCEPTION 'Unexpected reliability_transition lock or declaration';
      END IF;
      v_source := replace(v_source, '  v_from text;', E'  v_from text;\n  v_source text;');
      v_source := replace(v_source, 'SELECT status INTO v_from FROM smarter_private.reliability_incidents',
        'SELECT status, source INTO v_from, v_source FROM smarter_private.reliability_incidents');
      v_old := $o$  IF NOT EXISTS (SELECT 1 FROM smarter_private.reliability_legal_transitions$o$;
      v_new := $n$  IF p_to_status = 'closed' AND NOT smarter_private.reliability_close_permitted(v_source, v_detail) THEN
    RAISE EXCEPTION 'Explicit verified repair evidence is required to close this incident' USING ERRCODE='22023';
  END IF;
$n$ || v_old;
    END IF;
    IF cardinality(string_to_array(v_source, v_old)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected incident closure definition for %', v_targets[i];
    END IF;
    EXECUTE replace(v_source, v_old, v_new);
  END LOOP;
END
$edit$;

-- @probe-for: smarter_private.reliability_close_permitted
DO $probe$
DECLARE
  s text;
  fixed jsonb := '{"kind":"operator_verified_source_fix","closure_basis":"operator_verified_source_fix","fixing_pr":"PR 1","installed_revision":"r1","verification":"Affected operation reproduced, fixed, remeasured"}';
  reconciled jsonb := '{"kind":"reconciled","verified_fixed":true,"by":"operator","basis":"Installed source and result verified"}';
BEGIN
  FOREACH s IN ARRAY ARRAY['alertmanager','openclaw','engine-crash-alarm','local.pokeratlas-runtime','local.tours-runtime'] LOOP
    IF smarter_private.reliability_close_permitted(s, '{"kind":"closed"}')
      OR smarter_private.reliability_close_permitted(s, '{"kind":"reviewed","reviewed":true}')
      OR smarter_private.reliability_close_permitted(s, fixed - 'verification')
      OR smarter_private.reliability_close_permitted(s, reconciled - 'verified_fixed')
      OR NOT smarter_private.reliability_close_permitted(s, fixed)
      OR NOT smarter_private.reliability_close_permitted(s, reconciled) THEN
      RAISE EXCEPTION 'Invalid incident close policy for %', s;
    END IF;
  END LOOP;
  IF NOT smarter_private.reliability_close_permitted('weekly-payout', '{"kind":"closed"}') THEN
    RAISE EXCEPTION 'Unrelated incident close policy changed';
  END IF;
END
$probe$;
COMMIT;
