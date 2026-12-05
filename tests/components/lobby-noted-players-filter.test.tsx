/**
 * THE LOBBY'S "PLAYERS I HAVE NOTED" FILTER (2026-12-03).
 *
 * The lobby can be narrowed to games where an opponent the viewer holds a
 * private note on is seated, or to one note colour. The lobby's rows carry no
 * player ids, so the filter makes one read of open seats for the viewer's
 * noted ids. This pins:
 *  - no read while the filter is off, signed out, or with no notes;
 *  - the read's shape: open seats, the noted ids, at most 150 ids a request;
 *  - the board narrows to the games with such a player, and each row can say
 *    which note colours are seated there;
 *  - an anonymous table and a Lightning pool are never matched, even when
 *    the read returns a noted player seated there, by two independent gates;
 *  - a failed read (an error, or no rows array) never empties the lobby: the
 *    filter switches off, every game shows, and the player is told once;
 *  - a colour inside "noted" reads nothing new; a board refresh reads once;
 *  - the Filters sheet shows the chips only when there is something to offer;
 *  - the lobby page wires it before the ALL tab's cap and into Show All Games.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const db = vi.hoisted(() => ({
  calls: [] as Array<{
    table: string;
    select: string;
    ids: string[];
    is: [string, unknown] | null;
  }>,
  answer: (_ids: string[]): { data: unknown; error: unknown } => ({ data: [], error: null }),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const call = { table, select: '', ids: [] as string[], is: null as [string, unknown] | null };
      const builder: Record<string, unknown> = {};
      builder.select = (columns: string) => {
        call.select = columns;
        return builder;
      };
      builder.in = (column: string, ids: string[]) => {
        if (column !== 'user_id') throw new Error(`unexpected in(${column})`);
        call.ids = ids;
        return builder;
      };
      builder.is = (column: string, value: unknown) => {
        call.is = [column, value];
        db.calls.push(call);
        return Promise.resolve(db.answer(call.ids));
      };
      return builder;
    },
  },
}));
const notes = vi.hoisted(() => ({ map: new Map<string, string>() }));
vi.mock('../../src/hooks/usePlayerNoteMarkers', () => ({
  usePlayerNoteMarkers: (viewerId: string | null | undefined) =>
    viewerId ? notes.map : new Map<string, string>(),
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toast }));
const reported = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock('../../src/utils/errorReporter', () => reported);
vi.mock('../../src/lib/authUtils', () => ({ readLocalSession: () => null }));
vi.mock('../../src/hooks/usePlatformCapability', () => ({
  usePlatformCapability: () => 'available',
}));

vi.mock('../../src/hooks/useSpinTierAvailability', () => ({
  useSpinTierAvailability: () => null,
}));
vi.mock('../../src/services/tableWarmup', () => ({
  observeLobbyTableWarmups: () => () => {},
  warmTable: vi.fn(),
}));

import { MemoryRouter } from 'react-router-dom';
import AdvancedFilters from '../../src/components/lobby/AdvancedFilters';
import LobbyTable from '../../src/components/lobby/LobbyTable';
import { cashEntry, type LobbyTableRow } from '../../src/components/lobby/lobbyEntries';
import type { LobbyEntry } from '../../src/components/lobby/lobbyEntries';
import {
  NOTED_SEATS_CHUNK,
  NOTED_SEATS_SELECT,
  chunkIds,
  entryNoteKey,
  notedColoursByEntryKey,
  notedIdsFor,
  seatNoteKey,
} from '../../src/components/lobby/notedPlayersFilter';
import {
  NOTED_SEATS_FAILED_TOAST,
  useNotedPlayersLobbyFilter,
} from '../../src/components/lobby/useNotedPlayersLobbyFilter';
import { useUserStore } from '../../src/stores/useUserStore';

const ME = 'viewer-1';
const RED = 'villain-red';
const GREEN = 'villain-green';
const PLAIN = 'villain-plain';

/** The parts of a lobby entry the filter reads. */
const entry = (over: Partial<LobbyEntry> & { id: string }, raw: Record<string, unknown> = {}) =>
  ({
    kind: 'cash',
    name: over.id,
    rules: [],
    raw: { id: over.id, is_anonymous: false, ...raw },
    ...over,
  }) as unknown as LobbyEntry;

