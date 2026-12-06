/**
 * Unit tests for Wave J atomic spectator interrupted-fallback helper in
 * scripts/ci/correlate-cutover-spectator.mjs.
 *
 * Ensures an interrupted spectator process can atomically emit a structured
 * not-observed-interrupted JSON record ONLY when neither a witness nor a
 * not-observed record already exists, while keeping all existing fail-closed
 * assertions in spectatorOutcome() 100% intact.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  interruptedNotObservedRecord,
  readSpectatorNotObserved,
  recordSetupFailure,
  SPECTATOR_NOT_OBSERVED_INTERRUPTED,
  SPECTATOR_NOT_OBSERVED_SETUP,
  SPECTATOR_WITNESS_FILE,
  spectatorOutcome,
  writeInterruptedFallback,
} from '../scripts/ci/correlate-cutover-spectator.mjs';

const ROOT = resolve(__dirname, '..');
const CLI = join(ROOT, 'scripts/ci/correlate-cutover-spectator.mjs');

const RUN_ID = '47000123456-1';
const TARGET_SHA = 'a'.repeat(40);
const SERVING_SHA = 'b'.repeat(40);
const RECEIPT = {
  runId: RUN_ID,
  result: 'sealed',
  sha: TARGET_SHA,
  instanceId: '1-abcd1234',
  completionRuntime: { instanceId: '1-abcd1234' },
  startedAt: '2026-12-05T10:00:15Z',
};

const tempDirs: string[] = [];

function makeDir(prefix: string): string {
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

describe('atomic spectator interrupted fallback helper', () => {
  it('writes a valid structured not-observed-interrupted record atomically when neither witness nor not-observed exists', () => {
    const dir = makeDir('spectator-fallback-write-');
    const outPath = join(dir, 'cutover-spectator-not-observed.json');

    const res = writeInterruptedFallback({
      outPath,
      runId: RUN_ID,
      target: TARGET_SHA,
      reason: 'sigterm_runner_cancelled',
      servingSha: SERVING_SHA,
      at: 1764928800000,
    });

    expect(res.written).toBe(true);
    expect(res.skippedReason).toBeNull();
    expect(existsSync(outPath)).toBe(true);
    // No leftover temp files in directory after atomic publish.
    expect(readdirSync(dir)).toEqual(['cutover-spectator-not-observed.json']);

    const written = JSON.parse(readFileSync(outPath, 'utf8'));
    expect(written).toEqual({
      runId: RUN_ID,
      outcome: SPECTATOR_NOT_OBSERVED_INTERRUPTED,
      target: TARGET_SHA,
      reason: 'sigterm_runner_cancelled',
      servingSha: SERVING_SHA,
      maintenancePhase: 'unknown',
      at: 1764928800000,
    });

    // Accepted by readSpectatorNotObserved and spectatorOutcome -> not-observed (never sealed)
    expect(readSpectatorNotObserved(JSON.stringify(written), RUN_ID)).toEqual(written);
    const outcome = spectatorOutcome({
      receipt: JSON.stringify(RECEIPT),
      witness: '',
      notObserved: JSON.stringify(written),
      runId: RUN_ID,
    });
    expect(outcome).toEqual({ outcome: 'not-observed', record: written });
    expect(outcome).not.toHaveProperty('sealed');
  });

  it('refuses to write when a witness file already exists (never contradicts a witness)', () => {
    const dir = makeDir('spectator-fallback-witness-');
    const witnessPath = join(dir, 'cutover-spectator.json');
    const outPath = join(dir, 'cutover-spectator-not-observed.json');
    writeFileSync(witnessPath, JSON.stringify({ runId: RUN_ID, target: TARGET_SHA }));

    const res = writeInterruptedFallback({
      outPath,
      runId: RUN_ID,
      target: TARGET_SHA,
      reason: 'runner_shutdown',
    });

    expect(res).toEqual({ written: false, skippedReason: 'witness_exists', record: null });
    expect(existsSync(outPath)).toBe(false);
    expect(readdirSync(dir)).toEqual(['cutover-spectator.json']);
  });

  it('refuses to overwrite an existing not-observed record', () => {
    const dir = makeDir('spectator-fallback-existing-');
    const outPath = join(dir, 'cutover-spectator-not-observed.json');
    const existing = {
      runId: RUN_ID,
      outcome: 'not-observed-late',
      target: TARGET_SHA,
      reason: 'freeze already started',
      servingSha: SERVING_SHA,
      maintenancePhase: 'counting_down',
      at: 1764928700000,
    };
    writeFileSync(outPath, JSON.stringify(existing));

    const res = writeInterruptedFallback({
      outPath,
      runId: RUN_ID,
      target: TARGET_SHA,
      reason: 'runner_shutdown',
    });

    expect(res).toEqual({ written: false, skippedReason: 'not_observed_exists', record: null });
    expect(JSON.parse(readFileSync(outPath, 'utf8'))).toEqual(existing);
  });

  it('works end-to-end via CLI --write-interrupted-fallback <path> --reason <reason> and exits 3 in correlator', () => {
    const dir = makeDir('spectator-fallback-cli-');
    const outPath = join(dir, 'cutover-spectator-not-observed.json');
    const baseEnv = {
      ...process.env,
      GITHUB_RUN_ID: '47000123456',
      GITHUB_RUN_ATTEMPT: '1',
      CUTOVER_SPECTATOR_TARGET: TARGET_SHA,
      EXPECTED_ENGINE_SHA: SERVING_SHA,
    };

    const writeRes = spawnSync(
      'node',
      [CLI, '--write-interrupted-fallback', outPath, '--reason', 'spectator_process_sigterm'],
      { cwd: dir, encoding: 'utf8', env: baseEnv }
    );
    expect(writeRes.status, writeRes.stderr).toBe(0);
    expect(existsSync(outPath)).toBe(true);
    const written = JSON.parse(readFileSync(outPath, 'utf8'));
    expect(written).toMatchObject({
      runId: RUN_ID,
      outcome: SPECTATOR_NOT_OBSERVED_INTERRUPTED,
      target: TARGET_SHA,
      reason: 'spectator_process_sigterm',
      servingSha: SERVING_SHA,
    });
    expect(JSON.parse(writeRes.stdout)).toEqual(written);

    // Calling CLI again is a clean no-op that preserves the existing record.
    const secondRes = spawnSync(
      'node',
      [CLI, '--write-interrupted-fallback', outPath, '--reason', 'different_reason'],
      { cwd: dir, encoding: 'utf8', env: baseEnv }
    );
    expect(secondRes.status, secondRes.stderr).toBe(0);
    expect(secondRes.stdout).toBe('');
    expect(JSON.parse(readFileSync(outPath, 'utf8'))).toEqual(written);

    // Correlator exits 3 (SPECTATOR_NOT_OBSERVED_EXIT) on the fallback record.
    const correlateRes = spawnSync('node', [CLI], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...baseEnv,
        SEALED_RECEIPT: JSON.stringify(RECEIPT),
        SPECTATOR: '',
        SPECTATOR_NOT_OBSERVED: JSON.stringify(written),
      },
    });
    expect(correlateRes.status, correlateRes.stderr).toBe(3);
    expect(JSON.parse(correlateRes.stdout)).toEqual(written);
  });

  it('keeps existing fail-closed assertions 100% intact', () => {
    // Neither witness nor not-observed STILL throws!
    expect(() =>
      spectatorOutcome({
        receipt: JSON.stringify(RECEIPT),
        witness: '',
        notObserved: '',
        runId: RUN_ID,
      })
    ).toThrow('the spectator left neither a witness nor a not-observed record');

    // Contradictory witness + interrupted record STILL throws!
    const rec = interruptedNotObservedRecord({
      runId: RUN_ID,
      target: TARGET_SHA,
      reason: 'interrupted',
    });
    expect(() =>
      spectatorOutcome({
        receipt: JSON.stringify(RECEIPT),
        witness: JSON.stringify({ runId: RUN_ID }),
        notObserved: JSON.stringify(rec),
        runId: RUN_ID,
      })
    ).toThrow('a witness and a not-observed record contradict');

    // Wrong runId or empty reason STILL rejected!
    expect(() =>
      spectatorOutcome({
        receipt: JSON.stringify(RECEIPT),
        witness: '',
        notObserved: JSON.stringify({ ...rec, runId: '47000123456-2' }),
        runId: RUN_ID,
      })
    ).toThrow();
    expect(() =>
      spectatorOutcome({
        receipt: JSON.stringify(RECEIPT),
        witness: '',
        notObserved: JSON.stringify({ ...rec, reason: '   ' }),
        runId: RUN_ID,
      })
    ).toThrow();
  });
});

/**
 * Wave K, 2026-12-06: `--record-setup-failure` looked for the witness as
 * `cutover-spectator.json` in the WORKING DIRECTORY and wrote with a plain
 * overwriting writeFileSync. The witness that matters is the sibling of the
 * not-observed record, and the record is written through the same atomic
 * exclusive writer as the interrupted fallback.
 */
