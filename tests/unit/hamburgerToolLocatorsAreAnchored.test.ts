/**
 * EVERY HAMBURGER TOOL IS CLICKED BY ITS OWN NAME, NEVER ITS PIN (2026-12-01)
 *
 * Every tool in the "Poker Arena" menu has a pin button beside it, named
 * "Pin <tool>". When #12404 moved Roster Export and Change History into the
 * menu, the production Players certification still clicked
 * `/Change History/i` and `/Roster Export/i`, which matched the tool AND its
 * pin: a strict-mode failure on every Post-Deploy E2E run since 2026-11-29.
 *
 * A spec that opens the menu therefore names a button by an anchored pattern
 * (`/^Tool(?:\s|$)/`, the convention of tests/e2e/routes/hamburger-menu.spec.ts)
 * or an exact string, so a pin can never match it.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
function specs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return specs(path);
    return /\.spec\.ts$/.test(name) ? [path] : [];
  });
}

describe('hamburger tool locators', () => {
  const menuSpecs = specs(join(ROOT, 'tests', 'e2e')).filter((path) =>
    readFileSync(path, 'utf8').includes("getByRole('dialog', { name: 'Poker Arena' })")
  );

  it('finds the specs that open the menu', () => {
    expect(menuSpecs.length).toBeGreaterThan(0);
  });

  it.each(menuSpecs.map((path) => [relative(ROOT, path), path]))(
    '%s names every regex-matched button from its start',
    (_name, path) => {
      const source = readFileSync(path, 'utf8');
      // The menu dialog, held in a variable or chained directly.
      const holders = [
        ...source.matchAll(
          /(?:const|let)\s+(\w+)\s*=\s*page\.getByRole\('dialog', \{ name: 'Poker Arena' \}\)/g
        ),
      ].map((match) => match[1]);
      const scopes = [
        "getByRole\\('dialog', \\{ name: 'Poker Arena' \\}\\)\\s*",
        ...holders.map((name) => `\\b${name}`),
      ];
      const loose = scopes.flatMap((scope) =>
        [
          ...source.matchAll(
            new RegExp(
              `${scope}\\.getByRole\\(\\s*'button',\\s*\\{\\s*name:\\s*\\/(?!\\^)[^/]+\\/[a-z]*`,
              'g'
            )
          ),
        ].map((match) => match[0])
      );
      expect(loose, 'anchor these with ^ so a "Pin <tool>" button cannot match').toEqual([]);
    }
  );
});
