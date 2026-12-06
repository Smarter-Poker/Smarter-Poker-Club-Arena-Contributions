/**
 * THE DAILY GRADE POOLS SEVEN DAYS (2026-11-29).
 *
 * One day is thin: in the report for the window ending Nov 29, 2026, 5:00 AM Chicago, 31 of
 * 578 cash spot classes had the 10 decisions a row needs to be tested, and a leak of 1 to
 * 2 bb per decision cannot be told from luck in a day. These tests pin the pooled section
 * (HorseDailyDecisionGradePooled.ts): the pooling arithmetic from the saved one-day rows,
 * which days are pooled, the pooled families under the daily rule's own test, the
 * one-person rule over the pooled days, the false-flag rate with no leak, and that no
 * one-day number or mark moves. Every test here fails on the code before this date (the
 * module did not exist). The one-day pin's expected numbers were produced by that code.
 */
import { describe, expect, it } from 'vitest';
import {
  FLAG_MIN_N,
  ONE_PERSON_SHARE,
  applyFlagRule,
  classKey,
  classTable,
  clusteredStat,
  decideFlags,
  mostFrequentPerson,
  oneSidedP,
  personCounts,
  rangeSection,
  renderMarkdown,
  rollupKey,
  seededRng,
  type ClassRow,
  type GameRow,
  type GradedDecision,
  type RangeSection,
  type Report,
  type Section,
} from './HorseDailyDecisionGrade.js';
import {
  POOL_DAYS,
  POOL_MIN_HANDS,
  POOL_OWN_SPREAD_MIN_HANDS,
  POOL_SKEW_HANDS,
  dayStat,
  poolReports,
  poolStats,
  poolTable,
  poolWindows,
  pooledDays,
  pooledForJson,
  pooledHeader,
  renderPooled,
  setHandsNeeded,
  withoutPerson,
  type DayTable,
  type Pooled,
} from './HorseDailyDecisionGradePooled.js';

const d = (
  hand: string,
  lossBb: number,
  person: string,
  over: Partial<GradedDecision> = {}
): GradedDecision => ({
  hand,
  game: 'nlh',
  pool: 'table',
  street: 'turn',
  situation: 'facing 67-100% pot',
  action: 'call',
  cls: 'pair',
  headsUp: true,
  persons: [person],
  lossBb,
  basis: 'realised',
  ungraded: null,
  ...over,
});

/** n decisions of one class, one hand each, losses from `draw`, people spread evenly. */
const cls = (name: string, n: number, draw: (i: number) => number, tag = ''): GradedDecision[] =>
  Array.from({ length: n }, (_, i) =>
    d(`${tag}${name}-${i}`, draw(i), `person${i % 7}`, { cls: name })
  );

/** A fixed, exactly reproducible sample: mean `mean`, per-hand spread `sd` (n even). */
const fixed =
  (mean: number, sd: number) =>
  (i: number): number =>
    mean + (i % 2 ? sd : -sd);

/** A section as the report builds it (HorseDailyDecisionGrade.ts `section`). */
const sectionOf = (name: Section['name'], ds: GradedDecision[]): Section => {
  const top = mostFrequentPerson(ds);
  const less = top ? ds.filter((x) => !x.persons.includes(top.alias)) : [];
  return {
    name,
    decisions: ds.length,
    graded: ds.length,
    ungraded: {},
    byBasis: {},
    headsUpFoldsUngraded: 0,
    gradedOnChipsInCards: 0,
    classes: classTable(ds, classKey, true),
    topPerson: top,
    classesExcludingTopPerson: top ? classTable(less) : [],
    rollup: classTable(ds, rollupKey, true),
    rollupExcludingTopPerson: top ? classTable(less, rollupKey) : [],
    people: personCounts(ds),
  };
};

const DAY = 86_400_000;
const T0 = Date.parse('2026-11-22T11:00:00Z');
/** The report of day `day` (0 = the oldest), decided as the daily run decides it. */
const reportOf = (
  day: number,
  cash: GradedDecision[],
  over: Partial<Report> = {},
  tournament: GradedDecision[] = []
): Report => {
  const sections = [sectionOf('cash', cash), sectionOf('tournament', tournament)];
  const startMs = T0 + day * DAY;
  const flagRule = decideFlags(sections, over.range ?? null, null, startMs);
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(startMs + DAY).toISOString(),
    hands: cash.length + tournament.length,
    sections,
    games: [],
    flagRule,
    ...over,
  } as unknown as Report;
};

/** The same report as one written before 2026-11-29: no person breakdown, no moments. */
const earlierFormat = (r: Report): Report => {
  const copy = JSON.parse(JSON.stringify(r)) as Report;
  const strip = (rows: ClassRow[]) => {
    for (const row of rows) {
      delete row.without;
      delete row.moments;
    }
  };
  for (const s of copy.sections) {
    delete s.people;
    strip(s.classes);
    strip(s.rollup);
  }
  if (copy.range) {
    delete copy.range.people;
    strip(copy.range.rollupG1);
    strip(copy.range.rollupG2);
    strip(copy.range.overall);
  }
  return copy;
};

const table = (p: Pooled, id: string) => p.tables.find((t) => t.id === id)!;
const family = (p: Pooled, name: string) => p.families.find((f) => f.name === name)!;
const rowOf = <T extends ClassRow>(rows: readonly T[], end: string): T =>
  rows.find((r) => r.key.endsWith(end))!;
const pool = (reports: Report[], minHands?: number) =>
  poolReports(reports[reports.length - 1], reports.slice(0, -1), minHands);

