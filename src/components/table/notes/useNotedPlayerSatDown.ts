/**
 * A NOTED PLAYER SAT DOWN (2026-12-03).
 *
 * When a player the viewer holds a note on takes a seat at a table the viewer
 * has open (seated or watching), the viewer is told once, by a toast. The
 * post-it already marks the players who were seated when the table opened;
 * this is for the one who walks in mid-session, whose post-it appears on a
 * chair the viewer may not be looking at.
 *
 * The rule (who, when, once) is seatNoteLogic.noteSatDownArrivals. This hook
 * only keeps its memory for the life of the table and speaks the result. The
 * memory is a ref, so a re-render or a repeated engine frame cannot announce
 * anyone twice, and a new table id starts a new memory.
 */
import { useEffect, useRef } from 'react';
import { useToast } from '../../common/Toast';
import {
  newSatDownMemory,
  noteSatDownArrivals,
  noteSatDownMessage,
  type NoteSeat,
} from './seatNoteLogic';

export interface NotedPlayerSatDownInput {
  tableId: string | null | undefined;
  viewerId: string | null | undefined;
  players: readonly (NoteSeat | null | undefined)[];
  /** The gated marker map: the table passes an empty map when anonymous. */
  noted: ReadonlyMap<string, string>;
  /**
   * The engine's first snapshot for this table has arrived. The roster in
   * `players` may still be the pre-snapshot seed on the render that first
   * says so (the table applies a snapshot to its state one render later), so
   * the hook waits for `players` to change once after this turns true before
   * it remembers anyone: a seed that was empty or partial must never make
   * the whole table look like arrivals.
   */
  engineReady: boolean;
}

export function useNotedPlayerSatDown({
  tableId,
  viewerId,
  players,
  noted,
  engineReady,
}: NotedPlayerSatDownInput): void {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const memoryRef = useRef(newSatDownMemory(tableId ?? null));
  /* The roster as it stood when the engine first answered for this table. */
  const seedRef = useRef<{ players: unknown } | null>(null);

  useEffect(() => {
    if (memoryRef.current.tableId !== (tableId ?? null)) {
      memoryRef.current = newSatDownMemory(tableId ?? null);
      seedRef.current = null;
    }
    if (!engineReady) {
      seedRef.current = null;
    } else if (seedRef.current === null) {
      seedRef.current = { players };
    }
    const rosterReady =
      engineReady && (memoryRef.current.primed || seedRef.current?.players !== players);
    const arrivals = noteSatDownArrivals(memoryRef.current, {
      players,
      noted,
      viewerId,
      rosterReady,
    });
    for (const arrival of arrivals) toastRef.current.info(noteSatDownMessage(arrival.name));
  }, [tableId, viewerId, players, noted, engineReady]);
}

export default useNotedPlayerSatDown;
