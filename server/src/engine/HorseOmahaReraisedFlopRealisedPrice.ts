/**
 * THE RE-RAISED FLOP FOLD AT ITS REALISED PRICE (omahaReraisedFlopFoldIsRealisedPrice; PLO-OWNER lead-13 worker FLOP3B,
 * 2026-12-03; default OFF, read `=== true`).
 *
 * WHY. In PLO5 re-raised pots (two or more preflop raises) the Horses fold made hands on the flop facing a person's
 * wager where calling realises well: the Horses' own calls in that cell realised +45.3 +/- 9.3 bb (n 870, every
 * person) and +65.8 +/- 25.6 bb against people other than the most frequent one (n 72) (lead-12 AUDITALL,
 * CAUSES-ALL.md cause 1). The folds come from four branches (the priced pressure cap, the made-class cap, the paired-
 * board fold, the reference call-or-fold check). Two builds re-priced those folds with the flop verdict's model
 * (omahaReraisedFlopFoldIsPriced v1 and v2) and both failed their bars: the marginal calls they added were wrong
 * because the MODEL was wrong (the bettor's value share and the realization factor), not because the sample was small:
 * an error test built from the cells' n removed almost nothing (v2: PLO5 heads-up fold 33.3% -> 19.0% against a 40.7%
 * break-even). So this option does not ask the model at all.
 *
 * WHAT. PLO4/PLO5 cash, the flop, a re-raised pot, facing a wager: when the decision every rule arrived at is a FOLD,
 * the hand's class is read from the Horse's own cards and the public board only (made-hand type x draw add-on x board
 * texture x stack-to-pot band after the call, omahaReraisedFlopRealisedClassOf) and looked up in a table FITTED ON
 * REALISED CHIPS: for each class, what the Horses' own calls of a person's re-raised flop wager in that class really
 * brought back from the call on, in pots (chips realised / the pot after the call), people-present hands only,
 * empirical-Bayes shrunk toward the level of the fold paths that fold the class with the between-class variance the
 * data measure (HorseOmahaReraisedFlopRealisedPrice.data.ts; the fit and its numbers:
 * docs/horse-option-authority.d/omahaReraisedFlopFoldIsRealisedPrice.md). The fold becomes a call only where that
 * value is above 0 by more than its own standard error; otherwise the fold stands. Deterministic (no draw), never a
 * call -> fold, never a raise; the whole-stack call stays a whole-stack call.
 *
 * Identity never enters: the same table for every bettor; the table is people-measured; no unshown card is read.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { noteFire } from './BrainTelemetry.js';
import { scoreOmahaHiPartial } from './HorseEval.js';
import { omahaComboStraightOuts } from './HorseOmahaBigDrawAggression.js';
import { omahaPeoplePriorFlopPotOf } from './HorseOmahaPeoplePriorHidden.js';
import { RANK_VALUES } from './PokerEngine.js';
import {
  OMAHA_RERAISED_FLOP_REALISED_TABLE,
  type OmahaReraisedFlopRealisedCell,
} from './HorseOmahaReraisedFlopRealisedPrice.data.js';

export type OmahaReraisedFlopMade = 'nuts' | 'set' | 'twopair' | 'toppair' | 'pair' | 'air';
export type OmahaReraisedFlopTexture = 'paired' | 'mono' | 'open';
export type OmahaReraisedFlopSpr = 'low' | 'mid' | 'high';

/** Stack-to-pot band edges after the call (what is left to bet over the pot the call makes). */
export const OMAHA_RERAISED_FLOP_SPR_EDGES: readonly [number, number] = [1, 3];

/**
 * The made-hand type under the two-card rule on the flop: 'nuts' a straight or better, 'set' trips, 'twopair',
 * 'toppair' one pair made with a hole card of the top board rank or a pocket pair above the board, 'pair' any other
 * pair made with a hole card, 'air' nothing (a pair on the board alone is air).
 */
export function omahaReraisedFlopMadeOf(
  hole: readonly Card[],
  board: readonly Card[]
): OmahaReraisedFlopMade {
  // the evaluator's category: 1 high card, 2 one pair, 3 two pair, 4 trips, 5 straight and up
  const cat = Math.floor(scoreOmahaHiPartial([...hole], [...board]) / 0x100000);
  if (cat >= 5) return 'nuts';
  if (cat === 4) return 'set';
  if (cat === 3) return 'twopair';
  if (cat < 2) return 'air';
  const br = board.map((c) => RANK_VALUES[c.rank]);
  const top = Math.max(...br);
  const hr = hole.map((c) => RANK_VALUES[c.rank]);
  const counts = new Map<number, number>();
  for (const r of hr) counts.set(r, (counts.get(r) ?? 0) + 1);
  const pocketOver = [...counts].some(([r, n]) => n >= 2 && r > top);
  if (hr.includes(top) || pocketOver) return 'toppair';
  const hits = hr.some((r) => br.includes(r)) || [...counts].some(([, n]) => n >= 2);
  return hits ? 'pair' : 'air';
}

/** The draw add-on: a flush draw (two of a suit on the board and two of it in hand) or eight or more straight outs. */
export function omahaReraisedFlopHasDraw(hole: readonly Card[], board: readonly Card[]): boolean {
  const onBoard = new Map<string, number>();
  for (const c of board) onBoard.set(c.suit, (onBoard.get(c.suit) ?? 0) + 1);
  for (const [suit, count] of onBoard)
    if (count === 2 && hole.filter((c) => c.suit === suit).length >= 2) return true;
  return omahaComboStraightOuts(hole, board) >= 8;
}

