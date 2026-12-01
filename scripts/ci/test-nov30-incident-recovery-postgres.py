"""Run the November 30 incident source changes on an isolated PostgreSQL 17.

The bankers, invoice delivery, projection, precompute, both sealers and every
outer weekly-close caller are complete captured production definitions, with
their pg_get_functiondef digests verified before the real migrations install.
Small relation fixtures and downstream receipt writers isolate the changed
branches. The receipt writer fails after writing so transaction rollback and
duplicate protection are observable. It is not a qualification of the whole
unchanged rake/BBJ/insurance distribution implementation.

The native lock tests coordinate actual sessions through advisory-lock
barriers, not assumed sleeps. A fixture-only trigger pauses snapshot INSERT
after the production function has performed cleanup. The production tables
have no such trigger. The only listener is a private ephemeral localhost
port; no production URL, credentials or real accounts are used. All state
lives in a fresh cluster that is removed.
"""
import argparse
import contextlib
import hashlib
import json
import os
import pathlib
import re
import queue
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = ROOT / 'scripts/ci/fixtures/nov30-incident-recovery'
MIGRATION = ROOT / 'supabase/migrations/20261130132056_a_lock_queue_never_stalls_the_schema_cache_and_an_internal_e.sql'
PROJECTION = ROOT / 'supabase/migrations/20261130214012_closed_table_held_obligations_rejoin_the_projection_pass.sql'
CLASSIFIER = ROOT / 'supabase/migrations/20261118192000_a_refused_hand_obligation_never_holds_its_table.sql'
PARTIES = ROOT / 'supabase/migrations/20261114163238_test_accounts_and_extra_members_leave_the_poker_arena.sql'
SNAPSHOT = ROOT / 'supabase/migrations/20261012200734_inventory_seal_pages_commit_before_their_immutable_header.sql'

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=pathlib.Path, default=ROOT / 'artifacts/nov30-incident-recovery')
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)
pg = pathlib.Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin'))
env = {k: v for k, v in os.environ.items() if not k.startswith('PG') and k != 'DATABASE_URL'}
env['LC_ALL'] = 'C'
as_owner = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
cluster = pathlib.Path(tempfile.mkdtemp(prefix='nov30-'))
if as_owner:
    shutil.chown(cluster, 'postgres')
with socket.socket() as listener:
    listener.bind(('127.0.0.1', 0))
    PORT = str(listener.getsockname()[1])
DB = 'postgres'
results = {'checks': [], 'production_mutations': False,
           'limits': ['Downstream financial writers are isolated receipt fixtures.',
                      'Small native data proves lock behavior, not production throughput.']}
results['inputs'] = {str(path.relative_to(ROOT)): hashlib.sha256(path.read_bytes()).hexdigest()
                     for path in [MIGRATION, PROJECTION, CLASSIFIER, PARTIES, SNAPSHOT,
                                  pathlib.Path(__file__), FIXTURE/'schema.sql',
                                  FIXTURE/'live-definitions.json', FIXTURE/'inventory-callers.json',
                                  FIXTURE/'lifecycle-metadata.json']}


def uid(n):
    return str(uuid.UUID(int=n))


def quote(value):
    return "'" + str(value).replace("'", "''") + "'"


def command(argv, sql=None, timeout=45):
    r = subprocess.run(list(map(str, argv)), input=sql, text=True, capture_output=True,
                       env=env, timeout=timeout)
    if r.returncode:
        raise RuntimeError(r.stderr[-6000:])
    return r.stdout.strip()


def psql():
    return [pg / 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose',
            '-h', '127.0.0.1', '-p', PORT, '-U', 'postgres', '-d', DB]


def run(sql):
    return command(psql(), sql)


def value(sql):
    return json.loads(run(sql))


def attempt(sql):
    started = time.monotonic()
    r = subprocess.run(list(map(str, psql())), input=sql, text=True,
                       capture_output=True, env=env, timeout=15)
    return {'code': r.returncode, 'stdout': r.stdout.strip(), 'stderr': r.stderr.strip(),
            'seconds': round(time.monotonic() - started, 4)}


def check(name, passed, detail=None):
    results['checks'].append({'name': name, 'passed': bool(passed), 'detail': detail})
    print(('PASS ' if passed else 'FAIL ') + name, flush=True)
    if not passed:
        raise AssertionError(f'{name}: {json.dumps(detail, default=str)[:2500]}')


def function(path, name):
    text = path.read_text()
    start = re.search(r'CREATE (?:OR REPLACE )?FUNCTION ' + re.escape(name) + r'\(', text).start()
    tag = re.search(r'\bAS\s+(\$\w*\$)', text[start:]).group(1)
    body = text.index(tag, start)
    end = text.index(tag, body + len(tag)) + len(tag)
    return text[start:end] + ';'


