/**
 * A RARE SPOT IS ADMITTED TO THE SHADOW STAGE (2026-12-01, PLO-OWNER lead-12 lane INFRA; HorseOptionShadowStage
 * RARE-SPOT ADMISSION).
 *
 * The defect: a hand with no person dealt in got at most OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE staged
 * re-decisions per worker per minute, and a staged pick was dropped whenever a request was waiting. About 74% of an
 * option's in-scope picks were never re-decided, so omahaAcesFoldReraisesWhenCommitted (about 1 target in 2,400
 * preflop picks, mostly Horse-only) read 0 changed in 3 live hours and its shadow bar could not be measured.
 *
 * Held here, through the production HorseDecisionWorkerRuntime (telemetry only):
 *  - the three real commit-zone aces folds (Horse-only PLO5 cash, production brain, the live switch rows of 13:40Z
 *    Dec 1) are eligible, admitted with the Horse-only cap already spent and with work queued behind them, and are
 *    counted changed; on the code before the fix they were skipped (horse_only / backlog) and never re-decided;
 *  - the eligibility check runs only after the answer; a held pick never runs while a request waits; it is
 *    re-decided at the next idle moment from its decision's own frozen read frame; the hard ceiling, the held
 *    overflow and the TTL are counted; the latency breaker still self-disables;
 *  - every acted decision, RNG position and plan effect is that of the run with no row (flag-off);
 *  - the admitted second look: counted once whichever of the stage run and the second look comes first;
 *  - the cost: the check's time against the decision's own time on the real nodes (a relative bound), and the
 *    response time with and without eligible picks under a backlog (printed; the order law is the proof).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { captureHorseHandJournalContext } from '../HorseDecisionHandBinding.js';
import { HorseLogic } from '../HorseLogic.js';
import { HorseMind } from '../HorseMind.js';
import { equityGovernor } from '../EquityLoadGovernor.js';
import { fastRandom, restoreFastRandom, saveFastRandom } from '../HorseEval.js';
import { drainFires, enableBrainTelemetry } from '../BrainTelemetry.js';
import { liveHorsePhase8Safety } from '../HorsePhase8Safety.js';
import { prepareTournamentFutureHandFacts } from '../HorseTournamentFutureHand.js';
import { solverPolicyArtifactStatus } from '../../gto/SolverPolicyArtifactLoader.js';
import type { HorseDecision } from '../../types.js';
import type {
  FastHorseDecisionRequest,
  FastHorseDecisionResult,
  HorseDecisionWorkerResponse,
} from './protocol.js';
import { buildHorseDecisionKey } from './protocol.js';
import { measureRelativeCost } from '../../testing/relativeCost.js';
import {
  HorseDecisionWorkerRuntime,
  type HorseDecisionWorkerDependencies,
} from './workerRuntime.js';
import {
  OPTION_SWITCH_PLAIN_NAMES,
  OptionSwitchHolder,
  optionSwitchOffOnly,
  optionSwitchSourceFromStates,
  optionSwitchStatesFrom,
  type OptionSwitchStates,
} from '../HorseOptionSwitch.js';
import { currentReplaySolverStores } from './replay/references.js';
import { stableReceipt } from './replay/HorseDecisionReplay.js';
import { qualifiedReplayAdmissions } from './replay/qualifiedAuthority.js';
import {
  PHASE6C_FIXTURE_IDS as IDS,
  phase6cFixtureBody,
  phase6cFixtureRecord,
} from './replay/fixtures/index.js';
import { optionShadowPersonPresence, type OptionShadowReceipt } from '../HorseOptionShadow.js';
import {
  OPTION_SHADOW_STAGE,
  OPTION_SHADOW_STAGE_ELIGIBLE_HELD,
  OPTION_SHADOW_STAGE_ELIGIBLE_PER_MINUTE,
  OPTION_SHADOW_STAGE_HARD_MS,
  OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE,
  optionShadowStageEligibleOf,
  type OptionShadowStageTable,
} from '../HorseOptionShadowStage.js';
import {
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../HorseComplaintReplay.js';
import { withSeatIds } from '../../benchmark/ReplayOpponentMemory.js';
import { horseVariantRulesFor } from '../VariantRules.js';
import { calculateContestablePot } from '../PokerEngine.js';
import ACES from '../HorseOmahaAcesFoldCommitZone.fixture.json';

const SEED = 20261201;
const DECISION_TIME_MS = Date.UTC(2099, 0, 1, 0, 0, 30);

const readiness = () => {
  const { identity, charts, postflop, postflopV31, postflopV31Dataset } =
    currentReplaySolverStores();
  return {
    solverStores: { charts, postflop, postflopV31, postflopV31Dataset },
    solverStoreIdentity: identity,
    solverPolicyArtifact: solverPolicyArtifactStatus(),
    governor: equityGovernor.snapshot(),
  };
};

function fastRequest(snapshot: FastHorseDecisionRequest, requestId = 1): FastHorseDecisionRequest {
  const request = {
    ...snapshot,
    requestId,
    // one second apart: distinct decisions have distinct second-look read keys (as live), same clock hour
    decisionTimeMs: DECISION_TIME_MS + (requestId % 1000) * 1000,
  } as unknown as FastHorseDecisionRequest;
  return { ...request, decisionKey: buildHorseDecisionKey(request) };
}
const plo4Snapshot = () =>
  phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
    phase6cFixtureRecord(IDS.cashPlo4Preflop)
  ).snapshot;
type Seat = { user_id?: string; is_horse?: boolean };
function plo4With(kind: 'horses' | 'person'): FastHorseDecisionRequest {
  const s = JSON.parse(JSON.stringify(plo4Snapshot())) as FastHorseDecisionRequest;
  const gs = s.gameState as unknown as { players: Seat[] };
  for (const p of gs.players) if (p.user_id !== s.player.user_id) p.is_horse = kind === 'horses';
  return s;
}

type Opts = Record<string, unknown>;
type Decide = (p: unknown, g: unknown, s: unknown, m: unknown, o?: Opts) => HorseDecision;

interface Run {
  staged: Array<{ requestId: number; receipt: OptionShadowReceipt }>;
  events: string[];
  responseMs: number[];
  fasts: FastHorseDecisionResult[];
  calls: Opts[];
  features: string[];
}

/** On: every request is posted before the worker runs any (work is queued behind each decision). */
const burst = { on: false };
/** On: after the FAST answers, each request's second look (DECIDE_DEEP) is sent; `deepFirst`: before the stage runs. */
const secondLooks = { on: false };

