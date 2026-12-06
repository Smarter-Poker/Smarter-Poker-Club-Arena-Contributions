#!/usr/bin/env python3
"""A hand settlement row is written twice, not seven times - and nothing else changes.

Migration *_a_hand_settlement_is_written_once_not_seven_times.sql replaces the
six in-transaction state transitions of public.ca_settlements inside
public.fn_ca_settle_hand_stacks_absolute with one guarded update, and lets
public.fn_ca_settlement_transition_guard admit that one forward jump for the
row the settlement core names.

Two disposable PostgreSQL clusters hold the PRODUCTION text of both functions
(read from supabase/bootstrap/pokeriq-20261203.sql and md5-checked against
the production md5 the migration pins) over the tables, columns, constraints
and triggers they read and write. One stays on the production text; the other
applies the SHIPPED migration unchanged. The same hand stream runs on both:

  cash, delta mode, exact seat generations, rake       (the ordinary hand)
  cash, delta mode, a rebased seat                     (ca_seat_stack_rebases)
  cash, delta mode, a seat that left during the hand   (wallet settle, ledger)
  cash, absolute mode with declared rake
  cash, legacy (user-keyed) roster
  a replay of an accepted hand                         (receipt, no new write)
  a conservation violation                             (failed row, drift)
  the failed hand resubmitted correctly                (failed -> open -> final)
  tournament, absolute mode, a zero-stack seat vacated (roster sync)
  a hand on a 'final' settlement whose key was lost    (left alone)

and the harness requires, after every hand: identical returned results,
identical seats, tournament players, wallets, chip transactions, wallet keys,
rebases, idempotency receipts, settlement rows (state, totals, error, type,
refs) and drift incidents; and, at the end, 1 + 6 settlement row versions per
settled hand on the production text against 1 + 1 after the migration.
It also proves the guard still refuses every jump it refused, except the one
named jump.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
DUMP = ROOT / 'supabase/bootstrap/pokeriq-20261203.sql'
OUT = (ROOT / 'artifacts/a-hand-settlement-is-written-once').resolve()
OUT.mkdir(parents=True, exist_ok=True)


def one(pattern):
    found = sorted((ROOT / 'supabase/migrations').glob(pattern))
    if len(found) != 1:
        raise RuntimeError(f'expected exactly one {pattern}, found {len(found)}')
    return found[0].read_text()


SHIPPED = one('*_a_hand_settlement_is_written_once_not_seven_times.sql')
PRE = re.search(r'@replaces-md5: public\.fn_ca_settle_hand_stacks_absolute\([^)]*\)=([0-9a-f]{32})', SHIPPED).group(1)
GUARD_PRE = re.search(r'@replaces-md5: public\.fn_ca_settlement_transition_guard\(\)=([0-9a-f]{32})', SHIPPED).group(1)


def dump_function(head):
    lines = DUMP.read_text().split('\n')
    for i, line in enumerate(lines):
        if line.startswith(head):
            for j in range(i, i + 10):
                if ' AS $' in lines[j]:
                    quote = lines[j].strip()[3:]
                    break
            k = j + 1
            while not lines[k].rstrip().endswith(quote + ';'):
                k += 1
            return '\n'.join(lines[i:k + 1]).replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION', 1)
    raise RuntimeError(f'{head} not in the bootstrap dump')


SETTLE = dump_function('CREATE FUNCTION public.fn_ca_settle_hand_stacks_absolute(')
GUARD = dump_function('CREATE FUNCTION public.fn_ca_settlement_transition_guard()')


def find_pg_bin():
    if os.environ.get('PG_BIN'):
        return Path(os.environ['PG_BIN'])
    for cand in sorted(Path('/usr/lib/postgresql').glob('*/bin'), reverse=True):
        if (cand / 'postgres').exists():
            return cand
    return Path('/opt/homebrew/opt/postgresql@17/bin')


PG = find_pg_bin()
AS_PG = ['runuser', '-u', 'postgres', '--'] if os.geteuid() == 0 else []
ENV = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
ENV['LC_ALL'] = 'C'

# Production column shapes (bootstrap dump 2026-12-03) for every column the two
# functions read or write; the other dependencies answer as production does for
# a chip (non-Diamond) table with no Lightning anchors and no retired custody.
SCHEMA = r"""
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA smarter_private;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, asset text NOT NULL DEFAULT 'chips');
CREATE TABLE public.tables (id uuid PRIMARY KEY, club_id uuid, tournament_id uuid,
  current_players integer, updated_at timestamptz);
