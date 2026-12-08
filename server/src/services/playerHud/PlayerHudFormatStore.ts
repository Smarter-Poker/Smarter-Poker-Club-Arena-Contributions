/**
 * THE SMARTER HUD: THE FORMAT AND VERSUS STORE (2026-12-03, lane FORMAT-VERSUS).
 *
 * The engine main thread's memory of the two additive player-HUD profiles: PlayerHudFormatProfile (one player in one
 * format group) and PlayerHudVersusProfile (one opponent against one entitled viewer). It is fed by the accepted
 * hand (services/supabase/handHistory.ts, after the authoritative commit) and read by the HUD packet builder. It is
 * separate from the lifetime profile's store (services/OpponentHudStore.ts): it shares no state with it, changes
 * nothing in it, and nothing here is an input to any decision.
 *
 * OFF, IT DOES NOTHING AT ALL. The store works only while the HUD is RECORDING (PlayerHudRollout.ts
 * playerHudRecording: rollout 2, or rollout 1 inside a beta viewer's session; the functions at the foot of this
 * file follow it). Not recording: no hand is parsed, no row is read or written, no timer runs. While it records it
 * also holds the lifetime profile store's second arming reason (OpponentHudStore.setPlayerHudReason), so the plates
 * do not depend on a Horse strategy switch.
 *
 * Dirty observed pairs checkpoint in batches after five seconds, and again on graceful shutdown. Public hand
 * history cannot certify the original viewer's admission. A hard crash before this checkpoint or a prolonged
 * database outage may therefore leave a smaller observed sample. Other profiles retain their regular 30-minute save.
 * Each observed pair journals individual changes until acknowledgement and durably retains 128 full hand IDs
 * in canonical (ended time, ID) order. Competing writers replay only certified hands absent from the stored
 * window, withholding older arrivals where uniqueness cannot be established.
 *
 * NO SECOND PARSE (lane ENGINE-FIX, review M8). The lifetime store has just built the public record and the
 * per-player deltas of the same accepted hand; the recorder takes them (OpponentHudStore.takeParsedHand) and parses
 * for itself only when the lifetime store did not (it is not maintaining, or refused the row).
 *
 * EVERY HAND ONCE, WITH MORE THAN ONE WRITER. A row is written whole, and more than one engine process can hold the
 * same player (a cutover overlap). Every row carries a revision; a save names the revision it was built on and the
 * database writes it only when the stored row is still that revision (compare-and-swap, the lifetime store's rule).
 * What this process has not saved is kept beside each profile as a delta of the same shape, so a refused save is
 * answered by reading the stored row and adding the delta to it: no hand another process counted is lost and none of
 * this process's is counted twice. A save whose outcome is unknown (a timeout) leaves a token; the stored row lists
 * the tokens of the saves that reached it, so the next read says whether that save landed.
 *
 * LOADING. A profile is read when its player is first seen: at a seat warm (warm) or in his first accepted hand
 * (whichever comes first). Hands that arrive while it loads, or while a load has failed, are kept in its delta and
 * added to the stored row when it arrives. A reader gets nothing for a profile that is not loaded yet.
 *
 * BOUNDED, AND UNSAVED WORK IS NEVER DROPPED (review M8). Each cache is least-recently-used with a ceiling. Room is
 * made only when a NEW key is inserted (never once per hand), by looking at no more than PLAYER_HUD_EVICT_SCAN of the
 * oldest entries; one with unsaved hands is skipped, never deleted. If the cache is still past its ceiling by a
 * quarter an early save is asked for (one save at a time), and a save ends by letting go of everything clean beyond
 * the ceiling in one pass. There is no "drop the oldest regardless" any more.
 *
 * THE FORMAT OF A TOURNAMENT HAND: ONE CLASSIFIER (review M6). The recorder and the read path both call
 * PlayerHudTable.playerHudFormatOf, with its fallback on variant, tournament_type and the satellite target, so a
 * tournament with no recorded contract (a legacy row) or a new one is counted and is counted where the handler will
 * read it. The row comes from the engine's own tournament manager when it has it (no IO), otherwise from one
 * database read; a row that was READ is a definite answer and is cached (a tournament with no row is 'tournament').
 * A read that FAILS is tried again with a doubling pause (15 s, 30 s, ... at most ten minutes), never every 15
 * seconds for the life of an event; the hands wait in a bounded queue meanwhile.
 *
 * RESTARTABLE FROM THE PLATFORM'S OWN HAND RECORD (review M3). What a restart cut off (the exit deadline, a crash)
 * is counted again from hand_history at the next start. See THE SYNC POINT AND THE CATCH-UP above the class.
 * It is not a scheduled job: it runs once per arming, bounded, and the live path is what it completes.
 *
 * VERSUS RETENTION (2026-12-03, lane ENGINE-INTEGRATE). A (viewer, opponent) pair whose newest counted hand is older
 * than PLAYER_HUD_VERSUS_RETENTION_MS (90 days) is forgotten, so the versus table cannot grow without limit:
 *   - a stored pair that old is not read into memory: the pair starts again from nothing, and its next save replaces
 *     the stored row whole (adopt);
 *   - at save time, at most once every PLAYER_HUD_VERSUS_PRUNE_MS per engine process, the store asks the database to
 *     delete up to PLAYER_HUD_VERSUS_PRUNE_LIMIT stored pairs that old (the injected `versus.prune`). A pair this
 *     process still holds with newer hands is unharmed: its next save finds no row and writes it again.
 * Format profiles are one row per player, family and format group and are bounded by the player count; they are kept.
 *
 * OTHER SAVERS, AND WHAT IS SAVED FIRST (review M2). `alsoPersist` registers a save step (PlayerHudUsageMeter.ts's
 * batched usage and trial counts). The steps run FIRST: before the profiles on every save and at the graceful stop,
 * and on their own short timer (PLAYER_HUD_USAGE_FLUSH_MS) between the 30-minute saves. So the count that decides a
 * viewer's access is never behind a long profile save.
 *
 * A SAVE THAT KEEPS FAILING IS SAID OUT LOUD. PLAYER_HUD_SAVE_ALERT_AFTER failing saves in a row (profiles or a save
 * step) raise the injected `alert` (production: the lifetime store's Production Alerts sink, the one its own
 * tickAlerts conditions use); the first clean save resolves it.
 *
 * BY POSITION AND TODAY (wave 3 lane D, 2026-12-06). Two more tables of the same kind (PlayerHudPositionToday.ts),
 * kept only when the deps carry `extra`: counted from the same hand and the same deltas, loaded at the same warm,
 * saved by the same save (one batched call per kind), read back by the same catch-up. A today profile carries its
 * Chicago day; its table never adds or subtracts across two days (TableSpec.period). Both are OPTIONAL tables: while
 * their database functions are missing they hold nothing and never make a save unclean, fail it or hold back the
 * sync point.
 *
 * The database is reached only through the injected deps, so tests run on fakes.
 */
import {
  applyObservedCounts,
  emptyObservedProfile,
  forEachObservedPair,
  observedKey,
  validObservedProfile,
  type ObservedProfile,
  type ObservedCounts,
} from './PlayerHudObserved.js';
import { randomUUID } from 'node:crypto';
import {
  extractHandDeltas,
  handRecordFromRow,
  isHudFamily,
  type HudFamily,
  type HudHandDelta,
  type HudHandRecord,
} from '../../engine/opponentHud/OpponentHudProfile.js';
import {
  armOpponentHudForPlayerHud,
  playerHudSaveAlert,
  supabaseHudDeps,
  takeOpponentHudParsedHand,
} from '../OpponentHudStore.js';
import { bindToProcessRoot } from '../supabase/dataActorContext.js';
import { playerHudRecording } from './PlayerHudRollout.js';
import type { PlayerHudFormat } from './PlayerHudContract.js';
import { playerHudFormatOf, type PlayerHudTournamentRow } from './PlayerHudTable.js';
import {
  isPlayerHudFamily,
  playerHudPreflopDeltas,
  playerHudFormatOnlyRecordFromRow,
  type PlayerHudFamily,
  type PlayerHudGameRefusal,
  type PlayerHudHandRecord,
} from './PlayerHudGames.js';
import { PLAYER_HUD_USAGE_FLUSH_MS } from './PlayerHudUsageMeter.js';
import {
  PLAYER_HUD_COUNTER_VERSION,
  addPlayerHudCounters,
  emptyPlayerHudCounters,
  notePlayerHudSaveToken,
  playerHudHandKey,
  playerHudCountersEmpty,
  subtractPlayerHudCounters,
  type PlayerHudCountRow,
  type PlayerHudCounters,
} from './PlayerHudFormatCounters.js';
import {
  applyPlayerHudFormatHand,
  emptyPlayerHudFormatProfile,
  extractPlayerHudFormatCounts,
  isPlayerHudFormatGroup,
  playerHudFormatCountRows,
  playerHudFormatGroup,
  validPlayerHudFormatProfile,
  type PlayerHudFormatGroup,
  type PlayerHudFormatProfile,
  type PlayerHudSpinSize,
} from './PlayerHudFormatProfile.js';
import {
  applyPlayerHudVersusHand,
  emptyPlayerHudVersusProfile,
  extractPlayerHudVersusCounts,
  playerHudVersusCountRows,
  validPlayerHudVersusProfile,
  type PlayerHudVersusProfile,
} from './PlayerHudVersusProfile.js';
import {
  applyPlayerHudPositionHand,
  applyPlayerHudTodayHand,
  emptyPlayerHudPositionProfile,
  emptyPlayerHudTodayProfile,
  extractPlayerHudPositionTodayCounts,
  playerHudChicagoDay,
  playerHudPositionCountRows,
  playerHudPositionKey,
  playerHudTodayCountRows,
  playerHudTodayKey,
  validPlayerHudPositionProfile,
  validPlayerHudTodayProfile,
  type PlayerHudPositionProfile,
  type PlayerHudTodayProfile,
  type PlayerHudTodayRows,
} from './PlayerHudPositionToday.js';

/** The timing constants mirror services/OpponentHudStore.ts (PlayerHudFormatStore.test.ts pins them equal). */
export const PLAYER_HUD_DB_TIMEOUT_MS = 2_000;
export const PLAYER_HUD_RETRY_MS = 15_000;
export const PLAYER_HUD_PERSIST_MS = 30 * 60_000;
// Observations cannot be reconstructed from a public hand archive. Checkpoint dirty pairs promptly in batches.
export const PLAYER_HUD_OBSERVATION_FLUSH_MS = 5_000;
const MAX_UNSAVED_OBSERVATIONS_PER_PAIR = 1_024;
export const PLAYER_HUD_REFRESH_MS = 30 * 60_000;
/**
 * Rows per save call, and save calls in flight at once (review M2, M3). A row is about 2 KB and the database
 * function takes up to 200; 100 rows in 4 calls is 400 rows a round trip, so a fleet-sized unsaved set fits inside
 * the graceful stop's deadline. The lifetime store saves 25 at a time, one call after another; this store no longer
 * mirrors that number. Each key is in one call only and every call takes its rows in key order, so two calls never
 * hold rows the other wants.
 */
export const PLAYER_HUD_PERSIST_BATCH = 100;
export const PLAYER_HUD_PERSIST_PARALLEL = 4;
export const PLAYER_HUD_PERSIST_MERGE_ROUNDS = 3;
/** inserting a new key looks at no more than this many of the oldest entries for one to let go of */
export const PLAYER_HUD_EVICT_SCAN = 64;
/** past the ceiling by this factor an early save is asked for, so clean entries can go */
export const PLAYER_HUD_EARLY_SAVE_FACTOR = 1.25;
/** the longest pause between tries to read a tournament's format after failed reads (doubling from RETRY_MS) */
export const PLAYER_HUD_GROUP_RETRY_MAX_MS = 10 * 60_000;
/** failing saves in a row that raise the alert */
export const PLAYER_HUD_SAVE_ALERT_AFTER = 2;
/**
 * THE SYNC POINT AND THE CATCH-UP (see above the class).
 * SYNC_KEY: the stored row that is the sync point (its user is not a player id, so it can never be a profile).
 * CATCHUP_MAX_MS: a restart is caught up only when the sync point is no older than this (one missed three-hourly
 *   cycle plus slack); an older gap is not read back.
 * CATCHUP_MARGIN_MS: the catch-up starts this long before the sync point (a hand that ended before a save began can
 *   commit after it). CATCHUP_SKEW_MS: a hand this much older than a profile's stored watermark is already in it.
 * SYNC_STALE_MS: an OPEN sync point not rewritten for this long has no live writer (a live one rewrites it at
 *   every 30-minute save).
 */
