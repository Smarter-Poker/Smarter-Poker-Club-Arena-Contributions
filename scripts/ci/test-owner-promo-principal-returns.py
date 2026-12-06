#!/usr/bin/env python3
"""Verify owner-initiated promo returns in a temporary, single-user PostgreSQL 17 cluster."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / 'tests' / 'fixtures' / 'owner-promo-principal-returns'
BASE = ROOT / 'supabase/migrations/20261206045003_owner_wallet_claims_settle_available_chips.sql'
CANDIDATE = ROOT / 'supabase/migrations/20261206070000_owner_promo_principal_returns_to_its_original_fund.sql'


def postgres_directories(binary_directory, share_directory):
    pg_config = shutil.which('pg_config')
    if not binary_directory and pg_config:
        binary_directory = subprocess.check_output([pg_config, '--bindir'], text=True).strip()
    if not binary_directory:
        postgres = shutil.which('postgres')
        if postgres:
            binary_directory = Path(postgres).parent
    if not binary_directory:
        raise SystemExit('Pass --pg-bin with the PostgreSQL 17 binary directory.')
    binary = Path(binary_directory)
    version = subprocess.check_output([binary / 'postgres', '--version'], text=True)
    if 'PostgreSQL) 17.' not in version:
        raise SystemExit(f'This fixture requires PostgreSQL 17, found {version.strip()}')
    if share_directory:
        return binary, Path(share_directory)
    candidates = [binary.parent / 'share/postgresql', binary.parent / 'share',
                  Path('/usr/share/postgresql/17')]
    if pg_config:
        candidates.append(Path(subprocess.check_output([pg_config, '--sharedir'], text=True).strip()))
    for path in candidates:
        if (path / 'postgres.bki').is_file():
            return binary, path
    raise SystemExit('Pass --pg-share with the PostgreSQL 17 directory containing postgres.bki.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pg-bin', default=os.environ.get('PG_BIN'))
    parser.add_argument('--pg-share', default=os.environ.get('PG_SHARE'))
    parser.add_argument('--candidate', type=Path, default=CANDIDATE)
    args = parser.parse_args()
    binary, share = postgres_directories(args.pg_bin, args.pg_share)
    with tempfile.TemporaryDirectory(prefix='owner-promo-principal-return-') as scratch:
        data = Path(scratch) / 'data'
        subprocess.run([binary / 'initdb', '-D', data, '-U', 'postgres', '--no-locale',
                        '--encoding=UTF8', '--auth=trust', '-L', share],
                       check=True, stdout=subprocess.DEVNULL)

        def execute(label, files, load_snapshot=False):
            sql = '\n'.join(path.read_text() for path in files)
            # Each single-user input ends with a semicolon and an empty line.
            # Capture loudly reported statement errors even when postgres exits zero.
            lines = [line for line in sql.splitlines() if line.strip()]
            prefix = 'SET check_function_bodies=off;\n' if load_snapshot else ''
            source = prefix + '\n'.join(lines) + '\n\n'
            result = subprocess.run([binary / 'postgres', '--single', '-j', '-D', data, 'template1'],
                                    input=source, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            messages = result.stdout.splitlines()
            error = next((i for i, line in enumerate(messages)
                          if 'ERROR:' in line or 'FATAL:' in line or 'PANIC:' in line), None)
            if error is not None or result.returncode:
                line = error if error is not None else max(0, len(messages) - 12)
                raise SystemExit(f'{label} failed\n' + '\n'.join(messages[line:line + 12]))
            print(f'PASS {label}', flush=True)

        execute('production financial dependencies and journal triggers',
                [FIXTURES / name for name in ('schema.sql', 'financial-writers.sql',
                                               'cashier-writers.sql', 'wallet-triggers.sql')], load_snapshot=True)
        execute('original financial owner, six wallet/sponsor pairs and whole grant',
                [FIXTURES / 'fixtures.sql', FIXTURES / 'native-cases.sql'])
        execute('base owner wallet queue', [BASE])
        execute('candidate owner grant return', [args.candidate])
        execute('public owner options, claims, authorization, reconciliation and pending custody',
                [FIXTURES / 'owner-cases.sql'])


if __name__ == '__main__':
    main()
