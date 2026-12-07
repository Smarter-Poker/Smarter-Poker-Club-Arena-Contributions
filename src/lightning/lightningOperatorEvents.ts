import { engineChannelClient } from '../services/EngineStateClient';
import { realtimeChannelService } from '../services/RealtimeChannelService';

/**
 * ROUTINE HAND EVENTS SHARE ONE DASHBOARD READ (2026-12-07).
 *
 * Every hand of a Lightning game writes several cluster events (the hand is
 * created, its table instance is created and started, each fold, the
 * settlement), and each one used to wake a full dashboard snapshot read:
 * twenty routine events, twenty reads of the same snapshot. A read returns the
 * whole current snapshot, so one read after a burst shows everything the
 * twenty would have shown.
 *
 * The first routine event still wakes a read at once. Further routine events
 * inside the window that follows are answered by one read when the window
 * closes. Anything else is never held: a reconnect, a resync, an operator
 * control, a mode change, a player joining or leaving, and any kind this list
 * does not name all wake a read immediately, and that read also answers
 * whatever routine events were waiting.
 */
export const LIGHTNING_OPERATOR_ROUTINE_WINDOW_MS = 1_000;

/** The per-hand kinds. A kind that is not listed here is never held. */
export const LIGHTNING_OPERATOR_ROUTINE_KINDS: ReadonlySet<string> = new Set([
  'hand_created',
  'instance_created',
  'instance_started',
  'fast_fold',
  'normal_fold',
  'hand_settled',
]);

/** Only the authenticated engine channel wakes a read. Each RPC still gates
 * its own result; a club event carries no private ledger payload. */
export function watchLightningOperator(
  clubId: string | null,
  clusterId: string | null,
  onChange: () => void
): () => void {
  if (!clubId) return () => undefined;
  let stopped = false;
  /** Open while the window after a read is running. */
  let windowTimer: ReturnType<typeof setTimeout> | null = null;
  /** A routine event arrived inside the window and has not been read for yet. */
  let waiting = false;
  const closeWindow = () => {
    if (windowTimer) clearTimeout(windowTimer);
    windowTimer = null;
    waiting = false;
  };
  const openWindow = () => {
    windowTimer = setTimeout(() => {
      windowTimer = null;
      if (stopped || !waiting) return;
      waiting = false;
      openWindow();
      onChange();
    }, LIGHTNING_OPERATOR_ROUTINE_WINDOW_MS);
  };
  const now = () => {
    // This read answers anything that was waiting.
    closeWindow();
    onChange();
  };
  const routine = () => {
    if (windowTimer) {
      waiting = true;
      return;
    }
    openWindow();
    onChange();
  };
  const unClub = realtimeChannelService.subscribeToClub(
    clubId,
    '',
    { id: '', displayName: '', playerNumber: 0, avatarUrl: '', status: 'online' },
    {
      onEvent: (event) => {
        if (stopped) return;
        const e = event as unknown as { type: string; clusterId?: string; kind?: unknown };
        if (e.type === 'lightning_operator_resync') now();
        else if (
          e.type === 'lightning_operator_changed' &&
          (!clusterId || e.clusterId === clusterId)
        ) {
          if (typeof e.kind === 'string' && LIGHTNING_OPERATOR_ROUTINE_KINDS.has(e.kind)) routine();
          else now();
        }
      },
    }
  );
  const unStatus = engineChannelClient.onStatusChange((status) => {
    if (!stopped && status === 'connected') now();
  });
  return () => {
    stopped = true;
    closeWindow();
    unClub();
    unStatus();
  };
}