export const PLAYER_HUD_SYNC_USER = '#sync';
export const PLAYER_HUD_SYNC_KEY = 'nlh|cash|#sync';
export const PLAYER_HUD_CATCHUP_MAX_MS = 4 * 60 * 60_000;
export const PLAYER_HUD_CATCHUP_MARGIN_MS = 60_000;
export const PLAYER_HUD_CATCHUP_SKEW_MS = 30_000;
export const PLAYER_HUD_CATCHUP_PAGE_ROWS = 250;
export const PLAYER_HUD_CATCHUP_MAX_PAGES = 400;
export const PLAYER_HUD_CATCHUP_PAUSE_MS = 200;
export const PLAYER_HUD_CATCHUP_APPLY_SLICE = 50;
export const PLAYER_HUD_CATCHUP_ATTEMPTS = 3;
export const PLAYER_HUD_SYNC_STALE_MS = PLAYER_HUD_PERSIST_MS + 5 * 60_000;
export const PLAYER_HUD_SYNC_RECHECK_MS = 30_000;
/** keys per read call */
export const PLAYER_HUD_READ_BATCH = 100;
export const PLAYER_HUD_FORMAT_CACHE_MAX = 18_000;
export const PLAYER_HUD_VERSUS_CACHE_MAX = 20_000;
/** the by-position and today profiles (wave 3): one each per player and family, the format cache's ceiling each */
export const PLAYER_HUD_EXTRA_CACHE_MAX = 18_000;
/** hands of tournaments whose format is not known yet: at most this many wait, and this many per tournament */
export const PLAYER_HUD_PENDING_MAX = 2_000;
export const PLAYER_HUD_PENDING_PER_TOURNAMENT = 200;
export const PLAYER_HUD_TOURNAMENT_CACHE_MAX = 5_000;
/** a viewer noted as entitled stays so this long without being noted again (the packet route notes him each time) */
export const PLAYER_HUD_VIEWER_TTL_MS = 10 * 60_000;
export const PLAYER_HUD_VIEWERS_MAX = 50_000;
export const PLAYER_HUD_SCHEMA_MISSING = 'player hud schema missing';
/** a versus pair with no counted hand for this long is forgotten */
export const PLAYER_HUD_VERSUS_RETENTION_MS = 90 * 24 * 60 * 60_000;
/** how often one engine process asks the database to delete forgotten pairs, and how many per call */
export const PLAYER_HUD_VERSUS_PRUNE_MS = 6 * 60 * 60_000;
export const PLAYER_HUD_VERSUS_PRUNE_LIMIT = 500;

export interface PlayerHudStoredRow {
  /** the row key: 'family|format|user' (format profiles) or 'family|viewer|opponent' (versus profiles) */
  k: string;
  rev: number;
  profile: unknown;
}
export interface PlayerHudSaveRow {
  k: string;
  base_rev: number;
  hands: number;
  wm_ms: number;
  profile: unknown;
}
export interface PlayerHudTableDeps {
  read(keys: string[], signal: AbortSignal): Promise<PlayerHudStoredRow[]>;
  /** writes each row whose base_rev is the stored revision (0: no row); returns the keys it refused */
  upsert(rows: PlayerHudSaveRow[], signal: AbortSignal): Promise<string[]>;
  /**
   * delete up to `limit` stored rows whose newest counted hand is older than `beforeMs` (epoch ms); answers how
   * many went. Only the versus table is ever asked.
   */
  prune?(beforeMs: number, limit: number, signal: AbortSignal): Promise<number>;
}
export type PlayerHudTournamentGroup = Exclude<PlayerHudFormatGroup, 'cash'>;
export interface PlayerHudFormatStoreDeps {
  format: PlayerHudTableDeps;
  versus: PlayerHudTableDeps;
  observed?: PlayerHudTableDeps;
  /**
   * the by-position and today profiles' table (wave 3, player_hud_extra_profiles; keys 'position|family|user' and
   * 'today|family|user'). Absent: neither is kept, and nothing else changes.
   */
  extra?: PlayerHudTableDeps;
  /** the tournament's format group without IO (the engine's own tournament row); null when it does not hold it */
  peekTournamentGroup?(tournamentId: string): PlayerHudTournamentGroup | null;
  /**
   * the tournament's format group from the database (one read per tournament). It resolves a group whenever the
   * read worked (PlayerHudTable.playerHudFormatOf over the row; a tournament with no row is 'tournament'), null when
   * it cannot be told, and rejects when the read failed.
   */
  tournamentGroup?(
    tournamentId: string,
    signal: AbortSignal
  ): Promise<PlayerHudTournamentGroup | null>;
  /**
   * public-fields hand rows after (afterAt, afterId) up to untilIso, oldest first: the boot catch-up's source
   * (production: fn_opponent_hud_hands_page, the function the lifetime store's own catch-up reads). Absent: no
   * catch-up is ever run.
   */
  handsPage?(
    afterAt: string,
    afterId: string,
    limit: number,
    signal: AbortSignal,
    untilIso?: string
  ): Promise<{ id: string; created_at: string }[]>;
  /** raise or resolve the "saves keep failing" condition (production: the lifetime store's Production Alerts sink) */
  alert?(firing: boolean, summary: string): void;
  /** pause used by the catch-up between pages (tests inject a recorder); absent, a real unref'd timer */
  sleep?(ms: number): Promise<void>;
  now(): number;
  /** a fresh save token (tests inject a counter); absent, a random uuid */
  token?(): string;
  /** cache ceilings (tests); absent, PLAYER_HUD_FORMAT_CACHE_MAX and PLAYER_HUD_VERSUS_CACHE_MAX */
  cacheMax?: { format?: number; versus?: number; extra?: number };
}

const USER_ID = /^[0-9a-f-]{8,64}$/i;
const formatKey = (family: PlayerHudFamily, format: PlayerHudFormatGroup, user: string) =>
  `${family}|${format}|${user}`;
const versusKey = (family: HudFamily, viewer: string, opponent: string) =>
  `${family}|${viewer}|${opponent}`;

interface Entry<P extends PlayerHudCounters> {
  state: 'loading' | 'ready' | 'failed';
  /** everything known: the stored row as last read plus what this process has counted since */
  view: P;
  /** what this process has counted and not saved (null: nothing) */
  unsaved: P | null;
  /** revision of the stored row `view` was built on (0: no stored row) */
  rev: number;
  readAt: number;
  requestedAt: number;
  retryAt: number;
  /** a save of this entry is in flight */
  saving: boolean;
  /** saves whose outcome is unknown: token -> what that save carried */
  unknown: Map<string, P>;
  /** Only directed observed rows use this journal. Keep each unacknowledged hand separate so a
   * cold read, revision conflict or lost write response may replay just the missing hands. */
  observedHands?: Map<string, { at: number; counts: ObservedCounts }>;
  /** when `unsaved` last went from nothing to something (the save order: oldest first) */
  dirtyAt: number;
  /**
   * THE CATCH-UP'S MEASURE OF THE STORED ROW: the newest hand time and the hand ids of the stored row as another
   * writer left it (a row whose watermark is not later than this arming). A caught-up hand is applied only when it
   * is not older than gapWm less the skew and is not one of gapIds. Null until the row has been read.
   */
  gapWm: number | null;
  gapIds: string[] | null;
}

/** The same identity with nothing counted. */
function blank<P extends PlayerHudCounters>(p: P): P {
  const out = {
    ...p,
    ...emptyPlayerHudCounters(),
    ...('receipts' in p ? { receipts: [], floor: null } : {}),
  };
  delete out.sv;
  return out;
}

interface TableSpec<P extends PlayerHudCounters> {
  valid(x: unknown): x is P;
  keyOf(p: P): string;
  max: number;
  /** a stored profile whose newest hand is older than this is not read into memory (absent: kept for ever) */
  retainMs?: number;
  /**
   * The period a profile counts (the today profiles: its Chicago day; absent: one period for ever). Two profiles of
   * different periods are never added or subtracted: a stored row of an earlier period than this process's unsaved
   * hands is replaced whole, and unsaved hands of an earlier period than the stored row are let go.
   */
  period?(p: P): string;
  replayHand?(p: P, id: string, at: number, counts: ObservedCounts): boolean;
  /**
   * An optional table (by position and today, wave 3): when its database functions are not installed it drops what
   * it holds and counts nothing for the pause, so a missing migration never holds unsaved work, never fails a save
   * and never holds back the sync point of the format profiles.
   */
  optional?: boolean;
}

/** One stored table's cache: load, count, save, merge, evict. */
class CounterTable<P extends PlayerHudCounters> {
  readonly cache = new Map<string, Entry<P>>();
  /** stored rows whose watermark is later than this include this process's own hands (see Entry.gapWm) */
  gapCeiling = Number.POSITIVE_INFINITY;
  /** while true the stored row's hand ids are kept beside each entry for the catch-up */
  keepGapIds = false;
  private readonly wanted = new Set<string>();
  private readonly refreshing = new Set<string>();
  counters = {
    loads: 0,
    loadFailed: 0,
    saves: 0,
    saveFailed: 0,
    refused: 0,
    merged: 0,
    dropped: 0,
    expired: 0,
    pruned: 0,
  };
  disabledUntil = 0;
  private prunedAt = 0;

  constructor(
    private readonly spec: TableSpec<P>,
    private readonly db: PlayerHudTableDeps,
    private readonly deps: PlayerHudFormatStoreDeps
  ) {}

