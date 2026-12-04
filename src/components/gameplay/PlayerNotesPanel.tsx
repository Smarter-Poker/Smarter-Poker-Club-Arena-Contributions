import { usePlayerPreference } from '../../hooks/usePlayerPreference';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PLAYER NOTES PANEL — In-Game Note Taking
 * Take and view notes on opponents during gameplay
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import {
  useState,
  useEffect,
  useRef,
  type ChangeEvent,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { supabase } from '../../lib/supabase';
import { useStaggerAnimation } from '../../hooks/useStaggerAnimation';
import { useAuthUser } from '../../hooks/useAuthUser';
import {
  NOTE_COLORS,
  NOTE_TEXT_MAX,
  PLAYER_TAGS,
  PlayerNoteRuleError,
  playerNotesService,
} from '../../services/PlayerNotesService';
import {
  LIBRARY_PAGE_SIZE,
  SEARCH_MAX,
  countPlayerNotes,
  normaliseSearch,
  readLibraryPage,
  readNameIndex,
  type LibraryNote,
  type LibrarySort,
  type NameIndex,
} from '../../services/notes/playerNotesLibrary';
import {
  NOTES_FILE_MAX_BYTES,
  buildNotesExport,
  describeImport,
  downloadNotesFile,
  importNotes,
  parseNotesFile,
} from '../../services/notes/playerNotesTransfer';
import { useToast } from '../common/Toast';
import styles from './PlayerNotesPanel.module.css';
import { SpadeConsole } from '../console/SpadeConsole';
import { reportError } from '../../utils/errorReporter';
import { formatLastPlayed, formatNoteDate, formatNotedLine } from '../../utils/playerNoteDates';
import { usePlayerNoteDialogStore } from '../../stores/usePlayerNoteDialogStore';
import { NoteHistory } from './notes/NoteHistory';
import { insertDictation, useNoteDictation } from './notes/useNoteDictation';

type PlayerNote = LibraryNote;

const TOO_LONG_MESSAGE = `A Note Holds ${NOTE_TEXT_MAX.toLocaleString()} Characters. Shorten It To Save. Your Draft Is Still Here.`;
/** The count appears once the draft has used this share of the cap. */
const COUNT_SHOWS_FROM = Math.floor(NOTE_TEXT_MAX * 0.8);
/** How long the search waits for the next keystroke before it asks the database. */
const SEARCH_SETTLE_MS = 250;
/** The most notes one re-read of an already long list asks for. */
const REFRESH_CEILING = LIBRARY_PAGE_SIZE * 4;

interface PlayerNotesPanelProps {
  targetUserId?: string;
  targetName?: string;
  targetAvatar?: string;
  /**
   * Text a NEW note starts with, or that is added on a new line to an
   * existing note (a note taken from a hand carries the hand). Draft only:
   * nothing is written until Save.
   */
  initialDraft?: string;
  onClose?: () => void;
  compact?: boolean;
}

/**
 * A LIBRARY CARD ENTERS ONCE (2026-12-03). The list used to stagger from one
 * hook counting every card, which hid and replayed the whole list whenever
 * the count changed: harmless when the list arrived in one read, but with
 * pages it would blank fifty cards to add fifty more. Each card now plays the
 * same entrance when it mounts, delayed by its place in its own page (the
 * same 50ms step), and a card already on screen is left alone. Reduced
 * motion is the hook's: no transition, so no delay either.
 */
const STAGGER_STEP_MS = 50;
function StaggeredCard({ position, children }: { position: number; children: ReactNode }) {
  const { style } = useStaggerAnimation(1);
  return (
    <div
      className={styles.noteCard}
      style={{ ...style(0), transitionDelay: `${position * STAGGER_STEP_MS}ms` }}
    >
      {children}
    </div>
  );
}

// Use canonical constants from PlayerNotesService
const PRESET_TAGS = PLAYER_TAGS;

export default function PlayerNotesPanel({
  targetUserId,
  targetName,
  targetAvatar,
  initialDraft,
  onClose,
  compact = false,
}: PlayerNotesPanelProps) {
  /* Read once per open: a parent re-render must never re-seed the draft. */
  const initialDraftRef = useRef((initialDraft ?? '').trim());
  const { user } = useAuthUser();
  const [notes, setNotes] = useState<PlayerNote[]>([]);
  const [currentNote, setCurrentNote] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedColor, setSelectedColor] = useState('none');
  const [loading, setLoading] = useState(true);
  /* When the existing note could not be read, saving would overwrite a note
     the player cannot see. The save button refuses until a reload succeeds. */
  const [noteLoadFailed, setNoteLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  /** Whether a row for this opponent existed when the editor opened. */
  const existingNoteRef = useRef(false);
  const accountRequestRef = useRef(0);
  const [searchQuery, setSearchQuery] = usePlayerPreference('playerNotes.search', '', 'global');
  const [librarySort, setLibrarySort] = usePlayerPreference<LibrarySort>(
    'playerNotes.librarySort',
    'updated',
    'global'
  );
  /* Saving any note retires the opponent menu's first-use hint for good. */
  const [, setNoteHintDismissed] = usePlayerPreference(
    'playerNotes.addNoteHintDismissed',
    false,
    'global'
  );
  /** When the open note was first written and last changed, for the date line. */
  const [noteDates, setNoteDates] = useState<{
    created: string;
    updated: string | null;
    /** When the viewer last held a seat at a table with this player. */
    lastSeen: string | null;
  } | null>(null);
  /** The note as the database holds it, for the history's "this is the current one". */
  const [storedNote, setStoredNote] = useState<{
    text: string;
    tags: string[];
    colorLabel: string;
  } | null>(null);
  /* The library: how many notes match the search, how many the player holds
     in all (the pill), and whether a page is being fetched or a file moved. */
  const [matched, setMatched] = useState(0);
  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const [transfer, setTransfer] = useState<'export' | 'import' | null>(null);
  const transferRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /** What the list was last read for; a new sort or search starts at page one. */
  const listQueryRef = useRef('');
  const shownRef = useRef(LIBRARY_PAGE_SIZE);
  /** The name index of the open library, re-read when a note changes. */
  const namesRef = useRef<{ key: string; index: NameIndex } | null>(null);
  /** The search the database was last asked, a moment behind the field. */
  const [appliedSearch, setAppliedSearch] = useState(() => normaliseSearch(searchQuery));
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  /** Where the caret last stood in the note field; null until it is touched. */
  const caretRef = useRef<number | null>(null);
  const toast = useToast();
  const activeScope = `${user?.id || 'anonymous'}:${targetUserId || 'library'}`;
  const activeScopeRef = useRef(activeScope);
  const [stateScope, setStateScope] = useState(activeScope);

  // Auth and target changes can replace this panel without unmounting it.
  // Move the authority ref during render so late continuations are stale even
  // before passive-effect cleanup runs.
  if (activeScopeRef.current !== activeScope) {
    activeScopeRef.current = activeScope;
    accountRequestRef.current += 1;
  }

  const stateBelongsToActiveScope = stateScope === activeScope;
  const visibleNotes = stateBelongsToActiveScope ? notes : [];
  const visibleCurrentNote = stateBelongsToActiveScope ? currentNote : '';
  const visibleSelectedTags = stateBelongsToActiveScope ? selectedTags : [];
  const visibleSelectedColor = stateBelongsToActiveScope ? selectedColor : 'none';
  const visibleLoading = !stateBelongsToActiveScope || loading;
  const visibleLoadFailed = stateBelongsToActiveScope && noteLoadFailed;
  const visibleNoteDates = stateBelongsToActiveScope ? noteDates : null;
  const visibleStoredNote = stateBelongsToActiveScope ? storedNote : null;
  const visibleMatched = stateBelongsToActiveScope ? matched : 0;
  const visibleTotal = stateBelongsToActiveScope ? total : 0;
  /* "Name (A To Z)", "Recently Played Against", or "Recently Updated" for
     anything else, a stored choice this build does not know included. */
  const activeSort: LibrarySort =
    librarySort === 'name' || librarySort === 'played' ? librarySort : 'updated';

  // The search asks the database once the player pauses, not on every key.
  useEffect(() => {
    const next = normaliseSearch(searchQuery);
    if (next === appliedSearch) return;
    const timer = setTimeout(() => setAppliedSearch(next), SEARCH_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [searchQuery, appliedSearch]);
  /* What the list is read for. The single-note editor reads no list, so its
     load never depends on the library's sort or search: a stored search
     arriving a moment after the editor opened must not re-read the note and
     wipe a draft being typed. */
  const listSort: LibrarySort = targetUserId ? 'updated' : activeSort;
  const listSearch = targetUserId ? '' : appliedSearch;

  useEffect(() => {
    let mounted = true;
    const requestedUserId = user?.id;
    const requestedTargetUserId = targetUserId;
    const requestedScope = activeScope;
    const requestId = ++accountRequestRef.current;
    const isCurrent = () =>
      mounted &&
      activeScopeRef.current === requestedScope &&
      accountRequestRef.current === requestId;

    /* A new sort, a new search or a changed note re-reads the open library in
       place: the list on screen stays until the fresh one lands, so "Show
       More" and typing in the search never blank it. Anything else (another
       account, another player, the first read) starts from nothing. */
    const listQuery = `${requestedScope}|${listSort}|${listSearch}`;
    const refreshingLibrary =
      !requestedTargetUserId &&
      !!requestedUserId &&
      listQueryRef.current !== '' &&
      listQueryRef.current.startsWith(`${requestedScope}|`);
    const sameListQuery = listQueryRef.current === listQuery;
    listQueryRef.current = requestedTargetUserId || !requestedUserId ? '' : listQuery;
    if (!sameListQuery) shownRef.current = LIBRARY_PAGE_SIZE;
    loadingMoreRef.current = false;
    setLoadingMore(false);

    setStateScope(requestedScope);
    if (!refreshingLibrary) {
      setNotes([]);
      setMatched(0);
      setTotal(0);
    }
    setStoredNote(null);
    caretRef.current = null;
    setCurrentNote('');
    setSelectedTags([]);
    setSelectedColor('none');
    setNoteDates(null);
    setSaving(false);
    savingRef.current = false;
    setNoteLoadFailed(false);
    existingNoteRef.current = false;
    setLoading(!!requestedUserId && !refreshingLibrary);

    if (!requestedUserId) {
      setLoading(false);
      return () => {
        mounted = false;
      };
    }

    const loadSingleNote = async () => {
      const { data, error } = await supabase
        .from('player_notes')
        .select(
          'id, user_id, target_user_id, notes, color_label, tags, created_at, updated_at, last_seen_at'
        )
        .eq('user_id', requestedUserId)
        .eq('target_user_id', requestedTargetUserId)
        .maybeSingle();

      if (!isCurrent()) return;
      if (error) {
        reportError(error, 'PlayerNotesPanel.loadSingleNote');
        setNoteLoadFailed(true);
        setLoading(false);
        toast.error('Your Note On This Player Could Not Be Loaded');
        return;
      }
      existingNoteRef.current = !!data;
      const seed = initialDraftRef.current;
      if (!data && seed) setCurrentNote(seed);
      if (data) {
        const stored = data.notes || '';
        setCurrentNote(
          seed && !stored.includes(seed) ? (stored ? `${stored}\n${seed}` : seed) : stored
        );
        setSelectedTags(data.tags || []);
        setSelectedColor(data.color_label || 'none');
        setStoredNote({
          text: stored,
          tags: data.tags || [],
          colorLabel: data.color_label || 'none',
        });
        setNoteDates(
          data.created_at
            ? {
                created: data.created_at,
                updated: data.updated_at ?? null,
                lastSeen: data.last_seen_at ?? null,
              }
            : null
        );
      }
      setLoading(false);
    };

    const loadAllNotes = async () => {
      /* THE LIBRARY READS A PAGE (2026-12-03). The database sorts and
         searches; this asks for what the list is showing and no more. The
         name index is only read for the name sort or a search (see
         services/notes/playerNotesLibrary), and is kept until a note changes. */
      const namesKey = `${requestedScope}|${loadAttempt}`;
      let names: NameIndex | null = null;
      if (listSort === 'name' || listSearch) {
        if (namesRef.current?.key !== namesKey) {
          const index = await readNameIndex(requestedUserId);
          if (!isCurrent()) return;
          namesRef.current = { key: namesKey, index };
        }
        names = namesRef.current?.index ?? null;
      }
      const page = await readLibraryPage(requestedUserId, {
        sort: listSort,
        search: listSearch,
        offset: 0,
        limit: Math.min(REFRESH_CEILING, Math.max(LIBRARY_PAGE_SIZE, shownRef.current)),
        names,
      });
      if (!isCurrent()) return;
      // Without a search every note matches, so the count is already the total.
      const held = listSearch ? await countPlayerNotes(requestedUserId) : page.matched;
      if (!isCurrent()) return;
      shownRef.current = Math.max(LIBRARY_PAGE_SIZE, page.notes.length);
      setNotes(page.notes);
      setMatched(page.matched);
      setTotal(held);
      setLoading(false);
    };

    void (requestedTargetUserId ? loadSingleNote() : loadAllNotes()).catch((error) => {
      if (!isCurrent()) return;
      reportError(error, 'PlayerNotesPanel.Load');
      setNoteLoadFailed(true);
      setLoading(false);
    });
    return () => {
      mounted = false;
      if (accountRequestRef.current === requestId) accountRequestRef.current += 1;
    };
  }, [activeScope, targetUserId, toast, user?.id, loadAttempt, listSort, listSearch]);

  /* THE LIBRARY FOLLOWS ITS NOTES (2026-12-03). A card's Edit opens that note
     in the editor above the library; when the note is saved, cleared or
     re-coloured there (or from the opponent menu), the list reads again
     instead of showing the text it loaded when it opened. */
  const viewerIdForFeed = user?.id;
  useEffect(() => {
    if (targetUserId || !viewerIdForFeed) return;
    return playerNotesService.subscribe((change) => {
      // An import announces every note it writes; the list reads once, after.
      if (transferRef.current) return;
      if (change.userId === viewerIdForFeed) setLoadAttempt((n) => n + 1);
    });
  }, [targetUserId, viewerIdForFeed]);

  const saveNote = async () => {
    const requestedUserId = user?.id;
    const requestedScope = activeScope;
    const note = visibleCurrentNote.trim();
    /* Save used to do nothing at all when the session could not be read: the
       player typed a note, pressed Save, and the dialog just sat there. */
    if (!requestedUserId && targetUserId) {
      toast.error('Sign In To Save Notes. Your Draft Is Still Here.');
      return;
    }
    if (
      !requestedUserId ||
      !targetUserId ||
      savingRef.current ||
      !stateBelongsToActiveScope ||
      visibleLoading
    )
      return;
    if (visibleLoadFailed) {
      toast.error('Your Existing Note Could Not Be Read. Reopen The Panel Before Saving.');
      return;
    }
    if (note.length > NOTE_TEXT_MAX) {
      toast.error(TOO_LONG_MESSAGE);
      return;
    }
    const requestId = ++accountRequestRef.current;
    const isCurrent = () =>
      activeScopeRef.current === requestedScope && accountRequestRef.current === requestId;
    savingRef.current = true;
    setSaving(true);

    try {
      /* ONE WRITER (2026-12-03). The editor no longer writes the table
         itself: the save and the clear are two methods of the notes service,
         which holds the rules (see "THE ONE WRITER" there) and tells the seat
         marker, the library and the opponent menu once the database has
         confirmed.

         A BLANK SAVE IS A CLEAR (2026-11-04). Saving with no text, no tags
         and no colour used to write an empty row, which then counted as "a
         note on this player" everywhere a note is counted: the Notes Library
         listed a blank card and the seat would wear the post-it for nothing.
         Clearing every field and saving now removes the row instead. */
      const isBlank =
        note === '' && visibleSelectedTags.length === 0 && visibleSelectedColor === 'none';
      if (isBlank) {
        if (existingNoteRef.current) {
          await playerNotesService.clearNote(requestedUserId, targetUserId);
          existingNoteRef.current = false;
          if (isCurrent()) toast.success('Note Cleared');
        }
        // Nothing to write and nothing to clear: just hand the felt back.
        if (isCurrent()) onClose?.();
        return;
      }

      await playerNotesService.saveNote(requestedUserId, targetUserId, {
        text: note,
        tags: visibleSelectedTags,
        colorLabel: visibleSelectedColor,
      });
      existingNoteRef.current = true;
      setNoteHintDismissed(true);
      if (isCurrent()) {
        toast.success('Note Saved');
        onClose?.();
      }
    } catch (error) {
      if (error instanceof PlayerNoteRuleError && error.code === 'too_long') {
        if (isCurrent()) toast.error(TOO_LONG_MESSAGE);
        return;
      }
      reportError(error, 'PlayerNotesPanel.Save');
      if (isCurrent()) toast.error('Failed To Save Note. Your Draft Is Still Here.');
    } finally {
      if (isCurrent()) {
        savingRef.current = false;
        setSaving(false);
      }
    }
  };

  const toggleTag = (tag: string) => {
    if (!stateBelongsToActiveScope || visibleLoading || visibleLoadFailed) return;
    // Removing a tag is always free
    if (visibleSelectedTags.includes(tag)) {
      setSelectedTags((prev) => prev.filter((t) => t !== tag));
      return;
    }

    /* TAGS ARE FREE (Dan 2026-11-04). Until today a non-VIP player paid a
       diamond for the tag pack before the first tag would stick, and the
       feature had two users in production. Club Arena is free to play; a
       note's tags are part of the note. No status check, no purchase, no
       top-up sheet. Removing a tag was always free; adding one now is too. */
    if (activeScopeRef.current !== activeScope) return;
    setSelectedTags((prev) => (prev.includes(tag) ? prev : [...prev, tag]));
  };

  const deleteNote = async (noteId: string) => {
    const requestedUserId = user?.id;
    const requestedScope = activeScope;
    if (!requestedUserId || !stateBelongsToActiveScope) return;
    const removed = visibleNotes.find((n) => n.id === noteId);
    if (!removed?.targetUserId) return;
    /* The one writer removes the row (scoped to its owner), then tells the
       seat marker and this list, which reads again. */
    try {
      await playerNotesService.deleteNote(requestedUserId, removed.targetUserId);
    } catch (error) {
      reportError(error, 'PlayerNotesPanel.Delete');
      if (activeScopeRef.current === requestedScope) toast.error('Failed To Delete Note');
      return;
    }
    if (activeScopeRef.current !== requestedScope) return;
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
  };

  /** The next page, added under the ones already shown. */
  const showMore = async () => {
    const requestedUserId = user?.id;
    if (!requestedUserId || targetUserId || loadingMoreRef.current || visibleLoading) return;
    const requestedQuery = listQueryRef.current;
    const requestId = accountRequestRef.current;
    const isCurrent = () =>
      accountRequestRef.current === requestId && listQueryRef.current === requestedQuery;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const page = await readLibraryPage(requestedUserId, {
        sort: activeSort,
        search: appliedSearch,
        offset: visibleNotes.length,
        limit: LIBRARY_PAGE_SIZE,
        names: namesRef.current?.index ?? null,
      });
      if (!isCurrent()) return;
      setNotes((prev) => {
        const have = new Set(prev.map((n) => n.id));
        const next = [...prev, ...page.notes.filter((n) => !have.has(n.id))];
        shownRef.current = next.length;
        return next;
      });
      setMatched(page.matched);
    } catch (error) {
      if (!isCurrent()) return;
      reportError(error, 'PlayerNotesPanel.ShowMore');
      toast.error('More Notes Could Not Be Loaded. Please Try Again.');
    } finally {
      if (isCurrent()) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  };

  /* EXPORT AND IMPORT (2026-12-03). The file and its rules are in
     services/notes/playerNotesTransfer. Every imported note is written by
     the one writer; nothing is written for a file or a row that is refused. */
  const exportNotes = async () => {
    const requestedUserId = user?.id;
    if (!requestedUserId || transferRef.current) return;
    transferRef.current = true;
    setTransfer('export');
    try {
      const file = await buildNotesExport(requestedUserId);
      if (!downloadNotesFile(file)) {
        toast.error('Your Notes Could Not Be Exported. Please Try Again.');
        return;
      }
      toast.success(
        `${file.notes.length.toLocaleString()} ${file.notes.length === 1 ? 'Note' : 'Notes'} Exported`
      );
    } catch (error) {
      reportError(error, 'PlayerNotesPanel.Export');
      toast.error('Your Notes Could Not Be Exported. Please Try Again.');
    } finally {
      transferRef.current = false;
      setTransfer(null);
    }
  };

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // The same file can be chosen again after a refusal.
    event.target.value = '';
    const requestedUserId = user?.id;
    if (!file || !requestedUserId || transferRef.current) return;
    if (file.size > NOTES_FILE_MAX_BYTES) {
      toast.error('This File Holds Too Many Notes To Import. Nothing Was Imported.');
      return;
    }
    transferRef.current = true;
    setTransfer('import');
    try {
      const parsed = parseNotesFile(await file.text(), requestedUserId);
      if (!parsed.ok) {
        toast.error(
          parsed.reason === 'too_many_rows'
            ? 'This File Holds Too Many Notes To Import. Nothing Was Imported.'
            : 'This File Is Not A Smarter Poker Notes Export. Nothing Was Imported.'
        );
        return;
      }
      if (parsed.rows.length === 0) {
        toast.error('This File Holds No Notes That Can Be Imported. Nothing Was Imported.');
        return;
      }
      const summary = await importNotes(requestedUserId, parsed);
      const message = describeImport(summary);
      if (summary.created + summary.merged > 0) toast.success(message);
      else toast.info(message);
    } catch (error) {
      reportError(error, 'PlayerNotesPanel.Import');
      toast.error('Your Notes Could Not Be Checked. Nothing More Was Imported.');
    } finally {
      transferRef.current = false;
      setTransfer(null);
      // One read for the whole import, now that it is over.
      setLoadAttempt((n) => n + 1);
    }
  };

  /* VOICE TO TEXT (2026-12-03). A dictated phrase is inserted at the caret
     (the end, until the field has been touched). It is draft text like any
     other: nothing is saved until Save. */
  const draftLocked = !stateBelongsToActiveScope || visibleLoading || visibleLoadFailed || saving;
  const dictationFullRef = useRef(false);
  const dictation = useNoteDictation({
    onText: (phrase) => {
      if (activeScopeRef.current !== activeScope) return;
      setCurrentNote((draft) => {
        const next = insertDictation(draft, phrase, caretRef.current, NOTE_TEXT_MAX);
        caretRef.current = next.caret;
        if (!next.fitted) {
          dictationFullRef.current = true;
        }
        return next.text;
      });
    },
    onProblem: (problem) =>
      toast.error(
        problem === 'refused'
          ? 'Microphone Access Was Refused. Your Draft Is Unchanged.'
          : 'Dictation Stopped. Your Draft Is Unchanged.'
      ),
  });
  const stopDictation = dictation.stop;
  // A full note ends the session, and says so once.
  useEffect(() => {
    if (!dictationFullRef.current) return;
    dictationFullRef.current = false;
    stopDictation();
    toast.info('This Note Is Full. Dictation Stopped.');
  }, [currentNote, stopDictation, toast]);
  // The field locking (a save, a failed read) ends the session too.
  useEffect(() => {
    if (draftLocked) stopDictation();
  }, [draftLocked, stopDictation]);
  const rememberCaret = () => {
    const field = textareaRef.current;
    if (field) caretRef.current = field.selectionEnd;
  };

  const formatDate = (dateStr: string): string => formatNoteDate(dateStr);

  /* The database searched and sorted this page (2026-12-03): it prints as it
     arrived. */
  const filteredNotes = visibleNotes;
  /* "Noted Nov 27, Updated Dec 1, Last Played Dec 2": the last part only once
     the viewer has sat at a table with this player since noting them. */
  const notedOnly = formatNotedLine(visibleNoteDates?.created, visibleNoteDates?.updated);
  const lastPlayed = formatLastPlayed(visibleNoteDates?.lastSeen);
  const notedLine = notedOnly && lastPlayed ? `${notedOnly}, ${lastPlayed}` : notedOnly;

  // Single note editor mode
  if (targetUserId) {
    const saveLabel = saving ? 'Saving...' : 'Save Note';
    const saveDisabled =
      saving || visibleLoading || visibleLoadFailed || !stateBelongsToActiveScope;
    const draftLength = visibleCurrentNote.length;
    const showCount = draftLength >= COUNT_SHOWS_FROM;
    const atCap = draftLength >= NOTE_TEXT_MAX;
    const overCap = visibleCurrentNote.trim().length > NOTE_TEXT_MAX;
    const body = (
      <>
        <p className={`${styles.quiet} sc-ink--muted`}>Only You Can See Your Notes</p>
        <label className={styles.srOnly} htmlFor="player-note-input">
          Notes About This Player
        </label>
        <textarea
          id="player-note-input"
          ref={textareaRef}
          className={styles.noteInput}
          placeholder="Add Notes About This Player..."
          value={visibleCurrentNote}
          onChange={(e) => {
            setCurrentNote(e.target.value);
            caretRef.current = e.target.selectionEnd;
          }}
          onSelect={rememberCaret}
          onBlur={rememberCaret}
          rows={compact ? 3 : 5}
          maxLength={NOTE_TEXT_MAX}
          aria-describedby={showCount ? 'player-note-count' : undefined}
          disabled={visibleLoading || visibleLoadFailed || saving}
        />

        {(showCount || dictation.supported) && (
          <div className={styles.draftTools}>
            {showCount ? (
              <span
                id="player-note-count"
                className={`${styles.count} ${overCap ? styles.countOver : atCap ? styles.countFull : ''}`}
                data-testid="note-count"
                role="status"
              >
                {`${draftLength.toLocaleString()} Of ${NOTE_TEXT_MAX.toLocaleString()} Characters`}
              </span>
            ) : (
              <span />
            )}
            {dictation.supported && (
              <button
                type="button"
                className={`${styles.word} ${styles.micBtn} ${
                  dictation.listening ? `${styles.selected} sc-ink--white` : 'sc-ink--muted'
                }`}
                aria-pressed={dictation.listening}
                aria-label={dictation.listening ? 'Stop Dictating' : 'Dictate This Note'}
                onClick={() => (dictation.listening ? dictation.stop() : dictation.start())}
                disabled={draftLocked || (!dictation.listening && atCap)}
              >
                <svg
                  className={styles.micGlyph}
                  viewBox="0 0 16 16"
                  width="14"
                  height="14"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path
                    d="M8 1.2a2.3 2.3 0 0 0-2.3 2.3v4.2a2.3 2.3 0 0 0 4.6 0V3.5A2.3 2.3 0 0 0 8 1.2z"
                    fill="currentColor"
                  />
                  <path
                    d="M3.6 7.4a.7.7 0 0 1 1.4 0 3 3 0 0 0 6 0 .7.7 0 0 1 1.4 0 4.4 4.4 0 0 1-3.7 4.3v1.7h1.8a.7.7 0 0 1 0 1.4H5.5a.7.7 0 0 1 0-1.4h1.8v-1.7a4.4 4.4 0 0 1-3.7-4.3z"
                    fill="currentColor"
                  />
                </svg>
                {dictation.listening ? 'Listening... Tap To Stop' : 'Dictate'}
              </button>
            )}
          </div>
        )}

        {notedLine && (
          <p className={`${styles.quiet} sc-ink--muted`} data-testid="note-dates">
            {notedLine}
          </p>
        )}

        {visibleLoadFailed && (
          <div className={`${styles.empty} sc-ink--red`} role="alert">
            Player Note Could Not Be Loaded.
            <button
              className={`${styles.word} sc-ink--white`}
              onClick={() => setLoadAttempt((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        )}

        <div className={styles.section}>
          <span className={`${styles.sectionTitle} sc-label sc-ink--blue`}>Tags</span>
          <div className={styles.tags} role="group" aria-label="Player Tags">
            {PRESET_TAGS.map((tag) => {
              const on = visibleSelectedTags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  className={`${styles.word} ${styles.tag} ${on ? `${styles.selected} sc-ink--white` : 'sc-ink--muted'}`}
                  aria-pressed={on}
                  onClick={() => toggleTag(tag)}
                  disabled={
                    !stateBelongsToActiveScope || visibleLoading || visibleLoadFailed || saving
                  }
                >
                  {tag}
                </button>
              );
            })}
          </div>
        </div>

        <div className={styles.section}>
          <span className={`${styles.sectionTitle} sc-label sc-ink--blue`}>Color Label</span>
          <div className={styles.colors} role="group" aria-label="Note Color">
            {NOTE_COLORS.map((color) => (
              <button
                key={color.value}
                type="button"
                className={`${styles.colorBtn} ${visibleSelectedColor === color.value ? styles.selected : ''}`}
                style={{ backgroundColor: color.hex, '--note-swatch': color.hex } as CSSProperties}
                onClick={() => setSelectedColor(color.value)}
                title={color.name}
                aria-label={color.name}
                aria-pressed={visibleSelectedColor === color.value}
                disabled={
                  !stateBelongsToActiveScope || visibleLoading || visibleLoadFailed || saving
                }
              />
            ))}
          </div>
        </div>

        {user?.id && visibleStoredNote && (
          <NoteHistory
            userId={user.id}
            targetUserId={targetUserId}
            stored={visibleStoredNote}
            disabled={draftLocked}
            onRestore={(text) => {
              /* Draft only: the restored text replaces what is in the field
                 and waits for Save like anything typed. */
              setCurrentNote(text.slice(0, NOTE_TEXT_MAX));
              caretRef.current = null;
              toast.info('Earlier Version Restored To Your Draft. Press Save Note To Keep It.');
            }}
          />
        )}
      </>
    );
    /* TWO ACTIONS OR NONE on the painted plates: with a caller to hand the
       panel back to, Cancel and Save Note take the two plates; without one
       the foot closes flat and Save Note is a lit word on the glass. */
    if (onClose) {
      return (
        <SpadeConsole
          onClose={onClose}
          className={`${styles.console} ${compact ? styles.compact : ''}`}
          eyebrow="Player Notes"
          title={targetName || 'Player'}
          pill={visibleLoading ? 'Reading' : visibleLoadFailed ? 'Unread' : 'Note'}
          pillInk={visibleLoadFailed ? 'red' : 'blue'}
          plates={{
            secondary: { label: 'Cancel', onClick: onClose },
            primary: { label: saveLabel, ink: 'white', onClick: saveNote, disabled: saveDisabled },
          }}
        >
          {body}
        </SpadeConsole>
      );
    }
    return (
      <SpadeConsole
        onClose={onClose}
        className={`${styles.console} ${compact ? styles.compact : ''}`}
        eyebrow="Player Notes"
        title={targetName || 'Player'}
        pill={visibleLoading ? 'Reading' : visibleLoadFailed ? 'Unread' : 'Note'}
        pillInk={visibleLoadFailed ? 'red' : 'blue'}
        foot="foot"
      >
        {body}
        <div className={styles.actions}>
          <button
            type="button"
            className={`${styles.word} ${styles.saveBtn} sc-ink--white`}
            onClick={saveNote}
            disabled={saveDisabled}
          >
            {saveLabel}
          </button>
        </div>
      </SpadeConsole>
    );
  }

  // Notes library mode
  const library = (
    <>
      <p className={`${styles.quiet} sc-ink--muted`}>Only You Can See Your Notes</p>
      <label className={styles.srOnly} htmlFor="player-notes-search">
        Search Notes
      </label>
      <input
        id="player-notes-search"
        type="text"
        className={styles.searchInput}
        placeholder="Search Notes..."
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        maxLength={SEARCH_MAX}
        disabled={visibleLoadFailed || saving}
      />

      <div className={styles.sortRow} role="group" aria-label="Sort Notes">
        <span className={`${styles.sectionTitle} sc-label sc-ink--blue`}>Sort</span>
        <button
          type="button"
          className={`${styles.word} ${styles.sortBtn} ${
            activeSort === 'updated' ? `${styles.selected} sc-ink--white` : 'sc-ink--muted'
          }`}
          aria-pressed={activeSort === 'updated'}
          onClick={() => setLibrarySort('updated')}
        >
          Recently Updated
        </button>
        <button
          type="button"
          className={`${styles.word} ${styles.sortBtn} ${
            activeSort === 'name' ? `${styles.selected} sc-ink--white` : 'sc-ink--muted'
          }`}
          aria-pressed={activeSort === 'name'}
          onClick={() => setLibrarySort('name')}
        >
          Name (A To Z)
        </button>
        <button
          type="button"
          className={`${styles.word} ${styles.sortBtn} ${
            activeSort === 'played' ? `${styles.selected} sc-ink--white` : 'sc-ink--muted'
          }`}
          aria-pressed={activeSort === 'played'}
          onClick={() => setLibrarySort('played')}
        >
          Recently Played Against
        </button>
      </div>

      <div className={styles.notesList}>
        {visibleLoading ? (
          <div className={`${styles.empty} sc-ink--muted`}>Loading Notes...</div>
        ) : visibleLoadFailed ? (
          <div className={`${styles.empty} sc-ink--red`} role="alert">
            Player Notes Could Not Be Loaded. Close And Try Again.
          </div>
        ) : filteredNotes.length === 0 ? (
          <div className={`${styles.empty} sc-ink--muted`}>
            {appliedSearch ? 'No Matching Notes' : 'No Notes Yet'}
          </div>
        ) : (
          filteredNotes.map((note, idx) => (
            <StaggeredCard key={note.id} position={idx % LIBRARY_PAGE_SIZE}>
              <div className={styles.noteHeader}>
                <div className={styles.targetInfo}>
                  <span
                    className={styles.swatch}
                    style={{ backgroundColor: note.color }}
                    aria-hidden="true"
                  />
                  <div className={styles.avatar}>
                    {note.targetAvatar ? (
                      <img loading="lazy" decoding="async" src={note.targetAvatar} alt="" />
                    ) : (
                      ''
                    )}
                  </div>
                  <span className={`${styles.targetName} sc-ink--silver`}>{note.targetName}</span>
                </div>
                <span className={`${styles.noteDate} sc-ink--muted`}>
                  {formatDate(note.lastUpdated)}
                </span>
              </div>
              {note.lastSeen && formatLastPlayed(note.lastSeen) && (
                <p className={`${styles.quiet} sc-ink--muted`} data-testid="note-last-played">
                  {formatLastPlayed(note.lastSeen)}
                </p>
              )}
              <p className={`${styles.noteText} sc-copy`}>{note.note}</p>
              <div className={styles.noteFoot}>
                {note.tags.length > 0 && (
                  <div className={styles.noteTags}>
                    {note.tags.map((tag) => (
                      <span key={tag} className={`${styles.noteTag} sc-ink--blue`}>
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
                <div className={styles.cardActions}>
                  {/* EDIT FROM THE LIBRARY (2026-12-03): the library could read
                      and delete a note but not open it. The note opens in the
                      one app-level editor, above this list. */}
                  <button
                    type="button"
                    className={`${styles.word} ${styles.editBtn} sc-ink--white`}
                    onClick={() =>
                      usePlayerNoteDialogStore.getState().open({
                        targetUserId: note.targetUserId,
                        targetName: note.targetName,
                        targetAvatar: note.targetAvatar,
                      })
                    }
                    aria-label={`Edit Note On ${note.targetName}`}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className={`${styles.word} ${styles.deleteBtn} sc-ink--red`}
                    onClick={() => deleteNote(note.id)}
                    aria-label={`Delete Note On ${note.targetName}`}
                  >
                    Delete
                  </button>
                </div>
              </div>
            </StaggeredCard>
          ))
        )}
      </div>

      {!visibleLoading && !visibleLoadFailed && filteredNotes.length > 0 && (
        <div className={styles.moreRow}>
          <span className={`${styles.quiet} sc-ink--muted`} data-testid="notes-shown" role="status">
            {`Showing ${filteredNotes.length.toLocaleString()} Of ${Math.max(
              visibleMatched,
              filteredNotes.length
            ).toLocaleString()}`}
          </span>
          {filteredNotes.length < visibleMatched && (
            <button
              type="button"
              className={`${styles.word} sc-ink--white`}
              onClick={showMore}
              disabled={loadingMore}
            >
              {loadingMore ? 'Loading...' : 'Show More'}
            </button>
          )}
        </div>
      )}

      {/* EXPORT AND IMPORT (2026-12-03): the player's notes as a file, and a
          file back into the library. */}
      <div className={styles.section}>
        <span className={`${styles.sectionTitle} sc-label sc-ink--blue`}>Your Notes As A File</span>
        <div className={styles.transferRow}>
          <button
            type="button"
            className={`${styles.word} sc-ink--white`}
            onClick={exportNotes}
            disabled={
              !user?.id || visibleLoading || visibleLoadFailed || !!transfer || visibleTotal === 0
            }
          >
            {transfer === 'export' ? 'Exporting...' : 'Export'}
          </button>
          <button
            type="button"
            className={`${styles.word} sc-ink--white`}
            onClick={() => fileInputRef.current?.click()}
            disabled={!user?.id || visibleLoading || visibleLoadFailed || !!transfer}
          >
            {transfer === 'import' ? 'Importing...' : 'Import'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className={styles.srOnly}
            tabIndex={-1}
            aria-label="Choose A Notes File To Import"
            onChange={importFile}
          />
        </div>
      </div>
    </>
  );
  if (onClose) {
    return (
      <SpadeConsole
        onClose={onClose}
        className={styles.console}
        eyebrow="Player Notes"
        title="Notes Library"
        pill={visibleLoading ? 'Reading' : `${visibleTotal.toLocaleString()} Notes`}
        foot="foot"
      >
        {library}
        <div className={styles.actions}>
          <button type="button" className={`${styles.word} sc-ink--white`} onClick={onClose}>
            Close
          </button>
        </div>
      </SpadeConsole>
    );
  }
  return (
    <SpadeConsole
      onClose={onClose}
      className={styles.console}
      eyebrow="Player Notes"
      title="Notes Library"
      pill={visibleLoading ? 'Reading' : `${visibleTotal.toLocaleString()} Notes`}
      foot="foot"
    >
      {library}
    </SpadeConsole>
  );
}
