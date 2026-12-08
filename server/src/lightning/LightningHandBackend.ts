import { actorRole, confirmedSeatRole } from '../engine/HorseConfirmedSeatRole.js';
/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  THE LIGHTNING DEALER'S DOORS TO THE DATABASE (Lightning Phase 6, 2026-09-27)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Every database call a LightningHandHost makes goes through this one
 * interface, so the host is testable with an in-memory backend and the
 * production backend is the only place a jsonb answer becomes a type.
 *
 * THE CONTRACT (the SQL side owns it; this file honours it and nothing more):
 *
 *   fn_lightning_instance_begin_dealing(p_instance_id, p_deal_window, p_now)
 *       -> {ok, dealing, hand_id, reason}
 *   fn_next_hand_number() -> bigint                         (the physical allocator)
 *   fn_lightning_bind_hand_number(p_instance_id, p_hand_number)
 *       -> {ok, hand_id, hand_number, host_table_id, reason}
 *   fn_lightning_instance_keepalive(p_instance_id, p_extend, p_now) -> {ok, reason}
 *   fn_lightning_instance_abandon(p_instance_id, p_reason, p_now) -> {ok, abandoned}
 *   fn_lightning_fast_fold(p_hand_id, p_player_id, p_request_id, p_fold_type)
 *       -> {ok, reason}   'fast' | 'normal' free the player now; 'fold_watch' at hand end
 *   fn_lightning_settle_hand(p_hand_id, p_request_id, p_host_table_id,
 *                            p_lease_instance, p_lease_generation, p_results,
 *                            p_rake, p_bbj, p_hand_row)
 *       -> {ok, hand_id, hand_history_id, hand_number, deltas, receipt_hash, reason}
 *   fn_ca_process_hand_post_commit_obligations(p_hand_id)   (handProjection.ts)
 *   insert_hole_cards(p_table_id, p_hand_number, p_cards)   (the physical path's)
 *
 * The participants are read from `lightning_hand_player` (seat, position,
 * blind_role, stack_before, pool_slot_id), the room each one is shown the
 * hand in from `lightning_pool_slot.pool_session_id`, and the seat identity
 * from `profiles` through the same SEATED_PROFILE_SELECT and arenaPlayerName
 * the physical roster uses. None of it is ever sent to a client except the
 * name and picture a physical seat already shows.
 */
import { supabase } from '../services/supabase/client.js';
import { isLightningLaneFunction, lightningLaneCall } from '../services/lightningLaneSession.js';
import { lightningFoldSessionCall } from '../services/lightningFoldSession.js';
import { SEATED_PROFILE_SELECT } from '../services/supabase/tableAvatar.js';
import { arenaPlayerName, type ArenaNameProfile } from '../services/supabase/arenaPlayerName.js';
import { loadTable } from '../services/supabase/tables.js';
import { processHandPostCommitObligations } from '../services/supabase/handProjection.js';
import { lightningAnchorTimeBanks } from '../services/supabase/lightningAnchor.js';
import { isUuid } from './LightningRpc.js';
import { countStoredHandMemoryDomain } from '../services/supabase/handMemoryDomainSignal.js';
import { opponentHudOnAcceptedHand } from '../services/OpponentHudStore.js';
import { playerHudOnAcceptedHand } from '../services/playerHud/PlayerHudFormatStore.js';
import { integrityFeed } from '../integrity/IntegrityFeed.js';
import type { HandHistoryRow } from '../integrity/HandEventAdapter.js';

/** One formed seat, as the formation barrier wrote it. */
export interface LightningParticipant {
  playerId: string;
  /** The pool session: the room this player is shown the hand in. Never the instance. */
  poolSessionId: string;
  seat: number;
  position: string | null;
  blindRole: string;
  stackBefore: number;
  username: string;
  avatarUrl: string;
  equippedFrame: string;
  equippedAura: string;
  /** The horse's input device only (CLAUDE.md 10.5); never serialized to a client. */
  isHorse: boolean;
  /** The horse's own style and mods (profiles.horse_profile), as a physical seat carries it. */
  horseProfile?: unknown;
}

/** The host table's rules: the same columns the physical engine deals from. */
export type LightningHostRules = Record<string, any> & {
  id: string;
  small_blind: number;
  big_blind: number;
  game_variant: string;
  max_players: number;
};

export type LightningFoldType = 'fast' | 'normal' | 'fold_watch';

export interface LightningSettleResult {
  playerId: string;
  stackAfter: number;
  contributed: number;
  won: number;
  foldType: LightningFoldType | 'none';
  showed: boolean;
}

export interface LightningSettleArgs {
  handId: string;
  requestId: string;
  hostTableId: string;
  leaseInstance: string;
  leaseGeneration: string;
  results: LightningSettleResult[];
  /** Known visibility of the dealt hand; absent historical callers cannot contribute HUD samples. */
  anonymous?: boolean;
  rake: number;
  bbj: number;
  handRow: Record<string, unknown>;
}

/** What one call answered. `transport` means the outcome is UNKNOWN. */
export type LightningCallOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string; transport?: boolean; frozen?: boolean; retryable?: boolean };

