/**
 * THE RECORD KEY LAW, unit half: mixing units does not compile (docs/HORSE-OPTION-ROOT-CAUSES-AND-GUARDS.md, "The
 * Record Key Class Of Bug"). Each `@ts-expect-error` below is a line the TypeScript check (server tsconfig, which
 * includes tests) must REFUSE; if a brand is dropped from HorseRecordKey.ts the line compiles, the directive is unused,
 * and the TypeScript check fails. The runtime expectations keep vitest honest about the same values.
 */
import { describe, expect, it } from 'vitest';
import {
  bigBlinds,
  bigBlindsOf,
  chips,
  learnerBandOf,
  potFraction,
  potFractionOf,
  priceBandOf,
  type BigBlinds,
  type Chips,
  type PotFraction,
} from './HorseRecordKey.js';
import { omahaOwnRecordKeyOf } from './HorseOmahaBetRead.js';

describe('aRecordKeyRefusesMixedUnits: a size in one unit is never read as another', () => {
  it('the brands refuse a mixed unit at compile time', () => {
    const wager: Chips = chips(30);
    const pot: Chips = chips(40);
    const frac: PotFraction = potFractionOf(wager, pot);
    const bb: BigBlinds = bigBlindsOf(wager, chips(2));
    // @ts-expect-error a size in big blinds is not a pot fraction
    learnerBandOf(bb);
    // @ts-expect-error chips are not a pot fraction
    priceBandOf(wager);
    // @ts-expect-error a bare number is not a pot fraction: the boundary states its unit with potFraction(x)
    learnerBandOf(0.75);
    // @ts-expect-error a pot fraction is not chips
    potFractionOf(frac, pot);
    omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'turn',
      // @ts-expect-error a size in big blinds cannot key a record
      size: bb,
      line: 'any',
      countsHidden: false,
    });
    omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'turn',
      // @ts-expect-error a bare number cannot key a record
      size: 0.75,
      line: 'any',
      countsHidden: false,
    });
    expect(frac).toBe(0.75);
    expect(bb).toBe(15);
    expect(bigBlinds(15)).toBe(bb);
  });

  it('one band name means nothing outside its system: a 0.75-pot bet is learner mid and price big', () => {
    expect(learnerBandOf(potFraction(0.75))).toBe('mid');
    expect(priceBandOf(potFraction(0.75))).toBe('big');
    const key = omahaOwnRecordKeyOf({
      game: 'PLO5',
      street: 'turn',
      size: potFraction(0.75),
      line: 'barrel',
      countsHidden: true,
    })!;
    expect([key.store, key.game, key.bands, key.band, key.line, key.counts]).toEqual([
      'omahaBetRead',
      'plo5',
      'learner',
      'mid',
      'barrel',
      'shownAndHidden',
    ]);
    expect(Object.isFrozen(key)).toBe(true);
  });
});
