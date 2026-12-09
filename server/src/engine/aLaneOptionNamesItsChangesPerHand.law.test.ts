/**
 * LAW: EVERY LANE OPTION NAMES, PER HAND, THE DECISION IT CHANGED (PLO-OWNER lead-13 worker RECEIPTS, 2026-12-03).
 *
 * Seven PLO4/PLO5 cash options merged ON-capable with no per-hand receipt (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md
 * P17): their day counters said that they acted somewhere, never in which hand, so a live option's acted hands
 * against people could not be scored hand by hand. Each now records a before/after rule receipt at the point where it
 * changes the decision (HAND_OPTION_RULE_RECEIPTS), which the worker's reply carries (option + two action words, fast
 * look and second look alike) and the table engine and the Lightning hand host count into the hand.
 *
 * On each option's own real-node corpus (the nodes its lane proved it on, tables and Lightning), fast look and second
 * look, through the real HorseLogic.decide:
 *  1. listening changes nothing: the decision with the option on is byte for byte the same inside a decision scope
 *     with telemetry on as with telemetry off (the receipts are evidence only);
 *  2. with the option off no receipt names it;
 *  3. wherever the option changes the decision (on and off differ in action or chips) a receipt names it, and every
 *     receipt of the option carries the kinds its change can make;
 *  4. the corpus is not vacuous: the option leaves receipts on it.
 * Deleting one option's receipt call fails (3) or (4) for that option.
 *
 * And the registry side (the reason seven options could ship without one): an option the switch registry can turn ON
 * (states on or on_shadow) names its changes per hand (HAND_OPTION_RECEIPT_OPTIONS) or is on the closed list of the
 * options registered ON-capable before this law, which may only shrink. A new decision option therefore cannot be
 * registered ON-capable until its change sites record a per-hand receipt.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { HorseDecision, SeatPlayer } from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
  withSecondLookFireCapture,
  type DecisionRuleReceipt,
} from './BrainTelemetry.js';
import { HorseLogic, receiptWagerRuleStage, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { stateAt, type ComplaintAction, type ExtractedHand } from './HorseComplaintReplay.js';
import { plo6FacingBetLinePricedScope } from './HorsePlo6FacingBetLinePriced.js';
import { seedFastRandom } from './HorseEval.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  handOptionReceiptsOf,
  type HandOptionReceipt,
} from './HorseHandOptionReceipts.js';
import { OPTION_SWITCH_REGISTRY } from './HorseOptionSwitch.js';
import { noteOmahaPeopleRaiseFoldRead } from './HorseOmahaPricedWiring.js';
import { horsePlanHandKey } from './HorseDecisionEffects.js';
import { horsePlanContextKey } from './HorsePlanHandIdentity.js';
import { loadReraisedFlopFoldNodes } from './HorseOmahaReraisedFlopFold.test-support.js';
import { loadTurnPotNodes, TURN_POT_BASE } from './HorseOmahaTurnPotPrior.test-support.js';
import { FLOP_RAISE_FIXTURE } from './HorseOmahaFlopRaisePriced.test-support.js';
import { loadPeopleRaiseFoldNodes } from './HorseOmahaPeopleRaiseFold.test-support.js';
import { loadBluffRollNodes } from './HorseOmahaBluffRollIsPriced.test-support.js';
import { loadBarrelPlanRollNodes } from './HorseOmahaBarrelPlanRollIsPriced.test-support.js';
import {
  loadRaisedOwnBetNodes,
  raisedOwnBetPacket,
} from './HorseOmahaRaisedOwnBetRecord.test-support.js';
import { FLOP_CAP_MODS } from './HorseOmahaFlopPressureCap.test-support.js';
import { OWN_CELL_ARMS, OWN_CELL_FIXTURE, ownCellNodes } from './aRecordOwnCell.test-support.js';
import { armDecisionOpts } from '../benchmark/MemoryOnRealNodeReplay.js';
import { HUD_PACKET_VERSION, installDecisionHud } from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

afterEach(() => {
  drainFires();
  disarmBrainTelemetryForTest();
  HorseMind.reset();
});

interface Node {
  k: string;
  player: SeatPlayer;
  gs: HorseGameStateV2;
  opts?: Record<string, unknown>;
  plan?: boolean;
  /** opponent memory on for this node (the record readers read the bettor's record only with it); default: plan set */
  mind?: boolean;
  /** the decision HUD packet production attaches to this request (installed around the decide) */
  hud?: unknown;
}
type Mods = Record<string, number>;
const UNIT: Mods = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };
const LIVE_MODS: Mods = {
  tightness: 0.98,
  aggression: 1.18,
  bluffFreq: 0.91,
  sizingMultiplier: 0.94,
};
const PLAN_CONTEXT = Object.freeze({
  version: 1 as const,
  hand: Object.freeze({
    version: 1 as const,
    tableId: '00000000-0000-4000-8000-000000000007',
    handNumber: 1000007,
  }),
});

