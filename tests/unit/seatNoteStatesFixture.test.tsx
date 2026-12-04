/**
 * THE BROWSER SPEC MEASURES WHAT THE REAL SEAT RENDERS (2026-12-03).
 *
 * tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts used to write a
 * seat's markup by hand, with no hole cards on it. That is how two defects
 * shipped past it: the post-it was dimmed with its seat, and on every chair
 * whose closed hand fans over the left shoulder it was painted under the
 * card backs. The spec now seats the markup the real SeatSlot produces for
 * each state that matters, from tests/e2e/support/seatNoteStates.fixture.json.
 *
 * This file is both the generator and the guard:
 *   - it renders the real SeatSlot for every state below and fails when the
 *     committed fixture is not exactly that markup, naming the state;
 *   - `UPDATE_SEAT_NOTE_FIXTURE=1 npx vitest run tests/unit/seatNoteStatesFixture.test.tsx`
 *     rewrites the fixture from the component.
 * So a change to the seat's markup cannot leave the browser spec measuring a
 * seat that no longer exists.
 */
import { cleanup, render } from '@testing-library/react';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import SeatSlot, { type Card, type SeatPlayer } from '../../src/components/table/SeatSlot';

const FIXTURE = resolve(__dirname, '../e2e/support/seatNoteStates.fixture.json');

const DECK: Card[] = [
  { rank: 'A', suit: 'hearts' },
  { rank: 'A', suit: 'diamonds' },
  { rank: 'Q', suit: 'clubs' },
  { rank: 'J', suit: 'hearts' },
  { rank: '9', suit: 'diamonds' },
  { rank: '8', suit: 'clubs' },
] as Card[];

const PHOTO = 'https://smarter.poker/storage/avatars/a-photo-of-a-player.jpg';

const opponent = (over: Partial<SeatPlayer> = {}): SeatPlayer => ({
  id: 'opponent',
  name: 'the_bandit',
  avatar: 'https://smarter.poker/avatars/table/vip_wolf@2x.webp',
  stack: 1000,
  status: 'active',
  isHero: false,
  showCards: false,
  ...over,
});

type SeatProps = React.ComponentProps<typeof SeatSlot>;
const inHand = (cards: number): Partial<SeatProps> => ({
  player: opponent({ holeCards: DECK.slice(0, cards) }),
});

/** Every state the browser spec seats. The keys are the fixture's keys. */
export const SEAT_NOTE_STATES: Record<string, Partial<SeatProps>> = {
  inHand2: inHand(2),
  inHand4: inHand(4),
  inHand5: inHand(5),
  inHand6: inHand(6),
  // The action is on this seat: the ring, the clock and the acting classes.
  facingAction: {
    ...inHand(2),
    isActive: true,
    secondsLeft: 12,
  },
  // It has just bet: the action tag and the wager in front.
  raised: { ...inHand(2), lastAction: 'raise', lastBetAmount: 120 },
  folded: {
    player: opponent({ status: 'folded' }),
    lastAction: 'fold',
  },
  allIn: {
    player: opponent({ status: 'all_in', stack: 0, holeCards: DECK.slice(0, 2) }),
    lastAction: 'all_in',
    lastBetAmount: 1000,
  },
  away: { player: opponent({ status: 'away' }) },
  sittingOut: { player: opponent({ status: 'sitting_out' }) },
  disconnected: { player: opponent({ status: 'disconnected', holeCards: DECK.slice(0, 2) }) },
  // Took the pot without a showdown: the winner dress with the hand closed.
  winner: { ...inHand(2), isWinner: true },
  // Took it at showdown: the hand is tabled over the portrait.
  winnerTabled: {
    player: opponent({ holeCards: DECK.slice(0, 2), showCards: true }),
    isWinner: true,
    winningHandName: 'Two Pair',
  },
  // A photo portrait (a plain circle, no bust art) takes different dimming
  // rules on a phone, so the three dimmed states are seated with one too.
  photoInHand2: { player: opponent({ avatar: PHOTO, holeCards: DECK.slice(0, 2) }) },
  photoFolded: { player: opponent({ avatar: PHOTO, status: 'folded' }), lastAction: 'fold' },
  photoAway: { player: opponent({ avatar: PHOTO, status: 'away' }) },
};

function renderState(props: Partial<SeatProps>): string {
  const { container } = render(
    <SeatSlot
      seatNumber={3}
      player={opponent()}
      position="CO"
      isActive={false}
      bigBlind={2}
      hasNote
      noteColor="red"
      onNoteOpen={() => undefined}
      onAvatarClick={() => undefined}
      {...props}
    />
  );
  const html = container.querySelector('.seat')!.outerHTML;
  cleanup();
  return html;
}

const renderAll = () =>
  Object.fromEntries(
    Object.entries(SEAT_NOTE_STATES).map(([state, props]) => [state, renderState(props)])
  );

afterEach(cleanup);

describe('the seat markup the post-it browser spec measures', () => {
  if (process.env.UPDATE_SEAT_NOTE_FIXTURE === '1') {
    it('rewrites the fixture from the real SeatSlot', () => {
      writeFileSync(FIXTURE, `${JSON.stringify(renderAll(), null, 2)}\n`);
    });
    return;
  }

  const committed = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, string>;

  it('holds exactly the states this file renders', () => {
    expect(Object.keys(committed).sort()).toEqual(Object.keys(SEAT_NOTE_STATES).sort());
  });

  it.each(Object.keys(SEAT_NOTE_STATES))(
    '%s is exactly what the real SeatSlot renders (UPDATE_SEAT_NOTE_FIXTURE=1 rewrites it)',
    (state) => {
      expect(committed[state]).toBe(renderState(SEAT_NOTE_STATES[state]));
    }
  );

  it('renders the same markup twice: nothing in it depends on the clock or a counter', () => {
    expect(renderAll()).toEqual(renderAll());
  });

  it('every state carries the post-it as a button, inside the avatar wrap', () => {
    for (const [state, html] of Object.entries(committed)) {
      const holder = document.createElement('div');
      holder.innerHTML = html;
      const marker = holder.querySelector('.seat__avatar-wrap > .seat__note-marker');
      expect(marker, state).not.toBeNull();
      expect(marker!.querySelector(':scope > button.seat__note-open'), state).not.toBeNull();
    }
  });

  it('the in-hand states carry the closed hand the old hand-written markup left out', () => {
    for (const [state, cards] of [
      ['inHand2', 2],
      ['inHand4', 4],
      ['inHand5', 5],
      ['inHand6', 6],
    ] as const) {
      const holder = document.createElement('div');
      holder.innerHTML = committed[state];
      expect(
        holder.querySelectorAll('.seat__cards--opponent .seat__card--back'),
        state
      ).toHaveLength(cards);
    }
    const tabled = document.createElement('div');
    tabled.innerHTML = committed.winnerTabled;
    expect(tabled.querySelector('.seat__cards--revealed')).not.toBeNull();
  });
});