/** A table's oldest open post-commit envelope: the key of a stall episode. */
export interface LightningOldestPendingPostCommit {
  handId: string;
  handNumber: number;
  /** ISO timestamp of its commit, when known. */
  committedAt: string | null;
}

/** What the post-commit envelope answered for one hand. */
export interface LightningPostCommitOutcome {
  ok: boolean;
  reason?: string;
  oldest?: LightningOldestPendingPostCommit;
}

export interface LightningHandBackend {
  beginDealing(
    instanceId: string,
    dealWindowMs: number,
    now: Date
  ): Promise<LightningCallOutcome<{ handId: string | null }>>;
  nextHandNumber(): Promise<number>;
  bindHandNumber(
    instanceId: string,
    handNumber: number
  ): Promise<LightningCallOutcome<{ handId: string; handNumber: number; hostTableId: string }>>;
  /**
   * The formed hand's participants. `expectedPlayerIds` (the matcher's own
   * list) lets the profile read go out alongside the participant read; the
   * participant rows stay authoritative (2026-10-23 match_to_hand fix).
   */
  loadParticipants(
    handId: string,
    expectedPlayerIds?: readonly string[]
  ): Promise<LightningParticipant[]>;
  loadHostRules(hostTableId: string): Promise<LightningHostRules>;
  insertHoleCards(
    hostTableId: string,
    handNumber: number,
    rows: Array<{ user_id: string; seat_number: number; cards: unknown }>
  ): Promise<void>;
  keepalive(instanceId: string, extendMs: number, now: Date): Promise<LightningCallOutcome<null>>;
  abandon(instanceId: string, reason: string, now: Date): Promise<LightningCallOutcome<null>>;
  fastFold(
    handId: string,
    playerId: string,
    requestId: string,
    foldType: LightningFoldType,
    /** The chips the folder has put in this hand's pot (p_committed). */
    committed: number
  ): Promise<LightningCallOutcome<null>>;
  settle(args: LightningSettleArgs): Promise<
    LightningCallOutcome<{
      handHistoryId: string;
      receiptHash: string | null;
      acceptedLeaseGeneration?: string | null;
    }>
  >;
  /**
   * fn_ca_process_hand_post_commit_obligations. `ok !== true` did not apply.
   * predecessor_pending, table_busy and obligation_lock_busy are QUEUED
   * answers (nothing written, retry); any other reason is a refusal. Since
   * 20261118073646 a queued answer names the table's oldest open envelope.
   */
  postCommit(
    handHistoryId: string,
    options?: { waitAtMostMs?: number; shouldContinue?: () => boolean }
  ): Promise<LightningPostCommitOutcome>;
  /**
   * The table's oldest open post-commit envelope, read once when a stalled
   * drain files its alert (the stall episode's key). Optional: null or absent
   * means unknown, and the drain keys the episode on its own hand.
   */
  oldestPendingPostCommit?(hostTableId: string): Promise<LightningOldestPendingPostCommit | null>;
  /** fn_time_bank_allowance_v2: extra seconds beyond the base, per player. */
  timeBankAllowance(
    userIds: string[]
  ): Promise<Map<string, { extraSeconds: number; unlimitedActivations: boolean }>>;
  /**
   * fn_consume_time_bank: the paid seconds a player spent, under a request id
   * that is the same on every retry, so a lost answer can never charge twice.
   */
  consumeTimeBank(userId: string, seconds: number, requestId: string): Promise<void>;
  /** The durable bank each player's anchor seat last persisted (worker-start seed). */
  durableTimeBanks?(
    clusterId: string,
    userIds: string[]
  ): Promise<Map<string, { remainingSeconds: number | null; usesRemaining: number | null }>>;
}

