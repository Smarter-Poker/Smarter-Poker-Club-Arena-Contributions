#!/usr/bin/env python3
"""Private PostgreSQL proof that a satellite's projected plan IS the plan the
materializer freezes (2026-12-09).

fn_ca_satellite_projected_plan shows players, while late registration and
rebuys are open, the seats the current pool would pay. It computes them with
fn_ca_satellite_plan_from_pool; the settlement freezes them with
fn_materialize_satellite_entitlements_locked, which is settlement code with
its own owner and keeps its own inline formula. This proof installs the
materializer and fn_ca_satellite_award_plan from the LATEST migration that
defines each (so a later change to either is proven here automatically), then
the projection migration itself, and over a grid of pools, tickets,
configured seats and fields asserts that:

  * the projection read while entry is open (current pool) and after it
    closes (receipt pool) equals the frozen plan the materializer writes,
    seat for seat, the left over and the place it pays;
  * next_seat_gap is exact: that much more pool freezes one more seat, and a
    cent less does not.

No production row is read or written.
"""
from pathlib import Path
import os
import re
import shutil
import socket
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / 'supabase/migrations'
FIXTURE = ROOT / 'tests/sql/satellite-projection-fixture.sql'
CHECK = ROOT / 'tests/sql/satellite-projection-check.sql'
PROJECTION = MIGRATIONS / '20261209012118_a_satellite_shows_the_seats_its_current_pool_would_pay.sql'
PG = Path(os.environ.get('PG_BIN', '/opt/homebrew/opt/postgresql@17/bin'))
parent = os.environ.get('TMPDIR') or os.environ.get('RUNNER_TEMP')
if not parent:
    raise SystemExit('Set TMPDIR to owned scratch (RUNNER_TEMP in CI)')


def latest_definition(name):
    """The last CREATE OR REPLACE of public.<name> across the migrations."""
    head = re.compile(r'CREATE OR REPLACE FUNCTION public\.' + re.escape(name) + r'\(')
    found = None
    for path in sorted(MIGRATIONS.glob('*.sql')):
        text = path.read_text()
        for match in head.finditer(text):
            end = text.find('$function$;', match.start())
            if end < 0:
                raise SystemExit(f'{path.name}: {name} body has no $function$; terminator')
            found = (path.name, text[match.start():end + len('$function$;')])
    if not found:
        raise SystemExit(f'no migration defines public.{name}')
    return found


work = Path(tempfile.mkdtemp(prefix='sat-projection-', dir=parent))
sock = Path(tempfile.mkdtemp(prefix='s-', dir=os.environ.get('CA_PG_SOCKET_ROOT', parent)))
tcp_guard = socket.socket()
started = False


def run(args, sql=None, timeout=120):
    r = subprocess.run([str(a) for a in args], input=sql, text=True,
                       capture_output=True, timeout=timeout)
    if r.returncode:
        log = work / 'postgres.log'
        raise RuntimeError(r.stderr + '\n' + (log.read_text() if log.exists() else ''))
    return r.stdout


try:
    tcp_guard.bind(('127.0.0.1', 0))
    port = str(tcp_guard.getsockname()[1])
    run([PG / 'initdb', '-D', work / 'data', '-U', 'postgres', '-A', 'trust', '--no-locale'])
    run([PG / 'pg_ctl', '-D', work / 'data', '-l', work / 'postgres.log',
         '-o', f"-k {sock} -p {port} -c listen_addresses=''", '-w', 'start'])
    started = True
    run([PG / 'psql', '-X', '-qAt', '-h', sock, '-p', port, '-U', 'postgres',
         '-d', 'postgres'], 'CREATE DATABASE w;')

    def q(sql):
        return run([PG / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', sock,
                    '-p', port, '-U', 'postgres', '-d', 'w'], sql)

    q(FIXTURE.read_text())
    sources = []
    for name in ('fn_materialize_satellite_entitlements_locked', 'fn_ca_satellite_award_plan'):
        origin, body = latest_definition(name)
        sources.append(f'{name} from {origin}')
        q(body)
    q(PROJECTION.read_text())
    out = q(CHECK.read_text()).strip()
    if not out.startswith('PASS'):
        raise SystemExit('the proof did not report PASS: %r' % out)
    print(out)
    print('materializer sources: ' + '; '.join(sources))
finally:
    if started:
        run([PG / 'pg_ctl', '-D', work / 'data', '-m', 'immediate', 'stop'])
    tcp_guard.close()
    shutil.rmtree(work, ignore_errors=True)
    shutil.rmtree(sock, ignore_errors=True)
