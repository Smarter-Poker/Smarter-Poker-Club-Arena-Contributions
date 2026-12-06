import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sliceBlockAfter } from '../helpers/sourceWindow';

const { mockFrom, mockGetChannels, mockRemoveChannel, mockChannel, mockGetSession } = vi.hoisted(
  () => ({
    mockFrom: vi.fn(),
    mockGetChannels: vi.fn(() => []),
    mockRemoveChannel: vi.fn(() => Promise.resolve('ok')),
    mockChannel: vi.fn(),
    mockGetSession: vi.fn(() => Promise.resolve({ data: { session: null }, error: null })),
  })
);

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: mockFrom,
    getChannels: mockGetChannels,
    removeChannel: mockRemoveChannel,
    channel: mockChannel,
    auth: {
      getSession: mockGetSession,
    },
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

vi.mock('../../src/services/OfflineQueueService', () => ({
  OfflineQueueService: {
    replayQueue: vi.fn(() => Promise.resolve()),
  },
}));

import { clearClubUUIDCache, resolveClubUUID } from '../../src/utils/clubIdResolver';
import { useVisibilityRefresh } from '../../src/hooks/useVisibilityRefresh';
import { supabaseConnectionWatchdog } from '../../src/utils/supabaseConnectionWatchdog';
import { TableWebSocket } from '../../src/services/TableWebSocket';
import { NATIVE_RESUME_EVENT } from '../../src/lib/nativeResume';

const ROOT = path.resolve(__dirname, '../..');

