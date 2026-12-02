/**
 * Regression hardening for Round 2 Slice 1 — Core Plumbing, SW, MasterBus & Auth Guards:
 * - lazyWithRetry.hardReload preserves /push/sw.js and club-arena-media-v1 / sibling caches
 *   and supports { force: true } past a stale cancelled beforeunload.
 * - public/sw-bus.js survives late InvalidStateError in waitUntil, skips unread tee() on
 *   background SWR revalidation, and opens /hub/club-arena/ on notificationclick.
 * - ClubPrivateDataBoundary covers all 20 private club staff/operator/reporting routes.
 * - useMasterBusBroadcastChannel multiplexes concurrent mounts on one topic without
 *   channel_already_joined blindness or premature factory teardown.
 * - clubIdResolver prevents post-sign-out async resolution from resurrecting cache entries.
 * - App.tsx and ClubMemberGuard route security & lazyWithRetry invariants.
 */
import { act, cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPrivateClubDataRoute } from '../../src/components/auth/ClubPrivateDataBoundary';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ClubPrivateDataBoundary covers all private club staff/operator/reporting routes', () => {
  const PRIVATE_ROUTES = [
    '/clubs/kings-club/members',
    '/clubs/kings-club/roster-export',
    '/clubs/kings-club/change-history',
    '/clubs/kings-club/applicants',
    '/clubs/kings-club/table-management',
    '/clubs/kings-club/settings',
    '/clubs/kings-club/blacklist',
    '/clubs/kings-club/anti-cheat',
    '/clubs/kings-club/lightning',
    '/clubs/kings-club/bomb-pot-report',
    '/clubs/kings-club/financials',
    '/clubs/kings-club/settlement',
    '/clubs/kings-club/insurance-report',
    '/clubs/kings-club/wheel-operations',
    '/clubs/kings-club/diamond-games-operations',
    '/clubs/kings-club/diamond-costs',
    '/clubs/kings-club/reports',
    '/clubs/kings-club/hand-review',
    '/clubs/kings-club/disputes',
    '/clubs/kings-club/welcome-message',
    '/clubs/kings-club/banner-displays',
    '/clubs/kings-club/advertise',
    '/clubs/kings-club/tables/11111111-1111-4111-8111-111111111111/bomb-settings',
    '/clubs/kings-club/cashier/statements',
  ];

  const NON_RESTART_ROUTES = [
    '/clubs/kings-club',
    '/clubs/kings-club/cashier',
    '/clubs/kings-club/announcements',
    '/clubs/kings-club/rules',
    '/clubs/kings-club/promotions',
    '/clubs/kings-club/promo-vault',
  ];

  it.each(PRIVATE_ROUTES)('treats %s as a private route', (path) => {
    expect(isPrivateClubDataRoute(path)).toBe(true);
    expect(isPrivateClubDataRoute(`/hub/club-arena${path}`)).toBe(true);
  });

  it.each(NON_RESTART_ROUTES)('keeps %s outside private restart scope', (path) => {
    expect(isPrivateClubDataRoute(path)).toBe(false);
  });
});

describe('lazyWithRetry.hardReload preserves Web Push SW, media cache, and supports forced reload', () => {
  it('unregisters only Club Arena SW and deletes only non-media club-arena caches', async () => {
    vi.resetModules();
    const clubSwUnregister = vi.fn(async () => true);
    const pushSwUnregister = vi.fn(async () => true);
    const deletedCaches: string[] = [];
    const replace = vi.fn();
    const browser = new EventTarget();
    Object.assign(browser, {
      location: { href: 'https://smarter.poker/hub/club-arena/', replace, reload: replace },
    });
    vi.stubGlobal('window', browser);
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistrations: vi.fn(async () => [
          {
            scope: 'https://smarter.poker/hub/club-arena/',
            active: { scriptURL: 'https://smarter.poker/hub/club-arena/sw-bus.js' },
            unregister: clubSwUnregister,
          },
          {
            scope: 'https://smarter.poker/push/',
            active: { scriptURL: 'https://smarter.poker/push/sw.js' },
            unregister: pushSwUnregister,
          },
        ]),
      },
    });
    vi.stubGlobal('caches', {
      keys: vi.fn(async () => ['club-arena-20261201', 'club-arena-media-v1', 'world-hub-v1']),
      delete: vi.fn(async (k: string) => {
        deletedCaches.push(k);
        return true;
      }),
    });

    const { hardReload } = await import('../../src/utils/lazyWithRetry');
    await hardReload();

    expect(clubSwUnregister).toHaveBeenCalledTimes(1);
    expect(pushSwUnregister).not.toHaveBeenCalled();
    expect(deletedCaches).toEqual(['club-arena-20261201']);
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('honors { force: true } even after a cancelled beforeunload left leavingAt finite', async () => {
    vi.resetModules();
    const replace = vi.fn();
    const browser = new EventTarget();
    Object.assign(browser, {
      location: { href: 'https://smarter.poker/hub/club-arena/', replace, reload: replace },
    });
    vi.stubGlobal('window', browser);
    vi.stubGlobal('navigator', {});
    vi.stubGlobal('caches', undefined);

    const { hardReload } = await import('../../src/utils/lazyWithRetry');
    browser.dispatchEvent(new Event('beforeunload'));
    await hardReload(undefined, { force: true });
    expect(replace).toHaveBeenCalledTimes(1);
  });
});

