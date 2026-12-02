/**
 * CLUB ARENA - Unions Page
 * Club networks for increased liquidity.
 *
 * #SmarterDesign (batch U1, 2026-11-28): the arena workspace. The chrome mast
 * heads the page, Create Union is the lit key under it, every union is a
 * chrome case with its figures on readout tiles and Open Union a chrome key,
 * and the empty, error and loading screens are the arena state screens. Every
 * printed figure, word and control is pinned by
 * tests/components/unionsPageIsPinned.test.tsx.
 */

import './UnionsPage.css';
import {
  ArenaEmptyState,
  ArenaErrorState,
  ArenaLoadingState,
} from '../components/common/EmptyStateArena';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { holdUnsavedWork } from '../lib/navigationGuard';
import CreateUnionModal from '../components/union/CreateUnionModal';
import PageBar from '../components/help/PageBar';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { unionService, type Union } from '../services/UnionService';
import { getUnionLevel } from '../utils/clubLevels';
import { masterBus } from '../core/MasterBus';
import { useToast } from '../components/common/Toast';
import { reportError } from '../utils/errorReporter';
import { useCanCreateUnion } from '../hooks/useCanCreateUnion';
import { COUNT_UNKNOWN, countText, type CountFigure } from '../lib/countFigure';

const unionCardAnimationStyle = (index: number) => ({
  opacity: 0,
  transform: 'translateY(12px)',
  animation: `animationsFadeInUp 0.6s ease-out ${index * 80}ms forwards`,
});

