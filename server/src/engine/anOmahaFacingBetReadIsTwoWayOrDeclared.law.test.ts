/**
 * LAW: EVERY PER-OPPONENT READ IN THE OMAHA TURN/RIVER FACING-BET PRICE IS TWO-WAY OR DECLARES WHY NOT (PLO2SIDE15
 * lead-15 2026-12-06). A read gated to act only on a fold (`if (x && verdict && !verdict.call)`, `!verdict.call &&
 * x?.call`) or built only when it raises the share (`x.share > anchored.share`) must be named in
 * OMAHA_FACING_BET_ONE_WAY_READS with its reason, every entry must still name a gate, and the two-way price of the
 * bettor's own record (omahaFacingBetOwnRecordPricesBothWays) must be present. Mutation-checked below.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OMAHA_FACING_BET_ONE_WAY_READS } from './HorseOmahaOwnRecordBothWays.js';

const SRC = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');

function slice(src: string): string {
  const a = src.indexOf('function omahaFacingBetEvCount(');
  const b = src.indexOf('\nfunction omahaFacingBetEvOf(', a);
  return a >= 0 && b > a ? src.slice(a, b) : '';
}
export function oneWayViolations(
  src: string,
  register: Readonly<Record<string, string>>
): string[] {
  const s = slice(src);
  if (!s) return ['omahaFacingBetEvCount not found'];
  const gates = new Set<string>();
  for (const m of s.matchAll(/if \((\w+) && verdict && !verdict\.call\)/g)) gates.add(m[1]!);
  for (const m of s.matchAll(/!verdict\.call && (\w+)\?\.call/g)) gates.add(m[1]!);
  for (const m of s.matchAll(/if \((\w+) && \w+\.share > anchored\.share\)/g)) gates.add(m[1]!);
  const out: string[] = [];
  const declared = (g: string): boolean =>
    register[g] !== undefined ||
    // a read built under `if (withFreq ...)` is assigned to the declared variable on the next line
    Object.keys(register).some((k) => new RegExp(`if \\(${g} && [^\\n]*\\n\\s*${k} = `).test(s));
  for (const g of gates) if (!declared(g)) out.push(`undeclared one-way gate: ${g}`);
  for (const k of Object.keys(register))
    if (!gates.has(k) && !new RegExp(`\\b${k} = `).test(s)) out.push(`stale declaration: ${k}`);
  if (!s.includes('omahaOwnRecordBothWaysAnswer('))
    out.push('the two-way own-record price is missing');
  return out;
}

describe('LAW: every per-opponent read in the Omaha facing-bet price is two-way or declares why not', () => {
  it('the source holds no undeclared one-way read', () => {
    expect(oneWayViolations(SRC, OMAHA_FACING_BET_ONE_WAY_READS)).toEqual([]);
  });
  it('mutation: a new fold-only gate fails the law', () => {
    const m = SRC.replace(
      'peopleFieldPriced = verdict !== null',
      'if (newRead && verdict && !verdict.call) verdict = null;\n    peopleFieldPriced = verdict !== null'
    );
    expect(oneWayViolations(m, OMAHA_FACING_BET_ONE_WAY_READS)).toContain(
      'undeclared one-way gate: newRead'
    );
  });
  it('mutation: dropping a declaration fails the law', () => {
    const { riverFreqRead: _drop, ...rest } = OMAHA_FACING_BET_ONE_WAY_READS;
    expect(oneWayViolations(SRC, rest).length).toBeGreaterThan(0);
  });
  it('mutation: removing the two-way price fails the law', () => {
    const m = SRC.replaceAll('omahaOwnRecordBothWaysAnswer(', 'omahaOwnRecordBothWaysAnswerGone(');
    expect(oneWayViolations(m, OMAHA_FACING_BET_ONE_WAY_READS)).toContain(
      'the two-way own-record price is missing'
    );
  });
});
