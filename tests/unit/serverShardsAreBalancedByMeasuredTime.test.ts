/**
 * The server shards are balanced by measured time (2026-11-29).
 *
 * Vitest's own split gives every shard the same number of files. On main
 * 287742ac2a16 that left one shard with 637 seconds of tests and another with
 * 1,825, and prequalification took as long as the slowest: 20 minutes.
 * server/src/testing/measuredShards.ts places files by measured duration.
 *
 * What must never break: every test file runs in exactly one shard. That is
 * proved here over the real file list, for both workflows' preload rows.
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assignMeasuredShards,
  longestFirst,
  parseMeasuredDurations,
  preloadFor,
  PER_FILE_OVERHEAD_MS,
  SHARD_VARIABLES,
  UNMEASURED_FILE_MS,
} from '../../server/src/testing/measuredShards';
import {
  calibrateReleasePreload,
  calibrateServerPreload,
  parseVitestFileDurations,
  recordedDurations,
} from '../../scripts/ops/refresh-server-test-durations.mjs';

const TABLE = 'server/src/testing/measuredTestDurations.json';
const text = readFileSync(TABLE, 'utf8');
const durations = parseMeasuredDurations(text)!;

/** server/vitest.config.ts `include`, walked by hand. */
function serverTestFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(path);
      } else if (
        entry.name.endsWith('.test.ts') ||
        (path.includes('src/testing/horseRegression/') && entry.name.endsWith('.test.mjs'))
      )
        found.push(path.slice('server/'.length));
    }
  };
  walk('server/src');
  return found.sort();
}
const files = serverTestFiles();
const weight = (path: string) => (durations[path] ?? UNMEASURED_FILE_MS) + PER_FILE_OVERHEAD_MS;