function UnionCard({
  union,
  idx,
  online,
}: {
  union: Union;
  idx: number;
  /** fn_union_online_count's answer: a number, COUNT_UNKNOWN, or null while asking. */
  online: CountFigure;
}) {
  const [memberDisplay, setMemberDisplay] = useState(0);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setMemberDisplay(union.memberCount);
      return;
    }

    const frames = new Set<number>();
    const animateNumber = (start: number, end: number, setter: (n: number) => void) => {
      const duration = 500;
      const startTime = performance.now();

      const animate = (currentTime: number) => {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);
        setter(Math.floor(start + (end - start) * progress));

        if (progress < 1) {
          const frame = requestAnimationFrame(animate);
          frames.add(frame);
        }
      };

      const frame = requestAnimationFrame(animate);
      frames.add(frame);
    };

    animateNumber(0, union.memberCount, setMemberDisplay);
    return () => frames.forEach(cancelAnimationFrame);
  }, [union.memberCount]);

  const uLevel = getUnionLevel({
    level: union.level,
    playerLevel: union.playerLevel,
    hierarchyLevel: union.hierarchyLevel,
    totalPlayers: union.totalPlayers || union.memberCount,
    hierarchyUnitsRoundedUp: union.hierarchyUnitsRoundedUp,
    playerThresholdCurrent: union.playerThresholdCurrent,
    playerThresholdNext: union.playerThresholdNext,
    hierarchyThresholdCurrent: union.hierarchyThresholdCurrent,
    hierarchyThresholdNext: union.hierarchyThresholdNext,
  });

  return (
    <article className="union-card-shell" style={unionCardAnimationStyle(idx)}>
      <Link
        to={`/unions/${union.slug || union.id}`}
        className="union-card arena-case arena-ops-case"
        aria-label={`Open ${union.name} Union`}
      >
        <div className="union-header">
          <span className="union-icon" aria-hidden="true">
            {union.avatarUrl ? (
              <img src={union.avatarUrl} alt="" loading="lazy" />
            ) : (
              union.name.charAt(0).toUpperCase()
            )}
          </span>
          <h2 className="arena-section-title">{union.name}</h2>
        </div>
        <p className="union-description">
          {union.description || 'A Connected Club Network With Shared Games And Events.'}
        </p>
        <div className="union-stats" aria-label={`${union.name} Network Statistics`}>
          <div className="union-stat arena-meter">
            <span className="stat-value">{union.clubCount.toLocaleString()}</span>
            <span className="stat-label">Clubs</span>
          </div>
          <div className="union-stat arena-meter">
            <span className="stat-value union-level" style={{ color: uLevel.color }}>
              Lv.{uLevel.level}
            </span>
            <span className="stat-label" style={{ color: uLevel.color }}>
              {uLevel.tierLabel}
            </span>
          </div>
          <div className="union-stat arena-meter">
            <span className="stat-value">{memberDisplay.toLocaleString()}</span>
            <span className="stat-label">Members</span>
          </div>
          <div className="union-stat arena-meter">
            <span className="stat-value online">{countText(online)}</span>
            <span className="stat-label">Online</span>
          </div>
        </div>
        <div
          className="union-progress"
          role="progressbar"
          aria-label={`${union.name} Level Progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={uLevel.progressPercent}
        >
          <span style={{ width: `${uLevel.progressPercent}%`, background: uLevel.gradient }} />
        </div>
        <div className="union-progress-copy">
          <span>{uLevel.progressPercent}% Complete</span>
          <span>Next: Lv.{Math.min(uLevel.level + 1, 50)}</span>
        </div>
        <span className="union-card-key">
          <span className="union-card-action">
            Open Union <span aria-hidden="true">›</span>
          </span>
        </span>
      </Link>
    </article>
  );
}

/** At most this many cards ask for their online figure, this many at a time. */
const UNION_ONLINE_ASK_LIMIT = 24;
const UNION_ONLINE_ASK_CONCURRENCY = 4;

export default function UnionsPage() {
  useEffect(() => {
    document.title = 'Unions | Smarter Poker';
  }, []);

  const toast = useToast();
  const [unions, setUnions] = useState<Union[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  /* ONLINE PER CARD IS THE DATABASE'S ANSWER (2026-10-05). The card read
     unions.online_count, a column that does not exist, so every card said 0.
     Each shown union now asks fn_union_online_count (the one definition of
     online), a few at a time and for at most UNION_ONLINE_ASK_LIMIT cards; a
     card past the limit, or whose read fails, says Unavailable. */
  const [onlineByUnion, setOnlineByUnion] = useState<ReadonlyMap<string, CountFigure>>(
    () => new Map()
  );
  const unionIdsKey = unions.map((u) => u.id).join(',');
  useEffect(() => {
    const ids = unionIdsKey ? unionIdsKey.split(',') : [];
    let alive = true;
    const answers = new Map<string, CountFigure>();
    ids.slice(UNION_ONLINE_ASK_LIMIT).forEach((id) => answers.set(id, COUNT_UNKNOWN));
    setOnlineByUnion(new Map(answers));
    const queue = ids.slice(0, UNION_ONLINE_ASK_LIMIT);
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined && alive; id = queue.shift()) {
        try {
          answers.set(id, await unionService.getOnlineCount(id));
        } catch (e) {
          reportError(e, 'UnionsPage.onlineCount');
          answers.set(id, COUNT_UNKNOWN);
        }
        if (alive) setOnlineByUnion(new Map(answers));
      }
    };
    for (let i = 0; i < UNION_ONLINE_ASK_CONCURRENCY; i++) void worker();
    return () => {
      alive = false;
    };
  }, [unionIdsKey]);
  /* Union creation is an allowlist (Dan 2026-09-04). The database refuses the
     insert for everyone else; this stops the app offering it. */
  const { canCreateUnion } = useCanCreateUnion();

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const requestVersionRef = useRef(0);

  useEffect(() => (isCreating ? holdUnsavedWork() : undefined), [isCreating]);

  const loadUnions = useCallback(
    (options?: { silent?: boolean }) => {
      const isSilent = options?.silent === true;
      const requestId = ++requestVersionRef.current;
      const isCurrent = () => mountedRef.current && requestVersionRef.current === requestId;
      if (!isSilent) {
        setLoading(true);
        setLoadError(null);
      }
      unionService
        .getUnions()
        .then((data) => {
          if (!isCurrent()) return;
          setUnions(data);
          setLoadError(null);
          setLoading(false);
        })
        .catch((err: any) => {
          if (!isCurrent()) return;
          reportError(err, 'UnionsPage.Failed_to_load_unions');
          if (!isSilent) {
            toast.error(err.message || 'Failed to load unions');
            setLoadError('Club Arena Could Not Load Union Networks Right Now.');
          }
          setLoading(false);
        });
    },
    [toast]
  );

  useVisibilityRefresh(() => loadUnions({ silent: true }));

  useEffect(() => {
    loadUnions();

    const silentRefresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      loadUnions({ silent: true });
    };
    // Refresh when club membership or union data changes (debounced, visible tab only)
    const unsubJoined = masterBus.subscribeDebounced('CLUB_JOINED', silentRefresh, 500);
    const unsubLeft = masterBus.subscribeDebounced('CLUB_LEFT', silentRefresh, 500);
    const unsubUnion = masterBus.subscribeDebounced('UNION_UPDATED', silentRefresh, 500);
    return () => {
      unsubJoined();
      unsubLeft();
      unsubUnion();
    };
  }, [loadUnions]);

  return (
    <div className="unions-page arena-workspace">
      <ArenaWorkspaceHeader
        area="operations"
        title="Union Command"
        context="Union Network"
        summary="Coordinate Clubs, Shared Games And Network-Level Events."
      />
      {canCreateUnion && (
        <PageBar titleAs={false} showHelp={false} title="Union Command">
          <div className="arena-switch arena-ops-primary">
            <button type="button" onClick={() => setIsCreating(true)}>
              Create Union
            </button>
          </div>
        </PageBar>
      )}

      <div className="unions-grid">
        {loading ? (
          <div className="unions-state arena-case arena-ops-case">
            <ArenaLoadingState message="Opening Union Networks" />
          </div>
        ) : loadError ? (
          <div className="unions-state arena-case arena-ops-case">
            <ArenaErrorState message={loadError} onRetry={loadUnions} />
          </div>
        ) : unions.length === 0 ? (
          <div className="unions-state arena-case arena-ops-case">
            <ArenaEmptyState
              icon="UNION"
              eyebrow="No Networks Yet"
              title="Build The First Union"
              description="Connect Clubs Under One Network To Coordinate Games, Liquidity And Events."
              action={
                canCreateUnion
                  ? { label: 'Create Union', onClick: () => setIsCreating(true) }
                  : undefined
              }
            />
          </div>
        ) : (
          unions.map((union, idx) => (
            <UnionCard
              key={union.id}
              union={union}
              idx={idx}
              online={onlineByUnion.get(union.id) ?? null}
            />
          ))
        )}
      </div>

      {canCreateUnion && (
        <section className="create-union-cta arena-case arena-ops-case">
          <h2 className="arena-section-title">Create Your Own Union</h2>
          <p className="arena-ops-copy">
            Bring Together Multiple Clubs Under One Network For Shared Player Pools And Coordinated
            Events.
          </p>
          <div className="arena-switch arena-ops-keys">
            <button type="button" onClick={() => setIsCreating(true)}>
              Start A Union
            </button>
          </div>
        </section>
      )}

      {isCreating && canCreateUnion && (
        <CreateUnionModal
          onClose={() => setIsCreating(false)}
          onSuccess={() => {
            setIsCreating(false);
            loadUnions();
          }}
        />
      )}
    </div>
  );
}
