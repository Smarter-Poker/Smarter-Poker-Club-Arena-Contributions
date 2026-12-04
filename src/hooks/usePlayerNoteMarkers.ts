/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  usePlayerNoteMarkers - Which Opponents At The Table Do I Have A Note On?
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-11-04: "add a post it note style icon any time a user adds a note
 * about another player, they should be able to see that they added a note
 * about a player."
 *
 * The seat needs one fact per opponent: noted or not, and in which colour.
 * ONE feed per signed-in player serves every table on the screen (the
 * multi-table page mounts several TablePages at once, and a Supabase channel
 * refuses to be subscribed twice), so the work lives in a module-level
 * registry keyed by user id, reference-counted by the hooks that read it:
 *
 *   1. one narrow load per sign-in (ids and colour labels, never note text);
 *   2. the PlayerNotesService change feed, which every save and delete on
 *      THIS device goes through, so the marker moves the instant the player
 *      presses Save;
 *   3. one realtime subscription on the player's own `player_notes` inserts
 *      and updates, so a note written on the phone shows up on the desktop
 *      table without a reload (migration 20261104193818 put the table on the
 *      publication); deletes are not subscribed, for privacy, and reach the
 *      other device as ids-only rows of `player_note_removals` (see below).
 *
 * Nothing re-reads the whole set because a note was written; it flips the one
 * opponent that changed. Notes are private, so the map is always the
 * viewer's own: keyed on the signed-in user and emptied for anyone else.
 * Returns a map of opponent id -> colour label ('none', 'red', ...).
 *
 * ONE READ PER SIGN-IN (2026-12-02). Production showed a seated player's
 * client reading the whole set about once a minute. The feed used to close
 * when the last table using it unmounted, and MultiTablePage keys each
 * TablePage on its table id: every table move (a Lightning seat, a tournament
 * rebalance, a tile/tab view switch) unmounted the only reader, deleted the
 * feed, and the replacement table opened a new one with a new read and a new
 * channel. The feed now outlives its last reader by NOTE_FEED_LINGER_MS, so
 * the table that replaces it finds it open. The set is read again only when
 * the live channel was lost and has rejoined (changes may have been missed),
 * and concurrent requests for a read share one.
 *
 * THE CHANNEL RECOVERS (2026-12-02). subscribeRealtime retires a binding on
 * CHANNEL_ERROR / TIMED_OUT and leaves the replacement to its owner; this
 * owner handled SUBSCRIBED only, so after one socket drop notes written on
 * another device stopped arriving until the table was reopened. Recovery is
 * the same route useMasterBusChannel takes: a factory registered with the
 * MasterBus channel health monitor, run through the shared resubscribe
 * backoff. No timer of its own.
 *
 * THE REJOIN IS PROMPT (2026-12-02, round two). The monitor looks every 30
 * seconds, so a lost channel used to stay lost for up to that long. The owner
 * now asks the same shared scheduler for a rejoin as soon as it is told of
 * the loss: at once after the first failure, then 1 s, 2 s, 4 s ... capped at
 * 30 s with jitter (resubscribeDelayMs). It is one scheduler with one pending
 * run, so the monitor's request and the owner's can never both fire; the
 * monitor stays as the backstop, and is the only route while the tab is
 * hidden (it waits for a visible tab, and so does this).
 *
 * A NOTE DELETED ON ANOTHER DEVICE LEAVES THE SEAT LIVE (2026-12-03).
 * player_notes deletes still cannot be subscribed (no RLS on DELETE events).
 * Migration 20261203213645 has the database write one ids-only row to
 * `player_note_removals` when a note is deleted, under the same owner-only
 * RLS, and that table's INSERT and UPDATE events are subscribed here. They
 * ride a SECOND channel (`player-note-removals:<user>`), not a second binding
 * on the notes channel: Supabase registers every postgres_changes binding of
 * a channel in one transaction and refuses the whole set when one table is
 * not on the publication, so a shared channel would take the notes binding
 * down with it wherever the removals table is not installed. The second
 * channel is opened and replaced by the SAME generation, scheduler and
 * factory as the first and owns no recovery of its own: if it alone fails it
 * is let go, reported once, and tried again the next time the notes channel
 * is (re)joined. Until then a note deleted elsewhere leaves the seat on the
 * next read, exactly as before the table existed.
 *
 * THE FIRST JOIN DOES NOT REPEAT THE FIRST READ (2026-12-03). Production edge
 * logs showed about half of all reads of the set arriving in pairs inside two
 * seconds. SUBSCRIBED asked for a read whenever the set was "not loaded", and
 * on a fast link the channel joins while the first read is still in flight,
 * so that read was queued a second time. A read in flight is now left to
 * answer; only if it then FAILS is it repeated once, which is what the
 * "not loaded" branch was for.
 */