class Session:
    def __init__(self):
        self.proc = subprocess.Popen(list(map(str, psql())), stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     text=True, env=env, bufsize=1)
        self.lines = queue.Queue()
        self.reader = threading.Thread(target=self.read_lines, daemon=True)
        self.reader.start()
        self.pid = int(self.query('SELECT pg_backend_pid();')[0])

    def read_lines(self):
        for line in self.proc.stdout:
            self.lines.put(line.strip())
        self.lines.put(None)

    def send(self, sql):
        self.proc.stdin.write(sql + '\n')
        self.proc.stdin.flush()

    def query(self, sql):
        marker = 'done_' + uuid.uuid4().hex
        self.send(sql + '\nSELECT ' + quote(marker) + ';')
        lines = []
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            line = self.lines.get(timeout=max(0, deadline-time.monotonic()))
            if line is None:
                raise RuntimeError(self.proc.stderr.read())
            if line == marker:
                return lines
            if line:
                lines.append(line)
            if self.proc.poll() is not None:
                raise RuntimeError(self.proc.stderr.read())
        raise TimeoutError('isolated PostgreSQL session did not reach its barrier')

    def close(self):
        if self.proc.poll() is None:
            with contextlib.suppress(BrokenPipeError):
                self.send('ROLLBACK;\n\\q')
            try:
                self.proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                run(f'SELECT pg_cancel_backend({self.pid});')
                self.proc.wait(timeout=3)
        self.proc.stdin.close()
        self.reader.join(timeout=2)
        self.proc.stdout.close()
        self.proc.stderr.close()


@contextlib.contextmanager
def session():
    s = Session()
    try:
        yield s
    finally:
        s.close()


def wait_on_advisory(pid):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if run(f"SELECT EXISTS(SELECT FROM pg_locks WHERE pid={pid} AND locktype='advisory' AND NOT granted);") == 't':
            return
        time.sleep(0.02)
    raise AssertionError('worker did not reach the post-cleanup barrier')


C, T, CLOSED, ACTIVE = uid(101), uid(102), uid(103), uid(104)


def clear_money():
    run("TRUNCATE cash_rake_pending,hand_bank_obligation_pending,financial_alerts,proof.receipts;"
        "UPDATE proof.balance SET amount=0;UPDATE proof.control SET failure='',epoch=3;")


def pending(kind, n, table=T, epoch=None):
    hand = uid(n)
    terminal = 'NULL' if epoch is None else str(epoch)
    if kind == 'rake':
        payload = json.dumps({'club_id': C, 'amount': 0.09})
        run(f"INSERT INTO cash_rake_pending(hand_id,table_id,hand_number,amount,rake,terminal_epoch) "
            f"VALUES('{hand}','{table}',{n},0.09,{quote(payload)}, {terminal});")
    else:
        payload = {'club_id': C, 'amount': 0.02, 'player_id': uid(105),
                   'premium': 0.20, 'payout': 0.05}
        amount = '0.02' if kind == 'bbj_contribution' else '0.15'
        run(f"INSERT INTO hand_bank_obligation_pending(hand_id,table_id,hand_number,kind,item_key,"
            f"felt_amount,obligation,terminal_epoch) VALUES('{hand}','{table}',{n},'{kind}','one',"
            f"{amount},{quote(json.dumps(payload))},{terminal});")
    return hand


def bank(kind, hand):
    name = 'cash_rake' if kind == 'rake' else 'hand_obligations'
    return value(f"SELECT public.fn_ca_bank_pending_{name}('{hand}');")


def bank_count(kind, hand):
    table = 'cash_rake_pending' if kind == 'rake' else 'hand_bank_obligation_pending'
    return value(f"SELECT jsonb_build_object('attempts',attempts,'terminal',terminal_epoch) "
                 f"FROM {table} WHERE hand_id='{hand}';")


