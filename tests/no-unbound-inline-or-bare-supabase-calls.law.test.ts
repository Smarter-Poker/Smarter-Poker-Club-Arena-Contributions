/**
 * ===========================================================================
 *  LAW: NO UNBOUND INLINE `.data` OR BARE `await supabase.(rpc|from)` CALLS
 * ===========================================================================
 *
 * WHY THIS EXISTS (2026-12-06).
 *
 * `tests/unit/discardedErrorReadRatchet.test.ts` catches `const { data } = await supabase...`,
 * but two sibling shapes bypassed its regex completely across `src/`:
 *   1. Inline property projection: `(await supabase.rpc(...)).data` (found in AgeGate.tsx),
 *      which silently evaluates to `undefined` on a PostgREST/RPC failure and discards `{ error }`.
 *   2. Bare statement: `await supabase.rpc(...);` or `await supabase.from(...).insert(...);`
 *      (found in TablePage.tsx, HorseBugReporter.ts, and SharedHandLinkService.ts), which
 *      discards the entire `{ error }` response object because PostgREST resolves rather
 *      than rejecting on database errors.
 *
 * Every occurrence across `src/` was repaired at its root cause, and this law holds
 * both shapes at ZERO across all TypeScript source files under `src/`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SRC_ROOT = join(ROOT, 'src');

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkTsFiles(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe('no unbound inline .data or bare await supabase.(rpc|from) calls in src/', () => {
  it('holds both discarded-error shapes at zero across every file in src/', () => {
    const inlineDataPattern = /\(\s*await\s+supabase\.(?:rpc|from)\b[\s\S]{0,200}?\)\.data\b/g;
    const bareAwaitPattern = /^\s*await\s+supabase\.(?:rpc|from)\b[^;\n]*;/gm;
    const offenders: string[] = [];

    for (const file of walkTsFiles(SRC_ROOT)) {
      const src = readFileSync(file, 'utf8');
      const rel = 'src' + file.slice(SRC_ROOT.length).replace(/\\/g, '/');
      const inlineHits = src.match(inlineDataPattern) ?? [];
      const bareHits = src.match(bareAwaitPattern) ?? [];
      if (inlineHits.length > 0 || bareHits.length > 0) {
        offenders.push(`${rel}: inline.data=${inlineHits.length} bare=${bareHits.length}`);
      }
    }

    expect(
      offenders,
      'PostgREST resolves with { error } instead of throwing. Bind { error } and handle/report it:\n' +
        offenders.join('\n')
    ).toEqual([]);
  });
});
