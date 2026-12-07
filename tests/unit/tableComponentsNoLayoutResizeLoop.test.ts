/**
 * STATIC & RUNTIME LAW: NO DUPLICATE `.table-scaler` RESIZE OBSERVERS OR
 * UNGUARDED SYNCHRONOUS `useLayoutEffect` `setState` RESIZE LOOPS (React #185).
 *
 * Background (crash #3479, 2026-12-05):
 * TablePage owns the single authoritative `ResizeObserver` on `.table-scaler`
 * (`tableScalerRef`) and shares its measured `scalerSize` via
 * `TableScalerContext`. When table subcomponents attach duplicate
 * `ResizeObserver`s to `.table-scaler` (or `.table-scaler-container`) or call
 * unguarded synchronous `setState` inside measurement `useLayoutEffect`s,
 * viewport/layout transitions can cascade into React error #185 (maximum update
 * depth exceeded).
 *
 * This law test enforces two repo-wide invariants across `src/components/table/`:
 *   1. No component under `src/components/table/` may create a duplicate
 *      `.table-scaler` / `.table-scaler-container` `ResizeObserver` when
 *      `TablePage` provides `TableScalerContext`.
 *   2. Every `useLayoutEffect` under `src/components/table/` that measures
 *      layout/resize AND calls a React state setter (`setXxx(...)`) must:
 *        - coalesce `ResizeObserver` and `window` `resize` callbacks via
 *          `requestAnimationFrame` (with `cancelAnimationFrame` cleanup), and
 *        - guard state updates with an equality check so identical measurements
 *          never trigger a re-render.
 */
import React from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { TableScalerContext } from '../../src/components/table/tableScalerContext';
import { DealerButton } from '../../src/components/table/DealerButton';
import { EquityBadgeLayer } from '../../src/components/table/EquityBadgeLayer';

const ROOT = resolve(__dirname, '../..');
const TABLE_DIR = resolve(ROOT, 'src/components/table');

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === 'dist') continue;
      walkTsFiles(full, out);
    } else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

/** Extract balanced call arguments starting right after an opening `(`. */
function extractBalancedParens(code: string, openIndexAfterParen: number): string {
  let i = openIndexAfterParen;
  let depth = 1;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  while (i < code.length && depth > 0) {
    const ch = code[i];
    if (escaped) {
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (inDouble) {
      if (ch === '"') inDouble = false;
    } else if (inTemplate) {
      if (ch === '`') inTemplate = false;
    } else {
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === '`') inTemplate = true;
      else if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
    }
    i += 1;
  }
  return code.slice(openIndexAfterParen, Math.max(openIndexAfterParen, i - 1));
}

/** Extract the second argument (dependency array) of a `useLayoutEffect(fn, deps)` call. */
function extractSecondArg(args: string): string | null {
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = 0; i < args.length; i += 1) {
    const ch = args[i];
    if (escaped) {
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (inDouble) {
      if (ch === '"') inDouble = false;
    } else if (inTemplate) {
      if (ch === '`') inTemplate = false;
    } else {
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === '`') inTemplate = true;
      else if (ch === '(') depthParen += 1;
      else if (ch === ')') depthParen -= 1;
      else if (ch === '{') depthBrace += 1;
      else if (ch === '}') depthBrace -= 1;
      else if (ch === '[') depthBracket += 1;
      else if (ch === ']') depthBracket -= 1;
      else if (ch === ',' && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
        return args.slice(i + 1).trim();
      }
    }
  }
  return null;
}

/** Extract each `useLayoutEffect(...)` call body and dependency array using balanced parens. */
function extractUseLayoutEffects(
  code: string
): Array<{ index: number; body: string; deps: string | null }> {
  const results: Array<{ index: number; body: string; deps: string | null }> = [];
  const re = /\buseLayoutEffect\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(code)) !== null) {
    const args = extractBalancedParens(code, match.index + match[0].length);
    results.push({
      index: match.index,
      body: `${match[0]}${args})`,
      deps: extractSecondArg(args),
    });
  }
  return results;
}

const TABLE_FILES = walkTsFiles(TABLE_DIR);
const TABLE_CODE = new Map(
  TABLE_FILES.map((file) => [relative(ROOT, file), stripComments(readFileSync(file, 'utf8'))])
);

