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
 *
 * 2026-12-02 (Wave G): closed inline shell `NODE_OPTIONS=""` / `unset NODE_OPTIONS` / `export NODE_OPTIONS=`
 * overrides inside `step.run`, matched `npm exec tsc` / `timeout <n> npx tsc` / `node .../tsc` / `env ... tsc`,
 * and handled server tsconfigs omitting `include` (TypeScript defaults to `**\/\*`) or `extends` without `./`.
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
/** Any invocation of the TypeScript compiler (`tsc`, `npx tsc`, `npm exec tsc`, `node .../tsc`, `.../node_modules/.bin/tsc`). */
const TSC_INVOCATION =
  /^(?:npx\s+(?:--\s+)?|npm\s+exec\s+(?:--\s+)?|node\s+(?:--\S+\s+)*(?:\S*\/)?tsc(?:\.js)?(?=\s|$)|(?:\S*\/)?node_modules\/\.bin\/)?(?:tsc(?:\s|$)|(?<=tsc(?:\.js)?)(?:\s|$))/;
/** Matches `node [flags] .../tsc[.js]` explicitly alongside bare/npx/npm-exec/bin `tsc`. */
function isTscInvocation(cmd: string): boolean {
  if (
    /^(?:npx\s+(?:--yes\s+|-y\s+)?(?:--\s+)?|npm\s+exec\s+(?:--yes\s+|-y\s+)?(?:--\s+)?|(?:\S*\/)?node_modules\/\.bin\/)?tsc(?:\s|$)/.test(
      cmd
    )
  ) {
    return true;
  }
  if (
    /^node\s+(?:-[A-Za-z0-9_-]+(?:=\S+)?\s+)*(['"]?)(?:\S*\/)?(?:typescript\/bin\/)?tsc(?:\.js)?\1(?:\s|$)/.test(
      cmd
    )
  ) {
    return true;
  }
  return TSC_INVOCATION.test(cmd);
}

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

/** Whether a tsconfig's resolved include patterns cover all of `server/src`. */
function coversAllServerSrc(patterns: string[]): boolean {
  return patterns.some((p) => p === 'src/**/*' || p === '**/*' || p === '**' || p === './src/**/*');
}

/**
 * The include list of a server tsconfig, following `extends` within server/ (with or without `./`).
 * When a tsconfig (and its base chain) omits both `include` and `files`, TypeScript defaults to `['**\/\*']`.
 */
function includes(
  tsconfig: string,
  reader: (relPath: string) => string = (relPath) =>
    readFileSync(join(ROOT, 'server', relPath), 'utf8'),
  exists: (relPath: string) => boolean = (relPath) => existsSync(join(ROOT, 'server', relPath)),
  visited = new Set<string>()
): string[] {
  const normalized = posix.normalize(tsconfig);
  if (visited.has(normalized)) return [];
  visited.add(normalized);
  const doc = JSON.parse(reader(normalized)) as {
    include?: string[];
    files?: string[];
    extends?: string;
  };
  if (doc.include) return doc.include;
  if (doc.extends) {
    const baseDir = posix.dirname(normalized);
    const rawExt = doc.extends.replace(/^['"]|['"]$/g, '');
    const candidate = posix.normalize(posix.join(baseDir, rawExt));
    const resolved = exists(candidate)
      ? candidate
      : !candidate.endsWith('.json') && exists(`${candidate}.json`)
        ? `${candidate}.json`
        : null;
    if (resolved && !resolved.startsWith('..')) {
      return includes(resolved, reader, exists, visited);
    }
  }
  if (doc.files) return doc.files;
  return ['**/*'];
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

/** Parse `--max-old-space-size=<N>` from a single NODE_OPTIONS string (last wins, matching Node). */
function parseHeapValue(raw: unknown): number {
  if (raw === undefined || raw === null) return 0;
  const matches = [...String(raw).matchAll(/--max-old-space-size=(\d+)/g)];
  return matches.length > 0 ? Number(matches[matches.length - 1][1]) : 0;
}

/**
 * Effective `--max-old-space-size` across GitHub Actions env scopes (step -> job -> workflow).
 * In GitHub Actions, a narrower scope that sets `NODE_OPTIONS` completely replaces outer scopes
 * (even when set to `""` or another flag like `--enable-source-maps`).
 */
function heapOf(...envs: Array<Record<string, unknown> | undefined>): number {
  for (const env of envs) {
    if (!env || !Object.prototype.hasOwnProperty.call(env, 'NODE_OPTIONS')) continue;
    return parseHeapValue(env.NODE_OPTIONS);
  }
  return 0;
}

/** Unquote a simple single- or double-quoted shell token. */
function unquoteShell(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

/**
 * Strip leading shell wrappers (`VAR=val`, `env ...`, `timeout <dur> ...`) from a command segment,
 * returning the underlying command plus any per-command inline `NODE_OPTIONS` override (string or
 * `null` for `env -u NODE_OPTIONS`, or `undefined` when inherited).
 */
function unwrapCommandPrefixes(rawSeg: string): {
  cmd: string;
  inlineNodeOptions: string | null | undefined;
} {
  let cmd = rawSeg.trim();
  let inlineNodeOptions: string | null | undefined = undefined;
  let progressed = true;
  while (progressed) {
    progressed = false;
    // Leading VAR=value assignment (supports quoted values with spaces, e.g. NODE_OPTIONS="--foo --bar")
    const assignMatch =
      /^([A-Za-z_][A-Za-z0-9_]*)=("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S*)(?:\s+(.*))?$/.exec(cmd);
    if (assignMatch && assignMatch[3] !== undefined) {
      if (assignMatch[1] === 'NODE_OPTIONS') {
        inlineNodeOptions = unquoteShell(assignMatch[2]);
      }
      cmd = assignMatch[3].trim();
      progressed = true;
      continue;
    }
    // `env [-i] [-u VAR]... [VAR=val]... <cmd>`
    const envMatch = /^env\s+(.+)$/.exec(cmd);
    if (envMatch) {
      let rest = envMatch[1].trim();
      let consumed = false;
      while (rest) {
        const unsetOpt = /^(?:-u\s+|--unset=?)([A-Za-z_][A-Za-z0-9_]*)(?:\s+(.*))?$/.exec(rest);
        if (unsetOpt) {
          if (unsetOpt[1] === 'NODE_OPTIONS') inlineNodeOptions = null;
          rest = (unsetOpt[2] ?? '').trim();
          consumed = true;
          continue;
        }
        const clearOpt = /^(?:-i|--ignore-environment)(?:\s+(.*))?$/.exec(rest);
        if (clearOpt) {
          inlineNodeOptions = null;
          rest = (clearOpt[1] ?? '').trim();
          consumed = true;
          continue;
        }
        const envAssign =
          /^([A-Za-z_][A-Za-z0-9_]*)=("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S*)(?:\s+(.*))?$/.exec(
            rest
          );
        if (envAssign) {
          if (envAssign[1] === 'NODE_OPTIONS') inlineNodeOptions = unquoteShell(envAssign[2]);
          rest = (envAssign[3] ?? '').trim();
          consumed = true;
          continue;
        }
        if (/^--\s+/.test(rest)) {
          rest = rest.replace(/^--\s+/, '').trim();
          consumed = true;
        }
        break;
      }
      if (consumed && rest) {
        cmd = rest;
        progressed = true;
        continue;
      }
    }
    // `timeout [flags] <duration> <cmd>`
    const timeoutMatch =
      /^timeout\s+(?:(?:--preserve-status|--foreground|--verbose|-v)\s+|(?:--kill-after|--signal|-k|-s)(?:\s+\S+|=\S+)\s+)*\d+(?:\.\d+)?[smhd]?\s+(.+)$/.exec(
        cmd
      );
    if (timeoutMatch) {
      cmd = timeoutMatch[1].trim();
      progressed = true;
      continue;
    }
  }
  return { cmd, inlineNodeOptions };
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
  // Persistent shell-level NODE_OPTIONS state across lines:
  // undefined = inherit YAML env, null = unset NODE_OPTIONS, string = export/assign NODE_OPTIONS=...
  let shellNodeOptions: string | null | undefined = undefined;
  const yamlHeap = heapOf(step.env, ...outerEnvs);
  const resolveHeap = (
    activeShellNodeOptions: string | null | undefined,
    inlineNodeOptions: string | null | undefined
  ) => {
    if (inlineNodeOptions !== undefined) {
      return inlineNodeOptions === null ? 0 : parseHeapValue(inlineNodeOptions);
    }
    if (activeShellNodeOptions !== undefined) {
      return activeShellNodeOptions === null ? 0 : parseHeapValue(activeShellNodeOptions);
    }
    return yamlHeap;
  };
  const stepLabel = `${scopePrefix} "${step.name ?? '(unnamed)'}"`;

  for (const rawLine of step.run.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    let lineWd = wd;
    let lineNodeOptions = shellNodeOptions;
    const subshellStack: Array<{ wd: string; nodeOptions: string | null | undefined }> = [];
    const segments = trimmed.split(/\s*(?:&&|\|\||;|\|)\s*/);
    for (const rawSeg of segments) {
      let seg = rawSeg.trim();
      if (!seg) continue;
      while (seg.startsWith('(')) {
        subshellStack.push({ wd: lineWd, nodeOptions: lineNodeOptions });
        seg = seg.slice(1).trim();
      }
      let closeCount = 0;
      while (seg.endsWith(')')) {
        closeCount++;
        seg = seg.slice(0, -1).trim();
      }
      if (seg) {
        const unsetMatch = /^unset\s+(?:-v\s+)?(.+)$/.exec(seg);
        const exportMatch =
          /^export\s+NODE_OPTIONS=("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S*)$/.exec(seg);
        const standaloneAssignMatch =
          /^NODE_OPTIONS=("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\S*)$/.exec(seg);
        const cdMatch = /^(?:cd|pushd)\s+(['"]?)([^'"\s;&|)]+)\1(?:\s|$)/.exec(seg);
        if (unsetMatch && /\bNODE_OPTIONS\b/.test(unsetMatch[1])) {
          lineNodeOptions = null;
          if (subshellStack.length === 0) shellNodeOptions = lineNodeOptions;
        } else if (exportMatch) {
          lineNodeOptions = unquoteShell(exportMatch[1]);
          if (subshellStack.length === 0) shellNodeOptions = lineNodeOptions;
        } else if (standaloneAssignMatch) {
          lineNodeOptions = unquoteShell(standaloneAssignMatch[1]);
          if (subshellStack.length === 0) shellNodeOptions = lineNodeOptions;
        } else if (cdMatch) {
          lineWd = posix.normalize(posix.join(lineWd, cdMatch[2]));
          if (subshellStack.length === 0) wd = lineWd;
        } else {
          const { cmd, inlineNodeOptions } = unwrapCommandPrefixes(seg);
          const heap = resolveHeap(lineNodeOptions, inlineNodeOptions);
          const isRootServerBuild = SERVER_BUILD_WITH_DIR.test(cmd);
          const isInServerBuild = lineWd === 'server' && SERVER_BUILD_IN_SERVER.test(cmd);
          if (isRootServerBuild || isInServerBuild) {
            const afterDash = /\s--\s+(.*)$/.exec(cmd)?.[1] ?? '';
            const rawProject = /(?:-p|--project)(?:\s+|=)(\S+)/.exec(afterDash)?.[1];
            const project = resolveServerTsconfig(rawProject, 'server');
            if (project && coversAllServerSrc(includes(project))) {
              const suffix =
                project === 'tsconfig.json'
                  ? 'server npm run build'
                  : `server npm run build (${project})`;
              results.push({ where: `${stepLabel} (${suffix})`, heap });
            }
          } else if (isTscInvocation(cmd)) {
            const rawProject = /(?:-p|--project)(?:\s+|=)(\S+)/.exec(cmd)?.[1];
            const project = resolveServerTsconfig(rawProject, lineWd);
            if (project && coversAllServerSrc(includes(project))) {
              results.push({ where: `${stepLabel} (${project})`, heap });
            }
          }
        }
      }
      while (closeCount > 0 && subshellStack.length > 0) {
        const saved = subshellStack.pop()!;
        lineWd = saved.wd;
        lineNodeOptions = saved.nodeOptions;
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

  it('catches inline shell NODE_OPTIONS overrides, wrapper forms (npm exec, timeout, node .../tsc), and implicit tsconfig include', () => {
    const outer = [{ NODE_OPTIONS: '--max-old-space-size=6144' }];
    // Inline prefix `NODE_OPTIONS=""` overrides outer env for that command only
    const inlineBlank = scanStep(
      'synthetic.yml job',
      {
        name: 'inline blank',
        'working-directory': 'server',
        run: 'NODE_OPTIONS="" npx tsc --noEmit\nnpx tsc --noEmit',
      },
      outer
    );
    expect(inlineBlank).toEqual([
      { where: 'synthetic.yml job "inline blank" (tsconfig.json)', heap: 0 },
      { where: 'synthetic.yml job "inline blank" (tsconfig.json)', heap: 6144 },
    ]);

    // `unset NODE_OPTIONS` clears heap for subsequent commands
    const unsetCmd = scanStep(
      'synthetic.yml job',
      {
        name: 'unset',
        'working-directory': 'server',
        run: 'unset NODE_OPTIONS\nnpm run build',
      },
      outer
    );
    expect(unsetCmd).toEqual([
      { where: 'synthetic.yml job "unset" (server npm run build)', heap: 0 },
    ]);

    // `export NODE_OPTIONS=` overrides heap for subsequent commands (and subshell export stays local)
    const exportCmd = scanStep(
      'synthetic.yml job',
      {
        name: 'export override',
        'working-directory': 'server',
        run: '(export NODE_OPTIONS="--enable-source-maps" && npx tsc --noEmit)\nexport NODE_OPTIONS="--max-old-space-size=2048"\nnpx tsc --noEmit',
      },
      outer
    );
    expect(exportCmd).toEqual([
      { where: 'synthetic.yml job "export override" (tsconfig.json)', heap: 0 },
      { where: 'synthetic.yml job "export override" (tsconfig.json)', heap: 2048 },
    ]);

    // Wrapper forms: `npm exec tsc`, `timeout <n> npx tsc`, `node .../tsc`, `env -u NODE_OPTIONS tsc`
    for (const cmd of [
      'npm exec tsc -- --noEmit',
      'npm exec -- tsc --noEmit',
      'timeout 300 npx tsc --noEmit',
      'timeout -k 10 300s npx tsc --noEmit',
      'node node_modules/typescript/bin/tsc --noEmit',
      'env -u NODE_OPTIONS npx tsc --noEmit',
    ]) {
      const hits = scanStep(
        'synthetic.yml job',
        { name: cmd, 'working-directory': 'server', run: cmd },
        cmd.includes('env -u') ? outer : [{}]
      );
      expect(hits, cmd).toHaveLength(1);
      expect(hits[0].heap, cmd).toBe(0);
    }

    // Server tsconfigs omitting `include` default to `**/*`, and `extends` without `./` resolves
    const syntheticConfigs: Record<string, string> = {
      'tsconfig.no-include.json': JSON.stringify({ compilerOptions: { noEmit: true } }),
      'tsconfig.base.json': JSON.stringify({ include: ['src/**/*'] }),
      'tsconfig.child.json': JSON.stringify({ extends: 'tsconfig.base.json' }),
      'tsconfig.files-only.json': JSON.stringify({ files: ['src/index.ts'] }),
    };
    const readMem = (p: string) => syntheticConfigs[p];
    const hasMem = (p: string) => Object.prototype.hasOwnProperty.call(syntheticConfigs, p);
    expect(coversAllServerSrc(includes('tsconfig.no-include.json', readMem, hasMem))).toBe(true);
    expect(coversAllServerSrc(includes('tsconfig.child.json', readMem, hasMem))).toBe(true);
    expect(coversAllServerSrc(includes('tsconfig.files-only.json', readMem, hasMem))).toBe(false);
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
