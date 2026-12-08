/**
 * WHAT ONE PLAYER'S HEADS-UP RIVER FIRST BETS TURNED OUT TO BE IN NO-LIMIT HOLD'EM CASH (PLO-OWNER lead-9, lane
 * nlof2, 2026-11-27). The Hold'em counterpart of HorseOmahaBetRead, read by holdemRiverFacingBetPriorIsPeopleMeasured
 * (default OFF) as the FIRST step of its evidence order: the bettor's own record -> people's measured cell ->
 * equilibrium.
 *
 * WHY SHOWN BETS AND NOT HOW OFTEN HE BETS. The option's first build read his record of HOW OFTEN he bets an unopened
 * river and failed its grade: a player who bets the river more often than people do may be bluffing more or betting
 * thinner value, and a frequency cannot tell the two apart (the Horses themselves bet more rivers than people, with
 * value). What his called river bets WERE tells them apart, and production shows every called river bettor (136 of
 * 136 called heads-up river first bets by people in cash, 30 days), so the shown sample of river bets carries no muck
 * bias.
 *
 * WHAT IS KEPT, per player (one rule for every player, person or Horse; nothing here knows which he is): for the
 * FIRST bet of a river with two players live, in NLH cash (table and Lightning together), one board, no bomb pot: a
 * count by his line (b: he made the last wager of the turn; c: the other player did; x: the turn was checked
 * through), the size of the bet (four cells of the pot before it) and the REGION of the hand he showed: where it
 * stood among every other two-card holding on that board (the share it beats, ties half), cut at the floors the
 * people table uses. A hand he mucked at the showdown is counted in the table's mucked region, the lower middle (it
 * lost a showdown: it is not counted as air and it is not value). A bet that won without a showdown
 * adds nothing: its cards were never seen.
 *
 * PUBLIC ONLY. Cards enter only from a showdown reveal (hand_history.hole_cards, which stores revealed holdings only,
 * or the live completed-hand observation's shown holdings, filled from the same reveal), and only for a player the
 * showdown lists as not mucked. A folded or mucked hand never enters.
 *
 * THE TURN STAB (kept for a turn facing-bet piece that is NOT shipped: graded 2026-11-27 it failed its delayed-stab
 * bluffer bar; no decision reads it). The same count is kept for the FIRST
 * bet of a turn with two players live after a flop nobody bet, by size and the region his hand stood in ON THE TURN
 * (the four-card board). Before the river the shown sample alone over-states value (a called turn bet is shown only if
 * the hand reaches a showdown), so the bets the public record marks as not value are counted too, exactly as the
 * people table counts them: he reached the showdown and mucked (lower middle), or he gave the hand up (nobody raised
 * his turn bet, he checked the river and then folded to a bet: bottom). Still no unshown card: a hidden bet enters by
 * its public outcome only.
 *
 * A MUCKED TURN STAB (lane nlt, 2026-11-28, read by holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced): when the winning
 * hand was shown, the showdown says more than "lower middle": his hand LOST to the shown winner on the final board. It
 * is counted over the turn regions of every holding that loses to the shown winning hand, each such holding alike
 * (fractional counts); the mucked cards are never read. With no shown winner it stays lower middle.
 *
 * HIS RIVER AFTER A CALLED STAB (lane nlt): after his turn stab on a checked flop was called heads-up, whether his first
 * river action, with nothing wagered before it, was a bet (a barrel) or a check. Public actions only.
 *
 * Memory only, rebuilt at every boot from the same public hand rows the style read rebuilds from
 * (HorseExploitHydrator), so it needs no table and no migration. Learning changes no decision while the option is
 * off: nothing else reads the store. Pure counts; draws nothing from fastRandom.
 */
import type { Card } from '../types.js';
import { holdemCardId, packHoldemBoardBits, scoreHoldemPlus2Ids } from './HorseEval.js';
import {
  OPPONENT_RECORD_RECENT_HOURS,
  omahaBetReadCard,
  opponentRecordAgeWeight,
  type OmahaBetReadHand,
  type OpponentRecordWindow,
} from './HorseOmahaBetRead.js';
import {
  HOLDEM_BET_READ_FAST_DECAY,
  holdemBlendRecencyRegions,
  holdemFastTimeDecay,
  holdemFoldSpiralPseudoNonValue,
  holdemPooledShiftZ2,
} from './HorseHoldemFacingBetTwoSided.js';
import tables from './HorseHoldemFacingBetPeoplePriorTables.json' with { type: 'json' };

const T = tables as unknown as { regions: { from: readonly number[]; mucked: number } };
/** The floor of each region (the share of holdings a hand of that region beats, at least), strongest first. */
export const HOLDEM_BET_READ_REGION_FROM: readonly number[] = T.regions.from;
/** The region a hand mucked at the showdown is counted in. */
export const HOLDEM_BET_READ_MUCKED_REGION: number = T.regions.mucked;
export const HOLDEM_BET_READ_REGIONS: number = HOLDEM_BET_READ_REGION_FROM.length;
export type HoldemBetReadLine = 'b' | 'c' | 'x';
export const HOLDEM_BET_READ_LINES: readonly HoldemBetReadLine[] = ['b', 'c', 'x'];
export const HOLDEM_BET_READ_SIZES: readonly string[] = ['a<40', 'b40-70', 'c70-110', 'd>110'];
/** Rows kept (least recently touched dropped first). */
export const HOLDEM_BET_READ_MAX_ROWS = 20000;
const HANDS_SEEN_MAX = 50000;

/** The size cell of a bet of `ratio` pots (the people table's cells). */
export function holdemBetReadSizeIndex(ratio: number): number {
  return ratio < 0.4 ? 0 : ratio < 0.7 ? 1 : ratio <= 1.1 ? 2 : 3;
}
/** The region of a hand that beats the share `p` of the other holdings. */
export function holdemBetReadRegionOf(p: number): number {
  const from = HOLDEM_BET_READ_REGION_FROM;
  for (let r = 0; r < from.length; r++) if (p >= (from[r] as number)) return r;
  return from.length - 1;
}

/** Counts flattened: the river's [line][size][region], then the turn stab's [size][region], then his river after a
 *  called stab [spots, barrels], then turn first bets after a flop wager [line b=0, c=1][size][region], then
 *  heads-up turn/river raises [street turn=0, river=1][region], then public street frequency counters
 *  [turnSeen, turnBets, riverSeen, riverBets, turnRaiseSeen, turnRaises, riverRaiseSeen, riverRaises].
 *  Appended strictly after BARREL_SLOT + 2 so every existing slot index is unchanged. */
type Row = number[];
interface FastRow {
  counts: Row;
  /** Latest deterministic hand timestamp seen per street [turn, river] (ms; 0 when unset). */
  lastAtMs: [number, number];
}
const RIVER_SLOTS =
  HOLDEM_BET_READ_LINES.length * HOLDEM_BET_READ_SIZES.length * HOLDEM_BET_READ_REGIONS;
const TURN_SLOTS = HOLDEM_BET_READ_SIZES.length * HOLDEM_BET_READ_REGIONS;
const BARREL_SLOT = RIVER_SLOTS + TURN_SLOTS;
const TURN_LINE_BASE = BARREL_SLOT + 2;
const TURN_LINE_SLOTS = 2 * HOLDEM_BET_READ_SIZES.length * HOLDEM_BET_READ_REGIONS;
const RAISE_BASE = TURN_LINE_BASE + TURN_LINE_SLOTS;
const RAISE_SLOTS = 2 * HOLDEM_BET_READ_REGIONS;
const FREQ_BASE = RAISE_BASE + RAISE_SLOTS;
const FREQ_TURN_SEEN = FREQ_BASE;
const FREQ_TURN_BETS = FREQ_BASE + 1;
const FREQ_RIVER_SEEN = FREQ_BASE + 2;
const FREQ_RIVER_BETS = FREQ_BASE + 3;
const FREQ_TURN_RAISE_SEEN = FREQ_BASE + 4;
const FREQ_TURN_RAISES = FREQ_BASE + 5;
const FREQ_RIVER_RAISE_SEEN = FREQ_BASE + 6;
const FREQ_RIVER_RAISES = FREQ_BASE + 7;
const SLOTS = FREQ_BASE + 8;
const turnLineSlot = (line: number, size: number, region: number): number =>
  TURN_LINE_BASE + (line * HOLDEM_BET_READ_SIZES.length + size) * HOLDEM_BET_READ_REGIONS + region;
const raiseSlot = (street: number, region: number): number =>
  RAISE_BASE + street * HOLDEM_BET_READ_REGIONS + region;
const turnSlot = (size: number, region: number): number =>
  RIVER_SLOTS + size * HOLDEM_BET_READ_REGIONS + region;
const slot = (line: number, size: number, region: number): number =>
  (line * HOLDEM_BET_READ_SIZES.length + size) * HOLDEM_BET_READ_REGIONS + region;

export type HoldemBetReadMode = 'cash' | 'tournament';
interface ModePartition {
  rows: Map<string, Row>;
  fastRows: Map<string, FastRow>;
  freqRows: Map<string, Row>;
  handsSeen: Set<string>;
}
const newPartition = (): ModePartition => ({
  rows: new Map(),
  fastRows: new Map(),
  freqRows: new Map(),
  handsSeen: new Set(),
});

