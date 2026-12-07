/**
 * EVERY GAME THE ENGINE DEALS (lane ENGINE-GAMES, 2026-12-03): the format-only families (plo6, plo8, flh, flo8,
 * pineapple, short_deck) are parsed from the public row, counted preflop by the same four definitions the lifetime
 * families use, and every hand that cannot be counted correctly is refused by name; the recorder counts them; the
 * plate and the popup are built from format counts alone; the plate choice is checked against its allow-list.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  extractHandDeltas,
  handRecordFromRow,
  HUD_FAMILIES,
  type HudHandRecord,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import { fixtureRow, U, type FixtureHand } from './PlayerHudFormatFixtures.js';
import {
  PLAYER_HUD_FAMILIES,
  PLAYER_HUD_FORMAT_ONLY_FAMILIES,
  playerHudFamilyForVariant,
  playerHudFormatOnlyRecordFromRow,
  playerHudPreflopDeltas,
  type PlayerHudHandRecord,
} from './PlayerHudGames.js';
import {
  extractPlayerHudFormatCounts,
  playerHudFormatCountRows,
  emptyPlayerHudFormatProfile,
  applyPlayerHudFormatHand,
  validPlayerHudFormatProfile,
} from './PlayerHudFormatProfile.js';
import {
  PLAYER_HUD_PLATE_MAX,
  buildPlayerHudFormatOnlyGroups,
  buildPlayerHudFormatOnlySeat,
  playerHudDefaultPlateIds,
  playerHudPlateAllowList,
  playerHudPlateChoice,
} from './PlayerHudFormatBuilder.js';
import { PLAYER_HUD_RAW_RATE_MIN_N } from './PlayerHudBuilder.js';
import { PlayerHudFormatStore, type PlayerHudFormatStoreDeps } from './PlayerHudFormatStore.js';

const rec = (h: FixtureHand): PlayerHudHandRecord => {
  const r = playerHudFormatOnlyRecordFromRow(fixtureRow(h));
  if (typeof r === 'string') throw new Error(`refused: ${r}`);
  return r;
};
const statOf = (h: PlayerHudHandRecord, user: string, stat: string) =>
  playerHudPreflopDeltas(h)
    .find((d) => d.user === user)
    ?.stats.get(stat) ?? null;

// three-handed: seat 1 button, 2 small blind, 3 big blind
const opened = (variant: string, extra: Partial<FixtureHand> = {}): FixtureHand => ({
  id: 1,
  variant,
  button: 1,
  stacks: { 1: 5000, 2: 5000, 3: 5000 },
  acts: [
    [2, 'sb', 50],
    [3, 'bb', 100],
    [1, 'raise', 300],
    [2, 'raise', 900],
    [3, 'fold'],
    [1, 'fold'],
  ],
  winners: [2],
  ...extra,
});

describe('the engine deals nine games and the HUD serves every one', () => {
  it('the family list is the engine variant list', () => {
    expect([...PLAYER_HUD_FAMILIES].sort()).toEqual(
      ['nlh', 'plo4', 'plo5', 'plo6', 'plo8', 'pineapple', 'short_deck', 'flh', 'flo8'].sort()
    );
    expect(HUD_FAMILIES).toEqual(['plo4', 'plo5', 'nlh']);
    for (const f of PLAYER_HUD_FAMILIES) expect(playerHudFamilyForVariant(f.toUpperCase())).toBe(f);
    expect(playerHudFamilyForVariant('razz')).toBeNull();
    expect(playerHudFamilyForVariant(7)).toBeNull();
  });
});

describe('the format-only parser', () => {
  it('reads every format-only family and never a lifetime family', () => {
    for (const f of PLAYER_HUD_FORMAT_ONLY_FAMILIES) expect(rec(opened(f)).family).toBe(f);
    for (const f of HUD_FAMILIES)
      expect(playerHudFormatOnlyRecordFromRow(fixtureRow(opened(f)))).toBe('unknown_variant');
    expect(playerHudFormatOnlyRecordFromRow(fixtureRow(opened('razz')))).toBe('unknown_variant');
    expect(playerHudFormatOnlyRecordFromRow(null)).toBe('bad_row');
  });

  it('copies the same public fields the lifetime parser copies, and never a card; the row is not changed', () => {
    const row = fixtureRow(opened('plo6'));
    const r = rec(opened('plo6'));
    const asNlh = handRecordFromRow({ ...row, game_variant: 'nlh' }) as HudHandRecord;
    expect({ ...r, family: 'nlh' }).toEqual(asNlh);
    expect(JSON.stringify(r)).not.toContain('Xx');
    expect(row.game_variant).toBe('plo6');
  });

  it('refuses a bomb pot, a multi-board hand, an unknown preflop word and a broken row by name', () => {
    expect(
      playerHudFormatOnlyRecordFromRow({
        ...fixtureRow(opened('plo8')),
        bomb_pot: { board_count: 1 },
      })
    ).toBe('bomb_pot');
    expect(
      playerHudFormatOnlyRecordFromRow({
        ...fixtureRow(opened('plo8')),
        bomb_pot: { board_count: 2 },
      })
    ).toBe('multi_board');
    expect(
      playerHudFormatOnlyRecordFromRow({
        ...fixtureRow(opened('flo8')),
        community_cards2: ['2c', '3d', '4h'],
      })
    ).toBe('multi_board');
    const anted = fixtureRow({
      ...opened('plo6'),
      acts: [
        [1, 'bomb_ante', 100],
        [2, 'bomb_ante', 100],
        [3, 'bomb_ante', 100],
      ],
    });
    expect(playerHudFormatOnlyRecordFromRow(anted)).toBe('bomb_pot');
    const odd = fixtureRow({
      ...opened('flh'),
      acts: [
        [2, 'sb', 50],
        [3, 'bb', 100],
        [1, 'complete', 200],
      ],
    });
    expect(playerHudFormatOnlyRecordFromRow(odd)).toBe('unknown_action');
    expect(playerHudFormatOnlyRecordFromRow({ ...fixtureRow(opened('flh')), id: 'nope' })).toBe(
      'bad_row'
    );
  });
});

describe('the preflop counts of a format-only family', () => {
  it('match the lifetime extraction on the same actions (one definition for every game)', () => {
    const hands: FixtureHand[] = [
      opened('nlh'),
      {
        ...opened('nlh'),
        acts: [
          [2, 'sb', 50],
          [3, 'bb', 100],
          [1, 'call', 100],
          [2, 'call', 50],
          [3, 'check'],
        ],
      },
      {
        ...opened('nlh'),
        acts: [
          [2, 'sb', 50],
          [3, 'bb', 100],
          [1, 'fold'],
          [2, 'fold'],
        ],
        winners: [3],
      },
      {
        ...opened('nlh'),
        acts: [
          [2, 'sb', 50],
          [3, 'bb', 100],
          [1, 'raise', 300],
          [2, 'raise', 900],
          [3, 'fold'],
          [1, 'raise', 2500],
          [2, 'fold'],
        ],
        winners: [1],
      },
    ];
    for (const h of hands) {
      const life = extractHandDeltas(handRecordFromRow(fixtureRow(h)) as HudHandRecord);
      const mine = playerHudPreflopDeltas(rec({ ...h, variant: 'plo6' }));
      for (const stat of ['pf.vpip', 'pf.pfr', 'pf.3bet', 'pf.f3bet'])
        for (const seat of [1, 2, 3])
          expect(
            mine.find((d) => d.user === U(seat))?.stats.get(stat) ?? null,
            `hand ${JSON.stringify(h.acts)} seat ${seat} ${stat}`
          ).toEqual(life.find((d) => d.user === U(seat))?.stats.get(stat) ?? null);
    }
  });

  it('limit betting (flh, flo8): a raise is a wager above the standing bet, whatever its size', () => {
    // fixed limit 50/100: open to 200, three-bet to 300, the opener folds
    const h = rec({
      ...opened('flh'),
      acts: [
        [2, 'sb', 50],
        [3, 'bb', 100],
        [1, 'raise', 200],
        [2, 'raise', 300],
        [3, 'fold'],
        [1, 'fold'],
      ],
    });
    expect(statOf(h, U(1), 'pf.pfr')).toEqual([1, 1]);
    expect(statOf(h, U(2), 'pf.3bet')).toEqual([1, 1]);
    expect(statOf(h, U(1), 'pf.f3bet')).toEqual([1, 1]);
    expect(statOf(h, U(3), 'pf.vpip')).toEqual([1, 0]);
    // a capped street: the last two can only call
    const capped = rec({
      ...opened('flo8'),
      acts: [
        [2, 'sb', 50],
        [3, 'bb', 100],
        [1, 'raise', 200],
        [2, 'raise', 300],
        [3, 'raise', 400],
        [1, 'call', 200],
        [2, 'call', 100],
      ],
    });
    expect(statOf(capped, U(1), 'pf.vpip')).toEqual([1, 1]);
    expect(statOf(capped, U(3), 'pf.pfr')).toEqual([1, 1]);
    // a third player's four-bet before the opener acts removes his Fold To 3-Bet opportunity (one definition)
    expect(statOf(capped, U(1), 'pf.f3bet')).toBeNull();
  });

  it('a split pot, a sixth hole card and the showdown change nothing preflop', () => {
    const base = rec(opened('plo8'));
    const split = rec({
      ...opened('plo8'),
      winners: [1, 2],
      showdown: [1, 2],
      board: ['2c', '3d', '4h', '9s', 'Kd'],
    });
    expect(playerHudPreflopDeltas(split)).toEqual(playerHudPreflopDeltas(base));
    const six = rec({ ...opened('plo6'), winners: [1, 2] });
    expect(playerHudPreflopDeltas(six)).toEqual(playerHudPreflopDeltas(rec(opened('plo6'))));
  });

  it('a walk gives the big blind no opportunity; a pineapple discard is not a decision', () => {
    const walk = rec({
      ...opened('short_deck'),
      acts: [
        [2, 'sb', 50],
        [3, 'bb', 100],
        [1, 'fold'],
        [2, 'fold'],
      ],
      winners: [3],
    });
    expect(statOf(walk, U(3), 'pf.vpip')).toBeNull();
    const pine = rec({
      ...opened('pineapple'),
      acts: [
        [2, 'sb', 50],
        [3, 'bb', 100],
        [1, 'call', 100],
        [2, 'fold'],
        [3, 'check'],
        ['flop'],
        [1, 'discard'],
        [3, 'discard'],
      ],
    });
    expect(statOf(pine, U(1), 'pf.vpip')).toEqual([1, 1]);
  });

  it('the format profile keeps a format-only family, cash and tournament, with the short-stack set in tournaments', () => {
    const r = rec(opened('flo8'));
    const counts = extractPlayerHudFormatCounts(r, 'tournament');
    expect(counts.get(U(1))?.get('vpip')).toEqual([1, 1]);
    expect(counts.get(U(1))?.has('openShove')).toBe(true);
    expect(extractPlayerHudFormatCounts(r, 'cash').get(U(1))?.has('openShove')).toBe(false);
    const p = emptyPlayerHudFormatProfile(U(1), 'flo8', 'cash');
    expect(applyPlayerHudFormatHand(p, r, 'cash')).toBeNull();
    expect(applyPlayerHudFormatHand(p, r, 'cash')).toBe('duplicate');
    expect(validPlayerHudFormatProfile(p)).toBe(true);
    expect(validPlayerHudFormatProfile({ ...p, family: 'razz' })).toBe(false);
    expect(playerHudFormatCountRows(p).find((x) => x.id === 'pfr')).toMatchObject({
      n: 1,
      hits: 1,
    });
  });
});

describe('the plate and popup of a format-only family', () => {
  const rows = (n: number, hits: number) =>
    ['vpip', 'pfr', 'threeBet', 'foldTo3Bet', 'openShove'].map((id) => ({
      id,
      label: id,
      n,
      hits,
    }));

  it('raw rates under the minimum-sample rule, no tone and no mid, confidence from the format hand count', () => {
    const thin = buildPlayerHudFormatOnlySeat('cash', rows(PLAYER_HUD_RAW_RATE_MIN_N - 1, 5), 19);
    expect(thin.plate.map((s) => s.id)).toEqual(['vpip', 'pfr', 'threeBet', 'foldTo3Bet']);
    for (const s of thin.plate)
      expect(s).toMatchObject({ pct: null, n: 19, tone: null, mid: null, trend: null });
    expect(thin).toMatchObject({ hands: 19, confidence: 1 });
    const fair = buildPlayerHudFormatOnlySeat('tournament', rows(40, 10), 600);
    expect(fair.plate.map((s) => s.id)).toEqual(['vpip', 'pfr', 'threeBet', 'shove']);
    expect(fair.plate[0]).toMatchObject({ pct: 25, n: 40, tone: null, mid: null });
    expect(fair.confidence).toBe(3);
    // not loaded: nothing invented
    expect(buildPlayerHudFormatOnlySeat('cash', null, null)).toMatchObject({
      hands: 0,
      confidence: 0,
    });
  });

  it('the popup is Preflop, and Short Stack at a tournament table; no other group', () => {
    expect(buildPlayerHudFormatOnlyGroups('cash', rows(40, 10)).map((g) => g.id)).toEqual([
      'preflop',
    ]);
    expect(buildPlayerHudFormatOnlyGroups('spin', rows(40, 10)).map((g) => g.id)).toEqual([
      'preflop',
      'shortStack',
    ]);
  });
});

describe('the plate choice', () => {
  it('absent, null or empty is the default; at most six distinct allowed ids; anything else is refused whole', () => {
    expect(playerHudPlateChoice(undefined, 'nlh', 'cash')).toEqual({ ok: true, ids: null });
    expect(playerHudPlateChoice([], 'nlh', 'cash')).toEqual({ ok: true, ids: null });
    expect(playerHudPlateChoice(['wtsd', 'vpip'], 'nlh', 'cash')).toEqual({
      ok: true,
      ids: ['wtsd', 'vpip'],
    });
    expect(PLAYER_HUD_PLATE_MAX).toBe(6);
    // The HUD seat box asks for six (2026-12-07); a seventh is refused whole.
    expect(
      playerHudPlateChoice(['vpip', 'pfr', 'threeBet', 'af', 'cbetFlop', 'wtsd'], 'nlh', 'cash')
    ).toEqual({ ok: true, ids: ['vpip', 'pfr', 'threeBet', 'af', 'cbetFlop', 'wtsd'] });
    expect(
      playerHudPlateChoice(
        ['vpip', 'pfr', 'threeBet', 'af', 'cbetFlop', 'wtsd', 'wsd'],
        'nlh',
        'cash'
      )
    ).toMatchObject({ ok: false });
    expect(playerHudPlateChoice(['vpip', 'vpip'], 'nlh', 'cash')).toMatchObject({ ok: false });
    expect(playerHudPlateChoice(['shove'], 'nlh', 'cash')).toMatchObject({ ok: false });
    expect(playerHudPlateChoice(['shove'], 'nlh', 'tournament')).toMatchObject({ ok: true });
    expect(playerHudPlateChoice(['wtsd'], 'flh', 'cash')).toMatchObject({ ok: false });
    expect(playerHudPlateChoice('vpip', 'nlh', 'cash')).toMatchObject({ ok: false });
    expect(playerHudPlateChoice([7], 'nlh', 'cash')).toMatchObject({ ok: false });
  });

  it('every default plate is on its own allow-list', () => {
    for (const f of PLAYER_HUD_FAMILIES)
      for (const format of ['cash', 'tournament', 'sng', 'spin', 'satellite'] as const)
        for (const id of playerHudDefaultPlateIds(f, format))
          expect(playerHudPlateAllowList(f, format), `${f} ${format} ${id}`).toContain(id);
  });

  it('a chosen format-only plate prints the chosen ids in order', () => {
    const seat = buildPlayerHudFormatOnlySeat('tournament', [], 0, ['foldBbToRaise', 'vpip']);
    expect(seat.plate.map((s) => [s.id, s.label])).toEqual([
      ['foldBbToRaise', 'BB Fold'],
      ['vpip', 'VPIP'],
    ]);
  });
});

describe('the recorder', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const deps = (): PlayerHudFormatStoreDeps => ({
    format: { read: async () => [], upsert: async () => [] },
    versus: { read: async () => [], upsert: async () => [] },
    now: () => Date.now(),
  });

  it('counts a format-only hand into its family, keeps no versus pair for it, and counts each refusal by name', async () => {
    const s = new PlayerHudFormatStore(deps());
    s.setArmed(true);
    s.noteEntitledViewer(U(1));
    expect(s.onAcceptedHand(fixtureRow(opened('plo6')))).toBeGreaterThan(0);
    s.warm([U(1), U(2)], 'plo6', 'cash', [U(1)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.formatSeatStats(U(2), 'plo6', 'cash')?.find((r) => r.id === 'threeBet')).toMatchObject(
      { n: 1, hits: 1 }
    );
    expect(s.formatHands(U(2), 'plo6', 'cash')).toBe(1);
    expect(s.versusStats(U(1), U(2), 'nlh')).toBeNull();
    s.onAcceptedHand({ ...fixtureRow({ ...opened('flh'), id: 2 }), bomb_pot: { board_count: 1 } });
    s.onAcceptedHand({ ...fixtureRow({ ...opened('flh'), id: 3 }), bomb_pot: { board_count: 2 } });
    s.onAcceptedHand(
      fixtureRow({
        ...opened('flh'),
        id: 4,
        acts: [
          [2, 'sb', 50],
          [3, 'bb', 100],
          [1, 'complete', 200],
        ],
      })
    );
    s.onAcceptedHand(fixtureRow({ ...opened('razz'), id: 5 }));
    const st = s.stats();
    expect(st).toMatchObject({
      formatOnlyHands: 1,
      gameRefusedBombPot: 1,
      gameRefusedMultiBoard: 1,
      gameRefusedUnknownAction: 1,
      gameRefusedUnknownVariant: 1,
      refusedRows: 4,
    });
    expect(s.formatHands(U(2), 'flh', 'cash')).toBeNull();
  });
});
