/**
 * LAW: repository code imports only from inside its own checkout (2026-12-01, PLO-OWNER lead-12 worker HARDEN).
 *
 * WHY. A Horse replay script imported the engine from another lane's checkout by an absolute path (lead-10/11, Nov
 * 28-29). It ran without an error, re-decided with code that was not the code under test, and its audited rows read
 * 0 fixed / 0 newly wrong: the grade measured another tree. A grade or replay is evidence only when it runs the
 * checkout it is committed in. Root causes and the method: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "Process P5".
 *
 * WHAT. Every tracked script and source file under server/src, server/scripts and scripts/ names its imports by a
 * package name or by a relative path that stays inside the repository; never an absolute path, a file: URL, or a
 * relative path that climbs out of the checkout, and never a path built from a variable (the lane replay named its
 * engine checkout in an environment variable: `import(`${WT}/...`)`). One root is allowed: `/app/dist/` (and `file:///app/dist/`), the
 * engine image's own install path, read by the operations scripts that run inside the deployed engine container
 * against the build they ship with. A static import counts when it starts a line (an import written inside a string,
 * such as an HTML page a browser probe serves or a fixture source text, is not this file's import).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SCOPES = ['server/src', 'server/scripts', 'scripts'];
const CODE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
/** Grade, replay, audit and league tooling: a path built from a variable is refused there (a build harness such as
 *  scripts/dev/two-engine-ownership may load a named build on purpose). */
const GRADING = /(?:horse|replay|grade|league|audit)[^/]*$/i;

/** Every import specifier of a source text: static import/export from, dynamic import(), require(). */
export function importSpecifiers(source: string): string[] {
  const out: string[] = [];
  const patterns = [
    /^\s*(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/gm,
    /^\s*import\s*['"]([^'"]+)['"]/gm,
    /\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
    /\brequire\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g,
  ];
  for (const re of patterns) for (const m of source.matchAll(re)) out.push(m[1]!);
  return out;
}

/** Why a specifier imported by `file` (repository-relative) leaves the repository, or null when it does not. */
export function escapes(file: string, spec: string, root = ROOT): string | null {
  if (/^(?:file:\/\/)?\/app\/dist\//.test(spec)) return null; // the engine image's own install path
  if (/^\$\{/.test(spec) && GRADING.test(file))
    return 'path from a variable (another checkout can be named at run time)';
  if (/^file:/i.test(spec)) return 'file: URL';
  if (spec.startsWith('/') || /^[A-Za-z]:[\\/]/.test(spec)) return 'absolute path';
  if (spec.startsWith('.')) {
    const target = resolve(root, dirname(file), spec);
    const rel = relative(root, target);
    if (rel === '..' || rel.startsWith(`..${sep}`)) return 'relative path outside the checkout';
  }
  return null;
}

function trackedCode(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--', ...SCOPES], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
    .split('\0')
    .filter((f) => CODE.test(f) && !f.includes('/node_modules/'));
}

describe('LAW: repository code imports only from inside its own checkout', () => {
  it('finds the import that graded another lane (absolute path), and accepts in-repo, package and engine-image imports', () => {
    const replay = [
      "import { HorseLogic } from '/Volumes/SmarterWork/agent-work/shared-capacity/x/wt-l10-plx/server/src/engine/HorseLogic.ts';",
      "const m = await import('/opt/another-checkout/server/src/engine/HorseMind.ts');",
      "import { a } from '../../../../../outside/thing.mjs';",
      "import { b } from 'file:///tmp/other.mjs';",
      "import { c } from './HorseLogic.js';",
      "import { d } from '../../../../scripts/ci/horse-tournament-predicate-proof.mjs';",
      "import { e } from 'vitest';",
      "const s = await import('/app/dist/services/horseDecisionJournal/store.js');",
      'const CR = await import(`${WT}/server/src/engine/HorseComplaintReplay.ts`);',
      'const html = \'<script type="module">import * as x from "/bundle.js";</script>\';',
    ].join('\n');
    const file = 'server/src/testing/horseRegression/replay.test.ts';
    const found = importSpecifiers(replay).map((s) => [s, escapes(file, s)]);
    expect(found).toEqual([
      [
        '/Volumes/SmarterWork/agent-work/shared-capacity/x/wt-l10-plx/server/src/engine/HorseLogic.ts',
        'absolute path',
      ],
      ['../../../../../outside/thing.mjs', 'relative path outside the checkout'],
      ['file:///tmp/other.mjs', 'file: URL'],
      ['./HorseLogic.js', null],
      ['../../../../scripts/ci/horse-tournament-predicate-proof.mjs', null],
      ['vitest', null],
      ['/opt/another-checkout/server/src/engine/HorseMind.ts', 'absolute path'],
      ['/app/dist/services/horseDecisionJournal/store.js', null],
      [
        '${WT}/server/src/engine/HorseComplaintReplay.ts',
        'path from a variable (another checkout can be named at run time)',
      ],
    ]);
  });

  it('no tracked file under server/src, server/scripts or scripts/ imports from outside the checkout', () => {
    const bad: string[] = [];
    for (const f of trackedCode()) {
      let text: string;
      try {
        text = readFileSync(join(ROOT, f), 'utf8');
      } catch {
        continue; // listed by git but absent in this checkout (sparse or deleted in the work tree)
      }
      for (const s of importSpecifiers(text)) {
        const why = escapes(f, s);
        if (why) bad.push(`${f}: ${s} (${why})`);
      }
    }
    expect(bad).toEqual([]);
  }, 300_000);
});
