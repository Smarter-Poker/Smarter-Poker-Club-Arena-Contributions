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
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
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
    for c in state['containers']:
        print(fmt.replace('{{.Image}}', c['image']).replace('{{.ID}}', c['id']).replace('{{.Status}}', c['status']))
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
    else:
        fail(f'unexpected container inspect format: {fmt}')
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
});
