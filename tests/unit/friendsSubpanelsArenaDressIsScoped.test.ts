/**
 * The Friends sub-panels (FriendActivityFeed, FriendSuggestions, and
 * FriendChallengesPanel) wear #SmarterDesign only when a host inside
 * .arena-workspace opts in with `arena` (FriendsPage, batch P5b, 2026-11-28).
 * Any default caller keeps its existing markup and styles unchanged. None of
 * the arena rules draws a gradient, non-zero radius, shadow, hover, or
 * uppercase transform of its own.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { surfacePin } from '../helpers/surfacePin';

const FIXED_NOW = new Date('2026-11-28T18:00:00.000Z');

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'viewer-1' } }),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ success: () => {}, error: () => {}, info: () => {} }),
}));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: () => {},
}));
vi.mock('../../src/hooks/useProfilePresence', () => ({
  useProfilePresence: () => new Map([['sug-1', true]]),
}));
vi.mock('../../src/services/FriendSuggestionService', () => ({
  friendSuggestionService: {
    getSuggestions: () =>
      Promise.resolve([
        {
          userId: 'sug-1',
          username: 'AceHigh',
          displayName: 'AceHigh',
          isOnline: true,
          score: 5,
          reasons: [{ type: 'shared_club', label: 'Member Of Kings Club' }],
        },
      ]),
  },
}));
vi.mock('../../src/lib/supabase', () => {
  const makeBuilder = (table: string) => {
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'in', 'not', 'eq', 'or', 'order', 'limit']) {
      builder[method] = () => builder;
    }
    const rows: Record<string, unknown[]> = {
      training_user_achievements: [
        {
          id: 'a-1',
          user_id: 'friend-1',
          achievement_id: 'royal_flush_master',
          unlocked_at: new Date(FIXED_NOW.getTime() - 12 * 60_000).toISOString(),
        },
      ],
      user_daily_challenges: [],
      friend_challenges: [
        {
          id: 'ch-1',
          challenger_id: 'friend-1',
          challengee_id: 'viewer-1',
          challenge_type: 'streak_battle',
          challenger_progress: 0,
          challengee_progress: 0,
          status: 'pending',
          expires_at: new Date(FIXED_NOW.getTime() + 3_600_000).toISOString(),
          winner_id: null,
        },
      ],
      profiles: [{ id: 'friend-1', username: 'RiverRat' }],
    };
    builder.then = (resolve: (value: unknown) => unknown, reject?: (err: unknown) => unknown) =>
      Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve, reject);
    return builder;
  };
  return {
    supabase: {
      from: (table: string) => makeBuilder(table),
      rpc: () => Promise.resolve({ data: { success: true }, error: null }),
    },
  };
});

import FriendActivityFeed from '../../src/components/social/FriendActivityFeed';
import FriendChallengesPanel from '../../src/components/social/FriendChallengesPanel';
import FriendSuggestions from '../../src/components/social/FriendSuggestions';

const read = (path: string) => readFileSync(path, 'utf8');
const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');

function selectors(sheet: string): string[] {
  return [...sheet.matchAll(/([^{}]+)\{/g)]
    .map((match) => match[1].trim())
    .filter((selector) => selector && !selector.startsWith('@'))
    .flatMap((group) => group.split(/,(?![^(]*\))/).map((part) => part.trim()));
}

const SUGGESTIONS_CSS = stripComments(read('src/components/social/FriendSuggestions.module.css'));
const SUGGESTIONS_ARENA_SLICE = SUGGESTIONS_CSS.slice(
  SUGGESTIONS_CSS.indexOf(':global(.arena-workspace) .arena')
);

const ARENA_SHEETS: Array<[string, string, RegExp]> = [
  [
    'src/components/social/FriendActivityFeedArena.css',
    stripComments(read('src/components/social/FriendActivityFeedArena.css')),
    /^\.arena-workspace \.friend-activity-feed--arena\b/,
  ],
  [
    'src/components/social/FriendChallengesPanelArena.css',
    stripComments(read('src/components/social/FriendChallengesPanelArena.css')),
    /^\.arena-workspace \.challenge-panel(?:-state)?--arena\b/,
  ],
  [
    'src/components/social/FriendSuggestions.module.css (arena section)',
    SUGGESTIONS_ARENA_SLICE,
    /^:global\(\.arena-workspace\) \.arena\b/,
  ],
];

async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Friends sub-panels opt-in arena dress', () => {
  it.each(ARENA_SHEETS)(
    '%s scopes every selector under .arena-workspace',
    (_name, sheet, scope) => {
      const found = selectors(sheet);
      expect(found.length).toBeGreaterThan(8);
      for (const selector of found) expect(selector, selector).toMatch(scope);
    }
  );

  it.each(ARENA_SHEETS)(
    '%s draws no gradient, non-zero radius, shadow, hover, or uppercase transform',
    (_name, sheet) => {
      expect(sheet).not.toMatch(/gradient\(/);
      expect(sheet).not.toMatch(/:hover/);
      expect(sheet).not.toMatch(/text-transform:\s*uppercase/);
      expect(
        [...sheet.matchAll(/border-radius\s*:\s*([^;]+)/g)].every(
          (match) => match[1].trim() === '0'
        )
      ).toBe(true);
      expect(
        [...sheet.matchAll(/box-shadow\s*:\s*([^;]+)/g)].every(
          (match) => match[1].trim() === 'none'
        )
      ).toBe(true);
    }
  );

  it('FriendsPage opts all three sub-panels into arena', () => {
    const friendsPage = read('src/pages/FriendsPage.tsx');
    expect(friendsPage).toContain('className="friends-page arena-workspace"');
    expect(friendsPage).toContain('<FriendActivityFeed friends={friends} arena />');
    expect(friendsPage).toContain('<FriendSuggestions arena />');
    expect(friendsPage).toContain('<FriendChallengesPanel userId={user.id} arena />');
  });

  it('opt-in arena preserves exact surfacePin output while keeping default callers untouched', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    const friends = [{ user_id: 'friend-1', username: 'RiverRat' }];

    const actPlain = render(
      createElement(MemoryRouter, null, createElement(FriendActivityFeed, { friends }))
    );
    await flush();
    expect(actPlain.container.innerHTML).not.toMatch(/arena-case|arena-ledger-row|--arena/);
    const actPlainPin = surfacePin(actPlain.container);
    actPlain.unmount();

    const actArena = render(
      createElement(MemoryRouter, null, createElement(FriendActivityFeed, { friends, arena: true }))
    );
    await flush();
    expect(
      actArena.container.querySelector('.friend-activity-feed--arena.arena-case')
    ).not.toBeNull();
    expect(actArena.container.querySelector('.activity-item.arena-ledger-row')).not.toBeNull();
    expect(surfacePin(actArena.container)).toEqual(actPlainPin);
    actArena.unmount();

    const sugPlain = render(createElement(MemoryRouter, null, createElement(FriendSuggestions)));
    await flush();
    expect(sugPlain.container.innerHTML).not.toMatch(/arena-case|arena-ledger-row|arena-switch/);
    const sugPlainPin = surfacePin(sugPlain.container);
    sugPlain.unmount();

    const sugArena = render(
      createElement(MemoryRouter, null, createElement(FriendSuggestions, { arena: true }))
    );
    await flush();
    expect(sugArena.container.querySelector('.arena-case')).not.toBeNull();
    expect(sugArena.container.querySelector('.arena-ledger-row')).not.toBeNull();
    expect(sugArena.container.querySelector('.arena-switch.arena-ops-primary')).not.toBeNull();
    expect(surfacePin(sugArena.container)).toEqual(sugPlainPin);
    sugArena.unmount();

    const chalPlain = render(createElement(FriendChallengesPanel, { userId: 'viewer-1' }));
    await flush();
    expect(chalPlain.container.innerHTML).not.toMatch(
      /arena-section-title|arena-ledger-row|--arena/
    );
    const chalPlainPin = surfacePin(chalPlain.container);
    chalPlain.unmount();

    const chalArena = render(
      createElement(FriendChallengesPanel, { userId: 'viewer-1', arena: true })
    );
    await flush();
    expect(chalArena.container.querySelector('.challenge-panel--arena')).not.toBeNull();
    expect(chalArena.container.querySelector('h3.arena-section-title')).not.toBeNull();
    expect(chalArena.container.querySelector('.challenge-card.arena-ledger-row')).not.toBeNull();
    expect(
      chalArena.container.querySelector('.challenge-actions.arena-switch.arena-ops-primary')
    ).not.toBeNull();
    expect(surfacePin(chalArena.container)).toEqual(chalPlainPin);
    chalArena.unmount();
  });
});
