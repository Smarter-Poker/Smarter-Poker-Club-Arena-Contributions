/**
 * THE RAISE OF THE HORSE'S OWN BET, PRICED ON THE RAISER'S OWN RECORD (omahaRaisedOwnBetReadsRaiserRecord; PLO-OWNER
 * lead-12 worker FACERAISE, 2026-12-01; default OFF, read `=== true`). Version 2 (lead-12 ruling 1:45 PM CST Dec 1).
 *
 * WHY (plo-lead7-01TLQer8/l12-faceraise/BUILD.md, out/job1-tables.md, out/be-street.md; 30 days of PLO4/PLO5 cash with
 * people, public actions and shown cards only). People raise a Horse's first flop/turn wager 7.3% of the time; one
 * frequent player raises it 11.3%, and 18.9% when the bet is under 0.4 pot (people 9.1%). After a SMALL heads-up
 * Horse bet is raised the Horse folds 69.2% (n 406) against a zero-equity break-even of 52.7% (z +7.2); against
 * everybody else 65.9% against 49.1% (z +4.7). The Horse folds the same share to a frequent raiser as to a rare one
 * (56.8% vs 57.1%): the folding decisions price the raise with one stated row for every raiser.
 *
 * WHAT. PLO4/PLO5 cash, one board, high only, no bomb pot; the flop or the turn; HEADS-UP; the Horse made the
 * street's first wager and faces exactly one raise, and the call does not commit its whole stack. When the decision
 * every rule arrived at is a FOLD, the fold is priced once more by the street's own facing-bet verdict (flop:
 * omahaFlopFacingBetEvVerdict; turn: omahaFacingBetEvVerdict) with the verdict's own value region and ONE non-value
 * share q of the raiser's range, the same arithmetic for every raiser:
 *   rho_p = people's raise rate facing a first wager of this street x size band x board high card (every person,
 *           30 days; OMAHA_RAISED_OWN_BET_PEOPLE_RAISE),
 *   q_p   = people's SHOWN non-value share (one pair or worse) of such raises, street x size band
 *           (OMAHA_RAISED_OWN_BET_PEOPLE_NON_VALUE),
 *   rho   = HIS lifetime public raise rate there (decision HUD `${f|t}.rBet.${band}`), shrunk toward rho_p with the
 *           statistic's own k (weight n / (n + k)); no record = rho_p exactly; read at its narrow side (one SE lower),
 *   q     = 1 - min(rho, (1 - q_p) x rho_p) / rho: his value raises are taken to come at people's value rate, so the
 *           raises beyond people's rate are the non-value part (at rho = rho_p, q = q_p; a rarer raiser, fewer);
 *   bounds (both priced, never a limit on any Horse action): q is at most HIS shown non-value share of his raises
 *           (decision HUD `x.valueShare` raise line of this size, shrunk toward q_p by its n) when he has shown raises,
 *           and at most the bluff-catcher indifference share of this call, paid / (paid + winnable): beyond that share a
 *           hand with no equity against his value raises would call, which is the break-even of a pure bluff.
 * Where the verdict calls with that q, the Horse calls; otherwise the fold stands. It never turns a call into a fold,
 * never makes a raise, and never commits the whole stack (a call for all the chips stays with the rules). Identity never
 * enters: his record is his own public record, read the same way for every raiser; no unshown card is read.
 *
 * Version 1 (range = the strongest W x rho of holdings) failed its over-call bar (A4(i)): for a raiser who raises one
 * bet in five the range grew to 0.8-0.9 of all holdings and priced weak hands as calls. It never shipped.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { noteDecisionRuleReceipt, noteFire } from './BrainTelemetry.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';
import { v81StreetWager } from './HorseOmahaBigBetCalls.js';
import {
  omahaFlopFacingBetEvSpot,
  omahaFlopFacingBetEvVerdict,
} from './HorseOmahaFlopFacingBetEv.js';
import {
  omahaFacingBetEvSpot,
  type OmahaFacingBetEvRead,
  type OmahaFacingBetEvSpot,
} from './HorseOmahaFacingBetEv.js';
import { OMAHA_RERAISED_FLOP_FOLD_RIVERS } from './HorseOmahaReraisedFlopFoldPriced.js';

export type OmahaRaisedOwnBetBand = 's' | 'm' | 'l';
export type OmahaRaisedOwnBetBoard = 'low' | 'mid' | 'high';

/** The HUD's size band of the Horse's own wager over the pot before it (s < 0.4, m < 0.75, l the rest). */
export function omahaRaisedOwnBetBandOf(frac: number): OmahaRaisedOwnBetBand {
  return frac < 0.4 ? 's' : frac < 0.75 ? 'm' : 'l';
}
/** The board's high card: low = nine or lower, mid = ten or jack, high = queen or higher. */
export function omahaRaisedOwnBetBoardOf(board: readonly Card[]): OmahaRaisedOwnBetBoard | null {
  const R = '23456789TJQKA';
  let hi = -1;
  for (const c of board) {
    const r = R.indexOf(
      String(c?.rank ?? '').toUpperCase() === '10' ? 'T' : String(c?.rank ?? '').toUpperCase()
    );
    if (r < 0) return null;
    hi = Math.max(hi, r);
  }
  if (hi < 0) return null;
  return hi <= 7 ? 'low' : hi <= 9 ? 'mid' : 'high';
}

