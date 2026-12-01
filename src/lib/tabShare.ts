/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  ONE TAB READS, EVERY TAB OF THE SAME ACCOUNT KNOWS (2026-12-01)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Measured 2026-12-01: with several Club Arena tabs open, EACH tab asked
 * `ca_club_live_seats` and `fn_profile_presence` about once a minute, so the
 * cost of the two live watchers grew with every tab a person kept open. The
 * answers are the same in every tab of the same account, so a tab that has
 * just read sends its answer here and the others may stand on it instead of
 * asking again (src/lib/clubLiveSeats.ts, src/lib/profilePresence.ts).
 *
 * This adds no timer, no polling and no watcher: it only lets a read that
 * was already due be skipped when another tab answered it moments ago.
 *
 * - Each watcher has its own channel name, never the master bus.
 * - An answer belongs to the account that read it. It is checked before and
 *   after the read, on receipt and on use; another account's answer is never
 *   shown.
 * - Without BroadcastChannel (or if it cannot be opened) every helper here
 *   answers "nothing shared", and every tab reads exactly as before.
 */
import { useUserStore } from '../stores/useUserStore';

/** Dedicated channel for `ca_club_live_seats` answers. */
export const LIVE_SEATS_TAB_CHANNEL = 'club-arena-live-seats-v1';
/** Dedicated channel for `fn_profile_presence` answers. */
export const PRESENCE_TAB_CHANNEL = 'club-arena-presence-v1';

export interface TabChannel {
  post(message: unknown): void;
  close(): void;
}

/**
 * Open a same-origin channel to this browser's other tabs. `onMessage` gets
 * every message another tab posts (never this tab's own). Null when the
 * browser has no BroadcastChannel or it cannot be opened.
 */
export function openTabChannel(
  name: string,
  onMessage: (data: unknown) => void
): TabChannel | null {
  const Ctor = (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
  if (typeof Ctor !== 'function') return null;
  let channel: BroadcastChannel;
  try {
    channel = new Ctor(name);
  } catch {
    return null;
  }
  let open = true;
  channel.onmessage = (event: MessageEvent) => {
    if (open) onMessage(event.data);
  };
  return {
    post(message: unknown) {
      if (!open) return;
      try {
        channel.postMessage(message);
      } catch {
        /* An answer that cannot be sent leaves the other tabs reading. */
      }
    },
    close() {
      if (!open) return;
      open = false;
      channel.onmessage = null;
      try {
        channel.close();
      } catch {
        /* already closed */
      }
    },
  };
}

/** The signed-in account this tab reads as, or null when nobody is. */
export function readingViewerId(): string | null {
  const id = useUserStore.getState().user?.id;
  return typeof id === 'string' && id ? id : null;
}

/**
 * True when an answer read at `readAt` (ms epoch, the read's start) is younger
 * than one read interval, so a read due now may stand on it. An answer stamped
 * in the future (a skewed clock) is not trusted.
 */
export function sharedAnswerIsFresh(readAt: number, intervalMs: number): boolean {
  if (!Number.isFinite(readAt)) return false;
  const age = Date.now() - readAt;
  return age >= 0 && age < intervalMs;
}
