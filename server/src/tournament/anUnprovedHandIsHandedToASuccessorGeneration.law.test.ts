/**
 * LAW: AN UNPROVED HAND IS HANDED TO A SUCCESSOR GENERATION (2026-10-06).
 *
 * Production, 2026-10-06 06:10-07:55 UTC: a database stall exhausted the
 * settlement replay on 78 tables of two events ("authoritative hand commit
 * was not proved"). Every hand was retained and replayable. The manager's
 * recovery stopped each engine, was refused replacement because the stopped
 * engine still held its `attempted` permit, and rescheduled itself - 1,878
 * times in three minutes when it was measured - because the only door that
 * settles a retained hand refuses the generation that retained it. Nothing
 * moved until the process was replaced.
 *
 * The manager now hands the event to a successor generation itself, once
 * every other table has finished the hand in front of its players.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { TournamentManagerBase } from './TournamentManagerBase.js';
import type { GameServer } from '../GameServer.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import {
  everyOtherTableIsAtAHandBoundary,
  unprovedHandNeedsSuccessorGeneration,
  unretainedOriginalStopNeedsSuccessorGeneration,
} from './unprovedHandSuccessor.js';
import { surrenderProcessOwnershipOfStrandedTeardown } from '../engine/strandedTeardownOwnership.js';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/financialAlerts.js', () => ({ raiseFinancialAlert: vi.fn() }));

const EVENT = 'aaaaaaaa-0000-4000-8000-000000000001';
const LEASE = 'bbbbbbbb-0000-4000-8000-000000000001';

class Harness extends TournamentManagerBase {
  protected override async resolveTournamentSeatMoveQuarantine(): Promise<boolean> {
    return false;
  }
  protected override startEliminationChecker(): void {}
  protected override async recalculateEliminatedPrizes(): Promise<boolean> {
    return true;
  }
}

function deadOriginal(phase: string, generation = LEASE) {
  return {
    stop: vi.fn().mockRejectedValue(new Error('authoritative hand commit was not proved')),
    hasReleasedProcessOwnership: () => true,
    isRunning: () => false,
    isBetweenHands: () => true,
    getF06RetainedPermit: () => ({ phase, binding: { lease_generation: generation } }),
  } as unknown as ServerTableEngine;
}

function liveTable(betweenHands: { value: boolean }) {
  return {
    isRunning: () => true,
    isBetweenHands: () => betweenHands.value,
    pauseAfterHand: vi.fn(),
  } as unknown as ServerTableEngine & { pauseAfterHand: ReturnType<typeof vi.fn> };
}

function world() {
  const handTournamentToSuccessorGeneration = vi.fn();
  const manager = new Harness(
    EVENT,
    { handTournamentToSuccessorGeneration } as unknown as GameServer,
    LEASE,
    performance.now() + 60_000
  ) as any;
  manager.running = true;
  manager.lifecycleIsCurrent = () => true;
  manager.requestEliminationSweep = vi.fn(() => true);
  manager.scheduleManagedTableEngineRecovery = vi.fn();
  return { manager, handTournamentToSuccessorGeneration };
}

afterEach(() => vi.restoreAllMocks());

describe('an unproved hand is handed to a successor generation', () => {
  it('hands the event over when no other table has cards in the air', async () => {
    const { manager, handTournamentToSuccessorGeneration } = world();
    const dead = deadOriginal('attempted');
    manager.tableEngines.set('dead', dead);
    await manager.performManagedTableEngineRecovery('dead', dead, {}, 'unreachable', false);
    expect(handTournamentToSuccessorGeneration).toHaveBeenCalledWith(EVENT, manager);
    expect(manager.scheduleManagedTableEngineRecovery).not.toHaveBeenCalled();
  });

  it('lets a table with cards in the air finish its hand first, and deal no other', async () => {
    const { manager, handTournamentToSuccessorGeneration } = world();
    const dead = deadOriginal('attempted');
    const between = { value: false };
    const live = liveTable(between);
    manager.tableEngines.set('dead', dead);
    manager.tableEngines.set('live', live);

    await manager.performManagedTableEngineRecovery('dead', dead, {}, 'unreachable', false);
    expect(live.pauseAfterHand).toHaveBeenCalledWith(undefined, {
      beforeNextHand: true,
      untilResumed: true,
    });
    expect(handTournamentToSuccessorGeneration).not.toHaveBeenCalled();
    expect(manager.scheduleManagedTableEngineRecovery).not.toHaveBeenCalled();

    between.value = true;
    manager.completeSuccessorDrain();
    expect(handTournamentToSuccessorGeneration).toHaveBeenCalledTimes(1);
    expect(manager.scheduleManagedTableEngineRecovery).not.toHaveBeenCalled();
  });

  it('completes an already-requested successor drain when the last blocking table is stopped by recovery', async () => {
    const { manager, handTournamentToSuccessorGeneration } = world();
    const firstDead = deadOriginal('attempted');
    let secondRunning = true;
    const secondTable = {
      stop: vi.fn(async () => {
        secondRunning = false;
      }),
      hasReleasedProcessOwnership: () => true,
      isRunning: () => secondRunning,
      isBetweenHands: () => false,
      pauseAfterHand: vi.fn(),
      getF06RetainedPermit: () => null,
    } as unknown as ServerTableEngine;
    manager.tableEngines.set('dead1', firstDead);
    manager.tableEngines.set('table2', secondTable);

    await manager.performManagedTableEngineRecovery('dead1', firstDead, {}, 'unreachable', false);
    expect(manager.successorDrainRequested).toBe(true);
    expect(handTournamentToSuccessorGeneration).not.toHaveBeenCalled();

    await manager.performManagedTableEngineRecovery(
      'table2',
      secondTable,
      {},
      'tournament_table_zombie',
      false
    );
    expect(handTournamentToSuccessorGeneration).toHaveBeenCalledTimes(1);
    expect(manager.scheduleManagedTableEngineRecovery).not.toHaveBeenCalled();
  });

  it('does not reschedule 15s recovery loops when a second table hits an unproved attempted permit while successor drain is already requested', async () => {
    const { manager, handTournamentToSuccessorGeneration } = world();
    const firstDead = deadOriginal('attempted');
    const secondDead = deadOriginal('attempted');
    const between = { value: false };
    const live = liveTable(between);
    manager.tableEngines.set('dead1', firstDead);
    manager.tableEngines.set('dead2', secondDead);
    manager.tableEngines.set('live', live);

    await manager.performManagedTableEngineRecovery('dead1', firstDead, {}, 'unreachable', false);
    expect(manager.successorDrainRequested).toBe(true);
    expect(manager.scheduleManagedTableEngineRecovery).not.toHaveBeenCalled();

    await manager.performManagedTableEngineRecovery('dead2', secondDead, {}, 'unreachable', false);
    expect(manager.scheduleManagedTableEngineRecovery).not.toHaveBeenCalled();
    expect(handTournamentToSuccessorGeneration).not.toHaveBeenCalled();
  });

  it('keeps the ordinary causal retry for every permit this generation can still resolve', async () => {
    for (const phase of ['unknown', 'reserved', 'terminated']) {
      const { manager, handTournamentToSuccessorGeneration } = world();
      const dead = deadOriginal(phase);
      manager.tableEngines.set('dead', dead);
      await manager.performManagedTableEngineRecovery('dead', dead, {}, 'unreachable', false);
      expect(handTournamentToSuccessorGeneration).not.toHaveBeenCalled();
      expect(manager.scheduleManagedTableEngineRecovery).toHaveBeenCalledTimes(1);
    }
  });

  it('judges the permit by phase, generation and released ownership', () => {
    const permit = { phase: 'attempted', binding: { lease_generation: LEASE } };
    const yes = {
      permit,
      managerLeaseGeneration: LEASE,
      engineReleasedProcessOwnership: true,
    };
    expect(unprovedHandNeedsSuccessorGeneration(yes)).toBe(true);
    expect(unprovedHandNeedsSuccessorGeneration({ ...yes, permit: null })).toBe(false);
    expect(
      unprovedHandNeedsSuccessorGeneration({ ...yes, engineReleasedProcessOwnership: false })
    ).toBe(false);
    expect(
      unprovedHandNeedsSuccessorGeneration({ ...yes, managerLeaseGeneration: 'another' })
    ).toBe(false);
    const stopped = { isRunning: () => false, isBetweenHands: () => false };
    const dealing = { isRunning: () => true, isBetweenHands: () => false };
    expect(everyOtherTableIsAtAHandBoundary([stopped, dealing], dealing)).toBe(true);
    expect(everyOtherTableIsAtAHandBoundary([stopped, dealing], stopped)).toBe(false);
  });

  it('the owner stops the exact manager and releases its lease, never a bare stop', () => {
    const src = readFileSync(new URL('../GameServer.ts', import.meta.url), 'utf8');
    const at = src.indexOf('handTournamentToSuccessorGeneration(tournamentId: string');
    const body = src.slice(at, src.indexOf('\n  }\n', at));
    expect(at).toBeGreaterThan(-1);
    expect(body).toContain('exact !== manager');
    expect(body).toContain('this.stopTournamentManagerIfOwned(');
    expect(body).toContain('this.tournamentManagerQuarantine?.heldBy(tournamentId) === exact');
  });
});

/**
 * AN UNRETAINED ORIGINAL STOP IS ALSO HANDED TO A SUCCESSOR GENERATION AT ONCE
 * (2026-12-02, incident 153d749a). Table 6d0887b5 in tournament ebce6aa9 died
 * with hand_continuation_unproven; performStop() rejected with "retains
 * unproven original hand custody" BEFORE releasing its process slot, memoizing
 * that rejection. performManagedTableEngineRecovery threw on
 * !hasReleasedProcessOwnership() and retried the same rejected promise 22 times
 * over 304s until STUCK_TOURNAMENT_TABLE_MS (300s) escalated, guaranteeing
 * PokerTablesFrozen paged at 300s.
 */
