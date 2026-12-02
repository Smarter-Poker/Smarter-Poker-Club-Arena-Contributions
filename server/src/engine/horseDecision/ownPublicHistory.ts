import {
  HORSE_HISTORY_LOAD_FAILURES,
  type HorseOwnPublicHistoryLoader,
  type HorseHistoryLoadFailure,
  type HorseHistoryReadProvenance,
  type HorseHistoryReadReason,
} from './ownPublicHistoryProvenance.js';
import {
  HISTORY_ACTIVE_LOADS,
  HISTORY_WINDOW_MAX_BYTES,
  HISTORY_PACKET_MAX_BYTES,
  mainHorseHistoryRetentionBudget,
  type HorseHistoryRetentionBudget,
} from './ownPublicHistoryBudget.js';
import { riverPublicNode } from '../HorseMultiwayRiverRead.js';
import { noteFire } from '../BrainTelemetry.js';
import { createHash } from 'node:crypto';
import {
  horseObserverReadContextIsValid,
  horseObserverReadContextKey,
  type HorseObserverReadContext,
} from '../HorseObserverReadContext.js';
import type { ActionRecord } from '../../types.js';
import {
  publicMemoryDomainIsValid,
  publicMemoryDomainKey,
  type HorsePublicMemoryDomain,
} from '../HorsePublicMemoryDomain.js';
import {
  finalRiverCallers,
  riverCallCategoryIsUsable,
  type RiverCallSample,
} from '../HorseRiverCallEvidence.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_BYTES = HISTORY_WINDOW_MAX_BYTES;
const MAX_HANDS = 64;
export const HORSE_HISTORY_RETRY_COOLDOWN_MS = 60_000;
let activeLoads = 0;
const actions = new Set([
  'fold',
  'check',
  'call',
  'bet',
  'raise',
  'all_in',
  'sb',
  'bb',
  'blind',
  'ante',
  'straddle',
  'post',
  'kill_blind',
  'return',
]);
const origins = new Set([
  'player',
  'pre_action',
  'horse_policy',
  'horse_fallback',
  'forced',
  'unknown',
]);
const stages = new Set(['preflop', 'flop', 'turn', 'river']);
const positions = new Set([
  'BTN',
  'SB',
  'BB',
  'UTG',
  'UTG+1',
  'UTG+2',
  'UTG+3',
  'MP',
  'LJ',
  'HJ',
  'CO',
]);
const object = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
const keys = (
  x: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = []
) =>
  required.every((k) => Object.hasOwn(x, k)) &&
  Object.keys(x).every((k) => required.includes(k) || optional.includes(k));
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const clock = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;

/** Public information from a hand the observer was originally dealt into.
 * No card field (including another player's showdown) is transported here. */
