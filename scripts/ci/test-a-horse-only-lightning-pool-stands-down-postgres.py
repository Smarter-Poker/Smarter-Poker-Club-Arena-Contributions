#!/usr/bin/env python3
"""A horse-only Lightning pool stands down to must-move (20261203195013).

Production's four bodies, captured 2026-12-03 and md5-verified against the
live functions (scripts/ci/fixtures/lightning-horse-only-pool/), installed in a
disposable PostgreSQL with only the tables and callees they read. Red on the
installed bodies, green after the migration:

  * horses alone (live_eligible far above OFF) with no person seated, pooled,
    or within the departure dwell: before, the pool HOLDS for ever and a
    must-move game of horses CONVERTS INTO Lightning; after, the pool goes
    pending_off (reason no_human_in_the_game, same pending_off dwell) and
    commit_must_move reverts it with every seat, stack and cash session
    byte-identical, and horses alone never convert a game again;
  * a person seated, pooled, or within the dwell keeps the pool exactly as
    before, and a person at a must-move game converts it exactly as before;
  * a person returning during pending_off cancels the reversion.
"""
import hashlib, json, os, shutil, socket, subprocess, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIX = ROOT / 'scripts/ci/fixtures/lightning-horse-only-pool'
MIGRATION = ROOT / 'supabase/migrations/20261203195013_a_horse_only_lightning_pool_stands_down_to_must_move.sql'
EXPECTED = {
    'fn_cash_cluster_lightning_state': 'a0a699c92231fba5acd1ea260dfb9e8f',
    'fn_cash_cluster_lightning_drive': 'fd793a38b67a7e4dd5f930b5e3409d93',
    'fn_cash_cluster_begin_pending_off': '88c7931ea5b600c81c29e4b379d110dd',
    'fn_cash_cluster_commit_must_move': '1451cf6a299e4a18ef273741306c50ba',
}
paths = [os.environ.get('PG_BIN', ''), '/opt/homebrew/opt/postgresql@17/bin', '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/16/bin']
if shutil.which('pg_config'):
    paths.append(subprocess.check_output(['pg_config', '--bindir'], text=True).strip())
PG = next((Path(p) for p in paths if p and (Path(p) / 'initdb').is_file()), None)
if PG is None:
    raise RuntimeError('PostgreSQL tools required')

for name, digest in EXPECTED.items():
    got = hashlib.md5((FIX / f'{name}.sql').read_bytes()).hexdigest()
    assert got == digest, f'{name} fixture is not the captured production body ({got})'

