/**
 * A TRIAL APPLIES NOTHING WITHOUT A RUNNING TRIAL, AND ITS ARM IS THE HAND'S (2026-12-03, PLO-OWNER lead-14 worker
 * TRIAL; HorseOptionTrial.ts). Driven through the production HorseDecisionWorkerRuntime:
 *  - no holder, an empty answer, an expired / not yet started / stopped (absent) trial, two trials, a share over the
 *    cap, a stale or unreadable reading, a switch row that is not `off`, a Lightning decision: the FAST result as it
 *    travels is byte for byte that of a worker without the trial, the brain is called exactly as often, no receipt;
 *  - the production brain over every recorded FAST decision of the journal sample, with an empty trial answer:
 *    every acted decision, RNG position and effect is that of no trial;
 *  - OFF arm: the acted decision is that of no trial, the option's verdict is computed once more and only receipted;
 *  - ON arm: the verdict is screened BEFORE acting; a declared change is applied, an undeclared one trips the trial
 *    in this worker and the Horse acts as OFF;
 *  - every seat of one hand is in the same arm.
 */
import { afterEach, describe, expect, it } from 'vitest';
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
import {
  HorseDecisionWorkerRuntime,
  type HorseDecisionWorkerDependencies,
} from './workerRuntime.js';
import {
  OPTION_SWITCH_PLAIN_NAMES,
  OptionSwitchHolder,
  optionSwitchSourceFromStates,
  type OptionSwitchStates,
} from '../HorseOptionSwitch.js';
import {
  OPTION_SHADOW_STAGE,
  optionShadowStageGameCode,
  optionShadowStageGameOf,
} from '../HorseOptionShadowStage.js';
import {
  OptionTrialHolder,
  optionTrialArmOf,
  optionTrialDecisionOf,
  optionTrialHandKeyOf,
  optionTrialSideOf,
  parseOptionTrialConfig,
  optionTrialOptionAdmissible,
  type OptionTrialReading,
} from '../HorseOptionTrial.js';
import { currentReplaySolverStores } from './replay/references.js';
import { stableReceipt } from './replay/HorseDecisionReplay.js';
import { qualifiedReplayAdmissions } from './replay/qualifiedAuthority.js';
import {
  PHASE6C_FIXTURE_IDS as IDS,
  loadPhase6cFixtureRecords,
  phase6cFixtureBody,
  phase6cFixtureRecord,
} from './replay/fixtures/index.js';

const SEED = 20261203;
const DECISION_TIME_MS = Date.UTC(2099, 0, 1, 0, 0, 30);
const WALL = Date.parse('2026-12-04T00:00:00.000Z');
const TABLE = '7a1e0000-0000-4000-8000-00000000c0de';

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

/** A recorded NLH cash river decision, moved to a table hand with a readable fence (hand 1000001, its own seat). */
function tableRequest(hand = 1_000_001, seat?: number): FastHorseDecisionRequest {
  const snap = phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
    phase6cFixtureRecord(IDS.cashNlhRiver)
  ).snapshot;
  const s = structuredClone(snap) as FastHorseDecisionRequest;
  const mySeat = seat ?? s.player.seat;
  (s.player as { seat: number }).seat = mySeat;
  const request = {
    ...s,
    requestId: 1,
    fence: `${TABLE}:${hand}:${mySeat}:${s.generation}`,
    decisionTimeMs: DECISION_TIME_MS,
    gameState: {
      ...s.gameState,
      publicMemoryDomain: { version: 1, speed: 'table', ante: 0 },
    },
  } as unknown as FastHorseDecisionRequest;
  delete (request as { handJournalCoordinate?: unknown }).handJournalCoordinate;
  return { ...request, decisionKey: buildHorseDecisionKey(request) };
}

/** An option a trial may take, with no stage street gate on the river of NLH cash. */
const OPTION = OPTION_SWITCH_PLAIN_NAMES.find((n) => {
  if (!optionTrialOptionAdmissible(n)) return false;
  const e = Object.hasOwn(OPTION_SHADOW_STAGE, n) ? OPTION_SHADOW_STAGE[n] : undefined;
  return !e || (e.games.includes('nlh_cash') && (!e.streets || e.streets.includes('river')));
})!;

const trialEntry = (over: Record<string, unknown> = {}) => ({
  trial_id: '11111111-2222-4333-8444-555555555555',
  option: OPTION,
  game: 'nlh_cash',
  share_bp: 2000,
  starts_at: '2026-12-03T00:00:00.000Z',
  expires_at: '2026-12-10T00:00:00.000Z',
  declared_changes: ['call>fold'],
  ...over,
});
const config = (...trials: unknown[]) => ({ version: 1, trials });

