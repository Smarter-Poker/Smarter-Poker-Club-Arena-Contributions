/**
 * THE SMARTER HUD PLAYER SHEET (2026-12-03): one opponent in depth, opened by tapping a seat plate.
 *
 * Four simple tabs (Preflop, Postflop, Showdown, Notes), big numbers with their labels and sample sizes,
 * and the chrome "?" that explains each number in one plain sentence. Under them, Hands Vs You (2026-12-05)
 * lists the viewer's recent hands with this opponent, each opening the hand replayer. My Stats, the viewer's own profile,
 * is one key away in the head of the sheet.
 *
 * REPORT A HUD PROBLEM (2026-12-06): a key at the foot of the sheet opens one text box and Send in place
 * of the numbers (HudReportProblem). It sends the table, the hand and this opponent's id to the staff page.
 *
 * HIDDEN WHILE LIVE (2026-12-06): the provider closes the sheet when the viewer's own stream starts, and
 * the sheet itself renders nothing while `hud.showPlates` is false, so no number can reach a stream.
 *
 * It renders nothing unless the engine's table packet says 'vip' or 'trial' for this viewer, and it
 * prints the in-depth packet only when that packet says the same.
 */
import { useCallback, useEffect, useState } from 'react';
import { loadPlayerHudPlayer, playerHudRenders } from '../../services/playerHud/PlayerHudService';
import type { PlayerHudPlayerPacket } from '../../services/playerHud/playerHudTypes';
import {
  LABEL_TO_HEX,
  NOTE_COLORS,
  playerNotesService,
  type PlayerNote,
} from '../../services/PlayerNotesService';
import { usePlayerHudContext } from './playerHudContextValue';
import { HudSheetFrame } from './HudSheetFrame';
import { HudSampleLine, HudStatBoard } from './HudStatBoard';
import { HudNotesTab } from './HudNotesTab';
import { HudMyStats } from './HudMyStats';
import { HudPlatePicker } from './HudPlatePicker';
import { HudHandReplayLayer, HudHandsVsYou } from './HudHandsVsYou';
import { HudPositionToday } from './HudPositionToday';
import { HudReportProblem } from './HudReportProblem';
import './PlayerHud.css';

type Loaded =
  | { phase: 'loading' }
  | { phase: 'ready'; packet: PlayerHudPlayerPacket }
  | { phase: 'failed' };

function notePresence(note: PlayerNote): { hasNote: boolean; dotColor: string | null } {
  const defaultHex = NOTE_COLORS[0].hex;
  const colored = Boolean(note.color) && note.color !== defaultHex;
  const hasNote = Boolean(note.note.trim()) || note.tags.length > 0 || colored;
  return { hasNote, dotColor: colored ? note.color : null };
}

export function HudPlayerSheet() {
  const context = usePlayerHudContext();
  if (!context?.viewerId || !context.tableId || !context.sheet) return null;
  // A different viewer, table or opponent must never paint the previous sheet's loaded data.
  return (
    <ScopedPlayerSheet
      key={JSON.stringify([context.viewerId, context.tableId, context.sheet.userId])}
    />
  );
}

