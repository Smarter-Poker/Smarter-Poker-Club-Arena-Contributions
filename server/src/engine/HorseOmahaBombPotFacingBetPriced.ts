/**
 * omahaBombPotFacingBetIsPriced (default OFF, read === true; PLO-OWNER lead-14 worker BOMBPOT 2026-12-03, v2 worker
 * BOMBPOT2 2026-12-04; plo-lead7-01TLQer8/l14-bombpot/BUILD.md, bars BARS.md sha256 b412832a...).
 *
 * Scope: PLO5 cash, high only, a bomb pot dealt on exactly two boards, flop/turn/river, the Horse facing a wager.
 * PLO4, PLO6 and single-board bomb pots are not gradeable on the people data (4 / 1 / 0 hands in 14 days) and are
 * untouched.
 *
 * Why: in a bomb pot every priced facing-bet option stands aside ("no bomb pot"), so the V38 verdict decided with the
 * equity against EVERY live opponent (players still to act counted as showdown contenders) priced against a heads-up
 * pot (the pot and the bet only), the V40 class cap read from one board, and the V36 / V86 raises were coin flips
 * (fastRandom() < 0.85 / 0.9 after a "lock" measured against the whole dealt range; a hash below 0.78).
 *
 * The price: contenders are the bettor and the players who matched the wager; each player still to act continues
 * with people's measured bomb-pot continue rate for the street and, when he does, the pot grows by his call. The
 * equity is the engine's correlated two-board sample against those contenders with the engine's own postflop bands,
 * the bettor's hand drawn from the top of his band by PEOPLE's measured bomb-pot betting frequency for the street
 * and the size (no preflop filter: nobody chose to play a bomb pot).
 *   EV(call) = sum_k P(k) * R * E(in + k) * (pot + toCall * (1 + k)) * (1 - ded) - toCall
 * A fold becomes a call only when EV(call) > +SE, a call a fold only when EV(call) < -SE (SE = the sample's error);
 * inside the error the ruled action stands. A raise is never a roll: raise (a pot raise) only when EV(call) > 0 and
 * the equity against the contenders with the bettor narrowed to the hands people RAISE with is at least 0.5 + its
 * error (each further chip goes in against the hands that would put it in); otherwise call or fold by the price.
 * Deterministic per node (the read is seeded from the node); draws no decision roll.
 *
 * v1 -> v2 (v1 graded NOT MET: cost 5.3x / 5.5x against 3; the call-call-fold line -9.26 +/- 3.03 bb, n 44):
 *  - cost: v1 made up to three 400-deal reads per decision (the contenders, then contenders + k for the two likeliest
 *    k), 10.7 ms of a 13.5 ms decision against 2.7 ms off. v2 makes ONE read: the sampler returns the equity against
 *    the first m opponents for every m from the same deals (contenders first, players still to act after), and the
 *    price is cached per node, so a node decided twice (second look, replays) is priced once.
 *  - range: v1 drew the bettor from the engine's generic postflop bands, nearly the whole dealt range in a bomb pot,
 *    and so overstated marginal calls (calls it rated +0.2..+0.5 pot realised -41 bb, n 29). v2 draws him from the
 *    top BOMB_POT_PEOPLE_BET share of his band (what people bet with on that street at that size).
 *  - every number of further callers is counted (v1 kept the two likeliest); raises are priced against the raising
 *    range, so fewer.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  restoreFastRandom,
  saveFastRandom,
  seedFastRandom,
  simulateCorrelatedMultiBoardEquity,
  variantInfo,
  type MultiBoardOppGate,
  type OppPostflopRead,
} from './HorseEval.js';
import { realizationFactor } from './GtoFacingDefenseV32.js';
import {
  OMAHA_BET_READ_MIN_SHOWN,
  OMAHA_BET_READ_Q_MAX,
  OMAHA_BET_READ_Q_MIN,
  omahaBetReadBluffShare,
  omahaBetReadIsLaterBarrel,
  omahaBetReadOf,
  omahaOwnRecordKeyOf,
  omahaOwnRecordOf,
  type OmahaBetRead,
} from './HorseOmahaBetRead.js';
import {
  omahaPeopleCellKeyOf,
  omahaPeopleFlopCell,
  omahaPeopleNonTop20Reference,
  omahaPeoplePriorRecordRatio,
} from './HorseOmahaFacingBetPeoplePrior.js';
import { potFraction } from './HorseRecordKey.js';
import { noteFire } from './BrainTelemetry.js';

/** People's answers to a wager in PLO5 bomb pots (call or raise = continue), FIT window 2026-11-19T23:30Z to
 *  2026-11-26T23:30Z, people-present hands only (l14-bombpot/BUILD.md). Never refitted on the held-out week. */
