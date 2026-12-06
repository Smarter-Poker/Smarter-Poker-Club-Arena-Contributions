/**
 * THE SMARTER HUD SESSION RECAP: what the HUD did for the viewer at one table (lane 3, 2026-12-05).
 *
 * When a player leaves a table where the HUD was on for him, the Session Complete card says, in one short
 * block, how many opponents the HUD tracked for him and how many hands he played with it on, and (for a
 * viewer on the free trial) how many trial hands are left and the VIP offer. This module is the record
 * that block reads.
 *
 * WHERE THE NUMBERS COME FROM. The table's HUD provider (src/components/hud/PlayerHudContext.tsx) calls
 * `noteHudSessionPacket` each time its view changes. Only a view the ENGINE answered with access 'vip' or
 * 'trial', with the viewer's own switch on, is counted, so a viewer with no HUD access, or one who kept
 * it switched off, has no record and sees no recap. The engine serves a packet only to a player seated at
 * that table, so a spectator never gets one either.
 *
 *   opponents  the distinct seat ids the engine's packets carried. Every seat is counted the same way;
 *              this module holds only ids and counts and knows nothing about who sits in a seat.
 *   hands      the distinct hand numbers the table reached while the plates were showing.
 *
 * IN MEMORY ONLY, one record per viewer and table, no timer and no storage. A session is the run of
 * packets with no gap longer than HUD_SESSION_GAP_MS; a packet after a longer gap starts a fresh record,
 * so a table rejoined later never inherits an old count. The Session Complete card reads the record
 * (`peekHudSessionRecap`) and ends it when the card closes (`endHudSessionRecap`), by id, so a record
 * begun since (the player sat straight back down) is never ended by an older card.
 */
import type { PlayerHudAccess } from './playerHudTypes';

/** A gap this long between HUD packets at one table ends the session. */
export const HUD_SESSION_GAP_MS = 30 * 60_000;
/** Bounds the hand-number set: a session never needs more than this to be counted honestly. */
const MAX_HANDS_TRACKED = 5_000;
const MAX_OPPONENTS_TRACKED = 500;

export interface HudSessionRecap {
  /** Identifies this record, so an old card cannot end a newer session. */
  id: number;
  viewerId: string;
  tableId: string;
  /** The access of the last counted packet. */
  access: 'vip' | 'trial';
  /** Trial hands left at the last counted packet; null for a VIP. */
  trialHandsLeft: number | null;
  opponentsTracked: number;
  handsWithHud: number;
  startedAt: number;
  lastSeenAt: number;
}

interface Entry {
  id: number;
  access: 'vip' | 'trial';
  trialHandsLeft: number | null;
  opponents: Set<string>;
  hands: Set<string>;
  startedAt: number;
  lastSeenAt: number;
}

const sessions = new Map<string, Entry>();
let nextId = 1;

const keyOf = (viewerId: string, tableId: string) => `${viewerId}:${tableId}`;

export interface HudSessionObservation {
  viewerId: string | null | undefined;
  tableId: string | null | undefined;
  access: PlayerHudAccess | null | undefined;
  /** The viewer's switch is on and the plates are drawing. */
  showing: boolean;
  /** The seat ids the packet carried (it never carries the viewer). */
  seatIds: readonly string[];
  handNumber: number | null | undefined;
  trialHandsLeft: number | null | undefined;
  now?: number;
}

