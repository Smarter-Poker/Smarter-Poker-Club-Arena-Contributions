// tests/unit/peopleTrafficBand.test.ts
// The opponent's traffic band (scripts/ops/people-traffic-band-lib.mjs, server/src/benchmark/ReplayTrafficBand.ts;
// PLO lead-16 people-tables, adapt-audit build 1): ranks by contribution to the Omaha people fit data, the band file,
// the refusal to write it inside the repository, and parity between the scripts library and the replay's labeller.
// Fixtures are public actions only; ids are synthetic.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  bandMapsOf,
  bandOfPeople,
  bandsFileOf,
  contributionsOfHand,
  trafficBandsOf,
} from '../../scripts/ops/people-traffic-band-lib.mjs';
import { insideRepo, parseArgs, run } from '../../scripts/ops/people-traffic-bands.mjs';
import {
  decisionTrafficBand,
  trafficBandMapsOf,
} from '../../server/src/benchmark/ReplayTrafficBand';

type A = { seat: number; stage: string; action: string; origin?: string; amount?: number };
const hand = (gv: string, people: Record<number, string>, horses: number[], actions: A[]) => ({
  id: 'h',
  gv,
  players: [
    ...Object.entries(people).map(([s, u]) => ({ seat: Number(s), userId: u, isHorse: false })),
    ...horses.map((s) => ({ seat: s, userId: `horse-${s}`, isHorse: true })),
  ],
  actions: actions.map((a) => ({ origin: 'player', ...a })),
});

describe('contributions: first wagers and first answers to a first wager, postflop, people only', () => {
  it('counts a person first wager, a person answer, and nothing of a Horse or preflop', () => {
    const h = hand(
      'plo5',
      { 1: 'p1', 3: 'p3' },
      [2],
      [
        { seat: 1, stage: 'preflop', action: 'raise' },
        { seat: 2, stage: 'preflop', action: 'call', origin: 'horse_policy' },
        { seat: 3, stage: 'preflop', action: 'call' },
        { seat: 1, stage: 'flop', action: 'bet' }, // p1 first wager: 1
        { seat: 2, stage: 'flop', action: 'call', origin: 'horse_policy' },
        { seat: 3, stage: 'flop', action: 'raise' }, // p3 first answer: 1
        { seat: 1, stage: 'flop', action: 'call' }, // p1 answers a raise: not a first wager answer (he made it)
        { seat: 2, stage: 'turn', action: 'bet', origin: 'horse_policy' }, // Horse wager: nobody's contribution
        { seat: 3, stage: 'turn', action: 'fold' }, // p3 answers: 1
        { seat: 1, stage: 'turn', action: 'call' }, // p1 answers: 1
      ]
    );
    expect(Object.fromEntries(contributionsOfHand(h))).toEqual({ p1: 2, p3: 2 });
    expect(contributionsOfHand({ ...h, gv: 'nlh' }).size).toBe(0);
  });
});

