import React from 'react';
import { act, render, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribe: vi.fn(() => vi.fn()) },
}));

const account = vi.hoisted(() => ({
  user: null as { id: string } | null,
  row: null as Record<string, unknown> | null,
}));

vi.mock('../../src/stores/useUserStore', () => {
  const useUserStore = Object.assign(
    (selector: (state: typeof account) => unknown) => selector(account),
    { getState: () => account }
  );
  return { useUserStore };
});

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: account.row, error: null }) }),
      }),
      upsert: async () => ({ error: null }),
    }),
    rpc: async () => ({ error: null }),
  },
}));

import {
  CardImage,
  COLORBLIND_SUIT_BADGE,
  COLORBLIND_SUIT_COLOR,
} from '../../src/components/table/CardImage';
import { FaceDeckContext } from '../../src/components/table/faceDeckContext';
import {
  __resetTableSettingsStoreForTest,
  setTableSetting,
  useTableSettings,
} from '../../src/hooks/useTableSettings';
import { getDeckStyle, useDeckStyle } from '../../src/hooks/useDeckStyle';
import { STORAGE_KEYS } from '../../src/lib/storage';
import { readSharedTableAppearance } from '../../src/lib/sharedTableAppearance';

beforeEach(() => {
  account.user = null;
  account.row = null;
  localStorage.clear();
  __resetTableSettingsStoreForTest();
});

