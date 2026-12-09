/**
 * plo6RiverBluffIsPricedOnPeopleFolds (default OFF) — PLO lead-16 worker plo6-bluff, 2026-12-08.
 * Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully (this supersedes the 2026-11-19
 * "PLO6 never" notes for PLO6 work done under that order).
 *
 * SYMPTOM. Horses essentially never bluff the PLO6 river: 0.2% air in 806 called-and-shown heads-up Horse river
 * bets (30 days), while people fold 64.8-70.0% to Horse river bets of a third of the pot or more (n 596; break-even
 * 30-51%). 397 heads-up Horse river checks against people covered 23,051 bb of pot.
 *
 * WHY. The priced heads-up river bluff (HorseOmahaRiverOpeningBet.ts: omahaRiverBluffIsPricedOnPeopleFolds and
 * omahaRiverBluffIsPricedOnBlockers, live ON in PLO4/PLO5) was built and fit for four- and five-card hands only: its
 * spot needs omahaNoCategoricalRulesInScope and omahaCardImpactScope (PLO4/PLO5), its exact card-removal bins refuse
 * six hole cards, its range and people's fold tables hold PLO4/PLO5 cells only, and his fold record reader
 * (HorseMind.omahaStrongHandCheckRecordsOf, OPPONENT-HUD) has no PLO6 family. PLO6 kept only the unpriced
 * decidePostflop river tables, whose air bets almost never fire. Nothing in PLO6 prices a river bluff.
 *
 * WHAT IT DOES. PLO6 high cash (one board, no bomb pot, not a tournament), heads-up river, nothing to call, a final
 * CHECK (he checked to the Horse, or the Horse is first to act): the check and every candidate size of the card-impact
 * sizes (0.33 / 0.5 / 0.66 / 0.75 / 1 x pot, legalized amounts) are priced with omahaRiverOpeningPrice:
 *  - his range: the measured PLO6 people cell of HorsePlo6RiverBluffTables.json (checkfirst after his check, ipstart
 *    when the Horse acts first; split by the turn's wager) unless the cell is REFUSED (one person over 1/3 of its
 *    shown hands or the top three over 2/3), then the PLO5 people cell of the same role and line (strength is the
 *    share of his holdings that beat him, so the scale is the same);
 *  - exact six-card card removal: his holdings are six cards drawn from the cards he cannot see, cut into the
 *    strength bins, and each bin moved by the share of its holdings the Horse's six cards leave him (the six-card
 *    blocker model; a six-card hand holds a given card 6/47 of the time, not 4/47);
 *  - his fold share per size: people's answers to Horse heads-up river first wagers in PLO6 by line and size, unless
 *    the cell is refused (one person over 1/3 of its answers or the top three over 2/3), then the PLO5 people
 *    line-and-size multiplier (the board enters through the card-removed range), read with NO answers behind it
 *    (its error is the prior's alone); then HIS OWN public answers to river aggression move it (HorseMind
 *    riverBetFoldRecordOf, read against the scope's population fold rate, k = 75.9 answers), so a player who rarely
 *    folds the river is not bluffed;
 *  - the best size whose EV beats the check by more than its fold share's error, the Horse winning under half when
 *    called, is bet (omahaRiverOpeningMathBluff). A spot whose best bet is a value bet is left to the value rules.
 * Only a check into a bet; never a raise, never facing a bet, never multiway. No identity input, no unshown card, no
 * random draw, no size rule: the size is the priced amount. Receipt `plo6_river_bluff_priced_on_people_folds`.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { omahaCardImpactAmounts } from './HorseOmahaCardImpact.js';
import {
  omahaOpeningBinsOnBoard,
  omahaRiverOpeningCellHist,
  omahaRiverOpeningMathBluff,
  omahaRiverOpeningPrice,
  type OmahaRiverOpeningVerdict,
} from './HorseOmahaRiverOpeningBet.js';
import {
  omahaFoldMultiplierOnPeople,
  omahaPeopleFoldLineOf,
  omahaPeopleFoldMultiplier,
  omahaPeopleFoldSizeCell,
  type OmahaPeopleFoldLine,
} from './HorseOmahaPeopleFold.js';
import { OMAHA_STRONG_HAND_CHECK_FOLD_PRIOR_OPPS } from './HorseOmahaStrongHandCheck.js';
import { withSixCardCount } from './HorseOmahaFacingBetEv.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';
import tables from './HorsePlo6RiverBluffTables.json' with { type: 'json' };

interface FoldCell {
  n: number;
  fold: number;
  eq: number;
  refused: boolean;
}
interface RangeCell {
  hist: number[];
  refused: boolean;
}
const T = tables as unknown as {
  version: string;
  folds: Record<string, FoldCell>;
  ranges: Record<string, RangeCell>;
};
export const PLO6_RIVER_BLUFF_TABLE_VERSION: string = T.version;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const round2 = (n: number) => Math.round(n * 100) / 100;
const WAGERS = new Set(['bet', 'raise', 'all_in']);

export interface Plo6RiverBluffSpot {
  opponent: SeatPlayer;
  position: 'ip' | 'oop';
  prev: 'bet' | 'check';
}

/** The spot, or null: PLO6 high cash heads-up river, nothing to call, he checked to the Horse or nobody acted. */
export function plo6RiverBluffSpot(
  hero: SeatPlayer,
  gs: HorseGameStateV2
): Plo6RiverBluffSpot | null {
  try {
    if (String(gs.gameVariant ?? '').toLowerCase() !== 'plo6') return null;
    if (String(gs.stage ?? '') !== 'river') return null;
    if (omahaIsTournamentMode(gs)) return null;
    if (
      gs.variantRules?.splitLow8OrBetter ||
      (gs.boardCount ?? 1) !== 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0 ||
      gs.bombPot === true ||
      gs.allInOrFold === true ||
      gs.wagersCapped === true ||
      gs.bettingStructure === 'fixed_limit'
    )
      return null;
    if ((gs.communityCards ?? []).length !== 5) return null;
    if (!Array.isArray(hero.cards) || hero.cards.length !== 6) return null;
    if (hero.is_folded || hero.is_all_in || !(hero.stack > 0)) return null;
    const toCall = Number.isFinite(gs.toCall)
      ? Math.max(0, gs.toCall as number)
      : Math.max(0, (gs.currentBet || 0) - (Number.isFinite(hero.bet) ? hero.bet : 0));
    if (toCall > 0.005) return null;
    if (Array.isArray(gs.legalActions) && !gs.legalActions.includes('check')) return null;
    if (!Number.isFinite(gs.pot) || !(gs.pot > 0)) return null;
    const live = (gs.players ?? []).filter(
      (p) => p.seat !== hero.seat && !p.is_folded && !p.is_sitting_out
    );
    if (live.length !== 1) return null;
    const opponent = live[0];
    if (opponent.is_all_in || !(opponent.stack > 0)) return null;
    const history = Array.isArray(gs.actionHistory) ? gs.actionHistory : [];
    const river = history.filter((a) => String(a.stage) === 'river');
    if (river.some((a) => WAGERS.has(String(a.action)))) return null;
    const heCheck = river.some((a) => a.seat === opponent.seat && String(a.action) === 'check');
    if (!heCheck && river.length > 0) return null;
    const prev = history.some((a) => String(a.stage) === 'turn' && WAGERS.has(String(a.action)))
      ? 'bet'
      : 'check';
    return { opponent, position: heCheck ? 'ip' : 'oop', prev };
  } catch {
    return null;
  }
}

