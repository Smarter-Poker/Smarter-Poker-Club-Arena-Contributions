/**
 * PEOPLE'S HOLD'EM FREQUENCIES, VERSION 1 (measured 2026-12-01). The table the grading harness's people opponent
 * plays (PeopleHoldemOpponent.ts). GENERATED from one read-only measurement of production; do not edit by hand:
 * re-measure with the two statements named in `source` and write a new version file beside this one.
 *
 * Aggregates only: counts of decisions. No card, no hand id and no person id is recorded here or was kept.
 *
 * cells: key = family.street[.key1[.key2[.key3]]] -> [n, people, topN, folds, raises]
 *   n = decisions of people in the cell; people = distinct people; topN = decisions of the cell's most active person;
 *   folds / raises = how many of the n were a fold / a wager (a bet or a raise); the rest checked or called.
 *   A key with fewer parts is the same decisions pooled over the parts left out (the fallback levels).
 * families:
 *   unbet         postflop, nothing to call, no wager yet on the street: check or bet.
 *                 key1 = who made the last wager of the street before (SELF, OTHER, N = nobody),
 *                 key2 = first (nobody has checked before the person) | checked_to, key3 = hu (2 players live) | mw.
 *   face_bet      postflop, facing the street's first wager: key1 = its size as a share of the pot before it
 *                 (small <= 0.4, medium <= 0.7, large), key2 = hu | mw.
 *   face_raise    postflop, facing a raise (two or more wagers on the street): key1 = hu | mw.
 *   pre_first_in  preflop, no raise and no caller yet, chips to call: key1 = hu (2 dealt) | ring,
 *                 ring key2 = sb (one seat left to act behind) | button (two) | early (three or more).
 *   pre_limped    preflop, no raise, at least one caller, chips to call. key1 = hu | ring.
 *   pre_option    preflop, no raise, nothing to call (the big blind's option): check or raise. key1 = hu | ring.
 *   pre_face_open preflop, facing exactly one raise: fold, call or re-raise. key1 = hu | ring.
 *   pre_face_3bet preflop, facing two or more raises.
 * sizes: the wagers people made, as 20 quantile midpoints (2.5% .. 97.5%):
 *   bet.<street> = first wager of a postflop street / the pot before it; raise.<street> = raise-to / the bet faced;
 *   open.preflop = raise-to / the big blind (no raise before); threebet.preflop = raise-to / the raise faced.
 */
