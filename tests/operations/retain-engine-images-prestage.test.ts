/**
 * Tests stale `club-arena-prestage:*` image pruning in `server/scripts/retain-engine-images.sh`.
 *
 * Guarantees:
 *  - Stale (>24h default, configurable via PRESTAGE_IMAGE_MAX_AGE_SECONDS) unreferenced
 *    `club-arena-prestage:<run>-<attempt>` images not sharing a protected image ID are pruned.
 *  - Fresh (<24h) `club-arena-prestage:*` images are preserved.
 *  - Container-referenced `club-arena-prestage:*` images (by tag or image ID) are preserved.
 *  - `club-arena-prestage:*` tags sharing an image ID with sealed/running/leased/rollback
 *    `club-arena-engine:<sha>` tags are preserved.
 *  - `hvh-reader:*` images are never touched.
 *  - Unparseable image `Created` timestamps fail closed (preserved).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const SCRIPT_PATH = join(ROOT, 'server/scripts/retain-engine-images.sh');

const sha40 = (prefix: string) => (prefix + '0'.repeat(40)).slice(0, 40);
const imgId = (prefix: string) => `sha256:${(prefix + '0'.repeat(64)).slice(0, 64)}`;

function findBash4(): string {
  for (const p of ['/opt/homebrew/bin/bash', '/usr/local/bin/bash', '/bin/bash']) {
    const probe = spawnSync(p, ['-c', 'echo "${BASH_VERSINFO[0]}"'], { encoding: 'utf8' });
    if (probe.status === 0 && Number(probe.stdout.trim()) >= 4) return p;
  }
  throw new Error('Bash 4+ is required to run retain-engine-images.sh');
}

const BASH4 = findBash4();

const FAKE_DOCKER_PY = `#!/usr/bin/env python3
import json, os, sys
from pathlib import Path

state_path = Path(os.environ['FAKE_DOCKER_STATE'])
state = json.loads(state_path.read_text())
args = sys.argv[1:]
state['calls'].append(args)

def save():
    state_path.write_text(json.dumps(state))

def fail(msg):
    save()
    print(msg, file=sys.stderr)
    sys.exit(1)

if args[0] == 'ps':
    fmt = args[args.index('--format') + 1].replace('\\\\t', '\\t')
    filters = []
    i = 1
    while i < len(args):
        if args[i] == '--filter' and i + 1 < len(args):
            filters.append(args[i + 1])
            i += 2
            continue
        i += 1
    for c in state['containers']:
        c_name = c.get('name', '')
        c_status = c['status']
        skip = False
        for flt in filters:
            if flt == 'status=exited' and not c_status.startswith('Exited'):
                skip = True
            elif flt.startswith('name=^/'):
                prefix = flt[len('name=^/'):]
                if not c_name.startswith(prefix):
                    skip = True
        if skip:
            continue
        print(
            fmt.replace('{{.Names}}', c_name)
               .replace('{{.Image}}', c['image'])
               .replace('{{.ID}}', c['id'])
               .replace('{{.Status}}', c_status)
        )
    save()
    sys.exit(0)

if args[0] == 'container' and args[1] == 'inspect':
    fmt = args[args.index('-f') + 1] if '-f' in args else args[args.index('--format') + 1]
    target = args[-1]
    m = next((c for c in state['containers'] if c['id'] == target or c.get('name') == target), None)
    if not m:
        fail(f'no container {target}')
    if 'sp.release.sha' in fmt:
        print(m.get('release_sha', ''))
    elif fmt == '{{.Image}}':
        print(m['image_id'])
    elif '{{.State.FinishedAt}}' in fmt:
        out = (
            fmt.replace('\\\\t', '\\t')
               .replace('{{.Name}}', '/' + m.get('name', ''))
               .replace('{{.State.Status}}', m.get('state_status', 'exited' if m['status'].startswith('Exited') else 'running'))
               .replace('{{.State.Running}}', 'true' if m.get('running', not m['status'].startswith('Exited')) else 'false')
               .replace('{{.State.FinishedAt}}', m.get('finished_at', '0001-01-01T00:00:00Z'))
        )
        print(out)
    else:
        fail(f'unexpected container inspect format: {fmt}')
    save()
    sys.exit(0)

if args[0] == 'container' and args[1] == 'rm':
    if '-f' in args or '--force' in args:
        fail(f'forbidden force container removal: {args}')
    target = args[-1]
    m = next((c for c in state['containers'] if c['id'] == target or c.get('name') == target), None)
    if not m:
        fail(f'no container {target}')
    if not m.get('name', '').startswith('ca-native-scale-'):
        fail(f'forbidden non-scale container removal: {m}')
    state['containers'] = [c for c in state['containers'] if c['id'] != m['id']]
    state.setdefault('removed_containers', []).append(m.get('name', m['id']))
    save()
    sys.exit(0)

if args[0] == 'image' and args[1] == 'ls':
    fmt = args[args.index('--format') + 1].replace('\\\\t', '\\t')
    if '--filter' in args and 'dangling=true' in args:
        for d in state.get('dangling', []):
            print(fmt.replace('{{.ID}}', d['id']))
    else:
        repo_filter = None
        i = 2
        while i < len(args):
            if args[i] in ('--format', '--filter'):
                i += 2
                continue
            if args[i].startswith('-'):
                i += 1
                continue
            repo_filter = args[i]
            break
        for t in state['tags']:
            repo, tag = t['ref'].split(':', 1)
            if repo_filter and repo != repo_filter:
                continue
            print(fmt.replace('{{.Repository}}', repo).replace('{{.Tag}}', tag).replace('{{.ID}}', t['id']))
    save()
    sys.exit(0)

if args[0] == 'image' and args[1] == 'inspect':
    fmt = args[args.index('-f') + 1] if '-f' in args else args[args.index('--format') + 1]
    target = args[-1]
    entry = next((t for t in state['tags'] if t['ref'] == target or t['id'] == target), None)
    if not entry:
        fail(f'no image {target}')
    if fmt == '{{.Created}}':
        print(entry.get('created', ''))
    elif 'org.opencontainers.image.revision' in fmt:
        print(entry.get('revision', ''))
    elif 'com.smarterpoker.engine.build-contract' in fmt:
        print(entry.get('contract', ''))
    else:
        fail(f'unexpected image inspect format: {fmt}')
    save()
    sys.exit(0)

if args[0] == 'image' and args[1] == 'rm':
    if '-f' in args or '--force' in args:
        fail(f'forbidden force removal: {args}')
    target = args[-1]
    if target in state.get('fail_rm_refs', []):
        fail(f'simulated transient docker image rm failure for {target}')
    entry = next((t for t in state['tags'] if t['ref'] == target), None)
    if not entry:
        fail(f'no image {target}')
    state['tags'] = [t for t in state['tags'] if t['ref'] != target]
    state['removed'].append(target)
    save()
    sys.exit(0)

if args[0] == 'builder' and args[1] == 'prune':
    if state.get('fail_builder_prune'):
        fail(state['fail_builder_prune'])
    save()
    sys.exit(0)

fail(f'unexpected docker args: {args}')
`;

function isoHoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 3600 * 1000).toISOString().replace('Z', '000000Z');
}

describe('retain-engine-images.sh prunes stale club-arena-prestage:* tags safely', () => {
  it('prunes only stale (>24h) unreferenced non-protected prestage tags while keeping fresh, container-held, protected-ID, and hvh-reader images intact', () => {
    const base = process.env.TMPDIR || tmpdir();
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, 'retain-prestage-'));
    try {
      const controlDir = join(dir, 'control');
      const leaseRoot = join(dir, 'leases');
      const binDir = join(dir, 'bin');
      mkdirSync(controlDir, { recursive: true });
      mkdirSync(leaseRoot, { recursive: true });
      mkdirSync(binDir, { recursive: true });

      const desiredSha = sha40('aaaa0001');
      const runningSha = sha40('bbbb0002');
      const leasedSha = sha40('cccc0003');
      const rollbackSha = sha40('dddd0004');

      writeFileSync(join(controlDir, 'retain-engine-images.sh'), readFileSync(SCRIPT_PATH, 'utf8'));
      chmodSync(join(controlDir, 'retain-engine-images.sh'), 0o755);
      writeFileSync(
        join(controlDir, 'engine-release-seal.py'),
        `#!/usr/bin/env bash\n[ "$1" = get ] && [ "$2" = desired-sha ] && echo "${desiredSha}"\n`
      );
      chmodSync(join(controlDir, 'engine-release-seal.py'), 0o755);
      writeFileSync(join(leaseRoot, '42-1.lease'), `${leasedSha}\n`);

      writeFileSync(
        join(binDir, 'id'),
        `#!/usr/bin/env bash\nif [ "\${1:-}" = -u ]; then echo 0; else /usr/bin/id "$@"; fi\n`
      );
      chmodSync(join(binDir, 'id'), 0o755);
      writeFileSync(join(binDir, 'flock'), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(binDir, 'flock'), 0o755);
      writeFileSync(
        join(binDir, 'timeout'),
        '#!/usr/bin/env bash\nwhile [[ "${1:-}" == --* ]]; do shift; done\nshift\nexec "$@"\n'
      );
      chmodSync(join(binDir, 'timeout'), 0o755);
      writeFileSync(join(binDir, 'docker'), FAKE_DOCKER_PY);
      chmodSync(join(binDir, 'docker'), 0o755);

      const sealedId = imgId('aaaa0001');
      const runningId = imgId('bbbb0002');
      const leasedId = imgId('cccc0003');
      const rollbackId = imgId('dddd0004');
      const containerHeldPrestageId = imgId('55550005');
      const stalePrunable1 = 'club-arena-prestage:46000001-1';
      const stalePrunable2 = 'club-arena-prestage:46000002-1';
      const freshPrestage = 'club-arena-prestage:46000003-1';
      const heldByContainerRef = 'club-arena-prestage:46000004-1';
      const heldByContainerId = 'club-arena-prestage:46000005-1';
      const sharesSealedId = 'club-arena-prestage:46000006-1';
      const sharesLeasedId = 'club-arena-prestage:46000007-1';
      const sharesRollbackId = 'club-arena-prestage:46000008-1';
      const badTimestampPrestage = 'club-arena-prestage:46000009-1';
      const hvhReaderTag = 'hvh-reader:abcdef1234';

      const stateFile = join(dir, 'docker-state.json');
      writeFileSync(
        stateFile,
        JSON.stringify({
          containers: [
            {
              name: 'club-arena-engine',
              id: '1'.repeat(64),
              image: `club-arena-engine:${runningSha}`,
              image_id: runningId,
              status: 'Up 2 hours (healthy)',
              release_sha: runningSha,
            },
            {
              name: 'stopped-prestage-ref',
              id: '2'.repeat(64),
              image: heldByContainerRef,
              image_id: imgId('44440004'),
              status: 'Exited (0) 3 days ago',
            },
            {
              name: 'stopped-prestage-id',
              id: '3'.repeat(64),
              image: containerHeldPrestageId,
              image_id: containerHeldPrestageId,
              status: 'Exited (137) 4 days ago',
            },
          ],
          tags: [
            { ref: `club-arena-engine:${desiredSha}`, id: sealedId, created: isoHoursAgo(72) },
            { ref: `club-arena-engine:${runningSha}`, id: runningId, created: isoHoursAgo(48) },
            { ref: `club-arena-engine:${leasedSha}`, id: leasedId, created: isoHoursAgo(48) },
            { ref: `club-arena-engine:${rollbackSha}`, id: rollbackId, created: isoHoursAgo(96) },
            { ref: stalePrunable1, id: imgId('91000001'), created: isoHoursAgo(26) },
            { ref: stalePrunable2, id: imgId('91000002'), created: isoHoursAgo(96) },
            { ref: freshPrestage, id: imgId('91000003'), created: isoHoursAgo(4) },
            { ref: heldByContainerRef, id: imgId('44440004'), created: isoHoursAgo(72) },
            { ref: heldByContainerId, id: containerHeldPrestageId, created: isoHoursAgo(72) },
            { ref: sharesSealedId, id: sealedId, created: isoHoursAgo(72) },
            { ref: sharesLeasedId, id: leasedId, created: isoHoursAgo(72) },
            { ref: sharesRollbackId, id: rollbackId, created: isoHoursAgo(72) },
            { ref: badTimestampPrestage, id: imgId('91000009'), created: 'not-a-timestamp' },
            { ref: hvhReaderTag, id: imgId('77770007'), created: isoHoursAgo(240) },
          ],
          dangling: [],
          calls: [],
          removed: [],
        })
      );

      const res = spawnSync(BASH4, [join(controlDir, 'retain-engine-images.sh')], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH}`,
          FAKE_DOCKER_STATE: stateFile,
          ENGINE_RELEASE_IMAGE_LEASE_ROOT: leaseRoot,
          ENGINE_BUILD_LOCK_FILE: join(dir, 'build.lock'),
          CONTROL_STAGING_ROOT: join(dir, 'staging'),
          BUILD_CONTEXTS_ROOT: join(dir, 'contexts'),
          INTAKE_REQUESTS_ROOT: join(dir, 'intake'),
          ENGINE_RELEASE_REQUEST_ROOT: join(dir, 'release-req'),
        },
      });

      expect(res.status, `stdout=${res.stdout}\nstderr=${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('pruned 2 stale club-arena-prestage:* image(s)');

      const finalState = JSON.parse(readFileSync(stateFile, 'utf8'));
      expect(new Set(finalState.removed)).toEqual(new Set([stalePrunable1, stalePrunable2]));

      const remaining = new Set(finalState.tags.map((t: { ref: string }) => t.ref));
      expect(remaining.has(freshPrestage)).toBe(true);
      expect(remaining.has(heldByContainerRef)).toBe(true);
      expect(remaining.has(heldByContainerId)).toBe(true);
      expect(remaining.has(sharesSealedId)).toBe(true);
      expect(remaining.has(sharesLeasedId)).toBe(true);
      expect(remaining.has(sharesRollbackId)).toBe(true);
      expect(remaining.has(badTimestampPrestage)).toBe(true);
      expect(remaining.has(hvhReaderTag)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('warns and continues on single prestage docker image rm failure, still runs inode hygiene, and prunes stale freeze-drain-histogram dotfiles', () => {
    const scriptSrc = readFileSync(SCRIPT_PATH, 'utf8');
    // Prestage age calculation must be batched in a single python3 -B call (not forked inside the per-tag loop)
    const prestageSection = scriptSrc.slice(
      scriptSrc.indexOf('pruned_prestage=0'),
      scriptSrc.indexOf('prestage image hygiene:')
    );
    expect(prestageSection).toContain('python3 -B');
    expect(prestageSection).not.toMatch(/die\s+"could not retire stale prestage tag/);

    const base = process.env.TMPDIR || tmpdir();
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, 'retain-prestage-resilient-'));
    try {
      const controlDir = join(dir, 'control');
      const leaseRoot = join(dir, 'leases');
      const binDir = join(dir, 'bin');
      const stagingRoot = join(dir, 'staging');
      const contextsRoot = join(dir, 'contexts');
      const intakeRoot = join(dir, 'intake');
      const releaseReqRoot = join(dir, 'release-req');
      for (const d of [
        controlDir,
        leaseRoot,
        binDir,
        stagingRoot,
        contextsRoot,
        intakeRoot,
        releaseReqRoot,
      ]) {
        mkdirSync(d, { recursive: true });
      }

      const desiredSha = sha40('aaaa0001');
      const runningSha = sha40('bbbb0002');
      const sealedId = imgId('aaaa0001');
      const runningId = imgId('bbbb0002');
      const failingPrestage = 'club-arena-prestage:46000011-1';
      const succeedingPrestage = 'club-arena-prestage:46000012-1';

      writeFileSync(join(controlDir, 'retain-engine-images.sh'), scriptSrc);
      chmodSync(join(controlDir, 'retain-engine-images.sh'), 0o755);
      writeFileSync(
        join(controlDir, 'engine-release-seal.py'),
        `#!/usr/bin/env bash\n[ "$1" = get ] && [ "$2" = desired-sha ] && echo "${desiredSha}"\n`
      );
      chmodSync(join(controlDir, 'engine-release-seal.py'), 0o755);

      writeFileSync(
        join(binDir, 'id'),
        `#!/usr/bin/env bash\nif [ "\${1:-}" = -u ]; then echo 0; else /usr/bin/id "$@"; fi\n`
      );
      chmodSync(join(binDir, 'id'), 0o755);
      writeFileSync(join(binDir, 'flock'), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(binDir, 'flock'), 0o755);
      writeFileSync(
        join(binDir, 'timeout'),
        '#!/usr/bin/env bash\nwhile [[ "${1:-}" == --* ]]; do shift; done\nshift\nexec "$@"\n'
      );
      chmodSync(join(binDir, 'timeout'), 0o755);
      writeFileSync(join(binDir, 'docker'), FAKE_DOCKER_PY);
      chmodSync(join(binDir, 'docker'), 0o755);

      const oldEpoch = Math.floor(Date.now() / 1000) - 3 * 86400;
      const freshEpoch = Math.floor(Date.now() / 1000) - 3600;

      // Stale staging dir to prove inode hygiene STILL runs after a prestage rm failure
      const staleStagingDir = join(stagingRoot, '99999-1');
      mkdirSync(staleStagingDir, { recursive: true });
      writeFileSync(join(staleStagingDir, 'marker'), 'old');
      utimesSync(join(staleStagingDir, 'marker'), oldEpoch, oldEpoch);
      utimesSync(staleStagingDir, oldEpoch, oldEpoch);

      // Stale & fresh freeze-drain-histogram dotfiles + unrelated request file in releaseReqRoot
      const staleHistDotfile = join(releaseReqRoot, '.46000011-1.freeze-drain-histogram.1234.json');
      const freshHistDotfile = join(releaseReqRoot, '.46000099-1.freeze-drain-histogram.5678.json');
      const normalRequestFile = join(releaseReqRoot, '46000011-1.request');
      writeFileSync(staleHistDotfile, '{"startedAt":1}\n');
      utimesSync(staleHistDotfile, oldEpoch, oldEpoch);
      writeFileSync(freshHistDotfile, '{"startedAt":2}\n');
      utimesSync(freshHistDotfile, freshEpoch, freshEpoch);
      writeFileSync(normalRequestFile, 'keep\n');
      utimesSync(normalRequestFile, oldEpoch, oldEpoch);

      const stateFile = join(dir, 'docker-state.json');
      writeFileSync(
        stateFile,
        JSON.stringify({
          containers: [
            {
              name: 'club-arena-engine',
              id: '1'.repeat(64),
              image: `club-arena-engine:${runningSha}`,
              image_id: runningId,
              status: 'Up 2 hours (healthy)',
              release_sha: runningSha,
            },
          ],
          tags: [
            { ref: `club-arena-engine:${desiredSha}`, id: sealedId, created: isoHoursAgo(72) },
            { ref: `club-arena-engine:${runningSha}`, id: runningId, created: isoHoursAgo(48) },
            { ref: failingPrestage, id: imgId('92000001'), created: isoHoursAgo(72) },
            { ref: succeedingPrestage, id: imgId('92000002'), created: isoHoursAgo(72) },
          ],
          fail_rm_refs: [failingPrestage],
          dangling: [],
          calls: [],
          removed: [],
        })
      );

      const res = spawnSync(BASH4, [join(controlDir, 'retain-engine-images.sh')], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH}`,
          FAKE_DOCKER_STATE: stateFile,
          ENGINE_RELEASE_IMAGE_LEASE_ROOT: leaseRoot,
          ENGINE_BUILD_LOCK_FILE: join(dir, 'build.lock'),
          CONTROL_STAGING_ROOT: stagingRoot,
          BUILD_CONTEXTS_ROOT: contextsRoot,
          INTAKE_REQUESTS_ROOT: intakeRoot,
          ENGINE_RELEASE_REQUEST_ROOT: releaseReqRoot,
        },
      });

      expect(res.status, `stdout=${res.stdout}\nstderr=${res.stderr}`).toBe(0);
      expect(res.stderr).toContain('WARN');
      expect(res.stderr).toContain(failingPrestage);
      expect(res.stdout).toContain('pruned 1 stale club-arena-prestage:* image(s)');

      const finalState = JSON.parse(readFileSync(stateFile, 'utf8'));
      expect(finalState.removed).toEqual([succeedingPrestage]);
      expect(finalState.tags.some((t: { ref: string }) => t.ref === failingPrestage)).toBe(true);

      // Inode hygiene still ran: stale staging dir pruned, stale histogram dotfile pruned, fresh & normal files preserved
      expect(() => statSync(staleStagingDir)).toThrow();
      expect(() => statSync(staleHistDotfile)).toThrow();
      expect(statSync(freshHistDotfile).isFile()).toBe(true);
      expect(statSync(normalRequestFile).isFile()).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gates control-staging active-ref collection by systemd unit liveness and terminal results, failing closed to <24h when systemd is unavailable', () => {
    const base = process.env.TMPDIR || tmpdir();
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, 'retain-staging-liveness-'));
    try {
      const makeEnvAndRun = (opts: { systemdAvailable: boolean; activeUnits?: string[] }) => {
        const sub = mkdtempSync(join(dir, 'run-'));
        const controlDir = join(sub, 'control');
        const leaseRoot = join(sub, 'leases');
        const binDir = join(sub, 'bin');
        const stagingRoot = join(sub, 'control-staging');
        const contextsRoot = join(sub, 'contexts');
        const intakeRoot = join(sub, 'intake');
        const releaseReqRoot = join(sub, 'release-req');
        const resultsRoot = join(sub, 'release-results');
        for (const d of [
          controlDir,
          leaseRoot,
          binDir,
          stagingRoot,
          contextsRoot,
          intakeRoot,
          releaseReqRoot,
          resultsRoot,
        ]) {
          mkdirSync(d, { recursive: true });
        }

        const desiredSha = sha40('aaaa0001');
        const runningSha = sha40('bbbb0002');
        writeFileSync(
          join(controlDir, 'retain-engine-images.sh'),
          readFileSync(SCRIPT_PATH, 'utf8')
        );
        chmodSync(join(controlDir, 'retain-engine-images.sh'), 0o755);
        writeFileSync(
          join(controlDir, 'engine-release-seal.py'),
          `#!/usr/bin/env bash\n[ "$1" = get ] && [ "$2" = desired-sha ] && echo "${desiredSha}"\n`
        );
        chmodSync(join(controlDir, 'engine-release-seal.py'), 0o755);

        writeFileSync(
          join(binDir, 'id'),
          `#!/usr/bin/env bash\nif [ "\${1:-}" = -u ]; then echo 0; else /usr/bin/id "$@"; fi\n`
        );
        chmodSync(join(binDir, 'id'), 0o755);
        writeFileSync(join(binDir, 'flock'), '#!/usr/bin/env bash\nexit 0\n');
        chmodSync(join(binDir, 'flock'), 0o755);
        writeFileSync(
          join(binDir, 'timeout'),
          '#!/usr/bin/env bash\nwhile [[ "${1:-}" == --* ]]; do shift; done\nshift\nexec "$@"\n'
        );
        chmodSync(join(binDir, 'timeout'), 0o755);
        writeFileSync(join(binDir, 'docker'), FAKE_DOCKER_PY);
        chmodSync(join(binDir, 'docker'), 0o755);

        if (opts.systemdAvailable) {
          const unitsFile = join(sub, 'systemd-units.txt');
          writeFileSync(unitsFile, `${(opts.activeUnits ?? []).join('\n')}\n`);
          writeFileSync(
            join(binDir, 'systemctl'),
            `#!/usr/bin/env bash\nif [ "\${1:-}" = list-units ]; then\n  cat ${JSON.stringify(unitsFile)}\n  exit 0\nfi\nexit 0\n`
          );
        } else {
          writeFileSync(
            join(binDir, 'systemctl'),
            '#!/usr/bin/env bash\necho "System has not been booted with systemd" >&2\nexit 1\n'
          );
        }
        chmodSync(join(binDir, 'systemctl'), 0o755);

        const oldEpoch = Math.floor(Date.now() / 1000) - 10 * 86400; // 10 days old
        const freshEpoch = Math.floor(Date.now() / 1000) - 2 * 3600; // 2 hours old

        const makeDir = (name: string, epoch: number) => {
          const p = join(stagingRoot, name);
          mkdirSync(p, { recursive: true });
          writeFileSync(join(p, 'marker'), name);
          utimesSync(join(p, 'marker'), epoch, epoch);
          utimesSync(p, epoch, epoch);
          return p;
        };
        const makeReq = (rootDir: string, filename: string, content: string, epoch: number) => {
          const p = join(rootDir, filename);
          writeFileSync(p, content);
          utimesSync(p, epoch, epoch);
          return p;
        };

        // 1. Historical intake request (>24h) with terminal result & inactive unit -> MUST prune staging dir
        const termIntakeDir = makeDir('10001-1', oldEpoch);
        const termIntakeReq = makeReq(intakeRoot, '10001-1.request', 'target=abc\n', oldEpoch);
        writeFileSync(
          join(resultsRoot, '10001-1.json'),
          JSON.stringify({ schema: 1, runId: '10001-1', result: 'sealed' })
        );

        // 2. Historical release request (>24h) with terminal failed result & inactive unit -> MUST prune staging dir
        const termReleaseDir = makeDir('10002-1', oldEpoch);
        const termReleaseReq = makeReq(releaseReqRoot, '10002-1.request', 'sha=abc\n', oldEpoch);
        writeFileSync(
          join(resultsRoot, '10002-1.json'),
          JSON.stringify({ schema: 1, runId: '10002-1', result: 'failed' })
        );

        // 3. Old request (>24h) whose release systemd unit IS active -> MUST preserve when systemd available
        const activeReleaseDir = makeDir('10003-1', oldEpoch);
        makeReq(releaseReqRoot, '10003-1.request', 'sha=abc\n', oldEpoch);

        // 4. Old request (>24h) whose intake systemd unit IS activating -> MUST preserve when systemd available
        const activatingIntakeDir = makeDir('10004-1', oldEpoch);
        makeReq(intakeRoot, '10004-1.request', 'target=abc\n', oldEpoch);

        // 5. Fresh request (<24h) lacking a terminal result (no active unit) -> MUST preserve
        const freshNoResultDir = makeDir('10005-1', oldEpoch);
        makeReq(intakeRoot, '10005-1.request', 'target=abc\n', freshEpoch);

        // 6. Old request (>24h) lacking a terminal result and NO active unit -> MUST prune
        const oldNoResultDir = makeDir('10006-1', oldEpoch);
        makeReq(intakeRoot, '10006-1.request', 'target=abc\n', oldEpoch);

        const stateFile = join(sub, 'docker-state.json');
        writeFileSync(
          stateFile,
          JSON.stringify({
            containers: [
              {
                name: 'club-arena-engine',
                id: '1'.repeat(64),
                image: `club-arena-engine:${runningSha}`,
                image_id: imgId('bbbb0002'),
                status: 'Up 2 hours (healthy)',
                release_sha: runningSha,
              },
            ],
            tags: [
              {
                ref: `club-arena-engine:${desiredSha}`,
                id: imgId('aaaa0001'),
                created: isoHoursAgo(48),
              },
              {
                ref: `club-arena-engine:${runningSha}`,
                id: imgId('bbbb0002'),
                created: isoHoursAgo(24),
              },
            ],
            dangling: [],
            calls: [],
            removed: [],
          })
        );

        const res = spawnSync(BASH4, [join(controlDir, 'retain-engine-images.sh')], {
          encoding: 'utf8',
          env: {
            PATH: `${binDir}:${process.env.PATH}`,
            FAKE_DOCKER_STATE: stateFile,
            ENGINE_RELEASE_IMAGE_LEASE_ROOT: leaseRoot,
            ENGINE_BUILD_LOCK_FILE: join(sub, 'build.lock'),
            CONTROL_STAGING_ROOT: stagingRoot,
            BUILD_CONTEXTS_ROOT: contextsRoot,
            INTAKE_REQUESTS_ROOT: intakeRoot,
            ENGINE_RELEASE_REQUEST_ROOT: releaseReqRoot,
            ENGINE_RELEASE_RESULT_DIR: resultsRoot,
          },
        });

        return {
          res,
          paths: {
            termIntakeDir,
            termIntakeReq,
            termReleaseDir,
            termReleaseReq,
            activeReleaseDir,
            activatingIntakeDir,
            freshNoResultDir,
            oldNoResultDir,
          },
        };
      };

      // Case A: systemd available
      const liveRun = makeEnvAndRun({
        systemdAvailable: true,
        activeUnits: [
          'club-arena-engine-release-v1@10003-1.service loaded active running Release 10003-1',
          'club-arena-engine-intake-v1@10004-1.service loaded activating start Intake 10004-1',
          'club-arena-engine-release-v1@10001-1.service loaded inactive dead Release 10001-1',
          'club-arena-engine-release-v1@10002-1.service loaded failed failed Release 10002-1',
        ],
      });
      expect(liveRun.res.status, `stdout=${liveRun.res.stdout}\nstderr=${liveRun.res.stderr}`).toBe(
        0
      );
      // Historical terminal & stale non-active staging dirs ARE pruned
      expect(() => statSync(liveRun.paths.termIntakeDir)).toThrow();
      expect(() => statSync(liveRun.paths.termReleaseDir)).toThrow();
      expect(() => statSync(liveRun.paths.oldNoResultDir)).toThrow();
      // Request files themselves are untouched
      expect(statSync(liveRun.paths.termIntakeReq).isFile()).toBe(true);
      expect(statSync(liveRun.paths.termReleaseReq).isFile()).toBe(true);
      // Active/activating systemd units and <24h non-terminal request dirs ARE preserved
      expect(statSync(liveRun.paths.activeReleaseDir).isDirectory()).toBe(true);
      expect(statSync(liveRun.paths.activatingIntakeDir).isDirectory()).toBe(true);
      expect(statSync(liveRun.paths.freshNoResultDir).isDirectory()).toBe(true);

      // Case B: systemd unavailable (fail-closed to preserving <24h requests, still pruning old terminal ones)
      const fallbackRun = makeEnvAndRun({ systemdAvailable: false });
      expect(
        fallbackRun.res.status,
        `stdout=${fallbackRun.res.stdout}\nstderr=${fallbackRun.res.stderr}`
      ).toBe(0);
      expect(() => statSync(fallbackRun.paths.termIntakeDir)).toThrow();
      expect(() => statSync(fallbackRun.paths.termReleaseDir)).toThrow();
      expect(() => statSync(fallbackRun.paths.oldNoResultDir)).toThrow();
      expect(statSync(fallbackRun.paths.freshNoResultDir).isDirectory()).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses BuildKit --max-used-space 10GB with non-fatal stderr logging and retires orphaned .lease files to unpin leaked engine images', () => {
    const scriptSrc = readFileSync(SCRIPT_PATH, 'utf8');
    expect(scriptSrc).toContain(
      'docker builder prune --force --filter until=168h --max-used-space 10GB'
    );
    expect(scriptSrc).not.toContain('--keep-storage');

    const base = process.env.TMPDIR || tmpdir();
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, 'retain-orphaned-leases-'));
    try {
      const controlDir = join(dir, 'control');
      const leaseRoot = join(dir, 'leases');
      const binDir = join(dir, 'bin');
      const stagingRoot = join(dir, 'staging');
      const contextsRoot = join(dir, 'contexts');
      const intakeRoot = join(dir, 'intake');
      const releaseReqRoot = join(dir, 'release-req');
      const resultsRoot = join(dir, 'release-results');
      for (const d of [
        controlDir,
        leaseRoot,
        binDir,
        stagingRoot,
        contextsRoot,
        intakeRoot,
        releaseReqRoot,
        resultsRoot,
      ]) {
        mkdirSync(d, { recursive: true });
      }

      const desiredSha = sha40('aaaa0001');
      const runningSha = sha40('bbbb0002');
      const rollbacks = [1, 2, 3, 4, 5].map((i) => sha40(`1111000${i}`));
      const orphanedTerminalSha = sha40('c1000001');
      const orphanedOldSha = sha40('c2000002');
      const activeUnitSha = sha40('c3000003');
      const liveContainerSha = sha40('c4000004');
      const freshLeaseSha = sha40('c5000005');

      writeFileSync(join(controlDir, 'retain-engine-images.sh'), scriptSrc);
      chmodSync(join(controlDir, 'retain-engine-images.sh'), 0o755);
      writeFileSync(
        join(controlDir, 'engine-release-seal.py'),
        `#!/usr/bin/env bash\n[ "$1" = get ] && [ "$2" = desired-sha ] && echo "${desiredSha}"\n`
      );
      chmodSync(join(controlDir, 'engine-release-seal.py'), 0o755);

      writeFileSync(
        join(binDir, 'id'),
        `#!/usr/bin/env bash\nif [ "\${1:-}" = -u ]; then echo 0; else /usr/bin/id "$@"; fi\n`
      );
      chmodSync(join(binDir, 'id'), 0o755);
      writeFileSync(join(binDir, 'flock'), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(binDir, 'flock'), 0o755);
      writeFileSync(
        join(binDir, 'timeout'),
        '#!/usr/bin/env bash\nwhile [[ "${1:-}" == --* ]]; do shift; done\nshift\nexec "$@"\n'
      );
      chmodSync(join(binDir, 'timeout'), 0o755);
      writeFileSync(join(binDir, 'docker'), FAKE_DOCKER_PY);
      chmodSync(join(binDir, 'docker'), 0o755);
      writeFileSync(
        join(binDir, 'systemctl'),
        `#!/usr/bin/env bash\nif [ "\${1:-}" = list-units ]; then\n  printf '%s\\n' 'club-arena-engine-release-v1@30003-1.service loaded active running Release 30003-1'\n  printf '%s\\n' 'club-arena-engine-release-v1@30001-1.service loaded inactive dead Release 30001-1'\n  exit 0\nfi\nexit 0\n`
      );
      chmodSync(join(binDir, 'systemctl'), 0o755);

      const old10d = Math.floor(Date.now() / 1000) - 10 * 86400;
      const fresh2h = Math.floor(Date.now() / 1000) - 2 * 3600;

      // 1. Orphaned lease: terminal result exists + systemd unit inactive -> retire & unpin
      const orphanTermLease = join(leaseRoot, '30001-1.lease');
      writeFileSync(orphanTermLease, `${orphanedTerminalSha}\n`);
      utimesSync(orphanTermLease, fresh2h, fresh2h);
      writeFileSync(
        join(resultsRoot, '30001-1.json'),
        JSON.stringify({ schema: 1, runId: '30001-1', result: 'sealed' })
      );

      // 2. Orphaned lease: >7d old, no terminal result, no live container/unit -> retire & unpin
      const orphanOldLease = join(leaseRoot, '30002-1.lease');
      writeFileSync(orphanOldLease, `${orphanedOldSha}\n`);
      utimesSync(orphanOldLease, old10d, old10d);

      // 3. Active systemd unit lease (even with terminal result & >7d old) -> MUST keep & protect
      const activeUnitLease = join(leaseRoot, '30003-1.lease');
      writeFileSync(activeUnitLease, `${activeUnitSha}\n`);
      utimesSync(activeUnitLease, old10d, old10d);
      writeFileSync(
        join(resultsRoot, '30003-1.json'),
        JSON.stringify({ schema: 1, runId: '30003-1', result: 'sealed' })
      );

      // 4. >7d lease with NO terminal result but live running container -> MUST keep & protect
      const liveContainerLease = join(leaseRoot, '30004-1.lease');
      writeFileSync(liveContainerLease, `${liveContainerSha}\n`);
      utimesSync(liveContainerLease, old10d, old10d);

      // 5. Fresh (<7d) lease with no terminal result -> MUST keep & protect
      const freshLease = join(leaseRoot, '30005-1.lease');
      writeFileSync(freshLease, `${freshLeaseSha}\n`);
      utimesSync(freshLease, fresh2h, fresh2h);

      const stateFile = join(dir, 'docker-state.json');
      writeFileSync(
        stateFile,
        JSON.stringify({
          containers: [
            {
              name: 'club-arena-engine',
              id: '1'.repeat(64),
              image: `club-arena-engine:${runningSha}`,
              image_id: imgId('bbbb0002'),
              status: 'Up 2 hours (healthy)',
              release_sha: runningSha,
            },
            {
              name: 'live-canary-shadow',
              id: '2'.repeat(64),
              image: `club-arena-engine:${liveContainerSha}`,
              image_id: imgId('c4000004'),
              status: 'Up 4 hours (healthy)',
              release_sha: liveContainerSha,
            },
          ],
          tags: [
            {
              ref: `club-arena-engine:${desiredSha}`,
              id: imgId('aaaa0001'),
              created: isoHoursAgo(48),
            },
            {
              ref: `club-arena-engine:${runningSha}`,
              id: imgId('bbbb0002'),
              created: isoHoursAgo(24),
            },
            ...rollbacks.map((r, i) => ({
              ref: `club-arena-engine:${r}`,
              id: imgId(`1111000${i + 1}`),
              created: isoHoursAgo(48 + i),
            })),
            {
              ref: `club-arena-engine:${orphanedTerminalSha}`,
              id: imgId('c1000001'),
              created: isoHoursAgo(72),
            },
            {
              ref: `club-arena-engine:${orphanedOldSha}`,
              id: imgId('c2000002'),
              created: isoHoursAgo(240),
            },
            {
              ref: `club-arena-engine:${activeUnitSha}`,
              id: imgId('c3000003'),
              created: isoHoursAgo(240),
            },
            {
              ref: `club-arena-engine:${liveContainerSha}`,
              id: imgId('c4000004'),
              created: isoHoursAgo(240),
            },
            {
              ref: `club-arena-engine:${freshLeaseSha}`,
              id: imgId('c5000005'),
              created: isoHoursAgo(2),
            },
          ],
          fail_builder_prune: 'buildkit prune simulated stderr failure',
          dangling: [],
          calls: [],
          removed: [],
        })
      );

      const res = spawnSync(BASH4, [join(controlDir, 'retain-engine-images.sh')], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH}`,
          FAKE_DOCKER_STATE: stateFile,
          ENGINE_RELEASE_IMAGE_LEASE_ROOT: leaseRoot,
          ENGINE_BUILD_LOCK_FILE: join(dir, 'build.lock'),
          CONTROL_STAGING_ROOT: stagingRoot,
          BUILD_CONTEXTS_ROOT: contextsRoot,
          INTAKE_REQUESTS_ROOT: intakeRoot,
          ENGINE_RELEASE_REQUEST_ROOT: releaseReqRoot,
          ENGINE_RELEASE_RESULT_DIR: resultsRoot,
        },
      });

      expect(res.status, `stdout=${res.stdout}\nstderr=${res.stderr}`).toBe(0);
      // BuildKit prune used --max-used-space 10GB and logged stderr non-fatally
      const finalState = JSON.parse(readFileSync(stateFile, 'utf8'));
      const builderCall = (finalState.calls as string[][]).find(
        (c) => c[0] === 'builder' && c[1] === 'prune'
      );
      expect(builderCall).toEqual([
        'builder',
        'prune',
        '--force',
        '--filter',
        'until=168h',
        '--max-used-space',
        '10GB',
      ]);
      expect(res.stderr).toContain('buildkit prune simulated stderr failure');

      // Orphaned leases retired & their leaked images unpinned and removed
      expect(() => statSync(orphanTermLease)).toThrow();
      expect(() => statSync(orphanOldLease)).toThrow();
      expect(new Set(finalState.removed)).toEqual(
        new Set([`club-arena-engine:${orphanedTerminalSha}`, `club-arena-engine:${orphanedOldSha}`])
      );

      // Active unit, live container, and fresh leases stay intact & pinned
      expect(statSync(activeUnitLease).isFile()).toBe(true);
      expect(statSync(liveContainerLease).isFile()).toBe(true);
      expect(statSync(freshLease).isFile()).toBe(true);
      const remainingRefs = new Set((finalState.tags as Array<{ ref: string }>).map((t) => t.ref));
      expect(remainingRefs.has(`club-arena-engine:${activeUnitSha}`)).toBe(true);
      expect(remainingRefs.has(`club-arena-engine:${liveContainerSha}`)).toBe(true);
      expect(remainingRefs.has(`club-arena-engine:${freshLeaseSha}`)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('retires completed stale per-run systemd unit files while protecting active, fresh, template, and companion units', () => {
    const scriptSrc = readFileSync(SCRIPT_PATH, 'utf8');
    const base = process.env.TMPDIR || tmpdir();
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, 'retain-systemd-units-'));
    try {
      const runScenario = (opts: { systemdAvailable: boolean; activeUnits?: string[] }) => {
        const sub = mkdtempSync(join(dir, 'run-'));
        const controlDir = join(sub, 'control');
        const leaseRoot = join(sub, 'leases');
        const binDir = join(sub, 'bin');
        const stagingRoot = join(sub, 'staging');
        const contextsRoot = join(sub, 'contexts');
        const intakeRoot = join(sub, 'intake');
        const releaseReqRoot = join(sub, 'release-req');
        const resultsRoot = join(sub, 'release-results');
        const unitDir = join(sub, 'systemd-units');
        const wantsDir = join(unitDir, 'multi-user.target.wants');
        const systemctlLog = join(sub, 'systemctl.log');
        for (const d of [
          controlDir,
          leaseRoot,
          binDir,
          stagingRoot,
          contextsRoot,
          intakeRoot,
          releaseReqRoot,
          resultsRoot,
          unitDir,
          wantsDir,
        ]) {
          mkdirSync(d, { recursive: true });
        }

        const desiredSha = sha40('aaaa0001');
        const runningSha = sha40('bbbb0002');
        writeFileSync(join(controlDir, 'retain-engine-images.sh'), scriptSrc);
        chmodSync(join(controlDir, 'retain-engine-images.sh'), 0o755);
        writeFileSync(
          join(controlDir, 'engine-release-seal.py'),
          `#!/usr/bin/env bash\n[ "$1" = get ] && [ "$2" = desired-sha ] && echo "${desiredSha}"\n`
        );
        chmodSync(join(controlDir, 'engine-release-seal.py'), 0o755);

        writeFileSync(
          join(binDir, 'id'),
          `#!/usr/bin/env bash\nif [ "\${1:-}" = -u ]; then echo 0; else /usr/bin/id "$@"; fi\n`
        );
        chmodSync(join(binDir, 'id'), 0o755);
        writeFileSync(join(binDir, 'flock'), '#!/usr/bin/env bash\nexit 0\n');
        chmodSync(join(binDir, 'flock'), 0o755);
        writeFileSync(
          join(binDir, 'timeout'),
          '#!/usr/bin/env bash\nwhile [[ "${1:-}" == --* ]]; do shift; done\nshift\nexec "$@"\n'
        );
        chmodSync(join(binDir, 'timeout'), 0o755);
        writeFileSync(join(binDir, 'docker'), FAKE_DOCKER_PY);
        chmodSync(join(binDir, 'docker'), 0o755);

        writeFileSync(systemctlLog, '');
        if (opts.systemdAvailable) {
          const unitsFile = join(sub, 'active-units.txt');
          writeFileSync(unitsFile, `${(opts.activeUnits ?? []).join('\n')}\n`);
          writeFileSync(
            join(binDir, 'systemctl'),
            `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(systemctlLog)}\nif [ "\${1:-}" = list-units ]; then\n  cat ${JSON.stringify(unitsFile)}\n  exit 0\nfi\nexit 0\n`
          );
        } else {
          writeFileSync(
            join(binDir, 'systemctl'),
            `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(systemctlLog)}\necho "System has not been booted with systemd" >&2\nexit 1\n`
          );
        }
        chmodSync(join(binDir, 'systemctl'), 0o755);

        const old10d = Math.floor(Date.now() / 1000) - 10 * 86400;
        const fresh2h = Math.floor(Date.now() / 1000) - 2 * 3600;
        const makeUnit = (name: string, epoch: number) => {
          const p = join(unitDir, name);
          writeFileSync(p, `[Unit]\nDescription=${name}\n`);
          utimesSync(p, epoch, epoch);
          return p;
        };

        // Terminal & inactive per-run units -> MUST be retired
        const staleIntakeSvc = makeUnit('club-arena-engine-intake-v1@40001-1.service', fresh2h);
        const staleIntakePath = makeUnit('club-arena-engine-intake-v1@40001-1.path', fresh2h);
        writeFileSync(
          join(resultsRoot, '40001-1.json'),
          JSON.stringify({ schema: 1, runId: '40001-1', result: 'sealed' })
        );
        const staleReleaseSvc = makeUnit('club-arena-engine-release-v1@40002-1.service', fresh2h);
        writeFileSync(
          join(resultsRoot, '40002-1.json'),
          JSON.stringify({ schema: 1, runId: '40002-1', result: 'failed' })
        );
        // >7d orphan legacy reconciliation unit with no result file -> MUST be retired
        const staleLegacySvc = makeUnit(
          'club-arena-engine-legacy-reconciliation-v1@40003-1.service',
          old10d
        );

        // Active systemd unit (even >7d & terminal) -> MUST be preserved
        const activeReleaseSvc = makeUnit('club-arena-engine-release-v1@40004-1.service', old10d);
        writeFileSync(
          join(resultsRoot, '40004-1.json'),
          JSON.stringify({ schema: 1, runId: '40004-1', result: 'sealed' })
        );

        // Fresh (<7d) per-run unit with no terminal result -> MUST be preserved
        const freshIntakeSvc = makeUnit('club-arena-engine-intake-v1@40005-1.service', fresh2h);

        // Template & companion units -> MUST NEVER be touched
        const protectedFiles = [
          makeUnit('club-arena-engine-intake-v1@.service', old10d),
          makeUnit('club-arena-engine-intake-v1@.path', old10d),
          makeUnit('club-arena-engine-release-v1@.service', old10d),
          makeUnit('club-arena-engine-legacy-reconciliation-v1@.service', old10d),
          makeUnit('bounded-restarts.conf', old10d),
          makeUnit('club-arena-engine-crash-restart.service', old10d),
          makeUnit('club-arena-engine-money-health.service', old10d),
          makeUnit('club-arena-engine-verify.service', old10d),
        ];

        const stateFile = join(sub, 'docker-state.json');
        writeFileSync(
          stateFile,
          JSON.stringify({
            containers: [
              {
                name: 'club-arena-engine',
                id: '1'.repeat(64),
                image: `club-arena-engine:${runningSha}`,
                image_id: imgId('bbbb0002'),
                status: 'Up 2 hours (healthy)',
                release_sha: runningSha,
              },
            ],
            tags: [
              {
                ref: `club-arena-engine:${desiredSha}`,
                id: imgId('aaaa0001'),
                created: isoHoursAgo(48),
              },
              {
                ref: `club-arena-engine:${runningSha}`,
                id: imgId('bbbb0002'),
                created: isoHoursAgo(24),
              },
            ],
            dangling: [],
            calls: [],
            removed: [],
          })
        );

        const env = {
          PATH: `${binDir}:${process.env.PATH}`,
          FAKE_DOCKER_STATE: stateFile,
          ENGINE_RELEASE_IMAGE_LEASE_ROOT: leaseRoot,
          ENGINE_BUILD_LOCK_FILE: join(sub, 'build.lock'),
          CONTROL_STAGING_ROOT: stagingRoot,
          BUILD_CONTEXTS_ROOT: contextsRoot,
          INTAKE_REQUESTS_ROOT: intakeRoot,
          ENGINE_RELEASE_REQUEST_ROOT: releaseReqRoot,
          ENGINE_RELEASE_RESULT_DIR: resultsRoot,
          ENGINE_SYSTEMD_UNIT_DIR: unitDir,
        };

        const res = spawnSync(BASH4, [join(controlDir, 'retain-engine-images.sh')], {
          encoding: 'utf8',
          env,
        });
        return {
          res,
          env,
          controlDir,
          systemctlLog,
          staleIntakeSvc,
          staleIntakePath,
          staleReleaseSvc,
          staleLegacySvc,
          activeReleaseSvc,
          freshIntakeSvc,
          protectedFiles,
        };
      };

      // Case A: systemd available -> retires 4 stale per-run files and runs daemon-reload once
      const live = runScenario({
        systemdAvailable: true,
        activeUnits: [
          'club-arena-engine-release-v1@40004-1.service loaded active running Release 40004-1',
          'club-arena-engine-release-v1@40002-1.service loaded failed failed Release 40002-1',
          'club-arena-engine-intake-v1@40001-1.service loaded inactive dead Intake 40001-1',
        ],
      });
      expect(live.res.status, `stdout=${live.res.stdout}\nstderr=${live.res.stderr}`).toBe(0);
      expect(existsSync(live.staleIntakeSvc)).toBe(false);
      expect(existsSync(live.staleIntakePath)).toBe(false);
      expect(existsSync(live.staleReleaseSvc)).toBe(false);
      expect(existsSync(live.staleLegacySvc)).toBe(false);
      expect(existsSync(live.activeReleaseSvc)).toBe(true);
      expect(existsSync(live.freshIntakeSvc)).toBe(true);
      for (const p of live.protectedFiles) {
        expect(existsSync(p), `protected unit file must never be removed: ${p}`).toBe(true);
      }
      const calls1 = readFileSync(live.systemctlLog, 'utf8').trim().split('\n');
      expect(calls1.filter((l) => l.trim() === 'daemon-reload')).toHaveLength(1);

      // Second run with nothing left to retire -> must NOT call daemon-reload again
      writeFileSync(live.systemctlLog, '');
      const live2 = spawnSync(BASH4, [join(live.controlDir, 'retain-engine-images.sh')], {
        encoding: 'utf8',
        env: live.env,
      });
      expect(live2.status, `stdout=${live2.stdout}\nstderr=${live2.stderr}`).toBe(0);
      const calls2 = readFileSync(live.systemctlLog, 'utf8').trim().split('\n');
      expect(calls2.filter((l) => l.trim() === 'daemon-reload')).toHaveLength(0);

      // Case B: systemd unavailable -> fail-closed: ZERO per-run unit files removed
      const offline = runScenario({ systemdAvailable: false });
      expect(offline.res.status, `stdout=${offline.res.stdout}\nstderr=${offline.res.stderr}`).toBe(
        0
      );
      expect(existsSync(offline.staleIntakeSvc)).toBe(true);
      expect(existsSync(offline.staleIntakePath)).toBe(true);
      expect(existsSync(offline.staleReleaseSvc)).toBe(true);
      expect(existsSync(offline.staleLegacySvc)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces idempotent journald disk cap (1G/14day) and retains 14 daily audit receipt backups with checksums', () => {
    const scriptSrc = readFileSync(SCRIPT_PATH, 'utf8');
    const base = process.env.TMPDIR || tmpdir();
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, 'retain-journald-audit-'));
    try {
      const controlDir = join(dir, 'control');
      const leaseRoot = join(dir, 'leases');
      const binDir = join(dir, 'bin');
      const stagingRoot = join(dir, 'staging');
      const contextsRoot = join(dir, 'contexts');
      const intakeRoot = join(dir, 'intake');
      const releaseReqRoot = join(dir, 'release-req');
      const resultsRoot = join(dir, 'release-results');
      const stateDir = join(dir, 'state');
      const journaldDir = join(dir, 'etc-systemd', 'journald.conf.d');
      const auditBackupRoot = join(stateDir, 'audit-backups');
      for (const d of [
        controlDir,
        leaseRoot,
        binDir,
        stagingRoot,
        contextsRoot,
        intakeRoot,
        releaseReqRoot,
        resultsRoot,
        stateDir,
        join(dir, 'etc-systemd'),
        auditBackupRoot,
      ]) {
        mkdirSync(d, { recursive: true });
      }

      const desiredSha = sha40('aaaa0001');
      const runningSha = sha40('bbbb0002');
      writeFileSync(join(controlDir, 'retain-engine-images.sh'), scriptSrc);
      chmodSync(join(controlDir, 'retain-engine-images.sh'), 0o755);
      writeFileSync(
        join(controlDir, 'engine-release-seal.py'),
        `#!/usr/bin/env bash\n[ "$1" = get ] && [ "$2" = desired-sha ] && echo "${desiredSha}"\n`
      );
      chmodSync(join(controlDir, 'engine-release-seal.py'), 0o755);

      writeFileSync(
        join(binDir, 'id'),
        `#!/usr/bin/env bash\nif [ "\${1:-}" = -u ]; then echo 0; else /usr/bin/id "$@"; fi\n`
      );
      chmodSync(join(binDir, 'id'), 0o755);
      writeFileSync(join(binDir, 'flock'), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(binDir, 'flock'), 0o755);
      writeFileSync(
        join(binDir, 'timeout'),
        '#!/usr/bin/env bash\nwhile [[ "${1:-}" == --* ]]; do shift; done\nshift\nexec "$@"\n'
      );
      chmodSync(join(binDir, 'timeout'), 0o755);
      writeFileSync(join(binDir, 'docker'), FAKE_DOCKER_PY);
      chmodSync(join(binDir, 'docker'), 0o755);
      writeFileSync(join(binDir, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(binDir, 'systemctl'), 0o755);

      const journalctlLog = join(dir, 'journalctl.log');
      writeFileSync(journalctlLog, '');
      writeFileSync(
        join(binDir, 'journalctl'),
        `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(journalctlLog)}\nif [ "\${FAIL_JOURNALCTL:-0}" = 1 ]; then echo "simulated vacuum error" >&2; exit 1; fi\nexit 0\n`
      );
      chmodSync(join(binDir, 'journalctl'), 0o755);

      const auditContent = '{"event":"sealed","runId":"100-1"}\n';
      const sealContent = JSON.stringify({ desiredSha, schema: 1 }) + '\n';
      const auditFile = join(stateDir, 'engine-release-audit.jsonl');
      const sealFile = join(stateDir, 'engine-release-seal.json');
      writeFileSync(auditFile, auditContent);
      writeFileSync(sealFile, sealContent);
      const expectedAuditSha = createHash('sha256').update(auditContent).digest('hex');
      const expectedSealSha = createHash('sha256').update(sealContent).digest('hex');

      // Pre-populate 16 older daily backup dirs -> today makes 17 -> 3 oldest must be pruned (keep 14)
      for (let d = 1; d <= 16; d++) {
        const dayName = `2026-10-${String(d).padStart(2, '0')}`;
        const p = join(auditBackupRoot, dayName);
        mkdirSync(p, { recursive: true });
        writeFileSync(join(p, 'engine-release-seal.json'), `{}\n`);
      }

      const stateFile = join(dir, 'docker-state.json');
      writeFileSync(
        stateFile,
        JSON.stringify({
          containers: [
            {
              name: 'club-arena-engine',
              id: '1'.repeat(64),
              image: `club-arena-engine:${runningSha}`,
              image_id: imgId('bbbb0002'),
              status: 'Up 2 hours (healthy)',
              release_sha: runningSha,
            },
          ],
          tags: [
            {
              ref: `club-arena-engine:${desiredSha}`,
              id: imgId('aaaa0001'),
              created: isoHoursAgo(48),
            },
            {
              ref: `club-arena-engine:${runningSha}`,
              id: imgId('bbbb0002'),
              created: isoHoursAgo(24),
            },
          ],
          dangling: [],
          calls: [],
          removed: [],
        })
      );

      const baseEnv = {
        PATH: `${binDir}:${process.env.PATH}`,
        FAKE_DOCKER_STATE: stateFile,
        ENGINE_RELEASE_IMAGE_LEASE_ROOT: leaseRoot,
        ENGINE_BUILD_LOCK_FILE: join(dir, 'build.lock'),
        CONTROL_STAGING_ROOT: stagingRoot,
        BUILD_CONTEXTS_ROOT: contextsRoot,
        INTAKE_REQUESTS_ROOT: intakeRoot,
        ENGINE_RELEASE_REQUEST_ROOT: releaseReqRoot,
        ENGINE_RELEASE_RESULT_DIR: resultsRoot,
        ENGINE_JOURNALD_CONF_DIR: journaldDir,
        ENGINE_RELEASE_STATE_DIR: stateDir,
        ENGINE_RELEASE_AUDIT_FILE: auditFile,
        ENGINE_RELEASE_STATE_FILE: sealFile,
        ENGINE_AUDIT_BACKUP_ROOT: auditBackupRoot,
      };

      const res1 = spawnSync(BASH4, [join(controlDir, 'retain-engine-images.sh')], {
        encoding: 'utf8',
        env: baseEnv,
      });
      expect(res1.status, `stdout=${res1.stdout}\nstderr=${res1.stderr}`).toBe(0);

      // 3b: journald drop-in written and vacuum executed
      const confPath = join(journaldDir, '90-club-arena-retention.conf');
      expect(existsSync(confPath)).toBe(true);
      const confText = readFileSync(confPath, 'utf8');
      expect(confText).toContain('[Journal]');
      expect(confText).toContain('SystemMaxUse=1G');
      expect(confText).toContain('MaxRetentionSec=14day');
      expect(readFileSync(journalctlLog, 'utf8')).toContain('--vacuum-size=1G');

      // 3c: daily audit backup created with exact bytes + checksums + 14-day retention
      const todayUtc = new Date().toISOString().slice(0, 10);
      const todayDir = join(auditBackupRoot, todayUtc);
      expect(readFileSync(join(todayDir, 'engine-release-audit.jsonl'), 'utf8')).toBe(auditContent);
      expect(readFileSync(join(todayDir, 'engine-release-seal.json'), 'utf8')).toBe(sealContent);
      const checksumText = readFileSync(join(todayDir, 'checksums.sha256'), 'utf8');
      expect(checksumText).toContain(`${expectedAuditSha}  engine-release-audit.jsonl`);
      expect(checksumText).toContain(`${expectedSealSha}  engine-release-seal.json`);
      const remainingDays = readdirSync(auditBackupRoot).sort();
      expect(remainingDays).toHaveLength(14);
      expect(remainingDays).toContain(todayUtc);
      expect(remainingDays).not.toContain('2026-10-01');
      expect(remainingDays).not.toContain('2026-10-02');
      expect(remainingDays).not.toContain('2026-10-03');
      expect(res1.stdout).toContain(
        `[retain-engine-images] audit backup: day=${todayUtc} audit_sha256=${expectedAuditSha} seal_sha256=${expectedSealSha}`
      );

      // Idempotent second run + non-fatal journalctl failure
      const mtimeBefore = statSync(confPath).mtimeMs;
      const res2 = spawnSync(BASH4, [join(controlDir, 'retain-engine-images.sh')], {
        encoding: 'utf8',
        env: { ...baseEnv, FAIL_JOURNALCTL: '1' },
      });
      expect(res2.status, `stdout=${res2.stdout}\nstderr=${res2.stderr}`).toBe(0);
      expect(statSync(confPath).mtimeMs).toBe(mtimeBefore);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('retires systemd /dev/null mask symlinks while refusing foreign symlinks and warns when unit/journald dirs are read-only (Bugs 1B & 1C)', () => {
    const scriptSrc = readFileSync(SCRIPT_PATH, 'utf8');
    const base = process.env.TMPDIR || tmpdir();
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, 'retain-masks-and-ro-'));
    try {
      const controlDir = join(dir, 'control');
      const leaseRoot = join(dir, 'leases');
      const binDir = join(dir, 'bin');
      const stagingRoot = join(dir, 'staging');
      const contextsRoot = join(dir, 'contexts');
      const intakeRoot = join(dir, 'intake');
      const releaseReqRoot = join(dir, 'release-req');
      const resultsRoot = join(dir, 'release-results');
      const unitDir = join(dir, 'systemd-units');
      const roUnitDir = join(dir, 'ro-systemd-units');
      const roJournaldDir = join(dir, 'ro-journald');
      const foreignTarget = join(dir, 'foreign-secret.txt');
      for (const d of [
        controlDir,
        leaseRoot,
        binDir,
        stagingRoot,
        contextsRoot,
        intakeRoot,
        releaseReqRoot,
        resultsRoot,
        unitDir,
        roUnitDir,
        roJournaldDir,
      ]) {
        mkdirSync(d, { recursive: true });
      }
      writeFileSync(foreignTarget, 'do-not-delete\n');

      const desiredSha = sha40('aaaa0001');
      const runningSha = sha40('bbbb0002');
      writeFileSync(join(controlDir, 'retain-engine-images.sh'), scriptSrc);
      chmodSync(join(controlDir, 'retain-engine-images.sh'), 0o755);
      writeFileSync(
        join(controlDir, 'engine-release-seal.py'),
        `#!/usr/bin/env bash\n[ "$1" = get ] && [ "$2" = desired-sha ] && echo "${desiredSha}"\n`
      );
      chmodSync(join(controlDir, 'engine-release-seal.py'), 0o755);

      writeFileSync(
        join(binDir, 'id'),
        `#!/usr/bin/env bash\nif [ "\${1:-}" = -u ]; then echo 0; else /usr/bin/id "$@"; fi\n`
      );
      chmodSync(join(binDir, 'id'), 0o755);
      writeFileSync(join(binDir, 'flock'), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(binDir, 'flock'), 0o755);
      writeFileSync(
        join(binDir, 'timeout'),
        '#!/usr/bin/env bash\nwhile [[ "${1:-}" == --* ]]; do shift; done\nshift\nexec "$@"\n'
      );
      chmodSync(join(binDir, 'timeout'), 0o755);
      writeFileSync(join(binDir, 'docker'), FAKE_DOCKER_PY);
      chmodSync(join(binDir, 'docker'), 0o755);
      writeFileSync(
        join(binDir, 'systemctl'),
        `#!/usr/bin/env bash\nif [ "\${1:-}" = list-units ]; then\n  printf '%s\\n' 'club-arena-engine-release-v1@50004-1.service loaded active running Release 50004-1'\n  exit 0\nfi\nexit 0\n`
      );
      chmodSync(join(binDir, 'systemctl'), 0o755);

      // Terminal mask symlinks (-> /dev/null) -> MUST be retired (Bug 1B)
      const maskRelease = join(unitDir, 'club-arena-engine-release-v1@50001-1.service');
      const maskIntakeSvc = join(unitDir, 'club-arena-engine-intake-v1@50001-1.service');
      const maskIntakePath = join(unitDir, 'club-arena-engine-intake-v1@50001-1.path');
      symlinkSync('/dev/null', maskRelease);
      symlinkSync('/dev/null', maskIntakeSvc);
      symlinkSync('/dev/null', maskIntakePath);
      writeFileSync(
        join(resultsRoot, '50001-1.json'),
        JSON.stringify({ schema: 1, runId: '50001-1', result: 'sealed' })
      );

      // Regular stale unit file -> MUST also still be retired
      const regularRelease = join(unitDir, 'club-arena-engine-release-v1@50002-1.service');
      writeFileSync(regularRelease, '[Unit]\nDescription=regular\n');
      writeFileSync(
        join(resultsRoot, '50002-1.json'),
        JSON.stringify({ schema: 1, runId: '50002-1', result: 'failed' })
      );

      // Foreign symlinks (NOT exact "/dev/null") -> MUST be REFUSED and left intact
      const foreignLink = join(unitDir, 'club-arena-engine-release-v1@50003-1.service');
      const relativeNullLink = join(unitDir, 'club-arena-engine-intake-v1@50003-1.service');
      symlinkSync(foreignTarget, foreignLink);
      symlinkSync('../../dev/null', relativeNullLink);
      writeFileSync(
        join(resultsRoot, '50003-1.json'),
        JSON.stringify({ schema: 1, runId: '50003-1', result: 'sealed' })
      );

      // Active mask symlink -> MUST be preserved
      const activeMask = join(unitDir, 'club-arena-engine-release-v1@50004-1.service');
      symlinkSync('/dev/null', activeMask);
      writeFileSync(
        join(resultsRoot, '50004-1.json'),
        JSON.stringify({ schema: 1, runId: '50004-1', result: 'sealed' })
      );

      const stateFile = join(dir, 'docker-state.json');
      writeFileSync(
        stateFile,
        JSON.stringify({
          containers: [
            {
              name: 'club-arena-engine',
              id: '1'.repeat(64),
              image: `club-arena-engine:${runningSha}`,
              image_id: imgId('bbbb0002'),
              status: 'Up 2 hours (healthy)',
              release_sha: runningSha,
            },
          ],
          tags: [
            {
              ref: `club-arena-engine:${desiredSha}`,
              id: imgId('aaaa0001'),
              created: isoHoursAgo(48),
            },
            {
              ref: `club-arena-engine:${runningSha}`,
              id: imgId('bbbb0002'),
              created: isoHoursAgo(24),
            },
          ],
          dangling: [],
          calls: [],
          removed: [],
        })
      );

      const resMasks = spawnSync(BASH4, [join(controlDir, 'retain-engine-images.sh')], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH}`,
          FAKE_DOCKER_STATE: stateFile,
          ENGINE_RELEASE_IMAGE_LEASE_ROOT: leaseRoot,
          ENGINE_BUILD_LOCK_FILE: join(dir, 'build.lock'),
          CONTROL_STAGING_ROOT: stagingRoot,
          BUILD_CONTEXTS_ROOT: contextsRoot,
          INTAKE_REQUESTS_ROOT: intakeRoot,
          ENGINE_RELEASE_REQUEST_ROOT: releaseReqRoot,
          ENGINE_RELEASE_RESULT_DIR: resultsRoot,
          ENGINE_SYSTEMD_UNIT_DIR: unitDir,
        },
      });
      expect(resMasks.status, `stdout=${resMasks.stdout}\nstderr=${resMasks.stderr}`).toBe(0);
      expect(resMasks.stdout).toContain('retired 4 stale per-run unit file(s) (daemon_reload=1)');
      // All 3 /dev/null mask symlinks + 1 regular file retired
      expect(() => lstatSync(maskRelease)).toThrow();
      expect(() => lstatSync(maskIntakeSvc)).toThrow();
      expect(() => lstatSync(maskIntakePath)).toThrow();
      expect(() => lstatSync(regularRelease)).toThrow();
      // Foreign/relative symlinks and active mask MUST stay untouched
      expect(lstatSync(foreignLink).isSymbolicLink()).toBe(true);
      expect(lstatSync(relativeNullLink).isSymbolicLink()).toBe(true);
      expect(existsSync(foreignTarget)).toBe(true);
      expect(lstatSync(activeMask).isSymbolicLink()).toBe(true);

      // Bug 1C: read-only SYSTEMD_UNIT_DIR and JOURNALD_CONF_DIR emit explicit non-fatal WARN
      chmodSync(roUnitDir, 0o555);
      chmodSync(roJournaldDir, 0o555);
      try {
        const resRo = spawnSync(BASH4, [join(controlDir, 'retain-engine-images.sh')], {
          encoding: 'utf8',
          env: {
            PATH: `${binDir}:${process.env.PATH}`,
            FAKE_DOCKER_STATE: stateFile,
            ENGINE_RELEASE_IMAGE_LEASE_ROOT: leaseRoot,
            ENGINE_BUILD_LOCK_FILE: join(dir, 'build.lock'),
            CONTROL_STAGING_ROOT: stagingRoot,
            BUILD_CONTEXTS_ROOT: contextsRoot,
            INTAKE_REQUESTS_ROOT: intakeRoot,
            ENGINE_RELEASE_REQUEST_ROOT: releaseReqRoot,
            ENGINE_RELEASE_RESULT_DIR: resultsRoot,
            ENGINE_SYSTEMD_UNIT_DIR: roUnitDir,
            ENGINE_JOURNALD_CONF_DIR: roJournaldDir,
          },
        });
        expect(resRo.status, `stdout=${resRo.stdout}\nstderr=${resRo.stderr}`).toBe(0);
        expect(resRo.stderr).toContain(
          `[retain-engine-images] WARN: skipping systemd unit hygiene: ${roUnitDir} is not writable`
        );
        expect(resRo.stderr).toContain(
          `[retain-engine-images] WARN: skipping journald retention drop-in: ${roJournaldDir} is not writable`
        );
      } finally {
        chmodSync(roUnitDir, 0o755);
        chmodSync(roJournaldDir, 0o755);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('retires ancient (>7d exited) ca-native-scale-* containers before engine retention to unpin ancient scale images while protecting running, fresh, engine, and non-scale containers (Bug 1D)', () => {
    const scriptSrc = readFileSync(SCRIPT_PATH, 'utf8');
    const base = process.env.TMPDIR || tmpdir();
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, 'retain-scale-containers-'));
    try {
      const controlDir = join(dir, 'control');
      const leaseRoot = join(dir, 'leases');
      const binDir = join(dir, 'bin');
      for (const d of [controlDir, leaseRoot, binDir]) {
        mkdirSync(d, { recursive: true });
      }

      const desiredSha = sha40('aaaa0001');
      const runningSha = sha40('bbbb0002');
      const rollbacks = [1, 2, 3, 4, 5].map((i) => sha40(`1111000${i}`));
      const ancientScaleSha1 = sha40('586e75fe');
      const ancientScaleSha2 = sha40('4d3d19a7');
      const freshScaleSha = sha40('61610001');
      const runningScaleSha = sha40('62620002');
      const otherExitedSha = sha40('63630003');

      writeFileSync(join(controlDir, 'retain-engine-images.sh'), scriptSrc);
      chmodSync(join(controlDir, 'retain-engine-images.sh'), 0o755);
      writeFileSync(
        join(controlDir, 'engine-release-seal.py'),
        `#!/usr/bin/env bash\n[ "$1" = get ] && [ "$2" = desired-sha ] && echo "${desiredSha}"\n`
      );
      chmodSync(join(controlDir, 'engine-release-seal.py'), 0o755);

      writeFileSync(
        join(binDir, 'id'),
        `#!/usr/bin/env bash\nif [ "\${1:-}" = -u ]; then echo 0; else /usr/bin/id "$@"; fi\n`
      );
      chmodSync(join(binDir, 'id'), 0o755);
      writeFileSync(join(binDir, 'flock'), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(binDir, 'flock'), 0o755);
      writeFileSync(
        join(binDir, 'timeout'),
        '#!/usr/bin/env bash\nwhile [[ "${1:-}" == --* ]]; do shift; done\nshift\nexec "$@"\n'
      );
      chmodSync(join(binDir, 'timeout'), 0o755);
      writeFileSync(join(binDir, 'docker'), FAKE_DOCKER_PY);
      chmodSync(join(binDir, 'docker'), 0o755);

      const stateFile = join(dir, 'docker-state.json');
      writeFileSync(
        stateFile,
        JSON.stringify({
          containers: [
            {
              name: 'club-arena-engine',
              id: '1'.repeat(64),
              image: `club-arena-engine:${runningSha}`,
              image_id: imgId('bbbb0002'),
              status: 'Up 3 hours (healthy)',
              state_status: 'running',
              running: true,
              release_sha: runningSha,
            },
            {
              name: 'ca-native-scale-586e75fe000000000000000000000001',
              id: '2'.repeat(64),
              image: `club-arena-engine:${ancientScaleSha1}`,
              image_id: imgId('586e75fe'),
              status: 'Exited (0) 20 days ago',
              state_status: 'exited',
              running: false,
              finished_at: isoHoursAgo(20 * 24),
            },
            {
              name: 'ca-native-scale-4d3d19a7000000000000000000000002-2',
              id: '3'.repeat(64),
              image: `club-arena-engine:${ancientScaleSha2}`,
              image_id: imgId('4d3d19a7'),
              status: 'Exited (137) 12 days ago',
              state_status: 'exited',
              running: false,
              finished_at: isoHoursAgo(12 * 24),
            },
            {
              name: 'ca-native-scale-fresh000000000000000000000000003',
              id: '4'.repeat(64),
              image: `club-arena-engine:${freshScaleSha}`,
              image_id: imgId('61610001'),
              status: 'Exited (0) 2 days ago',
              state_status: 'exited',
              running: false,
              finished_at: isoHoursAgo(48),
            },
            {
              name: 'ca-native-scale-running0000000000000000000000004',
              id: '5'.repeat(64),
              image: `club-arena-engine:${runningScaleSha}`,
              image_id: imgId('62620002'),
              status: 'Up 20 minutes',
              state_status: 'running',
              running: true,
              finished_at: '0001-01-01T00:00:00Z',
            },
            {
              name: 'club-arena-engine-previous',
              id: '6'.repeat(64),
              image: `club-arena-engine:${otherExitedSha}`,
              image_id: imgId('63630003'),
              status: 'Exited (0) 30 days ago',
              state_status: 'exited',
              running: false,
              finished_at: isoHoursAgo(30 * 24),
            },
          ],
          tags: [
            {
              ref: `club-arena-engine:${desiredSha}`,
              id: imgId('aaaa0001'),
              created: isoHoursAgo(48),
            },
            {
              ref: `club-arena-engine:${runningSha}`,
              id: imgId('bbbb0002'),
              created: isoHoursAgo(24),
            },
            ...rollbacks.map((r, i) => ({
              ref: `club-arena-engine:${r}`,
              id: imgId(`1111000${i + 1}`),
              created: isoHoursAgo(72 + i),
            })),
            {
              ref: `club-arena-engine:${ancientScaleSha1}`,
              id: imgId('586e75fe'),
              created: isoHoursAgo(20 * 24),
            },
            {
              ref: `club-arena-engine:${ancientScaleSha2}`,
              id: imgId('4d3d19a7'),
              created: isoHoursAgo(12 * 24),
            },
            {
              ref: `club-arena-engine:${freshScaleSha}`,
              id: imgId('61610001'),
              created: isoHoursAgo(48),
            },
            {
              ref: `club-arena-engine:${runningScaleSha}`,
              id: imgId('62620002'),
              created: isoHoursAgo(1),
            },
            {
              ref: `club-arena-engine:${otherExitedSha}`,
              id: imgId('63630003'),
              created: isoHoursAgo(30 * 24),
            },
          ],
          dangling: [],
          calls: [],
          removed: [],
          removed_containers: [],
        })
      );

      const res = spawnSync(BASH4, [join(controlDir, 'retain-engine-images.sh')], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH}`,
          FAKE_DOCKER_STATE: stateFile,
          ENGINE_RELEASE_IMAGE_LEASE_ROOT: leaseRoot,
          ENGINE_BUILD_LOCK_FILE: join(dir, 'build.lock'),
          CONTROL_STAGING_ROOT: join(dir, 'staging'),
          BUILD_CONTEXTS_ROOT: join(dir, 'contexts'),
          INTAKE_REQUESTS_ROOT: join(dir, 'intake'),
          ENGINE_RELEASE_REQUEST_ROOT: join(dir, 'release-req'),
        },
      });
      expect(res.status, `stdout=${res.stdout}\nstderr=${res.stderr}`).toBe(0);
      expect(res.stdout).toContain(
        '[retain-engine-images] scale container hygiene: removed 2 ancient (>604800s exited) ca-native-scale-* container(s)'
      );

      const finalState = JSON.parse(readFileSync(stateFile, 'utf8'));
      // Only the two >7d exited ca-native-scale-* containers were removed
      expect(new Set(finalState.removed_containers)).toEqual(
        new Set([
          'ca-native-scale-586e75fe000000000000000000000001',
          'ca-native-scale-4d3d19a7000000000000000000000002-2',
        ])
      );
      // Their previously pinned ancient scale-fixture images were unpinned & removed cleanly!
      expect(new Set(finalState.removed)).toEqual(
        new Set([`club-arena-engine:${ancientScaleSha1}`, `club-arena-engine:${ancientScaleSha2}`])
      );
      // Running, fresh (<7d) exited scale, live engine, and club-arena-engine-previous containers & images stayed intact!
      const remainingContainers = new Set(
        (finalState.containers as Array<{ name: string }>).map((c) => c.name)
      );
      expect(remainingContainers).toEqual(
        new Set([
          'club-arena-engine',
          'ca-native-scale-fresh000000000000000000000000003',
          'ca-native-scale-running0000000000000000000000004',
          'club-arena-engine-previous',
        ])
      );
      const remainingRefs = new Set((finalState.tags as Array<{ ref: string }>).map((t) => t.ref));
      expect(remainingRefs.has(`club-arena-engine:${freshScaleSha}`)).toBe(true);
      expect(remainingRefs.has(`club-arena-engine:${runningScaleSha}`)).toBe(true);
      expect(remainingRefs.has(`club-arena-engine:${otherExitedSha}`)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
