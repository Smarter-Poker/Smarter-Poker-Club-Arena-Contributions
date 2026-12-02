#!/usr/bin/env python3
"""Freeze a protected first-parent candidate using evidence available by 03:30 Chicago."""
import argparse
import importlib.util
from datetime import date, datetime, time
import io
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from zoneinfo import ZoneInfo
import zipfile


def command(*args):
    return subprocess.check_output(args, timeout=45)


def git(*args):
    return command('git', '--no-replace-objects', *args).decode().strip()


def api(path):
    return json.loads(command('gh', 'api', path))


def epoch(value):
    moment = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if moment.utcoffset() is None:
        raise ValueError('qualification evidence timestamp has no UTC offset')
    return moment.timestamp()


THREE_HOURLY_START_HOURS = (1, 4, 7, 10, 13, 16, 19, 22)


def cycle_cutoff(identity):
    """`YYYY-MM-DDTHH` names a three-hourly cycle (owner order 2026-11-21): its
    selection cutoff is 30 minutes before it. A repeated fall-back hour names
    its first occurrence (fold=0)."""
    day, hour = identity.split('T')
    if not re.fullmatch(r'\d{2}', hour) or int(hour) not in THREE_HOURLY_START_HOURS:
        raise ValueError('invalid three-hourly cycle identity')
    start = datetime.combine(date.fromisoformat(day), time(int(hour)), ZoneInfo('America/Chicago'))
    return int(start.timestamp()) - 1800


# The plain Chicago date names the 04:00 anchor (cutoff 03:30).
def cutoff(day):
    return cycle_cutoff(day) if 'T' in day else int(datetime.combine(date.fromisoformat(day), time(3, 30),
                                ZoneInfo('America/Chicago')).timestamp())


def refusal_of(status, limit, repo=None):
    """Why a commit's newest Backup status cannot be a candidate, before any
    certificate is read; None when it is a SUCCESS written by the cutoff or
    when the commit carries no Backup status at all (counted, not listed).

    FM5 (2026-11-28): O1/O35 mid-soak yield deliberately writes NO failure or
    error commit status, leaving the run's initial `pending` status on the
    commit. When the newest status is `pending` and cites a GitHub Actions run
    in `repo`, check that run's live status (fail-open to `pending` when
    unreadable): a completed run is reported as `stale-pending` rather than
    actively soaking."""
    if not status:
        return None
    state = str(status.get('state') or 'UNKNOWN').lower()
    if state != 'success':
        if state == 'pending' and repo:
            url = status.get('targetUrl') or status.get('target_url') or ''
            match = re.fullmatch(r'https://github\.com/' + re.escape(repo) + r'/actions/runs/(\d+)', url)
            if match:
                run_id = match[1]
                try:
                    run = api(f'repos/{repo}/actions/runs/{run_id}')
                except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
                    run = None
                if isinstance(run, dict) and run.get('status') == 'completed':
                    return f'Backup certificate is stale-pending (run {run_id} completed without verdict)'
        said = ' '.join(str(status.get('description') or '').split())[:200]
        return f'Backup certificate is {state}' + (f': {said}' if said else '')
    if epoch(status['createdAt']) > limit:
        return f'certified after the selection cutoff ({status["createdAt"]})'
    return None


