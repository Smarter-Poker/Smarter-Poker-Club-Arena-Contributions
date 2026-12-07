import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { masterBus } from '../../core/MasterBus';
import { useDeckStyle } from '../../hooks/useDeckStyle';
import { APP_BASE_URL } from '../../lib/appBase';
import {
  ACADEMY_FIRST_TWENTY_CHANGED_EVENT,
  ACADEMY_FIRST_TWENTY_UPDATED_EVENT,
  ACADEMY_GRADUATION_HANDOFF_KEY,
  ACADEMY_TARGET_HANDS,
  activateAcademyHandoffFromQuery,
  detectPrimaryAcademyLeak,
  dismissAcademyGraduationHandoff,
  getFirstTwentyMilestoneCue,
  loadAcademyGraduationHandoff,
  pickRecommendedFirstTable,
  syncAcademyHandoffDeckIfNeeded,
  type AcademyGraduationHandoff,
} from '../../lib/academyGraduationHandoff';
import styles from './AcademyFirstTwentyGuide.module.css';

function deckCarryOverLabel(deckStyle: string, synced: boolean): string {
  if (deckStyle === 'colorblind') {
    return synced ? 'Color-Blind Safe Deck Synced' : 'Color-Blind Safe Deck Active';
  }
  if (deckStyle === '2color') {
    return synced ? 'Two-Color Classic Deck Synced' : 'Two-Color Classic Deck Active';
  }
  return synced ? 'Four-Color Deck Synced' : 'Four-Color Deck Active';
}

function useAcademyHandoffState(search?: string): {
  handoff: AcademyGraduationHandoff | null;
  refreshHandoff: () => void;
} {
  const [handoff, setHandoff] = useState<AcademyGraduationHandoff | null>(() =>
    loadAcademyGraduationHandoff()
  );

  const refreshHandoff = useCallback(() => {
    setHandoff(loadAcademyGraduationHandoff());
  }, []);

  useEffect(() => {
    const query =
      typeof search === 'string'
        ? search
        : typeof window !== 'undefined'
          ? window.location.search
          : '';
    const next = query ? activateAcademyHandoffFromQuery(query) : syncAcademyHandoffDeckIfNeeded();
    setHandoff(next ?? loadAcademyGraduationHandoff());
  }, [search]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ACADEMY_GRADUATION_HANDOFF_KEY) {
        setHandoff(loadAcademyGraduationHandoff());
      }
    };
    window.addEventListener(ACADEMY_FIRST_TWENTY_UPDATED_EVENT, refreshHandoff);
    window.addEventListener(ACADEMY_FIRST_TWENTY_CHANGED_EVENT, refreshHandoff);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(ACADEMY_FIRST_TWENTY_UPDATED_EVENT, refreshHandoff);
      window.removeEventListener(ACADEMY_FIRST_TWENTY_CHANGED_EVENT, refreshHandoff);
      window.removeEventListener('storage', handleStorage);
    };
  }, [refreshHandoff]);

  return { handoff, refreshHandoff };
}

export interface AcademyFirstTwentyLobbyBannerProps {
  tables?: ReadonlyArray<Record<string, any>>;
  search?: string;
  clubId?: string | null;
  seatsClosedReason?: string | null;
  onSitRecommendedTable?: (tableId: string) => void;
  onFallbackScroll?: () => void;
}

