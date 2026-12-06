/**
 * Daily Rewards v2 - a confirmed claim that credits Diamonds must reach the
 * wallet. The header and wallet stay inside their freshness window unless
 * told, so the claim publishes BALANCE_UPDATED and forces the Diamond read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Catalog, Pilot } from '../../src/components/member-rewards/memberRewards';

const mock = vi.hoisted(() => ({
  rpc: vi.fn(),
  emit: vi.fn(),
  loadDiamonds: vi.fn(),
  member: 'alex',
}));
vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: (select: (s: unknown) => unknown) => select({ user: { id: mock.member } }),
}));
vi.mock('../../src/stores/useWalletStore', () => ({
  useWalletStore: { getState: () => ({ loadDiamonds: mock.loadDiamonds }) },
}));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: mock.emit } }));
const catalog: Catalog = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/rewards/daily-v2/catalog.json'), 'utf8')
);
vi.mock('../../src/components/member-rewards/memberRewards', async (original) => ({
  ...(await original<typeof import('../../src/components/member-rewards/memberRewards')>()),
  rewardsRpc: (...args: unknown[]) => mock.rpc(...args),
  readCatalog: async () => catalog,
}));

import RewardGateway from '../../src/components/member-rewards/RewardGateway';

const arena: Pilot = {
  program: 'daily_v1',
  lane: 'arena',
  date: '2026-12-05',
  resetAt: '2026-12-06T06:00:00Z',
  day: 21,
  chapter: 1,
  slot: 21,
  eligible: true,
  claimed: false,
  receipt: null,
  choices: ['arena-royal', 'arena-layout'],
  owned: [],
  history: [],
  recognition: [],
};
const claimed = (diamonds: number): Pilot => {
  const receipt = { date: arena.date, day: 21, items: ['arena-layout'], diamonds };
  return { ...arena, claimed: true, receipt, owned: ['arena-layout'], history: [receipt] };
};

beforeEach(() => {
  mock.rpc.mockReset();
  mock.emit.mockReset();
  mock.loadDiamonds.mockReset();
  mock.loadDiamonds.mockResolvedValue(undefined);
  mock.member = 'alex';
});
afterEach(cleanup);

const mountAndClaim = async () => {
  render(
    <MemoryRouter>
      <RewardGateway lane="arena" inline>
        <span>Existing Program</span>
      </RewardGateway>
    </MemoryRouter>
  );
  fireEvent.click(await screen.findByRole('button', { name: /Hand-Review Layout/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Claim Hand-Review Layout' }));
  expect(await screen.findByText('Confirmed Receipt')).toBeTruthy();
};

describe('Daily Rewards v2 claim keeps the Diamond balance in sync', () => {
  it('a claim crediting Diamonds publishes BALANCE_UPDATED and forces the Diamond re-read', async () => {
    mock.rpc.mockResolvedValueOnce(arena).mockResolvedValueOnce(claimed(25));
    await mountAndClaim();
    await waitFor(() =>
      expect(mock.emit).toHaveBeenCalledWith('BALANCE_UPDATED', {
        source: 'daily_reward_claim',
        userId: 'alex',
      })
    );
    expect(mock.loadDiamonds).toHaveBeenCalledWith('alex', { force: true });
    expect(mock.emit).toHaveBeenCalledTimes(1);
    expect(mock.loadDiamonds).toHaveBeenCalledTimes(1);
  });

  it('a claim that credits no Diamonds leaves the wallet alone', async () => {
    mock.rpc.mockResolvedValueOnce(arena).mockResolvedValueOnce(claimed(0));
    await mountAndClaim();
    expect(mock.emit).not.toHaveBeenCalled();
    expect(mock.loadDiamonds).not.toHaveBeenCalled();
  });

  it('a claim response landing after the member signed out refreshes no wallet', async () => {
    let answer!: (value: Pilot) => void;
    mock.rpc.mockResolvedValueOnce(arena).mockReturnValueOnce(
      new Promise<Pilot>((r) => {
        answer = r;
      })
    );
    const view = render(
      <MemoryRouter>
        <RewardGateway lane="arena" inline>
          <span>Existing Program</span>
        </RewardGateway>
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByRole('button', { name: /Hand-Review Layout/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Claim Hand-Review Layout' }));
    await waitFor(() => expect(mock.rpc).toHaveBeenCalledTimes(2));
    view.unmount();
    answer(claimed(25));
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.emit).not.toHaveBeenCalled();
    expect(mock.loadDiamonds).not.toHaveBeenCalled();
  });
});