interface Ran {
  json: string;
  key: string;
  receipts: HandOptionReceipt[];
}

/** One decide on a copy of the node. listening: telemetry on inside the look's scope (the worker's FAST look, or
 * the DEEP second look inside its capture); silent: telemetry off, no scope. */
function decide(
  n: Node,
  mods: Mods,
  opts: Record<string, unknown>,
  second: boolean,
  listening: boolean
): Ran {
  if (listening) enableBrainTelemetry();
  else disarmBrainTelemetryForTest();
  const player = structuredClone(n.player);
  const gs = structuredClone(n.gs);
  const run = (): HorseDecision => {
    HorseMind.reset();
    seedFastRandom(7);
    if (n.plan !== undefined) {
      const key = second ? horsePlanContextKey(PLAN_CONTEXT) : horsePlanHandKey(gs.actionHistory);
      if (key !== null) HorseMind.notePlan(key, player.user_id, n.plan);
    }
    return HorseLogic.decide(
      player,
      gs,
      'grinder' as never,
      mods as never,
      {
        ...opts,
        mind: n.mind ?? n.plan !== undefined,
        telemetry: listening,
        ...(second
          ? { deepEquity: 2, ...(n.plan !== undefined ? { mindPlanContext: PLAN_CONTEXT } : {}) }
          : {}),
      } as never
    ) as HorseDecision;
  };
  let decision: HorseDecision;
  let rule: readonly DecisionRuleReceipt[] = [];
  if (n.hud !== undefined) installDecisionHud(n.hud);
  try {
    if (!listening) decision = run();
    else if (!second) {
      const r = withDecisionFireScope(run);
      decision = r.value;
      rule = r.ruleReceipts;
    } else {
      const r = withSecondLookFireCapture(run);
      decision = r.value;
      rule = r.ruleReceipts;
    }
  } finally {
    if (n.hud !== undefined) installDecisionHud(null);
  }
  return {
    // the whole decision, its wall-clock measurements (latencyMs, elapsedMs) and the think time aside
    json: JSON.stringify(decision, (k, v) =>
      /[a-z]Ms$/.test(k) || k === 'thinkTime' ? undefined : v
    ),
    key: `${decision.action}:${typeof decision.amount === 'number' ? decision.amount.toFixed(2) : '-'}`,
    receipts: handOptionReceiptsOf(rule) ?? [],
  };
}

interface Lane {
  option: string;
  nodes: () => Node[];
  mods: Mods;
  /** the options the option sits inside (its pair parents and the served prices): on in both arms */
  base: (n: Node) => Record<string, unknown>;
  /** the before/after kinds the option's change can make; null before = it decided in place of a random draw */
  kinds: (r: HandOptionReceipt) => boolean;
}

const callKind = (r: HandOptionReceipt) =>
  r.before === 'fold' && (r.after === 'call' || r.after === 'all_in');
const decidedInPlace = (r: HandOptionReceipt) => r.before === null;
const BLUFF_BASE = {
  omahaRiverBluffIsPricedOnBlockers: true,
  omahaRiverBluffIsPricedOnRangeAdvantage: true,
  omahaMultiwayRiverBluffIsPricedOnBlockers: true,
  omahaCardImpact: true,
};
const RAISE_LIVE = {
  omahaFlopRaiseIsPriced: true,
  omahaTurnRiverRaiseIsPriced: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaPricedRaiseNeverMakesNonNutRaise: true,
  omahaNoDrawRaiseOutOfPosition: true,
  omahaFacingBetEv: true,
};

