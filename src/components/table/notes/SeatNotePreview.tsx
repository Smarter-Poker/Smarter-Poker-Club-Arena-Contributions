/**
 * THE NOTE PREVIEW ON THE FELT (2026-12-03).
 *
 * A tap on a seat's post-it opens this: a small card anchored to that seat
 * with the note's colour, tags and first lines, and an Edit Note key that
 * opens the one app-level editor (usePlayerNoteDialogStore). Reading a note
 * mid-hand used to mean the avatar menu, the note door and a full sheet over
 * the felt.
 *
 * ONE BEHAVIOUR. The post-it toggles the card. It closes on the post-it, on
 * its own X, on Escape, on a tap anywhere outside it, and when Edit Note
 * hands over to the editor. It never closes itself: no timer, and a new hand,
 * a fold or the action moving on leave it exactly where the player put it.
 *
 * WHERE IT SITS. Inside the table's own root (so a table that is hidden or
 * swiped away takes its card with it), placed beside the post-it it came
 * from and kept inside the root and wholly above the action bar: it may
 * cover felt, never the hero's buttons. The placement is the pure function
 * below, measured in tests/e2e/css/the-post-it-is-never-under-the-plate.spec.ts.
 *
 * PRIVATE. The text comes from the viewer's own row through
 * playerNotesService.getNote. A failed read prints no note text at all. The
 * table never mounts this at an anonymous table.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { usePlayerNoteDialogStore } from '../../../stores/usePlayerNoteDialogStore';
import { SeatNoteGlyph } from './SeatNoteGlyph';
import { useSeatNoteText } from './useSeatNoteText';
import './SeatNotes.css';

export interface SeatNotePreviewTarget {
  playerId: string;
  playerName: string;
  playerAvatar?: string | null;
  /** The post-it button the card came from. */
  anchor: HTMLElement;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PreviewPlacementInput {
  /** The table root, in viewport pixels. */
  root: Box;
  /** The post-it, in viewport pixels. */
  anchor: Box;
  /** The card's own size. */
  card: { width: number; height: number };
  /** Where the action bar begins (viewport y), or the root's bottom. */
  floor: number;
  /** The hero's own seat and cards: covered only when nothing else fits. */
  avoid?: Box | null;
  margin?: number;
  gap?: number;
}

/**
 * Where the card goes, as an offset from the root's top-left corner.
 * Always wholly inside the root and wholly above the action bar. Of the two
 * sides of the post-it, below is tried first and above second, and a side
 * that would lie over the hero's own seat and cards loses to one that would
 * not; when neither side fits, as low as the bar allows.
 */
export function placeSeatNotePreview(input: PreviewPlacementInput): { left: number; top: number } {
  const { root, anchor, card, floor } = input;
  const margin = input.margin ?? 8;
  const gap = input.gap ?? 8;
  const minLeft = root.left + margin;
  const maxLeft = Math.max(minLeft, root.right - margin - card.width);
  const centre = (anchor.left + anchor.right) / 2;
  const left = Math.min(maxLeft, Math.max(minLeft, centre - card.width / 2));
  const minTop = root.top + margin;
  const maxTop = Math.max(minTop, Math.min(floor, root.bottom) - margin - card.height);
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - card.height;
  const avoid = input.avoid;
  const coversHero = (top: number) =>
    !!avoid &&
    left < avoid.right &&
    avoid.left < left + card.width &&
    top < avoid.bottom &&
    avoid.top < top + card.height;
  const fits = [below <= maxTop ? below : null, above >= minTop ? above : null].filter(
    (top): top is number => top !== null
  );
  const top = fits.find((candidate) => !coversHero(candidate)) ?? fits[0] ?? maxTop;
  return { left: left - root.left, top: Math.min(maxTop, Math.max(minTop, top)) - root.top };
}

export interface SeatNotePreviewProps {
  viewerId: string | null | undefined;
  target: SeatNotePreviewTarget;
  /** The note's colour label, live from the table's marker feed. */
  color?: string | null;
  onClose: () => void;
}

