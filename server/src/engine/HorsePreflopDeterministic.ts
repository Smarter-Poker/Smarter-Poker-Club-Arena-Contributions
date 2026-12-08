/**
 * ═══ NO PREFLOP COIN FLIPS (preflopDecisionIsDeterministic, default OFF; PLO-OWNER lead-14 lane PREFLOPROLL, 2026-12-04) ═══
 * Owner 2026-12-03 5:49 PM / 6:16 PM CST: "there must NEVER be random coin flips; every decision decided by math".
 *
 * WHY. The census of every Horse decision roll (HorseDecisionRollCensus, lane ROLLCENSUS) found twenty preflop
 * sites where a draw decides an action or a size: the V7 strength jitter (+/-0.03 on every preflop hand), the V38
 * call/fold coin within 1.5 equity points of the price, the PLO 3-bet mix hash (keyed on the player id), the bluff,
 * squeeze, trap and limp rolls injected into HorsePreflop as rand(), and the open / 3-bet / 4-bet size draws. With a
 * person in the hand, 306 PLO5 decisions a day changed ACTION between two runs of the same node.
 *
 * WHAT THE OPTION DOES (in scope: PLO4 / PLO5 cash, high only, one board, no bomb pot; NLH cash; tables and Lightning):
 *  - the decision is asked inside a frame whose strategy stream is seeded by the NODE (the deciding Horse's own cards
 *    and the public state; never a player id), saved and put back around it, so the Monte Carlo the preflop prices
 *    run on gives the same number on every run and the live stream is left where it was;
 *  - every class-A preflop draw is replaced, by kind:
 *      PRICED     the site already prices both branches: the V38 call/fold band calls iff the price is met (gap >= 0);
 *      UNJITTERED the V7 strength jitter is 0;
 *      SIZE       a size draw plays its priced size: the pot-limit raise is the pot (the code's own price; its shade
 *                 existed only so sizes were not identical), the NLH open / 3-bet / 4-bet sizes the centre of today's
 *                 band (u = 0.5, card-blind, inside the owner's 2.5-4x band), grid rounding to the nearest step;
 *      UNPRICED   (deterministic, NOT a price) a site that holds only its own mixing share p over a strength band
 *                 [lo, hi): the share p of the band goes to the hands with the most equity when called, i.e. the
 *                 action fires iff q >= 1 - p, q = (strength - lo) / (hi - lo); for the PLO 3-bet mix, q is the
 *                 hand's place inside its own elite class (HorsePreflopEliteClassQuantiles.data.ts, generated from
 *                 uniformly dealt hands). The next step is to price these sites; until then they are named apart.
 *  - TIE RULE (fixed, not random, not a blanket action): at an exact tie (q == 1 - p, gap == 0) the branch with the
 *    higher measured realised value in that cell from people hands (l14-pfroll/out/measure.json), else the
 *    equilibrium action (the branch the site's own mix plays at least half the time).
 *  - HorsePreflop's injected rand() is a refusing sentinel under the option: a draw that reaches it is counted
 *    (preflopDeterministicRefusedDraws, the law requires 0) and answers 0.5.
 * No range is widened or narrowed beyond what removing the noise does (graded: l14-pfroll/BARS.md B4).
 * Off (every production decision today): nothing here is read.
 */
import { PREFLOP_ELITE_CLASS_STRENGTH_QUANTILES } from './HorsePreflopEliteClassQuantiles.data.js';
import { omahaOptionGameOf } from './HorseOmahaOptionGameScope.js';

export type PreflopDeterministicKind = 'priced' | 'unjittered' | 'size' | 'unpriced';

