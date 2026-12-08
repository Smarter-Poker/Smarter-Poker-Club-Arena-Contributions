/**
 * THE SMARTER HUD: one table's HUD state, shared by its seat plates, its key and its sheet (2026-12-03).
 *
 * TablePage wraps its tree in <PlayerHudProvider>. Each opponent seat mounts a <HudSeatPlate>, which tells
 * the provider who is sitting there; the provider turns that into the seat key usePlayerHud watches, so a
 * seat change asks the engine once and the page passes nothing but its table, its viewer and its hand.
 *
 * Outside a provider (a harness, a simulator page, a unit test of a seat) the context is null and every
 * HUD component renders nothing.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePlayerHud } from '../../hooks/usePlayerHud';
import { useHudNoteTags } from './useHudNoteTags';
import { noteHudSessionPacket } from '../../services/playerHud/hudSessionRecap';
import { syncPlayerHudPlatePrefs } from '../../services/playerHud/PlayerHudService';
import {
  hudFunnelStepsForSheet,
  hudFunnelStepsForView,
  recordHudFunnelEvent,
} from '../../services/playerHud/hudFunnel';
import type { PlayerHudAccess } from '../../services/playerHud/playerHudTypes';
import {
  PlayerHudContext,
  type HudSheetTarget,
  type PlayerHudContextValue,
} from './playerHudContextValue';

export interface PlayerHudProviderProps {
  tableId: string | null | undefined;
  /** The signed-in viewer's user id ('guest' and empty ask nothing and render nothing). */
  viewerId: string | null | undefined;
  handNumber?: number | null;
  /** True while this table is the foreground active tab (defaults to true). */
  active?: boolean;
  /** False while the table's socket is reconnecting: the plates keep their numbers, marked not live. */
  connected?: boolean;
  children: ReactNode;
}

export function PlayerHudProvider({
  tableId,
  viewerId,
  handNumber,
  active = true,
  connected = true,
  children,
}: PlayerHudProviderProps) {
  const [seated, setSeated] = useState<Record<string, number>>({});
  const registerSeat = useCallback((userId: string) => {
    setSeated((held) => ({ ...held, [userId]: (held[userId] ?? 0) + 1 }));
    return () => {
      setSeated((held) => {
        const left = (held[userId] ?? 0) - 1;
        const next = { ...held };
        if (left > 0) next[userId] = left;
        else delete next[userId];
        return next;
      });
    };
  }, []);
  const seatKey = useMemo(() => Object.keys(seated).sort().join(','), [seated]);
  const hud = usePlayerHud(tableId, { viewerId, seatKey, handNumber, connected });
  const realViewer = viewerId && viewerId !== 'guest' ? viewerId : null;
  // The viewer's own note tags, read only while the plates may draw (an entitled viewer, switched on).
  const noteTagsFor = useHudNoteTags(realViewer, seatKey, hud.showPlates);
  // The plate choice saved on the account (wave 3): read once per session, the first time an entitled
  // viewer sees a table. The account copy wins over this device's copy when they differ.
  useEffect(() => {
    if (realViewer && hud.entitled) void syncPlayerHudPlatePrefs(realViewer);
  }, [realViewer, hud.entitled]);

  // The session recap (src/services/playerHud/hudSessionRecap.ts): count what the HUD showed this viewer.
  useEffect(() => {
    noteHudSessionPacket({
      viewerId,
      tableId,
      access: hud.access,
      showing: hud.showPlates,
      seatIds: hud.packet ? Object.keys(hud.packet.seats) : [],
      handNumber,
      trialHandsLeft: hud.trialHandsLeft,
    });
  }, [viewerId, tableId, hud.access, hud.showPlates, hud.packet, handNumber, hud.trialHandsLeft]);

  // The conversion funnel (src/services/playerHud/hudFunnel.ts): steps the engine's answer reaches.
  // Gate trial_started / vip_access_seen on at least one opponent plate actually showing so sitting alone
  // at 1/9 or keeping the HUD switched off never burns trial_started, while preserving trial_completed on
  // a 'trial' -> 'locked' transition.
  const platesVisible = hud.showPlates && !!hud.packet && Object.keys(hud.packet.seats).length > 0;
  const lastAccess = useRef<{ scope: string; access: PlayerHudAccess | null }>({
    scope: '',
    access: null,
  });
  useEffect(() => {
    const scope = `${viewerId ?? ''}:${tableId ?? ''}`;
    const previous = lastAccess.current.scope === scope ? lastAccess.current.access : null;
    if (!platesVisible && !(previous === 'trial' && hud.access === 'locked')) return;
    if (hud.access !== null) lastAccess.current = { scope, access: hud.access };
    for (const step of hudFunnelStepsForView(previous, hud.access, hud.trialHandsLeft)) {
      void recordHudFunnelEvent(viewerId, step, { access: hud.access, tableId });
    }
  }, [viewerId, tableId, platesVisible, hud.access, hud.trialHandsLeft]);

  const [sheet, setSheet] = useState<{
    viewerId: string;
    tableId: string;
    target: HudSheetTarget;
  } | null>(null);
  const access = hud.access;
  const openSheet = useCallback(
    (target: HudSheetTarget) => {
      if (!active || !hud.showPlates || !realViewer || !tableId) return;
      setSheet({ viewerId: realViewer, tableId, target });
      for (const step of hudFunnelStepsForSheet(access)) {
        void recordHudFunnelEvent(viewerId, step, { access, tableId, handNumber });
      }
    },
    [active, access, hud.showPlates, realViewer, viewerId, tableId, handNumber]
  );
  const closeSheet = useCallback(() => setSheet(null), []);
  // A sheet belongs to the table and viewer it was opened for.
  useEffect(() => setSheet(null), [tableId, viewerId]);
  // Losing access, switching the HUD off, or leaving this table's tab closes any portaled sheet.
  useEffect(() => {
    if (!hud.showPlates || !active) setSheet(null);
  }, [hud.showPlates, active]);

  // Effects close the old sheet after commit; its target must be private during that commit too.
  const activeSheet =
    active && hud.showPlates && sheet && sheet.viewerId === realViewer && sheet.tableId === tableId
      ? sheet.target
      : null;
  const value = useMemo<PlayerHudContextValue | null>(
    () =>
      tableId && viewerId && viewerId !== 'guest'
        ? {
            tableId,
            viewerId,
            handNumber: typeof handNumber === 'number' ? handNumber : null,
            active,
            hud,
            registerSeat,
            sheet: activeSheet,
            openSheet,
            closeSheet,
            noteTagsFor,
          }
        : null,
    [
      tableId,
      viewerId,
      handNumber,
      active,
      hud,
      registerSeat,
      activeSheet,
      openSheet,
      closeSheet,
      noteTagsFor,
    ]
  );
  return <PlayerHudContext.Provider value={value}>{children}</PlayerHudContext.Provider>;
}
