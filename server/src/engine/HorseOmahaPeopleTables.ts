/**
 * THE OMAHA PEOPLE TABLES, ONE DOOR (option omahaPeopleTablesArePerPlayer, default OFF; PLO lead-16 worker people-tables
 * 2026-12-08; docs/horse-option-authority.d/omahaPeopleTablesArePerPlayer.md).
 *
 * WHY. Every live Omaha people table (the facing-bet bettor cells and their hidden, river pot type, turn pot type and turn
 * line splits; people's fold to an opening bet heads-up and multiway; people's fold to a raise) was fitted by tallying
 * SPOTS into a cell, so a person counted in proportion to how often he played: PLO5 cash is 80-93% one person, and
 * every PLO5 cell was 60-89% his. The price every other person was charged was his.
 *
 * WHAT. This module is the only place the engine imports those tables. Each reader asks it for its table; it hands
 * back the live (pooled) table, or, inside a decision the option is on for (HorseLogic.decide opens the frame for a
 * PLO4/PLO5 cash decision in the option's game scope), the table of the same shape fitted PER PLAYER (each person
 * counted once, scripts/ops/people-per-player-fit-lib.mjs; *.perPlayer.data.ts). The readers' arithmetic is unchanged:
 * only the data differs. With the option off nothing opens the frame and every reader reads the live table exactly as
 * before. Law thePeopleTablesAreFittedPerPlayer: no engine file but this one imports a table; inside the frame no read
 * returns a pooled table; every served per-player row has its top player <= 1/3 and top three <= 2/3 of its weight.
 * Pure data selection: no identity, no draw, no clock.
 */
import { OMAHA_FACING_BET_PEOPLE_PRIOR_DATA } from './HorseOmahaFacingBetPeoplePrior.data.js';
import { OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER } from './HorseOmahaFacingBetPeoplePrior.perPlayer.data.js';
import { OMAHA_PEOPLE_PRIOR_HIDDEN_DATA } from './HorseOmahaPeoplePriorHidden.data.js';
import { OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER } from './HorseOmahaPeoplePriorHidden.perPlayer.data.js';
import { OMAHA_RIVER_POT_PRIOR_DATA } from './HorseOmahaRiverPotPrior.data.js';
import { OMAHA_RIVER_POT_PRIOR_PER_PLAYER } from './HorseOmahaRiverPotPrior.perPlayer.data.js';
import {
  OMAHA_TURN_POT_PAIRED_RIVER_DATA,
  OMAHA_TURN_POT_PRIOR_DATA,
} from './HorseOmahaTurnPotPrior.data.js';
import {
  OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER,
  OMAHA_TURN_POT_PRIOR_PER_PLAYER,
} from './HorseOmahaTurnPotPrior.perPlayer.data.js';
import { OMAHA_TURN_LINE_PEOPLE_PRIOR_DATA } from './HorseOmahaTurnLinePeoplePrior.data.js';
import { OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER } from './HorseOmahaTurnLinePeoplePrior.perPlayer.data.js';
import peopleFoldTables from './HorseOmahaPeopleFoldTables.json' with { type: 'json' };
import { OMAHA_PEOPLE_FOLD_PER_PLAYER } from './HorseOmahaPeopleFold.perPlayer.data.js';
import multiwayRiverFoldTables from './HorseOmahaMultiwayRiverFoldTables.json' with { type: 'json' };
import { OMAHA_MULTIWAY_RIVER_FOLD_PER_PLAYER } from './HorseOmahaMultiwayRiverFold.perPlayer.data.js';
import { OMAHA_PEOPLE_RAISE_FOLD_CELLS } from './HorseOmahaPeopleRaiseFold.data.js';
import { OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_CELLS } from './HorseOmahaPeopleRaiseFold.perPlayer.data.js';

/** One answer-table cell (fold tables): answers, folds, raises, eq = summed equilibrium fold of the bets answered. */
export interface OmahaPeopleAnswerCell {
  n: number;
  fold: number;
  raise: number;
  eq: number;
}

let perPlayerFrame = false;
/** Reads counted by kind while a probe is armed (the behaviour law's instrument; nothing else arms it). */
let probe: { pooled: number; perPlayer: number } | null = null;
const mark = (): boolean => {
  if (probe) {
    if (perPlayerFrame) probe.perPlayer++;
    else probe.pooled++;
  }
  return perPlayerFrame;
};

/** Whether the decision being made reads the per-player tables (the frame is open). */
export function omahaPeopleTablesArePerPlayerNow(): boolean {
  return perPlayerFrame;
}

/** Run `fn` with the per-player frame open (on) or closed (off); the previous state is put back. */
export function withOmahaPeopleTablesPerPlayer<T>(on: boolean, fn: () => T): T {
  const previous = perPlayerFrame;
  perPlayerFrame = on;
  try {
    return fn();
  } finally {
    perPlayerFrame = previous;
  }
}

