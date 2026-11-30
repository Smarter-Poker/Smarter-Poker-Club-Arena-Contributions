/**
 * The results table shows the house take (2026-11-29).
 *
 * A seat's stored net is after rake AND the jackpot drop, and the whole take lands on the
 * pot winner, so "bb/100 after rake" read as a Horse leak when most of it was the house
 * (measured: -20.3 after, -2.6 before, 1,729 Hold'em cash hands). These tests pin the
 * before-take arithmetic, the self-check, the pooled sums, and that the after columns did
 * not move.
 */
import { describe, expect, it } from 'vitest';
import {
  buildReport,
  clusteredStat,
  gameTable,
  handHouseTake,
  renderHandsSql,
  renderMarkdown,
  selfCheckLine,
  takeCells,
  versusLines,
  versusTop,
  type Stat,
  type RawFact,
  type RawHand,
  type Report,
} from './HorseDailyDecisionGrade.js';
import {
  poolReports,
  poolTake,
  poolVersus,
  renderPooled,
} from './HorseDailyDecisionGradePooled.js';
import { insuranceEquity } from '../engine/InsuranceEquity.js';

/** uid 'h…' = a Horse, anything else a person; more than the big blind in = entered the pot. */
const fact = (uid: string, net: number, invested: number, vpip = invested > 2): RawFact => ({
  uid,
  seat: uid === 'p' ? 1 : uid === 'h2' ? 2 : uid === 'h3' ? 3 : 4,
  net,
  net_bb: net / 2,
  invested,
  horse: uid.startsWith('h'),
  alias: uid,
  vpip,
  flop: vpip,
});
/** A Hold'em hand at blinds 1/2: seat 1 a person, seats 2 and 3 Horses. */
const hand = (
  id: string,
  facts: RawFact[],
  rake: number | null,
  bbj: number | null,
  over: Partial<RawHand> = {}
): RawHand => ({
  id,
  created_at: '2026-11-28T20:00:00Z',
  g: 'nlh',
  bb: 2,
  tournament: false,
  ltg: false,
  bomb: false,
  build: 'b',
  acts: [],
  facts,
  horse_cards: null,
  shown: null,
  rake,
  bbj,
  ...over,
});

// one winner (the person), rake 3 and a jackpot drop of 1: 40 in, 36 awarded
const ONE_WINNER = hand('a', [fact('p', 16, 20), fact('h2', -20, 20), fact('h3', 0, 0)], 3, 1);
// an even split between the person and a Horse, rake 2: 90 in, 44 awarded to each
const SPLIT = hand('b', [fact('p', 14, 30), fact('h2', 14, 30), fact('h3', -30, 30)], 2, 0);
// a side pot: the person is awarded 28 and a Horse 38 of 70 in, rake 3 and jackpot drop 1
const SIDE_POT = hand('c', [fact('p', 18, 10), fact('h2', 8, 30), fact('h3', -30, 30)], 3, 1);
// a Horse wins, rake 1
const HORSE_WINS = hand('d', [fact('p', -10, 10), fact('h2', 9, 10), fact('h3', 0, 0)], 1, 0);
const FOUR = [ONE_WINNER, SPLIT, SIDE_POT, HORSE_WINS];