def backup(repo, sha, limit, status, refused=None, serving=None):
    """The certified evidence of sha, or None. When None is returned for a
    commit that does carry a Backup status, the reason is appended to
    `refused` (THE SELECTOR NAMES WHAT IT REFUSED, 2026-11-26)."""
    note = refused.append if isinstance(refused, list) else (lambda _reason: None)
    if not status or status['state'] != 'SUCCESS' or epoch(status['createdAt']) > limit:
        if isinstance(refused, list):
            reason = refusal_of(status, limit, repo=repo)
            if reason:
                note(reason)
        return None
    match = re.fullmatch(r'https://github\.com/' + re.escape(repo) + r'/actions/runs/(\d+)',
                         status['targetUrl'] or '')
    if not match:
        raise ValueError('unrecognized Backup status provenance')
    run = api(f'repos/{repo}/actions/runs/{match[1]}')
    if (run['path'] != '.github/workflows/backup-engine.yml' or run['head_branch'] != 'main'
            or run['conclusion'] != 'success' or epoch(run['updated_at']) > limit):
        if run['path'] != '.github/workflows/backup-engine.yml' or run['head_branch'] != 'main':
            note(f'Backup status names run {run["id"]}, which is not a main Backup Engine run')
        elif run['conclusion'] != 'success':
            note(f'Backup run {run["id"]} concluded {run["conclusion"] or "without a conclusion"}')
        else:
            note(f'Backup run {run["id"]} finished after the selection cutoff ({run["updated_at"]})')
        return None
    artifacts = api(f'repos/{repo}/actions/runs/{run["id"]}/artifacts?per_page=100')
    name = f'backup-certificate-{sha}-{run["run_attempt"]}'
    matches = [a for a in artifacts['artifacts'] if a['name'] == name and not a['expired']]
    if not matches:
        note(f'Backup run {run["id"]} retains no unexpired certificate {name}')
        return None
    if len(matches) != 1 or matches[0]['size_in_bytes'] > CONTENT_LIMIT:
        raise ValueError('unexpected Backup evidence bundle')
    data = command('gh', 'api', f'repos/{repo}/actions/artifacts/{matches[0]["id"]}/zip')
    with zipfile.ZipFile(io.BytesIO(data)) as bundle:
        if any(x.file_size > CONTENT_LIMIT for x in bundle.infolist()):
            raise ValueError('unexpected Backup evidence size')
        cert = json.loads(bundle.read('certificate.json'))
        compat = json.loads(bundle.read('compatibility.json'))
        schema_evidence = bundle.read(EVIDENCE_FILE) if EVIDENCE_FILE in bundle.namelist() else None
    producer = run['head_sha']
    control = compat['controlSha']
    workflow = '.github/workflows/backup-engine.yml'
    if control != producer and (
            run.get('event') not in ('push', 'schedule') or control != sha or not re.fullmatch('[0-9a-f]{40}', sha)
            or git('merge-base', producer, control) != producer
            or git('diff', '--name-only', producer, control, '--', workflow)):
        raise ValueError('Backup retarget conflicts with protected producer provenance')
    db, seed = cert['database'], cert['seed']
    if (cert['sha'] != sha or cert['verdict'] != 'pass' or cert['reasons']
            or cert['fatalLogLines'] != 0 or not _soak_floor_is_valid(cert)
            or epoch(cert['certifiedAt']) > limit or compat['targetSha'] != sha
            or db['restoreValidated'] is not True
            or db['restoreErrors'] != 0 or seed['tablesFailed'] != 0
            or epoch(seed['seededAt']) < epoch(db['restoredAt'])
            or not re.fullmatch('[0-9a-f]{64}', db['dumpSha256'])
            or not re.fullmatch('[0-9a-f]{64}', db['ownersSha256'])):
        raise ValueError('successful Backup run conflicts with certificate contents')
    result = {'runId': run['id'], 'attempt': run['run_attempt'], 'artifactId': matches[0]['id'], 'producerSha': producer,
              'rehearsedServingSha': cert.get('rehearsedServingSha'),
              'soakSeconds': cert['soakSeconds'],
              'playerReconnectedBothDirections': cert.get('playerReconnectedBothDirections'),
              'rollbackAdoptionSeconds': cert.get('rollbackAdoptionSeconds'),
              'forwardAdoptionSeconds': cert.get('forwardAdoptionSeconds'),
              'certifiedAt': cert['certifiedAt'], 'database': db, 'seed': seed, 'compatibility': compat,
              'schemaEvidence': schema_evidence}
    if 'memoryGrowthCheck' in cert:
        result['memoryGrowthCheck'] = cert['memoryGrowthCheck']
    return result


