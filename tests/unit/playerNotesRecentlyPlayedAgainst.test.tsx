/**
 * THE NOTES LIBRARY: RECENTLY PLAYED AGAINST (2026-12-02)
 *
 *  - a third sort, "Recently Played Against": most recently seated with
 *    first, players never seated with last, most recently updated first among
 *    equals; the two existing sorts are unchanged;
 *  - each card prints a quiet "Last Played Dec 2" when that date exists, and
 *    nothing when it does not;
 *  - the choice is remembered with the same preference as the other two.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

type SingleRead = { data: Record<string, unknown> | null; error: { message: string } | null };

const mocks = vi.hoisted(() => ({
  single: { data: null, error: null } as SingleRead,
  list: [] as Array<Record<string, unknown>>,
  profiles: [] as Array<Record<string, unknown>>,
  selects: [] as string[],
  orders: [] as unknown[][],
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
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

/* The panel now reads and writes through the notes service and the paged
   library read (2026-12-03), so this suite answers real queries from an
   in-memory table instead of one fixed reply per builder method. The
   fixtures below are unchanged: `single` is the viewer's note on "villain",
   `list` is the library, `profiles` are the names. */
vi.mock('../../src/lib/supabase', async () => {
  const { createFakeDb, fakeSupabase } = await import('../support/notesFakeDb');
  const db = createFakeDb();
  const client = fakeSupabase(db);
  db.missing.add('player_note_revisions');
  return {
    supabase: {
      from: (table: string) => {
        db.tables.player_notes = [
          ...mocks.list.map((row) => ({ user_id: 'me', last_seen_at: null, ...row })),
          ...(mocks.single.data
            ? [{ user_id: 'me', target_user_id: 'villain', ...mocks.single.data }]
            : []),
        ];
        db.tables.profiles = mocks.profiles;
        db.fail = (call) => {
          if (call.table !== 'player_notes') return null;
          if (call.op === 'select') {
            mocks.selects.push(call.columns ?? '');
            mocks.orders.push(...call.order);
            return call.filters.includes('target_user_id=eq.villain') ? mocks.single.error : null;
          }
          return null;
        };
        return client.from(table);
      },
    },
  };
});

import PlayerNotesPanel from '../../src/components/gameplay/PlayerNotesPanel';
import { formatLastPlayed } from '../../src/utils/playerNoteDates';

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
  mocks.orders.length = 0;
  vi.clearAllMocks();
});

describe('formatLastPlayed', () => {
  it('prints the day, the year only when it is not this one, and nothing without a date', () => {
    expect(formatLastPlayed(day(2026, 11, 2), NOW)).toBe('Last Played Dec 2');
    expect(formatLastPlayed(day(2025, 11, 2), NOW)).toBe('Last Played Dec 2, 2025');
    expect(formatLastPlayed(null, NOW)).toBe('');
    expect(formatLastPlayed(undefined, NOW)).toBe('');
    expect(formatLastPlayed('not a date', NOW)).toBe('');
  });
});

