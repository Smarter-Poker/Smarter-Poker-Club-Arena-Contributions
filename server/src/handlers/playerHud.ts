/**
 * THE SMARTER HUD: the engine's read endpoints (2026-12-03, lane ENGINE-READ).
 *
 *   POST /hud/table   { tableId, plate? }   the seat plates of everyone else at the caller's table; `plate` (lane
 *                     ENGINE-GAMES) is an optional list of at most four statistic ids for the plates, checked
 *                     against PlayerHudFormatBuilder.playerHudPlateAllowList; nothing is stored
 *   POST /hud/player  { tableId, userId }   one other player at the caller's table, in depth (the popup)
 *   POST /hud/me      { tableId } | { format, family? }   the caller's own profile in the popup shape, free for
 *                     everyone (format: one of the contract's five; family any served family of
 *                     services/playerHud/PlayerHudGames.ts, default 'nlh')
 *
 * Every answer is a packet of services/playerHud/PlayerHudContract.ts. The refusals, in the order they are tried:
 *
 *   404  THE ROLLOUT (services/playerHud/PlayerHudRollout.ts, the runtime setting `playerHud.rollout`):
 *          0  off: the body of a route that does not exist, BEFORE authentication. Nothing can be learned.
 *          1  beta list only: the caller is authenticated and his user id is looked up on the beta list
 *             (services/playerHud/PlayerHudBetaList.ts, table player_hud_beta_users); EVERY caller who is not on it
 *             (signed out, a member, a viewer on trial, platform staff, anyone; and everyone while the list
 *             could not be read) is sent that same status and body, and nothing further is done for him;
 *          2  every entitled seated player.
 *   401  no valid session (authenticateRequest, exactly as every other engine handler; rollout 2, and rollout 1
 *        never answers it)
 *   429  more than PLAYER_HUD_RATE_LIMIT_MAX requests from one caller across the three routes inside
 *        PLAYER_HUD_RATE_LIMIT_WINDOW_MS (60 per 60 s: a player at four tables asking once a hand, with taps on
 *        the popup, stays far under it)
 *   400  the body is unreadable or names no table (or no player)
 *   404  this engine holds no such table (`Table Not Ready`; a Lightning room between two hands included)
 *   403  the caller does not HOLD A SEAT at that table (services/playerHud/PlayerHudSeated.ts: an observer, a player
 *        at another table, a waiting-list player, a busted or moved tournament player; a sitting-out player still
 *        holds his seat and is served). He is told nothing about the table
 *   404  the table's game has no HUD (`This Game Has No HUD Yet`: a ruleset the engine does not deal; every game it
 *        deals is served, services/playerHud/PlayerHudGames.ts). The same answer on all three routes, so "no HUD
 *        for this game" is never mistaken for "still loading"
 *   403  /hud/table and /hud/player only: the club turned the HUD off at this table or its tournament
 *        (`HUD Is Off At This Table`, services/playerHud/PlayerHudTableSwitch.ts); 503 when that could not be told
 *   400  /hud/table only: a `plate` choice that is not a list of at most four allowed, distinct ids
 *   404  /hud/player only: the named player is not seated at that table
 *
 * WHAT IS SENT
 * - SAMPLE BANDS (contract rule 6): every /hud/table and /hud/player packet is passed through PlayerHudSampleBands.ts
 *   just before it is sent, so no opponent `hands` above 500 and no statistic `n` above 200 ever leaves, for any
 *   seat. /hud/me (the caller's own profile) is sent with its true counts.
 * - A viewer with no entitlement (services/playerHud/PlayerHudEntitlement.ts) gets access 'locked' and an EMPTY
 *   seats map (the popup: no groups). The decision is made here, never by the client. A viewer platform staff
 *   revoked (services/playerHud/PlayerHudRevokedList.ts) is that same viewer, byte for byte.
 * - The caller's own seat is never in `seats`; /hud/player refuses the caller's own id (that is /hud/me).
 * - A seat whose profile is not ready in the store is LEFT OUT and asked for (the lifetime store's own `warm`,
 *   under the HUD's own event name, never a Horse readiness event), so it is there on a later request. It is never
 *   an error.
 * - Nothing here reads a hand in progress: a profile changes only when a finished hand is accepted.
 *
 * THE TRIAL AND THE USAGE COUNT ARE NOT SPENT HERE (lane ENGINE-FIX, review H1 and M1). Both routes that show
 * another player's numbers, /hud/table (a packet with at least one seat) and /hud/player (a packet with groups),
 * tell the entitlement that the HUD is BEING SERVED to this viewer. The spend itself happens where a hand is
 * accepted: one trial hand, and one hand of `player_hud` usage, for each accepted hand he was dealt into while it
 * is being served to him. So the popup route alone cannot run a trial for ever, and asking once a session does not
 * buy a session for one hand. /hud/me spends nothing: a player's own numbers are free.
 *
 * GAMES WITHOUT A LIFETIME PROFILE (lane ENGINE-GAMES). PLO6, PLO8, fixed-limit Hold'em, fixed-limit Omaha hi-lo,
 * pineapple and short deck are served from the format profiles alone (PlayerHudFormatBuilder.ts
 * buildPlayerHudFormatOnlySeat / buildPlayerHudFormatOnlyGroups): raw rates under the minimum-sample rule, no tone,
 * confidence from the format profile's hand count, no Versus You group. The lifetime store is never asked for them.
 *
 * LIGHTNING. A Lightning room (pool_session_id) is served: GameServer.playerHudTable answers the hand the room is
 * being shown, and the caller is "seated" when he is one of its players. Between two hands the room has no hand
 * and answers `Table Not Ready`.
 *
 * THREE SOURCES, ONE PACKET (lane ENGINE-INTEGRATE). The lifetime public profile (services/OpponentHudStore.ts)
 * makes the cash plate and the lifetime popup groups. On a tournament, sit and go, satellite or spin table the
 * format profile (services/playerHud/PlayerHudFormatStore.ts) supplies VPIP, PFR, 3-Bet and Fold To 3-Bet where it
 * has evidence, the open-shove rate as the fourth plate statistic and the popup group `shortStack`; a spin reads
 * the three-handed or heads-up split that matches the number of players at the table. The popup of another player
 * gains the group `versusYou` (the versus profile of this viewer against that player) for a viewer with access.
 * The joining is services/playerHud/PlayerHudFormatBuilder.ts. Before building, a viewer with access is noted as
 * entitled (so his versus pairs are counted from now on) and the table's format and versus profiles are asked for;
 * a profile that is not loaded yet is simply not used on this request.
 *
 * THE READ PATH WRITES NOTHING ITSELF. No database write, no broadcast. Its database reads are the viewer's
 * membership row (is_vip, vip_tier, vip_expires_at, role), at most once a minute per viewer and one at a time, and
 * (inside the entitlement) the viewer's stored trial count, once per engine process.
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { sendJSON } from '../http/respond.js';
import { authenticateRequest } from '../http/auth.js';
import { readBody } from '../http/body.js';
import { reportError } from '../services/errorReporter.js';
import type { HudPriors } from '../engine/opponentHud/OpponentHud.js';
import {
  isHudFamily,
  type HudFamily,
  type OpponentHudProfile,
} from '../engine/opponentHud/OpponentHudProfile.js';
import {
  PLAYER_HUD_PACKET_VERSION,
  type PlayerHudFormat,
  type PlayerHudPlayerPacket,
  type PlayerHudSeat,
  type PlayerHudTablePacket,
} from '../services/playerHud/PlayerHudContract.js';
import {
  notePlayerHudBetaServed,
  playerHudRollout,
  type PlayerHudRollout,
} from '../services/playerHud/PlayerHudRollout.js';
import {
  PlayerHudBetaList,
  playerHudBetaListRead,
} from '../services/playerHud/PlayerHudBetaList.js';
import {
  PlayerHudRevokedList,
  playerHudRevokedListRead,
} from '../services/playerHud/PlayerHudRevokedList.js';
import { playerHudConfidence } from '../services/playerHud/PlayerHudBuilder.js';
import {
  playerHudShownPlayerPacket,
  playerHudShownTablePacket,
} from '../services/playerHud/PlayerHudSampleBands.js';
import {
  buildPlayerHudFormatGroups,
  buildPlayerHudFormatOnlyGroups,
  buildPlayerHudFormatOnlySeat,
  buildPlayerHudFormatSeat,
  playerHudPlateChoice,
} from '../services/playerHud/PlayerHudFormatBuilder.js';
import {
  isPlayerHudFamily,
  isPlayerHudFormatOnlyFamily,
  playerHudFamilyForVariant,
  type PlayerHudFamily,
} from '../services/playerHud/PlayerHudFamilies.js';
import {
  PLAYER_HUD_NOT_SEATED,
  PLAYER_HUD_NOT_SEATED_STATUS,
  playerHudCallerIsSeated,
} from '../services/playerHud/PlayerHudSeated.js';
import {
  PLAYER_HUD_OFF_REFUSAL,
  PLAYER_HUD_OFF_STATUS,
  PlayerHudTableSwitches,
  playerHudTableSwitchReads,
} from '../services/playerHud/PlayerHudTableSwitch.js';
import type { PlayerHudCountRow } from '../services/playerHud/PlayerHudFormatCounters.js';
import {
  playerHudChicagoDay,
  type PlayerHudTodayRows,
} from '../services/playerHud/PlayerHudPositionToday.js';
import {
  buildPlayerHudPositionRows,
  buildPlayerHudToday,
} from '../services/playerHud/PlayerHudPositionTodayBuilder.js';
import {
  playerHudSpinSize,
  type PlayerHudSpinSize,
} from '../services/playerHud/PlayerHudFormatProfile.js';
import {
  PlayerHudEntitlement,
  type PlayerHudAccessDecision,
  type PlayerHudMembershipRow,
  type PlayerHudViewerVerdict,
} from '../services/playerHud/PlayerHudEntitlement.js';
import {
  playerHudFormatOf,
  type PlayerHudTableRecord,
  type PlayerHudTournamentRow,
} from '../services/playerHud/PlayerHudTable.js';

export const PLAYER_HUD_RATE_LIMIT_MAX = 60;
export const PLAYER_HUD_RATE_LIMIT_WINDOW_MS = 60_000;
/** callers remembered by the limiter before finished windows are let go, and how many are looked at per request */
export const PLAYER_HUD_RATE_LIMIT_CALLERS = 5_000;
export const PLAYER_HUD_RATE_LIMIT_SWEEP = 16;
/** the body of the refusal for a table whose game has no HUD */
export const PLAYER_HUD_UNSUPPORTED_GAME = 'This Game Has No HUD Yet';
/** /hud/me only: how long, and in what steps, it waits for the caller's own format profile to finish loading */
export const PLAYER_HUD_ME_WAIT_STEP_MS = 50;
export const PLAYER_HUD_ME_WAIT_STEPS = 8;
export const PLAYER_HUD_FORMATS: readonly PlayerHudFormat[] = [
  'cash',
  'tournament',
  'sng',
  'spin',
  'satellite',
];

