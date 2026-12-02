/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  WHO OF THIS CLUB IS AT A TABLE RIGHT NOW (2026-11-12)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan, 2026-11-12, Player Management: Active Now puts "the players that are
 * on a table at the top, and just online watching under the live players",
 * the order should move as it happens, and the row should say which table.
 *
 * The roster RPC answers is_seated once, at read time. A seat is taken or
 * left with no roster row change, and table_seats is not published to
 * Realtime (14.5M writes; see GlobalWaitlistListener), so the live answer is
 * READ, the same way presence is: every open roster asks this once a minute
 * while the tab is visible, on the same PRESENCE_RECHECK_MS clock the
 * presence watcher uses, and never re-reads the roster for it. That keeps
 * Dan's 2026-10-25 ruling ("once every 180 seconds is fine, nothing sooner")
 * for the roster read itself: a seat answer is a presence answer, not a
 * roster refresh.
 *
 * What counts as "at a table" is exactly what ca_club_roster_rows counts: an
 * open seat (left_at null) on a waiting or running table, where either the
 * seat is stamped with this club or the table belongs to this club. Deleted
 * tables are skipped. The answer comes from `ca_club_live_seats`, the roster's
 * own door, and carries the player's public profile so the Live Now strip
 * can print every seated member of the club, including the ones beyond the
 * loaded roster page.
 *
 * ONE READ ACROSS TABS (2026-12-01). Every completed read is sent to this
 * account's other tabs (src/lib/tabShare.ts). A scheduled read (the first
 * watcher, the minute clock, the tab coming back) stands on another tab's
 * answer for the same account and club when that answer is younger than
 * PRESENCE_RECHECK_MS; an explicit recheckClubLiveSeats always asks the
 * server. A hidden tab takes what it hears but never reads.
 */
import { supabase } from './supabase';
import { PRESENCE_RECHECK_MS } from './profilePresence';
import { reportError } from '../utils/errorReporter';
import {
  LIVE_SEATS_TAB_CHANNEL,
  openTabChannel,
  readingViewerId,
  sharedAnswerIsFresh,
  type TabChannel,
} from './tabShare';

export interface LiveSeat {
  user_id: string;
  table_id: string;
  tournament_id: string | null;
  name: string;
  stakes: string;
  is_tournament: boolean;
  alias: string;
  username: string;
  avatar_url: string | null;
}

/** One row of public.ca_club_live_seats. */
type LiveSeatRow = {
  user_id: string;
  table_id: string;
  tournament_id: string | null;
  name: string | null;
  stakes: string | null;
  is_tournament: boolean | null;
  alias: string | null;
  username: string | null;
  avatar_url: string | null;
  joined_at: string | null;
};

/** The one door, `ca_club_live_seats(p_club_id)`, shared with the roster. */
export const LIVE_SEATS_RPC = 'ca_club_live_seats';

function toSeat(row: LiveSeatRow): LiveSeat | null {
  if (!row.user_id || !row.table_id) return null;
  return {
    user_id: row.user_id,
    table_id: row.table_id,
    tournament_id: row.tournament_id,
    name: row.name?.trim() || 'Live Table',
    stakes: row.stakes || '',
    is_tournament: row.is_tournament ?? !!row.tournament_id,
    alias: row.alias?.trim() || row.username?.trim() || '',
    username: row.username ?? '',
    avatar_url: row.avatar_url || null,
  };
}

/**
 * Every open seat of this club's tables, newest seat first. Read through
 * `ca_club_live_seats`, the roster's own authority (migration 20261112231056):
 * the same viewer rule as ca_club_members_page, and the same rule that a
 * reserved certification identity is never listed to a person, so the strip
 * can never show a seat the roster hides.
 */