async function run(
  requests: FastHorseDecisionRequest[],
  decide: Decide,
  states: OptionSwitchStates | null,
  extra: Partial<HorseDecisionWorkerDependencies> = {}
): Promise<Run> {
  HorseMind.reset();
  restoreFastRandom(SEED);
  const calls: Opts[] = [];
  const features: string[] = [];
  const messages: HorseDecisionWorkerResponse[] = [];
  const staged: Run['staged'] = [];
  const events: string[] = [];
  const responseMs: number[] = [];
  const receivedAt = new Map<number, number>();
  const deps: HorseDecisionWorkerDependencies = {
    ...qualifiedReplayAdmissions,
    journalEnabled: () => true,
    journalDecision: (() => {}) as never,
    onStagedOptionShadowReceipt: ((req: { requestId: number }, receipt: unknown) => {
      events.push('journal:option_shadow');
      staged.push({ requestId: req.requestId, receipt: receipt as OptionShadowReceipt });
    }) as never,
    async startServices() {
      prepareTournamentFutureHandFacts();
      return readiness();
    },
    async stopServices() {},
    decide: ((...args: Parameters<Decide>) => {
      calls.push({ ...(args[4] ?? {}) });
      events.push('decide');
      return decide(...args);
    }) as never,
    decideDiscard: HorseLogic.decideDiscard.bind(HorseLogic),
    captureDecisionEffects: (fn) => HorseMind.captureDecisionEffects(fn),
    applyDecisionEffects: () => {},
    saveRng: saveFastRandom,
    restoreRng: restoreFastRandom,
    governorScale: () => equityGovernor.current(),
    atGovernorScale: (fn) => equityGovernor.withDecisionScale(fn),
    workerReadiness: readiness,
    phase8SafetyDisabledReason: () => liveHorsePhase8Safety.disabledReason,
    observeCompletedHand: () => {},
    noteDecision: () => {},
    noteFeature: (k: string) => {
      features.push(k);
      events.push(`feature:${k}`);
    },
    now: () => 1_000,
    optionSwitch: new OptionSwitchHolder(optionSwitchSourceFromStates(states), () => {}),
    optionShadowPerMinute: 1000,
    ...extra,
  };
  enableBrainTelemetry();
  drainFires();
  const runtime = new HorseDecisionWorkerRuntime((m) => {
    if (m.type === 'FAST_RESULT') {
      const t = receivedAt.get(m.requestId);
      if (t !== undefined) responseMs.push(performance.now() - t);
    }
    events.push(`send:${m.type}:${(m as { requestId?: number }).requestId ?? ''}`);
    messages.push(m);
  }, deps);
  await runtime.start();
  events.length = 0;
  for (const request of requests) {
    receivedAt.set(request.requestId, performance.now());
    events.push(`receive:${request.requestId}`);
    runtime.receive(request);
    if (!burst.on) await runtime.drain();
  }
  await runtime.drain();
  const fasts = messages.filter((m): m is FastHorseDecisionResult => m.type === 'FAST_RESULT');
  if (fasts.length !== requests.length)
    throw new Error(`expected ${requests.length} FAST results: ${JSON.stringify(messages.at(-1))}`);
  if (secondLooks.on) {
    requests.forEach((request, i) =>
      runtime.receive({
        ...request,
        type: 'DECIDE_DEEP',
        requestId: request.requestId + 1000,
        rngBefore: fasts[i]!.rngBefore,
        deepEquity: 2,
      } as never)
    );
    await runtime.drain();
  }
  drainFires();
  return { fasts, calls, features, staged, events, responseMs };
}

