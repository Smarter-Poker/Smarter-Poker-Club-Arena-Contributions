#!/usr/bin/env python3
"""CASH CAPS FOLLOW HUMAN PLAY, ROUND 3 (20261207045821), proved on a disposable PostgreSQL.

Installs fn_cash_hourly_table_range exactly as 20261205234624 wrote it (production's
live body, md5 9c52022e), then proves:
1. The pinned preimage MD5 equals that installed function.
2. RED before: a weekday 21:00 ran 7 tables and a Saturday 21:00 ran 8.
3. GREEN after: every weekday hour settles on the new schedule (04:00-08:59 two,
   every other hour four; 86 table-hours, was 108); no quarter hour of any day is
   above its old value except 03:00-03:59, which rises from 3 to 4 so the two
   ruled 1/2 games and two games chosen by human play all fit; the lowest cap of
   the week is still 2
   (the engine floor constants are tied to it); every minimum is one below its
   settled cap and never above the cap; Saturday and Sunday equal the weekday
   schedule and never exceed floor(weekday x 1.2); downward hours still step at
   the quarter; both DST Sundays hold; grants unchanged; @live-proof TRUE; a
   replay fails closed.
No production connection is made.
"""
import math, os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
PREDECESSOR = MIG / '20261205234624_weekday_early_morning_runs_two_cash_tables.sql'
CANDIDATE = MIG / '20261207045821_cash_caps_follow_human_play_round_three.sql'

if os.environ.get('PG_BIN'):
    PG = P(os.environ['PG_BIN'])
elif os.uname().sysname == 'Darwin':
    PG = P('/opt/homebrew/opt/postgresql@17/bin')
else:
    installed = sorted(P('/usr/lib/postgresql').glob('*/bin'),
                       key=lambda p: int(p.parent.name) if p.parent.name.isdigit() else -1, reverse=True)
    PG = next((p for p in [P('/usr/lib/postgresql/17/bin'), *installed] if (p / 'initdb').is_file()), None)
    if PG is None:
        raise SystemExit('PostgreSQL server binaries unavailable; provide PG_BIN')

