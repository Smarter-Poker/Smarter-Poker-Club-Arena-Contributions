/**
 * THE SMARTER HUD: A CLUB CAN TURN THE HUD OFF AT A TABLE (2026-12-03, lanes ENGINE-GAMES and CLUB-SWITCH).
 *
 * THE SWITCH lives in its own table, `public.player_hud_table_switches` (migration
 * 20261203195942_player_hud_format_and_versus_profiles.sql, lane CLUB-SWITCH; extended to whole-club and
 * whole-tournament switches in lane HUD-OPS, 2026-12-05), keyed by the club, tournament, cash game or table:
 *   - a whole club (`clubs.id`) overrides every cash game, Lightning room, tournament and table in that club when off;
 *   - a tournament (`tournaments.id`) covers every table of that MTT, SNG, Spin or Satellite;
 *   - a table of a cash game's cluster is governed by its game, under the game id (`tables.cluster_id`, which is
 *     `cash_games.id`), so one switch covers every table the cluster opens, now or later;
 *   - a Lightning room is governed by its cluster's game the same way (LightningHandHost.clusterId);
 *   - any other table by its own table id (`tables.id`).
 * GameServer.playerHudTable puts that key on the record (`hudSwitchKey`) from memory. The club sets the switch through
 * fn_player_hud_set_table_switch (refused unless fn_can_create_games admits the caller); the engine reads it through
 * fn_player_hud_table_switch_read: true off (including when a governing club or tournament switch is off), false
 * allowed, NULL no row (allowed). No table-creation path and no `tables` or `tournaments` column is written for it.
 *
 * WHAT IT DOES. While the switch is on, /hud/table and /hud/player answer the refusal PLAYER_HUD_OFF_REFUSAL
 * ("HUD Is Off At This Table", status PLAYER_HUD_OFF_STATUS) to every caller seated there, before any entitlement is
 * read, so no trial hand is spent and nothing is noted as served. /hud/me (a player's own numbers) is not affected.
 * HANDS ARE STILL RECORDED: the recorder (PlayerHudFormatStore.ts) never reads this switch.
 *
 * WHY THE ENGINE READS IT HERE, AND HOW OFTEN. The engine holds no copy of the switch: a club that turns it on must not
 * wait for an engine restart, so the HUD reads the one row itself, ONLY when a seated caller asks for the HUD, and
 * keeps the answer PLAYER_HUD_SWITCH_TTL_MS:
 *   - at most one read in flight per key, and at most one per TTL while answers are fresh;
 *   - a stale answer is served while its refresh runs, so a request never waits on a refresh;
 *   - a first read waits at most PLAYER_HUD_SWITCH_READ_TIMEOUT_MS;
 *   - a failed read keeps the last good answer for PLAYER_HUD_SWITCH_GRACE_MS (read again after a TTL); with none,
 *     no new read is sent for PLAYER_HUD_SWITCH_RETRY_MS and the answer is "could not
 *     tell" (null), and the handler refuses with "The HUD Is Unavailable Right Now" rather than show statistics a
 *     club may have turned off (fail closed);
 *   - the cache holds PLAYER_HUD_SWITCH_CACHE_MAX keys; inserting past it lets go of the oldest.
 * No write, no broadcast, no subscription. A record with no key (none is ever built today) is governed by no switch.
 */
export const PLAYER_HUD_OFF_REFUSAL = 'HUD Is Off At This Table' as const;
export const PLAYER_HUD_OFF_STATUS = 403 as const;
export const PLAYER_HUD_SWITCH_TTL_MS = 60_000;
export const PLAYER_HUD_SWITCH_READ_TIMEOUT_MS = 2_000;
export const PLAYER_HUD_SWITCH_GRACE_MS = 5 * 60_000;
export const PLAYER_HUD_SWITCH_CACHE_MAX = 4_096;
/** after a failed read with no good answer to fall back on, no new read for this long (the answer stays null) */
export const PLAYER_HUD_SWITCH_RETRY_MS = 5_000;
/** the engine's read (service role): the switch under one key */
export const PLAYER_HUD_SWITCH_READ_RPC = 'fn_player_hud_table_switch_read' as const;

/** Does a read answer turn the HUD off: only the literal `true` (false and no row leave it on). */
export function playerHudOffIn(answer: unknown): boolean {
  return answer === true;
}

export interface PlayerHudTableSwitchDeps {
  /** the switch under one key: true off, false allowed, null no row; rejects when the read failed */
  readSwitch(key: string, signal: AbortSignal): Promise<unknown>;
  now(): number;
}

