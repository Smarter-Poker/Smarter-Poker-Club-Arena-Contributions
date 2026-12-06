/**
 * THE SMARTER HUD CONVERSION FUNNEL: the client's recorder (lane 3, 2026-12-05).
 *
 * Five steps, written to public.player_hud_funnel_events (migration 20261205234135) as the player reaches
 * them. The database keeps ONE row per account for each one-time step (UNIQUE user_id, dedupe_key), so a
 * second tab, a second device or a retry cannot count a player twice; this module also remembers, for the
 * page's life, what it has already sent, so it does not ask twice.
 *
 *   trial_started       the first table packet the engine answered with access 'trial' (hands left > 0)
 *   first_sheet_opened  the first player sheet opened, trial or VIP
 *   trial_completed     the trial ran out: 'trial' with 0 hands left, or 'trial' then 'locked' at one table
 *   vip_access_seen     the first table packet answered with access 'vip'
 *   vip_sheet_open      a VIP opened a player sheet (at most one row per table per hand)
 *
 * "VIP purchased after trial" is never sent from here: the client does not see a purchase. The summary
 * in docs/player-hud/MEASUREMENT.md derives it from the purchase records after the trial_started row.
 *
 * A record is a best effort that never interrupts play: nothing here throws, toasts or retries in a loop.
 * A write that fails is forgotten and may be sent again the next time the step is reached; a duplicate
 * (23505) means it is already recorded. No timer, no cron, nothing reads these rows back to the player.
 */
import type { PlayerHudAccess } from './playerHudTypes';

export type HudFunnelEvent =
  | 'trial_started'
  | 'first_sheet_opened'
  | 'trial_completed'
  | 'vip_access_seen'
  | 'vip_sheet_open';

export const HUD_FUNNEL_ONCE_PER_ACCOUNT: readonly HudFunnelEvent[] = [
  'trial_started',
  'first_sheet_opened',
  'trial_completed',
  'vip_access_seen',
];

export interface HudFunnelRow {
  user_id: string;
  event: HudFunnelEvent;
  dedupe_key: string;
  access: 'vip' | 'trial' | null;
  table_id: string | null;
}

/** Inserts one row; resolves with the Postgres error code, or null on success. Never rejects. */
export type HudFunnelInsert = (row: HudFunnelRow) => Promise<string | null>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function supabaseInsert(row: HudFunnelRow): Promise<string | null> {
  try {
    const { supabase } = await import('../../lib/supabase');
    const { error } = await supabase.from('player_hud_funnel_events').insert(row);
    return error ? (error.code ?? 'error') : null;
  } catch {
    return 'error';
  }
}

let insertImpl: HudFunnelInsert = supabaseInsert;
/** Keys already recorded (or in flight) on this page, per account. */
const sent = new Set<string>();

/** The dedupe key the table enforces for a step. */
export function hudFunnelDedupeKey(
  event: HudFunnelEvent,
  scope: { tableId?: string | null; handNumber?: number | null } = {}
): string {
  if (event !== 'vip_sheet_open') return event;
  const hand =
    typeof scope.handNumber === 'number' && Number.isFinite(scope.handNumber)
      ? String(scope.handNumber)
      : 'x';
  return `vip_sheet_open:${scope.tableId ?? 'x'}:${hand}`.slice(0, 120);
}

/**
 * Record one step for the signed-in viewer. Returns the promise of the write (tests await it); callers
 * in the UI ignore it.
 */
export function recordHudFunnelEvent(
  viewerId: string | null | undefined,
  event: HudFunnelEvent,
  detail: {
    access?: PlayerHudAccess | null;
    tableId?: string | null;
    handNumber?: number | null;
  } = {}
): Promise<void> {
  if (!viewerId || !UUID.test(viewerId)) return Promise.resolve();
  const dedupeKey = hudFunnelDedupeKey(event, detail);
  const memo = `${viewerId}:${dedupeKey}`;
  if (sent.has(memo)) return Promise.resolve();
  sent.add(memo);
  const access = detail.access === 'vip' || detail.access === 'trial' ? detail.access : null;
  const tableId = detail.tableId && UUID.test(detail.tableId) ? detail.tableId : null;
  return insertImpl({
    user_id: viewerId,
    event,
    dedupe_key: dedupeKey,
    access,
    table_id: tableId,
  }).then((code) => {
    // Recorded, or already recorded: keep the memo. Anything else: forget it so a later step may retry.
    if (code !== null && code !== '23505') sent.delete(memo);
  });
}

/**
 * The steps a change of table view reaches. `previous` is the access the same table showed before this
 * view (null at first sight). Pure, so the rule is tested without a table.
 */
export function hudFunnelStepsForView(
  previous: PlayerHudAccess | null,
  current: PlayerHudAccess | null,
  trialHandsLeft: number | null
): HudFunnelEvent[] {
  const steps: HudFunnelEvent[] = [];
  if (current === 'trial' && (trialHandsLeft === null || trialHandsLeft > 0)) {
    steps.push('trial_started');
  }
  if (
    (current === 'trial' && trialHandsLeft === 0) ||
    (previous === 'trial' && current === 'locked')
  ) {
    steps.push('trial_completed');
  }
  if (current === 'vip') steps.push('vip_access_seen');
  return steps;
}

/** The steps opening a player sheet reaches. */
export function hudFunnelStepsForSheet(access: PlayerHudAccess | null): HudFunnelEvent[] {
  if (access === 'vip') return ['first_sheet_opened', 'vip_sheet_open'];
  if (access === 'trial') return ['first_sheet_opened'];
  return [];
}

/** Test seam: forget what was sent and stand in the writer. */
export function __resetHudFunnelForTests(insert?: HudFunnelInsert): void {
  sent.clear();
  insertImpl = insert ?? supabaseInsert;
}
