/**
 * LAW: A PERSON'S STORED CHIPS-IN CARDS VALIDATE THE RANGE GRADE AND DO NOTHING ELSE (2026-12-01)
 *
 * The daily Horse decision grade's range grade group G2 (preflop realisation 1) was validated
 * against cards shown at showdown, a sample selected toward strong holdings, and failed its
 * bar on about half the days for that reason. The owner authorized (Dan, 2026-12-01 9:13 AM
 * Chicago) validating it against the cards ca_hand_facts.hole_cards already stores for every
 * person who put chips in the pot. That table keeps no cards for a hand folded with no chips
 * in (Dan, 2026-09-01: "MUCKED HANDS SHOULDN'T BE RECORDED AND TRACKED, ONLY HANDS WHERE THE
 * HERO PUTS CHIPS IN POT.", migration 20260901200000_no_cards_for_hands_nobody_paid_into.sql).
 *
 * These are cards nobody at the table saw. The limits this law pins:
 *   1. The only source is ca_hand_facts, a person (never a Horse), invested > 0.
 *   2. They are read in ONE place, the offline grade (src/benchmark/HorseDailyDecisionGrade.ts),
 *      by ONE function (rangeGradeHand), for ONE number (realLossChipsInBb), which feeds only
 *      the validation aggregates. No engine, service, transport or client source names them.
 *   3. No runtime source outside src/benchmark gains a read of ca_hand_facts' cards.
 *   4. The validation bar is the declared one. It is not loosened.
 * That nothing of them reaches the markdown or the JSON is pinned by behaviour in
 * HorseDailyDecisionRangeGrade.test.ts ("nothing of the stored cards leaves the report").
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { G2_TRUTH, RANGE_GRADE, renderHandsSql } from './HorseDailyDecisionGrade.js';

const SERVER = join(__dirname, '..', '..');
const REPO = join(SERVER, '..');
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|cts|js|mjs|cjs|py|sql)$/.test(name)) out.push(p);
  }
  return out;
}
const files = [
  ...walk(join(SERVER, 'src')),
  ...walk(join(SERVER, 'scripts')),
  ...walk(join(REPO, 'src')),
  ...walk(join(REPO, 'supabase', 'functions')),
].map((p) => ({ rel: relative(REPO, p).split(sep).join('/'), text: readFileSync(p, 'utf8') }));

const GRADE = 'server/src/benchmark/HorseDailyDecisionGrade.ts';
const NEEDLES = /chipsin_cards|chipsInCards|realLossChipsInBb|chipsInReal\b/;

describe("a person's stored chips-in cards validate the range grade and do nothing else", () => {
  it('the scan sees the engine, the grade, its script and the client (guards against an empty walk)', () => {
    for (const rel of [
      'server/src/engine/HorseLogic.ts',
      GRADE,
      'server/scripts/horse-daily-decision-grade.ts',
      'server/src/services/supabase/handFacts.ts',
    ])
      expect(files.some((f) => f.rel === rel)).toBe(true);
    expect(files.some((f) => f.rel.startsWith('src/'))).toBe(true);
    expect(files.length).toBeGreaterThan(1000);
  });

  it('only the grade and its own tests name them: no engine, service, script or client source', () => {
    const naming = files
      .filter((f) => NEEDLES.test(f.text))
      .map((f) => f.rel)
      .sort();
    expect(naming).toEqual([
      'server/src/benchmark/HorseDailyDecisionGrade.test.ts',
      GRADE,
      'server/src/benchmark/HorseDailyDecisionGradeChipsInTruth.law.test.ts',
      'server/src/benchmark/HorseDailyDecisionRangeGrade.test.ts',
    ]);
  });

  it('no runtime source outside the benchmark gains a read of the hand facts cards', () => {
    // Today exactly one runtime file names both the table as a query target and its cards:
    // the engine's WRITER. This list may only shrink. A new entry is a new reader of cards
    // nobody at the table saw: it needs the owner's authorization, not an edit of this list.
    const TARGET = /from\(\s*['"]ca_hand_facts['"]\s*\)|from\s+(public\.)?ca_hand_facts\b/i;
    const readers = files
      .filter((f) => f.rel.startsWith('server/src/') && !f.rel.startsWith('server/src/benchmark/'))
      .filter((f) => !/\.test\.ts$/.test(f.rel))
      .filter((f) => TARGET.test(f.text) && /hole_cards/.test(f.text))
      .map((f) => f.rel);
    expect(readers).toEqual(['server/src/services/supabase/handFacts.ts']);
  });

  const grade = files.find((f) => f.rel === GRADE)!.text;
  const count = (needle: string) => grade.split(needle).length - 1;

  it('inside the grade they are read once, by the range grade, for the validation number only', () => {
    // the hand's field: the input type, the "was it selected" flag and the one reader call
    expect(count('h.chipsin_cards')).toBe(2);
    expect(count('storedPersonCards(h.chipsin_cards, facts)')).toBe(1);
    // the parsed cards are looked up in exactly one expression
    expect(count('chipsInCards.get(')).toBe(1);
    expect(count('chipsInCards')).toBe(2);
    // that expression sits inside rangeGradeHand, behind the G2 family test and the chips-in-before-the-decision test
    const start = grade.indexOf('export function rangeGradeHand(');
    const end = grade.indexOf('export interface RangeValidationCheck');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = grade.slice(start, end);
    expect(body).toContain("if (family === 'preflop_r1' && chipsInRead) {");
    expect(body).toContain(
      'return hadChipsInAtDecision(s) ? (chipsInCards.get(f.uid) ?? null) : null;'
    );
    expect(grade.indexOf('chipsInCards.get(')).toBeGreaterThan(start);
    expect(grade.indexOf('chipsInCards.get(')).toBeLessThan(end);
    // gradeHand (the real-card grade) never sees them
    const gradeHandStart = grade.indexOf('export function gradeHand(');
    const gradeHandEnd = grade.indexOf('// Statistics', gradeHandStart);
    expect(gradeHandStart).toBeGreaterThan(0);
    expect(gradeHandEnd).toBeGreaterThan(gradeHandStart);
    expect(grade.slice(gradeHandStart, gradeHandEnd)).not.toMatch(/chipsin|chipsIn/);
    // the number they produce is written once and read by the validation picker alone
    expect(count('d.realLossChipsInBb')).toBe(4);
    expect(count('const chipsInReal: RealOf = (d) => d.realLossChipsInBb;')).toBe(1);
    // no renderer and no writer names it
    for (const fn of ['export function renderRangeSection(', 'export function renderMarkdown(']) {
      const at = grade.indexOf(fn);
      expect(at).toBeGreaterThan(0);
      const next = grade.indexOf('\nexport ', at + 1);
      expect(grade.slice(at, next < 0 ? undefined : next)).not.toMatch(
        /realLossChipsInBb|chipsInCards|chipsin_cards/
      );
    }
  });

  it('the statement asks only for a person who put chips in, from the hand facts', () => {
    const sql = renderHandsSql('2026-11-30T11:00:00Z', '2026-11-30T11:15:00Z', 'a_schema.a_table');
    const at = sql.indexOf('as chipsin_cards');
    expect(at).toBeGreaterThan(0);
    const clause = sql.slice(sql.lastIndexOf('(select', at), at);
    expect(clause).toContain('from ca_hand_facts f join profiles p on p.id = f.user_id');
    expect(clause).toContain('p.is_horse is not true');
    expect(clause).toContain('f.invested > 0');
    expect(clause).toContain('f.hole_cards is not null');
    // no other table's cards under that name
    expect(clause).not.toMatch(/h\.hole_cards|table_hole_cards|horse_dealt/);
  });

  it('the bar is the declared one, and the truth sample is the declared one', () => {
    expect(RANGE_GRADE.validation).toEqual({
      minN: 60,
      signAgreement: 0.7,
      signMinAbsBb: 1,
      seMultiple: 2,
      relTolerance: 0.25,
    });
    expect(G2_TRUTH).toEqual({
      declared: '2026-12-01',
      sample: 'every live person had chips in before the Horse decided',
    });
  });
});
