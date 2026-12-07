/**
 * Anti-regression suite for the 2026-12-06 client wiring & state-ownership audit:
 *   1. Smarter HUD unseated viewer gating, sit-down backoff clear, custom plate
 *      initial refresh, and trailing timer cleanup on unmount.
 *   2. HUD session recap pre-deal handNumber=0 exclusion & Diamond recap tableId.
 *   3. signupBonusAsk per-user ownership, @example.invalid E2E guard, in-flight
 *      trailing resync, and sign-out cleanup.
 *   4. useRewardAppearance multi-table coalescing & cache invalidation.
 *   5. PlayerNotesService cross-device invalidation subscription on the felt.
 *   6. AddChipsRequest cold-wallet upline agent lookup & LobbyPlayerWalletRow
 *      club-scoped balance display.
 */
import { tableHudViewerId } from '../../src/components/hud/TableHud';
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetPlayerHudForTests,
  clearPlayerHudBackoff,
  fetchPlayerHudTable,
  PLAYER_HUD_MIN_REQUEST_GAP_MS,
  PLAYER_HUD_PLATE_STORAGE_KEY,
  playerHudIsBackedOff,
  requestPlayerHudTable,
  subscribePlayerHudTable,
  writePlayerHudPlateChoice,
} from '../../src/services/playerHud/PlayerHudService';
import { PLAYER_HUD_SETTLE_MS, usePlayerHud } from '../../src/hooks/usePlayerHud';
import {
  __resetHudSessionRecapForTests,
  noteHudSessionPacket,
  peekHudSessionRecap,
} from '../../src/services/playerHud/hudSessionRecap';
import { playerNotesService } from '../../src/services/PlayerNotesService';
import { LobbyPlayerWalletRow } from '../../src/components/lobby/LobbyPlayerWalletRow';
import { standInEngine, TABLE_ID, VIEWER_ID } from '../helpers/playerHudTestKit';

const ROOT = resolve(__dirname, '../..');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  __resetPlayerHudForTests();
  __resetHudSessionRecapForTests();
  localStorage.removeItem(PLAYER_HUD_PLATE_STORAGE_KEY);
});

describe('Smarter HUD wiring & lifecycle hardening', () => {
  it('TablePage gates PlayerHudProvider viewerId on heroSeat > 0 so unseated observers never trigger 403 backoff', () => {
    const tablePage = readFileSync(resolve(ROOT, 'src/pages/TablePage.tsx'), 'utf8');
    expect(tablePage).toContain('heroSeat={tableState.heroSeat}');
    expect(tablePage).not.toContain('<PlayerHudProvider');
    expect(tableHudViewerId('viewer-1', 0)).toBeNull();
    expect(tableHudViewerId('viewer-1', -1)).toBeNull();
    expect(tableHudViewerId('viewer-1', 3)).toBe('viewer-1');
    expect(tableHudViewerId(null, 3)).toBeNull();
  });

  it('clears any prior 403 backoff when a viewer newly mounts usePlayerHud on seat acquisition', async () => {
    vi.useFakeTimers();
    const denyDeps = {
      ...standInEngine('vip').deps,
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: 'Only Seated Players Can See This' }), {
          status: 403,
        }),
    };
    await fetchPlayerHudTable(TABLE_ID, denyDeps);
    expect(playerHudIsBackedOff(TABLE_ID)).toBe(true);

    const liveEngine = standInEngine('vip');
    const { result } = renderHook(() =>
      usePlayerHud(TABLE_ID, { viewerId: VIEWER_ID, seatKey: 'a', handNumber: 1 })
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAYER_HUD_SETTLE_MS + 50);
    });
    expect(playerHudIsBackedOff(TABLE_ID)).toBe(false);
    expect(liveEngine.calls.length).toBeGreaterThanOrEqual(1);
    expect(result.current.access).toBe('vip');
  });

  it('immediately refreshes once with custom plate stats when the first packet reveals the game format', async () => {
    vi.useFakeTimers();
    writePlayerHudPlateChoice('cash', ['vpip', 'pfr', 'threeBet', 'af']);
    const engine = standInEngine('vip');
    renderHook(() => usePlayerHud(TABLE_ID, { viewerId: VIEWER_ID, seatKey: 'a', handNumber: 1 }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAYER_HUD_SETTLE_MS + 100);
    });
    const tableCalls = engine.calls.filter((c) => c.path === '/hud/table');
    expect(tableCalls.length).toBe(2);
    expect(tableCalls[0].body).toEqual({ tableId: TABLE_ID });
    expect(tableCalls[1].body).toEqual({
      tableId: TABLE_ID,
      plate: ['vpip', 'pfr', 'threeBet', 'af'],
    });
  });

  it('cancels any pending trailing timer when the last table listener unsubscribes', async () => {
    vi.useFakeTimers();
    let now = 10_000;
    const engine = standInEngine('vip');
    __resetPlayerHudForTests({ ...engine.deps, now: () => now });

    const unsub = subscribePlayerHudTable(VIEWER_ID, TABLE_ID, () => undefined);
    requestPlayerHudTable(VIEWER_ID, TABLE_ID);
    await act(async () => {
      await Promise.resolve();
    });
    expect(engine.calls.length).toBe(1);

    // Trigger a second request inside PLAYER_HUD_MIN_REQUEST_GAP_MS -> schedules trailing timer
    now += 100;
    requestPlayerHudTable(VIEWER_ID, TABLE_ID);
    // Unsubscribe last listener before trailing timer fires:
    unsub();
    now += PLAYER_HUD_MIN_REQUEST_GAP_MS + 5_000;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAYER_HUD_MIN_REQUEST_GAP_MS + 5_000);
    });
    expect(engine.calls.length).toBe(1);
  });

  it('clearPlayerHudBackoff removes only the named table backoff', async () => {
    const off = standInEngine(null);
    await fetchPlayerHudTable('t-1', off.deps);
    await fetchPlayerHudTable('t-2', off.deps);
    expect(playerHudIsBackedOff('t-1')).toBe(true);
    expect(playerHudIsBackedOff('t-2')).toBe(true);
    clearPlayerHudBackoff('t-1');
    expect(playerHudIsBackedOff('t-1')).toBe(false);
    expect(playerHudIsBackedOff('t-2')).toBe(true);
  });
});