interface Slot {
  off: boolean | null;
  at: number;
  goodAt: number;
  failedAt: number;
  inflight: Promise<boolean | null> | null;
}

export class PlayerHudTableSwitches {
  private readonly cache = new Map<string, Slot>();
  readonly counters = { reads: 0, readFailed: 0, servedStale: 0, unknown: 0 };

  constructor(private readonly deps: PlayerHudTableSwitchDeps) {}

  /**
   * Is the HUD off at this table: true off, false on, null could not tell. Never throws.
   */
  async hudOff(record: {
    hudSwitchKey?: string | null;
    anonymous?: boolean;
  }): Promise<boolean | null> {
    if (record.anonymous === true) return true;
    try {
      if (!record.hudSwitchKey) return false;
      const answer = await this.one(record.hudSwitchKey);
      if (answer === null) this.counters.unknown += 1;
      return answer;
    } catch {
      this.counters.unknown += 1;
      return null;
    }
  }

  private one(key: string): Promise<boolean | null> {
    const now = this.deps.now();
    let slot = this.cache.get(key);
    if (slot && slot.off !== null && now - slot.at < PLAYER_HUD_SWITCH_TTL_MS)
      return Promise.resolve(slot.off);
    if (!slot) {
      slot = { off: null, at: -Infinity, goodAt: -Infinity, failedAt: -Infinity, inflight: null };
      this.cache.set(key, slot);
      while (this.cache.size > PLAYER_HUD_SWITCH_CACHE_MAX)
        this.cache.delete(this.cache.keys().next().value!);
    }
    if (slot.off === null && !slot.inflight && now - slot.failedAt < PLAYER_HUD_SWITCH_RETRY_MS)
      return Promise.resolve(null);
    if (!slot.inflight) slot.inflight = this.read(key, slot);
    // a stale good answer is served while it refreshes
    if (slot.off !== null && now - slot.goodAt < PLAYER_HUD_SWITCH_GRACE_MS) {
      this.counters.servedStale += 1;
      return Promise.resolve(slot.off);
    }
    return slot.inflight;
  }

  private async read(key: string, slot: Slot): Promise<boolean | null> {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), PLAYER_HUD_SWITCH_READ_TIMEOUT_MS);
    (t as { unref?: () => void }).unref?.();
    this.counters.reads += 1;
    try {
      const answer = await Promise.race([
        this.deps.readSwitch(key, ac.signal),
        new Promise<never>((_, reject) =>
          ac.signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
        ),
      ]);
      const now = this.deps.now();
      slot.off = playerHudOffIn(answer);
      slot.at = now;
      slot.goodAt = now;
      return slot.off;
    } catch {
      this.counters.readFailed += 1;
      const now = this.deps.now();
      slot.failedAt = now;
      // the last good answer stands through the grace (and is not read again for a TTL); past it nothing is known
      if (slot.off !== null && now - slot.goodAt < PLAYER_HUD_SWITCH_GRACE_MS) {
        slot.at = now;
        return slot.off;
      }
      slot.off = null;
      return null;
    } finally {
      clearTimeout(t);
      slot.inflight = null;
    }
  }
}

/** The `.rpc(...)` call of a database client, as far as the read below uses it. */
interface SwitchClient {
  rpc(
    fn: typeof PLAYER_HUD_SWITCH_READ_RPC,
    args: { p_key: string }
  ): {
    abortSignal(signal: AbortSignal): PromiseLike<{ data: unknown; error: unknown }>;
  };
}

/** A key the switch table can hold (a uuid); any other is governed by no switch and is never sent. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The production read: one call of fn_player_hud_table_switch_read (one row by primary key), that can be given up,
 * and nothing else. No write. Called only through PlayerHudTableSwitches (at most one read per key a minute).
 */
export function playerHudTableSwitchReads(
  client: SwitchClient,
  now: () => number
): PlayerHudTableSwitchDeps {
  return {
    now,
    readSwitch: async (key, signal) => {
      if (!UUID.test(key)) return null;
      const { data, error } = await client
        // the literal name, so tests/every-rpc-the-engine-calls-is-one-the-engine-may-execute.law.test.ts reads it
        .rpc('fn_player_hud_table_switch_read', { p_key: key })
        .abortSignal(signal);
      // a database without the function holds no switch: on (any other error is a failed read)
      if (error && (error as { code?: unknown }).code === 'PGRST202') return null;
      if (error) throw error;
      return data ?? null;
    },
  };
}