describe('the house take of one hand', () => {
  it('lands whole on a single winner, and the hand balances', () => {
    const t = handHouseTake(ONE_WINNER);
    expect(t).toMatchObject({ rake: 3, jackpot: 1, balanced: true, missBb: 0 });
    expect(t.share).toEqual([1, 0, 0]);
  });

  it('is shared between the winners of a split pot in proportion to chips awarded', () => {
    expect(handHouseTake(SPLIT).share).toEqual([0.5, 0.5, 0]);
    const t = handHouseTake(SIDE_POT);
    expect(t.balanced).toBe(true);
    expect(t.share[0]).toBeCloseTo(28 / 66, 12);
    expect(t.share[1]).toBeCloseTo(38 / 66, 12);
    expect(t.share[2]).toBe(0);
  });

  it('fails the self-check when nets, rake and jackpot drop do not sum to zero, and says by how much', () => {
    // 40 in, 39 awarded, but a rake of 3 is recorded: 2 chips (1 bb) unaccounted for
    const off = hand('e', [fact('p', 19, 20), fact('h2', -20, 20)], 3, 0);
    expect(handHouseTake(off)).toMatchObject({ balanced: false, missBb: 1 });
    // the jackpot drop left out of the sum is exactly the miss the report used to hide
    const noDrop = { ...ONE_WINNER, bbj: 0 };
    expect(handHouseTake(noDrop)).toMatchObject({ balanced: false, missBb: 0.5 });
    // a seat with no net cannot be checked
    const blank = hand(
      'f',
      [fact('p', 0, 0), { ...fact('h2', 0, 0), net: null, net_bb: null }],
      0,
      0
    );
    expect(handHouseTake(blank).balanced).toBe(false);
    // a take with nobody awarded chips has nowhere to land
    const nobody = hand('g', [fact('p', -2, 2), fact('h2', -2, 2)], 4, 0);
    expect(handHouseTake(nobody)).toMatchObject({ balanced: false, missBb: 2 });
    // a cent of rounding is not a miss
    const cent = hand('h', [fact('p', 15.99, 20), fact('h2', -20, 20)], 3, 1);
    expect(handHouseTake(cent).balanced).toBe(true);
  });
});