CREATE TABLE public.tournaments (id uuid PRIMARY KEY, status text);
CREATE TABLE public.tournament_players (id uuid PRIMARY KEY, tournament_id uuid, user_id uuid,
  status text, chips numeric);
CREATE TABLE public.table_seats (id uuid PRIMARY KEY, table_id uuid, user_id uuid, seat_number integer,
  stack numeric, joined_at timestamptz, left_at timestamptz, club_id uuid, status text,
  leave_pending boolean DEFAULT false, is_sitting_out boolean DEFAULT false, is_away boolean DEFAULT false,
  sit_out_at timestamptz, scheduled_leave_hands integer, time_bank_uses_remaining integer,
  time_bank_remaining integer);
CREATE TABLE public.club_members (user_id uuid, club_id uuid, chip_balance numeric, updated_at timestamptz,
  PRIMARY KEY (user_id, club_id));
CREATE TABLE public.chip_transactions (id bigserial PRIMARY KEY, club_id uuid, to_user_id uuid, amount numeric,
  transaction_type text, notes text, table_id uuid, balance_after numeric, metadata jsonb);
CREATE TABLE public.wallet_credit_idempotency (key text PRIMARY KEY, user_id uuid, amount numeric);
CREATE TABLE public.settlement_idempotency_keys (
    table_id uuid NOT NULL, hand_id uuid NOT NULL,
    status text DEFAULT 'in_flight'::text NOT NULL, result jsonb, error text,
    attempt_count integer DEFAULT 1 NOT NULL,
    first_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    last_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT settlement_idempotency_keys_status_check CHECK ((status = ANY (ARRAY['in_flight'::text, 'succeeded'::text, 'failed'::text]))),
    PRIMARY KEY (table_id, hand_id));
CREATE TABLE public.ca_settlements (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    settlement_type text NOT NULL, external_ref text NOT NULL,
    state text DEFAULT 'open'::text NOT NULL,
    club_id uuid, union_id uuid, table_id uuid, tournament_id uuid, hand_id uuid,
    idempotency_key text, correlation_id uuid, epoch_id integer,
    totals jsonb DEFAULT '{}'::jsonb NOT NULL, error_detail text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ca_settlements_state_check CHECK ((state = ANY (ARRAY['open'::text, 'locked_for_calculation'::text, 'calculated'::text, 'validated'::text, 'ledger_posted'::text, 'post_commit_verified'::text, 'final'::text, 'failed'::text]))),
    UNIQUE (settlement_type, external_ref));
CREATE INDEX idx_ca_settlements_table_hand ON public.ca_settlements (table_id, hand_id);
CREATE INDEX idx_ca_settlements_updated_at ON public.ca_settlements (updated_at);
CREATE INDEX idx_ca_settlements_final_updated_at ON public.ca_settlements (updated_at) WHERE state = 'final';
CREATE TABLE public.ca_seat_stack_rebases (id bigserial PRIMARY KEY, settlement_id uuid, table_id uuid NOT NULL,
  hand_id uuid NOT NULL, hand_number bigint, user_id uuid NOT NULL, engine_before numeric NOT NULL,
  db_before numeric NOT NULL, engine_after numeric NOT NULL, written numeric NOT NULL);
CREATE TABLE public.drift_incidents (id bigserial PRIMARY KEY, args jsonb);
CREATE TABLE smarter_private.horse_settlement_key_certificates (table_id uuid, stack_hand_id uuid);
CREATE TABLE smarter_private.retired_cash_hand_custody (table_id uuid, hand_number bigint, state text,
  settlement_id uuid, transaction_id bigint);
CREATE FUNCTION smarter_private.horse_settlement_original_result(uuid, uuid, jsonb) RETURNS jsonb
  LANGUAGE sql AS $$ SELECT $3 $$;
CREATE FUNCTION smarter_private.retired_cash_original_stack(uuid, bigint, uuid, uuid, timestamptz, numeric, numeric)
  RETURNS jsonb LANGUAGE sql AS $$ SELECT NULL::jsonb $$;
CREATE FUNCTION public.fn_lightning_settlement_seats(uuid, bigint) RETURNS jsonb
  LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION public.fn_ca_declare_ledger(text, text, uuid, uuid, text, text) RETURNS void
  LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION public.fn_poker_diamond_settle_cash_hand(uuid, bigint, jsonb, numeric, numeric, text, numeric)
  RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"diamond":true}'::jsonb $$;