SCHEMA = r'''
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE TABLE profiles(id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE cash_games(id uuid PRIMARY KEY, cluster_mode text, cluster_epoch integer, lightning_enabled boolean,
  enabled boolean, must_move boolean, handedness integer, template_name text, closed_at timestamptz,
  ruleset_snapshot jsonb, lightning_on_condition_since timestamptz, lightning_off_condition_since timestamptz,
  updated_at timestamptz);
CREATE TABLE tables(id uuid PRIMARY KEY, cluster_id uuid, lifecycle text, is_deleted boolean DEFAULT false,
  last_human_seen_at timestamptz, dealing_halted_at timestamptz, dealing_halted_reason text, dealing_halt_observed_at timestamptz);
CREATE TABLE table_seats(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid, seat_number integer,
  stack numeric, left_at timestamptz);
CREATE TABLE cash_player_session(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, player_id uuid,
  baseline numeric, closed_at timestamptz);
CREATE TABLE lightning_pool_session(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, cluster_epoch integer,
  player_id uuid, anchor_seat_id uuid, state text DEFAULT 'idle', entered_at timestamptz DEFAULT now(),
  exited_at timestamptz, exit_reason text, ending_stack numeric, updated_at timestamptz);
CREATE TABLE lightning_blind_ledger(cluster_id uuid, player_id uuid, owed numeric);
CREATE TABLE lightning_pool_slot(cluster_id uuid, opened_at timestamptz DEFAULT now(), closed_at timestamptz,
  close_reason text, updated_at timestamptz);
CREATE TABLE lightning_reservation(cluster_id uuid, state text, resolved_at timestamptz, reason text);
CREATE TABLE lightning_instance(id uuid DEFAULT gen_random_uuid(), cluster_id uuid, state text);
CREATE TABLE lightning_cluster_drain(cluster_id uuid, conversion_id uuid, completed_at timestamptz);
CREATE TABLE lightning_operator_request(cluster_id uuid, created_at timestamptz, action text, answer jsonb);
CREATE TABLE cash_cluster_conversion(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid,
  conversion_request_id uuid, from_mode text, to_mode text, trigger_population integer, on_threshold integer,
  off_threshold integer, epoch_before integer, epoch_after integer, status text DEFAULT 'pending', abort_reason text,
  opened_at timestamptz DEFAULT clock_timestamp(), closed_at timestamptz, chips_at_begin numeric, chips_at_commit numeric);
CREATE TABLE cash_cluster_events(game_id uuid, table_id uuid, kind text, payload jsonb, cluster_epoch integer, request_id uuid);

-- Callees, as small as the bodies under test need. The population is the
-- real rule's seated half: every funded seat, horses included.
CREATE FUNCTION fn_cash_cluster_live_eligible(p_game_id uuid, p_now timestamptz DEFAULT clock_timestamp(), p_disconnected integer DEFAULT NULL)
RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(DISTINCT s.user_id)::integer FROM table_seats s JOIN tables t ON t.id = s.table_id
   WHERE t.cluster_id = p_game_id AND coalesce(t.lifecycle, '') <> 'closed' AND s.left_at IS NULL AND s.stack > 0 $$;
CREATE FUNCTION fn_cash_cluster_lightning_thresholds(uuid) RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT '{"ok":true,"on":5,"off":4}'::jsonb $$;
CREATE FUNCTION fn_lightning_joins_enabled(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION fn_lightning_config_number(jsonb, text, numeric, numeric, numeric, boolean) RETURNS jsonb LANGUAGE sql AS
  $$ SELECT jsonb_build_object('value', coalesce(($1 ->> $2)::numeric, $3)) $$;
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION fn_lightning_pool_stack(uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT 0::numeric $$;
CREATE FUNCTION fn_lightning_instance_abandon(uuid, text, timestamptz) RETURNS void LANGUAGE sql AS
  $$ UPDATE lightning_instance SET state = 'abandoned' WHERE id = $1 $$;
CREATE FUNCTION fn_lightning_drain_advance(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION fn_cash_cluster_begin_pending_on(p_game uuid, p_req uuid) RETURNS jsonb LANGUAGE sql AS $$
  INSERT INTO cash_cluster_conversion(cluster_id, conversion_request_id, from_mode, to_mode) VALUES (p_game, p_req, 'must_move', 'lightning');
  UPDATE cash_games SET cluster_mode = 'pending_on' WHERE id = p_game;
  SELECT '{"ok":true,"pending":true}'::jsonb $$;
CREATE FUNCTION fn_cash_cluster_abort_pending_on(uuid, uuid, text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION fn_cash_cluster_commit_lightning(uuid, uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION fn_cash_cluster_abort_pending_off(p_game uuid, p_req uuid, p_reason text) RETURNS jsonb LANGUAGE sql AS $$
  UPDATE cash_cluster_conversion SET status = 'aborted', abort_reason = p_reason, closed_at = clock_timestamp()
   WHERE cluster_id = p_game AND conversion_request_id = p_req;
  UPDATE cash_games SET cluster_mode = 'lightning' WHERE id = p_game;
  SELECT jsonb_build_object('aborted', true, 'reason', p_reason) $$;
-- The production body, verbatim.
CREATE FUNCTION public.fn_cash_human_departure_dwell(p_table_id uuid) RETURNS interval LANGUAGE sql IMMUTABLE
 SET search_path TO 'pg_catalog' AS $function$
 SELECT make_interval(mins => 30 + ((('x' || substr(md5(p_table_id::text || ':human_departure_dwell'), 1, 8))::bit(32)::bigint % 31))::integer);
$function$;
'''

