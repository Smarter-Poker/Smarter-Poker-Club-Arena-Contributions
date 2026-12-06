#!/usr/bin/env python3
"""A LIGHTNING POOL IS SIZED TO ITS PEOPLE (20261206000259), proved on a disposable PostgreSQL.

Installs production's exact bodies of fn_ca_horse_roster_seat_guard (as the
BEFORE trigger on table_seats it is), fn_lightning_horse_admit_paced,
fn_lightning_open_next_table, fn_cash_hourly_table_admissions, and
fn_cash_hourly_table_admit (scripts/ci/fixtures/lightning-pool-sized-to-its-people/,
md5-pinned to the values the candidate pins), together with
fn_cash_cluster_human_demand and fn_cash_hourly_table_census, then proves:
1. The fixtures are production's bytes (the candidate's preimage pins).
2. RED before:
   a) With the hourly cap off, a pool of one person and 17 Horses (18 players)
      admits another Horse, opens a fourth table for Horse buyers, and offers
      its free chair.
   b) With the hourly cap ON at table_cap = 2 filled by two horse-only cash
      tables (morning floor), a 1-human Lightning pool filled at 6 players on
      Ring 1 is REFUSED Ring 2 by fn_lightning_open_next_table ('hourly_cap'),
      REFUSED by fn_cash_hourly_table_admissions ('f'), and REFUSED by
      fn_cash_hourly_table_admit ('cash_hourly_table_cap_reached:2').
3. GREEN after:
   a) target = ring x (people + 2): 12 with nobody, 18 with one person, 24 with
      two. At target a Horse seat is refused with LIGHTNING_ADMISSION_DEMAND,
      the opener opens nothing, admissions offers no pool table; below target
      all behave as expected (pace 70-90 s unchanged, the paced door's bytes
      untouched). A person is always seated.
   b) Under table_cap = 2 filled by two horse-only Must-Move tables + active
      floor pacing, a 1-human Lightning pool opens Ring 2 and Ring 3, offers
      their chairs, seats Horses through fn_cash_hourly_table_admit +
      fn_ca_horse_roster_seat_guard all the way to 18 players, records
      human_started = true on Rings 2 & 3 so neither Must-Move table is pushed
      over budget while human demand is active, refuses a 4th ring and the 19th
      Horse at 18, and re-counts Rings 2 & 3 against the floor cap once human
      demand + dwell end.
4. Grants, @live-proof TRUE, and a replay fails closed.
No production connection is made.
"""
import os, pathlib, re, shutil, subprocess, tempfile, uuid

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
CANDIDATE = ROOT / 'supabase/migrations/20261206000259_a_lightning_pool_is_sized_to_its_people.sql'
FIX = ROOT / 'scripts/ci/fixtures/lightning-pool-sized-to-its-people'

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
w = P(tempfile.mkdtemp(prefix='lp-sized-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []
PACED_MD5 = 'ba5d6df55992dde8d2dce9a9295816cd'

SCHEMA = r"""
DO $$ BEGIN CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE public.test_hourly_ctl(enabled boolean NOT NULL DEFAULT false, cap integer NOT NULL DEFAULT 100);
INSERT INTO public.test_hourly_ctl VALUES (false, 100);
CREATE TABLE public.profiles(id uuid PRIMARY KEY, is_horse boolean, status text, horse_status text);
CREATE TABLE public.clubs(id uuid PRIMARY KEY, asset text, is_platform boolean, union_id uuid);
CREATE TABLE public.ca_horse_fleet_register(horse_id uuid PRIMARY KEY, retired_at timestamptz);
CREATE TABLE public.ca_horse_active_roster(horse_id uuid PRIMARY KEY);
CREATE TABLE public.cash_games(id uuid PRIMARY KEY, enabled boolean DEFAULT true, lightning_enabled boolean DEFAULT true,
  cluster_mode text, handedness integer DEFAULT 6, variant text DEFAULT 'nlh', sb numeric DEFAULT 1, bb numeric DEFAULT 2);
CREATE TABLE public.tables(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, name text, role text DEFAULT 'feeder',
  is_deleted boolean DEFAULT false, lifecycle text DEFAULT 'live', status text DEFAULT 'running', tournament_id uuid,
  is_spins boolean DEFAULT false, is_template boolean DEFAULT false, max_players integer DEFAULT 6,
  game_variant text DEFAULT 'nlh', small_blind numeric DEFAULT 1, big_blind numeric DEFAULT 2, club_id uuid, union_id uuid,
  last_human_seen_at timestamptz, live_at timestamptz, opened_at timestamptz,
  created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE public.table_seats(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid, left_at timestamptz,
  stack numeric DEFAULT 100, is_sitting_out boolean DEFAULT false, leave_pending boolean DEFAULT false, active_game_scope uuid);
CREATE TABLE public.lightning_pool_session(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, player_id uuid, exited_at timestamptz);
CREATE TABLE public.cash_player_session(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, player_id uuid, closed_at timestamptz);
CREATE TABLE public.cash_seat_moves(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), swap_move_id uuid, player_id uuid,
  to_table_id uuid, from_table_id uuid, game_id uuid, state text, ready_at timestamptz, expires_at timestamptz);
CREATE TABLE public.table_waitlist(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, user_id uuid,
  status text, hold_expires_at timestamptz, notified_at timestamptz);
CREATE TABLE public.lightning_horse_admission(game_id uuid PRIMARY KEY, admitted_count bigint NOT NULL DEFAULT 0,
  last_admitted_at timestamptz, next_admission_at timestamptz NOT NULL, last_player_id uuid);
CREATE TABLE public.cash_cluster_events(id bigserial PRIMARY KEY, game_id uuid, table_id uuid, kind text, payload jsonb);
CREATE TABLE public.cash_hourly_table_origins(table_id uuid PRIMARY KEY, human_started boolean);
CREATE TABLE public.cash_hourly_table_pacing(scope text PRIMARY KEY, next_open_at timestamptz);
CREATE TABLE public.cash_hourly_table_starts(table_id uuid PRIMARY KEY, started_at timestamptz DEFAULT clock_timestamp(), next_horse_at timestamptz);

CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $f$ SELECT false $f$;
CREATE FUNCTION public.fn_cash_human_departure_dwell(p_table_id uuid) RETURNS interval LANGUAGE sql IMMUTABLE AS $f$
  SELECT interval '30 minutes' $f$;
CREATE FUNCTION public.fn_cash_table_holds_its_human(p_table_id uuid, p_at timestamptz DEFAULT clock_timestamp())
  RETURNS boolean LANGUAGE sql STABLE AS $f$
  SELECT coalesce((SELECT t.last_human_seen_at > p_at - public.fn_cash_human_departure_dwell(p_table_id)
                     FROM public.tables t WHERE t.id = p_table_id), false) $f$;
CREATE FUNCTION public.fn_cash_hourly_table_delay(uuid) RETURNS interval LANGUAGE sql STABLE AS $f$
  SELECT interval '0 seconds' $f$;
CREATE FUNCTION public.fn_cash_game_open_seats(p_table_id uuid) RETURNS integer LANGUAGE sql STABLE AS $f$
  SELECT greatest(0, t.max_players - (SELECT count(*) FROM public.table_seats s WHERE s.table_id = t.id AND s.left_at IS NULL))::integer
    FROM public.tables t WHERE t.id = p_table_id $f$;
CREATE FUNCTION public.fn_cash_cluster_open_table(p_game uuid, p_role text, p_main integer, p_lifecycle text, p_x uuid)
  RETURNS uuid LANGUAGE sql AS $f$ INSERT INTO public.tables(cluster_id, name, role, lifecycle)
  VALUES (p_game, 'opened', p_role, p_lifecycle) RETURNING id $f$;
CREATE FUNCTION public.fn_cash_hourly_table_enabled() RETURNS boolean LANGUAGE sql AS $f$
  SELECT enabled FROM public.test_hourly_ctl LIMIT 1 $f$;
CREATE FUNCTION public.fn_cash_hourly_table_range(p_at timestamptz DEFAULT clock_timestamp())
  RETURNS TABLE(local_hour integer, target_min integer, table_cap integer) LANGUAGE sql AS $f$
  SELECT 5, 2, (SELECT cap FROM public.test_hourly_ctl LIMIT 1) $f$;
CREATE FUNCTION public.fn_cash_hourly_table_census()
  RETURNS TABLE(table_id uuid, occupied bigint, humans bigint, opened_at timestamptz) LANGUAGE sql AS $f$
  WITH base AS (
    SELECT t.id AS table_id, t.cluster_id, count(*)::bigint AS occupied,
           (count(*) FILTER (WHERE p.is_horse IS DISTINCT FROM true))::bigint AS direct_humans,
           coalesce(t.last_human_seen_at > clock_timestamp() - public.fn_cash_human_departure_dwell(t.id), false) AS human_dwell,
           coalesce(t.live_at, t.opened_at, t.created_at) AS opened_at
      FROM public.table_seats s
      JOIN public.tables t ON t.id = s.table_id
      LEFT JOIN public.profiles p ON p.id = s.user_id
     WHERE s.left_at IS NULL AND t.tournament_id IS NULL AND NOT coalesce(t.is_spins, false)
       AND NOT coalesce(t.is_template, false) AND NOT coalesce(t.is_deleted, false)
       AND t.status IN ('waiting', 'running')
     GROUP BY t.id
  ), lightning_clusters AS (
    SELECT g.id FROM public.cash_games g WHERE g.cluster_mode = 'lightning'
  )
  SELECT b.table_id, b.occupied,
         greatest(b.direct_humans,
                  CASE WHEN b.human_dwell THEN 1::bigint ELSE 0::bigint END,
                  CASE WHEN lc.id IS NOT NULL AND bool_or(b.direct_humans > 0 OR b.human_dwell) OVER (PARTITION BY b.cluster_id)
                       THEN 1::bigint ELSE 0::bigint END) AS humans,
         b.opened_at
    FROM base b LEFT JOIN lightning_clusters lc ON lc.id = b.cluster_id $f$;
CREATE FUNCTION public.fn_cash_hourly_table_capacity_census()
  RETURNS TABLE(table_id uuid, occupied bigint, humans bigint, opened_at timestamptz) LANGUAGE sql AS $f$
  SELECT c.* FROM public.fn_cash_hourly_table_census() c
    LEFT JOIN public.cash_hourly_table_origins o USING(table_id)
   WHERE NOT(coalesce(o.human_started, false) AND c.humans > 0) $f$;
CREATE FUNCTION public.fn_cash_hourly_table_excess(p_table_id uuid) RETURNS boolean LANGUAGE sql AS $f$
  WITH floor AS MATERIALIZED(SELECT * FROM public.fn_cash_hourly_table_capacity_census()),
  budget AS(SELECT greatest(0, r.table_cap - (SELECT count(*) FROM floor WHERE humans > 0)) n
              FROM public.fn_cash_hourly_table_range() r),
  ranked AS(SELECT table_id, row_number() OVER(ORDER BY opened_at NULLS LAST, table_id) n FROM floor WHERE humans = 0)
  SELECT EXISTS(SELECT 1 FROM ranked, budget WHERE table_id = p_table_id AND ranked.n > budget.n) $f$;
CREATE FUNCTION public.fn_cash_hourly_slot_plan()
  RETURNS TABLE(table_id uuid, occupied boolean, n bigint, budget bigint, yields boolean) LANGUAGE sql AS $f$
  WITH floor AS MATERIALIZED(SELECT * FROM public.fn_cash_hourly_table_capacity_census()),
  rm AS(SELECT greatest(0, r.table_cap - (SELECT count(*) FROM floor WHERE humans > 0))::bigint AS budget
          FROM public.fn_cash_hourly_table_range() r),
  ranked AS(SELECT f.table_id, row_number() OVER(ORDER BY f.opened_at NULLS LAST, f.table_id) AS n
              FROM floor f WHERE f.humans = 0)
  SELECT rk.table_id, true, rk.n, rm.budget, false FROM ranked rk CROSS JOIN rm $f$;
CREATE FUNCTION public.fn_cash_hourly_feeder_admissible(p_game uuid) RETURNS boolean LANGUAGE sql AS $f$
  SELECT NOT public.fn_cash_hourly_table_enabled()
      OR ((SELECT count(*) FROM public.fn_cash_hourly_table_capacity_census())
          < (SELECT r.table_cap FROM public.fn_cash_hourly_table_range() r)
          AND NOT EXISTS(SELECT 1 FROM public.cash_hourly_table_pacing p
                          WHERE p.scope = 'floor' AND p.next_open_at > clock_timestamp())) $f$;
CREATE FUNCTION public.fn_cash_cluster_human_demand(p_game_id uuid, p_now timestamptz DEFAULT clock_timestamp())
  RETURNS jsonb LANGUAGE sql STABLE AS $f$
  WITH seen AS (
    SELECT
      EXISTS (SELECT 1 FROM public.tables t
               WHERE t.cluster_id = p_game_id AND (t.lifecycle <> 'closed' OR t.lifecycle IS NULL)
                 AND NOT coalesce(t.is_deleted, false)
                 AND EXISTS (SELECT 1 FROM public.table_seats s LEFT JOIN public.profiles p ON p.id = s.user_id
                              WHERE s.table_id = t.id AND s.left_at IS NULL AND s.user_id IS NOT NULL
                                AND p.is_horse IS DISTINCT FROM true))
      OR EXISTS (SELECT 1 FROM public.lightning_pool_session ps LEFT JOIN public.profiles p ON p.id = ps.player_id
                  WHERE ps.cluster_id = p_game_id AND ps.exited_at IS NULL AND p.is_horse IS DISTINCT FROM true)
      OR EXISTS (SELECT 1 FROM public.cash_player_session cs LEFT JOIN public.profiles p ON p.id = cs.player_id
                  WHERE cs.cluster_id = p_game_id AND cs.closed_at IS NULL AND p.is_horse IS DISTINCT FROM true) AS present,
      (SELECT max(t.last_human_seen_at) FROM public.tables t WHERE t.cluster_id = p_game_id) AS last_seen,
      public.fn_cash_human_departure_dwell(p_game_id) AS dwell
  )
  SELECT jsonb_build_object(
    'present', s.present,
    'last_human_seen_at', s.last_seen,
    'dwell_minutes', (extract(epoch FROM s.dwell) / 60)::integer,
    'within_dwell', coalesce(s.last_seen > p_now - s.dwell, false),
    'demand', s.present OR coalesce(s.last_seen > p_now - s.dwell, false))
    FROM seen s $f$;
CREATE FUNCTION public.fn_horse_cash_game_allowed(text, numeric, numeric, uuid) RETURNS boolean LANGUAGE sql AS $f$ SELECT true $f$;
CREATE FUNCTION public.fn_plo_lightning_horse_admit(uuid, uuid, timestamptz) RETURNS void LANGUAGE sql AS $f$ SELECT $f$;
CREATE FUNCTION public.fn_lightning_pool_prefers_another_table(uuid) RETURNS boolean LANGUAGE sql AS $f$ SELECT false $f$;
"""


def run(args, sql=None):
    r = subprocess.run([str(x) for x in args], input=sql, text=True, capture_output=True, env=env, timeout=90)
    if r.returncode:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout.strip()


def q(sql):
    return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-U', 'postgres', '-d', 'postgres'], sql)


def attempt(sql):
    try:
        q(sql)
        return None
    except RuntimeError as e:
        return str(e)


def check(ok, label):
    if not ok:
        raise AssertionError(label)
    passed.append(label)
    print('PASS', label, flush=True)


def person(horse):
    i = str(uuid.uuid4())
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES ('{i}', {str(horse).lower()});")
    if horse:
        q(f"INSERT INTO public.ca_horse_active_roster VALUES ('{i}');")
    return i


def game(mode='lightning', handedness=6):
    g = str(uuid.uuid4())
    q(f"INSERT INTO public.cash_games(id, cluster_mode, handedness) VALUES ('{g}', '{mode}', {handedness});")
    return g


def table(g, name):
    return q(f"INSERT INTO public.tables(cluster_id, name) VALUES ('{g}', '{name}') RETURNING id;")


def seat(t, who):
    q("UPDATE public.lightning_horse_admission SET next_admission_at = '-infinity';")
    return q(f"INSERT INTO public.table_seats(table_id, user_id) VALUES ('{t}', '{who}') RETURNING id;")


def try_seat(t, who):
    q("UPDATE public.lightning_horse_admission SET next_admission_at = '-infinity';")
    return attempt(f"INSERT INTO public.table_seats(table_id, user_id) VALUES ('{t}', '{who}');")


def leave(seat_id):
    q(f"UPDATE public.table_seats SET left_at = now() WHERE id = '{seat_id}';")


def admit(t, who):
    """A Horse sits down: passes fn_cash_hourly_table_admit and the seat trigger."""
    return try_seat(t, who)


def room(g, exclude=None):
    ex = f"'{exclude}'" if exclude else 'NULL'
    return q(f"SELECT in_pool || ',' || players || ',' || humans || ',' || target FROM public.fn_ca_horse_lightning_pool_room('{g}', {ex});")


def opens(g):
    return q(f"SELECT public.fn_lightning_open_next_table('{g}', 5)->>'reason';") or 'opened'


def allowed(t):
    return q(f"SELECT allowed FROM public.fn_cash_hourly_table_admissions() WHERE table_id = '{t}';")


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q(SCHEMA)
    cand = CANDIDATE.read_text()
    pins = re.findall(r"IS DISTINCT FROM '([0-9a-f]{32})'", cand)
    for name, sig in [('fn_ca_horse_roster_seat_guard', 'fn_ca_horse_roster_seat_guard()'),
                      ('fn_lightning_horse_admit_paced', 'fn_lightning_horse_admit_paced(uuid,uuid,timestamp with time zone)'),
                      ('fn_lightning_open_next_table', 'fn_lightning_open_next_table(uuid,integer)'),
                      ('fn_cash_hourly_table_admissions', 'fn_cash_hourly_table_admissions()'),
                      ('fn_cash_hourly_table_admit', 'fn_cash_hourly_table_admit(uuid,uuid)')]:
        q((FIX / f'{name}.sql').read_text())
        got = q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));")
        want = PACED_MD5 if name == 'fn_lightning_horse_admit_paced' else None
        check(got == want if want else got in pins, f'the {name} fixture is production\'s bytes ({got[:8]})')
    q("CREATE TRIGGER zzzzzz_horse_roster_seat_guard BEFORE INSERT OR UPDATE OF user_id, table_id, left_at "
      "ON public.table_seats FOR EACH ROW WHEN ((new.left_at IS NULL)) EXECUTE FUNCTION fn_ca_horse_roster_seat_guard();")
    q("REVOKE ALL ON FUNCTION public.fn_lightning_horse_admit_paced(uuid,uuid,timestamptz) FROM PUBLIC;"
      "REVOKE ALL ON FUNCTION public.fn_ca_horse_roster_seat_guard() FROM PUBLIC;"
      "GRANT EXECUTE ON FUNCTION public.fn_ca_horse_roster_seat_guard() TO service_role;"
      "REVOKE ALL ON FUNCTION public.fn_lightning_open_next_table(uuid,integer) FROM PUBLIC;"
      "GRANT EXECUTE ON FUNCTION public.fn_lightning_open_next_table(uuid,integer) TO service_role;"
      "REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_admissions() FROM PUBLIC;"
      "GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_admissions() TO service_role;"
      "REVOKE ALL ON FUNCTION public.fn_cash_hourly_table_admit(uuid,uuid) FROM PUBLIC;"
      "GRANT EXECUTE ON FUNCTION public.fn_cash_hourly_table_admit(uuid,uuid) TO service_role;")

    # A pool of one person and 17 Horses: three full six-max rings.
    L = game()
    ring = [table(L, f'Ring {i}') for i in range(3)]
    human = person(False)
    seats = [seat(ring[0], human)]
    horses = [person(True) for _ in range(17)]
    for i, h in enumerate(horses):
        seats.append(seat(ring[(i + 1) // 6], h))
    newcomer = person(True)

    # 2a. RED before (hourly cap off): unbounded 4th ring.
    joined = table(L, 'Joined')
    check(admit(joined, newcomer) is None, 'before: an 18-player pool with one person seats another Horse')
    q(f"DELETE FROM public.table_seats WHERE user_id = '{newcomer}';")
    q(f"UPDATE public.tables SET lifecycle = 'closed' WHERE id = '{joined}';")
    check(opens(L) == 'opened', 'before: Horse buyers open a fourth table for it')
    fourth = q(f"SELECT id FROM public.tables WHERE cluster_id = '{L}' AND name = 'opened';")
    check(allowed(fourth) == 't', "before: the fleet is offered the new table's chairs")
    q(f"DELETE FROM public.tables WHERE id = '{fourth}'; DELETE FROM public.cash_cluster_events;")
    q(f"UPDATE public.tables SET lifecycle = 'live' WHERE id = '{joined}';")

    # 2b. RED before (Cross-Wave BUG #1): under full horse-only floor cap (cap = 4:
    # L's pre-migration Ring 1 & Ring 2 + Floor1 + Floor2 = 4), a new 1-human
    # Lightning pool L_cap (human-started CapRing1 at 6 players) is stranded and refused Ring 2!
    floor_g1, floor_g2 = game('must_move'), game('must_move')
    floor_t1, floor_t2 = table(floor_g1, 'Floor1'), table(floor_g2, 'Floor2')
    seat(floor_t1, person(True))
    seat(floor_t2, person(True))
    L_cap = game()
    L_cap_r1 = table(L_cap, 'CapRing1')
    cap_human = person(False)
    seat(L_cap_r1, cap_human)
    for _ in range(5):
        seat(L_cap_r1, person(True))
    q("UPDATE public.test_hourly_ctl SET enabled = true, cap = 4;")
    q("INSERT INTO public.cash_hourly_table_pacing(scope, next_open_at) VALUES ('floor', clock_timestamp() + interval '10 minutes');")
    check(opens(L_cap) == 'hourly_cap', 'before (BUG #1): full horse-only floor cap blocks Ring 2 of a 1-human Lightning pool')
    L_cap_r2_manual = table(L_cap, 'CapRing2Manual')
    check(allowed(L_cap_r2_manual) == 'f', 'before (BUG #1): admissions refuses empty Ring 2 under full floor cap')
    cap_err = admit(L_cap_r2_manual, person(True))
    check(cap_err is not None and 'cash_hourly_table_cap_reached:4' in cap_err,
          'before (BUG #1): fn_cash_hourly_table_admit refuses Horse on empty Ring 2 under full floor cap')
    q(f"DELETE FROM public.tables WHERE id = '{L_cap_r2_manual}';")
    q("UPDATE public.test_hourly_ctl SET enabled = false, cap = 100; DELETE FROM public.cash_hourly_table_pacing;")

    # A drifted predecessor fails closed and leaves nothing behind.
    adm = q("SELECT pg_get_functiondef('public.fn_cash_hourly_table_admissions()'::regprocedure);")
    q(adm.replace('SELECT t.id,', 'SELECT  t.id,', 1))
    err = attempt(cand)
    check(err is not None and 'pool_sized_to_its_people_predecessor_changed:fn_cash_hourly_table_admissions' in err,
          'a drifted admissions fails closed')
    check(q("SELECT to_regprocedure('public.fn_ca_horse_lightning_pool_room(uuid,uuid)') IS NULL;") == 't',
          'the refused install left nothing behind')
    q((FIX / 'fn_cash_hourly_table_admissions.sql').read_text())

    # 3a. Apply & verify pool sizing invariants.
    q(cand)
    check(q("SELECT md5(pg_get_functiondef('public.fn_lightning_horse_admit_paced(uuid,uuid,timestamp with time zone)'::regprocedure));") == PACED_MD5,
          "the paced door keeps its exact bytes (readiness law_10_5 recognition holds)")
    check(room(L) == 'true,18,1,18', 'one person: 18 players against a target of three rings (18)')
    err = admit(joined, newcomer)
    check(err is not None and 'LIGHTNING_ADMISSION_DEMAND: the pool already holds the players its people need' in err,
          'GREEN: at target a Horse seat is refused with LIGHTNING_ADMISSION_DEMAND')
    check(allowed(joined) == 'f', 'GREEN: at target a free chair is not offered to the fleet')
    q(f"UPDATE public.tables SET lifecycle = 'closed' WHERE id = '{joined}';")
    check(opens(L) == 'pool_holds_its_players', 'GREEN: Horse buyers open no table for a pool at target')
    check(q(f"SELECT count(*) FROM public.tables WHERE cluster_id = '{L}' AND lifecycle = 'live';") == '3',
          'GREEN: the pool still has three tables')
    q(f"UPDATE public.tables SET lifecycle = 'live' WHERE id = '{joined}';")
    visitor = person(False)
    check(try_seat(joined, visitor) is None, 'GREEN: a person is seated at a pool at target')
    check(room(L) == 'true,19,2,24', 'and the person raises the target by one ring (24)')
    q(f"UPDATE public.table_seats SET left_at = now() WHERE user_id = '{visitor}';")
    leave(seats[-1])
    check(allowed(ring[2]) == 't' and allowed(joined) == 't', 'GREEN: below target the free chairs are offered again')
    leave(seats[-2])
    check(room(L) == 'true,16,1,18', 'below target: 16 players')
    check(admit(ring[2], newcomer) is None, 'GREEN: below target a Horse is seated exactly as before')
    gap = q(f"SELECT extract(epoch FROM next_admission_at - last_admitted_at) FROM public.lightning_horse_admission WHERE game_id = '{L}';")
    check(70 <= float(gap) <= 90, f'GREEN: the 70-90 s arrival pace is unchanged ({gap} s)')
    q("UPDATE public.lightning_horse_admission SET next_admission_at = 'infinity';")
    err = attempt(f"INSERT INTO public.table_seats(table_id, user_id) VALUES ('{ring[2]}', '{person(True)}');")
    check(err is not None and 'LIGHTNING_ADMISSION_PACED' in err, 'GREEN: below target the pace still spaces arrivals')
    seats.append(q(f"SELECT id FROM public.table_seats WHERE user_id = '{newcomer}' AND left_at IS NULL;"))
    check(room(L, newcomer) == 'true,16,1,18', 'the player being seated is not counted twice')
    check(room(L) == 'true,17,1,18', 'and counts once seated')
    q(f"UPDATE public.table_seats SET stack = 50 WHERE user_id = '{newcomer}';")
    q(f"UPDATE public.table_seats SET user_id = user_id WHERE user_id = '{horses[0]}' AND left_at IS NULL;")
    check(room(L) == 'true,17,1,18', 'a seated Horse keeps its seat through ordinary updates')

    # A second person: one more ring (24).
    second = person(False)
    seat(ring[2], second)
    check(room(L) == 'true,18,2,24', 'two people: the target is four rings (24)')
    check(admit(ring[2], person(True)) is None, 'GREEN: two people at 18 players still take Horses')

    # 3b. GREEN after (Cross-Wave BUG #1): under full floor cap (cap = 4: L's 2 pre-migration rings + 2 Must-Move tables)
    # + floor pacing, L_cap (1 human + 5 Horses = 6 players, target 18) opens Ring 2 & Ring 3, seats up to 18,
    # preserves both Must-Move floor tables (neither becomes excess), and stops cleanly at 18!
    q("UPDATE public.test_hourly_ctl SET enabled = true, cap = 4;")
    q("INSERT INTO public.cash_hourly_table_pacing(scope, next_open_at) VALUES ('floor', clock_timestamp() + interval '10 minutes');")
    check(opens(L_cap) == 'opened', 'GREEN (cap=2): 1-human Lightning pool at 6 players opens Ring 2 despite full floor cap')
    L_cap_r2 = q(f"SELECT id FROM public.tables WHERE cluster_id = '{L_cap}' AND name = 'opened' ORDER BY created_at DESC LIMIT 1;")
    check(allowed(L_cap_r2) == 't', 'GREEN (cap=2): admissions offers empty Ring 2 despite full floor cap and floor pacing')
    for _ in range(6):
        check(admit(L_cap_r2, person(True)) is None, 'GREEN (cap=2): Ring 2 seats Horse up to 12')
    check(q(f"SELECT human_started FROM public.cash_hourly_table_origins WHERE table_id = '{L_cap_r2}';") == 't',
          'GREEN (cap=2): Ring 2 records human_started = true as human-demand pool expansion')
    check(opens(L_cap) == 'opened', 'GREEN (cap=2): 1-human Lightning pool at 12 players opens Ring 3')
    L_cap_r3 = q(f"SELECT id FROM public.tables WHERE cluster_id = '{L_cap}' AND id NOT IN ('{L_cap_r1}', '{L_cap_r2}');")
    check(allowed(L_cap_r3) == 't', 'GREEN (cap=2): admissions offers empty Ring 3')
    for _ in range(6):
        check(admit(L_cap_r3, person(True)) is None, 'GREEN (cap=2): Ring 3 seats Horse up to 18')
    check(room(L_cap) == 'true,18,1,18', 'GREEN (cap=2): 1-human Lightning pool reached full 3-ring target (18)')
    check(opens(L_cap) == 'pool_holds_its_players', 'GREEN (cap=2): at 18 players Ring 4 is refused (pool_holds_its_players)')
    check(q(f"SELECT public.fn_cash_hourly_table_excess('{floor_t1}') OR public.fn_cash_hourly_table_excess('{floor_t2}');") == 'f',
          'GREEN (cap=2): neither Must-Move floor table is pushed into excess while human demand is active')
    # When the human leaves and no dwell remains, Rings 2 & 3 re-enter capacity_census (humans=0) and drain!
    q(f"UPDATE public.table_seats SET left_at = now() WHERE table_id = '{L_cap_r1}' AND user_id = '{cap_human}';")
    check(q(f"SELECT public.fn_ca_lightning_pool_needs_ring('{L_cap}');") == 'f',
          'GREEN (cap=2): without human demand, fn_ca_lightning_pool_needs_ring returns false')
    check(q(f"SELECT count(*) FROM public.fn_cash_hourly_table_capacity_census() WHERE table_id IN ('{L_cap_r2}', '{L_cap_r3}');") == '2',
          'GREEN (cap=2): once human demand ends, Rings 2 & 3 re-enter capacity_census for normal drain')
    q("UPDATE public.test_hourly_ctl SET enabled = false, cap = 100; DELETE FROM public.cash_hourly_table_pacing;")

    # Nobody in the pool (the human dwell): two rings, Dan's "Fill each to 10-12".
    D = game()
    dt = [table(D, 'A'), table(D, 'B')]
    d_seats = [seat(dt[i // 6], person(True)) for i in range(12)]
    check(room(D) == 'true,12,0,12', 'nobody in the pool: target two rings (12)')
    err = admit(dt[1], person(True))
    check(err is not None and 'LIGHTNING_ADMISSION_DEMAND' in err, 'GREEN: a horse-only pool at 12 takes no more Horses')
    leave(d_seats[0])
    check(admit(dt[0], person(True)) is None, 'GREEN: a horse-only pool at 11 takes the 12th')

    # pending_off pools are sized too; a different ring size scales with it.
    q(f"UPDATE public.cash_games SET cluster_mode = 'pending_off' WHERE id = '{D}';")
    check(room(D) == 'true,12,0,12', 'a pending_off pool is still a pool')
    err = admit(dt[1], person(True))
    check(err is not None and 'LIGHTNING_ADMISSION_DEMAND' in err, 'GREEN: a pending_off pool is sized the same way')
    E = game(handedness=4)
    check(room(E) == 'true,0,0,8', 'the ring is the game\'s own handedness (4-max: 8)')

    # Must-move and non-pool games are untouched.
    M = game('must_move')
    mt = [table(M, f'M{i}') for i in range(6)]
    for i in range(30):
        seat(mt[i // 5], person(True))
    check(room(M) == 'false,30,0,12', 'a must-move game is not a pool')
    check(admit(mt[5], person(True)) is None, 'GREEN: a must-move game with 30 Horses admits exactly as before')
    check(allowed(mt[5]) == 't', 'GREEN: admissions offers must-move tables as before')
    lone = person(False)
    R = game('must_move')
    rt = [table(R, 'R1'), table(R, 'R2')]
    seat(rt[0], lone)
    err = admit(rt[1], person(True))
    check(err is not None and 'heads-up opponent belongs at the waiting human table' in err,
          'GREEN: the heads-up rescue is unchanged')
    check(q(f"SELECT public.fn_ca_horse_lightning_pool_full('{uuid.uuid4()}');") == 'f', 'an unknown game is not full')
    q(f"UPDATE public.cash_games SET lightning_enabled = false WHERE id = '{L}';")
    check(room(L).startswith('false,'), 'a game with Lightning off is not a pool')
    q(f"UPDATE public.cash_games SET lightning_enabled = true WHERE id = '{L}';")
    check(q(f"SELECT count(*) FROM public.cash_cluster_events WHERE game_id = '{L}';") == '0', 'no table was opened for a full pool')

    # 4. Grants, live-proof, replay.
    for fn in ('fn_ca_horse_lightning_pool_room(uuid,uuid)',
               'fn_ca_horse_lightning_pool_full(uuid,uuid)',
               'fn_ca_lightning_pool_needs_ring(uuid,uuid)'):
        check(q(f"SELECT has_function_privilege('anon','public.{fn}','EXECUTE') OR has_function_privilege('authenticated','public.{fn}','EXECUTE');") == 'f',
              f'{fn}: anon and authenticated cannot execute')
        check(q(f"SELECT has_function_privilege('service_role','public.{fn}','EXECUTE');") == 't', f'{fn}: service_role executes')
    check(q("SELECT has_function_privilege('service_role','public.fn_lightning_horse_admit_paced(uuid,uuid,timestamptz)','EXECUTE');") == 'f',
          'the Horse door stays trigger-only')
    check(q("SELECT has_function_privilege('service_role','public.fn_cash_hourly_table_admissions()','EXECUTE') "
            "AND has_function_privilege('service_role','public.fn_lightning_open_next_table(uuid,integer)','EXECUTE') "
            "AND has_function_privilege('service_role','public.fn_cash_hourly_table_admit(uuid,uuid)','EXECUTE');") == 't',
          'admissions, opener, and admit keep their service_role grant')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', cand, re.M)
    check(m is not None and q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    for sig in ('fn_ca_horse_roster_seat_guard()', 'fn_lightning_horse_admit_paced(uuid,uuid,timestamp with time zone)',
                'fn_lightning_open_next_table(uuid,integer)', 'fn_cash_hourly_table_admissions()',
                'fn_cash_hourly_table_admit(uuid,uuid)', 'fn_ca_horse_lightning_pool_room(uuid,uuid)',
                'fn_ca_horse_lightning_pool_full(uuid,uuid)', 'fn_ca_lightning_pool_needs_ring(uuid,uuid)'):
        print('POSTIMAGE', sig, q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));"))
    err = attempt(cand)
    check(err is not None and 'pool_sized_to_its_people_predecessor_changed' in err, 'a replay fails closed')
    print(f'ALL {len(passed)} CHECKS PASSED')
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w, ignore_errors=True)
