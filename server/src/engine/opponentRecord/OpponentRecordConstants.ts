/**
 * THE ONE OPPONENT RECORD's population constants (opponentRecordIsOnePerPlayer). Fitted on PEOPLE ONLY on a window
 * before any grade window by scripts/opponent-record-fit.ts and checked in as OpponentRecordConstants.json; the
 * version names the fit. Until the fit is checked in, the version is 'unfitted' and the law
 * anOpponentIsReadFromHisOneRecord refuses an ON grade (no decision may read unfitted constants).
 */
import type { RecordReadConstants } from './OpponentRecordRead.js';
import fitted from './OpponentRecordConstants.json' with { type: 'json' };

/**
 * SJ14 TOURNAMENT CARRY (fit 2026-12-05, l14-seatjoin/BUILD.md step 4; people only, has_human hands Oct 20 - Dec 3,
 * players with >= 30 hands in BOTH cash and tournament of the same game; within-person logit tournament minus cash, SE
 * across people). Verdict "TOO THIN" for the bar as a whole: only NLH (n 29 people) and PLO4 (n 13) VPIP and PFR are
 * measurable; PLO5 (n 3) and every other statistic are not, and read the WIDE prior (MODE_CARRY_WIDE, offset 0).
 * Where measured: w = the measured slope (his tournament deviation on his cash deviation) and the offset is shrunk
 * toward 0 by its own uncertainty, offset x d^2 / (d^2 + se^2):
 *   NLH  VPIP -0.955 +- 0.146 (slope 0.46) -> -0.933;  PFR -0.058 +- 0.186 (slope 0.44) -> -0.005
 *   PLO4 VPIP -0.592 +- 0.202 (slope 0.92) -> -0.530;  PFR +0.105 +- 0.279 (slope 0.21) -> +0.013
 */
const shrunk = (d: number, se: number): number =>
  Math.round(((d * d * d) / (d * d + se * se)) * 1000) / 1000;
export const OPPONENT_RECORD_MODE_CARRY: NonNullable<RecordReadConstants['modeCarry']> = {
  vpip: {
    nlh: { offset: shrunk(-0.955, 0.146), w: 0.46 },
    plo4: { offset: shrunk(-0.592, 0.202), w: 0.92 },
  },
  pfr: {
    nlh: { offset: shrunk(-0.058, 0.186), w: 0.44 },
    plo4: { offset: shrunk(0.105, 0.279), w: 0.21 },
  },
};

export const OPPONENT_RECORD_CONSTANTS: RecordReadConstants = {
  ...(fitted as RecordReadConstants),
  modeCarry: OPPONENT_RECORD_MODE_CARRY,
};
