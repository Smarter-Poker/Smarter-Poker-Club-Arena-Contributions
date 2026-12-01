#!/usr/bin/env python3
"""Exercise the Backup export's real FIFO lock and DDL guard on owned PostgreSQL.

No external database input is accepted. This creates a fresh localhost cluster,
loads the production governance function and guard migration unchanged, and runs
the workflow's actual lock/EXIT-trap block against it. A separate postgres login
tries DDL while that read-only autocommit session holds the lock. Evidence names
the exact source hashes. --migration permits a retained before-fix source file.
"""
from pathlib import Path
import argparse
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import textwrap
import time

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / 'supabase/migrations/20261130132934_a_backup_export_is_never_invalidated_by_out_of_band_ddl.sql'
GOVERNANCE = ROOT / 'supabase/migrations/20260910154446_the_database_refuses_migrations_inside_the_break_window.sql'
WORKFLOW = ROOT / '.github/workflows/backup-engine.yml'
REFUSAL = "migration refused: a Backup export is reading production's structure right now"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pg-bin', type=Path, default=Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin')))
    parser.add_argument('--migration', type=Path, default=MIGRATION)
    parser.add_argument('--out', type=Path, default=ROOT / 'artifacts/manual-ddl-guard/backup-export.json')
    args = parser.parse_args()
    pg = args.pg_bin.resolve()
    for binary in ('initdb', 'pg_ctl', 'psql'):
        if not (pg / binary).is_file():
            parser.error(f'missing PostgreSQL binary: {pg / binary}')

    source = args.migration.read_text()
    governed = re.search(
        r'CREATE OR REPLACE FUNCTION public\.fn_ca_break_window_governs\([\s\S]*?\$fn\$;',
        GOVERNANCE.read_text()).group(0)
    # Copy the complete maintained shell block, including its bounded confirmation
    # query and EXIT trap. No duplicated test implementation of the lifecycle.
    workflow = WORKFLOW.read_text()
    match = re.search(r'^          lock_fifo="\$RUNNER_TEMP/export-lock\.in"\n[\s\S]*?(?=^          export_once\(\) \{)', workflow, re.M)
    if match is None:
        raise AssertionError('the Backup workflow has no export lock block')
    lock_script = textwrap.dedent(match.group(0))
    work = Path(tempfile.mkdtemp(prefix='backup-export-ddl-'))
    root_user = os.geteuid() == 0
    as_server = ['runuser', '-u', 'postgres', '--'] if root_user else []
    if root_user:
        shutil.chown(work, 'postgres', 'postgres')
    data = work / 'data'
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG') and k != 'DATABASE_URL'}
    env.update(PGHOST='127.0.0.1', PGPORT=str(port), PGDATABASE='postgres', PGSSLMODE='disable')
    cases = {}
    started = False
    version = None

    def run(command, **kwargs):
        return subprocess.run([str(c) for c in command], text=True, capture_output=True, env=env, timeout=30, **kwargs)

    def query(sql, user='postgres', app='Supavisor'):
        return subprocess.run(
            [str(pg / 'psql'), '-XAtq', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose'],
            input=sql, text=True, capture_output=True, timeout=15,
            env=dict(env, PGUSER=user, PGAPPNAME=app, PGOPTIONS='-c statement_timeout=5s -c lock_timeout=1s'))

    def admin(sql):
        result = query(sql, user='supabase_admin', app='fixture')
        assert result.returncode == 0, result.stderr
        return result.stdout.strip()

    def check(name, ok, detail=None):
        cases[name] = {'ok': bool(ok), 'detail': detail}
        print(('ok    ' if ok else 'FAIL  ') + name + ('' if ok else f': {detail}'), flush=True)

    def allowed(name, sql, **kwargs):
        result = query(sql, **kwargs)
        check(name, result.returncode == 0, {'exit': result.returncode, 'error': result.stderr[-1200:]})
        return result

    def refused(name, sql, **kwargs):
        result = query(sql, **kwargs)
        check(name, result.returncode != 0 and REFUSAL in result.stderr and '55000' in result.stderr,
              {'exit': result.returncode, 'error': result.stderr[-1200:]})

    def active():
        return admin('SELECT smarter_private.fn_ca_backup_export_in_progress()') == 't'

    def holder_visible():
        # This observation also works before the new migration is installed.
        return admin("""SELECT EXISTS (
            SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
            WHERE a.application_name = 'backup-export-functional-proof'
              AND l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
        )""") == 't'

    class Export:
        def __init__(self, exit_code=0):
            self.exit_code = exit_code

        def __enter__(self):
            self.folder = work / f'export-{len(cases)}'
            self.folder.mkdir()
            self.log = (self.folder / 'workflow.log').open('w+')
            script = 'set -euo pipefail\n' + lock_script + '\nread -r finish\nexit "$EXPORT_EXIT_CODE"\n'
            self.process = subprocess.Popen(
                ['bash', '-c', script], stdin=subprocess.PIPE, stdout=self.log, stderr=subprocess.STDOUT,
                text=True, env=dict(env, PATH=str(pg) + os.pathsep + env.get('PATH', ''),
                                   DATABASE_URL=f'postgresql://postgres@127.0.0.1:{port}/postgres?sslmode=disable',
                                   PGAPPNAME='backup-export-functional-proof', RUNNER_TEMP=str(self.folder),
                                   EXPORT_EXIT_CODE=str(self.exit_code)))
            for _ in range(100):
                if holder_visible():
                    return self
                if self.process.poll() is not None:
                    break
                time.sleep(0.05)
            self.__exit__(None, None, None)
            raise AssertionError('the workflow did not acquire its export lock: ' + self.output)

        def __exit__(self, *exc):
            if self.process.poll() is None:
                self.process.stdin.write('finish\n')
                self.process.stdin.flush()
                self.process.stdin.close()
            self.process.wait(timeout=35)
            self.log.seek(0)
            self.output = self.log.read()
            self.log.close()

    try:
        result = run(as_server + [pg / 'initdb', '-D', data, '-U', 'supabase_admin', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
        assert result.returncode == 0, result.stderr
        with (data / 'postgresql.conf').open('a') as config:
            config.write(f"\nlisten_addresses='127.0.0.1'\nport={port}\nunix_socket_directories=''\nshared_buffers='16MB'\n")
        result = run(as_server + [pg / 'pg_ctl', '-D', data, '-l', work / 'server.log', '-w', 'start'])
        assert result.returncode == 0, result.stderr + result.stdout
        started = True
        version = admin('SHOW server_version')
        admin('''
CREATE ROLE postgres LOGIN;
CREATE ROLE migration_member LOGIN IN ROLE postgres;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role LOGIN;
CREATE SCHEMA smarter_private;
GRANT USAGE ON SCHEMA smarter_private TO postgres, service_role;
GRANT ALL ON SCHEMA public TO postgres, service_role;
SET ROLE postgres;
CREATE TABLE public.export_guard_probe (id integer);
INSERT INTO public.export_guard_probe VALUES (1);
CREATE TABLE public.export_guard_drop (id integer);
RESET ROLE;
''')
        admin(governed)
        check('the before-install control has no export DDL event triggers', admin(
            "SELECT count(*) FROM pg_event_trigger WHERE evtname IN ('ca_backup_export_refuses_ddl', 'ca_backup_export_refuses_drops')") == '0')
        with Export() as before_export:
            check('the actual export workflow holds its lock before guard installation', holder_visible())
            allowed('before the guard, governed CREATE ALTER and DROP commit despite the export lock', '''
BEGIN;
CREATE TABLE public.export_guard_before (id integer);
ALTER TABLE public.export_guard_before ADD COLUMN unprotected integer;
DROP TABLE public.export_guard_before;
COMMIT;
''')
        check('the before-install export exits and releases its lock',
              before_export.process.returncode == 0 and not holder_visible())
        admin(source)
        check('the exact migration installs both enabled event triggers', admin(
            "SELECT count(*) FROM pg_event_trigger WHERE evtname IN ('ca_backup_export_refuses_ddl', 'ca_backup_export_refuses_drops') AND evtenabled='O'") == '2')
        check('no export is reported before its session opens', not active())

        with Export() as export:
            check('the workflow holds an idle session with no transaction or snapshot', admin(
                "SELECT count(*) FROM pg_stat_activity WHERE application_name='backup-export-functional-proof' AND state='idle' AND xact_start IS NULL AND backend_xmin IS NULL") == '1')
            refused('a governed CREATE is refused', 'CREATE TABLE public.export_guard_created (id integer);')
            refused('a governed ALTER is refused', 'ALTER TABLE public.export_guard_probe ADD COLUMN denied integer;')
            refused('a governed DROP is refused', 'DROP TABLE public.export_guard_drop;')
            refused('a governed COMMENT is refused', "COMMENT ON TABLE public.export_guard_probe IS 'denied';")
            refused('a postgres member is governed too', 'CREATE TABLE public.export_guard_member (id integer);', user='migration_member', app='mcp')
            refused('a temporary-looking public object is still governed', 'CREATE TABLE public.pg_temp_decoy (id integer);')
            refused('a refused DDL rolls back earlier DML in the same transaction',
                    'BEGIN; INSERT INTO public.export_guard_probe VALUES (2); ALTER TABLE public.export_guard_probe ADD COLUMN atomic_denied integer; COMMIT;')
            check('refusals leave the original relation, rows and columns intact', admin(
                "SELECT to_regclass('public.export_guard_created') IS NULL AND to_regclass('public.export_guard_drop') IS NOT NULL AND (SELECT count(*) FROM public.export_guard_probe)=1 AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.export_guard_probe'::regclass AND attname IN ('denied','atomic_denied') AND NOT attisdropped)") == 't')
            allowed('temporary CREATE, ALTER, index and DROP pass during the export', '''
CREATE TEMP TABLE export_guard_temp (id integer);
ALTER TABLE export_guard_temp ADD COLUMN note text;
CREATE INDEX export_guard_temp_idx ON export_guard_temp (id);
DROP INDEX export_guard_temp_idx;
ALTER TABLE export_guard_temp DROP COLUMN note;
DROP TABLE export_guard_temp;
''')
            allowed('GRANT and REVOKE pass during the export',
                    'GRANT SELECT ON public.export_guard_probe TO authenticated; REVOKE SELECT ON public.export_guard_probe FROM authenticated;')
            allowed('ordinary writes continue during the export',
                    'INSERT INTO public.export_guard_probe VALUES (3); DELETE FROM public.export_guard_probe WHERE id=3;')
            refused('a boolean switch is not an outage reason',
                    "BEGIN; SET LOCAL ca.break_window_migration_override='true'; CREATE TABLE public.export_guard_boolean (id integer); COMMIT;")
            allowed('the existing explicit outage reason remains usable',
                    "BEGIN; SET LOCAL ca.break_window_migration_override='isolated proof of the existing outage exception'; CREATE TABLE public.export_guard_override (id integer); COMMIT;")
            allowed('Supabase internal roles stay outside migration governance',
                    'CREATE TABLE public.export_guard_internal (id integer); DROP TABLE public.export_guard_internal;', user='service_role')
            allowed('pg_cron stays outside migration governance',
                    'CREATE TABLE public.export_guard_cron (id integer); DROP TABLE public.export_guard_cron;', app='pg_cron')

        check('the actual EXIT trap closes the holder on success', export.process.returncode == 0 and not active(),
              {'exit': export.process.returncode, 'workflow': export.output})
        allowed('ordinary DDL resumes after the export exits',
                'ALTER TABLE public.export_guard_probe ADD COLUMN after_export integer; DROP TABLE public.export_guard_drop;')
        with Export(exit_code=23) as failed_export:
            check('a failing export owns the same session lock', active())
        check('the actual EXIT trap releases the lock on a failed step',
              failed_export.process.returncode == 23 and not active(), {'exit': failed_export.process.returncode, 'workflow': failed_export.output})
        allowed('the holder does not mistake its own session lock for another export',
                "SELECT pg_advisory_lock(smarter_private.ca_backup_export_lock_key()); CREATE TABLE public.export_guard_self (id integer); DROP TABLE public.export_guard_self;")
        check('connection exit also releases a directly acquired session lock', not active())
    except Exception as error:
        check('harness completed', False, f'{type(error).__name__}: {error}')
    finally:
        if started:
            stopped = run(as_server + [pg / 'pg_ctl', '-D', data, '-m', 'immediate', '-w', 'stop'])
            check('the owned PostgreSQL cluster stopped', stopped.returncode == 0, stopped.stderr)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps({
            'postgres': version,
            'sources': {str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else str(path):
                        hashlib.sha256(path.read_bytes()).hexdigest() for path in (args.migration, GOVERNANCE, WORKFLOW)},
            'cases': cases,
        }, indent=2) + '\n')
        shutil.rmtree(work)
    failed = [name for name, case in cases.items() if not case['ok']]
    if failed or not cases:
        print(f'FAIL  {len(failed)} of {len(cases)} backup-export assertions failed')
        return 1
    print('PASS  every backup-export DDL guard assertion held')
    return 0


if __name__ == '__main__':
    sys.exit(main())
