#!/usr/bin/env python3
"""The live-table guards reach smarter_private (incidents 77e30480, 84a55549, 153d749a, 816b36a9).

Native proof, on a throwaway PostgreSQL, of the two migrations written after
the 2026-12-02 22:40 UTC probe that ran DROP/CREATE TRIGGER on
smarter_private.hand_submission_dispositions and then a 35 s query in the same
transaction:

  *_a_manual_session_never_locks_smarter_private.sql
  *_the_writer_lock_sentinel_guards_every_schema_and_ends_an_idl.sql

The 2026-11-19 guard migration is installed exactly as written, then both new
files exactly as written, by a superuser (as test-manual-ddl-guard-postgres.py
does). Every case runs as the login role postgres through TCP.

Cases:
  * the probe itself, replayed statement by statement with a live reader on
    the table and lock_timeout 30 s, is refused at its DROP TRIGGER at once
    and never queues a lock;
  * manual CREATE TRIGGER, ALTER TABLE, CREATE INDEX and DROP INDEX on a
    smarter_private table are refused before their lock;
  * dynamic DDL that does not spell the table is refused by the
    ddl_command_end backstop;
  * a manual CREATE TABLE in smarter_private, a trigger on a table that is not
    live whose FUNCTION lives in smarter_private, and CREATE INDEX
    CONCURRENTLY still work; the public rules answer exactly as before;
  * the applier's bound transaction installs a trigger on a smarter_private
    table, and its no-op ADD COLUMN IF NOT EXISTS is refused before the lock;
  * the sentinel cancels an active holder and terminates an idle one on
    smarter_private tables, and leaves alone a holder nobody waits on and a
    holder in a schema this project does not own.

Prints "PASS  every smarter_private guard assertion held" and writes evidence JSON.
"""
from pathlib import Path
import argparse, json, os, re, shutil, socket, subprocess, sys, tempfile, time

R = Path(__file__).resolve().parents[2]
MIGRATIONS = R / 'supabase/migrations'
GUARD = MIGRATIONS / '20261119053515_a_manual_session_never_locks_the_live_tables.sql'
APPLIER = R / 'scripts/ci/apply-recorded-migration.mjs'
BINDER = R / 'scripts/ci/migration-session-identity.mjs'


def one(pattern):
    found = sorted(MIGRATIONS.glob(pattern))
    assert len(found) == 1, f'{pattern}: {found}'
    return found[0]


FIXTURE = r"""
CREATE ROLE postgres LOGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
ALTER DATABASE postgres OWNER TO postgres;
CREATE SCHEMA smarter_private AUTHORIZATION postgres;
CREATE SCHEMA supabase_migrations;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id integer);
GRANT USAGE ON SCHEMA auth TO postgres;
GRANT ALL ON auth.users TO postgres;
CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text, statements text[]);
GRANT USAGE ON SCHEMA supabase_migrations TO postgres;
GRANT ALL ON supabase_migrations.schema_migrations TO postgres;
GRANT ALL ON SCHEMA public TO postgres;
INSERT INTO supabase_migrations.schema_migrations VALUES ('20261001000000', 'an_earlier_migration', ARRAY['SELECT 1;']);
SET ROLE postgres;
CREATE TABLE public.tournaments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), is_pko boolean DEFAULT false);
CREATE TABLE public.tables (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.hand_history (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, created_at timestamptz);
CREATE TABLE public.scratch_notes (id integer);
CREATE TABLE public.ca_writer_lock_sentinel_cancels (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, cancelled_at timestamptz NOT NULL DEFAULT now(), pid integer,
  usename text, application_name text, lock_mode text, relation text, xact_age interval, waiting boolean,
  blocked integer, cancelled boolean, query text);
CREATE TABLE public.financial_alerts (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, severity text, source text,
  message text, context jsonb, resolved boolean NOT NULL DEFAULT false);
RESET ROLE;
"""

