#!/usr/bin/env node
/**
 * Refresh server/src/testing/measuredTestDurations.json from real runs.
 *
 *   node scripts/ops/refresh-server-test-durations.mjs <run-id> [<run-id> ...]
 *
 * Each id is a completed "Engine release prequalification" run. For every
 * "Qualify exact engine" job the job log is read with `gh api` (read-only) and
 * the per-file line Vitest prints (`✓ src/x.test.ts (3 tests) 1234ms`) is
 * parsed. The table keeps the median per file, for files of one second or
 * more, and recalibrates both `preload.RELEASE_TEST_SHARD` and
 * `preload.SERVER_TEST_SHARD` from the observed solo durations (printing each
 * solo shard's observed duration and preload delta).
 *
 * Read-only towards GitHub; writes one file in this checkout. It changes only
 * which shard a file runs in (server/src/testing/measuredShards.ts), never
 * what runs. Run it when a shard has drifted slow; the change is not a
 * release control.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MINIMUM_RECORDED_MS = 1000;
/** Solo files run ahead of sharded Vitest in `engine-release-prequalification.yml`. */
export const RELEASE_SOLO_SHARD_FILES = Object.freeze({
  '5': 'src/maintenance/legacyCensusNativeQualification.test.ts',
  '7': 'src/engine/RetainedHistoricalCheckpointQualification.test.ts',
});
/** Solo Vitest files run ahead of sharded Vitest on Shard 2 of `ci.yml` `server_shards`. */
export const SERVER_SOLO_SHARD_FILES = Object.freeze({
  '2': Object.freeze([
    'src/maintenance/legacyCensusNativeQualification.test.ts',
    'src/engine/RetainedHistoricalCheckpointQualification.test.ts',
  ]),
});
/**
 * Measured non-Vitest solo wall-time on Shard 2 of `ci.yml` `server_shards`
 * (server build + server scripts tsc + 4 PG cash/lightning proofs + freeze suite + V31 controller ≈ 254s).
 */
export const SERVER_SHARD_2_NON_VITEST_SOLO_MS = 254000;
/** Empirical weight-ms per solo wall-ms on the 4-core hosted runner (includes sharded collect overhead). */
export const SOLO_WEIGHT_MULTIPLIER = 3.35;
const PRELOAD_ROUNDING_MS = 5000;