let rows = new Map<string, Row>();
let fastRows = new Map<string, FastRow>();
/** Slow-window HU street frequency counters isolated from `rows` so callers who never bet/raise never create a row. */
let freqRows = new Map<string, Row>();
let handsSeen = new Set<string>();
/** Isolated NLH tournament partition (N-M1): zero cross-contamination with cash rows, fastRows, freqRows, or long window. */
let tourneyPartition: ModePartition = newPartition();

const rowsMap = (mode: HoldemBetReadMode = 'cash'): Map<string, Row> =>
  mode === 'tournament' ? tourneyPartition.rows : rows;
const fastRowsMap = (mode: HoldemBetReadMode = 'cash'): Map<string, FastRow> =>
  mode === 'tournament' ? tourneyPartition.fastRows : fastRows;
const freqRowsMap = (mode: HoldemBetReadMode = 'cash'): Map<string, Row> =>
  mode === 'tournament' ? tourneyPartition.freqRows : freqRows;
const handsSeenSet = (mode: HoldemBetReadMode = 'cash'): Set<string> =>
  mode === 'tournament' ? tourneyPartition.handsSeen : handsSeen;

/**
 * GRADING SEAM (no production caller; the grading harness and offline replays only): the learner's whole state as
 * one opaque store, so each simulated world owns its read. Production keeps the one module store it starts with.
 */
export interface HoldemBetReadStore {
  readonly __holdemBetReadStore: true;
}
interface StoreState {
  rows: Map<string, Row>;
  fastRows: Map<string, FastRow>;
  freqRows: Map<string, Row>;
  handsSeen: Set<string>;
  tournament?: ModePartition;
}
export function holdemBetReadNewStore(): HoldemBetReadStore {
  const st: StoreState = {
    rows: new Map(),
    fastRows: new Map(),
    freqRows: new Map(),
    handsSeen: new Set(),
    tournament: newPartition(),
  };
  return st as unknown as HoldemBetReadStore;
}
export function holdemBetReadCloneStore(store: HoldemBetReadStore): HoldemBetReadStore {
  return structuredClone(store as unknown as StoreState) as unknown as HoldemBetReadStore;
}
/** Install `store` as the one every learn/read uses; returns the store that was installed before. */
export function holdemBetReadUseStore(store: HoldemBetReadStore): HoldemBetReadStore {
  const before: StoreState = {
    rows,
    fastRows,
    freqRows,
    handsSeen,
    tournament: tourneyPartition,
  };
  const st = store as unknown as Partial<StoreState>;
  rows = st.rows ?? new Map();
  fastRows = st.fastRows ?? new Map();
  freqRows = st.freqRows ?? new Map();
  handsSeen = st.handsSeen ?? new Set();
  tourneyPartition = st.tournament ?? newPartition();
  return before as unknown as HoldemBetReadStore;
}
export function holdemBetReadReset(): void {
  longLayer = null;
  activeLong = null;
  recordRows = null;
  activeRecency = false;
  activeRecencyAtMs = 0;
  recencyRowsBlended = 0;
  rows = new Map();
  fastRows = new Map();
  freqRows = new Map();
  handsSeen = new Set();
  tourneyPartition = newPartition();
}
export function holdemBetReadRowCount(mode: HoldemBetReadMode = 'cash'): number {
  return rowsMap(mode).size;
}

/**
 * The share of every other two-card holding on this board (five cards: the river; four: the turn, the hands as they
 * stand) that the holding beats, ties half (the deck less the board and his own two cards). Null when the cards do
 * not make a turn or a river.
 */
export function holdemBetReadBeatsShare(
  hole: readonly Card[],
  board: readonly Card[]
): number | null {
  const nb = board.length;
  if (hole.length !== 2 || (nb !== 5 && nb !== 4)) return null;
  const dead = new Uint8Array(64);
  const ids = new Uint8Array(5);
  for (let i = 0; i < nb; i++) {
    const id = holdemCardId(board[i] as Card);
    if (id < 0 || dead[id]) return null;
    dead[id] = 1;
    ids[i] = id;
  }
  const h0 = holdemCardId(hole[0] as Card);
  const h1 = holdemCardId(hole[1] as Card);
  if (h0 < 0 || h1 < 0 || h0 === h1 || dead[h0] || dead[h1]) return null;
  dead[h0] = 1;
  dead[h1] = 1;
  const bits = packHoldemBoardBits(ids, nb);
  const mine = scoreHoldemPlus2Ids(bits, h0, h1, false);
  let lo = 0;
  let eq = 0;
  let n = 0;
  for (let a = 0; a < 52; a++) {
    if (dead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (dead[b]) continue;
      const v = scoreHoldemPlus2Ids(bits, a, b, false);
      n++;
      if (v < mine) lo++;
      else if (v === mine) eq++;
    }
  }
  return n > 0 ? (lo + eq / 2) / n : null;
}

/** What one completed hand adds: the heads-up river first bet whose bettor reached a showdown, or null. Pure. */
export interface HoldemBetReadIncrement {
  userId: string;
  line: HoldemBetReadLine;
  size: number;
  region: number;
  /** his cards were shown (false: he mucked at the showdown) */
  shown: boolean;
}
/** The turn stab one completed hand adds (the first bet of a heads-up turn after a flop nobody bet), or null. */
export interface HoldemBetReadTurnIncrement {
  userId: string;
  size: number;
  region: number;
  /** how the bet entered: his shown cards, a showdown muck, or a give-up (checked the river, folded to a bet) */
  source: 'shown' | 'mucked' | 'gaveUp';
  /** a muck with the winner shown: the bet spread over the turn regions of the holdings that lose to the shown
   *  winning hand (shares summing to 1); `region` is then the lower middle and is not used */
  spread?: number[];
}
/** Completed hand input accepted by Hold'em bet-read learner (carries optional deterministic timestamp). */
export type HoldemBetReadHand = OmahaBetReadHand & { readonly handTimestampMs?: number | null };

function holdemBetReadHandTimeMs(hand: HoldemBetReadHand): number {
  if (
    typeof hand.handTimestampMs === 'number' &&
    Number.isFinite(hand.handTimestampMs) &&
    hand.handTimestampMs > 0
  ) {
    return hand.handTimestampMs;
  }
  let best = 0;
  for (const a of hand.actions ?? []) {
    const t = (a as { timestamp?: number | null })?.timestamp;
    if (typeof t === 'number' && Number.isFinite(t) && t > best) best = t;
  }
  return best;
}