/** Every in-scope preflop class-A site (census ids) and how the option replaces it. */
export const PREFLOP_DETERMINISTIC_SITES = Object.freeze({
  'V7-strength-jitter': { kind: 'unjittered', where: 'HorseLogic.decidePreflopV7Glue' },
  'V38-pf-call-band': { kind: 'priced', where: 'HorseLogic.decidePreflopV7Glue' },
  'PLO-3bet-hash': { kind: 'unpriced', where: 'HorseLogic.decidePreflopV7Glue -> HorsePreflop' },
  'PF-ctx-rand': { kind: 'unpriced', where: 'HorseLogic.decidePreflopV7Glue (sentinel)' },
  'PF-limp-trap': { kind: 'unpriced', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-open-size': { kind: 'size', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-bvb-limp': { kind: 'unpriced', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-limp-behind': { kind: 'unpriced', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-slowplay-flat': { kind: 'unpriced', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-3bet-size': { kind: 'size', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-3bet-bluff': { kind: 'unpriced', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-squeeze-bluff': { kind: 'unpriced', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-persona-unit': { kind: 'unpriced', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-4bet-size': { kind: 'size', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-4bet-bluff': { kind: 'unpriced', where: 'HorsePreflop.decidePreflopV7Core' },
  'PF-4bet-bluff-size': { kind: 'size', where: 'HorsePreflop.decidePreflopV7Core' },
  'PLO-pf-raise-size': {
    kind: 'size',
    where: 'HorsePreflop.ploRaiseTo / HorseLogic.ploPreflopRaiseTo',
  },
  'NLH-open-size': { kind: 'size', where: 'HorseNlhOpenSize.nlhOpenRaiseTo' },
  'NLH-3bet-size': { kind: 'size', where: 'HorseCashThreeBetSize.cashNlhThreeBetRaiseTo' },
  'VPF-calldown': { kind: 'unpriced', where: 'HorseLogic.vpipFloorCallDown' },
} as const satisfies Record<string, { kind: PreflopDeterministicKind; where: string }>);
export type PreflopDeterministicSite = keyof typeof PREFLOP_DETERMINISTIC_SITES;
/** A site, or 'tie': an exact tie the fixed tie rule decided (its own receipt, so a grade can set those nodes apart). */
export type PreflopDeterministicNote = PreflopDeterministicSite | 'tie';

/** Preflop class-A sites the option does not touch, and why (named so the census shows them). */
export const PREFLOP_DETERMINISTIC_OUT_OF_SCOPE = Object.freeze({
  'NASH-call': 'NLH tournaments only (nashPushFoldIcm)',
  'NASH-push': 'NLH tournaments only (nashPushFoldIcm)',
  'NASH-call2': 'NLH tournaments only (nashPushFoldIcm)',
  'LEGACY-preflop': 'ablation route (opts.v7Preflop === false), not a production route',
  'LEGACY-preflop-size': 'ablation route (opts.v7Preflop === false), not a production route',
  'PRR-hash': 'holdemPersonaReRaiseMix off: not live',
} as const);

/**
 * The tie rule per UNPRICED / PRICED site: true = at an exact tie the action fires. Measured cells (people-present
 * replay Nov 22-Dec 1, l14-pfroll/out/measure.txt): V38 band PLO5 call +15.1 +/- 13.9 vs fold 0 -> call (fires);
 * PLO 3-bet mix (PLO5 jitter/hash cell) raise +21.7 +/- 24.4 vs call -1.2 -> raise (fires); NLH squeeze / 3-bet
 * bluff raise -2.2 +/- 4.9 vs fold 0 -> no bluff. Every other site is THIN or never changed an action: the
 * equilibrium action (fires iff its own share p >= 0.5), passed by the caller.
 */
export const PREFLOP_DETERMINISTIC_MEASURED_TIE: Readonly<
  Partial<Record<PreflopDeterministicSite, boolean>>
> = Object.freeze({
  'V38-pf-call-band': true,
  'PLO-3bet-hash': true,
  'PF-squeeze-bluff': false,
  'PF-3bet-bluff': false,
});

/**
 * The option's games: PLO4 / PLO5 cash (table, Lightning) exactly as omahaOptionGameOf reads them, and NLH cash (table,
 * Lightning) read the way the option shadow stage reads a hold'em game (optionShadowStageHoldemGameOf: no-limit
 * hold'em, two hole cards, one board, no bomb pot, not a tournament).
 */
export function preflopDeterministicInScope(player: unknown, gameState: unknown): boolean {
  try {
    const g = omahaOptionGameOf(
      player as Parameters<typeof omahaOptionGameOf>[0],
      gameState as Parameters<typeof omahaOptionGameOf>[1]
    );
    if (g === 4 || g === 5) return true;
  } catch {
    // not an Omaha cash decision: read it as hold'em below
  }
  try {
    const gs = gameState as {
      gameVariant?: string;
      bettingStructure?: string;
      boardCount?: number;
      communityCards2?: unknown[];
      communityCards3?: unknown[];
      bombPot?: boolean;
      gameMode?: string;
      tournament?: unknown;
      bigBlind?: number;
    } | null;
    if (!gs || String(gs.gameVariant ?? '').toLowerCase() !== 'nlh') return false;
    if (gs.bettingStructure === 'fixed_limit') return false;
    const cards = (player as { cards?: unknown } | null)?.cards;
    if (!Array.isArray(cards) || cards.length !== 2) return false;
    if ((gs.boardCount ?? 1) !== 1 || gs.communityCards2?.length || gs.communityCards3?.length)
      return false;
    if (gs.bombPot === true) return false;
    const tournament = gs.gameMode
      ? gs.gameMode === 'tournament'
      : gs.tournament != null || Number(gs.bigBlind ?? 0) >= 10;
    return !tournament;
  } catch {
    return false;
  }
}

function mix32(h: number, v: number): number {
  return Math.imul(h ^ (v >>> 0), 0x01000193) >>> 0;
}
function mixStr(h: number, s: string): number {
  for (let i = 0; i < s.length; i++) h = mix32(h, s.charCodeAt(i));
  return h;
}

interface SeedPlayer {
  seat?: number;
  stack?: number;
  bet?: number;
  cards?: ReadonlyArray<{ rank: string; suit: string }>;
  knownDeadCards?: ReadonlyArray<{ rank: string; suit: string }>;
}
interface SeedState {
  pot?: number;
  currentBet?: number;
  dealerSeat?: number;
  bigBlind?: number;
  gameVariant?: string;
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

/**
 * The node's stream seed: the deciding Horse's own cards and the public state (variant, blinds, button, pot, every
 * seat's stack, bet, fold, all-in and sit-out state, known dead cards, the preflop action so far). No player id, no
 * clock, no other seat's cards.
 */
export function preflopNodeSeed(player: SeedPlayer, gs: SeedState): number {
  let h = 0x811c9dc5;
  h = mixStr(h, String(gs.gameVariant ?? ''));
  for (const c of player.cards ?? []) h = mixStr(h, `${c.rank}${String(c.suit)[0]}`);
  const cents = (x: number | undefined): number => Math.round((Number(x) || 0) * 100) | 0;
  h = mix32(h, player.seat ?? 0);
  h = mix32(h, cents(player.stack));
  h = mix32(h, cents(player.bet));
  h = mix32(h, gs.dealerSeat ?? 0);
  h = mix32(h, cents(gs.bigBlind));
  h = mix32(h, cents(gs.pot));
  h = mix32(h, cents(gs.currentBet));
  for (const p of gs.players ?? []) {
    h = mix32(h, p.seat ?? 0);
    h = mix32(h, cents(p.stack));
    h = mix32(h, cents(p.bet));
    h = mix32(h, (p.is_folded ? 1 : 0) | (p.is_all_in ? 2 : 0) | (p.is_sitting_out ? 4 : 0));
  }
  for (const a of gs.actionHistory ?? []) {
    if (a.stage !== 'preflop') continue;
    h = mix32(h, a.seat ?? 0);
    h = mixStr(h, String(a.action ?? ''));
    h = mix32(h, cents(a.amount));
  }
  if (player.knownDeadCards && player.knownDeadCards.length > 0) {
    h = mix32(h, 0xdc ^ (player.knownDeadCards.length << 8));
    const deadKeys = player.knownDeadCards.map((c) => `${c.rank}${String(c.suit)[0]}`).sort();
    for (const dk of deadKeys) h = mixStr(h, dk);
  }
  return h >>> 0 || 1;
}

/**
 * UNPRICED (deterministic, not a price): the action fires iff the hand sits in the top share p of the site's
 * strength band [lo, hi). Exact tie: `tie` (the measured branch, else the equilibrium action).
 */
export function preflopUnpricedShareFires(
  strength: number,
  lo: number,
  hi: number,
  p: number,
  tie?: boolean,
  onTie?: () => void
): boolean {
  if (!(p > 0)) return false;
  if (p >= 1) return true;
  const span = hi - lo;
  const q =
    span > 1e-12 ? Math.min(1, Math.max(0, (strength - lo) / span)) : strength >= lo ? 1 : 0;
  const bar = 1 - p;
  if (Math.abs(q - bar) <= 1e-12) {
    onTie?.();
    return tie ?? p >= 0.5;
  }
  return q > bar;
}

/**
 * The hand's place inside its own Omaha elite class (0 = the class's weakest, 1 = its strongest), from the class's
 * strength quantiles over uniformly dealt hands; mid-rank where the quantiles tie.
 */
export function preflopEliteClassQuantile(
  holeCount: number,
  cls: string,
  strength: number
): number {
  const table = PREFLOP_ELITE_CLASS_STRENGTH_QUANTILES[holeCount >= 5 ? 'plo5' : 'plo4'];
  const qs = table[cls];
  if (!qs || qs.length < 2) return Math.min(1, Math.max(0, strength));
  const n = qs.length - 1;
  let below = 0;
  let equal = 0;
  for (const x of qs) {
    if (x < strength - 1e-9) below++;
    else if (Math.abs(x - strength) <= 1e-9) equal++;
  }
  if (equal > 0) return Math.min(1, Math.max(0, (below + (equal - 1) / 2) / n));
  if (below === 0) return 0;
  if (below > n) return 1;
  const a = qs[below - 1]!;
  const b = qs[below]!;
  return Math.min(1, Math.max(0, (below - 1 + (strength - a) / Math.max(1e-12, b - a)) / n));
}

/**
 * The PLO 3-bet mix under the option: the hand plays the persona's share `mix` of its class iff it is in the class's
 * top share (q >= 1 - mix); exact tie: the measured branch (fires).
 */
export function preflopEliteMixFires(quantile: number, mix: number, onTie?: () => void): boolean {
  return preflopUnpricedShareFires(
    quantile,
    0,
    1,
    mix,
    PREFLOP_DETERMINISTIC_MEASURED_TIE['PLO-3bet-hash'],
    onTie
  );
}

let refusedDraws = 0;
/** HorsePreflop's rand under the option: never decides; a draw that reaches it is counted (the law requires 0). */
export function preflopDeterministicRefusedRand(): number {
  refusedDraws++;
  return 0.5;
}
export function preflopDeterministicRefusedDraws(): number {
  return refusedDraws;
}
export function resetPreflopDeterministicRefusedDraws(): void {
  refusedDraws = 0;
}

/** The hand's place in a strength band [lo, hi) (0 = bottom, 1 = top); the share rule's ordering. */
export function preflopBandQuantile(strength: number, lo: number, hi: number): number {
  const span = hi - lo;
  return span > 1e-12 ? Math.min(1, Math.max(0, (strength - lo) / span)) : strength >= lo ? 1 : 0;
}
