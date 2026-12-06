/**
 * A note's read against the numbers (2026-12-05), and the HUD Notes tab that shows it.
 *
 * Pins:
 * - a tag is flagged only when the stat it names sits at the OPPOSITE end of the engine's own tone;
 *   a middle rate, a thin sample, a missing rate or a tag the HUD does not measure never flags;
 * - only the general groups are read (a position split or the Versus You group is not the player);
 * - the HUD Notes tab shows the flag from the opponent's packet and writes nothing because of it;
 * - a note that is a colour alone opens in its colour, so Save there never erases it.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HudNotesTab } from '../../src/components/hud/HudNotesTab';
import { playerNotesService } from '../../src/services/PlayerNotesService';
import type { PlayerHudGroup, PlayerHudStat } from '../../src/services/playerHud/playerHudTypes';
import { HUD_STAT_RANGES, hudStatBand } from '../../src/services/playerHud/hudStatRanges';
import {
  STALE_READ_MIN_OPPORTUNITIES,
  staleNoteReadLine,
  staleNoteReads,
  TAG_EXPECTATIONS,
} from '../../src/services/notes/staleNoteRead';

const VIEWER = '11111111-1111-4111-8111-111111111111';
const TARGET = '22222222-2222-4222-8222-222222222222';

function stat(id: string, tone: PlayerHudStat['tone'], pct = 41, n = 230): PlayerHudStat {
  return { id, label: id === 'vpip' ? 'VPIP' : id.toUpperCase(), pct, n, tone, trend: null };
}
function groups(...stats: PlayerHudStat[]): PlayerHudGroup[] {
  const preflopIds = new Set(['vpip', 'pfr', 'threeBet', 'foldTo3Bet']);
  const postflopIds = new Set(['af', 'cbetFlop', 'foldToCbetFlop']);
  const showdownIds = new Set(['wtsd', 'wsd']);
  return [
    { id: 'preflop', label: 'Preflop', stats: stats.filter((s) => preflopIds.has(s.id)) },
    { id: 'postflop', label: 'Postflop', stats: stats.filter((s) => postflopIds.has(s.id)) },
    { id: 'showdown', label: 'Showdown', stats: stats.filter((s) => showdownIds.has(s.id)) },
  ];
}

describe('staleNoteReads', () => {
  it('flags Tight when VPIP reads high, with the numbers that disagree', () => {
    const reads = staleNoteReads(['Tight'], groups(stat('vpip', 'high')), 3);
    expect(reads).toEqual([
      {
        tag: 'Tight',
        statId: 'vpip',
        label: 'VPIP',
        pct: 41,
        n: 230,
        expected: 'low',
        tone: 'high',
      },
    ]);
    expect(staleNoteReadLine(reads[0])).toBe(
      'Tagged Tight, But VPIP Reads High At 41% Over 230 Chances'
    );
  });

  it('never flags a rate in the middle, or one that agrees', () => {
    expect(staleNoteReads(['Tight'], groups(stat('vpip', 'mid', 24)), 3)).toEqual([]);
    expect(staleNoteReads(['Tight'], groups(stat('vpip', 'low', 12)), 3)).toEqual([]);
    expect(staleNoteReads(['Loose'], groups(stat('vpip', 'high', 41)), 3)).toEqual([]);
  });

  it('needs a fair sample, a printed rate and each ranged stat minN (never firing at 20 <= n < 30 for VPIP)', () => {
    expect(staleNoteReads(['Tight'], groups(stat('vpip', 'high')), 1)).toEqual([]);
    // Thin sample between 20 and 29 on VPIP (minN = 30) must stay silent.
    for (const thinN of [STALE_READ_MIN_OPPORTUNITIES, 25, HUD_STAT_RANGES.vpip.minN - 1]) {
      expect(staleNoteReads(['Tight'], groups(stat('vpip', 'high', 41, thinN)), 3)).toEqual([]);
    }
    expect(
      staleNoteReads(
        ['Passive'],
        groups(stat('af', 'high', 60, STALE_READ_MIN_OPPORTUNITIES - 1)),
        3
      )
    ).toEqual([]);
    expect(staleNoteReads(['Tight'], groups({ ...stat('vpip', 'high'), pct: null }), 3)).toEqual(
      []
    );
    expect(staleNoteReads(['Tight'], groups({ ...stat('af', null) }), 3)).toEqual([]);
    expect(
      staleNoteReads(['Tight'], groups(stat('vpip', 'high', 41, HUD_STAT_RANGES.vpip.minN)), 2)
    ).toHaveLength(1);
  });

  it('agrees 100% with HUD_STAT_RANGES across every boundary and format-only tone: null packet', () => {
    // 29.0% VPIP prints "Normal" on the stat tile even if engine tone was 'high': never contradict the tile.
    expect(staleNoteReads(['Tight'], groups(stat('vpip', 'high', 29.0, 200)), 3)).toEqual([]);
    // Format-only packets (plo6/plo8/flh/flo8/pineapple/short_deck) carry tone: null and still flag via HUD_STAT_RANGES.
    expect(staleNoteReads(['Tight'], groups(stat('vpip', null, 42, 60)), 3)).toMatchObject([
      { tag: 'Tight', statId: 'vpip', label: 'VPIP', tone: 'high' },
    ]);

    const tagForStat: Record<string, { expectLow: string; expectHigh: string }> = {
      vpip: { expectLow: 'Tight', expectHigh: 'Loose' },
      pfr: { expectLow: 'Passive', expectHigh: 'Aggressive' },
    };
    for (const [id, range] of Object.entries(HUD_STAT_RANGES)) {
      const below = Number((range.low - 0.1).toFixed(1));
      const atLow = range.low;
      const atHigh = range.high;
      const above = Number((range.high + 0.1).toFixed(1));
      expect(hudStatBand({ id, pct: below, n: range.minN, tone: null }).tone).toBe('low');
      expect(hudStatBand({ id, pct: atLow, n: range.minN, tone: 'low' }).tone).toBe('mid');
      expect(hudStatBand({ id, pct: atHigh, n: range.minN, tone: 'high' }).tone).toBe('mid');
      expect(hudStatBand({ id, pct: above, n: range.minN, tone: null }).tone).toBe('high');
      expect(hudStatBand({ id, pct: above, n: range.minN - 1, tone: 'high' }).tone).toBeNull();

      const tags = tagForStat[id];
      if (tags) {
        expect(
          staleNoteReads([tags.expectHigh], groups(stat(id, null, below, range.minN)), 3)
        ).toHaveLength(1);
        expect(
          staleNoteReads([tags.expectHigh], groups(stat(id, 'low', atLow, range.minN)), 3)
        ).toEqual([]);
        expect(
          staleNoteReads([tags.expectLow], groups(stat(id, 'high', atHigh, range.minN)), 3)
        ).toEqual([]);
        expect(
          staleNoteReads([tags.expectLow], groups(stat(id, null, above, range.minN)), 3)
        ).toHaveLength(1);
        expect(
          staleNoteReads([tags.expectLow], groups(stat(id, 'high', above, range.minN - 1)), 3)
        ).toEqual([]);
      }
    }
  });

  it('flags Calls Too Much and Station on postflop Fold To C-Bet and showdown Went To Showdown', () => {
    for (const tag of ['Calls Too Much', 'Station'] as const) {
      const postflop = staleNoteReads([tag], groups(stat('foldToCbetFlop', null, 68, 40)), 3);
      expect(postflop).toEqual([
        {
          tag,
          statId: 'foldToCbetFlop',
          label: 'Fold To C-Bet',
          pct: 68,
          n: 40,
          expected: 'low',
          tone: 'high',
        },
      ]);
      const showdown = staleNoteReads([tag], groups(stat('wtsd', null, 18, 50)), 3);
      expect(showdown).toEqual([
        {
          tag,
          statId: 'wtsd',
          label: 'Went To Showdown',
          pct: 18,
          n: 50,
          expected: 'high',
          tone: 'low',
        },
      ]);
    }
  });

  it('judges aggression on AF, falling back to PFR when AF is absent', () => {
    expect(staleNoteReads(['Passive'], groups(stat('af', 'high', 60)), 3)[0]?.statId).toBe('af');
    expect(staleNoteReads(['Passive'], groups(stat('pfr', 'high', 30)), 3)[0]?.statId).toBe('pfr');
    expect(
      staleNoteReads(['Aggressive'], groups(stat('af', 'low', 10), stat('pfr', 'high')), 3)[0]
        ?.statId
    ).toBe('af');
  });

  it('reports one line per tag, the first contradicted expectation', () => {
    const reads = staleNoteReads(
      ['LAG', 'LAG'],
      groups(stat('vpip', 'low', 9), stat('af', 'low', 8)),
      3
    );
    expect(reads).toHaveLength(1);
    expect(reads[0].statId).toBe('vpip');
  });

  it('never judges a tag the HUD does not measure', () => {
    for (const tag of ['Shark', 'Bluffs', 'Value Heavy', 'Tilts Easy', 'Tricky']) {
      expect(TAG_EXPECTATIONS[tag]).toBeUndefined();
      expect(staleNoteReads([tag], groups(stat('vpip', 'high'), stat('af', 'low')), 3)).toEqual([]);
    }
  });

  it('reads only the general groups, never a position split or Versus You', () => {
    const only: PlayerHudGroup[] = [
      { id: 'position', label: 'Position', stats: [stat('vpip', 'high')] },
      { id: 'versusYou', label: 'Versus You', stats: [stat('vpip', 'high')] },
    ];
    expect(staleNoteReads(['Tight'], only, 3)).toEqual([]);
  });
});

describe('the HUD Notes tab', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the out-of-date flag from the packet and writes nothing because of it', async () => {
    vi.spyOn(playerNotesService, 'getNote').mockResolvedValue({
      note: 'Folds a lot',
      color: '#22c55e',
      tags: ['Tight'],
      handsPlayed: 0,
      lastSeen: null,
    });
    const save = vi.spyOn(playerNotesService, 'saveNote');
    render(
      <HudNotesTab
        viewerId={VIEWER}
        targetId={TARGET}
        targetName="RiverFox"
        groups={groups(stat('vpip', 'high'))}
        confidence={3}
      />
    );
    const flag = await screen.findByTestId('hud-note-stale-read');
    expect(flag.textContent).toContain('Your Read May Be Out Of Date');
    expect(flag.textContent).toContain('Tagged Tight, But VPIP Reads High At 41% Over 230 Chances');
    expect(save).not.toHaveBeenCalled();
    // Taking the tag off clears the flag at once.
    fireEvent.click(screen.getByRole('button', { name: 'Tight' }));
    expect(screen.queryByTestId('hud-note-stale-read')).toBeNull();
  });

  it('shows no flag without the packet', async () => {
    vi.spyOn(playerNotesService, 'getNote').mockResolvedValue({
      note: '',
      color: '#22c55e',
      tags: ['Tight'],
      handsPlayed: 0,
      lastSeen: null,
    });
    render(<HudNotesTab viewerId={VIEWER} targetId={TARGET} targetName="RiverFox" />);
    await screen.findByLabelText('Your Private Note On RiverFox');
    expect(screen.queryByTestId('hud-note-stale-read')).toBeNull();
  });

  it('opens a colour-only note in its colour, so Save keeps it', async () => {
    vi.spyOn(playerNotesService, 'getNote').mockResolvedValue({
      note: '',
      color: '#ef4444',
      tags: [],
      handsPlayed: 0,
      lastSeen: null,
    });
    const save = vi.spyOn(playerNotesService, 'saveNote').mockResolvedValue(undefined as never);
    render(<HudNotesTab viewerId={VIEWER} targetId={TARGET} targetName="RiverFox" />);
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: 'Red' }).getAttribute('aria-checked')).toBe('true')
    );
    fireEvent.change(screen.getByLabelText('Your Private Note On RiverFox'), {
      target: { value: 'Shoves the river' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Note' }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save).toHaveBeenCalledWith(VIEWER, TARGET, {
      text: 'Shoves the river',
      tags: [],
      colorLabel: 'red',
    });
  });
});
