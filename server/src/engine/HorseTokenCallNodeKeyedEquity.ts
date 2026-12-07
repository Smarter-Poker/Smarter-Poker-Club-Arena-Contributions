/**
 * omahaCheapCallEquityIsNodeKeyed (default OFF) — FIND15, lead-15, 2026-12-05.
 *
 * SYMPTOM. HorseTokenCallPriceVariants pins "plo5 6d Qs 4d 9c Jd: the scaled token-price call bar never folds it".
 * With the replay stream properly mixed (#12701) the bar folds it in 16 of 200 streams (8%), and the old bar in 29.
 *
 * WHY. At an Omaha high cash token-price node the committed branch compares the equity estimate with the bar
 * (eq15 >= required). The estimate is a Monte Carlo draw on the shared strategy stream (simulateEquity, census
 * class B) with the variant's small budget (PLO5 170, PLO6 120, PLO4 220 samples) and an adaptive early exit whose
 * fixed threshold list does not hold this bar. Its sampling error (about 0.03) is as large as the margin between a
 * hand's equity and the token-price bar, so whether the Horse calls or folds the same node depended on where the
 * stream happened to be: a coin flip in all but name (owner, Dec 3: no coin flips). The raw small replay seeds
 * (first draws near zero) happened to give these spots streams that called, so the test passed.
 *
 * FIX. In that scope the estimate the decision prices is drawn from a stream keyed by the node itself (its public
 * state and the Horse's own cards), bracketed by save/restore of the shared stream exactly as the existing
 * in-decide reseeds do, at three times the variant's budget without the early exit. The same node always gets
 * the same estimate (no stream dependence) and its error at the bar shrinks by sqrt(3). Nothing else changes: the
 * estimator, its inputs and every bar are today's.
 */
import type { Card } from '../types.js';
import { TOKEN_CALL_PRICE, tokenCallPriceApplies } from './HorseTokenCallPrice.js';

/** The estimate's sample budget in scope, as a multiple of the variant's own budget. */
export const NODE_KEYED_TOKEN_EQUITY_BUDGET_MULTIPLE = 3;

/** True where the option re-keys the equity estimate: PLO4/PLO5 high cash (never PLO6: owner 2026-11-19), one
 * ordinary board, a postflop bet faced at an effective price under the token price (TOKEN_CALL_PRICE), i.e. where
 * the scaled token-call bar decides. */
export function tokenCallEquityIsNodeKeyedApplies(scope: {
  enabled: boolean;
  variant: string;
  isOmaha: boolean;
  isHiLo: boolean;
  tournament: boolean;
  multiBoard: boolean;
  bombPot: boolean;
  postflop: boolean;
  toCall: number;
  pot: number;
}): boolean {
  if (!scope.enabled || !scope.postflop) return false;
  if (scope.variant !== 'plo4' && scope.variant !== 'plo5') return false;
  if (!(scope.toCall > 0) || !(scope.pot > 0)) return false;
  if (!tokenCallPriceApplies({ ...scope, enabled: true })) return false;
  return scope.toCall / (scope.pot + scope.toCall) < TOKEN_CALL_PRICE;
}

const card = (c: Card): string => `${c.rank}${String(c.suit)[0]}`;
const cents = (v: number): number => (Number.isFinite(v) ? Math.round(v * 100) : 0);

function mixU32(h: number, x: number): number {
  return Math.imul((h ^ (x >>> 0)) >>> 0, 0x01000193) >>> 0;
}
function mixStr(h: number, s: string): number {
  h = mixU32(h, s.length);
  for (let i = 0; i < s.length; i++) h = Math.imul((h ^ s.charCodeAt(i)) >>> 0, 0x01000193) >>> 0;
  return h;
}

export interface TokenCallNodeSeedAction {
  stage?: string;
  seat?: number;
  action?: string;
  amount?: number;
}

export interface TokenCallNodeSeedInput {
  variant: string;
  street: string;
  hole: readonly Card[];
  board: readonly Card[];
  pot: number;
  toCall: number;
  opponents: number;
  /** Public seat tuples: `[seat, behind, streetBet, folded, isAllIn?, isSittingOut?]`. */
  seats: readonly (readonly [number, number, number, boolean, boolean?, boolean?])[];
  dealerSeat?: number;
  bigBlind?: number;
  knownDeadCards?: readonly Card[];
  actionHistory?: readonly TokenCallNodeSeedAction[];
}

/** The node's stream seed: direct FNV-1a over the node's public state and own cards, then the lowbias32 finaliser.
 * Pure; never reads the shared stream. Includes dealerSeat, bigBlind, all-in/sitting-out flags, knownDeadCards, and
 * full public action history so distinct spots never collide on the same sample. */
export function tokenCallNodeSeed(node: TokenCallNodeSeedInput): number {
  let h = 0x811c9dc5;
  h = mixStr(h, 'token-call-equity-v2');
  h = mixStr(h, node.variant);
  h = mixStr(h, node.street);
  h = mixU32(h, node.hole.length);
  const sortedHole = node.hole.map(card).sort();
  for (let i = 0; i < sortedHole.length; i++) h = mixStr(h, sortedHole[i]!);
  h = mixU32(h, node.board.length);
  for (let i = 0; i < node.board.length; i++) h = mixStr(h, card(node.board[i]!));
  if (node.knownDeadCards && node.knownDeadCards.length > 0) {
    h = mixU32(h, 0xdc ^ (node.knownDeadCards.length << 8));
    const sortedDead = node.knownDeadCards.map(card).sort();
    for (let i = 0; i < sortedDead.length; i++) h = mixStr(h, sortedDead[i]!);
  }
  h = mixU32(h, cents(node.pot));
  h = mixU32(h, cents(node.toCall));
  h = mixU32(h, node.opponents);
  h = mixU32(h, node.dealerSeat ?? 0);
  h = mixU32(h, cents(node.bigBlind ?? 0));
  h = mixU32(h, node.seats.length);
  for (let i = 0; i < node.seats.length; i++) {
    const [s, b, sb, f, allIn, sittingOut] = node.seats[i]!;
    h = mixU32(h, s);
    h = mixU32(h, cents(b));
    h = mixU32(h, cents(sb));
    h = mixU32(h, (f ? 1 : 0) | (allIn ? 2 : 0) | (sittingOut ? 4 : 0));
  }
  const hist = node.actionHistory;
  h = mixU32(h, hist ? hist.length : 0);
  if (hist) {
    for (let i = 0; i < hist.length; i++) {
      const a = hist[i]!;
      h = mixStr(h, String(a.stage ?? ''));
      h = mixU32(h, a.seat ?? 0);
      h = mixStr(h, String(a.action ?? ''));
      h = mixU32(h, cents(a.amount ?? 0));
    }
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0 || 1;
}
