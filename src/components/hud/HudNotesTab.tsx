/**
 * THE SMARTER HUD NOTES TAB (2026-12-03): the viewer's own note on this opponent, inside the sheet.
 *
 * This is the SAME note the table's note dialog edits. It is read and written through
 * PlayerNotesService (the `player_notes` table, the viewer's own rows) with the service's own colours and
 * tags; nothing is stored anywhere else, and saving here moves the post-it marker on the seat through the
 * service's change event exactly as the dialog does.
 *
 * Tags (2026-12-05): the short quick list of hudNoteTags.ts, plus any tag the note already holds. A tagged
 * opponent's seat plate carries a small tag mark (HudNoteTagMark), seen only by the note's author.
 *
 * A note that could not be read is never overwritten: Save stays off until a reload succeeds.
 *
 * My Notes (wave 3, 2026-12-06): one key opens the list of every opponent the viewer has noted or tagged
 * (HudMyNotes) in place of this note; the note being written stays as typed underneath it.
 */
import { useEffect, useRef, useState } from 'react';
import { NOTE_COLORS, playerNotesService } from '../../services/PlayerNotesService';
import { hudNoteTagChoices } from '../../services/playerHud/hudNoteTags';
import { reportError } from '../../utils/errorReporter';
import type { PlayerHudGroup } from '../../services/playerHud/playerHudTypes';
import { staleNoteReadLine, staleNoteReads } from '../../services/notes/staleNoteRead';
import { HudMyNotes } from './HudMyNotes';
import './PlayerHud.css';

export interface HudNotesTabProps {
  viewerId: string;
  targetId: string;
  targetName: string;
  /** the opponent's in-depth HUD groups; with them a tag the numbers now contradict is flagged */
  groups?: readonly PlayerHudGroup[];
  /** the sheet's sample confidence (0 to 3) */
  confidence?: number;
}

export const HUD_NOTE_MAX_LENGTH = 2000;

type Phase = 'loading' | 'ready' | 'failed';

export function HudNotesTab({
  viewerId,
  targetId,
  targetName,
  groups,
  confidence = 0,
}: HudNotesTabProps) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [text, setText] = useState('');
  const [color, setColor] = useState<string>(NOTE_COLORS[0].hex);
  const [tags, setTags] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const scope = `${viewerId}:${targetId}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  useEffect(() => {
    let alive = true;
    setPhase('loading');
    setMessage('');
    playerNotesService.getNote(viewerId, targetId).then(
      (note) => {
        if (!alive) return;
        setText(note.note);
        setTags(note.tags);
        // The stored colour, always (2026-12-05). A note can be a colour alone (the one-tap colour tag
        // writes exactly that); showing it as Default made the next Save here erase the colour, or the
        // whole note.
        setColor(NOTE_COLORS.find((entry) => entry.hex === note.color)?.hex ?? NOTE_COLORS[0].hex);
        setPhase('ready');
      },
      (error: unknown) => {
        if (!alive) return;
        reportError(error, 'HudNotesTab.load');
        setPhase('failed');
      }
    );
    return () => {
      alive = false;
    };
  }, [viewerId, targetId, attempt]);

  const save = async () => {
    if (saving || phase !== 'ready') return;
    const savingFor = scope;
    setSaving(true);
    setMessage('');
    try {
      await playerNotesService.saveNote(viewerId, targetId, {
        text: text.trim(),
        tags,
        colorLabel: NOTE_COLORS.find((entry) => entry.hex === color)?.value ?? 'none',
      });
      if (scopeRef.current === savingFor) setMessage('Note Saved');
    } catch (error) {
      reportError(error, 'HudNotesTab.save');
      if (scopeRef.current === savingFor) setMessage('Note Could Not Be Saved. Try Again.');
    } finally {
      if (scopeRef.current === savingFor) setSaving(false);
    }
  };

  if (phase === 'loading') {
    return (
      <p className="hud-board__empty" role="status">
        Loading Your Note
      </p>
    );
  }
  if (phase === 'failed') {
    return (
      <div className="hud-notes">
        <p className="hud-board__empty" role="alert">
          Your Note Could Not Be Loaded
        </p>
        <div className="hud-keys">
          <button type="button" className="hud-key-button" onClick={() => setAttempt((n) => n + 1)}>
            Try Again
          </button>
        </div>
      </div>
    );
  }

  const staleReads = groups ? staleNoteReads(tags, groups, confidence) : [];

  return (
    <>
      {showAll && (
        <HudMyNotes
          viewerId={viewerId}
          onBack={() => setShowAll(false)}
          backLabel={`Back To ${targetName}`}
        />
      )}
      <div className="hud-notes" hidden={showAll}>
        {staleReads.length > 0 && (
          <div className="hud-notes__stale" role="note" data-testid="hud-note-stale-read">
            <p className="hud-notes__stale-title">Your Read May Be Out Of Date</p>
            <ul className="hud-notes__stale-list">
              {staleReads.map((read) => (
                <li key={read.tag}>{staleNoteReadLine(read)}</li>
              ))}
            </ul>
          </div>
        )}
        <label className="hud-notes__label" htmlFor={`hud-note-${targetId}`}>
          Your Private Note On {targetName}
        </label>
        <textarea
          id={`hud-note-${targetId}`}
          className="hud-notes__text"
          value={text}
          maxLength={HUD_NOTE_MAX_LENGTH}
          rows={3}
          placeholder="What Did You See?"
          onChange={(event) => {
            setText(event.target.value);
            setMessage('');
          }}
        />
        <div className="hud-notes__label" id={`hud-note-colour-${targetId}`}>
          Colour
        </div>
        <div
          className="hud-notes__colours"
          role="radiogroup"
          aria-labelledby={`hud-note-colour-${targetId}`}
        >
          {NOTE_COLORS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="radio"
              aria-checked={color === entry.hex}
              className="hud-notes__colour"
              onClick={() => {
                setColor(entry.hex);
                setMessage('');
              }}
            >
              <span
                className="hud-notes__swatch"
                style={{ backgroundColor: entry.hex }}
                aria-hidden="true"
              />
              {entry.name}
            </button>
          ))}
        </div>
        <div className="hud-notes__label" id={`hud-note-tags-${targetId}`}>
          Tags
        </div>
        <div className="hud-notes__tags" role="group" aria-labelledby={`hud-note-tags-${targetId}`}>
          {hudNoteTagChoices(tags).map((tag) => (
            <button
              key={tag}
              type="button"
              aria-pressed={tags.includes(tag)}
              className="hud-notes__tag"
              onClick={() => {
                setTags((held) =>
                  held.includes(tag) ? held.filter((entry) => entry !== tag) : [...held, tag]
                );
                setMessage('');
              }}
            >
              {tag}
            </button>
          ))}
        </div>
        <div className="hud-keys hud-notes__save">
          <button
            type="button"
            className="hud-key-button hud-key-button--primary"
            onClick={() => void save()}
            disabled={saving}
          >
            {saving ? 'Saving' : 'Save Note'}
          </button>
          <button type="button" className="hud-key-button" onClick={() => setShowAll(true)}>
            My Notes
          </button>
        </div>
        {message ? (
          <p className="hud-notes__message" role="status">
            {message}
          </p>
        ) : null}
      </div>
    </>
  );
}

export default HudNotesTab;
