/**
 * THE CLUB'S SMARTER HUD SWITCH (lane CLUB-SWITCH, 2026-12-03).
 *
 * The switch is its own row keyed by the cash game id, else the table id (fn_player_hud_set_table_switch). This file
 * pins the client half:
 *   - the cash create flow offers "Allow Smarter HUD At This Table", on by default; left on, nothing is sent; turned
 *     off, the switch is set for the CREATED GAME's id after fn_cash_game_create, and a refusal is said in a toast
 *     without blocking the create;
 *   - Edit Table on Game Management reads the switch by the table id, sets it the moment a key is pressed, and says
 *     the answer inside the dialog;
 *   - the service calls the two functions with the right arguments and turns every refusal into Title Case words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  navigate: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../../src/hooks/useCashRakePolicyVersion', () => ({ useCashRakePolicyVersion: () => 1 }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: mocks.rpc,
    from: (table: string) =>
      table === 'clubs'
        ? {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { union_id: null, default_rake_percent: -1, rake_cap: -1 },
                  error: null,
                }),
              }),
            }),
          }
        : {
            select: () => ({
              eq: () => ({ eq: async () => ({ data: [], error: null }) }),
            }),
          },
  },
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => mocks.toast,
}));
vi.mock('../../src/utils/clubIdResolver', () => ({ resolveClubUUID: async (id: string) => id }));
vi.mock('../../src/services/GameServerAPI', () => ({ getTableState: vi.fn(async () => ({})) }));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: vi.fn() } }));

import CashGameCreateFlow from '../../src/components/cash/CashGameCreateFlow';
import {
  getPlayerHudTableSwitch,
  setPlayerHudTableSwitch,
} from '../../src/services/PlayerHudTableSwitchService';

/** fn_cash_template_defaults for a Classic Hold'em game, as the server shapes it. */
const classicNlh = {
  template: 'classic',
  variant: 'nlh',
  family: 'holdem',
  seats: 9,
  seats_locked: false,
  seat_choices: [9, 6],
  min_buyin_bb: 50,
  max_buyin_bb: 200,
  regular_ante: 'none',
  vpip_floor: 0,
  vpip_window: 10,
  bombs: { enabled: false, trigger: null, ante_bb: null, boards: null },
  straddle: false,
  stay_clock_min: 10,
  rejoin_window_min: 120,
  run_it_n_times: 'opt_in',
  rake: 'existing',
};

let switchAnswer: { data: unknown; error: unknown } = {
  data: { ok: true, key: 'g1', hud_off: true },
  error: null,
};

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.navigate.mockReset();
  for (const f of Object.values(mocks.toast)) f.mockReset();
  switchAnswer = { data: { ok: true, key: 'g1', hud_off: true }, error: null };
  mocks.rpc.mockImplementation(async (fn: string) => {
    if (fn === 'fn_cash_template_defaults') return { data: classicNlh, error: null };
    if (fn === 'fn_cash_game_create')
      return { data: { ok: true, game_id: 'g1', table_id: 't1', name: 'x' }, error: null };
    if (fn === 'fn_player_hud_set_table_switch') return switchAnswer;
    if (fn === 'fn_player_hud_get_table_switch')
      return { data: { ok: true, key: 'g1', hud_off: false }, error: null };
    return { data: null, error: new Error(`unexpected rpc ${fn}`) };
  });
});
afterEach(cleanup);

const hudCalls = () =>
  mocks.rpc.mock.calls.filter(([fn]) => fn === 'fn_player_hud_set_table_switch');