def banking(before):
    for i, kind in enumerate(['rake', 'bbj_contribution', 'insurance']):
        clear_money()
        hand = pending(kind, 200+i)
        run("UPDATE proof.control SET failure='XX000';")
        first = bank(kind, hand)
        if before:
            check(f'BEFORE {kind}: internal error is terminal', first['status'] == 'terminal', first)
            check(f'BEFORE {kind}: failed receipt and balance rolled back',
                  run('SELECT (SELECT count(*) FROM proof.receipts)=0 AND (SELECT amount FROM proof.balance)=0;') == 't')
            continue
        check(f'AFTER {kind}: first internal error is retryable', first['status'] == 'refused', first)
        statuses = [first['status']] + [bank(kind, hand)['status'] for _ in range(5)]
        check(f'AFTER {kind}: exactly five retryable failures then terminal',
              statuses == ['refused']*5 + ['terminal'], statuses)
        check(f'AFTER {kind}: six failures retain obligation and no partial credit',
              bank_count(kind, hand) == {'attempts': 6, 'terminal': 3}
              and run('SELECT (SELECT count(*) FROM proof.receipts)=0 AND (SELECT amount FROM proof.balance)=0;') == 't')
        again = bank(kind, hand)
        check(f'AFTER {kind}: same epoch does not retry or duplicate alert',
              again['status'] == 'terminal' and bank_count(kind, hand)['attempts'] == 6
              and run('SELECT count(*) FROM financial_alerts;') == '1')
        run("UPDATE proof.control SET failure='',epoch=4;")
        recovered = bank(kind, hand)
        duplicate = bank(kind, hand)
        check(f'AFTER {kind}: new law recovers once through original banker',
              recovered['status'] == 'banked' and duplicate['status'] == 'absent'
              and run('SELECT count(*) FROM proof.receipts;') == '1', [recovered, duplicate])
        check(f'AFTER {kind}: recovered alert resolves and exact amount is retained',
              run('SELECT bool_and(resolved) FROM financial_alerts;') == 't'
              and run('SELECT amount FROM proof.balance;') == {'rake':'0.09','bbj_contribution':'0.02','insurance':'0.15'}[kind])
        for state, expected in [('23514','terminal'), ('40001','refused'), ('55P03','busy')]:
            clear_money()
            hand = pending(kind, 220+i)
            run(f"UPDATE proof.control SET failure='{state}';")
            answer = bank(kind, hand)
            check(f'AFTER {kind}: {state} keeps its original classification', answer['status'] == expected, answer)
        clear_money()


def invoice(n, issuer, recipient):
    run(f"INSERT INTO settlement_invoices(id,club_id,invoice_type,from_entity_type,from_entity_id,"
        f"to_entity_type,to_entity_id,net_amount) VALUES('{uid(n)}','{issuer}',"
        f"'club_weekly_accounting','club','{issuer}','club','{recipient}',0);")
    return uid(n)


def accounting(before):
    run('TRUNCATE settlement_invoices,accounting_invoice_deliveries,social_messages,notifications;')
    # The real weekly issuer uses both union -> club and club -> union, chosen
    # by the outstanding balance (20261112152702, fn_union_issue_weekly_invoices).
    # A certification club in a real union must not erase the union's audience.
    for n, issuer_kind, issuer, recipient_kind, recipient in [
        (305, 'union', uid(315), 'club', uid(311)),
        (306, 'club', uid(311), 'union', uid(315)),
    ]:
        inv = uid(n)
        run(f"INSERT INTO settlement_invoices(id,club_id,invoice_type,from_entity_type,from_entity_id,"
            f"to_entity_type,to_entity_id,net_amount,breakdown) VALUES('{inv}','{uid(311)}',"
            f"'union_weekly_squareup','{issuer_kind}','{issuer}','{recipient_kind}','{recipient}',1,"
            f"jsonb_build_object('union_id','{uid(315)}'));")
        result = attempt(f"SELECT fn_deliver_accounting_invoice('{inv}');")
        check(f"{'BEFORE' if before else 'AFTER'} mixed cross-party {issuer_kind}-to-{recipient_kind} "
              'keeps original missing-audience refusal and unsent state',
              result['code'] != 0 and '23514' in result['stderr']
              and run(f"SELECT NOT message_sent AND invoice_number IS NULL FROM settlement_invoices WHERE id='{inv}';") == 't'
              and run(f"SELECT count(*) FROM accounting_invoice_deliveries WHERE invoice_id='{inv}';") == '0', result)
    cert = invoice(301, uid(311), uid(311))
    answer = attempt(f"SELECT fn_deliver_accounting_invoice('{cert}');")
    if before:
        check('BEFORE certification-only statement refuses', answer['code'] != 0 and '23514' in answer['stderr'], answer)
        return
    data = json.loads(answer['stdout']) if answer['code'] == 0 else answer
    check('AFTER certification-only statement records without recipients',
          answer['code'] == 0 and data.get('delivery') == 'certification_party_record_only'
          and data.get('delivered') == 0, data)
    saved = value(f"SELECT jsonb_build_object('sent',message_sent,'number',invoice_number,'at',message_sent_at) "
                  f"FROM settlement_invoices WHERE id='{cert}';")
    replay = value(f"SELECT fn_deliver_accounting_invoice('{cert}');")
    check('AFTER record-only replay preserves number and timestamp with zero messages',
          saved == value(f"SELECT jsonb_build_object('sent',message_sent,'number',invoice_number,'at',message_sent_at) "
                         f"FROM settlement_invoices WHERE id='{cert}';") and saved['sent']
          and saved['number'] is not None and replay['delivered'] == 0
          and run('SELECT (SELECT count(*) FROM social_messages)+(SELECT count(*) FROM notifications);') == '0')
    for label, club in [('missing',uid(312)), ('deleted',uid(313))]:
        inv = invoice(302 if label == 'missing' else 303, club, club)
        result = attempt(f"SELECT fn_deliver_accounting_invoice('{inv}');")
        check(f'AFTER {label} ordinary audience still refuses and remains unsent',
              result['code'] != 0 and '23514' in result['stderr']
              and run(f"SELECT message_sent FROM settlement_invoices WHERE id='{inv}';") == 'f', result)
    inv = invoice(304, uid(314), uid(314))
    real = value(f"SELECT fn_deliver_accounting_invoice('{inv}');")
    repeat = value(f"SELECT fn_deliver_accounting_invoice('{inv}');")
    check('AFTER mixed real/certification club delivers to real owner exactly once',
          real['delivered'] == 1 and real['new_deliveries'] == 1
          and repeat['new_deliveries'] == 0
          and run(f"SELECT recipient_id FROM accounting_invoice_deliveries WHERE invoice_id='{inv}';") == uid(324),
          [real, repeat])


