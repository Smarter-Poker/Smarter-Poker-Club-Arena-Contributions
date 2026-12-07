#!/usr/bin/env python3
"""Native proof that fn_sp_digest_cost_day's cheaper body answers exactly as before.

Installs the 20261207170249 body of public.fn_sp_digest_cost_day (whose md5 is
the one production holds), builds a fixture over three Chicago days (cash
tables with and without a person, buckets shared by several hands, satellites
empty / with a person / cancelled / ending after midnight, an ordinary MTT,
hands of the days either side), records the old answers, applies
20261207192307 verbatim and proves:
  * the preimage pin matches before and a replay refuses (fail closed);
  * every key of every day is identical to the old body's answer;
  * the hand-counted fixture figures hold;
  * only the service role may call it.

Usage: PG_BIN=/usr/lib/postgresql/16/bin python3 -B scripts/ci/test-cost-watch-day-reads-only-postgres.py
(run it as a non-root user; PostgreSQL 16 or 17).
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


(old_file,) = MIGRATIONS.glob('20261207170249_the_daily_digest_carries_a_cost_watch.sql')
(new_file,) = MIGRATIONS.glob('*_the_cost_watch_day_reads_only_what_it_needs.sql')
old_text = old_file.read_text()
start = old_text.index('CREATE OR REPLACE FUNCTION public.fn_sp_digest_cost_day(p_day date)')
old_body = old_text[start:old_text.index('$function$;', start) + len('$function$;')]

with tempfile.TemporaryDirectory(prefix='cost-day-', dir=os.environ.get('TMPDIR')) as scratch:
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
        CREATE TABLE public.tables(id uuid PRIMARY KEY, tournament_id uuid);
        CREATE TABLE public.hand_history(id bigserial PRIMARY KEY, table_id uuid, tournament_id uuid,
          hand_number bigint, created_at timestamptz, has_human boolean);
        CREATE INDEX idx_hand_history_time_identity ON public.hand_history (created_at) INCLUDE (id, table_id, hand_number);
        CREATE INDEX idx_hand_history_human_created ON public.hand_history (created_at) WHERE has_human;
        CREATE INDEX idx_hand_history_tournament_created ON public.hand_history (tournament_id, created_at DESC)
          WHERE tournament_id IS NOT NULL;
        CREATE TABLE public.tournaments(id uuid PRIMARY KEY, start_time timestamptz, status text,
          satellite_target_id uuid);
        CREATE FUNCTION public.fn_cash_hourly_table_range(p_at timestamptz DEFAULT clock_timestamp())
          RETURNS TABLE(local_hour integer, target_min integer, table_cap integer) LANGUAGE sql STABLE AS $$
          SELECT h, 1, CASE WHEN h BETWEEN 4 AND 8 THEN 2 ELSE 4 END
            FROM (SELECT extract(hour FROM p_at AT TIME ZONE 'America/Chicago')::integer h) x $$;''')
        sql(old_body)
        assert sql("SELECT md5(pg_get_functiondef('public.fn_sp_digest_cost_day(date)'::regprocedure))") == 'bca3e6bc687fb1d022779b198302ce6a'
        results.append('the 20261207170249 body equals the md5 production holds')

        y = sql("SELECT (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - 1")
        days = [sql(f"SELECT '{y}'::date - {n}") for n in (2, 1, 0)]
        for i, d in enumerate(days):
            sql(f'''
            -- Six cash tables, hands every 1-4 minutes over the day, a person on some.
            INSERT INTO tables SELECT md5('cash{i}-' || t)::uuid, NULL FROM generate_series(1, 6) t;
            INSERT INTO hand_history(table_id, created_at, has_human)
              SELECT md5('cash{i}-' || t)::uuid,
                     ('{d} 00:00:00'::timestamp AT TIME ZONE 'America/Chicago') + (n * interval '1 minute') * (1 + (t % 4)),
                     (t = 2 AND n % 7 = 0) OR (t = 5 AND n BETWEEN 100 AND 130)
                FROM generate_series(1, 6) t, generate_series(0, 300) n;
            -- Satellites: empty, with a person, cancelled, one ending after midnight; an ordinary MTT.
            INSERT INTO tournaments VALUES
              (md5('se{i}')::uuid, '{d} 09:45'::timestamp AT TIME ZONE 'America/Chicago', 'COMPLETED', gen_random_uuid()),
              (md5('sp{i}')::uuid, '{d} 10:45'::timestamp AT TIME ZONE 'America/Chicago', 'COMPLETED', gen_random_uuid()),
              (md5('sc{i}')::uuid, '{d} 11:45'::timestamp AT TIME ZONE 'America/Chicago', 'CANCELLED', gen_random_uuid()),
              (md5('sl{i}')::uuid, '{d} 23:30'::timestamp AT TIME ZONE 'America/Chicago', 'COMPLETED', gen_random_uuid()),
              (md5('mt{i}')::uuid, '{d} 12:00'::timestamp AT TIME ZONE 'America/Chicago', 'COMPLETED', NULL);
            INSERT INTO tables VALUES (md5('tse{i}')::uuid, md5('se{i}')::uuid), (md5('tsp{i}')::uuid, md5('sp{i}')::uuid),
              (md5('tsl{i}')::uuid, md5('sl{i}')::uuid), (md5('tmt{i}')::uuid, md5('mt{i}')::uuid);
            INSERT INTO hand_history(table_id, tournament_id, created_at, has_human)
              SELECT md5('tse{i}')::uuid, md5('se{i}')::uuid, ('{d} 09:46'::timestamp AT TIME ZONE 'America/Chicago') + n * interval '1 minute', false FROM generate_series(1, 7) n;
            INSERT INTO hand_history(table_id, tournament_id, created_at, has_human)
              SELECT md5('tsp{i}')::uuid, md5('sp{i}')::uuid, ('{d} 10:46'::timestamp AT TIME ZONE 'America/Chicago') + n * interval '1 minute', n = 2 FROM generate_series(1, 4) n;
            INSERT INTO hand_history(table_id, tournament_id, created_at, has_human)
              SELECT md5('tsl{i}')::uuid, md5('sl{i}')::uuid, ('{d} 23:31'::timestamp AT TIME ZONE 'America/Chicago') + n * interval '3 minutes', false FROM generate_series(1, 20) n;
            INSERT INTO hand_history(table_id, tournament_id, created_at, has_human)
              SELECT md5('tmt{i}')::uuid, md5('mt{i}')::uuid, ('{d} 12:01'::timestamp AT TIME ZONE 'America/Chicago') + n * interval '1 minute', n % 3 = 0 FROM generate_series(1, 9) n;''')
        sql('ANALYZE')
        old = {d: json.loads(sql(f"SELECT public.fn_sp_digest_cost_day('{d}')")) for d in days}

        sql(new_file.read_text())
        results.append('the migration installs once with its pin matching, and its own probe passes')
        sql(new_file.read_text(), expect_error='COST_DAY_PREIMAGE_DRIFT')
        results.append('a replay refuses on the preimage pin')

        for d in days:
            new = json.loads(sql(f"SELECT public.fn_sp_digest_cost_day('{d}')"))
            assert new == old[d], (d, old[d], new)
        results.append('every key of every fixture day equals the old body exactly')

        c = old[days[-1]]
        assert c['satellites_scheduled'] == 4 and c['satellites_cancelled'] == 1, c
        # Empty (7 hands) and late (20 hands, past midnight) were dealt with nobody.
        assert c['satellites_dealt_no_person'] == 2 and c['satellite_hands_no_person'] == 27, c
        assert c['cash_table_hours'] > c['cash_table_hours_no_person'] > 0, c
        assert c['cash_table_hours_limit_no_person'] == 86, c
        results.append('the hand-counted fixture figures hold')

        assert sql("SELECT has_function_privilege('anon','public.fn_sp_digest_cost_day(date)','execute')::text||has_function_privilege('authenticated','public.fn_sp_digest_cost_day(date)','execute')::text||has_function_privilege('service_role','public.fn_sp_digest_cost_day(date)','execute')::text") == 'falsefalsetrue'
        results.append('only the service role may call it')

        print(json.dumps({'status': 'passed', 'checks': results, 'check_count': len(results),
                          'postgres': run([pg_bin / 'postgres', '--version']).strip()}))
    finally:
        if started:
            run([pg_bin / 'pg_ctl', '-D', data, '-m', 'immediate', '-w', 'stop'])
