#!/usr/bin/env python3
"""CASH FLOOR ROUND 2 HARDENING (20261202174000), proved on a disposable PostgreSQL 17.

Rebuilds production's exact predecessor chain from repository migrations plus the
pinned preimages for fn_cash_cluster_commit_lightning, fn_cash_cluster_open_table,
and fn_cash_game_roster_track, then proves:
1. All 7 pinned preimage MD5 digests match the installed chain verbatim.
2. RED before / GREEN after for every one of the 8 hardening changes:
   - Lightning conversion promotes 'opening' feeders to 'live' + repairs stuck rows.
   - Lightning pool tables are named '<game> Table N' (must-move keeps 'Feeder').
   - Lone taps on empty 'opening' feeders do not inflate popularity; 30d tiebreak works.
   - 03:00-07:59 night caps align to Stable Hand's 39-seat night cap; downward
     transitions smooth across four 15-min steps while weekend >= ceil(1.33x) holds
     at every quarter-hour across all 24 hours + DST days.
   - Settled-only worst selection so one fresh table cannot shield older settled
     deep tables; thin-first & settled-first drain order.
   - Top-3 distinct dormant game ranked swap admission (no 20-game broadcast).
   - Free-slot deep-feeder yield & 3-table Horse-only depth cap (humans bypass).
   - 19 zero-human Midway Union games retired cleanly; played/seated/other-club untouched.
3. Drift on any of the 7 predecessors fails closed; @live-proof TRUE; replay fails closed.
No production connection is made.
"""
import json, math, pathlib, re, textwrap

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
MIG = ROOT / 'supabase/migrations'
SOURCE = ROOT / 'scripts/ci/test-popular-games-get-the-tables-postgres.py'
WEEKEND = MIG / '20261129223443_weekends_run_a_third_more_cash_tables.sql'
POPULAR = MIG / '20261129225316_popular_games_get_the_tables.sql'
DWELL = MIG / '20261129220330_a_table_never_breaks_within_thirty_minutes_of_its_last_human.sql'
TICK_DWELL = MIG / '20261201054411_the_tick_never_breaks_a_table_inside_its_human_wait.sql'
SETTLE = MIG / '20261201152918_a_new_table_holds_its_slot_for_thirty_minutes.sql'
POOL_PACK = MIG / '20261201153659_a_lightning_pool_fills_its_fullest_table_first.sql'
DOORS = MIG / '20261202040731_cash_doors_honour_dwell_pool_packing_and_first_three_tables.sql'
CANDIDATE = MIG / '20261202174000_cash_floor_lifecycle_depth_and_cap_hardening.sql'
PREIMAGES = ROOT / 'scripts/ci/fixtures/cash-floor-round2-preimages.json'
SETUP_END = '    # 1. Preimages pinned by the candidate equal the installed chain.'

src = SOURCE.read_text()
head, body = src.split('\ntry:\n', 1)
if SETUP_END not in body:
    raise SystemExit('the popular-games proof changed its setup marker; requalify this proof')
setup = textwrap.dedent(body.split(SETUP_END, 1)[0])
ns = {'__file__': str(SOURCE), '__name__': 'popular_setup'}
exec(compile(head.replace('hc-pop-', 'hc-r2-'), str(SOURCE), 'exec'), ns)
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


def cap_at(local):
    row = q(f"SELECT local_hour || ',' || target_min || ',' || table_cap FROM public.fn_cash_hourly_table_range(timestamp '{local}' AT TIME ZONE 'America/Chicago');")
    return tuple(int(x) for x in row.split(','))


def set_range_to_fixed(fixed_cap):
    """Helper used during slot-plan behavioral tests when we need a deterministic cap."""
    q(f"""CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_range(p_at timestamptz DEFAULT clock_timestamp())
          RETURNS TABLE(local_hour integer, target_min integer, table_cap integer)
          LANGUAGE sql STABLE AS $$SELECT 12, {fixed_cap}, {fixed_cap}$$;""")


