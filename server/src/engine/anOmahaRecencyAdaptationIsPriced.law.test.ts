/**
 * LAW: OMAHA RECENCY AND REGIME-SHIFT ADAPTATION IS PRICED, PUBLIC-ONLY, TWO-WAY AND RECEIPTED
 * (2026-12-06 horse-recency: omahaOwnRecordIsRecencyWeighted, omahaRiverFreqIsRecencyBlended,
 * omahaRiverOpeningIsRecencyAndRaisePriced; all three DEFAULT OFF, read === true).
 *
 * Forensic root cause (Dec 4-5, 2026 PLO5 cash):
 *  1. HorseOmahaBetRead kept a flat 72-hour window (decay = 1). A high-volume regular who logged 1,000+ loose hands
 *     over two days and shifted to value-heavy play kept stale bluffs at full weight until they aged out at 72h.
 *  2. omahaRiverBetPriorReadsHisFrequency read undecayed lifetime river first-wager frequency strictly one-way
 *     (fold -> call only), locking bluff-catchers into calling even after recent river aggression dropped.
 *  3. HorseOmahaRiverOpeningBet read undecayed lifetime river fold counts and ignored river raise-facing-bet rates,
 *     continuing to bluff after an opponent stopped folding in the current session or started raising rivers.
 *
 * Every option below is verified through pure unit checks AND the real HorseLogic.decide (fast look and second look,
 * telemetry off and on): byte-identical when OFF, changes decisions in both shift directions when ON, emits exact
 * per-hand receipts (HAND_OPTION_RECEIPT_OPTIONS), protects thin-sample players, respects game scope and stays
 * inert outside PLO4/PLO5 cash.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, HorseDecision, SeatPlayer } from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
  withSecondLookFireCapture,
  type DecisionRuleReceipt,
} from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  handOptionReceiptsOf,
  type HandOptionReceipt,
} from './HorseHandOptionReceipts.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaBetReadLearn,
  omahaBetReadReset,
  type OmahaBetReadAction,
  type OmahaBetReadHand,
} from './HorseOmahaBetRead.js';
import {
  OMAHA_RECENCY_MIN_OLD_SHOWN,
  OMAHA_RECENCY_MIN_SHOWN,
  omahaBlendRecencyCell,
} from './HorseOmahaOwnRecordRecency.js';
import {
  OMAHA_RIVER_FREQ_MAX_NON_VALUE,
  OMAHA_RIVER_FREQ_MIN_NON_VALUE,
  omahaRiverFrequencyPriorTwoWay,
} from './HorseOmahaRiverFrequencyPrior.js';
import {
  OMAHA_RIVER_RAISE_PEOPLE_RATE,
  omahaRiverOpeningBins,
  omahaRiverOpeningBlendFoldRecord,
  omahaRiverOpeningCellHist,
  omahaRiverOpeningPrice,
  omahaRiverOpeningRaiseBack,
} from './HorseOmahaRiverOpeningBet.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { omahaLifetimeStreetRecordHudProvider } from './opponentHud/OmahaTurn4bHudProviders.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
  type OpponentHudPacket,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION, HUD_SESSION_GAP_MS } from './opponentHud/OpponentHudProfile.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
function cards(text: string): Card[] {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  return out;
}

const VILLAIN = '10000000-0000-4000-8000-00000000rec1';
const HERO = '10000000-0000-4000-8000-00000000hero';
const T0 = Date.UTC(2026, 11, 5, 18, 0, 0);
const UNIT_MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };

afterEach(() => {
  drainFires();
  disarmBrainTelemetryForTest();
  omahaBetReadReset();
  clearDecisionHud();
  HorseMind.setOmahaLifetimeStreetRecordProvider(null);
  HorseMind.reset();
});

function timelessJson(d: HorseDecision): string {
  return JSON.stringify(d, (k, v) => (/[a-z]Ms$/.test(k) || k === 'thinkTime' ? undefined : v));
}

function runDecide(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  opts: Record<string, unknown>,
  second: boolean,
  listening: boolean
): {
  decision: HorseDecision;
  json: string;
  receipts: HandOptionReceipt[];
  fired: ReadonlySet<string>;
} {
  if (listening) enableBrainTelemetry();
  else disarmBrainTelemetryForTest();
  const p = structuredClone(hero);
  const g = structuredClone(gs);
  const go = (): HorseDecision => {
    seedFastRandom(19);
    return HorseLogic.decide(
      p,
      g,
      'grinder' as never,
      UNIT_MODS as never,
      {
        mind: true,
        telemetry: listening,
        ...(second ? { deepEquity: 2 } : {}),
        ...opts,
      } as never
    ) as HorseDecision;
  };
  let decision: HorseDecision;
  let rule: readonly DecisionRuleReceipt[] = [];
  let fired: ReadonlySet<string> = new Set<string>();
  if (!listening) {
    decision = go();
  } else if (!second) {
    const r = withDecisionFireScope(go);
    decision = r.value;
    rule = r.ruleReceipts;
    fired = r.fired;
  } else {
    const r = withSecondLookFireCapture(go);
    decision = r.value;
    rule = r.ruleReceipts;
    fired = r.fired;
  }
  return {
    decision,
    json: timelessJson(decision),
    receipts: handOptionReceiptsOf(rule) ?? [],
    fired,
  };
}

const BOARD5 = 'KhQs8d7c3h';
const AIR5 = 'Js9c6h5d2s'; // air on Kh Qs 8d 7c 3h
const SET5 = 'KdKcAs4d2h'; // top set on Kh Qs 8d 7c 3h
const MID = 40 / 60;

function riverBetHand(
  key: string,
  variant: string,
  bettor: string,
  bettorCards: string,
  frac = MID
): OmahaBetReadHand {
  const caller = `${bettor}-c-${key}`;
  const pot = 12;
  const actions: OmahaBetReadAction[] = [
    { stage: 'preflop', userId: bettor, action: 'raise', amount: 6, origin: 'player' },
    { stage: 'preflop', userId: caller, action: 'call', amount: 6, origin: 'player' },
    { stage: 'flop', userId: caller, action: 'check', amount: 0, origin: 'player' },
    { stage: 'flop', userId: bettor, action: 'check', amount: 0, origin: 'player' },
    { stage: 'turn', userId: caller, action: 'check', amount: 0, origin: 'player' },
    { stage: 'turn', userId: bettor, action: 'check', amount: 0, origin: 'player' },
    { stage: 'river', userId: caller, action: 'check', amount: 0, origin: 'player' },
    { stage: 'river', userId: bettor, action: 'bet', amount: pot * frac, origin: 'player' },
    { stage: 'river', userId: caller, action: 'call', amount: pot * frac, origin: 'player' },
  ];
  return {
    handKey: key,
    variant,
    mode: 'cash',
    actions,
    board: cards(BOARD5),
    shown: new Map([
      [bettor, cards(bettorCards)],
      [caller, cards(variant === 'plo4' ? '2c3d4h5s' : '2c3d4h5s6c')],
    ]),
    showdown: [
      { user_id: bettor, mucked: false },
      { user_id: caller, mucked: false },
    ],
  };
}

/** A checked-river hand that advances the villain's river street clock (fast decay 0.99) without adding a bet. */
function riverCheckHand(key: string, variant: string, villain: string): OmahaBetReadHand {
  const other = `${villain}-o-${key}`;
  return {
    handKey: key,
    variant,
    mode: 'cash',
    actions: [
      { stage: 'preflop', userId: villain, action: 'raise', amount: 6, origin: 'player' },
      { stage: 'preflop', userId: other, action: 'call', amount: 6, origin: 'player' },
      { stage: 'flop', userId: other, action: 'check', amount: 0, origin: 'player' },
      { stage: 'flop', userId: villain, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: other, action: 'check', amount: 0, origin: 'player' },
      { stage: 'turn', userId: villain, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: other, action: 'check', amount: 0, origin: 'player' },
      { stage: 'river', userId: villain, action: 'check', amount: 0, origin: 'player' },
    ],
    board: cards(BOARD5),
    shown: new Map(),
    showdown: [],
  };
}

