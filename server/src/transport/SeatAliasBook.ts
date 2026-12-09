/**
 * ONE OPAQUE IDENTITY PER SEAT AT AN ANONYMOUS TABLE (2026-12-08, review F4.3).
 *
 * At a table created with `tables.is_anonymous` the engine scrubbed each
 * seat's name, picture and cosmetics, and still published every seat's real
 * account id (`user_id`, `current_player`, `winner_ids`, `action_history`,
 * `disconnect_states`, every event that names a player). Any signed-in client
 * can turn an account id into a username, so the table was anonymous on the
 * felt and named on the wire.
 *
 * The engine keeps using real ids everywhere inside (money, stats, rakeback,
 * the stored hand). This book is applied at the one place a table's frames
 * leave the process (TableStateHub's send, and GET /state): every account id
 * the table knows is replaced, in the serialized frame, by an alias minted
 * for this table by this engine process. The one exception is the viewer's
 * own id, which the viewer already holds and the client needs to find its
 * own seat. The replacement is a one-to-one renaming of whole id values, so
 * a JSON Patch computed on the real state stays correct on the renamed one.
 *
 * An alias is a random UUID: the client keeps keying seats on `user_id`
 * unchanged, and any lookup it makes with an alias (a profile, a note, a
 * stat) finds nothing. It is minted with no input from the account, so it
 * cannot be reversed, and it differs per table and per engine process, so it
 * cannot be joined across tables.
 *
 * Uniform for every seat: nothing here reads whether a seat is a horse
 * (CLAUDE.md 10.5). Only UUID-shaped ids are renamed; every account id is one
 * (`profiles.id`), and a whole-token match is what makes the text
 * replacement exact.
 */
import { randomUUID } from 'node:crypto';
import { anonymousSeatName } from '../engine/presentation/anonymousSeat.js';

const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_ANYWHERE = new RegExp(UUID_SOURCE, 'gi');
const UUID_WHOLE = new RegExp(`^${UUID_SOURCE}$`, 'i');

/** A key whose value names an account: user_id, userId, player_id, winner_ids, current_player ... */
const ACCOUNT_KEY = /user|player|winner|eligible/i;
/** Maps the engine publishes keyed BY account id. */
const ACCOUNT_KEYED_MAP = /^(disconnect_states|discard_deadlines)$/;

export class SeatAliasBook {
  private readonly aliasById = new Map<string, string>();
  private lastIn: string | null = null;
  private lastOut = '';

  /** True once the owning engine said so itself; an inferred book is dropped with its room. */
  declared = false;

  get size(): number {
    return this.aliasById.size;
  }

  /** Make sure this account has an alias. Anything that is not a UUID is ignored. */
  register(userId: unknown): void {
    if (typeof userId !== 'string' || !UUID_WHOLE.test(userId)) return;
    const id = userId.toLowerCase();
    if (this.aliasById.has(id)) return;
    this.aliasById.set(id, randomUUID());
    this.lastIn = null;
  }

  /** The alias other viewers see for this account, or null when the table never knew it. */
  aliasOf(userId: string): string | null {
    return this.aliasById.get(String(userId).toLowerCase()) ?? null;
  }

  /**
   * Register every account id a payload names, before the payload is sent.
   * The engine registers its roster itself; this is the second net, for an
   * id that reaches a frame before it reaches the roster (a seat arrival, a
   * player named by an event after leaving).
   */
  learn(value: unknown, underAccountKey = false, depth = 0): void {
    if (depth > 8 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      if (underAccountKey) this.register(value);
      return;
    }
    if (typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) this.learn(item, underAccountKey, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (ACCOUNT_KEYED_MAP.test(key) && child && typeof child === 'object') {
        for (const mapKey of Object.keys(child as Record<string, unknown>)) this.register(mapKey);
      }
      this.learn(child, ACCOUNT_KEY.test(key), depth + 1);
    }
  }

  /** The frame with every known account id renamed: what a viewer with no seat receives. */
  publicText(json: string): string {
    if (this.aliasById.size === 0) return json;
    if (json === this.lastIn) return this.lastOut;
    const out = json.replace(
      UUID_ANYWHERE,
      (match) => this.aliasById.get(match.toLowerCase()) ?? match
    );
    this.lastIn = json;
    this.lastOut = out;
    return out;
  }

  /** The frame for one viewer: everyone renamed except the viewer's own id. */
  viewerText(json: string, viewerId: string | null | undefined): string {
    const shared = this.publicText(json);
    if (!viewerId) return shared;
    const own = this.aliasById.get(viewerId.toLowerCase());
    if (!own || !shared.includes(own)) return shared;
    return shared.split(own).join(viewerId);
  }
}

const NAME_KEY =
  /^(username|user_name|display_name|displayName|player_name|playerName|winner_name|winnerName|nickname)$/;
const FACE_KEY = /^(avatar_url|avatarUrl|avatar|equipped_frame|equipped_aura)$/;

/**
 * An event at an anonymous table names nobody (review F4.3). The state payload
 * is scrubbed where it is built (`seatIdentity`); events are built in dozens of
 * places and several carried the real username (`all_in_equity`, the insurance
 * preview). This returns a copy in which every name field reads
 * `Player <seat>` (from the same object's seat, when it has one) and every
 * picture or cosmetic field is empty. The caller's object is never changed.
 */
export function withoutSeatNames<T>(value: T, depth = 0): T {
  if (value === null || typeof value !== 'object' || depth > 8) return value;
  if (Array.isArray(value)) {
    return value.map((item) => withoutSeatNames(item, depth + 1)) as unknown as T;
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(source)) {
    if (NAME_KEY.test(key) && (typeof child === 'string' || child === null)) {
      out[key] = anonymousSeatName((source.seat ?? source.seat_number) as number | undefined);
    } else if (FACE_KEY.test(key) && typeof child === 'string') {
      out[key] = '';
    } else {
      out[key] = withoutSeatNames(child, depth + 1);
    }
  }
  return out as T;
}
