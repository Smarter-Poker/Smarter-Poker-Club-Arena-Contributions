import { Fragment, useEffect, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { masterBus } from '../../core/MasterBus';
import { useClubWorkspace } from '../../contexts/ClubWorkspaceContext';
import { useUserStore } from '../../stores/useUserStore';
import { clearClubPrivateReadCaches } from '../../lib/clubPrivateReadCaches';
export { clearClubPrivateReadCaches } from '../../lib/clubPrivateReadCaches';

/** Only private reporting/management routes restart. Cashier drafts and tables stay mounted. */
export function isPrivateClubDataRoute(path: string): boolean {
  return (
    /\/clubs\/[^/]+\/(members|roster-export|change-history|data|agents|agent-dashboard|dashboard-full|operations|finance|control|applicants|table-management|settings|blacklist|anti-cheat|lightning|bomb-pot-report|financials|settlement|insurance-report|wheel-operations|diamond-games-operations|diamond-costs|reports|hand-review|disputes|welcome-message|banner-displays|advertise)(\/|$)/.test(
      path
    ) ||
    /\/clubs\/[^/]+\/tables\/[^/]+\/bomb-settings(\/|$)/.test(path) ||
    /\/clubs\/[^/]+\/cashier\/statements(\/|$)/.test(path)
  );
}

/** One player's record keeps its drafts and withdraws capabilities in place. */
function isMemberDetailRoute(path: string): boolean {
  return /(?:^|\/)clubs\/[^/]+\/members\/[^/]+\/?$/.test(path);
}

/**
 * A PRIVATE PAGE RESTARTS ONLY WHEN THE VIEWER'S VERIFIED ACCESS CHANGES
 * (2026-12-01).
 *
 * Every access signal clears this viewer's private read caches. Whether the
 * mounted page is thrown away is decided by what the club workspace has
 * VERIFIED for this viewer in this club (role, membership status, platform
 * staff), never by the signal itself:
 *
 * - 2026-11-29: a tab return's recheck restarted Player Management on every
 *   return, in every tab ("KEEPS RESETTING").
 * - 2026-12-01: the database's `member_scope_changed` goes to every upline
 *   of a member whose row changed. For a club owner that is every join,
 *   leave and agent move in the club (about 20 an hour on KINGS CLUB, most of
 *   them Post-Deploy check accounts), and each one restarted every open
 *   Players page: search, scroll and cards gone, every read sent again.
 *
 * The workspace re-verifies on every access signal and on the viewer's own
 * club_members row. A changed answer (a role, a status) re-keys the page; a
 * lost membership or capability closes it through ClubMemberGuard and
 * ClubCapabilityGuard. Pinned by
 * tests/a-scope-change-below-you-never-restarts-player-management.law.test.tsx
 * and tests/player-management-is-not-restarted-by-a-tab-return.law.test.tsx.
 */
export default function ClubPrivateDataBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const { clubUUID, clubRole, membershipStatus, isPlatformStaff } = useClubWorkspace();
  const userId = useUserStore((state) => state.user?.id);
  useEffect(
    () =>
      masterBus.subscribe('GAME_MANAGEMENT_ACCESS_CHANGED', (event) => {
        const payload = event.payload;
        if (!clubUUID || !userId || (payload.clubId && payload.clubId !== clubUUID)) return;
        if (payload.userId && payload.userId !== userId) return;
        clearClubPrivateReadCaches(userId, clubUUID);
      }),
    [clubUUID, userId]
  );
  // Cashier drafts, tables and one player's record keep their work across a
  // role change: they re-check what they show in place.
  const verifiedAccess =
    isPrivateClubDataRoute(pathname) && !isMemberDetailRoute(pathname)
      ? `:${clubRole ?? ''}:${membershipStatus ?? ''}:${isPlatformStaff ? 'staff' : ''}`
      : '';
  return <Fragment key={`${userId}:${clubUUID}${verifiedAccess}`}>{children}</Fragment>;
}
