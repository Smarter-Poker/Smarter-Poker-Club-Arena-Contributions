/**
 * THE FORMAT PROFILE counts exactly what its doc comment says (lane FORMAT-VERSUS, 2026-12-03). Every statistic is
 * pinned from hand-built public hand rows: the expected maps below are the WHOLE counter map of each player, so a
 * counter that should not move is pinned too.
 */
import { describe, expect, it } from 'vitest';
import {
  extractHandDeltas,
  handRecordFromRow,
  type HudHandRecord,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import { PLAYER_HUD_RECENT_IDS } from './PlayerHudFormatCounters.js';
import { fixtureRow, U, type FixtureHand } from './PlayerHudFormatFixtures.js';
import {
  PLAYER_HUD_SHORT_STATS,
  PLAYER_HUD_STACK_BANDS,
  applyPlayerHudFormatHand,
  emptyPlayerHudFormatProfile,
  extractPlayerHudFormatCounts,
  playerHudFormatCountRows,
  playerHudFormatCounterKeys,
  playerHudFormatGroup,
  playerHudSpinSize,
  playerHudStackBand,
  playerHudStartStacks,
  validPlayerHudFormatProfile,
  type PlayerHudFormatGroup,
} from './PlayerHudFormatProfile.js';

const rec = (h: FixtureHand): HudHandRecord => {
  const r = handRecordFromRow(fixtureRow(h));
  if (typeof r === 'string') throw new Error(`fixture refused: ${r}`);
  return r;
};
/** every dealt player's whole counter map, as plain objects keyed by seat number */
const counts = (h: FixtureHand, group: PlayerHudFormatGroup) => {
  const out: Record<number, Record<string, [number, number]>> = {};
  const m = extractPlayerHudFormatCounts(rec(h), group);
  for (const seat of Object.keys(h.stacks).map(Number))
    out[seat] = Object.fromEntries([...(m.get(U(seat)) ?? new Map())].sort());
  return out;
};
const sorted = (o: Record<string, [number, number]>) =>
  Object.fromEntries(Object.entries(o).sort());

// three-handed, blinds 50/100: seat 1 button, seat 2 small blind, seat 3 big blind
const blinds3: FixtureHand['acts'] = [
  [2, 'sb', 50],
  [3, 'bb', 100],
];

describe('format groups, bands and keys', () => {
  it('maps the five contract formats to three groups', () => {
    expect(playerHudFormatGroup('cash')).toBe('cash');
    expect(playerHudFormatGroup('tournament')).toBe('tournament');
    expect(playerHudFormatGroup('sng')).toBe('tournament');
    expect(playerHudFormatGroup('satellite')).toBe('tournament');
    expect(playerHudFormatGroup('spin')).toBe('spin');
  });
  it('bands the effective stack with the lower edge inclusive', () => {
    expect([0, 9.99, 10, 14.99, 15, 24.99, 25, 39.99, 40, 300].map(playerHudStackBand)).toEqual([
      'b10',
      'b10',
      'b15',
      'b15',
      'b25',
      'b25',
      'b40',
      'b40',
      'b40p',
      'b40p',
    ]);
  });
  it('splits spins by players dealt in', () => {
    expect([1, 2, 3, 4].map(playerHudSpinSize)).toEqual([null, 'hu', '3h', null]);
  });
  it('registers 4 keys for cash, 28 for tournaments and 84 for spins', () => {
    expect(playerHudFormatCounterKeys('cash')).toEqual(['vpip', 'pfr', 'threeBet', 'foldTo3Bet']);
    expect(playerHudFormatCounterKeys('tournament')).toHaveLength(28);
    expect(playerHudFormatCounterKeys('spin')).toHaveLength(84);
    expect(new Set(playerHudFormatCounterKeys('spin')).size).toBe(84);
  });
});

describe('open shove, call shove, fold the big blind (tournament)', () => {
  // button 8bb shoves first in; small blind (20bb) folds; big blind (15bb) calls
  const hand: FixtureHand = {
    id: 1,
    tournament: 1,
    button: 1,
    stacks: { 1: 800, 2: 2000, 3: 1500 },
    acts: [...blinds3, [1, 'all_in'], [2, 'fold'], [3, 'call', 700]],
    board: ['2c', '7d', '9h', 'Ks', '3c'],
    showdown: [1, 3],
    winners: [3],
  };
  it('counts each player exactly', () => {
    expect(counts(hand, 'tournament')).toEqual({
      1: sorted({ vpip: [1, 1], pfr: [1, 1], openShove: [1, 1], 'openShove@b10': [1, 1] }),
      2: sorted({
        vpip: [1, 0],
        pfr: [1, 0],
        threeBet: [1, 0],
        callShove: [1, 0],
        // 20bb himself, but the largest live opponent has 15bb
        'callShove@b25': [1, 0],
      }),
      3: sorted({
        vpip: [1, 1],
        pfr: [1, 0],
        threeBet: [1, 0],
        // the small blind has folded: the only live opponent is the 8bb shover
        callShove: [1, 1],
        'callShove@b10': [1, 1],
        foldBbToRaise: [1, 0],
        'foldBbToRaise@b10': [1, 0],
      }),
    });
  });
  it('an ante changes nothing (it is dead money, not a stack and not a voluntary action)', () => {
    const withAntes: FixtureHand = {
      ...hand,
      id: 2,
      stacks: { 1: 810, 2: 2010, 3: 1510 },
      acts: [[1, 'ante', 10], [2, 'ante', 10], [3, 'ante', 10], ...hand.acts],
    };
    expect(counts(withAntes, 'tournament')).toEqual(counts(hand, 'tournament'));
  });
  it('the cash group keeps the four base statistics only', () => {
    expect(counts({ ...hand, tournament: null }, 'cash')).toEqual({
      1: sorted({ vpip: [1, 1], pfr: [1, 1] }),
      2: sorted({ vpip: [1, 0], pfr: [1, 0], threeBet: [1, 0] }),
      3: sorted({ vpip: [1, 1], pfr: [1, 0], threeBet: [1, 0] }),
    });
  });
  it('the spin group keeps every counter again under three-handed', () => {
    const spin = counts(hand, 'spin');
    const tournament = counts(hand, 'tournament');
    for (const seat of [1, 2, 3]) {
      const expected: Record<string, [number, number]> = {};
      for (const [k, v] of Object.entries(tournament[seat])) {
        expected[k] = v;
        expected[`${k}#3h`] = v;
      }
      expect(spin[seat]).toEqual(sorted(expected));
    }
  });
  it('the base statistics are the lifetime profile own events', () => {
    const r = rec(hand);
    const mine = extractPlayerHudFormatCounts(r, 'tournament');
    for (const d of extractHandDeltas(r)) {
      const m = mine.get(d.user)!;
      for (const [source, key] of [
        ['pf.vpip', 'vpip'],
        ['pf.pfr', 'pfr'],
        ['pf.3bet', 'threeBet'],
        ['pf.f3bet', 'foldTo3Bet'],
      ])
        expect(m.get(key) ?? [0, 0]).toEqual(d.stats.get(source) ?? [0, 0]);
    }
  });
});

describe('limped pots and walks', () => {
  it('a limped pot: only the first limper was first in; a checked big blind had a decision but no shove spot', () => {
    expect(
      counts(
        {
          id: 3,
          tournament: 1,
          button: 1,
          stacks: { 1: 3000, 2: 3000, 3: 3000 },
          acts: [...blinds3, [1, 'call', 100], [2, 'call', 50], [3, 'check']],
        },
        'tournament'
      )
    ).toEqual({
      1: sorted({ vpip: [1, 1], pfr: [1, 0], openShove: [1, 0], 'openShove@b40': [1, 0] }),
      2: sorted({ vpip: [1, 1], pfr: [1, 0] }),
      3: sorted({ vpip: [1, 0], pfr: [1, 0] }),
    });
  });
  it('a walk: both folders were first in, the big blind has no opportunity of any kind', () => {
    const hand: FixtureHand = {
      id: 4,
      tournament: 1,
      button: 1,
      stacks: { 1: 1200, 2: 900, 3: 5000 },
      acts: [...blinds3, [1, 'fold'], [2, 'fold']],
      winners: [3],
    };
    expect(counts(hand, 'tournament')).toEqual({
      // 12bb against the small blind's 9bb and the walked big blind's starting stack
      1: sorted({ vpip: [1, 0], pfr: [1, 0], openShove: [1, 0], 'openShove@b15': [1, 0] }),
      2: sorted({ vpip: [1, 0], pfr: [1, 0], openShove: [1, 0], 'openShove@b10': [1, 0] }),
      3: {},
    });
    // the walked big blind never acted. The hand row holds his stack at the END of the hand (5,050: he won the
    // small blind); what he STARTED with is that less what the other seats posted, and it is not a recorded node
    expect(fixtureRow(hand).players).toContainEqual(
      expect.objectContaining({ userId: U(3), stack: 5050 })
    );
    const stacks = playerHudStartStacks(rec(hand));
    expect(stacks.get(U(1))).toEqual({ stack: 1200, recorded: true });
    expect(stacks.get(U(2))).toEqual({ stack: 900, recorded: true });
    expect(stacks.get(U(3))).toEqual({ stack: 5000, recorded: false });
  });
  it('REVIEW L8: a walked big blind sets the band by what he STARTED with, not what he ended with', () => {
    // the big blind starts with 980 (9.8bb) and ends with 1,030 after the walk; the folders have 30bb. For the small
    // blind, who folds when only the big blind is left, the effective stack is the big blind's: 9.8bb, under 10.
    // The end-of-hand figure (10.3bb) put him in the 10-15bb band.
    const hand: FixtureHand = {
      id: 40,
      tournament: 1,
      button: 1,
      stacks: { 1: 3000, 2: 3000, 3: 980 },
      acts: [...blinds3, [1, 'fold'], [2, 'fold']],
      winners: [3],
    };
    expect(fixtureRow(hand).players).toContainEqual(
      expect.objectContaining({ userId: U(3), stack: 1030 })
    );
    expect(playerHudStartStacks(rec(hand)).get(U(3))).toEqual({ stack: 980, recorded: false });
    const got = counts(hand, 'tournament');
    // the button still had the small blind's 30bb behind him: 30bb effective
    expect(got[1]).toMatchObject({ 'openShove@b40': [1, 0] });
    expect(got[2]).toMatchObject({ 'openShove@b10': [1, 0] });
    expect(got[2]['openShove@b15']).toBeUndefined();
    // with antes: each seat antes 10; the big blind won the small blind and the two other antes
    const withAntes: FixtureHand = {
      ...hand,
      id: 41,
      acts: [
        [1, 'ante', 10],
        [2, 'ante', 10],
        [3, 'ante', 10],
        ...blinds3,
        [1, 'fold'],
        [2, 'fold'],
      ],
    };
    // 980 less his own ante: the 970 he had when the blinds went in (an ante is never part of the figure)
    expect(playerHudStartStacks(rec(withAntes)).get(U(3))).toEqual({ stack: 970, recorded: false });
  });
  it('REVIEW L8: a seat all-in from its blind started with what it posted, whatever it ended the hand with', () => {
    // heads-up: the big blind has 60 chips, all of them go in as his blind and he never acts. He loses and ends
    // with nothing, so the hand row said nothing about him and the button was banded by his own 30bb
    const hand: FixtureHand = {
      id: 42,
      tournament: 1,
      button: 1,
      stacks: { 1: 3000, 2: 60 },
      acts: [
        [1, 'sb', 50],
        [2, 'bb', 60],
        [1, 'call', 10],
      ],
      board: ['2c', '7d', '9h', 'Ks', '3c'],
      showdown: [1, 2],
      winners: [1],
    };
    expect(fixtureRow(hand).players).toContainEqual(
      expect.objectContaining({ userId: U(2), stack: 0 })
    );
    expect(playerHudStartStacks(rec(hand)).get(U(2))).toEqual({ stack: 60, recorded: false });
    // the button's decision was played for 0.6bb effective
    expect(counts(hand, 'tournament')[1]).toMatchObject({ 'openShove@b10': [1, 0] });
    expect(counts(hand, 'tournament')[1]['openShove@b40']).toBeUndefined();
  });
  it('a first-in all-in for less than the big blind is an open shove and not a raise', () => {
    expect(
      counts(
        {
          id: 5,
          tournament: 1,
          button: 1,
          stacks: { 1: 60, 2: 3000, 3: 3000 },
          acts: [...blinds3, [1, 'all_in'], [2, 'fold'], [3, 'check']],
        },
        'tournament'
      )
    ).toEqual({
      1: sorted({ vpip: [1, 1], pfr: [1, 0], openShove: [1, 1], 'openShove@b10': [1, 1] }),
      // nobody raised: no shove to call, no three-bet spot, and he was not first in
      2: sorted({ vpip: [1, 0], pfr: [1, 0] }),
      3: sorted({ vpip: [1, 0], pfr: [1, 0] }),
    });
  });
});

describe('resteal shove and fold to three-bet', () => {
  it('an all-in over an open: resteal for the shover, call shove for those who face it', () => {
    expect(
      counts(
        {
          id: 6,
          tournament: 1,
          button: 1,
          stacks: { 1: 2500, 2: 1200, 3: 3000 },
          acts: [...blinds3, [1, 'raise', 200], [2, 'all_in'], [3, 'fold'], [1, 'call', 1000]],
          board: ['2c', '7d', '9h', 'Ks', '3c'],
          showdown: [1, 2],
          winners: [1],
        },
        'tournament'
      )
    ).toEqual({
      1: sorted({
        vpip: [1, 1],
        pfr: [1, 1],
        foldTo3Bet: [1, 0],
        // 25bb against the big blind's 30bb when he opens
        openShove: [1, 0],
        'openShove@b40': [1, 0],
        // the big blind has folded when the shove comes back: 12bb effective
        callShove: [1, 1],
        'callShove@b15': [1, 1],
      }),
      2: sorted({
        vpip: [1, 1],
        pfr: [1, 1],
        threeBet: [1, 1],
        restealShove: [1, 1],
        'restealShove@b15': [1, 1],
      }),
      // his first decision faces two raises: no fold-the-big-blind opportunity, but he faces a shove
      3: sorted({ vpip: [1, 0], pfr: [1, 0], callShove: [1, 0], 'callShove@b40': [1, 0] }),
    });
  });
  it('a three-bet that is not all-in is a resteal opportunity missed; a call for less is not a resteal', () => {
    expect(
      counts(
        {
          id: 7,
          tournament: 1,
          button: 1,
          stacks: { 1: 5000, 2: 5000, 3: 150 },
          acts: [...blinds3, [1, 'raise', 250], [2, 'raise', 800], [3, 'all_in'], [1, 'fold']],
        },
        'tournament'
      )
    ).toEqual({
      1: sorted({
        vpip: [1, 1],
        pfr: [1, 1],
        foldTo3Bet: [1, 1],
        openShove: [1, 0],
        'openShove@b40p': [1, 0],
      }),
      2: sorted({
        vpip: [1, 1],
        pfr: [1, 1],
        threeBet: [1, 1],
        restealShove: [1, 0],
        'restealShove@b40p': [1, 0],
      }),
      // 1.5bb all-in for less than the standing bet: a call. Two raises stood at his first decision.
      3: sorted({ vpip: [1, 1], pfr: [1, 0] }),
    });
  });
  it('multiway all-ins: the over-shove calls the first shove; the caller behind faces a shove once', () => {
    expect(
      counts(
        {
          id: 8,
          tournament: 1,
          button: 1,
          stacks: { 1: 500, 2: 900, 3: 2000 },
          acts: [...blinds3, [1, 'all_in'], [2, 'all_in'], [3, 'call', 800]],
          board: ['2c', '7d', '9h', 'Ks', '3c'],
          showdown: [1, 2, 3],
          winners: [2],
        },
        'tournament'
      )
    ).toEqual({
      1: sorted({ vpip: [1, 1], pfr: [1, 1], openShove: [1, 1], 'openShove@b10': [1, 1] }),
      2: sorted({
        vpip: [1, 1],
        pfr: [1, 1],
        threeBet: [1, 1],
        callShove: [1, 1],
        'callShove@b10': [1, 1],
      }),
      3: sorted({ vpip: [1, 1], pfr: [1, 0], callShove: [1, 1], 'callShove@b10': [1, 1] }),
    });
  });
});

describe('heads-up blinds (spin)', () => {
  // heads-up the button posts the small blind and acts first
  const hand: FixtureHand = {
    id: 9,
    tournament: 2,
    button: 1,
    stacks: { 1: 1400, 2: 1400 },
    acts: [
      [1, 'sb', 50],
      [2, 'bb', 100],
      [1, 'raise', 200],
      [2, 'fold'],
    ],
  };
  it('the button opens, the big blind folds: every counter also under heads-up', () => {
    expect(counts(hand, 'spin')).toEqual({
      1: sorted({
        vpip: [1, 1],
        'vpip#hu': [1, 1],
        pfr: [1, 1],
        'pfr#hu': [1, 1],
        openShove: [1, 0],
        'openShove#hu': [1, 0],
        'openShove@b15': [1, 0],
        'openShove@b15#hu': [1, 0],
      }),
      2: sorted({
        vpip: [1, 0],
        'vpip#hu': [1, 0],
        pfr: [1, 0],
        'pfr#hu': [1, 0],
        threeBet: [1, 0],
        'threeBet#hu': [1, 0],
        restealShove: [1, 0],
        'restealShove#hu': [1, 0],
        'restealShove@b15': [1, 0],
        'restealShove@b15#hu': [1, 0],
        foldBbToRaise: [1, 1],
        'foldBbToRaise#hu': [1, 1],
        'foldBbToRaise@b15': [1, 1],
        'foldBbToRaise@b15#hu': [1, 1],
      }),
    });
  });
  it('the heads-up button shoves and the big blind calls', () => {
    expect(
      counts(
        {
          ...hand,
          id: 10,
          acts: [
            [1, 'sb', 50],
            [2, 'bb', 100],
            [1, 'all_in'],
            [2, 'call', 1300],
          ],
        },
        'tournament'
      )
    ).toEqual({
      1: sorted({ vpip: [1, 1], pfr: [1, 1], openShove: [1, 1], 'openShove@b15': [1, 1] }),
      2: sorted({
        vpip: [1, 1],
        pfr: [1, 0],
        threeBet: [1, 0],
        callShove: [1, 1],
        'callShove@b15': [1, 1],
        foldBbToRaise: [1, 0],
        'foldBbToRaise@b15': [1, 0],
      }),
    });
  });
});

describe('hands recorded without the public node', () => {
  it('count the totals and no band', () => {
    const got = counts(
      {
        id: 11,
        tournament: 1,
        button: 1,
        stacks: { 1: 800, 2: 2000, 3: 1500 },
        acts: [...blinds3, [1, 'all_in', 800], [2, 'fold'], [3, 'call', 700]],
        noNodes: true,
      },
      'tournament'
    );
    expect(got[1]).toEqual(sorted({ vpip: [1, 1], pfr: [1, 1], openShove: [1, 1] }));
    expect(got[3]).toEqual(
      sorted({
        vpip: [1, 1],
        pfr: [1, 0],
        threeBet: [1, 0],
        callShove: [1, 1],
        foldBbToRaise: [1, 0],
      })
    );
  });
});

describe('applying hands to a profile', () => {
  const hand: FixtureHand = {
    id: 20,
    tournament: 1,
    button: 1,
    stacks: { 1: 800, 2: 2000, 3: 1500 },
    acts: [...blinds3, [1, 'all_in'], [2, 'fold'], [3, 'call', 700]],
  };
  it('is idempotent per hand id and refuses the wrong family, group and player', () => {
    const p = emptyPlayerHudFormatProfile(U(1), 'nlh', 'tournament');
    const r = rec(hand);
    expect(applyPlayerHudFormatHand(p, r, 'tournament')).toBeNull();
    const once = structuredClone(p);
    expect(once.hands).toBe(1);
    expect(once.wm).toBe(r.at);
    expect(once.c).toEqual({
      vpip: [1, 1],
      pfr: [1, 1],
      openShove: [1, 1],
      'openShove@b10': [1, 1],
    });
    expect(applyPlayerHudFormatHand(p, r, 'tournament')).toBe('duplicate');
    expect(p).toEqual(once);
    expect(applyPlayerHudFormatHand(p, r, 'spin')).toBe('format');
    expect(
      applyPlayerHudFormatHand(p, rec({ ...hand, id: 21, variant: 'plo5' }), 'tournament')
    ).toBe('family');
    const stranger = emptyPlayerHudFormatProfile(U(9), 'nlh', 'tournament');
    expect(applyPlayerHudFormatHand(stranger, r, 'tournament')).toBe('not_dealt');
    expect(p).toEqual(once);
    expect(stranger.hands).toBe(0);
  });
  it('sums hands exactly and keeps a bounded ring of ids', () => {
    const p = emptyPlayerHudFormatProfile(U(1), 'nlh', 'tournament');
    for (let i = 0; i < PLAYER_HUD_RECENT_IDS + 40; i++)
      expect(applyPlayerHudFormatHand(p, rec({ ...hand, id: 100 + i }), 'tournament')).toBeNull();
    const n = PLAYER_HUD_RECENT_IDS + 40;
    expect(p.hands).toBe(n);
    expect(p.c).toEqual({ vpip: [n, n], pfr: [n, n], openShove: [n, n], 'openShove@b10': [n, n] });
    expect(p.ids).toHaveLength(PLAYER_HUD_RECENT_IDS);
    expect(validPlayerHudFormatProfile(p)).toBe(true);
    expect(validPlayerHudFormatProfile(JSON.parse(JSON.stringify(p)))).toBe(true);
  });
  it('every band of a statistic sums to its total when the public node is recorded', () => {
    const p = emptyPlayerHudFormatProfile(U(3), 'nlh', 'tournament');
    const stacks = [300, 1200, 2000, 3000, 9000];
    stacks.forEach((s, i) =>
      applyPlayerHudFormatHand(
        p,
        rec({
          ...hand,
          id: 300 + i,
          stacks: { 1: 20_000, 2: 20_000, 3: s },
          acts: [...blinds3, [1, 'all_in'], [2, 'fold'], [3, 'fold']],
        }),
        'tournament'
      )
    );
    for (const s of PLAYER_HUD_SHORT_STATS) {
      const total = p.c[s] ?? [0, 0];
      const bands = PLAYER_HUD_STACK_BANDS.map((b) => p.c[`${s}@${b}`] ?? [0, 0]);
      expect([bands.reduce((a, c) => a + c[0], 0), bands.reduce((a, c) => a + c[1], 0)]).toEqual(
        total
      );
    }
    expect(PLAYER_HUD_STACK_BANDS.map((b) => p.c[`foldBbToRaise@${b}`])).toEqual([
      [1, 1],
      [1, 1],
      [1, 1],
      [1, 1],
      [1, 1],
    ]);
  });
  it('refuses a stored profile with a counter this build does not register, or a hit above its opportunities', () => {
    const p = emptyPlayerHudFormatProfile(U(1), 'nlh', 'cash');
    expect(validPlayerHudFormatProfile(p)).toBe(true);
    expect(validPlayerHudFormatProfile({ ...p, c: { openShove: [1, 1] } })).toBe(false);
    expect(validPlayerHudFormatProfile({ ...p, c: { vpip: [1, 2] } })).toBe(false);
    expect(validPlayerHudFormatProfile({ ...p, v: 2 })).toBe(false);
    expect(validPlayerHudFormatProfile({ ...p, format: 'sng' })).toBe(false);
  });
});

describe('rows for the reader', () => {
  it('lists the base statistics, then each short-stack statistic and its bands, as raw counts', () => {
    const p = emptyPlayerHudFormatProfile(U(1), 'nlh', 'spin');
    applyPlayerHudFormatHand(
      p,
      rec({
        id: 40,
        tournament: 2,
        button: 1,
        stacks: { 1: 800, 2: 2000, 3: 1500 },
        acts: [...blinds3, [1, 'all_in'], [2, 'fold'], [3, 'fold']],
      }),
      'spin'
    );
    applyPlayerHudFormatHand(
      p,
      rec({
        id: 41,
        tournament: 2,
        button: 1,
        stacks: { 1: 800, 2: 2000 },
        acts: [
          [1, 'sb', 50],
          [2, 'bb', 100],
          [1, 'fold'],
        ],
      }),
      'spin'
    );
    const all = playerHudFormatCountRows(p);
    expect(all).toHaveLength(4 + 4 * 6);
    expect(all.slice(0, 5)).toEqual([
      { id: 'vpip', label: 'VPIP', n: 2, hits: 1 },
      { id: 'pfr', label: 'PFR', n: 2, hits: 1 },
      { id: 'threeBet', label: '3-Bet', n: 0, hits: 0 },
      { id: 'foldTo3Bet', label: 'Fold To 3-Bet', n: 0, hits: 0 },
      { id: 'openShove', label: 'Open Shove', n: 2, hits: 1 },
    ]);
    expect(all[5]).toEqual({ id: 'openShove.b10', label: 'Open Shove Under 10 BB', n: 2, hits: 1 });
    expect(playerHudFormatCountRows(p, '3h')[4]).toEqual({
      id: 'openShove',
      label: 'Open Shove',
      n: 1,
      hits: 1,
    });
    expect(playerHudFormatCountRows(p, 'hu')[4]).toEqual({
      id: 'openShove',
      label: 'Open Shove',
      n: 1,
      hits: 0,
    });
    expect(playerHudFormatCountRows(emptyPlayerHudFormatProfile(U(1), 'nlh', 'cash'))).toHaveLength(
      4
    );
    // labels a player reads: no em dash, every word capitalised
    for (const r of all) {
      expect(r.label).not.toContain(String.fromCharCode(0x2014));
      expect(r.label).toMatch(/^[A-Z0-9]/);
      expect(r.hits).toBeLessThanOrEqual(r.n);
    }
  });
});
