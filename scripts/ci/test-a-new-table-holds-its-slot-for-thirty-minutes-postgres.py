#!/usr/bin/env python3
"""A NEW TABLE HOLDS ITS SLOT FOR THIRTY MINUTES (20261201152918), proved on a
disposable PostgreSQL.

Dan 2026-12-01: build the churn fixes. Production, 24 hours to 2026-12-01
15:00 UTC: 30 of 129 hourly-cap closures closed a table under 15 minutes old,
28 of them a popular game's new feeder, 25 of them while another table had
just opened (18:07:02 Chicago: PLO6 0.10/0.25 and NLH 0.05/0.10 each opened a
feeder; the floor went one over; PLO6's 5-minute-old feeder was closed).

This proof rebuilds production's installed hourly-cap chain exactly as
scripts/ci/test-popular-games-get-the-tables-postgres.py does (its setup is
executed from that file, so the two can never drift apart), installs
20261129225316 on top, and proves:
1. The candidate's two pinned preimage MD5s equal the installed chain.
2. RED before: at a full cap an empty table may push a 2-minute-old table
   past the cap.
3. GREEN after: an empty table yields only when the worst kept table is
   settled; once the young table has run 30 minutes, rank applies as before.
4. The drain is untouched: over the cap it still takes the worst ranked
   table, so a settled table of a more played game is never closed to keep
   a young table of a game nobody plays.
5. fn_cash_hourly_feeder_admissible's ranked branch asks the same question.
6. ACLs, probes, @live-proof TRUE, a drifted predecessor and a replay fail
   closed.
No production connection is made.
"""
import pathlib, re, textwrap

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
SOURCE = ROOT / 'scripts/ci/test-popular-games-get-the-tables-postgres.py'
POPULAR = MIG / '20261129225316_popular_games_get_the_tables.sql'
CANDIDATE = MIG / '20261201152918_a_new_table_holds_its_slot_for_thirty_minutes.sql'
SETUP_END = '    # 1. Preimages pinned by the candidate equal the installed chain.'

src = SOURCE.read_text()
head, body = src.split('\ntry:\n', 1)
if SETUP_END not in body:
    raise SystemExit('the popular-games proof changed its setup marker; requalify this proof')
setup = textwrap.dedent(body.split(SETUP_END, 1)[0])
ns = {'__file__': str(SOURCE), '__name__': 'popular_setup'}
exec(compile(head.replace('hc-pop-', 'hc-settle-'), str(SOURCE), 'exec'), ns)
q, check, attempt, uid, game, history, live_table, empty_table, drain, floor_clock_passes, cap, census, beat, feeder_ok = (
    ns[k] for k in ['q', 'check', 'attempt', 'uid', 'game', 'history', 'live_table', 'empty_table', 'drain',
                    'floor_clock_passes', 'cap', 'census', 'beat', 'feeder_ok'])
run, PG, w, passed = ns['run'], ns['PG'], ns['w'], ns['passed']


def yields(table):
    return q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{table}' AND NOT occupied;")


def excess(table):
    return q(f"SELECT public.fn_cash_hourly_table_excess('{table}');") == 't'


