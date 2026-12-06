/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  SESSION STATS SERVICE — Real-time cash game session analytics
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * In-memory tracking per session:
 * - P&L (profit/loss from initial buy-in)
 * - Hands played, hands/hour
 * - VPIP% and PFR%
 * - Session trajectory data points for mini-graph
 * - Follows confirmed table moves; ends on the confirmed session leave
 */

import { masterBus } from '../core/MasterBus';
import { supabase } from '../lib/supabase';
import { reportError } from '../utils/errorReporter';
import {
  activateTableSessionState,
  moveTableSessionState,
  endTableSessionState,
  clearTableSessionStates,
} from './TableSessionState';

/** Chips are stored to the cent. Every money field this service persists goes
 *  through here; a derived stat (BB won, percentages) may keep its own scale. */
const cents = (n: number): number => (Number.isFinite(n) ? Math.round(n * 100) / 100 : 0);

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface SessionStats {
  tableId: string;
  /** Accepted table/hand identities already counted in this game session. */
  completedHandKeys?: string[];
  arenaAsset?: 'chips' | 'diamonds';
  userId: string;
  sessionStartTime: number;
  initialStack: number;
  currentStack: number;
  buyInTotal: number;
  handsPlayed: number;
  handsWon: number;
  handsPerHour: number;
  vpipHands: number; // Hands where player voluntarily put chips in preflop
  vpipPercent: number;
  pfrHands: number; // Hands where player raised preflop
  pfrPercent: number;
  profitLoss: number;
  bigBlindsWon: number;
  bigBlind: number;
  /** Data points for session trajectory graph: [timestamp, stack] */
  trajectory: [number, number][];
}

// ═══════════════════════════════════════════════════════════════════════════════
// SESSION STATS SERVICE
// ═══════════════════════════════════════════════════════════════════════════════

class SessionStatsServiceClass {
  private sessions: Map<string, SessionStats> = new Map(); // key = tableId
  /** Feature 8: Debounce timers for SESSION_STATS_UPDATE emissions */
  private emitTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  /** Enhancement #7: localStorage key prefix for session backup */
  private readonly STORAGE_PREFIX = 'club-arena-session-';
  /** Enhancement #8: localStorage key for offline session queue */
  private readonly OFFLINE_QUEUE_KEY = 'club-arena-offline-sessions';

  constructor() {
    // Keep cleanup synchronous on the existing account event without loading
    // this table-only service into the application's initial bundle.
    masterBus.subscribe('AUTH_STATE_CHANGED', ({ payload }) => {
      if (
        !payload.isAuthenticated ||
        [...this.sessions.values()].some((session) => session.userId !== payload.userId)
      )
        this.resetAll();
    });
  }

  /**
   * Start tracking a new session at a table
   */
  startSession(
    tableId: string,
    userId: string,
    initialStack: number,
    bigBlind: number,
    arenaAsset: 'chips' | 'diamonds' = 'chips'
  ): void {
    const existing = this.sessions.get(tableId);
    if (
      existing?.userId === userId &&
      existing.initialStack > 0 &&
      (existing.arenaAsset ?? 'chips') === arenaAsset
    ) {
      existing.bigBlind = bigBlind;
      existing.bigBlindsWon =
        bigBlind > 0 ? Math.round((existing.profitLoss / bigBlind) * 100) / 100 : 0;
      if (initialStack > 0) activateTableSessionState(tableId, userId);
      return;
    }
    const now = Date.now();
    const session: SessionStats = {
      tableId,
      arenaAsset,
      userId,
      sessionStartTime: now,
      initialStack,
      currentStack: initialStack,
      buyInTotal: initialStack,
      handsPlayed: 0,
      handsWon: 0,
      handsPerHour: 0,
      vpipHands: 0,
      vpipPercent: 0,
      pfrHands: 0,
      pfrPercent: 0,
      profitLoss: 0,
      bigBlindsWon: 0,
      bigBlind,
      trajectory: [[now, initialStack]],
    };

    this.sessions.set(tableId, session);
    if (initialStack > 0) activateTableSessionState(tableId, userId);

    // Enhancement #7: Try to restore previous session for same table/user
    try {
      const stored = localStorage.getItem(this.STORAGE_PREFIX + tableId);
      if (stored) {
        const prev = JSON.parse(stored) as SessionStats;
        if (
          prev.userId === userId &&
          (prev.arenaAsset ?? 'chips') === arenaAsset &&
          Date.now() - prev.sessionStartTime < 3600_000
        ) {
          // Resume session if same user and < 1 hour old
          Object.assign(session, prev, { tableId, userId, bigBlind, initialStack, arenaAsset });
        }
        localStorage.removeItem(this.STORAGE_PREFIX + tableId);
      }
    } catch (err) {
      reportError(err, 'SessionStatsService.Error');
      /* localStorage may be unavailable */
    }

    // Enhancement #8: Flush any queued offline sessions on startup
    this.flushOfflineQueue();
  }

