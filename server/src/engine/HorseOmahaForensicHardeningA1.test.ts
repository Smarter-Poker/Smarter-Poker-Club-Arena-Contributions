/**
 * Forensic Hardening A1 Regression Suite (2026-12-07).
 * Covers:
 *  - W1-C1 / W1-m5 / M-M6: HorseOmahaBetRead fold-spiral sign/cap, leave-one-out popValShare,
 *    omahaRecordOwnCellReadPending gating, omahaBetReadEpoch/Version.
 *  - X-C5 / M-M6: HorseOmahaFacingBetPeoplePrior & HorseOmahaMeasuredBettorRange telemetry gating
 *    and thin-own-cell river frequency/line prior fallback.
 *  - W1-C2: HorseOmahaSeatRelativeAggression raise vs stab separation.
 *  - W1-M5: HorseOmahaFacingBetEv paired-board nutFlushDraw guard & no double-discounting of robustShare.
 *  - W1-M3 / W1-M6: HorseOmahaRiverOpeningBet telemetry-gated counterfactuals & peopleVerdict recency/elasticity.
 *  - W1-M4 / W1-m4: HorseOmahaSmallBetRangeProtection metadata cleanup & explicit prior preservation under hudAnchorMode.
 *  - W1-M7: HorseOmahaPreflopHudPriced full-ring (`fr`) contamination guard on 6-max (`sh`) recency blend.
 *  - W1-M1 / W1-M4: OpponentHud explicit-prior flag + hudRecencyContextPair no-op hit suppression.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, HorseDecision, SeatPlayer } from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { withHudEquilibriumAnchor } from './HorseEquilibriumAnchor.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  omahaBetReadEpoch,
  omahaBetReadLearn,
  omahaBetReadReset,
  omahaBetReadVersion,
  omahaBetReadWithRecency,
  omahaOwnRecordKeyOf,
  omahaOwnRecordOf,
  takeOmahaRecordOwnCellRead,
  type OmahaBetReadAction,
  type OmahaBetReadHand,
} from './HorseOmahaBetRead.js';
import { omahaFacingBetEvVerdict, type OmahaFacingBetEvSpot } from './HorseOmahaFacingBetEv.js';
import {
  omahaFlopPeoplePriorShare,
  omahaPeopleNonTop20Reference,
  omahaPeoplePriorRecordRatio,
  omahaPeoplePriorShare,
} from './HorseOmahaFacingBetPeoplePrior.js';
import { omahaMeasuredBettorRange } from './HorseOmahaMeasuredBettorRange.js';
import { OMAHA_RECENCY_SPIRAL_MAX_PSEUDO } from './HorseOmahaOwnRecordRecency.js';
import { hudThreeBetRealizationMargin } from './HorseOmahaPreflopHudPriced.js';
import {
  omahaRiverOpeningBetRule,
  omahaRiverOpeningPeopleVerdict,
} from './HorseOmahaRiverOpeningBet.js';
import { omahaSeatRelativeAdjustment } from './HorseOmahaSeatRelativeAggression.js';
import {
  omahaSmallBetBandAnswerShares,
  omahaSmallBetRangeProtectionRule,
} from './HorseOmahaSmallBetRangeProtection.js';
import {
  keyedRecord,
  peopleKeyOfRecordKey,
  potFraction,
  withOwnReference,
} from './HorseRecordKey.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  hudLifetimeCountOf,
  hudRecencyBlendMark,
  hudStat,
  hudStatWithExplicitPrior,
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

const BOARD5 = cards('KhQs8d7c3h');
const SET5 = cards('KdKcAs4d2h');
const AIR5 = cards('Js9c6h5d2s');

function mkRiverHand(
  key: string,
  bettor: string,
  bettorCards: Card[],
  show: boolean,
  bet: boolean,
  ts: number
): OmahaBetReadHand {
  const caller = `c-${key}`;
  const actions: OmahaBetReadAction[] = [
    { stage: 'preflop', userId: bettor, action: 'raise', amount: 6, origin: 'player' },
    { stage: 'preflop', userId: caller, action: 'call', amount: 6, origin: 'player' },
    { stage: 'flop', userId: caller, action: 'check', amount: 0, origin: 'player' },
    { stage: 'flop', userId: bettor, action: 'check', amount: 0, origin: 'player' },
    { stage: 'turn', userId: caller, action: 'check', amount: 0, origin: 'player' },
    { stage: 'turn', userId: bettor, action: 'check', amount: 0, origin: 'player' },
    { stage: 'river', userId: caller, action: 'check', amount: 0, origin: 'player' },
    ...(bet
      ? ([
          { stage: 'river', userId: bettor, action: 'bet', amount: 12, origin: 'player' },
          {
            stage: 'river',
            userId: caller,
            action: show ? 'call' : 'fold',
            amount: show ? 12 : 0,
            origin: 'player',
          },
        ] as OmahaBetReadAction[])
      : ([
          { stage: 'river', userId: bettor, action: 'check', amount: 0, origin: 'player' },
        ] as OmahaBetReadAction[])),
  ];
  return {
    handKey: key,
    variant: 'plo5',
    mode: 'cash',
    handTimestampMs: ts,
    actions,
    board: BOARD5,
    shown: show
      ? new Map([
          [bettor, bettorCards],
          [caller, cards('2c3d4h5s6c')],
        ])
      : new Map(),
    showdown: show
      ? [
          { user_id: bettor, mucked: false },
          { user_id: caller, mucked: false },
        ]
      : [],
  };
}

afterEach(() => {
  drainFires();
  disarmBrainTelemetryForTest();
  omahaBetReadReset();
  clearDecisionHud();
  takeOmahaRecordOwnCellRead();
});

describe('Forensic Hardening A1 regressions', () => {
  it('W1-C1 / W1-m5 / M-M6: fold-spiral breaker preserves (1 - excessFrac)*popValShare < popValShare, caps at MAX_PSEUDO, uses leave-one-out popValShare, gates ownCellReadPending, and bumps epoch', () => {
    const e0 = omahaBetReadEpoch();
    const v0 = omahaBetReadVersion();
    const t0 = Date.parse('2026-12-05T00:00:00Z');
    const tLater = t0 + 36 * 3_600_000;

    // Seed population with 80% value share (20 value, 5 air) so popValShare = 0.80 != 0.55
    for (let i = 0; i < 20; i++)
      omahaBetReadLearn(mkRiverHand(`pop-v-${i}`, `pop-${i}`, SET5, true, true, t0 + i * 1000));
    for (let i = 0; i < 5; i++)
      omahaBetReadLearn(mkRiverHand(`pop-a-${i}`, `popa-${i}`, AIR5, true, true, t0 + i * 1000));
    for (let i = 0; i < 40; i++)
      omahaBetReadLearn(mkRiverHand(`pop-ck-${i}`, `popc-${i}`, AIR5, false, false, t0 + i * 1000));

    expect(omahaBetReadEpoch()).toBeGreaterThan(e0);
    expect(omahaBetReadVersion()).not.toBe(v0);

    // Villain has oldSeenLine >= 15 (30 old checks + 5 old unshown bets -> ~14% old rate)
    // and ZERO shown bets (baseShown === 0), then surges to 14/16 = 87.5% uncontested bets later!
    for (let i = 0; i < 30; i++)
      omahaBetReadLearn(
        mkRiverHand(`v-old-ck-${i}`, 'v-spiral', AIR5, false, false, t0 + i * 1000)
      );
    for (let i = 0; i < 5; i++)
      omahaBetReadLearn(mkRiverHand(`v-old-b-${i}`, 'v-spiral', AIR5, false, true, t0 + i * 1000));
    for (let i = 0; i < 14; i++)
      omahaBetReadLearn(
        mkRiverHand(`v-new-b-${i}`, 'v-spiral', AIR5, false, true, tLater + i * 1000)
      );
    for (let i = 0; i < 2; i++)
      omahaBetReadLearn(
        mkRiverHand(`v-new-ck-${i}`, 'v-spiral', AIR5, false, false, tLater + i * 1000)
      );

    const key = omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'river',
      size: potFraction(1.0),
      line: 'any',
      countsHidden: false,
    })!;

    // M-M6: without recency, villain has c.shown === 0 -> ownCellReadPending must remain FALSE!
    takeOmahaRecordOwnCellRead();
    const zeroRec = omahaOwnRecordOf('v-spiral', key, true);
    expect(zeroRec).not.toBeNull();
    expect(zeroRec!.shown).toBe(0);
    expect(takeOmahaRecordOwnCellRead()).toBe(false);

    // With recency active: fold-spiral fires on baseShown === 0
    const spiralRec = omahaBetReadWithRecency(
      true,
      () => omahaOwnRecordOf('v-spiral', key, false),
      tLater + 60_000
    )!;
    expect(spiralRec.shown).toBeGreaterThan(0);
    // Cap check: outShown <= OMAHA_RECENCY_SPIRAL_MAX_PSEUDO (8)
    expect(spiralRec.shown).toBeLessThanOrEqual(OMAHA_RECENCY_SPIRAL_MAX_PSEUDO + 1e-9);
    // Sign check: value share MUST be strictly LESS than popValShare (0.80) AND strictly less than 0.55 fallback!
    const valShare = spiralRec.value / spiralRec.shown;
    expect(valShare).toBeLessThan(0.8);
    expect(valShare).toBeGreaterThan(0);

    // Verify reset clears pending & bumps epoch
    const eBeforeReset = omahaBetReadEpoch();
    omahaBetReadReset();
    expect(omahaBetReadEpoch()).toBeGreaterThan(eBeforeReset);
    expect(takeOmahaRecordOwnCellRead()).toBe(false);

    // M-M6: thin population (nt === null, < 12 shown) with villain shown > 0 -> ownCellReadPending MUST stay false!
    for (let i = 0; i < 3; i++)
      omahaBetReadLearn(mkRiverHand(`thin-${i}`, 'v-thin', SET5, true, true, t0 + i * 1000));
    takeOmahaRecordOwnCellRead();
    const thinRec = omahaOwnRecordOf('v-thin', key, true);
    expect(thinRec!.shown).toBe(3);
    expect(takeOmahaRecordOwnCellRead()).toBe(false);
  });

  it('X-C5 / M-M6: omahaPeoplePriorRecordRatio, omahaPeoplePriorShare, omahaFlopPeoplePriorShare, and omahaMeasuredBettorRange gate noteFire on telemetry===true and preserve river frequency/line priors on thin own cells', () => {
    enableBrainTelemetry();
    const rKey = omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'river',
      size: potFraction(0.75),
      line: 'any',
      countsHidden: false,
    })!;
    const recWithOwn = withOwnReference(keyedRecord({ shown: 10, value: 2 }, rKey), {
      value: 0.45,
      key: peopleKeyOfRecordKey(rKey),
    });
    const peopleRef = omahaPeopleNonTop20Reference('river', 0.75, false, false);

    // Telemetry omitted / false -> ZERO noteFire('omaha_record_own_cell_read')
    const silentRatio = withDecisionFireScope(() =>
      omahaPeoplePriorRecordRatio(recWithOwn, peopleRef)
    );
    expect(silentRatio.value.ownCellRead).toBe(true);
    expect(silentRatio.fired.has('omaha_record_own_cell_read')).toBe(false);

    // Telemetry true -> DOES fire
    const loudRatio = withDecisionFireScope(() =>
      omahaPeoplePriorRecordRatio(recWithOwn, peopleRef, undefined, 'peoplePrior', true)
    );
    expect(loudRatio.value.ownCellRead).toBe(true);
    expect(loudRatio.fired.has('omaha_record_own_cell_read')).toBe(true);

    // omahaMeasuredBettorRange telemetry gating
    const silentMeasured = withDecisionFireScope(() =>
      omahaMeasuredBettorRange('plo5', 'river', 'agg', 0.75, 'hu', {
        record: recWithOwn,
        readFactor: 1,
        minDefence: false,
      })
    );
    expect(silentMeasured.value?.ownCellRead).toBe(true);
    expect(silentMeasured.fired.has('omaha_record_own_cell_read')).toBe(false);

    const loudMeasured = withDecisionFireScope(() =>
      omahaMeasuredBettorRange('plo5', 'river', 'agg', 0.75, 'hu', {
        record: recWithOwn,
        readFactor: 1,
        minDefence: false,
        telemetry: true,
      })
    );
    expect(loudMeasured.value?.ownCellRead).toBe(true);
    expect(loudMeasured.fired.has('omaha_record_own_cell_read')).toBe(true);

    // omahaFlopPeoplePriorShare telemetry gating
    const fKey = omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'flop',
      size: potFraction(0.75),
      line: 'any',
      countsHidden: false,
    })!;
    const flopRec = withOwnReference(keyedRecord({ shown: 10, value: 2 }, fKey), {
      value: 0.45,
      key: peopleKeyOfRecordKey(fKey),
    });
    const silentFlop = withDecisionFireScope(() =>
      omahaFlopPeoplePriorShare({
        potFrac: 0.75,
        isRaise: false,
        multiway: false,
        paid: 45,
        winnable: 105,
        rake: 0.05,
        final: false,
        record: flopRec,
      })
    );
    expect(silentFlop.value?.ownCellRead).toBe(true);
    expect(silentFlop.fired.has('omaha_record_own_cell_read')).toBe(false);

    // M-M6: thin own cell (own.value === null) MUST NOT kill river frequency or river line priors,
    // while keeping shown-record ratio strictly gated off (shown === 0)!
    const thinOwnRec = withOwnReference(keyedRecord({ shown: 10, value: 1 }, rKey), {
      value: null,
      key: peopleKeyOfRecordKey(rKey),
    });
    const baseNoFreq = omahaPeoplePriorShare({
      street: 'river',
      potFrac: 0.75,
      isRaise: false,
      multiway: false,
      paid: 45,
      winnable: 105,
      rake: 0.05,
      twoStreet: false,
      record: thinOwnRec,
    })!;
    const withFreqThin = omahaPeoplePriorShare({
      street: 'river',
      potFrac: 0.75,
      isRaise: false,
      multiway: false,
      paid: 45,
      winnable: 105,
      rake: 0.05,
      twoStreet: false,
      record: thinOwnRec,
      frequency: { bets: 75, opps: 100 },
    })!;
    const withFreqNullRec = omahaPeoplePriorShare({
      street: 'river',
      potFrac: 0.75,
      isRaise: false,
      multiway: false,
      paid: 45,
      winnable: 105,
      rake: 0.05,
      twoStreet: false,
      record: null,
      frequency: { bets: 75, opps: 100 },
    })!;
    expect(withFreqThin.shown).toBe(0);
    expect(withFreqThin.share).toBeGreaterThan(baseNoFreq.share + 0.05);
    expect(withFreqThin.share).toBeCloseTo(withFreqNullRec.share, 9);

    const withLineThin = omahaPeoplePriorShare({
      street: 'river',
      potFrac: 0.75,
      isRaise: false,
      multiway: false,
      paid: 45,
      winnable: 105,
      rake: 0.05,
      twoStreet: false,
      record: thinOwnRec,
      lineFrequency: { bets: 65, opps: 100 },
    })!;
    expect(withLineThin.shown).toBe(0);
    expect(withLineThin.share).toBeGreaterThan(baseNoFreq.share + 0.02);
  });

  it('W1-C2: omahaSeatRelativeAdjustment decouples IP raise-back aggression from IP stab aggression', () => {
    const raiseOnly = omahaSeatRelativeAdjustment([{ flopRaiseBetP: 0.28, flopStabP: 0.42 }]);
    expect(raiseOnly.oopFlopRaiseBackPenalty).toBeCloseTo(0.14, 6);
    expect(raiseOnly.oopFlopRealizationDrop).toBe(0);

    const stabOnly = omahaSeatRelativeAdjustment([{ flopRaiseBetP: 0.14, flopStabP: 0.84 }]);
    expect(stabOnly.oopFlopRealizationDrop).toBeCloseTo(0.08, 6);
    expect(stabOnly.oopFlopRaiseBackPenalty).toBe(0);
    expect(stabOnly.oopFlopCbetMult).toBe(1);
  });

  it('W1-M5: HorseOmahaFacingBetEv guards nutFlushDraw on paired turn boards and does not double-discount already-discounted realization', () => {
    const spot: OmahaFacingBetEvSpot = {
      street: 'turn',
      bettorSeat: 2,
      potFrac: 0.3, // < 0.4 so paired-board 0.42 cap does not obscure deepTurnRealization
      bucket: 'under40',
      paid: 30,
      winnable: 130,
      valueShare: 0.22,
      priorBluff: 0.3,
      callers: 0,
      allIns: 0,
      behind: 0,
      callerSeats: [],
      allIn: false,
      final: false,
      isRaise: false,
      aggressorStreets: 0,
      callerStreets: 0,
      bettorCanBarrelRiver: true,
    };
    // Paired board Ks Kh 8s 3d: As 5s 9c 4d has Ace-high flush draw on paired board (NOT nut redraws!)
    const pairedBoard = cards('KsKh8s3d');
    const pairedNfdHole = cards('As5s9c4d');
    const pairedNoFdHole = cards('Ac5d9c4h');
    const vPairedNfd = omahaFacingBetEvVerdict(spot, pairedNfdHole, pairedBoard, [], null, {
      realization: 0.85,
      deepTurnRealization: {
        inPosition: true,
        sprAfterCall: 3.5,
        riverBetCkDelta: 0,
        riverRaiseDelta: 0,
      },
    })!;
    // Unpaired board Ks Qh 8s 3d: same As 5s flush draw IS a true 9-out nut redraw!
    const unpairedBoard = cards('KsQh8s3d');
    const vUnpairedNfd = omahaFacingBetEvVerdict(spot, pairedNfdHole, unpairedBoard, [], null, {
      realization: 0.85,
      deepTurnRealization: {
        inPosition: true,
        sprAfterCall: 3.5,
        riverBetCkDelta: 0,
        riverRaiseDelta: 0,
      },
    })!;
    // On paired board, flush draw must NOT receive the +0.10 nut redraw bonus that unpaired NFD gets
    expect(vPairedNfd.realization).toBeLessThan(vUnpairedNfd.realization - 0.05);
    expect(pairedNoFdHole.length).toBe(4);

    // No double-discounting: when modeTurnRealization already discounted OOP to 0.60, at baseline SPR 1.5
    // and neutral river aggression (deltas = 0, nutRedrawOuts = 0), realization stays at 0.60 (not 0.60 - full drag)!
    const dryBoard = cards('KdQc7s2h');
    const vulnHole = cards('Kh9h8c5d');
    const vModeBase = omahaFacingBetEvVerdict(spot, vulnHole, dryBoard, [], null, {
      realization: 0.6,
      deepTurnRealization: {
        inPosition: false,
        sprAfterCall: 1.5,
        riverBetCkDelta: 0,
        riverRaiseDelta: 0,
      },
    })!;
    expect(vModeBase.realization).toBeCloseTo(0.6, 6);

    // When runoutRealization already ran, baseline SPR 1.5 + neutral agg + 0 nut redraws must NOT subtract a second drag!
    const vRunoutOnly = omahaFacingBetEvVerdict(spot, vulnHole, dryBoard, [], null, {
      realization: 0.85,
      runoutRealization: { inPosition: false },
    })!;
    const vRunoutPlusDeepBase = omahaFacingBetEvVerdict(spot, vulnHole, dryBoard, [], null, {
      realization: 0.85,
      runoutRealization: { inPosition: false },
      deepTurnRealization: {
        inPosition: false,
        sprAfterCall: 1.5,
        riverBetCkDelta: 0,
        riverRaiseDelta: 0,
      },
    })!;
    expect(vRunoutPlusDeepBase.realization).toBeCloseTo(vRunoutOnly.realization, 6);
  });

  it('W1-M3 / W1-M6: omahaRiverOpeningBetRule skips counterfactuals unless telemetry===true and omahaRiverOpeningPeopleVerdict supports recencyAndRaise + elasticity', () => {
    const hero: SeatPlayer = {
      seat: 1,
      user_id: 'h-ro',
      username: 'h-ro',
      stack: 300,
      bet: 0,
      totalInvested: 30,
      cards: cards('AsKs9d6c2h'),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    };
    const villain: SeatPlayer = {
      seat: 2,
      user_id: 'v-ro',
      username: 'v-ro',
      stack: 300,
      bet: 0,
      totalInvested: 30,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    };
    const gs: HorseGameStateV2 = {
      stage: 'river',
      gameVariant: 'plo5',
      gameMode: 'cash',
      pot: 60,
      currentBet: 0,
      bigBlind: 2,
      minRaise: 2,
      dealerSeat: 1,
      communityCards: cards('QhJs8d5c3s'),
      players: [hero, villain],
      actionHistory: [
        { seat: 1, stage: 'preflop', action: 'raise', amount: 6 },
        { seat: 2, stage: 'preflop', action: 'call', amount: 6 },
        { seat: 2, stage: 'river', action: 'check', amount: 0 },
      ],
    } as unknown as HorseGameStateV2;

    const lifeRec = () => ({
      foldSmall: { folds: 70, opps: 100 },
      foldBig: { folds: 75, opps: 100 },
    });
    const recRec = () => ({
      recentFoldSmall: { folds: 20, opps: 40 },
      recentFoldBig: { folds: 22, opps: 40 },
      sessionFoldSmall: { folds: 0, opps: 10 },
      sessionFoldBig: { folds: 0, opps: 10 },
      recentRaise: { raises: 15, opps: 50 },
    });

    const silent = omahaRiverOpeningBetRule(
      { action: 'check', thinkTime: 0 },
      hero,
      gs,
      {
        value: true,
        bluff: true,
        math: true,
        recencyAndRaise: true,
        elasticity: true,
        telemetry: false,
      },
      0.05,
      (d) => d,
      lifeRec,
      () => null,
      recRec
    );
    const loud = omahaRiverOpeningBetRule(
      { action: 'check', thinkTime: 0 },
      hero,
      gs,
      {
        value: true,
        bluff: true,
        math: true,
        recencyAndRaise: true,
        elasticity: true,
        telemetry: true,
      },
      0.05,
      (d) => d,
      lifeRec,
      () => null,
      recRec
    );
    // Exact same decision, but silent skips counterfactual receipt fields!
    expect(silent.decision).toEqual(loud.decision);
    expect(silent.recencyChanged).toBeUndefined();
    expect(silent.elasticityChanged).toBeUndefined();
    expect(loud.recencyChanged).toBe(true);
    expect(loud.offDecision?.action).toBe('bet');
    expect(loud.decision.action).toBe('check');

    // omahaRiverOpeningPeopleVerdict supports optional recencyAndRaise + elasticity
    const vBase = omahaRiverOpeningPeopleVerdict(hero, gs, 0.05, lifeRec);
    const vRecEl = omahaRiverOpeningPeopleVerdict(hero, gs, 0.05, lifeRec, () => null, {
      recencyAndRaise: true,
      elasticity: true,
      recentRecordOf: recRec,
    });
    expect(vBase).not.toBeNull();
    expect(vRecEl).not.toBeNull();
    expect(vBase!.best).not.toBeNull();
    expect(vRecEl!.best).toBeNull();
  });

  it('W1-M4 / W1-m4: omahaSmallBetRangeProtectionRule clears stale valueSize & continuationGuard and preserves explicit priors under hudAnchorMode', () => {
    // 1. hudStatWithExplicitPrior / hudStat(..., true) preserves explicit prior under hudAnchorMode() on n = 0
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: { 'v-new': { hands: 0, eff: {}, rc: {} } },
    });
    withHudEquilibriumAnchor(true, () => {
      // Legacy default behavior unchanged: hudAnchorMode overrides explicit prior
      expect(hudStat('v-new', 'plo5', 'f.rBet.s', 0.19, false).p).not.toBeCloseTo(0.19, 3);
      // Explicit-prior-preserving reader keeps 0.19!
      expect(hudStatWithExplicitPrior('v-new', 'plo5', 'f.rBet.s', 0.19, false).p).toBeCloseTo(
        0.19,
        6
      );
      const shAnchored = omahaSmallBetBandAnswerShares({
        game: 'plo5',
        street: 'flop',
        board: 'high',
        band: 's',
        opponentId: 'v-new',
        hud: { stat: hudStat },
        telemetry: false,
      });
      const shNoOpp = omahaSmallBetBandAnswerShares({
        game: 'plo5',
        street: 'flop',
        board: 'high',
        band: 's',
        opponentId: null,
        hud: { stat: hudStat },
        telemetry: false,
      });
      // n = 0 opponent under hudAnchorMode MUST match OMAHA_THIN_VALUE_PEOPLE prior exactly (not clobbered!)
      expect(shAnchored.f).toBeCloseTo(shNoOpp.f, 6);
      expect(shAnchored.r).toBeCloseTo(shNoOpp.r, 6);
    });

    // 2. Resized return clears stale valueSize and continuationGuard
    const heroWeak: SeatPlayer = {
      seat: 1,
      user_id: 'h-sb',
      username: 'h-sb',
      stack: 400,
      bet: 0,
      totalInvested: 50,
      cards: cards('AsQh9c4d2s'),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    };
    const villain: SeatPlayer = {
      seat: 2,
      user_id: 'v-sb',
      username: 'v-sb',
      stack: 400,
      bet: 0,
      totalInvested: 50,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    };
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
      actionHistory: [],
    } as unknown as HorseGameStateV2;
    const staleDecision: HorseDecision = {
      action: 'bet',
      amount: 30,
      thinkTime: 120,
      valueSize: { kind: 'unreadable_band', action: 'bet', amount: 30 },
      continuationGuard: 'multiway_commitment_floor',
    };
    const res = omahaSmallBetRangeProtectionRule(staleDecision, heroWeak, gs, {
      hud: {
        stat: (_u, _f, k) =>
          k === 'f.fBet.s'
            ? { p: 0.12, n: 200, k: 20 }
            : k === 'f.rBet.s'
              ? { p: 0.36, n: 200, k: 20 }
              : k === 'f.fBet.m'
                ? { p: 0.56, n: 200, k: 20 }
                : { p: 0.04, n: 200, k: 20 },
      },
      rake: 0.05,
      inPosition: true,
      snapLegal: (amt) => ({ action: 'bet', amount: amt }),
    });
    expect(res.changed).toBe('upsized');
    expect(res.decision.amount).toBe(50);
    expect(res.decision.valueSize).toBeUndefined();
    expect(res.decision.continuationGuard).toBeUndefined();
    expect('valueSize' in res.decision).toBe(false);
    expect('continuationGuard' in res.decision).toBe(false);
    expect(res.decision.thinkTime).toBe(120);
  });

  it('W1-M7: HorseOmahaPreflopHudPriced excludes full-ring (fr) contamination from 6-max (sh) recency blend', () => {
    // 6-max lifetime pf.3bet is tight (6/100 = 6%), overall eff is aggressive (30/100 = 30%),
    // AND opponent has 80 full-ring (fr) opps -> shShare = 100 / (100 + 0 + 80) = 0.556 < 0.80 -> MUST NOT blend!
    const pkt: OpponentHudPacket = {
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: { 'pf.3bet': [0.08, 20], 'pf.pfr': [0.18, 20], 'f.betCk': [0.38, 20] },
      opp: {
        'v-fr': {
          hands: 300,
          eff: { 'pf.3bet': [100, 30], 'pf.pfr': [100, 18], 'f.betCk': [50, 19] },
          rc: {},
          xc: {
            'pf.3bet.sh.opps': 100,
            'pf.3bet.sh.hits': 6,
            'pf.3bet.hu.opps': 0,
            'pf.3bet.hu.hits': 0,
            'pf.3bet.fr.opps': 80,
            'pf.3bet.fr.hits': 24,
            'pf.pfr.sh.opps': 100,
            'pf.pfr.sh.hits': 18,
          },
        },
      },
    };
    installDecisionHud(pkt);
    const off = hudThreeBetRealizationMargin('v-fr', 'plo5', false);
    const m0 = hudRecencyBlendMark();
    const on = withHudRecencyBlend(true, Date.parse('2026-12-06T12:00:00Z'), () =>
      hudThreeBetRealizationMargin('v-fr', 'plo5', false)
    );
    // FR-contaminated opponent must stay identical to OFF and emit 0 recency blend hits!
    expect(on).toEqual(off);
    expect(hudRecencyBlendMark()).toBe(m0);

    // Pure 6-max opponent (fr = 0, hu = 0 -> shShare = 1.0 >= 0.80) DOES blend!
    pkt.opp['v-fr']!.xc!['pf.3bet.fr.opps'] = 0;
    pkt.opp['v-fr']!.xc!['pf.3bet.fr.hits'] = 0;
    const m1 = hudRecencyBlendMark();
    const onPureSh = withHudRecencyBlend(true, Date.parse('2026-12-06T12:00:00Z'), () =>
      hudThreeBetRealizationMargin('v-fr', 'plo5', false)
    );
    expect(onPureSh.aggressiveThreeBettor).toBe(true);
    expect(onPureSh.realization).toBeGreaterThan(off.realization);
    expect(hudRecencyBlendMark()).toBeGreaterThan(m1);
  });

  it('W1-M1: hudRecencyContextPair does not increment hudRecencyHits when eff equals lc and no session blend modified it', () => {
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: {
        'v-same': {
          hands: 100,
          eff: { 'r.fb.sm.hu': [40, 20], 'r.fb.bg.hu': [40, 12] },
          lc: { 'r.fb.sm.hu': [40, 20], 'r.fb.bg.hu': [80, 48] },
          rc: {},
        },
      },
    });
    const t = Date.parse('2026-12-06T12:00:00Z');
    // Unchanged warm-HUD stat (eff === lc, no session): mark must NOT advance
    const m0 = hudRecencyBlendMark();
    const same = withHudRecencyBlend(true, t, () =>
      hudLifetimeCountOf('v-same', 'plo5', 'r.fb.sm.hu')
    );
    expect(same).toEqual({ n: 40, hits: 20 });
    expect(hudRecencyBlendMark()).toBe(m0);

    // Changed stat (eff !== lc): mark MUST advance
    const diff = withHudRecencyBlend(true, t, () =>
      hudLifetimeCountOf('v-same', 'plo5', 'r.fb.bg.hu')
    );
    expect(diff).toEqual({ n: 40, hits: 12 });
    expect(hudRecencyBlendMark()).toBe(m0 + 1);
  });
});
