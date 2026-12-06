/**
 * PUBLIC-COUNT EVENT SINK (2026-12-05, lane HUD-OPS).
 *
 * Bounded, deduplicated operator event publisher for fired public-count review flags
 * (`play_pattern` solo reviews and `collusion` clusters carrying `publicCounts.*` reasons),
 * wired exclusively into `IntegrityFeed.analyzeAsync` (detached background pass, never on
 * the hand settlement call stack).
 *
 * DEFAULT OFF:
 *   Does ZERO work unless ALL THREE gates hold:
 *     1. `INTEGRITY_FEED === 'on'`
 *     2. `playerHud.rollout > 0`
 *     3. `playerHud.integrityPublish === 1` (compiled default `0`)
 *
 * SAFETY & BOUNDS:
 *   - Converts fired public-count flags via `toAntiCheatEvent` into `anti_cheat_events`
 *     (`event_type`, `player_id`, `club_id`, `table_id`, `details`, `triggered_by`).
 *   - Deduplicates in memory at most once per 24 hours per `(user_id, event_type, pair_key)`,
 *     bounded to `PUBLIC_COUNT_SINK_CACHE_MAX` remembered keys and at most
 *     `PUBLIC_COUNT_SINK_MAX_WRITES_PER_PASS` inserts per background analysis pass.
 *   - On an insert error, applies a 5-minute cooldown for that key so transient or FK errors
 *     never spin in a retry storm, and never throws to the caller.
 *   - One formula for every account; never imported by any player handler, transport, or
 *     playerHud source (`integritySignalsTakeCountsOnly.law.test.ts`).
 */
import { engineRuntimeSettings } from '../engine/runtimeSettings/index.js';
import { playerHudRollout, type PlayerHudRollout } from '../services/playerHud/PlayerHudRollout.js';
import { bindToProcessRoot } from '../services/supabase/dataActorContext.js';
import { PUBLIC_COUNT_NOT_JUDGED, PUBLIC_COUNT_REASON_PREFIX } from './PublicCountReview.js';
import { toAntiCheatEvent, type AntiCheatEventInsert, type IntegrityFlag } from './types.js';

export const PLAYER_HUD_INTEGRITY_PUBLISH_SETTING = 'playerHud.integrityPublish' as const;
export const PLAYER_HUD_INTEGRITY_PUBLISH_COMPILED = 0 as const;
export type PlayerHudIntegrityPublish = 0 | 1;

export const PUBLIC_COUNT_SINK_DEDUPE_MS = 24 * 60 * 60_000;
export const PUBLIC_COUNT_SINK_FAILURE_COOLDOWN_MS = 5 * 60_000;
export const PUBLIC_COUNT_SINK_INSERT_TIMEOUT_MS = 5_000;
export const PUBLIC_COUNT_SINK_CACHE_MAX = 50_000;
export const PUBLIC_COUNT_SINK_MAX_WRITES_PER_PASS = 25;
export const PUBLIC_COUNT_TRIGGERED_BY = 'system:public_counts' as const;

/** Read `playerHud.integrityPublish` from a runtime-settings snapshot: `1` only when explicitly `1`, else `0`. */
export function playerHudIntegrityPublishFrom(
  snapshot: { values?: Readonly<Record<string, number>> } | null | undefined
): PlayerHudIntegrityPublish {
  return snapshot?.values?.[PLAYER_HUD_INTEGRITY_PUBLISH_SETTING] === 1 ? 1 : 0;
}

/** Current live value of `playerHud.integrityPublish` from the settings store. Never throws. */
export function playerHudIntegrityPublish(): PlayerHudIntegrityPublish {
  try {
    return playerHudIntegrityPublishFrom(engineRuntimeSettings().current());
  } catch {
    return 0;
  }
}

