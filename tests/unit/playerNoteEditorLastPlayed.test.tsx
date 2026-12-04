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

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  mocks.single = { data: null, error: null };
  mocks.selects.length = 0;
  mocks.orders.length = 0;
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
