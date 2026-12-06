/**
 * HORSE DAILY DECISION GRADE - LAST 7 DAYS POOLED (2026-11-29).
 *
 * WHY. One day is thin. In the report for the window ending Nov 29, 2026, 5:00 AM Chicago
 * only 31 of 578 cash spot classes had the 10 decisions a row needs to be tested, one
 * person was 85% of the graded cash decisions (4 classes could be tested without that
 * person), and the report's own Limits say a leak of 1 to 2 bb per decision cannot be told
 * from luck in a day. From Nov 23 the daily rule flagged nothing that survived, which can
 * mean no leak or no power. This module pools the last POOL_DAYS daily reports so that a
 * small steady loss has enough decisions behind it to be tested.
 *
 * Pure: no network, no clock, no database, no file. It reads REPORTS, never hands: the
 * one-day rows each saved REPORT-*.json already holds (aggregates only: no card, no hand
 * id; people by table alias). So the pooled section costs no production read and the
 * owner rule on people's cards is exactly the daily grade's (nothing new is read).
 *
 * HOW A ROW IS POOLED (poolStats). From each day's saved row: n, hands (clusters), total,
 * the hand-clustered SE, the skewness and, from 2026-11-29, five moments of its hands.
 *   mean  = sum of the days' totals / sum of the days' n.
 *   SE    = the hand-clustered SE of ALL the pooled hands as one sample, centred on the
 *           pooled mean: exactly what the daily grade would compute if it were handed the
 *           seven days' hands at once. It comes from per-hand spread, never from treating
 *           seven daily means as seven equal points. The saved numbers are enough to
 *           rebuild it exactly for a day written from 2026-11-29 (the moments), for a day
 *           on which every hand of the row had one decision, and for a day of one hand.
 *   An EARLIER-FORMAT day on which a hand carried two or more decisions of the row cannot
 *           be re-centred. It is pooled as a group of its own, on its own saved SE, and only
 *           with at least POOL_OWN_SPREAD_MIN_HANDS hands; a thinner such day is left out
 *           of the row ("days" then reads "pooled of present"). These days age out: seven
 *           reports after 2026-11-29 every pooled row is the exact one-sample number.
 *   skew  = the third central moment, rebuilt the same way over the same groups.
 *   The row is then tested by the DAILY rule's own functions (oneSidedP, applyFlagRule):
 *   Student's t with the pooled degrees of freedom (sum over groups of hands - 1), the
 *   same skew correction, Benjamini-Hochberg at FLAG_FDR_Q across the pooled family, the
 *   FLAG_MIN_EFFECT_BB floor and the one-person rule. There is no repeat-day way in. One
 *   bars are STRICTER than the daily ones: a pooled row is tested only from POOL_MIN_HANDS
 *   hands, and only with POOL_SKEW_HANDS x skew^2 hands for the shape of its action group
 *   (see the two constants).
 *
 * DAY-TO-DAY DEPENDENCE. Hands of different days are different hands, so they are
 * independent clusters of one sample; nothing is averaged per day first, so a busy day
 * weighs as its hands do. A level that moves from day to day (other opponents, an option
 * switched) is spread the test counts as spread, which makes the pooled SE larger, not
 * smaller. Two dependences remain and are handled apart: the same person coming back
 * every day (the one-person rule, on the pooled share), and the overlap of consecutive
 * pooled windows (six of seven days are shared, so a pooled flag, true or false, tends to
 * stay for several reports: it is one finding, not several confirmations).
 *
 * WHICH DAYS. The windows before this one, newest first, that do not overlap and start
 * inside the POOL_DAYS x 24 h before this window's end. A report written before the flag
 * rule of 2026-11-28 does not hold the skewness, so it is pooled only in the bb/100 table;
 * the section says how many days each table pooled. A range group is pooled only on the
 * days it passed validation.
 *
 * ONE PERSON. From 2026-11-29 each row stores itself with every person excluded in turn
 * (ClassRow.without), so the pooled row's most frequent person and the row without that
 * person are exact. An earlier report stores only the share of the row's most frequent
 * person and the tables without that day's most frequent person. From those the pooled
 * share is exact when one named person is the row's most frequent person every day;
 * otherwise it is an upper bound (shown as "<="). A row over ONE_PERSON_SHARE whose
 * person-excluded numbers cannot be rebuilt honestly never flags: it shows "one person".
 *
 * FAMILIES, declared apart from the daily ones (a pooled mark changes no daily mark):
 * pooled spot classes of cash and tournaments; pooled roll-up rows; pooled range roll-up
 * rows of the groups on the days they passed; and each of those three with the most
 * frequent person of the pooled days excluded.
 *
 * EXPECTED FALSE FLAGS with no leak anywhere: Benjamini-Hochberg rejects anything in a
 * family on about FLAG_FDR_Q = 5% of reports. Simulated (7 days of 257 classes: 30 with
 * 10 to 60 decisions a day, 40 with 3 to 9, 80 with 0 to 4, 107 with 0 or 1; a quarter of
 * the hands carrying two decisions; 1,000 windows each), false pooled flags per family per
 * report: bell-shaped 0.08, heavy-tailed 0.01, call-shaped winning one hand in three 0.02,
 * one in four 0.04, lopsided (one hand in ten wins nine times the usual loss) 0.00; with
 * six earlier-format days 0.07, 0.03, 0.05, 0.04 and 0.00. Before POOL_SKEW_HANDS the
 * lopsided shape gave 0.93 on new-format days: see that constant for the cause. With it
 * no row of that shape has the hands to be tested at these sizes, which is the rule
 * working: with the 30 busy classes eight times as busy, 30 rows of that shape are tested
 * again and 0.08 a report flag by chance (300 windows).
 * HorseDailyDecisionGradePooled.test.ts pins "under 0.12 per family per report over 300
 * windows" for all five shapes in both formats (300 windows carry about 0.03 of noise).
 *
 * NEVER call the Horses "bots".
 */
import {
  FLAG_FDR_Q,
  FLAG_MIN_EFFECT_BB,
  FLAG_MIN_N,
  ONE_PERSON_SHARE,
  TOP_CLASSES,
  aboveWatchBar,
  applyFlagRule,
  chicagoStamp,
  rangeGroupGraded,
  selfCheckLine,
  takeCells,
  versusLines,
  TAKE_HEADERS,
  VERSUS_NOTE,
  type ClassRow,
  type FlagFamily,
  type HouseTake,
  type Pool,
  type Report,
  type Stat,
  type Tested,
  type Versus,
} from './HorseDailyDecisionGrade.js';

/** How many daily windows the pooled section covers, this one included. */
export const POOL_DAYS = 7;
/**
 * A pooled row is tested only with at least this many hands (the daily rule: FLAG_MIN_N
 * decisions). STRICTER than the daily bar, never looser: a pooled family holds about a
 * hundred rows of 10 to 20 hands (the classes too thin to test on any one day), and a call
 * that wins one hand in three shows no win at all in 12 hands about once in 130 rows, which
 * reads as a certain loss. Simulated with no leak, false pooled flags per family per
 * report at the daily floor of 10 against this floor: calls winning one hand in three 0.37
 * against 0.02, one in four 1.85 against 0.04. A row under the floor is never flagged; it
 * shows "watch" when it is beyond the earlier bar.
 */