SOAK_SECONDS = 900
CONTROL_ONLY_SOAK_SECONDS = 300
UNJUDGED_SOAK_SECONDS = 1800


def _soak_floor_is_valid(cert):
    """Structural soak validity independent of current live serving release.

    A certificate with 300 <= soakSeconds < 900 and a passing memoryGrowthCheck
    is structurally valid; whether it is reusable against the current live
    serving release is judged in select() (deferring on serving drift rather
    than raising ValueError and blocking the entire cycle).
    """
    soak = cert['soakSeconds']
    if type(soak) is not int:
        return False
    if 'memoryGrowthCheck' not in cert:
        return soak >= UNJUDGED_SOAK_SECONDS
    check = cert['memoryGrowthCheck']
    if not (isinstance(check, dict) and check.get('status') == 'pass'):
        return False
    return soak >= CONTROL_ONLY_SOAK_SECONDS


def _is_runtime_build_or_migration_path(path):
    """Fail-closed matcher aligned with scripts/release/soak-duration-for-commit.py."""
    while path.startswith('./'):
        path = path[2:]
    return (
        path.startswith('server/src/')
        or path.startswith('server/native/')
        or path.startswith('server/release-evidence/')
        or path.startswith('server/scripts/native/')
        or path.startswith('server/scripts/legacy-')
        or path == 'server/scripts/build-public-hist215-native.mjs'
        or path in (
            'server/Dockerfile',
            'server/.dockerignore',
            'server/package.json',
            'server/package-lock.json',
        )
        or path.startswith('server/tsconfig')
        or path.startswith('supabase/migrations/')
    )


def _zero_server_runtime_diff(base, head):
    """True only when base..head is readable and touches zero runtime/build/migration paths."""
    if not (isinstance(base, str) and isinstance(head, str)
            and re.fullmatch('[0-9a-f]{40}', base) and re.fullmatch('[0-9a-f]{40}', head)):
        return False
    try:
        if git('merge-base', base, head) != base:
            return False
        raw = command('git', '--no-replace-objects', 'diff', '--no-renames', '--name-only', '-z', f'{base}..{head}')
    except (OSError, ValueError, subprocess.SubprocessError):
        return False
    changed = [
        entry.decode('utf-8', 'surrogateescape')
        for entry in raw.split(b'\x00')
        if entry
    ]
    return not any(_is_runtime_build_or_migration_path(p) for p in changed)


def soak_is_sufficient(cert, serving=None):
    """A 900 s soak counts only with a passing memory growth check; control-only
    zero-server-diff commits may soak for 300 s when serving is supplied and verified.

    Since 2026-11-26 `standby-engine certify` soaks for SOAK_SECONDS and writes
    `memoryGrowthCheck` (server/standby/standby-engine.sh
    judge_soak_memory_growth). A certificate that carries the check must show
    status `pass`, whatever its soak length. A certificate without the key was
    made by the earlier script, which judged no memory: it stays selectable
    only with that script's full UNJUDGED_SOAK_SECONDS soak.

    Wave D (2026-12-01): when `serving` is supplied and `rehearsedServingSha == serving`
    and `serving..cert['sha']` touches ZERO runtime, native, build, dependency, or
    migration files (fail-closed on any git error), a 300 s soak with a passing
    `memoryGrowthCheck` is sufficient.
    """
    soak = cert['soakSeconds']
    if type(soak) is not int:
        return False
    if 'memoryGrowthCheck' not in cert:
        return soak >= UNJUDGED_SOAK_SECONDS
    check = cert['memoryGrowthCheck']
    if not (isinstance(check, dict) and check.get('status') == 'pass'):
        return False
    if soak >= SOAK_SECONDS:
        return True
    if (soak >= CONTROL_ONLY_SOAK_SECONDS and serving
            and cert.get('rehearsedServingSha') == serving
            and _zero_server_runtime_diff(serving, cert.get('sha'))):
        return True
    return False


