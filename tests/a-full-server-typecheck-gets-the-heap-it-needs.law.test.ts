/**
 * LAW: a full server typecheck gets the heap it needs (2026-11-26, Horse SWITCH lane).
 *
 * A TypeScript program over all of server/src now peaks near Node's default heap on the hosted runner. #12130
 * gave the type-aware engine promise lint 6 GB after it aborted with "heap out of memory". The opponent-memory
 * typecheck in the accounting shard compiles the same program and was missed: from 2026-11-27 00:38Z it aborted
 * the same way on most runs (exit 134), failing PRs that never touched the server. The server shards' own
 * typecheck compiles it too and was next.
 *
 * Every workflow step that runs `tsc` from server/ on a tsconfig whose program includes src/**\/* therefore
 * carries NODE_OPTIONS --max-old-space-size of at least 6144 (step, job or workflow env). A new step of that
 * shape cannot ship without it.
 *
 * 2026-11-27 (lead-8): the server's own build script (`node scripts/build-public-hist215-native.mjs && tsc`) is
 * the same full program. The native fixture smoke ran it from the repo root as `npm run build --prefix server`
 * and aborted with "heap out of memory" (exit 134) on every PR built on main 84749b1c (server tsc measured at
 * 4,314 MB there). A step that runs `npm run build --prefix server` or `npm --prefix server run build` is
 * therefore a full server typecheck too, and so is a plain `npm run build` from server/ (the engine release
 * prequalification's "Compile and test the exact server tree", which would otherwise fail the next engine candidate).
 *
 * 2026-12-01 (Wave E): `horse-replacement-boarding.yml` and `horse-patterned-replacements.yml` ran the same
 * full server typecheck from the repo root via `server/node_modules/.bin/tsc --noEmit -p server/tsconfig.json`
 * and aborted with V8 heap OOM (~4039 MB). Because the scanner previously skipped `wd !== 'server'` before
 * checking `tsc` and only matched bare/npx `tsc`, both steps escaped the guard. Any workflow step invoking
 * `tsc` (bare, `npx tsc`, or `.../node_modules/.bin/tsc`) against a `server/` tsconfig whose program includes
 * `src/**\/*` — whether from `working-directory: server`, after `cd server`, or from the repo root via
 * `-p server/...` — must carry NODE_OPTIONS --max-old-space-size >= 6144.
 *
 * 2026-12-02 (Wave F): closed the step-level `NODE_OPTIONS` clobber bypass (in GitHub Actions, a step-level
 * `NODE_OPTIONS` replaces `job.env`/`workflow.env` completely rather than merging), added composite action
 * scanning under `.github/actions/**`, subshell/chained `cd server` tracking, and all `npm` server build
 * forms (`npm run --prefix server build`, `npm -C server run build`, `npm run build -- ...`).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const WF = join(ROOT, '.github', 'workflows');
const ACTIONS = join(ROOT, '.github', 'actions');
const MIN_HEAP_MB = 6144;
/** The server's build script invoked with `--prefix`/`-C` targeting `server` (with or without `-- <args>`). */
const SERVER_BUILD_WITH_DIR =
  /^npm\s+(?:(?:--prefix|-C)(?:[\s=])(['"]?)server\1\s+run\s+build|run\s+(?:--prefix|-C)(?:[\s=])(['"]?)server\2\s+build|run\s+build\s+(?:--prefix|-C)(?:[\s=])(['"]?)server\3)(?:\s|$)/;
/** The same build script run from server/ itself (`npm run build` or `npm run build -- ...`). */
const SERVER_BUILD_IN_SERVER = /^npm\s+run\s+build(?:\s|$)/;
/** Any invocation of the TypeScript compiler (bare `tsc`, `npx tsc`, or `.../node_modules/.bin/tsc`). */
const TSC_INVOCATION =
  /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:npx\s+|(?:\S*\/)?node_modules\/\.bin\/)?tsc(?:\s|$)/;

type Step = {
  name?: string;
  run?: unknown;
  env?: Record<string, unknown>;
  'working-directory'?: string;
};
type Job = {
  steps?: Step[];
  env?: Record<string, unknown>;
  defaults?: { run?: { 'working-directory'?: string } };
};
type Finding = { where: string; heap: number };

/** The include list of a server tsconfig, following `extends` within server/. */
function includes(tsconfig: string): string[] {
  const doc = JSON.parse(readFileSync(join(ROOT, 'server', tsconfig), 'utf8')) as {
    include?: string[];
    extends?: string;
  };
  if (doc.include) return doc.include;
  if (doc.extends && doc.extends.startsWith('./')) return includes(doc.extends.slice(2));
  return [];
}