/** True when `flag` carries at least one fired `publicCounts.*` signal reason (excluding weight-0 `notJudged`). */
export function isFiredPublicCountFlag(flag: IntegrityFlag): boolean {
  if (flag.type !== 'play_pattern' && flag.type !== 'collusion') return false;
  if (!Array.isArray(flag.userIds) || flag.userIds.length === 0 || !flag.userIds[0]) return false;
  return flag.reasons.some(
    (r) =>
      typeof r.code === 'string' &&
      r.code.startsWith(PUBLIC_COUNT_REASON_PREFIX) &&
      !r.code.startsWith(`${PUBLIC_COUNT_NOT_JUDGED}.`)
  );
}

/** Stable deduplication key `(user_id, event_type, pair_key)`. */
export function publicCountDedupeKey(
  userId: string,
  eventType: string,
  flag: Pick<IntegrityFlag, 'type' | 'userIds'>
): string {
  const pairKey =
    flag.type === 'play_pattern'
      ? '-'
      : [...new Set(flag.userIds.filter(Boolean))].sort().join(':');
  return `${userId}|${eventType}|${pairKey}`;
}

export interface PublicCountFlagContext {
  clubId?: string | null;
  tableId?: string | null;
}

export interface PublicCountEventSinkDeps {
  feedEnabled?: () => boolean;
  rollout?: () => PlayerHudRollout;
  publishSetting?: () => PlayerHudIntegrityPublish;
  insertEvent?: (row: AntiCheatEventInsert, signal?: AbortSignal) => Promise<{ error: unknown }>;
  now?: () => number;
  dedupeMs?: number;
  failureCooldownMs?: number;
  insertTimeoutMs?: number;
  cacheMax?: number;
  maxWritesPerPass?: number;
}

export interface PublicCountEventSinkPort {
  active(): boolean;
  publish(
    flags: readonly IntegrityFlag[],
    contextForFlag?: (flag: IntegrityFlag) => PublicCountFlagContext
  ): Promise<number>;
}

export class PublicCountEventSink implements PublicCountEventSinkPort {
  private readonly feedEnabled: () => boolean;
  private readonly rollout: () => PlayerHudRollout;
  private readonly publishSetting: () => PlayerHudIntegrityPublish;
  private readonly insertOption:
    | ((row: AntiCheatEventInsert, signal?: AbortSignal) => Promise<{ error: unknown }>)
    | null;
  private readonly now: () => number;
  private readonly dedupeMs: number;
  private readonly failureCooldownMs: number;
  private readonly insertTimeoutMs: number;
  private readonly cacheMax: number;
  private readonly maxWritesPerPass: number;
  /** dedupeKey -> expiry timestamp (ms) until which another insert for this key is suppressed */
  private readonly suppressUntil = new Map<string, number>();
  readonly counters = { inserted: 0, deduplicated: 0, capped: 0, errors: 0 };

  constructor(deps: PublicCountEventSinkDeps = {}) {
    this.feedEnabled = deps.feedEnabled ?? (() => process.env.INTEGRITY_FEED === 'on');
    this.rollout = deps.rollout ?? playerHudRollout;
    this.publishSetting = deps.publishSetting ?? playerHudIntegrityPublish;
    this.insertOption = deps.insertEvent ?? null;
    this.now = deps.now ?? (() => Date.now());
    this.dedupeMs = deps.dedupeMs ?? PUBLIC_COUNT_SINK_DEDUPE_MS;
    this.failureCooldownMs = deps.failureCooldownMs ?? PUBLIC_COUNT_SINK_FAILURE_COOLDOWN_MS;
    this.insertTimeoutMs = Math.max(
      1,
      Math.floor(deps.insertTimeoutMs ?? PUBLIC_COUNT_SINK_INSERT_TIMEOUT_MS)
    );
    this.cacheMax = deps.cacheMax ?? PUBLIC_COUNT_SINK_CACHE_MAX;
    this.maxWritesPerPass = deps.maxWritesPerPass ?? PUBLIC_COUNT_SINK_MAX_WRITES_PER_PASS;
  }

  /** Fast zero-work check: true ONLY when `INTEGRITY_FEED=on`, `playerHud.rollout > 0`, and `playerHud.integrityPublish === 1`. */
  active(): boolean {
    try {
      return this.feedEnabled() === true && this.rollout() > 0 && this.publishSetting() === 1;
    } catch {
      return false;
    }
  }