describe('the server shards are balanced by measured time', () => {
  it('reads a usable table', () => {
    expect(durations).not.toBeNull();
    expect(Object.keys(durations).length).toBeGreaterThan(100);
    expect(files.length).toBeGreaterThan(2000);
  });

  it('every test file runs in exactly one shard, under every preload row', () => {
    const rows = [{}, ...SHARD_VARIABLES.map((name) => preloadFor(text, { [name]: '3' }))];
    expect(rows).toHaveLength(3);
    for (const preload of rows) {
      const assigned = assignMeasuredShards(files, 8, durations, preload);
      expect(assigned.size).toBe(files.length);
      const perShard = Array.from({ length: 8 }, (_, i) =>
        files.filter((f) => assigned.get(f) === i + 1)
      );
      expect(perShard.flat().sort()).toEqual(files);
      for (const shard of perShard) expect(shard.length).toBeGreaterThan(0);
      for (const shard of assigned.values()) expect(shard >= 1 && shard <= 8).toBe(true);
    }
  });

  it('does not depend on the order the files are listed in', () => {
    const forward = assignMeasuredShards(files, 8, durations);
    const backward = assignMeasuredShards([...files].reverse(), 8, durations);
    expect([...backward.entries()].sort()).toEqual([...forward.entries()].sort());
  });

  it('carries equal work: no shard is more than one file heavier than the lightest', () => {
    const assigned = assignMeasuredShards(files, 8, durations);
    const load = new Array<number>(8).fill(0);
    for (const file of files) load[assigned.get(file)! - 1] += weight(file);
    const heaviestFile = Math.max(...files.map(weight));
    expect(Math.max(...load) - Math.min(...load)).toBeLessThanOrEqual(heaviestFile);
    // The split it replaces: equal counts, 2.9x apart in time on the same table.
    expect(Math.max(...load) / Math.min(...load)).toBeLessThan(1.5);
  });

  it('a shard with named work ahead of it is handed less', () => {
    const release = preloadFor(text, { RELEASE_TEST_SHARD: '1' });
    expect(Object.keys(release).length).toBeGreaterThan(0);
    const assigned = assignMeasuredShards(files, 8, durations, release);
    const load = new Array<number>(8).fill(0);
    for (const file of files) load[assigned.get(file)! - 1] += weight(file);
    for (const [shard, ms] of Object.entries(release)) {
      expect(Number(shard) >= 1 && Number(shard) <= 8).toBe(true);
      const others = load.filter((_, i) => !(String(i + 1) in release));
      expect(load[Number(shard) - 1]).toBeLessThan(Math.min(...others));
      expect(ms).toBeGreaterThan(0);
    }
    // The preloaded shards name the by-name work the workflows really run.
    const prequal = readFileSync('.github/workflows/engine-release-prequalification.yml', 'utf8');
    expect(prequal).toContain('if [ "$RELEASE_TEST_SHARD" = 7 ]; then');
    expect('7' in release).toBe(true);
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    expect(ci).toContain('SERVER_TEST_SHARD: ${{ matrix.shard }}');
    expect(Object.keys(preloadFor(text, { SERVER_TEST_SHARD: '4' }))).toEqual(['2']);
    expect(preloadFor(text, {})).toEqual({});
  });

  it('places a file the table has never seen, and refuses a file listed twice', () => {
    const assigned = assignMeasuredShards([...files, 'src/new/brandNew.test.ts'], 8, durations);
    expect(assigned.get('src/new/brandNew.test.ts')).toBeGreaterThanOrEqual(1);
    expect(() => assignMeasuredShards([files[0], files[0]], 8, durations)).toThrow(/twice/);
    expect(() => assignMeasuredShards(files, 0, durations)).toThrow(/positive/);
  });

  it('an unusable table is reported as unusable, so the caller keeps the old split', () => {
    for (const bad of [
      '',
      '[]',
      '{}',
      '{"files":{}}',
      '{"files":{"x.ts":1}}',
      '{"files":{"src/a.test.ts":"1"}}',
      '{"files":{"src/a.test.ts":-1}}',
    ])
      expect(parseMeasuredDurations(bad)).toBeNull();
    expect(preloadFor('not json', { RELEASE_TEST_SHARD: '1' })).toEqual({});
  });

  it('the table still describes this tree (refresh it when this fails)', () => {
    const named = Object.keys(durations);
    const present = named.filter((path) => existsSync(join('server', path)));
    expect(present.length / named.length).toBeGreaterThan(0.6);
  });

  it('is wired into the server suite, with the old split as the fallback', () => {
    const config = readFileSync('server/vitest.config.ts', 'utf8');
    expect(config).toContain('sequence: { sequencer: MeasuredShardSequencer }');
    expect(config).toContain('class MeasuredShardSequencer extends BaseSequencer');
    expect(config).toContain('if (!shard || durations === null) return super.shard(files);');
    expect(config).toContain('preloadFor(text, process.env)');
    expect(config).toContain('if (durations === null) return super.sort(files);');
  });

  it('the longest files start first, and no file is lost or repeated by the ordering', () => {
    // Run 46313725868: a 445-second file started near the end and its shard took 1,169 s.
    const ordered = longestFirst(files, durations);
    expect([...ordered].sort()).toEqual(files);
    for (let i = 1; i < ordered.length; i++)
      expect(weight(ordered[i - 1])).toBeGreaterThanOrEqual(weight(ordered[i]));
    const slowest = Object.entries(durations).sort((a, b) => b[1] - a[1])[0][0];
    if (files.includes(slowest)) expect(ordered[0]).toBe(slowest);
    expect(longestFirst([...files].reverse(), durations)).toEqual(ordered);
    // Within every shard too: the first file a shard starts is its longest.
    const assigned = assignMeasuredShards(files, 8, durations);
    for (let shard = 1; shard <= 8; shard++) {
      const mine = ordered.filter((f) => assigned.get(f) === shard);
      expect(weight(mine[0])).toBe(Math.max(...mine.map(weight)));
    }
  });

  it('the refresh reads the line Vitest prints and keeps the median of slow files', () => {
    const log = [
      '2026-11-29T16:22:19.06Z  \u001b[32m✓\u001b[39m src/a/slow.test.ts \u001b[2m(\u001b[22m3 tests\u001b[2m)\u001b[22m 335835\u001b[2mms\u001b[22m',
      '2026-11-29T16:22:19.06Z  ✓ src/a/fast.test.ts (1 test) 5ms',
      '2026-11-29T16:22:19.06Z  ❯ src/a/failed.test.ts (2 tests | 1 failed) 62697ms',
      'stdout | src/a/noise.test.ts > a test 12ms',
    ].join('\n');
    expect(parseVitestFileDurations(log)).toEqual({
      'src/a/slow.test.ts': 335835,
      'src/a/fast.test.ts': 5,
      'src/a/failed.test.ts': 62697,
    });
    expect(
      recordedDurations([
        { 'src/a.test.ts': 3000, 'src/b.test.ts': 10 },
        { 'src/a.test.ts': 1000, 'src/b.test.ts': 5000 },
        { 'src/a.test.ts': 2000, 'src/b.test.ts': 20 },
      ])
    ).toEqual({ 'src/a.test.ts': 2000 });
  });

  it('calibrates RELEASE_TEST_SHARD preloads from observed solo durations so refreshes cannot freeze stale values', () => {
    const stale = { '5': 105000, '7': 645000 };
    const { preload, observations } = calibrateReleasePreload(
      {
        'src/maintenance/legacyCensusNativeQualification.test.ts': 38730,
        'src/engine/RetainedHistoricalCheckpointQualification.test.ts': 243703,
      },
      stale
    );
    expect(preload).toEqual({ '5': 130000, '7': 820000 });
    expect(observations.map((o) => [o.shard, o.previous, o.next])).toEqual([
      ['5', 105000, 130000],
      ['7', 645000, 820000],
    ]);

    // Missing solo observation preserves existing value instead of zeroing it.
    expect(calibrateReleasePreload({}, stale).preload).toEqual(stale);

    // Checked-in table stays calibrated to its recorded solo medians (shard 7 >= 800000).
    const checkedIn = preloadFor(text, { RELEASE_TEST_SHARD: '7' });
    const expected = calibrateReleasePreload(durations, checkedIn).preload;
    expect(checkedIn['7']).toBeGreaterThanOrEqual(800000);
    expect(checkedIn).toEqual(expected);

    // SERVER_TEST_SHARD[2] is also calibrated from solo Vitest + non-Vitest solo steps (~1,800,000 ms).
    const checkedInServer = preloadFor(text, { SERVER_TEST_SHARD: '2' });
    const expectedServer = calibrateServerPreload(durations, checkedInServer).preload;
    expect(checkedInServer['2']).toBeGreaterThanOrEqual(1800000);
    expect(checkedInServer).toEqual(expectedServer);
    expect(calibrateServerPreload({}, { '2': 1800000 }).preload).toEqual({ '2': 1800000 });
  });
});
