#!/usr/bin/env python3
"""THE CLUSTER TICK NEVER BREAKS A TABLE INSIDE ITS HUMAN WAIT (20261201054411),
proved on a disposable PostgreSQL.

Dan 2026-11-29: "A TABLE JUST BROKE LITERALLY WITHIN 5 HANDS OF THE HUMAN GOING
BUST!! THAT CAN NEVER HAPPEN", "IT SHOULD VARY FROM 30 MINUTES TO AN HOUR."

The candidate rewrites the break-candidate SELECT of fn_cash_cluster_tick_uncapped
by an md5-guarded text replacement and adds fn_cash_table_holds_its_human. The
tick is 63 KB of production text; this proof builds a fixture tick around the
candidate's own anchor (whose bytes are pinned to production's by md5 below),
installs production's own fn_cash_human_departure_dwell from 20261129220330,
and proves:
1. RED before: the tick picks a table whose person left 10 minutes ago.
2. GREEN after: it skips that table and picks the next Horse-only one.
3. A seated person protects a table (non-Classic, where the tick may move
   people); a seated Horse does not.
4. The wait is the table's own 30 to 60 minutes: one minute inside protects,
   one minute past does not; a table no person ever sat at is unprotected.
5. When every non-front table holds its human, nothing is picked.
6. The Classic rule and the front-table rule are unchanged.
7. ACLs, SECURITY DEFINER, both probes, @live-proof TRUE, a drifted tick and a
   replay fail closed.
No production connection is made.
"""
import os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
CANDIDATE = ROOT / 'supabase/migrations/20261201054411_the_tick_never_breaks_a_table_inside_its_human_wait.sql'
DWELL = ROOT / 'supabase/migrations/20261129220330_a_table_never_breaks_within_thirty_minutes_of_its_last_human.sql'
# md5 of the break-candidate block as production held it on 2026-12-01 05:40 UTC
# (pg_get_functiondef of fn_cash_cluster_tick_uncapped, function md5
# 8309d6cbe16bc5b8234e7342db495f01). The candidate replaces exactly these bytes.
PRODUCTION_ANCHOR_MD5 = 'b22accb1cfa5fc012cfecd20bfa89694'

if os.environ.get('PG_BIN'):
    PG = P(os.environ['PG_BIN'])
elif os.uname().sysname == 'Darwin':
    PG = P('/opt/homebrew/opt/postgresql@17/bin')
else:
    installed = sorted(
        P('/usr/lib/postgresql').glob('*/bin'),
        key=lambda p: int(p.parent.name) if p.parent.name.isdigit() else -1,
        reverse=True,
    )
    PG = next((p for p in [P('/usr/lib/postgresql/17/bin'), *installed] if (p / 'initdb').is_file()), None)
    if PG is None:
        raise SystemExit('PostgreSQL server binaries unavailable; provide PG_BIN')

