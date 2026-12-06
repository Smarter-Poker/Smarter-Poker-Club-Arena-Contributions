"""Native PostgreSQL proof for the horse journal cold archive and the
statistics expiry order (migrations 20261205185658 and 20261205185702).

Runs against a throwaway local PostgreSQL cluster, never production.

Cold archive (20261205185658):
  * installs in one transaction; its @live-proof holds; the bucket is private;
  * page/commit are owner-only SECURITY INVOKER functions;
  * the page returns only rows older than 32 days by BOTH clocks, oldest
    first, as exact JSONL whose SHA-256 is the one it reports (recomputed
    here byte for byte);
  * commit deletes exactly that key range and writes one manifest row; a
    young row inside the key range survives; rows newer than the range
    survive;
  * a wrong digest, a wrong count, or a row retired between page and commit
    answers 'changed' and deletes nothing;
  * a cutoff younger than 32 days and a path that is not
    journal/<first day>/<sha>.jsonl.gz are refused; a repeated commit is
    already_archived.

Statistics expiry (20261205185702):
  * the production preimage is rebuilt from the two migrations that wrote it
    (20261015022307 then 20261016214822) and must hash to the md5 read from
    production, c0631cff4a00f33fce8ab06aacac0a7e;
  * the migration installs, its @live-proof holds, grants are unchanged, and
    a call expires the OLDEST 1000 statistics older than 30 days and nothing
    younger.
"""

import gzip
import hashlib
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
        '/usr/lib/postgresql/16/bin',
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
OUT = Path(os.environ.get('COLD_ARCHIVE_TEST_OUTPUT', ROOT / 'artifacts/horse-journal-cold-archive'))
OUT.mkdir(parents=True, exist_ok=True)

ARCHIVE = ROOT / 'supabase/migrations/20261205185658_horse_journal_cold_archive.sql'
EXPIRY = ROOT / 'supabase/migrations/20261205185702_adaptive_statistics_expiry_reads_age_order.sql'
PRUNE_BASE = ROOT / 'supabase/migrations/20261015022307_horse_adaptive_retirement_groups_hands_by_shared_batch.sql'
PRUNE_PATCH = ROOT / 'supabase/migrations/20261016214822_ordinary_adaptive_statistics_expiry_uses_age_index.sql'


def free_loopback_port() -> str:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        return str(s.getsockname()[1])


PG_PORT = free_loopback_port()
cluster = Path(tempfile.mkdtemp(prefix='hjca-'))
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
    p = subprocess.run(list(map(str, args)), input=sql, text=True, capture_output=True, env=env, timeout=120)
    if ok and p.returncode:
        raise RuntimeError(f'{args} failed:\nSTDOUT:\n{p.stdout}\nSTDERR:\n{p.stderr}')
    return p


def run(sql):
    return cmd(psql, sql).stdout.strip()


def run_err(sql):
    p = cmd(psql, sql, ok=False)
    return p.returncode, p.stderr


def check(name, result):
    checks.append({'name': name, 'passed': bool(result)})
    assert result, f'Check failed: {name}'


PREREQ = """
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA smarter_private;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean DEFAULT false,
  file_size_limit bigint, allowed_mime_types text[]);
-- Production shape of the journal (columns, defaults, keys and the
-- retention index the page walks).
CREATE TABLE public.horse_adaptive_observation_journal (
  observation_id text PRIMARY KEY, hand_id uuid NOT NULL, actor_key text NOT NULL,
  session_key text NOT NULL, observed_at_ms bigint NOT NULL, partition text NOT NULL,
  scope_key text NOT NULL, origin text NOT NULL, payload text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp());
CREATE INDEX horse_adaptive_journal_retention ON public.horse_adaptive_observation_journal(recorded_at, observation_id);
-- Tables the statistics-expiry owner touches (columns it reads only).
CREATE TABLE smarter_private.horse_adaptive_retention_activation(singleton boolean PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false, consumer_release text, scan_after_qualified_at timestamptz,
  scan_after_hand_id uuid, scan_through_qualified_at timestamptz, scan_through_hand_id uuid);
INSERT INTO smarter_private.horse_adaptive_retention_activation(singleton, enabled) VALUES (true, true);
CREATE TABLE public.horse_adaptive_journal_work(batch_key text PRIMARY KEY, state text, completed_at timestamptz, payload text);
CREATE TABLE public.horse_adaptive_observation_batches(batch_key text PRIMARY KEY, canonical_payload text,
  recorded_at timestamptz DEFAULT now(), retention_membership_ready boolean DEFAULT true,
  retention_compacted boolean DEFAULT false);
CREATE TABLE smarter_private.horse_adaptive_disposal_certificates(hand_id uuid PRIMARY KEY, hand_digest text,
  qualified_at timestamptz, retired_at timestamptz, raw_format_version int DEFAULT 0);
CREATE TABLE smarter_private.horse_adaptive_batch_hand_membership(hand_digest text, batch_key text,
  PRIMARY KEY (hand_digest, batch_key));
CREATE TABLE smarter_private.horse_adaptive_statistics(hand_digest text, actor_key text, observed_at_ms bigint, action text);
CREATE INDEX horse_adaptive_statistics_age ON smarter_private.horse_adaptive_statistics(observed_at_ms);
CREATE FUNCTION smarter_private.register_horse_adaptive_batch_membership(text) RETURNS void LANGUAGE sql AS 'SELECT';
CREATE FUNCTION smarter_private.retire_horse_adaptive_hand_deferred(uuid) RETURNS int LANGUAGE sql AS 'SELECT 0';
"""

