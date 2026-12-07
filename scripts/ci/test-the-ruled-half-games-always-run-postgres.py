#!/usr/bin/env python3
"""THE RULED 1/2 GAMES ALWAYS RUN (20261207060332), proved on a disposable PostgreSQL.

Dan, 2026-11-05: "WE NEED TO HAVE AT LEAST ONE 1/2 NO LIMIT GAME, AND AT LEAST ONE
1/2 PLO GAME RUNNING DURING ALL HOURS EXCEPT 'NONE PEAK TIMES' LIKE 4AM TO 9AM",
"NOT LIGHTNING GAME, REGULAR CLASSIC POKER".

Rebuilds production's cash-floor chain (the round-2 proof's own setup, then
20261203014500 and 20261205145812 verbatim, then production's body of
fn_cash_hourly_table_admissions from 20261206000259), reproduces a cap-3 floor
held by the three most played games, proves it RED, applies 20261207060332
verbatim, and proves GREEN:
1. The candidate's three preimage MD5 pins accept the installed chain.
2. Before: neither ruled game's empty first table yields or is admitted.
3. After, outside 04:00-08:59 Chicago: fn_cash_hourly_ruled_games names exactly
   the union's Classic 1/2 No Limit Hold'em and Classic 1/2 PLO4 game (never a
   Lightning game, a club game, another stake, or a second game of the kind);
   their empty first tables yield and are admitted at a full cap; a Horse is
   seated through the real admission door; once running they rank 1 and 2, the
   least played other table drains, and the floor ends at the cap.
4. A ruled table is never the drain candidate, never excess and keeps taking
   Horses even when tables with people leave fewer than two Horse-only slots.
5. A ruled game with a person at its table gets no second reserved table.
6. Inside 04:00-08:59 nothing is ruled: the floor is handed out by play alone.
7. Grants, @live-proof TRUE, and a replay fails closed.
No production connection is made.
"""
import json, pathlib, re, textwrap

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
ROUND2_PROOF = ROOT / 'scripts/ci/test-cash-floor-round2-postinstall-hardening-postgres.py'
ROUND2_MIG = MIG / '20261203014500_cash_floor_round2_postinstall_hardening.sql'
EVERY_PLAYED = MIG / '20261205145812_every_played_game_gets_a_table_before_any_game_gets_two.sql'
POOL_SIZED = MIG / '20261206000259_a_lightning_pool_is_sized_to_its_people.sql'
CANDIDATE = MIG / '20261207060332_the_ruled_half_games_always_run.sql'
SETUP_END = '    # 1. Verify ALL 4 pinned preimage MD5s in 20261203014500 match the installed chain verbatim.'

src = ROUND2_PROOF.read_text()
head, body = src.split('\ntry:\n', 1)
if SETUP_END not in body:
    raise SystemExit('Round-2 proof changed its setup marker; requalify this proof')
setup = textwrap.dedent(body.split(SETUP_END, 1)[0])
ns = {'__file__': str(ROUND2_PROOF), '__name__': 'ruled_half_games_setup'}
exec(compile(head.replace('hc-p2-', 'hc-rg-'), str(ROUND2_PROOF), 'exec'), ns)
q, check, attempt, uid, game, live_table, empty_table, floor_clock_passes, beat, feeder_ok = (
    ns[k] for k in ['q', 'check', 'attempt', 'uid', 'game', 'live_table', 'empty_table',
                    'floor_clock_passes', 'beat', 'feeder_ok'])
run, PG, w, passed = ns['run'], ns['PG'], ns['w'], ns['passed']
UNION = 'fade0000-0000-0000-0000-000000000001'


def set_range(hour, cap):
    """The cap's own clock: the Chicago hour and the cap the floor reads."""
    q(f"""CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(p_at timestamptz DEFAULT clock_timestamp())
          RETURNS TABLE(local_hour integer, target_min integer, table_cap integer)
          LANGUAGE sql STABLE AS $$SELECT {hour}, {cap}, {cap}$$;""")


def a_game(name, variant, sb, bb, template='classic', lightning=False, union=True,
           tables_7d=0, tables_30d_extra=0, age_days=90):
    game(name)
    g = uid(name)
    q(f"""UPDATE public.cash_games SET club_id = '{UNION}', union_id = {f"'{UNION}'" if union else 'NULL'},
                 variant = '{variant}', sb = {sb}, bb = {bb}, template_name = '{template}',
                 lightning_enabled = {str(lightning).lower()},
                 created_at = clock_timestamp() - make_interval(days => {age_days})
           WHERE id = '{g}';""")
    if tables_7d:
        q(f"INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at) "
          f"VALUES('{g}', (now() AT TIME ZONE 'America/Chicago')::date, {tables_7d}, now());")
    if tables_30d_extra:
        q(f"INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at) "
          f"VALUES('{g}', (now() AT TIME ZONE 'America/Chicago')::date - 20, {tables_30d_extra}, now() - interval '20 days');")
    return g


