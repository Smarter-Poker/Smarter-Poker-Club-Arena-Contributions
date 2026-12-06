/**
 * THE TRIAL'S RECEIPTS ARE WRITTEN AFTER THE HAND, NEVER WITH IT (2026-12-03, PLO-OWNER lead-14 worker TRIAL;
 * engine/HorseTrialHandReceipts.ts). Insert only into public.ca_horse_trial_receipts, fire-and-forget after the hand's
 * own commit like the per-hand option receipts (HorseHandReceipts.ts): the hand save never waits for it, and a failed
 * or refused write (the table not installed yet, a timeout) is never thrown. A replayed hand inserts nothing twice
 * (primary key hand_id, trial_id, action_ordinal). The tally is on writeHorseTrialReceiptsTally() for /health readers;
 * a lost row is also visible in the database itself (the trial's split check S2 counts people hands without rows).
 */
import { supabase } from './supabase/client.js';
import { reportThrottled } from './errorReporter.js';
import { horseHandReceiptFailureText } from './HorseHandReceipts.js';
import type { TrialReceiptRow } from '../engine/HorseTrialHandReceipts.js';

export const HORSE_TRIAL_RECEIPTS_TABLE = 'ca_horse_trial_receipts';
export const HORSE_TRIAL_RECEIPTS_WRITE_TIMEOUT_MS = 5_000;

const tally = {
  handsAttempted: 0,
  rowsWritten: 0,
  writesFailed: 0,
  lastError: null as string | null,
};
export function horseTrialReceiptsTally(): Readonly<typeof tally> {
  return { ...tally };
}

/** Writes one hand's rows; resolves to how many were sent (0 on nothing to write or any failure). Never rejects. */
export async function writeHorseTrialReceipts(rows: readonly TrialReceiptRow[]): Promise<number> {
  try {
    if (rows.length === 0) return 0;
    tally.handsAttempted += 1;
    const { error } = await supabase
      .from(HORSE_TRIAL_RECEIPTS_TABLE)
      .upsert(rows as TrialReceiptRow[], {
        onConflict: 'hand_id,trial_id,action_ordinal',
        ignoreDuplicates: true,
      })
      .abortSignal(AbortSignal.timeout(HORSE_TRIAL_RECEIPTS_WRITE_TIMEOUT_MS));
    if (error) throw error;
    tally.rowsWritten += rows.length;
    return rows.length;
  } catch (error) {
    try {
      tally.writesFailed += 1;
      tally.lastError = horseHandReceiptFailureText(error);
      reportThrottled(
        'HorseTrialReceipts.write_failed',
        `trial receipts not written: ${tally.lastError}`
      );
    } catch {
      /* reporting a lost receipt never throws */
    }
    return 0;
  }
}
