import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ErrorState, PermissionState } from '../common/EmptyState';
import PageSkeleton from '../common/PageSkeleton';
import { useUserStore } from '../../stores/useUserStore';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import {
  canUseStandaloneClubCreationRoute,
  gameCreationDeniedMessage,
  type GameCreationAccess,
} from '../../lib/gameCreationAccess';
import { fetchGameCreationAccess } from '../../services/GameAccessService';

/**
 * Authoritative gate for game builders. Unlike ClubMemberGuard, this admits a
 * union owner/admin who manages a member club without requiring that operator
 * to also be a member of every club in the union.
 */
export default function GameCreationGuard({ children }: { children: ReactNode }) {
  const { clubId } = useParams<{ clubId: string }>();
  const user = useUserStore((s) => s.user);
  const navigate = useNavigate();
  const scopeKey = `${user?.id ?? ''}:${clubId ?? ''}`;
  const [attempt, setAttempt] = useState(0);
  const [verdict, setVerdict] = useState<{
    key: string;
    access: GameCreationAccess | null;
    error: string | null;
  } | null>(null);

  useEffect(() => {
    if (!user?.id || !clubId) return;
    const controller = new AbortController();
    let cancelled = false;

    void (async () => {
      try {
        const resolvedClubId = await resolveClubUUID(clubId, controller.signal);
        if (cancelled) return;
        const access = await fetchGameCreationAccess(resolvedClubId, controller.signal);
        if (cancelled) return;
        setVerdict({ key: scopeKey, access, error: null });
      } catch (cause) {
        if (cancelled || controller.signal.aborted) return;
        setVerdict({
          key: scopeKey,
          access: null,
          error:
            cause instanceof Error ? cause.message : 'Game Creation Access Could Not Be Verified.',
        });
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [clubId, user?.id, scopeKey, attempt]);

  if (!user?.id || !clubId) {
    return (
      <PermissionState
        description="Sign In And Select A Club To Create Games."
        onBack={() => navigate(clubId ? `/clubs/${clubId}` : '/', { replace: true })}
      />
    );
  }
  if (!verdict || verdict.key !== scopeKey) return <PageSkeleton variant="default" />;
  if (verdict.error) {
    return <ErrorState message={verdict.error} onRetry={() => setAttempt((n) => n + 1)} />;
  }
  const access = verdict.access;
  if (!access) return <PageSkeleton variant="default" />;

  if (!canUseStandaloneClubCreationRoute(access)) {
    return (
      <PermissionState
        description={
          access.allowed && access.unionId
            ? 'This Club Is Managed By A Union. Create Games From The Union Console.'
            : gameCreationDeniedMessage(access)
        }
        onBack={() => navigate(`/clubs/${clubId}`, { replace: true })}
      />
    );
  }

  return <Fragment key={scopeKey}>{children}</Fragment>;
}
