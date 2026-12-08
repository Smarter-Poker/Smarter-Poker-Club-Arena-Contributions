import { handRowEngineBuild, resolveReleaseIdentity } from '../../releaseIdentity.js';
import { opponentHudOnAcceptedHand } from '../OpponentHudStore.js';
import { playerHudOnAcceptedHand } from '../playerHud/PlayerHudFormatStore.js';
import {
  captureAcceptedTerminal,
  readAcceptedTerminal,
  type AcceptedTerminalTransport,
} from '../horseDecisionJournal/acceptedTerminal.js';
import { privateHorseTurnClocks } from '../../engine/HorseTurnClockReceipt.js';
import {
  publicMemoryDomainIsValid,
  type HorsePublicMemoryDomain,
} from '../../engine/HorsePublicMemoryDomain.js';
import { readExactHorseOpponentProfiles } from '../HorseExactOpponentMemory.js';
import { publicHandStatsFrame } from '../../engine/presentation/publicHandStats.js';
import {
  admitCompletedHandExactRead,
  horseOpponentMemorySchema,
  readHorseOpponentProfiles,
} from '../HorseOpponentMemory.js';
import { memoryVariant, type DurableOpponentProfile } from '../../engine/HorseOpponentMemory.js';
/**
 * Supabase helpers — the 4-tier hand history writer (Bible V8 §2.18).
 *
 * Split out of the 1,474-line `src/services/supabase.ts` module on 2026-08-08
 * (deploy tooling caps a single file at ~50 KB). This is a pure move: function
 * bodies are byte-identical to the original — the only edits are module
 * boundaries and the import of the shared client from `./client.js`.
 * `src/services/supabase.ts` remains as a barrel re-exporting every submodule,
 * so no import anywhere else in the codebase changed.
 */

import { supabase } from './client.js';
import { bindToProcessRoot } from './dataActorContext.js';
import { isOpponentMemoryBusyRefusal, reportError, reportThrottled } from '../errorReporter.js';
import {
  releaseHandFactsCapture,
  writeHandFacts,
  type DurableStatsFactPayload,
  type HandFactsInput,
} from './handFacts.js';
import { recordHorseHandReviews, type HorseReviewInput } from '../HorseHandReview.js';
import { handWritesOptionReceipts, writeHorseHandReceipts } from '../HorseHandReceipts.js';
import { writeHorseTrialReceipts } from '../HorseTrialReceipts.js';
import { trialReceiptRows, type HandTrialReceipt } from '../../engine/HorseTrialHandReceipts.js';
import { buildHorseDailyRollupFacts } from '../HorseDailyRollupFacts.js';
import { horseDailyRollupContract } from '../HorseDailyRollupContract.js';
import { horseHoleCardsBasisContract } from '../HorseStatsBasisContract.js';
import { readScopeOf } from '../../engine/HorseMind.js';
import { getLiveHorseDecisionWorker } from '../../engine/horseDecision/index.js';
import { claimLocalPostCommitEnvelope, wakeHandProjection } from './handProjection.js';
import { countLoggedHandMemoryDomain } from './handMemoryDomainSignal.js';
import { countHandedOffHandMemoryDomain } from './handMemoryDomainReadback.js';
import { bindHorseObservationIdentity } from '../../engine/HorseObservationIdentity.js';
import {
  ACCEPTED_ROSTER_RESULT_FIELD,
  readAcceptedRosterReturn,
} from '../horseAcceptedRoster/acceptance.js';
import type { ReturnedRosterTransport } from '../horseAcceptedRoster/contract.js';
import { anonymousHandRoster } from '../../engine/presentation/anonymousSeat.js';

/**
 * A RETAINED HAND THE DOOR REFUSES FROM DURABLE STATE (2026-09-29).
 *
 * fn_ca_resume_hand_submission answers these from rows: the table, its
 * chairs, the retained request and what the table has committed since. A
 * rebuilt engine asks the same rows the same question and gets the same
 * answer, so rebuilding it every five seconds - which is what a plain
 * `start_failed` does - changed nothing for two cash tables on 2026-09-29
 * except 223 watchdog kills, 223 recovery rows and a spent discovery start
 * slot every fifteen minutes. Every other refusal (the freeze, the
 * maintenance lock, the lease proof, a lock timeout, a replayable postcommit)
 * is transient and keeps the ordinary retry.
 */

export const RETAINED_HAND_STANDING_REFUSALS: ReadonlySet<string> = new Set([
  'HAND_SUBMISSION_TABLE_NOT_ADMITTED',
  'HAND_SUBMISSION_HANDOFF_STATE_CHANGED',
  'HAND_SUBMISSION_ACCEPTANCE_UNPROVEN',
  'HAND_SUBMISSION_ORIGINAL_PERMIT_REQUIRED',
  'HAND_SUBMISSION_TABLE_MISSING',
]);

/**
 * THE FREEZE IS A WAIT, NOT A CRASH (2026-10-15).
 *
 * fn_ca_resume_hand_submission refuses a retained hand with
 * HAND_SUBMISSION_PLATFORM_FROZEN while fn_platform_frozen() holds and with
 * HAND_SUBMISSION_MAINTENANCE_BUSY while the cutover holds advisory lock
 * 530090. Neither says anything about the hand: both lift at the thaw, and
 * the same request is admitted then. Read from engine_recovery_events
 * 2026-10-07 to 2026-10-09: on every engine-replacing break the same three
 * cash tables with a retained hand were killed with
 * `start_failed:start_load_table` and rebuilt into the same answer 130 to 480
 * times between :55 and :00, which is what ClubArenaEngineKillStorm paged.
 * A cash start that meets one of these waits for the thaw and asks again
 * (ServerTableEngineBase.resumeRetainedHandAcrossTheFreeze). Every other
 * caller still sees an ordinary Error with the message it always had.
 */
export const RETAINED_HAND_FREEZE_REFUSALS: ReadonlySet<string> = new Set([
  'HAND_SUBMISSION_PLATFORM_FROZEN',
  'HAND_SUBMISSION_MAINTENANCE_BUSY',
]);

/** The door is closed for the break, for the one table it was asked about. */
export class RetainedHandSubmissionFrozenError extends Error {
  constructor(
    readonly tableId: string,
    readonly code: string
  ) {
    // Unchanged text: every log line and dashboard still matches it.
    super(`retained_hand_submission_readback_failed: ${code}`);
    this.name = 'RetainedHandSubmissionFrozenError';
  }
}

/**
 * THE LEDGER INVARIANT REFUSED THE HAND (2026-10-02).
 *
 * fn_ca_balance_has_its_ledger_row judges every chip movement at COMMIT and,
 * when a balance and its chip_ledger legs disagree, refuses the whole
 * transaction: SQLSTATE 23514, `REFUSED: balance_moved_without_its_ledger_row`
 * or `REFUSED: balance_moved_against_settlement_suspense`. The rollback leaves
 * every seat at its pre-hand stack, and the refusing session has already
 * recorded the refusal and raised a critical incident on its own connection
 * (migration 20261002135708). The answer is a property of the request and the
 * door, not of the network: the same request is refused the same way every
 * time. Replaying it thirteen times over forty seconds, then rebuilding the
 * table every five seconds into the same answer, hid it behind delay; it is a
 * deterministic refusal and a standing one.
 */
export const LEDGER_INVARIANT_REFUSED = 'LEDGER_INVARIANT_REFUSED';

/** Self-contained (no module constant): the runtime probes evaluate it alone. */
export function isLedgerInvariantRefusal(
  error: { code?: unknown; message?: unknown } | null | undefined
): boolean {
  if (!error) return false;
  return (
    String(error.code ?? '') === '23514' &&
    /^REFUSED: balance_moved_(?:without_its_ledger_row|against_settlement_suspense)\b/.test(
      String(error.message ?? '').trim()
    )
  );
}

/**
 * Deterministic SQL semantic refusals from the hand settlement or post-commit
 * door (e.g. P0001 RAISE EXCEPTION / promo_integrity_*, 23505 unique_violation,
 * 23514 check_violation, 23502/23503/22023/22P02). Retrying the exact same
 * request 13 times over 41+ seconds cannot succeed and previously hid the
 * refusal behind `authoritative_hand_unreachable` without `hand_request_identity_v1`.
 * Self-contained so OriginalPayloadRetry.runtime.mjs can evaluate it directly.
 */
export function isDeterministicHandCommitSqlError(
  error: { code?: unknown; message?: unknown } | null | undefined
): boolean {
  if (!error) return false;
  const code = String(error.code ?? '').trim();
  if (
    code === 'P0001' ||
    code === '23505' ||
    code === '23514' ||
    code === '23502' ||
    code === '23503' ||
    code === '22023' ||
    code === '22P02'
  ) {
    return true;
  }
  return false;
}

/**
 * THE DOOR'S DURABLE "NOT COMPLETED" ANSWERS ARE STANDING TOO (2026-11-21).
 *
 * fn_ca_resume_hand_submission answers found=true, completed=false with a
 * reason. Two of those reasons are decided by rows only an operator
 * correction can change:
 *   - successor_financial_refused: the successor's financial commit was
 *     refused and its handoff result is recorded;
 *   - successor_financial_claim_spent: the hand's one correction claim is
 *     spent (or no matching certified correction exists).
 * Production 2026-11-21 08:17-14:31 UTC: cash table dbbc148e hand #60380607
 * answered these on every start, and every start was a watchdog kill
 * (`start_failed:start_seed_hand_count`, mislabelled), about twenty kills a
 * minute for six hours with nine seats frozen (ClubArenaEngineKillStorm).
 * The other reasons (accepted_postcommit_pending, resume_scan_continues,
 * original_failure_or_handoff_unproven) can change on their own and keep the
 * ordinary retry.
 */
export const RETAINED_HAND_STANDING_PENDING: ReadonlySet<string> = new Set([
  'successor_financial_refused',
  'successor_financial_claim_spent',
]);

/** The door's standing refusal, named, for the one table it was asked about. */
export class RetainedHandSubmissionRefusedError extends Error {
  constructor(
    readonly tableId: string,
    readonly code: string,
    prefix:
      | 'retained_hand_submission_readback_failed'
      | 'retained_hand_submission_pending' = 'retained_hand_submission_readback_failed'
  ) {
    // The same text every log line and dashboard has matched since 2026-09-18.
    super(`${prefix}: ${code}`);
    this.name = 'RetainedHandSubmissionRefusedError';
  }
}