/** Seven days of one class with some hands carrying two decisions (seeded, mean about 0). */
const week = (seed: string, perDay: number): GradedDecision[][] => {
  const rng = seededRng(seed);
  return Array.from({ length: 7 }, (_, day) => {
    const ds: GradedDecision[] = [];
    for (let i = 0; i < perDay; i++) {
      const x = 12 * (rng() - 0.45);
      ds.push(d(`d${day}-${i}`, x, `person${i % 5}`));
      if (rng() < 0.3) ds.push(d(`d${day}-${i}`, x / 2, `person${i % 5}`));
    }
    return ds;
  });
};

describe('pooling one row from the saved one-day rows', () => {
  it('one day pooled is that day, to the p-value', () => {
    const [row] = classTable(week('one day', 20)[0], classKey, true);
    const pooled = poolStats([dayStat(row)]);
    expect(pooled).toMatchObject({ n: row.n, hands: row.clusters, clusters: row.clusters });
    expect(pooled.mean).toBeCloseTo(row.mean, 10);
    expect(pooled.se as number).toBeCloseTo(row.se as number, 10);
    expect(pooled.skew as number).toBeCloseTo(row.skew as number, 10);
    expect(oneSidedP(pooled) as number).toBeCloseTo(oneSidedP(row) as number, 10);
  });

  it('days written from 2026-11-29 pool to exactly the week graded at once, hand-clustered', () => {
    const days = week('exact week', 9);
    const rows = days.map((ds) => classTable(ds, classKey, true)[0]);
    // several hands carry two decisions, so the days need their stored moments
    expect(rows.some((r) => r.moments !== undefined)).toBe(true);
    const pooled = poolStats(rows.map(dayStat));
    const atOnce = clusteredStat(days.flat().map((x) => ({ cluster: x.hand, x: x.lossBb! })));
    expect(pooled).toMatchObject({ n: atOnce.n, hands: atOnce.clusters, days: 7, daysPooled: 7 });
    expect(pooled.clusters).toBe(atOnce.clusters);
    expect(pooled.total).toBeCloseTo(atOnce.total, 9);
    expect(pooled.mean).toBeCloseTo(atOnce.mean, 9);
    expect(pooled.se as number).toBeCloseTo(atOnce.se as number, 9);
    expect(pooled.skew as number).toBeCloseTo(atOnce.skew as number, 8);
    // the SE is from per-hand spread: seven daily means as equal points would give another number
    const means = rows.map((r) => r.mean);
    const m = means.reduce((a, b) => a + b, 0) / 7;
    const naive = Math.sqrt(means.reduce((a, b) => a + (b - m) ** 2, 0) / 6 / 7);
    expect(Math.abs(naive - (pooled.se as number))).toBeGreaterThan(0.01);
  });

  it('an earlier report pools exactly too where every hand has one decision', () => {
    const rng = seededRng('one decision a hand');
    const days = Array.from({ length: 5 }, (_, day) =>
      cls('pair', 3 + day, () => 9 * (rng() - 0.4), `d${day}-`)
    );
    // as an earlier report stores the row: n, hands, total, SE and skewness, nothing more
    const rows = days.map((ds) => classTable(ds)[0]);
    expect(rows.every((r) => r.moments === undefined && r.without === undefined)).toBe(true);
    const pooled = poolStats(rows.map(dayStat));
    const atOnce = clusteredStat(days.flat().map((x) => ({ cluster: x.hand, x: x.lossBb! })));
    expect(pooled.n).toBe(atOnce.n);
    expect(pooled.se as number).toBeCloseTo(atOnce.se as number, 9);
    expect(pooled.skew as number).toBeCloseTo(atOnce.skew as number, 8);
  });

  it('single-hand days, which have no spread of their own, pool as one sample', () => {
    const hands = [4, -9, 2.5, 11];
    const rows = hands.map((x, day) => classTable([d(`d${day}`, x, 'ann')])[0]);
    expect(rows.every((r) => r.se === null)).toBe(true);
    const pooled = poolStats(rows.map(dayStat));
    const atOnce = clusteredStat(hands.map((x, i) => ({ cluster: `h${i}`, x })));
    expect(pooled).toMatchObject({ n: 4, hands: 4, days: 4, daysPooled: 4 });
    expect(pooled.se as number).toBeCloseTo(atOnce.se as number, 10);
    // one hand alone has no SE and is not tested
    expect(poolStats([dayStat(rows[0])])).toMatchObject({ n: 1, se: null });
  });

  it('an earlier-format day with two-decision hands pools on its own spread, and only from 10 hands', () => {
    const [big, thin, other] = [week('big', 14)[0], week('thin', 5)[1], week('other', 8)[2]];
    const stored = (ds: GradedDecision[]) => classTable(ds)[0]; // no moments: an earlier report
    const exact = classTable(other, classKey, true)[0];
    const [a, b] = [stored(big), stored(thin)];
    for (const r of [a, b]) {
      delete r.moments;
      expect(r.n).toBeGreaterThan(r.clusters);
    }
    expect(a.clusters).toBeGreaterThanOrEqual(POOL_OWN_SPREAD_MIN_HANDS);
    expect(b.clusters).toBeLessThan(POOL_OWN_SPREAD_MIN_HANDS);
    // the thin day is left out; the big day keeps its own variance; the exact day its own
    expect(pooledDays([a, b, exact].map(dayStat))).toHaveLength(2);
    const pooled = poolStats([a, b, exact].map(dayStat));
    expect(pooled).toMatchObject({ n: a.n + exact.n, days: 3, daysPooled: 2 });
    const variance = (a.n * (a.se as number)) ** 2 + (exact.n * (exact.se as number)) ** 2;
    expect(pooled.se as number).toBeCloseTo(Math.sqrt(variance) / (a.n + exact.n), 10);
    expect(pooled.clusters).toBe(a.clusters - 1 + (exact.clusters - 1) + 1);
    expect(pooled.mean).toBeCloseTo((a.total + exact.total) / (a.n + exact.n), 10);
    // a row present on one day only is that day, whatever its size
    expect(poolStats([dayStat(b)]).se as number).toBeCloseTo(b.se as number, 10);
    // a single hand beside an own-spread day would be a group of one: left out
    const lone = classTable([d('lone', 3, 'ann')])[0];
    expect(poolStats([dayStat(a), dayStat(lone)])).toMatchObject({
      n: a.n,
      days: 2,
      daysPooled: 1,
    });
  });
});