export const BOMB_POT_PEOPLE_CONTINUE: Readonly<
  Record<'flop' | 'turn' | 'river', { k: number; n: number }>
> = Object.freeze({
  flop: Object.freeze({ k: 14, n: 31 }),
  turn: Object.freeze({ k: 18, n: 31 }),
  river: Object.freeze({ k: 7, n: 28 }),
});

/** People's bets when checked to in PLO5 two-board bomb pots, same FIT window (89 hands;
 *  l14-bombpot/v2/people_bet.py): `any` = bets of any size per opportunity, `big` = bets of at least BOMB_POT_BIG_BET
 *  of the pot. A bet of at least that size is read as the bettor's top big.k/n, a smaller one as his top any.k/n.
 *  Never refitted on the held-out week. */
export const BOMB_POT_PEOPLE_BET: Readonly<
  Record<
    'flop' | 'turn' | 'river',
    { any: { k: number; n: number }; big: { k: number; n: number } }
  >
> = Object.freeze({
  flop: Object.freeze({
    any: Object.freeze({ k: 23, n: 61 }),
    big: Object.freeze({ k: 21, n: 61 }),
  }),
  turn: Object.freeze({
    any: Object.freeze({ k: 15, n: 43 }),
    big: Object.freeze({ k: 13, n: 43 }),
  }),
  river: Object.freeze({
    any: Object.freeze({ k: 9, n: 24 }),
    big: Object.freeze({ k: 8, n: 24 }),
  }),
});
export const BOMB_POT_BIG_BET = 0.67;
/** People's raises facing a wager, same window, flop + turn + river pooled (2 + 1 + 1 of 31 + 31 + 28; per street
 *  too thin to stand alone). A raiser, and a bettor priced for a raise, is read as his top k/n. */
export const BOMB_POT_PEOPLE_RAISE: Readonly<{ k: number; n: number }> = Object.freeze({
  k: 4,
  n: 90,
});

/** v3 (BOMBPOT3, bars b412832a + addendum 69df7a62): people's SHOWN first bets of PLO5 two-board bomb pots in the FIT
 *  window, classified at the bet street: k = bets from OUTSIDE the bettor's top F (F = BOMB_POT_PEOPLE_BET any) by the
 *  gate score, n = shown bets (l14-bombpot/v3/fitq.out; shown holdings only). Never refitted on the held-out week. */
export const BOMB_POT_PEOPLE_SHOWN_OUTSIDE: Readonly<
  Record<'flop' | 'turn' | 'river' | 'pooled', { k: number; n: number }>
> = Object.freeze({
  flop: Object.freeze({ k: 4, n: 6 }),
  turn: Object.freeze({ k: 4, n: 9 }),
  river: Object.freeze({ k: 1, n: 5 }),
  pooled: Object.freeze({ k: 9, n: 20 }),
});
/** v4 (BOMBPOT4): the raise is NOT priced here. People's answers to a raise in PLO5 two-board bomb pots were 2 in the
 *  FIT window (river 2 folds of 2) and about 3-4 a week since (1-2 people): too few to price the bettor's answer to a
 *  raise. In scope the raise is the existing rule's, its roll replaced by a fixed rule (bombPotFixedRaiseHolds). */
/** v3: pseudo-counts each thin level is shrunk with toward the next (cell -> pooled bomb-pot cell -> theory). Fixed
 *  in the addendum before the build. */
export const BOMB_POT_SHRINK_K = 10;

