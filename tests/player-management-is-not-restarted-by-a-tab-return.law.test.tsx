/**
 * PLAYER MANAGEMENT IS NOT RESTARTED BY A TAB RETURN (Dan 2026-11-29)
 *
 * Dan: "THE PLYER MANAGEMENT PAGE IS DOING THIS WEIRD THING WHERE IT 'KEEPS
 * RESETTING' AND LIKE GLITCHING OVER AND OVER... HARD CODE FIX IT AT ITS ROOT
 * CAUSE".
 *
 * Measured on production the same evening (bundle 43ea93c0d): every time the
 * Players tab came back into view, `.club-members-page` was removed and a new
 * one mounted in its place, the list dropped to one busy row and refilled,
 * and every roster read (ca_club_members_summary, ca_club_members_page, the
 * period summaries) was sent again at once.
 *
 * The cause: ProfileAccountSync announces GAME_MANAGEMENT_ACCESS_CHANGED with
 * no club on every tab return, network return and account-channel rejoin,
 * because a signal MAY have been missed. ClubPrivateDataBoundary answered that
 * by bumping the key of everything under it, so the page was thrown away and
 * rebuilt. The bus also relays the announcement to every other open
 * Smarter.Poker tab, so switching between any of them restarted Player
 * Management while it sat on screen, which is the "over and over".
 *
 * The fix: that announcement is marked `recheck`, and a recheck clears caches
 * and lets the workspace re-verify access but never restarts a mounted page.
 * A real change from the database still restarts it. Dan's 180-second floor
 * (playerManagementRefreshesAtMostEvery180Seconds) is the page's only
 * automatic re-read.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useEffect, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The global harness replaces MasterBus with a no-op. This law is about what
// the real bus delivers, so restore the production implementation.
vi.unmock('../src/core/MasterBus');

const workspace = vi.hoisted(() => ({ clubRole: 'owner' as string | null }));
vi.mock('../src/contexts/ClubWorkspaceContext', () => ({
  useClubWorkspace: () => ({
    clubUUID: 'kings-club-uuid',
    clubRole: workspace.clubRole,
    membershipStatus: 'active',
    isPlatformStaff: false,
  }),
}));
vi.mock('../src/stores/useUserStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/stores/useUserStore')>();
  actual.useUserStore.setState({ user: { id: 'owner' } as never, isAuthenticated: true });
  return actual;
});

import { masterBus } from '../src/core/MasterBus';
import ClubPrivateDataBoundary from '../src/components/auth/ClubPrivateDataBoundary';

const ROOT = join(__dirname, '..');
const source = (path: string) => readFileSync(join(ROOT, path), 'utf8');

let mounts = 0;
function PlayerManagement() {
  const [search, setSearch] = useState('');
  useEffect(() => {
    mounts += 1;
  }, []);
  return (
    <input aria-label="Search" value={search} onChange={(event) => setSearch(event.target.value)} />
  );
}

function openPlayerManagement() {
  const view = render(
    <MemoryRouter initialEntries={['/clubs/kings-club/members']}>
      <ClubPrivateDataBoundary>
        <PlayerManagement />
      </ClubPrivateDataBoundary>
    </MemoryRouter>
  );
  fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'KingFish' } });
  return view;
}

type AccessChange = Parameters<typeof masterBus.emit<'GAME_MANAGEMENT_ACCESS_CHANGED'>>[1];
let delivered: AccessChange[] = [];
let stopListening = () => {};
// Only ever moves forward, across tests too, so no send lands in the window.
let clock = Date.now();

/** Emit through the real bus and prove it reached the listeners: the bus drops
 *  a repeat of the same payload inside 500ms, so each send moves the clock. */
function deliver(change: AccessChange, fromAnotherTab = false) {
  vi.setSystemTime((clock += 1_000));
  const before = delivered.length;
  act(() => masterBus.emit('GAME_MANAGEMENT_ACCESS_CHANGED', change, fromAnotherTab));
  expect(delivered.length, 'the bus delivered the announcement').toBe(before + 1);
}