describe('which reports are pooled', () => {
  const at = (startDay: number, hours = 24, over: Partial<Report> = {}): Report =>
    ({
      ...reportOf(startDay, []),
      end: new Date(T0 + startDay * DAY + hours * 3_600_000).toISOString(),
      ...over,
    }) as Report;

  it('takes the windows before this one, newest first, without overlap, inside seven days', () => {
    const today = at(10);
    const saved = [at(9), at(3), at(8), at(8, 5), at(2), at(7), at(6), at(5), at(4), at(11)];
    const got = poolWindows(today, saved).map((r) => (Date.parse(r.start) - T0) / DAY);
    // day 8 is saved twice (a short re-run and the full day): one of them only; day 3 and
    // earlier start more than 7 x 24 h before this window ends; day 11 is after it
    expect(got).toEqual([10, 9, 8, 7, 6, 5, 4]);
    expect(got).toHaveLength(POOL_DAYS);
    // a missing day is not made up: the window is simply shorter
    expect(poolWindows(today, [at(9), at(7)]).map((r) => (Date.parse(r.start) - T0) / DAY)).toEqual(
      [10, 9, 7]
    );
    expect(poolWindows(today, [])).toEqual([today]);
    // the same window saved twice: the report that holds the skewness is the one pooled
    const untestable = at(9);
    delete untestable.flagRule;
    const testable = at(9);
    expect(poolWindows(today, [untestable, testable])[1]).toBe(testable);
    expect(poolWindows(today, [testable, untestable])[1]).toBe(testable);
  });

  it('a report written before the flag rule holds no skewness: bb/100 only, and the section says so', () => {
    const game = (hands: number, mean: number): GameRow => ({
      game: 'nlh',
      pool: 'table',
      hands,
      persons: clusteredStat(
        Array.from({ length: hands }, (_, i) => ({ cluster: `h${i}`, x: fixed(-mean, 3)(i) }))
      ),
      horses: clusteredStat(
        Array.from({ length: hands }, (_, i) => ({ cluster: `h${i}`, x: fixed(mean, 3)(i) }))
      ),
    });
    const old = {
      ...reportOf(5, cls('pair', 20, fixed(1, 2), 'old-')),
      games: [game(40, -0.1)],
    } as Report;
    delete old.flagRule;
    const today = {
      ...reportOf(6, cls('pair', 20, fixed(1, 2), 'new-')),
      games: [game(60, -0.3)],
    } as Report;
    const p = poolReports(today, [old]);
    expect(p).toMatchObject({ gradedDays: 1, gameDays: 2 });
    expect(p.windows.map((w) => w.graded)).toEqual([true, false]);
    expect(table(p, 'cash classes').rows[0]).toMatchObject({ n: 20, days: 1 });
    // the bb/100 table pools both days: 100 hand-seats a side, hands weighted, not days
    expect(p.games).toHaveLength(1);
    expect(p.games[0]).toMatchObject({ hands: 100, days: 2 });
    expect(p.games[0].horses.n).toBe(100);
    expect(p.games[0].horses.mean).toBeCloseTo((40 * -0.1 + 60 * -0.3) / 100, 10);
    const md = renderPooled(p).join('\n');
    expect(md).toContain(
      'Reports pooled for the graded tables: **1 of 7**; for the bb/100 table: 2 of 7'
    );
    expect(md).toContain('bb/100 only (written before the flag rule of Nov 28, 2026');
    expect(md).toContain('Results over 2 days, not graded mistakes');
    expect(md).toMatch(
      /\| nlh \| table \| 100 \| 2 \| \+22\.0 ± 30\.2 \(n 100\) \| -22\.0 ± 30\.2 \(n 100\) \|/
    );
  });

  it('a range group is pooled only on the days it passed validation', () => {
    const range = (tag: string, g2: 'PASS' | 'FAIL'): RangeSection => {
      const s = rangeSection([]);
      s.validation[0].verdict = 'PASS';
      s.validation[1].verdict = g2;
      s.rollupG1 = classTable(cls('X', 20, fixed(0.2, 2), `${tag}g1-`), rollupKey, true);
      s.rollupG2 = classTable(cls('X', 20, fixed(0.2, 2), `${tag}g2-`), rollupKey, true);
      s.people = {};
      return s;
    };
    const reports = [0, 1, 2].map((day) =>
      reportOf(day, [], { range: range(`d${day}`, day === 1 ? 'FAIL' : 'PASS') })
    );
    const p = pool(reports);
    expect(table(p, 'range G1 rollup')).toMatchObject({ days: 3 });
    expect(table(p, 'range G1 rollup').rows[0]).toMatchObject({ n: 60, days: 3 });
    expect(table(p, 'range G2 rollup')).toMatchObject({ days: 2 });
    expect(table(p, 'range G2 rollup').rows[0]).toMatchObject({ n: 40, days: 2 });
    expect(renderPooled(p).join('\n')).toContain(
      'G1 passed validation on 3 of the 3 pooled days and G2 on 2'
    );
    // 2026-12-05 (G1 is decided per game): a day is in G1's pooled rows when one of its
    // games passed alone, whatever the whole-G1 verdict says
    const perGame = (tag: string, whole: 'PASS' | 'FAIL', partsVerdict: 'PASS' | 'FAIL') => {
      const s = range(tag, 'PASS');
      s.validation[0].verdict = whole;
      s.validation[0].parts = [];
      s.validation[0].partsVerdict = partsVerdict;
      return s;
    };
    const q = pool([
      reportOf(0, [], { range: range('d0', 'PASS') }),
      reportOf(1, [], { range: perGame('d1', 'FAIL', 'PASS') }),
      reportOf(2, [], { range: perGame('d2', 'PASS', 'FAIL') }),
    ]);
    expect(table(q, 'range G1 rollup')).toMatchObject({ days: 2 });
    expect(table(q, 'range G1 rollup').rows[0]).toMatchObject({ n: 40, days: 2 });
    expect(renderPooled(q).join('\n')).toContain(
      "the range grade's G1 is decided per game (Hold'em cash, Hold'em tournament, PLO cash, PLO tournament)"
    );
    // no range grade in any report: no range family and no range table
    const none = pool([reportOf(0, []), reportOf(1, [])]);
    expect(none.tables.map((t) => t.id)).toEqual([
      'cash classes',
      'cash rollup',
      'tournament classes',
      'tournament rollup',
    ]);
    expect(none.families.some((f) => f.name.includes('range'))).toBe(false);
  });
});

