/**
 * LAW: a pull request that changes a client file a server test reads runs the
 * server suite, and the list of those files is measured, not remembered.
 *
 * 2026-12-06: #12814 changed one line of `src/services/TableService.ts`. Every
 * check was green. `server/src/engine/BombPotPersistenceSkipsNoopWrites.test.ts`
 * read that line and was never run, because the server shards are gated off
 * for a pull request that does not touch the server. The next engine commit
 * failed engine prequalification on it, and no engine build could be certified
 * until the test was repaired by hand (#12828).
 *
 * `scripts/ci/server-tests-client-inputs.json` is the list. The setup file
 * `server/src/testing/aServerTestThatReadsClientSourceIsRegistered.ts` fails a
 * server test that reads a client path missing from it, and
 * `scripts/ci/classify-ci-changes.mjs` turns the server suite on for a pull
 * request that changes a path on it.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error ESM CI script tested through its public exports.
import {
  classifyChangedPaths,
  serverSuiteReadsChangedClientPath,
} from '../scripts/ci/classify-ci-changes.mjs';
import {
  buildClientInputs,
  isServerTestClientInput,
  serverTestsClientInputs,
  staleClientInputs,
  // @ts-expect-error ESM CI script tested through its public exports.
} from '../scripts/ci/server-tests-client-inputs.mjs';

const ROOT = join(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

/** A path a pull request could change that the entry covers. */
const changedPathFor = (entry: string) => (entry.endsWith('/') ? `${entry}AnyFile.ts` : entry);

describe('the server suite runs when a client file it reads changes', () => {
  const { readable, files } = serverTestsClientInputs(ROOT);
  const entries = Object.keys(files);

  it('the list is readable, names real client paths and real server tests', () => {
    expect(readable).toBe(true);
    expect(entries.length).toBeGreaterThan(0);
    expect(staleClientInputs(ROOT)).toEqual([]);
    for (const [entry, tests] of Object.entries(files as Record<string, string[]>)) {
      expect(entry.startsWith('src/'), entry).toBe(true);
      for (const test of tests)
        expect(test.startsWith('server/src/'), `${entry} <- ${test}`).toBe(true);
    }
  });

  it('never lists the whole client tree: that would run the server suite on every client change', () => {
    expect(entries).not.toContain('src/');
  });

  it('a change to every listed path turns the server suite on', () => {
    const off = entries.filter(
      (entry) => classifyChangedPaths([changedPathFor(entry)]).server !== true
    );
    expect(off).toEqual([]);
  });

  it('the file that broke the 2026-12-06 engine builds is on the list', () => {
    expect(isServerTestClientInput(entries, 'src/services/TableService.ts')).toBe(true);
    expect(classifyChangedPaths(['src/services/TableService.ts']).server).toBe(true);
  });

  it('a list that cannot be read is "could not tell": every client change runs the server suite', () => {
    const empty = mkdtempSync(join(tmpdir(), 'no-client-inputs-'));
    expect(serverTestsClientInputs(empty).readable).toBe(false);
    expect(serverSuiteReadsChangedClientPath(['src/pages/AnyPage.tsx'], empty)).toBe(true);
    expect(serverSuiteReadsChangedClientPath(['docs/changelog/a-note.md'], empty)).toBe(false);
  });

  it('a listed directory absorbs the files under it, and keeps their readers', () => {
    const built = buildClientInputs([
      { test: 'server/src/a.test.ts', entry: 'src/components/table/' },
      { test: 'server/src/b.test.ts', entry: 'src/components/table/Seat.tsx' },
      { test: 'server/src/c.test.ts', entry: 'src/services/TableService.ts' },
      { test: 'server/src/d.test.ts', entry: 'server/src/engine/X.ts' },
    ]);
    expect(built.files).toEqual({
      'src/components/table/': ['server/src/a.test.ts', 'server/src/b.test.ts'],
      'src/services/TableService.ts': ['server/src/c.test.ts'],
    });
  });

  it('the server suite loads the setup file that refuses an unlisted read', () => {
    expect(read('server/vitest.config.ts')).toContain(
      "'./src/testing/aServerTestThatReadsClientSourceIsRegistered.ts'"
    );
    const setup = read('server/src/testing/aServerTestThatReadsClientSourceIsRegistered.ts');
    for (const name of [
      'readFileSync',
      'readFile',
      'createReadStream',
      'openSync',
      'readdirSync',
      'readdir',
    ]) {
      expect(setup, name).toContain(`wrap(fsModule, '${name}'`);
    }
    expect(setup).toContain('syncBuiltinESMExports()');
    expect(setup).toContain("'server-tests-client-inputs.json'");
  });

  it('the invariant guards check the list for stale lines', () => {
    expect(read('.github/workflows/ci.yml')).toContain('scripts/ci/server-tests-client-inputs.mjs');
  });
});
