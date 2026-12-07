import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { sliceMethod } from '../testHelpers/sourceWindow.js';
import { acceleratedLevelMs } from './acceleratedLevels.js';
import {
  enforcePlayableBlindLevel,
  escalatedBlindLevel,
  lastPlayableIndex,
} from './blindEscalation.js';
import { observedStepRatio } from './blindLadder.js';
import { continueBookedSpinBlinds } from './SpinDrawReceipt.js';
import { spinBlindsForLevel } from '../config/spinSpec.js';
import { isPersistedSpin } from './tournamentEntryCapacity.js';

const source = readFileSync(
  path.join(process.cwd(), 'src/tournament/TournamentManagerBase.ts'),
  'utf8'
);
const signatures = [
  'protected levelDurationMs(',
  'protected resolveBlindLevel(',
  'protected async advanceBlindLevel(',
];
if (source.includes('protected rawLevelDurationMs('))
  signatures.push('protected rawLevelDurationMs(');
const methods = signatures.map((signature) =>
  sliceMethod(source, signature).replace(/^protected\s+/, '')
);
const runtime = ts.transpileModule('return { ' + methods.join(',\n') + ' };', {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

function manager(
  accelerated: boolean,
  closed: boolean,
  spin = false,
  dependencies: Record<string, unknown> = {}
) {
  return {
    ...new Function(
      'acceleratedLevelMs',
      // advanceBlindLevel applies the MAX_BLIND_VALUE ceiling through this
      // rather than three independent Math.min calls (2026-09-21), so the
      // extracted method needs it in scope like every other import it uses.
      'enforcePlayableBlindLevel',
      'escalatedBlindLevel',
      'lastPlayableIndex',
      'observedStepRatio',
      'continueBookedSpinBlinds',
      'spinBlindsForLevel',
      'isPersistedSpin',
      'supabase',
      'tableStateHub',
      'reportError',
      'isMaintenanceFrozen',
      // advanceBlindLevel asks the Horse tournament context to read the level
      // it has just committed (2026-10-02).
      'refreshTournamentBrainContextAfterClockCommit',
      // advanceBlindLevel publishes the committed level for the free time
      // bank per level (2026-12-06).
      'publishTournamentLevel',
      runtime
    )(
      acceleratedLevelMs,
      enforcePlayableBlindLevel,
      escalatedBlindLevel,
      lastPlayableIndex,
      observedStepRatio,
      continueBookedSpinBlinds,
      spinBlindsForLevel,
      isPersistedSpin,
      dependencies.supabase,
      dependencies.tableStateHub,
      dependencies.reportError,
      () => false,
      vi.fn(),
      vi.fn()
    ),
    tournamentCache: {
      accelerated_mtt: accelerated,
      variant: spin ? 'spin' : 'mtt',
      format_contract: spin ? 'spin-v1' : 'mtt-v1',
    },
    isLateRegClosed: () => closed,
    capLevelToTournamentChips: (level: unknown) => level,
    /**
     * This fixture already opts out of the chip cap above, because what it
     * measures is level DURATION. Since 2026-09-27 advanceBlindLevel also
     * refuses to invent a blind past the end of the authored structure
     * against an unproven chip supply, and several rows here are one level
     * long, so the supply is stated for the same reason the cap is stubbed:
     * chips are not what these assertions are about. Every RUNNING event on
     * production carries a starting stack and a ladder of at least twelve
     * rows, so no real event resolves this the way this fixture does.
     */
    chipsInPlayEstimate: () => 1_000_000,
  };
}

describe('the actual manager resolves raw level duration before applying acceleration once', () => {
  for (const alias of ['durationMinutes', 'duration_minutes', 'duration']) {
    for (const minutes of [0.5, 1, 5, 10, 15]) {
      for (const accelerated of [false, true]) {
        for (const closed of [false, true]) {
          it(`${alias} ${minutes} minutes, accelerated ${accelerated}, entry closed ${closed}`, () => {
            const state = manager(accelerated, closed);
            const duration = { [alias]: alias === 'duration' ? minutes * 60 : minutes };
            const structure = Object.freeze([
              Object.freeze({ level: 1, smallBlind: 25, bigBlind: 50, ante: 0, ...duration }),
              Object.freeze({ level: 2, smallBlind: 50, bigBlind: 100, ante: 0, ...duration }),
              Object.freeze({
                level: 3,
                isBreak: true,
                smallBlind: 0,
                bigBlind: 0,
                durationMinutes: 5,
              }),
            ]);
            const expected =
              accelerated && closed ? Math.max(5, Math.ceil(minutes / 2)) : Math.max(5, minutes);
            for (const index of [0, 1, 3, 9]) {
              const level = state.resolveBlindLevel(structure, index);
              expect(state.levelDurationMs(level)).toBe(expected * 60000);
            }
            expect(structure).toHaveLength(3);
          });
        }
      }
    }
  }

  it('applies the five-minute floor to legacy Spin seconds through overflow', () => {
    const state = manager(false, false, true);
    const structure = [{ level: 1, smallBlind: 5, bigBlind: 10, ante: 0, duration: 180 }];
    for (const index of [0, 1, 12, 25]) {
      expect(state.levelDurationMs(state.resolveBlindLevel(structure, index))).toBe(300000);
    }
  });

  it('caches the overflow step ratio across repeated overflow level lookups and invalidates when structure changes', () => {
    const state = manager(false, true, false);
    const structureA = [
      { level: 1, smallBlind: 25, bigBlind: 50, ante: 0, durationMinutes: 5 },
      { level: 2, smallBlind: 50, bigBlind: 100, ante: 0, durationMinutes: 5 },
      { level: 3, smallBlind: 75, bigBlind: 150, ante: 0, durationMinutes: 5 },
    ];
    let mapCalls = 0;
    const origMap = structureA.map.bind(structureA);
    vi.spyOn(structureA, 'map').mockImplementation((...args: any[]) => {
      mapCalls++;
      return origMap(...(args as [any]));
    });

    const over3 = state.resolveBlindLevel(structureA, 3);
    const over4 = state.resolveBlindLevel(structureA, 4);
    const over5 = state.resolveBlindLevel(structureA, 5);
    expect(mapCalls).toBe(1);
    expect(over4.bigBlind).toBeGreaterThan(over3.bigBlind);
    expect(over5.bigBlind).toBeGreaterThan(over4.bigBlind);

    // Passing a new structure array invalidates the cached overflow step ratio
    const structureB = [
      { level: 1, smallBlind: 50, bigBlind: 100, ante: 0, durationMinutes: 5 },
      { level: 2, smallBlind: 80, bigBlind: 160, ante: 0, durationMinutes: 5 },
    ];
    const overB = state.resolveBlindLevel(structureB, 2);
    expect((state as any)._cachedOverflowStepRatio.structure).toBe(structureB);
    expect(overB.bigBlind).toBeGreaterThan(160);

    // Mutating an earlier level's bigBlind in place (without changing array
    // reference, length, or final bigBlind) also invalidates the cached ratio
    const structureC = [
      { level: 1, smallBlind: 50, bigBlind: 100, ante: 0, durationMinutes: 5 },
      { level: 2, smallBlind: 75, bigBlind: 150, ante: 0, durationMinutes: 5 },
      { level: 3, smallBlind: 100, bigBlind: 200, ante: 0, durationMinutes: 5 },
    ];
    let cMapCalls = 0;
    const origCMap = structureC.map.bind(structureC);
    vi.spyOn(structureC, 'map').mockImplementation((...args: any[]) => {
      cMapCalls++;
      return origCMap(...(args as [any]));
    });
    const beforeMutation = state.resolveBlindLevel(structureC, 5);
    expect(cMapCalls).toBe(1);
    // In-place change to level 1's bigBlind (100 -> 140) narrows the observed
    // step ratio from sqrt(200/100)=1.4142 to sqrt(200/140)=1.1952 while
    // keeping structureC reference, length (3), and final bigBlind (200) identical.
    structureC[0].bigBlind = 140;
    const afterMutation = state.resolveBlindLevel(structureC, 5);
    expect(cMapCalls).toBe(2);
    expect(afterMutation.bigBlind).toBeLessThan(beforeMutation.bigBlind);
  });
});

describe('level publication carries the duration the actual manager timer uses', () => {
  it.each([
    { minutes: 5, spin: false, expected: 5 },
    { minutes: 10, spin: false, expected: 5 },
    { minutes: 3, spin: true, expected: 5 },
  ])(
    'publishes $expected minutes for a $minutes-minute row, Spin $spin',
    async ({ minutes, spin, expected }) => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
      try {
        const tableStateHub = { emitEvent: vi.fn() };
        const supabase = {
          from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }),
          rpc: async (_name: string, args: any) => ({
            error: null,
            data: {
              ok: true,
              tournament_id: args.p_tournament_id,
              current_level: args.p_next_level,
              level_started_at: new Date(Date.now()).toISOString(),
              blind_level_state: {
                index: args.p_next_level,
                small_blind: args.p_small_blind,
                big_blind: args.p_big_blind,
                ante: args.p_ante,
              },
            },
          }),
        };
        const state = manager(!spin, true, spin, { tableStateHub, supabase, reportError: vi.fn() });
        Object.assign(state, {
          tournamentId: 'published-clock',
          getTournamentLeaseGeneration: () => 'active-generation',
          lifecycleEpoch: { current: () => 1 },
          lifecycleIsCurrent: () => true,
          isOnBreak: () => false,
          currentLevel: 0,
          tableEngines: new Map([['table-clock', {}]]),
          broadcast: vi.fn(async () => {}),
          reconcileTournamentEntryWindow: vi.fn(async () => {}),
          startBlindTimer: vi.fn(),
        });
        const structure = [
          { level: 1, smallBlind: 5, bigBlind: 10, ante: 0, duration: minutes * 60 },
        ];
        await state.advanceBlindLevel(structure);
        expect(tableStateHub.emitEvent).toHaveBeenCalledWith(
          'table-clock',
          expect.objectContaining({
            type: 'level_up',
            duration_minutes: expected,
          })
        );
        expect(state.startBlindTimer).toHaveBeenCalledWith(structure, expected * 60000);
      } finally {
        clock.mockRestore();
      }
    }
  );
});
