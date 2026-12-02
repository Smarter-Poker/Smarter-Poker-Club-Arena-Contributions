/**
 * AN ACCOUNTING SUITE CARRIES ITS OWN PREREQUISITES (2026-11-07).
 *
 * The accounting shards are independent runners. A suite may only rely
 * on what its own shard's setup provides, never on another suite having run
 * earlier on the same runner. Run 42344546975 proved two hidden couplings
 * when the scoped launch reset moved from shard 1 to shard 7:
 *   - it compiles a PostgreSQL extension, and only shard 1's installer arm
 *     provided postgresql-server-dev-17 (postgres.h: No such file);
 *   - On-time starts on shard 1 resolved `typescript` from the root
 *     node_modules that the scoped launch reset's own `npm ci` created
 *     (ERR_MODULE_NOT_FOUND once it left).
 * Root dependencies are therefore common setup, and every suite that
 * compiles against the server headers must sit on a shard whose installer
 * arm installs them. Moving a suite can no longer silently break another.
 *
 * 2026-12-02 (Wave G): supports multi-digit shards (`matrix.shard == \d+`),
 * detects `failure()` artifact uploads alongside `always()`, scans depth-4
 * `stepReachableTexts` + `npmScriptRefs` in `compilesAgainstHeaders()`, and
 * allows cached root `node_modules` restoration ahead of `npm ci --ignore-scripts`.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

type Step = {
  id?: string;
  name: string;
  if?: string;
  run?: string;
  uses?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
  'working-directory'?: string;
};
const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const job = ci.jobs.accounting_postgres as {
  'runs-on'?: string;
  steps: Step[];
  strategy: { matrix: { shard: number[] } };
};
const steps = job.steps;
const rootScripts =
  (
    JSON.parse(readFileSync('package.json', 'utf8')) as {
      scripts?: Record<string, string>;
    }
  ).scripts ?? {};

const shardsOf = (step: Step) =>
  [
    ...new Set(
      [...String(step.if ?? '').matchAll(/matrix\.shard == (\d+)/g)].map((m) => Number(m[1]))
    ),
  ].sort((a, b) => a - b);
const isSuite = (step: Step) => shardsOf(step).length > 0;
const isAlwaysUpload = (step: Step) =>
  /\b(?:always|failure)\(\)/.test(String(step.if ?? '')) &&
  String(step.uses ?? '').startsWith('actions/upload-artifact');

// Host PostgreSQL server-header compilation (excludes self-contained private-prefix
// `PG_CONFIG={prefix}/bin/pg_config` tarball builds like pg_net, which usesPgNet guards on Shard 2).
const COMPILES_AGAINST_SERVER_HEADERS =
  /(?:\bPG_CONFIG=(?!\{prefix\}\/bin\/pg_config)|postgres\.h|--includedir-server)/;
const USES_ISOLATION_TESTER = /\bisolationtester\b|PG_ISOLATION_TESTER/;
const USES_PG_NET = /\bpg_net\b|libcurl/;

const stripCommentLines = (text: string) =>
  text
    .split('\n')
    .filter((line) => !/^\s*(?:#|\/\/)/.test(line))
    .join('\n');

const scriptRefs = (text: string, includeTests = false) => {
  const pattern = includeTests
    ? /((?:scripts|tests|tools)\/[\w./@-]+\.(?:py|sh|mjs|js|ts))/g
    : /((?:scripts|tools)\/[\w./@-]+\.(?:py|sh|mjs|js|ts))/g;
  return [...stripCommentLines(text).matchAll(pattern)].map((m) => m[1]);
};

const npmScriptRefs = (text: string) =>
  [...stripCommentLines(text).matchAll(/\bnpm\s+run\s+([\w:-]+)/g)]
    .map((m) => rootScripts[m[1]])
    .filter((cmd): cmd is string => typeof cmd === 'string');

const fileTextCache = new Map<string, string>();
const readCached = (file: string): string => {
  const hit = fileTextCache.get(file);
  if (hit !== undefined) return hit;
  const content = existsSync(file) ? readFileSync(file, 'utf8') : '';
  fileTextCache.set(file, content);
  return content;
};

/** Step command/env plus transitively invoked repository scripts (bounded depth, cycle-safe). */
const stepReachableTexts = (step: Step, maxDepth = 4): string[] => {
  const texts: string[] = [];
  const run = step.run ?? '';
  if (run) texts.push(run);
  if (step.env) texts.push(JSON.stringify(step.env));
  const visited = new Set<string>();
  const queue: Array<{ text: string; depth: number; includeTests: boolean }> = [
    { text: run, depth: 0, includeTests: true },
  ];
  for (const expanded of npmScriptRefs(run)) {
    texts.push(expanded);
    queue.push({ text: expanded, depth: 0, includeTests: true });
  }
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= maxDepth) continue;
    for (const file of scriptRefs(current.text, current.includeTests)) {
      if (visited.has(file)) continue;
      visited.add(file);
      const body = readCached(file);
      if (!body) continue;
      texts.push(body);
      queue.push({ text: body, depth: current.depth + 1, includeTests: false });
    }
  }
  return texts;
};

