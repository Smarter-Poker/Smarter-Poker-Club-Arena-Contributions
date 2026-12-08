/**
 * The Smarter HUD, 2026-12-05 owner list: colour-coded stats from one shared range table (a thin sample stays
 * neutral), quick note tags with a tag mark on the seat plate seen only by the note's author, and Hands Vs You
 * in the player sheet opening the hand replayer.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HudSeatPlate } from '../../src/components/hud/HudSeatPlate';
import { HudHandsVsYou } from '../../src/components/hud/HudHandsVsYou';
import { PlayerHudDock } from '../../src/components/hud/PlayerHudDock';
import {
  __resetPlayerHudForTests,
  PLAYER_HUD_HINT_STORAGE_KEY,
  PLAYER_HUD_SWITCH_STORAGE_KEY,
} from '../../src/services/playerHud/PlayerHudService';
import {
  HUD_RANGE_DEFAULT_MIN_N,
  HUD_STAT_RANGES,
  hudStatBand,
} from '../../src/services/playerHud/hudStatRanges';
import { HUD_QUICK_TAGS, hudNoteTagChoices } from '../../src/services/playerHud/hudNoteTags';
import { playerNotesService } from '../../src/services/PlayerNotesService';
import { handHistoryService, type HandRecord } from '../../src/services/HandHistoryService';
import {
  LEAK_TRAINING,
  TRAINING_THREE_BET_POTS,
} from '../../src/services/playerHud/leaks/leakTraining';
import { OPPONENT_ID, standInEngine, VIEWER_ID } from '../helpers/playerHudTestKit';
import { HudHarness } from '../helpers/PlayerHudTestHarness';

afterEach(() => {
  vi.restoreAllMocks();
  __resetPlayerHudForTests();
  localStorage.removeItem(PLAYER_HUD_SWITCH_STORAGE_KEY);
  localStorage.removeItem(PLAYER_HUD_HINT_STORAGE_KEY);
});

const stat = (
  id: string,
  pct: number | null,
  n: number,
  tone: 'low' | 'mid' | 'high' | null = null
) => ({
  id,
  pct,
  n,
  tone,
});

describe('the shared range table', () => {
  it('bands VPIP as Tight, Normal and Loose from the rate alone', () => {
    expect(hudStatBand(stat('vpip', 12, 500))).toEqual({
      tone: 'low',
      word: 'Tight',
      ranged: true,
    });
    expect(hudStatBand(stat('vpip', 18, 500)).word).toBe('Normal');
    expect(hudStatBand(stat('vpip', 32, 500)).word).toBe('Normal');
    expect(hudStatBand(stat('vpip', 32.1, 500))).toEqual({
      tone: 'high',
      word: 'Loose',
      ranged: true,
    });
  });

  it('bands PFR, 3-Bet and Fold To C-Bet with their own words', () => {
    expect(hudStatBand(stat('pfr', 6, 500)).word).toBe('Passive');
    expect(hudStatBand(stat('pfr', 30, 500)).word).toBe('Aggressive');
    expect(hudStatBand(stat('threeBet', 2, 500)).word).toBe('Rarely');
    expect(hudStatBand(stat('threeBet', 14, 500)).word).toBe('Often');
    expect(hudStatBand(stat('foldToCbetFlop', 25, 500)).word).toBe('Sticky');
    expect(hudStatBand(stat('foldToCbetFlop', 70, 500)).word).toBe('Folds Often');
  });

  it('ignores the engine tone for a ranged stat: the same rate and sample band the same way', () => {
    for (const tone of ['low', 'mid', 'high', null] as const) {
      expect(hudStatBand(stat('vpip', 45, 500, tone))).toEqual({
        tone: 'high',
        word: 'Loose',
        ranged: true,
      });
    }
  });

  it('keeps a thin sample neutral, at both ends of the range', () => {
    for (const [id, range] of Object.entries(HUD_STAT_RANGES)) {
      const thin = range.minN - 1;
      expect(hudStatBand(stat(id, range.low - 5, thin, 'low')).tone, id).toBeNull();
      expect(hudStatBand(stat(id, range.high + 5, thin, 'high')).tone, id).toBeNull();
      expect(hudStatBand(stat(id, range.high + 5, thin)).word, id).toBe('');
      expect(hudStatBand(stat(id, range.high + 5, range.minN)).tone, id).toBe('high');
    }
  });

  it('prints no band without a rate', () => {
    expect(hudStatBand(stat('vpip', null, 500, 'high')).tone).toBeNull();
    expect(hudStatBand(stat('vpip', Number.NaN, 500)).tone).toBeNull();
  });

  it('keeps the engine tone for a stat outside the table, behind the same sample rule', () => {
    expect(hudStatBand(stat('af', 60, 200, 'high'))).toEqual({
      tone: 'high',
      word: 'High',
      ranged: false,
    });
    expect(hudStatBand(stat('af', 44, 200, 'mid')).word).toBe('Typical');
    expect(hudStatBand(stat('af', 60, HUD_RANGE_DEFAULT_MIN_N - 1, 'high')).tone).toBeNull();
    expect(hudStatBand(stat('af', 60, 200, null)).tone).toBeNull();
  });

  it('every range is ordered, needs a sample, and has three Title Case words with no em dash', () => {
    for (const [id, range] of Object.entries(HUD_STAT_RANGES)) {
      expect(range.low, id).toBeLessThan(range.high);
      expect(range.minN, id).toBeGreaterThan(0);
      for (const word of range.words) {
        expect(word, id).toMatch(/^([A-Z0-9][^\s]*)( [A-Z0-9][^\s]*)*$/);
        expect(word, id).not.toContain('—');
      }
    }
  });
});

function Table() {
  return (
    <HudHarness>
      <div className="seat">
        <div className="seat__info">RiverFox</div>
        <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
      </div>
      <PlayerHudDock />
    </HudHarness>
  );
}
const plate = () => document.querySelector<HTMLButtonElement>('.hud-plate');

describe('the seat plate colours', () => {
  beforeEach(() => {
    vi.spyOn(playerNotesService, 'getTagsForTargets').mockResolvedValue(new Map());
  });

  it('marks each number by the shared table and adds the band word to its spoken label', async () => {
    standInEngine('vip');
    render(<Table />);
    await waitFor(() => expect(plate()).not.toBeNull(), { timeout: 3000 });
    const tones = [...plate()!.querySelectorAll('.hud-plate__stat')].map((el) =>
      el.getAttribute('data-tone')
    );
    // VPIP 32.1 Loose, PFR 9.4 Passive, 3-Bet 6.5 Normal, Agg 41 (engine) Typical.
    expect(tones).toEqual(['high', 'low', 'mid', 'mid']);
    expect(plate()!.getAttribute('aria-label')).toContain('VPIP 32 Loose');
  });
});

describe('note tags', () => {
  it('offers the short quick list, then any tag the note already holds', () => {
    expect(HUD_QUICK_TAGS).toEqual([
      'Calls Too Much',
      'Bluffs Rivers',
      'Tight',
      'Loose',
      'Aggressive',
      'Passive',
      'Tilts',
    ]);
    expect(hudNoteTagChoices(['Loose', 'Station'])).toEqual([...HUD_QUICK_TAGS, 'Station']);
    expect(hudNoteTagChoices([])).toEqual([...HUD_QUICK_TAGS]);
  });

  it('shows a tag mark on the plate of an opponent the viewer tagged, read for the viewer only', async () => {
    const read = vi
      .spyOn(playerNotesService, 'getTagsForTargets')
      .mockResolvedValue(new Map([[OPPONENT_ID, ['Calls Too Much', 'Tilts']]]));
    standInEngine('vip');
    render(<Table />);
    await waitFor(() => expect(screen.queryByTestId('hud-plate-tag')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(read).toHaveBeenCalledWith(VIEWER_ID, [OPPONENT_ID]);
    expect(screen.getByTestId('hud-plate-tag').textContent).toBe('');
    expect(plate()!.getAttribute('aria-label')).toContain('Your Tags: Calls Too Much, Tilts');
  });

  it('moves the mark when the viewer saves or clears a note on this device', async () => {
    vi.spyOn(playerNotesService, 'getTagsForTargets').mockResolvedValue(new Map());
    vi.spyOn(playerNotesService, 'getNote').mockResolvedValue({
      note: '',
      color: '#6b7280',
      tags: ['Bluffs Rivers'],
      handsPlayed: 0,
      lastSeen: null,
    });
    standInEngine('vip');
    render(<Table />);
    await waitFor(() => expect(plate()).not.toBeNull(), { timeout: 3000 });
    expect(screen.queryByTestId('hud-plate-tag')).toBeNull();
    playerNotesService.notifyChanged({
      userId: VIEWER_ID,
      targetUserId: OPPONENT_ID,
      hasNote: true,
      colorLabel: 'none',
    });
    await waitFor(() => expect(screen.queryByTestId('hud-plate-tag')).not.toBeNull());
    // Another player's note change never moves this viewer's marks.
    playerNotesService.notifyChanged({
      userId: 'someone-else',
      targetUserId: OPPONENT_ID,
      hasNote: false,
    });
    expect(screen.queryByTestId('hud-plate-tag')).not.toBeNull();
    playerNotesService.notifyChanged({
      userId: VIEWER_ID,
      targetUserId: OPPONENT_ID,
      hasNote: false,
    });
    await waitFor(() => expect(screen.queryByTestId('hud-plate-tag')).toBeNull());
  });

  it('reads no tags for a viewer the engine has not entitled', async () => {
    const read = vi.spyOn(playerNotesService, 'getTagsForTargets').mockResolvedValue(new Map());
    standInEngine('locked');
    render(<Table />);
    await waitFor(() => expect(document.querySelector('.hud-key')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(read).not.toHaveBeenCalled();
  });
});

describe('Hands Vs You', () => {
  const hand = (over: Partial<HandRecord>): HandRecord =>
    ({
      id: 'hand-1',
      table_name: 'Blue Room',
      played_at: '2026-12-05T18:00:00Z',
      hand_number: 1234567,
      main_pot: 42,
      players: [
        { user_id: VIEWER_ID, result: 12.5 },
        { user_id: OPPONENT_ID, result: -12.5 },
      ],
      ...over,
    }) as unknown as HandRecord;

  it('lists the hands with this opponent and opens the replayer for the one tapped', async () => {
    const read = vi.spyOn(handHistoryService, 'getHandsTogether').mockResolvedValue([
      hand({}),
      hand({
        id: 'hand-2',
        hand_number: 1234500,
        players: [
          { user_id: VIEWER_ID, result: -3 },
          { user_id: OPPONENT_ID, result: 3 },
        ] as never,
      }),
    ]);
    const onReplay = vi.fn();
    render(
      <HudHandsVsYou
        viewerId={VIEWER_ID}
        targetId={OPPONENT_ID}
        targetName="RiverFox"
        onReplay={onReplay}
      />
    );
    const rows = await screen.findAllByRole('button', { name: /Replay Hand/ });
    expect(read).toHaveBeenCalledWith(VIEWER_ID, OPPONENT_ID, 15);
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Hand 1,234,567');
    expect(rows[0].textContent).toContain('Won 12.50');
    expect(rows[1].textContent).toContain('Lost 3.00');
    fireEvent.click(rows[1]);
    expect(onReplay).toHaveBeenCalledWith('hand-2');
  });

  it('says so when there are none, and offers Try Again when the read fails', async () => {
    const read = vi.spyOn(handHistoryService, 'getHandsTogether').mockResolvedValue([]);
    const { unmount } = render(
      <HudHandsVsYou
        viewerId={VIEWER_ID}
        targetId={OPPONENT_ID}
        targetName="RiverFox"
        onReplay={vi.fn()}
      />
    );
    expect(await screen.findByText(/No Hands With RiverFox Yet/)).toBeTruthy();
    unmount();
    read.mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce([hand({})]);
    render(
      <HudHandsVsYou
        viewerId={VIEWER_ID}
        targetId={OPPONENT_ID}
        targetName="RiverFox"
        onReplay={vi.fn()}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Try Again' }));
    expect(await screen.findByRole('button', { name: /Replay Hand/ })).toBeTruthy();
  });

  it('never lists a hand the viewer was not dealt into, or one from an anonymous table', async () => {
    const { supabase } = await import('../../src/lib/supabase');
    const rows = [{ id: 'a', players: [{ userId: VIEWER_ID }, { userId: OPPONENT_ID }] }];
    const chain: Record<string, unknown> = {};
    for (const name of ['select', 'contains', 'in']) chain[name] = vi.fn(() => chain);
    chain.order = vi.fn(async () => ({ data: rows, error: null }));
    const facts: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'gte', 'lte', 'contains', 'order'])
      facts[method] = vi.fn(() => facts);
    facts.range = vi.fn(async () => ({
      data: ['kept', 'anonymous', 'not-mine'].map((hand_id) => ({ hand_id })),
      error: null,
    }));
    vi.spyOn(supabase, 'from').mockImplementation(
      (relation: string) => (relation === 'ca_hand_facts' ? facts : chain) as never
    );
    const authUtils = await import('../../src/lib/authUtils');
    vi.spyOn(authUtils, 'readLocalSession').mockReturnValue({ userId: VIEWER_ID } as never);
    const mapped = [
      hand({ id: 'kept' }),
      hand({ id: 'only-at-the-table' }),
      hand({ id: 'anonymous', anonymous_table: true }),
      hand({ id: 'not-mine', players: [{ user_id: OPPONENT_ID }] as never }),
    ];
    vi.spyOn(handHistoryService as never, 'mapPlayerHandRows').mockResolvedValue(mapped as never);
    const hands = await handHistoryService.getHandsTogether(VIEWER_ID, OPPONENT_ID);
    expect(hands.map((h) => h.id)).toEqual(['kept']);
    expect(supabase.from).toHaveBeenCalledWith('hand_history');
    expect(facts.eq).toHaveBeenCalledWith('user_id', VIEWER_ID);
    expect(facts.gte).toHaveBeenCalledWith('seat', 1);
    expect(facts.contains).toHaveBeenCalledWith('opponent_ids', [OPPONENT_ID]);
    expect(chain.in).toHaveBeenCalledWith('id', ['kept', 'anonymous', 'not-mine']);
    expect(chain.contains).toHaveBeenCalledWith(
      'players',
      JSON.stringify([{ userId: VIEWER_ID }, { userId: OPPONENT_ID }])
    );
    expect(await handHistoryService.getHandsTogether(VIEWER_ID, VIEWER_ID)).toEqual([]);
  });
});

describe('3-bet training links', () => {
  it('sends both 3-bet leaks to the World Hub 3-Bet Pots game', () => {
    expect(TRAINING_THREE_BET_POTS.worldHubGameId).toBe('cash-007');
    expect(LEAK_TRAINING.foldToThreeBetHigh).toBe(TRAINING_THREE_BET_POTS);
    expect(LEAK_TRAINING.threeBetLow).toBe(TRAINING_THREE_BET_POTS);
  });
});