const OPEN = entry({ id: 'table-open' });
const EMPTY_TABLE = entry({ id: 'table-nobody' });
const ANON = entry(
  { id: 'table-anon', rules: [{ key: 'anonymous', label: 'ANONYMOUS', tip: '' }] as never },
  { is_anonymous: true }
);
const UNKNOWN = entry({ id: 'table-unknown' }, { is_anonymous: undefined });
const GAME = entry({
  id: 'main-1',
  game: { id: 'cluster-a', mustMove: true, template: null, tables: 2, state: null },
});
const LIGHTNING = entry({
  id: 'main-l',
  game: {
    id: 'cluster-l',
    mustMove: true,
    template: 'madness',
    tables: 1,
    state: null,
    lightning: { players: 12, status: 'running' as never },
  },
  rules: [{ key: 'lightning_live', label: 'LIGHTNING LIVE', tip: '' }] as never,
});
const SWITCHING = entry({
  id: 'main-s',
  game: {
    id: 'cluster-s',
    mustMove: true,
    template: 'madness',
    tables: 1,
    state: null,
    switching: 'starting' as never,
  },
});
const MTT = entry({ id: 'tourney-1', kind: 'mtt' }, { is_anonymous: undefined });
const BOARD = [OPEN, EMPTY_TABLE, ANON, UNKNOWN, GAME, LIGHTNING, SWITCHING, MTT];

const seat = (
  user_id: string,
  table_id: string,
  tables: Record<string, unknown> | null = { is_anonymous: false }
) => ({ user_id, table_id, tables });

const signIn = () => useUserStore.setState({ user: { id: ME } } as never);
const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  });
};
const ids = (list: LobbyEntry[]) => list.map((e) => e.id);

beforeEach(() => {
  signIn();
  notes.map = new Map([
    [RED, 'red'],
    [GREEN, 'green'],
    [PLAIN, 'none'],
  ]);
  db.answer = () => ({ data: [], error: null });
});
afterEach(() => {
  cleanup();
  db.calls.length = 0;
  vi.clearAllMocks();
  useUserStore.setState({ user: null });
});

