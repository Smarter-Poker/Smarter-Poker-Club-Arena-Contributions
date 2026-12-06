/** The real Smarter HUD provider round a test's seats, for the stand-in table of playerHudTestKit.ts. */
import type { ReactNode } from 'react';
import { PlayerHudProvider } from '../../src/components/hud/PlayerHudContext';
import { TABLE_ID, VIEWER_ID } from './playerHudTestKit';

export function HudHarness({
  children,
  handNumber = 1,
  viewerId = VIEWER_ID,
  tableId = TABLE_ID,
  active = true,
}: {
  children: ReactNode;
  handNumber?: number;
  viewerId?: string;
  tableId?: string;
  active?: boolean;
}) {
  return (
    <PlayerHudProvider
      tableId={tableId}
      viewerId={viewerId}
      handNumber={handNumber}
      active={active}
    >
      {children}
    </PlayerHudProvider>
  );
}