beforeEach(() => {
  mounts = 0;
  delivered = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  stopListening = masterBus.subscribe('GAME_MANAGEMENT_ACCESS_CHANGED', ({ payload }) => {
    delivered.push(payload);
  });
});
afterEach(() => {
  stopListening();
  vi.useRealTimers();
});

describe('Player Management is not restarted by a tab return', () => {
  it('stays mounted, with its search, through tab returns and rejoins', () => {
    openPlayerManagement();
    for (let i = 0; i < 3; i++) deliver({ userId: 'owner', recheck: true });
    expect(mounts).toBe(1);
    expect(screen.getByLabelText('Search')).toHaveValue('KingFish');
  });

  it('stays mounted when another open tab relays the recheck', () => {
    openPlayerManagement();
    deliver({ userId: 'owner', recheck: true }, true);
    expect(mounts).toBe(1);
    expect(screen.getByLabelText('Search')).toHaveValue('KingFish');
  });

  it('still restarts when the verified access of this viewer actually changes', () => {
    const view = openPlayerManagement();
    // An access signal alone never restarts it (2026-12-01)...
    deliver({
      userId: 'owner',
      clubId: 'kings-club-uuid',
      scope: 'club',
      scopeId: 'kings-club-uuid',
    });
    expect(mounts).toBe(1);
    // ...the workspace's re-verified answer does.
    workspace.clubRole = 'admin';
    view.rerender(
      <MemoryRouter initialEntries={['/clubs/kings-club/members']}>
        <ClubPrivateDataBoundary>
          <PlayerManagement />
        </ClubPrivateDataBoundary>
      </MemoryRouter>
    );
    expect(mounts).toBe(2);
    expect(screen.getByLabelText('Search')).toHaveValue('');
    workspace.clubRole = 'owner';
  });

  it('the account carrier marks every announcement without a club as a recheck', () => {
    const sync = source('src/hooks/useProfileAccountSync.ts');
    // Tab return, network return and rejoin announce with no club.
    expect(sync).toMatch(/visibilitychange', visible\)/);
    expect(sync).toMatch(/if \(document\.visibilityState !== 'hidden'\) \{\s*announceScope\(\);/);
    expect(sync).toMatch(/if \(status === 'SUBSCRIBED'\) \{[\s\S]{0,200}announceScope\(\);/);
    // ...and that announcement is always a recheck.
    expect(sync).toMatch(/:\s*\{ userId, recheck: true as const \}/);
    // A club id (member_scope_changed) is a members recheck too (2026-12-01).
    expect(sync).toMatch(/scopeId: clubId,\s*recheck: true as const,\s*members: true as const,/);
  });

  it('no page that listens for access changes is rebuilt by the signal itself', () => {
    // 2026-12-01: neither page keeps a generation that an access signal bumps.
    // The boundary keys on the workspace's verified access; the Agent
    // Dashboard keys on its account/club scope and re-reads in place.
    for (const path of [
      'src/components/auth/ClubPrivateDataBoundary.tsx',
      'src/pages/AgentDashboardPage.tsx',
    ]) {
      const file = source(path);
      expect(file, path).not.toMatch(/set(?:Scope)?Generation\(/);
    }
    const boundary = source('src/components/auth/ClubPrivateDataBoundary.tsx');
    expect(boundary).toMatch(/useClubWorkspace\(\)/);
    expect(boundary).toMatch(/clubRole[\s\S]{0,80}membershipStatus[\s\S]{0,80}isPlatformStaff/);
  });

  it('a wallet channel rejoin waits for the 180-second floor, never one read per player', () => {
    // A tab return revives the realtime socket and every channel rejoins. The
    // wallet rejoin used to read all 80 loaded wallets at once (measured live
    // 2026-11-29). Behaviour: playerCommandWalletUpdates.test.tsx.
    const page = source('src/pages/ClubMembersPage.tsx');
    const start = page.indexOf('channelName: resolvedClubId ? `club-roster-wallet:');
    const block = page.slice(start, page.indexOf('useMasterBusSubscriptions', start));
    expect(start).toBeGreaterThan(-1);
    expect(block).toMatch(/if \(recovered\) scheduleStructuralRefresh\(\);/);
    expect(block).not.toMatch(/wallets\.refresh\(\);/);
  });
});
