/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  CLUB CHANGE HISTORY PAGE — #SmarterDesign (Dan 2026-11-28)
 * ═══════════════════════════════════════════════════════════════════════════
 * Dedicated Club Player Change History audit trail opened from the Hamburger
 * Menu under Club Operations. Keeps Player Management focused on the
 * directory while preserving staff-only access and real-time audit reads.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import ArenaWorkspaceHeader from '../../components/lobby/ArenaWorkspaceHeader';
import PageSkeleton from '../../components/common/PageSkeleton';
import PlayerChangeHistory from '../../components/club/PlayerChangeHistory';
import { ChangeHistoryCase } from '../../components/club/RosterRecords';
import { useAuthUser } from '../../hooks/useAuthUser';
import ClubRosterService from '../../services/ClubRosterService';
import { reportError } from '../../utils/errorReporter';
import { ClubNotFoundError, resolveClubUUIDStrict } from '../../utils/strictClubIdResolver';
import '../ClubMembersPage.css';
import '../../components/club/RosterRecords.css';

const STAFF_HISTORY_ROLES = new Set(['owner', 'co_owner', 'admin']);

export default function ClubChangeHistoryPage() {
  const { clubId: routeClubId } = useParams<{ clubId: string }>();
  const routeClub = (routeClubId || '').trim();
  const { user } = useAuthUser();

  const [resolvedClubId, setResolvedClubId] = useState<string | null>(null);
  const [viewerRole, setViewerRole] = useState<string>('player');
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [accessDenied, setAccessDenied] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const scopeKey = `${routeClub}:${user?.id ?? ''}`;
  const scopeRef = useRef({ key: scopeKey });
  if (scopeRef.current.key !== scopeKey) {
    scopeRef.current = { key: scopeKey };
  }
  const abortRef = useRef<AbortController | null>(null);

  const loadScope = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const scope = scopeRef.current;

    setLoading(true);
    setNotFound(false);
    setAccessDenied(false);
    setLoadError(false);
    setResolvedClubId(null);
    setViewerRole('player');

    if (!routeClub) {
      setNotFound(true);
      setLoading(false);
      return;
    }

    try {
      const id = await resolveClubUUIDStrict(routeClub);
      if (controller.signal.aborted || scopeRef.current !== scope) return;
      const summary = await ClubRosterService.getSummary(id, controller.signal);
      if (controller.signal.aborted || scopeRef.current !== scope) return;
      if (!summary || !STAFF_HISTORY_ROLES.has(summary.viewer_role)) {
        setAccessDenied(true);
        setLoading(false);
        return;
      }
      setResolvedClubId(id);
      setViewerRole(summary.viewer_role);
      setLoading(false);
    } catch (error) {
      if (controller.signal.aborted || scopeRef.current !== scope) return;
      reportError(error, 'ClubChangeHistoryPage.loadScope');
      if (error instanceof ClubNotFoundError) setNotFound(true);
      else setLoadError(true);
      setLoading(false);
    }
  }, [routeClub]);

  useEffect(() => {
    void loadScope();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadScope, user?.id]);

  const canViewChangeHistory = Boolean(
    resolvedClubId && user?.id && !accessDenied && STAFF_HISTORY_ROLES.has(viewerRole)
  );

  return (
    <div className="club-members-page arena-workspace" aria-busy={loading}>
      <div className="roster-records__nav">
        <Link to={`/clubs/${routeClub}/members`} className="roster-records__back">
          ‹ Back To Players
        </Link>
      </div>

      <ArenaWorkspaceHeader
        area="members"
        title="Change History"
        context={
          routeClub && !/^[0-9a-f]{8}-/i.test(routeClub)
            ? routeClub.replace(/[-_]/g, ' ')
            : undefined
        }
        id="change-history-page-title"
      />

      {loading ? (
        <PageSkeleton variant="list" />
      ) : notFound ? (
        <div className="members-error" role="alert">
          We Could Not Find That Club.
        </div>
      ) : accessDenied ? (
        <div className="members-error" role="alert">
          Change History Is Available Only To Club Staff.
        </div>
      ) : loadError ? (
        <div className="members-error" role="alert">
          Could Not Load Change History.
          <button type="button" className="members-export" onClick={() => void loadScope()}>
            Try Again
          </button>
        </div>
      ) : (
        canViewChangeHistory &&
        resolvedClubId &&
        user?.id && (
          <div className="members-roster-footer">
            <ChangeHistoryCase>
              <PlayerChangeHistory
                key={`history:${resolvedClubId}:${user.id}`}
                clubId={resolvedClubId}
                viewerId={user.id}
                enabled={canViewChangeHistory}
                defaultOpen
              />
            </ChangeHistoryCase>
          </div>
        )
      )}
    </div>
  );
}
