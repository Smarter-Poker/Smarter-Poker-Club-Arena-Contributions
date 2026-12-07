#!/usr/bin/env python3
"""A GUARANTEED MTT HELD FOR A PERSON IS NOT A LATE START (20261207163937), proved on a disposable PostgreSQL.

Installs the three launch readings exactly as production holds them (the bodies the
repository's own migrations wrote; their md5 must equal the preimages the candidate
pins, which were read from production on 2026-12-07), over a minimal stand-in schema,
then runs the candidate migration file itself and proves:
1. The pinned preimages equal the installed functions, and the candidate installs
   (its post-image pins and its five probes pass).
2. With no hold row every reading answers exactly as before: an entered MTT still
   REGISTERING past its start is overdue, late and red.
3. A held event is not overdue, not late and not red while its hold is open, and is
   listed as held_for_demand.
4. A stuck event still pages: a hold that closed with the event still REGISTERING, a
   released event that is not started, and a released event whose first hand came
   late, are overdue / late from the end of the hold with the unchanged thresholds.
5. A released event dealt promptly is not late, however long after its advertised
   start that was.
6. The database bounds a hold: before the start, not an MTT, not registering, a close
   out of range are refused; the first record and the first release win; a hold
   recorded at another start time is ignored.
7. Only service_role may call the RPCs or read the table; a replay fails closed.
No production connection is made.
"""
import os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
CANDIDATE = MIG / '20261207163937_a_guaranteed_mtt_held_for_a_person_is_not_a_late_start.sql'
METRICS = MIG / '20261031182400_owner_holds_are_not_overdue_or_stopped_play.sql'
LATENESS = MIG / '20261128161915_mtt_launch_lateness_tolerates_maintenance_start_jitter.sql'
HEALTH = MIG / '20261015101222_the_launch_has_one_health_reading.sql'
HEALTH_SNG_EDIT = MIG / '20261015141135_a_sit_and_go_is_not_an_overdue_start.sql'
HEALTH_EDIT = MIG / '20261015182553_a_parked_floor_is_not_an_overdue_start_and_the_verified_aler.sql'
PRE = {
    'public.fn_tournament_metrics(integer,integer,integer)': 'cd6bd6d81b2a5972145523dd91ce73ab',
    'public.fn_tournament_launch_lateness_metrics(integer,integer,integer,integer)': '19533b7bf3421c6bbbf2e4b1560564f6',
    'public.fn_ca_launch_health()': '8a0ef4270d9396ef148276482c1346c1',
}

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
# A short prefix: the socket path (.../work/<dir>/s/.s.PGSQL.5432) must stay under the
# 107-byte Unix socket limit inside the GitHub runner's long checkout path.
w = P(tempfile.mkdtemp(prefix='dh-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []


def run(args, sql=None, ok=True):
    r = subprocess.run([str(x) for x in args], input=sql, text=True, capture_output=True, env=env, timeout=120)
    if ok and r.returncode:
        raise RuntimeError(r.stdout + r.stderr)
    return (r.stdout + ('' if ok else r.stderr)).strip()


def q(sql, role=None, ok=True):
    pre = f'SET ROLE {role};\n' if role else ''
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-U', 'postgres', '-d', 'postgres'],
               pre + sql, ok)


def check(cond, label):
    if not cond:
        raise AssertionError(label)
    passed.append(label)
    print('PASS', label, flush=True)


def function_text(path, name):
    text = path.read_text()
    m = re.search(r'CREATE (?:OR REPLACE )?FUNCTION public\.' + re.escape(name) + r'\(.*?AS (\$[A-Za-z_]*\$)', text, re.S)
    if not m:
        raise SystemExit(f'{name} not found in {path.name}')
    end = text.index(m.group(1), m.end())
    return text[m.start():end + len(m.group(1))] + ';'


SCHEMA = r"""
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, name text, status text, tournament_type text DEFAULT 'MTT',
  format_contract text DEFAULT 'mtt-v2', start_time timestamptz, started_at timestamptz, club_id uuid, union_id uuid,
  current_players integer DEFAULT 0, updated_at timestamptz DEFAULT now(), ended_at timestamptz, prize_pool numeric DEFAULT 0,
  prize_pool_finalized boolean DEFAULT false, on_break boolean DEFAULT false);
CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, status text, chips numeric DEFAULT 0);
CREATE TABLE public.tables (id uuid PRIMARY KEY, tournament_id uuid);
CREATE TABLE public.table_seats (table_id uuid, user_id uuid, left_at timestamptz);
CREATE TABLE public.wallet_transactions (related_entity_id uuid, category text);
CREATE TABLE public.poker_diamond_tournament_ledger (tournament_id uuid, kind text, wallet_journal_id uuid);
CREATE TABLE public.tournament_satellite_awards (tournament_id uuid);
CREATE TABLE public.ca_diamond_arena_owner_closure (closed boolean, club_id uuid);
CREATE TABLE public.engine_maintenance_break_log (break_started_at timestamptz, break_ended_at timestamptz);
CREATE TABLE public.engine_maintenance_thaws (contract_version integer, shifted jsonb, freeze_started_at timestamptz, release_target_at timestamptz);
CREATE TABLE public.hand_history (tournament_id uuid, created_at timestamptz, started_at timestamptz);
CREATE TABLE public.financial_alerts (severity text, source text, resolved boolean);
CREATE TABLE public.union_accounting_runs (scope_kind text, scope_id uuid, period_start timestamptz, period_end timestamptz, status text, attempts integer, last_scheduler_visit_at timestamptz);
CREATE TABLE public.union_settlement_floor (union_id uuid, earliest_period_start timestamptz);
CREATE TABLE public.club_settlement_floor (club_id uuid, earliest_period_start timestamptz);
GRANT SELECT ON public.tournaments TO service_role;
CREATE FUNCTION public.fn_ca_operator_floor_park_holds(uuid, uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
CREATE FUNCTION public.fn_ca_new_tournament_starts_blocked() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
CREATE FUNCTION public.fn_ca_launch_health_tournament_held(uuid, uuid) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
CREATE FUNCTION public.fn_settlement_health(integer) RETURNS TABLE(failed bigint, stuck bigint) LANGUAGE sql STABLE AS 'SELECT 0::bigint, 0::bigint';
CREATE FUNCTION public.fn_ca_cron_health(interval) RETURNS TABLE(jobname text, verdict text, last_error text) LANGUAGE sql STABLE AS $$SELECT 'job'::text, 'ok'::text, NULL::text$$;
"""

T = {k: f'00000000-0000-4000-8000-00000000000{i}' for i, k in enumerate('abcdefgh', 1)}


def event(key, start_ago_min, status='REGISTERING', started_ago_min=None, entered=True, fmt='mtt-v2', ttype='MTT'):
    started = 'NULL' if started_ago_min is None else f"now() - interval '{started_ago_min} minutes'"
    q(f"""INSERT INTO public.tournaments (id, name, status, tournament_type, format_contract, start_time, started_at, current_players)
          VALUES ('{T[key]}', 'Event {key}', '{status}', '{ttype}', '{fmt}', now() - interval '{start_ago_min} minutes', {started}, {40 if entered else 0});""")
    if entered:
        q(f"INSERT INTO public.tournament_players VALUES ('{T[key]}', gen_random_uuid(), 'registered', 0);")


def hold(key, close_after_start_min, released_ago_sec=None):
    rel = 'NULL' if released_ago_sec is None else f"now() - interval '{released_ago_sec} seconds'"
    q(f"""INSERT INTO public.tournament_demand_holds (tournament_id, start_time, hold_until, released_at)
          SELECT id, start_time, start_time + interval '{close_after_start_min} minutes', {rel} FROM public.tournaments WHERE id = '{T[key]}';""")


def first_hand(key, started_ago_sec):
    q(f"""INSERT INTO public.hand_history VALUES ('{T[key]}', now() - interval '{max(0, started_ago_sec - 20)} seconds', now() - interval '{started_ago_sec} seconds');""")


def readings():
    overdue = int(q('SELECT overdue_start FROM public.fn_tournament_metrics();'))
    dealt, waiting, worst = (int(x) for x in q('SELECT late_first_hands, late_waiting, worst_late_seconds FROM public.fn_tournament_launch_lateness_metrics(240, 120, 15, 24);').split('|'))
    health = q("SELECT status || '|' || jsonb_array_length(detail->'start_overdue') || '|' || COALESCE(jsonb_array_length(detail->'held_for_demand'), -1) FROM public.fn_ca_launch_health() WHERE area = 'tournaments';").split('|')
    return {'overdue': overdue, 'late_dealt': dealt, 'late_waiting': waiting, 'worst': worst,
            'health': health[0], 'health_overdue': int(health[1]), 'held_for_demand': int(health[2])}


def reset():
    q('TRUNCATE public.tournaments, public.tournament_players, public.hand_history;'
      + ('TRUNCATE public.tournament_demand_holds;' if q("SELECT to_regclass('public.tournament_demand_holds') IS NOT NULL;") == 't' else ''))


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-sync'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q(SCHEMA)
    q(function_text(METRICS, 'fn_tournament_metrics'))
    q(function_text(LATENESS, 'fn_tournament_launch_lateness_metrics'))
    q(function_text(HEALTH, 'fn_ca_launch_health'))
    sng = HEALTH_SNG_EDIT.read_text()
    q(sng[sng.index('DO $migration$'):sng.index('$migration$;') + len('$migration$;')])
    edit = HEALTH_EDIT.read_text()
    block = edit[edit.index('DO $launch_health$'):edit.index('END $launch_health$;') + len('END $launch_health$;')]
    q(block)
    for sig, digest in PRE.items():
        check(q(f"SELECT md5(pg_get_functiondef('{sig}'::regprocedure));") == digest,
              f'the installed {sig.split("(")[0]} is the preimage production holds ({digest[:8]})')

    # Before the candidate: what an overdue start reads as, for comparison afterwards.
    event('a', 20)
    before = readings()
    check(before['overdue'] == 1 and before['late_waiting'] == 1 and before['health'] == 'red'
          and before['health_overdue'] == 1, 'before: an entered MTT still registering 20 minutes past its start is overdue, late and red')
    reset()

    q(CANDIDATE.read_text())
    check(q("SELECT to_regclass('public.tournament_demand_holds') IS NOT NULL;") == 't', 'the candidate installs (preimage pins, post-image pins and probes pass)')
    live = re.search(r'^-- @live-proof: (.*)$', CANDIDATE.read_text(), re.M).group(1)
    check(q(f'SELECT {live};') == 't', 'the @live-proof expression is TRUE after install')
    check(q("SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.tournament_demand_holds'::regclass AND contype = 'f';") == '0',
          'the hold table carries no foreign key')

    # 2. No hold row: unchanged.
    event('a', 20)
    r = readings()
    check(r['overdue'] == before['overdue'] and r['late_waiting'] == before['late_waiting'] and r['worst'] >= 1190
          and r['health'] == 'red' and r['health_overdue'] == 1 and r['held_for_demand'] == 0,
          'no hold row: the same event is still overdue, late and red, measured from its advertised start')
    reset()

    # 3. Held and open.
    event('b', 20)
    rec = q(f"SELECT public.fn_ca_tournament_demand_hold_record('{T['b']}', (SELECT start_time + interval '48 minutes' FROM public.tournaments WHERE id = '{T['b']}'))->>'ok';", role='service_role')
    check(rec == 'true', 'service_role records a hold for a registering MTT past its start')
    r = readings()
    check(r['overdue'] == 0 and r['late_waiting'] == 0 and r['late_dealt'] == 0 and r['health'] == 'green'
          and r['health_overdue'] == 0 and r['held_for_demand'] == 1,
          'held and open: not overdue, not late, not red, and listed as held_for_demand')
    # an on-time stuck event beside it still pages
    event('c', 20)
    r = readings()
    check(r['overdue'] == 1 and r['late_waiting'] == 1 and r['health'] == 'red' and r['health_overdue'] == 1,
          'a stuck event with no hold beside a held one still pages')
    reset()

    # 4a. The hold closed and the event is still registering (the cancel never landed).
    event('d', 70)
    hold('d', 48)  # closed 22 minutes ago
    r = readings()
    check(r['overdue'] == 1 and r['late_waiting'] == 1 and 1300 <= r['worst'] <= 1340 and r['health'] == 'red'
          and r['held_for_demand'] == 0, 'a hold that closed 22 minutes ago with the event still registering is overdue, late and red, counted from the close')
    reset()
    event('d', 52)
    hold('d', 48)  # closed 4 minutes ago: inside every threshold
    r = readings()
    check(r['overdue'] == 0 and r['late_waiting'] == 0 and r['health'] == 'green',
          'four minutes after its close it is inside the unchanged thresholds (240 s + 120 s, 10 and 15 minutes)')
    reset()

    # 4b. Released (a person entered) and not started.
    event('e', 40)
    hold('e', 48, released_ago_sec=120)
    r = readings()
    check(r['overdue'] == 0 and r['late_waiting'] == 0, 'released two minutes ago and still seating: not late yet')
    reset()
    event('e', 40)
    hold('e', 48, released_ago_sec=17 * 60)
    r = readings()
    check(r['overdue'] == 1 and r['late_waiting'] == 1 and r['health'] == 'red' and r['health_overdue'] == 1,
          'released 17 minutes ago and never started: overdue, late and red')
    reset()

    # 4c / 5. Released and dealt.
    event('f', 45, status='RUNNING', started_ago_min=5)
    hold('f', 48, released_ago_sec=300)
    first_hand('f', 300 - 40)  # first hand 40 s after the release
    r = readings()
    check(r['late_dealt'] == 0 and r['late_waiting'] == 0 and r['overdue'] == 0,
          'a held event dealt 40 s after its release is not a late start, 40 minutes after its advertised start')
    reset()
    event('f', 45, status='RUNNING', started_ago_min=10)
    hold('f', 48, released_ago_sec=600)
    first_hand('f', 600 - 300)  # first hand 300 s after the release
    r = readings()
    check(r['late_dealt'] == 1 and 295 <= r['worst'] <= 305, 'a held event whose first hand came 300 s after its release is a late start')
    reset()
    # released after the close: measured from the close, never later
    event('f', 60, status='RUNNING', started_ago_min=3)
    hold('f', 48, released_ago_sec=180)   # close was 12 minutes ago, release 3 minutes ago
    first_hand('f', 170)
    r = readings()
    check(r['late_dealt'] == 1, 'a release after the close does not move the measure: the start is late from the close')
    reset()

    # 6. The database bounds a hold.
    def record(key, close_sql, role='service_role'):
        return q(f"SELECT COALESCE(r->>'reason', r->>'ok') FROM (SELECT public.fn_ca_tournament_demand_hold_record('{T[key]}', {close_sql}) AS r) x;", role=role)
    start = lambda key: f"(SELECT start_time FROM public.tournaments WHERE id = '{T[key]}')"
    event('a', -10)  # starts in ten minutes
    check(record('a', f"{start('a')} + interval '48 minutes'") == 'before_start', 'refused before the advertised start')
    event('b', 5, fmt='spin-v1', ttype='SPIN')
    check(record('b', f"{start('b')} + interval '48 minutes'") == 'not_an_mtt', 'refused for a format that is not an MTT')
    event('c', 5, status='RUNNING', started_ago_min=5)
    check(record('c', f"{start('c')} + interval '48 minutes'") == 'not_registering', 'refused for an event that is running')
    event('d', 5)
    check(record('d', f"{start('d')} + interval '241 minutes'") == 'close_out_of_range', 'refused when the close is more than four hours after the start')
    check(record('d', f"{start('d')}") == 'close_out_of_range', 'refused when the close is not after the start')
    check(record('h', 'now()') == 'not_found', 'refused for an event that does not exist')
    check(q('SELECT count(*) FROM public.tournament_demand_holds;') == '0', 'a refusal writes nothing')
    check(record('d', f"{start('d')} + interval '48 minutes'") == 'true', 'recorded inside the bound')
    check(record('d', f"{start('d')} + interval '90 minutes'") == 'true'
          and q(f"SELECT (hold_until = start_time + interval '48 minutes')::text FROM public.tournament_demand_holds WHERE tournament_id = '{T['d']}';") == 'true',
          'a repeated record answers ok and the first close stands')
    rel = lambda key, reason: q(f"SELECT public.fn_ca_tournament_demand_hold_release('{T[key]}', '{reason}')->>'held';", role='service_role')
    check(rel('a', 'x') == 'false', 'releasing an event that was never held says so and writes nothing')
    check(rel('d', 'person_entered') == 'true', 'the release answers held')
    first = q(f"SELECT released_at || '|' || release_reason FROM public.tournament_demand_holds WHERE tournament_id = '{T['d']}';")
    check(rel('d', 'again') == 'true' and q(f"SELECT released_at || '|' || release_reason FROM public.tournament_demand_holds WHERE tournament_id = '{T['d']}';") == first
          and first.endswith('|person_entered'), 'a repeated release keeps the first instant and reason')
    check(q(f"SELECT COALESCE((public.fn_ca_tournament_demand_hold_record('{T['d']}', {start('d')} + interval '48 minutes')->>'released_at') IS NOT NULL, false);", role='service_role') == 't',
          'a record after the release reports the release, so the engine never holds it again')
    q(f"UPDATE public.tournaments SET start_time = start_time + interval '1 hour' WHERE id = '{T['d']}';")
    check(q(f"SELECT (public.fn_ca_tournament_demand_start(id, start_time) = start_time)::text FROM public.tournaments WHERE id = '{T['d']}';") == 'true',
          'a hold recorded at another start time is ignored: the rescheduled event is due at its new start')
    reset()

    # 7. Privileges and replay.
    for role in ('anon', 'authenticated'):
        out = q(f"SELECT public.fn_ca_tournament_demand_hold_record('{T['a']}', now());", role=role, ok=False)
        out2 = q('SELECT count(*) FROM public.tournament_demand_holds;', role=role, ok=False)
        out3 = q(f"SELECT public.fn_ca_tournament_demand_hold_release('{T['a']}', 'x');", role=role, ok=False)
        check('permission denied' in out and 'permission denied' in out2 and 'permission denied' in out3,
              f'{role} cannot record, release or read a hold')
    replay = q(CANDIDATE.read_text(), ok=False)
    check('demand_hold_already_present' in replay, 'a replay fails closed')
    print(f'{len(passed)} checks passed')
finally:
    subprocess.run([str(PG / 'pg_ctl'), '-D', str(w / 'd'), '-m', 'immediate', 'stop'], capture_output=True, env=env)
    shutil.rmtree(w, ignore_errors=True)
