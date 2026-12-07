/**
 * LAW: OMAHA WAVE 2 ADAPTATION OPTIONS ARE PRICED, PUBLIC-ONLY, AND BYTE-IDENTICAL WHEN OFF
 * (2026-12-06 horse-recency-wave2: omahaSmallBetRangeIsProtected, omahaHudReadsAreRecencyBlended,
 * omahaDeepTurnRealizationIsDynamic, omahaBetSizeReadsFoldElasticity, omahaSeatRelativeAggressionIsPriced,
 * plus P1-A recalibrated omahaRiverOpeningIsRecencyAndRaisePriced and P2-A enhanced omahaOwnRecordIsRecencyWeighted).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, HorseDecision, SeatPlayer } from '../types.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HAND_OPTION_RECEIPT_OPTIONS } from './HorseHandOptionReceipts.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaBetReadLearn,
  omahaBetReadReset,
  omahaBetReadWithRecency,
  omahaOwnRecordKeyOf,
  omahaOwnRecordOf,
  type OmahaBetReadAction,
  type OmahaBetReadHand,
} from './HorseOmahaBetRead.js';
import { potFraction } from './HorseRecordKey.js';
import {
  OMAHA_BET_READ_FAST_TIME_HALF_LIFE_MS,
  omahaBlendRecencyCell,
  omahaFastTimeDecay,
  omahaFoldSpiralPseudoNonValue,
  omahaPooledShiftZ2,
} from './HorseOmahaOwnRecordRecency.js';
import {
  omahaRiverOpeningBins,
  omahaRiverOpeningCellHist,
  omahaRiverOpeningPrice,
  omahaRiverOpeningRaiseBack,
} from './HorseOmahaRiverOpeningBet.js';
import {
  omahaSmallBetRangeProtectionRule,
  omahaSmallBetStrongEv,
  omahaSmallBetWeakEv,
} from './HorseOmahaSmallBetRangeProtection.js';
import { omahaDeepTurnRealization } from './HorseOmahaDeepTurnRealization.js';
import { omahaSizingFoldElasticity } from './HorseOmahaSizingElasticity.js';
import { omahaSeatRelativeAdjustment } from './HorseOmahaSeatRelativeAggression.js';
import { omahaLifetimeStreetRecordHudProvider } from './opponentHud/OmahaTurn4bHudProviders.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  hudFirstWagerRecord,
  hudFirstWagerSizeCounts,
  hudLifetimeCountOf,
  hudRecencyBlendMark,
  hudSessionFirstWagerFoldRecord,
  hudStat,
  installDecisionHud,
  withHudRecencyBlend,
  type OpponentHudPacket,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  return out;
};

afterEach(() => {
  drainFires();
  omahaBetReadReset();
  clearDecisionHud();
  HorseMind.setOmahaLifetimeStreetRecordProvider(null);
  HorseMind.reset();
});

function mkHudPacket(
  uid: string,
  family: 'plo4' | 'plo5',
  eff: Record<string, [number, number]>,
  opts: {
    lc?: Record<string, [number, number]>;
    ssSt?: Record<string, [number, number]>;
    ssAt?: number;
    hands?: number;
  } = {}
): OpponentHudPacket {
  return {
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family,
    pri: {},
    opp: {
      [uid]: {
        hands: opts.hands ?? 500,
        eff,
        rc: {},
        ...(opts.lc ? { lc: opts.lc } : {}),
        ...(opts.ssSt
          ? {
              ss: {
                at: opts.ssAt ?? Date.parse('2026-12-06T12:00:00Z'),
                m: 1,
                sW: 10,
                sSw: 5,
                n: 10,
                f: 5,
                st: opts.ssSt,
              },
            }
          : {}),
      },
    },
  };
}

const timelessJson = (d: HorseDecision): string =>
  JSON.stringify(d, (k, v) => (/[a-z]Ms$/.test(k) || k === 'thinkTime' ? undefined : v));

function decideScoped(player: SeatPlayer, gs: HorseGameStateV2, opts: HorseDecideOpts, seed = 777) {
  seedFastRandom(seed);
  return withDecisionFireScope(() =>
    HorseLogic.decide(player, gs, 'balanced', {}, { telemetry: true, ...opts })
  );
}

describe('LAW: Omaha Wave 2 adaptation options are priced, public-only, and byte-identical when OFF', () => {
  enableBrainTelemetry();

  it('registers all five new Wave 2 options in HAND_OPTION_RECEIPT_OPTIONS', () => {
    for (const opt of [
      'omahaSmallBetRangeIsProtected',
      'omahaHudReadsAreRecencyBlended',
      'omahaDeepTurnRealizationIsDynamic',
      'omahaBetSizeReadsFoldElasticity',
      'omahaSeatRelativeAggressionIsPriced',
    ] as const) {
      expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(opt);
    }
  });

  it('P1-A recalibrated river opening raise-back imposes ZERO tax on normal raisers (rObs <= popRate) and taxes heavy excess raisers', () => {
    const normal = omahaRiverOpeningRaiseBack('plo5', { opps: 200, raises: 10 })!; // 5% < popRate 6.89%
    expect(normal.rate).toBeLessThanOrEqual(normal.popRate);
    const heavy = omahaRiverOpeningRaiseBack('plo5', { opps: 200, raises: 46 })!; // 23% >> popRate 6.89%
    expect(heavy.rate - heavy.popRate).toBeGreaterThan(0.1);
    expect(heavy.rate).toBeGreaterThan(0.18);

    // Pure river bluff spot (eqCall ~ 0): normal raiser must produce exact same EV as null raiseBack
    const hole = cards('2c3d4h5s6c');
    const board = cards('AsKdQhJc9s');
    const bins = omahaRiverOpeningBins(hole, board, [])!;
    const hist = omahaRiverOpeningCellHist('plo5', 'ipstart', 'check')!;
    const fold = { m: 1.0, n: 40 };
    const amts = [33, 50, 75, 100];
    const noRb = omahaRiverOpeningPrice(hist, bins, 100, amts, 0.05, fold, 'ip', undefined, null);
    const normalRb = omahaRiverOpeningPrice(
      hist,
      bins,
      100,
      amts,
      0.05,
      fold,
      'ip',
      undefined,
      normal
    );
    const heavyRb = omahaRiverOpeningPrice(
      hist,
      bins,
      100,
      amts,
      0.05,
      fold,
      'ip',
      undefined,
      heavy
    );
    expect(noRb).not.toBeNull();
    expect(normalRb).not.toBeNull();
    expect(heavyRb).not.toBeNull();
    for (let i = 0; i < noRb!.rows.length; i++) {
      expect(normalRb!.rows[i]!.ev).toBeCloseTo(noRb!.rows[i]!.ev, 8);
      expect(heavyRb!.rows[i]!.ev).toBeLessThan(noRb!.rows[i]!.ev);
    }
  });

  it('P1-B omahaSmallBetRangeIsProtected up-sizes exposed weak small bets and protects strong hands vs aggressive raisers, never vs passive stations', () => {
    const heroWeak: SeatPlayer = {
      seat: 1,
      user_id: 'hero-1',
      stack: 400,
      bet: 0,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      cards: cards('AsQh9c4d2s'),
    } as SeatPlayer;
    const heroStrong: SeatPlayer = {
      ...heroWeak,
      cards: cards('KhKdKsAhQd'),
    };
    const villain: SeatPlayer = {
      seat: 2,
      user_id: 'vill-agg',
      stack: 400,
      bet: 0,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    } as SeatPlayer;
    const gs: HorseGameStateV2 = {
      stage: 'flop',
      gameVariant: 'plo5',
      gameMode: 'cash',
      pot: 100,
      currentBet: 0,
      bigBlind: 2,
      minRaise: 2,
      dealerSeat: 1,
      communityCards: cards('Kc7d2h'),
      players: [heroWeak, villain],
      actionHistory: [
        { seat: 1, stage: 'preflop', action: 'raise', amount: 10 },
        { seat: 2, stage: 'preflop', action: 'call', amount: 10 },
      ],
    } as unknown as HorseGameStateV2;

    const aggHud = {
      stat: (_uid: string, _fam: 'plo4' | 'plo5', key: string) => {
        if (key === 'f.fBet.s') return { p: 0.12, n: 200, k: 20 };
        if (key === 'f.rBet.s') return { p: 0.36, n: 200, k: 20 };
        if (key === 'f.fBet.m') return { p: 0.56, n: 200, k: 20 };
        if (key === 'f.rBet.m') return { p: 0.04, n: 200, k: 20 };
        if (key === 'f.fBet.l') return { p: 0.58, n: 200, k: 20 };
        if (key === 'f.rBet.l') return { p: 0.03, n: 200, k: 20 };
        return { p: null, n: 0, k: 20 };
      },
    };
    const passiveHud = {
      stat: (_uid: string, _fam: 'plo4' | 'plo5', key: string) => {
        if (key.includes('fBet')) return { p: 0.12, n: 200, k: 20 };
        if (key.includes('rBet')) return { p: 0.02, n: 200, k: 20 };
        return { p: null, n: 0, k: 20 };
      },
    };
    const snapLegal = (amount: number) => ({ action: 'bet', amount });

    // Leg 1: weak small bet (30 into 100) up-sizes to 50 vs aggressive small-bet raiser
    const weakRes = omahaSmallBetRangeProtectionRule(
      { action: 'bet', amount: 30, thinkTime: 0 },
      heroWeak,
      gs,
      { hud: aggHud, rake: 0.05, inPosition: true, snapLegal }
    );
    expect(weakRes.changed).toBe('upsized');
    expect(weakRes.decision.action).toBe('bet');
    expect(weakRes.decision.amount).toBe(50);

    // Leg 2: strong non-vulnerable top set betting 75 into 100 traps at 33 vs aggressive small-bet raiser
    const strongGs: HorseGameStateV2 = { ...gs, players: [heroStrong, villain] };
    const strongAggRes = omahaSmallBetRangeProtectionRule(
      { action: 'bet', amount: 75, thinkTime: 0 },
      heroStrong,
      strongGs,
      { hud: aggHud, rake: 0.05, inPosition: true, snapLegal }
    );
    expect(strongAggRes.changed).toBe('trapped');
    expect(strongAggRes.decision.amount).toBe(33);

    // Leg 2 safety: NEVER traps a passive calling station (keeps large 75 bet!)
    const strongPassRes = omahaSmallBetRangeProtectionRule(
      { action: 'bet', amount: 75, thinkTime: 0 },
      heroStrong,
      strongGs,
      { hud: passiveHud, rake: 0.05, inPosition: true, snapLegal }
    );
    expect(strongPassRes.changed).toBeUndefined();
    expect(strongPassRes.decision.amount).toBe(75);

    // Sanity check EV monotonicity helpers
    expect(
      omahaSmallBetWeakEv(100, 30, 0.05, 0.18, 0.85, {
        f: 0.1,
        c: 0.55,
        r: 0.35,
        foldSe: 0.02,
        raiseSe: 0.02,
      }).ev
    ).toBeLessThan(
      omahaSmallBetWeakEv(100, 50, 0.05, 0.18, 0.85, {
        f: 0.56,
        c: 0.4,
        r: 0.04,
        foldSe: 0.02,
        raiseSe: 0.02,
      }).ev
    );
    expect(
      omahaSmallBetStrongEv(100, 33, 400, 0.05, 0.9, 0.84, {
        f: 0.12,
        c: 0.52,
        r: 0.36,
        foldSe: 0.02,
        raiseSe: 0.02,
      }).ev
    ).toBeGreaterThan(
      omahaSmallBetStrongEv(100, 75, 400, 0.05, 0.9, 0.84, {
        f: 0.58,
        c: 0.39,
        r: 0.03,
        foldSe: 0.02,
        raiseSe: 0.02,
      }).ev
    );

    // Through HorseLogic.decide: game scope 5 leaves PLO4 byte-identical to OFF
    const plo4Hero: SeatPlayer = { ...heroWeak, cards: cards('AsQh9c4d') };
    const plo4Gs: HorseGameStateV2 = {
      ...gs,
      gameVariant: 'plo4',
      players: [plo4Hero, villain],
    };
    installDecisionHud(
      mkHudPacket('vill-agg', 'plo4', {
        'f.fBet.s': [200, 24],
        'f.rBet.s': [200, 72],
        'f.fBet.m': [200, 112],
        'f.rBet.m': [200, 8],
      }) as never
    );
    const off4 = decideScoped(plo4Hero, plo4Gs, { omahaSmallBetRangeIsProtected: false });
    const scoped4 = decideScoped(plo4Hero, plo4Gs, {
      omahaSmallBetRangeIsProtected: true,
      omahaOptionGameScope: { omahaSmallBetRangeIsProtected: 5 },
    });
    expect(scoped4.value.action).toBe(off4.value.action);
    expect(scoped4.value.amount).toBe(off4.value.amount);
  });

  it('P2-A enhanced omahaOwnRecordIsRecencyWeighted supports 12h timestamp decay, pooled cross-street shift z^2, and fold-spiral breaker', () => {
    expect(omahaFastTimeDecay(0)).toBe(1);
    expect(omahaFastTimeDecay(OMAHA_BET_READ_FAST_TIME_HALF_LIFE_MS)).toBeCloseTo(0.5, 6);
    expect(omahaFastTimeDecay(2 * OMAHA_BET_READ_FAST_TIME_HALF_LIFE_MS)).toBeCloseTo(0.25, 6);

    const pooledZ2 = omahaPooledShiftZ2(
      { shown: 60, value: 24, bets: 60, seen: 200 },
      { shown: 18, value: 15, bets: 18, seen: 60 }
    );
    expect(pooledZ2).toBeGreaterThan(6);
    const bigBlend = omahaBlendRecencyCell(
      { shown: 40, value: 16 },
      { shown: 10, value: 8 },
      { bucket: 'big', pooledZ2 }
    );
    expect(bigBlend.blended).toBe(true);
    expect(bigBlend.alpha).toBeGreaterThan(0.5);

    // Fold-spiral breaker: high-aggression player whose bets rarely reach showdown gets pseudo non-value mass
    const spiral = omahaFoldSpiralPseudoNonValue({
      fastSeen: 40,
      fastStreetBets: 28,
      unshownFastBets: 20,
      refSeen: 200,
      refStreetBets: 50,
    });
    expect(spiral.pseudoNonValue).toBeGreaterThan(0.5);
    const passiveSpiral = omahaFoldSpiralPseudoNonValue({
      fastSeen: 40,
      fastStreetBets: 6,
      unshownFastBets: 5,
      refSeen: 200,
      refStreetBets: 50,
    });
    expect(passiveSpiral.pseudoNonValue).toBe(0); // passive bettor -> 0

    // Deterministic timestamp decay inside HorseOmahaBetRead (zero Date.now())
    const t0 = Date.parse('2026-12-05T00:00:00Z');
    const tLater = t0 + 24 * 3_600_000;
    const board = cards('KhQs8d7c3h');
    const set = cards('KdKcAs4d2h');
    const air = cards('Js9c6h5d2s');
    const mkHand = (key: string, ts: number, c: Card[], show: boolean): OmahaBetReadHand => ({
      handKey: key,
      variant: 'plo5',
      mode: 'cash',
      handTimestampMs: ts,
      actions: [
        { stage: 'preflop', userId: 'v-rec', action: 'raise', amount: 6, origin: 'player' },
        { stage: 'preflop', userId: `c-${key}`, action: 'call', amount: 6, origin: 'player' },
        { stage: 'flop', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
        { stage: 'flop', userId: 'v-rec', action: 'check', amount: 0, origin: 'player' },
        { stage: 'turn', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
        { stage: 'turn', userId: 'v-rec', action: 'check', amount: 0, origin: 'player' },
        { stage: 'river', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
        { stage: 'river', userId: 'v-rec', action: 'bet', amount: 10, origin: 'player' },
        {
          stage: 'river',
          userId: `c-${key}`,
          action: show ? 'call' : 'fold',
          amount: show ? 10 : 0,
          origin: 'player',
        },
      ] as OmahaBetReadAction[],
      board,
      shown: show
        ? new Map([
            ['v-rec', c],
            [`c-${key}`, cards('2c3d4h5s6c')],
          ])
        : new Map(),
      showdown: show
        ? [
            { user_id: 'v-rec', mucked: false },
            { user_id: `c-${key}`, mucked: false },
          ]
        : [],
    });
    for (let i = 0; i < 12; i++) omahaBetReadLearn(mkHand(`old-${i}`, t0 + i * 60_000, air, true));
    for (let i = 0; i < 10; i++)
      omahaBetReadLearn(mkHand(`new-${i}`, tLater + i * 60_000, set, true));
    const key = omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'river',
      size: potFraction(10 / 12),
      line: 'any',
      countsHidden: false,
    });
    const base = omahaBetReadWithRecency(
      false,
      () => omahaOwnRecordOf('v-rec', key),
      tLater + 900_000
    );
    const rec = omahaBetReadWithRecency(
      true,
      () => omahaOwnRecordOf('v-rec', key),
      tLater + 900_000
    );
    expect(base).not.toBeNull();
    expect(rec).not.toBeNull();
    expect(rec!.value / rec!.shown).toBeGreaterThan(base!.value / base!.shown + 0.15);
  });

  it('P2-B omahaHudReadsAreRecencyBlended shifts decision HUD reads toward 7d eff + live session ss.st and stays byte-identical when OFF', () => {
    installDecisionHud(
      mkHudPacket(
        'v-hud',
        'plo5',
        { 'pf.3bet': [60, 18], 'r.fb.sm.hu': [50, 10] }, // 7d eff: aggressive 30% 3bet, 20% river fold
        {
          lc: { 'pf.3bet': [400, 20], 'r.fb.sm.hu': [300, 180] }, // old lifetime: tight 5% 3bet, 60% river fold
          ssSt: { 'pf.3bet': [25, 10], 'r.fb.sm.hu': [25, 2] }, // session: 40% 3bet, 8% river fold
          ssAt: Date.parse('2026-12-06T12:00:00Z'),
        }
      )
    );
    // hudLifetimeCountOf reads lc (60%) when OFF, and blends 7d eff + live session ss.st (~13%) when ON
    const lifeFb = hudLifetimeCountOf('v-hud', 'plo5', 'r.fb.sm.hu')!;
    const recFb = withHudRecencyBlend(
      true,
      Date.parse('2026-12-06T12:15:00Z'),
      () => hudLifetimeCountOf('v-hud', 'plo5', 'r.fb.sm.hu')!
    );
    expect(lifeFb.hits / lifeFb.n).toBeCloseTo(0.6, 3);
    expect(recFb.hits / recFb.n).toBeLessThan(0.22);

    // hudStat blends eff with live session ss.st when ON
    const eff3b = hudStat('v-hud', 'plo5', 'pf.3bet', 0.08, false);
    const rec3b = withHudRecencyBlend(true, Date.parse('2026-12-06T12:15:00Z'), () =>
      hudStat('v-hud', 'plo5', 'pf.3bet', 0.08, false)
    );
    expect(rec3b.p!).toBeGreaterThan(eff3b.p!);

    // Through HorseLogic.decide: game scope 5 leaves PLO4 byte-identical
    const hero: SeatPlayer = {
      seat: 1,
      user_id: 'h-4',
      stack: 200,
      bet: 0,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      cards: cards('AsKsQhJd'),
    } as SeatPlayer;
    const vill: SeatPlayer = {
      seat: 2,
      user_id: 'v-hud',
      stack: 200,
      bet: 2,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    } as SeatPlayer;
    const gs4: HorseGameStateV2 = {
      stage: 'preflop',
      gameVariant: 'plo4',
      gameMode: 'cash',
      pot: 3,
      currentBet: 2,
      bigBlind: 2,
      minRaise: 2,
      dealerSeat: 1,
      communityCards: [],
      players: [hero, vill],
      actionHistory: [],
    } as unknown as HorseGameStateV2;
    const off = decideScoped(hero, gs4, { omahaHudReadsAreRecencyBlended: false });
    const scoped = decideScoped(hero, gs4, {
      omahaHudReadsAreRecencyBlended: true,
      omahaOptionGameScope: { omahaHudReadsAreRecencyBlended: 5 },
    });
    expect(timelessJson(scoped.value)).toBe(timelessJson(off.value));
  });

  it('P3-A1 omahaDeepTurnRealizationIsDynamic discounts deep OOP vulnerable hands vs river aggressors and protects IP nut redraws', () => {
    const deepOopAgg = omahaDeepTurnRealization({
      inPosition: false,
      sprAfterCall: 3.5,
      riverBetCkDelta: 0.25,
      riverRaiseDelta: 0.12,
      nutRedrawOuts: 0,
      robustShare: 0.1,
    });
    const shallowOop = omahaDeepTurnRealization({
      inPosition: false,
      sprAfterCall: 0.3,
      riverBetCkDelta: 0.25,
      riverRaiseDelta: 0.12,
      nutRedrawOuts: 0,
      robustShare: 0.1,
    });
    const deepIpNutDraw = omahaDeepTurnRealization({
      inPosition: true,
      sprAfterCall: 3.5,
      riverBetCkDelta: 0.0,
      riverRaiseDelta: 0.0,
      nutRedrawOuts: 15,
      robustShare: 0.85,
    });
    expect(deepOopAgg.realization).toBeLessThan(shallowOop.realization - 0.15);
    expect(deepIpNutDraw.realization).toBeGreaterThan(deepOopAgg.realization + 0.3);

    // End-to-end through HorseLogic.decide on a deep-stack OOP turn facing-bet spot
    installDecisionHud(
      mkHudPacket('v-turn', 'plo5', { 'r.betCk': [200, 140], 'r.rBet.hu': [200, 48] }) as never
    );
    const hero: SeatPlayer = {
      seat: 1,
      user_id: 'h-turn',
      stack: 500,
      bet: 0,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      cards: cards('Kh9h8c5d2s'), // vulnerable top pair + weak kicker on wet turn, 0 nut redraws
    } as SeatPlayer;
    const vill: SeatPlayer = {
      seat: 2,
      user_id: 'v-turn',
      stack: 440,
      bet: 60,
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    } as SeatPlayer;
    const turnGs: HorseGameStateV2 = {
      stage: 'turn',
      gameVariant: 'plo5',
      gameMode: 'cash',
      pot: 140, // 80 before + 60 bet
      currentBet: 60,
      bigBlind: 2,
      minRaise: 60,
      dealerSeat: 2, // hero OOP
      communityCards: cards('KdQc7s6s'),
      players: [hero, vill],
      actionHistory: [
        { seat: 2, stage: 'preflop', action: 'raise', amount: 6 },
        { seat: 1, stage: 'preflop', action: 'call', amount: 6 },
        { seat: 1, stage: 'flop', action: 'check', amount: 0 },
        { seat: 2, stage: 'flop', action: 'bet', amount: 34 },
        { seat: 1, stage: 'flop', action: 'call', amount: 34 },
        { seat: 1, stage: 'turn', action: 'check', amount: 0 },
        { seat: 2, stage: 'turn', action: 'bet', amount: 60 },
      ],
    } as unknown as HorseGameStateV2;
    const baseOpts: HorseDecideOpts = {
      omahaFacingBetEv: true,
      omahaFacingBetPriorIsPeopleMeasured: true,
    };
    const off = decideScoped(hero, turnGs, {
      ...baseOpts,
      omahaDeepTurnRealizationIsDynamic: false,
    });
    const on = decideScoped(hero, turnGs, { ...baseOpts, omahaDeepTurnRealizationIsDynamic: true });
    // Deep OOP realization can never turn a fold into a looser call against a heavy river aggressor
    if (off.value.action === 'fold') expect(on.value.action).toBe('fold');
    // Game scope 5 leaves PLO4 byte-identical
    const hero4: SeatPlayer = { ...hero, cards: cards('Kh9h8c5d') };
    const gs4: HorseGameStateV2 = { ...turnGs, gameVariant: 'plo4', players: [hero4, vill] };
    const off4 = decideScoped(hero4, gs4, {
      ...baseOpts,
      omahaDeepTurnRealizationIsDynamic: false,
    });
    const sc4 = decideScoped(hero4, gs4, {
      ...baseOpts,
      omahaDeepTurnRealizationIsDynamic: true,
      omahaOptionGameScope: { omahaDeepTurnRealizationIsDynamic: 5 },
    });
    expect(timelessJson(sc4.value)).toBe(timelessJson(off4.value));
  });

  it('P3-A2 omahaBetSizeReadsFoldElasticity distinguishes elastic vs inelastic folders and is identity when unread', () => {
    const unread = omahaSizingFoldElasticity({
      street: 'river',
      potFrac: 0.35,
      foldSmall: null,
      foldBig: null,
    });
    expect(unread.multiplier).toBe(1);
    expect(unread.hasRecord).toBe(false);

    const elasticSmall = omahaSizingFoldElasticity({
      street: 'river',
      potFrac: 0.35,
      foldSmall: { folds: 2, opps: 40 },
      foldBig: { folds: 34, opps: 40 },
    });
    const elasticBig = omahaSizingFoldElasticity({
      street: 'river',
      potFrac: 0.95,
      foldSmall: { folds: 2, opps: 40 },
      foldBig: { folds: 34, opps: 40 },
    });
    expect(elasticSmall.multiplier).toBeLessThan(0.6);
    expect(elasticBig.multiplier).toBeGreaterThan(1.3);
    expect(elasticSmall.relativeTilt).toBeLessThan(1);
    expect(elasticBig.relativeTilt).toBeGreaterThan(1);

    const inelasticSmall = omahaSizingFoldElasticity({
      street: 'river',
      potFrac: 0.45,
      foldSmall: { folds: 30, opps: 40 },
      foldBig: { folds: 20, opps: 40 },
    });
    const inelasticBig = omahaSizingFoldElasticity({
      street: 'river',
      potFrac: 0.95,
      foldSmall: { folds: 30, opps: 40 },
      foldBig: { folds: 20, opps: 40 },
    });
    expect(inelasticSmall.multiplier).toBeGreaterThan(inelasticBig.multiplier + 0.35);

    // River opening verdict elasticity separates small vs big fold rates on real cards
    const hole = cards('2c3d4h5s6c');
    const board = cards('AsKdQhJc9s');
    const bins = omahaRiverOpeningBins(hole, board, [])!;
    const hist = omahaRiverOpeningCellHist('plo5', 'ipstart', 'check')!;
    const amts = [33, 50, 75, 100];
    const elasticFoldAt = (amt: number) => {
      const r = omahaSizingFoldElasticity({
        street: 'river',
        potFrac: amt / 100,
        foldSmall: { folds: 2, opps: 40 },
        foldBig: { folds: 34, opps: 40 },
      });
      return { m: r.multiplier, n: r.nEff };
    };
    const pooled = omahaRiverOpeningPrice(hist, bins, 100, amts, 0.05, { m: 1.0, n: 80 }, 'ip');
    const el = omahaRiverOpeningPrice(
      hist,
      bins,
      100,
      amts,
      0.05,
      { m: 1.0, n: 80 },
      'ip',
      elasticFoldAt
    );
    expect(pooled).not.toBeNull();
    expect(el).not.toBeNull();
    const pooledSmall = pooled!.rows.find((r) => r.amount === 33)!;
    const elSmall = el!.rows.find((r) => r.amount === 33)!;
    const pooledBig = pooled!.rows.find((r) => r.amount === 100)!;
    const elBig = el!.rows.find((r) => r.amount === 100)!;
    expect(elSmall.fold).toBeLessThan(pooledSmall.fold);
    expect(elBig.fold).toBeGreaterThan(pooledBig.fold);
  });

  it('P3-A3 omahaSeatRelativeAggressionIsPriced tightens smoothly vs IP aggressors, separates raise vs stab, is identity when unread, and is identity-independent', () => {
    const unread = omahaSeatRelativeAdjustment([]);
    expect(unread.openBump).toBe(0);
    expect(unread.oopCallBump).toBe(0);
    expect(unread.oopFlopRealizationDrop).toBe(0);
    expect(unread.oopFlopRaiseBackPenalty).toBe(0);
    expect(unread.oopFlopCbetMult).toBe(1);

    const passive = omahaSeatRelativeAdjustment([
      { threeBetP: 0.05, flopStabP: 0.3, flopRaiseBetP: 0.08 },
    ]);
    expect(passive.openBump).toBe(0);
    expect(passive.oopFlopRealizationDrop).toBe(0);
    expect(passive.oopFlopRaiseBackPenalty).toBe(0);
    expect(passive.oopFlopCbetMult).toBe(1);

    // W1-C2: pure IP flop raiser penalizes ONLY bet branch (oopFlopRaiseBackPenalty), NEVER checkEV realization
    const pureRaiser = omahaSeatRelativeAdjustment([{ flopStabP: 0.42, flopRaiseBetP: 0.28 }]);
    expect(pureRaiser.oopFlopRaiseBackPenalty).toBeCloseTo(0.14, 6);
    expect(pureRaiser.oopFlopRealizationDrop).toBe(0);

    // Pure IP flop stabber affects ONLY check-back/stab realization drop, NEVER raise-back penalty
    const pureStabber = omahaSeatRelativeAdjustment([{ flopStabP: 0.84, flopRaiseBetP: 0.14 }]);
    expect(pureStabber.oopFlopRealizationDrop).toBeCloseTo(0.08, 6);
    expect(pureStabber.oopFlopRaiseBackPenalty).toBe(0);

    const agg = omahaSeatRelativeAdjustment([
      { threeBetP: 0.22, flopStabP: 0.68, flopRaiseBetP: 0.3 },
    ]);
    expect(agg.openBump).toBeGreaterThan(0.04);
    expect(agg.oopCallBump).toBeGreaterThan(0.025);
    expect(agg.oopFlopRealizationDrop).toBeGreaterThan(0.045);
    expect(agg.oopFlopRaiseBackPenalty).toBeCloseTo(0.14, 6);
    expect(agg.oopFlopCbetMult).toBeLessThan(0.85);

    // Identity independence through HorseLogic.decide
    const makeState = (oppId: string): { hero: SeatPlayer; gs: HorseGameStateV2 } => {
      const hero: SeatPlayer = {
        seat: 3,
        user_id: 'h-sr',
        stack: 200,
        bet: 0,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        cards: cards('KhJd9c6s3d'),
      } as SeatPlayer;
      const opp: SeatPlayer = {
        seat: 4,
        user_id: oppId,
        stack: 200,
        bet: 0,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      } as SeatPlayer;
      const sb: SeatPlayer = {
        seat: 5,
        user_id: 'sb-1',
        stack: 200,
        bet: 1,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      } as SeatPlayer;
      const bb: SeatPlayer = {
        seat: 6,
        user_id: 'bb-1',
        stack: 200,
        bet: 2,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      } as SeatPlayer;
      return {
        hero,
        gs: {
          stage: 'preflop',
          gameVariant: 'plo5',
          gameMode: 'cash',
          pot: 3,
          currentBet: 2,
          bigBlind: 2,
          minRaise: 2,
          dealerSeat: 4, // opp is BTN (IP behind hero CO/UTG)
          communityCards: [],
          players: [hero, opp, sb, bb],
          actionHistory: [],
        } as unknown as HorseGameStateV2,
      };
    };
    const hudStats = {
      'pf.3bet': [200, 46] as [number, number],
      'f.stab.hu': [200, 140] as [number, number],
      'f.rBet.hu': [200, 62] as [number, number],
    };
    const sA = makeState('opp-alpha');
    installDecisionHud(mkHudPacket('opp-alpha', 'plo5', hudStats) as never);
    const decA = decideScoped(sA.hero, sA.gs, { omahaSeatRelativeAggressionIsPriced: true });
    const sB = makeState('opp-beta');
    installDecisionHud(mkHudPacket('opp-beta', 'plo5', hudStats));
    const decB = decideScoped(sB.hero, sB.gs, { omahaSeatRelativeAggressionIsPriced: true });
    expect(decA.value.action).toBe(decB.value.action);
    expect(decA.value.amount).toBe(decB.value.amount);

    // Verify lifetime street record HUD provider still cleanly coexists
    HorseMind.setOmahaLifetimeStreetRecordProvider(omahaLifetimeStreetRecordHudProvider);
    const decC = decideScoped(sB.hero, sB.gs, { omahaSeatRelativeAggressionIsPriced: false });
    expect(decC.value.action).toBeDefined();
  });

  it('Wave 2 audit regression guards: C1 flop fold records, C2 hudFirstWagerSizeCounts bounds, C3/M3 future session & hit marks, C4 multi-line/OOO decay, M7 effStack guard', () => {
    // C2 + M3: decayed eff never causes bets > opps or afterOwnWager.opps > opps, and future ss.at is rejected
    const tNow = Date.parse('2026-12-06T12:00:00Z');
    const pktC2: OpponentHudPacket = {
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: {
        'v-c2': {
          hands: 1000,
          rc: {},
          eff: { 't.stab.hu': [100, 30], 't.lead.hu': [100, 20], 'f.fb.sm.hu': [40, 12] },
          lc: { 't.stab.hu': [600, 180], 't.lead.hu': [400, 100], 'f.fb.sm.hu': [80, 24] },
          xc: {
            't.fw.stab.hu.b05': 260,
            't.fw.lead.hu.b05': 140,
            't.brl.hu.opps': 350,
            't.brl.hu.bets': 180,
          },
          ss: {
            at: tNow + 3_600_000, // 1h in future -> must be rejected
            m: 0,
            sW: 0,
            sSw: 0,
            n: 0,
            f: 0,
            st: { 'r.fb.sm.hu': [20, 18] },
          },
        },
      },
    };
    installDecisionHud(pktC2);
    HorseMind.setOmahaLifetimeStreetRecordProvider(omahaLifetimeStreetRecordHudProvider);
    const szCounts = withHudRecencyBlend(true, tNow, () =>
      hudFirstWagerSizeCounts('v-c2', 'plo5', { street: 'turn', players: 'hu' })
    );
    expect(szCounts).not.toBeNull();
    expect(szCounts!.bets).toBeLessThanOrEqual(szCounts!.opps);
    const fwRec = withHudRecencyBlend(true, tNow, () =>
      hudFirstWagerRecord('v-c2', 'plo5', 'turn', 'hu')
    );
    expect(fwRec).not.toBeNull();
    expect(fwRec!.afterOwnWager!.opps).toBeLessThanOrEqual(fwRec!.opps);
    expect(hudSessionFirstWagerFoldRecord('v-c2', 'plo5', 'river', 'hu', 'small', tNow)).toBeNull();

    // C1: HorseMind.omahaStrongHandCheckRecordsOf now returns flop fold records
    const flopRecs = HorseMind.omahaStrongHandCheckRecordsOf('v-c2', 'plo5', 'flop', 1);
    expect(flopRecs.foldSmall).not.toBeNull();
    expect(flopRecs.foldSmall!.opps).toBe(80);
    expect(hudRecencyBlendMark()).toBeGreaterThanOrEqual(0);

    // C4: barrel line decays across 24h when any-only hand arrives, out-of-order hand does not decay newer counts
    omahaBetReadReset();
    const board = cards('KhQs8d7c3h');
    const set = cards('KdKcAs4d2h');
    const air = cards('Js9c6h5d2s');
    const mkBarrel = (key: string, ts: number, turnBet: boolean, c: Card[]): OmahaBetReadHand => ({
      handKey: key,
      variant: 'plo5',
      mode: 'cash',
      handTimestampMs: ts,
      actions: [
        { stage: 'preflop', userId: 'v-c4', action: 'raise', amount: 6, origin: 'player' },
        { stage: 'preflop', userId: `c-${key}`, action: 'call', amount: 6, origin: 'player' },
        { stage: 'flop', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
        { stage: 'flop', userId: 'v-c4', action: 'check', amount: 0, origin: 'player' },
        { stage: 'turn', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
        ...(turnBet
          ? [
              {
                stage: 'turn',
                userId: 'v-c4',
                action: 'bet',
                amount: 10,
                origin: 'player' as const,
              },
              {
                stage: 'turn',
                userId: `c-${key}`,
                action: 'call',
                amount: 10,
                origin: 'player' as const,
              },
            ]
          : [
              {
                stage: 'turn',
                userId: 'v-c4',
                action: 'check',
                amount: 0,
                origin: 'player' as const,
              },
            ]),
        { stage: 'river', userId: `c-${key}`, action: 'check', amount: 0, origin: 'player' },
        { stage: 'river', userId: 'v-c4', action: 'bet', amount: 12, origin: 'player' },
        { stage: 'river', userId: `c-${key}`, action: 'call', amount: 12, origin: 'player' },
      ] as OmahaBetReadAction[],
      board,
      shown: new Map([
        ['v-c4', c],
        [`c-${key}`, cards('2c3d4h5s6c')],
      ]),
      showdown: [
        { user_id: 'v-c4', mucked: false },
        { user_id: `c-${key}`, mucked: false },
      ],
    });
    const t0 = Date.parse('2026-12-05T00:00:00Z');
    for (let i = 0; i < 6; i++)
      omahaBetReadLearn(mkBarrel(`b-old-${i}`, t0 + i * 60_000, true, air));
    omahaBetReadLearn(mkBarrel('any-later', t0 + 24 * 3_600_000, false, set));
    omahaBetReadLearn(mkBarrel('ooo-old', t0 + 12 * 3_600_000, false, air));
    const barrelKey = omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'river',
      size: potFraction(12 / 32),
      line: 'barrel',
      countsHidden: false,
    });
    const barrelRec = omahaBetReadWithRecency(
      true,
      () => omahaOwnRecordOf('v-c4', barrelKey),
      t0 + 24 * 3_600_000
    );
    expect(barrelRec).not.toBeNull();
    expect(barrelRec!.shown).toBeCloseTo(6, 3);

    // M7: Leg 1 respects opponent stack (`effStack`) — never up-sizes past villain's stack
    const heroM7: SeatPlayer = {
      seat: 1,
      user_id: 'hero-m7',
      username: 'hero',
      stack: 500,
      bet: 0,
      totalInvested: 50,
      cards: cards('JdTh9c4s2d'),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
    };
    const shortOppM7: SeatPlayer = {
      seat: 2,
      user_id: 'short-m7',
      username: 'short',
      stack: 45,
      bet: 0,
      totalInvested: 50,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: false,
    };
    const gsM7 = {
      players: [heroM7, shortOppM7],
      communityCards: cards('8h6c3d'),
      pot: 100,
      currentBet: 0,
      minRaise: 10,
      stage: 'flop',
      gameVariant: 'plo5',
      bigBlind: 10,
      smallBlind: 5,
      dealerSeat: 1,
      actionHistory: [],
      gameMode: 'cash',
    } as unknown as HorseGameStateV2;
    const resM7 = omahaSmallBetRangeProtectionRule(
      { action: 'bet', amount: 30, thinkTime: 0 },
      heroM7,
      gsM7,
      {
        hud: { stat: () => ({ n: 80, hits: 28, p: 0.35, raw: 0.35, prior: 0.1, k: 20 }) },
        rake: 0.05,
        inPosition: true,
        snapLegal: (amt) => ({ action: 'bet', amount: amt, thinkTime: 0 }),
      }
    );
    expect(resM7.changed).toBeUndefined();
    expect(resM7.decision.amount).toBe(30);
  });
});