/** Count one view of the HUD. Anything but an entitled, switched-on view is ignored. */
export function noteHudSessionPacket(view: HudSessionObservation): void {
  const { viewerId, tableId, access } = view;
  if (!viewerId || viewerId === 'guest' || !tableId) return;
  if (!view.showing || (access !== 'vip' && access !== 'trial')) return;
  const now = view.now ?? Date.now();
  const key = keyOf(viewerId, tableId);
  let entry = sessions.get(key);
  if (!entry || now - entry.lastSeenAt > HUD_SESSION_GAP_MS) {
    entry = {
      id: nextId++,
      access,
      trialHandsLeft: null,
      opponents: new Set(),
      hands: new Set(),
      startedAt: now,
      lastSeenAt: now,
    };
    sessions.set(key, entry);
  }
  entry.access = access;
  entry.lastSeenAt = now;
  entry.trialHandsLeft =
    access === 'trial' && typeof view.trialHandsLeft === 'number'
      ? Math.max(0, Math.floor(view.trialHandsLeft))
      : null;
  for (const id of view.seatIds) {
    if (id && id !== viewerId && entry.opponents.size < MAX_OPPONENTS_TRACKED) {
      entry.opponents.add(id);
    }
  }
  if (
    typeof view.handNumber === 'number' &&
    Number.isFinite(view.handNumber) &&
    view.handNumber > 0 &&
    entry.hands.size < MAX_HANDS_TRACKED
  ) {
    entry.hands.add(`${tableId}:${view.handNumber}`);
  }
}

/**
 * Carry an active HUD recap across a table-balance or must-move seat transfer so hands and opponents
 * tracked before the move remain on the session summary when the player eventually finishes or leaves.
 */
export function moveHudSessionRecap(
  viewerId: string | null | undefined,
  fromTableId: string | null | undefined,
  toTableId: string | null | undefined,
  now: number = Date.now()
): void {
  if (!viewerId || viewerId === 'guest' || !fromTableId || !toTableId || fromTableId === toTableId)
    return;
  const fromKey = keyOf(viewerId, fromTableId);
  const source = sessions.get(fromKey);
  if (!source) return;
  sessions.delete(fromKey);
  if (now - source.lastSeenAt > HUD_SESSION_GAP_MS) return;

  const toKey = keyOf(viewerId, toTableId);
  const existing = sessions.get(toKey);
  if (!existing || now - existing.lastSeenAt > HUD_SESSION_GAP_MS) {
    sessions.set(toKey, source);
    return;
  }
  const latest = existing.lastSeenAt >= source.lastSeenAt ? existing : source;
  existing.access = latest.access;
  existing.trialHandsLeft = latest.trialHandsLeft;
  existing.startedAt = Math.min(source.startedAt, existing.startedAt);
  existing.lastSeenAt = Math.max(source.lastSeenAt, existing.lastSeenAt);
  for (const id of source.opponents) {
    if (existing.opponents.size < MAX_OPPONENTS_TRACKED) existing.opponents.add(id);
  }
  for (const hand of source.hands) {
    if (existing.hands.size < MAX_HANDS_TRACKED) existing.hands.add(hand);
  }
}

/**
 * The record for this viewer at this table, or null. A record with no hand counted is not a session the
 * HUD served (the viewer sat and left before a hand), so it reads as null too.
 */
export function peekHudSessionRecap(
  viewerId: string | null | undefined,
  tableId: string | null | undefined
): HudSessionRecap | null {
  if (!viewerId || !tableId) return null;
  const entry = sessions.get(keyOf(viewerId, tableId));
  if (!entry || entry.hands.size === 0) return null;
  return {
    id: entry.id,
    viewerId,
    tableId,
    access: entry.access,
    trialHandsLeft: entry.trialHandsLeft,
    opponentsTracked: entry.opponents.size,
    handsWithHud: entry.hands.size,
    startedAt: entry.startedAt,
    lastSeenAt: entry.lastSeenAt,
  };
}

/** The card that showed this record closed: forget it, unless a newer session has begun since. */
export function endHudSessionRecap(recap: Pick<HudSessionRecap, 'id' | 'viewerId' | 'tableId'>) {
  const key = keyOf(recap.viewerId, recap.tableId);
  if (sessions.get(key)?.id === recap.id) sessions.delete(key);
}

/** Test seam. */
export function __resetHudSessionRecapForTests(): void {
  sessions.clear();
  nextId = 1;
}
