-- Test helpers (scratch only). Run a query as a browser role with a JWT subject.
CREATE SCHEMA IF NOT EXISTS t;
GRANT USAGE ON SCHEMA t TO PUBLIC;
CREATE OR REPLACE FUNCTION t.run_as(p_role text, p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_out text;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN p_role = 'none' THEN '' ELSE json_build_object('sub', p_uid, 'role', p_role)::text END, true);
  EXECUTE format('SET LOCAL ROLE %I', CASE WHEN p_role = 'none' THEN 'service_role' ELSE p_role END);
  -- Always undone: the statement runs in a subtransaction that is rolled back.
  BEGIN
    EXECUTE p_sql INTO v_out;
    RAISE EXCEPTION USING ERRCODE = 'TRUNW', MESSAGE = COALESCE(v_out, '<null>');
  EXCEPTION WHEN SQLSTATE 'TRUNW' THEN
    v_out := NULLIF(SQLERRM, '<null>');
  WHEN OTHERS THEN
    v_out := 'ERROR ' || SQLSTATE;
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v_out;
END $f$;
CREATE TABLE IF NOT EXISTS t.results (phase text, name text, got text, want text, ok boolean);
CREATE OR REPLACE FUNCTION t.expect(p_phase text, p_name text, p_got text, p_want text) RETURNS void LANGUAGE sql AS
  $f$ INSERT INTO t.results VALUES (p_phase, p_name, p_got, p_want, p_got IS NOT DISTINCT FROM p_want) $f$;

GRANT ALL ON t.results TO PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA t TO PUBLIC;
ALTER FUNCTION t.expect(text, text, text, text) SECURITY DEFINER;
