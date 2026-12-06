/**
 * HANDS VS YOU (Smarter HUD player sheet, 2026-12-05): the viewer's recent hands in which this opponent
 * was also dealt in, newest first. Tapping one opens the app's own hand replayer (HandReplay).
 *
 * Only hands the viewer played: HandHistoryService.getHandsTogether reads `hand_history` through its RLS,
 * which returns only rows the viewer was dealt into, and maps them with the common mapper, so an opponent's
 * cards appear only where the table saw them and the viewer's own folded cards only on the viewer's row.
 * Hands at an anonymous table are left out. The list prints no card at all: the replayer shows what may be
 * shown.
 */
import { lazy, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { handHistoryService, type HandRecord } from '../../services/HandHistoryService';
import { moneyForHand, stamp } from '../../utils/handFormat';
import { reportError } from '../../utils/errorReporter';
import './PlayerHud.css';

/* The replayer loads when a hand is first chosen, not with the table (the table's own replay modal may
   already have loaded it). */
const HandReplay = lazy(() => import('../replay/HandReplay'));

/** How many hands the list shows. */
export const HUD_HANDS_VS_YOU_LIMIT = 15;

type Loaded = { phase: 'loading' } | { phase: 'ready'; hands: HandRecord[] } | { phase: 'failed' };

export interface HudHandsVsYouProps {
  viewerId: string;
  targetId: string;
  targetName: string;
  /** The hand the viewer chose to replay; the sheet renders the replayer in its place. */
  onReplay: (handId: string) => void;
}

/** "+12.50", "-4.00" or "0": the viewer's own result on the hand, from the viewer's row. */
function resultLine(
  hand: HandRecord,
  viewerId: string
): { text: string; sign: 'won' | 'lost' | 'even' } {
  const mine = hand.players.find((player) => player.user_id === viewerId);
  const result = Number(mine?.facts?.net ?? mine?.result ?? 0);
  const money = moneyForHand(hand);
  if (!Number.isFinite(result) || result === 0) return { text: 'Even', sign: 'even' };
  return result > 0
    ? { text: `Won ${money(result)}`, sign: 'won' }
    : { text: `Lost ${money(Math.abs(result))}`, sign: 'lost' };
}

export function HudHandsVsYou({ viewerId, targetId, targetName, onReplay }: HudHandsVsYouProps) {
  const [loaded, setLoaded] = useState<Loaded>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoaded({ phase: 'loading' });
    handHistoryService.getHandsTogether(viewerId, targetId, HUD_HANDS_VS_YOU_LIMIT).then(
      (hands) => {
        if (alive) setLoaded({ phase: 'ready', hands });
      },
      (error: unknown) => {
        if (!alive) return;
        reportError(error, 'HudHandsVsYou.load');
        setLoaded({ phase: 'failed' });
      }
    );
    return () => {
      alive = false;
    };
  }, [viewerId, targetId, attempt]);

  if (loaded.phase === 'loading') {
    return (
      <p className="hud-board__empty" role="status">
        Loading Hands
      </p>
    );
  }
  if (loaded.phase === 'failed') {
    return (
      <div className="hud-notes">
        <p className="hud-board__empty" role="alert">
          These Hands Could Not Be Loaded
        </p>
        <div className="hud-keys">
          <button type="button" className="hud-key-button" onClick={() => setAttempt((n) => n + 1)}>
            Try Again
          </button>
        </div>
      </div>
    );
  }
  if (loaded.hands.length === 0) {
    return (
      <p className="hud-board__empty">
        No Hands With {targetName} Yet. They Appear Here After You Play Together.
      </p>
    );
  }
  return (
    <ul className="hud-hands" aria-label={`Hands You Played With ${targetName}`}>
      {loaded.hands.map((hand) => {
        const result = resultLine(hand, viewerId);
        const pot = moneyForHand(hand)(hand.main_pot);
        return (
          <li key={hand.id}>
            <button
              type="button"
              className="hud-hands__row"
              onClick={() => onReplay(hand.id)}
              aria-label={`Replay Hand ${hand.hand_number.toLocaleString('en-US')}, ${result.text}, Pot ${pot}`}
            >
              <span className="hud-hands__main">
                <span className="hud-hands__title">
                  Hand {hand.hand_number.toLocaleString('en-US')}
                </span>
                <span className="hud-hands__when">
                  {[hand.table_name, stamp(hand.played_at)].filter(Boolean).join(' \u00b7 ')}
                </span>
              </span>
              <span className="hud-hands__side">
                <span className="hud-hands__result" data-sign={result.sign}>
                  {result.text}
                </span>
                <span className="hud-hands__pot">Pot {pot}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The replayer for one hand, over the table. It stands in place of the sheet (not inside it), so the
 * sheet's focus trap never fights the replayer's controls; Back and Escape return to the list.
 */
export function HudHandReplayLayer({ handId, onBack }: { handId: string; onBack: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onBack();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onBack]);
  return createPortal(
    <div
      className="hud-replay-layer"
      role="dialog"
      aria-modal="true"
      aria-label="Hand Replay"
      data-popup-chassis="none"
    >
      <div className="hud-replay-layer__bar">
        <button type="button" className="hud-key-button" onClick={onBack} autoFocus>
          Back To Hands
        </button>
      </div>
      <div className="hud-replay-layer__body">
        <Suspense
          fallback={
            <p className="hud-board__empty" role="status">
              Loading Replay
            </p>
          }
        >
          <HandReplay handId={handId} onClose={onBack} />
        </Suspense>
      </div>
    </div>,
    document.body
  );
}

export default HudHandsVsYou;