  private timed<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    (t as { unref?: () => void }).unref?.();
    return run(ac.signal).finally(() => clearTimeout(t));
  }

  /** The entry for a key, created (and queued for loading) when first seen. `make` builds its empty profile. */
  ensure(k: string, make: () => P): Entry<P> {
    const now = this.deps.now();
    let e = this.cache.get(k);
    if (e) {
      // least recently used last
      this.cache.delete(k);
      this.cache.set(k, e);
      if (e.state === 'failed' && now >= e.retryAt) this.wanted.add(k);
      else if (e.state === 'loading' && now - e.requestedAt >= PLAYER_HUD_DB_TIMEOUT_MS * 2)
        this.wanted.add(k);
      else if (
        e.state === 'ready' &&
        e.unsaved === null &&
        !e.saving &&
        now - e.readAt > PLAYER_HUD_REFRESH_MS
      )
        this.refreshing.add(k);
      return e;
    }
    e = {
      state: 'loading',
      view: make(),
      unsaved: null,
      ...(this.spec.replayHand ? { observedHands: new Map() } : {}),
      rev: 0,
      readAt: 0,
      requestedAt: now,
      retryAt: 0,
      saving: false,
      unknown: new Map(),
      dirtyAt: 0,
      gapWm: null,
      gapIds: null,
    };
    this.cache.set(k, e);
    this.wanted.add(k);
    // room is made here, when a key is new, and nowhere on the per-hand path
    this.evictSome(k);
    return e;
  }

  /** Count into an entry: `apply` returns true when it changed the profile it was given. */
  count(e: Entry<P>, apply: (p: P) => boolean): boolean {
    if (!apply(e.view)) return false;
    if (e.unsaved === null) {
      e.unsaved = blank(e.view);
      e.dirtyAt = this.deps.now();
    }
    apply(e.unsaved);
    return true;
  }

  countObserved(e: Entry<P>, id: string, at: number, counts: ObservedCounts): boolean {
    if (e.observedHands?.has(id)) return false;
    if (e.observedHands && e.observedHands.size >= MAX_UNSAVED_OBSERVATIONS_PER_PAIR) {
      this.counters.dropped++;
      return false;
    }
    const apply = this.spec.replayHand;
    if (!apply || !e.observedHands || !apply(e.view, id, at, counts)) return false;
    if (!e.unsaved) {
      e.unsaved = blank(e.view);
      e.dirtyAt = this.deps.now();
    }
    e.observedHands.set(id, { at, counts });
    e.unsaved.hands = e.observedHands.size;
    return true;
  }

  /** Start the reads queued by ensure (fire and forget; never throws). */
  flush(): void {
    if (this.deps.now() < this.disabledUntil) {
      this.wanted.clear();
      this.refreshing.clear();
      return;
    }
    const want = [...this.wanted];
    this.wanted.clear();
    const now = this.deps.now();
    for (const k of want) {
      const e = this.cache.get(k);
      if (e) {
        e.state = 'loading';
        e.requestedAt = now;
      }
    }
    for (let i = 0; i < want.length; i += PLAYER_HUD_READ_BATCH)
      void this.load(want.slice(i, i + PLAYER_HUD_READ_BATCH));
    const stale = [...this.refreshing];
    this.refreshing.clear();
    for (let i = 0; i < stale.length; i += PLAYER_HUD_READ_BATCH)
      void this.reloadMerge(stale.slice(i, i + PLAYER_HUD_READ_BATCH));
  }

  /**
   * The catch-up's load: the named entries are read now and the call resolves when the reads have answered. True
   * when every one of them is ready. Never throws.
   */
  async loadNow(keys: readonly string[]): Promise<boolean> {
    const cold = keys.filter((k) => {
      const e = this.cache.get(k);
      return !!e && e.state !== 'ready';
    });
    for (const k of cold) this.wanted.delete(k);
    const now = this.deps.now();
    for (const k of cold) {
      const e = this.cache.get(k);
      if (e) {
        e.state = 'loading';
        e.requestedAt = now;
      }
    }
    for (let i = 0; i < cold.length; i += PLAYER_HUD_READ_BATCH)
      await this.load(cold.slice(i, i + PLAYER_HUD_READ_BATCH));
    return keys.every((k) => this.cache.get(k)?.state === 'ready');
  }

  private async load(keys: string[]): Promise<void> {
    try {
      const rows = await this.timed(PLAYER_HUD_DB_TIMEOUT_MS, (s) => this.db.read(keys, s));
      const byKey = new Map<string, PlayerHudStoredRow>();
      for (const r of Array.isArray(rows) ? rows : [])
        if (r && typeof r.k === 'string') byKey.set(r.k, r);
      const now = this.deps.now();
      for (const k of keys) {
        const e = this.cache.get(k);
        if (!e || e.state === 'ready') continue;
        this.adopt(k, e, byKey.get(k));
        e.state = 'ready';
        e.readAt = now;
      }
      this.counters.loads += 1;
    } catch (error) {
      const now = this.deps.now();
      if (error instanceof Error && error.message === PLAYER_HUD_SCHEMA_MISSING) {
        this.disabledUntil = now + 10 * 60_000;
        if (this.spec.optional) {
          this.cache.clear();
          this.counters.loadFailed += 1;
          return;
        }
      }
      for (const k of keys) {
        const e = this.cache.get(k);
        if (!e || e.state === 'ready') continue;
        e.state = 'failed';
        e.retryAt = now + PLAYER_HUD_RETRY_MS;
      }
      this.counters.loadFailed += 1;
    }
  }

  /** Put the entry on the stored row: view = the stored profile plus what this process has not saved. */
  private adopt(k: string, e: Entry<P>, row: PlayerHudStoredRow | undefined): void {
    if (!row && !e.observedHands) {
      // no stored row: what this process holds is the record, and the next save inserts it
      e.rev = 0;
      if (e.gapWm === null) e.gapWm = -1;
      return;
    }
    const rev =
      Number.isSafeInteger(Number(row?.rev)) && Number(row?.rev) > 0 ? Number(row?.rev) : 0;
    // a row of another version, or under another key, is not read: it is replaced whole by the next save
    let stored =
      row && this.spec.valid(row.profile) && this.spec.keyOf(row.profile) === k
        ? structuredClone(row.profile)
        : blank(e.view);
    // retention: a stored profile not seen for longer than the table keeps is forgotten; the next save of this
    // entry replaces the stored row whole (the revision below is still the stored one)
    if (
      this.spec.retainMs !== undefined &&
      stored.hands > 0 &&
      this.deps.now() - stored.wm > this.spec.retainMs
    ) {
      stored = blank(e.view);
      this.counters.expired += 1;
    }
    // the stored row as another writer left it (never one that already holds this process's own hands)
    if (stored.wm <= this.gapCeiling) {
      if (e.gapWm === null || stored.wm > e.gapWm) e.gapWm = stored.wm;
      if (this.keepGapIds) e.gapIds = [...new Set([...(e.gapIds ?? []), ...stored.ids])];
    } else if (e.gapWm === null) e.gapWm = -1;
    if (e.observedHands && this.spec.replayHand) {
      // The stored aggregate already includes every hand in its ID window. Rebuild the
      // unsaved delta from the remaining individual observations, including on first load.
      for (const [id, hand] of e.observedHands) {
        if (!this.spec.replayHand(stored, id, hand.at, hand.counts)) e.observedHands.delete(id);
      }
      e.unsaved = e.observedHands.size ? blank(stored) : null;
      if (e.unsaved) e.unsaved.hands = e.observedHands.size;
      e.view = stored;
      e.rev = rev;
      e.unknown.clear();
      return;
    }
    // periods (the today profiles): what is unsaved and the stored row must count the same day to be added
    const period = this.spec.period;
    if (period && e.unsaved) {
      const mine = period(e.unsaved);
      const theirs = period(stored);
      if (mine > theirs) {
        // the stored row is of an earlier day: this process's day replaces it whole
        stored = blank(e.unsaved);
        e.unknown.clear();
      } else if (mine < theirs) {
        // another writer has already started a later day: the unsaved hands of the earlier one no longer show
        e.unsaved = null;
        e.unknown.clear();
      }
    }
    // a save of ours whose outcome was unknown: the stored row's tokens say whether it landed
    for (const [token, carried] of e.unknown)
      if (
        stored.sv?.includes(token) &&
        e.unsaved &&
        (!period || period(carried) === period(e.unsaved))
      )
        subtractPlayerHudCounters(e.unsaved, carried);
    e.unknown.clear();
    if (e.unsaved && playerHudCountersEmpty(e.unsaved)) e.unsaved = null;
    if (e.unsaved) addPlayerHudCounters(stored, e.unsaved);
    e.view = stored;
    e.rev = rev;
  }

  /** Re-read stored rows and merge onto the ones another writer has moved. Never throws. */
  async reloadMerge(keys: string[], refused = false): Promise<void> {
    const mine = keys.filter((k) => {
      const e = this.cache.get(k);
      return e?.state === 'ready' && !e.saving;
    });
    if (!mine.length) return;
    try {
      const rows = await this.timed(PLAYER_HUD_DB_TIMEOUT_MS, (s) => this.db.read(mine, s));
      const byKey = new Map<string, PlayerHudStoredRow>();
      for (const r of Array.isArray(rows) ? rows : [])
        if (r && typeof r.k === 'string') byKey.set(r.k, r);
      const now = this.deps.now();
      for (const k of mine) {
        const e = this.cache.get(k);
        if (!e || e.state !== 'ready' || e.saving) continue;
        const row = byKey.get(k);
        e.readAt = now;
        if (row && Number(row.rev) === e.rev && !(refused && e.observedHands)) continue;
        this.adopt(k, e, row);
        this.counters.merged += 1;
      }
    } catch {
      this.counters.loadFailed += 1;
    }
  }

  /** Save every loaded profile with unsaved hands. Returns false when something stayed unsaved. */
  async persist(): Promise<boolean> {
    if (this.deps.now() < this.disabledUntil) return false;
    let clean = true;
    const dirty = (keys?: Iterable<string>): string[] => {
      const out: string[] = [];
      const visit = (k: string, e: Entry<P> | undefined) => {
        if (!e || e.unsaved === null) return;
        if (e.state !== 'ready' || e.saving) clean = false;
        else out.push(k);
      };
      if (keys) for (const k of keys) visit(k, this.cache.get(k));
      else {
        for (const [k, e] of this.cache) visit(k, e);
        // oldest unsaved first: if the save is cut short, what waited longest is what got out
        out.sort((x, y) => (this.cache.get(x)?.dirtyAt ?? 0) - (this.cache.get(y)?.dirtyAt ?? 0));
      }
      return out;
    };
    const writeBatch = async (batch: string[]): Promise<string[]> => {
      const refusedKeys: string[] = [];
      {
        type Sent = {
          k: string;
          e: Entry<P>;
          rev: number;
          token: string;
          carried: P;
          observedIds?: string[];
        };
        const sent: Sent[] = [];
        const body: PlayerHudSaveRow[] = [];
        for (const k of batch) {
          const e = this.cache.get(k);
          if (!e || e.state !== 'ready' || e.saving || e.unsaved === null) continue;
          // the row is copied now: what is sent is exactly the profile at this revision
          const token = this.deps.token?.() ?? randomUUID();
          const profile = structuredClone(e.view);
          notePlayerHudSaveToken(profile, token);
          e.saving = true;
          sent.push({
            k,
            e,
            rev: e.rev,
            token,
            carried: structuredClone(e.unsaved),
            observedIds: e.observedHands ? [...e.observedHands.keys()] : undefined,
          });
          body.push({
            k,
            base_rev: e.rev,
            hands: profile.hands,
            wm_ms: Math.round(profile.wm),
            profile,
          });
        }
        if (!sent.length) return refusedKeys;
        try {
          const refused = await this.timed(PLAYER_HUD_DB_TIMEOUT_MS * 5, (s) =>
            this.db.upsert(body, s)
          );
          const refusedSet = new Set(Array.isArray(refused) ? refused : []);
          const now = this.deps.now();
          for (const x of sent) {
            x.e.saving = false;
            if (refusedSet.has(x.k)) {
              refusedKeys.push(x.k);
              continue;
            }
            for (const id of x.observedIds ?? []) x.e.observedHands?.delete(id);
            x.e.rev = x.rev + 1;
            x.e.readAt = now;
            notePlayerHudSaveToken(x.e.view, x.token);
            // a save built on the stored revision was written, so no earlier save of ours can have landed
            x.e.unknown.clear();
            if (x.e.observedHands) {
              if (!x.e.observedHands.size) x.e.unsaved = null;
              else if (x.e.unsaved) {
                x.e.unsaved.hands = x.e.observedHands.size;
                x.e.dirtyAt = now;
              }
              continue;
            }
            // a day that began while the save was in flight: what is unsaved is the new day, and none of it was sent
            if (
              x.e.unsaved &&
              (!this.spec.period || this.spec.period(x.e.unsaved) === this.spec.period(x.carried))
            ) {
              subtractPlayerHudCounters(x.e.unsaved, x.carried);
              if (playerHudCountersEmpty(x.e.unsaved)) x.e.unsaved = null;
              // hands that arrived while the save was in flight wait from now
              else x.e.dirtyAt = now;
            }
          }
          this.counters.saves += 1;
        } catch {
          // not known to be written: everything stays unsaved, and the token says later whether it landed
          for (const x of sent) {
            x.e.saving = false;
            x.e.unknown.set(x.token, x.carried);
            while (x.e.unknown.size > 4) x.e.unknown.delete(x.e.unknown.keys().next().value!);
          }
          this.counters.saveFailed += 1;
          clean = false;
        }
      }
      return refusedKeys;
    };
    /** PLAYER_HUD_PERSIST_PARALLEL calls of PLAYER_HUD_PERSIST_BATCH rows at a time; each key is in one call. */
    const write = async (keys: string[]): Promise<string[]> => {
      const batches: string[][] = [];
      for (let i = 0; i < keys.length; i += PLAYER_HUD_PERSIST_BATCH)
        batches.push(keys.slice(i, i + PLAYER_HUD_PERSIST_BATCH));
      const refusedKeys: string[] = [];
      for (let i = 0; i < batches.length; i += PLAYER_HUD_PERSIST_PARALLEL) {
        const done = await Promise.all(
          batches.slice(i, i + PLAYER_HUD_PERSIST_PARALLEL).map((b) => writeBatch(b))
        );
        for (const r of done) refusedKeys.push(...r);
      }
      return refusedKeys;
    };
    let refused = await write(dirty());
    for (let round = 0; refused.length && round < PLAYER_HUD_PERSIST_MERGE_ROUNDS; round++) {
      this.counters.refused += refused.length;
      for (let i = 0; i < refused.length; i += PLAYER_HUD_READ_BATCH)
        await this.reloadMerge(refused.slice(i, i + PLAYER_HUD_READ_BATCH), true);
      refused = await write(dirty(refused));
    }
    if (refused.length) clean = false;
    this.evictClean();
    return clean;
  }

  /**
   * Ask the database to delete stored rows past the retention, at most once every PLAYER_HUD_VERSUS_PRUNE_MS.
   * Does nothing for a table with no retention or no `prune`. Never throws.
   */
  async prune(): Promise<void> {
    const retainMs = this.spec.retainMs;
    const now = this.deps.now();
    if (retainMs === undefined || !this.db.prune || now < this.disabledUntil) return;
    if (this.prunedAt !== 0 && now - this.prunedAt < PLAYER_HUD_VERSUS_PRUNE_MS) return;
    this.prunedAt = now;
    try {
      const gone = await this.timed(PLAYER_HUD_DB_TIMEOUT_MS * 5, (s) =>
        this.db.prune!(now - retainMs, PLAYER_HUD_VERSUS_PRUNE_LIMIT, s)
      );
      if (Number.isFinite(gone) && gone > 0) this.counters.pruned += Math.floor(gone);
    } catch {
      /* asked again after the pause */
    }
    // what memory holds of a forgotten pair goes too, unless it has hands this process has not saved
    for (const [k, e] of this.cache)
      if (
        e.state === 'ready' &&
        e.unsaved === null &&
        !e.saving &&
        e.view.hands > 0 &&
        now - e.view.wm > retainMs
      )
        this.cache.delete(k);
  }

  /**
   * A new key was inserted: when the cache is past its ceiling, let go of clean entries among the
   * PLAYER_HUD_EVICT_SCAN oldest. An entry with unsaved hands, or one being saved, is never deleted.
   */
  private evictSome(inserted: string): void {
    if (this.cache.size <= this.spec.max) return;
    let looked = 0;
    for (const [k, e] of this.cache) {
      if (this.cache.size <= this.spec.max || looked >= PLAYER_HUD_EVICT_SCAN) break;
      looked += 1;
      // never the key that was just put in: its caller is about to count into it
      if (k === inserted || e.unsaved !== null || e.saving) continue;
      this.cache.delete(k);
    }
  }

  /** A save has ended: one pass lets go of every clean entry beyond the ceiling, oldest first. */
  evictClean(): void {
    if (this.cache.size <= this.spec.max) return;
    for (const [k, e] of this.cache) {
      if (this.cache.size <= this.spec.max) break;
      if (e.unsaved !== null || e.saving) continue;
      this.cache.delete(k);
    }
  }

  /**
   * The closing save (recording stops, or the engine stops): a profile still being read when its hands arrived
   * cannot be saved until its stored row is known, so those reads are finished first. Never throws.
   */
  async settleLoads(): Promise<void> {
    const cold: string[] = [];
    for (const [k, e] of this.cache) if (e.unsaved !== null && e.state !== 'ready') cold.push(k);
    if (cold.length) await this.loadNow(cold);
  }

  /** Past the ceiling by PLAYER_HUD_EARLY_SAVE_FACTOR: a save now would let clean entries go. */
  wantsEarlySave(): boolean {
    return this.cache.size > Math.ceil(this.spec.max * PLAYER_HUD_EARLY_SAVE_FACTOR);
  }

  /** The database functions are known to be missing (for the pause after a read said so). */
  isDisabled(): boolean {
    return this.deps.now() < this.disabledUntil;
  }

  ready(k: string): P | null {
    const e = this.cache.get(k);
    return e?.state === 'ready' ? e.view : null;
  }
  unsavedCount(): number {
    let n = 0;
    for (const e of this.cache.values()) if (e.unsaved !== null) n += 1;
    return n;
  }
}