const MS = (ms: number) => `${Math.max(0, Math.round(ms))} milliseconds`;

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function refusal(data: unknown): string {
  const row = obj(data);
  const reason = row?.reason ?? row?.error;
  return typeof reason === 'string' && reason ? reason : 'refused';
}

async function call(
  fn: string,
  args: Record<string, unknown>
): Promise<{ data: unknown; error: unknown } | { thrown: unknown }> {
  try {
    // LIGHTNING'S OWN DATABASE LANE (2026-11-10): begin dealing, the hand
    // number and settlement go on the dedicated login first; null means
    // nothing reached the database, so the same call goes through PostgREST.
    if (isLightningLaneFunction(fn)) {
      const direct = await lightningLaneCall(fn, args);
      if (direct !== null) return direct;
    }
    const { data, error } = await supabase.rpc(fn, args);
    return { data, error };
  } catch (thrown) {
    return { thrown };
  }
}

/** ok:true answers pass; an error or a throw is a TRANSPORT failure (outcome unknown). */
async function okCall(
  fn: string,
  args: Record<string, unknown>
): Promise<LightningCallOutcome<Record<string, unknown>>> {
  const out = await call(fn, args);
  if ('thrown' in out) return { ok: false, reason: `${fn}_threw`, transport: true };
  if (out.error) return { ok: false, reason: `${fn}_failed`, transport: true };
  const row = obj(out.data);
  // A conservation disagreement FREEZES the Cluster rather than raising:
  // terminal, never retried and never abandoned (fn_lightning_settle_hand).
  if (row && row.ok !== true && row.frozen === true)
    return { ok: false, reason: refusal(out.data), frozen: true };
  if (!row || row.ok !== true) return { ok: false, reason: refusal(out.data) };
  return { ok: true, value: row };
}

/**
 * The relationship lightning_hand_player -> lightning_pool_slot (composite FK
 * lightning_hand_player_sits_in_its_own_slot), named so PostgREST embeds the
 * participant's own slot in the same request.
 */
export const LIGHTNING_PARTICIPANT_SELECT =
  'player_id, pool_slot_id, seat, position, blind_role, stack_before, ' +
  'slot:lightning_pool_slot!lightning_hand_player_sits_in_its_own_slot(pool_session_id)';

type LightningReadClient = Pick<typeof supabase, 'from'>;

async function readProfiles(
  client: LightningReadClient,
  ids: readonly string[]
): Promise<Map<string, Record<string, any>>> {
  const out = new Map<string, Record<string, any>>();
  if (ids.length === 0) return out;
  const { data, error } = await client
    .from('profiles')
    .select(SEATED_PROFILE_SELECT)
    .in('id', [...ids]);
  if (error) throw new Error(`profiles read failed: ${error.message}`);
  for (const p of (data ?? []) as unknown as Array<Record<string, any>>) out.set(p.id, p);
  return out;
}

/**
 * MATCH_TO_HAND (2026-10-23). This used to be three dependent reads in a row
 * (participants, then their pool slots, then their profiles). On 2026-10-23
 * 14:31:01 they took 713 + 996 + 2219 ms of PostgREST origin time, a 3.9 s
 * match_to_hand and a 5.8 s fast_fold_to_next_hand. Now the participant rows
 * carry their own slot's pool session (one embedded read) and the profiles
 * are read at the same time for the matcher's own player list. The
 * participant rows stay authoritative: a profile the hint missed is read
 * after them, so a wrong or absent hint costs time, never correctness.
 */
