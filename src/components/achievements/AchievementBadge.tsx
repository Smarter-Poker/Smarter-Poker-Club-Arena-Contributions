/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  ACHIEVEMENT BADGE — Gamification Badge Display
 * Shows player achievements with unlock animations
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import React, { useState, useEffect } from 'react';
import styles from './AchievementBadge.module.css';
import { mediaUrl } from '../../utils/mediaBase';
import { titleCase } from '../../utils/titleCase';

/** The platform's diamond mark (the same art the wallet and menu use). */
const DIAMOND_ICON = mediaUrl('images/diamond-icon.webp');

interface AchievementBadgeProps {
  icon: string;
  name: string;
  description: string;
  progress?: number; // 0-100
  unlocked?: boolean;
  rarity?: 'common' | 'rare' | 'epic' | 'legendary';
  unlockedAt?: string;
  /** Diamonds the server pays once on the unlock (2026-10-19). */
  diamondReward?: number;
  onClick?: () => void;
}

const RARITY_COLORS = {
  common: '#9ca3af',
  rare: '#3b82f6',
  epic: '#a855f7',
  legendary: '#fbbf24',
};

export default function AchievementBadge({
  icon,
  name,
  description,
  progress = 0,
  unlocked = false,
  rarity = 'common',
  unlockedAt,
  diamondReward = 0,
  onClick,
}: AchievementBadgeProps) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setMounted(true), 50);
    return () => clearTimeout(timer);
  }, []);

  const rarityColor = RARITY_COLORS[rarity];

  const formatDate = (dateStr: string): string => {
    return new Date(dateStr).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  return (
    <div
      className={`${styles.badge} ${unlocked ? styles.unlocked : styles.locked} ${styles[rarity] || ''}`}
      style={
        {
          '--rarity-color': rarityColor,
          opacity: mounted ? 1 : 0,
          transform: mounted ? 'translateY(0)' : 'translateY(8px)',
          transition: 'all 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
        } as React.CSSProperties
      }
      onClick={onClick}
    >
      <div className={styles.iconWrapper}>
        <span className={styles.icon}>{icon}</span>
        {!unlocked && progress > 0 && (
          <>
            <svg className={styles.progressRing} viewBox="0 0 100 100">
              <circle className={styles.progressBg} cx="50" cy="50" r="45" />
              <circle
                className={styles.progressFill}
                cx="50"
                cy="50"
                r="45"
                strokeDasharray={`${progress * 2.83} 283`}
              />
            </svg>
            <div className={styles.progressOverlay}>{Math.round(progress)}%</div>
          </>
        )}
        {unlocked && <div className={styles.checkmark}></div>}
      </div>

      <div className={styles.content}>
        <div className={styles.nameRow}>
          <span className={styles.name}>{name}</span>
          <span className={styles.rarityBadge}>
            {titleCase(String(rarity ?? '').replace(/_/g, ' '))}
          </span>
        </div>
        <p className={styles.description}>{description}</p>
        {diamondReward > 0 && (
          <span className={styles.reward}>
            <img className={styles.rewardIcon} src={DIAMOND_ICON} alt="" aria-hidden="true" />
            {diamondReward.toLocaleString()} Diamonds
          </span>
        )}
        {unlocked && unlockedAt && (
          <span className={styles.unlockedDate}>Unlocked {formatDate(unlockedAt)}</span>
        )}
        {!unlocked && progress > 0 && (
          <div className={styles.progressReadout}>
            <span className={styles.progressText}>{Math.round(progress)}% Complete</span>
            <div
              className={styles.progressBar}
              role="progressbar"
              aria-label={`${name} Progress`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress)}
            >
              <div className={styles.progressFillBar} style={{ width: `${progress}%` }} />
            </div>
          </div>
        )}
        {!unlocked && progress === 0 && <span className={styles.lockedHint}>Locked</span>}
      </div>
    </div>
  );
}

// Achievement Grid Component
export function AchievementGrid({ children }: { children: React.ReactNode }) {
  return <div className={styles.grid}>{children}</div>;
}