def closed_projection(before):
    clear_money()
    run('TRUNCATE hand_projection_outbox,hand_history,hand_atomic_commits;')
    current = pending('rake', 499)
    run(f"INSERT INTO hand_projection_outbox VALUES('{current}','{T}',499);"
        f"INSERT INTO hand_history VALUES('{current}','{T}',499);"
        f"INSERT INTO hand_atomic_commits VALUES('{current}','{T}',499);")
    for n in range(400,406):
        pending(['rake','bbj_contribution','insurance'][n % 3], n, CLOSED, 2)
    active = pending('rake', 410, ACTIVE, 2)
    same_epoch = pending('rake', 411, CLOSED, 3)
    answer = value(f"SELECT fn_project_hand_side_effects('{current}');")
    if before:
        check('BEFORE another table does not re-ask closed-table held obligations',
              answer['detail'] == 'cash_rake_banked_in_this_transaction'
              and run('SELECT count(*) FROM proof.receipts;') == '1', answer)
        return
    check('AFTER projection re-asks at most four eligible hands before any projection lock',
          answer['detail'] == 'refused_obligation_banked_after_law_change'
          and len(answer['reask']) == 4 and run('SELECT count(*) FROM proof.receipts;') == '4', answer)
    second = value(f"SELECT fn_project_hand_side_effects('{current}');")
    third = value(f"SELECT fn_project_hand_side_effects('{current}');")
    check('AFTER remaining closed hands then current hand bank exactly once',
          len(second['reask']) == 2 and third['detail'] == 'cash_rake_banked_in_this_transaction'
          and run('SELECT count(*) FROM proof.receipts;') == '7', [second,third])
    check('AFTER open other table and unchanged-epoch obligations remain held',
          run(f"SELECT count(*) FROM cash_rake_pending WHERE hand_id IN ('{active}','{same_epoch}');") == '2')


def concurrent_banking():
    for i, kind in enumerate(['rake','bbj_contribution','insurance']):
        clear_money()
        hand = pending(kind,600+i)
        run('UPDATE proof.control SET pause_receipt=true;')
        with session() as holder, session() as worker:
            holder.query('BEGIN;SELECT pg_advisory_xact_lock(90113);')
            name = 'cash_rake' if kind == 'rake' else 'hand_obligations'
            worker.send(f"SELECT fn_ca_bank_pending_{name}('{hand}');")
            wait_on_advisory(worker.pid)
            other = bank(kind,hand)
            check(f'AFTER concurrent {kind}: a second caller never writes the held obligation',
                  other['status'] == ('absent' if kind == 'rake' else 'busy'), other)
            holder.query('ROLLBACK;')
            result = worker.query('SELECT 1;')
            check(f'AFTER concurrent {kind}: holder commits one receipt and one credit',
                  json.loads(result[0])['status'] == 'banked'
                  and run('SELECT count(*) FROM proof.receipts;') == '1')
        run('UPDATE proof.control SET pause_receipt=false;')
        check(f'AFTER concurrent {kind}: later duplicate is absent',bank(kind,hand)['status'] == 'absent')