describe('Phase 2 client hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    clearClubUUIDCache();
  });

  afterEach(() => {
    supabaseConnectionWatchdog.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('resolveClubUUID in-flight coalescing', () => {
    it('coalesces concurrent calls for the same club code into one Supabase query', async () => {
      const targetUuid = '11111111-2222-3333-4444-555555555555';
      let resolveQuery!: (value: { data: { id: string } | null; error: null }) => void;
      const queryPromise = new Promise<{ data: { id: string } | null; error: null }>((res) => {
        resolveQuery = res;
      });
      const maybeSingle = vi.fn(() => queryPromise);
      const eq = vi.fn(() => ({ maybeSingle }));
      const select = vi.fn(() => ({ eq }));
      mockFrom.mockReturnValue({ select });

      const p1 = resolveClubUUID('25450');
      const p2 = resolveClubUUID('25450');
      expect(mockFrom).toHaveBeenCalledTimes(1);

      resolveQuery({ data: { id: targetUuid }, error: null });
      const [id1, id2] = await Promise.all([p1, p2]);
      expect(id1).toBe(targetUuid);
      expect(id2).toBe(targetUuid);
      expect(mockFrom).toHaveBeenCalledTimes(1);
    });

    it('clears in-flight entry after settlement so unresolved lookups can retry', async () => {
      const targetUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
      const maybeSingle = vi
        .fn()
        .mockResolvedValueOnce({ data: null, error: { message: 'blip' } })
        .mockResolvedValueOnce({ data: { id: targetUuid }, error: null });
      const eq = vi.fn(() => ({ maybeSingle }));
      const select = vi.fn(() => ({ eq }));
      mockFrom.mockReturnValue({ select });

      const first = await resolveClubUUID('99999');
      expect(first).toBe('99999');

      const second = await resolveClubUUID('99999');
      expect(second).toBe(targetUuid);
      expect(mockFrom).toHaveBeenCalledTimes(2);
    });
  });

  describe('useVisibilityRefresh pageshow handling', () => {
    it('refreshes on pageshow when stale, deduplicates concurrent calls, and cleans up', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));

      let finishRefresh!: () => void;
      const refreshFn = vi.fn(
        () =>
          new Promise<void>((res) => {
            finishRefresh = res;
          })
      );

      const { unmount } = renderHook(() => useVisibilityRefresh(refreshFn));

      // Advance past 30s staleness threshold
      vi.advanceTimersByTime(35_000);

      const pageshowEvent = new Event('pageshow') as PageTransitionEvent;
      Object.defineProperty(pageshowEvent, 'persisted', { value: true });

      await act(async () => {
        window.dispatchEvent(pageshowEvent);
        // Second event while first is in-flight must be ignored via shared isRefreshingRef
        window.dispatchEvent(pageshowEvent);
      });
      expect(refreshFn).toHaveBeenCalledTimes(1);

      await act(async () => {
        finishRefresh();
      });

      // Immediately after refresh completes, lastFetchRef is fresh so another pageshow is skipped
      await act(async () => {
        window.dispatchEvent(pageshowEvent);
      });
      expect(refreshFn).toHaveBeenCalledTimes(1);

      // After unmount, pageshow listener must be removed
      unmount();
      vi.advanceTimersByTime(40_000);
      await act(async () => {
        window.dispatchEvent(pageshowEvent);
      });
      expect(refreshFn).toHaveBeenCalledTimes(1);
    });
  });

  describe('supabaseConnectionWatchdog pageshow and retry jitter', () => {
    it('triggers health check on pageshow, cleans up on stop, and jitters retry delay by up to 30%', async () => {
      vi.useFakeTimers();
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue({ ok: false } as unknown as Response);

      supabaseConnectionWatchdog.start();

      // Dispatch pageshow to trigger immediate health check (which fails -> scheduleRetry)
      window.dispatchEvent(new Event('pageshow'));
      await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

      // First retry base is 5000ms; with Math.random() === 0.5, 30% jitter adds 750ms -> 5750ms
      const retryCalls = setTimeoutSpy.mock.calls.filter(([, ms]) => ms === 5750);
      expect(retryCalls.length).toBeGreaterThanOrEqual(1);

      // Stop must remove the pageshow listener
      supabaseConnectionWatchdog.stop();
      fetchSpy.mockClear();
      window.dispatchEvent(new Event('pageshow'));
      await Promise.resolve();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('TableWebSocket pageshow and NATIVE_RESUME_EVENT wake listeners', () => {
    it('reconnects on pageshow and NATIVE_RESUME_EVENT and cleans up on disconnect', async () => {
      const ws = new TableWebSocket('table-1', 'user-1', 'Alice');
      const connectSpy = vi.spyOn(ws, 'connect').mockResolvedValue(false);

      window.dispatchEvent(new Event('pageshow'));
      expect(connectSpy).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event(NATIVE_RESUME_EVENT));
      expect(connectSpy).toHaveBeenCalledTimes(2);

      await ws.disconnect();
      connectSpy.mockClear();

      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event(NATIVE_RESUME_EVENT));
      expect(connectSpy).not.toHaveBeenCalled();
    });
  });

  describe('ClubHomePage cash toggle, RUNNING occupancy guard, pageshow waitlist, and union coalescing', () => {
    const clubHomeSrc = readFileSync(path.join(ROOT, 'src/pages/ClubHomePage.tsx'), 'utf8');

    it('renders Active Now and All Games toggle bound to showEmptyTables only when showsCash is true', () => {
      expect(clubHomeSrc).toContain('<LobbyFilterLabel>Active Now</LobbyFilterLabel>');
      expect(clubHomeSrc).toContain('<LobbyFilterLabel>All Games</LobbyFilterLabel>');
      expect(clubHomeSrc).toContain('setShowEmptyTables(false)');
      expect(clubHomeSrc).toContain('setShowEmptyTables(true)');
    });

    it('guards RUNNING cash filter with occupancy > 0', () => {
      const block = sliceBlockAfter(
        clubHomeSrc,
        "if (gameType === 'ALL' && cashStatusFilter === 'RUNNING')"
      );
      expect(block).toContain('cashEntry(table as unknown as LobbyTableRow).players');
    });

    it('attaches and cleans up pageshow on the waitlist visibility listener', () => {
      expect(clubHomeSrc).toContain("window.addEventListener('pageshow', onVisibilityChange)");
      expect(clubHomeSrc).toContain("window.removeEventListener('pageshow', onVisibilityChange)");
    });

    it('coalesces union_clubs lookups between setupRealtime and loadClubData', () => {
      expect(clubHomeSrc).toContain('inFlightUnionLookups');
      expect(clubHomeSrc).toContain('recentUnionLookups');
    });
  });

  describe('ClubDetailPage active-first table sort and single union_clubs query', () => {
    const clubDetailSrc = readFileSync(path.join(ROOT, 'src/pages/ClubDetailPage.tsx'), 'utf8');

    it('sorts occupied tables before empty tables by descending currentPlayers', () => {
      expect(clubDetailSrc).toContain(
        '(b.currentPlayers > 0 ? 1 : 0) - (a.currentPlayers > 0 ? 1 : 0) ||'
      );
      expect(clubDetailSrc).toContain('b.currentPlayers - a.currentPlayers');
    });

    it('queries union_clubs once inside loadClubData Promise.all and resets isInUnion explicitly', () => {
      const matches = clubDetailSrc.match(/\.from\('union_clubs'\)/g) || [];
      expect(matches).toHaveLength(1);
      expect(clubDetailSrc).toContain('setIsInUnion(Boolean(ucRow))');
    });
  });
});
