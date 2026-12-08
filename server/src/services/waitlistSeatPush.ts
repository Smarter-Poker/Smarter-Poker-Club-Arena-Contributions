/**
 * High-priority push notification helper for `waitlist_seat_open` offers.
 *
 * Fire-and-forget, never throws or delays offer delivery if push credentials
 * are absent or the player is a horse. Builds a Title-Cased push payload with
 * deep-link URL `/hub/club-arena/table/<table_id>?buyin=1` and dispatches it
 * through the configured self-hosted push relay endpoint.
 */

import { supabase } from './supabase/client.js';
import { reportError } from './errorReporter.js';

const PUSH_TIMEOUT_MS = 5_000;
const DEFAULT_HOLD_SECONDS = 60;
const DEFAULT_PUSH_DISPATCH_URL = 'https://smarter.poker/api/notifications/send';

export interface WaitlistSeatPushInput {
  tableId: string;
  tableName?: string | null;
  holdSeconds?: number | null;
  notificationId?: string | null;
  /** Optional explicit override; when omitted, `profiles.is_horse` is checked. */
  isHorse?: boolean;
}

export interface WaitlistSeatPushPayload {
  type: 'waitlist_seat_open';
  priority: 'high';
  title: string;
  body: string;
  url: string;
  data: {
    type: 'waitlist_seat_open';
    table_id: string;
    url: string;
    notification_id: string | null;
    hold_expires_in_seconds: number;
  };
}

export interface WaitlistSeatPushResult {
  sent: boolean;
  reason?: string;
  url?: string;
}

export interface WaitlistSeatPushDeps {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  isHorseUser?: (userId: string) => Promise<boolean>;
}

/** Build the table buy-in deep-link URL for a waitlist seat offer. */
export function buildWaitlistSeatDeepLink(tableId: string): string {
  return `/hub/club-arena/table/${encodeURIComponent(tableId)}?buyin=1`;
}

/** Build the Title-Cased, high-priority push payload for a seat offer. */
export function buildWaitlistSeatOpenPushPayload(
  opts: WaitlistSeatPushInput
): WaitlistSeatPushPayload {
  const cleanName = typeof opts.tableName === 'string' ? opts.tableName.trim() : '';
  const displayTable = cleanName || 'Your Waitlisted Table';
  const rawHold = Number(opts.holdSeconds);
  const holdSeconds =
    Number.isFinite(rawHold) && rawHold > 0 ? Math.round(rawHold) : DEFAULT_HOLD_SECONDS;
  const url = buildWaitlistSeatDeepLink(opts.tableId);

  return {
    type: 'waitlist_seat_open',
    priority: 'high',
    title: cleanName ? `Seat Open: ${cleanName}` : 'Seat Open',
    body: `Your Seat At ${displayTable} Is Held For ${holdSeconds} Seconds. Tap To Sit Down Now.`,
    url,
    data: {
      type: 'waitlist_seat_open',
      table_id: opts.tableId,
      url,
      notification_id: opts.notificationId ?? null,
      hold_expires_in_seconds: holdSeconds,
    },
  };
}

async function defaultIsHorseUser(userId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('profiles')
    .select('is_horse')
    .eq('id', userId)
    .maybeSingle();
  if (error) return false;
  return (data as { is_horse?: boolean | null } | null)?.is_horse === true;
}

function resolvePushConfig(env: Record<string, string | undefined>): {
  url: string;
  secret: string;
} | null {
  const secret =
    env.PUSH_DISPATCH_SECRET?.trim() ||
    env.INTERNAL_PUSH_SECRET?.trim() ||
    env.PUSH_WEBHOOK_SECRET?.trim() ||
    '';
  if (!secret) return null;
  const url =
    env.PUSH_DISPATCH_URL?.trim() || env.WORLD_HUB_PUSH_URL?.trim() || DEFAULT_PUSH_DISPATCH_URL;
  return { url, secret };
}

/**
 * Resolve horse guard + credentials and dispatch a high-priority waitlist push.
 * Exported for unit tests; production call sites should use `pushWaitlistSeatOpen`.
 */
export async function pushWaitlistSeatOpenNow(
  userId: string,
  opts: WaitlistSeatPushInput,
  deps: WaitlistSeatPushDeps = {}
): Promise<WaitlistSeatPushResult> {
  if (!userId || userId === 'undefined' || !opts.tableId || opts.tableId === 'undefined') {
    return { sent: false, reason: 'invalid_input' };
  }

  const env = deps.env ?? process.env;
  const config = resolvePushConfig(env);
  if (!config) {
    return { sent: false, reason: 'credentials_absent' };
  }

  const isHorse =
    opts.isHorse !== undefined
      ? opts.isHorse
      : await (deps.isHorseUser ?? defaultIsHorseUser)(userId);
  if (isHorse) {
    return { sent: false, reason: 'horse_skipped' };
  }

  const payload = buildWaitlistSeatOpenPushPayload(opts);
  const fetchFn = deps.fetchImpl ?? fetch;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), PUSH_TIMEOUT_MS);
  try {
    const response = await fetchFn(config.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.secret}`,
        'x-push-secret': config.secret,
      },
      body: JSON.stringify({
        userId,
        type: payload.type,
        priority: payload.priority,
        title: payload.title,
        body: payload.body,
        url: payload.url,
        data: payload.data,
      }),
      signal: ctl.signal,
    });
    if (!response.ok) {
      return { sent: false, reason: `http_${response.status}`, url: payload.url };
    }
    return { sent: true, url: payload.url };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fire-and-forget call site wrapper: never awaited, never throws or delays
 * offer delivery.
 */
export function pushWaitlistSeatOpen(userId: string, opts: WaitlistSeatPushInput): void {
  void pushWaitlistSeatOpenNow(userId, opts).catch((err) =>
    reportError(err, 'waitlistSeatPush.push_failed', { userId, tableId: opts.tableId })
  );
}
