/**
 * THE SMARTER HUD: USAGE METERING AND THE DURABLE TRIAL COUNT (2026-12-03, lane ENGINE-INTEGRATE).
 *
 * Two counts per viewer, kept in the table every other VIP feature is metered in, `vip_feature_usage_monthly`
 * (user_id, feature, month 'YYYY-MM' in UTC, usage_count):
 *
 *   player_hud              accepted hands the viewer was dealt into while the HUD was being served to him (VIP or
 *                           trial; PlayerHudEntitlement.onAcceptedHand). docs/player-hud/MEASUREMENT.md reads it to
 *                           tell who used the HUD in a month.
 *   player_hud_trial_hands  trial hands spent, by the same event. The trial total of a viewer is the SUM ACROSS
 *                           MONTHS, so an engine restart, a cutover or a new month never hands out a fresh allowance.
 *
 * NO WRITE PER HAND. A metered hand changes a number in engine memory. What accumulated is written in batches of at
 * most PLAYER_HUD_USAGE_BATCH rows per call: every PLAYER_HUD_USAGE_FLUSH_MS on the format store's short timer, on
 * its 30-minute save, and FIRST at the engine's graceful stop, before any profile (PlayerHudFormatStore.ts runs
 * `flush` as a save step). Trial rows are sent before usage rows. One call is one statement batch in one
 * transaction on the database side (fn_player_hud_usage_add, service role only), which ADDS to the stored count, so
 * more than one engine process may meter the same viewer.
 *
 * NO PER-TABLE MEMORY (review L3). This file used to remember the last hand of eight tables per viewer so one hand
 * was metered once; a ninth table was metered twice. A hand is now metered by its own id, where the hand is
 * accepted (PlayerHudEntitlement.ts), and nothing here remembers a table.
 *
 * WHY A FUNCTION OF ITS OWN. The table's existing writers are the rabbit hunt and time bank consume functions; each
 * spends an allowance and writes one row inside its own purchase transaction. None of them takes a batch or a
 * feature name, so the engine has no batched path to reuse. fn_player_hud_usage_add accepts only the two feature
 * names above and can therefore never touch another feature's allowance.
 *
 * WHAT A RESTART CAN LOSE. Trial hands spent after the last save and before an engine process dies WITHOUT its
 * graceful stop (at most PLAYER_HUD_USAGE_FLUSH_MS of them: five minutes). The graceful stop saves them first. A save whose outcome is not known (a
 * timeout) is sent again, so a count can be a little HIGH, never low: a trial can end a few hands early, it cannot
 * restart.
 *
 * READING. The stored trial total is read once per viewer per engine process (PlayerHudEntitlement.ts), to which
 * this process's own unsaved trial hands are added.
 *
 * Nothing here knows what kind of player a viewer is, and nothing here is on the hand settlement path.
 */
import { bindToProcessRoot } from '../supabase/dataActorContext.js';
import type { PlayerHudTrialPersistence } from './PlayerHudEntitlement.js';

export const PLAYER_HUD_USAGE_FEATURE = 'player_hud' as const;
export const PLAYER_HUD_TRIAL_FEATURE = 'player_hud_trial_hands' as const;
export type PlayerHudUsageFeature =
  | typeof PLAYER_HUD_USAGE_FEATURE
  | typeof PLAYER_HUD_TRIAL_FEATURE;

/** rows per database call (the function refuses more than 200) */
export const PLAYER_HUD_USAGE_BATCH = 200;
/** (viewer, feature, month) counts waiting to be saved; past it the oldest is dropped and counted as dropped */
export const PLAYER_HUD_USAGE_PENDING_MAX = 50_000;
/** how often the counts are saved between the 30-minute profile saves (one row per active viewer and feature) */
export const PLAYER_HUD_USAGE_FLUSH_MS = 5 * 60_000;
export const PLAYER_HUD_USAGE_DB_TIMEOUT_MS = 10_000;
export const PLAYER_HUD_USAGE_SCHEMA_PAUSE_MS = 10 * 60_000;
export const PLAYER_HUD_USAGE_SCHEMA_MISSING = 'player hud usage schema missing';

export interface PlayerHudUsageRow {
  user_id: string;
  feature: PlayerHudUsageFeature;
  /** 'YYYY-MM', UTC */
  month: string;
  amount: number;
}

