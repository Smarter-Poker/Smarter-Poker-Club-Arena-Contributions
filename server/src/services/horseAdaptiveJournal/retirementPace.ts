/**
 * HORSE JOURNAL RETIREMENT PACE (2026-12-07). The minimum gap between two COMPLETE adaptive retention passes.
 *
 * fn_prune_horse_adaptive_journal retires horse-only hands whose disposal certificate has qualified (the 8-day
 * horse-only hand retention), moves each retired hand's raw journal rows into smarter_private.horse_adaptive_statistics
 * with the same counts, and then rewrites every observation batch it touched ONCE, dropping the retired hands' tuples
 * from the batch's canonical payload. Measured on production 2026-12-07 (read-only): a batch holds about 161 hands
 * (about 36 KB), hands qualify continuously, so retirementPending is almost always true and the loop revisits every
 * 1 s: each call finds one or two newly qualified hands per batch and rewrites the whole batch for them. The function
 * is about 37% of all database WAL.
 *
 * A longer gap lets the hands of one batch accumulate so the batch is rewritten once for many of them. It changes only
 * WHEN a qualified horse-only hand's raw rows become statistics and leave its batch copy (later by up to the gap). It
 * never changes WHAT is kept, which hands qualify (the database decides that, with every protection: a human in the
 * hand, a report, an open projection, a pending knockout, an unfinished journal batch), nothing a player sees, no money,
 * no hand history, and no horse decision: the journal is read only by the diagnostic journaled-model reports
 * (activationAuthorized: false), which count raw rows plus statistics identically before and after retirement.
 *
 * Only a COMPLETE pass waits for the gap. A pass that stopped at a bound (its 2 s budget, 250 hands, 100 completed
 * work rows, 1000 expired statistics, 1000 observations, legacy membership still pending) is continued at today's
 * delay, so no backlog of any kind grows because of this setting.
 *
 * The compiled default, 1000 ms, is today's revisit delay (ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS in loop.ts). Every
 * delay the loop computes today is at least 1000 ms, so max(delay, 1000) is today's delay exactly: the default is
 * byte-for-byte today's behaviour.
 *
 * This file is a leaf (no imports) so the registry, the worker thread and the main-thread owner can all read it.
 */

export const ADAPTIVE_RETIREMENT_PASS_GAP_SETTING = 'horseAdaptiveJournal.minRetirementPassGapMs';
/** Today's behaviour: equal to ADAPTIVE_RETIREMENT_BACKLOG_DELAY_MS, the shortest delay the retention owner takes. */
export const ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS = 1000;
export const ADAPTIVE_RETIREMENT_PASS_GAP_MIN_MS = 1000;
/** One hour. Retired entries are 8 days old; an hour more is the longest this setting may hold them. */
export const ADAPTIVE_RETIREMENT_PASS_GAP_MAX_MS = 3_600_000;

/** A value the loop may use: an integer inside the registered range, otherwise the compiled default. */
export function adaptiveRetirementPassGapMs(value: unknown): number {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= ADAPTIVE_RETIREMENT_PASS_GAP_MIN_MS &&
    value <= ADAPTIVE_RETIREMENT_PASS_GAP_MAX_MS
    ? value
    : ADAPTIVE_RETIREMENT_PASS_GAP_COMPILED_MS;
}

/** The settings snapshot's value (the store's current snapshot, read by the main thread). */
export function adaptiveRetirementPassGapMsFrom(
  snapshot: { readonly values?: Readonly<Record<string, number>> } | undefined
): number {
  return adaptiveRetirementPassGapMs(snapshot?.values?.[ADAPTIVE_RETIREMENT_PASS_GAP_SETTING]);
}

/** The fields of a v3 adaptive retention receipt this decision reads (HorseAdaptiveJournalRetention.ts). */
export type AdaptiveRetentionReceipt = Readonly<{
  status: string;
  completedWork?: number;
  batches?: number;
  observations?: number;
  statisticsExpired?: number;
  membershipPending?: boolean;
  handsScanned?: number;
  retirementPending?: boolean;
  budgetReached?: boolean;
}>;

/** The hand bound of one v3 pass (fn_prune_horse_adaptive_journal: LIMIT 250, EXIT WHEN hands_scanned >= 250). */
export const ADAPTIVE_RETIREMENT_PASS_HAND_LIMIT = 250;

/**
 * True only for a v3 pass that ran to the end of its own scan window and hit no bound of any of its duties. Anything
 * else (an unknown or busy pass, a v1/v2 receipt, a pass that stopped at a bound) is not complete and keeps today's
 * delay.
 */
export function isCompleteAdaptiveRetentionPass(r: AdaptiveRetentionReceipt): boolean {
  return (
    r.status === 'pruned' &&
    typeof r.retirementPending === 'boolean' &&
    r.budgetReached === false &&
    r.membershipPending === false &&
    typeof r.handsScanned === 'number' &&
    r.handsScanned < ADAPTIVE_RETIREMENT_PASS_HAND_LIMIT &&
    r.completedWork !== 100 &&
    r.batches !== 100 &&
    r.observations !== 1000 &&
    r.statisticsExpired !== 1000
  );
}

/** The delay before the adaptive owner's next pass: today's delay, raised to the gap only after a complete pass. */
export function adaptiveRetentionNextDelayMs(
  todayDelayMs: number,
  receipt: AdaptiveRetentionReceipt,
  gapMs: number
): number {
  return isCompleteAdaptiveRetentionPass(receipt)
    ? Math.max(todayDelayMs, adaptiveRetirementPassGapMs(gapMs))
    : todayDelayMs;
}
