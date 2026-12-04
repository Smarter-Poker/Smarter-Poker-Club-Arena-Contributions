/**
 * THE NOTE ON THE FELT: the rules (2026-12-03).
 *
 * src/components/table/notes/seatNoteLogic.ts decides who the hero is facing,
 * which line of a note is worth one glance, and which arrivals are announced.
 * src/components/table/notes/SeatNotePreview.tsx decides where the preview
 * card goes. All four are plain functions and are held here case by case.
 */
import { describe, expect, it } from 'vitest';
import {
  facedAggressorSeat,
  firstNoteLine,
  newSatDownMemory,
  noteSatDownArrivals,
  noteSatDownMessage,
  type FacedAggressorInput,
} from '../../src/components/table/notes/seatNoteLogic';
import { placeSeatNotePreview } from '../../src/components/table/notes/SeatNotePreview';
import { slideClearOfNoteMarker } from '../../src/lib/protectedWagerPlacement';

const seat = (id: string, status = 'active', isHero = false) => ({ id, name: id, status, isHero });

describe('who the hero is facing', () => {
  const base = (over: Partial<FacedAggressorInput> = {}): FacedAggressorInput => ({
    players: [seat('hero', 'active', true), seat('a'), seat('b'), seat('c')],
    lastActions: [null, 'call', 'raise', null],
    lastBetAmounts: [2, 20, 20, 0],
    currentBet: 20,
    heroSeat: 1,
    isHeroTurn: true,
    ...over,
  });

  it('is the seat whose latest action raised to the bet the hero must match', () => {
    expect(facedAggressorSeat(base())).toBe(3);
  });

  it('is a bettor on a later street, where nobody has called yet', () => {
    expect(
      facedAggressorSeat(
        base({
          lastActions: [null, 'bet', null, null],
          lastBetAmounts: [0, 12, 0, 0],
          currentBet: 12,
        })
      )
    ).toBe(2);
  });

  it('is the re-raiser, not the seat that raised first', () => {
    // a raised to 20, c re-raised to 60: a is now short of the bet.
    expect(
      facedAggressorSeat(
        base({
          lastActions: [null, 'raise', 'fold', 'raise'],
          lastBetAmounts: [2, 20, 0, 60],
          currentBet: 60,
          players: [seat('hero', 'active', true), seat('a'), seat('b', 'folded'), seat('c')],
        })
      )
    ).toBe(4);
  });

  it('is a shove that set the price, and not a short shove that did not', () => {
    expect(
      facedAggressorSeat(
        base({
          lastActions: [null, null, 'all_in', null],
          lastBetAmounts: [0, 0, 40, 0],
          currentBet: 40,
        })
      )
    ).toBe(3);
    // b raised to 40, c shoved for 15: only b made the bet.
    expect(
      facedAggressorSeat(
        base({
          lastActions: [null, null, 'raise', 'all_in'],
          lastBetAmounts: [0, 0, 40, 15],
          currentBet: 40,
        })
      )
    ).toBe(3);
  });

  it('names nobody when the hero faces only a posted blind', () => {
    expect(
      facedAggressorSeat(
        base({ lastActions: [null, null, null, null], lastBetAmounts: [0, 1, 2, 0], currentBet: 2 })
      )
    ).toBeNull();
  });

  it('names nobody when the hero owes nothing', () => {
    // The hero made the bet and it was called round.
    expect(
      facedAggressorSeat(
        base({ lastActions: ['raise', 'call', 'call', null], lastBetAmounts: [20, 20, 20, 0] })
      )
    ).toBeNull();
    expect(facedAggressorSeat(base({ currentBet: 0, lastBetAmounts: [0, 0, 0, 0] }))).toBeNull();
  });

  it('names nobody when the action is not on the hero, or the viewer has no seat', () => {
    expect(facedAggressorSeat(base({ isHeroTurn: false }))).toBeNull();
    expect(facedAggressorSeat(base({ heroSeat: 0 }))).toBeNull();
  });

  it("never names the hero's own seat, an empty chair or a folded seat", () => {
    expect(
      facedAggressorSeat(
        base({
          players: [seat('hero', 'active', true), null, seat('b', 'folded'), seat('c')],
          lastActions: ['raise', 'raise', 'raise', 'call'],
          lastBetAmounts: [10, 20, 20, 20],
        })
      )
    ).toBeNull();
  });

  it('names nobody rather than guess between two seats that both made the bet', () => {
    expect(
      facedAggressorSeat(
        base({ lastActions: [null, 'all_in', 'all_in', null], lastBetAmounts: [0, 20, 20, 0] })
      )
    ).toBeNull();
  });

  it('reads the action whatever its letter case, and tolerates a missing entry', () => {
    expect(
      facedAggressorSeat(
        base({ lastActions: [null, 'CALL', 'Raise'], lastBetAmounts: [2, 20, 20] })
      )
    ).toBe(3);
  });
});

