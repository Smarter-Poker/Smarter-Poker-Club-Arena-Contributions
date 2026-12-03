/**
 * THE OWN-RECORD LONG LAYER THROUGH THE WORKER (2026-12-01, PLO-OWNER lead-12 lane INFRA; HorseOwnRecordLongWindow.ts).
 * Through the production HorseDecisionWorkerRuntime with the durable store stubbed:
 *  - at the default window (no runtime setting) the worker writes nothing and loads nothing;
 *  - a decision whose runtime settings name a long window starts ONE load after its answer: the stored hands of
 *    (now - window, boot cutoff] are read in pages, applied on the lane, committed; the layer states that window;
 *  - from then, a hand this worker owns with a person dealt in is written (its learners' increments), a hand with no
 *    person or a hand another shard owns is not;
 *  - the acted decisions are those of a worker with no window (the layer is read only with the option on).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseLogic } from '../HorseLogic.js';
import { HorseMind } from '../HorseMind.js';
import { equityGovernor } from '../EquityLoadGovernor.js';
import { restoreFastRandom, saveFastRandom } from '../HorseEval.js';
import { enableBrainTelemetry } from '../BrainTelemetry.js';
import { liveHorsePhase8Safety } from '../HorsePhase8Safety.js';
import { prepareTournamentFutureHandFacts } from '../HorseTournamentFutureHand.js';
import { solverPolicyArtifactStatus } from '../../gto/SolverPolicyArtifactLoader.js';
import type {
  FastHorseDecisionRequest,
  FastHorseDecisionResult,
  HorseDecisionWorkerResponse,
  ObserveCompletedHandRequest,
} from './protocol.js';
import { buildHorseDecisionKey } from './protocol.js';
import {
  HorseDecisionWorkerRuntime,
  learnCompletedHandInPersistedMemory,
  type HorseDecisionWorkerDependencies,
} from './workerRuntime.js';
import { currentReplaySolverStores } from './replay/references.js';
import { qualifiedReplayAdmissions } from './replay/qualifiedAuthority.js';
import {
  PHASE6C_FIXTURE_IDS as IDS,
  phase6cFixtureBody,
  phase6cFixtureRecord,
} from './replay/fixtures/index.js';
import {
  omahaBetReadIncrementsOf,
  omahaBetReadLongWindow,
  omahaBetReadReset,
} from '../HorseOmahaBetRead.js';
import { holdemBetReadReset } from '../HorseHoldemBetRead.js';
import { ownRecordRowOf, type OwnRecordRow } from '../HorseOwnRecordLongWindow.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1, 12);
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
function plo4Request(opts?: Record<string, unknown>, requestId = 1): FastHorseDecisionRequest {
  const base = phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
    phase6cFixtureRecord(IDS.cashPlo4Preflop)
  ).snapshot;
  const request = {
    ...base,
    requestId,
    decisionTimeMs: DECISION_TIME_MS,
    ...(opts ? { opts: { ...(base.opts ?? {}), ...opts } } : {}),
  } as unknown as FastHorseDecisionRequest;
  return { ...request, decisionKey: buildHorseDecisionKey(request) };
}
const VILLAIN = '30000000-0000-4000-8000-0000000000aa';
const HERO = '30000000-0000-4000-8000-0000000000bb';
/** A completed PLO4 cash hand: the villain bets the flop, the hero folds (a first bet the learner keeps). */
function acceptedHand(n: number, person: boolean): ObserveCompletedHandRequest {
  return {
    type: 'OBSERVE_COMPLETED_HAND',
    requestId: 100 + n,
    generation: 500 + n,
    fence: `t-${n}:${500 + n}:lease:observe`,
    handKey: `t-${n}:${500 + n}`,
    committedHandId: `40000000-0000-4000-8000-0000000000${String(10 + n).padStart(2, '0')}`,
    actions: [
      {
        userId: VILLAIN,
        seat: 1,
        action: 'raise',
        origin: 'player',
        amount: 6,
        stage: 'preflop',
        timestamp: 1,
      },
      {
        userId: HERO,
        seat: 2,
        action: 'call',
        origin: 'horse_policy',
        amount: 4,
        stage: 'preflop',
        timestamp: 2,
      },
      {
        userId: HERO,
        seat: 2,
        action: 'check',
        origin: 'horse_policy',
        amount: 0,
        stage: 'flop',
        timestamp: 3,
      },
      {
        userId: VILLAIN,
        seat: 1,
        action: 'bet',
        origin: 'player',
        amount: 8,
        stage: 'flop',
        timestamp: 4,
      },
      {
        userId: HERO,
        seat: 2,
        action: 'fold',
        origin: 'horse_policy',
        amount: 0,
        stage: 'flop',
        timestamp: 5,
      },
    ],
    bigBlind: 2,
    styleMemoryMode: 'cash',
    styleHasHuman: person,
    riverCallContext: { variant: 'plo4', boardCount: 1 },
    betReadBoard: ['Kh', 'Qs', '8d'],
    betReadShown: {},
    showdown: null,
  } as never;
}