describe('--record-setup-failure resolves the sibling witness and writes atomically', () => {
  const SETUP_FAILED_LOG = `Running 1 test using 1 worker\n[global-setup-observation] ${JSON.stringify(
    {
      schemaVersion: 1,
      stage: 'boot',
      events: [
        {
          elapsedMs: 420,
          stage: 'boot',
          event: 'response',
          kind: 'navigation',
          host: 'smarter.poker',
          path: '/[document]',
          status: 402,
        },
      ],
    }
  )}\nError: page.goto: Timeout 60000ms exceeded.\n`;
  const env = {
    ...process.env,
    GITHUB_RUN_ID: '47000123456',
    GITHUB_RUN_ATTEMPT: '1',
    CUTOVER_SPECTATOR_TARGET: TARGET_SHA,
    EXPECTED_ENGINE_SHA: SERVING_SHA,
  };

  function layout() {
    const cwd = makeDir('spectator-setup-cwd-');
    const outDir = makeDir('spectator-setup-out-');
    const logPath = join(outDir, 'observe.log');
    writeFileSync(logPath, SETUP_FAILED_LOG);
    const outPath = join(outDir, 'cutover-spectator-not-observed.json');
    const setupCompletePath = join(outDir, 'cutover-spectator-setup-complete.json');
    return { cwd, outDir, logPath, outPath, setupCompletePath };
  }

  function runCli(cwd: string, logPath: string, outPath: string, setupCompletePath: string) {
    return spawnSync('node', [CLI, '--record-setup-failure', logPath, outPath, setupCompletePath], {
      cwd,
      encoding: 'utf8',
      env,
    });
  }

  it('refuses to write when a witness sits beside a non-CWD outPath (none in the CWD)', () => {
    const { cwd, outDir, logPath, outPath, setupCompletePath } = layout();
    const witness = { runId: RUN_ID, witnessed: true };
    writeFileSync(join(outDir, SPECTATOR_WITNESS_FILE), JSON.stringify(witness));

    const res = runCli(cwd, logPath, outPath, setupCompletePath);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toBe('');
    expect(existsSync(outPath)).toBe(false);
    expect(JSON.parse(readFileSync(join(outDir, SPECTATOR_WITNESS_FILE), 'utf8'))).toEqual(witness);
    expect(readdirSync(outDir).sort()).toEqual(['cutover-spectator.json', 'observe.log']);

    expect(recordSetupFailure({ logPath, outPath, setupCompletePath, env, at: 1 })).toEqual({
      written: false,
      skippedReason: 'witness_exists',
      record: null,
    });
  });

  it('a witness in the CWD that is not beside outPath does not block the record', () => {
    const { cwd, outDir, logPath, outPath, setupCompletePath } = layout();
    writeFileSync(join(cwd, SPECTATOR_WITNESS_FILE), JSON.stringify({ runId: 'someone-else' }));

    const res = runCli(cwd, logPath, outPath, setupCompletePath);
    expect(res.status, res.stderr).toBe(0);
    expect(existsSync(outPath)).toBe(true);
    expect(readdirSync(outDir).sort()).toEqual([
      'cutover-spectator-not-observed.json',
      'observe.log',
    ]);
  });

  it('writes a clean, complete record atomically when no witness exists, and never overwrites it', () => {
    const { cwd, outDir, logPath, outPath, setupCompletePath } = layout();

    const res = runCli(cwd, logPath, outPath, setupCompletePath);
    expect(res.status, res.stderr).toBe(0);
    const raw = readFileSync(outPath, 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    const written = JSON.parse(raw);
    expect(written).toMatchObject({
      runId: RUN_ID,
      outcome: SPECTATOR_NOT_OBSERVED_SETUP,
      target: TARGET_SHA,
      servingSha: SERVING_SHA,
    });
    expect(JSON.parse(res.stdout)).toEqual(written);
    expect(readSpectatorNotObserved(raw, RUN_ID)).toBeTruthy();
    // no temp file left beside the record
    expect(readdirSync(outDir).sort()).toEqual([
      'cutover-spectator-not-observed.json',
      'observe.log',
    ]);
    expect(readdirSync(cwd)).toEqual([]);

    // a second run is a no-op that preserves the first record byte for byte
    const again = runCli(cwd, logPath, outPath, setupCompletePath);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toBe('');
    expect(readFileSync(outPath, 'utf8')).toBe(raw);
    expect(recordSetupFailure({ logPath, outPath, setupCompletePath, env, at: 1 })).toEqual({
      written: false,
      skippedReason: 'not_observed_exists',
      record: null,
    });
  });

  it('still refuses to mask a post-setup failure', () => {
    const { logPath, outPath, setupCompletePath } = layout();
    writeFileSync(setupCompletePath, '{}');
    expect(recordSetupFailure({ logPath, outPath, setupCompletePath, env, at: 1 })).toEqual({
      written: false,
      skippedReason: 'post_setup_failure',
      record: null,
    });
    expect(existsSync(outPath)).toBe(false);
  });
});
