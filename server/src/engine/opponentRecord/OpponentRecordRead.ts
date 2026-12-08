/**
 * THE ONE OPPONENT RECORD: the accessor (option opponentRecordIsOnePerPlayer, default OFF; lane SEATJOIN 2026-12-05).
 *
 * One read for every decision worker, every table, every game: a pure function of the player's record (his three
 * family profiles' per-context sections) and the decision's context. A context he has never played is read from his
 * other contexts and games, each moved to this context by the population's measured offset (logit scale) and weighed
 * by the measured cross-context agreement, then shrunk to the population at the measured strength K: a prior, never
 * a reset. His own cell in this context then updates that prior. The answer carries its uncertainty (mean and sd of
 * a Beta posterior) and the evidence used per level, so no consumer needs a hand-count step.
 *
 * Pure: no IO, no clock, no random draw. Public counts only.
 */
import type { RecordStyleRead } from './OpponentRecordSections.js';
import type { RecordBetRows } from './RecordBetRead.js';
import type { HudFamily } from '../opponentHud/OpponentHudProfile.js';
import {
  RECORD_FIELDS,
  RECORD_FAST_HALF_LIFE_HANDS,
  RECORD_RING_HANDS,
  parseRecordCtxKey,
  recordCountersOf,
  recordCtxKey,
  type RecordRingEntry,
  type OpponentRecordSections,
  type RecordContext,
} from './OpponentRecordSections.js';
import type { ExploitCounters } from '../HorseOpponentExploit.js';
import type { WagerCells } from './OpponentWagerRead.js';

export const RECORD_STATS = {
  vpip: ['vpip', 'hands'],
  pfr: ['pfr', 'hands'],
  rfi: ['rfi', 'rfiOpp'],
  threeBet: ['threeBet', 'threeBetOpp'],
  foldTo3Bet: ['foldTo3Bet', 'foldTo3BetOpp'],
  betCheckedTo: ['betCheckedTo', 'betCheckedToOpp'],
  foldToBet: ['foldToBet', 'foldToBetOpp'],
  riverCall: ['riverCall', 'riverCallOpp'],
} as const satisfies Record<string, readonly [keyof ExploitCounters, keyof ExploitCounters]>;
export type RecordStat = keyof typeof RECORD_STATS;
export const RECORD_STAT_NAMES = Object.keys(RECORD_STATS) as RecordStat[];

export interface RecordReadContext extends RecordContext {
  family: HudFamily;
}
/** Population constants, fitted on people only on a window before any grade (scripts/opponent-record-fit.ts). */
export interface RecordReadConstants {
  version: string;
  /** population rate per statistic per family per context key (falls back to the family's 'any') */
  pop: Record<RecordStat, Partial<Record<HudFamily, Record<string, number>>>>;
  /** shrink strength (pseudo-opportunities) per statistic: the measured between-player spread */
  K: Record<RecordStat, number>;
  /** agreement of a player's deviation across contexts of the SAME family (0..1) and across families (0..1) */
  rhoContext: Record<RecordStat, number>;
  rhoGame: Record<RecordStat, number>;
  /**
   * SJ14 (tournaments read the same record): a cell of the OTHER mode (cash <-> tournament) carries at weight w and is
   * moved by the measured tournament-minus-cash logit offset. Absent for a statistic or family: the WIDE prior
   * (offset 0, w = MODE_CARRY_WIDE), because the fit was too thin there (BUILD.md step 4).
   */
  modeCarry?: Partial<
    Record<RecordStat, Partial<Record<HudFamily, { offset: number; w: number }>>>
  >;
}
/** SJ14 too thin: the cash record enters a tournament read (and back) at half its agreement, unmoved. */
export const MODE_CARRY_WIDE = 0.5;
export interface RecordStatRead {
  mean: number;
  sd: number;
  /** the posterior as evidence-equivalent counts [mean x e, e], e = his own opportunities + borrowed x agreement */
  post: [number, number];
  /** his recent play in this family, any context: the 8-hand decayed window of his latest hands [hits, opportunities] */
  fast: [number, number];
  /** opportunities in this exact context, in his other contexts of this family, in his other families */
  n: [number, number, number];
}
export type OpponentRecordRead = Record<RecordStat, RecordStatRead>;
/** The decision field (opponentRecordIsOnePerPlayer): every opponent's read for this decision's context. */
export interface OpponentRecordPacket {
  v: 1;
  ctx: RecordReadContext;
  /** the constants' fit version */
  constants: string;
  /** per opponent: his read, or null when his rows were not loaded (cold: counted, warmed) */
  opponents: Record<string, OpponentRecordRead | null>;
  /** R7/R8/R9: per loaded opponent, his own bet-read rows for this game (null: none in his record); absent for a
   *  cold opponent */
  bet?: Record<string, RecordBetRows | null>;
  /** R5: per loaded opponent, his style (aggression by street, river size buckets) for this context from his record;
   *  absent for a cold opponent */
  sty?: Record<string, RecordStyleRead>;
  /** AGGREAD v2 (opponentWagerFrequencyPricesTheCall): per loaded opponent, his wager cells in EVERY loaded game
   *  (frequency, called-and-resolved outcomes, folds to a raise); absent for a cold opponent */
  wag?: Record<string, Partial<Record<HudFamily, WagerCells>>>;
}