describe('the Notes Library: Recently Played Against', () => {
  const seed = () => {
    // Newest first, as the read orders them.
    mocks.list = [
      {
        id: 'n1',
        target_user_id: 'u-zed',
        notes: 'Bluffs Rivers',
        tags: [],
        color_label: 'red',
        updated_at: day(thisYear, 5, 5),
        last_seen_at: null,
      },
      {
        id: 'n2',
        target_user_id: 'u-amy',
        notes: 'Folds To Pressure',
        tags: [],
        color_label: 'none',
        updated_at: day(thisYear, 5, 4),
        last_seen_at: day(thisYear, 6, 1),
      },
      {
        id: 'n3',
        target_user_id: 'u-mike',
        notes: 'Calls Wide',
        tags: [],
        color_label: 'none',
        updated_at: day(thisYear, 5, 3),
        last_seen_at: day(thisYear, 6, 9),
      },
      {
        id: 'n4',
        target_user_id: 'u-bo',
        notes: 'Three Bets Light',
        tags: [],
        color_label: 'none',
        updated_at: day(thisYear, 5, 2),
        last_seen_at: day(thisYear, 6, 9),
      },
      {
        id: 'n5',
        target_user_id: 'u-cy',
        notes: 'Never Seen Again',
        tags: [],
        color_label: 'none',
        updated_at: day(thisYear, 5, 1),
      },
    ];
    mocks.profiles = [
      { id: 'u-zed', username: 'Zed' },
      { id: 'u-amy', username: 'amy' },
      { id: 'u-mike', username: 'Mike' },
      { id: 'u-bo', username: 'Bo' },
      { id: 'u-cy', username: 'Cy' },
    ];
  };
  const names = () =>
    screen
      .getAllByRole('button', { name: /^Delete Note On / })
      .map((button) => button.getAttribute('aria-label')!.replace('Delete Note On ', ''));
  const sortButtons = () => ({
    recent: screen.getByRole('button', { name: 'Recently Updated' }),
    byName: screen.getByRole('button', { name: 'Name (A To Z)' }),
    played: screen.getByRole('button', { name: 'Recently Played Against' }),
  });

  it('reads last_seen_at with the one page read, still ordered newest updated first', async () => {
    seed();
    render(<PlayerNotesPanel />);
    await screen.findByText('Zed');
    expect(mocks.selects).toHaveLength(1);
    expect(mocks.selects[0].split(',').map((column) => column.trim())).toEqual([
      'id',
      'target_user_id',
      'notes',
      'tags',
      'color_label',
      'updated_at',
      'last_seen_at',
    ]);
    // Newest updated first, the note id as the tie-break that keeps a page
    // from repeating or skipping a row (2026-12-03: the database sorts).
    expect(mocks.orders).toEqual([
      ['updated_at', { ascending: false }],
      ['id', { ascending: true }],
    ]);
  });

  it('asks the database for the played order: last seen first, never-played last, then newest', async () => {
    seed();
    render(<PlayerNotesPanel />);
    await screen.findByText('Zed');
    mocks.orders.length = 0;
    fireEvent.click(sortButtons().played);
    await waitFor(() => expect(names()).toEqual(['Mike', 'Bo', 'amy', 'Zed', 'Cy']));
    expect(mocks.orders).toEqual([
      ['last_seen_at', { ascending: false, nullsFirst: false }],
      ['updated_at', { ascending: false }],
      ['id', { ascending: true }],
    ]);
  });

  it('sorts by last played, never-played last, most recently updated first among equals', async () => {
    seed();
    render(<PlayerNotesPanel />);
    await screen.findByText('Zed');
    const { recent, byName, played } = sortButtons();
    expect(recent).toHaveAttribute('aria-pressed', 'true');
    expect(played).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(names()).toEqual(['Zed', 'amy', 'Mike', 'Bo', 'Cy']));

    fireEvent.click(played);
    expect(played).toHaveAttribute('aria-pressed', 'true');
    expect(recent).toHaveAttribute('aria-pressed', 'false');
    expect(byName).toHaveAttribute('aria-pressed', 'false');
    // Mike and Bo were last played the same day: Mike's note is the newer.
    // Zed and Cy were never played against: Zed's note is the newer.
    await waitFor(() => expect(names()).toEqual(['Mike', 'Bo', 'amy', 'Zed', 'Cy']));

    // The two existing sorts are what they were.
    fireEvent.click(byName);
    await waitFor(() => expect(names()).toEqual(['amy', 'Bo', 'Cy', 'Mike', 'Zed']));
    fireEvent.click(recent);
    await waitFor(() => expect(names()).toEqual(['Zed', 'amy', 'Mike', 'Bo', 'Cy']));
  });

  it('prints a quiet Last Played line on a card that has the date and none on one that does not', async () => {
    seed();
    render(<PlayerNotesPanel />);
    await screen.findByText('Zed');
    const lines = screen.getAllByTestId('note-last-played');
    expect(lines.map((line) => line.textContent)).toEqual([
      'Last Played Jul 1',
      'Last Played Jul 9',
      'Last Played Jul 9',
    ]);
    for (const line of lines) {
      expect(line.className).toContain('quiet');
      expect(line.className).toContain('sc-ink--muted');
      expect(line.textContent).not.toContain('\u2014');
    }
    const card = (name: string) =>
      screen.getByText(name).closest('[class*="noteCard"]') as HTMLElement;
    expect(within(card('amy')).getByTestId('note-last-played')).toHaveTextContent(
      'Last Played Jul 1'
    );
    expect(within(card('Zed')).queryByTestId('note-last-played')).toBeNull();
    expect(within(card('Cy')).queryByTestId('note-last-played')).toBeNull();
  });

  it('remembers Recently Played Against the next time the library opens', async () => {
    seed();
    const first = render(<PlayerNotesPanel />);
    await screen.findByText('Zed');
    fireEvent.click(sortButtons().played);
    first.unmount();
    render(<PlayerNotesPanel />);
    await screen.findByText('Zed');
    expect(sortButtons().played).toHaveAttribute('aria-pressed', 'true');
    expect(sortButtons().recent).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(names()).toEqual(['Mike', 'Bo', 'amy', 'Zed', 'Cy']));
  });
});