/** His range for the spot: the PLO6 people cell unless refused, else the PLO5 people cell of the same role and line. */
export function plo6RiverBluffHist(
  position: 'ip' | 'oop',
  prev: 'bet' | 'check'
): { hist: readonly number[]; source: 'plo6' | 'plo5' } | null {
  const role = position === 'ip' ? 'checkfirst' : 'ipstart';
  const own = T.ranges[`plo6|${role}|${prev}`];
  if (own && !own.refused && Array.isArray(own.hist)) return { hist: own.hist, source: 'plo6' };
  const prior = omahaRiverOpeningCellHist('plo5', role, prev);
  return prior ? { hist: prior, source: 'plo5' } : null;
}

const SIZE_ORDER = ['d>110', 'c70-110', 'b40-70', 'a<40'];
function shrinkCell(cell: FoldCell | undefined, k: number, parent: number): number {
  if (!cell || !(cell.n > 0) || !(cell.eq > 0)) return parent;
  const g = cell.eq / cell.n;
  const m = (Math.min(cell.fold, cell.n) + k * g * parent) / (cell.eq + k * g);
  return fin(m) && m >= 0 ? m : parent;
}

/**
 * People's fold multiplier for a Horse river bet of `ratio` x pot on this line: the PLO6 cell (line, then size) when
 * neither is refused, with its answers behind it; else the PLO5 line-and-size prior with NO answers behind it.
 */