/** The first bet of a heads-up turn AFTER A FLOP WAGER (line b: he made the flop's last wager; c: the other). */
export interface HoldemBetReadTurnLineIncrement extends HoldemBetReadTurnIncrement {
  line: 'b' | 'c';
}
/** A raise of the first bet of a heads-up turn (street 0) or river (street 1), shown / mucked / gaveUp. */
export interface HoldemBetReadRaiseIncrement {
  userId: string;
  street: 0 | 1;
  region: number;
  source: 'shown' | 'mucked' | 'gaveUp';
  spread?: number[];
}
/** Public street action frequency counts per player in HU cash turn/river (for recency shift & fold-spiral). */
export interface HoldemBetReadFreqIncrement {
  userId: string;
  street: 0 | 1;
  acted: boolean;
  firstBet: boolean;
  facedBet: boolean;
  raised: boolean;
}
/** His first river action after his turn stab on a checked flop was called heads-up (nothing wagered before it). */
export interface HoldemBetReadBarrelIncrement {
  userId: string;
  barrel: boolean;
}
const WAGERS: ReadonlySet<string> = new Set(['bet', 'raise', 'all_in']);
interface WalkTurnBet {
  uid: string;
  ratio: number;
  raised: boolean;
  called: boolean;
  riverActs: string[];
  /** somebody else wagered on the river before his first river action */
  riverOpened: boolean;
}
interface WalkRaise {
  uid: string;
  street: 0 | 1;
  bettor: string;
  called: boolean;
  riverActs: string[];
}
interface Walk {
  river: { uid: string; ratio: number; line: HoldemBetReadLine } | null;
  turn: WalkTurnBet | null;
  /** the turn's first bet after a flop wager (line b = barrel, c = probe) */
  turnW: (WalkTurnBet & { line: 'b' | 'c' }) | null;
  /** raises of a heads-up turn/river first bet */
  raises: WalkRaise[];
  /** public HU turn/river frequency events per player */
  freqs: HoldemBetReadFreqIncrement[];
}
/** One pass over the public action log: river/turn first bets, turn barrels, raises, and HU street frequencies. */
function walk(hand: OmahaBetReadHand): Walk {
  let pot = 0;
  const seen = new Set<string>();
  const folded = new Set<string>();
  let turnLast: string | null = null;
  let flopLast: string | null = null;
  const streetWagers = [0, 0];
  const streetFirst: (string | null)[] = [null, null];
  const freqMap: [
    Map<string, HoldemBetReadFreqIncrement>,
    Map<string, HoldemBetReadFreqIncrement>,
  ] = [new Map(), new Map()];
  const freqOf = (si: 0 | 1, uid: string): HoldemBetReadFreqIncrement => {
    let f = freqMap[si].get(uid);
    if (!f) {
      f = {
        userId: uid,
        street: si,
        acted: false,
        firstBet: false,
        facedBet: false,
        raised: false,
      };
      freqMap[si].set(uid, f);
    }
    return f;
  };
  let flopSeen = false;
  let flopWager = false;
  let turnChips = false;
  let riverChips = false;
  const out: Walk = { river: null, turn: null, turnW: null, raises: [], freqs: [] };
  for (const a of hand.actions) {
    if (!a || typeof a.stage !== 'string') continue;
    const uid = a.userId ?? a.user_id;
    const amount = Number.isFinite(a.amount) ? Math.max(0, a.amount as number) : 0;
    const potBefore =
      a.publicNode && Number.isFinite(a.publicNode.pot) ? (a.publicNode.pot as number) : pot;
    const toCall =
      a.publicNode && Number.isFinite(a.publicNode.toCall) ? (a.publicNode.toCall as number) : null;
    if (uid) {
      seen.add(uid);
      const wager = WAGERS.has(a.action) && amount > 0;
      const first =
        a.action === 'bet' || (a.action === 'all_in' && (toCall === null || toCall <= 0.005));
      const live = (): number => {
        let n = 0;
        for (const u of seen) if (!folded.has(u)) n++;
        return n;
      };
      if (a.stage === 'flop') {
        flopSeen = true;
        if (wager) {
          flopWager = true;
          flopLast = uid;
        }
      }
      if (a.stage === 'turn') {
        if (wager) {
          if (out.turn && uid !== out.turn.uid) out.turn.raised = true;
          if (out.turnW && uid !== out.turnW.uid) out.turnW.raised = true;
          turnLast = uid;
        }
        if (a.action === 'call' && out.turn && uid !== out.turn.uid) out.turn.called = true;
        if (a.action === 'call' && out.turnW && uid !== out.turnW.uid) out.turnW.called = true;
        if ((wager || a.action === 'call') && !turnChips) {
          turnChips = true;
          // the turn's first chips: a bet with two players live, after a flop that was dealt and nobody bet
          if (first && flopSeen && !flopWager && live() === 2 && potBefore > 0 && amount > 0)
            out.turn = {
              uid,
              ratio: amount / potBefore,
              raised: false,
              called: false,
              riverActs: [],
              riverOpened: false,
            };
          // after a flop wager: the same bet on its flop line (b = turn barrel, c = turn probe)
          else if (first && flopSeen && flopWager && live() === 2 && potBefore > 0 && amount > 0)
            out.turnW = {
              uid,
              ratio: amount / potBefore,
              raised: false,
              called: false,
              riverActs: [],
              riverOpened: false,
              line: flopLast === uid ? 'b' : 'c',
            };
        }
      }
      if (a.stage === 'river') {
        if (out.turn && uid === out.turn.uid) out.turn.riverActs.push(a.action);
        else if (out.turn && wager && out.turn.riverActs.length === 0) out.turn.riverOpened = true;
        if (out.turnW && uid === out.turnW.uid) out.turnW.riverActs.push(a.action);
        else if (out.turnW && wager && out.turnW.riverActs.length === 0)
          out.turnW.riverOpened = true;
        for (const r of out.raises) if (r.street === 0 && r.uid === uid) r.riverActs.push(a.action);
        if ((wager || a.action === 'call') && !riverChips) {
          riverChips = true;
          // the river's first chips: only a bet made with exactly two players live is kept
          if (first && live() === 2 && potBefore > 0 && amount > 0)
            out.river = {
              uid,
              ratio: amount / potBefore,
              line: turnLast === null ? 'x' : turnLast === uid ? 'b' : 'c',
            };
        }
      }
      // raises of a heads-up turn/river first bet + public HU street frequency tracking
      const si = a.stage === 'turn' ? 0 : a.stage === 'river' ? 1 : -1;
      if (si >= 0) {
        const isVol = ['bet', 'check', 'call', 'raise', 'all_in', 'fold'].includes(a.action);
        if (isVol && live() === 2) {
          const fq = freqOf(si as 0 | 1, uid);
          if (streetWagers[si] === 0) {
            fq.acted = true;
            if (wager && first) fq.firstBet = true;
          } else if (streetWagers[si] === 1 && streetFirst[si] && uid !== streetFirst[si]) {
            fq.facedBet = true;
            if (wager) fq.raised = true;
          }
        }
        if (wager) {
          if (streetWagers[si] === 0) streetFirst[si] = first && live() === 2 ? uid : null;
          else if (
            streetWagers[si] === 1 &&
            streetFirst[si] &&
            uid !== streetFirst[si] &&
            live() === 2
          )
            out.raises.push({
              uid,
              street: si as 0 | 1,
              bettor: streetFirst[si]!,
              called: false,
              riverActs: [],
            });
          streetWagers[si] = (streetWagers[si] as number) + 1;
        } else if (a.action === 'call' && streetWagers[si] === 2) {
          const r = out.raises.find((x) => x.street === si);
          if (r && uid === r.bettor) r.called = true;
        }
      }
      if (a.action === 'fold') folded.add(uid);
    }
    pot += amount;
  }
  for (const si of [0, 1] as const) {
    for (const f of freqMap[si].values()) out.freqs.push(f);
  }
  return out;
}
/** His shown cards when the showdown lists him as not mucked; 'mucked' when it lists him as mucked; null otherwise. */
function revealOf(hand: OmahaBetReadHand, uid: string): Card[] | 'mucked' | null {
  const low = uid.toLowerCase();
  const sd = hand.showdown?.find((s) => s?.user_id?.toLowerCase() === low);
  if (!sd) return null;
  if (sd.mucked === true) return 'mucked';
  for (const [k, v] of hand.shown)
    if (k.toLowerCase() === low) {
      const c = v.map(omahaBetReadCard);
      return c.every((x): x is Card => x !== null) ? (c as Card[]) : null;
    }
  return null;
}
function boardOf(hand: OmahaBetReadHand, n: number): Card[] | null {
  const board = (hand.board ?? []).slice(0, n).map(omahaBetReadCard);
  return board.length === n && board.every((c): c is Card => c !== null) ? (board as Card[]) : null;
}
export function holdemBetReadIncrementOf(hand: OmahaBetReadHand): HoldemBetReadIncrement | null {
  const bet = walk(hand).river;
  if (!bet) return null;
  const reveal = revealOf(hand, bet.uid);
  if (reveal === null) return null;
  const size = holdemBetReadSizeIndex(bet.ratio);
  if (reveal === 'mucked')
    return {
      userId: bet.uid,
      line: bet.line,
      size,
      region: HOLDEM_BET_READ_MUCKED_REGION,
      shown: false,
    };
  const board = boardOf(hand, 5);
  const p = board ? holdemBetReadBeatsShare(reveal, board) : null;
  if (p === null) return null;
  return { userId: bet.uid, line: bet.line, size, region: holdemBetReadRegionOf(p), shown: true };
}
export function holdemBetReadTurnIncrementOf(
  hand: OmahaBetReadHand
): HoldemBetReadTurnIncrement | null {
  const bet = walk(hand).turn;
  if (!bet) return null;
  const size = holdemBetReadSizeIndex(bet.ratio);
  const reveal = revealOf(hand, bet.uid);
  if (reveal === 'mucked') {
    const spread = holdemBetReadMuckSpreadOf(hand, bet.uid);
    return {
      userId: bet.uid,
      size,
      region: HOLDEM_BET_READ_MUCKED_REGION,
      source: 'mucked',
      ...(spread ? { spread } : {}),
    };
  }
  if (reveal !== null) {
    const board = boardOf(hand, 4);
    const p = board ? holdemBetReadBeatsShare(reveal, board) : null;
    if (p === null) return null;
    return { userId: bet.uid, size, region: holdemBetReadRegionOf(p), source: 'shown' };
  }
  // a give-up: nobody raised his turn bet, he checked the river and then folded
  if (!bet.raised && bet.riverActs[0] === 'check' && bet.riverActs[1] === 'fold')
    return { userId: bet.uid, size, region: HOLDEM_BET_READ_REGIONS - 1, source: 'gaveUp' };
  return null;
}

/** The first bet of a heads-up turn after a flop wager (line b = barrel, c = probe), counted as the stab is. */
export function holdemBetReadTurnLineIncrementOf(
  hand: OmahaBetReadHand
): HoldemBetReadTurnLineIncrement | null {
  const bet = walk(hand).turnW;
  if (!bet) return null;
  const size = holdemBetReadSizeIndex(bet.ratio);
  const reveal = revealOf(hand, bet.uid);
  if (reveal === 'mucked') {
    const spread = holdemBetReadMuckSpreadOf(hand, bet.uid);
    return {
      userId: bet.uid,
      line: bet.line,
      size,
      region: HOLDEM_BET_READ_MUCKED_REGION,
      source: 'mucked',
      ...(spread ? { spread } : {}),
    };
  }
  if (reveal !== null) {
    const board = boardOf(hand, 4);
    const p = board ? holdemBetReadBeatsShare(reveal, board) : null;
    if (p === null) return null;
    return {
      userId: bet.uid,
      line: bet.line,
      size,
      region: holdemBetReadRegionOf(p),
      source: 'shown',
    };
  }
  if (!bet.raised && bet.riverActs[0] === 'check' && bet.riverActs[1] === 'fold')
    return {
      userId: bet.uid,
      line: bet.line,
      size,
      region: HOLDEM_BET_READ_REGIONS - 1,
      source: 'gaveUp',
    };
  return null;
}