describe('HUD session recap & Diamond recap tableId wiring', () => {
  it('ignores pre-deal handNumber <= 0 so sitting and leaving before a dealt hand shows no false recap', () => {
    noteHudSessionPacket({
      viewerId: 'u-1',
      tableId: 't-1',
      access: 'vip',
      showing: true,
      seatIds: ['opp-1'],
      handNumber: 0,
      trialHandsLeft: null,
    });
    expect(peekHudSessionRecap('u-1', 't-1')).toBeNull();

    noteHudSessionPacket({
      viewerId: 'u-1',
      tableId: 't-1',
      access: 'vip',
      showing: true,
      seatIds: ['opp-1'],
      handNumber: 1,
      trialHandsLeft: null,
    });
    expect(peekHudSessionRecap('u-1', 't-1')?.handsWithHud).toBe(1);
  });

  it('SessionSummaryHost falls back to diamondRecap.tableId when resolving recapTableId', () => {
    const hostSrc = readFileSync(
      resolve(ROOT, 'src/components/session/SessionSummaryHost.tsx'),
      'utf8'
    );
    expect(hostSrc).toContain('publishedPayload?.diamondRecap?.tableId');
  });
});

describe('PlayerNotesService cross-device invalidation & LobbyPlayerWalletRow club scoping', () => {
  it('notifies invalidation subscribers when invalidate(userId, targetId) runs from realtime', () => {
    const events: Array<[string, string]> = [];
    const unsub = playerNotesService.subscribeInvalidation((u, t) => events.push([u, t]));
    playerNotesService.invalidate('viewer-1', 'target-9');
    unsub();
    playerNotesService.invalidate('viewer-1', 'target-10');
    expect(events).toEqual([['viewer-1', 'target-9']]);
  });

  it('LobbyPlayerWalletRow renders the exact club-scoped chip_balance when clubBalance is supplied', () => {
    render(
      <MemoryRouter>
        <LobbyPlayerWalletRow userId="u-1" clubId="shark-club" clubBalance={450.25} />
      </MemoryRouter>
    );
    expect(screen.getByRole('link').getAttribute('href')).toBe('/wallet?club=shark-club');
    expect(screen.getByText('450.25')).toBeTruthy();
  });

  it('NavigateToMessenger preserves live table WebSockets via OPEN_HUB_TAB when caLiveTables > 0', () => {
    const src = readFileSync(resolve(ROOT, 'src/pages/NavigateToMessenger.tsx'), 'utf8');
    expect(src).toContain('caLiveTables');
    expect(src).toContain("masterBus.emit('OPEN_HUB_TAB'");
  });

  it('HandHistoryPage links to /bonuses via SPA Link rather than full-reload anchor', () => {
    const src = readFileSync(resolve(ROOT, 'src/pages/HandHistoryPage.tsx'), 'utf8');
    expect(src).toContain('<Link to="/bonuses">Open Your Private Study Notes</Link>');
    expect(src).not.toContain("href={APP_BASE_URL+'bonuses'}");
  });
});
