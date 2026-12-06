#!/usr/bin/env python3
"""Prove the BBJ meter gives the same verdicts while reading only pools that moved.

Migration 20261205185931 gives the hourly audit a meter that skips a pool whose banks equal
its last reading, which no bbj leg touched since six hours before that reading,
which no bbj write failure followed, and whose reading is under a day old on the
current basis. This proof builds two identical native clusters' worth of state in
two databases, installs the byte-exact production predecessor
(fixtures/bbj-meter-reads-only-what-moved/fn_bbj_reconcile_all.live-20261205.sql)
in one and the migration in the other, with the production fn_bbj_reconcile
(fixtures/bbj-audit-reads/cumulative-function-after.sql) in both, then plays the
same history into both and compares, run by run:

  - every drift incident raised (pool, severity, amount) and kill-switch call;
  - alerts counted by the run;
  - each pool's latest cumulative residue;

and asserts the new meter writes a reading only for pools that moved, plus each
pool's daily full read. Scenarios: an idle pool, a legitimate leg with its bank
move, a bank moved twice without a leg (a leak), a leg without a bank move, a
leg that straddles a reading (created before it, committed after), a write
failure, and a reading older than a day.

No production connection. Usage: python3 -B scripts/ci/test-bbj-meter-reads-only-what-moved.py [--pg-bin DIR]
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
OLD = ROOT / 'scripts/ci/fixtures/bbj-meter-reads-only-what-moved/fn_bbj_reconcile_all.live-20261205.sql'
AUDIT = ROOT / 'scripts/ci/fixtures/bbj-meter-reads-only-what-moved/fn_rake_bbj_audit.live-20261205.sql'
RECONCILE = ROOT / 'scripts/ci/fixtures/bbj-audit-reads/cumulative-function-after.sql'
MIGRATION = ROOT / 'supabase/migrations/20261205185931_the_bbj_meter_reads_only_pools_that_moved.sql'

parser = argparse.ArgumentParser()
default_bin = os.environ.get('PG_BIN') or next(
    (str(p) for p in (Path('/usr/lib/postgresql/17/bin'), Path('/usr/lib/postgresql/18/bin'),
                      Path('/usr/lib/postgresql/16/bin')) if (p / 'postgres').exists()), '/usr/lib/postgresql/17/bin')
parser.add_argument('--pg-bin', default=default_bin)
args = parser.parse_args()
pg = Path(args.pg_bin)
cluster = Path(tempfile.mkdtemp(prefix='bbj-moved-', dir=os.environ.get('RUNNER_TEMP')))
sock = Path(tempfile.mkdtemp(prefix='bbj-moved-sock-'))
data = cluster / 'data'
env = {'PATH': str(pg) + ':/usr/bin:/bin', 'LANG': 'C', 'LC_ALL': 'C'}
started = False


def run(argv, sql=None):
    r = subprocess.run([str(v) for v in argv], input=sql, text=True, capture_output=True, env=env, timeout=120)
    if r.returncode:
        raise RuntimeError(r.stdout + r.stderr)
    return r.stdout.strip()


def q(db, sql):
    return run([pg / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock, '-U', 'fixture_admin', '-d', db], sql)


def uid(n):
    return '00000000-0000-0000-0000-' + str(n).zfill(12)


SCHEMA = r"""
CREATE ROLE postgres NOSUPERUSER LOGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
"""

DB_SCHEMA = r"""
CREATE SCHEMA auth;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.role',true),'')$$;
CREATE TABLE bbj_pools(id uuid PRIMARY KEY, union_id uuid, club_id uuid, status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(), main_balance numeric, backup_balance numeric, promo_balance numeric);
CREATE TABLE chip_ledger(id bigserial PRIMARY KEY, category text NOT NULL, amount numeric(15,2) NOT NULL,
  from_type text NOT NULL, to_type text NOT NULL, from_entity_id uuid, to_entity_id uuid,
  from_label text, to_label text, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX chip_ledger_bbj_to_pool_meter ON chip_ledger(to_entity_id, created_at)
  WHERE to_type = 'bbj_pool' AND (to_label LIKE 'bbj_pools.%' OR from_label LIKE 'bbj_pools.%');
CREATE INDEX chip_ledger_bbj_from_pool_meter ON chip_ledger(from_entity_id, created_at)
  WHERE from_type = 'bbj_pool' AND (to_label LIKE 'bbj_pools.%' OR from_label LIKE 'bbj_pools.%');
CREATE INDEX chip_ledger_bbj_incoming_banks_cover ON chip_ledger(to_entity_id, created_at) INCLUDE (to_label, amount)
  WHERE to_type = 'bbj_pool' AND to_label = ANY (ARRAY['bbj_pools.main_balance','bbj_pools.backup_balance','bbj_pools.promo_balance'])
    AND octet_length(to_label) <= 64;
CREATE TABLE ca_bbj_pool_snapshots(id bigserial PRIMARY KEY, pool_id uuid NOT NULL, taken_at timestamptz NOT NULL,
  is_baseline boolean NOT NULL DEFAULT false, prev_id bigint, main numeric NOT NULL, backup numeric NOT NULL, promo numeric NOT NULL,
  journal_main numeric NOT NULL DEFAULT 0, journal_backup numeric NOT NULL DEFAULT 0, journal_promo numeric NOT NULL DEFAULT 0,
  drops_since numeric NOT NULL DEFAULT 0, payouts_since numeric NOT NULL DEFAULT 0, sweeps_since numeric NOT NULL DEFAULT 0,
  funding_since numeric NOT NULL DEFAULT 0, moves_since numeric NOT NULL DEFAULT 0, write_failures integer NOT NULL DEFAULT 0,
  unexplained_main numeric NOT NULL DEFAULT 0, unexplained_backup numeric NOT NULL DEFAULT 0, unexplained_promo numeric NOT NULL DEFAULT 0,
  note text, basis_version text, UNIQUE(pool_id, taken_at));
CREATE INDEX ca_bbj_pool_snapshots_pool_idx ON ca_bbj_pool_snapshots(pool_id, taken_at DESC);
CREATE TABLE ca_ledger_write_failures(id bigserial PRIMARY KEY, occurred_at timestamptz NOT NULL, message text);
CREATE TABLE ca_detector_runs(id bigserial PRIMARY KEY, detector text, detail jsonb, ran_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE calls(id bigserial PRIMARY KEY, kind text, pool_id uuid, severity text, amount numeric);
CREATE FUNCTION fn_bbj_open_pool_baseline(p uuid) RETURNS ca_bbj_pool_snapshots LANGUAGE sql AS $$
  INSERT INTO ca_bbj_pool_snapshots(pool_id, taken_at, is_baseline, main, backup, promo)
  SELECT b.id, clock_timestamp(), true, COALESCE(b.main_balance,0), COALESCE(b.backup_balance,0), COALESCE(b.promo_balance,0)
    FROM bbj_pools b WHERE b.id = p RETURNING *$$;
CREATE FUNCTION fn_ca_kill_switch_trip(d text, a numeric, m text) RETURNS boolean LANGUAGE sql AS $$
  INSERT INTO calls(kind, amount) VALUES ('kill:' || d, round(a, 2)) RETURNING false$$;
CREATE FUNCTION fn_ca_raise_drift_incident(a text, b text, sev text, k text, amt numeric, e numeric, f numeric, g text, h text,
  pool uuid, i uuid, j uuid, l uuid, m uuid, n uuid, o text, p uuid[], r uuid[], s text, t boolean, u jsonb) RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO calls(kind, pool_id, severity, amount) VALUES ('incident', pool, sev, amt) RETURNING NULL::uuid$$;
CREATE TABLE financial_alerts(id bigserial PRIMARY KEY, severity text, source text, message text, context jsonb,
  resolved boolean, resolved_at timestamptz, resolution text, created_at timestamptz DEFAULT now());
CREATE FUNCTION fn_rake_bbj_invariants(p integer) RETURNS TABLE(check_name text, violations bigint, detail jsonb)
  LANGUAGE sql AS $$SELECT 'I1_none'::text, 0::bigint, '[]'::jsonb$$;
GRANT USAGE ON SCHEMA auth TO postgres, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO postgres;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO postgres;
"""


def install(db, meter_sql):
    q(db, DB_SCHEMA)
    q(db, RECONCILE.read_text())
    q(db, meter_sql)


def migration_function():
    s = MIGRATION.read_text()
    # The migration is one transaction holding the definition and its grants.
    assert s.count('BEGIN;') == 1 and s.rstrip().endswith('COMMIT;'), 'one migration, one transaction'
    assert "GRANT EXECUTE ON FUNCTION public.fn_bbj_meter_read_moved_pools() TO service_role;" in s
    assert "GRANT EXECUTE ON FUNCTION public.fn_rake_bbj_audit(integer) TO service_role;" in s
    return s


POOLS = range(1, 9)


def seed(db):
    for n in POOLS:
        q(db, f"INSERT INTO bbj_pools(id, union_id, club_id, created_at, main_balance, backup_balance, promo_balance) "
              f"VALUES ('{uid(n)}', '{uid(900)}', '{uid(800 + n)}', '2020-01-01Z'::timestamptz + interval '{n} seconds', 100, 50, 0)")


def age(db, interval):
    q(db, f"UPDATE ca_bbj_pool_snapshots SET taken_at = taken_at - interval '{interval}';"
          f"UPDATE chip_ledger SET created_at = created_at - interval '{interval}';"
          f"UPDATE ca_ledger_write_failures SET occurred_at = occurred_at - interval '{interval}';")


def leg(db, pool, amount, created="clock_timestamp()", bank=True):
    q(db, f"INSERT INTO chip_ledger(category, amount, from_type, to_type, to_entity_id, to_label, created_at) "
          f"VALUES ('bbj_contribution', {amount}, 'table_stack', 'bbj_pool', '{uid(pool)}', 'bbj_pools.main_balance', {created})")
    if bank:
        q(db, f"UPDATE bbj_pools SET main_balance = main_balance + {amount} WHERE id = '{uid(pool)}'")


METER = {'old': 'public.fn_bbj_reconcile_all()', 'new': 'public.fn_bbj_meter_read_moved_pools()'}


def meter(db, via_audit=False):
    call = "(public.fn_rake_bbj_audit(2))->'meter'" if via_audit else METER[db]
    out = json.loads(q(db, "SET request.jwt.claim.role = 'service_role'; SELECT " + call))
    calls = q(db, "SELECT COALESCE(json_agg(json_build_array(kind, pool_id, severity, amount) ORDER BY kind, pool_id::text, amount), '[]') "
                  "FROM calls WHERE id > COALESCE((SELECT max(id) FROM calls WHERE kind = 'mark'), 0)")
    q(db, "INSERT INTO calls(kind) VALUES ('mark')")
    residue = json.loads(q(db, "SELECT json_object_agg(pool_id, r) FROM (SELECT DISTINCT ON (pool_id) pool_id, "
                               "unexplained_main + unexplained_backup + unexplained_promo AS r FROM ca_bbj_pool_snapshots "
                               "ORDER BY pool_id, taken_at DESC) x"))
    read = sorted(int(p['pool_id'][-12:]) for p in out['pools'])
    return {'alerts': out['alerts'], 'calls': json.loads(calls), 'residue': residue}, read, out.get('unchanged')


try:
    run([pg / 'initdb', '-D', data, '-U', 'fixture_admin', '--auth-local=trust', '--auth-host=reject', '--no-locale', '-E', 'UTF8'])
    with (data / 'postgresql.conf').open('a') as f:
        f.write(f"\nlisten_addresses=''\nunix_socket_directories='{sock}'\nfsync=off\n")
    run([pg / 'pg_ctl', '-D', data, '-l', cluster / 'server.log', '-w', 'start'])
    started = True
    q('postgres', SCHEMA)
    for db in ('old', 'new'):
        q('postgres', f'CREATE DATABASE {db}')
    install('old', OLD.read_text() + AUDIT.read_text())
    install('new', OLD.read_text() + migration_function())
    # The migration leaves fn_bbj_reconcile_all byte-identical and points the audit at the new meter.
    assert q('new', "SELECT md5(prosrc) FROM pg_proc WHERE proname = 'fn_bbj_reconcile_all'") == 'e825f385f66b9916a437d811d08797c1'
    assert q('old', "SELECT md5(prosrc) FROM pg_proc WHERE proname = 'fn_rake_bbj_audit'") == '1fb4755f63fe3a23c00d4267b26ef72d'
    assert 'fn_bbj_meter_read_moved_pools()' in q('new', "SELECT prosrc FROM pg_proc WHERE proname = 'fn_rake_bbj_audit'")
    for db in ('old', 'new'):
        seed(db)
    results = []

    def both(label, step, expect_read=None):
        # The old hourly audit called fn_bbj_reconcile_all; the migrated audit
        # calls the new meter. Odd steps go through fn_rake_bbj_audit itself.
        o, oread, _ = meter('old', via_audit=step % 2 == 1)
        n, nread, unchanged = meter('new', via_audit=step % 2 == 1)
        assert o == n, f'{label}: verdicts differ\nold={o}\nnew={n}'
        assert oread == list(POOLS), f'{label}: the predecessor reads every pool, read {oread}'
        if expect_read is not None:
            assert nread == expect_read, f'{label}: expected the new meter to read {expect_read}, read {nread}'
            assert unchanged == len(POOLS) - len(expect_read), f'{label}: unchanged {unchanged}'
        results.append({'step': label, 'old_read': len(oread), 'new_read': nread, 'alerts': o['alerts'],
                        'incidents': [c for c in o['calls'] if c[0] == 'incident']})
        print(f'{label}: alerts={o["alerts"]} new meter read pools {nread}')

    # Run 1: every pool's first reading after its opening balance is always taken.
    both('first reading after the opening balance', 1, list(POOLS))
    for db in ('old', 'new'):
        age(db, '7 hours')
        leg(db, 2, 4)                       # P2: a legitimate drop with its bank move
        q(db, f"UPDATE bbj_pools SET main_balance = main_balance + 5 WHERE id = '{uid(3)}'")  # P3: bank without a leg
        leg(db, 4, 7, bank=False)           # P4: a leg without its bank move
    both('a drop, a leak and a leg without a bank', 2, [2, 3, 4])
    for db in ('old', 'new'):
        age(db, '1 hour')
        q(db, f"UPDATE bbj_pools SET main_balance = main_balance + 5 WHERE id = '{uid(3)}'")  # the leak grows
        # The last hourly reading was an hour ago. P5: a leg whose transaction
        # began 30 minutes before that reading and committed after it. P8: the
        # same straddle five hours wide. Same wall-clock instants in both.
        for pool, back in ((5, '90 minutes'), (8, '6 hours')):
            leg(db, pool, 3, created="clock_timestamp() - interval '%s'" % back, bank=False)
    # P2 and P4 still have legs inside the six-hour margin, so they are read again.
    both('the leak grows; two legs straddle the last reading', 3, [2, 3, 4, 5, 8])
    for db in ('old', 'new'):
        age(db, '7 hours')
        q(db, "INSERT INTO ca_ledger_write_failures(occurred_at, message) VALUES (clock_timestamp(), 'insert into bbj_pools.main_balance failed')")
    both('a bbj write failure reads and raises every pool', 4, list(POOLS))
    for db in ('old', 'new'):
        age(db, '1 hour')
    both('quiet hour: nothing moved', 5, [])
    for db in ('old', 'new'):
        age(db, '25 hours')
    both('a reading older than a day is taken again', 6, list(POOLS))
    for db in ('old', 'new'):
        age(db, '1 hour')
        q(db, f"UPDATE bbj_pools SET promo_balance = promo_balance + 1 WHERE id = '{uid(7)}'")  # P7: a promo bank moves alone
    both('one bank moves alone', 7, [7])
    rows = {db: int(q(db, 'SELECT count(*) FROM ca_bbj_pool_snapshots WHERE NOT is_baseline')) for db in ('old', 'new')}
    assert rows['new'] < rows['old'], rows
    print(json.dumps({'snapshot_rows_written': rows, 'steps': results}, indent=1, default=str))
    print('PASS: same incidents, kill-switch calls, alerts and residues; the new meter reads only what moved')
finally:
    if started:
        subprocess.run([str(pg / 'pg_ctl'), '-D', str(data), '-m', 'immediate', 'stop'], env=env, capture_output=True)
    shutil.rmtree(cluster, ignore_errors=True)
    shutil.rmtree(sock, ignore_errors=True)
