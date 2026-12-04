/**
 * THE SMARTER HUD: EVERY GAME THE ENGINE DEALS (2026-12-03, lane ENGINE-GAMES).
 *
 * The engine deals nine rulesets (server/src/types.ts GameVariant): nlh, plo4, plo5, plo6, plo8 (pot-limit Omaha
 * hi-lo, four cards), pineapple, short_deck, flh (fixed-limit Hold'em) and flo8 (fixed-limit Omaha hi-lo). The
 * lifetime public profile (engine/opponentHud/OpponentHudProfile.ts, HUD_FAMILIES) is kept for three of them, plo4,
 * plo5 and nlh, and is the Horses' memory: it is NOT changed here. The other six are served from the player HUD's
 * OWN format profiles (PlayerHudFormatProfile.ts) and nothing else: these are the FORMAT-ONLY families.
 *
 * WHAT IS COUNTED FOR A FORMAT-ONLY FAMILY. Preflop only: VPIP, PFR, 3-Bet and Fold To 3-Bet (definitions in
 * PlayerHudFormatProfile.ts section A, counted by playerHudPreflopDeltas below), and in the tournament and spin
 * groups the short-stack set (section B, the same code every family uses). Nothing postflop and nothing at showdown
 * is counted, so nothing a split pot, a second board or a sixth hole card changes is read.
 *
 * WHY EACH GAME IS COUNTED CORRECTLY, OR REFUSED.
 *   limit betting (flh, flo8)  Every count is a preflop action word and whether a wager went above the standing bet
 *                              (a raise) or matched it (a call). The engine records a bet, raise or all-in as the
 *                              street total and a call as an increment, in limit as in no-limit, so the same test
 *                              reads both. A capped street only offers call or fold: still words this file knows.
 *   hi-lo split pots (plo8,    The split happens at showdown; no preflop count reads winners or the showdown list.
 *   flo8)
 *   six-card Omaha (plo6),     The number of hole cards is never read (no card is ever read).
 *   short deck, pineapple      Pineapple's 'discard' is a known word and is not a decision on the bet.
 *   bomb pots                  REFUSED ('bomb_pot'). Every seat antes and nobody has a preflop decision, so the hand
 *                              would add a hand to the profile's hand count (its confidence) and no evidence.
 *   multi-board hands          REFUSED ('multi_board', by the lifetime parser this module reuses for the row).
 *   an unknown preflop word    REFUSED ('unknown_action'): an action this file cannot read might be a raise, and a
 *                              raise read as nothing would count wrong.
 *   a variant the engine does  REFUSED ('unknown_variant').
 *   not deal
 * A refused hand changes nothing; the recorder counts each refusal by its reason (PlayerHudFormatStore counters
 * `gameRefusals`).
 *
 * THE ROW. The public fields are parsed by the lifetime parser itself (handRecordFromRow) over a view of the row
 * whose game_variant reads 'nlh', and the real family is put back on the record: one parser, so a format-only hand
 * reads exactly the fields (seat, user id, stack, actions, nodes, board, winners) a lifetime hand reads, and never a
 * card. The view is Object.create(row): nothing is copied and the row is not changed.
 *
 * ONE FORMULA FOR EVERY SEAT. No input here says what kind of player a seat is.
 */
