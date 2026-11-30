#!/usr/bin/env python3
"""A LIGHTNING POOL OPENS ITS NEXT TABLE (20261130015136), proved on a
disposable PostgreSQL.

Dan 2026-11-29: "LIGHTNING GAMES LITERALLY HAVE 6 PLAYERS IN ALL OF THEM".
Dan 2026-11-17: "Fill each to 10-12".

The candidate rewrites the pool-mode stand-down of fn_cash_cluster_tick_uncapped
by an md5-guarded text replacement and adds fn_lightning_open_next_table. The
tick is 62 KB of production text; this proof builds a fixture tick around the
candidate's own anchor (whose bytes are pinned to production's by md5 below),
stands in the four functions the new one calls, and proves:
1. RED before: a full pool with buyers is answered "stands down" and no table
   opens.
2. GREEN after: a full pool with two or more Horse buyers, a free row and an
   admitting cap opens exactly one live feeder through fn_cash_cluster_open_table
   and records lightning_table_opened_for_buyers; the next tick finds the new
   table's open chairs and opens nothing more.
3. It opens nothing for one buyer, an open chair, a refusing cap, a disabled or
   non-Lightning game, a pending_on pool or a game with no live table; and a
   row another session holds costs this pass immediately (SKIP LOCKED), never
   a wait.
4. A must-move game's tick is unchanged.
5. ACLs, SECURITY DEFINER, both probes, @live-proof TRUE, a drifted stand-down
   and a replay fail closed.
No production connection is made.
"""
import os, pathlib, re, shutil, subprocess, tempfile, time

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
CANDIDATE = ROOT / 'supabase/migrations/20261130015136_a_lightning_pool_opens_its_next_table.sql'
# md5 of the pool-mode stand-down block as production held it on 2026-11-30
# 01:50 UTC (pg_get_functiondef of fn_cash_cluster_tick_uncapped, offset 1878,
# 291 bytes). The candidate replaces exactly these bytes.
PRODUCTION_ANCHOR_MD5 = '66e37bbc8517d7ab4975e056957b051b'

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
w = P(tempfile.mkdtemp(prefix='lt-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []

SCHEMA = r'''
DO $r$ BEGIN
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
END $r$;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE public.cash_games(
  id uuid PRIMARY KEY, name text, enabled boolean, lightning_enabled boolean,
  must_move boolean, cluster_mode text, cluster_epoch integer DEFAULT 1);
CREATE TABLE public.tables(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, name text, role text,
  lifecycle text, status text, max_players integer DEFAULT 6, is_deleted boolean DEFAULT false,
  created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.table_seats(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, seat_number integer, left_at timestamptz);
CREATE TABLE public.cash_cluster_events(
  id bigserial PRIMARY KEY, game_id uuid, table_id uuid, kind text, payload jsonb,
  at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.proof_cap(admits boolean NOT NULL);
INSERT INTO public.proof_cap VALUES (true);

CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT false';
-- Stand-ins with production's signatures and the contract the new function reads.
CREATE FUNCTION public.fn_cash_game_open_seats(p_table_id uuid) RETURNS integer
 LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
  SELECT GREATEST(0, t.max_players - (SELECT count(*) FROM public.table_seats ts
                                       WHERE ts.table_id = t.id AND ts.left_at IS NULL))::integer
    FROM public.tables t WHERE t.id = p_table_id $f$;
CREATE FUNCTION public.fn_cash_hourly_feeder_admissible(p_game uuid) RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $f$
  SELECT admits FROM public.proof_cap $f$;
CREATE FUNCTION public.fn_cash_cluster_open_table(p_game_id uuid, p_role text, p_main_index integer,
                                                  p_lifecycle text, p_created_by uuid) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE g record; v uuid;
BEGIN
  SELECT * INTO g FROM public.cash_games WHERE id = p_game_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'GAME_NOT_FOUND: %', p_game_id; END IF;
  INSERT INTO public.tables(cluster_id, name, role, lifecycle, status)
  VALUES (p_game_id, g.name || ' Feeder', p_role, p_lifecycle, 'waiting') RETURNING id INTO v;
  INSERT INTO public.cash_cluster_events(game_id, table_id, kind, payload)
  VALUES (p_game_id, v, 'feeder_opened', jsonb_build_object('role', p_role, 'lifecycle', p_lifecycle));
  RETURN v;
END $f$;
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


def gid(label):
    return q(f"SELECT md5('lt-{label}')::uuid;")


def game(label, mode='lightning', enabled=True, lightning=True, seated=6, tables=1):
    g = gid(label)
    q(f"""INSERT INTO cash_games(id, name, enabled, lightning_enabled, must_move, cluster_mode)
          VALUES ('{g}', '{label}', {str(enabled).lower()}, {str(lightning).lower()}, true, '{mode}');""")
    for i in range(tables):
        t = q(f"""INSERT INTO tables(cluster_id, name, role, lifecycle, status)
                  VALUES ('{g}', '{label} {i}', CASE WHEN {i} = 0 THEN 'main' ELSE 'feeder' END, 'live', 'running')
                  RETURNING id;""")
        q(f"INSERT INTO table_seats(table_id, seat_number) SELECT '{t}', n FROM generate_series(1, {seated}) n;")
    return g


def tick(g, eligible):
    return q(f"SELECT public.fn_cash_cluster_tick_uncapped('{g}', {eligible})::text;")


def tables_of(g):
    return int(q(f"SELECT count(*) FROM tables WHERE cluster_id = '{g}' AND NOT is_deleted;"))


def reason(out):
    m = re.search(r'"reason": "([a-z_]+)"', out.split('"next_table"', 1)[1]) if '"next_table"' in out else None
    return m.group(1) if m else None


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q(SCHEMA)

    text = CANDIDATE.read_text()
    anchor = re.search(r"anchor constant text := \$a\$(.*?)\$a\$;", text, re.S).group(1)
    check(q(f"SELECT md5($anc${anchor}$anc$);") == PRODUCTION_ANCHOR_MD5,
          "the candidate's anchor is production's stand-down, byte for byte")

    def fixture(block):
        return (
        "CREATE OR REPLACE FUNCTION public.fn_cash_cluster_tick_uncapped(p_game_id uuid, p_eligible_horses integer DEFAULT 0)\n"
        " RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'\n"
        "AS $function$\nDECLARE\n  g_mode record;\nBEGIN\n"
        "  IF public.fn_platform_frozen() THEN\n    RETURN jsonb_build_object('ok', false, 'skipped', 'frozen');\n  END IF;\n"
        "  SELECT cg.must_move, cg.cluster_mode, cg.cluster_epoch INTO g_mode\n"
        "    FROM public.cash_games cg WHERE cg.id = p_game_id;\n"
        + block +
        "\n  RETURN jsonb_build_object('ok', true, 'ticked', true);\nEND;\n$function$;\n"
        "GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_tick_uncapped(uuid, integer) TO service_role;\n"
        "REVOKE ALL ON FUNCTION public.fn_cash_cluster_tick_uncapped(uuid, integer) FROM PUBLIC;\n"
        )
    q(fixture(anchor))

    full = game('full')
    before = tick(full, 5)
    check('lightning_cluster_stands_down' in before and 'next_table' not in before and tables_of(full) == 1,
          'RED before: a full pool with five buyers stands down and opens no table')

    q(fixture(anchor.replace("'locked', false);", "'locked', false, 'drifted', true);")))
    err = attempt(text)
    check(err is not None and 'must appear exactly once' in err, 'a drifted stand-down fails closed')
    check(q("SELECT to_regprocedure('public.fn_lightning_open_next_table(uuid,integer)') IS NULL;") == 't',
          'the refused install left nothing behind')
    q(fixture(anchor))

    q(text)
    check(q("SELECT position('fn_lightning_open_next_table(p_game_id, p_eligible_horses)' IN "
            "pg_get_functiondef('public.fn_cash_cluster_tick_uncapped(uuid,integer)'::regprocedure)) > 0;") == 't',
          'the stand-down now asks fn_lightning_open_next_table')

    out = tick(full, 5)
    check('lightning_cluster_stands_down' in out and '"opened": true' in out and tables_of(full) == 2,
          'GREEN: a full pool with five buyers opens one more table')
    row = q(f"""SELECT role || '|' || lifecycle FROM tables WHERE cluster_id = '{full}' ORDER BY created_at DESC LIMIT 1;""")
    check(row == 'feeder|live', 'the new table is a live feeder, as the join door opens it')
    check(q(f"""SELECT count(*) FROM cash_cluster_events WHERE game_id = '{full}'
                AND kind = 'lightning_table_opened_for_buyers' AND (payload->>'eligible_horses')::int = 5;""") == '1',
          'the opening is recorded with its buyers')
    again = tick(full, 5)
    check(reason(again) == 'a_chair_is_open' and tables_of(full) == 2,
          'the new table\'s open chairs stop the next one: one table at a time')
    q(f"""INSERT INTO table_seats(table_id, seat_number)
          SELECT t.id, n FROM tables t, generate_series(1, 6) n
           WHERE t.cluster_id = '{full}' AND t.role = 'feeder';""")
    third = tick(full, 2)
    check('"opened": true' in third and tables_of(full) == 3, 'two full tables and two buyers open a third')

    two = game('two-buyers')
    check(reason(tick(two, 2)) is None and tables_of(two) == 2, 'two buyers are enough')
    one = game('one-buyer')
    check(reason(tick(one, 1)) == 'fewer_than_two_buyers' and tables_of(one) == 1, 'one buyer opens nothing')
    check(reason(tick(one, 0)) == 'fewer_than_two_buyers' and tables_of(one) == 1, 'no buyer opens nothing')
    room = game('open-chair', seated=5)
    check(reason(tick(room, 6)) == 'a_chair_is_open' and tables_of(room) == 1, 'an open chair opens nothing')

    q('UPDATE proof_cap SET admits = false;')
    capped = game('capped')
    check(reason(tick(capped, 6)) == 'hourly_cap' and tables_of(capped) == 1, 'a refusing hourly cap opens nothing')
    q('UPDATE proof_cap SET admits = true;')

    off = game('switched-off', enabled=False)
    check(reason(tick(off, 6)) == 'not_a_lightning_pool' and tables_of(off) == 1, 'a disabled game opens nothing')
    pend = game('pending-on', mode='pending_on')
    out = tick(pend, 6)
    check('lightning_cluster_stands_down' in out and '"next_table": null' in out and tables_of(pend) == 1,
          'a pending_on pool still only stands down')
    mm = game('must-move', mode='must_move')
    check(tick(mm, 6) == '{"ok": true, "ticked": true}' and tables_of(mm) == 1, "a must-move game's tick is unchanged")
    bare = game('no-live-table', tables=0)
    check(reason(tick(bare, 6)) == 'no_live_table' and tables_of(bare) == 0, 'a pool with no live table opens nothing')
    nolight = game('not-lightning', lightning=False)
    check(q(f"SELECT public.fn_lightning_open_next_table('{nolight}', 6)->>'reason';") == 'not_a_lightning_pool',
          'a game that is not Lightning-enabled opens nothing')

    busy = game('row-held')
    holder = subprocess.Popen(
        [str(x) for x in PSQL]
        + ['-c', f"BEGIN; SELECT 1 FROM cash_games WHERE id = '{busy}' FOR NO KEY UPDATE; SELECT pg_sleep(4); COMMIT;"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    for _ in range(50):
        if q("""SELECT count(*) FROM pg_stat_activity
                 WHERE pid <> pg_backend_pid() AND state = 'active' AND query LIKE '%pg_sleep(4)%';""") != '0':
            break
        time.sleep(0.1)
    t0 = time.monotonic()
    held = tick(busy, 6)
    waited = time.monotonic() - t0
    holder.wait(timeout=30)
    check(reason(held) == 'game_row_busy' and tables_of(busy) == 1 and waited < 2.0,
          f'a held game row costs the pass at once, never a wait ({waited:.2f}s)')
    check(reason(tick(busy, 6)) is None and tables_of(busy) == 2, 'the next pass opens it once the row is free')

    for role in ['anon', 'authenticated']:
        check(q(f"SELECT has_function_privilege('{role}', 'public.fn_lightning_open_next_table(uuid,integer)', 'EXECUTE');") == 'f',
              f'fn_lightning_open_next_table private from {role}')
    check(q("SELECT has_function_privilege('service_role', 'public.fn_lightning_open_next_table(uuid,integer)', 'EXECUTE');") == 't',
          'fn_lightning_open_next_table executable by service_role')
    check(q("SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_open_next_table(uuid,integer)'::regprocedure;") == 't',
          'fn_lightning_open_next_table is SECURITY DEFINER')
    check(q("SELECT has_function_privilege('service_role', 'public.fn_cash_cluster_tick_uncapped(uuid,integer)', 'EXECUTE');") == 't',
          "the tick keeps its grant to service_role")
    check(text.count('-- @probe-for: public.fn_lightning_open_next_table') == 1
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