describe('which seats and which games may match', () => {
  it("asks about the viewer's noted opponents only, never the viewer, sorted", () => {
    const noted = new Map([
      ['b', 'red'],
      [ME, 'red'],
      ['a', 'none'],
      ['c', 'green'],
    ]);
    expect(notedIdsFor(noted, 'all', ME)).toEqual([]);
    expect(notedIdsFor(noted, 'noted', ME)).toEqual(['a', 'b', 'c']);
    expect(notedIdsFor(noted, 'red', ME)).toEqual(['b']);
    expect(notedIdsFor(noted, 'noted', null)).toEqual([]);
  });

  it(`keeps each request to ${NOTED_SEATS_CHUNK} ids`, () => {
    const many = Array.from({ length: 320 }, (_, i) => `id-${i}`);
    const chunks = chunkIds(many);
    expect(chunks.map((c) => c.length)).toEqual([150, 150, 20]);
    expect(chunks.flat()).toEqual(many);
    expect(chunkIds([])).toEqual([]);
  });

  it('a seat counts only when the read itself proves its table is not anonymous', () => {
    expect(seatNoteKey(seat(RED, 't1'))).toBe('table:t1');
    expect(seatNoteKey(seat(RED, 't1', { is_anonymous: true }))).toBeNull();
    expect(seatNoteKey(seat(RED, 't1', { is_anonymous: null }))).toBeNull();
    expect(seatNoteKey(seat(RED, 't1', {}))).toBeNull();
    // The table row the viewer may not read comes back as no embed at all.
    expect(seatNoteKey(seat(RED, 't1', null))).toBeNull();
    expect(seatNoteKey({ user_id: RED, table_id: 't1' })).toBeNull();
    // A to-one embed handed over as a list is read the same way.
    expect(seatNoteKey({ user_id: RED, table_id: 't1', tables: [{ is_anonymous: false }] })).toBe(
      'table:t1'
    );
  });

  it('files a seat under its tournament, else its must-move game, else its table', () => {
    expect(
      seatNoteKey(seat(RED, 't9', { is_anonymous: false, tournament_id: 'T', cluster_id: 'C' }))
    ).toBe('tournament:T');
    expect(seatNoteKey(seat(RED, 't9', { is_anonymous: false, cluster_id: 'C' }))).toBe(
      'cluster:C'
    );
  });

  it('an anonymous, unknown, Lightning or switching entry has no key at all', () => {
    expect(entryNoteKey(OPEN)).toBe('table:table-open');
    expect(entryNoteKey(GAME)).toBe('cluster:cluster-a');
    expect(entryNoteKey(MTT)).toBe('tournament:tourney-1');
    expect(entryNoteKey(ANON)).toBeNull();
    // The Anonymous medallion alone is enough, whatever the row column says.
    expect(
      entryNoteKey(entry({ id: 'x', rules: [{ key: 'anonymous', label: '', tip: '' }] as never }))
    ).toBeNull();
    // The lobby's first paint does not carry the column: unknown is not "no".
    expect(entryNoteKey(UNKNOWN)).toBeNull();
    expect(entryNoteKey(entry({ id: 'y' }, { is_anonymous: null }))).toBeNull();
    expect(entryNoteKey(LIGHTNING)).toBeNull();
    expect(entryNoteKey(SWITCHING)).toBeNull();
    // A tournament is not exempt from the medallion.
    expect(
      entryNoteKey(
        entry({ id: 't', kind: 'mtt', rules: [{ key: 'anonymous', label: '', tip: '' }] as never })
      )
    ).toBeNull();
  });

  it('one colour per seated player per game, only for the ids asked about', () => {
    const noted = new Map([
      [RED, 'red'],
      [GREEN, 'green'],
    ]);
    const rows = [
      seat(RED, 'a'),
      seat(RED, 'a'), // the same player twice at one game counts once
      seat(GREEN, 'a'),
      seat(GREEN, 'b'),
      seat('stranger', 'c'),
    ];
    const all = notedColoursByEntryKey(rows, [RED, GREEN], noted);
    expect(all.get('table:a')).toEqual(['green', 'red']);
    expect(all.get('table:b')).toEqual(['green']);
    expect(all.has('table:c')).toBe(false);
    // Narrowed to red from the same rows: green's seats no longer count.
    const red = notedColoursByEntryKey(rows, [RED], noted);
    expect([...red.keys()]).toEqual(['table:a']);
    expect(red.get('table:a')).toEqual(['red']);
  });

  it('never tells one kind of player from another', () => {
    const source = readFileSync(
      join(__dirname, '../../src/components/lobby/notedPlayersFilter.ts'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(source).not.toMatch(/is_horse|isHorse/);
  });
});

describe('the one read', () => {
  it('reads nothing while the filter is off, and offers nothing with no notes or signed out', async () => {
    const off = renderHook(() => useNotedPlayersLobbyFilter(0));
    await settle();
    expect(off.result.current.active).toBe(false);
    expect(off.result.current.options.map((o) => o.value)).toEqual([
      'all',
      'noted',
      'green',
      'red',
    ]);
    expect(off.result.current.narrow(BOARD)).toBe(BOARD);
    expect(off.result.current.coloursFor(OPEN)).toEqual([]);
    off.unmount();

    notes.map = new Map();
    const none = renderHook(() => useNotedPlayersLobbyFilter(0));
    act(() => none.result.current.setValue('noted'));
    await settle();
    expect(none.result.current.options).toEqual([]);
    expect(none.result.current.active).toBe(false);
    none.unmount();

    notes.map = new Map([[RED, 'red']]);
    useUserStore.setState({ user: null });
    const out = renderHook(() => useNotedPlayersLobbyFilter(0));
    act(() => out.result.current.setValue('noted'));
    await settle();
    expect(out.result.current.options).toEqual([]);
    expect(out.result.current.active).toBe(false);

    expect(db.calls).toHaveLength(0);
  });

  it('switching it on asks once for open seats of the noted ids', async () => {
    const hook = renderHook(() => useNotedPlayersLobbyFilter(0));
    act(() => hook.result.current.setValue('noted'));
    await settle();
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0]).toEqual({
      table: 'table_seats',
      select: NOTED_SEATS_SELECT,
      ids: [GREEN, PLAIN, RED],
      is: ['left_at', null],
    });
    expect(NOTED_SEATS_SELECT).toBe(
      'table_id, user_id, tables!table_seats_table_id_fkey(tournament_id, cluster_id, is_anonymous)'
    );
    // Re-rendering with the same board read asks nothing more.
    hook.rerender();
    await settle();
    expect(db.calls).toHaveLength(1);
  });

  it('a long note list goes out in requests of at most 150 ids, and all of them count', async () => {
    const many = Array.from({ length: 320 }, (_, i) => `noted-${String(i).padStart(3, '0')}`);
    notes.map = new Map(many.map((id) => [id, 'none']));
    // The player in the LAST chunk is the one seated.
    db.answer = (asked) => ({
      data: asked.includes('noted-319') ? [seat('noted-319', 'table-open')] : [],
      error: null,
    });
    const hook = renderHook(() => useNotedPlayersLobbyFilter(0));
    act(() => hook.result.current.setValue('noted'));
    await settle();
    expect(db.calls.map((call) => call.ids.length)).toEqual([150, 150, 20]);
    expect(db.calls.flatMap((call) => call.ids)).toEqual(many);
    expect(ids(hook.result.current.narrow(BOARD))).toEqual(['table-open']);
  });

  it('a colour inside the set already read asks nothing; a board refresh asks once', async () => {
    db.answer = () => ({
      data: [seat(RED, 'table-open'), seat(GREEN, 'table-nobody')],
      error: null,
    });
    const hook = renderHook(({ read }) => useNotedPlayersLobbyFilter(read), {
      initialProps: { read: 0 },
    });
    act(() => hook.result.current.setValue('noted'));
    await settle();
    expect(ids(hook.result.current.narrow(BOARD))).toEqual(['table-open', 'table-nobody']);
    act(() => hook.result.current.setValue('red'));
    await settle();
    expect(db.calls).toHaveLength(1);
    expect(ids(hook.result.current.narrow(BOARD))).toEqual(['table-open']);
    expect(hook.result.current.coloursFor(OPEN)).toEqual(['red']);

    // The lobby re-read its board: red has moved to the other table.
    db.answer = () => ({ data: [seat(RED, 'table-nobody')], error: null });
    hook.rerender({ read: 1 });
    // Until the new answer lands the old one still narrows: no flash of everything.
    expect(ids(hook.result.current.narrow(BOARD))).toEqual(['table-open']);
    await settle();
    expect(db.calls).toHaveLength(2);
    expect(db.calls[1].ids).toEqual([RED]);
    expect(ids(hook.result.current.narrow(BOARD))).toEqual(['table-nobody']);

    // Off again: nothing is read however often the board refreshes.
    act(() => hook.result.current.setValue('all'));
    hook.rerender({ read: 2 });
    hook.rerender({ read: 3 });
    await settle();
    expect(db.calls).toHaveLength(2);
    expect(hook.result.current.narrow(BOARD)).toBe(BOARD);
  });
});