export async function loadLightningParticipants(
  handId: string,
  expectedPlayerIds?: readonly string[],
  client: LightningReadClient = supabase
): Promise<LightningParticipant[]> {
  const hinted = (expectedPlayerIds ?? []).filter(isUuid);
  const profilesP = readProfiles(client, hinted);
  profilesP.catch(() => undefined);
  const { data: rows, error } = await client
    .from('lightning_hand_player')
    .select(LIGHTNING_PARTICIPANT_SELECT)
    .eq('hand_id', handId);
  if (error) throw new Error(`lightning_hand_player read failed: ${error.message}`);
  const players = (rows ?? []) as unknown as Array<Record<string, any>>;
  if (players.length < 2) throw new Error('lightning hand has fewer than two participants');
  let profileById: Map<string, Record<string, any>>;
  try {
    profileById = await profilesP;
  } catch {
    // The early read failed: the participants' own read below decides.
    profileById = new Map();
  }
  const missing = players.map((p) => p.player_id as string).filter((id) => !profileById.has(id));
  if (missing.length > 0) {
    for (const [id, row] of await readProfiles(client, missing)) profileById.set(id, row);
  }
  return players.map((p) => {
    const slot = obj(Array.isArray(p.slot) ? p.slot[0] : p.slot);
    const poolSessionId = slot?.pool_session_id;
    if (!isUuid(poolSessionId)) throw new Error('participant has no pool session');
    const profile = profileById.get(p.player_id) ?? null;
    return {
      playerId: p.player_id,
      poolSessionId,
      seat: Number(p.seat),
      position: p.position ?? null,
      blindRole: p.blind_role ?? 'none',
      stackBefore: Number(p.stack_before),
      username: arenaPlayerName(profile as ArenaNameProfile | null),
      avatarUrl: profile?.avatar_url ?? '',
      equippedFrame: profile?.equipped_frame ?? '',
      equippedAura: profile?.equipped_aura ?? '',
      isHorse: profile?.is_horse === true,
      [confirmedSeatRole]: actorRole(profile?.is_horse),
      horseProfile: profile?.horse_profile ?? undefined,
    };
  });
}

/**
 * Observe-only anti-cheat feed hook for accepted Lightning hands (`INTEGRITY_FEED=on`), matching
 * `ServerTableEngineSettlement.ts`. Never throws or blocks settlement.
 */
export function ingestAcceptedLightningHandForIntegrity(
  handRow: Record<string, unknown>,
  handHistoryId: string,
  hostTableId: string,
  fallbackClubId: string | null = null,
  feed: Pick<typeof integrityFeed, 'ingestRow'> = integrityFeed
): void {
  if (process.env.INTEGRITY_FEED !== 'on') return;
  try {
    const clubId =
      typeof handRow.club_id === 'string' && handRow.club_id.trim()
        ? handRow.club_id.trim()
        : fallbackClubId;
    const tableId =
      typeof handRow.table_id === 'string' && handRow.table_id.trim()
        ? handRow.table_id.trim()
        : hostTableId;
    feed.ingestRow({
      ...(handRow as HandHistoryRow),
      id: handHistoryId,
      table_id: tableId,
      club_id: clubId,
    });
  } catch {
    /* observe-only: never affect settlement */
  }
}

