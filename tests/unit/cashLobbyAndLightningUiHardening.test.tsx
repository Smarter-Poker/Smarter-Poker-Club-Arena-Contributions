import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../../src/components/common/Toast';
import LobbyTable from '../../src/components/lobby/LobbyTable';
import {
  lobbyPlayerStateOf,
  type LobbyRowContext,
} from '../../src/components/lobby/lobbyCardContext';
import {
  cashEntry,
  type LobbyEntry,
  type LobbyTableRow,
} from '../../src/components/lobby/lobbyEntries';
import { NlhPremiumCard } from '../../src/components/lobby/game-cards/NlhPremiumCard';
import { MustMoveLobbyModal } from '../../src/components/table/MustMoveLobbyModal';
import { DrainProgress } from '../../src/pages/club/lightning/LightningOperatorControls';
import { useOperatorClock } from '../../src/lightning/useLightningOperator';

vi.mock('../../src/components/table/useCashGameLobby', () => ({
  useCashGameLobby: vi.fn(),
}));

import { useCashGameLobby } from '../../src/components/table/useCashGameLobby';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function makeZeroTableCashEntry(overrides: Partial<LobbyTableRow> = {}): LobbyEntry {
  return cashEntry({
    id: '11111111-1111-4111-8111-111111111111',
    club_id: '22222222-2222-4222-8222-222222222222',
    name: 'NLH 1/2 Cash',
    game_variant: 'nlh',
    status: 'waiting',
    small_blind: 1,
    big_blind: 2,
    min_buy_in: 40,
    max_buy_in: 200,
    current_players: 0,
    max_players: 6,
    cluster_id: '11111111-1111-4111-8111-111111111111',
    cluster_must_move: true,
    cluster_mode: 'must_move',
    cluster_tables: 0,
    cluster_players: 0,
    ...overrides,
  });
}

function makeLobbyCtx(overrides: Partial<LobbyRowContext> = {}): LobbyRowContext {
  return {
    seatedIds: new Set<string>(),
    waitlistedIds: new Set<string>(),
    registeredIds: new Set<string>(),
    favoriteIds: new Set<string>(),
    currentUserId: 'viewer-1',
    onJoinTable: vi.fn(),
    onViewTable: vi.fn(),
    onWaitlistToggle: vi.fn(),
    ...overrides,
  };
}