/** The step's own command, npm script, or a transitively invoked script (depth 4) compiles against the headers. */
const compilesAgainstHeaders = (step: Step) => {
  if (!step.run) return false;
  return stepReachableTexts(step, 4).some((text) => COMPILES_AGAINST_SERVER_HEADERS.test(text));
};

/** The step or a script it invokes directly requires the native PostgreSQL isolationtester binary. */
const usesIsolationTester = (step: Step) => {
  if (!step.run) return false;
  return stepReachableTexts(step, 1).some((text) => USES_ISOLATION_TESTER.test(text));
};

/** The step or a transitively invoked script builds/loads pinned pg_net (requires libcurl headers on ubuntu-24.04). */
const usesPgNet = (step: Step) => {
  if (!step.run) return false;
  return stepReachableTexts(step, 4).some((text) => USES_PG_NET.test(text));
};

/** Shards whose installer `case` arm matches a package pattern. */
const installerShardsMatching = (pattern: RegExp) => {
  const installer = steps.find((s) =>
    s.name.startsWith('Install PostgreSQL 17 tools without a default database service')
  )!;
  const shards = new Set<number>();
  const arms = String(installer.run).split(/\n\s{2}(?=[\d|*]+\))/);
  for (const arm of arms) {
    const label = /^([\d|]+)\)/.exec(arm.trim());
    if (!label) continue;
    if (pattern.test(arm)) for (const n of label[1].split('|')) shards.add(Number(n));
  }
  return shards;
};

const headerShards = installerShardsMatching(
  /pg_ci_build_packages=\([^)]*postgresql-server-dev-17/
);
const pgNetShards = installerShardsMatching(/pg_ci_build_packages=\([^)]*libcurl4-openssl-dev/);
const isolationBuilder = steps.find((s) =>
  s.name.startsWith('Build the matching native PostgreSQL isolation test tool')
)!;
const isolationShards = new Set<number>(shardsOf(isolationBuilder));

