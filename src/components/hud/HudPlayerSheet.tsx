/**
 * THE SMARTER HUD PLAYER SHEET (2026-12-03): one opponent in depth, opened by tapping a seat plate.
 *
 * Four simple tabs (Preflop, Postflop, Showdown, Notes), big numbers with their labels and sample sizes,
 * and the chrome "?" that explains each number in one plain sentence. My Stats, the viewer's own profile,
 * is one key away in the head of the sheet.
 *
 * It renders nothing unless the engine's table packet says 'vip' or 'trial' for this viewer, and it
 * prints the in-depth packet only when that packet says the same.
 */
import { useEffect, useState } from 'react';
import { loadPlayerHudPlayer, playerHudRenders } from '../../services/playerHud/PlayerHudService';
import type { PlayerHudPlayerPacket } from '../../services/playerHud/playerHudTypes';
import { usePlayerHudContext } from './playerHudContextValue';
import { HudSheetFrame } from './HudSheetFrame';
import { HudSampleLine, HudStatBoard } from './HudStatBoard';
import { HudNotesTab } from './HudNotesTab';
import { HudMyStats } from './HudMyStats';
import './PlayerHud.css';

type Loaded =
  | { phase: 'loading' }
  | { phase: 'ready'; packet: PlayerHudPlayerPacket }
  | { phase: 'failed' };

export function HudPlayerSheet() {
  const context = usePlayerHudContext();
  const target = context?.sheet ?? null;
  const tableId = context?.tableId ?? null;
  const viewerId = context?.viewerId ?? null;
  const entitled = playerHudRenders(context?.hud.packet?.access ?? null);
  const targetId = target?.userId ?? null;

  const [loaded, setLoaded] = useState<Loaded>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const [showMine, setShowMine] = useState(false);

  useEffect(() => {
    setHelpOpen(false);
    setShowMine(false);
  }, [targetId]);

  useEffect(() => {
    if (!entitled || !tableId || !viewerId || !targetId) return undefined;
    let alive = true;
    setLoaded({ phase: 'loading' });
    void loadPlayerHudPlayer(viewerId, tableId, targetId).then((result) => {
      if (!alive) return;
      setLoaded(
        result.status === 'ok' && playerHudRenders(result.packet.access)
          ? { phase: 'ready', packet: result.packet }
          : { phase: 'failed' }
      );
    });
    return () => {
      alive = false;
    };
  }, [entitled, tableId, viewerId, targetId, attempt]);

  if (!context || !target || !entitled || !tableId || !viewerId) return null;

  if (showMine) {
    return (
      <HudMyStats
        viewerId={viewerId}
        format={context.hud.packet?.format ?? 'cash'}
        family={context.hud.packet?.family}
        onClose={context.closeSheet}
        onBack={() => setShowMine(false)}
        backLabel={`Back To ${target.name}`}
      />
    );
  }

  const seat = context.hud.seatFor(target.userId);
  const hands = loaded.phase === 'ready' ? loaded.packet.hands : (seat?.hands ?? 0);
  const confidence = loaded.phase === 'ready' ? loaded.packet.confidence : (seat?.confidence ?? 0);

  return (
    <HudSheetFrame
      eyebrow="Smarter HUD"
      title={target.name}
      helpOpen={helpOpen}
      onToggleHelp={() => setHelpOpen((open) => !open)}
      onClose={context.closeSheet}
      closeLabel="Close Player HUD"
    >
      <div className="hud-sheet__bar">
        <HudSampleLine hands={hands} confidence={confidence} />
        <button type="button" className="hud-key-button" onClick={() => setShowMine(true)}>
          My Stats
        </button>
      </div>
      {loaded.phase === 'loading' && (
        <p className="hud-board__empty" role="status">
          Loading Numbers
        </p>
      )}
      {loaded.phase === 'failed' && (
        <div className="hud-notes">
          <p className="hud-board__empty" role="alert">
            These Numbers Could Not Be Loaded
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
      {loaded.phase === 'ready' && (
        <HudStatBoard
          key={target.userId}
          packet={loaded.packet}
          helpOpen={helpOpen}
          notes={
            <HudNotesTab
              viewerId={viewerId}
              targetId={target.userId}
              targetName={target.name}
              groups={loaded.packet.groups}
              confidence={loaded.packet.confidence}
            />
          }
        />
      )}
    </HudSheetFrame>
  );
}

export default HudPlayerSheet;