/** PLO lead-16 plo6-facing: the real PLO6 cash nodes of Plo6FacingBetIsPriced.fixture.json (fast look). */
function loadPlo6LinePricedNodes(): Node[] {
  const fx = JSON.parse(
    readFileSync(new URL('./Plo6FacingBetIsPriced.fixture.json', import.meta.url), 'utf8')
  ) as { hands: { hand: ExtractedHand; ords: number[] }[] };
  const out: Node[] = [];
  fx.hands.forEach((h, hi) => {
    // every Horse decision of the hand on the turn or river facing a wager with the Horse's own cards known
    h.hand.actions.forEach((a, i) => {
      const act = a as unknown as { origin?: string; stage?: string; ord?: number };
      if (act.origin !== 'horse_policy' || (act.stage !== 'turn' && act.stage !== 'river')) return;
      let st: ReturnType<typeof stateAt>;
      try {
        st = stateAt(h.hand, a as ComplaintAction);
      } catch {
        return;
      }
      if (!st || plo6FacingBetLinePricedScope(st.hero, st.gs) === null) return;
      out.push({ k: `plo6-line:${hi}:${act.ord ?? i}`, player: st.hero, gs: st.gs });
    });
  });
  return out;
}

const LANES: readonly Lane[] = [
  {
    option: 'plo6FacingBetIsLinePriced',
    nodes: loadPlo6LinePricedNodes,
    mods: LIVE_MODS,
    base: () => ({}),
    kinds: (r) =>
      ['fold', 'call', 'raise', 'all_in'].includes(String(r.before)) &&
      ['fold', 'call', 'all_in', 'raise'].includes(String(r.after)),
  },
  {
    option: 'omahaReraisedFlopFoldIsPriced',
    nodes: loadReraisedFlopFoldNodes,
    mods: LIVE_MODS,
    base: (n) => ({ ...n.opts }),
    kinds: callKind,
  },
  {
    option: 'omahaTurnBetPriorIsPotTypeSplit',
    nodes: loadTurnPotNodes,
    mods: LIVE_MODS,
    base: () => ({ ...FLOP_RAISE_FIXTURE.opts, ...TURN_POT_BASE }),
    kinds: callKind,
  },
  {
    option: 'omahaRaiseFoldIsPeopleMeasured',
    nodes: loadPeopleRaiseFoldNodes,
    mods: UNIT,
    base: () => RAISE_LIVE,
    kinds: (r) => r.before !== null,
  },
  {
    option: 'omahaFlopTurnBluffIsLinePriced',
    nodes: loadBluffRollNodes,
    mods: UNIT,
    base: () => ({ omahaCardImpact: true }),
    kinds: decidedInPlace,
  },
  {
    option: 'omahaRiverBluffRollIsPriced',
    nodes: loadBluffRollNodes,
    mods: UNIT,
    // its pair parent (lead-12 2026-12-01: never R without C) is on in both arms
    base: () => ({ ...BLUFF_BASE, omahaRiverBluffIsPricedOnPeopleFolds: true }),
    kinds: decidedInPlace,
  },
  {
    option: 'omahaFlopTurnBluffRollIsPriced',
    nodes: loadBluffRollNodes,
    mods: UNIT,
    base: () => BLUFF_BASE,
    kinds: decidedInPlace,
  },
  {
    option: 'omahaBarrelPlanRollIsPriced',
    nodes: loadBarrelPlanRollNodes,
    mods: UNIT,
    base: () => ({ omahaNoDrawRaiseOutOfPosition: true }),
    kinds: decidedInPlace,
  },
  // lead-14 RECEIPTS 2026-12-03: #12514 (FACERAISE v2) merged ON-capable while this law was in review; the registry
  // part below refused it, so its fold -> call names the hand at its source like the seven.
  {
    option: 'omahaRaisedOwnBetReadsRaiserRecord',
    nodes: () =>
      loadRaisedOwnBetNodes().map((n) => ({
        k: n.k,
        player: n.player,
        gs: n.gs,
        opts: n.opts,
        hud: raisedOwnBetPacket(n, { v: HUD_PACKET_VERSION, pv: HUD_PROFILE_VERSION }),
      })),
    mods: FLOP_CAP_MODS,
    base: (n) => ({ ...n.opts }),
    kinds: callKind,
  },
  // lead-14 OWNCELL 2026-12-03: omahaRecordReadsItsOwnCell (#12629) is an input of every record comparison; it names
  // the action of each decision in which a price read a record through it (before none). Its own real nodes (PLO4/PLO5
  // people-present facing a wager, the learner fed with the full people export), every record reader on in both arms.
  {
    option: 'omahaRecordReadsItsOwnCell',
    nodes: () => {
      const optsOf = armDecisionOpts(OWN_CELL_FIXTURE.switch, OWN_CELL_ARMS);
      return ownCellNodes().map((n) => ({
        k: `${n.hand.handId}#${n.node.ord}`,
        player: n.st.hero,
        gs: n.st.gs as HorseGameStateV2,
        opts: optsOf('records', n.node.userId ?? ''),
        mind: true,
      }));
    },
    mods: LIVE_MODS,
    base: (n) => ({ ...n.opts }),
    kinds: decidedInPlace,
  },
];