/** Resolve the producer step(s) for an `if: always()` upload-artifact step. */
const findUploadProducers = (allSteps: Step[], uploadIndex: number): Step[] => {
  const upload = allSteps[uploadIndex];
  const cond = String(upload.if ?? '');
  const outcomeRefs = [...cond.matchAll(/steps\.([A-Za-z0-9_-]+)\.outcome/g)].map((m) => m[1]);
  if (outcomeRefs.length > 0) {
    return outcomeRefs
      .map((id) => allSteps.find((s, idx) => idx < uploadIndex && s.id === id))
      .filter((s): s is Step => s !== undefined);
  }
  const rawPaths = String(upload.with?.path ?? '')
    .split('\n')
    .map((p) => p.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const tokens = rawPaths
    .map((p) =>
      p
        .replace(/^\$\{\{\s*(?:runner\.temp|github\.workspace)\s*\}\}\/?/, '')
        .replace(/\/\*.*$/, '')
        .replace(/\/+$/, '')
    )
    .filter(Boolean);
  const producers: Step[] = [];
  for (let i = 0; i < uploadIndex; i++) {
    const candidate = allSteps[i];
    if (!candidate.run || !isSuite(candidate)) continue;
    const texts = stepReachableTexts(candidate, 2);
    if (tokens.some((tok) => texts.some((t) => t.includes(tok)))) producers.push(candidate);
  }
  return producers;
};

describe('every accounting suite carries its own prerequisites', () => {
  it('installs root dependencies as common setup before any suite', () => {
    const index = steps.findIndex((s) => s.name === 'Install root test dependencies');
    expect(index, 'root dependencies must be a named setup step').toBeGreaterThan(-1);
    const install = steps[index];
    if (install.if !== undefined) {
      const cacheMatch = /^steps\.([A-Za-z0-9_-]+)\.outputs\.cache-hit != 'true'$/.exec(
        String(install.if).trim()
      );
      expect(
        cacheMatch,
        'root install may only be guarded by a preceding root node_modules cache hit'
      ).not.toBeNull();
      const cacheId = cacheMatch![1];
      const cacheIndex = steps.findIndex((s) => s.id === cacheId);
      expect(cacheIndex, 'root node_modules cache step must precede install').toBeGreaterThan(-1);
      expect(cacheIndex).toBeLessThan(index);
      const cacheStep = steps[cacheIndex];
      expect(cacheStep.if, 'root cache restore runs on every shard').toBeUndefined();
      expect(String(cacheStep.uses ?? '')).toMatch(/^actions\/cache@/);
      expect(cacheStep.with?.path).toBe('node_modules');
      expect(String(cacheStep.with?.key ?? '')).toContain('package-lock.json');
    }
    expect(install['working-directory'], 'installs the repository root').toBeUndefined();
    expect(install.run?.trim()).toBe('npm ci --ignore-scripts');
    const firstSuite = steps.findIndex(isSuite);
    expect(index, 'root install precedes every suite').toBeLessThan(firstSuite);
  });

  it('parses multi-digit shards and detects failure() uploads alongside always()', () => {
    expect(shardsOf({ name: 'shard 10 suite', if: 'matrix.shard == 10' })).toEqual([10]);
    expect(
      shardsOf({ name: 'shard 10 or 12', if: 'matrix.shard == 10 || matrix.shard == 12' })
    ).toEqual([10, 12]);
    expect(
      isAlwaysUpload({
        name: 'failure upload',
        if: 'failure() && matrix.shard == 10',
        uses: 'actions/upload-artifact@v4',
      })
    ).toBe(true);
    expect(
      isAlwaysUpload({
        name: 'always upload',
        if: 'always() && matrix.shard == 9',
        uses: 'actions/upload-artifact@v4',
      })
    ).toBe(true);
    expect(
      compilesAgainstHeaders({
        name: 'nested script compiler',
        if: 'matrix.shard == 8',
        run: 'PG_CONFIG=/usr/lib/postgresql/17/bin/pg_config make',
      })
    ).toBe(true);
  });

  it('knows which shards install the server headers', () => {
    // Read from the installer itself, so a changed arm changes the rule.
    expect([...headerShards].sort()).toEqual([1, 3, 4]);
  });

  it('keeps every suite that compiles against the server headers on such a shard', () => {
    const compiling = steps.filter((s) => isSuite(s) && compilesAgainstHeaders(s));
    expect(compiling.length, 'the rule must see the real compiling suites').toBeGreaterThan(0);
    expect(compiling.map((s) => s.name)).toContain(
      'Scoped launch reset preserves original money and reporting owners'
    );
    for (const step of compiling)
      for (const shard of shardsOf(step))
        expect(
          headerShards.has(shard),
          `${step.name} compiles against postgres.h on shard ${shard}`
        ).toBe(true);
  });

  it('detects the real coupling it was written for', () => {
    const scoped = steps.find((s) => s.name.startsWith('Scoped launch reset preserves'))!;
    expect(compilesAgainstHeaders(scoped)).toBe(true);
    const moved = { ...scoped, if: 'matrix.shard == 7' };
    expect(headerShards.has(shardsOf(moved)[0])).toBe(false);
  });

  it('keeps every if: always() artifact-upload step on the exact same shard(s) as its producer', () => {
    const uploads = steps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => isAlwaysUpload(step));
    expect(uploads.length, 'accounting_postgres must have real always() uploads').toBeGreaterThan(
      30
    );
    for (const { step, index } of uploads) {
      const uploadShards = shardsOf(step);
      expect(uploadShards.length, `${step.name} must name its shard`).toBeGreaterThan(0);
      const producers = findUploadProducers(steps, index);
      expect(
        producers.length,
        `${step.name} must resolve to at least one preceding producer step`
      ).toBeGreaterThan(0);
      for (const producer of producers) {
        expect(
          uploadShards,
          `upload "${step.name}" (shards ${uploadShards.join(',')}) must match producer "${producer.name}" (shards ${shardsOf(producer).join(',')})`
        ).toEqual(shardsOf(producer));
      }
    }
  });

  it('detects a mismatched if: always() upload shard (both outcome-linked and path-linked)', () => {
    const outcomeUploadIdx = steps.findIndex(
      (s) => isAlwaysUpload(s) && /steps\.[A-Za-z0-9_-]+\.outcome/.test(String(s.if ?? ''))
    );
    expect(outcomeUploadIdx).toBeGreaterThan(-1);
    const [outcomeProducer] = findUploadProducers(steps, outcomeUploadIdx);
    const driftedOutcome = { ...steps[outcomeUploadIdx], if: 'always() && matrix.shard == 99' };
    expect(shardsOf(driftedOutcome)).not.toEqual(shardsOf(outcomeProducer));

    const pathUploadIdx = steps.findIndex(
      (s) => isAlwaysUpload(s) && !/steps\.[A-Za-z0-9_-]+\.outcome/.test(String(s.if ?? ''))
    );
    expect(pathUploadIdx).toBeGreaterThan(-1);
    const [pathProducer] = findUploadProducers(steps, pathUploadIdx);
    const driftedPath = { ...steps[pathUploadIdx], if: 'failure() && matrix.shard == 99' };
    expect(shardsOf(driftedPath)).not.toEqual(shardsOf(pathProducer));
  });

  it('keeps every isolationtester-using suite on shards that build isolationtester', () => {
    expect([...isolationShards].sort()).toEqual([3, 4]);
    const isolationSteps = steps.filter((s) => isSuite(s) && usesIsolationTester(s));
    expect(isolationSteps.length, 'must detect real isolationtester suites').toBeGreaterThan(5);
    expect(isolationSteps.map((s) => s.name)).toContain(
      'Durable private original hands survive restart and settle once'
    );
    for (const step of isolationSteps) {
      for (const shard of shardsOf(step)) {
        expect(
          isolationShards.has(shard),
          `${step.name} uses isolationtester on shard ${shard} (only [${[...isolationShards].join(',')}] build it)`
        ).toBe(true);
      }
    }
    const sample = isolationSteps.find((s) => s.name.startsWith('Durable private original hands'))!;
    const moved = { ...sample, if: 'matrix.shard == 7' };
    expect(isolationShards.has(shardsOf(moved)[0])).toBe(false);
  });

  it('keeps every pg_net-using suite on Shard 2 (ubuntu-24.04 with libcurl build headers)', () => {
    expect([...pgNetShards].sort()).toEqual([2]);
    expect(String(job['runs-on'] ?? '')).toContain("matrix.shard == 2 && 'ubuntu-24.04'");
    const pgNetSteps = steps.filter((s) => isSuite(s) && usesPgNet(s));
    expect(pgNetSteps.length, 'must detect real pg_net suites').toBeGreaterThan(0);
    expect(pgNetSteps.map((s) => s.name)).toContain('Data console native PostgreSQL contracts');
    for (const step of pgNetSteps) {
      for (const shard of shardsOf(step)) {
        expect(
          pgNetShards.has(shard),
          `${step.name} uses pg_net on shard ${shard} (only shard 2 installs libcurl on ubuntu-24.04)`
        ).toBe(true);
      }
    }
    const sample = pgNetSteps.find((s) => s.name === 'Data console native PostgreSQL contracts')!;
    const moved = { ...sample, if: 'matrix.shard == 7' };
    expect(pgNetShards.has(shardsOf(moved)[0])).toBe(false);
  });
});