interface Run {
  messages: HorseDecisionWorkerResponse[];
  features: string[];
  appended: OwnRecordRow[];
  reads: Array<[number, number]>;
}
async function run(
  steps: Array<FastHorseDecisionRequest | ObserveCompletedHandRequest>,
  stored: OwnRecordRow[] | null,
  owns: (r: ObserveCompletedHandRequest) => boolean = () => true
): Promise<Run> {
  HorseMind.reset();
  omahaBetReadReset();
  holdemBetReadReset();
  restoreFastRandom(20261201);
  const out: Run = { messages: [], features: [], appended: [], reads: [] };
  const deps: HorseDecisionWorkerDependencies = {
    ...qualifiedReplayAdmissions,
    journalEnabled: () => false,
    async startServices() {
      prepareTournamentFutureHandFacts();
      return readiness();
    },
    async stopServices() {},
    decide: HorseLogic.decide.bind(HorseLogic),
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
    learnPersistedMemory: learnCompletedHandInPersistedMemory,
    ownsCompletedHand: owns,
    noteDecision: () => {},
    noteFeature: (k: string) => out.features.push(k),
    now: () => performance.now(),
    wallClockMs: () => NOW,
    ownRecordThroughMs: () => NOW - 3 * DAY,
    readOwnRecordPage: async (from, through) => {
      out.reads.push([from, through]);
      return stored === null ? null : stored.filter((r) => r.at_ms > from && r.at_ms <= through);
    },
    appendOwnRecordRows: async (rows) => {
      out.appended.push(...rows);
      return rows.length;
    },
  };
  enableBrainTelemetry();
  const runtime = new HorseDecisionWorkerRuntime((m) => out.messages.push(m), deps);
  await runtime.start();
  for (const s of steps) {
    runtime.receive(s as never);
    await runtime.drain();
    // the load and the writer finish off the decision path: let their promises and lane steps settle
    for (let k = 0; k < 5; k++) {
      await new Promise((r) => setTimeout(r, 5));
      await runtime.drain();
    }
  }
  return out;
}
const fasts = (r: Run) =>
  r.messages
    .filter((m): m is FastHorseDecisionResult => m.type === 'FAST_RESULT')
    .map((m) => m.decision.action);
/** Stored hands of the villain, `age` days old. */
const stored = (n: number, ageDays: number): OwnRecordRow[] =>
  Array.from({ length: n }, (_, i) => {
    const h = acceptedHand(50 + i, true);
    const incs = omahaBetReadIncrementsOf({
      handKey: `old-${ageDays}-${i}`,
      variant: 'plo4',
      mode: 'cash',
      actions: (h as unknown as { actions: never }).actions,
      board: null,
      shown: new Map(),
      showdown: null,
    });
    return ownRecordRowOf(`old-${ageDays}-${i}`, 'plo4', NOW - ageDays * DAY, null, incs)!;
  });

afterEach(() => {
  omahaBetReadReset();
  holdemBetReadReset();
});

describe('the own-record long layer through the worker', () => {
  it('at the default window: nothing is written and nothing is loaded', async () => {
    const r = await run([plo4Request(), acceptedHand(1, true)], stored(5, 10));
    expect(r.reads).toEqual([]);
    expect(r.appended).toEqual([]);
    expect(omahaBetReadLongWindow()).toBeNull();
    expect(r.features.filter((k) => k.startsWith('own_record_'))).toEqual([]);
  });

  it('a named window starts one load of (now - window, boot cutoff]; the layer states it; later hands are written', async () => {
    const rows = [...stored(4, 10), ...stored(2, 45), ...stored(1, 1)];
    const r = await run(
      [
        plo4Request({ opponentRecordWindowDays: 30 }),
        plo4Request({ opponentRecordWindowDays: 30 }, 2),
        acceptedHand(1, true),
        acceptedHand(2, false),
      ],
      rows
    );
    expect(r.reads).toEqual([[NOW - 30 * DAY, NOW - 3 * DAY]]);
    const w = omahaBetReadLongWindow();
    expect(w).toMatchObject({ longDays: 30, halfLifeDays: 30, throughMs: NOW - 3 * DAY, hands: 4 });
    expect(r.features).toContain('own_record_long_layer_loaded_seen');
    // the person hand is written (its learner's increments), the Horse-only one is not
    expect(r.appended.map((x) => x.hand_key)).toEqual(['t-1:501']);
    expect(r.appended[0]!.family).toBe('plo4');
    expect(r.features).toContain('own_record_write_batch_seen');
    // the acted decisions are those of a worker with no window (the option is off)
    const plain = await run([plo4Request(), plo4Request(undefined, 2)], []);
    expect(fasts(r)).toEqual(fasts(plain));
  });

  it('a hand another shard owns is not written by this worker', async () => {
    const r = await run(
      [plo4Request({ opponentRecordWindowDays: 30 }), acceptedHand(1, true)],
      [],
      () => false
    );
    expect(r.appended).toEqual([]);
  });

  it('a failed read leaves no layer (the records read as before) and is counted', async () => {
    const r = await run([plo4Request({ opponentRecordWindowDays: 30 })], null);
    expect(r.reads).toHaveLength(1);
    expect(omahaBetReadLongWindow()).toBeNull();
    expect(r.features).toContain('own_record_long_layer_failed_seen');
    expect(r.features).not.toContain('own_record_long_layer_loaded_seen');
  });
});