const CALL: HorseDecision = { action: 'call', amount: 40, thinkTime: 0 };
const RAISE: HorseDecision = { action: 'raise', amount: 120, thinkTime: 0 };
const scripted =
  (option: string, flippedValue: boolean, acted: HorseDecision, flipped: HorseDecision): Decide =>
  (_p, _g, _s, _m, o = {}) => {
    fastRandom();
    fastRandom();
    return { ...(o[option] === flippedValue ? flipped : acted) };
  };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const comparable = (fast: FastHorseDecisionResult) => {
  const { optionShadowReceipt: _r, ...decision } = fast.decision;
  return JSON.stringify({
    decision: stableReceipt(decision),
    rngBefore: fast.rngBefore,
    rngAfter: fast.rngAfter,
    effects: fast.effects,
    governorScale: fast.governorScale,
    planIssueDisposition: fast.planIssueDisposition,
  }).replace(UUID, '<epoch>');
};
const count = (fs: string[], k: string) => fs.filter((x) => x === k).length;
/** The index of the last answer sent in an event stream. */
const lastAnswerOf = (events: string[]): number => {
  for (let i = events.length - 1; i >= 0; i--)
    if (events[i]!.startsWith('send:FAST_RESULT')) return i;
  return -1;
};

afterEach(() => {
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  burst.on = false;
  secondLooks.on = false;
});

/** A registered option the tests stage by their own table (as aListedOptionInShadowStage...test.ts does). */
const STAGED = 'omahaTurnRiverRaiseIsPriced';
/** Eligible exactly where the acted answer is a call (the scripted brain's rare spot). */
const TABLE_ELIGIBLE: OptionShadowStageTable = {
  [STAGED]: { games: [4, 5], eligible: (_p, _g, acted) => acted.action === 'call' },
};
/** The check's own marker, for the timing law. */
const r0: string[] = [];
const TABLE_PLAIN: OptionShadowStageTable = { [STAGED]: { games: [4, 5] } };
const brain = scripted(STAGED, true, CALL, RAISE);
const K = (what: string) => `option_shadow_${STAGED}_eligible_${what}_seen`;
const KS = `option_shadow_${STAGED}_eligible_seen`;

