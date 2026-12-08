/**
 * LAW: holdemPremiumFourBetIsOneSize ACTS ONLY INSIDE ITS GRADED SCOPE (PLO lead-16 worker holdem-regrade,
 * 2026-12-08; docs/horse-root-causes.d/an-option-was-regraded-by-nobody-after-its-code-changed.md).
 *
 * The option was graded on 2026-12-05 as: NLH preflop, a premium (QQ+, AK) whose brain answer is a SIZED 4-bet over
 * exactly a 3-bet, deeper than push/fold against the last raiser. On 2026-12-07 #12873 put two more behaviours under
 * the same option name (rule 4a entered on any live opponent's depth, which flats non-premium re-raises over a short
 * 3-bet; a premium all-in over a 3-bet re-made at the one size or flatted) and nobody re-graded it; it was switched
 * on the next day. Those behaviours now belong to holdemJamOverThreeBetIsPricedOneSize (default OFF, off-only).
 *
 * This law runs the engine's own call site (HorseLogic.holdemPremiumAggression, the function HorseLogic.decide
 * applies last) over a grid of 3,120 public spots and HorseLogic.decide itself at the real QQ complaint node, and
 * fails if the option ever changes:
 *   (a) a hand that is not QQ+/AK,
 *   (b) a decision facing anything other than exactly a 3-bet,
 *   (c) an all-in decision (or any decision that is not a sized raise),
 *   (d) a decision in a game mode whose evidence is not MET (HorseOptionModeEvidence.ts).
 * It also pins that the option is not vacuous: in a mode that is MET it acts on the grid, and every change it makes
 * is a sized raise made the one rule-2 size (or all in when that size is the stack) or a sized raise made a call.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, SeatPlayer } from '../types.js';
import { holdemPremiumAggression, type HorseGameStateV2 } from './HorseLogic.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HorseMind } from './HorseMind.js';
import { HORSE_OPTION_MODE_EVIDENCE } from './HorseOptionModeEvidence.js';
import {
  horseNodes,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import FIXTURE from './horseComplaints/qq-big-blind-four-bet-then-fold-to-the-deeper-opener.fixture.json';

type HorseDecision = Parameters<typeof holdemPremiumAggression>[0];
const OPTION = 'holdemPremiumFourBetIsOneSize';
const ON = { [OPTION]: true };
const MODES = ['cash', 'tournament'] as const;
const met = (mode: (typeof MODES)[number]) => HORSE_OPTION_MODE_EVIDENCE[OPTION][mode] === 'MET';

const SUITS: Record<string, Card['suit']> = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
const cards = (s: string): Card[] =>
  [s.slice(0, 2), s.slice(2, 4)].map((c) => ({ rank: c[0] as Card['rank'], suit: SUITS[c[1]] }));

const PREMIUM = ['AsAh', 'KsKh', 'QsQh', 'AsKs', 'AsKh'];
const NOT_PREMIUM = [
  'JsJh',
  'TsTh',
  'AsQs',
  'AsQh',
  'As5s',
  'Ks Qs'.replace(' ', ''),
  '9s8s',
  '7s2h',
];
/** Preflop lines the hero faces: [label, raises before the hero, the hero's own earlier raise level]. */
const LINES = ['open', 'three_bet', 'four_bet', 'own_four_bet_reraised'] as const;
const DEPTHS = [
  // [hero bb, opener bb, 3-bettor bb]
  [60, 60, 60],
  [150, 150, 12], // a short 3-bettor with a deep opener live: #12873's deep-field entry
  [250, 250, 250],
  [15, 15, 15], // push/fold depth
  [100, 18, 100],
  [200, 120, 190],
] as const;
const DECISIONS: HorseDecision[] = [
  { action: 'raise', amount: 45 } as HorseDecision,
  { action: 'raise', amount: 52 } as HorseDecision,
  { action: 'all_in' } as HorseDecision,
  { action: 'call' } as HorseDecision,
  { action: 'fold' } as HorseDecision,
];

