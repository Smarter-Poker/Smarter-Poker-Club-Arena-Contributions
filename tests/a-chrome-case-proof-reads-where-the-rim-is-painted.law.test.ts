/**
 * A CHROME-CASE PROOF READS WHERE THE RIM IS PAINTED (2026-12-04).
 *
 * Three post-deploy proofs had drifted from the #SmarterDesign pages they
 * certify, and each failed every run:
 *
 * - financial-admin-deep.spec.ts read the chrome-case rim from ::before.
 *   Both chrome cases now paint it on the case element itself, because iOS
 *   Safari dropped ::before frames. ::before is `content: none` and answered
 *   "none".
 * - production-table-management.spec.ts expected Table Config inside the
 *   painted spade frame. Since Dan's 2026-11-27 #SmarterDesign ruling, Table
 *   Config is its own arena chrome case.
 * - daily-challenges-accessibility-responsive.spec.ts measured every child of
 *   a mission frame. That counted the bevel and ornament spans the Arena
 *   rewards workspace hides with display: none, which report a zero rect at
 *   the viewport origin.
 *
 * Each pin below ties the proof to the page source it measures.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
const rule = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} rule`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
};

describe('a chrome-case proof reads where the rim is painted', () => {
  it('reads the rim from the case element, where both chrome cases paint it', () => {
    const spade = read('src/components/console/SpadeConsole.css');
    expect(rule(spade, '.sc.sc--sd.sc--sd')).toContain(
      "border-image-source: url('/assets/club-buttons/console/smarterdesign-v1/chrome-case.webp')"
    );
    expect(rule(spade, '.sc.sc--sd.sc--sd::before')).toContain('content: none');
    const arena = read('src/components/lobby/ArenaWorkspace.css');
    expect(arena).toMatch(
      /\.arena-workspace \.arena-case,[\s\S]*?border-image-source: url\('\.\/console-art\/chrome-case\.webp'\)/
    );
    const spec = read('tests/e2e/financial-admin-deep.spec.ts');
    expect(spec).toContain('getComputedStyle(element).borderImageSource');
    expect(spec).not.toMatch(/getComputedStyle\(element, '::before'\)\.borderImageSource/);
  });

  it('expects Table Config in its own chrome case, not the painted spade frame', () => {
    const page = read('src/pages/TableConfigPage.tsx');
    expect(page).toContain('className="arena-case arena-ops-case table-config-page__case"');
    expect(page).not.toMatch(/<SpadeConsole[^>]*family="spade"/);
    const spec = read('tests/e2e/production-table-management.spec.ts');
    expect(spec).not.toContain("'sc--family-spade'");
    expect(spec).toContain("'.arena-case.table-config-page__case'");
  });

  it('measures only mission-frame children that render a box, and names any escapee', () => {
    const css = read('src/pages/daily-challenges/rewards-workspace.module.css');
    expect(css).toMatch(/> \.bevelFrame,[\s\S]*?\.page \.cardOrnament \{\s*display: none;/);
    const spec = read('tests/e2e/daily-challenges-accessibility-responsive.spec.ts');
    expect(spec).toContain('child.getClientRects().length > 0');
    expect(spec).toContain('ornamentedFrameOffenders: [],');
    expect(spec).not.toContain('ornamentedFrameChildrenFit');
  });
});
