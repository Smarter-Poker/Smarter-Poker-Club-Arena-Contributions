#!/usr/bin/env python3
"""A TABLE NEVER BREAKS WITHIN 30-60 MINUTES OF ITS LAST HUMAN (20261129220330),
proved on a disposable PostgreSQL.

Dan 2026-11-29: "A TABLE JUST BROKE LITERALLY WITHIN 5 HANDS OF THE HUMAN GOING
BUST!! THAT CAN NEVER HAPPEN" ... "IT SHOULD VARY FROM 30 MINUTES TO AN HOUR."

Rebuilds production's installed hourly-cap chain from the repository (the same
chain as test-hourly-cash-census-single-pass-postgres.py, through
20261125040442), then proves:
1. The candidate's pinned preimage MD5s match the installed census and close.
2. RED before: over the cap, a Horse-only table a person left one minute ago is
   the drain candidate and fn_cash_hourly_table_close closes it.
3. GREEN after: the same table is a human table in the census, is never the
   drain candidate, is refused by the close with reason human_departure_dwell
   and closes nothing; the drain picks the next newest Horse-only table instead
   and that close still works and replays once.
4. The wait is per table, 30 to 60 minutes, equal to the engine arithmetic for
   fixed ids; a table whose wait has run out is closable again.
5. A person who left one table of a Lightning pool protects the whole pool for
   that table's wait; admissions keep seating the waiting table.
6. ACLs, SECURITY DEFINER, @live-proof TRUE, and fail-closed replay.
No production connection is made.
"""
import ast, json, os, pathlib, re, shutil, subprocess, tempfile

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
FIX = ROOT / 'scripts/ci/fixtures'
PREDECESSOR = MIG / '20261125040442_hourly_cash_census_single_pass_open_tables_and_fast_close.sql'
CANDIDATE = MIG / '20261129220330_a_table_never_breaks_within_thirty_minutes_of_its_last_human.sql'
SIBLING = ROOT / 'scripts/ci/test-a-called-name-keeps-its-place-postgres.py'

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
w = P(tempfile.mkdtemp(prefix='hc-dwell-', dir=parent))
sock = w / 's'
sock.mkdir()
env = {'PATH': str(PG) + ':/usr/bin:/bin', 'LC_ALL': 'C', 'LANG': 'C'}
passed = []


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


def close(table_sql, op=None):
    op = op or q('SELECT gen_random_uuid();')
    return op, json.loads(q(f"SELECT public.fn_cash_hourly_table_close({table_sql}, '{op}', 'engine', md5('lease')::uuid);"))


def uid(name):
    return q(f"SELECT md5('{name}')::uuid;")