function riverFacingSpot(
  variant: 'plo4' | 'plo5' | 'plo6',
  hole: string,
  board: string,
  bet: number,
  mode: 'cash' | 'tournament' = 'cash'
): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const potStart = 60;
  const hero: SeatPlayer = {
    seat: 1,
    user_id: HERO,
    username: 'h',
    stack: 370,
    bet: 0,
    totalInvested: 30,
    cards: cards(hole),
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
  } as never as SeatPlayer;
  const villain: SeatPlayer = {
    seat: 2,
    user_id: VILLAIN,
    username: 'v',
    stack: 370 - bet,
    bet,
    totalInvested: 30 + bet,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: false,
  } as never as SeatPlayer;
  const gs: HorseGameStateV2 = {
    players: [hero, villain],
    communityCards: cards(board),
    pot: potStart + bet,
    currentBet: bet,
    toCall: bet,
    minRaise: bet * 2,
    stage: 'river',
    gameVariant: variant,
    bigBlind: 2,
    smallBlind: 1,
    dealerSeat: 2,
    gameMode: mode,
    format: mode === 'tournament' ? 'mtt' : 'cash',
    actionHistory: [
      {
        seat: 2,
        userId: VILLAIN,
        action: 'raise',
        amount: 6,
        stage: 'preflop',
        timestamp: T0 - 5000,
      },
      { seat: 1, userId: HERO, action: 'call', amount: 6, stage: 'preflop', timestamp: T0 - 4500 },
      { seat: 1, userId: HERO, action: 'check', amount: 0, stage: 'flop', timestamp: T0 - 4000 },
      { seat: 2, userId: VILLAIN, action: 'check', amount: 0, stage: 'flop', timestamp: T0 - 3500 },
      { seat: 1, userId: HERO, action: 'check', amount: 0, stage: 'turn', timestamp: T0 - 3000 },
      { seat: 2, userId: VILLAIN, action: 'check', amount: 0, stage: 'turn', timestamp: T0 - 2500 },
      { seat: 1, userId: HERO, action: 'check', amount: 0, stage: 'river', timestamp: T0 - 2000 },
      {
        seat: 2,
        userId: VILLAIN,
        action: 'bet',
        amount: bet,
        stage: 'river',
        timestamp: T0 - 1000,
      },
    ],
  } as never as HorseGameStateV2;
  return { hero, gs };
}

