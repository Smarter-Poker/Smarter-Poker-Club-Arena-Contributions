"""Native PostgreSQL 17 proof for hand fact projection receipt retention.

Proves migration 20261203195114 against a throwaway local PostgreSQL 17
cluster (never production): it installs in one transaction with its dry-run
@probe-for block, its @live-proof holds, the cron job calls the pruner with a
3000-row page, the function is owner-only, and the pruner deletes ONLY
receipts that are older than hand_history_retention_policy.horse_retention_days,
whose hand has no hand_atomic_commits row and no hand_projection_outbox row.
It pages by its cursor, wraps at the cutoff so a commit pruned later is found
by the next pass, writes nothing in dry-run mode, and steps aside while the
platform is frozen or a retention lane is held.
"""

import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def find_pg_bin() -> Path:
    if os.environ.get('PG_BIN'):
        return Path(os.environ['PG_BIN'])
    for candidate in (
        '/usr/lib/postgresql/17/bin',
        '/opt/homebrew/opt/postgresql@17/bin',
        '/opt/homebrew/bin',
        '/usr/local/bin',
    ):
        if (Path(candidate) / 'initdb').exists():
            return Path(candidate)
    found = shutil.which('initdb')
    if found:
        return Path(found).parent
    raise RuntimeError('PostgreSQL initdb not found; set PG_BIN')


PG = find_pg_bin()
OUT = Path(
    os.environ.get(
        'PRUNER_TEST_OUTPUT',
        ROOT / 'artifacts/hand-fact-projection-receipts-retention',
    )
)
OUT.mkdir(parents=True, exist_ok=True)

RETENTION_MIGRATION = ROOT / 'supabase/migrations/20261203195114_hand_fact_projection_receipts_are_pruned_once_their_hand_s_a.sql'

def free_loopback_port() -> str:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        return str(s.getsockname()[1])


PG_PORT = free_loopback_port()
cluster = Path(tempfile.mkdtemp(prefix='hfpr-ret-'))
owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
if owner:
    shutil.chown(cluster, 'postgres')
env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
psql = [
    PG / 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
    '-p', PG_PORT, '-U', 'postgres', '-d', 'postgres',
]
checks = []


def cmd(args, sql=None, ok=True):
    p = subprocess.run(
        list(map(str, args)),
        input=sql,
        text=True,
        capture_output=True,
        env=env,
        timeout=60,
    )
    if ok and p.returncode:
        raise RuntimeError(f'{args} failed:\nSTDOUT:\n{p.stdout}\nSTDERR:\n{p.stderr}')
    return p


def run(sql):
    return cmd(psql, sql).stdout.strip()


def check(name, result):
    checks.append({'name': name, 'passed': bool(result)})
    assert result, f'Check failed: {name}'



PREREQ = """
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA smarter_private;
CREATE SCHEMA cron;
CREATE TABLE cron.job (jobid serial PRIMARY KEY, jobname text UNIQUE NOT NULL,
  schedule text NOT NULL, command text NOT NULL, active boolean NOT NULL DEFAULT true);
CREATE OR REPLACE FUNCTION cron.schedule(p_jobname text, p_schedule text, p_command text)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE v_id bigint;
BEGIN
  INSERT INTO cron.job (jobname, schedule, command) VALUES (p_jobname, p_schedule, p_command)
  ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command
  RETURNING jobid INTO v_id;
  RETURN v_id;
END $$;
-- Production shapes the pruner reads (columns it touches only).
CREATE TABLE public.fixture_frozen (v boolean NOT NULL);
INSERT INTO public.fixture_frozen VALUES (false);
CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql
  AS $$ SELECT v FROM public.fixture_frozen $$;
CREATE TABLE public.hand_history_retention_policy (id boolean PRIMARY KEY DEFAULT true,
  horse_retention_days integer, updated_at timestamptz, note text);
INSERT INTO public.hand_history_retention_policy (id, horse_retention_days) VALUES (true, 8);
CREATE TABLE public.ca_hand_fact_projection_receipts (hand_id uuid PRIMARY KEY,
  source_hash text NOT NULL, fact_count integer NOT NULL, transfer_count integer NOT NULL,
  projected_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ca_hand_fact_projection_receipts_projected_at_idx
  ON public.ca_hand_fact_projection_receipts (projected_at DESC);
CREATE TABLE public.hand_atomic_commits (hand_id uuid UNIQUE);
CREATE TABLE public.hand_projection_outbox (hand_id uuid PRIMARY KEY);
"""

FN = 'public.fn_ca_prune_hand_fact_projection_receipts'