describe('LAW: every lane option names, per hand, the decision it changed', () => {
  for (const lane of LANES)
    for (const second of [false, true])
      it(`${lane.option} (${second ? 'second' : 'fast'} look)`, () => {
        const nodes = lane.nodes();
        expect(nodes.length).toBeGreaterThanOrEqual(20);
        let named = 0;
        const unnamed: string[] = [];
        for (const n of nodes) {
          const offOpts = { ...lane.base(n), [lane.option]: false };
          const onOpts = { ...lane.base(n), [lane.option]: true };
          const on = decide(n, lane.mods, onOpts, second, true);
          const off = decide(n, lane.mods, offOpts, second, true);
          // 1. listening changes nothing
          expect(decide(n, lane.mods, onOpts, second, false).json, n.k).toBe(on.json);
          // 2. off, nothing names it
          expect(
            off.receipts.filter((r) => r.option === lane.option),
            n.k
          ).toEqual([]);
          const mine = on.receipts.filter((r) => r.option === lane.option);
          // 3. every receipt carries a change the option can make
          for (const r of mine) expect(lane.kinds(r), `${n.k} ${JSON.stringify(r)}`).toBe(true);
          if (mine.length > 0) named++;
          if (on.key !== off.key && mine.length === 0)
            unnamed.push(`${n.k}: ${off.key} -> ${on.key}`);
        }
        // 3. a change the option made always names it; 4. not vacuous
        expect(unnamed).toEqual([]);
        expect(named).toBeGreaterThan(0);
      }, 600_000);
});

/**
 * ON-capable in the registry at origin/main 1ae8ee24 (2026-12-03) with no per-hand receipt. Closed: it may only
 * shrink (a member that gains a receipt leaves it; a new option is never added).
 */
