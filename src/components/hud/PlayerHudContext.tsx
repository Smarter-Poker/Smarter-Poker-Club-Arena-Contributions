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
import { noteHudSessionPacket } from '../../services/playerHud/hudSessionRecap';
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
  children: ReactNode;
}

export function PlayerHudProvider({
  tableId,
  viewerId,
  handNumber,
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
  const hud = usePlayerHud(tableId, { viewerId, seatKey, handNumber });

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
  const lastAccess = useRef<{ scope: string; access: PlayerHudAccess | null }>({
    scope: '',
    access: null,
  });
  useEffect(() => {
    const scope = `${viewerId ?? ''}:${tableId ?? ''}`;
    const previous = lastAccess.current.scope === scope ? lastAccess.current.access : null;
    if (hud.access !== null) lastAccess.current = { scope, access: hud.access };
    for (const step of hudFunnelStepsForView(previous, hud.access, hud.trialHandsLeft)) {
      void recordHudFunnelEvent(viewerId, step, { access: hud.access, tableId });
    }
  }, [viewerId, tableId, hud.access, hud.trialHandsLeft]);

  const [sheet, setSheet] = useState<HudSheetTarget | null>(null);
  const access = hud.access;
  const openSheet = useCallback(
    (target: HudSheetTarget) => {
      setSheet(target);
      for (const step of hudFunnelStepsForSheet(access)) {
        void recordHudFunnelEvent(viewerId, step, { access, tableId, handNumber });
      }
    },
    [access, viewerId, tableId, handNumber]
  );
  const closeSheet = useCallback(() => setSheet(null), []);
  // A sheet belongs to the table and viewer it was opened for.
  useEffect(() => setSheet(null), [tableId, viewerId]);
  // Losing access (a trial that ran out, the switch turned off) closes it.
  useEffect(() => {
    if (!hud.showPlates) setSheet(null);
  }, [hud.showPlates]);

  const value = useMemo<PlayerHudContextValue | null>(
    () =>
      tableId && viewerId && viewerId !== 'guest'
        ? { tableId, viewerId, hud, registerSeat, sheet, openSheet, closeSheet }
        : null,
    [tableId, viewerId, hud, registerSeat, sheet, openSheet, closeSheet]
  );
  return <PlayerHudContext.Provider value={value}>{children}</PlayerHudContext.Provider>;
}
