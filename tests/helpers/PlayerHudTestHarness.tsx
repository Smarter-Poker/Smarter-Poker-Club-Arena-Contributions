/** The real Smarter HUD provider round a test's seats, for the stand-in table of playerHudTestKit.ts. */
import type { ReactNode } from 'react';
import { PlayerHudProvider } from '../../src/components/hud/PlayerHudContext';
import { TABLE_ID, VIEWER_ID } from './playerHudTestKit';

export function HudHarness({
  children,
  handNumber = 1,
  viewerId = VIEWER_ID,
}: {
  children: ReactNode;
  handNumber?: number;
  viewerId?: string;
}) {
  return (
    <PlayerHudProvider tableId={TABLE_ID} viewerId={viewerId} handNumber={handNumber}>
      {children}
    </PlayerHudProvider>
  );
}
