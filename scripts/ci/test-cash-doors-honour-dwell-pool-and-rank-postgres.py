#!/usr/bin/env python3
"""EVERY CASH DOOR HONOURS THE HUMAN WAIT, POOL PACKING AND FIRST-THREE-TABLES
ORDER (20261202040731), proved on a disposable PostgreSQL.

Rebuilds production's installed hourly-cap chain from the repository (the
popular-games proof's setup, plus 20261129225316, fn_cash_table_holds_its_human
from 20261201054411, 20261201152918, and 20261201153659), and proves:
1. All three pinned preimage MD5s equal the installed chain.
2. RED before:
   - fn_cash_hourly_table_admit and fn_cash_hourly_call_admissible admit a
     Horse onto a sparse Lightning pool table even when a fuller pool table has
     an open chair.
   - An empty table inside its 30-60 min human departure wait is refused by
     fn_cash_hourly_table_admit and fn_cash_hourly_call_admissible at a full cap.
   - 1 second after floor pacing expires, a 4th+ (deep) feeder beats a dormant
     first-three-tables game to the single swap slot.
3. GREEN after:
   - Both fn_cash_hourly_table_admit (raising cash_hourly_lightning_pool_prefers_fuller)
     and fn_cash_hourly_call_admissible (returning false) refuse a Horse on a
     sparse Lightning pool table while a fuller one has room, and admit once the
     fuller table fills; a person and must-move games are untouched.
   - Both fn_cash_hourly_table_admit and fn_cash_hourly_call_admissible admit a
     Horse onto an empty table inside its 30-60 min human departure wait even at
     a full cap, and refuse once the wait expires.
   - A 4th+ feeder yields for 45 seconds after floor pacing expires while a
     dormant deep=false candidate yields, proceeds once 45 seconds pass (no
     deadlock), and a 2nd/3rd table feeder (deep=false) is never delayed.
4. Drift on each of the three predecessors fails closed, probes present,
   @live-proof TRUE, and replay fails closed.
No production connection is made.
"""
import pathlib, re, textwrap

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
SOURCE = ROOT / 'scripts/ci/test-popular-games-get-the-tables-postgres.py'
POPULAR = MIG / '20261129225316_popular_games_get_the_tables.sql'
DWELL = MIG / '20261129220330_a_table_never_breaks_within_thirty_minutes_of_its_last_human.sql'
TICK_DWELL = MIG / '20261201054411_the_tick_never_breaks_a_table_inside_its_human_wait.sql'
SETTLE = MIG / '20261201152918_a_new_table_holds_its_slot_for_thirty_minutes.sql'
POOL_PACK = MIG / '20261201153659_a_lightning_pool_fills_its_fullest_table_first.sql'
CANDIDATE = MIG / '20261202040731_cash_doors_honour_dwell_pool_packing_and_first_three_tables.sql'
SETUP_END = '    # 1. Preimages pinned by the candidate equal the installed chain.'

src = SOURCE.read_text()
head, body = src.split('\ntry:\n', 1)
if SETUP_END not in body:
    raise SystemExit('the popular-games proof changed its setup marker; requalify this proof')
setup = textwrap.dedent(body.split(SETUP_END, 1)[0])
ns = {'__file__': str(SOURCE), '__name__': 'popular_setup'}
exec(compile(head.replace('hc-pop-', 'hc-doors-'), str(SOURCE), 'exec'), ns)
q, check, attempt, uid, game, history, live_table, empty_table, floor_clock_passes, cap, census, beat, feeder_ok = (
    ns[k] for k in ['q', 'check', 'attempt', 'uid', 'game', 'history', 'live_table', 'empty_table',
                    'floor_clock_passes', 'cap', 'census', 'beat', 'feeder_ok'])
run, PG, w, passed = ns['run'], ns['PG'], ns['w'], ns['passed']


def fixture_join(order_block):
    return (
        "CREATE OR REPLACE FUNCTION public.fn_cash_game_join(p_game_id uuid)\n"
        " RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'\n"
        "AS $function$\nDECLARE\n  g record;\n  t record;\n  v_never_moves boolean := false;\nBEGIN\n"
        "  SELECT * INTO g FROM public.cash_games WHERE id = p_game_id;\n"
        "  FOR t IN\n"
        "    SELECT tb.id, tb.name, tb.role, tb.main_index,\n"
        "           (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = tb.id AND ts.left_at IS NULL) AS seated\n"
        "      FROM public.tables tb\n"
        "     WHERE tb.cluster_id = g.id AND coalesce(tb.is_deleted, false) = false\n"
        "       AND tb.status IN ('waiting', 'running', 'active') AND tb.lifecycle IN ('live', 'opening')\n"
        "       AND public.fn_cash_game_open_seats(tb.id) > 0\n"
        + order_block +
        "\n    RETURN jsonb_build_object('table_id', t.id);\n  END LOOP;\n"
        "  RETURN jsonb_build_object('table_id', NULL);\nEND;\n$function$;\n"
    )


