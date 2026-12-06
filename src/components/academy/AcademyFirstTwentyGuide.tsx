import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { masterBus } from '../../core/MasterBus';
import { useDeckStyle } from '../../hooks/useDeckStyle';
import {
  ACADEMY_FIRST_TWENTY_CHANGED_EVENT,
  ACADEMY_GRADUATION_HANDOFF_KEY,
  ACADEMY_TARGET_HANDS,
  activateAcademyHandoffFromQuery,
  dismissAcademyHandoff,
  getFirstTwentyMilestoneCue,
  pickRecommendedFirstTable,
  readAcademyHandoff,
  recordAcademyFirstTwentyHand,
  syncAcademyHandoffDeckIfNeeded,
  type AcademyGraduationHandoff,
} from '../../lib/academyGraduationHandoff';
import styles from './AcademyFirstTwentyGuide.module.css';

function deckCarryOverLabel(deckStyle: string): string {
  if (deckStyle === 'colorblind') return 'Color-Blind Safe Deck Synced';
  if (deckStyle === '2color') return 'Two-Color Classic Deck Synced';
  return 'Four-Color Deck Synced';
}

function useAcademyHandoffState(search?: string): AcademyGraduationHandoff | null {
  const [handoff, setHandoff] = useState<AcademyGraduationHandoff | null>(() =>
    readAcademyHandoff()
  );

  useEffect(() => {
    const query =
      typeof search === 'string'
        ? search
        : typeof window !== 'undefined'
          ? window.location.search
          : '';
    const next = query ? activateAcademyHandoffFromQuery(query) : syncAcademyHandoffDeckIfNeeded();
    setHandoff(next ?? readAcademyHandoff());
  }, [search]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleChanged = () => {
      setHandoff(readAcademyHandoff());
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === ACADEMY_GRADUATION_HANDOFF_KEY) {
        setHandoff(readAcademyHandoff());
      }
    };
    window.addEventListener(ACADEMY_FIRST_TWENTY_CHANGED_EVENT, handleChanged);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(ACADEMY_FIRST_TWENTY_CHANGED_EVENT, handleChanged);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  return handoff;
}

export interface AcademyFirstTwentyLobbyBannerProps {
  tables?: ReadonlyArray<Record<string, any>>;
  search?: string;
  onSitRecommendedTable?: (tableId: string) => void;
  onFallbackScroll?: () => void;
}

export function AcademyFirstTwentyLobbyBanner({
  tables = [],
  search,
  onSitRecommendedTable,
  onFallbackScroll,
}: AcademyFirstTwentyLobbyBannerProps) {
  const handoff = useAcademyHandoffState(search);
  const activeDeckStyle = useDeckStyle();

  const recommended = useMemo(
    () => pickRecommendedFirstTable(tables, handoff?.goalTrack),
    [tables, handoff?.goalTrack]
  );

  const handleDismiss = useCallback(() => {
    dismissAcademyHandoff();
  }, []);

  const handlePrimaryAction = useCallback(() => {
    if (recommended?.id) {
      if (onSitRecommendedTable) {
        onSitRecommendedTable(String(recommended.id));
        return;
      }
      if (typeof window !== 'undefined') {
        window.location.assign(`/table/${encodeURIComponent(String(recommended.id))}`);
      }
      return;
    }
    onFallbackScroll?.();
  }, [recommended, onSitRecommendedTable, onFallbackScroll]);

  if (!handoff || !handoff.active || handoff.dismissedAt) {
    return null;
  }

  const handsPlayed = handoff.handsPlayed;
  const isComplete = handsPlayed >= ACADEMY_TARGET_HANDS;
  const progressPct = Math.min(100, Math.round((handsPlayed / ACADEMY_TARGET_HANDS) * 100));
  const cue = getFirstTwentyMilestoneCue(handsPlayed);
  const displayedDeck = activeDeckStyle || handoff.deckStyle;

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
            <span className={styles.metaBadge}>Table Look Carry-Over Active</span>
            <span className={styles.metaBadge}>{deckCarryOverLabel(displayedDeck)}</span>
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

      <div className={styles.actionRow}>
        <button
          type="button"
          className={styles.primaryButton}
          onClick={handlePrimaryAction}
          disabled={!recommended && !onFallbackScroll}
        >
          Sit At Recommended First Table
        </button>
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
  completedHandKey?: string | null;
}

export function AcademyFirstTwentyTableStrip({
  tableId,
  completedHandKey,
}: AcademyFirstTwentyTableStripProps) {
  const handoff = useAcademyHandoffState();

  useEffect(() => {
    if (!completedHandKey) return;
    recordAcademyFirstTwentyHand(completedHandKey);
  }, [completedHandKey]);

  useEffect(() => {
    const unsubscribe = masterBus.subscribe('HAND_COMPLETED', (event) => {
      const payload = event?.payload as { handId?: string | number; tableId?: string } | undefined;
      if (!payload || payload.handId == null) return;
      if (tableId && payload.tableId && payload.tableId !== tableId) return;
      const scopeTable = payload.tableId || tableId || 'table';
      recordAcademyFirstTwentyHand(`${scopeTable}:${String(payload.handId)}`);
    });
    return () => {
      unsubscribe?.();
    };
  }, [tableId]);

  const handleDismiss = useCallback(() => {
    dismissAcademyHandoff();
  }, []);

  if (!handoff || !handoff.active || handoff.dismissedAt) {
    return null;
  }

  const handsPlayed = handoff.handsPlayed;
  const isComplete = handsPlayed >= ACADEMY_TARGET_HANDS;
  const cue = getFirstTwentyMilestoneCue(handsPlayed);

  return (
    <aside
      className={`${styles.tableStrip}${isComplete ? ` ${styles.tableStripComplete}` : ''}`}
      aria-label="First 20 Hands Guided Session"
      data-testid="academy-first20-table-strip"
    >
      <div className={styles.stripContent}>
        <strong
          className={`${styles.stripCounter}${isComplete ? ` ${styles.stripCounterComplete}` : ''}`}
        >
          {isComplete ? '20 / 20 Complete' : `First 20 Hands: ${handsPlayed} / 20`}
        </strong>
        {isComplete && <span className={styles.completeBadge}>First 20 Hands: 20 / 20</span>}
        <span className={styles.stripCue}>{cue}</span>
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
