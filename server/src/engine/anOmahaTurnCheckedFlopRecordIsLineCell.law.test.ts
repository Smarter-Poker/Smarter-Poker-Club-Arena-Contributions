/**
 * LAW: A CHECKED-FLOP TURN BET IS READ AGAINST HIS CHECKED-FLOP RECORD (PLO-OWNER lead-11 lane TURN 2026-11-29,
 * omahaTurnCheckedFlopRecordIsLineCell, default OFF, read `=== true`).
 *
 * omahaPeoplePriorCountsHiddenBets prices a heads-up turn bet after a checked-through flop on PEOPLE's checked-flop
 * cell and moves it by the bettor's own record read against people's share in THAT cell. The record it read was
 * every turn bet he made of the size (after his own flop bet, after a checked flop, after another player's flop
 * bet): people bet the turn after their own flop bet with far more value (big bets: not-value .48 vs .69 after a
 * checked flop), so an average person's record cut his checked-flop non-value share by about a fifth as it grew.
 * With the option the record is his checked-through cell, the line the people cell measures.
 *
 * The laws: off (or without the hidden-bets prior) nothing changes; the checked-through cell is exactly his bets
 * after a checked street; it acts only on a heads-up turn bet after a checked flop (never a bet after a flop wager,
 * a raise, multiway or the river); where his checked-flop record is less value-heavy than his whole record it only
 * ever turns a fold into a call; no identity input (the same read for every bettor).
 */
import { describe, expect, it } from 'vitest';
import type { HorseDecision, SeatPlayer } from '../types.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import {
  omahaBetReadLearn,
  omahaBetReadOwnCellOf,
  omahaBetReadOwnCheckedCellOf,
  omahaBetReadReset,
} from './HorseOmahaBetRead.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { FLOP_RAISE_FIXTURE } from './HorseOmahaFlopRaisePriced.test-support.js';
import { loadTurnLineStates } from './HorseOmahaTurnLinePeoplePrior.test-support.js';

const BASE = { omahaFacingBetPriorIsPeopleMeasured: true, omahaPeoplePriorCountsHiddenBets: true };
const ON = { ...BASE, omahaTurnCheckedFlopRecordIsLineCell: true };
const MODS = { tightness: 0.98, aggression: 1.18, bluffFreq: 0.91, sizingMultiplier: 0.94 };

const C = (rank: string, suit: string) => ({ rank, suit });
const BOARD = [
  C('A', 'spades'),
  C('K', 'diamonds'),
  C('7', 'clubs'),
  C('2', 'hearts'),
  C('9', 'spades'),
];
const VALUE = [C('A', 'hearts'), C('A', 'diamonds'), C('K', 'hearts'), C('K', 'spades')];
const AIR = [C('3', 'clubs'), C('4', 'diamonds'), C('5', 'clubs'), C('8', 'diamonds')];
let hands = 0;
/** One heads-up PLO5-shaped cash hand: `u` (a person) bets the turn the pot, `h` (a Horse) calls, both show down. */
function teach(u: string, flopBetBy: 'u' | null, cards: typeof VALUE, variant = 'plo4'): void {
  const h = `horse-${u}`;
  const act = (
    userId: string,
    stage: string,
    action: string,
    amount: number,
    pot: number,
    toCall = 0
  ) => ({
    userId,
    stage,
    action,
    amount,
    origin: userId === u ? 'player' : 'horse_policy',
    publicNode: { pot, toCall },
  });
  const flop =
    flopBetBy === 'u'
      ? [act(u, 'flop', 'bet', 10, 10), act(h, 'flop', 'call', 10, 20, 10)]
      : [act(u, 'flop', 'check', 0, 10), act(h, 'flop', 'check', 0, 10)];
  const pot = flopBetBy === 'u' ? 30 : 10;
  omahaBetReadLearn({
    handKey: `law-checked-flop-record-${hands++}`,
    variant,
    mode: 'cash',
    board: BOARD,
    shown: new Map([[u, cards]]),
    showdown: [
      { user_id: u, mucked: false },
      { user_id: h, mucked: false },
    ],
    actions: [
      act(u, 'preflop', 'call', 5, 0),
      act(h, 'preflop', 'check', 0, 10),
      ...flop,
      act(u, 'turn', 'bet', pot, pot),
      act(h, 'turn', 'call', pot, 2 * pot, pot),
      act(u, 'river', 'check', 0, 3 * pot),
      act(h, 'river', 'check', 0, 3 * pot),
    ],
  });
}

