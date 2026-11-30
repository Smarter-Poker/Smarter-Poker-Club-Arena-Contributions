/**
 * LAW: THE BETTOR'S OWN RECORD ON THE CHECKED-TURN RIVER LINE SETS THE PRIOR OF HIS SHOWN RECORD, ONLY WHERE IT
 * DIFFERS FROM PEOPLE BY THE MEASURED ERROR, AND ONLY TURNS A FOLD INTO A CALL (PLO-OWNER lead-11 lane LINEREC
 * 2026-11-29, omahaRiverCheckedTurnBetReadsHisLineFrequency; l11-linerec/BUILD.md).
 * His record on the line (OPPONENT-HUD r.probe) is shrunk to people's measured rate; its two-standard-error lower bound
 * must be above people's or nothing changes; that bound is mapped to the heads-up line by odds ratio and read as value
 * first up to every value hand he can hold; the non-value share left replaces people's share (odds ratio) only as the
 * prior mean of his shown-bet record. A decision changes only from a fold to a call; identity is no input.
 */
import { describe, expect, it } from 'vitest';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { omahaPeoplePriorShare } from './HorseOmahaFacingBetPeoplePrior.js';
import {
  OMAHA_RIVER_LINE_HU_RATE,
  OMAHA_RIVER_LINE_PRIOR_OPPS,
  OMAHA_RIVER_LINE_RECORD_PEOPLE_RATE,
  OMAHA_RIVER_LINE_VALUE_BET_RATE,
  OMAHA_RIVER_LINE_VALUE_HELD,
  OMAHA_RIVER_LINE_VALUE_HELD_SE,
  omahaRiverLinePrior,
  omahaRiverLineSpotOf,
} from './HorseOmahaRiverLineFrequencyPrior.js';
import {
  decideRiverLine,
  RIVER_LINE_BASE,
  RIVER_LINE_CALLED,
  RIVER_LINE_ON,
  RIVER_LINE_RECEIPT,
  riverLineStates,
} from './HorseOmahaRiverLineFrequencyPrior.test-support.js';

const RIVER = {
  street: 'river' as const,
  potFrac: 0.75,
  isRaise: false,
  multiway: false,
  paid: 75,
  winnable: 175,
  rake: 0,
  twoStreet: false,
  record: null,
};
const kindOf = (d: { action?: unknown }): string => String(d.action);
const odds = (p: number): number => p / (1 - p);
/** a delayed river bluffer: he bets every river after a checked turn */
const BLUFFER = { bets: 60, opps: 60 };
/** an average person with a long record: people's rate */
const AVERAGE = { bets: 264, opps: 1000 };

