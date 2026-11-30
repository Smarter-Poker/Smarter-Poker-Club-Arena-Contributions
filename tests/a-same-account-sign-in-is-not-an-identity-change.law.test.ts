/**
 * A SAME-ACCOUNT SIGN-IN IS NOT AN IDENTITY CHANGE (Dan 2026-11-29)
 *
 * Dan: the Player Management page "KEEPS RESETTING" and glitches over and
 * over. One of the causes sat under every page: @supabase/auth-js 2.90
 * announces SIGNED_IN for the stored session on EVERY hidden-to-visible
 * switch (GoTrueClient._recoverAndRefresh, its final branch) and relays it to
 * every other open tab. IdentityDNA treated each one as a fresh sign-in: it
 * re-announced AUTH_STATE_CHANGED (the bus then reset the union store, re-read
 * memberships and wallets, rebound every private broadcast channel and
 * blanked the Club Operations readings), restarted the account's sync channel
 * and recorded a login.
 *
 * The rule: a SIGNED_IN or TOKEN_REFRESHED for the account this tab already
 * holds announces nothing. A first sign-in and a different account still do.
 * The second block keeps the set of AUTH_STATE_CHANGED emitters closed, so a
 * new one cannot quietly bring the per-tab-return announcement back.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
  listener: null as null | ((event: string, session: unknown) => Promise<void> | void),
}));
const sync = vi.hoisted(() => ({ init: vi.fn(), destroy: vi.fn(), reconnect: vi.fn() }));
const login = vi.hoisted(() => ({ onLogin: vi.fn(() => Promise.resolve()) }));
const bus = vi.hoisted(() => ({ emit: vi.fn() }));

vi.mock('../src/lib/supabase', () => {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  Object.assign(chain, {
    select: self,
    eq: self,
    maybeSingle: () => Promise.resolve({ data: null, error: null }),
  });
  return {
    supabase: {
      from: () => chain,
      rpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
      auth: {
        getSession: () => Promise.resolve({ data: { session: null }, error: null }),
        onAuthStateChange: (listener: (event: string, session: unknown) => void) => {
          auth.listener = listener;
          return { data: { subscription: { unsubscribe: vi.fn() } } };
        },
      },
    },
  };
});
vi.mock('../src/core/MasterBus', () => ({
  masterBus: { emit: bus.emit, subscribe: vi.fn(() => vi.fn()) },
}));
vi.mock('../src/services/PostgresSyncHooks', () => ({ postgresSyncHooks: sync }));
vi.mock('../src/services/AchievementTriggerService', () => ({
  achievementTriggerService: login,
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { identityDNA } from '../src/core/IdentityDNA';
import { useUserStore } from '../src/stores/useUserStore';

const session = (id: string) => ({
  access_token: 'token',
  refresh_token: 'refresh',
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id, email: `${id}@example.test`, user_metadata: {} },
});
const identityAnnouncements = () =>
  bus.emit.mock.calls.filter(([type]) => type === 'AUTH_STATE_CHANGED');
const fire = async (event: string, id: string) => {
  await auth.listener?.(event, session(id));
};

beforeEach(async () => {
  identityDNA.cleanup();
  useUserStore.getState().logout();
  bus.emit.mockClear();
  sync.init.mockClear();
  sync.destroy.mockClear();
  sync.reconnect.mockClear();
  login.onLogin.mockClear();
  await identityDNA.init();
  expect(auth.listener, 'IdentityDNA listens to the auth client').toBeTypeOf('function');
});
afterEach(() => identityDNA.cleanup());

describe('a same-account sign-in is not an identity change', () => {
  it('the first sign-in is announced, records a login and starts the account channel', async () => {
    await fire('SIGNED_IN', 'kingfish');
    expect(identityAnnouncements()).toEqual([
      ['AUTH_STATE_CHANGED', { userId: 'kingfish', isAuthenticated: true }],
    ]);
    expect(login.onLogin).toHaveBeenCalledTimes(1);
    expect(sync.init).toHaveBeenCalledWith('kingfish');
  });

  it('a tab return (SIGNED_IN for the same account) announces nothing and records no login', async () => {
    await fire('SIGNED_IN', 'kingfish');
    bus.emit.mockClear();
    login.onLogin.mockClear();
    const user = useUserStore.getState().user;
    for (let i = 0; i < 3; i++) await fire('SIGNED_IN', 'kingfish');
    expect(identityAnnouncements()).toEqual([]);
    expect(login.onLogin).not.toHaveBeenCalled();
    expect(sync.destroy).not.toHaveBeenCalled();
    expect(sync.reconnect).not.toHaveBeenCalled();
    // The store keeps the very same identity record: nothing re-renders for it.
    expect(useUserStore.getState().user).toBe(user);
    expect(identityDNA.getUserId()).toBe('kingfish');
  });

  it("a tab kept open into a new UTC day still records that day's login, once, with no announcement", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-11-29T23:00:00Z'));
      await fire('SIGNED_IN', 'kingfish');
      expect(login.onLogin).toHaveBeenCalledTimes(1);
      bus.emit.mockClear();
      // Same day: tab returns and an hourly token refresh record nothing more.
      await fire('SIGNED_IN', 'kingfish');
      await fire('TOKEN_REFRESHED', 'kingfish');
      expect(login.onLogin).toHaveBeenCalledTimes(1);
      // Past midnight UTC the next tab return records the new day exactly once.
      vi.setSystemTime(new Date('2026-11-30T00:30:00Z'));
      await fire('SIGNED_IN', 'kingfish');
      await fire('SIGNED_IN', 'kingfish');
      expect(login.onLogin).toHaveBeenCalledTimes(2);
      // A tab that is never hidden gets its new day from the token refresh.
      vi.setSystemTime(new Date('2026-12-01T00:30:00Z'));
      await fire('TOKEN_REFRESHED', 'kingfish');
      expect(login.onLogin).toHaveBeenCalledTimes(3);
      expect(identityAnnouncements()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a token refresh for the same account replaces the channel but announces nothing', async () => {
    await fire('SIGNED_IN', 'kingfish');
    bus.emit.mockClear();
    await fire('TOKEN_REFRESHED', 'kingfish');
    expect(identityAnnouncements()).toEqual([]);
    expect(sync.reconnect).toHaveBeenCalledWith('kingfish');
  });

  it('a different account is announced at once', async () => {
    await fire('SIGNED_IN', 'kingfish');
    bus.emit.mockClear();
    login.onLogin.mockClear();
    await fire('SIGNED_IN', 'emo');
    expect(identityAnnouncements()).toEqual([
      ['AUTH_STATE_CHANGED', { userId: 'emo', isAuthenticated: true }],
    ]);
    expect(login.onLogin).toHaveBeenCalledWith('emo');
  });

  it('signing out and back in as the same account is announced both ways', async () => {
    await fire('SIGNED_IN', 'kingfish');
    bus.emit.mockClear();
    await auth.listener?.('SIGNED_OUT', null);
    await fire('SIGNED_IN', 'kingfish');
    expect(identityAnnouncements()).toEqual([
      ['AUTH_STATE_CHANGED', { userId: null, isAuthenticated: false }],
      ['AUTH_STATE_CHANGED', { userId: 'kingfish', isAuthenticated: true }],
    ]);
  });
});

/* Every place that announces an identity, and why it may. A new emitter has
   to be added here with its reason, and must not announce the same account
   again on a tab return. */