describe('bands', () => {
  it('ranks top1, top3 (ranks 2-3), rest; shares; deterministic ties', () => {
    const t = trafficBandsOf(
      new Map([
        ['a', 70],
        ['b', 10],
        ['c', 10],
        ['d', 5],
        ['e', 5],
      ])
    );
    expect(Object.fromEntries(t.bands)).toEqual({
      a: 'top1',
      b: 'top3',
      c: 'top3',
      d: 'rest',
      e: 'rest',
    });
    expect(t.top1Share).toBeCloseTo(0.7, 9);
    expect(t.top3Share).toBeCloseTo(0.9, 9);
    expect(bandOfPeople(t.bands, ['d', 'b'])).toBe('top3');
    expect(bandOfPeople(t.bands, ['zz'])).toBe('rest');
    expect(bandOfPeople(t.bands, [])).toBe('horse');
    expect(bandOfPeople(null, ['a'])).toBe('unbanded');
  });

  it('the band file lists only top1 / top3 per game, and reads back in both readers', () => {
    const hs = [
      ...Array.from({ length: 5 }, () =>
        hand('plo5', { 1: 'big' }, [2], [{ seat: 1, stage: 'river', action: 'bet' }])
      ),
      hand('plo5', { 1: 'small' }, [2], [{ seat: 1, stage: 'river', action: 'bet' }]),
      hand('plo4', { 1: 'four' }, [2], [{ seat: 1, stage: 'flop', action: 'bet' }]),
    ];
    const f = bandsFileOf(hs, { from: '2026-11-01', to: '2026-12-01' });
    expect(f.games.plo5).toMatchObject({
      people: 2,
      total: 6,
      bands: { big: 'top1', small: 'top3' },
    });
    expect(f.games.plo4.bands).toEqual({ four: 'top1' });
    expect(bandMapsOf(f).plo5!.get('big')).toBe('top1');
    expect(trafficBandMapsOf(f).plo5!.get('small')).toBe('top3');
    expect(() => bandMapsOf({ ...f, kind: 'x' })).toThrow();
    expect(() => trafficBandMapsOf({ ...f, games: { plo5: { bands: { a: 'rest' } } } })).toThrow();
    expect(() =>
      trafficBandMapsOf({ ...f, games: { plo5: { bands: { a: 'top1', b: 'top1' } } } })
    ).toThrow(/two top1/);
  });

  it('the CLI refuses to write the band file inside the repository (it names people) and writes it outside', () => {
    expect(insideRepo(join(process.cwd(), 'x.json'))).toBe(true);
    expect(() =>
      parseArgs(['--betread', '.', '--from', '2026-11-01', '--to', '2026-11-02', '--out', 'x.json'])
    ).toThrow(/outside the repository/);
    const dir = mkdtempSync(join(tmpdir(), 'bands-'));
    writeFileSync(
      join(dir, 'p-2026-11-01.json'),
      JSON.stringify([hand('plo5', { 1: 'u1' }, [2], [{ seat: 1, stage: 'turn', action: 'bet' }])])
    );
    const out = join(dir, 'bands.json');
    const lines: string[] = [];
    run(['--betread', dir, '--from', '2026-11-01', '--to', '2026-11-02', '--out', out], (s) =>
      lines.push(s)
    );
    expect(JSON.parse(readFileSync(out, 'utf8')).games.plo5.bands).toEqual({ u1: 'top1' });
    expect(lines.join('\n')).not.toContain('u1');
  });
});

describe('the band of a replayed decision (ReplayTrafficBand.ts), and parity with the library', () => {
  const players = [
    { seat: 1, userId: 'big', isHorse: false },
    { seat: 2, userId: 'horse-2', isHorse: true },
    { seat: 3, userId: 'mid', isHorse: false },
    { seat: 4, userId: 'small', isHorse: false },
  ];
  const maps = {
    plo5: new Map([
      ['big', 'top1' as const],
      ['mid', 'top3' as const],
    ]),
  };
  const acts = (xs: Array<[number, string, string]>) =>
    xs.map(([seat, stage, action], i) => ({ ord: i + 1, seat, stage, action }));

  it('a person wager on the street names that person, whatever else is in the hand', () => {
    const a = acts([
      [1, 'river', 'check'],
      [4, 'river', 'bet'],
      [2, 'river', 'call'],
    ]);
    expect(decisionTrafficBand(maps, 'PLO5', players, a, 3, 2)).toEqual({
      band: 'rest',
      people: 3,
    });
  });

  it('a Horse wager or none: the highest band among the people still in; folded people are out', () => {
    const a = acts([
      [1, 'flop', 'fold'],
      [3, 'turn', 'check'],
      [4, 'turn', 'check'],
      [2, 'turn', 'bet'],
    ]);
    const r = decisionTrafficBand(maps, 'plo5', players, a, 4, 2);
    expect(r).toEqual({ band: 'top3', people: 2 });
    expect(r.band).toBe(bandOfPeople(maps.plo5, ['mid', 'small']));
    const noPeople = acts([
      [1, 'flop', 'fold'],
      [3, 'flop', 'fold'],
      [4, 'flop', 'fold'],
      [2, 'turn', 'check'],
    ]);
    expect(decisionTrafficBand(maps, 'plo5', players, noPeople, 4, 2)).toEqual({
      band: 'horse',
      people: 0,
    });
    expect(decisionTrafficBand(null, 'plo5', players, a, 4, 2).band).toBe('unbanded');
  });
});
