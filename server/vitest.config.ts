import { readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

import { defineConfig } from 'vitest/config';
import { BaseSequencer, type WorkspaceSpec } from 'vitest/node';

import {
  assignMeasuredShards,
  longestFirst,
  parseMeasuredDurations,
  preloadFor,
} from './src/testing/measuredShards';
import { TEST_TIMEOUT_MS } from './src/testing/waitBudget';

// A sharded run places each file by its measured duration, not by a hash of
// its name, so the eight shards carry equal work (src/testing/measuredShards.ts
// has the measurement). An unreadable table keeps Vitest's own split: all eight
// jobs of a run read the same commit, so they still agree with each other.
class MeasuredShardSequencer extends BaseSequencer {
  private table(): { text: string; durations: ReturnType<typeof parseMeasuredDurations> } {
    try {
      const text = readFileSync(
        new URL('./src/testing/measuredTestDurations.json', import.meta.url),
        'utf8'
      );
      return { text, durations: parseMeasuredDurations(text) };
    } catch {
      return { text: '', durations: null };
    }
  }

  private path(spec: WorkspaceSpec): string {
    return relative(this.ctx.config.root, spec.moduleId).split(sep).join('/');
  }

  async shard(files: WorkspaceSpec[]): Promise<WorkspaceSpec[]> {
    const { shard } = this.ctx.config;
    const { text, durations } = this.table();
    if (!shard || durations === null) return super.shard(files);
    const assigned = assignMeasuredShards(
      files.map((spec) => this.path(spec)),
      shard.count,
      durations,
      preloadFor(text, process.env)
    );
    return files.filter((spec) => assigned.get(this.path(spec)) === shard.index);
  }

  // The longest files start first: a run cannot end before its longest file
  // does (src/testing/measuredShards.ts, longestFirst).
  async sort(files: WorkspaceSpec[]): Promise<WorkspaceSpec[]> {
    const { durations } = this.table();
    if (durations === null) return super.sort(files);
    const byPath = new Map<string, WorkspaceSpec[]>();
    for (const spec of files) {
      const path = this.path(spec);
      byPath.set(path, [...(byPath.get(path) ?? []), spec]);
    }
    return longestFirst([...byPath.keys()], durations).flatMap((path) => byPath.get(path)!);
  }
}

const requestedWorkers = process.env.VITEST_MAX_THREADS;
const requestedForks =
  requestedWorkers && /^[1-9]\d*$/.test(requestedWorkers) ? Number(requestedWorkers) : NaN;
const forkBudget = Number.isSafeInteger(requestedForks) ? requestedForks : undefined;

export default defineConfig({
  test: {
    // Vitest 2 defaults to forks; VITEST_MAX_THREADS only limits its thread
    // pools. Honor the existing explicit budget without changing unset runs.
    // Native VITEST_MAX_FORKS / VITEST_MIN_FORKS retain Vitest's precedence.
    ...(forkBudget === undefined
      ? {}
      : { poolOptions: { forks: { maxForks: forkBudget, minForks: 1 } } }),
    sequence: { sequencer: MeasuredShardSequencer },
    globals: false,
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/testing/horseRegression/**/*.test.mjs'],
    // ONE definition, imported. It used to be a literal 10_000 here, and two
    // tests independently chose 10_000 as their own wall-clock wait budget -
    // the same number as the ceiling, so the wait could never finish before
    // vitest killed it and the failure printed "Test timed out in 10000ms"
    // with no cause attached. src/testing/waitBudget.ts holds the pair apart
    // and theWaitBudgetFitsUnderTheCeiling.law.test.ts keeps them apart.
    testTimeout: TEST_TIMEOUT_MS,
    // 68 files here read engine source through process.cwd(), which is right
    // only when vitest is started from inside `server/`. This refuses to run
    // from anywhere else and says so, instead of letting every one of them
    // fail with an ENOENT that names no cause. See the file's header.
    setupFiles: [
      './src/testing/theSuiteRunsFromTheServerDirectory.ts',
      // One process-wide scheduler, stopped after every test so that no tick
      // loop and no deadline crosses from one test into the next. See the file.
      './src/testing/theSchedulerStopsBetweenTests.ts',
      // Every horse decision runs in one fixed mood hour, so no horse
      // measurement moves with the hour CI runs in. See the file.
      './src/testing/theHorseMoodHourIsPinned.ts',
      // A test that reads client source (<repo>/src) must be on the list the
      // CI classifier reads, or a client-only pull request can break it with
      // every check green (2026-12-06, #12814). See the file.
      './src/testing/aServerTestThatReadsClientSourceIsRegistered.ts',
    ],
    // The equity load governor reads the live event loop; a busy test runner
    // must not shrink the samples the precision tests depend on.
    env: {
      EQUITY_GOVERNOR: 'off',
      // Unmocked imports previously used the production URL with a placeholder
      // key, sending real rejected requests during CI. Override inherited
      // credentials too: unit tests never need the live database. Vitest sets
      // these before setup files and application imports in each worker.
      SUPABASE_URL: 'https://supabase.invalid',
      SUPABASE_SERVICE_ROLE_KEY: 'unit-test-placeholder-key',
    },
  },
});
