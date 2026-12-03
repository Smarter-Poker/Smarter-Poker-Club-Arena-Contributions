/**
 * ONE NAME FOR A SEAT AT AN ANONYMOUS TABLE (2026-12-02).
 *
 * At a table created with `tables.is_anonymous` nobody's name is shown: the
 * live serializers publish every seat as `Player <seat>` with no avatar,
 * frame or aura (`ServerTableEngine.seatIdentity`, and the Lightning host's
 * own `seatIdentity`). This file is the single definition of that name, so
 * the felt and the stored hand cannot drift apart.
 *
 * Until this date the stored hand did drift: `hand_history.players[]` kept
 * each player's REAL username (logHandHistory, LightningHandHost.handRow), so
 * the archive, every RPC returning the raw row and the clip renderer could
 * read who the "anonymous" seats were. `anonymousHandRoster` is what both
 * writers now pass the roster through.
 *
 * `userId` is never touched: money, stats, rakeback, VIP, integrity and the
 * hand_history RLS policy (`players @> [{userId}]`) all key on it. A user id
 * is not a name on screen. Uniform for every seat; horses are players and
 * nothing here reads whether a seat is a horse (CLAUDE.md 10.5).
 */

/** The name a seat carries at an anonymous table. Seat 0 or unknown is `Player`. */
export function anonymousSeatName(seat: number | null | undefined): string {
  const n = Number(seat);
  return Number.isFinite(n) && n > 0 ? `Player ${n}` : 'Player';
}

/**
 * The stored roster for a hand. At an ordinary table it is returned exactly as
 * given (same array, byte-identical row). At an anonymous table every entry's
 * `username` becomes `anonymousSeatName(seat)` and the entry carries
 * `anonymous: true`: the hand's own stamp, so a reader never needs the
 * `tables` row (which can be deleted, hidden by RLS or switched back later).
 * The stamp lives on the entries because `players` is the one jsonb column
 * every hand writes, so no schema change is needed.
 */
export function anonymousHandRoster<T extends { seat: number; username: string }>(
  players: T[],
  anonymous: boolean
): T[] {
  if (!anonymous) return players;
  return players.map((p) => ({ ...p, username: anonymousSeatName(p.seat), anonymous: true }));
}

/** True when a stored hand row carries the anonymous stamp on its roster. */
export function storedHandIsAnonymous(row: { players?: unknown } | null | undefined): boolean {
  const players = row?.players;
  return (
    Array.isArray(players) &&
    players.some(
      (p) => !!p && typeof p === 'object' && (p as { anonymous?: unknown }).anonymous === true
    )
  );
}