  /** Move the same live session before the source page is replaced. */
  moveSession(from: string, to: string, userId: string): boolean {
    const session = this.sessions.get(from);
    if (!session || session.initialStack <= 0 || session.userId !== userId || from === to || !to)
      return false;
    const destination = this.sessions.get(to);
    if (
      destination &&
      (destination.userId !== userId ||
        (destination.arenaAsset ?? 'chips') !== (session.arenaAsset ?? 'chips') ||
        destination.handsPlayed > 0)
    )
      return false;
    const timer = this.emitTimers.get(from);
    if (timer) clearTimeout(timer);
    this.emitTimers.delete(from);
    moveTableSessionState(from, to, userId, session.currentStack);
    const moved = {
      ...session,
      tableId: to,
      trajectory: [...session.trajectory],
      completedHandKeys: [...(session.completedHandKeys || [])],
    };
    this.sessions.set(to, moved);
    this.sessions.delete(from);
    try {
      localStorage.removeItem(this.STORAGE_PREFIX + from);
      localStorage.setItem(this.STORAGE_PREFIX + to, JSON.stringify(moved));
    } catch (error) {
      reportError(error, 'SessionStatsService.moveBackup');
    }
    masterBus.emit('SESSION_STATS_UPDATE', { tableId: to, stats: { ...moved } });
    return true;
  }