describe('LAW: the checked-turn river line prior', () => {
  enableBrainTelemetry();

  it('shrinks his record to people by the measured pseudo-opportunities and reads its lower bound, value first', () => {
    const fP = OMAHA_RIVER_LINE_RECORD_PEOPLE_RATE;
    const K = OMAHA_RIVER_LINE_PRIOR_OPPS;
    const r = omahaRiverLinePrior(BLUFFER, 0.45)!;
    const rate = (60 + K * fP) / (60 + K);
    expect(r.rate).toBeCloseTo(rate, 12);
    expect(r.lower).toBeCloseTo(rate - 2 * Math.sqrt((rate * (1 - rate)) / (60 + K)), 12);
    const f0 = OMAHA_RIVER_LINE_HU_RATE;
    const line = (odds(f0) * odds(r.lower)) / odds(fP);
    expect(r.line).toBeCloseTo(line / (1 + line), 12);
    const held = OMAHA_RIVER_LINE_VALUE_HELD + 2 * OMAHA_RIVER_LINE_VALUE_HELD_SE;
    const v0 = OMAHA_RIVER_LINE_VALUE_BET_RATE;
    expect(r.q).toBeCloseTo(1 - Math.min(held, v0 + r.line - f0) / r.line, 12);
    expect(r.q0).toBeCloseTo(1 - v0 / f0, 12);
    expect(odds(r.nonValue)).toBeCloseTo((odds(0.45) * odds(r.q)) / odds(r.q0), 10);
    expect(r.nonValue).toBeGreaterThan(0.45);
  });

  it('an average person, a thin record, a record within the measured error, a malformed record or no people share: absent', () => {
    expect(omahaRiverLinePrior(null, 0.45)).toBeNull();
    expect(omahaRiverLinePrior(AVERAGE, 0.45)).toBeNull();
    // above people's rate but not by two standard errors
    expect(omahaRiverLinePrior({ bets: 12, opps: 22 }, 0.45)).toBeNull();
    // above people by the error, but every extra bet can still be value
    expect(omahaRiverLinePrior({ bets: 28, opps: 62 }, 0.45)).toBeNull();
    // a delayed bluffer seen only a few times
    expect(omahaRiverLinePrior({ bets: 8, opps: 8 }, 0.45)).toBeNull();
    expect(omahaRiverLinePrior({ bets: 0, opps: 0 }, 0.45)).toBeNull();
    expect(omahaRiverLinePrior({ bets: 9, opps: 5 }, 0.45)).toBeNull();
    expect(omahaRiverLinePrior(BLUFFER, null)).toBeNull();
  });

  it('the more often he bets the line, the larger the share; never below people', () => {
    let last = 0.45;
    for (const opps of [30, 60, 120, 400]) {
      const r = omahaRiverLinePrior({ bets: opps, opps }, 0.45)!;
      expect(r.nonValue).toBeGreaterThanOrEqual(last);
      last = r.nonValue;
    }
  });

  it('a line bluffer with no shown record is priced with more non-value; a long value-heavy shown record outweighs it', () => {
    const base = omahaPeoplePriorShare(RIVER)!;
    const line = omahaPeoplePriorShare({ ...RIVER, lineFrequency: BLUFFER })!;
    expect(line.share).toBeGreaterThan(base.share);
    const shown = { shown: 40, value: 34 };
    const longBase = omahaPeoplePriorShare({ ...RIVER, record: shown })!;
    const longLine = omahaPeoplePriorShare({ ...RIVER, record: shown, lineFrequency: BLUFFER })!;
    expect(longLine.share - longBase.share).toBeGreaterThan(0);
    expect(longLine.share - longBase.share).toBeLessThan((line.share - base.share) / 3);
  });

  it("without the line input, with an average record, on the turn or a raise, the price is today's exactly", () => {
    expect(omahaPeoplePriorShare({ ...RIVER, lineFrequency: null })).toEqual(
      omahaPeoplePriorShare(RIVER)
    );
    expect(omahaPeoplePriorShare({ ...RIVER, lineFrequency: AVERAGE })).toEqual(
      omahaPeoplePriorShare(RIVER)
    );
    const turn = { ...RIVER, street: 'turn' as const };
    expect(omahaPeoplePriorShare({ ...turn, lineFrequency: BLUFFER })).toEqual(
      omahaPeoplePriorShare(turn)
    );
    const raise = { ...RIVER, isRaise: true };
    expect(omahaPeoplePriorShare({ ...raise, lineFrequency: BLUFFER })).toEqual(
      omahaPeoplePriorShare(raise)
    );
  });

  it('reads PLO4 / PLO5 river bets in single-raised and limped pots whose turn checked through only', () => {
    const single = [
      { stage: 'preflop', seat: 1, action: 'raise', amount: 3 },
      { stage: 'preflop', seat: 2, action: 'call', amount: 2 },
      { stage: 'flop', seat: 2, action: 'bet', amount: 4 },
      { stage: 'flop', seat: 1, action: 'call', amount: 4 },
      { stage: 'turn', seat: 2, action: 'check', amount: 0 },
      { stage: 'turn', seat: 1, action: 'check', amount: 0 },
    ];
    const turnBet = [...single.slice(0, 4), { stage: 'turn', seat: 2, action: 'bet', amount: 6 }];
    const reraised = [
      ...single.slice(0, 1),
      { stage: 'preflop', seat: 2, action: 'raise', amount: 9 },
      ...single.slice(2),
    ];
    expect(omahaRiverLineSpotOf('plo5', 'river', false, single as never)).toBe(true);
    expect(omahaRiverLineSpotOf('plo4', 'river', false, single as never)).toBe(true);
    expect(omahaRiverLineSpotOf('plo5', 'river', false, turnBet as never)).toBe(false);
    expect(omahaRiverLineSpotOf('plo5', 'river', true, single as never)).toBe(false);
    expect(omahaRiverLineSpotOf('plo5', 'turn', false, single as never)).toBe(false);
    expect(omahaRiverLineSpotOf('plo6', 'river', false, single as never)).toBe(false);
    expect(omahaRiverLineSpotOf('nlh', 'river', false, single as never)).toBe(false);
    expect(omahaRiverLineSpotOf('plo5', 'river', false, reraised as never)).toBe(false);
  });

  const states = riverLineStates();

  it('on real river decisions: off, on with no record and on with an average record decide the same; with a line bluffer record only folds become calls, only after a checked turn', () => {
    let read = 0;
    let called = 0;
    let changed = 0;
    for (const s of states) {
      const off = kindOf(decideRiverLine(s, RIVER_LINE_BASE, false, BLUFFER));
      expect(kindOf(decideRiverLine(s, RIVER_LINE_ON, false, null))).toBe(off);
      expect(kindOf(decideRiverLine(s, RIVER_LINE_ON, false, AVERAGE))).toBe(off);
      const r = withDecisionFireScope(() => decideRiverLine(s, RIVER_LINE_ON, true, BLUFFER));
      const on = kindOf(r.value);
      if (r.fired.has(RIVER_LINE_RECEIPT)) {
        read++;
        expect(s.turnChecked).toBe(true);
      }
      if (r.fired.has(RIVER_LINE_CALLED)) called++;
      if (on !== off) {
        changed++;
        expect(off).toBe('fold');
        // a call of the whole stack is the engine's all_in; the option never raises (the verdict it adopts is a call)
        expect(['call', 'all_in']).toContain(on);
        if (on === 'all_in')
          expect(Number((r.value as { amount?: number }).amount ?? 0)).toBeLessThanOrEqual(
            s.player.stack + s.player.bet + 1e-9
          );
        expect(r.fired.has(RIVER_LINE_CALLED)).toBe(true);
        expect(s.pot === 'single' || s.pot === 'limped').toBe(true);
        expect(s.turnChecked).toBe(true);
      }
    }
    console.info(
      `[river line frequency] ${states.length} river states: read ${read}, called ${called}, changed ${changed}`
    );
    expect(read).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThanOrEqual(called);
  }, 300_000);

  it('without the people-measured prior the option changes nothing', () => {
    for (const s of states.slice(0, 40))
      expect(
        kindOf(
          decideRiverLine(
            s,
            { omahaRiverCheckedTurnBetReadsHisLineFrequency: true },
            false,
            BLUFFER
          )
        )
      ).toBe(kindOf(decideRiverLine(s, {}, false, BLUFFER)));
  }, 300_000);
});