describe('the board narrows, and never names an anonymous seat', () => {
  it('keeps the games with a noted player seated and says which colours', async () => {
    db.answer = () => ({
      data: [
        seat(RED, 'table-open'),
        seat(PLAIN, 'table-open'),
        // A seat on the feeder of a must-move game: the game is one row.
        seat(GREEN, 'feeder-7', { is_anonymous: false, cluster_id: 'cluster-a' }),
        seat(GREEN, 'mtt-table-3', { is_anonymous: false, tournament_id: 'tourney-1' }),
      ],
      error: null,
    });
    const hook = renderHook(() => useNotedPlayersLobbyFilter(0));
    // Before the answer the board is not narrowed to nothing.
    act(() => hook.result.current.setValue('noted'));
    expect(hook.result.current.active).toBe(true);
    expect(hook.result.current.narrow(BOARD)).toBe(BOARD);
    await settle();
    expect(ids(hook.result.current.narrow(BOARD))).toEqual(['table-open', 'main-1', 'tourney-1']);
    expect(hook.result.current.coloursFor(OPEN)).toEqual(['none', 'red']);
    expect(hook.result.current.coloursFor(GAME)).toEqual(['green']);
    expect(hook.result.current.coloursFor(MTT)).toEqual(['green']);
    expect(hook.result.current.coloursFor(EMPTY_TABLE)).toEqual([]);
  });

  it('never matches an anonymous table or a Lightning pool, whatever the read returns', async () => {
    db.answer = () => ({
      data: [
        // The read says a noted player sits at each of these.
        seat(RED, 'table-anon', { is_anonymous: true }),
        // A stale or wrong "not anonymous" on the seat's table: the entry gate holds.
        seat(RED, 'table-anon', { is_anonymous: false }),
        seat(RED, 'table-unknown', { is_anonymous: false }),
        seat(RED, 'pool-table', { is_anonymous: false, cluster_id: 'cluster-l' }),
        seat(RED, 'switch-table', { is_anonymous: false, cluster_id: 'cluster-s' }),
        // The entry looks ordinary but the seat's own table is anonymous: the seat gate holds.
        seat(GREEN, 'table-open', { is_anonymous: true }),
        seat(GREEN, 'mtt-table-1', { is_anonymous: true, tournament_id: 'tourney-1' }),
        seat(GREEN, 'mtt-table-2', { is_anonymous: null, tournament_id: 'tourney-1' }),
        seat(GREEN, 'table-nobody', null),
      ],
      error: null,
    });
    const hook = renderHook(() => useNotedPlayersLobbyFilter(0));
    act(() => hook.result.current.setValue('noted'));
    await settle();
    expect(hook.result.current.narrow(BOARD)).toEqual([]);
    for (const game of BOARD) expect(hook.result.current.coloursFor(game)).toEqual([]);
  });
});

