/**
 * "VERSUS YOU" counts exactly what its doc comment says (lane FORMAT-VERSUS, 2026-12-03): every counter pinned from
 * hand-built public hand rows, the entitled-viewer predicate, and idempotency.
 */
import { describe, expect, it } from 'vitest';
import {
  handRecordFromRow,
  type HudHandRecord,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import { fixtureRow, U, type FixtureHand } from './PlayerHudFormatFixtures.js';
import {
  PLAYER_HUD_VERSUS_KEYS,
  applyPlayerHudVersusHand,
  emptyPlayerHudVersusProfile,
  extractPlayerHudVersusCounts,
  playerHudVersusCountRows,
  validPlayerHudVersusProfile,
} from './PlayerHudVersusProfile.js';

const rec = (h: FixtureHand): HudHandRecord => {
  const r = handRecordFromRow(fixtureRow(h));
  if (typeof r === 'string') throw new Error(`fixture refused: ${r}`);
  return r;
};
const only = (...seats: number[]) => {
  const set = new Set(seats.map(U));
  return (u: string) => set.has(u);
};
/** 'viewerSeat>opponentSeat' -> the pair's whole counter map */
const pairs = (h: FixtureHand, entitled: (u: string) => boolean) => {
  const seatOf = new Map(Object.keys(h.stacks).map((s) => [U(Number(s)), Number(s)]));
  const out: Record<string, Record<string, [number, number]>> = {};
  for (const p of extractPlayerHudVersusCounts(rec(h), entitled))
    out[`${seatOf.get(p.viewer)}>${seatOf.get(p.opponent)}`] = Object.fromEntries(
      [...p.counts].sort()
    );
  return out;
};
const blinds: FixtureHand['acts'] = [
  [2, 'sb', 50],
  [3, 'bb', 100],
];
const deep = { 1: 10_000, 2: 10_000, 3: 10_000 };
const board = ['2c', '7d', '9h', 'Ks', '3c'];

describe('who is recorded', () => {
  const hand: FixtureHand = {
    id: 1,
    button: 1,
    stacks: deep,
    acts: [...blinds, [1, 'fold'], [2, 'fold']],
  };
  it('nobody entitled: nothing', () => {
    expect(extractPlayerHudVersusCounts(rec(hand), () => false)).toEqual([]);
  });
  it('a predicate that throws counts as not entitled', () => {
    expect(
      extractPlayerHudVersusCounts(rec(hand), () => {
        throw new Error('entitlement cache down');
      })
    ).toEqual([]);
  });
  it('one entitled viewer: one pair per other dealt player, and never himself', () => {
    expect(Object.keys(pairs(hand, only(1))).sort()).toEqual(['1>2', '1>3']);
  });
  it('two entitled viewers: each against every other dealt player', () => {
    expect(Object.keys(pairs(hand, only(1, 3))).sort()).toEqual(['1>2', '1>3', '3>1', '3>2']);
  });
  it('a viewer who is entitled but not dealt in has no pair', () => {
    expect(Object.keys(pairs(hand, only(7)))).toEqual([]);
  });
  it('the predicate is asked about viewers only, once per dealt player', () => {
    const asked: string[] = [];
    extractPlayerHudVersusCounts(rec(hand), (u) => {
      asked.push(u);
      return u === U(1);
    });
    expect(asked.sort()).toEqual([U(1), U(2), U(3)]);
  });
  it('hands together with no flop: dealt together, not a contested flop', () => {
    expect(pairs(hand, only(1))).toEqual({ '1>2': { hands: [1, 0] }, '1>3': { hands: [1, 0] } });
  });
});

describe('three-bet the viewer, continuation bet into the viewer', () => {
  // the viewer opens the button, the small blind three-bets, the big blind folds, the viewer calls;
  // the small blind bets the flop and the viewer folds
  const hand: FixtureHand = {
    id: 2,
    button: 1,
    stacks: deep,
    acts: [
      ...blinds,
      [1, 'raise', 250],
      [2, 'raise', 800],
      [3, 'fold'],
      [1, 'call', 550],
      ['flop'],
      [2, 'bet', 600],
      [1, 'fold'],
    ],
    board: board.slice(0, 3),
    winners: [2],
  };
  it('counts the viewer on the button exactly', () => {
    expect(pairs(hand, only(1))).toEqual({
      '1>2': { cbet: [1, 1], hands: [1, 1], threeBet: [1, 1] },
      // the big blind acted with two raises standing: he never faced the open alone
      '1>3': { hands: [1, 0] },
    });
  });
  it('the same hand seen by the three-bettor: the opener called the three-bet and folded to the continuation bet', () => {
    expect(pairs(hand, only(2))).toEqual({
      '2>1': { foldTo3Bet: [1, 0], foldToCbet: [1, 1], hands: [1, 1] },
      '2>3': { hands: [1, 0] },
    });
  });
  it('an opponent who just calls or folds to the open had the three-bet opportunity and missed it', () => {
    expect(
      pairs(
        {
          id: 3,
          button: 1,
          stacks: deep,
          acts: [
            ...blinds,
            [1, 'raise', 250],
            [2, 'fold'],
            [3, 'call', 150],
            ['flop'],
            [3, 'check'],
            [1, 'check'],
          ],
          board: board.slice(0, 3),
        },
        only(1)
      )
    ).toEqual({
      '1>2': { hands: [1, 0], threeBet: [1, 0] },
      '1>3': { hands: [1, 1], threeBet: [1, 0] },
    });
  });
});

describe('fold to the viewer three-bet', () => {
  it('the opener folds to it', () => {
    expect(
      pairs(
        {
          id: 4,
          button: 1,
          stacks: deep,
          acts: [...blinds, [1, 'raise', 250], [2, 'raise', 900], [3, 'fold'], [1, 'fold']],
        },
        only(2)
      )
    ).toEqual({ '2>1': { foldTo3Bet: [1, 1], hands: [1, 0] }, '2>3': { hands: [1, 0] } });
  });
  it('a four-bet by a third player before the opener acts removes the opportunity', () => {
    expect(
      pairs(
        {
          id: 5,
          button: 1,
          stacks: deep,
          acts: [
            ...blinds,
            [1, 'raise', 250],
            [2, 'raise', 900],
            [3, 'raise', 2500],
            [1, 'fold'],
            [2, 'fold'],
          ],
        },
        only(2)
      )
    ).toEqual({ '2>1': { hands: [1, 0] }, '2>3': { hands: [1, 0] } });
  });
});

describe('continuation bets', () => {
  const pre: FixtureHand['acts'] = [
    ...blinds,
    [1, 'raise', 250],
    [2, 'fold'],
    [3, 'call', 150],
    ['flop'],
  ];
  it('the viewer bets the flop and the opponent folds', () => {
    expect(
      pairs(
        {
          id: 6,
          button: 1,
          stacks: deep,
          acts: [...pre, [3, 'check'], [1, 'bet', 300], [3, 'fold']],
          board: board.slice(0, 3),
        },
        only(1)
      )['1>3']
    ).toEqual({ foldToCbet: [1, 1], hands: [1, 1], threeBet: [1, 0] });
  });
  it('the opponent calls it: an opportunity without a hit; a later raise is not a second one', () => {
    expect(
      pairs(
        {
          id: 7,
          button: 1,
          stacks: deep,
          acts: [...pre, [3, 'check'], [1, 'bet', 300], [3, 'raise', 900], [1, 'call', 600]],
          board: board.slice(0, 3),
        },
        only(1)
      )['1>3']
    ).toEqual({ foldToCbet: [1, 0], hands: [1, 1], threeBet: [1, 0] });
  });
  it('the preflop raiser checks the flop: a continuation bet opportunity missed, seen by the caller', () => {
    expect(
      pairs(
        {
          id: 8,
          button: 1,
          stacks: deep,
          acts: [...pre, [3, 'check'], [1, 'check']],
          board: board.slice(0, 3),
        },
        only(3)
      )['3>1']
    ).toEqual({ cbet: [1, 0], hands: [1, 1] });
  });
  it('a lead into the preflop raiser is not a continuation bet, and removes his opportunity', () => {
    expect(
      pairs(
        {
          id: 9,
          button: 1,
          stacks: deep,
          acts: [...pre, [3, 'bet', 200], [1, 'fold']],
          board: board.slice(0, 3),
        },
        only(1, 3)
      )
    ).toEqual({
      '1>2': { hands: [1, 0], threeBet: [1, 0] },
      '1>3': { hands: [1, 1], threeBet: [1, 0] },
      '3>1': { hands: [1, 1] },
      '3>2': { hands: [1, 0] },
    });
  });
  it('a limped pot has no continuation bet', () => {
    expect(
      pairs(
        {
          id: 10,
          button: 1,
          stacks: deep,
          acts: [
            ...blinds,
            [1, 'call', 100],
            [2, 'call', 50],
            [3, 'check'],
            ['flop'],
            [2, 'check'],
            [3, 'check'],
            [1, 'bet', 200],
            [2, 'fold'],
            [3, 'fold'],
          ],
          board: board.slice(0, 3),
        },
        only(1)
      )
    ).toEqual({ '1>2': { hands: [1, 1] }, '1>3': { hands: [1, 1] } });
  });
  it('a viewer who is all-in is not bet into', () => {
    const got = pairs(
      {
        id: 11,
        button: 1,
        stacks: { 1: 10_000, 2: 200, 3: 10_000 },
        // the button opens, the small blind calls all-in for less, the big blind calls; the button bets the flop
        acts: [
          ...blinds,
          [1, 'raise', 250],
          [2, 'all_in'],
          [3, 'call', 150],
          ['flop'],
          [3, 'check'],
          [1, 'bet', 300],
          [3, 'fold'],
        ],
        board,
        showdown: [1, 2],
        winners: [2],
      },
      only(2, 3)
    );
    expect(got['2>1']).toEqual({ hands: [1, 1], showdownLost: [1, 1], showdownWon: [1, 0] });
    expect(got['3>1']).toEqual({ cbet: [1, 1], hands: [1, 1] });
  });
});

describe('showdowns between them', () => {
  const acts: FixtureHand['acts'] = [
    ...blinds,
    [1, 'raise', 250],
    [2, 'fold'],
    [3, 'call', 150],
    ['flop'],
    [3, 'check'],
    [1, 'check'],
    ['turn'],
    [3, 'check'],
    [1, 'check'],
    ['river'],
    [3, 'check'],
    [1, 'check'],
  ];
  it('the opponent wins', () => {
    const got = pairs(
      { id: 12, button: 1, stacks: deep, acts, board, showdown: [3, -1], winners: [3] },
      only(1)
    );
    expect(got['1>3']).toEqual({
      hands: [1, 1],
      showdownLost: [1, 0],
      showdownWon: [1, 1],
      threeBet: [1, 0],
    });
    // the folder was not at the showdown
    expect(got['1>2']).toEqual({ hands: [1, 0], threeBet: [1, 0] });
  });
  it('the viewer wins; when both are among the winners neither beat the other (REVIEW L8)', () => {
    expect(
      pairs(
        { id: 13, button: 1, stacks: deep, acts, board, showdown: [1, 3], winners: [1] },
        only(1)
      )['1>3']
    ).toMatchObject({
      showdownWon: [1, 0],
      showdownLost: [1, 1],
    });
    // both named as winners: a split pot, or one took the main pot and the other a side pot. The record cannot
    // say who beat whom, so the showdown is counted and nobody is given the win (it used to be a win for each)
    expect(
      pairs(
        { id: 14, button: 1, stacks: deep, acts, board, showdown: [1, 3], winners: [1, 3] },
        only(1)
      )['1>3']
    ).toMatchObject({
      showdownWon: [1, 0],
      showdownLost: [1, 0],
    });
    // a third player takes everything: both lost, and again neither beat the other
    expect(
      pairs(
        { id: 16, button: 1, stacks: deep, acts, board, showdown: [1, 3], winners: [2] },
        only(1)
      )['1>3']
    ).toMatchObject({
      showdownWon: [1, 0],
      showdownLost: [1, 0],
    });
  });
  it('a hand won without a showdown is not one', () => {
    const got = pairs(
      {
        id: 15,
        button: 1,
        stacks: deep,
        acts: acts.slice(0, 7),
        board: board.slice(0, 3),
        winners: [1],
      },
      only(1)
    );
    expect(got['1>3'].showdownWon).toBeUndefined();
  });
  it('a preflop all-in run-out is a contested flop and a showdown', () => {
    expect(
      pairs(
        {
          id: 16,
          button: 1,
          stacks: { 1: 1000, 2: 1000 },
          acts: [
            [1, 'sb', 50],
            [2, 'bb', 100],
            [1, 'all_in'],
            [2, 'call', 900],
          ],
          board,
          showdown: [1, 2],
          winners: [2],
        },
        only(1)
      )
    ).toEqual({
      '1>2': { hands: [1, 1], showdownLost: [1, 0], showdownWon: [1, 1], threeBet: [1, 0] },
    });
  });
});

describe('applying to a pair profile', () => {
  const hand: FixtureHand = {
    id: 20,
    button: 1,
    stacks: deep,
    acts: [...blinds, [1, 'raise', 250], [2, 'raise', 800], [3, 'fold'], [1, 'fold']],
  };
  it('is idempotent per hand id and refuses another pair or family', () => {
    const r = rec(hand);
    const [pair, other] = extractPlayerHudVersusCounts(r, only(1));
    const p = emptyPlayerHudVersusProfile(U(1), U(2), 'nlh');
    expect(applyPlayerHudVersusHand(p, r, pair)).toBeNull();
    const once = structuredClone(p);
    expect(once.hands).toBe(1);
    expect(once.c).toEqual({ hands: [1, 0], threeBet: [1, 1] });
    expect(applyPlayerHudVersusHand(p, r, pair)).toBe('duplicate');
    expect(applyPlayerHudVersusHand(p, r, other)).toBe('pair');
    expect(applyPlayerHudVersusHand(emptyPlayerHudVersusProfile(U(1), U(2), 'plo4'), r, pair)).toBe(
      'family'
    );
    expect(p).toEqual(once);
    const again = rec({ ...hand, id: 21 });
    expect(
      applyPlayerHudVersusHand(p, again, extractPlayerHudVersusCounts(again, only(1))[0])
    ).toBeNull();
    expect(p.c).toEqual({ hands: [2, 0], threeBet: [2, 2] });
    expect(validPlayerHudVersusProfile(JSON.parse(JSON.stringify(p)))).toBe(true);
  });
  it('gives the reader seven rows of raw counts with player-facing labels', () => {
    const r = rec(hand);
    const p = emptyPlayerHudVersusProfile(U(1), U(2), 'nlh');
    applyPlayerHudVersusHand(p, r, extractPlayerHudVersusCounts(r, only(1))[0]);
    const rows = playerHudVersusCountRows(p);
    expect(rows.map((x) => x.id)).toEqual(PLAYER_HUD_VERSUS_KEYS.map((k) => `vs.${k}`));
    expect(rows[0]).toEqual({ id: 'vs.hands', label: 'Hands Together', n: 1, hits: 0 });
    expect(rows[1]).toEqual({ id: 'vs.threeBet', label: '3-Bet Your Open', n: 1, hits: 1 });
    for (const x of rows) expect(x.label).not.toContain(String.fromCharCode(0x2014));
  });
  it('refuses a stored pair of one player with himself, or an unknown counter', () => {
    const p = emptyPlayerHudVersusProfile(U(1), U(2), 'nlh');
    expect(validPlayerHudVersusProfile(p)).toBe(true);
    expect(validPlayerHudVersusProfile({ ...p, opponent: U(1) })).toBe(false);
    expect(validPlayerHudVersusProfile({ ...p, c: { vpip: [1, 1] } })).toBe(false);
  });
});
