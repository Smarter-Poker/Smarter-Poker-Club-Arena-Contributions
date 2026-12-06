import React from 'react';
import { act, fireEvent, render, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const busHandlers = vi.hoisted(
  () => new Map<string, Set<(event: { payload: Record<string, unknown> }) => void>>()
);
const busEmits = vi.hoisted(() => [] as Array<{ type: string; payload: Record<string, unknown> }>);

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    emit: (type: string, payload: Record<string, unknown>) => {
      busEmits.push({ type, payload });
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
import { APP_BASE_URL } from '../../src/lib/appBase';
import {
  ACADEMY_FIRST_TWENTY_UPDATED_EVENT,
  ACADEMY_GRADUATION_HANDOFF_KEY,
  activateAcademyHandoffFromQuery,
  dismissAcademyGraduationHandoff,
  dismissAcademyHandoff,
  getFirstTwentyMilestoneCue,
  hasActiveAcademyGraduationHandoff,
  pickRecommendedFirstTable,
  readAcademyHandoff,
  recordAcademyFirstTwentyHand,
  resolveAcademyButtonSkinId,
  resolveAcademyTableSkinId,
} from '../../src/lib/academyGraduationHandoff';
import {
  AcademyFirstTwentyLobbyBanner,
  AcademyFirstTwentyTableStrip,
} from '../../src/components/academy/AcademyFirstTwentyGuide';

beforeEach(() => {
  busHandlers.clear();
  busEmits.length = 0;
  localStorage.clear();
  __resetTableSettingsStoreForTest();
});

describe('Academy First 20 Hands graduation handoff and guided session', () => {
  it('activates from ?academy=first20, preserves World Hub ?track=&cert=&deck= params, syncs valid table/button skins, and preserves unfinished progress', () => {
    const updatedEvents: unknown[] = [];
    const onUpdated = (e: Event) => updatedEvents.push((e as CustomEvent).detail);
    window.addEventListener(ACADEMY_FIRST_TWENTY_UPDATED_EVENT, onUpdated);

    try {
      expect(hasActiveAcademyGraduationHandoff('')).toBe(false);
      expect(hasActiveAcademyGraduationHandoff('?academy=first20&deck=colorblind')).toBe(true);

      // Exact World Hub query format: ?academy=first20&track=mtt&cert=SP-Z2H-2026-ABCDEF&deck=colorblind
      const worldHubActivated = activateAcademyHandoffFromQuery(
        '?academy=first20&track=mtt&cert=SP-Z2H-2026-ABCDEF&deck=colorblind&table=neon_felt&button=gold-star'
      );

      expect(worldHubActivated).not.toBeNull();
      expect(worldHubActivated?.active).toBe(true);
      expect(worldHubActivated?.targetHands).toBe(20);
      expect(worldHubActivated?.handsPlayed).toBe(0);
      expect(worldHubActivated?.goalTrack).toBe('mtt');
      expect(worldHubActivated?.certificateCode).toBe('SP-Z2H-2026-ABCDEF');
      expect(worldHubActivated?.deckStyle).toBe('colorblind');
      expect(worldHubActivated?.deckApplied).toBe(true);
      expect(worldHubActivated?.skinApplied).toBe(true);
      expect(worldHubActivated?.tableId).toBe('neon_city');
      expect(worldHubActivated?.buttonId).toBe('gold-star');
      expect(updatedEvents.length).toBeGreaterThanOrEqual(1);

      expect(
        busEmits.some(
          (e) =>
            e.type === 'UI_THEME_CHANGED' &&
            (e.payload.value as Record<string, string>)?.table_id === 'neon_city' &&
            (e.payload.value as Record<string, string>)?.button_id === 'gold-star'
        )
      ).toBe(true);

      expect(resolveAcademyTableSkinId('classic_green')).toBe('classic_green');
      expect(resolveAcademyTableSkinId('neon_felt')).toBe('neon_city');
      expect(resolveAcademyTableSkinId('nonexistent_skin_xyz')).toBeNull();
      expect(resolveAcademyButtonSkinId('classic_white')).toBe('classic-white');
      expect(resolveAcademyButtonSkinId('unknown_btn')).toBeNull();

      expect(getSnapshot().colorBlindDeck).toBe(true);
      expect(getDeckStyle()).toBe('colorblind');

      recordAcademyFirstTwentyHand('table-1:101');
      recordAcademyFirstTwentyHand('table-1:102');
      expect(readAcademyHandoff()?.handsPlayed).toBe(2);

      const reactivated = activateAcademyHandoffFromQuery(
        '?academy=first20&goalTrack=plo_fundamentals&deckStyle=2color'
      );
      expect(reactivated?.handsPlayed).toBe(2);
      expect(reactivated?.goalTrack).toBe('plo_fundamentals');
      expect(reactivated?.completedHandIds).toEqual(['table-1:101', 'table-1:102']);
      expect(getDeckStyle()).toBe('2color');
    } finally {
      window.removeEventListener(ACADEMY_FIRST_TWENTY_UPDATED_EVENT, onUpdated);
    }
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

  it('disables seat CTA on closed diamond-arena and renders 1-tap King’s Club fallback link', () => {
    activateAcademyHandoffFromQuery('?academy=first20&track=live_cash&deck=colorblind');

    const onSit = vi.fn();
    const closedDiamond = render(
      <AcademyFirstTwentyLobbyBanner
        clubId="diamond-arena"
        seatsClosedReason="Not Open Yet"
        tables={[
          {
            id: 'diamond-nlh-1',
            game_variant: 'nlh',
            status: 'active',
            current_players: 2,
            max_players: 6,
            small_blind: 1,
            big_blind: 2,
          },
        ]}
        onSitRecommendedTable={onSit}
      />
    );

    expect(closedDiamond.getByText('Academy Preferences Synced')).toBeInTheDocument();
    expect(closedDiamond.queryByText('Table Look Carry-Over Active')).toBeNull();
    expect(closedDiamond.getByText('Table Seats: Not Open Yet')).toBeInTheDocument();

    const sitBtn = closedDiamond.getByRole('button', { name: 'Sit At Recommended First Table' });
    expect(sitBtn).toBeDisabled();
    fireEvent.click(sitBtn);
    expect(onSit).not.toHaveBeenCalled();

    const kingsLink = closedDiamond.getByRole('link', { name: 'Open Kings Club Free Tables' });
    expect(kingsLink).toHaveAttribute('href', `${APP_BASE_URL}clubs/kings-club?academy=first20`);

    closedDiamond.unmount();

    // On King's Club during a :55 maintenance freeze, disable seat CTA without linking back to King's Club
    const frozenKings = render(
      <AcademyFirstTwentyLobbyBanner
        clubId="kings-club"
        seatsClosedReason="Opens In 0:45"
        tables={[
          {
            id: 'kings-nlh-1',
            game_variant: 'nlh',
            status: 'active',
            current_players: 2,
            max_players: 6,
            small_blind: 1,
            big_blind: 2,
          },
        ]}
        onSitRecommendedTable={onSit}
      />
    );
    expect(frozenKings.getByText('Table Seats: Opens In 0:45')).toBeInTheDocument();
    expect(
      frozenKings.getByRole('button', { name: 'Sit At Recommended First Table' })
    ).toBeDisabled();
    expect(frozenKings.queryByRole('link', { name: 'Open Kings Club Free Tables' })).toBeNull();
  });

  it('enforces single-writer hand counting: AcademyFirstTwentyTableStrip never double-counts HAND_COMPLETED ("0" or "43") and updates cleanly through completion and dismiss', () => {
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
        tableId: 'classic_green',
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
    expect(lobby.getByText('Table Look Carry-Over Active')).toBeInTheDocument();
    expect(lobby.getByText('Color-Blind Safe Deck Synced')).toBeInTheDocument();

    fireEvent.click(lobby.getByRole('button', { name: 'Sit At Recommended First Table' }));
    expect(onSit).toHaveBeenCalledWith('starter-nlh-1-2');

    // Mount the read-only live table strip
    const strip = render(<AcademyFirstTwentyTableStrip tableId="starter-nlh-1-2" />);
    expect(strip.getByText('First 20 Hands: 4 / 20')).toBeInTheDocument();

    // Emitting HAND_COMPLETED with handId "0" or "43" alone MUST NOT increment handsPlayed!
    act(() => {
      masterBus.emit('HAND_COMPLETED', { handId: '0', tableId: 'starter-nlh-1-2' });
      masterBus.emit('HAND_COMPLETED', { handId: '43', tableId: 'starter-nlh-1-2' });
    });
    expect(readAcademyHandoff()?.handsPlayed).toBe(4);
    expect(within(strip.container).getByText('First 20 Hands: 4 / 20')).toBeInTheDocument();

    // Simulate TablePage sole writer (recordAcademyFirstTwentyHand) followed by HAND_COMPLETED emit:
    act(() => {
      recordAcademyFirstTwentyHand('starter-nlh-1-2:43');
      masterBus.emit('HAND_COMPLETED', { handId: '43', tableId: 'starter-nlh-1-2' });
      masterBus.emit('HAND_COMPLETED', { handId: '0', tableId: 'starter-nlh-1-2' });
    });

    expect(readAcademyHandoff()?.handsPlayed).toBe(5);
    expect(within(strip.container).getByText('First 20 Hands: 5 / 20')).toBeInTheDocument();
    expect(
      within(strip.container).getByText(
        'Milestone 2 Of 4: Check Your Seat Position And Call Price Before Choosing An Action.'
      )
    ).toBeInTheDocument();

    // Advance to 20/20 and verify clean non-redundant celebration copy + lobby CTA text
    act(() => {
      for (let i = 6; i <= 20; i++) {
        recordAcademyFirstTwentyHand(`starter-nlh-1-2:${100 + i}`);
      }
    });
    expect(
      within(strip.container).getByText('First 20 Live Hands Complete (20 / 20)')
    ).toBeInTheDocument();
    expect(
      within(lobby.container).getByRole('button', { name: 'Continue At Recommended Table' })
    ).toBeInTheDocument();

    // Dismiss hides both surfaces and persists dismissedAt
    fireEvent.click(strip.getByRole('button', { name: 'Dismiss First 20 Hands Strip' }));
    expect(strip.queryByTestId('academy-first20-table-strip')).toBeNull();
    expect(lobby.queryByTestId('academy-first20-lobby-banner')).toBeNull();
    expect(readAcademyHandoff()?.active).toBe(false);
    expect(readAcademyHandoff()?.dismissedAt).toBeTruthy();
    expect(hasActiveAcademyGraduationHandoff()).toBe(false);

    // Calling dismissAcademyHandoff / dismissAcademyGraduationHandoff again stays safe
    expect(dismissAcademyHandoff()?.active).toBe(false);
    expect(dismissAcademyGraduationHandoff()?.active).toBe(false);
  });
});
