#!/usr/bin/env python3
"""WEEKENDS RUN A THIRD MORE CASH TABLES (20261129223443), proved on a disposable
PostgreSQL.

Dan 2026-11-29: "SATURDAY AND SUNDAY SHOULD ALWAYS HAVE MORE TABLES THEN WEEK DAYS
BE 33%."

Installs the original fn_cash_hourly_table_range exactly as 20261116153902 wrote
it, then proves:
1. The candidate's pinned preimage MD5 equals that installed function.
2. RED before: a Sunday hour has the same cap as the same Monday hour.
3. GREEN after: every hour of Saturday and Sunday (Chicago) has a cap and a
   minimum of at least ceil(1.33 x) the same weekday hour, every weekday hour
   is unchanged, Friday/Saturday nights past midnight are weekend hours, Sunday
   night past midnight is a weekday hour, and both DST days keep 24 local hours.
4. @live-proof evaluates TRUE and replay fails closed.
No production connection is made.
"""
import math, os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
ORIGINAL = MIG / '20261116153902_enforce_owner_hourly_cash_table_caps_with_human_expansion.sql'
CANDIDATE = MIG / '20261129223443_weekends_run_a_third_more_cash_tables.sql'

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
w = P(tempfile.mkdtemp(prefix='hc-wk-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []
WD_LO = [18, 15, 15, 12, 7, 5, 5, 7, 9, 10, 12, 13, 15, 15, 15, 15, 15, 18, 22, 25, 30, 30, 30, 25]
WD_HI = [25, 18, 18, 15, 10, 8, 7, 9, 11, 13, 16, 17, 17, 18, 18, 18, 20, 22, 30, 33, 40, 40, 40, 29]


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


def cap_at(local):
    """(local_hour, target_min, table_cap) for a Chicago wall-clock time."""
    row = q(f"SELECT local_hour || ',' || target_min || ',' || table_cap FROM public.fn_cash_hourly_table_range(timestamp '{local}' AT TIME ZONE 'America/Chicago');")
    return tuple(int(x) for x in row.split(','))


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q("DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;")
    text = ORIGINAL.read_text()
    start = text.index('CREATE FUNCTION public.fn_cash_hourly_table_range(')
    end = text.index('$fn$;', start) + len('$fn$;')
    q(text[start:end])
    # The admission-policy fingerprint is read by the live proof; give it the
    # shape production has so the proof's last term is meaningful here too.
    q("CREATE FUNCTION public.fn_lightning_admission_policy() RETURNS TABLE(fingerprint bigint, hourly_contract text, hourly_fingerprint bigint) "
      "LANGUAGE sql AS $$ SELECT 1::bigint, 'cash-hourly-tables/v1'::text, ('x'||left(md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure)),13))::bit(52)::bigint $$;")

    pinned = re.search(r"IS DISTINCT FROM '([0-9a-f]{32})'", CANDIDATE.read_text()).group(1)
    got = q("SELECT md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure));")
    check(got == pinned, 'preimage digest matches the installed 2026-11-16 schedule')

    check(cap_at('2026-11-29 16:10') == cap_at('2026-11-30 16:10'), 'before: Sunday 4 PM has the same cap as Monday 4 PM')

    q(CANDIDATE.read_text())

    # Weekday hours unchanged; weekend hours at least ceil(1.33x).
    for h in range(24):
        wd = cap_at(f'2026-11-25 {h:02d}:30')  # Wednesday
        check(wd == (h, WD_LO[h], WD_HI[h]), f'weekday {h:02d}:00 is unchanged {wd}')
        for day in ['2026-11-28', '2026-11-29']:  # Saturday, Sunday
            we = cap_at(f'{day} {h:02d}:30')
            check(we[0] == h and we[2] >= math.ceil(WD_HI[h] * 1.33) and we[1] >= math.ceil(WD_LO[h] * 1.33),
                  f'{day} {h:02d}:00 runs at least a third more tables {we}')
    check(cap_at('2026-11-29 16:10')[2] == 27, 'Sunday 4 PM cap is 27 (weekday 20)')
    check(cap_at('2026-11-28 01:30')[2] == 24, 'Friday night past midnight (Saturday 1 AM) is a weekend hour')
    check(cap_at('2026-11-30 01:30')[2] == 18, 'Sunday night past midnight (Monday 1 AM) is a weekday hour')
    check(cap_at('2026-11-27 23:30')[2] == 29, 'Friday 11 PM is a weekday hour')
    # DST: spring forward (Sunday 2027-03-14) and fall back (Sunday 2027-11-07).
    for day in ['2027-03-14', '2027-11-07']:
        hours = q("SELECT string_agg(DISTINCT local_hour::text, ',' ORDER BY local_hour::text) FROM generate_series("
                  f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                  "LATERAL public.fn_cash_hourly_table_range(g) r;")
        n = len(hours.split(','))
        check(n in (23, 24), f'{day} (DST) still reads its local hours ({n})')
        caps = q("SELECT bool_and(r.table_cap >= 10) FROM generate_series("
                 f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                 "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(caps == 't', f'{day} (a Sunday) reads the weekend schedule all day')

    m = re.search(r'^--\s*@live-proof:\s*(.+)$', CANDIDATE.read_text(), re.M)
    check(m is not None, 'migration declares @live-proof')
    check(q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    try:
        q(CANDIDATE.read_text())
        replay = None
    except RuntimeError as e:
        replay = str(e)
    check(replay is not None and 'weekend_cash_tables_predecessor_changed' in replay, 're-applying the migration fails closed')
    print({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;')})
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w)
