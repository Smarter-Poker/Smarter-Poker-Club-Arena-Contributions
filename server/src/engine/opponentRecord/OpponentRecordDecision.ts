/**
 * THE ONE OPPONENT RECORD, read by a decision (opponentRecordIsOnePerPlayer, default OFF; lane SEATJOIN stage 2).
 *
 * The decision worker installs the request's record field (every opponent's read for this decision's context, built
 * on the engine main thread from the one store) and the exploit reads take their counters from it: the posterior as
 * counts (his own cell, his other contexts and games, people; prior pseudo-counts included) for every statistic, and
 * his latest hands in this family for the fast window. No worker-local opponent row, no table size or speed key, no
 * hand-count step: the counts carry their own uncertainty into the read's existing credibility test.
 * Pure state per decision; installed and cleared by the worker around each decision.
 */
import { freshExploitCounters, type ExploitCounters } from '../HorseOpponentExploit.js';
import {
  RECORD_STATS,
  RECORD_STAT_NAMES,
  type OpponentRecordPacket,
} from './OpponentRecordRead.js';
import type { RecordStyleRead } from './OpponentRecordSections.js';

import { omahaBetReadSetRecordRows, type OmahaBetReadRecordRows } from '../HorseOmahaBetRead.js';
import { holdemBetReadSetRecordRows, type HoldemBetReadRecordRows } from '../HorseHoldemBetRead.js';

let installed: OpponentRecordPacket | null = null;

/**
 * R7/R8/R9 (bar SJ13): the decision's bet reads take each covered opponent's OWN shown-wager rows from his one record
 * (lifetime, every worker), never from this worker's 72-hour store. A covered opponent with no rows in the record has
 * no own record (the read falls to people). Uncovered (cold, or no packet): the store's read, as before.
 */
function installBetRows(p: OpponentRecordPacket | null): void {
  if (!p?.bet) {
    omahaBetReadSetRecordRows(null);
    holdemBetReadSetRecordRows(null);
    return;
  }
  const o: Record<string, Record<string, unknown>> = {};
  const h: Record<string, number[] | null> = {};
  for (const [u, rows] of Object.entries(p.bet)) {
    const low = u.toLowerCase();
    o[low] = (rows?.o ?? {}) as Record<string, unknown>;
    h[low] = rows?.h ?? null;
  }
  omahaBetReadSetRecordRows(o as unknown as OmahaBetReadRecordRows);
  holdemBetReadSetRecordRows(h as HoldemBetReadRecordRows);
}

function validPacket(x: unknown): x is OpponentRecordPacket {
  if (!x || typeof x !== 'object') return false;
  const p = x as OpponentRecordPacket;
  return p.v === 1 && !!p.ctx && typeof p.opponents === 'object' && p.opponents !== null;
}
export function installDecisionRecord(packet: unknown): void {
  installed = validPacket(packet) ? packet : null;
  installBetRows(installed);
}
export function clearDecisionRecord(): void {
  installed = null;
  installBetRows(null);
}
/** AGGREAD v2: his wager cells in every loaded game from the decision's record field; undefined when the field is
 *  absent or he is cold (the read is then people's). */
export function recordWagerCellsOf(
  userId: string
): NonNullable<OpponentRecordPacket['wag']>[string] | undefined {
  return installed?.opponents[userId] ? installed.wag?.[userId] : undefined;
}
/** True when this decision carries a record field (the option's switch row is not off). */
export function decisionRecordInstalled(): boolean {
  return installed !== null;
}

/** The installed packet itself (identity only): the style read's per-decision memo keys on it. */
export function decisionRecordIdentity(): object | null {
  return installed;
}

/**
 * R5 (bar SJ13): his style (postflop aggression by street, river size-shown buckets) for this decision from his ONE
 * record, or undefined when the decision carries no read of him (no record field, or cold): the caller then reads its
 * own store, as before. A covered opponent with no style in his record reads null fields (no own evidence: people).
 */
export function recordStyleOf(userId: string): RecordStyleRead | undefined {
  if (!installed?.opponents[userId]) return undefined;
  return installed.sty?.[userId] ?? { a: null, z: null };
}

/** The fast field of each long field (the exploit read's 8-hand window), as HorseOpponentExploit names them. */
const FAST: Partial<Record<keyof ExploitCounters, keyof ExploitCounters>> = {
  hands: 'fHands',
  pfr: 'fPfr',
  rfiOpp: 'fRfiOpp',
  rfi: 'fRfi',
  threeBetOpp: 'fThreeBetOpp',
  threeBet: 'fThreeBet',
  betCheckedToOpp: 'fBetCheckedToOpp',
  betCheckedTo: 'fBetCheckedTo',
  foldToBetOpp: 'fFoldToBetOpp',
  foldToBet: 'fFoldToBet',
  riverCallOpp: 'fRiverCallOpp',
  riverCall: 'fRiverCall',
};

/**
 * His counters for this decision from the one record, or undefined when the decision carries no read of him (cold:
 * his rows were not loaded; the caller then reads him as people, never as a presumption).
 */
export function recordExploitCounters(userId: string): ExploitCounters | undefined {
  const read = installed?.opponents[userId];
  if (!read) return undefined;
  const c = freshExploitCounters();
  for (const stat of RECORD_STAT_NAMES) {
    const [hitF, oppF] = RECORD_STATS[stat];
    const r = read[stat];
    if (!r) continue;
    // vpip and pfr share 'hands': the larger posterior evidence stands for both opportunities
    c[oppF] = Math.max(c[oppF], r.post[1]);
    c[hitF] = r.post[0];
    const fo = FAST[oppF];
    const fh = FAST[hitF];
    if (fo) c[fo] = Math.max(c[fo], r.fast[1]);
    if (fh) c[fh] = r.fast[0];
  }
  // a hit never exceeds its opportunities (vpip/pfr scaled to the shared 'hands')
  for (const stat of RECORD_STAT_NAMES) {
    const [hitF, oppF] = RECORD_STATS[stat];
    const r = read[stat];
    if (r && c[oppF] > 0) c[hitF] = (r.post[0] / r.post[1]) * c[oppF];
    const fo = FAST[oppF];
    const fh = FAST[hitF];
    if (r && fo && fh && c[fo] > 0 && r.fast[1] > 0) c[fh] = (r.fast[0] / r.fast[1]) * c[fo];
  }
  return c;
}

/** The continuous weight n / (n + K) of his evidence on one statistic in this decision's record (0 when unread). */
export function recordEvidenceWeight(
  userId: string,
  stat: (typeof RECORD_STAT_NAMES)[number],
  K: number
): number {
  const r = installed?.opponents[userId]?.[stat];
  const n = r ? r.post[1] : 0;
  return n > 0 ? n / (n + Math.max(1e-9, K)) : 0;
}