/** Continue one retained original at admission; pending/unknown cannot admit a deal. */
export async function resumeRetainedHandSubmission(
  tableId: string,
  instanceId: string,
  leaseGeneration: string
): Promise<{ handNumber: number; submissionId: string } | null> {
  const { data, error } = await supabase.rpc('fn_ca_resume_hand_submission', {
    p_table_id: tableId,
    p_instance_id: instanceId,
    p_lease_generation: leaseGeneration,
  });
  if (error) {
    const code = String(error.message ?? '').trim();
    // The retained hand replays into the same ledger refusal on every start:
    // hold the table (its seats are at their pre-hand stacks), never rebuild it.
    if (isLedgerInvariantRefusal(error))
      throw new RetainedHandSubmissionRefusedError(tableId, LEDGER_INVARIANT_REFUSED);
    if (RETAINED_HAND_STANDING_REFUSALS.has(code))
      throw new RetainedHandSubmissionRefusedError(tableId, code);
    if (RETAINED_HAND_FREEZE_REFUSALS.has(code))
      throw new RetainedHandSubmissionFrozenError(tableId, code);
    throw new Error(`retained_hand_submission_readback_failed: ${error.message}`);
  }
  if (!data || typeof data !== 'object' || typeof data.found !== 'boolean')
    throw new Error('retained_hand_submission_receipt_unproven');
  if (!data.found) return null;
  if (data.completed !== true) {
    const reason = String(data.reason ?? 'unknown');
    // A successor whose financial commit was refused, or whose one correction
    // claim is spent, is answered from durable rows (2026-11-21, table
    // dbbc148e): every rebuilt engine reads the same rows and gets the same
    // answer, so it holds the table instead of rebuilding it twenty times a
    // minute. The message text is unchanged for every log line and dashboard.
    if (RETAINED_HAND_STANDING_PENDING.has(reason))
      throw new RetainedHandSubmissionRefusedError(
        tableId,
        reason,
        'retained_hand_submission_pending'
      );
    throw new Error(`retained_hand_submission_pending: ${reason}`);
  }
  const handNumber = Number(data.hand_number);
  if (
    data.success !== true ||
    data.atomic_hand_commit !== true ||
    data.snapshot_completed !== true ||
    data.post_commit_completed !== true ||
    data.table_id !== tableId ||
    data.history_id !== data.submission_id ||
    typeof data.submission_id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data.submission_id) ||
    typeof data.submission_hash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(data.submission_hash) ||
    typeof data.hand_number !== 'string' ||
    !/^[1-9][0-9]*$/.test(data.hand_number) ||
    !Number.isSafeInteger(handNumber)
  )
    throw new Error('retained_hand_submission_receipt_unproven');
  // HVH2D-EXE-002: the one call whose transaction committed the retained
  // hand counts it; a later call answers financial_handoff false.
  if (data.financial_handoff === true) countHandedOffHandMemoryDomain(data.submission_id);
  // Recovery has already settled the original request. Read its immutable
  // terminal once; do not repeat settlement or any opponent-memory learning.
  try {
    const { data: committed, error: terminalError } = await supabase
      .from('hand_atomic_commits')
      .select(
        'hand_id,table_id,hand_number,post_commit_completed_at,post_commit_payload_hash,post_commit_payload'
      )
      .eq('hand_id', data.submission_id)
      .eq('table_id', tableId)
      .eq('hand_number', handNumber)
      .maybeSingle();
    if (terminalError) throw terminalError;
    const sourceRelease = resolveReleaseIdentity().releaseSha;
    const terminal =
      typeof committed?.post_commit_completed_at === 'string' &&
      Number.isFinite(Date.parse(committed.post_commit_completed_at)) &&
      committed.hand_id === data.submission_id &&
      committed.table_id === tableId &&
      Number(committed.hand_number) === handNumber &&
      typeof data.post_commit_payload_hash === 'string' &&
      /^[0-9a-f]{64}$/.test(data.post_commit_payload_hash) &&
      committed.post_commit_payload_hash === data.post_commit_payload_hash
        ? readAcceptedTerminal(
            committed.post_commit_payload?.accepted_hand_facts?.horse_accepted_terminal,
            { sourceRelease, tableId, handNumber, handId: data.submission_id }
          )
        : null;
    const roster = acceptedRosterForObservation(data, tableId, handNumber, data.submission_id);
    // A missing original capsule must not create a conflicting terminal.
    if (terminal && sourceRelease && roster) {
      void getLiveHorseDecisionWorker()
        .observeCompletedHand({
          ...terminal,
          acceptedActorRoster: roster,
          terminalOnlySourceRelease: sourceRelease,
        })
        .catch((cause) => reportError(cause, 'hand_submission.accepted_terminal_failed'));
    }
  } catch (cause) {
    // A journal outage cannot change an already accepted financial outcome.
    reportError(cause, 'hand_submission.accepted_terminal_failed');
  }
  // Existing durable projection work owns notifications; a wake is not proof.
  void wakeHandProjection().catch((cause) => reportError(cause, 'hand_submission.projection_wake'));
  return { handNumber, submissionId: data.submission_id };
}

export interface AtomicHandCommitInput {
  stacks: Array<{
    user_id: string;
    stack: number;
    stack_before: number;
    seat_id?: string;
    seat_joined_at?: string;
    occupancy_id?: string;
    funding_manifest_id?: string;
    /* THE DIAMOND CASH HAND'S RAKE FACTS (2026-10-05). Present on every
       element of a Diamond cash roster and on none of a chip roster: the
       Diamond settler recomputes the rake from the owner's published
       economics and refuses by name without them, while the chip path builds
       its canonical roster from a fixed key list that never reads them. See
       engine/diamondCashRakeFacts.ts. */
    contributed?: number;
    dealt_in?: boolean;
    hand_saw_flop?: boolean;
  }>;
  rake: number;
  bbj: number;
  ref?: string | null;
  inflow?: number | null;
  /**
   * Exact protocol-2 database authority. Both fields are present together for
   * verified cash and tournament engines; omitting both selects only the
   * rolling-upgrade protocol-1 wrapper.
   */
  leaseInstanceId?: string;
  leaseGeneration?: string;
  /**
   * Immutable work which must survive the exact dealer after the accepted
   * hand transaction returns. Presence selects the 12-argument protocol-2
   * RPC; the database hashes and stores it on the atomic hand receipt before
   * either becomes visible.
   */
  postCommitObligations?: {
    version: 1;
    time_banks: Array<{
      user_id: string;
      uses_remaining: number;
      seconds_remaining: number;
    }>;
    rake: Record<string, unknown> | null;
    bbj_contribution: Record<string, unknown> | null;
    promo_playthrough: Array<Record<string, unknown>>;
    insurance: Array<Record<string, unknown>>;
    pending_addons: { enabled: true; max_buy_in: number | null } | null;
  };
  /**
   * Canonical facts independently carried by the accepted-hand payload. The
   * 12-argument database door binds its obligation narrative to these values
   * before storing either one. The extra JSON key is intentionally ignored by
   * the hand_history row inserter but remains covered by the atomic hand hash.
   */
  acceptedPostCommitFacts?: {
    contributions: Record<string, number>;
    returned_uncalled: Record<string, number>;
    insurance: Array<Record<string, unknown>>;
    /**
     * Private per-seat facts. Stored only in the service-owned atomic receipt,
     * never in participant-readable hand_history.
     */
    stats_facts?: DurableStatsFactPayload;
    horse_accepted_terminal?: AcceptedTerminalTransport;
    /** Paid inside this same acceptance, never by the asynchronous chip leg. */
    diamond_jackpot?: import('../../engine/diamondCashJackpot.js').DiamondJackpotVerdict;
  };
  /**
   * Local distributed-lease fence, invoked immediately before every retry of
   * the authoritative PostgreSQL transaction. It is deliberately not part of
   * the RPC payload's generation. Together they close both a persistent-
   * UNKNOWN local retry and a stale continuation running after DB takeover.
   */
  assertLeaseAuthority?: () => void;
  /**
   * Cash only. When assertLeaseAuthority refuses because this generation's
   * local proof lapsed before its finished hand was retained, the writer
   * still retains the exact original request under the original generation
   * and only then refuses. See retainLapsedOriginalForSuccessor.
   */
  retainWhenLeaseLapses?: boolean;
}

/**
 * A FINISHED HAND OUTLIVES ITS DEALER'S PROOF (2026-10-04).
 *
 * 2026-10-03 23:43:08-23:43:44 UTC the database host stalled for about 36 s
 * (the onset of the memory exhaustion that stopped it at 23:44:27). No lease
 * heartbeat could be answered, so every cash generation's 20 s proof lapsed
 * and every hand that had finished but was not yet retained was refused here
 * with `lease_proof_expired`: 85 hands on 85 tables, of which the 30 retained
 * before the stall were settled by their successor and the other 55 were
 * disposed. Those 55 had been dealt, played and shown to the table under a
 * valid lease; only their persistence was still in flight.
 *
 * The original cannot commit once its proof lapses, and that stays true. But
 * retention moves no money: it stores the exact request so the successor's
 * door (fn_ca_resume_hand_submission) can settle it under its own lease, after
 * proving the original never settled it and that every before-stack, chair
 * and hand number is still exactly as the request names them. So a lapsed
 * cash generation retains first and refuses second. The database decides:
 * migration 20261004201926 admits a cash retention while the lease row still
 * names this exact instance and generation, stale or not; a row that was
 * taken, released or re-claimed refuses it, and the hand is then disposed
 * exactly as before. The generation is still terminated either way.
 */
export const LAPSED_RETENTION_RETAINED = 'original retained for the successor';

function isLeaseProofLapse(error: unknown): boolean {
  return /atomic hand commit refused \(lease_proof_expired\)/.test(
    error instanceof Error ? error.message : String(error)
  );
}

async function retainLapsedOriginalForSuccessor(
  payload: { p_hand_row: Record<string, unknown> } & Record<string, unknown>,
  lapse: unknown
): Promise<Error> {
  const lapseMessage = lapse instanceof Error ? lapse.message : String(lapse);
  let outcome = 'retention unknown: no response';
  for (let attempt = 0; attempt <= HAND_COMMIT_RETRY_DELAYS_MS.length; attempt++) {
    try {
      const retained = await supabase.rpc('fn_ca_retain_hand_submission', {
        p_request: payload,
      });
      if (!retained.error) {
        const receipt = retained.data as Record<string, unknown> | null;
        outcome =
          receipt?.retained === true &&
          receipt.submission_id === payload.p_hand_row.id &&
          typeof receipt.request_hash === 'string' &&
          /^[0-9a-f]{64}$/.test(receipt.request_hash)
            ? LAPSED_RETENTION_RETAINED
            : 'retention refused: invalid_submission_receipt';
        break;
      }
      const code = String(retained.error.code ?? '');
      if (code === '22023' || code === '55000') {
        outcome = `retention refused: ${String(retained.error.message ?? code)}`;
        break;
      }
      outcome = `retention unknown: ${String(retained.error.message ?? code)}`;
    } catch (err) {
      outcome = `retention unknown: ${err instanceof Error ? err.message : String(err)}`;
    }
    const delayMs = HAND_COMMIT_RETRY_DELAYS_MS[attempt];
    if (delayMs !== undefined) await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
  }
  return new Error(`${lapseMessage}; ${outcome}`);
}

