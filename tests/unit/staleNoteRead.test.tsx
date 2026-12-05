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
  return [
    { id: 'preflop', label: 'Preflop', stats: stats.filter((s) => s.id !== 'af') },
    { id: 'postflop', label: 'Postflop', stats: stats.filter((s) => s.id === 'af') },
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
    expect(staleNoteReads(['Tight'], groups(stat('vpip', 'mid')), 3)).toEqual([]);
    expect(staleNoteReads(['Tight'], groups(stat('vpip', 'low', 12)), 3)).toEqual([]);
    expect(staleNoteReads(['Loose'], groups(stat('vpip', 'high')), 3)).toEqual([]);
  });

  it('needs a fair sample, a printed rate and enough chances', () => {
    expect(staleNoteReads(['Tight'], groups(stat('vpip', 'high')), 1)).toEqual([]);
    expect(
      staleNoteReads(
        ['Tight'],
        groups(stat('vpip', 'high', 41, STALE_READ_MIN_OPPORTUNITIES - 1)),
        3
      )
    ).toEqual([]);
    expect(staleNoteReads(['Tight'], groups({ ...stat('vpip', 'high'), pct: null }), 3)).toEqual(
      []
    );
    expect(staleNoteReads(['Tight'], groups({ ...stat('vpip', null) }), 3)).toEqual([]);
    expect(
      staleNoteReads(['Tight'], groups(stat('vpip', 'high', 41, STALE_READ_MIN_OPPORTUNITIES)), 2)
    ).toHaveLength(1);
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
