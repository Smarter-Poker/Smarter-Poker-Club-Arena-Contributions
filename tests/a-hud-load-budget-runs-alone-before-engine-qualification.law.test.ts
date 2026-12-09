import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const HUD_TEST = 'src/handlers/playerHudLoad.test.ts';
const workflow = parse(
  readFileSync(join(__dirname, '../.github/workflows/engine-release-prequalification.yml'), 'utf8')
);
const qualification = workflow.jobs.qualify.steps.find(
  (step: { name?: string }) => step.name === 'Compile and test the exact server tree'
).run as string;
const ci = parse(readFileSync(join(__dirname, '../.github/workflows/ci.yml'), 'utf8'));
const pullRequest = ci.jobs.server_shards.steps.find(
  (step: { name?: string }) => step.name === 'Full server test suite'
).run as string;

function runQualification(command: string, shard: number, benchmarkExit = 0) {
  const directory = mkdtempSync(join(tmpdir(), 'hud-qualification-'));
  const binaries = join(directory, 'bin');
  const callsPath = join(directory, 'calls');
  mkdirSync(binaries);
  mkdirSync(join(directory, 'node_modules'));
  writeFileSync(
    join(binaries, 'npm'),
    `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$HUD_QUALIFICATION_CALLS"
if [[ "$*" == "test -- ${HUD_TEST}" ]]; then
  exit "$HUD_QUALIFICATION_EXIT"
fi
`,
    { mode: 0o755 }
  );
  try {
    const result = spawnSync('bash', ['-e', '-c', command], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 5_000,
      env: {
        ...process.env,
        PATH: `${binaries}:${process.env.PATH}`,
        RELEASE_TEST_SHARD: String(shard),
        SERVER_TEST_SHARD: String(shard),
        NM_CACHE_HIT: 'true',
        HUD_QUALIFICATION_CALLS: callsPath,
        HUD_QUALIFICATION_EXIT: String(benchmarkExit),
      },
    });
    return {
      status: result.status,
      stderr: result.stderr,
      calls: readFileSync(callsPath, 'utf8').trim().split('\n'),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe.each([
  ['release qualification', qualification],
  ['pull request CI', pullRequest],
])('%s gives the HUD CPU budget its own process', (_name, command) => {
  it('runs the benchmark once before shard 8 and keeps every parallel shard running', () => {
    for (let shard = 1; shard <= 8; shard++) {
      const result = runQualification(command, shard);
      expect(result.status, result.stderr).toBe(0);
      const isolated = result.calls.filter((call) => call === `test -- ${HUD_TEST}`);
      const parallel = result.calls.filter((call) => call.includes(`--shard=${shard}/8`));
      expect(isolated).toHaveLength(shard === 8 ? 1 : 0);
      expect(parallel).toHaveLength(1);
      expect(parallel[0]).toContain(`--exclude ${HUD_TEST}`);
      if (shard === 8) {
        expect(result.calls.indexOf(isolated[0])).toBeLessThan(result.calls.indexOf(parallel[0]));
      }
    }
  });

  it('fails qualification when the isolated benchmark fails', () => {
    const result = runQualification(command, 8, 17);
    expect(result.status, result.stderr).toBe(17);
    expect(result.calls).toContain(`test -- ${HUD_TEST}`);
    expect(result.calls.some((call) => call.includes('--shard='))).toBe(false);
  });
});
