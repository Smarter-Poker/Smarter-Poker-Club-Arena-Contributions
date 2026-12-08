-- @live-proof: (to_regclass('public.player_hud_observed_profiles') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass('public.player_hud_observed_profiles')) AND to_regprocedure('public.fn_player_hud_observed_profiles_read(text[])') IS NOT NULL AND to_regprocedure('public.fn_player_hud_observed_profiles_upsert(jsonb)') IS NOT NULL AND to_regprocedure('public.fn_player_hud_observed_profiles_prune(bigint,integer)') IS NOT NULL AND NOT has_function_privilege('authenticated','public.fn_player_hud_observed_profiles_read(text[])','EXECUTE') AND NOT has_table_privilege('anon','public.player_hud_observed_profiles','SELECT'))
-- Counters derived from accepted hands in which both named players were dealt
-- and the server authorized observation. Historical roster and lifetime rows
-- lack that provenance. This migration creates an empty store.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '12s';

CREATE TABLE public.player_hud_observed_profiles (
  k text PRIMARY KEY,
  rev bigint NOT NULL DEFAULT 1 CHECK (rev >= 1),
  hands bigint NOT NULL CHECK (hands >= 1),
  wm_ms bigint NOT NULL CHECK (wm_ms >= 0),
  profile jsonb NOT NULL,
  CHECK (k = (profile->>'family') || '|' || (profile->>'format') || '|' ||
             (profile->>'viewer') || '|' || (profile->>'opponent')),
  CHECK (profile ?& ARRAY['family','format','viewer','opponent','v','hands','wm','ids','c','receipts','floor'])
);
ALTER TABLE public.player_hud_observed_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.player_hud_observed_profiles FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.fn_player_hud_observed_profiles_read(p_keys text[])
RETURNS TABLE (k text, rev bigint, profile jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $read$
  SELECT t.k, t.rev, t.profile FROM public.player_hud_observed_profiles AS t
  WHERE cardinality(p_keys) BETWEEN 1 AND 200 AND t.k = ANY(p_keys)
  ORDER BY t.k
$read$;

CREATE FUNCTION public.fn_player_hud_observed_profiles_upsert(p_rows jsonb)
RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $write$
DECLARE
  packet record;
  p jsonb;
  key text;
  base_revision bigint;
  refused text[] := '{}';
  uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'observed HUD upsert expects an array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) > 200 THEN
    RAISE EXCEPTION 'observed HUD upsert accepts at most 200 profiles' USING ERRCODE = '22023';
  END IF;
  -- Lock keys in the same order across concurrent batches and refuse ambiguous duplicate keys.
  FOR packet IN SELECT value AS r, count(*) OVER (PARTITION BY value->>'k') AS n
                FROM jsonb_array_elements(p_rows) ORDER BY value->>'k' LOOP
    key := coalesce(packet.r->>'k', '');
    p := packet.r->'profile';
    IF packet.n <> 1 OR jsonb_typeof(p) IS DISTINCT FROM 'object'
       OR NOT (p ?& ARRAY['family','format','viewer','opponent','v','hands','wm','ids','c','receipts','floor'])
       OR p - ARRAY['family','format','viewer','opponent','v','hands','wm','ids','c','receipts','floor','sv'] <> '{}'::jsonb
       OR (p->>'family') IS NULL OR p->>'family' NOT IN
         ('plo4','plo5','nlh','plo6','plo8','flh','flo8','pineapple','short_deck')
       OR (p->>'format') IS NULL OR p->>'format' NOT IN ('cash','tournament','spin')
       OR coalesce(p->>'viewer','') !~ uuid_pattern OR coalesce(p->>'opponent','') !~ uuid_pattern
       OR p->>'viewer' = p->>'opponent'
       OR key <> (p->>'family') || '|' || (p->>'format') || '|' || (p->>'viewer') || '|' || (p->>'opponent')
       OR p->'v' IS DISTINCT FROM '1'::jsonb
       OR jsonb_typeof(packet.r->'base_rev') IS DISTINCT FROM 'number'
       OR (packet.r->>'base_rev') !~ '^[0-9]{1,16}$'
       OR jsonb_typeof(p->'hands') IS DISTINCT FROM 'number' OR (p->>'hands') !~ '^[1-9][0-9]{0,15}$'
       OR jsonb_typeof(p->'wm') IS DISTINCT FROM 'number' OR (p->>'wm') !~ '^[0-9]{1,16}$'
       OR p->'hands' > '9007199254740991'::jsonb OR p->'wm' > '9007199254740991'::jsonb
       OR packet.r->'base_rev' > '9007199254740991'::jsonb
       OR packet.r->'hands' IS DISTINCT FROM p->'hands' OR packet.r->'wm_ms' IS DISTINCT FROM p->'wm'
       OR jsonb_typeof(p->'c') IS DISTINCT FROM 'object'
       OR jsonb_typeof(p->'ids') IS DISTINCT FROM 'array'
       OR jsonb_typeof(p->'receipts') IS DISTINCT FROM 'array'
       OR (p ? 'sv' AND jsonb_typeof(p->'sv') IS DISTINCT FROM 'array') THEN
      refused := array_append(refused, key);
      CONTINUE;
    END IF;
    IF jsonb_array_length(p->'ids') NOT BETWEEN 1 AND 128
       OR jsonb_array_length(coalesce(p->'sv','[]')) > 8
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p->'ids') AS i(id)
                  WHERE jsonb_typeof(id) <> 'string' OR (id #>> '{}') !~ '^[0-9a-f]{12}$')
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p->'sv','[]')) AS s(token)
                  WHERE jsonb_typeof(token) <> 'string' OR length(token #>> '{}') NOT BETWEEN 1 AND 128)
       OR EXISTS (SELECT 1 FROM jsonb_each(p->'c') AS stat(name, counts)
                  WHERE name !~ '^[sxfpvd]:[a-zA-Z0-9_.:@+-]{1,94}$' OR
                    CASE WHEN jsonb_typeof(counts) = 'array' THEN
                      jsonb_array_length(counts) <> 2
                      OR jsonb_typeof(counts->0) IS DISTINCT FROM 'number'
                      OR jsonb_typeof(counts->1) IS DISTINCT FROM 'number'
                      OR counts->>0 !~ '^[0-9]{1,16}$' OR counts->>1 !~ '^[0-9]{1,16}$'
                      OR counts->0 > '9007199254740991'::jsonb OR counts->0 < counts->1
                    ELSE true END) THEN
      refused := array_append(refused,key);
      CONTINUE;
    END IF;

    -- The exact hand IDs and event times let two writers merge overlapping hands
    -- and retain late arrivals newer than the oldest evicted receipt.
    IF jsonb_array_length(p->'receipts') <> jsonb_array_length(p->'ids')
       OR jsonb_array_length(p->'receipts') <> least((p->>'hands')::bigint, 128)
       OR (p->'receipts'->-1->1) IS DISTINCT FROM p->'wm'
       OR ((p->>'hands')::bigint > 128) <> (p->'floor' <> 'null'::jsonb)
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(p->'receipts' ||
           CASE WHEN p->'floor' = 'null'::jsonb THEN '[]'::jsonb ELSE jsonb_build_array(p->'floor') END) AS r(item)
         WHERE CASE WHEN jsonb_typeof(item)='array' THEN
           jsonb_array_length(item) <> 2 OR coalesce(item->>0,'') !~ uuid_pattern
           OR jsonb_typeof(item->1) IS DISTINCT FROM 'number'
           OR (item->>1) !~ '^[0-9]{1,16}$' OR item->1 > '9007199254740991'::jsonb ELSE true END
       ) THEN
      refused := array_append(refused,key);
      CONTINUE;
    END IF;
    IF EXISTS (
         SELECT 1 FROM (
           SELECT item, ord, lag(item,1,p->'floor') OVER (ORDER BY ord) AS prev
           FROM jsonb_array_elements(p->'receipts') WITH ORDINALITY AS r(item, ord)
         ) AS ordered
         WHERE right(item->>0,12) IS DISTINCT FROM p->'ids'->>(ord::integer-1)
            OR (prev->1, (prev->>0) COLLATE "C") >= (item->1, (item->>0) COLLATE "C")
       )
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(p->'receipts') AS r(item)
         GROUP BY item->>0 HAVING count(*) > 1
       ) THEN
      refused := array_append(refused,key);
      CONTINUE;
    END IF;

    base_revision := (packet.r->>'base_rev')::bigint;
    IF base_revision = 0 THEN
      INSERT INTO public.player_hud_observed_profiles (k, hands, wm_ms, profile)
      VALUES (key, (p->>'hands')::bigint, (p->>'wm')::bigint, p)
      ON CONFLICT (k) DO NOTHING;
    ELSE
      UPDATE public.player_hud_observed_profiles AS t
      SET rev=t.rev+1, hands=(p->>'hands')::bigint, wm_ms=(p->>'wm')::bigint, profile=p
      WHERE t.k=key AND t.rev=base_revision AND t.wm_ms <= (p->>'wm')::bigint
        AND ((t.hands <= (p->>'hands')::bigint
              AND (t.profile->'sv'->>-1 IS NULL OR p->'sv' ? (t.profile->'sv'->>-1)))
             -- After the engine's 90-day retention period the next real hand starts a new sample.
             OR t.wm_ms < (extract(epoch FROM now()) * 1000)::bigint - 7776000000);
    END IF;
    IF NOT FOUND THEN refused := array_append(refused,key); END IF;
  END LOOP;
  RETURN refused;