async function walkToSave() {
  render(
    <CashGameCreateFlow clubId="club-1" initialVariant={null} canBuildHere deniedMessage={null} />
  );
  fireEvent.click(screen.getByRole('button', { name: /^Classic/ }));
  fireEvent.click(screen.getByRole('button', { name: 'NLH' }));
  fireEvent.click(screen.getByRole('button', { name: /Manual Individual Table/ }));
  await waitFor(() =>
    expect(
      document.querySelectorAll('[data-step="handedness"] button[aria-pressed]').length
    ).toBeGreaterThan(0)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Use The Usual Stakes' }));
  const save = screen.getByRole('button', { name: /^Save$/ }) as HTMLButtonElement;
  await waitFor(() => expect(save.disabled).toBe(false));
  return save;
}

describe('the cash create flow', () => {
  it('offers the switch, on by default, and sends nothing when it stays on', async () => {
    const save = await walkToSave();
    const toggle = screen.getByRole('switch', {
      name: 'Allow Smarter HUD At This Table',
    }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(save);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/clubs/club-1'));
    expect(hudCalls()).toHaveLength(0);
    // the create itself never carries the switch
    const [, args] = mocks.rpc.mock.calls.find(([fn]) => fn === 'fn_cash_game_create')!;
    expect(JSON.stringify(args)).not.toMatch(/hud/i);
  });

  it('turned off, the switch is set for the created game id after the create', async () => {
    const save = await walkToSave();
    fireEvent.click(screen.getByRole('switch', { name: 'Allow Smarter HUD At This Table' }));
    fireEvent.click(save);
    await waitFor(() => expect(hudCalls()).toHaveLength(1));
    expect(hudCalls()[0][1]).toEqual({ p_key: 'g1', p_hud_off: true });
    const order = mocks.rpc.mock.calls.map(([fn]) => fn);
    expect(order.indexOf('fn_cash_game_create')).toBeLessThan(
      order.indexOf('fn_player_hud_set_table_switch')
    );
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/clubs/club-1'));
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it('a refused switch is said in a toast and never blocks the create', async () => {
    switchAnswer = { data: { ok: false, reason: 'not_authorized' }, error: null };
    const save = await walkToSave();
    fireEvent.click(screen.getByRole('switch', { name: 'Allow Smarter HUD At This Table' }));
    fireEvent.click(save);
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith(
        'Game Created With The HUD Allowed: You Cannot Change The HUD Setting For This Game'
      )
    );
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/clubs/club-1'));
  });
});

describe('Edit Table on Game Management', () => {
  it('reads the switch by the table id and sets it the moment Off is pressed', async () => {
    const { PlayerHudSwitchField } = await import('../../src/pages/GameManagementPage');
    switchAnswer = { data: { ok: true, key: 'g1', hud_off: true }, error: null };
    render(<PlayerHudSwitchField tableId="t1" />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Allowed' }).getAttribute('aria-pressed')).toBe(
        'true'
      )
    );
    expect(mocks.rpc).toHaveBeenCalledWith('fn_player_hud_get_table_switch', { p_key: 't1' });
    expect(hudCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    await waitFor(() => expect(hudCalls()).toHaveLength(1));
    expect(hudCalls()[0][1]).toEqual({ p_key: 't1', p_hud_off: true });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Off' }).getAttribute('aria-pressed')).toBe('true')
    );
    expect(screen.getByRole('status').textContent).toBe('Smarter HUD Turned Off');
  });

  it('a refused change is said inside the dialog and the keys stay where they were', async () => {
    const { PlayerHudSwitchField } = await import('../../src/pages/GameManagementPage');
    switchAnswer = { data: { ok: false, reason: 'not_authorized' }, error: null };
    render(<PlayerHudSwitchField tableId="t1" />);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Allowed' }).getAttribute('aria-pressed')).toBe(
        'true'
      )
    );
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'You Cannot Change The HUD Setting For This Game'
      )
    );
    expect(screen.getByRole('button', { name: 'Allowed' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
  });
});

describe('the switch service', () => {
  it('maps answers and refusals, and never throws', async () => {
    expect(await setPlayerHudTableSwitch('g1', true)).toEqual({
      ok: true,
      key: 'g1',
      hudOff: true,
    });
    expect(await getPlayerHudTableSwitch('g1')).toEqual({ ok: true, key: 'g1', hudOff: false });
    switchAnswer = { data: { ok: false, reason: 'game_not_found' }, error: null };
    expect(await setPlayerHudTableSwitch('x', false)).toEqual({
      ok: false,
      message: 'This Game Was Not Found',
    });
    switchAnswer = { data: null, error: { message: 'boom' } };
    expect(await setPlayerHudTableSwitch('x', false)).toEqual({
      ok: false,
      message: 'The HUD Setting Could Not Be Saved',
    });
    mocks.rpc.mockImplementationOnce(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await getPlayerHudTableSwitch('x')).toEqual({
      ok: false,
      message: 'The HUD Setting Could Not Be Read',
    });
  });
});
