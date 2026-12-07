#!/usr/bin/env python3
"""THE CASH FLOOR FOLLOWS LIVE HUMANS (20261207164110), proved on a disposable PostgreSQL.

Installs fn_cash_hourly_table_range exactly as 20261207045821 wrote it (production's
live body, md5 9dd3a1ca) beside the columns of tables, table_seats and profiles
the rule reads and production's fn_cash_human_departure_dwell, then proves:
 1. The pinned preimage MD5 equals that installed function.
 2. OFF SWITCH: the rule installs OFF. As installed, with the row off, or with
    it missing, the range equals the old function at every quarter hour of a
    week and at the present moment, and the live cap returns its ceiling
    whatever the floor holds.
 3. Named instants away from the present read the schedule even when ON (every
    quarter hour of a week: local_hour, target_min and table_cap unchanged, so
    the ruled 1/2 games' 04:00-08:59 gate is untouched and weekends keep their
    ceiling).
 4. QUIET FLOOR: nobody on the cash floor runs 2, never fewer; a ceiling of 2 or
    less is never raised or lowered; Horses, tournament, Spin, template, closed
    and deleted tables are never read as a person.
 5. INSTANT RISE: a person seated this second reads the ceiling at once.
 6. HUMAN TABLES: a seated person, a seat with no profile row (the census's own
    rule) and a table inside its 30-60 minute dwell all hold the ceiling.
 7. GRADUAL FALL AND HYSTERESIS: minute by minute for four hours after a person
    leaves, the cap never rises, never drops by more than one table, drops are at
    least 15 minutes apart, the first drop is exactly when the dwell ends, and it
    ends at 2; a person sitting down again reads the ceiling at once.
 8. ALARM MINIMUM: target_min follows the live cap down at once, never exceeds
    the schedule's minimum or the cap, and rises only after 15 minutes of presence.
 9. The live cap never exceeds its ceiling in any scenario (so the weekend rule
    and the schedule stay upper bounds).
10. Grants, RLS, @live-proof TRUE, and a replay fails closed.
No production connection is made.
"""
import os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
PREDECESSOR = MIG / '20261207045821_cash_caps_follow_human_play_round_three.sql'
DWELL = MIG / '20261129220330_a_table_never_breaks_within_thirty_minutes_of_its_last_human.sql'
CANDIDATE = MIG / '20261207164110_the_cash_floor_follows_live_humans.sql'
RANGE = 'public.fn_cash_hourly_table_range(timestamp with time zone)'
LIVE = 'public.fn_cash_floor_live_cap(integer, timestamp with time zone, timestamp with time zone)'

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
w = P(tempfile.mkdtemp(prefix='hc-live-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []
T1, T2 = '10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002'
HUMAN, HORSE = '20000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002'
WEEK = ("generate_series(timestamptz '2027-02-01 00:00 America/Chicago', "
        "timestamptz '2027-02-07 23:45 America/Chicago', interval '15 minutes')")


def run(args, sql=None):
    r = subprocess.run([str(x) for x in args], input=sql, text=True, capture_output=True, env=env, timeout=120)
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


def live(ceiling, ago_min=0):
    """The live cap asked as if the present were ago_min minutes later than the fixture clock."""
    a, b = q(f"SELECT l.live_cap || ',' || l.floor_basis FROM public.proof_clock c, "
             f"LATERAL public.fn_cash_floor_live_cap({ceiling}, c.t + make_interval(mins => {ago_min}), "
             f"c.t + make_interval(mins => {ago_min})) l;").split(',')
    return int(a), int(b)


def reset():
    q("DELETE FROM public.table_seats; DELETE FROM public.tables; "
      "UPDATE public.proof_clock SET t = clock_timestamp();")


def cash_table(tid, seen_ago_min=None, **cols):
    seen = 'NULL' if seen_ago_min is None else f"(SELECT t - make_interval(secs => {int(seen_ago_min * 60)}) FROM public.proof_clock)"
    extra = ''.join(f", {k} = {v}" for k, v in cols.items())
    q(f"INSERT INTO public.tables(id, status, last_human_seen_at) VALUES('{tid}', 'running', {seen}); "
      f"UPDATE public.tables SET id = id{extra} WHERE id = '{tid}';")


def seat(tid, user, joined_ago_min=0, left=False):
    q(f"INSERT INTO public.table_seats(table_id, user_id, joined_at, left_at) SELECT '{tid}', "
      f"{'NULL' if user is None else repr(user)}, t - make_interval(mins => {joined_ago_min}), "
      f"{'t' if left else 'NULL'} FROM public.proof_clock;")


def same_as_before(label):
    diff = q(f"SELECT count(*) FROM {WEEK} g, LATERAL public.fn_range_before(g) b, "
             f"LATERAL public.fn_cash_hourly_table_range(g) a "
             "WHERE (a.local_hour, a.target_min, a.table_cap) IS DISTINCT FROM (b.local_hour, b.target_min, b.table_cap);")
    n = q(f"SELECT count(*) FROM {WEEK} g;")
    check(diff == '0' and n == '672', label)


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q("DO $$ BEGIN CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; "
      "EXCEPTION WHEN duplicate_object THEN NULL; END $$;")
    # The columns the rule reads, as production types them.
    q("""CREATE TABLE public.profiles(id uuid PRIMARY KEY, is_horse boolean);
         CREATE TABLE public.tables(id uuid PRIMARY KEY, tournament_id uuid, is_deleted boolean DEFAULT false,
           status text, is_spins boolean, is_template boolean, last_human_seen_at timestamptz);
         CREATE TABLE public.table_seats(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid,
           joined_at timestamptz, left_at timestamptz);
         CREATE TABLE public.proof_clock(t timestamptz NOT NULL);
         INSERT INTO public.proof_clock VALUES (clock_timestamp());""")
    q(f"INSERT INTO public.profiles VALUES('{HUMAN}', false), ('{HORSE}', true);")
    text = DWELL.read_text()
    start = text.index('CREATE OR REPLACE FUNCTION public.fn_cash_human_departure_dwell(')
    q(text[start:text.index('$function$;', start) + len('$function$;')])
    dwell = {t: int(q(f"SELECT extract(epoch FROM public.fn_cash_human_departure_dwell('{t}'))::int / 60;")) for t in (T1, T2)}
    check(all(30 <= d <= 60 for d in dwell.values()), f'each table dwells 30-60 minutes ({dwell[T1]}, {dwell[T2]})')

    text = PREDECESSOR.read_text()
    start = text.index('CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(')
    grant = 'GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_range(timestamp with time zone) TO service_role;'
    block = text[start:text.index(grant, start) + len(grant)]
    q(block)
    q(block.replace('fn_cash_hourly_table_range', 'fn_range_before'))

    cand = CANDIDATE.read_text()
    pinned = re.search(r"IS DISTINCT FROM '([0-9a-f]{32})'", cand).group(1)
    got = q(f"SELECT md5(pg_get_functiondef('{RANGE}'::regprocedure));")
    check(got == pinned == '9dd3a1ca14fc3adde652c2373e3adbe4', 'preimage digest matches production (9dd3a1ca)')

    q(cand)
    check(q("SELECT enabled || ',' || quiet_tables FROM public.cash_floor_presence_policy WHERE id;") == 'false,2',
          'the rule installs switched OFF with a quiet level of 2')
    now_before = q("SELECT target_min || ',' || table_cap FROM public.fn_range_before();")
    ceiling_now = int(now_before.split(',')[1])

    # 2. OFF SWITCH.
    cash_table(T1, seen_ago_min=600)
    for state, sql in (('as installed', "SELECT 1;"),
                       ('off', "UPDATE public.cash_floor_presence_policy SET enabled = true WHERE id; "
                               "UPDATE public.cash_floor_presence_policy SET enabled = false WHERE id;"),
                       ('missing row', "DELETE FROM public.cash_floor_presence_policy;")):
        q(sql)
        same_as_before(f'{state}: the range equals the old schedule at all 672 quarter hours of a week')
        check(q("SELECT a.target_min || ',' || a.table_cap FROM public.fn_cash_hourly_table_range() a;") == now_before
              or q("SELECT a.target_min || ',' || a.table_cap FROM public.fn_cash_hourly_table_range() a;")
              == q("SELECT target_min || ',' || table_cap FROM public.fn_range_before();"),
              f'{state}: the range at the present moment equals the old schedule')
        for c in range(0, 9):
            check(live(c) == (c, c), f'{state}: an empty floor leaves a ceiling of {c} alone')
        seat(T1, HUMAN)
        check(live(4) == (4, 4), f'{state}: a seated person changes nothing either')
        q("DELETE FROM public.table_seats;")
    q("INSERT INTO public.cash_floor_presence_policy(id, enabled) VALUES (true, true);")
    check(q("SELECT quiet_tables FROM public.cash_floor_presence_policy WHERE id;") == '2', 'switched on: the quiet level defaults to 2')
    for bad in (1, 0, 9):
        try:
            q(f"UPDATE public.cash_floor_presence_policy SET quiet_tables = {bad} WHERE id;")
            ok = False
        except RuntimeError:
            ok = True
        check(ok, f'the row refuses a quiet level of {bad} (2 is the engine alarms floor)')

    # 3. Named instants read the schedule when ON, whatever the floor holds.
    reset()
    same_as_before('on, empty floor: named instants away from now read the old schedule (672 quarter hours)')
    check(q(f"SELECT count(*) FROM {WEEK} g, LATERAL public.fn_cash_hourly_table_range(g) a WHERE a.local_hour "
            "IS DISTINCT FROM extract(hour FROM g AT TIME ZONE 'America/Chicago')::int;") == '0',
          'local_hour is the Chicago hour at every quarter (the ruled games gate reads it)')
    check(live(4, 0) == (2, 2) and q("SELECT l.live_cap FROM public.proof_clock c, LATERAL public.fn_cash_floor_live_cap("
          "4, c.t + interval '3 minutes', c.t) l;") == '4' and q("SELECT l.live_cap FROM public.proof_clock c, LATERAL "
          "public.fn_cash_floor_live_cap(4, c.t - interval '3 minutes', c.t) l;") == '4',
          'an instant more than 2 minutes from the present reads the ceiling; the present reads the floor')

    # 4. QUIET FLOOR.
    worst = 0
    for c in range(0, 9):
        got = live(c)
        worst = max(worst, got[0] - c)
        check(got == ((c, c) if c <= 2 else (2, 2)), f'nobody on the floor: ceiling {c} runs {got[0]}')
    check(worst <= 0, 'the quiet floor never raises a ceiling and never goes below 2 from above it')
    cash_table(T1)
    seat(T1, HORSE, joined_ago_min=90)
    check(live(4) == (2, 2), 'a Horse at a cash table is not a person')
    for label, cols in (('a tournament table', {'tournament_id': f"'{T2}'"}), ('a Spin', {'is_spins': 'true'}),
                        ('a template', {'is_template': 'true'}), ('a closed table', {'status': "'closed'"}),
                        ('a deleted table', {'is_deleted': 'true'})):
        reset()
        cash_table(T1, seen_ago_min=1, **cols)
        seat(T1, HUMAN, joined_ago_min=40)
        check(live(4) == (2, 2), f'a person at {label} is not on the cash floor')

    # 5 + 6. INSTANT RISE and HUMAN TABLES.
    reset()
    cash_table(T1)
    seat(T1, HUMAN, joined_ago_min=0)
    check(live(4) == (4, 2), 'a person seated this second: 4 tables at once (alarm minimum not yet raised)')
    check(live(4, 14) == (4, 2) and live(4, 16) == (4, 4), 'the alarm minimum rises after 15 minutes of presence')
    check(live(6) == (6, 2) and live(3) == (3, 2), 'the rise is to the whole ceiling, whatever it is')
    check(live(4, 600) == (4, 4), 'a person seated for ten hours still holds the ceiling')
    reset()
    cash_table(T1)
    seat(T1, None, joined_ago_min=30)
    check(live(4) == (4, 4), 'a seat with no profile row counts as a person, as the census counts it')
    reset()
    cash_table(T1, seen_ago_min=20)
    seat(T1, HUMAN, joined_ago_min=50, left=True)
    seat(T1, HORSE, joined_ago_min=50)
    check(live(4) == (4, 4), 'a table its person left 20 minutes ago holds the ceiling (inside its dwell)')
    check(live(4, dwell[T1] - 21) == (4, 4), 'one minute before the dwell ends: still the ceiling')
    check(live(4, dwell[T1] - 19) == (3, 3), 'one minute after the dwell ends: one table down, not two')

    # 7. GRADUAL FALL AND HYSTERESIS, minute by minute for four hours.
    for ceiling in (4, 6, 3):
        reset()
        cash_table(T1, seen_ago_min=0)
        cash_table(T2, seen_ago_min=25)
        last_end = max(dwell[T1], dwell[T2] - 25)
        rows = q(f"SELECT string_agg(l.live_cap::text || ':' || l.floor_basis::text, ',' ORDER BY m) FROM public.proof_clock c, "
                 f"generate_series(0, 240) m, LATERAL public.fn_cash_floor_live_cap({ceiling}, "
                 "c.t + make_interval(mins => m, secs => 1), c.t + make_interval(mins => m, secs => 1)) l;").split(',')
        caps = [int(r.split(':')[0]) for r in rows]
        basis = [int(r.split(':')[1]) for r in rows]
        drops = [m for m in range(1, 241) if caps[m] != caps[m - 1]]
        check(caps[0] == ceiling and caps[-1] == 2, f'ceiling {ceiling}: starts at the ceiling and ends at 2')
        check(all(caps[m] - caps[m - 1] == -1 for m in drops), f'ceiling {ceiling}: every change is exactly one table down, never up')
        check(len(drops) == ceiling - 2 and drops[0] == last_end,
              f'ceiling {ceiling}: the first table goes when the last dwell ends (minute {last_end}), {ceiling - 2} drops in all')
        check(all(b - a == 15 for a, b in zip(drops, drops[1:])), f'ceiling {ceiling}: drops are 15 minutes apart')
        check(all(b <= c for b, c in zip(basis, caps)) and all(basis[m] == caps[m] for m in range(drops[0], 241)),
              f'ceiling {ceiling}: the alarm basis never exceeds the cap and equals it while falling')
        seat(T2, HUMAN, joined_ago_min=-200)
        check(live(ceiling, 200)[0] == ceiling, f'ceiling {ceiling}: a person sitting down at the quiet floor reads the ceiling at once')

    # 8. ALARM MINIMUM at the present moment, through the range itself.
    def rng_now():
        a, b, c, d = q("SELECT a.target_min || ',' || a.table_cap || ',' || b.target_min || ',' || b.table_cap "
                       "FROM public.fn_cash_hourly_table_range() a, public.fn_range_before() b;").split(',')
        return int(a), int(b), int(c), int(d)
    states = []
    reset(); states.append(('quiet', rng_now()))
    cash_table(T1); seat(T1, HUMAN, joined_ago_min=0); states.append(('just risen', rng_now()))
    reset(); cash_table(T1); seat(T1, HUMAN, joined_ago_min=30); states.append(('person present', rng_now()))
    reset(); cash_table(T1, seen_ago_min=dwell[T1] + 5); states.append(('first step down', rng_now()))
    reset(); cash_table(T1, seen_ago_min=dwell[T1] + 20); states.append(('second step down', rng_now()))
    for name, (lo, cap, blo, bcap) in states:
        check(1 <= lo <= cap <= bcap and lo <= blo and cap >= min(2, bcap),
              f'{name}: minimum {lo} <= cap {cap} <= schedule {bcap}, minimum never above the schedule minimum {blo}')
        if cap < bcap:
            check(lo == min(blo, cap - 1), f'{name}: lowered cap {cap} carries minimum {lo} (cap - 1)')
    if states[0][1][3] == 4:
        want = {'quiet': (1, 2), 'just risen': (1, 4), 'person present': (3, 4), 'first step down': (2, 3), 'second step down': (1, 2)}
        for name, (lo, cap, blo, bcap) in states:
            check((lo, cap) == want[name], f'{name} in a 4-table hour: target_min {lo}, table_cap {cap}')
    else:
        print(f'NOTE the present Chicago hour has a ceiling of {states[0][1][3]}; the 4-table numbers are proved through the live cap above')
    check(states[2][1][:2] == states[2][1][2:], 'a person present for 30 minutes reads exactly the old schedule')

    # 9b. A QUIET LEVEL OF 3 (one row update): the floor stops at 3, never below.
    reset()
    q("UPDATE public.cash_floor_presence_policy SET quiet_tables = 3 WHERE id;")
    check(live(4) == (3, 3) and live(3) == (3, 3) and live(2) == (2, 2) and live(6) == (3, 3),
          'quiet level 3: nobody on the floor runs 3, and a lower ceiling is left alone')
    cash_table(T1, seen_ago_min=0)
    check([live(4, dwell[T1] + m)[0] for m in (-1, 1, 16, 120)] == [4, 3, 3, 3], 'quiet level 3: the fall stops at 3')
    q("UPDATE public.cash_floor_presence_policy SET quiet_tables = 2 WHERE id;")
    reset()

    # 10. Grants, RLS, live proof, replay.
    for role, want in (('anon', 'f'), ('authenticated', 'f'), ('service_role', 't')):
        check(q(f"SELECT has_function_privilege('{role}', '{RANGE}', 'EXECUTE');") == want, f'{role} execute on the range: {want}')
        check(q(f"SELECT has_function_privilege('{role}', '{LIVE}', 'EXECUTE');") == want, f'{role} execute on the live cap: {want}')
        check(q(f"SELECT has_table_privilege('{role}', 'public.cash_floor_presence_policy', 'SELECT');") == want, f'{role} select on the policy row: {want}')
        check(q(f"SELECT has_table_privilege('{role}', 'public.cash_floor_presence_policy', 'UPDATE');") == 'f', f'{role} cannot update the policy row')
    check(q("SELECT relrowsecurity FROM pg_class WHERE oid = 'public.cash_floor_presence_policy'::regclass;") == 't', 'the policy row has RLS on')
    check(q(f"SELECT provolatile FROM pg_proc WHERE oid = '{RANGE}'::regprocedure;") == 's'
          and q(f"SELECT provolatile FROM pg_proc WHERE oid = '{LIVE}'::regprocedure;") == 's', 'both functions are STABLE')
    reset()
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', cand, re.M)
    check(m is not None and q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    print('POSTIMAGE range', q(f"SELECT md5(pg_get_functiondef('{RANGE}'::regprocedure));"))
    print('POSTIMAGE live_cap', q(f"SELECT md5(pg_get_functiondef('{LIVE}'::regprocedure));"))
    try:
        q(cand)
        refused = False
    except RuntimeError as e:
        refused = 'cash_floor_follows_live_humans_predecessor_changed' in str(e)
    check(refused, 'a replay fails closed on the changed preimage')
    print(f'ALL {len(passed)} CHECKS PASSED')
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w, ignore_errors=True)