/**
 * THE SYNC POINT AND THE CATCH-UP (lane ENGINE-FIX, review M3).
 *
 * WHAT WAS LOST BEFORE. Format hands counted in memory and not saved when a process ended (the exit deadline cut the
 * save short, or the process died) were gone for good: nothing read them back.
 *
 * THE SYNC POINT is one stored row of the format table (PLAYER_HUD_SYNC_KEY) holding:
 *   wm    every hand accepted at or before this time is in the stored profiles;
 *   open  true while a process is recording; false when a process closed it on purpose;
 *   why   'save' (a clean timed save), 'exit' (a graceful stop whose save was complete), 'off' (recording was
 *         switched off, so nothing after wm was ever meant to be counted);
 *   at    when it was written.
 * It is written ONLY after a save in which nothing stayed unsaved, by a process that has itself accepted a hand since
 * it armed (a standby that accepts no hands never writes it and never catches up), and only once that process's own
 * catch-up has finished. So it never claims a hand that is only in memory. It costs one small row per 30-minute
 * save, never a write per hand.
 *
 * THE CATCH-UP runs once per arming, at the first hand this process accepts:
 *   - no sync point stored: nothing was ever recorded; nothing to do;
 *   - closed with why 'off': recording was off by decision; nothing was cut off; nothing to do;
 *   - closed with why 'exit' or 'save': the hands from wm (less a margin) to this arming are read back;
 *   - OPEN: another process may still be saving (a predecessor in its graceful stop). It is read again after a
 *     doubling pause; once closed it is caught up; if it stays open and unwritten for PLAYER_HUD_SYNC_STALE_MS its
 *     writer is gone (a crash, or a stop cut short) and it is caught up from its wm;
 *   - a sync point older than PLAYER_HUD_CATCHUP_MAX_MS is not read back (counted, not hidden).
 * The hands come from the platform's own record through the injected `handsPage` (the lifetime store's reader), a
 * page at a time with a pause between pages, and each is counted by the same code as a live hand. A hand already in
 * a stored profile is refused three ways: its id is in the profile's ring, its id was in the stored row when this
 * process first read it, or it is older than the stored row's watermark by more than the skew. A failed attempt is
 * made again at the next timed save, PLAYER_HUD_CATCHUP_ATTEMPTS times in all; then it is given up and counted.
 * Until the catch-up has finished this process writes no sync point, so a gap is never papered over.
 *
 * WHAT IT DOES NOT COVER. Versus pairs: which viewers held HUD access at the time of a past hand is not in the hand
 * record, so the versus counts of the cut-off hands stay uncounted. And a gap older than the cap.
 */
type CatchUpOutcome = 'done' | 'wait' | 'retry';
interface SyncPoint {
  rev: number;
  wm: number;
  open: boolean;
  why: string;
  at: number;
}
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

interface ObservedDeal {
  dealt: ReadonlySet<string>;
  viewers: ReadonlySet<string>;
}

// A Lightning hand UUID identifies the same deal across its viewer-specific rooms and its host.
// A regular game uses the exact table/hand number frozen by ServerTableEngineSettlement.
function observedDealKey(tableId: unknown, hand: unknown): string | null {
  if (typeof hand === 'string')
    return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(hand)
      ? 'lightning|' + hand.toLowerCase()
      : null;
  return typeof tableId === 'string' &&
    USER_ID.test(tableId) &&
    typeof hand === 'number' &&
    Number.isSafeInteger(hand) &&
    hand > 0
    ? tableId.toLowerCase() + '|' + hand
    : null;
}

export class PlayerHudFormatStore {
  private readonly formats: CounterTable<PlayerHudFormatProfile>;
  private readonly pairs: CounterTable<PlayerHudVersusProfile>;
  private readonly observed: CounterTable<ObservedProfile> | null;
  /** by position and today (wave 3): null when the deps carry no table for them */
  private readonly positions: CounterTable<PlayerHudPositionProfile> | null;
  private readonly todays: CounterTable<PlayerHudTodayProfile> | null;
  private armedState = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stepsTimer: ReturnType<typeof setInterval> | null = null;
  private persistRun: Promise<void> | null = null;
  private stepsRun: Promise<boolean> | null = null;
  private observationTimer: ReturnType<typeof setTimeout> | null = null;
  private observationSave: Promise<void> | null = null;
  private stopping = false;
  /** viewer -> the time until which he is known to hold HUD access (noteEntitledViewer) */
  private readonly viewers = new Map<string, number>();
  private readonly handAdmissions = new Map<string, Map<string, boolean> | null>();
  private entitled: ((viewerId: string) => boolean) | null = null;
  /** tournament id -> its group, once known */
  private readonly groups = new Map<string, PlayerHudTournamentGroup>();
  /** tournament id -> hands waiting for its group */
  private readonly pending = new Map<
    string,
    { rec: PlayerHudHandRecord; hand?: readonly HudHandDelta[]; observation?: ObservedDeal }[]
  >();
  private pendingCount = 0;
  /** tournament id -> when its format was last asked for and how many reads have failed in a row */
  private readonly resolving = new Map<string, { at: number; failed: number }>();
  private counters = {
    hands: 0,
    refusedRows: 0,
    pendingDropped: 0,
    groupFailed: 0,
    errors: 0,
    sharedParses: 0,
    ownParses: 0,
    earlySaves: 0,
    alertsRaised: 0,
    syncWrites: 0,
    catchUpRuns: 0,
    catchUpHands: 0,
    catchUpApplied: 0,
    catchUpSkippedOld: 0,
    catchUpAbandoned: 0,
    catchUpTruncated: 0,
    /** hands of a format-only family (PlayerHudGames.ts) parsed and counted */
    formatOnlyHands: 0,
    /** hands of a format-only family refused, by reason: never counted wrong (PlayerHudGames.ts) */
    gameRefusedUnknownVariant: 0,
    gameRefusedBombPot: 0,
    gameRefusedMultiBoard: 0,
    gameRefusedUnknownAction: 0,
    gameRefusedBadRow: 0,
  };
  private readonly alsoSaved: (() => Promise<unknown>)[] = [];
  private handListener: ((handId: string, dealtUserIds: readonly string[]) => void) | null = null;
  /** failing saves in a row, and whether the alert is raised */
  private failingSaves = 0;
  private alerting = false;
  /** this arming: when it began, the live hands accepted since, and where the catch-up stands */
  private armedAt = 0;
  private liveHands = 0;
  private catchUp: 'idle' | 'pending' | 'done' = 'idle';
  private catchUpRunning: Promise<void> | null = null;
  private catchUpAttempts = 0;
  private catchUpNotBefore = 0;
  private catchUpRechecks = 0;
  /** the stored sync point's revision as this process last saw or wrote it (0: no row) */
  private syncRev = 0;

  constructor(private readonly deps: PlayerHudFormatStoreDeps) {
    this.formats = new CounterTable(
      {
        valid: validPlayerHudFormatProfile,
        keyOf: (p) => formatKey(p.family, p.format, p.user),
        max: deps.cacheMax?.format ?? PLAYER_HUD_FORMAT_CACHE_MAX,
      },
      deps.format,
      deps
    );
    this.pairs = new CounterTable(
      {
        valid: validPlayerHudVersusProfile,
        keyOf: (p) => versusKey(p.family, p.viewer, p.opponent),
        max: deps.cacheMax?.versus ?? PLAYER_HUD_VERSUS_CACHE_MAX,
        retainMs: PLAYER_HUD_VERSUS_RETENTION_MS,
      },
      deps.versus,
      deps
    );
    this.observed = deps.observed
      ? new CounterTable<ObservedProfile>(
          {
            valid: validObservedProfile,
            keyOf: observedKey,
            max: deps.cacheMax?.versus ?? PLAYER_HUD_VERSUS_CACHE_MAX,
            retainMs: PLAYER_HUD_VERSUS_RETENTION_MS,
            replayHand: applyObservedCounts,
          },
          deps.observed,
          deps
        )
      : null;
    const extra = deps.extra;
    this.positions = extra
      ? new CounterTable(
          {
            valid: validPlayerHudPositionProfile,
            keyOf: (p) => playerHudPositionKey(p.family, p.user),
            max: deps.cacheMax?.extra ?? PLAYER_HUD_EXTRA_CACHE_MAX,
            optional: true,
          },
          extra,
          deps
        )
      : null;
    this.todays = extra
      ? new CounterTable(
          {
            valid: validPlayerHudTodayProfile,
            keyOf: (p) => playerHudTodayKey(p.family, p.user),
            max: deps.cacheMax?.extra ?? PLAYER_HUD_EXTRA_CACHE_MAX,
            period: (p) => p.day,
            optional: true,
          },
          extra,
          deps
        )
      : null;
  }

  /** The by-position and today tables that are kept and not paused for a missing schema. */
  private extras(): CounterTable<
    PlayerHudPositionProfile | PlayerHudTodayProfile | ObservedProfile
  >[] {
    const out: CounterTable<PlayerHudPositionProfile | PlayerHudTodayProfile | ObservedProfile>[] =
      [];
    for (const t of [this.positions, this.todays, this.observed])
      if (t)
        out.push(
          t as CounterTable<PlayerHudPositionProfile | PlayerHudTodayProfile | ObservedProfile>
        );
    return out;
  }

  armed(): boolean {
    return this.armedState;
  }

  /**
   * Register a save step that runs FIRST on every save: the 30-minute timer, the short usage timer, the save when
   * recording stops and the graceful stop. Registering the same function twice keeps one. A step that rejects or
   * answers false is a failed save (counted, and it never stops the others).
   */
  alsoPersist(step: () => Promise<unknown>): void {
    if (typeof step === 'function' && !this.alsoSaved.includes(step)) this.alsoSaved.push(step);
  }

  /**
   * Told every accepted hand, once, with the players dealt in (PlayerHudEntitlement.onAcceptedHand: the trial and
   * usage metering). Called synchronously from the recorder; whatever it throws is swallowed.
   */
  setHandListener(
    listener: ((handId: string, dealtUserIds: readonly string[]) => void) | null
  ): void {
    this.handListener = typeof listener === 'function' ? listener : null;
  }

  /**
   * The recording state. ON starts the save timers; from then on accepted hands are counted. OFF saves what
   * changed once, closes the sync point, stops the timers and drops everything held.
   */
  setArmed(on: boolean): void {
    const next = on === true;
    if (next === this.armedState) return;
    this.armedState = next;
    if (next) this.stopping = false;
    if (next) {
      this.armedAt = this.deps.now();
      this.liveHands = 0;
      this.catchUp = 'idle';
      this.catchUpAttempts = 0;
      this.catchUpNotBefore = 0;
      this.catchUpRechecks = 0;
      this.syncRev = 0;
      this.formats.gapCeiling = this.armedAt;
      // the stored rows' hand ids are kept only while a catch-up can still need them
      this.formats.keepGapIds = typeof this.deps.handsPage === 'function';
      for (const t of this.extras()) {
        t.gapCeiling = this.armedAt;
        t.keepGapIds = this.formats.keepGapIds;
      }
      if (!this.timer) {
        this.timer = setInterval(
          bindToProcessRoot(() => void this.persist()),
          PLAYER_HUD_PERSIST_MS
        );
        (this.timer as { unref?: () => void }).unref?.();
      }
      if (!this.stepsTimer) {
        this.stepsTimer = setInterval(
          bindToProcessRoot(() => void this.runSteps()),
          PLAYER_HUD_USAGE_FLUSH_MS
        );
        (this.stepsTimer as { unref?: () => void }).unref?.();
      }
      return;
    }
    this.stopTimers();
    void this.persist(true, 'off').finally(() => {
      if (this.armedState) return;
      this.formats.cache.clear();
      this.pairs.cache.clear();
      for (const t of this.extras()) t.cache.clear();
      this.pending.clear();
      this.pendingCount = 0;
      this.viewers.clear();
      this.handAdmissions.clear();
      this.resolving.clear();
    });
  }

  private scheduleObservationSave(delay = PLAYER_HUD_OBSERVATION_FLUSH_MS): void {
    const table = this.observed;
    if (
      !table ||
      !this.armedState ||
      this.stopping ||
      this.observationTimer ||
      this.observationSave
    )
      return;
    this.observationTimer = setTimeout(
      bindToProcessRoot(() => {
        this.observationTimer = null;
        const regular = this.persistRun;
        const run = (async () => {
          if (regular) await regular;
          if (!this.armedState || this.stopping || table.isDisabled()) return;
          await table.settleLoads();
          await table.persist();
        })()
          .catch(() => {
            this.counters.errors++;
          })
          .finally(() => {
            this.observationSave = null;
            if (table.unsavedCount()) this.scheduleObservationSave(PLAYER_HUD_RETRY_MS);
          });
        this.observationSave = run;
      }),
      delay
    );
    this.observationTimer.unref?.();
  }