/** Resolve a `-p`/`--project` path (or default `tsconfig.json`) to a path relative to `server/`, or null if outside `server/`. */
function resolveServerTsconfig(rawProject: string | undefined, wd: string): string | null {
  const cleanedWd = posix.normalize(wd === '' ? '.' : wd);
  if (!rawProject) {
    return cleanedWd === 'server' ? 'tsconfig.json' : null;
  }
  const stripped = rawProject.replace(/^['"]|['"]$/g, '');
  const resolved = posix.normalize(posix.join(cleanedWd, stripped));
  if (!resolved.startsWith('server/')) return null;
  return resolved.slice('server/'.length);
}

/**
 * Effective `--max-old-space-size` across GitHub Actions env scopes (step -> job -> workflow).
 * In GitHub Actions, a narrower scope that sets `NODE_OPTIONS` completely replaces outer scopes
 * (even when set to `""` or another flag like `--enable-source-maps`).
 */
function heapOf(...envs: Array<Record<string, unknown> | undefined>): number {
  for (const env of envs) {
    if (!env || !Object.prototype.hasOwnProperty.call(env, 'NODE_OPTIONS')) continue;
    const raw = env.NODE_OPTIONS;
    if (raw === undefined || raw === null) return 0;
    const matches = [...String(raw).matchAll(/--max-old-space-size=(\d+)/g)];
    return matches.length > 0 ? Number(matches[matches.length - 1][1]) : 0;
  }
  return 0;
}

/** Scan one shell step for full server typechecks / builds across subshells and chained commands. */
function scanStep(
  scopePrefix: string,
  step: Step,
  outerEnvs: Array<Record<string, unknown> | undefined>,
  defaultWd = '.'
): Finding[] {
  if (typeof step.run !== 'string') return [];
  const results: Finding[] = [];
  let wd = step['working-directory'] ?? defaultWd;
  const effectiveHeap = () => heapOf(step.env, ...outerEnvs);
  const stepLabel = `${scopePrefix} "${step.name ?? '(unnamed)'}"`;

  for (const rawLine of step.run.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    let lineWd = wd;
    const subshellStack: string[] = [];
    const segments = trimmed.split(/\s*(?:&&|\|\||;|\|)\s*/);
    for (const rawSeg of segments) {
      let seg = rawSeg.trim();
      if (!seg) continue;
      while (seg.startsWith('(')) {
        subshellStack.push(lineWd);
        seg = seg.slice(1).trim();
      }
      let closeCount = 0;
      while (seg.endsWith(')')) {
        closeCount++;
        seg = seg.slice(0, -1).trim();
      }
      if (seg) {
        const cdMatch = /^(?:cd|pushd)\s+(['"]?)([^'"\s;&|)]+)\1(?:\s|$)/.exec(seg);
        if (cdMatch) {
          lineWd = posix.normalize(posix.join(lineWd, cdMatch[2]));
          if (subshellStack.length === 0) wd = lineWd;
        } else {
          const isRootServerBuild = SERVER_BUILD_WITH_DIR.test(seg);
          const isInServerBuild = lineWd === 'server' && SERVER_BUILD_IN_SERVER.test(seg);
          if (isRootServerBuild || isInServerBuild) {
            const afterDash = /\s--\s+(.*)$/.exec(seg)?.[1] ?? '';
            const rawProject = /(?:-p|--project)(?:\s+|=)(\S+)/.exec(afterDash)?.[1];
            const project = resolveServerTsconfig(rawProject, 'server');
            if (project && includes(project).includes('src/**/*')) {
              const suffix =
                project === 'tsconfig.json'
                  ? 'server npm run build'
                  : `server npm run build (${project})`;
              results.push({ where: `${stepLabel} (${suffix})`, heap: effectiveHeap() });
            }
          } else if (TSC_INVOCATION.test(seg)) {
            const rawProject = /(?:-p|--project)(?:\s+|=)(\S+)/.exec(seg)?.[1];
            const project = resolveServerTsconfig(rawProject, lineWd);
            if (project && includes(project).includes('src/**/*')) {
              results.push({ where: `${stepLabel} (${project})`, heap: effectiveHeap() });
            }
          }
        }
      }
      while (closeCount > 0 && subshellStack.length > 0) {
        lineWd = subshellStack.pop()!;
        closeCount--;
      }
    }
  }
  return results;
}

/** Recursively list all `.yml`/`.yaml` files under a directory. */
function walkYamlFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkYamlFiles(full));
    else if (/\.ya?ml$/.test(entry.name)) out.push(full);
  }
  return out.sort();
}

const found: Finding[] = [];
for (const f of readdirSync(WF)
  .filter((x) => /\.ya?ml$/.test(x))
  .sort()) {
  const doc = parse(readFileSync(join(WF, f), 'utf8')) as {
    env?: Record<string, unknown>;
    jobs?: Record<string, Job>;
  };
  for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
    const defaultWd = job.defaults?.run?.['working-directory'] ?? '.';
    for (const step of job.steps ?? []) {
      found.push(...scanStep(`${f} ${jobName}`, step, [job.env, doc.env], defaultWd));
    }
  }
}