/**
 * PEOPLE'S RAISE RATE facing the street's FIRST wager heads-up, [raises, faced], every person, PLO4 and PLO5 pooled,
 * 2026-11-01 .. 2026-12-01 15Z (l12-faceraise/out/people-cells.md; public actions only). Overbets read the 'l' row.
 */
export const OMAHA_RAISED_OWN_BET_PEOPLE_RAISE: Readonly<
  Record<
    'flop' | 'turn',
    Readonly<
      Record<
        OmahaRaisedOwnBetBand,
        Readonly<Record<OmahaRaisedOwnBetBoard, readonly [number, number]>>
      >
    >
  >
> = Object.freeze({
  flop: {
    s: { low: [80, 409], mid: [90, 468], high: [154, 1315] },
    m: { low: [60, 409], mid: [42, 397], high: [101, 1100] },
    l: { low: [35, 253], mid: [20, 235], high: [37, 605] },
  },
  turn: {
    s: { low: [22, 121], mid: [49, 230], high: [122, 730] },
    m: { low: [12, 151], mid: [30, 266], high: [75, 775] },
    l: { low: [15, 224], mid: [13, 359], high: [65, 1309] },
  },
});
/**
 * PEOPLE'S SHOWN NON-VALUE SHARE of a raise of the street's first wager heads-up, [non-value, shown], every person, PLO4
 * and PLO5 pooled, 2026-11-01 .. 2026-12-01 15Z (l12-faceraise/out/qcells.md; shown hands only, one pair or worse on the
 * raise street). Showdown-biased toward strength (a raise that wins uncontested is never seen): q_p is if anything low.
 */
export const OMAHA_RAISED_OWN_BET_PEOPLE_NON_VALUE: Readonly<
  Record<'flop' | 'turn', Readonly<Record<OmahaRaisedOwnBetBand, readonly [number, number]>>>
> = Object.freeze({
  flop: { s: [28, 65], m: [25, 90], l: [5, 20] },
  turn: { s: [4, 27], m: [4, 36], l: [3, 49] },
});

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const wager = (a: unknown) => a === 'bet' || a === 'raise' || a === 'all_in';

/** The spot: the Horse's own first wager on this street raised once, heads-up; null outside it. */
export function omahaRaisedOwnBetSpotOf(
  player: SeatPlayer,
  gs: HorseGameStateV2
): {
  street: 'flop' | 'turn';
  raiserSeat: number;
  raiserId: string | null;
  band: OmahaRaisedOwnBetBand;
  board: OmahaRaisedOwnBetBoard;
  game: 'plo4' | 'plo5';
} | null {
  const variant = String(gs.gameVariant ?? '').toLowerCase();
  if (variant !== 'plo4' && variant !== 'plo5') return null;
  const hole = player.cards ?? [];
  if (hole.length !== (variant === 'plo5' ? 5 : 4)) return null;
  if (omahaIsTournamentMode(gs)) return null;
  if (gs.gameMode !== undefined && gs.gameMode !== 'cash') return null;
  if (gs.bombPot === true) return null;
  if (
    (gs.boardCount ?? 1) > 1 ||
    (gs.communityCards2?.length ?? 0) > 0 ||
    (gs.communityCards3?.length ?? 0) > 0
  )
    return null;
  if (gs.variantRules?.splitLow8OrBetter === true) return null;
  if (gs.bettingStructure === 'fixed_limit' || gs.allInOrFold === true || gs.wagersCapped === true)
    return null;
  const street = gs.stage === 'flop' ? 'flop' : gs.stage === 'turn' ? 'turn' : null;
  if (!street) return null;
  const board = gs.communityCards ?? [];
  if (board.length !== (street === 'flop' ? 3 : 4)) return null;
  const live = (gs.players ?? []).filter((p) => !p.is_folded && !p.is_sitting_out);
  if (live.length !== 2) return null;
  let level = 0;
  const w: { seat: number; amount: number }[] = [];
  for (const a of gs.actionHistory ?? []) {
    if (String(a.stage) !== street || !wager(a.action)) continue;
    const amt = fin(a.amount) ? Math.max(0, a.amount) : 0;
    if (amt <= level + 0.005) continue;
    level = amt;
    w.push({ seat: a.seat, amount: amt });
  }
  if (w.length !== 2 || w[0]!.seat !== player.seat || w[1]!.seat === player.seat) return null;
  const bets = new Map((gs.players ?? []).map((p) => [p.seat, p.bet]));
  const faced = v81StreetWager(gs.actionHistory, street, bets, gs.pot);
  if (!faced) return null;
  const potAtStreet = faced.potBefore - w[0]!.amount;
  if (!(potAtStreet > 0.005)) return null;
  const bd = omahaRaisedOwnBetBoardOf(board);
  if (!bd) return null;
  const raiser = live.find((p) => p.seat === w[1]!.seat);
  return {
    street,
    raiserSeat: w[1]!.seat,
    raiserId: raiser?.user_id ?? null,
    band: omahaRaisedOwnBetBandOf(w[0]!.amount / potAtStreet),
    board: bd,
    game: variant,
  };
}