export interface PlayerHudUsageDeps {
  /**
   * add each row's amount to its stored count; rejects when the call did not happen. It may answer how many rows
   * the database ADDED: the function skips, alone, a row the usage table itself refuses (see `skipped` below).
   */
  add(rows: PlayerHudUsageRow[], signal: AbortSignal): Promise<number | void>;
  /** the viewer's stored trial hands, summed across months (0: none) */
  trialHandsUsed(userId: string, signal: AbortSignal): Promise<number>;
  now(): number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEP = '|';

/** The UTC month of a time, as the table's other writers spell it. */
export function playerHudUsageMonth(at: number): string {
  return new Date(at).toISOString().slice(0, 7);
}

export class PlayerHudUsageMeter {
  /** `user|feature|month` -> count not saved yet */
  private readonly pending = new Map<string, number>();
  /** viewer -> trial hands this process has spent and not yet seen saved */
  private readonly trialUnsaved = new Map<string, number>();
  private flushRun: Promise<boolean> | null = null;
  private pausedUntil = 0;
  /**
   * skipped: rows the database answered it did not add (the usage table refused them). They are NOT sent again:
   * sending the batch again would add the accepted rows twice, and a refused row would be refused for ever. But
   * the save is reported as NOT clean, so a database that refuses the HUD's rows is said out loud by the save
   * alert (PlayerHudFormatStore.ts) instead of quietly losing every viewer's trial count.
   */
  private counters = { noted: 0, saved: 0, saves: 0, saveFailed: 0, dropped: 0, skipped: 0 };

  constructor(private readonly deps: PlayerHudUsageDeps) {}

  /** Add to a count in memory. Never throws; a viewer id that is not a uuid is not metered. */
  add(userId: string, feature: PlayerHudUsageFeature, amount = 1): void {
    try {
      if (typeof userId !== 'string' || !UUID.test(userId)) return;
      if (!Number.isSafeInteger(amount) || amount <= 0) return;
      const key = [userId.toLowerCase(), feature, playerHudUsageMonth(this.deps.now())].join(SEP);
      this.pending.set(key, (this.pending.get(key) ?? 0) + amount);
      this.counters.noted += amount;
      if (feature === PLAYER_HUD_TRIAL_FEATURE) {
        const id = userId.toLowerCase();
        this.trialUnsaved.set(id, (this.trialUnsaved.get(id) ?? 0) + amount);
      }
      this.dropOverflow();
    } catch {
      /* metering never reaches the read path */
    }
  }

  /**
   * Past PLAYER_HUD_USAGE_PENDING_MAX the oldest count is dropped and counted as dropped (Wave K, 2026-12-06). A
   * dropped TRIAL count also leaves `trialUnsaved`: it will never be saved, so nothing would ever take it out
   * again. Before, it stayed there for the life of the process - a leak that grew with every overflow, and a
   * viewer whose count was dropped read those hands as spent for ever, on top of whatever the database later held.
   */
  private dropOverflow(): void {
    while (this.pending.size > PLAYER_HUD_USAGE_PENDING_MAX) {
      const [oldest, amount] = this.pending.entries().next().value as [string, number];
      this.pending.delete(oldest);
      this.counters.dropped += amount;
      const [userId, feature] = oldest.split(SEP);
      if (feature === PLAYER_HUD_TRIAL_FEATURE) this.forgetTrial(userId, amount);
    }
  }

  /** Take trial hands out of the unsaved count: saved, or dropped and never to be saved. */
  private forgetTrial(userId: string, amount: number): void {
    const left = (this.trialUnsaved.get(userId) ?? 0) - amount;
    if (left > 0) this.trialUnsaved.set(userId, left);
    else this.trialUnsaved.delete(userId);
  }

  /**
   * Put counts whose save is not known to have happened back in `pending`, AHEAD of what was metered while the save
   * ran (they are older), and hold the same bound `add` holds (Wave K, 2026-12-06): a failing database used to grow
   * `pending` past PLAYER_HUD_USAGE_PENDING_MAX on every failed save.
   */
  private restore(entries: ReadonlyArray<readonly [string, number]>): void {
    const newer = [...this.pending];
    this.pending.clear();
    for (const [key, amount] of entries)
      this.pending.set(key, (this.pending.get(key) ?? 0) + amount);
    for (const [key, amount] of newer) this.pending.set(key, (this.pending.get(key) ?? 0) + amount);
    this.dropOverflow();
  }

