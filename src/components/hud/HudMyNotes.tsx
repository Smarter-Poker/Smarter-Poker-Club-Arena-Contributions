/**
 * MY NOTES (2026-12-06, Smarter HUD wave 3): every opponent the player has noted or tagged, in one list.
 *
 * The player's OWN notes only. Rows come from `player_notes` (owner-only row security, the viewer's own rows)
 * through the notes library reader (src/services/notes/playerNotesLibrary.ts), which reads one page at a
 * time and does the search in the database: the opponent's name, the note's text, and its tags (the note
 * dialog's catalogue and the HUD's quick tags). No opponent statistics are read or shown here, so the list
 * is the same wherever it opens: the HUD Notes tab at a table and the Player Stats page.
 *
 * Tapping a tag on a row searches for it. A read that fails says so and offers Try Again; it is never shown
 * as "no notes" (CLAUDE.md 10.86).
 */
import { useEffect, useId, useRef, useState } from 'react';
import {
  LIBRARY_PAGE_SIZE,
  normaliseSearch,
  readLibraryPage,
  readNameIndex,
  type LibraryNote,
  type NameIndex,
} from '../../services/notes/playerNotesLibrary';
import { reportError } from '../../utils/errorReporter';
import './PlayerHud.css';

export interface HudMyNotesReader {
  readNames: (viewerId: string) => Promise<NameIndex>;
  readPage: typeof readLibraryPage;
}

const LIBRARY_READER: HudMyNotesReader = {
  readNames: readNameIndex,
  readPage: readLibraryPage,
};

export interface HudMyNotesProps {
  viewerId: string;
  /** Shown as a Back key when the list opens over something (the Notes tab). */
  onBack?: () => void;
  backLabel?: string;
  /** Test seam. */
  reader?: HudMyNotesReader;
}

type Loaded =
  | { phase: 'loading' }
  | { phase: 'failed' }
  | { phase: 'ready'; notes: LibraryNote[]; matched: number; more: boolean };

const SEARCH_SETTLE_MS = 250;

export function HudMyNotes({
  viewerId,
  onBack,
  backLabel = 'Back',
  reader = LIBRARY_READER,
}: HudMyNotesProps) {
  const searchId = useId();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>({ phase: 'loading' });
  const [names, setNames] = useState<{ viewer: string; index: NameIndex } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const readerRef = useRef(reader);
  readerRef.current = reader;

  // The search settles before it is sent: one read per pause, not one per letter.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(normaliseSearch(typed)), SEARCH_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  useEffect(() => {
    let alive = true;
    setLoaded({ phase: 'loading' });
    void (async () => {
      try {
        const index =
          names && names.viewer === viewerId
            ? names.index
            : await readerRef.current.readNames(viewerId);
        if (!alive) return;
        if (!names || names.viewer !== viewerId) setNames({ viewer: viewerId, index });
        const page = await readerRef.current.readPage(viewerId, {
          sort: 'updated',
          search,
          offset: 0,
          limit: LIBRARY_PAGE_SIZE,
          names: index,
        });
        if (!alive) return;
        setLoaded({
          phase: 'ready',
          notes: page.notes,
          matched: page.matched,
          more: page.notes.length < page.matched,
        });
      } catch (error) {
        if (!alive) return;
        reportError(error, 'HudMyNotes.load');
        setLoaded({ phase: 'failed' });
      }
    })();
    return () => {
      alive = false;
    };
    // `names` is read, not watched: it is filled by this effect and reused by the next search.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerId, search, attempt]);

  const loadMore = async () => {
    if (loaded.phase !== 'ready' || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await readerRef.current.readPage(viewerId, {
        sort: 'updated',
        search,
        offset: loaded.notes.length,
        limit: LIBRARY_PAGE_SIZE,
        names: names?.index ?? null,
      });
      setLoaded((held) => {
        if (held.phase !== 'ready') return held;
        const seen = new Set(held.notes.map((note) => note.id));
        const notes = [...held.notes, ...page.notes.filter((note) => !seen.has(note.id))];
        return { phase: 'ready', notes, matched: page.matched, more: notes.length < page.matched };
      });
    } catch (error) {
      reportError(error, 'HudMyNotes.more');
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <div className="hud-mynotes" data-testid="hud-my-notes">
      <div className="hud-mynotes__search">
        <label className="hud-notes__label" htmlFor={searchId}>
          Search By Name Or Tag
        </label>
        <input
          id={searchId}
          className="hud-mynotes__input"
          type="search"
          value={typed}
          maxLength={64}
          placeholder="Name, Tag Or Word"
          autoComplete="off"
          onChange={(event) => setTyped(event.target.value)}
        />
      </div>
      {loaded.phase === 'loading' && (
        <p className="hud-board__empty" role="status">
          Loading Your Notes
        </p>
      )}
      {loaded.phase === 'failed' && (
        <div className="hud-notes">
          <p className="hud-board__empty" role="alert">
            Your Notes Could Not Be Loaded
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
      {loaded.phase === 'ready' && loaded.notes.length === 0 && (
        <p className="hud-board__empty" role="status">
          {search
            ? 'No Notes Match That Search'
            : 'No Notes Yet. Notes And Tags You Save On Players Appear Here.'}
        </p>
      )}
      {loaded.phase === 'ready' && loaded.notes.length > 0 && (
        <>
          <p className="hud-mynotes__count" role="status">
            {loaded.matched === 1
              ? 'One Player'
              : `${loaded.matched.toLocaleString('en-US')} Players`}
          </p>
          <ul className="hud-mynotes__list" aria-label="My Notes">
            {loaded.notes.map((note) => (
              <li className="hud-mynotes__row" key={note.id} data-target={note.targetUserId}>
                <div className="hud-mynotes__head">
                  <span
                    className="hud-notes__swatch"
                    style={{ backgroundColor: note.color }}
                    aria-hidden="true"
                  />
                  <span className="hud-mynotes__name">{note.targetName}</span>
                </div>
                {note.tags.length > 0 && (
                  <ul className="hud-mynotes__tags" aria-label={`Your Tags On ${note.targetName}`}>
                    {note.tags.map((tag) => (
                      <li key={tag}>
                        <button
                          type="button"
                          className="hud-mynotes__tag"
                          aria-label={`Search For ${tag}`}
                          onClick={() => setTyped(tag)}
                        >
                          {tag}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {note.note.trim() && <p className="hud-mynotes__text">{note.note}</p>}
              </li>
            ))}
          </ul>
          {loaded.more && (
            <div className="hud-keys">
              <button
                type="button"
                className="hud-key-button"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore ? 'Loading' : 'Show More'}
              </button>
            </div>
          )}
        </>
      )}
      {onBack && (
        <div className="hud-keys hud-mynotes__back">
          <button type="button" className="hud-key-button" onClick={onBack}>
            {backLabel}
          </button>
        </div>
      )}
    </div>
  );
}

export default HudMyNotes;
