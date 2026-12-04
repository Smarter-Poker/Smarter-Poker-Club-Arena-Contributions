/**
 * THE NOTES LIBRARY READS A PAGE, NOT THE WHOLE LIBRARY (2026-12-03)
 *
 * The library used to read every note in one query, then search and sort in
 * the browser. It now reads fifty at a time: the database sorts and searches,
 * "Show More" adds the next page under the ones already shown, the pill shows
 * how many notes the player holds in all, and Export and Import live at the
 * foot of the list.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ db: null as null | import('../support/notesFakeDb').FakeDb }));
vi.mock('../../src/lib/supabase', async () => {
  const { createFakeDb, fakeSupabase } = await import('../support/notesFakeDb');
  fake.db = createFakeDb();
  return { supabase: fakeSupabase(fake.db) };
});
const mocks = vi.hoisted(() => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
  download: vi.fn((..._args: unknown[]) => true),
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: ME } }) }));
vi.mock('../../src/hooks/useStaggerAnimation', () => ({
  useStaggerAnimation: () => ({ style: () => ({}) }),
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/utils/playerDisplayName', () => ({
  PLAYER_NAME_COLUMNS: 'username',
  playerDisplayName: (profile?: { username?: string } | null) => profile?.username || 'Player',
}));
vi.mock('../../src/services/notes/playerNotesTransfer', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/services/notes/playerNotesTransfer')>();
  return { ...actual, downloadNotesFile: (...args: unknown[]) => mocks.download(...args) };
});

import PlayerNotesPanel from '../../src/components/gameplay/PlayerNotesPanel';
import { playerNotesService } from '../../src/services/PlayerNotesService';
import {
  LIBRARY_PAGE_SIZE,
  readLibraryPage,
  searchFilter,
} from '../../src/services/notes/playerNotesLibrary';

const ME = vi.hoisted(() => '11111111-1111-4111-8111-111111111111') as string;
const db = () => fake.db!;
const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const at = (minutes: number) => new Date(Date.UTC(2026, 10, 1) + minutes * 60_000).toISOString();

/** Note 1 is the most recently updated. Names run the other way: Player 001 is the oldest. */
const seed = (count: number) => {
  db().tables.player_notes = Array.from({ length: count }, (_, index) => {
    const n = index + 1;
    return {
      id: `note-${String(n).padStart(4, '0')}`,
      user_id: ME,
      target_user_id: id(n),
      notes: n % 10 === 0 ? 'Bluffs Rivers When Checked To' : `Read ${n}`,
      tags: n % 25 === 0 ? ['Value Heavy'] : [],
      color_label: 'none',
      updated_at: at(count - n),
      last_seen_at: n % 4 === 0 ? at(n) : null,
    };
  });
  db().tables.profiles = Array.from({ length: count }, (_, index) => ({
    id: id(index + 1),
    username: `Player ${String(count - index).padStart(3, '0')}`,
  }));
  // Rows that must never appear: another viewer's note, and a live (no id) note.
  db().tables.player_notes.push(
    {
      id: 'theirs',
      user_id: 'someone-else',
      target_user_id: id(1),
      notes: 'Not Mine',
      tags: [],
      color_label: 'none',
      updated_at: at(9999),
      last_seen_at: null,
    },
    {
      id: 'live',
      user_id: ME,
      target_user_id: null,
      notes: 'A Live Read',
      tags: [],
      color_label: 'none',
      updated_at: at(9998),
      last_seen_at: null,
    }
  );
};
const cards = () =>
  screen
    .queryAllByRole('button', { name: /^Delete Note On / })
    .map((button) => button.getAttribute('aria-label')!.replace('Delete Note On ', ''));
const pageReads = () =>
  db().calls.filter(
    (call) => call.table === 'player_notes' && call.columns?.startsWith('id, target_user_id')
  );
const pill = () => document.querySelector('.sc__pill')?.textContent?.trim();
const typeSearch = async (value: string) => {
  fireEvent.change(screen.getByPlaceholderText('Search Notes...'), { target: { value } });
  // The search waits for the player to pause before asking the database.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 320));
  });
};

