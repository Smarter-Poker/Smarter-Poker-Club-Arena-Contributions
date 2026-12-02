/**
 * NEW VERSION AVAILABLE (2026-12-01).
 *
 * Measured 2026-12-01: the owner's open Club Arena tabs were running builds
 * up to three days old, so every fix published in between missed them until
 * someone reloaded by hand. Chunk recovery (src/utils/lazyWithRetry.ts) only
 * replaces a document whose chunks actually fail; a tab that keeps working on
 * an old build was never told a newer one exists.
 *
 * This compares the running build (src/lib/buildIdentity.ts) with the build
 * production serves (readServedBuildId, the same build-info.json reader chunk
 * recovery uses), only at natural moments: page load, the tab becoming
 * visible, the browser coming back online, and at most once per
 * NEW_VERSION_CHECK_FLOOR_MS while visible. Never while hidden.
 *
 * When they differ it shows a small, non-blocking banner. It reloads on its
 * own ONLY when nobody can lose anything: the tab is hidden, or it returns
 * after at least NEW_VERSION_AWAY_RELOAD_MS hidden, AND no table is open
 * (src/lib/liveTableHold.ts, tables stay live on every route), AND no page
 * holds unsaved work (src/lib/navigationGuard.ts), AND the route is not a
 * cashier route. It never loops: the SHA a reload was made for is kept in
 * sessionStorage, and if the reloaded document is still not that build (CDN
 * lag) it does not reload on its own for that SHA again.
 *
 * Native builds skip all of this: Capacitor OTA owns their updates.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { IS_NATIVE_BUILD } from '../../lib/appBase';
import { DEV_BUILD_ID, runningBuildId } from '../../lib/buildIdentity';
import { hasLiveTables } from '../../lib/liveTableHold';
import { hasUnsavedWork } from '../../lib/navigationGuard';
import { hardReload, readServedBuildId } from '../../utils/lazyWithRetry';

export const NEW_VERSION_CHECK_FLOOR_MS = 10 * 60_000;
export const NEW_VERSION_AWAY_RELOAD_MS = 5 * 60_000;
export const NEW_VERSION_RELOADED_FOR_KEY = 'ca-new-version-reloaded-for';

const PROTECTED_ROUTE =
  /\/(cashier|wallet|settlement|credit-admin|financial-admin|finance|financials|create-table)(?:[-/]|$)/;
const TABLE_ROUTE = /\/table(?:\/|$)/;

function tabIsHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function reloadedFor(): string | null {
  try {
    return sessionStorage.getItem(NEW_VERSION_RELOADED_FOR_KEY);
  } catch {
    return null;
  }
}

function reloadInto(sha: string, force = false): void {
  try {
    sessionStorage.setItem(NEW_VERSION_RELOADED_FOR_KEY, sha);
  } catch {
    /* storage unavailable: the reload still happens once, by hand or here */
  }
  // Cache-busting hardReload defeats CDN s-maxage / stale-while-revalidate HTML
  // and sw-bus.js shell cache so the reloaded document actually fetches the new
  // build rather than landing back on the old build with the guard spent.
  void hardReload(undefined, force ? { force: true } : undefined);
}

/** Why an automatic reload into `sha` must not happen now, or null when it may. */
export function autoReloadBlocker(
  sha: string
): 'live-table' | 'unsaved-work' | 'cashier' | 'already-reloaded' | null {
  if (hasLiveTables() || TABLE_ROUTE.test(window.location.pathname)) return 'live-table';
  if (hasUnsavedWork()) return 'unsaved-work';
  if (PROTECTED_ROUTE.test(window.location.pathname)) return 'cashier';
  if (reloadedFor() === sha) return 'already-reloaded';
  return null;
}

