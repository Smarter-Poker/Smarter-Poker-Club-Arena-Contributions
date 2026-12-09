/**
 * PEOPLE'S FOLD TO A RAISE, MEASURED (PLO-OWNER lead-12 lane value, 2026-12-01; option
 * omahaRaiseFoldIsPeopleMeasured, default OFF, read `=== true`, scopable per game).
 *
 * WHY. Every Omaha raise price of the engine folds the bettor with the EQUILIBRIUM share: the flop raise price
 * (HorseOmahaFlopRaisePriced, X / (P + A + X)), the turn/river raise price (HorseOmahaPricedRules.omahaPricedRaise,
 * 1 - the price the raise lays him) and the sampled raise price (the fold to a bet times a fixed scale). People do not
 * fold like that (plo-lead7-01TLQer8/l12-value/out/p1-tables.md, 1,340 answers of people to postflop raises, Oct 27 to
 * Dec 1): heads-up flop 25.5% against an equilibrium 27.6% (single-raised pots 20.4% against 29.5%; 3-bet pots 31.3%
 * against 25.8%), heads-up turn 34.5% against 25.8%, heads-up river 42.9% against 24.3%, and each answerer of a
 * multiway raise 49% (flop), 58% (turn), 66% (river) against about 30%.
 *
 * WHAT IT IS. The fold share a raise buys from ONE answerer, read in the evidence order: the people cell of this raise
 * (game, street, heads-up or multiway, pot type, size over the pot raise, the answerer's position to the raiser),
 * each level shrunk toward its parent by OMAHA_PEOPLE_RAISE_FOLD_K pseudo-answers, the root (game and street) toward
 * the equilibrium share of THIS raise. His own fold-to-raise record, where a price reads one, is then shrunk toward
 * this figure by the price itself, as before. People's answers only: no Horse answer enters (law). Pure.
 */
// omahaPeopleTablesArePerPlayer: the table comes through the one door (the per-player one inside the option's frame)
import { omahaPeopleRaiseFoldCells } from './HorseOmahaPeopleTables.js';

export const OMAHA_PEOPLE_RAISE_FOLD_K = 20;

export type OmahaRaisePotType = 'L' | 'S' | 'R';

export interface OmahaPeopleRaiseFoldInput {
  variant: string;
  street: 'flop' | 'turn' | 'river';
  multiway: boolean;
  potType: OmahaRaisePotType;
  /** the raiser's added chips over the chips of the pot raise (his call plus the pot after it) */
  sizeShare: number;
  /** the raiser or this answerer is all in */
  allIn: boolean;
  /** the answerer acts after the raiser on later streets */
  answererInPosition: boolean;
  /** the equilibrium fold share of this raise for this answerer (the anchor of the root cell) */
  equilibrium: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** The pot type from the public preflop raise count (0 limped, 1 single-raised, 2 or more 3-bet+). */
export function omahaRaisePotTypeOf(preflopRaises: number): OmahaRaisePotType {
  return preflopRaises <= 0 ? 'L' : preflopRaises === 1 ? 'S' : 'R';
}

export function omahaPeopleRaiseSizeBucket(sizeShare: number, allIn: boolean): string {
  if (allIn) return 'allin';
  return sizeShare < 0.7 ? 'small' : sizeShare < 0.85 ? 'mid' : 'pot';
}

/** People's measured fold share for this raise and answerer, and the answers behind its deepest populated cell. */
export function omahaPeopleRaiseFold(
  i: OmahaPeopleRaiseFoldInput
): { fold: number; n: number } | null {
  const variant = String(i.variant ?? '').toLowerCase();
  if (variant !== 'plo4' && variant !== 'plo5') return null;
  if (!Number.isFinite(i.equilibrium) || !Number.isFinite(i.sizeShare)) return null;
  const keys = [
    variant,
    i.street,
    i.multiway ? 'MW' : 'HU',
    i.potType,
    omahaPeopleRaiseSizeBucket(i.sizeShare, i.allIn),
    i.answererInPosition ? 'ip' : 'oop',
  ];
  let f = clamp(i.equilibrium, 0, 1);
  let n = 0;
  for (let L = 2; L <= keys.length; L++) {
    const c = omahaPeopleRaiseFoldCells()[keys.slice(0, L).join('|')];
    if (!c) break;
    f = (c[1] + OMAHA_PEOPLE_RAISE_FOLD_K * f) / (c[0] + OMAHA_PEOPLE_RAISE_FOLD_K);
    n = c[0];
  }
  return { fold: clamp(f, 0.01, 0.97), n };
}

/** The public preflop raise count of the hand (a raise, or an all-in that is a full raise). */
export function omahaPreflopRaisesOf(
  history: ReadonlyArray<{ stage?: unknown; action?: unknown; isFullRaise?: unknown }> | undefined
): number {
  return (history ?? []).filter(
    (a) =>
      String(a.stage) === 'preflop' &&
      (a.action === 'raise' || (a.action === 'all_in' && a.isFullRaise === true))
  ).length;
}

/** The Horse acts last after the flop among the players who can still act (the engine's own position rule). */
export function omahaHeroActsLastPostflop(
  heroSeat: number,
  dealerSeat: number | undefined,
  players: ReadonlyArray<{
    seat: number;
    is_folded?: boolean;
    is_sitting_out?: boolean;
    is_all_in?: boolean;
  }>
): boolean {
  if (dealerSeat === undefined) return false;
  const live = players
    .filter((p) => !p.is_folded && !p.is_sitting_out && !p.is_all_in)
    .map((p) => p.seat);
  if (live.length < 2 || !live.includes(heroSeat)) return false;
  const pos = (seat: number) => {
    const d = seat - dealerSeat;
    return d <= 0 ? d + 1024 : d;
  };
  const heroPos = pos(heroSeat);
  for (const s of live) if (pos(s) > heroPos) return false;
  return true;
}