def extract_dwell_fn():
    txt = DWELL.read_text()
    start = txt.index('CREATE OR REPLACE FUNCTION public.fn_cash_human_departure_dwell(')
    end = txt.index('$function$;', start) + len('$function$;')
    return txt[start:end]


def extract_holds_fn():
    txt = TICK_DWELL.read_text()
    start = txt.index('CREATE FUNCTION public.fn_cash_table_holds_its_human(')
    end = txt.index('GRANT EXECUTE ON FUNCTION public.fn_cash_table_holds_its_human', start)
    end = txt.index(';', end) + 1
    return txt[start:end]


def call_ok(table, user):
    return q(f"SELECT public.fn_cash_hourly_call_admissible('{table}', '{user}');") == 't'


def admit_err(table, user):
    return attempt(f"BEGIN; SELECT public.fn_cash_hourly_table_admit('{table}', '{user}'); ROLLBACK;")


try:
    exec(compile(setup, str(SOURCE), 'exec'), ns)
    q(POPULAR.read_text())
    q(extract_dwell_fn())
    q(extract_holds_fn())
    q(SETTLE.read_text())
    if q("SELECT to_regprocedure('public.fn_cash_game_open_seats(uuid)') IS NULL;") == 't':
        q("""CREATE FUNCTION public.fn_cash_game_open_seats(p_table_id uuid) RETURNS integer
             LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
              SELECT GREATEST(0, coalesce(t.max_players, 6) - (SELECT count(*) FROM public.table_seats ts
                                                WHERE ts.table_id = t.id AND ts.left_at IS NULL))::integer
                FROM public.tables t WHERE t.id = p_table_id $f$;""")
    pack_txt = POOL_PACK.read_text()
    anchor = re.search(r"anchor constant text := \$a\$(.*?)\$a\$;", pack_txt[pack_txt.index('DO $join$'):], re.S).group(1)
    q(fixture_join(anchor))
    q(pack_txt)
    floor_clock_passes()

    text = CANDIDATE.read_text()
    # 1. Preimages pinned by the candidate equal the installed chain.
    pinned = dict(re.findall(r"\('(fn_[a-z_]+\([a-z,]*\))',\s*'([0-9a-f]{32})'\)", text))
    check(len(pinned) == 3, f'migration pins three predecessors ({len(pinned)})')
    for sig, digest in pinned.items():
        got = q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));")
        check(got == digest, f'preimage digest matches installed {sig}')

    c = cap()
    if c < 11:
        # Quiet overnight Chicago hours (04:00-07:59 CT) have table_cap 7-10,
        # while this fixture seeds 10 tables (3 Lightning + 3 DEEP_HI + 4 DEEP_LO)
        # plus at least 1 MID game (line 262 checks feeder_ok('MID1')). Pin the
        # disposable DB's range function to a daytime cap when running during
        # quiet night hours so the proof is deterministic 24 hours a day.
        q("""
            CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(
                p_at timestamptz DEFAULT clock_timestamp()
            ) RETURNS TABLE(local_hour integer, target_min integer, table_cap integer)
            LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
              SELECT 10, 12, 16;
            $f$;
        """)
        c = cap()
    check(c >= 11, f'the hour has a cap of at least eleven tables ({c})')

    horse = uid('probe-horse')
    person = uid('probe-person')
    q(f"INSERT INTO profiles(id, is_horse) VALUES ('{horse}', true), ('{person}', false) ON CONFLICT DO NOTHING;")

    # Build a full-cap floor:
    #   L: Lightning pool (3 tables: full Main 1 [6], sparse Ring 2 [1], fuller Ring 3 [3]).
    #   DEEP_HI: played 20 times, holds 3 settled tables (ordinal 4 will be deep=true).
    #   DEEP_LO: played 5 times, holds 4 settled tables (its 4th table is deep=true, ranks WORST!).
    #   DORMANT: played 8 times, empty Main 1 (ordinal 1, deep=false -> yields=true).
    #   DWELL_EMPTY: never played (played=0), empty Main 1 whose last human left 10 minutes ago!
    #   FILLER..: fill remaining slots up to c.
    game('L', 'lightning')
    history('L', 10, 1)
    l_full = live_table('L', 'Main 1', 6, 300)
    l_sparse = live_table('L', 'Ring 2', 1, 240, role='feeder', main_index=None)
    l_fuller = live_table('L', 'Ring 3', 3, 200, role='feeder', main_index=None)

    game('DEEP_HI')
    history('DEEP_HI', 20, 1)
    for i in range(1, 4):
        live_table('DEEP_HI', f'Main {i}', 6, 300 - i, main_index=i)

    game('DEEP_LO')
    history('DEEP_LO', 5, 2)
    for i in range(1, 5):
        live_table('DEEP_LO', f'Main {i}', 6, 300 - i, main_index=i)

    # Top up remaining cap slots with settled mid-ranked games (1 table each, deep=false).
    used = census()
    idx = 0
    while used < c:
        idx += 1
        gname = f'MID{idx}'
        game(gname)
        history(gname, 6, 1)
        live_table(gname, 'Main 1', 6, 300)
        used = census()
    check(census() == c, f'the floor holds {c} of {c} counted tables')

    game('DORMANT')
    history('DORMANT', 8, 1)
    dormant_main = empty_table('DORMANT', 'Main 1')

    game('DWELL_EMPTY')
    dwell_empty = empty_table('DWELL_EMPTY', 'Main 1')
    q(f"UPDATE tables SET last_human_seen_at = clock_timestamp() - interval '10 minutes' WHERE id = '{dwell_empty}';")

    # Popularity table populated from history.
    q("""INSERT INTO cash_game_human_days(game_id, day, human_tables, last_human_at)
         SELECT t.cluster_id, (t.last_human_seen_at AT TIME ZONE 'America/Chicago')::date, count(*), max(t.last_human_seen_at)
           FROM tables t WHERE t.cluster_id IS NOT NULL AND t.last_human_seen_at IS NOT NULL
          GROUP BY 1, 2 ON CONFLICT DO NOTHING;""")
    # Clear DWELL_EMPTY from human_days so its played=0 (proving protection comes from dwell, not popularity).
    q(f"DELETE FROM cash_game_human_days WHERE game_id = '{uid('DWELL_EMPTY')}';")
    q("UPDATE cash_hourly_table_starts SET next_horse_at = '-infinity';")
    beat(True)
    floor_clock_passes()

    # 2. RED before.
    check(admit_err(l_sparse, horse) is None, 'before: admit allows a Horse onto a sparse Lightning pool table')
    check(call_ok(l_sparse, horse), 'before: call_admissible allows a Horse call onto a sparse Lightning pool table')
    # At full cap, DWELL_EMPTY has played=0 so it does not yield over DEEP_LO (played=5)
    # unless dwell protects it! Wait: DEEP_LO's 4th table has deep=true while DWELL_EMPTY
    # has deep=false, so put a young table at worst so yields=false for everyone!
    young_worst = q("SELECT table_id FROM public.fn_cash_hourly_slot_plan() WHERE occupied ORDER BY n DESC LIMIT 1;")
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '2 minutes' WHERE id = '{young_worst}';")
    check(admit_err(dwell_empty, horse) is not None and 'cash_hourly_table_cap_reached' in admit_err(dwell_empty, horse),
          'before: admit refuses a Horse on an empty table inside its human wait at a full cap')
    check(not call_ok(dwell_empty, horse),
          'before: call_admissible refuses a Horse on an empty table inside its human wait at a full cap')
    # Restore settled age for the deep-feeder race test.
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '120 minutes' WHERE id = '{young_worst}';")
    q("UPDATE cash_hourly_table_pacing SET next_open_at = clock_timestamp() - interval '1 second' WHERE scope = 'floor';")
    check(feeder_ok('DEEP_HI'),
          'before: 1 second after floor pacing expires, a 4th+ deep feeder steals the slot over dormant first-three games')

    # Drift on EVERY pinned predecessor fails closed.
    for sig, needle, repl_str in [
        ('fn_cash_hourly_table_admit(uuid,uuid)', 'INTO human;', 'INTO  human;'),
        ('fn_cash_hourly_call_admissible(uuid,uuid)', 'WHEN NOT EXISTS', 'WHEN  NOT EXISTS'),
        ('fn_cash_hourly_feeder_admissible(uuid)', 'WITH beat AS (', 'WITH beat AS  ('),
    ]:
        orig = q(f"SELECT pg_get_functiondef('public.{sig}'::regprocedure);")
        q(orig.replace(needle, repl_str, 1))
        err = attempt(text)
        check(err is not None and f'cash_doors_hardening_predecessor_changed:{sig}' in err,
              f'drifted {sig} fails closed')
        q(orig)

    # 3. Apply the candidate.
    q(text)

    # 3a. GREEN: Lightning pool packing enforced at admit & call_admissible.
    floor_clock_passes()
    e_sparse = admit_err(l_sparse, horse)
    check(e_sparse is not None and 'cash_hourly_lightning_pool_prefers_fuller' in e_sparse,
          'GREEN: admit refuses a Horse onto a sparse Lightning pool table')
    check(not call_ok(l_sparse, horse),
          'GREEN: call_admissible refuses a Horse onto a sparse Lightning pool table')
    check(admit_err(l_fuller, horse) is None and call_ok(l_fuller, horse),
          'GREEN: both doors admit a Horse onto the fullest Lightning pool table with a free chair')
    check(admit_err(l_sparse, person) is None and call_ok(l_sparse, person),
          'GREEN: a person is never refused on any Lightning pool table')
    # Fill l_fuller -> l_sparse becomes admissible again.
    q(f"""ALTER TABLE table_seats DISABLE TRIGGER roster_guard;
          INSERT INTO profiles(id, is_horse) SELECT md5('lfill'||i)::uuid, true FROM generate_series(1,3) i ON CONFLICT DO NOTHING;
          INSERT INTO table_seats(table_id, user_id, seat_number)
                 SELECT '{l_fuller}', md5('lfill'||i)::uuid, 3 + i FROM generate_series(1,3) i;
          ALTER TABLE table_seats ENABLE TRIGGER roster_guard;""")
    check(admit_err(l_sparse, horse) is None and call_ok(l_sparse, horse),
          'GREEN: once the fuller pool table fills, both doors admit onto the sparse table again')

    # 3b. GREEN: Human departure dwell honoured at admit & call_admissible.
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '2 minutes' WHERE id = '{young_worst}';")
    check(admit_err(dwell_empty, horse) is None,
          'GREEN: admit allows a Horse onto an empty table inside its 30-60 min human wait at a full cap')
    check(call_ok(dwell_empty, horse),
          'GREEN: call_admissible allows a Horse onto an empty table inside its 30-60 min human wait at a full cap')
    # Once the 60+ min wait expires, both refuse again at full cap.
    q(f"UPDATE tables SET last_human_seen_at = clock_timestamp() - interval '65 minutes' WHERE id = '{dwell_empty}';")
    e_exp = admit_err(dwell_empty, horse)
    check(e_exp is not None and 'cash_hourly_table_cap_reached' in e_exp,
          'GREEN: once human dwell expires, admit enforces the cap again')
    check(not call_ok(dwell_empty, horse),
          'GREEN: once human dwell expires, call_admissible enforces the cap again')
    q(f"UPDATE tables SET created_at = clock_timestamp() - interval '120 minutes' WHERE id = '{young_worst}';")

    # 3c. GREEN: Deep (4th+) feeder yields 45 s to dormant deep=false games, never delays 2nd/3rd tables, never deadlocks.
    q("UPDATE cash_hourly_table_pacing SET next_open_at = clock_timestamp() - interval '1 second' WHERE scope = 'floor';")
    check(not feeder_ok('DEEP_HI'),
          'GREEN: 1 second after floor pacing expires, a 4th+ deep feeder yields to dormant first-three games')
    # A 2nd/3rd table (MID1 has 1 table -> ordinal=2, deep=false) is NEVER delayed!
    check(feeder_ok('MID1'),
          'GREEN: a 2nd/3rd table feeder (deep=false) is never delayed by the 45 s deep-feeder yield')
    # After 45 seconds (one full Horse fleet cycle) with no dormant game starting, DEEP_HI proceeds cleanly.
    q("UPDATE cash_hourly_table_pacing SET next_open_at = clock_timestamp() - interval '46 seconds' WHERE scope = 'floor';")
    check(feeder_ok('DEEP_HI'),
          'GREEN: after 45 seconds pass without a dormant start, the 4th+ feeder proceeds (no deadlock)')

    # 4. Probes, @live-proof, replay.
    for fn in ['fn_cash_hourly_table_admit', 'fn_cash_hourly_call_admissible', 'fn_cash_hourly_feeder_admissible']:
        check(text.count(f'-- @probe-for: public.{fn}\nDO $probe$') == 1, f'{fn} is probed before commit')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', text, re.M)
    check(m is not None and q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    replay = attempt(text)
    check(replay is not None and 'cash_doors_hardening_predecessor_changed' in replay, 're-applying the migration fails closed')
    print({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;')})
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    import shutil
    shutil.rmtree(w, ignore_errors=True)
