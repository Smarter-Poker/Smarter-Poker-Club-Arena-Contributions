/**
 * ═══ SEEDED ESTIMATES: THE NODE SEED (horseEstimatesAreSeededPerNode, default OFF; PLO-OWNER lead-14 lane MCSEED) ═══
 * The seed of a postflop node's estimate frame (HorseEval openEstimateFrame): the seeding scheme version, the variant,
 * the deciding Horse's OWN cards, every board, the street, the button, the blinds, the pot, the bet to call, every
 * seat's stack / bet / fold / all-in and the full public action history (seat, action, amount, street). No player
 * id, no clock, no other seat's cards. The SCHEME version is mixed, never the live option set: a shadow arm (live
 * options + one option) must price the same node on the same sample as its live arm, or every shadow comparison
 * would show pure Monte Carlo re-decisions.
 * Scope: flop / turn / river of NLH and PLO4 / PLO5 / PLO6 high (cash and tournaments, multi-board included); not
 * hi-lo, short deck or fixed limit; preflop is preflopDecisionIsDeterministic's.
 */
import type { Card } from '../types.js';
import {
  ESTIMATE_SEED_SCHEME_VERSION,
  estimateSeedMix,
  estimateSeedMixString,
  variantInfo,
} from './HorseEval.js';

interface SeedPlayer {
  seat?: number;
  stack?: number;
  bet?: number;
  cards?: ReadonlyArray<Card>;
  knownDeadCards?: ReadonlyArray<Card>;
}
interface SeedState {
  stage?: string;
  gameVariant?: string;
  pot?: number;
  currentBet?: number;
  bigBlind?: number;
  smallBlind?: number;
  dealerSeat?: number;
  communityCards?: ReadonlyArray<Card>;
  communityCards2?: ReadonlyArray<Card>;
  communityCards3?: ReadonlyArray<Card>;
  players?: ReadonlyArray<{
    seat?: number;
    stack?: number;
    bet?: number;
    is_folded?: boolean;
    is_all_in?: boolean;
    is_sitting_out?: boolean;
  }>;
  actionHistory?: ReadonlyArray<{
    stage?: string;
    seat?: number;
    action?: string;
    amount?: number;
  }>;
}

const POSTFLOP = new Set(['flop', 'turn', 'river']);

/** The option's scope: a postflop node of NLH or PLO4/5/6 high (no hi-lo, short deck or fixed limit). */
export function estimatesSeededInScope(gs: SeedState): boolean {
  if (!POSTFLOP.has(String(gs.stage ?? ''))) return false;
  const vi = variantInfo(String(gs.gameVariant ?? ''));
  if (vi.isHiLo || vi.isShortDeck || vi.isFixedLimit) return false;
  return vi.isOmaha ? vi.holeCount >= 4 && vi.holeCount <= 6 : vi.holeCount === 2;
}

const cents = (x: number | undefined): number => Math.round((Number(x) || 0) * 100) | 0;
function mixCards(h: number, cards: ReadonlyArray<Card> | undefined): number {
  h = estimateSeedMix(h, 0xca ^ ((cards?.length ?? 0) << 8));
  for (const c of cards ?? []) h = estimateSeedMixString(h, `${c.rank}${String(c.suit)[0]}`);
  return h;
}

/** The node seed (never 0). */
export function estimateNodeSeed(player: SeedPlayer, gs: SeedState): number {
  let h = estimateSeedMix(0x811c9dc5, ESTIMATE_SEED_SCHEME_VERSION);
  h = estimateSeedMixString(h, String(gs.gameVariant ?? ''));
  h = estimateSeedMixString(h, String(gs.stage ?? ''));
  h = mixCards(h, player.cards);
  h = mixCards(h, gs.communityCards);
  h = mixCards(h, gs.communityCards2);
  h = mixCards(h, gs.communityCards3);
  h = estimateSeedMix(h, player.seat ?? 0);
  h = estimateSeedMix(h, cents(player.stack));
  h = estimateSeedMix(h, cents(player.bet));
  h = estimateSeedMix(h, gs.dealerSeat ?? 0);
  h = estimateSeedMix(h, cents(gs.bigBlind));
  h = estimateSeedMix(h, cents(gs.smallBlind));
  h = estimateSeedMix(h, cents(gs.pot));
  h = estimateSeedMix(h, cents(gs.currentBet));
  for (const p of gs.players ?? []) {
    h = estimateSeedMix(h, p.seat ?? 0);
    h = estimateSeedMix(h, cents(p.stack));
    h = estimateSeedMix(h, cents(p.bet));
    h = estimateSeedMix(
      h,
      (p.is_folded ? 1 : 0) | (p.is_all_in ? 2 : 0) | (p.is_sitting_out ? 4 : 0)
    );
  }
  for (const a of gs.actionHistory ?? []) {
    h = estimateSeedMixString(h, String(a.stage ?? ''));
    h = estimateSeedMix(h, a.seat ?? 0);
    h = estimateSeedMixString(h, String(a.action ?? ''));
    h = estimateSeedMix(h, cents(a.amount));
  }
  if (player.knownDeadCards && player.knownDeadCards.length > 0) {
    h = estimateSeedMix(h, 0xdc ^ (player.knownDeadCards.length << 8));
    const deadKeys = player.knownDeadCards.map((c) => `${c.rank}${String(c.suit)[0]}`).sort();
    for (const dk of deadKeys) h = estimateSeedMixString(h, dk);
  }
  return h >>> 0 || 1;
}