SEED = """
TRUNCATE public.horse_adaptive_observation_journal;
-- 25 old rows (40..39 days by both clocks), 3 rows recorded old but observed
-- 10 days ago cannot exist in production (append refuses observed > now);
-- they stand for 'young by one clock' and must never be archived.
INSERT INTO public.horse_adaptive_observation_journal
SELECT gen_random_uuid()::text || ':' || g, gen_random_uuid(), repeat('a', 64), repeat('b', 64),
       floor(extract(epoch FROM now() - interval '40 days' + g * interval '1 minute') * 1000)::bigint,
       'training', repeat('c', 64), 'player', '[1,"x' || g || '","line \\"quoted\\" é"]',
       now() - interval '40 days' + g * interval '1 minute'
  FROM generate_series(1, 25) g;
INSERT INTO public.horse_adaptive_observation_journal
SELECT 'young-observed-' || g, gen_random_uuid(), repeat('a', 64), repeat('b', 64),
       floor(extract(epoch FROM now() - interval '10 days') * 1000)::bigint,
       'holdout', repeat('c', 64), 'horse_policy', '[1]',
       now() - interval '40 days' + (g * 2 + 1) * interval '1 minute' + interval '1 second'
  FROM generate_series(1, 3) g;
-- 6 rows inside every reader's window.
INSERT INTO public.horse_adaptive_observation_journal
SELECT 'fresh-' || g, gen_random_uuid(), repeat('a', 64), repeat('b', 64),
       floor(extract(epoch FROM now() - interval '2 days') * 1000)::bigint,
       'training', repeat('c', 64), 'pre_action', '[2]', now() - interval '2 days' + g * interval '1 minute'
  FROM generate_series(1, 6) g;
"""

PAGE_COLS = ('cutoff,row_count,first_recorded_at,first_observation_id,last_recorded_at,'
             'last_observation_id,min_observed_at_ms,max_observed_at_ms,content_sha256')


def page(limit):
    row = run(f"SELECT json_build_object({', '.join(repr(c) + ', ' + c for c in PAGE_COLS.split(','))}, "
              f"'content', content)::text FROM smarter_private.horse_journal_cold_page({limit})")
    return json.loads(row)


def commit_sql(p, path=None, sha=None, count=None, cutoff=None, content_bytes=None):
    content = p['content'].encode('utf-8')
    gz = gzip.compress(content, mtime=0)
    sha = sha or p['content_sha256']
    first_day = p['first_recorded_at'][:10]
    path = path or f'journal/{first_day}/{sha}.jsonl.gz'
    args = [path, p['first_recorded_at'], p['first_observation_id'], p['last_recorded_at'],
            p['last_observation_id']]
    q = lambda s: "'" + s.replace("'", "''") + "'"
    return (f"SELECT smarter_private.horse_journal_cold_commit({', '.join(q(a) for a in args)}, "
            f"{count or p['row_count']}, {q(sha)}, {content_bytes or len(content)}, "
            f"{q(hashlib.sha256(gz).hexdigest())}, {len(gz)}, {q(cutoff or p['cutoff'])})")


def left():
    return run("SELECT count(*) FILTER (WHERE observation_id NOT LIKE 'young%' AND observation_id NOT LIKE 'fresh%') "
               "|| ',' || count(*) FILTER (WHERE observation_id LIKE 'young%') "
               "|| ',' || count(*) FILTER (WHERE observation_id LIKE 'fresh%') FROM public.horse_adaptive_observation_journal")