describe('color-blind accessible deck across Club Arena', () => {
  it('toggles useDeckStyle() to colorblind and renders all four suits with distinct CVD colors and S/H/D/C badges', () => {
    const view = render(
      <FaceDeckContext.Provider value="broadcast-pro">
        <CardImage card={{ rank: 'A', suit: 's' }} size="lg" />
        <CardImage card={{ rank: 'K', suit: 'h' }} size="md" />
        <CardImage card={{ rank: 'T', suit: 'd' }} size="sm" />
        <CardImage card={{ rank: '7', suit: 'c' }} size="xs" isHighlighted />
      </FaceDeckContext.Provider>
    );

    const panel = renderHook(() => useTableSettings());
    const reader = renderHook(() => useDeckStyle());

    expect(reader.result.current).toBe('4color');
    expect(view.container.querySelectorAll('.card-image--colorblind')).toHaveLength(0);

    act(() => {
      panel.result.current.updateSetting('colorBlindDeck', true);
    });

    expect(reader.result.current).toBe('colorblind');
    expect(getDeckStyle()).toBe('colorblind');

    const cbCards = view.container.querySelectorAll<HTMLElement>('.card-image--colorblind');
    expect(cbCards).toHaveLength(4);
    expect(view.container.querySelectorAll('img')).toHaveLength(0);

    const expectedSuits = [
      {
        suit: 'spades',
        badge: 'S',
        hex: COLORBLIND_SUIT_COLOR.s,
        rgb: 'rgb(15, 23, 42)',
        label: 'Ace Of Spades',
        pip: '♠',
        rank: 'A',
      },
      {
        suit: 'hearts',
        badge: 'H',
        hex: COLORBLIND_SUIT_COLOR.h,
        rgb: 'rgb(220, 38, 38)',
        label: 'King Of Hearts',
        pip: '♥',
        rank: 'K',
      },
      {
        suit: 'diamonds',
        badge: 'D',
        hex: COLORBLIND_SUIT_COLOR.d,
        rgb: 'rgb(29, 78, 216)',
        label: 'Ten Of Diamonds',
        pip: '♦',
        rank: '10',
      },
      {
        suit: 'clubs',
        badge: 'C',
        hex: COLORBLIND_SUIT_COLOR.c,
        rgb: 'rgb(13, 148, 136)',
        label: 'Seven Of Clubs',
        pip: '♣',
        rank: '7',
      },
    ];

    expect(new Set(expectedSuits.map((s) => s.hex)).size).toBe(4);
    expect(COLORBLIND_SUIT_BADGE).toMatchObject({ s: 'S', h: 'H', d: 'D', c: 'C' });

    expectedSuits.forEach((expected, index) => {
      const cardEl = cbCards[index];
      expect(cardEl).toHaveAttribute('data-deck-style', 'colorblind');
      expect(cardEl).toHaveAttribute('data-face-deck', 'broadcast-pro');
      expect(cardEl).toHaveAttribute('data-suit', expected.suit);
      expect(cardEl).toHaveAttribute('role', 'img');
      expect(cardEl).toHaveAttribute('aria-label', expected.label);

      const face = cardEl.querySelector<HTMLElement>('.card-image__cb-face')!;
      expect(face).not.toBeNull();
      expect(face.style.color.toUpperCase()).toBe(expected.hex);

      const rank = cardEl.querySelector<HTMLElement>('.card-image__cb-rank')!;
      expect(rank.textContent).toBe(expected.rank);

      const badge = cardEl.querySelector<HTMLElement>('.card-image__cb-badge')!;
      expect(badge.textContent).toBe(expected.badge);
      expect(badge).toHaveAttribute('data-suit-badge', expected.badge);

      const pip = cardEl.querySelector<HTMLElement>('.card-image__cb-pip')!;
      expect(pip.textContent).toBe(expected.pip);
    });

    expect(cbCards[3]).toHaveClass('card-image--highlighted');
  });

  it('persists colorBlindDeck across store reload and cross-tab storage events', () => {
    act(() => setTableSetting('colorBlindDeck', true));
    expect(getDeckStyle()).toBe('colorblind');

    __resetTableSettingsStoreForTest();
    const restored = renderHook(() => useTableSettings());
    const reader = renderHook(() => useDeckStyle());
    expect(restored.result.current.settings.colorBlindDeck).toBe(true);
    expect(reader.result.current).toBe('colorblind');

    act(() => {
      localStorage.setItem(
        STORAGE_KEYS.TABLE_SETTINGS,
        JSON.stringify({ ...restored.result.current.settings, colorBlindDeck: false })
      );
      window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.TABLE_SETTINGS }));
    });
    expect(restored.result.current.settings.colorBlindDeck).toBe(false);
    expect(reader.result.current).toBe('4color');
  });

  it('survives hydrateFromServer both when stored before sign-in and when toggled mid-session', async () => {
    localStorage.setItem(
      STORAGE_KEYS.TABLE_SETTINGS,
      JSON.stringify({
        fourColorDeck: false,
        fourColorDeckExplicit: true,
        colorBlindDeck: true,
      })
    );
    account.user = { id: 'cb-player-1' };
    account.row = { four_color_deck: true, settings_touched: ['four_color_deck'] };

    const card = render(<CardImage card={{ rank: 'Q', suit: 'h' }} />);
    const panel = renderHook(() => useTableSettings());
    const reader = renderHook(() => useDeckStyle());

    await act(async () => {
      await Promise.resolve();
    });

    expect(panel.result.current.settings.fourColorDeck).toBe(true);
    expect(panel.result.current.settings.colorBlindDeck).toBe(true);
    expect(reader.result.current).toBe('colorblind');
    expect(card.container.querySelector('.card-image--colorblind')).not.toBeNull();

    // Also verify a live toggle survives any subsequent account hydration
    __resetTableSettingsStoreForTest();
    localStorage.clear();
    account.user = { id: 'cb-player-2' };
    account.row = { four_color_deck: false, settings_touched: ['four_color_deck'] };

    const livePanel = renderHook(() => useTableSettings());
    act(() => {
      livePanel.result.current.updateSetting('colorBlindDeck', true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(livePanel.result.current.settings.colorBlindDeck).toBe(true);
    expect(getDeckStyle()).toBe('colorblind');
  });

  it('round-trips optional colorBlind flag in sharedTableAppearance', () => {
    const parsed = readSharedTableAppearance({
      skin: 'classic',
      background: 'midnight',
      cardBack: 'classic_blue',
      faceDeck: 'house-classic',
      showAvatars: true,
      fourColor: true,
      colorBlind: true,
      maxPlayers: 6,
    });
    expect(parsed?.colorBlind).toBe(true);
  });
});
