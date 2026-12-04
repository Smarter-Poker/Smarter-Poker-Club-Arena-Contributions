/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  THROWABLE SELECTOR — Pick from the 48 Dynamic 3D Throwables (2026-08-20)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The grid now renders the Supabase 3D renders (throwables/<id>.jpg) instead
 * of the retired hand-drawn SVGs. Pure-black image backgrounds vanish via
 * mix-blend-mode: screen (.throwable-img), so items float on the panel.
 *
 * COUNT: 48, not the 49 the comments claimed since the rebuild. Storage holds
 * 49 renders; `mouse_card.jpg` has no catalog entry and is therefore not
 * offered, which is the harmless direction of that mismatch. The dangerous
 * direction - a catalog id with no render - is pinned by
 * tests/unit/throwableCatalogIntegrity.test.ts, because a picker offering ids
 * that resolve to nothing is exactly the defect the card-back picker shipped
 * with: eight tiles, six of which painted a fallback and selected nothing.
 *
 * Five tabs: React · Throw · Sports · Cheer · VIP
 * VIP: 500 free throws/month, then 1 Diamond each. Lifetime VIP: unlimited.
 * Non-VIP: 30 free throws/month, then 1 Diamond per throw.
 */

import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  throwableService,
  Throwable,
  ThrowableCategory,
  ThrowAllowance,
} from '../../services/ThrowableService';
import { ThrowableImage, preloadThrowableImages } from './ThrowableImage';
import { useToast } from '../common/Toast';
import { showDiamondTopUp } from '../common/DiamondTopUpToast';
import './ThrowableSelector.css';
import { haptic } from '../../services/SoundService';
import { masterBus } from '../../core/MasterBus';
import { prepareThrowableArtwork } from '../../throwables/artwork';
import { SpadeConsole } from '../console/SpadeConsole';
import { getThrowableFavorites } from '../../services/ThrowableFavoritesService';
import { NOTE_COLORS, playerNotesService } from '../../services/PlayerNotesService';
import { QUICK_TAG_COLORS, quickTagPlayerColor } from '../../services/playerNoteQuickTag';
import {
  QUICK_READS,
  addQuickRead,
  quickReadLine,
  type QuickRead,
} from '../../services/notes/playerNoteQuickReads';
import { PlayerNoteRuleError } from '../../services/PlayerNotesService';
import { usePlayerPreference } from '../../hooks/usePlayerPreference';
import { useHasAnyPlayerNote } from '../../hooks/useHasAnyPlayerNote';

import { PlayerCashStats } from './PlayerCashStats';

interface ThrowableSelectorProps {
  userId: string;
  onSelect: (throwable: Throwable, requestId?: string) => void;
  onClose: () => void;
  onOpenNotes?: () => void;
  targetName?: string;
  cashTableId?: string;
  throwsEnabled?: boolean;
  /**
   * The tapped opponent (2026-11-04). With it the menu shows the note door as
   * "Add Note" or "Edit Note", and prints the existing note's colour and tags
   * under it so the read is available without opening the editor.
   */
  targetUserId?: string;
  /** Whether the viewer already holds a note on this opponent. */
  hasNote?: boolean;
}

/** Favorites leads; Party and Emoji share Reactions. Catalog IDs stay unchanged. */
type PickerCategory = 'favorites' | 'throws' | 'sports' | 'reactions' | 'premium';
const CATEGORY_LABELS: Record<PickerCategory, { label: string }> = {
  favorites: { label: 'Favorites' },
  throws: { label: 'Food' },
  sports: { label: 'Sports' },
  reactions: { label: 'Reactions' },
  premium: { label: 'VIP' },
};