describe('the pooled families use the daily rule, apart from the daily families', () => {
  /** 40 quiet classes a day and one class that loses 1.5 bb per decision, 20 decisions a day. */
  const day = (i: number, leakPeople?: (j: number) => string): Report => {
    // quiet: fixed samples with means of -0.1 to +0.1 bb, so none is near any bar by chance
    const ds: GradedDecision[] = [];
    for (let c = 0; c < 40; c++)
      ds.push(...cls(`quiet${c}`, 12, fixed(0.1 * ((c % 3) - 1), 2 + (c % 4)), `d${i}-`));
    ds.push(
      ...cls('leak', 20, fixed(1.5, 4), `d${i}-`).map((x, j) =>
        leakPeople ? { ...x, persons: [leakPeople(j)] } : x
      )
    );
    return reportOf(i, ds);
  };

  it('a small steady leak that no single day can flag is flagged over seven days', () => {
    const reports = Array.from({ length: 7 }, (_, i) => day(i));
    // each day: 1.5 bb at 20 decisions is 1.7 SE, p about 0.05: not a flag, not even a repeat
    for (const r of reports) {
      const row = rowOf(r.sections[0].classes, '| leak');
      expect(row).toMatchObject({ n: 20, flagged: false });
      expect(row.p as number).toBeGreaterThan(0.025);
    }
    const before = JSON.stringify(reports);
    const p = pool(reports);
    const row = rowOf(table(p, 'cash classes').rows, '| leak');
    expect(row).toMatchObject({ n: 140, hands: 140, days: 7, daysPooled: 7, flagged: true });
    expect(row.mean).toBeCloseTo(1.5, 10);
    expect(row.p as number).toBeLessThan(0.0001);
    expect(row.topPersonShare).toBeCloseTo(3 / 20, 10);
    expect(row.shareIsBound).toBeUndefined();
    const fam = family(p, 'pooled spot classes');
    expect(fam).toMatchObject({ tested: 41, flagged: 1, repeat: 0 });
    expect(table(p, 'cash classes').rows.filter((r) => r.flagged)).toHaveLength(1);
    // pooling reads the reports and changes none of them: every daily mark is as it was
    expect(JSON.stringify(reports)).toBe(before);
    // the header declares the pooled family apart from the daily one
    const header = pooledHeader(p).join('\n');
    expect(header).toContain('a separate family of flags');
    expect(header).toContain('7 of 7 days pooled');
    expect(header).toContain('Pooled flags in this report: ');
    const md = renderPooled(p).join('\n');
    expect(md).toContain('## Last 7 days pooled (a separate family from the daily flags)');
    expect(md).toMatch(
      /\| spot class \| nlh table \| turn \| facing 67-100% pot \| call \| leak \| 140 \| 140 \| 7 \| \+1\.50 \| 0\.34 \| <0\.0001 \| 15% \| YES \|/
    );
  });

  it('the same loss under 0.5 bb per decision, or on too few hands, is never a pooled flag', () => {
    // a certain but tiny loss: 0.3 bb per decision on 700 decisions
    const small = Array.from({ length: 7 }, (_, i) =>
      reportOf(i, cls('tiny', 100, fixed(0.3, 0.5), `d${i}-`))
    );
    const tiny = table(pool(small), 'cash classes').rows[0];
    expect(tiny.p as number).toBeLessThan(0.0001);
    expect(tiny).toMatchObject({ n: 700, flagged: false, watch: true });
    // 14 hands that all lost: under the pooled floor of 30 hands it is watch, never a flag
    const few = Array.from({ length: 7 }, (_, i) =>
      reportOf(
        i,
        cls('few', 2, (j) => 3 + j, `d${i}-`)
      )
    );
    const held = table(pool(few), 'cash classes').rows[0];
    expect(held).toMatchObject({ n: 14, hands: 14, p: null, flagged: false, watch: true });
    expect(POOL_MIN_HANDS).toBeGreaterThanOrEqual(FLAG_MIN_N);
    // the floor is stricter than the daily bar: at the daily bar this row would have flagged
    expect(table(pool(few, FLAG_MIN_N), 'cash classes').rows[0]).toMatchObject({ flagged: true });
  });

  it('one person over the pooled days: the row must clear the same bar without that person', () => {
    // 18 of each day's 20 leak decisions are against vera
    const vera = (j: number) => (j < 18 ? 'vera' : `other${j}`);
    const reports = Array.from({ length: 7 }, (_, i) => day(i, vera));
    const p = pool(reports);
    const row = rowOf(table(p, 'cash classes').rows, '| leak');
    expect(row.topPersonShare).toBeCloseTo(0.9, 10);
    expect(row.topPersonShare).toBeGreaterThan(ONE_PERSON_SHARE);
    expect(row).toMatchObject({ topPersonAlias: 'vera', flagged: false, onePerson: true });
    // the row without vera: the 14 other decisions, exactly
    const others = clusteredStat(
      reports.flatMap((r, i) =>
        cls('leak', 20, fixed(1.5, 4), `d${i}-`)
          .slice(18)
          .map((x) => ({ cluster: x.hand, x: x.lossBb! }))
      )
    );
    expect(row.withoutTopPerson).toMatchObject({ n: 14, clusters: 14 });
    expect(row.withoutTopPerson!.mean).toBeCloseTo(others.mean, 10);
    expect(row.withoutTopPerson!.se as number).toBeCloseTo(others.se as number, 10);
    expect(family(p, 'pooled spot classes')).toMatchObject({ flagged: 0, onePerson: 1 });
    expect(renderPooled(p).join('\n')).toMatch(
      /\| leak \| 140 \| 140 \| 7 \| \+1\.50 \| 0\.34 \| <0\.0001 \| 90% \| one person \|/
    );

    // when the others lose the same way, the row holds without vera and flags
    const holds = Array.from({ length: 7 }, (_, i) => {
      const r = day(i, vera);
      const ds = [
        ...cls('both', 36, fixed(1.5, 4), `d${i}v-`).map((x) => ({ ...x, persons: ['vera'] })),
        ...cls('both', 4, fixed(3, 1), `d${i}o-`),
      ];
      return reportOf(i, [...ds, ...cls('quiet', 12, fixed(0, 3), `d${i}-`)], { hands: r.hands });
    });
    const both = rowOf(table(pool(holds), 'cash classes').rows, '| both');
    expect(both.topPersonShare).toBeCloseTo(0.9, 10);
    expect(both.withoutTopPerson).toMatchObject({ n: 28 });
    expect(both).toMatchObject({ flagged: true, onePerson: false });
  });

  it('earlier-format days: the share is exact only for a person the report names, else an upper bound that cannot flag', () => {
    const vera = (j: number) => (j < 18 ? 'vera' : `other${j}`);
    // vera is each day's most frequent person: the saved "top person excluded" tables are hers
    const named = Array.from({ length: 7 }, (_, i) => {
      const r = day(i, vera);
      const ds = cls('leak', 20, fixed(1.5, 4), `d${i}-`).map((x, j) => ({
        ...x,
        persons: [vera(j)],
      }));
      return i < 6 ? earlierFormat(reportOf(i, ds)) : reportOf(i, ds, { hands: r.hands });
    });
    expect(named[0].sections[0].topPerson!.alias).toBe('vera');
    expect(named[0].sections[0].classes[0].without).toBeUndefined();
    const exact = table(pool(named, FLAG_MIN_N), 'cash classes').rows[0];
    expect(exact).toMatchObject({
      n: 140,
      topPersonAlias: 'vera',
      onePerson: true,
      flagged: false,
    });
    expect(exact.shareIsBound).toBeUndefined();
    expect(exact.topPersonShare).toBeCloseTo(0.9, 10);
    expect(exact.withoutTopPerson).toMatchObject({ n: 14 });

    // the row's person is NOT the day's most frequent person: an earlier report cannot name
    // them, so the share is a bound and the row cannot be re-tested: "one person", no flag
    const unnamed = Array.from({ length: 7 }, (_, i) => {
      const ds = [
        ...cls('leak', 20, fixed(1.5, 4), `d${i}-`).map((x, j) => ({ ...x, persons: [vera(j)] })),
        ...cls('crowd', 60, fixed(0, 3), `d${i}-`).map((x) => ({ ...x, persons: ['zed'] })),
      ];
      return i < 6 ? earlierFormat(reportOf(i, ds)) : reportOf(i, ds);
    });
    expect(unnamed[0].sections[0].topPerson!.alias).toBe('zed');
    const bound = rowOf(table(pool(unnamed, FLAG_MIN_N), 'cash classes').rows, '| leak');
    expect(bound).toMatchObject({ n: 140, shareIsBound: true, topPersonAlias: null });
    expect(bound.topPersonShare).toBeCloseTo(0.9, 10);
    expect(bound.withoutTopPerson).toBeNull();
    expect(bound).toMatchObject({ flagged: false, onePerson: true });
    expect(renderPooled(pool(unnamed, FLAG_MIN_N)).join('\n')).toContain('| <=90% | one person |');
    // with every day in the new format the same row is exact
    const full = unnamed.map((r, i) =>
      i < 6
        ? reportOf(i, [
            ...cls('leak', 20, fixed(1.5, 4), `d${i}-`).map((x, j) => ({
              ...x,
              persons: [vera(j)],
            })),
            ...cls('crowd', 60, fixed(0, 3), `d${i}-`).map((x) => ({ ...x, persons: ['zed'] })),
          ])
        : r
    );
    expect(rowOf(table(pool(full, FLAG_MIN_N), 'cash classes').rows, '| leak')).toMatchObject({
      topPersonAlias: 'vera',
      onePerson: true,
    });
  });

  it('the most frequent person of the pooled days is excluded where the saved data allows, and the section says where not', () => {
    const mk = (i: number, top: string): GradedDecision[] => [
      ...cls('a', 30, fixed(1, 2), `d${i}a-`).map((x) => ({ ...x, persons: [top] })),
      ...cls('a', 10, fixed(2, 1), `d${i}b-`).map((x) => ({ ...x, persons: ['guest'] })),
    ];
    // days 0 and 1: earlier format, most frequent person zed; days 2 to 4: vera (day 4 new format)
    const reports = [
      earlierFormat(reportOf(0, mk(0, 'zed'))),
      earlierFormat(reportOf(1, mk(1, 'zed'))),
      earlierFormat(reportOf(2, mk(2, 'vera'))),
      earlierFormat(reportOf(3, mk(3, 'vera'))),
      reportOf(4, mk(4, 'vera')),
    ];
    const p = pool(reports);
    // vera: 90 decisions on the days that name her; an earlier report names only its own top person
    expect(p.top.cash).toMatchObject({ alias: 'vera', n: 90, graded: 200, exact: false });
    const t = table(p, 'cash classes');
    expect(t).toMatchObject({ days: 5, excludedDays: 3 });
    expect(t.rows[0]).toMatchObject({ n: 200, days: 5 });
    // without vera: the guests of the three days that can exclude her
    expect(t.excluded[0]).toMatchObject({ n: 30, days: 3 });
    expect(t.excluded[0].mean).toBeCloseTo(2, 10);
    const md = renderPooled(p).join('\n');
    expect(md).toContain(
      'Most frequent person over the pooled days: vera, at least 90 of 200 graded decisions'
    );
    expect(md).toContain(
      'vera could be excluded on 3 of the 5 pooled days (on the other days someone else was the most frequent person'
    );
    // every day in the new format: exact, and excluded on every day
    const full = pool([0, 1, 2, 3, 4].map((i) => reportOf(i, mk(i, i < 2 ? 'zed' : 'vera'))));
    expect(full.top.cash).toMatchObject({ alias: 'vera', n: 90, graded: 200, exact: true });
    expect(table(full, 'cash classes')).toMatchObject({ days: 5, excludedDays: 5 });
    // days 0 and 1 hold no vera: their rows stay whole in the table without her
    expect(table(full, 'cash classes').excluded[0]).toMatchObject({ n: 80 + 30, days: 5 });
  });

  it('withoutPerson and poolTable on their own: a day that cannot exclude the person is null', () => {
    const rows = classTable(cls('a', 12, fixed(1, 2)), classKey, true);
    const full: DayTable = { rows, excluded: [], top: 'person0', full: true };
    const old: DayTable = { rows, excluded: [], top: 'person0', full: false };
    const got = withoutPerson([full, old, old, null], 'person3');
    expect(got.map((t) => t !== null)).toEqual([true, false, false, false]);
    // person3 has 2 of the 12 decisions
    expect(poolTable(got)[0]).toMatchObject({ n: 10 });
    expect(withoutPerson([old], 'person0')[0]).toMatchObject({ rows: [] });
  });
});