export const POOL_MIN_HANDS = 30;
/**
 * TOO LOPSIDED FOR ITS HANDS (Cochran's rule for the normal approximation of a mean). A
 * pooled row is tested only with at least POOL_SKEW_HANDS x skew^2 hands (and never under
 * POOL_MIN_HANDS), where "skew" is the more negative of the row's own skewness and the
 * skewness of its ACTION GROUP: the hands-weighted mean of the skewness of every pooled
 * row of the same table with the same action (all calls, all folds, ...). A mean of
 * shapes, not of raw moments, so the row with the biggest pots does not dictate it.
 *
 * Why the group and not the row alone. The skew correction of the p-value reads the row's
 * own skewness, and that is blind exactly where it matters: a row of a lopsided result
 * (one hand in ten wins nine times the usual loss) that happens to hold NO won hand is a
 * tight cluster of small losses, own skewness about 0, and reads as a certain loss.
 * Measured with no leak over 300 simulated windows: 284 pooled rows of that shape flagged,
 * 261 of them rows without a single won hand (every tested row without one flagged), their
 * median own skewness -0.08 where the tested rows' median was -3.28. What a won hand looks
 * like can only be learned from the rows that have one, so the shape is taken from the
 * whole action group. A row with too few hands for that shape is not tested: it shows "not
 * tested: too lopsided for n" (with "watch" when it is beyond the earlier bar) and never
 * flags. Stricter than the daily rule, never looser, and only in the pooled families.
 */
export const POOL_SKEW_HANDS = 25;

// ─────────────────────────────────────────────────────────────────────────────
// Pooling one row
// ─────────────────────────────────────────────────────────────────────────────

/** One day of one row, as a saved report holds it. */
export interface DayStat {
  n: number;
  clusters: number;
  total: number;
  se: number | null;
  skew?: number | null;
  moments?: Stat['moments'];
}

/**
 * A pooled row. `clusters` is the pooled degrees of freedom + 1 (what the daily p-value
 * reads as "hands"); `hands` is the real number of hands pooled.
 */
export interface PooledStat extends Stat {
  hands: number;
  /** days on which the row had a graded decision */
  days: number;
  /** of those, the days that went into the numbers (see pooledDays) */
  daysPooled: number;
  /** sum of squared and of cubed per-hand residuals behind `se` and `skew` (absent with no SE) */
  spread?: [number, number];
}

/**
 * A day of a report written before 2026-11-29 on which some hand of the row carried more
 * than one decision cannot be re-centred (its moments were not stored). It is pooled on
 * its own spread, and only when it has at least this many hands of the row: the daily
 * rule's own minimum sample, so no pooled SE leans on a spread taken from a handful of
 * hands (on a day with no won pot, the spread of two or three hands of a call is close to
 * nothing, which would read as certainty).
 */
export const POOL_OWN_SPREAD_MIN_HANDS = 10;

/** Every hand of the day is known well enough to re-centre it on the pooled mean. */
const recentres = (d: DayStat): boolean =>
  d.clusters <= 1 || d.n === d.clusters || d.moments !== undefined;

export const dayStat = (s: Tested & { total?: number; moments?: Stat['moments'] }): DayStat => ({
  n: s.n,
  clusters: s.clusters,
  total: s.total ?? s.mean * s.n,
  se: s.se,
  skew: s.skew,
  ...(s.moments ? { moments: s.moments } : {}),
});

/**
 * The days that go into a pooled row. A row present on one day only is that day. Otherwise:
 * every day that can be re-centred, plus the earlier-format days of at least
 * POOL_OWN_SPREAD_MIN_HANDS hands; and a single hand that would be a group of its own
 * beside such days is left out (one hand has no spread).
 */
export function pooledDays<T extends DayStat>(days: readonly T[]): T[] {
  const present = days.filter((d) => d.n > 0);
  if (present.length <= 1) return present;
  const usable = present.filter(
    (d) => recentres(d) || (d.clusters >= POOL_OWN_SPREAD_MIN_HANDS && d.se !== null)
  );
  const own = usable.filter((d) => !recentres(d));
  const hands = usable.filter(recentres).reduce((a, d) => a + d.clusters, 0);
  return hands === 1 && own.length > 0 ? own : usable;
}

/**
 * Pool one row over its days.
 *
 * The days that can be re-centred are ONE sample of hands, centred on its own mean: for a
 * hand with c decisions and total s the residual is s - mean x c, exactly what
 * clusteredStat computes when it is handed all those hands at once. From a day's saved row
 * (its own mean m_d, residuals r) the re-centred sums are, with e = m_d - mean:
 *   sum r'^2 = sum r^2 + 2 e sum(r c) + e^2 sum(c^2)
 *   sum r'^3 = sum r^3 + 3 e sum(r^2 c) + 3 e^2 sum(r c^2) + e^3 sum(c^3)
 * sum r^2 comes back from the day's SE and sum r^3 from its skewness; the other sums are
 * the day's `moments`, or known outright where every hand has one decision, or where the
 * day is one hand. An earlier-format day that cannot be re-centred is a group of its own,
 * on its own spread. Variance of the pooled total = sum over groups of
 * hands / (hands - 1) x sum r^2; degrees of freedom = sum over groups of (hands - 1).
 */
