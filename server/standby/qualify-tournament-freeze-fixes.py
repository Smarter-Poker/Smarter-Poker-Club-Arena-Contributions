#!/usr/bin/env python3
"""Explicit backup-only qualification; never starts or replaces the serving engine.

Source tests run in disposable, networkless containers, not the game process.
Native probes own fresh PG17 clusters, not the restored backup database. The
restored database is inspected read-only. Keep these three evidence claims apart.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

DEADLINE = time.monotonic() + 1200
COMMANDS = []
COMMANDS_LOCK = threading.Lock()
# Cap native PG17 probe concurrency to 2 during Node + Native track overlap:
# Node (--cpus 2) + 2 native probes (2 x --cpus 2) = 6/8 vCPUs peak, keeping
# 2 vCPUs headroom for the live club-arena-engine-standby + supabase_db_standby.
MAX_NATIVE_PROBE_WORKERS = 2
ACTIVE_PROCS = set()
ACTIVE_PROCS_LOCK = threading.Lock()
_CURRENT_CANCEL_EVENT = threading.local()
# Root-anchored heavy directories verified unreferenced by any qualification
# Vitest test or native PG17 probe (leading '/' ensures server/src is kept).
# Keeps /server, /server/src, /scripts/ci, /scripts/dev, /supabase, /tests/unit,
# and every satellite/f06 fixture intact while stripping client/media/mobile/build
# Root-anchored .dockerignore entries excluding unused top-level client/media/doc
# trees from Qualification.pg & fallback builds. NEVER exclude /server, /supabase,
# /scripts/ci, or /tests (or any subdirectory under them): native PG probes
# dynamically resolve fixtures across /scripts/ci/fixtures and /tests/fixtures
# (incidents 46135124209 & 46148552900, 2026-11-28).
DOCKERIGNORE_EXCLUDES = (
    '/docs',
    '/src',
    '/.github',
    '/scripts/qualification',
    '/public',
    '/art-source',
    '/design',
    '/android',
    '/ios',
    '/dist',
    '/dist-prerender',
    '/dist-native',
    '/graphify-out',
    '/scripts/ops',
)
# Qualification.node only runs focused Vitest suites under /source/server and
# never reads /scripts, /supabase, or /tests; Dockerfile-scoped ignore shrinks
# its BuildKit transfer context to ~80 MB while Qualification.pg uses .dockerignore.
NODE_DOCKERIGNORE_EXTRA_EXCLUDES = ('/scripts', '/supabase', '/tests')
# Exact archive paths extracted into scratch/source; intentionally omits
# .dockerignore'd top-level client/doc/workflow trees (src, docs, .github).
ARCHIVE_PATHS = (
    'server',
    'scripts',
    'supabase',
    'tests',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
)


def _handle_sigterm(signum, _frame):
    """Convert SIGTERM (e.g. O1/O35/O37 mid-soak yield) into SystemExit so
    main()'s finally block removes every disposable container and scratch dir."""
    raise SystemExit(128 + signum)

TESTS = [
    'src/tournament/TournamentStopRejectionOwnership.test.ts',
    'src/engine/HandSettlementAlertIdentity.test.ts',
    'src/services/supabase/handHistory.test.ts',
    'src/tournament/TournamentMoveManagerBoundary.test.ts',
    'src/tournament/tournamentSeatMoveRpc.test.ts',
    'src/engine/AnUnstartedHandReleasesItsPermit.test.ts',
]
MERGES = ['f7e02db7b7aeb57c66b2a3c84f47187bfc562b57',
          'd8642fb91a100ea6e271f1aaa8d8bcbbb3bfe1ca',
          '80ad6eae5ba10d8d1b8d93c1707b0cfe090401b9',
          'a23d08866304811ed82aa8feb0072e510ba3e1aa']
ENGINE = 'club-arena-engine-standby'
DATABASE = 'supabase_db_standby'
NETWORK = 'supabase_network_standby'
MIGRATION = 'supabase/migrations/20261106160107_a_stopped_bank_capture_retains_its_acknowledged_preparation_.sql'
READBACK = """BEGIN READ ONLY;
SELECT json_build_object('definitionMd5',md5(pg_get_functiondef(oid)),
 'bodyMd5',md5(prosrc),'owner',pg_get_userbyid(proowner),'acl',proacl::text,
 'securityDefiner',prosecdef,'config',proconfig)
FROM pg_proc WHERE oid=to_regprocedure('smarter_private.f06_mixed_custody_snapshot(uuid,uuid,jsonb)');
ROLLBACK;"""