describe('table components: single .table-scaler ResizeObserver & no useLayoutEffect resize loops', () => {
  it('TablePage provides TableScalerContext from its single tableScalerRef ResizeObserver', () => {
    const page = stripComments(readFileSync(resolve(ROOT, 'src/pages/TablePage.tsx'), 'utf8'));
    expect(page).toContain('<TableScalerContext.Provider value={sharedScalerSize}>');
    // TablePage itself must have exactly one `new ResizeObserver(` (on tableScalerRef).
    const roCount = (page.match(/\bnew\s+ResizeObserver\s*\(/g) ?? []).length;
    expect(roCount).toBe(1);
  });

  it('no component in src/components/table/ directly queries and observes .table-scaler or .table-scaler-container', () => {
    const offenders: string[] = [];
    for (const [relPath, code] of TABLE_CODE) {
      if (!/\bnew\s+ResizeObserver\b/.test(code)) continue;
      if (
        /\.table-scaler-container/.test(code) ||
        /(?:querySelector|closest)\s*(?:<[^>]+>)?\s*\(\s*['"]\.table-scaler['"]\s*\)/.test(code)
      ) {
        offenders.push(relPath);
      }
    }
    expect(
      offenders,
      'Subcomponents must read scaler dimensions from TableScalerContext instead of observing .table-scaler / .table-scaler-container directly'
    ).toEqual([]);
  });

  it('scaler-dependent table subcomponents consume useTableScalerSize() and gate fallback ResizeObservers', () => {
    for (const relPath of [
      'src/components/table/DealerButton.tsx',
      'src/components/table/EquityBadgeLayer.tsx',
      'src/components/table/HeroVpipTracker.tsx',
    ]) {
      const code = TABLE_CODE.get(relPath);
      expect(code, `missing ${relPath}`).toBeDefined();
      expect(code).toContain('useTableScalerSize()');
      // Must gate the scaler/parent ResizeObserver behind context availability.
      expect(code).toMatch(/has(?:Provided|Shared)ScalerSize/);
    }
  });

  it('every measurement/resize useLayoutEffect with setState in src/components/table/ uses rAF coalescing and equality guards', () => {
    const violations: string[] = [];

    for (const [relPath, code] of TABLE_CODE) {
      const effects = extractUseLayoutEffects(code);
      for (const { body } of effects) {
        const hasResizeOrMeasure =
          /\bnew\s+ResizeObserver\b/.test(body) ||
          /window\.addEventListener\s*\(\s*['"]resize['"]/.test(body) ||
          /\bgetBoundingClientRect\s*\(/.test(body) ||
          /\boffset(?:Width|Height)\b/.test(body);
        if (!hasResizeOrMeasure) continue;

        // Only match bare React state setters (`setXxx(`), not DOM methods like `.setProperty(`.
        const setterMatches = Array.from(body.matchAll(/(?<!\.)\b(set[A-Z]\w*)\s*\(/g));
        if (setterMatches.length === 0) continue;

        const hasRO = /\bnew\s+ResizeObserver\b/.test(body);
        const hasWindowResize = /window\.addEventListener\s*\(\s*['"]resize['"]/.test(body);

        if (hasRO || hasWindowResize) {
          const hasRaf =
            /\brequestAnimationFrame\b/.test(body) && /\bcancelAnimationFrame\b/.test(body);
          if (!hasRaf) {
            violations.push(
              `${relPath}: resize/measurement useLayoutEffect calls ${setterMatches[0][1]} without requestAnimationFrame/cancelAnimationFrame coalescing`
            );
          }
        }

        // Check that object-producing or measurement setters are guarded by either
        // a functional updater (`(prev) => ...`) or a ref-based equality/one-shot guard.
        const hasRefGuard =
          /\.current\s*[!=]==/.test(body) ||
          /const\s+prev\s*=\s*\w+Ref\.current/.test(body) ||
          /if\s*\(\s*\w+\.current\s*\)/.test(body);
        for (const m of setterMatches) {
          const setterName = m[1];
          const argStart = (m.index ?? 0) + m[0].length;
          const argText = extractBalancedParens(body, argStart).trim();
          const isFunctionalUpdater = /^\(?\s*(?:prev|old|current|n)\b[\s\S]*?=>/.test(argText);
          const isStaticPrimitive = /^(?:true|false|null|'[^']*'|"[^"]*"|\d+)$/.test(argText);
          const isKnownPrimitiveHelper = /^seatCardSide\s*\(/.test(argText);
          if (
            !isFunctionalUpdater &&
            !isStaticPrimitive &&
            !isKnownPrimitiveHelper &&
            !hasRefGuard
          ) {
            violations.push(
              `${relPath}: measurement useLayoutEffect calls unguarded ${setterName}(${argText.split('\n')[0]})`
            );
          }
        }
      }
    }

    expect(
      violations,
      'Every measurement/resize useLayoutEffect that calls setState in src/components/table/ must coalesce via rAF and guard state updates against equal values'
    ).toEqual([]);
  });

  it('no useLayoutEffect creating a ResizeObserver or MutationObserver includes sharedScalerSize in its dependency array', () => {
    const offenders: string[] = [];
    for (const [relPath, code] of TABLE_CODE) {
      for (const { body, deps } of extractUseLayoutEffects(code)) {
        if (!/\bnew\s+(?:ResizeObserver|MutationObserver)\b/.test(body)) continue;
        if (deps && /\bsharedScalerSize\b/.test(deps)) {
          offenders.push(
            `${relPath}: observer useLayoutEffect depends on sharedScalerSize (${deps})`
          );
        }
      }
    }
    expect(
      offenders,
      'Split sharedScalerSize re-measurement into its own lightweight useLayoutEffect so ResizeObserver/MutationObserver instances are not torn down and re-attached on every resize frame'
    ).toEqual([]);
  });

  it('EquityBadgeLayer standalone fallback ResizeObserver coalesces via requestAnimationFrame with cancelAnimationFrame cleanup', () => {
    const code = TABLE_CODE.get('src/components/table/EquityBadgeLayer.tsx');
    expect(code).toBeDefined();
    const observerEffect = extractUseLayoutEffects(code!).find(({ body }) =>
      /\bnew\s+ResizeObserver\b/.test(body)
    );
    expect(
      observerEffect,
      'EquityBadgeLayer fallback ResizeObserver effect not found'
    ).toBeDefined();
    expect(observerEffect!.body).toContain('requestAnimationFrame');
    expect(observerEffect!.body).toContain('cancelAnimationFrame');
    expect(observerEffect!.body).not.toMatch(/new\s+ResizeObserver\s*\(\s*remeasure\s*\)/);
  });
});

describe('TableScalerContext runtime dedupe: zero duplicate .table-scaler ResizeObservers', () => {
  const observedElements: Element[] = [];
  const origRO = globalThis.ResizeObserver;

  beforeEach(() => {
    observedElements.length = 0;
    globalThis.ResizeObserver = class TrackingResizeObserver {
      observe(el: Element) {
        observedElements.push(el);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    cleanup();
    globalThis.ResizeObserver = origRO;
    vi.restoreAllMocks();
  });

  it('DealerButton skips ResizeObserver when TableScalerContext provides scalerSize (no explicit prop needed)', () => {
    const seats = [
      { x: 50, y: 100 },
      { x: 50, y: 10 },
    ];
    const { container } = render(
      React.createElement(
        TableScalerContext.Provider,
        { value: { w: 390, h: 644, railBets: true, portraitTags: true } },
        React.createElement(
          'div',
          { className: 'table-scaler' },
          React.createElement(DealerButton, {
            dealerVisualIndex: 0,
            seatPositions: seats,
            isVisible: true,
            playSounds: false,
          })
        )
      )
    );
    expect(container.querySelector('.dealer-button')).not.toBeNull();
    expect(observedElements).toHaveLength(0);
  });

  it('EquityBadgeLayer skips ResizeObserver on .table-scaler when TableScalerContext is provided', () => {
    const { container } = render(
      React.createElement(
        TableScalerContext.Provider,
        { value: { w: 390, h: 644 } },
        React.createElement(
          'div',
          { className: 'table-scaler' },
          React.createElement(EquityBadgeLayer, {
            badges: [{ seatNumber: 1, equity: 64.2, order: ['above'] }],
            boardCardCounts: [3],
          })
        )
      )
    );
    expect(container.querySelector('.equity-layer')).not.toBeNull();
    expect(observedElements).toHaveLength(0);
  });
});