describe('an unretained original stop is handed to a successor generation immediately', () => {
  function unretainedDeadOriginal(
    overrides: Partial<{
      phase: string;
      generation: string;
      retainsUnproven: boolean;
      moveBoundary: boolean;
      settlementInFlight: boolean;
    }> = {}
  ) {
    const err = new AggregateError(
      [new Error('Stopped Original Hand Custody Is Unproven')],
      'Table engine dead retains unproven original hand custody'
    );
    return {
      stop: vi.fn().mockRejectedValue(err),
      hasReleasedProcessOwnership: () => false,
      retainsUnprovenOriginalHandCustodyAfterStop: () => overrides.retainsUnproven ?? true,
      hasClaimedTournamentMoveBoundary: () => overrides.moveBoundary ?? false,
      hasSettlementInFlight: () => overrides.settlementInFlight ?? false,
      isRunning: () => false,
      isBetweenHands: () => true,
      getF06RetainedPermit: () => ({
        phase: overrides.phase ?? 'attempted',
        binding: { lease_generation: overrides.generation ?? LEASE },
      }),
    } as unknown as ServerTableEngine;
  }

  it('requests successor drain immediately instead of retrying the memoized stop rejection for 5 minutes', async () => {
    const { manager, handTournamentToSuccessorGeneration } = world();
    const dead = unretainedDeadOriginal();
    const between = { value: false };
    const live = liveTable(between);
    manager.tableEngines.set('dead', dead);
    manager.tableEngines.set('live', live);

    await expect(
      manager.performManagedTableEngineRecovery(
        'dead',
        dead,
        {},
        'hand_continuation_unproven',
        false
      )
    ).resolves.toBeUndefined();
    expect(live.pauseAfterHand).toHaveBeenCalledWith(undefined, {
      beforeNextHand: true,
      untilResumed: true,
    });
    expect(manager.successorDrainRequested).toBe(true);
    expect(manager.scheduleManagedTableEngineRecovery).not.toHaveBeenCalled();
    expect(handTournamentToSuccessorGeneration).not.toHaveBeenCalled();

    between.value = true;
    manager.completeSuccessorDrain();
    expect(handTournamentToSuccessorGeneration).toHaveBeenCalledWith(EVENT, manager);
  });

  it('completes the successor drain when a second table hits an unretained original as the last live table', async () => {
    const { manager, handTournamentToSuccessorGeneration } = world();
    const dead1 = unretainedDeadOriginal();
    const dead2 = unretainedDeadOriginal();
    manager.tableEngines.set('dead1', dead1);
    manager.tableEngines.set('dead2', dead2);

    await manager.performManagedTableEngineRecovery(
      'dead1',
      dead1,
      {},
      'hand_continuation_unproven',
      false
    );
    // dead2 is already not running, so drain completes on the first call.
    expect(handTournamentToSuccessorGeneration).toHaveBeenCalledTimes(1);
    expect(manager.scheduleManagedTableEngineRecovery).not.toHaveBeenCalled();
  });

  it('keeps throwing when a claimed move boundary, active settlement, wrong phase, or non-unproven stop is present', async () => {
    for (const overrides of [
      { retainsUnproven: false },
      { moveBoundary: true },
      { settlementInFlight: true },
      { phase: 'reserved' },
      { generation: 'cccccccc-0000-4000-8000-000000000001' },
    ]) {
      const { manager, handTournamentToSuccessorGeneration } = world();
      const dead = unretainedDeadOriginal(overrides);
      manager.tableEngines.set('dead', dead);
      await expect(
        manager.performManagedTableEngineRecovery(
          'dead',
          dead,
          {},
          'hand_continuation_unproven',
          false
        )
      ).rejects.toThrow('retains unproven original hand custody');
      expect(handTournamentToSuccessorGeneration).not.toHaveBeenCalled();
    }
  });

  it('judges every guard of unretainedOriginalStopNeedsSuccessorGeneration', () => {
    const yes = {
      permit: { phase: 'attempted', binding: { lease_generation: LEASE } },
      managerLeaseGeneration: LEASE,
      engineReleasedProcessOwnership: false,
      engineRetainsUnprovenOriginalHandCustody: true,
      engineHasClaimedTournamentMoveBoundary: false,
      engineHasSettlementInFlight: false,
    };
    expect(unretainedOriginalStopNeedsSuccessorGeneration(yes)).toBe(true);
    expect(unretainedOriginalStopNeedsSuccessorGeneration({ ...yes, permit: null })).toBe(false);
    expect(
      unretainedOriginalStopNeedsSuccessorGeneration({
        ...yes,
        engineReleasedProcessOwnership: true,
      })
    ).toBe(false);
    expect(
      unretainedOriginalStopNeedsSuccessorGeneration({
        ...yes,
        engineRetainsUnprovenOriginalHandCustody: false,
      })
    ).toBe(false);
    expect(
      unretainedOriginalStopNeedsSuccessorGeneration({
        ...yes,
        engineHasClaimedTournamentMoveBoundary: true,
      })
    ).toBe(false);
    expect(
      unretainedOriginalStopNeedsSuccessorGeneration({
        ...yes,
        engineHasSettlementInFlight: true,
      })
    ).toBe(false);
    expect(
      unretainedOriginalStopNeedsSuccessorGeneration({
        ...yes,
        permit: { phase: 'reserved', binding: { lease_generation: LEASE } },
      })
    ).toBe(false);
    expect(
      unretainedOriginalStopNeedsSuccessorGeneration({ ...yes, managerLeaseGeneration: 'other' })
    ).toBe(false);
  });

  it('ServerTableEngine marks retainsUnprovenOriginalHandCustodyAfterStop only after performStop rejects on unretained custody and clears on slot surrender', async () => {
    const tableId = 'dddddddd-0000-4000-8000-000000000099';
    const engine = new ServerTableEngine(tableId) as any;
    (ServerTableEngine as any).claimCurrentEngine(tableId, engine);
    engine.claimedProcessOwnership = true;
    engine.running = true;
    engine.handContinuation = {
      isUnretained: () => true,
      drainOwnedWork: async () => {},
    };
    expect(engine.retainsUnprovenOriginalHandCustodyAfterStop()).toBe(false);

    await expect(engine.stop()).rejects.toThrow('retains unproven original hand custody');
    expect(engine.hasReleasedProcessOwnership()).toBe(false);
    expect(engine.retainsUnprovenOriginalHandCustodyAfterStop()).toBe(true);

    expect(surrenderProcessOwnershipOfStrandedTeardown(engine)).toBe(true);
    expect(engine.hasReleasedProcessOwnership()).toBe(true);
    expect(engine.retainsUnprovenOriginalHandCustodyAfterStop()).toBe(false);
  });
});