export interface PlayerHudDeps {
  gameServer: { playerHudTable(tableId: string): PlayerHudTableRecord | null };
  /** the engine's profile cache (services/OpponentHudStore.ts); only these three of its methods are used */
  store: {
    /** `hud`: the HUD's own event name. It is not a seat event and stays out of the readiness metrics. */
    warm(userIds: readonly string[], family: HudFamily, event: 'hud'): void;
    profile(userId: string, family: HudFamily): OpponentHudProfile | null;
    familyPriors(family: HudFamily): HudPriors;
  };
  entitlement: {
    /** the membership verdict of the caller */
    viewer(userId: string): Promise<PlayerHudViewerVerdict>;
    access(
      userId: string,
      at?: { tableId: string; handNumber: number | string }
    ): Promise<PlayerHudAccessDecision>;
    /** a packet with seats (or groups) went to this viewer: the HUD is being served to him */
    noteServed(userId: string, access: 'vip' | 'trial'): void;
  };
  /**
   * the format and versus profiles (services/playerHud/PlayerHudFormatStore.ts). Every method is a no-op or
   * answers null while the option is off or a profile is not loaded, and none throws.
   */
  formats: {
    noteEntitledViewer(viewerId: string): void;
    warm(
      userIds: readonly string[],
      family: PlayerHudFamily,
      format: PlayerHudFormat,
      viewerIds: readonly string[]
    ): void;
    formatSeatStats(
      userId: string,
      family: PlayerHudFamily,
      format: PlayerHudFormat,
      size?: PlayerHudSpinSize
    ): PlayerHudCountRow[] | null;
    /** hands in the seat's format profile (a format-only family's confidence); null while not loaded */
    formatHands?(userId: string, family: PlayerHudFamily, format: PlayerHudFormat): number | null;
    versusStats(
      viewerId: string,
      opponentId: string,
      family: HudFamily
    ): PlayerHudCountRow[] | null;
    /** by position (wave 3): the seat's VPIP, PFR and 3-Bet counts per position group; null while not loaded */
    positionStats?(userId: string, family: PlayerHudFamily): PlayerHudCountRow[] | null;
    /** today (wave 3): the seat's counts of the current Chicago day; null while not loaded */
    todayStats?(userId: string, family: PlayerHudFamily): PlayerHudTodayRows | null;
  };
  /**
   * the club's table switch (services/playerHud/PlayerHudTableSwitch.ts): true off, false on, null could not tell.
   * Absent: the HUD is on at every table.
   */
  tableSwitch?: {
    hudOff(record: PlayerHudTableRecord): Promise<boolean | null>;
  };
  /** resolves after `ms` (the bounded wait of /hud/me); absent, a timer */
  sleep?(ms: number): Promise<void>;
  /** 0 off, 1 beta list only, 2 every entitled seated player */
  rollout(): PlayerHudRollout;
  /** rollout 1: is this user on the beta list (services/playerHud/PlayerHudBetaList.ts). Never throws. */
  betaList: { has(userId: string): Promise<boolean> };
  /** a beta viewer was admitted at rollout 1 (the recorder runs for his session); absent, the process's own */
  noteBetaServed?(now: number): void;
  /** true when this caller may be answered now */
  rateLimit(userId: string): boolean;
  now(): number;
}

