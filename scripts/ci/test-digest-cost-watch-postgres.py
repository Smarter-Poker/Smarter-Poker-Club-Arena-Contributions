#!/usr/bin/env python3
"""Native proof of the daily digest's cost watch in a private PostgreSQL cluster.

Loads the two production preimages (fn_sp_daily_metrics_snapshot and
fn_sp_daily_digest, from the 2026-12-03 bootstrap dump, whose md5s are the ones
production holds), applies the migration verbatim and proves:
  * both md5 preimage pins match and a replay refuses (fail closed);
  * the nightly snapshot stores the cost figures, takes the log position once
    and only for the day that just ended, and survives a failing cost read;
  * the figures equal a hand count over a fixture built by hand;
  * the digest block names the largest change for the worse above 15%, says
    "not recorded" instead of inventing a number, and never divides by zero.

Usage: PG_BIN=/usr/lib/postgresql/17/bin python3 -B scripts/ci/test-digest-cost-watch-postgres.py
(run it as a non-root user; any PostgreSQL 16 or 17 works).
"""
import json
import os
import shlex
import socket
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(os.environ.get('CA_ROOT') or Path(__file__).resolve().parents[2])
MIGRATIONS = ROOT / 'supabase/migrations'
pg_bin = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
if not (pg_bin / 'initdb').exists():
    pg_bin = Path('/usr/lib/postgresql/16/bin')


def run(args, **kwargs):
    try:
        return subprocess.run([str(a) for a in args], check=True, text=True,
                              capture_output=True, timeout=120, **kwargs).stdout
    except subprocess.CalledProcessError as error:
        print(error.stderr, flush=True)
        raise


patch = list(MIGRATIONS.glob('*_the_daily_digest_carries_a_cost_watch.sql'))
assert len(patch) == 1, patch
dump = (ROOT / 'supabase/bootstrap/pokeriq-20261203.sql').read_text()


def preimage(signature, name):
    start = dump.index('CREATE FUNCTION public.' + signature)
    return dump[start:dump.index('\nALTER FUNCTION public.' + name, start)]


