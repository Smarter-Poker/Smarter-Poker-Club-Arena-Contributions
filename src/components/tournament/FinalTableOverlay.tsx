import React, { useState, useEffect, useCallback } from 'react';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import { soundService } from '../../services/SoundService';
import { compactChips, formatPrizeAtUnit, moneyWordAtUnit } from '../../utils/format';
import { CHIP_UNIT_CENTS, normalizeUnitCents } from '../../../server/src/tournament/tournamentUnit';
import './FinalTableOverlay.css';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface FinalTablePlayer {
  userId: string;
  username: string;
  chips: number;
  avatar?: string;
}

interface FinalTableOverlayProps {
  tournamentId: string;
  tournamentName?: string;
  prizePool?: number;
  /**
   * THE UNIT THE POOL IS PAID IN (2026-09-21). TournamentDetails passes
   * `tournamentRowUnitCents(tournament)` off the row it already read; the
   * table passes `arenaAssetUnitCentsIfRead` off its own arena. The row used
   * to print "Chips" after every pool, so a Diamond final table advertised a
   * Chip pool. `null` means the asset has not been read, and the pool line
   * waits for it instead of guessing.
   */
  unitCents: number | null;
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

export const FinalTableOverlay: React.FC<FinalTableOverlayProps> = ({
  tournamentId,
  tournamentName = 'Tournament',
  prizePool = 0,
  unitCents,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const [players, setPlayers] = useState<FinalTablePlayer[]>([]);
  const [phase, setPhase] = useState<'enter' | 'show' | 'exit'>('enter');
  const timerRefs = React.useRef<ReturnType<typeof setTimeout>[]>([]);

  const seen = React.useRef<string | null>(null);
  const stopAudio = React.useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    stopAudio.current?.();
    stopAudio.current = undefined;
    timerRefs.current.forEach(clearTimeout);
    timerRefs.current = [];
    setIsVisible(false);
    setPlayers([]);
    setPhase('enter');
    return () => {
      stopAudio.current?.();
      stopAudio.current = undefined;
      timerRefs.current.forEach(clearTimeout);
      timerRefs.current = [];
    };
  }, [tournamentId]);

  // Listen for FINAL_TABLE bus event
  useMasterBusSubscription('FINAL_TABLE_REACHED', (payload) => {
    if (payload.tournamentId !== tournamentId || seen.current === tournamentId) return;
    seen.current = tournamentId;

    const ftPlayers = Array.isArray(payload.players) ? payload.players : [];
    const safeChipsOf = (chips: number) =>
      typeof chips === 'number' && Number.isFinite(chips) && chips >= 0 ? Math.trunc(chips) : 0;
    // Sort by chips descending — spread first to avoid mutating source array
    const sorted = [...ftPlayers].sort((a, b) => safeChipsOf(b.chips) - safeChipsOf(a.chips));
    setPlayers(sorted);
    setPhase('enter');
    setIsVisible(true);

    // Cinematic power-chord fanfare for final table reveal
    stopAudio.current?.();
    stopAudio.current = soundService.playTournamentFinalTable();

    // Clear any previous timers
    timerRefs.current.forEach(clearTimeout);
    timerRefs.current = [];

    // Phase transitions — tracked for cleanup
    timerRefs.current.push(setTimeout(() => setPhase('show'), 800));
    timerRefs.current.push(setTimeout(() => setPhase('exit'), 7200));
    timerRefs.current.push(
      setTimeout(() => {
        stopAudio.current?.();
        stopAudio.current = undefined;
        setIsVisible(false);
      }, 8000)
    );
  });

