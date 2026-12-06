/**
 * Unit tests for scripts/release/gh-retry.sh (Wave J).
 *
 * Verifies bounded retry with exponential backoff + jitter on transient GitHub
 * API / transport failures while strictly refusing to retry 4xx auth/validation
 * errors or non-GET mutations unless --idempotent is explicitly supplied.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const HELPER = join(ROOT, 'scripts/release/gh-retry.sh');

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

interface StubStep {
  exitCode: number;
  stdout?: string;
  stderr?: string;
}

function makeStubGh(
  dir: string,
  steps: StubStep[]
): { ghPath: string; countFile: string; argsFile: string } {
  const countFile = join(dir, 'attempt-count');
  const argsFile = join(dir, 'args-log');
  const stepsFile = join(dir, 'steps.json');
  writeFileSync(countFile, '0');
  writeFileSync(argsFile, '');
  writeFileSync(stepsFile, JSON.stringify(steps));

  const ghPath = join(dir, 'gh');
  const script = `#!/usr/bin/env bash
set -euo pipefail
count=$(cat ${JSON.stringify(countFile)})
count=$((count + 1))
printf '%s' "$count" > ${JSON.stringify(countFile)}
printf '%s\\n' "$*" >> ${JSON.stringify(argsFile)}
python3 - "$count" ${JSON.stringify(stepsFile)} <<'PY'
import json, sys
idx = int(sys.argv[1]) - 1
steps = json.load(open(sys.argv[2]))
step = steps[idx] if idx < len(steps) else steps[-1]
if step.get('stdout'):
    sys.stdout.write(step['stdout'])
if step.get('stderr'):
    sys.stderr.write(step['stderr'])
sys.exit(int(step.get('exitCode', 0)))
PY
`;
  writeFileSync(ghPath, script);
  chmodSync(ghPath, 0o755);
  return { ghPath, countFile, argsFile };
}

function runRetry(args: string[], envOverrides: Record<string, string> = {}) {
  return spawnSync('bash', [HELPER, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GH_RETRY_BASE_SLEEP_SEC: '0',
      GH_RETRY_MAX_JITTER_SEC: '0',
      ...envOverrides,
    },
  });
}

describe('scripts/release/gh-retry.sh', () => {
  it('is executable and passes bash -n syntax check', () => {
    const st = statSync(HELPER);
    expect(st.mode & 0o111).toBeGreaterThan(0);
    const syntax = spawnSync('bash', ['-n', HELPER], { encoding: 'utf8' });
    expect(syntax.status, syntax.stderr).toBe(0);
  });

  it('retries HTTP 502 -> 200 on GET and emits only the winning stdout cleanly', () => {
    const dir = makeTempDir('gh-retry-502-');
    const { ghPath, countFile } = makeStubGh(dir, [
      { exitCode: 1, stdout: '{"message":"Bad Gateway"}', stderr: 'gh: Bad Gateway (HTTP 502)\n' },
      { exitCode: 0, stdout: '{"ok":true,"sha":"abc123"}\n', stderr: '' },
    ]);

    const res = runRetry(['--', ghPath, 'api', 'repos/owner/repo/actions/runs']);
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ ok: true, sha: 'abc123' });
    expect(readFileSync(countFile, 'utf8')).toBe('2');
    expect(res.stderr).toContain('gh-retry: transient failure on attempt 1/4');
  });

  it.each([
    ['HTTP 503', 'gh: Service Unavailable (HTTP 503)\n'],
    ['HTTP 504', 'gh: Gateway Timeout (HTTP 504)\n'],
    ['HTTP 429', 'gh: API rate limit exceeded (HTTP 429)\n'],
    ['connection reset', 'Post "https://api.github.com/...": read tcp: connection reset by peer\n'],
    [
      'TLS handshake timeout',
      'Get "https://api.github.com/...": net/http: TLS handshake timeout\n',
    ],
    ['Bad Gateway text', '<html>502 Bad Gateway</html>\n'],
    ['Service Unavailable text', '503 Service Unavailable\n'],
  ])('retries transient %s failures until success within max attempts', (_label, stderr) => {
    const dir = makeTempDir('gh-retry-transient-');
    const { ghPath, countFile } = makeStubGh(dir, [
      { exitCode: 1, stderr },
      { exitCode: 1, stderr },
      { exitCode: 0, stdout: '{"recovered":true}\n' },
    ]);

    const res = runRetry(['--', ghPath, 'api', 'repos/owner/repo']);
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ recovered: true });
    expect(readFileSync(countFile, 'utf8')).toBe('3');
  });

  it('bounds retries to GH_RETRY_MAX_ATTEMPTS and preserves final exit code and output', () => {
    const dir = makeTempDir('gh-retry-bound-');
    const { ghPath, countFile } = makeStubGh(dir, [
      { exitCode: 22, stderr: 'gh: Service Unavailable (HTTP 503)\n' },
    ]);

    const res = runRetry(['--', ghPath, 'api', 'repos/owner/repo'], {
      GH_RETRY_MAX_ATTEMPTS: '3',
    });
    expect(res.status).toBe(22);
    expect(readFileSync(countFile, 'utf8')).toBe('3');
    expect(res.stderr).toContain('HTTP 503');
  });

  it.each([
    ['400', 'gh: Bad Request (HTTP 400)\n'],
    ['401', 'gh: Bad credentials (HTTP 401)\n'],
    ['403', 'gh: Resource not accessible by integration (HTTP 403)\n'],
    ['404', 'gh: Not Found (HTTP 404)\n'],
    ['422', 'gh: Validation Failed (HTTP 422)\n'],
  ])(
    'NEVER retries HTTP %s auth/validation errors (fails immediately on attempt 1)',
    (_code, stderr) => {
      const dir = makeTempDir('gh-retry-4xx-');
      const { ghPath, countFile } = makeStubGh(dir, [
        { exitCode: 1, stdout: '{"error":"client"}\n', stderr },
        { exitCode: 0, stdout: '{"should_not_run":true}\n' },
      ]);

      const res = runRetry(['--', ghPath, 'api', 'repos/owner/repo/missing']);
      expect(res.status).toBe(1);
      expect(readFileSync(countFile, 'utf8')).toBe('1');
      expect(res.stdout).toBe('{"error":"client"}\n');
      expect(res.stderr).toContain(stderr.trim());
      expect(res.stderr).not.toContain('retrying');
    }
  );

  it.each([
    ['-X POST', ['api', '-X', 'POST', 'repos/owner/repo/dispatches']],
    ['-X PUT', ['api', '-X', 'PUT', 'repos/owner/repo/actions/variables/FOO']],
    ['-X PATCH', ['api', '-X', 'PATCH', 'repos/owner/repo/issues/1']],
    ['-X DELETE', ['api', '-X', 'DELETE', 'repos/owner/repo/releases/1']],
    ['--method POST', ['api', '--method', 'POST', 'repos/owner/repo/statuses/abc']],
    ['--method=PATCH', ['api', '--method=PATCH', 'repos/owner/repo/pulls/1']],
    ['-f field', ['api', 'repos/owner/repo/issues', '-f', 'title=hello']],
    ['-F typed field', ['api', 'repos/owner/repo/issues', '-F', 'draft=true']],
    ['--raw-field', ['api', 'repos/owner/repo/issues', '--raw-field', 'body=hi']],
    ['--input', ['api', 'repos/owner/repo/issues', '--input', 'payload.json']],
    ['gh pr create', ['pr', 'create', '--title', 'test', '--body', 'body']],
  ])(
    'NEVER retries non-GET mutation (%s) without --idempotent even on HTTP 502',
    (_label, ghArgs) => {
      const dir = makeTempDir('gh-retry-mut-');
      const { ghPath, countFile } = makeStubGh(dir, [
        { exitCode: 1, stderr: 'gh: Bad Gateway (HTTP 502)\n' },
        { exitCode: 0, stdout: '{"ok":true}\n' },
      ]);

      const res = runRetry(['--', ghPath, ...ghArgs]);
      expect(res.status).toBe(1);
      expect(readFileSync(countFile, 'utf8')).toBe('1');
      expect(res.stderr).not.toContain('retrying');
    }
  );

  it('retries POST mutation cleanly when --idempotent is explicitly passed, while still refusing 404/422', () => {
    const dir = makeTempDir('gh-retry-idem-');
    const { ghPath, countFile } = makeStubGh(dir, [
      { exitCode: 1, stderr: 'gh: Bad Gateway (HTTP 502)\n' },
      { exitCode: 0, stdout: '{"status":"created"}\n' },
    ]);

    const ok = runRetry([
      '--idempotent',
      '--',
      ghPath,
      'api',
      '-X',
      'POST',
      'repos/owner/repo/statuses/abc',
      '-f',
      'state=success',
    ]);
    expect(ok.status, ok.stderr).toBe(0);
    expect(JSON.parse(ok.stdout)).toEqual({ status: 'created' });
    expect(readFileSync(countFile, 'utf8')).toBe('2');

    // Even with --idempotent, HTTP 422 MUST NOT be retried.
    const dir422 = makeTempDir('gh-retry-idem-422-');
    const stub422 = makeStubGh(dir422, [
      { exitCode: 1, stderr: 'gh: Validation Failed (HTTP 422)\n' },
      { exitCode: 0, stdout: '{"should_not_run":true}\n' },
    ]);
    const fail422 = runRetry([
      '--idempotent',
      '--',
      stub422.ghPath,
      'api',
      '-X',
      'POST',
      'repos/owner/repo/statuses/abc',
    ]);
    expect(fail422.status).toBe(1);
    expect(readFileSync(stub422.countFile, 'utf8')).toBe('1');
  });

  it('allows explicit -X GET and --method GET to retry without --idempotent', () => {
    const dir = makeTempDir('gh-retry-get-');
    const { ghPath, countFile } = makeStubGh(dir, [
      { exitCode: 1, stderr: 'gh: Service Unavailable (HTTP 503)\n' },
      { exitCode: 0, stdout: '{"ok":true}\n' },
    ]);
    const res = runRetry(['--', ghPath, 'api', '-X', 'GET', 'repos/owner/repo/commits']);
    expect(res.status, res.stderr).toBe(0);
    expect(readFileSync(countFile, 'utf8')).toBe('2');
  });

  it('applies non-zero exponential backoff with jitter when GH_RETRY_BASE_SLEEP_SEC > 0', () => {
    const dir = makeTempDir('gh-retry-backoff-');
    const { ghPath, countFile } = makeStubGh(dir, [
      { exitCode: 1, stderr: 'gh: Bad Gateway (HTTP 502)\n' },
      { exitCode: 1, stderr: 'gh: Gateway Timeout (HTTP 504)\n' },
      { exitCode: 0, stdout: '{"ok":true}\n' },
    ]);
    const res = runRetry(['--', ghPath, 'api', 'repos/owner/repo'], {
      GH_RETRY_BASE_SLEEP_SEC: '0.02',
      GH_RETRY_MAX_JITTER_SEC: '0.01',
    });
    expect(res.status, res.stderr).toBe(0);
    expect(readFileSync(countFile, 'utf8')).toBe('3');
    const sleepMatches = [...res.stderr.matchAll(/retrying in ([0-9.]+)s/g)].map((m) =>
      Number(m[1])
    );
    expect(sleepMatches).toHaveLength(2);
    expect(sleepMatches[0]).toBeGreaterThanOrEqual(0.02);
    expect(sleepMatches[0]).toBeLessThanOrEqual(0.031);
    expect(sleepMatches[1]).toBeGreaterThanOrEqual(0.04);
    expect(sleepMatches[1]).toBeLessThanOrEqual(0.051);
  });
});