describe('too lopsided for its hands: the shape is read from the whole action group', () => {
  // 40 call classes of 40 hands a week. One hand in ten wins 27 bb, the others lose 3 bb.
  const lopsided = (i: number): number => (i % 10 === 9 ? -27 : 3);
  const days = (noWin: (i: number) => number, crowd: (i: number) => number): Report[] =>
    Array.from({ length: 4 }, (_, day) => {
      const ds: GradedDecision[] = [];
      for (let c = 0; c < 40; c++)
        ds.push(...cls(`crowd${c}`, 10, (j) => crowd(day * 10 + j + c), `d${day}-`));
      // the class under test: 40 hands that happen to hold no won hand
      ds.push(...cls('nowin', 10, noWin, `d${day}-`));
      return reportOf(day, ds);
    });

  it('a thin row with no won hand looks certain on its own skewness; its action group says otherwise', () => {
    const p = pool(days((j) => 2.5 + (j % 2), lopsided));
    const row = rowOf(table(p, 'cash classes').rows, '| nowin');
    // 40 hands that each lost 2.5 or 3.5 bb: mean 3, own skewness 0, t far beyond any bar
    expect(row).toMatchObject({ n: 40, hands: 40 });
    expect(row.skew as number).toBeCloseTo(0, 10);
    expect(oneSidedP({ ...row, clusters: 40 }) as number).toBeLessThan(1e-9);
    // the calls of the table are lopsided (skewness about -2.7): 25 x skew^2 is far over 40 hands
    expect(row.shapeSkew as number).toBeLessThan(-2);
    expect(row.needHands as number).toBeGreaterThan(100);
    expect(row.needHands).toBe(Math.ceil(POOL_SKEW_HANDS * (row.shapeSkew as number) ** 2));
    expect(row).toMatchObject({ p: null, flagged: false, tooLopsided: true, watch: true });
    const fam = family(p, 'pooled spot classes');
    expect(fam.flagged).toBe(0);
    expect(fam.tooLopsided).toBeGreaterThan(0);
    const md = renderPooled(p).join('\n');
    expect(md).toMatch(
      /\| nowin \| 40 \| 40 \| 4 \| \+3\.00 \| 0\.08 \| n\/a \| 20% \| watch; not tested: too lopsided for n \|/
    );
    expect(md).toContain('not tested as too lopsided for their hands');
    // shown, not hidden: the stored section keeps the row
    expect(rowOf(table(pooledForJson(p), 'cash classes').rows, '| nowin').tooLopsided).toBe(true);
  });

  it('the same row among symmetric calls is tested and flags; other actions do not lend their shape', () => {
    const p = pool(
      days(
        (j) => 2.5 + (j % 2),
        (i) => (i % 2 ? 3 : -3)
      )
    );
    const row = rowOf(table(p, 'cash classes').rows, '| nowin');
    expect(row.needHands).toBe(POOL_MIN_HANDS);
    expect(row).toMatchObject({ flagged: true });
    expect(row.tooLopsided).toBeUndefined();
    // setHandsNeeded on its own: a fold row does not take the calls' shape, and never under the floor
    const rows = poolTable([
      {
        rows: classTable([
          ...cls('a', 40, lopsided),
          ...cls('b', 40, (i) => (i % 2 ? 1 : -1)).map((x) => ({ ...x, action: 'fold' as const })),
        ]),
        excluded: [],
        top: null,
        full: false,
      },
    ]);
    setHandsNeeded(rows);
    expect(rowOf(rows, '| call | a').needHands as number).toBeGreaterThan(100);
    expect(rowOf(rows, '| fold | b').needHands).toBe(POOL_MIN_HANDS);
  });
});