AFTER = r"""
SET ROLE postgres;
CREATE TABLE smarter_private.hand_submission_dispositions (table_id uuid, hand_number bigint, disposition text, submission_id uuid);
CREATE INDEX hand_submission_dispositions_table_idx ON smarter_private.hand_submission_dispositions (table_id);
CREATE TABLE smarter_private.hand_continuations (table_id uuid, hand_number bigint);
CREATE TABLE smarter_private.f06_hand_permits (table_id uuid, hand_number bigint);
CREATE FUNCTION smarter_private.fn_trg_noop() RETURNS trigger LANGUAGE plpgsql AS $t$ BEGIN RETURN NEW; END $t$;
RESET ROLE;
"""

HSD = 'smarter_private.hand_submission_dispositions'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pg-bin', type=Path, default=Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/16/bin')))
    ap.add_argument('--out', type=Path, default=R / 'artifacts/manual-ddl-guard/smarter-private-evidence.json')
    a = ap.parse_args()
    pg = a.pg_bin
    if not (pg / 'initdb').exists():
        sys.exit(f'FAIL  no PostgreSQL at {pg}')
    registry = one('*_a_manual_session_never_locks_smarter_private.sql')
    sentinel = one('*_the_writer_lock_sentinel_guards_every_schema_and_ends_an_idl.sql')
    root = os.geteuid() == 0
    as_server = ['runuser', '-u', 'postgres', '--'] if root else []
    work = Path(tempfile.mkdtemp(prefix='smarter-private-guard-'))
    if root:
        shutil.chown(work, 'postgres', 'postgres')
    data = work / 'data'
    s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    env.update(PGHOST='127.0.0.1', PGPORT=str(port), PGDATABASE='postgres', PGSSLMODE='disable')
    cases = {}
    sessions = []

    def run(cmd, **kw):
        return subprocess.run([str(c) for c in cmd], text=True, capture_output=True, env=env, timeout=120, **kw)

    def psql(sql, user='postgres', app='Supavisor', stop=True):
        f = work / f'q{len(cases)}-{time.monotonic_ns()}.sql'
        f.write_text(sql)
        if root:
            shutil.chown(f, 'postgres', 'postgres')
        e = dict(env, PGUSER=user, PGAPPNAME=app)
        t0 = time.monotonic()
        x = subprocess.run([str(pg / 'psql'), '-XAtq', '-v', f'ON_ERROR_STOP={1 if stop else 0}', '-f', str(f)],
                           text=True, capture_output=True, env=e, timeout=120)
        return x.returncode, x.stdout.strip(), x.stderr.strip(), time.monotonic() - t0

    def su(sql):
        code, out, err, _ = psql(sql, user='supabase_admin', app='fixture')
        assert code == 0, err
        return out

    def check(name, ok, detail):
        cases[name] = {'ok': bool(ok), 'detail': detail}
        print(('ok    ' if ok else 'FAIL  ') + name + ('' if ok else f'  {detail}'))

    def refused(name, sql, needle, app='Supavisor', fast=True, stop=True):
        code, out, err, secs = psql(sql, app=app, stop=stop)
        ok = (code != 0 or not stop) and needle in err and (not fast or secs < 3)
        check(name, ok, {'exit': code, 'seconds': round(secs, 3), 'error': err[-600:]})
        return err

    def allowed(name, sql, app='Supavisor'):
        code, out, err, secs = psql(sql, app=app)
        check(name, code == 0, {'exit': code, 'seconds': round(secs, 3), 'error': err[-600:]})

    def session(app, sql, state):
        """A psql session left open on `sql`, once pg_stat_activity shows it in `state`."""
        e = dict(env, PGUSER='postgres', PGAPPNAME=app)
        p = subprocess.Popen([str(pg / 'psql'), '-XAtq'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True, env=e)
        sessions.append(p)
        p.stdin.write(sql + '\n'); p.stdin.flush()
        for _ in range(100):
            if su(f"SELECT count(*) FROM pg_stat_activity WHERE application_name='{app}' AND {state}") == '1':
                return p
            time.sleep(0.1)
        raise AssertionError(f'{app} never reached: {state}')

    def gone(app):
        for _ in range(100):
            if su(f"SELECT count(*) FROM pg_stat_activity WHERE application_name='{app}'") == '0':
                return True
            time.sleep(0.1)
        return False

    def close(p):
        try:
            p.stdin.write('ROLLBACK;\n\\q\n'); p.stdin.flush()
        except (BrokenPipeError, OSError):
            pass
        try:
            p.wait(10)
        except subprocess.TimeoutExpired:
            p.kill()

    def applier_tx(version, slug, source):
        """The applier's owning transaction: its history template, then the real binder."""
        template = re.search(r'const historyStatement = `([\s\S]*?)`;', APPLIER.read_text()).group(1)
        tag = '$ca_file_history_' + version + '$'
        history = template.replace('${version}', version).replace('${slug}', slug).replace('${exactSQLLiteral}', tag + source + tag)
        atomic = re.sub(r'COMMIT\s*;\s*$', lambda m: history + '\nCOMMIT;', source)
        assert atomic != source
        js = ("import {bindMigrationSession} from " + json.dumps(BINDER.as_uri()) +
              "; import fs from 'node:fs'; process.stdout.write(bindMigrationSession(fs.readFileSync(0, 'utf8'), 12000));")
        x = subprocess.run(['node', '--input-type=module', '-e', js], input=atomic, text=True, capture_output=True, timeout=60)
        assert x.returncode == 0, x.stderr
        bound = x.stdout
        assert 'fn_ca_migration_applier_claim' in bound
        if int(su('SHOW server_version_num')) < 170000:
            bound = bound.replace("SET LOCAL transaction_timeout = '12000ms';", '')
        return bound

    try:
        x = run(as_server + [pg / 'initdb', '-D', data, '-U', 'supabase_admin', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
        assert x.returncode == 0, x.stderr
        with open(data / 'postgresql.conf', 'a') as conf:
            conf.write(f"\nlisten_addresses='127.0.0.1'\nport={port}\nunix_socket_directories=''\nshared_buffers='16MB'\n")
        x = run(as_server + [pg / 'pg_ctl', '-D', data, '-l', work / 'server.log', '-w', 'start'])
        assert x.returncode == 0, x.stderr + x.stdout
        version = su('SHOW server_version')
        su(FIXTURE)
        su(GUARD.read_text())
        public_before = su("SELECT smarter_private.fn_ca_live_tables_named('ALTER TABLE tables ADD x int; CREATE INDEX i ON public.hand_history(id); ALTER TABLE club_tables ADD y int')::text")
        su(AFTER)

        # Before: the 2026-11-19 guard does not see smarter_private at all.
        code, out, err, secs = psql(f"BEGIN;\nDROP TRIGGER IF EXISTS t ON {HSD};\nROLLBACK;")
        check('before these migrations a manual DROP TRIGGER on a smarter_private table is NOT refused (the incident)',
              code == 0, {'exit': code, 'error': err[-300:]})

        su(registry.read_text())
        su(sentinel.read_text())
        check('both migrations install exactly as written',
              su("SELECT count(*) FROM smarter_private.ca_live_schemas WHERE nspname='smarter_private'") == '1'
              and su("SELECT count(*) FROM pg_event_trigger WHERE evtname LIKE 'ca_live_tables_refuse_manual_ddl%' AND evtenabled='O'") == '2'
              and su("SELECT position('pg_terminate_backend' IN pg_get_functiondef('public.fn_ca_writer_lock_sentinel(integer)'::regprocedure)) > 0") == 't',
              'registry row, two event triggers, the every-schema sentinel')

        named = {
            f'DROP TRIGGER IF EXISTS t ON {HSD}': '{' + HSD + '}',
            'create trigger t after insert on "smarter_private" . "Hand_Submission_Dispositions" for each row execute function smarter_private.fn_trg_noop()': '{' + HSD + '}',
            'CREATE TRIGGER t AFTER INSERT ON public.scratch_notes FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_trg_noop()': '{}',
            'DROP INDEX smarter_private.hand_submission_dispositions_table_idx': '{smarter_private.hand_submission_dispositions_table_idx}',
            'ALTER TABLE smarter_private.not_created_yet ADD x int': '{}',
            f'-- {HSD}\nALTER TABLE scratch_notes /* {HSD} */ ADD y int': '{}',
            'ALTER TABLE not_smarter_private.hand_continuations ADD x int': '{}',
            'ALTER TABLE smarter_private.f06_hand_permits ADD x int; ALTER TABLE smarter_private.hand_continuations ADD y int; ALTER TABLE tables ADD z int':
                '{public.tables,smarter_private.f06_hand_permits,smarter_private.hand_continuations}',
        }
        got = {q: su("SELECT smarter_private.fn_ca_live_tables_named($q$" + q + "$q$)::text") for q in named}
        check('every existing relation of a live schema is named with its schema; a function, a comment and a missing relation are not', got == named, got)
        public_after = su("SELECT smarter_private.fn_ca_live_tables_named('ALTER TABLE tables ADD x int; CREATE INDEX i ON public.hand_history(id); ALTER TABLE club_tables ADD y int')::text")
        check('the public rule answers exactly as before', public_before == public_after == '{public.hand_history,public.tables}',
              {'before': public_before, 'after': public_after})

        # 1. The probe, replayed.
        reader = session('live-reader', f'BEGIN; SELECT count(*) FROM {HSD};', "state='idle in transaction'")
        probe = ("SET lock_timeout='30s';\nBEGIN;\n"
                 "CREATE OR REPLACE FUNCTION smarter_private.fn_trg_disposition_close_unreachable_alert() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$;\n"
                 f"DROP TRIGGER IF EXISTS trg_hand_submission_disposition_close_unreachable ON {HSD};\n"
                 f"CREATE TRIGGER trg_hand_submission_disposition_close_unreachable AFTER INSERT ON {HSD} FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_trg_disposition_close_unreachable_alert();\n"
                 "SELECT pg_sleep(35);\nCOMMIT;")
        refused('the 2026-12-02 probe is refused at its DROP TRIGGER, before any lock (reader holds ACCESS SHARE, lock_timeout 30s)',
                probe, f'live-table DDL refused: DROP TRIGGER names {HSD}')
        refused('a manual CREATE TRIGGER on a smarter_private table is refused before its lock',
                f"SET lock_timeout='30s';\nCREATE TRIGGER t AFTER INSERT ON {HSD} FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_trg_noop();",
                f'live-table DDL refused: CREATE TRIGGER names {HSD}')
        refused('a manual ALTER TABLE on a smarter_private table is refused before its lock',
                f"SET lock_timeout='30s';\nALTER TABLE {HSD} ADD COLUMN manual_added integer;",
                f'live-table DDL refused: ALTER TABLE names {HSD}')
        refused('a manual CREATE INDEX on a smarter_private table is refused before its lock',
                f"SET lock_timeout='30s';\nCREATE INDEX manual_idx ON {HSD} (hand_number);",
                f'live-table DDL refused: CREATE INDEX names {HSD}')
        refused('a manual DROP INDEX of a smarter_private index is refused before its lock',
                "SET lock_timeout='30s';\nDROP INDEX smarter_private.hand_submission_dispositions_table_idx;",
                'live-table DDL refused: DROP INDEX names smarter_private.hand_submission_dispositions_table_idx')
        refused('a manual ADD COLUMN IF NOT EXISTS of an existing smarter_private column is refused before its lock',
                f"SET lock_timeout='30s';\nALTER TABLE {HSD} ADD COLUMN IF NOT EXISTS disposition text;",
                f'no-op live-table DDL refused before its lock: ADD COLUMN IF NOT EXISTS names existing column {HSD}.disposition')
        waits = su("SELECT count(*) FROM pg_locks WHERE NOT granted")
        check('no lock request was ever queued behind the live reader', waits == '0', {'ungranted_locks': waits})
        close(reader)
        check('nothing the refused manual sessions sent was applied',
              su(f"SELECT count(*) FROM pg_trigger WHERE tgrelid='{HSD}'::regclass AND NOT tgisinternal") == '0'
              and su(f"SELECT count(*) FROM pg_attribute WHERE attrelid='{HSD}'::regclass AND attname='manual_added'") == '0'
              and su("SELECT count(*) FROM pg_indexes WHERE schemaname='smarter_private' AND indexname='manual_idx'") == '0'
              and su("SELECT to_regclass('smarter_private.hand_submission_dispositions_table_idx') IS NOT NULL") == 't'
              and su("SELECT to_regproc('smarter_private.fn_trg_disposition_close_unreachable_alert') IS NULL") == 't',
              'no trigger, no column, no index, no function; the existing index stands')

        # 2. The backstop.
        refused('dynamic DDL that does not spell the table is refused by the ddl_command_end backstop',
                "DO $d$ BEGIN EXECUTE 'ALTER TABLE smarter_' || 'private.hand_submission_' || 'dispositions ADD COLUMN dynamic_added integer'; END $d$;",
                f'left this session holding AccessExclusiveLock on {HSD}', fast=False)
        check('the backstop rolled the dynamic DDL back',
              su(f"SELECT count(*) FROM pg_attribute WHERE attrelid='{HSD}'::regclass AND attname='dynamic_added'") == '0', 'no column')

        # 3. What still works.
        allowed('a manual CREATE TABLE in smarter_private still works (nobody can wait on a table that did not exist)',
                'CREATE TABLE smarter_private.brand_new_notes (id integer);')
        refused('but DDL on it afterwards goes through a migration like every other smarter_private table',
                'ALTER TABLE smarter_private.brand_new_notes ADD COLUMN note text;',
                'live-table DDL refused: ALTER TABLE names smarter_private.brand_new_notes')
        allowed('a manual trigger on a table that is not live may use a smarter_private function',
                'CREATE TRIGGER scratch_noop AFTER INSERT ON public.scratch_notes FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_trg_noop();')
        allowed('CREATE INDEX CONCURRENTLY on a smarter_private table never blocks writers and still works',
                f'CREATE INDEX CONCURRENTLY hsd_hand_number_idx ON {HSD} (hand_number);')
        allowed('manual DDL on a public table that is not live still works',
                'ALTER TABLE public.scratch_notes ADD COLUMN note text;')
        refused('manual DDL on a public live table is refused exactly as before',
                'ALTER TABLE public.tournaments ADD COLUMN manual_added integer;',
                'live-table DDL refused: ALTER TABLE names public.tournaments')

        # 4. The applier.
        v1, s1 = '20991231000200', 'a_fixture_adds_a_disposition_trigger'
        src1 = ("-- Fixture: the applier adds a trigger and a column to a smarter_private table.\nBEGIN;\nSET LOCAL lock_timeout = '3s';\n"
                f"CREATE TRIGGER applier_added AFTER INSERT ON {HSD} FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_trg_noop();\n"
                f"ALTER TABLE {HSD} ADD COLUMN IF NOT EXISTS applier_if_absent integer;\nCOMMIT;\n")
        allowed('the applier\'s bound transaction installs DDL on a smarter_private table', applier_tx(v1, s1, src1))
        check('the applier\'s install changed the table',
              su(f"SELECT count(*) FROM pg_trigger WHERE tgrelid='{HSD}'::regclass AND tgname='applier_added'") == '1'
              and su(f"SELECT count(*) FROM pg_attribute WHERE attrelid='{HSD}'::regclass AND attname='applier_if_absent'") == '1',
              'trigger and column')
        src2 = ("BEGIN;\nSET LOCAL lock_timeout = '30s';\n"
                f"ALTER TABLE {HSD} ADD COLUMN IF NOT EXISTS disposition text;\nCOMMIT;\n")
        refused('the applier\'s ADD COLUMN IF NOT EXISTS of an existing smarter_private column is refused before its lock',
                applier_tx('20991231000201', 'a_fixture_redeclares_a_disposition_column', src2),
                f'no-op live-table DDL refused before its lock: ADD COLUMN IF NOT EXISTS names existing column {HSD}.disposition')

        # 5. The sentinel. LOCK TABLE is not DDL, so the guard above says nothing: this is the layer behind it.
        lock = 'BEGIN; LOCK TABLE {} IN ACCESS EXCLUSIVE MODE;'
        active = session('probe-active', lock.format(HSD) + ' SELECT pg_sleep(120);', "state='active' AND query LIKE '%pg_sleep%'")
        idle = session('probe-idle', lock.format('smarter_private.hand_continuations'), "state='idle in transaction'")
        foreign = session('probe-foreign', lock.format('auth.users') + ' SELECT pg_sleep(120);', "state='active' AND query LIKE '%pg_sleep%'")
        alone = session('probe-alone', lock.format('smarter_private.f06_hand_permits') + ' SELECT pg_sleep(120);', "state='active' AND query LIKE '%pg_sleep%'")
        w1 = session('hand-save-1', f'SELECT count(*) FROM {HSD};', "wait_event_type='Lock'")
        w2 = session('hand-save-2', 'SELECT count(*) FROM smarter_private.hand_continuations;', "wait_event_type='Lock'")
        w3 = session('auth-read', 'SELECT count(*) FROM auth.users;', "wait_event_type='Lock'")
        early = su("SELECT public.fn_ca_writer_lock_sentinel(15)->>'cancelled'")
        check('inside the ceiling the sentinel touches nobody', early == '0', early)
        time.sleep(6)
        ended = su("SELECT public.fn_ca_writer_lock_sentinel(5)->>'cancelled'")
        check('past the ceiling the sentinel ends the two smarter_private holders that keep requests waiting, and only those', ended == '2', ended)
        freed = all(su(f"SELECT count(*) FROM pg_stat_activity WHERE application_name='{w}' AND wait_event_type='Lock'") == '0'
                    for w in ('hand-save-1', 'hand-save-2'))
        for _ in range(50):
            if freed:
                break
            time.sleep(0.1)
            freed = all(su(f"SELECT count(*) FROM pg_stat_activity WHERE application_name='{w}' AND wait_event_type='Lock'") == '0'
                        for w in ('hand-save-1', 'hand-save-2'))
        check('both waiting hand saves went through', freed, 'no smarter_private waiter left')
        rows = su("SELECT string_agg(application_name || '|' || relation || '|' || lock_mode || '|' || cancelled || '|' || blocked || '|' || (query LIKE '[terminated: idle in transaction] %'), ' ; ' ORDER BY application_name) "
                  "FROM public.ca_writer_lock_sentinel_cancels")
        check('the active holder was cancelled and the idle holder terminated, each recorded with its smarter_private relation',
              rows == ('probe-active|smarter_private.hand_submission_dispositions|AccessExclusiveLock|true|1|false ; '
                       'probe-idle|smarter_private.hand_continuations|AccessExclusiveLock|true|1|true'), rows)
        signals = su("SELECT string_agg((context->>'application_name') || '=' || (context->>'signal'), ',' ORDER BY context->>'application_name') "
                     "FROM public.financial_alerts WHERE source='fn_ca_writer_lock_sentinel'")
        check('each end is raised as a warning naming the signal sent', signals == 'probe-active=cancelled,probe-idle=terminated', signals)
        check('the idle holder\'s connection is gone; the active holder kept its connection and lost only its transaction',
              gone('probe-idle')
              and su("SELECT count(*) FROM pg_stat_activity WHERE application_name='probe-active' AND state='idle in transaction (aborted)'") == '1',
              su("SELECT string_agg(application_name || ':' || state, ',') FROM pg_stat_activity WHERE application_name LIKE 'probe-%'"))
        check('a holder nobody waits on, and a holder in a schema this project does not own, are left alone',
              su("SELECT count(*) FROM pg_stat_activity WHERE application_name IN ('probe-alone','probe-foreign') AND state='active'") == '2'
              and su("SELECT count(*) FROM pg_stat_activity WHERE application_name='auth-read' AND wait_event_type='Lock'") == '1',
              su("SELECT string_agg(application_name || ':' || state, ',') FROM pg_stat_activity WHERE application_name LIKE 'probe-%'"))
        su("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name IN ('probe-alone','probe-foreign','probe-active')")
    finally:
        for p in sessions:
            try:
                p.kill()
            except OSError:
                pass
        run(as_server + [pg / 'pg_ctl', '-D', data, '-m', 'immediate', 'stop'])

    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps({'postgres': locals().get('version'), 'cases': cases}, indent=2) + '\n')
    failed = [k for k, v in cases.items() if not v['ok']]
    if failed or not cases:
        print(f'FAIL  {len(failed)} of {len(cases)} assertions failed')
        sys.exit(1)
    print('PASS  every smarter_private guard assertion held')


if __name__ == '__main__':
    main()
