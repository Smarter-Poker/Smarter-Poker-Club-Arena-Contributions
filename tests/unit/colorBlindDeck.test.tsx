import React from 'react';
import { act, fireEvent, render, renderHook } from '@testing-library/react';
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
  type Card,
  COLORBLIND_SUIT_BADGE,
  COLORBLIND_SUIT_COLOR,
} from '../../src/components/table/CardImage';
import { FaceDeckContext } from '../../src/components/table/faceDeckContext';
import SharedTableStage, {
  resolveReplayDeckStyle,
} from '../../src/components/replay/SharedTableStage';
import { buildReplay } from '../../src/utils/handReplay';
import { buildReplayFrames } from '../../src/utils/replayFrames';
import { frameMotion } from '../../src/utils/replayMotion';
import {
  __resetTableSettingsStoreForTest,
  setTableSetting,
  TABLE_SETTINGS_OWNER_KEY,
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

  it('clears colorBlindDeck when fourColorDeck is toggled and stamps deckStyleUpdatedAt in localStorage', () => {
    const panel = renderHook(() => useTableSettings());
    const reader = renderHook(() => useDeckStyle());

    act(() => {
      panel.result.current.updateSetting('colorBlindDeck', true);
    });
    expect(reader.result.current).toBe('colorblind');
    const firstStamp = JSON.parse(localStorage.getItem(STORAGE_KEYS.TABLE_SETTINGS) || '{}')
      .deckStyleUpdatedAt as number;
    expect(typeof firstStamp).toBe('number');
    expect(firstStamp).toBeGreaterThan(0);

    // Toggling fourColorDeck to true while colorBlindDeck === true MUST clear colorBlindDeck (never a dead no-op)
    act(() => {
      panel.result.current.updateSetting('fourColorDeck', true);
    });
    expect(panel.result.current.settings.colorBlindDeck).toBe(false);
    expect(panel.result.current.settings.fourColorDeck).toBe(true);
    expect(reader.result.current).toBe('4color');

    // Re-enable colorBlindDeck, then bulk-update fourColorDeck: false -> 2color
    act(() => {
      panel.result.current.updateSetting('colorBlindDeck', true);
    });
    expect(reader.result.current).toBe('colorblind');

    act(() => {
      panel.result.current.updateSettings({ fourColorDeck: false });
    });
    expect(panel.result.current.settings.colorBlindDeck).toBe(false);
    expect(panel.result.current.settings.fourColorDeck).toBe(false);
    expect(reader.result.current).toBe('2color');

    const finalSaved = JSON.parse(localStorage.getItem(STORAGE_KEYS.TABLE_SETTINGS) || '{}');
    expect(finalSaved.colorBlindDeck).toBe(false);
    expect(finalSaved.fourColorDeck).toBe(false);
    expect(finalSaved.deckStyleUpdatedAt).toBeGreaterThanOrEqual(firstStamp);
  });

  it('persists colorBlindDeck across store reload and cross-tab storage events (unclaimed, matching owner, or signed-out)', () => {
    act(() => setTableSetting('colorBlindDeck', true));
    expect(getDeckStyle()).toBe('colorblind');

    __resetTableSettingsStoreForTest();
    const restored = renderHook(() => useTableSettings());
    const reader = renderHook(() => useDeckStyle());
    expect(restored.result.current.settings.colorBlindDeck).toBe(true);
    expect(reader.result.current).toBe('colorblind');

    // Case 1: signed-in user receives cross-tab update from World Hub when owner is unclaimed
    account.user = { id: 'player-a' };
    act(() => {
      localStorage.setItem(
        STORAGE_KEYS.TABLE_SETTINGS,
        JSON.stringify({
          ...restored.result.current.settings,
          colorBlindDeck: false,
          deckStyleUpdatedAt: 1700000001000,
        })
      );
      window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.TABLE_SETTINGS }));
    });
    expect(restored.result.current.settings.colorBlindDeck).toBe(false);
    expect(reader.result.current).toBe('4color');

    // Case 2: different signed-in user rejects cross-tab storage owned by somebody else
    localStorage.setItem(TABLE_SETTINGS_OWNER_KEY, 'player-b');
    act(() => {
      localStorage.setItem(
        STORAGE_KEYS.TABLE_SETTINGS,
        JSON.stringify({
          ...restored.result.current.settings,
          colorBlindDeck: true,
          deckStyleUpdatedAt: 1700000002000,
        })
      );
      window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.TABLE_SETTINGS }));
    });
    expect(restored.result.current.settings.colorBlindDeck).toBe(false);

    // Case 3: signed-out tab accepts cross-tab Academy deck update even if owner key was previously set
    account.user = null;
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEYS.TABLE_SETTINGS }));
    });
    expect(restored.result.current.settings.colorBlindDeck).toBe(true);
    expect(reader.result.current).toBe('colorblind');
  });

  it('honors viewer colorblind deck in SharedTableStage replays even when appearance is null or fourColor is true', () => {
    expect(resolveReplayDeckStyle('colorblind', null)).toBe('colorblind');
    expect(resolveReplayDeckStyle('colorblind', undefined)).toBe('colorblind');
    expect(resolveReplayDeckStyle('colorblind', { fourColor: true, colorBlind: false })).toBe(
      'colorblind'
    );
    expect(resolveReplayDeckStyle('colorblind', { fourColor: false })).toBe('colorblind');
    expect(resolveReplayDeckStyle('2color', null)).toBe('2color');
    expect(resolveReplayDeckStyle('4color', { fourColor: false })).toBe('2color');
    expect(resolveReplayDeckStyle('4color', { fourColor: true, colorBlind: true })).toBe(
      'colorblind'
    );

    act(() => {
      setTableSetting('colorBlindDeck', true);
    });

    const replayModel = buildReplay({
      handNumber: 9001,
      playedAt: '2026-12-05T00:00:00.000Z',
      gameVariant: 'nlh',
      smallBlind: 1,
      bigBlind: 2,
      potSize: 4,
      buttonSeat: 1,
      board: ['Th', '9d', '2c', '7s', 'Ah'],
      players: [
        { userId: 'hero-1', username: 'Player 1', seat: 1, stack: 202 },
        { userId: 'villain-2', username: 'Player 2', seat: 2, stack: 198 },
      ],
      actions: [
        { seat: 1, userId: 'hero-1', action: 'call', amount: 1, street: 'preflop' },
        { seat: 2, userId: 'villain-2', action: 'check', amount: 0, street: 'preflop' },
      ],
      winners: [{ userId: 'hero-1', amount: 4 }],
      holeCards: {
        'hero-1': ['As', 'Kd'],
        'villain-2': ['Qh', 'Jc'],
      },
      showdown: [
        { userId: 'hero-1', seat: 1, mucked: false },
        { userId: 'villain-2', seat: 2, mucked: false },
      ],
    });
    const frames = buildReplayFrames(replayModel);
    const showdownFrame = frames[frames.length - 1];
    const prevFrame = frames.length > 1 ? frames[frames.length - 2] : null;
    const motion = frameMotion(prevFrame, showdownFrame, [1]);

    // 1) Shared replay whose sharer used fourColor: true, colorBlind: false
    const stageWithFourColorAppearance = render(
      <SharedTableStage
        model={replayModel}
        frame={showdownFrame}
        motion={motion}
        heroId="hero-1"
        privateOwnerTag="Hero"
        appearance={readSharedTableAppearance({
          skin: 'classic_green',
          background: 'midnight',
          cardBack: 'classic_blue',
          faceDeck: 'house-classic',
          showAvatars: false,
          fourColor: true,
          colorBlind: false,
          maxPlayers: 6,
        })}
        playing={false}
        rate={1}
        offset={0}
        holeCount={2}
      />
    );
    expect(
      stageWithFourColorAppearance.container.querySelectorAll('.card-image--colorblind').length
    ).toBeGreaterThanOrEqual(5);
    stageWithFourColorAppearance.unmount();

    // 2) Hand-history replay with appearance={null}
    const stageWithoutAppearance = render(
      <SharedTableStage
        model={replayModel}
        frame={showdownFrame}
        motion={motion}
        heroId="hero-1"
        privateOwnerTag="Hero"
        appearance={null}
        playing={false}
        rate={1}
        offset={0}
        holeCount={2}
      />
    );
    expect(
      stageWithoutAppearance.container.querySelectorAll('.card-image--colorblind').length
    ).toBeGreaterThanOrEqual(5);
  });

  it('fails closed on unreadable rank or suit in colorblind mode instead of defaulting to Ace Of Spades', () => {
    act(() => {
      setTableSetting('colorBlindDeck', true);
    });

    const badCard = render(
      <CardImage card={{ rank: 'Z' as Card['rank'], suit: 'x' as Card['suit'] }} />
    );
    expect(badCard.container.querySelector('.card-image--unreadable')).not.toBeNull();
    expect(badCard.container.querySelector('.card-image--colorblind')).toBeNull();
    expect(badCard.getByRole('img', { name: 'Card Could Not Be Read' })).toBeInTheDocument();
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
