#!/usr/bin/env python3
"""Replay the installed weekly reader's missing-period calculation on disposable PG."""
import os
import runpy
import socket
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = next((ROOT / 'supabase/migrations').glob('*_historical_agent_commissions_name_their_settled_period.sql'))
PREIMAGE = '8c6bdafffa86fb6efaebb1613e6cd19a'
PRIOR = runpy.run_path(str(Path(__file__).with_name('test-promo-weekly-statement-gross-rake.py')))

def fixture_id(n):
    return f'00000000-0000-0000-0000-{n:012x}'

def check_cluster(pg_bin, env):
    def sql(script):
        run = subprocess.run([str(pg_bin / 'psql'), '-XAtq', '-v', 'ON_ERROR_STOP=1'],
                             input=script, text=True, capture_output=True, env=env)
        if run.returncode:
            raise AssertionError(run.stderr)
        return run.stdout.strip()

    migration = MIGRATION.read_text()
    reader_md5 = "SELECT md5(pg_get_functiondef('public.fn_club_weekly_accounting_summary(uuid)'::regprocedure))"
    sql(PRIOR['SCHEMA_SQL'] + PRIOR['PREIMAGES'].read_text())
    assert sql(reader_md5) == '0b5f87114dd95cb3f2b9802f20a564ec'
    sql(PRIOR['MIGRATION'].read_text())
    assert sql(reader_md5) == PREIMAGE, 'unexpected output of the November 24 transformation'
    print('pass: November 24 migration reproduced the exact production reader')
    sql('''
      CREATE ROLE anon NOLOGIN;
      ALTER TABLE chip_ledger ADD COLUMN correlation_id uuid, ADD COLUMN pre_from_balance numeric,
        ADD COLUMN post_from_balance numeric;
      ALTER TABLE ca_manual_adjustments ADD COLUMN target_id uuid, ADD COLUMN actor uuid,
        ADD COLUMN approver uuid, ADD COLUMN approved_at timestamptz, ADD COLUMN asset text;
    ''')
    club, agency, proposal, actor, approver, period, following, receipt = map(fixture_id, range(1, 9))
    sql(f"""
      INSERT INTO settlement_periods VALUES
        ('{period}', '{club}', null, '2000-01-03 08:00Z', '2000-01-10 08:00Z', 'settled'),
        ('{following}', '{club}', null, '2000-01-10 08:00Z', '2000-01-17 08:00Z', 'open'),
        ('{fixture_id(9)}', '{actor}', null, '2000-01-03 08:00Z', '2000-01-10 08:00Z', 'settled');
      INSERT INTO ca_manual_adjustments VALUES
        ('{proposal}', 'settled', 'agent_wallet', 2.20,
         'prior-period-agent-commission:{period}:' || repeat('b',64),
         '{agency}', '{actor}', '{approver}', '2000-01-10 12:00Z', 'chips');
      INSERT INTO chip_ledger
        (id,idempotency_key,club_id,status,category,from_type,from_entity_id,to_type,to_entity_id,
         amount,correlation_id,created_at,metadata,pre_from_balance,post_from_balance,pre_to_balance,post_to_balance)
      SELECT '{receipt}', 'manual-agent-adjustment:' || id, '{club}', 'posted', 'commission',
        'club_treasury', '{club}', 'agent_wallet', '{agency}', amount, id, '2000-01-10 14:00Z',
        jsonb_build_object('approved_intent', jsonb_build_object('club_id','{club}',
          'approved_adjustment',to_jsonb(a)-'status')),100,97.80,38,40.20
      FROM ca_manual_adjustments a;
    """)

    def expect(label, change='', values='1|1'):
        actual = sql(f"""BEGIN; {change}
            SELECT fn_club_weekly_accounting_summary('{period}')->>'missing_period_count',
                   fn_club_weekly_accounting_summary('{following}')->>'missing_period_count';
            ROLLBACK;""")
        if actual != values:
            raise AssertionError(f'{label} expected {values}, got {actual}')
        print('pass:', label)

    expect('old reader blocks the original close and following week')
    sql(migration)
    sql(migration)
    expect('valid receipt clears both weeks after install and replay', values='0|0')
    for label, change in [
        ('unapproved adjustment', "UPDATE ca_manual_adjustments SET status='proposed';"),
        ('wrong club', f"UPDATE ca_manual_adjustments SET decision_note=replace(decision_note,'{period}','{fixture_id(9)}');"),
        ('open source period', f"UPDATE settlement_periods SET status='open' WHERE id='{period}';"),
        ('syntactically valid but absent source period', f"UPDATE ca_manual_adjustments SET decision_note=replace(decision_note,'{period}','{receipt}');"),
        ('wrong target', f"UPDATE chip_ledger SET to_entity_id='{actor}';"),
        ('incorrect amount', "UPDATE chip_ledger SET amount=1.20;"),
        ('one-sided chip movement', "UPDATE chip_ledger SET post_from_balance=97.81;"),
        ('missing exact approval evidence', "UPDATE chip_ledger SET metadata='{}';"),
        ('orphan operation key', "UPDATE chip_ledger SET idempotency_key='other';"),
        ('wrong correlation', f"UPDATE chip_ledger SET correlation_id='{receipt}';"),
        ('invalid digest', "UPDATE ca_manual_adjustments SET decision_note=left(decision_note,-1);"),
        ('self approval', "UPDATE ca_manual_adjustments SET approver=actor;"),
        ('other wallet category', "UPDATE chip_ledger SET category='rakeback';"),
        ('future original period', f"UPDATE settlement_periods SET end_at='2000-01-12' WHERE id='{period}';"),
    ]:
        # Match the modified proposal on the receipt as well. This ensures malformed
        # proposals fail their own rules, even if their serialized snapshots agree.
        if change.startswith('UPDATE ca_manual_adjustments'):
            change += f""" UPDATE chip_ledger SET metadata=jsonb_build_object('approved_intent',
                jsonb_build_object('club_id','{club}','approved_adjustment',
                    (SELECT to_jsonb(a)-'status' FROM ca_manual_adjustments a)));"""
        expect(label, change)
    expect('legacy original-week receipts still follow their original rule',
           "UPDATE ca_manual_adjustments SET decision_note='own-playing-agent-original-week:1999-12-20..1999-12-27:fixture';",
           '0|0')

def main():
    pg_bin = Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
    with tempfile.TemporaryDirectory() as directory, socket.socket() as port_probe:
        data = Path(directory) / 'data'
        port_probe.bind(('127.0.0.1', 0))
        port = port_probe.getsockname()[1]
        port_probe.close()
        env = dict(os.environ, PGHOST='127.0.0.1', PGPORT=str(port), PGDATABASE='postgres', PGUSER='postgres',
                   PGOPTIONS='-c request.jwt.claim.role=service_role')
        subprocess.run([str(pg_bin/'initdb'), '-D', str(data), '-U', 'postgres', '-A', 'trust'],
                       check=True, stdout=subprocess.DEVNULL)
        subprocess.run([str(pg_bin/'pg_ctl'), '-D', str(data), '-l', str(Path(directory)/'log'),
                        '-o', f"-h 127.0.0.1 -p {port} -c unix_socket_directories=''", '-w', 'start'], check=True)
        try:
            check_cluster(pg_bin, env)
        finally:
            subprocess.run([str(pg_bin/'pg_ctl'), '-D', str(data), '-m', 'fast', '-w', 'stop'], check=True)

if __name__ == '__main__':
    main()