export const PEOPLE_HOLDEM_FREQUENCIES_V1 = Object.freeze({
  version: 'people-holdem-v1-20261201',
  source: Object.freeze({
    database: 'production public.hand_history (actions[].publicNode), read-only',
    windowStartUtc: '2026-10-19T00:00:00Z',
    windowEndUtc: '2026-12-01T11:00:00Z',
    scope:
      "game_variant nlh, cash (tournament_id is null), has_human, single board, no bomb pot, every voluntary action carries a publicNode; a person = profiles.is_horse is not true; decisions of origin 'player' or 'pre_action' (clock-forced and unknown-origin actions are not decisions)",
    hands: 14141,
    people: 87,
    decisions: 26750,
    measuredAt: '2026-12-01 9:25 AM America/Chicago',
    ratesQuery: 'scripts/sql/people-holdem-frequencies-rates.sql',
    sizesQuery: 'scripts/sql/people-holdem-frequencies-sizes.sql',
  }),
  /** a cell with fewer decisions than this is not played: the next wider level is (down to the street's pooled figure) */
  minCellN: 30,
  cells: Object.freeze({
    'face_bet.flop': [2062, 59, 309, 947, 152],
    'face_bet.flop.large': [285, 48, 59, 182, 4],
    'face_bet.flop.large.hu': [190, 39, 36, 118, 3],
    'face_bet.flop.large.mw': [95, 31, 23, 64, 1],
    'face_bet.flop.medium': [811, 54, 116, 382, 64],
    'face_bet.flop.medium.hu': [599, 52, 89, 254, 54],
    'face_bet.flop.medium.mw': [212, 39, 38, 128, 10],
    'face_bet.flop.small': [966, 54, 148, 383, 84],
    'face_bet.flop.small.hu': [704, 52, 110, 248, 65],
    'face_bet.flop.small.mw': [262, 43, 54, 135, 19],
    'face_bet.river': [644, 50, 93, 343, 53],
    'face_bet.river.large': [251, 40, 41, 147, 21],
    'face_bet.river.large.hu': [230, 39, 38, 133, 20],
    'face_bet.river.large.mw': [21, 14, 4, 14, 1],
    'face_bet.river.medium': [264, 42, 36, 135, 21],
    'face_bet.river.medium.hu': [240, 40, 32, 116, 20],
    'face_bet.river.medium.mw': [24, 14, 4, 19, 1],
    'face_bet.river.small': [129, 36, 21, 61, 11],
    'face_bet.river.small.hu': [113, 34, 16, 46, 11],
    'face_bet.river.small.mw': [16, 11, 5, 15, 0],
    'face_bet.turn': [1166, 55, 175, 519, 87],
    'face_bet.turn.large': [311, 46, 51, 174, 16],
    'face_bet.turn.large.hu': [255, 40, 40, 134, 13],
    'face_bet.turn.large.mw': [56, 29, 11, 40, 3],
    'face_bet.turn.medium': [539, 48, 73, 231, 37],
    'face_bet.turn.medium.hu': [451, 44, 55, 178, 34],
    'face_bet.turn.medium.mw': [88, 28, 18, 53, 3],
    'face_bet.turn.small': [316, 43, 51, 114, 34],
    'face_bet.turn.small.hu': [254, 41, 37, 77, 29],
    'face_bet.turn.small.mw': [62, 22, 16, 37, 5],
    'face_raise.flop': [92, 30, 17, 48, 15],
    'face_raise.flop.hu': [81, 25, 15, 40, 14],
    'face_raise.flop.mw': [11, 9, 2, 8, 1],
    'face_raise.river': [33, 17, 6, 14, 5],
    'face_raise.river.hu': [30, 15, 6, 11, 5],
    'face_raise.river.mw': [3, 3, 1, 3, 0],
    'face_raise.turn': [75, 32, 9, 39, 9],
    'face_raise.turn.hu': [66, 31, 7, 32, 9],
    'face_raise.turn.mw': [9, 6, 4, 7, 0],
    'pre_face_3bet.preflop': [1289, 56, 281, 886, 62],
    'pre_face_open.preflop': [7211, 59, 1303, 3814, 426],
    'pre_face_open.preflop.hu': [99, 21, 13, 45, 10],
    'pre_face_open.preflop.ring': [7112, 58, 1300, 3769, 416],
    'pre_first_in.preflop': [6309, 86, 1432, 3722, 1206],
    'pre_first_in.preflop.hu': [420, 46, 16, 336, 35],
    'pre_first_in.preflop.ring': [5889, 59, 1426, 3386, 1171],
    'pre_first_in.preflop.ring.button': [1196, 52, 323, 655, 344],
    'pre_first_in.preflop.ring.early': [4189, 57, 1152, 2532, 748],
    'pre_first_in.preflop.ring.sb': [504, 46, 100, 199, 79],
    'pre_limped.preflop': [179, 14, 57, 96, 33],
    'pre_limped.preflop.ring': [179, 14, 57, 96, 33],
    'pre_option.preflop': [175, 43, 24, 0, 35],
    'pre_option.preflop.hu': [7, 6, 2, 0, 2],
    'pre_option.preflop.ring': [168, 41, 24, 0, 33],
    'unbet.flop': [3588, 60, 585, 0, 835],
    'unbet.flop.N': [410, 49, 64, 0, 119],
    'unbet.flop.N.checked_to': [212, 38, 35, 0, 74],
    'unbet.flop.N.checked_to.hu': [198, 37, 35, 0, 69],
    'unbet.flop.N.checked_to.mw': [14, 8, 3, 0, 5],
    'unbet.flop.N.first': [198, 37, 52, 0, 45],
    'unbet.flop.N.first.hu': [188, 37, 49, 0, 44],
    'unbet.flop.N.first.mw': [10, 6, 3, 0, 1],
    'unbet.flop.OTHER': [2443, 60, 406, 0, 249],
    'unbet.flop.OTHER.checked_to': [815, 53, 145, 0, 155],
    'unbet.flop.OTHER.checked_to.hu': [284, 46, 34, 0, 61],
    'unbet.flop.OTHER.checked_to.mw': [531, 49, 111, 0, 94],
    'unbet.flop.OTHER.first': [1628, 58, 261, 0, 94],
    'unbet.flop.OTHER.first.hu': [1112, 56, 169, 0, 72],
    'unbet.flop.OTHER.first.mw': [516, 48, 103, 0, 22],
    'unbet.flop.SELF': [735, 49, 194, 0, 467],
    'unbet.flop.SELF.checked_to': [565, 42, 163, 0, 356],
    'unbet.flop.SELF.checked_to.hu': [415, 37, 106, 0, 285],
    'unbet.flop.SELF.checked_to.mw': [150, 35, 57, 0, 71],
    'unbet.flop.SELF.first': [170, 36, 31, 0, 111],
    'unbet.flop.SELF.first.hu': [156, 34, 29, 0, 105],
    'unbet.flop.SELF.first.mw': [14, 12, 2, 0, 6],
    'unbet.river': [1599, 57, 245, 0, 510],
    'unbet.river.N': [911, 53, 155, 0, 265],
    'unbet.river.N.checked_to': [411, 46, 74, 0, 99],
    'unbet.river.N.checked_to.hu': [276, 42, 48, 0, 67],
    'unbet.river.N.checked_to.mw': [135, 33, 34, 0, 32],
    'unbet.river.N.first': [500, 52, 81, 0, 166],
    'unbet.river.N.first.hu': [415, 50, 65, 0, 147],
    'unbet.river.N.first.mw': [85, 26, 18, 0, 19],
    'unbet.river.OTHER': [361, 44, 70, 0, 58],
    'unbet.river.OTHER.checked_to': [99, 33, 14, 0, 30],
    'unbet.river.OTHER.checked_to.hu': [96, 33, 13, 0, 30],
    'unbet.river.OTHER.checked_to.mw': [3, 3, 1, 0, 0],
    'unbet.river.OTHER.first': [262, 37, 58, 0, 28],
    'unbet.river.OTHER.first.hu': [249, 36, 54, 0, 28],
    'unbet.river.OTHER.first.mw': [13, 8, 4, 0, 0],
    'unbet.river.SELF': [327, 43, 50, 0, 187],
    'unbet.river.SELF.checked_to': [141, 32, 18, 0, 76],
    'unbet.river.SELF.checked_to.hu': [134, 32, 17, 0, 72],
    'unbet.river.SELF.checked_to.mw': [7, 7, 1, 0, 4],
    'unbet.river.SELF.first': [186, 40, 32, 0, 111],
    'unbet.river.SELF.first.hu': [178, 39, 32, 0, 107],
    'unbet.river.SELF.first.mw': [8, 7, 2, 0, 4],
    'unbet.turn': [2276, 58, 332, 0, 686],
    'unbet.turn.N': [1067, 53, 163, 0, 326],
    'unbet.turn.N.checked_to': [447, 48, 69, 0, 131],
    'unbet.turn.N.checked_to.hu': [246, 42, 30, 0, 85],
    'unbet.turn.N.checked_to.mw': [201, 39, 40, 0, 46],
    'unbet.turn.N.first': [620, 48, 101, 0, 195],
    'unbet.turn.N.first.hu': [415, 46, 60, 0, 134],
    'unbet.turn.N.first.mw': [205, 38, 41, 0, 61],
    'unbet.turn.OTHER': [757, 51, 124, 0, 100],
    'unbet.turn.OTHER.checked_to': [172, 37, 25, 0, 63],
    'unbet.turn.OTHER.checked_to.hu': [143, 34, 22, 0, 61],
    'unbet.turn.OTHER.checked_to.mw': [29, 15, 7, 0, 2],
    'unbet.turn.OTHER.first': [585, 50, 99, 0, 37],
    'unbet.turn.OTHER.first.hu': [536, 48, 92, 0, 33],
    'unbet.turn.OTHER.first.mw': [49, 24, 10, 0, 4],
    'unbet.turn.SELF': [452, 51, 76, 0, 260],
    'unbet.turn.SELF.checked_to': [282, 41, 50, 0, 150],
    'unbet.turn.SELF.checked_to.hu': [261, 40, 48, 0, 139],
    'unbet.turn.SELF.checked_to.mw': [21, 13, 5, 0, 11],
    'unbet.turn.SELF.first': [170, 41, 26, 0, 110],
    'unbet.turn.SELF.first.hu': [163, 41, 26, 0, 104],
    'unbet.turn.SELF.first.mw': [7, 4, 3, 0, 6],
  } as Readonly<Record<string, readonly [number, number, number, number, number]>>),
  sizes: Object.freeze({
    'bet.flop': {
      n: 835,
      people: 56,
      topN: 135,
      jams: 38,
      mean: 0.6557,
      median: 0.5294,
      q: [
        0.1314, 0.2381, 0.3315, 0.3418, 0.3636, 0.4, 0.4615, 0.5, 0.5007, 0.52, 0.5333, 0.5385,
        0.5564, 0.638, 0.75, 0.7692, 0.8, 1.0, 1.0, 1.6803,
      ],
    },
    'bet.river': {
      n: 510,
      people: 50,
      topN: 65,
      jams: 50,
      mean: 0.7401,
      median: 0.5462,
      q: [
        0.0702, 0.1538, 0.2276, 0.3302, 0.3459, 0.3932, 0.5, 0.5055, 0.5128, 0.5263, 0.5893, 0.75,
        0.7554, 0.7692, 0.7937, 0.9974, 1.0, 1.0, 1.0266, 2.5084,
      ],
    },
    'bet.turn': {
      n: 686,
      people: 52,
      topN: 86,
      jams: 44,
      mean: 0.6749,
      median: 0.5263,
      q: [
        0.1053, 0.2175, 0.3077, 0.3333, 0.3587, 0.4045, 0.5, 0.5, 0.5111, 0.52, 0.5385, 0.5894,
        0.6936, 0.7547, 0.7692, 0.8031, 0.9572, 1.0, 1.0, 1.365,
      ],
    },
    'open.preflop': {
      n: 1239,
      people: 52,
      topN: 359,
      jams: 29,
      mean: 4.6387,
      median: 3.0,
      q: [
        2.0, 2.0, 2.0, 2.5, 2.5, 2.5, 2.5, 3.0, 3.0, 3.0, 3.0, 3.0, 3.0, 3.5, 3.5, 4.0, 4.0, 4.0,
        4.0, 8.867,
      ],
    },
    'raise.flop': {
      n: 152,
      people: 38,
      topN: 29,
      jams: 33,
      mean: 3.9917,
      median: 3.0,
      q: [
        1.4791, 2.0, 2.0, 2.0, 2.0189, 2.2989, 2.5, 2.6892, 2.9455, 3.0, 3.0156, 3.2903, 3.5, 4.0,
        4.0, 4.48, 5.1821, 6.3962, 7.2779, 9.3004,
      ],
    },
    'raise.river': {
      n: 53,
      people: 24,
      topN: 14,
      jams: 15,
      mean: 3.2584,
      median: 2.9412,
      q: [
        1.1016, 1.1717, 1.2625, 1.6346, 2.0, 2.0034, 2.033, 2.2515, 2.7059, 2.8852, 2.9731, 3.0,
        3.0, 3.4609, 3.5, 3.5, 3.5011, 3.8191, 4.0, 10.7921,
      ],
    },
    'raise.turn': {
      n: 87,
      people: 27,
      topN: 19,
      jams: 29,
      mean: 3.3098,
      median: 2.8351,
      q: [
        1.0625, 1.5925, 2.0, 2.0052, 2.0153, 2.1752, 2.4047, 2.5, 2.6241, 2.7235, 2.9258, 3.0, 3.0,
        3.1552, 3.3625, 3.5315, 4.0, 4.6272, 5.7073, 11.3011,
      ],
    },
    'threebet.preflop': {
      n: 426,
      people: 51,
      topN: 49,
      jams: 72,
      mean: 5.5715,
      median: 3.5,
      q: [
        1.6429, 1.7382, 2.1421, 2.4286, 2.5161, 2.8562, 3.0, 3.0, 3.3155, 3.5, 3.5, 3.7911, 4.0,
        4.0, 4.0, 4.0, 4.4316, 6.5152, 11.9313, 25.6619,
      ],
    },
  } as Readonly<
    Record<
      string,
      Readonly<{
        n: number;
        people: number;
        topN: number;
        jams: number;
        mean: number;
        median: number;
        q: readonly number[];
      }>
    >
  >),
});
