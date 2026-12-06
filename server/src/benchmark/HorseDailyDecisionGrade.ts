/**
 * HORSE DAILY DECISION GRADE - where Horses lose chips to people, per spot
 * class, graded on real cards (2026-11-20).
 *
 * Pure. No network, no clock, no database: the CLI
 * (scripts/horse-daily-decision-grade.ts) fetches with bounded read-only
 * SELECTs and hands the rows here.
 *
 * WHAT IT READS. Since about 1:12 PM Chicago on 2026-11-20 every Horse's dealt
 * hole cards are kept for every hand in the private Horse dealt-cards table
 * (#11511; service-role read only, no client path; only the CLI names it). Before that only hands
 * that reached showdown carried cards. The report joins those cards to the
 * public action line of hand_history and to ca_hand_facts' realised nets.
 *
 * OWNER RULE (2026-11-13 23:42 Chicago). The exact mucked hole cards of a
 * person's hand folded with no chips in are never stored or reconstructed.
 * A person's cards reach this report from exactly two places, both filtered
 * inside the database so nothing else leaves it:
 *   1. a showdown: cards the person showed (hand_history.showdown, not mucked);
 *   2. ca_hand_facts.hole_cards of a person who PUT CHIPS IN (invested > 0)
 *      AND WENT ALL-IN in the hand. Those rows are stored already (the owner
 *      rule forbids only the cards of a hand folded with no chips in, and
 *      ca_hand_facts keeps none for such a hand); a person who put no chips in
 *      is never read, by the SQL (invested > 0) and again here (a row whose
 *      fact shows nothing invested, or that belongs to a Horse, is dropped).
 *      These cards are used ONLY to grade a Horse's FOLD or CALL heads-up
 *      facing that person's ALL-IN, and for nothing else (no class, no bet,
 *      no raise, no multiway spot, no check comparison).
 * A THIRD SOURCE exists for VALIDATION ONLY and grades no decision:
 *   3. ca_hand_facts.hole_cards of a person who PUT CHIPS IN (invested > 0),
 *      all-in or not, whether or not that person later folded unseen.
 *      EXACT FILTER: the hands statement's `chipsin_cards` clause (a person,
 *      never a Horse; f.invested > 0; f.hole_cards is not null), and again
 *      here: storedPersonCards drops any row of a Horse or of a fact with
 *      nothing invested, exactly as the all-in path of rule 2 does, and the
 *      card is looked up only for a person whose chips the public seat line
 *      shows in the pot BEFORE the Horse decided (hadChipsInAtDecision).
 *      SINGLE PERMITTED USE: the truth the range grade's validation compares
 *      its range-priced value with, in aggregate (n, sign agreement, means,
 *      gap, SE), on decisions where every live person already had chips in.
 *      Group G2 since 2026-12-01 (owner authorization, Dan, 9:13 AM Chicago;
 *      G2_TRUTH below); group G1 since 2026-12-05 (G1_TRUTH below).
 *      AUTHORIZATION FOR G1 (2026-12-05). On Nov 28 the lane lead told the
 *      owner that ca_hand_facts.hole_cards holds the cards of every person
 *      who put chips in, including those who later folded without showing,
 *      that those cards would let the range grade check almost all of its
 *      decisions, and that the lane would not use them without his word. On
 *      Dec 5 the lead listed it again among the open improvements ("Using the
 *      stored cards of players who folded would close it; I left that
 *      alone"). The owner's reply, 12:44 PM CST Dec 5, verbatim: "FINISH UP
 *      ANY AND ALL UNFINISHED WORK, AND THEN GO AHEAD AND FULLY BUILD, FIX AND
 *      ENHANCE ALL OF THESE AND MAKE SURE THEY ARE FULLY WIRED IN AND TESTED
 *      BEFORE CLAIMING SUCCESS." It covers this use only.
 *      NEVER: a decision's own real-card grade or flag (the real-card grade
 *      keeps sources 1 and 2 and nothing else); a row; a per-hand output; the
 *      markdown, the JSON, a log or a scratch file; a card, a hand id or a
 *      user id in any output; any live Horse decision (this is offline
 *      grading code under server/src/benchmark and server/scripts only).
 *      The cards of a hand folded with no chips in are still never stored or
 *      reconstructed, and a live person with no chips in yet at the node is
 *      never read: that decision stays out of the validation sample.
 * Output is aggregate: no hole card and no hand id is printed; people appear
 * by table alias only.
 *
 * WHAT IS GRADED. Every Horse decision facing a person's wager (the street's
 * last bettor or raiser is a person), and every unopened Horse bet with a
 * person still live. DECLARED before the first run, sign: + = the Horse lost.
 *
 *   fold   forgone call EV on real cards, eq x (pot + toCall) - toCall in bb,
 *          eq = all-in equity against the real cards of every live opponent
 *          (InsuranceEquity: exact enumeration, the engine's own evaluator).
 *          Basis `fold_all_in_exact` when the call would end the betting (the
 *          Horse or every opponent all-in): pot odds against all-in equity.
 *          Heads-up facing a person's all-in, the person's cards come from the
 *          showdown or, failing that, from rule 2 above (chips in, all-in).
 *          Basis `fold_showdown_equity` otherwise, only when every live person
 *          showed at showdown: realisation 1, no later betting (an ASSUMPTION;
 *          the same one the PLO lead's LIVEGRADE declared). Preflop folds are
 *          graded only on the all-in basis.
 *   call   heads-up facing a person's all-in, with the person's cards known
 *          (showdown or rule 2): basis `call_all_in_exact`, the call's EV on
 *          real cards against folding, -(eq x (pot + toCall) - toCall). Any
 *          other call: the realised result, as a raise.
 *   raise  the realised result from the decision point in bb: the Horse's
 *          hand net plus what it had already put in before the decision
 *          (sunk), negated = the realised result against folding there.
 *   bet    (unopened) against CHECKING where the check is knowable: the check
 *          would close the street (every other live seat that can act has
 *          already checked), the hand's final five-card board is stored (no
 *          run-it-twice) and every live opponent's cards are known (a Horse's
 *          kept cards; a person's only from the showdown, never rule 2). The
 *          check's value is the Horse's real share of the pot on that board,
 *          eq x pot; loss = (eq x pot - realised result from the decision
 *          point). On the river the check ends the hand: basis
 *          `bet_vs_check_river_exact`. On the flop or turn the next street is
 *          the stored one and later betting is ASSUMED away (realisation 1):
 *          basis `bet_vs_check_showdown`. Otherwise the bet is graded against
 *          giving the pot up (basis `realised`) and kept in its own class
 *          ("bet vs give up"), never mixed with "bet vs check".
 *   anything else is UNGRADED with its reason. Nothing is guessed.
 *
 * A heads-up fold to a person's (non all-in) bet can never be graded (the
 * hand ends, nothing is shown, and rule 2 does not apply): the report counts
 * them, it does not estimate them. Graded non-all-in folds are therefore
 * multiway folds whose bettor later showed down, a selected sample.
 *
 * VARIANTS. NLH, PLO4, PLO5 and PLO6 are graded. PLO8 (hi-lo split pots: the
 * high-only equity above would misprice every decision) and every other
 * variant are left out EXPLICITLY: the report counts their hands with a
 * person dealt in, per variant, from a separate count statement.
 *
 * One hand can carry several decisions of one Horse, each graded on the same
 * hand result, so the standard error is clustered by hand. A class is FLAGGED
 * only under THE FLAG RULE below (2026-11-28: a false-discovery-controlled bar
 * across every row tested that day, or the same row beyond about 2 SE two
 * reports running; a row beyond the earlier 1 SE bar that does not flag shows
 * as "watch"; when over 80% of the row is against one person it must clear the
 * same bar without that person, otherwise "one person", ONE_PERSON_SHARE). The
 * same table is shown with the most frequent person excluded (owner rule:
 * results must hold without the most frequent opponent).
 *
 * Tournament decisions are graded in chips / big blind, not in prize equity.
 * The person / Horse split is DATA IDENTIFICATION ONLY (CLAUDE.md 10.5):
 * nothing here feeds a strategy. NEVER call the Horses "bots".
 */
import type { Card, CardRank, CardSuit } from '../types.js';
import {
  holdemPreflopScore,
  nextCardOutlook,
  nlhNutStatus,
  omahaDrawQuality,
  omahaMadeClass,
  omahaNutStatus,
  omahaPreflopPercentile,
  scoreHoldem,
  scoreOmahaHi,
  scoreOmahaHiPartial,
  variantInfo,
} from '../engine/HorseEval.js';
/**
 * All-in equity calculator, injected by the caller (the CLI passes the engine's
 * insuranceEquity). This module never imports a synchronous Monte Carlo
 * calculator itself, so it keeps the live-thread worker boundary
 * (SyncMonteCarloWorkerBoundary.guard.test.ts).
 */
export type EquityFn = (
  hero: Card[],
  opponents: Card[][],
  board: Card[],
  variant: string
) => { equity: number };
import { isReadOnlyStatement } from './RiverBluffLiveReport.js';
import type { PooledSaved } from './HorseDailyDecisionGradePooled.js';

export const REPORT_SCHEMA = 'horse-daily-decision-grade/v1';
export const VARIANTS = ['nlh', 'plo4', 'plo5', 'plo6'] as const;
/** First instant every Horse's dealt cards are kept (first row of the table). */
export const ALL_HORSE_CARDS_KEPT_FROM = '2026-11-20T19:12:44Z';
export const FLAG_MIN_N = 10;
export const TOP_CLASSES = 15;

// ─────────────────────────────────────────────────────────────────────────────
// Input shapes (one row per hand, as renderHandsSql builds them)
// ─────────────────────────────────────────────────────────────────────────────

/** publicNode seat tuple (HorsePublicActionNode): [seat, behind, street wager, invested, dead invested,
 *  individual ante, flags], flags = folded 1 + all-in 2 + sitting out 4. */
export type SeatTuple = [number, number, number, number, number, number, number];

export interface RawAction {
  seat: number;
  stage: string;
  action: string;
  amount: number | null;
  origin: string | null;
  pot: number | null;
  toCall: number | null;
  currentBet: number | null;
  board: string | null;
  seats: SeatTuple[] | null;
}
export interface RawFact {
  uid: string;
  seat: number;
  net: number | null;
  net_bb: number | null;
  invested: number | null;
  horse: boolean;
  alias: string | null;
  /**
   * ca_hand_facts.vpip and saw_flop (read from 2026-11-29): the seat put chips in
   * voluntarily, the seat saw the flop. Used only to tell the pots a person entered from
   * the hands a person was merely dealt into. Absent (not null) = the read did not select them.
   */
  vpip?: boolean | null;
  flop?: boolean | null;
}
export interface RawHand {
  id: string;
  created_at: string;
  g: string;
  bb: number;
  tournament: boolean;
  ltg: boolean;
  bomb: boolean;
  build: string | null;
  acts: RawAction[] | null;
  facts: RawFact[] | null;
  horse_cards: Array<{ uid: string; seat: number; cards: string[] }> | null;
  /** user id -> cards, ONLY for seats that showed at showdown. */
  shown: Record<string, unknown> | null;
  /**
   * user id -> ca_hand_facts.hole_cards, ONLY for a person (not a Horse) who put chips in
   * (invested > 0) and went all-in in this hand. Used only for a heads-up fold or call
   * facing that person's all-in.
   */
  allin_cards?: Record<string, unknown> | null;
  /**
   * user id -> ca_hand_facts.hole_cards, ONLY for a person (not a Horse) who put chips in
   * (invested > 0: a blind, a call, a bet or a raise), all-in or not (read from 2026-12-01).
   * VALIDATION TRUTH ONLY: the range grade's validation (G2 from 2026-12-01, G1 from
   * 2026-12-05) compares its public-information price with these cards (see RANGE GRADE
   * VALIDATION TRUTH below). Never a decision's real-card grade, never printed, never written
   * to a report. Absent = the read did not select them.
   */
  chipsin_cards?: Record<string, unknown> | null;
  /** hand_history.community_cards: the hand's final board (for a bet graded against checking). */
  final_board?: unknown;
  /** the hand ran the board more than once (no single final board) */
  rit?: boolean | null;
  /**
   * hand_history.rake_amount and hand_history.bbj_amount (the Bad Beat Jackpot drop), in
   * chips (read from 2026-11-29). Both come out of the pot before it is awarded, so every
   * seat's stored net is after both. Absent (not null) = the read did not select them.
   */
  rake?: number | null;
  bbj?: number | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Read-only SQL
// ─────────────────────────────────────────────────────────────────────────────

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

/** One bounded SELECT for [start, end): hands with a person dealt in. */
export function renderHandsSql(start: string, end: string, horseCardsTable: string): string {
  if (!TS.test(start) || !TS.test(end)) throw new Error('START and END must be UTC instants (…Z)');
  if (!/^[a-z_]+\.[a-z_]+$/.test(horseCardsTable))
    throw new Error('horseCardsTable must be schema.table');
  const sql = `select h.id, h.created_at, h.game_variant as g, h.big_blind as bb,
 (h.tournament_id is not null) as tournament,
 exists(select 1 from lightning_hand lh where lh.hand_history_id = h.id) as ltg,
 (h.bomb_pot is not null and jsonb_typeof(h.bomb_pot) <> 'null') or h.community_cards2 is not null as bomb,
 h.engine_build as build, h.rake_amount as rake, h.bbj_amount as bbj,
 (select jsonb_agg(jsonb_build_object('seat', a->'seat', 'stage', a->'stage', 'action', a->'action',
    'amount', a->'amount', 'origin', a->'origin', 'pot', a->'publicNode'->'pot',
    'toCall', a->'publicNode'->'toCall', 'currentBet', a->'publicNode'->'currentBet',
    'board', a->'publicNode'->'boards'->0, 'seats', a->'publicNode'->'seats') order by o)
    from jsonb_array_elements(h.actions) with ordinality t(a, o)) as acts,
 (select jsonb_agg(jsonb_build_object('uid', f.user_id, 'seat', f.seat, 'net', f.net, 'net_bb', f.net_bb,
    'invested', f.invested, 'horse', coalesce(p.is_horse, false), 'alias', p.username,
    'vpip', f.vpip, 'flop', f.saw_flop))
    from ca_hand_facts f left join profiles p on p.id = f.user_id where f.hand_id = h.id) as facts,
 (select jsonb_agg(jsonb_build_object('uid', c.user_id, 'seat', c.seat, 'cards', c.hole_cards))
    from ${horseCardsTable} c where c.hand_id = h.id) as horse_cards,
 (select jsonb_object_agg(s->>'user_id', h.hole_cards->(s->>'user_id'))
    from jsonb_array_elements(case when jsonb_typeof(h.showdown) = 'array' then h.showdown else '[]'::jsonb end) s
    where coalesce((s->>'mucked')::boolean, false) = false and h.hole_cards ? (s->>'user_id')) as shown,
 (select jsonb_object_agg(f.user_id, f.hole_cards)
    from ca_hand_facts f join profiles p on p.id = f.user_id
    where f.hand_id = h.id and p.is_horse is not true and f.invested > 0 and f.was_all_in is true
      and f.hole_cards is not null) as allin_cards,
 (select jsonb_object_agg(f.user_id, f.hole_cards)
    from ca_hand_facts f join profiles p on p.id = f.user_id
    where f.hand_id = h.id and p.is_horse is not true and f.invested > 0
      and f.hole_cards is not null) as chipsin_cards,
 to_jsonb(h.community_cards) as final_board,
 coalesce(jsonb_typeof(h.rit_boards), 'null') <> 'null' as rit
from hand_history h
where h.created_at >= '${start}' and h.created_at < '${end}' and h.has_human is true
  and h.game_variant in (${VARIANTS.map((v) => `'${v}'`).join(', ')})`;
  if (!isReadOnlyStatement(sql)) throw new Error('rendered statement is not read-only');
  return sql;
}

/** Hands with a person dealt in, per variant this report does not grade (PLO8 and the rest). */
export function renderExcludedSql(start: string, end: string): string {
  if (!TS.test(start) || !TS.test(end)) throw new Error('START and END must be UTC instants (…Z)');
  const sql = `select h.game_variant as g, count(*)::int as n
from hand_history h
where h.created_at >= '${start}' and h.created_at < '${end}' and h.has_human is true
  and h.game_variant not in (${VARIANTS.map((v) => `'${v}'`).join(', ')})
group by h.game_variant`;
  if (!isReadOnlyStatement(sql)) throw new Error('rendered statement is not read-only');
  return sql;
}

/** The option rows now, and every audited change since `start`. */
export function renderSwitchSql(start: string): string {
  if (!TS.test(start)) throw new Error('START must be a UTC instant (…Z)');
  const sql = `select
 (select jsonb_agg(jsonb_build_object('option', s.option, 'state', s.state, 'updated_at', s.updated_at) order by s.option)
    from ca_horse_style_switch s) as rows,
 (select jsonb_agg(jsonb_build_object('option', a.option, 'old_state', a.old_state, 'new_state', a.new_state,
    'changed_at', a.changed_at) order by a.changed_at)
    from ca_horse_style_switch_audit a where a.changed_at >= '${start}') as audit`;
  if (!isReadOnlyStatement(sql)) throw new Error('rendered statement is not read-only');
  return sql;
}

// ─────────────────────────────────────────────────────────────────────────────
// Time (owner rule: every time shown is Central, America/Chicago)
// ─────────────────────────────────────────────────────────────────────────────

const CHICAGO = 'America/Chicago';

function chicagoOffsetMs(utcMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CHICAGO,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return (
    Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) -
    Math.floor(utcMs / 1000) * 1000
  );
}

/** An instant from text: with Z or an offset as written, without one as Chicago wall time. */
export function parseInstant(text: string): number {
  const t = text.trim().replace(' ', 'T');
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(t)) {
    const ms = Date.parse(t);
    if (!Number.isFinite(ms)) throw new Error(`${text} is not a time`);
    return ms;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!m)
    throw new Error(
      `${text} is not a time (use 2026-11-20T13:12 for Chicago, or an explicit offset)`
    );
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  let utc = wall - chicagoOffsetMs(wall);
  utc = wall - chicagoOffsetMs(utc);
  return utc;
}

export const utcIso = (ms: number): string =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');

