/**
 * LAW: `engine-release-prequalification.yml`'s `prestage` job publishes the exact
 * immutable candidate image to GHCR (fail-open, least-privilege `packages: write`),
 * records the verified manifest digest for T+2m Backup resolution, and
 * `read-engine-prequalification.py` never synthesizes a fake GHCR ref from a local
 * Docker image ID.
 *
 * Incident context (2026-12-01, backup-engine.yml run 46689300801):
 *   `standby-engine.sh` received `ghcr.io/smarter-software-piq/club-arena-engine@sha256:77ef4158...`
 *   (a local Docker image ID) and fell back to a local BuildKit build because `prestage`
 *   never pushed the candidate image to GHCR or recorded a real manifest digest.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const WORKFLOW_PATH = join(ROOT, '.github/workflows/engine-release-prequalification.yml');
const BUILD_SCRIPT_PATH = join(ROOT, 'server/scripts/build-engine-image.sh');
const RESOLVER_PATH = join(ROOT, 'scripts/release/resolve-prestaged-image.py');
const READER_PATH = join(ROOT, 'scripts/ci/read-engine-prequalification.py');

const read = (p: string) => readFileSync(p, 'utf8');

type Step = {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  'continue-on-error'?: boolean;
};

type Job = {
  name?: string;
  permissions?: Record<string, string>;
  steps?: Step[];
};

function makeTempDir(prefix: string): string {
  const base = process.env.TMPDIR || tmpdir();
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, prefix));
}

function parseGithubOutput(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    out[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return out;
}

describe('prestage publishes immutable GHCR candidate image', () => {
  const wf = parse(read(WORKFLOW_PATH)) as {
    permissions?: Record<string, string>;
    jobs: Record<string, Job>;
  };
  const prestage = wf.jobs.prestage;
  const steps = prestage.steps ?? [];
  const buildIdx = steps.findIndex((s) =>
    String(s.run ?? '').includes('server/scripts/build-engine-image.sh')
  );
  const stageIdx = steps.findIndex((s) => s.id === 'stage');
  const publishIdx = steps.findIndex((s) => s.id === 'ghcr_publish');
  const uploadIdx = steps.findIndex((s) =>
    String(s.uses ?? '').startsWith('actions/upload-artifact@')
  );
  const ghcrMarkerIdx = steps.findIndex((s) =>
    String(s.name ?? '').startsWith('Published GHCR image ')
  );
  const preparedIdx = steps.findIndex((s) => String(s.name ?? '').startsWith('Prepared image '));

  it('grants least-privilege packages:write ONLY on prestage, never on qualify or workflow root', () => {
    expect(wf.permissions).toEqual({ contents: 'read' });
    expect(wf.jobs.qualify.permissions).toBeUndefined();
    expect(prestage.permissions).toEqual({ contents: 'read', packages: 'write' });
    expect(wf.jobs.prequalification.permissions).toEqual({ contents: 'read', actions: 'write' });
  });

  it('orders ghcr_publish, artifact upload, and GHCR marker immediately after build and BEFORE ca-engine prestage-door wait/SSH transfer', () => {
    expect(buildIdx, 'prestage must build candidate image first').toBeGreaterThan(-1);
    expect(publishIdx, 'prestage must define id: ghcr_publish').toBeGreaterThan(buildIdx);
    expect(uploadIdx, 'prestage must upload prestage evidence artifact').toBeGreaterThan(
      publishIdx
    );
    expect(
      ghcrMarkerIdx,
      'prestage must emit conditional Published GHCR image marker'
    ).toBeGreaterThan(uploadIdx);
    expect(
      stageIdx,
      'ca-engine prestage-door wait/SSH transfer (id: stage) must run AFTER GHCR publish + artifact upload + GHCR marker'
    ).toBeGreaterThan(ghcrMarkerIdx);
    expect(preparedIdx, 'Prepared image marker must remain after stage').toBeGreaterThan(stageIdx);

    const publishStep = steps[publishIdx];
    expect(publishStep.env?.GITHUB_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}');
    // Running ahead of stage means ghcr_publish must not depend on steps.stage.outputs.*
    expect(JSON.stringify(publishStep.env ?? {})).not.toContain('steps.stage.outputs.');
    expect(publishStep.run).toContain('docker login ghcr.io');
    expect(publishStep.run).toContain('--password-stdin');
    expect(publishStep.run).toContain('docker logout ghcr.io');
    expect(publishStep.run).toContain('trap');
    expect(publishStep.run).toContain('sha-${GITHUB_SHA}');
    expect(publishStep.run).not.toContain('{{index .RepoDigests 0}}');
    expect(publishStep.run).toContain('{{range .RepoDigests}}{{println .}}{{end}}');

    const uploadStep = steps[uploadIdx];
    expect(uploadStep['continue-on-error']).toBe(true);
    expect(uploadStep.with?.name).toBe('prestaged-image-${{ github.sha }}');
    expect(String(uploadStep.with?.path ?? '')).toContain('prestage.json');

    const ghcrMarker = steps[ghcrMarkerIdx];
    expect(ghcrMarker.if).toBe("steps.ghcr_publish.outputs.ghcr_image_ref != ''");
    expect(ghcrMarker.name).toBe(
      'Published GHCR image ${{ steps.ghcr_publish.outputs.ghcr_image_ref }}'
    );

    const stageStep = steps[stageIdx];
    expect(stageStep.run).toContain('PRESTAGE_WAIT_PY');
    expect(stageStep.run).toContain('scripts/ci/prestage-engine-image.sh');
  });

  it('restores the shared nm-server cache on qualify shards while keeping npm ci fallback', () => {
    const qualifySteps = wf.jobs.qualify.steps ?? [];
    const cacheIdx = qualifySteps.findIndex((s) =>
      String(s.uses ?? '').startsWith('actions/cache@')
    );
    const compileIdx = qualifySteps.findIndex(
      (s) => s.name === 'Compile and test the exact server tree'
    );
    expect(cacheIdx, 'qualify must restore server/node_modules cache').toBeGreaterThan(-1);
    expect(compileIdx).toBeGreaterThan(cacheIdx);
    const cacheStep = qualifySteps[cacheIdx];
    expect(cacheStep.id).toBe('nm-cache');
    expect(cacheStep.with?.path).toBe('server/node_modules');
    expect(cacheStep.with?.key).toBe(
      "nm-server-${{ runner.os }}-node22-${{ hashFiles('server/package-lock.json') }}"
    );
    const compileStep = qualifySteps[compileIdx];
    expect(compileStep.env?.NM_CACHE_HIT).toBe('${{ steps.nm-cache.outputs.cache-hit }}');
    expect(compileStep.run).toContain('NM_CACHE_HIT');
    expect(compileStep.run).toContain('npm ci --no-audit --no-fund');
  });

  it('keeps every run step in engine-release-prequalification.yml well under the 18,900-char ceiling', () => {
    for (const [jobName, job] of Object.entries(wf.jobs)) {
      for (const step of job.steps ?? []) {
        if (typeof step.run !== 'string') continue;
        expect(
          step.run.length,
          `${jobName} / ${step.name ?? step.id ?? 'unnamed'} exceeds 18,900 chars`
        ).toBeLessThanOrEqual(18_900);
      }
    }
  });

  it('parses cleanly in bash and publishes, logs out, writes prestage.json, and resolves via resolve-prestaged-image.py', () => {
    const publishStep = steps[publishIdx];
    expect(publishStep?.run, 'ghcr_publish step run missing').toBeTruthy();

    const dir = makeTempDir('ghcr-publish-ok-');
    try {
      const scriptPath = join(dir, 'ghcr_publish.sh');
      writeFileSync(scriptPath, publishStep.run!, 'utf8');
      const syntax = spawnSync('/bin/bash', ['-n', scriptPath], { encoding: 'utf8' });
      expect(syntax.status, syntax.stderr).toBe(0);

      const sha = 'a'.repeat(40);
      const digest = `sha256:${'b'.repeat(64)}`;
      const expectedRef = `ghcr.io/smarter-software-piq/club-arena-engine@${digest}`;
      const localImageId = `sha256:${'1'.repeat(64)}`;
      const rollbackImageId = `sha256:${'2'.repeat(64)}`;
      const serverTree = 'e'.repeat(40);

      const binDir = join(dir, 'bin');
      const runnerTemp = join(dir, 'runner-temp');
      const ghOut = join(dir, 'github-output');
      const dockerLog = join(dir, 'docker.log');
      mkdirSync(binDir, { recursive: true });
      mkdirSync(runnerTemp, { recursive: true });
      writeFileSync(ghOut, '');
      writeFileSync(dockerLog, '');

      const fakeDocker = join(binDir, 'docker');
      writeFileSync(
        fakeDocker,
        `#!/usr/bin/env bash
printf '%s\\n' "$*" >> ${JSON.stringify(dockerLog)}
case "$1" in
  login)
    cat >/dev/null
    exit "\${FAKE_LOGIN_EXIT:-0}"
    ;;
  tag)
    exit "\${FAKE_TAG_EXIT:-0}"
    ;;
  push)
    exit "\${FAKE_PUSH_EXIT:-0}"
    ;;
  inspect)
    printf '%s\\n' "\${FAKE_REPO_DIGEST:-${expectedRef}}"
    exit "\${FAKE_INSPECT_EXIT:-0}"
    ;;
  logout)
    exit 0
    ;;
  *)
    exit 1
    ;;
esac
`,
        'utf8'
      );
      chmodSync(fakeDocker, 0o755);

      // 1) Happy path
      const res = spawnSync('/bin/bash', [scriptPath], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH}`,
          GITHUB_TOKEN: 'ghs_test_token',
          GITHUB_ACTOR: 'tester',
          GITHUB_SHA: sha,
          GITHUB_OUTPUT: ghOut,
          RUNNER_TEMP: runnerTemp,
          IMAGE_ID: localImageId,
          ROLLBACK_IMAGE_ID: rollbackImageId,
          SERVER_TREE: serverTree,
        },
      });
      expect(res.status, `stdout=${res.stdout}\nstderr=${res.stderr}`).toBe(0);
      expect(res.stdout).toContain(expectedRef);

      const calls = readFileSync(dockerLog, 'utf8').trim().split('\n');
      expect(calls).toContain('login ghcr.io -u tester --password-stdin');
      expect(calls).toContain(
        `tag club-arena-engine:${sha} ghcr.io/smarter-software-piq/club-arena-engine:sha-${sha}`
      );
      expect(calls).toContain(`push ghcr.io/smarter-software-piq/club-arena-engine:sha-${sha}`);
      expect(calls).toContain('logout ghcr.io');

      const outputs = parseGithubOutput(readFileSync(ghOut, 'utf8'));
      expect(outputs.ghcr_image_ref).toBe(expectedRef);
      expect(outputs.ghcr_image_digest).toBe(digest);

      const prestageJsonPath = join(runnerTemp, 'prestage-evidence', 'prestage.json');
      const prestageJson = JSON.parse(readFileSync(prestageJsonPath, 'utf8'));
      expect(prestageJson).toMatchObject({
        sha,
        targetSha: sha,
        imageId: localImageId,
        rollbackImageId,
        serverTree,
        ghcrImageRef: expectedRef,
        ghcrImageDigest: digest,
        prestagedImageRef: expectedRef,
      });

      // End-to-end proof: resolve-prestaged-image.py resolves the generated prestage.json artifact!
      const pyCheck = spawnSync(
        'python3',
        [
          '-B',
          '-c',
          `
import hashlib, importlib.util, io, json, pathlib, sys, zipfile
spec = importlib.util.spec_from_file_location("resolver", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
sha = sys.argv[2]
raw_json = pathlib.Path(sys.argv[3]).read_bytes()
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    zf.writestr("prestage.json", raw_json)
zbytes = buf.getvalue()
zdigest = "sha256:" + hashlib.sha256(zbytes).hexdigest()
repo = "Smarter-Software-PIQ/Smarter-Poker-Club-Arena"
def fake_api(path, *, binary=False):
    if "workflows/engine-release-prequalification.yml/runs" in path:
        return {"workflow_runs": [{
            "id": 9001, "run_attempt": 1, "head_sha": sha, "head_branch": "main",
            "event": "push", "path": ".github/workflows/engine-release-prequalification.yml",
            "status": "in_progress", "conclusion": None,
            "repository": {"full_name": repo}, "head_repository": {"full_name": repo},
        }]}
    if "runs/9001/attempts/1/jobs" in path:
        return {"total_count": 2, "jobs": [
            {"id": 1, "run_id": 9001, "run_attempt": 1, "head_sha": sha,
             "name": "Qualify exact engine (1/8)", "status": "in_progress", "conclusion": None, "steps": []},
            {"id": 2, "run_id": 9001, "run_attempt": 1, "head_sha": sha,
             "name": "Stage immutable candidate and rollback images", "status": "completed", "conclusion": "success", "steps": []},
        ]}
    if "runs/9001/artifacts" in path:
        return {"artifacts": [{
            "id": 77, "name": f"prestaged-image-{sha}", "expired": False,
            "size_in_bytes": len(zbytes), "digest": zdigest,
        }]}
    if "artifacts/77/zip" in path:
        return zbytes
    raise AssertionError(f"unexpected api call: {path}")
res = mod.resolve_prestaged_image(repo, sha, api_call=fake_api)
print(json.dumps(res))
`,
          RESOLVER_PATH,
          sha,
          prestageJsonPath,
        ],
        { encoding: 'utf8' }
      );
      expect(pyCheck.status, pyCheck.stderr).toBe(0);
      const resolved = JSON.parse(pyCheck.stdout);
      expect(resolved.ref).toBe(expectedRef);
      expect(resolved.source).toBe('prestage_artifact');

      // 1b) Multi-entry RepoDigests: index 0 is another registry, index 1 is GHCR -> must pick index 1
      writeFileSync(ghOut, '');
      writeFileSync(dockerLog, '');
      const otherRef = `docker.io/other/img@sha256:${'c'.repeat(64)}`;
      const multiRes = spawnSync('/bin/bash', [scriptPath], {
        encoding: 'utf8',
        env: {
          PATH: `${binDir}:${process.env.PATH}`,
          GITHUB_TOKEN: 'ghs_test_token',
          GITHUB_ACTOR: 'tester',
          GITHUB_SHA: sha,
          GITHUB_OUTPUT: ghOut,
          RUNNER_TEMP: runnerTemp,
          IMAGE_ID: localImageId,
          ROLLBACK_IMAGE_ID: rollbackImageId,
          SERVER_TREE: serverTree,
          FAKE_REPO_DIGEST: `${otherRef}\n${expectedRef}`,
        },
      });
      expect(multiRes.status, `stdout=${multiRes.stdout}\nstderr=${multiRes.stderr}`).toBe(0);
      const multiOut = parseGithubOutput(readFileSync(ghOut, 'utf8'));
      expect(multiOut.ghcr_image_ref).toBe(expectedRef);
      expect(multiOut.ghcr_image_digest).toBe(digest);
      const multiJson = JSON.parse(readFileSync(prestageJsonPath, 'utf8'));
      expect(multiJson.ghcrImageRef).toBe(expectedRef);
      expect(multiJson.ghcrImageDigest).toBe(digest);

      // 2) Fail-open cases: login error, push error, spoofed/malformed RepoDigest
      for (const [label, extraEnv] of [
        ['login failure', { FAKE_LOGIN_EXIT: '1' }],
        ['push failure', { FAKE_PUSH_EXIT: '1' }],
        ['spoofed digest', { FAKE_REPO_DIGEST: `docker.io/evil/img@${digest}` }],
        ['malformed digest', { FAKE_REPO_DIGEST: 'not-a-digest' }],
      ] as const) {
        writeFileSync(ghOut, '');
        writeFileSync(dockerLog, '');
        const failRes = spawnSync('/bin/bash', [scriptPath], {
          encoding: 'utf8',
          env: {
            PATH: `${binDir}:${process.env.PATH}`,
            GITHUB_TOKEN: 'ghs_test_token',
            GITHUB_ACTOR: 'tester',
            GITHUB_SHA: sha,
            GITHUB_OUTPUT: ghOut,
            RUNNER_TEMP: runnerTemp,
            IMAGE_ID: localImageId,
            ROLLBACK_IMAGE_ID: rollbackImageId,
            SERVER_TREE: serverTree,
            ...extraEnv,
          },
        });
        expect(failRes.status, `${label}: must fail open with exit 0`).toBe(0);
        expect(failRes.stdout, `${label}: must emit warning`).toContain('::warning::');
        const failOut = parseGithubOutput(readFileSync(ghOut, 'utf8'));
        expect(failOut.ghcr_image_ref, `${label}: ref must be empty`).toBe('');
        expect(failOut.ghcr_image_digest, `${label}: digest must be empty`).toBe('');
        const failCalls = readFileSync(dockerLog, 'utf8').trim().split('\n');
        expect(failCalls, `${label}: must always logout ghcr.io`).toContain('logout ghcr.io');
        const failJson = JSON.parse(readFileSync(prestageJsonPath, 'utf8'));
        expect(failJson.ghcrImageRef).toBe('');
        expect(failJson.ghcrImageDigest).toBe('');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('read-engine-prequalification.py returns real GHCR ref/digest only when published and never synthesizes a fake one from imageId', () => {
    const pyCheck = spawnSync(
      'python3',
      [
        '-B',
        '-c',
        `
from datetime import datetime, timezone
from importlib.util import module_from_spec, spec_from_file_location
import json, sys
from types import SimpleNamespace
from unittest.mock import patch

spec = spec_from_file_location("prequal", sys.argv[1])
reader = module_from_spec(spec)
spec.loader.exec_module(reader)

repo = "Smarter-Software-PIQ/Smarter-Poker-Club-Arena"
target = "a" * 40
control = "b" * 40
tree = "e" * 40
image = "sha256:" + "1" * 64
rollback = "sha256:" + "2" * 64
ghcr_digest = "sha256:" + "9" * 64
ghcr_ref = f"ghcr.io/smarter-software-piq/club-arena-engine@{ghcr_digest}"

def run_with_steps(extra_steps):
    args = SimpleNamespace(repo=repo, target=target, control=control, receiver_control=None, cutoff=1700000000)
    run_row = dict(
        id=99, run_attempt=1, event="push", head_branch="main", path=reader.PATH,
        head_sha=target, repository={"full_name": repo}, head_repository={"full_name": repo},
        status="completed", conclusion="success",
    )
    names = [f"Qualify exact engine ({n}/8)" for n in range(1, 9)] + [
        "Retire superseded prequalification runs",
        "Stage immutable candidate and rollback images",
    ]
    jobs = [
        dict(name=n, run_id=99, run_attempt=1, head_sha=target, status="completed", conclusion="success",
             steps=[], completed_at=datetime.fromtimestamp(1700000000, timezone.utc).isoformat())
        for n in names
    ]
    jobs[-1]["steps"] = [
        dict(name=f"Prepared image {image} rollback {rollback} tree {tree}", conclusion="success"),
        *extra_steps,
    ]
    calls = [{"workflow_runs": [run_row]}, {"total_count": len(jobs), "jobs": jobs}, {"workflow_runs": [run_row]}]
    with patch.object(reader, "git", side_effect=lambda *a: tree if a[0] == "rev-parse" else ""), \\
         patch.object(reader, "api", side_effect=calls):
        return reader.read(args)

out_published = run_with_steps([dict(name=f"Published GHCR image {ghcr_ref}", conclusion="success")])
out_absent = run_with_steps([])
out_spoofed = run_with_steps([dict(name=f"Published GHCR image docker.io/evil/img@{ghcr_digest}", conclusion="success")])
print(json.dumps({"published": out_published, "absent": out_absent, "spoofed": out_spoofed}))
`,
        READER_PATH,
      ],
      { encoding: 'utf8' }
    );
    expect(pyCheck.status, pyCheck.stderr).toBe(0);
    const parsed = JSON.parse(pyCheck.stdout);

    expect(parsed.published.ghcrImageRef).toBe(
      `ghcr.io/smarter-software-piq/club-arena-engine@sha256:${'9'.repeat(64)}`
    );
    expect(parsed.published.ghcrImageDigest).toBe(`sha256:${'9'.repeat(64)}`);

    expect(parsed.absent.ghcrImageRef).toBeUndefined();
    expect(parsed.absent.ghcrImageDigest).toBeUndefined();

    expect(parsed.spoofed.ghcrImageRef).toBeUndefined();
    expect(parsed.spoofed.ghcrImageDigest).toBeUndefined();
  });

  it('build-engine-image.sh attaches org.opencontainers.image.source OCI label for GHCR repository linkage', () => {
    const buildScript = read(BUILD_SCRIPT_PATH);
    expect(buildScript).toContain(
      '--label "org.opencontainers.image.source=https://github.com/Smarter-Software-PIQ/Smarter-Poker-Club-Arena"'
    );
  });
});
