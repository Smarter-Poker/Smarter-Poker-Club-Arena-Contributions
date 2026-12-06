#!/usr/bin/env python3
"""THE WEEKDAY EARLY MORNING RUNS TWO CASH TABLES (20261205234624), proved on a disposable PostgreSQL.

Installs fn_cash_hourly_table_range exactly as 20261204021701 wrote it (production's
live body, md5 18a8d1fc), then proves:
1. The pinned preimage MD5 equals that installed function.
2. RED before: a weekday 06:30 ran 3 tables.
3. GREEN after: weekday 05:00-08:59 settle at 2 (05:00 steps down from 3 over four
   quarters); every other weekday quarter-hour is unchanged; every Saturday and
   Sunday quarter-hour is at most floor(weekday x 1.2) and every whole hour equals
   floor(new weekday x 1.2) (Dan's 2026-12-03 rule, kept exactly); minimums never
   exceed caps; both DST Sundays hold; grants unchanged; @live-proof TRUE; a replay
   fails closed.
No production connection is made.
"""
import math, os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
PREDECESSOR = MIG / '20261204021701_weekends_run_twenty_percent_more_cash_tables.sql'
CANDIDATE = MIG / '20261205234624_weekday_early_morning_runs_two_cash_tables.sql'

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
w = P(tempfile.mkdtemp(prefix='hc-early2-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []
OLD_HI = [5, 4, 4, 3, 3, 3, 3, 3, 3, 4, 4, 4, 5, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 6]
NEW_HI = [5, 4, 4, 3, 3, 2, 2, 2, 2, 4, 4, 4, 5, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 6]
LOWERED = {5, 6, 7, 8}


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
    check(got == pinned == '18a8d1fc67d8043da6f856ecd48a47cf', 'preimage digest matches production (18a8d1fc)')
    before = {(d, t): cap(f'{d} {t}') for d in ('2026-12-09', '2026-12-12', '2026-12-13') for _, t in quarters()}
    check(before[('2026-12-09', '06:35')] == 3, 'before: a weekday 6 AM ran 3 tables')

    q(cand)

    for h, t in quarters():
        wd = cap(f'2026-12-09 {t}')
        lo, hi = rng(f'2026-12-09 {t}')
        check(lo <= hi, f'weekday {t} minimum {lo} <= cap {hi}')
        if h in LOWERED:
            check(wd <= 3 and wd >= 2, f'weekday {t} is between 2 and 3 ({wd})')
        else:
            check(wd == before[('2026-12-09', t)], f'weekday {t} unchanged ({wd})')
        for day in ('2026-12-12', '2026-12-13'):
            we = cap(f'{day} {t}')
            check(we <= math.floor(wd * 1.2), f'{day} {t} at most 20% over the weekday ({we} <= floor({wd} x 1.2))')
    for h in LOWERED:
        check(cap(f'2026-12-09 {h:02d}:50') == 2, f'weekday {h:02d}:00 settles at 2 tables')
        check(rng(f'2026-12-09 {h:02d}:50')[0] == 1, f'weekday {h:02d}:00 minimum is 1')
    check([cap(f'2026-12-09 05:{m:02d}') for m in (5, 20, 35, 50)] == [3, 2, 2, 2], '05:00 steps 3 -> 2 across its quarters (05:00-05:14 still 3)')
    check(cap('2026-12-09 04:50') == 3 and cap('2026-12-09 03:50') == 3, '03:00-04:59 keep 3 tables')
    check(cap('2026-12-09 09:05') == 4, '09:00 rises straight back to 4')
    for h in range(24):
        check(cap(f'2026-12-09 {h:02d}:50') == NEW_HI[h], f'weekday {h:02d}:00 settles at {NEW_HI[h]}')
        for day in ('2026-12-12', '2026-12-13'):
            check(cap(f'{day} {h:02d}:50') == math.floor(NEW_HI[h] * 1.2), f'{day} {h:02d}:00 settles at floor(weekday x 1.2)')
    check(sum(NEW_HI) == 108 and sum(OLD_HI) == 112, 'weekday table-hours are 108 (were 112)')
    check(sum(math.floor(x * 1.2) for x in NEW_HI) == 121, 'weekend table-hours are 121 (were 125)')
    check(cap('2026-12-11 23:50') == 6 and cap('2026-12-14 00:50') == 5, 'weekday/weekend boundaries hold')
    for day in ('2027-03-14', '2027-11-07'):
        hours = q("SELECT count(DISTINCT local_hour) FROM generate_series("
                  f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                  "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(int(hours) in (23, 24), f'{day} (DST) still reads its local hours ({hours})')
        top = q("SELECT max(r.table_cap) || ',' || min(r.table_cap) FROM generate_series("
                f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(top == '8,2', f'{day} (a Sunday) runs 2 to 8 tables ({top})')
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
        refused = 'early_morning_two_tables_predecessor_changed' in str(e)
    check(refused, 'a replay fails closed on the changed preimage')
    print(f'ALL {len(passed)} CHECKS PASSED')
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w, ignore_errors=True)
