/**
 * PEOPLE'S HOLD'EM BLUFF SHARES, VERSION 2 OF THE PEOPLE SEAT'S DATA (measured 2026-12-05). The share of people's
 * postflop wagers that were made with no made hand, as far as shown cards can tell, with a LOW and a HIGH bound per
 * street and node type. Played by the people opponent's two bluff variants (PeopleHoldemOpponent.ts:
 * `probe people-bluff-low nlh`, `probe people-bluff-high nlh`). Version 1 (PeopleHoldemFrequencies.v1.ts) is not
 * replaced: it still answers how often the seat folds, calls and wagers, in every variant. GENERATED from one
 * read-only measurement of production; do not edit by hand: measure again with the statement named in `source` and
 * write a new version file beside this one.
 *
 * Aggregates only: counts of wagers. No card, no hand id and no person id is recorded here or was kept.
 *
 * WHY. Version 1 plays the measured frequencies as strength thresholds, so every wager the seat makes is one of its
 * strongest hands. A Horse that checks a strong hand is paid when the opponent then bets a worse one, and a seat that
 * only bets its best hands under-pays that check: on 2026-12-05 the priced slowplay chose "check" 0 times in 124
 * heads-up priced spots against it, for every version graded. People bet worse hands too.
 *
 * WHAT A BLUFF IS (fixed before the measurement, DEFINITION.md, hash in `source`): the maker's two hole cards add no
 * pair or better to what the board shows at the time of the wager (a draw with no made hand counts; any pair made
 * with a hole card does not).
 *
 * WHAT CAN BE SEEN. Cards are known only when the wager was called down and shown (hand_history.hole_cards holds
 * shown cards only; nobody's folded cards were read). So:
 *   LOW  = bluffs / shown: the share if bluffs and value wagers are shown equally often. Close to unbiased for a
 *          called river bet (the caller cannot see the cards); a lower bound because bluffs are chosen where folds
 *          are likelier, and on the flop and turn are given up before showdown more often than made hands.
 *   HIGH = 1 - (shown - bluffs) / wagers: every wager whose cards never showed is taken to be a bluff. The ceiling.
 *   Each is taken with everyone and with the cell's most-shown person removed: LOW is the smaller, HIGH the larger.
 * The truth lies between the two; a grade reads both variants separately.
 *
 * cells: key = street.node -> [wagers, people, foldedOut, shown, peopleShown, bluffs, bluffsNoDraw, bluffsOrWeakPair,
 *                              topWagers, topShown, topBluffs]
 *   node: bet_checked_to (nothing to call, no wager yet on the street, a check before it), bet_first (the same, no
 *   check before it), raise (raising the street's first wager). foldedOut = every other player folded at once.
 *   bluffsNoDraw / bluffsOrWeakPair are description (DEFINITION.md); top* = the person with the most shown wagers.
 * bounds: key -> [LOW, HIGH], three decimals, equal to peopleHoldemBluffBounds(cells[key]) (a test holds them equal).
 */
export const PEOPLE_HOLDEM_BLUFF_SHARES_V2 = Object.freeze({
  version: 'people-holdem-bluff-v2-20261205',
  /** the frequency table the seat keeps playing; this file adds hand selection only */
  frequencies: 'people-holdem-v1-20261201',
  source: Object.freeze({
    database:
      'production public.hand_history (actions[].publicNode, community_cards, hole_cards = cards shown at showdown), read-only',
    windowStartUtc: '2026-10-19T00:00:00Z',
    windowEndUtc: '2026-12-05T22:00:00Z',
    scope:
      "game_variant nlh, cash (tournament_id is null), has_human, single board, no bomb pot, every voluntary action carries a publicNode; a person = profiles.is_horse is not true; wagers of origin 'player' or 'pre_action' on the flop, turn and river",
    hands: 16015,
    people: 100,
    measuredAt: '2026-12-05 4:00 PM America/Chicago',
    query: 'scripts/sql/people-holdem-bluff-shares.sql',
    querySha256: '5f562807d65cbec6468f36a3f5a409798c848dde93c648117fc6db377eed7566',
    definition:
      '/Volumes/SmarterWork/agent-work/extreme-capacity/hd-01TLQer9/grade-runs/peoplebluff/DEFINITION.md',
    definitionSha256: '51ac9004dd4c1891aa4e7f710bdb63a06aa38c867f86b1b4a582616ee02f1e84',
    evidence:
      '/Volumes/SmarterWork/agent-work/extreme-capacity/hd-01TLQer9/grade-runs/peoplebluff/measure/bluff-shares.out.csv',
    evidenceSha256: '431d4dd881b0b9d318094d478b67c12d462bd031e1709556b7c7dd905301582c',
  }),
  /** a cell with fewer shown wagers than this would not be pinned by itself (none is that thin in this version) */
  minShown: 30,
  cells: Object.freeze({
    'flop.bet_checked_to': [685, 56, 302, 149, 35, 31, 19, 47, 105, 28, 7],
    'flop.bet_first': [304, 51, 109, 95, 38, 25, 13, 33, 33, 11, 3],
    'flop.raise': [180, 44, 64, 72, 31, 16, 7, 20, 39, 6, 1],
    'turn.bet_checked_to': [386, 48, 197, 108, 33, 17, 6, 28, 40, 14, 1],
    'turn.bet_first': [398, 54, 141, 166, 47, 37, 16, 50, 47, 28, 3],
    'turn.raise': [113, 30, 39, 53, 23, 11, 6, 11, 31, 8, 2],
    'river.bet_checked_to': [236, 40, 130, 102, 36, 26, 26, 28, 31, 17, 0],
    'river.bet_first': [351, 52, 193, 148, 44, 36, 36, 43, 35, 21, 3],
    'river.raise': [63, 26, 15, 46, 23, 2, 2, 2, 15, 11, 0],
  } as Record<string, readonly number[]>),
  bounds: Object.freeze({
    'flop.bet_checked_to': [0.198, 0.833],
    'flop.bet_first': [0.262, 0.771],
    'flop.raise': [0.222, 0.689],
    'turn.bet_checked_to': [0.157, 0.775],
    'turn.bet_first': [0.223, 0.704],
    'turn.raise': [0.2, 0.628],
    'river.bet_checked_to': [0.255, 0.712],
    'river.bet_first': [0.243, 0.703],
    'river.raise': [0.043, 0.313],
  } as Record<string, readonly [number, number]>),
});

/** LOW and HIGH of one cell's counts, by the arithmetic in the header (three decimals). */
export function peopleHoldemBluffBounds(c: readonly number[]): [number, number] {
  const [wagers, , , shown, , bluffs, , , topWagers, topShown, topBluffs] = c as number[];
  const low = (b: number, k: number) => (k > 0 ? b / k : 0);
  const high = (b: number, k: number, n: number) => (n > 0 ? 1 - (k - b) / n : 0);
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return [
    r3(Math.min(low(bluffs!, shown!), low(bluffs! - topBluffs!, shown! - topShown!))),
    r3(
      Math.max(
        high(bluffs!, shown!, wagers!),
        high(bluffs! - topBluffs!, shown! - topShown!, wagers! - topWagers!)
      )
    ),
  ];
}