END $write$;

CREATE FUNCTION public.fn_player_hud_observed_profiles_prune(p_before_ms bigint, p_limit integer)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $prune$
DECLARE
  removed integer;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR p_before_ms IS NULL
     OR p_before_ms > (extract(epoch FROM now()) * 1000)::bigint - 2592000000 THEN RETURN 0; END IF;
  WITH stale AS (
    SELECT t.k FROM public.player_hud_observed_profiles t
    WHERE t.wm_ms < p_before_ms ORDER BY t.k LIMIT p_limit FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.player_hud_observed_profiles d USING stale WHERE d.k=stale.k;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END $prune$;

REVOKE ALL ON FUNCTION public.fn_player_hud_observed_profiles_read(text[]),
  public.fn_player_hud_observed_profiles_upsert(jsonb),
  public.fn_player_hud_observed_profiles_prune(bigint,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_player_hud_observed_profiles_read(text[]),
  public.fn_player_hud_observed_profiles_upsert(jsonb),
  public.fn_player_hud_observed_profiles_prune(bigint,integer) TO service_role;

-- @probe-for: public.fn_player_hud_observed_profiles_upsert
DO $probe$
DECLARE
  viewer text := gen_random_uuid()::text;
  opponent text := gen_random_uuid()::text;
  k text := 'nlh|cash|' || viewer || '|' || opponent;
  packet jsonb;
  readback record;
BEGIN
  packet := jsonb_build_object('k',k,'base_rev',0,'hands',1,'wm_ms',100,'profile',
    jsonb_build_object('family','nlh','format','cash','viewer',viewer,'opponent',opponent,
      'v',1,'hands',1,'wm',100,'ids',jsonb_build_array('000000000001'),
      'receipts', jsonb_build_array(jsonb_build_array('30000000-0000-4000-8000-000000000001',100)), 'floor',NULL,
      'c',jsonb_build_object('s:pf.vpip@BTN',jsonb_build_array(1,0),'d:2026-12-07:hands',jsonb_build_array(1,1))));
  IF public.fn_player_hud_observed_profiles_upsert(jsonb_build_array(packet)) <> '{}'::text[] THEN
    RAISE EXCEPTION 'observed insert failed'; END IF;
  SELECT * INTO STRICT readback FROM public.fn_player_hud_observed_profiles_read(ARRAY[k]);
  IF readback.rev <> 1 OR readback.profile IS DISTINCT FROM packet->'profile' THEN
    RAISE EXCEPTION 'observed read mismatch'; END IF;
  IF public.fn_player_hud_observed_profiles_upsert(jsonb_build_array(packet)) <> ARRAY[k] THEN
    RAISE EXCEPTION 'stale observed write accepted'; END IF;
  IF public.fn_player_hud_observed_profiles_prune(0,1) <> 0 THEN
    RAISE EXCEPTION 'unexpected prune'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_observed_profiles_read
DO $probe$
BEGIN
  PERFORM * FROM public.fn_player_hud_observed_profiles_read(ARRAY[]::text[]);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_player_hud_observed_profiles_prune
DO $probe$
BEGIN
  PERFORM public.fn_player_hud_observed_profiles_prune(NULL, 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