/** A trial id whose arm for `hand` is `arm` (share 2000). */
function trialIdFor(arm: 'on' | 'off', hand = 1_000_001): string {
  for (let i = 0; i < 10_000; i++) {
    const id = `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`;
    if (optionTrialArmOf(id, `${TABLE}:${hand}`, 2000) === arm) return id;
  }
  throw new Error('no id');
}

type Opts = Record<string, unknown>;
type Decide = (p: unknown, g: unknown, s: unknown, m: unknown, o?: Opts) => HorseDecision;
interface Run {
  fasts: FastHorseDecisionResult[];
  calls: Opts[];
  features: string[];
}

async function run(
  requests: FastHorseDecisionRequest[],
  decide: Decide,
  states: OptionSwitchStates | null,
  trial: (() => OptionTrialReading) | 'none' | 'throws'
): Promise<Run> {
  HorseMind.reset();
  restoreFastRandom(SEED);
  const calls: Opts[] = [];
  const features: string[] = [];
  const messages: HorseDecisionWorkerResponse[] = [];
  const note = (k: string) => {
    features.push(k);
  };
  const deps: HorseDecisionWorkerDependencies = {
    ...qualifiedReplayAdmissions,
    journalEnabled: () => false,
    async startServices() {
      prepareTournamentFutureHandFacts();
      return readiness();
    },
    async stopServices() {},
    decide: ((...args: Parameters<Decide>) => {
      calls.push({ ...(args[4] ?? {}) });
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
    noteFeature: note,
    now: () => 1_000,
    optionSwitch: new OptionSwitchHolder(optionSwitchSourceFromStates(states), () => {}),
    ...(trial === 'none'
      ? {}
      : {
          optionTrial: new OptionTrialHolder(
            trial === 'throws'
              ? () => {
                  throw new Error('option_trial_unreadable');
                }
              : trial,
            note,
            () => WALL
          ),
        }),
  };
  enableBrainTelemetry();
  drainFires();
  const runtime = new HorseDecisionWorkerRuntime((m) => messages.push(m), deps);
  await runtime.start();
  for (const request of requests) {
    runtime.receive(request);
    await runtime.drain();
  }
  const fasts = messages.filter((m): m is FastHorseDecisionResult => m.type === 'FAST_RESULT');
  if (fasts.length !== requests.length) throw new Error(`expected ${requests.length} FAST results`);
  drainFires();
  return { fasts, calls, features };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** A FAST result as it travels (timings dropped), the trial receipt INCLUDED: absent must stay absent. */
const comparable = (fast: FastHorseDecisionResult) =>
  JSON.stringify({
    decision: stableReceipt(fast.decision),
    rngBefore: fast.rngBefore,
    rngAfter: fast.rngAfter,
    effects: fast.effects,
    governorScale: fast.governorScale,
    planIssueDisposition: fast.planIssueDisposition,
    trialReceipt: (fast as { trialReceipt?: unknown }).trialReceipt ?? null,
    keys: Object.keys(fast).sort(),
  }).replace(UUID, '<epoch>');

const CALL: HorseDecision = { action: 'call', amount: 40, thinkTime: 0 };
const FOLD: HorseDecision = { action: 'fold', thinkTime: 0 };
const RAISE: HorseDecision = { action: 'raise', amount: 120, thinkTime: 0 };
/** Answers `acted` unless the options carry the trial option true. */
const scripted =
  (acted: HorseDecision, flipped: HorseDecision): Decide =>
  (_p, _g, _s, _m, o = {}) => {
    fastRandom();
    fastRandom();
    return { ...(o[OPTION] === true ? flipped : acted) };
  };
const present = (raw: unknown) => () => ({ kind: 'present' as const, raw, receivedAtMs: 0 });
const OFF_ROW: OptionSwitchStates = Object.freeze({ [OPTION]: 'off' });

afterEach(() => {
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('the fixture is a decision a trial can reach', () => {
  it('NLH cash, a table hand, a readable hand key, an admissible option', () => {
    const r = tableRequest();
    expect(OPTION).toBeTruthy();
    expect(optionShadowStageGameCode(optionShadowStageGameOf(r.player, r.gameState)!)).toBe(
      'nlh_cash'
    );
    expect(optionTrialHandKeyOf(r)).toBe(`${TABLE}:1000001`);
  });
});

describe('a trial that is absent, stopped, expired or out of bounds applies nothing', () => {
  const brain = scripted(CALL, FOLD);
  const cases: Array<[string, (() => OptionTrialReading) | 'none' | 'throws', OptionSwitchStates]> =
    [
      ['an empty answer (no trial row, or a stopped one)', present(config()), OFF_ROW],
      ['nothing delivered', () => ({ kind: 'absent' }), OFF_ROW],
      ['an unreadable delivery', 'throws', OFF_ROW],
      [
        'an expired trial',
        present(
          config(trialEntry({ trial_id: trialIdFor('on'), expires_at: '2026-12-03T23:59:59.000Z' }))
        ),
        OFF_ROW,
      ],
      [
        'a trial not yet started',
        present(
          config(trialEntry({ trial_id: trialIdFor('on'), starts_at: '2026-12-04T00:00:01.000Z' }))
        ),
        OFF_ROW,
      ],
      [
        'two trials',
        present(
          config(
            trialEntry({ trial_id: trialIdFor('on') }),
            trialEntry({ trial_id: trialIdFor('on') })
          )
        ),
        OFF_ROW,
      ],
      [
        'a share over the cap',
        present(config(trialEntry({ trial_id: trialIdFor('on'), share_bp: 2001 }))),
        OFF_ROW,
      ],
      [
        'a horizon over 21 days',
        present(
          config(trialEntry({ trial_id: trialIdFor('on'), expires_at: '2026-12-24T00:00:01.000Z' }))
        ),
        OFF_ROW,
      ],
      [
        'a stale delivery',
        () => ({
          kind: 'present',
          raw: config(trialEntry({ trial_id: trialIdFor('on') })),
          receivedAtMs: -1e9,
        }),
        OFF_ROW,
      ],
      [
        'a switch row that is not off',
        present(config(trialEntry({ trial_id: trialIdFor('on') }))),
        { [OPTION]: 'on' },
      ],
      ['no switch row', present(config(trialEntry({ trial_id: trialIdFor('on') }))), {}],
      [
        'another game',
        present(config(trialEntry({ trial_id: trialIdFor('on'), game: 'plo5' }))),
        OFF_ROW,
      ],
    ];
  for (const [name, trial, states] of cases)
    it(`${name}: the FAST result is that of no trial, the brain is called as often, no receipt`, async () => {
      const base = await run([tableRequest()], brain, states, 'none');
      const got = await run([tableRequest()], brain, states, trial);
      expect(got.fasts.map(comparable)).toEqual(base.fasts.map(comparable));
      expect(got.calls.length).toBe(base.calls.length);
      expect((got.fasts[0] as { trialReceipt?: unknown }).trialReceipt).toBeUndefined();
      expect(
        got.features.filter((k) => /^option_trial_.*_(on|off)_(changed|same|unread)_seen$/.test(k))
      ).toEqual([]);
    });

  it('a Lightning decision (or one with no venue) is never in a trial', () => {
    const trial = parseOptionTrialConfig(
      config(trialEntry({ trial_id: trialIdFor('on') })),
      WALL
    ).trial;
    expect(trial).not.toBeNull();
    const r = tableRequest();
    expect(optionTrialDecisionOf(trial, OFF_ROW, r)?.arm).toBe('on');
    for (const domain of [{ version: 1, speed: 'lightning', ante: 0 }, null, undefined]) {
      const l = structuredClone(r);
      (l.gameState as { publicMemoryDomain?: unknown }).publicMemoryDomain = domain;
      expect(optionTrialDecisionOf(trial, OFF_ROW, l)).toBeNull();
    }
    expect(optionTrialDecisionOf(trial, OFF_ROW, { ...r, fence: `${r.fence}:early` })).toBeNull();
  });
});

describe('the production brain over every recorded FAST decision: an empty trial answer changes nothing', () => {
  const recorded = loadPhase6cFixtureRecords()
    .filter((r) => r.kind === 'decision')
    .map((r) => phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(r).snapshot)
    .filter((s) => s?.type === 'DECIDE_FAST')
    .map((s, i) => {
      const q = {
        ...s,
        requestId: i + 1,
        decisionTimeMs: DECISION_TIME_MS,
      } as unknown as FastHorseDecisionRequest;
      return { ...q, decisionKey: buildHorseDecisionKey(q) };
    });
  it('the journal sample carries recorded FAST decisions', () =>
    expect(recorded.length).toBeGreaterThan(5));
  it('every acted decision, RNG position and effect is that of a worker without the trial', async () => {
    const decide = HorseLogic.decide.bind(HorseLogic) as unknown as Decide;
    const base = await run(recorded, decide, null, 'none');
    const got = await run(recorded, decide, null, present(config()));
    expect(got.fasts.map(comparable)).toEqual(base.fasts.map(comparable));
    expect(got.calls.length).toBe(base.calls.length);
  }, 120_000);
});

describe('a running trial: OFF arm receipts, ON arm screens before it applies', () => {
  it('OFF arm: the acted decision is that of no trial; the verdict is computed once more and receipted', async () => {
    const id = trialIdFor('off');
    const base = await run([tableRequest()], scripted(CALL, FOLD), OFF_ROW, 'none');
    const got = await run(
      [tableRequest()],
      scripted(CALL, FOLD),
      OFF_ROW,
      present(config(trialEntry({ trial_id: id })))
    );
    const { trialReceipt, ...rest } = got.fasts[0] as FastHorseDecisionResult & {
      trialReceipt?: unknown;
    };
    expect(stableReceipt(rest.decision)).toEqual(stableReceipt(base.fasts[0]!.decision));
    expect(rest.rngAfter).toBe(base.fasts[0]!.rngAfter);
    expect(got.calls.length).toBe(base.calls.length + 1);
    expect(got.calls.at(-1)![OPTION]).toBe(true);
    expect(trialReceipt).toEqual({
      trialId: id,
      option: OPTION,
      arm: 'off',
      before: 'call',
      after: 'fold',
      sizeChanged: false,
      applied: false,
      unread: false,
    });
  });

  it('ON arm, a declared change: screened first, then applied', async () => {
    const id = trialIdFor('on');
    const got = await run(
      [tableRequest()],
      scripted(CALL, FOLD),
      OFF_ROW,
      present(config(trialEntry({ trial_id: id })))
    );
    const fast = got.fasts[0] as FastHorseDecisionResult & { trialReceipt?: unknown };
    expect(fast.decision.action).toBe('fold');
    expect(fast.trialReceipt).toMatchObject({
      arm: 'on',
      before: 'call',
      after: 'fold',
      applied: true,
    });
    // two verdicts before the acted decision, which runs with the option on
    expect(got.calls.slice(0, 2).map((o) => o[OPTION])).toEqual([false, true]);
    expect(got.calls[2]![OPTION]).toBe(true);
  });

  it('ON arm, an undeclared change: the trial trips in this worker and the Horse acts as OFF', async () => {
    const id = trialIdFor('on');
    const base = await run([tableRequest()], scripted(CALL, RAISE), OFF_ROW, 'none');
    const got = await run(
      [tableRequest(), tableRequest()],
      scripted(CALL, RAISE),
      OFF_ROW,
      present(config(trialEntry({ trial_id: id })))
    );
    expect(stableReceipt(got.fasts[0]!.decision)).toEqual(stableReceipt(base.fasts[0]!.decision));
    expect((got.fasts[0] as { trialReceipt?: { applied: boolean } }).trialReceipt?.applied).toBe(
      false
    );
    expect(got.features).toContain(`option_trial_${OPTION}_tripped_undeclared_seen`);
    // tripped: the next decision is outside the trial altogether
    expect((got.fasts[1] as { trialReceipt?: unknown }).trialReceipt).toBeUndefined();
  });

  it('ON arm, a declared change that stacks off is refused unless stackoff is declared', async () => {
    const id = trialIdFor('on');
    const r = tableRequest();
    const huge: HorseDecision = { action: 'raise', amount: Number(r.player.stack), thinkTime: 0 };
    const got = await run(
      [r],
      scripted(CALL, huge),
      OFF_ROW,
      present(config(trialEntry({ trial_id: id, declared_changes: ['call>raise'] })))
    );
    expect(got.fasts[0]!.decision.action).toBe('call');
    expect(got.features).toContain(`option_trial_${OPTION}_tripped_stackoff_seen`);
  });

  it('every seat of one hand is in the same arm (the arm never reads the seat)', () => {
    const seats = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((seat) =>
      optionTrialHandKeyOf(tableRequest(1_000_777, seat))
    );
    expect(new Set(seats)).toEqual(new Set([`${TABLE}:1000777`]));
  });

  it('ON arm, a side-scoped declaration permits the matching side and trips on the opposite side', async () => {
    const id = trialIdFor('on');
    const r = tableRequest();
    const actualSide = optionTrialSideOf(r.player, r.gameState);
    expect(actualSide === 'ip' || actualSide === 'oop').toBe(true);
    const otherSide = actualSide === 'ip' ? 'oop' : 'ip';
    // Matching side passes and applies
    const ok = await run(
      [r],
      scripted(CALL, FOLD),
      OFF_ROW,
      present(config(trialEntry({ trial_id: id, declared_changes: [`${actualSide}:call>fold`] })))
    );
    expect(ok.fasts[0]!.decision.action).toBe('fold');
    expect((ok.fasts[0] as { trialReceipt?: { applied: boolean } }).trialReceipt?.applied).toBe(
      true
    );
    // Opposite side trips undeclared and acts as OFF
    const bad = await run(
      [r],
      scripted(CALL, FOLD),
      OFF_ROW,
      present(config(trialEntry({ trial_id: id, declared_changes: [`${otherSide}:call>fold`] })))
    );
    expect(bad.fasts[0]!.decision.action).toBe('call');
    expect((bad.fasts[0] as { trialReceipt?: { applied: boolean } }).trialReceipt?.applied).toBe(
      false
    );
    expect(bad.features).toContain(`option_trial_${OPTION}_tripped_undeclared_seen`);
  });
});