export async function readClubLiveSeats(clubId: string): Promise<LiveSeat[]> {
  const { data, error } = await supabase.rpc(LIVE_SEATS_RPC, { p_club_id: clubId });
  if (error) throw new Error(error.message || 'Could not read live seats.');
  const seen = new Set<string>();
  const out: LiveSeat[] = [];
  for (const row of (data || []) as LiveSeatRow[]) {
    const seat = toSeat(row);
    if (!seat) continue;
    const key = `${seat.user_id}:${seat.table_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(seat);
  }
  return out;
}

export type LiveSeatAnswer = ReadonlyMap<string, LiveSeat[]>;
type Listener = (answer: LiveSeatAnswer, seats: readonly LiveSeat[]) => void;

interface ClubWatch {
  listeners: Set<Listener>;
  timer: ReturnType<typeof setInterval> | null;
  seq: number;
  last: { answer: LiveSeatAnswer; seats: LiveSeat[] } | null;
  /** When the answer in `last` was read (the read's start, ms epoch). */
  lastReadAt: number;
  /** The signed-in viewer whose answer sits in `last`. */
  lastViewer: string | null;
}

const clubs = new Map<string, ClubWatch>();
let visibilityBound = false;

/*
 * One tab reads, every tab of the same account knows (2026-12-01, see
 * src/lib/tabShare.ts). Each read this tab completes is sent on a dedicated
 * channel; what other tabs read is kept here per (viewer, club), so another
 * account's broadcast never overwrites this viewer's fresh answer.
 */
interface HeardSeats {
  viewer: string;
  readAt: number;
  seats: LiveSeat[];
}
interface SeatsMessage extends HeardSeats {
  kind: 'club-live-seats';
  v: 1;
  clubId: string;
}
const heard = new Map<string, HeardSeats>();
let channel: TabChannel | null = null;

function heardKey(viewer: string, clubId: string): string {
  return `${viewer}\u0000${clubId}`;
}

function tabHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function byUser(seats: readonly LiveSeat[]): LiveSeatAnswer {
  const map = new Map<string, LiveSeat[]>();
  for (const seat of seats) {
    const list = map.get(seat.user_id);
    if (list) list.push(seat);
    else map.set(seat.user_id, [seat]);
  }
  return map;
}

function publish(watch: ClubWatch, seats: LiveSeat[], readAt: number, viewer: string | null): void {
  watch.last = { answer: byUser(seats), seats };
  watch.lastReadAt = readAt;
  watch.lastViewer = viewer;
  for (const listener of watch.listeners) listener(watch.last.answer, watch.last.seats);
}

const str = (v: unknown): v is string => typeof v === 'string';

/** A seat another tab sent, checked field by field; anything else is dropped. */
function heardSeat(v: unknown): LiveSeat | null {
  if (!v || typeof v !== 'object') return null;
  const s = v as Record<string, unknown>;
  if (!str(s.user_id) || !s.user_id || !str(s.table_id) || !s.table_id) return null;
  if (!str(s.name) || !str(s.stakes) || !str(s.alias) || !str(s.username)) return null;
  if (typeof s.is_tournament !== 'boolean') return null;
  if (s.tournament_id !== null && !str(s.tournament_id)) return null;
  if (s.avatar_url !== null && !str(s.avatar_url)) return null;
  return {
    user_id: s.user_id,
    table_id: s.table_id,
    tournament_id: s.tournament_id,
    name: s.name,
    stakes: s.stakes,
    is_tournament: s.is_tournament,
    alias: s.alias,
    username: s.username,
    avatar_url: s.avatar_url,
  };
}

function heardMessage(data: unknown): SeatsMessage | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  if (m.kind !== 'club-live-seats' || m.v !== 1) return null;
  if (!str(m.viewer) || !m.viewer || !str(m.clubId) || !m.clubId) return null;
  if (typeof m.readAt !== 'number' || !Number.isFinite(m.readAt)) return null;
  if (!Array.isArray(m.seats)) return null;
  const seats: LiveSeat[] = [];
  for (const row of m.seats) {
    const seat = heardSeat(row);
    if (!seat) return null;
    seats.push(seat);
  }
  return {
    kind: 'club-live-seats',
    v: 1,
    viewer: m.viewer,
    clubId: m.clubId,
    readAt: m.readAt,
    seats,
  };
}

/**
 * Another tab read a club. Keep it; if this tab watches that club for the
 * same account and holds an older answer, show it now. A hidden tab takes it
 * too, so it is current when it returns; it still never reads.
 */
function onHeard(data: unknown): void {
  const msg = heardMessage(data);
  if (!msg) return;
  for (const [key, entry] of heard) {
    if (!sharedAnswerIsFresh(entry.readAt, PRESENCE_RECHECK_MS)) heard.delete(key);
  }
  // Reject stale or future-skewed timestamps BEFORE storing into `heard`, so a
  // skewed clock can never poison the cache and block real answers.
  if (!sharedAnswerIsFresh(msg.readAt, PRESENCE_RECHECK_MS)) return;
  const key = heardKey(msg.viewer, msg.clubId);
  const prev = heard.get(key);
  if (prev && prev.readAt >= msg.readAt) return;
  heard.set(key, { viewer: msg.viewer, readAt: msg.readAt, seats: msg.seats });
  const watch = clubs.get(msg.clubId);
  if (!watch || msg.readAt <= watch.lastReadAt) return;
  if (readingViewerId() !== msg.viewer) return;
  publish(watch, msg.seats, msg.readAt, msg.viewer);
}

/**
 * A due read may stand on another tab's fresh answer — or this tab's own
 * answer read less than one interval ago for the same signed-in account.
 */
function adoptHeard(clubId: string, watch: ClubWatch): boolean {
  const viewer = readingViewerId();
  if (viewer) {
    const h = heard.get(heardKey(viewer, clubId));
    if (h && sharedAnswerIsFresh(h.readAt, PRESENCE_RECHECK_MS)) {
      if (h.readAt > watch.lastReadAt) publish(watch, h.seats, h.readAt, viewer);
      return true;
    }
  }
  if (
    watch.last &&
    watch.lastViewer === viewer &&
    sharedAnswerIsFresh(watch.lastReadAt, PRESENCE_RECHECK_MS)
  ) {
    return true;
  }
  return false;
}

/**
 * Read the club. `due` is a scheduled read (first watcher, the minute clock,
 * the tab coming back), which another tab's fresh answer may replace; an
 * explicit recheck always asks the server.
 */
async function ask(clubId: string, due: boolean): Promise<void> {
  const watch = clubs.get(clubId);
  if (!watch) return;
  if (due && adoptHeard(clubId, watch)) return;
  const seq = ++watch.seq;
  const viewer = readingViewerId();
  const readAt = Date.now();
  let seats: LiveSeat[] | null = null;
  try {
    seats = await readClubLiveSeats(clubId);
  } catch (e) {
    reportError(e, 'clubLiveSeats.ask');
  }
  // A later ask has answered, or nobody is watching any more: say nothing.
  if (clubs.get(clubId) !== watch || watch.seq !== seq || seats === null) return;
  // Another tab's answer read after this ask began has already landed.
  if (readAt < watch.lastReadAt) return;
  publish(watch, seats, readAt, viewer);
  if (viewer && channel && readingViewerId() === viewer) {
    const msg: SeatsMessage = { kind: 'club-live-seats', v: 1, viewer, clubId, readAt, seats };
    channel.post(msg);
  }
}

function recheckAll(): void {
  if (tabHidden()) return;
  for (const clubId of clubs.keys()) void ask(clubId, true);
}

function onVisibilityChange(): void {
  if (!tabHidden()) recheckAll();
}

/**
 * Watch who of this club is seated now. The listener is called with the seats
 * by player and the flat list whenever the club is (re-)asked. Returns the
 * unsubscribe. One read per club per minute, however many watchers, and
 * however many tabs of the same account watch it.
 */
export function watchClubLiveSeats(clubId: string, listener: Listener): () => void {
  let watch = clubs.get(clubId);
  const first = !watch;
  if (!watch) {
    watch = {
      listeners: new Set(),
      timer: null,
      seq: 0,
      last: null,
      lastReadAt: -Infinity,
      lastViewer: null,
    };
    clubs.set(clubId, watch);
    watch.timer = setInterval(() => {
      if (!tabHidden()) void ask(clubId, true);
    }, PRESENCE_RECHECK_MS);
  } else if (watch.last) {
    listener(watch.last.answer, watch.last.seats);
  }
  watch.listeners.add(listener);
  if (!visibilityBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
    visibilityBound = true;
  }
  channel ??= openTabChannel(LIVE_SEATS_TAB_CHANNEL, onHeard);
  if (first && !tabHidden()) void ask(clubId, true);
  const owner = watch;
  return () => {
    if (!owner.listeners.delete(listener)) return;
    if (owner.listeners.size > 0) return;
    if (owner.timer !== null) clearInterval(owner.timer);
    if (clubs.get(clubId) === owner) clubs.delete(clubId);
    if (clubs.size === 0) {
      closeChannel();
      if (visibilityBound && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
        visibilityBound = false;
      }
    }
  };
}

function closeChannel(): void {
  channel?.close();
  channel = null;
  heard.clear();
}

/** Ask again now (a roster read just happened; a seat signal arrived). */
export function recheckClubLiveSeats(clubId: string): void {
  if (clubs.has(clubId) && !tabHidden()) void ask(clubId, false);
}

/** Test seam: drop every watch. */
export function resetClubLiveSeatsForTests(): void {
  for (const watch of clubs.values()) if (watch.timer !== null) clearInterval(watch.timer);
  clubs.clear();
  closeChannel();
  if (visibilityBound && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
  visibilityBound = false;
}
