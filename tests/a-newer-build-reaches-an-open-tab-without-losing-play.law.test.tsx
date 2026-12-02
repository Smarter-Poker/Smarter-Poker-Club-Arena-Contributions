/**
 * LAW: an open tab learns of a newer build, and reloads into it on its own
 * only when nothing can be lost (2026-12-01).
 *
 * Measured 2026-12-01: the owner's open Club Arena tabs ran builds up to three
 * days old, so published fixes did not reach them until a manual reload.
 * src/components/common/NewVersionBanner.tsx compares the running build
 * (VITE_APP_VERSION, src/lib/buildIdentity.ts) with build-info.json `ca_sha`
 * at natural moments only, shows "New Version Available", and auto-reloads
 * only while hidden (or back after >= 5 minutes hidden) with no live table,
 * no unsaved work and no cashier route, never twice for the same SHA.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ value: false }));
vi.mock('../src/lib/appBase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/appBase')>();
  return {
    ...actual,
    get IS_NATIVE_BUILD() {
      return native.value;
    },
  };
});

import NewVersionBanner, {
  NEW_VERSION_AWAY_RELOAD_MS,
  NEW_VERSION_CHECK_FLOOR_MS,
  NEW_VERSION_RELOADED_FOR_KEY,
} from '../src/components/common/NewVersionBanner';
import { holdLiveTables } from '../src/lib/liveTableHold';
import { holdUnsavedWork } from '../src/lib/navigationGuard';

const RUNNING = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);
const NEWEST = 'c'.repeat(40);

let served = RUNNING;
let visibility: DocumentVisibilityState = 'visible';
const fetchMock = vi.fn(
  async () => new Response(JSON.stringify({ ca_sha: served }), { status: 200 })
);
const reload = vi.fn();
const releases: (() => void)[] = [];

function setVisibility(state: DocumentVisibilityState): void {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function mount(): Promise<void> {
  render(<NewVersionBanner />);
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('VITE_APP_VERSION', RUNNING);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  reload.mockClear();
  served = RUNNING;
  visibility = 'visible';
  native.value = false;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  vi.spyOn(window.location, 'replace').mockImplementation(reload);
  vi.spyOn(window.location, 'reload').mockImplementation(reload);
  window.history.replaceState({}, '', '/hub/club-arena/clubs/kings-club');
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  while (releases.length) releases.pop()?.();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('New Version Available', () => {
  it('shows the banner when production serves a different build', async () => {
    served = NEWER;
    await mount();
    const banner = screen.getByRole('status');
    expect(banner.textContent).toContain('New Version Available');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Later' })).toBeTruthy();
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/build-info\.json$/);
    expect(reload).not.toHaveBeenCalled();
  });

  it('shows nothing when production serves this build', async () => {
    await mount();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('shows nothing when the served build cannot be read', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('nope', { status: 503 }));
    await mount();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
  });

  it('Reload reloads into the served build with a cache-busting query', async () => {
    served = NEWER;
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(String(reload.mock.calls[0][0])).toMatch(/[?&]_cb=\d+/);
    expect(sessionStorage.getItem(NEW_VERSION_RELOADED_FOR_KEY)).toBe(NEWER);
  });

  it('auto-reloads once when the tab is hidden and nothing can be lost', async () => {
    served = NEWER;
    await mount();
    expect(reload).not.toHaveBeenCalled();
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('auto-reloads a tab that comes back after five minutes hidden', async () => {
    await mount();
    setVisibility('hidden');
    served = NEWER;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not auto-reload a tab back after less than five minutes hidden', async () => {
    await mount();
    served = NEWER;
    await flush(NEW_VERSION_CHECK_FLOOR_MS - 60_000);
    setVisibility('hidden');
    await flush(60_000);
    setVisibility('visible');
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    expect(60_000).toBeLessThan(NEW_VERSION_AWAY_RELOAD_MS);
  });

  it('never auto-reloads while a live table is held, on any route', async () => {
    releases.push(holdLiveTables());
    served = NEWER;
    await mount();
    setVisibility('hidden');
    await flush(NEW_VERSION_AWAY_RELOAD_MS);
    setVisibility('visible');
    await flush();
    setVisibility('hidden');
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('never auto-reloads while unsaved work is held', async () => {
    releases.push(holdUnsavedWork());
    served = NEWER;
    await mount();
    setVisibility('hidden');
    await flush(NEW_VERSION_AWAY_RELOAD_MS);
    setVisibility('visible');
    await flush();
    setVisibility('hidden');
    expect(reload).not.toHaveBeenCalled();
  });

  it('never auto-reloads on a cashier, financial, create-table, or table route', async () => {
    for (const path of [
      '/hub/club-arena/clubs/kings-club/cashier',
      '/hub/club-arena/cashier',
      '/hub/club-arena/table/11111111-1111-1111-1111-111111111111',
      '/hub/club-arena/clubs/kings-club/settlement',
      '/hub/club-arena/clubs/kings-club/financials',
      '/hub/club-arena/clubs/kings-club/create-table',
      '/hub/club-arena/wallet',
    ]) {
      window.history.replaceState({}, '', path);
      served = NEWER;
      await mount();
      setVisibility('hidden');
      await flush();
      expect(reload, path).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('Later suppresses hidden auto-reload for the dismissed build until a newer build ships', async () => {
    served = NEWER;
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    setVisibility('hidden');
    await flush();
    expect(reload).not.toHaveBeenCalled();
    setVisibility('visible');
    served = NEWEST;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('a failed build-info read does not burn the 10-minute cooldown before online recovers', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('offline', { status: 503 }));
    served = NEWER;
    await mount();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    // Online 2 seconds later must actually re-check rather than waiting 10 minutes
    await flush(2_000);
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('never loops: a reload already made for this SHA is not repeated', async () => {
    // The previous document reloaded for NEWER, but the CDN still served it
    // the old build, so this document runs RUNNING again.
    sessionStorage.setItem(NEW_VERSION_RELOADED_FOR_KEY, NEWER);
    served = NEWER;
    await mount();
    setVisibility('hidden');
    await flush(NEW_VERSION_AWAY_RELOAD_MS);
    setVisibility('visible');
    await flush();
    setVisibility('hidden');
    expect(reload).not.toHaveBeenCalled();
    // ...but a different, newer build may be reloaded into once.
    setVisibility('visible');
    served = NEWEST;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    setVisibility('hidden');
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(NEW_VERSION_RELOADED_FOR_KEY)).toBe(NEWEST);
  });

  it('never checks while hidden', async () => {
    visibility = 'hidden';
    await mount();
    await flush(3 * NEW_VERSION_CHECK_FLOOR_MS);
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    setVisibility('visible');
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('checks at most once per ten minutes while visible', async () => {
    await mount();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setVisibility('hidden');
    setVisibility('visible');
    window.dispatchEvent(new Event('online'));
    await flush(NEW_VERSION_CHECK_FLOOR_MS - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await flush(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('checks again when the browser comes back online after the floor', async () => {
    await mount();
    setVisibility('hidden');
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    setVisibility('visible');
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    setVisibility('hidden');
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    visibility = 'visible';
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('Later hides the banner until a different newer build is served', async () => {
    served = NEWER;
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    served = NEWEST;
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    expect(screen.getByTestId('new-version-banner')).toBeTruthy();
  });

  it('native builds skip the feature entirely', async () => {
    native.value = true;
    served = NEWER;
    await mount();
    setVisibility('hidden');
    await flush(NEW_VERSION_CHECK_FLOOR_MS);
    setVisibility('visible');
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('new-version-banner')).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it('the copy has no em dash', async () => {
    served = NEWER;
    await mount();
    expect(screen.getByTestId('new-version-banner').textContent).not.toContain('—');
  });
});

describe('the holds are wired where the work lives', () => {
  const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

  it('MultiTablePage holds live tables while a table tab is open', () => {
    expect(source('src/pages/MultiTablePage.tsx')).toMatch(
      /holdsOpenTable \? holdLiveTables\(\) : undefined/
    );
  });

  it.each([
    'src/pages/ClubSettingsPage.tsx',
    'src/components/club/TickerManagementPanel.tsx',
    'src/components/club/ClubMessageManagementPanel.tsx',
    'src/hooks/useLiveBonusGuard.ts',
    'src/pages/MemberManagementPage.tsx',
    'src/pages/club/ClubRosterExportPage.tsx',
    'src/components/club/MemberCreditEditor.tsx',
    'src/components/club/MemberRakebackEditor.tsx',
    'src/components/agent/ChipTransferModal.tsx',
    'src/components/wallet/WalletCashierModal.tsx',
    'src/components/club/CreateTournamentModal.tsx',
  ])('%s holds unsaved work while dirty or active', (path) => {
    expect(source(path)).toMatch(/holdUnsavedWork\(\)/);
  });

  it('the app shell mounts the banner once', () => {
    expect(source('src/App.tsx').match(/<NewVersionBanner \/>/g)).toHaveLength(1);
  });
});