/** Exact deal stacks carried by the accepted atomic envelope. Never infer them
 * from final stacks: insurance, BBJ and other side flows break that arithmetic. */
export function dealtStacksFromAtomicCommit(
  atomicCommit: Pick<AtomicHandCommitInput, 'stacks'>
): Map<string, number> {
  return new Map(
    atomicCommit.stacks
      .filter((row) => row.user_id && Number.isFinite(row.stack_before))
      .map((row) => [row.user_id, row.stack_before] as const)
  );
}

export interface TournamentStackProof {
  written?: unknown;
  tournament_id?: unknown;
  tournament_players_synced?: unknown;
  tournament_player_count?: unknown;
  tournament_player_user_ids?: unknown;
  tournament_player_chips?: unknown;
}

/**
 * One immutable atomic-hand promise owns the complete schema-reload window.
 * The 41-second sleep budget outlives the measured 28-second PostgREST reload;
 * thirteen 15-second request deadlines plus this budget still fit inside the
 * five-minute terminal-settlement barrier. Replacement startup may request the
 * qualified database owner to continue its immutable original receipt.
 */
export const HAND_COMMIT_RETRY_DELAYS_MS: readonly number[] = Object.freeze([
  200, 400, 800, 1_600, 3_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000,
]);

/**
 * A tournament hand is not committed until the same transaction proves that
 * every live seat target is mirrored into tournament_players.  Keep this
 * verifier in the active atomic-hand path (not the retired standalone stack helper)
 * so a rolling deploy cannot accept an older, partial database receipt.
 */
export function tournamentStackProofIsExact(
  proof: TournamentStackProof,
  expectedTournamentId: string,
  expectedPlayerIds: readonly string[]
): boolean {
  const expectedUsers = expectedPlayerIds.map((userId) => userId.toLowerCase()).sort();
  if (new Set(expectedUsers).size !== expectedPlayerIds.length) return false;

  const returnedUsers = Array.isArray(proof.tournament_player_user_ids)
    ? proof.tournament_player_user_ids.map((userId) =>
        typeof userId === 'string' ? userId.toLowerCase() : null
      )
    : [];
  const returnedChips = Array.isArray(proof.tournament_player_chips)
    ? proof.tournament_player_chips
    : [];
  const written =
    proof.written && typeof proof.written === 'object' && !Array.isArray(proof.written)
      ? (proof.written as Record<string, unknown>)
      : null;
  if (!written) return false;

  const writtenByUser = new Map(
    Object.entries(written).map(([userId, chips]) => [userId.toLowerCase(), Number(chips)])
  );
  const writtenUsers = [...writtenByUser.keys()].sort();
  const chipRows = returnedChips.map((row) => {
    if (!row || typeof row !== 'object') return null;
    const userId = (row as { user_id?: unknown }).user_id;
    const chips = Number((row as { chips?: unknown }).chips);
    if (typeof userId !== 'string' || !Number.isSafeInteger(chips) || chips < 0) return null;
    return { userId: userId.toLowerCase(), chips };
  });

  return (
    String(proof.tournament_id).toLowerCase() === expectedTournamentId.toLowerCase() &&
    proof.tournament_players_synced === true &&
    Number(proof.tournament_player_count) === expectedUsers.length &&
    returnedUsers.length === expectedUsers.length &&
    returnedUsers.every((userId, index) => userId === expectedUsers[index]) &&
    writtenUsers.length === expectedUsers.length &&
    writtenUsers.every((userId, index) => userId === expectedUsers[index]) &&
    chipRows.length === expectedUsers.length &&
    chipRows.every(
      (row, index) =>
        row !== null &&
        row.userId === expectedUsers[index] &&
        row.chips === writtenByUser.get(row.userId)
    )
  );
}

/**
 * Log hand history — every hand documented for audit and replay.
 */
/**
 * Bible V8 §2.18: 4-tier Hand History system
 *
 * Tier 1: raw_events      — Every action with timestamps (audit/dispute)
 * Tier 2: audit_log       — Normalized format for compliance review
 * Tier 3: player_summaries — Per-player view (what they can see in their history)
 * Tier 4: dispute_review  — Full data package for dispute resolution
 *
 * The four tiers are derived rather than stored: all four are pure functions
 * of the canonical columns, and buildHandHistoryTiers() materialises them on
 * demand without adding a second persistence path.
 */
/**
 * Detached post-commit completed-hand observations in flight. Tracked only so
 * deterministic unit tests can drain them without sleeping; production callers
 * never wait on observe-only opponent memory reads before dealing the next hand.
 */
const pendingHandHistoryObservations = new Set<Promise<void>>();

export async function flushPendingHandHistoryObservationsForTests(): Promise<void> {
  while (pendingHandHistoryObservations.size > 0) {
    await Promise.allSettled([...pendingHandHistoryObservations]);
  }
}