parent = P(os.environ.get('TMPDIR', str(ROOT / 'work')))
parent.mkdir(exist_ok=True)
w = P(tempfile.mkdtemp(prefix='tw-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []

SCHEMA = r'''
DO $r$ BEGIN
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
END $r$;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE public.profiles(id uuid PRIMARY KEY, is_horse boolean);
CREATE TABLE public.tables(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, role text, main_index integer,
  lifecycle text DEFAULT 'live', status text DEFAULT 'running', max_players integer DEFAULT 6,
  last_human_seen_at timestamptz, break_eligible_since timestamptz, created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.table_seats(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid, left_at timestamptz);
CREATE TYPE public.cash_cluster_census_row AS (
  id uuid, role text, main_index integer, lifecycle text, status text, created_at timestamptz,
  max_players integer, seated integer, reserved integer, open_unreserved integer, breaking boolean);
CREATE TABLE public.proof_board(game uuid PRIMARY KEY, front uuid, classic boolean NOT NULL DEFAULT false,
  now_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE FUNCTION public.fn_proof_census(p_game uuid) RETURNS public.cash_cluster_census_row[]
 LANGUAGE sql STABLE AS $f$
  SELECT coalesce(array_agg((t.id, t.role, t.main_index, t.lifecycle, t.status, t.created_at, t.max_players,
           (SELECT count(*) FROM public.table_seats s WHERE s.table_id = t.id AND s.left_at IS NULL)::integer,
           0, 0, false)::public.cash_cluster_census_row ORDER BY t.created_at), '{}')
    FROM public.tables t WHERE t.cluster_id = p_game $f$;
'''


def run(args, sql=None, timeout=90):
    r = subprocess.run([str(x) for x in args], input=sql, text=True, capture_output=True, env=env, timeout=timeout)
    if r.returncode:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout.strip()


PSQL = [PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-U', 'postgres', '-d', 'postgres']


def q(sql):
    return run(PSQL, sql)


def check(ok, label):
    if not ok:
        raise AssertionError(label)
    passed.append(label)
    print('PASS', label, flush=True)


def attempt(sql):
    try:
        q(sql)
        return None
    except RuntimeError as e:
        return str(e)


def fixture(block):
    # The production statement continues after the anchor with its ORDER BY.
    return (
        "CREATE OR REPLACE FUNCTION public.fn_cash_cluster_tick_uncapped(p_game_id uuid, p_eligible_horses integer DEFAULT 0)\n"
        " RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'\n"
        "AS $function$\nDECLARE\n  g record;\n  v_candidate record;\n  v_census public.cash_cluster_census_row[];\n"
        "  v_front uuid;\n  v_classic boolean := false;\n  v_now timestamptz := clock_timestamp();\nBEGIN\n"
        "  SELECT b.front, b.classic, b.now_at INTO v_front, v_classic, v_now FROM public.proof_board b WHERE b.game = p_game_id;\n"
        "  SELECT b.game AS id INTO g FROM public.proof_board b WHERE b.game = p_game_id;\n"
        "  v_census := public.fn_proof_census(p_game_id);\n"
        + block +
        "   ORDER BY (c.seated = 0) DESC, (c.role = 'feeder') DESC, c.main_index DESC NULLS FIRST, c.created_at DESC LIMIT 1;\n"
        "  RETURN jsonb_build_object('candidate', v_candidate.id);\nEND;\n$function$;\n"
        "REVOKE ALL ON FUNCTION public.fn_cash_cluster_tick_uncapped(uuid, integer) FROM PUBLIC;\n"
        "GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_tick_uncapped(uuid, integer) TO service_role;\n"
    )


n_game = [0]


def board(classic=False):
    n_game[0] += 1
    g = q(f"SELECT md5('tw-{n_game[0]}')::uuid;")
    front = q(f"INSERT INTO tables(cluster_id, role, main_index) VALUES ('{g}', 'main', 1) RETURNING id;")
    q(f"INSERT INTO proof_board(game, front, classic) VALUES ('{g}', '{front}', {str(classic).lower()});")
    return g


def table(g, role='feeder', human_left=None, seats=0, person=False, horse_seated=False):
    left = 'NULL' if human_left is None else f"(SELECT now_at FROM proof_board WHERE game = '{g}') - interval '{human_left}'"
    t = q(f"INSERT INTO tables(cluster_id, role, last_human_seen_at) VALUES ('{g}', '{role}', {left}) RETURNING id;")
    for _ in range(seats):
        h = q("INSERT INTO profiles VALUES (gen_random_uuid(), true) RETURNING id;")
        q(f"INSERT INTO table_seats(table_id, user_id) VALUES ('{t}', '{h}');")
    if person:
        h = q("INSERT INTO profiles VALUES (gen_random_uuid(), false) RETURNING id;")
        q(f"INSERT INTO table_seats(table_id, user_id) VALUES ('{t}', '{h}');")
    if horse_seated:
        h = q("INSERT INTO profiles VALUES (gen_random_uuid(), true) RETURNING id;")
        q(f"INSERT INTO table_seats(table_id, user_id) VALUES ('{t}', '{h}');")
    return t


def pick(g):
    out = q(f"SELECT (public.fn_cash_cluster_tick_uncapped('{g}', 0))->>'candidate';")
    return out or None


def dwell_minutes(t):
    return int(q(f"SELECT extract(epoch FROM public.fn_cash_human_departure_dwell('{t}'))::int / 60;"))


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q(SCHEMA)

    dwell_src = DWELL.read_text()
    m = re.search(r"(CREATE OR REPLACE FUNCTION public\.fn_cash_human_departure_dwell\(.*?\$function\$;)", dwell_src, re.S)
    q(m.group(1))
    check(q("SELECT extract(epoch FROM public.fn_cash_human_departure_dwell('01814ab1-48e9-4a34-ac0f-6b41ed9fde61'::uuid))::int;") == '2760',
          "production's own 30 to 60 minute wait is installed (46 min for the pinned table)")

    text = CANDIDATE.read_text()
    anchor = re.search(r"anchor constant text := \$a\$(.*?)\$a\$;", text, re.S).group(1)
    check(q(f"SELECT md5($anc${anchor}$anc$);") == PRODUCTION_ANCHOR_MD5,
          "the candidate's anchor is production's break-candidate block, byte for byte")
    q(fixture(anchor))

    g = board()
    horse_only = table(g, seats=3)
    recent = table(g, human_left='10 minutes')
    check(pick(g) == recent, 'RED before: the tick picks the empty table a person left 10 minutes ago')

    q(fixture(anchor.replace("c.lifecycle = 'live'", "c.lifecycle = 'live' ")))
    err = attempt(text)
    check(err is not None and 'must appear exactly once' in err, 'a drifted tick fails closed')
    check(q("SELECT to_regprocedure('public.fn_cash_table_holds_its_human(uuid,timestamptz)') IS NULL;") == 't',
          'the refused install left nothing behind')
    q(fixture(anchor))

    q(text)
    check(q("SELECT position('AND NOT public.fn_cash_table_holds_its_human(c.id, v_now)' IN "
            "pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure)) > 0;") == 't',
          'the break candidate now asks fn_cash_table_holds_its_human')
    check(pick(g) == horse_only, 'GREEN: the tick skips the recent table and picks the Horse-only one')

    g = board()
    sat = table(g, person=True, seats=2)
    check(pick(g) is None, 'a table a person is sitting at is never picked (non-Classic)')
    plain = table(g, seats=4)
    check(pick(g) == plain, '... and the tick moves on to a Horse-only table')

    g = board()
    horse = table(g, horse_seated=True)
    check(pick(g) == horse, 'a seated Horse protects nothing')

    g = board()
    probe = table(g)
    d = dwell_minutes(probe)
    check(30 <= d <= 60, f'the table\'s own wait is {d} minutes, inside 30 to 60')
    q(f"UPDATE tables SET last_human_seen_at = (SELECT now_at FROM proof_board WHERE game = '{g}') - make_interval(mins => {d - 1}) WHERE id = '{probe}';")
    check(pick(g) is None, f'one minute inside its wait ({d - 1} min) the table is protected')
    q(f"UPDATE tables SET last_human_seen_at = (SELECT now_at FROM proof_board WHERE game = '{g}') - make_interval(mins => {d + 1}) WHERE id = '{probe}';")
    check(pick(g) == probe, f'one minute past its wait ({d + 1} min) the table is ordinary again')
    q(f"UPDATE tables SET last_human_seen_at = (SELECT now_at FROM proof_board WHERE game = '{g}') - interval '29 minutes' WHERE id = '{probe}';")
    check(pick(g) is None, 'no table breaks under 30 minutes, whatever its wait')
    g2 = board()
    never = table(g2)
    check(pick(g2) == never, 'a table no person ever sat at is unprotected')

    g = board()
    table(g, human_left='5 minutes')
    table(g, human_left='20 minutes', seats=2)
    table(g, person=True)
    check(pick(g) is None, 'when every non-front table holds its human, nothing is picked')

    g = board(classic=True)
    seated_classic = table(g, seats=4)
    empty_classic = table(g)
    check(pick(g) == empty_classic, 'the Classic rule is unchanged: only an empty table may be picked')
    q(f"UPDATE tables SET last_human_seen_at = (SELECT now_at FROM proof_board WHERE game = '{g}') - interval '1 minute' WHERE id = '{empty_classic}';")
    check(pick(g) is None, 'a Classic empty table inside its wait is not picked either')

    g = board()
    armed = table(g)
    q(f"UPDATE tables SET break_eligible_since = clock_timestamp() - interval '10 minutes' WHERE id = '{armed}';")
    stays = table(g, seats=2)
    q(f"UPDATE tables SET break_eligible_since = clock_timestamp() - interval '10 minutes' WHERE id = '{stays}';")
    h = q("INSERT INTO profiles VALUES (gen_random_uuid(), false) RETURNING id;")
    q(f"INSERT INTO table_seats(table_id, user_id) VALUES ('{armed}', '{h}');")
    pick(g)
    check(q(f"SELECT break_eligible_since IS NULL FROM tables WHERE id = '{armed}';") == 't',
          'a break notice armed before a person sat is cleared: no break without a fresh notice')
    check(q(f"SELECT break_eligible_since IS NOT NULL FROM tables WHERE id = '{stays}';") == 't',
          "a Horse-only table's notice is left alone")

    g = board()
    q(f"UPDATE tables SET last_human_seen_at = NULL WHERE cluster_id = '{g}';")
    check(pick(g) is None, 'the front table is still never picked')

    for role in ['anon', 'authenticated']:
        check(q(f"SELECT has_function_privilege('{role}', 'public.fn_cash_table_holds_its_human(uuid,timestamptz)', 'EXECUTE');") == 'f',
              f'fn_cash_table_holds_its_human private from {role}')
    check(q("SELECT has_function_privilege('service_role', 'public.fn_cash_table_holds_its_human(uuid,timestamptz)', 'EXECUTE');") == 't',
          'fn_cash_table_holds_its_human executable by service_role')
    check(q("SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_cash_table_holds_its_human(uuid,timestamptz)'::regprocedure;") == 't',
          'fn_cash_table_holds_its_human is SECURITY DEFINER')
    check(q("SELECT has_function_privilege('service_role', 'public.fn_cash_cluster_tick_uncapped(uuid,integer)', 'EXECUTE');") == 't',
          'the tick keeps its grant to service_role')
    check(text.count('-- @probe-for: public.fn_cash_table_holds_its_human') == 1
          and text.count('-- @probe-for: public.fn_cash_cluster_tick_uncapped') == 1,
          'both redefined functions are probed before commit')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', text, re.M)
    check(m is not None and q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    replay = attempt(text)
    check(replay is not None and 'already exists' in replay, 're-applying the migration fails closed')
    print({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;')})
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w)