const logit = (p: number): number => {
  const q = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return Math.log(q / (1 - q));
};
const expit = (x: number): number => 1 / (1 + Math.exp(-x));

export function recordPopulationRate(
  c: RecordReadConstants,
  stat: RecordStat,
  family: HudFamily,
  ctxKey: string
): number {
  const f = c.pop[stat]?.[family];
  const v = f?.[ctxKey] ?? f?.['any'];
  return typeof v === 'number' && v > 0 && v < 1 ? v : 0.5;
}

/**
 * Read one player for one decision context. `profiles` holds whatever of his three family records is loaded
 * (absent = none on file). Deterministic in its inputs.
 */
export function opponentRecordRead(
  profiles: Partial<Record<HudFamily, OpponentRecordSections | undefined>>,
  ctx: RecordReadContext,
  c: RecordReadConstants
): OpponentRecordRead {
  const targetKey = recordCtxKey(ctx);
  const out = {} as OpponentRecordRead;
  // his latest hands in this family across every context, canonical order (time, then hand id)
  const famSec = profiles[ctx.family];
  const recent: RecordRingEntry[] = famSec
    ? (Object.keys(famSec.ctx).sort() as (keyof typeof famSec.ctx)[])
        .flatMap((k) => famSec.ctx[k]?.ring ?? [])
        .sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
        .slice(-RECORD_RING_HANDS)
    : [];
  for (const stat of RECORD_STAT_NAMES) {
    const [hitF, oppF] = RECORD_STATS[stat];
    const pTarget = recordPopulationRate(c, stat, ctx.family, targetKey);
    const K = c.K[stat];
    // Pool every OTHER cell, moved to this context by the population offset, weighted by agreement.
    let uSum = 0;
    let wSum = 0;
    let wDev = 0;
    let nCtx = 0;
    let nGame = 0;
    let own = { h: 0, n: 0 };
    for (const fam of Object.keys(profiles).sort() as HudFamily[]) {
      const sec = profiles[fam];
      if (!sec) continue;
      for (const key of Object.keys(sec.ctx).sort()) {
        if (!parseRecordCtxKey(key)) continue;
        const counters = recordCountersOf(sec.ctx[key as keyof typeof sec.ctx])?.life;
        if (!counters) continue;
        const n = counters[oppF];
        const h = Math.min(n, counters[hitF]);
        if (!(n > 0)) continue;
        if (fam === ctx.family && key === targetKey) {
          own = { h, n };
          continue;
        }
        const srcMode = parseRecordCtxKey(key)!.mode;
        // SJ14: a cell of the other mode carries at the mode weight, moved by the measured mode offset
        const mc =
          srcMode !== ctx.mode
            ? (c.modeCarry?.[stat]?.[fam] ?? { offset: 0, w: MODE_CARRY_WIDE })
            : { offset: 0, w: 1 };
        const rho = (fam === ctx.family ? c.rhoContext[stat] : c.rhoGame[stat]) * mc.w;
        if (!(rho > 0)) continue;
        const pSrc = recordPopulationRate(c, stat, fam, key);
        // his deviation from the population in that cell, shrunk at K, on the logit scale (plus the mode offset,
        // tournament minus cash, signed by the direction of the carry)
        const dev =
          logit((h + K * pSrc) / (n + K)) -
          logit(pSrc) +
          (srcMode === ctx.mode ? 0 : ctx.mode === 'tournament' ? mc.offset : -mc.offset);
        // his deviation carries over only as far as deviations agree across cells (rho: a regression slope)
        const u = (n / (n + K)) * n;
        uSum += u;
        wSum += rho * u;
        wDev += u * rho * dev;
        if (fam === ctx.family) nCtx += n;
        else nGame += n;
      }
    }
    // prior for this context: the population moved by his pooled deviation (no evidence: the population itself)
    const priorMean = uSum > 0 ? expit(logit(pTarget) + wDev / uSum) : pTarget;
    // prior strength: K pseudo-opportunities plus the borrowed evidence, already discounted by its agreement (rho)
    const strength = K + wSum;
    const a = priorMean * strength + own.h;
    const b = (1 - priorMean) * strength + (own.n - own.h);
    const mean = a / (a + b);
    const sd = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
    // the fast window: his latest hands anywhere in this family, newest weight 1, 8-hand half-life
    const hi = RECORD_FIELDS.indexOf(hitF);
    const ni = RECORD_FIELDS.indexOf(oppF);
    let fh = 0;
    let fn = 0;
    for (let r = 0; r < recent.length; r++) {
      const sparse = recent[recent.length - 1 - r]![2];
      const w = Math.pow(0.5, r / RECORD_FAST_HALF_LIFE_HANDS);
      for (let j = 0; j < sparse.length; j += 2) {
        if (sparse[j] === hi) fh += w * sparse[j + 1]!;
        if (sparse[j] === ni) fn += w * sparse[j + 1]!;
      }
    }
    // evidence-equivalent counts: his own opportunities plus the borrowed ones at their agreement, WITHOUT the K
    // population pseudo-counts (a player with no record carries 0 and every reader treats him as unread)
    const ev = own.n + wSum;
    out[stat] = {
      mean,
      sd,
      post: [mean * ev, ev],
      fast: [Math.min(fh, fn), fn],
      n: [own.n, nCtx, nGame],
    };
  }
  return out;
}