G = '563279fc-c09a-48a6-b487-c4f34f289095'
T1, T2, T3 = (f"md5('table-{i}')::uuid" for i in (1, 2, 3))

with tempfile.TemporaryDirectory(prefix='lightning-standdown-', dir=os.environ.get('TMPDIR')) as tmp:
    f = Path(tmp)

    def run(args, sql=None):
        p = subprocess.run([str(a) for a in args], input=sql, text=True, capture_output=True, timeout=60)
        if p.returncode:
            raise RuntimeError(p.stdout + p.stderr)
        return p.stdout.strip()

    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    run([PG / 'initdb', '-D', f / 'db', '-U', 'postgres', '-A', 'trust', '--no-locale', '--encoding=UTF8'])
    run([PG / 'pg_ctl', '-D', f / 'db', '-l', f / 'log', '-o', f"-h 127.0.0.1 -p {port} -k ''", '-w', 'start'])

    def q(sql):
        return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', 'postgres'], sql)

    def drive():
        return json.loads(q(f"SELECT fn_cash_cluster_lightning_drive('{G}');"))

    def mode():
        return q(f"SELECT cluster_mode FROM cash_games WHERE id = '{G}';")

    def money():
        return q("SELECT md5(string_agg(s.id::text || ':' || s.user_id || ':' || s.stack || ':' || coalesce(s.left_at::text, '-'), '|' ORDER BY s.id)) "
                 "|| md5(string_agg(c.id::text || ':' || c.baseline || ':' || coalesce(c.closed_at::text, '-'), '|' ORDER BY c.id)) "
                 "FROM table_seats s, cash_player_session c;")

    def board(mode_, humans_seated=0, human_seen_ago=None, horses=18):
        """A Lightning game of `horses` horses on three tables (and optional people)."""
        seen = 'NULL' if human_seen_ago is None else f"now() - interval '{human_seen_ago}'"
        q(f"""
TRUNCATE profiles, cash_games, tables, table_seats, cash_player_session, lightning_pool_session,
  lightning_blind_ledger, lightning_pool_slot, lightning_reservation, lightning_instance,
  lightning_cluster_drain, lightning_operator_request, cash_cluster_conversion, cash_cluster_events;
INSERT INTO cash_games VALUES ('{G}', '{mode_}', 7, true, true, true, 6, 'madness', NULL,
  '{{"lightning":{{"always_on":false,"on_threshold":5,"off_threshold":4}}}}', NULL, NULL, now());
INSERT INTO tables(id, cluster_id, lifecycle, last_human_seen_at, dealing_halted_at, dealing_halted_reason) VALUES
  ({T1}, '{G}', 'live', {seen}, now(), 'lightning'), ({T2}, '{G}', 'live', NULL, now(), 'lightning'),
  ({T3}, '{G}', 'closed', NULL, NULL, NULL);
INSERT INTO profiles SELECT md5('horse' || i)::uuid, true FROM generate_series(1, {horses}) i;
INSERT INTO profiles SELECT md5('person' || i)::uuid, false FROM generate_series(1, 3) i;
INSERT INTO table_seats(table_id, user_id, seat_number, stack)
  SELECT CASE WHEN i <= 9 THEN {T1} ELSE {T2} END, md5('horse' || i)::uuid, ((i - 1) % 9) + 1, 100 + i
    FROM generate_series(1, {horses}) i;
INSERT INTO table_seats(table_id, user_id, seat_number, stack)
  SELECT {T2}, md5('person' || i)::uuid, 9 + i, 250 FROM generate_series(1, {humans_seated}) i;
INSERT INTO cash_player_session(cluster_id, player_id, baseline) SELECT '{G}', s.user_id, s.stack FROM table_seats s;
INSERT INTO lightning_pool_session(cluster_id, cluster_epoch, player_id, anchor_seat_id)
  SELECT '{G}', 7, s.user_id, s.id FROM table_seats s WHERE '{mode_}' IN ('lightning', 'pending_off');
INSERT INTO lightning_pool_slot(cluster_id) SELECT '{G}' FROM generate_series(1, 3);
-- The last automatic switch was long ago: min_mode_dwell does not hold anything here.
INSERT INTO cash_cluster_conversion(cluster_id, conversion_request_id, from_mode, to_mode, status, opened_at, closed_at)
  VALUES ('{G}', gen_random_uuid(), 'must_move', 'lightning', 'committed', now() - interval '6 hours', now() - interval '6 hours');
""")

    try:
        q(SCHEMA)
        for name in EXPECTED:
            q((FIX / f'{name}.sql').read_text())
        for name, digest in EXPECTED.items():
            got = q(f"SELECT md5(pg_get_functiondef('public.{name}'::regproc));")
            assert got == digest, f'{name} installed as {got}, production is {digest}'

        # RED: the installed bodies. Eighteen horses, nobody else for hours.
        board('lightning', human_seen_ago='16 hours')
        assert drive()['action'] == 'hold', 'installed body unexpectedly stood a horse pool down'
        assert mode() == 'lightning'
        board('must_move', human_seen_ago='16 hours', horses=6)
        assert drive()['action'] == 'on_condition_dwell', 'installed body did not start converting a horse-only game'
        print('RED on production bodies: a horse-only pool holds, and six horses start converting a must-move game')

        q(MIGRATION.read_text())
        try:
            q(MIGRATION.read_text())
            raise AssertionError('migration ran twice')
        except RuntimeError as e:
            assert 'predecessor_changed' in str(e), str(e)

        # GREEN 1: horses alone, nobody within the dwell: pending_off, then must-move, money untouched.
        board('lightning', human_seen_ago='16 hours')
        before = money()
        r = drive()
        assert r['action'] == 'begin_pending_off' and r['result']['reason'] == 'off_condition_dwell', r
        assert r['result']['why'] == 'no_human_in_the_game', r
        assert mode() == 'lightning', 'the pending_off dwell must still be honoured'
        r = drive()
        assert r['result']['reason'] == 'off_condition_dwell', 'the dwell is a duration, not a second sighting'
        q(f"UPDATE cash_games SET lightning_off_condition_since = now() - interval '3 minutes' WHERE id = '{G}';")
        r = drive()
        assert r['result']['reason'] == 'pending_off' and mode() == 'pending_off', r
        q(f"INSERT INTO lightning_instance(cluster_id, state) VALUES ('{G}', 'dealing');")
        r = drive()
        assert r['action'] == 'commit_must_move' and r['result']['reason'] == 'instances_in_flight', 'a dealing hand finishes first'
        q("UPDATE lightning_instance SET state = 'settled';")
        r = drive()
        assert r['action'] == 'commit_must_move' and r['result']['reverted'] is True, r
        assert mode() == 'must_move'
        assert q(f"SELECT count(*) FROM lightning_pool_session WHERE exited_at IS NULL;") == '0'
        assert q("SELECT count(*) FROM table_seats WHERE left_at IS NULL;") == '18', 'every horse keeps its seat'
        assert money() == before, 'a stand-down moves no chip and closes no cash session'
        assert q("SELECT count(*) FROM tables WHERE dealing_halted_at IS NOT NULL AND lifecycle <> 'closed';") == '0'
        # ...and horses alone never convert it back.
        q(f"UPDATE cash_games SET cluster_mode = 'must_move' WHERE id = '{G}';")
        q(f"UPDATE cash_cluster_conversion SET closed_at = now() - interval '6 hours' WHERE cluster_id = '{G}';")
        r = drive()
        assert r['action'] == 'hold', r
        state = json.loads(q(f"SELECT fn_cash_cluster_lightning_state('{G}');"))
        assert state['verdict']['live_eligible'] == 18 and state['verdict']['human_present'] is False, state
        print('GREEN: a horse-only pool stands down through the existing dwell and reversion, money byte-identical; horses alone never convert it again')

        # GREEN 2: a person at a must-move game converts it exactly as before.
        board('must_move', humans_seated=1, horses=6)
        r = drive()
        assert r['action'] == 'on_condition_dwell', r
        q(f"UPDATE cash_games SET lightning_on_condition_since = now() - interval '2 minutes' WHERE id = '{G}';")
        r = drive()
        assert r['action'] == 'begin_pending_on' and mode() == 'pending_on', r
        print('GREEN: a person brings Lightning back at the same threshold and dwells')

        # GREEN 3: a person seated, or within the departure dwell, keeps the pool.
        board('lightning', humans_seated=1)
        assert drive()['action'] == 'hold'
        board('lightning', human_seen_ago='10 minutes')
        assert drive()['action'] == 'hold', 'the 30-60 minute departure dwell keeps the pool'
        dwell = int(q(f"SELECT (extract(epoch FROM fn_cash_human_departure_dwell('{G}')) / 60)::integer;"))
        board('lightning', human_seen_ago=f'{dwell + 1} minutes')
        assert drive()['result']['why'] == 'no_human_in_the_game'
        # A person still in a pool session with no seat event for hours keeps it too.
        board('lightning', human_seen_ago='16 hours')
        q(f"INSERT INTO lightning_pool_session(cluster_id, cluster_epoch, player_id) VALUES ('{G}', 7, md5('person1')::uuid);")
        assert drive()['action'] == 'hold'
        # An open cash session of a person (rejoin window) keeps it.
        board('lightning', human_seen_ago='16 hours')
        q(f"INSERT INTO cash_player_session(cluster_id, player_id, baseline) VALUES ('{G}', md5('person2')::uuid, 0);")
        assert drive()['action'] == 'hold'
        # An unknown profile counts as a person.
        board('lightning', human_seen_ago='16 hours')
        q(f"INSERT INTO table_seats(table_id, user_id, seat_number, stack) VALUES ({T2}, gen_random_uuid(), 12, 50);")
        assert drive()['action'] == 'hold'
        print(f'GREEN: a seated, pooled, session-holding or unknown player, or one within the {dwell}-minute dwell, keeps the pool')

        # GREEN 4: a person returning during pending_off cancels the reversion (drive and commit re-asks).
        board('pending_off', human_seen_ago='16 hours')
        q(f"INSERT INTO cash_cluster_conversion(cluster_id, conversion_request_id, from_mode, to_mode) VALUES ('{G}', md5('req')::uuid, 'lightning', 'must_move');")
        q(f"INSERT INTO table_seats(table_id, user_id, seat_number, stack) VALUES ({T2}, md5('person1')::uuid, 12, 250);")
        r = drive()
        assert r['action'] == 'abort_pending_off' and mode() == 'lightning', r
        board('pending_off', human_seen_ago='16 hours')
        q(f"INSERT INTO cash_cluster_conversion(cluster_id, conversion_request_id, from_mode, to_mode) VALUES ('{G}', md5('req')::uuid, 'lightning', 'must_move');")
        q(f"UPDATE tables SET last_human_seen_at = now() WHERE id = {T1};")
        r = json.loads(q(f"SELECT fn_cash_cluster_commit_must_move('{G}', md5('req')::uuid);"))
        assert r.get('aborted') is True and r['reverted'] is False, r
        print('GREEN: a returning person cancels a pending reversion at both re-asks')

        # Below OFF without any person still reverts exactly as before (population reason).
        board('lightning', horses=3)
        r = drive()
        assert r['result']['why'] == 'population_at_or_below_off_threshold', r

        for fn in ('fn_cash_cluster_human_demand(uuid,timestamp with time zone)',):
            assert q(f"SELECT has_function_privilege('authenticated', 'public.{fn}', 'EXECUTE');") == 'f'
            assert q(f"SELECT has_function_privilege('service_role', 'public.{fn}', 'EXECUTE');") == 't'
        print(json.dumps({'passed': True, 'postgres': q('SHOW server_version_num;'),
                          'post_images': {n: q(f"SELECT md5(pg_get_functiondef('public.{n}'::regproc));") for n in EXPECTED}}))
    finally:
        run([PG / 'pg_ctl', '-D', f / 'db', '-m', 'fast', '-w', 'stop'])