describe('the first line of a note', () => {
  it('is the first line with any text on it, trimmed', () => {
    expect(firstNoteLine('Calls light.\nNever bluff.')).toBe('Calls light.');
    expect(firstNoteLine('\n\n   \n  Limps every button  \r\nmore')).toBe('Limps every button');
  });

  it('is empty for a note with no words, and for no note at all', () => {
    expect(firstNoteLine('')).toBe('');
    expect(firstNoteLine('  \n \n')).toBe('');
    expect(firstNoteLine(null)).toBe('');
    expect(firstNoteLine(undefined)).toBe('');
  });
});

describe('a noted player sat down', () => {
  const noted = new Map([
    ['a', 'red'],
    ['c', 'none'],
  ]);
  const look = (
    memory: ReturnType<typeof newSatDownMemory>,
    ids: (string | null)[],
    over: Partial<Parameters<typeof noteSatDownArrivals>[1]> = {}
  ) =>
    noteSatDownArrivals(memory, {
      players: ids.map((id) => (id ? { id, name: id.toUpperCase() } : null)),
      noted,
      viewerId: 'me',
      rosterReady: true,
      ...over,
    }).map((arrival) => arrival.id);

  it('announces nobody who was already seated when the table opened', () => {
    const memory = newSatDownMemory('t');
    expect(look(memory, ['me', 'a', 'b', 'c'])).toEqual([]);
    expect(look(memory, ['me', 'a', 'b', 'c'])).toEqual([]);
  });

  it('announces a noted player who arrives, with their name, and not one without a note', () => {
    const memory = newSatDownMemory('t');
    look(memory, ['me', 'b', null, null]);
    expect(look(memory, ['me', 'b', 'x', null])).toEqual([]);
    expect(
      noteSatDownArrivals(memory, {
        players: [{ id: 'me' }, { id: 'b' }, { id: 'x' }, { id: 'a', name: ' Ace ' }],
        noted,
        viewerId: 'me',
        rosterReady: true,
      })
    ).toEqual([{ id: 'a', name: 'Ace' }]);
  });

  it('says it once per player per table session, through every re-render and re-seat', () => {
    const memory = newSatDownMemory('t');
    look(memory, ['me', null]);
    expect(look(memory, ['me', 'a'])).toEqual(['a']);
    expect(look(memory, ['me', 'a'])).toEqual([]);
    expect(look(memory, ['me', 'a'])).toEqual([]);
    // Stands up, sits back down (or the roster blinks for one frame).
    expect(look(memory, ['me', null])).toEqual([]);
    expect(look(memory, ['me', 'a'])).toEqual([]);
    // A different noted player is still announced.
    expect(look(memory, ['me', 'a', 'c'])).toEqual(['c']);
  });

  it('a new table session starts a new memory', () => {
    const first = newSatDownMemory('t1');
    look(first, ['me', null]);
    expect(look(first, ['me', 'a'])).toEqual(['a']);
    const second = newSatDownMemory('t2');
    look(second, ['me', null]);
    expect(look(second, ['me', 'a'])).toEqual(['a']);
  });

  it('never announces the viewer, even if their own id is somehow noted', () => {
    const memory = newSatDownMemory('t');
    look(memory, [null, 'b'], { noted: new Map([['me', 'red']]) });
    expect(look(memory, ['me', 'b'], { noted: new Map([['me', 'red']]) })).toEqual([]);
  });

  it('remembers nothing and announces nobody until the roster is the real one', () => {
    const memory = newSatDownMemory('t');
    // The pre-snapshot seed: empty, then partial.
    expect(look(memory, [null, null, null], { rosterReady: false })).toEqual([]);
    expect(look(memory, ['me', null, null], { rosterReady: false })).toEqual([]);
    // The engine's roster lands with everybody on it: nobody is an arrival.
    expect(look(memory, ['me', 'a', 'c'])).toEqual([]);
  });

  it('at an anonymous table the map is empty, so nobody is announced', () => {
    const memory = newSatDownMemory('t');
    look(memory, ['me', null], { noted: new Map() });
    expect(look(memory, ['me', 'a'], { noted: new Map() })).toEqual([]);
  });

  it('a note written on a player who is already seated announces nobody', () => {
    const memory = newSatDownMemory('t');
    look(memory, ['me', 'b'], { noted: new Map() });
    expect(look(memory, ['me', 'b'], { noted: new Map([['b', 'none']]) })).toEqual([]);
  });

  it('the words are Title Case, with no em dash', () => {
    expect(noteSatDownMessage('KingFish')).toBe(
      'KingFish Sat Down. You Have A Note On This Player.'
    );
    expect(noteSatDownMessage('')).toBe('A Player Sat Down. You Have A Note On This Player.');
    expect(noteSatDownMessage('x')).not.toContain('—');
  });
});

