import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { assertNoNewMttBreakRows, type BlindLevel } from '../../src/config/blindStructures';
import {
  MTT_QUICK_TEMPLATES,
  analyzePlayingStructure,
  applyBbaToLevels,
  extendPlayingLevels,
  getMttQuickTemplate,
  scalePlayingLevelDurations,
} from '../../src/config/mttQuickTemplates';
import { BlindStructureBuilder } from '../../src/components/tournament/BlindStructureBuilder';
import type { TournamentTabProps } from '../../src/components/tournament/details/types';

// ── Scoped mocks for TournamentClock, BlindsTab & TournamentHUD render tests ──
const clockMocks = vi.hoisted(() => ({
  tournament: vi.fn(),
  levelState: vi.fn(),
  seats: vi.fn(),
  bus: new Map<string, Set<(event: unknown) => void>>(),
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: (name: string, handler: (event: unknown) => void) => {
      const set = clockMocks.bus.get(name) ?? new Set();
      clockMocks.bus.set(name, set);
      set.add(handler);
      return () => set.delete(handler);
    },
    emit: (name: string, payload: unknown) => {
      for (const handler of clockMocks.bus.get(name) ?? []) handler({ type: name, payload });
    },
    getOrCreateChannel: () => {
      const channel = { on: () => channel, subscribe: () => channel };
      return channel;
    },
    removeRegisteredChannel: () => {},
  },
}));

vi.mock('../../src/services/TournamentService', () => ({
  tournamentService: {
    getTournament: (...args: unknown[]) => clockMocks.tournament(...args),
    getCurrentLevelState: (...args: unknown[]) => clockMocks.levelState(...args),
  },
}));

vi.mock('../../src/services/TournamentTimerService', () => ({
  tournamentTimerService: { getTimerState: () => null },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: clockMocks.seats }) }),
    getChannels: () => [],
  },
  getAuthUser: async () => null,
}));

vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'hero-1' } }) }));
vi.mock('../../src/services/EngineStateClient', () => ({
  engineChannelClient: {
    getStatus: () => 'connected',
    onStatusChange: () => () => {},
  },
}));
vi.mock('../../src/services/tournamentStandingsUpdates', () => ({
  subscribeTournamentStandings: () => () => {},
}));
vi.mock('../../src/services/readTournamentStandings', () => ({
  readTournamentStandings: async () => ({ data: [], error: null }),
}));
vi.mock('../../src/hooks/useTournamentHandForHand', () => ({
  useTournamentHandForHand: () => false,
}));

import {
  TournamentClock,
  formatAverageStackBB,
  isBigBlindAnteLevel,
} from '../../src/components/tournament/TournamentClock';
import BlindsTab from '../../src/components/tournament/details/BlindsTab';
import { TournamentHUD } from '../../src/components/tournament/TournamentHUD';

const ROOT = resolve(__dirname, '../..');
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

beforeEach(() => {
  clockMocks.tournament.mockReset().mockResolvedValue(null);
  clockMocks.seats.mockReset().mockResolvedValue({ data: [], error: null });
  clockMocks.levelState.mockReset().mockReturnValue({
    levelIndex: 0,
    currentLevel: { smallBlind: 25, bigBlind: 50, ante: 0 },
    nextLevel: { smallBlind: 50, bigBlind: 100, ante: 0 },
    timeRemainingSeconds: 600,
  });
});

afterEach(() => {
  cleanup();
  clockMocks.bus.clear();
  vi.useRealTimers();
});

// ═══════════════════════════════════════════════════════════════════════════════
// 1. MTT_QUICK_TEMPLATES — ALL 8 TEMPLATES
// ═══════════════════════════════════════════════════════════════════════════════