/** cell -> pooled -> theory, each level shrunk with BOMB_POT_SHRINK_K pseudo-counts; the share and its error. */
export function bombPotShrunkShare(
  cell: { k: number; n: number },
  pooled: { k: number; n: number },
  theory: number
): { p: number; se: number } {
  const K = BOMB_POT_SHRINK_K;
  const t = Math.max(0.01, Math.min(0.99, theory));
  const pool = (pooled.k + K * t) / (pooled.n + K);
  const p = (cell.k + K * pool) / (cell.n + K);
  return { p, se: Math.sqrt((p * (1 - p)) / (cell.n + K + 1)) };
}

/** v3: the share of the bettor's bets from outside his top F: people (cell -> pooled -> theory s / (1 + 2s)), then
 *  his OWN record where the bet read has one (the existing one rule, omahaBetReadBluffShare). */
export function bombPotBluffShare(
  street: 'flop' | 'turn' | 'river',
  potFrac: number,
  read: OmahaBetRead | null
): number {
  const sz = Math.max(0.05, potFrac);
  const people = bombPotShrunkShare(
    BOMB_POT_PEOPLE_SHOWN_OUTSIDE[street],
    BOMB_POT_PEOPLE_SHOWN_OUTSIDE.pooled,
    sz / (1 + 2 * sz)
  ).p;
  return read ? omahaBetReadBluffShare(people, read) : people;
}

/** v3: his bet frequency scaled by his own record (bets / seen against the population's, shrunk as the one rule
 *  shrinks it); the people's frequency without a record. */
export function bombPotBetFrequency(peopleF: number, read: OmahaBetRead | null): number {
  if (!read || !(read.popSeen > 0) || !(read.popBets > 0)) return peopleF;
  const fPop = read.popBets / read.popSeen;
  const fHim = (fPop * 30 + read.bets) / (30 + read.seen);
  return Math.max(0.02, Math.min(0.95, (peopleF * fHim) / fPop));
}

/** v3: the weight, relative to his top F, at which hands below it are in his betting range (P(bet | below) /
 *  P(bet | top) = (qF / (1 - F)) / (1 - q)); 0 = the hard cut. */
export function bombPotBelowWeight(F: number, q: number): number {
  return F < 1 && q > 0 && q < 1 ? Math.min(1, (q * F) / ((1 - F) * (1 - q))) : 0;
}

/** Sample size of the one joint two-board equity read per node. */
export const BOMB_POT_PRICE_ITERATIONS = 400;
/** A priced raise needs at least this many deals, from at least this many distinct hands, with the bettor inside
 *  his raising range. */
export const BOMB_POT_RAISE_MIN_SAMPLES = 30;
export const BOMB_POT_RAISE_MIN_HANDS = 8;

export interface BombPotPriceInput {
  enabled: boolean;
  tournament: boolean;
  inPosition: boolean;
  /** the call's share of the pot lost to rake and jackpot (the facing-bet verdicts' deduction) */
  deduction: number;
  telemetry: boolean;
  /** v3: read the bettor's own record (memory on) */
  ownRecord?: boolean;
}

export interface BombPotPrice {
  evCall: number;
  se: number;
  eqContenders: number;
  seContenders: number;
  /** equity against the contenders with the bettor inside the range people raise with (null: no bettor read or too
   *  few deals) */
  eqVsRaiseRange: number | null;
  seVsRaiseRange: number;
  /** v4: the Horse's equity against the bettor ALONE, his range weighted as above (null: no bettor read); the fixed
   *  in-scope raise rule reads it (bombPotFixedRaiseHolds) */
  eqBettor: number | null;
  seBettor: number;
  /** v3: his bet frequency and the share of his bets from outside his top F that drew his range; whether his own
   *  record moved them */
  betShare: number;
  bluffShare: number;
  ownRecord: boolean;
  /** the share of his band the bettor's hand is drawn from (1 = no bettor read), and whether he raised */
  bettorTop: number;
  bettorRaised: boolean;
  /** deals the read took (BOMB_POT_FIRST_LOOK when the first look was already clear) */
  samples: number;
  contenders: number;
  stillToAct: number;
  toCall: number;
  pot: number;
}

function streetOf(gs: HorseGameStateV2): 'flop' | 'turn' | 'river' | null {
  const s = String(gs.stage ?? '');
  return s === 'flop' || s === 'turn' || s === 'river' ? s : null;
}