export interface HorseOwnPublicHand {
  handId: string;
  tableId: string;
  handNumber: number;
  observerId: string;
  observerSeat: number;
  position: string;
  playersDealt: number;
  variant: string;
  format: string;
  playedAtMs: number;
  bigBlind: number;
  actions: Array<ActionRecord & { amount: number; userId: string; timestamp: number }>;
  results: Array<{ user_id: string; net: number }> | null;
  /** Per-hand public categories only. Absent means unavailable on older reads. */
  riverCalls?: RiverCallSample[];
  riverNodeEvidence?: 'captured' | 'unavailable';
  /** The hand's own original speed/ante rules (hand_history.public_memory_domain).
   * A version-2 context accepts only hands that prove its domain (#9693). */
  publicMemoryDomain?: HorsePublicMemoryDomain;
}
export interface HorseOwnPublicHistoryWindow {
  version: 1;
  source: 'original_dealt_public_v1';
  context: HorseObserverReadContext;
  capped: boolean;
  hands: HorseOwnPublicHand[];
}
export interface HorseOwnPublicHistoryPacket extends HorseOwnPublicHistoryWindow {
  availableAtMs: number;
  digest: string;
}
function validWindow(value: unknown, availableAtMs: number): value is HorseOwnPublicHistoryWindow {
  if (
    !clock(availableAtMs) ||
    !object(value) ||
    !keys(value, ['version', 'source', 'context', 'capped', 'hands']) ||
    value.version !== 1 ||
    value.source !== 'original_dealt_public_v1' ||
    !horseObserverReadContextIsValid(value.context) ||
    typeof value.capped !== 'boolean' ||
    !Array.isArray(value.hands) ||
    value.hands.length > MAX_HANDS
  )
    return false;
  const context = value.context;
  // A version-2 context is a speed/ante partition: every accepted hand must
  // carry its own original domain and it must be this one. A legacy hand
  // without a domain proves nothing about speed or ante and is never admitted
  // into a partitioned window (#9693). A version-1 context is unpartitioned.
  const domainKey =
    context.version === 2 ? publicMemoryDomainKey(context.publicMemoryDomain) : null;
  const seen = new Set<string>();
  const coordinates = new Set<string>();
  let last = -1;
  for (const h of value.hands) {
    if (
      !object(h) ||
      !keys(
        h,
        [
          'handId',
          'tableId',
          'handNumber',
          'observerId',
          'observerSeat',
          'position',
          'playersDealt',
          'variant',
          'format',
          'playedAtMs',
          'bigBlind',
          'actions',
          'results',
        ],
        ['riverCalls', 'riverNodeEvidence', 'publicMemoryDomain']
      ) ||
      (h.publicMemoryDomain !== undefined && !publicMemoryDomainIsValid(h.publicMemoryDomain)) ||
      (domainKey !== null && publicMemoryDomainKey(h.publicMemoryDomain) !== domainKey) ||
      typeof h.handId !== 'string' ||
      !UUID.test(h.handId) ||
      seen.has(h.handId.toLowerCase()) ||
      coordinates.has(`${h.tableId}:${h.handNumber}`) ||
      typeof h.tableId !== 'string' ||
      !UUID.test(h.tableId) ||
      !Number.isSafeInteger(h.handNumber) ||
      (h.handNumber as number) < 1000000 ||
      h.observerId !== context.observerId ||
      !Number.isSafeInteger(h.observerSeat) ||
      (h.observerSeat as number) < 1 ||
      (h.observerSeat as number) > 10 ||
      !positions.has(h.position as string) ||
      h.playersDealt !== context.dealtCount ||
      h.variant !== context.variant ||
      h.format !== context.format ||
      !clock(h.playedAtMs) ||
      h.playedAtMs > availableAtMs ||
      h.playedAtMs < last ||
      !finite(h.bigBlind) ||
      h.bigBlind <= 0 ||
      !Array.isArray(h.actions) ||
      h.actions.length > 256
    )
      return false;
    seen.add(h.handId.toLowerCase());
    coordinates.add(`${h.tableId}:${h.handNumber}`);
    last = h.playedAtMs;
    const actorSeats = new Map<string, number>();
    const seatActors = new Map<number, string>();
    for (const a of h.actions) {
      if (
        !object(a) ||
        !keys(
          a,
          ['seat', 'userId', 'action', 'amount', 'stage', 'timestamp'],
          ['isFullRaise', 'publicNode', 'origin']
        ) ||
        !Number.isSafeInteger(a.seat) ||
        (a.seat as number) < 1 ||
        (a.seat as number) > 10 ||
        typeof a.userId !== 'string' ||
        !UUID.test(a.userId) ||
        !actions.has(a.action as string) ||
        !stages.has(a.stage as string) ||
        (a.origin !== undefined && !origins.has(a.origin as string)) ||
        !finite(a.amount) ||
        a.amount < 0 ||
        !clock(a.timestamp) ||
        a.timestamp > h.playedAtMs ||
        (a.publicNode !== undefined && (a.stage !== 'river' || !riverPublicNode(a.publicNode))) ||
        (a.isFullRaise !== undefined && typeof a.isFullRaise !== 'boolean')
      )
        return false;
      if (
        (actorSeats.has(a.userId) && actorSeats.get(a.userId) !== a.seat) ||
        (seatActors.has(a.seat as number) && seatActors.get(a.seat as number) !== a.userId)
      )
        return false;
      actorSeats.set(a.userId, a.seat as number);
      seatActors.set(a.seat as number, a.userId);
      if (a.userId === context.observerId && a.seat !== h.observerSeat) return false;
    }
    if (actorSeats.size > context.dealtCount) return false;
    if (
      h.riverNodeEvidence !== undefined &&
      !['captured', 'unavailable'].includes(String(h.riverNodeEvidence))
    )
      return false;
    const nodeCount = h.actions.filter((a) => a.publicNode !== undefined).length;
    if (nodeCount && (h.riverNodeEvidence !== 'captured' || ![2, 4].includes(nodeCount)))
      return false;
    if (h.riverNodeEvidence === 'captured' && ![2, 4].includes(nodeCount)) return false;
    if (h.riverCalls !== undefined) {
      if (!Array.isArray(h.riverCalls) || h.riverCalls.length > context.dealtCount) return false;
      if (
        h.riverCalls.length &&
        !riverCallCategoryIsUsable({ variant: h.variant as string, boardCount: 1 })
      )
        return false;
      const callers = finalRiverCallers(h.actions as HorseOwnPublicHand['actions']);
      const ids = new Set<string>();
      for (const sample of h.riverCalls) {
        if (
          !object(sample) ||
          !keys(sample, ['userId', 'weak']) ||
          typeof sample.userId !== 'string' ||
          !UUID.test(sample.userId) ||
          !callers.has(sample.userId) ||
          ids.has(sample.userId) ||
          typeof sample.weak !== 'boolean'
        )
          return false;
        ids.add(sample.userId);
      }
    }
    if (h.results !== null) {
      if (!Array.isArray(h.results) || h.results.length !== context.dealtCount) return false;
      const ids = new Set<string>();
      for (const r of h.results) {
        if (
          !object(r) ||
          !keys(r, ['user_id', 'net']) ||
          typeof r.user_id !== 'string' ||
          !UUID.test(r.user_id) ||
          ids.has(r.user_id) ||
          !finite(r.net)
        )
          return false;
        ids.add(r.user_id);
      }
      if (!ids.has(context.observerId) || [...actorSeats.keys()].some((id) => !ids.has(id)))
        return false;
    }
  }
  return Buffer.byteLength(JSON.stringify(value)) <= MAX_BYTES;
}
/**
 * Journal storage orders object keys; transport insertion order is not
 * evidence. Preserve array order while binding every validated field.
 *
 * STREAMED CANONICAL DIGEST (incident 1e532243 Phase 6):
 * Feeds sorted canonical JSON directly into SHA-256 in 8 KB string chunks
 * instead of allocating ~10,000 intermediate `Object.fromEntries` objects and
 * a full 160 KB string on the main thread for every history packet load.
 * Produces byte-identical SHA-256 digests to `JSON.stringify(canonical(v))`.
 */