/** The raises of a heads-up turn/river first bet one completed hand adds (shown, mucked, or turn give-up). */
export function holdemBetReadRaiseIncrementsOf(
  hand: OmahaBetReadHand
): HoldemBetReadRaiseIncrement[] {
  const out: HoldemBetReadRaiseIncrement[] = [];
  for (const r of walk(hand).raises) {
    if (!r.called) continue;
    const reveal = revealOf(hand, r.uid);
    if (reveal === 'mucked') {
      const spread = r.street === 0 ? holdemBetReadMuckSpreadOf(hand, r.uid) : null;
      out.push({
        userId: r.uid,
        street: r.street,
        region: HOLDEM_BET_READ_MUCKED_REGION,
        source: 'mucked',
        ...(spread ? { spread } : {}),
      });
    } else if (reveal !== null) {
      const board = boardOf(hand, r.street === 0 ? 4 : 5);
      const p = board ? holdemBetReadBeatsShare(reveal, board) : null;
      if (p !== null)
        out.push({
          userId: r.uid,
          street: r.street,
          region: holdemBetReadRegionOf(p),
          source: 'shown',
        });
    } else if (r.street === 0 && r.riverActs[0] === 'check' && r.riverActs[1] === 'fold')
      out.push({ userId: r.uid, street: 0, region: HOLDEM_BET_READ_REGIONS - 1, source: 'gaveUp' });
  }
  return out;
}

/** Public HU turn/river frequency events from one completed hand (for recency shift & fold-spiral). */
export function holdemBetReadFreqIncrementsOf(
  hand: OmahaBetReadHand
): HoldemBetReadFreqIncrement[] {
  return walk(hand).freqs;
}

/**
 * A muck at the showdown with the winner shown: the turn regions of the holdings that lose to the shown winning hand
 * on the final board (each such holding alike; a tie is not a loss), as shares. Null with no single shown winner or
 * no losing holding. Only shown cards and the board are read.
 */
export function holdemBetReadMuckSpreadOf(
  hand: OmahaBetReadHand,
  loserUid: string
): number[] | null {
  const low = loserUid.toLowerCase();
  const shownOthers: Card[][] = [];
  for (const [k, v] of hand.shown) {
    if (k.toLowerCase() === low) continue;
    const sd = hand.showdown?.find((s) => s?.user_id?.toLowerCase() === k.toLowerCase());
    if (sd && sd.mucked === true) continue;
    const c = v.map(omahaBetReadCard);
    if (c.length === 2 && c.every((x): x is Card => x !== null)) shownOthers.push(c as Card[]);
  }
  if (shownOthers.length !== 1) return null;
  const board = boardOf(hand, 5);
  if (!board) return null;
  const w = shownOthers[0] as Card[];
  const dead = new Uint8Array(64);
  const ids = new Uint8Array(5);
  for (let i = 0; i < 5; i++) {
    const id = holdemCardId(board[i] as Card);
    if (id < 0 || dead[id]) return null;
    dead[id] = 1;
    ids[i] = id;
  }
  const w0 = holdemCardId(w[0] as Card);
  const w1 = holdemCardId(w[1] as Card);
  if (w0 < 0 || w1 < 0 || w0 === w1 || dead[w0] || dead[w1]) return null;
  const bits5 = packHoldemBoardBits(ids, 5);
  const bits4 = packHoldemBoardBits(ids, 4);
  const win = scoreHoldemPlus2Ids(bits5, w0, w1, false);
  // every holding on the four-card board (the turn as it stood), its standing there, and whether it loses on the river
  const turnScores: number[] = [];
  const loses: boolean[] = [];
  const turnDead = new Uint8Array(64);
  for (let i = 0; i < 4; i++) turnDead[ids[i] as number] = 1;
  for (let a = 0; a < 52; a++) {
    if (turnDead[a]) continue;
    for (let b = a + 1; b < 52; b++) {
      if (turnDead[b]) continue;
      turnScores.push(scoreHoldemPlus2Ids(bits4, a, b, false));
      const possible = !dead[a] && !dead[b] && a !== w0 && a !== w1 && b !== w0 && b !== w1;
      loses.push(possible && scoreHoldemPlus2Ids(bits5, a, b, false) < win);
    }
  }
  const n = turnScores.length;
  const order = turnScores
    .map((_, i) => i)
    .sort((x, y) => (turnScores[x] as number) - (turnScores[y] as number));
  const out = new Array<number>(HOLDEM_BET_READ_REGIONS).fill(0);
  let tot = 0;
  for (let i = 0; i < n; ) {
    let j = i;
    const v = turnScores[order[i] as number] as number;
    while (j + 1 < n && turnScores[order[j + 1] as number] === v) j++;
    const region = holdemBetReadRegionOf((i + j) / 2 / Math.max(1, n - 1));
    for (let k = i; k <= j; k++)
      if (loses[order[k] as number]) {
        out[region] = (out[region] as number) + 1;
        tot++;
      }
    i = j + 1;
  }
  if (!(tot > 0)) return null;
  return out.map((x) => x / tot);
}

/** His river after his called turn stab on a checked flop: a barrel or a check (nothing wagered before it), or null. */
export function holdemBetReadBarrelIncrementOf(
  hand: OmahaBetReadHand
): HoldemBetReadBarrelIncrement | null {
  const bet = walk(hand).turn;
  if (!bet || bet.raised || !bet.called || bet.riverOpened) return null;
  const first = bet.riverActs[0];
  if (first === 'bet' || first === 'all_in') return { userId: bet.uid, barrel: true };
  if (first === 'check') return { userId: bet.uid, barrel: false };
  return null;
}

function rowOf(k: string, mode: HoldemBetReadMode = 'cash'): Row {
  const map = rowsMap(mode);
  let r = map.get(k);
  if (r) map.delete(k);
  else r = new Array<number>(SLOTS).fill(0);
  if (r.length < SLOTS) while (r.length < SLOTS) r.push(0);
  map.set(k, r);
  while (map.size > HOLDEM_BET_READ_MAX_ROWS) map.delete(map.keys().next().value!);
  return r;
}

function fastRowOf(k: string, mode: HoldemBetReadMode = 'cash'): FastRow {
  const map = fastRowsMap(mode);
  let fr = map.get(k);
  if (fr) map.delete(k);
  else fr = { counts: new Array<number>(SLOTS).fill(0), lastAtMs: [0, 0] };
  if (fr.counts.length < SLOTS) while (fr.counts.length < SLOTS) fr.counts.push(0);
  map.set(k, fr);
  while (map.size > HOLDEM_BET_READ_MAX_ROWS) map.delete(map.keys().next().value!);
  return fr;
}

/** Scale all fast-layer slots belonging to street `st` (0 = turn, 1 = river) by `factor`. */
function scaleFastStreet(counts: Row, st: 0 | 1, factor: number): void {
  if (!(factor < 1)) return;
  if (st === 1) {
    for (let i = 0; i < RIVER_SLOTS; i++) counts[i] = (counts[i] as number) * factor;
    for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) {
      const ri = raiseSlot(1, g);
      counts[ri] = (counts[ri] as number) * factor;
    }
    counts[FREQ_RIVER_SEEN] = (counts[FREQ_RIVER_SEEN] as number) * factor;
    counts[FREQ_RIVER_BETS] = (counts[FREQ_RIVER_BETS] as number) * factor;
    counts[FREQ_RIVER_RAISE_SEEN] = (counts[FREQ_RIVER_RAISE_SEEN] as number) * factor;
    counts[FREQ_RIVER_RAISES] = (counts[FREQ_RIVER_RAISES] as number) * factor;
  } else {
    for (let i = RIVER_SLOTS; i < BARREL_SLOT; i++) counts[i] = (counts[i] as number) * factor;
    for (let i = TURN_LINE_BASE; i < RAISE_BASE; i++) counts[i] = (counts[i] as number) * factor;
    for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) {
      const ti = raiseSlot(0, g);
      counts[ti] = (counts[ti] as number) * factor;
    }
    counts[FREQ_TURN_SEEN] = (counts[FREQ_TURN_SEEN] as number) * factor;
    counts[FREQ_TURN_BETS] = (counts[FREQ_TURN_BETS] as number) * factor;
    counts[FREQ_TURN_RAISE_SEEN] = (counts[FREQ_TURN_RAISE_SEEN] as number) * factor;
    counts[FREQ_TURN_RAISES] = (counts[FREQ_TURN_RAISES] as number) * factor;
  }
}

/** Prepare a fast row for a chronological or out-of-order street increment at `atMs`, returning weight `addW`. */
function advanceFastStreet(fr: FastRow, st: 0 | 1, atMs: number): number {
  let dTime = 1;
  let addW = 1;
  let isOutOfOrder = false;
  if (atMs > 0) {
    const prevAt = fr.lastAtMs[st];
    if (prevAt > 0) {
      if (atMs > prevAt) {
        dTime = holdemFastTimeDecay(atMs - prevAt);
        fr.lastAtMs[st] = atMs;
      } else if (atMs < prevAt) {
        addW = holdemFastTimeDecay(prevAt - atMs);
        isOutOfOrder = true;
      }
    } else {
      fr.lastAtMs[st] = atMs;
    }
  }
  if (dTime < 1) scaleFastStreet(fr.counts, st, dTime);
  if (!isOutOfOrder) scaleFastStreet(fr.counts, st, HOLDEM_BET_READ_FAST_DECAY);
  return addW;
}

/** Add one river first bet of `userId` to his record (the learner's only write; offline replays feed it as of a time). */
export function holdemBetReadNote(
  userId: string,
  line: HoldemBetReadLine,
  size: number,
  region: number,
  /** OPPONENT RECORD LONG WINDOW: the hand's age weight (1 for a learned hand: the arithmetic of before) */
  w = 1,
  mode: HoldemBetReadMode = 'cash'
): void {
  const l = HOLDEM_BET_READ_LINES.indexOf(line);
  if (l < 0 || !(size >= 0 && size < HOLDEM_BET_READ_SIZES.length)) return;
  if (!(region >= 0 && region < HOLDEM_BET_READ_REGIONS)) return;
  const r = rowOf(userId.toLowerCase(), mode);
  const i = slot(l, size, region);
  r[i] = (r[i] as number) + w;
}