CREATE TABLE public.guard_declarations (proname text, ref text);
CREATE FUNCTION public.fn_ca_declare_guard_redefinition(p_proname text, p_ref text) RETURNS text
  LANGUAGE sql AS $$ INSERT INTO public.guard_declarations VALUES (p_proname, p_ref) RETURNING md5(p_ref) $$;
CREATE FUNCTION public.fn_ca_raise_drift_incident(text, text, text, text, numeric, integer, numeric, text, text,
  uuid, uuid, uuid, uuid, uuid, uuid, text, uuid, uuid, text, boolean, jsonb) RETURNS void
  LANGUAGE sql AS $$ INSERT INTO public.drift_incidents (args) VALUES (jsonb_build_array($1, $2, $3, $4, $5, $7, $19, $21)) $$;
"""

TRIGGER = """
CREATE TRIGGER trg_ca_settlement_guard BEFORE UPDATE ON public.ca_settlements
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_settlement_transition_guard();
"""

CLUB = '00000000-0000-4000-8000-0000000000c1'
CASH = '00000000-0000-4000-8000-0000000000a1'
TOUR_TABLE = '00000000-0000-4000-8000-0000000000a2'
TOUR = '00000000-0000-4000-8000-0000000000b1'
P = [f'00000000-0000-4000-8000-0000000001{i:02d}' for i in range(8)]
S = [f'00000000-0000-4000-8000-0000000002{i:02d}' for i in range(8)]
JOINED = '2026-12-05T10:00:00+00:00'

SEED = f"""
INSERT INTO public.clubs VALUES ('{CLUB}', 'chips');
INSERT INTO public.tables VALUES ('{CASH}', '{CLUB}', NULL, 5, now()), ('{TOUR_TABLE}', '{CLUB}', '{TOUR}', 3, now());
INSERT INTO public.tournaments VALUES ('{TOUR}', 'RUNNING');
INSERT INTO public.club_members (user_id, club_id, chip_balance) SELECT u, '{CLUB}', 1000 FROM unnest(ARRAY['{P[0]}','{P[1]}','{P[2]}','{P[3]}','{P[4]}']::uuid[]) u;
INSERT INTO public.table_seats (id, table_id, user_id, seat_number, stack, joined_at, club_id, status) VALUES
 ('{S[0]}', '{CASH}', '{P[0]}', 1, 100, '{JOINED}', '{CLUB}', 'active'),
 ('{S[1]}', '{CASH}', '{P[1]}', 2, 100, '{JOINED}', '{CLUB}', 'active'),
 ('{S[2]}', '{CASH}', '{P[2]}', 3, 100, '{JOINED}', '{CLUB}', 'active'),
 ('{S[3]}', '{CASH}', '{P[3]}', 4, 100, '{JOINED}', '{CLUB}', 'active'),
 ('{S[4]}', '{CASH}', '{P[4]}', 5, 100, '{JOINED}', '{CLUB}', 'active'),
 ('{S[5]}', '{TOUR_TABLE}', '{P[5]}', 1, 1500, '{JOINED}', '{CLUB}', 'active'),
 ('{S[6]}', '{TOUR_TABLE}', '{P[6]}', 2, 1500, '{JOINED}', '{CLUB}', 'active'),
 ('{S[7]}', '{TOUR_TABLE}', '{P[7]}', 3, 1500, '{JOINED}', '{CLUB}', 'active');
INSERT INTO public.tournament_players VALUES
 (gen_random_uuid(), '{TOUR}', '{P[5]}', 'playing', 1500),
 (gen_random_uuid(), '{TOUR}', '{P[6]}', 'playing', 1500),
 (gen_random_uuid(), '{TOUR}', '{P[7]}', 'playing', 1500);
