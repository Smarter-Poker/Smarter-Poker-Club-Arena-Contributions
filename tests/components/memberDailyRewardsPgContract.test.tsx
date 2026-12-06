// Generated SQL Results From Isolated PostgreSQL Test Accounts; No Production Member Data.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Gateway from '../../src/components/member-rewards/RewardGateway';
import { currentRewardAppearance } from '../../src/components/member-rewards/useRewardAppearance';
const fixture = JSON.parse(
  readFileSync(
    process.env.PAIRED_REWARD_SOURCE ||
      resolve(process.cwd(), 'tests/fixtures/dailyRewards.pg17.json'),
    'utf8'
  )
);
const catalog = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/rewards/daily-v2/catalog.json'), 'utf8')
);
const m = vi.hoisted(() => ({ respond: vi.fn(), headers: vi.fn() }));
vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: (fn: (state: unknown) => unknown) => fn({ user: { id: 'native-test' } }),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: 'native-test' }, access_token: 'test-token' } },
      }),
    },
    rpc: (rpc: string, args: unknown) => ({
      setHeader: (key: string, value: string) => {
        m.headers(key, value);
        return Promise.resolve({ data: m.respond(rpc, args), error: null });
      },
    }),
  },
}));
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(fixture.arenaEquip.equipped[0].equippedAt) + 10);
  m.respond.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(catalog))
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function mount(lane: 'arena' | 'missions', wallet = false) {
  return render(
    <MemoryRouter>
      <Gateway lane={lane} wallet={wallet} inline>
        <p>Legacy Program</p>
      </Gateway>
    </MemoryRouter>
  );
}
it('binds an actual claimed Cobalt entitlement to its actual approved equip response', async () => {
  m.respond.mockReturnValueOnce(fixture.arenaClaim).mockReturnValueOnce(fixture.arenaEquip);
  mount('arena');
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect Cobalt Deck' }));
  fireEvent.click(screen.getByRole('button', { name: 'Equip For My View' }));
  expect(await screen.findByText('Equipped')).toBeTruthy();
  expect(m.headers).toHaveBeenCalledWith('Authorization', 'Bearer test-token');
  expect(m.respond.mock.calls[1][1]).toMatchObject({
    p_day: fixture.arenaClaim.date,
    p_lane: 'arena',
    p_action: 'equip',
    p_item: 'arena-cobalt',
  });
  expect(
    currentRewardAppearance(
      fixture.arenaEquip.equipped,
      Date.parse(fixture.arenaEquip.equipped[0].equippedAt) + 1
    ).deckImage
  ).toContain('cobaltdeck.webp');
});
it('shows the actual outside-source seal, answers the remaining objective and renders four credited Diamonds', async () => {
  m.respond
    .mockReturnValueOnce(fixture.missionAnswer)
    .mockReturnValueOnce(fixture.missionSettlement);
  mount('missions');
  expect(await screen.findByText('Verified In Trivia · Seal Only')).toBeTruthy();
  const task = fixture.missionAnswer.tasks.find((t: any) => !t.completed);
  fireEvent.click(screen.getByRole('button', { name: new RegExp(task.title) }));
  const box = screen.getByRole('region', { name: 'Mission Activity' });
  if (task.kind === 'note') {
    fireEvent.change(within(box).getByRole('textbox'), {
      target: { value: 'River Board Has Three Different Suits' },
    });
    fireEvent.click(within(box).getByRole('button', { name: 'Submit Observation' }));
  } else fireEvent.click(within(box).getByRole('button', { name: task.options[0] }));
  expect(await screen.findByText('Daily Mission Payout Recorded · 4 Diamonds')).toBeTruthy();
  expect(screen.getByText('8 Of 12 Left')).toBeTruthy();
  expect(screen.getByText('44 Of 48 Left')).toBeTruthy();
  expect(m.respond.mock.calls[0][1]).toMatchObject({ p_action: 'sync' });
  expect(m.respond.mock.calls[1][1]).toMatchObject({
    p_action: 'answer',
    p_objective: task.index,
    p_day: fixture.missionAnswer.date,
  });
});
it('displays the original recorded eight-Diamond result and its outstanding spin ticket, without a write RPC', async () => {
  m.respond.mockReturnValueOnce(fixture.arenaClaim).mockReturnValueOnce(fixture.arenaArchive);
  mount('arena');
  fireEvent.click(await screen.findByRole('button', { name: 'Receipts' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open Historical Arena Rewards' }));
  expect(await screen.findByText('Originally Granted · 8 Diamonds')).toBeTruthy();
  expect(screen.getByText(/100 Diamond Entry · Available/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Choose Club For Bonus Spin' })).toBeTruthy();
  expect(m.respond.mock.calls.map((x) => x[1].p_action)).toEqual(['status', 'legacy']);
});
it('keeps the Arena wallet a read-only mirror for the actual four-Diamond settlement', async () => {
  m.respond.mockReturnValue(fixture.missionSettlement);
  mount('missions', true);
  expect(await screen.findByText('Your 4 Daily Mission Diamonds Have Been Recorded.')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'View World Hub Passport' }).getAttribute('href')
  ).toContain('from=wallet');
  expect(m.respond.mock.calls.map((x) => x[1].p_action)).toEqual(['status']);
});