export function SeatNotePreview({ viewerId, target, color, onClose }: SeatNotePreviewProps) {
  const read = useSeatNoteText(viewerId, target.playerId);
  const cardRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const { anchor } = target;

  const measure = useCallback(() => {
    const card = cardRef.current;
    const root = card?.offsetParent as HTMLElement | null;
    if (!card || !root) return;
    const rootBox = root.getBoundingClientRect();
    // A table drawn at a scale (the tile view) measures in screen pixels but
    // is positioned in its own: divide the answer back.
    const scale = root.offsetWidth > 0 ? rootBox.width / root.offsetWidth || 1 : 1;
    const bar = root.querySelector('.action-panel-wrapper');
    const barBox = bar?.getBoundingClientRect();
    const floor = barBox && barBox.height > 0 ? barBox.top : rootBox.bottom;
    /* A seat that has left the felt has no box: the card stays where it was
       rather than jumping to the corner (the player is still reading it). */
    if (!anchor.isConnected) return;
    // The hero's seat and private cards, as one box.
    let avoid: Box | null = null;
    for (const el of root.querySelectorAll(
      '.seat-wrapper--hero .seat__avatar-wrap, .seat-wrapper--hero .seat__info, .seat-wrapper--hero .seat__cards--hero .seat__card'
    )) {
      const box = el.getBoundingClientRect();
      if (!(box.width > 0 && box.height > 0)) continue;
      avoid = avoid
        ? {
            left: Math.min(avoid.left, box.left),
            top: Math.min(avoid.top, box.top),
            right: Math.max(avoid.right, box.right),
            bottom: Math.max(avoid.bottom, box.bottom),
          }
        : { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    }
    const next = placeSeatNotePreview({
      root: rootBox,
      anchor: anchor.getBoundingClientRect(),
      card: { width: card.offsetWidth * scale, height: card.offsetHeight * scale },
      floor,
      avoid,
    });
    const scaled = { left: Math.round(next.left / scale), top: Math.round(next.top / scale) };
    setPlace((prev) =>
      prev && prev.left === scaled.left && prev.top === scaled.top ? prev : scaled
    );
  }, [anchor]);

  // Placed before paint, and again whenever the card's own size changes (the
  // text arriving) or the table is resized.
  useLayoutEffect(() => {
    measure();
    const card = cardRef.current;
    const root = card?.offsetParent as HTMLElement | null;
    if (!card || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    if (root) observer.observe(root);
    return () => observer.disconnect();
  }, [measure, read.status]);

  // Focus moves into the card so a keyboard reaches Edit Note; it returns to
  // the post-it when the card closes by the keyboard.
  // (Once it has been placed: a card still hidden cannot take the focus.)
  const placed = place !== null;
  useEffect(() => {
    if (placed) cardRef.current?.focus({ preventScroll: true });
  }, [target.playerId, placed]);

  const closeToAnchor = useCallback(() => {
    onClose();
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
  }, [anchor, onClose]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const at = event.target as Node | null;
      if (!at) return;
      if (cardRef.current?.contains(at)) return;
      // The post-it's own tap toggles the card; closing here too would
      // close it and let the click reopen it.
      if (anchor.contains(at)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      closeToAnchor();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [anchor, onClose, closeToAnchor]);

  const openEditor = () => {
    usePlayerNoteDialogStore.getState().open({
      targetUserId: target.playerId,
      targetName: target.playerName,
      targetAvatar: target.playerAvatar,
    });
    onClose();
  };

  const note = read.status === 'ready' ? read.note : null;
  const text = note?.note.trim() ?? '';
  const tags = note?.tags ?? [];
  const style: CSSProperties = place
    ? { left: place.left, top: place.top }
    : { left: 0, top: 0, visibility: 'hidden' };

  return (
    <div
      ref={cardRef}
      className="seat-note-preview"
      role="dialog"
      aria-label={`Your Note On ${target.playerName}`}
      tabIndex={-1}
      data-testid="seat-note-preview"
      data-note-read={read.status}
      style={style}
      // A tap inside the card is the card's: never the felt's or a seat's.
      onClick={(event) => event.stopPropagation()}
    >
      <div className="seat-note-preview__head">
        <SeatNoteGlyph color={color} />
        <div className="seat-note-preview__who">
          <span className="seat-note-preview__label">Your Note On</span>
          <span className="seat-note-preview__name">{target.playerName}</span>
        </div>
        <button
          type="button"
          className="seat-note-preview__close"
          aria-label="Close Note Preview"
          title="Close Note Preview"
          onClick={closeToAnchor}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path
              d="M4 4l8 8M12 4l-8 8"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
      {tags.length > 0 && (
        <ul className="seat-note-preview__tags" aria-label="Tags">
          {tags.map((tag) => (
            <li key={tag} className="seat-note-preview__tag">
              {tag}
            </li>
          ))}
        </ul>
      )}
      {text && (
        <p className="seat-note-preview__text" data-testid="seat-note-preview-text">
          {text}
        </p>
      )}
      {read.status === 'ready' && !text && tags.length === 0 && (
        <p className="seat-note-preview__quiet">No Text On This Note Yet</p>
      )}
      {read.status === 'failed' && (
        <p className="seat-note-preview__quiet" role="status">
          This Note Could Not Be Read Right Now
        </p>
      )}
      <div className="seat-note-preview__foot">
        <span className="seat-note-preview__private">Only You Can See Your Notes</span>
        <button
          type="button"
          className="seat-note-preview__edit"
          data-testid="seat-note-preview-edit"
          onClick={openEditor}
        >
          Edit Note
        </button>
      </div>
    </div>
  );
}

export default SeatNotePreview;