const HISTORY_DIGEST_CHUNK_CHARS = 8_192;

function digestOf(value: HorseOwnPublicHistoryWindow & { availableAtMs: number }): string {
  const hash = createHash('sha256');
  let chunk = '';
  const write = (s: string) => {
    chunk += s;
    if (chunk.length >= HISTORY_DIGEST_CHUNK_CHARS) {
      hash.update(chunk);
      chunk = '';
    }
  };
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) {
      write('[');
      for (let i = 0; i < v.length; i++) {
        if (i > 0) write(',');
        const el = v[i];
        if (el === undefined) write('null');
        else visit(el);
      }
      write(']');
      return;
    }
    if (object(v)) {
      write('{');
      const ks = Object.keys(v).sort();
      let first = true;
      for (let i = 0; i < ks.length; i++) {
        const k = ks[i]!;
        const prop = v[k];
        if (prop === undefined) continue;
        if (!first) write(',');
        first = false;
        write(JSON.stringify(k));
        write(':');
        visit(prop);
      }
      write('}');
      return;
    }
    write(JSON.stringify(v));
  };
  visit(value);
  if (chunk.length > 0) hash.update(chunk);
  return hash.digest('hex');
}
export function makeOwnPublicHistoryPacket(
  value: unknown,
  availableAtMs: number
): HorseOwnPublicHistoryPacket | null {
  if (!validWindow(value, availableAtMs)) return null;
  const body = { ...structuredClone(value), availableAtMs };
  return { ...body, digest: digestOf(body) };
}
export function ownPublicHistoryIsValid(
  value: unknown,
  context: HorseObserverReadContext,
  cutoffMs: number
): value is HorseOwnPublicHistoryPacket {
  if (
    !object(value) ||
    !keys(value, ['version', 'source', 'context', 'capped', 'hands', 'availableAtMs', 'digest']) ||
    !clock(value.availableAtMs) ||
    value.availableAtMs > cutoffMs ||
    !clock(cutoffMs) ||
    horseObserverReadContextKey(value.context) !== horseObserverReadContextKey(context) ||
    typeof value.digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.digest)
  )
    return false;
  const { availableAtMs, digest, ...window } = value;
  const packet = makeOwnPublicHistoryPacket(window, availableAtMs);
  return packet !== null && packet.digest === digest;
}

/** A finite cache loaded by actual requests. The current turn never waits for
 * I/O; a response can enter only a later original snapshot. No timer or repair. */