/**
 * A fixed-window limiter per caller: `max` requests per `windowMs`. In memory. A window that starts is put at the
 * END of the map, so the map is in order of window start and the oldest windows are at its head. Past
 * PLAYER_HUD_RATE_LIMIT_CALLERS callers a request looks at no more than PLAYER_HUD_RATE_LIMIT_SWEEP entries from
 * the head and lets go of those whose window is over: bounded work per request, never a walk of the whole map
 * (review L4). A caller whose window is still running is never forgotten.
 */
export function createPlayerHudRateLimiter(
  now: () => number,
  max = PLAYER_HUD_RATE_LIMIT_MAX,
  windowMs = PLAYER_HUD_RATE_LIMIT_WINDOW_MS,
  callers = PLAYER_HUD_RATE_LIMIT_CALLERS
): ((userId: string) => boolean) & { size(): number } {
  const windows = new Map<string, { start: number; count: number }>();
  const limit = (userId: string): boolean => {
    const at = now();
    const w = windows.get(userId);
    if (!w || at - w.start >= windowMs) {
      windows.delete(userId);
      windows.set(userId, { start: at, count: 1 });
      if (windows.size > callers) {
        let looked = 0;
        for (const [k, v] of windows) {
          if (looked >= PLAYER_HUD_RATE_LIMIT_SWEEP || at - v.start < windowMs) break;
          looked += 1;
          windows.delete(k);
        }
      }
      return true;
    }
    w.count += 1;
    return w.count <= max;
  };
  return Object.assign(limit, { size: () => windows.size });
}

