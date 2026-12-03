/**
 * THE POST-IT BESIDE A NAME (2026-12-02).
 *
 * The seat's note marker, drawn inline wherever a player's name is printed.
 * This pins the shared piece every surface uses:
 *  - the glyph says what it is, is not interactive, and wears the note colour;
 *  - it is drawn only for a player the viewer holds a note on;
 *  - it is never drawn for the viewer's own id, for a signed-out reader, or at
 *    an anonymous table, where it would say who a seat is;
 *  - its colours are the seat marker's colours, value for value.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const notes = vi.hoisted(() => ({
  map: new Map<string, string>(),
  askedFor: [] as Array<string | null | undefined>,
}));
vi.mock('../../src/hooks/usePlayerNoteMarkers', () => ({
  usePlayerNoteMarkers: (viewerId: string | null | undefined) => {
    notes.askedFor.push(viewerId);
    return viewerId ? notes.map : new Map<string, string>();
  },
}));

import { NotedPlayerMark, PlayerNoteMarker } from '../../src/components/common/PlayerNoteMarker';
import { useNoteMarkerLookup } from '../../src/hooks/useNoteMarkerLookup';
import { useUserStore } from '../../src/stores/useUserStore';

const VIEWER = 'viewer-1';
const LABEL = 'You Have A Note On This Player';

afterEach(() => {
  cleanup();
  notes.map = new Map();
  notes.askedFor.length = 0;
  useUserStore.setState({ user: null });
});

describe('the glyph', () => {
  it('names itself, is an image and not a control', () => {
    render(<PlayerNoteMarker />);
    const marker = screen.getByRole('img', { name: LABEL });
    expect(marker).toHaveAttribute('title', LABEL);
    expect(marker.tagName).toBe('SPAN');
    expect(marker).not.toHaveAttribute('tabindex');
    expect(marker.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each(['red', 'orange', 'yellow', 'green', 'blue', 'purple'])(
    'wears the %s note colour',
    (color) => {
      render(<PlayerNoteMarker color={color} />);
      expect(screen.getByRole('img', { name: LABEL }).className).toBe(
        `player-note-marker player-note-marker--${color}`
      );
    }
  );

  it.each(['none', undefined, null, 'chartreuse', 'red x'])(
    'stays the default brass for %s',
    (color) => {
      render(<PlayerNoteMarker color={color} />);
      expect(screen.getByRole('img', { name: LABEL }).className).toBe('player-note-marker');
    }
  );

  it('takes a size and a class without losing its own', () => {
    render(<PlayerNoteMarker color="blue" size={18} className="extra" />);
    const marker = screen.getByRole('img', { name: LABEL });
    expect(marker.className).toBe('player-note-marker player-note-marker--blue extra');
    expect(marker.style.width).toBe('18px');
    expect(marker.style.height).toBe('18px');
  });
});

describe('the mark for one player', () => {
  it('draws for a noted player, in the note colour', () => {
    notes.map = new Map([['villain', 'orange']]);
    render(<NotedPlayerMark playerId="villain" viewerId={VIEWER} />);
    expect(screen.getByRole('img', { name: LABEL }).className).toContain(
      'player-note-marker--orange'
    );
  });

  it('draws nothing for a player the viewer has no note on', () => {
    notes.map = new Map([['villain', 'orange']]);
    render(<NotedPlayerMark playerId="somebody-else" viewerId={VIEWER} />);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it("draws nothing for the viewer's own id, whatever the feed says", () => {
    notes.map = new Map([[VIEWER, 'red']]);
    render(<NotedPlayerMark playerId={VIEWER} viewerId={VIEWER} />);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('draws nothing without a player id', () => {
    notes.map = new Map([['villain', 'orange']]);
    render(
      <>
        <NotedPlayerMark playerId={null} viewerId={VIEWER} />
        <NotedPlayerMark playerId={undefined} viewerId={VIEWER} />
        <NotedPlayerMark playerId="" viewerId={VIEWER} />
      </>
    );
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('draws nothing for a signed-out reader', () => {
    notes.map = new Map([['villain', 'orange']]);
    render(<NotedPlayerMark playerId="villain" viewerId={null} />);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('reads the signed-in viewer from the store when the surface passes none', () => {
    notes.map = new Map([['villain', 'yellow']]);
    useUserStore.setState({ user: { id: VIEWER } as never });
    render(<NotedPlayerMark playerId="villain" />);
    expect(screen.getByRole('img', { name: LABEL })).toBeInTheDocument();
    expect(notes.askedFor).toContain(VIEWER);
  });

  it('an anonymous table draws nothing and does not even open the feed', () => {
    notes.map = new Map([['villain', 'orange']]);
    render(<NotedPlayerMark playerId="villain" viewerId={VIEWER} anonymous />);
    expect(screen.queryByRole('img')).toBeNull();
    expect(notes.askedFor.every((id) => id === null)).toBe(true);
  });
});

describe('the lookup a list asks once', () => {
  it('answers a colour, the default label, or null', () => {
    notes.map = new Map([
      ['a', 'green'],
      ['b', 'none'],
      [VIEWER, 'red'],
    ]);
    const { result } = renderHook(() => useNoteMarkerLookup({ viewerId: VIEWER }));
    expect(result.current('a')).toBe('green');
    expect(result.current('b')).toBe('none');
    expect(result.current('c')).toBeNull();
    expect(result.current(VIEWER)).toBeNull();
    expect(result.current(null)).toBeNull();
  });
});

describe('the colours are the seat marker colours', () => {
  const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8');
  const inline = read('src/components/common/PlayerNoteMarker.css');
  const seat = read('src/components/table/SeatSlot.css');
  const block = (css: string, selector: string) => {
    const at = css.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css
      .slice(at, css.indexOf('}', at))
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('--sp-note-'))
      .join('\n');
  };

  it.each(['red', 'orange', 'yellow', 'green', 'blue', 'purple'])('%s', (color) => {
    const mine = block(inline, `.player-note-marker--${color}`);
    expect(mine.split('\n')).toHaveLength(3);
    expect(mine).toBe(block(seat, `.seat__note-marker--${color}`));
  });

  it('the default face, fold and ink are the brass the seat paints', () => {
    const source = read('src/components/common/PlayerNoteMarker.tsx');
    const seatSource = read('src/components/table/SeatSlot.tsx');
    for (const fallback of [
      'var(--sp-note-face, #d6ad52)',
      'var(--sp-note-fold, #8a6d2a)',
      'var(--sp-note-ink, #2a2208)',
    ]) {
      expect(source).toContain(fallback);
      expect(seatSource).toContain(fallback);
    }
  });

  it('the inline marker is never a tap target and does not import the seat stylesheet', () => {
    expect(inline).toMatch(/\.player-note-marker \{[^}]*pointer-events: none;/);
    expect(read('src/components/common/PlayerNoteMarker.tsx')).not.toMatch(/import[^;]*SeatSlot/);
  });
});
