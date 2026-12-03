/**
 * THE NOTE EDITOR'S QUIET LINES AND THE LIBRARY'S ORDER (2026-12-02)
 *
 *  - the editor prints when a note was written, and when it was last changed
 *    if that was a different day; the year only when it is not this year;
 *  - the editor and the Notes Library both say who can see a note;
 *  - the library names each opponent, finds them by name, and sorts by
 *    "Recently Updated" or "Name (A To Z)", remembering the choice.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

type SingleRead = { data: Record<string, unknown> | null; error: { message: string } | null };

const mocks = vi.hoisted(() => ({
  single: { data: null, error: null } as SingleRead,
  list: [] as Array<Record<string, unknown>>,
  profiles: [] as Array<Record<string, unknown>>,
  selects: [] as string[],
  toast: { error: vi.fn(), success: vi.fn() },
  save: vi.fn().mockResolvedValue({ error: null }),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'me' } }),
}));

vi.mock('../../src/hooks/useStaggerAnimation', () => ({
  useStaggerAnimation: () => ({ style: () => ({}) }),
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => mocks.toast,
}));

vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

vi.mock('../../src/utils/playerDisplayName', () => ({
  PLAYER_NAME_COLUMNS: 'username',
  playerDisplayName: (profile?: { username?: string } | null) => profile?.username || 'Player',
}));

vi.mock('../../src/services/PlayerNotesService', () => ({
  NOTE_COLORS: [{ name: 'Default', value: 'none', hex: '#6b7280' }],
  PLAYER_TAGS: ['Aggressive'],
  LABEL_TO_HEX: { none: '#6b7280', red: '#ef4444' },
  playerNotesService: {
    clearCache: vi.fn(),
    notifyChanged: vi.fn(),
    deleteNote: vi.fn(),
    subscribe: () => () => {},
  },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const builder: Record<string, any> = {};
      builder.select = (columns: string) => {
        if (table === 'player_notes') mocks.selects.push(columns);
        return builder;
      };
      builder.eq = () => builder;
      builder.maybeSingle = () => Promise.resolve(mocks.single);
      builder.order = () => Promise.resolve({ data: mocks.list, error: null });
      builder.in = () => Promise.resolve({ data: mocks.profiles, error: null });
      builder.upsert = (...args: unknown[]) => mocks.save(...args);
      builder.delete = () => builder;
      return builder;
    },
  },
}));

import PlayerNotesPanel from '../../src/components/gameplay/PlayerNotesPanel';
import { formatNoteDate, formatNotedLine } from '../../src/utils/playerNoteDates';

/** Noon local time, so the calendar day is the same in every time zone. */
const day = (year: number, monthIndex: number, date: number, hour = 12) =>
  new Date(year, monthIndex, date, hour).toISOString();
const NOW = new Date(2026, 11, 2, 12);
const thisYear = new Date().getFullYear();

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  mocks.single = { data: null, error: null };
  mocks.list = [];
  mocks.profiles = [];
  mocks.selects.length = 0;
  vi.clearAllMocks();
});

