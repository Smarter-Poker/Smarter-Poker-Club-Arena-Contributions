import { useCallback, useEffect, useRef, useState } from 'react';
import { masterBus } from '../../core/MasterBus';
import { clearStatsRangeMemo } from '../../lib/statsCache';
import type { StatsGameMode } from '../../services/statsGameMode';
import type { StatsClubId } from '../../services/statsScope';

/** The debounce that collapses one hand's several events into one read. */
export const STATS_INPUT_DEBOUNCE_MS = 2_000;
/** The rake panel re-reads for downline activity at most this often. */
export const STATS_RAKE_REFRESH_FLOOR_MS = 60_000;

interface StatsRefreshInputs {
  loadScopeKey: string;
  targetUserId?: string;
  isOwnProfile: boolean;
  gameMode: StatsGameMode;
  selectedClubId: StatsClubId;
}

export function useStatsRefreshInputs({
  loadScopeKey,
  targetUserId,
  isOwnProfile,
  gameMode,
  selectedClubId,
}: StatsRefreshInputs) {
  /**
   * The CURRENT loader. Both the shared debouncer and the in-flight replay
   * below read it, so neither can fire a copy captured under an older range.
   */
  const loadRef = useRef<
    ((opts?: { fresh?: boolean; background?: boolean }) => Promise<void>) | null
  >(null);
  const [liveRevision, setLiveRevision] = useState(0);
  const [rakeRevision, setRakeRevision] = useState(0);
  /** One debounce window collapses the several events emitted by one hand and
   * the pulse fallback into one read. The committed loadRef prevents an old
   * range closure from overwriting the current window. */
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** When the armed timer fires, so a personal input can bring a long rake wait forward. */
  const refreshDueAtRef = useRef(0);
  /** When the rake panel last re-read, for its floor. */
  const lastRakeRefreshAtRef = useRef(Number.NEGATIVE_INFINITY);
  const pendingInputs = useRef({ personal: false, rake: false });
  const flushVisibleInputs = useCallback(() => {
    if (document.visibilityState !== 'visible') return;
    const { personal, rake } = pendingInputs.current;
    if (!personal && !rake) return;
    /* A RAKE-ONLY INPUT WAITS FOR ITS FLOOR (2026-11-29). The rake panel hears
       record_changed for every hand of the viewer AND of every player below
       them in the agent chain; for an owner at the top of a club that is the
       whole fleet, about one a second, so the panel re-read every two seconds
       for as long as the page was open. The viewer's own results (a hero hand,
       a tournament entry) still re-read within the 2 s debounce. */
    const delay = personal
      ? STATS_INPUT_DEBOUNCE_MS
      : Math.max(
          STATS_INPUT_DEBOUNCE_MS,
          lastRakeRefreshAtRef.current + STATS_RAKE_REFRESH_FLOOR_MS - Date.now()
        );
    if (refreshTimerRef.current) {
      // Already armed. Only a personal input arriving during a long rake wait
      // brings the read forward; everything else joins the armed read.
      if (refreshDueAtRef.current - Date.now() <= delay) return;
      clearTimeout(refreshTimerRef.current);
    }
    refreshDueAtRef.current = Date.now() + delay;
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      if (document.visibilityState !== 'visible') return;
      const { personal, rake } = pendingInputs.current;
      pendingInputs.current = { personal: false, rake: false };
      if (personal || rake) {
        lastRakeRefreshAtRef.current = Date.now();
        setRakeRevision((revision) => revision + 1);
      }
      if (!personal) return;
      clearStatsRangeMemo();
      setLiveRevision((revision) => revision + 1);
      void loadRef.current?.({ fresh: true, background: true });
    }, delay);
  }, []);
  const scheduleRefresh = useCallback(() => {
    pendingInputs.current.personal = true;
    flushVisibleInputs();
  }, [flushVisibleInputs]);
  const scheduleRakeRefresh = useCallback(() => {
    pendingInputs.current.rake = true;
    flushVisibleInputs();
  }, [flushVisibleInputs]);
  useEffect(() => {
    document.addEventListener('visibilitychange', flushVisibleInputs);
    return () => {
      document.removeEventListener('visibilitychange', flushVisibleInputs);
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
      pendingInputs.current = { personal: false, rake: false };
    };
  }, [flushVisibleInputs, loadScopeKey]);
  // A completed hero hand changes personal results. Wallet and credit events can
  // describe another member or an unrelated transfer; only a tournament entry
  // transaction also changes the player's own tournament result.
  useEffect(() => {
    if (!targetUserId || !isOwnProfile) return;
    const stopHand = masterBus.subscribe('HAND_COMPLETED', scheduleRefresh);
    const stopBalance = masterBus.subscribe('BALANCE_UPDATED', ({ payload }) => {
      if (payload.userId && payload.userId !== targetUserId) return;
      if (selectedClubId && payload.clubId && payload.clubId !== selectedClubId) return;
      if (
        gameMode === 'tournament' &&
        /^tournament_(buy_?in|unregister_refund|rebuy|addon)$/.test(payload.source)
      )
        scheduleRefresh();
    });
    return () => {
      stopHand();
      stopBalance();
    };
  }, [targetUserId, isOwnProfile, selectedClubId, gameMode, scheduleRefresh]);
  return { liveRevision, rakeRevision, loadRef, scheduleRefresh, scheduleRakeRefresh };
}