  private stopTimers(): void {
    this.stopping = true;
    if (this.observationTimer) clearTimeout(this.observationTimer);
    this.observationTimer = null;
    if (this.timer) clearInterval(this.timer);
    if (this.stepsTimer) clearInterval(this.stepsTimer);
    this.timer = null;
    this.stepsTimer = null;
  }

  /**
   * The server decided this viewer holds HUD access (VIP or trial) just now. He stays an entitled viewer for
   * `ttlMs` unless noted again; the packet route notes him every time it serves him, so a viewer who leaves or
   * loses access stops being recorded on his own. Bounded. Never throws.
   */
  noteEntitledViewer(viewerId: string, ttlMs: number = PLAYER_HUD_VIEWER_TTL_MS): void {
    if (!this.armedState || typeof viewerId !== 'string' || !USER_ID.test(viewerId)) return;
    this.viewers.delete(viewerId);
    this.viewers.set(viewerId, this.deps.now() + Math.max(0, ttlMs));
    while (this.viewers.size > PLAYER_HUD_VIEWERS_MAX)
      this.viewers.delete(this.viewers.keys().next().value!);
  }

  /** A server-approved opponent read applies only to its specific current deal. A settled deal cannot acquire viewers. */
  admitObservedHand(viewer: string, tableId: string, hand: number | string, allowed = true): void {
    if (!this.armedState || !this.observed || !USER_ID.test(viewer)) return;
    const key = observedDealKey(tableId, hand);
    if (!key) return;
    const viewers = this.handAdmissions.get(key);
    if (viewers === null || viewers?.get(viewer) === false) return;
    if (viewers) viewers.set(viewer, allowed);
    else this.setHandAdmissions(key, new Map([[viewer, allowed]]));
  }

  private setHandAdmissions(key: string, viewers: Map<string, boolean> | null): void {
    this.handAdmissions.set(key, viewers);
    while (this.handAdmissions.size > PLAYER_HUD_VIEWERS_MAX)
      this.handAdmissions.delete(this.handAdmissions.keys().next().value!);
  }

  private acceptedObservation(
    row: unknown,
    dealt?: ReadonlySet<string>,
    lightningHandId?: string
  ): ObservedDeal | undefined {
    if (!this.observed || !dealt?.size) return;
    const hand = row as { table_id?: unknown; hand_number?: unknown } | null;
    const key = observedDealKey(hand?.table_id, lightningHandId ?? hand?.hand_number);
    if (!key) return;
    const admitted = this.handAdmissions.get(key);
    this.setHandAdmissions(key, null);
    if (!admitted?.size) return;
    const viewers = new Set(Array.from(dealt).filter((u) => admitted.get(u) === true));
    if (viewers.size) return { dealt, viewers };
  }

  /** Replace the noted-viewer rule with a predicate (an entitlement cache with a sync read); null restores it. */
  setEntitled(predicate: ((viewerId: string) => boolean) | null): void {
    this.entitled = predicate;
  }

  private viewerEntitled(viewerId: string): boolean {
    try {
      if (this.entitled) return this.entitled(viewerId) === true;
      const until = this.viewers.get(viewerId);
      if (until === undefined) return false;
      if (this.deps.now() < until) return true;
      this.viewers.delete(viewerId);
      return false;
    } catch {
      return false;
    }
  }

  /**
   * The accepted hand (the hand_history row as written). Counts it into the format profile of everyone dealt in and
   * into the versus profile of every (entitled viewer, opponent) pair, and tells the hand listener. `parsed` is the
   * lifetime store's public record and deltas of the same hand when it built them (no second parse). Never throws.
   * Returns the profiles changed.
   */
  onAcceptedHand(
    row: unknown,
    parsed?: { rec: HudHandRecord; deltas: readonly HudHandDelta[] } | null,
    dealt?: ReadonlySet<string>,
    lightningHandId?: string
  ): number {
    if (!this.armedState) return 0;
    try {
      let rec: PlayerHudHandRecord;
      let hand: readonly HudHandDelta[] | undefined;
      if (parsed) {
        rec = parsed.rec;
        hand = parsed.deltas;
        this.counters.sharedParses += 1;
      } else {
        const own = handRecordFromRow(row);
        if (own === 'not_plo45') {
          // not a lifetime family: a format-only family is counted from its own preflop record, or refused by name
          const game = playerHudFormatOnlyRecordFromRow(row);
          if (typeof game === 'string') {
            // every refused row is a refused row; the game refusal says which rule refused it
            this.counters.refusedRows += 1;
            this.noteGameRefusal(game);
            return 0;
          }
          rec = game;
          this.counters.formatOnlyHands += 1;
        } else if (typeof own === 'string') {
          this.counters.refusedRows += 1;
          return 0;
        } else rec = own;
        this.counters.ownParses += 1;
      }
      this.liveHands += 1;
      if (this.handListener)
        try {
          this.handListener(
            rec.id,
            rec.seats.map((s) => s.userId)
          );
        } catch {
          this.counters.errors += 1;
        }
      // the first hand this process accepts is its proof that it is the one dealing: the catch-up starts here
      if (this.catchUp !== 'done') this.startCatchUp();
      const observation = this.acceptedObservation(row, dealt, lightningHandId);
      if (!rec.tournament) return this.record(rec, 'cash', hand, observation);
      const raw = (row as { tournament_id?: unknown } | null)?.tournament_id;
      const tournamentId = typeof raw === 'string' ? raw : '';
      if (!tournamentId) return 0;
      const group = this.knownGroup(tournamentId);
      if (group) return this.record(rec, group, hand, observation);
      this.hold(tournamentId, rec, hand, observation);
      return 0;
    } catch {
      this.counters.errors += 1;
      return 0;
    }
  }

  private noteGameRefusal(reason: PlayerHudGameRefusal): void {
    const key = (
      {
        unknown_variant: 'gameRefusedUnknownVariant',
        bomb_pot: 'gameRefusedBombPot',
        multi_board: 'gameRefusedMultiBoard',
        unknown_action: 'gameRefusedUnknownAction',
        bad_row: 'gameRefusedBadRow',
      } as const
    )[reason];
    this.counters[key] += 1;
  }

  /** The tournament's group without IO: remembered, or from the engine's own tournament row. */
  private knownGroup(tournamentId: string): PlayerHudTournamentGroup | null {
    let group = this.groups.get(tournamentId) ?? null;
    if (!group) {
      group = this.deps.peekTournamentGroup?.(tournamentId) ?? null;
      if (group === 'spin' || group === 'tournament') this.rememberGroup(tournamentId, group);
      else group = null;
    }
    return group;
  }

  private rememberGroup(tournamentId: string, group: PlayerHudTournamentGroup): void {
    this.groups.delete(tournamentId);
    this.groups.set(tournamentId, group);
    while (this.groups.size > PLAYER_HUD_TOURNAMENT_CACHE_MAX)
      this.groups.delete(this.groups.keys().next().value!);
  }

  /** A hand of a tournament whose format is not known yet waits (bounded) while the format is read. */
  private hold(
    tournamentId: string,
    rec: PlayerHudHandRecord,
    hand?: readonly HudHandDelta[],
    observation?: ObservedDeal
  ): void {
    const list = this.pending.get(tournamentId) ?? [];
    if (list.length >= PLAYER_HUD_PENDING_PER_TOURNAMENT) this.counters.pendingDropped += 1;
    else {
      list.push({ rec, hand, observation });
      this.pending.set(tournamentId, list);
      this.pendingCount += 1;
    }
    while (this.pendingCount > PLAYER_HUD_PENDING_MAX) {
      const oldest = this.pending.keys().next().value!;
      const gone = this.pending.get(oldest)?.length ?? 0;
      this.pending.delete(oldest);
      this.pendingCount -= gone;
      this.counters.pendingDropped += gone;
    }
    if (!this.deps.tournamentGroup) return;
    // one read at a time per tournament; after a failed read the pause doubles (15 s to ten minutes)
    const now = this.deps.now();
    const last = this.resolving.get(tournamentId);
    if (last) {
      if (last.failed === 0) return; // a read is in flight
      const pause = Math.min(
        PLAYER_HUD_GROUP_RETRY_MAX_MS,
        PLAYER_HUD_RETRY_MS * 2 ** Math.min(16, last.failed - 1)
      );
      if (now - last.at < pause) return;
    }
    const failed = last?.failed ?? 0;
    this.resolving.delete(tournamentId);
    this.resolving.set(tournamentId, { at: now, failed: 0 });
    while (this.resolving.size > PLAYER_HUD_TOURNAMENT_CACHE_MAX)
      this.resolving.delete(this.resolving.keys().next().value!);
    void this.resolve(tournamentId, failed);
  }