export async function logHandHistory(params: {
  publicMemoryDomain?: HorsePublicMemoryDomain | null;
  tableId: string;
  observedHands?: import('../../transport/ObservedHands.js').ObservedHandReceipt[];
  /**
   * `tables.nit_game`. Passed through to writeHandFacts so a horse at a NIT
   * table produces the VPIP evidence the rule is judged on. See the note over
   * writeHandFacts for why the rule could not bite without it.
   */
  nitGame?: boolean;
  /** The table's VPIP floor in percent (0 = none). See recordHorseHandReviews. */
  vpipFloor?: number;
  tournamentId?: string;
  nearBubbleOrPayJump?: boolean;
  tournamentStage?: string | null;
  handNumber: number;
  gameVariant: string;
  smallBlind: number;
  bigBlind: number;
  potSize: number;
  rakeAmount: number;
  cashRakePolicy?: import('../../types.js').RakeConfig;
  bbjAmount?: number;
  communityCards: string[];
  /** DOUBLE-BOARD BOMB POT 2026-08-20: board 2 (empty on single-board hands). */
  communityCards2?: string[];
  /** TRIPLE-BOARD BOMB POT 2026-08-27: board 3 (empty below three boards). */
  communityCards3?: string[];
  /**
   * BOMB POT STANDARDIZATION 2026-08-27 (spec §20): the bomb facts frozen at
   * trigger time — why the hand was a bomb, the equal forced ante, and how
   * many boards were actually dealt. Written to hand_history.bomb_pot as
   * jsonb; NULL on every normal hand.
   */
  bombPot?: {
    trigger_reason: string;
    ante_amount: number;
    board_count: number;
    /** VARIANT OVERRIDE 2026-08-28 (spec §10.1): the variant the bomb hand was dealt as. */
    variant?: string;
  } | null;
  /**
   * KILL POTS (rule manifest kill-v1): hand_history.kill_pot jsonb. See
   * KillPot.KillPotRecord. Null/absent on a hand with no kill facts.
   */
  killPot?: import('../../engine/KillPot.js').KillPotRecord | null;
  /**
   * PER-HAND OPTION RECEIPTS (2026-11-25, engine/HorseHandOptionReceipts.ts): how many executed Horse decisions
   * of this hand each listed option changed, by receipt text (option name and action kinds, never a card).
   * Written to ca_horse_hand_receipts after the commit, only for a hand a person was dealt into, detached:
   * it is not part of the hand row or its hash and can neither fail nor delay the save. Absent on most hands.
   */
  horseOptionReceipts?: Readonly<Record<string, number>>;
  /**
   * THE TRIAL (2026-12-03, engine/HorseTrialHandReceipts.ts): this hand's trial receipts. Written to
   * ca_horse_trial_receipts after the commit, only for a hand a person was dealt into, detached, like
   * horseOptionReceipts. Absent on every hand while no trial runs.
   */
  horseTrialReceipts?: readonly HandTrialReceipt[];
  /**
   * COMPLETENESS PASS 2026-08-26: run-it-twice boards 2..N (engine card
   * strings, run order). Written to hand_history.rit_boards — NULL on every
   * single-run hand so historical rows and normal hands look identical.
   * Before this column, a RIT hand was indistinguishable in the database:
   * the extra boards were smuggled through `actions` as `rit_board_N:`
   * pseudo-entries, which replayers had to parse back out.
   */
  ritBoards?: string[][];
  /**
   * Actual between-hand pause times measured after the previous hand on this
   * table (hold_ms, rest_ms, rebuy_pause_ms, and rit_reveal_ms on RIT hands).
   * Written to hand_history.cadence when present; omitted when null/absent so
   * first hands and pre-migration databases stay byte-identical.
   */
  cadence?: import('../../engine/handCadenceSpec.js').HandCadenceRecord | null;
  // Round 38 — wall-clock timestamps. startedAt is captured at HAND_START
  // in ServerTableEngine; endedAt is stamped here at write time.
  startedAt?: number;
  endedAt?: number;
  winners: {
    userId: string;
    amount: number;
    potIndex?: number;
    hand?: { name: string; ranking: number };
  }[];
  /**
   * WHO WON EACH RUN (2026-09-04). `winners` is one aggregated entry per
   * player - the whole paid total under BOARD 1's hand name - so a run-it-3-
   * times hand where one player took Two Pair, a Straight and Trips was
   * recorded as "Two Pair"; a split was two totals with no board on either
   * (Dan, hand #6145364: "results that weren't accurate"). This is the
   * per-board record the felt reads off pot_win, persisted. Amounts are the
   * engine's exact post-rake board shares. Written as NULL when there is one board,
   * so ordinary rows are unchanged. Column: hand_history.winners_by_board.
   */
  winnersByBoard?: {
    board: number;
    userId: string;
    amount: number;
    handName?: string;
    /** HI-LO: the entry for the low half. See HandEvent WINNERS.winnersByBoard. */
    low?: boolean;
    /** Exact post-deduction shares, main pot first, summing to amount. */
    pots?: Array<{ index: number; amount: number }>;
  }[];
  /**
   * POT-LEVEL SETTLEMENT (Dan section 29, 2026-08-25).
   *
   * `winners[].potIndex` has been persisted since Bible V8 §2.7 and has been
   * uninterpretable the whole time, because nothing recorded what the pots
   * WERE. This is that record: one entry per pot in pot order, with the
   * players who were entitled to contest it.
   *
   * Optional so every other caller of logHandHistory is unaffected, and
   * written as NULL when empty so the two million historical rows and a
   * fold-around hand look the same to a reader.
   */
  pots?: { index: number; amount: number; eligible: string[] }[];
  /** Exact paid pot/board/half awards; merged winner totals lose later pots. */
  perPotAwards?: {
    userId: string;
    amount: number;
    potIndex: number;
    low: boolean;
    board?: number;
  }[];

  /**
   * THE BOMB POT'S OWN BREAKDOWN, WRITTEN WITH THE HAND AND NOT AFTER IT.
   *
   * One row per (pot layer, board, hi/lo side, winner). Until 2026-09-06 these
   * were a SECOND write, fired after this one and deliberately unawaited so it
   * could never fail a hand. That instinct is right for a hand in progress and
   * wrong as an architecture: two writes with no transaction between them means
   * one of them can be the only one that lands. Measured on production that
   * hour: 3 of 125 bomb pots had no award units at all - the pot paid, the rake
   * taken, and no record of which board or which player got which share.
   *
   * Passed here, they go through fn_ca_commit_hand_settlement in the same
   * transaction as the history row, stacks and projection outbox, so the
   * breakdown can no longer be the half that goes missing.
   */
  bombAwardUnits?: {
    pot_index: number;
    board: number;
    side: string;
    user_id: string;
    amount: number;
    hand_name?: string | null;
  }[];
  /**
   * THE HAND'S OWN ID, MINTED BY THE ENGINE BEFORE ANYTHING IS WRITTEN.
   *
   * `hand_history.id` defaults to `gen_random_uuid()`, so for its whole life
   * this row's identity was decided by the INSERT. Settlement needs that
   * identity before its authoritative transaction because every downstream
   * record keys on it. The accepted hand now carries one UUID into the atomic
   * settlement call, so no history-only writer can mint a competing identity.
   *
   *   - `rake_attributions` keys on hand_id, so NOBODY at that table earned
   *     anything from the hand - no VIP points, no agent or super-agent
   *     commission, no rakeback basis. Measured 2026-09-07: 173 cash hands in
   *     24 hours, every one of them with zero attribution rows. Horses and
   *     humans alike (CLAUDE.md 10.5);
   *   - `uq_rake_records_hand_id` is `UNIQUE (hand_id) WHERE hand_id IS NOT
   *     NULL`, so it dedupes nothing when the id is null and an in-line retry
   *     books the club a second time;
   *   - every later reader - the 15-minute re-drive, the hourly repair - asks
   *     "does a rake_records row name this hand?", is told no, and banks it
   *     AGAIN. 384 hands between 2026-09-02 and 2026-09-07 were booked twice,
   *     719.49 chips of rake and 93.14 of BBJ drop that no pot ever paid.
   *
   * Passing the id in removes the null rather than compensating for it
   * (CLAUDE.md 10.12): the hand carries one identity from settlement onward.
   */
  handId?: string;
  /** The dealt hand's frozen generations, copied before settlement's first await. */
  seatGenerations?: ReadonlyMap<
    string,
    import('../../engine/handSeatGeneration.js').HandSeatGeneration
  >;
  players: { userId: string; username: string; seat: number; stack: number; cards: string[] }[];
  /**
   * AN ANONYMOUS TABLE'S HAND IS STORED ANONYMOUS (2026-12-02). `tables.is_anonymous`
   * of the table that dealt the hand. When true every stored `players[].username` is
   * the seat name the felt showed (`Player <seat>`, engine/presentation/anonymousSeat.ts)
   * and each entry carries `anonymous: true`, the hand's own stamp. `userId` is kept.
   * Absent or false leaves the row byte-identical to before.
   */
  anonymous?: boolean;
  actions: {
    seat: number;
    userId?: string;
    action: string;
    amount?: number;
    timestamp?: number;
    stage: string;
    publicNode?: import('../../engine/HorsePublicActionNode.js').HorsePublicActionNode;
    origin?: import('../../types.js').AcceptedActionOrigin;
    historyEvent?: 'uncalled_bet_returned';
    observationIdentity?: import('../../engine/HorseObservationIdentity.js').HorseObservationIdentity;
  }[];
  showdownResults?: {
    userId: string;
    handRanking: number;
    handName: string;
    kickers: number[];
    holeCards: { rank: string; suit: string }[];
  }[];
  /**
   * Server-authored Daily Missions facts for this hand. The authoritative
   * transaction persists them with the hand before projection is dispatched.
   */
  dailyMissionEvents?: Array<{
    user_id: string;
    amounts: Record<string, number>;
    magnitudes: Record<string, number>;
    /** Exact threshold values; absent on rows written by older engines. */
    values?: Partial<Record<'big_pots' | 'strong_hands', number[]>>;
  }>;
  /**
   * ASSISTANT FIX 2026-08-16: dealer/button seat for this hand.
   *
   * Without it no positional analysis is possible at all — seat 3 is UTG in
   * one hand and the cutoff two hands later, so "you open too wide from early
   * position", the most common leak in low-stakes poker, was uncomputable.
   * The engine has always tracked this (currentHandDealerSeat); it was simply
   * never persisted.
   */
  buttonSeat?: number;
  /**
   * STATS FACT LAYER 2026-08-21 — inputs for ca_hand_facts.
   *
   * All four are already in engine memory at the single call site
   * (ServerTableEngineSettlement.postHandTasks) and were previously discarded.
   * They are optional so that nothing else calling this function has to change,
   * and so a caller that cannot supply them simply skips the fact write.
   *
   * `contributions` is the important one: it is SeatPlayer.totalInvested, which
   * includes blinds, antes, dead blinds and straddles and is net of a returned
   * uncalled bet. It is the only exact net available — reconstructing it from
   * `actions` undercounts by the forced money, which is why
   * buildHandHistoryTiers() flags its own figure `contributedIncludesBlinds:
   * false`.
   */
  clubId?: string | null;
  /** userId -> totalInvested (includes blinds/antes). */
  contributions?: Map<string, number>;
  /** Stacks frozen at deal time; source for exact effective-stack buckets. */
  dealtStacksAtDeal?: Map<string, number>;
  allInRunoutWitness?: HandFactsInput['allInRunoutWitness'];
  /** Every seat dealt in: userId -> { seat, cards }. Includes folded players. */
  holeCardsAll?: Map<string, { seat: number; cards: unknown }>;
  /** Seat roster with horse flags. Only humans get fact rows. */
  roster?: Array<{ userId: string; isHorse: boolean }>;
  /**
   * SHOWDOWN POLISH 2026-08-25: what the table actually SAW at showdown —
   * one entry per showdown participant with reveal order and the muck
   * ruling. Revealed entries carry the hand identity; mucked entries
   * deliberately do NOT (participants can read this row back, and a mucked
   * range stays private — the 2026-08-17 leak rule). Written to the
   * `showdown` jsonb column (migration 20260825_hand_history_showdown_reveal).
   * Replays and dispute review render the reveal sequence from this.
   */
  showdownReveal?: Array<{
    user_id: string;
    seat: number;
    reveal_order: number;
    mucked: boolean;
    hand_name?: string;
    hand_description?: string;
  }>;
  /**
   * The authoritative hand commit. The hand row is never an independent
   * best-effort insert: stacks, the row, tournament chip mirror, bomb units,
   * immutable bust generation and projection outbox all go through
   * fn_ca_commit_hand_settlement in one PostgreSQL transaction.
   */
  atomicCommit: AtomicHandCommitInput;
}): Promise<{
  handId: string;
  settlementCommitted: boolean;
  stackResult?: Record<string, unknown>;
  publicStatsFrame?: Record<string, unknown>;
}> {
  // One definition of "a human is dealt in" for this hand: the persisted has_human flag and the
  // style learner read the same value. Undefined when the roster is unknown (never asserted false).
  const rosterHasHuman: boolean | undefined = params.roster
    ? params.roster.some((p) => !p.isHorse)
    : undefined;
  // Round 38 fix: stamp started_at/ended_at + RETURNING id so the caller
  // can FK rake_records.hand_id back to this hand_history row.
  const startedAtIso = params.startedAt
    ? new Date(params.startedAt).toISOString()
    : new Date().toISOString();
  const endedAtIso = params.endedAt
    ? new Date(params.endedAt).toISOString()
    : new Date().toISOString();

  // ── Personal-assistant inputs (ASSISTANT FIX 2026-08-16) ────────────
  // `hand_history.hole_cards` and `.board` have existed as columns for a long
  // time and NOTHING has ever written to them: 0 populated rows out of 56,594
  // hands a day. Meanwhile the leak detector selects exactly those two columns
  // (`hero_cards:hole_cards, board`) to attach a worked example to every leak
  // it reports — so every example it produced showed the player a leak with no
  // hand and no board attached.
  //
  // Only SHOWDOWN-revealed holdings go in. That is information the whole table
  // already saw face-up, so a hand participant reading this column learns
  // nothing new. Mucked cards are deliberately never stored: persisting them
  // would let anyone who played the hand mine their opponents' mucked ranges
  // afterwards, which is a game-integrity problem, not a feature.
  const holeCardsByUser: Record<string, { rank: string; suit: string }[]> = {};
  for (const sd of params.showdownResults ?? []) {
    if (sd.userId && sd.holeCards?.length) holeCardsByUser[sd.userId] = sd.holeCards;
  }
  const holeCardsPayload = Object.keys(holeCardsByUser).length > 0 ? holeCardsByUser : null;
  const boardPayload = params.communityCards?.length ? params.communityCards : null;

  // Recompute at the sole accepted producer. Supplied identity is never trusted.
  // Preserve ordinals in the full list, including forced/discard/pseudo-actions.
  // Older actions stay unannotated; a later receipt UUID cannot retroactively
  // supply lineage that was absent from the durable transaction's payload.
  const acceptedActions = params.actions.map((action, actionOrdinal) => {
    const { observationIdentity: _suppliedIdentity, ...record } = action;
    return action.publicNode
      ? {
          ...record,
          observationIdentity: bindHorseObservationIdentity(action, actionOrdinal, {
            handId: params.handId,
            tableId: params.tableId,
            seatGenerations: params.seatGenerations,
          }),
        }
      : record;
  });

  const opponentDealtCount = params.holeCardsAll?.size;
  // The exact build serving this hand (hand_history.engine_build, migration
  // 20261118073245). Only a full 40-hex GIT_COMMIT_SHA is release authority;
  // otherwise the key is omitted and the column stays NULL. It rides the one
  // accepted-hand transaction: no extra write, and the insert ignores the key
  // on a database that does not have the column yet. The same helper stamps
  // the Lightning row (LightningHandHost.handRow).
  const row = {
    ...handRowEngineBuild(),
    ...(params.observedHands?.length ? { _observed_hands: params.observedHands } : {}),
    // The RLS roster can include non-dealt chairs. Only the authoritative
    // dealt-card map can state the population the opponent read belongs to.
    ...(opponentDealtCount !== undefined && opponentDealtCount >= 2 && opponentDealtCount <= 10
      ? { horse_exploit_dealt_count: opponentDealtCount }
      : {}),
    // See `handId` on the params above. Omitted entirely when the caller did
    // not mint one, so the column keeps its gen_random_uuid() default and
    // every other caller of this function is byte-identical to before.
    ...(params.handId ? { id: params.handId } : {}),
    table_id: params.tableId,
    tournament_id: params.tournamentId || null,
    hand_number: params.handNumber,
    game_variant: params.gameVariant,
    small_blind: params.smallBlind,
    big_blind: params.bigBlind,
    pot_size: params.potSize,
    rake_amount: params.rakeAmount,
    ...(publicMemoryDomainIsValid(params.publicMemoryDomain)
      ? { public_memory_domain: params.publicMemoryDomain }
      : {}),
    ...(params.cashRakePolicy?.cashPolicy ? { cash_rake_policy: params.cashRakePolicy } : {}),
    bbj_amount: params.bbjAmount || 0,
    community_cards: params.communityCards,
    // DOUBLE-BOARD BOMB POT 2026-08-20: null (not []) on single-board hands
    // so existing consumers see no change. Column added by migration
    // 20260820 bomb_pot_double_board.
    community_cards2: params.communityCards2?.length ? params.communityCards2 : null,
    // TRIPLE-BOARD BOMB POT 2026-08-27: board 3 + frozen bomb facts (spec
    // §20). Both NULL on normal hands. Columns added by migration
    // 20260827_bomb_pot_standardization.
    community_cards3: params.communityCards3?.length ? params.communityCards3 : null,
    bomb_pot: params.bombPot ?? null,
    // KILL POTS (rule manifest kill-v1): the kill facts of this hand - the kill
    // it played, the kill it set for the next hand (restored from here at
    // engine start) and a kill it cancelled. Omitted entirely on every other
    // hand, so those rows are byte-identical to before.
    ...(params.killPot ? { kill_pot: params.killPot } : {}),
    // COMPLETENESS PASS 2026-08-26: RIT boards 2..N, first-class. NULL (not
    // []) on single-run hands so historical rows and normal hands look
    // identical. Column added by migration 20260826_hand_history_rit_boards.
    rit_boards: params.ritBoards?.length ? params.ritBoards : null,
    ...(params.cadence ? { cadence: params.cadence } : {}),
    started_at: startedAtIso,
    ended_at: endedAtIso,
    winners: params.winners,
    // Multi-board hands, and any hand with a LOW half (2026-09-04): those are
    // the hands whose merged `winners` cannot tell the story. NULL keeps every
    // other single-board row byte-identical.
    winners_by_board: params.winnersByBoard?.some((w) => w.board > 1 || w.low)
      ? params.winnersByBoard
      : null,
    // Dan section 29. NULL rather than [] on a hand with no recorded
    // breakdown, so "this hand predates the column" and "this hand had one
    // uncontested pot" are not the same value to attributeKnockout().
    pots: params.pots?.length
      ? params.pots.map((pot) => ({
          ...pot,
          ...(params.perPotAwards?.length
            ? {
                awards: params.perPotAwards
                  .filter((award) => award.potIndex === pot.index)
                  .map((award) => ({
                    userId: award.userId,
                    amount: award.amount,
                    potIndex: award.potIndex,
                    low: award.low,
                    ...(award.board == null ? {} : { board: award.board }),
                  })),
              }
            : {}),
        }))
      : null,
    // The stored roster is the RLS key (players @> [{userId}]): ids are never
    // scrubbed, only the names, and only at an anonymous table.
    players: anonymousHandRoster(params.players, params.anonymous === true),
    actions: acceptedActions,
    hole_cards: holeCardsPayload,
    board: boardPayload,
    button_seat: params.buttonSeat ?? null,
    // SHOWDOWN POLISH 2026-08-25: null (not []) on a hand with no showdown,
    // so "predates the column" and "no showdown happened" read the same as
    // every other nullable jsonb here.
    showdown: params.showdownReveal?.length ? params.showdownReveal : null,
    daily_mission_events: params.dailyMissionEvents?.length ? params.dailyMissionEvents : null,
    // RETENTION FIX 2026-08-21: has_human has existed since the retention work
    // and NOTHING has ever set it — it was NULL on all 1,509,240 rows. It is
    // the flag sp_prune_hand_history() uses to spare hands with a human in
    // them from the 7-day purge, so for its entire existence the purge has
    // been deleting human hands along with the horse traffic it was aimed at.
    // Undefined (not false) when the caller cannot tell us, so we never assert
    // "no humans here" on a hand we simply have no roster for.
    ...(rosterHasHuman === undefined ? {} : { has_human: rosterHasHuman }),
  };

  const factsInput: HandFactsInput | null =
    params.handId && params.contributions && params.holeCardsAll && params.roster
      ? {
          handId: params.handId,
          tableId: params.tableId,
          clubId: params.clubId ?? null,
          tournamentId: params.tournamentId ?? null,
          handNumber: params.handNumber,
          gameVariant: params.gameVariant,
          bigBlind: params.bigBlind,
          playedAt: endedAtIso,
          buttonSeat: params.buttonSeat ?? null,
          rakeAmount: params.rakeAmount,
          boardLength: params.communityCards?.length ?? 0,
          holeCardsAll: params.holeCardsAll!,
          contributions: params.contributions!,
          dealtStacksAtDeal:
            params.dealtStacksAtDeal ?? dealtStacksFromAtomicCommit(params.atomicCommit),
          allInRunoutWitness: params.allInRunoutWitness,
          winners: params.winners,
          actions: params.actions,
          roster: params.roster!,
          nitGame: params.nitGame,
          isBombPot: Boolean(params.bombPot),
        }
      : null;

  const horseReviewInput: HorseReviewInput | null = factsInput
    ? {
        handId: params.handId!,
        tableId: params.tableId,
        clubId: params.clubId ?? null,
        tournamentId: params.tournamentId ?? null,
        gameVariant: params.gameVariant,
        bigBlind: params.bigBlind,
        playedAt: endedAtIso,
        potSize: params.potSize,
        board: params.communityCards ?? null,
        // 2026-09-30: every board, so a double-board bomb pot or a run-it-twice
        // hand is not judged on board 1 alone.
        boards: [
          params.communityCards,
          params.communityCards2,
          params.communityCards3,
          ...(params.ritBoards ?? []),
        ].filter((b): b is string[] => Array.isArray(b) && b.length > 0),
        holeCardsAll: factsInput.holeCardsAll,
        contributions: factsInput.contributions,
        winners: params.winners,
        actions: params.actions,
        roster: factsInput.roster,
        // 2026-09-05: the rake is part of the result (horse_daily_nets.rake_bb),
        // and the button places the blinds for horse_daily_play.
        rakeAmount: params.rakeAmount,
        // 2026-09-06: THE DROP IS THE RAKE AND THE JACKPOT. On 2026-09-06 the
        // fleet's residual after rake was -1,778bb and the day's BBJ drop was
        // 1,761bb - a 1% match. Both halves of the drop must reach the horse
        // row or the tuner reads the house take as a leak.
        bbjAmount: params.bbjAmount ?? 0,
        buttonSeat: params.buttonSeat ?? null,
        // 2026-09-06: a floored table's play is measured separately - the
        // horse is required to be loose there.
        vpipFloor: params.vpipFloor ?? 0,
        nearBubbleOrPayJump: params.nearBubbleOrPayJump,
        tournamentStage: params.tournamentStage ?? null,
        dealtStacksAtDeal: factsInput.dealtStacksAtDeal,
      }
    : null;

  // Protocol-2 commits carry the complete private fact rows in their immutable
  // receipt. The projector persists them before deleting the durable outbox
  // claim. Folded holdings never enter `row`/hand_history.
  if (factsInput && params.atomicCommit.acceptedPostCommitFacts) {
    const statsFacts = await writeHandFacts({
      ...factsInput,
      collectOnly: true,
      horseHoleCardsAccepted: await horseHoleCardsBasisContract(),
    });
    if (!statsFacts) {
      throw new Error('atomic hand commit refused (stats_facts_unavailable)');
    }
    if (
      horseReviewInput &&
      process.env.HORSE_NET_ROLLUP_ENABLED !== 'false' &&
      process.env.HORSE_PLAY_ROLLUP_ENABLED !== 'false' &&
      (await horseDailyRollupContract())
    ) {
      statsFacts.horse_rollups = buildHorseDailyRollupFacts(horseReviewInput);
    }
    params.atomicCommit.acceptedPostCommitFacts.stats_facts = statsFacts;
  }

  const bombUnits = (params.bombAwardUnits ?? []).map((u) => ({
    table_id: params.tableId,
    hand_number: params.handNumber,
    pot_index: u.pot_index,
    board: u.board ?? 1,
    side: u.side ?? 'high',
    user_id: u.user_id,
    amount: u.amount,
    hand_name: u.hand_name ?? null,
  }));
  // Capture the original producer's terminal before a lost response or lease
  // handoff can separate the atomic commit from the worker observation.
  let capturedAcceptedTerminal: AcceptedTerminalTransport | null = null;
  const horseTurnClocks = privateHorseTurnClocks(params.actions);
  try {
    if (params.atomicCommit.acceptedPostCommitFacts && params.handId) {
      const terminal = captureAcceptedTerminal(
        resolveReleaseIdentity().releaseSha,
        params.atomicCommit.leaseGeneration,
        {
          generation: params.handNumber,
          fence: `${params.tableId}:${params.handNumber}:${params.atomicCommit.leaseGeneration}:observe`,
          handKey: `${params.tableId}:${params.handNumber}`,
          committedHandId: params.handId,
          actions: acceptedActions,
          ...(horseTurnClocks.length ? { horseTurnClocks } : {}),
          bigBlind: params.bigBlind,
          showdown: params.showdownReveal ?? null,
          scope: readScopeOf(
            params.gameVariant,
            params.holeCardsAll?.size ?? params.roster?.length ?? params.players?.length ?? 0
          ),
        }
      );
      capturedAcceptedTerminal = terminal;
      if (terminal) params.atomicCommit.acceptedPostCommitFacts.horse_accepted_terminal = terminal;
    }
  } catch (cause) {
    reportError(cause, 'HandHistory.accepted_terminal_capture_failed');
  }
  const inserted = await insertHandHistoryRow(row, bombUnits, params.atomicCommit);
  const handId = inserted.id;
  // HVH2D-EXE-002: the row above omits public_memory_domain without a word
  // when the producer's value is not valid, and the exact-memory trigger then
  // skips the hand. Count the accepted hand once, here: every identical retry
  // finished inside the await above, and a refused commit never reaches this.
  countLoggedHandMemoryDomain(params);
  if (params.atomicCommit.acceptedPostCommitFacts?.stats_facts) {
    releaseHandFactsCapture(params.tableId, params.handNumber);
  }

  // OPPONENT HUD (2026-11-20, lane OPPONENT-HUD): the accepted hand updates the Horses' shared lifetime memory of
  // everyone dealt in (public fields only; the store never reads a card). Fire and forget; never throws.
  opponentHudOnAcceptedHand({ ...row, id: handId, created_at: endedAtIso });
  // THE SMARTER HUD (2026-12-03, lane FORMAT-VERSUS): the same accepted hand feeds the player HUD's format and
  // versus profiles (public fields only). Behind the runtime setting playerHud.rollout (0 off, 1 beta list, 2
  // every entitled seated player; the env PLAYER_VIP_HUD=off is a hard off): off, the call returns at its first line
  // and nothing is copied, parsed, read or written. It never throws and nothing here waits on it.
  // The public/RLS roster may include non-dealt chairs. Supply only authoritative dealt IDs, never cards.
  playerHudOnAcceptedHand(row, handId, endedAtIso, () =>
    params.anonymous === false ? params.holeCardsAll?.keys() : undefined
  );

  // Observe only after the authoritative transaction accepts the hand above.
  // ROOT-CAUSE CAPACITY FIX (2026-09-08): HorseMind now lives beside
  // HorseLogic in the sole worker FIFO. Enqueueing establishes the ordering:
  // this observation is ahead of every decision the table can request next.
  // Waiting for its ACK here would instead hold this table's settlement behind
  // older work from every other table in the process. Graceful worker shutdown
  // drains every accepted entry, so the durable hand commit can return as soon
  // as the observation has been accepted into the FIFO.
  try {
    const handKey = `${params.tableId}:${params.handNumber}`;
    const acceptedActorRoster = acceptedRosterForObservation(
      inserted.stackResult,
      params.tableId,
      params.handNumber,
      handId
    );
    // P14.2: private only. Absent (never undefined-valued) is the explicit unknown.
    const acceptedRosterField = acceptedActorRoster ? { acceptedActorRoster } : {};
    const variant = memoryVariant(params.gameVariant);
    const dealt = params.holeCardsAll?.size ?? params.roster?.length ?? params.players?.length ?? 0;
    // 2026-11-24 (incident 1e532243): never hold logHandHistory / postHandTasks /
    // next-hand start on the observe-only opponent-memory read. Detach at process
    // root (service actor) so completed-hand learning runs off the critical path
    // and never competes with tournament dealing on EventDbBulkhead or leases.
    const dispatchCompletedHandObservation = bindToProcessRoot(async () => {
      try {
        let durableOpponentProfiles: DurableOpponentProfile[] | undefined;
        // A failed read is named, so the worker can tell it from a read that found no saved row.
        let durableOpponentProfilesReadFailed = false;
        if (variant && (await horseOpponentMemorySchema()) === 'installed') {
          durableOpponentProfiles = [];
          try {
            const actors = [
              ...new Set(
                acceptedActions
                  .map((a) => a.userId)
                  .filter((id): id is string => typeof id === 'string' && id.length > 0)
              ),
            ];
            if (actors.length)
              durableOpponentProfiles = await (
                params.publicMemoryDomain === undefined
                  ? // Legacy completed-hand read: its own admission gate, never the decision gate (M1).
                    (
                      ids: string[],
                      v: string,
                      mode: 'cash' | 'tournament',
                      size: 'hu' | 'short' | 'full'
                    ) =>
                      readHorseOpponentProfiles(
                        ids,
                        v,
                        mode,
                        size,
                        undefined,
                        admitCompletedHandExactRead
                      )
                  : (
                      ids: string[],
                      v: string,
                      mode: 'cash' | 'tournament',
                      size: 'hu' | 'short' | 'full'
                    ) =>
                      readExactHorseOpponentProfiles(ids, v, mode, size, params.publicMemoryDomain)
              )(
                actors,
                variant,
                params.tournamentId ? 'tournament' : 'cash',
                dealt <= 2 ? 'hu' : dealt <= 5 ? 'short' : 'full'
              );
          } catch (error) {
            durableOpponentProfilesReadFailed = true;
            if (isOpponentMemoryBusyRefusal(error))
              reportThrottled(
                'HandHistory.durable_opponent_read',
                'opponent memory unavailable: busy - completed-hand read refused at admission'
              );
            else reportError(error, 'HandHistory.durable_opponent_read');
          }
        }
        const observation = getLiveHorseDecisionWorker().observeCompletedHand({
          ...(params.publicMemoryDomain !== undefined
            ? { publicMemoryDomain: params.publicMemoryDomain }
            : {}),
          // STYLE READ M1: the format is known from the hand itself; the style learner needs no durable row.
          ...(publicMemoryDomainIsValid(params.publicMemoryDomain)
            ? { styleMemoryMode: params.tournamentId ? ('tournament' as const) : ('cash' as const) }
            : {}),
          // F2: the persisted has_human value (absent when the roster is unknown, as the row omits it)
          ...(rosterHasHuman === undefined ? {} : { styleHasHuman: rosterHasHuman }),
          durableOpponentProfiles,
          ...(durableOpponentProfilesReadFailed
            ? { durableOpponentProfilesRead: 'failed' as const }
            : {}),
          generation: params.handNumber,
          fence: [
            params.tableId,
            params.handNumber,
            params.atomicCommit.leaseGeneration ?? 'unleased',
            'observe',
          ].join(':'),
          handKey,
          committedHandId: handId,
          actions: acceptedActions,
          horseTurnClocks: horseTurnClocks.length ? horseTurnClocks : undefined,
          bigBlind: params.bigBlind,
          showdown: params.showdownReveal ?? null,
          // omahaBetReadIsPerOpponent's learner (HorseOmahaBetRead): the revealed holdings this row stores as
          // hole_cards and its board, for a one-board non-bomb hand only.
          ...(holeCardsPayload &&
          boardPayload &&
          !params.bombPot &&
          !params.communityCards2?.length &&
          !params.communityCards3?.length &&
          !params.ritBoards?.length
            ? { betReadShown: holeCardsPayload, betReadBoard: boardPayload }
            : {}),
          riverCallContext: {
            variant: params.gameVariant,
            boardCount: Math.max(
              params.ritBoards?.length ?? 0,
              params.communityCards3?.length ? 3 : params.communityCards2?.length ? 2 : 1
            ),
          },
          // HorseWinnerRead: every dealt player's net, from the committed hand.
          ...(params.contributions
            ? { results: handNetResults(params.contributions, params.winners) }
            : {}),
          // V45: the hand's scope - card family and how many were dealt in.
          scope: readScopeOf(
            params.gameVariant,
            params.holeCardsAll?.size ?? params.roster?.length ?? params.players?.length ?? 0
          ),
          ...(capturedAcceptedTerminal?.observation ?? {}),
          ...acceptedRosterField,
        });
        void observation.catch((error) =>
          reportError(error, 'HandHistory.horse_mind_observation_failed')
        );
      } catch (error) {
        reportError(error, 'HandHistory.horse_mind_observation_failed');
        /* observation must never endanger settlement */
      }
    });
    const pendingObservation = dispatchCompletedHandObservation().finally(() => {
      pendingHandHistoryObservations.delete(pendingObservation);
    });
    pendingHandHistoryObservations.add(pendingObservation);
  } catch (error) {
    reportError(error, 'HandHistory.horse_mind_observation_failed');
    /* observation must never endanger settlement */
  }

  // Rolling protocol-1 engines do not carry the immutable private facts. Keep
  // their legacy non-blocking writer until the protocol is fully retired.
  if (handId && factsInput) {
    if (!params.atomicCommit.acceptedPostCommitFacts?.stats_facts) {
      void writeHandFacts({ ...factsInput, handId });
    }
    // (V16 deep-read observation moved ABOVE the handId gate — V28 audit.)

    // HORSE HAND REVIEW 2026-08-26 (Dan): every horse that won or lost 20bb+
    // in this hand gets a review row with leak tags — same exact in-memory
    // inputs as the fact write above, same fire-and-forget contract.
    if (horseReviewInput)
      void recordHorseHandReviews({
        ...horseReviewInput,
        handId,
        rollupsInAcceptedFacts: Boolean(
          params.atomicCommit.acceptedPostCommitFacts?.stats_facts?.horse_rollups
        ),
      });
  }

  // PER-HAND OPTION RECEIPTS (2026-11-25): one row per receipt, only for a committed hand a person was dealt
  // into, never for an all-Horse hand. Same fire-and-forget contract as the fact and review writes above.
  if (
    handId &&
    inserted.settlementCommitted &&
    handWritesOptionReceipts(rosterHasHuman, params.horseOptionReceipts)
  )
    void writeHorseHandReceipts(handId, params.horseOptionReceipts);

  // THE TRIAL (2026-12-03): one row per in-trial decision, only for a committed hand a person was dealt into. Same
  // fire-and-forget contract as the receipts above; absent on every hand while no trial runs.
  if (
    handId &&
    inserted.settlementCommitted &&
    rosterHasHuman === true &&
    params.horseTrialReceipts?.length
  )
    void writeHorseTrialReceipts(
      trialReceiptRows(handId, params.horseTrialReceipts, {
        paid: params.winners,
        contributions: params.contributions,
        roster: params.roster,
        bigBlind: params.bigBlind,
      })
    );

  const publicFrame = inserted.settlementCommitted
    ? publicHandStatsFrame({
        tableId: params.tableId,
        handNumber: params.handNumber,
        handId,
        facts: params.atomicCommit.acceptedPostCommitFacts?.stats_facts?.facts,
        timestamp: Date.now(),
        actions: acceptedActions,
        bigBlind: params.bigBlind,
      })
    : null;
  return {
    ...(publicFrame ? { publicStatsFrame: publicFrame } : {}),
    handId,
    settlementCommitted: inserted.settlementCommitted,
    stackResult: inserted.stackResult,
  };
}

