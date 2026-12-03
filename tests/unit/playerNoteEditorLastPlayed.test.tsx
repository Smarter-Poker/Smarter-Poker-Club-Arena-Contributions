/**
 * THE EDITOR SAYS WHEN YOU LAST PLAYED THE PLAYER (2026-12-02).
 *
 * The single-note editor's quiet date line, "Noted Nov 27" or "Noted Nov 27,
 * Updated Dec 1", gains ", Last Played Dec 2" once the viewer has held a seat
 * at a table with the noted player (player_notes.last_seen_at, stamped by the
 * table). It reads that column in the same one read, prints nothing invented
 * when it is empty, and the line wraps on a phone instead of running off.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  mocks.single = { data: null, error: null };
  mocks.selects.length = 0;
  vi.clearAllMocks();
});

/** Noon local time, so the calendar day is the same in every time zone. */
const thisYear = new Date().getFullYear();
const day = (monthIndex: number, date: number) =>
  new Date(thisYear, monthIndex, date, 12).toISOString();

const note = (extra: Record<string, unknown>) => ({
  data: {
    id: 'note',
    notes: 'Slow Plays Sets',
    tags: [],
    color_label: 'none',
    created_at: day(2, 3),
    updated_at: day(4, 9),
    ...extra,
  },
  error: null,
});

describe('the editor date line', () => {
  it('adds Last Played when the viewer has sat with the player, from the one read', async () => {
    mocks.single = note({ last_seen_at: day(5, 2) });
    render(<PlayerNotesPanel targetUserId="villain" targetName="Villain" />);
    await screen.findByDisplayValue('Slow Plays Sets');
    expect(screen.getByTestId('note-dates')).toHaveTextContent(
      'Noted Mar 3, Updated May 9, Last Played Jun 2'
    );
    expect(mocks.selects).toHaveLength(1);
    expect(mocks.selects[0]).toContain('last_seen_at');
  });

  it('adds it to a note never updated on another day', async () => {
    mocks.single = note({ updated_at: day(2, 3), last_seen_at: day(5, 2) });
    render(<PlayerNotesPanel targetUserId="villain" targetName="Villain" />);
    await screen.findByDisplayValue('Slow Plays Sets');
    expect(screen.getByTestId('note-dates')).toHaveTextContent('Noted Mar 3, Last Played Jun 2');
  });

  it.each([null, undefined, 'not a date'])(
    'prints no Last Played for last_seen_at %s',
    async (lastSeen) => {
      mocks.single = note({ last_seen_at: lastSeen });
      render(<PlayerNotesPanel targetUserId="villain" targetName="Villain" />);
      await screen.findByDisplayValue('Slow Plays Sets');
      expect(screen.getByTestId('note-dates')).toHaveTextContent('Noted Mar 3, Updated May 9');
      expect(screen.getByTestId('note-dates').textContent).not.toContain('Last Played');
    }
  );

  it('prints no line at all for a player with no note yet', async () => {
    render(<PlayerNotesPanel targetUserId="villain" targetName="Villain" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Note' })).toBeEnabled());
    expect(screen.queryByTestId('note-dates')).toBeNull();
  });

  it('the line wraps at phone width instead of running off', () => {
    const css = readFileSync(
      join(process.cwd(), 'src/components/gameplay/PlayerNotesPanel.module.css'),
      'utf8'
    );
    const quiet = css.slice(css.indexOf('.quiet {'), css.indexOf('}', css.indexOf('.quiet {')));
    expect(quiet).toContain('overflow-wrap: anywhere;');
    expect(quiet).not.toMatch(/white-space:\s*nowrap/);
  });
});