/** Add one turn stab of `userId` (the first bet of a heads-up turn after a checked flop) to his record. */
export function holdemBetReadNoteTurn(
  userId: string,
  size: number,
  region: number,
  w = 1,
  mode: HoldemBetReadMode = 'cash'
): void {
  if (!(size >= 0 && size < HOLDEM_BET_READ_SIZES.length)) return;
  if (!(region >= 0 && region < HOLDEM_BET_READ_REGIONS)) return;
  const r = rowOf(userId.toLowerCase(), mode);
  const i = turnSlot(size, region);
  r[i] = (r[i] as number) + w;
}

/** Add a turn stab of `userId` spread over regions (`spread` sums to 1). */
export function holdemBetReadNoteTurnSpread(
  userId: string,
  size: number,
  spread: readonly number[],
  w = 1,
  mode: HoldemBetReadMode = 'cash'
): void {
  if (!(size >= 0 && size < HOLDEM_BET_READ_SIZES.length)) return;
  if (spread.length !== HOLDEM_BET_READ_REGIONS) return;
  const r = rowOf(userId.toLowerCase(), mode);
  for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) {
    const v = spread[g] as number;
    if (Number.isFinite(v) && v > 0)
      r[turnSlot(size, g)] = (r[turnSlot(size, g)] as number) + (w === 1 ? v : v * w);
  }
}

/** Add his river after a called turn stab: a barrel or a check. */
export function holdemBetReadNoteBarrel(
  userId: string,
  barrel: boolean,
  w = 1,
  mode: HoldemBetReadMode = 'cash'
): void {
  const r = rowOf(userId.toLowerCase(), mode);
  r[BARREL_SLOT] = (r[BARREL_SLOT] as number) + w;
  if (barrel) r[BARREL_SLOT + 1] = (r[BARREL_SLOT + 1] as number) + w;
}

/** Add one turn first bet after a flop wager (line b = barrel, c = probe) of `userId`, by region or spread. */
export function holdemBetReadNoteTurnLine(
  userId: string,
  line: 'b' | 'c',
  size: number,
  region: number,
  spread?: readonly number[] | null,
  w = 1,
  mode: HoldemBetReadMode = 'cash'
): void {
  const l = line === 'b' ? 0 : line === 'c' ? 1 : -1;
  if (l < 0 || !(size >= 0 && size < HOLDEM_BET_READ_SIZES.length)) return;
  const r = rowOf(userId.toLowerCase(), mode);
  if (spread && spread.length === HOLDEM_BET_READ_REGIONS) {
    for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) {
      const v = spread[g] as number;
      if (Number.isFinite(v) && v > 0)
        r[turnLineSlot(l, size, g)] = (r[turnLineSlot(l, size, g)] as number) + v * w;
    }
    return;
  }
  if (!(region >= 0 && region < HOLDEM_BET_READ_REGIONS)) return;
  r[turnLineSlot(l, size, region)] = (r[turnLineSlot(l, size, region)] as number) + w;
}

/** Add one raise of a heads-up turn (0) / river (1) first bet by `userId`, by region or spread. */
export function holdemBetReadNoteRaise(
  userId: string,
  street: number,
  region: number,
  spread?: readonly number[] | null,
  w = 1,
  mode: HoldemBetReadMode = 'cash'
): void {
  if (street !== 0 && street !== 1) return;
  const r = rowOf(userId.toLowerCase(), mode);
  if (spread && spread.length === HOLDEM_BET_READ_REGIONS) {
    for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) {
      const v = spread[g] as number;
      if (Number.isFinite(v) && v > 0)
        r[raiseSlot(street, g)] = (r[raiseSlot(street, g)] as number) + v * w;
    }
    return;
  }
  if (!(region >= 0 && region < HOLDEM_BET_READ_REGIONS)) return;
  r[raiseSlot(street, region)] = (r[raiseSlot(street, region)] as number) + w;
}

function freqRowOf(uid: string, mode: HoldemBetReadMode = 'cash'): Row {
  const map = freqRowsMap(mode);
  let r = map.get(uid);
  if (!r) {
    while (map.size >= HOLDEM_BET_READ_MAX_ROWS) map.delete(map.keys().next().value!);
    r = new Array<number>(8).fill(0);
    map.set(uid, r);
  }
  return r;
}

/** Add public HU turn/river action frequency counts for `userId` (isolated from `rows`). */
export function holdemBetReadNoteFreq(
  inc: HoldemBetReadFreqIncrement,
  w = 1,
  mode: HoldemBetReadMode = 'cash'
): void {
  const r = freqRowOf(inc.userId.toLowerCase(), mode);
  if (inc.street === 0) {
    if (inc.acted) r[0] = (r[0] as number) + w;
    if (inc.firstBet) r[1] = (r[1] as number) + w;
    if (inc.facedBet) r[4] = (r[4] as number) + w;
    if (inc.raised) r[5] = (r[5] as number) + w;
  } else {
    if (inc.acted) r[2] = (r[2] as number) + w;
    if (inc.firstBet) r[3] = (r[3] as number) + w;
    if (inc.facedBet) r[6] = (r[6] as number) + w;
    if (inc.raised) r[7] = (r[7] as number) + w;
  }
}

/** What one completed hand adds to the record (each part null when the hand has none). */
export interface HoldemBetReadHandIncrements {
  readonly river: HoldemBetReadIncrement | null;
  readonly turn: HoldemBetReadTurnIncrement | null;
  readonly barrel: HoldemBetReadBarrelIncrement | null;
  /** turn first bet after a flop wager (b = barrel, c = probe; absent in older stored rows) */
  readonly turnLine?: HoldemBetReadTurnLineIncrement | null;
  /** raises of a heads-up turn/river first bet (absent in older stored rows) */
  readonly raises?: readonly HoldemBetReadRaiseIncrement[] | null;
  /** public HU turn/river frequency events (memory/recency only; absent in older stored rows) */
  readonly freqs?: readonly HoldemBetReadFreqIncrement[] | null;
}

/** Apply chronological hand increments (`w === 1`) into the parallel fast-decay recency layer. */
function holdemBetReadApplyFast(
  incs: HoldemBetReadHandIncrements,
  atMs: number,
  mode: HoldemBetReadMode = 'cash'
): void {
  const streetAddW = new Map<string, number>();
  const ensure = (uid: string, st: 0 | 1): { fr: FastRow; addW: number } => {
    const low = uid.toLowerCase();
    const key = `${low}|${st}`;
    const fr = fastRowOf(low, mode);
    let w = streetAddW.get(key);
    if (w === undefined) {
      w = advanceFastStreet(fr, st, atMs);
      streetAddW.set(key, w);
    }
    return { fr, addW: w };
  };
  if (Array.isArray(incs.freqs)) {
    for (const f of incs.freqs) {
      const { fr, addW } = ensure(f.userId, f.street);
      const c = fr.counts;
      if (f.street === 0) {
        if (f.acted) c[FREQ_TURN_SEEN] = (c[FREQ_TURN_SEEN] as number) + addW;
        if (f.firstBet) c[FREQ_TURN_BETS] = (c[FREQ_TURN_BETS] as number) + addW;
        if (f.facedBet) c[FREQ_TURN_RAISE_SEEN] = (c[FREQ_TURN_RAISE_SEEN] as number) + addW;
        if (f.raised) c[FREQ_TURN_RAISES] = (c[FREQ_TURN_RAISES] as number) + addW;
      } else {
        if (f.acted) c[FREQ_RIVER_SEEN] = (c[FREQ_RIVER_SEEN] as number) + addW;
        if (f.firstBet) c[FREQ_RIVER_BETS] = (c[FREQ_RIVER_BETS] as number) + addW;
        if (f.facedBet) c[FREQ_RIVER_RAISE_SEEN] = (c[FREQ_RIVER_RAISE_SEEN] as number) + addW;
        if (f.raised) c[FREQ_RIVER_RAISES] = (c[FREQ_RIVER_RAISES] as number) + addW;
      }
    }
  }
  const { river, turn, turnLine, raises } = incs;
  if (river) {
    const l = HOLDEM_BET_READ_LINES.indexOf(river.line);
    if (
      l >= 0 &&
      river.size >= 0 &&
      river.size < HOLDEM_BET_READ_SIZES.length &&
      river.region >= 0 &&
      river.region < HOLDEM_BET_READ_REGIONS
    ) {
      const { fr, addW } = ensure(river.userId, 1);
      const idx = slot(l, river.size, river.region);
      fr.counts[idx] = (fr.counts[idx] as number) + addW;
    }
  }
  if (turn && turn.size >= 0 && turn.size < HOLDEM_BET_READ_SIZES.length) {
    const { fr, addW } = ensure(turn.userId, 0);
    if (turn.spread && turn.spread.length === HOLDEM_BET_READ_REGIONS) {
      for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) {
        const v = turn.spread[g] as number;
        if (Number.isFinite(v) && v > 0)
          fr.counts[turnSlot(turn.size, g)] =
            (fr.counts[turnSlot(turn.size, g)] as number) + v * addW;
      }
    } else if (turn.region >= 0 && turn.region < HOLDEM_BET_READ_REGIONS) {
      fr.counts[turnSlot(turn.size, turn.region)] =
        (fr.counts[turnSlot(turn.size, turn.region)] as number) + addW;
    }
  }
  if (turnLine && turnLine.size >= 0 && turnLine.size < HOLDEM_BET_READ_SIZES.length) {
    const l = turnLine.line === 'b' ? 0 : turnLine.line === 'c' ? 1 : -1;
    if (l >= 0) {
      const { fr, addW } = ensure(turnLine.userId, 0);
      if (turnLine.spread && turnLine.spread.length === HOLDEM_BET_READ_REGIONS) {
        for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) {
          const v = turnLine.spread[g] as number;
          if (Number.isFinite(v) && v > 0)
            fr.counts[turnLineSlot(l, turnLine.size, g)] =
              (fr.counts[turnLineSlot(l, turnLine.size, g)] as number) + v * addW;
        }
      } else if (turnLine.region >= 0 && turnLine.region < HOLDEM_BET_READ_REGIONS) {
        fr.counts[turnLineSlot(l, turnLine.size, turnLine.region)] =
          (fr.counts[turnLineSlot(l, turnLine.size, turnLine.region)] as number) + addW;
      }
    }
  }
  if (Array.isArray(raises)) {
    for (const x of raises) {
      if (x.street !== 0 && x.street !== 1) continue;
      const { fr, addW } = ensure(x.userId, x.street);
      if (x.spread && x.spread.length === HOLDEM_BET_READ_REGIONS) {
        for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) {
          const v = x.spread[g] as number;
          if (Number.isFinite(v) && v > 0)
            fr.counts[raiseSlot(x.street, g)] =
              (fr.counts[raiseSlot(x.street, g)] as number) + v * addW;
        }
      } else if (x.region >= 0 && x.region < HOLDEM_BET_READ_REGIONS) {
        fr.counts[raiseSlot(x.street, x.region)] =
          (fr.counts[raiseSlot(x.street, x.region)] as number) + addW;
      }
    }
  }
}