describe('a failed read never empties the lobby', () => {
  it.each([
    ['an error', { data: null, error: { code: '42501', message: 'permission denied' } }],
    ['no rows array', { data: null, error: null }],
  ])('%s: every game shows, the filter is off, one toast', async (_name, answer) => {
    db.answer = () => answer;
    const hook = renderHook(({ read }) => useNotedPlayersLobbyFilter(read), {
      initialProps: { read: 0 },
    });
    act(() => hook.result.current.setValue('noted'));
    expect(hook.result.current.narrow(BOARD)).toBe(BOARD);
    await settle();
    expect(hook.result.current.narrow(BOARD)).toBe(BOARD);
    expect(hook.result.current.value).toBe('all');
    expect(hook.result.current.active).toBe(false);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(NOTED_SEATS_FAILED_TOAST);
    expect(reported.reportError).toHaveBeenCalledTimes(1);
    // It does not retry by itself, on a refresh or otherwise.
    hook.rerender({ read: 1 });
    await settle();
    expect(db.calls).toHaveLength(1);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('one failed request among several fails the whole read', async () => {
    const many = Array.from({ length: 200 }, (_, i) => `noted-${String(i).padStart(3, '0')}`);
    notes.map = new Map(many.map((id) => [id, 'none']));
    db.answer = (asked) =>
      asked.length === 150
        ? { data: [seat(asked[0], 'table-open')], error: null }
        : { data: null, error: { message: 'timeout' } };
    const hook = renderHook(() => useNotedPlayersLobbyFilter(0));
    act(() => hook.result.current.setValue('noted'));
    await settle();
    expect(db.calls).toHaveLength(2);
    // Not "the one table the first request found": everything.
    expect(hook.result.current.narrow(BOARD)).toBe(BOARD);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('the toast is Title Case with no em dash', () => {
    expect(NOTED_SEATS_FAILED_TOAST).not.toContain('—');
    for (const word of NOTED_SEATS_FAILED_TOAST.replace(/[.,]/g, '').split(' ')) {
      expect(word[0]).toBe(word[0].toUpperCase());
    }
  });
});

describe('the Filters sheet', () => {
  const sheet = (noteVisibility?: React.ComponentProps<typeof AdvancedFilters>['noteVisibility']) =>
    render(
      <AdvancedFilters
        clubId="club-noted"
        initialType="ALL"
        sortOnly
        sortOptions={[{ key: 'recommended', label: 'Recommended' }]}
        onClose={vi.fn()}
        onApply={vi.fn()}
        noteVisibility={noteVisibility}
      />
    );
  const options = [
    { value: 'all', label: 'Any Player' },
    { value: 'noted', label: 'Players I Have Noted' },
    { value: 'red', label: 'Red Notes' },
  ];

  it('shows My Notes chips in the sheet dress, lit for the choice, and counts it', () => {
    const onChange = vi.fn();
    sheet({ options, value: 'noted', onChange });
    const group = screen.getByRole('group', { name: 'My Notes' });
    const chips = within(group).getAllByRole('button');
    expect(chips.map((chip) => chip.textContent)).toEqual(['Players I Have Noted', 'Red Notes']);
    expect(chips[0]).toHaveAttribute('aria-pressed', 'true');
    expect(chips[0].className).toBe('afx-chip is-on');
    expect(chips[1]).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('dialog', { name: 'Game Filters' })).toHaveTextContent(
      '1 Active Filter'
    );
    fireEvent.click(chips[1]);
    expect(onChange).toHaveBeenLastCalledWith('red');
    // A second tap on the lit chip switches the filter off.
    fireEvent.click(chips[0]);
    expect(onChange).toHaveBeenLastCalledWith('all');
  });

  it('renders no My Notes section without options (signed out, or no notes)', () => {
    const view = sheet(undefined);
    expect(screen.queryByRole('group', { name: 'My Notes' })).toBeNull();
    expect(screen.queryByText('My Notes')).toBeNull();
    view.unmount();
    sheet({ options: [], value: 'all', onChange: vi.fn() });
    expect(screen.queryByText('My Notes')).toBeNull();
  });
});

describe('the lobby row says who is seated, with the real row and the real entry builder', () => {
  const row = (extra: Partial<LobbyTableRow>): LobbyTableRow =>
    ({
      id: 'cash',
      name: 'Cash',
      game_variant: 'nlh',
      small_blind: 1,
      big_blind: 2,
      min_buy_in: 40,
      max_buy_in: 200,
      max_players: 6,
      current_players: 3,
      status: 'running',
      is_anonymous: false,
      ...extra,
    }) as LobbyTableRow;
  const board = (notedSeatColours?: (entry: LobbyEntry) => readonly string[]) =>
    render(
      <MemoryRouter>
        <LobbyTable
          entries={[
            cashEntry(row({ id: 'table-open', name: 'Open Table' })),
            cashEntry(row({ id: 'table-anon', name: 'Hidden Table', is_anonymous: true })),
            cashEntry(row({ id: 'table-quiet', name: 'Quiet Table' })),
          ]}
          category="ALL"
          selectedId={null}
          onSelect={vi.fn()}
          onActivate={vi.fn()}
          ctx={{
            waitlistedIds: new Set(),
            seatedIds: new Set(),
            registeredIds: new Set(),
            favoriteIds: new Set(),
            notedSeatColours,
          }}
        />
      </MemoryRouter>
    );

  it('the real entry builder marks an anonymous table, and the filter gives it no key', () => {
    expect(entryNoteKey(cashEntry(row({ id: 'a', is_anonymous: true })))).toBeNull();
    expect(entryNoteKey(cashEntry(row({ id: 'a', is_anonymous: undefined })))).toBeNull();
    expect(entryNoteKey(cashEntry(row({ id: 'a' })))).toBe('table:a');
  });

  it('prints one post-it per noted player, in the note colour, as an image and not a control', async () => {
    db.answer = () => ({
      data: [
        seat(RED, 'table-open'),
        seat(PLAIN, 'table-open'),
        seat(GREEN, 'table-anon', { is_anonymous: false }),
      ],
      error: null,
    });
    const hook = renderHook(() => useNotedPlayersLobbyFilter(0));
    act(() => hook.result.current.setValue('noted'));
    await settle();
    board(hook.result.current.coloursFor);
    const marks = Array.from(document.querySelectorAll('.lt-noted'));
    // One per layout, in the game's heading row under its title (2026-12-05:
    // the phone list carries them too; in the name cell they covered the name
    // and the numbers). Never the anonymous table, never the table nobody
    // noted sits at.
    const phone = marks.filter((m) => m.closest('.arena-lobby-card-list'));
    const wide = marks.filter((m) => !m.closest('.arena-lobby-card-list'));
    expect(phone).toHaveLength(1);
    expect(wide).toHaveLength(1);
    for (const each of marks) {
      const heading = each.closest('tr')!;
      expect(heading.getAttribute('data-game-heading')).toBe('table-open');
      expect(each.closest('.lt-tournament-heading__name')).not.toBeNull();
    }
    expect(phone[0].getAttribute('aria-label')).toBe(wide[0].getAttribute('aria-label'));
    const mark = wide[0];
    expect(mark).toHaveAttribute('role', 'img');
    expect(mark).toHaveAttribute('aria-label', '2 Players You Have Noted Are Seated Here');
    const glyphs = mark.querySelectorAll('[data-testid="player-note-marker"]');
    expect(Array.from(glyphs).map((glyph) => glyph.className)).toEqual([
      'player-note-marker',
      'player-note-marker player-note-marker--red',
    ]);
    // The row is the control: no button inside the mark.
    expect(mark.querySelector('button, a')).toBeNull();
  });

  it('prints nothing while the filter is off', () => {
    board(undefined);
    expect(document.querySelector('.lt-noted')).toBeNull();
    expect(document.querySelector('[data-testid="player-note-marker"]')).toBeNull();
  });

  it('says "and more" past four', () => {
    board((e) => (e.id === 'table-open' ? ['red', 'red', 'green', 'none', 'blue', 'purple'] : []));
    const mark = document.querySelector('.lt-noted')!;
    expect(mark.querySelectorAll('[data-testid="player-note-marker"]')).toHaveLength(4);
    expect(mark.textContent).toContain('+2');
    expect(mark).toHaveAttribute('aria-label', '6 Players You Have Noted Are Seated Here');
  });
});

describe('the lobby page wires it', () => {
  const page = readFileSync(join(__dirname, '../../src/pages/ClubHomePage.tsx'), 'utf8');

  it('reads again only when its own table read lands, and never on a timer', () => {
    expect(page).toContain('const notedFilter = useNotedPlayersLobbyFilter(boardReadSeq);');
    expect(page.match(/setBoardReadSeq\(/g)).toHaveLength(1);
    const hook = readFileSync(
      join(__dirname, '../../src/components/lobby/useNotedPlayersLobbyFilter.ts'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(hook).not.toMatch(/setInterval|setTimeout/);
  });

  it('narrows before the ALL tab cap, offers the chips only with options, and clears with the rest', () => {
    const narrowAt = page.indexOf('tourns = narrowToNotedPlayers(tourns);');
    expect(narrowAt).toBeGreaterThan(-1);
    expect(page.indexOf('cash = narrowToNotedPlayers(cash);')).toBeGreaterThan(-1);
    expect(page.indexOf('prioritized.slice(0, ALL_TAB_MTT_CAP)')).toBeGreaterThan(narrowAt);
    expect(page).toContain('notedFilter.options.length > 0');
    expect(page).toContain('notedSeatColours: notedSeatColours,');
    const clear = page.slice(
      page.indexOf('const clearAllNarrowing = useCallback'),
      page.indexOf('// Zero matches is a valid saved preference.')
    );
    expect(clear).toContain("setNotedFilterValue('all');");
    // A choice made in one club is not a choice in the next.
    expect(page).toMatch(
      /useEffect\(\(\) => \{\s*setNotedFilterValue\('all'\);\s*\}, \[clubId, setNotedFilterValue\]\);/
    );
  });
});

describe('the post-its and the seated pill share the heading (2026-12-05)', () => {
  it('prints the pill once, under the title, with at most three post-its beside it on the phone', () => {
    render(
      <MemoryRouter>
        <LobbyTable
          entries={[
            cashEntry({
              id: 'table-mine',
              name: 'My Table',
              game_variant: 'nlh',
              small_blind: 1,
              big_blind: 2,
              min_buy_in: 40,
              max_buy_in: 200,
              max_players: 6,
              current_players: 6,
              status: 'running',
              is_anonymous: false,
            } as LobbyTableRow),
          ]}
          category="ALL"
          selectedId={null}
          onSelect={vi.fn()}
          onActivate={vi.fn()}
          ctx={{
            waitlistedIds: new Set(),
            seatedIds: new Set(['table-mine']),
            registeredIds: new Set(),
            favoriteIds: new Set(),
            notedSeatColours: () => ['red', 'green', 'blue', 'none', 'purple'],
          }}
        />
      </MemoryRouter>
    );
    const pills = Array.from(document.querySelectorAll('.lt-mine'));
    // One per layout, each in a heading, none in a body row.
    expect(pills).toHaveLength(2);
    for (const pill of pills) {
      expect(pill.closest('tr')!.hasAttribute('data-game-heading')).toBe(true);
      expect(pill.parentElement!.className).toBe('lt-heading-badges');
    }
    const phoneMark = document.querySelector('.arena-lobby-card-list .lt-noted')!;
    expect(phoneMark.querySelectorAll('[data-testid="player-note-marker"]')).toHaveLength(3);
    expect(phoneMark.textContent).toContain('+2');
    expect(phoneMark).toHaveAttribute('aria-label', '5 Players You Have Noted Are Seated Here');
  });
});