LOG_TAIL_LINES = 40
LOG_TAIL_BYTES = 6000


def log_tail(path, lines=LOG_TAIL_LINES, limit=LOG_TAIL_BYTES):
    """The last lines of a step's log, bounded, for the report and the job log."""
    try:
        text = Path(path).read_text(errors='replace')
    except OSError as error:
        return f'(log unreadable: {error})'
    return '\n'.join(text.splitlines()[-lines:])[-limit:]


def cancel_active_subprocesses(grace_seconds=3.0):
    """Terminate all active tracked Popen subprocesses (including docker build) immediately on fail-fast."""
    with ACTIVE_PROCS_LOCK:
        procs = list(ACTIVE_PROCS)
    for proc in procs:
        try:
            if proc.poll() is None:
                proc.terminate()
        except OSError:
            pass
    deadline = time.monotonic() + grace_seconds
    for proc in procs:
        remaining = max(0.0, deadline - time.monotonic())
        try:
            proc.wait(timeout=remaining)
        except subprocess.TimeoutExpired:
            try:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=1.0)
            except (OSError, subprocess.TimeoutExpired):
                pass
        except OSError:
            pass


def run(argv, *, cwd=None, log=None, timeout=1800, cancel_event=None):
    effective_cancel = (
        cancel_event
        if cancel_event is not None
        else getattr(_CURRENT_CANCEL_EVENT, 'event', None)
    )
    if effective_cancel is not None and effective_cancel.is_set():
        raise RuntimeError('qualification cancelled by sibling failure')
    timeout = min(timeout, DEADLINE - time.monotonic())
    if timeout <= 0:
        raise RuntimeError('qualification exceeded its 20-minute total execution budget')
    with COMMANDS_LOCK:
        COMMANDS.append({'argv': argv, 'cwd': str(cwd) if cwd else None})

    def _register(proc):
        with ACTIVE_PROCS_LOCK:
            ACTIVE_PROCS.add(proc)
        if effective_cancel is not None and effective_cancel.is_set():
            try:
                if proc.poll() is None:
                    proc.terminate()
            except OSError:
                pass

    def _unregister(proc):
        with ACTIVE_PROCS_LOCK:
            ACTIVE_PROCS.discard(proc)

    if log:
        with open(log, 'w') as stream:
            proc = subprocess.Popen(argv, cwd=cwd, stdout=stream, stderr=subprocess.STDOUT)
            _register(proc)
            try:
                try:
                    rc = proc.wait(timeout=timeout)
                except subprocess.TimeoutExpired as error:
                    try:
                        proc.kill()
                        proc.wait(timeout=5)
                    except (OSError, subprocess.TimeoutExpired):
                        pass
                    stream.flush()
                    raise RuntimeError(
                        f'{error}; last lines of {Path(log).name}:\n' + log_tail(log)
                    ) from error
                if rc != 0:
                    # A FAILED STEP NAMES ITS CAUSE (2026-11-26). The report kept only
                    # "returned non-zero exit status 1" and the log stayed on the
                    # Backup host, so a refused certificate (run 45921051609) said
                    # nothing about which assertion failed.
                    stream.flush()
                    error = subprocess.CalledProcessError(rc, argv)
                    raise RuntimeError(
                        f'{error}; last lines of {Path(log).name}:\n' + log_tail(log)
                    ) from error
            finally:
                _unregister(proc)
        return ''
    proc = subprocess.Popen(
        argv, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
    )
    _register(proc)
    try:
        try:
            stdout, stderr = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                proc.kill()
                proc.communicate(timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                pass
            raise
        if proc.returncode != 0:
            raise subprocess.CalledProcessError(
                proc.returncode, argv, output=stdout, stderr=stderr
            )
        return (stdout or '').strip()
    finally:
        _unregister(proc)


def postgres_build_base(image_id):
    # Docker run accepts a local image ID. Dockerfile FROM needs a repository
    # digest, and a multi-platform index must select the backup's architecture.
    identity_format = '{{.Id}} {{.Os}}/{{.Architecture}}'
    metadata = run(['docker', 'image', 'inspect', '-f', identity_format + ' {{json .RepoDigests}}', image_id])
    inspected_id, platform, raw_digests = metadata.split(' ', 2)
    if inspected_id != image_id or not re.fullmatch(r'linux/[a-z0-9_]+', platform):
        raise RuntimeError('backup PostgreSQL image identity or platform differs')
    for reference in json.loads(raw_digests) or []:
        if re.fullmatch(r'[a-z0-9][a-z0-9./:_-]+@sha256:[0-9a-f]{64}', reference):
            resolved = run(['docker', 'image', 'inspect', '-f', identity_format, reference])
            if resolved == f'{image_id} {platform}':
                return reference, platform
    raise RuntimeError('no immutable repository digest resolves to the running backup PostgreSQL image')


def identity(sha):
    run(['systemctl', 'is-active', '--quiet', 'standby-egress-lock'])
    subnet = run(['docker', 'network', 'inspect', NETWORK, '-f',
                  '{{(index .IPAM.Config 0).Subnet}}'])
    run(['iptables', '-C', 'DOCKER-USER', '-s', subnet, '-j', 'REJECT'])
    container = json.loads(run(['docker', 'inspect', '--format',
        '[{"Id":{{json .Id}},"Image":{{json .Image}},"State":{{json .State}},'
        '"Config":{"Labels":{{json .Config.Labels}}}}]', ENGINE]))[0]
    label = container['Config']['Labels'].get('com.smarterpoker.standby.sha')
    with urllib.request.urlopen('http://127.0.0.1:18080/health', timeout=10) as response:
        health = json.load(response)
    if label != sha or health.get('releaseSha') != sha:
        raise RuntimeError('backup running SHA differs from requested qualification SHA')
    if (container['State'].get('Running') is not True
            or container['State'].get('Health', {}).get('Status', 'healthy') != 'healthy'
            or health.get('liveness') not in ('ok', 'standby')
            or not isinstance(health.get('instanceId'), str) or not health['instanceId']):
        raise RuntimeError('backup running/healthy instance identity is not proved')
    return {'releaseSha': sha, 'instanceId': health['instanceId'],
            'containerId': container['Id'], 'imageId': container['Image'],
            'running': True}


def readback():
    raw = run(['docker', 'exec', DATABASE, 'psql', '-XqAt', '-v',
               'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'postgres', '-c', READBACK])
    result = json.loads(raw)
    if result != {'definitionMd5': '77139e22bafa9d6d2d47f54ae25be663',
                  'bodyMd5': '00230601eeb8de97fafcbed4074a782d',
                  'owner': 'postgres', 'acl': '{postgres=X/postgres}',
                  'securityDefiner': True,
                  'config': ['search_path=pg_catalog, public, smarter_private']}:
        raise RuntimeError('restored stopped-bank definition or authority differs')
    return result


def needs_funded_satellite_proof(repo, sha):
    # Historical sealed revisions still use their original qualification.
    # Resolve the protected introduction, so deleting the migration or probe
    # from a later candidate cannot opt that candidate out of the new proof.
    award_migration = ('supabase/migrations/20261107190137_'
                       'a_blocked_satellite_target_releases_the_shared_finish_lane.sql')
    return introduced_by(repo, sha, award_migration, ['2524e3cd537006a011b5c57f726763feaa80529b'])


def introduced_by(repo, sha, path, prerequisites=()):
    git = ['git', '-C', str(repo)]
    introduction = run([*git, 'log', '--first-parent', '--diff-filter=A', '--format=%H',
                        'origin/main', '--', path])
    if not re.fullmatch('[0-9a-f]{40}', introduction):
        raise RuntimeError('cannot uniquely identify protected introduction: ' + path)
    for commit in (*prerequisites, introduction):
        try:
            run([*git, 'merge-base', '--is-ancestor', commit, sha])
        except subprocess.CalledProcessError as error:
            if error.returncode == 1:
                return False
            raise
    return True


def verified_satellite_thaw(result):
    if result.get('status') != 'passed':
        raise RuntimeError('satellite qualifier failed')
    races = result['races']
    if (sorted(r['case'] for r in races) != ['hold_hand_key', 'hold_row']
            or any(r[key] is not True for r in races for key in (
                'unrelated_funded_settlement', 'original_funded_recovery', 'database_removed'))
            or any(result['cleanup'][key] is not True for key in ('stopped', 'removed'))):
        raise RuntimeError('funded target isolation or cleanup proof missing')
    peak = result['peak_thaw']
    if (peak['events'], peak['tables'], peak['postcommits']) != (10, 59, 59) or not (
            0 < peak['slowestSeconds'] <= 158):
        raise RuntimeError('peak hand receipts differ from the observed footprint')
    awards = peak['concurrentResult']
    sources = awards['sources']
    if (not awards['targetId'] or len(sources) != 2
            or len({s['sourceId'] for s in sources if s['sourceId']}) != 2
            or sorted(s['qualifiers'] for s in sources) != [1, 2]
            or any(s['awards'] != 2 for s in sources)
            or any(s['targetId'] != awards['targetId'] or s['escrowClosed'] is not True
                   or s['usableAwards'] != s['awards'] or not 0 < s['elapsedSeconds'] <= 148
                   for s in sources)):
        raise RuntimeError('two funded sources did not settle usable awards into the same target')
    witness = awards['overlapWitness']
    committed = datetime.datetime.fromisoformat(witness['committedAt'])
    if (not witness['handId'] or any(
            not datetime.datetime.fromisoformat(s['beganAt']) <= committed <=
            datetime.datetime.fromisoformat(s['committedAt']) for s in sources)):
        raise RuntimeError('peak hand did not commit during both funded finish intervals')
    return peak


class _QualificationFailure:
    """Keep the initiating error before cancellation makes a sibling fail."""

    def __init__(self):
        self.lock = threading.Lock()
        self.error = None

    def record(self, error):
        with self.lock:
            if self.error is None:
                self.error = error

    def origin(self, fallback):
        with self.lock:
            return self.error if self.error is not None else fallback


def _qualification_failure(cancel_event):
    # Nested native probes share their track's cause only for the same run.
    if getattr(_CURRENT_CANCEL_EVENT, 'event', None) is cancel_event:
        inherited = getattr(_CURRENT_CANCEL_EVENT, 'failure', None)
        if inherited is not None:
            return inherited
    return _QualificationFailure()


def run_native_probes(probe_jobs, probe_containers, cancel_event=None):
    """Run native PG17 probe containers with bounded concurrency and fail-fast cancellation."""
    cancel_event = cancel_event if cancel_event is not None else threading.Event()
    failure = _qualification_failure(cancel_event)

    def _run_probe(argv, log_path):
        if cancel_event.is_set():
            return ''
        prev = getattr(_CURRENT_CANCEL_EVENT, 'event', None)
        prev_failure = getattr(_CURRENT_CANCEL_EVENT, 'failure', None)
        _CURRENT_CANCEL_EVENT.event = cancel_event
        _CURRENT_CANCEL_EVENT.failure = failure
        try:
            return run(argv, log=log_path)
        except BaseException as error:
            failure.record(error)
            cancel_event.set()
            cancel_active_subprocesses()
            raise
        finally:
            _CURRENT_CANCEL_EVENT.event = prev
            _CURRENT_CANCEL_EVENT.failure = prev_failure

    pool = ThreadPoolExecutor(max_workers=MAX_NATIVE_PROBE_WORKERS)
    try:
        futures = [pool.submit(_run_probe, argv, log_path) for argv, log_path in probe_jobs]
        for future in as_completed(futures):
            error = future.exception()
            if error is not None:
                raise failure.origin(error)
            future.result()
    except BaseException:
        # Fail fast: set cancel_event, cancel queued futures, and terminate
        # active Popen subprocesses BEFORE removing sibling containers so a
        # queued probe cannot start AFTER docker rm -f.
        cancel_event.set()
        pool.shutdown(wait=False, cancel_futures=True)
        cancel_active_subprocesses()
        for container in probe_containers:
            subprocess.run(['docker', 'rm', '-f', container], capture_output=True)
        pool.shutdown(wait=True)
        for container in probe_containers:
            subprocess.run(['docker', 'rm', '-f', container], capture_output=True)
        raise
    else:
        pool.shutdown(wait=True)


def run_qualification_tracks(node_track, native_track, all_containers, cancel_event=None):
    """Run the independent Node Vitest track and Native PG17 track concurrently.

    Both tracks run in isolated --network none containers with disjoint images,
    logs, and evidence outputs. On an 8-vCPU / 30 GiB Backup host, overlapping
    the ~35s Node build+Vitest track with the ~109s Native PG build+probes track
    saves ~35-42s per certification without weakening any assertion while
    keeping 2 vCPUs headroom for the live standby engine (2 Node + 2x2 Native =
    6/8 vCPUs). If either track fails, cancel_event fires immediately, active
    Popen subprocesses (including docker build) are terminated, and every
    disposable container across both tracks is force-removed before shutdown.
    """
    cancel_event = cancel_event if cancel_event is not None else threading.Event()
    failure = _qualification_failure(cancel_event)

    def _run_track(fn):
        if cancel_event.is_set():
            return None
        prev = getattr(_CURRENT_CANCEL_EVENT, 'event', None)
        prev_failure = getattr(_CURRENT_CANCEL_EVENT, 'failure', None)
        _CURRENT_CANCEL_EVENT.event = cancel_event
        _CURRENT_CANCEL_EVENT.failure = failure
        try:
            return fn()
        except BaseException as error:
            failure.record(error)
            cancel_event.set()
            cancel_active_subprocesses()
            raise
        finally:
            _CURRENT_CANCEL_EVENT.event = prev
            _CURRENT_CANCEL_EVENT.failure = prev_failure

    pool = ThreadPoolExecutor(max_workers=2)
    try:
        node_future = pool.submit(_run_track, node_track)
        native_future = pool.submit(_run_track, native_track)
        for future in as_completed([node_future, native_future]):
            error = future.exception()
            if error is not None:
                raise failure.origin(error)
            future.result()
        return node_future.result(), native_future.result()
    except BaseException:
        cancel_event.set()
        pool.shutdown(wait=False, cancel_futures=True)
        cancel_active_subprocesses()
        for container in all_containers:
            subprocess.run(['docker', 'rm', '-f', container], capture_output=True)
        pool.shutdown(wait=True)
        for container in all_containers:
            subprocess.run(['docker', 'rm', '-f', container], capture_output=True)
        raise
    else:
        pool.shutdown(wait=True)


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sha')
    args = parser.parse_args()
    if not re.fullmatch('[0-9a-f]{40}', args.sha):
        parser.error('exact 40-hex SHA required')
    repo = Path('/opt/club-arena')
    state = Path('/var/lib/club-arena-standby')
    before = identity(args.sha)
    for commit in MERGES:
        run(['git', '-C', str(repo), 'merge-base', '--is-ancestor', commit, args.sha])
    require_satellite_thaw = needs_funded_satellite_proof(repo, args.sha)
    tests = list(TESTS)
    if require_satellite_thaw:
        tests.extend([
            'src/tournament/aBoundaryTheAuthorityDoesNotNeedIsNotHeld.law.test.ts',
            'src/tournament/aBustFarFromTheTicketsDoesNotFreezeTheSatellite.law.test.ts',
            'src/tournament/PreparedOriginalSuccessorDrain.test.ts',
            'src/tournament/anEmptyPastStartEventIsCancelled.test.ts',
            'src/tournament/terminalDurableRequest.test.ts',
            'src/tournament/aQualifierRefusedByABreakFinishesTheBreak.law.test.ts',
            'src/tournament/StaleBreakAdoptionHeal.test.ts',
            'src/tournament/TournamentDurableBreakRecovery.test.ts',
            'src/tournament/DurableTerminalContinuation.test.ts',
            'src/aTableThatCannotBeAdmittedIsStalled.test.ts',
            'src/observability/tournamentStallExposure.test.ts',
        ])
    (state / 'qualifications').mkdir(exist_ok=True)
    output = Path(tempfile.mkdtemp(prefix=args.sha + '-', dir=state / 'qualifications'))
    scratch = output / 'scratch'
    scratch.mkdir()
    source = scratch / 'source'
    source.mkdir()
    report = {'schema': 'tournament-freeze-backup-qualification/v1', 'sha': args.sha,
              'startedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'runningBefore': before, 'passed': False,
              'scope': 'Exact-source branch tests and disposable native probes on backup host; '
                       'not failure injection into running engine or production gameplay proof',
              'migrationHistory': 'not required: schema export excludes supabase_migrations',
              'tests': tests}
    report['qualificationScriptSha256'] = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    tags = []
    containers = ['freeze-node-' + output.name, 'freeze-hand-' + output.name,
                  'freeze-f06-' + output.name, 'freeze-satellite-' + output.name, 'freeze-awards-' + output.name,
                  'freeze-feeders-' + output.name]
    prev_sigterm = signal.signal(signal.SIGTERM, _handle_sigterm)
    try:
        report['restoredFunctionBefore'] = readback()
        archive = scratch / 'source.tar'
        run(['git', '-C', str(repo), 'archive', '--format=tar', '-o', str(archive),
             args.sha, *ARCHIVE_PATHS])
        run(['tar', '-xf', str(archive), '-C', str(source)])
        report['archiveSha256'] = sha256_file(archive)
        report['migrationSha256'] = hashlib.sha256((source / MIGRATION).read_bytes()).hexdigest()
        report['sourceTrees'] = {p: run(['git', '-C', str(repo), 'rev-parse', args.sha + ':' + p])
                                 for p in ['server', 'src', 'scripts', 'supabase', 'tests', 'docs', '.github']}
        (source / '.dockerignore').write_text('\n'.join(DOCKERIGNORE_EXCLUDES) + '\n')
        (source / 'Qualification.node.dockerignore').write_text(
            '\n'.join(DOCKERIGNORE_EXCLUDES + NODE_DOCKERIGNORE_EXTRA_EXCLUDES) + '\n'
        )
        dockerfile = (source / 'server/Dockerfile').read_text()
        base = re.search(r'^FROM (node:22[^\s]+@sha256:[0-9a-f]{64})', dockerfile, re.M)
        if not base:
            raise RuntimeError('candidate has no immutable Node22 base')
        node_tag = 'standby-freeze-node:' + output.name
        native_tag = 'standby-freeze-pg:' + output.name
        tags = [node_tag, native_tag]
        # Prepare both independent tracks' Dockerfiles before concurrent builds
        # so neither thread mutates shared source/ build context concurrently.
        pg_image = run(['docker', 'inspect', '-f', '{{.Image}}', DATABASE])
        report['postgresBaseImage'] = pg_image
        pg_reference, pg_platform = postgres_build_base(pg_image)
        report['postgresBaseReference'] = pg_reference
        report['postgresBasePlatform'] = pg_platform
        pg_uid = int(run(['docker', 'run', '--rm', '--network', 'none', '--entrypoint', 'id',
                          pg_image, '-u', 'postgres']))
        pg_gid = int(run(['docker', 'run', '--rm', '--network', 'none', '--entrypoint', 'id',
                          pg_image, '-g', 'postgres']))
        require_bubble = require_satellite_thaw and introduced_by(repo, args.sha, 'scripts/ci/satellite_bubble_handoff.py')
        # Copy dependency manifests and native-addon sources before the full tree
        # so Docker reuses the cached npm ci + g++ layers whenever package-lock.json
        # and the native kernel did not change (~60-100s saved per certification).
        (source / 'Qualification.node').write_text(
            'FROM ' + base.group(1) + '\nRUN apt-get update && apt-get install -y --no-install-recommends g++'
            ' && rm -rf /var/lib/apt/lists/*\nWORKDIR /source/server\n'
            'COPY server/package.json server/package-lock.json ./\n'
            'RUN npm ci --include=dev --no-audit --no-fund\n'
            'COPY server/native/public_hist215_wtl.cc ./native/public_hist215_wtl.cc\n'
            'COPY server/scripts/build-public-hist215-native.mjs ./scripts/build-public-hist215-native.mjs\n'
            'RUN node scripts/build-public-hist215-native.mjs\n'
            'COPY . /source\n')
        native_packages = 'python3 nodejs npm' if require_bubble else ('python3 nodejs' if require_satellite_thaw else 'python3')
        native_dependencies = (
            'COPY --chown=postgres:postgres server/package.json server/package-lock.json /source/server/\n'
            'RUN npm ci --prefix /source/server --include=dev --ignore-scripts --no-audit --no-fund'
            ' && chown -R postgres:postgres /source/server/node_modules\n'
            if require_bubble else ''
        )
        (source / 'Qualification.pg').write_text(
            'FROM ' + pg_reference + f'\nUSER root\nRUN apk add --no-cache {native_packages}\n'
            + native_dependencies + 'COPY --chown=postgres:postgres . /source\nUSER postgres\nWORKDIR /source\n'
            'ENV PG_BIN=/nix/var/nix/profiles/default/bin\nENTRYPOINT ["python3"]\n')
        report_lock = threading.Lock()
        cancel_event = threading.Event()

        def _run_node_track():
            if cancel_event.is_set():
                return None
            run(['docker', 'build', '-f', 'Qualification.node', '-t', node_tag, '.'],
                cwd=source, log=output / 'node-build.log')
            node_img_id = run(['docker', 'image', 'inspect', '-f', '{{.Id}}', node_tag])
            with report_lock:
                report['nodeQualificationImage'] = node_img_id
            if cancel_event.is_set():
                return None
            run(['docker', 'run', '--rm', '--name', containers[0], '--network', 'none', '--cpus', '2', '--memory', '4g',
                 '--mount', 'type=bind,source=' + str(output) + ',target=/evidence',
                 '-e', 'VITEST_MAX_THREADS=2', node_tag, 'node', 'node_modules/vitest/vitest.mjs',
                 'run', *tests, '--reporter=json', '--outputFile=/evidence/runtime-tests.json'],
                log=output / 'runtime-tests.log')
            result = json.loads((output / 'runtime-tests.json').read_text())
            executed = {r['name'].removeprefix('/source/server/') for r in result.get('testResults', [])}
            if (not result.get('success') or result.get('numFailedTests')
                    or result.get('numPendingTests') or not result.get('numPassedTests')
                    or executed != set(tests)):
                raise RuntimeError('focused test verdict is not a passing executed result')
            with report_lock:
                report['sourceBranchTests'] = {'passed': result['numPassedTests'], 'failed': result['numFailedTests']}
            return True

        def _run_native_track():
            if cancel_event.is_set():
                return None
            run(['docker', 'build', '--platform', pg_platform, '-f', 'Qualification.pg', '-t', native_tag, '.'],
                cwd=source, log=output / 'native-build.log')
            native_img_id = run(['docker', 'image', 'inspect', '-f', '{{.Id}}', native_tag])
            with report_lock:
                report['nativeQualificationImage'] = native_img_id
            if cancel_event.is_set():
                return None
            evidence = output / 'native'
            evidence.mkdir(mode=0o700)
            os.chown(evidence, pg_uid, pg_gid)
            for sub in ('tmp-awards', 'tmp-feeders'):
                subdir = evidence / sub
                subdir.mkdir(mode=0o700)
                os.chown(subdir, pg_uid, pg_gid)
            common = ['docker', 'run', '--rm', '--network', 'none', '--cpus', '2', '--memory', '4g',
                      '--mount', 'type=bind,source=' + str(evidence) + ',target=/evidence']
            # All native PG17 probes run in isolated --network none containers with
            # disjoint evidence and temp directories; running up to 3 concurrently on
            # the 8-vCPU/30 GiB standby host preserves every assertion while cutting
            # sequential wall time by ~85s per certification.
            probe_jobs = [
                ([*common, '--name', containers[1], native_tag, 'scripts/ci/test-hand-submission.py', '--pg-bin',
                  '/nix/var/nix/profiles/default/bin', '--evidence', '/evidence/hand'], output / 'hand-native.log'),
                ([*common, '--name', containers[2], native_tag, 'scripts/ci/test-f06-shared-hand-lane.py', '--output', '/evidence/f06'],
                 output / 'f06-native.log'),
            ]
            if require_satellite_thaw:
                probe_jobs.extend([
                    ([*common, '--name', containers[3], native_tag, 'scripts/ci/test-satellite-qualifiers.py',
                      '--peak-only', '--pg-bin', '/nix/var/nix/profiles/default/bin', '--evidence', '/evidence/satellite'],
                     output / 'satellite-native.log'),
                    ([*common, '--name', containers[4], '-e', 'TMPDIR=/evidence/tmp-awards', native_tag, 'scripts/ci/test-satellite-value-awards.py',
                      '--pg-bin', '/nix/var/nix/profiles/default/bin', '--evidence', '/evidence/awards'],
                     output / 'satellite-awards.log'),
                    ([*common, '--name', containers[5], '-e', 'TMPDIR=/evidence/tmp-feeders', native_tag,
                      'scripts/ci/test-fixed-sng-satellites.py'], output / 'satellite-feeders.log'),
                ])
            run_native_probes(probe_jobs, containers[1:], cancel_event=cancel_event)
            if cancel_event.is_set():
                return None
            hand = json.loads((evidence / 'hand/result.json').read_text())
            f06 = json.loads((evidence / 'f06/RESULTS.json').read_text())
            if (hand.get('status') != 'passed' or f06.get('passed') is not True
                    or f06.get('ownedClusterRemoved') is not True
                    or f06.get('stoppedCancelled', {}).get('passed') is not True):
                raise RuntimeError('native source verdict missing or failed')
            updates = {}
            if require_satellite_thaw:
                funded = json.loads((evidence / 'satellite/result.json').read_text())
                if require_bubble:
                    receipt = funded['bubble_handoff']
                    handoff = receipt['bubbleHandoff']
                    if (not all(receipt.get(key) is True for key in
                                ('passed', 'realManagerHeaders', 'lostCommittedTcpResponse', 'exactReplay'))
                            or receipt['format'] != 'QUALIFIERS' or not handoff['requestId']
                            or not handoff['originalGeneration'] or not handoff['successorGeneration']
                            or handoff['originalGeneration'] == handoff['successorGeneration']):
                        raise RuntimeError('funded qualifier owner handoff proof missing')
                    updates['bubbleOwnerHandoff'] = receipt
                required_inputs = ['scripts/ci/tournament_peak_thaw.py', 'scripts/ci/satellite_peak_thaw.py']
                if require_bubble:
                    required_inputs.extend(['scripts/ci/satellite_bubble_handoff.py',
                                            'server/scripts/qualify-terminal-intent-transport.ts', 'server/package-lock.json'])
                for path in required_inputs:
                    if funded['source_sha256'].get(path) != hashlib.sha256((source / path).read_bytes()).hexdigest():
                        raise RuntimeError('funded rehearsal source identity differs: ' + path)
                updates['fundedSatelliteThaw'] = verified_satellite_thaw(funded)
                awards = json.loads((evidence / 'awards/report.json').read_text())
                if (awards.get('passed') is not True or awards.get('status') != 'passed'
                        or sorted((r['asset'], r['release']) for r in awards['races']) != [
                            ('chips', 'commit'), ('chips', 'rollback'), ('diamonds', 'commit'), ('diamonds', 'rollback')]
                        or any(r['single_consumption'] is not True or r['exact_funded_rails'] is not True
                               for r in awards['races'])
                        or not any(c['label'] == 'single-live-field-new-green' and c['exit_code'] == 0
                                   for c in awards['commands'])):
                    raise RuntimeError('funded running-target chair or ticket evidence missing')
                updates['usableAwardCases'] = [r['case'] for r in awards['races']]
                if 'PASS: live-target retention, rescheduling, concurrent entrant, target expiry and replay' not in (
                        output / 'satellite-feeders.log').read_text().splitlines():
                    raise RuntimeError('missing feeder expiry and target schedule proof')
                updates['fixedFeederSchedulePassed'] = True
            updates['nativeHandAssertions'] = hand['assertions']
            updates['nativeF06Cases'] = len(f06['cases'])
            with report_lock:
                report.update(updates)
            return True

        run_qualification_tracks(_run_node_track, _run_native_track, containers, cancel_event=cancel_event)
        report['restoredFunctionAfter'] = readback()
        report['runningAfter'] = identity(args.sha)
        if report['runningAfter'] != before:
            raise RuntimeError('backup process identity changed during qualification')
        report['passed'] = True
    except BaseException as error:
        report['failure'] = f'terminated ({error})' if isinstance(error, SystemExit) else str(error)
    finally:
        # Keep SIGTERM ignored until disposable containers, images, scratch dir,
        # and result.json cleanup all complete so a follow-up SIGTERM cannot
        # interrupt cleanup and leak resources on ca-backup.
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        try:
            # docker client timeout or SIGTERM yield does not stop containers.
            # Remove only this invocation's disposable names before scratch cleanup.
            for container in containers:
                subprocess.run(['docker', 'rm', '-f', container], capture_output=True)
            for tag in tags:
                subprocess.run(['docker', 'image', 'rm', tag], capture_output=True)
            shutil.rmtree(scratch, ignore_errors=True)
            report['endedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
            report['commands'] = COMMANDS
            (output / 'result.json').write_text(json.dumps(report, indent=2) + '\n')
            print(json.dumps({'report': str(output / 'result.json'), **report}))
        finally:
            signal.signal(signal.SIGTERM, prev_sigterm)
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
