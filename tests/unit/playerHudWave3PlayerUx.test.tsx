/**
 * Smarter HUD wave 3, lane C (player improvements, 2026-12-06):
 *   1. sample bands print "500+" / "200+";
 *   2. tapping a statistic's name opens its one-line meaning, one at a time, and the sheet tabs are tabs;
 *   3. the plate choice is saved on the account and the account copy wins;
 *   4. My Notes lists the viewer's own notes, searchable by name and tag, and the cash lobby marks a game
 *      where a tagged player sits;
 *   5. a plate keeps its last numbers, marked not live, through a reconnect or a failed read, and a new
 *      occupant of the chair never inherits them;
 *   6. the plate's spoken label and the text-size rule;
 *   7. the weekly leaks summary.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HudSeatPlate } from '../../src/components/hud/HudSeatPlate';
import { HudSampleLine, HudStatBoard } from '../../src/components/hud/HudStatBoard';
import { LeaksSectionView } from '../../src/components/stats/leaks/LeaksSection';
import { detectLeaks } from '../../src/services/playerHud/leaks/detectLeaks';
import { HudMyNotes, type HudMyNotesReader } from '../../src/components/hud/HudMyNotes';
import { PlayerHudProvider } from '../../src/components/hud/PlayerHudContext';
import {
  __resetPlayerHudForTests,
  __setPlayerHudPrefsDepsForTests,
  cleanPlayerHudPlateStore,
  PLAYER_HUD_HINT_STORAGE_KEY,
  PLAYER_HUD_PLATE_STORAGE_KEY,
  PLAYER_HUD_SWITCH_STORAGE_KEY,
  readPlayerHudPlateChoice,
  readPlayerHudTable,
  syncPlayerHudPlatePrefs,
  writePlayerHudPlateChoice,
} from '../../src/services/playerHud/PlayerHudService';
import { hudHandsShown, hudSampleShown } from '../../src/services/playerHud/hudSampleBands';
import {
  PLAYER_HUD_HANDS_SHOWN_CAP,
  PLAYER_HUD_SAMPLE_SHOWN_CAP,
  type PlayerHudPlayerPacket,
} from '../../src/services/playerHud/playerHudTypes';
import { HUD_STAT_EXPLANATIONS } from '../../src/services/playerHud/hudStatExplanations';
import { weeklyLeakMove, weeklyLeakSummary } from '../../src/services/playerHud/leaks/weeklyLeaks';
import { WeeklyLeaksCard } from '../../src/components/stats/leaks/WeeklyLeaksCard';
import { searchFilter, type LibraryNote } from '../../src/services/notes/playerNotesLibrary';
import { useTaggedPlayersLobbyMarks } from '../../src/components/lobby/useTaggedPlayersLobbyMarks';
import type { LobbyEntry } from '../../src/components/lobby/lobbyEntries';
import { useUserStore } from '../../src/stores/useUserStore';
import { playerNotesService } from '../../src/services/PlayerNotesService';
import {
  OPPONENT_ID,
  playerPacket,
  standInEngine,
  TABLE_ID,
  VIEWER_ID,
} from '../helpers/playerHudTestKit';

const read = (rel: string) => readFileSync(join(__dirname, '../..', rel), 'utf8');

beforeEach(() => {
  vi.spyOn(playerNotesService, 'getTagsForTargets').mockResolvedValue(new Map());
});
afterEach(() => {
  vi.restoreAllMocks();
  __resetPlayerHudForTests();
  __setPlayerHudPrefsDepsForTests();
  localStorage.removeItem(PLAYER_HUD_SWITCH_STORAGE_KEY);
  localStorage.removeItem(PLAYER_HUD_HINT_STORAGE_KEY);
  localStorage.removeItem(PLAYER_HUD_PLATE_STORAGE_KEY);
});

describe('1. sample bands', () => {
  it('prints a count at or past the band with a plus, and the whole count below it', () => {
    expect(PLAYER_HUD_HANDS_SHOWN_CAP).toBe(500);
    expect(PLAYER_HUD_SAMPLE_SHOWN_CAP).toBe(200);
    expect(hudHandsShown(500)).toBe('500+');
    expect(hudHandsShown(7902)).toBe('500+');
    expect(hudHandsShown(499)).toBe('499');
    expect(hudHandsShown(66)).toBe('66');
    expect(hudHandsShown(null)).toBe('0');
    expect(hudSampleShown(200)).toBe('200+');
    expect(hudSampleShown(199.6)).toBe('200+');
    expect(hudSampleShown(150)).toBe('150');
  });
});

describe('1b. bands are for opponents only: the viewer sees their own true counts', () => {
  const big = (): PlayerHudPlayerPacket => {
    const packet = playerPacket();
    packet.hands = 7902;
    packet.groups[0].stats[0] = { ...packet.groups[0].stats[0], n: 1284 };
    return packet;
  };

  it('the opponent sheet prints the band', () => {
    const view = render(
      <>
        <HudSampleLine hands={7902} confidence={3} />
        <HudStatBoard packet={big()} helpOpen={false} />
      </>
    );
    expect(view.container.querySelector('.hud-sample__hands')?.textContent).toBe(
      '500+ Hands Together'
    );
    expect(view.container.querySelector('.hud-tile__chances')?.textContent).toBe('200+ Chances');
  });

  it('My Stats prints the true counts', () => {
    const view = render(
      <>
        <HudSampleLine hands={7902} confidence={3} own />
        <HudStatBoard packet={big()} helpOpen={false} own />
      </>
    );
    expect(view.container.querySelector('.hud-sample__hands')?.textContent).toBe('7,902 Hands');
    expect(view.container.querySelector('.hud-tile__chances')?.textContent).toBe('1,284 Chances');
    expect(view.container.textContent).not.toMatch(/\d\+/);
    expect(read('src/components/hud/HudMyStats.tsx')).toMatch(/<HudStatBoard[^>]*\sown\s*\/>/);
  });

  it('the Leaks section and the weekly card print the true counts', () => {
    const packet = big();
    packet.groups[0].stats[0] = {
      id: 'vpip',
      label: 'VPIP',
      pct: 48,
      n: 1284,
      tone: 'high',
      trend: 'down',
      mid: 24,
    };
    const report = detectLeaks(packet);
    expect(report.status).toBe('leaks');
    const view = render(
      <>
        <WeeklyLeaksCard summary={weeklyLeakSummary(packet)} onTrain={() => undefined} />
        <LeaksSectionView report={report} onTrain={() => undefined} />
      </>
    );
    expect(screen.getByText('7,902 Hands')).toBeTruthy();
    expect(screen.getByText('1,284')).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/\d\+/);
    for (const file of [
      'src/components/stats/leaks/LeaksSection.tsx',
      'src/components/stats/leaks/WeeklyLeaksCard.tsx',
      'src/components/hud/HudMyStats.tsx',
    ]) {
      expect(read(file)).not.toMatch(/hudSampleBands|hudHandsShown|hudSampleShown/);
    }
  });
});

function StatBoard({ packet = playerPacket() }: { packet?: PlayerHudPlayerPacket }) {
  return <HudStatBoard packet={packet} helpOpen={false} notes={<p>Notes Here</p>} />;
}

describe('2. tap a statistic for its meaning, and proper tabs', () => {
  it('opens the one-line meaning under the number, one at a time, through aria-expanded', () => {
    const packet = playerPacket();
    packet.groups[0].stats.push({
      id: 'pfr',
      label: 'PFR',
      pct: 9,
      n: 120,
      tone: 'low',
      trend: null,
    });
    render(<StatBoard packet={packet} />);
    const vpip = screen.getByRole('button', { name: 'VPIP' });
    const pfr = screen.getByRole('button', { name: 'PFR' });
    expect(vpip).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(vpip);
    expect(vpip).toHaveAttribute('aria-expanded', 'true');
    const line = document.getElementById(vpip.getAttribute('aria-controls')!);
    expect(line?.textContent).toBe(HUD_STAT_EXPLANATIONS.vpip);
    fireEvent.click(pfr);
    expect(vpip).toHaveAttribute('aria-expanded', 'false');
    expect(pfr).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByText(HUD_STAT_EXPLANATIONS.vpip)).toBeNull();
    expect(screen.getByText(HUD_STAT_EXPLANATIONS.pfr)).toBeTruthy();
    fireEvent.click(pfr);
    expect(screen.queryByText(HUD_STAT_EXPLANATIONS.pfr)).toBeNull();
  });

  it('gives a statistic the map has not met the general sentence', () => {
    render(<StatBoard />);
    fireEvent.click(screen.getByRole('tab', { name: 'Preflop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Button VPIP' }));
    expect(
      screen.getByText(/How Often This Player Did This When They Had The Chance/)
    ).toBeTruthy();
  });

  it('has one tab stop and moves between tabs with the arrow keys, Home and End', () => {
    render(<StatBoard />);
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
    tabs[0].focus();
    fireEvent.keyDown(tabs[0], { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Postflop' })).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Postflop' }));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Preflop' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(screen.getByRole('tab', { name: 'Preflop' })).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('tabpanel');
    expect(panel.getAttribute('aria-labelledby')).toBe(
      screen.getByRole('tab', { name: 'Preflop' }).id
    );
  });
});

describe('3. the plate choice on the account', () => {
  const rpcWith = (get: { data: unknown; error: unknown }) => {
    const calls: { fn: string; args?: Record<string, unknown> }[] = [];
    __setPlayerHudPrefsDepsForTests({
      rpc: async (fn, args) => {
        calls.push({ fn, args });
        return fn === 'fn_player_hud_prefs_get' ? get : { data: { ok: true }, error: null };
      },
    });
    return calls;
  };

  it('the account copy wins over this device when they differ, and stale ids are dropped', async () => {
    writePlayerHudPlateChoice('cash', ['vpip', 'pfr']);
    rpcWith({
      data: { ok: true, plate_stats: { cash: ['wtsd', 'retiredStat', 'af'], other: ['x'] } },
      error: null,
    });
    expect(await syncPlayerHudPlatePrefs(VIEWER_ID)).toBe('account');
    expect(readPlayerHudPlateChoice('cash')).toEqual(['wtsd', 'af']);
    // Once per session.
    expect(await syncPlayerHudPlatePrefs(VIEWER_ID)).toBe('skipped');
  });

  it('saves this device copy to an account that holds none, and every later pick too', async () => {
    localStorage.setItem(PLAYER_HUD_PLATE_STORAGE_KEY, JSON.stringify({ cash: ['vpip', 'af'] }));
    const calls = rpcWith({ data: { ok: true, plate_stats: null }, error: null });
    expect(await syncPlayerHudPlatePrefs(VIEWER_ID)).toBe('device');
    expect(calls[1]).toEqual({
      fn: 'fn_player_hud_prefs_set',
      args: { p_plate_stats: { cash: ['vpip', 'af'] } },
    });
    writePlayerHudPlateChoice('tournament', ['shove']);
    await Promise.resolve();
    expect(calls.at(-1)).toEqual({
      fn: 'fn_player_hud_prefs_set',
      args: { p_plate_stats: { cash: ['vpip', 'af'], tournament: ['shove'] } },
    });
  });

  it('keeps the device copy when the account cannot be read, and asks again next time', async () => {
    writePlayerHudPlateChoice('cash', ['vpip']);
    rpcWith({ data: null, error: { message: 'function does not exist' } });
    expect(await syncPlayerHudPlatePrefs(VIEWER_ID)).toBe('unknown');
    expect(readPlayerHudPlateChoice('cash')).toEqual(['vpip']);
    expect(await syncPlayerHudPlatePrefs(VIEWER_ID)).toBe('unknown');
  });

  it('writes nothing to an account while nobody is signed in', async () => {
    const calls = rpcWith({ data: { ok: true, plate_stats: null }, error: null });
    expect(await syncPlayerHudPlatePrefs(null)).toBe('skipped');
    writePlayerHudPlateChoice('cash', ['vpip']);
    expect(calls).toEqual([]);
  });

  it('cleans a saved choice: strings the engine knows, distinct, four at most', () => {
    expect(cleanPlayerHudPlateStore('nope')).toBeNull();
    expect(cleanPlayerHudPlateStore([])).toBeNull();
    expect(
      cleanPlayerHudPlateStore({ cash: ['vpip', 'vpip', 3, 'pfr', 'af', 'wtsd', 'wsd'] })
    ).toEqual({ cash: ['vpip', 'pfr', 'af', 'wtsd'] });
  });
});

const note = (over: Partial<LibraryNote> & { id: string }): LibraryNote => ({
  targetUserId: `t-${over.id}`,
  targetName: `Player ${over.id}`,
  note: '',
  tags: [],
  color: '#6b7280',
  colorLabel: 'none',
  lastUpdated: '2026-12-06T00:00:00Z',
  lastSeen: null,
  ...over,
});

describe('4. My Notes', () => {
  it('lists the viewer own notes and tags, and searches by a tapped tag', async () => {
    const readPage = vi.fn(async (_viewer: string, request: { search: string }) =>
      request.search === 'Tilts'
        ? { notes: [note({ id: '2', targetName: 'Gus', tags: ['Tilts'] })], matched: 1 }
        : {
            notes: [
              note({ id: '1', targetName: 'Ann', tags: ['Calls Too Much'], note: 'Calls Down' }),
              note({ id: '2', targetName: 'Gus', tags: ['Tilts'] }),
            ],
            matched: 2,
          }
    );
    const reader: HudMyNotesReader = {
      readNames: vi.fn(async () => new Map([['t-1', 'Ann']])),
      readPage: readPage as never,
    };
    render(<HudMyNotes viewerId={VIEWER_ID} reader={reader} />);
    expect(await screen.findByText('Ann')).toBeTruthy();
    expect(screen.getByText('2 Players')).toBeTruthy();
    expect(screen.getByText('Calls Down')).toBeTruthy();
    expect(readPage.mock.calls[0][0]).toBe(VIEWER_ID);
    fireEvent.click(screen.getByRole('button', { name: 'Search For Tilts' }));
    await waitFor(() => expect(screen.queryByText('Ann')).toBeNull(), { timeout: 2000 });
    expect(screen.getByText('Gus')).toBeTruthy();
    expect(readPage.mock.calls.at(-1)?.[1]).toMatchObject({ search: 'Tilts' });
    expect(reader.readNames).toHaveBeenCalledTimes(1);
  });

  it('says a failed read failed, never "no notes", and tries again', async () => {
    const reader: HudMyNotesReader = {
      readNames: vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(new Map()),
      readPage: vi.fn(async () => ({ notes: [], matched: 0 })) as never,
    };
    render(<HudMyNotes viewerId={VIEWER_ID} reader={reader} />);
    expect(await screen.findByText('Your Notes Could Not Be Loaded')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText(/No Notes Yet/)).toBeTruthy();
  });

  it('the library search finds the HUD quick tags too', () => {
    expect(searchFilter('calls too', null)).toContain('tags.ov.{"Calls Too Much"}');
    expect(searchFilter('tilt', null)).toContain('"Tilts"');
  });

  it('opens from the HUD Notes tab and from Player Stats, for the viewer only', () => {
    expect(read('src/components/hud/HudNotesTab.tsx')).toMatch(
      /<HudMyNotes\s+viewerId=\{viewerId\}/
    );
    const page = read('src/pages/PlayerStatsPage.tsx');
    expect(page).toMatch(
      /\{isOwnProfile && !privacyPresentationMode && user\?\.id && \(\s*<Suspense fallback=\{null\}>\s*<MyNotesCard viewerId=\{user\.id\} \/>/
    );
  });
});

describe('4b. the cash lobby tag mark', () => {
  const ME = 'me-1';
  const entry = (
    id: string,
    over: Record<string, unknown> = {},
    raw: Record<string, unknown> = {}
  ) =>
    ({
      kind: 'cash',
      id,
      name: id,
      rules: [],
      raw: { id, is_anonymous: false, ...raw },
      ...over,
    }) as unknown as LobbyEntry;
  afterEach(() => useUserStore.setState({ user: null }));

  it('marks a cash game where a tagged player sits, never an anonymous table or a tournament', async () => {
    useUserStore.setState({ user: { id: ME } } as never);
    const readIds = vi.fn(async () => ['villain']);
    const readSeats = vi.fn(async () => [
      { user_id: 'villain', table_id: 'open', tables: { is_anonymous: false } },
      { user_id: 'villain', table_id: 'anon', tables: { is_anonymous: true } },
      { user_id: 'villain', table_id: 'tt', tables: { is_anonymous: false, tournament_id: 'mtt' } },
    ]);
    const { result } = renderHook(() =>
      useTaggedPlayersLobbyMarks(1, { readIds, readSeats: readSeats as never })
    );
    await waitFor(() => expect(result.current(entry('open'))).toBe(true));
    expect(result.current(entry('elsewhere'))).toBe(false);
    expect(
      result.current(
        entry(
          'anon',
          { rules: [{ key: 'anonymous', label: 'ANONYMOUS', tip: '' }] },
          {
            is_anonymous: true,
          }
        )
      )
    ).toBe(false);
    expect(result.current(entry('mtt', { kind: 'mtt' }))).toBe(false);
    expect(readIds).toHaveBeenCalledWith(ME);
    expect(readSeats).toHaveBeenCalledWith(['villain']);
  });

  it('reads nothing for a signed-out viewer and no seats when nobody is tagged', async () => {
    const readIds = vi.fn(async () => [] as string[]);
    const readSeats = vi.fn(async () => []);
    const signedOut = renderHook(() => useTaggedPlayersLobbyMarks(1, { readIds, readSeats }));
    await act(async () => undefined);
    expect(readIds).not.toHaveBeenCalled();
    signedOut.unmount();
    useUserStore.setState({ user: { id: ME } } as never);
    renderHook(() => useTaggedPlayersLobbyMarks(1, { readIds, readSeats }));
    await waitFor(() => expect(readIds).toHaveBeenCalledTimes(1));
    expect(readSeats).not.toHaveBeenCalled();
  });

  it('a board refresh inside a minute reads nothing new', async () => {
    useUserStore.setState({ user: { id: ME } } as never);
    const readIds = vi.fn(async () => ['villain']);
    const readSeats = vi.fn(async () => []);
    const { rerender } = renderHook(
      ({ board }) => useTaggedPlayersLobbyMarks(board, { readIds, readSeats, now: () => 1_000 }),
      { initialProps: { board: 1 } }
    );
    await waitFor(() => expect(readSeats).toHaveBeenCalledTimes(1));
    rerender({ board: 2 });
    await act(async () => undefined);
    expect(readIds).toHaveBeenCalledTimes(1);
  });

  it('the lobby row prints the mark and the page wires it', () => {
    const table = read('src/components/lobby/LobbyTable.tsx');
    expect(table).toContain('<TaggedSeatMark entry={entry} ctx={notedCtx} />');
    expect(read('src/pages/ClubHomePage.tsx')).toContain(
      'const taggedSeatHere = useTaggedPlayersLobbyMarks(boardReadSeq);'
    );
    // No statistic in the lobby: the hook reads only note ids and seats.
    const hook = read('src/components/lobby/useTaggedPlayersLobbyMarks.ts');
    expect(hook).not.toMatch(/\/hud\/|playerHud|is_horse/);
  });
});

function Seat({ id, name }: { id: string; name: string }) {
  return (
    <div className="seat">
      <div className="seat__info">{name}</div>
      <HudSeatPlate playerId={id} playerName={name} />
    </div>
  );
}

describe('5. numbers held through a reconnect', () => {
  const plate = () => document.querySelector<HTMLButtonElement>('.hud-plate');

  it('keeps the last numbers, marked not live, while the socket reconnects', async () => {
    standInEngine('vip');
    const view = render(
      <PlayerHudProvider tableId={TABLE_ID} viewerId={VIEWER_ID} handNumber={1} connected>
        <Seat id={OPPONENT_ID} name="RiverFox" />
      </PlayerHudProvider>
    );
    await waitFor(() => expect(plate()).not.toBeNull(), { timeout: 3000 });
    expect(plate()!.dataset.stale).toBeUndefined();
    view.rerender(
      <PlayerHudProvider tableId={TABLE_ID} viewerId={VIEWER_ID} handNumber={1} connected={false}>
        <Seat id={OPPONENT_ID} name="RiverFox" />
      </PlayerHudProvider>
    );
    expect(plate()).not.toBeNull();
    expect(plate()!.dataset.stale).toBe('true');
    expect(plate()!.getAttribute('aria-label')).toContain('Not Live');
    expect(plate()!.querySelector('.hud-plate__num')?.textContent).toBe('32');
  });

  it('keeps the last numbers through a read that could not be answered', async () => {
    const engine = standInEngine('vip');
    let failing = false;
    const fetchImpl = engine.deps.fetchImpl!;
    __resetPlayerHudForTests({
      ...engine.deps,
      fetchImpl: async (input, init) =>
        failing ? new Response('busy', { status: 503 }) : fetchImpl(input, init),
    });
    const view = render(
      <PlayerHudProvider tableId={TABLE_ID} viewerId={VIEWER_ID} handNumber={1}>
        <Seat id={OPPONENT_ID} name="RiverFox" />
      </PlayerHudProvider>
    );
    await waitFor(() => expect(plate()).not.toBeNull(), { timeout: 3000 });
    failing = true;
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    view.rerender(
      <PlayerHudProvider tableId={TABLE_ID} viewerId={VIEWER_ID} handNumber={2}>
        <Seat id={OPPONENT_ID} name="RiverFox" />
      </PlayerHudProvider>
    );
    await waitFor(() => expect(readPlayerHudTable(VIEWER_ID, TABLE_ID).status).toBe('unknown'), {
      timeout: 3000,
    });
    expect(plate()).not.toBeNull();
    expect(plate()!.dataset.stale).toBe('true');
  });

  it("never shows a previous occupant's numbers for a new occupant of the chair", async () => {
    standInEngine('vip');
    const view = render(
      <PlayerHudProvider tableId={TABLE_ID} viewerId={VIEWER_ID} handNumber={1} connected={false}>
        <Seat id={OPPONENT_ID} name="RiverFox" />
      </PlayerHudProvider>
    );
    await waitFor(() => expect(plate()).not.toBeNull(), { timeout: 3000 });
    view.rerender(
      <PlayerHudProvider tableId={TABLE_ID} viewerId={VIEWER_ID} handNumber={1} connected={false}>
        <Seat id="newcomer" name="Newcomer" />
      </PlayerHudProvider>
    );
    expect(plate()).toBeNull();
  });
});

describe('6. accessibility', () => {
  it('names the plate as opponent stats and follows the text-size setting', async () => {
    standInEngine('vip');
    render(
      <PlayerHudProvider tableId={TABLE_ID} viewerId={VIEWER_ID} handNumber={1}>
        <Seat id={OPPONENT_ID} name="RiverFox" />
      </PlayerHudProvider>
    );
    const plate = await screen.findByRole(
      'button',
      { name: /Opponent Stats: VPIP 32/ },
      { timeout: 3000 }
    );
    expect(plate.getAttribute('aria-label')).toMatch(
      /^RiverFox Smarter HUD\. Opponent Stats: VPIP 32 /
    );
    const css = read('src/components/hud/PlayerHud.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/@property --hud-px \{[^}]*initial-value: 1px;/);
    expect(css).toMatch(/font-size: medium;\s*--hud-px: clamp\(1px, calc\(1em \/ 16\), 1\.6px\);/);
    expect(css).toMatch(/\.hud-plate \{\s*--hud-px: clamp\(1px, calc\(1em \/ 16\), 1\.25px\);/);
    // Every text size in the HUD follows it: no font size is a bare pixel figure, in PlayerHud.css or in any
    // other HUD stylesheet (each one a HUD surface loads, e.g. HudPositionToday.css).
    const sheets = readdirSync(join(__dirname, '../..', 'src/components/hud')).filter((f) =>
      f.endsWith('.css')
    );
    expect(sheets).toContain('PlayerHud.css');
    expect(sheets).toContain('HudPositionToday.css');
    for (const sheet of sheets) {
      const text = read(`src/components/hud/${sheet}`).replace(/\/\*[\s\S]*?\*\//g, '');
      expect(text, sheet).not.toMatch(/font-size: [\d.]+px/);
      expect(text, sheet).not.toMatch(/font:\s*(?:\d{3}\s+)?[\d.]+px/);
    }
  });
});

describe('7. your leaks this week', () => {
  const packet = (trend: 'up' | 'down' | null): PlayerHudPlayerPacket => ({
    v: 1,
    userId: VIEWER_ID,
    family: 'nlh',
    format: 'cash',
    access: 'vip',
    hands: 1200,
    confidence: 3,
    groups: [
      {
        id: 'preflop',
        label: 'Preflop',
        stats: [
          { id: 'vpip', label: 'VPIP', pct: 48, n: 1200, tone: 'high', trend, mid: 24 },
          { id: 'pfr', label: 'PFR', pct: 20, n: 1200, tone: 'mid', trend: null, mid: 18 },
        ],
      },
    ],
  });

  it('reads each leak against its seven-day trend', () => {
    expect(weeklyLeakMove('high', 'down')).toBe('closer');
    expect(weeklyLeakMove('high', 'up')).toBe('further');
    expect(weeklyLeakMove('low', 'up')).toBe('closer');
    expect(weeklyLeakMove('low', 'down')).toBe('further');
    expect(weeklyLeakMove('low', null)).toBe('steady');
    const summary = weeklyLeakSummary(packet('down'));
    expect(summary.status).toBe('leaks');
    const vpip = summary.rows.find((row) => row.leak.id === 'vpipHigh');
    expect(vpip?.move).toBe('closer');
    expect(summary.closer + summary.further + summary.steady).toBe(summary.rows.length);
  });

  it('prints the week with a training key per leak, and nothing for a thin sample', () => {
    const onTrain = vi.fn();
    const view = render(
      <WeeklyLeaksCard summary={weeklyLeakSummary(packet('up'))} onTrain={onTrain} />
    );
    expect(screen.getByRole('heading', { name: /Your Leaks This Week/ })).toBeTruthy();
    const row = view.container.querySelector('[data-leak="vpipHigh"]') as HTMLElement;
    expect(within(row).getByText('Further From Typical This Week')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: /^Train: Plays Too Many Hands/ }));
    expect(onTrain).toHaveBeenCalledWith(expect.objectContaining({ id: 'vpipHigh' }));
    view.unmount();
    const thin = render(
      <WeeklyLeaksCard
        summary={weeklyLeakSummary({ ...packet(null), hands: 20, confidence: 1 })}
        onTrain={onTrain}
      />
    );
    expect(thin.container.childElementCount).toBe(0);
  });
});