function riverOpeningSpot(
  variant: 'plo4' | 'plo5',
  hole: string,
  board: string,
  actionTimestamp = T0
): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const hero: SeatPlayer = {
    seat: 1,
    user_id: HERO,
    username: 'h',
    stack: 300,
    bet: 0,
    totalInvested: 30,
    cards: cards(hole),
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
  } as never as SeatPlayer;
  const villain: SeatPlayer = {
    seat: 2,
    user_id: VILLAIN,
    username: 'v',
    stack: 300,
    bet: 0,
    totalInvested: 30,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: false,
  } as never as SeatPlayer;
  const gs: HorseGameStateV2 = {
    players: [hero, villain],
    communityCards: cards(board),
    pot: 60,
    currentBet: 0,
    toCall: 0,
    minRaise: 2,
    stage: 'river',
    gameVariant: variant,
    bigBlind: 2,
    smallBlind: 1,
    dealerSeat: 1,
    gameMode: 'cash',
    format: 'cash',
    actionHistory: [
      {
        seat: 1,
        userId: HERO,
        action: 'raise',
        amount: 6,
        stage: 'preflop',
        timestamp: actionTimestamp - 5000,
      },
      {
        seat: 2,
        userId: VILLAIN,
        action: 'call',
        amount: 6,
        stage: 'preflop',
        timestamp: actionTimestamp - 4500,
      },
      {
        seat: 2,
        userId: VILLAIN,
        action: 'check',
        amount: 0,
        stage: 'flop',
        timestamp: actionTimestamp - 4000,
      },
      {
        seat: 1,
        userId: HERO,
        action: 'bet',
        amount: 24,
        stage: 'flop',
        timestamp: actionTimestamp - 3500,
      },
      {
        seat: 2,
        userId: VILLAIN,
        action: 'call',
        amount: 24,
        stage: 'flop',
        timestamp: actionTimestamp - 3000,
      },
      {
        seat: 2,
        userId: VILLAIN,
        action: 'check',
        amount: 0,
        stage: 'turn',
        timestamp: actionTimestamp - 2500,
      },
      {
        seat: 1,
        userId: HERO,
        action: 'check',
        amount: 0,
        stage: 'turn',
        timestamp: actionTimestamp - 2000,
      },
      {
        seat: 2,
        userId: VILLAIN,
        action: 'check',
        amount: 0,
        stage: 'river',
        timestamp: actionTimestamp - 1000,
      },
    ],
  } as never as HorseGameStateV2;
  return { hero, gs };
}