function NewVersionWatcher() {
  const [served, setServed] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const servedRef = useRef<string | null>(null);
  const dismissedRef = useRef<string | null>(null);
  const lastCheckAt = useRef(Number.NEGATIVE_INFINITY);
  const hiddenSince = useRef<number | null>(null);
  const inFlight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(false);

  const autoReload = useCallback((sha: string) => {
    if (dismissedRef.current === sha) return;
    if (autoReloadBlocker(sha) === null) reloadInto(sha);
  }, []);

  const check = useCallback(
    async (awayMs: number): Promise<void> => {
      if (tabIsHidden() || inFlight.current) return;
      if (Date.now() - lastCheckAt.current < NEW_VERSION_CHECK_FLOOR_MS) return;
      inFlight.current = true;
      let sha: string | null;
      try {
        sha = await readServedBuildId();
      } finally {
        inFlight.current = false;
      }
      if (!mounted.current) return;
      // Unreadable says nothing about staleness and must not burn the 10-minute
      // floor (so a subsequent `online` event right after wake still checks).
      if (sha === null) {
        if (awayMs >= NEW_VERSION_AWAY_RELOAD_MS && servedRef.current !== null) {
          autoReload(servedRef.current);
        }
        return;
      }
      lastCheckAt.current = Date.now();
      if (sha === runningBuildId()) {
        servedRef.current = null;
        setServed(null);
        return;
      }
      servedRef.current = sha;
      setServed(sha);
      if (tabIsHidden() || awayMs >= NEW_VERSION_AWAY_RELOAD_MS) autoReload(sha);
    },
    [autoReload]
  );

  const schedule = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (!mounted.current || tabIsHidden()) return;
    const base = Number.isFinite(lastCheckAt.current) ? lastCheckAt.current : Date.now();
    const wait = Math.max(0, base + NEW_VERSION_CHECK_FLOOR_MS - Date.now());
    timer.current = setTimeout(() => {
      timer.current = null;
      void check(0).finally(schedule);
    }, wait);
  }, [check]);

  useEffect(() => {
    mounted.current = true;
    const run = (awayMs: number) => {
      void check(awayMs).finally(schedule);
    };
    const onVisibility = () => {
      if (tabIsHidden()) {
        hiddenSince.current = Date.now();
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = null;
        if (servedRef.current !== null) autoReload(servedRef.current);
        return;
      }
      const away = hiddenSince.current === null ? 0 : Date.now() - hiddenSince.current;
      hiddenSince.current = null;
      // Inside the check floor, a newer build already known still counts.
      if (
        away >= NEW_VERSION_AWAY_RELOAD_MS &&
        servedRef.current !== null &&
        Date.now() - lastCheckAt.current < NEW_VERSION_CHECK_FLOOR_MS
      ) {
        autoReload(servedRef.current);
      }
      run(away);
    };
    const onOnline = () => run(0);
    hiddenSince.current = tabIsHidden() ? Date.now() : null;
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    run(0);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [autoReload, check, schedule]);

  if (served === null || served === dismissed) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="new-version-banner"
      style={{
        position: 'fixed',
        left: '50%',
        bottom: 'calc(env(safe-area-inset-bottom, 0px) + 16px)',
        transform: 'translateX(-50%)',
        zIndex: 10050,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 14px',
        borderRadius: 12,
        background: 'rgba(17, 24, 39, 0.96)',
        border: '1px solid rgba(255, 255, 255, 0.16)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.4)',
        color: '#fff',
        fontSize: 14,
        maxWidth: 'calc(100vw - 24px)',
      }}
    >
      <span style={{ fontWeight: 600 }}>New Version Available</span>
      <button
        type="button"
        onClick={() => reloadInto(served, true)}
        style={{
          padding: '6px 12px',
          borderRadius: 8,
          border: 'none',
          background: '#2563eb',
          color: '#fff',
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        Reload
      </button>
      <button
        type="button"
        onClick={() => {
          dismissedRef.current = served;
          setDismissed(served);
        }}
        style={{
          padding: '6px 12px',
          borderRadius: 8,
          border: '1px solid rgba(255, 255, 255, 0.3)',
          background: 'transparent',
          color: '#fff',
          cursor: 'pointer',
        }}
      >
        Later
      </button>
    </div>
  );
}

export default function NewVersionBanner() {
  // Native: Capacitor OTA owns updates. A local build has no published SHA.
  if (IS_NATIVE_BUILD || runningBuildId() === DEV_BUILD_ID) return null;
  return <NewVersionWatcher />;
}