describe('MTT_QUICK_TEMPLATES invariants', () => {
  it('defines exactly 8 templates with unique ids resolvable via getMttQuickTemplate', () => {
    expect(MTT_QUICK_TEMPLATES).toHaveLength(8);
    const ids = new Set(MTT_QUICK_TEMPLATES.map((t) => t.id));
    expect(ids.size).toBe(8);
    for (const template of MTT_QUICK_TEMPLATES) {
      expect(getMttQuickTemplate(template.id)).toBe(template);
    }
    expect(getMttQuickTemplate('nonexistent-template')).toBeUndefined();
  });

  it.each(MTT_QUICK_TEMPLATES.map((t) => [t.id, t] as const))(
    '%s obeys 25/50 opening, zero break rows, >= 20 monotonic levels, integer antes, and valid buy-in/chips',
    (_id, template) => {
      // Zero break rows
      expect(() => assertNoNewMttBreakRows(template.levels, 'mtt')).not.toThrow();
      expect(template.levels.every((row) => !row.isBreak)).toBe(true);

      // >= 20 playing levels
      expect(template.levels.length).toBeGreaterThanOrEqual(20);

      // 25/50 opening blinds
      expect(template.levels[0].level).toBe(1);
      expect(template.levels[0].smallBlind).toBe(25);
      expect(template.levels[0].bigBlind).toBe(50);

      // Strictly monotonic whole-chip blinds & integer antes
      for (let i = 0; i < template.levels.length; i += 1) {
        const row = template.levels[i];
        expect(row.level).toBe(i + 1);
        expect(Number.isInteger(row.smallBlind)).toBe(true);
        expect(Number.isInteger(row.bigBlind)).toBe(true);
        expect(Number.isInteger(row.ante)).toBe(true);
        expect(row.smallBlind).toBeGreaterThan(0);
        expect(row.bigBlind).toBeGreaterThanOrEqual(row.smallBlind);
        expect(row.ante).toBeGreaterThanOrEqual(0);
        expect(row.durationMinutes).toBeGreaterThanOrEqual(1);
        expect(row.durationMinutes).toBeLessThanOrEqual(60);

        if (template.useBba && row.ante > 0) {
          expect(row.ante).toBe(row.bigBlind);
        }
        if (i > 0) {
          expect(row.bigBlind).toBeGreaterThan(template.levels[i - 1].bigBlind);
        }
      }

      // Valid buy-in, starting chips, depth, late-reg, and payout percentage
      expect(template.defaultBuyIn).toBeGreaterThan(0);
      expect(Number.isInteger(template.defaultBuyIn)).toBe(true);
      expect(template.startingChips).toBeGreaterThan(0);
      expect(Number.isInteger(template.startingChips)).toBe(true);
      expect(template.startingDepthBB).toBe(Math.trunc(template.startingChips / 50));
      expect(template.levelMinutes).toBeGreaterThanOrEqual(1);
      expect(template.levelMinutes).toBeLessThanOrEqual(60);
      expect(template.lateRegLevels).toBeGreaterThan(0);
      expect(template.lateRegLevels).toBeLessThanOrEqual(template.levels.length);
      expect(template.payoutPercent).toBeGreaterThan(0);
      expect(template.payoutPercent).toBeLessThanOrEqual(100);
    }
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
// 2. PURE BLIND STRUCTURE HELPERS
// ═══════════════════════════════════════════════════════════════════════════════

describe('mttQuickTemplates pure structure helpers', () => {
  const sampleWithBreak: BlindLevel[] = [
    { level: 1, smallBlind: 25, bigBlind: 50, ante: 0, durationMinutes: 10 },
    { level: 2, smallBlind: 50, bigBlind: 100, ante: 10, durationMinutes: 10 },
    { level: 3, smallBlind: 0, bigBlind: 0, ante: 0, durationMinutes: 5, isBreak: true },
    { level: 3, smallBlind: 75, bigBlind: 150, ante: 20, durationMinutes: 10 },
  ];

  it('applyBbaToLevels sets ante === bigBlind from startAtLevel while ignoring break rows', () => {
    const fromL1 = applyBbaToLevels(sampleWithBreak, 1);
    expect(fromL1.map((r) => r.ante)).toEqual([50, 100, 0, 150]);
    expect(fromL1[2].isBreak).toBe(true);
    // Input is never mutated
    expect(sampleWithBreak[0].ante).toBe(0);

    const fromL3 = applyBbaToLevels(sampleWithBreak, 3);
    // Playing ordinals: L1(0), L2(0), Break(untouched 0), L3(150)
    expect(fromL3.map((r) => r.ante)).toEqual([0, 0, 0, 150]);
  });

  it('extendPlayingLevels appends smooth monotonic TDA steps, zero fractional antes, and break-safe numbering', () => {
    // Non-BBA ladder with a break row
    const extended = extendPlayingLevels(sampleWithBreak, 5);
    expect(extended).toHaveLength(sampleWithBreak.length + 5);
    const appended = extended.slice(sampleWithBreak.length);

    // Playing level numbering ignores the break row (3 existing play levels -> 4..8)
    expect(appended.map((r) => r.level)).toEqual([4, 5, 6, 7, 8]);
    // Smooth TDA big-blind progression after 150 -> [200, 300, 400, 500, 600]
    expect(appended.map((r) => r.bigBlind)).toEqual([200, 300, 400, 500, 600]);
    for (let i = 0; i < appended.length; i += 1) {
      const row = appended[i];
      expect(Number.isInteger(row.smallBlind)).toBe(true);
      expect(Number.isInteger(row.bigBlind)).toBe(true);
      expect(Number.isInteger(row.ante)).toBe(true);
      expect(row.ante).toBe(Math.trunc(Math.round((row.bigBlind * 0.125) / 5) * 5));
      if (i > 0) expect(row.bigBlind).toBeGreaterThan(appended[i - 1].bigBlind);
    }

    // BBA ladder preserves BBA mode when extending
    const bbaExtended = extendPlayingLevels(applyBbaToLevels(sampleWithBreak, 1), 3);
    const bbaAppended = bbaExtended.slice(sampleWithBreak.length);
    expect(bbaAppended.every((r) => r.ante === r.bigBlind && Number.isInteger(r.ante))).toBe(true);
  });

  it('scalePlayingLevelDurations scales playing levels, clamps 1..60, and leaves breaks untouched', () => {
    const scaled = scalePlayingLevelDurations(sampleWithBreak, 15);
    expect(scaled.map((r) => r.durationMinutes)).toEqual([15, 15, 5, 15]);

    expect(
      scalePlayingLevelDurations(sampleWithBreak, 0)
        .filter((r) => !r.isBreak)
        .every((r) => r.durationMinutes === 1)
    ).toBe(true);

    expect(
      scalePlayingLevelDurations(sampleWithBreak, 250)
        .filter((r) => !r.isBreak)
        .every((r) => r.durationMinutes === 60)
    ).toBe(true);
  });

  it('analyzePlayingStructure calculates playLevels, time, truncated BBs, avgJumpPct, and isBba', () => {
    const standardAnalysis = analyzePlayingStructure(sampleWithBreak, 10000);
    expect(standardAnalysis.playLevels).toBe(3);
    expect(standardAnalysis.totalMinutes).toBe(30);
    expect(standardAnalysis.estimatedDuration).toBe('0h 30m');
    expect(standardAnalysis.startingBBs).toBe(200);
    // 10000 / 150 = 66.666 -> truncated to 66
    expect(standardAnalysis.finalBBs).toBe(66);
    // Jumps: 50->100 (+100%), 100->150 (+50%) => avg +75%
    expect(standardAnalysis.avgJumpPct).toBe(75);
    expect(standardAnalysis.isBba).toBe(false);

    const bbaAnalysis = analyzePlayingStructure(applyBbaToLevels(sampleWithBreak, 1), 10000);
    expect(bbaAnalysis.isBba).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3. BlindStructureBuilder COMPONENT INTERACTION
// ═══════════════════════════════════════════════════════════════════════════════

describe('BlindStructureBuilder presets and TD quick actions', () => {
  it('renders all 5 presets without pencil emoji and wires Apply BBA, +5 Levels, and Duration Scaler', () => {
    let latestLevels: BlindLevel[] = [];
    const onChange = vi.fn((levels: BlindLevel[]) => {
      latestLevels = levels;
    });

    const { container } = render(
      <BlindStructureBuilder onChange={onChange} startingChips={10000} />
    );

    // All 5 preset buttons present, zero pencil emoji
    for (const label of ['Hyper-Turbo', 'Turbo', 'Standard', 'Deep Stack', 'Custom']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(container.textContent).not.toContain('✏');

    // Switch to Hyper-Turbo preset -> 25/50 opening, zero break rows
    fireEvent.click(screen.getByRole('button', { name: 'Hyper-Turbo' }));
    expect(latestLevels[0].smallBlind).toBe(25);
    expect(latestLevels[0].bigBlind).toBe(50);
    expect(latestLevels.every((row) => !row.isBreak)).toBe(true);
    const initialCount = latestLevels.length;

    // Apply BBA -> every playing level has ante === bigBlind and stat flips to Big Blind Ante
    fireEvent.click(screen.getByRole('button', { name: 'Apply BBA' }));
    expect(latestLevels.every((row) => row.ante === row.bigBlind)).toBe(true);
    expect(screen.getByText('Big Blind Ante')).toBeInTheDocument();

    // +5 Levels -> adds 5 monotonic TDA levels with BBA preserved
    fireEvent.click(screen.getByRole('button', { name: '+5 Levels' }));
    expect(latestLevels).toHaveLength(initialCount + 5);
    for (let i = initialCount; i < latestLevels.length; i += 1) {
      expect(latestLevels[i].bigBlind).toBeGreaterThan(latestLevels[i - 1].bigBlind);
      expect(latestLevels[i].ante).toBe(latestLevels[i].bigBlind);
      expect(Number.isInteger(latestLevels[i].ante)).toBe(true);
    }

    // Duration Scaler -> clicking 15m updates every playing level duration to 15
    const durationGroup = screen.getByRole('group', { name: 'Duration Scaler' });
    fireEvent.click(within(durationGroup).getByRole('button', { name: '15m' }));
    expect(latestLevels.every((row) => row.durationMinutes === 15)).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 4. TournamentClock, BlindsTab & TournamentHUD AUDIT
// ═══════════════════════════════════════════════════════════════════════════════

describe('TournamentClock upgrades and currentLevelIsAnIndex compliance', () => {
  it('formatAverageStackBB truncates to 1 decimal and returns em dash when unknown', () => {
    expect(formatAverageStackBB(2450, 100)).toBe('24.5 BB');
    expect(formatAverageStackBB(2459, 100)).toBe('24.5 BB');
    expect(formatAverageStackBB(2000, 100)).toBe('20.0 BB');
    expect(formatAverageStackBB(1000, 0)).toBe('--');
    expect(formatAverageStackBB(1000, null)).toBe('--');
    expect(formatAverageStackBB(0, 100)).toBe('--');
    expect(formatAverageStackBB(Number.NaN, 100)).toBe('--');
  });

  it('isBigBlindAnteLevel identifies BBA levels cleanly', () => {
    expect(isBigBlindAnteLevel(200, 200)).toBe(true);
    expect(isBigBlindAnteLevel(25, 200)).toBe(false);
    expect(isBigBlindAnteLevel(0, 200)).toBe(false);
    expect(isBigBlindAnteLevel(null, 200)).toBe(false);
  });

  it('renders Avg Stack BB, BBA labels, and toggles fullscreen via F key while ignoring inputs', async () => {
    clockMocks.tournament.mockResolvedValue({
      id: 'clock-audit',
      name: 'Sunday Major',
      current_level: 3,
      current_players: 2,
      starting_chips: 10000,
      on_break: false,
      break_ends_at: null,
    });
    clockMocks.seats.mockResolvedValue({
      data: [
        { chips: 2459, status: 'playing' },
        { chips: 2459, status: 'playing' },
      ],
      error: null,
    });
    clockMocks.levelState.mockReturnValue({
      levelIndex: 3,
      currentLevel: { smallBlind: 50, bigBlind: 100, ante: 100 },
      nextLevel: { smallBlind: 100, bigBlind: 200, ante: 200 },
      timeRemainingSeconds: 420,
    });

    const { container, unmount } = render(
      <div>
        <input aria-label="Chat Input" />
        <TournamentClock tournamentId="clock-audit" />
      </div>
    );
    await act(async () => {});

    // Avg Stack BB displayed truncated to 1 decimal
    expect(screen.getByTestId('tc-avg-stack-bb')).toHaveTextContent('24.5 BB');

    // Current level & next preview label BBA cleanly
    const bbaLabel = screen.getByTitle('Big Blind Ante');
    expect(bbaLabel).toHaveTextContent('BBA');
    expect(container.querySelector('.tc-next-blinds')?.textContent).toContain('+200 BBA');

    // Keyboard shortcut F ignored when focused on an input
    const input = screen.getByLabelText('Chat Input');
    fireEvent.keyDown(input, { key: 'f' });
    expect(container.querySelector('.tc--fullscreen')).toBeNull();

    // Keyboard shortcut F toggles fullscreen cleanly
    fireEvent.keyDown(window, { key: 'f' });
    expect(container.querySelector('.tc--fullscreen')).not.toBeNull();

    // Escape exits fullscreen
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(container.querySelector('.tc--fullscreen')).toBeNull();

    // Cleanup on unmount removes listener without errors
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    unmount();
    expect(removeSpy).toHaveBeenCalledWith('keydown', expect.any(Function));
    removeSpy.mockRestore();
  });

  it('preserves currentLevelIsAnIndex rules in TournamentClock.tsx', () => {
    const src = stripComments(
      readFileSync(resolve(ROOT, 'src/components/tournament/TournamentClock.tsx'), 'utf8')
    );
    expect(src).toMatch(/currentLevel:\s*levelState\.levelIndex\s*\+\s*1/);
    expect(src).toMatch(/currentLevel:\s*Math\.max\(1,\s*Number\(payload\.level\)\s*\|\|\s*1\)/);
    expect(src).not.toMatch(/Number\(payload\.level\)\s*\|\|\s*0\)\s*\+\s*1/);
  });
});

describe('BlindsTab and TournamentHUD BBA & zero-NaN hardening', () => {
  it('BlindsTab tags BBA levels cleanly and never renders NaN on invalid durations/timestamps', () => {
    const props = {
      tournament: {
        id: 'blinds-bba',
        status: 'RUNNING',
        current_level: 0,
        format_contract: 'mtt-v2',
        level_started_at: 'not-a-timestamp',
        started_at: 'not-a-timestamp',
        late_reg_levels: 4,
      },
      blindLevels: [
        {
          level: 1,
          smallBlind: 25,
          bigBlind: 50,
          ante: 50,
          duration: Number.POSITIVE_INFINITY,
          isBreak: false,
        },
        { level: 2, smallBlind: 50, bigBlind: 100, ante: 25, duration: 10, isBreak: false },
      ],
    } as unknown as TournamentTabProps;

    const { container } = render(<BlindsTab {...props} />);
    expect(container.textContent).not.toContain('NaN');
    expect(screen.getByTitle('Big Blind Ante')).toHaveTextContent('BBA');
    const table = within(screen.getByRole('region', { name: 'Full Blind Structure' })).getByRole(
      'table'
    );
    expect(table.textContent).toContain('50 BBA');
    expect(table.textContent).not.toContain('25 BBA');
  });

  it('TournamentHUD renders BBA indicator when ante === bigBlind and avoids NaN on missing started_at', async () => {
    clockMocks.tournament.mockResolvedValue({
      id: 'hud-bba',
      name: 'Nightly BBA',
      status: 'RUNNING',
      current_level: 0,
      started_at: null,
      level_started_at: new Date().toISOString(),
      late_reg_mins: 60,
      on_break: false,
      break_ends_at: null,
    });
    clockMocks.levelState.mockReturnValue({
      levelIndex: 0,
      currentLevel: { smallBlind: 100, bigBlind: 200, ante: 200 },
      nextLevel: { smallBlind: 150, bigBlind: 300, ante: 300 },
      timeRemainingSeconds: Number.NaN,
    });

    const { container } = render(<TournamentHUD tournamentId="hud-bba" />);
    await act(async () => {});

    expect(container.textContent).toContain('BBA 200');
    expect(container.textContent).not.toContain('NaN');
  });
});