export function poolStats(days: readonly DayStat[]): PooledStat {
  const present = days.filter((d) => d.n > 0);
  const used = pooledDays(days);
  let n = 0;
  let total = 0;
  let hands = 0;
  for (const d of used) {
    n += d.n;
    total += d.total;
    hands += d.clusters;
  }
  const sums = (d: DayStat): [number, number] => {
    if (d.clusters < 2 || d.se === null) return [0, 0];
    const ss = (Math.pow(d.se * d.n, 2) * (d.clusters - 1)) / d.clusters;
    return [ss, (d.skew ?? 0) * d.clusters * Math.pow(ss / d.clusters, 1.5)];
  };
  let variance = 0; // of the pooled total
  let ss = 0;
  let s3 = 0;
  let df = 0;
  const one = used.filter(recentres);
  const k = one.reduce((a, d) => a + d.clusters, 0);
  if (k >= 2) {
    const mean = one.reduce((a, d) => a + d.total, 0) / one.reduce((a, d) => a + d.n, 0);
    let q = 0;
    let c = 0;
    for (const d of one) {
      const [r2, r3] = sums(d);
      const [c2, rc, r2c, rc2, c3] =
        d.clusters <= 1
          ? [d.n * d.n, 0, 0, 0, d.n * d.n * d.n]
          : (d.moments ?? [d.clusters, 0, r2, 0, d.clusters]);
      const e = d.total / d.n - mean;
      q += r2 + 2 * e * rc + e * e * c2;
      c += r3 + 3 * e * r2c + 3 * e * e * rc2 + e * e * e * c3;
    }
    q = Math.max(q, 0);
    variance += (k / (k - 1)) * q;
    ss += q;
    s3 += c;
    df += k - 1;
  }
  for (const d of used.filter((x) => !recentres(x))) {
    const [r2, r3] = sums(d);
    variance += (d.clusters / (d.clusters - 1)) * r2;
    ss += r2;
    s3 += r3;
    df += d.clusters - 1;
  }
  const mean = n > 0 ? total / n : 0;
  const base = { n, total, mean, hands, days: present.length, daysPooled: used.length };
  if (df < 1) return { ...base, clusters: Math.min(hands, 1), se: null };
  return {
    ...base,
    clusters: df + 1,
    se: Math.sqrt(variance) / n,
    skew: ss > 0 ? s3 / hands / Math.pow(ss / hands, 1.5) : null,
    spread: [ss, s3],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Pooling one table
// ─────────────────────────────────────────────────────────────────────────────

/** One table of one day's report. */
export interface DayTable {
  rows: readonly ClassRow[];
  /** the same table with that day's most frequent person excluded */
  excluded: readonly ClassRow[];
  /** that day's most frequent person (the one `excluded` leaves out) */
  top: string | null;
  /** written from 2026-11-29: every row of `rows` stores itself without each person */
  full: boolean;
}

export interface PooledRow extends ClassRow {
  hands: number;
  days: number;
  daysPooled: number;
  /** the row's most frequent person over the pooled days; null when the saved reports cannot name one */
  topPersonAlias: string | null;
  /** topPersonShare is an upper bound (an earlier report stores no alias with the row) */
  shareIsBound?: boolean;
  /** sum of squared and of cubed per-hand residuals (PooledStat.spread) */
  spread?: [number, number];
  /** the skewness the hands floor is taken from: the more negative of the row's own and its action group's */
  shapeSkew?: number;
  /** hands this row needs to be tested: max(POOL_MIN_HANDS, POOL_SKEW_HANDS x shapeSkew^2) */
  needHands?: number;
  /** POOL_MIN_HANDS hands or more, but too few for its shape: not tested, never a flag */
  tooLopsided?: boolean;
}

/** The action of a row's key: spot class "game pool | street | situation | action | hand", roll-up "game pool | street | action". */
const actionOf = (key: string): string => {
  const parts = key.split(' | ');
  return parts.length >= 5 ? parts[3] : parts.length === 3 ? parts[2] : key;
};

/**
 * Set each row's shape skewness and the hands it needs (POOL_SKEW_HANDS above) from the
 * action groups of ONE table.
 */
export function setHandsNeeded(
  rows: readonly PooledRow[],
  minHands: number = POOL_MIN_HANDS
): void {
  // hands-weighted mean of the rows' own skewness: a shape, so free of the rows' stakes
  const groups = new Map<string, [number, number]>();
  for (const r of rows) {
    if (!r.spread || r.skew === null || r.skew === undefined) continue;
    const g =
      groups.get(actionOf(r.key)) ?? groups.set(actionOf(r.key), [0, 0]).get(actionOf(r.key))!;
    g[0] += r.hands * r.skew;
    g[1] += r.hands;
  }
  for (const r of rows) {
    const g = groups.get(actionOf(r.key));
    const group = g && g[1] > 0 ? g[0] / g[1] : 0;
    r.shapeSkew = Math.min(0, r.skew ?? 0, group);
    r.needHands = Math.max(minHands, Math.ceil(POOL_SKEW_HANDS * r.shapeSkew * r.shapeSkew));
  }
}

interface DayPeople {
  /** this person's decisions in the row that day, and the row without them */
  known: Map<string, { count: number; without: DayStat }>;
  /** every person of the row is in `known` */
  complete: boolean;
  /** the decisions of the row's most frequent person that day */
  topCount: number;
}

const NOTHING: DayStat = { n: 0, clusters: 0, total: 0, se: null };

function dayPeople(row: ClassRow, excluded: ClassRow | undefined, top: string | null): DayPeople {
  const known = new Map<string, { count: number; without: DayStat }>();
  if (row.without) {
    let topCount = 0;
    for (const [alias, w] of Object.entries(row.without)) {
      known.set(alias, { count: row.n - w.n, without: dayStat(w) });
      topCount = Math.max(topCount, row.n - w.n);
    }
    return { known, complete: true, topCount };
  }
  if (top !== null) {
    const without = excluded ? dayStat(excluded) : NOTHING;
    known.set(top, { count: row.n - without.n, without });
  }
  return { known, complete: false, topCount: Math.round(row.topPersonShare * row.n) };
}

const tested = (s: PooledStat): Tested => ({
  n: s.n,
  clusters: s.clusters,
  mean: s.mean,
  se: s.se,
  skew: s.skew,
});

/**
 * Pool one table over its days (null = that day is not pooled for this table). Rows come
 * back largest pooled total first, unmarked: the caller decides the family.
 */
export function poolTable(days: ReadonlyArray<DayTable | null>): PooledRow[] {
  type Entry = DayStat & { row: ClassRow; people: DayPeople };
  const byKey = new Map<string, Entry[]>();
  for (const t of days) {
    if (!t) continue;
    const excluded = new Map(t.excluded.map((r) => [r.key, r]));
    for (const row of t.rows) {
      if (!(row.n > 0)) continue;
      const entry: Entry = {
        ...dayStat(row),
        row,
        people: dayPeople(row, excluded.get(row.key), t.top),
      };
      (byKey.get(row.key) ?? byKey.set(row.key, []).get(row.key)!).push(entry);
    }
  }
  const rows: PooledRow[] = [];
  for (const [key, entries] of byKey) {
    const used = pooledDays(entries);
    if (used.length === 0) continue; // only earlier-format days too thin to pool
    const stat = poolStats(used);
    // the row's most frequent person over the days pooled
    const counts = new Map<string, number>();
    let upper = 0;
    for (const e of used) {
      upper += e.people.topCount;
      for (const [alias, k] of e.people.known)
        counts.set(alias, (counts.get(alias) ?? 0) + k.count);
    }
    let best: string | null = null;
    for (const [alias, c] of counts)
      if (
        c > 0 &&
        (best === null || c > counts.get(best)! || (c === counts.get(best) && alias < best))
      )
        best = alias;
    const everyDay = (alias: string) =>
      used.every((e) => e.people.complete || e.people.known.has(alias));
    const exact =
      used.every((e) => e.people.complete) ||
      (best !== null && everyDay(best) && counts.get(best) === upper);
    const share =
      stat.n === 0 ? 0 : (exact ? (best === null ? 0 : counts.get(best)!) : upper) / stat.n;
    const row: PooledRow = {
      key,
      n: stat.n,
      clusters: stat.clusters,
      total: stat.total,
      mean: stat.mean,
      se: stat.se,
      skew: stat.skew,
      flagged: false,
      topPersonShare: share,
      hands: stat.hands,
      days: entries.length,
      daysPooled: used.length,
      topPersonAlias: exact ? best : null,
      ...(stat.spread ? { spread: stat.spread } : {}),
    };
    if (!exact) row.shareIsBound = true;
    if (share > ONE_PERSON_SHARE)
      row.withoutTopPerson =
        exact && best !== null
          ? tested(poolStats(used.map((e) => e.people.known.get(best!)?.without ?? dayStat(e.row))))
          : null;
    rows.push(row);
  }
  return rows.sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}

/**
 * Each day's table with one person excluded. A day written from 2026-11-29 holds every row
 * without each person. An earlier day holds only the table without its own most frequent
 * person: it is used when that is the same person and left out (null) otherwise.
 */
export function withoutPerson(
  days: ReadonlyArray<DayTable | null>,
  alias: string
): Array<DayTable | null> {
  return days.map((t) => {
    if (!t) return null;
    if (!t.full)
      return t.top === alias ? { rows: t.excluded, excluded: [], top: null, full: false } : null;
    const saved = new Map((t.top === alias ? t.excluded : []).map((r) => [r.key, r]));
    const rows: ClassRow[] = [];
    for (const r of t.rows) {
      const w = r.without?.[alias];
      if (!w)
        rows.push(r); // the person is not in this row: the row as it is
      else if (saved.has(r.key)) rows.push(saved.get(r.key)!);
      else if (w.n > 0)
        rows.push({
          key: r.key,
          n: w.n,
          clusters: w.clusters,
          total: w.mean * w.n,
          mean: w.mean,
          se: w.se,
          skew: w.skew,
          ...(w.moments ? { moments: w.moments } : {}),
          flagged: false,
          // who is left in the row is not stored: assume the worst, one person
          topPersonShare: 1,
        });
    }
    return { rows, excluded: [], top: null, full: false };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// The pooled section
// ─────────────────────────────────────────────────────────────────────────────

export type PooledGroupName = 'cash' | 'tournament' | 'range';

export interface PooledWindow {
  start: string;
  end: string;
  hands: number;
  /** pooled in the graded tables (false: only in the bb/100 table) */
  graded: boolean;
}

export interface PooledTop {
  alias: string;
  /** that person's graded decisions over the pooled days (at least this many when not exact) */
  n: number;
  graded: number;
  exact: boolean;
}

export interface PooledTable {
  id: string;
  group: PooledGroupName;
  kind: 'classes' | 'rollup' | 'overall';
  /** days pooled for this table */
  days: number;
  rows: PooledRow[];
  /** days on which the group's most frequent person could be excluded */
  excludedDays: number;
  excluded: PooledRow[];
}

export interface PooledGameRow {
  game: string;
  pool: Pool;
  hands: number;
  days: number;
  persons: PooledStat;
  horses: PooledStat;
  /**
   * The house take and the results before it (2026-11-29), pooled over the days of the row
   * whose saved report holds them: `days` of the row's days, `hands` hands. Absent when no
   * pooled day holds them. A report written before does not, and is never re-read from
   * production, so until seven such reports exist this covers fewer days than the row.
   */
  take?: HouseTake<PooledStat> & { days: number; hands: number };
  /**
   * Horses against people over the same days as `take` (see Versus), with `after`: people
   * after the house take over those days only, so it sits beside the transfer like for like.
   */
  versus?: Versus<PooledStat> & { after: PooledStat };
}

export interface PooledFamily extends FlagFamily {
  /** rows of POOL_MIN_HANDS hands or more left untested as too lopsided for their hands */
  tooLopsided: number;
}

export interface Pooled {
  wantedDays: number;
  /** this report's window first, then the earlier ones, newest first */
  windows: PooledWindow[];
  gradedDays: number;
  gameDays: number;
  top: Partial<Record<PooledGroupName, PooledTop | null>>;
  families: PooledFamily[];
  tables: PooledTable[];
  games: PooledGameRow[];
}

/** What a report stores of its pooled section: everything, with the tables cut to tested and marked rows. */
export type PooledSaved = Pooled;

/**
 * This report and the saved reports that make its pooled window: newest first, each
 * ending at or before the next one starts (an overlapping report is skipped) and starting
 * no earlier than POOL_DAYS x 24 h before this window ends.
 */
export function poolWindows(today: Report, saved: readonly Report[]): Report[] {
  const floor = Date.parse(today.end) - POOL_DAYS * 86_400_000 - 1000;
  const out = [today];
  let cursor = Date.parse(today.start);
  const earlier = saved
    .filter((r) => Date.parse(r.start) >= floor && Date.parse(r.end) <= cursor + 1000)
    // two saved reports of the same window: the one that can be tested (it holds the
    // skewness) is taken, otherwise the one given first
    .sort(
      (a, b) =>
        Date.parse(b.end) - Date.parse(a.end) ||
        Date.parse(a.start) - Date.parse(b.start) ||
        Number(holdsSkew(b)) - Number(holdsSkew(a))
    );
  for (const r of earlier) {
    if (out.length >= POOL_DAYS) break;
    if (Date.parse(r.end) > cursor + 1000) continue;
    out.push(r);
    cursor = Date.parse(r.start);
  }
  return out;
}

/** A report whose rows can be pooled and tested: written under the flag rule, so it holds the skewness. */
export const holdsSkew = (r: Report): boolean => r.flagRule !== undefined;

const G1_ALL = 'ALL G1 (postflop + preflop_closing)';
const G2_ALL = 'ALL G2 (preflop_r1)';

interface Source {
  id: string;
  group: PooledGroupName;
  kind: PooledTable['kind'];
  family: 'spot classes' | 'roll-up rows' | 'range';
  pick: (r: Report) => DayTable | null;
}

function sources(): Source[] {
  const out: Source[] = [];
  for (const name of ['cash', 'tournament'] as const) {
    const sec = (r: Report) => r.sections.find((s) => s.name === name) ?? null;
    out.push(
      {
        id: `${name} classes`,
        group: name,
        kind: 'classes',
        family: 'spot classes',
        pick: (r) => {
          const s = sec(r);
          return s
            ? {
                rows: s.classes,
                excluded: s.classesExcludingTopPerson,
                top: s.topPerson?.alias ?? null,
                full: s.people !== undefined,
              }
            : null;
        },
      },
      {
        id: `${name} rollup`,
        group: name,
        kind: 'rollup',
        family: 'roll-up rows',
        pick: (r) => {
          const s = sec(r);
          return s
            ? {
                rows: s.rollup,
                excluded: s.rollupExcludingTopPerson,
                top: s.topPerson?.alias ?? null,
                full: s.people !== undefined,
              }
            : null;
        },
      }
    );
  }
  for (const g of ['G1', 'G2'] as const) {
    const all = g === 'G1' ? G1_ALL : G2_ALL;
    // a group is pooled only on the days it passed validation (G1 from 2026-12-05: on the
    // days at least one of its games passed alone; the day's rows hold those games only)
    const passed = (r: Report) =>
      rangeGroupGraded(r.range?.validation.find((v) => v.group.startsWith(g))) ? r.range! : null;
    out.push(
      {
        id: `range ${g} overall`,
        group: 'range',
        kind: 'overall',
        family: 'range',
        pick: (r) => {
          const x = passed(r);
          return x
            ? {
                rows: x.overall.filter((y) => y.key === all),
                excluded: x.overall
                  .filter((y) => y.key === `ALL ${g}, most frequent person excluded`)
                  .map((y) => ({ ...y, key: all })),
                top: x.topPerson?.alias ?? null,
                full: x.people !== undefined,
              }
            : null;
        },
      },
      {
        id: `range ${g} rollup`,
        group: 'range',
        kind: 'rollup',
        family: 'range',
        pick: (r) => {
          const x = passed(r);
          return x
            ? {
                rows: g === 'G1' ? x.rollupG1 : x.rollupG2,
                excluded: g === 'G1' ? x.rollupG1ExcludingTopPerson : x.rollupG2ExcludingTopPerson,
                top: x.topPerson?.alias ?? null,
                full: x.people !== undefined,
              }
            : null;
        },
      }
    );
  }
  return out;
}

/** The most frequent person of a group over the pooled days, from the saved per-day counts. */
function windowTop(
  days: ReadonlyArray<{
    graded: number;
    top: { alias: string; n: number } | null;
    people?: Record<string, number>;
  } | null>
): PooledTop | null {
  const counts = new Map<string, number>();
  let graded = 0;
  let exact = true;
  for (const d of days) {
    if (!d) continue;
    graded += d.graded;
    if (d.people) {
      for (const [alias, n] of Object.entries(d.people))
        counts.set(alias, (counts.get(alias) ?? 0) + n);
    } else {
      // an earlier report names only that day's most frequent person
      if (d.graded > 0) exact = false;
      if (d.top) counts.set(d.top.alias, (counts.get(d.top.alias) ?? 0) + d.top.n);
    }
  }
  let best: [string, number] | null = null;
  for (const e of counts)
    if (!best || e[1] > best[1] || (e[1] === best[1] && e[0] < best[0])) best = e;
  return best && best[1] > 0 ? { alias: best[0], n: best[1], graded, exact } : null;
}

/**
 * The pooled section of `today`'s report: `today` with the saved reports of its window
 * (pass every candidate; poolWindows chooses). Sets the pooled marks on its own rows only.
 */
export function poolReports(
  today: Report,
  saved: readonly Report[],
  /** the hands floor of a tested pooled row (tests and the simulation move it; the report never does) */
  minHands: number = POOL_MIN_HANDS
): Pooled {
  const windows = poolWindows(today, saved);
  const graded = windows.filter(holdsSkew);
  const top: Pooled['top'] = {
    cash: windowTop(
      graded.map((r) => {
        const s = r.sections.find((x) => x.name === 'cash');
        return s ? { graded: s.graded, top: s.topPerson, people: s.people } : null;
      })
    ),
    tournament: windowTop(
      graded.map((r) => {
        const s = r.sections.find((x) => x.name === 'tournament');
        return s ? { graded: s.graded, top: s.topPerson, people: s.people } : null;
      })
    ),
  };
  const ranged = graded.some((r) => r.range);
  if (ranged)
    top.range = windowTop(
      graded.map((r) =>
        r.range ? { graded: r.range.graded, top: r.range.topPerson, people: r.range.people } : null
      )
    );
  const tables: PooledTable[] = [];
  const families = new Map<string, PooledRow[][]>();
  const add = (name: string, rows: PooledRow[]) =>
    (families.get(name) ?? families.set(name, []).get(name)!).push(rows);
  for (const src of sources()) {
    if (src.group === 'range' && !ranged) continue;
    const days = graded.map(src.pick);
    const who = top[src.group] ?? null;
    const less = who ? withoutPerson(days, who.alias) : [];
    const table: PooledTable = {
      id: src.id,
      group: src.group,
      kind: src.kind,
      days: days.filter((t) => t !== null).length,
      rows: poolTable(days),
      excludedDays: less.filter((t) => t !== null).length,
      excluded: poolTable(less),
    };
    tables.push(table);
    const family =
      src.family === 'range'
        ? 'pooled range grade roll-up rows (groups on the days they passed validation)'
        : `pooled ${src.family}`;
    add(family, table.rows);
    add(`${family}, most frequent person of the pooled days excluded`, table.excluded);
  }
  const games = new Map<
    string,
    { game: string; pool: Pool; hands: number; p: Stat[]; h: Stat[]; takes: TakeDay[] }
  >();
  for (const r of windows)
    for (const g of r.games) {
      const key = `${g.pool}|${g.game}`;
      const x =
        games.get(key) ??
        games.set(key, { game: g.game, pool: g.pool, hands: 0, p: [], h: [], takes: [] }).get(key)!;
      x.hands += g.hands;
      x.p.push(g.persons);
      x.h.push(g.horses);
      if (g.take)
        x.takes.push({ hands: g.hands, take: g.take, versus: g.versus, after: g.persons });
    }
  return {
    wantedDays: POOL_DAYS,
    windows: windows.map((r) => ({
      start: r.start,
      end: r.end,
      hands: r.hands,
      graded: holdsSkew(r),
    })),
    gradedDays: graded.length,
    gameDays: windows.length,
    top,
    // spot classes, roll-ups, then the person-excluded view of each, as the daily header lists them
    families: [...families]
      .sort((a, b) => Number(a[0].includes('excluded')) - Number(b[0].includes('excluded')) || 0)
      .map(([name, rows]) => {
        for (const t of rows) setHandsNeeded(t, minHands);
        const enough = (x: PooledRow) => x.hands >= (x.needHands ?? minHands);
        const family: PooledFamily = {
          ...applyFlagRule(
            name,
            rows.map((r) => ({ rows: r.filter(enough) }))
          ),
          tooLopsided: 0,
        };
        // under its floor: not tested, never a flag, still shown when beyond the earlier bar
        for (const r of rows.flat())
          if (!enough(r)) {
            r.p = null;
            r.flagged = false;
            r.onePerson = false;
            r.watch = aboveWatchBar(r);
            if (r.watch) family.watch += 1;
            if (r.hands >= minHands) {
              r.tooLopsided = true;
              family.tooLopsided += 1;
            }
          }
        return family;
      }),
    tables,
    games: [...games.values()]
      .map((g) => ({
        game: g.game,
        pool: g.pool,
        hands: g.hands,
        days: g.p.length,
        persons: poolStats(g.p.map(dayStat)),
        horses: poolStats(g.h.map(dayStat)),
        ...(g.takes.length ? { take: poolTake(g.takes) } : {}),
        ...(g.takes.length && g.takes.every((d) => d.versus)
          ? { versus: poolVersus(g.takes) }
          : {}),
      }))
      .sort((a, b) => a.pool.localeCompare(b.pool) || a.game.localeCompare(b.game)),
  };
}

interface TakeDay {
  hands: number;
  take: HouseTake;
  versus?: Versus;
  /** people after the house take that day */
  after?: Stat;
}

/**
 * "Horses against people" of one results row over the days that hold it. Every number is
 * pooled by poolStats from the day's saved statistic, as one sample of hands. A person's
 * "without" is pooled from that person's own "without" on the days the person played and
 * from the whole side on the days the person did not, so the most frequent person of the
 * pooled days is left out exactly, whoever was the most frequent on any one day.
 */
export function poolVersus(days: readonly TakeDay[]): NonNullable<PooledGameRow['versus']> {
  const of = (pick: (d: TakeDay) => Stat | undefined) =>
    poolStats(days.flatMap((d) => (pick(d) ? [dayStat(pick(d)!)] : [])));
  const entered = days.every((d) => d.versus?.entered);
  const people: Versus<PooledStat>['people'] = {};
  for (const alias of [...new Set(days.flatMap((d) => Object.keys(d.versus?.people ?? {})))].sort())
    people[alias] = {
      own: of((d) => d.versus?.people[alias]?.own),
      without: of((d) => d.versus?.people[alias]?.without ?? d.take.persons.before),
      ...(entered
        ? {
            withoutEntered: of(
              (d) => d.versus?.people[alias]?.withoutEntered ?? d.versus?.entered?.seats
            ),
          }
        : {}),
    };
  return {
    perHand: of((d) => d.versus?.perHand),
    ...(entered
      ? {
          entered: {
            seats: of((d) => d.versus?.entered?.seats),
            perHand: of((d) => d.versus?.entered?.perHand),
          },
        }
      : {}),
    people,
    after: of((d) => d.after),
  };
}

/**
 * The house take of one results row over the days that hold it. Chips borne and the
 * self-check counts add; each side's result before the take is pooled by poolStats from
 * the day's saved Stat (n, hands, total, SE, and the moments where a hand has more than
 * one seat of the side), exactly as the after-take column is.
 */
export function poolTake(days: readonly TakeDay[]): NonNullable<PooledGameRow['take']> {
  const side = (pick: (t: HouseTake) => HouseTake['persons']) => ({
    rakeBb: days.reduce((a, d) => a + pick(d.take).rakeBb, 0),
    jackpotBb: days.reduce((a, d) => a + pick(d.take).jackpotBb, 0),
    before: poolStats(days.map((d) => dayStat(pick(d.take).before))),
  });
  return {
    days: days.length,
    hands: days.reduce((a, d) => a + d.hands, 0),
    balanced: days.reduce((a, d) => a + d.take.balanced, 0),
    missedBb: days.reduce((a, d) => a + d.take.missedBb, 0),
    handsWithTake: days.reduce((a, d) => a + d.take.handsWithTake, 0),
    persons: side((t) => t.persons),
    horses: side((t) => t.horses),
  };
}

const marked = (r: ClassRow): boolean => r.flagged || !!r.onePerson || !!r.watch;

/** The pooled section as the report's JSON keeps it: the tables cut to tested and marked rows. */
export function pooledForJson(p: Pooled): PooledSaved {
  const keep = (rows: PooledRow[]) =>
    rows.filter((r) => marked(r) || r.tooLopsided || (r.p !== null && r.p !== undefined));
  return {
    ...p,
    tables: p.tables.map((t) => ({ ...t, rows: keep(t.rows), excluded: keep(t.excluded) })),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Rendering
// ─────────────────────────────────────────────────────────────────────────────

const f1 = (x: number) => (x >= 0 ? '+' : '') + x.toFixed(1);
const f2 = (x: number) => (x >= 0 ? '+' : '') + x.toFixed(2);
const se = (x: number | null) => (x === null ? 'n/a' : x.toFixed(2));
const pct = (x: number) => `${Math.round(100 * x)}%`;
const pv = (p: number | null | undefined): string =>
  p === null || p === undefined ? 'n/a' : p < 0.0001 ? '<0.0001' : p.toFixed(4);
const LOPSIDED = 'not tested: too lopsided for n';
const mark = (r: PooledRow): string =>
  r.flagged
    ? 'YES'
    : r.onePerson
      ? 'one person'
      : r.watch
        ? r.tooLopsided
          ? `watch; ${LOPSIDED}`
          : 'watch'
        : r.tooLopsided
          ? LOPSIDED
          : 'no';
const share = (r: PooledRow): string => `${r.shareIsBound ? '<=' : ''}${pct(r.topPersonShare)}`;
const daysOf = (r: PooledRow): string =>
  r.daysPooled === r.days ? `${r.days}` : `${r.daysPooled} of ${r.days}`;
const span = (w: { start: string; end: string }): string =>
  `${chicagoStamp(Date.parse(w.start))} to ${chicagoStamp(Date.parse(w.end))}`;
const familyLine = (f: PooledFamily): string =>
  `${f.name}: ${f.tested} tested, ${f.cutoffP === null ? 'the false-discovery bar rejects none' : `false-discovery bar p <= ${pv(f.cutoffP)}`}, flagged ${f.flagged}, one person ${f.onePerson}, watch ${f.watch}, not tested as too lopsided for their hands ${f.tooLopsided}`;

/** The pooled rule in one paragraph: printed in the report header, apart from the daily rule. */
export function pooledHeader(p: Pooled): string[] {
  const flagged = p.families.reduce((a, f) => a + f.flagged, 0);
  return [
    `**Last ${POOL_DAYS} days pooled: a separate family of flags.** The last section of this report pools this window with the saved reports of the windows before it (${p.gradedDays} of ${POOL_DAYS} days pooled for the graded tables). A pooled row is tested by the daily rule's own test, from ${POOL_MIN_HANDS} hands (the daily rule: ${FLAG_MIN_N} decisions): the same one-sided p-value and skew correction, a Benjamini-Hochberg false-discovery rate of ${Math.round(100 * FLAG_FDR_Q)}% across every row tested in its pooled family, at least ${FLAG_MIN_EFFECT_BB} bb per decision, and the same one-person rule (over ${pct(ONE_PERSON_SHARE)} against one person over the pooled days). There is no repeat-day way in. The pooled families are declared apart from the daily ones: a pooled mark changes no daily mark above, and no daily mark changes a pooled one. Pooled flags in this report: ${flagged}.`,
    '',
  ];
}

function markedTable(
  tables: ReadonlyArray<[string, readonly PooledRow[]]>,
  none: string
): string[] {
  const out = [
    '| table | row | n | hands | days | mean bb | SE | p (one-sided) | top person share | pooled mark |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  let any = false;
  for (const [name, rows] of tables)
    for (const r of [...rows]
      .filter(marked)
      .sort((x, y) => (x.p ?? 1) - (y.p ?? 1) || x.key.localeCompare(y.key))) {
      any = true;
      out.push(
        `| ${name} | ${r.key} | ${r.n} | ${r.hands} | ${daysOf(r)} | ${f2(r.mean)} | ${se(r.se)} | ${pv(r.p)} | ${share(r)} | ${mark(r)} |`
      );
    }
  if (!any) out.push(`| - | ${none} | - | - | - | - | - | - | - | - |`);
  return out;
}

function rowTable(
  rows: readonly PooledRow[],
  head: string,
  /** the same rows with the group's most frequent person excluded, to show beside each row */
  beside: { alias: string; rows: readonly PooledRow[] } | null,
  none: string
): string[] {
  const out = [
    `| # | ${head} | n | hands | days | total bb | mean bb | SE | p (one-sided) | top person share | pooled mark |${beside ? ` ${beside.alias} excluded: n (days), mean ± SE, p, mark |` : ''}`,
    `|---|---|---|---|---|---|---|---|---|---|---|${beside ? '---|' : ''}`,
  ];
  if (rows.length === 0)
    out.push(`| - | ${none} | 0 | 0 | - | - | - | - | - | - | - |${beside ? ' - |' : ''}`);
  const less = new Map((beside?.rows ?? []).map((r) => [r.key, r]));
  rows.forEach((r, i) => {
    const e = less.get(r.key);
    out.push(
      `| ${i + 1} | ${r.key} | ${r.n} | ${r.hands} | ${daysOf(r)} | ${f1(r.total)} | ${f2(r.mean)} | ${se(r.se)} | ${pv(r.p)} | ${share(r)} | ${mark(r)} |${
        beside
          ? ` ${e ? `${e.n} (days ${daysOf(e)}), ${f2(e.mean)} ± ${se(e.se)}, p ${pv(e.p)}, ${mark(e)}` : 'no decision left'} |`
          : ''
      }`
    );
  });
  return out;
}

const bb100 = (s: PooledStat) =>
  s.n === 0
    ? 'n 0'
    : `${f1(100 * s.mean)} ± ${s.se === null ? 'n/a' : (100 * s.se).toFixed(1)} (n ${s.n})`;

/** The "Last 7 days pooled" section, the last thing in the report. */
export function renderPooled(p: Pooled): string[] {
  const L: string[] = [];
  const table = (id: string) => p.tables.find((t) => t.id === id);
  const first = p.windows[p.windows.length - 1];
  L.push(`## Last ${POOL_DAYS} days pooled (a separate family from the daily flags)`, '');
  L.push(
    `Pooled window: ${chicagoStamp(Date.parse(first.start))} to ${chicagoStamp(Date.parse(p.windows[0].end))}. Reports pooled for the graded tables: **${p.gradedDays} of ${POOL_DAYS}**; for the bb/100 table: ${p.gameDays} of ${POOL_DAYS}. Nothing was read from production for this section: it is computed from this report's rows and the saved one-day rows of the earlier reports.`,
    ''
  );
  L.push('| window | hands | pooled in |', '|---|---|---|');
  for (const w of p.windows)
    L.push(
      `| ${span(w)} | ${w.hands} | ${w.graded ? 'graded tables and bb/100' : 'bb/100 only (written before the flag rule of Nov 28, 2026: its rows hold no skewness to test with)'} |`
    );
  if (p.windows.length < POOL_DAYS)
    L.push(
      '',
      `No saved report was found for ${POOL_DAYS - p.windows.length} of the ${POOL_DAYS} days (no report, or one that overlaps another).`
    );
  L.push(
    '',
    `How a row is pooled: mean = total bb over the pooled days / decisions. SE = the hand-clustered SE of all the pooled hands as one sample around the pooled mean, rebuilt from each day's saved n, hands, SE, skewness and moments; it is not the spread of the daily means. A day of a report written before Nov 29, 2026 on which a hand carried two or more decisions of the row cannot be re-centred: it is pooled on its own saved spread from ${POOL_OWN_SPREAD_MIN_HANDS} hands up and left out of the row below that ("days" then reads "pooled of present"). A pooled row is tested from ${POOL_MIN_HANDS} hands (stricter than the daily ${FLAG_MIN_N} decisions: thin rows of a lopsided shape read as certain losses); under that it shows "watch" at most. A row also needs ${POOL_SKEW_HANDS} x skew squared hands, the skew being the more negative of its own and the hands-weighted average skew of every pooled row of its table with the same action: a thin row of a lopsided result that holds no won hand looks like a certain loss, and only the other rows show what a won hand is worth. A row short of that shows "${LOPSIDED}" and never flags. The p-value, the skew correction, the false-discovery bar, the ${FLAG_MIN_EFFECT_BB} bb floor and the one-person rule are the daily rule's own. "top person share" is the row's most frequent person over the pooled days; "<=" marks an upper bound, where an earlier report stores no name with the row, and a row over ${pct(ONE_PERSON_SHARE)} that cannot be re-tested without that person shows "one person" and never flags.`,
    '',
    'Tested, pooled, by family:',
    '',
    ...p.families.map((f) => `- ${familyLine(f)}`),
    ''
  );
  for (const group of ['cash', 'tournament'] as const) {
    const classes = table(`${group} classes`);
    const rollup = table(`${group} rollup`);
    if (!classes || !rollup) continue;
    const who = p.top[group] ?? null;
    L.push(`### ${group === 'cash' ? 'Cash games' : 'Tournaments'}, pooled`, '');
    L.push(
      who
        ? `Most frequent person over the pooled days: ${who.alias}, ${who.exact ? '' : 'at least '}${who.n} of ${who.graded} graded decisions (${who.exact ? '' : 'at least '}${pct(who.graded ? who.n / who.graded : 0)}${who.exact ? '' : '; an earlier report names only its own most frequent person'}). ${who.alias} could be excluded on ${classes.excludedDays} of the ${classes.days} pooled days${classes.excludedDays < classes.days ? ' (on the other days someone else was the most frequent person and the saved report does not hold this person excluded, so those days are not in the excluded tables)' : ''}.`
        : 'No graded decision over the pooled days, so no person to exclude.'
    );
    const count = (rows: readonly PooledRow[], f: (r: PooledRow) => boolean) =>
      rows.filter(f).length;
    L.push(
      `Pooled classes: ${classes.rows.length}; tested (${POOL_MIN_HANDS} hands or more): ${count(classes.rows, (r) => r.p !== null && r.p !== undefined)}; flagged ${count(classes.rows, (r) => r.flagged)}; one person ${count(classes.rows, (r) => !!r.onePerson)}; watch ${count(classes.rows, (r) => !!r.watch)}. Pooled roll-up rows: ${rollup.rows.length}; tested ${count(rollup.rows, (r) => r.p !== null && r.p !== undefined)}; flagged ${count(rollup.rows, (r) => r.flagged)}; one person ${count(rollup.rows, (r) => !!r.onePerson)}; watch ${count(rollup.rows, (r) => !!r.watch)}.`,
      ''
    );
    L.push(
      '#### Every pooled flagged, one-person and watch row',
      '',
      ...markedTable(
        [
          ['spot class', classes.rows],
          ['roll-up', rollup.rows],
          ...(who
            ? ([
                [`spot class, ${who.alias} excluded`, classes.excluded],
                [`roll-up, ${who.alias} excluded`, rollup.excluded],
              ] as Array<[string, PooledRow[]]>)
            : []),
        ],
        'no pooled row is flagged, one person or watch'
      ),
      ''
    );
    const head = 'Spot class (game pool, street, situation, action, Horse hand)';
    L.push(
      `#### Tested pooled spot classes that lose, strongest evidence first (lowest p, up to ${TOP_CLASSES})`,
      '',
      ...rowTable(
        classes.rows
          .filter((r) => r.p !== null && r.p !== undefined && r.mean > 0)
          .sort((x, y) => (x.p as number) - (y.p as number) || x.key.localeCompare(y.key))
          .slice(0, TOP_CLASSES),
        head,
        who ? { alias: who.alias, rows: classes.excluded } : null,
        'no tested pooled class has a positive mean'
      ),
      ''
    );
    L.push(
      `#### Top ${TOP_CLASSES} losing spot classes by pooled total bb`,
      '',
      ...rowTable(
        classes.rows.filter((r) => r.total > 0).slice(0, TOP_CLASSES),
        head,
        who ? { alias: who.alias, rows: classes.excluded } : null,
        'no class with a positive pooled total loss'
      ),
      ''
    );
    if (who)
      L.push(
        `#### The same ranking with ${who.alias} excluded`,
        '',
        ...rowTable(
          classes.excluded.filter((r) => r.total > 0).slice(0, TOP_CLASSES),
          head,
          null,
          'no class with a positive pooled total loss'
        ),
        ''
      );
    const thin = (r: PooledRow) => r.n >= FLAG_MIN_N || r.total > 0;
    L.push(
      `#### Pooled roll-up: game pool, street and action (rows with n >= ${FLAG_MIN_N} or a positive total)`,
      '',
      ...rowTable(
        rollup.rows.filter(thin),
        'Game pool, street, action',
        who ? { alias: who.alias, rows: rollup.excluded } : null,
        'no graded decision'
      ),
      ''
    );
  }
  const g1 = table('range G1 rollup');
  const g2 = table('range G2 rollup');
  if (g1 && g2) {
    const who = p.top.range ?? null;
    L.push('### Range grade, pooled (each group on the days it passed validation)', '');
    L.push(
      `G1 passed validation on ${g1.days} of the ${p.gradedDays} pooled days and G2 on ${g2.days}; a day on which a group did not pass is not in that group's pooled rows. ${
        who
          ? `Most frequent person over the pooled days: ${who.alias}, ${who.exact ? '' : 'at least '}${who.n} of ${who.graded} range-graded decisions; excluded on ${g1.excludedDays} of ${g1.days} (G1) and ${g2.excludedDays} of ${g2.days} (G2) days.`
          : 'No range-graded decision over the pooled days.'
      }`,
      ''
    );
    const all = (['G1', 'G2'] as const).flatMap((g) => {
      const overall = table(`range ${g} overall`)!;
      const rollup = table(`range ${g} rollup`)!;
      return [
        [`${g} overall`, overall.rows],
        [`${g} roll-up`, rollup.rows],
        ...(who
          ? ([
              [`${g} overall, ${who.alias} excluded`, overall.excluded],
              [`${g} roll-up, ${who.alias} excluded`, rollup.excluded],
            ] as Array<[string, PooledRow[]]>)
          : []),
      ] as Array<[string, PooledRow[]]>;
    });
    L.push(
      '#### Every pooled flagged, one-person and watch row',
      '',
      ...markedTable(all, 'no pooled row is flagged, one person or watch'),
      ''
    );
    for (const g of ['G1', 'G2'] as const) {
      const overall = table(`range ${g} overall`)!;
      const rollup = table(`range ${g} rollup`)!;
      const beside = (rows: readonly PooledRow[]) => (who ? { alias: who.alias, rows } : null);
      L.push(
        `#### ${g} pooled over ${rollup.days} day${rollup.days === 1 ? '' : 's'}: overall, then the roll-up (rows with n >= ${FLAG_MIN_N} or a positive mean), largest mean first`,
        '',
        ...rowTable(
          [
            ...overall.rows,
            ...rollup.rows
              .filter((r) => r.n >= FLAG_MIN_N || r.mean > 0)
              .sort((x, y) => y.mean - x.mean),
          ],
          'row',
          beside([...overall.excluded, ...rollup.excluded]),
          'not pooled: the group passed validation on none of the pooled days'
        ),
        ''
      );
    }
  }
  const takeDays = Math.max(0, ...p.games.map((g) => g.take?.days ?? 0));
  L.push(
    '### Horses against people over the pooled days, before the house take',
    '',
    `Covers only the days whose saved report holds the house take (reports written from Nov 29, 2026; an earlier day is never read again from production): ${takeDays} of ${p.gameDays} at most. The hands column says how many of each row's days and hands. Every column of this table, "after the house take" included, is over those days only.`,
    '',
    ...versusLines(
      p.games.map((g) => ({
        game: g.game,
        pool: g.pool,
        hands: g.take?.hands ?? 0,
        handsCell: g.take
          ? `${g.take.hands} (${g.take.days} of ${g.days} day${g.days === 1 ? '' : 's'})`
          : `0 (0 of ${g.days} day${g.days === 1 ? '' : 's'})`,
        after: g.versus?.after ?? poolStats([]),
        take: g.take,
        versus: g.versus,
      })),
      'not kept'
    ),
    '',
    VERSUS_NOTE,
    ''
  );
  L.push(
    `### bb/100 by game and pool over the pooled days, per hand-seat`,
    '',
    `Results over ${p.gameDays} day${p.gameDays === 1 ? '' : 's'}, not graded mistakes. The "after" columns are after rake AND the Bad Beat Jackpot drop (the house take): both sides can be negative, and a losing row says the Horses lost chips there, not which decision lost them. n is hand-seats. The Horse columns are per Horse hand-seat, so Horse-against-Horse pots dilute them: for Horses against people read the table above. Tournament rows are chips per big blind and carry no house take per hand (n/a).`,
    '',
    `The house take comes out of the pot, so all of it lands on whoever wins the pot; the "before" columns add it back to the seats that bore it. The "before" columns are the ones to read for play quality. They and the house take cover only the days whose saved report holds them (reports written from Nov 29, 2026; an earlier day is never read again from production): "take days" says how many of the row's days, here ${takeDays} of ${p.gameDays} at most, so on a row with fewer take days than days "before" is not "after" plus the take.`,
    '',
    `| Game | Pool | hands | days | people AFTER the house take, bb/100 ± SE (n hand-seats) | Horses AFTER the house take, bb/100 ± SE (n hand-seats) | take days (hands) | ${TAKE_HEADERS.join(' | ')} |`,
    '|---|---|---|---|---|---|---|---|---|---|---|'
  );
  if (p.games.length === 0) L.push('| - | - | 0 | 0 | n 0 | n 0 | 0 | n 0 | n 0 | n 0 | n 0 |');
  for (const g of p.games)
    L.push(
      `| ${g.game} | ${g.pool} | ${g.hands} | ${g.days} | ${bb100(g.persons)} | ${bb100(g.horses)} | ${g.take ? `${g.take.days} (${g.take.hands})` : '0'} | ${(g.take ? takeCells(g.pool, g.take.hands, g.take) : ['not kept', 'not kept', 'not kept', 'not kept']).join(' | ')} |`
    );
  L.push(
    '',
    selfCheckLine(p.games.flatMap((g) => (g.take ? [{ ...g, hands: g.take.hands }] : []))).replace(
      'Self-check:',
      'Self-check over the take days:'
    ),
    '',
    '### Limits of the pooled section',
    '',
    `- A pooled flag and a daily flag are different findings from overlapping hands. Six of the seven days of this section are in tomorrow's too, so a pooled mark, right or wrong, tends to stay for several reports: count it once.`,
    `- With no leak anywhere the false-discovery bar expects a flag in a pooled family on at most ${Math.round(100 * FLAG_FDR_Q)}% of reports. It still cannot see a loss under ${FLAG_MIN_EFFECT_BB} bb per decision, and a row far more lopsided than a call can still fool it: read a flagged row's hands.`,
    `- Pooled rows of ${FLAG_MIN_N} to ${POOL_MIN_HANDS - 1} hands are not tested (they show "watch" at most), and a loss that needs more than ${POOL_DAYS} days of hands to show is still out of reach.`,
    `- "${LOPSIDED}" costs power on purpose: a row of a very lopsided action (skew -3 needs ${POOL_SKEW_HANDS * 9} hands) is not tested until it has the hands, however large its loss looks.`,
    '- Person-excluded rows are exact for reports written from Nov 29, 2026. For an earlier report only its own most frequent person can be excluded, so a day with a different most frequent person is missing from the excluded tables, and a row whose person cannot be named is held to "one person" rather than flagged.',
    "- From Dec 1, 2026 the range grade's G2 is two groups (two-way, three or more in the pot), each validated alone, and a day's G2 rows hold only the groups that passed that day. So a pooled G2 row can mix whole-G2 days (reports written before that change) with days that hold one group only.",
    "- Since the change of Dec 5, 2026 the range grade's G1 is decided per game (Hold'em cash, Hold'em tournament, PLO cash, PLO tournament), each validated alone, and a day's G1 rows hold only the games that passed that day. A G1 roll-up row belongs to one game, so it pools the days its own game passed; the ALL G1 row can mix whole-G1 days (reports written before that change) with days that hold some games only.",
    '- The bb/100 table is results, after and before the house take (rake and the jackpot drop, put on the seats that were awarded chips in proportion to chips awarded: winner pays). It is context for the graded tables, never a flag.',
    '- "Horses against people" is the transfer between the two sides: people\'s summed before-take net. With two or more people in a hand, the chips people win from each other are inside each person\'s own row but cancel in the side total. The most frequent person is the one with the most hands in the row over the pooled days; leaving that person out drops every hand that person was dealt into.',
    ''
  );
  return L;
}