describe('where the note preview goes', () => {
  const root = { left: 0, top: 0, right: 375, bottom: 667 };
  const card = { width: 296, height: 200 };
  const place = (anchor: { left: number; top: number }, over = {}) =>
    placeSeatNotePreview({
      root,
      anchor: { ...anchor, right: anchor.left + 20, bottom: anchor.top + 20 },
      card,
      floor: 596,
      ...over,
    });

  it('goes below the post-it, centred on it, when there is room', () => {
    expect(place({ left: 170, top: 100 })).toEqual({ left: 32, top: 128 });
  });

  it('stays inside the screen at either edge', () => {
    expect(place({ left: 4, top: 100 }).left).toBe(8);
    expect(place({ left: 350, top: 100 }).left).toBe(375 - 8 - 296);
  });

  it('goes above the post-it when below would reach the action bar', () => {
    // Below would end at 428 + 200 = 628, past the bar at 596.
    expect(place({ left: 170, top: 400 }).top).toBe(400 - 8 - 200);
  });

  it('never ends below the action bar, whatever the post-it', () => {
    for (const top of [0, 150, 300, 450, 560, 640]) {
      const placed = place({ left: 170, top });
      expect(placed.top + card.height).toBeLessThanOrEqual(596 - 8);
      expect(placed.top).toBeGreaterThanOrEqual(8);
    }
  });

  it("prefers the side that leaves the hero's seat and cards uncovered", () => {
    const avoid = { left: 120, top: 430, right: 370, bottom: 520 };
    // Below fits (ends at 548) but would lie over the hero: above wins.
    expect(place({ left: 60, top: 320 }, { avoid }).top).toBe(320 - 8 - 200);
    // Above does not fit: below is used even though it covers the hero.
    expect(place({ left: 60, top: 150 }, { avoid: { ...avoid, top: 170 } }).top).toBe(178);
  });

  it('answers as an offset from the table root, not from the screen', () => {
    const shifted = placeSeatNotePreview({
      root: { left: 400, top: 50, right: 775, bottom: 717 },
      anchor: { left: 570, top: 150, right: 590, bottom: 170 },
      card,
      floor: 646,
    });
    expect(shifted).toEqual({ left: 32, top: 128 });
  });
});

describe('a wager slides clear of the post-it', () => {
  const marker = { left: 100, top: 100, width: 20, height: 20 };
  const wager = (left: number, top: number) => ({ left, top, width: 24, height: 24 });

  it('does not move a wager that already clears it', () => {
    expect(slideClearOfNoteMarker(wager(123, 100), marker, [])).toEqual({ dx: 0, dy: 0 });
    expect(slideClearOfNoteMarker(wager(300, 300), marker, [])).toEqual({ dx: 0, dy: 0 });
  });

  it('takes the shortest straight move that leaves three pixels of air', () => {
    expect(slideClearOfNoteMarker(wager(109, 100), marker, [])).toEqual({ dx: 14, dy: 0 });
    expect(slideClearOfNoteMarker(wager(98, 112), marker, [])).toEqual({ dx: 0, dy: 11 });
  });

  it('passes over a move that would land on a plate, a tag or another wager', () => {
    const plate = { left: 120, top: 90, width: 60, height: 30 };
    // Right is shortest but lands on the plate: down is next.
    expect(slideClearOfNoteMarker(wager(109, 104), marker, [plate])).toEqual({ dx: 0, dy: 19 });
  });

  it('still clears the post-it when every move touches something: the shortest move', () => {
    const wall = { left: 0, top: 0, width: 400, height: 400 };
    expect(slideClearOfNoteMarker(wager(109, 100), marker, [wall])).toEqual({ dx: 14, dy: 0 });
  });

  it('whatever it answers, the moved box no longer reaches the post-it', () => {
    for (let left = 70; left <= 125; left += 5)
      for (let top = 70; top <= 125; top += 5) {
        const box = wager(left, top);
        const { dx, dy } = slideClearOfNoteMarker(box, marker, []);
        const moved = { ...box, left: box.left + dx, top: box.top + dy };
        const overlaps =
          moved.left < marker.left + marker.width &&
          moved.left + moved.width > marker.left &&
          moved.top < marker.top + marker.height &&
          moved.top + moved.height > marker.top;
        expect(overlaps, `${left},${top}`).toBe(false);
      }
  });
});
