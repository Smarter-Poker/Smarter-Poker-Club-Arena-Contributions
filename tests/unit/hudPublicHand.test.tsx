import { fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import SeatSlot, { type Card, type SeatPlayer } from '../../src/components/table/SeatSlot';
import { TableHud } from '../../src/components/hud/TableHud';
import { PlayerHudDock } from '../../src/components/hud/PlayerHudDock';
import { tableShowsPublicHand } from '../../src/lib/showdownPresentation';
import {
  __resetPlayerHudForTests,
  PLAYER_HUD_SWITCH_STORAGE_KEY,
} from '../../src/services/playerHud/PlayerHudService';
import { OPPONENT_ID, standInEngine, TABLE_ID, VIEWER_ID } from '../helpers/playerHudTestKit';

const owner = '47965354-0e56-43ef-931c-ddaab82af765';
const cards: Card[] = [
  { rank: 'A', suit: 'spades' },
  { rank: 'Q', suit: 'clubs' },
];
const opponent: SeatPlayer = {
  id: OPPONENT_ID,
  name: 'RiverFox',
  avatar: '',
  stack: 100,
  status: 'active',
  isHero: false,
  showCards: false,
};
const hero: SeatPlayer = {
  ...opponent,
  id: owner,
  isHero: true,
  showCards: true,
  holeCards: cards,
};
const ordinary = {
  stage: 'turn',
  feltShowsNoHand: false,
  winnerShowing: false,
  publicRunout: false,
};

afterEach(() => {
  __resetPlayerHudForTests();
  localStorage.removeItem(PLAYER_HUD_SWITCH_STORAGE_KEY);
});

describe('the table gives public hands priority over the Smarter HUD', () => {
  it('keeps private hero cards, backs, and a folded or mucked hero hand from hiding normal play', () => {
    expect(
      tableShowsPublicHand({
        ...ordinary,
        players: [hero, { ...opponent, showCards: true, holeCards: [null, null] }],
      })
    ).toBe(false);
    expect(
      tableShowsPublicHand({ ...ordinary, players: [{ ...opponent, holeCards: cards }] })
    ).toBe(false);
    for (const privateHero of [
      { ...hero, status: 'folded' },
      { ...hero, isMucked: true },
    ]) {
      expect(
        tableShowsPublicHand({ ...ordinary, winnerShowing: true, players: [privateHero] })
      ).toBe(false);
    }
  });

  it('covers showdown before the staggered flips, public all-in runouts, hero fans, and single-card voluntary shows', () => {
    expect(tableShowsPublicHand({ ...ordinary, stage: 'showdown', players: [] })).toBe(true);
    expect(tableShowsPublicHand({ ...ordinary, publicRunout: true, players: [] })).toBe(true);
    expect(tableShowsPublicHand({ ...ordinary, winnerShowing: true, players: [hero] })).toBe(true);
    expect(tableShowsPublicHand({ ...ordinary, players: [{ ...hero, status: 'all_in' }] })).toBe(
      true
    );
    expect(
      tableShowsPublicHand({
        ...ordinary,
        players: [{ ...opponent, showCards: true, holeCards: [null, cards[0]] }],
      })
    ).toBe(true);
    expect(
      tableShowsPublicHand({
        ...ordinary,
        stage: 'showdown',
        feltShowsNoHand: true,
        players: [hero],
      })
    ).toBe(false);
  });

  it.each([
    [owner, '.hud-box'],
    [VIEWER_ID, '.hud-plate'],
  ])(
    'removes every HUD surface when another seat shows, and restores the saved choice (%s)',
    async (viewer, selector) => {
      localStorage.setItem(PLAYER_HUD_SWITCH_STORAGE_KEY, '1');
      standInEngine('vip', { viewerId: viewer });
      function scene(revealing: boolean) {
        const showingSeat = {
          ...opponent,
          id: 'other-seat',
          name: 'Other',
          showCards: revealing,
          holeCards: revealing ? cards : [],
        };
        return (
          <TableHud
            tableId={TABLE_ID}
            userId={viewer}
            heroSeat={1}
            handNumber={10}
            active
            showingPublicHand={tableShowsPublicHand({
              ...ordinary,
              players: [opponent, showingSeat],
            })}
          >
            {[opponent, showingSeat].map((player, i) => (
              <SeatSlot
                key={player.id}
                seatNumber={i + 2}
                player={player}
                position={null}
                isActive={false}
                lastAction={null}
                handInPlay
              />
            ))}
            <PlayerHudDock />
          </TableHud>
        );
      }
      const view = render(scene(false));
      const stats = await waitFor(() => {
        const node = document.querySelector<HTMLButtonElement>(selector);
        expect(node).not.toBeNull();
        return node!;
      });
      fireEvent.click(stats);
      await waitFor(() => expect(document.querySelector('.hud-sheet')).not.toBeNull());
      view.rerender(scene(true));
      expect(document.querySelector('.seat__cards--revealed')).not.toBeNull();
      expect(
        document.querySelector('.hud-box, .hud-plate, .hud-sheet, .hud-key, .seat--hud-box')
      ).toBeNull();
      expect(localStorage.getItem(PLAYER_HUD_SWITCH_STORAGE_KEY)).toBe('1');
      view.rerender(scene(false));
      await waitFor(() => expect(document.querySelector(selector)).not.toBeNull());
      expect(document.querySelector('.hud-sheet')).toBeNull();
    }
  );
});
