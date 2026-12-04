/**
 * THE NOTES LIBRARY HAS A DOOR FOR EVERYONE, AND ITS CARDS OPEN (2026-12-03).
 *
 * Owner report: a note taken on a player could not be seen later. The notes
 * were stored and the seat post-it was painted, but the library that reads
 * them back had one door, the hero hub, which opens from the player's own
 * seat. Somebody watching a table could not open it, and a card in it could
 * be deleted but not opened. This pins:
 *  - the store and the one app-level host open the library with no target;
 *  - a note opened from a library card paints above the library and closing
 *    it leaves the library open;
 *  - sign-out closes both;
 *  - the table menu carries Player Notes whenever it is given the handler,
 *    and the tab bar gives it one that opens the library;
 *  - a library card's Edit opens that player's note in the editor;
 *  - the library reads again when one of the viewer's notes changes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dialog = vi.hoisted(() => ({ mounts: [] as Array<Record<string, unknown>> }));
vi.mock('../../src/components/gameplay/PlayerNotesDialog', () => ({
  PlayerNotesDialog: (props: Record<string, unknown> & { onClose: () => void }) => {
    dialog.mounts.push(props);
    const label = props.targetUserId ? `note:${String(props.targetUserId)}` : 'library';
    return (
      <div role="dialog" aria-label={label}>
        <button type="button" onClick={props.onClose}>
          Close {label}
        </button>
      </div>
    );
  },
}));

const db = vi.hoisted(() => ({
  list: [] as Array<Record<string, unknown>>,
  listReads: 0,
  feed: new Set<(change: { userId: string; targetUserId: string; hasNote: boolean }) => void>(),
  // One object for the life of the file: the panel's load effect depends on it.
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'me' } }) }));
vi.mock('../../src/hooks/useStaggerAnimation', () => ({
  useStaggerAnimation: () => ({ style: () => ({}) }),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => db.toast,
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/utils/playerDisplayName', () => ({
  PLAYER_NAME_COLUMNS: 'username',
  playerDisplayName: (profile?: { username?: string } | null) => profile?.username || 'Player',
}));
/* The real notes service, with its change feed observed; and an in-memory
   table answering the library's paged read (2026-12-03). */
vi.mock('../../src/services/PlayerNotesService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/PlayerNotesService')>();
  actual.playerNotesService.subscribe = ((listener: (change: never) => void) => {
    db.feed.add(listener as never);
    return () => db.feed.delete(listener as never);
  }) as typeof actual.playerNotesService.subscribe;
  return actual;
});
vi.mock('../../src/lib/supabase', async () => {
  const { createFakeDb, fakeSupabase } = await import('../support/notesFakeDb');
  const fake = createFakeDb();
  const client = fakeSupabase(fake);
  fake.missing.add('player_note_revisions');
  return {
    supabase: {
      from: (table: string) => {
        fake.tables.player_notes = db.list.map((row) => ({ user_id: 'me', ...row }));
        fake.tables.profiles = [{ id: 'villain-7', username: 'the_bandit' }];
        fake.fail = (call) => {
          // One page read of the list is one "list read".
          if (call.table === 'player_notes' && call.op === 'select' && call.range) {
            db.listReads += 1;
          }
          return null;
        };
        return client.from(table);
      },
    },
  };
});

import { PlayerNoteDialogHost } from '../../src/components/common/PlayerNoteDialogHost';
import PlayerNotesPanel from '../../src/components/gameplay/PlayerNotesPanel';
import { createDefaultMenuSections } from '../../src/components/table/TableMenu';
import { usePlayerNoteDialogStore } from '../../src/stores/usePlayerNoteDialogStore';
import { useUserStore } from '../../src/stores/useUserStore';

const signIn = () => useUserStore.setState({ user: { id: 'me' } } as never);
const store = () => usePlayerNoteDialogStore.getState();

afterEach(() => {
  cleanup();
  dialog.mounts.length = 0;
  db.list = [];
  db.listReads = 0;
  db.feed.clear();
  window.localStorage.clear();
  usePlayerNoteDialogStore.setState({ target: null, library: false });
  useUserStore.setState({ user: null });
});

