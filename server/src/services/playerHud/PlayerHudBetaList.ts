/**
 * THE SMARTER HUD: THE BETA LIST (2026-12-03, lane BETA-LIST). What rollout 1 serves.
 *
 * Owner order, December 3, 2026: "ONLY ACTIVATE FOR ME AT THE MOMENT, I'LL BETA TEST EVERYTHING ... THEN WE WILL
 * LAUNCH IT TO A FEW MORE PLAYERS, BEFORE OPENING IT UP TO EVERYONE." So rollout 1 is an explicit list of user ids,
 * the table public.player_hud_beta_users (migration 20261203195942), read through the service-role function
 * fn_player_hud_beta_users(). Its first row was the owner's playing account. Since wave 3 (2026-12-06) platform
 * staff add and remove players through fn_player_hud_staff_set_beta (migration 20261207014051; staff is
 * fn_is_platform_admin(), every change audited in player_hud_staff_audit); a reviewed migration still works too
 * (docs/player-hud/OWNER-VERIFICATION.md section 4). No browser role can read or write the table itself.
 * PlayerHudRevokedList.ts reads the staff revoked list with this same class.
 *
 * THE READ. Kept in memory. Read at most once per PLAYER_HUD_BETA_REFRESH_MS, one read at a time, given up after
 * PLAYER_HUD_BETA_READ_TIMEOUT_MS. While a list is held, a caller is answered from it at once and a stale list is
 * refreshed behind him. With no list yet, the caller waits for that one bounded read.
 *
 * WHAT A FAILED READ MEANS. The last good list stays in charge. With none ever read, the list is empty and nobody
 * is served (rollout 1 then answers every caller exactly as rollout 0 does). A reply that is not an array of ids
 * is a failed read. Never throws.
 */

/** the list is read again at most this often */
export const PLAYER_HUD_BETA_REFRESH_MS = 60_000;
/** one read of the list is given up after this long */
export const PLAYER_HUD_BETA_READ_TIMEOUT_MS = 2_000;
/** a list longer than this is refused as a failed read (the function returns at most this many) */
export const PLAYER_HUD_BETA_MAX = 1_000;

export interface PlayerHudBetaListDeps {
  /** fn_player_hud_beta_users(): the listed user ids. May reject. `signal` aborts at the timeout. */
  read(signal: AbortSignal): Promise<unknown>;
  now(): number;
  refreshMs?: number;
  readTimeoutMs?: number;
}

export class PlayerHudBetaList {
  private list: ReadonlySet<string> | null = null;
  private attemptedAt = Number.NEGATIVE_INFINITY;
  private reading: Promise<void> | null = null;
  private counters = { reads: 0, failed: 0 };
  private readonly refreshMs: number;
  private readonly readTimeoutMs: number;

  constructor(private readonly deps: PlayerHudBetaListDeps) {
    this.refreshMs = deps.refreshMs ?? PLAYER_HUD_BETA_REFRESH_MS;
    this.readTimeoutMs = deps.readTimeoutMs ?? PLAYER_HUD_BETA_READ_TIMEOUT_MS;
  }

  /** One bounded read. Keeps the last good list on any failure. Never rejects. */
  private refresh(): Promise<void> {
    if (this.reading) return this.reading;
    this.attemptedAt = this.deps.now();
    this.counters.reads += 1;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = (async () => {
      try {
        const reply = await Promise.race([
          this.deps.read(ac.signal),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              ac.abort();
              reject(new Error('player hud beta list read timed out'));
            }, this.readTimeoutMs);
            (timer as { unref?: () => void }).unref?.();
          }),
        ]);
        if (!Array.isArray(reply) || reply.length > PLAYER_HUD_BETA_MAX)
          throw new Error('player hud beta list: not a list of ids');
        const ids = new Set<string>();
        for (const id of reply) {
          if (typeof id !== 'string' || !id.trim())
            throw new Error('player hud beta list: not a list of ids');
          ids.add(id.trim().toLowerCase());
        }
        this.list = ids;
      } catch {
        this.counters.failed += 1;
      } finally {
        if (timer) clearTimeout(timer);
      }
    })().finally(() => {
      if (this.reading === run) this.reading = null;
    });
    this.reading = run;
    return run;
  }

  /** Is this user on the beta list. Never throws; false when no list could ever be read. */
  async has(userId: string): Promise<boolean> {
    const stale = this.deps.now() - this.attemptedAt >= this.refreshMs;
    if (this.list === null) {
      if (stale || this.reading) await this.refresh();
    } else if (stale) {
      void this.refresh();
    }
    return (
      this.list !== null && typeof userId === 'string' && this.list.has(userId.trim().toLowerCase())
    );
  }

  stats(): { listed: number | null; reads: number; failed: number } {
    return { listed: this.list ? this.list.size : null, ...this.counters };
  }
}

/** The production read: the one service-role function, given up when `signal` aborts. */
export function playerHudBetaListRead(client: {
  rpc(fn: string): {
    abortSignal(signal: AbortSignal): PromiseLike<{ data: unknown; error: unknown }>;
  };
}): PlayerHudBetaListDeps['read'] {
  return async (signal) => {
    const { data, error } = await client
      // the literal name, so tests/every-rpc-the-engine-calls-is-one-the-engine-may-execute.law.test.ts reads it
      .rpc('fn_player_hud_beta_users')
      .abortSignal(signal);
    // any error, a database without the function included, is a failed read: the last good list, or nobody
    if (error) throw error;
    return data;
  };
}