  /** Read one tournament's group from the database (timed). Null when it cannot be told; rejects never. */
  private async readGroup(tournamentId: string): Promise<PlayerHudTournamentGroup | null> {
    if (!this.deps.tournamentGroup) return null;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), PLAYER_HUD_DB_TIMEOUT_MS);
    (t as { unref?: () => void }).unref?.();
    try {
      const group = (await this.deps.tournamentGroup(tournamentId, ac.signal)) ?? null;
      return group === 'spin' || group === 'tournament' ? group : null;
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  }

  private async resolve(tournamentId: string, failedBefore: number): Promise<void> {
    const group = await this.readGroup(tournamentId);
    if (!group) {
      // not known: the hands stay queued (bounded); the next hand of this tournament asks again after the pause
      this.counters.groupFailed += 1;
      this.resolving.set(tournamentId, { at: this.deps.now(), failed: failedBefore + 1 });
      return;
    }
    this.rememberGroup(tournamentId, group);
    this.resolving.delete(tournamentId);
    const list = this.pending.get(tournamentId) ?? [];
    this.pending.delete(tournamentId);
    this.pendingCount -= list.length;
    if (!this.armedState) return;
    for (const held of list) {
      try {
        this.record(held.rec, group, held.hand, held.observation);
      } catch {
        this.counters.errors += 1;
      }
    }
  }

  private record(
    rec: PlayerHudHandRecord,
    group: PlayerHudFormatGroup,
    hand?: readonly HudHandDelta[],
    observation?: ObservedDeal
  ): number {
    const lifetime = isHudFamily(rec.family);
    const deltas =
      hand ?? (lifetime ? extractHandDeltas(rec as HudHandRecord) : playerHudPreflopDeltas(rec));
    const counts = extractPlayerHudFormatCounts(rec, group, deltas);
    const splits =
      this.positions || this.todays || observation
        ? extractPlayerHudPositionTodayCounts(rec, deltas)
        : undefined;
    let changed = 0;
    for (const user of counts.keys()) {
      if (!USER_ID.test(user)) continue;
      const e = this.formats.ensure(formatKey(rec.family, group, user), () =>
        emptyPlayerHudFormatProfile(user, rec.family, group)
      );
      if (this.formats.count(e, (p) => applyPlayerHudFormatHand(p, rec, group, counts) === null))
        changed += 1;
    }
    // Versus You is kept for the lifetime families only: its definitions read postflop streets and the showdown,
    // which a format-only family (limit, hi-lo, six cards) is not counted on (PlayerHudGames.ts)
    const versusRec = lifetime ? (rec as HudHandRecord) : null;
    const legacyViewers = new Set(
      rec.seats.map((s) => s.userId).filter((u) => this.viewerEntitled(u))
    );
    const direct = versusRec
      ? extractPlayerHudVersusCounts(
          versusRec,
          (u) => legacyViewers.has(u) || observation?.viewers.has(u) === true
        )
      : [];
    if (versusRec)
      for (const pair of direct) {
        if (!legacyViewers.has(pair.viewer)) continue;
        if (!USER_ID.test(pair.viewer) || !USER_ID.test(pair.opponent)) continue;
        const e = this.pairs.ensure(versusKey(versusRec.family, pair.viewer, pair.opponent), () =>
          emptyPlayerHudVersusProfile(pair.viewer, pair.opponent, versusRec.family)
        );
        if (this.pairs.count(e, (p) => applyPlayerHudVersusHand(p, versusRec, pair) === null))
          changed += 1;
      }
    const observed = this.observed;
    if (observed && observation) {
      forEachObservedPair(
        rec,
        group,
        observation.dealt,
        (u) => observation.viewers.has(u),
        (id, counts) => {
          if (!USER_ID.test(id.opponent)) return;
          const entry = observed.ensure(observedKey(id), () => emptyObservedProfile(id));
          if (observed.countObserved(entry, rec.id, rec.at, counts)) {
            changed++;
            this.scheduleObservationSave();
          }
        },
        { deltas, counts, splits, direct }
      );
    }
    changed += this.recordExtras(rec, deltas, splits);
    this.counters.hands += 1;
    this.formats.flush();
    this.pairs.flush();
    for (const t of this.extras()) t.flush();
    if (
      this.formats.wantsEarlySave() ||
      this.pairs.wantsEarlySave() ||
      this.extras().some((t) => t.wantsEarlySave())
    ) {
      if (!this.persistRun) this.counters.earlySaves += 1;
      void this.persist();
    }
    return changed;
  }

  /**
   * By position and today (wave 3): one hand into each dealt player's two profiles. Same input for every seat; the
   * base statistics are the deltas the format profile just read (no second parse). Returns the profiles changed.
   */
  private recordExtras(
    rec: PlayerHudHandRecord,
    hand?: readonly HudHandDelta[],
    prepared?: ReturnType<typeof extractPlayerHudPositionTodayCounts>
  ): number {
    const positions = this.positions && !this.positions.isDisabled() ? this.positions : null;
    const todays = this.todays && !this.todays.isDisabled() ? this.todays : null;
    if (!positions && !todays) return 0;
    const counts = prepared ?? extractPlayerHudPositionTodayCounts(rec, hand);
    const day = playerHudChicagoDay(rec.at);
    let changed = 0;
    for (const user of counts.today.keys()) {
      if (!USER_ID.test(user)) continue;
      if (positions) {
        const e = positions.ensure(playerHudPositionKey(rec.family, user), () =>
          emptyPlayerHudPositionProfile(user, rec.family)
        );
        if (positions.count(e, (p) => applyPlayerHudPositionHand(p, rec, counts))) changed += 1;
      }
      if (todays) {
        const e = todays.ensure(playerHudTodayKey(rec.family, user), () =>
          emptyPlayerHudTodayProfile(user, rec.family, day)
        );
        if (todays.count(e, (p) => applyPlayerHudTodayHand(p, rec, day, counts))) changed += 1;
      }
    }
    return changed;
  }

  /**
   * A seat event or a packet about to be built: load the seated players' format profiles for this table's format,
   * and the versus profiles of each entitled viewer against the others. Fire and forget; never throws.
   */
  warm(
    userIds: readonly string[],
    family: PlayerHudFamily,
    format: PlayerHudFormat | PlayerHudFormatGroup,
    viewerIds: readonly string[] = []
  ): void {
    try {
      if (!this.armedState || !isPlayerHudFamily(family)) return;
      const group = isPlayerHudFormatGroup(format) ? format : playerHudFormatGroup(format);
      const users = [...new Set(userIds)].filter((u) => typeof u === 'string' && USER_ID.test(u));
      for (const user of users)
        this.formats.ensure(formatKey(family, group, user), () =>
          emptyPlayerHudFormatProfile(user, family, group)
        );
      const day = playerHudChicagoDay(this.deps.now());
      for (const user of users) {
        if (this.positions && !this.positions.isDisabled())
          this.positions.ensure(playerHudPositionKey(family, user), () =>
            emptyPlayerHudPositionProfile(user, family)
          );
        if (this.todays && !this.todays.isDisabled())
          this.todays.ensure(playerHudTodayKey(family, user), () =>
            emptyPlayerHudTodayProfile(user, family, day)
          );
      }
      for (const t of this.extras()) t.flush();
      if (this.observed)
        for (const viewer of new Set(viewerIds)) {
          if (!users.includes(viewer) || !this.viewerEntitled(viewer)) continue;
          for (const opponent of users) {
            if (opponent === viewer) continue;
            const id = { viewer, opponent, family, format: group };
            this.observed.ensure(observedKey(id), () => emptyObservedProfile(id));
          }
        }
      this.observed?.flush();
      // no versus pair for a format-only family (see record)
      for (const viewer of isHudFamily(family) ? new Set(viewerIds) : new Set<string>()) {
        if (typeof viewer !== 'string' || !USER_ID.test(viewer) || !this.viewerEntitled(viewer))
          continue;
        for (const opponent of users)
          if (opponent !== viewer)
            this.pairs.ensure(versusKey(family as HudFamily, viewer, opponent), () =>
              emptyPlayerHudVersusProfile(viewer, opponent, family as HudFamily)
            );
      }
      this.formats.flush();
      this.pairs.flush();
    } catch {
      this.counters.errors += 1;
    }
  }

  /** The loaded format profile, or null while it is not loaded (or the store is not recording). */
  formatProfile(
    userId: string,
    family: PlayerHudFamily,
    format: PlayerHudFormat | PlayerHudFormatGroup
  ): PlayerHudFormatProfile | null {
    if (!this.armedState) return null;
    const group = isPlayerHudFormatGroup(format) ? format : playerHudFormatGroup(format);
    return this.formats.ready(formatKey(family, group, userId));
  }

  /**
   * One seat's counts in this format group, ready to be turned into PlayerHudStat rows: null while the profile is
   * not loaded. `size` (spins) reads the three-handed or the heads-up split.
   */
  formatSeatStats(
    userId: string,
    family: PlayerHudFamily,
    format: PlayerHudFormat | PlayerHudFormatGroup,
    size?: PlayerHudSpinSize
  ): PlayerHudCountRow[] | null {
    const p = this.formatProfile(userId, family, format);
    return p ? playerHudFormatCountRows(p, size) : null;
  }

  /** Hands in one seat's format profile (its confidence); null while it is not loaded. */
  formatHands(
    userId: string,
    family: PlayerHudFamily,
    format: PlayerHudFormat | PlayerHudFormatGroup
  ): number | null {
    const p = this.formatProfile(userId, family, format);
    return p ? Math.max(0, Math.round(p.hands)) : null;
  }

  /** One player's VPIP, PFR and 3-Bet counts by position group; null while not loaded (or not kept). */
  positionStats(userId: string, family: PlayerHudFamily): PlayerHudCountRow[] | null {
    if (!this.armedState || !this.positions) return null;
    const p = this.positions.ready(playerHudPositionKey(family, userId));
    return p ? playerHudPositionCountRows(p) : null;
  }

  /**
   * One player's counts of the current America/Chicago day; null while not loaded (or not kept). A profile of an
   * earlier day reads as no hand today.
   */
  todayStats(userId: string, family: PlayerHudFamily): PlayerHudTodayRows | null {
    if (!this.armedState || !this.todays) return null;
    const p = this.todays.ready(playerHudTodayKey(family, userId));
    return p ? playerHudTodayCountRows(p, playerHudChicagoDay(this.deps.now())) : null;
  }

  observedProfile(
    viewer: string,
    opponent: string,
    family: PlayerHudFamily,
    format: PlayerHudFormat
  ): ObservedProfile | null {
    if (!this.armedState || !this.observed) return null;
    return this.observed.ready(
      observedKey({ viewer, opponent, family, format: playerHudFormatGroup(format) })
    );
  }

  versusProfile(
    viewerId: string,
    opponentId: string,
    family: HudFamily
  ): PlayerHudVersusProfile | null {
    if (!this.armedState) return null;
    return this.pairs.ready(versusKey(family, viewerId, opponentId));
  }

  /** How the opponent has played against this viewer: null while the pair is not loaded. */
  versusStats(viewerId: string, opponentId: string, family: HudFamily): PlayerHudCountRow[] | null {
    const p = this.versusProfile(viewerId, opponentId, family);
    return p ? playerHudVersusCountRows(p) : null;
  }

  /**
   * Run the registered save steps (the usage and trial counts), one run at a time. True when every step saved
   * everything. Never throws.
   */
  runSteps(): Promise<boolean> {
    if (this.stepsRun) return this.stepsRun;
    const run = (async () => {
      let clean = true;
      for (const step of this.alsoSaved) {
        try {
          if ((await step()) === false) clean = false;
        } catch {
          this.counters.errors += 1;
          clean = false;
        }
      }
      return clean;
    })().finally(() => {
      if (this.stepsRun === run) this.stepsRun = null;
    });
    this.stepsRun = run;
    return run;
  }

  /** A save ended: count failing saves in a row and raise or resolve the alert. Never throws. */
  private noteSaveOutcome(failed: boolean, what: string): void {
    try {
      if (!failed) {
        this.failingSaves = 0;
        if (this.alerting) {
          this.alerting = false;
          this.deps.alert?.(false, 'the player HUD saves again');
        }
        return;
      }
      this.failingSaves += 1;
      if (this.failingSaves >= PLAYER_HUD_SAVE_ALERT_AFTER && !this.alerting) {
        this.alerting = true;
        this.counters.alertsRaised += 1;
        this.deps.alert?.(
          true,
          `the player HUD could not save ${what} ${this.failingSaves} times in a row: unsaved format, versus, ` +
            'usage or trial counts are held in engine memory and are lost if this process ends before a save works'
        );
      }
    } catch {
      /* an alarm never breaks the thing it watches */
    }
  }

  /** Both profile tables at once. True when nothing stayed unsaved and no tournament hand is still waiting. */
  private async saveProfiles(): Promise<{ clean: boolean; failed: boolean }> {
    const failures = () =>
      this.formats.counters.saveFailed +
      this.pairs.counters.saveFailed +
      this.extras().reduce((n, t) => n + t.counters.saveFailed, 0);
    const before = failures();
    const extras = this.extras();
    const [a, b, ...rest] = await Promise.all([
      this.formats.persist(),
      this.pairs.persist(),
      ...extras.map((t) => t.persist()),
    ]);
    // an optional table whose functions are not installed holds nothing and never makes a save unclean
    const extrasClean = rest.every((ok, i) => ok || extras[i].isDisabled());
    return { clean: a && b && extrasClean && this.pendingCount === 0, failed: failures() > before };
  }

  /**
   * Save: the registered steps first, then every changed profile of both tables, then the sync point when nothing
   * stayed unsaved, then the versus retention delete. One run at a time (a call while a save runs joins it). `close`
   * names why the sync point is being closed ('off', 'exit'); absent, it is written open. Never throws.
   */
  persist(force = false, close?: 'off' | 'exit'): Promise<void> {
    if (this.persistRun) return this.persistRun;
    if (!this.armedState && !force) return Promise.resolve();
    const pendingObservation = this.observationSave;
    const run = (async () => {
      if (pendingObservation) await pendingObservation;
      let failed = false;
      let what = 'its profiles';
      try {
        // the graceful stop has already run the steps, first; every other save runs them here, first
        if (close !== 'exit' && this.alsoSaved.length > 0 && !(await this.runSteps())) {
          failed = true;
          what = 'its usage and trial counts';
        }
        // a catch-up that failed is made again here, not on a timer of its own
        if (this.catchUp === 'pending' && !this.catchUpRunning && !close) this.startCatchUp();
        const startedAt = this.deps.now();
        // a closing save has no later save to leave anything to: profiles still loading are read first
        if (close)
          await Promise.all([
            this.formats.settleLoads(),
            this.pairs.settleLoads(),
            ...this.extras().map((t) => t.settleLoads()),
          ]);
        const saved = await this.saveProfiles();
        if (saved.failed) {
          failed = true;
          what = 'its profiles';
        }
        if (saved.clean) await this.writeSync(startedAt, close);
        if (!close) await Promise.all([this.pairs.prune(), this.observed?.prune()]);
      } catch {
        this.counters.errors += 1;
        failed = true;
      }
      this.noteSaveOutcome(failed, what);
    })().finally(() => {
      if (this.persistRun === run) this.persistRun = null;
    });
    this.persistRun = run;
    return run;
  }

  /**
   * The engine's graceful stop: stop the timers, save the usage and trial counts FIRST, then the profiles (a save
   * already running is awaited), and close the sync point if everything was saved.
   */
  async flushForExit(): Promise<void> {
    this.stopTimers();
    if (!this.armedState) return;
    const stepsSaved = await this.runSteps();
    if (this.persistRun) await this.persistRun;
    await this.persist(true, 'exit');
    if (!stepsSaved) this.noteSaveOutcome(true, 'its usage and trial counts');
  }

  // -------------------------------------------------------------------------------------------------------------
  // The sync point
  // -------------------------------------------------------------------------------------------------------------

  private timed<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    (t as { unref?: () => void }).unref?.();
    return run(ac.signal).finally(() => clearTimeout(t));
  }

  /** The stored sync point, or null when there is none. Rejects when it could not be read. */
  private async readSync(): Promise<SyncPoint | null> {
    const rows = await this.timed(PLAYER_HUD_DB_TIMEOUT_MS, (s) =>
      this.deps.format.read([PLAYER_HUD_SYNC_KEY], s)
    );
    const row = (Array.isArray(rows) ? rows : []).find((r) => r && r.k === PLAYER_HUD_SYNC_KEY);
    if (!row) return null;
    const p = (row.profile ?? {}) as { wm?: unknown; open?: unknown; why?: unknown; at?: unknown };
    const rev = Number(row.rev);
    return {
      rev: Number.isSafeInteger(rev) && rev > 0 ? rev : 0,
      wm: typeof p.wm === 'number' && Number.isFinite(p.wm) ? p.wm : -1,
      open: p.open === true,
      why: typeof p.why === 'string' ? p.why : '',
      at: typeof p.at === 'number' && Number.isFinite(p.at) ? p.at : -1,
    };
  }

  /**
   * Write the sync point after a save in which nothing stayed unsaved (see the rules above the class). A refused
   * write (another process moved the row) re-reads the revision and is made again by the next save. Never throws.
   */
  private async writeSync(wm: number, close?: 'off' | 'exit'): Promise<void> {
    try {
      // no catch-up source, no sync point: a store that cannot read hands back keeps no claim about them
      if (!this.deps.handsPage) return;
      if (this.liveHands === 0 || this.catchUp !== 'done') return;
      const now = this.deps.now();
      const row: PlayerHudSaveRow = {
        k: PLAYER_HUD_SYNC_KEY,
        base_rev: this.syncRev,
        hands: 0,
        wm_ms: Math.round(wm),
        profile: {
          v: PLAYER_HUD_COUNTER_VERSION,
          user: PLAYER_HUD_SYNC_USER,
          family: 'nlh',
          format: 'cash',
          hands: 0,
          wm: Math.round(wm),
          ids: [],
          c: {},
          open: !close,
          why: close ?? 'save',
          at: now,
        },
      };
      const refused = await this.timed(PLAYER_HUD_DB_TIMEOUT_MS, (s) =>
        this.deps.format.upsert([row], s)
      );
      if (Array.isArray(refused) && refused.includes(PLAYER_HUD_SYNC_KEY)) {
        const stored = await this.readSync();
        this.syncRev = stored?.rev ?? 0;
        return;
      }
      this.syncRev += 1;
      this.counters.syncWrites += 1;
    } catch {
      this.counters.errors += 1;
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // The catch-up
  // -------------------------------------------------------------------------------------------------------------

  private pause(ms: number): Promise<void> {
    if (this.deps.sleep) return this.deps.sleep(ms);
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      (t as { unref?: () => void }).unref?.();
    });
  }

  /** Start (or resume) this arming's catch-up. One at a time; never throws. */
  private startCatchUp(): void {
    if (this.catchUp === 'done' || this.catchUpRunning || !this.armedState) return;
    if (!this.deps.handsPage) {
      this.catchUp = 'done';
      return;
    }
    if (this.deps.now() < this.catchUpNotBefore) return;
    this.catchUp = 'pending';
    const appliedBefore = this.counters.catchUpApplied;
    const run = this.catchUpOnce()
      .catch((): CatchUpOutcome => 'retry')
      .then((outcome) => {
        if (!this.armedState) return;
        if (outcome === 'done') {
          this.finishCatchUp(this.counters.catchUpApplied > appliedBefore);
          return;
        }
        if (outcome === 'wait') return;
        this.catchUpAttempts += 1;
        if (this.catchUpAttempts >= PLAYER_HUD_CATCHUP_ATTEMPTS) {
          // given up, and said: the hands a restart cut off stay uncounted in the format profiles
          this.counters.catchUpAbandoned += 1;
          try {
            this.alerting = true;
            this.counters.alertsRaised += 1;
            this.deps.alert?.(
              true,
              `the player HUD could not read back the hands a restart cut off after ${this.catchUpAttempts} tries: ` +
                'they stay out of the format profiles'
            );
          } catch {
            /* an alarm never breaks the thing it watches */
          }
          this.finishCatchUp(true);
          return;
        }
        // made again by the next timed save
        this.catchUpNotBefore = this.deps.now() + PLAYER_HUD_RETRY_MS;
      })
      .finally(() => {
        if (this.catchUpRunning === run) this.catchUpRunning = null;
      });
    this.catchUpRunning = run;
  }

  /**
   * The catch-up is over (done, not needed, or given up), so the sync point may be written again. When hands were
   * read back they are saved now and the save writes it; when none were, every hand up to this arming is already
   * in the stored profiles and the sync point is written open at the arming time, with no profile save.
   */
  private finishCatchUp(saveNow: boolean): void {
    this.catchUp = 'done';
    this.formats.keepGapIds = false;
    for (const e of this.formats.cache.values()) e.gapIds = null;
    for (const t of this.extras()) {
      t.keepGapIds = false;
      for (const e of t.cache.values()) e.gapIds = null;
    }
    if (!this.armedState) return;
    if (saveNow) void this.persist();
    else void this.writeSync(this.armedAt);
  }

  private async groupForCatchUp(tournamentId: string): Promise<PlayerHudTournamentGroup> {
    const known = this.knownGroup(tournamentId);
    if (known) return known;
    const group = await this.readGroup(tournamentId);
    if (!group) throw new Error('player hud catch-up: tournament format not readable');
    this.rememberGroup(tournamentId, group);
    return group;
  }

  private async catchUpOnce(): Promise<CatchUpOutcome> {
    const armedAt = this.armedAt;
    const sync = await this.readSync();
    if (!sync) return 'done';
    this.syncRev = sync.rev;
    const now = this.deps.now();
    if (sync.open) {
      const staleAt = sync.at + PLAYER_HUD_SYNC_STALE_MS;
      if (now < staleAt) {
        // a writer may still be saving: read again after a doubling pause, no later than when it would be stale
        this.catchUpRechecks += 1;
        const pause = PLAYER_HUD_SYNC_RECHECK_MS * 2 ** Math.min(10, this.catchUpRechecks - 1);
        this.catchUpNotBefore = Math.min(staleAt, now + pause);
        return 'wait';
      }
    } else if (sync.why === 'off') return 'done';
    if (!(sync.wm > 0) || armedAt - sync.wm > PLAYER_HUD_CATCHUP_MAX_MS) {
      this.counters.catchUpSkippedOld += 1;
      return 'done';
    }
    this.counters.catchUpRuns += 1;
    let afterAt = new Date(sync.wm - PLAYER_HUD_CATCHUP_MARGIN_MS).toISOString();
    let afterId = ZERO_UUID;
    const untilIso = new Date(armedAt).toISOString();
    for (let page = 0; ; page++) {
      if (!this.armedState) return 'done';
      if (page >= PLAYER_HUD_CATCHUP_MAX_PAGES) {
        this.counters.catchUpTruncated += 1;
        return 'done';
      }
      if (page > 0) await this.pause(PLAYER_HUD_CATCHUP_PAUSE_MS);
      const rows = await this.timed(PLAYER_HUD_DB_TIMEOUT_MS * 5, (s) =>
        this.deps.handsPage!(afterAt, afterId, PLAYER_HUD_CATCHUP_PAGE_ROWS, s, untilIso)
      );
      if (!Array.isArray(rows) || rows.length === 0) return 'done';
      // the catch-up's source (fn_opponent_hud_hands_page) returns the lifetime families only: a format-only
      // family's hands cut off by a stop are not read back (docs/changelog/2026-12-03-smarter-hud-engine-games.md)
      const hands: { rec: HudHandRecord; group: PlayerHudFormatGroup }[] = [];
      const keys = new Set<string>();
      const extraKeys = { positions: new Set<string>(), todays: new Set<string>() };
      for (const row of rows) {
        const rec = handRecordFromRow(row);
        if (typeof rec === 'string') continue;
        let group: PlayerHudFormatGroup = 'cash';
        if (rec.tournament) {
          const raw = (row as { tournament_id?: unknown }).tournament_id;
          if (typeof raw !== 'string' || !raw) continue;
          group = await this.groupForCatchUp(raw);
        }
        hands.push({ rec, group });
        for (const seat of rec.seats) {
          if (!USER_ID.test(seat.userId)) continue;
          const k = formatKey(rec.family, group, seat.userId);
          keys.add(k);
          this.formats.ensure(k, () => emptyPlayerHudFormatProfile(seat.userId, rec.family, group));
          // by position and today: read back by the same rules; their loads never fail the catch-up
          if (this.positions && !this.positions.isDisabled()) {
            const pk = playerHudPositionKey(rec.family, seat.userId);
            extraKeys.positions.add(pk);
            this.positions.ensure(pk, () => emptyPlayerHudPositionProfile(seat.userId, rec.family));
          }
          if (this.todays && !this.todays.isDisabled()) {
            const tk = playerHudTodayKey(rec.family, seat.userId);
            extraKeys.todays.add(tk);
            const day = playerHudChicagoDay(rec.at);
            this.todays.ensure(tk, () => emptyPlayerHudTodayProfile(seat.userId, rec.family, day));
          }
        }
      }
      if (!(await this.formats.loadNow([...keys])))
        throw new Error('player hud catch-up: a profile could not be loaded');
      if (this.positions && extraKeys.positions.size)
        await this.positions.loadNow([...extraKeys.positions]);
      if (this.todays && extraKeys.todays.size) await this.todays.loadNow([...extraKeys.todays]);
      let n = 0;
      for (const { rec, group } of hands) {
        if (!this.armedState) return 'done';
        this.counters.catchUpHands += 1;
        const counts = extractPlayerHudFormatCounts(rec, group);
        const idKey = playerHudHandKey(rec.id);
        for (const user of counts.keys()) {
          const e = this.formats.cache.get(formatKey(rec.family, group, user));
          if (!e || e.state !== 'ready') continue;
          // already in the stored row: older than its watermark, or one of the ids it held when first read
          if (rec.at <= (e.gapWm ?? -1) - PLAYER_HUD_CATCHUP_SKEW_MS) continue;
          if (e.gapIds?.includes(idKey)) continue;
          if (
            this.formats.count(e, (p) => applyPlayerHudFormatHand(p, rec, group, counts) === null)
          )
            this.counters.catchUpApplied += 1;
        }
        this.catchUpExtras(rec, idKey);
        if (++n % PLAYER_HUD_CATCHUP_APPLY_SLICE === 0) await this.pause(0);
      }
      const last = rows[rows.length - 1];
      afterAt = last.created_at;
      afterId = last.id;
      if (rows.length < PLAYER_HUD_CATCHUP_PAGE_ROWS) return 'done';
    }
  }

  /** One caught-up hand into the by-position and today profiles, with the format profile's three refusals. */
  private catchUpExtras(rec: HudHandRecord, idKey: string): void {
    if (!this.positions && !this.todays) return;
    const counts = extractPlayerHudPositionTodayCounts(rec);
    const day = playerHudChicagoDay(rec.at);
    const fresh = (e: { gapWm: number | null; gapIds: string[] | null }) =>
      rec.at > (e.gapWm ?? -1) - PLAYER_HUD_CATCHUP_SKEW_MS && !e.gapIds?.includes(idKey);
    for (const user of counts.today.keys()) {
      const pe = this.positions?.cache.get(playerHudPositionKey(rec.family, user));
      if (pe && pe.state === 'ready' && fresh(pe))
        this.positions!.count(pe, (p) => applyPlayerHudPositionHand(p, rec, counts));
      const te = this.todays?.cache.get(playerHudTodayKey(rec.family, user));
      if (te && te.state === 'ready' && fresh(te))
        this.todays!.count(te, (p) => applyPlayerHudTodayHand(p, rec, day, counts));
    }
  }

  stats(): Record<string, number> {
    return {
      ...this.counters,
      formatProfiles: this.formats.cache.size,
      formatUnsaved: this.formats.unsavedCount(),
      formatLoads: this.formats.counters.loads,
      formatLoadFailed: this.formats.counters.loadFailed,
      formatSaves: this.formats.counters.saves,
      formatSaveFailed: this.formats.counters.saveFailed,
      formatRefused: this.formats.counters.refused,
      formatMerged: this.formats.counters.merged,
      formatDropped: this.formats.counters.dropped,
      versusProfiles: this.pairs.cache.size,
      versusUnsaved: this.pairs.unsavedCount(),
      observedUnsaved: this.observed?.unsavedCount() ?? 0,
      observedDropped: this.observed?.counters.dropped ?? 0,
      observedSaveFailed: this.observed?.counters.saveFailed ?? 0,
      versusLoads: this.pairs.counters.loads,
      versusLoadFailed: this.pairs.counters.loadFailed,
      versusSaves: this.pairs.counters.saves,
      versusSaveFailed: this.pairs.counters.saveFailed,
      versusRefused: this.pairs.counters.refused,
      versusMerged: this.pairs.counters.merged,
      versusDropped: this.pairs.counters.dropped,
      versusExpired: this.pairs.counters.expired,
      versusPruned: this.pairs.counters.pruned,
      positionProfiles: this.positions?.cache.size ?? 0,
      positionUnsaved: this.positions?.unsavedCount() ?? 0,
      positionSaves: this.positions?.counters.saves ?? 0,
      positionSaveFailed: this.positions?.counters.saveFailed ?? 0,
      todayProfiles: this.todays?.cache.size ?? 0,
      todayUnsaved: this.todays?.unsavedCount() ?? 0,
      todaySaves: this.todays?.counters.saves ?? 0,
      todaySaveFailed: this.todays?.counters.saveFailed ?? 0,
      pendingHands: this.pendingCount,
      failingSaves: this.failingSaves,
      catchUpDone: this.catchUp === 'done' ? 1 : 0,
    };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The process's one store, and the functions the engine calls
// ---------------------------------------------------------------------------------------------------------------

let shared: PlayerHudFormatStore | null = null;
let recorderArmed = false;
/** save steps and the hand listener registered before the store exists (or while it is not recording) */
const registeredSteps: (() => Promise<unknown>)[] = [];
let registeredListener: ((handId: string, dealtUserIds: readonly string[]) => void) | null = null;
/**
 * How the lifetime profile store is told the HUD is recording (its second arming reason). undefined: the
 * production call. A test that puts its own store in place gets a no-op unless it sets one.
 */
let lifetimeArm: ((on: boolean) => void) | undefined;

function adopt(store: PlayerHudFormatStore): PlayerHudFormatStore {
  try {
    for (const step of registeredSteps) store.alsoPersist(step);
    store.setHandListener(registeredListener);
  } catch {
    /* a store that cannot take them (a test stand-in) is used as it is */
  }
  return store;
}

/** The process's one store (lazy; the database deps come from the engine's database client). */
export function playerHudFormatStore(): PlayerHudFormatStore {
  if (!shared) shared = adopt(new PlayerHudFormatStore(supabasePlayerHudDeps()));
  return shared;
}
/** Test hook: put a store in place (null: none, and every registration is forgotten). */
export function setPlayerHudFormatStoreForTest(store: PlayerHudFormatStore | null): void {
  shared = store;
  recorderArmed = store?.armed() === true;
  if (store) {
    adopt(store);
    if (lifetimeArm === undefined) lifetimeArm = () => undefined;
  } else {
    registeredSteps.length = 0;
    registeredListener = null;
    lifetimeArm = undefined;
  }
}
/** Test hook: how the lifetime profile store is armed for the HUD (null: the production call). */
export function setPlayerHudLifetimeArmForTest(arm: ((on: boolean) => void) | null): void {
  lifetimeArm = arm ?? undefined;
}

/**
 * THE SWITCH. The HUD's rollout (PlayerHudRollout.ts playerHudRecording, default not recording) is the only
 * authority: the store is armed exactly while it reads true, and this follows it (on arms the store and holds the
 * lifetime profile store's second arming reason; off saves once, drops everything and withdraws the reason). Not
 * recording and never armed, this is one comparison: no store is created and nothing else runs. Never throws.
 */
function recorderOn(): boolean {
  let on = false;
  try {
    on = playerHudRecording() === true;
    if (on !== recorderArmed) {
      if (on || shared) playerHudFormatStore().setArmed(on);
      try {
        (lifetimeArm ?? armOpponentHudForPlayerHud)(on);
      } catch {
        /* the format and versus profiles are recorded without the lifetime reason */
      }
      recorderArmed = on;
    }
  } catch {
    recorderArmed = false;
  }
  return recorderArmed;
}
export function playerHudRecorderArmed(): boolean {
  return recorderOn();
}

/**
 * THE ACCEPTED HAND (services/supabase/handHistory.ts, after the authoritative commit; and
 * lightning/LightningHandBackend.ts, after the settlement answered, because a Lightning hand never passes through
 * the first). `row` is the hand row as it was written; `handId` is the id the commit answered and `endedAtIso` the
 * time it answered. A Lightning settlement answers the id only: its row carries its own `ended_at`, which the
 * public hand record reads first, so that caller passes no time and none is set here. While the HUD is not recording
 * this returns at its first line: the row is not copied, parsed or read. Recording, the row is never copied either:
 * it is read through a view, so a field the public hand record does not name is not touched, and when the lifetime
 * store has just parsed this same hand its record is taken instead of parsing again. Never throws: nothing here can
 * reach hand settlement.
 */
export function playerHudOnAcceptedHand(
  row: object,
  handId: string,
  endedAtIso?: string,
  dealtIds?: () => Iterable<string> | undefined,
  lightningHandId?: string
): void {
  if (!recorderOn()) return;
  try {
    const store = shared;
    if (!store) return;
    const parsed = takeOpponentHudParsedHand(handId);
    // a view over the row, not a copy: only the public fields the hand record names are ever read from it
    const view = Object.create(row) as Record<string, unknown>;
    view.id = handId;
    if (typeof endedAtIso === 'string') view.created_at = endedAtIso;
    const ids = dealtIds?.();
    store.onAcceptedHand(view, parsed, ids ? new Set(ids) : undefined, lightningHandId);
  } catch {
    /* never into settlement */
  }
}

/**
 * Told every accepted hand, once, with the players dealt in, while the HUD records (the trial and usage metering
 * of PlayerHudEntitlement.ts). Registering needs no store and creates none. Never throws.
 */
export function setPlayerHudHandListener(
  listener: ((handId: string, dealtUserIds: readonly string[]) => void) | null
): void {
  registeredListener = typeof listener === 'function' ? listener : null;
  try {
    shared?.setHandListener(registeredListener);
  } catch {
    /* set when the store is made */
  }
}

/**
 * The packet route decided this viewer holds HUD access: his versus pairs are recorded from now on (see
 * PlayerHudFormatStore.noteEntitledViewer). A no-op while the option is off. Never throws.
 */
export function admitPlayerHudObservedHand(
  viewer: string,
  tableId: string,
  hand: number | string,
  allowed = true
): void {
  if (recorderOn()) shared?.admitObservedHand(viewer, tableId, hand, allowed);
}

export function notePlayerHudEntitledViewer(viewerId: string, ttlMs?: number): void {
  if (!recorderOn()) return;
  try {
    shared?.noteEntitledViewer(viewerId, ttlMs);
  } catch {
    /* the route answers without it */
  }
}

/** Seat warm for the packet builder (see PlayerHudFormatStore.warm). A no-op while the option is off. */
export function warmPlayerHudSeats(
  userIds: readonly string[],
  family: PlayerHudFamily,
  format: PlayerHudFormat | PlayerHudFormatGroup,
  viewerIds: readonly string[] = []
): void {
  if (!recorderOn()) return;
  shared?.warm(userIds, family, format, viewerIds);
}

/** One seat's counts in the table's format group; null while not loaded or the option is off. Never throws. */
export function formatSeatStats(
  userId: string,
  family: PlayerHudFamily,
  format: PlayerHudFormat | PlayerHudFormatGroup,
  size?: PlayerHudSpinSize
): PlayerHudCountRow[] | null {
  if (!recorderOn()) return null;
  try {
    return shared?.formatSeatStats(userId, family, format, size) ?? null;
  } catch {
    return null;
  }
}

/** Hands in one seat's format profile; null while not loaded or the option is off. Never throws. */
export function formatHands(
  userId: string,
  family: PlayerHudFamily,
  format: PlayerHudFormat | PlayerHudFormatGroup
): number | null {
  if (!recorderOn()) return null;
  try {
    return shared?.formatHands(userId, family, format) ?? null;
  } catch {
    return null;
  }
}

/** One seat's counts by position group (wave 3); null while not loaded or the option is off. Never throws. */
export function positionStats(userId: string, family: PlayerHudFamily): PlayerHudCountRow[] | null {
  if (!recorderOn()) return null;
  try {
    return shared?.positionStats(userId, family) ?? null;
  } catch {
    return null;
  }
}

/** One seat's counts of the current Chicago day (wave 3); null while not loaded or off. Never throws. */
export function todayStats(userId: string, family: PlayerHudFamily): PlayerHudTodayRows | null {
  if (!recorderOn()) return null;
  try {
    return shared?.todayStats(userId, family) ?? null;
  } catch {
    return null;
  }
}

/** How the opponent has played against this viewer; null while not loaded or the option is off. Never throws. */
export function observedProfile(
  viewer: string,
  opponent: string,
  family: PlayerHudFamily,
  format: PlayerHudFormat
): ObservedProfile | null {
  if (!recorderOn()) return null;
  return shared?.observedProfile(viewer, opponent, family, format) ?? null;
}

export function versusStats(
  viewerId: string,
  opponentId: string,
  family: HudFamily
): PlayerHudCountRow[] | null {
  if (!recorderOn()) return null;
  try {
    return shared?.versusStats(viewerId, opponentId, family) ?? null;
  } catch {
    return null;
  }
}

/**
 * Register a save step (see PlayerHudFormatStore.alsoPersist). It is remembered whether or not the HUD is recording
 * and given to the store when there is one; registering creates no store and starts nothing. Never throws.
 */
export function playerHudAlsoPersist(step: () => Promise<unknown>): void {
  try {
    if (typeof step !== 'function') return;
    if (!registeredSteps.includes(step)) registeredSteps.push(step);
    shared?.alsoPersist(step);
  } catch {
    /* the step is registered on the next call */
  }
}

/** The engine's graceful stop: save what changed before exit, bounded by `deadlineMs`. Never throws. */
export async function persistPlayerHudBeforeExit(deadlineMs = 8_000): Promise<void> {
  try {
    const store = shared;
    if (!store) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      store.flushForExit(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, deadlineMs);
        (timer as { unref?: () => void }).unref?.();
      }),
    ]);
    if (timer) clearTimeout(timer);
  } catch {
    /* never into the shutdown path */
  }
}

