import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../../src/lib/supabase';
import { clearUserCaches } from '../../src/utils/clearUserCaches';
import { hasUnsavedWork } from '../../src/lib/navigationGuard';
import { RakebackWeekSoFar } from '../../src/components/wallet/RakebackWeekSoFar';
import HandFlagControl from '../../src/components/handdetail/HandFlagControl';
import DisputeSubmitModal from '../../src/components/wallet/DisputeSubmitModal';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const CLUB_ID = '22222222-2222-4222-8222-222222222222';

const STABLE_AUTH = { user: { id: USER_ID }, isHydrating: false };
const STABLE_TOAST = {
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
};

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => STABLE_AUTH,
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => STABLE_TOAST,
}));

describe('Round 2 Slice 4 — Player Hub & Account Pages Hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('clearUserCaches purges NotificationsPage ca-notif-cache:* keys on sign-out while preserving unresolved money journals', () => {
    localStorage.setItem(
      'ca-notif-cache:v2:user-1',
      JSON.stringify([{ id: 'n1', title: 'Private' }])
    );
    localStorage.setItem('ca-notif-cache:v1:user-1', JSON.stringify([{ id: 'n0' }]));
    localStorage.setItem(
      'smarter-poker:cashier-transfer-recovery:v1:user-1',
      JSON.stringify({ opId: 'keep-me' })
    );

    clearUserCaches();

    expect(localStorage.getItem('ca-notif-cache:v2:user-1')).toBeNull();
    expect(localStorage.getItem('ca-notif-cache:v1:user-1')).toBeNull();
    // Unresolved money journals must remain untouched.
    expect(
      localStorage.getItem('smarter-poker:cashier-transfer-recovery:v1:user-1')
    ).not.toBeNull();
  });

  it('RakebackWeekSoFar updates in place via refreshKey without unmounting and preserves last verified data on transient refresh error', async () => {
    let calls = 0;
    const rpcSpy = vi.mocked(supabase.rpc);
    rpcSpy.mockImplementation((async (fn: string) => {
      if (fn !== 'fn_my_rakeback_week_so_far') return { data: null, error: null } as never;
      calls += 1;
      if (calls === 1) {
        return {
          data: {
            week_start: '2026-11-30T08:00:00Z',
            week_end: '2026-12-07T08:00:00Z',
            paid_at: '2026-12-07T10:00:00Z',
            clubs: [
              {
                club_id: CLUB_ID,
                club_name: 'Kings Club',
                rake_recorded: 500,
                cash_rake: 500,
                tournament_rake: 0,
                estimated_rakeback: 125,
                current_rate_pct: 25,
                last_recorded_at: '2026-12-01T12:00:00Z',
              },
            ],
          },
          error: null,
        } as never;
      }
      return { data: null, error: { message: 'transient network error' } } as never;
    }) as typeof supabase.rpc);

    const { rerender } = render(<RakebackWeekSoFar refreshKey={0} />);

    await waitFor(() => {
      expect(screen.getByText(/Kings Club/i)).toBeTruthy();
    });
    expect(calls).toBe(1);

    // Trigger background refresh via refreshKey prop; transient failure must keep verified Kings Club row.
    rerender(<RakebackWeekSoFar refreshKey={1} />);
    await waitFor(() => {
      expect(calls).toBe(2);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByText(/Kings Club/i)).toBeTruthy();
    expect(screen.queryByText(/This Week Is Unavailable/i)).toBeNull();
  });

  it('HandFlagControl holds unsaved work while a flag draft is typed and releases on clear/unmount', () => {
    expect(hasUnsavedWork()).toBe(false);
    const { unmount } = render(<HandFlagControl handId="hand-1" flag={null} flagKnown={true} />);

    const openBtn = screen.getByRole('button', { name: /flag/i });
    fireEvent.click(openBtn);
    expect(hasUnsavedWork()).toBe(false);

    const textarea = screen.getByRole('textbox');
    fireEvent.change(textarea, { target: { value: 'Suspicious collusion on river' } });
    expect(hasUnsavedWork()).toBe(true);

    unmount();
    expect(hasUnsavedWork()).toBe(false);
  });

  it('DisputeSubmitModal holds unsaved work while open and releases when closed', () => {
    expect(hasUnsavedWork()).toBe(false);
    const { rerender, unmount } = render(
      <MemoryRouter>
        <Routes>
          <Route
            path="*"
            element={<DisputeSubmitModal isOpen={true} onClose={vi.fn()} clubId={CLUB_ID} />}
          />
        </Routes>
      </MemoryRouter>
    );

    expect(hasUnsavedWork()).toBe(true);
    rerender(
      <MemoryRouter>
        <Routes>
          <Route
            path="*"
            element={<DisputeSubmitModal isOpen={false} onClose={vi.fn()} clubId={CLUB_ID} />}
          />
        </Routes>
      </MemoryRouter>
    );
    expect(hasUnsavedWork()).toBe(false);
    unmount();
  });

  it('Slice 4 source contracts pin root-cause hardening across PromoVault, Notifications, Friends, PublicProfile, Settings, Rakeback, HandHistory, Leaderboard, Profile, Wallet, SessionHistory, and PlayerStats', () => {
    const promoSrc = readFileSync('src/pages/PromoVaultPage.tsx', 'utf8');
    expect(promoSrc).toContain('buyInFlightRef');
    expect(promoSrc).toContain('grantInFlightRef');
    expect(promoSrc).toContain('grantDialogMounted');
    expect(promoSrc).toContain('holdUnsavedWork()');

    const notifSrc = readFileSync('src/pages/NotificationsPage.tsx', 'utf8');
    expect(notifSrc).toContain('!ownerRef.current?.inFlight');
    expect(notifSrc).toContain("document.visibilityState === 'hidden'");

    const friendsSrc = readFileSync('src/pages/FriendsPage.tsx', 'utf8');
    expect(friendsSrc).toContain('requestSeqRef');
    expect(friendsSrc).toContain('busyRequestId');
    expect(friendsSrc).toContain('holdUnsavedWork()');

    const pubProfileSrc = readFileSync('src/pages/PublicProfilePage.tsx', 'utf8');
    expect(pubProfileSrc).toContain('loadProfile({ silent: true })');
    expect(pubProfileSrc).toContain('setLoadError');

    const settingsSrc = readFileSync('src/pages/SettingsPage.tsx', 'utf8');
    expect(settingsSrc).toContain("select('is_vip, vip_tier, vip_expires_at')");
    expect(settingsSrc).toContain('resolveVipStatus(data)');
    expect(settingsSrc).toContain('const exportError =');
    expect(settingsSrc).toContain('holdUnsavedWork()');

    const rakebackSrc = readFileSync('src/pages/RakebackPage.tsx', 'utf8');
    // Unpublished rakeback_periods table must not open a dead realtime subscription.
    expect(rakebackSrc).not.toMatch(/table:\s*['"]rakeback_periods['"]/);
    expect(rakebackSrc).toContain('loadRakebackDataRef.current({ silent: true })');

    const hhSrc = readFileSync('src/pages/HandHistoryPage.tsx', 'utf8');
    expect(hhSrc).not.toContain("'TABLE_CREATED'");
    expect(hhSrc).toContain('preserveLoaded');

    const lbSrc = readFileSync('src/pages/LeaderboardPage.tsx', 'utf8');
    expect(lbSrc).not.toMatch(
      /setTimeout\(\(\)\s*=>\s*\{[\s\S]{0,80}setLoading\(false\)[\s\S]{0,40}5000/
    );
    expect(lbSrc).toContain('entriesLengthRef');
    expect(lbSrc).toContain('holdUnsavedWork()');

    const txSrc = readFileSync('src/pages/TransactionHistoryPage.tsx', 'utf8');
    expect(txSrc).toContain('<RakebackWeekSoFar refreshKey={generation} />');
    expect(txSrc).not.toContain('key={`week-${generation}`}');

    const sessionSrc = readFileSync('src/pages/SessionHistoryPage.tsx', 'utf8');
    expect(sessionSrc).toContain('useMasterBusChannel');
    expect(sessionSrc).toContain('hasDataRef.current = true');

    const profileSrc = readFileSync('src/pages/ProfilePage.tsx', 'utf8');
    expect(profileSrc).toContain('resolveVipStatus(profile)');
    expect(profileSrc).toContain('holdUnsavedWork()');

    const walletSrc = readFileSync('src/pages/PlayerWalletPage.tsx', 'utf8');
    expect(walletSrc).toContain('lifetimeSeqRef');
    expect(walletSrc).toContain('holdUnsavedWork()');

    const diamondHookSrc = readFileSync('src/hooks/useDiamondWalletSummary.ts', 'utf8');
    expect(diamondHookSrc).toContain("document.visibilityState === 'hidden'");

    const statsSrc = readFileSync('src/pages/PlayerStatsPage.tsx', 'utf8');
    expect(statsSrc).toContain('hasVerifiedForQuery');
  });
});