/**
 * P14.2: THE ACCEPTED ROSTER RIDES THE PRIVATE OBSERVATION, NEVER THE MONEY.
 *
 * The settlement door builds the hand's accepted actor roster inside its own
 * transaction on first acceptance, stores it only in its protected
 * discriminator row (the post-commit payload and its hashes are unchanged),
 * and returns it, or the stored one on replay, as `accepted_roster` on the
 * private success receipt. Only a 'captured' capsule
 * that validates and binds to this exact table, hand number and history id
 * becomes the completed-hand observation's `acceptedActorRoster` transport.
 * 'unavailable', 'legacy_missing', an absent field (an older door, or a path
 * without post-commit obligations) or a malformed value all observe without a
 * roster. This runs after the hand is committed and can neither throw into
 * settlement nor change the value logHandHistory returns; a malformed value is
 * reported by name, never by its contents. It is never broadcast, projected or
 * sent to a client.
 */
function acceptedRosterForObservation(
  receipt: Record<string, unknown> | undefined,
  tableId: string,
  handNumber: number,
  historyId: string
): ReturnedRosterTransport | undefined {
  try {
    if (!receipt || !Object.hasOwn(receipt, ACCEPTED_ROSTER_RESULT_FIELD)) return undefined;
    const read = readAcceptedRosterReturn(receipt[ACCEPTED_ROSTER_RESULT_FIELD], {
      tableId,
      handNumber,
      historyId,
      payloadDigest: receipt.post_commit_payload_hash,
    });
    if (read.status === 'captured') return read.transport;
    if (read.status === 'malformed') {
      reportError(new Error(read.reason), 'HandHistory.accepted_roster_unusable', {
        tableId,
        handNumber,
      });
    }
  } catch (error) {
    reportError(error, 'HandHistory.accepted_roster_unusable', { tableId, handNumber });
  }
  return undefined;
}