  /**
   * Feature 8: Debounced emission — batches rapid SESSION_STATS_UPDATE bus events
   * within a 500ms window to reduce bus traffic during high-volume play.
   */
  private debouncedEmit(tableId: string, session: SessionStats): void {
    // Clear existing timer for this table
    const existing = this.emitTimers.get(tableId);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.emitTimers.delete(tableId);
      masterBus.emit('SESSION_STATS_UPDATE', {
        tableId,
        stats: { ...session, trajectory: [...session.trajectory] },
      });

      // Enhancement #7: Backup session to localStorage for reconnect resume
      try {
        localStorage.setItem(this.STORAGE_PREFIX + tableId, JSON.stringify(session));
      } catch (err) {
        reportError(err, 'SessionStatsService.Error');
        /* localStorage may be full or unavailable */
      }
    }, 500);
    this.emitTimers.set(tableId, timer);
  }

  /**
   * Record a completed hand
   */
  recordHand(
    tableId: string,
    finalStack: number,
    won: boolean,
    vpip: boolean,
    pfr: boolean,
    handKey?: string
  ): void {
    const session = this.sessions.get(tableId);
    if (!session) return;

    if (handKey) {
      if (session.completedHandKeys?.includes(handKey)) return;
      session.completedHandKeys = [...(session.completedHandKeys || []), handKey];
    }
    session.handsPlayed++;
    if (won) session.handsWon++;
    if (vpip) session.vpipHands++;
    if (pfr) session.pfrHands++;

    /* A CHIP IS TWO DECIMAL PLACES, EVERYWHERE IT IS STORED (#3358, 2026-09-09).
       These three go verbatim into `session_history` (unscaled numeric, no
       CHECK): 60 of 261 rows there were non-cent floats, the newest written
       the day this was found. `finalStack - buyInTotal` is a raw IEEE754
       subtraction, and `buyInTotal += amount` accumulates whatever the
       add-on path handed it. The very next line already rounds the derived
       stat; the money did not. */
    session.currentStack = cents(finalStack);
    session.profitLoss = cents(session.currentStack - session.buyInTotal);
    session.bigBlindsWon =
      session.bigBlind > 0 ? Math.round((session.profitLoss / session.bigBlind) * 100) / 100 : 0;

    // Calculate rates
    const elapsedHours = (Date.now() - session.sessionStartTime) / 3_600_000;
    session.handsPerHour = elapsedHours > 0 ? Math.round(session.handsPlayed / elapsedHours) : 0;
    session.vpipPercent =
      session.handsPlayed > 0 ? Math.round((session.vpipHands / session.handsPlayed) * 100) : 0;
    session.pfrPercent =
      session.handsPlayed > 0 ? Math.round((session.pfrHands / session.handsPlayed) * 100) : 0;

    // Add trajectory data point (max 200 points to prevent memory bloat)
    session.trajectory.push([Date.now(), finalStack]);
    if (session.trajectory.length > 200) {
      // Thin out older points — keep first, last, and every 4th
      const thinned: [number, number][] = [session.trajectory[0]];
      for (let i = 1; i < session.trajectory.length - 1; i += 4) {
        thinned.push(session.trajectory[i]);
      }
      thinned.push(session.trajectory[session.trajectory.length - 1]);
      session.trajectory = thinned;
    }

    // Feature 8: Debounced broadcast to reduce bus traffic
    this.debouncedEmit(tableId, session);
  }

  /**
   * Record a top-up / rebuy during session
   */
  recordRebuy(tableId: string, amount: number, reflectStack = true): void {
    const session = this.sessions.get(tableId);
    if (!session) return;

    session.buyInTotal = cents(session.buyInTotal + amount);
    if (reflectStack) session.currentStack = cents(session.currentStack + amount);
    session.profitLoss = cents(session.currentStack - session.buyInTotal);
    session.bigBlindsWon =
      session.bigBlind > 0 ? Math.round((session.profitLoss / session.bigBlind) * 100) / 100 : 0;
    session.trajectory.push([Date.now(), session.currentStack]);

    // Rebuys emit immediately (user expects instant feedback)
    masterBus.emit('SESSION_STATS_UPDATE', {
      tableId,
      stats: { ...session, trajectory: [...session.trajectory] },
    });
  }

  /** Canonical cumulative funding, reused from PR7835's receipt accounting.
   * Restores funding without adding the same receipt to a snapshot stack. */
  restoreFunding(tableId: string, total: number): void {
    const session = this.sessions.get(tableId);
    if (!session || !Number.isFinite(total) || total <= 0) return;
    session.buyInTotal = cents(total);
    session.profitLoss = cents(session.currentStack - session.buyInTotal);
    session.bigBlindsWon =
      session.bigBlind > 0 ? Math.round((session.profitLoss / session.bigBlind) * 100) / 100 : 0;
    this.debouncedEmit(tableId, session);
  }

  /** A table snapshot changes the stack, without inventing another played hand. */
  updateStack(tableId: string, stack: number): void {
    const session = this.sessions.get(tableId);
    if (!session || !Number.isFinite(stack) || stack < 0) return;
    const current = cents(stack);
    if (session.currentStack === current) return;
    session.currentStack = current;
    session.profitLoss = cents(current - session.buyInTotal);
    session.bigBlindsWon =
      session.bigBlind > 0 ? Math.round((session.profitLoss / session.bigBlind) * 100) / 100 : 0;
    this.debouncedEmit(tableId, session);
  }

  /**
   * Get current session stats for a table
   */
  getStats(tableId: string): SessionStats | null {
    return this.sessions.get(tableId) || null;
  }

  /**
   * Feature 6: End session tracking, persist to Supabase, and return final stats.
   * Writes session data to `session_history` table for permanent analytics.
   */
  endSession(tableId: string): SessionStats | null {
    const session = this.sessions.get(tableId);
    if (!session) return null;

    // Clear any pending debounce timer for this table
    const pendingTimer = this.emitTimers.get(tableId);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      this.emitTimers.delete(tableId);
    }

    this.sessions.delete(tableId);
    endTableSessionState(tableId, session.userId);

    const durationMs = Date.now() - session.sessionStartTime;
    const durationMinutes = Math.round(durationMs / 60_000);
    // Feature 6: Persist to Supabase (fire-and-forget, non-blocking)
    // Diamond history is the canonical accepted-hand record. The legacy
    // session_history totals have no asset dimension and must remain chip-only.
    if (session.handsPlayed > 0 && session.arenaAsset !== 'diamonds') {
      const insertPayload = {
        user_id: session.userId,
        table_id: tableId,
        started_at: new Date(session.sessionStartTime).toISOString(),
        ended_at: new Date().toISOString(),
        duration_minutes: durationMinutes,
        initial_stack: session.initialStack,
        final_stack: session.currentStack,
        buy_in_total: session.buyInTotal,
        profit_loss: session.profitLoss,
        hands_played: session.handsPlayed,
        hands_won: session.handsWon,
        vpip_percent: session.vpipPercent,
        pfr_percent: session.pfrPercent,
        big_blind: session.bigBlind,
        bb_won: session.bigBlindsWon,
        trajectory: session.trajectory,
      };

      void Promise.resolve(supabase.from('session_history').insert(insertPayload))
        .then(({ error }) => {
          if (error) {
            reportError(error, 'SessionStatsService.Failed_to_persist_session');
            this.queueOfflineSession(insertPayload);
          }
        })
        .catch((err) => {
          reportError(err, 'SessionStatsService.Failed_to_persist_session');
          this.queueOfflineSession(insertPayload);
        });
    }

    // Enhancement #7: Clean up localStorage backup
    try {
      localStorage.removeItem(this.STORAGE_PREFIX + tableId);
    } catch (err) {
      reportError(err, 'SessionStatsService.Error');
      /* no-op */
    }

    return session;
  }

  /**
   * Enhancement #8: Queue failed session to localStorage for later retry
   * Features Sweep #10 bugfix: Added retry_count to prevent poison-pill infinite DB failures.
   */
  private queueOfflineSession(payload: Record<string, unknown>): void {
    try {
      const retryCount = (payload.retry_count as number) || 0;
      if (retryCount >= 3) {
        reportError(
          new Error(
            `[SessionStats] Offline session dropped after ${retryCount} failures to prevent poison pill loop.`
          ),
          'SessionStatsService.Offline_session_dropped_after_retryCount'
        );
        return;
      }

      const existing = localStorage.getItem(this.OFFLINE_QUEUE_KEY);
      const queue = existing ? JSON.parse(existing) : [];
      queue.push({ ...payload, queued_at: new Date().toISOString(), retry_count: retryCount + 1 });
      localStorage.setItem(this.OFFLINE_QUEUE_KEY, JSON.stringify(queue.slice(-20))); // Max 20 queued
    } catch (err) {
      reportError(err, 'SessionStatsService.Error');
      /* localStorage may be full — intentional no-op */
    }
  }

  /**
   * Enhancement #8: Flush offline queue — retry sending queued sessions to Supabase
   */
  private flushOfflineQueue(): void {
    try {
      const existing = localStorage.getItem(this.OFFLINE_QUEUE_KEY);
      if (!existing) return;
      const queue = JSON.parse(existing) as Record<string, unknown>[];
      if (queue.length === 0) return;

      localStorage.removeItem(this.OFFLINE_QUEUE_KEY); // Clear queue immediately

      queue.forEach((payload) => {
        // Remove tracking fields before inserting
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { queued_at: _queued_at, retry_count: _retry_count, ...insertData } = payload;
        void Promise.resolve(supabase.from('session_history').insert(insertData))
          .then(({ error }) => {
            if (error) {
              reportError(error, 'SessionStatsService.Offline_flush_failed');
              // Re-queue if still failing (tracks retry_count natively)
              this.queueOfflineSession(payload);
            }
          })
          .catch((err) => {
            reportError(err, 'SessionStatsService.Offline_flush_failed');
            this.queueOfflineSession(payload);
          });
      });
    } catch (err) {
      reportError(err, 'SessionStatsService.Error');
      /* localStorage may be unavailable — intentional no-op */
    }
  }

  /**
   * Reset all sessions (cleanup on unmount)
   */
  resetAll(): void {
    // Clear all debounce timers
    this.emitTimers.forEach((timer) => clearTimeout(timer));
    this.emitTimers.clear();
    this.sessions.clear();
    clearTableSessionStates();
  }
}

export const sessionStatsService = new SessionStatsServiceClass();
export default sessionStatsService;
