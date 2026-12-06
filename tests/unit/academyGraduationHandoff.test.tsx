import React from 'react';
import { act, fireEvent, render, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const busHandlers = vi.hoisted(
  () => new Map<string, Set<(event: { payload: Record<string, unknown> }) => void>>()
);

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    emit: (type: string, payload: Record<string, unknown>) => {
      busHandlers.get(type)?.forEach((fn) => fn({ payload }));
    },
    subscribe: (type: string, fn: (event: { payload: Record<string, unknown> }) => void) => {
      const set = busHandlers.get(type) ?? new Set();
      set.add(fn);
      busHandlers.set(type, set);
      return () => {
        set.delete(fn);
      };
    },
  },
}));

vi.mock('../../src/stores/useUserStore', () => {
  const state = { user: null };
  const useUserStore = Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
    getState: () => state,
  });
  return { useUserStore };
});

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
      }),
      upsert: async () => ({ error: null }),
    }),
    rpc: async () => ({ error: null }),
  },
}));

import { masterBus } from '../../src/core/MasterBus';
import { __resetTableSettingsStoreForTest, getSnapshot } from '../../src/hooks/useTableSettings';
import { getDeckStyle } from '../../src/hooks/useDeckStyle';
import {
  ACADEMY_GRADUATION_HANDOFF_KEY,
  activateAcademyHandoffFromQuery,
  dismissAcademyHandoff,
  getFirstTwentyMilestoneCue,
  hasActiveAcademyGraduationHandoff,
  pickRecommendedFirstTable,
  readAcademyHandoff,
  recordAcademyFirstTwentyHand,
} from '../../src/lib/academyGraduationHandoff';
import {
  AcademyFirstTwentyLobbyBanner,
  AcademyFirstTwentyTableStrip,
} from '../../src/components/academy/AcademyFirstTwentyGuide';

beforeEach(() => {
  busHandlers.clear();
  localStorage.clear();
  __resetTableSettingsStoreForTest();
});