  /**
   * The durable home of the trial count (PlayerHudEntitlement.ts's injected dependency). `read` answers the stored
   * total plus what this process has spent and not saved; `note` is called once for each trial hand spent and only
   * adds one in memory.
   */
  trialPersistence(): PlayerHudTrialPersistence {
    return {
      read: async (userId) => {
        if (typeof userId !== 'string' || !UUID.test(userId)) return null;
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), PLAYER_HUD_USAGE_DB_TIMEOUT_MS);
        (t as { unref?: () => void }).unref?.();
        try {
          const stored = await this.deps.trialHandsUsed(userId, ac.signal);
          const base = Number.isFinite(stored) ? Math.max(0, Math.floor(stored)) : 0;
          return base + (this.trialUnsaved.get(userId.toLowerCase()) ?? 0);
        } finally {
          clearTimeout(t);
        }
      },
      note: (userId) => this.add(userId, PLAYER_HUD_TRIAL_FEATURE, 1),
    };
  }

  /**
   * Save what accumulated, in batches. One run at a time (a call while one runs gets that run). True when nothing
   * is left unsaved. Never throws.
   */
  flush(): Promise<boolean> {
    if (this.flushRun) return this.flushRun;
    const run = this.flushOnce()
      .catch(() => false)
      .finally(() => {
        if (this.flushRun === run) this.flushRun = null;
      });
    this.flushRun = run;
    return run;
  }

  private async flushOnce(): Promise<boolean> {
    if (this.pending.size === 0) return true;
    if (this.deps.now() < this.pausedUntil) return false;
    // what is sent leaves `pending` now, so hands metered while the save runs are kept for the next one
    // trial rows first: if the save is cut short, the count that decides access is the part that got out
    const taken = [...this.pending].sort(
      (x, y) =>
        Number(y[0].includes(`${SEP}${PLAYER_HUD_TRIAL_FEATURE}${SEP}`)) -
        Number(x[0].includes(`${SEP}${PLAYER_HUD_TRIAL_FEATURE}${SEP}`))
    );
    this.pending.clear();
    let clean = true;
    for (let i = 0; i < taken.length; i += PLAYER_HUD_USAGE_BATCH) {
      const batch = taken.slice(i, i + PLAYER_HUD_USAGE_BATCH);
      const rows: PlayerHudUsageRow[] = batch.map(([key, amount]) => {
        const [user_id, feature, month] = key.split(SEP);
        return { user_id, feature: feature as PlayerHudUsageFeature, month, amount };
      });
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), PLAYER_HUD_USAGE_DB_TIMEOUT_MS);
      (t as { unref?: () => void }).unref?.();
      try {
        const added = await this.deps.add(rows, ac.signal);
        this.counters.saves += 1;
        if (typeof added === 'number' && Number.isFinite(added) && added < rows.length) {
          this.counters.skipped += rows.length - Math.max(0, Math.floor(added));
          clean = false;
        }
        for (const r of rows) {
          this.counters.saved += r.amount;
          if (r.feature === PLAYER_HUD_TRIAL_FEATURE) this.forgetTrial(r.user_id, r.amount);
        }
      } catch (error) {
        // not known to be written: the counts go back and are sent again by the next save
        clean = false;
        this.counters.saveFailed += 1;
        if (error instanceof Error && error.message === PLAYER_HUD_USAGE_SCHEMA_MISSING) {
          this.pausedUntil = this.deps.now() + PLAYER_HUD_USAGE_SCHEMA_PAUSE_MS;
          this.restore(taken.slice(i));
          break;
        }
        this.restore(batch);
      } finally {
        clearTimeout(t);
      }
    }
    return clean;
  }

  stats(): Record<string, number> {
    return { ...this.counters, pending: this.pending.size, trialViewers: this.trialUnsaved.size };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Production dependencies
// ---------------------------------------------------------------------------------------------------------------

/** PostgREST (PGRST202) and Postgres (42883) both say "no such function" when the migration is not installed. */
const missing = (error: { code?: string; message?: string }): boolean =>
  error.code === 'PGRST202' ||
  error.code === '42883' ||
  /could not find the function|function .* does not exist/i.test(error.message ?? '');

interface DbAnswer {
  data: unknown;
  error: { code?: string; message?: string } | null;
}
interface DbClient {
  rpc(name: string, args: object): { abortSignal(signal: AbortSignal): PromiseLike<DbAnswer> };
}

/** The production dependencies. `clientForTest` stands in for the database client in a test of these wrappers. */
export function supabasePlayerHudUsageDeps(clientForTest?: unknown): PlayerHudUsageDeps {
  const client = async (): Promise<DbClient> =>
    clientForTest !== undefined
      ? (clientForTest as DbClient)
      : ((await import('../supabase.js')).supabase as unknown as DbClient);
  return {
    add: bindToProcessRoot(async (rows: PlayerHudUsageRow[], signal: AbortSignal) => {
      // the function answers how many rows it added; a row it refuses is skipped there and is not sent again from
      // here (sending the batch again would add the accepted rows twice). The count goes back to the meter, which
      // reports a save that added fewer rows than it sent as not clean.
      const { data, error } = await (await client())
        .rpc('fn_player_hud_usage_add', { p_rows: rows })
        .abortSignal(signal);
      if (error)
        throw new Error(
          missing(error) ? PLAYER_HUD_USAGE_SCHEMA_MISSING : 'player hud usage add failed'
        );
      const added = Number(data);
      return Number.isFinite(added) ? added : undefined;
    }),
    trialHandsUsed: bindToProcessRoot(async (userId: string, signal: AbortSignal) => {
      const { data, error } = await (await client())
        .rpc('fn_player_hud_trial_hands_used', { p_user_id: userId })
        .abortSignal(signal);
      if (error) throw new Error('player hud trial read failed');
      const n = Number(data);
      return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
    }),
    now: () => Date.now(),
  };
}

let shared: PlayerHudUsageMeter | null = null;

/** The process's one meter (lazy). */
export function playerHudUsageMeter(): PlayerHudUsageMeter {
  if (!shared) shared = new PlayerHudUsageMeter(supabasePlayerHudUsageDeps());
  return shared;
}
/** Test hook. */
export function setPlayerHudUsageMeterForTest(meter: PlayerHudUsageMeter | null): void {
  shared = meter;
}