function decide(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  extra: Record<string, boolean>
): HorseDecision {
  HorseMind.reset();
  seedFastRandom(1);
  return HorseLogic.decide(
    structuredClone(player),
    structuredClone(gs),
    'grinder' as never,
    MODS as never,
    {
      ...FLOP_RAISE_FIXTURE.opts,
      ...extra,
      mind: true,
      telemetry: true,
    } as never
  ) as HorseDecision;
}

describe('LAW: a checked-flop turn bet is read against his checked-flop record', () => {
  enableBrainTelemetry();

  it('the checked-through cell is exactly his turn bets after a checked flop', () => {
    for (let i = 0; i < 12; i++) teach('law-u', 'u', VALUE);
    for (let i = 0; i < 4; i++) teach('law-u', null, AIR);
    const all = omahaBetReadOwnCellOf('law-u', 'plo4', 'turn', 1, false)!;
    const barrels = omahaBetReadOwnCellOf('law-u', 'plo4', 'turn', 1, true)!;
    const checked = omahaBetReadOwnCheckedCellOf('law-u', 'plo4', 'turn', 1)!;
    expect(all.shown).toBeCloseTo(barrels.shown + checked.shown, 6);
    expect(all.value).toBeCloseTo(barrels.value + checked.value, 6);
    expect(checked.shown).toBeGreaterThan(3);
    expect(checked.value).toBe(0);
    expect(barrels.value).toBeGreaterThan(11);
    expect(omahaBetReadOwnCheckedCellOf('nobody', 'plo4', 'turn', 1)).toBeNull();
    expect(omahaBetReadOwnCheckedCellOf('law-u', 'plo6', 'turn', 1)).toBeNull();
  });

  // Real heads-up and multiway turn states (the deciding Horse's own cards only); every seat is taught a record that
  // is value-heavy after his own flop bet and not after a checked flop: the line-blind read prices him tighter.
  const states = loadTurnLineStates();
  omahaBetReadReset();
  const seats = new Set<string>();
  for (const s of states) for (const p of s.gs.players ?? []) seats.add(p.user_id);
  for (const u of seats)
    for (const variant of ['plo4', 'plo5']) {
      for (let i = 0; i < 24; i++) teach(u, 'u', VALUE, variant);
      for (let i = 0; i < 6; i++) teach(u, null, AIR, variant);
    }
  const runs = states.map((s) => ({
    s,
    off: decide(s.player, s.gs, BASE),
    on: withDecisionFireScope(() => decide(s.player, s.gs, ON)),
  }));

  it('reads the checked-flop record only on heads-up turn bets after a checked flop', () => {
    const read = runs.filter((r) => r.on.fired.has('omaha_turn_checked_flop_record_read'));
    expect(read.length).toBeGreaterThanOrEqual(20);
    for (const r of read) expect(r.s.tag).toMatch(/^turn\.hu\.checked\./);
  });

  it('only ever turns a fold into a call here: never a raise, never a call into a fold, never off its line', () => {
    let changed = 0;
    for (const r of runs) {
      const a = r.off.action;
      const b = r.on.value.action;
      if (a === b && r.off.amount === r.on.value.amount) continue;
      changed++;
      expect(r.s.tag).toMatch(/^turn\.hu\.checked\./);
      expect(a).toBe('fold');
      expect(['call', 'all_in']).toContain(b);
      expect(r.on.fired.has('omaha_turn_checked_flop_record_call')).toBe(true);
    }
    expect(changed).toBeGreaterThan(0);
  });

  it('without the hidden-bets prior the option decides nothing', () => {
    const lone = { omahaFacingBetPriorIsPeopleMeasured: true };
    for (const r of runs.filter((_, i) => i % 5 === 0)) {
      const a = decide(r.s.player, r.s.gs, lone);
      const b = decide(r.s.player, r.s.gs, { ...lone, omahaTurnCheckedFlopRecordIsLineCell: true });
      expect([b.action, b.amount]).toEqual([a.action, a.amount]);
    }
  });

  it('with no record at all the option changes nothing', () => {
    omahaBetReadReset();
    for (const r of runs.filter((_, i) => i % 3 === 0)) {
      const a = decide(r.s.player, r.s.gs, BASE);
      const b = decide(r.s.player, r.s.gs, ON);
      expect([b.action, b.amount]).toEqual([a.action, a.amount]);
    }
  });
});