/** One hand's increments into the INSTALLED store with weight `w` (1: the learner's arithmetic of before). */
function holdemBetReadApply(
  incs: HoldemBetReadHandIncrements,
  w: number,
  atMs = 0,
  mode: HoldemBetReadMode = 'cash'
): void {
  const { river, turn, barrel, turnLine, raises, freqs } = incs;
  if (river) holdemBetReadNote(river.userId, river.line, river.size, river.region, w, mode);
  if (turn) {
    if (turn.spread) holdemBetReadNoteTurnSpread(turn.userId, turn.size, turn.spread, w, mode);
    else holdemBetReadNoteTurn(turn.userId, turn.size, turn.region, w, mode);
  }
  if (barrel) holdemBetReadNoteBarrel(barrel.userId, barrel.barrel, w, mode);
  if (turnLine)
    holdemBetReadNoteTurnLine(
      turnLine.userId,
      turnLine.line,
      turnLine.size,
      turnLine.region,
      turnLine.spread ?? null,
      w,
      mode
    );
  if (Array.isArray(raises))
    for (const x of raises)
      holdemBetReadNoteRaise(x.userId, x.street, x.region, x.spread ?? null, w, mode);
  if (Array.isArray(freqs)) for (const f of freqs) holdemBetReadNoteFreq(f, w, mode);
  if (w === 1) holdemBetReadApplyFast(incs, atMs, mode);
}

/**
 * OPPONENT RECORD LONG WINDOW (2026-12-01, lane INFRA; option holdemOwnRecordReadsLongWindow, default OFF): this
 * record's long layer, HorseOmahaBetRead's rule exactly (a separate store of older hands at their age weight, added
 * cell by cell to the recent store's only inside holdemBetReadWithLongWindow(true, ...); such a read states its window).
 */
interface LongLayer {
  baseRows: Map<string, Row>;
  long: StoreState;
  window: OpponentRecordWindow;
}
let longLayer: LongLayer | null = null;
let activeLong: LongLayer | null = null;
/** One stored hand of the long layer. */
export interface HoldemBetReadStoredHand {
  readonly handKey: string;
  readonly atMs: number;
  readonly incs: HoldemBetReadHandIncrements;
}
/** A long-layer builder for the INSTALLED store (HorseOmahaBetRead.omahaBetReadLongBuilder's rule). */
export function holdemBetReadLongBuilder(window: {
  longDays: number;
  halfLifeDays: number;
  throughMs: number;
  nowMs: number;
}): { add(hands: readonly HoldemBetReadStoredHand[]): number; commit(): OpponentRecordWindow } {
  const baseRows = rows;
  const baseSeen = handsSeen;
  const long: StoreState = {
    rows: new Map(),
    fastRows: new Map(),
    freqRows: new Map(),
    handsSeen: new Set(),
  };
  let hands = 0;
  return {
    add(list) {
      let added = 0;
      const before: StoreState = { rows, fastRows, freqRows, handsSeen };
      rows = long.rows;
      fastRows = long.fastRows;
      freqRows = long.freqRows;
      handsSeen = long.handsSeen;
      try {
        for (const h of list) {
          if (!h || !h.handKey || baseSeen.has(h.handKey) || handsSeen.has(h.handKey) || !h.incs)
            continue;
          const w = opponentRecordAgeWeight(window.nowMs - h.atMs, window.halfLifeDays);
          if (!(w > 0)) continue;
          handsSeen.add(h.handKey);
          holdemBetReadApply(h.incs, w);
          added++;
        }
      } finally {
        rows = before.rows;
        fastRows = before.fastRows;
        freqRows = before.freqRows;
        handsSeen = before.handsSeen;
      }
      hands += added;
      return added;
    },
    commit() {
      const w: OpponentRecordWindow = Object.freeze({
        recentHours: OPPONENT_RECORD_RECENT_HOURS,
        longDays: window.longDays,
        halfLifeDays: window.halfLifeDays,
        throughMs: window.throughMs,
        loadedAtMs: window.nowMs,
        hands,
      });
      longLayer = { baseRows, long, window: w };
      return w;
    },
  };
}
export function holdemBetReadLongWindow(): OpponentRecordWindow | null {
  return longLayer?.window ?? null;
}
/** Runs `fn` with every read adding the long layer when `on` and one is loaded for the installed store; else `fn()`. */
export function holdemBetReadWithLongWindow<T>(on: boolean, fn: () => T): T {
  if (!on || !longLayer || rows !== longLayer.baseRows || activeLong) return fn();
  activeLong = longLayer;
  try {
    return fn();
  } finally {
    activeLong = null;
  }
}
let longRowsTaken = 0;
/** How many reads have taken a long-layer row since the process started (the frame's receipt reads the change). */
export function holdemBetReadLongRowsTaken(): number {
  return longRowsTaken;
}
export function holdemBetReadActiveWindow(): OpponentRecordWindow | null {
  return activeLong?.window ?? null;
}
export function holdemBetReadDropLong(): void {
  longLayer = null;
  activeLong = null;
}
/**
 * THE ONE OPPONENT RECORD (option opponentRecordIsOnePerPlayer, default OFF; lane SEATJOIN 2026-12-05, bars SJ13/SJ17):
 * HorseOmahaBetRead's rule. A player's cash row lives in his one record (lifetime, every worker, from hand_history),
 * built by this learner's own arithmetic (holdemBetReadRecordRowsOf); inside holdemBetReadWithRecordRows a covered
 * player's cash read is his record row and nothing from this worker's store. Tournament reads (`mode === 'tournament'`)
 * remain strictly isolated on their own partition (N-M1: zero cash/tournament cross-contamination). Outside it every
 * read is as before.
 */
export type HoldemBetReadRecordRow = number[];
export const HOLDEM_BET_READ_ROW_SLOTS = SLOTS;
/** Per covered player (lower-case id): his cash row, or null when the record holds none (no record, never the store's). */
export type HoldemBetReadRecordRows = Readonly<Record<string, HoldemBetReadRecordRow | null>>;
let recordRows: HoldemBetReadRecordRows | null = null;
/** The decision worker's install (OpponentRecordDecision.installDecisionRecord): this decision's covered players' rows,
 *  or null (nothing covered: every read as before). Replaced by the next decision's install. */
