/**
 * THE PORTRAIT'S 1px CHROME RIM - ONE DECLARATION, ONE PLACE.
 *
 * Owner-approved November 29, 2026 design (parity with World Hub PRs #3443,
 * #3466, #3467, #3472): the live profile photo sits inside one circular 1px
 * matching chrome rim (`border: 1px solid #c6cbd0`) declared in a single
 * `.profileAvatarSlot` rule, with explicit `aspect-ratio: 1` on both the slot
 * and photo so no media query, button touch-target height, or WebKit image
 * reset can distort or duplicate the frame.
 *
 * Supersedes the historical September/October 2026 `1px solid rgba(0, 0, 0, 0.94)`
 * black masking disc rule that applied to the retired baked-ornament header PNG.
 * Full law: tests/the-header-portrait-frame-is-a-hairline.law.test.ts.
 * Rendered browser proof: tests/e2e/header-portrait-frame.spec.ts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(
  join(process.cwd(), 'src/components/navigation/GlobalHeader.module.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');
const CHROME_RIM = /border:\s*1px\s+solid\s+#c6cbd0\s*;/i;

/** Every `.profileAvatarSlot { ... }` block in the file. */
function slotBlocks(): string[] {
  const out: string[] = [];
  const re = /\.profileAvatarSlot\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(CSS))) out.push(CSS.slice(m.index, CSS.indexOf('}', m.index)));
  return out;
}

describe('the portrait keeps its single 1px chrome rim', () => {
  it('the base rule carries the 1px chrome rim (#c6cbd0), not border: 0 or the retired black mask', () => {
    const base = slotBlocks()[0];
    expect(base, '.profileAvatarSlot must exist').toBeTruthy();
    expect(base).toMatch(CHROME_RIM);
    expect(base, 'border: 0 removes the approved 1px chrome rim').not.toMatch(/border:\s*0;/);
    expect(base, 'must not revert to the retired September black rim').not.toContain(
      'rgba(0, 0, 0, 0.94)'
    );
  });

  it('no other .profileAvatarSlot rule declares a border - one copy to regress', () => {
    const withBorder = slotBlocks().filter((b) => /(^|[\s;])border(-\w+)?\s*:/.test(b));
    expect(withBorder).toHaveLength(1);
    expect(withBorder[0]).toMatch(CHROME_RIM);
  });

  it('never draws a thicker frame than 1px', () => {
    for (const b of slotBlocks()) expect(b).not.toMatch(/border:\s*(?:[2-9]|\d{2,})(?:\.\d+)?px/);
  });

  it('stays an independent circle with square aspect-ratio: 1', () => {
    expect(slotBlocks()[0]).toMatch(/border-radius:\s*50%/);
    expect(slotBlocks()[0]).toMatch(/aspect-ratio:\s*1\s*;/);
    expect(slotBlocks()[0]).toMatch(/height:\s*auto\s*;/);
  });
});
