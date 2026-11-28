/**
 * THE FRIENDS SUB-PANELS ARE PINNED BEFORE THEIR ARENA DRESS LANDS
 * (#SmarterDesign batch P5b, 2026-11-28)
 *
 * FriendActivityFeed, FriendSuggestions, and FriendChallengesPanel live inside
 * FriendsPage's Activity and Challenges tabs. They gain an opt-in `arena` prop
 * so FriendsPage renders them in #SmarterDesign while any default caller keeps
 * its existing markup and styles. The condition: no figure, word, data hook,
 * named region or control (with its selected and disabled state) may change.
 * Snapshots were recorded on unchanged origin/main 7504ec35d and stay unchanged
 * after the opt-in arena conversion.
 */
import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { surfacePin } from '../helpers/surfacePin';

const FIXED_NOW = new Date('2026-11-28T18:00:00.000Z');

const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, { data: unknown; error: unknown }>,
  hangTables: new Set<string>(),
  suggestions: [] as Array<{
    userId: string;
    username: string;
    displayName?: string;
    avatarUrl?: string;
    isOnline: boolean;
    score: number;
    reasons: Array<{ type: 'shared_club' | 'recent_opponent'; label: string }>;
  }>,
  presence: new Map<string, boolean>(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'viewer-1' } }),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => mocks.toast,
}));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: () => {},
}));
vi.mock('../../src/hooks/useProfilePresence', () => ({
  useProfilePresence: () => mocks.presence,
}));
vi.mock('../../src/services/FriendSuggestionService', () => ({
  friendSuggestionService: {
    getSuggestions: () => Promise.resolve(mocks.suggestions),
  },
}));
vi.mock('../../src/lib/supabase', () => {
  const makeBuilder = (table: string) => {
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'in', 'not', 'eq', 'or', 'order', 'limit']) {
      builder[method] = () => builder;
    }
    builder.then = (resolve: (value: unknown) => unknown, reject?: (err: unknown) => unknown) => {
      if (mocks.hangTables.has(table)) return new Promise(() => {});
      const answer = mocks.tables[table] ?? { data: [], error: null };
      return Promise.resolve(answer).then(resolve, reject);
    };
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

async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

const SAMPLE_FRIENDS = [
  { user_id: 'friend-1', username: 'RiverRat' },
  { user_id: 'friend-2', username: 'ButtonMasher' },
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_NOW);
  mocks.tables = {};
  mocks.hangTables = new Set();
  mocks.suggestions = [];
  mocks.presence = new Map();
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('FriendActivityFeed is pinned before opt-in arena dress', () => {
  it('loading', async () => {
    mocks.hangTables.add('training_user_achievements');
    const { container } = render(
      <MemoryRouter>
        <FriendActivityFeed friends={SAMPLE_FRIENDS} />
      </MemoryRouter>
    );
    await flush();
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('error', async () => {
    mocks.tables.training_user_achievements = { data: null, error: new Error('Offline') };
    const { container } = render(
      <MemoryRouter>
        <FriendActivityFeed friends={SAMPLE_FRIENDS} />
      </MemoryRouter>
    );
    await flush();
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('empty', async () => {
    const { container } = render(
      <MemoryRouter>
        <FriendActivityFeed friends={SAMPLE_FRIENDS} />
      </MemoryRouter>
    );
    await flush();
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('ready', async () => {
    mocks.tables.training_user_achievements = {
      data: [
        {
          id: 'a-1',
          user_id: 'friend-1',
          achievement_id: 'royal_flush_master',
          unlocked_at: new Date(FIXED_NOW.getTime() - 12 * 60_000).toISOString(),
        },
      ],
      error: null,
    };
    mocks.tables.user_daily_challenges = {
      data: [
        {
          id: 'c-1',
          user_id: 'friend-2',
          challenge_id: 'play_fifty_hands',
          completed: true,
          assigned_date: new Date(FIXED_NOW.getTime() - 3 * 3_600_000).toISOString(),
        },
      ],
      error: null,
    };
    const { container } = render(
      <MemoryRouter>
        <FriendActivityFeed friends={SAMPLE_FRIENDS} />
      </MemoryRouter>
    );
    await flush();
    expect(surfacePin(container)).toMatchSnapshot();
  });
});

describe('FriendSuggestions is pinned before opt-in arena dress', () => {
  it('ready', async () => {
    mocks.suggestions = [
      {
        userId: 'sug-1',
        username: 'AceHigh',
        displayName: 'AceHigh',
        isOnline: true,
        score: 5,
        reasons: [{ type: 'shared_club', label: 'Member Of Kings Club' }],
      },
      {
        userId: 'sug-2',
        username: 'NutFlush',
        displayName: 'Queen Of Hearts Long Name Player',
        isOnline: false,
        score: 2,
        reasons: [{ type: 'recent_opponent', label: 'Played Together Recently' }],
      },
    ];
    mocks.presence = new Map([
      ['sug-1', true],
      ['sug-2', false],
    ]);
    const { container } = render(
      <MemoryRouter>
        <FriendSuggestions />
      </MemoryRouter>
    );
    await flush();
    expect(surfacePin(container)).toMatchSnapshot();
  });
});

describe('FriendChallengesPanel is pinned before opt-in arena dress', () => {
  it('loading', async () => {
    mocks.hangTables.add('friend_challenges');
    const { container } = render(<FriendChallengesPanel userId="viewer-1" />);
    await flush();
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('error', async () => {
    mocks.tables.friend_challenges = { data: null, error: new Error('Down') };
    const { container } = render(<FriendChallengesPanel userId="viewer-1" />);
    await flush();
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('empty', async () => {
    mocks.tables.friend_challenges = { data: [], error: null };
    const { container } = render(<FriendChallengesPanel userId="viewer-1" />);
    await flush();
    expect(surfacePin(container)).toMatchSnapshot();
  });

  it('ready (incoming, active, sent, history)', async () => {
    mocks.tables.friend_challenges = {
      data: [
        {
          id: 'ch-in',
          challenger_id: 'friend-1',
          challengee_id: 'viewer-1',
          challenge_type: 'streak_battle',
          challenger_progress: 0,
          challengee_progress: 0,
          status: 'pending',
          expires_at: new Date(FIXED_NOW.getTime() + 5 * 3_600_000 + 20 * 60_000).toISOString(),
          winner_id: null,
        },
        {
          id: 'ch-act',
          challenger_id: 'viewer-1',
          challengee_id: 'friend-2',
          challenge_type: 'hand_grinder',
          challenger_progress: 42,
          challengee_progress: 31,
          status: 'active',
          expires_at: new Date(FIXED_NOW.getTime() + 2 * 86_400_000 + 3 * 3_600_000).toISOString(),
          winner_id: null,
        },
        {
          id: 'ch-out',
          challenger_id: 'viewer-1',
          challengee_id: 'friend-3',
          challenge_type: 'mission_race',
          challenger_progress: 0,
          challengee_progress: 0,
          status: 'pending',
          expires_at: new Date(FIXED_NOW.getTime() + 45 * 60_000).toISOString(),
          winner_id: null,
        },
        {
          id: 'ch-hist',
          challenger_id: 'viewer-1',
          challengee_id: 'friend-1',
          challenge_type: 'spin_master',
          challenger_progress: 12,
          challengee_progress: 8,
          status: 'completed',
          expires_at: new Date(FIXED_NOW.getTime() - 3_600_000).toISOString(),
          winner_id: 'viewer-1',
        },
      ],
      error: null,
    };
    mocks.tables.profiles = {
      data: [
        { id: 'friend-1', username: 'RiverRat' },
        { id: 'friend-2', username: 'ButtonMasher' },
        { id: 'friend-3', username: 'SetMiner' },
      ],
      error: null,
    };
    const { container } = render(<FriendChallengesPanel userId="viewer-1" />);
    await flush();
    expect(surfacePin(container)).toMatchSnapshot();
  });
});
