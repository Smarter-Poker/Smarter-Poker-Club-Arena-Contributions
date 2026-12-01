/**
 * A SCOPE CHANGE BELOW YOU NEVER RESTARTS PLAYER MANAGEMENT (2026-12-01)
 *
 * Measured on production (KINGS CLUB, the owner's own Players page, bundle
 * 5bb6ba7): a cross-tab GAME_MANAGEMENT_ACCESS_CHANGED arrived, and 0.3 s
 * later the page's search box was a new element, its saved workspace was
 * read again and the whole roster was read again. Twelve times in 100 s.
 *
 * The cause: the database's `member_scope_changed`
 * (fn_publish_club_member_scope) goes to EVERY upline of a member whose
 * row changed. For a club owner that is every join, leave and agent move
 * in the club (about 20 an hour on KINGS CLUB, most of them Post-Deploy
 * check accounts). ProfileAccountSync announced each one as an access
 * change of the viewer's own, and ClubPrivateDataBoundary answered every
 * such announcement by throwing the page away.
 *
 * The rule now: every announcement from the account carrier is a recheck;
 * a club scope change is marked `members`. The boundary restarts a private
 * page only when the club workspace's VERIFIED role, status or staff flag
 * for this viewer changes. The roster re-reads on its 180-second floor; one
 * player's record checks access at once.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useEffect, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The law is about what the real bus delivers.
vi.unmock('../src/core/MasterBus');

const model = vi.hoisted(() => ({
  options: null as null | { onPayload: (message: unknown) => void },
  role: 'owner' as string | null,
  owner: '11111111-1111-4111-8111-111111111111',
  club: 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
}));
vi.mock('../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: (options: { channelName: string | null }) => {
    if (options.channelName?.startsWith('profile-account:')) model.options = options as never;
  },
}));
vi.mock('../src/contexts/ClubWorkspaceContext', () => ({
  useClubWorkspace: () => ({
    clubUUID: model.club,
    clubRole: model.role,
    membershipStatus: 'active',
    isPlatformStaff: false,
  }),
}));
vi.mock('../src/lib/ownProfile', () => ({
  // The account read is not under test: it never answers.
  ownProfile: () => ({
    select: () => ({ abortSignal: () => ({ maybeSingle: () => new Promise(() => {}) }) }),
  }),
}));
vi.mock('../src/stores/useUserStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/stores/useUserStore')>();
  actual.useUserStore.setState({ user: { id: model.owner } as never, isAuthenticated: true });
  return actual;
});

const OWNER = model.owner;
const CLUB = model.club;

import { masterBus } from '../src/core/MasterBus';
import ClubPrivateDataBoundary from '../src/components/auth/ClubPrivateDataBoundary';
import { ProfileAccountSync } from '../src/hooks/useProfileAccountSync';

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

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
const page = () => (
  <MemoryRouter initialEntries={['/clubs/kings-club/members']}>
    <ProfileAccountSync />
    <ClubPrivateDataBoundary>
      <PlayerManagement />
    </ClubPrivateDataBoundary>
  </MemoryRouter>
);

let delivered: unknown[] = [];
let stop = () => {};
let clock = Date.now();
/** One member_scope_changed on the owner's private account topic. */
function scopeChangedBelowOwner() {
  // The bus drops a repeat of the same payload inside 500 ms.
  vi.setSystemTime((clock += 1_000));
  act(() =>
    model.options!.onPayload({
      payload: { user_id: OWNER, club_id: CLUB, reason: 'member_scope_changed', domains: [] },
    })
  );
}

beforeEach(() => {
  mounts = 0;
  delivered = [];
  model.role = 'owner';
  vi.useFakeTimers({ toFake: ['Date'] });
  stop = masterBus.subscribe('GAME_MANAGEMENT_ACCESS_CHANGED', ({ payload }) => {
    delivered.push(payload);
  });
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});

describe('a scope change below you never restarts Player Management', () => {
  it('twenty joins, leaves and agent moves keep the page, its search and its mount', () => {
    render(page());
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'KingFish' } });
    for (let i = 0; i < 20; i++) scopeChangedBelowOwner();
    expect(delivered).toHaveLength(20);
    expect(delivered[0]).toMatchObject({ clubId: CLUB, recheck: true, members: true });
    expect(mounts).toBe(1);
    expect(screen.getByLabelText('Search')).toHaveValue('KingFish');
  });

  it('a relay of the same signal from another open tab keeps it too', () => {
    render(page());
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'KingFish' } });
    vi.setSystemTime((clock += 1_000));
    act(() =>
      masterBus.emit(
        'GAME_MANAGEMENT_ACCESS_CHANGED',
        { userId: OWNER, clubId: CLUB, scope: 'club', scopeId: CLUB, recheck: true, members: true },
        true
      )
    );
    expect(mounts).toBe(1);
    expect(screen.getByLabelText('Search')).toHaveValue('KingFish');
  });

  it("the viewer's own verified access changing still restarts it", () => {
    const view = render(page());
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'KingFish' } });
    scopeChangedBelowOwner();
    model.role = 'agent';
    view.rerender(page());
    expect(mounts).toBe(2);
    expect(screen.getByLabelText('Search')).toHaveValue('');
  });

  it('every listener reads a members change as a change below the viewer, never its own', () => {
    // The roster re-reads on its floor; it no longer relies on a restart.
    expect(source('src/pages/ClubMembersPage.tsx')).toMatch(
      /\['CLUB_JOINED', 'CLUB_LEFT', 'MEMBER_ROLE_CHANGED', 'GAME_MANAGEMENT_ACCESS_CHANGED'\],[\s\S]{0,260}scheduleStructuralRefresh\(\)/
    );
    // One player's pages check access to THAT player at once.
    for (const path of ['src/pages/MemberManagementPage.tsx', 'src/pages/PlayerStatisticsPage.tsx'])
      expect(source(path), path).toMatch(/if \(change\?\.recheck && !change\.members\)/);
    // The Agent Dashboard re-reads in place instead of being rebuilt.
    const agents = source('src/pages/AgentDashboardPage.tsx');
    expect(agents).toMatch(
      /if \(change\?\.recheck && !change\.members\) quietly\(event\);\s*else afterAction\(event\);/
    );
    expect(agents).toMatch(/<AgentDashboardContent key=\{key\} \/>/);
  });
});
