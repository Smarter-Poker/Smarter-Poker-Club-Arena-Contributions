/**
 * THE MUST MOVE LOBBY (Dan 2026-09-05) - the client half.
 *
 *   - the box in the corner reads players, tables and the hero's place, and
 *     the SEAT CHANGE button is there exactly when the database says so;
 *   - the lobby lists every table with every chair and stack, the must-move
 *     list in join order, and offers REQUEST only on tables a seat change may
 *     go to (never Main 1, never the hero's own table);
 *   - the doors are called with the game id and the table (or null for any),
 *     and the refusals are read back in the player's words;
 *   - the tab follows the chair: an embedded TablePage reports the move and
 *     MultiTablePage re-points the tab instead of navigating.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { blankNonCode, sliceEnclosingBlock } from './helpers/sourceWindow';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock('../src/lib/supabase', () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock('../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));

import { MustMoveLobbyModal } from '../src/components/table/MustMoveLobbyModal';
import { CashClusterHUD } from '../src/components/table/CashClusterHUD';
import {
  lobbyTableChips,
  lobbyTableLabel,
  seatChangeRefusalText,
  seatChangeOutcomeText,
  joinGameRefusalText,
  type CashGameLobby,
} from '../src/services/cashGameLobby';

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

const GAME = 'g-1';
const MAIN1 = 't-main1';
const MAIN2 = 't-main2';
const FEEDER = 't-feeder';
const HERO = 'u-hero';

function lobby(overrides: Partial<CashGameLobby['me']> = {}): CashGameLobby {
  return {
    game: {
      id: GAME,
      name: 'NLH 0.10/0.25 Action',
      template_name: 'action',
      variant: 'nlh',
      sb: 0.1,
      bb: 0.25,
      handedness: 6,
      state: 'live',
      must_move: true,
      enabled: true,
      last_tick_at: null,
    },
    tables: [
      {
        id: MAIN1,
        name: 'NLH Main',
        role: 'main',
        main_index: 1,
        lifecycle: 'live',
        status: 'running',
        max_players: 6,
        seated: 6,
        open_seats: 0,
        seat_change_queue: 0,
        seats: [1, 2, 3, 4, 5, 6].map((n) => ({
          seat_number: n,
          user_id: `m1-${n}`,
          alias: `Main One ${n}`,
          stack: 20 + n,
          is_sitting_out: false,
          joined_game_at: null,
        })),
      },
      {
        id: MAIN2,
        name: 'NLH Main 2',
        role: 'main',
        main_index: 2,
        lifecycle: 'live',
        status: 'running',
        max_players: 6,
        seated: 2,
        open_seats: 4,
        seat_change_queue: 1,
        seats: [
          {
            seat_number: 1,
            user_id: 'p-a',
            alias: 'Alpha',
            stack: 30,
            is_sitting_out: false,
            joined_game_at: null,
          },
          {
            seat_number: 4,
            user_id: 'p-b',
            alias: 'Bravo',
            stack: 12.5,
            is_sitting_out: false,
            joined_game_at: null,
          },
        ],
      },
      {
        id: FEEDER,
        name: 'NLH Feeder',
        role: 'feeder',
        main_index: null,
        lifecycle: 'live',
        status: 'running',
        max_players: 6,
        seated: 2,
        open_seats: 4,
        seat_change_queue: 0,
        seats: [
          {
            seat_number: 2,
            user_id: HERO,
            alias: 'You',
            stack: 25,
            is_sitting_out: false,
            joined_game_at: null,
          },
          {
            seat_number: 5,
            user_id: 'p-c',
            alias: 'Charlie',
            stack: 40,
            is_sitting_out: false,
            joined_game_at: null,
          },
        ],
      },
    ],
    must_move_list: [
      {
        position: 1,
        user_id: 'p-a',
        alias: 'Alpha',
        table_id: MAIN2,
        table_name: 'NLH Main 2',
        role: 'main',
        main_index: 2,
        joined_at: '',
      },
      {
        position: 2,
        user_id: HERO,
        alias: 'You',
        table_id: FEEDER,
        table_name: 'NLH Feeder',
        role: 'feeder',
        main_index: null,
        joined_at: '',
      },
      {
        position: 3,
        user_id: 'p-c',
        alias: 'Charlie',
        table_id: FEEDER,
        table_name: 'NLH Feeder',
        role: 'feeder',
        main_index: null,
        joined_at: '',
      },
    ],
    waitlist: { waiting: 1 },
    seat_changes_requested: 1,
    me: {
      user_id: HERO,
      seated: true,
      table_id: FEEDER,
      seat_number: 2,
      stack: 25,
      role: 'feeder',
      main_index: null,
      lifecycle: 'live',
      on_main_one: false,
      joined_game_at: null,
      must_move_position: 2,
      seat_change: { available: true, used_at: null, request: null },
      pending_move: null,
      ...overrides,
    },
    as_of: '',
  };
}

beforeEach(() => {
  mocks.rpc.mockReset();
  for (const k of Object.keys(mocks.toast) as (keyof typeof mocks.toast)[])
    mocks.toast[k].mockReset();
});

describe('the words', () => {
  it('names tables Main 1 / Main 2 / Feeder', () => {
    /* id is carried since 20260921044045: a Cluster's front table can be a
       feeder, so the label needs to know which row it is looking at. These
       three calls name no front table, which is the fallback every caller
       that predates the front table takes. */
    expect(lobbyTableLabel({ id: 't1', role: 'main', main_index: 1, name: 'x' })).toBe('Main 1');
    expect(lobbyTableLabel({ id: 't3', role: 'main', main_index: 3, name: 'x' })).toBe('Main 3');
    expect(lobbyTableLabel({ id: 'tf', role: 'feeder', main_index: null, name: 'x' })).toBe(
      'Feeder'
    );
  });

  it('reads a refusal back in the player words, and never an em dash', () => {
    expect(seatChangeRefusalText({ message: 'SEAT_CHANGE_USED: you have used ...' })).toBe(
      'You Have Used Your Seat Change For This Game.'
    );
    expect(seatChangeRefusalText({ message: 'SEAT_CHANGE_NEVER_TO_MAIN: x' })).toBe(
      'The Main Game Fills In Must Move Order Only.'
    );
    expect(seatChangeRefusalText(new Error('something else'))).toBe(
      'Seat Change Not Available Right Now.'
    );
    const src = readFileSync(resolve(__dirname, '../src/services/cashGameLobby.ts'), 'utf8');
    expect(src).not.toMatch(/—/);
  });

  /**
   * THE GAME DOOR RAISES `GAME_BARRED:<seconds>` for a player booted for low
   * VPIP (fn_cash_game_join), and until 2026-09-05 joinGameRefusalText had no
   * entry for it: Take A Chair on the corner box refused without saying why
   * or for how long, while the buy-in modal three taps away said both. It
   * delegates to cashBuyInRefusalText rather than keeping a second copy of
   * the sentence, so the two doors cannot end up describing one bar
   * differently.
   */
  it('the join door names the VPIP bar and how long it lasts', () => {
    expect(joinGameRefusalText({ message: 'GAME_BARRED:240' })).toBe(
      'You Were Removed For Low VPIP. You May Rejoin This Game In 4 Minutes'
    );
    expect(joinGameRefusalText({ message: 'GAME_BARRED:30' })).toBe(
      'You Were Removed For Low VPIP. You May Rejoin This Game In 1 Minute'
    );
    expect(joinGameRefusalText({ message: 'GAME_CLOSED: x' })).toBe(
      'This Game Is Not Taking Players.'
    );
    // Nothing else is delegated: a buy-in sentence must not answer a join.
    expect(joinGameRefusalText({ message: 'BUYIN_ABOVE_MAX: maximum (400)' })).toBe(
      'The Game Could Not Seat You Right Now.'
    );
  });

  it('says moved / swapping / listed with the number', () => {
    const base = {
      ok: true,
      request_id: 'r',
      to_table_id: MAIN2,
      to_table_name: null,
      to_role: 'main',
      to_main_index: 2,
      position: null,
      used_at: null,
    };
    expect(seatChangeOutcomeText({ ...base, action: 'moving' }, 'Main 2')).toBe(
      'Seat Change Granted. Moving To Main 2 After This Hand.'
    );
    expect(seatChangeOutcomeText({ ...base, action: 'swapping' }, 'Main 2')).toBe(
      'Seat Change Granted. Swapping To Main 2 After This Hand.'
    );
    expect(seatChangeOutcomeText({ ...base, action: 'listed', position: 1 }, 'Main 2')).toBe(
      'Added To The List. You Are Number 1 For Main 2.'
    );
  });
});