/** The production backend. */
export function createSupabaseLightningHandBackend(): LightningHandBackend {
  const hostClubIds = new Map<string, string | null>();
  return {
    async beginDealing(instanceId, dealWindowMs, now) {
      const out = await okCall('fn_lightning_instance_begin_dealing', {
        p_instance_id: instanceId,
        p_deal_window: MS(dealWindowMs),
        p_now: now.toISOString(),
      });
      if (!out.ok) return out;
      const handId = out.value.hand_id;
      return { ok: true, value: { handId: isUuid(handId) ? handId : null } };
    },

    async nextHandNumber() {
      const { data, error } = await supabase.rpc('fn_next_hand_number');
      if (error) throw new Error(`fn_next_hand_number failed: ${error.message}`);
      const canonical =
        typeof data === 'number' || (typeof data === 'string' && /^[1-9][0-9]*$/.test(data));
      const n = canonical ? Number(data) : NaN;
      if (!Number.isSafeInteger(n) || n < 1000000)
        throw new Error('allocator_unsafe_or_invalid_integer');
      return n;
    },

    async bindHandNumber(instanceId, handNumber) {
      const out = await okCall('fn_lightning_bind_hand_number', {
        p_instance_id: instanceId,
        p_hand_number: handNumber,
      });
      if (!out.ok) return out;
      const v = out.value;
      if (!isUuid(v.hand_id) || !isUuid(v.host_table_id) || Number(v.hand_number) !== handNumber)
        return { ok: false, reason: 'bind_answer_invalid' };
      return {
        ok: true,
        value: { handId: v.hand_id, handNumber, hostTableId: v.host_table_id },
      };
    },

    loadParticipants(handId, expectedPlayerIds) {
      return loadLightningParticipants(handId, expectedPlayerIds);
    },

    async loadHostRules(hostTableId) {
      // The same rule row the physical engine deals from (loadTable), with
      // the club rake defaults refreshRakeConfig reads beside it. Those ride
      // loadTable's own club embed (2026-10-26): one round trip, not two.
      const table = (await loadTable(hostTableId)) as unknown as LightningHostRules;
      const clubId =
        typeof table.club_id === 'string' && table.club_id.trim() ? table.club_id.trim() : null;
      hostClubIds.delete(hostTableId);
      hostClubIds.set(hostTableId, clubId);
      while (hostClubIds.size > 1_024) {
        const oldest = hostClubIds.keys().next().value;
        if (oldest === undefined) break;
        hostClubIds.delete(oldest);
      }
      return { ...table, club_rake_defaults: table.club_id ? table.club_rake_defaults : null };
    },

    async insertHoleCards(hostTableId, handNumber, rows) {
      const { error } = await supabase.rpc('insert_hole_cards', {
        p_table_id: hostTableId,
        p_hand_number: handNumber,
        p_cards: JSON.stringify(rows),
      });
      if (error) throw new Error(`insert_hole_cards failed: ${error.message}`);
    },

    async keepalive(instanceId, extendMs, now) {
      const out = await okCall('fn_lightning_instance_keepalive', {
        p_instance_id: instanceId,
        p_extend: MS(extendMs),
        p_now: now.toISOString(),
      });
      return out.ok ? { ok: true, value: null } : out;
    },

    async abandon(instanceId, reason, now) {
      const out = await okCall('fn_lightning_instance_abandon', {
        p_instance_id: instanceId,
        p_reason: reason,
        p_now: now.toISOString(),
      });
      return out.ok ? { ok: true, value: null } : out;
    },

    async fastFold(handId, playerId, requestId, foldType, committed) {
      const args = {
        p_hand_id: handId,
        p_player_id: playerId,
        p_request_id: requestId,
        p_fold_type: foldType,
        // Always sent: without it the folder's whole stack stays held out of
        // the next hand until this one settles.
        p_committed: Math.round(committed * 100) / 100,
      };
      const direct = await lightningFoldSessionCall(args);
      // Only null proves no original fold was dispatched on the dedicated lane.
      if (direct !== null) {
        if (direct.error)
          return { ok: false, reason: direct.error.message, transport: true, retryable: false };
        const row = obj(direct.data);
        if (row?.ok === true) return { ok: true, value: null };
        if (row?.frozen === true) return { ok: false, reason: refusal(direct.data), frozen: true };
        return { ok: false, reason: refusal(direct.data) };
      }
      const out = await okCall('fn_lightning_fast_fold', args);
      return out.ok ? { ok: true, value: null } : out;
    },

    async settle(a) {
      const out = await okCall('fn_lightning_settle_hand', {
        p_hand_id: a.handId,
        p_request_id: a.requestId,
        p_host_table_id: a.hostTableId,
        p_lease_instance: a.leaseInstance,
        p_lease_generation: a.leaseGeneration,
        p_results: a.results.map((r) => ({
          player_id: r.playerId,
          stack_after: r.stackAfter,
          contributed: r.contributed,
          won: r.won,
          fold_type: r.foldType,
          showed: r.showed,
        })),
        p_rake: a.rake,
        p_bbj: a.bbj,
        p_hand_row: a.handRow,
      });
      if (!out.ok) return out;
      const id = out.value.hand_history_id;
      if (!isUuid(id)) return { ok: false, reason: 'settle_answer_invalid', transport: true };
      // HVH2D-EXE-002: a Lightning hand's row never passes through
      // logHandHistory, and the exact-memory trigger skips it just the same
      // when its public_memory_domain is not valid. Count the accepted hand
      // here, once: the host stops at its first ok answer, and an attempt
      // whose outcome was unknown or refused returned above.
      countStoredHandMemoryDomain(a.handRow, 'lightning');
      // OPPONENT HUD (2026-11-21, lane OPPONENT-HUD-5): a Lightning hand never passes through logHandHistory, where
      // the classic tables feed the Horses' lifetime memory of everyone dealt in, so it is fed here, once, with the
      // row as stored and the id the settlement answered (public fields only; the store never reads a card; a hand
      // delivered twice is refused by its id). Fire and forget; never throws; nothing at all while the option is off.
      opponentHudOnAcceptedHand({ ...a.handRow, id });
      // THE SMARTER HUD (2026-12-03, lane ENGINE-INTEGRATE): the same accepted Lightning hand feeds the player HUD's
      // format and versus profiles, for the same reason (public fields only; the row's own ended_at is its time).
      // Behind the runtime setting playerHud.rollout (0 off, 1 beta list, 2 every entitled seated player; the env
      // PLAYER_VIP_HUD=off is a hard off): off, the call returns at its first line and the row is not copied, parsed
      // or read. Not awaited, and nothing it does can reach this settlement answer.
      try {
        playerHudOnAcceptedHand(
          a.handRow,
          id,
          undefined,
          () => (a.anonymous === false ? a.results.map((r) => r.playerId) : undefined),
          a.handId
        );
      } catch {
        /* never into settlement */
      }
      if (process.env.INTEGRITY_FEED === 'on') {
        try {
          ingestAcceptedLightningHandForIntegrity(
            a.handRow,
            id,
            a.hostTableId,
            hostClubIds.get(a.hostTableId) ?? null
          );
        } catch {
          /* observe-only: never into settlement */
        }
      }
      return {
        ok: true,
        value: {
          handHistoryId: id,
          acceptedLeaseGeneration: isUuid(out.value.accepted_lease_generation)
            ? out.value.accepted_lease_generation
            : null,
          receiptHash: typeof out.value.receipt_hash === 'string' ? out.value.receipt_hash : null,
        },
      };
    },

    async postCommit(handHistoryId, options) {
      const out = await processHandPostCommitObligations(handHistoryId, options);
      if (out.ok === true) return { ok: true };
      const oldest =
        isUuid(out.oldest_pending_hand_id) && Number.isSafeInteger(out.oldest_pending_hand_number)
          ? {
              handId: out.oldest_pending_hand_id,
              handNumber: out.oldest_pending_hand_number as number,
              committedAt:
                typeof out.oldest_pending_committed_at === 'string'
                  ? out.oldest_pending_committed_at
                  : null,
            }
          : null;
      return { ok: false, reason: out.reason ?? 'refused', ...(oldest ? { oldest } : {}) };
    },

    async oldestPendingPostCommit(hostTableId) {
      // The partial index idx_hand_atomic_commits_post_commit_pending.
      const { data, error } = await supabase
        .from('hand_atomic_commits')
        .select('hand_id,hand_number,committed_at')
        .eq('table_id', hostTableId)
        .not('post_commit_payload', 'is', null)
        .is('post_commit_completed_at', null)
        .order('hand_number', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (error || !data || !isUuid(data.hand_id) || !Number.isSafeInteger(data.hand_number))
        return null;
      return {
        handId: data.hand_id,
        handNumber: data.hand_number,
        committedAt: typeof data.committed_at === 'string' ? data.committed_at : null,
      };
    },

    async timeBankAllowance(userIds) {
      const out = new Map<string, { extraSeconds: number; unlimitedActivations: boolean }>();
      if (userIds.length === 0) return out;
      const { data, error } = await supabase.rpc('fn_time_bank_allowance_v2', {
        p_user_ids: userIds,
      });
      if (error) throw new Error(`fn_time_bank_allowance_v2 failed: ${error.message}`);
      for (const row of (data as Array<Record<string, any>>) ?? []) {
        out.set(row.user_id, {
          extraSeconds: Math.max(0, Number(row.extra_seconds) || 0),
          unlimitedActivations: row.is_lifetime === true && row.unlimited_activations === true,
        });
      }
      return out;
    },

    async consumeTimeBank(userId, seconds, requestId) {
      const { data, error } = await supabase.rpc('fn_consume_time_bank', {
        p_user_id: userId,
        p_seconds: seconds,
        p_request_id: requestId,
      });
      // Answered either way (success true, or a refusal that never applied)
      // is an answer; only an error or a missing receipt is retried.
      if (error || typeof (data as { success?: unknown } | null)?.success !== 'boolean') {
        throw new Error(`fn_consume_time_bank unconfirmed: ${error?.message ?? 'missing receipt'}`);
      }
    },

    async durableTimeBanks(clusterId, userIds) {
      return lightningAnchorTimeBanks(clusterId, userIds);
    },
  };
}
