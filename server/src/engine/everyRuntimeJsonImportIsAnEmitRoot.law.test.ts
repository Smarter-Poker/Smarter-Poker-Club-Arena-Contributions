/**
 * LAW: every JSON table the engine imports at runtime is a files root of server/tsconfig.emit.json
 * (2026-12-01, PLO-OWNER lead-12 worker HARDEN).
 *
 * WHY. The engine image is compiled with `tsc -p tsconfig.emit.json`, which sets noResolve: only the files it lists
 * are emitted, so an imported JSON that is not listed is missing from the build output and the engine fails when it
 * loads the module. On 2026-12-01 PR #12454 added HorseOmahaV38PeopleFoldTables.json, imported by
 * HorseOmahaV38PeopleFold.ts, without listing it. The lane precheck compiles tsconfig.emit.json with --noEmit, which
 * passes under noResolve, and vitest resolves the JSON from source, so every local check was green; hosted CI found it
 * (tests/operations/engine-build-resource-proof.test.py, test_no_resolve_emitter_selects_actual_imported_runtime_json)
 * after the push. This law is the same census in the server vitest suite, so it runs before a push.
 * Method: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "Process P2".
 *
 * WHAT. Same selection as the CI census: every non-test .ts file under server/src (test files, test-support files,
 * __tests__, src/testing/, src/engine/testing/, src/benchmark/fixtures/ and the sparring harness excluded), every
 * `from './x.json'` it holds; each must exist and be listed in tsconfig.emit.json "files".
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SERVER = resolve(__dirname, '..', '..');
const SRC = join(SERVER, 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** The CI census's exclusions (engine-build-resource-proof.test.py), by path relative to server/src. */
export function isRuntimeSource(relToSrc: string): boolean {
  const rel = relToSrc.replace(/\\/g, '/');
  const name = rel.split('/').pop()!;
  if (name.endsWith('.test.ts') || name.endsWith('.spec.ts')) return false;
  if (name.includes('.test-support.')) return false;
  if (rel.split('/').includes('__tests__')) return false;
  if (
    rel.startsWith('testing/') ||
    rel.startsWith('engine/testing/') ||
    rel.startsWith('benchmark/fixtures/')
  )
    return false;
  if (rel.startsWith('benchmark/Sparring') || rel === 'benchmark/sparringRun.ts') return false;
  return true;
}

/** The relative JSON imports of a source text. */
export function jsonImports(source: string): string[] {
  return [...source.matchAll(/\bfrom\s+['"]([^'"]+\.json)['"]/g)]
    .map((m) => m[1]!)
    .filter((s) => s.startsWith('.'));
}

/** The imported runtime JSON files (relative to server/) that `files` (tsconfig.emit.json roots) omits. */
export function missingEmitRoots(
  sources: readonly { file: string; text: string }[],
  files: readonly string[]
): string[] {
  const selected = new Set(files.map((f) => resolve(SERVER, f)));
  const missing = new Set<string>();
  for (const { file, text } of sources)
    for (const spec of jsonImports(text)) {
      const dep = resolve(dirname(file), spec);
      if (!selected.has(dep)) missing.add(relative(SERVER, dep));
    }
  return [...missing].sort();
}

describe('LAW: every runtime JSON import is a files root of tsconfig.emit.json', () => {
  const config = JSON.parse(readFileSync(join(SERVER, 'tsconfig.emit.json'), 'utf8')) as {
    compilerOptions: { noResolve?: boolean };
    files?: string[];
  };
  const sources = walk(SRC)
    .filter((f) => isRuntimeSource(relative(SRC, f)))
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }));

  it('the emitter is noResolve, so only its files roots are emitted', () => {
    expect(config.compilerOptions.noResolve).toBe(true);
  });

  it('the census is not empty, and every imported JSON exists', () => {
    const imports = sources.flatMap(({ file, text }) =>
      jsonImports(text).map((s) => resolve(dirname(file), s))
    );
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((p) => !existsSync(p)).map((p) => relative(SERVER, p))).toEqual([]);
  });

  it('every runtime JSON import is listed (PR #12454 omitted HorseOmahaV38PeopleFoldTables.json)', () => {
    expect(
      missingEmitRoots(sources, config.files ?? []),
      'add each to server/tsconfig.emit.json "files" (noResolve emits nothing it does not list)'
    ).toEqual([]);
  });

  it('the census catches an omitted table and ignores a test-only import', () => {
    const file = join(SRC, 'engine', 'HorseOmahaV38PeopleFold.ts');
    const text = "import TABLES from './HorseOmahaV38PeopleFoldTables.json' with { type: 'json' };";
    expect(missingEmitRoots([{ file, text }], [])).toEqual([
      'src/engine/HorseOmahaV38PeopleFoldTables.json',
    ]);
    expect(
      missingEmitRoots([{ file, text }], ['src/engine/HorseOmahaV38PeopleFoldTables.json'])
    ).toEqual([]);
    expect(isRuntimeSource('engine/HorseOmahaFlopRaisePriced.test-support.ts')).toBe(false);
    expect(isRuntimeSource('engine/anOmahaFlopRaiseIsPriced.law.test.ts')).toBe(false);
    expect(isRuntimeSource('engine/HorseOmahaV38PeopleFold.ts')).toBe(true);
  });
});