describe('the app-level host opens the library', () => {
  it('renders the notes dialog with no target when the library is asked for', async () => {
    signIn();
    render(<PlayerNoteDialogHost />);
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => store().openLibrary());
    const library = await screen.findByRole('dialog', { name: 'library' });
    expect(library).toBeTruthy();
    const props = dialog.mounts.at(-1)!;
    expect(props.targetUserId).toBeUndefined();
    expect(props.aboveDialogs).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close library' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(store().library).toBe(false);
  });

  it('a note opened from the library paints after it, and closing the note keeps the library', async () => {
    signIn();
    render(<PlayerNoteDialogHost />);
    act(() => store().openLibrary());
    await screen.findByRole('dialog', { name: 'library' });
    act(() => store().open({ targetUserId: 'villain-7', targetName: 'the_bandit' }));
    const dialogs = await screen.findAllByRole('dialog');
    // Equal stacking order: the later sibling is the one on top.
    expect(dialogs.map((d) => d.getAttribute('aria-label'))).toEqual(['library', 'note:villain-7']);
    fireEvent.click(screen.getByRole('button', { name: 'Close note:villain-7' }));
    expect(screen.getAllByRole('dialog').map((d) => d.getAttribute('aria-label'))).toEqual([
      'library',
    ]);
  });

  it('renders nothing signed out, and sign-out closes an open library and note', async () => {
    render(<PlayerNoteDialogHost />);
    act(() => store().openLibrary());
    expect(screen.queryByRole('dialog')).toBeNull();
    // Asked for with nobody signed in, it does not wait for the next account.
    expect(store().library).toBe(false);
    act(() => signIn());
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => store().openLibrary());
    await screen.findByRole('dialog', { name: 'library' });
    act(() => store().open({ targetUserId: 'villain-7' }));
    act(() => useUserStore.setState({ user: null }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(store().library).toBe(false);
    expect(store().target).toBeNull();
  });
});

describe('the table menu', () => {
  const ids = (handlers: Parameters<typeof createDefaultMenuSections>[0]) =>
    createDefaultMenuSections(handlers).flatMap((section) =>
      section.actions.map((item) => item?.id)
    );

  it('carries Player Notes when given the handler, and calls it', () => {
    const onPlayerNotes = vi.fn();
    const sections = createDefaultMenuSections({ onPlayerNotes });
    const item = sections.flatMap((s) => s.actions).find((i) => i?.id === 'player-notes')!;
    expect(item.label).toBe('Player Notes');
    item.onClick?.();
    expect(onPlayerNotes).toHaveBeenCalledTimes(1);
    expect(ids({})).not.toContain('player-notes');
  });

  it('is wired by the tab bar to the library, for a seated player and a watcher alike', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/table/TableTabBar.tsx'),
      'utf8'
    );
    expect(source).toMatch(
      /onPlayerNotes:\s*\(\)\s*=>\s*usePlayerNoteDialogStore\.getState\(\)\.openLibrary\(\)/
    );
  });
});

describe('a library card', () => {
  const seed = () => {
    db.list = [
      {
        id: 'n1',
        target_user_id: 'villain-7',
        notes: 'Raises Small With Strong Hands',
        tags: [],
        color_label: 'red',
        updated_at: new Date().toISOString(),
        last_seen_at: null,
      },
    ];
  };

  it('opens that note in the editor from Edit', async () => {
    seed();
    render(<PlayerNotesPanel onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Note On the_bandit' }));
    expect(store().target).toEqual({
      targetUserId: 'villain-7',
      targetName: 'the_bandit',
      targetAvatar: undefined,
    });
  });

  it('is read again when one of the viewer notes changes, and not for another account', async () => {
    seed();
    render(<PlayerNotesPanel onClose={() => {}} />);
    await screen.findByText('Raises Small With Strong Hands');
    expect(db.listReads).toBe(1);
    db.list = [{ ...db.list[0], notes: 'Now Three Bets Light' }];
    act(() => {
      for (const listener of db.feed)
        listener({ userId: 'somebody-else', targetUserId: 'villain-7', hasNote: true });
    });
    expect(db.listReads).toBe(1);
    act(() => {
      for (const listener of db.feed)
        listener({ userId: 'me', targetUserId: 'villain-7', hasNote: true });
    });
    await waitFor(() => expect(screen.getByText('Now Three Bets Light')).toBeTruthy());
    expect(db.listReads).toBe(2);
  });

  it('the single-note editor does not listen: it must not reload under the typing player', async () => {
    render(
      <PlayerNotesPanel targetUserId="villain-7" targetName="the_bandit" onClose={() => {}} />
    );
    await screen.findByRole('textbox', { name: 'Notes About This Player' });
    expect(db.feed.size).toBe(0);
  });
});
