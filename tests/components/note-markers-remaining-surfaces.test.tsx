/**
 * THE POST-IT ON THE REMAINING SURFACES (2026-12-02).
 *
 * The My Players card of a tournament is the one newly wired surface that
 * mounts from props alone, so it is rendered here: a noted player is marked in
 * the note colour, an un-noted one is not, and the viewer's own row never is.
 * The same lookup feeds every other surface wired in the same change; how the
 * post-it sits in each row is measured in a browser by
 * tests/e2e/css/note-markers-fit-their-rows.spec.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const notes = vi.hoisted(() => ({ map: new Map<string, string>() }));
vi.mock('@/hooks/usePlayerNoteMarkers', () => ({
  usePlayerNoteMarkers: (viewerId: string | null | undefined) =>
    viewerId ? notes.map : new Map<string, string>(),
}));

import MyPlayersCard from '@/components/tournament/details/MyPlayersCard';
import type { MyPlayersSummary } from '@/components/tournament/details/myPlayersSummary';
import { useUserStore } from '@/stores/useUserStore';

const VIEWER = '11111111-1111-4111-8111-111111111111';
const NOTED = '33333333-3333-4333-8333-333333333333';
const PLAIN = '55555555-5555-4555-8555-555555555555';
const MARK = '[data-testid="player-note-marker"]';

const summary = (): MyPlayersSummary => ({
  mode: 'finished',
  entered: 3,
  alive: 0,
  bestRank: 0,
  totalChips: 0,
  players: [
    [VIEWER, 'ViewerSelf'],
    [NOTED, 'NotedPlayer'],
    [PLAIN, 'PlainPlayer'],
  ].map(([userId, username], i) => ({
    userId,
    username,
    avatarUrl: null,
    state: 'out' as const,
    rank: null,
    position: 10 + i,
    chips: 0,
    tableId: null,
    tableName: null,
  })),
  byTable: new Map(),
});

const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

afterEach(() => {
  cleanup();
  notes.map = new Map();
  useUserStore.setState({ user: null });
});

describe('the My Players card', () => {
  it('marks a noted player in the note colour and nobody else', () => {
    useUserStore.setState({ user: { id: VIEWER } as never });
    notes.map = new Map([
      [NOTED, 'green'],
      [VIEWER, 'red'],
    ]);
    render(<MyPlayersCard summary={summary()} tournamentId="t-1" />);
    const marked = row('NotedPlayer').querySelector(MARK);
    expect(marked?.className).toBe('player-note-marker player-note-marker--green');
    expect(screen.getByText('NotedPlayer').firstElementChild).toBe(marked);
    expect(row('PlainPlayer').querySelector(MARK)).toBeNull();
    // Never the viewer's own row, even with a note stored against their id.
    expect(row('ViewerSelf').querySelector(MARK)).toBeNull();
  });

  it('marks nobody for a signed-out reader', () => {
    notes.map = new Map([[NOTED, 'green']]);
    render(<MyPlayersCard summary={summary()} tournamentId="t-1" />);
    expect(document.querySelector(MARK)).toBeNull();
  });
});
