/**
 * A PATCHED FUNCTION DECLARES ITS POST-IMAGE (2026-12-08).
 *
 * The pre-image collision checker (scripts/ci/check-migration-preimage-
 * collisions.mjs) knows a function's installed md5 only from migrations that
 * declare their post-images. 20261208213000 pinned and patched nine functions
 * without declaring what it left behind, so the checker still believed an
 * October md5 for fn_diamond_game_state and refused the next correct pin.
 * From 20261209012000 on, every function a migration pins by pre-image md5
 * must also declare its post-image in the same file (a VALUES tuple, a DO
 * $post...$ assertion or a @live-proof md5), so the checker always reads what
 * is really installed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractMigrationMd5Pins } from '../scripts/ci/check-migration-preimage-collisions.mjs';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const FROM = '20261209012000';

describe('a migration that pins a function also declares what it leaves installed', () => {
  it(`every pinned function from ${FROM} on has a declared post-image`, () => {
    const missing: string[] = [];
    for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f >= FROM)) {
      const { preImages, postImages } = extractMigrationMd5Pins(
        readFileSync(join(MIGRATIONS, file), 'utf8')
      );
      const declared = new Set(postImages.map((p: { normalizedSig: string }) => p.normalizedSig));
      for (const pre of preImages as Array<{ normalizedSig: string }>)
        if (!declared.has(pre.normalizedSig)) missing.push(`${file}: ${pre.normalizedSig}`);
    }
    expect(missing, 'Declare the post-image md5 of every function you pin').toEqual([]);
  });

  it('the first migration under the rule declares all nine functions, including the seven 20261208213000 left undeclared', () => {
    const { postImages } = extractMigrationMd5Pins(
      readFileSync(
        join(MIGRATIONS, '20261209012000_diamond_game_books_count_what_the_wheel_funded.sql'),
        'utf8'
      )
    );
    expect(postImages).toHaveLength(9);
  });
});