try:
    run([PG / 'initdb', '-D', w / 'd', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    run([PG / 'pg_ctl', '-D', w / 'd', '-l', w / 'pg.log', '-o', f"-h '' -k {sock}", '-w', 'start'])
    q(sibling_schema())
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
    q(PREDECESSOR.read_text())
    # Production carries this column since 20261112022000; the fixture schema predates it.
    q('ALTER TABLE tables ADD COLUMN IF NOT EXISTS last_human_seen_at timestamptz;')

    # 1. Preimages pinned by the candidate equal the installed chain.
    pinned = dict(re.findall(r"\('(fn_cash_hourly_table_[a-z_]+\([a-z,]*\))',\s*'([0-9a-f]{32})'\)", CANDIDATE.read_text()))
    check(len(pinned) == 2, 'migration pins the census and the close')
    for sig, digest in pinned.items():
        got = q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));")
        check(got == digest, f'preimage digest matches installed {sig}')

    cap = int(q('SELECT table_cap FROM public.fn_cash_hourly_table_range();'))
    q(
        f"""
        ALTER TABLE table_seats DISABLE TRIGGER roster_guard;
        INSERT INTO profiles(id, is_horse) SELECT md5('horse' || i)::uuid, true FROM generate_series(1, 120) i;
        INSERT INTO ca_horse_active_roster SELECT id FROM profiles;
        INSERT INTO profiles(id, is_horse) VALUES (md5('woowoo')::uuid, false), (md5('ltg-person')::uuid, false);
        INSERT INTO cash_games(id, cluster_mode) VALUES (md5('ltg-cluster')::uuid, 'lightning');
        -- cap + 1 Horse-only standalone tables, oldest first; the newest is excess.
        INSERT INTO tables(id, status, lifecycle, created_at)
          SELECT md5('horse-tbl-' || i)::uuid, 'running', 'live', now() - interval '3 hours' + i * interval '1 second'
          FROM generate_series(1, {cap + 1}) i;
        INSERT INTO table_seats(table_id, user_id, seat_number)
          SELECT md5('horse-tbl-' || i)::uuid, md5('horse' || i)::uuid, 1 FROM generate_series(1, {cap + 1}) i;
        INSERT INTO table_seats(table_id, user_id, seat_number)
          SELECT md5('horse-tbl-' || i)::uuid, md5('horse' || (60 + i))::uuid, 2 FROM generate_series(1, {cap + 1}) i;
        -- A two-table Lightning pool, Horse-only now.
        INSERT INTO tables(id, cluster_id, status, lifecycle, created_at) VALUES
          (md5('ltg-a')::uuid, md5('ltg-cluster')::uuid, 'running', 'live', now() - interval '4 hours'),
          (md5('ltg-b')::uuid, md5('ltg-cluster')::uuid, 'running', 'live', now() - interval '4 hours');
        INSERT INTO table_seats(table_id, user_id, seat_number) VALUES
          (md5('ltg-a')::uuid, md5('horse100')::uuid, 1), (md5('ltg-b')::uuid, md5('horse101')::uuid, 1);
        INSERT INTO engine_table_leases SELECT id, 'engine', md5('lease')::uuid FROM tables;
        UPDATE cash_hourly_table_pacing SET enabled_instance_id = 'engine', next_open_at = '-infinity', next_close_at = '-infinity'
         WHERE scope = 'floor';
        ALTER TABLE table_seats ENABLE TRIGGER roster_guard;
        """
    )
    newest = uid(f'horse-tbl-{cap + 1}')
    second = uid(f'horse-tbl-{cap}')
    # WooWoo played the newest table and stood up one minute ago (the stamp
    # zz_note_human_seat_seen writes in production).
    q(f"UPDATE tables SET last_human_seen_at = clock_timestamp() - interval '1 minute' WHERE id = '{newest}';")

    # 2. RED before: the table a person just left is the drain candidate, and closes.
    check(q('SELECT public.fn_cash_hourly_table_drain_candidate();') == newest,
          'before: the table WooWoo left one minute ago is the drain candidate')
    red = attempt(
        f"""DO $red$ DECLARE r jsonb; BEGIN
          r := public.fn_cash_hourly_table_close('{newest}'::uuid, gen_random_uuid(), 'engine', md5('lease')::uuid);
          RAISE EXCEPTION 'RED_RESULT:%', r;
        END $red$;"""
    )
    check(red is not None and '"closed": true' in red,
          'before: fn_cash_hourly_table_close closes the table one minute after its last human (rolled back)')

    # 3. Apply the candidate.
    q(CANDIDATE.read_text())

    census = {r['table_id']: r for r in json.loads(q(
        "SELECT json_agg(row_to_json(c)) FROM public.fn_cash_hourly_table_census() c;"))}
    check(census[newest]['humans'] == 1, 'after: the census counts the waiting table as a human table')
    check(q('SELECT public.fn_cash_hourly_table_drain_candidate();') == second,
          'after: the drain skips the waiting table and picks the next newest Horse-only table')
    op_wait, res_wait = close(f"'{newest}'::uuid")
    check(res_wait == {'closed': False, 'reason': 'human_departure_dwell'}, 'after: the close refuses the waiting table by name')
    check(q(f"SELECT count(*) FROM table_seats WHERE table_id = '{newest}' AND left_at IS NULL;") == '2',
          'after: no Horse at the waiting table was cashed out')
    adm = q(f"SELECT allowed FROM public.fn_cash_hourly_table_admissions() WHERE table_id = '{newest}';")
    check(adm == 't', 'after: admissions keep seating the waiting table')
    op2, res2 = close(f"'{second}'::uuid")
    check(res2['closed'] is True and len(res2['departures']) == 2, 'after: the real excess Horse-only table still closes')
    check(close(f"'{second}'::uuid", op2)[1] == res2, 'after: that close replays its original receipt')
    check(q('SELECT count(*) FROM test_cashouts;') == '2', 'after: replay cashes out nobody twice')

    # 4. The wait is per table, 30-60 minutes, and the engine arithmetic.
    bounds = json.loads(q(
        "SELECT json_build_object('lo', min(extract(epoch FROM public.fn_cash_human_departure_dwell(md5(i::text)::uuid))),"
        " 'hi', max(extract(epoch FROM public.fn_cash_human_departure_dwell(md5(i::text)::uuid))),"
        " 'n', count(DISTINCT public.fn_cash_human_departure_dwell(md5(i::text)::uuid))) FROM generate_series(1, 3000) i;"))
    check(bounds['lo'] == 1800 and bounds['hi'] == 3600 and bounds['n'] == 31, f'wait spans 30-60 minutes per table {bounds}')
    for tid, minutes in [('01814ab1-48e9-4a34-ac0f-6b41ed9fde61', 46), ('9a8d34f8-3380-479c-9041-426057aa9abb', 41),
                         ('aaaaaaaa-0000-4000-8000-000000000001', 52)]:
        got = q(f"SELECT extract(epoch FROM public.fn_cash_human_departure_dwell('{tid}'::uuid))::int / 60;")
        check(int(got) == minutes, f'wait for {tid} is {minutes} minutes, as the engine computes')
    wait_min = int(q(f"SELECT extract(epoch FROM public.fn_cash_human_departure_dwell('{newest}'::uuid))::int / 60;"))
    q(f"UPDATE tables SET last_human_seen_at = clock_timestamp() - make_interval(mins => {wait_min - 1}) WHERE id = '{newest}';")
    q("UPDATE cash_hourly_table_pacing SET next_close_at = '-infinity' WHERE scope = 'floor';")
    check(close(f"'{newest}'::uuid")[1] == {'closed': False, 'reason': 'human_departure_dwell'},
          'one minute before its wait ends the table is still refused')
    q(f"UPDATE tables SET last_human_seen_at = clock_timestamp() - make_interval(mins => {wait_min}, secs => 1) WHERE id = '{newest}';")
    # Over the cap again only if the floor still exceeds it; add one Horse-only table to make it so.
    q(f"""ALTER TABLE table_seats DISABLE TRIGGER roster_guard;
          INSERT INTO tables(id, status, lifecycle, created_at) VALUES (md5('late')::uuid, 'running', 'live', now() - interval '4 hours');
          INSERT INTO table_seats(table_id, user_id, seat_number) VALUES (md5('late')::uuid, md5('horse110')::uuid, 1);
          INSERT INTO engine_table_leases VALUES (md5('late')::uuid, 'engine', md5('lease')::uuid);
          ALTER TABLE table_seats ENABLE TRIGGER roster_guard;""")
    check(q('SELECT public.fn_cash_hourly_table_drain_candidate();') == newest,
          'once its wait has run out the table is the drain candidate again')
    check(close(f"'{newest}'::uuid")[1]['closed'] is True, 'and the close takes it after the wait')

    # 5. A Lightning pool is protected whole for the table's wait.
    q(f"UPDATE tables SET last_human_seen_at = clock_timestamp() - interval '5 minutes' WHERE id = md5('ltg-a')::uuid;")
    census = {r['table_id']: r for r in json.loads(q(
        "SELECT json_agg(row_to_json(c)) FROM public.fn_cash_hourly_table_census() c;"))}
    check(census[uid('ltg-a')]['humans'] == 1 and census[uid('ltg-b')]['humans'] == 1,
          'a person who left one Lightning table protects the whole pool')

    # 6. ACLs, SECURITY DEFINER, @live-proof, replay.
    for sig in ['fn_cash_hourly_table_census()', 'fn_cash_hourly_table_close(uuid,uuid,text,uuid)',
                'fn_cash_human_departure_dwell(uuid)']:
        for role in ['anon', 'authenticated']:
            check(q(f"SELECT has_function_privilege('{role}', 'public.{sig}', 'EXECUTE');") == 'f', f'{sig} private from {role}')
        check(q(f"SELECT has_function_privilege('service_role', 'public.{sig}', 'EXECUTE');") == 't', f'{sig} executable by service_role')
    for sig in ['fn_cash_hourly_table_census()', 'fn_cash_hourly_table_close(uuid,uuid,text,uuid)']:
        check(q(f"SELECT prosecdef FROM pg_proc WHERE oid = 'public.{sig}'::regprocedure;") == 't', f'{sig} keeps SECURITY DEFINER')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', CANDIDATE.read_text(), re.M)
    check(m is not None, 'migration declares @live-proof')
    q("INSERT INTO tables(id, status, lifecycle) VALUES ('01814ab1-48e9-4a34-ac0f-6b41ed9fde61', 'closed', 'closed') ON CONFLICT DO NOTHING;")
    check(q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    replay = attempt(CANDIDATE.read_text())
    check(replay is not None and 'human_departure_dwell_predecessor_changed' in replay, 're-applying the migration fails closed')
    print(json.dumps({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;'), 'cap': cap}))
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w)
