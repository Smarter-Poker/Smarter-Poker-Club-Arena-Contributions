/**
 * Shared pieces of the note-marker render families
 * (tests/e2e/css/note-markers-fit-their-rows.spec.ts).
 */
import type { ReactNode } from 'react';
import { PlayerNoteMarker } from '../../../../src/components/common/PlayerNoteMarker';

/** 24 characters with no break opportunity: the widest name a row must hold. */
export const LONG_NAME = 'Maximilian_Alexander_VII';
export const SHORT_NAME = 'Ace';
export const NAMES = [LONG_NAME, SHORT_NAME] as const;

export interface FamilyProps {
  /** Draw the post-it beside every name. Off is the same page without it. */
  noted: boolean;
}

/** The glyph a wired surface prints, or nothing. */
export function mark(noted: boolean, size?: number, className?: string): ReactNode {
  return noted ? <PlayerNoteMarker color="yellow" size={size} className={className} /> : null;
}

/** A player id the stubbed lookup answers for (noted) or not (plain). */
export const idFor = (noted: boolean, n: number) => `${noted ? 'noted' : 'plain'}-${n}`;

export function Surface({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div data-surface={id} style={{ marginBottom: 12 }}>
      {children}
    </div>
  );
}