  // Dismiss on tap
  const handleDismiss = useCallback(() => {
    stopAudio.current?.();
    stopAudio.current = undefined;
    timerRefs.current.forEach(clearTimeout);
    timerRefs.current = [];
    setPhase('exit');
    timerRefs.current.push(setTimeout(() => setIsVisible(false), 600));
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleDismiss();
    };
    window.addEventListener('keydown', dismissOnEscape);
    return () => window.removeEventListener('keydown', dismissOnEscape);
  }, [isVisible, handleDismiss]);

  if (!isVisible) return null;

  const totalChips = players.reduce(
    (s, p) =>
      s +
      (typeof p.chips === 'number' && Number.isFinite(p.chips) && p.chips >= 0
        ? Math.trunc(p.chips)
        : 0),
    0
  );
  const seatsLeft = players.length;
  const safePrizePool = Number.isFinite(prizePool) && prizePool > 0 ? prizePool : 0;

  return (
    <section className={`ft-overlay ft-overlay--${phase}`} aria-label="Final Table Announcement">
      <div className="ft-overlay__content">
        <header className="ft-stage">
          <div className="ft-stage__arena" aria-hidden="true" />
          <div className="ft-stage__lights" aria-hidden="true" />
          <div className="ft-stage__burst" aria-hidden="true" />
          <div className="ft-stage__sparks" aria-hidden="true">
            {Array.from({ length: 16 }, (_, i) => (
              <i key={i} style={{ '--ray': i } as React.CSSProperties} />
            ))}
          </div>
          <button
            type="button"
            className="ft-overlay__dismiss"
            onClick={handleDismiss}
            aria-label="Return To Table"
          >
            Return To Table
          </button>
          <p>{tournamentName}</p>
          <h2 aria-live="polite" aria-atomic="true">
            Final Table
          </h2>
          {seatsLeft > 0 && (
            <span>
              {seatsLeft} {seatsLeft === 1 ? 'Finalist' : 'Finalists'}
            </span>
          )}
        </header>
        <div className="ft-scoreboard">
          {safePrizePool > 0 && unitCents != null && (
            <div className="ft-overlay__prize-row">
              <span className="ft-overlay__prize-label">Prize Pool</span>
              {/* A chip pool prints exactly as it always has; a Diamond pool
                  is whole Diamonds, named, never "Chips" (2026-09-21). */}
              <span className="ft-overlay__prize">
                {normalizeUnitCents(unitCents) === CHIP_UNIT_CENTS
                  ? compactChips(safePrizePool)
                  : formatPrizeAtUnit(safePrizePool, unitCents)}{' '}
                {moneyWordAtUnit(unitCents)}
              </span>
            </div>
          )}

          {/* Player List */}
          <ol className="ft-overlay__players" aria-label="Finalists By Chip Count">
            {players.map((player, index) => {
              const hasValidChips =
                typeof player.chips === 'number' &&
                Number.isFinite(player.chips) &&
                player.chips >= 0;
              const safeChips = hasValidChips ? Math.trunc(player.chips) : 0;
              const chipPct =
                totalChips > 0 ? Math.min(100, Math.max(0, (safeChips / totalChips) * 100)) : 0;
              const roundedPct = Number.isFinite(chipPct) ? Math.round(chipPct) : 0;
              return (
                <li
                  key={player.userId}
                  className="ft-player"
                  style={{ animationDelay: `${index * 130 + 1040}ms` }}
                >
                  {/* Rank */}
                  <div className="ft-player__rank">{index + 1}</div>

                  {/* Info */}
                  <div className="ft-player__info">
                    <div className="ft-player__name-row">
                      <span className="ft-player__name">{player.username}</span>
                    </div>
                    <div className="ft-player__chips-row">
                      <span className="ft-player__chips">
                        {hasValidChips ? compactChips(safeChips) : '--'}
                      </span>
                      {/* Whole numbers on a forward-facing page. */}
                      <span className="ft-player__chip-pct">{roundedPct}%</span>
                    </div>
                  </div>

                  {/* Chip Bar */}
                  <div className="ft-player__bar-wrap">
                    <div className="ft-player__bar" style={{ width: `${chipPct}%` }} />
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
};

export default FinalTableOverlay;