export function ThrowableSelector({
  userId,
  onSelect,
  onClose,
  onOpenNotes,
  targetName,
  cashTableId,
  throwsEnabled = true,
  targetUserId,
  hasNote: hasNoteFromTable = false,
}: ThrowableSelectorProps) {
  /* THE NOTE READ, WITHOUT THE EDITOR (2026-11-04, text added 2026-12-02): the
     existing note's colour, tags and the first two lines of its text, from the
     notes service. The menu belongs to the viewer alone and the row is
     owner-only under RLS, so the text is shown to nobody else; the full note
     stays in the editor. A read that fails prints nothing at all. */
  const [notePreview, setNotePreview] = useState<{
    color: string;
    colorLabel: string;
    tags: string[];
    text: string;
  } | null>(null);
  /* A one-tap tag changes whether a note exists before the table's own marker
     read has re-rendered this menu. Until the prop moves, the tap's confirmed
     result is the truth. */
  const [noteOverride, setNoteOverride] = useState<boolean | null>(null);
  const hasNote = noteOverride ?? hasNoteFromTable;
  const noteKey = `${userId}:${targetUserId ?? ''}`;
  const noteKeyRef = useRef(noteKey);
  useEffect(() => {
    let cancelled = false;
    setNoteOverride(null);
    if (noteKeyRef.current !== noteKey) {
      noteKeyRef.current = noteKey;
      setNotePreview(null);
    }
    if (!hasNoteFromTable || !targetUserId || !userId) {
      setNotePreview(null);
      return;
    }
    playerNotesService
      .getNote(userId, targetUserId)
      .then((note) => {
        if (cancelled) return;
        const match = NOTE_COLORS.find((c) => c.hex === note.color);
        const color = match?.name ?? '';
        setNotePreview({
          color: color === 'Default' ? '' : color,
          colorLabel: match?.value ?? 'none',
          tags: note.tags,
          text: (note.note || '').trim(),
        });
      })
      .catch(() => {
        /* a preview that cannot be read simply does not print */
        if (!cancelled) setNotePreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [hasNoteFromTable, noteKey, targetUserId, userId]);

  /* ONE-TAP COLOUR TAG (2026-12-02). A ref as well as state, for the same
     reason as the throw below: two taps inside one commit both read stale
     state. The row is disabled for the whole round trip. */
  const taggingRef = useRef(false);
  const [tagging, setTagging] = useState(false);

  /* FIRST-USE HINT (2026-12-02): shown only to a viewer whose notes were read
     and found empty, until dismissed or until any note is saved. The read is
     skipped once the hint is dismissed. */
  const [noteHintDismissed, setNoteHintDismissed] = usePlayerPreference(
    'playerNotes.addNoteHintDismissed',
    false,
    'global'
  );
  const hintCouldShow = !!onOpenNotes && !!targetUserId && !noteHintDismissed;
  const hasAnyNote = useHasAnyPlayerNote(hintCouldShow ? userId : null);
  useEffect(() => {
    // Once the viewer holds a note the hint has done its job, for good.
    if (hasAnyNote === true && !noteHintDismissed) setNoteHintDismissed(true);
  }, [hasAnyNote, noteHintDismissed, setNoteHintDismissed]);
  const showNoteHint = hintCouldShow && hasAnyNote === false && !hasNote;

  const [throwables, setThrowables] = useState<Record<ThrowableCategory, Throwable[]>>({
    reactions: [],
    throws: [],
    sports: [],
    cheers: [],
    premium: [],
  });
  const [activeCategory, setActiveCategory] = useState<PickerCategory>('favorites');
  const [favorites, setFavorites] = useState<Throwable[]>([]);
  const [favoritesOwner, setFavoritesOwner] = useState<string | null>(null);
  const [favoritesError, setFavoritesError] = useState(false);
  const [favoritesAttempt, setFavoritesAttempt] = useState(0);
  const [allowance, setAllowance] = useState<ThrowAllowance | null>(null);
  const [allowanceUserId, setAllowanceUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const toast = useToast();
  const navigate = useNavigate();
  const allowanceRequestRef = useRef(0);
  const activeUserRef = useRef(userId);
  const sendingRef = useRef(false);
  const generationRef = useRef(0);
  const [sending, setSending] = useState(false);
  activeUserRef.current = userId;

  useEffect(() => {
    let active = true;
    setFavorites([]);
    setFavoritesOwner(null);
    setFavoritesError(false);
    void getThrowableFavorites()
      .then((items) => {
        if (!active || activeUserRef.current !== userId) return;
        setFavorites(items);
        setFavoritesOwner(userId);
      })
      .catch(() => {
        if (!active || activeUserRef.current !== userId) return;
        setFavoritesError(true);
        setFavoritesOwner(userId);
      });
    return () => {
      active = false;
    };
  }, [userId, favoritesAttempt]);

  useEffect(() => {
    const requestedUserId = userId;
    const request = ++allowanceRequestRef.current;
    const generation = ++generationRef.current;
    sendingRef.current = false;
    setSending(false);
    preloadThrowableImages();
    setThrowables(throwableService.getThrowablesByCategory());
    setAllowance(null);
    setAllowanceUserId(null);
    setLoading(true);

    async function refreshAllowance() {
      const next = await throwableService.getThrowAllowance(requestedUserId);
      // An old account or an earlier entitlement refresh must not overwrite
      // the currently displayed balance when responses arrive out of order.
      if (request !== allowanceRequestRef.current || activeUserRef.current !== requestedUserId)
        return;
      setAllowance(next);
      setAllowanceUserId(requestedUserId);
      setLoading(false);
    }
    void refreshAllowance();
    return () => {
      if (allowanceRequestRef.current === request) allowanceRequestRef.current += 1;
      if (generationRef.current === generation) generationRef.current += 1;
      sendingRef.current = false;
    };
  }, [userId]);

  useEffect(() => {
    return masterBus.subscribe('ENTITLEMENTS_CHANGED', (event) => {
      if (event.payload.userId !== userId || event.payload.category !== 'throwable') return;
      const request = ++allowanceRequestRef.current;
      void throwableService.getThrowAllowance(userId).then((next) => {
        if (request !== allowanceRequestRef.current || activeUserRef.current !== userId) return;
        setAllowance(next);
        setAllowanceUserId(userId);
        setLoading(false);
      });
    });
  }, [userId]);

  /**
   * AUDIT 2026-08-28 — DOUBLE-TAP SPENT TWO DIAMONDS.
   *
   * The panel stayed open and tappable for the whole round trip (onClose is
   * two awaits away), the grid buttons were never disabled, and
   * the server receipt protects repeated requests while this ref blocks a
   * second UI intent before the first has completed. A ref, not state, because two taps inside
   * one commit both read stale state.
   */
  const handleSelect = async (throwable: Throwable) => {
    if (sendingRef.current) return;
    const requestedUserId = userId;
    const generation = generationRef.current;
    const isCurrent = () =>
      generation === generationRef.current && activeUserRef.current === requestedUserId;
    sendingRef.current = true;
    setSending(true);
    try {
      await sendThrowable(throwable, requestedUserId, generation);
    } finally {
      if (isCurrent()) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  };

  const sendThrowable = async (
    throwable: Throwable,
    requestedUserId: string,
    generation: number
  ) => {
    const isCurrent = () =>
      generation === generationRef.current && activeUserRef.current === requestedUserId;
    try {
      await prepareThrowableArtwork(throwable.id);
    } catch {
      if (isCurrent()) toast.error('Reaction Artwork Could Not Load. Please Try Again.');
      return;
    }
    // Closing the picker or changing account cancels an uncharged intent.
    if (!isCurrent()) return;
    // Use the throwable only after its artwork is ready.
    const result = await throwableService.useThrowable(requestedUserId, throwable.id);
    // The charge may finish after this picker closes or switches accounts.
    // Its receipt belongs to that original intent, never the replacement UI.
    if (!isCurrent()) return;
    if (!result.success) {
      if (/diamond|insufficient/i.test(result.error || '')) {
        showDiamondTopUp(toast, navigate, {
          feature: 'Throwable',
          cost: allowance?.diamondCost || 1,
        });
      } else {
        toast.error(result.error || 'Could Not Send Reaction');
      }
      return;
    }
    onSelect(throwable, result.requestId);
    onClose();
  };

  const handleQuickTag = async (colorLabel: string) => {
    if (taggingRef.current || sendingRef.current || !targetUserId || !userId) return;
    const requestedUserId = userId;
    const requestedKey = noteKey;
    const isCurrent = () =>
      activeUserRef.current === requestedUserId && noteKeyRef.current === requestedKey;
    taggingRef.current = true;
    setTagging(true);
    haptic.light();
    try {
      const result = await quickTagPlayerColor(requestedUserId, targetUserId, colorLabel);
      if (!isCurrent()) return;
      setNoteOverride(result.hasNote);
      if (result.hasNote) {
        const name = NOTE_COLORS.find((c) => c.value === result.colorLabel)?.name ?? '';
        setNotePreview({
          color: name === 'Default' ? '' : name,
          colorLabel: result.colorLabel,
          tags: result.tags,
          text: result.text.trim(),
        });
        setNoteHintDismissed(true);
      } else {
        setNotePreview(null);
      }
    } catch {
      // The previous colour, preview and marker all stay exactly as they were.
      // The player is told through the Toast layer; this file sends no
      // telemetry (tests/throwables-play-the-measured-grammar.law.test.ts).
      if (isCurrent()) toast.error('Could Not Tag This Player. Please Try Again.');
    } finally {
      taggingRef.current = false;
      setTagging(false);
    }
  };

  /* ONE-TAP READS (2026-12-03). While the clock runs there is no time to open
     the editor: one tap adds a dated line to the note ("Dec 3: Folds To
     Pressure") through the one writer, creating the note when none exists.
     The same latch as the colour tag, so the two rows are disabled together
     for the round trip and a second tap cannot race the first. A read that is
     already the note's last line today is lit, and tapping it writes nothing. */
  const handleQuickRead = async (read: QuickRead) => {
    if (taggingRef.current || sendingRef.current || !targetUserId || !userId) return;
    const requestedUserId = userId;
    const requestedKey = noteKey;
    const isCurrent = () =>
      activeUserRef.current === requestedUserId && noteKeyRef.current === requestedKey;
    taggingRef.current = true;
    setTagging(true);
    haptic.light();
    try {
      const result = await addQuickRead(requestedUserId, targetUserId, read);
      if (!isCurrent()) return;
      const name = NOTE_COLORS.find((c) => c.value === result.colorLabel)?.name ?? '';
      setNoteOverride(true);
      setNotePreview({
        color: name === 'Default' ? '' : name,
        colorLabel: result.colorLabel,
        tags: result.tags,
        text: result.text.trim(),
      });
      setNoteHintDismissed(true);
      if (result.added) toast.success('Read Added To Your Note');
    } catch (error) {
      // The note, its preview and the marker all stay exactly as they were.
      if (!isCurrent()) return;
      toast.error(
        error instanceof PlayerNoteRuleError && error.code === 'too_long'
          ? 'This Note Is Full. Open It To Make Room.'
          : 'Could Not Add This Read. Please Try Again.'
      );
    } finally {
      taggingRef.current = false;
      setTagging(false);
    }
  };
  /* The note's last line, when the menu holds a confirmed read of the note. */
  const lastNoteLine =
    hasNote && notePreview?.text
      ? notePreview.text.slice(notePreview.text.lastIndexOf('\n') + 1).trim()
      : '';

  const visibleItems =
    activeCategory === 'favorites'
      ? favoritesOwner === userId
        ? favorites
        : []
      : activeCategory === 'reactions'
        ? [...throwables.reactions, ...throwables.cheers]
        : throwables[activeCategory];
  const allowanceLoading = loading || allowanceUserId !== userId;

  return (
    <SpadeConsole
      className="throwable-selector"
      title="Player Menu"
      eyebrow={targetName || 'Throwables'}
      pill={throwsEnabled ? CATEGORY_LABELS[activeCategory].label : undefined}
      closeLabel="Close Player Menu"
      closeDisabled={sending}
      onClose={() => {
        if (!sendingRef.current) onClose();
      }}
      foot="foot"
      onClick={(e) => e.stopPropagation()}
    >
      {cashTableId && targetUserId && (
        <PlayerCashStats
          key={JSON.stringify([userId, cashTableId, targetUserId])}
          tableId={cashTableId}
          playerId={targetUserId}
        />
      )}
      <div className="throwable-selector__header">
        {/* THE NOTE DOOR (Dan 2026-11-04). Notes had two users in production:
            the way in was a small "Notes" word in this header. It is now the
            first thing in the menu, says what it does, carries the post-it,
            and shows the colour and tags of a note that already exists. The
            note's text, the first-use hint and the one-tap colour row print
            under it (2026-12-02). */}
        {onOpenNotes && (
          <button
            className={`throwable-selector__tab throwable-selector__note-door${
              hasNote ? ' throwable-selector__note-door--has-note' : ''
            }`}
            onClick={onOpenNotes}
            disabled={sending}
            aria-label={hasNote ? 'Edit Your Note On This Player' : 'Add A Note On This Player'}
          >
            <svg
              className="throwable-selector__note-glyph"
              viewBox="0 0 16 16"
              width="14"
              height="14"
              aria-hidden="true"
              focusable="false"
            >
              <path
                d="M2.2 1.6h11.6c.6 0 1 .4 1 1v8.1L10.7 14.8H2.2c-.6 0-1-.4-1-1V2.6c0-.6.4-1 1-1z"
                fill="currentColor"
              />
              <path d="M14.8 10.7l-4.1 4.1v-3.1c0-.6.4-1 1-1h3.1z" fill="rgba(0,0,0,0.45)" />
            </svg>
            <span className="throwable-selector__note-door-label">
              {hasNote ? 'Edit Note' : 'Add Note'}
              {notePreview && (notePreview.color || notePreview.tags.length > 0) && (
                <span className="throwable-selector__note-preview">
                  {[notePreview.color, ...notePreview.tags].filter(Boolean).join(', ')}
                </span>
              )}
            </span>
          </button>
        )}
        {throwsEnabled && allowance && allowanceUserId === userId && (
          <span className="throwable-selector__allowance">
            {allowance.unavailable ? (
              <span className="throwable-selector__cost">Allowance Unavailable</span>
            ) : allowance.unlimited ? (
              <span className="throwable-selector__free">Lifetime VIP / Unlimited</span>
            ) : allowance.freeThrowsRemaining > 0 ? (
              <span className="throwable-selector__free">
                {' '}
                {allowance.freeThrowsRemaining} Free
              </span>
            ) : allowance.packThrowsRemaining > 0 ? (
              <span className="throwable-selector__free">
                {' '}
                {allowance.packThrowsRemaining} Pack
              </span>
            ) : (
              <span className="throwable-selector__cost"> {allowance.diamondCost} Each</span>
            )}
          </span>
        )}
      </div>

      {onOpenNotes && hasNote && notePreview?.text && (
        <p className="throwable-selector__note-text" data-testid="note-text-preview">
          {notePreview.text}
        </p>
      )}

      {showNoteHint && (
        <div className="throwable-selector__note-hint" role="note">
          <span className="throwable-selector__note-hint-text">
            Tap Add Note To Keep A Private Read On This Player
          </span>
          <button
            type="button"
            className="throwable-selector__tab throwable-selector__note-hint-dismiss"
            onClick={() => setNoteHintDismissed(true)}
            aria-label="Dismiss This Hint"
          >
            Got It
          </button>
        </div>
      )}

      {onOpenNotes && targetUserId && (
        <div className="throwable-selector__quick-tag" role="group" aria-label="Color Tag">
          <div className="throwable-selector__quick-tag-head">
            <span className="throwable-selector__quick-tag-title">Color Tag</span>
            <button
              type="button"
              className="throwable-selector__tab throwable-selector__quick-tag-clear"
              onClick={() => handleQuickTag('none')}
              disabled={tagging || sending || !hasNote}
              aria-label="Clear This Player's Color Tag"
            >
              Clear
            </button>
          </div>
          <div className="throwable-selector__quick-tag-row">
            {QUICK_TAG_COLORS.map((color) => {
              const on = hasNote && notePreview?.colorLabel === color.value;
              return (
                <button
                  key={color.value}
                  type="button"
                  className={`throwable-selector__quick-tag-btn${
                    on ? ' throwable-selector__quick-tag-btn--on' : ''
                  }`}
                  onClick={() => handleQuickTag(color.value)}
                  disabled={tagging || sending}
                  aria-busy={tagging}
                  aria-pressed={on}
                  aria-label={`Tag This Player ${color.name}`}
                  title={color.name}
                >
                  <span
                    className="throwable-selector__quick-tag-swatch"
                    style={{ backgroundColor: color.hex }}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ONE-TAP READS (2026-12-03): behind the same gate as the colour tag, so
          an anonymous table (which hands this menu no note door and no
          target to note) never offers them. */}
      {onOpenNotes && targetUserId && (
        <div
          className="throwable-selector__quick-tag throwable-selector__quick-read"
          role="group"
          aria-label="Quick Reads"
        >
          <div className="throwable-selector__quick-tag-head">
            <span className="throwable-selector__quick-tag-title">Quick Reads</span>
          </div>
          <div className="throwable-selector__quick-read-row">
            {QUICK_READS.map((read) => {
              const on = lastNoteLine !== '' && lastNoteLine === quickReadLine(read);
              return (
                <button
                  key={read}
                  type="button"
                  className={`throwable-selector__tab throwable-selector__quick-read-btn${
                    on ? ' throwable-selector__quick-read-btn--on' : ''
                  }`}
                  onClick={() => handleQuickRead(read)}
                  disabled={tagging || sending}
                  aria-busy={tagging}
                  aria-pressed={on}
                  aria-label={
                    on ? `${read}, Added To Your Note Today` : `Add The Read ${read} To Your Note`
                  }
                >
                  {read}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {throwsEnabled && (
        <>
          {/* Category Tabs */}
          <div className="throwable-selector__tabs">
            {(Object.keys(CATEGORY_LABELS) as PickerCategory[]).map((cat) => (
              <button
                key={cat}
                className={`throwable-selector__tab ${activeCategory === cat ? 'throwable-selector__tab--active' : ''}`}
                data-cat={cat}
                onClick={() => {
                  haptic.light();
                  setActiveCategory(cat);
                }}
                title={CATEGORY_LABELS[cat].label}
              >
                {CATEGORY_LABELS[cat].label}
              </button>
            ))}
          </div>

          {activeCategory === 'favorites' && favoritesOwner !== userId && (
            <p className="throwable-selector__status" role="status">
              Loading Favorites...
            </p>
          )}
          {activeCategory === 'favorites' && favoritesOwner === userId && favoritesError && (
            <div className="throwable-selector__status" role="alert">
              Favorites Could Not Be Loaded.
              <button
                className="throwable-selector__tab"
                onClick={() => setFavoritesAttempt((n) => n + 1)}
              >
                Retry
              </button>
            </div>
          )}
          {/* Throwable Grid — 3D renders on black, blended transparent */}
          <div className="throwable-selector__grid" data-cat={activeCategory}>
            {visibleItems.map((throwable) => (
              <button
                key={throwable.id}
                data-throwable-id={throwable.id}
                className="throwable-selector__item"
                onClick={() => {
                  haptic.light();
                  handleSelect(throwable);
                }}
                disabled={sending || allowanceLoading}
                aria-busy={sending}
                title={throwable.name}
              >
                <div className="throwable-selector__icon throwable-selector__icon--img">
                  <ThrowableImage throwableId={throwable.id} size={84} loading="lazy" />
                </div>
                <span className="throwable-selector__name">{throwable.name}</span>
              </button>
            ))}
          </div>

          {/* Dan 2026-08-21: a way to buy more without leaving the table blind.
          Deep-links straight to the Diamonds tab rather than the store root,
          so the next tap is the purchase and not another menu. */}
          {!allowance?.unlimited && (
            <button
              className="throwable-selector__buy"
              disabled={sending}
              onClick={() => {
                if (sendingRef.current) return;
                haptic.light();
                onClose();
                navigate('/marketplace?tab=diamonds');
              }}
            >
              <span className="throwable-selector__buy-icon" aria-hidden>
                ◆
              </span>
              <span className="throwable-selector__buy-label">Get More Throwables</span>
              <span className="throwable-selector__buy-chevron" aria-hidden>
                ›
              </span>
            </button>
          )}
        </>
      )}
    </SpadeConsole>
  );
}

export default ThrowableSelector;