def inventory_seed(precompute=False, snapshot=True):
    run('UPDATE proof.control SET pause_cleanup=false;'
        'TRUNCATE union_pnl_inventory_capture,union_pnl_inventory_checkpoints,'
        'union_pnl_inventory_seal_layers,union_pnl_inventory_seal_layer_rows,'
        'union_pnl_inventory_seal_layer_issues,union_pnl_inventory_seal_snapshot,'
        'union_pnl_inventory_seal_snapshot_head,union_pnl_inventory_published_rows,'
        'union_pnl_inventory_published_issues,union_pnl_inventory_seal_builds;')
    week = run('SELECT fn_union_week_start(clock_timestamp())::text;')
    w = quote(week)+'::timestamptz'
    run(f"INSERT INTO union_pnl_inventory_capture VALUES(true,{w}-interval '14 days');"
        f"INSERT INTO union_pnl_inventory_checkpoints(boundary) VALUES({w}-interval '7 days');"
        f"INSERT INTO union_pnl_inventory_seal_layers(boundary,base_boundary) VALUES({w}-interval '7 days',{w}-interval '14 days');"
        f"INSERT INTO union_pnl_inventory_seal_layer_rows(boundary,row_id) VALUES({w}-interval '7 days','{uid(701)}');"
        f"INSERT INTO union_pnl_inventory_seal_layer_issues(boundary,row_id) VALUES({w}-interval '7 days','{uid(701)}');"
        f"INSERT INTO union_pnl_inventory_published_rows VALUES({w}-interval '7 days','fixture','{uid(702)}',1,'INSERT','{{}}');"
        f"INSERT INTO union_pnl_inventory_seal_builds VALUES({w},'row','fixture','{uid(702)}',1);")
    if precompute:
        run(f'INSERT INTO union_pnl_inventory_checkpoints(boundary) VALUES({w});')
    if snapshot:
        run(f"INSERT INTO union_pnl_inventory_seal_snapshot VALUES({w}-interval '7 days','row','fixture','{uid(703)}',0,'INSERT','{{}}');"
            f"INSERT INTO union_pnl_inventory_seal_snapshot_head VALUES({w}-interval '7 days',{w}-interval '14 days',1,0,'old','old',0);")
    return w


def held_exclusive(pid):
    return value(f"SELECT coalesce(jsonb_agg(c.relname),'[]') FROM pg_locks l JOIN pg_class c ON c.oid=l.relation "
                 f"WHERE l.pid={pid} AND l.granted AND l.mode='AccessExclusiveLock' AND c.relnamespace='public'::regnamespace;")


def staging_readers(before):
    for caller in ['precompute','advance']:
        w = inventory_seed(precompute=caller == 'precompute', snapshot=False)
        run('UPDATE proof.control SET pause_cleanup=true;')
        with session() as holder, session() as worker:
            holder.query('BEGIN;SELECT pg_advisory_xact_lock(90111);')
            call = 'fn_union_pnl_inventory_layer_precompute()' if caller == 'precompute' else f'fn_union_pnl_inventory_seal_advance({w},false)'
            worker.send(f'SELECT {call};')
            wait_on_advisory(worker.pid)
            locks = held_exclusive(worker.pid)
            reader = attempt("SET statement_timeout='150ms';SELECT count(*) FROM union_pnl_inventory_seal_layers;"
                             "SELECT count(*) FROM union_pnl_inventory_seal_layer_rows;"
                             "SELECT count(*) FROM union_pnl_inventory_seal_layer_issues;")
            check(f'{"BEFORE" if before else "AFTER"} {caller}: readers {"time out behind successful truncate" if before else "remain free during slow staging"}',
                  (reader['code'] != 0 and '57014' in reader['stderr'] and len(locks) == 3) if before
                  else (reader['code'] == 0 and locks == []), {'reader':reader,'exclusive':locks})
            run(f'SELECT pg_cancel_backend({worker.pid});')
            worker.proc.wait(timeout=3)
        check(f'{"BEFORE" if before else "AFTER"} {caller}: canceled staging rolls back cleanup',
              run('SELECT count(*) FROM union_pnl_inventory_seal_layers;') == '1')
    run('UPDATE proof.control SET pause_cleanup=false;')


def cascade_sql(chunked):
    return ("SET statement_timeout='2400s';SET app.weekly_accounting_chunked="
            + quote('on' if chunked else 'off')
            + ';SELECT fn_union_settlement_cascade_due();')


