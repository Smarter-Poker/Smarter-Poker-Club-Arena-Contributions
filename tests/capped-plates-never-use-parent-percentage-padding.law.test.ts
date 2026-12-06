/**
 * ===========================================================================
 *  LAW: CAPPED PAINTED PLATES NEVER USE PARENT-RELATIVE PERCENTAGE PADDING
 * ===========================================================================
 *
 * WHY THIS EXISTS (2026-12-06, .claude/skills/club-arena-console/SKILL.md 3.3b).
 *
 * In CSS, percentage values in `padding` resolve against the CONTAINING BLOCK'S
 * inline width, NEVER the element's own `width` or `max-width`. When a painted
 * button, banner or dock frame caps its own width (`max-width: 300px` or
 * `width: min(100%, 520px)`) and stretches a 100% x 100% / aspect-ratio plate,
 * writing `padding: 0 8%` or `padding: 9% 4.5%` scales the padding with the
 * VIEWPORT instead of the plate: on a 1440px desktop monitor, `padding: 0 8%`
 * on a 300px button becomes 115px per side (230px of padding inside a 300px
 * plate!), crushing the label into a 70px slit or overflowing the bevelled art.
 *
 * Seven separate components across Cashier, Wallet, Marketplace and Club Buttons
 * shipped this exact geometry bug. All seven now bind a CSS length variable to
 * the capped plate width (`--plate-w: min(300px, 100%)`) and compute padding via
 * `calc(var(--plate-w) * 0.08)`.
 *
 * This law scans every `.css` stylesheet under `src/` so the bug class can never
 * be reintroduced.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const SRC_DIR = join(ROOT, 'src');

function walkCssFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkCssFiles(full, out);
    else if (name.endsWith('.css')) out.push(full);
  }
  return out;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

interface RuleBlock {
  selector: string;
  declarations: string;
}

function extractLeafRules(css: string): RuleBlock[] {
  const clean = stripCssComments(css);
  const rules: RuleBlock[] = [];
  let i = 0;
  function parseScope() {
    while (i < clean.length) {
      while (i < clean.length && /\s/.test(clean[i])) i += 1;
      if (i >= clean.length || clean[i] === '}') {
        i += 1;
        return;
      }
      const open = clean.indexOf('{', i);
      if (open < 0) return;
      const header = clean.slice(i, open).trim();
      i = open + 1;
      if (
        header.startsWith('@media') ||
        header.startsWith('@supports') ||
        header.startsWith('@container')
      ) {
        parseScope();
      } else {
        let depth = 1;
        const bodyStart = i;
        while (i < clean.length && depth > 0) {
          if (clean[i] === '{') depth += 1;
          else if (clean[i] === '}') depth -= 1;
          i += 1;
        }
        const body = clean.slice(bodyStart, i - 1);
        if (!header.startsWith('@')) {
          rules.push({ selector: header.replace(/\s+/g, ' '), declarations: body });
        }
      }
    }
  }
  parseScope();
  return rules;
}

function hasCappedPixelOrRemWidth(decls: string): boolean {
  if (/\bmax-width\s*:\s*\d+(?:\.\d+)?(?:px|rem)\b/i.test(decls)) return true;
  if (/\bwidth\s*:\s*\d+(?:\.\d+)?(?:px|rem)\b/i.test(decls) && /\bmax-width\s*:/i.test(decls)) {
    return true;
  }
  if (
    /\bwidth\s*:\s*min\([^;]*\d+(?:\.\d+)?(?:px|rem)[^;]*\)/i.test(decls) &&
    !/^\s*--/m.test(decls.match(/\bwidth\s*:\s*min\([^;]*\)/i)?.[0] ?? '')
  ) {
    return true;
  }
  // Also catch width: var(--x) when --x: min(..., <px|rem>) is declared in the same block:
  if (
    /--[\w-]+\s*:\s*min\([^;]*\d+(?:\.\d+)?(?:px|rem)[^;]*\)/i.test(decls) &&
    /\bwidth\s*:\s*(?:var\(--[\w-]+\)|\d+(?:\.\d+)?(?:px|rem))/i.test(decls)
  ) {
    return true;
  }
  return false;
}

function isPaintedPlate(decls: string): boolean {
  return (
    /\baspect-ratio\s*:/i.test(decls) ||
    /\bbackground(?:-image|-size)?\s*:[^;]*100%\s+100%/i.test(decls) ||
    /\burl\(/i.test(decls)
  );
}

/**
 * True if any `padding*` property uses a bare `<number>%` outside `calc(...)`
 * (where `calc(var(--w) * 0.08)` uses a decimal multiplier, not `%`).
 */
function hasBarePercentagePadding(decls: string): boolean {
  const propRe = /(?:^|[;\s])padding(?:-(?:top|right|bottom|left|inline|block))?\s*:\s*([^;]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = propRe.exec(decls)) !== null) {
    const val = match[1];
    if (/(?:^|[\s(+-])\d+(?:\.\d+)?%/.test(val)) {
      return true;
    }
  }
  return false;
}

export function findCappedPlatePercentPaddingViolations(css: string, fileLabel: string): string[] {
  const violations: string[] = [];
  for (const rule of extractLeafRules(css)) {
    if (
      hasCappedPixelOrRemWidth(rule.declarations) &&
      isPaintedPlate(rule.declarations) &&
      hasBarePercentagePadding(rule.declarations)
    ) {
      violations.push(`${fileLabel} -> ${rule.selector}`);
    }
  }
  return violations;
}

describe('capped painted plates never use parent-relative percentage padding', () => {
  it('zero CSS rules across src/ combine a capped plate width with percentage padding', () => {
    const violations: string[] = [];
    for (const file of walkCssFiles(SRC_DIR)) {
      const rel = 'src' + file.slice(SRC_DIR.length).replace(/\\/g, '/');
      violations.push(...findCappedPlatePercentPaddingViolations(readFileSync(file, 'utf8'), rel));
    }
    expect(
      violations,
      'Percentage padding resolves against the parent container width, not the capped plate width. ' +
        'Bind a CSS variable (--plate-w: min(300px, 100%)) and use calc(var(--plate-w) * 0.08):\n' +
        violations.join('\n')
    ).toEqual([]);
  });

  it('detects both min() and width+max-width percentage-padding regressions and allows calc(var(--plate-w) * k)', () => {
    const badCss = `
      .badMin {
        width: min(100%, 520px);
        aspect-ratio: 4.06 / 1;
        padding: 9% 4.5% 8.5%;
      }
      .badMax {
        width: 300px;
        max-width: 100%;
        background: url('/plate.png') center / 100% 100% no-repeat;
        padding: 0 8%;
      }
      .goodCalc {
        --plate-w: min(300px, 100%);
        width: 300px;
        max-width: 100%;
        background: url('/plate.png') center / 100% 100% no-repeat;
        padding: 0 calc(var(--plate-w) * 0.08);
      }
    `;
    expect(findCappedPlatePercentPaddingViolations(badCss, 'test.css')).toEqual([
      'test.css -> .badMin',
      'test.css -> .badMax',
    ]);
  });
});