describe('an eligible pick is admitted ahead of the Horse-only cap (scripted brain)', () => {
  it('with the cap spent, eligible Horse-only picks are still re-decided; without a check they are skipped (old behaviour)', async () => {
    const n = OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE + 3;
    const requests = Array.from({ length: n }, (_, i) => fastRequest(plo4With('horses'), i + 1));
    const plain = await run(
      requests,
      brain,
      { [STAGED]: 'shadow' },
      { optionShadowStage: TABLE_PLAIN }
    );
    expect(plain.staged).toHaveLength(OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE);
    expect(count(plain.features, 'option_shadow_skipped_stage_horse_only_seen')).toBe(3);
    const elig = await run(
      requests,
      brain,
      { [STAGED]: 'shadow' },
      { optionShadowStage: TABLE_ELIGIBLE }
    );
    expect(elig.staged).toHaveLength(n);
    expect(elig.staged.every((s) => s.receipt.changed)).toBe(true);
    expect(count(elig.features, KS)).toBe(n);
    expect(count(elig.features, K('redecided'))).toBe(n);
    expect(count(elig.features, K('changed'))).toBe(n);
    expect(count(elig.features, 'option_shadow_skipped_stage_horse_only_seen')).toBe(0);
    // Horse-only: no person split
    expect(
      elig.features.filter((k) => k.includes('_eligible_') && k.endsWith('_person_seen'))
    ).toEqual([]);
    // flag-off: the acted decisions are those of no row at all
    const none = await run(requests, brain, null, { optionShadowStage: TABLE_ELIGIBLE });
    expect(elig.fasts.map(comparable)).toEqual(none.fasts.map(comparable));
    expect(none.features.filter((k) => k.startsWith('option_shadow_'))).toEqual([]);
  });

  it('its own hard ceiling per worker per minute holds (skips counted)', async () => {
    const n = OPTION_SHADOW_STAGE_ELIGIBLE_PER_MINUTE + 2;
    const requests = Array.from({ length: n }, (_, i) => fastRequest(plo4With('person'), i + 1));
    const r = await run(
      requests,
      brain,
      { [STAGED]: 'shadow' },
      { optionShadowStage: TABLE_ELIGIBLE }
    );
    expect(r.staged).toHaveLength(OPTION_SHADOW_STAGE_ELIGIBLE_PER_MINUTE);
    expect(count(r.features, K('skipped_eligible_ceiling'))).toBe(2);
    expect(
      count(r.features, `option_shadow_${STAGED}_eligible_skipped_eligible_ceiling_person_seen`)
    ).toBe(2);
    expect(count(r.features, `option_shadow_${STAGED}_stage_skipped_eligible_ceiling_seen`)).toBe(
      2
    );
  });

  it('an answer the check does not hold for takes the ordinary path (cap, budget)', async () => {
    const folds: Decide = scripted(STAGED, true, { action: 'fold', thinkTime: 0 }, RAISE);
    const n = OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE + 2;
    const requests = Array.from({ length: n }, (_, i) => fastRequest(plo4With('horses'), i + 1));
    const r = await run(
      requests,
      folds,
      { [STAGED]: 'shadow' },
      { optionShadowStage: TABLE_ELIGIBLE }
    );
    expect(r.staged).toHaveLength(OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE);
    expect(r.features.filter((k) => k.includes('_eligible_'))).toEqual([]);
  });

  it('the check runs only after the answer is sent, never before it', async () => {
    r0.length = 0;
    const request = fastRequest(plo4With('horses'));
    const r = await run(
      [request],
      brain,
      { [STAGED]: 'shadow' },
      {
        optionShadowStage: {
          [STAGED]: {
            games: [4, 5],
            eligible: (_p, _g, a) => {
              r0.push('check');
              return a.action === 'call';
            },
          },
        },
      }
    );
    // the check's marker sits after send:FAST_RESULT in the event stream
    expect(r0).toEqual(['check']);
    const answer = r.events.findIndex((e) => e.startsWith('send:FAST_RESULT'));
    const firstEligible = r.events.findIndex((e) => e.includes('_eligible_'));
    expect(firstEligible).toBeGreaterThan(answer);
    expect(r.events.slice(0, answer).filter((e) => e === 'decide')).toHaveLength(1);
  });
});