/** PostgREST (PGRST202) and Postgres (42883) both say "no such function" when the migration is not installed. */
const missing = (error: { code?: string; message?: string }): boolean =>
  error.code === 'PGRST202' ||
  error.code === '42883' ||
  /could not find the function|function .* does not exist/i.test(error.message ?? '');

/**
 * A tournament row to the group its hands are counted in: THE READ PATH'S OWN CLASSIFIER
 * (PlayerHudTable.playerHudFormatOf, with its fallback on variant, tournament_type and the satellite target), so a
 * hand is counted where the handler reads it. A row that is null (the tournament has no row) is 'tournament', as
 * the classifier answers for a tournament table whose row is not there.
 */
export function playerHudGroupForTournamentRow(
  row: PlayerHudTournamentRow | null | undefined
): PlayerHudTournamentGroup {
  const format = playerHudFormatOf({ tournament: true, tournamentRow: row ?? null });
  return format === 'spin' ? 'spin' : 'tournament';
}

/** The engine's own tournament rows, by tournament id, without IO (handlers/playerHud.ts sets it from GameServer). */
let tournamentRowPeek: ((tournamentId: string) => PlayerHudTournamentRow | null) | null = null;
export function setPlayerHudTournamentRowPeek(
  peek: ((tournamentId: string) => PlayerHudTournamentRow | null) | null
): void {
  tournamentRowPeek = typeof peek === 'function' ? peek : null;
}

