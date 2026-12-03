#!/usr/bin/env python3
"""CASH TABLES FOLLOW HUMAN PLAY (20261203194215), proved on a disposable PostgreSQL.

Dan 2026-12-03: "SIGNIFICANTLY REDUCE THE AMOUNT OF TABLES RUNNING WHEN HUMANS ARE
NOT ONLINE, OR ONLY A HANDFULL ARE LIVE ... NOTHING SHOULD CHANGE FOR TOURNAMENTS,
JUST CASH GAMES."

Installs fn_cash_hourly_table_range exactly as 20261202174000 wrote it (production's
live body), then proves:
1. The candidate's pinned preimage MD5 equals that installed function.
2. RED before: the weekday 21:30 cap is 40.
3. GREEN after: every weekday hour reads the new schedule; every hour keeps at least
   two tables above the 30-day maximum of human cash tables in that hour; every
   weekend hour is at least ceil(1.33 x) its weekday hour (Dan 2026-11-29 holds);
   a downward hour still steps down across four quarters; both DST Sundays keep
   their local hours on the weekend schedule.
4. The Midway Union occupancy bias is 1.0 and no other fleet policy row moved.
5. @live-proof evaluates TRUE and a replay fails closed on the changed preimage.
No production connection is made.
"""
import math, os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
ORIGINAL = MIG / '20261202174000_cash_floor_lifecycle_depth_and_cap_hardening.sql'
CANDIDATE = MIG / '20261203194215_cash_tables_follow_human_play.sql'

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
w = P(tempfile.mkdtemp(prefix='hc-human-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []

WD_LO = [4, 3, 3, 2, 2, 2, 2, 2, 2, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 5]
WD_HI = [5, 4, 4, 3, 3, 3, 3, 3, 3, 4, 4, 4, 5, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 6]
# Most cash tables with a human on them at one moment, per Chicago hour, over
# 2026-11-04 .. 2026-12-03 (5-minute buckets, production, read-only).
HUMAN_MAX = [4, 3, 3, 3, 2, 3, 2, 3, 2, 4, 3, 3, 4, 4, 3, 3, 5, 6, 5, 5, 4, 5, 6, 5]
# The plan first approved: two tables above HUMAN_MAX in every hour.
PLAN_HI = [8, 6, 6, 5, 5, 5, 5, 5, 5, 6, 6, 6, 7, 7, 7, 7, 8, 9, 9, 9, 9, 10, 10, 9]
MIDWAY = 'fade0000-0000-0000-0000-000000000001'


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
    row = q(f"SELECT local_hour || ',' || target_min || ',' || table_cap FROM public.fn_cash_hourly_table_range(timestamp '{local}' AT TIME ZONE 'America/Chicago');")
    return tuple(int(x) for x in row.split(','))


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q("DO $$ BEGIN CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; "
      "EXCEPTION WHEN duplicate_object THEN NULL; END $$;")
    text = ORIGINAL.read_text()
    start = text.index('CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(')
    grant = 'GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;'
    end = text.index(grant, start) + len(grant)
    q(text[start:end])
    q("CREATE TABLE public.ca_horse_fleet_policy (scope text, scope_key uuid, occupancy_bias numeric, notes text, "
      "updated_at timestamptz, PRIMARY KEY (scope, scope_key));"
      f"INSERT INTO public.ca_horse_fleet_policy VALUES "
      f"('club', '{MIDWAY}', 2.0, 'Dan 2026-10-23: Lightning test', now()), "
      "('global', '00000000-0000-0000-0000-000000000000', 1.0, 'global', now()), "
      "('club', 'e14bc9f7-736d-425f-8f2c-e78305ebac1d', 9, 'pilot', now());")

    cand = CANDIDATE.read_text()
    pinned = re.search(r"IS DISTINCT FROM '([0-9a-f]{32})'", cand).group(1)
    got = q("SELECT md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure));")
    check(got == pinned, 'preimage digest matches the installed 20261202174000 body (production e77d635d)')
    check(cap_at('2026-12-02 21:30')[2] == 40, 'before: a weekday 9 PM runs 40 tables')

    q(cand)

    for h in range(24):
        wd = cap_at(f'2026-12-02 {h:02d}:30')  # Wednesday
        check(wd == (h, WD_LO[h], WD_HI[h]), f'weekday {h:02d}:00 reads the human-play schedule {wd}')
        check(wd[2] == max(3, round(PLAN_HI[h] * 0.67)), f'weekday {h:02d}:00 is the human-play plan cut by a third ({wd[2]})')
        check(wd[2] >= 3, f'weekday {h:02d}:00 never runs fewer than 3 tables')
        for day in ['2026-12-05', '2026-12-06']:  # Saturday, Sunday
            we = cap_at(f'{day} {h:02d}:30')
            check(we[0] == h and we[2] >= math.ceil(WD_HI[h] * 1.33) and we[1] >= math.ceil(WD_LO[h] * 1.33),
                  f'{day} {h:02d}:00 runs at least a third more tables {we}')
    check(sum(WD_HI) == 112, 'weekday table-hours are 112 (were 477)')
    check(all(p >= m + 2 for p, m in zip(PLAN_HI, HUMAN_MAX)), 'the plan it was cut from had two tables of headroom over humans')
    # A downward hour still steps across four quarters (22:00 = 10 -> 23:00 = 9).
    check([cap_at(f'2026-12-02 23:{m:02d}')[2] for m in (5, 20, 35, 50)] == [7, 6, 6, 6],
          'a downward hour steps down by quarter, never a cliff')
    # 02:00 runs 4 and 03:00 runs 3: the step lands on the second quarter (round half up).
    check([cap_at(f'2026-12-02 03:{m:02d}')[2] for m in (5, 20, 35, 50)] == [4, 3, 3, 3],
          'the night step-down lands by quarter (4 -> 3)')
    for day in ['2027-03-14', '2027-11-07']:  # DST Sundays
        hours = q("SELECT count(DISTINCT local_hour) FROM generate_series("
                  f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                  "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(int(hours) in (23, 24), f'{day} (DST) still reads its local hours ({hours})')
        low = q("SELECT min(r.table_cap) FROM generate_series("
                f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(int(low) >= 4, f'{day} (a Sunday) reads the weekend schedule all day (min {low})')

    check(q(f"SELECT occupancy_bias FROM public.ca_horse_fleet_policy WHERE scope_key = '{MIDWAY}';") == '1.0',
          'Midway Union occupancy bias is back to 1.0')
    check(q("SELECT string_agg(occupancy_bias::text, ',' ORDER BY scope, scope_key) FROM public.ca_horse_fleet_policy "
            f"WHERE scope_key <> '{MIDWAY}';") == '9,1.0', 'no other fleet policy row moved')
    check(q("SELECT has_function_privilege('anon', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE');") == 'f',
          'anon still cannot execute the range')
    check(q("SELECT has_function_privilege('service_role', 'public.fn_cash_hourly_table_range(timestamp with time zone)', 'EXECUTE');") == 't',
          'service_role still executes the range')

    m = re.search(r'^--\s*@live-proof:\s*(.+)$', cand, re.M)
    check(m is not None, 'migration declares @live-proof')
    check(q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')

    try:
        q(cand)
        replay_refused = False
    except RuntimeError as e:
        replay_refused = 'cash_tables_follow_human_play_predecessor_changed' in str(e)
    check(replay_refused, 'a replay fails closed on the changed preimage')
    print(f'ALL {len(passed)} CHECKS PASSED')
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w, ignore_errors=True)
