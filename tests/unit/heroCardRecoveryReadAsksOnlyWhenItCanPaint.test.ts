import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { heroCardRecoveryReadCanApply } from '../../src/lib/heroCardRecoveryRead';
import { sliceBetween } from '../helpers/sourceWindow';

/* The hole-card recovery read (TablePage fetchExistingHand) is sent only when
   its answer could be painted: a listed hero holding no cards. Measured
   2026-12-05: 865 such reads in ten minutes from four players, nearly all
   after the engine socket had already delivered the cards. */
describe('the hole-card recovery read asks only when its answer can be painted', () => {
  const me = 'hero-1';

  it('reads for a listed hero holding nothing (the blind case the poll exists for)', () => {
    expect(heroCardRecoveryReadCanApply([{ id: 'v' }, { id: me, holeCards: [] }], me)).toBe(true);
    expect(heroCardRecoveryReadCanApply([{ id: me, holeCards: null }], me)).toBe(true);
    expect(heroCardRecoveryReadCanApply([null, { id: me }], me)).toBe(true);
  });

  it('does not read for a hero who already holds cards', () => {
    expect(
      heroCardRecoveryReadCanApply([{ id: me, holeCards: [{ rank: 'A', suit: 's' }, {}] }], me)
    ).toBe(false);
  });

  it('does not read when the hero has no row (observer, or roster not loaded yet)', () => {
    expect(heroCardRecoveryReadCanApply([], me)).toBe(false);
    expect(heroCardRecoveryReadCanApply([{ id: 'someone-else', holeCards: [] }], me)).toBe(false);
  });

  it('TablePage asks the predicate before the request, and still applies only to an empty hero', () => {
    const page = readFileSync('src/pages/TablePage.tsx', 'utf8');
    const fetch = sliceBetween(
      page,
      'const fetchExistingHand = async () => {',
      'cardsApplied = true;'
    );
    const read = fetch.indexOf(".from('table_hole_cards')");
    const gate = fetch.indexOf(
      'if (!heroCardRecoveryReadCanApply(tableStateRef.current.players, userId)) return;'
    );
    expect(read).toBeGreaterThan(0);
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(read);
    // The apply rule the predicate mirrors is unchanged.
    expect(fetch).toMatch(
      /heroIdx >= 0 &&[\s\S]{0,120}\(!updatedPlayers\[heroIdx\]!\.holeCards \|\|\s*updatedPlayers\[heroIdx\]!\.holeCards!\.length === 0\)/
    );
  });
});