describe('the results table', () => {
  it('leaves the after columns exactly as they were, with or without rake read', () => {
    const [row] = gameTable(FOUR);
    const [bare] = gameTable(FOUR.map(({ rake: _r, bbj: _b, ...h }) => h as RawHand));
    for (const r of [row, bare]) {
      expect(r).toMatchObject({ game: 'nlh', pool: 'table', hands: 4 });
      expect(r.persons).toEqual(
        clusteredStat([
          { cluster: 'a', x: 8 },
          { cluster: 'b', x: 7 },
          { cluster: 'c', x: 9 },
          { cluster: 'd', x: -5 },
        ])
      );
      expect(r.persons).toMatchObject({ n: 4, total: 19, mean: 4.75 });
      expect(r.horses).toMatchObject({ n: 8, clusters: 4, total: -24.5, mean: -3.0625 });
      expect(r.horses.se).toBeCloseTo(1.7980747806102688, 12);
    }
    expect(bare.take).toBeUndefined();
    const md = renderMarkdown(report(FOUR), null, null);
    expect(md).toContain('| nlh | table | 4 | +475.0 ± 327.6 (n 4) | -306.3 ± 179.8 (n 8) |');
  });

  it('adds the take each side bore and the result before it, hand-clustered like the after column', () => {
    const [row] = gameTable(FOUR);
    const t = row.take!;
    expect(t).toMatchObject({ balanced: 4, missedBb: 0, handsWithTake: 4 });
    // people: a 1.5 + b 0.5 + c 3 x 28/66 / 2; jackpot a 0.5 + c 28/66 / 2
    expect(t.persons.rakeBb).toBeCloseTo(2 + 42 / 66, 12);
    expect(t.persons.jackpotBb).toBeCloseTo(0.5 + 14 / 66, 12);
    expect(t.horses.rakeBb).toBeCloseTo(1 + 57 / 66, 12);
    expect(t.horses.jackpotBb).toBeCloseTo(19 / 66, 12);
    // the whole take is placed: 11 chips = 5.5 bb
    expect(
      t.persons.rakeBb + t.persons.jackpotBb + t.horses.rakeBb + t.horses.jackpotBb
    ).toBeCloseTo(5.5, 12);
    const people = clusteredStat([
      { cluster: 'a', x: 8 + 2 },
      { cluster: 'b', x: 7 + 0.5 },
      { cluster: 'c', x: 9 + (4 * 28) / 66 / 2 },
      { cluster: 'd', x: -5 },
    ]);
    const horses = clusteredStat([
      { cluster: 'a', x: -10 },
      { cluster: 'a', x: 0 },
      { cluster: 'b', x: 7 + 0.5 },
      { cluster: 'b', x: -15 },
      { cluster: 'c', x: 4 + (4 * 38) / 66 / 2 },
      { cluster: 'c', x: -15 },
      { cluster: 'd', x: 4.5 + 0.5 },
      { cluster: 'd', x: 0 },
    ]);
    expect(t.persons.before.n).toBe(row.persons.n);
    expect(t.horses.before.n).toBe(row.horses.n);
    for (const [got, want] of [
      [t.persons.before, people],
      [t.horses.before, horses],
    ] as const) {
      expect(got.total).toBeCloseTo(want.total, 12);
      expect(got.se).toBeCloseTo(want.se!, 12);
      expect(got.clusters).toBe(4);
    }
    // before = after + take borne, and before the take the table is zero-sum
    expect(t.persons.before.total).toBeCloseTo(19 + 2 + 42 / 66 + 0.5 + 14 / 66, 12);
    expect(t.persons.before.total + t.horses.before.total).toBeCloseTo(0, 12);
    const md = renderMarkdown(report(FOUR), null, null);
    expect(md).toContain('people AFTER the house take, bb/100 ± SE (n hand-seats)');
    expect(md).toContain('Horses BEFORE the house take, bb/100 ± SE');
    expect(md).toContain('| 83.7 (65.9 + 17.8) | 26.9 (23.3 + 3.6) | +558.7 ± ');
    expect(md).toMatch(/\| -279\.4 ± \d+\.\d \|\n/);
    expect(md).toContain('are after rake AND the Bad Beat Jackpot drop');
    expect(md).toContain('The "before" columns are the ones to read for play quality.');
    expect(md).not.toContain('Nets are after rake, so both sides can be negative.');
    expect(md).toContain(
      "Self-check: in 4 of 4 hands every seat's net plus the rake plus the jackpot drop sums to zero."
    );
    expect(md).toContain('in proportion to chips awarded (winner pays');
  });

  it('marks the before columns of a row with a hand that fails the self-check', () => {
    const off = hand('e', [fact('p', 19, 20), fact('h2', -20, 20)], 3, 0);
    const lightning = { ...ONE_WINNER, id: 'l', ltg: true };
    const rows = gameTable([...FOUR, off, lightning]);
    expect(rows.map((r) => [r.pool, r.hands, r.take!.balanced, r.take!.missedBb])).toEqual([
      ['Lightning', 1, 1, 0],
      ['table', 5, 4, 1],
    ]);
    const cells = takeCells('table', 5, rows[1].take);
    expect(cells[2]).toMatch(/ \(check failed\)$/);
    expect(cells[3]).toMatch(/ \(check failed\)$/);
    expect(takeCells('Lightning', 1, rows[0].take).join(' ')).not.toContain('check failed');
    expect(selfCheckLine(rows)).toBe(
      'Self-check: in 5 of 6 hands every seat\'s net plus the rake plus the jackpot drop sums to zero; the other 1 miss by 1.00 bb in total (nlh table: 1), and the "before" cells of those rows are marked "check failed".'
    );
  });

  it('shows n/a for a tournament row with no deduction per hand, and the numbers when the data has one', () => {
    const t = (id: string, rake: number | null) =>
      hand(id, [fact('p', rake ? 18 : 20, 20), fact('h2', -20, 20)], rake, null, {
        tournament: true,
      });
    const [none] = gameTable([t('t1', null), t('t2', 0)]);
    expect(none.take).toMatchObject({ balanced: 2, handsWithTake: 0 });
    expect(takeCells('tournament', 2, none.take)).toEqual(['n/a', 'n/a', 'n/a', 'n/a']);
    const [some] = gameTable([t('t1', null), t('t2', 2)]);
    expect(takeCells('tournament', 2, some.take)[0]).toBe('50.0 (50.0 + 0.0)');
    // a cash row with no rake in any hand is a measured zero, not n/a
    const [walk] = gameTable([hand('w', [fact('p', 1, 2), fact('h2', -1, 1)], 0, 0)]);
    expect(takeCells('table', 1, walk.take)[0]).toBe('0.0 (0.0 + 0.0)');
    // hands that came without rake and jackpot drop: nothing is made up
    expect(takeCells('table', 1, undefined)).toEqual([
      'not read',
      'not read',
      'not read',
      'not read',
    ]);
  });

  it('reads rake and jackpot drop from hand_history for the same hands, and no card with them', () => {
    const sql = renderHandsSql('2026-11-28T11:00:00Z', '2026-11-28T11:15:00Z', 'a.b');
    expect(sql).toContain('h.rake_amount as rake, h.bbj_amount as bbj,');
    expect(sql.match(/from hand_history h\n/g)).toHaveLength(1);
  });
});