def snapshot_readers(before):
    for chunked in [True,False]:
        w = inventory_seed()
        label = 'chunked' if chunked else 'unchunked'
        if not before:
            started = time.monotonic()
            first = value(cascade_sql(chunked))
            elapsed = time.monotonic()-started
            check(f'AFTER {label}: complete outer close ends after reset with no scope visited',
                  first.get('visited_scopes') == 0
                  and first.get('inventory_seal',{}).get('progress',{}).get('stage') == 'snapshot_cache_reset'
                  and elapsed < 2
                  and run('SELECT (SELECT count(*) FROM union_pnl_inventory_seal_snapshot)+(SELECT count(*) FROM union_pnl_inventory_seal_snapshot_head);') == '0',
                  {'receipt':first,'seconds':round(elapsed,4)})
            check(f'AFTER {label}: reset preserves durable page cursor',
                  run('SELECT last_event FROM union_pnl_inventory_seal_builds;') == '1')
        run('UPDATE proof.control SET pause_cleanup=true;')
        with session() as holder, session() as worker:
            holder.query('BEGIN;SELECT pg_advisory_xact_lock(90112);')
            worker.send(cascade_sql(chunked))
            wait_on_advisory(worker.pid)
            # The layer fixture can acquire 90111 without waiting; only the
            # snapshot INSERT barrier is held by this test's other session.
            locks = held_exclusive(worker.pid)
            reader = attempt("SET statement_timeout='150ms';SELECT count(*) FROM union_pnl_inventory_seal_snapshot;"
                             "SELECT count(*) FROM union_pnl_inventory_seal_snapshot_head;")
            check(f'{"BEFORE" if before else "AFTER"} {label}: snapshot copy {"holds reader-blocking truncate" if before else "does not block concurrent readers"}',
                  (reader['code'] != 0 and '57014' in reader['stderr'] and len(locks) >= 2) if before
                  else (reader['code'] == 0 and locks == []), {'reader':reader,'exclusive':locks})
            holder.query('ROLLBACK;')
            answers = worker.query('SELECT 1;')
            receipt = json.loads(answers[0])
            check(f'{"BEFORE" if before else "AFTER"} {label}: copy reaches original committed-page continuation',
                  receipt.get('visited_scopes') == 0
                  and receipt.get('inventory_seal',{}).get('progress',{}).get('stage') == 'committed_build_page', receipt)
        run('UPDATE proof.control SET pause_cleanup=false;')
        check(f'{"BEFORE" if before else "AFTER"} {label}: complete snapshot and header persist together',
              run(f"SELECT (SELECT count(*) FROM union_pnl_inventory_seal_snapshot WHERE boundary={w})=1 "
                  f"AND (SELECT count(*) FROM union_pnl_inventory_seal_snapshot_head WHERE boundary={w} AND row_count=1)=1;") == 't')
        if not before:
            again = value(cascade_sql(chunked))
            check(f'AFTER {label}: resume reuses current snapshot without clearing it',
                  again.get('inventory_seal',{}).get('progress',{}).get('stage') == 'committed_build_page'
                  and run('SELECT count(*) FROM union_pnl_inventory_seal_snapshot;') == '1', again)


def snapshot_boundaries():
    w = inventory_seed()
    with session() as holder, session() as caller:
        holder.query('BEGIN;LOCK TABLE union_pnl_inventory_seal_snapshot IN ACCESS SHARE MODE;')
        caller.query("BEGIN;SET LOCAL lock_timeout='7s';")
        started = time.monotonic()
        result = caller.query("SELECT smarter_private.fn_try_lock_for_truncate(ARRAY["
                              "'public.union_pnl_inventory_seal_snapshot_head',"
                              "'public.union_pnl_inventory_seal_snapshot']::regclass[]);SHOW lock_timeout;")
        elapsed = time.monotonic()-started
        reader = attempt("SET statement_timeout='150ms';SELECT count(*) FROM union_pnl_inventory_seal_snapshot_head;")
        check('AFTER NOWAIT refuses second relation, releases first and preserves caller setting',
              result == ['f','7s'] and elapsed < 1 and reader['code'] == 0
              and held_exclusive(caller.pid) == [], {'result':result,'seconds':round(elapsed,4),'reader':reader})
        busy = value(cascade_sql(True))
        check('AFTER contended reset propagates busy without discarding cache',
              busy.get('inventory_seal',{}).get('progress',{}).get('stage') == 'snapshot_cache_busy'
              and run('SELECT count(*) FROM union_pnl_inventory_seal_snapshot;') == '1', busy)
    with session() as caller:
        result = caller.query('BEGIN;'+cascade_sql(True))
        receipt = json.loads(result[0])
        second = json.loads(caller.query(cascade_sql(True))[0])
        check('AFTER two close calls in one transaction cannot start populate after reset',
              receipt['inventory_seal']['progress']['stage'] == 'snapshot_cache_reset'
              and second['inventory_seal']['progress']['stage'] == 'snapshot_cache_commit_required', second)
        refused = caller.query(f"DO $$ BEGIN BEGIN PERFORM fn_union_pnl_inventory_snapshot_save({w},{w}-interval '7 days',0,0,'','',NULL);"
                               "RAISE EXCEPTION 'save accepted retained exclusive lock';"
                               "EXCEPTION WHEN SQLSTATE '55000' THEN IF SQLERRM<>'inventory_snapshot_reset_must_commit' THEN RAISE; END IF; END; END $$;")
        check('AFTER direct save also refuses the retained reset lock',refused == [])
        caller.query('ROLLBACK;')
    check('AFTER rolling back reset restores original cache and header',
          run('SELECT (SELECT count(*) FROM union_pnl_inventory_seal_snapshot)=1 AND (SELECT count(*) FROM union_pnl_inventory_seal_snapshot_head)=1;') == 't')
    run('DELETE FROM union_pnl_inventory_checkpoints;')
    protected = attempt(f'SELECT smarter_private.fn_union_pnl_inventory_snapshot_prepare({w});')
    check('AFTER an unsealed previous boundary is never discarded',
          protected['code'] != 0 and 'inventory_snapshot_has_unsealed_boundary' in protected['stderr']
          and run('SELECT count(*) FROM union_pnl_inventory_seal_snapshot;') == '1', protected)
    inventory_seed(snapshot=False)
    run('UPDATE proof.control SET pause_cleanup=true;')
    with session() as holder, session() as worker:
        holder.query('BEGIN;SELECT pg_advisory_xact_lock(90112);')
        worker.send(cascade_sql(True))
        wait_on_advisory(worker.pid)
        run(f'SELECT pg_cancel_backend({worker.pid});')
        worker.proc.wait(timeout=3)
    run('UPDATE proof.control SET pause_cleanup=false;')
    check('AFTER interrupted populate leaves no partial cache/header and keeps page cursor',
          run('SELECT (SELECT count(*) FROM union_pnl_inventory_seal_snapshot)=0 '
              'AND (SELECT count(*) FROM union_pnl_inventory_seal_snapshot_head)=0 '
              'AND (SELECT last_event FROM union_pnl_inventory_seal_builds)=1;') == 't')