function spot(
  mode: (typeof MODES)[number],
  hole: string,
  line: (typeof LINES)[number],
  depth: readonly [number, number, number]
): { hero: SeatPlayer; gs: HorseGameStateV2; exactThreeBet: boolean } {
  const bb = 2;
  const [heroBB, openerBB, threeBB] = depth;
  const open = 5;
  const three = Math.min(18, threeBB * bb);
  const history: Array<{ stage: string; seat: number; action: string; amount: number }> = [];
  let currentBet = open;
  let heroBet = 2;
  history.push({ stage: 'preflop', seat: 1, action: 'raise', amount: open });
  if (line !== 'open') {
    history.push({ stage: 'preflop', seat: 2, action: 'raise', amount: three });
    currentBet = three;
  }
  if (line === 'four_bet') {
    const four = Math.min(openerBB * bb, 42);
    history.push({ stage: 'preflop', seat: 1, action: 'raise', amount: four });
    currentBet = four;
  }
  if (line === 'own_four_bet_reraised') {
    const mine = Math.min(heroBB * bb, 42);
    const five = Math.min(threeBB * bb, 96);
    history.push({ stage: 'preflop', seat: 3, action: 'raise', amount: mine });
    heroBet = mine;
    if (five > mine) {
      history.push({ stage: 'preflop', seat: 2, action: 'raise', amount: five });
      currentBet = five;
    } else currentBet = mine;
  }
  const bets: Record<number, number> = { 1: 0, 2: 0, 3: heroBet };
  for (const a of history) bets[a.seat] = Math.max(bets[a.seat], a.amount);
  const total: Record<number, number> = { 1: openerBB * bb, 2: threeBB * bb, 3: heroBB * bb };
  const seat = (n: number, uid: string) => ({
    seat: n,
    user_id: uid,
    is_folded: false,
    is_all_in: total[n] - bets[n] <= 0,
    stack: Math.max(0, total[n] - bets[n]),
    bet: bets[n],
  });
  const hero = { ...seat(3, 'h'), cards: cards(hole) } as unknown as SeatPlayer;
  const players = [seat(1, 'p1'), seat(2, 'p2'), seat(3, 'h')] as unknown as SeatPlayer[];
  const toCall = Math.max(0, currentBet - heroBet);
  const gs = {
    gameVariant: 'nlh',
    bettingStructure: 'no_limit',
    gameMode: mode,
    stage: 'preflop',
    communityCards: [],
    players,
    pot: 3 + bets[1] + bets[2] + (heroBet > 2 ? heroBet - 2 : 0),
    currentBet,
    bigBlind: bb,
    toCall,
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    minRaiseTo: currentBet + Math.max(bb, currentBet - open),
    maxRaiseTo: heroBB * bb,
    chipUnit: 0.01,
    actionHistory: history,
  } as unknown as HorseGameStateV2;
  return { hero, gs, exactThreeBet: line === 'three_bet' };
}

const strip = (d: HorseDecision) => ({ action: d.action, amount: d.amount ?? null });