with tempfile.TemporaryDirectory(prefix='cost-watch-', dir=os.environ.get('TMPDIR')) as scratch:
    scratch = Path(scratch)
    data = scratch / 'pg'
    run([pg_bin / 'initdb', '-D', data, '-A', 'trust', '-U', 'postgres', '--no-locale'])
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    options = shlex.join(['-F', '-h', '127.0.0.1', '-p', str(port), '-c', 'unix_socket_directories=',
                          '-c', 'timezone=UTC'])
    started = False

    def sql(statement, expect_error=None):
        args = [pg_bin / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
                '-p', str(port), '-U', 'postgres', '-d', 'postgres']
        if expect_error is None:
            return run(args, input=statement).strip()
        done = subprocess.run([str(a) for a in args], input=statement, text=True, capture_output=True, timeout=120)
        assert done.returncode != 0 and expect_error in done.stderr, (expect_error, done.stderr)
        return done.stderr

    try:
        run([pg_bin / 'pg_ctl', '-D', data, '-l', scratch / 'pg.log', '-o', options, '-w', 'start'])
        started = True
        results = []
        sql('''CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        CREATE TABLE public.sp_daily_metrics(day date PRIMARY KEY, metrics jsonb, attention jsonb,
          computed_at timestamptz, compute_ms integer);
        CREATE TABLE public.sp_daily_digest_runs(day date PRIMARY KEY, status text, sent_at timestamptz);
        CREATE TABLE public.hand_history(id bigserial PRIMARY KEY, table_id uuid, tournament_id uuid,
          created_at timestamptz, has_human boolean);
        CREATE TABLE public.tournaments(id uuid PRIMARY KEY, start_time timestamptz, status text,
          satellite_target_id uuid);
        -- The live rule as it stands on 2026-12-07: 2 tables 04:00-08:59 Chicago, 4 otherwise (86 a day).
        CREATE FUNCTION public.fn_cash_hourly_table_range(p_at timestamptz DEFAULT clock_timestamp())
          RETURNS TABLE(local_hour integer, target_min integer, table_cap integer) LANGUAGE sql STABLE AS $$
          SELECT h, 1, CASE WHEN h BETWEEN 4 AND 8 THEN 2 ELSE 4 END
            FROM (SELECT extract(hour FROM p_at AT TIME ZONE 'America/Chicago')::integer h) x $$;
        CREATE FUNCTION public.fn_sp_daily_metrics_compute(p_day date) RETURNS jsonb LANGUAGE sql AS $$
          SELECT jsonb_build_object('play', jsonb_build_object(
              'hands', (SELECT count(*) FROM public.hand_history h
                         WHERE h.created_at >= (p_day::timestamp AT TIME ZONE 'America/Chicago')
                           AND h.created_at < ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago')),
              'hands_with_human', (SELECT count(*) FROM public.hand_history h
                         WHERE h.has_human AND h.created_at >= (p_day::timestamp AT TIME ZONE 'America/Chicago')
                           AND h.created_at < ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago')),
              'hands_cash', (SELECT count(*) FROM public.hand_history h
                         WHERE h.tournament_id IS NULL AND h.created_at >= (p_day::timestamp AT TIME ZONE 'America/Chicago')
                           AND h.created_at < ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago')),
              'hands_tournament', (SELECT count(*) FROM public.hand_history h
                         WHERE h.tournament_id IS NOT NULL AND h.created_at >= (p_day::timestamp AT TIME ZONE 'America/Chicago')
                           AND h.created_at < ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago'))),
            'capacity', jsonb_build_object('db_size_gb', 2030.1)) $$;
        CREATE FUNCTION public.fn_sp_digest_attention(date, jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
        CREATE FUNCTION public.fn_sp_dispatch_attention(date, jsonb) RETURNS jsonb LANGUAGE sql AS $$ SELECT $2 $$;''')
        sql(preimage('fn_sp_daily_metrics_snapshot(p_day date DEFAULT NULL::date)', 'fn_sp_daily_metrics_snapshot'))
        sql(preimage('fn_sp_daily_digest(p_day date DEFAULT NULL::date, p_dispatch boolean DEFAULT true)', 'fn_sp_daily_digest'))
        assert sql("SELECT md5(pg_get_functiondef('public.fn_sp_daily_metrics_snapshot(date)'::regprocedure))") == 'c09e40be306548176f84cfae3571ff9b'
        assert sql("SELECT md5(pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure))") == '393b94d1910abc1622fbfabc01afd3f4'
        results.append('both preimages equal the md5 production holds')

        # Fixture: yesterday in Chicago, hand counted here so the function has something to equal.
        y = sql("SELECT (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1")
        cash_a, cash_b = '11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'
        sat_empty, sat_person, sat_cancelled, mtt = (f'{n}{n}{n}{n}{n}{n}{n}{n}-0000-4000-8000-000000000000' for n in '3456')
        sql(f'''
        -- Cash table A: nobody, hands in 3 separate five-minute buckets (01:00, 01:05, 01:10) = 0.25 table hours.
        INSERT INTO hand_history(table_id, created_at, has_human)
          SELECT '{cash_a}', ('{y} 01:00:30'::timestamp AT TIME ZONE 'America/Chicago') + (n * interval '5 minutes'), false
            FROM generate_series(0, 2) n;
        -- Two more hands inside the first bucket do not add table time.
        INSERT INTO hand_history(table_id, created_at, has_human)
          SELECT '{cash_a}', ('{y} 01:01:30'::timestamp AT TIME ZONE 'America/Chicago') + (n * interval '1 minute'), false
            FROM generate_series(0, 1) n;
        -- Cash table B: a person in the 02:00 bucket, nobody in the 02:05 bucket.
        INSERT INTO hand_history(table_id, created_at, has_human) VALUES
          ('{cash_b}', '{y} 02:00:10'::timestamp AT TIME ZONE 'America/Chicago', true),
          ('{cash_b}', '{y} 02:01:10'::timestamp AT TIME ZONE 'America/Chicago', false),
          ('{cash_b}', '{y} 02:06:10'::timestamp AT TIME ZONE 'America/Chicago', false);
        INSERT INTO tournaments VALUES
          ('{sat_empty}', '{y} 09:45:00'::timestamp AT TIME ZONE 'America/Chicago', 'COMPLETED', gen_random_uuid()),
          ('{sat_person}', '{y} 10:45:00'::timestamp AT TIME ZONE 'America/Chicago', 'COMPLETED', gen_random_uuid()),
          ('{sat_cancelled}', '{y} 11:45:00'::timestamp AT TIME ZONE 'America/Chicago', 'CANCELLED', gen_random_uuid()),
          ('{mtt}', '{y} 12:00:00'::timestamp AT TIME ZONE 'America/Chicago', 'COMPLETED', NULL);
        -- A satellite nobody entered dealt 7 hands; one with a person dealt 4; an ordinary event dealt 9.
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human)
          SELECT gen_random_uuid(), '{sat_empty}', ('{y} 09:46:00'::timestamp AT TIME ZONE 'America/Chicago') + (n * interval '1 minute'), false FROM generate_series(1, 7) n;
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human)
          SELECT gen_random_uuid(), '{sat_person}', ('{y} 10:46:00'::timestamp AT TIME ZONE 'America/Chicago') + (n * interval '1 minute'), n = 2 FROM generate_series(1, 4) n;
        INSERT INTO hand_history(table_id, tournament_id, created_at, has_human)
          SELECT gen_random_uuid(), '{mtt}', ('{y} 12:01:00'::timestamp AT TIME ZONE 'America/Chicago') + (n * interval '1 minute'), false FROM generate_series(1, 9) n;
        -- Stored rows for the comparisons: the day before, and the same weekday last week.
        INSERT INTO sp_daily_metrics(day, metrics) VALUES
          ('{y}'::date - 1, '{{"play":{{"hands":20,"hands_with_human":4,"hands_cash":6,"hands_tournament":14}},"capacity":{{"db_size_gb":2035.7}},"cost":{{"satellites_dealt_no_person":0,"satellite_hands_no_person":0,"cash_table_hours":0.5,"cash_table_hours_no_person":0.3,"cash_table_hours_limit_no_person":86,"wal_lsn":"1C00/00000000"}}}}'),
          ('{y}'::date - 7, '{{"play":{{"hands":40,"hands_with_human":3,"hands_cash":30,"hands_tournament":10}},"capacity":{{"db_size_gb":2001.8}}}}');''')

        sql(patch[0].read_text())
        results.append('the migration installs once with both pins matching, and its own probe passes')
        sql(patch[0].read_text(), expect_error='COST_WATCH_SNAPSHOT_PREIMAGE_DRIFT')
        assert sql("SELECT count(*) FROM regexp_matches(pg_get_functiondef('public.fn_sp_daily_metrics_snapshot(date)'::regprocedure), 'fn_sp_digest_cost_snapshot', 'g')") == '1'
        assert sql("SELECT count(*) FROM regexp_matches(pg_get_functiondef('public.fn_sp_daily_digest(date,boolean)'::regprocedure), 'fn_sp_digest_cost_watch', 'g')") == '1'
        results.append('a replay refuses on the preimage pin and changes nothing')
        for fn in ['fn_sp_digest_cost_day', 'fn_sp_digest_cost_snapshot', 'fn_sp_digest_cost_watch']:
            assert sql(f"SELECT has_function_privilege('anon','public.{fn}(date)','execute')::text||has_function_privilege('authenticated','public.{fn}(date)','execute')::text||has_function_privilege('service_role','public.{fn}(date)','execute')::text") == 'falsefalsetrue', fn
        results.append('only the service role may call the three new functions')

        cost = json.loads(sql(f"SELECT public.fn_sp_digest_cost_day('{y}')"))
        assert cost['satellites_scheduled'] == 3 and cost['satellites_cancelled'] == 1, cost
        assert cost['satellites_dealt_no_person'] == 1 and cost['satellite_hands_no_person'] == 7, cost
        # Buckets: A 3, B 2 = 5 five-minute buckets = 0.4 table hours; without a person A 3 + B 1 = 4 = 0.3.
        assert cost['cash_table_hours'] == 0.4 and cost['cash_table_hours_no_person'] == 0.3, cost
        assert cost['cash_table_hours_limit_no_person'] == 86, cost
        results.append('satellites, cash table hours and the designed limit equal the hand count of the fixture')

        sql('SELECT public.fn_sp_daily_metrics_snapshot();')
        row = json.loads(sql(f"SELECT metrics FROM sp_daily_metrics WHERE day='{y}'"))
        assert row['play']['hands'] == 28 and row['play']['hands_with_human'] == 2, row['play']
        assert row['cost']['satellites_dealt_no_person'] == 1 and 'wal_lsn' in row['cost'], row['cost']
        first_lsn = row['cost']['wal_lsn']
        sql("CREATE TABLE wal_noise AS SELECT generate_series(1, 20000) n; SELECT public.fn_sp_daily_metrics_snapshot();")
        assert json.loads(sql(f"SELECT metrics FROM sp_daily_metrics WHERE day='{y}'"))['cost']['wal_lsn'] == first_lsn
        results.append('the nightly job stores the cost figures and keeps the first log position on a recompute')
        sql(f"SELECT public.fn_sp_daily_metrics_snapshot('{y}'::date - 3);")
        older = json.loads(sql(f"SELECT metrics FROM sp_daily_metrics WHERE day='{y}'::date - 3"))
        assert 'wal_lsn' not in older['cost'] and older['cost']['cash_table_hours'] == 0, older['cost']
        results.append('a recomputed older day gets no log position (a position is only true for the day that just ended)')

        watch = json.loads(sql(f"SELECT public.fn_sp_digest_cost_watch('{y}')"))
        rows = {r['label']: r for r in watch['rows']}
        assert [r['label'] for r in watch['rows']] == [
            'Total Hands', 'Hands With A Person', 'Hands With No Person', 'Cash Hands', 'Tournament Hands',
            'Satellites Dealt With No Person', 'Cash Table Hours Run', 'Cash Table Hours With No Person',
            'Database Size', 'Database Change Log Written', 'Largest Change For The Worse'], watch
        assert rows['Total Hands']['value'] == '28', rows['Total Hands']
        assert rows['Total Hands']['note'] == 'day before 20 (up 40%); same day last week 40 (down 30%)', rows['Total Hands']
        assert rows['Total Hands']['worse'] is True
        assert rows['Hands With A Person']['value'] == '2' and rows['Hands With A Person']['worse'] is True
        assert rows['Hands With A Person']['note'] == 'day before 4 (down 50%); same day last week 3 (down 33%)'
        assert rows['Hands With No Person']['value'] == '26'
        assert rows['Hands With No Person']['note'].startswith('92.9% of all hands; day before 16 (up 63%); same day last week 37 (down 30%)')
        assert rows['Cash Hands']['worse'] is False and rows['Tournament Hands']['worse'] is False
        assert rows['Satellites Dealt With No Person']['value'] == '1'
        assert rows['Satellites Dealt With No Person']['note'] == 'should be 0; they dealt 7 hands; day before 0 (up from none); same day last week not recorded'
        assert rows['Satellites Dealt With No Person']['worse'] is True
        assert rows['Cash Table Hours Run']['value'] == '0.4'
        assert rows['Cash Table Hours With No Person']['note'] == 'designed limit 86 table hours; day before 0.3 (no change); same day last week not recorded'
        assert rows['Database Size']['value'] == '2,030.1 GB'
        assert rows['Database Size']['note'] == 'day before 2,035.7 GB (down 5.6 GB); same day last week 2,001.8 GB (up 28.3 GB)'
        assert rows['Database Size']['worse'] is False
        log = rows['Database Change Log Written']
        assert log['value'].endswith(' GB') and 'day before not recorded' in log['note'], log
        assert watch['regression'] == rows['Largest Change For The Worse']['note']
        assert watch['regression'] == 'Satellites Dealt With No Person rose from none to 1 against the day before (1 against 0)', watch['regression']
        results.append('the digest block prints each figure beside its two comparisons and names the largest change for the worse')

        calm = f"UPDATE sp_daily_metrics SET metrics = (SELECT metrics FROM sp_daily_metrics WHERE day='{y}') WHERE day IN ('{y}'::date - 1, '{y}'::date - 7);"
        sql(calm)
        watch = json.loads(sql(f"SELECT public.fn_sp_digest_cost_watch('{y}')"))
        assert watch['regression'] is None and watch['rows'][-1]['value'] == 'None Over 15%', watch['rows'][-1]
        assert not any(r['worse'] for r in watch['rows']), watch
        results.append('a day equal to both comparison days names no change for the worse')

        missing = json.loads(sql(f"SELECT public.fn_sp_digest_cost_watch('{y}'::date - 40)"))
        assert missing['recorded'] is False and missing['rows'] == [], missing
        sql(f"INSERT INTO sp_daily_metrics(day, metrics) VALUES ('{y}'::date - 20, '{{\"play\":{{\"hands\":0,\"hands_with_human\":0}}}}');")
        bare = json.loads(sql(f"SELECT public.fn_sp_digest_cost_watch('{y}'::date - 20)"))
        bare_rows = {r['label']: r for r in bare['rows']}
        assert bare_rows['Satellites Dealt With No Person']['value'] == 'Not Recorded Yet', bare_rows
        assert bare_rows['Total Hands']['value'] == '0' and bare['cost_recorded'] is False, bare
        results.append('a day with no stored figures says so; nothing is invented and nothing divides by zero')

        sql('ALTER TABLE public.tournaments RENAME TO tournaments_gone;')
        broken = json.loads(sql(f"SELECT public.fn_sp_digest_cost_snapshot('{y}')"))
        assert 'unavailable' in broken and 'tournaments' in broken['unavailable'], broken
        sql('SELECT public.fn_sp_daily_metrics_snapshot();')
        row = json.loads(sql(f"SELECT metrics FROM sp_daily_metrics WHERE day='{y}'"))
        assert row['play']['hands'] == 28 and 'unavailable' in row['cost'], row
        degraded = json.loads(sql(f"SELECT public.fn_sp_digest_cost_watch('{y}')"))
        assert degraded['cost_recorded'] is False and degraded['unavailable'], degraded
        assert {r['label']: r for r in degraded['rows']}['Total Hands']['value'] == '28'
        results.append('a failing cost read is stored as unavailable; the nightly row and the rest of the block are unaffected')

        print(json.dumps({'status': 'passed', 'checks': results, 'check_count': len(results),
                          'postgres': run([pg_bin / 'postgres', '--version']).strip()}))
    finally:
        if started:
            run([pg_bin / 'pg_ctl', '-D', data, '-m', 'immediate', '-w', 'stop'])