export interface HorseOwnPublicHistoryCacheStatus {
  owner: 'main';
  entries: number;
  maxEntries: number;
  decodedPacketCount: number;
  serializedPacketCount: number;
  acknowledgedCount: number;
  pendingCount: number;
  retainedSerializedUtf8Bytes: number;
}

type CacheEntry = {
  packet?: HorseOwnPublicHistoryPacket;
  serialized?: { payload: Buffer; digest: string; availableAtMs: number; utf8Bytes: number };
  readRefusal?: { cutoffMs: number; reason: HorseHistoryReadReason };
  acknowledged: boolean;
  settled: boolean;
  retryAfterMs: number;
  reason: HorseHistoryReadReason;
};

export class HorseOwnPublicHistoryCache {
  private disposed = false;
  private readonly entries = new Map<string, CacheEntry>();
  private decodedPacketCount = 0;
  private serializedPacketCount = 0;
  private acknowledgedCount = 0;
  private pendingCount = 0;
  private retainedSerializedUtf8Bytes = 0;

  private addEntryCounters(entry: CacheEntry): void {
    if (entry.packet) this.decodedPacketCount++;
    if (entry.serialized) {
      this.serializedPacketCount++;
      this.retainedSerializedUtf8Bytes += entry.serialized.utf8Bytes;
    }
    if (entry.acknowledged) this.acknowledgedCount++;
    if (!entry.settled) this.pendingCount++;
  }

  private removeEntryCounters(entry: CacheEntry): void {
    if (entry.packet) this.decodedPacketCount--;
    if (entry.serialized) {
      this.serializedPacketCount--;
      this.retainedSerializedUtf8Bytes -= entry.serialized.utf8Bytes;
    }
    if (entry.acknowledged) this.acknowledgedCount--;
    if (!entry.settled) this.pendingCount--;
  }

  private setEntry(key: string, entry: CacheEntry): void {
    const existing = this.entries.get(key);
    if (existing) this.removeEntryCounters(existing);
    this.entries.set(key, entry);
    this.addEntryCounters(entry);
  }

