import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  waitlist: vi.fn(),
  gameLobby: vi.fn(),
  tick: vi.fn(),
  seats: vi.fn(
    async (): Promise<{ data: { seat_number: number; user_id: string }[]; error: null }> => ({
      data: [],
      error: null,
    })
  ),
  averagePot: vi.fn(async () => null),
}));
/* The viewer's private notes: the post-it beside a name. */
const notes = vi.hoisted(() => ({ map: new Map<string, string>() }));
vi.mock('../../src/hooks/usePlayerNoteMarkers', () => ({
  usePlayerNoteMarkers: (viewerId: string | null | undefined) =>
    viewerId ? notes.map : new Map<string, string>(),
}));
vi.mock('../../src/services/cashGameLobby', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/cashGameLobby')>()),
  fetchCashGameLobby: mocks.gameLobby,
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ is: mocks.seats, maybeSingle: mocks.tick }) }) }),
  },
}));
vi.mock('../../src/services/AvatarService', () => ({
  avatarService: { getUserAvatars: vi.fn(async () => new Map()) },
}));
vi.mock('../../src/services/WaitlistService', () => ({
  waitlistService: { getTableWaitlist: mocks.waitlist },
}));
vi.mock('../../src/services/TableService', () => ({
  tableService: { getAveragePot: mocks.averagePot },
}));
vi.mock('../../src/services/TournamentService', () => ({
  tournamentService: { getTournament: vi.fn(async () => null) },
}));
import GameLobbyPanel from '../../src/components/lobby/GameLobbyPanel';
import { cashEntry } from '../../src/components/lobby/lobbyEntries';

/**
 * THE GAME CARD KEEPS ITS VIEW ACTION (Post-Deploy E2E 47247083652,
 * 2026-12-04). The production spec's View Game press failed on "element was
 * detached from the DOM". The open card is re-rendered on every lobby tick:
 * a fresh entry object, the busy flag while a table prepares, the seated and
 * waitlist sets. None of those may remount the card, or a player's tap lands
 * on a button that is no longer there. The same DOM node must survive them.
 */

const live = (players: number) =>
  cashEntry({
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Detach Test',
    game_variant: 'nlh',
    small_blind: 1,
    big_blind: 2,
    min_buy_in: 40,
    max_buy_in: 200,
    current_players: players,
    max_players: 6,
    status: 'active',
  });
const callbacks = {
  onClose: vi.fn(),
  onJoinTable: vi.fn(),
  onWaitlistToggle: vi.fn(),
  onRegister: vi.fn(),
  onUnregister: vi.fn(),
  onSpinJoin: vi.fn(),
  onViewCashTable: vi.fn(),
};
function drawer(entry = live(3), busy = false, waitlisted = false, seated = false) {
  return (
    <MemoryRouter>
      <GameLobbyPanel
        entry={entry}
        clubId="club"
        currentUserId="hero"
        waitlisted={waitlisted}
        busy={busy}
        seated={seated}
        registered={false}
        {...callbacks}
      />
    </MemoryRouter>
  );
}
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

describe('the open cash game card', () => {
  it('keeps the same View action across live refreshes, busy and seat changes', async () => {
    mocks.waitlist.mockResolvedValue([]);
    const view = render(drawer());
    await settle();
    const action = screen.getByRole('button', { name: /^View (?:Table|Game)$/ });
    const card = action.closest('.arena-game-card');
    for (const next of [
      drawer(live(3)),
      drawer(live(4), true),
      drawer(live(4), false, true),
      drawer(live(5), false, false, true),
      drawer(live(5)),
    ]) {
      view.rerender(next);
      await settle();
    }
    const after = screen.getByRole('button', { name: /^View (?:Table|Game)$/ });
    expect(after).toBe(action);
    expect(action.isConnected).toBe(true);
    expect(after.closest('.arena-game-card')).toBe(card);
    fireEvent.click(after);
    expect(callbacks.onViewCashTable).toHaveBeenCalledWith(live(5).id);
  });
});