const AUTH_ANNOUNCERS: Record<string, string> = {
  'src/core/IdentityDNA.ts':
    'the identity owner: cold load, a first or different sign-in, sign-out, and a token refresh before the account is known',
  'src/pages/AuthPage.tsx': 'the sign-in form, once per completed sign-in',
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('the identity announcers are a closed set', () => {
  it('only the listed files announce AUTH_STATE_CHANGED', () => {
    const root = join(__dirname, '..');
    const announcers = sources(join(root, 'src'))
      .filter((path) => /\bemit\(\s*['"]AUTH_STATE_CHANGED['"]/.test(readFileSync(path, 'utf8')))
      .map((path) => path.slice(root.length + 1).replace(/\\/g, '/'))
      .sort();
    expect(announcers).toEqual(Object.keys(AUTH_ANNOUNCERS).sort());
  });

  it('IdentityDNA asks whether the account is already held before it announces a sign-in', () => {
    const source = readFileSync(join(__dirname, '..', 'src/core/IdentityDNA.ts'), 'utf8');
    const signedIn = source.slice(
      source.indexOf("case 'SIGNED_IN':"),
      source.indexOf("case 'SIGNED_OUT':")
    );
    const guard = signedIn.indexOf('this.isCurrentIdentity(session.user.id)');
    expect(guard, 'the same-account check').toBeGreaterThan(-1);
    expect(signedIn.indexOf("masterBus.emit('AUTH_STATE_CHANGED'")).toBeGreaterThan(guard);
    const refreshed = source.slice(
      source.indexOf("case 'TOKEN_REFRESHED':"),
      source.indexOf("case 'USER_UPDATED':")
    );
    expect(refreshed).toMatch(/const announce = !this\.isCurrentIdentity\(session\.user\.id\);/);
    expect(refreshed).toMatch(/if \(announce\) \{\s*masterBus\.emit\('AUTH_STATE_CHANGED'/);
  });
});