describe('the box in the corner', () => {
  /**
   * THE BAR LEFT THE FELT (Dan 2026-09-05): "THE LOBBY RECTANGLE, NEEDS TO
   * MOVE TO ... WHERE THE '4 SQUARE' BOX IS IN THE ACTION PILL AREA. AND SAY
   * 'LOBBY' ON IT. (4 SQUARE BUTTON SHOULD BE TO THE LEFT OF IT)."
   *
   * These used to assert the MUST MOVE / PLAYERS / TABLES bar in the corner.
   * The pins move with the mechanism rather than being weakened: the corner
   * now carries ONLY actions, and the LOBBY button is pinned where it went -
   * in MultiTablePage's action pill row, right of the 4-square button.
   */
  it('carries only the actions now, and no readout bar over the seats', async () => {
    mocks.rpc.mockResolvedValue({ data: lobby(), error: null });
    const onOpen = vi.fn();
    const onChange = vi.fn();
    const { container } = render(
      <CashClusterHUD gameId={GAME} onOpenLobby={onOpen} onSeatChange={onChange} />
    );
    await waitFor(() => expect(screen.getByText('Seat Change')).toBeTruthy());
    expect(container.querySelector('.cash-cluster-hud-bar')).toBeNull();
    expect(screen.queryByText('Players')).toBeNull();
    expect(screen.queryByText('Tables')).toBeNull();
    fireEvent.click(screen.getByText('Seat Change'));
    expect(onChange).toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith('fn_cash_game_lobby', { p_game_id: GAME });
  });

  it('withholds all seat-change buttons on a Lightning feeder while retaining its lobby and move information', async () => {
    mocks.rpc.mockResolvedValue({ data: lobby(), error: null });
    render(
      <>
        <CashClusterHUD
          gameId={GAME}
          seatChangeEnabled={false}
          onOpenLobby={vi.fn()}
          onSeatChange={vi.fn()}
        />
        <MustMoveLobbyModal
          isOpen
          gameId={GAME}
          currentTableId={FEEDER}
          seatChangeEnabled={false}
          onClose={vi.fn()}
        />
      </>
    );
    await waitFor(() =>
      expect(screen.getByText('You Are Number 2 On The Must Move List.')).toBeTruthy()
    );
    expect(screen.queryByText('Seat Change')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Request/ })).toBeNull();
  });

  it('puts LOBBY in the action pill row, hamburger-sized, on cluster tables only', () => {
    const page = read('src/pages/MultiTablePage.tsx');
    /* The button exists and asks THIS table for its lobby over the bus - the
       strip cannot reach the felt's own state. */
    expect(page).toMatch(/className="mtp-lobby-btn"/);
    /* Dan 2026-11-01: the SAME plate serves tournaments, so the emit branches
       by the active tab's kind - must-move lobby for a cluster table, the
       tournament lobby for a tournament tab. */
    expect(page).toMatch(
      /masterBus\.emit\('OPEN_TOURNAMENT_LOBBY', \{ tableId: activeTableId \}\)/
    );
    expect(page).toMatch(/masterBus\.emit\('OPEN_MUST_MOVE_LOBBY', \{ tableId: activeTableId \}\)/);
    /* A cluster table or a tournament tab has a lobby to open - and never in
       TILE view (2026-09-06): the lobby is a child of the `.table-page` root,
       which tile view scales to 0.5 and makes `pointer-events: none`, so a
       button in this un-scaled strip opened a half-size modal inside one tile
       that could not be scrolled, clicked or closed. */
    expect(page).toMatch(
      /\{\(activeClusterId \|\| activeIsTournament\) && !isTileView && \(\s*<button/
    );

    /* ── IT IS DAN'S ARTWORK NOW, NOT THE WORD (2026-09-07, item 2) ────────
       "I'VE ALSO DESIGNED THE LOBBY BUTTON, REPLACE THE GENERIC ONE WITH THE
       EXACT ONE I'VE ATTACHED." The plate, the bevel and the word LOBBY are
       all inside the image, so the button draws no chrome of its own - a CSS
       border here would be a second frame around a picture of a frame. */
    expect(page).toMatch(/className="mtp-lobby-btn__img"/);
    expect(page).toMatch(/lobby-button\.webp/);

    const css = read('src/pages/MultiTablePage.css');
    /* ── SAME SIZE AND SHAPE AS THE HAMBURGER (2026-09-07, item 2) ─────────
       "THE LOBBY BUTTON NEEDS TO BE THE SAME SIZE AND SHAPE AS THE HAMBURGER
       MENU ON THE LEFT, ITS IMPARATIVE THAT THERE IS ENOUGH ROOM TO HAVE 4
       ACTION TABS OPEN IN BETWEEN THE HAMBURGER MENU AND THE LOBBY BUTTON."

       Square, and the same square at every width: TableMenu.css paints the
       trigger 40px and TableTabBar.css enlarges it to 44px at <=480px, so this
       does both or "the same size" is only true on a desktop nobody plays on. */
    expect(css).toMatch(/--mtp-lobby-w: var\(--sp-tabbar-control\);/);
    expect(css).toMatch(/\.mtp-lobby-btn \{[\s\S]*?width: var\(--mtp-lobby-w\)/);
    expect(css).toMatch(/\.mtp-lobby-btn \{[\s\S]*?height: var\(--mtp-lobby-w\)/);

    /* ── THE 4-SQUARE BUTTON IS GONE FROM THE HEADER (item 1) ──────────────
       "THE 4 SQUARE OPTION NEEDS TO LIVE INSIDE THE HAMBURGER MENU, NOT ON
       THE SCREEN IN THE ACTION HEADER, CHANGE THAT GLOBALLY." Its rules and
       its shift went with it; the pair this test used to describe is now one
       button, and the freed 46px is what makes four pills fit. */
    expect(css).not.toMatch(/^\.tile-toggle-btn/m);
    expect(page).not.toMatch(/className=\{`tile-toggle-btn/);
    /* And the felt does not draw it any more. */
    expect(read('src/components/table/CashClusterHUD.tsx')).not.toMatch(
      /className="cash-cluster-hud-bar"/
    );
  });

  it('the tile toggle survives as a hamburger item, wired to the same state', () => {
    const page = read('src/pages/MultiTablePage.tsx');
    const bar = read('src/components/table/TableTabBar.tsx');
    // Same single effect it always had, handed to the menu instead of drawn.
    expect(page).toMatch(/onToggleTileView=\{\(\) => \{/);
    expect(page).toMatch(/canToggleTileView=\{tables\.length > 1\}/);
    expect(bar).toMatch(/id: 'tile-view'/);
    expect(bar).toMatch(/icon: <TileViewIcon \/>/);
    // Outside the lobby-tab gate: tile view is about how many tables you are
    // looking at, not about a seat, so it must not vanish on a lobby tab.
    expect(bar.indexOf('const viewSection')).toBeLessThan(bar.indexOf('const tableSections'));
    expect(bar).toMatch(/\[\.\.\.viewSection, \.\.\.tableSections\]/);
  });

  it('opens this table lobby and no other when the strip asks for it', () => {
    const page = read('src/pages/TablePage.tsx');
    expect(page).toMatch(
      /useMasterBusSubscription\('OPEN_MUST_MOVE_LOBBY', \(event\) => \{\s*if \(event\.tableId !== tableId\) return;/
    );
  });

  it('opens the Lightning game by cluster ID even when the room has no table cluster', async () => {
    const tabs = read('src/pages/MultiTablePage.tsx');
    const table = read('src/pages/TablePage.tsx');
    expect(tabs).toContain('const activeLightningRoom = useLightningPoolSession(activeTableId);');
    expect(tabs).toContain('const activeClusterId = activeLightningRoom?.clusterId ??');
    expect(table).toContain(
      'if (!lightningRoomClusterId && !tableStateRef.current?.clusterId) return;'
    );
    expect(table).toContain('gameId={lightningRoomClusterId ?? tableState.clusterId}');

    const clusterId = 'lightning-cluster';
    const snapshot = lobby({ seated: false });
    snapshot.game = { ...snapshot.game, id: clusterId, name: 'Lightning PLO5 1/2' };
    mocks.rpc.mockResolvedValue({ data: snapshot, error: null });
    render(
      <MustMoveLobbyModal
        isOpen
        lightning
        gameId={clusterId}
        currentTableId="lightning-pool-session"
        onClose={vi.fn()}
      />
    );

    expect(screen.getByRole('dialog', { name: 'Game Lobby' })).toBeTruthy();
    expect(await screen.findByText('Lightning PLO5 1/2')).toBeTruthy();
    expect(mocks.rpc).toHaveBeenCalledWith('fn_cash_game_lobby', { p_game_id: clusterId });
    expect(screen.queryByRole('button', { name: 'Join Game' })).toBeNull();
  });

  it('shows no button on Main 1, and the list place instead once listed', async () => {
    mocks.rpc.mockResolvedValue({
      data: lobby({
        table_id: MAIN1,
        role: 'main',
        main_index: 1,
        on_main_one: true,
        must_move_position: null,
        seat_change: { available: false, used_at: null, request: null },
      }),
      error: null,
    });
    const { unmount } = render(
      <CashClusterHUD gameId={GAME} onOpenLobby={vi.fn()} onSeatChange={vi.fn()} />
    );
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalled());
    expect(screen.queryByText('Seat Change')).toBeNull();
    expect(screen.queryByText(/#\d/)).toBeNull();
    unmount();

    mocks.rpc.mockResolvedValue({
      data: lobby({
        seat_change: {
          available: false,
          used_at: '2026-09-05T00:00:00Z',
          request: { id: 'r', to_table_id: MAIN2, created_at: '', position: 1 },
        },
      }),
      error: null,
    });
    render(<CashClusterHUD gameId={GAME} onOpenLobby={vi.fn()} onSeatChange={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('#1 On The List')).toBeTruthy());
  });
});

describe('the lobby', () => {
  it('lists every table with every chair and stack, the list in join order, and REQUEST on the right tables only', async () => {
    mocks.rpc.mockResolvedValue({ data: lobby(), error: null });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={FEEDER} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('NLH 0.10/0.25 Action')).toBeTruthy());
    expect(screen.getByText('Lightning Games')).toBeTruthy();
    expect(screen.getByText('Main 1')).toBeTruthy();
    expect(screen.getAllByText('Main 2').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Feeder').length).toBeGreaterThan(0);
    // every chair: an open one reads Open, a taken one its name and stack
    expect(screen.getByText('Bravo')).toBeTruthy();
    expect(screen.getByText('12.50')).toBeTruthy();
    expect(screen.getAllByText('Open').length).toBe(8);
    // the queue on Main 2
    expect(screen.getByText('1 Waiting To Change Here')).toBeTruthy();
    // the hero's place
    expect(screen.getByText('You Are Number 2 On The Must Move List.')).toBeTruthy();
    // REQUEST: a Feeder player cannot seat-change upward into Main 1 or Main 2
    expect(screen.queryByRole('button', { name: 'Request' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Request Any Table' })).toBeDisabled();
    expect(screen.getByText('No Other Table To Change To Yet.')).toBeTruthy();
  });

  it('blocks Request on upward Mains and opening tables, while allowing downward/lateral live tables', async () => {
    const MAIN3 = 't-main3';
    const FEEDER2 = 't-feeder2';
    const OPENING_FEEDER = 't-feeder-opening';
    const base = lobby();
    const tables = [
      ...base.tables,
      {
        id: MAIN3,
        name: 'NLH Main 3',
        role: 'main',
        main_index: 3,
        lifecycle: 'live',
        status: 'running',
        max_players: 6,
        seated: 6,
        open_seats: 0,
        seat_change_queue: 0,
        seats: [],
      },
      {
        id: OPENING_FEEDER,
        name: 'NLH Opening Feeder',
        role: 'feeder',
        main_index: null,
        lifecycle: 'opening',
        status: 'waiting',
        max_players: 6,
        seated: 1,
        open_seats: 5,
        seat_change_queue: 0,
        seats: [],
      },
    ];

    // 1. Feeder player: cannot request Main 1, Main 2, Main 3, or opening feeder.
    mocks.rpc.mockResolvedValue({
      data: { ...base, tables },
      error: null,
    });
    const first = render(
      <MustMoveLobbyModal isOpen gameId={GAME} currentTableId={FEEDER} onClose={vi.fn()} />
    );
    await waitFor(() => expect(screen.getByText('NLH 0.10/0.25 Action')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Request' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Request Any Table' })).toBeDisabled();
    first.unmount();

    // 2. Main 3 player: cannot request Main 1, Main 2, or opening feeder; CAN request live Feeder.
    mocks.rpc.mockResolvedValue({
      data: {
        ...lobby({ table_id: MAIN3, role: 'main', main_index: 3 }),
        tables,
      },
      error: null,
    });
    const second = render(
      <MustMoveLobbyModal isOpen gameId={GAME} currentTableId={MAIN3} onClose={vi.fn()} />
    );
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Request' })).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Request Any Table' })).toBeEnabled();
    const secondReqHead = screen
      .getByRole('button', { name: 'Request' })
      .closest('.mml-table-head');
    expect(secondReqHead?.querySelector('.mml-table-name')?.textContent).toBe('Feeder');
    expect(secondReqHead?.querySelector('.mml-table-state')?.textContent).toBe('Running');
    second.unmount();

    // 3. Main 2 player: CAN request live Main 3 and live Feeder, never Main 1, Main 2, or opening.
    mocks.rpc.mockResolvedValue({
      data: {
        ...lobby({ table_id: MAIN2, role: 'main', main_index: 2 }),
        tables,
      },
      error: null,
    });
    const third = render(
      <MustMoveLobbyModal isOpen gameId={GAME} currentTableId={MAIN2} onClose={vi.fn()} />
    );
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Request' })).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Request Any Table' })).toBeEnabled();
    const thirdTargets = screen
      .getAllByRole('button', { name: 'Request' })
      .map((btn) => btn.closest('.mml-table-head')?.querySelector('.mml-table-name')?.textContent);
    expect(thirdTargets).toEqual(['Feeder', 'Main 3']);
    third.unmount();

    // 4. Feeder player with a second live Feeder: lateral Feeder -> Feeder IS allowed.
    mocks.rpc.mockResolvedValue({
      data: {
        ...base,
        tables: [
          ...tables,
          {
            id: FEEDER2,
            name: 'NLH Feeder 2',
            role: 'feeder',
            main_index: null,
            lifecycle: 'live',
            status: 'running',
            max_players: 6,
            seated: 3,
            open_seats: 3,
            seat_change_queue: 0,
            seats: [],
          },
        ],
      },
      error: null,
    });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={FEEDER} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Request' })).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Request Any Table' })).toBeEnabled();
  });

  it('every table header reads its average stack and total chips after the seat count (Dan 2026-10-15)', async () => {
    mocks.rpc.mockResolvedValue({ data: lobby(), error: null });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={FEEDER} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Main 1')).toBeTruthy());
    const heads = Array.from(document.querySelectorAll('.mml-table-head'));
    expect(heads.length).toBe(3);
    const readStat = (head: Element, stat: string) =>
      head.querySelector(`[data-stat="${stat}"] .mml-table-stat-value`)?.textContent;
    // Main 1: 21+22+23+24+25+26 = 141 over 6
    // An average stack is whole chips, truncated (Dan 2026-11-14).
    expect(readStat(heads[0], 'average-stack')).toBe('23');
    expect(readStat(heads[0], 'total-chips')).toBe('141.00');
    // Main 2: 30 + 12.5 over 2 (open chairs never count)
    expect(readStat(heads[1], 'average-stack')).toBe('21');
    expect(readStat(heads[1], 'total-chips')).toBe('42.50');
    // Feeder: 25 + 40 over 2
    expect(readStat(heads[2], 'average-stack')).toBe('32');
    expect(readStat(heads[2], 'total-chips')).toBe('65.00');
    // and they sit after the seat count, in that order
    const order = Array.from(heads[0].children).map((c) => c.className);
    expect(order.indexOf('mml-table-count')).toBeLessThan(order.indexOf('mml-table-stat'));
    expect(heads[0].textContent).toContain('Avg Stack');
    expect(heads[0].textContent).toContain('Total Chips');
  });

  it('lobbyTableChips sums in cents and reads an empty table as zero', () => {
    const seat = (n: number, stack: number | string | null, user: string | null) => ({
      seat_number: n,
      user_id: user,
      alias: null,
      stack,
      is_sitting_out: false,
      joined_game_at: null,
    });
    expect(lobbyTableChips({ seats: [] })).toEqual({ total: 0, average: 0, players: 0 });
    expect(
      lobbyTableChips({ seats: [seat(1, 0.1, 'a'), seat(2, '0.2', 'b'), seat(3, 99, null)] })
    ).toEqual({ total: 0.3, average: 0, players: 2 });
  });

  it('asks the door with the table, or null for any, and repeats the answer', async () => {
    mocks.rpc.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'fn_cash_game_lobby')
        return {
          data: lobby({ table_id: MAIN2, role: 'main', main_index: 2, must_move_position: 1 }),
          error: null,
        };
      if (fn === 'fn_cash_seat_change_request') {
        return {
          data: {
            ok: true,
            action: args.p_to_table_id ? 'moving' : 'listed',
            request_id: 'r',
            to_table_id: args.p_to_table_id ?? null,
            to_table_name: null,
            to_role: 'feeder',
            to_main_index: null,
            position: args.p_to_table_id ? null : 1,
            used_at: null,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={MAIN2} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Request' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Request' }));
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith('fn_cash_seat_change_request', {
        p_game_id: GAME,
        p_to_table_id: FEEDER,
      })
    );
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith(
        'Seat Change Granted. Moving To Feeder After This Hand.'
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Request Any Table' }));
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith('fn_cash_seat_change_request', {
        p_game_id: GAME,
        p_to_table_id: null,
      })
    );
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith(
        'Added To The List. You Are Number 1 For Any Table.'
      )
    );
  });

  it('a refusal is shown in the player words and nothing else changes', async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === 'fn_cash_game_lobby')
        return {
          data: lobby({ table_id: MAIN2, role: 'main', main_index: 2, must_move_position: 1 }),
          error: null,
        };
      return { data: null, error: { message: 'SEAT_CHANGE_USED: you have used your seat change' } };
    });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={MAIN2} onClose={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Request Any Table' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Request Any Table' }));
    await waitFor(() =>
      expect(mocks.toast.warning).toHaveBeenCalledWith(
        'You Have Used Your Seat Change For This Game.'
      )
    );
  });

  it('a listed request shows the number and can be cancelled; a pending move is stated', async () => {
    mocks.rpc.mockImplementation(async (fn: string) => {
      if (fn === 'fn_cash_game_lobby')
        return {
          data: lobby({
            seat_change: {
              available: false,
              used_at: '2026-09-05T00:00:00Z',
              request: { id: 'r', to_table_id: MAIN2, created_at: '', position: 1 },
            },
          }),
          error: null,
        };
      if (fn === 'fn_cash_seat_change_cancel')
        return { data: { ok: true, cancelled: 1 }, error: null };
      return { data: null, error: null };
    });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={FEEDER} onClose={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByText(/You Are Number 1 On The List For Main 2\./)).toBeTruthy()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Request' }));
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith('fn_cash_seat_change_cancel', { p_game_id: GAME })
    );
    expect(mocks.toast.info).toHaveBeenCalledWith('Seat Change Request Cancelled.');
  });

  it('states a pending move in the engine words', async () => {
    mocks.rpc.mockResolvedValue({
      data: lobby({
        seat_change: { available: false, used_at: null, request: null },
        pending_move: {
          id: 'm',
          to_table_id: MAIN1,
          to_table_name: 'NLH Main',
          to_role: 'main',
          to_main_index: 1,
          reason: 'must_move',
          announced: true,
          swap: false,
          held: false,
        },
      }),
      error: null,
    });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={FEEDER} onClose={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByText('Seat Open On Main 1. Moving After This Hand.')).toBeTruthy()
    );
  });

  it('blocks Escape, backdrop click, and Close button while a seat-change action is in flight', async () => {
    let resolveRequest!: (val: unknown) => void;
    mocks.rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_cash_game_lobby') {
        return Promise.resolve({
          data: lobby({ table_id: MAIN2, role: 'main', main_index: 2, must_move_position: 1 }),
          error: null,
        });
      }
      if (fn === 'fn_cash_seat_change_request') {
        return new Promise((resolve) => {
          resolveRequest = resolve;
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const onClose = vi.fn();
    const { container } = render(
      <MustMoveLobbyModal isOpen gameId={GAME} currentTableId={MAIN2} onClose={onClose} />
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Request Any Table' })).toBeEnabled()
    );

    fireEvent.click(screen.getByRole('button', { name: 'Request Any Table' }));

    const closeBtn = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(closeBtn).toBeDisabled());

    // Escape, backdrop click, and Close button must all be ignored while busy.
    fireEvent.keyDown(window, { key: 'Escape' });
    const overlay = container.querySelector('.mml-overlay') as HTMLElement;
    fireEvent.click(overlay);
    fireEvent.click(closeBtn);
    expect(onClose).not.toHaveBeenCalled();

    // Settle the RPC and verify dismissal works again.
    resolveRequest({
      data: {
        ok: true,
        action: 'listed',
        request_id: 'r-busy',
        to_table_id: null,
        to_table_name: null,
        to_role: 'feeder',
        to_main_index: null,
        position: 1,
        used_at: null,
      },
      error: null,
    });
    await waitFor(() => expect(closeBtn).toBeEnabled());

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

/* Dan 2026-10-24: "PLAYERS SHOULD NOT BE MOVING ON CLASSIC GAMES PERIOD."
   The database refuses every automatic move on a Classic game and says so
   as game.never_moves_players; the lobby then promises no move. */
describe('a Classic game lobby never promises a move', () => {
  const classic = (): CashGameLobby => {
    const l = lobby();
    return {
      ...l,
      game: {
        ...l.game,
        name: 'NLH 0.25/0.50 Classic',
        template_name: 'classic',
        never_moves_players: true,
      },
    };
  };

  it('shows no Must Move List, no place on it and no Must Move figure', async () => {
    mocks.rpc.mockResolvedValue({ data: classic(), error: null });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={FEEDER} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('NLH 0.25/0.50 Classic')).toBeTruthy());
    expect(screen.getByText('Game Lobby')).toBeTruthy();
    expect(screen.queryByText('Must Move Lobby')).toBeNull();
    expect(screen.queryByText('Must Move List')).toBeNull();
    expect(screen.queryByText('Must Move')).toBeNull();
    expect(screen.queryByText(/On The Must Move List/)).toBeNull();
    expect(screen.queryByText(/Takes The Next Seat In The Main Game/)).toBeNull();
    // The tables and the player's own seat change stay.
    expect(screen.getByText('Bravo')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Request Any Table' })).toBeTruthy();
  });

  it('a game that does move players keeps its list', async () => {
    mocks.rpc.mockResolvedValue({
      data: { ...lobby(), game: { ...lobby().game, never_moves_players: false } },
      error: null,
    });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={FEEDER} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Must Move List')).toBeTruthy());
    expect(screen.getByText('Must Move Lobby')).toBeTruthy();
    expect(screen.getByText('You Are Number 2 On The Must Move List.')).toBeTruthy();
  });
});

describe('the names behind the waiting count (2026-11-07)', () => {
  it('lists the waiting players in join order, horses and people alike, and marks the viewer', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        ...lobby(),
        waitlist: {
          waiting: 3,
          players: [
            { position: 2, user_id: 'u-b', alias: 'RiverRat' },
            { position: 1, user_id: 'u-a', alias: 'KingFish' },
            { position: 3, user_id: 'u-c', alias: null },
          ],
        },
      },
      error: null,
    });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={FEEDER} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Waiting List')).toBeTruthy());
    const list = screen.getByRole('list', { name: 'Waiting List, In Join Order' });
    const names = Array.from(list.querySelectorAll('.mml-list-name')).map((n) => n.textContent);
    expect(names).toEqual(['KingFish', 'RiverRat', 'Player']);
  });

  it('shows no Waiting List section when nobody is waiting', async () => {
    mocks.rpc.mockResolvedValue({ data: lobby(), error: null });
    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={FEEDER} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Must Move Lobby')).toBeTruthy());
    expect(screen.queryByText('Waiting List')).toBeNull();
  });
});

describe('the tab follows the chair', () => {
  const TABLE_PAGE = readFileSync(resolve(__dirname, '../src/pages/TablePage.tsx'), 'utf8');
  const MULTI = readFileSync(resolve(__dirname, '../src/pages/MultiTablePage.tsx'), 'utf8');

  it('route validation preserves whether the caller actually embedded the table', () => {
    expect(TABLE_PAGE).toContain('{(tableId) => <LiveTablePage key={tableId} {...props} />}');
  });

  it('an embedded TablePage reports the move instead of navigating', () => {
    expect(TABLE_PAGE).toMatch(
      /useSeatMoveNavigation\(\{\s*tableId,\s*userId,\s*event: engineLastEvent,[\s\S]*?if \(embeddedTableId\) \{\s*onTableInfoUpdate\?\.\(\{ movedToTableId: destination \}\);\s*return;\s*\}\s*navigate\(`\/table\/\$\{destination\}`, \{ replace: true \}\);/
    );
  });

  it('MultiTablePage re-points the tab in place and never touches activeIndex', () => {
    /* The window is the re-point BRANCH itself, taken by its own braces rather
       than from a text anchor to the next `return next;`. The anchor used to be
       `if (updates.movedToTableId && ...`, and main added a one-line
       `requestSeatResync()` guard with the same opening text above it, so the
       slice silently grew to cover two other statements (2026-09-10). */
    const block = sliceEnclosingBlock(MULTI, 'const dest = updates.movedToTableId;');
    expect(block.length).toBeGreaterThan(0);
    /* Comments and strings blanked (offsets preserved) before the assertions:
       this pin is about what the CODE does, and prose explaining the law it
       obeys must never be able to satisfy it or to break it. */
    const body = blankNonCode(block);
    /* Built by moveSeatTab, the one factory every move path shares, so the
       re-pointed tab keeps `seated` and the next move still finds its chair. */
    expect(body).toMatch(/next\[idx\] = moveSeatTab\(current, dest,/);
    /* AND THE PIN CAN ACTUALLY FAIL NOW (2026-09-10). `/activeIndex/` is case
       sensitive, so it never matched `setActiveIndex(` - the one spelling the
       law is about. Proved by inserting `setActiveIndex(idx);` into this very
       branch: green. It was tripping on the word in a COMMENT and blind to the
       call beside it, which is the exact shape 10.86 is about. The call is
       named outright and the identifier is matched in any casing. */
    expect(body).not.toMatch(/setActiveIndex\s*\(/);
    expect(body).not.toMatch(/activeIndex/i);
    expect(body).toMatch(/return prev\.filter\(\(t\) => t\.id !== tableId\)/);
  });

  it('the corner box and the lobby are wired on every cluster table, and only there', () => {
    /* A Lightning table (an anchor of a Lightning game, or a pool room) has no
       waiting list and no seat picking: the game's own door assigns the chair
       (2026-10-24, one-tap Join Lightning), so the must-move box is withheld
       there and nowhere else. */
    expect(TABLE_PAGE).toMatch(
      /\{!tableState\.isTournament &&\s*tableState\.clusterId &&\s*!anchorLightningClusterId &&\s*!lightningRoom && \(\s*<div className="hud-seat-change-dock">\s*<CashClusterHUD/
    );
    expect(TABLE_PAGE).toMatch(
      /<MustMoveLobbyModal\s+isOpen=\{showMustMoveLobby\}\s+gameId=\{lightningRoomClusterId \?\? tableState\.clusterId\}/
    );
    expect(TABLE_PAGE).toMatch(
      /<MustMoveLobbyModal[\s\S]*?asset=\{tableState\.arenaAsset === 'diamonds' \? 'diamonds' : 'chips'\}/
    );
    expect(TABLE_PAGE).toMatch(/case 'SEAT_MOVE_HELD': \{/);
  });
});
