import '@testing-library/jest-dom/vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RosterReadTimeoutError,
  computeRosterRetryDelay,
  isServerTerminatedRosterTimeout,
  isTransientRosterReadError,
  runRosterReadWithRetry,
} from '../../src/utils/rosterReadReliability';
import RosterConnectionStatus from '../../src/components/club/RosterConnectionStatus';
import { readRosterCache } from '../../src/lib/rosterCache';

const PAGE = readFileSync(resolve(__dirname, '../../src/pages/ClubMembersPage.tsx'), 'utf8');
const SERVICE = readFileSync(resolve(__dirname, '../../src/services/ClubRosterService.ts'), 'utf8');
const CHANNEL = readFileSync(resolve(__dirname, '../../src/hooks/useMasterBusChannel.ts'), 'utf8');
const CACHE = readFileSync(resolve(__dirname, '../../src/lib/rosterCache.ts'), 'utf8');
const CSS = readFileSync(resolve(__dirname, '../../src/pages/ClubMembersPage.css'), 'utf8');
const POLICY = readFileSync(resolve(__dirname, '../../src/lib/rosterLoadPolicy.ts'), 'utf8');

describe('Player Command resilient reads', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('retries a transient Supabase-shaped failure and returns the recovered result', async () => {
    const read = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockRejectedValueOnce({ message: 'Failed to fetch', status: 503 })
      .mockResolvedValue('live roster');

    const result = runRosterReadWithRetry(read, {
      attempts: 3,
      baseDelayMs: 100,
      random: () => 0.5,
    });

    await vi.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toBe('live roster');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('does not retry authorization failures', async () => {
    const read = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockRejectedValue({ message: 'JWT expired', status: 401 });

    await expect(runRosterReadWithRetry(read, { attempts: 3 })).rejects.toMatchObject({
      status: 401,
    });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('aborts during backoff instead of issuing a superseded request', async () => {
    const controller = new AbortController();
    const read = vi
      .fn<(signal: AbortSignal) => Promise<string>>()
      .mockRejectedValue(new TypeError('Failed to fetch'));
    const result = runRosterReadWithRetry(read, {
      attempts: 3,
      baseDelayMs: 500,
      signal: controller.signal,
      random: () => 0.5,
    });

    await vi.advanceTimersByTimeAsync(0);
    controller.abort();

    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('turns an attempt deadline into a retryable timeout', async () => {
    const read = vi.fn<(signal: AbortSignal) => Promise<string>>(
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        })
    );
    const result = runRosterReadWithRetry(read, {
      attempts: 2,
      timeoutMs: 50,
      baseDelayMs: 10,
      random: () => 0.5,
    });
    const rejection = expect(result).rejects.toBeInstanceOf(RosterReadTimeoutError);

    await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(50);

    await rejection;
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('uses capped exponential jitter instead of synchronized fixed retries', () => {
    expect(computeRosterRetryDelay(0, 1_000, 30_000, () => 0)).toBe(800);
    expect(computeRosterRetryDelay(1, 1_000, 30_000, () => 0.5)).toBe(2_000);
    expect(computeRosterRetryDelay(8, 1_000, 30_000, () => 1)).toBe(30_000);
  });

  it('classifies SQLSTATE 57014 statement timeouts as transient and server-terminated without misparsing 5-digit SQLSTATEs as HTTP statuses', () => {
    expect(
      isTransientRosterReadError({
        code: '57014',
        message: 'canceling statement due to statement timeout',
      })
    ).toBe(true);
    expect(
      isServerTerminatedRosterTimeout({
        code: '57014',
        message: 'canceling statement due to statement timeout',
      })
    ).toBe(true);
    expect(
      isTransientRosterReadError({
        code: '42501',
        message: 'permission denied (network check)',
      })
    ).toBe(false);
    expect(
      isServerTerminatedRosterTimeout({
        code: '42501',
        message: 'permission denied',
      })
    ).toBe(false);
  });
});

describe('Player Command connection truth', () => {
  const syncedAt = Date.UTC(2026, 7, 30, 20, 15, 0);

  it('keeps cached rows visibly marked stale until a live read succeeds', () => {
    const retry = vi.fn();
    render(
      <RosterConnectionStatus
        state="stale"
        hasData
        lastSuccessfulSyncAt={syncedAt}
        onRetry={retry}
      />
    );

    const status = screen.getByRole('status');
    const retryButton = screen.getByRole('button', { name: /Retry Live Sync/i });
    expect(status).toHaveAttribute('data-connection-state', 'stale');
    expect(status).toHaveTextContent(/Showing The Last Verified Roster/i);
    // The club's clock is Chicago (12 AM America/Chicago day), never UTC.
    expect(status).toHaveTextContent('Last Verified Read Aug 30, 2026 3:15:00 PM Chicago Time.');
    expect(status).not.toHaveTextContent('UTC');
    expect(status).not.toContainElement(retryButton);
    fireEvent.click(retryButton);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('does not claim a saved roster exists when the first live read failed', () => {
    render(<RosterConnectionStatus state="stale" hasData={false} onRetry={() => undefined} />);

    expect(screen.getByRole('status')).toHaveTextContent(/Could Not Be Loaded/i);
    expect(screen.getByRole('status')).not.toHaveTextContent(/Showing The Last Verified Roster/i);
  });

  it('distinguishes offline and realtime-reconnecting states', () => {
    const { rerender } = render(
      <RosterConnectionStatus state="offline" hasData onRetry={() => undefined} />
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Connection Lost/i);

    rerender(<RosterConnectionStatus state="reconnecting" hasData onRetry={() => undefined} />);
    expect(screen.getByRole('status')).toHaveTextContent(/Live Updates Interrupted/i);
  });

  it('does not crash or invent a timestamp for a cached read outside the Date range', () => {
    render(
      <RosterConnectionStatus
        state="stale"
        hasData
        lastSuccessfulSyncAt={8_640_000_000_000_001}
        onRetry={() => undefined}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('No Verified Read Yet.');
    expect(screen.getByRole('button', { name: /Retry Live Sync/i })).toBeEnabled();
  });

  it('keeps healthy connection truth visible without inventing a verified-read timestamp', () => {
    const { rerender } = render(
      <RosterConnectionStatus state="live" hasData onRetry={() => undefined} />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Live Updates Connected. No Verified Read Yet.'
    );
    expect(screen.queryByRole('button', { name: /Retry Live Sync/i })).not.toBeInTheDocument();
    rerender(
      <RosterConnectionStatus
        state="live"
        hasData
        lastSuccessfulSyncAt={syncedAt}
        onRetry={() => undefined}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Live Updates Connected. Last Verified Read Aug 30, 2026 3:15:00 PM Chicago Time.'
    );
    expect(screen.getByRole('status')).not.toHaveTextContent('No Verified Read Yet.');
  });
});

describe('Player Command resilience wiring', () => {
  it('routes both first-page reads through the bounded retry utility', () => {
    expect(SERVICE.match(/runRosterReadWithRetry/g)?.length).toBeGreaterThanOrEqual(3);
    expect(SERVICE).toContain('{ attempts: 1, signal: query.signal, timeoutMs: 40_000 }');
    expect(PAGE).toContain('signal: controller.signal');
    expect(PAGE).toContain(
      'ClubRosterService.getSummary(resolvedClubId, summaryController.signal)'
    );
  });

  it('does not multiply an expensive cold page read across nested retry loops', () => {
    expect(PAGE).not.toContain('recoveryScheduled');
    expect(PAGE).not.toContain('scheduleConnectionRecovery');
    expect(SERVICE).not.toContain('{ attempts: 3, signal: query.signal');
    expect(SERVICE).not.toContain('{ signal: query.signal, timeoutMs: 8_000 }');
  });

  it('normalizes an older sparse cache row before the UI can render it', () => {
    const cachedAt = Date.now();
    sessionStorage.setItem(
      'roster_cache_v5_viewer_club',
      JSON.stringify({
        version: 5,
        at: cachedAt,
        rows: [{ user_id: 'player-1', alias: 'KingFish' }],
        summary: {
          viewer_role: 'player',
          capabilities: {
            can_view_financials: false,
            can_export: false,
            can_manage_members: false,
            can_view_notes: false,
          },
          counts: { total: 1, online: 0, seated: 0, agents: 0, admins: 0 },
          data_version: null,
          page_size: 80,
        },
      })
    );

    const cached = readRosterCache('viewer', 'club');
    expect(cached?.cachedAt).toBe(cachedAt);
    expect(cached?.rows[0]).toMatchObject({
      user_id: 'player-1',
      alias: 'KingFish',
      role: 'player',
      player_wallet: null,
      is_online: false,
    });
  });

  it('uses strict route resolution and gives a failed resolver a working retry path', () => {
    expect(PAGE).toContain('resolveClubUUIDStrict(routeClub)');
    expect(PAGE).toContain('error instanceof ClubNotFoundError');
    expect(PAGE).toContain('setResolutionAttempt((current) => current + 1)');
    expect(PAGE).toContain('onClick={retryLiveSync}');
  });

  it('keeps the cache timestamp and exposes realtime recovery completion', () => {
    expect(CACHE).toContain('cachedAt: parsed.at');
    expect(PAGE).toContain('setLastSuccessfulSyncAt(cached.cachedAt)');
    expect(CHANNEL).toContain('onSubscriptionStatus?: (status: string) => void');
    expect(PAGE).toContain("status !== 'SUBSCRIBED'");
  });

  it('uses inline persistent state instead of a repeated background failure toast', () => {
    expect(PAGE).toContain("setDataFreshness(directoryAvailableRef.current ? 'stale' : 'failed')");
    expect(PAGE).not.toContain("toast.error('Failed To Load Members')");
    expect(PAGE).toContain('<RosterConnectionStatus');
  });

  it('keeps the last-known-good cache through transient refreshes', () => {
    expect(PAGE.match(/purgeRosterCache/g)?.length).toBe(2);
    expect(PAGE).toMatch(/if \(!nextSummary\) {[\s\S]*purgeRosterCache/);
    expect(PAGE).not.toMatch(/const refresh = useCallback\([\s\S]*purgeRosterCache/);
  });

  it('revokes every previously loaded capability and cursor when access disappears', () => {
    expect(PAGE).toMatch(
      /if \(!nextSummary\) {[\s\S]*setSummary\(DEFAULT_SUMMARY\)[\s\S]*setCursor\(null\)[\s\S]*setHasMore\(false\)[\s\S]*setFilteredTotal\(0\)/
    );
  });

  it('maps a failed online read to a retryable connection state', () => {
    expect(PAGE).toContain("dataFreshness === 'failed'");
  });

  it('does not multiply a timed-out cold read and exposes the deliberate retry state', () => {
    expect(PAGE).not.toContain('scheduleConnectionRecovery');
    expect(PAGE).not.toContain('recoveryAttemptRef');
    expect(PAGE).toContain("reportError(error, 'ClubMembersPage.loadFirstPage')");
    expect(PAGE).toContain('setLoadError(!hasVerifiedDirectory)');
    expect(PAGE).toContain("setDataFreshness(hasVerifiedDirectory ? 'stale' : 'failed')");
  });

  it('keeps retry ownership on the visible refresh control', () => {
    expect(PAGE).not.toContain('recoveryRequestKeyRef');
    expect(PAGE).toContain(
      'await latestLoadRef.current({ forceSummary: true, preserveWindow: true })'
    );
    expect(PAGE).not.toContain('resetRecovery');
  });

  it('clears request-owned loading flags when the browser aborts work offline', () => {
    const offlineHandler = PAGE.slice(
      PAGE.indexOf('const handleOffline = () => {'),
      PAGE.indexOf('    };', PAGE.indexOf('const handleOffline = () => {'))
    );
    expect(offlineHandler).toContain('abortRef.current?.abort()');
    expect(offlineHandler).toContain('moreAbortRef.current?.abort()');
    expect(offlineHandler).toContain('clearTimeout(refreshTimerRef.current)');
    expect(offlineHandler).toContain('refreshTimerRef.current = null');
    expect(offlineHandler).toContain('summaryAbortRef.current?.abort()');
    expect(offlineHandler).toContain('summaryAbortRef.current = null');
    expect(offlineHandler).toContain('setLoadError(!directoryAvailableRef.current)');
    expect(offlineHandler).toContain('setLoading(false)');
    expect(offlineHandler).toContain('setIsRefreshing(false)');
    expect(offlineHandler).toContain('setLoadSlow(false)');
    expect(offlineHandler).toContain(
      "setSummaryFreshness(summaryAvailableRef.current ? 'stale' : 'failed')"
    );
    expect(offlineHandler).toContain(
      "setDataFreshness(directoryAvailableRef.current ? 'stale' : 'failed')"
    );
  });

  it('keeps a verified empty result distinct from a directory that never loaded', () => {
    const successfulPage = PAGE.slice(
      PAGE.indexOf('onPage: (page) => {'),
      PAGE.indexOf('onSummaryError:', PAGE.indexOf('onPage: (page) => {'))
    );
    const failedPage = PAGE.slice(
      PAGE.indexOf('onPageError: (error) => {'),
      PAGE.indexOf('      });', PAGE.indexOf('onPageError: (error) => {'))
    );
    expect(successfulPage).toContain('directoryAvailableRef.current = true');
    expect(successfulPage).toContain('setDirectoryAvailable(true)');
    expect(failedPage).toContain('const hasVerifiedDirectory = directoryAvailableRef.current');
    expect(failedPage).not.toContain('membersRef.current.length');
    expect(PAGE).toContain('const hasVerifiedDirectory = directoryAvailable');
    expect(PAGE).toContain('hasData={hasVerifiedDirectory}');
  });

  it('cancels the independent summary retry chain when the page goes offline or unmounts', () => {
    expect(PAGE).toContain('const summaryAbortRef = useRef<AbortController | null>(null)');
    expect(PAGE).toContain('const summaryController = new AbortController()');
    expect(PAGE).toContain(
      'ClubRosterService.getSummary(resolvedClubId, summaryController.signal)'
    );
    expect(PAGE.match(/summaryAbortRef\.current\?\.abort\(\)/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('waits for realtime recovery before reloading the authoritative roster', () => {
    const membershipChannel = PAGE.slice(PAGE.indexOf('`club-members-sync-${resolvedClubId}`'));
    const channelError = membershipChannel.slice(
      membershipChannel.indexOf('onSubscriptionError: () => {'),
      membershipChannel.indexOf('    },', membershipChannel.indexOf('onSubscriptionError: () => {'))
    );
    const channelRecovered = membershipChannel.slice(
      membershipChannel.indexOf("if (status !== 'SUBSCRIBED') return;"),
      membershipChannel.indexOf(
        '    },',
        membershipChannel.indexOf("if (status !== 'SUBSCRIBED') return;")
      )
    );
    expect(channelError).not.toContain('scheduleConnectionRecovery');
    expect(channelError).not.toContain('latestLoadRef');
    expect(channelRecovered).toContain('if (recovered) scheduleStructuralRefresh()');
  });

  it('does not export a previous query while the visible search is still settling', () => {
    const EXPORT_PAGE = readFileSync(
      resolve(__dirname, '../../src/pages/club/ClubRosterExportPage.tsx'),
      'utf8'
    );
    expect(EXPORT_PAGE).toContain('searchQuery.trim() !== debouncedSearch.trim()');
    expect(EXPORT_PAGE).toContain('isExporting || searchIsSettling');
  });

  it('exposes virtualized roster positions as one accessible list', () => {
    expect(PAGE).toContain('role="list"');
    expect(PAGE).toContain('role="listitem"');
    expect(PAGE).toMatch(/<div[\s\S]*className=\{`member-row[\s\S]*role="listitem"/);
    expect(PAGE).not.toMatch(/<article[\s\S]*role="listitem"/);
    expect(PAGE).toContain('aria-posinset={position}');
    expect(PAGE).toContain('aria-setsize={total}');
  });

  it('settles summary and directory reads independently', () => {
    expect(PAGE).toContain('settleRosterReadsIndependently');
    expect(POLICY).toContain('Promise.allSettled');
    expect(PAGE).toContain('RosterSummaryCoordinator');
    expect(PAGE).toContain("reportError(error, 'ClubMembersPage.loadSummary')");
    expect(PAGE).toMatch(
      /onPage: \(page\) => {[\s\S]*const nextRows = wallets\.reconcile\(page\.items, walletRevision\);[\s\S]*setMembers\(nextRows\)/
    );
  });

  /* The roster totals print in the page bar now (Dan 2026-10-17: the hero
     is gone). PageBar renders each as <dt>label</dt><dd>value</dd>, and the
     freshness line is the bar's own live status. */
  it('announces summary figures through the page bar and exposes independent freshness', () => {
    expect(PAGE).toMatch(
      /metrics=\{[\s\S]*label: 'Total Members', value: stat\(summary\.counts\.total\)/
    );
    expect(PAGE).toContain('status={summaryStatusMessage ?? undefined}');
    expect(PAGE).toContain("summaryFreshness === 'failed'");
  });

  it('compresses the console on short desktop viewports, with no hero left to size', () => {
    expect(CSS).toContain('@media (min-width: 721px) and (max-height: 820px)');
    expect(CSS).not.toContain('.members-hero');
  });

  it('retries server-terminated 57014/55P03 statement timeouts up to twice in getRosterPage and readMemberRpc', () => {
    expect(SERVICE).toContain(
      'retry < 2 && error && !attemptSignal.aborted && isServerTerminatedRosterTimeout(error)'
    );
    expect(
      isServerTerminatedRosterTimeout({
        code: '57014',
        message: 'canceling statement due to statement timeout',
      })
    ).toBe(true);
    expect(
      isServerTerminatedRosterTimeout({
        code: '55P03',
        message: 'canceling statement due to lock timeout',
      })
    ).toBe(true);
    expect(
      isTransientRosterReadError({
        code: '57014',
        message: 'canceling statement due to statement timeout',
      })
    ).toBe(true);
    expect(isTransientRosterReadError({ code: '42501', message: 'permission denied' })).toBe(false);
  });
});
