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
 * 2026-12-05: the same truth now validates group G1 (postflop decisions and the preflop
 * decisions that close the betting), which was still judged on cards shown at showdown, a
 * sample chosen by what happened after the decision. Authorization: the owner's reply of
 * 12:44 PM CST Dec 5 to the lane lead's list of open improvements (which named these cards
 * and said the lane had left them alone), quoted verbatim in the grade's header and pinned
 * below. It covers this validation use only. Nothing else changed: same source, same filter,
 * same single reader, same bar; no decision is graded or flagged on these cards.
 *
 * 2026-12-05, later: G1 is decided per game (G1_PARTS: Hold'em cash, Hold'em tournament, PLO
 * cash, PLO tournament), each part alone under the same bar, because one bar for the whole of
 * G1 let PLO cash's big pots hide another game's range error and let PLO cash's failure
 * switch every other game off. That adds a second reader of the validation totals (one per
 * part). It is pinned here: the same single picker, inside the validation, the declared bar
 * unchanged for any number of parts, and a check of fewer than 10 decisions leaves the report
 * without its real-card figures.
 *
 * These are cards nobody at the table saw. The limits this law pins:
 *   1. The only source is ca_hand_facts, a person (never a Horse), invested > 0.
 *   2. They are read in ONE place, the offline grade (src/benchmark/HorseDailyDecisionGrade.ts),
 *      by ONE function (rangeGradeHand), for ONE number (realLossChipsInBb), which feeds only
 *      the validation aggregates (of G2, and from 2026-12-05 of G1). The real-card grade
 *      keeps its two sources. No engine, service, transport or client source names them.
 *   3. No runtime source outside src/benchmark gains a read of ca_hand_facts' cards.
 *   4. The validation bar is the declared one. It is not loosened.
 * That nothing of them reaches the markdown or the JSON is pinned by behaviour in
 * HorseDailyDecisionRangeGrade.test.ts ("nothing of the stored cards leaves the report").
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CHANCE_BEYOND_2SE,
  G1_PARTS,
  G1_TRUTH,
  G2_TRUTH,
  RANGE_GRADE,
  TRUTH_SPLIT_MIN_N,
  renderHandsSql,
  validationPartsNote,
} from './HorseDailyDecisionGrade.js';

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
  // The client tree (<repo>/src) is scanned for the same needles by
  // tests/the-client-names-nothing-the-engine-suite-forbids.law.test.ts, which
  // runs when the client changes. This suite does not run on a client-only
  // pull request, so a scan of the client here could be broken with every
  // check green (2026-12-06, #12814).
  ...walk(join(REPO, 'supabase', 'functions')),
].map((p) => ({ rel: relative(REPO, p).split(sep).join('/'), text: readFileSync(p, 'utf8') }));

const GRADE = 'server/src/benchmark/HorseDailyDecisionGrade.ts';
const NEEDLES = /chipsin_cards|chipsInCards|realLossChipsInBb|chipsInReal\b|chipsInMiss/;

