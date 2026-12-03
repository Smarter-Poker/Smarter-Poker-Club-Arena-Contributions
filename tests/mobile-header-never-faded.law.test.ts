/**
 * LAW: THE MOBILE GLOBAL HEADER NEVER APPEARS FADED OR BLURRED ON iOS.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Incident (2026-11-28, Dan's iPhone screenshot of /hub/club-arena):
 *   The Club Arena mobile header appeared heavily dimmed/blurred across the
 *   upper portion of the bar.
 *
 * Root causes fixed at source:
 *   1. index.html declared apple-mobile-web-app-status-bar-style="black-translucent",
 *      which on iOS 26+ activates the system Liquid Glass progressive top blur
 *      (~38-40pt below the status bar) right across the global header artwork.
 *      Fixed to opaque "black".
 *   2. GlobalHeader previously rendered a `.frameFinish` overlay with
 *      `backdrop-filter: brightness(0.45)` + `clip-path: polygon(evenodd, ...)`.
 *      Removed permanently; the November 29 native leather-and-chrome `.frame`
 *      paints directly with zero dimming veil, zero `clip-path`, zero
 *      `backdrop-filter`, zero `mask-image`, and zero resting `opacity < 1`.
 *   3. GlobalHeader clears `isNavigatingAway` on `pageshow` so iOS Safari
 *      bfcache can never restore the header stuck at `opacity: 0.5`.
 *   4. src/styles/globals.css sets explicit opaque backgrounds on both `html`
 *      and `body`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = stripComments(css).match(new RegExp(`(?:^|[\\s}])${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `expected CSS rule for ${selector}`).not.toBeNull();
  return match![1];
}

describe('mobile global header is never faded or blurred on iOS', () => {
  it('index.html uses opaque black iOS status bar style (never black-translucent)', () => {
    const html = read('index.html');
    expect(html).toMatch(
      /<meta\s+name="apple-mobile-web-app-status-bar-style"\s+content="black"\s*\/>/
    );
    expect(html).not.toMatch(
      /apple-mobile-web-app-status-bar-style["']?\s+content=["']black-translucent["']/
    );
  });

  it('GlobalHeader never renders a .frameFinish dimming veil, clip-path, backdrop-filter, mask-image, or resting opacity < 1', () => {
    const tsx = read('src/components/navigation/GlobalHeader.tsx');
    expect(tsx).not.toContain('frameFinish');
    expect(tsx).not.toContain('outerFrameFinish');
    expect(tsx).toContain("addEventListener('pageshow'");

    const css = stripComments(read('src/components/navigation/GlobalHeader.module.css'));
    expect(css).not.toMatch(/(?:-webkit-)?backdrop-filter\s*:/i);
    expect(css).not.toMatch(/(?:-webkit-)?mask(?:-image)?\s*:/i);
    expect(css).not.toMatch(/clip-path\s*:/i);
    expect(css).not.toContain('.frameFinish');

    const headerRule = ruleBody(css, '.header');
    const frameRule = ruleBody(css, '.frame');
    for (const [name, body] of [
      ['.header', headerRule],
      ['.frame', frameRule],
    ]) {
      expect(body, `${name} must not apply CSS filter`).not.toMatch(/(?:^|;|\s)filter\s*:/i);
      expect(body, `${name} must not reduce opacity at rest`).not.toMatch(
        /opacity\s*:\s*0?\.[0-9]+/i
      );
    }
  });

  it('src/styles/globals.css sets explicit opaque backgrounds on both html and body', () => {
    const css = stripComments(read('src/styles/globals.css'));
    const htmlRule = ruleBody(css, 'html');
    const bodyRule = ruleBody(css, 'body');
    expect(htmlRule).toMatch(/background(?:-color)?\s*:\s*#[0-9a-f]{3,6}\s*;/i);
    expect(bodyRule).toMatch(
      /background(?:-color)?\s*:\s*(?:#[0-9a-f]{3,6}|var\(--near-black\))\s*;/i
    );
  });
});