const NOT_FOUND = { error: 'Not Found' };
const refuse = (res: ServerResponse, status: number, error: string): void =>
  sendJSON(res, status, { success: false, error });
const str = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim() : null);

interface Admitted {
  viewer: string;
  body: Record<string, unknown>;
}

/** Rollout, session, rate limit and body, in that order; null when the request was already answered. */
async function admit(
  req: IncomingMessage,
  res: ServerResponse,
  deps: PlayerHudDeps
): Promise<Admitted | null> {
  const rollout = deps.rollout();
  if (rollout !== 1 && rollout !== 2) {
    sendJSON(res, 404, NOT_FOUND);
    return null;
  }
  const auth = await authenticateRequest(req);
  if (rollout === 1) {
    // beta list only: everyone else gets the answer of rollout 0, byte for byte, and nothing more is done for him
    let listed = false;
    if (auth) {
      try {
        listed = (await deps.betaList.has(auth.userId)) === true;
      } catch {
        listed = false;
      }
    }
    if (!auth || !listed) {
      sendJSON(res, 404, NOT_FOUND);
      return null;
    }
    (deps.noteBetaServed ?? notePlayerHudBetaServed)(deps.now());
  }
  if (!auth) {
    refuse(res, 401, 'Authentication required');
    return null;
  }
  if (!deps.rateLimit(auth.userId)) {
    refuse(res, 429, 'Too Many Requests');
    return null;
  }
  let body: unknown;
  try {
    const raw = await readBody(req);
    body = raw.trim() === '' ? {} : JSON.parse(raw);
  } catch {
    refuse(res, 400, 'Invalid request body');
    return null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    refuse(res, 400, 'Invalid request body');
    return null;
  }
  return { viewer: auth.userId, body: body as Record<string, unknown> };
}

interface SeatedAt {
  tableId: string;
  record: PlayerHudTableRecord;
  family: PlayerHudFamily;
  format: PlayerHudFormat;
  /** what tells one hand of this table from the next (a Lightning room: the id of the hand it is shown) */
  hand: number | string;
}

/** The spin split that matches the number of players at the table (three: 3h, two: hu); none otherwise. */
function splitOf(
  format: PlayerHudFormat,
  record: PlayerHudTableRecord
): PlayerHudSpinSize | undefined {
  if (format !== 'spin') return undefined;
  return playerHudSpinSize(new Set(record.seatedUserIds).size) ?? undefined;
}

/**
 * A viewer with access is about to be served this table: note him as entitled (his versus pairs are counted from
 * now on) and ask for the format profile of everyone seated and his versus profile against each of them.
 */
function prepare(
  deps: PlayerHudDeps,
  viewer: string,
  seated: readonly string[],
  family: PlayerHudFamily,
  format: PlayerHudFormat
): void {
  deps.formats.noteEntitledViewer(viewer);
  deps.formats.warm([...new Set(seated)], family, format, [viewer]);
}

