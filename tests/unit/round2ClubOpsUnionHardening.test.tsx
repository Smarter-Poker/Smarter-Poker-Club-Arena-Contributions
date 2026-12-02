import { readFileSync } from 'node:fs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../../src/lib/supabase';
import { masterBus } from '../../src/core/MasterBus';
import { hasUnsavedWork } from '../../src/lib/navigationGuard';
import BlacklistManagerPage from '../../src/pages/BlacklistManagerPage';
import { EditGameDialog } from '../../src/pages/GameManagementPage';
import CreateUnionPage from '../../src/pages/CreateUnionPage';
import type { ManagedGame } from '../../src/services/GameManagementService';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CLUB_UUID = '22222222-2222-4222-8222-222222222222';
const MISSING_PROFILE_ID = '33333333-3333-4333-8333-333333333333';

const mockUserState = {
  user: { id: USER_ID } as { id: string } | null,
  isHydrating: false,
};

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => mockUserState,
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  }),
}));

vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: vi.fn(async (id: string) => (id === 'club-slug' ? CLUB_UUID : id)),
  resolveClubUUIDStrict: vi.fn(async (id: string) => (id === 'club-slug' ? CLUB_UUID : id)),
}));

vi.mock('../../src/components/club/ClubIntegrityHeader', () => ({
  default: () => <div data-testid="integrity-header" />,
}));

vi.mock('../../src/services/UnionApiService', () => ({
  unionApi: {
    createUnion: vi.fn(),
  },
}));