import { useEffect, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { masterBus } from '../core/MasterBus';
import {
  createDegradationGate,
  createResubscribeScheduler,
} from '../lib/realtimeDegradationPolicy';
import { isRealtimeTransportLoss, noteRealtimeTransportLoss } from '../lib/realtimeTransportLoss';
import { subscribeRealtime } from '../lib/subscribeRealtime';
import { playerNotesService } from '../services/PlayerNotesService';
import { reportError } from '../utils/errorReporter';

/**
 * How long the feed stays open after its last reader leaves. A table move
 * remounts TablePage (new key) and the new table resolves the signed-in user
 * asynchronously before it asks for the feed; a player walking from one table
 * to the next through the lobby takes longer still. One idle channel for a
 * few minutes costs less than a full re-read per move.
 */
export const NOTE_FEED_LINGER_MS = 5 * 60_000;

/** How long a realtime echo for a note deleted on this device is ignored. */
export const NOTE_DELETE_ECHO_MS = 15_000;

const EMPTY: ReadonlyMap<string, string> = new Map<string, string>();

type Listener = (next: ReadonlyMap<string, string>) => void;

interface Feed {
  current: ReadonlyMap<string, string>;
  /**
   * A read of the whole set has succeeded at least once, so an empty
   * `current` means "no notes" and not "not read yet" (2026-12-03, for
   * usePlayerNoteFeed). Set before the listeners hear the read's result.
   */
  loaded: boolean;
  listeners: Set<Listener>;
  /** A reader arrived: cancel a pending close and retry a read that failed. */
  attach: () => void;
  /** The last reader left: close after the linger unless one returns. */
  release: () => void;
  stop: () => void;
}

const feeds = new Map<string, Feed>();

/** A database timestamp as epoch milliseconds, or null when it is not one. */
function stampOf(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function openFeed(userId: string): Feed {
  const existing = feeds.get(userId);
  if (existing) return existing;

  const feed: Feed = {
    current: EMPTY,
    loaded: false,
    listeners: new Set(),
    attach: () => {},
    release: () => {},
    stop: () => {},
  };
  feeds.set(userId, feed);
  let cancelled = false;

  const publish = (next: ReadonlyMap<string, string>) => {
    feed.current = next;
    for (const listener of feed.listeners) listener(next);
  };
  /* Changes that arrive while a read is in flight. The read may have been
     answered before them, so they are laid over its result rather than lost. */
  let duringRead: Map<string, string | null> | null = null;
  const apply = (targetUserId: string, hasNote: boolean, colorLabel: string) => {
    duringRead?.set(targetUserId, hasNote ? colorLabel : null);
    const prev = feed.current;
    const current = prev.get(targetUserId);
    if (!hasNote && current === undefined) return;
    if (hasNote && current === colorLabel) return;
    const next = new Map(prev);
    if (hasNote) next.set(targetUserId, colorLabel);
    else next.delete(targetUserId);
    publish(next);
  };

  /* One read at a time. A request that arrives during a read is answered by
     one more read after it, however many requests there were. */
  let reading = false;
  let readAgain = false;
  let loaded = false;
  /* The channel joined while the FIRST read was still in flight. That read
     answers for the join; if it fails instead, it is repeated once. */
  let joinedDuringFirstRead = false;
  const load = () => {
    if (cancelled) return;
    if (reading) {
      readAgain = true;
      return;
    }
    reading = true;
    const overlay = new Map<string, string | null>();
    duringRead = overlay;
    void playerNotesService
      .getNotedTargets(userId)
      .then((targets) => {
        if (cancelled) return;
        loaded = true;
        feed.loaded = true;
        for (const [target, color] of overlay) {
          if (color === null) targets.delete(target);
          else targets.set(target, color);
        }
        publish(targets);
      })
      .catch((error) => {
        // A marker is decoration on the felt; a failed read leaves the seats
        // as they were and is reported, never surfaced as a table error. The
        // next reader to attach, or the next rejoin, reads again.
        if (!cancelled) reportError(error, 'usePlayerNoteMarkers.load');
        if (joinedDuringFirstRead && !loaded) readAgain = true;
      })
      .finally(() => {
        reading = false;
        joinedDuringFirstRead = false;
        if (duringRead === overlay) duringRead = null;
        if (readAgain) {
          readAgain = false;
          load();
        }
      });
  };
  load();

  /* A note this device just deleted. The table also stamps the row's
     last_seen_at, and that update's realtime echo can arrive after the
     delete: it would paint the post-it back on a note that no longer exists.
     Echoes for a just-deleted opponent are ignored for a short while; saving
     a note on them again from this device lifts it at once. */
  const removedHereAt = new Map<string, number>();
  /* Ordering a removal against a note row, both from other devices. Both
     stamps are the DATABASE's clock (a note row's created_at, a removal's
     removed_at), so no device clock is compared with another. A note that is
     written again after a delete is a new row with a later created_at. */
  const noteCreatedAt = new Map<string, number>();
  const removedElsewhereAt = new Map<string, number>();
  /* A delete made HERE also writes a removal row, and its broadcast comes
     back to this device. The seat already changed when the delete was
     confirmed, so that one echo is dropped: otherwise a note saved again
     straight after would lose its post-it until its own echo arrived. */
  const deletedHereAt = new Map<string, number>();
  const unsubscribeService = playerNotesService.subscribe((change) => {
    if (cancelled || change.userId !== userId) return;
    if (change.hasNote) {
      removedHereAt.delete(change.targetUserId);
      removedElsewhereAt.delete(change.targetUserId);
    } else {
      const now = Date.now();
      removedHereAt.set(change.targetUserId, now);
      deletedHereAt.set(change.targetUserId, now);
      noteCreatedAt.delete(change.targetUserId);
    }
    apply(change.targetUserId, change.hasNote, change.colorLabel ?? 'none');
  });

  // Other devices: the player's own rows, over the shared socket. One channel
  // per player, subscribed once. INSERT and UPDATE only: Supabase applies RLS
  // to those two and not to DELETE, and the only way to filter deletes would
  // widen the replica identity until a deleted note's text was broadcast to
  // every subscriber. A note deleted elsewhere arrives as a row in
  // player_note_removals instead (the second channel below), and failing
  // that leaves the seat on the next feed open or channel rejoin.
  const channelKey = `player-notes:${userId}`;
  const scope = { schema: 'public', table: 'player_notes', filter: `user_id=eq.${userId}` };
  // Removals: their own channel, the same generation (see the header).
  const removalsKey = `player-note-removals:${userId}`;
  const removalsScope = {
    schema: 'public',
    table: 'player_note_removals',
    filter: `user_id=eq.${userId}`,
  };
  let removalsChannel: RealtimeChannel | null = null;
  let removalsReported = false;
  const releaseRemovals = () => {
    if (removalsChannel) masterBus.removeRegisteredChannel(removalsKey, removalsChannel);
    removalsChannel = null;
  };
  const backoff = createResubscribeScheduler();
  const gate = createDegradationGate();
  let generation = 0;
  let admission: AbortController | null = null;
  let channel: RealtimeChannel | null = null;
  /* True while the live channel may have missed a change: after a failure,
     and on every replacement binding. The first join of a fresh feed has
     nothing to catch up on, and a SUBSCRIBED repeated on a healthy binding
     has missed nothing, so neither reads. */
  let mayHaveMissed = false;

  const subscribeChannel = () => {
    if (cancelled) return;
    const attempt = ++generation;
    if (attempt > 1) mayHaveMissed = true;
    admission?.abort();
    if (channel) masterBus.removeRegisteredChannel(channelKey, channel);
    releaseRemovals();
    admission = new AbortController();
    // A fresh channel after the health monitor (or the release above) evicted
    // the dead one: a retired binding cannot be joined again.
    const bound = masterBus.getOrCreateChannel(channelKey);
    channel = bound;
    const onRow = (payload: { new?: unknown }) => {
      if (cancelled || attempt !== generation) return;
      const row = payload?.new as Record<string, unknown> | null | undefined;
      const target = row?.target_user_id;
      if (typeof target !== 'string' || !target) return;
      const removedAt = removedHereAt.get(target);
      if (removedAt !== undefined) {
        if (Date.now() - removedAt < NOTE_DELETE_ECHO_MS) return;
        removedHereAt.delete(target);
      }
      const createdAt = stampOf(row?.created_at);
      const removedElsewhere = removedElsewhereAt.get(target);
      if (removedElsewhere !== undefined) {
        // A late echo of the row that was since removed on another device
        // (its last_seen_at stamp, say): the removal is the newer fact.
        if (createdAt !== null && createdAt <= removedElsewhere) return;
        removedElsewhereAt.delete(target);
      }
      if (createdAt !== null) noteCreatedAt.set(target, createdAt);
      const color = typeof row?.color_label === 'string' ? (row.color_label as string) : 'none';
      // The row changed somewhere: a cached copy of its text is now old.
      playerNotesService.invalidate(userId, target);
      apply(target, true, color);
    };
    bound.on('postgres_changes', { event: 'INSERT', ...scope }, onRow);
    bound.on('postgres_changes', { event: 'UPDATE', ...scope }, onRow);
    void subscribeRealtime(
      bound,
      (status, error) => {
        if (cancelled || attempt !== generation) return;
        if (status === 'SUBSCRIBED') {
          backoff.noteSubscribed();
          gate.recovered();
          // A rejoin after a loss may have missed changes: re-read once. Also
          // the moment to repeat a first read that failed; one still in
          // flight is left to answer (and repeated once only if it fails).
          if (mayHaveMissed) load();
          else if (!loaded) {
            if (reading) joinedDuringFirstRead = true;
            else load();
          }
          mayHaveMissed = false;
          return;
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          mayHaveMissed = true;
          backoff.noteFailure(attempt);
          rejoinPromptly(attempt);
          // One report per episode; a dropped shared socket is one transport
          // report for the whole page, not one per channel.
          if (!gate.shouldNotify()) return;
          if (isRealtimeTransportLoss(status, error)) {
            noteRealtimeTransportLoss(channelKey, 'usePlayerNoteMarkers.player_notes', error);
          } else {
            reportError(
              error ?? new Error(`Realtime ${status} on player notes`),
              `usePlayerNoteMarkers.${status}`
            );
          }
        }
      },
      admission.signal
    );

    /* The removals leg. Bound after the notes channel so nothing it does can
       reach that one. It never asks for a rejoin and never reads: a loss of
       the shared socket is the notes channel's to report and recover (the
       replacement generation opens both), and a failure of this channel
       alone (the table not installed, a refused join) is let go quietly. */
    const removals = masterBus.getOrCreateChannel(removalsKey);
    removalsChannel = removals;
    const onRemoval = (payload: { new?: unknown }) => {
      if (cancelled || attempt !== generation) return;
      const row = payload?.new as Record<string, unknown> | null | undefined;
      const target = row?.target_user_id;
      if (typeof target !== 'string' || !target) return;
      const deletedHere = deletedHereAt.get(target);
      if (deletedHere !== undefined) {
        deletedHereAt.delete(target);
        if (Date.now() - deletedHere < NOTE_DELETE_ECHO_MS) return;
      }
      const removedAt = stampOf(row?.removed_at);
      const created = noteCreatedAt.get(target);
      // A note written after this removal has already arrived: it stands.
      if (removedAt !== null && created !== undefined && created > removedAt) return;
      if (removedAt !== null) removedElsewhereAt.set(target, removedAt);
      noteCreatedAt.delete(target);
      // The note is gone: a cached copy of its text must not be shown again.
      playerNotesService.invalidate(userId, target);
      apply(target, false, 'none');
    };
    removals.on('postgres_changes', { event: 'INSERT', ...removalsScope }, onRemoval);
    removals.on('postgres_changes', { event: 'UPDATE', ...removalsScope }, onRemoval);
    void subscribeRealtime(
      removals,
      (status, error) => {
        if (cancelled || attempt !== generation) return;
        if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT' && status !== 'CLOSED') return;
        // Out of the registry at once: a dead channel left there is announced
        // as a lost connection by the health monitor every 30 seconds.
        if (removalsChannel === removals) releaseRemovals();
        if (isRealtimeTransportLoss(status, error) || removalsReported) return;
        removalsReported = true;
        reportError(
          error ?? new Error(`Realtime ${status} on player note removals`),
          `usePlayerNoteMarkers.removals.${status}`
        );
      },
      admission.signal
    );
  };
  /* Ask for the replacement now instead of at the monitor's next look. Out of
     the SDK's callback stack first: a CLOSED can be delivered from inside the
     monitor's own eviction, which then calls the factory itself, and a rejoin
     started in the middle of that would have its fresh channel dropped from
     the registry. By the microtask the monitor's rejoin has moved the
     generation on and this request stands down. */
  function rejoinPromptly(failedAttempt: number) {
    queueMicrotask(() => {
      if (cancelled || failedAttempt !== generation) return;
      // A hidden tab's socket is throttled by the OS: leave it to the monitor,
      // which waits for the tab to be visible for the same reason.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      backoff.run(subscribeChannel);
    });
  }
  // Registered before the first join, so a first attempt that dies is
  // recovered too. The monitor evicts the dead channel and calls this.
  masterBus.registerChannelFactory(channelKey, () => backoff.run(subscribeChannel));
  subscribeChannel();

  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  feed.attach = () => {
    if (closeTimer !== null) clearTimeout(closeTimer);
    closeTimer = null;
    if (!loaded && !reading) load();
  };
  feed.release = () => {
    if (cancelled || closeTimer !== null) return;
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (feed.listeners.size === 0) feed.stop();
    }, NOTE_FEED_LINGER_MS);
  };
  feed.stop = () => {
    if (cancelled) return;
    cancelled = true;
    if (closeTimer !== null) clearTimeout(closeTimer);
    closeTimer = null;
    unsubscribeService();
    backoff.cancel();
    admission?.abort();
    masterBus.removeChannelFactory(channelKey);
    if (channel) masterBus.removeRegisteredChannel(channelKey, channel);
    channel = null;
    releaseRemovals();
    if (feeds.get(userId) === feed) feeds.delete(userId);
  };
  return feed;
}