const DAY = 86_400_000;
const T0 = Date.parse('2026-11-27T11:00:00Z');
function report(hands: RawHand[], day = 1): Report {
  return buildReport({
    command: 'test',
    startMs: T0 + day * DAY,
    endMs: T0 + (day + 1) * DAY,
    hands,
    equity: insuranceEquity,
  });
}

describe('the seven-day pooled results table', () => {
  const again = (h: RawHand, id: string): RawHand => ({ ...h, id });
  const day1 = [ONE_WINNER, SPLIT, again(HORSE_WINS, 'd1')];
  const day2 = [SIDE_POT, HORSE_WINS, again(SPLIT, 'b2'), again(ONE_WINNER, 'a2')].map((h) => ({
    ...h,
    created_at: '2026-11-29T20:00:00Z',
  }));

  it('pools the take and the before columns from the saved sums exactly as one sample of hands', () => {
    const [whole] = gameTable([...day1, ...day2]);
    const pooled = poolTake(
      [day1, day2].map((d) => ({ hands: d.length, take: gameTable(d)[0].take! }))
    );
    expect(pooled).toMatchObject({ days: 2, hands: 7, balanced: 7, missedBb: 0, handsWithTake: 7 });
    for (const who of ['persons', 'horses'] as const) {
      expect(pooled[who].rakeBb).toBeCloseTo(whole.take![who].rakeBb, 12);
      expect(pooled[who].jackpotBb).toBeCloseTo(whole.take![who].jackpotBb, 12);
      expect(pooled[who].before.n).toBe(whole.take![who].before.n);
      expect(pooled[who].before.total).toBeCloseTo(whole.take![who].before.total, 12);
      expect(pooled[who].before.mean).toBeCloseTo(whole.take![who].before.mean, 12);
      expect(pooled[who].before.se).toBeCloseTo(whole.take![who].before.se!, 10);
    }
  });

  it('covers only the days whose saved report holds the take, and says how many', () => {
    const today = report(day2, 2);
    const full = report(day1, 1);
    // a report saved before this change: the same day without the new fields
    const earlier = JSON.parse(JSON.stringify(full)) as Report;
    for (const g of earlier.games) delete g.take;

    const both = poolReports(today, [full]).games[0];
    expect(both).toMatchObject({ hands: 7, days: 2 });
    expect(both.take).toMatchObject({ days: 2, hands: 7, balanced: 7 });

    const p = poolReports(today, [earlier]);
    const one = p.games[0];
    // the after columns still pool both days
    expect(one).toMatchObject({ hands: 7, days: 2 });
    expect(one.horses.n).toBe(both.horses.n);
    expect(one.horses.total).toBeCloseTo(both.horses.total, 12);
    // the take and the before columns cover today only
    expect(one.take).toMatchObject({ days: 1, hands: 4, balanced: 4 });
    expect(one.take!.horses.before.total).toBeCloseTo(today.games[0].take!.horses.before.total, 12);
    const md = renderPooled(p).join('\n');
    expect(md).toContain('| take days (hands) |');
    expect(md).toMatch(/\| nlh \| table \| 7 \| 2 \| [^|]+ \| [^|]+ \| 1 \(4\) \| \d/);
    expect(md).toContain('here 1 of 2 at most');
    expect(md).toContain(
      "Self-check over the take days: in 4 of 4 hands every seat's net plus the rake plus the jackpot drop sums to zero."
    );
    expect(md).toContain('The "before" columns are the ones to read for play quality.');

    // no pooled day holds it: nothing is made up
    for (const g of today.games) delete g.take;
    const none = renderPooled(poolReports(today, [earlier])).join('\n');
    expect(none).toContain('| 0 | not kept | not kept | not kept | not kept |');
  });

  it('carries a failed self-check of any pooled day into the pooled row', () => {
    const off = hand('e', [fact('p', 19, 20), fact('h2', -20, 20)], 3, 0);
    const p = poolReports(report(day2, 2), [report([...day1, off], 1)]);
    expect(p.games[0].take).toMatchObject({ days: 2, hands: 8, balanced: 7, missedBb: 1 });
    const md = renderPooled(p).join('\n');
    expect(md).toContain('(check failed) |');
    expect(md).toContain('the other 1 miss by 1.00 bb in total (nlh table: 1)');
  });
});

