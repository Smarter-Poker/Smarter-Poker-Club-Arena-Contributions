/**
 * THE NOTES LIBRARY HAS A DOOR OUTSIDE THE TABLE (2026-12-03).
 *
 * Until this date the viewer's Notes Library opened from the table menu and
 * from the player's own seat only: a player in the lobby, on a profile or on
 * any other page could not read their notes back. Two doors now open it from
 * anywhere: Player Notes in the app's main menu (the hamburger drawer) and
 * Player Notes among the workspaces on the player's own profile page.
 *
 * Both ask the one app-level store (usePlayerNoteDialogStore.openLibrary);
 * neither mounts a dialog of its own. A signed-out visitor has no notes and
 * gets no entry. The profile page's door is rendered in
 * tests/components/profilePageIsPinned.test.tsx, which pins every control on
 * that page; this file renders the real drawer and pins the profile wiring.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const auth = vi.hoisted(() => ({ user: { id: 'viewer-1' } as { id: string } | null }));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: auth.user, loading: false }),
}));
vi.mock('../../src/lib/supabase', () => {
  const builder: Record<string, unknown> = {};
  const settle = Promise.resolve({ data: null, error: null });
  for (const method of ['select', 'eq', 'in', 'is', 'order', 'limit', 'neq', 'not', 'or']) {
    builder[method] = () => builder;
  }
  builder.maybeSingle = () => settle;
  builder.single = () => settle;
  builder.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve);
  return {
    supabase: {
      from: () => builder,
      rpc: () => settle,
      auth: {
        getSession: () => Promise.resolve({ data: { session: null }, error: null }),
        getUser: () => Promise.resolve({ data: { user: null }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      },
      channel: () => ({ on: () => ({ subscribe: () => ({}) }), subscribe: () => ({}) }),
      removeChannel: () => {},
    },
    isDemoMode: false,
  };
});
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/analytics', () => ({ capture: vi.fn() }));
vi.mock('../../src/lib/pushMenuState', () => ({ pushMenuState: () => Promise.resolve(null) }));
vi.mock('../../src/services/ClubWelcomeMessageService', () => ({
  readClubWelcomeSettings: () => Promise.resolve([]),
  clubWelcomeSetupMissing: () => false,
  welcomeNudgeAlreadyShown: () => true,
  markWelcomeNudgeShown: () => {},
}));
vi.mock('../../src/services/LeaderboardService', () => ({
  LeaderboardService: { getManageableRewardContexts: () => Promise.resolve([]) },
}));
vi.mock('../../src/services/GameAccessService', () => ({
  fetchGameCreationAccess: () => Promise.resolve({ canCreate: false, unionId: null }),
}));
vi.mock('../../src/utils/clubQuickLink', () => ({
  fetchQuickLinkClubs: () => Promise.resolve([]),
}));
vi.mock('../../src/hooks/useCanCreateUnion', () => ({
  useCanCreateUnion: () => ({ canCreateUnion: false }),
  useCanOperateUnionNetwork: () => ({ canOperateUnionNetwork: false }),
}));
vi.mock('../../src/hooks/useUserTableSettings', () => ({
  useUserTableSettings: () => ({
    settings: { show_stack_in_bb: false, auto_time_bank: false },
    loading: false,
    toggleSetting: vi.fn(),
  }),
}));
vi.mock('../../src/components/table/TableSettingsPanel', () => ({
  TableSettingsPanel: () => null,
}));
vi.mock('../../src/components/table/ThemeSettingsModal', () => ({
  ThemeSettingsModal: () => null,
}));
vi.mock('../../src/components/device/DeviceCheck', () => ({ DeviceCheck: () => null }));
vi.mock('../../src/components/customization/AvatarGallery', () => ({
  AvatarGallery: () => null,
}));
vi.mock('../../src/components/avatars/AvatarCosmetics', () => ({ default: () => null }));
vi.mock('../../src/components/haptics/TapHaptic', () => ({ TapHaptic: () => null }));

import HamburgerMenu from '../../src/components/navigation/HamburgerMenu';
import { ToastProvider } from '../../src/components/common/Toast';
import { usePlayerNoteDialogStore } from '../../src/stores/usePlayerNoteDialogStore';

const read = (path: string) => readFileSync(join(__dirname, '../..', path), 'utf8');

function renderMenu(onClose = vi.fn()) {
  render(
    <MemoryRouter>
      <ToastProvider>
        <HamburgerMenu isOpen onClose={onClose} />
      </ToastProvider>
    </MemoryRouter>
  );
  return onClose;
}

beforeEach(() => {
  auth.user = { id: 'viewer-1' };
});
afterEach(() => {
  cleanup();
  usePlayerNoteDialogStore.setState({ target: null, library: false });
});

describe('the main menu carries Player Notes', () => {
  it('opens the Notes Library through the one store and closes the drawer', () => {
    const onClose = renderMenu();
    expect(usePlayerNoteDialogStore.getState().library).toBe(false);
    const door = screen.getByRole('button', { name: 'Open Player Notes' });
    expect(door).toHaveTextContent('Player Notes');
    expect(door).toHaveTextContent('Your Private Notes On The Players You Have Met');
    fireEvent.click(door);
    expect(usePlayerNoteDialogStore.getState().library).toBe(true);
    // No single note is asked for: the library, not an editor.
    expect(usePlayerNoteDialogStore.getState().target).toBeNull();
    // The drawer's focus trap would sit over the dialog: it closes in the tap.
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('wears the same row as the Device Check and Table Studio entries', () => {
    renderMenu();
    const door = screen.getByRole('button', { name: 'Open Player Notes' });
    const studio = screen.getByRole('button', { name: 'Open Table Studio' });
    expect(door.className).toBe(studio.className);
    expect(door.className).not.toBe('');
  });

  it('gives a signed-out visitor no entry', () => {
    auth.user = null;
    renderMenu();
    expect(screen.getByRole('button', { name: 'Open Table Studio' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open Player Notes' })).toBeNull();
    expect(screen.queryByText('Player Notes')).toBeNull();
  });

  it('holds no dialog of its own: the app-level host renders the library', () => {
    const menu = read('src/components/navigation/HamburgerMenu.tsx');
    expect(menu).not.toMatch(/PlayerNotesDialog|PlayerNotesPanel/);
    expect(menu).toContain(`const handleOpenPlayerNotes = () => {
    openPlayerNotesLibrary();
    onClose();
  };`);
    expect(menu).toContain('{user?.id && (');
    expect(read('src/App.tsx')).toContain('<PlayerNoteDialogHost />');
  });
});

describe("the player's own profile page carries Player Notes", () => {
  const page = read('src/pages/ProfilePage.tsx');

  it('asks the same store, from the workspaces row, with no dialog of its own', () => {
    expect(page).toContain('const openPlayerNotesLibrary = useOpenPlayerNotesLibrary();');
    const nav = page.slice(
      page.indexOf('aria-label="Player Workspaces"'),
      page.indexOf('{/* Achievement Showcase')
    );
    expect(nav).toContain('onClick={openPlayerNotesLibrary}');
    expect(nav).toContain('<span>Player Notes</span>');
    // The same row dress as every other workspace door.
    expect(nav.match(/className=\{`\$\{styles\.destination\} arena-ledger-row`\}/g)).toHaveLength(
      2
    );
    expect(page).not.toMatch(/PlayerNotesDialog|PlayerNotesPanel/);
  });
});
