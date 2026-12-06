import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  addClub: vi.fn(),
  getUserMemberships: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../../src/hooks/useUnionRouteId', () => ({
  useUnionRouteId: () => ({
    unionId: 'union-1',
    unionRef: 'midway-union',
    resolutionStatus: 'ready',
    retryResolution: () => {},
  }),
}));
vi.mock('../../src/services/UnionService', () => ({
  unionService: {
    getUnion: vi.fn().mockResolvedValue({
      id: 'union-1',
      slug: 'midway-union',
      name: 'Midway Union',
      description: 'Test Union',
      ownerId: 'owner-other',
      isPublic: true,
      memberCount: 20,
      clubCount: 1,
      totalRake: 0,
      level: 1,
      settings: { revenueSharePercent: 10, sharedPlayerPool: true, crossClubTournaments: false },
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    }),
    getUnionClubs: vi.fn().mockResolvedValue([]),
    getSettlementReport: vi.fn().mockResolvedValue(null),
    getOnlineCount: vi.fn().mockResolvedValue(5),
    isUnionAdmin: vi.fn().mockResolvedValue(false),
    updateUnion: vi.fn(),
    addClub: mocks.addClub,
  },
}));
vi.mock('../../src/services/UnionApiService', () => ({ unionApi: { requestLeave: vi.fn() } }));
vi.mock('../../src/services/TableService', () => ({
  tableService: { getUnionTables: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../../src/services/ClubsService', () => ({
  getUserMemberships: mocks.getUserMemberships,
}));
vi.mock('../../src/hooks/useAuthUser', () => ({
  // Empty string id bypasses the operator redirect guard so the Apply To Join flow renders.
  useAuthUser: () => ({ user: { id: '' } }),
}));
vi.mock('../../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('../../src/hooks/useKingsClubDisplayTotals', () => ({
  useKingsClubDisplayTotals: () => null,
}));
vi.mock('../../src/hooks/useTournamentScheduleList', () => ({
  useTournamentScheduleList: () => ({
    schedules: [],
    loading: false,
    error: null,
    updateActive: () => {},
  }),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => mocks.toast,
  useOptionalToast: () => null,
}));
vi.mock('../../src/components/club/GameCreationActions', () => ({ default: () => null }));
vi.mock('../../src/components/union/UnionClubGovernance', () => ({ default: () => null }));
vi.mock('../../src/components/club/CreateTournamentModal', () => ({ default: () => null }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/supabase', () => {
  const query = () => {
    const q: any = {
      select: () => q,
      eq: () => q,
      order: () => q,
      limit: () => Promise.resolve({ data: [], error: null }),
      then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
    };
    return q;
  };
  return { supabase: { from: query, rpc: vi.fn(), channel: vi.fn(), removeChannel: vi.fn() } };
});
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    getOrCreateChannel: () => {
      const ch: any = {};
      ch.on = () => ch;
      ch.subscribe = () => ch;
      return ch;
    },
    subscribeDebounced: () => () => {},
    removeRegisteredChannel: vi.fn(),
    emit: vi.fn(),
  },
}));

import UnionDetailPage from '../../src/pages/UnionDetailPage';

describe('UnionDetailPage club selector modal accessibility and busy lock', () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.addClub.mockReset();
    mocks.getUserMemberships.mockResolvedValue([
      { club: { id: 'club-1', club_id: 10001, name: 'Alpha Club', owner_id: '' } },
      { club: { id: 'club-2', club_id: 10002, name: 'Beta Club', owner_id: '' } },
    ]);
  });

  afterEach(() => {
    cleanup();
  });

  it('exposes dialog semantics, closes on Escape when idle, and blocks dismissal & double-submit while applying', async () => {
    let resolveAddClub!: (ok: boolean) => void;
    mocks.addClub.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAddClub = resolve;
        })
    );

    render(
      <MemoryRouter>
        <UnionDetailPage />
      </MemoryRouter>
    );

    const applyBtn = await screen.findByRole('button', { name: 'Apply To Join' });
    fireEvent.click(applyBtn);

    const dialog = await screen.findByRole('dialog', { name: 'Select Club' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'union-club-selector-title');

    // Escape closes when idle.
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Select Club' })).toBeNull();
    });

    // Reopen and trigger application.
    fireEvent.click(screen.getByRole('button', { name: 'Apply To Join' }));
    const reopened = await screen.findByRole('dialog', { name: 'Select Club' });
    const alphaBtn = screen.getByRole('button', { name: /Alpha Club/i });
    const betaBtn = screen.getByRole('button', { name: /Beta Club/i });
    const cancelBtn = screen.getByRole('button', { name: 'Cancel' });

    fireEvent.click(alphaBtn);
    // Second click in same tick must be ignored via applyingRef lock.
    fireEvent.click(betaBtn);
    expect(mocks.addClub).toHaveBeenCalledTimes(1);
    expect(mocks.addClub).toHaveBeenCalledWith('union-1', 'club-1');

    await waitFor(() => {
      expect(alphaBtn).toBeDisabled();
      expect(betaBtn).toBeDisabled();
      expect(cancelBtn).toBeDisabled();
    });

    // Escape, backdrop click, and Cancel must not dismiss while applying.
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(reopened.parentElement as HTMLElement);
    fireEvent.click(cancelBtn);
    expect(screen.getByRole('dialog', { name: 'Select Club' })).toBeInTheDocument();

    await act(async () => {
      resolveAddClub(true);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Select Club' })).toBeNull();
    });
  });
});
