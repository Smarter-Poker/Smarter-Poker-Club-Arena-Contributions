/**
 * THE PRERENDERED LANDING WEARS THE SKIN THE APP WEARS (2026-11-28)
 *
 * App.tsx dresses every SpadeConsole in the #SmarterDesign skin through one
 * root ConsoleSkinProvider (#12299). The prerender entry renders the public
 * pages without App, so the landing's consoles were written into index.html in
 * the painted dress, and the page a signed-out visitor or a crawler read first
 * was not the page the bundle then drew. The prerender now provides the same
 * skin, and PokerArenaLandingPage itself now renders natively in the
 * #SmarterDesign arena workspace (arena-workspace, arena-workspace-mast, and
 * arena-case sections, Batch H1). This pins both the native workspace markup
 * on `/` and that entry-server.tsx continues providing the smarterdesign skin
 * so any prerendered console matches App.tsx.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderPublicPage } from '../src/prerender/entry-server';

describe('the prerendered landing', () => {
  it('renders natively in the #SmarterDesign arena workspace with zero painted consoles', () => {
    const { html } = renderPublicPage('/');
    expect(html).toContain('arena-workspace');
    expect(html).toContain('arena-workspace-mast');
    const cases = html.match(/class="[^"]*\barena-case\b[^"]*"/g) ?? [];
    expect(cases.length).toBeGreaterThanOrEqual(5);
    const consoles = html.match(/class="sc [^"]*"/g) ?? [];
    for (const console of consoles) expect(console).toContain('sc--sd');
    expect(html).not.toContain('data-console-skin="painted"');
  });

  it('still provides ConsoleSkinProvider value="smarterdesign" in entry-server.tsx', () => {
    const entry = readFileSync(resolve(__dirname, '../src/prerender/entry-server.tsx'), 'utf8');
    expect(entry).toContain('<ConsoleSkinProvider value="smarterdesign">');
  });
});