describe('Academy First 20 Hands graduation handoff and guided session', () => {
  it('activates from ?academy=first20, adopts deckStyle into useTableSettings, and preserves unfinished progress', () => {
    expect(hasActiveAcademyGraduationHandoff('')).toBe(false);
    expect(hasActiveAcademyGraduationHandoff('?academy=first20&deckStyle=colorblind')).toBe(true);

    const activated = activateAcademyHandoffFromQuery(
      '?academy=first20&goalTrack=plo_fundamentals&certificateCode=CERT-9921&deckStyle=colorblind&tableId=neon_felt'
    );

    expect(activated).not.toBeNull();
    expect(activated?.active).toBe(true);
    expect(activated?.targetHands).toBe(20);
    expect(activated?.handsPlayed).toBe(0);
    expect(activated?.goalTrack).toBe('plo_fundamentals');
    expect(activated?.certificateCode).toBe('CERT-9921');
    expect(activated?.deckStyle).toBe('colorblind');
    expect(activated?.deckApplied).toBe(true);

    expect(getSnapshot().colorBlindDeck).toBe(true);
    expect(getDeckStyle()).toBe('colorblind');

    recordAcademyFirstTwentyHand('table-1:101');
    recordAcademyFirstTwentyHand('table-1:102');
    expect(readAcademyHandoff()?.handsPlayed).toBe(2);

    const reactivated = activateAcademyHandoffFromQuery('?academy=first20&deckStyle=2color');
    expect(reactivated?.handsPlayed).toBe(2);
    expect(reactivated?.completedHandIds).toEqual(['table-1:101', 'table-1:102']);
    expect(getDeckStyle()).toBe('2color');
  });

  it('counts hands 1..20 idempotently, ignores duplicate hand IDs, updates milestone cues, and caps at 20', () => {
    activateAcademyHandoffFromQuery('?academy=first20');

    expect(getFirstTwentyMilestoneCue(0)).toBe(
      'Milestone 1 Of 4: Find The Dealer Button And Wait For The Big Blind Before Posting.'
    );

    // Duplicate hand IDs must not advance the counter twice
    recordAcademyFirstTwentyHand('t1:1');
    recordAcademyFirstTwentyHand('t1:1');
    expect(readAcademyHandoff()?.handsPlayed).toBe(1);

    for (let i = 2; i <= 5; i++) {
      recordAcademyFirstTwentyHand(`t1:${i}`);
    }
    expect(readAcademyHandoff()?.handsPlayed).toBe(5);
    expect(getFirstTwentyMilestoneCue(5)).toBe(
      'Milestone 2 Of 4: Check Your Seat Position And Call Price Before Choosing An Action.'
    );

    for (let i = 6; i <= 10; i++) {
      recordAcademyFirstTwentyHand(`t1:${i}`);
    }
    expect(getFirstTwentyMilestoneCue(10)).toBe(
      'Milestone 3 Of 4: Read The Shared Board Texture And Plan One Street Ahead.'
    );

    for (let i = 11; i <= 15; i++) {
      recordAcademyFirstTwentyHand(`t1:${i}`);
    }
    expect(getFirstTwentyMilestoneCue(15)).toBe(
      'Milestone 4 Of 4: Protect Your Stack Discipline And Stay Calm Across Every Outcome.'
    );

    for (let i = 16; i <= 25; i++) {
      recordAcademyFirstTwentyHand(`t1:${i}`);
    }
    const completed = readAcademyHandoff();
    expect(completed?.handsPlayed).toBe(20);
    expect(completed?.completedHandIds).toHaveLength(20);
    expect(completed?.completedAt).toBeTruthy();
    expect(getFirstTwentyMilestoneCue(20)).toBe(
      'First 20 Live Hands Complete: You Graduated From Practice Into Live Club Arena Play.'
    );
  });

  it('picks the open cash table with available seats and lowest big_blind matching goalTrack', () => {
    const tables = [
      {
        id: 'nlh-high',
        game_variant: 'nlh',
        status: 'active',
        current_players: 4,
        max_players: 9,
        small_blind: 5,
        big_blind: 10,
      },
      {
        id: 'nlh-full',
        game_variant: 'nlh',
        status: 'active',
        current_players: 6,
        max_players: 6,
        small_blind: 0.5,
        big_blind: 1,
      },
      {
        id: 'nlh-low',
        game_variant: 'nlh',
        status: 'active',
        current_players: 3,
        max_players: 6,
        small_blind: 1,
        big_blind: 2,
      },
      {
        id: 'plo-low',
        game_variant: 'plo4',
        status: 'active',
        current_players: 2,
        max_players: 6,
        small_blind: 1,
        big_blind: 2,
      },
      {
        id: 'plo-mid',
        game_variant: 'plo5',
        status: 'active',
        current_players: 4,
        max_players: 6,
        small_blind: 2,
        big_blind: 5,
      },
    ];

    expect(pickRecommendedFirstTable(tables, 'nlh_cash')?.id).toBe('nlh-low');
    expect(pickRecommendedFirstTable(tables, 'plo_mastery')?.id).toBe('plo-low');
  });

  it('renders lobby banner CTA, navigates to recommended table, tracks table strip hands, and persists dismiss', () => {
    localStorage.setItem(
      ACADEMY_GRADUATION_HANDOFF_KEY,
      JSON.stringify({
        version: 1,
        active: true,
        targetHands: 20,
        handsPlayed: 4,
        completedHandIds: ['h1', 'h2', 'h3', 'h4'],
        goalTrack: 'nlh',
        certificateCode: 'CERT-100',
        deckStyle: 'colorblind',
        startedAt: '2026-12-05T00:00:00.000Z',
      })
    );

    const onSit = vi.fn();
    const lobby = render(
      <AcademyFirstTwentyLobbyBanner
        tables={[
          {
            id: 'starter-nlh-1-2',
            game_variant: 'nlh',
            status: 'active',
            current_players: 3,
            max_players: 6,
            small_blind: 1,
            big_blind: 2,
          },
        ]}
        onSitRecommendedTable={onSit}
      />
    );

    expect(lobby.getByText('Poker Academy Graduate · First 20 Hands (4 / 20)')).toBeInTheDocument();
    expect(lobby.getByText('Color-Blind Safe Deck Synced')).toBeInTheDocument();

    fireEvent.click(lobby.getByRole('button', { name: 'Sit At Recommended First Table' }));
    expect(onSit).toHaveBeenCalledWith('starter-nlh-1-2');

    // Mount the live table strip and emit HAND_COMPLETED events
    const strip = render(<AcademyFirstTwentyTableStrip tableId="starter-nlh-1-2" />);
    expect(strip.getByText('First 20 Hands: 4 / 20')).toBeInTheDocument();

    act(() => {
      masterBus.emit('HAND_COMPLETED', { handId: '500', tableId: 'starter-nlh-1-2' });
      // Duplicate emit for same handId must be ignored
      masterBus.emit('HAND_COMPLETED', { handId: '500', tableId: 'starter-nlh-1-2' });
    });

    expect(within(strip.container).getByText('First 20 Hands: 5 / 20')).toBeInTheDocument();
    expect(
      within(strip.container).getByText(
        'Milestone 2 Of 4: Check Your Seat Position And Call Price Before Choosing An Action.'
      )
    ).toBeInTheDocument();

    // Dismiss hides both surfaces and persists dismissedAt
    fireEvent.click(strip.getByRole('button', { name: 'Dismiss First 20 Hands Strip' }));
    expect(strip.queryByTestId('academy-first20-table-strip')).toBeNull();
    expect(lobby.queryByTestId('academy-first20-lobby-banner')).toBeNull();
    expect(readAcademyHandoff()?.active).toBe(false);
    expect(readAcademyHandoff()?.dismissedAt).toBeTruthy();
    expect(hasActiveAcademyGraduationHandoff()).toBe(false);

    // Calling dismissAcademyHandoff again stays safe
    expect(dismissAcademyHandoff()?.active).toBe(false);
  });
});
