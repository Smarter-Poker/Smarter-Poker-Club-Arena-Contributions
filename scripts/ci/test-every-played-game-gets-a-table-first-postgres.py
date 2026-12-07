#!/usr/bin/env python3
"""EVERY PLAYED GAME GETS A TABLE BEFORE ANY GAME GETS TWO (20261205145812), proved on PG.

Rebuilds production's exact cash-floor chain through 20261203014500 on a disposable
PostgreSQL instance (by running the round-2 proof's own setup, then the round-2
candidate verbatim), reproduces the 2026-12-05 08:56 Chicago floor (cap 3, all three
tables one game, PLO5 1/2 Madness), proves it RED, applies 20261205145812 verbatim,
and proves GREEN:
1. The candidate's preimage MD5 guard accepts the installed chain (so the chain is
   production's).
2. Before: the most played game's 3rd table outranks the next game's FIRST table;
   the Hold'em first table does not yield, and nothing drains.
3. After: both other played games' first tables yield, the admission door allows
   them, the most played game's next table does not get a feeder, and as each
   first table opens the drain picks that game's newest extra table.
4. A game no person played in 30 days never displaces a played game's table.
5. At cap 2 the least played of three first tables drains.
6. @live-proof evaluates TRUE and replay fails closed on the changed preimage.
No production connection is made.
"""
import json, pathlib, re, textwrap

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
ROUND2_PROOF = ROOT / 'scripts/ci/test-cash-floor-round2-postinstall-hardening-postgres.py'
ROUND2_MIG = MIG / '20261203014500_cash_floor_round2_postinstall_hardening.sql'
CANDIDATE = MIG / '20261205145812_every_played_game_gets_a_table_before_any_game_gets_two.sql'
SETUP_END = '    # 1. Verify ALL 4 pinned preimage MD5s in 20261203014500 match the installed chain verbatim.'

src = ROUND2_PROOF.read_text()
head, body = src.split('\ntry:\n', 1)
if SETUP_END not in body:
    raise SystemExit('Round-2 proof changed its setup marker; requalify this proof')
setup = textwrap.dedent(body.split(SETUP_END, 1)[0])
ns = {'__file__': str(ROUND2_PROOF), '__name__': 'every_played_game_setup'}
exec(compile(head.replace('hc-p2-', 'hc-epg-'), str(ROUND2_PROOF), 'exec'), ns)
q, check, attempt, uid, game, live_table, empty_table, floor_clock_passes, beat, feeder_ok = (
    ns[k] for k in ['q', 'check', 'attempt', 'uid', 'game', 'live_table', 'empty_table',
                    'floor_clock_passes', 'beat', 'feeder_ok'])
run, PG, w, passed, set_range_to_fixed = ns['run'], ns['PG'], ns['w'], ns['passed'], ns['set_range_to_fixed']
HOST = 'fade0000-0000-0000-0000-000000000001'


def played(name, tables_7d, tables_30d_extra=0):
    g = uid(name)
    q(f"UPDATE public.cash_games SET club_id = '{HOST}', union_id = '{HOST}' WHERE id = '{g}';")
    if tables_7d:
        q(f"INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at) "
          f"VALUES('{g}', (now() AT TIME ZONE 'America/Chicago')::date, {tables_7d}, now());")
    if tables_30d_extra:
        q(f"INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at) "
          f"VALUES('{g}', (now() AT TIME ZONE 'America/Chicago')::date - 20, {tables_30d_extra}, now() - interval '20 days');")


def plan(table, col):
    return q(f"SELECT {col} FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{table}';")


def drain():
    return q('SELECT public.fn_cash_hourly_table_drain_candidate();')


def allowed(table):
    return q(f"SELECT allowed FROM public.fn_cash_hourly_table_admissions() WHERE table_id = '{table}';")


def gone(table):
    q(f"DELETE FROM public.table_seats WHERE table_id = '{table}'; DELETE FROM public.tables WHERE id = '{table}';")