/** The table named in the body, with the caller proven seated at it; null when the request was answered. */
function seatedTable(
  res: ServerResponse,
  deps: PlayerHudDeps,
  admitted: Admitted
): SeatedAt | null {
  const tableId = str(admitted.body.tableId);
  if (!tableId) {
    refuse(res, 400, 'Missing tableId');
    return null;
  }
  const record = deps.gameServer.playerHudTable(tableId);
  if (!record) {
    refuse(res, 404, 'Table Not Ready');
    return null;
  }
  // SEATED PLAYERS ONLY (PlayerHudSeated.ts): tried before anything about the table is told
  if (!playerHudCallerIsSeated(record, admitted.viewer)) {
    refuse(res, PLAYER_HUD_NOT_SEATED_STATUS, PLAYER_HUD_NOT_SEATED);
    return null;
  }
  const family = playerHudFamilyForVariant(record.variant);
  if (!family) {
    refuse(res, 404, PLAYER_HUD_UNSUPPORTED_GAME);
    return null;
  }
  return {
    tableId,
    record,
    family,
    format: playerHudFormatOf(record),
    hand: typeof record.handId === 'string' && record.handId ? record.handId : record.handCount,
  };
}

/**
 * The club's table switch (PlayerHudTableSwitch.ts), for the two routes that show another player. True when the
 * request was answered: the HUD is off here (PLAYER_HUD_OFF_REFUSAL) or that could not be told (503).
 */
async function switchedOff(
  res: ServerResponse,
  deps: PlayerHudDeps,
  at: SeatedAt
): Promise<boolean> {
  if (at.record.anonymous === true) {
    refuse(res, PLAYER_HUD_OFF_STATUS, PLAYER_HUD_OFF_REFUSAL);
    return true;
  }
  if (!deps.tableSwitch) return false;
  const off = await deps.tableSwitch.hudOff(at.record);
  if (off === false) return false;
  if (off === true) refuse(res, PLAYER_HUD_OFF_STATUS, PLAYER_HUD_OFF_REFUSAL);
  else refuse(res, 503, 'The HUD Is Unavailable Right Now');
  return true;
}

const fail = (res: ServerResponse, err: unknown, tag: string): void => {
  reportError(err, tag);
  refuse(res, 500, 'The HUD Is Unavailable Right Now');
};

export async function handlePlayerHudTable(
  req: IncomingMessage,
  res: ServerResponse,
  deps: PlayerHudDeps
): Promise<void> {
  try {
    const admitted = await admit(req, res, deps);
    if (!admitted) return;
    const at = seatedTable(res, deps, admitted);
    if (!at) return;
    if (await switchedOff(res, deps, at)) return;
    const choice = playerHudPlateChoice(admitted.body.plate, at.family, at.format);
    if (!choice.ok) return refuse(res, 400, choice.error);
    const decision = await deps.entitlement.access(admitted.viewer, {
      tableId: at.tableId,
      handNumber: at.hand,
    });
    const packet: PlayerHudTablePacket = {
      v: PLAYER_HUD_PACKET_VERSION,
      tableId: at.tableId,
      family: at.family,
      format: at.format,
      access: decision.access,
      seats: {},
    };
    if (decision.access !== 'locked' && !isHudFamily(at.family)) {
      // a format-only family: the format profiles alone (no lifetime profile exists for it)
      const family = at.family;
      prepare(deps, admitted.viewer, at.record.seatedUserIds, family, at.format);
      const size = splitOf(at.format, at.record);
      for (const userId of [...new Set(at.record.seatedUserIds)]) {
        if (userId === admitted.viewer) continue;
        const rows = deps.formats.formatSeatStats(userId, family, at.format, size);
        // not loaded yet: left out and asked for (prepare), there on a later request
        if (rows === null) continue;
        packet.seats[userId] = buildPlayerHudFormatOnlySeat(
          at.format,
          rows,
          deps.formats.formatHands?.(userId, family, at.format) ?? null,
          choice.ids
        );
      }
      if (Object.keys(packet.seats).length > 0)
        deps.entitlement.noteServed(admitted.viewer, decision.access);
    } else if (decision.access !== 'locked' && isHudFamily(at.family)) {
      const family: HudFamily = at.family;
      const others = [...new Set(at.record.seatedUserIds)].filter((u) => u !== admitted.viewer);
      prepare(deps, admitted.viewer, at.record.seatedUserIds, family, at.format);
      const priors = deps.store.familyPriors(family);
      const now = deps.now();
      const size = splitOf(at.format, at.record);
      const notReady: string[] = [];
      for (const userId of others) {
        const profile = deps.store.profile(userId, family);
        if (!profile) {
          notReady.push(userId);
          continue;
        }
        const seat: PlayerHudSeat = buildPlayerHudFormatSeat(
          profile,
          priors,
          at.format,
          now,
          at.format === 'cash'
            ? null
            : deps.formats.formatSeatStats(userId, family, at.format, size),
          choice.ids
        );
        packet.seats[userId] = seat;
      }
      if (notReady.length) deps.store.warm(notReady, family, 'hud');
      // the HUD is being served to him: the hands he is dealt from here are metered where they are accepted
      if (Object.keys(packet.seats).length > 0)
        deps.entitlement.noteServed(admitted.viewer, decision.access);
    }
    if (decision.access === 'trial') packet.trialHandsLeft = decision.trialHandsLeft;
    // contract rule 6: every count banded, every seat alike (PlayerHudSampleBands.ts)
    return sendJSON(res, 200, playerHudShownTablePacket(packet));
  } catch (err: unknown) {
    fail(res, err, 'HTTP.player_hud_table_error');
  }
}

