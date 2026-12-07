/**
 * MY STATS (2026-12-03): the viewer's own Smarter HUD profile, exactly as an entitled opponent sees it.
 *
 * Free for everyone: the engine serves POST /hud/me with no entitlement check, so this view has none
 * either. It prints the same board the player sheet prints, from the same packet shape, with the same
 * tones and the same chrome "?". There is no Notes tab: a player keeps no note on themselves.
 *
 * While the engine's HUD option is off the route answers 404 and this view says the numbers are not
 * available yet; it never guesses any.
 */
import { useEffect, useState } from 'react';
import { loadPlayerHudMe } from '../../services/playerHud/PlayerHudService';
import type {
  PlayerHudFormat,
  PlayerHudPlayerPacket,
} from '../../services/playerHud/playerHudTypes';
import { HudSheetFrame } from './HudSheetFrame';
import { HudSampleLine, HudStatBoard } from './HudStatBoard';
import { HudPositionToday } from './HudPositionToday';
import { HudHelpLink } from './HudHelpLink';
import './PlayerHud.css';

export interface HudMyStatsProps {
  viewerId: string;
  format: PlayerHudFormat;
  family?: string;
  onClose: () => void;
  /** Present when the view was opened from a player sheet: the way back to it. */
  onBack?: () => void;
  backLabel?: string;
  /**
   * Present for a viewer who can see the HUD (2026-12-07): the table key now only switches the HUD on and
   * off, so the plate choice and the help page live here, one tap from any opponent's sheet.
   */
  onChoosePlateStats?: () => void;
}

type Loaded =
  | { phase: 'loading' }
  | { phase: 'ready'; packet: PlayerHudPlayerPacket }
  | { phase: 'unavailable' }
  | { phase: 'failed' };

export function HudMyStats({
  viewerId,
  format,
  family,
  onClose,
  onBack,
  backLabel,
  onChoosePlateStats,
}: HudMyStatsProps) {
  const [loaded, setLoaded] = useState<Loaded>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  /** Today And Position (wave 3): his own Today beside Lifetime and By Position, true counts. */
  const [showMore, setShowMore] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoaded({ phase: 'loading' });
    void loadPlayerHudMe(viewerId, { format, family }).then((result) => {
      if (!alive) return;
      setLoaded(
        result.status === 'ok'
          ? { phase: 'ready', packet: result.packet }
          : result.status === 'unavailable'
            ? { phase: 'unavailable' }
            : { phase: 'failed' }
      );
    });
    return () => {
      alive = false;
    };
  }, [viewerId, format, family, attempt]);

  return (
    <HudSheetFrame
      eyebrow="Smarter HUD"
      title="My Stats"
      helpOpen={helpOpen}
      onToggleHelp={() => setHelpOpen((open) => !open)}
      onClose={onClose}
      closeLabel="Close My Stats"
    >
      <div className="hud-sheet__bar">
        {loaded.phase === 'ready' ? (
          <HudSampleLine hands={loaded.packet.hands} confidence={loaded.packet.confidence} own />
        ) : (
          <p className="hud-sample">
            <span className="hud-sample__words">How Other Players See You</span>
          </p>
        )}
        {onBack && (
          <button type="button" className="hud-key-button" onClick={onBack}>
            {backLabel ?? 'Back'}
          </button>
        )}
      </div>
      {loaded.phase === 'loading' && (
        <p className="hud-board__empty" role="status">
          Loading Numbers
        </p>
      )}
      {loaded.phase === 'unavailable' && (
        <p className="hud-board__empty" role="status">
          Your Numbers Are Not Available Yet
        </p>
      )}
      {loaded.phase === 'failed' && (
        <div className="hud-notes">
          <p className="hud-board__empty" role="alert">
            Your Numbers Could Not Be Loaded
          </p>
          <div className="hud-keys">
            <button
              type="button"
              className="hud-key-button"
              onClick={() => setAttempt((n) => n + 1)}
            >
              Try Again
            </button>
          </div>
        </div>
      )}
      {loaded.phase === 'ready' && showMore && <HudPositionToday packet={loaded.packet} own />}
      {loaded.phase === 'ready' && !showMore && (
        <HudStatBoard packet={loaded.packet} helpOpen={helpOpen} own />
      )}
      {loaded.phase === 'ready' && (
        <div className="hud-keys hud-sheet__more">
          <button
            type="button"
            className="hud-key-button"
            aria-pressed={showMore}
            onClick={() => setShowMore((on) => !on)}
          >
            {showMore ? 'Back To Numbers' : 'Today And Position'}
          </button>
        </div>
      )}
      {onChoosePlateStats && (
        <div className="hud-keys hud-keys--stacked hud-sheet__more">
          <button type="button" className="hud-key-button" onClick={onChoosePlateStats}>
            Choose Plate Stats
          </button>
          <HudHelpLink />
        </div>
      )}
    </HudSheetFrame>
  );
}

export default HudMyStats;
