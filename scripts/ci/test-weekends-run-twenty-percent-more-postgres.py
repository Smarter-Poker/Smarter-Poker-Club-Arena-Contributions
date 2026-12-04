#!/usr/bin/env python3
"""WEEKENDS RUN AT MOST 20% MORE CASH TABLES (20261204021701), proved on a disposable PostgreSQL.

Dan 2026-12-03: "NO WEEKEND CAN INCREASE BY UP TO 20% FROM WHAT IT CURRENTLY IS AT NOW
FOR THE MONDAY - THURSDAY" / "DON'T GO NUTS AND ADD A SHIT TON OF TABLES ON THE WEEKEND".

Installs fn_cash_hourly_table_range exactly as 20261203194215 wrote it (production's
live body), then proves:
1. The pinned preimage MD5 equals that installed function (production 64da1477).
2. RED before: a Saturday 9 PM ran 10 tables against a weekday 7 (+43%).
3. GREEN after: every weekday quarter-hour is unchanged; every Saturday and Sunday
   quarter-hour is at most 1.2x the same weekday quarter-hour and every whole hour
   equals floor(weekday x 1.2); the weekday/weekend boundaries and both DST Sundays
   hold; grants unchanged; @live-proof TRUE; a replay fails closed.
No production connection is made.
"""
import math, os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
ORIGINAL = MIG / '20261203194215_cash_tables_follow_human_play.sql'
CANDIDATE = MIG / '20261204021701_weekends_run_twenty_percent_more_cash_tables.sql'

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
w = P(tempfile.mkdtemp(prefix='hc-wk20-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []
WD_HI = [5, 4, 4, 3, 3, 3, 3, 3, 3, 4, 4, 4, 5, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 6]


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


def cap(local):
    return int(q(f"SELECT table_cap FROM public.fn_cash_hourly_table_range(timestamp '{local}' AT TIME ZONE 'America/Chicago');"))


def quarters():
    for h in range(24):
        for m in (5, 20, 35, 50):
            yield f'{h:02d}:{m:02d}'


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q("DO $$ BEGIN CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; "
      "EXCEPTION WHEN duplicate_object THEN NULL; END $$;")
    text = ORIGINAL.read_text()
    start = text.index('CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(')
    grant = 'GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;'
    q(text[start:text.index(grant, start) + len(grant)])

    cand = CANDIDATE.read_text()
    pinned = re.search(r"IS DISTINCT FROM '([0-9a-f]{32})'", cand).group(1)
    got = q("SELECT md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure));")
    check(got == pinned == '64da147729998e7bf3f9994742c6cd9c', 'preimage digest matches production (64da1477)')
    before_wd = {t: cap(f'2026-12-02 {t}') for t in quarters()}  # Wednesday
    check(cap('2026-12-05 21:05') == 10 and before_wd['21:05'] == 7, 'before: Saturday 9 PM ran 10 tables against a weekday 7')

    q(cand)

    for t in quarters():
        wd = cap(f'2026-12-02 {t}')
        check(wd == before_wd[t], f'weekday {t} unchanged ({wd})')
        for day in ('2026-12-05', '2026-12-06'):
            we = cap(f'{day} {t}')
            check(we <= math.floor(wd * 1.2), f'{day} {t} at most 20% over the weekday ({we} <= floor({wd} x 1.2))')
    for h in range(24):
        for day in ('2026-12-05', '2026-12-06'):
            check(cap(f'{day} {h:02d}:50') == math.floor(WD_HI[h] * 1.2), f'{day} {h:02d}:00 settles at floor(weekday x 1.2)')
    check(sum(math.floor(x * 1.2) for x in WD_HI) == 125, 'weekend table-hours are 125 (were 156; weekday 112)')
    check(cap('2026-12-04 23:50') == 6, 'Friday 11 PM is a weekday hour')
    check(cap('2026-12-07 00:50') == 5, 'Sunday night past midnight (Monday 12 AM) is a weekday hour')
    for day in ('2027-03-14', '2027-11-07'):
        hours = q("SELECT count(DISTINCT local_hour) FROM generate_series("
                  f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                  "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(int(hours) in (23, 24), f'{day} (DST) still reads its local hours ({hours})')
        top = q("SELECT max(r.table_cap) FROM generate_series("
                f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(int(top) == 8, f'{day} (a Sunday) peaks at 8 tables')
    check(q("SELECT has_function_privilege('anon', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE');") == 'f',
          'anon still cannot execute the range')
    check(q("SELECT has_function_privilege('service_role', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE');") == 't',
          'service_role still executes the range')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', cand, re.M)
    check(m is not None and q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    try:
        q(cand)
        refused = False
    except RuntimeError as e:
        refused = 'weekends_twenty_percent_predecessor_changed' in str(e)
    check(refused, 'a replay fails closed on the changed preimage')
    print(f'ALL {len(passed)} CHECKS PASSED')
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w, ignore_errors=True)