try:
    exec(compile(setup, str(ROUND2_PROOF), 'exec'), ns)
    # The round-2 candidate verbatim: the chain now stands where production stands.
    q(ROUND2_MIG.read_text())

    cand_sql = CANDIDATE.read_text()
    pins = re.findall(r"IS DISTINCT FROM '([0-9a-f]{32})'", cand_sql)
    check(len(pins) == 2, f'candidate pins both predecessors (got {len(pins)})')
    check(q("SELECT md5(pg_get_functiondef('public.fn_cash_hourly_slot_plan()'::regprocedure));") == pins[0],
          'slot plan preimage equals the installed (production) chain')
    check(q("SELECT md5(pg_get_functiondef('public.fn_cash_hourly_feeder_admissible(uuid)'::regprocedure));") == pins[1],
          'feeder door preimage equals the installed (production) chain')

    # The 2026-12-05 08:56 floor: cap 3, PLO5 1/2 Madness holds all three tables.
    q("DELETE FROM public.table_seats; DELETE FROM public.tables; DELETE FROM public.cash_game_human_days; "
      "DELETE FROM public.cash_games; DELETE FROM public.cash_game_waitlist; DELETE FROM public.cash_hourly_table_starts;")
    set_range_to_fixed(3)
    beat(True)
    floor_clock_passes()
    game('madness'); played('madness', 27, 61)
    game('nlh05'); played('nlh05', 25, 36)
    game('nlh12'); played('nlh12', 12, 25)
    game('cold'); played('cold', 0)
    m1 = live_table('madness', 'm1', 6, 300, 'main', 1)
    m2 = live_table('madness', 'm2', 6, 200, 'main', 2)
    m3 = live_table('madness', 'm3', 5, 100, 'feeder', None)
    e05 = empty_table('nlh05', 'e05')
    e12 = empty_table('nlh12', 'e12')
    ecold = empty_table('cold', 'ecold')

    # RED on production's functions.
    check(plan(e05, 'yields') == 'f', "before: Hold'em's first table does not yield to Madness's 3rd table")
    check(plan(e12, 'yields') == 'f', "before: the second Hold'em game's first table does not yield either")
    check(drain() == '', 'before: nothing drains, one game keeps the whole floor')

    q(cand_sql)

    # GREEN.
    check(plan(m1, 'n') == '1', "after: the most played game keeps its first table at rank 1")
    check(plan(m2, 'deep') == 't' and plan(m3, 'deep') == 't', "after: a game's 2nd and 3rd tables are extra (deep)")
    check(plan(e05, 'yields') == 't', "after: NLH 0.05/0.10's first table yields for a slot")
    check(plan(e12, 'yields') == 't', "after: NLH 1/2's first table yields for a slot")
    check(plan(ecold, 'yields') == 'f', 'after: a game nobody played in 30 days never takes a played table slot')
    check(allowed(e05) == 't', "after: the admission door lets the Hold'em first table start")
    check(not feeder_ok('madness'), "after: Madness gets no 4th table while another played game has none")

    # NLH 0.05/0.10 starts: the floor is one over, and Madness's newest extra table drains.
    n05 = live_table('nlh05', 'n05', 6, 90, 'main', 1)
    gone(e05)
    check(plan(n05, 'n') == '2', "after: the new Hold'em table ranks 2nd (a first table)")
    check(drain() == m3, "after: Madness's newest extra table (its 3rd) is the one that drains")
    gone(m3)
    check(drain() == '', 'after: back at cap, nothing else drains')
    check(plan(e12, 'yields') == 't', "after: NLH 1/2's first table still outranks Madness's 2nd table")

    # NLH 1/2 starts: Madness's 2nd table drains. One table per played game.
    n12 = live_table('nlh12', 'n12', 6, 80, 'main', 1)
    gone(e12)
    check(drain() == m2, "after: Madness's 2nd table drains for NLH 1/2's first")
    gone(m2)
    check(drain() == '', 'after: PLO5 Madness, NLH 0.05/0.10 and NLH 1/2 hold one table each; nothing drains')
    check(plan(ecold, 'yields') == 'f', 'after: the unplayed game still never displaces a played game')

    # Cap 2: the least played first table drains.
    set_range_to_fixed(2)
    check(drain() == n12, 'after: at cap 2 the least played of the three first tables (NLH 1/2) drains')

    # A human at a table is never the drain (census, unchanged): put a person on NLH 1/2.
    q("INSERT INTO public.profiles(id, is_horse) VALUES(md5('person-1')::uuid, false) ON CONFLICT DO NOTHING;")
    q(f"ALTER TABLE public.table_seats DISABLE TRIGGER roster_guard; "
      f"UPDATE public.table_seats SET left_at = now() WHERE table_id = '{n12}' AND seat_number = 6; "
      f"INSERT INTO public.table_seats(table_id, user_id, seat_number) VALUES('{n12}', md5('person-1')::uuid, 6); "
      f"ALTER TABLE public.table_seats ENABLE TRIGGER roster_guard;")
    check(drain() != n12, 'after: a table with a person on it is never drained')

    m = re.search(r'^--\s*@live-proof:\s*(.+)$', cand_sql, re.M)
    check(m is not None, 'migration declares @live-proof')
    check(q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    err = attempt(cand_sql)
    check(err is not None and 'every_played_game_first_predecessor_changed' in err,
          're-applying the migration fails closed on the changed preimage')

    print(json.dumps({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;')}))
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    import shutil
    shutil.rmtree(w, ignore_errors=True)

# THE RULED 1/2 GAMES ALWAYS RUN (20261207060332) builds on this chain.
import subprocess as _subprocess, sys as _sys
_subprocess.run([_sys.executable, '-B', str(ROOT / 'scripts/ci/test-the-ruled-half-games-always-run-postgres.py')], check=True)