/** Test seam: close every feed now, as if each linger had run out. */
export function __closePlayerNoteFeedsForTests(): void {
  for (const feed of [...feeds.values()]) feed.stop();
}

export function usePlayerNoteMarkers(
  userId: string | null | undefined
): ReadonlyMap<string, string> {
  const [noted, setNoted] = useState<ReadonlyMap<string, string>>(EMPTY);

  useEffect(() => {
    if (!userId || userId === 'guest') {
      setNoted(EMPTY);
      return;
    }
    const feed = openFeed(userId);
    const listener: Listener = (next) => setNoted(next);
    feed.listeners.add(listener);
    feed.attach();
    setNoted(feed.current);
    return () => {
      feed.listeners.delete(listener);
      // The feed outlives its last table for a while: the table that replaces
      // it after a move must find it open, not read the set again.
      if (feed.listeners.size === 0) feed.release();
    };
  }, [userId]);

  return noted;
}

export interface PlayerNoteFeedState {
  /** Opponent id -> colour label, exactly what usePlayerNoteMarkers returns. */
  noted: ReadonlyMap<string, string>;
  /**
   * True once a read of the whole set has succeeded for this viewer. While
   * false, an empty `noted` says nothing: the read is in flight or failed.
   */
  loaded: boolean;
}