describe('Cash Lobby cluster seat state, busy controls, and zero-table modals', () => {
  it('treats a seat on any feeder or secondary table (cluster_id in seatedIds) as seated on the collapsed game row', () => {
    const entry: LobbyEntry = {
      ...makeZeroTableCashEntry({ cluster_tables: 2, cluster_players: 9 }),
      id: 'main-1-table-id',
    };
    const ctx = makeLobbyCtx({
      seatedIds: new Set(['feeder-table-99', '11111111-1111-4111-8111-111111111111']),
    });
    expect(lobbyPlayerStateOf(entry, ctx)).toBe('seated');
  });

  it('disables desktop LobbyTable actions while actionBusy is true and blocks Join Lightning when joinsClosed is true', () => {
    const onJoin = vi.fn();
    const onView = vi.fn();
    const lightningEntry = makeZeroTableCashEntry({
      cluster_mode: 'lightning',
      cluster_tables: 1,
      cluster_players: 6,
    });
    const closedJoinsEntry: LobbyEntry = {
      ...lightningEntry,
      game: lightningEntry.game
        ? {
            ...lightningEntry.game,
            lightning: {
              mode: 'lightning',
              joinsClosed: true,
              poolActive: 6,
              tablesDealing: 1,
              onThreshold: 5,
              offThreshold: 4,
            } as any,
          }
        : undefined,
    };

    const { unmount } = render(
      <MemoryRouter>
        <LobbyTable
          entries={[closedJoinsEntry]}
          category="CASH"
          selectedId={null}
          onSelect={vi.fn()}
          onActivate={vi.fn()}
          loading={false}
          ctx={makeLobbyCtx({ onJoinTable: onJoin, onViewTable: onView })}
        />
      </MemoryRouter>
    );
    const joinBtn = screen.getByRole('button', { name: /Join NLH 1\/2 Cash/i });
    expect(joinBtn).toBeDisabled();
    fireEvent.click(joinBtn);
    expect(onJoin).not.toHaveBeenCalled();
    unmount();

    render(
      <MemoryRouter>
        <LobbyTable
          entries={[makeZeroTableCashEntry()]}
          category="CASH"
          selectedId={null}
          onSelect={vi.fn()}
          onActivate={vi.fn()}
          loading={false}
          ctx={makeLobbyCtx({ actionBusy: true, onJoinTable: onJoin, onViewTable: onView })}
        />
      </MemoryRouter>
    );
    const busyJoin = screen.getByRole('button', { name: /Join NLH 1\/2 Cash/i });
    const busyView = screen.getByRole('button', { name: /View Game NLH 1\/2 Cash/i });
    expect(busyJoin).toBeDisabled();
    expect(busyJoin.getAttribute('aria-busy')).toBe('true');
    expect(busyView).toBeDisabled();
  });

  it('shows Working on NlhPremiumCard primary button while busy', () => {
    render(
      <NlhPremiumCard
        data={
          {
            variant: 'nlh',
            title: 'NLH 1/2',
            stakes: '1/2',
            buyIn: '40 - 200',
            players: '0',
            tableCount: '0',
            tableWord: 'Tables Open',
            status: 'waiting',
          } as any
        }
        actions={{
          primaryLabel: 'Join Game',
          primaryTone: 'green',
          busy: true,
          onPrimary: vi.fn(),
        }}
      />
    );
    expect(screen.getByText('Working')).toBeTruthy();
  });

  it('renders honest zero-table / zero-player copy in MustMoveLobbyModal and hides Join Game when game is closed', () => {
    vi.mocked(useCashGameLobby).mockReturnValue({
      lobby: {
        ok: true,
        game: {
          id: 'g-1',
          name: 'NLH 1/2',
          variant: 'nlh',
          sb: 1,
          bb: 2,
          ante: 0,
          min_bb: 20,
          max_bb: 100,
          handedness: 6,
          must_move: true,
          enabled: true,
          cluster_mode: 'must_move',
        },
        front_table_id: null,
        tables: [],
        must_move_list: [],
        waitlist: { waiting: 0, players: [] },
        me: null,
      } as any,
      error: null,
      busy: false,
      load: vi.fn(),
      beginAction: vi.fn(),
    } as any);

    const { rerender } = render(
      <ToastProvider>
        <MustMoveLobbyModal isOpen gameId="g-1" onClose={vi.fn()} />
      </ToastProvider>
    );
    expect(screen.getByText('No Tables Open Right Now. Join Game Opens One.')).toBeTruthy();
    expect(screen.getByText('No Players Seated Yet.')).toBeTruthy();
    expect(screen.queryByText('Everyone Is In The Main Game.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Join Game' })).toBeTruthy();

    vi.mocked(useCashGameLobby).mockReturnValue({
      lobby: {
        ok: true,
        game: {
          id: 'g-1',
          name: 'NLH 1/2',
          variant: 'nlh',
          sb: 1,
          bb: 2,
          ante: 0,
          min_bb: 20,
          max_bb: 100,
          handedness: 6,
          must_move: true,
          enabled: false,
          cluster_mode: 'must_move',
        },
        front_table_id: null,
        tables: [],
        must_move_list: [],
        waitlist: { waiting: 0, players: [] },
        me: null,
      } as any,
      error: null,
      busy: false,
      load: vi.fn(),
      beginAction: vi.fn(),
    } as any);

    rerender(
      <ToastProvider>
        <MustMoveLobbyModal isOpen gameId="g-1" onClose={vi.fn()} />
      </ToastProvider>
    );
    expect(screen.getByText('This Game Is Currently Closed.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Join Game' })).toBeNull();
  });
});

describe('Lightning operator display clock and live DrainProgress countdown', () => {
  it('advances wall-clock time while visible and pauses while hidden without extra network calls', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T06:00:00.000Z'));

    const { result } = renderHook(() => useOperatorClock(5_000, true));
    const start = result.current;

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(result.current - start).toBe(15_000);

    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(30_000);
    });
    const whileHidden = result.current;
    expect(whileHidden - start).toBe(15_000);

    vis.mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current - start).toBe(45_000);
    vis.mockRestore();
  });

  it('renders live countdown text in DrainProgress from the passed operator clock', () => {
    const base = Date.parse('2026-12-06T06:00:00.000Z');
    render(
      <DrainProgress
        now={base}
        drain={{
          phase: 'finishing_hands',
          requestedAt: '2026-12-06T05:59:30.000Z',
          requestedBy: 'operator-uuid-1234',
          reason: 'Scheduled drain',
          fromMode: 'lightning',
          deadlineAt: '2026-12-06T06:01:40.000Z',
          overdue: false,
          instancesRemaining: 2,
          handsRemaining: 1,
          sessionsRemaining: 6,
        }}
      />
    );
    expect(screen.getByText(/1m 40s Left/)).toBeTruthy();
    expect(screen.getByText(/30s Ago/)).toBeTruthy();
  });
});