const REGISTERED_ON_CAPABLE_BEFORE_PER_HAND_RECEIPTS: readonly string[] = Object.freeze([
  'callDeductionPricing',
  'committedRaiseDiscipline',
  'decisionGravityTiming',
  'drawOutlookQuality',
  'facingClosedAllIn',
  'fixedLimitBetsAreNeverProbes',
  'fixedLimitHiLoLowHalfFloor',
  'fixedLimitHiLoNutLowRiverBet',
  'fixedLimitOmahaNoPresumption',
  'fixedLimitReadIgnoresProbes',
  'fixedLimitRiverOneBetValueRaise',
  'fixedLimitRiverStrongHandLeads',
  'flopTurnBluffBaseline',
  'handReading',
  'holdemCallDownExcludesCurrentHand',
  'holdemCallDownNeedsStyleEvidence',
  'holdemDominatedFold',
  'holdemGearShiftReach',
  'holdemHeadsUpPostflopBalance',
  'holdemManiacSampleGate',
  'holdemManiacShortHandedReach',
  'holdemMultiwayOpeningBluffIsPriced',
  'holdemMultiwayOpeningValueBetIsPriced',
  'holdemOopReraiseRangeHoldsVsReraise',
  'holdemOopReraiseRangeReadsOpenerRecord',
  'holdemOpeningBluffIsPriced',
  'holdemOpeningValueBetIsPriced',
  'holdemOwnRecordReadsLongWindow',
  'holdemPersonaPostflop',
  'holdemPersonaReRaiseMix',
  'holdemPremiumAggression',
  'holdemProfileCompletenessCap',
  'holdemRiverFacingBetMarginIsPeopleMeanError',
  'holdemRiverFullHouseValue',
  'holdemRiverFullHouseValueIsPriced',
  'holdemTournamentBlindDefenceIsPriced',
  'holdemTournamentCommittedRaiseIsPriced',
  'holdemTournamentHeadsUpBigBlindDefenceIsPriced',
  'holdemTournamentRiverBluffIsPriced',
  'holdemTournamentTurnBluffIsPriced',
  'holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced',
  'holdemValueAndCallsArePriced',
  'horseActionTimeIsPublicOnly',
  'horsePlayStyles',
  'horseRiverNoBlockerBet',
  'huBbDefendsUnreadToPrice',
  'icmBustPaysPlace',
  'lightningEarlyFoldNeedsFoldThrough',
  'lightningStyleReadSeparate',
  'lightningVpipFloorLimpOnly',
  'limpReraiseIsoRead',
  'nashCallVsJam',
  'omahaAcesReraiseIsMeasured',
  'omahaBandFallbackInBandUnit',
  'omahaBareOverpairContinuationIsPeoplePriced',
  'omahaBareOverpairOopFlopCheck',
  'omahaBetReadIsModeSplit',
  'omahaBetReadIsPerOpponent',
  'omahaBetSizeByPublicState',
  'omahaBigBetCallsArePriced',
  'omahaBigBetIsPotShare',
  'omahaBigBetSizeIsPriced',
  'omahaBigDrawAggression',
  'omahaBigDrawBetIsPricedOnHisResponse',
  'omahaBlanketRowsOffInPlo45Cash',
  'omahaBlockerBluffIsPriced',
  'omahaBluffCatcherFoldVsValueLeader',
  'omahaCardImpact',
  'omahaCbetRaiseIsPriced',
  'omahaCheckedToBetInLightning',
  'omahaCheckedToBetResponseIsMeasured',
  'omahaClassCapsRespectEquity',
  'omahaColdCallOutsideBigBlindIsMeasured',
  'omahaCurrentNutsRaise',
  'omahaDrawRaiseIsPriced',
  'omahaEliteContinuesVsMeasuredWideThreeBettor',
  'omahaEvFoldModel',
  'omahaEvFoldModelHeadsUp',
  'omahaEvFoldModelSkipsPlo45',
  'omahaFacingBetEv',
  'omahaFacingBetEvShownField',
  'omahaFacingBetFieldIsJoint',
  'omahaFacingBetIndifferenceCalls',
  'omahaFacingBetMinimumDefencePrior',
  'omahaFacingBetPaysTheWholeDeduction',
  'omahaFacingBetRangeIsContinuous',
  'omahaFacingBetRangeIsMeasuredByLine',
  'omahaFlopBetIsPricedOnHisResponse',
  'omahaFlopFacingBetEv',
  'omahaFlopPressureCapIsPriced',
  'omahaFlopRealizationIsPriced',
  'omahaFourBetFoldPricedCall',
  'omahaFourWayPlusRiverBluffIsPricedOnBlockers',
  'omahaGiveUpPricedTurnCallIsAtIndifference',
  'omahaHiLoTournamentFirstIn',
  'omahaLateFlattenedCallIsPriced',
  'omahaMadeHandDefenseVsValueLeader',
  'omahaManiacReRaiseWidthMeasured',
  'omahaMathCore',
  'omahaMathCoreNetsTheWholeDeduction',
  'omahaMathCorePlo4Flop',
  'omahaMathCorePlo4River',
  'omahaMathCorePlo4Turn',
  'omahaMathCorePlo5Flop',
  'omahaMathCorePlo5River',
  'omahaMathCorePlo5Turn',
  'omahaMathCorePreflop',
  'omahaMultiwayCallNeedsNutShare',
  'omahaMultiwayFieldIsPeopleMeasured',
  'omahaMultiwayValueBetIsPriced',
  'omahaMultiwayWeakHandNoBet',
  'omahaNoCallColdFourBetWithoutPremium',
  'omahaNoCategoricalRules',
  'omahaNoDrawRaiseOutOfPosition',
  'omahaNoMadeClassCap',
  'omahaOopReraiseRangeHoldsVsReraise',
  'omahaOopReraiseRangeReadsOpenerRecord',
  'omahaOopReraisedPotStrongRange',
  'omahaOopTurnBarrelIsPriced',
  'omahaOopTurnCheckAfterFlopCall',
  'omahaOpenNeedsMeasuredStrength',
  'omahaOpponentLifetimeHud',
  'omahaOpponentLifetimeHudDecides',
  'omahaOverpairNoOopBarrelVsValueLeader',
  'omahaOwnRecordReadsLongWindow',
  'omahaPackClampDeepDepth',
  'omahaPackEffectiveDepth',
  'omahaPairedBoardFoldRespectsPrice',
  'omahaPairedRiverNoThinLeadVsValueLeader',
  'omahaPairedTurnNoBarrelWithoutBoatVsValueLeader',
  'omahaPeoplePriorCountsHiddenBets',
  'omahaPreflopJamFacingReraiseIsPriced',
  'omahaPreflopReadIsPricedFromLifetime',
  'omahaPreflopReraiseDefencePricedInPosition',
  'omahaPressureIsPriced',
  'omahaPressureNeedsPostflopAggression',
  'omahaPricedInLightning',
  'omahaPricedRaiseNeverMakesNonNutRaise',
  'omahaPublicBetSizeInLightning',
  'omahaReadIsByStreetAndTexture',
  'omahaReraiseRangeEarlyPosition',
  'omahaReraiseRangeIsMeasured',
  'omahaReraiseRangeOutOfPosition',
  'omahaReraisedCallVsRaisePriced',
  'omahaReraisedPositionInLightning',
  'omahaReraisedPositionVsEveryoneToAct',
  'omahaReraisedPotCallIsPriced',
  'omahaReraisedPotReraiseIsPriced',
  'omahaReraisedPotStackOffFold',
  'omahaReraisedPotStackOffRealistic',
  'omahaRiverBetCheckIsHisRecord',
  'omahaRiverBetFoldIsHisRecord',
  'omahaRiverBetFoldIsPeopleMeasured',
  'omahaRiverBetPriorIsPotTypeSplit',
  'omahaRiverBluffCatchIsPriced',
  'omahaRiverCheckedToBetIsMeasured',
  'omahaRiverCheckedTurnBetReadsHisLineFrequency',
  'omahaRiverCurrentNutsCallFloor',
  'omahaRiverFirstToActBetIsPriced',
  'omahaRiverMediumBetStrongHandCalls',
  'omahaRiverNutBlockerBluffReachable',
  'omahaRiverNutRaiseOnly',
  'omahaRiverTripsBoardBoatIsNotNutClass',
  'omahaRiverValueBetInPositionIsPriced',
  'omahaRundownReraiseRangeIsMeasured',
  'omahaRundownReraiseRangeTrial',
  'omahaSampledRaiseIsPricedAtEverySize',
  'omahaSlowplayMixInLightning',
  'omahaStabDefenceIsPriced',
  'omahaStrategyInTournaments',
  'omahaStreetPlan',
  'omahaStreetPlanThreeWay',
  'omahaStrongHandCheckIsPriced',
  'omahaStrongHandSlowplayMix',
  'omahaStrongHandValue',
  'omahaTournamentFirstIn',
  'omahaTournamentsExcludeCategoricalRules',
  'omahaTurnBetNeedsRiverPlan',
  'omahaTurnCallRealizationByRunout',
  'omahaTurnCheckedFlopRecordIsLineCell',
  'omahaTurnRiverRaiseIsPriced',
  'omahaTurnRiverRaiseNeedsNuts',
  'omahaTurnSetPound',
  'omahaTurnSetSizeIsPriced',
  'omahaTurnStabDefenceIsPriced',
  'omahaTurnStabLightningRow',
  'omahaTurnStrongHandRealizationIsMeasured',
  'omahaUnderpairMultiwayIsPriced',
  'omahaUnderpairNoMultiwayFlopContinue',
  'omahaValueSizeIsUnreadable',
  'omahaVpipFloorByLimp',
  'planFingerprint',
  'plo6FacingBetIsPricedV2',
  'plo6ManiacPriceRefusalToRangePlay',
  'ploPairedBoardFold',
  'ploPairedBoardRiverCheck',
  'ploSuitedAcesFourBet',
  'probeAwareAggression',
  'readBreakEvenBluff',
  'readScopedShrink',
  'readShrinkResponse',
  'riverBluffBaseline',
  'riverBluffBombPot',
  'riverBluffFixedLimit',
  'riverBluffHiLo',
  'riverBluffMultiBoard',
  'riverBluffMultiway',
  'riverBluffShortDeck',
  'riverFastCalldown',
  'riverLeadRange',
  'streetIQ',
  'styleBigBetHonesty',
  'styleFoldBluff',
  'styleFoldRatePreRepair',
  'styleLongShownMemory',
  'styleRaiseRespect',
  'styleShiftReleaseIsNoiseAware',
  'styleTightMethodLine',
  'styleTightMultiSignal',
  'styleTightPlayerExploit',
  'styleTightReRaiserRespect',
  'styleValueBettorNotManiac',
  'styleValueExtraction',
  'tokenCallPrice',
  'tournamentUtilityStackScaledMargin',
  'v10',
  'v10Cbet',
  'v10Iso',
  'v10Rake',
  'v10Spr',
  'v10ThinValue',
  'v11',
  'v12',
  'v12Ranges',
  'v12River',
  'v13',
  'v15',
  'v15Boats',
  'v15RiverNoNearLock',
  'v16Blockers',
  'v16Icm',
  'v16PloPolar',
  'v16Ratio',
  'v16Reads',
  'v16SizeCond',
  'v17CatchBlock',
  'v17Pos',
  'v17ShortDeck',
  'v18ExploitSize',
  'v18Families',
  'v18SelfImage',
  'v18Squeeze',
  'v18Straddle',
  'v20Multiway',
  'v20Mzone',
  'v21Deep',
  'v21River',
  'v23Endgame',
  'v23Plan',
  'v23Reads',
  'v23Spin',
  'v23Variants',
  'v24Bounty',
  'v25PloTourney',
  'v26Prizes',
  'v27GtoCharts',
  'v29GtoFlop',
  'v30GtoTurnRiver',
  'v37Satellite',
  'v38Ev',
  'v40Omaha',
  'v43Tempo',
  'v46Charts',
  'v51RiverFlat',
  'v52RangeAdvantage',
  'v53Pressure',
  'v56OmahaPressureRange',
  'v57TournamentAggression',
  'v58Plo6RiverNuts',
  'v59Plo6RiverUnpaired',
  'v60CashPressure',
  'v61RiverOnePairShade',
  'v63LargeRiverBetShade',
  'v64RiverRaiseNeedsTwoPair',
  'v65TurnOnePairShade',
  'v66BetRaisedOnePair',
  'v67RiverBetRaisedOnePair',
  'v68TurnAirDrawCalls',
  'v69TurnCallGaps',
  'v7',
  'v70FacingOpenZone',
  'v70GtoOpeningRanges',
  'v71AnteAwarePushFold',
  'v72DefenceByOpener',
  'v73Vs3BetDefence',
  'v74NlhOpenSizes',
  'v74OmahaSemiBluffNeedsDraw',
  'v75SqueezeDefence',
  'v76RetireFourBetBluffBand',
  'v77SeatAwareJams',
  'v78NoCommittingBluffRaise',
  'v79TopPairWeakKicker',
  'v7AdaptiveMC',
  'v7Barrels',
  'v7CounterAdapt',
  'v7Preflop',
  'v7SizeReads',
  'v8',
  'v80TopPairStrongKicker',
  'v81OmahaBigBetCalls',
  'v83AggressionNeedsBluffs',
  'v84OmahaRiverReraiseCalls',
  'v85CashAction',
  'v86MultiStreetUnblocked',
  'v86PloOverhaul',
  'v86UnblockedPreflop',
  'v87FlopStabCheckRaise',
  'v87HoldemOverhaul',
  'v87HollywoodTank',
  'v87RiverBlockBetTrap',
  'v88CommitmentHonored',
  'v8Draws',
  'v8HiLo',
  'v8Nlh',
  'v9',
  'v9Mood',
  'v9Sizing',
  'v9Timing',
  'vpipFloorLimpOnly',
  'vpipFloorLimpOnlyTenHandWindow',
]);