/** The raiser's non-value share q (his record over people's cells), before the per-call indifference bound. */
export function omahaRaisedOwnBetNonValue(
  spot: NonNullable<ReturnType<typeof omahaRaisedOwnBetSpotOf>>,
  raiseFrac: number,
  telemetry: boolean,
  hud: OmahaRaisedOwnBetHud
): {
  q: number;
  rho: number;
  rhoNarrow: number;
  n: number;
  rhoPeople: number;
  qPeople: number;
  shownCap: number | null;
} {
  const [raises, faced] = OMAHA_RAISED_OWN_BET_PEOPLE_RAISE[spot.street][spot.band][spot.board];
  const rhoPeople = raises / faced;
  const priorSe = Math.sqrt((rhoPeople * (1 - rhoPeople)) / faced);
  const [nv, shown] = OMAHA_RAISED_OWN_BET_PEOPLE_NON_VALUE[spot.street][spot.band];
  const qPeople = nv / shown;
  let rho = rhoPeople;
  let n = 0;
  let k = 0;
  let shownCap: number | null = null;
  if (spot.raiserId) {
    const r = hud.stat(
      spot.raiserId,
      spot.game,
      `${spot.street === 'flop' ? 'f' : 't'}.rBet.${spot.band}`,
      rhoPeople,
      telemetry
    );
    if (fin(r.p)) rho = Math.max(0, Math.min(1, r.p));
    n = fin(r.n) ? r.n : 0;
    k = fin(r.k) ? r.k : 0;
    // his own SHOWN raises of this size: the value share shown (shrunk toward people's by its n); a cap on q
    const v = hud.statIn(
      spot.raiserId,
      spot.game,
      'x.valueShare',
      { street: spot.street, line: 'raise', size: raiseFrac > 0.7 ? 'big' : 'small' },
      1 - qPeople,
      telemetry
    );
    if (fin(v.p) && fin(v.n) && v.n > 0) shownCap = Math.max(0, Math.min(1, 1 - v.p));
  }
  const w = n + k > 0 ? k / (n + k) : 1;
  const own = n + k > 0 ? Math.sqrt((rho * (1 - rho)) / (n + k)) : 0;
  const se = Math.sqrt(own * own + (w * priorSe) ** 2);
  const rhoNarrow = Math.max(0, rho - se);
  const valueRate = (1 - qPeople) * rhoPeople;
  let q = rhoNarrow > 0 ? 1 - Math.min(rhoNarrow, valueRate) / rhoNarrow : 0;
  if (shownCap !== null) q = Math.min(q, shownCap);
  return { q: Math.max(0, Math.min(1, q)), rho, rhoNarrow, n, rhoPeople, qPeople, shownCap };
}

/** The two decision-HUD reads the price needs, handed in by HorseLogic (the HUD's decision reader). */
export interface OmahaRaisedOwnBetHud {
  stat: (
    opponentId: string,
    family: 'plo4' | 'plo5',
    stat: string,
    prior?: number | null,
    receipt?: boolean
  ) => { p: number | null; n: number; k: number };
  statIn: (
    opponentId: string,
    family: 'plo4' | 'plo5',
    alias: 'x.valueShare',
    ctx: { street: 'flop' | 'turn'; line: 'raise'; size: 'small' | 'big' },
    prior?: number | null,
    receipt?: boolean
  ) => { p: number | null; n: number };
}