describe('an eligible pick survives a backlog (scripted brain)', () => {
  it('queued work: held, never run in front of it, re-decided once the worker is idle, from its own read frame', async () => {
    burst.on = true;
    const requests = [1, 2, 3].map((i) => fastRequest(plo4With('horses'), i));
    const plain = await run(
      requests,
      brain,
      { [STAGED]: 'shadow' },
      { optionShadowStage: TABLE_PLAIN }
    );
    // before the fix: the first two had work waiting and were dropped
    expect(plain.staged.map((s) => s.requestId)).toEqual([3]);
    const r = await run(
      requests,
      brain,
      { [STAGED]: 'shadow' },
      { optionShadowStage: TABLE_ELIGIBLE }
    );
    expect(r.staged.map((s) => s.requestId).sort()).toEqual([1, 2, 3]);
    expect(count(r.features, K('held'))).toBe(2);
    expect(count(r.features, K('redecided'))).toBe(3);
    expect(count(r.features, K('redecided_from_frame'))).toBe(2);
    expect(count(r.features, K('changed'))).toBe(3);
    expect(count(r.features, 'option_shadow_skipped_backlog_seen')).toBe(0);
    // every re-decision comes after the last answer: nothing ran while a request waited
    const lastAnswer = lastAnswerOf(r.events);
    expect(r.events.slice(0, lastAnswer).filter((e) => e === 'decide')).toHaveLength(3);
    expect(r.events.slice(lastAnswer).filter((e) => e === 'decide')).toHaveLength(3);
    const none = await run(requests, brain, null, { optionShadowStage: TABLE_ELIGIBLE });
    expect(r.fasts.map(comparable)).toEqual(none.fasts.map(comparable));
  });

  it(`held overflow: more than ${OPTION_SHADOW_STAGE_ELIGIBLE_HELD} held drops the oldest, counted`, async () => {
    burst.on = true;
    const n = OPTION_SHADOW_STAGE_ELIGIBLE_HELD + 3;
    const requests = Array.from({ length: n }, (_, i) => fastRequest(plo4With('horses'), i + 1));
    const r = await run(
      requests,
      brain,
      { [STAGED]: 'shadow' },
      { optionShadowStage: TABLE_ELIGIBLE }
    );
    // n - 1 were held; held capacity 2: n - 1 - 2 dropped; the last (idle) and two held re-decided
    expect(count(r.features, K('skipped_held_overflow'))).toBe(
      n - 1 - OPTION_SHADOW_STAGE_ELIGIBLE_HELD
    );
    expect(r.staged).toHaveLength(1 + OPTION_SHADOW_STAGE_ELIGIBLE_HELD);
  });

  it('a held pick older than the TTL is not re-decided (counted held_expired)', async () => {
    burst.on = true;
    const clock = { t: 1_000 };
    const ticking: Decide = (p, g, s, m, o) => {
      clock.t += 40_000;
      return brain(p, g, s, m, o);
    };
    const requests = [1, 2, 3].map((i) => fastRequest(plo4With('horses'), i));
    const r = await run(
      requests,
      ticking,
      { [STAGED]: 'shadow' },
      {
        optionShadowStage: TABLE_ELIGIBLE,
        now: () => clock.t,
      }
    );
    expect(count(r.features, K('skipped_held_expired'))).toBeGreaterThanOrEqual(1);
  });

  it('the latency breaker still self-disables an eligible option', async () => {
    const burn: Decide = (p, g, s, m, o = {}) => {
      if (o[STAGED] === true) {
        const until = performance.now() + OPTION_SHADOW_STAGE_HARD_MS + 15;
        while (performance.now() < until) {
          /* a slow re-decision */
        }
      }
      return brain(p, g, s, m, o);
    };
    const requests = [1, 2, 3].map((i) => fastRequest(plo4With('horses'), i));
    const r = await run(
      requests,
      burn,
      { [STAGED]: 'shadow' },
      { optionShadowStage: TABLE_ELIGIBLE }
    );
    expect(r.staged.map((s) => s.requestId)).toEqual([1]);
    expect(count(r.features, `option_shadow_${STAGED}_stage_self_disabled_seen`)).toBe(1);
    expect(count(r.features, K('skipped_stage_disabled'))).toBe(2);
  });
});