describe('seven days with no leak anywhere', () => {
  // 257 classes a day: 30 with 10 to 60 decisions, 40 with 3 to 9, 80 with 0 to 4, 107 with
  // 0 or 1. A quarter of the hands carry two decisions of the class.
  const shapes: Record<string, (rng: () => number) => number> = {
    'bell-shaped': (rng) => 5 * Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng()),
    'heavy-tailed': (rng) =>
      (rng() < 0.1 ? 40 : 2) * Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng()),
    // a call: lose about 3 bb two hands in three, win about 6 bb one hand in three (true mean 0)
    'call-shaped': (rng) => (rng() < 2 / 3 ? 3 : -6) * (0.5 + rng()),
    'call-shaped, winning one hand in four': (rng) => (rng() < 0.75 ? 3 : -9) * (0.5 + rng()),
    // the shape that fooled the pooled rule before the hands-for-its-shape floor: 0.93 a report
    'lopsided, one hand in ten wins nine times the usual loss': (rng) =>
      (rng() < 0.9 ? 3 : -27) * (0.5 + rng()),
  };
  const WINDOWS = 300;
  const perDay = (c: number, rng: () => number) =>
    c < 30
      ? 10 + Math.floor(rng() * 51)
      : c < 70
        ? 3 + Math.floor(rng() * 7)
        : c < 150
          ? Math.floor(rng() * 5)
          : Math.floor(rng() * 2);
  const section = (ds: GradedDecision[]): Section => ({
    ...sectionOf('cash', []),
    decisions: ds.length,
    graded: ds.length,
    classes: classTable(ds, classKey, true),
    people: personCounts(ds),
  });

  for (const [shape, draw] of Object.entries(shapes))
    for (const format of ['every day written from Nov 29', 'six earlier-format days'])
      it(`flags under 0.12 pooled rows a report by chance (${shape} results, ${format})`, () => {
        const rng = seededRng(`pooled null ${shape}`);
        let flagged = 0;
        let tested = 0;
        let daily = 0;
        for (let w = 0; w < WINDOWS; w++) {
          const reports: Report[] = [];
          for (let i = 0; i < 7; i++) {
            const ds: GradedDecision[] = [];
            for (let c = 0; c < 257; c++) {
              const n = perDay(c, rng);
              for (let j = 0; j < n; j++) {
                const x = draw(rng);
                const hand = `w${w}d${i}c${c}-${j}`;
                ds.push(d(hand, x, `person${j % 7}`, { cls: `class${c}` }));
                if (j + 1 < n && rng() < 0.25) {
                  j += 1;
                  ds.push(d(hand, x, `person${j % 7}`, { cls: `class${c}` }));
                }
              }
            }
            const sec = section(ds);
            daily += sec.classes.filter((r) => r.n >= FLAG_MIN_N).length;
            const r = {
              start: new Date(T0 + i * DAY).toISOString(),
              end: new Date(T0 + (i + 1) * DAY).toISOString(),
              hands: 0,
              sections: [sec],
              games: [],
              flagRule: {},
            } as unknown as Report;
            reports.push(format.startsWith('six') && i < 6 ? earlierFormat(r) : r);
          }
          const fam = family(pool(reports), 'pooled spot classes');
          flagged += fam.flagged;
          tested += fam.tested;
        }
        // measured over 1,000 windows: see the changelog (bell-shaped is the highest).
        // 300 windows carry about 0.03 of sampling noise, hence 0.12 here.
        expect(flagged / WINDOWS).toBeLessThan(0.12);
        // pooling tests rows no single day can: about 30 a day reach n >= 10 here
        expect(daily / WINDOWS / 7).toBeLessThan(35);
        // the more lopsided the shape, the more hands a row needs, so the fewer rows are tested
        if (shape === 'bell-shaped')
          expect(tested / WINDOWS).toBeGreaterThan(format.startsWith('every') ? 55 : 29);
        if (shape.startsWith('lopsided')) expect(tested / WINDOWS).toBeLessThan(5);
      }, 120_000);
});

