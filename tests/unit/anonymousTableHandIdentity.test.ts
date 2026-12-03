/**
 * A HAND FROM AN ANONYMOUS TABLE STAYS ANONYMOUS IN REVIEW (2026-12-02).
 *
 * The identity resolution, at the one door every archived hand goes through
 * (HandHistoryService.mapHandHistoryRow), fed what production really holds:
 * a `hand_history` row whose `players[]` carries real usernames, and a
 * `profiles` read that carries the arena name and avatar.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AVATAR_URLS,
  HAND_ID,
  HERO,
  REAL_NAMES,
  THIRD,
  VILLAIN,
  storedHandRow,
  tableRow,
  type TablesRead,
} from '../support/anonymousHandFixture';

const state = vi.hoisted(() => ({
  tables: { data: [], error: null } as { data: unknown; error: unknown },
  selects: {} as Record<string, string[]>,
  /** The stored row the hand read returns; null means the fixture's unstamped row. */
  hand: null as unknown,
}));

vi.mock('../../src/lib/supabase', async () => {
  const fixture = await import('../support/anonymousHandFixture');
  return {
    supabase: fixture.supabaseAnswering({
      hand: () => state.hand ?? fixture.storedHandRow(),
      tables: () => state.tables as TablesRead,
      selects: state.selects,
    }),
  };
});
vi.mock('../../src/utils/retryAsync', () => ({
  retryAsync: <T>(fn: () => Promise<T>) => fn(),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { handHistoryService } from '../../src/services/HandHistoryService';
import {
  anonymiseHandRow,
  anonymousSeatName,
  anonymousTableIdsFrom,
  handRowIsStampedAnonymous,
  isAnonymousSeatName,
} from '../../src/lib/anonymousHand';
import { adaptServiceHandToPanel, panelHandToShareable } from '../../src/lib/handHistoryAdapter';
import { toPokerStarsHand } from '../../src/utils/pokerStarsExport';

const leaks = (value: unknown): string[] => {
  const text = JSON.stringify(value);
  return [...REAL_NAMES, ...AVATAR_URLS].filter((needle) => text.includes(needle));
};

beforeEach(() => {
  state.hand = null;
  state.tables = { data: [tableRow(false)], error: null };
  for (const key of Object.keys(state.selects)) delete state.selects[key];
});

describe('the seat name', () => {
  it('is the name the engine writes at an anonymous table', () => {
    expect(anonymousSeatName(4)).toBe('Player 4');
    expect(anonymousSeatName('6')).toBe('Player 6');
    expect(anonymousSeatName(0)).toBe('Player');
    expect(anonymousSeatName(undefined)).toBe('Player');
    expect(isAnonymousSeatName('Player 4')).toBe(true);
    expect(isAnonymousSeatName('Player')).toBe(true);
    expect(isAnonymousSeatName('Player4Life')).toBe(false);
    expect(isAnonymousSeatName('VillainAlias')).toBe(false);
  });

  it('scrubs a stored row without touching what is not identity, or the original', () => {
    const row = {
      ...storedHandRow(),
      players: [
        {
          userId: VILLAIN,
          username: 'VillainStored',
          seat: 4,
          stack: 194,
          avatar_url: AVATAR_URLS[1],
          equipped_frame: 'frame-hellfire',
          equipped_aura: 'aura-gold',
        },
      ],
    };
    const scrubbed = anonymiseHandRow(row);
    expect(scrubbed.players).toEqual([
      { userId: VILLAIN, username: 'Player 4', seat: 4, stack: 194 },
    ]);
    expect(scrubbed.hole_cards).toBe(row.hole_cards);
    expect(row.players[0].username).toBe('VillainStored');
  });

  it('reads the anonymous tables out of a tables read', () => {
    expect([
      ...anonymousTableIdsFrom([
        { id: 'a', is_anonymous: true },
        { id: 'b', is_anonymous: false },
        { id: 'c', is_anonymous: null },
        { id: 'd' },
      ]),
    ]).toEqual(['a']);
    expect(anonymousTableIdsFrom(null).size).toBe(0);
  });
});

describe('a hand dealt at an ordinary table', () => {
  it('keeps every name and avatar, exactly as before', async () => {
    const hand = await handHistoryService.getHand(HAND_ID);
    expect(hand).not.toBeNull();
    expect(hand!.anonymous_table).toBe(false);
    expect(hand!.replay.anonymousTable).toBeUndefined();
    expect(hand!.players.map((p) => [p.seat, p.username, p.avatar_url])).toEqual([
      [1, 'HeroAlias', AVATAR_URLS[0]],
      [4, 'VillainAlias', AVATAR_URLS[1]],
      [6, 'ThirdAlias', AVATAR_URLS[2]],
    ]);
    expect(hand!.replay.players.map((p) => p.avatarUrl)).toEqual(AVATAR_URLS);
    expect(hand!.table_name).toBe('Midway 1/2');
  });

  it('a table whose flag is null is an ordinary table', async () => {
    state.tables = { data: [{ ...tableRow(false), is_anonymous: null }], error: null };
    const hand = await handHistoryService.getHand(HAND_ID);
    expect(hand!.anonymous_table).toBe(false);
    expect(hand!.players[1].username).toBe('VillainAlias');
  });
});

describe('a hand dealt at an anonymous table', () => {
  beforeEach(() => {
    state.tables = { data: [tableRow(true)], error: null };
  });

  it('asks the table whether it was anonymous, in the read it already makes', async () => {
    await handHistoryService.getHand(HAND_ID);
    expect(state.selects.tables).toHaveLength(1);
    expect(state.selects.tables[0]).toContain('is_anonymous');
  });

  it('names every seat Player <seat>, with no avatar, on the record and on the model', async () => {
    const hand = await handHistoryService.getHand(HAND_ID);
    expect(hand!.anonymous_table).toBe(true);
    expect(hand!.replay.anonymousTable).toBe(true);
    expect(hand!.players.map((p) => [p.seat, p.username, p.avatar_url])).toEqual([
      [1, 'Player 1', null],
      [4, 'Player 4', null],
      [6, 'Player 6', null],
    ]);
    expect(hand!.replay.players.map((p) => [p.seat, p.username, p.avatarUrl ?? null])).toEqual([
      [1, 'Player 1', null],
      [4, 'Player 4', null],
      [6, 'Player 6', null],
    ]);
    /* Nothing built from the row carries a name: showdown rows, awards, the
       action log, the winners. */
    expect(leaks(hand)).toEqual([]);
  });

  it('keeps the user ids, so the viewer can still find their own row', async () => {
    const hand = await handHistoryService.getHand(HAND_ID);
    expect(hand!.players.map((p) => p.user_id)).toEqual([HERO, VILLAIN, THIRD]);
    const own = hand!.players.find((p) => p.user_id === HERO);
    expect(own?.username).toBe('Player 1');
    expect(own?.is_winner).toBe(true);
    expect(hand!.table_name).toBe('Midway 1/2');
  });

  it('is anonymous through every list read too', async () => {
    const byId = await handHistoryService.getHandsByIds([HAND_ID]);
    expect(byId).toHaveLength(1);
    expect(leaks(byId)).toEqual([]);
    expect(byId[0].players[1].username).toBe('Player 4');
  });

  it('reaches the panel, the share link and the tracker export with no name on it', async () => {
    const hand = await handHistoryService.getHand(HAND_ID);
    const panel = adaptServiceHandToPanel(hand!, HERO);
    expect(panel.replay.anonymousTable).toBe(true);
    expect(leaks(panel)).toEqual([]);

    const share = panelHandToShareable(panel, 'Midway 1/2');
    expect(share.players.map((p) => p.name)).toEqual(['Player 1', 'Player 4', 'Player 6']);
    for (const p of share.players) {
      expect(p.avatar).toBeUndefined();
      expect(p.frame).toBeUndefined();
      expect(p.aura).toBeUndefined();
    }
    expect(leaks(share)).toEqual([]);

    const exported = toPokerStarsHand(panel.replay, {
      handNumber: 7,
      tableName: 'Midway 1/2',
      heroUserId: HERO,
    });
    expect(JSON.stringify(exported)).toContain('Player 4');
    expect(leaks(exported)).toEqual([]);
  });

  it('a record without a model still builds an anonymous one', async () => {
    const hand = await handHistoryService.getHand(HAND_ID);
    const panel = adaptServiceHandToPanel({ ...hand!, replay: undefined as never }, HERO);
    expect(panel.replay.anonymousTable).toBe(true);
    expect(leaks(panel)).toEqual([]);
  });
});

describe('when the table cannot be read', () => {
  it('a failed read names nobody: could not tell is not "not anonymous"', async () => {
    state.tables = { data: null, error: { message: 'timeout' } };
    const hand = await handHistoryService.getHand(HAND_ID);
    expect(hand!.anonymous_table).toBe(true);
    expect(hand!.players.map((p) => p.username)).toEqual(['Player 1', 'Player 4', 'Player 6']);
    expect(leaks(hand)).toEqual([]);
  });

  it('a table row that no longer exists leaves the hand as it was stored', async () => {
    /* A hand written before the engine stamped anonymous hands (2026-12-02)
       does not record the flag, so a deleted table cannot be asked. Pinned
       so the gap is a decision somebody can see, not an accident; stamped
       hands are covered below. */
    state.tables = { data: [], error: null };
    const hand = await handHistoryService.getHand(HAND_ID);
    expect(hand!.anonymous_table).toBe(false);
    expect(hand!.players[1].username).toBe('VillainAlias');
  });
});

describe('a hand the engine stamped anonymous (written since 2026-12-02)', () => {
  /* What the engine now stores at an anonymous table: seat names already in
     players[] and every entry stamped. A real name is planted on one entry
     to prove the reader scrubs on the stamp alone, not on the stored names. */
  const stampedRow = () => {
    const row = storedHandRow();
    return {
      ...row,
      players: row.players.map((p, i) => ({
        ...p,
        username: i === 1 ? 'VillainStored' : anonymousSeatName(p.seat),
        anonymous: true,
      })),
    };
  };

  it('reads the stamp off the stored roster', () => {
    expect(handRowIsStampedAnonymous(stampedRow())).toBe(true);
    expect(handRowIsStampedAnonymous(storedHandRow())).toBe(false);
    expect(handRowIsStampedAnonymous({ players: null })).toBe(false);
    expect(handRowIsStampedAnonymous(null)).toBe(false);
  });

  it.each([
    ['the table says it is not anonymous (switched back)', () => [tableRow(false)]],
    ['the table row no longer exists or RLS hides it', () => []],
  ])('is anonymous even when %s', async (_name, tables) => {
    state.hand = stampedRow();
    state.tables = { data: tables(), error: null };
    const hand = await handHistoryService.getHand(HAND_ID);
    expect(hand!.anonymous_table).toBe(true);
    expect(hand!.replay.anonymousTable).toBe(true);
    expect(hand!.players.map((p) => [p.seat, p.username, p.avatar_url])).toEqual([
      [1, 'Player 1', null],
      [4, 'Player 4', null],
      [6, 'Player 6', null],
    ]);
    expect(hand!.players.map((p) => p.user_id)).toEqual([HERO, VILLAIN, THIRD]);
    expect(leaks(hand)).toEqual([]);
  });
});