// ═══════════════════════════════════════════════════════════════════════════════
// THE WRITE ITSELF — one idempotent atomic authority
// ═══════════════════════════════════════════════════════════════════════════════

type HandHistoryRow = Record<string, unknown> & { hand_number: number; table_id: string };

/**
 * Commit one accepted hand. Every retry reuses an identical, deeply captured
 * request against the database's idempotent transaction. There is no
 * history-only writer and no process-local recovery owner.
 */
async function insertHandHistoryRow(
  row: HandHistoryRow,
  bombAwardUnits: Record<string, unknown>[],
  atomicCommit: AtomicHandCommitInput
): Promise<{
  id: string;
  settlementCommitted: boolean;
  stackResult?: Record<string, unknown>;
}> {
  type AtomicCommitResult = TournamentStackProof &
    Record<string, unknown> & {
      success?: boolean;
      atomic_hand_commit?: boolean;
      history_id?: string;
      reason?: string;
      error?: unknown;
    };
  const hasLeaseInstance = typeof atomicCommit.leaseInstanceId === 'string';
  const hasLeaseGeneration = typeof atomicCommit.leaseGeneration === 'string';
  const hasPostCommitObligations = atomicCommit.postCommitObligations !== undefined;
  if (hasLeaseInstance !== hasLeaseGeneration) {
    throw new Error('atomic hand commit refused (incomplete_lease_authority)');
  }
  if (
    hasLeaseInstance &&
    (atomicCommit.leaseInstanceId!.trim().length === 0 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        atomicCommit.leaseGeneration!
      ))
  ) {
    throw new Error('atomic hand commit refused (invalid_lease_authority)');
  }
  if (hasPostCommitObligations && !hasLeaseInstance) {
    throw new Error('atomic hand commit refused (post_commit_requires_exact_lease)');
  }
  if (hasPostCommitObligations && !atomicCommit.acceptedPostCommitFacts) {
    throw new Error('atomic hand commit refused (post_commit_facts_missing)');
  }
  // Capture the complete accepted request before yielding. Engine-owned arrays
  // may change while a response is lost; a retry must retain the original facts.
  const payload = structuredClone({
    p_table_id: row.table_id,
    p_hand_number: row.hand_number,
    p_stacks: atomicCommit.stacks,
    p_rake: atomicCommit.rake,
    p_bbj: atomicCommit.bbj,
    p_ref: atomicCommit.ref ?? null,
    p_inflow: atomicCommit.inflow ?? null,
    p_hand_row: atomicCommit.acceptedPostCommitFacts
      ? {
          ...row,
          _accepted_post_commit_facts: atomicCommit.acceptedPostCommitFacts,
        }
      : row,
    p_units: bombAwardUnits,
    ...(hasLeaseInstance
      ? {
          p_instance_id: atomicCommit.leaseInstanceId!,
          p_lease_generation: atomicCommit.leaseGeneration!,
        }
      : {}),
    ...(hasPostCommitObligations
      ? { p_post_commit_obligations: atomicCommit.postCommitObligations! }
      : {}),
  });
  let lastError = 'no response';
  let rollbackRetries = 0;
  const rollbackRetryDelays = [250, 1_000] as const;
  let submission:
    | { p_submission_id: string; p_instance_id: string; p_lease_generation: string }
    | undefined;
  let submissionHash: string | undefined;

  // Every retry is the same idempotent transaction.  This loop exists only
  // for ambiguous transport and the narrowly qualified rollback envelope below.
  // Lost responses remain unknown; no alternate writer or per-seat fallback.
  for (let attempt = 0; attempt <= HAND_COMMIT_RETRY_DELAYS_MS.length; attempt++) {
    try {
      try {
        atomicCommit.assertLeaseAuthority?.();
      } catch (lapse) {
        // Retain first, refuse second (see retainLapsedOriginalForSuccessor).
        if (
          atomicCommit.retainWhenLeaseLapses === true &&
          hasPostCommitObligations &&
          !submission &&
          isLeaseProofLapse(lapse)
        ) {
          throw await retainLapsedOriginalForSuccessor(payload, lapse);
        }
        throw lapse;
      }
      if (hasPostCommitObligations && !submission) {
        // A process-local clone cannot survive a terminal engine refusal. First
        // retain the exact original request under its current lease. An unknown
        // acknowledgement re-enters this same idempotent door within the
        // existing attempt budget; it never starts a financial write.
        const retained = await supabase.rpc('fn_ca_retain_hand_submission', {
          p_request: payload,
        });
        if (retained.error) {
          if (
            retained.error.code === '22023' ||
            retained.error.code === '55000' ||
            isDeterministicHandCommitSqlError(retained.error)
          ) {
            throw new Error(
              `atomic hand commit refused (submission_retention_refused:${String(retained.error.code ?? 'unknown')}): ${String(retained.error.message ?? '')}`
            );
          }
          throw new Error('original hand submission acknowledgement unavailable');
        }
        const receipt = retained.data as Record<string, unknown> | null;
        if (
          receipt?.retained !== true ||
          receipt.submission_id !== payload.p_hand_row.id ||
          typeof receipt.request_hash !== 'string' ||
          !/^[0-9a-f]{64}$/.test(receipt.request_hash)
        ) {
          throw new Error('atomic hand commit refused (invalid_submission_receipt)');
        }
        submissionHash = receipt.request_hash;
        submission = {
          p_submission_id: receipt.submission_id as string,
          p_instance_id: atomicCommit.leaseInstanceId!,
          p_lease_generation: atomicCommit.leaseGeneration!,
        };
        atomicCommit.assertLeaseAuthority?.();
      }
      const { data, error } = submission
        ? await supabase.rpc('fn_ca_commit_hand_submission', submission)
        : await supabase.rpc('fn_ca_commit_hand_settlement', payload);
      if (isLedgerInvariantRefusal(error)) {
        // Deterministic: the database refused this exact transaction at
        // COMMIT and recorded the refusal outside its rollback. The identical
        // replay is refused identically, so it is a semantic refusal, not a
        // lost response.
        throw new Error(`atomic hand commit refused (ledger_invariant): ${String(error!.message)}`);
      }
      if (isDeterministicHandCommitSqlError(error)) {
        // Deterministic SQL semantic refusal (P0001 / 23505 / 23514 / etc.):
        // fail fast on attempt 0 so the engine escalates immediately as
        // authoritative_hand_semantic_refusal with hand_request_identity_v1
        // instead of retrying 13 times over 41+ seconds.
        throw new Error(
          `atomic hand commit refused (sql_semantic_refusal:${String(error!.code ?? 'unknown')}): ${String(error!.message ?? '')}`
        );
      }
      const result = (data ?? {}) as AtomicCommitResult;
      if (!error && result.success === true && result.atomic_hand_commit === true) {
        if (
          submission &&
          (result.submission_id !== submission.p_submission_id ||
            result.submission_hash !== submissionHash ||
            result.snapshot_completed !== true)
        ) {
          throw new Error('atomic hand commit refused (missing_submission_acceptance)');
        }
        if (hasPostCommitObligations && result.post_commit_obligations !== true) {
          throw new Error('atomic hand commit refused (missing_post_commit_receipt)');
        }
        const historyId = typeof result.history_id === 'string' ? result.history_id : '';
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(historyId)) {
          // Receipt extensions are private; diagnostic text must not copy the
          // entire accepted response into ordinary error reporting.
          throw new Error('atomic hand commit refused (invalid_receipt)');
        }
        const requestedHistoryId = payload.p_hand_row.id;
        if (
          typeof requestedHistoryId === 'string' &&
          historyId.toLowerCase() !== requestedHistoryId.toLowerCase()
        ) {
          throw new Error('atomic hand commit refused (receipt_identity_mismatch)');
        }
        if (
          typeof row.tournament_id === 'string' &&
          !tournamentStackProofIsExact(
            result,
            row.tournament_id,
            atomicCommit.stacks.map((stack) => stack.user_id)
          )
        ) {
          throw new Error('atomic hand commit refused (tournament_stack_proof_invalid)');
        }
        // The authoritative transaction is already committed. Projection
        // is work-triggered and deliberately outside the dealing barrier;
        // its outbox row remains the crash/lost-notification authority.
        // This engine applies the hand's envelope next: the drain yields the
        // row to it instead of racing it for the table mutex (claim before
        // the wake; processHandPostCommitObligations releases it).
        if (hasPostCommitObligations) claimLocalPostCommitEnvelope(historyId);
        void wakeHandProjection().catch((err) =>
          reportError(err, 'HandProjection.commit_wake_failed', {
            handId: historyId,
            handNumber: row.hand_number,
          })
        );
        return {
          id: historyId,
          settlementCommitted: true,
          stackResult: result,
        };
      }
      if (!error && result.success === false && result.reason !== 'in_flight') {
        // Only this canonical core envelope proves a retryable rolled-back
        // attempt. Message wording alone and transport failure prove no rollback.
        // Keep the original captured payload and owner; never reenter the mutable
        // post-hand callback to build another request.
        const rollback =
          result.atomic_hand_commit === false &&
          result.reason === 'atomic_hand_rolled_back' &&
          (result.sqlstate === '40001' ||
            result.sqlstate === '40P01' ||
            result.sqlstate === '55P03') &&
          typeof result.table_id === 'string' &&
          result.table_id.toLowerCase() === payload.p_table_id.toLowerCase() &&
          (typeof result.hand_number === 'number' || typeof result.hand_number === 'string') &&
          String(result.hand_number) === String(payload.p_hand_number) &&
          typeof result.commit_hash === 'string' &&
          /^[0-9a-f]{64}$/.test(result.commit_hash);
        const rollbackDelay = rollbackRetryDelays[rollbackRetries];
        if (
          rollback &&
          rollbackDelay !== undefined &&
          attempt < HAND_COMMIT_RETRY_DELAYS_MS.length
        ) {
          rollbackRetries++;
          lastError = `confirmed atomic hand rollback (${String(result.sqlstate)}): ${String(result.error)}`;
          await new Promise<void>((resolve) => setTimeout(resolve, rollbackDelay));
          continue; // The loop reasserts original lease authority before dispatch.
        }
        throw new Error(
          `atomic hand commit refused (${result.reason ?? 'unknown'}): ${String(result.error ?? 'receipt_detail_redacted')}`
        );
      }
      lastError = error?.message ?? String(result.reason ?? result.error ?? 'in_flight');
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      // A semantic refusal is deterministic. Retrying it would only hide a
      // broken invariant behind delay.
      if (/atomic hand commit refused/.test(lastError)) throw err;
    }

    const delayMs = HAND_COMMIT_RETRY_DELAYS_MS[attempt];
    if (delayMs !== undefined) {
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw new Error(
    `[DB] authoritative hand commit failed for table ${row.table_id} hand #${row.hand_number} after ${HAND_COMMIT_RETRY_DELAYS_MS.length + 1} identical attempts: ${lastError}`
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// Bible V8 §2.18 — the four tiers, DERIVED
// ═══════════════════════════════════════════════════════════════════════════════

/** A row as it is actually stored in hand_history (snake_case). */
export interface StoredHandHistoryRow {
  id?: string;
  table_id: string;
  tournament_id?: string | null;
  hand_number: number;
  game_variant: string;
  small_blind: number;
  big_blind: number;
  pot_size: number;
  rake_amount: number;
  bbj_amount?: number | null;
  community_cards?: string[] | null;
  board?: unknown;
  hole_cards?: Record<string, { rank: string; suit: string }[]> | null;
  button_seat?: number | null;
  started_at?: string | null;
  ended_at?: string | null;
  created_at?: string | null;
  winners?:
    | {
        userId: string;
        amount: number;
        potIndex?: number;
        hand?: { name: string; ranking: number };
      }[]
    | null;
  players?: { userId: string; username: string; seat: number; stack: number }[] | null;
  actions?:
    | {
        seat: number;
        userId?: string;
        action: string;
        amount?: number;
        timestamp?: number;
        stage: string;
      }[]
    | null;
}

/**
 * Materialise the 4-tier hand-history package from a STORED hand_history row.
 *
 * This is the code that used to run on every settlement and write four extra
 * JSONB columns. It runs on demand instead, because every tier is a pure
 * function of what the row already stores:
 *
 *   Tier 1 raw_events       <- actions (re-keyed with a sequence number and a
 *                              resolved userId)
 *   Tier 2 audit_log        <- the row's own scalar columns, re-packed
 *   Tier 3 player_summaries <- players + winners + actions
 *   Tier 4 dispute_review   <- the other three, plus the board, the revealed
 *                              holdings and the button
 *
 * Storing them cost three redundant copies of the largest payload on the
 * platform (hand_history takes 238,583 rows and roughly a gigabyte a day) and
 * added no information.
 *
 * REVIEW FIXES 2026-08-20 — the first version was dead code AND wrong in three
 * ways, which mattered because "the tiers are derivable" is the stated reason
 * for not applying supabase/migrations/20260417_hand_history_4tier.sql:
 *
 *   1. It took the SETTLEMENT input shape (camelCase: tableId, handNumber,
 *      communityCards) while its own doc said to call it with a row read back
 *      out of hand_history — which is snake_case. There was no adapter, so it
 *      could not actually be called the documented way at all. It now takes the
 *      stored row.
 *   2. It called the stack `startStack`. It is the ENDING stack: settlement
 *      mutates SeatedPlayer.stack in place (bounties, payouts) BEFORE
 *      postHandTasks runs, and that same array is what is persisted. Dispute
 *      tooling trusting `startStack` would have been wrong on every hand. It is
 *      `stackAfterSettlement` now, and the starting stack is reconstructed
 *      where the data allows it.
 *   3. It called the winner's award `netResult`. It is gross — the player's own
 *      contributions were never subtracted, and every loser read 0 rather than
 *      their loss. It is `amountWon` now, with `contributed` and `net` derived
 *      from the action log so the honest number is available too.
 *
 * `contributed` is reconstructed per street from the action log: bet/raise and
 * all-in amounts are the raise-TO level for that street, so a player's street
 * contribution is the maximum level they reached on it, while a call adds
 * chips directly. Blinds and antes are NOT in the action log, so this
 * undercounts by the forced money — `contributedIncludesBlinds: false` says so
 * rather than quietly pretending otherwise.
 */
export function buildHandHistoryTiers(hand: StoredHandHistoryRow) {
  const players = hand.players ?? [];
  const actions = hand.actions ?? [];
  const winners = hand.winners ?? [];
  const board = hand.community_cards ?? [];

  const rawEvents = actions.map((a, idx) => ({
    seq: idx,
    seat: a.seat,
    userId: a.userId || players.find((p) => p.seat === a.seat)?.userId || 'unknown',
    action: a.action,
    amount: a.amount ?? 0,
    stage: a.stage,
    timestamp: a.timestamp ?? 0,
  }));

  const auditLog = {
    table_id: hand.table_id,
    tournament_id: hand.tournament_id ?? null,
    hand_number: hand.hand_number,
    game_variant: hand.game_variant,
    blinds: { sb: hand.small_blind, bb: hand.big_blind },
    pot_size: hand.pot_size,
    rake: hand.rake_amount,
    bbj_fee: hand.bbj_amount ?? 0,
    board,
    button_seat: hand.button_seat ?? null,
    player_count: players.length,
    action_count: actions.length,
    went_to_showdown: Object.keys(hand.hole_cards ?? {}).length > 0,
    started_at: hand.started_at ?? null,
    ended_at: hand.ended_at ?? null,
    created_at: hand.created_at ?? null,
  };

  /** Chips a seat put in voluntarily, per the action log (excludes blinds/antes). */
  const contributedBySeat = new Map<number, number>();
  const levelByStreet = new Map<string, number>(); // `${seat}:${stage}` -> highest level
  for (const a of actions) {
    const key = `${a.seat}:${a.stage}`;
    const amt = a.amount ?? 0;
    if (amt <= 0) continue;
    if (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') {
      // These carry the raise-TO level for the street; take the highest.
      levelByStreet.set(key, Math.max(levelByStreet.get(key) ?? 0, amt));
    } else if (a.action === 'call') {
      // A call records the chips actually added.
      levelByStreet.set(key, (levelByStreet.get(key) ?? 0) + amt);
    }
  }
  for (const [key, level] of levelByStreet) {
    const seat = Number(key.split(':')[0]);
    contributedBySeat.set(
      seat,
      Math.round(((contributedBySeat.get(seat) ?? 0) + level) * 100) / 100
    );
  }

  const playerSummaries = players.map((p) => {
    const winRecord = winners.find((w) => w.userId === p.userId);
    const playerActions = actions.filter((a) => a.seat === p.seat || a.userId === p.userId);
    const amountWon = winRecord ? winRecord.amount : 0;
    const contributed = contributedBySeat.get(p.seat) ?? 0;
    return {
      userId: p.userId,
      username: p.username,
      seat: p.seat,
      /**
       * The stack AFTER settlement — payouts and bounties are already applied.
       * `hand_history.players[].stack` has always meant this; only the old
       * label said otherwise.
       */
      stackAfterSettlement: p.stack,
      /** Reconstructed: what they held before the pot was awarded. */
      stackBeforePayout: Math.round((p.stack - amountWon) * 100) / 100,
      amountWon,
      contributed,
      net: Math.round((amountWon - contributed) * 100) / 100,
      contributedIncludesBlinds: false,
      handName: winRecord?.hand?.name ?? null,
      handRanking: winRecord?.hand?.ranking ?? null,
      revealedCards: hand.hole_cards?.[p.userId] ?? null,
      actionCount: playerActions.length,
      folded: playerActions.some((a) => a.action === 'fold'),
      wentAllIn: playerActions.some((a) => a.action === 'all_in'),
    };
  });

  return {
    raw_events: rawEvents,
    audit_log: auditLog,
    player_summaries: playerSummaries,
    dispute_review: {
      raw_events: rawEvents,
      audit_log: auditLog,
      player_summaries: playerSummaries,
      community_cards: board,
      revealed_hole_cards: hand.hole_cards ?? {},
      pot_breakdown: winners,
      button_seat: hand.button_seat ?? null,
      integrity_hash: `${hand.table_id}:${hand.hand_number}`,
    },
  };
}

/** Every contributor's net for the winner read: chips taken out less chips put in. */
export function handNetResults(
  contributions: ReadonlyMap<string, number>,
  winners: ReadonlyArray<{ userId?: string; amount?: number }> | null | undefined
): Array<{ user_id: string; net: number }> {
  const won = new Map<string, number>();
  for (const w of winners ?? []) {
    if (!w?.userId) continue;
    won.set(w.userId, (won.get(w.userId) ?? 0) + (Number(w.amount) || 0));
  }
  const ids = new Set([...contributions.keys(), ...won.keys()]);
  return [...ids].map((id) => ({
    user_id: id,
    net: Math.round(((won.get(id) ?? 0) - (contributions.get(id) ?? 0)) * 100) / 100,
  }));
}
