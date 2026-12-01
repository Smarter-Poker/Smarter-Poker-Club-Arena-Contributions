#!/usr/bin/env python3
"""A LIGHTNING POOL FILLS ITS FULLEST TABLE FIRST (20261201153659), proved on a
disposable PostgreSQL.

Dan 2026-11-29: "GAMES SHOULD BE CONSOLIDATED INTO SMALLER GAMES WITH MORE
PLAYER IN EACH GAME". Production 2026-12-01 01:10 Chicago: Lightning PLO4
0.25/0.50 held three counted tables for seven players (3, 1, 3).

This proof rebuilds production's installed hourly-cap chain exactly as
scripts/ci/test-popular-games-get-the-tables-postgres.py does (its setup is
executed from that file), installs 20261129225316 on top, builds a fixture
join door around the candidate's own anchor (pinned to production's bytes by
md5), and proves:
1. The pinned admissions preimage equals the installed chain; the join
   anchor is production's.
2. RED before: in a pool, admissions allows the emptiest table and the join
   door picks the emptiest table with a free chair.
3. GREEN after: both doors put the next anchor at the fullest table with a
   free chair (ties: the oldest); a full table and a sparse table are not
   offered while a fuller one has room; when the fullest fills, the next
   fullest is offered; a must-move game is untouched.
4. ACLs, probes, @live-proof TRUE, a drifted predecessor, a drifted join and
   a replay fail closed.
No production connection is made.
"""
import pathlib, re, textwrap

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
SOURCE = ROOT / 'scripts/ci/test-popular-games-get-the-tables-postgres.py'
POPULAR = MIG / '20261129225316_popular_games_get_the_tables.sql'
CANDIDATE = MIG / '20261201153659_a_lightning_pool_fills_its_fullest_table_first.sql'
SETUP_END = '    # 1. Preimages pinned by the candidate equal the installed chain.'
JOIN_ANCHOR_MD5 = '7c3aa9961a8d4fd35c92f422167fd476'

src = SOURCE.read_text()
head, body = src.split('\ntry:\n', 1)
if SETUP_END not in body:
    raise SystemExit('the popular-games proof changed its setup marker; requalify this proof')
setup = textwrap.dedent(body.split(SETUP_END, 1)[0])
ns = {'__file__': str(SOURCE), '__name__': 'popular_setup'}
exec(compile(head.replace('hc-pop-', 'hc-pack-'), str(SOURCE), 'exec'), ns)
q, check, attempt, uid, game, live_table, empty_table, floor_clock_passes, cap, census = (
    ns[k] for k in ['q', 'check', 'attempt', 'uid', 'game', 'live_table', 'empty_table',
                    'floor_clock_passes', 'cap', 'census'])
run, PG, w, passed = ns['run'], ns['PG'], ns['w'], ns['passed']


def fixture_join(order_block):
    return (
        "CREATE OR REPLACE FUNCTION public.fn_cash_game_join(p_game_id uuid)\n"
        " RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'\n"
        "AS $function$\nDECLARE\n  g record;\n  t record;\n  v_never_moves boolean := false;\nBEGIN\n"
        "  SELECT * INTO g FROM public.cash_games WHERE id = p_game_id;\n"
        "  FOR t IN\n"
        "    SELECT tb.id, tb.name, tb.role, tb.main_index,\n"
        "           (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = tb.id AND ts.left_at IS NULL) AS seated\n"
        "      FROM public.tables tb\n"
        "     WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false\n"
        "       AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle IN ('live', 'opening')\n"
        "       AND public.fn_cash_game_open_seats(tb.id) > 0\n"
        + order_block +
        "\n    RETURN jsonb_build_object('table_id', t.id);\n  END LOOP;\n"
        "  RETURN jsonb_build_object('table_id', NULL);\nEND;\n$function$;\n"
    )


def join_pick(name):
    return q(f"SELECT (public.fn_cash_game_join('{uid(name)}'))->>'table_id';")


def allowed(table):
    q("UPDATE cash_hourly_table_starts SET next_horse_at = '-infinity';")
    floor_clock_passes()
    return q(f"SELECT allowed FROM public.fn_cash_hourly_table_admissions() WHERE table_id = '{table}';")