function makeHudPacket(
  family: 'plo4' | 'plo5',
  opp: {
    lc?: Record<string, [number, number]>;
    eff?: Record<string, [number, number]>;
    ss?: { at: number; st: Record<string, [number, number]> };
  }
): OpponentHudPacket {
  const pkt: OpponentHudPacket = {
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family,
    pri: {},
    opp: {
      [VILLAIN]: {
        hands: 500,
        eff: opp.eff ?? {},
        rc: {},
        ...(opp.lc ? { lc: opp.lc } : {}),
        ...(opp.ss
          ? {
              ss: {
                at: opp.ss.at,
                m: 1,
                sW: 10,
                sSw: 5,
                n: 10,
                f: 5,
                st: opp.ss.st,
              },
            }
          : {}),
      },
    },
  };
  return pkt;
}

describe('Pure unit math: two-window recency blend, two-way river frequency, session fold + raise-back', () => {
  it('omahaBlendRecencyCell protects thin-sample players and snaps on high-volume regime shifts in both directions', () => {
    // Thin fast sample -> untouched
    expect(
      omahaBlendRecencyCell(
        { shown: 20, value: 6 },
        { shown: OMAHA_RECENCY_MIN_SHOWN - 0.1, value: 3 }
      )
    ).toEqual({ shown: 20, value: 6, alpha: 0, z2: 0, blended: false });
    // Thin older sample -> untouched
    expect(
      omahaBlendRecencyCell(
        { shown: 7, value: 5 },
        { shown: 7 - (OMAHA_RECENCY_MIN_OLD_SHOWN - 0.5), value: 3 }
      )
    ).toEqual({ shown: 7, value: 5, alpha: 0, z2: 0, blended: false });
    // Stationary high-volume player: rate stays unchanged, z2 ~ 0
    const stationary = omahaBlendRecencyCell({ shown: 60, value: 42 }, { shown: 15, value: 10.5 });
    expect(stationary.blended).toBe(true);
    expect(stationary.z2).toBeLessThan(0.05);
    expect(stationary.value / stationary.shown).toBeCloseTo(0.7, 3);
    // Regime shift: maniac -> value-heavy
    const tightened = omahaBlendRecencyCell({ shown: 92, value: 34 }, { shown: 12, value: 10 });
    expect(tightened.blended).toBe(true);
    expect(tightened.z2).toBeGreaterThan(8);
    expect(tightened.alpha).toBeGreaterThan(0.65);
    expect(tightened.value / tightened.shown).toBeGreaterThan(0.65);
    // Reverse shift: tight -> maniac/tilt
    const tilted = omahaBlendRecencyCell({ shown: 70, value: 52 }, { shown: 10, value: 2 });
    expect(tilted.blended).toBe(true);
    expect(tilted.z2).toBeGreaterThan(10);
    expect(tilted.alpha).toBeGreaterThan(0.7);
    expect(tilted.value / tilted.shown).toBeLessThan(0.4);
  });

  it('omahaRiverFrequencyPriorTwoWay moves non-value share both UP for active bettors and DOWN for tight bettors', () => {
    const q0 = 0.35;
    const active = omahaRiverFrequencyPriorTwoWay({ bets: 65, opps: 100 }, q0)!;
    const tight = omahaRiverFrequencyPriorTwoWay({ bets: 12, opps: 100 }, q0)!;
    const average = omahaRiverFrequencyPriorTwoWay({ bets: 34.37, opps: 100 }, q0)!;
    expect(active.nonValue).toBeGreaterThan(q0 + 0.15);
    expect(tight.nonValue).toBeLessThan(q0 - 0.1);
    expect(average.nonValue).toBeCloseTo(q0, 2);
    // Extreme inputs stay inside clamps
    expect(
      omahaRiverFrequencyPriorTwoWay({ bets: 0, opps: 1000 }, q0)!.nonValue
    ).toBeGreaterThanOrEqual(OMAHA_RIVER_FREQ_MIN_NON_VALUE);
    expect(
      omahaRiverFrequencyPriorTwoWay({ bets: 999, opps: 1000 }, q0)!.nonValue
    ).toBeLessThanOrEqual(OMAHA_RIVER_FREQ_MAX_NON_VALUE);
  });

  it('omahaRiverOpeningBlendFoldRecord + omahaRiverOpeningRaiseBack reduce bluff EV when opponent stops folding or raises back', () => {
    const blended = omahaRiverOpeningBlendFoldRecord(
      {
        recentFoldBig: { folds: 60, opps: 100 },
        sessionFoldBig: { folds: 0, opps: 8 },
      },
      { foldBig: { folds: 140, opps: 200 } }
    );
    expect(blended.foldBig).not.toBeNull();
    expect(blended.foldBig!.folds / blended.foldBig!.opps).toBeLessThan(0.25);

    const rbBase = omahaRiverOpeningRaiseBack('plo5', null)!;
    const rbHigh = omahaRiverOpeningRaiseBack('plo5', { raises: 20, opps: 60 })!;
    expect(rbBase.rate).toBeCloseTo(OMAHA_RIVER_RAISE_PEOPLE_RATE.plo5, 4);
    expect(rbHigh.rate).toBeGreaterThan(0.2);

    const hist = omahaRiverOpeningCellHist('plo5', 'checkfirst', 'check')!;
    // Medium bottom-two-pair bluff-catcher (0 < eqCall <= 0.5, 4+3 on Kd Jh 8s 4d 3c) so getting raised loses showdown equity AND widens margin
    const bins = omahaRiverOpeningBins(cards('4s3s9h5c2d'), cards('KdJh8s4d3c'), [])!;
    const withoutRaise = omahaRiverOpeningPrice(
      hist,
      bins,
      60,
      [45],
      0.05,
      { m: 1.35, n: 60 },
      'ip'
    );
    const withHighRaise = omahaRiverOpeningPrice(
      hist,
      bins,
      60,
      [45],
      0.05,
      { m: 1.35, n: 60 },
      'ip',
      undefined,
      rbHigh
    );
    expect(withoutRaise).not.toBeNull();
    expect(withHighRaise).not.toBeNull();
    expect(withHighRaise!.rows[0].eqCall).toBeGreaterThan(0);
    expect(withHighRaise!.rows[0].eqCall).toBeLessThanOrEqual(0.5);
    expect(withHighRaise!.rows[0].ev).toBeLessThan(withoutRaise!.rows[0].ev);
    expect(withHighRaise!.rows[0].margin).toBeGreaterThan(withoutRaise!.rows[0].margin);
  });
});