/**
 * By position and today (wave 3): added to a packet that already carries its groups, for the same player and family,
 * by the same rule for every seat. Each is left out while its profile is not loaded.
 */
function addPositionAndToday(
  deps: PlayerHudDeps,
  packet: PlayerHudPlayerPacket,
  userId: string,
  family: PlayerHudFamily
): void {
  const byPosition = buildPlayerHudPositionRows(deps.formats.positionStats?.(userId, family));
  if (byPosition) packet.byPosition = byPosition;
  const today = buildPlayerHudToday(
    deps.formats.todayStats?.(userId, family),
    playerHudChicagoDay(deps.now())
  );
  if (today) packet.today = today;
}

function playerPacket(
  deps: PlayerHudDeps,
  userId: string,
  family: PlayerHudFamily | null,
  familyLabel: string,
  format: PlayerHudFormat,
  access: PlayerHudAccessDecision['access'],
  withGroups: boolean,
  /** the spin split to read; and the viewer whose versus rows are added (absent: no Versus You group) */
  extra: { size?: PlayerHudSpinSize; versusViewer?: string } = {}
): PlayerHudPlayerPacket {
  const packet: PlayerHudPlayerPacket = {
    v: PLAYER_HUD_PACKET_VERSION,
    userId,
    family: family ?? familyLabel,
    format,
    access,
    hands: 0,
    confidence: 0,
    groups: [],
  };
  if (!withGroups || !family) return packet;
  if (isPlayerHudFormatOnlyFamily(family)) {
    // a format-only family: the format profile alone, in this table's format (cash included)
    const rows = deps.formats.formatSeatStats(userId, family, format, extra.size);
    if (rows === null) return packet;
    packet.hands = Math.max(0, Math.round(deps.formats.formatHands?.(userId, family, format) ?? 0));
    packet.confidence = playerHudConfidence(packet.hands);
    packet.groups = buildPlayerHudFormatOnlyGroups(format, rows);
    addPositionAndToday(deps, packet, userId, family);
    return packet;
  }
  const profile = deps.store.profile(userId, family);
  if (!profile) {
    deps.store.warm([userId], family, 'hud');
    return packet;
  }
  packet.hands = Math.max(0, Math.round(profile.hands));
  packet.confidence = playerHudConfidence(packet.hands);
  packet.groups = buildPlayerHudFormatGroups(
    profile,
    deps.store.familyPriors(family),
    format,
    deps.now(),
    format === 'cash' ? null : deps.formats.formatSeatStats(userId, family, format, extra.size),
    extra.versusViewer ? deps.formats.versusStats(extra.versusViewer, userId, family) : null
  );
  addPositionAndToday(deps, packet, userId, family);
  return packet;
}

export async function handlePlayerHudPlayer(
  req: IncomingMessage,
  res: ServerResponse,
  deps: PlayerHudDeps
): Promise<void> {
  try {
    const admitted = await admit(req, res, deps);
    if (!admitted) return;
    const target = str(admitted.body.userId);
    if (!target) return refuse(res, 400, 'Missing userId');
    const at = seatedTable(res, deps, admitted);
    if (!at) return;
    if (await switchedOff(res, deps, at)) return;
    if (target === admitted.viewer || !playerHudCallerIsSeated(at.record, target))
      return refuse(res, 404, 'Player Not At This Table');
    const decision = await deps.entitlement.access(admitted.viewer, {
      tableId: at.tableId,
      handNumber: at.hand,
    });
    const entitled = decision.access !== 'locked';
    if (entitled) prepare(deps, admitted.viewer, at.record.seatedUserIds, at.family, at.format);
    const packet = playerPacket(
      deps,
      target,
      at.family,
      at.family,
      at.format,
      decision.access,
      entitled,
      // Versus You only for a viewer with access: a locked viewer is sent no groups at all
      entitled ? { size: splitOf(at.format, at.record), versusViewer: admitted.viewer } : {}
    );
    // the popup is the HUD too (review H1): a packet with groups means it is being served to him
    if (decision.access !== 'locked' && packet.groups.length > 0)
      deps.entitlement.noteServed(admitted.viewer, decision.access);
    // contract rule 6: every count banded (PlayerHudSampleBands.ts)
    return sendJSON(res, 200, playerHudShownPlayerPacket(packet));
  } catch (err: unknown) {
    fail(res, err, 'HTTP.player_hud_player_error');
  }
}

