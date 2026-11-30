#!/usr/bin/env python3
"""THE MOST PLAYED GAMES GET THE TABLES (20261129225316), proved on a disposable
PostgreSQL.

Dan 2026-11-29: "WHY AREN'T THEIR 2 OR 3 TABLES RUNNING FOR THE POPULAR GAMES,
WITH WAITING LISTS?" ... "GAMES SHOULD BE CONSOLIDATED INTO SMALLER GAMES WITH
MORE PLAYER IN EACH GAME, RATHER THEN MORE GAME TYPES."

Rebuilds production's installed hourly-cap chain from the repository (the
owed-main proof's chain, plus 20261124072701, 20261125040442, the
last-human stamp of 20261112022000 and the game roster trigger of
20260909181259), then proves:
1. The candidate's seven pinned preimage MD5s match the installed chain.
2. RED before: at a full cap the most played game's empty Main 1 is refused,
   and over the cap the drain takes the NEWEST table, a popular game's, while
   a game nobody plays keeps its older one.
3. GREEN after: popularity is backfilled from tables.last_human_seen_at; the
   plan covers every counted Horse-only table; over the cap the least played
   table is excess and the drain candidate and closes, and nothing may take a
   slot while the floor is over; at a full cap the most played game's empty
   Main 1 is admitted by admissions, admit and the seat-call question alike,
   and the worst kept table becomes excess; a Lightning pool's next ring of a
   more played game takes a slot; a never-played game cannot displace anyone.
4. A running game's next table (fn_cash_hourly_feeder_admissible) takes a slot
   by rank only with a fresh heartbeat carrying owed_starts_admitted_only, never
   while paced or over the cap, never as a 4th table over another game's 1st.
5. The roster trigger counts each table once per Chicago day a person sits
   at it, and writes the roster row exactly as before.
6. A person is never refused; ACLs, RLS, @live-proof TRUE, fail-closed replay.
No production connection is made.
"""
import ast, json, os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
FIX = ROOT / 'scripts/ci/fixtures'
CANDIDATE = MIG / '20261129225316_popular_games_get_the_tables.sql'
SIBLING = ROOT / 'scripts/ci/test-a-called-name-keeps-its-place-postgres.py'
CLUB = 'c1000000-0000-4000-8000-000000000001'

if os.environ.get('PG_BIN'):
    PG = P(os.environ['PG_BIN'])
elif os.uname().sysname == 'Darwin':
    PG = P('/opt/homebrew/opt/postgresql@17/bin')
else:
    installed = sorted(
        P('/usr/lib/postgresql').glob('*/bin'),
        key=lambda p: int(p.parent.name) if p.parent.name.isdigit() else -1,
        reverse=True,
    )
    PG = next((p for p in [P('/usr/lib/postgresql/17/bin'), *installed] if (p / 'initdb').is_file()), None)
    if PG is None:
        raise SystemExit('PostgreSQL server binaries unavailable; provide PG_BIN')