/** True when the option governs this decision (pure: public state only). */
export function bombPotPricedInScope(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  enabled: boolean,
  tournament: boolean
): boolean {
  if (!enabled || gs.bombPot !== true || tournament) return false;
  if (String(gs.gameVariant ?? '').toLowerCase() !== 'plo5') return false;
  const b2 = gs.communityCards2 ?? [];
  const b3 = gs.communityCards3 ?? [];
  if (b2.length < 3 || b3.length > 0 || (gs.communityCards ?? []).length < 3) return false;
  if (streetOf(gs) === null) return false;
  const vi = variantInfo('plo5');
  if (!vi.isOmaha || vi.isHiLo) return false;
  return (
    Math.max(0, (gs.currentBet ?? 0) - (player.bet ?? 0)) > 1e-9 &&
    (player.cards ?? []).length === 5
  );
}

function binom(n: number, k: number, p: number): number {
  let c = 1;
  for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1);
  return c * p ** k * (1 - p) ** (n - k);
}

/** The public read of the wager the Horse faces: who holds it, whether he raised, and its size against the pot. */
export function bombPotBettorRead(
  heroSeat: number,
  gs: HorseGameStateV2,
  street: 'flop' | 'turn' | 'river'
): { seat: number; raised: boolean; top: number; potFrac: number } | null {
  const cur = gs.currentBet ?? 0;
  const holders = new Set(
    gs.players
      .filter((p) => p.seat !== heroSeat && !p.is_folded && (p.bet ?? 0) >= cur - 1e-9 && cur > 0)
      .map((p) => p.seat)
  );
  if (holders.size === 0) return null;
  const hist = (gs.actionHistory ?? []).filter((a) => a.stage === street);
  let seat = -1;
  let at = -1;
  for (let i = hist.length - 1; i >= 0; i--) {
    const a = hist[i];
    if (
      holders.has(a.seat) &&
      (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in')
    ) {
      seat = a.seat;
      at = i;
      break;
    }
  }
  if (seat < 0) return null;
  let raised = false;
  for (let i = 0; i < at; i++) {
    const a = hist[i];
    if (a.seat === seat) continue;
    if (
      a.action === 'bet' ||
      a.action === 'raise' ||
      (a.action === 'all_in' && a.isFullRaise === true)
    )
      raised = true;
  }
  const streetIn = gs.players.reduce((s, p) => s + Math.max(0, p.bet ?? 0), 0);
  const before = Math.max(1e-9, (gs.pot ?? 0) - streetIn);
  if (raised)
    return {
      seat,
      raised,
      top: BOMB_POT_PEOPLE_RAISE.k / BOMB_POT_PEOPLE_RAISE.n,
      potFrac: cur / before,
    };
  const cell = BOMB_POT_PEOPLE_BET[street];
  const big = cur / before >= BOMB_POT_BIG_BET - 1e-9;
  const c = big ? cell.big : cell.any;
  return { seat, raised, top: c.k / c.n, potFrac: cur / before };
}

const PRICE_CACHE_MAX = 512;
const priceCache = new Map<string, BombPotPrice | null>();

/** Forget every cached price (the cost law measures the cold price with it). */
export function clearBombPotPriceCache(): void {
  priceCache.clear();
}

function cardsKey(cs: readonly Card[] | undefined): string {
  return (cs ?? []).map((c) => `${c.rank}${c.suit[0]}`).join('');
}

function nodeKey(player: SeatPlayer, gs: HorseGameStateV2, street: string): string {
  const seats = gs.players
    .map(
      (p) =>
        `${p.seat}:${p.bet ?? 0}:${p.stack ?? 0}:${p.is_folded ? 1 : 0}${p.is_all_in ? 1 : 0}${p.is_sitting_out ? 1 : 0}`
    )
    .join(',');
  const hist = (gs.actionHistory ?? [])
    .map(
      (a) => `${a.stage[0]}${a.seat}${a.action}${a.amount ?? 0}${a.isFullRaise === true ? 'R' : ''}`
    )
    .join(';');
  return [
    street,
    player.seat,
    gs.dealerSeat ?? 0,
    cardsKey(player.cards),
    cardsKey(player.knownDeadCards),
    cardsKey(gs.communityCards),
    cardsKey(gs.communityCards2),
    gs.pot ?? 0,
    gs.currentBet ?? 0,
    gs.bigBlind ?? 0,
    seats,
    hist,
  ].join('|');
}

function seedOf(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0 || 1;
}

/** Error of a mean share over `n` deals; a pooled hand sample of `pool` hands adds its own (1/n + 1/pool). */
const seOf = (e: number, n: number, pool = Infinity) =>
  Math.sqrt(
    Math.max(e * (1 - e), 0.0025) *
      (1 / Math.max(1, n) + (Number.isFinite(pool) ? 1 / Math.max(1, pool) : 0))
  );

/** The deals a sequential read takes before it may stop, and the margin (in errors) that lets it stop. */
export const BOMB_POT_FIRST_LOOK = 200;
const CLEAR_MARGIN = 3;

interface ReadShape {
  inn: number;
  yet: number;
  /** Expected main-pot addition per continuing player still to act (capped by each player's call and Hero's cap). */
  meanYetCall: number;
  /** True when Hero's call puts Hero all-in (100% equity realization on flop/turn). */
  allInCall: boolean;
  bettor: { seat: number; raised: boolean; top: number; potFrac: number } | null;
  pool: number;
  betShare: number;
  bluffShare: number;
  ownRecord: boolean;
}

function priceFrom(
  prefix: number[],
  samples: number,
  tight: number[],
  tightN: number,
  tightHands: number,
  shape: ReadShape,
  street: 'flop' | 'turn' | 'river',
  toCall: number,
  pot: number,
  inp: BombPotPriceInput
): BombPotPrice {
  const cont = BOMB_POT_PEOPLE_CONTINUE[street];
  const c = cont.k / cont.n;
  const R = shape.allInCall ? 1 : realizationFactor({ street, inPosition: inp.inPosition });
  const pay = Math.max(0, 1 - inp.deduction);
  let ev = -toCall;
  let se = 0;
  for (let k = 0; k <= shape.yet; k++) {
    const w = binom(shape.yet, k, c);
    const e = prefix[shape.inn + k];
    const scale = w * R * (pot + toCall + k * shape.meanYetCall) * pay;
    ev += scale * e;
    // one sample prices every k, so the errors add (fully correlated), never in quadrature
    se += scale * seOf(e, samples, shape.pool);
  }
  const eqIn = prefix[shape.inn];
  const raiseRead =
    shape.bettor !== null &&
    tightN >= BOMB_POT_RAISE_MIN_SAMPLES &&
    tightHands >= BOMB_POT_RAISE_MIN_HANDS;
  const eqR = raiseRead ? tight[shape.inn] : null;
  return {
    evCall: ev,
    se,
    eqContenders: eqIn,
    seContenders: seOf(eqIn, samples, shape.pool),
    eqVsRaiseRange: eqR,
    seVsRaiseRange: eqR === null ? 1 : seOf(eqR, tightN, tightHands),
    eqBettor: shape.bettor !== null && shape.inn >= 1 ? prefix[1] : null,
    seBettor: shape.bettor !== null && shape.inn >= 1 ? seOf(prefix[1], samples, shape.pool) : 1,
    betShare: shape.bettor ? shape.bettor.top : 1,
    bluffShare: shape.bluffShare,
    ownRecord: shape.ownRecord,
    bettorTop: shape.bettor ? shape.bettor.top : 1,
    bettorRaised: shape.bettor?.raised === true,
    contenders: shape.inn,
    stillToAct: shape.yet,
    toCall,
    pot,
    samples,
  };
}

/** True when the first look already gives the call/fold answer the full read would (EV(call) clears zero by
 *  CLEAR_MARGIN errors). */
function firstLookIsClear(p: BombPotPrice): boolean {
  return Math.abs(p.evCall) >= CLEAR_MARGIN * p.se;
}

const seOfExported = seOf;
export { seOfExported as bombPotShareError };

/** The price of continuing (exported for the law and the lane's replay). One read per node, cached per node. */
export function bombPotFacingBetPrice(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  inp: BombPotPriceInput
): BombPotPrice | null {
  const street = streetOf(gs);
  if (street === null) return null;
  const stack = Math.max(0, player.stack ?? 0);
  const heroBet = Math.max(0, player.bet ?? 0);
  const cur = gs.currentBet ?? 0;
  const rawToCall = Math.max(0, cur - heroBet);
  const toCall = Math.min(stack, rawToCall);
  if (!(toCall > 0)) return null;
  const heroCap = heroBet + stack;
  let excessOnStreet = 0;
  for (const p of gs.players) {
    if (p.seat === player.seat) continue;
    const pb = Math.max(0, p.bet ?? 0);
    if (pb > heroCap) excessOnStreet += pb - heroCap;
  }
  const uncallable = Math.max(Math.max(0, rawToCall - stack), excessOnStreet);
  const pot = Math.max(0, (gs.pot ?? 0) - uncallable);
  const allInCall = toCall >= stack - 1e-9;
  const live = gs.players.filter(
    (p) => p.seat !== player.seat && !p.is_folded && (!p.is_sitting_out || p.is_all_in)
  );
  const node = nodeKey(player, gs, street);
  const bettor = live.length > 0 ? bombPotBettorRead(player.seat, gs, street) : null;
  // v3: his range is WEIGHTED (top F at 1 - q, below at qF / (1 - F)); F and q from people, moved by his own record
  // Resolved BEFORE checking priceCache so different bettors or mutated opponent records never return stale prices.
  const bettorP = bettor ? gs.players.find((p) => p.seat === bettor.seat) : undefined;
  let read: OmahaBetRead | null = null;
  let ownRec: { shown: number; value: number } | null = null;
  if (bettor && !bettor.raised && inp.ownRecord === true && bettorP?.user_id) {
    try {
      const laterBarrel = omahaBetReadIsLaterBarrel(gs.actionHistory, street, bettor.seat);
      read = omahaBetReadOf(bettorP.user_id, 'plo5', street, bettor.potFrac, false, laterBarrel);
      if (read === null && (street === 'flop' || street === 'turn')) {
        const rec = omahaOwnRecordOf(
          bettorP.user_id,
          omahaOwnRecordKeyOf({
            game: 'plo5',
            street,
            size: potFraction(bettor.potFrac),
            line: 'any',
            countsHidden: false,
          })
        );
        if (rec && rec.shown >= OMAHA_BET_READ_MIN_SHOWN - 1e-9) {
          ownRec = rec;
        }
      }
    } catch {
      read = null;
      ownRec = null;
    }
  }
  const F = bettor ? (bettor.raised ? bettor.top : bombPotBetFrequency(bettor.top, read)) : 1;
  let q = bettor && !bettor.raised ? bombPotBluffShare(street, bettor.potFrac, read) : 0;
  let hasOwnRecord = read !== null && read.source === 'person';
  if (bettor && !bettor.raised && read === null && ownRec !== null) {
    const multiway = live.length > 1;
    const ref =
      street === 'flop'
        ? {
            value: omahaPeopleFlopCell(bettor.potFrac, false, multiway).nonTop20,
            key: omahaPeopleCellKeyOf('flop', bettor.potFrac, false, multiway),
          }
        : omahaPeopleNonTop20Reference('turn', bettor.potFrac, false, multiway);
    const { ratio, shown } = omahaPeoplePriorRecordRatio(
      ownRec,
      ref,
      undefined,
      street === 'flop' ? 'flopPeoplePrior' : 'peoplePrior'
    );
    if (shown >= OMAHA_BET_READ_MIN_SHOWN - 1e-9) {
      q = Math.max(OMAHA_BET_READ_Q_MIN, Math.min(OMAHA_BET_READ_Q_MAX, q * ratio));
      hasOwnRecord = true;
    }
  }
  const key = [
    node,
    inp.inPosition ? 1 : 0,
    inp.deduction,
    inp.ownRecord === true ? 1 : 0,
    bettorP?.user_id ?? '',
    F.toFixed(6),
    q.toFixed(6),
    hasOwnRecord ? 1 : 0,
  ].join('|');
  if (priceCache.has(key)) return priceCache.get(key) ?? null;
  let out: BombPotPrice | null = null;
  if (live.length > 0) {
    const reads: Array<OppPostflopRead | null> = [];
    let bands: Array<[number, number] | null>;
    try {
      bands = HorseMind.bandsForOpponents(
        player.seat,
        gs.players,
        gs.actionHistory,
        gs.bigBlind,
        true,
        gs.communityCards,
        reads,
        HorseMind.initialPublicMoney(gs.players, gs.actionHistory, gs.pot) ?? undefined
      );
    } catch {
      bands = live.map(() => null);
    }
    const order = live.map((p, i) => ({ p, i }));
    const isIn = (p: SeatPlayer) => p.is_all_in || (p.bet ?? 0) >= cur - 1e-9;
    const inn = order
      .filter((x) => isIn(x.p))
      .sort((a, b) => (a.p.seat === bettor?.seat ? -1 : b.p.seat === bettor?.seat ? 1 : 0));
    const yet = order.filter((x) => !isIn(x.p));
    const sorted = [...inn, ...yet];
    const yetContribSum = yet.reduce((sum, x) => {
      const pBet = Math.max(0, x.p.bet ?? 0);
      const pStack = Math.max(0, x.p.stack ?? 0);
      const pNewTotal = Math.min(cur, pBet + pStack);
      return sum + Math.max(0, Math.min(pNewTotal, heroCap) - Math.min(pBet, heroCap));
    }, 0);
    const meanYetCall = yet.length > 0 ? yetContribSum / yet.length : 0;
    const below = bombPotBelowWeight(F, q);
    const bettorF = bettor ? { ...bettor, top: F } : null;
    const gates: Array<MultiBoardOppGate | null> = sorted.map((x) =>
      bettorF && x.p.seat === bettorF.seat
        ? {
            fraction: F,
            tight: BOMB_POT_PEOPLE_RAISE.k / BOMB_POT_PEOPLE_RAISE.n,
            ...(below > 0 ? { below } : {}),
          }
        : null
    );
    const shape: ReadShape = {
      inn: inn.length,
      yet: yet.length,
      meanYetCall,
      allInCall,
      bettor: bettorF,
      pool: Infinity,
      betShare: F,
      bluffShare: q,
      ownRecord: hasOwnRecord,
    };
    const rng = saveFastRandom();
    try {
      seedFastRandom(seedOf(node));
      let poolSize = Infinity;
      const r = simulateCorrelatedMultiBoardEquity(
        player.cards,
        [gs.communityCards, gs.communityCards2 ?? []],
        sorted.length,
        variantInfo('plo5'),
        BOMB_POT_PRICE_ITERATIONS,
        sorted.map((x) => bands[x.i] ?? null),
        player.knownDeadCards ?? [],
        sorted.map((x) => reads[x.i] ?? null),
        {
          prefix: true,
          gates,
          fullBandIsRandom: true,
          onPool: (size: number) => {
            poolSize = size;
          },
          stopEarly: {
            after: BOMB_POT_FIRST_LOOK,
            clear: (pre, n, tight, tn, th) =>
              firstLookIsClear(
                priceFrom(
                  pre,
                  n,
                  tight,
                  tn,
                  th,
                  { ...shape, pool: poolSize },
                  street,
                  toCall,
                  pot,
                  inp
                )
              ),
          },
        }
      );
      if (r.prefixEquity && r.prefixEquity.length === sorted.length + 1) {
        const sh: ReadShape = {
          ...shape,
          bettor: r.gated ? bettorF : null,
          pool: r.gated ? poolSize : Infinity,
        };
        out = priceFrom(
          r.prefixEquity,
          Math.max(1, r.samples),
          r.tightPrefixEquity ?? [],
          r.tightSamples ?? 0,
          r.tightHands ?? 0,
          sh,
          street,
          toCall,
          pot,
          inp
        );
        if (!r.gated) out = { ...out, bettorTop: 1, betShare: 1, bluffShare: 0 };
      }
    } catch {
      out = null;
    } finally {
      restoreFastRandom(rng);
    }
  }
  priceCache.set(key, out);
  while (priceCache.size > PRICE_CACHE_MAX) priceCache.delete(priceCache.keys().next().value!);
  return out;
}

type Kind = 'fold' | 'call' | 'raise';
function kindOf(d: HorseDecision, player: SeatPlayer, gs: HorseGameStateV2): Kind | null {
  if (d.action === 'fold') return 'fold';
  if (d.action === 'call') return 'call';
  if (d.action === 'raise' || d.action === 'bet') return 'raise';
  if (d.action === 'all_in') {
    const toCall = Math.max(0, (gs.currentBet ?? 0) - (player.bet ?? 0));
    return (player.stack ?? 0) > toCall + 1e-9 ? 'raise' : 'call';
  }
  return null;
}

/** The pot-limit pot raise (capped by the stack and the menu): the size of every in-scope fixed raise (v4). */
export function bombPotPotRaiseTo(player: SeatPlayer, gs: HorseGameStateV2): number {
  const cur = gs.currentBet ?? 0;
  const toCall = Math.max(0, cur - (player.bet ?? 0));
  let to = cur + Math.max(0, gs.pot ?? 0) + toCall;
  if (typeof gs.maxRaiseTo === 'number' && Number.isFinite(gs.maxRaiseTo))
    to = Math.min(to, gs.maxRaiseTo);
  return Math.min(to, (player.bet ?? 0) + Math.max(0, player.stack ?? 0));
}

/** v4: the equity against the bettor's weighted range an in-scope raise needs (the fixed rule; no roll). */
export const BOMB_POT_FIXED_RAISE_EQUITY = 0.5;

/**
 * v4 (BOMBPOT4): "deterministic, unpriced" raise. Where an existing facing-bet raise rule rolled in scope (V36 freeroll
 * 0.85/0.9, V86 multi-board hash 0.78, V8 value raise and its near-nut hashes), it raises exactly when its own strength
 * condition holds (the caller's part) AND the Horse has at least half the equity against the bettor's weighted range
 * (this price's eqBettor, read once per node); else it does what it does when its roll says no. Never a roll.
 */
export function bombPotFixedRaiseHolds(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  inp: BombPotPriceInput
): { holds: boolean; eqBettor: number | null } {
  const price = bombPotFacingBetPrice(player, gs, inp);
  const eq = price?.eqBettor ?? null;
  return { holds: eq !== null && eq >= BOMB_POT_FIXED_RAISE_EQUITY, eqBettor: eq };
}

/** The priced answer from the price alone (exported for the law): fold vs call only; inside the error the ruled kind
 *  stands; a ruled raise is never priced (v4). */
export function bombPotPricedKind(price: BombPotPrice, was: Kind): Kind {
  if (was === 'raise') return 'raise';
  if (price.evCall < -price.se) return 'fold';
  if (price.evCall > price.se) return 'call';
  return was;
}

/**
 * The rule: given the decision every facing-bet rule arrived at, fold vs call priced (or the ruled one when the price
 * cannot be read or sits inside its error). A raise stands as ruled (v4).
 */
export function omahaBombPotFacingBetRule(
  ruled: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  inp: BombPotPriceInput
): HorseDecision {
  if (!bombPotPricedInScope(player, gs, inp.enabled, inp.tournament)) return ruled;
  const was = kindOf(ruled, player, gs);
  if (was === null || was === 'raise') return ruled;
  const price = bombPotFacingBetPrice(player, gs, inp);
  if (price === null) return ruled;
  const want = bombPotPricedKind(price, was);
  const stack = Math.max(0, player.stack ?? 0);
  const decisive = Math.abs(price.evCall) > price.se;
  if (want === 'fold') {
    if (inp.telemetry && decisive) noteFire('omaha_bomb_pot_priced_fold');
    return was === 'fold' ? ruled : { ...ruled, action: 'fold', amount: undefined };
  }
  if (want === 'call') {
    if (inp.telemetry && decisive) noteFire('omaha_bomb_pot_priced_call');
    if (was === 'call') return ruled;
    const { continuationGuard: _staleGuard, ...clean } = ruled;
    return price.toCall >= stack - 1e-9
      ? { ...clean, action: 'all_in', amount: undefined }
      : { ...clean, action: 'call', amount: price.toCall };
  }
  return ruled;
}
