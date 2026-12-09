import { readFileSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { parse } from 'yaml';

const wrapper = 'src/engine/RetainedHistoricalCheckpointQualification.test.ts';
// 2026-11-29: the loaded census proof runs alone too (PR CI shard 2, release
// shard 5): inside the sharded run its container lost its unchanged 30-second
// deadline to the other workers (run 46266222140) and the 10:00 cycle with it.
const census = 'src/maintenance/legacyCensusNativeQualification.test.ts';
const hud = 'src/handlers/playerHudLoad.test.ts';
const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const receiver = parse(readFileSync('.github/workflows/auto-deploy-hetzner.yml', 'utf8'));

const daytime = parse(
  readFileSync('.github/workflows/engine-release-prequalification.yml', 'utf8')
);

it('executes the declared CI and receiver commands with exact-once historical coverage', () => {
  expect(ci.jobs.server_shards['timeout-minutes']).toBe(80);
  expect(daytime.jobs.qualify['timeout-minutes']).toBe(80);
  const folder = mkdtempSync(join(tmpdir(), 'retained-owner-routing-'));
  const log = join(folder, 'commands.log');
  const npm = join(folder, 'npm');
  writeFileSync(
    npm,
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$COMMAND_LOG"\n' +
      `if [ "\${FAIL_RETAINED:-0}" = 1 ] && [ "$*" = "test -- ${wrapper}" ]; then exit 73; fi\n` +
      `if [ "\${FAIL_CENSUS:-0}" = 1 ] && [ "$*" = "test -- ${census}" ]; then exit 74; fi\n`
  );
  chmodSync(npm, 0o700);
  const run = (command: string, shard: number, fail = false, failCensus = false) =>
    spawnSync('/bin/bash', ['-e', '-c', command], {
      encoding: 'utf8',
      timeout: 5000,
      env: {
        ...process.env,
        PATH: `${folder}:${process.env.PATH}`,
        COMMAND_LOG: log,
        SERVER_TEST_SHARD: String(shard),
        RELEASE_TEST_SHARD: String(shard),
        FAIL_RETAINED: fail ? '1' : '0',
        FAIL_CENSUS: failCensus ? '1' : '0',
      },
    });
  try {
    const steps = ci.jobs.server_shards.steps;
    const index = steps.findIndex(
      (step: { name?: string }) =>
        step.name === 'Exact retained historical owners qualify before competing workloads'
    );
    const preparation = steps[index];
    const censusPreparation = steps[index - 1];
    expect(censusPreparation.name).toBe(
      'Loaded legacy census qualifies before competing workloads'
    );
    expect(censusPreparation.if).toBe('matrix.shard == 2');
    expect(censusPreparation['continue-on-error']).toBeUndefined();
    const full = steps[index + 1];
    expect(preparation.if).toBe('matrix.shard == 2');
    expect(preparation['continue-on-error']).toBeUndefined();
    expect(full.name).toBe('Full server test suite');
    const release = daytime.jobs.qualify.steps.find(
      (step: { name?: string }) => step.name === 'Compile and test the exact server tree'
    );
    expect(release['continue-on-error']).toBeUndefined();
    for (const mode of ['ci', 'receiver']) {
      writeFileSync(log, '');
      for (const shard of [1, 2, 3, 4, 5, 6, 7, 8]) {
        if (mode === 'ci' && shard === 2) {
          expect(run(censusPreparation.run, shard).status).toBe(0);
          expect(run(preparation.run, shard).status).toBe(0);
        }
        expect(run(mode === 'ci' ? full.run : release.run, shard).status).toBe(0);
      }
      const calls = readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter((line) => line.startsWith('test '));
      const retainedShard = mode === 'ci' ? 2 : 7;
      const censusShard = mode === 'ci' ? 2 : 5;
      const expected = [1, 2, 3, 4, 5, 6, 7, 8].flatMap((shard) => [
        ...(shard === censusShard ? [`test -- ${census}`] : []),
        ...(shard === retainedShard ? [`test -- ${wrapper}`] : []),
        ...(shard === 8 ? [`test -- ${hud}`] : []),
        `test -- --exclude ${wrapper} --shard=${shard}/8 --exclude ${census} --exclude ${hud}`,
      ]);
      expect(calls).toEqual(expected);
    }
    writeFileSync(log, '');
    // PR CI runs retained historical qualification on shard 2; engine release prequalification
    // runs it on shard 7 (fastest shard ~7m54s) to trim ~2.8m off critical-path prequalification.
    expect(run(release.run, 7, true).status).toBe(73);
    expect(readFileSync(log, 'utf8')).not.toContain('--exclude');
    expect(run(preparation.run, 2, true).status).toBe(73);
    // A census that does not qualify stops its shard before the sharded run, on both sides.
    writeFileSync(log, '');
    expect(run(release.run, 5, false, true).status).toBe(74);
    expect(readFileSync(log, 'utf8')).not.toContain('--exclude');
    expect(run(censusPreparation.run, 2, false, true).status).toBe(74);
    expect(ci.jobs.server.needs).toContain('server_shards');
    expect(receiver.jobs['engine-doors'].needs).toBe('preflight');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