export function plo6RiverBluffPeopleFold(
  line: OmahaPeopleFoldLine,
  ratio: number
): { m: number; n: number; source: 'plo6' | 'plo5' } {
  const k = OMAHA_STRONG_HAND_CHECK_FOLD_PRIOR_OPPS.river;
  let size = omahaPeopleFoldSizeCell(ratio);
  for (
    let i = SIZE_ORDER.indexOf(size);
    i < SIZE_ORDER.length && !T.folds[`plo6|river|all|${size}`];
    i++
  )
    size = SIZE_ORDER[i];
  const all = T.folds[`plo6|river|all|${size}`];
  const lineCell = T.folds[`plo6|river|${line}|${size}`];
  if (all && !all.refused && lineCell && !lineCell.refused)
    return { m: shrinkCell(lineCell, k, shrinkCell(all, k, 1)), n: lineCell.n, source: 'plo6' };
  return { m: omahaPeopleFoldMultiplier('plo5', 'river', line, ratio).m, n: 0, source: 'plo5' };
}

export interface Plo6RiverBluffResult {
  decision: HorseDecision;
  changed: boolean;
  verdict?: OmahaRiverOpeningVerdict;
}

/**
 * The option's one entry. Every decision that is not a final check in the spot is returned as given (the same
 * object). `recordOf` reads his public answers to river aggression (null: none); `legalize` is the engine's legalizer.
 */
export function plo6RiverBluffRule(
  decision: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  enabled: boolean,
  rake: number,
  legalize: (d: HorseDecision) => HorseDecision,
  recordOf: (opponent: SeatPlayer) => { folds: number; opps: number; prior: number } | null
): Plo6RiverBluffResult {
  const same: Plo6RiverBluffResult = { decision, changed: false };
  if (enabled !== true || decision.action !== 'check') return same;
  try {
    const spot = plo6RiverBluffSpot(hero, gs);
    if (!spot) return same;
    const range = plo6RiverBluffHist(spot.position, spot.prev);
    if (!range) return same;
    const bins = withSixCardCount(() =>
      omahaOpeningBinsOnBoard(
        hero.cards as Card[],
        gs.communityCards as Card[],
        (hero.knownDeadCards ?? []) as Card[],
        undefined,
        true
      )
    );
    if (!bins) return same;
    const amounts = omahaCardImpactAmounts(hero, spot.opponent, gs);
    if (!amounts.length) return same;
    let rec: { folds: number; opps: number; prior: number } | null = null;
    try {
      rec = recordOf(spot.opponent);
    } catch {
      rec = null;
    }
    const k = OMAHA_STRONG_HAND_CHECK_FOLD_PRIOR_OPPS.river;
    const line = omahaPeopleFoldLineOf(gs.actionHistory, 'river', hero.seat);
    const foldAt = (B: number) => {
      const ppl = plo6RiverBluffPeopleFold(line, B / gs.pot);
      if (!rec || !fin(rec.prior) || !(rec.prior > 0)) return { m: ppl.m, n: ppl.n };
      const his = omahaFoldMultiplierOnPeople(
        [{ cell: { folds: rec.folds, opps: rec.opps }, eq: rec.prior }],
        ppl.m,
        rec.prior,
        k
      );
      return { m: his.m, n: ppl.n + his.n };
    };
    const verdict = omahaRiverOpeningPrice(
      range.hist,
      bins,
      gs.pot,
      amounts,
      rake,
      foldAt(amounts[amounts.length - 1]),
      spot.position,
      foldAt
    );
    if (!verdict || verdict.kind !== 'bluff') return verdict ? { ...same, verdict } : same;
    const row = omahaRiverOpeningMathBluff(verdict);
    if (!row) return { ...same, verdict };
    const legal = legalize({ ...decision, action: 'bet', amount: row.amount });
    if (legal.action !== 'bet' && legal.action !== 'all_in') return { ...same, verdict };
    if (
      !fin(legal.amount) ||
      !((legal.amount as number) > 0) ||
      (legal.amount as number) > hero.stack + 0.005
    )
      return { ...same, verdict };
    return {
      decision: { ...decision, action: legal.action, amount: round2(legal.amount as number) },
      changed: true,
      verdict,
    };
  } catch {
    return same;
  }
}