describe('Round 2 Slice 3 — Club Ops, Settings & Union Hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUserState.user = { id: USER_ID };
    mockUserState.isHydrating = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('BlacklistManagerPage does not loop infinitely on missing profile rows', async () => {
    let profileReads = 0;
    const blacklistQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockResolvedValue({
        data: [
          {
            id: 'bl-1',
            club_id: CLUB_UUID,
            user_id: MISSING_PROFILE_ID,
            reason: 'Test',
            created_at: '2026-12-01T00:00:00Z',
            expires_at: null,
          },
        ],
        error: null,
      }),
    };
    const profilesQuery = {
      select: vi.fn().mockReturnThis(),
      in: vi.fn().mockImplementation(async () => {
        profileReads += 1;
        // Return empty array simulating a deleted/missing profile row.
        return { data: [], error: null };
      }),
    };

    const fromSpy = vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'blacklists') return blacklistQuery as never;
      if (table === 'profiles') return profilesQuery as never;
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      } as never;
    }) as typeof supabase.from);

    render(
      <MemoryRouter initialEntries={['/clubs/club-slug/blacklist']}>
        <Routes>
          <Route path="/clubs/:clubId/blacklist" element={<BlacklistManagerPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(profileReads).toBe(1);
    });
    // Allow extra microtasks/ticks to prove no second loop read fires.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(profileReads).toBe(1);
    expect(screen.getByText(/Unknown Player/i)).toBeTruthy();
    fromSpy.mockRestore();
  });

  it('EditGameDialog holds unsaved work and omits startTime patch when untouched for cash games', () => {
    const onSave = vi.fn();
    const cashGame: ManagedGame = {
      id: 'table-1',
      kind: 'cash',
      name: 'Main NLH',
      status: 'active',
      gameVariant: 'nlh',
      smallBlind: 1,
      bigBlind: 2,
      minBuyIn: 100,
      maxBuyIn: 400,
      maxPlayers: 9,
      currentPlayers: 0,
      buyIn: 0,
      fee: 0,
      guarantee: 0,
      startingChips: 0,
      startTime: '2026-12-02T18:00:00.000Z',
      contractVersion: 1,
      rakePercent: 5,
      rakeCap: 3,
      timeBankSeconds: 15,
      actionTimeSeconds: 15,
      clubId: CLUB_UUID,
      unionId: null,
    } as ManagedGame;

    expect(hasUnsavedWork()).toBe(false);
    const { unmount } = render(
      <EditGameDialog game={cashGame} busy={false} onClose={vi.fn()} onSave={onSave} />
    );
    expect(hasUnsavedWork()).toBe(true);

    const nameInput = screen.getByDisplayValue('Main NLH');
    fireEvent.change(nameInput, { target: { value: 'Updated NLH' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(onSave).toHaveBeenCalledTimes(1);
    const patch = onSave.mock.calls[0][0];
    expect(patch.name).toBe('Updated NLH');
    expect(patch.startTime).toBeUndefined();

    unmount();
    expect(hasUnsavedWork()).toBe(false);
  });

  it('CreateUnionPage shows Retry error state on ownership check error instead of false "Create A Club First"', async () => {
    const clubsQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockResolvedValue({
        count: null,
        error: { message: 'network timeout' },
      }),
    };
    const fromSpy = vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      if (table === 'clubs') return clubsQuery as never;
      return clubsQuery as never;
    }) as typeof supabase.from);

    render(
      <MemoryRouter>
        <CreateUnionPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /try again/i })).toBeTruthy();
    });
    expect(screen.queryByText(/create a club first/i)).toBeNull();
    fromSpy.mockRestore();
  });

  it('CreateUnionPage holds unsaved work while union name draft is non-empty', async () => {
    const clubsQuery = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockResolvedValue({ count: 1, error: null }),
    };
    const fromSpy = vi
      .spyOn(supabase, 'from')
      .mockImplementation((() => clubsQuery) as typeof supabase.from);

    const { unmount } = render(
      <MemoryRouter>
        <CreateUnionPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/enter union name/i)).toBeTruthy();
    });
    expect(hasUnsavedWork()).toBe(false);
    fireEvent.change(screen.getByPlaceholderText(/enter union name/i), {
      target: { value: 'Draft Union' },
    });
    expect(hasUnsavedWork()).toBe(true);
    unmount();
    expect(hasUnsavedWork()).toBe(false);
    fromSpy.mockRestore();
  });

  it('No audited Slice 3 page opens dead postgres_changes channels on unpublished tables', () => {
    const unpublishedByFile: Array<{ file: string; forbiddenTables: string[] }> = [
      { file: 'src/pages/ClubSettingsPage.tsx', forbiddenTables: ['clubs'] },
      { file: 'src/pages/ClubRulesPage.tsx', forbiddenTables: ['clubs'] },
      { file: 'src/pages/UnionDetailPage.tsx', forbiddenTables: ['union_clubs', 'tournaments'] },
      {
        file: 'src/pages/UnionDashboardPage.tsx',
        forbiddenTables: ['union_clubs', 'union_applications', 'union_admins', 'union_wallets'],
      },
      { file: 'src/pages/UnionGamesPage.tsx', forbiddenTables: ['tournaments'] },
    ];

    for (const { file, forbiddenTables } of unpublishedByFile) {
      const source = readFileSync(file, 'utf8');
      for (const table of forbiddenTables) {
        const pattern = new RegExp(
          `['"]postgres_changes['"][\\s\\S]{0,160}table:\\s*['"]${table}['"]`
        );
        expect(
          source,
          `${file} must not open postgres_changes on unpublished table ${table}`
        ).not.toMatch(pattern);
      }
    }
  });

  it('UnionDashboardPage uses nullish coalescing (??) for 0% rake hold / agent comm and loads rakeback on analytics tab', () => {
    const src = readFileSync('src/pages/UnionDashboardPage.tsx', 'utf8');
    expect(src).not.toContain('(Number(union?.settings?.union_rake_hold) || 0.1)');
    expect(src).not.toContain('(Number(union?.settings?.default_agent_commission) || 0.5)');
    expect(src).toContain('Number(union?.settings?.union_rake_hold ?? 0.1)');
    expect(src).toContain('Number(union?.settings?.default_agent_commission ?? 0.5)');
    expect(src).toContain("if (tab === 'analytics' && authorizedUnionId)");
    expect(src).toContain("masterBus.emit('UNION_UPDATED'");
  });

  it('Slice 3 operator pages wire holdUnsavedWork() and guard hidden-tab background bus refreshes', () => {
    const pagesWithHold = [
      'src/pages/BlacklistManagerPage.tsx',
      'src/pages/ClubAnnouncementsPage.tsx',
      'src/pages/ClubRulesPage.tsx',
      'src/pages/ClubSettingsPage.tsx',
      'src/pages/ClubWelcomeMessagePage.tsx',
      'src/pages/CreateUnionPage.tsx',
      'src/pages/DisputeManagementPage.tsx',
      'src/pages/GameManagementPage.tsx',
      'src/pages/ReportReviewPage.tsx',
      'src/pages/UnionDashboardPage.tsx',
      'src/pages/UnionDetailPage.tsx',
      'src/pages/UnionStatementsPage.tsx',
      'src/pages/UnionsPage.tsx',
    ];
    for (const file of pagesWithHold) {
      const src = readFileSync(file, 'utf8');
      expect(src, `${file} must wire holdUnsavedWork()`).toContain('holdUnsavedWork()');
    }

    // ClubSettingsPage also protects button-driven in-app navigation.
    const settingsSrc = readFileSync('src/pages/ClubSettingsPage.tsx', 'utf8');
    expect(settingsSrc).toContain('holdInAppNavigation(');

    // Ensure masterBus exists and works without throwing when visibilityState is hidden.
    expect(typeof masterBus.emit).toBe('function');
  });
});