import {
  handRecordFromRow,
  type HudCount,
  type HudHandDelta,
  type HudHandRecord,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import {
  isPlayerHudFormatOnlyFamily,
  playerHudFamilyForVariant,
  type PlayerHudFamily,
} from './PlayerHudFamilies.js';

export {
  PLAYER_HUD_FAMILIES,
  PLAYER_HUD_FORMAT_ONLY_FAMILIES,
  isPlayerHudFamily,
  isPlayerHudFormatOnlyFamily,
  playerHudFamilyForVariant,
  type PlayerHudFamily,
  type PlayerHudFormatOnlyFamily,
} from './PlayerHudFamilies.js';

/** The public hand record of any served family (the lifetime record's shape, with the wider family). */
export type PlayerHudHandRecord = Omit<HudHandRecord, 'family'> & { family: PlayerHudFamily };

/** Why a hand of a format-only family was not counted (closed set; counted by the recorder). */
export type PlayerHudGameRefusal =
  | 'unknown_variant'
  | 'bomb_pot'
  | 'multi_board'
  | 'unknown_action'
  | 'bad_row';
export const PLAYER_HUD_GAME_REFUSALS: readonly PlayerHudGameRefusal[] = Object.freeze([
  'unknown_variant',
  'bomb_pot',
  'multi_board',
  'unknown_action',
  'bad_row',
]);

const FORCED = new Set(['sb', 'bb', 'blind', 'straddle', 'post', 'kill_blind']);
const NOT_A_DECISION = new Set(['ante', 'bomb_ante', 'return', 'discard']);
const DECISIONS = new Set(['fold', 'check', 'call', 'bet', 'raise', 'all_in']);
/** every preflop action word this module can read */
export const PLAYER_HUD_KNOWN_PREFLOP_WORDS: readonly string[] = Object.freeze([
  ...FORCED,
  ...NOT_A_DECISION,
  ...DECISIONS,
]);

const obj = (x: unknown): Record<string, unknown> | null =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;

/**
 * A hand_history row of a FORMAT-ONLY family to its public record, or why it is refused (see the header). A row of
 * a lifetime family (plo4, plo5, nlh) is not this function's: it answers 'unknown_variant', and the lifetime parser
 * reads it.
 */
export function playerHudFormatOnlyRecordFromRow(
  row: unknown
): PlayerHudHandRecord | PlayerHudGameRefusal {
  const r = obj(row);
  if (!r) return 'bad_row';
  const family = playerHudFamilyForVariant(r.game_variant);
  if (!family || !isPlayerHudFormatOnlyFamily(family)) return 'unknown_variant';
  if (r.bomb_pot !== null && r.bomb_pot !== undefined && r.bomb_pot !== false) {
    // a multi-board bomb pot is refused as multi-board (the stronger reason), any other bomb pot as a bomb pot
    const bomb = obj(r.bomb_pot);
    const boards = bomb ? Number(bomb.board_count ?? 1) : 1;
    return Number.isFinite(boards) && boards > 1 ? 'multi_board' : 'bomb_pot';
  }
  const view = Object.create(r) as Record<string, unknown>;
  view.game_variant = 'nlh';
  const parsed = handRecordFromRow(view);
  if (typeof parsed === 'string') return parsed === 'multi_board' ? 'multi_board' : 'bad_row';
  for (const a of parsed.actions) {
    if (a.stage !== 'preflop') break;
    if (a.action === 'bomb_ante') return 'bomb_pot';
    if (!a.dead && !PLAYER_HUD_KNOWN_PREFLOP_WORDS.includes(a.action)) return 'unknown_action';
  }
  return { ...parsed, family };
}

/**
 * The four base statistics of one hand (PlayerHudFormatProfile.ts section A) for every dealt player, in the
 * lifetime extraction's shape (stat ids 'pf.vpip', 'pf.pfr', 'pf.3bet', 'pf.f3bet') so the format profile's own
 * code takes them unchanged. Pure. Used for the format-only families, which have no lifetime extraction.
 */
export function playerHudPreflopDeltas(rec: PlayerHudHandRecord): HudHandDelta[] {
  const userOf = new Map(rec.seats.map((s) => [s.seat, s.userId]));
  interface S {
    committed: number;
    folded: boolean;
    decided: boolean;
    called: boolean;
    raised: boolean;
    threeBetOpp: boolean;
    threeBetHit: boolean;
    f3Opp: boolean;
    f3Hit: boolean;
  }
  const state = new Map<string, S>();
  for (const s of rec.seats)
    if (!state.has(s.userId))
      state.set(s.userId, {
        committed: 0,
        folded: false,
        decided: false,
        called: false,
        raised: false,
        threeBetOpp: false,
        threeBetHit: false,
        f3Opp: false,
        f3Hit: false,
      });
  let currentBet = 0;
  let level = 0;
  let firstRaiser: string | null = null;
  let lastRaiser: string | null = null;
  for (const a of rec.actions) {
    if (a.stage !== 'preflop') break;
    if (a.dead || NOT_A_DECISION.has(a.action)) continue;
    const user = userOf.get(a.seat);
    const st = user ? state.get(user) : undefined;
    const amt = Math.max(0, a.amount);
    if (FORCED.has(a.action)) {
      if (st) {
        st.committed += amt;
        currentBet = Math.max(currentBet, st.committed);
      }
      continue;
    }
    if (!user || !st || st.folded || !DECISIONS.has(a.action)) continue;
    const betBefore = a.node ? a.node.currentBet : currentBet;
    const committedBefore =
      a.node && a.node.streetCommitted !== null ? a.node.streetCommitted : st.committed;
    let raiseTo = committedBefore;
    let code: 'f' | 'k' | 'c' | 'r';
    if (a.action === 'fold') code = 'f';
    else if (a.action === 'check') code = 'k';
    else if (a.action === 'call') {
      code = 'c';
      raiseTo = committedBefore + amt;
    } else {
      // bet, raise, all_in: the street total
      raiseTo = amt;
      code = raiseTo > betBefore + 1e-9 ? 'r' : 'c';
    }
    st.decided = true;
    if (code === 'c') st.called = true;
    if (code === 'r') st.raised = true;
    if (!st.threeBetOpp && level === 1 && lastRaiser !== user) {
      st.threeBetOpp = true;
      st.threeBetHit = code === 'r';
    }
    if (!st.f3Opp && firstRaiser === user && level === 2 && lastRaiser !== user) {
      st.f3Opp = true;
      st.f3Hit = code === 'f';
    }
    if (code === 'r') {
      level += 1;
      if (level === 1) firstRaiser = user;
      lastRaiser = user;
    }
    if (code === 'f') st.folded = true;
    st.committed = Math.max(st.committed, raiseTo);
    currentBet = Math.max(currentBet, raiseTo, a.node ? a.node.currentBet : 0);
  }
  const out: HudHandDelta[] = [];
  for (const [user, st] of state) {
    const stats = new Map<string, HudCount>();
    if (st.decided) {
      stats.set('pf.vpip', [1, st.called || st.raised ? 1 : 0]);
      stats.set('pf.pfr', [1, st.raised ? 1 : 0]);
    }
    if (st.threeBetOpp) stats.set('pf.3bet', [1, st.threeBetHit ? 1 : 0]);
    if (st.f3Opp) stats.set('pf.f3bet', [1, st.f3Hit ? 1 : 0]);
    out.push({ user, stats, instances: [], shown: 0, won: 0 });
  }
  return out;
}
