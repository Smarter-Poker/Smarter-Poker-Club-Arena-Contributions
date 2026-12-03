/**
 * A HAND FROM AN ANONYMOUS TABLE STAYS ANONYMOUS IN REVIEW (2026-12-02).
 *
 * At a table created with `tables.is_anonymous`, the engine publishes every
 * seat as `Player <seat>` with no avatar, frame or aura (`seatIdentity` in
 * server/src/engine/ServerTableEngine.ts). The archive undid that: the
 * `hand_history` row stores each player's real username, and
 * HandHistoryService then resolved the current arena name and avatar from
 * `profiles` on top of it, so Previous Hand, the Hand History page, the
 * replayer, every share built from them and the tracker export printed who
 * the "anonymous" seats were.
 *
 * This file is the one definition of what an anonymous hand may carry. A
 * reader of a stored hand passes the row through `anonymiseHandRow` BEFORE it
 * builds anything from it, so no name reaches a model in the first place.
 *
 * `userId` is kept, exactly as the live table keeps `user_id`: the surfaces
 * key the viewer's own row, the winners and the reveals off it. A user id is
 * not a name on screen. Anything that would turn one back into an identity
 * (a note marker, an avatar lookup, a profile link) reads the hand's
 * anonymous flag and stays off.
 */

/** The name a seat carries at an anonymous table, as the engine writes it. */
export function anonymousSeatName(seat: unknown): string {
  const n = Number(seat);
  return Number.isFinite(n) && n > 0 ? `Player ${n}` : 'Player';
}

/** True for a name `anonymousSeatName` could have produced. */
export function isAnonymousSeatName(name: unknown): boolean {
  return typeof name === 'string' && /^Player( \d+)?$/.test(name.trim());
}

/* Every identity field a stored or relayed player entry has been seen to
   carry. The name is replaced; the rest are removed. */
const IDENTITY_ART_KEYS = [
  'avatar_url',
  'avatarUrl',
  'avatar',
  'equipped_frame',
  'equipped_aura',
  'frame',
  'aura',
  'playerNumber',
  'player_number',
] as const;

/**
 * The same `hand_history` row with every player's identity scrubbed: the name
 * becomes the seat name and any art is dropped. The row is copied, never
 * mutated, and everything that is not identity (seat, stack, cards, user id)
 * is untouched.
 */
export function anonymiseHandRow<T>(row: T): T {
  if (!row || typeof row !== 'object') return row;
  const source = row as Record<string, unknown>;
  if (!Array.isArray(source.players)) return row;
  const players = source.players.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    const scrubbed: Record<string, unknown> = { ...(entry as Record<string, unknown>) };
    for (const key of IDENTITY_ART_KEYS) delete scrubbed[key];
    scrubbed.username = anonymousSeatName(scrubbed.seat);
    return scrubbed;
  });
  return { ...source, players } as T;
}

/**
 * Which of these tables are anonymous, from rows of `tables` that selected
 * `id, is_anonymous`. A table the read did not return is absent from the
 * set: the caller decides what "could not tell" means for it.
 */
export function anonymousTableIdsFrom(rows: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    const r = row as { id?: unknown; is_anonymous?: unknown } | null;
    if (r && r.id && r.is_anonymous === true) out.add(String(r.id));
  }
  return out;
}