describe('the one-day report does not move', () => {
  it('pins the one-day flag results on fixed rows (the daily rule is not touched)', () => {
    const row = (
      key: string,
      n: number,
      clusters: number,
      mean: number,
      se: number,
      skew: number,
      topPersonShare: number,
      without?: ClassRow['withoutTopPerson']
    ): ClassRow => ({
      key,
      n,
      clusters,
      total: mean * n,
      mean,
      se,
      skew,
      flagged: false,
      topPersonShare,
      ...(without ? { withoutTopPerson: without } : {}),
    });
    const rows = [
      row('a', 40, 40, 2, 0.4, -0.5, 0.3),
      row('b', 25, 20, 1.2, 0.9, -1.2, 0.5),
      row('c', 30, 30, 3, 0.5, 0, 0.95, { n: 2, clusters: 2, mean: 0.1, se: 0.5 }),
      row('d', 9, 9, 5, 0.5, 0, 0.2),
      row('e', 50, 45, 0.3, 0.05, 0, 0.2),
      row('f', 20, 20, -1, 0.5, 0.4, 0.2),
      row('g', 60, 52, 0.9, 0.42, -2.5, 0.85, { n: 9, clusters: 9, mean: 2, se: 0.3, skew: 0 }),
    ];
    const previous = [row('g', 44, 40, 1.1, 0.4, -0.3, 0.4), row('b', 30, 30, 2, 0.5, 0, 0.2)];
    // the numbers below were produced by origin/main (da0b17fbad7e) on these rows
    expect(applyFlagRule('pin', [{ rows, previous: [previous] }])).toEqual({
      name: 'pin',
      tested: 6,
      cutoffP: 0.025000000000000005,
      flagged: 1,
      repeat: 0,
      onePerson: 1,
      watch: 3,
    });
    const got = rows.map((r) => [r.key, r.flagged, r.flaggedBy ?? null, r.onePerson, r.watch]);
    expect(got).toEqual([
      ['a', true, 'fdr', false, false],
      ['b', false, null, false, true],
      ['c', false, null, true, false],
      ['d', false, null, false, false],
      ['e', false, null, false, true],
      ['f', false, null, false, false],
      ['g', false, null, false, true],
    ]);
    const ps = [
      0.00004643262226296952,
      0.13505712440746392,
      7.963954213090567e-7,
      null,
      1.6873426175945758e-7,
      0.9699989818069563,
      0.05808449243180147,
    ];
    rows.forEach((r, i) => {
      if (ps[i] === null) expect(r.p).toBeNull();
      else expect(r.p as number).toBeCloseTo(ps[i] as number, 14);
    });
  });

  it('the pooled section is one header paragraph and the last section: strip both and the report is the one-day report', () => {
    const rng = seededRng('strip');
    const reports = Array.from({ length: 3 }, (_, i) =>
      reportOf(
        i,
        cls('pair', 25, () => 9 * (rng() - 0.4), `d${i}-`),
        { command: 'x', handsByBuild: {}, excludedVariants: null, options: null } as Partial<Report>
      )
    );
    const today = reports[2];
    const p = pool(reports);
    const plain = renderMarkdown(today, null, null);
    const withPooled = renderMarkdown(today, null, null, {
      header: pooledHeader(p),
      section: renderPooled(p),
    });
    expect(plain).not.toContain('pooled');
    expect(renderMarkdown(today, null, null, null)).toBe(plain);
    const lines = withPooled.split('\n');
    const head = lines.findIndex((l) => l.startsWith('**Last 7 days pooled'));
    const tail = lines.findIndex((l) => l.startsWith('## Last 7 days pooled'));
    expect(head).toBeGreaterThan(0);
    expect(tail).toBeGreaterThan(head);
    // the header is one line and its blank line; the section runs to the end of the report
    const stripped =
      [...lines.slice(0, head), ...lines.slice(head + 2, tail - 1)].join('\n') + '\n';
    expect(stripped).toBe(plain);
    // the daily flag lines are above the pooled header, untouched
    expect(lines.slice(0, head).join('\n')).toContain('Tested today, by family:');
  });

  it('what a report now stores for pooling is aggregate: counts and moments by table alias, no hand', () => {
    const ds = [...week('stored', 6)[0], d('h-two', 2, 'ann'), d('h-two', 1, 'bob')];
    const r = reportOf(0, ds);
    const row = r.sections[0].classes[0];
    expect(Object.keys(row.without!).sort()).toEqual(Object.keys(personCounts(ds)).sort());
    for (const [alias, w] of Object.entries(row.without!))
      expect(row.n - w.n).toBe(personCounts(ds)[alias]);
    expect(r.sections[0].people).toEqual(personCounts(ds));
    // the person-excluded tables carry no breakdown (they are not pooled by person)
    expect(r.sections[0].classesExcludingTopPerson.every((x) => x.without === undefined)).toBe(
      true
    );
    const p = pool([r]);
    const json = JSON.stringify({ r, pooled: pooledForJson(p) });
    for (const x of ds) expect(json).not.toContain(x.hand);
    // the stored pooled tables keep tested and marked rows only
    const thin = pool([
      reportOf(0, [...cls('big', 40, fixed(0, 2)), ...cls('thin', 3, fixed(0, 2))]),
    ]);
    expect(table(thin, 'cash classes').rows).toHaveLength(2);
    expect(table(pooledForJson(thin), 'cash classes').rows.map((x) => x.n)).toEqual([40]);
  });
});
