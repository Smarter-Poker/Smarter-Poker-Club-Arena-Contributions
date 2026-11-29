import { lazy, Suspense } from 'react';
import { useLocation } from 'react-router-dom';
import { getClubOperationContext } from '../../config/clubOperationsNavigation';
import { useClubNavigationAccess } from '../../hooks/useClubNavigationAccess';
import { isDiamondArenaClubKey } from '../../lib/constants';

/**
 * The compact sibling rail for club staff pages. The fuller tool inventory
 * lives at /clubs/:clubId/operations; this rail keeps the highest-frequency
 * destinations one action away without rebuilding each page.
 *
 * This half is the part that must live in the entry chunk, because AppLayout
 * mounts it on every page. It answers one question - is this a club operations
 * route, and is the viewer staff - and nothing here queries. The reading half
 * is ClubOperationsRailBody, loaded only when the answer is yes. See the note
 * at the top of that file.
 */
/**
 * PLAYER MANAGEMENT CARRIES NO RAIL (Dan 2026-11-29): "CLUB OPERATIONS, IS NOT
 * SUPPOSED TO APPEAR ON TOP OF THE PLAYER MANAGEMENT PAGE, ITS SUPPOSED TO BE
 * INSIDE THE HAMBURGER MENU." Player Management and the player records under
 * it open straight onto the page; staff reach Club Operations from the
 * hamburger menu's Club Operations link. Pinned by
 * tests/club-operations-is-not-on-player-management.law.test.ts.
 */
export function isPlayerManagementRoute(pathname: string): boolean {
  return /^\/clubs\/[^/]+\/members(?:\/|$)/.test(pathname);
}

export default function ClubOperationsRail() {
  const location = useLocation();
  const clubId = isPlayerManagementRoute(location.pathname)
    ? null
    : getClubOperationContext(location.pathname);
  const isDiamondArena = isDiamondArenaClubKey(clubId);
  const access = useClubNavigationAccess(clubId);

  if (isDiamondArena) return null;
  if (!clubId || access.loading || access.error || !access.isClubStaff) return null;

  /* No fallback: a rail that flashes an empty chassis and then fills is worse
     than one that arrives complete a beat later. */
  return (
    <Suspense fallback={null}>
      <ClubOperationsRailBody clubId={clubId} access={access} />
    </Suspense>
  );
}

const ClubOperationsRailBody = lazy(() => import('./ClubOperationsRailBody'));