export function AcademyFirstTwentyLobbyBanner({
  tables = [],
  search,
  clubId,
  seatsClosedReason,
  onSitRecommendedTable,
  onFallbackScroll,
}: AcademyFirstTwentyLobbyBannerProps) {
  const { handoff } = useAcademyHandoffState(search);
  const activeDeckStyle = useDeckStyle();

  const recommended = useMemo(
    () => pickRecommendedFirstTable(tables, handoff?.goalTrack),
    [tables, handoff?.goalTrack]
  );

  const closedReason =
    typeof seatsClosedReason === 'string' && seatsClosedReason.trim().length > 0
      ? seatsClosedReason.trim()
      : null;

  const isDiamondArena = useMemo(() => {
    const normalizedClub = typeof clubId === 'string' ? clubId.trim().toLowerCase() : '';
    if (normalizedClub) {
      return normalizedClub === 'diamond-arena';
    }
    const pathname = typeof window !== 'undefined' ? window.location.pathname.toLowerCase() : '';
    return pathname.includes('/clubs/diamond-arena') || pathname.endsWith('/diamond-arena');
  }, [clubId]);

  const handleDismiss = useCallback(() => {
    dismissAcademyGraduationHandoff();
  }, []);

  const handlePrimaryAction = useCallback(() => {
    if (closedReason) return;
    if (recommended?.id) {
      if (onSitRecommendedTable) {
        onSitRecommendedTable(String(recommended.id));
        return;
      }
      if (typeof window !== 'undefined') {
        window.location.assign(
          `${APP_BASE_URL}table/${encodeURIComponent(String(recommended.id))}`
        );
      }
      return;
    }
    onFallbackScroll?.();
  }, [closedReason, recommended, onSitRecommendedTable, onFallbackScroll]);

  if (!handoff || !handoff.active || handoff.dismissedAt) {
    return null;
  }

  const handsPlayed = handoff.handsPlayed;
  const isComplete = handsPlayed >= ACADEMY_TARGET_HANDS;
  const progressPct = Math.min(100, Math.round((handsPlayed / ACADEMY_TARGET_HANDS) * 100));
  const cue = getFirstTwentyMilestoneCue(handsPlayed);
  const displayedDeck = activeDeckStyle || handoff.deckStyle;
  const skinSynced = Boolean(handoff.skinApplied);
  const deckSynced = Boolean(handoff.deckApplied);
  const primaryLeak = detectPrimaryAcademyLeak(handoff);

  return (
    <section
      className={`${styles.lobbyBanner}${isComplete ? ` ${styles.lobbyBannerComplete}` : ''}`}
      aria-label="Poker Academy First 20 Hands Guide"
      data-testid="academy-first20-lobby-banner"
    >
      <div className={styles.headerRow}>
        <div className={styles.titleGroup}>
          <h3 className={styles.heading}>
            {`Poker Academy Graduate · First 20 Hands (${handsPlayed} / 20)`}
          </h3>
          <div className={styles.metaRow}>
            {skinSynced ? (
              <span className={styles.metaBadge}>Table Look Carry-Over Active</span>
            ) : deckSynced ? (
              <span className={styles.metaBadge}>Academy Preferences Synced</span>
            ) : null}
            <span className={styles.metaBadge}>
              {deckCarryOverLabel(displayedDeck, deckSynced)}
            </span>
            {closedReason && (
              <span className={styles.closedBadge}>{`Table Seats: ${closedReason}`}</span>
            )}
            {isComplete && <span className={styles.completeBadge}>20 / 20 Complete</span>}
          </div>
        </div>
      </div>

      <div
        className={styles.progressTrack}
        role="progressbar"
        aria-label="First 20 Hands Progress"
        aria-valuemin={0}
        aria-valuemax={ACADEMY_TARGET_HANDS}
        aria-valuenow={handsPlayed}
      >
        <div
          className={`${styles.progressFill}${isComplete ? ` ${styles.progressFillComplete}` : ''}`}
          style={{ width: `${progressPct}%` }}
        />
      </div>

      <p className={styles.cueText}>{cue}</p>

      {primaryLeak && (
        <div className={styles.leakCallout} data-testid="academy-lobby-leak-callout">
          <div className={styles.leakCopy}>
            <span className={styles.leakBadge}>{`Top Session Leak: ${primaryLeak.label}`}</span>
            <p className={styles.leakSummary}>{primaryLeak.summary}</p>
          </div>
          <div className={styles.leakLinks}>
            <a
              href={primaryLeak.academyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.leakPillLink}
            >
              {primaryLeak.ctaLabel}
            </a>
            <a
              href={primaryLeak.feltLabUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.leakSecondaryLink}
            >
              Practice In Felt Lab
            </a>
          </div>
        </div>
      )}

      <div className={styles.actionRow}>
        <div className={styles.primaryActions}>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={handlePrimaryAction}
            disabled={Boolean(closedReason) || (!recommended && !onFallbackScroll)}
          >
            {isComplete ? 'Continue At Recommended Table' : 'Sit At Recommended First Table'}
          </button>
          {closedReason && isDiamondArena && (
            <a
              href={`${APP_BASE_URL}clubs/kings-club?academy=first20`}
              className={styles.primaryLink}
            >
              Open Kings Club Free Tables
            </a>
          )}
        </div>
        <button
          type="button"
          className={styles.dismissButton}
          onClick={handleDismiss}
          aria-label="Dismiss First 20 Hands Guide"
        >
          Dismiss
        </button>
      </div>
    </section>
  );
}

export interface AcademyFirstTwentyTableStripProps {
  tableId?: string;
}

/**
 * Strictly read-only guided session strip.
 * `TablePage.tsx` (guarded by `outcome.dealtIn && hn > 0`) is the sole writer
 * calling `recordAcademyFirstTwentyHand`; this strip only re-reads stored
 * handoff state when `ca-academy-first20-updated` or `HAND_COMPLETED` fires.
 */
export function AcademyFirstTwentyTableStrip({ tableId }: AcademyFirstTwentyTableStripProps) {
  const { handoff, refreshHandoff } = useAcademyHandoffState();

  useEffect(() => {
    const unsubscribe = masterBus.subscribe('HAND_COMPLETED', (event) => {
      const payload = event?.payload as { tableId?: string } | undefined;
      if (tableId && payload?.tableId && payload.tableId !== tableId) return;
      refreshHandoff();
    });
    return () => {
      unsubscribe?.();
    };
  }, [tableId, refreshHandoff]);

  const handleDismiss = useCallback(() => {
    dismissAcademyGraduationHandoff();
  }, []);

  if (!handoff || !handoff.active || handoff.dismissedAt) {
    return null;
  }

  const handsPlayed = handoff.handsPlayed;
  const isComplete = handsPlayed >= ACADEMY_TARGET_HANDS;
  const cue = isComplete
    ? 'You Graduated From Practice Into Live Club Arena Play.'
    : getFirstTwentyMilestoneCue(handsPlayed);
  const primaryLeak = detectPrimaryAcademyLeak(handoff);

  return (
    <aside
      className={`${styles.tableStrip}${isComplete ? ` ${styles.tableStripComplete}` : ''}`}
      aria-label="First 20 Hands Guided Session"
      data-testid="academy-first20-table-strip"
    >
      <div className={styles.stripContent}>
        {isComplete ? (
          <span className={styles.completeBadge}>First 20 Live Hands Complete (20 / 20)</span>
        ) : (
          <strong className={styles.stripCounter}>{`First 20 Hands: ${handsPlayed} / 20`}</strong>
        )}
        <span className={styles.stripCue}>{cue}</span>
        {primaryLeak && (
          <a
            href={primaryLeak.academyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.stripLeakPill}
            data-testid="academy-strip-leak-link"
            title={`${primaryLeak.label}: ${primaryLeak.summary}`}
          >
            {primaryLeak.ctaLabel}
          </a>
        )}
      </div>
      <button
        type="button"
        className={styles.stripDismiss}
        onClick={handleDismiss}
        aria-label="Dismiss First 20 Hands Strip"
      >
        Dismiss
      </button>
    </aside>
  );
}

export default AcademyFirstTwentyLobbyBanner;