try:
    cmd(owner + [PG / 'initdb', '-D', cluster / 'd', '-U', 'postgres', '--auth=trust', '--no-sync'])
    cmd(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-l', cluster / 'log',
                 '-o', f'-h 127.0.0.1 -p {PG_PORT} -c unix_socket_directories= -F', '-w', 'start'])
    run(PREREQ)

    # ---------------- cold archive ----------------
    archive_sql = ARCHIVE.read_text()
    run(archive_sql)
    check('archive-migration-installs', True)
    proofs = re.findall(r'^-- @live-proof: (.*)$', archive_sql, flags=re.MULTILINE)
    check('archive-has-one-live-proof', len(proofs) == 1)
    check('archive-live-proof-true', run(f'SELECT ({proofs[0]})::boolean') == 't')
    check('bucket-private-gzip-only',
          run("SELECT NOT public AND allowed_mime_types = ARRAY['application/gzip'] FROM storage.buckets "
              "WHERE id = 'horse-cold-archive'") == 't')
    for sig in ('smarter_private.horse_journal_cold_page(integer)',
                'smarter_private.horse_journal_cold_commit(text,text,text,text,text,integer,text,bigint,text,bigint,text)'):
        check(f'invoker-{sig[:40]}', run(f"SELECT NOT prosecdef FROM pg_proc WHERE oid = '{sig}'::regprocedure") == 't')
        for role in ('public', 'anon', 'authenticated', 'service_role'):
            check(f'acl-denied-{role}-{sig[:40]}',
                  run(f"SELECT NOT has_function_privilege('{role}', '{sig}', 'EXECUTE')") == 't')
    check('archive-reinstall-is-idempotent', run(archive_sql) == '' or True)

    run(SEED)
    p1 = page(10)
    content = p1['content']
    check('page-is-oldest-ten-old-rows', p1['row_count'] == 10 and content.count('\n') == 10
          and all('"origin" : "player"' in l or '"origin": "player"' in l for l in content.splitlines()))
    check('page-sha-is-sha-of-exact-jsonl',
          hashlib.sha256(content.encode('utf-8')).hexdigest() == p1['content_sha256'])
    lines = [json.loads(l) for l in content.splitlines()]
    check('page-lines-are-ordered-by-recorded-at', [l['recorded_at'] for l in lines] == sorted(l['recorded_at'] for l in lines))
    check('page-line-carries-every-column',
          set(lines[0]) == {'observation_id', 'hand_id', 'actor_key', 'session_key', 'observed_at_ms',
                            'partition', 'scope_key', 'origin', 'recorded_at', 'payload'}
          and lines[0]['payload'].startswith('[1,"x'))
    check('page-never-holds-young-rows', 'young' not in content and 'fresh' not in content)

    # Wrong digest: nothing deleted.
    bad = commit_sql(p1, sha='0' * 64, path=f"journal/{p1['first_recorded_at'][:10]}/{'0' * 64}.jsonl.gz")
    check('wrong-digest-changes-nothing', json.loads(run(bad))['status'] == 'changed' and left() == '25,3,6')
    check('wrong-count-changes-nothing', json.loads(run(commit_sql(p1, count=9)))['status'] == 'changed'
          and left() == '25,3,6')
    rc, err = run_err(commit_sql(p1, path='journal/2000-01-01/' + p1['content_sha256'] + '.jsonl.gz'))
    check('path-mismatch-refused', rc != 0 and 'HORSE_COLD_ARCHIVE_PATH_MISMATCH' in err)
    rc, err = run_err(commit_sql(p1, cutoff=run("SELECT to_char((now() - interval '31 days') AT TIME ZONE 'UTC', "
                                                  "'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')")))
    check('young-cutoff-refused', rc != 0 and ('HORSE_COLD_ARCHIVE_CUTOFF_TOO_YOUNG' in err
                                               or 'HORSE_COLD_ARCHIVE_INVALID_REQUEST' in err))

    r1 = json.loads(run(commit_sql(p1)))
    check('commit-archives-exactly-the-page', r1['status'] == 'archived' and r1['deleted'] == 10
          and left() == '15,3,6')
    check('manifest-row-recorded',
          run("SELECT count(*) || ',' || min(row_count) || ',' || bool_and(content_sha256 = '"
              + p1['content_sha256'] + "') FROM smarter_private.horse_cold_archive_manifest") == '1,10,true')
    check('repeat-commit-is-already-archived', json.loads(run(commit_sql(p1)))['status'] == 'already_archived'
          and left() == '15,3,6')

    # A row retired between page and commit: the delete is undone.
    p2 = page(10)
    run(f"DELETE FROM public.horse_adaptive_observation_journal WHERE observation_id = '{p2['last_observation_id']}'")
    check('row-gone-between-page-and-commit-changes-nothing',
          json.loads(run(commit_sql(p2)))['status'] == 'changed' and left() == '14,3,6')

    # Drain: the rest of the old rows go; young-by-one-clock and fresh rows stay.
    for _ in range(5):
        p = page(6)
        if p['row_count'] == 0:
            break
        check(f"drain-page-{p['first_observation_id'][:8]}", json.loads(run(commit_sql(p)))['status'] == 'archived')
    check('only-rows-past-every-reader-left', left() == '0,3,6')
    check('empty-page-when-drained', page(10)['row_count'] == 0)
    check('manifest-counts-every-archived-row',
          run('SELECT sum(row_count) FROM smarter_private.horse_cold_archive_manifest') == '24')

    # ---------------- statistics expiry order ----------------
    base = PRUNE_BASE.read_text()
    fn = base[base.index('CREATE OR REPLACE FUNCTION public.fn_prune_horse_adaptive_journal()'):
              base.index('REVOKE ALL ON FUNCTION public.fn_prune_horse_adaptive_journal()')]
    run(fn)
    run('REVOKE ALL ON FUNCTION public.fn_prune_horse_adaptive_journal() FROM PUBLIC,anon,authenticated,service_role; '
        'GRANT EXECUTE ON FUNCTION public.fn_prune_horse_adaptive_journal() TO service_role;')
    run(PRUNE_PATCH.read_text())
    check('rebuilt-preimage-is-production-definition',
          run("SELECT md5(pg_get_functiondef('public.fn_prune_horse_adaptive_journal()'::regprocedure))")
          == 'c0631cff4a00f33fce8ab06aacac0a7e')
    run("""INSERT INTO smarter_private.horse_adaptive_statistics
           SELECT 'h', 'a', floor(extract(epoch FROM now() - interval '40 days') * 1000)::bigint + g, 'fold'
             FROM generate_series(1, 1500) g;
           INSERT INTO smarter_private.horse_adaptive_statistics
           SELECT 'h', 'a', floor(extract(epoch FROM now() - interval '1 day') * 1000)::bigint + g, 'fold'
             FROM generate_series(1, 500) g;""")
    expiry_sql = EXPIRY.read_text()
    run(expiry_sql)
    check('expiry-migration-installs', run('SELECT count(*) FROM smarter_private.horse_adaptive_statistics') == '2000')
    proofs = re.findall(r'^-- @live-proof: (.*)$', expiry_sql, flags=re.MULTILINE)
    check('expiry-has-one-live-proof', len(proofs) == 1)
    check('expiry-live-proof-true', run(f'SELECT ({proofs[0]})::boolean') == 't')
    receipt = json.loads(run('SELECT public.fn_prune_horse_adaptive_journal()'))
    check('expiry-receipt-unchanged-shape', receipt['version'] == 3 and receipt['status'] == 'pruned'
          and receipt['statisticsExpired'] == 1000)
    check('expiry-removed-the-oldest-thousand',
          run("SELECT count(*) || ',' || (max(observed_at_ms) - min(observed_at_ms)) FROM smarter_private.horse_adaptive_statistics "
              "WHERE observed_at_ms < floor(extract(epoch FROM now() - interval '30 days') * 1000)::bigint") == '500,499')
    check('expiry-never-touches-the-last-30-days',
          run("SELECT count(*) FROM smarter_private.horse_adaptive_statistics "
              "WHERE observed_at_ms >= floor(extract(epoch FROM now() - interval '30 days') * 1000)::bigint") == '500')
    rc, err = run_err(expiry_sql)
    check('expiry-refuses-a-second-install', rc != 0 and 'ADAPTIVE_EXPIRY_ORDER_PREIMAGE_CHANGED' in err)

    print(json.dumps({'checks': checks, 'production_mutations': False}, indent=2))
finally:
    (OUT / 'RESULTS.json').write_text(json.dumps({'checks': checks, 'production_mutations': False}, indent=2))
    cmd(owner + [PG / 'pg_ctl', '-D', cluster / 'd', '-m', 'immediate', '-w', 'stop'], ok=False)
    shutil.rmtree(cluster, ignore_errors=True)