export function holdemBetReadSetRecordRows(byUser: HoldemBetReadRecordRows | null): void {
  recordRows = byUser;
}
export function holdemBetReadWithRecordRows<T>(
  byUser: HoldemBetReadRecordRows | null | undefined,
  fn: () => T
): T {
  if (!byUser) return fn();
  const before = recordRows;
  recordRows = byUser;
  try {
    return fn();
  } finally {
    recordRows = before;
  }
}
/** Run `fn` with recordRows masked to null (keeps shadow / off decisions strictly isolated when a record packet is installed). */
export function holdemBetReadWithoutRecordRows<T>(fn: () => T): T {
  if (recordRows === null) return fn();
  const before = recordRows;
  recordRows = null;
  try {
    return fn();
  } finally {
    recordRows = before;
  }
}
/** A stored row: SLOTS finite non-negative numbers. */
export function holdemBetReadValidRow(x: unknown): x is HoldemBetReadRecordRow {
  return (
    Array.isArray(x) &&
    x.length === SLOTS &&
    x.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
  );
}
/** One hand's per-player rows by this learner's own arithmetic on a scratch store (the record's writer). Pure. */
export function holdemBetReadRecordRowsOf(
  incs: HoldemBetReadHandIncrements
): Map<string, HoldemBetReadRecordRow> {
  const scratch = holdemBetReadNewStore();
  const before = holdemBetReadUseStore(scratch);
  const long = activeLong;
  const rec = recordRows;
  const recencyOn = activeRecency;
  const recencyAt = activeRecencyAtMs;
  activeLong = null;
  recordRows = null;
  activeRecency = false;
  activeRecencyAtMs = 0;
  try {
    holdemBetReadApply(incs, 1);
  } finally {
    holdemBetReadUseStore(before);
    activeLong = long;
    recordRows = rec;
    activeRecency = recencyOn;
    activeRecencyAtMs = recencyAt;
  }
  return new Map((scratch as unknown as StoreState).rows);
}
/** A read's row: a covered player's cash record row (cash only; tournament stays isolated), else recent + active long. */
function rowGet(k: string, mode: HoldemBetReadMode = 'cash'): Row | undefined {
  if (mode === 'cash' && recordRows && Object.prototype.hasOwnProperty.call(recordRows, k))
    return recordRows[k] ?? undefined;
  const a = rowsMap(mode).get(k);
  if (mode !== 'cash' || !activeLong) return a;
  const b = activeLong.long.rows.get(k);
  if (!b) return a;
  longRowsTaken++;
  if (!a) return b;
  const len = Math.max(a.length, b.length, SLOTS);
  const out = new Array<number>(len).fill(0);
  for (let i = 0; i < len; i++) out[i] = ((a[i] as number) ?? 0) + ((b[i] as number) ?? 0);
  return out;
}

/** A read's frequency row: the recent partition's, plus activeLong.long.freqRows for cash (N-M11). */
function freqRowGet(k: string, mode: HoldemBetReadMode = 'cash'): Row | undefined {
  const a = freqRowsMap(mode).get(k);
  if (mode !== 'cash' || !activeLong) return a;
  const b = activeLong.long.freqRows.get(k);
  if (!b) return a;
  if (!a) return b;
  const len = Math.max(a.length, b.length, 8);
  const out = new Array<number>(len).fill(0);
  for (let i = 0; i < len; i++) out[i] = ((a[i] as number) ?? 0) + ((b[i] as number) ?? 0);
  return out;
}

/** Whether Hold'em reads blend 72h/long cells with the parallel fast-decay recency layer (default false). */
let activeRecency = false;
/** Deterministic decision timestamp (ms, from actionHistory / decisionTimeMs) for read-time fast aging. */
let activeRecencyAtMs = 0;
/** Count of Hold'em reads that applied a fast-recency blend or fold-spiral adjustment. */
let recencyRowsBlended = 0;

export function holdemBetReadWithRecency<T>(on: boolean, fn: () => T, decisionAtMs = 0): T {
  const nextAt = on && Number.isFinite(decisionAtMs) && decisionAtMs > 0 ? decisionAtMs : 0;
  if (on === activeRecency && nextAt === activeRecencyAtMs) return fn();
  const prevOn = activeRecency;
  const prevAt = activeRecencyAtMs;
  activeRecency = on;
  activeRecencyAtMs = nextAt;
  try {
    return fn();
  } finally {
    activeRecency = prevOn;
    activeRecencyAtMs = prevAt;
  }
}

export function holdemBetReadRecencyActive(): boolean {
  return activeRecency;
}

export function holdemBetReadRecencyBlendedMark(): number {
  return recencyRowsBlended;
}

function summarizeRowForPool(
  r: Row,
  rdTurn: number,
  rdRiver: number
): { seen: number; bets: number; shown: number; value: number } {
  let shown = 0;
  let value = 0;
  // River first bets (slots 0..RIVER_SLOTS-1)
  for (let i = 0; i < RIVER_SLOTS; i++) {
    const x = ((r[i] as number) ?? 0) * rdRiver;
    shown += x;
    if (i % HOLDEM_BET_READ_REGIONS < 3) value += x;
  }
  // Turn stabs (RIVER_SLOTS..BARREL_SLOT-1) + turn lines (TURN_LINE_BASE..RAISE_BASE-1)
  for (let i = RIVER_SLOTS; i < BARREL_SLOT; i++) {
    const x = ((r[i] as number) ?? 0) * rdTurn;
    shown += x;
    if ((i - RIVER_SLOTS) % HOLDEM_BET_READ_REGIONS < 3) value += x;
  }
  for (let i = TURN_LINE_BASE; i < RAISE_BASE; i++) {
    const x = ((r[i] as number) ?? 0) * rdTurn;
    shown += x;
    if ((i - TURN_LINE_BASE) % HOLDEM_BET_READ_REGIONS < 3) value += x;
  }
  // Turn + river raises
  for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) {
    const xt = ((r[raiseSlot(0, g)] as number) ?? 0) * rdTurn;
    const xr = ((r[raiseSlot(1, g)] as number) ?? 0) * rdRiver;
    shown += xt + xr;
    if (g < 3) value += xt + xr;
  }
  const seen =
    ((r[FREQ_TURN_SEEN] as number) ?? 0) * rdTurn + ((r[FREQ_RIVER_SEEN] as number) ?? 0) * rdRiver;
  const bets =
    ((r[FREQ_TURN_BETS] as number) ?? 0) * rdTurn + ((r[FREQ_RIVER_BETS] as number) ?? 0) * rdRiver;
  return { seen, bets, shown, value };
}

function summarizeFullRowForPool(
  r: Row,
  fRow: Row | undefined
): { seen: number; bets: number; shown: number; value: number } {
  const base = summarizeRowForPool(r, 1, 1);
  if (!fRow) return base;
  return {
    seen: base.seen + ((fRow[0] as number) ?? 0) + ((fRow[2] as number) ?? 0),
    bets: base.bets + ((fRow[1] as number) ?? 0) + ((fRow[3] as number) ?? 0),
    shown: base.shown,
    value: base.value,
  };
}

function applyRecencyToCell(
  lowUid: string,
  fullRow: Row,
  fullCell: number[],
  fastExtract: (fc: Row) => number[],
  st: 0 | 1,
  isBig: boolean,
  isRaise: boolean,
  mode: HoldemBetReadMode = 'cash'
): number[] {
  if (!activeRecency) return fullCell;
  const fme = fastRowsMap(mode).get(lowUid);
  if (!fme) return fullCell;
  const readDecay = (s: 0 | 1): number => {
    if (!(activeRecencyAtMs > 0)) return 1;
    const last = fme.lastAtMs[s];
    return last > 0 && activeRecencyAtMs > last ? holdemFastTimeDecay(activeRecencyAtMs - last) : 1;
  };
  const rdTurn = readDecay(0);
  const rdRiver = readDecay(1);
  const rd = st === 0 ? rdTurn : rdRiver;
  const fSlow = freqRowGet(lowUid, mode);
  const fullPool = summarizeFullRowForPool(fullRow, fSlow);
  const fastPool = summarizeRowForPool(fme.counts, rdTurn, rdRiver);
  const pooledZ2 = holdemPooledShiftZ2(fullPool, fastPool);

  const fastRaw = fastExtract(fme.counts);
  const fastScaled = fastRaw.map((x) => x * rd);
  const blended = holdemBlendRecencyRegions(fullCell, fastScaled, { isBig, pooledZ2 });

  // Fold-spiral breaker on first bets (turn/river): detects uncontested bet surges over the player's older baseline.
  let pseudoNonValue = 0;
  let excessFrac = 0;
  if (!isRaise) {
    const seenIdx = st === 0 ? FREQ_TURN_SEEN : FREQ_RIVER_SEEN;
    const betsIdx = st === 0 ? FREQ_TURN_BETS : FREQ_RIVER_BETS;
    const fSlowSeenIdx = st === 0 ? 0 : 2;
    const fSlowBetsIdx = st === 0 ? 1 : 3;
    const fastSeen = ((fme.counts[seenIdx] as number) ?? 0) * rd;
    const fastBets = ((fme.counts[betsIdx] as number) ?? 0) * rd;
    const fullSeen =
      (fSlow ? ((fSlow[fSlowSeenIdx] as number) ?? 0) : 0) + ((fullRow[seenIdx] as number) ?? 0);
    const fullBets =
      (fSlow ? ((fSlow[fSlowBetsIdx] as number) ?? 0) : 0) + ((fullRow[betsIdx] as number) ?? 0);
    const oldSeen = Math.max(0, fullSeen - fastSeen);
    const oldBets = Math.max(0, fullBets - fastBets);
    if (oldSeen >= 15) {
      let fastShownSt = 0;
      if (st === 1) {
        for (let i = 0; i < RIVER_SLOTS; i++) fastShownSt += ((fme.counts[i] as number) ?? 0) * rd;
      } else {
        for (let i = RIVER_SLOTS; i < BARREL_SLOT; i++)
          fastShownSt += ((fme.counts[i] as number) ?? 0) * rd;
        for (let i = TURN_LINE_BASE; i < RAISE_BASE; i++)
          fastShownSt += ((fme.counts[i] as number) ?? 0) * rd;
      }
      const unshownFastBets = Math.max(0, fastBets - fastShownSt);
      const spiral = holdemFoldSpiralPseudoNonValue({
        fastSeen,
        fastStreetBets: fastBets,
        refSeen: oldSeen,
        refStreetBets: oldBets,
        unshownFastBets,
      });
      pseudoNonValue = spiral.pseudoNonValue;
      excessFrac = spiral.excessFrac;
    }
  }

  if (!blended.blended && !(pseudoNonValue > 0)) return fullCell;
  recencyRowsBlended++;
  const out = blended.blended ? [...blended.cell] : [...fullCell];
  if (pseudoNonValue > 0) {
    let baseShown = 0;
    for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) baseShown += out[g] as number;
    // Preserve Bayes-implied baseline value share when shown count is very thin (< 2) so we never fabricate 0% value.
    if (baseShown < 2 && excessFrac > 0.05) {
      const impliedValue =
        pseudoNonValue *
        ((1 - excessFrac) / Math.max(0.15, excessFrac)) *
        0.55 *
        ((2 - baseShown) / 2);
      out[0] = (out[0] as number) + impliedValue * 0.4;
      out[1] = (out[1] as number) + impliedValue * 0.35;
      out[2] = (out[2] as number) + impliedValue * 0.25;
    }
    out[HOLDEM_BET_READ_REGIONS - 1] =
      (out[HOLDEM_BET_READ_REGIONS - 1] as number) + pseudoNonValue;
  }
  return out;
}

