/**
 * The Smarter HUD client: the reader and its store, the hook, the seat plate, the table key, the player
 * sheet and My Stats. The engine is a stand-in (tests/helpers/playerHudTestKit.ts).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HudSeatPlate } from '../../src/components/hud/HudSeatPlate';
import { HudMyStats } from '../../src/components/hud/HudMyStats';
import { HudStatBoard } from '../../src/components/hud/HudStatBoard';
import { hudGroupNeedsTitle, hudGroupsForTab } from '../../src/components/hud/hudTabs';
import { PlayerHudDock } from '../../src/components/hud/PlayerHudDock';
import { PLAYER_HUD_SETTLE_MS, usePlayerHud } from '../../src/hooks/usePlayerHud';
import {
  __resetPlayerHudForTests,
  fetchPlayerHudTable,
  isPlayerHudTablePacket,
  fetchPlayerHudPlayer,
  fetchPlayerHudMe,
  isPlayerHudPlayerPacket,
  PLAYER_HUD_HINT_STORAGE_KEY,
  PLAYER_HUD_MIN_REQUEST_GAP_MS,
  PLAYER_HUD_SWITCH_STORAGE_KEY,
  PLAYER_HUD_UNAVAILABLE_BACKOFF_MS,
  PLAYER_HUD_UNAVAILABLE_FIRST_BACKOFF_MS,
  playerHudIsBackedOff,
  PLAYER_HUD_PLATE_STORAGE_KEY,
  playerHudPlateAllowed,
  playerHudPlatePayload,
  readPlayerHudPlateChoice,
  readPlayerHudTable,
  requestPlayerHudTable,
  writePlayerHudPlateChoice,
} from '../../src/services/playerHud/PlayerHudService';
import {
  HUD_FIRST_HINT,
  hudCount,
  hudExplain,
  hudGroupLabel,
  hudPlateLabel,
  hudRate,
  hudStatLabel,
  hudTrialLine,
  hudTypicalLine,
  hudWhole,
} from '../../src/services/playerHud/playerHudText';
import { playerNotesService } from '../../src/services/PlayerNotesService';
import {
  OPPONENT_ID,
  playerPacket,
  standInEngine,
  TABLE_ID,
  tablePacket,
  VIEWER_ID,
} from '../helpers/playerHudTestKit';
import { HudHarness } from '../helpers/PlayerHudTestHarness';

function Table({ handNumber = 1 }: { handNumber?: number }) {
  return (
    <HudHarness handNumber={handNumber}>
      <div className="seat">
        <div className="seat__info">RiverFox</div>
        <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
      </div>
      <div className="seat">
        <HudSeatPlate playerId={VIEWER_ID} playerName="Me" />
      </div>
      <PlayerHudDock />
    </HudHarness>
  );
}
const plate = () => document.querySelector<HTMLButtonElement>('.hud-plate');
const waitForPlate = () => waitFor(() => expect(plate()).not.toBeNull(), { timeout: 3000 });

beforeEach(() => {
  vi.spyOn(playerNotesService, 'getTagsForTargets').mockResolvedValue(new Map());
  vi.spyOn(playerNotesService, 'getNote').mockResolvedValue({
    note: 'Calls Wide',
    color: '#f97316',
    tags: ['Loose'],
    handsPlayed: 0,
    lastSeen: null,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  __resetPlayerHudForTests();
  localStorage.removeItem(PLAYER_HUD_SWITCH_STORAGE_KEY);
  localStorage.removeItem(PLAYER_HUD_HINT_STORAGE_KEY);
});

describe('the reader', () => {
  it('posts the table id with the bearer token and accepts a well-formed packet', async () => {
    const engine = standInEngine('vip');
    const fetchImpl = vi.fn(engine.deps.fetchImpl!);
    const result = await fetchPlayerHudTable(TABLE_ID, { ...engine.deps, fetchImpl });
    expect(result.status).toBe('ok');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe('https://engine.test/hud/table');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer test-token');
    expect(JSON.parse(String(init?.body))).toEqual({ tableId: TABLE_ID });
  });

  it('treats 404 as unavailable, quietly, and pauses that table: a minute, doubling to ten', async () => {
    const engine = standInEngine(null);
    let now = 1_000;
    const deps = { ...engine.deps, now: () => now };
    expect((await fetchPlayerHudTable(TABLE_ID, deps)).status).toBe('unavailable');
    expect(playerHudIsBackedOff(TABLE_ID, now)).toBe(true);
    expect(playerHudIsBackedOff('another-table', now)).toBe(false);
    expect((await fetchPlayerHudTable(TABLE_ID, deps)).status).toBe('unavailable');
    expect(engine.calls).toHaveLength(1);
    now += PLAYER_HUD_UNAVAILABLE_FIRST_BACKOFF_MS + 1;
    expect(playerHudIsBackedOff(TABLE_ID, now)).toBe(false);
    await fetchPlayerHudTable(TABLE_ID, deps);
    expect(engine.calls).toHaveLength(2);
    now += PLAYER_HUD_UNAVAILABLE_FIRST_BACKOFF_MS + 1;
    expect(playerHudIsBackedOff(TABLE_ID, now)).toBe(true);
    for (let i = 0; i < 8; i++) {
      now += PLAYER_HUD_UNAVAILABLE_BACKOFF_MS + 1;
      await fetchPlayerHudTable(TABLE_ID, deps);
    }
    expect(playerHudIsBackedOff(TABLE_ID, now + PLAYER_HUD_UNAVAILABLE_BACKOFF_MS - 5)).toBe(true);
    expect(playerHudIsBackedOff(TABLE_ID, now + PLAYER_HUD_UNAVAILABLE_BACKOFF_MS + 5)).toBe(false);
  });

  it("the engine's per-table 404 bodies mean no HUD at that table, and only that table pauses", async () => {
    for (const body of ['This Game Has No HUD Yet', 'HUD Is Off At This Table']) {
      __resetPlayerHudForTests();
      const base = standInEngine('vip').deps;
      const calls: string[] = [];
      const deps = {
        ...base,
        now: () => 5_000,
        fetchImpl: async (url: RequestInfo | URL) => {
          calls.push(String(url));
          return new Response(JSON.stringify({ error: body }), { status: 404 });
        },
      };
      expect((await fetchPlayerHudTable(TABLE_ID, deps)).status).toBe('unavailable');
      expect((await fetchPlayerHudTable(TABLE_ID, deps)).status).toBe('unavailable');
      expect(calls).toHaveLength(1);
      expect(playerHudIsBackedOff(TABLE_ID, 5_000)).toBe(true);
      expect(playerHudIsBackedOff('another-table', 5_000)).toBe(false);
    }
  });

  it('treats Lightning inter-hand 404 Table Not Ready as transient with zero backoff so the next hand succeeds', async () => {
    const base = standInEngine('vip').deps;
    let now = 10_000;
    let ready = false;
    let hits = 0;
    __resetPlayerHudForTests({
      ...base,
      now: () => now,
      fetchImpl: async () => {
        hits += 1;
        return ready
          ? new Response(JSON.stringify(tablePacket('vip')), { status: 200 })
          : new Response(JSON.stringify({ success: false, error: 'Table Not Ready' }), {
              status: 404,
            });
      },
    });
    requestPlayerHudTable(VIEWER_ID, TABLE_ID);
    await waitFor(() => expect(hits).toBe(1));
    await waitFor(() => expect(readPlayerHudTable(VIEWER_ID, TABLE_ID).status).toBe('unknown'));
    expect(playerHudIsBackedOff(TABLE_ID, now)).toBe(false);

    // Next Lightning hand deals 3.2s later: zero backoff, fetches immediately and succeeds at 200 OK.
    now += PLAYER_HUD_MIN_REQUEST_GAP_MS + 200;
    ready = true;
    requestPlayerHudTable(VIEWER_ID, TABLE_ID);
    await waitFor(() => expect(readPlayerHudTable(VIEWER_ID, TABLE_ID).status).toBe('ok'));
    expect(hits).toBe(2);
    expect(readPlayerHudTable(VIEWER_ID, TABLE_ID).packet?.access).toBe('vip');
  });

  it('a packet clears the pause', async () => {
    const off = standInEngine(null);
    let now = 1_000;
    await fetchPlayerHudTable(TABLE_ID, { ...off.deps, now: () => now });
    now += PLAYER_HUD_UNAVAILABLE_FIRST_BACKOFF_MS + 1;
    const on = standInEngine('vip');
    expect((await fetchPlayerHudTable(TABLE_ID, { ...on.deps, now: () => now })).status).toBe('ok');
    expect(playerHudIsBackedOff(TABLE_ID, now)).toBe(false);
  });

  it('keeps could-not-tell apart from unavailable', async () => {
    const base = standInEngine('vip').deps;
    const broken = { ...base, fetchImpl: async () => new Response('nope', { status: 500 }) };
    expect((await fetchPlayerHudTable(TABLE_ID, broken)).status).toBe('unknown');
    const malformed = { ...base, fetchImpl: async () => new Response('{"v":1}', { status: 200 }) };
    expect((await fetchPlayerHudTable(TABLE_ID, malformed)).status).toBe('unknown');
    const signedOut = { ...base, getToken: async () => null };
    expect((await fetchPlayerHudTable(TABLE_ID, signedOut)).status).toBe('unavailable');
  });

  it('accepts only the signed-in hero’s co-dealt sample on both opponent routes', async () => {
    const sharedTable = tablePacket('vip');
    sharedTable.seats[OPPONENT_ID].hands = 10;
    const detail = { ...playerPacket(), hands: 10 };
    const scoped = (body: unknown) => ({
      getToken: async () => 'test-token',
      fetchImpl: async () => new Response(JSON.stringify(body)),
    });
    expect(
      await fetchPlayerHudTable(TABLE_ID, scoped(sharedTable), { viewerId: VIEWER_ID })
    ).toMatchObject({ status: 'ok', packet: { seats: { [OPPONENT_ID]: { hands: 10 } } } });
    expect(
      await fetchPlayerHudPlayer(TABLE_ID, OPPONENT_ID, scoped(detail), VIEWER_ID)
    ).toMatchObject({ status: 'ok', packet: { hands: 10 } });
    for (const overrides of [{ opponentSampleScope: undefined }, { viewerId: 'another-hero' }]) {
      expect(
        await fetchPlayerHudTable(TABLE_ID, scoped({ ...sharedTable, ...overrides }), {
          viewerId: VIEWER_ID,
        })
      ).toEqual({ status: 'unavailable' });
      expect(
        await fetchPlayerHudPlayer(
          TABLE_ID,
          OPPONENT_ID,
          scoped({ ...detail, ...overrides }),
          VIEWER_ID
        )
      ).toEqual({ status: 'unavailable' });
    }
    expect(
      await fetchPlayerHudPlayer(TABLE_ID, 'another-opponent', scoped(detail), VIEWER_ID)
    ).toEqual({ status: 'unavailable' });
    expect(
      await fetchPlayerHudTable('another-table', scoped(sharedTable), { viewerId: VIEWER_ID })
    ).toEqual({ status: 'unavailable' });
    expect(
      await fetchPlayerHudMe(
        { format: 'cash' },
        scoped({
          ...detail,
          viewerId: undefined,
          opponentSampleScope: undefined,
          userId: VIEWER_ID,
          hands: 735,
        })
      )
    ).toMatchObject({ status: 'ok', packet: { hands: 735 } });
  });

  it('refuses a packet of another version or with a malformed seat', () => {
    expect(isPlayerHudTablePacket(tablePacket('vip'))).toBe(true);
    expect(isPlayerHudTablePacket({ ...tablePacket('vip'), v: 2 })).toBe(false);
    expect(isPlayerHudTablePacket({ ...tablePacket('vip'), access: 'everyone' })).toBe(false);
    expect(isPlayerHudTablePacket({ ...tablePacket('vip'), seats: { a: { hands: 'many' } } })).toBe(
      false
    );
  });
});

describe('usePlayerHud', () => {
  it('asks once when the table mounts, and again only for a seat change or a new hand', async () => {
    vi.useFakeTimers();
    const engine = standInEngine('vip');
    const { result, rerender } = renderHook(
      (props: { seatKey: string; handNumber: number }) =>
        usePlayerHud(TABLE_ID, { viewerId: VIEWER_ID, ...props }),
      { initialProps: { seatKey: 'a', handNumber: 1 } }
    );
    expect(engine.calls).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAYER_HUD_SETTLE_MS + 50);
    });
    expect(engine.calls).toHaveLength(1);
    expect(result.current.access).toBe('vip');
    expect(result.current.showPlates).toBe(true);
    expect(result.current.seatFor(OPPONENT_ID)?.hands).toBe(1284);
    expect(result.current.seatFor('nobody')).toBeNull();

    // Time passing alone asks nothing: there is no polling.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(engine.calls).toHaveLength(1);

    // A seat change and the next hand arriving together are one request.
    rerender({ seatKey: 'a,b', handNumber: 1 });
    rerender({ seatKey: 'a,b', handNumber: 2 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAYER_HUD_SETTLE_MS + PLAYER_HUD_MIN_REQUEST_GAP_MS + 500);
    });
    expect(engine.calls).toHaveLength(2);
    expect(engine.calls.every((call) => call.path === '/hud/table')).toBe(true);
  });

  it('asks nothing for a guest', async () => {
    vi.useFakeTimers();
    const engine = standInEngine('vip');
    const { result } = renderHook(() => usePlayerHud(TABLE_ID, { viewerId: 'guest' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(engine.calls).toHaveLength(0);
    expect(result.current.entitled).toBe(false);
  });

  it('a locked answer is not entitled and yields no seat', async () => {
    vi.useFakeTimers();
    standInEngine('locked');
    const { result } = renderHook(() => usePlayerHud(TABLE_ID, { viewerId: VIEWER_ID }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAYER_HUD_SETTLE_MS + 50);
    });
    expect(result.current.access).toBe('locked');
    expect(result.current.entitled).toBe(false);
    expect(result.current.showPlates).toBe(false);
    expect(result.current.seatFor(OPPONENT_ID)).toBeNull();
  });

  it('stops the per-hand refresh while the viewer has the HUD switched off', async () => {
    vi.useFakeTimers();
    localStorage.setItem(PLAYER_HUD_SWITCH_STORAGE_KEY, '0');
    const engine = standInEngine('vip');
    const { result, rerender } = renderHook(
      (props: { handNumber: number }) => usePlayerHud(TABLE_ID, { viewerId: VIEWER_ID, ...props }),
      { initialProps: { handNumber: 1 } }
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAYER_HUD_SETTLE_MS + 50);
    });
    expect(engine.calls).toHaveLength(1);
    expect(result.current.switchedOn).toBe(false);
    rerender({ handNumber: 2 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(engine.calls).toHaveLength(1);
    act(() => result.current.setSwitchedOn(true));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(engine.calls).toHaveLength(2);
    expect(localStorage.getItem(PLAYER_HUD_SWITCH_STORAGE_KEY)).toBe('1');
  });
});

describe('the seat plate', () => {
  it('prints every plate statistic with its name, a whole number and its tone shape', async () => {
    standInEngine('vip');
    render(<Table />);
    await waitForPlate();
    const element = plate()!;
    const stats = [...element.querySelectorAll('.hud-plate__stat')];
    // Each number carries its short name beside it, and the plate prints whole numbers.
    expect(
      stats.map((stat) => [
        stat.querySelector('.hud-plate__label')?.textContent,
        stat.querySelector('.hud-plate__num')?.textContent,
      ])
    ).toEqual([
      ['VPIP', '32'],
      ['PFR', '9'],
      ['3Bet', '7'],
      ['Agg', '41'],
    ]);
    expect(element.querySelector('.hud-plate__row')?.textContent).not.toMatch(/\d\.\d/);
    // A phone prints the first two: the rest carry the class the phone stylesheet hides.
    expect(stats.map((s) => s.classList.contains('hud-plate__stat--wide'))).toEqual([
      false,
      false,
      true,
      true,
    ]);
    // The hand count is not one of the plate's numbers: it has its own element, which the phone
    // stylesheet hides, and it is printed in the sheet.
    // 1,284 is past the engine's band (wave 3): it prints as "500+", never as the exact count.
    expect(element.querySelector('.hud-plate__hands')?.textContent).toBe('500+ Hands');
    // Colour is never the only signal: each number has a shape mark for its tone.
    expect(
      [...element.querySelectorAll('.hud-tone-mark')].map((m) => m.getAttribute('data-tone'))
    ).toEqual(['high', 'low', 'mid', 'mid']);
    expect(element.querySelector('.hud-meter')?.getAttribute('data-confidence')).toBe('3');
    expect(element.querySelectorAll('.hud-meter__light')).toHaveLength(3);
    expect(element.getAttribute('aria-label')).toBe(
      'RiverFox Smarter HUD. Opponent Stats: VPIP 32 Loose, PFR 9 Passive, 3-Bet 7 Normal, Aggression 41 Typical, 500+ Hands Together, Solid Sample. Open Player HUD'
    );
  });

  it('the player sheet layer never buries a toast (stacks below Toast.css 10000 and the portrait lock)', () => {
    const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
    const hudCss = strip(
      readFileSync(join(__dirname, '../../src/components/hud/PlayerHud.css'), 'utf8')
    );
    const toastCss = strip(
      readFileSync(join(__dirname, '../../src/components/common/Toast.css'), 'utf8')
    );
    const lockCss = strip(
      readFileSync(join(__dirname, '../../src/components/table/PortraitLock.css'), 'utf8')
    );
    const sheet = Number(hudCss.match(/\.hud-sheet-layer \{[^}]*z-index: (\d+)/)?.[1]);
    const toast = Number(toastCss.match(/\.toast-container \{[^}]*z-index: (\d+)/)?.[1]);
    const locks = [...lockCss.matchAll(/\.portrait-lock \{[^}]*?z-index: (\d+)/g)].map((m) =>
      Number(m[1])
    );
    expect(sheet).toBe(9600);
    expect(toast).toBe(10000);
    expect(sheet).toBeLessThan(toast);
    expect(locks.length).toBeGreaterThan(0);
    for (const lock of locks) {
      expect(lock).toBeGreaterThan(sheet);
      expect(lock).toBeLessThan(toast);
    }
  });

  it('the phone stylesheet hides the third and fourth numbers and the hand count, and shows them from 600px', () => {
    const css = readFileSync(join(__dirname, '../../src/components/hud/PlayerHud.css'), 'utf8');
    const [phone, wide] = css.split('@media (min-width: 600px)');
    expect(phone).toMatch(/\.hud-plate__stat--wide,\s*\.hud-plate__hands \{\s*display: none;\s*\}/);
    expect(wide).toMatch(/\.hud-plate__stat--wide \{\s*display: inline-flex;/);
    expect(wide).toMatch(/\.hud-plate__hands \{\s*display: block;/);
    // The phone number is at least 11px, and its name is printed beside it. Sizes are N * var(--hud-px),
    // which is exactly N px at the default text size and grows with the phone's setting (wave 3).
    const num = phone.match(
      /\.hud-plate__num \{[^}]*font-size: calc\(([\d.]+) \* var\(--hud-px\)\)/
    );
    const label = phone.match(
      /\.hud-plate__label \{[^}]*font-size: calc\(([\d.]+) \* var\(--hud-px\)\)/
    );
    expect(Number(num?.[1])).toBeGreaterThanOrEqual(11);
    expect(Number(label?.[1])).toBeGreaterThanOrEqual(8);
  });

  it('tries the lane under the name plate first, and never prints a number without its name', () => {
    const source = readFileSync(
      join(__dirname, '../../src/components/hud/HudSeatPlate.tsx'),
      'utf8'
    );
    const orders = [...source.matchAll(/\? \[('lane'[^\]]*)\]\s*: \[('lane'[^\]]*)\]/g)];
    expect(orders).toHaveLength(1);
    const [wide, phone] = [orders[0][1], orders[0][2]].map((list) =>
      list.replace(/[' ]/g, '').split(',')
    );
    expect(wide[0]).toBe('lane');
    expect(phone[0]).toBe('lane');
    // There is no numbers-only place: every place prints each number with its short name.
    expect([...wide, ...phone]).not.toContain('inboardSlim');
    expect(source).not.toMatch(/dataset\.slim/);
    const css = readFileSync(join(__dirname, '../../src/components/hud/PlayerHud.css'), 'utf8');
    expect(css).not.toMatch(/\.hud-plate__label \{\s*display: none;/);
    expect(css).not.toMatch(/data-slim/);
    expect(css).toMatch(
      /\.hud-plate\[data-dock='none'\] \{\s*visibility: hidden;\s*pointer-events: none;/
    );
  });

  it('draws one plate: none for the viewer and none for a seat the packet does not hold', async () => {
    standInEngine('vip');
    render(
      <HudHarness>
        <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
        <HudSeatPlate playerId={VIEWER_ID} playerName="Me" />
        <HudSeatPlate playerId="someone-new" playerName="NewSeat" />
      </HudHarness>
    );
    await waitForPlate();
    expect(document.querySelectorAll('.hud-plate')).toHaveLength(1);
  });

  it('renders nothing outside a provider', () => {
    standInEngine('vip');
    const { container } = render(<HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />);
    expect(container.innerHTML).toBe('');
  });
});

describe('the table key', () => {
  it('is one painted tile that switches the plates off and on in one tap, and remembers the choice', async () => {
    standInEngine('vip');
    render(<Table />);
    await waitForPlate();
    expect(document.querySelectorAll('.hud-key')).toHaveLength(1);
    const key = screen.getByRole('button', { name: 'Smarter HUD On' });
    expect(key).toHaveAttribute('aria-pressed', 'true');
    expect(key.querySelector('img')?.getAttribute('src')).toMatch(
      /hud-key-on-(black|blue)-v1\.webp$/
    );
    fireEvent.click(key);
    expect(plate()).toBeNull();
    expect(localStorage.getItem(PLAYER_HUD_SWITCH_STORAGE_KEY)).toBe('0');
    const off = screen.getByRole('button', { name: 'Smarter HUD Off' });
    expect(off).toHaveAttribute('aria-pressed', 'false');
    expect(off).not.toHaveAttribute('data-on');
    expect(off.getAttribute('data-state')).toBe('off');
    expect(off.querySelector('img')?.getAttribute('src')).toMatch(/hud-key-off-/);
    // No panel opened: the tile is the switch.
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(off);
    expect(plate()).not.toBeNull();
    expect(document.querySelector('.hud-key')).toHaveAttribute('data-on');
  });

  it('prints the trial count beside the tile', async () => {
    standInEngine('trial', { trialHandsLeft: 12 });
    render(<Table />);
    await waitForPlate();
    // The one-time hint stands first; the trial count takes its place once it goes.
    // The hint opens in an effect after the plates show; on a loaded CI worker that can land a tick after the plate.
    await waitFor(() => expect(document.querySelector('.hud-hint')).not.toBeNull());
    fireEvent.click(document.querySelector('.hud-hint')!);
    expect(document.querySelector('.hud-key__trial')?.textContent).toBe('Trial: 12 Hands Left');
    expect(document.querySelector('.hud-key')?.getAttribute('data-state')).toBe('on');
    expect(
      screen.getByRole('button', { name: 'Smarter HUD On. Trial: 12 Hands Left' })
    ).toHaveAttribute('aria-pressed', 'true');
    expect(hudTrialLine(1)).toBe('Trial: 1 Hand Left');
  });

  it('a trial with no hands left still draws the plates and says it is the last hand', async () => {
    standInEngine('trial', { trialHandsLeft: 0 });
    render(<Table />);
    await waitForPlate();
    expect(screen.getByRole('button', { name: 'Smarter HUD On. Trial: Last Hand' })).toBeTruthy();
    expect(hudTrialLine(0)).toBe('Trial: Last Hand');
  });

  it('is one key for a locked viewer, and that key is not a switch', async () => {
    standInEngine('locked');
    render(<Table />);
    await waitFor(() => expect(document.querySelector('.hud-key')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(document.querySelectorAll('.hud-key')).toHaveLength(1);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(
      screen.getByRole('button', {
        name: 'Smarter HUD, A VIP Feature. Open My Stats And VIP Membership',
      })
    ).toHaveAttribute('aria-haspopup', 'dialog');
    expect(document.querySelector('.hud-key')?.getAttribute('data-state')).toBe('vip');
    expect(document.querySelector('.hud-key__img')?.getAttribute('src')).toMatch(/hud-key-vip-/);
  });

  it('a locked viewer reaches My Stats, their own free numbers, and no opponent number', async () => {
    const engine = standInEngine('locked');
    render(<Table />);
    await waitFor(() => expect(document.querySelector('.hud-key')).not.toBeNull(), {
      timeout: 3000,
    });
    fireEvent.click(document.querySelector('.hud-key')!);
    const panel = screen.getByRole('dialog', { name: 'Smarter HUD' });
    // The panel prints no figure and no price: the membership sheet carries its own.
    expect(panel.textContent ?? '').not.toMatch(/\d/);
    expect(screen.getByRole('button', { name: 'See VIP Membership' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'My Stats' }));
    expect(await screen.findByRole('heading', { name: 'My Stats' })).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.hud-tile')).not.toBeNull());
    expect(engine.calls.filter((call) => call.path === '/hud/me')).toEqual([
      { path: '/hud/me', body: { format: 'cash', family: 'nlh' } },
    ]);
    expect(engine.calls.some((call) => call.path === '/hud/player')).toBe(false);
    expect(document.querySelector('.hud-plate')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('dialog', { name: 'Smarter HUD' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close Smarter HUD' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the plate choice', () => {
  afterEach(() => localStorage.removeItem(PLAYER_HUD_PLATE_STORAGE_KEY));

  it('mirrors the engine allow-list per family and format', () => {
    expect(playerHudPlateAllowed('nlh', 'cash')).toHaveLength(14);
    expect(playerHudPlateAllowed('plo5', 'spin')).toEqual(
      expect.arrayContaining(['shove', 'callShove', 'restealShove', 'foldBbToRaise', 'wsd'])
    );
    expect(playerHudPlateAllowed('plo4', 'tournament')).toHaveLength(18);
    expect(playerHudPlateAllowed('short_deck', 'cash')).toEqual([
      'vpip',
      'pfr',
      'threeBet',
      'foldTo3Bet',
    ]);
    expect(playerHudPlateAllowed('flo8', 'sng')).toHaveLength(8);
    expect(playerHudPlateAllowed('nlh', 'cash')).not.toContain('shove');
    expect(playerHudPlateAllowed('somethingNew', 'cash')).toEqual([]);
  });

  it('trims a stale choice to what the game serves, and sends none for the default', () => {
    writePlayerHudPlateChoice('cash', ['af', 'wsd', 'shove', 'vpip', 'pfr']);
    expect(readPlayerHudPlateChoice('cash')).toEqual(['af', 'wsd', 'shove', 'vpip']);
    expect(playerHudPlatePayload('nlh', 'cash')).toEqual(['af', 'wsd', 'vpip']);
    expect(playerHudPlatePayload('plo6', 'cash')).toEqual(['vpip']);
    expect(playerHudPlatePayload('nlh', 'tournament')).toBeUndefined();
    expect(playerHudPlatePayload('somethingNew', 'cash')).toBeUndefined();
  });

  it('sends the choice with the table read; a 400 forgets it and asks once for the default', async () => {
    const base = standInEngine('vip').deps;
    const bodies: Record<string, unknown>[] = [];
    let forgot = 0;
    const deps = {
      ...base,
      fetchImpl: async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        return body.plate
          ? new Response(JSON.stringify({ error: 'Bad Plate' }), { status: 400 })
          : new Response(JSON.stringify(tablePacket('vip')), { status: 200 });
      },
    };
    const result = await fetchPlayerHudTable(TABLE_ID, deps, {
      plate: ['af', 'wsd'],
      onPlateRefused: () => {
        forgot += 1;
      },
    });
    expect(result.status).toBe('ok');
    expect(forgot).toBe(1);
    expect(bodies).toEqual([{ tableId: TABLE_ID, plate: ['af', 'wsd'] }, { tableId: TABLE_ID }]);
  });

  it('the picker stores up to four in the order picked and the next table read carries them', async () => {
    const engine = standInEngine('vip');
    render(<Table />);
    await waitForPlate();
    // The plate choice lives in My Stats, one tap from any opponent's sheet (2026-12-07).
    fireEvent.click(plate()!);
    fireEvent.click(await screen.findByRole('button', { name: 'My Stats' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Plate Stats' }));
    expect(screen.getByRole('dialog', { name: 'Choose Plate Stats' })).toBeTruthy();
    for (const name of ['Won At SD', 'Aggression', 'VPIP', 'PFR']) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`${name}$`) }));
    }
    expect(readPlayerHudPlateChoice('cash')).toEqual(['wsd', 'af', 'vpip', 'pfr']);
    // Four picked: the rest wait until one is let go.
    expect(screen.getByRole('button', { name: /^3-Bet$/ })).toBeDisabled();
    await waitFor(
      () =>
        expect(engine.calls.filter((call) => call.path === '/hud/table').at(-1)?.body).toEqual({
          tableId: TABLE_ID,
          plate: ['wsd', 'af', 'vpip', 'pfr'],
        }),
      { timeout: 6000 }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use Standard' }));
    expect(localStorage.getItem(PLAYER_HUD_PLATE_STORAGE_KEY)).toBeNull();
  }, 10000);

  it("the engine's 403 refusals mean no HUD at that table, quietly", async () => {
    for (const body of ['Only Seated Players Can See This', 'HUD Is Off At This Table']) {
      __resetPlayerHudForTests();
      const deps = {
        ...standInEngine('vip').deps,
        now: () => 9_000,
        fetchImpl: async () => new Response(JSON.stringify({ error: body }), { status: 403 }),
      };
      expect((await fetchPlayerHudTable(TABLE_ID, deps)).status).toBe('unavailable');
      expect(playerHudIsBackedOff(TABLE_ID, 9_000)).toBe(true);
    }
    __resetPlayerHudForTests();
    const other = {
      ...standInEngine('vip').deps,
      fetchImpl: async () => new Response('{"error":"Forbidden"}', { status: 403 }),
    };
    expect((await fetchPlayerHudTable(TABLE_ID, other)).status).toBe('unknown');
  });
});

describe('the first-time hint', () => {
  const hint = () => document.querySelector<HTMLButtonElement>('.hud-hint');

  it('shows once per device, the first time plates are seen, and a tap dismisses it', async () => {
    standInEngine('vip');
    const first = render(<Table />);
    await waitForPlate();
    await waitFor(() => expect(hint()).not.toBeNull());
    expect(hint()!.textContent).toBe(HUD_FIRST_HINT);
    expect(HUD_FIRST_HINT).toBe("Tap A Player's Numbers For More");
    expect(localStorage.getItem(PLAYER_HUD_HINT_STORAGE_KEY)).toBe('1');
    fireEvent.click(hint()!);
    expect(hint()).toBeNull();
    first.unmount();
    // The same device, another table: never again.
    __resetPlayerHudForTests();
    standInEngine('vip');
    render(<Table />);
    await waitForPlate();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hint()).toBeNull();
  });

  it('goes when a plate is opened', async () => {
    standInEngine('vip');
    render(<Table />);
    await waitForPlate();
    await waitFor(() => expect(hint()).not.toBeNull());
    fireEvent.click(plate()!);
    await waitFor(() => expect(hint()).toBeNull());
  });

  it('is never shown to a locked viewer, and does not use up the one showing', async () => {
    standInEngine('locked');
    render(<Table />);
    await waitFor(() => expect(document.querySelector('.hud-key')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(hint()).toBeNull();
    expect(localStorage.getItem(PLAYER_HUD_HINT_STORAGE_KEY)).toBeNull();
  });
});

describe('the player sheet', () => {
  const openSheet = async () => {
    const engine = standInEngine('vip');
    render(<Table />);
    await waitForPlate();
    fireEvent.click(plate()!);
    await waitFor(() => expect(document.querySelector('.hud-tile')).not.toBeNull(), {
      timeout: 3000,
    });
    return engine;
  };

  it('opens from the plate with four tabs and asks for that one player once', async () => {
    const engine = await openSheet();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Preflop',
      'Postflop',
      'Showdown',
      'Notes',
    ]);
    expect(engine.calls.filter((call) => call.path === '/hud/player')).toEqual([
      { path: '/hud/player', body: { tableId: TABLE_ID, userId: OPPONENT_ID } },
    ]);
    // Every number has its label and its sample size.
    const tile = document.querySelector('.hud-tile')!;
    expect(tile.querySelector('.hud-tile__label')?.textContent).toBe('VPIP');
    expect(tile.querySelector('.hud-tile__value')?.textContent).toBe('32.1%');
    // Past the engine's per-statistic band (wave 3): "200+", never the exact count.
    expect(tile.querySelector('.hud-tile__chances')?.textContent).toBe('200+ Chances');
    // The shared range table names the band (hudStatRanges.ts): VPIP 32.1 is above 32, Loose.
    expect(tile.querySelector('.hud-tile__tone')?.textContent).toBe('Loose');
    // The position group is filed under Preflop, with its own title.
    expect(screen.getByRole('heading', { name: 'Position' })).toBeTruthy();
  });

  it('moves between tabs', async () => {
    await openSheet();
    fireEvent.click(screen.getByRole('tab', { name: 'Postflop' }));
    expect(screen.getByText('Flop C-Bet')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Showdown' }));
    expect(screen.getByText('Went To Showdown')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Showdown' })).toHaveAttribute('aria-selected', 'true');
  });

  it('the chrome "?" explains each number in one sentence', async () => {
    await openSheet();
    const help = screen.getByRole('button', { name: 'Show What Each Number Means' });
    expect(help.querySelector('img')?.getAttribute('src')).toContain('images/header-help-v4.png');
    fireEvent.click(help);
    expect(screen.getByTestId('hud-help').textContent).toContain(
      'How Often This Player Chooses To Put Chips In The Pot Before The Flop.'
    );
    expect(document.querySelector('.hud-tile')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hide What Each Number Means' }));
    expect(document.querySelector('.hud-tile')).not.toBeNull();
  });

  it('the Notes tab reads and saves through PlayerNotesService', async () => {
    const save = vi.spyOn(playerNotesService, 'saveNote').mockResolvedValue(undefined as never);
    await openSheet();
    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    const text = (await screen.findByLabelText(
      'Your Private Note On RiverFox'
    )) as HTMLTextAreaElement;
    expect(playerNotesService.getNote).toHaveBeenCalledWith(VIEWER_ID, OPPONENT_ID);
    expect(text.value).toBe('Calls Wide');
    expect(screen.getByRole('radio', { name: 'Orange' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: 'Loose' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(text, { target: { value: 'Folds To River Bets' } });
    fireEvent.click(screen.getByRole('button', { name: 'Calls Too Much' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Note' }));
    await waitFor(() => expect(screen.getByText('Note Saved')).toBeTruthy());
    expect(save).toHaveBeenCalledWith(VIEWER_ID, OPPONENT_ID, {
      text: 'Folds To River Bets',
      tags: ['Loose', 'Calls Too Much'],
      colorLabel: 'orange',
    });
  });

  it('never saves over a note it could not read', async () => {
    vi.mocked(playerNotesService.getNote).mockRejectedValue(new Error('read failed'));
    const save = vi.spyOn(playerNotesService, 'saveNote').mockResolvedValue(undefined as never);
    await openSheet();
    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    expect(await screen.findByText('Your Note Could Not Be Loaded')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save Note' })).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it('closes on the X and on Escape', async () => {
    await openSheet();
    fireEvent.click(screen.getByRole('button', { name: 'Close Player HUD' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(plate()!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeNull());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('prints nothing from an in-depth packet the engine marked locked', async () => {
    standInEngine('vip', { playerAccess: 'locked' });
    render(<Table />);
    await waitForPlate();
    fireEvent.click(plate()!);
    expect(await screen.findByText('These Numbers Could Not Be Loaded')).toBeTruthy();
    expect(document.querySelector('.hud-tile')).toBeNull();
  });

  it('closes portaled player sheets and HUD key panels when a multi-table tab goes inactive', async () => {
    standInEngine('vip');
    const { rerender } = render(
      <HudHarness active>
        <div className="seat">
          <div className="seat__info">RiverFox</div>
          <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
        </div>
        <PlayerHudDock />
      </HudHarness>
    );
    await waitForPlate();
    fireEvent.click(plate()!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeNull());

    // Switching away to another table tab closes the portaled player sheet immediately.
    rerender(
      <HudHarness active={false}>
        <div className="seat">
          <div className="seat__info">RiverFox</div>
          <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
        </div>
        <PlayerHudDock />
      </HudHarness>
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    // Re-focusing the tab: the HUD tile is a one-tap switch (2026-12-07) and opens no panel to strand.
    rerender(
      <HudHarness active>
        <div className="seat">
          <div className="seat__info">RiverFox</div>
          <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
        </div>
        <PlayerHudDock />
      </HudHarness>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Smarter HUD On' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Smarter HUD Off' }));
    rerender(
      <HudHarness active={false}>
        <div className="seat">
          <div className="seat__info">RiverFox</div>
          <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
        </div>
        <PlayerHudDock />
      </HudHarness>
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a saved-note indicator dot on the Notes tab and clears it when the note is removed', async () => {
    await openSheet();
    await waitFor(() => expect(screen.queryByTestId('hud-notes-dot')).not.toBeNull());
    act(() => {
      playerNotesService.notifyChanged({
        userId: VIEWER_ID,
        targetUserId: OPPONENT_ID,
        hasNote: false,
      });
    });
    expect(screen.queryByTestId('hud-notes-dot')).toBeNull();
  });

  it('My Stats is one key away and shows the same board without a Notes tab', async () => {
    const engine = await openSheet();
    fireEvent.click(screen.getByRole('button', { name: 'My Stats' }));
    expect(await screen.findByRole('heading', { name: 'My Stats' })).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.hud-tile')).not.toBeNull());
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Preflop',
      'Postflop',
      'Showdown',
    ]);
    expect(engine.calls.filter((call) => call.path === '/hud/me')).toEqual([
      { path: '/hud/me', body: { format: 'cash', family: 'nlh' } },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Back To RiverFox' }));
    expect(await screen.findByRole('heading', { name: 'RiverFox' })).toBeTruthy();
  });
});

describe('My Stats on its own', () => {
  it('says the numbers are not available while the engine answers 404', async () => {
    standInEngine(null);
    render(<HudMyStats viewerId={VIEWER_ID} format="cash" onClose={() => undefined} />);
    expect(await screen.findByText('Your Numbers Are Not Available Yet')).toBeTruthy();
    expect(document.querySelector('.hud-tile')).toBeNull();
  });
});

describe('words and figures', () => {
  it('a rate keeps one decimal, a count is never abbreviated, and nothing is advice', () => {
    expect(hudRate(32)).toBe('32.0');
    expect(hudRate(null)).toBe('--');
    expect(hudCount(126480)).toBe('126,480');
    const sentences = playerPacket().groups.flatMap((group) => group.stats.map(hudExplain));
    for (const sentence of sentences) {
      expect(sentence).not.toMatch(/—/);
      expect(sentence).not.toMatch(/\b(should|you ought|try to|exploit|recommend)\b/i);
    }
  });

  it('files every engine group under one of the three stat tabs, in reading order', () => {
    const stats = playerPacket().groups[0].stats;
    const groups = [
      ...playerPacket().groups,
      { id: 'shortStack', label: 'Short Stack', stats },
      { id: 'versusYou', label: 'Versus You', stats },
      { id: 'somethingNew', label: 'Something New', stats },
      { id: 'emptyOne', label: 'Empty One', stats: [] },
    ];
    // Short Stack reads with Preflop, before Position.
    expect(hudGroupsForTab(groups, 'preflop').map((g) => g.id)).toEqual([
      'preflop',
      'shortStack',
      'position',
    ]);
    expect(hudGroupsForTab(groups, 'postflop').map((g) => g.id)).toEqual(['postflop']);
    // Versus You leads Showdown; a group this client has not met is kept, under the last stat tab.
    const showdown = hudGroupsForTab(groups, 'showdown');
    expect(showdown.map((g) => g.id)).toEqual(['versusYou', 'showdown', 'somethingNew']);
    // Only a group that leads its own tab goes without a title.
    expect(showdown.map((g, i) => hudGroupNeedsTitle(g, i, 'showdown'))).toEqual([
      true,
      true,
      true,
    ]);
    const preflop = hudGroupsForTab(groups, 'preflop');
    expect(preflop.map((g, i) => hudGroupNeedsTitle(g, i, 'preflop'))).toEqual([false, true, true]);
    expect(hudGroupLabel({ id: 'somethingNew', label: 'Something New' })).toBe('Something New');
  });

  it('the client names every statistic it knows, whatever label the engine sent', () => {
    // The engine's short label for this one carried a dollar sign; no player reads it.
    expect(hudStatLabel({ id: 'wsd', label: 'W$SD' })).toBe('Won At SD');
    expect(hudPlateLabel({ id: 'wsd', label: 'W$SD' })).toBe('WSD');
    expect(hudStatLabel({ id: 'foldTo3Bet', label: 'F3B' })).toBe('Fold To 3-Bet');
    expect(hudStatLabel({ id: 'af', label: 'Agg' })).toBe('Aggression');
    expect(hudPlateLabel({ id: 'af', label: 'Aggression' })).toBe('Agg');
    // A statistic this client has not met prints the engine's label, without the sign or the dash.
    expect(hudStatLabel({ id: 'vpipBTN', label: 'VPIP Button' })).toBe('VPIP Button');
    expect(hudStatLabel({ id: 'brandNew', label: 'Won $ \u2014 Later' })).toBe('Won - Later');
    expect(hudExplain({ id: 'brandNew', label: 'W$X' })).not.toMatch(/[$\u2014]/);
    const ids = [
      'vpip',
      'pfr',
      'threeBet',
      'foldTo3Bet',
      'fourBet',
      'open',
      'limp',
      'coldCall',
      'blindFoldToRaise',
      'af',
      'cbetFlop',
      'barrelTurn',
      'barrelRiver',
      'foldToCbetFlop',
      'callCbetFlop',
      'raiseCbetFlop',
      'wtsd',
      'wsd',
      'shove',
      'callShove',
      'restealShove',
      'foldBbToRaise',
      'vsHands',
      'vsThreeBet',
      'vsFoldTo3Bet',
      'vsCbet',
      'vsFoldToCbet',
      'vsShowdownWon',
      'vsShowdownLost',
    ];
    for (const id of ids) {
      const label = hudStatLabel({ id, label: '$ENGINE$' });
      expect(label, id).not.toMatch(/[$\u2014]/);
      expect(label, id).not.toBe('ENGINE');
      // Title Case: every word starts with a capital or a digit.
      for (const word of label.split(' ')) expect(word, `${id}: ${label}`).toMatch(/^[A-Z0-9]/);
      expect(hudExplain({ id, label: 'x' }), id).not.toMatch(/Did This When They Had The Chance/);
    }
  });

  it('the plate prints whole numbers and the sheet prints the typical figure when there is one', () => {
    expect(hudWhole(41.6)).toBe('42');
    expect(hudWhole(9.4)).toBe('9');
    expect(hudWhole(null)).toBe('--');
    expect(hudTypicalLine(24)).toBe('Typical 24.0%');
    expect(hudTypicalLine(null)).toBe('');
    expect(hudTypicalLine(undefined)).toBe('');
  });
});

describe('the stat board', () => {
  const stat = (over: Record<string, unknown>) => ({
    id: 'vpip',
    label: 'VPIP',
    pct: 41.6,
    n: 912,
    tone: 'high' as const,
    trend: null,
    ...over,
  });
  const board = (groups: { id: string; label: string; stats: ReturnType<typeof stat>[] }[]) =>
    render(
      <HudStatBoard packet={{ ...playerPacket(), groups }} helpOpen={false} initialTab="showdown" />
    );

  it('prints "Typical" beside the tone word when the engine sent the middle, and nothing when it did not', () => {
    board([
      {
        id: 'showdown',
        label: 'Showdown',
        stats: [
          stat({ id: 'wtsd', label: 'WTSD', pct: 22.8, tone: 'low', mid: 27 }),
          stat({ id: 'wsd', label: 'W$SD', pct: 51.2, tone: 'mid', mid: 51 }),
          stat({ id: 'af', label: 'Agg', pct: 44, tone: 'high' }),
          stat({ id: 'limp', label: 'Limp', pct: 3, tone: 'low', mid: null }),
        ],
      },
    ]);
    const tiles = [...document.querySelectorAll('.hud-tile')];
    expect(tiles.map((tile) => tile.querySelector('.hud-tile__label')?.textContent)).toEqual([
      'Went To Showdown',
      'Won At SD',
      'Aggression',
      'Limp',
    ]);
    // Went To Showdown is in the shared range table: 22.8 sits in its normal band, whatever the engine's
    // tone, and the population middle still prints beside it.
    expect(tiles[0].querySelector('.hud-tile__tone')?.textContent).toBe('Normal');
    expect(tiles[0].querySelector('.hud-tile__typical')?.textContent).toBe('Typical 27.0%');
    // A typical rate says the word once.
    expect(tiles[1].querySelector('.hud-tile__meta')?.textContent).toBe('Typical 51.0%');
    expect(tiles[2].querySelector('.hud-tile__meta')?.textContent).toBe('High');
    expect(tiles[2].querySelector('.hud-tile__typical')).toBeNull();
    expect(tiles[3].querySelector('.hud-tile__typical')).toBeNull();
    expect(document.body.textContent).not.toContain('$');
  });

  it('prints Versus You at the top of Showdown, with the hands together as a count', () => {
    board([
      {
        id: 'showdown',
        label: 'Showdown',
        stats: [stat({ id: 'wtsd', label: 'WTSD', pct: 22.8, tone: 'low' })],
      },
      {
        id: 'versusYou',
        label: 'Versus You',
        stats: [
          stat({ id: 'vsHands', label: 'Hands Together', pct: null, n: 352, tone: null }),
          stat({ id: 'vsThreeBet', label: '3-Bet Your Open', pct: 4.7, n: 32, tone: 'mid' }),
        ],
      },
      {
        id: 'somethingNew',
        label: 'Something New',
        stats: [stat({ id: 'brandNew', label: 'Brand New', pct: 12, tone: null })],
      },
    ]);
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Versus You',
      'Showdown',
      'Something New',
    ]);
    const count = document.querySelector('.hud-tile--count')!;
    expect(count.querySelector('.hud-tile__label')?.textContent).toBe('Hands Together');
    expect(count.querySelector('.hud-tile__value')?.textContent).toBe('200+');
    expect(count.textContent).not.toMatch(/%|Chances/);
    expect(screen.getByText('Brand New')).toBeTruthy();
  });

  it('the reader accepts a statistic with or without the middle, and refuses a malformed one', () => {
    const packet = playerPacket();
    const withMid = {
      ...packet,
      groups: [
        { id: 'preflop', label: 'Preflop', stats: [stat({ mid: 25 }), stat({ mid: null })] },
      ],
    };
    expect(isPlayerHudPlayerPacket(withMid)).toBe(true);
    expect(isPlayerHudPlayerPacket(packet)).toBe(true);
    const bad = {
      ...packet,
      groups: [{ id: 'preflop', label: 'Preflop', stats: [stat({ mid: 'about a quarter' })] }],
    };
    expect(isPlayerHudPlayerPacket(bad)).toBe(false);
  });
});
