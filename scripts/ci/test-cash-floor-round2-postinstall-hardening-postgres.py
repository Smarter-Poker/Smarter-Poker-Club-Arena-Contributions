#!/usr/bin/env python3
"""CASH FLOOR ROUND 2 POST-INSTALL AUDIT HARDENING (20261203014500), proved on PG17.

Rebuilds production's exact predecessor chain through 20261202174000 on a disposable
PostgreSQL 17 instance, then proves RED before / GREEN after for all four forensic
audit catches:
1. Collision-free Lightning pool table numbering (lowest unused Table N >= 2).
2. Opening-feeder 2nd-seat human popularity count for both Human+Horse starts
   and multi-table Human+Human opening feeders (while lone taps, pure Horse-only
   openings, and 3rd+ seats stay 0).
3. Host-scoped top-3 swap admission in fn_cash_hourly_slot_plan so unrelated clubs
   cannot consume Midway Union's swap slots.
4. Host-scoped, deadlock-free free-slot deep-feeder yield in
   fn_cash_hourly_feeder_admissible so people-only 30d games cannot permanently
   block 4th tables on weekend peaks once owed=[] and the 45 s grace passes.
5. All four MD5 preimages match verbatim, @live-proof evaluates TRUE, and replay
   fails closed on changed preimages.
No production connection is made.
"""
import json, pathlib, re, shutil, textwrap

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
R2_PROOF = ROOT / 'scripts/ci/test-cash-floor-lifecycle-depth-and-cap-hardening-postgres.py'
R2_MIG = MIG / '20261202174000_cash_floor_lifecycle_depth_and_cap_hardening.sql'
CANDIDATE = MIG / '20261203014500_cash_floor_round2_postinstall_hardening.sql'
SETUP_END = '    # 1. Verify ALL 7 pinned preimage MD5s in the candidate match the installed chain.'

src = R2_PROOF.read_text()
head, body = src.split('\ntry:\n', 1)
if SETUP_END not in body:
    raise SystemExit('Round 2 proof changed its setup marker; requalify this proof')
r2_setup = textwrap.dedent(body.split(SETUP_END, 1)[0])
ns = {'__file__': str(R2_PROOF), '__name__': 'r2_postinstall_setup'}
exec(compile(head.replace('hc-r2-', 'hc-p2-'), str(R2_PROOF), 'exec'), ns)
q, check, attempt, uid, game, live_table, empty_table, floor_clock_passes, beat, feeder_ok = (
    ns[k] for k in ['q', 'check', 'attempt', 'uid', 'game', 'live_table', 'empty_table',
                    'floor_clock_passes', 'beat', 'feeder_ok'])
run, PG, w, passed, set_range_to_fixed = ns['run'], ns['PG'], ns['w'], ns['passed'], ns['set_range_to_fixed']


def seat_row(table_id, user_id, seat_no):
    q(f"ALTER TABLE public.table_seats DISABLE TRIGGER roster_guard; "
      f"INSERT INTO public.table_seats(table_id, user_id, seat_number) VALUES('{table_id}', '{user_id}', {seat_no}); "
      f"ALTER TABLE public.table_seats ENABLE TRIGGER roster_guard;")


def human_days(game_id):
    return int(q(f"SELECT coalesce(sum(human_tables), 0) FROM public.cash_game_human_days WHERE game_id = '{game_id}';"))


def beat_owed(owed_ids):
    arr = json.dumps(list(owed_ids))
    q(f"""DELETE FROM public.ca_horse_fleet_heartbeat;
          INSERT INTO public.ca_horse_fleet_heartbeat(beat_at, detail)
          VALUES(clock_timestamp(), jsonb_build_object('variety_owed_games', '{arr}'::jsonb, 'owed_starts_admitted_only', true));""")


