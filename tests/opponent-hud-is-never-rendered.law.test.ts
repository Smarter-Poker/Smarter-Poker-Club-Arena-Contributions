import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import MiniHUD from '../src/components/table/MiniHUD';
/**
 * THE RETIRED OPPONENT HUD STAYS RETIRED (owner direction 2026-10-28, narrowed 2026-12-03).
 *
 * October 28, 2026: "REMOVE THE ENTIRE OPPONENT HUD EVERYWHERE". December 3, 2026 reverses that for ONE
 * kind of viewer, one the engine answered with HUD access, through a new surface (src/components/hud; its
 * own law is tests/the-opponent-hud-renders-only-for-an-entitled-viewer.law.test.tsx).
 *
 * Nothing that was removed in October comes back. The MiniHUD boundary still returns no DOM, the automatic
 * playing-style badges and their classifier stay out of every table and tournament presentation path, no
 * caller can hand a seat a statistics provider, and neither the keyboard nor the retired `showHUD` setting
 * can turn anything on. The new HUD is not built from any of them.
 */
const root = join(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const executable = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
function sources(path: string): string[] {
  return readdirSync(join(root, path), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(`${path}/${entry.name}`)
      : /\.(tsx?|css)$/.test(entry.name)
        ? [`${path}/${entry.name}`]
        : []
  );
}

describe('owner prohibition on the retired opponent HUD', () => {
  it('all table, tournament and HUD presentation paths have no MiniHUD, style badge or classifier', () => {
    for (const path of [
      ...sources('src/components/table'),
      ...sources('src/components/tournament'),
      ...sources('src/components/hud'),
      'src/pages/TablePage.tsx',
    ]) {
      if (path.endsWith('.css')) continue;
      const code = executable(read(path));
      expect(code, path).not.toMatch(
        /<MiniHUD\b|className=["'](?:mini-hud|seat__style-badge|ft-player__style)\b|playerStyleClassifier|hudStatsProvider\s*=/
      );
    }
  });
  it('the retired MiniHUD boundary returns no DOM even when asked to show populated statistics', () => {
    const stats = {
      handsPlayed: 500,
      vpipCount: 150,
      pfrCount: 90,
      threeBetCount: 20,
      cBetCount: 40,
      wtsdCount: 60,
      wonCount: 30,
      totalBuyIn: 100,
      totalCashOut: 120,
    };
    expect(MiniHUD({ stats, isVisible: true })).toBeNull();
    expect(MiniHUD({ stats, isVisible: true, compact: true })).toBeNull();
  });
  it('the new HUD is not built on the retired boundary or a style classification', () => {
    for (const path of [...sources('src/components/hud'), ...sources('src/services/playerHud')]) {
      expect(executable(read(path)), path).not.toMatch(
        /MiniHUD|playerStyleClassifier|style-badge|styleBadge/
      );
    }
  });
  it('the keyboard cannot toggle an opponent HUD', () => {
    expect(executable(read('src/hooks/useTableKeyboard.ts'))).not.toContain('onToggleStats');
    expect(executable(read('src/pages/TablePage.tsx'))).not.toMatch(
      /userSettings\.showHUD|onToggleStats/
    );
  });
});
