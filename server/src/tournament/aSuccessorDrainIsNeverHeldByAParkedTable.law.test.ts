/**
 * LAW: A SUCCESSOR DRAIN IS NEVER HELD BY A PARKED TABLE (2026-12-02).
 *
 * Production, 2026-12-02 22:40-23:02 UTC (incidents 77e30480, 84a55549,
 * 153d749a, 816b36a9). A direct database session probed a migration draft:
 * DROP/CREATE TRIGGER on smarter_private.hand_submission_dispositions, then a
 * 35 s verification query in the same transaction. Every
 * fn_f06_retain_hand_continuation reply was lost for 38 s. 63 tables that
 * lost a mid-hand batch were fenced and seven events were rebuilt by a
 * successor inside two and a half minutes. Six tables lost the sequence-zero
 * save of a hand that had not started: that surfaced as an ordinary deal
 * error, the engines stayed running holding a save they could neither prove
 * nor cancel, the successor drain parked them, and the drain waited for a
 * hand boundary they could never reach. Afternoon Free Buy (511 players) and
 * two more events dealt nothing for twenty minutes, until the fifteen-minute
 * dark-event sweep rebuilt their managers.
 *
 * Two rules:
 *   1. a sequence-zero save nobody answered fences the table at once, the
 *      door a mid-hand batch already takes;
 *   2. a successor drain that only parked tables are holding is rebuilt from
 *      durable state after three minutes, whatever left them there.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { TournamentManagerBase } from './TournamentManagerBase.js';
import type { GameServer } from '../GameServer.js';
import type { ServerTableEngine } from '../engine/ServerTableEngine.js';
import {
  SUCCESSOR_DRAIN_OVERDUE_MS,
  successorDrainHeldOnlyByParkedTables,
} from './unprovedHandSuccessor.js';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/financialAlerts.js', () => ({ raiseFinancialAlert: vi.fn() }));

const EVENT = 'aaaaaaaa-0000-4000-8000-000000000077';
const LEASE = 'bbbbbbbb-0000-4000-8000-000000000077';

class Harness extends TournamentManagerBase {
  protected override startEliminationChecker(): void {}
  protected override async recalculateEliminatedPrizes(): Promise<boolean> {
    return true;
  }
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
  return { manager, handTournamentToSuccessorGeneration };
}

type View = {
  running?: boolean;
  betweenHands?: boolean;
  preparedParked?: boolean;
  paused?: boolean;
  clock?: boolean;
};
function table(view: View) {
  return {
    isRunning: () => view.running ?? true,
    isBetweenHands: () => view.betweenHands ?? false,
    isPreparedOriginalParkedForSuccessor: () => view.preparedParked ?? false,
    isPausedByDesign: () => view.paused ?? false,
    hasLiveDecisionClock: () => view.clock ?? false,
    pauseAfterHand: vi.fn(),
  } as unknown as ServerTableEngine;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a successor drain is never held by a parked table', () => {
  const T0 = 1_800_000_000_000;
  const ask = (tables: Array<[string, View]>, ageMs: number, handoffIssued = false) =>
    successorDrainHeldOnlyByParkedTables({
      requestedAtMs: T0,
      handoffIssued,
      nowMs: T0 + ageMs,
      tables: tables.map(([id, view]) => [id, table(view)] as const),
    });

  it('names the parked tables holding a drain older than three minutes', () => {
    expect(SUCCESSOR_DRAIN_OVERDUE_MS).toBe(180_000);
    const tables: Array<[string, View]> = [
      ['killed', { running: false }],
      ['parked-at-boundary', { betweenHands: true, paused: true }],
      ['parked-prepared', { preparedParked: true, paused: true }],
      ['parked-holding-an-unproven-save', { paused: true }],
    ];
    expect(ask(tables, SUCCESSOR_DRAIN_OVERDUE_MS)).toEqual(['parked-holding-an-unproven-save']);
  });

  it('waits inside the three minutes, and for as long as any table still plays a hand', () => {
    const wedge: [string, View] = ['wedged', { paused: true }];
    expect(ask([wedge], SUCCESSOR_DRAIN_OVERDUE_MS - 1)).toBeNull();
    // A hand in front of its players is never a wedge, however long it runs.
    expect(ask([wedge, ['playing', { paused: false }]], 30 * 60_000)).toBeNull();
    expect(ask([wedge, ['thinking', { paused: true, clock: true }]], 30 * 60_000)).toBeNull();
  });

  it('says nothing once the hand-off is issued, never requested, or nothing holds it', () => {
    expect(ask([['wedged', { paused: true }]], 10 * 60_000, true)).toBeNull();
    expect(ask([['done', { betweenHands: true }]], 10 * 60_000)).toBeNull();
    expect(
      successorDrainHeldOnlyByParkedTables({
        requestedAtMs: 0,
        handoffIssued: false,
        nowMs: T0,
        tables: [['wedged', table({ paused: true })]],
      })
    ).toBeNull();
  });

  it('a table that cannot say it is parked is treated as playing', () => {
    const silent = {
      isRunning: () => true,
      isBetweenHands: () => false,
    } as unknown as ServerTableEngine;
    expect(
      successorDrainHeldOnlyByParkedTables({
        requestedAtMs: T0,
        handoffIssued: false,
        nowMs: T0 + 60 * 60_000,
        tables: [['silent', silent]],
      })
    ).toBeNull();
  });

  it('the manager reports its own held drain, and hands off instead when the park edge arrived', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const { manager, handTournamentToSuccessorGeneration } = world();
    const view: View = { paused: true };
    manager.tableEngines.set('dead', table({ running: false }));
    manager.tableEngines.set('wedged', table(view));
    expect(manager.getSuccessorDrainHeldAtAPark(T0)).toBeNull();

    expect(manager.requestSuccessorDrain()).toBe(true);
    expect(handTournamentToSuccessorGeneration).not.toHaveBeenCalled();
    expect(manager.getSuccessorDrainHeldAtAPark(T0 + SUCCESSOR_DRAIN_OVERDUE_MS - 1)).toBeNull();
    // A repeated request never restarts the clock.
    vi.setSystemTime(T0 + 120_000);
    expect(manager.requestSuccessorDrain()).toBe(false);
    expect(manager.getSuccessorDrainHeldAtAPark(T0 + SUCCESSOR_DRAIN_OVERDUE_MS)).toEqual({
      msRequested: SUCCESSOR_DRAIN_OVERDUE_MS,
      tableIds: ['wedged'],
    });

    view.betweenHands = true;
    expect(manager.getSuccessorDrainHeldAtAPark(T0 + SUCCESSOR_DRAIN_OVERDUE_MS)).toBeNull();
    expect(handTournamentToSuccessorGeneration).toHaveBeenCalledTimes(1);
    expect(handTournamentToSuccessorGeneration).toHaveBeenCalledWith(EVENT, manager);
  });

  it('a sequence-zero save nobody answered fences the table where it is refused', () => {
    const src = readFileSync(
      new URL('../engine/ServerTableEngineDealing.ts', import.meta.url),
      'utf8'
    );
    const at = src.indexOf('this.f06CurrentPermit?.attemptOriginalRetention();');
    expect(at).toBeGreaterThan(-1);
    const end = src.indexOf(
      'this.markRetainedPreparedOriginal(preparedController, original, preparedBatch);',
      at
    );
    expect(end).toBeGreaterThan(at);
    const save = src.slice(at, end).replace(/\/\/[^\n]*/g, '');
    // The one sequence-zero save sits inside the try whose catch fences.
    expect(save.match(/await this\.retainOriginalBatch\(/g)).toHaveLength(1);
    expect(save).toMatch(
      /try \{\s*await this\.retainOriginalBatch\([\s\S]*?\} catch \(error\) \{\s*const refusal = handContinuationWriteRefusal\(error\);/
    );
    expect(save).toMatch(
      /if \(\s*refusal &&\s*this\.handController === preparedController &&\s*this\.running &&\s*this\.isCurrentEngine\(\)\s*\) \{[\s\S]*?this\.killForRestart\(\s*'hand_continuation_unproven',\s*true,\s*undefined,\s*`hand_continuation_unproven:\$\{refusal\}`\s*\);\s*return;\s*\}\s*throw error;/
    );
  });

  it('the owner rebuilds a held drain through the dark-event door, outside a freeze, at most once per stall', () => {
    const src = readFileSync(new URL('../GameServer.ts', import.meta.url), 'utf8');
    const at = src.indexOf('manager.getSuccessorDrainHeldAtAPark?.(now)');
    expect(at).toBeGreaterThan(-1);
    const sweep = src.indexOf('private escalateStuckTournamentTables(now: number): void {');
    expect(sweep).toBeGreaterThan(-1);
    expect(at).toBeGreaterThan(sweep);
    const guard = src.lastIndexOf('if (!isMaintenanceFrozen()) {', at);
    expect(guard).toBeGreaterThan(sweep);
    const body = src.slice(
      guard,
      src.indexOf('// A stalled elimination sweep is handed on directly', at)
    );
    expect(body).toContain('this.tournamentManagerQuarantine?.heldBy(tournamentId) === manager');
    expect(body).toContain('!this.mayRebuildTournamentForStall(');
    expect(body).toMatch(
      /this\.retireTournamentManagerInDiscovery\(\s*tournamentId,\s*manager,\s*'GameServer\.successor_drain_held_at_a_park_rebuild'\s*\)/
    );
  });
});