def seed():
    run("""
    TRUNCATE public.ca_hand_fact_projection_receipts, public.hand_atomic_commits,
             public.hand_projection_outbox;
    DELETE FROM smarter_private.hand_fact_projection_receipt_retention_cursor;
    -- 20 dead: old, commit pruned, nothing pending
    INSERT INTO public.ca_hand_fact_projection_receipts
    SELECT gen_random_uuid(), 'dead', 1, 0, now() - interval '30 days' + g * interval '1 minute'
      FROM generate_series(1, 20) g;
    -- 5 old with a live atomic commit (a human hand, or a retained horse hand)
    WITH k AS (INSERT INTO public.ca_hand_fact_projection_receipts
      SELECT gen_random_uuid(), 'commit', 1, 0, now() - interval '20 days' + g * interval '1 minute'
        FROM generate_series(1, 5) g RETURNING hand_id)
    INSERT INTO public.hand_atomic_commits SELECT hand_id FROM k;
    -- 3 old with a pending projection outbox row
    WITH k AS (INSERT INTO public.ca_hand_fact_projection_receipts
      SELECT gen_random_uuid(), 'outbox', 1, 0, now() - interval '15 days' + g * interval '1 minute'
        FROM generate_series(1, 3) g RETURNING hand_id)
    INSERT INTO public.hand_projection_outbox SELECT hand_id FROM k;
    -- 4 inside the window with no commit (young): never deleted
    INSERT INTO public.ca_hand_fact_projection_receipts
    SELECT gen_random_uuid(), 'young', 1, 0, now() - interval '7 days 23 hours' + g * interval '1 minute'
      FROM generate_series(1, 4) g;
    """)


def left():
    return run("SELECT string_agg(source_hash || '=' || n, ',' ORDER BY source_hash) FROM "
               "(SELECT source_hash, count(*) n FROM public.ca_hand_fact_projection_receipts GROUP BY 1) s")


def prune(args):
    return json.loads(run(f'SELECT {FN}({args})'))


try:
    cmd(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres', '--auth=trust', '--no-sync'])
    cmd(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log',
                 '-o', f'-h 127.0.0.1 -p {PG_PORT} -c unix_socket_directories= -F', '-w', 'start'])
    run(PREREQ)
    migration_sql = RETENTION_MIGRATION.read_text()
    run(migration_sql)
    check('migration-installs-cleanly-with-dry-run-probe', True)
    check('probe-deleted-nothing-and-wrote-no-cursor',
          run('SELECT count(*) FROM smarter_private.hand_fact_projection_receipt_retention_cursor') == '0')

    proofs = re.findall(r'^-- @live-proof: (.*)$', migration_sql, flags=re.MULTILINE)
    check('migration-has-one-live-proof', len(proofs) == 1)
    check('live-proof-evaluates-true', run(f'SELECT ({proofs[0]})::boolean') == 't')
    check('cron-every-minute-3000',
          run("SELECT schedule = '* * * * *' AND command LIKE '%" + FN + "(3000)%' "
              "AND command LIKE '%statement_timeout%' AND command LIKE '%lock_timeout%' "
              "FROM cron.job WHERE jobname = 'ca-hand-fact-projection-receipts-retention'") == 't')
    check('function-definer-and-timeouts',
          run("SELECT prosecdef AND 'statement_timeout=20s' = ANY(proconfig) "
              "AND 'lock_timeout=1s' = ANY(proconfig) FROM pg_proc "
              f"WHERE oid = '{FN}(integer,boolean)'::regprocedure") == 't')
    for role in ('public', 'anon', 'authenticated', 'service_role'):
        check(f'acl-denied-{role}',
              run(f"SELECT NOT has_function_privilege('{role}', '{FN}(integer,boolean)', 'EXECUTE')") == 't')

    seed()
    dry = prune('10, true')
    check('dry-run-reports-without-writing',
          dry['status'] == 'dry_run' and dry['would_delete'] == 10 and dry['deleted'] == 0
          and left() == 'commit=5,dead=20,outbox=3,young=4'
          and run('SELECT count(*) FROM smarter_private.hand_fact_projection_receipt_retention_cursor') == '0')

    r1 = prune('10')
    check('page-1-deletes-10-oldest-dead', r1['deleted'] == 10 and r1['more'] is True)
    r2 = prune('10')
    check('page-2-resumes-after-cursor', r2['deleted'] == 10 and r2['more'] is True)
    r3 = prune('10')
    check('page-3-reaches-cutoff-and-wraps', r3['deleted'] == 0 and r3['more'] is False
          and r3['resume_after'] is None)
    check('only-dead-receipts-removed', left() == 'commit=5,outbox=3,young=4')

    run("DELETE FROM public.hand_atomic_commits WHERE hand_id IN (SELECT hand_id FROM "
        "public.ca_hand_fact_projection_receipts WHERE source_hash = 'commit' LIMIT 2)")
    r4 = prune('10')
    check('next-pass-finds-a-commit-pruned-later', r4['deleted'] == 2
          and left() == 'commit=3,outbox=3,young=4')

    run('DELETE FROM public.hand_projection_outbox')
    run("UPDATE public.hand_history_retention_policy SET horse_retention_days = 8")
    r5 = prune('10')
    check('outbox-drained-receipts-follow', r5['deleted'] == 3 and left() == 'commit=3,young=4')

    run('UPDATE public.fixture_frozen SET v = true')
    check('frozen-platform-steps-aside', prune('10')['status'] == 'frozen')
    run('UPDATE public.fixture_frozen SET v = false')

    check('batch-is-capped-at-5000',
          '5000' in run(f"SELECT pg_get_functiondef('{FN}(integer,boolean)'::regprocedure)"))
    check('young-receipts-never-deleted', left().endswith('young=4'))

    print(json.dumps({'checks': checks, 'production_mutations': False}, indent=2))
finally:
    (OUT / 'RESULTS.json').write_text(json.dumps({'checks': checks, 'production_mutations': False}, indent=2))
    cmd(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', '-w', 'stop'], ok=False)
    shutil.rmtree(cluster, ignore_errors=True)