def captured_lifecycle():
    metadata = json.loads((FIXTURE/'lifecycle-metadata.json').read_text())
    relations = metadata['cache_relation_metadata']
    check('captured caches have no trigger/FK side effects and are unlogged',
          len(relations) == 5 and all(r['relkind'] == 'r' and r['relpersistence'] == 'u'
                                    and r['triggers'] == [] and r['foreign_keys'] == [] for r in relations))
    captures = metadata['captured_cron_and_callers']
    callers = {r['value']['signature'].split('(')[0] for r in captures if r['kind'] == 'snapshot_save_caller'}
    check('captured production snapshot-save census contains exactly both amended sealers',
          callers == {'fn_union_pnl_inventory_checkpoint_seal','fn_union_pnl_inventory_seal_advance'})
    cron = next(r['value']['command'] for r in captures if r['kind'] == 'cron' and r['value']['jobid'] == 272)
    inventory_seed()
    answer = attempt(cron)
    receipt = json.loads(answer['stdout'].splitlines()[-1]) if answer['code'] == 0 else answer
    check('AFTER exact captured cron272 command ends after the reset receipt',
          answer['code'] == 0 and receipt.get('visited_scopes') == 0
          and receipt.get('inventory_seal',{}).get('progress',{}).get('stage') == 'snapshot_cache_reset', receipt)
    denied = attempt("SET ROLE authenticated;SELECT smarter_private.fn_try_lock_for_truncate(NULL::regclass[]);")
    check('AFTER browser role cannot execute cleanup helper', denied['code'] != 0 and '42501' in denied['stderr'])
    denied = attempt("SET proof.authorized='false';SELECT fn_ca_bank_pending_cash_rake('00000000-0000-0000-0000-000000000001');")
    check('AFTER bankers retain engine authorization refusal', denied['code'] != 0 and '42501' in denied['stderr'])
    originals = json.loads((FIXTURE/'live-definitions.json').read_text()) + json.loads((FIXTURE/'inventory-callers.json').read_text())
    for row in originals:
        signature = 'public.'+row['signature']
        actual = value("SELECT jsonb_build_object('owner',pg_get_userbyid(proowner),'acl',proacl::text,'config',proconfig) "
                       f"FROM pg_proc WHERE oid='{signature}'::regprocedure;")
        check('AFTER function owner, grants and settings preserved: '+signature,
              actual == {'owner':row['owner'],'acl':row['acl'],'config':row.get('config',row.get('proconfig'))}, actual)
    # Only candidate-owned real functions, never a fixture dependency's digest.
    results['postimages'] = value("SELECT jsonb_object_agg(oid::regprocedure::text,md5(pg_get_functiondef(oid))) FROM pg_proc "
                                 "WHERE pronamespace IN ('public'::regnamespace,'smarter_private'::regnamespace) "
                                 "AND proname IN ('fn_union_pnl_inventory_layer_precompute','fn_union_pnl_inventory_seal_advance',"
                                 "'fn_union_pnl_inventory_checkpoint_seal','fn_union_pnl_inventory_snapshot_save',"
                                 "'fn_ca_bank_pending_cash_rake','fn_ca_bank_pending_hand_obligations',"
                                 "'fn_project_hand_side_effects','fn_deliver_accounting_invoice','fn_try_lock_for_truncate',"
                                 "'fn_union_pnl_inventory_snapshot_prepare','bank_refusal_is_retryable_internal',"
                                 "'fn_accounting_party_is_certification_only');")