describe('the note date line', () => {
  it('formats created only, created and updated, and the year only when it is not this one', () => {
    expect(formatNotedLine(day(2026, 10, 27), day(2026, 10, 27, 18), NOW)).toBe('Noted Nov 27');
    expect(formatNotedLine(day(2026, 10, 27), null, NOW)).toBe('Noted Nov 27');
    expect(formatNotedLine(day(2026, 10, 27), day(2026, 11, 1), NOW)).toBe(
      'Noted Nov 27, Updated Dec 1'
    );
    expect(formatNotedLine(day(2025, 10, 27), day(2026, 11, 1), NOW)).toBe(
      'Noted Nov 27, 2025, Updated Dec 1'
    );
    expect(formatNotedLine(day(2025, 10, 27), day(2025, 11, 1), NOW)).toBe(
      'Noted Nov 27, 2025, Updated Dec 1, 2025'
    );
    expect(formatNoteDate(day(2026, 0, 5), NOW)).toBe('Jan 5');
  });

  it('prints nothing rather than an invented date', () => {
    expect(formatNotedLine(null, day(2026, 11, 1), NOW)).toBe('');
    expect(formatNotedLine(undefined, undefined, NOW)).toBe('');
    expect(formatNotedLine('not a date', null, NOW)).toBe('');
    expect(formatNotedLine(day(2026, 10, 27), 'not a date', NOW)).toBe('Noted Nov 27');
  });

  it('the editor loads the dates with its one note read and prints the line', async () => {
    mocks.single = {
      data: {
        id: 'note',
        notes: 'Slow Plays Sets',
        tags: [],
        color_label: 'none',
        created_at: day(thisYear, 2, 3),
        updated_at: day(thisYear, 4, 9),
      },
      error: null,
    };
    render(<PlayerNotesPanel targetUserId="villain" targetName="Villain" />);
    await screen.findByDisplayValue('Slow Plays Sets');
    expect(screen.getByTestId('note-dates')).toHaveTextContent('Noted Mar 3, Updated May 9');
    expect(mocks.selects).toHaveLength(1);
    expect(mocks.selects[0]).toContain('created_at');
    expect(mocks.selects[0]).toContain('updated_at');
  });

  it('prints no date line for a player with no note, or when the note cannot be read', async () => {
    const first = render(<PlayerNotesPanel targetUserId="villain" targetName="Villain" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Note' })).toBeEnabled());
    expect(screen.queryByTestId('note-dates')).toBeNull();
    first.unmount();
    mocks.single = { data: null, error: { message: 'offline' } };
    render(<PlayerNotesPanel targetUserId="villain" targetName="Villain" />);
    await screen.findByText('Player Note Could Not Be Loaded.');
    expect(screen.queryByTestId('note-dates')).toBeNull();
  });
});

describe('the privacy line', () => {
  it('is in the editor', async () => {
    render(<PlayerNotesPanel targetUserId="villain" targetName="Villain" />);
    expect(await screen.findByText('Only You Can See Your Notes')).toBeInTheDocument();
  });

  it('is in the Notes Library', async () => {
    render(<PlayerNotesPanel />);
    expect(await screen.findByText('Only You Can See Your Notes')).toBeInTheDocument();
    expect(screen.getByText('Notes Library')).toBeInTheDocument();
  });
});

describe('the Notes Library: name and order', () => {
  const seed = () => {
    // Newest first, as the read orders them.
    mocks.list = [
      {
        id: 'n1',
        target_user_id: 'u-zed',
        notes: 'Bluffs Rivers',
        tags: [],
        color_label: 'red',
        updated_at: day(thisYear, 5, 3),
      },
      {
        id: 'n2',
        target_user_id: 'u-amy',
        notes: 'Folds To Pressure',
        tags: ['Aggressive'],
        color_label: 'none',
        updated_at: day(thisYear, 5, 2),
      },
      {
        id: 'n3',
        target_user_id: 'u-mike',
        notes: null,
        tags: [],
        color_label: 'none',
        updated_at: day(thisYear, 5, 1),
      },
    ];
    mocks.profiles = [
      { id: 'u-zed', username: 'Zed' },
      { id: 'u-amy', username: 'amy' },
      { id: 'u-mike', username: 'Mike' },
    ];
  };
  const names = () =>
    screen
      .getAllByRole('button', { name: /^Delete Note On / })
      .map((button) => button.getAttribute('aria-label')!.replace('Delete Note On ', ''));

  it("each card leads with the opponent's current table name", async () => {
    seed();
    render(<PlayerNotesPanel />);
    const name = await screen.findByText('Zed');
    expect(name.className).toContain('targetName');
    expect(name.className).toContain('sc-ink--silver');
  });

  it('sorts by Recently Updated by default and by Name (A To Z) on request', async () => {
    seed();
    render(<PlayerNotesPanel />);
    await screen.findByText('Zed');
    const recent = screen.getByRole('button', { name: 'Recently Updated' });
    const byName = screen.getByRole('button', { name: 'Name (A To Z)' });
    expect(recent).toHaveAttribute('aria-pressed', 'true');
    expect(byName).toHaveAttribute('aria-pressed', 'false');
    expect(names()).toEqual(['Zed', 'amy', 'Mike']);
    fireEvent.click(byName);
    expect(byName).toHaveAttribute('aria-pressed', 'true');
    expect(recent).toHaveAttribute('aria-pressed', 'false');
    // Case does not decide the order.
    expect(names()).toEqual(['amy', 'Mike', 'Zed']);
    fireEvent.click(recent);
    expect(names()).toEqual(['Zed', 'amy', 'Mike']);
  });

  it('remembers the chosen order the next time the library opens', async () => {
    seed();
    const first = render(<PlayerNotesPanel />);
    await screen.findByText('Zed');
    fireEvent.click(screen.getByRole('button', { name: 'Name (A To Z)' }));
    first.unmount();
    render(<PlayerNotesPanel />);
    await screen.findByText('Zed');
    expect(screen.getByRole('button', { name: 'Name (A To Z)' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(names()).toEqual(['amy', 'Mike', 'Zed']);
  });

  it('finds a note by the opponent name, and a colour-only note does not break the search', async () => {
    seed();
    render(<PlayerNotesPanel />);
    await screen.findByText('Zed');
    fireEvent.change(screen.getByPlaceholderText('Search Notes...'), { target: { value: 'mik' } });
    await act(async () => {});
    expect(names()).toEqual(['Mike']);
  });
});