beforeEach(() => {
  db().reset();
  playerNotesService.clearCache();
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe('the library pages', () => {
  it('reads fifty of 137, never the whole library, and the pill is the true total', async () => {
    seed(137);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 50 Of 137');
    expect(cards()).toHaveLength(LIBRARY_PAGE_SIZE);
    expect(pill()).toBe('137 Notes');
    const [read] = pageReads();
    expect(pageReads()).toHaveLength(1);
    expect(read.range).toEqual([0, 49]);
    expect(read.filters).toEqual([`user_id=eq.${ME}`, 'target_user_id=not.is.null']);
    // Fifty names were asked for, not 137.
    const names = db().calls.filter((call) => call.table === 'profiles');
    expect(names).toHaveLength(1);
    expect(names[0].filters[0].split(',')).toHaveLength(50);
    expect(screen.queryByText('Not Mine')).toBeNull();
    expect(screen.queryByText('A Live Read')).toBeNull();
  });

  it('Show More adds the next page under the ones shown, and goes away at the end', async () => {
    seed(137);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 50 Of 137');
    const firstPage = cards();
    fireEvent.click(screen.getByRole('button', { name: 'Show More' }));
    await screen.findByText('Showing 100 Of 137');
    expect(cards().slice(0, 50)).toEqual(firstPage);
    expect(new Set(cards()).size).toBe(100);
    expect(pageReads().at(-1)!.range).toEqual([50, 99]);
    fireEvent.click(screen.getByRole('button', { name: 'Show More' }));
    await screen.findByText('Showing 137 Of 137');
    expect(cards()).toHaveLength(137);
    expect(screen.queryByRole('button', { name: 'Show More' })).toBeNull();
  });

  it('a library that fits one page shows no Show More', async () => {
    seed(3);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 3 Of 3');
    expect(screen.queryByRole('button', { name: 'Show More' })).toBeNull();
    expect(pill()).toBe('3 Notes');
  });

  it('a page that cannot be read says so and keeps what is shown', async () => {
    seed(60);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 50 Of 60');
    db().fail = (call) => (call.range?.[0] === 50 ? { message: 'offline' } : null);
    fireEvent.click(screen.getByRole('button', { name: 'Show More' }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        'More Notes Could Not Be Loaded. Please Try Again.'
      )
    );
    expect(cards()).toHaveLength(50);
    expect(screen.getByRole('button', { name: 'Show More' })).toBeEnabled();
  });

  it('a first read that fails is an error, never an empty library', async () => {
    seed(5);
    db().fail = (call) => (call.table === 'player_notes' ? { message: 'offline' } : null);
    render(<PlayerNotesPanel onClose={() => {}} />);
    expect(
      await screen.findByText('Player Notes Could Not Be Loaded. Close And Try Again.')
    ).toBeTruthy();
    expect(screen.queryByText('No Notes Yet')).toBeNull();
  });
});

describe('the database sorts', () => {
  it('Recently Updated and Recently Played Against are an ORDER BY, paged', async () => {
    seed(137);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 50 Of 137');
    expect(cards()[0]).toBe('Player 137');
    expect(pageReads()[0].order).toEqual([
      ['updated_at', { ascending: false }],
      ['id', { ascending: true }],
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Recently Played Against' }));
    // Note 136 was played against most recently; never-played notes come last.
    await waitFor(() => expect(cards()[0]).toBe('Player 002'));
    const played = pageReads().at(-1)!;
    expect(played.order).toEqual([
      ['last_seen_at', { ascending: false, nullsFirst: false }],
      ['updated_at', { ascending: false }],
      ['id', { ascending: true }],
    ]);
    expect(played.range).toEqual([0, 49]);
    expect(cards()).toHaveLength(50);
    // 34 of the 137 were ever played against: all of them lead the first page.
    expect(screen.getAllByTestId('note-last-played')).toHaveLength(34);
  });

  it('Name (A To Z) orders the whole library by name and still reads one page of text', async () => {
    seed(137);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 50 Of 137');
    fireEvent.click(screen.getByRole('button', { name: 'Name (A To Z)' }));
    await waitFor(() => expect(cards()[0]).toBe('Player 001'));
    expect(cards()).toEqual(
      Array.from({ length: 50 }, (_, index) => `Player ${String(index + 1).padStart(3, '0')}`)
    );
    // The names came from an ids-only read; the note text for fifty ids only.
    const index = db().calls.find(
      (call) => call.table === 'player_notes' && call.columns === 'target_user_id'
    )!;
    expect(index.limit).toBe(5000);
    const page = pageReads().at(-1)!;
    expect(page.filters.at(-1)!.split(',')).toHaveLength(50);
    fireEvent.click(screen.getByRole('button', { name: 'Show More' }));
    await screen.findByText('Showing 100 Of 137');
    expect(cards()[99]).toBe('Player 100');
  });
});

describe('the database searches', () => {
  it('finds text beyond the first page, and the pill stays the true total', async () => {
    seed(137);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 50 Of 137');
    await typeSearch('bluffs rivers');
    await screen.findByText('Showing 13 Of 13');
    expect(cards()).toHaveLength(13);
    expect(cards()).toContain('Player 008'); // note 130, far past page one
    expect(pill()).toBe('137 Notes');
    const read = pageReads().at(-1)!;
    expect(read.filters.at(-1)).toMatch(/^or=\(notes\.ilike\."%bluffs rivers%"/);
    expect(read.range).toEqual([0, 49]);
  });

  it('finds a note by the opponent name and by a tag', async () => {
    seed(137);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 50 Of 137');
    await typeSearch('player 00');
    await screen.findByText('Showing 9 Of 9');
    expect(new Set(cards())).toEqual(
      new Set(Array.from({ length: 9 }, (_, index) => `Player 00${index + 1}`))
    );
    await typeSearch('value h');
    await screen.findByText('Showing 5 Of 5');
    await typeSearch('nothing matches this');
    expect(await screen.findByText('No Matching Notes')).toBeTruthy();
    expect(pill()).toBe('137 Notes');
  });

  it('one keystroke is not one query: the search waits for a pause', async () => {
    seed(20);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 20 Of 20');
    const before = pageReads().length;
    const input = screen.getByPlaceholderText('Search Notes...');
    for (const value of ['r', 're', 'rea', 'read']) fireEvent.change(input, { target: { value } });
    expect(pageReads().length).toBe(before);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 320));
    });
    await waitFor(() => expect(pageReads().length).toBe(before + 1));
  });

  it('what the player types can never end or widen the filter', () => {
    expect(searchFilter('50%_off\\', null)).toBe('notes.ilike."%50\\\\%\\\\_off\\\\\\\\%"');
    const hostile = searchFilter('a",user_id.neq.x,(', null);
    // One quoted value: the quote is escaped, so the comma and the bracket
    // after it are text to match, not another condition.
    expect(hostile).toBe('notes.ilike."%a\\",user\\\\_id.neq.x,(%"');
    expect(
      searchFilter(
        'fish',
        new Map([
          [id(1), 'BigFish'],
          [id(2), 'Shark'],
        ])
      )
    ).toBe(`notes.ilike."%fish%",tags.ov.{"Fish"},target_user_id.in.(${id(1)})`);
  });

  it('the page read asks only for the viewer own notes on players', async () => {
    seed(4);
    const page = await readLibraryPage(ME, {
      sort: 'updated',
      search: '',
      offset: 0,
      limit: 2,
      names: null,
    });
    expect(page.matched).toBe(4);
    expect(page.notes.map((note) => note.id)).toEqual(['note-0001', 'note-0002']);
  });
});

describe('the library follows its notes without losing its place', () => {
  it('a changed note re-reads what is shown, not just the first page', async () => {
    seed(137);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 50 Of 137');
    fireEvent.click(screen.getByRole('button', { name: 'Show More' }));
    await screen.findByText('Showing 100 Of 137');
    await act(async () => {
      await playerNotesService.deleteNote(ME, id(60));
    });
    await screen.findByText('Showing 100 Of 136');
    expect(pageReads().at(-1)!.range).toEqual([0, 99]);
    expect(pill()).toBe('136 Notes');
  });

  it('Delete removes the note through the one writer', async () => {
    seed(3);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 3 Of 3');
    fireEvent.click(screen.getByRole('button', { name: 'Delete Note On Player 003' }));
    await screen.findByText('Showing 2 Of 2');
    const removal = db().calls.find((call) => call.op === 'delete')!;
    expect(removal.filters).toEqual([`user_id=eq.${ME}`, `target_user_id=eq.${id(1)}`]);
    expect(pill()).toBe('2 Notes');
  });
});

describe('export and import at the foot of the library', () => {
  it('Export hands every note to the download, not just the page shown', async () => {
    seed(137);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 50 Of 137');
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    const file = mocks.download.mock.calls[0][0];
    expect(file.format).toBe('smarter-poker-player-notes');
    expect(file.notes).toHaveLength(137);
    expect(mocks.toast.success).toHaveBeenCalledWith('137 Notes Exported');
  });

  it('a file that could not be handed over says so, and never claims an export', async () => {
    seed(3);
    mocks.download.mockReturnValueOnce(false);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 3 Of 3');
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        'Your Notes Could Not Be Exported. Please Try Again.'
      )
    );
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });

  it('the file goes through the one door for files, so the native app gets its share sheet', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(
      `${process.cwd()}/src/services/notes/playerNotesTransfer.ts`,
      'utf8'
    );
    expect(source).toContain("import { downloadBlob } from '../../utils/downloadCsv';");
    expect(source).toContain('return downloadBlob(name, blob);');
    expect(source).not.toMatch(/\.download\s*=/);
  });

  it('Export is not offered to a player with no notes; Import is', async () => {
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('No Notes Yet');
    expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled();
  });

  const choose = (contents: string) => {
    const input = screen.getByLabelText('Choose A Notes File To Import') as HTMLInputElement;
    const file = new File([contents], 'notes.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => contents });
    fireEvent.change(input, { target: { files: [file] } });
  };

  it('an invalid file is refused with a clear toast and nothing is written', async () => {
    seed(2);
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 2 Of 2');
    choose('{"hello":"world"}');
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        'This File Is Not A Smarter Poker Notes Export. Nothing Was Imported.'
      )
    );
    choose('not json at all');
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledTimes(2));
    expect(db().calls.filter((call) => call.op !== 'select')).toEqual([]);
  });

  it('a valid file is imported, the list reads once afterwards and says what happened', async () => {
    seed(2);
    db().tables.profiles.push({ id: id(50), username: 'Newcomer' });
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Showing 2 Of 2');
    const readsBefore = pageReads().length;
    choose(
      JSON.stringify({
        format: 'smarter-poker-player-notes',
        version: 1,
        notes: [
          { targetUserId: id(50), text: 'Brand New', tags: ['Fish'], colorLabel: 'green' },
          { targetUserId: id(51), text: 'First Of Two New', tags: [], colorLabel: 'none' },
          { targetUserId: id(1), text: 'Added Under Mine', tags: [], colorLabel: 'none' },
          { targetUserId: 'bad', text: 'x' },
        ],
      })
    );
    await screen.findByText('Showing 3 Of 3');
    expect(mocks.toast.success).toHaveBeenCalledWith('2 Notes Imported, 2 Skipped.');
    expect(screen.getByText('Newcomer')).toBeTruthy();
    expect(screen.getByText(/Read 1\s+Added Under Mine/)).toBeTruthy();
    // Two notes were written and announced; the list read again once, at the end.
    expect(pageReads().length).toBe(readsBefore + 1);
  });
});