/**
 * The caller's own profile, free for every signed-in player. Two bodies:
 *   { tableId }            the family and format of that table, when the caller is seated there;
 *   { format, family? }    a named format (one of the contract's five) of a game family ('nlh', 'plo4', 'plo5';
 *                          default 'nlh'). This is what the Player Stats page sends.
 * A body with neither is the cash profile of body.family (default 'nlh'). A table the caller is not seated at is
 * not an error: the named format and family stand. A format that is not one of the five is a 400. A table the
 * caller IS seated at whose game has no HUD is the same 404 the two table routes answer.
 * `access` is the caller's real entitlement to OTHER players' HUD (so the client can offer the upgrade); the
 * groups are sent in full whatever it is. There is no Versus You group: it is the caller himself.
 * For a tournament, sit and go, satellite or spin format the caller's format profile is asked for, and because a
 * page asks once, the answer waits up to PLAYER_HUD_ME_WAIT_STEPS x PLAYER_HUD_ME_WAIT_STEP_MS for it to load.
 */
export async function handlePlayerHudMe(
  req: IncomingMessage,
  res: ServerResponse,
  deps: PlayerHudDeps
): Promise<void> {
  try {
    const admitted = await admit(req, res, deps);
    if (!admitted) return;
    let family: PlayerHudFamily | null = isPlayerHudFamily(admitted.body.family)
      ? admitted.body.family
      : 'nlh';
    let label: string = family;
    let format: PlayerHudFormat = 'cash';
    const named = admitted.body.format;
    if (named !== undefined && named !== null) {
      if (!PLAYER_HUD_FORMATS.includes(named as PlayerHudFormat))
        return refuse(res, 400, 'Unknown Format');
      format = named as PlayerHudFormat;
    }
    let size: PlayerHudSpinSize | undefined;
    const tableId = str(admitted.body.tableId);
    const record = tableId ? deps.gameServer.playerHudTable(tableId) : null;
    if (record && playerHudCallerIsSeated(record, admitted.viewer)) {
      family = playerHudFamilyForVariant(record.variant);
      // the same answer as the two table routes for a game with no HUD
      if (!family) return refuse(res, 404, PLAYER_HUD_UNSUPPORTED_GAME);
      label = family;
      format = playerHudFormatOf(record);
      size = splitOf(format, record);
    }
    const decision = await deps.entitlement.access(admitted.viewer);
    const formatOnly = isPlayerHudFormatOnlyFamily(family);
    if (family && (format !== 'cash' || formatOnly)) {
      const mine = family;
      deps.formats.warm([admitted.viewer], mine, format, []);
      const sleep =
        deps.sleep ??
        ((ms: number) =>
          new Promise<void>((resolve) => {
            const t = setTimeout(resolve, ms);
            (t as { unref?: () => void }).unref?.();
          }));
      // only when the lifetime profile is there (a format-only family has none and needs none): without it no
      // group is built and there is nothing to wait for
      if (formatOnly || (isHudFamily(mine) && deps.store.profile(admitted.viewer, mine)))
        for (
          let i = 0;
          i < PLAYER_HUD_ME_WAIT_STEPS &&
          deps.formats.formatSeatStats(admitted.viewer, mine, format, size) === null;
          i++
        )
          await sleep(PLAYER_HUD_ME_WAIT_STEP_MS);
    }
    // contract rule 6 bands OPPONENT counts only: the caller's own true counts cannot tell him which seat is which
    return sendJSON(
      res,
      200,
      playerPacket(deps, admitted.viewer, family, label, format, decision.access, true, { size })
    );
  } catch (err: unknown) {
    fail(res, err, 'HTTP.player_hud_me_error');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Production wiring (router.ts): one entitlement and one limiter per engine process
// ---------------------------------------------------------------------------------------------------------------

let production: Omit<PlayerHudDeps, 'gameServer'> | null = null;

/** The engine's own dependencies: the process's profile store, the membership row from `profiles`, the rollout. */
export async function playerHudProductionDeps(
  gameServer: PlayerHudDeps['gameServer']
): Promise<PlayerHudDeps> {
  if (!production) {
    const [{ opponentHudStore }, { supabase }, formatStore, usageMeter] = await Promise.all([
      import('../services/OpponentHudStore.js'),
      import('../services/supabase.js'),
      import('../services/playerHud/PlayerHudFormatStore.js'),
      import('../services/playerHud/PlayerHudUsageMeter.js'),
    ]);
    const now = () => Date.now();
    // the usage and trial counts are saved by the format store's timers and first at its graceful stop
    const meter = usageMeter.playerHudUsageMeter();
    formatStore.playerHudAlsoPersist(() => meter.flush());
    const entitlement = new PlayerHudEntitlement({
      now,
      // one row, one read: the membership fields
      async readMembership(userId, signal): Promise<PlayerHudMembershipRow | null> {
        const { data, error } = await supabase
          .from('profiles')
          .select('is_vip, vip_tier, vip_expires_at')
          .eq('id', userId)
          .abortSignal(signal)
          .maybeSingle();
        if (error) throw error;
        return (data as PlayerHudMembershipRow | null) ?? null;
      },
      // the trial count's durable home: batched, summed across months, read once per viewer per process
      trialPersistence: meter.trialPersistence(),
      // staff revocations: fn_player_hud_revoked_users() (service role), at most once a minute; a revoked viewer
      // is answered exactly like a viewer with no access
      revoked: new PlayerHudRevokedList({
        now,
        read: playerHudRevokedListRead(
          supabase as unknown as Parameters<typeof playerHudRevokedListRead>[0]
        ),
      }),
      meterUsage: (userId) => meter.add(userId, usageMeter.PLAYER_HUD_USAGE_FEATURE, 1),
    });
    // every accepted hand, with the players dealt in: where a trial hand and a hand of usage are metered
    formatStore.setPlayerHudHandListener((handId, dealt) =>
      entitlement.onAcceptedHand(handId, dealt)
    );
    production = {
      store: opponentHudStore(),
      entitlement,
      formats: {
        noteEntitledViewer: (viewerId) => formatStore.notePlayerHudEntitledViewer(viewerId),
        warm: formatStore.warmPlayerHudSeats,
        formatSeatStats: formatStore.formatSeatStats,
        formatHands: formatStore.formatHands,
        versusStats: formatStore.versusStats,
        positionStats: formatStore.positionStats,
        todayStats: formatStore.todayStats,
      },
      // the club's table switch: its own two reads (PlayerHudTableSwitch.ts), only when a seated caller asks
      tableSwitch: new PlayerHudTableSwitches(
        playerHudTableSwitchReads(
          supabase as unknown as Parameters<typeof playerHudTableSwitchReads>[0],
          now
        )
      ),
      rollout: playerHudRollout,
      // rollout 1's list: fn_player_hud_beta_users() (service role), at most once a minute
      betaList: new PlayerHudBetaList({
        now,
        read: playerHudBetaListRead(
          supabase as unknown as Parameters<typeof playerHudBetaListRead>[0]
        ),
      }),
      rateLimit: createPlayerHudRateLimiter(now),
      now,
    };
  }
  return { ...production, gameServer };
}

/** What the router hands over: the table record, and the tournament rows the recorder classifies hands from. */
export interface PlayerHudGameServer {
  playerHudTable?: PlayerHudDeps['gameServer']['playerHudTable'];
  playerHudTournamentRow?(tournamentId: string): PlayerHudTournamentRow | null;
}
let tournamentRowsWired = false;

/**
 * The router's one call. False when the path is not a HUD route (the router goes on to its own 404). At rollout 0
 * the answer is that same 404 and nothing is built, loaded or authenticated.
 */
export async function routePlayerHud(
  url: string,
  req: IncomingMessage,
  res: ServerResponse,
  gameServer: PlayerHudGameServer
): Promise<boolean> {
  const handler =
    url === '/hud/table'
      ? handlePlayerHudTable
      : url === '/hud/player'
        ? handlePlayerHudPlayer
        : url === '/hud/me'
          ? handlePlayerHudMe
          : null;
  if (!handler) return false;
  if (playerHudRollout() === 0 || typeof gameServer.playerHudTable !== 'function') {
    sendJSON(res, 404, NOT_FOUND);
    return true;
  }
  try {
    const deps = await playerHudProductionDeps({
      playerHudTable: (tableId) => gameServer.playerHudTable?.(tableId) ?? null,
    });
    if (!tournamentRowsWired && typeof gameServer.playerHudTournamentRow === 'function') {
      // the recorder classifies a tournament hand from the engine's own row, by the read path's classifier
      tournamentRowsWired = true;
      const { setPlayerHudTournamentRowPeek } =
        await import('../services/playerHud/PlayerHudFormatStore.js');
      setPlayerHudTournamentRowPeek(
        (tournamentId) => gameServer.playerHudTournamentRow?.(tournamentId) ?? null
      );
    }
    await handler(req, res, deps);
  } catch (err: unknown) {
    fail(res, err, 'HTTP.player_hud_route_error');
  }
  return true;
}