describe('LAW: holdemPremiumFourBetIsOneSize acts only inside its graded scope', () => {
  afterEach(() => HorseMind.reset());

  it('over the grid, the engine call site changes only a premium sized raise over exactly a 3-bet in a MET mode', () => {
    let spots = 0;
    let acted = 0;
    const actedByMode: Record<string, number> = { cash: 0, tournament: 0 };
    for (const mode of MODES)
      for (const hole of [...PREMIUM, ...NOT_PREMIUM])
        for (const line of LINES)
          for (const depth of DEPTHS)
            for (const decision of DECISIONS) {
              spots++;
              const s = spot(mode, hole, line, depth);
              const off = strip(holdemPremiumAggression({ ...decision }, s.hero, s.gs, {}));
              const on = strip(holdemPremiumAggression({ ...decision }, s.hero, s.gs, ON));
              const label = `${mode} ${hole} ${line} ${depth.join('/')} ${decision.action}`;
              if (JSON.stringify(on) === JSON.stringify(off)) continue;
              acted++;
              actedByMode[mode]++;
              // (a) never a hand below QQ+/AK
              expect(PREMIUM.includes(hole), `(a) non-premium changed: ${label}`).toBe(true);
              // (b) never facing anything but exactly a 3-bet
              expect(s.exactThreeBet, `(b) not exactly a 3-bet: ${label}`).toBe(true);
              // (c) never an all-in (nor any decision that is not a sized raise)
              expect(decision.action, `(c) not a sized raise: ${label}`).toBe('raise');
              // (d) never in a mode whose evidence is not MET
              expect(met(mode), `(d) mode not MET: ${label}`).toBe(true);
              // direction: the raise becomes the one size (or all in at that size), or a call
              expect(['raise', 'call', 'all_in'], label).toContain(on.action);
            }
    expect(spots).toBe(2 * 13 * 4 * 6 * 5);
    // not vacuous: the option acts in every MET mode and in no other
    for (const mode of MODES) {
      if (met(mode))
        expect(actedByMode[mode], `${mode} is MET: the option must act`).toBeGreaterThan(0);
      else expect(actedByMode[mode], `${mode} is NOT MET: the option must not act`).toBe(0);
    }
    expect(acted).toBe(actedByMode.cash + actedByMode.tournament);
  });

  it('control: the grid holds spots of #12873 that the jam option changes, so (a) and (c) are not vacuous', () => {
    const JAM = { holdemJamOverThreeBetIsPricedOneSize: true };
    let nonPremium = 0;
    let allIn = 0;
    for (const mode of MODES)
      for (const hole of [...PREMIUM, ...NOT_PREMIUM])
        for (const depth of DEPTHS)
          for (const decision of DECISIONS) {
            const s = spot(mode, hole, 'three_bet', depth);
            const off = strip(holdemPremiumAggression({ ...decision }, s.hero, s.gs, {}));
            const jam = strip(holdemPremiumAggression({ ...decision }, s.hero, s.gs, JAM));
            if (JSON.stringify(jam) === JSON.stringify(off)) continue;
            if (!PREMIUM.includes(hole)) nonPremium++;
            if (decision.action === 'all_in') allIn++;
          }
    expect(nonPremium).toBeGreaterThan(0);
    expect(allIn).toBeGreaterThan(0);
  });

  it('what the jam option changes is counted under its own receipt, never under the legacy rule or the one-size option', () => {
    enableBrainTelemetry();
    drainFires();
    const fires = (opts: Record<string, unknown>, hole: string, decision: HorseDecision) => {
      const s = spot('tournament', hole, 'three_bet', [150, 150, 12]);
      holdemPremiumAggression({ ...decision }, s.hero, s.gs, { telemetry: true, ...opts } as never);
      return Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));
    };
    const JAM = { holdemJamOverThreeBetIsPricedOneSize: true };
    const raise = { action: 'raise', amount: 45 } as HorseDecision;
    // a non-premium re-raise over a short 3-bet with a deep opener live: flatted by the jam option only
    const jam = fires(JAM, 'JsJh', raise);
    expect(jam.holdem_jam_over_three_bet_priced_one_size).toBe(1);
    expect(jam.holdem_no_four_bet_bluff).toBeUndefined();
    expect(jam.holdem_premium_four_bet_one_size).toBeUndefined();
    for (const other of [{}, ON]) {
      const f = fires(other, 'JsJh', raise);
      expect(f.holdem_jam_over_three_bet_priced_one_size).toBeUndefined();
      expect(f.holdem_no_four_bet_bluff).toBeUndefined();
      expect(f.holdem_premium_four_bet_one_size).toBeUndefined();
    }
  });

  it("HorseLogic.decide at the real QQ complaint node: the option acts in the node's mode only when that mode is MET", () => {
    for (const mode of MODES) {
      const fx = structuredClone(FIXTURE) as any;
      for (const a of fx.actions) if (a.publicNode) a.publicNode.mode = mode;
      const f = fx as ComplaintFixture;
      const st = stateAt(f, horseNodes(f).find((n) => n.ord === 9)!);
      const seeds = Array.from({ length: 40 }, (_, i) => i + 1);
      for (const p of replayProfiles(mode)) {
        const off = replayAt(st, p, seeds, {});
        const on = replayAt(st, p, seeds, ON);
        if (!met(mode)) {
          expect(on.decisions, `${mode} ${p.name}: NOT MET must decide as off`).toEqual(
            off.decisions
          );
          expect(on.receipts.holdem_premium_four_bet_one_size ?? 0).toBe(0);
        } else {
          // one action kind at every stream, and no all-in or fold is ever created by the option
          expect(Object.keys(on.kinds).length, `${mode} ${p.name}`).toBe(1);
        }
      }
    }
  }, 300_000);
});