const NOT_LOADED: PlayerNoteFeedState = { noted: EMPTY, loaded: false };

/**
 * The same shared feed as usePlayerNoteMarkers, with whether it has been read
 * (2026-12-03). For a reader that must tell "this viewer has no notes" from
 * "not known yet": the opponent menu's first-use hint, which until this date
 * made a read of its own on every mount. It opens no second feed and makes no
 * read: one feed per signed-in viewer serves both hooks.
 */
export function usePlayerNoteFeed(userId: string | null | undefined): PlayerNoteFeedState {
  const [state, setState] = useState<{ userId: string | null; value: PlayerNoteFeedState }>({
    userId: null,
    value: NOT_LOADED,
  });

  useEffect(() => {
    if (!userId || userId === 'guest') {
      setState({ userId: null, value: NOT_LOADED });
      return;
    }
    const feed = openFeed(userId);
    const read = () => setState({ userId, value: { noted: feed.current, loaded: feed.loaded } });
    const listener: Listener = () => read();
    feed.listeners.add(listener);
    feed.attach();
    read();
    return () => {
      feed.listeners.delete(listener);
      if (feed.listeners.size === 0) feed.release();
    };
  }, [userId]);

  // Never another viewer's answer for the render between an account switch
  // and its effect.
  return userId && state.userId === userId ? state.value : NOT_LOADED;
}

export default usePlayerNoteMarkers;