  remembered(): number {
    return this.suppressUntil.size;
  }

  private remember(key: string, untilMs: number, nowMs: number): void {
    this.suppressUntil.delete(key);
    this.suppressUntil.set(key, untilMs);
    if (this.suppressUntil.size <= this.cacheMax) return;
    // Evict expired entries first, then oldest insertion-order entries down to 75% capacity.
    for (const [k, exp] of this.suppressUntil) {
      if (exp <= nowMs) this.suppressUntil.delete(k);
      if (this.suppressUntil.size <= this.cacheMax) return;
    }
    const target = Math.floor(this.cacheMax * 0.75);
    for (const k of this.suppressUntil.keys()) {
      if (this.suppressUntil.size <= target) break;
      this.suppressUntil.delete(k);
    }
  }

  private async resolveInsert(): Promise<
    (row: AntiCheatEventInsert, signal: AbortSignal) => Promise<{ error: unknown }>
  > {
    if (this.insertOption) {
      const custom = this.insertOption;
      return bindToProcessRoot((row: AntiCheatEventInsert, signal: AbortSignal) =>
        custom(row, signal)
      );
    }
    const { supabase } = await import('../services/supabase.js');
    return bindToProcessRoot(async (row: AntiCheatEventInsert, signal: AbortSignal) => {
      const { error } = await supabase
        .from('anti_cheat_events')
        .insert({
          event_type: row.event_type,
          player_id: row.player_id,
          club_id: row.club_id,
          table_id: row.table_id,
          details: row.details,
          triggered_by: row.triggered_by,
        })
        .abortSignal(signal);
      return { error };
    });
  }

  /**
   * Publish eligible public-count review flags from one background pass.
   * Returns the number of rows inserted. Never throws.
   */
  async publish(
    flags: readonly IntegrityFlag[],
    contextForFlag?: (flag: IntegrityFlag) => PublicCountFlagContext
  ): Promise<number> {
    try {
      if (!this.active() || !Array.isArray(flags) || flags.length === 0) return 0;
      const eligible = flags.filter(isFiredPublicCountFlag);
      if (eligible.length === 0) return 0;

      const insert = await this.resolveInsert();
      let written = 0;

      for (const flag of eligible) {
        if (!this.active()) break;
        if (written >= this.maxWritesPerPass) {
          this.counters.capped += 1;
          continue;
        }
        const at = this.now();
        const ctx = contextForFlag ? contextForFlag(flag) : {};
        const payload = toAntiCheatEvent(flag, {
          clubId: ctx.clubId ?? null,
          tableId: ctx.tableId ?? null,
          triggeredBy: PUBLIC_COUNT_TRIGGERED_BY,
        });
        const key = publicCountDedupeKey(payload.player_id, payload.event_type, flag);
        const until = this.suppressUntil.get(key);
        if (until !== undefined && at < until) {
          this.counters.deduplicated += 1;
          continue;
        }

        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), this.insertTimeoutMs);
        (timer as { unref?: () => void }).unref?.();
        try {
          const { error } = await Promise.race([
            insert(payload, ac.signal),
            new Promise<never>((_, reject) =>
              ac.signal.addEventListener('abort', () => reject(new Error('insert_timeout')), {
                once: true,
              })
            ),
          ]);
          if (error) {
            this.counters.errors += 1;
            this.remember(key, at + this.failureCooldownMs, at);
          } else {
            written += 1;
            this.counters.inserted += 1;
            this.remember(key, at + this.dedupeMs, at);
          }
        } catch {
          this.counters.errors += 1;
          this.remember(key, at + this.failureCooldownMs, at);
        } finally {
          clearTimeout(timer);
        }
      }
      return written;
    } catch {
      this.counters.errors += 1;
      return 0;
    }
  }
}

let singleton: PublicCountEventSink | null = null;

export function enginePublicCountEventSink(): PublicCountEventSinkPort {
  singleton ??= new PublicCountEventSink();
  return singleton;
}