parent = P(os.environ.get('TMPDIR', str(ROOT / 'work')))
parent.mkdir(exist_ok=True)
w = P(tempfile.mkdtemp(prefix='hc-pop-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []

HEARTBEAT = '''
CREATE TABLE ca_horse_fleet_heartbeat(id bigserial PRIMARY KEY,beat_at timestamptz NOT NULL DEFAULT now(),cycle_ms integer,
  horses_total integer,horses_seated integer,horses_idle integer,horses_stuck integer,tables_seen integer,tables_seeded integer,
  seats_filled integer,seats_released integer,policy_version timestamptz,degraded boolean,detail jsonb);
CREATE INDEX ca_horse_fleet_heartbeat_beat_at_idx ON ca_horse_fleet_heartbeat(beat_at DESC);
'''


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


def attempt(sql):
    try:
        q(sql)
        return None
    except RuntimeError as e:
        return str(e)


def function_block(path, name, terminator):
    text = path.read_text()
    start = text.index('CREATE OR REPLACE FUNCTION public.' + name + '(')
    end = text.index(terminator, start) + len(terminator)
    return text[start:end]


def sibling_schema():
    tree = ast.parse(SIBLING.read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(getattr(t, 'id', None) == 'SCHEMA' for t in node.targets):
            return ast.literal_eval(node.value)
    raise SystemExit('SCHEMA not found in ' + str(SIBLING))


def uid(label):
    return q(f"SELECT md5('{label}')::uuid;")


def cap():
    return int(q('SELECT table_cap FROM public.fn_cash_hourly_table_range();'))


def census():
    return int(q('SELECT count(*) FROM public.fn_cash_hourly_table_capacity_census();'))


def horses(prefix, n):
    q(f"""INSERT INTO profiles(id,is_horse) SELECT md5('{prefix}'||i)::uuid,true FROM generate_series(1,{n}) i
          ON CONFLICT DO NOTHING;
          INSERT INTO ca_horse_active_roster SELECT md5('{prefix}'||i)::uuid FROM generate_series(1,{n}) i;""")


def game(name, mode='must_move'):
    q(f"INSERT INTO cash_games(id,club_id,variant,sb,bb,cluster_mode) VALUES('{uid(name)}','{CLUB}','nlh',1,2,'{mode}');")


def history(name, n, newest_hours_ago):
    """n closed tables of the game a person sat at, the newest `newest_hours_ago` hours ago."""
    if n <= 0:
        return
    q(f"""INSERT INTO tables(id,name,club_id,cluster_id,status,lifecycle,last_human_seen_at)
          SELECT md5('{name}:hist'||i)::uuid,'old','{CLUB}','{uid(name)}','closed','closed',
                 clock_timestamp()-make_interval(hours => {newest_hours_ago})-((i-1) % 5)*interval '1 day'
          FROM generate_series(1,{n}) i;""")


def live_table(name, label, seated, minutes_old, role='main', main_index=1):
    """A running Horse-only table of the game, opened `minutes_old` minutes ago."""
    t = uid(f'{name}:{label}')
    horses(f'{name}{label}h', seated)
    q(f"""ALTER TABLE table_seats DISABLE TRIGGER roster_guard;
          INSERT INTO tables(id,name,club_id,cluster_id,max_players,status,lifecycle,role,main_index,created_at)
                 VALUES('{t}','{label}','{CLUB}','{uid(name)}',6,'running','live','{role}',{main_index if main_index else 'NULL'},
                        clock_timestamp()-make_interval(mins => {minutes_old}));
          INSERT INTO table_seats(table_id,user_id,seat_number)
                 SELECT '{t}',md5('{name}{label}h'||i)::uuid,i FROM generate_series(1,{seated}) i;
          INSERT INTO engine_table_leases VALUES('{t}','engine',md5('lease')::uuid);
          ALTER TABLE table_seats ENABLE TRIGGER roster_guard;""")
    return t


def empty_table(name, label, role='main', main_index=1, lifecycle='live'):
    t = uid(f'{name}:{label}')
    q(f"""INSERT INTO tables(id,name,club_id,cluster_id,max_players,status,lifecycle,role,main_index)
          VALUES('{t}','{label}','{CLUB}','{uid(name)}',6,'waiting','{lifecycle}','{role}',{main_index if main_index else 'NULL'});
          INSERT INTO engine_table_leases VALUES('{t}','engine',md5('lease')::uuid);""")
    return t


def floor_clock_passes():
    q("UPDATE cash_hourly_table_pacing SET next_open_at='-infinity', next_close_at='-infinity' WHERE scope='floor';")


def horse_starts(table, who):
    horses(who, 1)
    floor_clock_passes()
    return attempt(f"INSERT INTO table_seats(table_id,user_id,seat_number) VALUES('{table}',md5('{who}1')::uuid,1);")


def allowed(table):
    return q(f"SELECT allowed FROM public.fn_cash_hourly_table_admissions() WHERE table_id='{table}';")


def drain():
    return q('SELECT public.fn_cash_hourly_table_drain_candidate();')


def beat(admitted_only, age_seconds=5):
    q(f"""INSERT INTO ca_horse_fleet_heartbeat(beat_at,detail)
          VALUES(clock_timestamp()-interval '{age_seconds} seconds',
                 jsonb_build_object('variety_owed_games','[]'::jsonb,'owed_starts_admitted_only',{str(admitted_only).lower()}));""")


def feeder_ok(name):
    return q(f"SELECT public.fn_cash_hourly_feeder_admissible('{uid(name)}');") == 't'


def close(table):
    op = q('SELECT gen_random_uuid();')
    return json.loads(q(f"SELECT public.fn_cash_hourly_table_close('{table}'::uuid, '{op}', 'engine', md5('lease')::uuid);"))


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q(sibling_schema())
    q(HEARTBEAT)
    q(
        """
        CREATE TABLE test_cashouts(occupancy_id uuid PRIMARY KEY, amount numeric, receipt jsonb);
        CREATE OR REPLACE FUNCTION public.fn_cashout_seat_occupancy(
          p_user_id uuid, p_table_id uuid, p_seat_number integer, p_occupancy_id uuid, p_leave_mode text DEFAULT NULL
        ) RETURNS jsonb LANGUAGE plpgsql AS $$
        DECLARE s public.table_seats%ROWTYPE; r jsonb;
        BEGIN
          SELECT receipt INTO r FROM public.test_cashouts WHERE occupancy_id = p_occupancy_id;
          IF FOUND THEN RETURN r; END IF;
          SELECT * INTO STRICT s FROM public.table_seats
           WHERE occupancy_id = p_occupancy_id AND table_id = p_table_id
             AND user_id = p_user_id AND seat_number = p_seat_number AND left_at IS NULL FOR UPDATE;
          r := jsonb_build_object('ok', true, 'stack', s.stack, 'credited', true,
                                  'seat_number', p_seat_number, 'occupancy_id', p_occupancy_id,
                                  'user_id', p_user_id, 'table_id', p_table_id);
          UPDATE public.profiles SET balance = balance + s.stack WHERE id = p_user_id;
          UPDATE public.table_seats SET left_at = clock_timestamp() WHERE id = s.id;
          INSERT INTO public.test_cashouts VALUES (p_occupancy_id, s.stack, r);
          RETURN r;
        END $$;
        """
    )
    for fixture in ['hourly-cash-caps/roster.sql', 'hourly-cash-caps/lightning-legality.sql', 'unattended-offer-preimage.sql']:
        q((FIX / fixture).read_text())
    q(
        'CREATE TRIGGER roster_guard BEFORE INSERT OR UPDATE OF user_id,table_id,left_at ON table_seats '
        'FOR EACH ROW WHEN(NEW.left_at IS NULL) EXECUTE FUNCTION fn_ca_horse_roster_seat_guard();'
    )
    for name in [
        '20261116153902_enforce_owner_hourly_cash_table_caps_with_human_expansion.sql',
        '20261116194028_human_started_cash_games_remain_additional_hourly_capacity.sql',
        '20261112105743_lightning_throughput_baseline_names_the_installed_admission_.sql',
        '20261116200642_cash_throughput_cohorts_name_the_adopted_hourly_admission_co.sql',
        '20261020201931_unattended_cash_game_offers.sql',
        '20261023094000_a_lapsed_game_seat_offer_leaves_the_waitlist.sql',
    ]:
        q((MIG / name).read_text())
    q('BEGIN;' + function_block(MIG / '20261121174545_full_ring_feeder_and_opening_count_honour_hourly_cap.sql',
                                'fn_cash_hourly_feeder_admissible', '$f$;') + 'COMMIT;')
    q((MIG / '20261123013241_a_called_name_keeps_its_place_under_the_hourly_cap.sql').read_text())
    q((MIG / '20261124072701_an_owed_main_starts_before_an_extra_table.sql').read_text())
    q((MIG / '20261125040442_hourly_cash_census_single_pass_open_tables_and_fast_close.sql').read_text())
    # The last-human stamp of 20261112022000 (its rake-target and money-trigger
    # registry rows belong to tables this fixture does not carry).
    q('ALTER TABLE tables ADD COLUMN IF NOT EXISTS last_human_seen_at timestamptz;')
    q('BEGIN;' + function_block(MIG / '20261112022000_a_table_remembers_its_last_human.sql',
                                'fn_note_human_seat_seen', '$fn$;') + 'COMMIT;')
    q('CREATE TRIGGER zz_note_human_seat_seen AFTER INSERT OR DELETE OR UPDATE OF leave_pending, is_sitting_out '
      'ON table_seats FOR EACH ROW EXECUTE FUNCTION fn_note_human_seat_seen();')
    # The game roster and its seat trigger as production runs them (the body of
    # 20260909181259, built there inside dynamic SQL).
    q('''CREATE TABLE cash_game_roster(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid, user_id uuid,
           joined_at timestamptz, left_at timestamptz, seat_change_used_at timestamptz);
         CREATE UNIQUE INDEX idx_cash_game_roster_open ON cash_game_roster(game_id, user_id) WHERE left_at IS NULL;
         CREATE TABLE cash_seat_change_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid, user_id uuid,
           from_table_id uuid, to_table_id uuid, status text, note text, move_id uuid,
           created_at timestamptz DEFAULT clock_timestamp(), resolved_at timestamptz);''')
    roster_src = (MIG / '20260909181259_a_leave_cancels_the_move_and_a_move_says_why_it_expired.sql').read_text()
    start = roster_src.index('CREATE OR REPLACE FUNCTION public.fn_cash_game_roster_track()')
    end = roster_src.index('$function$', roster_src.index('AS $function$', start) + len('AS $function$')) + len('$function$')
    q('BEGIN;' + roster_src[start:end] + ';COMMIT;')
    q('CREATE TRIGGER trg_cash_game_roster_track AFTER INSERT OR UPDATE OF left_at, user_id ON table_seats '
      'FOR EACH ROW EXECUTE FUNCTION fn_cash_game_roster_track();')
    q("INSERT INTO clubs(id) VALUES('" + CLUB + "') ON CONFLICT DO NOTHING;")
    q("UPDATE cash_hourly_table_pacing SET enabled_instance_id='engine' WHERE scope='floor';")
    floor_clock_passes()

    # 1. Preimages pinned by the candidate equal the installed chain.
    text = CANDIDATE.read_text()
    pinned = dict(re.findall(r"\('(fn_[a-z_]+\([a-z,]*\))',\s*'([0-9a-f]{32})'\)", text))
    check(len(pinned) == 7, f'migration pins seven predecessors ({len(pinned)})')
    for sig, digest in pinned.items():
        got = q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));")
        check(got == digest, f'preimage digest matches installed {sig}')

    c = cap()
    check(c >= 5, f'the hour has a cap of at least five tables ({c})')
    # The floor: c counted Horse-only tables, every one a different game.
    #   P: played 10 times this week, its one table the NEWEST on the floor.
    #   D: never played by a person, its one table the OLDEST.
    #   L: a Lightning pool played 5 times, ring 1 dealing, ring 2 empty.
    #   M1..Mk: played 3 times each, Mi last played i+1 hours ago.
    #   Z: played 25 times (PLO5 1/2 Madness on 2026-11-29), NO table dealing.
    for g in ['P', 'D', 'Z']:
        game(g)
    game('L', 'lightning')
    k = c - 3
    for i in range(1, k + 1):
        game(f'M{i}')
        history(f'M{i}', 3, i + 1)
    history('P', 10, 1)
    history('L', 5, 2)
    history('Z', 25, 1)
    d_table = live_table('D', 'Main 1', 6, 300)
    l_ring1 = live_table('L', 'Ring 1', 6, 250)
    m_tables = {i: live_table(f'M{i}', 'Main 1', 6, 200 - i) for i in range(1, k + 1)}
    p_table = live_table('P', 'Main 1', 6, 10)
    z_main = empty_table('Z', 'Main 1')
    l_ring2 = empty_table('L', 'Ring 2', main_index=2)
    floor_clock_passes()
    check(census() == c, f'the floor holds {c} of {c} counted tables, one per game')

    # 2. RED before.
    check(allowed(z_main) == 'f', 'before: the most played game, with no table, is refused at a full cap')
    red = horse_starts(z_main, 'zred')
    check(red is not None and 'cash_hourly_table_cap_reached' in red, 'before: a Horse cannot start it')
    over = live_table('M1', 'Feeder', 6, 1, role='feeder', main_index=None)
    check(census() == c + 1, 'one table over the cap')
    check(drain() == over, 'before: over the cap the NEWEST table is drained, whoever plays its game')
    q(f"UPDATE table_seats SET left_at=clock_timestamp() WHERE table_id='{over}';")
    q(f"UPDATE table_seats SET left_at=clock_timestamp() WHERE table_id='{p_table}';")
    p_table = live_table('P', 'Main 1b', 6, 1)
    check(census() == c, 'the popular game P now holds the newest table at a full cap')
    over = live_table('M1', 'Feeder 2', 6, 300, role='feeder', main_index=None)
    check(drain() == p_table, 'before: over the cap the drain takes the most played running game, not the one nobody plays')

    # 3. Apply the candidate.
    q(CANDIDATE.read_text())
    pop = {r['game_id']: r for r in json.loads(q('SELECT json_agg(row_to_json(p)) FROM public.fn_cash_game_popularity() p;'))}
    check(pop[uid('Z')]['human_tables_7d'] == 25 and pop[uid('P')]['human_tables_7d'] == 10
          and pop[uid('L')]['human_tables_7d'] == 5 and pop[uid('M1')]['human_tables_7d'] == 3,
          'after: popularity is backfilled from the tables a person sat at')
    check(uid('D') not in pop, 'after: a game nobody ever played has no popularity row')
    plan_occ = int(q('SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE occupied;'))
    check(plan_occ == census(), f'after: the plan ranks every counted Horse-only table ({plan_occ})')

    # Over the cap: the least played table is excess, and nothing takes a slot.
    check(drain() == d_table, 'after: over the cap the drain takes the game nobody plays')
    check(q(f"SELECT public.fn_cash_hourly_table_excess('{d_table}');") == 't', 'after: that table is excess')
    check(q(f"SELECT public.fn_cash_hourly_table_excess('{p_table}');") == 'f', 'after: the most played running game is kept')
    check(q(f"SELECT public.fn_cash_hourly_table_excess('{over}');") == 'f', 'after: so is a played game\'s second table')
    check(allowed(z_main) == 'f', 'after: over the cap no empty table may take a slot, however played')
    res = close(d_table)
    check(res.get('closed') is True, f'after: the least played table closes at its hand boundary ({res})')
    check(census() == c, 'after: the floor is back at its cap')

    # At a full cap the most played game takes the worst kept table's slot.
    worst = q('SELECT table_id FROM public.fn_cash_hourly_slot_plan() WHERE occupied ORDER BY n DESC LIMIT 1;')
    check(worst == m_tables[k], 'after: the worst kept table is the least played, least recently played game')
    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id='{z_main}';") == 't',
          'after: the most played game\'s empty Main 1 outranks it')
    check(allowed(z_main) == 't', 'after: admissions admit that Main 1 at a full cap')
    horses('zcall', 1)
    check(q(f"SELECT public.fn_cash_hourly_call_admissible('{z_main}', md5('zcall1')::uuid);") == 't',
          'after: a called Horse would be seated there too (seat call and admit agree)')
    check(allowed(l_ring2) == 't', 'after: a more played Lightning pool\'s next ring may take a slot')
    never = empty_table('D', 'Main 1 again')
    check(allowed(never) == 'f', 'after: a game nobody plays cannot take anyone\'s slot')
    ok = horse_starts(z_main, 'zgreen')
    check(ok is None, f'after: a Horse starts the most played game at a full cap ({ok})')
    check(census() == c + 1, 'after: the floor is one over while the worst table finishes its hand')
    check(drain() == m_tables[k], 'after: the worst kept table is now the drain candidate')
    check(q(f"SELECT public.fn_cash_hourly_table_excess('{z_main}');") == 'f', 'after: the started game is kept')
    check(allowed(l_ring2) == 'f', 'after: one swap at a time: nothing else takes a slot while the floor is over')
    yfail = horse_starts(l_ring2, 'lring')
    check(yfail is not None and 'cash_hourly_table_cap_reached' in yfail, 'after: admit refuses the ring while over')
    res = close(m_tables[k])
    check(res.get('closed') is True and census() == c, 'after: the worst table closes and the floor is at its cap')

    # 4. A running game's next table, by rank, only with the new engine's beat.
    floor_clock_passes()
    check(not feeder_ok('P'), 'feeder: with no heartbeat the opener asks its old question (full cap: no)')
    beat(False)
    check(not feeder_ok('P'), 'feeder: an engine that still holds extra tables gets no ranked feeder')
    beat(True)
    check(feeder_ok('P'), 'feeder: with owed_starts_admitted_only the played game\'s 2nd table outranks a less played 1st')
    check(not feeder_ok('D'), 'feeder: a game nobody plays never displaces a played one')
    q("UPDATE cash_hourly_table_pacing SET next_open_at=clock_timestamp()+interval '3 minutes' WHERE scope='floor';")
    check(not feeder_ok('P'), 'feeder: never while the floor clock is running')
    floor_clock_passes()
    q('TRUNCATE ca_horse_fleet_heartbeat;')
    beat(True, age_seconds=120)
    check(not feeder_ok('P'), 'feeder: a stale heartbeat grants nothing')
    beat(True)
    p2 = live_table('P', 'Feeder 1', 6, 1, role='feeder', main_index=None)
    check(not feeder_ok('P'), 'feeder: never while the floor is over its cap')
    q(f"UPDATE table_seats SET left_at=clock_timestamp() WHERE table_id IN ('{m_tables[k-1]}');")
    p3 = live_table('P', 'Feeder 2', 6, 1, role='feeder', main_index=None)
    q(f"UPDATE table_seats SET left_at=clock_timestamp() WHERE table_id IN ('{m_tables[k-2]}');")
    check(census() == c, 'P now runs three tables at a full cap')
    check(not feeder_ok('P'), 'feeder: a 4th table never outranks another game\'s 1st')
    check(q(f"SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE occupied AND n > budget;") == '0',
          'P\'s three tables and every 1st table are all kept')

    # 5. The trigger counts each table once per Chicago day.
    q("INSERT INTO profiles(id,is_horse) VALUES(md5('woowoo')::uuid,false);")
    target = m_tables[1]
    before = int(q(f"SELECT coalesce(sum(human_tables),0) FROM cash_game_human_days WHERE game_id='{uid('M1')}' "
                   "AND day=(clock_timestamp() AT TIME ZONE 'America/Chicago')::date;"))
    q(f"INSERT INTO table_seats(table_id,user_id,seat_number) VALUES('{target}',md5('woowoo')::uuid,7);")
    q(f"UPDATE table_seats SET is_sitting_out=true WHERE table_id='{target}' AND user_id=md5('woowoo')::uuid;")
    q(f"UPDATE table_seats SET leave_pending=true WHERE table_id='{target}' AND user_id=md5('woowoo')::uuid;")
    after = int(q(f"SELECT sum(human_tables) FROM cash_game_human_days WHERE game_id='{uid('M1')}' "
                  "AND day=(clock_timestamp() AT TIME ZONE 'America/Chicago')::date;"))
    check(after == before + 1, f'trigger: a person at a table counts that table once today ({before} -> {after})')
    check(q(f"SELECT count(*) FROM cash_game_roster WHERE game_id='{uid('M1')}' AND user_id=md5('woowoo')::uuid AND left_at IS NULL;") == '1',
          'trigger: the roster row is written exactly as before')
    check(q(f"SELECT count(*) FROM public.fn_cash_hourly_slot_plan() WHERE table_id='{target}';") == '0',
          'a table with a person on it is never ranked or displaced')
    other = live_table('M1', 'Main 2', 3, 5, main_index=2)
    q(f"INSERT INTO table_seats(table_id,user_id,seat_number) VALUES('{other}',md5('woowoo')::uuid,6);")
    again = int(q(f"SELECT sum(human_tables) FROM cash_game_human_days WHERE game_id='{uid('M1')}' "
                  "AND day=(clock_timestamp() AT TIME ZONE 'America/Chicago')::date;"))
    check(again == after + 1, 'trigger: a second table of the game counts once more')

    # 6. A person is never refused; ACLs; RLS; live-proof; replay.
    q("INSERT INTO profiles(id,is_horse) VALUES(md5('emo')::uuid,false);")
    person = empty_table('D', 'Main 1 person')
    check(attempt(f"INSERT INTO table_seats(table_id,user_id,seat_number) VALUES('{person}',md5('emo')::uuid,1);") is None,
          'a person sits at a never-played game over the cap')
    for sig in ['fn_cash_game_popularity()', 'fn_cash_hourly_slot_plan()', 'fn_cash_hourly_table_excess(uuid)',
                'fn_cash_hourly_table_drain_candidate()', 'fn_cash_hourly_table_admissions()',
                'fn_cash_hourly_table_admit(uuid,uuid)', 'fn_cash_hourly_call_admissible(uuid,uuid)',
                'fn_cash_hourly_feeder_admissible(uuid)']:
        for role in ['anon', 'authenticated']:
            check(q(f"SELECT has_function_privilege('{role}', 'public.{sig}', 'EXECUTE');") == 'f', f'{sig} private from {role}')
        check(q(f"SELECT has_function_privilege('service_role', 'public.{sig}', 'EXECUTE');") == 't',
              f'{sig} executable by service_role')
        check(q(f"SELECT prosecdef FROM pg_proc WHERE oid = 'public.{sig}'::regprocedure;") == 't', f'{sig} is SECURITY DEFINER')
    check(q("SELECT relrowsecurity FROM pg_class WHERE oid='public.cash_game_human_days'::regclass;") == 't',
          'cash_game_human_days has row level security')
    for role in ['anon', 'authenticated']:
        check(q(f"SELECT has_table_privilege('{role}', 'public.cash_game_human_days', 'SELECT');") == 'f',
              f'cash_game_human_days unreadable by {role}')
    for op in ['SELECT', 'INSERT', 'UPDATE']:
        check(q(f"SELECT has_table_privilege('service_role', 'public.cash_game_human_days', '{op}');") == 't',
              f'service_role may {op} cash_game_human_days (the seat trigger runs as the seating role)')
    for op in ['DELETE', 'TRUNCATE']:
        check(q(f"SELECT has_table_privilege('service_role', 'public.cash_game_human_days', '{op}');") == 'f',
              f'service_role may not {op} cash_game_human_days')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', text, re.M)
    check(m is not None, 'migration declares @live-proof')
    check(q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    replay = attempt(text)
    check(replay is not None and 'popular_games_predecessor_changed' in replay, 're-applying the migration fails closed')
    print(json.dumps({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;'), 'cap': c}))
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w)