"""


def exact(i, stack, before=None):
    e = {'user_id': P[i], 'stack': stack, 'seat_id': S[i], 'seat_joined_at': JOINED}
    if before is not None:
        e['stack_before'] = before
    return e


def legacy(i, stack, before=None):
    e = {'user_id': P[i], 'stack': stack}
    if before is not None:
        e['stack_before'] = before
    return e


def call(table, hand, stacks, rake='NULL', bbj='NULL', ref='NULL', inflow='NULL'):
    return (f"SELECT public.fn_ca_settle_hand_stacks_absolute('{table}', {hand}, "
            f"'{json.dumps(stacks)}'::jsonb, {rake}, {bbj}, {ref}, {inflow});")


# (name, setup sql run first on both clusters, settlement call, settles a hand?)
STREAM = [
    ('cash delta exact with rake', '', call(CASH, 1, [exact(0, 145, 100), exact(1, 50, 100)], rake=5, bbj=0, inflow=0), True),
    ('cash delta with a rebased seat', f"UPDATE public.table_seats SET stack = stack + 7 WHERE id = '{S[2]}';",
     call(CASH, 2, [exact(2, 120, 100), exact(3, 78, 100)], rake=2, bbj=0, inflow=0), True),
    ('cash delta with a seat that left mid-hand',
     f"UPDATE public.table_seats SET left_at = now(), status = 'left' WHERE id = '{S[4]}';",
     call(CASH, 3, [exact(0, 175, 145), exact(4, 70, 100)], rake=0, bbj=0, inflow=0), True),
    ('cash absolute with declared rake', '',
     call(CASH, 4, [legacy(0, 170), legacy(1, 53)], rake=2), True),
    ('cash legacy roster delta', '',
     call(CASH, 5, [legacy(0, 160, 170), legacy(1, 60, 53)], rake=3, bbj=0, inflow=0), True),
    ('replay of an accepted hand', '',
     call(CASH, 1, [exact(0, 145, 100), exact(1, 50, 100)], rake=5, bbj=0, inflow=0), False),
    ('conservation violation fails whole', '',
     call(CASH, 6, [exact(0, 200, 160), exact(1, 60, 60)], rake=0, bbj=0, inflow=0), False),
    ('failed hand resubmitted correctly', '',
     call(CASH, 6, [exact(0, 200, 160), exact(1, 20, 60)], rake=0, bbj=0, inflow=0), True),
    ('tournament absolute, a zero-stack seat vacated', '',
     call(TOUR_TABLE, 7, [legacy(5, 3000), legacy(6, 0), legacy(7, 1500)]), True),
    ('a final settlement whose receipt key was lost is left alone',
     "DELETE FROM public.settlement_idempotency_keys WHERE hand_id = md5('ca-hand:" + CASH + ":1')::uuid;",
     call(CASH, 1, [exact(0, 145, 145), exact(1, 50, 50)], rake=0, bbj=0, inflow=0), False),
]

STATE = {
    'seats': "SELECT json_agg(json_build_array(id, stack, left_at IS NOT NULL, status, leave_pending) ORDER BY id) FROM public.table_seats",
    'players': "SELECT json_agg(json_build_array(user_id, status, chips) ORDER BY user_id) FROM public.tournament_players",
    'tables': "SELECT json_agg(json_build_array(id, current_players) ORDER BY id) FROM public.tables",
    'wallets': "SELECT json_agg(json_build_array(user_id, chip_balance) ORDER BY user_id) FROM public.club_members",
    'chip_transactions': "SELECT json_agg(json_build_array(to_user_id, amount, transaction_type, balance_after, metadata) ORDER BY id) FROM public.chip_transactions",
    'wallet_keys': "SELECT json_agg(json_build_array(key, user_id, amount) ORDER BY key) FROM public.wallet_credit_idempotency",
    'rebases': "SELECT json_agg(json_build_array(table_id, hand_id, hand_number, user_id, engine_before, db_before, engine_after, written, settlement_id IS NOT NULL) ORDER BY id) FROM public.ca_seat_stack_rebases",
    'receipts': "SELECT json_agg(json_build_array(hand_id, status, attempt_count, error, result - 'tournament_zero_stack_vacated_at', completed_at IS NOT NULL) ORDER BY hand_id) FROM public.settlement_idempotency_keys",
    'settlements': "SELECT json_agg(json_build_array(settlement_type, external_ref, state, table_id, hand_id, idempotency_key, totals, error_detail, updated_at >= created_at) ORDER BY external_ref) FROM public.ca_settlements",
    'drift': "SELECT json_agg(args ORDER BY id) FROM public.drift_incidents",
}


class Cluster:
    def __init__(self, name, port):
        self.dir = Path(tempfile.mkdtemp(prefix=f'settle-once-{name}-', dir='/tmp'))
        self.sock = self.dir / 'socket'
        self.sock.mkdir(mode=0o700)
        if AS_PG:
            shutil.chown(self.dir, 'postgres')
            shutil.chown(self.sock, 'postgres')
        self.port = str(port)
        subprocess.run(AS_PG + [str(PG / 'initdb'), '-D', str(self.dir / 'data'), '-U', 'postgres', '-A', 'trust'],
                       env=ENV, check=True, capture_output=True)
        subprocess.run(AS_PG + [str(PG / 'pg_ctl'), '-D', str(self.dir / 'data'), '-l', str(self.dir / 'log'), '-w',
                        '-o', f"-k {self.sock} -p {self.port} -c listen_addresses='' -c fsync=off "
                              f"-c autovacuum=off -c timezone=UTC",
                        'start'], env=ENV, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def psql(self, sql, check=True):
        r = subprocess.run([str(PG / 'psql'), '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', str(self.sock),
                            '-p', self.port, '-U', 'postgres', '-d', 'postgres'],
                           input=sql, text=True, capture_output=True, env=ENV, timeout=120)
        if check and r.returncode != 0:
            raise RuntimeError(r.stderr)
        return r

    def val(self, sql):
        return self.psql(sql).stdout.strip()

    def stop(self):
        subprocess.run(AS_PG + [str(PG / 'pg_ctl'), '-D', str(self.dir / 'data'), '-m', 'immediate', 'stop'],
                       env=ENV, capture_output=True)
        shutil.rmtree(self.dir, ignore_errors=True)


def md5_of(c, sig):
    return c.val(f"SELECT md5(pg_get_functiondef('{sig}'::regprocedure));")


SETTLE_SIG = 'public.fn_ca_settle_hand_stacks_absolute(uuid,bigint,jsonb,numeric,numeric,text,numeric)'
GUARD_SIG = 'public.fn_ca_settlement_transition_guard()'

results = {'scope': 'a hand settlement row is written once', 'cases': [], 'passed': False}


def case(name, ok, **kw):
    results['cases'].append({'case': name, **kw, 'ok': bool(ok)})
    print(('PASS ' if ok else 'FAIL ') + name, json.dumps(kw, default=str)[:700])


def mask(result):
    r = json.loads(result) if result else None
    if isinstance(r, dict):
        r.pop('tournament_zero_stack_vacated_at', None)
    return r


def state(c):
    return {k: json.loads(c.val(q) or 'null') for k, q in STATE.items()}


def versions(c):
    c.psql("SELECT pg_stat_force_next_flush();", check=False)
    return json.loads(c.val("SELECT json_build_object('ins', n_tup_ins, 'upd', n_tup_upd) FROM pg_stat_xact_user_tables "
                            "WHERE relname = 'ca_settlements';") or 'null') or \
        json.loads(c.val("SELECT json_build_object('ins', n_tup_ins, 'upd', n_tup_upd) FROM pg_stat_user_tables "
                         "WHERE relname = 'ca_settlements';"))


old = new = None
try:
    old = Cluster('old', 55881)
    new = Cluster('new', 55882)
    for c in (old, new):
        c.psql(SCHEMA)
        c.psql(GUARD)
        c.psql(SETTLE)
        c.psql(TRIGGER)
        c.psql("REVOKE ALL ON FUNCTION " + SETTLE_SIG + " FROM PUBLIC; "
               "REVOKE ALL ON FUNCTION " + GUARD_SIG + " FROM PUBLIC; "
               "GRANT EXECUTE ON FUNCTION " + GUARD_SIG + " TO service_role;")
        c.psql(SEED)
    got = (md5_of(old, SETTLE_SIG), md5_of(old, GUARD_SIG))
    case('PINS the bootstrap text is the production text the migration replaces',
         got == (PRE, GUARD_PRE), got=got, expected=(PRE, GUARD_PRE))

    r = new.psql(SHIPPED, check=False)
    post = md5_of(new, SETTLE_SIG)
    body = new.val(f"SELECT prosrc FROM pg_proc WHERE oid = '{SETTLE_SIG}'::regprocedure;")
    case('APPLY the shipped migration installs and lands on its declared post-image',
         r.returncode == 0 and post != PRE, post=post, stderr=r.stderr.strip()[-600:])
    transitions = re.findall(r"ca_settlements\s+SET\s+state='(\w+)'", body)
    case('APPLY one forward write remains (final) beside the failure write', sorted(transitions) == ['failed', 'final'],
         transitions=transitions)
    case('APPLY nothing reads horse identity', 'is_horse' not in body)
    declared = new.val("SELECT string_agg(proname, ',') FROM public.guard_declarations;")
    case('APPLY the watched guard redefinition is declared in the same transaction',
         declared == 'fn_ca_settlement_transition_guard', declared=declared)

    settled = 0
    lsn0 = {c.port: c.val("SELECT pg_current_wal_lsn();") for c in (old, new)}
    for name, setup, sql, settles in STREAM:
        outs = {}
        for c in (old, new):
            if setup:
                c.psql(setup)
            outs[c.port] = mask(c.val(sql))
        a, b = state(old), state(new)
        same_state = a == b
        case(f'SAME {name}', outs[old.port] == outs[new.port] and same_state,
             result=outs[new.port] if outs[old.port] != outs[new.port] else (outs[new.port] or {}).get('success'),
             old_result=outs[old.port] if outs[old.port] != outs[new.port] else None,
             diff={k: [a[k], b[k]] for k in a if a[k] != b[k]})
        if settles:
            settled += 1
    for c in (old, new):
        c.wal = int(c.val(f"SELECT pg_wal_lsn_diff(pg_current_wal_lsn(), '{lsn0[c.port]}');"))

    tuples = {}
    for c in (old, new):
        tuples[c.port] = json.loads(c.val(
            "SELECT json_build_object('rows', count(*), 'final', count(*) FILTER (WHERE state='final'), "
            "'only_terminal_states', bool_and(state IN ('final','failed'))) FROM public.ca_settlements;"))
    time.sleep(1.5)  # each psql backend flushes its table counters on exit
    writes = {c.port: json.loads(c.val(
        "SELECT json_build_object('ins', n_tup_ins, 'upd', n_tup_upd) FROM pg_stat_user_tables "
        "WHERE relname = 'ca_settlements';")) for c in (old, new)}
    wal = {c.port: c.wal for c in (old, new)}
    case('SAVED two settlement row versions per settled hand instead of seven',
         writes[old.port]['upd'] - writes[new.port]['upd'] >= 5 * settled
         and writes[new.port]['upd'] <= settled + 3 and writes[old.port]['ins'] == writes[new.port]['ins']
         and wal[new.port] < wal[old.port] and tuples[old.port] == tuples[new.port],
         settled_hands=settled, writes_old=writes[old.port], writes_new=writes[new.port],
         stream_wal_bytes_old=wal[old.port], stream_wal_bytes_new=wal[new.port], rows=tuples)

    # The guard still refuses every jump it refused; the named jump only for the named row.
    probes = {
        'open -> final without the setting': ("UPDATE public.ca_settlements SET state='final' WHERE id = $1;", None),
        'open -> validated': ("UPDATE public.ca_settlements SET state='validated' WHERE id = $1;", None),
        'open -> final with another row named': ("SELECT set_config('app.ca_settlement_one_write', gen_random_uuid()::text, true); "
                                                 "UPDATE public.ca_settlements SET state='final' WHERE id = $1;", None),
        'final -> failed': ("UPDATE public.ca_settlements SET state='final' WHERE id = $1;", 'final'),
        'failed -> final even when named': ("SELECT set_config('app.ca_settlement_one_write', $1::text, true); "
                                            "UPDATE public.ca_settlements SET state='final' WHERE id = $1;", 'failed'),
    }
    refused = {}
    for label, (stmt, start) in probes.items():
        sql = ("BEGIN; INSERT INTO public.ca_settlements (id, settlement_type, external_ref, state) "
               f"VALUES ('00000000-0000-4000-8000-00000000ffff', 'probe', 'probe', '{start or 'open'}'); "
               + (stmt.replace('$1', "'00000000-0000-4000-8000-00000000ffff'")
                  if label != 'final -> failed'
                  else "UPDATE public.ca_settlements SET state='failed' WHERE id = '00000000-0000-4000-8000-00000000ffff';")
               + " ROLLBACK;")
        refused[label] = new.psql(sql, check=False).returncode != 0
    allowed = new.psql("BEGIN; INSERT INTO public.ca_settlements (id, settlement_type, external_ref) "
                       "VALUES ('00000000-0000-4000-8000-00000000fffe', 'probe', 'probe2'); "
                       "SELECT set_config('app.ca_settlement_one_write', '00000000-0000-4000-8000-00000000fffe', true); "
                       "UPDATE public.ca_settlements SET state='final' WHERE id = '00000000-0000-4000-8000-00000000fffe'; "
                       "ROLLBACK;", check=False).returncode == 0
    case('GUARD refuses every jump it refused; admits only the named forward jump',
         all(refused.values()) and allowed, refused=refused, named_jump_admitted=allowed)
    results['passed'] = all(x['ok'] for x in results['cases'])
finally:
    for c in (old, new):
        if c:
            c.stop()
    (OUT / 'results.json').write_text(json.dumps(results, indent=2, default=str))

print(json.dumps({'passed': results['passed'], 'cases': len(results['cases'])}))
raise SystemExit(0 if results['passed'] else 1)