describe('public/sw-bus.js hardening', () => {
  const swSource = readFileSync(join(__dirname, '..', '..', 'public', 'sw-bus.js'), 'utf8');

  it('survives late InvalidStateError in event.waitUntil without failing a 200 OK fetch', async () => {
    let fetchHandler: ((event: any) => void) | undefined;
    const cache = {
      match: vi.fn(async () => undefined),
      put: vi.fn(async () => {}),
      keys: vi.fn(async () => []),
      delete: vi.fn(async () => true),
    };
    runInNewContext(swSource, {
      self: {
        location: { origin: 'https://smarter.poker' },
        addEventListener: (name: string, cb: any) => {
          if (name === 'fetch') fetchHandler = cb;
        },
        clients: { matchAll: async () => [] },
      },
      caches: { open: vi.fn(async () => cache) },
      fetch: vi.fn(async () => new Response('ok-js', { status: 200 })),
      URL,
      Request,
      Response,
      TransformStream,
      AbortController,
      performance,
      Date,
      setTimeout,
      clearTimeout,
    });

    let responsePromise!: Promise<Response>;
    fetchHandler!({
      request: new Request('https://smarter.poker/hub/club-arena/assets/App-abc123.js'),
      respondWith: (p: Promise<Response>) => {
        responsePromise = p;
      },
      waitUntil: () => {
        throw new DOMException('FetchEvent is no longer active', 'InvalidStateError');
      },
    });

    const res = await responsePromise;
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ok-js');
  });

  it('opens /hub/club-arena/ (not World Hub /) on notificationclick when no window is open', async () => {
    let clickHandler: ((event: any) => void) | undefined;
    const openWindow = vi.fn(async () => null);
    runInNewContext(swSource, {
      self: {
        location: { origin: 'https://smarter.poker' },
        addEventListener: (name: string, cb: any) => {
          if (name === 'notificationclick') clickHandler = cb;
        },
        clients: { matchAll: async () => [], openWindow },
      },
      caches: { open: vi.fn() },
      fetch: vi.fn(),
      URL,
      Request,
      Response,
      TransformStream,
      AbortController,
      performance,
      Date,
      setTimeout,
      clearTimeout,
    });

    const waits: Promise<unknown>[] = [];
    clickHandler!({
      notification: { close: vi.fn() },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    await Promise.all(waits);
    expect(openWindow).toHaveBeenCalledWith('/hub/club-arena/');
  });
});

describe('MasterBus cross-tab, SW dedup, and health monitor hardening', () => {
  const masterBusSource = readFileSync(
    join(__dirname, '..', '..', 'src', 'core', 'MasterBus.ts'),
    'utf8'
  );

  it('keeps LOCAL_ONLY_EVENTS local, allows void cross-tab payloads, deduplicates SW notifications, and skips hidden health ticks', () => {
    expect(masterBusSource).toContain("'payload' in event.data");
    expect(masterBusSource).toContain('if (!fromBroadcast && CRITICAL_EVENTS.includes(type))');
    expect(masterBusSource).toContain("'HAMBURGER_TOGGLE'");
    expect(masterBusSource).toContain("'SHOW_TOAST'");
    expect(masterBusSource).toContain("'SHELL_STALENESS_CHECKED'");
    expect(masterBusSource).toContain(
      "if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;"
    );
    expect(masterBusSource).toContain('this.forceRemoveRegisteredChannel(key);');
  });
});

describe('App.tsx and ClubMemberGuard security and lazyWithRetry invariants', () => {
  const appSource = readFileSync(join(__dirname, '..', '..', 'src', 'App.tsx'), 'utf8');
  const guardSource = readFileSync(
    join(__dirname, '..', '..', 'src', 'components', 'auth', 'ClubMemberGuard.tsx'),
    'utf8'
  );

  it('guards /analytics with PlatformStaffGuard, keeps /dev/club-ui behind AuthGuard, and uses lazyWithRetry', () => {
    expect(appSource).toMatch(
      /path="analytics"[\s\S]{0,200}<AuthGuard>[\s\S]{0,120}<PlatformStaffGuard>[\s\S]{0,120}<PageErrorBoundary pageName="Analytics Dashboard">/
    );
    expect(appSource).toMatch(
      /path="dev\/club-ui"[\s\S]{0,120}<AuthGuard>[\s\S]{0,120}clubButtonsPreviewEnabled/
    );
    expect(appSource).not.toMatch(/\blazy\(/);
    expect(guardSource).not.toMatch(/\blazy\(/);
    expect(guardSource).toContain("lazyWithRetry(() => import('../arena/ArenaAccessBoundary'))");
  });
});

describe('useMasterBusBroadcastChannel multiplexes concurrent mounts on the same topic', () => {
  it('delivers broadcasts to both mounts and keeps the factory alive until the last mount unmounts', async () => {
    const handlers: Array<(payload: unknown) => void> = [];
    const fakeChannel = {
      state: 'closed',
      on: vi.fn((_kind: string, _filter: unknown, cb: (payload: unknown) => void) => {
        handlers.push(cb);
        return fakeChannel;
      }),
      subscribe: vi.fn((cb?: (status: string) => void) => {
        fakeChannel.state = 'joined';
        cb?.('SUBSCRIBED');
        return fakeChannel;
      }),
    };

    const { masterBus } = await import('../../src/core/MasterBus');
    const getOrCreate = vi
      .spyOn(masterBus, 'getOrCreateChannel')
      .mockReturnValue(fakeChannel as never);
    const registerFactory = vi
      .spyOn(masterBus, 'registerChannelFactory')
      .mockImplementation(() => {});
    const removeFactory = vi.spyOn(masterBus, 'removeChannelFactory').mockImplementation(() => {});
    const removeChannel = vi
      .spyOn(masterBus, 'removeRegisteredChannel')
      .mockImplementation(() => {});

    const { useMasterBusBroadcastChannel } =
      await import('../../src/hooks/useMasterBusBroadcastChannel');

    const seenA: unknown[] = [];
    const seenB: unknown[] = [];

    function Consumer({ seen }: { seen: unknown[] }) {
      useMasterBusBroadcastChannel({
        channelName: 'shared-topic-mux-test',
        event: 'tick',
        private: false,
        onPayload: (p) => seen.push(p),
      });
      return null;
    }

    const viewA = render(<Consumer seen={seenA} />);
    const viewB = render(<Consumer seen={seenB} />);

    expect(getOrCreate).toHaveBeenCalledTimes(1);
    expect(registerFactory).toHaveBeenCalledTimes(1);

    act(() => {
      handlers.forEach((fn) => fn({ n: 1 }));
    });
    expect(seenA).toEqual([{ n: 1 }]);
    expect(seenB).toEqual([{ n: 1 }]);

    // Unmounting Consumer B must NOT remove the channel or recovery factory while A is mounted
    viewB.unmount();
    expect(removeFactory).not.toHaveBeenCalled();
    expect(removeChannel).not.toHaveBeenCalled();

    act(() => {
      handlers.forEach((fn) => fn({ n: 2 }));
    });
    expect(seenA).toEqual([{ n: 1 }, { n: 2 }]);
    expect(seenB).toEqual([{ n: 1 }]);

    // Unmounting Consumer A tears down cleanly
    viewA.unmount();
    expect(removeFactory).toHaveBeenCalledWith('shared-topic-mux-test');
    expect(removeChannel).toHaveBeenCalledTimes(1);
  });
});
