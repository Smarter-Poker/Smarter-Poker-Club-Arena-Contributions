/**
 * LAW: no new unpriced bet or raise roll enters the Horse decision unseen (2026-12-01, PLO-OWNER lead-12 worker
 * HARDEN; owner order Nov 29: "in qualified spots a bluff is never random"; record:
 * docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "Rolled bluff sites").
 *
 * WHY. The priced bluff rules only turn a final check into a bet; bets drawn by a random roll upstream never met a
 * price (river table bets 1,082 a day live on 2026-11-29). The rolls were found by audits (lead-11 BLUFF, lead-12
 * RANDOM: R1-R8), never by the build: a new `fastRandom() < p` that selects a bet could be added in any change.
 *
 * WHAT. Every random draw in HorseLogic.ts and HorseOmaha*.ts that SELECTS an action (fastRandom(), Math.random() or
 * the hashed persona dial v86Hash01(...) compared with `<`, or a raw roll handed to a bluff table) is listed in
 * HorseRandomDrawSites.census.json with its class. A draw that only sizes (`x + fastRandom() * k`) is not a selection.
 *   - A selecting draw that is not in the census fails: classify it (a bet/raise roll in the Omaha postflop path must
 *     name a site of OMAHA_BLUFF_ROLL_SITES, whose yield it calls, or be declared with its reason).
 *   - A census entry that is no longer in the code fails: remove it in the same change.
 *   - Every bluff-roll site entry names a site of the table and that site's yield call exists in HorseLogic.ts.
 * The key is the enclosing function, the nearest preceding const/let name and the code text (with its continuation
 * line), so moving code does not break it and changing a roll does.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OMAHA_BLUFF_ROLL_SITES } from './HorseOmahaBluffRollIsPriced.js';

const DIR = __dirname;
const SEL =
  /(fastRandom\(\)|Math\.random\(\)|v86Hash01\((?:[^()]|\([^()]*\))*\))\s*<|(?:=|:)\s*(?:fastRandom|Math\.random)\(\)\s*[,;]/;
const DRAW = /fastRandom\(\)|Math\.random\(\)|v86Hash01\(/;
const F1 = /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/;
const F2 =
  /^ {2}(?:private |public |static |async )*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\((?:.*\)\s*(?::[^=]*)?\{)?\s*$/;
const KW = new Set(['if', 'for', 'while', 'switch', 'catch', 'return']);
const ANCHOR = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/;

export interface DrawSite {
  file: string;
  fn: string;
  anchor: string;
  text: string;
}
const keyOf = (d: DrawSite) => `${d.file} | ${d.fn} | ${d.anchor} | ${d.text}`;
const squash = (s: string) => s.split(/\s+/).filter(Boolean).join(' ');

/** Every selecting draw of a source file (the scanner the census was generated with). */
export function selectingDraws(file: string, source: string): DrawSite[] {
  const L = source.split('\n');
  const out: DrawSite[] = [];
  let fn = '(top)';
  let inComment = false;
  for (let i = 0; i < L.length; i++) {
    const line = L[i]!;
    const s = line.trim();
    const m = F1.exec(line) ?? F2.exec(line);
    if (m && !KW.has(m[1]!)) fn = m[1]!;
    if (inComment) {
      if (s.includes('*/')) inComment = false;
      continue;
    }
    if (s.startsWith('/*')) {
      if (!s.includes('*/')) inComment = true;
      continue;
    }
    if (s.startsWith('//') || s.startsWith('*')) continue;
    const code = s.split('//')[0]!.trim();
    if (!DRAW.test(code) || code.startsWith('function v86Hash01') || !SEL.test(code)) continue;
    let text = squash(code);
    if (/(<|&&|\|\||\()$/.test(text)) {
      let j = i + 1;
      while (j < L.length && !L[j]!.trim()) j++;
      text += ' ' + squash((L[j] ?? '').trim().split('//')[0]!);
    }
    let anchor = '-';
    for (let k = i; k > Math.max(-1, i - 40); k--) {
      const a = ANCHOR.exec(L[k]!.split('//')[0]!);
      if (a) {
        anchor = a[1]!;
        break;
      }
    }
    out.push({ file, fn, anchor, text });
  }
  return out;
}

const SOURCES = [
  'HorseLogic.ts',
  ...readdirSync(DIR).filter(
    (f) => /^HorseOmaha.*\.ts$/.test(f) && !/\.test\.ts$|test-support/.test(f)
  ),
];
const CLASSES = new Set([
  'bluff-roll-site',
  'declared-unpriced-raise-roll',
  'value-class',
  'preflop',
  'multi-board',
  'holdem',
  'not-pot-limit',
  'call',
  'think-time',
  'unattributed',
]);
type Entry = DrawSite & { cls: string; site?: string; audit?: string; note?: string };
const censusFile = JSON.parse(
  readFileSync(join(DIR, 'HorseRandomDrawSites.census.json'), 'utf8')
) as {
  draws: Entry[];
  retired?: Array<DrawSite & { retired: string; why: string }>;
};
const census = censusFile.draws;
const retired = censusFile.retired ?? [];
const reach = JSON.parse(
  readFileSync(join(DIR, 'HorseRandomDrawProductionReach.json'), 'utf8')
) as {
  window: { from: string; to: string; days: number };
  rolls: Array<{ fn: string; anchor: string; receipt: string; passes: number; waived?: string }>;
};

describe('LAW: every random draw that selects an action is declared (no unseen bet or raise roll)', () => {
  const found = SOURCES.flatMap((f) => selectingDraws(f, readFileSync(join(DIR, f), 'utf8')));

  it('every selecting draw in the code is in the census (a new roll fails until it is classified)', () => {
    const declared = new Map<string, number>();
    for (const e of census) declared.set(keyOf(e), (declared.get(keyOf(e)) ?? 0) + 1);
    const undeclared: string[] = [];
    for (const d of found) {
      const n = declared.get(keyOf(d)) ?? 0;
      if (n > 0) declared.set(keyOf(d), n - 1);
      else undeclared.push(keyOf(d));
    }
    expect(
      undeclared,
      'add each to HorseRandomDrawSites.census.json with its class (a bet/raise roll in the Omaha path names a site of OMAHA_BLUFF_ROLL_SITES or is declared with its reason)'
    ).toEqual([]);
  });

  it('no census entry is stale (a removed or changed roll is removed from the census in the same change)', () => {
    const present = new Map<string, number>();
    for (const d of found) present.set(keyOf(d), (present.get(keyOf(d)) ?? 0) + 1);
    const stale = census.filter((e) => {
      const n = present.get(keyOf(e)) ?? 0;
      if (n > 0) present.set(keyOf(e), n - 1);
      return n === 0;
    });
    expect(stale.map(keyOf)).toEqual([]);
  });

  it('every entry has a known class and a reason; every bluff-roll site is in the site table and yields in the code', () => {
    const logic = readFileSync(join(DIR, 'HorseLogic.ts'), 'utf8');
    for (const e of census) {
      expect(CLASSES.has(e.cls), `${keyOf(e)}: class ${e.cls}`).toBe(true);
      expect((e.note ?? '').length, `${keyOf(e)}: a reason`).toBeGreaterThan(10);
      if (e.cls === 'bluff-roll-site') {
        expect(OMAHA_BLUFF_ROLL_SITES as readonly string[]).toContain(e.site);
        expect(logic, `bluffRollYields('${e.site}') is called`).toContain(
          `bluffRollYields('${e.site}')`
        );
      }
      if (e.cls === 'declared-unpriced-raise-roll') expect(e.audit).toMatch(/^R8/);
    }
  });

  it('the scanner finds a new roll and ignores sizing jitter, comments and the hash itself', () => {
    const src = [
      'function decidePostflop() {',
      '  const sizeX = 0.5 + fastRandom() * 0.2;',
      '  // if (fastRandom() < 0.9) a comment',
      '  const newBluff = equity < 0.2;',
      '  if (newBluff && fastRandom() < 0.4) return bet;',
      '  if (v86Hash01(k, 9001) < 0.3) return raise;',
      '}',
      'function v86Hash01(key: string, salt: number): number {',
    ].join('\n');
    expect(selectingDraws('HorseLogic.ts', src).map((d) => [d.fn, d.anchor, d.text])).toEqual([
      ['decidePostflop', 'newBluff', 'if (newBluff && fastRandom() < 0.4) return bet;'],
      ['decidePostflop', 'newBluff', 'if (v86Hash01(k, 9001) < 0.3) return raise;'],
    ]);
  });
});

/**
 * LAW: a retired roll stays retired, and a roll that decides nothing in production is retired or waived by name
 * (2026-12-03, PLO-OWNER lead-13 worker RETIRE; record: docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "Dead branches
 * hide stale rules"). A dead branch keeps a stale rule in the decision surface where no grade, receipt or replay of
 * live play ever looks at it, and any change to its gate brings the stale rule back unseen.
 */
describe('LAW: retired rolls stay removed; a roll with no production decision is retired or waived', () => {
  const found = SOURCES.flatMap((f) => selectingDraws(f, readFileSync(join(DIR, f), 'utf8')));
  const backInCode = (code: DrawSite[], gone: Array<DrawSite & { retired: string; why: string }>) =>
    gone.flatMap((r) =>
      code.filter((d) => d.file === r.file && d.fn === r.fn && d.text === r.text).map(keyOf)
    );
  it('no retired roll is back in the code (same function and code text), and each states its evidence', () => {
    for (const r of retired) {
      expect(r.retired, keyOf(r)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(r.why, keyOf(r)).toMatch(/0 production/);
    }
    expect(
      backInCode(found, retired),
      'a retired roll was put back: re-measure it and remove it from the retired list first'
    ).toEqual([]);
    // the detector itself: a roll put back under its old function and text is found
    const gone = {
      file: 'HorseLogic.ts',
      fn: 'decidePostflop',
      anchor: 'x',
      text: 'if (fastRandom() < 0.4) return bet;',
      retired: '2026-12-03',
      why: '0 production passes',
    };
    const src = [
      'function decidePostflop() {',
      '  const x = 1;',
      '  if (fastRandom() < 0.4) return bet;',
      '}',
    ].join('\n');
    expect(backInCode(selectingDraws('HorseLogic.ts', src), [gone])).toHaveLength(1);
  });
  it('a roll whose pass receipt fired 0 times over a window of 14 days or more is retired or waived with a reason', () => {
    expect(reach.window.days).toBeGreaterThanOrEqual(14);
    for (const r of reach.rolls) {
      const inCensus = census.some((e) => e.fn === r.fn && e.anchor === r.anchor);
      const isRetired = retired.some((e) => e.fn === r.fn && e.anchor === r.anchor);
      expect(
        inCensus || isRetired,
        `${r.fn} | ${r.anchor}: the reach snapshot names a roll the census does not`
      ).toBe(true);
      if (r.passes === 0 && !isRetired)
        expect(
          (r.waived ?? '').length,
          `${r.fn} | ${r.anchor}: 0 production passes; retire it or waive it with a reason`
        ).toBeGreaterThan(40);
    }
  });
});
