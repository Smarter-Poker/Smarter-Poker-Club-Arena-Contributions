/**
 * The Smarter HUD wave 3 client (lane B): the Staff HUD Desk, Report A HUD Problem, Hide HUD / Show HUD,
 * the automatic hide while the viewer is live, the help page and the club owner notice. The database
 * functions are stand-ins (supabase.rpc and supabase.from are mocked in tests/setup.ts and here).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../../src/lib/supabase';
import { HudSeatPlate } from '../../src/components/hud/HudSeatPlate';
import { PlayerHudDock } from '../../src/components/hud/PlayerHudDock';
import {
  __resetPlayerHudForTests,
  PLAYER_HUD_HINT_STORAGE_KEY,
  PLAYER_HUD_SWITCH_STORAGE_KEY,
} from '../../src/services/playerHud/PlayerHudService';
import * as hudReportImage from '../../src/services/playerHud/hudReportImage';
import { HUD_STAT_EXPLANATIONS } from '../../src/services/playerHud/hudStatExplanations';
import { hudExplain } from '../../src/services/playerHud/playerHudText';
import {
  findHudStaffPlayers,
  hudCountLabel,
  hudReportContextLine,
  sendHudProblemReport,
  setHudStaffRevoked,
} from '../../src/services/playerHud/hudRolloutService';
import HudStaffDeskPage from '../../src/pages/admin/HudStaffDeskPage';
import SmarterHudHelpPage from '../../src/pages/SmarterHudHelpPage';
import { hudHelpStats } from '../../src/services/playerHud/hudHelpContent';
import { PLAYER_HUD_OWNER_NOTICE } from '../../src/services/PlayerHudTableSwitchService';
import { OPPONENT_ID, standInEngine, TABLE_ID } from '../helpers/playerHudTestKit';
import { HudHarness } from '../helpers/PlayerHudTestHarness';

const picture =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOYtuLBfwAHFAMe7dD7PwAAAABJRU5ErkJggg==';
const root = join(__dirname, '..', '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const rpc = vi.mocked(supabase.rpc);
const originalRpc = rpc.getMockImplementation();

function Table() {
  return (
    <HudHarness>
      <div className="seat">
        <div className="seat__info">Opponent</div>
        <HudSeatPlate playerId={OPPONENT_ID} playerName="Opponent" />
      </div>
      <PlayerHudDock />
    </HudHarness>
  );
}
const plate = () => document.querySelector<HTMLButtonElement>('.hud-plate');
const waitForPlate = () => waitFor(() => expect(plate()).not.toBeNull(), { timeout: 3000 });

beforeEach(() => {
  localStorage.setItem(PLAYER_HUD_HINT_STORAGE_KEY, '1');
});
afterEach(() => {
  __resetPlayerHudForTests();
  localStorage.removeItem(PLAYER_HUD_SWITCH_STORAGE_KEY);
  localStorage.removeItem(PLAYER_HUD_HINT_STORAGE_KEY);
  rpc.mockImplementation(originalRpc as never);
  rpc.mockClear();
});

describe('one map of stat explanations', () => {
  it('the player sheet "?" reads the shared map', () => {
    for (const [id, line] of Object.entries(HUD_STAT_EXPLANATIONS)) {
      expect(hudExplain({ id, label: id })).toBe(line);
    }
  });

  it('the sentences live in one file only', () => {
    const vpip = HUD_STAT_EXPLANATIONS.vpip;
    expect(read('src/services/playerHud/hudStatExplanations.ts')).toContain(vpip);
    expect(read('src/services/playerHud/playerHudText.ts')).not.toContain(vpip);
    expect(read('src/pages/SmarterHudHelpPage.tsx')).not.toContain(vpip);
  });

  it('every sentence is Title Case and carries no em dash or dollar sign', () => {
    for (const line of Object.values(HUD_STAT_EXPLANATIONS)) {
      expect(line).not.toMatch(/[—$]/);
      for (const word of line.split(/\s+/)) expect(word[0], line).toBe(word[0].toUpperCase());
    }
  });
});

describe('the HUD tile is the hide key (2026-12-07)', () => {
  it('hides every plate in one tap and shows them again in one more', async () => {
    standInEngine('vip');
    render(<Table />);
    await waitForPlate();
    fireEvent.click(screen.getByRole('button', { name: 'Smarter HUD On' }));
    expect(plate()).toBeNull();
    expect(localStorage.getItem(PLAYER_HUD_SWITCH_STORAGE_KEY)).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: 'Smarter HUD Off' }));
    await waitForPlate();
    expect(localStorage.getItem(PLAYER_HUD_SWITCH_STORAGE_KEY)).toBe('1');
    // One tile, never a second hide key beside it.
    expect(document.querySelectorAll('.hud-key')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Hide HUD' })).toBeNull();
  });

  it('a locked viewer gets the VIP tile, which is not a switch', async () => {
    standInEngine('locked');
    render(<Table />);
    await waitFor(() => expect(document.querySelector('.hud-key')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(screen.queryByRole('button', { name: /^Smarter HUD (On|Off)$/ })).toBeNull();
  });

  it('My Stats and the locked panel link to What Is The Smarter HUD in a new tab', async () => {
    standInEngine('vip');
    render(<Table />);
    await waitForPlate();
    fireEvent.click(plate()!);
    fireEvent.click(await screen.findByRole('button', { name: 'My Stats' }));
    const link = screen.getByRole('link', { name: 'What Is The Smarter HUD' });
    expect(link.getAttribute('href')).toMatch(/smarter-hud$/);
    expect(link).toHaveAttribute('target', '_blank');
  });
});

describe('Report A HUD Problem', () => {
  it('sends the table, hand, opponent and a small context from the player sheet', async () => {
    standInEngine('vip');
    rpc.mockImplementation((async () => ({ data: { ok: true, id: 'r1' }, error: null })) as never);
    render(<Table />);
    await waitForPlate();
    fireEvent.click(plate()!);
    fireEvent.click(await screen.findByRole('button', { name: 'Report A HUD Problem' }));
    const box = screen.getByLabelText('What Looks Wrong?');
    fireEvent.change(box, { target: { value: 'The VPIP looks too high' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('Thanks. Your HUD Report Was Sent');
    const call = rpc.mock.calls.find(([name]) => name === 'fn_player_hud_report_problem');
    expect(call).toBeTruthy();
    const args = call![1] as Record<string, unknown>;
    expect(args).toMatchObject({
      p_table_id: TABLE_ID,
      p_hand_number: 1,
      p_opponent_id: OPPONENT_ID,
      p_message: 'The VPIP looks too high',
    });
    const context = args.p_context as Record<string, unknown>;
    expect(Object.keys(context).sort()).toEqual(['build', 'format', 'game', 'viewport']);
    expect(context).toMatchObject({ format: 'cash', game: 'nlh' });
  });

  it('previews locally, retries the same private attachment, and releases it after acknowledgement', async () => {
    standInEngine('vip');
    let calls = 0;
    rpc.mockImplementation((async (name: string) =>
      name === 'fn_player_hud_report_with_screenshot' && ++calls === 1
        ? { data: null, error: { message: 'lost' } }
        : { data: { ok: true, id: 7 }, error: null }) as never);
    const prepare = vi
      .spyOn(hudReportImage, 'prepareHudReportImage')
      .mockResolvedValue(hudReportImage.HUD_REPORT_PNG_PREFIX + picture);
    try {
      render(<Table />);
      await waitForPlate();
      fireEvent.click(plate()!);
      fireEvent.click(await screen.findByRole('button', { name: 'Report A HUD Problem' }));
      fireEvent.change(screen.getByLabelText('What Looks Wrong?'), {
        target: { value: 'Please check this box' },
      });
      const file = new File(['pixels'], 'chosen.png', { type: 'image/png' });
      const choose = () =>
        fireEvent.change(screen.getByLabelText('Attach A Screenshot (Optional)'), {
          target: { files: [file] },
        });
      choose();
      expect(await screen.findByAltText('Screenshot To Send To HUD Staff')).toHaveAttribute(
        'src',
        hudReportImage.HUD_REPORT_PNG_PREFIX + picture
      );
      fireEvent.click(screen.getByRole('button', { name: 'Remove Screenshot' }));
      expect(screen.queryByAltText('Screenshot To Send To HUD Staff')).toBeNull();
      choose();
      await screen.findByAltText('Screenshot To Send To HUD Staff');
      expect(
        rpc.mock.calls.filter(([name]) => name === 'fn_player_hud_report_with_screenshot')
      ).toHaveLength(0);
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await screen.findByRole('alert');
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await screen.findByText('Thanks. Your HUD Report Was Sent');
      const attempts = rpc.mock.calls.filter(
        ([name]) => name === 'fn_player_hud_report_with_screenshot'
      );
      expect(attempts).toHaveLength(2);
      expect(attempts[0][1]).toMatchObject({
        p_table_id: TABLE_ID,
        p_hand_number: 1,
        p_opponent_id: OPPONENT_ID,
        p_png: picture,
        p_request_id: expect.any(String),
      });
      expect(attempts[1][1]).toEqual(attempts[0][1]);
      expect(screen.queryByAltText('Screenshot To Send To HUD Staff')).toBeNull();
    } finally {
      prepare.mockRestore();
    }
  });

  it('says plainly when the report was refused', async () => {
    rpc.mockImplementation((async () => ({
      data: { ok: false, reason: 'rate_limited' },
      error: null,
    })) as never);
    const answer = await sendHudProblemReport({
      tableId: TABLE_ID,
      handNumber: 3,
      opponentId: OPPONENT_ID,
      message: 'x',
      context: {},
    });
    expect(answer).toEqual({
      ok: false,
      reason: 'rate_limited',
      message: 'Too Many Reports. Try Again In An Hour',
    });
  });

  it('refuses an empty or overlong message before it sends', async () => {
    const base = { tableId: TABLE_ID, handNumber: 1, opponentId: null, context: {} };
    expect((await sendHudProblemReport({ ...base, message: '   ' })).ok).toBe(false);
    expect((await sendHudProblemReport({ ...base, message: 'x'.repeat(1001) })).ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('the rollout service folds every answer', () => {
  it('a transport error is never an empty list', async () => {
    rpc.mockImplementation((async () => ({ data: null, error: { message: 'down' } })) as never);
    const answer = await findHudStaffPlayers('emo');
    expect(answer.ok).toBe(false);
  });

  it('an answer of the wrong shape is "could not tell", not empty', async () => {
    rpc.mockImplementation((async () => ({ data: { ok: true }, error: null })) as never);
    expect((await findHudStaffPlayers('emo')).ok).toBe(false);
  });

  it('removing the HUD needs a reason', async () => {
    const answer = await setHudStaffRevoked('u1', true, ' ');
    expect(answer.ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('the Staff HUD Desk', () => {
  function staffDatabase() {
    const state = {
      beta: [{ user_id: 'u-beta', username: 'BetaPlayer', added_at: '2026-12-05T10:00:00Z' }],
      revoked: [
        {
          user_id: 'u-rev',
          username: 'RevokedPlayer',
          reason: 'Asked To',
          revoked_at: '2026-12-05T11:00:00Z',
        },
      ],
    };
    rpc.mockImplementation((async (name: string, args?: Record<string, unknown>) => {
      switch (name) {
        case 'fn_player_hud_staff_overview':
          return { data: { ok: true, ...state }, error: null };
        case 'fn_player_hud_staff_reports':
          return {
            data: {
              ok: true,
              reports: [
                {
                  id: 7,
                  has_screenshot: true,
                  user_id: 'u-beta',
                  username: 'BetaPlayer',
                  table_id: TABLE_ID,
                  hand_number: 42,
                  opponent_id: OPPONENT_ID,
                  message: 'Plate covers my cards',
                  context: {
                    build: 'abcdef1234',
                    viewport: '375x812',
                    format: 'cash',
                    game: 'nlh',
                  },
                  created_at: '2026-12-06T09:00:00Z',
                },
              ],
            },
            error: null,
          };
        case 'fn_player_hud_staff_report_screenshot':
          return { data: { ok: true, png: picture }, error: null };
        case 'fn_player_hud_staff_find_player':
          return {
            data: { ok: true, players: [{ user_id: 'u-new', username: 'NewPlayer' }] },
            error: null,
          };
        case 'fn_player_hud_staff_set_beta':
          if (args?.p_on)
            state.beta.push({
              user_id: String(args.p_user_id),
              username: 'NewPlayer',
              added_at: '2026-12-06T12:00:00Z',
            });
          return { data: { ok: true }, error: null };
        case 'fn_player_hud_staff_set_revoked':
          return { data: { ok: true }, error: null };
        default:
          return { data: null, error: null };
      }
    }) as never);
  }

  it('shows the beta list, the removed list and the latest reports', async () => {
    staffDatabase();
    render(<HudStaffDeskPage />);
    const beta = await screen.findByRole('list', { name: 'Beta List' });
    expect(within(beta).getByText('BetaPlayer')).toBeTruthy();
    const removed = screen.getByRole('list', { name: 'HUD Removed' });
    expect(within(removed).getByText('RevokedPlayer')).toBeTruthy();
    expect(within(removed).getByText(/Asked To/)).toBeTruthy();
    const reports = await screen.findByRole('list', { name: 'Problem Reports' });
    expect(within(reports).getByText('Plate covers my cards')).toBeTruthy();
    expect(within(reports).getByText(/Hand 42/)).toBeTruthy();
  });

  it('staff requests only the selected image on demand and can close it', async () => {
    staffDatabase();
    render(<HudStaffDeskPage />);
    const open = await screen.findByRole('button', { name: 'View Screenshot' });
    expect(rpc).not.toHaveBeenCalledWith(
      'fn_player_hud_staff_report_screenshot',
      expect.anything()
    );
    fireEvent.click(open);
    expect(await screen.findByAltText('Screenshot Attached To This HUD Report')).toHaveAttribute(
      'src',
      hudReportImage.HUD_REPORT_PNG_PREFIX + picture
    );
    expect(rpc).toHaveBeenCalledWith('fn_player_hud_staff_report_screenshot', { p_report_id: '7' });
    fireEvent.click(screen.getByRole('button', { name: 'Hide Screenshot' }));
    expect(screen.queryByAltText('Screenshot Attached To This HUD Report')).toBeNull();
  });

  it('finds a player and adds them to the beta', async () => {
    staffDatabase();
    render(<HudStaffDeskPage />);
    await screen.findByRole('list', { name: 'Beta List' });
    fireEvent.change(screen.getByLabelText('Player'), { target: { value: 'new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    const found = await screen.findByRole('list', { name: 'Players Found' });
    fireEvent.click(within(found).getByRole('button', { name: 'Add To Beta' }));
    await screen.findByText('NewPlayer Added To Beta');
    expect(rpc).toHaveBeenCalledWith('fn_player_hud_staff_set_beta', {
      p_user_id: 'u-new',
      p_on: true,
    });
  });

  it('removes the HUD only with a reason, and sends the reason', async () => {
    staffDatabase();
    render(<HudStaffDeskPage />);
    await screen.findByRole('list', { name: 'Beta List' });
    fireEvent.change(screen.getByLabelText('Player'), { target: { value: 'new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    const found = await screen.findByRole('list', { name: 'Players Found' });
    fireEvent.click(within(found).getByRole('button', { name: 'Remove HUD' }));
    await screen.findByText('Write A Short Reason Before Removing The HUD');
    expect(rpc).not.toHaveBeenCalledWith('fn_player_hud_staff_set_revoked', expect.anything());
    fireEvent.change(screen.getByLabelText(/Reason For Removing The HUD/), {
      target: { value: 'Streaming abuse' },
    });
    fireEvent.click(within(found).getByRole('button', { name: 'Remove HUD' }));
    await screen.findByText('HUD Removed For NewPlayer');
    expect(rpc).toHaveBeenCalledWith('fn_player_hud_staff_set_revoked', {
      p_user_id: 'u-new',
      p_revoked: true,
      p_reason: 'Streaming abuse',
    });
  });

  it('says Staff Only when the database refuses the caller', async () => {
    rpc.mockImplementation((async () => ({
      data: { ok: false, reason: 'not_staff' },
      error: null,
    })) as never);
    render(<HudStaffDeskPage />);
    expect(await screen.findByText('Could Not Read The Beta List')).toBeTruthy();
    expect(screen.getAllByText('Staff Only').length).toBeGreaterThan(0);
  });

  it('says Player for one and Players otherwise', async () => {
    expect(hudCountLabel(1, 'Player', 'Players')).toBe('1 Player');
    expect(hudCountLabel(0, 'Player', 'Players')).toBe('0 Players');
    expect(hudCountLabel(2, 'Player', 'Players')).toBe('2 Players');
    expect(hudCountLabel(1200, 'Number', 'Numbers')).toBe('1,200 Numbers');
    expect(hudCountLabel(null, 'Player', 'Players')).toBe('-- Players');
    staffDatabase();
    render(<HudStaffDeskPage />);
    await screen.findByRole('list', { name: 'Beta List' });
    const beta = screen.getByRole('heading', { name: /Beta List/ });
    const removed = screen.getByRole('heading', { name: /HUD Removed/ });
    expect(within(beta).getByText('1 Player')).toBeTruthy();
    expect(within(removed).getByText('1 Player')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\b1 Players\b/);
  });

  it('prints a report context as one short line', () => {
    expect(
      hudReportContextLine({
        build: 'abcdef1234567',
        viewport: '375x812',
        format: 'cash',
        game: 'nlh',
      })
    ).toBe('Build abcdef123 · 375x812 · cash · nlh');
    expect(hudReportContextLine({})).toBe('');
  });

  it('is routed behind PlatformStaffGuard and listed among the staff tools', () => {
    const app = read('src/App.tsx');
    const at = app.indexOf('path="hud-staff-desk"');
    expect(at).toBeGreaterThan(-1);
    const element = app.slice(at, app.indexOf('/>', app.indexOf('<HudStaffDeskPage', at)));
    expect(element).toContain('<AuthGuard>');
    expect(element).toContain('<PlatformStaffGuard>');
    const hub = read('src/pages/FinancialAdminHub.tsx');
    const entry = hub.slice(hub.indexOf("label: 'Smarter HUD Desk'"));
    expect(entry.slice(0, entry.indexOf('}'))).toMatch(
      /path: '\/hud-staff-desk'[\s\S]*staffOnly: true/
    );
  });
});

describe('What Is The Smarter HUD', () => {
  it('explains every stat in the shared map, once each', () => {
    render(
      <MemoryRouter>
        <SmarterHudHelpPage />
      </MemoryRouter>
    );
    const rows = screen.getByTestId('smarter-hud-stats').querySelectorAll('[data-stat]');
    expect(rows).toHaveLength(Object.keys(HUD_STAT_EXPLANATIONS).length);
    expect(
      hudHelpStats()
        .map((s) => s.id)
        .sort()
    ).toEqual(Object.keys(HUD_STAT_EXPLANATIONS).sort());
    for (const heading of [
      'Who Can See Your Numbers',
      'Your Own Stats Are Free',
      'Notes And Tags Are Private',
      'How To Hide The HUD',
    ]) {
      expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
    }
    expect(screen.getByRole('link', { name: 'Open Player Stats' })).toHaveAttribute(
      'href',
      '/stats'
    );
  });

  it('is linked from Player Stats and routed in the shell', () => {
    expect(read('src/components/stats/MyNotesCard.tsx')).toContain('<Link to="/smarter-hud">');
    expect(read('src/pages/PlayerStatsPage.tsx')).toContain('<MyNotesCard');
    expect(read('src/App.tsx')).toContain('path="smarter-hud"');
  });
});

describe('the club owner notice', () => {
  it('stands beside the club switch and both tournament switches', () => {
    expect(PLAYER_HUD_OWNER_NOTICE).toMatch(/Introduced Gradually/);
    expect(PLAYER_HUD_OWNER_NOTICE).toMatch(/Switch It Off Here/);
    for (const path of [
      'src/pages/ClubSettingsPage.tsx',
      'src/components/club/CreateTournamentModal.tsx',
      'src/pages/TableConfigPage.tsx',
    ]) {
      expect(read(path), path).toContain('{PLAYER_HUD_OWNER_NOTICE}');
    }
  });
});