describe('the admitted second look (extends #12456)', () => {
  const deepRaises: Decide = (_p, _g, _s, _m, o = {}) => {
    fastRandom();
    fastRandom();
    if ((o as { deepEquity?: number }).deepEquity) return { ...RAISE };
    return { ...(o[STAGED] === true ? RAISE : CALL) };
  };
  it('a re-decided pick whose second look moved is counted once; one whose second look agreed reads same', async () => {
    secondLooks.on = true;
    const moved = await run(
      [fastRequest(plo4With('person'))],
      deepRaises,
      { [STAGED]: 'shadow' },
      {
        optionShadowStage: TABLE_ELIGIBLE,
      }
    );
    const key = `option_shadow_${STAGED}_admitted_second_look_moved_call_to_raise`;
    expect(count(moved.features, `${key}_seen`)).toBe(1);
    expect(count(moved.features, `${key}_person_seen`)).toBe(1);
    expect(moved.fasts[0]!.decision.action).toBe('call');
    secondLooks.on = false;
    const same = await run(
      [fastRequest(plo4With('horses'))],
      brain,
      { [STAGED]: 'shadow' },
      {
        optionShadowStage: TABLE_ELIGIBLE,
      }
    );
    expect(same.features.filter((k) => k.includes('_admitted_second_look_'))).toEqual([]);
    secondLooks.on = true;
    const agreed = await run(
      [fastRequest(plo4With('horses'))],
      brain,
      { [STAGED]: 'shadow' },
      {
        optionShadowStage: TABLE_ELIGIBLE,
      }
    );
    expect(count(agreed.features, `option_shadow_${STAGED}_admitted_second_look_same_seen`)).toBe(
      1
    );
  });

  it('a pick that was never admitted counts no admitted second look (the #12456 count still fires)', async () => {
    secondLooks.on = true;
    // the last request meets the spent Horse-only cap (ordinary path, no eligibility check)
    const n = OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE + 1;
    const requests = Array.from({ length: n }, (_, i) => fastRequest(plo4With('horses'), i + 1));
    const r = await run(
      requests,
      deepRaises,
      { [STAGED]: 'shadow' },
      { optionShadowStage: TABLE_PLAIN }
    );
    console.log(
      'NEVER-ADMITTED',
      JSON.stringify(r.features.filter((k) => k.startsWith('option_shadow')))
    );
    expect(count(r.features, 'option_shadow_skipped_stage_horse_only_seen')).toBe(1);
    // #12456 counts every staged decision whose second look moved; the admitted count only the re-decided ones
    expect(count(r.features, `option_shadow_${STAGED}_second_look_moved_call_to_raise_seen`)).toBe(
      n
    );
    expect(
      count(r.features, `option_shadow_${STAGED}_admitted_second_look_moved_call_to_raise_seen`)
    ).toBe(OPTION_SHADOW_STAGE_HORSE_ONLY_PER_MINUTE);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// THE THREE REAL COMMIT-ZONE ACES FOLDS (l12-wiring/acesf), production brain, production stage table.
// ---------------------------------------------------------------------------------------------------------------
type AcesFixture = {
  switchRows: Array<{ option: string; state: string }>;
  hands: Array<{ hand: ExtractedHand; node: { ord: number; seat: number } }>;
};
const FIX = ACES as unknown as AcesFixture;
const AF = 'omahaAcesFoldReraisesWhenCommitted';
/** The live rows as the live holder applies them to the option set: registered options only (style rows and names
 *  this registry does not hold are dropped), an off-only option held on is off. */
const liveStates = (): OptionSwitchStates => {
  const set: Record<string, string> = {};
  for (const r of FIX.switchRows) {
    if (!OPTION_SWITCH_PLAIN_NAMES.includes(r.option)) continue;
    set[r.option] = r.state === 'on' && optionSwitchOffOnly(r.option) ? 'off' : r.state;
  }
  const states = optionSwitchStatesFrom(set);
  if (!states) throw new Error('switch rows refused');
  return states;
};
function acesRequest(i: number, requestId: number): FastHorseDecisionRequest {
  const { hand, node } = FIX.hands[i]!;
  const action = (hand.actions as ComplaintAction[]).find((a) => a.ord === node.ord)!;
  const st = withSeatIds(stateAt(hand, action), hand);
  const profile = replayProfiles('cash').find((p) => p.live)!;
  const tpl = plo4Snapshot();
  const raw = st.gs as unknown as {
    pot: number;
    players: Array<{ user_id: string; is_folded?: boolean }>;
    wagersCapped?: unknown;
  };
  const live = raw.players.filter((p) => !p.is_folded).map((p) => p.user_id);
  const gs0 = {
    ...(st.gs as object),
    // the live engine's envelope (ServerTableEngineTurns) beyond the recorded public node: one live pot every live
    // seat contests, the cash format, no fixed bet, no commitment cap
    format: 'cash',
    pots: [{ amount: raw.pot, eligiblePlayers: live }],
    fixedBetSize: null,
    commitmentCapRemaining: null,
    wagersCapped: typeof raw.wagersCapped === 'boolean' ? raw.wagersCapped : false,
    // the live engine stamps the variant's rules on every decision state (the worker's envelope check)
    variantRules: horseVariantRulesFor(hand.variant),
    // the live engine hands the raise increment (ServerTableEngineTurns minRaise); the snapshot records minRaiseTo
    minRaise: Math.max(
      0,
      Number((st.gs as { minRaiseTo?: number }).minRaiseTo ?? 0) -
        Number((st.gs as { currentBet?: number }).currentBet ?? 0)
    ),
    // the live engine always hands toCall; a snapshot recorded without it is the current bet less the hero's own
    toCall: Number.isFinite((st.gs as { toCall?: number }).toCall)
      ? (st.gs as { toCall: number }).toCall
      : Math.max(
          0,
          Number((st.gs as { currentBet?: number }).currentBet ?? 0) -
            Number((st.hero as { bet?: number }).bet ?? 0)
        ),
  } as unknown as FastHorseDecisionRequest['gameState'];
  const gs = {
    ...gs0,
    contestablePot: calculateContestablePot(
      (gs0 as unknown as { players: never }).players,
      st.hero.user_id,
      (gs0 as unknown as { toCall: number }).toCall
    ),
  } as unknown as FastHorseDecisionRequest['gameState'];
  return fastRequest(
    {
      ...tpl,
      fence: `${hand.tableId}:${hand.handNumber ?? 1}:${st.hero.seat}:1:1`,
      player: st.hero as unknown as FastHorseDecisionRequest['player'],
      gameState: gs,
      style: profile.style,
      mods: profile.mods,
      handJournalContext: captureHorseHandJournalContext(
        (gs as { actionHistory?: unknown[] }).actionHistory as never
      ),
    } as unknown as FastHorseDecisionRequest,
    requestId
  );
}
const production = HorseLogic.decide.bind(HorseLogic) as unknown as Decide;
/** The live rows with the aces-fold row removed (the option takes its release default: off). */
const withoutAf = (): OptionSwitchStates => {
  const s = { ...liveStates() } as Record<string, unknown>;
  delete s[AF];
  return s as OptionSwitchStates;
};

describe('the three real commit-zone aces folds (Horse-only PLO5 cash, production brain and stage table)', () => {
  it('each is a Horse-only fold the option eligibility check holds for, and only after the answer', () => {
    expect(FIX.hands).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      const req = acesRequest(i, i + 1);
      expect(
        optionShadowPersonPresence(req.gameState as never, req.player.user_id).personDealt
      ).toBe(false);
      expect(
        optionShadowStageEligibleOf(
          [AF],
          req.player,
          req.gameState,
          { action: 'fold' },
          OPTION_SHADOW_STAGE
        )
      ).toEqual([AF]);
      // a call there is the call rule's spot, not this option's
      expect(
        optionShadowStageEligibleOf(
          [AF],
          req.player,
          req.gameState,
          { action: 'call' },
          OPTION_SHADOW_STAGE
        )
      ).toEqual([]);
    }
  });

  it('with the Horse-only cap spent and work queued: admitted and counted changed (before the fix: skipped, never re-decided)', async () => {
    const states = liveStates();
    // two Horse-only staged decisions of the same option take the minute's Horse-only slots first
    const fillers = [1, 2].map((i) => fastRequest(plo4With('horses'), 100 + i));
    const aces = [0, 1, 2].map((i) => acesRequest(i, i + 1));
    for (const order of ['sequential', 'burst'] as const) {
      burst.on = order === 'burst';
      const r = await run([...fillers, ...aces], production, states);
      const changed = r.staged.filter((s) => s.receipt.option === AF && s.receipt.changed);
      expect(changed.map((s) => s.requestId).sort(), order).toEqual([1, 2, 3]);
      for (const s of changed) {
        expect(s.receipt.actual.action).toBe('fold');
        expect(['raise', 'all_in']).toContain(s.receipt.would?.action);
      }
      expect(count(r.features, `option_shadow_${AF}_eligible_seen`), order).toBe(3);
      expect(count(r.features, `option_shadow_${AF}_eligible_changed_seen`), order).toBe(3);
      expect(count(r.features, `option_shadow_${AF}_changed_seen`), order).toBeGreaterThanOrEqual(
        3
      );
      // the acted folds are those of no row
      const none = await run(
        [...fillers, ...aces],
        production,
        (() => {
          const s = { ...states } as Record<string, unknown>;
          delete s[AF];
          return s as OptionSwitchStates;
        })()
      );
      expect(r.fasts.slice(2).map((f) => f.decision.action)).toEqual(['fold', 'fold', 'fold']);
      // the production brain's think time follows the process clock, not the decision RNG: two runs with NO row
      // differ in it too (asserted below), so the flag-off comparison leaves it out
      const again = await run([...fillers, ...aces], production, withoutAf());
      const thinkFree = (f: FastHorseDecisionResult) =>
        comparable({ ...f, decision: { ...f.decision, thinkTime: 0 } });
      expect(r.fasts.map(thinkFree), order).toEqual(none.fasts.map(thinkFree));
      expect(again.fasts.map(thinkFree), order).toEqual(none.fasts.map(thinkFree));
    }
  }, 120_000);

  it('cost: the eligibility check against the decision itself on the real nodes (relative), and response times', async () => {
    const aces = [0, 1, 2].map((i) => acesRequest(i, i + 1));
    const states = liveStates();
    // The eligibility check over every staged option is the subject; the production decision on the
    // same nodes is the reference. Both run in this process in alternating rounds and only the
    // quotient is held (measureRelativeCost): a busy runner slows both sides alike, a real
    // regression in the check moves the quotient. No bound on milliseconds read from the clock.
    const CHECKS_PER_DECISION = 20;
    const cost = measureRelativeCost(
      () => {
        for (let k = 0; k < CHECKS_PER_DECISION; k++)
          for (const req of aces)
            optionShadowStageEligibleOf(
              Object.keys(OPTION_SHADOW_STAGE),
              req.player,
              req.gameState,
              { action: 'fold' },
              OPTION_SHADOW_STAGE
            );
      },
      () => {
        for (const req of aces)
          HorseLogic.decide(
            req.player as never,
            req.gameState as never,
            req.style as never,
            req.mods as never,
            {}
          );
      },
      { warmupRounds: 3, rounds: 15 }
    );
    const perCheckRatio = cost.ratio / CHECKS_PER_DECISION;
    console.log(
      `eligibility check over every staged option: ${((cost.subjectMs / (CHECKS_PER_DECISION * aces.length)) * 1000).toFixed(1)} us per decision; production decide on the same nodes ${(cost.referenceMs / aces.length).toFixed(2)} ms (ratio ${perCheckRatio.toFixed(4)}, fastest of ${cost.rounds} rounds)`
    );
    // the check is under 5% of the decision it follows (quotient of measureRelativeCost)
    expect(perCheckRatio).toBeLessThan(0.05);
    // response times with and without the eligible picks, work queued behind every decision
    burst.on = true;
    const plain: number[] = [];
    const elig: number[] = [];
    const withoutAf = (() => {
      const s = { ...states } as Record<string, unknown>;
      delete s[AF];
      return s as OptionSwitchStates;
    })();
    for (let k = 0; k < 10; k++) {
      plain.push(...(await run(aces, production, withoutAf)).responseMs);
      const e = await run(aces, production, states);
      elig.push(...e.responseMs);
      // THE LATENCY LAW: with work queued, no re-decision runs before the last answer; every one of them after it
      const lastAnswer = lastAnswerOf(e.events);
      expect(e.events.slice(0, lastAnswer).filter((x) => x === 'decide')).toHaveLength(aces.length);
      expect(e.events.slice(lastAnswer).filter((x) => x === 'decide')).toHaveLength(aces.length);
    }
    const pct = (xs: number[], q: number) =>
      [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))]!;
    const p50 = (xs: number[]) => pct(xs, 0.5);
    console.log(
      `request->response under backlog (n ${plain.length} each): no aces-fold row p50 ${p50(plain).toFixed(2)} p90 ${pct(plain, 0.9).toFixed(2)} ms; aces-fold in shadow (eligible, held) p50 ${p50(elig).toFixed(2)} p90 ${pct(elig, 0.9).toFixed(2)} ms`
    );
  }, 120_000);
});
