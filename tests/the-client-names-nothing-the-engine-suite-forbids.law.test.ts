/**
 * LAW: the client tree names nothing two engine laws forbid it to name, and
 * that is checked by a test that runs when the client changes.
 *
 * Two engine laws scanned the whole client tree (`src/`) from inside the
 * server suite:
 *
 *   server/src/benchmark/HorseDailyDecisionGradeChipsInTruth.law.test.ts
 *     no client source names a person's stored chips-in cards;
 *   server/src/tournament/theReconcilerTrustsWhatItCanProve.law.test.ts
 *     no client source calls the retired tournament reconciler routines.
 *
 * The server suite does not run on a pull request that changes only the
 * client (scripts/ci/classify-ci-changes.mjs). So a client change could break
 * either law with every check green, and the next engine build would fail
 * prequalification on it: the shape of 2026-12-06 (#12814 -> #12828). The
 * client half of both scans lives here now; the engine files keep the engine
 * half. The needles are read from the engine laws themselves, so the two
 * halves cannot drift apart.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const CHIPS_IN_LAW = 'server/src/benchmark/HorseDailyDecisionGradeChipsInTruth.law.test.ts';
const RECONCILER_LAW = 'server/src/tournament/theReconcilerTrustsWhatItCanProve.law.test.ts';
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

const client = walk(join(ROOT, 'src')).map((path) => ({
  rel: relative(ROOT, path).split(sep).join('/'),
  path,
}));

describe('the client names nothing the engine suite forbids', () => {
  it('the scan sees the client (guards against an empty walk)', () => {
    expect(client.length).toBeGreaterThan(1000);
    expect(client.some((file) => file.rel === 'src/services/TableService.ts')).toBe(true);
  });

  it("no client source names a person's stored chips-in cards", () => {
    const literal = read(CHIPS_IN_LAW).match(/^const NEEDLES = \/(.+)\/;$/m);
    expect(literal, `NEEDLES in ${CHIPS_IN_LAW}`).not.toBeNull();
    const needles = new RegExp(literal![1]);
    // The engine law's own file set: sources and SQL.
    const naming = client
      .filter((file) => /\.(ts|tsx|mts|cts|js|mjs|cjs|py|sql)$/.test(file.rel))
      .filter((file) => needles.test(readFileSync(file.path, 'utf8')))
      .map((file) => file.rel);
    expect(naming).toEqual([]);
  });

  it('no executable client source calls a retired tournament reconciler routine', () => {
    const block = read(RECONCILER_LAW).match(/^const ROUTINES = \[([\s\S]*?)\] as const;$/m);
    expect(block, `ROUTINES in ${RECONCILER_LAW}`).not.toBeNull();
    const routines = [...block![1].matchAll(/'([a-z_0-9]+)'/g)].map((match) => match[1]);
    expect(routines.length).toBeGreaterThanOrEqual(5);
    const withoutComments = (source: string) =>
      source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*(?:--|#).*$/gm, '')
        .replace(/\/\/.*$/gm, '');
    // The engine law's own file set: executable sources, no fixtures, probes or tests.
    const callers: string[] = [];
    for (const file of client) {
      if (/\/fixtures\//.test(file.rel) || /\/probe-[^/]*\.sql$/.test(file.rel)) continue;
      if (!/\.(?:[cm]?[jt]sx?|sql|sh)$/.test(file.rel) || /\.(?:test|spec)\./.test(file.rel))
        continue;
      const executable = withoutComments(readFileSync(file.path, 'utf8'));
      for (const routine of routines)
        if (new RegExp(`['"]${routine}['"]`).test(executable))
          callers.push(`${file.rel}: ${routine}`);
    }
    expect(callers).toEqual([]);
  });

  it('the engine laws no longer walk the client tree themselves', () => {
    expect(read(CHIPS_IN_LAW)).not.toMatch(/walk\(join\(REPO, 'src'\)\)/);
    expect(read(RECONCILER_LAW)).not.toMatch(/activeSourceFiles\(join\(ROOT, 'src'\)\)/);
  });
});