  private deleteEntry(key: string): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.removeEntryCounters(existing);
    this.entries.delete(key);
  }

  constructor(
    private readonly load: HorseOwnPublicHistoryLoader,
    private readonly now: () => number = Date.now,
    private readonly maxEntries = 2048,
    private readonly retentionBudget: HorseHistoryRetentionBudget = mainHorseHistoryRetentionBudget
  ) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 2048)
      throw Error('Invalid individual history cache bound');
  }
  forSnapshot(
    context: HorseObserverReadContext,
    cutoffMs: number
  ): HorseOwnPublicHistoryPacket | undefined {
    if (this.disposed) return undefined;
    const key = horseObserverReadContextKey(context);
    if (!key || !clock(cutoffMs)) return undefined;
    const known = this.entries.get(key);
    if (
      known &&
      (!known.settled || known.packet || known.serialized || cutoffMs < known.retryAfterMs)
    ) {
      delete known.readRefusal;
      if (known.acknowledged) return undefined;
      if (known.packet && known.packet.availableAtMs <= cutoffMs) {
        if (
          !this.retentionBudget.canAllocateRepresentation(known, (reason) => {
            known.readRefusal = {
              cutoffMs,
              reason:
                reason === 'retention_capacity' ? 'retention_capacity' : `retention_${reason}`,
            };
          })
        )
          return undefined;
        return structuredClone(known.packet);
      }
      if (known.serialized && known.serialized.availableAtMs <= cutoffMs) {
        if (
          !this.retentionBudget.canAllocateRepresentation(known, (reason) => {
            known.readRefusal = {
              cutoffMs,
              reason:
                reason === 'retention_capacity' ? 'retention_capacity' : `retention_${reason}`,
            };
          })
        )
          return undefined;
        return JSON.parse(known.serialized.payload.toString('utf8')) as HorseOwnPublicHistoryPacket;
      }
      return undefined;
    }
    if (activeLoads >= HISTORY_ACTIVE_LOADS) {
      if (known) known.reason = 'retry_load_capacity';
      return undefined;
    }
    if (!known && this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value!;
      this.retentionBudget.release(this.entries.get(oldest)!);
      this.deleteEntry(oldest);
      // Receipt (#9387 family): the bounded history cache evicted its oldest entry.
      noteFire('horse_history_cache_entry_bound_evicted');
    }
    if (known) this.retentionBudget.release(known);
    const entry: CacheEntry = {
      acknowledged: false,
      settled: false,
      reason: 'loading',
      retryAfterMs: cutoffMs + HORSE_HISTORY_RETRY_COOLDOWN_MS,
    };
    const evict = () => {
      if (this.entries.get(key) === entry) this.deleteEntry(key);
      entry.packet = undefined;
      entry.serialized = undefined;
    };
    const reserve = (bytes: number) =>
      this.retentionBudget.reserve(entry, bytes, evict, (reason) => {
        entry.reason =
          reason === 'retention_capacity' ? 'retention_capacity' : `retention_${reason}`;
      });
    if (!reserve(HISTORY_PACKET_MAX_BYTES)) {
      // Receipt (#9387 family): the retention budget refused a history load.
      noteFire('horse_history_retention_refused');
      entry.settled = true;
      entry.retryAfterMs = this.now() + HORSE_HISTORY_RETRY_COOLDOWN_MS;
      this.setEntry(key, entry);
      return undefined;
    }
    this.setEntry(key, entry);
    activeLoads++;
    const settle = () => {
      if (entry.settled) return;
      entry.settled = true;
      if (this.entries.get(key) === entry) this.pendingCount--;
      activeLoads--;
      try {
        entry.retryAfterMs = this.now() + HORSE_HISTORY_RETRY_COOLDOWN_MS;
      } catch {
        /* retain request boundary */
      }
    };
    try {
      void this.load(Object.freeze({ ...context }), (reason: HorseHistoryLoadFailure) => {
        if (HORSE_HISTORY_LOAD_FAILURES.includes(reason)) entry.reason = reason;
      })
        .then((value) => {
          if (this.entries.get(key) !== entry) return;
          const packet = makeOwnPublicHistoryPacket(value, this.now());
          if (packet && horseObserverReadContextKey(packet.context) === key) {
            // Serialize directly into an off-heap UTF-8 Buffer on load instead
            // of retaining a decoded JS object graph in V8 Old Space until ACK
            // (incident 5dce66d5). During prime time, horses that bust or move
            // before a second turn on the same shard never ACK, which pinned
            // ~850 decoded graphs in V8 Old Space and duplicated JSON.stringify
            // across load + ACK.
            const payload = Buffer.from(JSON.stringify(packet), 'utf8');
            const bytes = payload.byteLength;
            if (bytes <= HISTORY_PACKET_MAX_BYTES && reserve(bytes)) {
              const hadPacket = entry.packet !== undefined;
              const hadSerialized = entry.serialized !== undefined;
              const oldBytes = entry.serialized?.utf8Bytes ?? 0;
              entry.packet = undefined;
              entry.serialized = {
                payload,
                utf8Bytes: bytes,
                digest: packet.digest,
                availableAtMs: packet.availableAtMs,
              };
              if (this.entries.get(key) === entry) {
                if (hadPacket) this.decodedPacketCount--;
                if (!hadSerialized) this.serializedPacketCount++;
                this.retainedSerializedUtf8Bytes += bytes - oldBytes;
              }
              entry.reason = 'packet_ready';
            } else {
              if (bytes > HISTORY_PACKET_MAX_BYTES) entry.reason = 'packet_size_refused';
              this.retentionBudget.release(entry);
            }
          } else {
            if (entry.reason === 'loading')
              entry.reason = packet ? 'context_mismatch' : 'invalid_window';
            this.retentionBudget.release(entry);
          }
        })
        .catch(() => {
          // Both transport rejection and response-processing failure leave
          // this observer explicitly unavailable, never a partial history.
          if (this.entries.get(key) === entry) {
            if (entry.packet !== undefined) this.decodedPacketCount--;
            if (entry.serialized !== undefined) {
              this.serializedPacketCount--;
              this.retainedSerializedUtf8Bytes -= entry.serialized.utf8Bytes;
            }
          }
          entry.packet = undefined;
          entry.serialized = undefined;
          if (entry.reason === 'loading') entry.reason = 'load_rejected';
          this.retentionBudget.release(entry);
        })
        .finally(settle);
    } catch {
      if (entry.reason === 'loading') entry.reason = 'load_thrown';
      this.retentionBudget.release(entry);
      settle();
    }
    return undefined;
  }
  /** O(1) scalar status from maintained counters; never scans entries or payloads (1e532243 Phase 6). */
  status(): HorseOwnPublicHistoryCacheStatus {
    return {
      owner: 'main',
      entries: this.entries.size,
      maxEntries: this.maxEntries,
      decodedPacketCount: this.decodedPacketCount,
      serializedPacketCount: this.serializedPacketCount,
      acknowledgedCount: this.acknowledgedCount,
      pendingCount: this.pendingCount,
      retainedSerializedUtf8Bytes: this.retainedSerializedUtf8Bytes,
    };
  }
  /** Terminal client close only. A worker's null ACK is NOT cache disposal. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.entries.values()) {
      this.retentionBudget.release(entry);
      entry.packet = undefined;
      entry.serialized = undefined;
    }
    this.entries.clear();
    this.decodedPacketCount = 0;
    this.serializedPacketCount = 0;
    this.acknowledgedCount = 0;
    this.pendingCount = 0;
    this.retainedSerializedUtf8Bytes = 0;
  }
  state(context: HorseObserverReadContext): 'pending' | 'available' | 'unavailable' {
    if (this.disposed) return 'unavailable';
    const key = horseObserverReadContextKey(context);
    const entry = key ? this.entries.get(key) : undefined;
    return entry?.packet || entry?.serialized
      ? !entry.acknowledged && entry.readRefusal !== undefined
        ? 'unavailable'
        : 'available'
      : entry?.settled
        ? 'unavailable'
        : 'pending';
  }
  /** Called immediately after forSnapshot on the same synchronous request boundary.
   * This describes the cache path, never worker hydration or durable persistence. */
  provenance(context: HorseObserverReadContext, cutoffMs: number): HorseHistoryReadProvenance {
    const key = horseObserverReadContextKey(context);
    if (!key || !clock(cutoffMs)) throw Error('Invalid individual history provenance context');
    const entry = this.entries.get(key);
    // A refusal belongs only to the actual synchronous read attempt, not a
    // later provenance query with a different original decision cutoff.
    const refused = !entry?.acknowledged && entry?.readRefusal?.cutoffMs === cutoffMs;
    const state =
      entry && entry.readRefusal !== undefined && !refused && (entry.packet || entry.serialized)
        ? 'available'
        : this.state(context);
    const availableAt = entry?.packet?.availableAtMs ?? entry?.serialized?.availableAtMs;
    const reason: HorseHistoryReadReason = this.disposed
      ? 'cache_disposed'
      : availableAt !== undefined
        ? entry?.acknowledged
          ? 'worker_acknowledged'
          : refused
            ? entry!.readRefusal!.reason
            : availableAt > cutoffMs
              ? 'packet_after_cutoff'
              : 'packet_ready'
        : entry?.settled
          ? entry.reason
          : entry
            ? 'loading'
            : 'load_capacity';
    return Object.freeze({
      version: 1,
      context: Object.freeze({ ...context }),
      decisionTimeMs: cutoffMs,
      state,
      reason,
    });
  }
  acknowledge(context: HorseObserverReadContext, digest: string | null): void {
    const key = horseObserverReadContextKey(context);
    const entry = key ? this.entries.get(key) : undefined;
    if (!entry) return;
    const wasAck = entry.acknowledged;
    entry.acknowledged =
      digest !== null && digest === (entry.packet?.digest ?? entry.serialized?.digest);
    if (entry.acknowledged !== wasAck) {
      this.acknowledgedCount += entry.acknowledged ? 1 : -1;
    }
    if (
      entry.acknowledged &&
      entry.packet &&
      this.retentionBudget.canAllocateRepresentation(entry)
    ) {
      // Keep the exact original window for a worker's later null ACK (eviction
      // or restart), but stop retaining its decoded graph after delivery.
      // Store serialized UTF-8 bytes in an off-heap Node Buffer rather than a
      // V8 heap string so retained history stays outside V8's old-space GC scan
      // (incident 1e532243 Phase 5).
      // Each client owns its ACK; another worker never acknowledges this one.
      const payload = Buffer.from(JSON.stringify(entry.packet), 'utf8');
      const hadSerialized = entry.serialized !== undefined;
      const oldBytes = entry.serialized?.utf8Bytes ?? 0;
      entry.serialized = {
        payload,
        utf8Bytes: payload.byteLength,
        digest: entry.packet.digest,
        availableAtMs: entry.packet.availableAtMs,
      };
      entry.packet = undefined;
      this.decodedPacketCount--;
      if (!hadSerialized) this.serializedPacketCount++;
      this.retainedSerializedUtf8Bytes += payload.byteLength - oldBytes;
    }
  }
}