try:
    exec(compile(setup, str(SOURCE), 'exec'), ns)
    q(POPULAR.read_text())
    floor_clock_passes()

    text = CANDIDATE.read_text()
    pinned = dict(re.findall(r"\('(fn_[a-z_]+\([a-z,]*\))',\s*'([0-9a-f]{32})'\)", text))
    check(len(pinned) == 2, f'migration pins two predecessors ({len(pinned)})')
    for sig, digest in pinned.items():
        got = q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));")
        check(got == digest, f'preimage digest matches installed {sig}')
    untouched = {sig: q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));")
                 for sig in ['fn_cash_hourly_table_excess(uuid)', 'fn_cash_hourly_table_drain_candidate()']}

    c = cap()
    check(c >= 5, f'the hour has a cap of at least five tables ({c})')
    # The floor at a full cap, every table settled (hours old) except YOUNG:
    #   D:  a game nobody plays, its table 300 minutes old (settled).
    #   Y:  a game nobody plays either, its table 2 minutes old: it ranks LAST.
    #   M1..Mk: played 3 times each, settled.
    #   Z:  played 25 times, an EMPTY Main 1 waiting for a slot.
    #   E:  played once, an EMPTY Main 1.
    for g in ['D', 'Y', 'Z', 'E']:
        game(g)
    k = c - 2
    for i in range(1, k + 1):
        game(f'M{i}')
        history(f'M{i}', 3, i + 1)
    history('Z', 25, 1)
    history('E', 1, 1)
    d_table = live_table('D', 'Main 1', 6, 300)
    m_tables = {i: live_table(f'M{i}', 'Main 1', 6, 200 - i) for i in range(1, k + 1)}
    young = live_table('Y', 'Main 1', 6, 2)
    z_main = empty_table('Z', 'Main 1')
    e_main = empty_table('E', 'Main 1')
    # Popularity as 20261129225316 backfills it (and the seat trigger keeps it).
    q("""INSERT INTO cash_game_human_days(game_id, day, human_tables, last_human_at)
          SELECT t.cluster_id, (t.last_human_seen_at AT TIME ZONE 'America/Chicago')::date, count(*)::integer,
                 max(t.last_human_seen_at)
            FROM tables t
           WHERE t.cluster_id IS NOT NULL AND t.tournament_id IS NULL AND t.last_human_seen_at IS NOT NULL
           GROUP BY 1, 2 ON CONFLICT DO NOTHING;""")
    floor_clock_passes()
    check(census() == c, f'the floor holds {c} of {c} counted tables')
    worst = q('SELECT table_id FROM public.fn_cash_hourly_slot_plan() WHERE occupied ORDER BY n DESC LIMIT 1;')
    check(worst == young, 'the 2-minute-old table of a game nobody plays ranks worst')

    # 2. RED before.
    check(yields(e_main) == 't' and yields(z_main) == 't',
          'before: at a full cap an empty table may push the 2-minute-old table past the cap')

    # Drift fails closed.
    fa = q("SELECT pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure);")
    q(fa.replace('WITH beat AS (', 'WITH beat AS  (', 1))
    err = attempt(text)
    check(err is not None and 'slot_settle_predecessor_changed:fn_cash_hourly_feeder_admissible(uuid)' in err,
          'a drifted predecessor fails closed')
    check(q("SELECT to_regprocedure('public.fn_cash_hourly_table_settle()') IS NULL;") == 't',
          'the refused install left nothing behind')
    q(fa)

    # 3. Apply the candidate.
    q(text)
    check(q("SELECT public.fn_cash_hourly_table_settle() = interval '30 minutes';") == 't',
          'after: the settle time is thirty minutes, in one function')
    check(q(f"SELECT settled FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{young}';") == 'f'
          and q(f"SELECT settled FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{d_table}';") == 't',
          'after: the plan marks the 2-minute-old table unsettled and the 300-minute-old one settled')
    check(yields(e_main) == 'f' and yields(z_main) == 'f',
          'GREEN: no empty table may push a table that opened 2 minutes ago past the cap')
    for sig, digest in untouched.items():
        check(q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));") == digest, f'{sig} is untouched')

    # Once YOUNG has run its thirty minutes, rank applies as before.
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '31 minutes' WHERE id = '{young}';")
    check(q(f"SELECT settled FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{young}';") == 't',
          'after thirty minutes the young table is settled')
    check(yields(e_main) == 't' and yields(z_main) == 't', '... and an empty table that outranks it may take its slot')
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '2 minutes' WHERE id = '{young}';")

    # 4. The drain is untouched: over the cap it still takes the worst ranked
    # table, even a young one, never a more played game's settled table.
    over = live_table('M1', 'Feeder', 6, 120, role='feeder', main_index=None)
    check(census() == c + 1, 'one table over the cap (the hour stepped down, say)')
    check(drain() == young, 'the drain still takes the worst ranked table, young or not')
    check(excess(young) and not excess(d_table) and not excess(over),
          'a more played settled table is never closed to keep a young table of a game nobody plays')
    q(f"UPDATE table_seats SET left_at = clock_timestamp() WHERE table_id = '{over}';")
    check(census() == c, 'back to a full cap')

    # 5. The feeder opener's ranked branch asks the same question.
    beat(True)
    floor_clock_passes()
    check(not feeder_ok('Z'), "the most played game may not open its next table over the young worst table")
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '31 minutes' WHERE id = '{young}';")
    floor_clock_passes()
    check(feeder_ok('Z'), '... and may once that table has run thirty minutes')

    # 6. ACLs, probes, live-proof, replay.
    for fn in ['fn_cash_hourly_slot_plan()', 'fn_cash_hourly_table_settle()']:
        for role in ['anon', 'authenticated']:
            check(q(f"SELECT has_function_privilege('{role}', 'public.{fn}', 'EXECUTE');") == 'f', f'{fn} private from {role}')
        check(q(f"SELECT has_function_privilege('service_role', 'public.{fn}', 'EXECUTE');") == 't',
              f'{fn} executable by service_role')
    for fn in ['fn_cash_hourly_slot_plan', 'fn_cash_hourly_table_settle', 'fn_cash_hourly_feeder_admissible']:
        check(text.count(f'-- @probe-for: public.{fn}\nDO $probe$') == 1, f'{fn} is probed before commit')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', text, re.M)
    check(m is not None and q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    replay = attempt(text)
    check(replay is not None and 'slot_settle_predecessor_changed' in replay, 're-applying the migration fails closed')
    print({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;')})
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    import shutil
    shutil.rmtree(w, ignore_errors=True)