export function omahaReraisedFlopTextureOf(board: readonly Card[]): OmahaReraisedFlopTexture {
  const ranks = new Set(board.map((c) => c.rank));
  if (ranks.size < board.length) return 'paired';
  if (new Set(board.map((c) => c.suit)).size === 1) return 'mono';
  return 'open';
}

export function omahaReraisedFlopSprOf(behind: number, potAfterCall: number): OmahaReraisedFlopSpr {
  const spr = potAfterCall > 0 ? Math.max(0, behind) / potAfterCall : 0;
  if (spr < OMAHA_RERAISED_FLOP_SPR_EDGES[0]) return 'low';
  if (spr < OMAHA_RERAISED_FLOP_SPR_EDGES[1]) return 'mid';
  return 'high';
}

/** The class key the table is fitted on and read with: made|draw|texture|spr. */
export function omahaReraisedFlopRealisedClassOf(input: {
  hole: readonly Card[];
  board: readonly Card[];
  /** chips the deciding Horse would still have behind after the call, capped by the deepest opponent still in */
  behind: number;
  /** the pot after the call */
  potAfterCall: number;
}): string {
  const flop = input.board.slice(0, 3);
  return [
    omahaReraisedFlopMadeOf(input.hole, flop),
    omahaReraisedFlopHasDraw(input.hole, flop) ? 'draw' : 'nodraw',
    omahaReraisedFlopTextureOf(flop),
    omahaReraisedFlopSprOf(input.behind, input.potAfterCall),
  ].join('|');
}

/** The table cell of a class for a game (undefined when the game or the class was never measured). */
export function omahaReraisedFlopRealisedCellOf(
  game: string,
  key: string
): OmahaReraisedFlopRealisedCell | undefined {
  return OMAHA_RERAISED_FLOP_REALISED_TABLE[game]?.[key];
}

/** The verdict of a cell: call only where the shrunk realised value is above 0 by more than its own SE. */
export function omahaReraisedFlopRealisedCalls(
  cell: OmahaReraisedFlopRealisedCell | undefined
): boolean {
  return (
    !!cell && Number.isFinite(cell.value) && Number.isFinite(cell.se) && cell.value - cell.se > 0
  );
}

type Hist =
  | ReadonlyArray<{ stage?: unknown; seat?: number; action?: string; amount?: number }>
  | null
  | undefined;

/** The option's scope: cash, PLO4/PLO5 with the game's own hole count, the flop, a re-raised pot. */
export function omahaReraisedFlopRealisedInScope(input: {
  enabled: boolean;
  tournament: boolean;
  variant: string;
  holeCount: number;
  stage: string;
  history: Hist;
}): boolean {
  if (input.enabled !== true || input.tournament) return false;
  if (input.stage !== 'flop') return false;
  const game = String(input.variant ?? '').toLowerCase();
  if (!((game === 'plo4' && input.holeCount === 4) || (game === 'plo5' && input.holeCount === 5)))
    return false;
  return omahaPeoplePriorFlopPotOf(input.history) === 'reraised';
}

/**
 * The rule: a re-raised flop fold facing a wager becomes a call where the class's realised call value is above 0 by
 * more than its SE. Anything but a fold, anything out of scope, and any failure return the decision given.
 */
export function omahaReraisedFlopRealisedRule(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  ctx: { tournament: boolean; telemetry: boolean }
): HorseDecision {
  if (decision.action !== 'fold') return decision;
  try {
    const hole = player.cards ?? [];
    const board = gs.communityCards ?? [];
    if (
      board.length !== 3 ||
      !omahaReraisedFlopRealisedInScope({
        enabled: true,
        tournament: ctx.tournament,
        variant: String(gs.gameVariant ?? ''),
        holeCount: hole.length,
        stage: String(gs.stage ?? ''),
        history: gs.actionHistory,
      })
    )
      return decision;
    // the league and offline states carry no toCall: it is the current bet less the Horse's own
    const toCall = Number.isFinite(gs.toCall)
      ? (gs.toCall as number)
      : Math.max(0, (gs.currentBet ?? 0) - (player.bet ?? 0));
    if (!(toCall > 0.005)) return decision;
    const stack = Math.max(0, player.stack ?? 0);
    const paid = Math.min(toCall, stack);
    const allIn = stack <= toCall + 0.005;
    const deepest = Math.max(
      0,
      ...(gs.players ?? [])
        .filter((p) => p.seat !== player.seat && !p.is_folded && !p.is_sitting_out)
        .map((p) => Math.max(0, p.stack ?? 0))
    );
    const potAfterCall = Math.max(0, gs.pot ?? 0) + paid;
    const behind = Math.min(stack - paid, deepest);
    const game = String(gs.gameVariant ?? '').toLowerCase();
    const key = omahaReraisedFlopRealisedClassOf({ hole, board, behind, potAfterCall });
    const cell = omahaReraisedFlopRealisedCellOf(game, key);
    if (!omahaReraisedFlopRealisedCalls(cell)) {
      if (ctx.telemetry) noteFire('omaha_reraised_flop_realised_fold');
      return decision;
    }
    if (ctx.telemetry) noteFire('omaha_reraised_flop_realised_call');
    const called: HorseDecision = allIn
      ? { ...decision, action: 'all_in' }
      : { ...decision, action: 'call', amount: paid };
    if (allIn) delete called.amount;
    delete called.continuationGuard;
    return called;
  } catch {
    if (ctx.telemetry) noteFire('omaha_strategy_rule_failed');
    return decision;
  }
}