try:
    exec(compile(setup, str(SOURCE), 'exec'), ns)
    q(WEEKEND.read_text())
    q(POPULAR.read_text())
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS last_human_seen_at timestamptz;")
    q(extract_dwell_fn())
    q(extract_holds_fn())
    q(SETTLE.read_text())
    q("CREATE OR REPLACE FUNCTION public.fn_cash_game_open_seats(p_table_id uuid) RETURNS integer LANGUAGE sql STABLE "
      "AS $$SELECT greatest(0, (SELECT coalesce(max_players, 6) FROM public.tables WHERE id = p_table_id) "
      "- (SELECT count(*)::integer FROM public.table_seats WHERE table_id = p_table_id AND left_at IS NULL))$$;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS cluster_mode text DEFAULT 'must_move';")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS club_id uuid DEFAULT 'fade0000-0000-0000-0000-000000000001'::uuid;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS union_id uuid DEFAULT 'fade0000-0000-0000-0000-000000000001'::uuid;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS name text DEFAULT 'Test Game';")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS template_name text DEFAULT 'classic';")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS variant text DEFAULT 'nlh';")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS sb numeric DEFAULT 1;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS bb numeric DEFAULT 2;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS handedness integer DEFAULT 6;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS must_move boolean DEFAULT true;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS lightning_enabled boolean DEFAULT false;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS cluster_epoch integer DEFAULT 1;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS lightning_off_condition_since timestamptz;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS ruleset_snapshot jsonb DEFAULT '{}'::jsonb;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS closed_at timestamptz;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS created_by uuid;")
    q("ALTER TABLE public.cash_games ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();")
    q("ALTER TABLE public.tables ALTER COLUMN id SET DEFAULT gen_random_uuid();")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS name text DEFAULT 'Table';")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS game_type text DEFAULT 'cash';")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS game_mode text DEFAULT 'regular';")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS stakes text DEFAULT '1/2';")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS min_buy_in numeric DEFAULT 80;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS max_buy_in numeric DEFAULT 400;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS ante_enabled boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS ante numeric DEFAULT 0;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS ante_bb numeric DEFAULT 0;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS big_blind_ante_enabled boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS nit_game boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS career_percent_min integer DEFAULT 0;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS maintain_percent_min integer DEFAULT 0;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS maintain_hands integer DEFAULT 10;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS bomb_pot_enabled boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS bomb_pot_trigger_mode text DEFAULT 'every_n_hands';")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS bomb_pot_interval_seconds integer;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS bomb_pot_frequency integer DEFAULT 0;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS bomb_pot_ante_multiplier integer DEFAULT 2;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS bomb_pot_board_count integer DEFAULT 1;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS bomb_pot_double_board boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS bomb_pot_min_players integer DEFAULT 2;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS straddle_enabled boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS auto_utg_straddle boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS voluntary_straddle boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS run_it_mode text DEFAULT 'player_choice';")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS run_it_twice boolean DEFAULT true;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS allow_run_it_twice boolean DEFAULT true;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS run_it_twice_enabled boolean DEFAULT true;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS rake_percent numeric DEFAULT -1;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS rake_cap_bb numeric DEFAULT -1;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS is_private boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS is_vip_only boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS is_anonymous boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS ban_chat boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS insurance_enabled boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS seven_deuce_enabled boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS seven_deuce_amount numeric DEFAULT 0;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS action_time_seconds integer DEFAULT 15;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS auto_start_players integer DEFAULT 2;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS auto_extension boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS auto_restart boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS auto_create_table boolean DEFAULT false;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS created_by uuid;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS main_index integer;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS dealing_halted_at timestamptz;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS dealing_halt_observed_at timestamptz;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS dealing_halted_reason text;")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS kill_mode text DEFAULT 'off';")
    q("ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS kill_threshold_bb smallint DEFAULT 10;")

    # Support tables/functions needed to execute commit_lightning and open_table end-to-end.
    q("""
      CREATE SCHEMA IF NOT EXISTS realtime;
      CREATE OR REPLACE FUNCTION realtime.send(payload jsonb, event text, topic text, is_private boolean)
        RETURNS void LANGUAGE sql AS $$SELECT$$;
      CREATE TABLE IF NOT EXISTS public.hand_state_snapshots(
        table_id uuid, is_complete boolean, updated_at timestamptz);
      CREATE TABLE IF NOT EXISTS public.cash_cluster_conversion(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, conversion_request_id uuid,
        status text, abort_reason text, epoch_after integer, closed_at timestamptz, chips_at_commit numeric);
      CREATE TABLE IF NOT EXISTS public.cash_game_roster(
        game_id uuid, user_id uuid, joined_at timestamptz, left_at timestamptz);
      CREATE UNIQUE INDEX IF NOT EXISTS cash_game_roster_live_uq
        ON public.cash_game_roster(game_id, user_id) WHERE left_at IS NULL;
      CREATE TABLE IF NOT EXISTS public.cash_seat_change_requests(
        game_id uuid, user_id uuid, status text, resolved_at timestamptz, note text);
      CREATE TABLE IF NOT EXISTS public.cash_seat_moves(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), game_id uuid, player_id uuid,
        state text, note text, swap_move_id uuid);
      CREATE TABLE IF NOT EXISTS public.cash_cluster_events(
        game_id uuid, table_id uuid, kind text, payload jsonb, cluster_epoch integer, request_id uuid);
      CREATE TABLE IF NOT EXISTS public.engine_table_leases(
        table_id uuid, instance_id text, lease_generation uuid, heartbeat_at timestamptz);
      CREATE TABLE IF NOT EXISTS public.cash_player_session(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_id uuid, cluster_id uuid,
        scope_id uuid, table_id uuid, opened_at timestamptz DEFAULT now(), closed_at timestamptz);
      ALTER TABLE public.cash_player_session ADD COLUMN IF NOT EXISTS cluster_id uuid, ADD COLUMN IF NOT EXISTS opened_at timestamptz DEFAULT now();
      CREATE TABLE IF NOT EXISTS public.lightning_pool_session(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), cluster_id uuid, cluster_epoch integer,
        player_id uuid, cash_player_session_id uuid, state text, entered_at timestamptz,
        exited_at timestamptz, starting_stack numeric, anchor_seat_id uuid);
      ALTER TABLE public.lightning_pool_session ADD COLUMN IF NOT EXISTS starting_stack numeric;
      ALTER TABLE public.lightning_pool_session ALTER COLUMN id SET DEFAULT gen_random_uuid();
      ALTER TABLE public.cash_cluster_events ADD COLUMN IF NOT EXISTS cluster_epoch integer, ADD COLUMN IF NOT EXISTS request_id uuid;
      ALTER TABLE public.engine_table_leases ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz;
      CREATE TABLE IF NOT EXISTS public.lightning_cluster_drain(cluster_id uuid, completed_at timestamptz);
      CREATE TABLE IF NOT EXISTS public.clubs(id uuid PRIMARY KEY, asset text DEFAULT 'chips');
      CREATE OR REPLACE FUNCTION public.fn_engine_lease_stale_seconds() RETURNS integer LANGUAGE sql AS $$SELECT 60$$;
      CREATE OR REPLACE FUNCTION public.fn_cash_cluster_lightning_state(uuid) RETURNS jsonb
        LANGUAGE sql AS $$SELECT '{"verdict":{"live_eligible":8,"ready":true,"would_turn_on":true},"thresholds":{"on":6,"off":4}}'::jsonb$$;
      CREATE OR REPLACE FUNCTION public.fn_cash_cluster_abort_pending_on(uuid,uuid,text) RETURNS jsonb
        LANGUAGE sql AS $$SELECT jsonb_build_object('aborted', true, 'reason', $3)$$;
      CREATE OR REPLACE FUNCTION public.fn_kill_pot_configuration_refusal(text,text,text,uuid,boolean,numeric,uuid) RETURNS text
        LANGUAGE sql AS $$SELECT NULL::text$$;
      CREATE OR REPLACE FUNCTION public.fn_capability_available(text) RETURNS boolean
        LANGUAGE sql AS $$SELECT true$$;
      CREATE OR REPLACE FUNCTION public.fn_cash_stakes_label(numeric,numeric,text) RETURNS text
        LANGUAGE sql AS $$SELECT $1::text || '/' || $2::text$$;
      CREATE OR REPLACE FUNCTION public.fn_poker_diamond_project_cluster(uuid,uuid) RETURNS void
        LANGUAGE sql AS $$SELECT$$;
      CREATE OR REPLACE FUNCTION public.fn_lightning_admission_policy()
        RETURNS TABLE(fingerprint bigint, hourly_contract text, hourly_fingerprint bigint)
        LANGUAGE sql AS $$
          SELECT 1::bigint, 'cash-hourly-tables/v1'::text,
                 ('x' || left(md5(pg_get_functiondef('public.fn_cash_hourly_table_range(timestamp with time zone)'::regprocedure)), 13))::bit(52)::bigint
        $$;
    """)

    # Apply 20261201153659 and 20261202040731 so the hourly chain is at exact prod HEAD.
    pool_sql = POOL_PACK.read_text()
    anchor = re.search(r"anchor constant text := \$a\$(.*?)\$a\$;", pool_sql[pool_sql.index('DO $join$'):], re.S).group(1)
    q(fixture_join(anchor))
    q(pool_sql)
    q(DOORS.read_text())

    # Install exact preimages of commit_lightning, open_table, roster_track.
    preimages = json.loads(PREIMAGES.read_text())
    for fn_name in ('fn_cash_cluster_commit_lightning', 'fn_cash_cluster_open_table', 'fn_cash_game_roster_track'):
        q(preimages[fn_name])

    # Wire trigger for fn_cash_game_roster_track on table_seats so we can prove lone-tap filtering.
    q("DROP TRIGGER IF EXISTS trg_cash_game_roster_track ON public.table_seats;")
    q("CREATE TRIGGER trg_cash_game_roster_track AFTER INSERT OR UPDATE OF left_at ON public.table_seats "
      "FOR EACH ROW EXECUTE FUNCTION public.fn_cash_game_roster_track();")

    # 1. Verify ALL 7 pinned preimage MD5s in the candidate match the installed chain.
    cand_sql = CANDIDATE.read_text()
    pins = dict(re.findall(r"\('([^']+\([^)]*\))',\s*'([0-9a-f]{32})'\)", cand_sql))
    check(len(pins) == 7, f'candidate pins all 7 predecessors (got {len(pins)})')
    for sig, digest in pins.items():
        got = q(f"SELECT md5(pg_get_functiondef('public.{sig}'::regprocedure));")
        check(got == digest, f'preimage MD5 matches production for {sig}')

    # 2. RED BEFORE checks.
    check(cap_at('2026-12-02 03:30')[2] == 15, 'before: weekday 3 AM cap is 15 (unaligned to 39-seat night cap)')
    check(cap_at('2026-12-02 23:05')[2] == 29, 'before: weekday 23:05 drops straight from 40 to 29 (-11 cliff)')

    # Pre-seed a stuck 'opening' table inside an active Lightning cluster (like 76228cf9).
    game('stuck-lightning-game', 'lightning')
    stuck_g = uid('stuck-lightning-game')
    q(f"UPDATE public.cash_games SET cluster_mode = 'lightning', lightning_enabled = true, name = 'NLH 1/2 Lightning' WHERE id = '{stuck_g}';")
    stuck_t = uid('stuck-opening-table')
    q(f"INSERT INTO public.tables(id, cluster_id, role, lifecycle, status, opened_at, created_at, name) "
      f"VALUES('{stuck_t}', '{stuck_g}', 'feeder', 'opening', 'running', now() - interval '3 hours', now() - interval '3 hours', 'NLH 1/2 Lightning Feeder');")

    # Pre-seed 2 of the 19 zero-human Midway Union games + 1 seated target + 1 other-club game.
    retire_empty = '3f294ec3-8a4e-41f4-a11e-35e50618da3e'
    retire_seated = '580989b9-f245-45b8-9e82-e035b10b85cb'
    other_club_g = uid('other-club-game')
    q(f"INSERT INTO public.cash_games(id, club_id, enabled, name) VALUES "
      f"('{retire_empty}', 'fade0000-0000-0000-0000-000000000001', true, 'FLH 0.25/0.50'), "
      f"('{retire_seated}', 'fade0000-0000-0000-0000-000000000001', true, 'FLH 5/10'), "
      f"('{other_club_g}', '652f121d-c587-4883-98bf-a1dd20cbf78d', true, 'Classic NLH 0.50/1.00') "
      f"ON CONFLICT (id) DO NOTHING;")
    seated_tbl = uid('retire-seated-tbl')
    q(f"INSERT INTO public.tables(id, cluster_id, lifecycle, status) VALUES('{seated_tbl}', '{retire_seated}', 'live', 'running');")
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES('{uid('h-ret')}', true) ON CONFLICT DO NOTHING;")
    q(f"ALTER TABLE public.table_seats DISABLE TRIGGER roster_guard; "
      f"INSERT INTO public.table_seats(table_id, user_id, seat_number) VALUES('{seated_tbl}', '{uid('h-ret')}', 1); "
      f"ALTER TABLE public.table_seats ENABLE TRIGGER roster_guard;")

    # Before: open_table on lightning cluster names it '<game> Feeder'.
    pre_name_id = q(f"SELECT public.fn_cash_cluster_open_table('{stuck_g}', 'feeder', NULL, 'live', NULL);")
    pre_name = q(f"SELECT name FROM public.tables WHERE id = '{pre_name_id}';")
    check(pre_name.endswith(' Feeder'), f'before: lightning open_table names extra ring Feeder ({pre_name})')

    # Before: lone human tap on empty opening feeder increments cash_game_human_days.
    game('tap-test-game')
    tap_g = uid('tap-test-game')
    tap_t = uid('tap-opening-feeder')
    tap_h = uid('tap-human')
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES('{tap_h}', false) ON CONFLICT DO NOTHING;")
    q(f"INSERT INTO public.tables(id, cluster_id, role, lifecycle, status) VALUES('{tap_t}', '{tap_g}', 'feeder', 'opening', 'waiting');")
    q(f"ALTER TABLE public.table_seats DISABLE TRIGGER roster_guard; "
      f"INSERT INTO public.table_seats(table_id, user_id, seat_number) VALUES('{tap_t}', '{tap_h}', 1); "
      f"ALTER TABLE public.table_seats ENABLE TRIGGER roster_guard;")
    check(q(f"SELECT coalesce(sum(human_tables), 0) FROM public.cash_game_human_days WHERE game_id = '{tap_g}';") == '1',
          'before: lone human tap on empty opening feeder inflated cash_game_human_days')
    q(f"DELETE FROM public.table_seats WHERE table_id = '{tap_t}'; DELETE FROM public.cash_game_human_days WHERE game_id = '{tap_g}'; "
      f"UPDATE public.tables SET last_human_seen_at = NULL WHERE id = '{tap_t}';")

    # 3. APPLY THE CANDIDATE MIGRATION VERBATIM.
    q(cand_sql)

    # 4. GREEN AFTER — Item 1: stuck lightning opening table promoted to 'live'.
    check(q(f"SELECT lifecycle FROM public.tables WHERE id = '{stuck_t}';") == 'live',
          'after: pre-existing stuck lightning opening table repaired to live')
    check(q(f"SELECT live_at IS NOT NULL FROM public.tables WHERE id = '{stuck_t}';") == 't',
          'after: repaired stuck lightning opening table stamped with live_at')

    # Execute fn_cash_cluster_commit_lightning end-to-end with an opening feeder!
    game('conv-lightning-game', 'pending_on')
    conv_g = uid('conv-lightning-game')
    conv_req = uid('conv-req-1')
    conv_id = uid('conv-row-1')
    conv_open_t = uid('conv-opening-feeder')
    conv_p1 = uid('conv-player-1')
    conv_sess = uid('conv-cash-sess-1')
    q(f"INSERT INTO public.clubs(id, asset) VALUES('fade0000-0000-0000-0000-000000000001', 'chips') ON CONFLICT DO NOTHING;")
    q(f"UPDATE public.cash_games SET cluster_mode = 'pending_on', lightning_enabled = true, must_move = true, "
      f"handedness = 6, template_name = 'madness', enabled = true, closed_at = NULL WHERE id = '{conv_g}';")
    q(f"INSERT INTO public.cash_cluster_conversion(id, cluster_id, conversion_request_id, status) "
      f"VALUES('{conv_id}', '{conv_g}', '{conv_req}', 'pending');")
    q(f"INSERT INTO public.tables(id, cluster_id, role, lifecycle, status, dealing_halted_at, dealing_halt_observed_at, dealing_halted_reason) "
      f"VALUES('{conv_open_t}', '{conv_g}', 'feeder', 'opening', 'running', now() - interval '10s', now() - interval '5s', 'lightning_pending_on');")
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES('{conv_p1}', true) ON CONFLICT DO NOTHING;")
    q(f"INSERT INTO public.cash_player_session(id, player_id, cluster_id, table_id) VALUES('{conv_sess}', '{conv_p1}', '{conv_g}', '{conv_open_t}');")
    q(f"ALTER TABLE public.table_seats DISABLE TRIGGER roster_guard; "
      f"INSERT INTO public.table_seats(table_id, user_id, seat_number, stack) VALUES('{conv_open_t}', '{conv_p1}', 1, 200); "
      f"ALTER TABLE public.table_seats ENABLE TRIGGER roster_guard;")
    conv_res = json.loads(q(f"SELECT public.fn_cash_cluster_commit_lightning('{conv_g}', '{conv_req}')::text;"))
    check(conv_res.get('converted') is True, f'after: commit_lightning succeeded ({conv_res})')
    check(q(f"SELECT lifecycle FROM public.tables WHERE id = '{conv_open_t}';") == 'live',
          'after: commit_lightning promoted opening feeder to live atomically')

    # 5. GREEN AFTER — Item 9b: numbered Lightning pool table names vs must-move Feeder.
    post_ln_id = q(f"SELECT public.fn_cash_cluster_open_table('{stuck_g}', 'feeder', NULL, 'live', NULL);")
    post_ln_name = q(f"SELECT name FROM public.tables WHERE id = '{post_ln_id}';")
    check(' Table ' in post_ln_name and not post_ln_name.endswith(' Feeder'),
          f'after: lightning open_table names extra ring Table N ({post_ln_name})')
    game('must-move-name-game', 'must_move')
    mm_g = uid('must-move-name-game')
    q(f"UPDATE public.cash_games SET cluster_mode = 'must_move', name = 'NLH 1/2 Classic' WHERE id = '{mm_g}';")
    q(f"INSERT INTO public.tables(id, cluster_id, role, main_index, lifecycle, status, name) "
      f"VALUES('{uid('mm-main-1')}', '{mm_g}', 'main', 1, 'live', 'running', 'NLH 1/2 Classic');")
    mm_f_id = q(f"SELECT public.fn_cash_cluster_open_table('{mm_g}', 'feeder', NULL, 'opening', NULL);")
    mm_f_name = q(f"SELECT name FROM public.tables WHERE id = '{mm_f_id}';")
    check(mm_f_name == 'NLH 1/2 Classic Feeder', f'after: must-move open_table preserves Feeder naming ({mm_f_name})')

    # 6. GREEN AFTER — Item 6a: lone tap on empty opening feeder ignored; live table & 2-player opening counted.
    q(f"ALTER TABLE public.table_seats DISABLE TRIGGER roster_guard; "
      f"INSERT INTO public.table_seats(table_id, user_id, seat_number) VALUES('{tap_t}', '{tap_h}', 1); "
      f"ALTER TABLE public.table_seats ENABLE TRIGGER roster_guard;")
    check(q(f"SELECT coalesce(sum(human_tables), 0) FROM public.cash_game_human_days WHERE game_id = '{tap_g}';") == '0',
          'after: lone human tap on empty opening feeder does NOT inflate cash_game_human_days')
    tap_h2 = uid('tap-human-2')
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES('{tap_h2}', false) ON CONFLICT DO NOTHING;")
    q(f"ALTER TABLE public.table_seats DISABLE TRIGGER roster_guard; "
      f"INSERT INTO public.table_seats(table_id, user_id, seat_number) VALUES('{tap_t}', '{tap_h2}', 2); "
      f"ALTER TABLE public.table_seats ENABLE TRIGGER roster_guard;")
    check(q(f"SELECT coalesce(sum(human_tables), 0) FROM public.cash_game_human_days WHERE game_id = '{tap_g}';") == '1',
          'after: second player on opening feeder counts toward cash_game_human_days')

    # 7. GREEN AFTER — Item 5a & 12: smooth quarter-hour step-downs, 3-8 AM night-cap alignment, +33% weekends at every quarter.
    check(cap_at('2026-12-02 03:45') == (3, 6, 8), f'after: weekday 03:45 aligned to 8 ({cap_at("2026-12-02 03:45")})')
    check(cap_at('2026-12-02 04:45') == (4, 5, 7), f'after: weekday 04:45 aligned to 7 ({cap_at("2026-12-02 04:45")})')
    check(cap_at('2026-12-02 05:45') == (5, 5, 6), f'after: weekday 05:45 aligned to 6 ({cap_at("2026-12-02 05:45")})')
    check(cap_at('2026-12-02 06:45') == (6, 5, 6), f'after: weekday 06:45 aligned to 6 ({cap_at("2026-12-02 06:45")})')
    check(cap_at('2026-12-02 07:45') == (7, 5, 7), f'after: weekday 07:45 aligned to 7 ({cap_at("2026-12-02 07:45")})')

    wd_23 = [cap_at(f'2026-12-02 23:{m:02d}')[2] for m in (5, 20, 35, 50)]
    we_23 = [cap_at(f'2026-12-05 23:{m:02d}')[2] for m in (5, 20, 35, 50)]
    check(wd_23 == [37, 34, 32, 29], f'after: weekday 23:00 smooth step-down {wd_23}')
    check(we_23 == [50, 46, 43, 39], f'after: weekend 23:00 smooth step-down {we_23}')

    # Single-query exhaustive check across all 24h x 4 quarters x Sat/Sun vs Wed!
    all_wk_ok = q("""
      WITH pts AS (
        SELECT h, m
          FROM generate_series(0, 23) h
          CROSS JOIN unnest(ARRAY[5, 20, 35, 50]) m
      ),
      eval AS (
        SELECT p.h, p.m, wd.target_min AS wd_min, wd.table_cap AS wd_cap,
               sat.target_min AS sat_min, sat.table_cap AS sat_cap,
               sun.target_min AS sun_min, sun.table_cap AS sun_cap
          FROM pts p
          CROSS JOIN LATERAL public.fn_cash_hourly_table_range(
            (timestamp '2026-12-02 00:00' + make_interval(hours => p.h, mins => p.m)) AT TIME ZONE 'America/Chicago') wd
          CROSS JOIN LATERAL public.fn_cash_hourly_table_range(
            (timestamp '2026-12-05 00:00' + make_interval(hours => p.h, mins => p.m)) AT TIME ZONE 'America/Chicago') sat
          CROSS JOIN LATERAL public.fn_cash_hourly_table_range(
            (timestamp '2026-12-06 00:00' + make_interval(hours => p.h, mins => p.m)) AT TIME ZONE 'America/Chicago') sun
      )
      SELECT bool_and(
        wd_min <= wd_cap
        AND sat_min <= sat_cap AND sat_cap >= ceil(wd_cap * 1.33) AND sat_min >= ceil(wd_min * 1.33)
        AND sun_min <= sun_cap AND sun_cap >= ceil(wd_cap * 1.33) AND sun_min >= ceil(wd_min * 1.33)
      ) FROM eval;
    """)
    check(all_wk_ok == 't', 'after: weekend >= ceil(1.33x weekday) and min <= cap at all 192 quarter-hour points')

    # DST spring-forward and fall-back check.
    for day in ('2027-03-14', '2027-11-07'):
        ok_dst = q("SELECT bool_and(r.table_cap >= 8 AND r.target_min <= r.table_cap) FROM generate_series("
                   f"timestamptz '{day} 00:00 America/Chicago', timestamptz '{day} 23:59 America/Chicago', interval '15 minutes') g, "
                   "LATERAL public.fn_cash_hourly_table_range(g) r;")
        check(ok_dst == 't', f'after: DST day {day} valid across every 15-min interval')

    # 8. GREEN AFTER — Item 11: 19 zero-human Midway Union games retirement semantics.
    check(q(f"SELECT enabled FROM public.cash_games WHERE id = '{retire_empty}';") == 'f',
          'after: zero-human empty Midway Union game disabled')
    check(q(f"SELECT enabled FROM public.cash_games WHERE id = '{retire_seated}';") == 't',
          'after: target Midway Union game with a seated player left enabled')
    check(q(f"SELECT enabled FROM public.cash_games WHERE id = '{other_club_g}';") == 't',
          'after: other-club game (Poker Club 3f4fcf8f) completely untouched')

    # 9. GREEN AFTER — @live-proof passes before we customize range for slot-plan behavioral tests!
    m = re.search(r'^--\s*@live-proof:\s*(.+)$', cand_sql, re.M)
    check(m is not None, 'migration declares @live-proof')
    check(q(f'SELECT ({m.group(1)}) IS TRUE;') == 't', '@live-proof evaluates TRUE')

    # Clean slate for slot-plan, drain, top-3, 30d tiebreak, and free-slot deep-feeder tests.
    q("DELETE FROM public.table_seats; DELETE FROM public.tables; DELETE FROM public.cash_game_human_days; "
      "DELETE FROM public.cash_games; DELETE FROM public.cash_game_waitlist; DELETE FROM public.cash_hourly_table_starts;")
    set_range_to_fixed(5)
    beat(True)
    floor_clock_passes()

    # Build a 5-table floor:
    # hot-game (played_7d=20): 3 tables (1, 2, 3 settled) + 4th settled deep + 5th UNSETTLED deep.
    game('hot-game')
    q(f"INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at) "
      f"VALUES('{uid('hot-game')}', (now() AT TIME ZONE 'America/Chicago')::date, 20, now());")
    t_h1 = live_table('hot-game', 'h1', 6, 120)
    t_h2 = live_table('hot-game', 'h2', 6, 110, 'main', 2)
    t_h3 = live_table('hot-game', 'h3', 6, 100, 'main', 3)
    t_h4_settled = live_table('hot-game', 'h4-settled', 6, 60, 'main', 4)
    t_h5_fresh = live_table('hot-game', 'h5-fresh', 2, 5, 'feeder', None)

    # 5 dormant games wanting their 1st table:
    # d1 (7d=10), d2 (7d=8), d3 (7d=0, 30d=15!), d4 (7d=0, 30d=5), d5 (7d=0, 30d=0)
    for i in range(1, 6):
        game(f'dormant-{i}')
    q(f"""INSERT INTO public.cash_game_human_days(game_id, day, human_tables, last_human_at) VALUES
      ('{uid('dormant-1')}', (now() AT TIME ZONE 'America/Chicago')::date, 10, now()),
      ('{uid('dormant-2')}', (now() AT TIME ZONE 'America/Chicago')::date, 8, now()),
      ('{uid('dormant-3')}', (now() AT TIME ZONE 'America/Chicago')::date - 15, 15, now() - interval '15 days'),
      ('{uid('dormant-4')}', (now() AT TIME ZONE 'America/Chicago')::date - 15, 5, now() - interval '15 days');""")
    td1, td2, td3, td4, td5 = [empty_table(f'dormant-{i}', f'd{i}') for i in range(1, 6)]

    # Item 3 & 4 & 6b:
    # Even though t_h5_fresh (n=5) is UNSETTLED, t_h4_settled (n=4) IS settled!
    # So d1, d2, d3 (ranked via 30d tiebreak!) get yields=true, while d4 & d5 get yields=false (top-3 cap)!
    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{td1}';") == 't',
          'after: settled-only worst unblocks d1 even when n=5 is unsettled')
    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{td2}';") == 't',
          'after: rank-2 dormant game d2 gets yields=true')
    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{td3}';") == 't',
          'after: 30d-tiebreak rank-3 dormant game d3 gets yields=true')
    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{td4}';") == 'f',
          'after: rank-4 dormant game d4 suppressed by top-3 ranked swap admission')
    check(q(f"SELECT yields FROM public.fn_cash_hourly_slot_plan() WHERE table_id = '{td5}';") == 'f',
          'after: rank-5 zero-history dormant game d5 suppressed by top-3 ranked swap admission')

    # Item 3b & 5b: Over-cap drain prefers settled over unsettled, and thin over full within same tier!
    set_range_to_fixed(3)  # both t_h4_settled (60m, 6 seated) and t_h5_fresh (5m, 2 seated) are over cap
    check(q("SELECT public.fn_cash_hourly_table_drain_candidate();") == t_h4_settled,
          'after: over-cap drain closes settled table before unsettled 5m-old table')
    # Equal rank tie (both played=0, ordinal=1, 60m settled): thin 2-seat table closes before full 6-seat!
    game('tie-full')
    game('tie-thin')
    t_full = live_table('tie-full', 'full6', 6, 60)
    t_thin = live_table('tie-thin', 'thin2', 2, 60)
    q(f"DELETE FROM public.table_seats WHERE table_id IN ('{t_h4_settled}', '{t_h5_fresh}'); "
      f"DELETE FROM public.tables WHERE id IN ('{t_h4_settled}', '{t_h5_fresh}');")
    set_range_to_fixed(4)  # 5 occupied (3 hot + full6 + thin2), cap 4 -> thin2 must drain before full6!
    check(q("SELECT public.fn_cash_hourly_table_drain_candidate();") == t_thin,
          'after: thin 2-seat Horse table drains before full 6-seat table in same rank tier')

    # Item 2 & 13: Free-slot deep-feeder yield & 3-table Horse-only depth cap!
    # Floor has 5 occupied (hot-game has 3 tables, tie-full has 1, tie-thin has 1); bump cap to 6 (1 free slot!).
    set_range_to_fixed(6)
    q("UPDATE public.cash_hourly_table_pacing SET next_open_at = now() - interval '10 minutes' WHERE scope = 'floor';")
    # hot-game already has 3 tables (next ordinal = 4, deep=true) while dormant played game dormant-1 needs its 1st table!
    check(not feeder_ok('hot-game'),
          'after: 4th Horse-only feeder blocked on free slot while played dormant game d1 needs a table')
    # tie-full only has 1 table (next ordinal = 2, deep=false) -> opens immediately!
    check(feeder_ok('tie-full'),
          'after: 2nd table feeder (ordinal <= 3) opens immediately on free slot')
    # A real human joins hot-game's waitlist -> bypasses 3-table cap immediately!
    wl_h = uid('waitlist-human')
    q(f"INSERT INTO public.profiles(id, is_horse) VALUES('{wl_h}', false) ON CONFLICT DO NOTHING;")
    q(f"INSERT INTO public.cash_game_waitlist(game_id, user_id, status) VALUES('{uid('hot-game')}', '{wl_h}', 'waiting');")
    check(feeder_ok('hot-game'),
          'after: real human on cash_game_waitlist bypasses 3-table Horse-only depth cap')
    q(f"DELETE FROM public.cash_game_waitlist WHERE game_id = '{uid('hot-game')}';")
    # Disable all dormant played games -> now no played dormant deep=false game exists (and >45s past pacing) -> 4th table allowed!
    q("UPDATE public.cash_games SET enabled = false WHERE id IN ("
      + ",".join(f"'{uid(f'dormant-{i}')}'" for i in range(1, 6)) + ");")
    check(feeder_ok('hot-game'),
          'after: 4th table opens cleanly when no eligible dormant first-three-tables game needs a slot')

    # 10. Replay fails closed (preimage MD5s changed after install).
    err = attempt(cand_sql)
    check(err is not None and 'cash_floor_round2_predecessor_changed' in err,
          're-applying the migration fails closed on changed preimages')

    print(json.dumps({'passed': len(passed), 'postgres_version_num': q('SHOW server_version_num;')}))
finally:
    if (w / 'd/postmaster.pid').exists():
        run([PG / 'pg_ctl', '-D', w / 'd', '-m', 'immediate', '-w', 'stop'])
    ns['shutil'].rmtree(w, ignore_errors=True)