/** Learn one completed hand (idempotent per handKey). NLH cash or tournament (isolated mode partitions, N-M1), one board, no bomb pot. Never throws. */
export function holdemBetReadLearn(
  hand: HoldemBetReadHand,
  /** OPPONENT RECORD LONG WINDOW: told the hand's increments once learned (cash durable record's writer only) */
  sink?: (incs: HoldemBetReadHandIncrements) => void
): boolean {
  try {
    if (String(hand.variant ?? '').toLowerCase() !== 'nlh') return false;
    if (hand.mode !== 'cash' && hand.mode !== 'tournament') return false;
    const mode: HoldemBetReadMode = hand.mode;
    if (hand.bombPot === true || (hand.boardCount ?? 1) !== 1) return false;
    const seen = handsSeenSet(mode);
    if (!hand.handKey || seen.has(hand.handKey)) return false;
    seen.add(hand.handKey);
    while (seen.size > HANDS_SEEN_MAX) seen.delete(seen.values().next().value!);
    const incs: HoldemBetReadHandIncrements = {
      river: holdemBetReadIncrementOf(hand),
      turn: holdemBetReadTurnIncrementOf(hand),
      barrel: holdemBetReadBarrelIncrementOf(hand),
      turnLine: holdemBetReadTurnLineIncrementOf(hand),
      raises: holdemBetReadRaiseIncrementsOf(hand),
      freqs: holdemBetReadFreqIncrementsOf(hand),
    };
    holdemBetReadApply(incs, 1, holdemBetReadHandTimeMs(hand), mode);
    // Persist ONLY cash increments to the durable cash long-window store (never contaminate cash with tournament).
    if (mode === 'cash' && sink)
      try {
        // Persist shown/mucked/giveUp increments to the durable long-window store (excluding transient memory-only freqs).
        sink({
          river: incs.river,
          turn: incs.turn,
          barrel: incs.barrel,
          ...(incs.turnLine ? { turnLine: incs.turnLine } : {}),
          ...(incs.raises && incs.raises.length > 0 ? { raises: incs.raises } : {}),
        });
      } catch {
        /* the durable record's writer never unlearns the hand */
      }
    return true;
  } catch {
    return false;
  }
}

/** A record cell: counts by region; read with the long layer it also STATES ITS WINDOW (a property JSON does not carry). */
export type HoldemBetReadCell = number[] & { window?: OpponentRecordWindow };
function stated(cell: number[], mode: HoldemBetReadMode = 'cash'): HoldemBetReadCell {
  return mode === 'cash' && activeLong ? Object.assign(cell, { window: activeLong.window }) : cell;
}

/**
 * His record for a river first bet on `line` of `ratio` pots: counts by region of his shown heads-up river first bets
 * in that cell (that line, that size cell); null when he has no row. One function for everyone.
 */
export function holdemBetReadOf(
  userId: string | null | undefined,
  line: HoldemBetReadLine,
  ratio: number,
  mode: HoldemBetReadMode = 'cash'
): HoldemBetReadCell | null {
  if (!userId) return null;
  const low = userId.toLowerCase();
  const r = rowGet(low, mode);
  if (!r) return null;
  const l = HOLDEM_BET_READ_LINES.indexOf(line);
  if (l < 0) return null;
  const s = holdemBetReadSizeIndex(ratio);
  const extract = (row: Row): number[] => {
    const out = new Array<number>(HOLDEM_BET_READ_REGIONS).fill(0);
    for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) out[g] = (row[slot(l, s, g)] as number) ?? 0;
    return out;
  };
  const cell = applyRecencyToCell(low, r, extract(r), extract, 1, s >= 2, false, mode);
  return stated(cell, mode);
}

/**
 * His turn-stab record for a bet of `ratio` pots: counts by region of his first bets of a heads-up turn after a
 * checked flop in that size cell (shown, mucked or given up); null when he has no row. One function for everyone.
 */
export function holdemBetReadTurnOf(
  userId: string | null | undefined,
  ratio: number,
  mode: HoldemBetReadMode = 'cash'
): HoldemBetReadCell | null {
  if (!userId) return null;
  const low = userId.toLowerCase();
  const r = rowGet(low, mode);
  if (!r) return null;
  const s = holdemBetReadSizeIndex(ratio);
  const extract = (row: Row): number[] => {
    const out = new Array<number>(HOLDEM_BET_READ_REGIONS).fill(0);
    for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++) out[g] = (row[turnSlot(s, g)] as number) ?? 0;
    return out;
  };
  const cell = applyRecencyToCell(low, r, extract(r), extract, 0, s >= 2, false, mode);
  return stated(cell, mode);
}

/**
 * His record of first bets of a heads-up turn AFTER A FLOP WAGER on flop line `line`
 * ('b' he made the flop's last wager / barrel, 'c' the other player did / probe) of `ratio` pots.
 */
export function holdemBetReadTurnLineOf(
  userId: string | null | undefined,
  line: 'b' | 'c',
  ratio: number,
  mode: HoldemBetReadMode = 'cash'
): HoldemBetReadCell | null {
  if (!userId) return null;
  const low = userId.toLowerCase();
  const r = rowGet(low, mode);
  if (!r) return null;
  const l = line === 'b' ? 0 : 1;
  const s = holdemBetReadSizeIndex(ratio);
  const extract = (row: Row): number[] => {
    const out = new Array<number>(HOLDEM_BET_READ_REGIONS).fill(0);
    for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++)
      out[g] = (row[turnLineSlot(l, s, g)] as number) ?? 0;
    return out;
  };
  const cell = applyRecencyToCell(low, r, extract(r), extract, 0, s >= 2, false, mode);
  return stated(cell, mode);
}

/**
 * His record of raises of a heads-up turn ('turn') or river ('river') first bet: counts by region on
 * that street's board (shown, mucked, or turn give-up); null when he has no row.
 */
export function holdemBetReadRaiseOf(
  userId: string | null | undefined,
  street: 'turn' | 'river',
  mode: HoldemBetReadMode = 'cash'
): HoldemBetReadCell | null {
  if (!userId) return null;
  const low = userId.toLowerCase();
  const r = rowGet(low, mode);
  if (!r) return null;
  const st: 0 | 1 = street === 'turn' ? 0 : 1;
  const extract = (row: Row): number[] => {
    const out = new Array<number>(HOLDEM_BET_READ_REGIONS).fill(0);
    for (let g = 0; g < HOLDEM_BET_READ_REGIONS; g++)
      out[g] = (row[raiseSlot(st, g)] as number) ?? 0;
    return out;
  };
  const cell = applyRecencyToCell(low, r, extract(r), extract, st, true, true, mode);
  return stated(cell, mode);
}

/** His river after his called turn stabs on a checked flop: spots and barrels; null when he has no row. */
export function holdemBetReadBarrelOf(
  userId: string | null | undefined,
  mode: HoldemBetReadMode = 'cash'
): { spots: number; barrels: number; window?: OpponentRecordWindow } | null {
  if (!userId) return null;
  const r = rowGet(userId.toLowerCase(), mode);
  if (!r) return null;
  return {
    spots: r[BARREL_SLOT] as number,
    barrels: r[BARREL_SLOT + 1] as number,
    ...(mode === 'cash' && activeLong ? { window: activeLong.window } : {}),
  };
}

/** Public HU turn/river action frequency counters for `userId` (merges activeLong.long.freqRows for cash, N-M11). */
export interface HoldemBetReadFreqCounts {
  turnSeen: number;
  turnBets: number;
  riverSeen: number;
  riverBets: number;
  turnRaiseSeen: number;
  turnRaises: number;
  riverRaiseSeen: number;
  riverRaises: number;
  window?: OpponentRecordWindow;
}
export function holdemBetReadFreqOf(
  userId: string | null | undefined,
  mode: HoldemBetReadMode = 'cash'
): HoldemBetReadFreqCounts | null {
  if (!userId) return null;
  const f = freqRowGet(userId.toLowerCase(), mode);
  if (!f) return null;
  return {
    turnSeen: (f[0] as number) ?? 0,
    turnBets: (f[1] as number) ?? 0,
    riverSeen: (f[2] as number) ?? 0,
    riverBets: (f[3] as number) ?? 0,
    turnRaiseSeen: (f[4] as number) ?? 0,
    turnRaises: (f[5] as number) ?? 0,
    riverRaiseSeen: (f[6] as number) ?? 0,
    riverRaises: (f[7] as number) ?? 0,
    ...(mode === 'cash' && activeLong ? { window: activeLong.window } : {}),
  };
}
