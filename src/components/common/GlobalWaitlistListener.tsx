/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  GLOBAL WAITLIST LISTENER — App-wide auto-seating (v3.0 — Hardened)
 * ═══════════════════════════════════════════════════════════════════════════════
 * Runs in the background (App.tsx) and listens for seat vacancies across all tables.
 * If a seat opens up and the active user is #1 on the waitlist, it auto-navigates.
 *
 * v3.0 Improvements:
 * - Exponential backoff on reconnect (1s → 2s → 4s → 8s → 16s → 30s cap)
 * - Max retry limit (5 attempts) to prevent infinite reconnection storms
 * - Channel factory registration with MasterBus for health-monitor auto-recovery
 * - cleanedUp guard to prevent zombie reconnects after unmount
 * - Removed unreliable 'system' event listener (subscribe callback handles all states)
 */

import { useEffect, useRef, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { useAuthUser } from '../../hooks/useAuthUser';
import { masterBus } from '../../core/MasterBus';
import { reportError } from '../../utils/errorReporter';
import type { RealtimeAwarePoll } from '../../lib/realtimeAwarePoll';
import type { CashSeatOfferDeliverySource } from '../../lib/cashSeatOfferTiming';
import {
  cashSeatOfferKey,
  decideSeatOffer,
  holdDeadline,
  liveCashSeatOffer,
  type CashSeatOfferArrival,
} from './waitlistSeatOffer';

const WAITLIST_CHANNEL_KEY = 'global-waitlist-auto-seat';
const WATCH_CHANNEL_KEY = `${WAITLIST_CHANNEL_KEY}-watch`;
const WAITLIST_SEAT_NOTIFICATION_TYPES = new Set([
  'waitlist_seat_open',
  'seat_available',
  'waitlist_ready',
]);
const WAITLIST_FALLBACK_POLL_MS = 5000;
const WAITLIST_FALLBACK_WINDOW_MS = 180_000;
const WAITLIST_HEARTBEAT_MS = 120_000;
const OFFER_BROADCAST_CHANNEL = 'ca-waitlist-seat-offer-v1';

const MAX_RETRIES = 5;
const BACKOFF_DELAYS = [1000, 2000, 4000, 8000, 16000, 30000]; // Exponential backoff, capped at 30s

export default function GlobalWaitlistListener() {
  const { user } = useAuthUser();
  const activeUserIdRef = useRef(user?.id);
  activeUserIdRef.current = user?.id;
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const location = useLocation();
  const locationRef = useRef(location);
  locationRef.current = location;
  const openedOffersRef = useRef(new Set<string>());
  const offerBroadcastRef = useRef<BroadcastChannel | null>(null);
  const deferredOfferRef = useRef<{ offer: CashSeatOfferArrival; sourceTableId: string } | null>(
    null
  );
  const hasActiveWaitingRef = useRef(false);
  // A committed offer finishes the player's earlier Join action. It opens
  // the purchase door, never purchases chips or follows a turn clock.
  const openOfferedSeat = useCallback(
    (
      row: {
        id?: string;
        table_id?: string | number;
        notified_at?: string | null;
        hold_expires_at?: string | null;
      },
      deliverySource: CashSeatOfferDeliverySource = 'sync'
    ) => {
      const deadline = holdDeadline(row);
      const offer = liveCashSeatOffer(
        {
          id: row.id,
          tableId: row.table_id == null ? undefined : String(row.table_id),
          userId: activeUserIdRef.current,
          notifiedAt: row.notified_at ?? deadline,
          holdExpiresAt: deadline,
        },
        row.table_id == null ? undefined : String(row.table_id),
        activeUserIdRef.current
      );
      if (!offer) return;
      const key = cashSeatOfferKey(offer);
      if (openedOffersRef.current.has(key)) return;
      openedOffersRef.current.add(key);
      // Coordinate across sibling browser tabs so two tabs never fight over
      // the same buy-in modal.
      try {
        offerBroadcastRef.current?.postMessage({ key, tableId: offer.tableId });
      } catch {
        /* BroadcastChannel may be unavailable or closed in restricted contexts. */
      }
      const receivedAt = Date.now();
      void import('../../lib/cashSeatOfferTiming')
        .then(({ recordCashSeatOfferStage }) =>
          recordCashSeatOfferStage(offer, 'received', receivedAt, deliverySource)
        )
        .catch(() => {
          /* Optional diagnostics cannot refuse or delay a seat offer. */
        });
      // Pre-warm the table metadata + state before navigation to cut
      // delivered -> displayed latency.
      void import('../../services/tableWarmup')
        .then(({ warmTable }) => warmTable(offer.tableId))
        .catch(() => {
          /* Pre-warm is best-effort and never blocks navigation. */
        });
      // Audible chime + haptic cue so the player immediately notices their
      // seat opened and does not time out on the 60s hold.
      void import('../../services/SoundService')
        .then(({ soundService, haptic }) => {
          soundService.playSeatTaken();
          haptic.medium();
        })
        .catch(() => {
          /* Audio/haptic cue is best-effort and never blocks navigation. */
        });
      const destination = `/table/${row.table_id}`;
      const currentTableMatch = locationRef.current.pathname.match(/^\/table\/([^/?#]+)/);
      const otherTableId = currentTableMatch?.[1];
      if (otherTableId && otherTableId !== offer.tableId) {
        const g =
          typeof window !== 'undefined'
            ? (window as unknown as {
                __CA_ACTIVE_HAND_TABLES__?: Set<string>;
                __CA_MULTI_TABLE_ACTIVE__?: boolean;
              })
            : null;
        if (g?.__CA_ACTIVE_HAND_TABLES__?.has?.(otherTableId)) {
          deferredOfferRef.current = { offer, sourceTableId: otherTableId };
          masterBus.emit('WAITLIST_SEAT_DEFERRED', {
            tableId: offer.tableId,
            expiresAtMs: Date.parse(offer.holdExpiresAt),
            sourceTableId: otherTableId,
            offer,
          });
          return;
        }
        if (g?.__CA_MULTI_TABLE_ACTIVE__ === true) {
          masterBus.emit('OPEN_WAITLIST_SEAT_TAB', {
            tableId: offer.tableId,
            offer,
          });
          return;
        }
      }
      // A mounted spectator may have spent its first buy-in attempt on the
      // waitlist. The same URL is not evidence that THIS offer was consumed.
      navigateRef.current(`${destination}?buyin=1`, { state: { cashSeatOffer: offer } });
    },
    []
  );
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waitlistChannelRef = useRef<ReturnType<typeof masterBus.getOrCreateChannel> | null>(null);
  const retryCountRef = useRef(0);
  const watchReconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchChannelRef = useRef<ReturnType<typeof masterBus.getOrCreateChannel> | null>(null);
  const watchRetryCountRef = useRef(0);
  const watchChannelLiveRef = useRef(false);
  const fallbackPollRef = useRef<RealtimeAwarePoll | null>(null);
  const fallbackUntilRef = useRef(0);
  const selfEmittingWaitlistChangedRef = useRef(false);
  const cleanedUpRef = useRef(false);

  /**
   * The table ids this user is actually waiting on. Empty for almost everybody,
   * almost all of the time - which is the whole point (see setupChannel).
   */
  const watchedTableIdsRef = useRef<string[]>([]);

  /**
   * THE OFFER WE HAVE ALREADY SHOWN, per table, keyed to its DEADLINE.
   *
   * This exists so the seat offer does not depend on `payload.old`. Postgres
   * Changes only sends the columns in the table's REPLICA IDENTITY as the old
   * row, and Supabase documents that an RLS-enabled table sends only the
   * primary key there - `table_waitlist` is RLS-enabled, so `old.status` cannot
   * be relied on. The two branches below used to read exactly that:
   *
   *   old.status === 'notified'   gated the thaw re-seed, so it never fired
   *   old.status !== 'notified'   gated the offer, and `undefined !== 'notified'`
   *                               is always true, so it fired on EVERY touch
   *
   * which is a missed deadline update and a duplicate toast, from the same
   * missing field. Remembering what we showed makes both decisions locally and
   * leaves the answer correct whether or not the old row ever arrives.
   */
  const offeredHoldsRef = useRef<Map<string, string>>(new Map());

  /**
   * Re-read the authoritative FIFO position for ONE watched table and publish
   * it on the bus. Bounded: one table, one read, and only for a table this user
   * is actually queued on, so an unfilterable or unrelated event cannot turn
   * into a fan of queries. Emits only for a genuinely waiting row - a
   * 'notified' row is position 0 and belongs to the seat-offer path, which owns
   * the banner while a hold is live.
   */
  const refreshQueuePosition = useCallback(async (tableId?: string | number | null) => {
    if (!tableId || cleanedUpRef.current) return;
    const id = String(tableId);
    if (!watchedTableIdsRef.current.includes(id)) return;
    try {
      const { waitlistService } = await import('../../services/WaitlistService');
      const pos = await waitlistService.getPosition(id);
      if (pos && pos.status === 'waiting' && pos.position > 0) {
        masterBus.emit('WAITLIST_POSITION_CHANGED', {
          tableId: id,
          position: pos.position,
          tableName: 'Unknown',
        });
      }
    } catch (err) {
      reportError(err, 'GlobalWaitlistListener.Error_checking_waitlist_position');
    }
  }, []);

  // ─── Core subscription logic (extracted for reuse on reconnect) ───
  const setupChannel = useCallback(() => {
    if (!user?.id || cleanedUpRef.current) return;

    // Clean up any prior channel before creating a new one.
    // FORCED on purpose (2026-08-28): this is a reconnect path that must end
    // up on a genuinely FRESH socket. Under the new refcount a plain release
    // would merely decrement, and getOrCreateChannel below would then hand
    // back the very channel this line meant to discard.
    masterBus.forceRemoveRegisteredChannel(WAITLIST_CHANNEL_KEY);
    waitlistChannelRef.current = null;

    /**
     * ═══════════════════════════════════════════════════════════════════════
     * THIS SUBSCRIPTION USED TO HAVE NO FILTER AT ALL.
     * ═══════════════════════════════════════════════════════════════════════
     *
     * This component is mounted in App.tsx for EVERY authenticated user, and it
     * listened to `table_seats` DELETE across the entire platform. Every seat
     * vacated anywhere - and the horse fleet manager cycles seats continuously -
     * was delivered to every connected client, and each delivery then ran a
     * `table_waitlist` query. With N users online and M vacancies a minute that
     * is N x M realtime messages AND N x M database queries per minute, forever,
     * to serve a feature that matters only to someone actually queuing.
     *
     * It is the same shape as the unfiltered listeners removed in April for
     * billing (~80% of 86M realtime messages), and it survived that cleanup.
     *
     * Now scoped to the tables this user is genuinely waitlisted on:
     *   - nobody on a waitlist  -> NO table_seats subscription at all, which is
     *     the overwhelming majority of sessions;
     *   - on a waitlist         -> `table_id=in.(...)`, typically one to three
     *     tables instead of every table in existence.
     *
     * The behaviour a player sees is identical: a seat opening at a table they
     * are NOT queued for could never have done anything except cost a query -
     * the handler's own `.eq('user_id', ...).eq('table_id', ...)` lookup
     * returned nothing and it fell through.
     */
    const watched = watchedTableIdsRef.current;
    if (watched.length === 0) {
      console.debug('[GlobalWaitlistListener] No waitlist entries - not subscribing');
      return;
    }

    const channel = masterBus.getOrCreateChannel(WAITLIST_CHANNEL_KEY);
    waitlistChannelRef.current = channel;
    channel.on(
      'postgres_changes',
      {
        event: 'DELETE',
        schema: 'public',
        table: 'table_seats',
        filter: `table_id=in.(${watched.join(',')})`,
      },
      async () => {
        /* THIS HANDLER CANNOT READ THE TABLE OFF THE EVENT, and no publication
           change would let it. Two documented Postgres Changes behaviours:

             1. DELETE events are not filterable. The `table_id=in.(...)` filter
                above is accepted and then ignored for DELETE, so if table_seats
                were ever published this would receive every seat vacated
                anywhere on the platform.
             2. The old row carries only the REPLICA IDENTITY columns, and for
                an RLS-enabled table Supabase documents that as the primary key
                alone. table_seats is RLS-enabled with primary key `id`, so
                `old.table_id` is undefined - and raising the table to REPLICA
                IDENTITY FULL does not change that while RLS is on.

           It read `old.table_id` and returned early when it was missing, so it
           was a guaranteed no-op wearing the shape of a working handler.

           The watched set is small - the tables THIS user is queued on - and it
           is already known locally, so refreshing those positions needs nothing
           from the payload. That is correct for an unfilterable DELETE too: an
           unrelated table's event costs one bounded refresh of the user's own
           queue rather than a wrong answer.

           It still cannot fire today: table_seats is not published (14,582,928
           writes, which is why the trim keeps it out). It is kept rather than
           deleted because the authoritative position refresh below is the
           behaviour a future carrier has to drive, and it is now correct for
           one. The live position signal comes from table_waitlist changes. */
        const watchedNow = [...watchedTableIdsRef.current];
        if (watchedNow.length === 0) return;

        /* Dan 2026-08-26 waitlist fix — this used to AUTO-NAVIGATE whoever
           read `position === 1` off their own row. That column is NOT NULL
           DEFAULT 1 and is never renumbered, so effectively EVERYONE was
           "#1", stale left/seated rows included, and players got yanked to
           tables they had no claim on. The seat OFFER is now driven by the
           engine's authoritative claim — the row flipping to 'notified',
           handled on the watch channel below. This handler only refreshes
           the queue-position badge, from a real FIFO count. */
        try {
          const { waitlistService } = await import('../../services/WaitlistService');
          for (const tableId of watchedNow) {
            const pos = await waitlistService.getPosition(tableId);
            if (pos && pos.status === 'waiting' && pos.position > 0) {
              masterBus.emit('WAITLIST_POSITION_CHANGED', {
                tableId,
                position: pos.position,
                tableName: 'Unknown',
              });
            }
          }
        } catch (err) {
          reportError(err, 'GlobalWaitlistListener.Error_checking_waitlist_position');
        }
      }
    );

    // ── SEAT GRANTED ── when hero is INSERTed into a seat on a waited table,
    // emit WAITLIST_CHANGED so ClubHomePage re-queries and clears the badge.
    // Previously only DELETE was watched, so badges stuck when the engine seated
    // someone via INSERT (no preceding DELETE on a fresh seat slot).
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'table_seats',
        filter: `table_id=in.(${watched.join(',')})`,
      },
      (payload) => {
        if ((payload.new as { user_id?: string })?.user_id === user.id) {
          masterBus.emit('WAITLIST_CHANGED', undefined as void);
        }
      }
    );

    /* ── THE QUEUE POSITION, FROM A TABLE THAT IS ACTUALLY PUBLISHED ────────
       Both table_seats handlers above are dead and are going to stay dead: the
       table carries 14,582,928 writes and publishing it to move a badge is the
       exact trade the 2026-09-06 trim exists to refuse.

       But a vacated seat was only ever a PROXY for the thing the badge shows.
       FIFO position is computed from table_waitlist, and that is where it
       changes: somebody ahead leaves, is notified, or claims their seat. Those
       are table_waitlist writes, and table_waitlist IS published - it is one of
       the twenty-three restored on 2026-09-19, with 15 recorded writes, four
       live rows and eight columns. The signal is both cheaper and more
       authoritative than the seat event it replaces.

       Scope: the tables THIS user is queued on. Other players' rows arrive
       because `waitlist_public_queue_read` grants authenticated users SELECT on
       any row whose status is 'waiting' or 'notified', so postgres_changes
       passes them - the queue is deliberately public, and nothing private is
       carried here. INSERT and UPDATE only: those accept a filter, and their
       `new` row is complete regardless of replica identity. DELETE is left to
       the handler above precisely because it can be neither filtered nor read.

       The user's own row also matches this filter, and that is fine: one bounded
       position read is the correct response either way. */
    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'table_waitlist',
        filter: `table_id=in.(${watched.join(',')})`,
      },
      (payload) => {
        void refreshQueuePosition((payload.new as { table_id?: string } | undefined)?.table_id);
      }
    );
    channel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'table_waitlist',
        filter: `table_id=in.(${watched.join(',')})`,
      },
      (payload) => {
        void refreshQueuePosition((payload.new as { table_id?: string } | undefined)?.table_id);
      }
    );

    channel.subscribe((status) => {
      if (cleanedUpRef.current) return;

      if (status === 'SUBSCRIBED') {
        console.debug('[GlobalWaitlistListener] Connected and listening');
        retryCountRef.current = 0; // Reset on success
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        if (retryCountRef.current >= MAX_RETRIES) {
          console.debug(
            `[GlobalWaitlistListener] Max retries (${MAX_RETRIES}) reached - giving up. Will rely on MasterBus health monitor for recovery.`
          );
          return;
        }

        const delay = BACKOFF_DELAYS[Math.min(retryCountRef.current, BACKOFF_DELAYS.length - 1)];
        console.debug(
          `[GlobalWaitlistListener] ${status} - retry ${retryCountRef.current + 1}/${MAX_RETRIES} in ${delay}ms`
        );
        retryCountRef.current++;

        if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = setTimeout(() => {
          if (!cleanedUpRef.current) {
            setupChannel();
          }
        }, delay);
      }
    });
  }, [user?.id, refreshQueuePosition]);

  /**
   * Keep `watchedTableIdsRef` in step with the user's actual waitlist, and
   * re-subscribe whenever the SET of tables changes.
   *
   * This is what makes the filter above safe. Without it, joining a waitlist
   * after page load would leave the listener scoped to the old set (or not
   * subscribed at all) and the auto-seat would silently stop working - which
   * would be a worse bug than the cost it fixes.
   *
   * `table_waitlist` filtered to `user_id=eq.<uid>` is a handful of rows for one
   * person, not a platform-wide feed, so this listener is cheap in exactly the
   * way the old one was not.
   */
  const refreshWatchedTables = useCallback(
    async (deliverySource: CashSeatOfferDeliverySource = 'sync') => {
      if (!user?.id || cleanedUpRef.current) return;
      try {
        // ACTIVE rows only (2026-08-26): left/seated/cleared/expired rows kept
        // dead tables in the watched set — and kept "You Are Waitlisted" alive
        // for queues the player was no longer in.
        const { data, error } = await supabase
          .from('table_waitlist')
          .select('id, table_id, status, hold_expires_at, notified_at')
          .eq('user_id', user.id)
          .in('status', ['waiting', 'notified']);
        if (error) {
          reportError(error, 'GlobalWaitlistListener.refreshWatchedTables');
          return;
        }
        if (cleanedUpRef.current || activeUserIdRef.current !== user.id) return;
        type WatchedRow = {
          id: string;
          table_id: string;
          status?: string | null;
          hold_expires_at?: string | null;
          notified_at?: string | null;
        };
        const rows = (data || []) as WatchedRow[];
        let hasActiveWaiting = rows.some((r) => r.status === 'waiting');
        if (!hasActiveWaiting) {
          try {
            const cgQuery = supabase
              .from('cash_game_waitlist')
              .select('id')
              .eq('user_id', user.id)
              .eq('status', 'waiting');
            const { data: cgRows } =
              typeof (cgQuery as { limit?: unknown }).limit === 'function'
                ? await cgQuery.limit(1)
                : await cgQuery;
            if (cleanedUpRef.current || activeUserIdRef.current !== user.id) return;
            if (Array.isArray(cgRows) && cgRows.length > 0) {
              hasActiveWaiting = true;
            }
          } catch {
            /* Fail-soft if cash_game_waitlist query is unavailable. */
          }
        }
        hasActiveWaitingRef.current = hasActiveWaiting;

        /* SEED THE OFFER MEMORY FROM THE AUTHORITATIVE READ.
         Two things depend on this. A player who reloads mid-hold gets the
         banner back with the real remaining time, instead of nothing until the
         next UPDATE happens to arrive. And a hold we have already recorded will
         not toast again when the thaw moves its deadline: the handler re-emits
         for the banner and stays quiet, which is what the 2026-09-01 thaw fix
         intended before old.status silently disabled it. */
        for (const row of rows) {
          if (!row.table_id || row.status !== 'notified') continue;
          const tableId = String(row.table_id);
          const deadline = holdDeadline(row);
          if (offeredHoldsRef.current.get(tableId) === (deadline ?? '')) continue;
          offeredHoldsRef.current.set(tableId, deadline ?? '');
          masterBus.emit('WAITLIST_SEAT_OFFERED', {
            tableId,
            tableName: '',
            holdExpiresAt: deadline,
          });
          if (fallbackPollRef.current) {
            fallbackPollRef.current.stop();
            fallbackPollRef.current = null;
            fallbackUntilRef.current = 0;
          }
          openOfferedSeat(row, deliverySource);
        }
        /* A row that is no longer notified must forget its offer, or a genuine
         later re-offer on the same table would be deduped into silence. */
        const stillNotified = new Set(
          rows.filter((r) => r.status === 'notified').map((r) => String(r.table_id))
        );
        for (const tableId of [...offeredHoldsRef.current.keys()]) {
          if (!stillNotified.has(tableId)) offeredHoldsRef.current.delete(tableId);
        }

        const next = Array.from(new Set(rows.map((r) => r.table_id).filter(Boolean))).sort();
        const prev = watchedTableIdsRef.current;
        const changed = next.length !== prev.length || next.some((id, i) => id !== prev[i]);
        if (!changed) return;
        watchedTableIdsRef.current = next;
        retryCountRef.current = 0;
        setupChannel();
      } catch (err) {
        reportError(err, 'GlobalWaitlistListener.refreshWatchedTables');
      }
    },
    [user?.id, setupChannel, openOfferedSeat]
  );

  const stopFallbackPoll = useCallback(() => {
    if (fallbackPollRef.current) {
      fallbackPollRef.current.stop();
      fallbackPollRef.current = null;
    }
    fallbackUntilRef.current = 0;
  }, []);

  const armFallbackPoll = useCallback(() => {
    if (cleanedUpRef.current || !activeUserIdRef.current) return;
    fallbackUntilRef.current = Date.now() + WAITLIST_FALLBACK_WINDOW_MS;
    if (fallbackPollRef.current) return;
    void import('../../lib/realtimeAwarePoll')
      .then(({ startRealtimeAwarePoll }) => {
        if (cleanedUpRef.current || !activeUserIdRef.current || fallbackPollRef.current) return;
        fallbackPollRef.current = startRealtimeAwarePoll(
          () => {
            if (cleanedUpRef.current || !activeUserIdRef.current) {
              stopFallbackPoll();
              return;
            }
            if (Date.now() > fallbackUntilRef.current) {
              stopFallbackPoll();
              return;
            }
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            void refreshWatchedTables('fallback_poll');
          },
          {
            fastMs: WAITLIST_FALLBACK_POLL_MS,
            slowMs: 15_000,
            live: watchChannelLiveRef.current,
          }
        );
      })
      .catch(() => {
        /* Fallback poll is optional; realtime channels remain active. */
      });
  }, [refreshWatchedTables, stopFallbackPoll]);

  const setupWatchChannel = useCallback(() => {
    if (cleanedUpRef.current) return;
    if (watchReconnectTimeoutRef.current) {
      clearTimeout(watchReconnectTimeoutRef.current);
      watchReconnectTimeoutRef.current = null;
    }
    masterBus.forceRemoveRegisteredChannel(WATCH_CHANNEL_KEY);
    watchChannelRef.current = null;
    watchChannelLiveRef.current = false;
    fallbackPollRef.current?.setLive(false);

    if (user?.id) {
      const channel = masterBus.getOrCreateChannel(WATCH_CHANNEL_KEY);
      watchChannelRef.current = channel;
      channel
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'table_waitlist',
            filter: `user_id=eq.${user.id}`,
          },
          (payload) => {
            if (cleanedUpRef.current || activeUserIdRef.current !== user.id) return;
            /* ── THE SEAT OFFER (Dan 2026-08-26) ──────────────────────────
               The engine claims the queue head by flipping the row to
               'notified' (notifyWaitlistSeatOpen). That UPDATE (or direct INSERT
               as 'notified') lands here on the player's own realtime channel —
               the authoritative "your seat is open" signal. Auto-navigate the
               player straight to the table with the buy-in sheet open. */
            type WaitlistPayload = {
              new?: {
                id?: string;
                status?: string;
                table_id?: string | number;
                notified_at?: string | null;
                hold_expires_at?: string | null;
              };
              eventType?: string;
            };
            const newRow = (payload as WaitlistPayload).new;

            const decision = decideSeatOffer({
              eventType: (payload as WaitlistPayload).eventType,
              row: newRow,
              remembered: newRow?.table_id
                ? offeredHoldsRef.current.get(String(newRow.table_id))
                : undefined,
            });

            if (decision.action === 'forget') {
              const hadLiveHold = offeredHoldsRef.current.has(decision.tableId);
              offeredHoldsRef.current.delete(decision.tableId);
              if (hadLiveHold && newRow?.status === 'expired') {
                const expiredTableId = decision.tableId;
                masterBus.emit('SHOW_TOAST', {
                  severity: 'warning',
                  message: 'Your Held Seat Expired. Tap Re-Join List To Queue Again.',
                  source: 'GlobalWaitlistListener',
                  durationMs: 8000,
                  actionLabel: 'Re-Join List',
                  onAction: () => {
                    void import('../../services/WaitlistService')
                      .then(({ waitlistService }) => waitlistService.joinWaitlist(expiredTableId))
                      .then((entry) => {
                        if (!entry) {
                          masterBus.emit('SHOW_TOAST', {
                            severity: 'critical',
                            message: 'Could Not Re-Join Waitlist. Please Try Again.',
                            source: 'GlobalWaitlistListener',
                            durationMs: 5000,
                          });
                          return;
                        }
                        masterBus.emit('WAITLIST_CHANGED', undefined);
                      })
                      .catch(() => {
                        masterBus.emit('SHOW_TOAST', {
                          severity: 'critical',
                          message: 'Could Not Re-Join Waitlist. Please Try Again.',
                          source: 'GlobalWaitlistListener',
                          durationMs: 5000,
                        });
                      });
                  },
                });
              }
            } else if (decision.action === 'offer' || decision.action === 'reseed') {
              const offeredTableId = decision.tableId;
              const deadline = decision.deadline;
              offeredHoldsRef.current.set(offeredTableId, deadline ?? '');
              masterBus.emit('WAITLIST_SEAT_OFFERED', {
                tableId: offeredTableId,
                tableName: '',
                holdExpiresAt: deadline,
              });
              if (newRow) {
                stopFallbackPoll();
                openOfferedSeat(newRow, 'realtime');
              }
            }
            void refreshWatchedTables();
            selfEmittingWaitlistChangedRef.current = true;
            try {
              masterBus.emit('WAITLIST_CHANGED', undefined);
            } finally {
              selfEmittingWaitlistChangedRef.current = false;
            }
          }
        )
        .subscribe((status) => {
          if (cleanedUpRef.current || activeUserIdRef.current !== user.id) return;
          const live = status === 'SUBSCRIBED';
          watchChannelLiveRef.current = live;
          fallbackPollRef.current?.setLive(live);
          if (status === 'SUBSCRIBED') {
            watchRetryCountRef.current = 0;
            // Close the read/subscribe gap and recover a live offer on reconnect.
            void refreshWatchedTables();
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            if (watchRetryCountRef.current >= MAX_RETRIES) return;
            const delay =
              BACKOFF_DELAYS[Math.min(watchRetryCountRef.current, BACKOFF_DELAYS.length - 1)];
            watchRetryCountRef.current++;
            if (watchReconnectTimeoutRef.current) clearTimeout(watchReconnectTimeoutRef.current);
            watchReconnectTimeoutRef.current = setTimeout(() => {
              if (!cleanedUpRef.current && activeUserIdRef.current === user.id) {
                setupWatchChannel();
              }
            }, delay);
          }
        });
    }
  }, [user?.id, refreshWatchedTables, openOfferedSeat, stopFallbackPoll]);

  useEffect(() => {
    cleanedUpRef.current = false;
    retryCountRef.current = 0;
    watchRetryCountRef.current = 0;
    openedOffersRef.current.clear();
    offeredHoldsRef.current.clear();
    watchedTableIdsRef.current = [];
    deferredOfferRef.current = null;
    hasActiveWaitingRef.current = false;

    // Register channel factories so MasterBus health monitor can auto-recover
    // BOTH the per-table queue channel AND the user's own seat-offer channel.
    masterBus.registerChannelFactory(WAITLIST_CHANNEL_KEY, () => {
      retryCountRef.current = 0; // Reset retries on health-monitor recovery
      setupChannel();
    });
    masterBus.registerChannelFactory(WATCH_CHANNEL_KEY, () => {
      watchRetryCountRef.current = 0;
      setupWatchChannel();
    });

    // Seed the watched set, then subscribe. setupChannel is a no-op until the
    // set is known, so this ordering matters.
    void refreshWatchedTables();
    setupWatchChannel();

    // Cross-tab BroadcastChannel dedup so sibling browser tabs do not fight
    // over the same seat offer buy-in modal.
    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel(OFFER_BROADCAST_CHANNEL);
        bc.onmessage = (ev: MessageEvent<{ key?: string }>) => {
          if (ev.data?.key) openedOffersRef.current.add(ev.data.key);
        };
        offerBroadcastRef.current = bc;
      } catch {
        bc = null;
      }
    }

    // Independent wakeup path: if the `notifications` realtime channel delivers
    // a `waitlist_seat_open` notice (e.g. while `table_waitlist` realtime is
    // reconnecting), read the authoritative `table_waitlist` hold immediately
    // and auto-navigate the player to their table.
    const unsubNotif = masterBus.subscribe('NOTIFICATION_RECEIVED', (event) => {
      if (cleanedUpRef.current || activeUserIdRef.current !== user?.id) return;
      const notif = (event?.payload as { notification?: { type?: string } } | undefined)
        ?.notification;
      if (notif?.type && WAITLIST_SEAT_NOTIFICATION_TYPES.has(String(notif.type))) {
        void refreshWatchedTables('notification');
      }
    });

    // When the player joins a game waitlist (`fn_cash_game_join` -> waitlisted),
    // arm a bounded visible-tab fallback check in case both realtime channels
    // drop silently without emitting a status error.
    const unsubWaitlistChanged = masterBus.subscribe('WAITLIST_CHANGED', () => {
      if (
        cleanedUpRef.current ||
        activeUserIdRef.current !== user?.id ||
        selfEmittingWaitlistChangedRef.current
      ) {
        return;
      }
      armFallbackPoll();
      void refreshWatchedTables();
    });

    // Mirror any deferred seat offer emitted by MultiTablePage (e.g. when
    // MAX_TABLES is reached) so HAND_COMPLETED auto-navigates cleanly.
    const unsubSeatDeferred = masterBus.subscribe('WAITLIST_SEAT_DEFERRED', (event) => {
      if (cleanedUpRef.current || activeUserIdRef.current !== user?.id) return;
      const payload = event?.payload as
        | { offer?: CashSeatOfferArrival; sourceTableId?: string }
        | undefined;
      if (!payload?.offer) return;
      deferredOfferRef.current = {
        offer: payload.offer,
        sourceTableId: payload.sourceTableId ?? '',
      };
    });

    const unsubSeatDeferredCleared = masterBus.subscribe('WAITLIST_SEAT_DEFERRED_CLEARED', () => {
      deferredOfferRef.current = null;
    });

    // When hero finishes a hand at their current table, immediately auto-navigate
    // to any deferred waitlist seat offer whose hold is still live.
    const unsubHandCompleted = masterBus.subscribe('HAND_COMPLETED', (event) => {
      if (cleanedUpRef.current || activeUserIdRef.current !== user?.id) return;
      const pending = deferredOfferRef.current;
      if (!pending) return;
      const completedTableId = (event?.payload as { tableId?: string } | undefined)?.tableId;
      if (completedTableId && pending.sourceTableId && completedTableId !== pending.sourceTableId)
        return;
      deferredOfferRef.current = null;
      const live = liveCashSeatOffer(pending.offer, pending.offer.tableId, activeUserIdRef.current);
      if (!live) return;
      navigateRef.current(`/table/${live.tableId}?buyin=1`, { state: { cashSeatOffer: live } });
    });

    // Lightweight 2-minute waitlist heartbeat while the player has any active
    // `waiting` entry. Loaded lazily so it adds zero static imports to the entry
    // chunk and keeps raw intervals out of channel-owning listeners.
    let stopHeartbeat: (() => void) | null = null;
    void import('../../lib/waitlistUx')
      .then(({ startWaitlistHeartbeat }) => {
        if (cleanedUpRef.current) return;
        stopHeartbeat = startWaitlistHeartbeat(
          () =>
            !cleanedUpRef.current &&
            Boolean(activeUserIdRef.current) &&
            hasActiveWaitingRef.current &&
            typeof (supabase as { rpc?: unknown }).rpc === 'function',
          () => supabase.rpc('fn_cash_waitlist_heartbeat'),
          WAITLIST_HEARTBEAT_MS
        );
      })
      .catch(() => {
        /* Fail-soft when heartbeat helper cannot load. */
      });

    const handleWakeOrOnline = () => {
      if (cleanedUpRef.current || activeUserIdRef.current !== user?.id) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (retryCountRef.current >= MAX_RETRIES) {
        retryCountRef.current = 0;
        setupChannel();
      }
      if (watchRetryCountRef.current >= MAX_RETRIES || !watchChannelRef.current) {
        watchRetryCountRef.current = 0;
        setupWatchChannel();
      }
      void refreshWatchedTables();
    };
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        handleWakeOrOnline();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleWakeOrOnline);
      window.addEventListener('focus', handleWakeOrOnline);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    return () => {
      cleanedUpRef.current = true;
      stopFallbackPoll();
      unsubNotif();
      unsubWaitlistChanged();
      unsubSeatDeferred();
      unsubSeatDeferredCleared();
      unsubHandCompleted();
      stopHeartbeat?.();
      if (bc) {
        try {
          bc.close();
        } catch {
          /* ignore */
        }
        if (offerBroadcastRef.current === bc) offerBroadcastRef.current = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleWakeOrOnline);
        window.removeEventListener('focus', handleWakeOrOnline);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      masterBus.removeChannelFactory(WAITLIST_CHANNEL_KEY);
      masterBus.removeChannelFactory(WATCH_CHANNEL_KEY);
      if (waitlistChannelRef.current) {
        masterBus.removeRegisteredChannel(WAITLIST_CHANNEL_KEY, waitlistChannelRef.current);
        waitlistChannelRef.current = null;
      }
      const watchKey = WATCH_CHANNEL_KEY;
      const watchChannel = watchChannelRef.current;
      if (watchChannel) {
        masterBus.removeRegisteredChannel(watchKey, watchChannel);
        watchChannelRef.current = null;
      }
      if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
      if (watchReconnectTimeoutRef.current) clearTimeout(watchReconnectTimeoutRef.current);
    };
  }, [
    setupChannel,
    setupWatchChannel,
    refreshWatchedTables,
    user?.id,
    openOfferedSeat,
    armFallbackPoll,
    stopFallbackPoll,
  ]);

  return null; // Invisible global background listener
}
