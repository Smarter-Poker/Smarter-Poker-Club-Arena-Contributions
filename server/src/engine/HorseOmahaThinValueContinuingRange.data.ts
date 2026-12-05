/**
 * PEOPLE's answer to a HORSE's heads-up first wager on the flop and the turn, PLO4/PLO5 cash (one board, high only, no
 * bomb pot), public actions only: [fold, call, raise] of the person answering, per game | street | board high card
 * (low <= 9, mid T-J, high Q+; '*' = every board) | size band of the wager over the pot (OpponentHudProfile.hudBand:
 * s < 0.4, m < 0.75, l <= 1.1). Fitted 2026-10-27 to 2026-11-24T08:40 UTC (24372 people-present hands, 8129
 * wagers) by PLO-OWNER lead-12 worker VALUE2 (plo-lead7-01TLQer8/l12-value2/src/meas.mts), ending where the graded
 * replay window starts (Nov 24 08:40 UTC). Read only by HorseOmahaThinValueContinuingRange.ts
 * (omahaThinValueBetIsPricedOnContinuingRange, default OFF). No hidden card, no identity.
 */
export const OMAHA_THIN_VALUE_FIT = Object.freeze({
  from: '2026-10-27',
  to: '2026-11-24T08:40',
  hands: 24372,
  wagers: 8129,
});
export const OMAHA_THIN_VALUE_PEOPLE: Readonly<Record<string, readonly [number, number, number]>> =
  Object.freeze({
    'plo4|flop|*|l': [176, 212, 23],
    'plo4|flop|*|m': [233, 502, 68],
    'plo4|flop|*|s': [104, 415, 53],
    'plo4|flop|high|l': [104, 135, 8],
    'plo4|flop|high|m': [143, 271, 40],
    'plo4|flop|high|s': [60, 236, 31],
    'plo4|flop|low|l': [37, 40, 8],
    'plo4|flop|low|m': [44, 96, 12],
    'plo4|flop|low|s': [19, 94, 7],
    'plo4|flop|mid|l': [35, 37, 7],
    'plo4|flop|mid|m': [46, 135, 16],
    'plo4|flop|mid|s': [25, 85, 15],
    'plo4|turn|*|l': [207, 228, 34],
    'plo4|turn|*|m': [143, 370, 41],
    'plo4|turn|*|s': [80, 218, 41],
    'plo4|turn|high|l': [141, 164, 19],
    'plo4|turn|high|m': [95, 240, 28],
    'plo4|turn|high|s': [59, 148, 27],
    'plo4|turn|low|l': [22, 27, 8],
    'plo4|turn|low|m': [18, 49, 2],
    'plo4|turn|low|s': [6, 29, 2],
    'plo4|turn|mid|l': [44, 37, 7],
    'plo4|turn|mid|m': [30, 81, 11],
    'plo4|turn|mid|s': [15, 41, 12],
    'plo5|flop|*|l': [258, 257, 60],
    'plo5|flop|*|m': [333, 474, 98],
    'plo5|flop|*|s': [254, 869, 188],
    'plo5|flop|high|l': [144, 127, 23],
    'plo5|flop|high|m': [216, 259, 45],
    'plo5|flop|high|s': [197, 514, 87],
    'plo5|flop|low|l': [53, 62, 27],
    'plo5|flop|low|m': [58, 101, 25],
    'plo5|flop|low|s': [23, 159, 45],
    'plo5|flop|mid|l': [61, 68, 10],
    'plo5|flop|mid|m': [59, 114, 28],
    'plo5|flop|mid|s': [34, 196, 56],
    'plo5|turn|*|l': [481, 403, 34],
    'plo5|turn|*|m': [215, 375, 58],
    'plo5|turn|*|s': [144, 366, 114],
    'plo5|turn|high|l': [340, 268, 22],
    'plo5|turn|high|m': [149, 240, 37],
    'plo5|turn|high|s': [108, 249, 75],
    'plo5|turn|low|l': [61, 48, 7],
    'plo5|turn|low|m': [24, 50, 6],
    'plo5|turn|low|s': [12, 42, 12],
    'plo5|turn|mid|l': [80, 87, 5],
    'plo5|turn|mid|m': [42, 85, 15],
    'plo5|turn|mid|s': [24, 75, 27],
  });

/**
 * REALIZATION measured on people (same fit window and nodes: every Horse heads-up flop/turn decision with nothing to
 * call against a person, the Horse's own cards, realised chips from the decision on, after rake): [n, R, SE] per line |
 * game | street | position | '*', R the ratio of the mean realised chips to the price's equity share on that line:
 *   x  the check: realised / (e_all x P)
 *   f  the bet folded to: realised / P
 *   c  the bet called: (realised + B) / (e_c x (P + 2B))
 *   r  the bet raised: (realised + B) / (e_r x (P + 2B)), the Horse's own answers to the raise included
 * (plo-lead7-01TLQer8/l12-value2/src/calib.mts, realfit.py; 14,575 nodes, 9,593 hands).
 */
export const OMAHA_THIN_VALUE_REALIZATION: Readonly<
  Record<string, readonly [number, number, number]>
> = Object.freeze({
  'c|plo4|flop|ip|*': [505, 0.8755, 0.1152],
  'c|plo4|flop|oop|*': [624, 0.7555, 0.1154],
  'c|plo4|turn|ip|*': [322, 0.9366, 0.0722],
  'c|plo4|turn|oop|*': [494, 0.9418, 0.0726],
  'c|plo5|flop|ip|*': [1020, 1.2381, 0.0678],
  'c|plo5|flop|oop|*': [580, 0.964, 0.088],
  'c|plo5|turn|ip|*': [539, 0.9951, 0.0584],
  'c|plo5|turn|oop|*': [605, 0.9053, 0.0556],
  'f|plo4|flop|*|*': [513, 0.8665, 0.0057],
  'f|plo4|turn|*|*': [430, 0.9016, 0.0043],
  'f|plo5|flop|*|*': [845, 0.9523, 0.0016],
  'f|plo5|turn|*|*': [840, 0.9619, 0.0012],
  'r|plo4|flop|*|*': [144, 1.0214, 0.6185],
  'r|plo4|turn|*|*': [115, 1.0873, 0.6795],
  'r|plo5|flop|*|*': [346, 0.5758, 0.2493],
  'r|plo5|turn|*|*': [205, 0.9738, 0.3145],
  'x|plo4|flop|ip|*': [361, 1.1595, 0.1943],
  'x|plo4|flop|oop|*': [1020, 0.7542, 0.1496],
  'x|plo4|turn|ip|*': [274, 0.8564, 0.1238],
  'x|plo4|turn|oop|*': [691, 0.6102, 0.0889],
  'x|plo5|flop|ip|*': [567, 0.8563, 0.1154],
  'x|plo5|flop|oop|*': [1799, 0.7521, 0.0826],
  'x|plo5|turn|ip|*': [622, 0.9806, 0.0763],
  'x|plo5|turn|oop|*': [1093, 0.6084, 0.0675],
});