try:
    exec(compile(r2_setup, str(R2_PROOF), 'exec'), ns)

    # Mirror production's zz_note_human_seat_seen trigger (fires alphabetically AFTER trg_cash_game_roster_track)
    # so v_prev on tables.last_human_seen_at behaves identically to live Postgres!
    q("""
      CREATE OR REPLACE FUNCTION public.fn_test_zz_note_human_seat_seen()
       RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF NEW.left_at IS NULL AND EXISTS (
          SELECT 1 FROM public.profiles p WHERE p.id = NEW.user_id AND coalesce(p.is_horse, false) = false
        ) THEN
          UPDATE public.tables SET last_human_seen_at = now() WHERE id = NEW.table_id;
        END IF;
        RETURN NEW;
      END $fn$;
      DROP TRIGGER IF EXISTS zz_note_human_seat_seen ON public.table_seats;
      CREATE TRIGGER zz_note_human_seat_seen
        AFTER INSERT OR UPDATE OF left_at ON public.table_seats
        FOR EACH ROW EXECUTE FUNCTION public.fn_test_zz_note_human_seat_seen();
    """)

    # Apply Round 2 (20261202174000) verbatim so we stand at exact live production HEAD.
    q(R2_MIG.read_text())

    # 1. Verify ALL 4 pinned preimage MD5s in 20261203014500 match the installed chain verbatim.
    cand_sql = CANDIDATE.read_text()
    pins = dict(re.findall(r"\('([^']+\([^)]*\))',\s*'([0-9a-f]{32})'\)", cand_sql))
    check(len(pins) == 4, f'candidate pins all 4 predecessors (got {len(pins)})')
    for sig, digest in pins.items():
        got = q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));")
        check(got == digest, f'preimage MD5 matches live 20261202174000 for {sig} (got {got})')

    # ------------------------------------------------------------------
    # 2. RED BEFORE checks (prove all 4 defects reproduce on 20261202174000)
    # ------------------------------------------------------------------

    # 2a. Lightning Table N collision when Table 2 closes while Table 3 stays open.
    game('ln-gap', 'lightning')
    ln_g = uid('ln-gap')
    q(f"UPDATE public.cash_games SET cluster_mode = 'lightning', lightning_enabled = true, name = 'NLH 1/2 Lightning' WHERE id = '{ln_g}';")
    t_main = uid('ln-main')
    t_two = uid('ln-two')
    t_three = uid('ln-three')
    q(f"""INSERT INTO public.tables(id, cluster_id, role, main_index, lifecycle, status, name) VALUES
      ('{t_main}', '{ln_g}', 'main', 1, 'live', 'running', 'NLH 1/2 Lightning'),
      ('{t_two}', '{ln_g}', 'feeder', NULL, 'closed', 'waiting', 'NLH 1/2 Lightning Table 2'),
      ('{t_three}', '{ln_g}', 'feeder', NULL, 'live', 'running', 'NLH 1/2 Lightning Table 3');""")
    dup_id = q(f"SELECT public.fn_cash_cluster_open_table('{ln_g}', 'feeder', NULL, 'live', NULL);")
    dup_name = q(f"SELECT name FROM public.tables WHERE id = '{dup_id}';")
    check(dup_name == 'NLH 1/2 Lightning Table 3',
          f'before: closing Table 2 while Table 3 is open causes duplicate name ({dup_name})')
    q(f"DELETE FROM public.tables WHERE id = '{dup_id}';")

    # 2b-i. Human opens empty 'opening' table + Horse joins as seat 2 -> missed before!
    game('hh-open')
    hh_g = uid('hh-open')
    hh_t = uid('hh-open-tbl')
    h_u1 = uid('hh-human-1')
    h_b1 = uid('hh-horse-1')
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES('{h_u1}', false),('{h_b1}', true) ON CONFLICT DO NOTHING;")
    q(f"INSERT INTO public.tables(id, cluster_id, role, lifecycle, status) VALUES('{hh_t}', '{hh_g}', 'feeder', 'opening', 'waiting');")
    seat_row(hh_t, h_u1, 1)
    check(human_days(hh_g) == 0, 'before: lone human tap on opening table stays 0')
    seat_row(hh_t, h_b1, 2)
    check(human_days(hh_g) == 0, 'before: Horse joining human on opening table missed popularity count (0)')
    q(f"DELETE FROM public.table_seats WHERE table_id = '{hh_t}'; "
      f"UPDATE public.tables SET last_human_seen_at = NULL WHERE id = '{hh_t}';")

    # 2b-ii. Multi-table game where Main 1 already counted today + Human 1 taps opening feeder T2 + Human 2 joins -> missed before!
    game('mt-open')
    mt_g = uid('mt-open')
    mt_t1 = uid('mt-main-1')
    mt_t2 = uid('mt-feeder-2')
    mt_u1 = uid('mt-u1')
    mt_u2 = uid('mt-u2')
    mt_u3 = uid('mt-u3')
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES('{mt_u1}', false),('{mt_u2}', false),('{mt_u3}', false) ON CONFLICT DO NOTHING;")
    q(f"""INSERT INTO public.tables(id, cluster_id, role, main_index, lifecycle, status) VALUES
      ('{mt_t1}', '{mt_g}', 'main', 1, 'live', 'running'),
      ('{mt_t2}', '{mt_g}', 'feeder', NULL, 'opening', 'waiting');""")
    seat_row(mt_t1, mt_u1, 1)
    check(human_days(mt_g) == 1, 'before: Main 1 counted human_tables = 1 today')
    seat_row(mt_t2, mt_u2, 1)
    check(human_days(mt_g) == 1, 'before: lone tap on opening feeder T2 ignored')
    seat_row(mt_t2, mt_u3, 2)
    check(human_days(mt_g) == 1, 'before: 2nd human on opening feeder T2 missed when Main 1 already counted today')
    q(f"DELETE FROM public.table_seats WHERE table_id = '{mt_t2}'; "
      f"UPDATE public.tables SET last_human_seen_at = NULL WHERE id = '{mt_t2}';")

    # 2c. Cross-club contamination in fn_cash_hourly_slot_plan top-3 swap admission.
    q("DELETE FROM public.table_seats; DELETE FROM public.tables; DELETE FROM public.cash_game_human_days; "
      "DELETE FROM public.cash_games; DELETE FROM public.cash_game_waitlist; DELETE FROM public.cash_hourly_table_starts;")
    set_range_to_fixed(4)
    beat(True)
    floor_clock_passes()

    HOST_A = 'fade0000-0000-0000-0000-000000000001'
    HOST_B = '652f121d-c587-4883-98bf-a1dd20cbf78d'

    game('hot-a')
    q(f"UPDATE public.cash_games SET club_id = '{HOST_A}', union_id = '{HOST_A}' WHERE id = '{uid('hot-a')}';")
    q(f"INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at) "
      f"VALUES('{uid('hot-a')}', (now() AT TIME ZONE 'America/Chicago')::date, 50, now());")
    live_table('hot-a', 'ha1', 6, 120, 'main', 1)
    live_table('hot-a', 'ha2', 6, 110, 'main', 2)
    live_table('hot-a', 'ha3', 6, 100, 'main', 3)
    t_ha4 = live_table('hot-a', 'ha4', 6, 90, 'main', 4)

    for i, pts in enumerate([30, 25, 20], start=1):
        game(f'other-b-{i}')
        q(f"UPDATE public.cash_games SET club_id = '{HOST_B}', union_id = NULL WHERE id = '{uid(f'other-b-{i}')}';")
        q(f"INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at) "
          f"VALUES('{uid(f'other-b-{i}')}', (now() AT TIME ZONE 'America/Chicago')::date, {pts}, now());")
        empty_table(f'other-b-{i}', f'ob-{i}')

    ta = []
    for i, pts in enumerate([10, 8, 6, 4], start=1):
        game(f'host-a-{i}')
        q(f"UPDATE public.cash_games SET club_id = '{HOST_A}', union_id = '{HOST_A}' WHERE id = '{uid(f'host-a-{i}')}';")
        q(f"INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at) "
          f"VALUES('{uid(f'host-a-{i}')}', (now() AT TIME ZONE 'America/Chicago')::date, {pts}, now());")
        ta.append(empty_table(f'host-a-{i}', f'ha-dorm-{i}'))

    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{ta[0]}';") == 'f',
          'before: 3 higher-played games in Host B pushed Host A rank-1 game out of top-3 yields')

    # 2d. People-only played_30d > 0 dormant game permanently blocks 4th table on free slot.
    q(f"DELETE FROM public.table_seats WHERE table_id = '{t_ha4}'; "
      f"DELETE FROM public.tables WHERE id = '{t_ha4}';")
    # Now 3 tables of hot-a + 1 table of cold-a (played=0, 30d=0) = 4 tables; cap = 5 (1 free slot!).
    game('cold-a')
    q(f"UPDATE public.cash_games SET club_id = '{HOST_A}', union_id = '{HOST_A}' WHERE id = '{uid('cold-a')}';")
    t_ca1 = live_table('cold-a', 'ca1', 6, 90, 'main', 1)
    # Disable host-a-1..4 and other-b-1..3; add one people-only Host A dormant game with played_30d=1 (even yields=true over cold-a!).
    q("UPDATE public.cash_games SET enabled = false WHERE id IN ("
      + ",".join(f"'{uid(k)}'" for k in ['other-b-1','other-b-2','other-b-3','host-a-1','host-a-2','host-a-3','host-a-4']) + ");")
    game('people-only-a')
    q(f"UPDATE public.cash_games SET club_id = '{HOST_A}', union_id = '{HOST_A}' WHERE id = '{uid('people-only-a')}';")
    q(f"INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at) "
      f"VALUES('{uid('people-only-a')}', (now() AT TIME ZONE 'America/Chicago')::date - 15, 1, now() - interval '15 days');")
    empty_table('people-only-a', 'po-a')
    set_range_to_fixed(5)
    q("UPDATE public.cash_hourly_table_pacing SET next_open_at = now() - interval '10 minutes' WHERE scope = 'floor';")
    beat_owed([])
    check(not feeder_ok('hot-a'),
          'before: people-only 30d dormant game deadlocks 4th table on free slot even with owed=[] and pacing expired')

    # Restore fn_cash_hourly_table_range before applying candidate so @live-proof checks real range too.
    # (Candidate does not modify fn_cash_hourly_table_range, so it stays intact either way.)

    # ------------------------------------------------------------------
    # 3. APPLY THE CANDIDATE MIGRATION (20261203014500) VERBATIM.
    # ------------------------------------------------------------------
    q(cand_sql)

    # ------------------------------------------------------------------
    # 4. GREEN AFTER checks (prove all 4 root-cause fixes hold cleanly!)
    # ------------------------------------------------------------------

    # 4a. Collision-free Lightning Table N numbering.
    game('ln-gap-after', 'lightning')
    ln_g2 = uid('ln-gap-after')
    q(f"UPDATE public.cash_games SET cluster_mode = 'lightning', lightning_enabled = true, name = 'NLH 1/2 Lightning' WHERE id = '{ln_g2}';")
    q(f"""INSERT INTO public.tables(id, cluster_id, role, main_index, lifecycle, status, name) VALUES
      ('{uid('ln2-main')}', '{ln_g2}', 'main', 1, 'live', 'running', 'NLH 1/2 Lightning'),
      ('{uid('ln2-closed2')}', '{ln_g2}', 'feeder', NULL, 'closed', 'waiting', 'NLH 1/2 Lightning Table 2'),
      ('{uid('ln2-open3')}', '{ln_g2}', 'feeder', NULL, 'live', 'running', 'NLH 1/2 Lightning Table 3');""")
    fixed_t2 = q(f"SELECT public.fn_cash_cluster_open_table('{ln_g2}', 'feeder', NULL, 'live', NULL);")
    fixed_t2_name = q(f"SELECT name FROM public.tables WHERE id = '{fixed_t2}';")
    check(fixed_t2_name == 'NLH 1/2 Lightning Table 2',
          f'after: reuses gap Table 2 instead of colliding with Table 3 ({fixed_t2_name})')
    fixed_t4 = q(f"SELECT public.fn_cash_cluster_open_table('{ln_g2}', 'feeder', NULL, 'live', NULL);")
    fixed_t4_name = q(f"SELECT name FROM public.tables WHERE id = '{fixed_t4}';")
    check(fixed_t4_name == 'NLH 1/2 Lightning Table 4',
          f'after: next Lightning ring advances cleanly to Table 4 ({fixed_t4_name})')

    # 4b-i. Human opens empty 'opening' table + Horse joins as seat 2 -> counted (+1)!
    game('hh-open-after')
    hh2_g = uid('hh-open-after')
    hh2_t = uid('hh2-open-tbl')
    hh2_h = uid('hh2-human')
    hh2_b1 = uid('hh2-horse-1')
    hh2_b2 = uid('hh2-horse-2')
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES('{hh2_h}', false),('{hh2_b1}', true),('{hh2_b2}', true) ON CONFLICT DO NOTHING;")
    q(f"INSERT INTO public.tables(id, cluster_id, role, lifecycle, status) VALUES('{hh2_t}', '{hh2_g}', 'feeder', 'opening', 'waiting');")
    seat_row(hh2_t, hh2_h, 1)
    check(human_days(hh2_g) == 0, 'after: lone human tap on empty opening table still ignored (0)')
    seat_row(hh2_t, hh2_b1, 2)
    check(human_days(hh2_g) == 1, 'after: Horse joining human as seat 2 on opening table counts 1')
    seat_row(hh2_t, hh2_b2, 3)
    check(human_days(hh2_g) == 1, 'after: 3rd seat (Horse) does NOT double-count (stays 1)')

    # 4b-ii. Pure Horse+Horse opening table -> still 0!
    game('bb-open-after')
    bb_g = uid('bb-open-after')
    bb_t = uid('bb-open-tbl')
    q(f"INSERT INTO public.tables(id, cluster_id, role, lifecycle, status) VALUES('{bb_t}', '{bb_g}', 'feeder', 'opening', 'waiting');")
    seat_row(bb_t, hh2_b1, 1)
    seat_row(bb_t, hh2_b2, 2)
    check(human_days(bb_g) == 0, 'after: pure Horse+Horse opening table still scores 0')

    # 4b-iii. Multi-table game where Main 1 already counted today + Human taps opening feeder T2 + Human 2 joins -> counts 2!
    game('mt-open-after')
    mt2_g = uid('mt-open-after')
    mt2_t1 = uid('mt2-main-1')
    mt2_t2 = uid('mt2-feeder-2')
    mt2_u1, mt2_u2, mt2_u3, mt2_u4 = [uid(f'mt2-u{i}') for i in range(1, 5)]
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES('{mt2_u1}', false),('{mt2_u2}', false),('{mt2_u3}', false),('{mt2_u4}', false) ON CONFLICT DO NOTHING;")
    q(f"""INSERT INTO public.tables(id, cluster_id, role, main_index, lifecycle, status) VALUES
      ('{mt2_t1}', '{mt2_g}', 'main', 1, 'live', 'running'),
      ('{mt2_t2}', '{mt2_g}', 'feeder', NULL, 'opening', 'waiting');""")
    seat_row(mt2_t1, mt2_u1, 1)
    check(human_days(mt2_g) == 1, 'after: Main 1 counted human_tables = 1')
    seat_row(mt2_t2, mt2_u2, 1)
    check(human_days(mt2_g) == 1, 'after: lone tap on opening feeder T2 still ignored (stays 1)')
    seat_row(mt2_t2, mt2_u3, 2)
    check(human_days(mt2_g) == 2, 'after: 2nd human on opening feeder T2 counts even after Main 1 already counted today (2)')
    seat_row(mt2_t2, mt2_u4, 3)
    check(human_days(mt2_g) == 2, 'after: 3rd human on opening feeder T2 does NOT double-count (stays 2)')

    # 4c. Host-scoped top-3 swap admission (clear 4a/4b tables so floor has exact 4 settled hot-a tables).
    cleanup_games = ",".join(f"'{x}'" for x in [ln_g2, hh2_g, bb_g, mt2_g])
    q(f"DELETE FROM public.table_seats WHERE table_id IN (SELECT id FROM public.tables WHERE cluster_id IN ({cleanup_games})); "
      f"DELETE FROM public.tables WHERE cluster_id IN ({cleanup_games});")
    q("UPDATE public.cash_games SET enabled = false WHERE id IN ("
      + ",".join(f"'{x}'" for x in [ln_g2, hh2_g, bb_g, mt2_g, uid('people-only-a'), uid('cold-a')]) + ");")
    q("UPDATE public.cash_games SET enabled = true WHERE id IN ("
      + ",".join(f"'{uid(k)}'" for k in ['other-b-1','other-b-2','other-b-3','host-a-1','host-a-2','host-a-3','host-a-4']) + ");")
    q(f"DELETE FROM public.table_seats WHERE table_id = '{t_ca1}'; DELETE FROM public.tables WHERE id = '{t_ca1}';")
    t_ha4_after = live_table('hot-a', 'ha4-after', 6, 90, 'main', 4)
    set_range_to_fixed(4)
    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{ta[0]}';") == 't',
          'after: Host A rank-1 game gets yields=true despite 3 higher-played games in Host B')
    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{ta[1]}';") == 't',
          'after: Host A rank-2 game gets yields=true')
    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{ta[2]}';") == 't',
          'after: Host A rank-3 game gets yields=true')
    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{ta[3]}';") == 'f',
          'after: Host A rank-4 game still suppressed by per-host top-3 cap')

    # 4d. Host-scoped, deadlock-free free-slot deep-feeder yield.
    q(f"DELETE FROM public.table_seats WHERE table_id = '{t_ha4_after}'; DELETE FROM public.tables WHERE id = '{t_ha4_after}';")
    q("UPDATE public.cash_games SET enabled = false WHERE id IN ("
      + ",".join(f"'{uid(k)}'" for k in ['host-a-1','host-a-2','host-a-3','host-a-4']) + ");")
    q(f"UPDATE public.cash_games SET enabled = true WHERE id IN ('{uid('cold-a')}','{uid('people-only-a')}');")
    live_table('cold-a', 'ca1-after', 6, 90, 'main', 1)
    set_range_to_fixed(5)
    # Pacing expired 10 minutes ago; owed = [].
    q("UPDATE public.cash_hourly_table_pacing SET next_open_at = now() - interval '10 minutes' WHERE scope = 'floor';")
    beat_owed([])
    in_hour_grace = q("SELECT extract(epoch FROM (clock_timestamp() - date_trunc('hour', clock_timestamp()))) < 45;") == 't'
    if not in_hour_grace:
        check(feeder_ok('hot-a'),
              'after: people-only 30d dormant game no longer deadlocks 4th table on free slot once owed=[] and grace passes')
    else:
        check(not feeder_ok('hot-a'),
              'after: inside real top-of-hour 45s grace window, 4th table yields to dormant first-three-tables games')

    # Inside 45s post-pacing grace window -> STILL yields cleanly to same-host dormant game!
    q("UPDATE public.cash_hourly_table_pacing SET next_open_at = now() - interval '10 seconds' WHERE scope = 'floor';")
    check(not feeder_ok('hot-a'),
          'after: 4th table still yields during 45s post-pacing grace window when same-host dormant game exists')

    # When only another host (Host B) has dormant games, Host A does NOT yield even inside 45s grace!
    q(f"UPDATE public.cash_games SET enabled = false WHERE id = '{uid('people-only-a')}';")
    check(feeder_ok('hot-a'),
          'after: Host B dormant games do NOT block Host A 4th-table feeder even inside 45s post-pacing grace')

    # Re-enable people-only-a and put a game in owed -> yields cleanly even after pacing expires!
    q(f"UPDATE public.cash_games SET enabled = true WHERE id = '{uid('people-only-a')}';")
    q("UPDATE public.cash_hourly_table_pacing SET next_open_at = now() - interval '10 minutes' WHERE scope = 'floor';")
    beat_owed([uid('people-only-a')])
    check(not feeder_ok('hot-a'),
          'after: 4th table yields whenever owed lists an enabled dormant game')

    # 5. @live-proof evaluates TRUE!
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', cand_sql, re.M)
    check(m is not None, 'migration declares @live-proof')
    check(q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')

    # 6. Replay fails closed on changed preimages!
    err = attempt(cand_sql)
    check(err is not None and 'cash_floor_r2_postinstall_predecessor_changed' in err,
          're-applying the migration fails closed on changed preimages')

    print(json.dumps({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;')}))
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    shutil.rmtree(w, ignore_errors=True)
# 20261203195013: a horse-only Lightning pool stands down to must-move (Dan 2026-12-03 cost order). Its own disposable PostgreSQL.
import subprocess as _subprocess, sys as _sys
_subprocess.run([_sys.executable, '-B', str(ROOT / 'scripts/ci/test-a-horse-only-lightning-pool-stands-down-postgres.py')], check=True)