def horse_starts(table, who):
    """One Horse buys in at an empty table through the roster guard and fn_cash_hourly_table_admit."""
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES(md5('{who}1')::uuid, true) ON CONFLICT DO NOTHING; "
      f"INSERT INTO public.ca_horse_active_roster SELECT md5('{who}1')::uuid;")
    floor_clock_passes()
    return attempt(f"INSERT INTO public.table_seats(table_id, user_id, seat_number) VALUES('{table}', md5('{who}1')::uuid, 1);")


def plan(table, col):
    return q(f"SELECT {col} FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{table}';")


def drain():
    return q('SELECT public.fn_cash_hourly_table_drain_candidate();')


def excess(table):
    return q(f"SELECT public.fn_cash_hourly_table_excess('{table}');")


def allowed(table):
    return q(f"SELECT allowed FROM public.fn_cash_hourly_table_admissions() WHERE table_id = '{table}';")


def ruled():
    return set(filter(None, q('SELECT game_id FROM public.fn_cash_hourly_ruled_games();').split('\n')))


def gone(table):
    q(f"DELETE FROM public.table_seats WHERE table_id = '{table}'; DELETE FROM public.tables WHERE id = '{table}';")


def person_sits(table, who, seat):
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES(md5('{who}')::uuid, false) ON CONFLICT DO NOTHING;")
    q(f"ALTER TABLE public.table_seats DISABLE TRIGGER roster_guard; "
      f"UPDATE public.table_seats SET left_at = now() WHERE table_id = '{table}' AND seat_number = {seat} AND left_at IS NULL; "
      f"INSERT INTO public.table_seats(table_id, user_id, seat_number) VALUES('{table}', md5('{who}')::uuid, {seat}); "
      f"ALTER TABLE public.table_seats ENABLE TRIGGER roster_guard;")


def wipe_floor():
    q("DELETE FROM public.table_seats; DELETE FROM public.tables; DELETE FROM public.cash_hourly_table_starts;")
    floor_clock_passes()