EVIDENCE_FILE = 'schema-evidence.json'
CONTENT_LIMIT = 4000000


def installed():
    """The shared contents reader (also run by the Backup lane and the host)."""
    spec = importlib.util.spec_from_file_location(
        'installed_migrations', Path(__file__).resolve().parents[2] / 'server/scripts/engine-release-installed-migrations.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def current_schema(control, evidence, serving=None, target=None, production=None):
    """Judge the certified copy by the migrations it holds, never by a clock.

    WHY (2026-11-08): Backup 42519319251 restored at 20:38:05Z and migration
    20261108193515, merged at 20:36:58Z, installed at 20:38:11Z. The old test
    here (newest migration COMMIT <= restoredAt) said fresh; the copy lacked
    it. The owners digest stays; the commit-time test is replaced by an
    equally strict contents test, which rejects strictly more stale copies.
    The contents are the Backup export's own schema evidence (#10113), retained
    beside the certificate as schema-evidence.json:

      1. the evidence is the file the certified copy recorded (sha256), bound
         to the copy's dump, and the restore validated it against the
         restored function bodies;
      2. its installed set EQUALS production's installed set read now (no
         missing, extra or renamed migration);
      3. its required function definitions equal production's now;
      4. it holds every migration file the exact candidate adds since serving.

    Returns (ok, reason, diagnostics). Timestamps are diagnostics only."""
    owners = command('git', '--no-replace-objects', 'show', control + ':server/standby/standby-owners.sql')
    db = evidence['database']
    newest = git('log', '-1', '--format=%cI', control, '--', 'supabase/migrations')
    diagnostics = {'restoredAt': db.get('restoredAt'), 'newestMigrationCommit': newest,
                   'note': 'timestamps are reported for diagnosis only; contents decide'}
    if hashlib.sha256(owners).hexdigest() != db['ownersSha256']:
        return False, 'Backup restore used different standby owners', diagnostics
    if not evidence.get('schemaEvidence'):
        return False, 'Backup certificate records no installed schema evidence', diagnostics
    module = installed()
    if callable(production):
        production = production()
    elif production is None:
        production = module.read_production_psql()
    required = None
    if serving and target:
        def required():
            # A window-declared file installs inside the 04:00 break, after
            # this selection; its doors are re-read in the break (window-doors.py).
            files = module.required_by('.', serving, target, module.window_versions('.', target))
            diagnostics['requiredMigrations'] = len(files)
            return files
    diagnostics['productionInstalled'] = module.digest(production['migrations'])
    # A version neither the target's nor control's tree ships (World Hub shares
    # the history table) is compared on neither side; unreadable compares all (O23).
    tree = module.tree_versions('.', target, control) if target else None
    # A version whose file in control's tree is engine-inert (only horse option
    # whitelist registrations, which no engine reads) is compared on neither
    # side either; unreadable leaves nothing out (O33).
    inert = module.inert_versions('.', control, *([target] if target else []))
    ok, why = module.judge(evidence['schemaEvidence'], db, production, required, tree, inert)
    return ok, why, diagnostics


def statuses(repo, shas):
    fields = ' '.join(f'c{i}:object(oid:"{sha}"){{... on Commit{{status{{contexts{{context state description createdAt targetUrl}}}}}}}}'
                      for i, sha in enumerate(shas))
    owner, name = repo.split('/')
    query = 'query($o:String!,$n:String!){repository(owner:$o,name:$n){' + fields + '}}'
    result = json.loads(command('gh', 'api', 'graphql', '-f', 'query=' + query,
                                '-f', 'o=' + owner, '-f', 'n=' + name))['data']['repository']
    for i, sha in enumerate(shas):
        status = result[f'c{i}']['status']
        matches = [s for s in (status or {}).get('contexts', []) if s['context'] == 'backup-engine/certified']
        yield sha, max(matches, key=lambda s: s['createdAt'], default=None)


def inventory(serving, control, target):
    included = set(git('rev-list', '--first-parent', f'{serving}..{target}').splitlines()) if target else set()
    prs = []
    for line in git('log', '--first-parent', '--format=%H %s', f'{serving}..{control}').splitlines():
        sha, subject = line.split(' ', 1)
        number = re.search(r'\(#(\d+)\)$|^Merge pull request #(\d+) ', subject)
        if number:
            prs.append({'pr': int(number[1] or number[2]), 'mergeSha': sha,
                        'state': 'included' if sha in included else 'deferred'})
    migrations = []
    for path in git('diff', '--name-only', serving, control, '--', 'supabase/migrations').splitlines():
        before = git('ls-tree', serving, '--', path)
        desired = git('ls-tree', control, '--', path)
        actual = git('ls-tree', target or serving, '--', path)
        migrations.append({'path': path, 'previousBlob': before.split()[2] if before else None,
                           'intendedBlob': desired.split()[2] if desired else None,
                           'selectedBlob': actual.split()[2] if actual else None,
                           'sourceState': 'included' if target and desired == actual else 'deferred',
                           'installation': 'requires installer receipt'})
    return {'pullRequests': prs, 'migrations': migrations}


def select(args, report):
    for sha in (args.control, args.serving):
        if not re.fullmatch('[0-9a-f]{40}', sha):
            raise ValueError('expected exact protected commit SHA')
    commits = git('rev-list', '--first-parent', args.control, '^' + args.serving).splitlines()
    if commits and git('rev-parse', commits[-1] + '^1') != args.serving:
        raise ValueError('serving release is outside the protected first-parent interval')
    if not commits and args.serving != args.control:
        raise ValueError('control is behind serving release')
    cache = {}

    def production():
        # Read once per selection through the release workflows' own
        # DATABASE_URL; unreadable blocks the selection, never passes.
        if 'rows' not in cache:
            module = installed()
            cache['rows'] = module.read_production_psql()
        return cache['rows']
    for offset in range(0, len(commits), 30):
        for sha, status in statuses(args.repo, commits[offset:offset + 30]):
            # THE SELECTOR NAMES WHAT IT REFUSED (2026-11-26). A commit whose
            # newest backup-engine/certified status is not a usable SUCCESS was
            # skipped without a word, so the cutover log of 2026-11-25 never
            # said that 58227a1b, 6aa61507 and 4d88b3bf were refused by the
            # Backup, nor why. It is listed in refusedCandidates with its
            # reason; a commit with no Backup status at all is only counted.
            refused = []
            evidence = backup(args.repo, sha, report['cutoffEpoch'], status, refused, args.serving)
            if evidence is None:
                if refused:
                    report.setdefault('refusedCandidates', []).append({'sha': sha, 'reason': refused[0]})
                elif not status:
                    report['uncertifiedCommits'] = report.get('uncertifiedCommits', 0) + 1
                continue
            soak_seconds = evidence.get('soakSeconds')
            if type(soak_seconds) is int and soak_seconds < SOAK_SECONDS:
                cert = {
                    'sha': sha,
                    'soakSeconds': soak_seconds,
                    'rehearsedServingSha': evidence.get('rehearsedServingSha'),
                }
                if 'memoryGrowthCheck' in evidence:
                    cert['memoryGrowthCheck'] = evidence['memoryGrowthCheck']
                if not soak_is_sufficient(cert, serving=args.serving):
                    report['deferredCandidates'].append({
                        'sha': sha,
                        'reason': 'control-only 300s soak not reusable against current serving release',
                    })
                    continue
            rollback = evidence.get('rollbackAdoptionSeconds')
            forward = evidence.get('forwardAdoptionSeconds')
            if (evidence.get('playerReconnectedBothDirections') is not True
                    or evidence.get('rehearsedServingSha') != args.serving
                    or type(rollback) is not int or not 0 <= rollback <= 135
                    or type(forward) is not int or forward < 0):
                report['deferredCandidates'].append({'sha': sha, 'reason': 'serving rollback rehearsal unavailable'})
                continue
            fresh, why, diagnostics = current_schema(args.control, evidence, args.serving, sha, production)
            if not fresh:
                report['deferredCandidates'].append({'sha': sha, 'reason': why, 'contents': diagnostics})
                continue
            evidence['contentsCheck'] = diagnostics
            evidence.pop('schemaEvidence', None)
            helper = subprocess.run([sys.executable, '-B', 'scripts/ci/read-engine-prequalification.py',
                                     '--repo', args.repo, '--target', sha, '--control', args.control,
                                     '--cutoff', str(report['cutoffEpoch'])], capture_output=True, timeout=60)
            if helper.returncode == 3:
                # Say WHY (2026-11-21): the 03:30 receipt read only "prequalification
                # unavailable" for ac1d44ba while the helper had answered "qualification
                # inputs differ from selected control" (booking #11590 rewrote pinned
                # release-control constants after it). The reason stays the same string;
                # the helper's own one-line refusal is kept beside it.
                why = (helper.stderr or b'').decode('utf-8', 'replace').strip().splitlines()
                report['deferredCandidates'].append({'sha': sha, 'reason': 'prequalification unavailable',
                                                     'detail': (why[-1] if why else 'no refusal text')[:300]})
                continue
            helper.check_returncode()
            qual = json.loads(helper.stdout)
            if qual['targetSha'] != sha or qual['controlSha'] != args.control:
                raise ValueError('prequalification identity differs')
            floor = subprocess.run([sys.executable, '-B', 'server/scripts/engine-release-activation-floor.py',
                                    'nov7-owner' if getattr(args, 'owner_window', None) else 'daily-compatibility',
                                    '--repo', '.', '--target', sha,
                                    '--control', args.control, '--deadline', str(report.get('ownerExpiresEpoch', report['cutoffEpoch']))], capture_output=True)
            if floor.returncode:
                report['deferredCandidates'].append({'sha': sha, 'reason': 'protected release controls differ'})
                continue
            report.update(outcome='selected', targetSha=sha, backup=evidence, qualification=qual,
                          controls={"ownerWindowId": args.owner_window} if getattr(args, "owner_window", None) else json.loads(floor.stdout))
            return


def check_intent(report, repo, prs, migrations):
    """Evaluate supplied identities against an existing immutable selection."""
    target = report.get('targetSha')
    checked = []
    for number in prs:
        if number <= 0:
            raise ValueError('PR number must be positive')
        try:
            pr = api(f'repos/{repo}/pulls/{number}')
        except (OSError, ValueError, subprocess.SubprocessError):
            checked.append({'pr': number, 'headSha': None, 'mergeSha': None, 'state': 'blocked',
                            'reason': 'GitHub PR identity unavailable'})
            continue
        merged = pr.get('merge_commit_sha') if pr.get('merged_at') else None
        state = 'deferred'
        if not target:
            state = 'blocked'
        elif merged:
            if not re.fullmatch('[0-9a-f]{40}', merged):
                raise ValueError('invalid PR merge identity')
            known = subprocess.run(['git', 'cat-file', '-e', merged + '^{commit}'],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if known.returncode == 0:
                result = subprocess.run(['git', 'merge-base', '--is-ancestor', merged, target])
                if result.returncode not in (0, 1):
                    raise ValueError('cannot compare PR ancestry')
                if result.returncode == 0:
                    state = 'included'
            elif epoch(pr['merged_at']) <= report['cutoffEpoch']:
                state = 'blocked'
        elif pr['state'] == 'closed':
            state = 'blocked'
        checked.append({'pr': number, 'headSha': pr['head']['sha'], 'mergeSha': merged, 'state': state})
    for path in migrations:
        if not re.fullmatch(r'supabase/migrations/[A-Za-z0-9_.-]+\.sql', path):
            raise ValueError('migration must be an exact protected SQL path')
        expected = git('ls-tree', report['controlSha'], '--', path) if report.get('controlSha') else ''
        selected = git('ls-tree', target, '--', path) if target else ''
        state = 'blocked' if not expected or not target else 'included' if selected == expected else 'deferred'
        checked.append({'migration': path, 'intendedBlob': expected.split()[2] if expected else None,
                        'selectedBlob': selected.split()[2] if selected else None, 'state': state,
                        'installation': 'requires installer receipt'})
    return checked


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', required=True)
    parser.add_argument('--owner-window')
    parser.add_argument('--selection-run-id')
    parser.add_argument('--selection', type=Path, help='Inspect an already frozen daily-selection.json')
    parser.add_argument('--pr', type=int, action='append', default=[])
    parser.add_argument('--migration', action='append', default=[])
    for key in ('control', 'serving', 'date', 'output'):
        parser.add_argument('--' + key)
    parser.add_argument("--stage")
    args = parser.parse_args()
    if args.selection:
        report = json.loads(args.selection.read_text())
        print(json.dumps({'targetSha': report['targetSha'], 'controlSha': report['controlSha'],
                          'intent': check_intent(report, args.repo, args.pr, args.migration)}, indent=2))
        return 0
    if not all((args.control, args.serving, args.date or args.owner_window, args.output)):
        parser.error('selection requires --control, --serving, --date and --output')
    report = {'schema': 1, 'outcome': 'keep-serving', 'targetSha': None, 'deferredCandidates': [],
              'refusedCandidates': [], 'uncertifiedCommits': 0,
              'servingSha': args.serving, 'stageSha': args.stage or args.control, 'controlSha': None, 'cutoffEpoch': cutoff(args.date) if args.date else None}
    try:
        if not re.fullmatch('[0-9a-f]{40}', args.control):
            raise ValueError('expected exact protected Stage SHA')
        if args.owner_window:
            if args.date or not args.selection_run_id:
                raise ValueError('owner selection requires original Stage run, not a daily date')
            spec = importlib.util.spec_from_file_location('qualification', Path(__file__).with_name('read-engine-prequalification.py'))
            reader = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(reader)
            report['cutoffEpoch'] = reader.selection_cutoff(args.repo, args.selection_run_id)
            run = reader.api(f'repos/{args.repo}/actions/runs/{args.selection_run_id}')
            if (run['head_sha'] != args.control or run['event'] != 'workflow_dispatch'
                    or run['run_attempt'] != 1 or run['head_branch'] != 'main'
                    or run['path'] != '.github/workflows/stage-engine-release.yml'
                    or run['repository']['full_name'].lower() != args.repo.lower()
                    or run['head_repository']['full_name'].lower() != args.repo.lower()):
                raise ValueError('owner selection requires original protected Stage dispatch')
            try:
                owner = reader.owner_selection_policy(args.control, args.control, args.owner_window, report['cutoffEpoch'])
                report['ownerExpiresEpoch'] = int(epoch(owner['expiresAt']))
            except reader.Unqualified as error:
                raise ValueError(str(error)) from error
            report['ownerWindowId'] = args.owner_window
        else:
            args.control = git('rev-list', '--first-parent', '-1', '--before=@' + str(report['cutoffEpoch']), args.control)
        if not args.control:
            raise ValueError('no protected first-parent control existed at the selection cutoff')
        report['controlSha'] = args.control
        select(args, report)
        if report['outcome'] == 'keep-serving':
            report['reason'] = 'No newer protected candidate has complete current evidence by the cutoff.'
        report.update(inventory(args.serving, args.control, report['targetSha']))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        report.update(outcome='blocked', targetSha=None, reason=str(error))
    Path(args.output).write_text(json.dumps(report, indent=2) + '\n')
    return 2 if report['outcome'] == 'blocked' else 0


if __name__ == '__main__':
    sys.exit(main())
