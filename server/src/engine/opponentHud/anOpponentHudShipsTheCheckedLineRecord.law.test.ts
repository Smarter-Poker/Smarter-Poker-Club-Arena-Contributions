/**
 * LAW (PLO-OWNER lead-11 lane LINEREC 2026-11-29): the decision packet carries each opponent's RAW lifetime checked-line
 * record (<t|r>.probe: his first action on an unopened turn / river after the previous street checked through, and his
 * first wagers among them), the one accessor hudCheckedLineRecord returns it unshrunk, and the lifetime provider hands it
 * to HorseMind.omahaCheckedLineRecordOf (omahaRiverCheckedTurnBetReadsHisLineFrequency). Public actions only; a missing
 * profile or packet is no record.
 */
import { describe, expect, it } from 'vitest';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  HUD_CONTEXT_STATS,
  type HudHandRecord,
} from './OpponentHudProfile.js';
import {
  buildHudPacket,
  clearDecisionHud,
  hudCheckedLineRecord,
  installDecisionHud,
} from './OpponentHud.js';
import { omahaLifetimeStreetRecordHudProvider } from './OmahaTurn4bHudProviders.js';
import { HorseMind } from '../HorseMind.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `41000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_800_000_000_000;
type A = [stage: string, seat: number, action: string, amount: number];
function hu(id: number, post: A[]) {
  const acts: A[] = [
    ['preflop', 2, 'sb', 1],
    ['preflop', 1, 'bb', 2],
    ['preflop', 2, 'raise', 6],
    ['preflop', 1, 'call', 4],
    ...post,
  ];
  return {
    id: H(id),
    created_at: new Date(T0 + id * 1000).toISOString(),
    game_variant: 'plo5',
    tournament_id: null,
    big_blind: 2,
    button_seat: 2,
    players: [1, 2].map((seat) => ({ seat, userId: U(seat), stack: 1000 })),
    actions: acts.map(([stage, seat, action, amount]) => ({
      seat,
      userId: U(seat),
      stage,
      action,
      amount,
    })),
    community_cards: ['Ah', '7d', '2c', 'Kd', '9s'],
    showdown: [],
    winners: [{ userId: U(2), amount: 10 }],
  };
}
const life = (rows: unknown[], user: number) => {
  const p = emptyHudProfile(U(user), 'plo5');
  for (const r of rows) applyHudHand(p, handRecordFromRow(r) as HudHandRecord);
  return p;
};
const flopChecked: A[] = [
  ['flop', 1, 'check', 0],
  ['flop', 2, 'check', 0],
];
const turnChecked: A[] = [
  ['turn', 1, 'check', 0],
  ['turn', 2, 'check', 0],
];

describe('the checked-line record rides in the packet', () => {
  it('the probe statistics are context statistics', () => {
    expect(HUD_CONTEXT_STATS).toContain('r.probe');
    expect(HUD_CONTEXT_STATS).toContain('t.probe');
  });

  it('counts his unopened river actions after a checked turn and his first wagers, raw; a bet turn is no opportunity', () => {
    const rows = [
      // turn checked through; seat 1 checks the river, seat 2 bets: both had the chance
      hu(1, [
        ...flopChecked,
        ...turnChecked,
        ['river', 1, 'check', 0],
        ['river', 2, 'bet', 8],
        ['river', 1, 'fold', 0],
      ]),
      // turn checked through; seat 1 leads the river: only seat 1 had the chance
      hu(2, [...flopChecked, ...turnChecked, ['river', 1, 'bet', 8], ['river', 2, 'fold', 0]]),
      // turn bet: no checked-turn river opportunity for anyone
      hu(3, [
        ...flopChecked,
        ['turn', 1, 'check', 0],
        ['turn', 2, 'bet', 6],
        ['turn', 1, 'call', 6],
        ['river', 1, 'check', 0],
        ['river', 2, 'bet', 8],
        ['river', 1, 'fold', 0],
      ]),
    ];
    const p1 = life(rows, 1);
    const p2 = life(rows, 2);
    installDecisionHud(buildHudPacket('plo5', [p1, p2], {}, T0 + 400 * 86_400_000, 'river'));
    try {
      expect(hudCheckedLineRecord(U(1), 'plo5', 'river')).toEqual({ bets: 1, opps: 2 });
      expect(hudCheckedLineRecord(U(2), 'plo5', 'river')).toEqual({ bets: 1, opps: 1 });
      expect(hudCheckedLineRecord(U(7), 'plo5', 'river')).toBeNull();
      expect(hudCheckedLineRecord(U(1), 'plo4', 'river')).toBeNull();
      // turn after a checked flop: every hand's turn was unopened at seat 1's first action
      expect(hudCheckedLineRecord(U(1), 'plo5', 'turn')).toEqual({ bets: 0, opps: 3 });
      // the production provider hands the same counts to the engine
      HorseMind.setOmahaLifetimeStreetRecordProvider(omahaLifetimeStreetRecordHudProvider);
      expect(HorseMind.omahaCheckedLineRecordOf(U(2), 'plo5', 'river')).toEqual({
        bets: 1,
        opps: 1,
      });
      expect(HorseMind.omahaCheckedLineRecordOf(U(2), 'plo6', 'river')).toBeNull();
      expect(HorseMind.omahaCheckedLineRecordOf(U(2), 'plo5', 'flop')).toBeNull();
    } finally {
      HorseMind.setOmahaLifetimeStreetRecordProvider(null);
      clearDecisionHud();
    }
    expect(hudCheckedLineRecord(U(1), 'plo5', 'river')).toBeNull();
  });
});