// ── Horses against people ───────────────────────────────────────────────────────────────
// a pot between two Horses; the person posted the big blind and folded: 42 in, rake 2
const FOLDED = hand('v1', [fact('p', -2, 2), fact('h2', 20, 20), fact('h3', -20, 20)], 2, 0);
// two people and a Horse: 60 in, rake 2, person p takes it
const TWO_PEOPLE = hand('v3', [fact('p', 38, 20), fact('q', -20, 20), fact('h2', -20, 20)], 2, 0);
// the other person heads-up against a Horse, and loses: 20 in, rake 1
const Q_ONLY = hand('v5', [fact('q', -10, 10), fact('h2', 9, 10)], 1, 0);
const VERSUS = [FOLDED, ONE_WINNER, TWO_PEOPLE, SPLIT, Q_ONLY];

const same = (got: Stat | undefined, want: Stat) => {
  expect(got!.n).toBe(want.n);
  expect(got!.clusters).toBe(want.clusters);
  expect(got!.total).toBeCloseTo(want.total, 10);
  if (want.se === null) expect(got!.se).toBeNull();
  else expect(got!.se).toBeCloseTo(want.se, 10);
};
const stat = (xs: Array<[string, number]>) =>
  clusteredStat(xs.map(([cluster, x]) => ({ cluster, x })));

