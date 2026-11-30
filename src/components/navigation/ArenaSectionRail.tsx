import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  getActiveArenaSectionPath,
  getArenaSectionNavigation,
} from '../../config/arenaSectionNavigation';
import { useClubWorkspace } from '../../contexts/ClubWorkspaceContext';
import { withClubContext } from '../../utils/clubScopedPath';
import styles from './ArenaSectionRail.module.css';
import { useCanCreateUnion, useCanOperateUnionNetwork } from '../../hooks/useCanCreateUnion';
import { useAuthUser } from '../../hooks/useAuthUser';
import { unionService } from '../../services/UnionService';
import { reportError } from '../../utils/errorReporter';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';

interface UnionRailAuthority {
  unionId: string;
  unionRef: string;
  userId: string;
  revision: number;
  canOversee: boolean;
  canManageGames: boolean;
}

export default function ArenaSectionRail() {
  const location = useLocation();
  const { canCreateUnion } = useCanCreateUnion();
  const { canOperateUnionNetwork } = useCanOperateUnionNetwork();
  const { user } = useAuthUser();
  const unionRouteRef = useMemo(() => {
    const match = location.pathname.match(/^\/unions\/([^/]+)/);
    if (!match || match[1] === 'create') return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }, [location.pathname]);
  const [unionAuthority, setUnionAuthority] = useState<UnionRailAuthority | null>(null);
  const [authorityRevision, setAuthorityRevision] = useState(0);
  /** Bumped by a recheck: re-read the union doors without closing them first. */
  const [authorityRecheck, setAuthorityRecheck] = useState(0);
  const authorityInputsRef = useRef('');
  /* This is the rail in Dan's 2026-09-02 screenshot — PLAY RECORDS / OVERVIEW
     / TOURNAMENTS / RESULTS / HANDS / SESSIONS / LEADERBOARDS. Its items are
     module-level constants with no club in scope, so every tab was a one-way
     door out of the club: arrive at Leaderboards carrying Deep Stack Society,
     click Sessions, and the club is gone. Reading the workspace here keeps
     the whole strip inside whichever club the current URL names. */
  const { routeClubId } = useClubWorkspace();

  useMasterBusSubscription('UNION_UPDATED', (payload) => {
    if (
      unionRouteRef &&
      (!unionAuthority ||
        unionAuthority.unionRef !== unionRouteRef ||
        !payload.unionId ||
        payload.unionId === unionAuthority.unionId ||
        payload.unionId === unionRouteRef)
    ) {
      setAuthorityRevision((current) => current + 1);
    }
  });
  useMasterBusSubscription('GAME_MANAGEMENT_ACCESS_CHANGED', (payload) => {
    if (!unionRouteRef) return;
    // A recheck re-reads the doors quietly; a real change closes them first.
    if (payload?.recheck) setAuthorityRecheck((current) => current + 1);
    else setAuthorityRevision((current) => current + 1);
  });

  useEffect(() => {
    let live = true;
    /* A RECHECK KEEPS THE DOORS WHILE IT ASKS (2026-11-29). Every tab return
       announces an access change with `recheck`; clearing the union authority
       before re-reading made the privileged links vanish and come back each
       time. When only the recheck moved, the answer on screen stays until the
       new one lands, and stays if any part of the read fails. */
    const inputs = [user?.id ?? '', unionRouteRef ?? '', authorityRevision].join('|');
    const quiet = authorityInputsRef.current === inputs;
    authorityInputsRef.current = inputs;
    if (!quiet) setUnionAuthority(null);
    if (!user?.id || !unionRouteRef) {
      return () => {
        live = false;
      };
    }

    const resolveAuthority = async () => {
      try {
        const { resolveUnionUUID } = await import('../../utils/unionIdResolver');
        const unionId = await resolveUnionUUID(unionRouteRef);
        if (!live || !unionId) return;

        const [overseer, gameManager] = await Promise.allSettled([
          unionService.canOverseeUnion(unionId),
          unionService.isUnionAdmin(unionId, user.id),
        ]);
        if (!live) return;
        if (overseer.status === 'rejected') {
          reportError(overseer.reason, 'ArenaSectionRail.union_overseer_authority', { unionId });
        }
        if (gameManager.status === 'rejected') {
          reportError(gameManager.reason, 'ArenaSectionRail.union_game_authority', { unionId });
        }
        if (quiet && (overseer.status === 'rejected' || gameManager.status === 'rejected')) return;
        setUnionAuthority({
          unionId,
          unionRef: unionRouteRef,
          userId: user.id,
          revision: authorityRevision,
          canOversee: overseer.status === 'fulfilled' && overseer.value,
          canManageGames: gameManager.status === 'fulfilled' && gameManager.value,
        });
      } catch (error) {
        if (live) {
          reportError(error, 'ArenaSectionRail.union_route_authority', {
            unionRef: unionRouteRef,
          });
        }
      }
    };
    void resolveAuthority();

    return () => {
      live = false;
    };
  }, [authorityRecheck, authorityRevision, unionRouteRef, user?.id]);

  const authorityForCurrentUnion =
    unionAuthority &&
    unionAuthority.unionRef === unionRouteRef &&
    unionAuthority.userId === user?.id &&
    unionAuthority.revision === authorityRevision
      ? unionAuthority
      : null;
  const section = getArenaSectionNavigation(location.pathname, {
    canCreateUnion,
    canOperateUnionNetwork,
    canOverseeCurrentUnion: authorityForCurrentUnion?.canOversee === true,
    canManageCurrentUnionGames: authorityForCurrentUnion?.canManageGames === true,
  });

  if (!section) return null;

  /* Active state is matched on the BARE path, before the club is stamped —
     `getActiveArenaSectionPath` compares pathnames, and a query string would
     never equal one. Stamping happens only on the `to` prop below. */
  const activePath = getActiveArenaSectionPath(location.pathname, section.items);

  return (
    <nav
      className={styles.rail}
      aria-label={`${section.label} Sections`}
      data-arena-section={section.id}
    >
      <div className={styles.chassis}>
        <div className={styles.identity} aria-hidden="true">
          <span className={styles.statusLight} />
          <span>{section.label}</span>
        </div>
        <ul className={styles.items}>
          {section.items.map((item) => {
            const isActive = item.path === activePath;
            return (
              <li key={item.path}>
                <Link
                  className={`${styles.item} ${isActive ? styles.active : ''}`}
                  to={withClubContext(item.path, routeClubId)}
                  aria-current={isActive ? 'page' : undefined}
                >
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </nav>
  );
}