const onCapable = (states: readonly string[]) =>
  states.includes('on') || states.includes('on_shadow');

/** The registered ON-capable options that name no per-hand change and are not on the closed list. */
function onCapableWithoutReceipts(
  registry: readonly { name: string; states: readonly string[] }[],
  named: ReadonlySet<string>,
  closed: readonly string[]
): string[] {
  const ok = new Set(closed);
  return registry
    .filter((e) => onCapable(e.states) && !named.has(e.name) && !ok.has(e.name))
    .map((e) => e.name)
    .sort();
}

describe('LAW: an option registered ON-capable names its changes per hand', () => {
  const named: ReadonlySet<string> = new Set(HAND_OPTION_RECEIPT_OPTIONS);

  it('every ON-capable registered option names its changes per hand or is on the closed list', () => {
    expect(
      onCapableWithoutReceipts(
        OPTION_SWITCH_REGISTRY,
        named,
        REGISTERED_ON_CAPABLE_BEFORE_PER_HAND_RECEIPTS
      ),
      "Record the option's per-hand rule receipt at its change site (HAND_OPTION_RULE_RECEIPTS) before it can be registered ON-capable; see docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md P17."
    ).toEqual([]);
  });

  it('every option that names its changes per hand is a registered ON-capable option (not vacuous)', () => {
    const on = new Set(
      OPTION_SWITCH_REGISTRY.filter((e) => onCapable(e.states)).map((e) => e.name)
    );
    expect([...named].filter((o) => !on.has(o))).toEqual([]);
    for (const lane of LANES) expect(named.has(lane.option), lane.option).toBe(true);
  });

  it('the closed list only shrinks: sorted, unique, no member names its changes, at most its size today', () => {
    const list = REGISTERED_ON_CAPABLE_BEFORE_PER_HAND_RECEIPTS;
    expect([...list]).toEqual([...new Set(list)].sort());
    expect(list.filter((o) => named.has(o))).toEqual([]);
    expect(list.length).toBeLessThanOrEqual(330);
    for (const lane of LANES) expect(list.includes(lane.option), lane.option).toBe(false);
  });

  it('catches a new ON-capable option with no per-hand receipt; an off-only option is not judged', () => {
    const registry = [
      { name: 'newOn', states: ['off', 'on'] },
      { name: 'newOnShadow', states: ['off', 'on_shadow', 'on'] },
      { name: 'newOffOnly', states: ['off'] },
      { name: 'mapped', states: ['off', 'shadow', 'on_shadow', 'on'] },
      { name: 'listed', states: ['off', 'on'] },
    ];
    expect(onCapableWithoutReceipts(registry, new Set(['mapped']), ['listed'])).toEqual([
      'newOn',
      'newOnShadow',
    ]);
  });
});