describe('Horses against people, before the house take', () => {
  it('the two sides are equal and opposite in every row, and Horse-against-Horse chips are not in it', () => {
    const rows = gameTable([
      ...VERSUS,
      { ...ONE_WINNER, id: 'l1', ltg: true },
      {
        ...TWO_PEOPLE,
        id: 't1',
        tournament: true,
        rake: null,
        bbj: null,
        facts: [fact('p', 40, 20), fact('q', -20, 20), fact('h2', -20, 20)],
      },
    ]);
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      const t = r.take!;
      expect(t.persons.before.total + t.horses.before.total).toBeCloseTo(0, 10);
      expect(r.versus!.perHand.total).toBeCloseTo(t.persons.before.total, 10);
    }
    // a pot between Horses with the person folded: the transfer is the person's blind, 1 bb,
    // not the 20 chips that moved from Horse to Horse
    const [alone] = gameTable([FOLDED]);
    expect(alone.take!.persons.before.total).toBe(-1);
    expect(alone.take!.horses.before.total).toBeCloseTo(1, 12);
    expect(alone.versus!.entered).toMatchObject({ seats: { n: 0 }, perHand: { n: 0 } });
  });

  it('gives the side total per person hand-seat and per hand, over all hands and over the pots a person entered', () => {
    const [row] = gameTable(VERSUS);
    // per hand: folded -1, heads-up +10, two people +20 - 10, split +7.5, the other person -5
    same(
      row.take!.persons.before,
      stat([
        ['v1', -1],
        ['a', 10],
        ['v3', 20],
        ['v3', -10],
        ['b', 7.5],
        ['v5', -5],
      ])
    );
    same(
      row.versus!.perHand,
      stat([
        ['v1', -1],
        ['a', 10],
        ['v3', 10],
        ['b', 7.5],
        ['v5', -5],
      ])
    );
    same(
      row.versus!.entered!.seats,
      stat([
        ['a', 10],
        ['v3', 20],
        ['v3', -10],
        ['b', 7.5],
        ['v5', -5],
      ])
    );
    same(
      row.versus!.entered!.perHand,
      stat([
        ['a', 10],
        ['v3', 10],
        ['b', 7.5],
        ['v5', -5],
      ])
    );
    expect(row.take!.persons.before.total).toBeCloseTo(21.5, 12);
    expect(row.take!.horses.before.total).toBeCloseTo(-21.5, 12);
  });

  it('keeps each person by alias: own row, and the side without that person', () => {
    const [row] = gameTable(VERSUS);
    const { p, q } = row.versus!.people;
    expect(Object.keys(row.versus!.people)).toEqual(['p', 'q']);
    same(
      p.own,
      stat([
        ['v1', -1],
        ['a', 10],
        ['v3', 20],
        ['b', 7.5],
      ])
    );
    same(
      q.own,
      stat([
        ['v3', -10],
        ['v5', -5],
      ])
    );
    // two people in one hand: what p won from q is inside both own rows and cancels in the side
    expect(p.own.total + q.own.total).toBeCloseTo(row.take!.persons.before.total, 12);
    same(p.without, stat([['v5', -5]]));
    same(
      q.without,
      stat([
        ['v1', -1],
        ['a', 10],
        ['b', 7.5],
      ])
    );
    same(
      q.withoutEntered!,
      stat([
        ['a', 10],
        ['b', 7.5],
      ])
    );
    expect(versusTop(row.versus!)).toEqual({ alias: 'p', hands: 4 });
  });

  it('prints the side table first, the most frequent person left out, and the people of 30 hands or more', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ ...ONE_WINNER, id: `m${i}` }));
    const r = report([...many, Q_ONLY]);
    const md = renderMarkdown(r, null, null);
    const first = md.indexOf('## Horses against people, before the house take');
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(md.indexOf('## bb/100 in hands with a person'));
    // 30 x +10 bb and one -5 bb: +295 bb over 31 person hand-seats and 31 hands, all entered
    expect(md).toMatch(
      /\| nlh \| table \| 31 \| \+295\.0 \| \+951\.6 ± \d+\.\d \(n 31\) \| \+951\.6 ± \d+\.\d \| 31 \| \+295\.0 \|/
    );
    expect(md).toContain(
      '| nlh | table | p (30 of 31) | -5.0 | -500.0 ± n/a (n 1) | -500.0 ± n/a (n 1) |'
    );
    expect(md).toContain('| nlh | table | p | 30 | +300.0 | +1000.0 ± 0.0 | 102% |');
    expect(md).toContain('| nlh | table | 1 other under 30 hands | 1 | -5.0 | - | -2% |');
    expect(md).toContain('they cancel and are NOT part of this number');
    expect(md).toContain('so they are diluted by Horse-against-Horse play');
    expect(md).toContain(
      '"A person entered the pot" = a person put chips in voluntarily or saw the flop'
    );
    expect(md).toContain(
      "the chips people win from each other are inside each person's own row but cancel in the side total"
    );
  });

  it('shows a tournament transfer in chips per big blind where the take is n/a, and says when it was not read', () => {
    const t = hand('t', [fact('p', 20, 20), fact('h2', -20, 20)], null, null, { tournament: true });
    const [row] = gameTable([t]);
    const view = { ...row, handsCell: '1', after: row.persons };
    expect(takeCells('tournament', 1, row.take)[0]).toBe('n/a');
    expect(versusLines([view], 'not read')[2]).toMatch(
      /^\| nlh \| tournament \| 1 \| \+10\.0 \| \+1000\.0 ± n\/a \(n 1\) \|/
    );
    expect(md(report([t]))).toContain('Tournament rows are chips per big blind, not prize equity');
    // without rake and jackpot drop there is no before-take number, and none is made up
    const { rake: _r, bbj: _b, ...bare } = ONE_WINNER;
    const [unread] = gameTable([bare as RawHand]);
    expect(unread.versus).toBeUndefined();
    expect(
      versusLines([{ ...unread, handsCell: '1', after: unread.persons }], 'not read')[2]
    ).toContain('| not read | not read | not read | not read | not read | not read | not read |');
    // vpip and saw_flop not read: the side total stands, the entered-pot columns say so
    const noFlags = {
      ...ONE_WINNER,
      facts: ONE_WINNER.facts!.map(({ vpip: _v, flop: _f, ...f }) => f as RawFact),
    };
    const [plain] = gameTable([noFlags]);
    expect(plain.versus!.entered).toBeUndefined();
    expect(plain.versus!.perHand.total).toBe(10);
  });

  it('reads vpip and saw_flop with the facts it already reads', () => {
    const sql = renderHandsSql('2026-11-28T11:00:00Z', '2026-11-28T11:15:00Z', 'a.b');
    expect(sql).toContain("'vpip', f.vpip, 'flop', f.saw_flop))");
    expect(sql.match(/f\.hole_cards/g)).toHaveLength(2);
  });

  it('pools exactly as one sample of hands, the person left out included on days that person did not play', () => {
    const day1 = [FOLDED, ONE_WINNER, TWO_PEOPLE, SPLIT];
    const day2 = [
      Q_ONLY,
      { ...Q_ONLY, id: 'v6' },
      {
        ...ONE_WINNER,
        id: 'v7',
        facts: [fact('q', 16, 20), fact('h2', -20, 20), fact('h3', 0, 0)],
      },
    ];
    const [whole] = gameTable([...day1, ...day2]);
    const pooled = poolVersus(
      [day1, day2].map((d) => {
        const [g] = gameTable(d);
        return { hands: g.hands, take: g.take!, versus: g.versus, after: g.persons };
      })
    );
    same(pooled.perHand, whole.versus!.perHand);
    same(pooled.entered!.seats, whole.versus!.entered!.seats);
    same(pooled.entered!.perHand, whole.versus!.entered!.perHand);
    same(pooled.after, whole.persons);
    expect(Object.keys(pooled.people)).toEqual(['p', 'q']);
    for (const alias of ['p', 'q']) {
      same(pooled.people[alias].own, whole.versus!.people[alias].own);
      same(pooled.people[alias].without, whole.versus!.people[alias].without);
      same(pooled.people[alias].withoutEntered!, whole.versus!.people[alias].withoutEntered!);
    }
    // p was not dealt in on day 2, so "without p" keeps all of day 2
    expect(pooled.people.p.without.n).toBe(3);
  });

  it('the pooled section leads its results with the side table over the days that hold it', () => {
    const today = report(
      [Q_ONLY, SPLIT].map((h) => ({ ...h, created_at: '2026-11-29T20:00:00Z' })),
      2
    );
    const earlier = JSON.parse(JSON.stringify(report([ONE_WINNER, FOLDED], 1))) as Report;
    for (const g of earlier.games) {
      delete g.take;
      delete g.versus;
    }
    const p = poolReports(today, [earlier]);
    expect(p.games[0].versus!.perHand).toMatchObject({ n: 2 });
    const text = renderPooled(p).join('\n');
    const first = text.indexOf(
      '### Horses against people over the pooled days, before the house take'
    );
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(text.indexOf('### bb/100 by game and pool over the pooled days'));
    // today only: the other person -5 bb, the split +7.5 bb
    expect(text).toContain('| nlh | table | 2 (1 of 2 days) | +2.5 |');
    expect(text).toContain('they cancel and are NOT part of this number');
    const full = poolReports(today, [report([ONE_WINNER, FOLDED], 1)]);
    expect(renderPooled(full).join('\n')).toContain('| nlh | table | 4 (2 of 2 days) | +11.5 |');
    expect(versusTop(full.games[0].versus!)).toEqual({ alias: 'p', hands: 3 });
  });
});

function md(r: Report): string {
  return renderMarkdown(r, null, null);
}