/** `{ 'src/x.test.ts': 1234 }` from one job log. ANSI colour and timestamps are ignored. */
export function parseVitestFileDurations(log) {
  const found = {};
  const plain = String(log).replace(/\u001b\[[0-9;]*m/g, '');
  for (const line of plain.split('\n')) {
    const match = /\s[✓❯×]\s+(src\/\S+)\s+\(\d+ tests?[^)]*\)\s+(\d+)\s*ms\s*$/.exec(line);
    if (match) found[match[1]] = Number(match[2]);
  }
  return found;
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** The table's `files` block from several runs' per-file durations. */
export function recordedDurations(perRun) {
  const samples = new Map();
  for (const run of perRun)
    for (const [path, ms] of Object.entries(run)) {
      if (!samples.has(path)) samples.set(path, []);
      samples.get(path).push(ms);
    }
  const files = {};
  for (const path of [...samples.keys()].sort()) {
    const value = median(samples.get(path));
    if (value >= MINIMUM_RECORDED_MS) files[path] = value;
  }
  return files;
}

/**
 * Recalibrate `preload.RELEASE_TEST_SHARD` from observed solo test durations so
 * refreshes never silently leave stale preloads behind.
 */
export function calibrateReleasePreload(
  files,
  currentPreload = {},
  multiplier = SOLO_WEIGHT_MULTIPLIER
) {
  const preload = { ...currentPreload };
  const observations = [];
  for (const [shard, soloFile] of Object.entries(RELEASE_SOLO_SHARD_FILES)) {
    const observedMs = files[soloFile];
    const previous = currentPreload[shard] ?? 0;
    if (typeof observedMs !== 'number' || !Number.isFinite(observedMs) || observedMs <= 0) {
      observations.push({ shard, soloFile, observedMs: null, previous, next: previous });
      continue;
    }
    const next = Math.max(
      PRELOAD_ROUNDING_MS,
      Math.ceil((observedMs * multiplier) / PRELOAD_ROUNDING_MS) * PRELOAD_ROUNDING_MS
    );
    preload[shard] = next;
    observations.push({ shard, soloFile, observedMs, previous, next });
  }
  return { preload, observations };
}

/**
 * Recalibrate `preload.SERVER_TEST_SHARD` from Shard 2's observed solo Vitest
 * durations plus its measured non-Vitest solo steps (build, scripts tsc, PG
 * proofs, freeze regression, V31 contracts).
 */
export function calibrateServerPreload(
  files,
  currentPreload = {},
  multiplier = SOLO_WEIGHT_MULTIPLIER,
  nonVitestSoloMs = SERVER_SHARD_2_NON_VITEST_SOLO_MS
) {
  const preload = { ...currentPreload };
  const observations = [];
  for (const [shard, soloFiles] of Object.entries(SERVER_SOLO_SHARD_FILES)) {
    const previous = currentPreload[shard] ?? 0;
    const durations = soloFiles.map((f) => files[f]);
    if (durations.some((ms) => typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0)) {
      observations.push({ shard, soloFiles, observedMs: null, previous, next: previous });
      continue;
    }
    const observedMs = durations.reduce((a, b) => a + b, 0) + nonVitestSoloMs;
    const next = Math.max(
      PRELOAD_ROUNDING_MS,
      Math.ceil((observedMs * multiplier) / PRELOAD_ROUNDING_MS) * PRELOAD_ROUNDING_MS
    );
    preload[shard] = next;
    observations.push({ shard, soloFiles, observedMs, previous, next });
  }
  return { preload, observations };
}

function main(argv) {
  const runs = argv.filter((id) => /^\d+$/.test(id));
  if (runs.length === 0 || runs.length !== argv.length) {
    console.error('usage: refresh-server-test-durations.mjs <run-id> [<run-id> ...]');
    process.exit(2);
  }
  const repo = process.env.GITHUB_REPOSITORY ?? 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
  const gh = (path, jq) =>
    execFileSync('gh', ['api', path, ...(jq ? ['--jq', jq] : [])], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      timeout: 120000,
    });
  const perRun = [];
  for (const run of runs) {
    const merged = {};
    const jobs = gh(
      `repos/${repo}/actions/runs/${run}/jobs?per_page=100`,
      '.jobs[] | select(.name | startswith("Qualify exact engine")) | select(.conclusion == "success") | .id'
    )
      .split('\n')
      .filter(Boolean);
    if (jobs.length !== 8)
      throw new Error(`run ${run}: expected 8 passing shards, found ${jobs.length}`);
    for (const job of jobs)
      Object.assign(merged, parseVitestFileDurations(gh(`repos/${repo}/actions/jobs/${job}/logs`)));
    perRun.push(merged);
  }
  const target = join(
    dirname(fileURLToPath(import.meta.url)),
    '../../server/src/testing/measuredTestDurations.json'
  );
  const table = JSON.parse(readFileSync(target, 'utf8'));
  const files = recordedDurations(perRun);
  if (Object.keys(files).length < 100)
    throw new Error('too few measurements; the table is unchanged');
  table.source = `Engine release prequalification runs ${runs.join(', ')}: median milliseconds per file, files of one second or more. Refresh with scripts/ops/refresh-server-test-durations.mjs.`;
  table.files = files;
  const calibrated = calibrateReleasePreload(files, table.preload?.RELEASE_TEST_SHARD ?? {});
  const calibratedServer = calibrateServerPreload(files, table.preload?.SERVER_TEST_SHARD ?? {});
  table.preload = {
    ...(table.preload ?? {}),
    RELEASE_TEST_SHARD: calibrated.preload,
    SERVER_TEST_SHARD: calibratedServer.preload,
  };
  writeFileSync(target, JSON.stringify(table, null, 2) + '\n');
  console.log(`recorded ${Object.keys(files).length} files from ${runs.length} run(s)`);
  for (const obs of calibrated.observations) {
    if (obs.observedMs === null) {
      console.log(
        `preload RELEASE_TEST_SHARD[${obs.shard}]: unchanged at ${obs.previous} (${obs.soloFile} not observed)`
      );
    } else {
      console.log(
        `preload RELEASE_TEST_SHARD[${obs.shard}]: ${obs.previous} -> ${obs.next} (solo ${obs.soloFile} median ${obs.observedMs}ms * ${SOLO_WEIGHT_MULTIPLIER})`
      );
    }
  }
  for (const obs of calibratedServer.observations) {
    if (obs.observedMs === null) {
      console.log(
        `preload SERVER_TEST_SHARD[${obs.shard}]: unchanged at ${obs.previous} (solo files not observed)`
      );
    } else {
      console.log(
        `preload SERVER_TEST_SHARD[${obs.shard}]: ${obs.previous} -> ${obs.next} (solo ${obs.observedMs}ms * ${SOLO_WEIGHT_MULTIPLIER})`
      );
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main(process.argv.slice(2));