describe("a person's stored chips-in cards validate the range grade and do nothing else", () => {
  it('the scan sees the engine, the grade and its script (guards against an empty walk)', () => {
    for (const rel of [
      'server/src/engine/HorseLogic.ts',
      GRADE,
      'server/scripts/horse-daily-decision-grade.ts',
      'server/src/services/supabase/handFacts.ts',
    ])
      expect(files.some((f) => f.rel === rel)).toBe(true);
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
    // that expression sits inside rangeGradeHand, behind the chips-in-before-the-decision test
    // (2026-12-05: for every family, G1 as well as G2; before, behind the G2 family test)
    const start = grade.indexOf('export function rangeGradeHand(');
    const end = grade.indexOf('export interface RangeValidationCheck');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = grade.slice(start, end);
    expect(body).toContain('if (chipsInRead) {');
    expect(body).not.toContain("family === 'preflop_r1' && chipsInRead");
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
    // every use of that picker is inside the validation (validateRangeGrade and its helpers)
    const vStart = grade.indexOf('const chipsInReal: RealOf');
    const vEnd = grade.indexOf('export const rangeRollupKey');
    expect(vStart).toBeGreaterThan(end);
    expect(vEnd).toBeGreaterThan(vStart);
    expect(count('chipsInReal')).toBe(grade.slice(vStart, vEnd).split('chipsInReal').length - 1);
    // why a decision is out of the sample: written once beside the lookup, counted once by the
    // validation, as a reason and nothing else
    expect(count('d.chipsInMiss')).toBe(2);
    expect(body.split('d.chipsInMiss =').length - 1).toBe(1);
    expect(grade.slice(vStart, vEnd).split('d.chipsInMiss === why').length - 1).toBe(1);
    // no renderer and no writer names it
    for (const fn of ['export function renderRangeSection(', 'export function renderMarkdown(']) {
      const at = grade.indexOf(fn);
      expect(at).toBeGreaterThan(0);
      const next = grade.indexOf('\nexport ', at + 1);
      expect(grade.slice(at, next < 0 ? undefined : next)).not.toMatch(
        /realLossChipsInBb|chipsInCards|chipsin_cards|chipsInMiss|chipsInReal/
      );
    }
    // the report is built from aggregates: buildReport and the section builder never copy a
    // range-graded decision (which carries the per-decision numbers) into what is saved
    const section = grade.slice(
      grade.indexOf('export function rangeSection('),
      grade.indexOf('function byPlayersRows(')
    );
    expect(section.length).toBeGreaterThan(500);
    expect(section).not.toMatch(/realLossChipsInBb|chipsInMiss|chipsInCards|chipsin_cards/);
  });

  it('the real-card grade keeps its two sources: a showdown, and chips in AND all-in heads-up', () => {
    const gradeHandStart = grade.indexOf('export function gradeHand(');
    const gradeHandEnd = grade.indexOf('// Statistics', gradeHandStart);
    const realCard = grade.slice(gradeHandStart, gradeHandEnd);
    // one reader call, on the all-in field only
    expect(realCard.split('storedPersonCards(').length - 1).toBe(1);
    expect(realCard).toContain('storedPersonCards(h.allin_cards, facts)');
    // in the whole file the reader is called three times: the two all-in reads and the one validation read
    expect(count('storedPersonCards(h.allin_cards, facts)')).toBe(2);
    expect(count('= storedPersonCards(')).toBe(3);
  });

  it('the file header states the third source, its exact filter and its single permitted use', () => {
    const header = grade.slice(0, grade.indexOf('import type'));
    expect(header).toContain('A THIRD SOURCE exists for VALIDATION ONLY and grades no decision');
    expect(header).toContain('EXACT FILTER');
    expect(header).toContain('f.invested > 0');
    expect(header).toContain('SINGLE PERMITTED USE');
    expect(header).toContain('never stored or');
    // the owner's words, verbatim (the comment wraps them; compare without the wrapping)
    const flat = header.replace(/\n \*\s+/g, ' ');
    expect(flat).toContain(G1_TRUTH.authorization);
    expect(flat).toContain('12:44 PM CST Dec 5');
    expect(flat).toContain('It covers this use only.');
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
    // G1 (2026-12-05): the same sample rule, the owner's order verbatim, the one use
    expect(G1_TRUTH).toEqual({
      declared: '2026-12-05',
      sample: G2_TRUTH.sample,
      authorization:
        'FINISH UP ANY AND ALL UNFINISHED WORK, AND THEN GO AHEAD AND FULLY BUILD, FIX AND ENHANCE ALL OF THESE AND MAKE SURE THEY ARE FULLY WIRED IN AND TESTED BEFORE CLAIMING SUCCESS.',
      use: 'validation aggregates of the range grade only',
    });
    expect(TRUTH_SPLIT_MIN_N).toBe(10);
  });

  it('G1 decided per game (2026-12-05) reads the totals through the same picker, under the same bar, and floors a small check', () => {
    expect(G1_PARTS).toEqual(["Hold'em cash", "Hold'em tournament", 'PLO cash', 'PLO tournament']);
    const vStart = grade.indexOf('const chipsInReal: RealOf');
    const vEnd = grade.indexOf('export const rangeRollupKey');
    const validation = grade.slice(vStart, vEnd);
    // each part is judged by the validation's own judge on the chips-in picker: the same
    // call G2's groups use, and no other judge exists
    expect(validation.split('judge(mine, chipsInReal)').length - 1).toBe(2);
    expect(count('const judge = (')).toBe(1);
    expect(validation).toContain('const parts = G1_PARTS.map((key) => {');
    // ONE bar: the thresholds are read from RANGE_GRADE.validation and nowhere re-stated per
    // part, and nothing scales them by the number of parts
    expect(count('V.seMultiple * diffStat.se')).toBe(1);
    expect(count('V.relTolerance * meanAbsReal')).toBe(1);
    // the minimum n is read in four places: the two verdicts (a sample's own, the whole-group
    // row's), the chance note's count and the sentence that prints it
    expect(count('RANGE_GRADE.validation.minN')).toBe(4);
    expect(grade).not.toMatch(/seMultiple\s*[*/]\s*(parts|G1_PARTS|checked)/);
    expect(grade).not.toMatch(/(bonferroni|sidak)/i);
    // the chance note only counts; it holds no threshold of its own beyond the 2 SE share
    expect(CHANCE_BEYOND_2SE).toBe(0.0455);
    const noteAt = grade.indexOf('export function validationPartsNote(');
    const noteFn = grade.slice(noteAt, grade.indexOf('\n}\n', noteAt));
    expect(noteFn).not.toMatch(/verdict|v1|v2|seMultiple|relTolerance|chipsIn|realLoss/);
    expect(validationPartsNote([])).toEqual({
      split: false,
      checked: 0,
      notEnough: 0,
      perWeekLow: 0,
      perWeekHigh: 0,
    });
    // both checks of a part pass the floor before they are saved, and the floor blanks every
    // real-card figure of a check under TRUTH_SPLIT_MIN_N
    expect(count('all: floorCheck(own.all),')).toBe(1);
    expect(
      count('excludingTopPerson: own.excludingTopPerson && floorCheck(own.excludingTopPerson),')
    ).toBe(1);
    const floorAt = grade.indexOf('function floorCheck(');
    const floor = grade.slice(floorAt, grade.indexOf('\n}\n', floorAt));
    expect(floor).toContain('if (c.n >= TRUTH_SPLIT_MIN_N) return c;');
    for (const blank of [
      'nSign: 0,',
      'signAgreement: null,',
      'meanRange: 0,',
      'meanReal: 0,',
      'diff: 0,',
      'seDiff: null,',
      'meanAbsReal: 0,',
      'withheld: true,',
    ])
      expect(floor).toContain(blank);
    // the part helpers never touch a card, a per-decision number or a reason
    const partsAt = grade.indexOf('export const G1_PARTS');
    const helpersEnd = grade.indexOf('type RealOf =');
    const helpers = grade.slice(partsAt, helpersEnd);
    expect(partsAt).toBeGreaterThan(0);
    expect(helpersEnd).toBeGreaterThan(partsAt);
    expect(vStart).toBeGreaterThan(helpersEnd);
    expect(helpers).toContain('function floorCheck(');
    expect(helpers).toContain('export function validationPartsNote(');
    expect(helpers).not.toMatch(
      /realLossChipsInBb|realLossBb|chipsInCards|chipsin_cards|chipsInMiss/
    );
    // which decisions a part's rows hold is decided from the public game and pool alone
    expect(grade).toContain(
      "`${gameFamily(d)} ${d.pool === 'tournament' ? 'tournament' : 'cash'}` as G1Part;"
    );
  });
});
