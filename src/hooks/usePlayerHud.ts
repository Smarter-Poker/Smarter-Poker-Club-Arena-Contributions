/**
 * usePlayerHud: one table's Smarter HUD packet for the signed-in viewer (2026-12-03).
 *
 * The packet lives in the in-memory store of src/services/playerHud/PlayerHudService.ts, keyed by viewer
 * and table. This hook asks for it on exactly three occasions and never on a timer:
 *
 *   1. the table mounts for a signed-in viewer,
 *   2. the set of seated players changes (`seatKey`),
 *   3. a new hand begins, which is the moment the previous hand has ended (`handNumber`).
 *
 * The three are folded into one request by a short settle delay, and the store keeps two requests for one
 * table at least PLAYER_HUD_MIN_REQUEST_GAP_MS apart. No realtime subscription is opened.
 *
 * While the viewer has the HUD switched off, only the first request is made (it is what tells the table
 * key whether there is anything to switch on); the per-hand refresh stops until the switch is on again.
 */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import {
  clearPlayerHudBackoff,
  playerHudRenders,
  readPlayerHudSwitch,
  readPlayerHudTable,
  requestPlayerHudTable,
  subscribePlayerHudSwitch,
  subscribePlayerHudTable,
  writePlayerHudSwitch,
  type PlayerHudTableStatus,
  refreshPlayerHudTable,
  subscribePlayerHudPlateChoice,
} from '../services/playerHud/PlayerHudService';
import { useHudStreamStatus } from '../services/playerHud/hudStreamerHide';
import type {
  PlayerHudAccess,
  PlayerHudSeat,
  PlayerHudTablePacket,
} from '../services/playerHud/playerHudTypes';

/** Seat changes and the hand boundary usually arrive together; wait this long and ask once. */
export const PLAYER_HUD_SETTLE_MS = 400;

export interface UsePlayerHudOptions {
  /** The signed-in viewer's user id; null, undefined or 'guest' asks nothing. */
  viewerId?: string | null;
  /** Any value that changes when the seated players change (for example their sorted ids). */
  seatKey?: string;
  /** The table's current hand number. */
  handNumber?: number | null;
  /**
   * False while the table's own socket is reconnecting (wave 3). The plates keep the last packet's numbers
   * and say they are not live; defaults to true.
   */
  connected?: boolean;
}

export interface PlayerHudView {
  status: PlayerHudTableStatus;
  packet: PlayerHudTablePacket | null;
  /** The engine's answer; null until it has answered with a packet. */
  access: PlayerHudAccess | null;
  /** True only for access 'vip' or 'trial'. Presentation, never entitlement. */
  entitled: boolean;
  /** The viewer's own on/off choice. */
  switchedOn: boolean;
  setSwitchedOn: (on: boolean) => void;
  /**
   * True while the viewer's own Smarter.Poker live stream is on (src/services/playerHud/hudStreamerHide.ts):
   * the HUD then draws nothing, whatever the switch says, and no seat is answered.
   */
  streamHidden: boolean;
  /** Entitled, switched on and not streaming: the plates may draw. */
  showPlates: boolean;
  trialHandsLeft: number | null;
  /**
   * True when the numbers on show are the engine's latest answer and the table's socket is up. False while
   * a packet is held through a failed read ('unknown') or a reconnect: the plates keep the last known
   * numbers, marked not live, until a fresh packet arrives (wave 3, 2026-12-06).
   */
  live: boolean;
  seatFor: (userId: string | null | undefined) => PlayerHudSeat | null;
}

const realViewer = (viewerId: string | null | undefined): string | null =>
  viewerId && viewerId !== 'guest' ? viewerId : null;

/** How long after the last tap in the plate picker the table is asked again. */
const PLAYER_HUD_PLATE_SETTLE_MS = 700;

export function usePlayerHud(
  tableId: string | null | undefined,
  options: UsePlayerHudOptions = {}
): PlayerHudView {
  const viewerId = realViewer(options.viewerId);
  const table = tableId ?? null;
  const { seatKey = '', handNumber = null, connected = true } = options;

  const subscribe = useCallback(
    (listener: () => void) => subscribePlayerHudTable(viewerId, table, listener),
    [viewerId, table]
  );
  const state = useSyncExternalStore(
    subscribe,
    () => readPlayerHudTable(viewerId, table),
    () => readPlayerHudTable(viewerId, table)
  );
  const switchedOn = useSyncExternalStore(
    subscribePlayerHudSwitch,
    readPlayerHudSwitch,
    readPlayerHudSwitch
  );

  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!viewerId || !table) return undefined;
    const scope = `${viewerId}:${table}`;
    const first = asked.current !== scope;
    // Switched off: the first answer is enough until the viewer switches it on again.
    if (!first && !switchedOn) return undefined;
    const timer = setTimeout(() => {
      if (first) clearPlayerHudBackoff(table, viewerId);
      asked.current = scope;
      requestPlayerHudTable(viewerId, table);
    }, PLAYER_HUD_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [viewerId, table, seatKey, handNumber, switchedOn]);

  // A new plate choice is asked for once the viewer has stopped tapping, not once per tap.
  useEffect(() => {
    if (!viewerId || !table) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = subscribePlayerHudPlateChoice(() => {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        refreshPlayerHudTable(viewerId, table);
      }, PLAYER_HUD_PLATE_SETTLE_MS);
    });
    return () => {
      stop();
      if (timer !== null) clearTimeout(timer);
    };
  }, [viewerId, table]);

  const packet = state.packet;
  const access = packet?.access ?? null;
  const entitled = playerHudRenders(access);
  const streamStatus = useHudStreamStatus(viewerId, entitled);
  const streamHidden = streamStatus === 'live';
  // Withhold opponent numbers until this viewer receives their own broadcast status.
  const streamChecked = streamStatus !== 'unknown';
  const seatFor = useCallback(
    (userId: string | null | undefined): PlayerHudSeat | null => {
      // Hidden means nothing: a streaming viewer's seats answer no numbers at all.
      if (streamHidden) return null;
      if (!streamChecked || !userId || !packet || !playerHudRenders(packet.access)) return null;
      return Object.prototype.hasOwnProperty.call(packet.seats, userId)
        ? (packet.seats[userId] ?? null)
        : null;
    },
    [packet, streamHidden, streamChecked]
  );

  const trialHandsLeft =
    access === 'trial' && typeof packet?.trialHandsLeft === 'number'
      ? Math.max(0, Math.floor(packet.trialHandsLeft))
      : null;
  const status = state.status;
  const live = status === 'ok' && connected;
  // One object per change, so the seats that read it re-render only when something moved.
  return useMemo(
    () => ({
      live,
      status,
      packet,
      access,
      entitled,
      switchedOn,
      setSwitchedOn: writePlayerHudSwitch,
      streamHidden,
      showPlates: entitled && switchedOn && !streamHidden && streamChecked,
      trialHandsLeft,
      seatFor,
    }),
    [
      live,
      status,
      packet,
      access,
      entitled,
      switchedOn,
      streamHidden,
      streamChecked,
      trialHandsLeft,
      seatFor,
    ]
  );
}