def initialize():
    command(as_owner + [pg/'initdb', '-D', cluster/'data', '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
    command(as_owner + [pg/'pg_ctl', '-D', cluster/'data', '-l', cluster/'postgres.log',
                        '-o', f"-p {PORT} -c listen_addresses='127.0.0.1' -c unix_socket_directories='' -c shared_buffers=16MB", '-w', 'start'])
    results['postgres_version'] = run('SHOW server_version;')
    run((FIXTURE/'schema.sql').read_text())
    for path, name in [(CLASSIFIER,'smarter_private.bank_refusal_is_transient'),
                       (PARTIES,'public.fn_ca_reserved_certification_identity'),
                       (PARTIES,'public.fn_accounting_invoice_party_users'),
                       (SNAPSHOT,'public.fn_union_pnl_inventory_snapshot_restore')]:
        run(function(path,name))
    definitions = json.loads((FIXTURE/'live-definitions.json').read_text()) + json.loads((FIXTURE/'inventory-callers.json').read_text())
    for row in definitions:
        definition = row['definition']
        expected = row.get('definition_md5',row.get('md5'))
        signature = 'public.'+row['signature']
        check('captured preimage bytes: '+signature, hashlib.md5(definition.encode()).hexdigest() == expected)
        run('SET check_function_bodies=off;\n'+definition+';')
        run(f'REVOKE ALL ON FUNCTION {signature} FROM PUBLIC,anon,authenticated;')
        if 'service_role=' in row['acl']:
            run(f'GRANT EXECUTE ON FUNCTION {signature} TO service_role;')
        check('installed real preimage: '+signature,
              run(f"SELECT md5(pg_get_functiondef('{signature}'::regprocedure));") == expected)
    run(f"INSERT INTO clubs(id,name) VALUES('{C}','Receipt Club');"
        f"INSERT INTO tables(id,club_id,is_private,status) VALUES('{T}','{C}',true,'active'),"
        f"('{CLOSED}','{C}',true,'closed'),('{ACTIVE}','{C}',true,'active');"
        f"INSERT INTO club_wallets VALUES('{C}');")
    run(f"INSERT INTO profiles(id,status,email,username) VALUES"
        f"('{uid(321)}','active','club-create-cert-proof@smarter-poker.invalid','cert'),"
        f"('{uid(323)}','deleted','human-deleted@example.invalid','deleted'),"
        f"('{uid(324)}','active','human-owner@example.invalid','owner');"
        f"INSERT INTO clubs(id,owner_id,name) VALUES('{uid(311)}','{uid(321)}','Cert'),"
        f"('{uid(312)}','{uid(322)}','Missing'),('{uid(313)}','{uid(323)}','Deleted'),"
        f"('{uid(314)}','{uid(324)}','Mixed');"
        f"INSERT INTO club_members VALUES('{uid(314)}','{uid(321)}','admin','active','active');"
        f"INSERT INTO unions(id,owner_id,name) VALUES('{uid(315)}','{uid(324)}','Real Union');")


def main():
    initialize()
    banking(before=True)
    accounting(before=True)
    closed_projection(before=True)
    staging_readers(before=True)
    snapshot_readers(before=True)
    run('CREATE TRIGGER changed_staging_contract BEFORE DELETE ON union_pnl_inventory_seal_layers '
        'FOR EACH ROW EXECUTE FUNCTION proof.pause_snapshot_insert();')
    refused = attempt(MIGRATION.read_text())
    check('migration refuses changed staging trigger semantics atomically',
          refused['code'] != 0 and 'inventory staging relation contract changed' in refused['stderr']
          and run("SELECT to_regprocedure('smarter_private.fn_try_lock_for_truncate(regclass[])') IS NULL;") == 't')
    run('DROP TRIGGER changed_staging_contract ON union_pnl_inventory_seal_layers;')
    run(MIGRATION.read_text())
    run(PROJECTION.read_text())
    banking(before=False)
    accounting(before=False)
    closed_projection(before=False)
    concurrent_banking()
    staging_readers(before=False)
    snapshot_readers(before=False)
    snapshot_boundaries()
    captured_lifecycle()


try:
    main()
    results['passed'] = True
except Exception as exc:
    results['passed'] = False
    results['error'] = str(exc)
    raise
finally:
    (out/'result.json').write_text(json.dumps(results,indent=2)+'\n')
    if (cluster/'postgres.log').exists():
        shutil.copyfile(cluster/'postgres.log',out/'postgres.log')
    with contextlib.suppress(Exception):
        command(as_owner+[pg/'pg_ctl','-D',cluster/'data','-m','immediate','-w','stop'])
    shutil.rmtree(cluster)
