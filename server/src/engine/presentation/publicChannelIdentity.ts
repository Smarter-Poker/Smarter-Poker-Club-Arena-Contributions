/**
 * WHO A FRAME ON THE PUBLIC `table:<id>` CHANNEL NAMES (2026-12-09, review E2).
 *
 * `table:<id>` is a public Supabase Realtime channel: any signed-in client can
 * subscribe to any table's topic. At a table created with `tables.is_anonymous`
 * the engine's own frames go through the per-table alias book
 * (transport/SeatAliasBook.ts), but two senders bypass the hub and write
 * straight onto that channel from the engine:
 *
 *   - `time_bank_activated` (services/timeBankBroadcast.ts) carried the
 *     acting player's account id as `player_id`;
 *   - a horse's throwable or reaction (services/HorseTableGestures.ts)
 *     carried the horse's account id as `sender`.
 *
 * Both now pass through this file. At an ordinary table nothing changes: the
 * account id is already public there (every seat's `user_id` is in the state
 * every viewer receives, beside the player's name). At an anonymous table, or
 * whenever the engine cannot tell (no table row loaded), no account id goes out.
 *
 * Horses are players (CLAUDE.md 10.5): nothing here reads whether a seat is a
 * horse. A horse's gesture gets exactly the browser's rule
 * (`src/services/RoomService.ts` `wireSender`): the account id only at a
 * table known not to be anonymous, otherwise `ANONYMOUS_SENDER`.
 */

/**
 * The `sender` on a table broadcast that may not say who sent it. The same
 * literal as the browser's `ANONYMOUS_SENDER` in src/services/RoomService.ts;
 * `publicChannelIdentity.test.ts` reads both and fails if they drift.
 */
export const ANONYMOUS_SENDER = 'anonymous';

/**
 * True unless the engine positively knows this table is not anonymous. A
 * missing table row is "could not tell", which never reads as "may name".
 */
export function tableMayHideIdentity(
  tableInfo: { is_anonymous?: boolean | null } | null | undefined
): boolean {
  if (!tableInfo) return true;
  return tableInfo.is_anonymous === true;
}

/** The `sender` a table broadcast carries: the account id only where the table names its players. */
export function publicChannelSender(accountId: string, anonymous: boolean): string {
  return anonymous ? ANONYMOUS_SENDER : accountId;
}

/**
 * The `time_bank_activated` payload for the public channel.
 *
 * Ordinary table: returned exactly as given (same object).
 * Anonymous table: `player_id` becomes the per-table alias every other viewer
 * already sees for that seat in the engine's state (so a client that keys a
 * seat on `user_id` still finds it), or is dropped when no alias exists; the
 * seat is added, so the acting player's own client recognises its activation
 * by seat; and `anonymous: true` says the id is not an account id.
 */
export function timeBankActivationForPublicChannel<T extends { player_id?: unknown }>(
  payload: T,
  privacy: { anonymous: boolean; alias: string | null; seat: number | null | undefined }
): T | (Omit<T, 'player_id'> & { player_id?: string; seat?: number; anonymous: true }) {
  if (!privacy.anonymous) return payload;
  const { player_id: _accountId, ...rest } = payload;
  void _accountId;
  const seat = Number(privacy.seat);
  return {
    ...rest,
    ...(privacy.alias ? { player_id: privacy.alias } : {}),
    ...(Number.isFinite(seat) && seat > 0 ? { seat } : {}),
    anonymous: true as const,
  };
}