try:
    exec(compile(setup, str(ROUND2_PROOF), 'exec'), ns)
    q(ROUND2_MIG.read_text())
    q(EVERY_PLAYED.read_text())

    # Production's admissions body (20261206000259) over stand-ins for the three
    # Lightning pool predicates it calls. A Must-Move floor never trips them.
    q("""
    DO $$ BEGIN
      IF to_regproc('public.fn_ca_lightning_pool_needs_ring') IS NULL THEN
        CREATE FUNCTION public.fn_ca_lightning_pool_needs_ring(p_game uuid, p_user uuid DEFAULT NULL)
          RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
      END IF;
      IF to_regproc('public.fn_lightning_pool_prefers_another_table') IS NULL THEN
        CREATE FUNCTION public.fn_lightning_pool_prefers_another_table(p_table uuid)
          RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
      END IF;
      IF to_regproc('public.fn_ca_horse_lightning_pool_full') IS NULL THEN
        CREATE FUNCTION public.fn_ca_horse_lightning_pool_full(p_game uuid, p_user uuid DEFAULT NULL)
          RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
      END IF;
    END $$;
    ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS template_name text;
    ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS union_id uuid;
    ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT clock_timestamp();
    """)
    pool = POOL_SIZED.read_text()
    start = pool.index('CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_admissions()')
    q(pool[start:pool.index('$function$;', start) + len('$function$;')])

    cand_sql = CANDIDATE.read_text()
    pins = re.findall(r"IS DISTINCT FROM '([0-9a-f]{32})'", cand_sql)
    check(len(pins) == 3, f'candidate pins all three predecessors (got {len(pins)})')
    for pin, fn in zip(pins, ['fn_cash_hourly_slot_plan()', 'fn_cash_hourly_feeder_admissible(uuid)',
                              'fn_cash_hourly_table_admissions()']):
        check(q(f"SELECT md5(pg_get_functiondef('public.{fn}'::regprocedure));") == pin,
              f'{fn} preimage equals the installed (production) chain')

    # The floor: Chicago noon, cap 3, held by the three most played games.
    q("DELETE FROM public.table_seats; DELETE FROM public.tables; DELETE FROM public.cash_game_human_days; "
      "DELETE FROM public.cash_games; DELETE FROM public.cash_game_waitlist; DELETE FROM public.cash_hourly_table_starts;")
    set_range(12, 3)
    beat(True)
    floor_clock_passes()
    g_nlh05 = a_game('nlh05', 'nlh', 0.05, 0.10, tables_7d=25, tables_30d_extra=42)
    g_mad = a_game('madness', 'plo5', 1, 2, tables_7d=20, tables_30d_extra=73)
    g_plo6 = a_game('plo6', 'plo6', 0.10, 0.25, tables_7d=12, tables_30d_extra=27)
    g_nlh12 = a_game('nlh12', 'nlh', 1, 2, tables_7d=11, tables_30d_extra=26)
    g_plo12 = a_game('plo12', 'plo4', 1, 2, tables_30d_extra=8)
    a_game('ltg12', 'nlh', 1, 2, template='madness', lightning=True, tables_7d=6, tables_30d_extra=10)
    a_game('ltgplo12', 'plo4', 1, 2, template='madness', lightning=True)
    a_game('nlh12younger', 'nlh', 1, 2, age_days=5)
    a_game('clubnlh12', 'nlh', 1, 2, union=False)
    a_game('plo6_12', 'plo6', 1, 2)
    a_game('nlh25', 'nlh', 2, 5)
    t05 = live_table('nlh05', 't05', 6, 300, 'main', 1)
    tmad = live_table('madness', 'tmad', 6, 280, 'main', 1)
    tplo6 = live_table('plo6', 'tplo6', 6, 260, 'main', 1)
    e_nlh12 = empty_table('nlh12', 'e')
    e_plo12 = empty_table('plo12', 'e')
    e_ltg = empty_table('ltg12', 'e')
    e_club = empty_table('clubnlh12', 'e')

    # RED on production's functions.
    check(plan(e_nlh12, 'yields') == 'f', 'before: Classic 1/2 No Limit does not yield at a cap of 3 (4th by play)')
    check(plan(e_plo12, 'yields') == 'f', 'before: Classic 1/2 PLO does not yield (nobody played it in 7 days)')
    check(allowed(e_plo12) == 'f' and allowed(e_nlh12) == 'f', 'before: the admission door refuses both ruled games')

    q(cand_sql)

    # GREEN: who is ruled, and when.
    check(ruled() == {g_nlh12, g_plo12},
          'after: exactly the union Classic 1/2 NLH and Classic 1/2 PLO4 games are ruled at noon '
          '(no Lightning, club, PLO6, 2/5 or second game of the kind)')
    for hour in (0, 3, 9, 16, 23):
        set_range(hour, 3)
        check(ruled() == {g_nlh12, g_plo12}, f'after: both games are ruled at {hour:02d}:00 Chicago')
    for hour in (4, 5, 6, 7, 8):
        set_range(hour, 2)
        check(ruled() == set(), f'after: nothing is ruled at {hour:02d}:00 Chicago')
    q(f"UPDATE public.cash_games SET enabled = false WHERE id = '{g_plo12}';")
    set_range(12, 3)
    check(ruled() == {g_nlh12}, 'after: a disabled game is never ruled; the other still is')
    q(f"UPDATE public.cash_games SET enabled = true WHERE id = '{g_plo12}';")

    # GREEN: the empty first tables are admitted at a full cap.
    check(plan(e_nlh12, 'yields') == 't' and plan(e_plo12, 'yields') == 't',
          "after: both ruled games' empty first tables yield at a full cap")
    check(allowed(e_nlh12) == 't' and allowed(e_plo12) == 't', 'after: the admission door admits both')
    check(plan(e_ltg, 'yields') == 'f', 'after: the Lightning 1/2 game is not reserved')
    check(plan(e_club, 'yields') == 'f', "after: a club's own 1/2 game is not reserved")
    check(drain() == '', 'after: nothing drains until a ruled table has started')
    check(not feeder_ok('nlh05'), "after: the most played game's second table does not take a ruled slot")

    # A Horse sits at the ruled PLO table through the real door (roster guard -> admit).
    err = horse_starts(e_plo12, 'ruledstarter')
    check(err is None, f'after: a Horse is seated at the ruled PLO table at a full cap ({err})')
    check(plan(e_plo12, 'n') == '1', 'after: the running ruled table ranks first')
    check(drain() == tplo6, 'after: the least played other table (PLO6, 12) is the one that drains')
    check(excess(e_plo12) == 'f', 'after: the ruled table is never excess')
    gone(tplo6)
    check(drain() == '', 'after: back at the cap, nothing else drains')

    # No Limit starts: Madness (20) drains, NLH 0.05/0.10 (25) keeps the one slot left.
    floor_clock_passes()
    n12 = live_table('nlh12', 'n12', 6, 1, 'main', 1)
    gone(e_nlh12)
    check({plan(n12, 'n'), plan(e_plo12, 'n')} == {'1', '2'}, 'after: the two ruled tables rank 1 and 2')
    check(plan(t05, 'n') == '3' and plan(tmad, 'n') == '4', 'after: the other tables follow by human play')
    check(drain() == tmad, 'after: PLO5 Madness (20) drains; NLH 0.05/0.10 (25) keeps the third slot')
    gone(tmad)
    check(drain() == '', 'after: cap 3 holds the two ruled games and the most played game; nothing drains')
    check(int(q('SELECT count(*) FROM public.fn_cash_hourly_table_capacity_census();')) == 3,
          'after: the ruled tables count inside the cap (3 tables at cap 3)')

    # People fill the cap: the ruled tables stay, keep taking Horses, and never drain.
    person_sits(t05, 'person-a', 6)
    check(drain() == '', 'after: one table with a person, two ruled tables: nothing drains')
    tmad2 = live_table('madness', 'tmad2', 5, 200, 'main', 1)
    person_sits(tmad2, 'person-b', 6)
    check(q(f"SELECT budget FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{n12}';") == '2',
          'after: the budget never drops below the ruled tables running')
    check(drain() == '' and excess(n12) == 'f' and excess(e_plo12) == 'f',
          'after: with people on two other tables, a ruled table is still never the drain candidate')
    # (The 2-4 minute arrival clock of the table the Horse just started is not the subject here.)
    q("UPDATE public.cash_hourly_table_starts SET next_horse_at = '-infinity';")
    check(allowed(n12) == 't' and allowed(e_plo12) == 't', 'after: the ruled tables keep taking Horses')
    textra = live_table('plo6', 'textra', 6, 100, 'main', 1)
    check(drain() == textra, 'after: any other Horse-only table past the budget still drains')
    gone(textra)

    # A person at the ruled game: that table is the game running; no second reserved table.
    person_sits(n12, 'person-c', 6)
    n12b = live_table('nlh12', 'n12b', 6, 50, 'main', 2)
    check(plan(n12b, 'deep') == 't', "after: a ruled game's Horse-only table beside its human table is an extra")
    check(drain() == n12b, 'after: that extra table drains like any other')
    check(drain() != n12, 'after: a table with a person on it is never drained')
    gone(n12b)

    # 04:00-08:59 Chicago: exactly as before, by play alone.
    wipe_floor()
    set_range(5, 2)
    t05 = live_table('nlh05', 't05b', 6, 300, 'main', 1)
    n12 = live_table('nlh12', 'n12c', 6, 280, 'main', 1)
    p12 = live_table('plo12', 'p12c', 6, 260, 'main', 1)
    e_mad = empty_table('madness', 'e5')
    check(plan(p12, 'n') == '3' and plan(n12, 'n') == '2', 'early morning: tables rank by human play alone')
    check(drain() == p12, 'early morning: the least played table drains, ruled game or not')
    gone(p12)
    check(plan(e_mad, 'yields') == 't', 'early morning: a more played game takes a ruled game\'s slot as before')
    e_plo12 = empty_table('plo12', 'e5')
    check(plan(e_plo12, 'yields') == 'f' and allowed(e_plo12) == 'f',
          'early morning: the PLO game is not reserved a table')
    set_range(9, 3)
    check(plan(e_plo12, 'yields') == 't', '09:00: the PLO game is reserved its table again')

    check(q("SELECT has_function_privilege('service_role', 'public.fn_cash_hourly_ruled_games()', 'EXECUTE') "
            "AND NOT has_function_privilege('anon', 'public.fn_cash_hourly_ruled_games()', 'EXECUTE') "
            "AND NOT has_function_privilege('authenticated', 'public.fn_cash_hourly_ruled_games()', 'EXECUTE');") == 't',
          'the new function is an engine-only door')
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', cand_sql, re.M)
    check(m is not None, 'migration declares @live-proof')
    check(q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')
    err = attempt(cand_sql)
    check(err is not None and 'ruled_half_games_predecessor_changed' in err,
          're-applying the migration fails closed on the changed preimage')

    print(json.dumps({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;')}))
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    import shutil
    shutil.rmtree(w, ignore_errors=True)
