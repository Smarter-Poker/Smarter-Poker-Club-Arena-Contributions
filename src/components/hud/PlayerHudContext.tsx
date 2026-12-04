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
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { usePlayerHud } from '../../hooks/usePlayerHud';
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

  const [sheet, setSheet] = useState<HudSheetTarget | null>(null);
  const openSheet = useCallback((target: HudSheetTarget) => setSheet(target), []);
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
