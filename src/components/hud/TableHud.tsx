/**
 * THE SMARTER HUD AT A TABLE: the one place the live table page hands its state to the HUD (2026-12-06).
 *
 * WHY THIS FILE EXISTS. src/pages/TablePage.tsx is the most edited file in the repo. Every HUD change that touched
 * it collided with another lane's table change (three merge conflicts on 2026-12-06 alone, each on the lines
 * around the provider). The table page now mounts this component with the raw table facts and never decides
 * anything about the HUD itself; HUD rules live here, beside the HUD.
 *
 * THE RULES IT APPLIES.
 * - Only a seated viewer asks the engine for opponent stats (heroSeat > 0). An observer, a railbird or a player
 *   between seats asks nothing, so no 403 backoff is started for a viewer who later sits down.
 * - The table's foreground state is passed through, so a background tab's sheet closes on a tab switch.
 * - When a tournament moves the player to another table, the session recap moves with him.
 */
import type { ReactNode } from 'react';
import { PlayerHudProvider } from './PlayerHudContext';
import { moveHudSessionRecap } from '../../services/playerHud/hudSessionRecap';

export interface TableHudProps {
  tableId: string | null | undefined;
  /** The signed-in user id (or 'guest'). */
  userId: string | null | undefined;
  /** The viewer's seat number at this table; 0 or less when not seated. */
  heroSeat: number;
  showingPublicHand: boolean;
  handNumber?: number | null;
  /** True while this table is the foreground tab. */
  active: boolean;
  /**
   * False while the table's socket is reconnecting (wave 3): the plates keep their last numbers, marked not
   * live, until a fresh packet arrives. Defaults to true.
   */
  connected?: boolean;
  children: ReactNode;
}

/** The viewer id the HUD may ask for: the user only while he holds a seat at this table. */
export function tableHudViewerId(
  userId: string | null | undefined,
  heroSeat: number
): string | null {
  return heroSeat > 0 && userId ? userId : null;
}

export function TableHud({
  tableId,
  userId,
  heroSeat,
  showingPublicHand,
  handNumber,
  active,
  connected = true,
  children,
}: TableHudProps) {
  return (
    <PlayerHudProvider
      tableId={tableId}
      viewerId={tableHudViewerId(userId, heroSeat)}
      handNumber={handNumber}
      active={active}
      connected={connected}
      showingPublicHand={showingPublicHand}
    >
      {children}
    </PlayerHudProvider>
  );
}

/** A tournament moved the player from one table to another: the HUD session recap follows him. */
export function followTableHud(
  userId: string | null | undefined,
  fromTableId: string,
  toTableId: string
): void {
  moveHudSessionRecap(userId, fromTableId, toTableId);
}
