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
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const WF = join(ROOT, '.github', 'workflows');
const MIN_HEAP_MB = 6144;
/** The server's build script (a full `tsc` on server/tsconfig.json) run from the repo root. */
const SERVER_BUILD_FROM_ROOT =
  /(?:^|[\s;&|])npm\s+(?:run\s+build\s+--prefix[\s=]server|--prefix[\s=]server\s+run\s+build)(?:\s|$)/;
/** The same build script run from server/ itself, with no other project (`npm run build` on server/tsconfig.json). */
const SERVER_BUILD_IN_SERVER = /(?:^|&&|;)\s*npm\s+run\s+build(?:\s*(?:&&|;|$))/;
/** Any invocation of the TypeScript compiler (bare `tsc`, `npx tsc`, or `.../node_modules/.bin/tsc`). */
const TSC_INVOCATION = /(?:^|[\s;&|])(?:npx\s+|(?:\S*\/)?node_modules\/\.bin\/)?tsc(?:\s|$)/;

type Step = {
  name?: string;
  run?: unknown;
  env?: Record<string, string>;
  'working-directory'?: string;
};
type Job = {
  steps?: Step[];
  env?: Record<string, string>;
  defaults?: { run?: { 'working-directory'?: string } };
};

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

function heapOf(...envs: Array<Record<string, string> | undefined>): number {
  for (const env of envs) {
    const m = /--max-old-space-size=(\d+)/.exec(String(env?.NODE_OPTIONS ?? ''));
    if (m) return Number(m[1]);
  }
  return 0;
}

const found: Array<{ where: string; heap: number }> = [];
for (const f of readdirSync(WF).filter((x) => /\.ya?ml$/.test(x))) {
  const doc = parse(readFileSync(join(WF, f), 'utf8')) as {
    env?: Record<string, string>;
    jobs?: Record<string, Job>;
  };
  for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      if (typeof step.run !== 'string') continue;
      const baseWd = step['working-directory'] ?? job.defaults?.run?.['working-directory'] ?? '.';
      let wd = baseWd;
      for (const rawLine of step.run.split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const cdMatch = /^(?:cd|pushd)\s+(['"]?)([^'"\s;&|]+)\1(?:\s|$|;|&&)/.exec(line);
        let lineWd = wd;
        if (cdMatch) {
          const nextWd = posix.normalize(posix.join(wd, cdMatch[2]));
          if (/^(?:cd|pushd)\s+['"]?[^'"\s;&|]+['"]?\s*$/.test(line)) {
            wd = nextWd;
            continue;
          }
          lineWd = nextWd;
        }
        if (SERVER_BUILD_FROM_ROOT.test(line) && includes('tsconfig.json').includes('src/**/*')) {
          found.push({
            where: `${f} ${jobName} "${step.name ?? '(unnamed)'}" (server npm run build)`,
            heap: heapOf(step.env, job.env, doc.env),
          });
          continue;
        }
        if (
          lineWd === 'server' &&
          SERVER_BUILD_IN_SERVER.test(line) &&
          includes('tsconfig.json').includes('src/**/*')
        ) {
          found.push({
            where: `${f} ${jobName} "${step.name ?? '(unnamed)'}" (server npm run build)`,
            heap: heapOf(step.env, job.env, doc.env),
          });
          continue;
        }
        if (!TSC_INVOCATION.test(line)) continue;
        const rawProject = /(?:-p|--project)(?:\s+|=)(\S+)/.exec(line)?.[1];
        const project = resolveServerTsconfig(rawProject, lineWd);
        if (!project) continue;
        if (!includes(project).includes('src/**/*')) continue;
        found.push({
          where: `${f} ${jobName} "${step.name ?? '(unnamed)'}" (${project})`,
          heap: heapOf(step.env, job.env, doc.env),
        });
      }
    }
  }
}

describe('a full server typecheck gets the heap it needs', () => {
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