export function chicagoStamp(ms: number): string {
  return (
    new Intl.DateTimeFormat('en-US', {
      timeZone: CHICAGO,
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(ms)) + ' Chicago'
  );
}

export function chicagoDay(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CHICAGO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

/** [start, end) in slices of `minutes` (the last may be shorter). */
export function timeSlices(
  startMs: number,
  endMs: number,
  minutes: number
): Array<[string, string]> {
  if (!(minutes >= 1 && minutes <= 240)) throw new Error('slice minutes must be in [1, 240]');
  if (!(endMs > startMs)) throw new Error('the window is empty');
  if (endMs - startMs > 8 * 86_400_000) throw new Error('the window is longer than 8 days');
  const out: Array<[string, string]> = [];
  for (let t = startMs; t < endMs; t += minutes * 60_000)
    out.push([utcIso(t), utcIso(Math.min(endMs, t + minutes * 60_000))]);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Cards and classes (the engine's own helpers; nothing re-derived here)
// ─────────────────────────────────────────────────────────────────────────────

const SUIT: Record<string, CardSuit> = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
const RANKS = new Set(['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A']);

function oneCard(v: unknown): Card | null {
  let rank: string | undefined;
  let suit: string | undefined;
  if (typeof v === 'string') {
    const m = /^(10|[2-9TJQKA])([shdc])/i.exec(v.trim());
    if (!m) return null;
    rank = m[1];
    suit = m[2];
  } else if (v && typeof v === 'object') {
    rank = String((v as { rank?: unknown }).rank ?? '');
    suit = String((v as { suit?: unknown }).suit ?? '');
  }
  if (!rank || !suit) return null;
  rank = rank.toUpperCase() === '10' ? 'T' : rank.toUpperCase();
  const s = SUIT[suit[0].toLowerCase()];
  if (!RANKS.has(rank) || !s) return null;
  return { rank: rank as CardRank, suit: s };
}

/** Cards from ['As','Kd'], [{rank,suit}] or a packed board string 'AsTd6s'; null unless every card parses and is distinct. */
export function parseCards(value: unknown): Card[] | null {
  let items: unknown[];
  if (typeof value === 'string') items = value.match(/(10|[2-9TJQKAtjqka])[shdcSHDC]/g) ?? [];
  else if (Array.isArray(value)) items = value;
  else return null;
  const cards = items.map(oneCard);
  if (cards.some((c) => c === null)) return null;
  const done = cards as Card[];
  if (new Set(done.map((c) => c.rank + c.suit)).size !== done.length) return null;
  return done;
}

const isOmaha = (g: string) => g.startsWith('plo');
const CATEGORY = [
  '',
  'high card',
  'pair',
  'two pair',
  'trips',
  'straight',
  'flush',
  'full house',
  'quads',
  'straight flush',
];

function band(x: number): string {
  if (x >= 0.9) return 'preflop top 10%';
  if (x >= 0.7) return 'preflop 70-90%';
  if (x >= 0.4) return 'preflop 40-70%';
  return 'preflop bottom 40%';
}

/** Made-hand and draw class of a Horse's cards on this board, from the engine's classifiers. */
export function horseHandClass(variant: string, hole: Card[], board: Card[]): string {
  if (board.length < 3) {
    if (isOmaha(variant))
      return hole.length >= 4 ? band(omahaPreflopPercentile(hole, false)) : 'preflop unknown';
    return hole.length === 2
      ? band(holdemPreflopScore(hole[0], hole[1], false))
      : 'preflop unknown';
  }
  const river = board.length >= 5;
  if (isOmaha(variant)) {
    const made = omahaMadeClass(hole, board);
    let name: string = made.cls;
    if (made.cls === 'strong') {
      const nut = omahaNutStatus(hole, board);
      if (made.category === 6) name = nut.higherFlushRanks === 0 ? 'nut flush' : 'non-nut flush';
      else if (made.category === 5) name = nut.straightIsNut ? 'nut straight' : 'non-nut straight';
      else name = CATEGORY[made.category] ?? 'strong';
    }
    if (!river) {
      const d = omahaDrawQuality(hole, board, false);
      if (d.nutty) name += ' + nut draw';
      else if (d.nutFlushDraw || d.dominatedFlushDraw || d.straightOuts >= 8) name += ' + draw';
    }
    return name;
  }
  const nut = nlhNutStatus(hole, board, false);
  let name = CATEGORY[nut.cat] ?? 'unknown';
  if (nut.cat === 6) name = nut.higherFlushRanks === 0 ? 'nut flush' : 'non-nut flush';
  if (!river && nut.cat <= 2 && nextCardOutlook(hole, board, variantInfo(variant)).good.length >= 9)
    name += ' + draw';
  return name;
}

export function sizeBucket(fraction: number): string {
  if (!(fraction > 0)) return 'unknown size';
  if (fraction <= 0.34) return '<=33% pot';
  if (fraction <= 0.67) return '34-66% pot';
  if (fraction <= 1.01) return '67-100% pot';
  return '>100% pot';
}

// ─────────────────────────────────────────────────────────────────────────────
// Grading one hand
// ─────────────────────────────────────────────────────────────────────────────

export type Pool = 'Lightning' | 'table' | 'tournament';
export type Basis =
  | 'fold_all_in_exact'
  | 'fold_showdown_equity'
  | 'call_all_in_exact'
  | 'bet_vs_check_river_exact'
  | 'bet_vs_check_showdown'
  | 'realised';
export type Ungraded =
  | 'person_cards_not_shown'
  | 'preflop_fold_not_all_in'
  | 'no_horse_cards'
  | 'no_board'
  | 'no_result';

export interface GradedDecision {
  hand: string;
  game: string;
  pool: Pool;
  street: string;
  /** 'facing <size>' | 'facing raise' | 'facing open' | 'facing 3-bet+' | 'unopened <size>' */
  situation: string;
  action: 'fold' | 'call' | 'raise' | 'bet';
  cls: string;
  headsUp: boolean;
  /** aliases of the people this decision is against (the bettor, or the live people for an unopened bet) */
  persons: string[];
  /** bb, + = the Horse lost; null when ungraded */
  lossBb: number | null;
  basis: Basis | null;
  ungraded: Ungraded | null;
  /** where the person's cards came from, for a fold or call graded on them */
  personCards?: 'showdown' | 'chips_in_all_in' | null;
}

const EPS = 1e-9;
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0)) || 0;
const FOLDED = 1;
const ALL_IN = 2;
const SITTING_OUT = 4;

/**
 * THE ONE READER of a person's stored chips-in cards (ca_hand_facts.hole_cards as the hands
 * statement returned them: `allin_cards`, and from 2026-12-01 `chipsin_cards`). The database
 * already keeps no cards for a person who put no chips in (migration
 * 20260901200000_no_cards_for_hands_nobody_paid_into.sql) and the statement asks only for
 * people with invested > 0; this drops, again, any row of a Horse, of a seat with no fact,
 * or of a fact that shows nothing invested, even if such a row came back.
 */
export function storedPersonCards(
  stored: Record<string, unknown> | null | undefined,
  facts: readonly RawFact[]
): Map<string, Card[]> {
  const out = new Map<string, Card[]>();
  for (const [uid, value] of Object.entries(stored ?? {})) {
    const f = facts.find((x) => x.uid === uid);
    if (!f || f.horse || !(num(f.invested) > 0)) continue;
    const parsed = parseCards(value);
    if (parsed) out.set(uid, parsed);
  }
  return out;
}

export function poolOf(h: Pick<RawHand, 'tournament' | 'ltg'>): Pool {
  return h.tournament ? 'tournament' : h.ltg ? 'Lightning' : 'table';
}

/** Every gradeable Horse decision of one hand. Bomb pots and unsupported variants yield none. */
export function gradeHand(h: RawHand, equity: EquityFn): GradedDecision[] {
  const out: GradedDecision[] = [];
  const facts = h.facts ?? [];
  const acts = h.acts ?? [];
  const bb = num(h.bb);
  if (h.bomb || !(VARIANTS as readonly string[]).includes(h.g) || !(bb > 0)) return out;
  if (acts.some((a) => a.action === 'bomb_ante')) return out;
  const bySeat = new Map<number, RawFact>(facts.map((f) => [f.seat, f]));
  if (!facts.some((f) => !f.horse) || !facts.some((f) => f.horse)) return out;

  // Horses' kept cards, and people's cards ONLY from a showdown.
  const cards = new Map<string, Card[]>();
  const personShown = new Set<string>();
  for (const c of h.horse_cards ?? []) {
    const parsed = parseCards(c.cards);
    if (parsed) cards.set(c.uid, parsed);
  }
  for (const [uid, shown] of Object.entries(h.shown ?? {})) {
    if (cards.has(uid)) continue;
    const parsed = parseCards(shown);
    if (parsed) {
      cards.set(uid, parsed);
      personShown.add(uid);
    }
  }
  // Owner rule: a person's stored cards are read only when that person put chips in and went
  // all-in; a Horse row or a fact with nothing invested is dropped even if the query returned it.
  const allInCards = storedPersonCards(h.allin_cards, facts);
  const finalBoard = h.rit ? null : parseCards(h.final_board ?? null);
  const pool = poolOf(h);
  let street = '';
  let lastAgg: { seat: number; fraction: number; order: number } | null = null;
  let aggs = 0;
  let acted = new Set<number>();

  for (const a of acts) {
    if (!a.seats || a.origin === 'forced' || a.pot == null) continue;
    if (a.stage !== street) {
      street = a.stage;
      lastAgg = null;
      aggs = 0;
      acted = new Set<number>();
    }
    const seats = new Map<number, SeatTuple>(a.seats.map((s) => [s[0], s]));
    const me = seats.get(a.seat);
    const fact = bySeat.get(a.seat);
    if (!me || !fact) continue;
    const toCall = num(a.toCall);
    const pot = num(a.pot);
    const amount = num(a.amount);
    const stack = num(me[1]);
    const added =
      a.action === 'call' || a.action === 'bet'
        ? amount
        : a.action === 'raise' || a.action === 'all_in'
          ? Math.max(0, amount - num(me[2]))
          : 0;
    const aggressive =
      a.action === 'bet' || a.action === 'raise' || (a.action === 'all_in' && added > toCall + EPS);
    const live = [...seats.values()].filter(
      (s) => s[0] !== a.seat && (num(s[6]) & (FOLDED | SITTING_OUT)) === 0 && bySeat.has(s[0])
    );
    const livePersons = live.filter((s) => !bySeat.get(s[0])!.horse);
    const allInSeat = (s: SeatTuple) => (num(s[6]) & ALL_IN) !== 0 || num(s[1]) <= EPS;

    const facingPerson =
      toCall > EPS && lastAgg !== null && bySeat.get(lastAgg.seat)?.horse === false;
    const unopenedBet = toCall <= EPS && aggressive && livePersons.length > 0;
    if (
      fact.horse &&
      live.length > 0 &&
      (facingPerson || unopenedBet) &&
      ['fold', 'call', 'raise', 'bet', 'all_in'].includes(a.action)
    ) {
      const action: GradedDecision['action'] = unopenedBet
        ? 'bet'
        : a.action === 'all_in'
          ? aggressive
            ? 'raise'
            : 'call'
          : (a.action as 'fold' | 'call' | 'raise');
      let situation: string;
      if (unopenedBet) situation = `unopened ${sizeBucket(pot > 0 ? added / pot : 0)}`;
      else if (street === 'preflop')
        situation = lastAgg!.order <= 1 ? 'facing open' : 'facing 3-bet+';
      else
        situation = lastAgg!.order > 1 ? 'facing raise' : `facing ${sizeBucket(lastAgg!.fraction)}`;
      const alias = (s: number) => bySeat.get(s)?.alias ?? `seat ${s}`;
      const persons = facingPerson ? [alias(lastAgg!.seat)] : livePersons.map((s) => alias(s[0]));
      const hero = cards.get(fact.uid) ?? null;
      const board = parseCards(a.board ?? '') ?? [];
      const d: GradedDecision = {
        hand: h.id,
        game: h.g,
        pool,
        street,
        situation,
        action,
        cls: hero ? horseHandClass(h.g, hero, board) : 'cards not kept',
        headsUp: live.length === 1,
        persons,
        lossBb: null,
        basis: null,
        ungraded: null,
      };
      // Heads-up against the person whose wager this is, and that person is all-in: the only
      // spot where the person's stored (chips-in, all-in) cards may be read.
      const bettor = facingPerson ? (seats.get(lastAgg!.seat) ?? null) : null;
      const vsAllInHeadsUp =
        bettor !== null && live.length === 1 && live[0][0] === bettor[0] && allInSeat(bettor);
      const bettorCards = (): { cards: Card[]; from: 'showdown' | 'chips_in_all_in' } | null => {
        const uid = bettor ? bySeat.get(bettor[0])!.uid : '';
        const shown = cards.get(uid);
        if (shown) return { cards: shown, from: 'showdown' };
        const kept = vsAllInHeadsUp ? allInCards.get(uid) : undefined;
        return kept ? { cards: kept, from: 'chips_in_all_in' } : null;
      };
      // A call for less than the wager risks only the stack; the uncovered part goes back to the bettor.
      const pay = Math.min(toCall, stack);
      const potFor = pot - (toCall - pay);
      if (action === 'fold') {
        const opp = vsAllInHeadsUp
          ? [bettorCards()?.cards ?? null]
          : live.map((s) => cards.get(bySeat.get(s[0])!.uid) ?? null);
        const closes = toCall >= stack - EPS || live.every(allInSeat);
        if (!hero) d.ungraded = 'no_horse_cards';
        else if (opp.some((c) => c === null)) d.ungraded = 'person_cards_not_shown';
        else if (street === 'preflop' && !closes) d.ungraded = 'preflop_fold_not_all_in';
        else if (street !== 'preflop' && board.length < 3) d.ungraded = 'no_board';
        else {
          const eq = equity(hero, opp as Card[][], board, h.g).equity / 100;
          d.lossBb = (eq * (potFor + pay) - pay) / bb;
          d.basis = closes ? 'fold_all_in_exact' : 'fold_showdown_equity';
          if (vsAllInHeadsUp) d.personCards = bettorCards()!.from;
        }
      } else if (action === 'call' && vsAllInHeadsUp && hero && bettorCards() !== null) {
        if (street !== 'preflop' && board.length < 3) d.ungraded = 'no_board';
        else {
          const opp = bettorCards()!;
          const eq = equity(hero, [opp.cards], board, h.g).equity / 100;
          d.lossBb = -(eq * (potFor + pay) - pay) / bb;
          d.basis = 'call_all_in_exact';
          d.personCards = opp.from;
        }
      } else if (fact.net == null) d.ungraded = 'no_result';
      else {
        const realised = num(fact.net) + num(me[3]);
        d.lossBb = -realised / bb;
        d.basis = 'realised';
        if (action === 'bet' && hero && street !== 'preflop' && finalBoard?.length === 5) {
          // Checking is knowable only where it would close the street, the stored board
          // continues this one, and every live opponent's cards are known (people: showdown only).
          const closesStreet = live.every((s) => allInSeat(s) || acted.has(s[0]));
          const continues = board.every(
            (c, i) => finalBoard[i]?.rank === c.rank && finalBoard[i]?.suit === c.suit
          );
          const opp = live.map((s) => {
            const f = bySeat.get(s[0])!;
            return f.horse || personShown.has(f.uid) ? (cards.get(f.uid) ?? null) : null;
          });
          if (closesStreet && continues && board.length >= 3 && opp.every((c) => c !== null)) {
            const share = equity(hero, opp as Card[][], finalBoard, h.g).equity / 100;
            d.lossBb = (share * pot - realised) / bb;
            d.basis = street === 'river' ? 'bet_vs_check_river_exact' : 'bet_vs_check_showdown';
          }
        }
      }
      out.push(d);
    }
    acted.add(a.seat);
    if (aggressive) {
      aggs += 1;
      // Preflop the blinds are the first wager, so an open is order 1 and a re-raise order 2.
      lastAgg = { seat: a.seat, fraction: pot > 0 ? added / pot : 0, order: aggs };
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Statistics
// ─────────────────────────────────────────────────────────────────────────────

export interface Stat {
  n: number;
  clusters: number;
  total: number;
  mean: number;
  /** standard error of the mean, clustered; null below two clusters */
  se: number | null;
  /**
   * skewness of the per-hand contributions to the mean (2026-11-28; absent in reports
   * written before). Negative = most hands lose a little and a few win a lot, the shape
   * of a call: the flag rule's p-value corrects for it (oneSidedP).
   */
  skew?: number | null;
  /**
   * Kept only where a hand carries more than one decision of the row (n above hands), from
   * 2026-11-29: [sum c^2, sum r c, sum r^2 c, sum r c^2, sum c^3] over the row's hands, c =
   * the hand's decisions and r = its residual (its total minus mean x c). Not read by the
   * daily rule. With them the pooled section can re-centre this row on a several-day mean
   * exactly (HorseDailyDecisionGradePooled.ts); where every hand has one decision they are
   * [hands, 0, sum r^2, 0, hands] and are not stored.
   */
  moments?: [number, number, number, number, number];
}

/** A row with one person excluded, as ClassRow.without keeps it. */
export type Excluded = Tested & Pick<Stat, 'moments'>;

/** Mean with a cluster-robust standard error (one cluster per hand). */
export function clusteredStat(values: ReadonlyArray<{ cluster: string; x: number }>): Stat {
  const n = values.length;
  if (n === 0) return { n: 0, clusters: 0, total: 0, mean: 0, se: null };
  const sums = new Map<string, [number, number]>();
  let total = 0;
  for (const v of values) {
    total += v.x;
    const s = sums.get(v.cluster) ?? [0, 0];
    s[0] += v.x;
    s[1] += 1;
    sums.set(v.cluster, s);
  }
  const mean = total / n;
  const k = sums.size;
  if (k < 2) return { n, clusters: k, total, mean, se: null };
  let ss = 0;
  let s3 = 0;
  const moments: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  for (const [sum, count] of sums.values()) {
    const r = sum - mean * count;
    ss += r * r;
    s3 += r * r * r;
    moments[0] += count * count;
    moments[1] += r * count;
    moments[2] += r * r * count;
    moments[3] += r * count * count;
    moments[4] += count * count * count;
  }
  return {
    n,
    clusters: k,
    total,
    mean,
    se: Math.sqrt((k / (k - 1)) * ss) / n,
    skew: ss > 0 ? s3 / k / Math.pow(ss / k, 1.5) : null,
    ...(n !== k ? { moments } : {}),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// THE FLAG RULE (2026-11-28): a flag must mean a real Horse mistake
// ─────────────────────────────────────────────────────────────────────────────
//
// Until 2026-11-28 a row was flagged when its mean was beyond 1 SE at n >= 10. One row
// with no leak at all clears that bar about 16% of the time, and a report tests about 100
// rows with n >= 10 a day (about 257 spot classes, of which 10 to 30 reach n >= 10, plus
// the roll-ups and the range grade's roll-ups). So a day carried about 5 to 15 flags from
// chance alone and a reader could not tell a leak from luck.
//
// The rule now, declared here and nowhere else:
//
//   TESTED   a row with n >= FLAG_MIN_N and a standard error above 0. Its one-sided p-value is
//            Student's t on mean / SE with (hands - 1) degrees of freedom (the SE is
//            clustered by hand, so hands are the sample), after Hall's correction for
//            skewness, applied only where it makes the row LESS significant and never
//            taking more than SKEW_CORRECTION_MAX of the plain t. A call
//            loses a little most hands and wins a pot now and then; on 10 to 60 hands
//            an uncorrected t-test calls that shape a leak two to five times too often.
//   FLAGGED  (a) the row clears Benjamini-Hochberg at FLAG_FDR_Q across every row TESTED
//            in its family that day, and its mean is at least FLAG_MIN_EFFECT_BB; or
//            (b) REPEAT DAY: its p-value is at most FLAG_REPEAT_P and its mean at least
//            FLAG_MIN_EFFECT_BB in this report AND in one of the
//            FLAG_REPEAT_LOOKBACK_REPORTS reports before it, where that earlier window
//            ended at or before this one starts and no more than
//            FLAG_REPEAT_MAX_GAP_HOURS earlier.
//   ONE PERSON  a row that would flag, with more than ONE_PERSON_SHARE of it against one
//            person, must clear THE SAME BAR with that person excluded (the family's
//            Benjamini-Hochberg cutoff for (a); FLAG_REPEAT_P on both days for (b)).
//            Otherwise it shows "one person", not a flag.
//   WATCH    a row beyond the earlier bar (mean > WATCH_SE x SE at n >= FLAG_MIN_N) that
//            is not flagged and not "one person". Shown, never dropped, never a flag.
//
// Families (each is tested as one set): the spot classes of cash and tournaments
// together; their roll-up rows; the range grade's roll-up rows of the groups that passed
// validation; and the person-excluded view of each of those three.
//
// EXPECTED FALSE FLAGS when no row has a leak (every true mean 0): Benjamini-Hochberg
// rejects anything at all in a family on at most FLAG_FDR_Q = 5% of days, about 0.05
// false flags per family per day; the repeat rule adds FLAG_REPEAT_P squared = 0.000625
// per row and earlier report, about 0.04 per family per day at 30 such rows. That is
// under 0.1 per family per day, so about 0.2 a day (one every five days) over the three
// families a reader acts on, against about 5 per family per day under the earlier rule.
// Simulated at 257 classes a day of which 30 are tested (1,000 days each, false flags
// per family per day, earlier rule -> this rule): bell-shaped results 4.9 -> 0.07;
// heavy-tailed 5.9 -> 0.01; call-shaped winning one hand in three 5.4 -> 0.04; winning
// one hand in four 5.8 -> 0.14. HorseDailyDecisionGradeFlagRule.test.ts pins "under 0.1
// per family per day" for the first three shapes.
//
// WHAT THE RULE CAN MISS, by design: a small real leak. One day of 10 to 60 decisions
// cannot separate a 2 SE loss from luck across 30 rows, so such a row is "watch" on its
// first day and becomes a flag only when one of the next two reports repeats it. A leak
// that shows one day in three stays "watch". A real loss under FLAG_MIN_EFFECT_BB per decision
// stays "watch" however certain it is. Nothing above the earlier bar is ever hidden.
//
// WHAT CAN STILL FOOL IT: a row whose results are far more lopsided than a call (for
// example one hand in ten wins nine times what the others lose). A day with no such win
// in it looks like a certain loss and no statistic on that day's rows can know better.
// Simulated, a family of 30 such rows false-flags about 2 a day (7% of rows; the earlier
// rule: 7 a day). Reading the row's hands is the defence; the report's Limits say so.

/** Benjamini-Hochberg false-discovery rate across the rows tested in one family on one day. */
export const FLAG_FDR_Q = 0.05;
/**
 * A flagged row loses at least this many big blinds per decision. Half a big blind sits
 * above the range grade's own measured pricing error (validation gaps of -0.02 to +0.40 bb
 * on Nov 23 to 27), so a certain but smaller number is not called a leak.
 */
export const FLAG_MIN_EFFECT_BB = 0.5;
/** Repeat day: the one-sided p-value both reports must reach (2 SE on a large sample). */
export const FLAG_REPEAT_P = 0.025;
/** Repeat day: an earlier window must end at most this long before this one starts. */
export const FLAG_REPEAT_MAX_GAP_HOURS = 48;
/**
 * Repeat day: how many earlier reports are read. Two, so a day on which the row was thin,
 * or was one person's hands, does not break a loss that shows on the days either side.
 */
export const FLAG_REPEAT_LOOKBACK_REPORTS = 2;
/**
 * The skew correction of a row's p-value takes away at most this share of its plain t
 * (see oneSidedP). Simulated with no leak, a floor at half costs almost nothing (false
 * flags per family per day 0.02 -> 0.04 for call-shaped results) and a real call-shaped
 * leak is found about half again as often.
 */
export const SKEW_CORRECTION_MAX = 0.5;
/** The earlier flag bar, kept as the "watch" bar: mean beyond this many SE at n >= FLAG_MIN_N. */
export const WATCH_SE = 1;

/** The rule in one paragraph, printed in every report header. */
export const flagRuleText = (): string =>
  `A row is TESTED at n >= ${FLAG_MIN_N} (one-sided p-value: Student's t on mean / SE, hands - 1 degrees of freedom, corrected for skew only toward less significant). It is FLAGGED ("YES") only when (a) it clears a Benjamini-Hochberg false-discovery rate of ${Math.round(100 * FLAG_FDR_Q)}% across every row tested in its family that day and loses at least ${FLAG_MIN_EFFECT_BB} bb per decision, or (b) "repeat day": p <= ${FLAG_REPEAT_P} (about 2 SE) and at least ${FLAG_MIN_EFFECT_BB} bb per decision in this report and in one of the ${FLAG_REPEAT_LOOKBACK_REPORTS} reports before it (an earlier window that ended no more than ${FLAG_REPEAT_MAX_GAP_HOURS} h before this one starts). When over ${Math.round(100 * ONE_PERSON_SHARE)}% of a row is against one person it must clear the same bar without that person, otherwise it shows "one person". "watch" = beyond the earlier bar (mean > ${WATCH_SE} SE at n >= ${FLAG_MIN_N}) but not flagged: shown, not a finding. With no leak anywhere the rule expects under 0.1 false flags per family per day, about 0.2 a day across the three families a reader acts on (the earlier rule: about 5 per family per day). It can miss a small real leak for a day: that row is "watch" first and flags when one of the next two reports repeats it.`;

export type Tested = Pick<Stat, 'n' | 'clusters' | 'mean' | 'se' | 'skew'>;

function lnGamma(x: number): number {
  const c = [
    76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155,
    0.1208650973866179e-2, -0.5395239384953e-5,
  ];
  let y = x;
  let ser = 1.000000000190015;
  for (const cj of c) ser += cj / ++y;
  const t = x + 5.5;
  return -(t - (x + 0.5) * Math.log(t)) + Math.log((2.5066282746310005 * ser) / x);
}

/** Regularised incomplete beta function I_x(a, b) (continued fraction, Lentz). */
function betaI(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(
    lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  );
  const cf = (p: number, q: number, z: number): number => {
    const tiny = 1e-300;
    let c = 1;
    let d = 1 - ((p + q) * z) / (p + 1);
    d = 1 / (Math.abs(d) < tiny ? tiny : d);
    let h = d;
    for (let m = 1; m <= 300; m++) {
      const m2 = 2 * m;
      let aa = (m * (q - m) * z) / ((p + m2 - 1) * (p + m2));
      d = 1 + aa * d;
      d = 1 / (Math.abs(d) < tiny ? tiny : d);
      c = 1 + aa / c;
      if (Math.abs(c) < tiny) c = tiny;
      h *= d * c;
      aa = (-(p + m) * (p + q + m) * z) / ((p + m2) * (p + m2 + 1));
      d = 1 + aa * d;
      d = 1 / (Math.abs(d) < tiny ? tiny : d);
      c = 1 + aa / c;
      if (Math.abs(c) < tiny) c = tiny;
      const delta = d * c;
      h *= delta;
      if (Math.abs(delta - 1) < 1e-12) break;
    }
    return h;
  };
  return x < (a + 1) / (a + b + 2) ? (front * cf(a, b, x)) / a : 1 - (front * cf(b, a, 1 - x)) / b;
}

/**
 * A row is tested only with enough decisions and a spread to test against. A row whose
 * hands all lost the same amount (SE exactly 0) has no spread: a t-test would call it
 * certain on any sample, so it is not tested. It still shows as "watch".
 */
export const isTested = (s: Tested): boolean =>
  s.n >= FLAG_MIN_N && s.se !== null && s.se > 0 && s.clusters >= 2;

/**
 * One-sided p-value that the true mean loss is zero or less: Student's t on mean / SE
 * with (hands - 1) degrees of freedom. null when the row is not tested.
 *
 * Skewness correction (Hall 1992, the transformed t for a skewed sample): with
 * W = mean / (SE x sqrt(hands)) and g the skewness of the per-hand contributions, the
 * statistic is sqrt(hands) x (W + g W^2 / 3 + g^2 W^3 / 27 + g / (6 hands)). g is used
 * only when negative (a few big wins hidden behind many small losses), so the correction
 * can lower a row's significance and never raise it. It takes away at most
 * SKEW_CORRECTION_MAX of the plain t: the cubic flattens where mean / spread is large, and
 * a row that loses on nearly every hand must not be muted by it. A row stored without its
 * skewness (a report written before 2026-11-28) gets the plain t.
 */
export function oneSidedP(s: Tested): number | null {
  if (!isTested(s)) return null;
  const sd = s.se as number;
  const k = s.clusters;
  const g = Math.min(0, s.skew ?? 0);
  const w = s.mean / sd / Math.sqrt(k);
  const plain = Math.sqrt(k) * w;
  const hall = Math.sqrt(k) * (w + (g * w * w) / 3 + (g * g * w * w * w) / 27 + g / (6 * k));
  // never above the plain t (the cubic turns up again for an extreme skew), never under its floor
  const t = plain > 0 ? Math.min(plain, Math.max(hall, (1 - SKEW_CORRECTION_MAX) * plain)) : plain;
  const df = k - 1;
  const tail = 0.5 * betaI(df / 2, 0.5, df / (df + t * t));
  return t > 0 ? tail : 1 - tail;
}

/** The earlier flag test (mean beyond 1 SE at n >= 10): now the "watch" bar. */
export const aboveWatchBar = (s: Tested): boolean =>
  s.n >= FLAG_MIN_N && s.se !== null && s.mean - WATCH_SE * s.se > 0;

/**
 * Benjamini-Hochberg at rate q across these tests: the bar k x q / m, where m is the
 * number of tests and k the largest rank whose sorted p-value is at or below rank x q / m.
 * Every p at or below the bar is rejected. -1 when nothing is rejected.
 */
export function fdrCutoff(ps: readonly number[], q: number = FLAG_FDR_Q): number {
  const sorted = [...ps].sort((a, b) => a - b);
  let k = 0;
  sorted.forEach((p, i) => {
    if (p <= ((i + 1) * q) / sorted.length) k = i + 1;
  });
  return k === 0 ? -1 : (k * q) / sorted.length;
}

const clears = (s: Tested, pBar: number): boolean => {
  const p = oneSidedP(s);
  return p !== null && p <= pBar && s.mean >= FLAG_MIN_EFFECT_BB;
};

export interface ClassRow extends Stat {
  key: string;
  /** FLAGGED under the rule above (either way in); `flaggedBy` says which */
  flagged: boolean;
  /** share of this class's graded decisions that are against its own most frequent person */
  topPersonShare: number;
  /**
   * The row would flag, but more than ONE_PERSON_SHARE of it is against one person and
   * without that person it does not clear the same bar: reported as "one person", not
   * flagged (2026-11-27; absent in reports written before).
   */
  onePerson?: boolean;
  /** one-sided p-value of a tested row (2026-11-28; absent in reports written before) */
  p?: number | null;
  /** how a flagged row flagged: the family's false-discovery bar, the repeat day, or both */
  flaggedBy?: 'fdr' | 'repeat' | 'fdr+repeat';
  /** beyond the earlier bar (mean > 1 SE, n >= 10), not flagged and not "one person" */
  watch?: boolean;
  /** the same row with its own most frequent person excluded; kept only when that person is over ONE_PERSON_SHARE of it */
  withoutTopPerson?: Tested | null;
  /**
   * The same row with each person it is against excluded in turn, by table alias
   * (2026-11-29; absent in reports written before, and in the person-excluded tables).
   * Not read by the daily rule. The pooled section (HorseDailyDecisionGradePooled.ts)
   * reads it to know a row's most frequent person over several days and the row without
   * that person. A person's decisions in the row = n - without[alias].n.
   */
  without?: Record<string, Excluded>;
}

/**
 * Above this share of a class against its own most frequent person, the class is a read on
 * that person, not on the Horses: it flags only if it still flags without that person.
 * (2026-11-27: PLO5 "preflop facing open call" flagged four days running at 92% WooWoo; a
 * 7-day measurement found no leak, +0.98 +/- 1.28 bb per call.)
 */
export const ONE_PERSON_SHARE = 0.8;

/**
 * One table of a family, with the same table of each earlier report that may confirm a
 * repeat day (one entry per report; null where that report cannot confirm this table).
 */
export interface FlagTable {
  rows: ClassRow[];
  previous?: ReadonlyArray<readonly ClassRow[] | null | undefined> | null;
}

export interface FlagFamily {
  name: string;
  /** rows with n >= FLAG_MIN_N and a standard error above 0: the tests Benjamini-Hochberg is run across */
  tested: number;
  /** the family's false-discovery bar (every tested p at or below it is rejected); null = it rejects nothing */
  cutoffP: number | null;
  flagged: number;
  /** flagged rows that came in by the repeat day only */
  repeat: number;
  onePerson: number;
  watch: number;
}

/**
 * Decide every row of one family (the rule above). Sets p, flagged, flaggedBy, onePerson
 * and watch on the rows IN PLACE and returns the family's counts.
 */
export function applyFlagRule(name: string, tables: readonly FlagTable[]): FlagFamily {
  const ps: number[] = [];
  for (const t of tables)
    for (const r of t.rows) {
      r.p = oneSidedP(r);
      if (r.p !== null) ps.push(r.p);
    }
  const cut = fdrCutoff(ps);
  const out: FlagFamily = {
    name,
    tested: ps.length,
    cutoffP: cut < 0 ? null : cut,
    flagged: 0,
    repeat: 0,
    onePerson: 0,
    watch: 0,
  };
  // an earlier row confirms a repeat when it cleared the repeat bar itself, and (for the
  // flag) held without its own dominant person too
  const cleared = (prev: ClassRow | undefined): boolean => !!prev && clears(prev, FLAG_REPEAT_P);
  const held = (prev: ClassRow | undefined): boolean =>
    cleared(prev) &&
    (prev!.topPersonShare > ONE_PERSON_SHARE
      ? !!prev!.withoutTopPerson && clears(prev!.withoutTopPerson, FLAG_REPEAT_P)
      : true);
  for (const t of tables) {
    const befores = (t.previous ?? [])
      .filter((rows): rows is readonly ClassRow[] => !!rows)
      .map((rows) => new Map(rows.map((r) => [r.key, r])));
    for (const r of t.rows) {
      const dominated = r.topPersonShare > ONE_PERSON_SHARE;
      const without = r.withoutTopPerson ?? null;
      const fdr = clears(r, cut);
      const today = clears(r, FLAG_REPEAT_P);
      const repeat = today && befores.some((m) => cleared(m.get(r.key)));
      const prevHolds = today && befores.some((m) => held(m.get(r.key)));
      const fdrOk = fdr && (!dominated || (!!without && clears(without, cut)));
      const repeatOk =
        repeat && prevHolds && (!dominated || (!!without && clears(without, FLAG_REPEAT_P)));
      r.flagged = fdrOk || repeatOk;
      if (fdrOk && repeatOk) r.flaggedBy = 'fdr+repeat';
      else if (fdrOk) r.flaggedBy = 'fdr';
      else if (repeatOk) r.flaggedBy = 'repeat';
      else delete r.flaggedBy;
      r.onePerson = !r.flagged && (fdr || repeat) && dominated;
      r.watch = !r.flagged && !r.onePerson && aboveWatchBar(r);
      if (r.flagged) out.flagged += 1;
      if (r.flaggedBy === 'repeat') out.repeat += 1;
      if (r.onePerson) out.onePerson += 1;
      if (r.watch) out.watch += 1;
    }
  }
  return out;
}

/** Rows of a range group that did not pass validation carry no flag, no watch and no p-value. */
function clearFlags(rows: readonly ClassRow[]): void {
  for (const r of rows) {
    r.flagged = false;
    r.onePerson = false;
    r.watch = false;
    r.p = null;
    delete r.flaggedBy;
  }
}

/** A bet graded against checking and one graded against giving up are never one class. */
export const actionLabel = (d: GradedDecision): string =>
  d.action !== 'bet'
    ? d.action
    : d.basis === 'bet_vs_check_river_exact' || d.basis === 'bet_vs_check_showdown'
      ? 'bet vs check'
      : 'bet vs give up';

export const classKey = (d: GradedDecision): string =>
  `${d.game} ${d.pool} | ${d.street} | ${d.situation} | ${actionLabel(d)} | ${d.cls}`;

/** The coarse view for thin samples: game pool, street and action only. */
export const rollupKey = (d: GradedDecision): string =>
  `${d.game} ${d.pool} | ${d.street} | ${actionLabel(d)}`;

/**
 * Graded decisions by spot class, largest total loss first. The flag marks are the rule
 * applied to this table alone (see applyFlagRule).
 */
export function classTable(
  decisions: readonly GradedDecision[],
  keyOf: (d: GradedDecision) => string = classKey,
  /** also keep each row with every person excluded in turn (`without`), for the pooled section */
  people = false
): ClassRow[] {
  const groups = new Map<string, GradedDecision[]>();
  for (const d of decisions) {
    if (d.lossBb === null) continue;
    const k = keyOf(d);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(d);
  }
  const rows: ClassRow[] = [];
  for (const [key, ds] of groups) {
    const stat = clusteredStat(ds.map((d) => ({ cluster: d.hand, x: d.lossBb as number })));
    const counts = new Map<string, number>();
    for (const d of ds) for (const p of d.persons) counts.set(p, (counts.get(p) ?? 0) + 1);
    let top: string | null = null;
    for (const [p, c] of counts) if (top === null || c > counts.get(top)!) top = p;
    const topPersonShare = top === null ? 0 : counts.get(top)! / ds.length;
    const row: ClassRow = { key, ...stat, flagged: false, topPersonShare };
    // the same class with its own most frequent person excluded must clear the same bar
    if (topPersonShare > ONE_PERSON_SHARE) {
      const w = clusteredStat(
        ds
          .filter((d) => !d.persons.includes(top!))
          .map((d) => ({ cluster: d.hand, x: d.lossBb as number }))
      );
      row.withoutTopPerson = {
        n: w.n,
        clusters: w.clusters,
        mean: w.mean,
        se: w.se,
        skew: w.skew,
      };
    }
    if (people) {
      row.without = {};
      for (const alias of [...counts.keys()].sort()) {
        const w = clusteredStat(
          ds
            .filter((d) => !d.persons.includes(alias))
            .map((d) => ({ cluster: d.hand, x: d.lossBb as number }))
        );
        row.without[alias] = {
          n: w.n,
          clusters: w.clusters,
          mean: w.mean,
          se: w.se,
          skew: w.skew,
          ...(w.moments ? { moments: w.moments } : {}),
        };
      }
    }
    rows.push(row);
  }
  rows.sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
  // On its own a table is its own family with no previous report; buildReport decides
  // again across the day's real families and against the previous report.
  applyFlagRule('table', [{ rows }]);
  return rows;
}

/** The alias met most often across graded decisions, and its share of them. */
export function mostFrequentPerson(
  decisions: readonly GradedDecision[]
): { alias: string; n: number; share: number } | null {
  const counts = new Map<string, number>();
  let graded = 0;
  for (const d of decisions) {
    if (d.lossBb === null) continue;
    graded += 1;
    for (const p of new Set(d.persons)) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  let best: [string, number] | null = null;
  for (const e of counts)
    if (!best || e[1] > best[1] || (e[1] === best[1] && e[0] < best[0])) best = e;
  return best ? { alias: best[0], n: best[1], share: best[1] / graded } : null;
}

/**
 * Graded decisions per person (table alias), counted as mostFrequentPerson counts them.
 * Stored with each section from 2026-11-29 so the pooled section knows the most frequent
 * person of several days exactly.
 */
export function personCounts(decisions: readonly GradedDecision[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const d of decisions) {
    if (d.lossBb === null) continue;
    for (const p of new Set(d.persons)) counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort((a, b) => a[0].localeCompare(b[0])));
}

/** One side (people or Horses) of a results row: the house take it bore and its result before it. */
export interface HouseTakeSide<S extends Stat = Stat> {
  /** bb of rake borne */
  rakeBb: number;
  /** bb of jackpot drop borne */
  jackpotBb: number;
  /**
   * the side's nets with the take it bore added back, over the same hand-seats and
   * clustered by hand exactly as the after-take column is (so it pools the same way)
   */
  before: S;
}

/**
 * THE HOUSE TAKE of a results row (2026-11-29; absent in reports written before, and when
 * the read did not select rake and jackpot drop).
 *
 * WHY. A seat's stored net (ca_hand_facts.net_bb, services/supabase/handFacts.ts) is chips
 * awarded minus chips put in, and the pot is awarded after BOTH the rake and the Bad Beat
 * Jackpot drop came out of it. So the results table is after the whole house take, and
 * the whole take lands on whoever wins the pot. Measured over Nov 22 to Nov 29, 2026 at
 * Hold'em cash tables (1,729 hands): the table read Horses -20.3 ± 8.7 bb/100, which looks
 * like a leak; before the house take it is -2.6 ± 8.8 (take borne by Horses 17.7 bb/100 =
 * rake 14.3 + jackpot drop 3.3). Nets + rake + jackpot drop summed to zero in 1,729 of
 * 1,729 hands, which is the self-check kept here per row.
 *
 * ATTRIBUTION: winner pays, as the net is built. A hand's take is put on the seats that
 * were awarded chips, in proportion to chips awarded (net + chips put in; chips put in are
 * already net of an uncalled bet). With one winner that is the whole take; in a split or
 * side pot each winner carries a share. It is NOT split by who put chips in.
 */
export interface HouseTake<S extends Stat = Stat> {
  /** hands of the row in which every seat's net plus rake plus jackpot drop sums to zero */
  balanced: number;
  /** bb by which the other hands (hands - balanced) miss, absolute, summed */
  missedBb: number;
  /** hands of the row with a rake or a jackpot drop */
  handsWithTake: number;
  persons: HouseTakeSide<S>;
  horses: HouseTakeSide<S>;
}

/** One person of a results row, by table alias. */
export interface VersusPerson<S extends Stat = Stat> {
  /** that person's own before-take nets, one per hand dealt in */
  own: S;
  /** the people's side of the row with every hand that person was dealt into left out */
  without: S;
  /** the same over the pots a person entered */
  withoutEntered?: S;
}

/**
 * HORSES AGAINST PEOPLE (2026-11-29; absent in reports written before, and when rake and
 * jackpot drop were not read).
 *
 * WHY. Before the house take every hand sums to zero across its seats, so the chips the
 * people's side won are exactly the chips the Horses' side lost. A Horse bb/100 averaged
 * over every Horse hand-seat is something else: most Horses dealt into a hand with a
 * person are not in the pot against that person, and pots between Horses only move chips
 * from Horse to Horse and cancel. That average is diluted by them (owner, Nov 29: "this
 * needs to be compared against human players, not Horses"). So the transfer between the
 * two SIDES is reported from the people's side: + = people won from the Horses.
 *
 * The side total and its per-person-hand-seat statistic are HouseTake.persons.before.
 * Kept here: the same per hand, the same over the pots a person entered (a person put
 * chips in voluntarily or saw the flop), and each person's own row with the side
 * re-computed without that person, so a several-day report can leave out the most
 * frequent person of the pooled days exactly.
 */
export interface Versus<S extends Stat = Stat> {
  /** the people's side before-take net of each hand (one value per hand) */
  perHand: S;
  /** over the hands in which a person entered the pot; absent when vpip / saw_flop were not read */
  entered?: {
    /** per person hand-seat, clustered by hand */
    seats: S;
    /** per hand */
    perHand: S;
  };
  people: Record<string, VersusPerson<S>>;
}

export interface GameRow {
  game: string;
  pool: Pool;
  hands: number;
  persons: Stat;
  horses: Stat;
  take?: HouseTake;
  versus?: Versus;
}

/** Stored nets are rounded to the cent, so a hand balances within a cent (measured: all 1,729). */
export const HOUSE_TAKE_TOLERANCE_CHIPS = 0.011;

/**
 * One hand's house take and who bore it. `share[i]` is the part of the take borne by
 * facts[i] (0 to 1, summing to 1 when anybody was awarded chips). `balanced` is the
 * self-check: every seat has a net, and nets + rake + jackpot drop = 0 within the rounding
 * of the stored nets, and a take has somebody to land on. `missBb` is how far an
 * unbalanced hand is off, in big blinds.
 */
export function handHouseTake(hand: Pick<RawHand, 'bb' | 'facts' | 'rake' | 'bbj'>): {
  rake: number;
  jackpot: number;
  share: number[];
  balanced: boolean;
  missBb: number;
} {
  const facts = hand.facts ?? [];
  const bb = num(hand.bb);
  const rake = num(hand.rake);
  const jackpot = num(hand.bbj);
  const take = rake + jackpot;
  let sum = 0;
  let known = facts.length > 0 && bb > 0;
  let tolerance = HOUSE_TAKE_TOLERANCE_CHIPS;
  const awarded = facts.map((f) => {
    if (f.net == null && f.net_bb == null) {
      known = false;
      return 0;
    }
    // a net kept only in big blinds is rounded to 0.01 bb
    if (f.net == null) tolerance += 0.005 * bb;
    const net = f.net != null ? num(f.net) : num(f.net_bb) * bb;
    sum += net;
    return Math.max(0, net + num(f.invested));
  });
  const all = awarded.reduce((a, b) => a + b, 0);
  const miss = Math.abs(sum + take);
  const unplaced = take > EPS && all <= EPS ? take : 0;
  const balanced = known && miss <= tolerance && unplaced === 0;
  return {
    rake,
    jackpot,
    share: awarded.map((a) => (all > EPS ? a / all : 0)),
    balanced,
    missBb: balanced || bb <= 0 ? 0 : Math.max(miss, unplaced) / bb,
  };
}

/** bb/100 of people and of Horses in the hands with a person, per game and pool (bomb pots left out). */
export function gameTable(hands: readonly RawHand[]): GameRow[] {
  const groups = new Map<
    string,
    {
      game: string;
      pool: Pool;
      hands: number;
      p: Array<{ cluster: string; x: number }>;
      h: Array<{ cluster: string; x: number }>;
      /** false once a hand came without rake and jackpot drop (the read did not select them) */
      read: boolean;
      balanced: number;
      missedBb: number;
      handsWithTake: number;
      take: Record<'p' | 'h', TakeSums>;
      /** per hand: the people dealt in, each with the before-take net, and whether a person entered the pot */
      versus: Array<{ id: string; entered: boolean; people: Array<{ alias: string; x: number }> }>;
      /** false once a person came without vpip / saw_flop */
      enteredRead: boolean;
    }
  >();
  type TakeSums = {
    rakeBb: number;
    jackpotBb: number;
    before: Array<{ cluster: string; x: number }>;
  };
  const side = (): TakeSums => ({ rakeBb: 0, jackpotBb: 0, before: [] });
  for (const hand of hands) {
    if (hand.bomb || !hand.facts?.some((f) => !f.horse)) continue;
    const pool = poolOf(hand);
    const key = `${hand.g}|${pool}`;
    const g =
      groups.get(key) ??
      groups
        .set(key, {
          game: hand.g,
          pool,
          hands: 0,
          p: [],
          h: [],
          read: true,
          balanced: 0,
          missedBb: 0,
          handsWithTake: 0,
          take: { p: side(), h: side() },
          versus: [],
          enteredRead: true,
        })
        .get(key)!;
    g.hands += 1;
    const t = hand.rake === undefined && hand.bbj === undefined ? null : handHouseTake(hand);
    if (!t) g.read = false;
    else {
      if (t.balanced) g.balanced += 1;
      g.missedBb += t.missBb;
      if (t.rake + t.jackpot > EPS) g.handsWithTake += 1;
    }
    const perBb = num(hand.bb) > 0 ? 1 / num(hand.bb) : 0;
    const versus: (typeof g.versus)[number] = { id: hand.id, entered: false, people: [] };
    if (t) g.versus.push(versus);
    for (const [i, f] of hand.facts.entries()) {
      if (!f.horse) {
        if (f.vpip === undefined && f.flop === undefined) g.enteredRead = false;
        else if (f.vpip || f.flop) versus.entered = true;
      }
      const x =
        f.net_bb != null
          ? num(f.net_bb)
          : f.net != null && num(hand.bb) > 0
            ? num(f.net) / num(hand.bb)
            : null;
      if (x === null) continue;
      (f.horse ? g.h : g.p).push({ cluster: hand.id, x });
      if (!t) continue;
      const s = g.take[f.horse ? 'h' : 'p'];
      const rakeBb = t.share[i] * t.rake * perBb;
      const jackpotBb = t.share[i] * t.jackpot * perBb;
      s.rakeBb += rakeBb;
      s.jackpotBb += jackpotBb;
      s.before.push({ cluster: hand.id, x: x + rakeBb + jackpotBb });
      if (!f.horse) versus.people.push({ alias: f.alias ?? 'no alias', x: x + rakeBb + jackpotBb });
    }
  }
  const versusOf = (g: {
    versus: Array<{ id: string; entered: boolean; people: Array<{ alias: string; x: number }> }>;
    enteredRead: boolean;
  }): Versus => {
    const seats = (hs: typeof g.versus) =>
      clusteredStat(hs.flatMap((h) => h.people.map((q) => ({ cluster: h.id, x: q.x }))));
    const perHand = (hs: typeof g.versus) =>
      clusteredStat(
        hs
          .filter((h) => h.people.length > 0)
          .map((h) => ({ cluster: h.id, x: h.people.reduce((a, q) => a + q.x, 0) }))
      );
    const entered = g.versus.filter((h) => h.entered);
    const people: Versus['people'] = {};
    const aliases = [...new Set(g.versus.flatMap((h) => h.people.map((q) => q.alias)))].sort();
    for (const alias of aliases) {
      const away = (h: (typeof g.versus)[number]) => !h.people.some((q) => q.alias === alias);
      people[alias] = {
        own: clusteredStat(
          g.versus.flatMap((h) =>
            h.people.filter((q) => q.alias === alias).map((q) => ({ cluster: h.id, x: q.x }))
          )
        ),
        without: seats(g.versus.filter(away)),
        ...(g.enteredRead ? { withoutEntered: seats(entered.filter(away)) } : {}),
      };
    }
    return {
      perHand: perHand(g.versus),
      ...(g.enteredRead ? { entered: { seats: seats(entered), perHand: perHand(entered) } } : {}),
      people,
    };
  };
  const sideOf = (s: TakeSums) => ({
    rakeBb: s.rakeBb,
    jackpotBb: s.jackpotBb,
    before: clusteredStat(s.before),
  });
  return [...groups.values()]
    .map((g) => ({
      game: g.game,
      pool: g.pool,
      hands: g.hands,
      persons: clusteredStat(g.p),
      horses: clusteredStat(g.h),
      ...(g.read
        ? {
            take: {
              balanced: g.balanced,
              missedBb: g.missedBb,
              handsWithTake: g.handsWithTake,
              persons: sideOf(g.take.p),
              horses: sideOf(g.take.h),
            },
            versus: versusOf(g),
          }
        : {}),
    }))
    .sort((a, b) => a.pool.localeCompare(b.pool) || a.game.localeCompare(b.game));
}

// ─────────────────────────────────────────────────────────────────────────────
// The option set at the time
// ─────────────────────────────────────────────────────────────────────────────

export interface SwitchRow {
  option: string;
  state: string;
  updated_at: string;
}
export interface SwitchAudit {
  option: string;
  old_state: string | null;
  new_state: string | null;
  changed_at: string;
}
export interface OptionSet {
  /** state at the window's end */
  atEnd: Record<string, string>;
  /** state at the window's start, for options that changed inside it */
  atStartWhereDifferent: Record<string, string>;
  changes: SwitchAudit[];
  /** changes after the window's end, undone to reach `atEnd` */
  laterChanges: number;
}

/** The rows as read now, rolled back through the audit to the window. */
export function optionSetAt(
  rows: readonly SwitchRow[],
  audit: readonly SwitchAudit[],
  startMs: number,
  endMs: number
): OptionSet {
  const state = new Map<string, string>(rows.map((r) => [r.option, r.state]));
  const ordered = [...audit].sort((a, b) => Date.parse(b.changed_at) - Date.parse(a.changed_at));
  const undo = (a: SwitchAudit) => {
    if (a.old_state == null) state.set(a.option, 'absent');
    else state.set(a.option, a.old_state);
  };
  let later = 0;
  let i = 0;
  for (; i < ordered.length && Date.parse(ordered[i].changed_at) >= endMs; i++) {
    undo(ordered[i]);
    later += 1;
  }
  const atEnd = Object.fromEntries([...state].sort((a, b) => a[0].localeCompare(b[0])));
  const changes: SwitchAudit[] = [];
  for (; i < ordered.length && Date.parse(ordered[i].changed_at) >= startMs; i++) {
    undo(ordered[i]);
    changes.push(ordered[i]);
  }
  const atStartWhereDifferent: Record<string, string> = {};
  for (const [option, s] of state) if (atEnd[option] !== s) atStartWhereDifferent[option] = s;
  return { atEnd, atStartWhereDifferent, changes: changes.reverse(), laterChanges: later };
}

// ─────────────────────────────────────────────────────────────────────────────
// Report
// ─────────────────────────────────────────────────────────────────────────────

export interface Section {
  name: 'cash' | 'tournament';
  decisions: number;
  graded: number;
  ungraded: Record<string, number>;
  byBasis: Record<string, number>;
  headsUpFoldsUngraded: number;
  /** folds and calls graded heads-up against an all-in person on that person's stored (chips-in) cards */
  gradedOnChipsInCards: number;
  classes: ClassRow[];
  topPerson: { alias: string; n: number; share: number } | null;
  classesExcludingTopPerson: ClassRow[];
  rollup: ClassRow[];
  rollupExcludingTopPerson: ClassRow[];
  /** graded decisions per person (2026-11-29; absent in reports written before) */
  people?: Record<string, number>;
}

export interface Report {
  schema: typeof REPORT_SCHEMA;
  command: string;
  start: string;
  end: string;
  hands: number;
  handsByBuild: Record<string, number>;
  bombPotsLeftOut: number;
  handsWithoutAllHorseCards: number;
  /** hands with a person dealt in, per variant left out of grading (PLO8 and the rest); null = not read */
  excludedVariants: Record<string, number> | null;
  sections: Section[];
  games: GameRow[];
  options: OptionSet | null;
  /** the public-information range grade (only when asked for; absent = not run) */
  range?: RangeSection | null;
  /** the flag rule this report was decided under and what it tested (2026-11-28; absent before) */
  flagRule?: FlagRuleNote;
  /**
   * "Last 7 days pooled" as printed in this report (2026-11-29; absent before): the pooled
   * families and their tested and marked rows. A later report never reads it; it pools from
   * the one-day rows of each saved report.
   */
  pooled?: PooledSaved;
}

export interface FlagRuleNote {
  fdrQ: number;
  minN: number;
  minEffectBb: number;
  repeatP: number;
  repeatMaxGapHours: number;
  repeatLookbackReports: number;
  onePersonShare: number;
  watchSe: number;
  /** which report's rows could confirm a repeat day, or why none could */
  repeatAgainst: string;
  /** true when a previous report was read and it was decided under this rule too */
  previousUnderThisRule: boolean | null;
  families: FlagFamily[];
}

/**
 * The previous report may confirm a repeat day only when its window is a different,
 * recent stretch of play: it ended at or before this window starts (no shared hand) and
 * no more than FLAG_REPEAT_MAX_GAP_HOURS earlier.
 */
export function repeatBasis(
  previous: Report | null | undefined,
  startMs: number
): { report: Report | null; note: string } {
  if (!previous)
    return {
      report: null,
      note: 'no earlier report was read, so no row can flag as a repeat day',
    };
  const prevEnd = Date.parse(previous.end);
  const window = `${chicagoStamp(Date.parse(previous.start))} to ${chicagoStamp(prevEnd)}`;
  if (!(prevEnd <= startMs + 1000))
    return {
      report: null,
      note: `the earlier report for ${window} overlaps this window, so it confirms no repeat day`,
    };
  if (startMs - prevEnd > FLAG_REPEAT_MAX_GAP_HOURS * 3_600_000)
    return {
      report: null,
      note: `the earlier report for ${window} ended more than ${FLAG_REPEAT_MAX_GAP_HOURS} h before this window, so it confirms no repeat day`,
    };
  return { report: previous, note: `the report for ${window}` };
}

/**
 * Decide every table of the report across the day's families and against the earlier
 * reports (the rule at the top of the statistics section). Sets the marks in place.
 * `previous` is the report before this one, or the reports before it newest first; the
 * newest FLAG_REPEAT_LOOKBACK_REPORTS are read.
 */
export function decideFlags(
  sections: Section[],
  range: RangeSection | null,
  previous: Report | readonly Report[] | null | undefined,
  startMs: number
): FlagRuleNote {
  const given = (!previous ? [] : Array.isArray(previous) ? previous : [previous as Report]).slice(
    0,
    FLAG_REPEAT_LOOKBACK_REPORTS
  );
  const bases = given.map((p) => repeatBasis(p, startMs));
  const prevs = bases.map((b) => b.report).filter((r): r is Report => !!r);
  const before = (p: Report, name: string) => p.sections.find((s) => s.name === name) ?? null;
  // a person-excluded table confirms a repeat only when the same person was excluded
  const sameTop = (p: Report, s: Section) => {
    const b = before(p, s.name);
    return b && b.topPerson && s.topPerson && b.topPerson.alias === s.topPerson.alias ? b : null;
  };
  const families: FlagFamily[] = [
    applyFlagRule(
      'spot classes',
      sections.map((s) => ({
        rows: s.classes,
        previous: prevs.map((p) => before(p, s.name)?.classes),
      }))
    ),
    applyFlagRule(
      'roll-up rows',
      sections.map((s) => ({
        rows: s.rollup,
        previous: prevs.map((p) => before(p, s.name)?.rollup),
      }))
    ),
    applyFlagRule(
      'spot classes, most frequent person excluded',
      sections.map((s) => ({
        rows: s.classesExcludingTopPerson,
        previous: prevs.map((p) => sameTop(p, s)?.classesExcludingTopPerson),
      }))
    ),
    applyFlagRule(
      'roll-up rows, most frequent person excluded',
      sections.map((s) => ({
        rows: s.rollupExcludingTopPerson,
        previous: prevs.map((p) => sameTop(p, s)?.rollupExcludingTopPerson),
      }))
    ),
  ];
  if (range) {
    const passed = (r: RangeSection | null | undefined, g: string) =>
      rangeGroupGraded(r?.validation.find((v) => v.group.startsWith(g)));
    const excluded = (r: ClassRow) => r.key.includes('excluded');
    const group = (r: ClassRow) => (r.key.startsWith('ALL G2') ? 'G2' : 'G1');
    // an earlier report's range rows confirm a repeat only for a group that passed there
    const earlier = prevs.map((p) => {
      const all = p.range ?? null;
      const same =
        all && all.topPerson && range.topPerson && all.topPerson.alias === range.topPerson.alias
          ? all
          : null;
      return { all, same };
    });
    const tables: FlagTable[] = [];
    const tablesExcluded: FlagTable[] = [];
    for (const g of ['G1', 'G2'] as const) {
      const rollup = g === 'G1' ? range.rollupG1 : range.rollupG2;
      const rollupEx =
        g === 'G1' ? range.rollupG1ExcludingTopPerson : range.rollupG2ExcludingTopPerson;
      const overall = range.overall.filter((r) => group(r) === g);
      // a group that did not pass validation is NOT GRADED: none of its rows is tested
      if (!passed(range, g)) {
        clearFlags([...rollup, ...rollupEx, ...overall]);
        continue;
      }
      const from = (
        r: RangeSection | null,
        pick: (x: RangeSection) => readonly ClassRow[]
      ): readonly ClassRow[] | null => (r && passed(r, g) ? pick(r) : null);
      tables.push(
        {
          rows: rollup,
          previous: earlier.map((e) => from(e.all, (x) => (g === 'G1' ? x.rollupG1 : x.rollupG2))),
        },
        {
          rows: overall.filter((r) => !excluded(r)),
          previous: earlier.map((e) => from(e.all, (x) => x.overall.filter((y) => group(y) === g))),
        }
      );
      tablesExcluded.push(
        {
          rows: rollupEx,
          previous: earlier.map((e) =>
            from(e.same, (x) =>
              g === 'G1' ? x.rollupG1ExcludingTopPerson : x.rollupG2ExcludingTopPerson
            )
          ),
        },
        {
          rows: overall.filter(excluded),
          previous: earlier.map((e) =>
            from(e.same, (x) => x.overall.filter((y) => group(y) === g))
          ),
        }
      );
    }
    families.push(
      applyFlagRule('range grade roll-up rows (groups that passed validation)', tables),
      applyFlagRule('range grade roll-up rows, most frequent person excluded', tablesExcluded)
    );
  }
  return {
    fdrQ: FLAG_FDR_Q,
    minN: FLAG_MIN_N,
    minEffectBb: FLAG_MIN_EFFECT_BB,
    repeatP: FLAG_REPEAT_P,
    repeatMaxGapHours: FLAG_REPEAT_MAX_GAP_HOURS,
    repeatLookbackReports: FLAG_REPEAT_LOOKBACK_REPORTS,
    onePersonShare: ONE_PERSON_SHARE,
    watchSe: WATCH_SE,
    repeatAgainst: bases.length
      ? bases.map((b) => b.note).join('; ')
      : repeatBasis(null, startMs).note,
    previousUnderThisRule: given.length ? given[0].flagRule !== undefined : null,
    families,
  };
}

function section(name: Section['name'], decisions: GradedDecision[]): Section {
  const graded = decisions.filter((d) => d.lossBb !== null);
  const ungraded: Record<string, number> = {};
  const byBasis: Record<string, number> = {};
  for (const d of decisions) {
    if (d.ungraded) ungraded[d.ungraded] = (ungraded[d.ungraded] ?? 0) + 1;
    if (d.basis) byBasis[d.basis] = (byBasis[d.basis] ?? 0) + 1;
  }
  const top = mostFrequentPerson(decisions);
  return {
    name,
    decisions: decisions.length,
    graded: graded.length,
    ungraded,
    byBasis,
    headsUpFoldsUngraded: decisions.filter(
      (d) => d.action === 'fold' && d.headsUp && d.ungraded === 'person_cards_not_shown'
    ).length,
    gradedOnChipsInCards: decisions.filter(
      (d) => d.lossBb !== null && d.personCards === 'chips_in_all_in'
    ).length,
    classes: classTable(decisions, classKey, true),
    topPerson: top,
    classesExcludingTopPerson: top
      ? classTable(decisions.filter((d) => !d.persons.includes(top.alias)))
      : [],
    rollup: classTable(decisions, rollupKey, true),
    rollupExcludingTopPerson: top
      ? classTable(
          decisions.filter((d) => !d.persons.includes(top.alias)),
          rollupKey
        )
      : [],
    people: personCounts(decisions),
  };
}

export function buildReport(input: {
  command: string;
  startMs: number;
  endMs: number;
  hands: readonly RawHand[];
  switchRows?: readonly SwitchRow[] | null;
  switchAudit?: readonly SwitchAudit[] | null;
  /** rows of renderExcludedSql: { g, n } */
  excluded?: ReadonlyArray<{ g: string; n: number }> | null;
  equity: EquityFn;
  /** also run the range grade (a separate section; the real-card sections are unchanged) */
  rangeGrade?: boolean;
  rangeDraws?: number;
  /**
   * the earlier reports (their stored rows), newest first, or the one before this: the
   * only thing a repeat-day flag is confirmed against
   */
  previous?: Report | readonly Report[] | null;
}): Report {
  const seen = new Set<string>();
  const hands = input.hands.filter((h) => {
    const t = Date.parse(h.created_at);
    if (seen.has(h.id) || !(t >= input.startMs && t < input.endMs)) return false;
    seen.add(h.id);
    return true;
  });
  const cash: GradedDecision[] = [];
  const tournament: GradedDecision[] = [];
  const builds: Record<string, number> = {};
  let bombs = 0;
  let missing = 0;
  const ranged: RangeGradedDecision[] = [];
  for (const h of hands) {
    const b = (h.build ?? 'not recorded').slice(0, 12);
    builds[b] = (builds[b] ?? 0) + 1;
    if (h.bomb) bombs += 1;
    const kept = new Set((h.horse_cards ?? []).map((c) => c.uid));
    if ((h.facts ?? []).some((f) => f.horse && !kept.has(f.uid))) missing += 1;
    const graded = gradeHand(h, input.equity);
    (h.tournament ? tournament : cash).push(...graded);
    if (input.rangeGrade) ranged.push(...rangeGradeHand(h, graded, input.rangeDraws));
  }
  const sections = [section('cash', cash), section('tournament', tournament)];
  const range = input.rangeGrade ? rangeSection(ranged) : null;
  const flagRule = decideFlags(sections, range, input.previous, input.startMs);
  return {
    schema: REPORT_SCHEMA,
    command: input.command,
    start: utcIso(input.startMs),
    end: utcIso(input.endMs),
    hands: hands.length,
    handsByBuild: builds,
    bombPotsLeftOut: bombs,
    handsWithoutAllHorseCards: missing,
    excludedVariants: input.excluded
      ? Object.fromEntries(
          input.excluded
            .filter((e) => !(VARIANTS as readonly string[]).includes(e.g))
            .map((e) => [e.g, num(e.n)] as [string, number])
            .sort((x, y) => x[0].localeCompare(y[0]))
        )
      : null,
    sections,
    games: gameTable(hands),
    options: input.switchRows
      ? optionSetAt(input.switchRows, input.switchAudit ?? [], input.startMs, input.endMs)
      : null,
    ...(range ? { range } : {}),
    flagRule,
  };
}

export interface Change {
  section: string;
  key: string;
  kind: 'newly flagged' | 'no longer flagged' | 'still flagged';
  before: { n: number; mean: number; se: number | null } | null;
  now: { n: number; mean: number; se: number | null } | null;
}

/** What moved between two reports: the flagged classes of either, side by side. */
export function compareReports(previous: Report, current: Report): Change[] {
  const out: Change[] = [];
  for (const cur of current.sections) {
    const prev = previous.sections.find((s) => s.name === cur.name);
    const before = new Map((prev?.classes ?? []).map((c) => [c.key, c]));
    const now = new Map(cur.classes.map((c) => [c.key, c]));
    const pick = (c: ClassRow | undefined) => (c ? { n: c.n, mean: c.mean, se: c.se } : null);
    for (const key of new Set([...before.keys(), ...now.keys()])) {
      const b = before.get(key);
      const n = now.get(key);
      if (!b?.flagged && !n?.flagged) continue;
      out.push({
        section: cur.name,
        key,
        kind:
          b?.flagged && n?.flagged
            ? 'still flagged'
            : n?.flagged
              ? 'newly flagged'
              : 'no longer flagged',
        before: pick(b),
        now: pick(n),
      });
    }
  }
  return out.sort(
    (a, b) =>
      a.section.localeCompare(b.section) ||
      a.kind.localeCompare(b.kind) ||
      a.key.localeCompare(b.key)
  );
}

const f1 = (x: number) => (x >= 0 ? '+' : '') + x.toFixed(1);
const f2 = (x: number) => (x >= 0 ? '+' : '') + x.toFixed(2);
const se = (x: number | null) => (x === null ? 'n/a' : x.toFixed(2));
const pct = (x: number) => `${Math.round(100 * x)}%`;

/** The mark of a row in the real-card tables. */
const mark = (r: ClassRow): string =>
  r.flagged
    ? r.flaggedBy === 'repeat'
      ? 'YES (repeat day)'
      : r.flaggedBy === 'fdr+repeat'
        ? 'YES (and repeat day)'
        : 'YES'
    : r.onePerson
      ? 'one person'
      : r.watch
        ? 'watch'
        : 'no';
const pv = (p: number | null | undefined): string =>
  p === null || p === undefined ? 'n/a' : p < 0.0001 ? '<0.0001' : p.toFixed(4);

/** Every flagged, one-person and watch row of a section: none is left to a top-15 cut. */
function markedRows(tables: ReadonlyArray<[string, readonly ClassRow[]]>): string[] {
  const out = [
    '| table | row | n | hands | mean bb | SE | p (one-sided) | top person share | mark |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  let any = false;
  for (const [name, rows] of tables)
    for (const r of [...rows]
      .filter((x) => x.flagged || x.onePerson || x.watch)
      .sort((x, y) => (x.p ?? 1) - (y.p ?? 1) || x.key.localeCompare(y.key))) {
      any = true;
      out.push(
        `| ${name} | ${r.key} | ${r.n} | ${r.clusters} | ${f2(r.mean)} | ${se(r.se)} | ${pv(r.p)} | ${pct(r.topPersonShare)} | ${mark(r)} |`
      );
    }
  if (!any) out.push('| - | no row is flagged, one person or watch | - | - | - | - | - | - | - |');
  return out;
}

const familyLine = (f: FlagFamily): string =>
  `${f.name}: ${f.tested} tested, ${f.cutoffP === null ? 'the false-discovery bar rejects none' : `false-discovery bar p <= ${pv(f.cutoffP)}`}, flagged ${f.flagged} (repeat day only: ${f.repeat}), one person ${f.onePerson}, watch ${f.watch}`;
const isRangeFamily = (f: FlagFamily): boolean => f.name.startsWith('range grade');

function classRows(rows: readonly ClassRow[], rollup = false): string[] {
  const head = rollup
    ? 'Game pool, street, action (every graded decision)'
    : 'Spot class (game pool, street, situation, action, Horse hand)';
  const out = [
    `| # | ${head} | n | hands | total bb | mean bb | SE | top person share | flagged |`,
    '|---|---|---|---|---|---|---|---|---|',
  ];
  const shown = rollup ? rows : rows.filter((r) => r.total > 0).slice(0, TOP_CLASSES);
  if (shown.length === 0)
    out.push(
      `| - | ${rollup ? 'no graded decision' : 'no class with a positive total loss'} | 0 | 0 | - | - | - | - | - |`
    );
  shown.forEach((r, i) =>
    out.push(
      `| ${i + 1} | ${r.key} | ${r.n} | ${r.clusters} | ${f1(r.total)} | ${f2(r.mean)} | ${se(r.se)} | ${pct(r.topPersonShare)} | ${mark(r)} |`
    )
  );
  return out;
}

const bb100 = (s: Stat) =>
  s.n === 0
    ? 'n 0'
    : `${f1(100 * s.mean)} ± ${s.se === null ? 'n/a' : (100 * s.se).toFixed(1)} (n ${s.n})`;

/** The mark a "before the house take" cell carries when a hand of its row failed the self-check. */
export const CHECK_FAILED = 'check failed';
export const TAKE_HEADERS = [
  'people: house take borne, bb/100 (rake + jackpot drop)',
  'Horses: house take borne, bb/100 (rake + jackpot drop)',
  'people BEFORE the house take, bb/100 ± SE',
  'Horses BEFORE the house take, bb/100 ± SE',
] as const;

/**
 * The four house-take cells of a results row: take borne by people and by Horses, then
 * each side before the take. `hands` is the hands the take covers. A tournament row with
 * no rake and no jackpot drop in any hand shows "n/a", never a zero nobody measured.
 */
export function takeCells(
  pool: Pool,
  hands: number,
  t: HouseTake | undefined
): [string, string, string, string] {
  if (!t) return ['not read', 'not read', 'not read', 'not read'];
  if (pool === 'tournament' && t.handsWithTake === 0) return ['n/a', 'n/a', 'n/a', 'n/a'];
  const failed = t.balanced < hands ? ` (${CHECK_FAILED})` : '';
  const borne = (s: HouseTakeSide) =>
    s.before.n === 0
      ? 'n 0'
      : `${((100 * (s.rakeBb + s.jackpotBb)) / s.before.n).toFixed(1)} (${((100 * s.rakeBb) / s.before.n).toFixed(1)} + ${((100 * s.jackpotBb) / s.before.n).toFixed(1)})`;
  const was = (s: HouseTakeSide) =>
    s.before.n === 0
      ? 'n 0'
      : `${f1(100 * s.before.mean)} ± ${s.before.se === null ? 'n/a' : (100 * s.before.se).toFixed(1)}${failed}`;
  return [borne(t.persons), borne(t.horses), was(t.persons), was(t.horses)];
}

/** A person gets a row of their own from this many hands in a results row. */
export const VERSUS_PERSON_MIN_HANDS = 30;

/** One row of "Horses against people", one-day or pooled. */
export interface VersusRow {
  game: string;
  pool: Pool;
  /** the hands the row's take and transfer cover */
  hands: number;
  /** what the hands column shows (the pooled table adds the days) */
  handsCell: string;
  /** people after the house take, over the same hands */
  after: Stat;
  take?: HouseTake;
  versus?: Versus;
}

const per100 = (s: Stat, n = true) =>
  s.n === 0
    ? 'n 0'
    : `${f1(100 * s.mean)} ± ${s.se === null ? 'n/a' : (100 * s.se).toFixed(1)}${n ? ` (n ${s.n})` : ''}`;

/** The person with the most hands in a row (ties: first by alias). */
export function versusTop(v: Versus): { alias: string; hands: number } | null {
  let best: { alias: string; hands: number } | null = null;
  for (const [alias, q] of Object.entries(v.people).sort((a, b) => a[0].localeCompare(b[0])))
    if (!best || q.own.n > best.hands) best = { alias, hands: q.own.n };
  return best;
}

/**
 * "Horses against people, before the house take": the side table, the same with the most
 * frequent person of each row left out, and the per-person rows. `missing` is what a row
 * shows when its report does not hold the numbers.
 */
export function versusLines(rows: readonly VersusRow[], missing: string): string[] {
  const L: string[] = [];
  const failed = (g: VersusRow) =>
    g.take && g.take.balanced < g.hands ? ` (${CHECK_FAILED})` : '';
  L.push(
    '| Game | Pool | hands | people won from (+) or lost to (-) the Horses, bb | per 100 person hand-seats ± SE (n) | per 100 hands ± SE | hands a person entered the pot | bb in those hands | those hands: per 100 person hand-seats ± SE (n) | those hands: per 100 hands ± SE | people AFTER the house take, per 100 person hand-seats ± SE (n) |',
    '|---|---|---|---|---|---|---|---|---|---|---|'
  );
  if (rows.length === 0) L.push('| - | - | 0 | 0 | n 0 | n 0 | 0 | 0 | n 0 | n 0 | n 0 |');
  for (const g of rows) {
    const head = `| ${g.game} | ${g.pool} | ${g.handsCell} |`;
    if (!g.take || !g.versus) {
      L.push(`${head} ${Array(7).fill(missing).join(' | ')} | ${bb100(g.after)} |`);
      continue;
    }
    const side = g.take.persons.before;
    const e = g.versus.entered;
    L.push(
      `${head} ${f1(side.total)}${failed(g)} | ${per100(side)} | ${per100(g.versus.perHand, false)} | ${e ? `${e.perHand.n} | ${f1(e.seats.total)} | ${per100(e.seats)} | ${per100(e.perHand, false)}` : Array(4).fill(missing).join(' | ')} | ${bb100(g.after)} |`
    );
  }
  const held = rows.filter((g) => g.take && g.versus && versusTop(g.versus));
  L.push(
    '',
    '### The same, most frequent person of each row left out',
    '',
    'Every hand that person was dealt into is left out; what remains is the other people against the Horses.',
    '',
    '| Game | Pool | person left out (hands of the row) | people won from (+) or lost to (-) the Horses, bb | per 100 person hand-seats ± SE (n) | pots a person entered: per 100 person hand-seats ± SE (n) |',
    '|---|---|---|---|---|---|'
  );
  if (held.length === 0) L.push('| - | - | none | 0 | n 0 | n 0 |');
  for (const g of held) {
    const top = versusTop(g.versus!)!;
    const q = g.versus!.people[top.alias];
    L.push(
      `| ${g.game} | ${g.pool} | ${top.alias} (${top.hands} of ${g.hands}) | ${f1(q.without.total)} | ${per100(q.without)} | ${q.withoutEntered ? per100(q.withoutEntered) : missing} |`
    );
  }
  L.push(
    '',
    `### By person (table alias; a row from ${VERSUS_PERSON_MIN_HANDS} hands, the rest of a row summed)`,
    '',
    '| Game | Pool | person | hands | won from (+) or lost to (-) the table before the house take, bb | per 100 hands ± SE | share of the people-side total |',
    '|---|---|---|---|---|---|---|'
  );
  if (held.length === 0) L.push('| - | - | none | 0 | 0 | n 0 | n/a |');
  for (const g of held) {
    const total = g.take!.persons.before.total;
    const share = (x: number) => (Math.abs(total) < 0.005 ? 'n/a' : pct(x / total));
    const people = Object.entries(g.versus!.people).sort(
      (a, b) => b[1].own.total - a[1].own.total || a[0].localeCompare(b[0])
    );
    const rest = people.filter(([, q]) => q.own.n < VERSUS_PERSON_MIN_HANDS);
    for (const [alias, q] of people.filter(([, x]) => x.own.n >= VERSUS_PERSON_MIN_HANDS))
      L.push(
        `| ${g.game} | ${g.pool} | ${alias} | ${q.own.n} | ${f1(q.own.total)} | ${per100(q.own, false)} | ${share(q.own.total)} |`
      );
    if (rest.length) {
      const sum = rest.reduce((a, [, q]) => a + q.own.total, 0);
      L.push(
        `| ${g.game} | ${g.pool} | ${rest.length} other${rest.length === 1 ? '' : 's'} under ${VERSUS_PERSON_MIN_HANDS} hands | ${rest.reduce((a, [, q]) => a + q.own.n, 0)} | ${f1(sum)} | - | ${share(sum)} |`
      );
    }
  }
  return L;
}

/** What "Horses against people" means, printed under it. */
export const VERSUS_NOTE =
  "How to read it. Before the house take every hand sums to zero across its seats, so what the people's side won is exactly what the Horses' side lost: flip the sign for the Horses. Pots between Horses only move chips from Horse to Horse; they cancel and are NOT part of this number. The Horse columns of the bb/100 table further down are an average over every Horse dealt in, most of whom were not in the pot against the person, so they are diluted by Horse-against-Horse play: this table is the one that compares Horses against people. \"A person entered the pot\" = a person put chips in voluntarily or saw the flop (ca_hand_facts vpip or saw_flop); in the other hands the person only folded, or was given, the blinds. Tournament rows are chips per big blind, not prize equity, and carry no house take per hand. A person's own row is that person's result against the whole table, other people included.";

/** The self-check sentence under a results table, over the rows that hold the house take. */
export function selfCheckLine(
  rows: ReadonlyArray<{ game: string; pool: Pool; hands: number; take?: HouseTake }>
): string {
  const held = rows.filter((g) => g.take);
  if (held.length === 0)
    return 'Self-check: rake and jackpot drop were not read for these hands, so there is nothing to check.';
  const hands = held.reduce((a, g) => a + g.hands, 0);
  const balanced = held.reduce((a, g) => a + g.take!.balanced, 0);
  const bad = held.filter((g) => g.take!.balanced < g.hands);
  const head = `Self-check: in ${balanced} of ${hands} hands every seat's net plus the rake plus the jackpot drop sums to zero`;
  if (bad.length === 0) return `${head}.`;
  return `${head}; the other ${hands - balanced} miss by ${held.reduce((a, g) => a + g.take!.missedBb, 0).toFixed(2)} bb in total (${bad.map((g) => `${g.game} ${g.pool}: ${g.hands - g.take!.balanced}`).join(', ')}), and the "before" cells of those rows are marked "${CHECK_FAILED}".`;
}

export function renderMarkdown(
  r: Report,
  changes: Change[] | null,
  previousLabel: string | null,
  /**
   * "Last 7 days pooled" (HorseDailyDecisionGradePooled.ts): one header paragraph that
   * declares the pooled families apart from the daily ones, and the section itself, which
   * is the last thing in the report. Without it the report is the one-day report, to the byte.
   */
  pooled?: { header: readonly string[]; section: readonly string[] } | null
): string {
  const L: string[] = [];
  const startMs = Date.parse(r.start);
  const endMs = Date.parse(r.end);
  L.push(`# Horse decision grade, ${chicagoDay(endMs)}`, '');
  L.push(
    `Window: ${chicagoStamp(startMs)} to ${chicagoStamp(endMs)} (${((endMs - startMs) / 3_600_000).toFixed(1)} h).`
  );
  L.push(`Command: \`${r.command}\``, '');
  L.push(
    `Hands with at least one person dealt in: **${r.hands}** (bomb pots left out of grading: ${r.bombPotsLeftOut}; hands where a Horse's dealt cards were not kept: ${r.handsWithoutAllHorseCards}).`
  );
  L.push(
    `Serving build by hand count: ${
      Object.entries(r.handsByBuild)
        .map(([b, n]) => `${b} ${n}`)
        .join(', ') || 'none'
    }.`
  );
  if (!r.excludedVariants) L.push('Variants left out of grading: not counted for this run.');
  else {
    const ex = r.excludedVariants;
    const others = Object.entries(ex).filter(([g]) => g !== 'plo8');
    L.push(
      `Left out of grading explicitly (hands with a person dealt in): PLO8 ${ex.plo8 ?? 0} (hi-lo split pots; high-only equity would misprice them)${
        others.length
          ? `; other variants: ${others.map(([g, n]) => `${g} ${n}`).join(', ')}`
          : '; no other variant'
      }.`
    );
  }
  if (startMs < Date.parse(ALL_HORSE_CARDS_KEPT_FROM))
    L.push(
      `NOTE: the window starts before ${chicagoStamp(Date.parse(ALL_HORSE_CARDS_KEPT_FROM))}; earlier hands carry Horse cards only where they reached showdown.`
    );
  L.push(
    '',
    "Sign: **+ = the Horse lost bb**. fold = forgone call EV on real cards (every live person showed at showdown, or heads-up facing a person's all-in, where that person's stored chips-in cards are used); call heads-up facing a person's all-in = the call's EV on real cards (`call_all_in_exact`); other calls and raises = realised result from the decision point; bet vs check = against checking where the check closes the street and the run-out and every live opponent's cards are known; bet vs give up = realised, against giving the pot up. SE is clustered by hand. People appear by table alias; no card is printed.",
    ''
  );
  L.push(`**What a flag means.** ${flagRuleText()}`, '');
  if (r.flagRule) {
    L.push(
      `Repeat days in this report are confirmed against: ${r.flagRule.repeatAgainst}.`,
      '',
      'Tested today, by family:',
      '',
      ...r.flagRule.families.filter((f) => !isRangeFamily(f)).map((f) => `- ${familyLine(f)}`),
      ''
    );
  }
  if (pooled) L.push(...pooled.header);
  for (const s of r.sections) {
    L.push(
      `## ${s.name === 'cash' ? 'Cash games (Lightning pools and tables kept apart in every class)' : 'Tournaments (chips per big blind, not prize equity)'}`,
      ''
    );
    L.push(
      `Horse decisions against a person: ${s.decisions}; graded ${s.graded} (${
        Object.entries(s.byBasis)
          .map(([k, n]) => `${k} ${n}`)
          .join(', ') || 'none'
      }); ungraded ${s.decisions - s.graded} (${
        Object.entries(s.ungraded)
          .map(([k, n]) => `${k} ${n}`)
          .join(', ') || 'none'
      }).`
    );
    L.push(
      `Folds and calls graded heads-up against a person's all-in on that person's stored chips-in cards: ${s.gradedOnChipsInCards}. Heads-up folds to a person still ungradeable (a non all-in wager, nothing shown): ${s.headsUpFoldsUngraded}.`
    );
    const flaggedN = s.classes.filter((c) => c.flagged).length;
    const onePersonN = s.classes.filter((c) => c.onePerson).length;
    L.push(
      `Classes: ${s.classes.length}; tested (n >= ${FLAG_MIN_N}): ${s.classes.filter(isTested).length}; flagged: ${flaggedN} (by the repeat day only: ${s.classes.filter((c) => c.flaggedBy === 'repeat').length}); one person (over ${pct(ONE_PERSON_SHARE)} against one person and not flagged without that person): ${onePersonN}; watch (beyond the earlier 1 SE bar, not flagged): ${s.classes.filter((c) => c.watch).length}. Roll-up rows flagged: ${s.rollup.filter((c) => c.flagged).length} (most frequent person excluded: ${s.rollupExcludingTopPerson.filter((c) => c.flagged).length}); roll-up rows on watch: ${s.rollup.filter((c) => c.watch).length}.`,
      ''
    );
    L.push(
      '### Every flagged, one-person and watch row (spot classes and roll-up)',
      '',
      ...markedRows([
        ['spot class', s.classes],
        ['roll-up', s.rollup],
      ]),
      ''
    );
    L.push(
      `### Top ${TOP_CLASSES} losing spot classes by total bb`,
      '',
      ...classRows(s.classes),
      ''
    );
    if (s.topPerson) {
      L.push(
        `### The same, most frequent person excluded (${s.topPerson.alias}: ${s.topPerson.n} of ${s.graded} graded decisions, ${pct(s.topPerson.share)})`,
        '',
        ...classRows(s.classesExcludingTopPerson),
        ''
      );
    } else
      L.push(
        '### The same, most frequent person excluded',
        '',
        'No graded decision, so no person to exclude.',
        ''
      );
    L.push(
      '### Roll-up for thin samples: game pool, street and action',
      '',
      ...classRows(s.rollup, true),
      ''
    );
    if (s.topPerson)
      L.push(
        `### The roll-up, ${s.topPerson.alias} excluded`,
        '',
        ...classRows(s.rollupExcludingTopPerson, true),
        ''
      );
  }
  L.push(
    '## Horses against people, before the house take',
    '',
    ...versusLines(
      r.games.map((g) => ({ ...g, handsCell: String(g.hands), after: g.persons })),
      'not read'
    ),
    '',
    VERSUS_NOTE,
    '',
    selfCheckLine(r.games),
    ''
  );
  L.push('## bb/100 in hands with a person, Horses against people', '');
  L.push(
    `| Game | Pool | hands | people AFTER the house take, bb/100 ± SE (n hand-seats) | Horses AFTER the house take, bb/100 ± SE (n hand-seats) | ${TAKE_HEADERS.join(' | ')} |`,
    '|---|---|---|---|---|---|---|---|---|'
  );
  if (r.games.length === 0) L.push('| - | - | 0 | n 0 | n 0 | n 0 | n 0 | n 0 | n 0 |');
  for (const g of r.games)
    L.push(
      `| ${g.game} | ${g.pool} | ${g.hands} | ${bb100(g.persons)} | ${bb100(g.horses)} | ${takeCells(g.pool, g.hands, g.take).join(' | ')} |`
    );
  L.push(
    '',
    'The "after" columns are after rake AND the Bad Beat Jackpot drop (the house take), so both sides can be negative. The house take comes out of the pot, so all of it lands on whoever wins the pot; the "before" columns add it back to the seats that bore it, over the same hand-seats. The "before" columns are the ones to read for play quality. The Horse columns are per Horse hand-seat, so Horse-against-Horse pots dilute them: for Horses against people read the table above. Tournament rows are chips per big blind and carry no house take per hand (n/a).',
    '',
    selfCheckLine(r.games),
    ''
  );
  L.push('## Option set at the time (ca_horse_style_switch and its audit)', '');
  if (!r.options) L.push('Not read for this run.', '');
  else {
    const on = Object.entries(r.options.atEnd)
      .filter(([, s]) => s === 'on')
      .map(([o]) => o);
    const other = Object.entries(r.options.atEnd).filter(([, s]) => s !== 'on');
    L.push(
      `At the window's end: ${on.length} on, ${other.length} not on (options without a row act on their code default).`,
      ''
    );
    L.push(`ON: ${on.join(', ') || 'none'}`, '');
    L.push(`NOT ON: ${other.map(([o, s]) => `${o} (${s})`).join(', ') || 'none'}`, '');
    if (r.options.changes.length === 0) L.push('No option changed inside the window.', '');
    else {
      L.push('Changed inside the window:', '');
      for (const c of r.options.changes)
        L.push(
          `- ${chicagoStamp(Date.parse(c.changed_at))}: ${c.option} ${c.old_state ?? 'no row'} -> ${c.new_state ?? 'no row'}`
        );
      L.push('');
    }
  }
  L.push('## Changed since the previous report', '');
  if (!changes) L.push('No previous report was found: this is the first one.', '');
  else if (changes.length === 0)
    L.push(`Against ${previousLabel}: no class is flagged in either report.`, '');
  else {
    if (r.flagRule?.previousUnderThisRule === false)
      L.push(
        `The previous report was decided under the earlier rule (mean > 1 SE at n >= ${FLAG_MIN_N}), so "no longer flagged" below can be the rule changing, not the Horses.`,
        ''
      );
    L.push(
      `Against ${previousLabel}:`,
      '',
      '| Section | Class | Change | before n, mean ± SE | now n, mean ± SE |',
      '|---|---|---|---|---|'
    );
    const cell = (x: Change['before']) => (x ? `${x.n}, ${f2(x.mean)} ± ${se(x.se)}` : 'absent');
    for (const c of changes)
      L.push(`| ${c.section} | ${c.key} | ${c.kind} | ${cell(c.before)} | ${cell(c.now)} |`);
    L.push('');
  }
  L.push('## Limits', '');
  L.push(
    "- A fold to a non all-in wager is graded only when every live person showed at showdown, so heads-up folds to such a wager are never graded and graded ones are a selected (multiway, bettor went to showdown) sample. A person's stored chips-in cards are used only heads-up against that person's all-in."
  );
  L.push(
    '- `fold_showdown_equity` and `bet_vs_check_showdown` assume no betting after the decision (realisation 1); `bet_vs_check_river_exact` needs no assumption.'
  );
  L.push(
    '- "bet vs check" exists only where the hand reached a showdown with every live opponent shown (a selected sample: called bets); every other unopened bet is "bet vs give up". The check side is valued before rake, the realised side after rake.'
  );
  L.push(
    '- Decisions of one hand share its result; the SE is clustered by hand but classes are not independent of each other.'
  );
  L.push(
    `- What the flag rule can miss: a small real leak. One day of 10 to 60 decisions cannot separate a 2 SE loss from luck across the rows tested, so such a row is "watch" on its first day and flags only when one of the next two reports repeats it; a leak that shows one day in three, or one under ${FLAG_MIN_EFFECT_BB} bb per decision, stays "watch". The p-value assumes hands are independent; it is corrected for the lopsided shape of a call (many small losses, a few won pots), but a row far more lopsided than that (one hand in ten winning nine times the usual loss) can still look certain on a day without the big pot, so read a flagged row's hands before acting on a single day.`
  );
  L.push(
    '- The house take in the bb/100 table is put on the seats that were awarded chips, in proportion to chips awarded (winner pays, the way the stored net is built); in a split or side pot each winner carries a share. It is not split by who put chips in, so "before the house take" is the result with rake and jackpot drop handed back to the winners, and jackpot payouts are not in it.'
  );
  L.push(
    '- "Horses against people" is the transfer between the two SIDES: people\'s summed before-take net. In a hand with two or more people, the chips people win from each other are inside each person\'s own row but cancel in the side total. It is a result, not a graded decision, and never a flag; "most frequent person left out" drops every hand that person was dealt into.'
  );
  L.push('- Horse-against-Horse hands are not in this report, and it proves nothing about them.');
  if (r.range) {
    L.push('', ...renderRangeSection(r.range));
    const fams = (r.flagRule?.families ?? []).filter(isRangeFamily);
    if (fams.length)
      L.push(
        'Range grade marks follow the flag rule in the header (FLAGGED, one person, watch). Tested today, by family:',
        '',
        ...fams.map((f) => `- ${familyLine(f)}`),
        ''
      );
  }
  if (pooled) L.push('', ...pooled.section);
  return L.join('\n') + '\n';
}

// ─────────────────────────────────────────────────────────────────────────────
// RANGE GRADE (2026-11-21): every decision priced on PUBLIC information only
// ─────────────────────────────────────────────────────────────────────────────
//
// Criteria declared before any number was computed:
// /Volumes/SmarterWork/agent-work/shared-capacity/hd-01Gw7aDs/range-grade/CRITERIA.md
// (sha256 d51698ab23168dbe87b3d8ffa7342afa7434d0c9a72ae0a21b2ae45db1d8db5c, 2026-11-21 08:55:21 CST).
//
// The real-card grade above can price a decision only where the person's cards
// were shown, and its "realised" basis measures the Horse's hand, not its
// decision. This section grades EVERY decision the same way: each live
// opponent (person or Horse) holds a RANGE built from the public action line
// and the board at the time; nobody's real cards are read, even when they were
// shown later. The decision is priced as EV against its passive alternative at
// realisation 1 (no betting after it). The SAME function run with the ranges
// replaced by the real cards (where the existing read-only route knows them)
// is the validation the range grade must pass before it is trusted.
// No equity calculator is imported: showdowns on a completed board are scored
// with the engine's pure hand scores (worker boundary kept).

export const RANGE_GRADE = {
  criteriaSha256: 'd51698ab23168dbe87b3d8ffa7342afa7434d0c9a72ae0a21b2ae45db1d8db5c',
  draws: 1500,
  referenceHoldings: 300,
  essMin: 30,
  /** a live opponent facing the Horse's bet or raise continues with prob 1 at pct >= threshold, else floor */
  continueThreshold: 0.4,
  continueFloor: 0.3,
  /** [threshold, floor] per earlier voluntary action of that opponent; a check does not narrow */
  weights: {
    preflop_call: [0.4, 0.1],
    preflop_open: [0.65, 0.05],
    preflop_reraise: [0.85, 0.03],
    bet: [0.6, 0.25],
    raise: [0.8, 0.15],
    call: [0.4, 0.3],
  },
  validation: { minN: 60, signAgreement: 0.7, signMinAbsBb: 1, seMultiple: 2, relTolerance: 0.25 },
} as const;

export type RangeActionKind = keyof typeof RANGE_GRADE.weights;
export type RangeFamily = 'postflop' | 'preflop_closing' | 'preflop_r1';
export type RangeUngraded = 'no_horse_cards' | 'no_board' | 'range_ess_low';

export interface RangeGradedDecision {
  /** the daily grade's decision, one to one (same order as gradeHand) */
  base: GradedDecision;
  family: RangeFamily;
  /** bb, + = the Horse lost; EV of the decision against public-information ranges */
  rangeLossBb: number | null;
  ungraded: RangeUngraded | null;
  ess: number | null;
  /** the same measure with every live opponent's REAL cards (validation only); null when any is unknown */
  realLossBb: number | null;
  /**
   * The same measure on the UNSELECTED truth (G2_TRUTH from 2026-12-01, G1_TRUTH from
   * 2026-12-05): every live person already had chips in when the Horse decided, and holds
   * the cards ca_hand_facts stored for those chips. null = some live person had no chips in
   * yet, or a card is missing (see chipsInMiss); absent = the read did not select the stored
   * chips-in cards. Never leaves buildReport except inside the validation aggregates.
   */
  realLossChipsInBb?: number | null;
  /**
   * Why a range-graded decision is NOT in the chips-in validation sample (a count per reason
   * is all that leaves buildReport). `person_not_in_pot`: a live person had no chips in the
   * pot yet at the node (a blind not posted, still to act); that person's card would exist
   * only if he went on to pay, so the decision stays out. `card_not_stored`: the person had
   * chips in but the hand facts hold no card. `horse_cards_missing`: a live Horse's kept
   * cards are missing.
   */
  chipsInMiss?: ChipsInMiss | null;
}
export type ChipsInMiss = 'person_not_in_pot' | 'card_not_stored' | 'horse_cards_missing';

/**
 * RANGE GRADE VALIDATION TRUTH FOR G2 (declared 2026-12-01, before any number on it was run).
 *
 * WHY. G2's only real cards were a person's cards SHOWN AT SHOWDOWN. A holding that reaches a
 * showdown is stronger than the public range at the preflop decision, so the validation
 * sample was selected toward strong holdings and G2 missed V2 on about half the days
 * (Nov 27, 28, 30, Dec 1) for a reason the grade could not tell apart from range error.
 *
 * WHAT. The owner authorized (Dan, 2026-12-01 9:13 AM Chicago) validating G2 against the
 * cards ca_hand_facts.hole_cards already stores for every person who put chips in the pot
 * (a blind, a call, a bet or a raise), whether or not that person later folded. The
 * validation sample is every G2 decision where EVERY live person had chips in BEFORE the
 * Horse decided (the public seat line at the decision: invested beyond an ante, or a wager
 * on the street). For those people the card exists whatever happens next, so nothing after
 * the decision selects the sample. A live person with no chips in yet is not in it: that
 * person's card would exist only if he went on to pay, which is the same selection again.
 *
 * HARD LIMITS (pinned by HorseDailyDecisionGradeChipsInTruth.law.test.ts):
 *  1. Only the cards of a person who put chips in that hand, exactly what ca_hand_facts
 *     stores (it keeps none for a hand folded with no chips in; owner rule 2026-09-01,
 *     restated 2026-11-13). Never any other source of unseen cards.
 *  2. Used ONLY inside this offline grade, ONLY to compute the validation aggregates of G2
 *     (n, sign agreement, means, gap, SE). Never a per-hand output, never in the markdown,
 *     the JSON, a log or a fixture; never a decision's own grade; nothing in the live engine
 *     or any Horse decision path reads them.
 *  3. THE BAR IS NOT LOOSENED: the same V1 and V2 thresholds (RANGE_GRADE.validation), on
 *     all validation decisions and again with the most frequent person excluded.
 *  4. The showdown-only figure is still computed and printed beside it, for comparison only.
 */
export const G2_TRUTH = {
  declared: '2026-12-01',
  sample: 'every live person had chips in before the Horse decided',
} as const;

/**
 * RANGE GRADE VALIDATION TRUTH FOR G1 (declared 2026-12-05, before any number on it was run;
 * criteria file sha256 89b2c23d2d7c0e29...).
 *
 * WHY. G1 (postflop decisions and the preflop decisions that close the betting) was still
 * validated on a person's cards SHOWN AT SHOWDOWN (plus the heads-up all-in read). That
 * sample is chosen by what happened AFTER the decision: a holding that goes on to a showdown
 * is stronger than the public range at the node, and a fold that ends the hand never enters
 * it at all. The sample was also small, so G1 read NOT GRADED on thin days (Dec 2, Dec 3).
 *
 * WHAT. The same unselected sample G2 has used since 2026-12-01: every G1 decision where
 * EVERY live person had chips in before the Horse decided, priced on the cards
 * ca_hand_facts stored for those chips. Whether a decision is in the sample is fixed by the
 * public seat line at the node, never by anything that happens after it.
 *
 * AUTHORIZATION. The owner's order of 12:44 PM CST Dec 5, quoted in full in the OWNER RULE
 * block at the top of this file. It covers this validation use only.
 *
 * HARD LIMITS. Limits 1 to 4 of G2_TRUTH apply word for word (same law test). The bar is
 * the same bar. If G1 fails on this sample the range model is off there: nothing is tuned to
 * pass, the report says where. (G1 was ONE group when this was declared; later the same day
 * it became one verdict per game, each under this same bar: G1_PARTS below.)
 */
export const G1_TRUTH = {
  declared: '2026-12-05',
  sample: 'every live person had chips in before the Horse decided',
  authorization:
    'FINISH UP ANY AND ALL UNFINISHED WORK, AND THEN GO AHEAD AND FULLY BUILD, FIX AND ENHANCE ALL OF THESE AND MAKE SURE THEY ARE FULLY WIRED IN AND TESTED BEFORE CLAIMING SUCCESS.',
  use: 'validation aggregates of the range grade only',
} as const;
/** An information split never shows a cell of fewer decisions than this (a real-card figure on a handful of unseen hands). */
export const TRUTH_SPLIT_MIN_N = 10;

/** The public seat line shows chips of this seat in the pot beyond an ante (a blind or a wager). */
export function hadChipsInAtDecision(s: SeatTuple): boolean {
  return num(s[2]) > EPS || num(s[3]) + num(s[4]) - num(s[5]) > EPS;
}

/** w for one earlier voluntary action of an opponent whose holding has strength percentile pct. */
export function rangeActionWeight(kind: RangeActionKind | 'check', pct: number): number {
  if (kind === 'check') return 1;
  const [threshold, floor] = RANGE_GRADE.weights[kind];
  return pct >= threshold ? 1 : floor;
}

/** Deterministic PRNG (mulberry32) seeded from text. */
export function seededRng(text: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DECK_RANKS: CardRank[] = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const DECK_SUITS: CardSuit[] = ['spades', 'hearts', 'diamonds', 'clubs'];
const DECK: Card[] = DECK_RANKS.flatMap((rank) => DECK_SUITS.map((suit) => ({ rank, suit })));
const cardIndex = (c: Card): number => DECK_RANKS.indexOf(c.rank) * 4 + DECK_SUITS.indexOf(c.suit);
const holeCount = (g: string): number =>
  g === 'plo4' ? 4 : g === 'plo5' ? 5 : g === 'plo6' ? 6 : 2;

/** Strength used for the range filter: preflop the engine's preflop score, postflop its made-hand score. */
function strengthOf(g: string, hole: Card[], board: Card[]): number {
  if (board.length < 3)
    return isOmaha(g)
      ? omahaPreflopPercentile(hole, false)
      : holdemPreflopScore(hole[0], hole[1], false);
  if (isOmaha(g)) return scoreOmahaHiPartial(hole, board);
  const all = hole.concat(board);
  return scoreHoldem(all, all.length, false);
}

/** Showdown score on a completed five-card board. */
function showdownScore(g: string, hole: Card[], board5: Card[]): number {
  if (isOmaha(g)) return scoreOmahaHi(hole, board5);
  const all = hole.concat(board5);
  return scoreHoldem(all, all.length, false);
}

/** Draw `k` distinct cards not marked in `used` (marks them). */
function drawCards(rng: () => number, used: Uint8Array, k: number): Card[] {
  const out: Card[] = [];
  let guard = 0;
  while (out.length < k) {
    const i = Math.floor(rng() * 52);
    if (++guard > 100_000) throw new Error('deck exhausted');
    if (used[i]) continue;
    used[i] = 1;
    out.push(DECK[i]);
  }
  return out;
}

/** Percentile of a holding's strength against the fixed reference sample for this board (ties half). */
export class StrengthPercentile {
  private cache = new Map<string, Float64Array>();
  constructor(private readonly g: string) {}
  private reference(board: Card[]): Float64Array {
    const key = board.map((c) => c.rank + c.suit[0]).join('');
    let ref = this.cache.get(key);
    if (!ref) {
      const rng = seededRng(`range-reference|${this.g}|${key}`);
      const base = new Uint8Array(52);
      for (const c of board) base[cardIndex(c)] = 1;
      const xs: number[] = [];
      for (let i = 0; i < RANGE_GRADE.referenceHoldings; i++) {
        const used = base.slice();
        xs.push(strengthOf(this.g, drawCards(rng, used, holeCount(this.g)), board));
      }
      ref = Float64Array.from(xs.sort((a, b) => a - b));
      this.cache.set(key, ref);
    }
    return ref;
  }
  pct(hole: Card[], board: Card[]): number {
    const ref = this.reference(board);
    const s = strengthOf(this.g, hole, board);
    let below = 0;
    let ties = 0;
    for (const r of ref) {
      if (r < s) below += 1;
      else if (r === s) ties += 1;
    }
    return (below + 0.5 * ties) / ref.length;
  }
}

export interface RangeOpp {
  streetWager: number;
  behind: number;
  allIn: boolean;
  history: Array<{ kind: RangeActionKind | 'check'; board: Card[] }>;
  real: Card[] | null;
}

export interface RangeSpot {
  g: string;
  bb: number;
  action: GradedDecision['action'];
  hero: Card[];
  board: Card[];
  pot: number;
  pay: number;
  potFor: number;
  added: number;
  heroStreetWager: number;
  opps: RangeOpp[];
}

/**
 * EV-of-decision loss (bb, + = the Horse lost) by importance-weighted sampling.
 * mode 'range': each opponent's holding drawn uniformly and weighted by its public actions.
 * mode 'real': every opponent holds its real cards (weight 1); only the run-out is sampled.
 */
export function priceSpot(
  spot: RangeSpot,
  mode: 'range' | 'real',
  seed: string,
  draws: number = RANGE_GRADE.draws
): { lossBb: number; ess: number } {
  const rng = seededRng(`${seed}|${mode}`);
  const pctOf = new StrengthPercentile(spot.g);
  const base = new Uint8Array(52);
  for (const c of spot.hero) base[cardIndex(c)] = 1;
  for (const c of spot.board) base[cardIndex(c)] = 1;
  const aggressive = spot.action === 'bet' || spot.action === 'raise';
  const newWager = spot.heroStreetWager + spot.added;
  const extra = spot.opps.map((o) =>
    o.allIn ? 0 : Math.min(Math.max(0, newWager - o.streetWager), Math.max(0, o.behind))
  );
  let W = 0;
  let W2 = 0;
  let sCall = 0;
  let sAgg = 0;
  let sCheck = 0;
  for (let d = 0; d < draws; d++) {
    const used = base.slice();
    let w = 1;
    const holds: Card[][] = [];
    for (const o of spot.opps) {
      if (mode === 'real') {
        for (const c of o.real!) used[cardIndex(c)] = 1;
        holds.push(o.real!);
      } else {
        const hole = drawCards(rng, used, holeCount(spot.g));
        for (const h of o.history) w *= rangeActionWeight(h.kind, pctOf.pct(hole, h.board));
        holds.push(hole);
      }
    }
    const board5 = spot.board.concat(drawCards(rng, used, 5 - spot.board.length));
    const heroScore = showdownScore(spot.g, spot.hero, board5);
    const oppScores = holds.map((h) => showdownScore(spot.g, h, board5));
    const shareOf = (members: number[]): number => {
      let ties = 1;
      for (const i of members) {
        if (oppScores[i] > heroScore) return 0;
        if (oppScores[i] === heroScore) ties += 1;
      }
      return 1 / ties;
    };
    const all = holds.map((_, i) => i);
    const shareAll = shareOf(all);
    const evCall = shareAll * (spot.potFor + spot.pay) - spot.pay;
    let evAgg = 0;
    if (aggressive) {
      const forced = all.filter((i) => spot.opps[i].allIn || extra[i] <= EPS);
      const free = all.filter((i) => !forced.includes(i));
      const pCont = free.map((i) =>
        pctOf.pct(holds[i], spot.board) >= RANGE_GRADE.continueThreshold
          ? 1
          : RANGE_GRADE.continueFloor
      );
      for (let mask = 0; mask < 1 << free.length; mask++) {
        let p = 1;
        const members = [...forced];
        free.forEach((i, j) => {
          if (mask & (1 << j)) {
            p *= pCont[j];
            members.push(i);
          } else p *= 1 - pCont[j];
        });
        if (p <= 0) continue;
        if (members.length === 0) {
          evAgg += p * spot.pot;
          continue;
        }
        const matched = Math.max(...members.map((i) => spot.opps[i].streetWager + extra[i]));
        const heroPut = Math.max(0, Math.min(spot.added, matched - spot.heroStreetWager));
        const oppPut = members.reduce((t, i) => t + extra[i], 0);
        evAgg += p * (shareOf(members) * (spot.pot + heroPut + oppPut) - heroPut);
      }
    }
    W += w;
    W2 += w * w;
    sCall += w * evCall;
    sAgg += w * evAgg;
    sCheck += w * shareAll * spot.pot;
  }
  const eCall = sCall / W;
  const eAgg = sAgg / W;
  const eCheck = sCheck / W;
  const loss =
    spot.action === 'fold'
      ? eCall
      : spot.action === 'call'
        ? -eCall
        : spot.action === 'bet'
          ? eCheck - eAgg
          : Math.max(0, eCall) - eAgg;
  return { lossBb: loss / spot.bb, ess: W2 > 0 ? (W * W) / W2 : 0 };
}

/**
 * The range grade of every decision gradeHand finds in this hand, in the same order.
 * `base` is gradeHand's output for the hand (the caller passes it, so the two stay one to one).
 */
export function rangeGradeHand(
  h: RawHand,
  base: readonly GradedDecision[],
  draws: number = RANGE_GRADE.draws
): RangeGradedDecision[] {
  const out: RangeGradedDecision[] = [];
  const facts = h.facts ?? [];
  const acts = h.acts ?? [];
  const bb = num(h.bb);
  if (h.bomb || !(VARIANTS as readonly string[]).includes(h.g) || !(bb > 0)) return out;
  if (acts.some((a) => a.action === 'bomb_ante')) return out;
  const bySeat = new Map<number, RawFact>(facts.map((f) => [f.seat, f]));
  if (!facts.some((f) => !f.horse) || !facts.some((f) => f.horse)) return out;

  // Real cards, used ONLY for the validation column (the existing read-only route's own rules).
  const horseCards = new Map<string, Card[]>();
  for (const c of h.horse_cards ?? []) {
    const parsed = parseCards(c.cards);
    if (parsed) horseCards.set(c.uid, parsed);
  }
  const shownCards = new Map<string, Card[]>();
  for (const [uid, shown] of Object.entries(h.shown ?? {})) {
    if (horseCards.has(uid)) continue;
    const parsed = parseCards(shown);
    if (parsed) shownCards.set(uid, parsed);
  }
  const allInCards = storedPersonCards(h.allin_cards, facts);
  // RANGE GRADE VALIDATION TRUTH (see G2_TRUTH and G1_TRUTH): the stored cards of a person who
  // put chips in. Read into this function only, used for realLossChipsInBb only.
  const chipsInRead = h.chipsin_cards !== undefined;
  const chipsInCards = storedPersonCards(h.chipsin_cards, facts);

  let street = '';
  let lastAgg: { seat: number } | null = null;
  let aggs = 0;
  const history = new Map<number, RangeOpp['history']>();
  let k = 0;
  for (const a of acts) {
    if (!a.seats || a.origin === 'forced' || a.pot == null) continue;
    if (a.stage !== street) {
      street = a.stage;
      lastAgg = null;
      aggs = 0;
    }
    const seats = new Map<number, SeatTuple>(a.seats.map((s) => [s[0], s]));
    const me = seats.get(a.seat);
    const fact = bySeat.get(a.seat);
    if (!me || !fact) continue;
    const toCall = num(a.toCall);
    const pot = num(a.pot);
    const amount = num(a.amount);
    const stack = num(me[1]);
    const added =
      a.action === 'call' || a.action === 'bet'
        ? amount
        : a.action === 'raise' || a.action === 'all_in'
          ? Math.max(0, amount - num(me[2]))
          : 0;
    const aggressive =
      a.action === 'bet' || a.action === 'raise' || (a.action === 'all_in' && added > toCall + EPS);
    const live = [...seats.values()].filter(
      (s) => s[0] !== a.seat && (num(s[6]) & (FOLDED | SITTING_OUT)) === 0 && bySeat.has(s[0])
    );
    const livePersons = live.filter((s) => !bySeat.get(s[0])!.horse);
    const allInSeat = (s: SeatTuple) => (num(s[6]) & ALL_IN) !== 0 || num(s[1]) <= EPS;
    const facingPerson =
      toCall > EPS && lastAgg !== null && bySeat.get(lastAgg.seat)?.horse === false;
    const unopenedBet = toCall <= EPS && aggressive && livePersons.length > 0;
    const board = parseCards(a.board ?? '') ?? [];
    if (
      fact.horse &&
      live.length > 0 &&
      (facingPerson || unopenedBet) &&
      ['fold', 'call', 'raise', 'bet', 'all_in'].includes(a.action)
    ) {
      const b = base[k];
      if (!b) throw new Error('range grade out of step with gradeHand');
      k += 1;
      const action = b.action;
      const pay = Math.min(toCall, stack);
      const closes = toCall >= stack - EPS || live.every(allInSeat);
      const family: RangeFamily =
        street !== 'preflop'
          ? 'postflop'
          : ((action === 'fold' || action === 'call') && closes) ||
              ((action === 'raise' || action === 'bet') && added >= stack - EPS)
            ? 'preflop_closing'
            : 'preflop_r1';
      const d: RangeGradedDecision = {
        base: b,
        family,
        rangeLossBb: null,
        ungraded: null,
        ess: null,
        realLossBb: null,
      };
      const hero = horseCards.get(fact.uid) ?? null;
      if (!hero) d.ungraded = 'no_horse_cards';
      else if (street !== 'preflop' && board.length < 3) d.ungraded = 'no_board';
      else {
        const bettor = facingPerson ? (seats.get(lastAgg!.seat) ?? null) : null;
        const vsAllInHeadsUp =
          bettor !== null && live.length === 1 && live[0][0] === bettor[0] && allInSeat(bettor);
        const opps: RangeOpp[] = live.map((s) => {
          const f = bySeat.get(s[0])!;
          const real = f.horse
            ? (horseCards.get(f.uid) ?? null)
            : (shownCards.get(f.uid) ??
              (vsAllInHeadsUp && (action === 'fold' || action === 'call') && s[0] === bettor![0]
                ? (allInCards.get(f.uid) ?? null)
                : null));
          return {
            streetWager: num(s[2]),
            behind: num(s[1]),
            allIn: allInSeat(s),
            history: [...(history.get(s[0]) ?? [])],
            real,
          };
        });
        const spot: RangeSpot = {
          g: h.g,
          bb,
          action,
          hero,
          board,
          pot,
          pay,
          potFor: pot - (toCall - pay),
          added,
          heroStreetWager: num(me[2]),
          opps,
        };
        const seed = `${h.id}|${k}`;
        const ranged = priceSpot(spot, 'range', seed, draws);
        d.ess = ranged.ess;
        if (ranged.ess < RANGE_GRADE.essMin) d.ungraded = 'range_ess_low';
        else d.rangeLossBb = ranged.lossBb;
        if (opps.every((o) => o.real !== null) && d.rangeLossBb !== null)
          d.realLossBb = priceSpot(spot, 'real', seed, draws).lossBb;
        if (chipsInRead) {
          // G2_TRUTH and, from 2026-12-05, G1_TRUTH (every family): a Horse's kept cards; a
          // person's stored chips-in cards, and only when the public line shows that person's
          // chips in before this decision.
          const truth = live.map((s) => {
            const f = bySeat.get(s[0])!;
            if (f.horse) return horseCards.get(f.uid) ?? null;
            return hadChipsInAtDecision(s) ? (chipsInCards.get(f.uid) ?? null) : null;
          });
          d.realLossChipsInBb = null;
          // why the decision is out of the sample, as a reason only (never which seat)
          d.chipsInMiss = live.some((s) => !bySeat.get(s[0])!.horse && !hadChipsInAtDecision(s))
            ? 'person_not_in_pot'
            : truth.some((c, i) => c === null && !bySeat.get(live[i][0])!.horse)
              ? 'card_not_stored'
              : truth.some((c) => c === null)
                ? 'horse_cards_missing'
                : null;
          if (truth.every((c) => c !== null) && d.rangeLossBb !== null) {
            const same = truth.every(
              (c, i) =>
                opps[i].real !== null &&
                c!.length === opps[i].real!.length &&
                c!.every((x, j) => cardIndex(x) === cardIndex(opps[i].real![j]))
            );
            d.realLossChipsInBb =
              same && d.realLossBb !== null
                ? d.realLossBb
                : priceSpot(
                    { ...spot, opps: opps.map((o, i) => ({ ...o, real: truth[i] })) },
                    'real',
                    seed,
                    draws
                  ).lossBb;
          }
        }
      }
      out.push(d);
    }
    // The public action line of every seat, for the ranges of later decisions.
    const kind: RangeActionKind | 'check' | null =
      a.action === 'check'
        ? 'check'
        : aggressive
          ? street === 'preflop'
            ? aggs === 0
              ? 'preflop_open'
              : 'preflop_reraise'
            : aggs === 0
              ? 'bet'
              : 'raise'
          : a.action === 'call' || a.action === 'all_in'
            ? street === 'preflop'
              ? 'preflop_call'
              : 'call'
            : null;
    if (kind && kind !== 'check')
      (history.get(a.seat) ?? history.set(a.seat, []).get(a.seat)!).push({ kind, board });
    if (aggressive) {
      aggs += 1;
      lastAgg = { seat: a.seat };
    }
  }
  if (k !== base.length) throw new Error('range grade out of step with gradeHand');
  return out;
}

export interface RangeValidationCheck {
  n: number;
  nSign: number;
  signAgreement: number | null;
  meanRange: number;
  meanReal: number;
  diff: number;
  seDiff: number | null;
  meanAbsReal: number;
  v1: boolean;
  v2: boolean;
  /**
   * G1 parts only (2026-12-05): the check holds fewer than TRUTH_SPLIT_MIN_N decisions, so
   * its real-card figures are NOT in the report (they read 0 / null here); n, v1 and v2 are
   * the true ones.
   */
  withheld?: true;
}
export interface RangeValidationVerdict {
  all: RangeValidationCheck;
  topPerson: string | null;
  excludingTopPerson: RangeValidationCheck | null;
  verdict: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
}
export interface RangeValidation extends RangeValidationVerdict {
  group: 'G1 postflop + preflop_closing' | 'G2 preflop_r1';
  /**
   * The real cards the verdict above was taken on (2026-12-01; absent in reports written
   * before, which are all 'showdown'). 'chips_in' = G2_TRUTH / G1_TRUTH, the unselected
   * sample (G2 from 2026-12-01, G1 from 2026-12-05).
   */
  truth?: 'showdown' | 'chips_in';
  /**
   * When truth is 'chips_in': the same bar on the earlier showdown-only sample, printed for
   * comparison. It decides nothing.
   */
  showdownOnly?: RangeValidationVerdict;
  /**
   * When truth is 'chips_in' (2026-12-05): how many of the group's range-graded decisions are
   * in the validation sample, and why the rest are not. Counts only.
   */
  coverage?: {
    rangeGraded: number;
    onTruth: number;
    personNotInPot: number;
    cardNotStored: number;
    horseCardsMissing: number;
  };
  /**
   * G1 only, on the chips-in truth (2026-12-05): the same check split by game family, cash or
   * tournament, and street. Information: it decides nothing. A cell under TRUTH_SPLIT_MIN_N
   * decisions is not shown; `bySpotSmall` counts the decisions of those cells.
   */
  bySpot?: Array<{ key: string; check: RangeValidationCheck }>;
  bySpotSmall?: number;
  /**
   * G2 only (2026-12-01): the same check on the verdict's truth, split by game family and by
   * how many players were in the pot when the Horse decided. Information: it decides nothing.
   */
  byPlayers?: Array<{ key: string; check: RangeValidationCheck }>;
  /**
   * G2 only, on the chips-in truth (G2_GROUPS, 2026-12-01): two-way and three-or-more are
   * validated SEPARATELY under the same bar, and `verdict` above is PASS only when at least
   * one of them passes on its own. A group that fails alone is NOT GRADED: its decisions are
   * not in the G2 rows, so it can no longer ride on the other group.
   */
  groups?: Array<RangeValidationVerdict & { key: 'two-way' | 'three or more'; decisions: number }>;
  /**
   * G1 only, on the chips-in truth (G1_PARTS, 2026-12-05): each game is validated SEPARATELY
   * under the same bar. `decisions` = the part's range-graded decisions. On this entry
   * `verdict`, `all` and `excludingTopPerson` KEEP their meaning for the whole of G1 (one
   * gap, one bar) and are information; what decides is `partsVerdict` and each part's own
   * verdict. Read "is G1 graded" through rangeGroupGraded, never from `verdict`.
   */
  parts?: Array<RangeValidationVerdict & { key: G1Part; decisions: number }>;
  /**
   * G1 only, with `parts`: PASS when at least one part passed alone (the G1 rows then hold
   * the passing parts' decisions only), INCONCLUSIVE when no part had the declared minimum,
   * FAIL otherwise.
   */
  partsVerdict?: RangeValidationVerdict['verdict'];
}

/**
 * G2 IS TWO VALIDATED GROUPS (2026-12-01).
 *
 * WHY. Two-way and three-or-more were validated as ONE group. On the unselected chips-in
 * truth the range error sits in two-way pots (gap +0.4 to +1.7 bb on five of seven windows)
 * while three-or-more reads within 0.26. As one group the larger group's accuracy hid the
 * smaller group's error on some days (Nov 29: whole G2 passed with two-way +0.84 off), and
 * the smaller group's error sank the larger on others (Nov 26, 30, Dec 1: whole G2 failed
 * and 1,500 to 2,200 well-priced three-or-more decisions went ungraded).
 *
 * WHAT. Each group meets the unchanged bar ALONE (all decisions and again with its own most
 * frequent person excluded, n >= 60) or is NOT GRADED. G2's verdict, which the flag rule and
 * the pooled section read, is PASS only when at least one group passed alone, and the G2
 * rows then hold the passing groups' decisions only, under the same row keys. The whole-G2
 * figure is still printed, for information; it decides nothing. Without the chips-in truth
 * (a read that did not select it) G2 is one group on the showdown sample, as before.
 *
 * NOT SHIPPED (measured the same day, see the changelog): pricing people on MEASURED ranges
 * fitted from the chips-in truth of earlier windows. It bought one window in seven for
 * three-or-more, did not cure two-way, and stored range data derived from never-shown cards.
 */
export const G2_GROUPS = ['two-way', 'three or more'] as const;
/** The G2 groups that passed on their own; null = G2 is not split (no chips-in truth). */
export function gradedG2Groups(validation: readonly RangeValidation[]): Set<string> | null {
  const g2 = validation.find((v) => v.group === 'G2 preflop_r1');
  if (!g2?.groups) return null;
  return new Set(g2.groups.filter((g) => g.verdict === 'PASS').map((g) => g.key));
}
/** What the declared bar says of one sample's own checks (the whole-G2 row, shown for information). */
function ownVerdict(v: RangeValidationVerdict): RangeValidationVerdict['verdict'] {
  const e = v.excludingTopPerson;
  return v.all.n < RANGE_GRADE.validation.minN
    ? 'INCONCLUSIVE'
    : v.all.v1 && v.all.v2 && (e === null || (e.v1 && e.v2))
      ? 'PASS'
      : 'FAIL';
}

/**
 * How many players were in the pot when the Horse decided (2026-12-01). A preflop decision
 * is priced as "continue and realise ALL of your equity, no betting after": against one
 * opponent almost any hand getting 2 to 1 then prices as a losing fold, and against several
 * the same fold prices as right. The sign of a G2 fold row follows this split, not the person
 * (measured on plo4 tournaments over 11 days: two-way +1.00 +/- 0.07 bb, three or more
 * -1.06 +/- 0.09). So G2's validation gap and its roll-up are also printed by this split.
 */
export const playersInPot = (d: Pick<GradedDecision, 'headsUp'>): 'two-way' | 'three or more' =>
  d.headsUp ? 'two-way' : 'three or more';
const gameFamily = (d: Pick<GradedDecision, 'game'>): "Hold'em" | 'PLO' =>
  d.game === 'nlh' ? "Hold'em" : 'PLO';

/** Game family, cash or tournament, street: the G1 information split (2026-12-05). */
const spotKey = (d: Pick<GradedDecision, 'game' | 'pool' | 'street'>): string =>
  `${gameFamily(d)}, ${d.pool === 'tournament' ? 'tournament' : 'cash'}, ${d.street === 'preflop' ? 'preflop (closes the betting)' : d.street}`;

/**
 * G1 IS DECIDED PER GAME (2026-12-05; criteria declared before the branch was run on the
 * eight evidence windows, sha256 in the changelog).
 *
 * WHY. G1 was validated as ONE group: one gap, one bar. PLO cash pots are several times the
 * size of every other game's, so they set the whole group's standard error: the bar (2 SE)
 * was 2 to 6 bb while a Hold'em or tournament part of the same day had an SE of 0.3 to 1 bb.
 * A real range error there could sit inside the bar unseen. And when PLO cash failed (the
 * river error against one person on Nov 22 and 23) it switched off the grading of every
 * other game for the day.
 *
 * WHAT. The same move as G2_GROUPS: each part meets the unchanged bar ALONE (n >= 60 on the
 * chips-in truth, all decisions and again with its own most frequent person excluded) or is
 * NOT GRADED for the day with the reason, and its decisions then carry no flag, no watch and
 * no place in the pooled rows; the other parts are graded. A part with too few decisions is
 * never a pass by smallness. The whole-G1 figure is still computed and printed, for
 * information; it is not the verdict.
 *
 * MORE PARTS, MORE CHANCES TO FAIL BY CHANCE. The bar is NOT widened for that. The report
 * says how many parts were checked and how many chance failures a week that implies
 * (validationPartsNote), so a reader can weigh one part's failure on one day.
 *
 * PRIVACY. A part's figures are aggregates of the validation totals, as the group's are. A
 * check of fewer than TRUTH_SPLIT_MIN_N decisions keeps its figures out of the report.
 */
export const G1_PARTS = [
  "Hold'em cash",
  "Hold'em tournament",
  'PLO cash',
  'PLO tournament',
] as const;
export type G1Part = (typeof G1_PARTS)[number];
/** The G1 part of a decision: its game family, and cash or tournament. */
export const g1PartOf = (d: Pick<GradedDecision, 'game' | 'pool'>): G1Part =>
  `${gameFamily(d)} ${d.pool === 'tournament' ? 'tournament' : 'cash'}` as G1Part;
/** The G1 parts that passed on their own; null = G1 is not split (no chips-in truth, or an earlier report). */
export function gradedG1Parts(validation: readonly RangeValidation[]): Set<string> | null {
  const g1 = validation.find((v) => v.group === 'G1 postflop + preflop_closing');
  if (!g1?.parts) return null;
  return new Set(g1.parts.filter((p) => p.verdict === 'PASS').map((p) => p.key));
}
/**
 * Is this group graded (its rows tested, flagged and pooled)? The one reader of that
 * question. G1 with parts answers by `partsVerdict`; G2 (whose `verdict` already is its
 * groups' own) and every report written before the parts answer by `verdict`.
 */
export function rangeGroupGraded(
  v: Pick<RangeValidation, 'verdict' | 'parts' | 'partsVerdict'> | null | undefined
): boolean {
  if (!v) return false;
  return (v.parts ? v.partsVerdict : v.verdict) === 'PASS';
}
/** The share of checks a correct range model still puts beyond 2 SE by chance (two-sided normal). */
export const CHANCE_BEYOND_2SE = 0.0455;
/**
 * How many parts the day's validation decided, and how many of them a week of daily reports
 * is expected to fail BY CHANCE at the 2 SE bar with a range model that is right. `low`
 * counts one chance per part and day; `high` counts the part's two checks (all decisions,
 * and without its most frequent person) as if they were independent. The truth is between.
 */
export function validationPartsNote(validation: readonly RangeValidation[]): {
  split: boolean;
  checked: number;
  notEnough: number;
  perWeekLow: number;
  perWeekHigh: number;
} {
  const minN = RANGE_GRADE.validation.minN;
  let checked = 0;
  let notEnough = 0;
  for (const v of validation)
    for (const p of v.parts ?? v.groups ?? [v]) {
      if (p.all.n >= minN) checked += 1;
      else if (p.all.n > 0) notEnough += 1;
    }
  const p = CHANCE_BEYOND_2SE;
  return {
    split: validation.some((v) => v.parts || v.groups),
    checked,
    notEnough,
    perWeekLow: checked * 7 * p,
    perWeekHigh: checked * 7 * (1 - (1 - p) * (1 - p)),
  };
}
/** A check of fewer than TRUTH_SPLIT_MIN_N decisions leaves the report without its real-card figures. */
function floorCheck(c: RangeValidationCheck): RangeValidationCheck {
  if (c.n >= TRUTH_SPLIT_MIN_N) return c;
  return {
    n: c.n,
    nSign: 0,
    signAgreement: null,
    meanRange: 0,
    meanReal: 0,
    diff: 0,
    seDiff: null,
    meanAbsReal: 0,
    v1: c.v1,
    v2: c.v2,
    withheld: true,
  };
}

type RealOf = (d: RangeGradedDecision) => number | null | undefined;
const showdownReal: RealOf = (d) => d.realLossBb;
const chipsInReal: RealOf = (d) => d.realLossChipsInBb;

function validationCheck(
  ds: readonly RangeGradedDecision[],
  realOf: RealOf = showdownReal
): RangeValidationCheck {
  const V = RANGE_GRADE.validation;
  const n = ds.length;
  const real = (d: RangeGradedDecision) => realOf(d) as number;
  const signRows = ds.filter((d) => Math.abs(real(d)) >= V.signMinAbsBb);
  const agree = signRows.filter((d) => Math.sign(d.rangeLossBb!) === Math.sign(real(d)));
  const meanRange = n ? ds.reduce((t, d) => t + d.rangeLossBb!, 0) / n : 0;
  const meanReal = n ? ds.reduce((t, d) => t + real(d), 0) / n : 0;
  const meanAbsReal = n ? ds.reduce((t, d) => t + Math.abs(real(d)), 0) / n : 0;
  const diffStat = clusteredStat(
    ds.map((d) => ({ cluster: d.base.hand, x: d.rangeLossBb! - real(d) }))
  );
  const diff = meanRange - meanReal;
  const signAgreement = signRows.length ? agree.length / signRows.length : null;
  return {
    n,
    nSign: signRows.length,
    signAgreement,
    meanRange,
    meanReal,
    diff,
    seDiff: diffStat.se,
    meanAbsReal,
    v1: signAgreement !== null && signAgreement >= V.signAgreement,
    v2:
      diffStat.se !== null &&
      Math.abs(diff) <= V.seMultiple * diffStat.se &&
      Math.abs(diff) <= V.relTolerance * meanAbsReal,
  };
}

/** The declared validation bar, per group, on decisions where every live opponent's real cards are known. */
export function validateRangeGrade(decisions: readonly RangeGradedDecision[]): RangeValidation[] {
  const groups: Array<[RangeValidation['group'], (d: RangeGradedDecision) => boolean]> = [
    ['G1 postflop + preflop_closing', (d) => d.family !== 'preflop_r1'],
    ['G2 preflop_r1', (d) => d.family === 'preflop_r1'],
  ];
  // ONE bar for every sample: the declared thresholds, on all validation decisions and again
  // with the sample's own most frequent person excluded.
  const judge = (
    inGroup: (d: RangeGradedDecision) => boolean,
    realOf: RealOf
  ): RangeValidationVerdict => {
    const ds = decisions.filter((d) => {
      const real = realOf(d);
      return inGroup(d) && d.rangeLossBb !== null && real !== null && real !== undefined;
    });
    const all = validationCheck(ds, realOf);
    const top = mostFrequentPerson(ds.map((d) => ({ ...d.base, lossBb: 0 })));
    const excl = top
      ? validationCheck(
          ds.filter((d) => !d.base.persons.includes(top.alias)),
          realOf
        )
      : null;
    const verdict: RangeValidation['verdict'] =
      all.n < RANGE_GRADE.validation.minN
        ? 'INCONCLUSIVE'
        : all.v1 && all.v2 && (excl === null || (excl.v1 && excl.v2))
          ? 'PASS'
          : 'FAIL';
    return { all, topPerson: top?.alias ?? null, excludingTopPerson: excl, verdict };
  };
  return groups.map(([group, inGroup]) => {
    const showdown = judge(inGroup, showdownReal);
    // Each group is judged on the unselected chips-in truth wherever the read selected it
    // (G2_TRUTH; G1_TRUTH from 2026-12-05); the showdown-only figure rides beside it and
    // decides nothing.
    const chipsInRead = decisions.some((d) => inGroup(d) && d.realLossChipsInBb !== undefined);
    const realOf = chipsInRead ? chipsInReal : showdownReal;
    const rangeGraded = decisions.filter((d) => inGroup(d) && d.rangeLossBb !== null);
    const missed = (why: ChipsInMiss) => rangeGraded.filter((d) => d.chipsInMiss === why).length;
    const onTruth = rangeGraded.filter((d) => chipsInReal(d) != null);
    const coverage = {
      rangeGraded: rangeGraded.length,
      onTruth: onTruth.length,
      personNotInPot: missed('person_not_in_pot'),
      cardNotStored: missed('card_not_stored'),
      horseCardsMissing: missed('horse_cards_missing'),
    };
    if (chipsInRead && group !== 'G2 preflop_r1') {
      // G1 on the chips-in truth, decided per game (G1_PARTS): each part alone, the same bar.
      // The whole-group figure keeps its keys and is information; so is the split by street.
      const parts = G1_PARTS.map((key) => {
        const mine = (d: RangeGradedDecision) => inGroup(d) && g1PartOf(d.base) === key;
        const own = judge(mine, chipsInReal);
        return {
          key,
          decisions: decisions.filter((d) => mine(d) && d.rangeLossBb !== null).length,
          ...own,
          all: floorCheck(own.all),
          excludingTopPerson: own.excludingTopPerson && floorCheck(own.excludingTopPerson),
        };
      });
      const partsVerdict: RangeValidation['verdict'] = parts.some((p) => p.verdict === 'PASS')
        ? 'PASS'
        : parts.every((p) => p.verdict === 'INCONCLUSIVE')
          ? 'INCONCLUSIVE'
          : 'FAIL';
      const cells = new Map<string, RangeGradedDecision[]>();
      for (const d of onTruth) {
        const k = spotKey(d.base);
        (cells.get(k) ?? cells.set(k, []).get(k)!).push(d);
      }
      const shown = [...cells.entries()].filter(([, ds]) => ds.length >= TRUTH_SPLIT_MIN_N);
      return {
        group,
        ...judge(inGroup, chipsInReal),
        truth: 'chips_in',
        showdownOnly: showdown,
        coverage,
        bySpot: shown
          .map(([key, ds]) => ({ key, check: validationCheck(ds, chipsInReal) }))
          .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
        bySpotSmall: onTruth.length - shown.reduce((t, [, ds]) => t + ds.length, 0),
        parts,
        partsVerdict,
      };
    }
    const byPlayers =
      group === 'G2 preflop_r1'
        ? (["Hold'em", 'PLO'] as const).flatMap((fam) =>
            (['two-way', 'three or more'] as const).map((ways) => ({
              key: `${fam}, ${ways}`,
              check: validationCheck(
                decisions.filter((d) => {
                  const real = realOf(d);
                  return (
                    inGroup(d) &&
                    d.rangeLossBb !== null &&
                    real !== null &&
                    real !== undefined &&
                    gameFamily(d.base) === fam &&
                    playersInPot(d.base) === ways
                  );
                }),
                realOf
              ),
            }))
          )
        : undefined;
    if (chipsInRead) {
      const whole = judge(inGroup, chipsInReal);
      const split = G2_GROUPS.map((key) => {
        const mine = (d: RangeGradedDecision) => inGroup(d) && playersInPot(d.base) === key;
        return {
          key,
          decisions: decisions.filter((d) => mine(d) && d.rangeLossBb !== null).length,
          ...judge(mine, chipsInReal),
        };
      });
      // the same bar, each group alone: PASS when one passes, never on the whole alone
      const verdict: RangeValidation['verdict'] = split.some((g) => g.verdict === 'PASS')
        ? 'PASS'
        : split.every((g) => g.verdict === 'INCONCLUSIVE')
          ? 'INCONCLUSIVE'
          : 'FAIL';
      return {
        group,
        ...whole,
        verdict,
        truth: 'chips_in',
        showdownOnly: showdown,
        coverage,
        byPlayers,
        groups: split,
      };
    }
    return { group, ...showdown, truth: 'showdown', ...(byPlayers ? { byPlayers } : {}) };
  });
}

export const rangeRollupKey = (d: GradedDecision): string =>
  `${d.game} ${d.pool} | ${d.street} | ${d.action === 'bet' ? 'bet vs check' : d.action}`;

export interface RangeSection {
  criteriaSha256: string;
  decisions: number;
  graded: number;
  byFamily: Record<string, number>;
  ungraded: Record<string, number>;
  /** the daily grade's person_cards_not_shown and realised rows, and how many the range grade now prices */
  coverage: {
    unshown: { rows: number; graded: number; byFamily: Record<string, number> };
    realised: { rows: number; graded: number; byFamily: Record<string, number> };
  };
  validation: RangeValidation[];
  topPerson: { alias: string; n: number; share: number } | null;
  /** roll-up rows (game pool | street | action) on the range grade, per group, with and without the top person */
  rollupG1: ClassRow[];
  rollupG1ExcludingTopPerson: ClassRow[];
  rollupG2: ClassRow[];
  rollupG2ExcludingTopPerson: ClassRow[];
  /** every range-graded decision of the group in one row, with and without the top person */
  overall: ClassRow[];
  /** range-graded decisions per person (2026-11-29; absent in reports written before) */
  people?: Record<string, number>;
  /**
   * The G2 roll-up rows again, each split by players in the pot (2026-12-01; absent in
   * reports written before). For reading only: no flag is taken on these rows.
   */
  rollupG2ByPlayers?: Array<{ key: string } & Pick<Stat, 'n' | 'clusters' | 'mean' | 'se'>>;
}

export function rangeSection(decisions: readonly RangeGradedDecision[]): RangeSection {
  const count = (
    xs: readonly RangeGradedDecision[],
    key: (d: RangeGradedDecision) => string | null
  ) => {
    const m: Record<string, number> = {};
    for (const d of xs) {
      const k = key(d);
      if (k) m[k] = (m[k] ?? 0) + 1;
    }
    return m;
  };
  const graded = decisions.filter((d) => d.rangeLossBb !== null);
  const cover = (pick: (d: RangeGradedDecision) => boolean) => {
    const rows = decisions.filter(pick);
    const g = rows.filter((d) => d.rangeLossBb !== null);
    return { rows: rows.length, graded: g.length, byFamily: count(g, (d) => d.family) };
  };
  const asGraded = (xs: readonly RangeGradedDecision[]): GradedDecision[] =>
    xs.map((d) => ({ ...d.base, lossBb: d.rangeLossBb, basis: null }));
  const all = asGraded(graded);
  const top = mostFrequentPerson(all);
  const validation = validateRangeGrade(decisions);
  // G1_PARTS: a part that did not pass alone is not in the G1 rows. When no part passed, the
  // rows keep every decision and are all marked "not graded" (the same rule as G2 below).
  const passedG1 = gradedG1Parts(validation);
  const inG1Rows = (d: RangeGradedDecision) =>
    passedG1 === null || passedG1.size === 0 || passedG1.has(g1PartOf(d.base));
  const g1 = asGraded(graded.filter((d) => d.family !== 'preflop_r1' && inG1Rows(d)));
  // G2_GROUPS: a group that failed alone is not in the G2 rows. When no group passed, the
  // rows keep every decision and are all marked "not graded", as before.
  const passed = gradedG2Groups(validation);
  const inG2Rows = (d: RangeGradedDecision) =>
    passed === null || passed.size === 0 || passed.has(playersInPot(d.base));
  const g2 = asGraded(graded.filter((d) => d.family === 'preflop_r1' && inG2Rows(d)));
  const drop = (xs: GradedDecision[]) =>
    top ? xs.filter((d) => !d.persons.includes(top.alias)) : xs;
  return {
    criteriaSha256: RANGE_GRADE.criteriaSha256,
    decisions: decisions.length,
    graded: graded.length,
    byFamily: count(graded, (d) => d.family),
    ungraded: count(decisions, (d) => d.ungraded),
    coverage: {
      unshown: cover((d) => d.base.ungraded === 'person_cards_not_shown'),
      realised: cover((d) => d.base.basis === 'realised'),
    },
    validation,
    topPerson: top,
    rollupG1: classTable(g1, rangeRollupKey, true),
    rollupG1ExcludingTopPerson: classTable(drop(g1), rangeRollupKey),
    rollupG2: classTable(g2, rangeRollupKey, true),
    rollupG2ExcludingTopPerson: classTable(drop(g2), rangeRollupKey),
    overall: [
      ...classTable(g1, () => 'ALL G1 (postflop + preflop_closing)', true),
      ...classTable(drop(g1), () => 'ALL G1, most frequent person excluded'),
      ...classTable(g2, () => 'ALL G2 (preflop_r1)', true),
      ...classTable(drop(g2), () => 'ALL G2, most frequent person excluded'),
    ],
    people: personCounts(all),
    rollupG2ByPlayers: byPlayersRows(asGraded(graded.filter((d) => d.family === 'preflop_r1'))),
  };
}

function byPlayersRows(
  g2: readonly GradedDecision[]
): NonNullable<RangeSection['rollupG2ByPlayers']> {
  const groups = new Map<string, GradedDecision[]>();
  for (const d of g2) {
    const k = `${rangeRollupKey(d)} | ${playersInPot(d)}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(d);
  }
  return [...groups.entries()]
    .map(([key, ds]) => {
      const st = clusteredStat(ds.map((d) => ({ cluster: d.hand, x: d.lossBb as number })));
      return { key, n: st.n, clusters: st.clusters, mean: st.mean, se: st.se };
    })
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

const mark2 = (r: ClassRow, groupTrusted = true): string =>
  !groupTrusted
    ? 'not graded'
    : r.onePerson
      ? 'one person'
      : r.flagged
        ? r.flaggedBy === 'repeat'
          ? 'FLAGGED (repeat day)'
          : 'FLAGGED'
        : r.watch
          ? r.mean - 2 * (r.se as number) > 0
            ? 'watch >2 SE'
            : 'watch >1 SE'
          : '';

/** The range-grade section, rendered after the real-card report (which it does not change). */
export function renderRangeSection(s: RangeSection): string[] {
  const L: string[] = [];
  const f = (x: number) => (x >= 0 ? '+' : '') + x.toFixed(2);
  L.push(
    '## Range grade: every decision on public information (separate from the real-card grade above)',
    ''
  );
  L.push(
    `Criteria declared before the run (sha256 ${s.criteriaSha256.slice(0, 16)}…). Each live opponent holds a range built from the public action line and the board (no real card read); EV of the decision against its passive alternative at realisation 1. Sign: + = the Horse lost.`,
    ''
  );
  L.push(
    `Decisions: ${s.decisions}; range-graded ${s.graded} (${
      Object.entries(s.byFamily)
        .map(([k, n]) => `${k} ${n}`)
        .join(', ') || 'none'
    }); ungraded ${
      Object.entries(s.ungraded)
        .map(([k, n]) => `${k} ${n}`)
        .join(', ') || 'none'
    }.`
  );
  const c = s.coverage;
  L.push(
    `Coverage: person cards never shown ${c.unshown.graded} of ${c.unshown.rows} now graded (${
      Object.entries(c.unshown.byFamily)
        .map(([k, n]) => `${k} ${n}`)
        .join(', ') || 'none'
    }); "result against a fold" rows ${c.realised.graded} of ${c.realised.rows} now priced as EV of the decision (${
      Object.entries(c.realised.byFamily)
        .map(([k, n]) => `${k} ${n}`)
        .join(', ') || 'none'
    }).`,
    ''
  );
  L.push('### Validation against real cards (declared bar)', '');
  const note = validationPartsNote(s.validation);
  if (note.split)
    L.push(
      `Parts checked today: ${note.checked}, each ALONE against the same bar${note.notEnough ? ` (${note.notEnough} more had decisions but fewer than the declared ${RANGE_GRADE.validation.minN}: not graded today, never a pass by smallness)` : ''}. The bar is NOT widened for the number of parts. With a range model that is right, about 1 check in 22 (${(100 * CHANCE_BEYOND_2SE).toFixed(1)}%) still lands beyond 2 SE by chance, so ${note.checked} parts are expected to give about ${note.perWeekLow.toFixed(1)} chance failures per seven daily reports, and up to ${note.perWeekHigh.toFixed(1)} because each part is checked twice (all its decisions, and again without its most frequent person). Weigh one part's failure on one day against that; a part that fails on repeated days, or by a wide margin, is not chance.`,
      ''
    );
  L.push(
    '| group | n | sign n (abs real >= 1 bb) | sign agreement | mean range | mean real | diff | SE diff | mean abs real | V1 | V2 | excl. top: n, sign, diff, V1, V2 | verdict |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|'
  );
  const rows: Array<[string, RangeValidationVerdict]> = [];
  for (const v of s.validation) {
    rows.push([
      v.truth === 'chips_in'
        ? `${v.group} (chips-in cards${v.parts ? ', all, information: not the verdict' : v.groups ? ', all, information' : ', decides'})`
        : v.group,
      v.groups ? { ...v, verdict: ownVerdict(v) } : v,
    ]);
    if (v.showdownOnly) rows.push([`${v.group} (showdown only, comparison)`, v.showdownOnly]);
  }
  for (const v of s.validation)
    for (const g of v.parts ?? v.groups ?? [])
      if (g.decisions > 0) rows.push([`${v.group}, ${g.key} ALONE (decides)`, g]);
  const under = `under ${TRUTH_SPLIT_MIN_N}: not shown`;
  for (const [group, v] of rows) {
    const a = v.all;
    const e = v.excludingTopPerson;
    if (a.withheld) {
      L.push(
        `| ${group} | ${a.n} | ${under} | - | - | - | - | - | - | - | - | - | **${v.verdict}** |`
      );
      continue;
    }
    L.push(
      `| ${group} | ${a.n} | ${a.nSign} | ${a.signAgreement === null ? 'n/a' : pct(a.signAgreement)} | ${f(a.meanRange)} | ${f(a.meanReal)} | ${f(a.diff)} | ${se(a.seDiff)} | ${a.meanAbsReal.toFixed(2)} | ${a.v1 ? 'pass' : 'fail'} | ${a.v2 ? 'pass' : 'fail'} | ${e ? (e.withheld ? `${e.n}, ${under}, ${e.v1 ? 'pass' : 'fail'}, ${e.v2 ? 'pass' : 'fail'}` : `${e.n}, ${e.signAgreement === null ? 'n/a' : pct(e.signAgreement)}, ${f(e.diff)}, ${e.v1 ? 'pass' : 'fail'}, ${e.v2 ? 'pass' : 'fail'}`) : '-'} | **${v.verdict}** |`
    );
  }
  L.push('');
  const g2 = s.validation.find((v) => v.group.startsWith('G2'));
  if (g2?.truth === 'chips_in')
    L.push(
      `G2 is judged on the two rows marked "ALONE", on the chips-in cards: the ${g2.all.n} of its ${s.byFamily.preflop_r1 ?? 0} range-graded decisions where every live person already had chips in the pot when the Horse decided, priced on the cards the hand facts store for those chips, whether or not the person later folded. Nothing after the decision selects that sample. The bar is the same one (V1 sign agreement, V2 mean gap, all decisions and again without the most frequent person). The "showdown only" row is the earlier sample (cards shown at showdown, selected toward holdings that went on); it is printed for comparison and decides nothing. Those stored cards are read for these validation totals only: no decision is graded on them and none is printed.`,
      ''
    );
  const g1 = s.validation.find((v) => v.group.startsWith('G1'));
  if (g1?.truth === 'chips_in')
    L.push(
      `G1 is judged per game, on the rows marked "ALONE" (${G1_PARTS.join(', ')}; a game with no decision today has no row), on the chips-in cards: the ${g1.all.n} of its ${g1.coverage?.rangeGraded ?? 0} range-graded decisions where every live person already had chips in the pot when the Horse decided, priced on the cards the hand facts store for those chips, whether or not the person later folded. Whether a decision is in that sample is fixed by the public line at the node; nothing after the decision selects it. Each game meets the same bar alone or is not graded today; a game's big pots can no longer hide another game's error, and one game's failure no longer switches off the others. The row marked "all, information: not the verdict" is the whole of G1 under one bar, as it was judged before; it decides nothing. The "showdown only" row is the earlier sample (cards shown at showdown, or a heads-up all-in), selected by what happened after the decision; it is printed for comparison and decides nothing. Those stored cards are read for these validation totals only: no decision is graded on them and none is printed.`,
      ''
    );
  const left = s.validation.filter((v) => v.truth === 'chips_in' && v.coverage);
  if (left.length)
    L.push(
      ...left.map((v) => {
        const c = v.coverage!;
        const out = c.rangeGraded - c.onTruth;
        return `- ${v.group.split(' ')[0]} validation sample: ${c.onTruth} of ${c.rangeGraded} range-graded decisions (${c.rangeGraded ? `${((100 * c.onTruth) / c.rangeGraded).toFixed(1)}%` : 'n/a'}). Left out ${out}: ${c.personNotInPot} where a live person had no chips in the pot yet at the node (that person's cards would exist only if he went on to pay, so the decision cannot be priced on real cards without selecting on what came after), ${c.cardNotStored} where a person had chips in and no card is stored, ${c.horseCardsMissing} where a Horse's kept cards are missing.`;
      }),
      ''
    );
  if (g1?.bySpot?.length) {
    L.push(
      '#### G1 validation gap by game, cash or tournament, and street (information; the verdict is the table above)',
      '',
      '| split | n | sign agreement | mean range | mean real | diff | SE diff | mean abs real |',
      '|---|---|---|---|---|---|---|---|'
    );
    for (const { key, check: c } of g1.bySpot)
      L.push(
        `| ${key} | ${c.n} | ${c.signAgreement === null ? 'n/a' : pct(c.signAgreement)} | ${f(c.meanRange)} | ${f(c.meanReal)} | ${f(c.diff)} | ${se(c.seDiff)} | ${c.meanAbsReal.toFixed(2)} |`
      );
    L.push(
      '',
      `A split with fewer than ${TRUTH_SPLIT_MIN_N} decisions is not shown (${g1.bySpotSmall ?? 0} decisions sit in such splits). Both columns price the decision the same way (no betting after it), so this gap shows only whether the RANGE is right.`,
      ''
    );
  }
  if (g2?.byPlayers?.some((r) => r.check.n > 0)) {
    L.push(
      '#### G2 validation gap by players in the pot when the Horse decided (information; the verdict is the table above)',
      '',
      '| split | n | sign agreement | mean range | mean real | diff | SE diff | mean abs real |',
      '|---|---|---|---|---|---|---|---|'
    );
    for (const { key, check: c } of g2.byPlayers)
      if (c.n > 0)
        L.push(
          `| ${key} | ${c.n} | ${c.signAgreement === null ? 'n/a' : pct(c.signAgreement)} | ${f(c.meanRange)} | ${f(c.meanReal)} | ${f(c.diff)} | ${se(c.seDiff)} | ${c.meanAbsReal.toFixed(2)} |`
        );
    L.push(
      '',
      'Both columns price the decision the same way (continue and realise all of the equity, no betting after), so this gap shows only whether the RANGE is right. It cannot show whether that pricing is right.',
      ''
    );
  }
  const trusted = (g: string) => rangeGroupGraded(s.validation.find((v) => v.group.startsWith(g)));
  // A group that did not pass is NOT GRADED: say plainly which check missed and by how much,
  // and carry no flag for it below (2026-11-27: G2 was printed with FLAGGED marks under a
  // "not trusted" heading, and its miss was only readable by working the table).
  type Judged = RangeValidationVerdict & {
    label: string;
    n: number;
    truth?: string;
    showdownOnly?: RangeValidationVerdict;
  };
  const judged: Judged[] = [];
  for (const v of s.validation) {
    const name = v.group.split(' ')[0];
    if (v.parts) {
      // G1_PARTS: each game stands or falls alone; a game with no decision today is not named
      const present = v.parts.filter((p) => p.decisions > 0);
      for (const p of present)
        judged.push({ ...p, label: `${v.group}, ${p.key}`, n: p.decisions, truth: v.truth });
      const ok = present.filter((p) => p.verdict === 'PASS');
      const held = ok.reduce((t, p) => t + p.decisions, 0);
      const of = present.reduce((t, p) => t + p.decisions, 0);
      const lead = 'G1 is decided per game, each validated alone under the same bar.';
      if (!present.length) L.push(`${lead} No game had a G1 decision today.`, '');
      else if (ok.length === present.length)
        L.push(
          `${lead} Every game with decisions today passed (${ok.map((p) => p.key).join(', ')}).`,
          ''
        );
      else if (ok.length)
        L.push(
          `${lead} Passed: **${ok.map((p) => p.key).join(', ')}**. The G1 rows below hold those decisions only (${held} of ${of} range-graded G1 decisions).`,
          ''
        );
      else L.push(`${lead} None passed: no G1 row is graded.`, '');
    } else if (v.groups) {
      // each group stands or falls alone
      for (const g of v.groups)
        judged.push({ ...g, label: `${v.group}, ${g.key}`, n: g.decisions, truth: v.truth });
      const ok = v.groups.filter((g) => g.verdict === 'PASS').map((g) => g.key);
      if (ok.length === 1)
        L.push(
          `G2 is two groups, each validated alone under the same bar. Only **${ok[0]}** passed: the G2 rows below hold the ${ok[0]} decisions only.`,
          ''
        );
      else if (ok.length === 2)
        L.push('G2 is two groups, each validated alone under the same bar. Both passed.', '');
      else
        L.push(
          'G2 is two groups, each validated alone under the same bar. Neither passed: no G2 row is graded.',
          ''
        );
    } else
      judged.push({
        ...v,
        label: v.group,
        n: name === 'G2' ? (s.byFamily.preflop_r1 ?? 0) : s.graded - (s.byFamily.preflop_r1 ?? 0),
      });
  }
  for (const v of judged) {
    if (v.verdict === 'PASS') continue;
    const V = RANGE_GRADE.validation;
    const n = v.n;
    const misses: string[] = [];
    const why = (c: RangeValidationCheck, who: string) => {
      if (c.withheld) {
        if (!c.v1 || !c.v2)
          misses.push(
            `${who}: the check did not pass on the ${c.n} validation decisions left, and its figures are not shown (under ${TRUTH_SPLIT_MIN_N})`
          );
        return;
      }
      if (!c.v1)
        misses.push(
          `${who}: sign agreement ${c.signAgreement === null ? 'n/a' : pct(c.signAgreement)} is below ${pct(V.signAgreement)}`
        );
      if (!c.v2) {
        const bound = Math.min(
          c.seDiff === null ? Infinity : V.seMultiple * c.seDiff,
          V.relTolerance * c.meanAbsReal
        );
        misses.push(
          `${who}: the range grade's mean is ${f(c.diff)} bb per decision off the real-card mean, beyond the bar of ${Number.isFinite(bound) ? bound.toFixed(2) : 'n/a'} bb (the smaller of ${V.seMultiple} SE = ${c.seDiff === null ? 'n/a' : (V.seMultiple * c.seDiff).toFixed(2)} and ${pct(V.relTolerance)} of mean abs real = ${(V.relTolerance * c.meanAbsReal).toFixed(2)}), on ${c.n} validation decisions`
        );
      }
    };
    if (v.verdict === 'INCONCLUSIVE')
      misses.push(`only ${v.all.n} validation decisions, below the declared ${V.minN}`);
    else {
      why(v.all, 'all validation decisions');
      if (v.excludingTopPerson) why(v.excludingTopPerson, `${v.topPerson} excluded`);
    }
    const whyNot =
      v.truth === 'chips_in' && v.verdict === 'INCONCLUSIVE'
        ? 'The bar is unchanged. Too few decisions on the unselected sample (every live person had chips in before the Horse decided) to judge it today: that is neither a pass nor a finding against the range.'
        : v.truth === 'chips_in'
          ? `The bar is unchanged. This is the unselected sample (every live person had chips in before the Horse decided, priced on the stored chips-in cards), so the miss is range error, not showdown selection.${v.showdownOnly ? ` On the showdown-only sample the same bar reads ${v.showdownOnly.verdict} (gap ${f(v.showdownOnly.all.diff)} bb on ${v.showdownOnly.all.n} decisions).` : ''}`
          : `The bar is unchanged. Its only ground truth is a person's cards shown at showdown (folded and mucked cards are never stored), so the validation sample is selected toward holdings that went on; the criteria declare this, and with the cards that exist the grade cannot tell that selection apart from range error.`;
    L.push(
      `**${v.label} is NOT GRADED in this report (${v.verdict}).** ${n} of its range-graded decisions carry no flag below. Missed: ${misses.join('; ')}. ${whyNot}`,
      ''
    );
  }
  const table = (title: string, rows: readonly ClassRow[], groupTrusted: boolean) => {
    L.push(`### ${title}`, '');
    L.push('| row | n | hands | mean bb | SE | mark |', '|---|---|---|---|---|---|');
    const shown = rows.filter((r) => r.n >= FLAG_MIN_N || r.mean > 0);
    if (!shown.length) L.push('| none | - | - | - | - | - |');
    for (const r of [...shown].sort((x, y) => y.mean - x.mean))
      L.push(
        `| ${r.key.replaceAll(' | ', ' / ')} | ${r.n} | ${r.clusters} | ${f(r.mean)} | ${se(r.se)} | ${mark2(r, groupTrusted)} |`
      );
    L.push('');
  };
  const top = s.topPerson ? `${s.topPerson.alias} (${s.topPerson.n} of ${s.graded})` : 'none';
  L.push(
    '### Overall',
    '',
    '| row | n | hands | mean bb | SE | mark |',
    '|---|---|---|---|---|---|'
  );
  for (const r of s.overall)
    L.push(
      `| ${r.key} | ${r.n} | ${r.clusters} | ${f(r.mean)} | ${se(r.se)} | ${mark2(r, trusted(r.key.startsWith('ALL G2') ? 'G2' : 'G1'))} |`
    );
  L.push('');
  const t1 = trusted('G1');
  const t2 = trusted('G2');
  const untrusted = ' - NOT GRADED: validation did not pass, no flag';
  const g1Parts = g1?.parts?.filter((p) => p.decisions > 0) ?? [];
  const g1Ok = g1Parts.filter((p) => p.verdict === 'PASS').map((p) => p.key);
  const partial =
    t1 && g1Ok.length < g1Parts.length ? ` - the games that passed only: ${g1Ok.join(', ')}` : '';
  table(
    `G1 roll-up (rows with n >= 10 or a positive mean)${t1 ? partial : untrusted}`,
    s.rollupG1,
    t1
  );
  table(`G1 roll-up, most frequent person excluded: ${top}`, s.rollupG1ExcludingTopPerson, t1);
  table(`G2 preflop realisation-1 roll-up${t2 ? '' : untrusted}`, s.rollupG2, t2);
  table(`G2 roll-up, most frequent person excluded: ${top}`, s.rollupG2ExcludingTopPerson, t2);
  if (s.rollupG2ByPlayers?.length) {
    L.push(
      '### G2 roll-up by players in the pot (read a G2 row through this split; no flag is taken here)',
      '',
      'A preflop decision is priced as "continue and realise all of your equity, with no betting after". Against one opponent that prices almost any hand getting 2 to 1 as a losing fold; against several it prices the same fold as right. A G2 fold row whose sign follows this split is the pricing, not a Horse leak.',
      '',
      '| row | n | hands | mean bb | SE |',
      '|---|---|---|---|---|'
    );
    for (const r of s.rollupG2ByPlayers)
      if (r.n >= FLAG_MIN_N)
        L.push(
          `| ${r.key.replaceAll(' | ', ' / ')} | ${r.n} | ${r.clusters} | ${f(r.mean)} | ${se(r.se)} |`
        );
    L.push('');
  }
  return L;
}
