import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/supabase', () => {
  const makeQuery = () => {
    const q: any = {
      select: () => q,
      eq: () => q,
      neq: () => q,
      in: () => q,
      order: () => q,
      limit: () => q,
      single: () => Promise.resolve({ data: null, error: null }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
    };
    return q;
  };
  return {
    supabase: {
      from: makeQuery,
      rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
      channel: vi.fn(),
      removeChannel: vi.fn(),
    },
    getAuthUser: vi.fn().mockResolvedValue({ data: { user: { id: 'owner-1' } } }),
  };
});

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    getOrCreateChannel: () => {
      const ch: any = {};
      ch.on = () => ch;
      ch.subscribe = () => ch;
      return ch;
    },
    subscribe: () => () => {},
    subscribeDebounced: () => () => {},
    removeRegisteredChannel: vi.fn(),
    emit: vi.fn(),
  },
}));

vi.mock('../../src/services/PresenceService', () => ({
  presenceService: {
    getClubOnlineCount: vi.fn().mockResolvedValue(0),
    subscribeToClub: vi.fn(() => () => {}),
    join: vi.fn(),
    leave: vi.fn(),
  },
}));

vi.mock('../../src/services/AgentService', () => ({
  AgentService: {
    getAgents: vi.fn().mockResolvedValue([]),
  },
  formatAgentRate: (v: number) => `${v}%`,
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

vi.mock('../../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('../../src/hooks/useKingsClubDisplayTotals', () => ({
  useKingsClubDisplayTotals: () => null,
}));
vi.mock('../../src/utils/clubIdResolver', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/clubIdResolver')>();
  return {
    ...actual,
    resolveClubUUID: vi.fn().mockResolvedValue('club-uuid-1'),
  };
});
vi.mock('../../src/utils/strictClubIdResolver', () => ({
  resolveClubLookupFilter: vi.fn().mockReturnValue({ column: 'id', value: 'club-uuid-1' }),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/components/admin/AdminCommandPalette', () => ({ default: () => null }));
vi.mock('../../src/components/admin/SecurityDashboard', () => ({ default: () => null }));
vi.mock('../../src/components/club/TableOperationsPanel', () => ({ default: () => null }));
vi.mock('../../src/components/club/ClubActivityFeed', () => ({ default: () => null }));
vi.mock('../../src/components/common/GlobalUXIndicators', () => ({ default: () => null }));

import ClubDetailPage from '../../src/pages/ClubDetailPage';

describe('ClubDetailPage agent management modal accessibility and Escape dismissal', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    sessionStorage.setItem(
      'club_detail_cache_club-uuid-1',
      JSON.stringify({
        cachedAt: Date.now(),
        club: {
          id: 'club-uuid-1',
          clubId: 54321,
          name: 'Midway Test Club',
          description: 'Test club',
          avatarUrl: '',
          isPublic: true,
          requiresApproval: false,
          memberCount: 12,
          tableCount: 1,
          activeTableCount: 1,
          createdAt: '2026-01-01T00:00:00Z',
          settings: {
            defaultRakePercent: 5,
            rakeCap: 3,
            allowStraddle: false,
            allowRunItTwice: true,
            allowRabbitHunt: true,
            minBuyInBB: 40,
            maxBuyInBB: 200,
          },
        },
        members: [],
        tables: [],
      })
    );
  });

  afterEach(() => {
    cleanup();
    sessionStorage.clear();
  });

  it('renders Agent Management modal with dialog role, aria-modal, aria-labelledby, and dismisses on Escape', async () => {
    render(
      <MemoryRouter initialEntries={['/clubs/club-uuid-1']}>
        <Routes>
          <Route path="/clubs/:clubId" element={<ClubDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    const agentsTab = await screen.findByRole('button', { name: /Agents/i });
    fireEvent.click(agentsTab);

    const openBtn = await screen.findByRole('button', { name: /\+ Manage Agents/i });
    fireEvent.click(openBtn);

    const dialog = await screen.findByRole('dialog', { name: 'Agent Management' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'club-agent-manager-title');

    // Focus trap keeps Tab cycling inside the modal controls.
    const closeBtn = screen.getByRole('button', { name: 'Close Agent Manager' });
    const link = screen.getByRole('link', { name: 'Open Agent Management' });
    link.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Escape closes the modal cleanly.
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Agent Management' })).toBeNull();
    });
  });
});
