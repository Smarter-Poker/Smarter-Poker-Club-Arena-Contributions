/**
 * A FAILED RE-CHECK KEEPS THE VERIFIED CLUB (Dan 2026-11-29)
 *
 * Dan: the Player Management page "KEEPS RESETTING" and glitches over and
 * over. ClubWorkspaceProvider re-checks the viewer's club access on every
 * CLUB_UPDATED, MEMBER_ROLE_CHANGED and GAME_MANAGEMENT_ACCESS_CHANGED, and
 * when the network or a tab comes back. When such a re-check failed (a
 * timeout or an outage, after its retries) it cleared the club and set the
 * status to 'error', which every guard reads as "unmount the page": the
 * verified roster, cashier or operations page was replaced by the fault card
 * and later rebuilt from nothing.
 *
 * The rule: a failed re-check of an already verified club and account never
 * sets the status to 'error'. The page stays, marked stale, and is asked
 * again when the tab or the network comes back. Only an answer the server
 * gives (membership inactive or gone) replaces it. A first load still shows
 * the fault card when it cannot be verified. Re-checks run one at a time, a
 * signal that arrives while one is out is kept, and the reads land in order.
 */
import { act, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const reads = vi.hoisted(() => ({ membership: vi.fn(), profile: vi.fn() }));
const bus = vi.hoisted(() => ({ handlers: new Map<string, Array<() => void>>() }));

vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'owner' }, isHydrating: false }),
}));
vi.mock('../src/core/MasterBus', () => ({
  masterBus: {
    subscribeDebounced: (event: string, handler: () => void) => {
      const list = bus.handlers.get(event) ?? [];
      list.push(handler);
      bus.handlers.set(event, list);
      return () =>
        bus.handlers.set(
          event,
          (bus.handlers.get(event) ?? []).filter((h) => h !== handler)
        );
    },
  },
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      Object.assign(chain, {
        select: self,
        eq: self,
        abortSignal: self,
        maybeSingle: table === 'club_members' ? reads.membership : reads.profile,
      });
      return chain;
    },
  },
}));

import { ClubWorkspaceProvider, useClubWorkspace } from '../src/contexts/ClubWorkspaceContext';
// The provider loads its retry helper lazily; load it once here so a fake
// clock is not waiting on a module import.
import '../src/utils/retryFetch';

const CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const seen: string[] = [];
let mounts = 0;

function VerifiedPage() {
  useEffect(() => {
    mounts += 1;
  }, []);
  return <span>Player Management</span>;
}

function Probe() {
  const workspace = useClubWorkspace();
  seen.push(workspace.status);
  return (
    <div>
      <span data-testid="status">{workspace.status}</span>
      {workspace.isStale && <span>stale</span>}
      {workspace.status === 'ready' ? <VerifiedPage /> : null}
    </div>
  );
}

const active = { data: { role: 'owner', status: 'active' }, error: null };
const outage = () => Promise.reject(new Error('database connection unavailable'));

async function openVerified() {
  reads.membership.mockResolvedValue(active);
  render(
    <MemoryRouter initialEntries={[`/clubs/${CLUB}/members`]}>
      <ClubWorkspaceProvider>
        <Probe />
      </ClubWorkspaceProvider>
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(screen.getByTestId('status').textContent).toBe('ready');
  seen.length = 0;
}

const signal = async (event: string) => {
  await act(async () => {
    for (const handler of bus.handlers.get(event) ?? []) handler();
    await vi.advanceTimersByTimeAsync(20_000);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  reads.membership.mockReset();
  reads.profile.mockReset();
  reads.profile.mockResolvedValue({ data: { role: 'player' }, error: null });
  bus.handlers.clear();
  seen.length = 0;
  mounts = 0;
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a failed re-check keeps the verified club', () => {
  it.each(['CLUB_UPDATED', 'MEMBER_ROLE_CHANGED', 'GAME_MANAGEMENT_ACCESS_CHANGED'])(
    'a %s re-check that cannot be answered never puts up the fault card',
    async (event) => {
      await openVerified();
      const before = mounts;
      reads.membership.mockReset();
      reads.membership.mockImplementation(outage);
      await signal(event);
      expect(reads.membership.mock.calls.length).toBeGreaterThan(1); // it retried
      expect(seen).not.toContain('error');
      expect(seen).not.toContain('loading');
      expect(screen.getByTestId('status').textContent).toBe('ready');
      expect(screen.getByText('stale')).toBeInTheDocument();
      expect(mounts, 'the verified page was never unmounted and rebuilt').toBe(before);
      expect(screen.getByText('Player Management')).toBeInTheDocument();
    }
  );

  it('the network coming back re-checks, and a failure there keeps the page too', async () => {
    await openVerified();
    reads.membership.mockReset();
    reads.membership.mockImplementation(outage);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(seen).not.toContain('error');
    expect(screen.getByTestId('status').textContent).toBe('ready');
  });

  it('a stale page is asked again when the tab comes back, and is fresh once answered', async () => {
    await openVerified();
    reads.membership.mockReset();
    reads.membership.mockImplementation(outage);
    await signal('CLUB_UPDATED');
    expect(screen.getByText('stale')).toBeInTheDocument();
    reads.membership.mockReset();
    reads.membership.mockResolvedValue(active);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(reads.membership).toHaveBeenCalled();
    expect(screen.queryByText('stale')).not.toBeInTheDocument();
    expect(screen.getByTestId('status').textContent).toBe('ready');
  });

  it('an answer the server does give still takes the page away', async () => {
    await openVerified();
    reads.membership.mockReset();
    reads.membership.mockResolvedValue({ data: { role: 'owner', status: 'removed' }, error: null });
    await signal('MEMBER_ROLE_CHANGED');
    expect(screen.getByTestId('status').textContent).toBe('denied');
    expect(screen.queryByText('Player Management')).not.toBeInTheDocument();
  });

  it('a first load that cannot be verified still shows the fault card', async () => {
    reads.membership.mockImplementation(outage);
    render(
      <MemoryRouter initialEntries={[`/clubs/${CLUB}/members`]}>
        <ClubWorkspaceProvider>
          <Probe />
        </ClubWorkspaceProvider>
      </MemoryRouter>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(screen.getByTestId('status').textContent).toBe('error');
  });

  it('re-checks run one at a time, a signal during one is kept, and they land in order', async () => {
    await openVerified();
    reads.membership.mockReset();
    const pending: Array<(value: unknown) => void> = [];
    let inFlight = 0;
    let most = 0;
    reads.membership.mockImplementation(
      () =>
        new Promise((resolve) => {
          inFlight += 1;
          most = Math.max(most, inFlight);
          pending.push((value) => {
            inFlight -= 1;
            resolve(value);
          });
        })
    );
    await act(async () => {
      for (const handler of bus.handlers.get('CLUB_UPDATED') ?? []) handler();
      await vi.advanceTimersByTimeAsync(10);
      for (const handler of bus.handlers.get('MEMBER_ROLE_CHANGED') ?? []) handler();
      for (const handler of bus.handlers.get('GAME_MANAGEMENT_ACCESS_CHANGED') ?? []) handler();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(pending).toHaveLength(1);
    // The older read answers "denied" first; the queued read then says active.
    await act(async () => {
      pending[0]({ data: { role: 'owner', status: 'removed' }, error: null });
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(pending).toHaveLength(2);
    await act(async () => {
      pending[1](active);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(most).toBe(1);
    expect(pending).toHaveLength(2);
    expect(screen.getByTestId('status').textContent).toBe('ready');
  });
});