interface DbAnswer {
  data: unknown;
  error: { code?: string; message?: string } | null;
}
interface DbClient {
  rpc(name: string, args: object): { abortSignal(signal: AbortSignal): PromiseLike<DbAnswer> };
  from(table: string): {
    select(columns: string): {
      eq(
        column: string,
        value: string
      ): { abortSignal(signal: AbortSignal): { maybeSingle(): PromiseLike<DbAnswer> } };
    };
  };
}

/** The production dependencies. `clientForTest` stands in for the database client in a test of these wrappers. */
export function supabasePlayerHudDeps(clientForTest?: unknown): PlayerHudFormatStoreDeps {
  // imported lazily so engine tests that never arm the store need no database client
  const client = async (): Promise<DbClient> =>
    clientForTest !== undefined
      ? (clientForTest as DbClient)
      : ((await import('../supabase.js')).supabase as unknown as DbClient);
  const table = (name: 'format' | 'versus' | 'extra' | 'observed'): PlayerHudTableDeps => ({
    read: bindToProcessRoot(async (keys: string[], signal: AbortSignal) => {
      const { data, error } = await (await client())
        .rpc(`fn_player_hud_${name}_profiles_read`, { p_keys: keys })
        .abortSignal(signal);
      if (error)
        throw new Error(missing(error) ? PLAYER_HUD_SCHEMA_MISSING : 'player hud read failed');
      return (Array.isArray(data) ? data : []) as PlayerHudStoredRow[];
    }),
    upsert: bindToProcessRoot(async (rows: PlayerHudSaveRow[], signal: AbortSignal) => {
      const { data, error } = await (await client())
        .rpc(`fn_player_hud_${name}_profiles_upsert`, { p_rows: rows })
        .abortSignal(signal);
      if (error) throw new Error('player hud upsert failed');
      return (Array.isArray(data) ? data : []) as string[];
    }),
    ...(name === 'versus' || name === 'observed'
      ? {
          prune: bindToProcessRoot(async (beforeMs: number, limit: number, signal: AbortSignal) => {
            const { data, error } = await (
              await client()
            )
              .rpc(
                name === 'versus'
                  ? 'fn_player_hud_versus_profiles_prune'
                  : 'fn_player_hud_observed_profiles_prune',
                {
                  p_before_ms: Math.floor(beforeMs),
                  p_limit: limit,
                }
              )
              .abortSignal(signal);
            if (error) throw new Error('player hud versus prune failed');
            const n = Number(data);
            return Number.isFinite(n) ? n : 0;
          }),
        }
      : {}),
  });
  // the lifetime store's own reader of public-fields hand rows (fn_opponent_hud_hands_page): the catch-up's source
  const lifetime = supabaseHudDeps(clientForTest);
  return {
    format: table('format'),
    versus: table('versus'),
    extra: table('extra'),
    observed: table('observed'),
    peekTournamentGroup(tournamentId) {
      if (clientForTest !== undefined) return null;
      try {
        const row = tournamentRowPeek?.(tournamentId) ?? null;
        // only a row the engine really holds is an answer; without one the database is asked
        return row ? playerHudGroupForTournamentRow(row) : null;
      } catch {
        return null;
      }
    },
    tournamentGroup: bindToProcessRoot(async (tournamentId: string, signal: AbortSignal) => {
      const { data, error } = await (await client())
        .from('tournaments')
        .select('format_contract, variant, tournament_type, satellite_target_id')
        .eq('id', tournamentId)
        .abortSignal(signal)
        .maybeSingle();
      if (error) throw new Error('player hud tournament format read failed');
      // the read worked: a definite answer, row or no row
      return playerHudGroupForTournamentRow((data as PlayerHudTournamentRow | null) ?? null);
    }),
    ...(lifetime.handsPage ? { handsPage: lifetime.handsPage } : {}),
    alert: (firing, summary) => playerHudSaveAlert(firing, summary),
    now: () => Date.now(),
  };
}