/** The law's instrument: count every table read made inside `fn`, by kind (pooled / per player). */
export function countOmahaPeopleTableReads<T>(fn: () => T): {
  result: T;
  pooled: number;
  perPlayer: number;
} {
  const previous = probe;
  const counts = { pooled: 0, perPlayer: 0 };
  probe = counts;
  try {
    const result = fn();
    return { result, ...counts };
  } finally {
    probe = previous;
  }
}

export type OmahaFacingBetPeopleTable = typeof OMAHA_FACING_BET_PEOPLE_PRIOR_DATA;
export type OmahaPeoplePriorHiddenTable = typeof OMAHA_PEOPLE_PRIOR_HIDDEN_DATA;
export type OmahaRiverPotTable = typeof OMAHA_RIVER_POT_PRIOR_DATA;
export type OmahaTurnPotTable = typeof OMAHA_TURN_POT_PRIOR_DATA;
export type OmahaTurnPotPairedRiverTable = typeof OMAHA_TURN_POT_PAIRED_RIVER_DATA;
export type OmahaTurnLinePeopleTable = typeof OMAHA_TURN_LINE_PEOPLE_PRIOR_DATA;

/** The facing-bet people table (bluff, fold, nonTop20, flop, caller, riverRegions). */
export const omahaFacingBetPeopleTable = (): OmahaFacingBetPeopleTable =>
  mark()
    ? (OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER as unknown as OmahaFacingBetPeopleTable)
    : OMAHA_FACING_BET_PEOPLE_PRIOR_DATA;
/** The hidden-corrected split cells (omahaPeoplePriorCountsHiddenBets). */
export const omahaPeoplePriorHiddenTable = (): OmahaPeoplePriorHiddenTable =>
  mark() ? OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER : OMAHA_PEOPLE_PRIOR_HIDDEN_DATA;
/** The heads-up river bet cells by pot type (omahaRiverBetPriorIsPotTypeSplit). */
export const omahaRiverPotTable = (): OmahaRiverPotTable =>
  mark() ? OMAHA_RIVER_POT_PRIOR_PER_PLAYER : OMAHA_RIVER_POT_PRIOR_DATA;
/** The turn bet cells by pot type and flop line (omahaTurnBetPriorIsPotTypeSplit). */
export const omahaTurnPotTable = (): OmahaTurnPotTable =>
  mark() ? OMAHA_TURN_POT_PRIOR_PER_PLAYER : OMAHA_TURN_POT_PRIOR_DATA;
/** The river check-down after a called paired-turn bet (omahaTurnBetPriorIsPotTypeSplit). */
export const omahaTurnPotPairedRiverTable = (): OmahaTurnPotPairedRiverTable =>
  mark() ? OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER : OMAHA_TURN_POT_PAIRED_RIVER_DATA;
/** The turn cells by flop line (omahaTurnFacingBetPriorIsLineSplit). */
export const omahaTurnLinePeopleTable = (): OmahaTurnLinePeopleTable =>
  mark()
    ? (OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER as unknown as OmahaTurnLinePeopleTable)
    : OMAHA_TURN_LINE_PEOPLE_PRIOR_DATA;
const FOLD_LIVE = (peopleFoldTables as unknown as { cells: Record<string, OmahaPeopleAnswerCell> })
  .cells;
/** People's heads-up fold to an opening turn / river bet (HorseOmahaPeopleFold, V38's river cells). */
export const omahaPeopleFoldCells = (): Readonly<Record<string, OmahaPeopleAnswerCell>> =>
  mark() ? OMAHA_PEOPLE_FOLD_PER_PLAYER.cells : FOLD_LIVE;
const MW_LIVE = (
  multiwayRiverFoldTables as unknown as { cells: Record<string, OmahaPeopleAnswerCell> }
).cells;
/** People's multiway fold to an opening river bet (HorseOmahaMultiwayRiverBluff). */
export const omahaMultiwayRiverFoldCells = (): Readonly<Record<string, OmahaPeopleAnswerCell>> =>
  mark() ? OMAHA_MULTIWAY_RIVER_FOLD_PER_PLAYER.cells : MW_LIVE;
/** People's fold to a postflop raise (HorseOmahaPeopleRaiseFold). */
export const omahaPeopleRaiseFoldCells = (): Readonly<Record<string, readonly [number, number]>> =>
  mark() ? OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_CELLS : OMAHA_PEOPLE_RAISE_FOLD_CELLS;

/** The live table versions (unchanged readers report them). */
export const OMAHA_PEOPLE_FOLD_LIVE_VERSION: string = (peopleFoldTables as { version: string })
  .version;
export const OMAHA_MULTIWAY_RIVER_FOLD_LIVE_VERSION: string = (
  multiwayRiverFoldTables as { version: string }
).version;