for (const actionFile of walkYamlFiles(ACTIONS)) {
  const rel = relative(ROOT, actionFile);
  const doc = parse(readFileSync(actionFile, 'utf8')) as {
    env?: Record<string, unknown>;
    runs?: { using?: string; steps?: Step[] };
  };
  if (doc?.runs?.using !== 'composite') continue;
  for (const step of doc.runs.steps ?? []) {
    found.push(...scanStep(`${rel} composite`, step, [doc.env], '.'));
  }
}

describe('a full server typecheck gets the heap it needs', () => {
  it('enforces GitHub Actions NODE_OPTIONS replacement semantics (step env clobbers outer env)', () => {
    expect(heapOf({ NODE_OPTIONS: '' }, { NODE_OPTIONS: '--max-old-space-size=6144' })).toBe(0);
    expect(
      heapOf(
        { NODE_OPTIONS: '--enable-source-maps' },
        { NODE_OPTIONS: '--max-old-space-size=6144' }
      )
    ).toBe(0);
    expect(heapOf({ OTHER_VAR: '1' }, { NODE_OPTIONS: '--max-old-space-size=6144' })).toBe(6144);
    expect(
      heapOf(
        undefined,
        { NODE_OPTIONS: '--max-old-space-size=6144' },
        { NODE_OPTIONS: '--max-old-space-size=8192' }
      )
    ).toBe(6144);
    expect(heapOf({ NODE_OPTIONS: '--max-old-space-size=6144 --max-old-space-size=2048' })).toBe(
      2048
    );
  });

  it('catches subshell/chained cd server, composite actions, and all npm server build forms', () => {
    const outer = [{ NODE_OPTIONS: '--max-old-space-size=6144' }];
    // Subshell cd server does not leak to following lines, and catches clobbered NODE_OPTIONS.
    const subshell = scanStep(
      'synthetic.yml job',
      {
        name: 'subshell tsc',
        env: { NODE_OPTIONS: '--enable-source-maps' },
        run: '(cd server && npx tsc --noEmit)\ntsc --version',
      },
      outer
    );
    expect(subshell).toEqual([
      { where: 'synthetic.yml job "subshell tsc" (tsconfig.json)', heap: 0 },
    ]);

    // Chained `cmd && cd server && tsc`
    const chained = scanStep(
      'synthetic.yml job',
      { name: 'chained', run: 'echo prep && cd server && tsc --noEmit' },
      [{}]
    );
    expect(chained).toEqual([{ where: 'synthetic.yml job "chained" (tsconfig.json)', heap: 0 }]);

    // All root npm server build forms + `npm run build -- ...`
    for (const cmd of [
      'npm run --prefix server build',
      'npm -C server run build',
      'npm run -C server build',
      'npm run build -C server',
      'npm run --prefix=server build -- --noEmit',
    ]) {
      const hits = scanStep('synthetic.yml job', { name: cmd, run: cmd }, [{}]);
      expect(hits, cmd).toHaveLength(1);
      expect(hits[0].heap, cmd).toBe(0);
    }

    const inServerWithArgs = scanStep(
      '.github/actions/sample/action.yml composite',
      { name: 'build with args', 'working-directory': 'server', run: 'npm run build -- --noEmit' },
      [{}]
    );
    expect(inServerWithArgs).toEqual([
      {
        where:
          '.github/actions/sample/action.yml composite "build with args" (server npm run build)',
        heap: 0,
      },
    ]);
  });

  it('finds the full server typechecks it guards', () => {
    expect(found.map((x) => x.where).join('\n')).toContain('tsconfig.opponent-memory.json');
    expect(found.length).toBeGreaterThanOrEqual(2);
  });

  it('finds the server build the engine release prequalification runs from server/', () => {
    expect(found.map((x) => x.where).join('\n')).toContain(
      'engine-release-prequalification.yml qualify "Compile and test the exact server tree" (server npm run build)'
    );
  });

  it('finds the server build the native fixture smoke runs from the repo root', () => {
    expect(found.map((x) => x.where).join('\n')).toContain(
      'component-fixture-native-smoke.yml native-smoke "Compile the actual engine for isolated EV actors" (server npm run build)'
    );
  });

  it('finds full server typechecks run from the repo root via server/node_modules/.bin/tsc -p server/tsconfig.json', () => {
    const names = found.map((x) => x.where).join('\n');
    expect(names).toContain(
      'horse-replacement-boarding.yml qualification "(unnamed)" (tsconfig.json)'
    );
    expect(names).toContain(
      'horse-patterned-replacements.yml qualification "Compile the maintained onboarding and finite CLI" (tsconfig.json)'
    );
  });

  for (const { where, heap } of found) {
    it(`${where} runs with at least ${MIN_HEAP_MB} MB of heap`, () => {
      expect(heap, where).toBeGreaterThanOrEqual(MIN_HEAP_MB);
    });
  }
});
