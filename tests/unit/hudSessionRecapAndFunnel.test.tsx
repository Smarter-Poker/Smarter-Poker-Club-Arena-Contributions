/**
 * The Smarter HUD session recap and conversion funnel (lane 3, 2026-12-05).
 *
 * Pins: the recap record counts only an entitled, switched-on view; the Session Complete card shows the
 * recap only when that record exists, offers VIP only to a trial viewer and sends him to the one VIP
 * purchase flow; the funnel records each one-time step once per account, and a table view or a sheet
 * reaches exactly the steps it should.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocked = vi.hoisted(() => ({ priceLine: null as string | null }));
vi.mock('../../src/hooks/useSessionHandStats', () => ({
  useSessionHandStats: () => ({ stats: null, refresh: vi.fn() }),
}));
vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: (selector: any) => selector({ user: { id: 'owner' }, currentClubId: null }),
}));
vi.mock('../../src/lib/authUtils', () => ({ readLocalSession: () => ({ userId: 'owner' }) }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }));
vi.mock('../../src/components/ads/HouseAdRotator', () => ({ default: () => null }));
vi.mock('../../src/services/TableService', () => ({ tableService: {} }));
vi.mock('../../src/hooks/useVipIntroEligibility', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/hooks/useVipIntroEligibility')>();
  return {
    ...real,
    useVipIntroEligibility: (enabled: boolean) => ({
      eligible: enabled && mocked.priceLine ? true : null,
      reason: null,
      priceLine: enabled ? mocked.priceLine : null,
      reasonLine: null,
    }),
  };
});

import { SessionSummaryHost } from '../../src/components/session/SessionSummaryHost';
import { TournamentRankingHost } from '../../src/components/tournament/TournamentRankingHost';
import { HudSeatPlate } from '../../src/components/hud/HudSeatPlate';
import {
  clearSessionSummary,
  publishSessionSummary,
  type SessionSummaryPayload,
} from '../../src/services/pendingSessionSummary';
import {
  __resetHudSessionRecapForTests,
  endHudSessionRecap,
  HUD_SESSION_GAP_MS,
  moveHudSessionRecap,
  noteHudSessionPacket,
  peekHudSessionRecap,
} from '../../src/services/playerHud/hudSessionRecap';
import {
  __resetHudFunnelForTests,
  hudFunnelDedupeKey,
  hudFunnelStepsForSheet,
  hudFunnelStepsForView,
  recordHudFunnelEvent,
  type HudFunnelRow,
} from '../../src/services/playerHud/hudFunnel';
import {
  __resetPlayerHudForTests,
  PLAYER_HUD_SWITCH_STORAGE_KEY,
  PLAYER_HUD_HINT_STORAGE_KEY,
} from '../../src/services/playerHud/PlayerHudService';
import { VIP_MEMBERSHIP_PURCHASE_PATH } from '../../src/hooks/useVipIntroEligibility';
import { playerNotesService } from '../../src/services/PlayerNotesService';
import { OPPONENT_ID, standInEngine, TABLE_ID } from '../helpers/playerHudTestKit';
import { HudHarness } from '../helpers/PlayerHudTestHarness';

const VIEWER_UUID = '11111111-2222-4333-8444-555555555555';

const view = (over: Partial<Parameters<typeof noteHudSessionPacket>[0]> = {}) => ({
  viewerId: 'owner',
  tableId: 'table',
  access: 'vip' as const,
  showing: true,
  seatIds: ['a', 'b'],
  handNumber: 1,
  trialHandsLeft: null,
  now: 1_000,
  ...over,
});

afterEach(() => {
  cleanup();
  clearSessionSummary();
  vi.restoreAllMocks();
  __resetHudSessionRecapForTests();
  __resetHudFunnelForTests();
  __resetPlayerHudForTests();
  localStorage.removeItem(PLAYER_HUD_SWITCH_STORAGE_KEY);
  localStorage.removeItem(PLAYER_HUD_HINT_STORAGE_KEY);
  mocked.priceLine = null;
});

describe('the session recap record', () => {
  it('counts distinct opponents and hands for an entitled, switched-on view', () => {
    noteHudSessionPacket(view({ handNumber: 1, seatIds: ['a', 'b'] }));
    noteHudSessionPacket(view({ handNumber: 1, seatIds: ['a', 'b'], now: 2_000 }));
    noteHudSessionPacket(view({ handNumber: 2, seatIds: ['b', 'c', 'owner'], now: 3_000 }));
    const recap = peekHudSessionRecap('owner', 'table');
    expect(recap).toMatchObject({ access: 'vip', opponentsTracked: 3, handsWithHud: 2 });
  });

  it('keeps no record for a locked viewer, a switched-off HUD, a guest or no access answer', () => {
    noteHudSessionPacket(view({ access: 'locked' as any }));
    noteHudSessionPacket(view({ showing: false }));
    noteHudSessionPacket(view({ access: null as any }));
    noteHudSessionPacket(view({ viewerId: 'guest' }));
    expect(peekHudSessionRecap('owner', 'table')).toBeNull();
    expect(peekHudSessionRecap('guest', 'table')).toBeNull();
  });

  it('reads nothing before a hand was counted', () => {
    noteHudSessionPacket(view({ handNumber: null }));
    expect(peekHudSessionRecap('owner', 'table')).toBeNull();
  });

  it('starts afresh after a long gap and an old card never ends a newer session', () => {
    noteHudSessionPacket(view({ handNumber: 1 }));
    const old = peekHudSessionRecap('owner', 'table')!;
    noteHudSessionPacket(view({ handNumber: 9, now: 1_000 + HUD_SESSION_GAP_MS + 1 }));
    const fresh = peekHudSessionRecap('owner', 'table')!;
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.handsWithHud).toBe(1);
    endHudSessionRecap(old);
    expect(peekHudSessionRecap('owner', 'table')?.id).toBe(fresh.id);
    endHudSessionRecap(fresh);
    expect(peekHudSessionRecap('owner', 'table')).toBeNull();
  });

  it('is filled by the table provider only while the engine grants access', async () => {
    standInEngine('trial', { trialHandsLeft: 40, viewerId: 'owner' });
    render(
      <HudHarness handNumber={3} viewerId="owner">
        <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
      </HudHarness>
    );
    await waitFor(() => expect(peekHudSessionRecap('owner', TABLE_ID)).not.toBeNull(), {
      timeout: 3000,
    });
    expect(peekHudSessionRecap('owner', TABLE_ID)).toMatchObject({
      access: 'trial',
      trialHandsLeft: 40,
      opponentsTracked: 1,
      handsWithHud: 1,
    });
  });

  it('is never filled for a locked viewer at the table', async () => {
    const engine = standInEngine('locked');
    render(
      <HudHarness handNumber={3} viewerId="owner">
        <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
      </HudHarness>
    );
    await waitFor(() => expect(engine.calls.length).toBeGreaterThan(0), { timeout: 3000 });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(peekHudSessionRecap('owner', TABLE_ID)).toBeNull();
  });

  it('carries opponents and hands across a must-move or table balance without colliding hand numbers', () => {
    noteHudSessionPacket(
      view({ tableId: 'table-a', handNumber: 12, seatIds: ['a', 'b'], now: 1_000 })
    );
    noteHudSessionPacket(
      view({ tableId: 'table-a', handNumber: 13, seatIds: ['b', 'c'], now: 2_000 })
    );
    moveHudSessionRecap('owner', 'table-a', 'table-b', 2_500);
    expect(peekHudSessionRecap('owner', 'table-a')).toBeNull();

    // Destination table also reaches hand #12: keyed by tableId:handNumber so both #12s count!
    noteHudSessionPacket(
      view({
        tableId: 'table-b',
        access: 'trial',
        trialHandsLeft: 8,
        handNumber: 12,
        seatIds: ['c', 'd'],
        now: 3_000,
      })
    );
    expect(peekHudSessionRecap('owner', 'table-b')).toMatchObject({
      access: 'trial',
      trialHandsLeft: 8,
      opponentsTracked: 4,
      handsWithHud: 3,
    });
  });
});

// Each card is a different sitting: an acknowledged cash completion is never shown twice.
let sitting = 0;
const payload = (over: Partial<SessionSummaryPayload> = {}): SessionSummaryPayload => ({
  duration: 600,
  handsPlayed: 12,
  handsWon: 3,
  totalRebuys: 0,
  profitLoss: 40,
  biggestPot: 100,
  peakStack: 240,
  sessionStart: ++sitting,
  ...over,
});

function Where() {
  const location = useLocation();
  return <div data-testid="where">{`${location.pathname}${location.search}`}</div>;
}

function renderHost() {
  return render(
    <MemoryRouter initialEntries={['/lobby']}>
      <SessionSummaryHost />
      <Where />
    </MemoryRouter>
  );
}

describe('the Session Complete card', () => {
  beforeEach(() => clearSessionSummary());

  it('shows no recap to a player the HUD was not on for', () => {
    renderHost();
    act(() => publishSessionSummary(payload({ closeTableId: 'table' })));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.queryByLabelText('Smarter HUD This Session')).toBeNull();
    expect(screen.queryByText('Go VIP')).toBeNull();
  });

  it('shows a VIP the counts and no offer', () => {
    noteHudSessionPacket(view({ handNumber: 1, seatIds: ['a', 'b', 'c'] }));
    noteHudSessionPacket(view({ handNumber: 2, seatIds: ['a'] }));
    renderHost();
    act(() => publishSessionSummary(payload({ closeTableId: 'table' })));
    const block = screen.getByLabelText('Smarter HUD This Session');
    expect(block.textContent).toContain('Opponents Tracked');
    expect(block.textContent).toContain('3');
    expect(block.textContent).toContain('Hands With HUD');
    expect(block.textContent).toContain('2');
    expect(screen.queryByText('Go VIP')).toBeNull();
  });

  it('offers a trial viewer VIP at the server price and goes to the VIP purchase flow', () => {
    mocked.priceLine = 'First Month 1 USD, Then 20 USD Per Month. Cancel Anytime.';
    noteHudSessionPacket(view({ access: 'trial', trialHandsLeft: 0, handNumber: 7 }));
    renderHost();
    act(() => publishSessionSummary(payload({ closeTableId: 'table' })));
    expect(screen.getByText('Free Trial Hands Left')).toBeTruthy();
    expect(
      screen.getByText('Your Free HUD Trial Is Complete. Keep The Smarter HUD With VIP.')
    ).toBeTruthy();
    expect(screen.getByText(mocked.priceLine)).toBeTruthy();
    fireEvent.click(screen.getByText('Go VIP'));
    expect(screen.getByTestId('where').textContent).toBe(VIP_MEMBERSHIP_PURCHASE_PATH);
    expect(screen.queryByRole('dialog')).toBeNull();
    // The card closed: the record is ended and will not show on the next card.
    expect(peekHudSessionRecap('owner', 'table')).toBeNull();
  });

  it('prints no price when the server gave none, and no em dash anywhere in the block', () => {
    noteHudSessionPacket(view({ access: 'trial', trialHandsLeft: 55 }));
    renderHost();
    act(() => publishSessionSummary(payload({ closeTableId: 'table' })));
    const block = screen.getByLabelText('Smarter HUD This Session');
    expect(block.textContent).not.toMatch(/USD|\$|\u2014/);
    expect(block.textContent).toContain('Keep The Smarter HUD After Your Trial With VIP.');
  });

  it('reads the record for the table the player left, not another', () => {
    noteHudSessionPacket(view({ tableId: 'other-table' }));
    renderHost();
    act(() => publishSessionSummary(payload({ closeTableId: 'table' })));
    expect(screen.queryByLabelText('Smarter HUD This Session')).toBeNull();
  });

  it('renders the HUD recap and VIP trial offer on the Tournament Ranking finish card and ends the record on close', async () => {
    await import('../../src/components/tournament/TournamentRankingCard');
    mocked.priceLine = 'First Month 1 USD, Then 20 USD Per Month. Cancel Anytime.';
    noteHudSessionPacket(
      view({
        tableId: 'tourney-table-1',
        access: 'trial',
        trialHandsLeft: 4,
        handNumber: 5,
        seatIds: ['opp-1', 'opp-2'],
      })
    );
    render(
      <MemoryRouter initialEntries={['/tournaments']}>
        <TournamentRankingHost />
        <Where />
      </MemoryRouter>
    );
    act(() =>
      publishSessionSummary(
        payload({
          handStatsTarget: { tableId: 'tourney-table-1', userId: 'owner', asOf: 9_000 },
          tournament: {
            userId: 'owner',
            tournamentId: 'tourney-1',
            finishSequence: 'seq-1',
            name: 'Nightly Spin',
            finishPlace: 2,
            entrants: 3,
            prize: 0,
            bountyWinnings: 0,
            knockouts: 0,
            rebuys: 0,
            addOns: 0,
            isSpin: true,
            formatKind: 'spin',
          },
        })
      )
    );
    const block = await screen.findByLabelText('Smarter HUD This Session');
    expect(block.textContent).toContain('Opponents Tracked2');
    expect(block.textContent).toContain('Hands With HUD1');
    expect(block.textContent).toContain('Free Trial Hands Left4');
    expect(block.textContent).toContain(mocked.priceLine);
    // Opening the full SpadeConsole detail view keeps the recap mounted and intact.
    fireEvent.click(screen.getByRole('button', { name: 'View Session' }));
    expect(screen.getByLabelText('Smarter HUD This Session').textContent).toContain(
      'Free Trial Hands Left4'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Go VIP' }));
    expect(screen.getByTestId('where').textContent).toBe(VIP_MEMBERSHIP_PURCHASE_PATH);
    expect(peekHudSessionRecap('owner', 'tourney-table-1')).toBeNull();
  });
});

describe('the conversion funnel', () => {
  const rows: HudFunnelRow[] = [];
  const insert = vi.fn(async (row: HudFunnelRow) => {
    rows.push(row);
    return null as string | null;
  });
  beforeEach(() => {
    rows.length = 0;
    insert.mockClear();
    __resetHudFunnelForTests(insert);
  });

  it('maps a table view to its steps', () => {
    expect(hudFunnelStepsForView(null, 'trial', 100)).toEqual(['trial_started']);
    expect(hudFunnelStepsForView('trial', 'trial', 0)).toEqual(['trial_completed']);
    expect(hudFunnelStepsForView('trial', 'locked', null)).toEqual(['trial_completed']);
    expect(hudFunnelStepsForView(null, 'locked', null)).toEqual([]);
    expect(hudFunnelStepsForView(null, 'vip', null)).toEqual(['vip_access_seen']);
    expect(hudFunnelStepsForView(null, null, null)).toEqual([]);
    expect(hudFunnelStepsForSheet('vip')).toEqual(['first_sheet_opened', 'vip_sheet_open']);
    expect(hudFunnelStepsForSheet('trial')).toEqual(['first_sheet_opened']);
    expect(hudFunnelStepsForSheet('locked')).toEqual([]);
  });

  it('sends a one-time step once per account and scopes a VIP sheet open to its hand', async () => {
    await recordHudFunnelEvent(VIEWER_UUID, 'trial_started', { access: 'trial' });
    await recordHudFunnelEvent(VIEWER_UUID, 'trial_started', { access: 'trial' });
    await recordHudFunnelEvent(VIEWER_UUID, 'vip_sheet_open', { tableId: TABLE_ID, handNumber: 4 });
    await recordHudFunnelEvent(VIEWER_UUID, 'vip_sheet_open', { tableId: TABLE_ID, handNumber: 4 });
    await recordHudFunnelEvent(VIEWER_UUID, 'vip_sheet_open', { tableId: TABLE_ID, handNumber: 5 });
    expect(rows.map((row) => row.dedupe_key)).toEqual([
      'trial_started',
      `vip_sheet_open:${TABLE_ID}:4`,
      `vip_sheet_open:${TABLE_ID}:5`,
    ]);
    expect(rows[0]).toMatchObject({ user_id: VIEWER_UUID, access: 'trial', table_id: null });
    expect(hudFunnelDedupeKey('trial_completed', { tableId: TABLE_ID })).toBe('trial_completed');
  });

  it('records nothing for a signed-out or malformed viewer', async () => {
    await recordHudFunnelEvent(null, 'trial_started');
    await recordHudFunnelEvent('guest', 'trial_started');
    expect(insert).not.toHaveBeenCalled();
  });

  it('keeps a duplicate as recorded and lets a failed write be sent again', async () => {
    insert.mockResolvedValueOnce('23505');
    await recordHudFunnelEvent(VIEWER_UUID, 'vip_access_seen', { access: 'vip' });
    await recordHudFunnelEvent(VIEWER_UUID, 'vip_access_seen', { access: 'vip' });
    expect(insert).toHaveBeenCalledTimes(1);
    insert.mockResolvedValueOnce('error');
    await recordHudFunnelEvent(VIEWER_UUID, 'first_sheet_opened', { access: 'vip' });
    await recordHudFunnelEvent(VIEWER_UUID, 'first_sheet_opened', { access: 'vip' });
    expect(insert).toHaveBeenCalledTimes(3);
  });

  it('the table provider records the trial start, and a VIP sheet open records its steps', async () => {
    vi.spyOn(playerNotesService, 'getNote').mockResolvedValue({
      note: '',
      color: '#f97316',
      tags: [],
      handsPlayed: 0,
      lastSeen: null,
    });
    standInEngine('trial', { trialHandsLeft: 30, viewerId: VIEWER_UUID });
    const first = render(
      <HudHarness handNumber={1} viewerId={VIEWER_UUID}>
        <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
      </HudHarness>
    );
    await waitFor(() => expect(rows.map((row) => row.event)).toContain('trial_started'), {
      timeout: 3000,
    });
    first.unmount();

    standInEngine('vip', { playerAccess: 'vip', viewerId: VIEWER_UUID });
    render(
      <HudHarness handNumber={2} viewerId={VIEWER_UUID}>
        <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
      </HudHarness>
    );
    await waitFor(() => expect(rows.map((row) => row.event)).toContain('vip_access_seen'), {
      timeout: 3000,
    });
    const plate = await waitFor(
      () => {
        const found = document.querySelector<HTMLButtonElement>('.hud-plate');
        expect(found).not.toBeNull();
        return found!;
      },
      { timeout: 3000 }
    );
    fireEvent.click(plate);
    await waitFor(() => expect(rows.map((row) => row.event)).toContain('vip_sheet_open'));
    expect(rows.filter((row) => row.event === 'first_sheet_opened')).toHaveLength(1);
    expect(rows.find((row) => row.event === 'vip_sheet_open')?.dedupe_key).toBe(
      `vip_sheet_open:${TABLE_ID}:2`
    );
  });

  it('never burns trial_started when sitting alone at 1/9 or with HUD switched off, and still records trial_completed on lock', async () => {
    // 1. Sitting alone (empty seats map): trial_started must NOT fire.
    const emptyPacket = {
      opponentSampleScope: 'shared_dealt_hands',
      viewerId: VIEWER_UUID,
      v: 1 as const,
      tableId: TABLE_ID,
      family: 'nlh',
      format: 'cash' as const,
      access: 'trial' as const,
      trialHandsLeft: 25,
      seats: {},
    };
    const base = standInEngine('trial', { trialHandsLeft: 25 }).deps;
    let calls = 0;
    __resetPlayerHudForTests({
      ...base,
      fetchImpl: async () => {
        calls += 1;
        return new Response(JSON.stringify(emptyPacket), { status: 200 });
      },
    });
    const alone = render(
      <HudHarness handNumber={1} viewerId={VIEWER_UUID}>
        <div />
      </HudHarness>
    );
    await waitFor(() => expect(calls).toBeGreaterThan(0));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 40)));
    expect(rows).toEqual([]);
    alone.unmount();

    // 2. HUD switched off at an occupied table: trial_started must NOT fire.
    localStorage.setItem(PLAYER_HUD_SWITCH_STORAGE_KEY, '0');
    const offEngine = standInEngine('trial', { trialHandsLeft: 25, viewerId: VIEWER_UUID });
    const switchedOff = render(
      <HudHarness handNumber={1} viewerId={VIEWER_UUID}>
        <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
      </HudHarness>
    );
    await waitFor(() => expect(offEngine.calls.length).toBeGreaterThan(0));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 40)));
    expect(rows).toEqual([]);
    switchedOff.unmount();
    localStorage.removeItem(PLAYER_HUD_SWITCH_STORAGE_KEY);

    // 3. Plates visible -> records trial_started; subsequent 'locked' response -> records trial_completed.
    let currentAccess: 'trial' | 'locked' = 'trial';
    __resetPlayerHudForTests({
      ...base,
      fetchImpl: async () =>
        new Response(
          JSON.stringify(
            currentAccess === 'trial'
              ? {
                  ...emptyPacket,
                  seats: {
                    [OPPONENT_ID]: {
                      hands: 80,
                      confidence: 2,
                      plate: [
                        { id: 'vpip', label: 'VPIP', pct: 28, n: 80, tone: 'mid', trend: null },
                      ],
                    },
                  },
                }
              : { ...emptyPacket, access: 'locked', trialHandsLeft: undefined, seats: {} }
          ),
          { status: 200 }
        ),
    });
    const { rerender } = render(
      <HudHarness handNumber={1} viewerId={VIEWER_UUID}>
        <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
      </HudHarness>
    );
    await waitFor(() => expect(rows.map((r) => r.event)).toEqual(['trial_started']));
    currentAccess = 'locked';
    await act(async () => new Promise((resolve) => setTimeout(resolve, 3100)));
    rerender(
      <HudHarness handNumber={2} viewerId={VIEWER_UUID}>
        <HudSeatPlate playerId={OPPONENT_ID} playerName="RiverFox" />
      </HudHarness>
    );
    await waitFor(() =>
      expect(rows.map((r) => r.event)).toEqual(['trial_started', 'trial_completed'])
    );
  }, 10000);
});