describe("LAW: the turn, river and sampled raise prices name the stage change people's raise fold was read in", () => {
  const call: HorseDecision = { action: 'call', amount: 10, thinkTime: 0 };
  const raise: HorseDecision = { action: 'raise', amount: 40, thinkTime: 0 };
  const stage = (read: boolean, after: HorseDecision) => {
    enableBrainTelemetry();
    return withDecisionFireScope(() =>
      receiptWagerRuleStage(true, 'omaha_draw_rules', raise, () => {
        if (read) noteOmahaPeopleRaiseFoldRead();
        return after;
      })
    );
  };
  const mine = (r: readonly DecisionRuleReceipt[]) =>
    (handOptionReceiptsOf(r) ?? []).filter((x) => x.option === 'omahaRaiseFoldIsPeopleMeasured');

  it('a stage that changed the action after a read names the option, raise -> call', () => {
    const r = stage(true, call);
    expect(r.value).toBe(call);
    expect(mine(r.ruleReceipts)).toEqual([
      { option: 'omahaRaiseFoldIsPeopleMeasured', before: 'raise', after: 'call' },
    ]);
  });

  it('no read, or no change, names nothing; telemetry off runs the stage untouched', () => {
    expect(mine(stage(false, call).ruleReceipts)).toEqual([]);
    expect(mine(stage(true, raise).ruleReceipts)).toEqual([]);
    expect(receiptWagerRuleStage(false, 'omaha_draw_rules', raise, () => call)).toBe(call);
  });

  it('both raise prices count the read beside their telemetry-gated receipt (source)', () => {
    const src = readFileSync(new URL('./HorseOmahaPricedWiring.ts', import.meta.url), 'utf8');
    for (const k of ['turn_river', 'sampled'])
      expect(
        new RegExp(
          `noteFire\\('omaha_raise_fold_people_measured_${k}'\\);\\s*noteOmahaPeopleRaiseFoldRead\\(\\);`
        ).test(src),
        k
      ).toBe(true);
  });
});