describe('LAW: real HorseLogic.decide end-to-end behavior, receipts, fast & second look, flag-off identity', () => {
  it('omahaOwnRecordIsRecencyWeighted adapts to a maniac -> value-heavy shift (call -> fold) and reverse shift (fold -> call)', () => {
    // Seed 30 population persons + villain: 60 old pot-sized bluff bets -> 220 river checks -> 16 recent value bets
    for (let i = 0; i < 30; i++)
      omahaBetReadLearn(riverBetHand(`pop-${i}`, 'plo5', `p${i}`, SET5, 1.0));
    for (let i = 0; i < 60; i++)
      omahaBetReadLearn(riverBetHand(`v-old-${i}`, 'plo5', VILLAIN, AIR5, 1.0));
    for (let i = 0; i < 220; i++) omahaBetReadLearn(riverCheckHand(`v-gap-${i}`, 'plo5', VILLAIN));
    for (let i = 0; i < 16; i++)
      omahaBetReadLearn(riverBetHand(`v-new-${i}`, 'plo5', VILLAIN, SET5, 1.0));

    const baseOpts = { omahaFacingBetEv: true, omahaFacingBetPriorIsPeopleMeasured: true };
    const sp = riverFacingSpot('plo5', 'Kc3c5s4s2c', BOARD5, 60);

    for (const second of [false, true]) {
      const omit = runDecide(sp.hero, sp.gs, baseOpts, second, true);
      const off = runDecide(
        sp.hero,
        sp.gs,
        { ...baseOpts, omahaOwnRecordIsRecencyWeighted: false },
        second,
        true
      );
      const on = runDecide(
        sp.hero,
        sp.gs,
        { ...baseOpts, omahaOwnRecordIsRecencyWeighted: true },
        second,
        true
      );
      const onSilent = runDecide(
        sp.hero,
        sp.gs,
        { ...baseOpts, omahaOwnRecordIsRecencyWeighted: true },
        second,
        false
      );
      // Flag-off byte-identical & zero receipts
      expect(off.json).toBe(omit.json);
      expect(off.receipts.filter((r) => r.option === 'omahaOwnRecordIsRecencyWeighted')).toEqual(
        []
      );
      // Listening changes nothing
      expect(onSilent.json).toBe(on.json);
      // ON folds where stale 72h record called, and records exact per-hand receipt
      expect(off.decision.action).toBe('call');
      expect(on.decision.action).toBe('fold');
      expect(on.receipts.filter((r) => r.option === 'omahaOwnRecordIsRecencyWeighted')).toEqual([
        { option: 'omahaOwnRecordIsRecencyWeighted', before: 'call', after: 'fold' },
      ]);
    }

    // Reverse shift: tight 72h old (60 value bets) -> loose tilt recent (16 air bets): fold -> call
    omahaBetReadReset();
    for (let i = 0; i < 30; i++)
      omahaBetReadLearn(riverBetHand(`rpop-${i}`, 'plo5', `p${i}`, SET5, 1.0));
    for (let i = 0; i < 60; i++)
      omahaBetReadLearn(riverBetHand(`rold-${i}`, 'plo5', VILLAIN, SET5, 1.0));
    for (let i = 0; i < 220; i++) omahaBetReadLearn(riverCheckHand(`rgap-${i}`, 'plo5', VILLAIN));
    for (let i = 0; i < 16; i++)
      omahaBetReadLearn(riverBetHand(`rnew-${i}`, 'plo5', VILLAIN, AIR5, 1.0));
    const revOff = runDecide(
      sp.hero,
      sp.gs,
      { ...baseOpts, omahaOwnRecordIsRecencyWeighted: false },
      false,
      true
    );
    const revOn = runDecide(
      sp.hero,
      sp.gs,
      { ...baseOpts, omahaOwnRecordIsRecencyWeighted: true },
      false,
      true
    );
    expect(revOff.decision.action).toBe('fold');
    expect(revOn.decision.action).toBe('call');
    expect(revOn.receipts.filter((r) => r.option === 'omahaOwnRecordIsRecencyWeighted')).toEqual([
      { option: 'omahaOwnRecordIsRecencyWeighted', before: 'fold', after: 'call' },
    ]);

    // Out of scope (tournament) -> byte-identical
    const mtt = riverFacingSpot('plo5', 'Kc3c5s4s2c', BOARD5, 60, 'tournament');
    expect(
      runDecide(
        mtt.hero,
        mtt.gs,
        { ...baseOpts, omahaOwnRecordIsRecencyWeighted: true },
        false,
        false
      ).json
    ).toBe(
      runDecide(
        mtt.hero,
        mtt.gs,
        { ...baseOpts, omahaOwnRecordIsRecencyWeighted: false },
        false,
        false
      ).json
    );
  });

  it('omahaRiverFreqIsRecencyBlended replaces stale lifetime river frequency with 7d recency two-way (call -> fold AND fold -> call)', () => {
    HorseMind.setOmahaLifetimeStreetRecordProvider(omahaLifetimeStreetRecordHudProvider);
    const baseOpts = {
      omahaFacingBetEv: true,
      omahaFacingBetPriorIsPeopleMeasured: true,
      omahaRiverBetPriorReadsHisFrequency: true,
    };
    // Villain lifetime: 72% river bettor (144/200); recent 7d eff: tightened to 12% (12/100)
    installDecisionHud(
      makeHudPacket('plo5', {
        lc: { 'r.stab.hu': [100, 72], 'r.lead.hu': [100, 72] },
        eff: { 'r.stab.hu': [50, 6], 'r.lead.hu': [50, 6] },
      })
    );
    const candidates = [
      'Kc8c5s4s2c',
      'Kd7h6s5c4c',
      'Ks9s6c4h2d',
      'Qc8h5d4c2s',
      'AcKs5h4d2c',
      'AhQd6c4s2d',
    ];
    let tightenedSpot: ReturnType<typeof riverFacingSpot> | null = null;
    for (const hole of candidates) {
      const sp = riverFacingSpot('plo5', hole, BOARD5, 40);
      const off = runDecide(
        sp.hero,
        sp.gs,
        { ...baseOpts, omahaRiverFreqIsRecencyBlended: false },
        false,
        true
      );
      const on = runDecide(
        sp.hero,
        sp.gs,
        { ...baseOpts, omahaRiverFreqIsRecencyBlended: true },
        false,
        true
      );
      if (off.decision.action === 'call' && on.decision.action === 'fold') {
        tightenedSpot = sp;
        break;
      }
    }
    expect(tightenedSpot).not.toBeNull();
    for (const second of [false, true]) {
      const omit = runDecide(tightenedSpot!.hero, tightenedSpot!.gs, baseOpts, second, true);
      const off = runDecide(
        tightenedSpot!.hero,
        tightenedSpot!.gs,
        { ...baseOpts, omahaRiverFreqIsRecencyBlended: false },
        second,
        true
      );
      const on = runDecide(
        tightenedSpot!.hero,
        tightenedSpot!.gs,
        { ...baseOpts, omahaRiverFreqIsRecencyBlended: true },
        second,
        true
      );
      const onSilent = runDecide(
        tightenedSpot!.hero,
        tightenedSpot!.gs,
        { ...baseOpts, omahaRiverFreqIsRecencyBlended: true },
        second,
        false
      );
      expect(off.json).toBe(omit.json);
      expect(off.receipts.filter((r) => r.option === 'omahaRiverFreqIsRecencyBlended')).toEqual([]);
      expect(onSilent.json).toBe(on.json);
      expect(off.decision.action).toBe('call');
      expect(on.decision.action).toBe('fold');
      expect(on.receipts.filter((r) => r.option === 'omahaRiverFreqIsRecencyBlended')).toEqual([
        { option: 'omahaRiverFreqIsRecencyBlended', before: 'call', after: 'fold' },
      ]);
    }

    // Reverse shift: lifetime nit (18%) who spiked to 75% river bettor in recent 7d eff -> fold becomes call
    installDecisionHud(
      makeHudPacket('plo5', {
        lc: { 'r.stab.hu': [100, 18], 'r.lead.hu': [100, 18] },
        eff: { 'r.stab.hu': [50, 38], 'r.lead.hu': [50, 37] },
      })
    );
    const spikeCandidates = ['Kc3c5s4s2c', 'Qc7h5s4s2c', 'Qc3d5s4s2c', '8h7d5s4s2c', 'Qc8h5d4c2s'];
    let spikedSpot: ReturnType<typeof riverFacingSpot> | null = null;
    for (const hole of spikeCandidates) {
      const sp = riverFacingSpot('plo5', hole, BOARD5, 60);
      const off = runDecide(
        sp.hero,
        sp.gs,
        { ...baseOpts, omahaRiverFreqIsRecencyBlended: false },
        false,
        true
      );
      const on = runDecide(
        sp.hero,
        sp.gs,
        { ...baseOpts, omahaRiverFreqIsRecencyBlended: true },
        false,
        true
      );
      if (off.decision.action === 'fold' && on.decision.action === 'call') {
        spikedSpot = sp;
        break;
      }
    }
    expect(spikedSpot).not.toBeNull();
    const onSpike = runDecide(
      spikedSpot!.hero,
      spikedSpot!.gs,
      { ...baseOpts, omahaRiverFreqIsRecencyBlended: true },
      false,
      true
    );
    expect(onSpike.receipts.filter((r) => r.option === 'omahaRiverFreqIsRecencyBlended')).toEqual([
      { option: 'omahaRiverFreqIsRecencyBlended', before: 'fold', after: 'call' },
    ]);
  });

  it('omahaRiverOpeningIsRecencyAndRaisePriced stops river bluffs when live session stops folding or raise-back spikes', () => {
    HorseMind.setOmahaLifetimeStreetRecordProvider(omahaLifetimeStreetRecordHudProvider);
    const baseOpts = {
      omahaCardImpact: true,
      omahaRiverValueBetInPositionIsPriced: true,
      omahaRiverBluffIsPricedOnBlockers: true,
      omahaRiverBluffIsPricedOnPeopleFolds: true,
      omahaRiverBluffRollIsPriced: true,
    };
    // Lifetime folds 75% on big river bets, but in live session villain folded 0 of 10 AND raises rivers 30%
    installDecisionHud(
      makeHudPacket('plo5', {
        lc: { 'r.fb.sm.hu': [100, 70], 'r.fb.bg.hu': [100, 75] },
        eff: { 'r.fb.sm.hu': [40, 20], 'r.fb.bg.hu': [40, 22], 'r.rBet.hu': [50, 15] },
        ss: { at: T0 - 30_000, st: { 'r.fb.sm.hu': [10, 0], 'r.fb.bg.hu': [10, 0] } },
      })
    );
    const openCandidates = [
      { hole: 'AsKs9d6c2h', board: 'QhJs8d5c3s' },
      { hole: 'AdKd7c5s2d', board: 'QsJh9c4d3s' },
      { hole: 'AsQs6d4c2h', board: 'KdJh8s5c3d' },
      { hole: 'AhKh7d5c2s', board: 'QdJc9h4s3c' },
    ];
    let bluffSpot: ReturnType<typeof riverOpeningSpot> | null = null;
    for (const c of openCandidates) {
      const sp = riverOpeningSpot('plo5', c.hole, c.board, T0);
      const off = runDecide(
        sp.hero,
        sp.gs,
        { ...baseOpts, omahaRiverOpeningIsRecencyAndRaisePriced: false },
        false,
        true
      );
      const on = runDecide(
        sp.hero,
        sp.gs,
        { ...baseOpts, omahaRiverOpeningIsRecencyAndRaisePriced: true },
        false,
        true
      );
      if (off.decision.action === 'bet' && on.decision.action === 'check') {
        bluffSpot = sp;
        break;
      }
    }
    expect(bluffSpot).not.toBeNull();
    for (const second of [false, true]) {
      const omit = runDecide(bluffSpot!.hero, bluffSpot!.gs, baseOpts, second, true);
      const off = runDecide(
        bluffSpot!.hero,
        bluffSpot!.gs,
        { ...baseOpts, omahaRiverOpeningIsRecencyAndRaisePriced: false },
        second,
        true
      );
      const on = runDecide(
        bluffSpot!.hero,
        bluffSpot!.gs,
        { ...baseOpts, omahaRiverOpeningIsRecencyAndRaisePriced: true },
        second,
        true
      );
      const onSilent = runDecide(
        bluffSpot!.hero,
        bluffSpot!.gs,
        { ...baseOpts, omahaRiverOpeningIsRecencyAndRaisePriced: true },
        second,
        false
      );
      expect(off.json).toBe(omit.json);
      expect(
        off.receipts.filter((r) => r.option === 'omahaRiverOpeningIsRecencyAndRaisePriced')
      ).toEqual([]);
      expect(onSilent.json).toBe(on.json);
      expect(off.decision.action).toBe('bet');
      expect(on.decision.action).toBe('check');
      expect(
        on.receipts.filter((r) => r.option === 'omahaRiverOpeningIsRecencyAndRaisePriced')
      ).toEqual([
        { option: 'omahaRiverOpeningIsRecencyAndRaisePriced', before: 'bet', after: 'check' },
      ]);
    }

    // Expired session (> HUD_SESSION_GAP_MS old) does not use stale ss.st (no wall-clock dependency)
    installDecisionHud(
      makeHudPacket('plo5', {
        lc: { 'r.fb.sm.hu': [100, 75], 'r.fb.bg.hu': [100, 75] },
        eff: { 'r.fb.sm.hu': [100, 75], 'r.fb.bg.hu': [100, 75], 'r.rBet.hu': [40, 2] },
        ss: {
          at: T0 - HUD_SESSION_GAP_MS - 60_000,
          st: { 'r.fb.sm.hu': [10, 0], 'r.fb.bg.hu': [10, 0] },
        },
      })
    );
    const expired = runDecide(
      bluffSpot!.hero,
      bluffSpot!.gs,
      { ...baseOpts, omahaRiverOpeningIsRecencyAndRaisePriced: true },
      false,
      true
    );
    expect(expired.decision.action).toBe('bet');
  });

  it('all three options are default-OFF (=== true) in HorseLogic.ts, registered default-OFF, and receipted per hand', () => {
    const logic = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    for (const opt of [
      'omahaOwnRecordIsRecencyWeighted',
      'omahaRiverFreqIsRecencyBlended',
      'omahaRiverOpeningIsRecencyAndRaisePriced',
    ]) {
      expect(logic).toContain(`opts.${opt} === true`);
      expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(opt);
      expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(opt);
    }
  });
});