function ScopedPlayerSheet() {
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
  const [showPicker, setShowPicker] = useState(false);
  /** Hands Vs You (2026-12-05): the list in place of the numbers, and the hand being replayed. */
  const [showHands, setShowHands] = useState(false);
  const [replayHandId, setReplayHandId] = useState<string | null>(null);
  /** Today And Position (wave 3): Today beside Lifetime and By Position, in place of the numbers. */
  const [showMore, setShowMore] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [noteState, setNoteState] = useState<{ hasNote: boolean; dotColor: string | null }>({
    hasNote: false,
    dotColor: null,
  });
  const closeReplay = useCallback(() => setReplayHandId(null), []);

  useEffect(() => {
    setHelpOpen(false);
    setShowMine(false);
    setShowPicker(false);
    setShowHands(false);
    setReplayHandId(null);
    setShowMore(false);
    setShowReport(false);
  }, [targetId]);

  useEffect(() => {
    if (!entitled || !viewerId || !targetId) {
      setNoteState({ hasNote: false, dotColor: null });
      return undefined;
    }
    let alive = true;
    setNoteState({
      hasNote: (context?.noteTagsFor(targetId).length ?? 0) > 0,
      dotColor: null,
    });
    void playerNotesService.getNote(viewerId, targetId).then(
      (note) => {
        if (alive) setNoteState(notePresence(note));
      },
      () => {
        if (alive) setNoteState({ hasNote: false, dotColor: null });
      }
    );
    const stop = playerNotesService.subscribe((change) => {
      if (!alive || change.userId !== viewerId || change.targetUserId !== targetId) return;
      if (!change.hasNote) {
        setNoteState({ hasNote: false, dotColor: null });
        return;
      }
      const hex = change.colorLabel ? LABEL_TO_HEX[change.colorLabel] : undefined;
      setNoteState({
        hasNote: true,
        dotColor: hex && hex !== NOTE_COLORS[0].hex ? hex : null,
      });
    });
    return () => {
      alive = false;
      stop();
    };
  }, [entitled, viewerId, targetId, context]);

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
  // Switched off or hidden for a live stream: no sheet numbers at all.
  if (!context.hud.showPlates) return null;

  const tablePacket = context.hud.packet;
  if (showPicker && tablePacket) {
    return (
      <HudPlatePicker
        family={tablePacket.family}
        format={tablePacket.format}
        onBack={() => setShowPicker(false)}
        onClose={context.closeSheet}
      />
    );
  }

  if (showMine) {
    return (
      <HudMyStats
        viewerId={viewerId}
        format={context.hud.packet?.format ?? 'cash'}
        family={context.hud.packet?.family}
        onClose={context.closeSheet}
        onBack={() => setShowMine(false)}
        backLabel={`Back To ${target.name}`}
        onChoosePlateStats={tablePacket ? () => setShowPicker(true) : undefined}
      />
    );
  }

  if (replayHandId) return <HudHandReplayLayer handId={replayHandId} onBack={closeReplay} />;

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
      {showReport ? (
        <>
          <h3 className="hud-group__title">Report A HUD Problem</h3>
          <div className="hud-sheet__scroll">
            <HudReportProblem
              tableId={tableId}
              handNumber={context.handNumber}
              opponentId={target.userId}
              format={context.hud.packet?.format ?? null}
              family={context.hud.packet?.family ?? null}
              onDone={() => setShowReport(false)}
            />
          </div>
        </>
      ) : showHands ? (
        <>
          <h3 className="hud-group__title">Hands Vs You</h3>
          <div className="hud-sheet__scroll">
            <HudHandsVsYou
              viewerId={viewerId}
              targetId={target.userId}
              targetName={target.name}
              onReplay={setReplayHandId}
            />
          </div>
          <div className="hud-keys hud-sheet__more">
            <button type="button" className="hud-key-button" onClick={() => setShowHands(false)}>
              Back To Numbers
            </button>
          </div>
        </>
      ) : (
        <>
          {loaded.phase === 'loading' && (
            <div className="hud-sheet__scroll">
              <p className="hud-board__empty" role="status">
                Loading Numbers
              </p>
            </div>
          )}
          {loaded.phase === 'failed' && (
            <div className="hud-sheet__scroll">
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
            </div>
          )}
          {loaded.phase === 'ready' && showMore && <HudPositionToday packet={loaded.packet} />}
          {loaded.phase === 'ready' && !showMore && (
            <HudStatBoard
              key={target.userId}
              packet={loaded.packet}
              helpOpen={helpOpen}
              hasNote={noteState.hasNote}
              noteDotColor={noteState.dotColor}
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
          <div className="hud-keys hud-sheet__more">
            <button type="button" className="hud-key-button" onClick={() => setShowHands(true)}>
              Hands Vs You
            </button>
            <button
              type="button"
              className="hud-key-button"
              aria-pressed={showMore}
              onClick={() => setShowMore((on) => !on)}
            >
              {showMore ? 'Back To Numbers' : 'Today And Position'}
            </button>
            <button type="button" className="hud-key-button" onClick={() => setShowReport(true)}>
              Report A HUD Problem
            </button>
          </div>
        </>
      )}
    </HudSheetFrame>
  );
}

export default HudPlayerSheet;