/** What HorseLogic hands the rule: its own pricing inputs (the verdicts' context). */
export interface OmahaRaisedOwnBetRuleDeps {
  telemetry: boolean;
  hud: OmahaRaisedOwnBetHud;
  rake: number;
  inPosition: boolean;
  /** the turn facing-bet verdict on a given spot (HorseLogic's own context: rake, realization); null if it cannot */
  turnVerdict: (
    spot: OmahaFacingBetEvSpot,
    read: OmahaFacingBetEvRead
  ) => { call: boolean; ev: number } | null;
}

/**
 * The rule: a heads-up flop/turn fold facing a raise of the Horse's own first wager becomes a call where the street's
 * verdict calls against the raiser's measured range at its narrow side. Anything else returns the decision given.
 */
export function omahaRaisedOwnBetRule(
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  deps: OmahaRaisedOwnBetRuleDeps
): HorseDecision {
  if (decision.action !== 'fold') return decision;
  try {
    const spot = omahaRaisedOwnBetSpotOf(player, gs);
    if (!spot) return decision;
    const hole = player.cards ?? [];
    const board = gs.communityCards ?? [];
    const dead = player.knownDeadCards ?? [];
    // the street's own spot (its raise row's value region, the call's chips)
    const flopSpot = spot.street === 'flop' ? omahaFlopFacingBetEvSpot(player, gs) : null;
    const turnSpot = spot.street === 'turn' ? omahaFacingBetEvSpot(player, gs) : null;
    const s = flopSpot ?? turnSpot;
    if (!s || !s.isRaise || (turnSpot && turnSpot.street !== 'turn')) return decision;
    // a call for the whole stack stays with the rules (the option never commits all the chips)
    if (s.allIn) return decision;
    const nv = omahaRaisedOwnBetNonValue(spot, s.potFrac, deps.telemetry, deps.hud);
    // the priced bound: the bluff-catcher indifference share of this call
    const indifference = s.paid / Math.max(1e-9, s.paid + s.winnable);
    const q = Math.min(nv.q, indifference);
    // Version 3 (2026-12-06): only re-price a live fold when the raiser has a measured public record (n > 0)
    // whose narrow-side non-value share q strictly exceeds the street verdict's baseline raise non-value share
    // (s.priorBluff). In v2, firing when n = 0 or q <= s.priorBluff (including q = 0.000!) substituted
    // omahaFlopFacingBetEvVerdict for live V40 folding against tight/unknown raisers (37 of 44 flips in replay),
    // which caused the A4(i) half-pot flop over-call failure.
    if (!(nv.n > 0) || !(q > s.priorBluff)) return decision;
    const read = {
      measured: false,
      betCheckedToRatio: null,
      pricedShare: q,
    } as OmahaFacingBetEvRead;
    let calls: boolean | null = null;
    if (flopSpot) {
      const v = omahaFlopFacingBetEvVerdict(flopSpot, hole, board, dead, read, {
        rake: deps.rake,
        inPosition: deps.inPosition,
        riversPerTurn: OMAHA_RERAISED_FLOP_FOLD_RIVERS,
      });
      calls = v ? v.call : null;
    } else if (turnSpot) {
      const v = deps.turnVerdict(turnSpot, read);
      calls = v ? v.call : null;
    }
    if (calls === null) return decision;
    if (!calls) {
      if (deps.telemetry) noteFire('omaha_raised_own_bet_record_fold');
      return decision;
    }
    if (deps.telemetry) {
      noteFire('omaha_raised_own_bet_record_call');
      if (nv.n > 0) noteFire('omaha_raised_own_bet_record_own_read');
      if (q < nv.q) noteFire('omaha_raised_own_bet_record_indifference_bound');
    }
    const called: HorseDecision = { ...decision, action: 'call', amount: s.paid };
    delete called.continuationGuard;
    // PER-HAND OPTION RECEIPT (telemetry only): the fold this option turned into the call (HorseHandOptionReceipts).
    if (deps.telemetry)
      noteDecisionRuleReceipt('omaha_raised_own_bet_record_call', decision, called);
    return called;
  } catch {
    if (deps.telemetry) noteFire('omaha_strategy_rule_failed');
    return decision;
  }
}