parent = P(os.environ.get('TMPDIR', str(ROOT / 'work')))
parent.mkdir(exist_ok=True)
w = P(tempfile.mkdtemp(prefix='hc-round3-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []
OLD_HI = [5, 4, 4, 3, 3, 2, 2, 2, 2, 4, 4, 4, 5, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 6]
NEW_HI = [4, 4, 4, 4, 2, 2, 2, 2, 2, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4]
RAISED = {3}  # 03:00-03:59 rises from 3 to 4 (see the migration header)
DAYS = ('2026-12-09', '2026-12-12', '2026-12-13')  # Wednesday, Saturday, Sunday


def run(args, sql=None):
    r = subprocess.run([str(x) for x in args], input=sql, text=True, capture_output=True, env=env, timeout=90)
    if r.returncode:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout.strip()


def q(sql):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-U', 'postgres', '-d', 'postgres'], sql)


def check(ok, label):
    if not ok:
        raise AssertionError(label)
    passed.append(label)
    print('PASS', label, flush=True)


def rng(local):
    a, b = q(f"SELECT target_min || ',' || table_cap FROM public.fn_cash_hourly_table_range(timestamp '{local}' AT TIME ZONE 'America/Chicago');").split(',')
    return int(a), int(b)


def cap(local):
    return rng(local)[1]


def quarters():
    for h in range(24):
        for m in (5, 20, 35, 50):
            yield h, f'{h:02d}:{m:02d}'


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q("DO $$ BEGIN CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; "
      "EXCEPTION WHEN duplicate_object THEN NULL; END $$;")
    text = PREDECESSOR.read_text()
    start = text.index('CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(')
    grant = 'GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;'
    q(text[start:text.index(grant, start) + len(grant)])

    cand = CANDIDATE.read_text()
    pinned = re.search(r"IS DISTINCT FROM '([0-9a-f]{32})'", cand).group(1)
    got = q("SELECT md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure));")
    check(got == pinned == '9c52022e3625be096810b02c658d6f2f', 'preimage digest matches production (9c52022e)')
    before = {(d, t): cap(f'{d} {t}') for d in DAYS for _, t in quarters()}
    check(before[('2026-12-09', '21:05')] == 7, 'before: a weekday 9 PM ran 7 tables')
    check(before[('2026-12-12', '21:05')] == 8, 'before: a Saturday 9 PM ran 8 tables')

    q(cand)

    lowest = 99
    for h, t in quarters():
        lo, wd = rng(f'2026-12-09 {t}')
        lowest = min(lowest, wd)
        check(lo <= wd, f'weekday {t} minimum {lo} <= cap {wd}')
        if h in RAISED:
            check(wd == 4 and before[('2026-12-09', t)] in (3, 4), f'weekday {t} runs 4 (was 3 after its first quarter)')
        else:
            check(wd <= before[('2026-12-09', t)], f'weekday {t} is not above its old cap ({wd} <= {before[("2026-12-09", t)]})')
        for day in ('2026-12-12', '2026-12-13'):
            wlo, we = rng(f'{day} {t}')
            lowest = min(lowest, we)
            check(wlo <= we, f'{day} {t} minimum {wlo} <= cap {we}')
            check(we <= math.floor(wd * 1.2), f'{day} {t} at most 20% over the weekday ({we} <= floor({wd} x 1.2))')
            check(we == wd, f'{day} {t} runs the weekday number ({we})')
            if h in RAISED:
                check(we == 4 and before[(day, t)] in (3, 4), f'{day} {t} runs 4 (was 3 after its first quarter)')
            else:
                check(we <= before[(day, t)], f'{day} {t} is not above its old cap ({we} <= {before[(day, t)]})')
    check(lowest == 2, 'the lowest cap of the week is still 2 (FLEET_FLOOR_TABLES and NIGHT_MIN_OPEN_TABLES stay 2)')
    for h in range(24):
        for day in DAYS:
            lo, hi = rng(f'{day} {h:02d}:50')
            check(hi == NEW_HI[h], f'{day} {h:02d}:00 settles at {NEW_HI[h]} tables')
            check(lo == NEW_HI[h] - 1, f'{day} {h:02d}:00 minimum is {NEW_HI[h] - 1}')
    check(sum(NEW_HI) == 86 and sum(OLD_HI) == 108, 'weekday table-hours are 86 (were 108)')
    check(sum(math.floor(x * 1.2) for x in NEW_HI) == 86, 'weekend table-hours are 86 (were 121): floor(x 1.2) of 2 and 4 is 2 and 4')
    check(all(NEW_HI[h] == 2 for h in (4, 5, 6, 7, 8)) and all(NEW_HI[h] == 4 for h in range(24) if h not in (4, 5, 6, 7, 8)),
          'only 04:00-08:59 run 2 tables; every other hour runs 4')
    for day in DAYS:
        check([cap(f'{day} 04:{m:02d}') for m in (5, 20, 35, 50)] == [3, 3, 2, 2], f'{day} 04:00 steps 4 -> 3 -> 2 across its quarters (3 until 04:29, 2 from 04:30)')
        check([rng(f'{day} 04:{m:02d}')[0] for m in (5, 20, 35, 50)] == [2, 2, 1, 1], f'{day} 04:00 minimum steps 3 -> 2 -> 1')
    check(cap('2026-12-09 09:05') == 4 and cap('2026-12-09 03:50') == 4, '09:00 rises straight to 4 and 03:00 runs 4')
    check(cap('2026-12-11 23:50') == 4 and cap('2026-12-12 00:05') == 4 and cap('2026-12-14 00:05') == 4,
          'weekday/weekend boundaries hold')
    for day in ('2027-03-14', '2027-11-07'):
        hours = q("SELECT count(DISTINCT local_hour) FROM generate_series("
                  f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                  "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(int(hours) in (23, 24), f'{day} (DST) still reads its local hours ({hours})')
        top = q("SELECT max(r.table_cap) || ',' || min(r.table_cap) FROM generate_series("
                f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(top == '4,2', f'{day} (a Sunday) runs 2 to 4 tables ({top})')
    check(q("SELECT has_function_privilege('anon', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE');") == 'f',
          'anon still cannot execute the range')
    check(q("SELECT has_function_privilege('authenticated', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE');") == 'f',
          'authenticated still cannot execute the range')
    check(q("SELECT has_function_privilege('service_role', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE');") == 't',
          'service_role still executes the range')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', cand, re.M)
    check(m is not None and q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    print('POSTIMAGE', q("SELECT md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure));"))
    try:
        q(cand)
        refused = False
    except RuntimeError as e:
        refused = 'cash_caps_round_three_predecessor_changed' in str(e)
    check(refused, 'a replay fails closed on the changed preimage')
    print(f'ALL {len(passed)} CHECKS PASSED')
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w, ignore_errors=True)