try:
    exec(compile(setup, str(SOURCE), 'exec'), ns)
    q(POPULAR.read_text())
    floor_clock_passes()
    if q("SELECT to_regprocedure('public.fn_cash_game_open_seats(uuid)') IS NULL;") == 't':
        q("""CREATE FUNCTION public.fn_cash_game_open_seats(p_table_id uuid) RETURNS integer
             LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
              SELECT GREATEST(0, coalesce(t.max_players, 6) - (SELECT count(*) FROM public.table_seats ts
                                                WHERE ts.table_id = t.id AND ts.left_at IS NULL))::integer
                FROM public.tables t WHERE t.id = p_table_id $f$;""")

    text = CANDIDATE.read_text()
    check(q("SELECT md5(pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure));")
          == re.search(r"IS DISTINCT FROM '([0-9a-f]{32})'", text).group(1),
          'the pinned admissions preimage equals the installed chain')
    anchor = re.search(r"\$join\$.*?anchor constant text := \$a\$(.*?)\$a\$;", text, re.S).group(1)
    check(q(f"SELECT md5($anc${anchor}$anc$);") == JOIN_ANCHOR_MD5,
          "the candidate's join anchor is production's table search, byte for byte")
    q(fixture_join(anchor))

    c = cap()
    check(c >= 5, f'the hour has room for the pool ({c})')
    # Lightning PLO4 0.25/0.50 as production held it: a full Main 1 and two
    # feeder rings, the OLDER one sparse (1 seated), the newer one with 3.
    game('L', 'lightning')
    full = live_table('L', 'Main 1', 6, 240)
    sparse = live_table('L', 'Ring 2', 1, 200, role='feeder', main_index=None)
    fuller = live_table('L', 'Ring 3', 3, 150, role='feeder', main_index=None)
    # A must-move game beside it: two feeders, 2 and 4 seated.
    game('C')
    c_main = live_table('C', 'Main 1', 6, 240)
    c_two = live_table('C', 'Feeder 2', 2, 200, role='feeder', main_index=None)
    c_four = live_table('C', 'Feeder 4', 4, 150, role='feeder', main_index=None)
    floor_clock_passes()
    check(census() <= c, 'the floor is within its cap')

    # 2. RED before.
    check(allowed(sparse) == 't' and allowed(fuller) == 't', 'before: admissions allows every pool table with a chair')
    check(join_pick('L') == sparse, 'before: a person joining the pool is anchored at the emptiest table')
    check(join_pick('C') == c_two, 'before: the must-move game seats at its emptiest feeder')

    # Drift fails closed, twice.
    q(fixture_join(anchor.replace('tb.created_at ASC', 'tb.created_at DESC')))
    err = attempt(text)
    check(err is not None and 'must appear exactly once' in err, 'a drifted join door fails closed')
    check(q("SELECT to_regprocedure('public.fn_lightning_pool_prefers_another_table(uuid)') IS NULL;") == 't',
          'the refused install left nothing behind')
    q(fixture_join(anchor))
    adm = q("SELECT pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure);")
    q(adm.replace('SELECT t.id,', 'SELECT  t.id,', 1))
    err = attempt(text)
    check(err is not None and 'pool_packing_predecessor_changed' in err, 'a drifted admissions fails closed')
    q(adm)

    # 3. Apply the candidate.
    q(text)
    check(allowed(fuller) == 't', 'GREEN: admissions allows the fullest pool table with a free chair')
    check(allowed(sparse) == 'f', 'GREEN: the sparse pool table is not refilled while a fuller one has room')
    check(join_pick('L') == fuller, 'GREEN: a person joining the pool is anchored at the fullest table with a chair')
    check(allowed(c_two) == 't' and allowed(c_four) == 't' and join_pick('C') == c_two,
          'GREEN: the must-move game is untouched')

    # The fullest fills: the next fullest is offered.
    q(f"""ALTER TABLE table_seats DISABLE TRIGGER roster_guard;
          INSERT INTO profiles(id, is_horse) SELECT md5('fill'||i)::uuid, true FROM generate_series(1,3) i;
          INSERT INTO table_seats(table_id, user_id, seat_number)
                 SELECT '{fuller}', md5('fill'||i)::uuid, 3 + i FROM generate_series(1,3) i;
          ALTER TABLE table_seats ENABLE TRIGGER roster_guard;""")
    check(allowed(sparse) == 't' and join_pick('L') == sparse,
          'when every fuller table is full, the sparse table is offered again')

    # Ties go to the oldest table.
    q(f"UPDATE table_seats SET left_at = clock_timestamp() WHERE table_id = '{fuller}' AND seat_number > 1;")
    check(join_pick('L') == sparse and allowed(sparse) == 't' and allowed(fuller) == 'f',
          'between two tables with as many players, the older one is offered')
    check(q(f"SELECT public.fn_lightning_pool_prefers_another_table('{c_two}');") == 'f',
          'the rule never applies outside pool mode')

    # 4. ACLs, probes, live-proof, replay.
    for role in ['anon', 'authenticated']:
        check(q(f"SELECT has_function_privilege('{role}', 'public.fn_lightning_pool_prefers_another_table(uuid)', 'EXECUTE');") == 'f',
              f'fn_lightning_pool_prefers_another_table private from {role}')
    check(q("SELECT has_function_privilege('service_role', 'public.fn_lightning_pool_prefers_another_table(uuid)', 'EXECUTE');") == 't',
          'fn_lightning_pool_prefers_another_table executable by service_role')
    for fn in ['fn_lightning_pool_prefers_another_table', 'fn_cash_hourly_table_admissions']:
        check(text.count(f'-- @probe-for: public.{fn}\nDO $probe$') == 1, f'{fn} is probed before commit')
    check(re.search(r'^-- @probe-exempt: public\.fn_cash_game_join .{20,}$', text, re.M) is not None,
          'the join door is exempted with its reason')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', text, re.M)
    check(m is not None and q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    replay = attempt(text)
    check(replay is not None and 'pool_packing_predecessor_changed' in replay, 're-applying the migration fails closed')
    print({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;')})
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    import shutil
    shutil.rmtree(w, ignore_errors=True)
