import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import RewardGateway from '../../src/components/member-rewards/RewardGateway';
import { currentRewardAppearance } from '../../src/components/member-rewards/useRewardAppearance';
import type { Pilot, Catalog } from '../../src/components/member-rewards/memberRewards';

const mock = vi.hoisted(() => ({ rpc: vi.fn(), member: 'alex' }));
vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: (select: (s: unknown) => unknown) => select({ user: { id: mock.member } }),
}));
const catalog: Catalog = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/rewards/daily-v2/catalog.json'), 'utf8')
);
vi.mock('../../src/components/member-rewards/memberRewards', async (original) => ({
  ...(await original<typeof import('../../src/components/member-rewards/memberRewards')>()),
  rewardsRpc: (...args: unknown[]) => mock.rpc(...args),
  readCatalog: async () => catalog,
}));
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
const missions: Pilot = {
  ...arena,
  lane: 'missions',
  funded: true,
  remaining7: 8,
  remaining30: 40,
  tasks: [
    {
      index: 0,
      title: 'Read The Board',
      kind: 'choice',
      prompt: 'Which Hand Wins?',
      options: ['Full House', 'Straight'],
      completed: false,
    },
  ],
  choices: [],
};
beforeEach(() => {
  mock.rpc.mockReset();
  mock.member = 'alex';
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(cleanup);
const mount = (lane: 'arena' | 'missions', wallet = false) =>
  render(
    <MemoryRouter>
      <RewardGateway lane={lane} wallet={wallet} inline>
        <span>Existing Program</span>
      </RewardGateway>
    </MemoryRouter>
  );

describe('Member Daily Rewards', () => {
  it('requires a server decision and never exposes legacy claim buttons on an unknown state', async () => {
    mock.rpc.mockRejectedValueOnce(Error('Network unavailable'));
    mount('arena');
    expect(await screen.findByRole('button', { name: 'Try Again' })).toBeTruthy();
    expect(screen.queryByText('Existing Program')).toBeNull();
    mock.rpc.mockResolvedValue({ program: 'legacy' });
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('Existing Program')).toBeTruthy();
  });
  it('claims the selected Arena choice against its exact date and shows the confirmed receipt', async () => {
    const receipt = { date: arena.date, day: 21, items: ['arena-layout'], diamonds: 0 };
    mock.rpc.mockResolvedValueOnce(arena).mockResolvedValueOnce({
      ...arena,
      claimed: true,
      receipt,
      owned: ['arena-layout'],
      history: [receipt],
    });
    mount('arena');
    fireEvent.click(await screen.findByRole('button', { name: /Hand-Review Layout/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Claim Hand-Review Layout' }));
    expect(await screen.findByText('Confirmed Receipt')).toBeTruthy();
    expect(mock.rpc).toHaveBeenLastCalledWith('alex', 'arena', 'claim', {
      p_day: arena.date,
      p_item: 'arena-layout',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Receipts' }));
    expect(screen.getByRole('heading', { name: 'Your Receipts' })).toBeTruthy();
  });
  it('syncs mission evidence, sends only the original answer and displays server-confirmed progress', async () => {
    mock.rpc.mockResolvedValueOnce(missions).mockResolvedValueOnce({
      ...missions,
      tasks: missions.tasks!.map((t) => ({ ...t, completed: true })),
    });
    mount('missions');
    fireEvent.click(await screen.findByRole('button', { name: /Read The Board/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Full House' }));
    await waitFor(() => expect(screen.getByText('Verified')).toBeTruthy());
    expect(mock.rpc.mock.calls[0]).toEqual(['alex', 'missions', 'sync']);
    expect(mock.rpc).toHaveBeenLastCalledWith('alex', 'missions', 'answer', {
      p_day: arena.date,
      p_objective: 0,
      p_answer: 'Full House',
    });
  });
  it('uses read-only status for Wallet Earn, including its passport mirror', async () => {
    mock.rpc.mockResolvedValue(missions);
    mount('missions', true);
    expect(await screen.findByText('Daily Mission Allowance')).toBeTruthy();
    expect(mock.rpc.mock.calls).toEqual([['alex', 'missions', 'status']]);
    expect(
      screen.getByRole('link', { name: 'View World Hub Passport' }).getAttribute('href')
    ).toContain('from=wallet');
  });
  it('equips an owned reward and does not expose expired trial rendering', async () => {
    const receipt = { date: arena.date, day: 21, items: ['arena-royal'], diamonds: 0 };
    const claimed = { ...arena, claimed: true, receipt, owned: ['arena-royal'] };
    mock.rpc.mockResolvedValueOnce(claimed).mockResolvedValueOnce({
      ...claimed,
      equipped: [
        {
          item: 'arena-royal',
          catalogSlot: 'dealer',
          equippedAt: arena.date,
          expiresAt: '2099-01-01T00:00:00Z',
        },
      ],
    });
    mount('arena');
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect Royal Dealer Button' }));
    fireEvent.click(await screen.findByText('Equip For My View'));
    expect(await screen.findByText('Equipped')).toBeTruthy();
    expect(mock.rpc).toHaveBeenLastCalledWith('alex', 'arena', 'equip', {
      p_day: arena.date,
      p_item: 'arena-royal',
    });
    const equipped = [
      {
        item: 'arena-royal',
        catalogSlot: 'dealer',
        equippedAt: arena.date,
        expiresAt: '2026-12-06T06:00:00Z',
      },
    ];
    expect(currentRewardAppearance(equipped, Date.parse('2026-12-06T05:59:59Z')).dealer).toBe(
      'ocean-pearl'
    );
    expect(
      currentRewardAppearance(equipped, Date.parse('2026-12-06T06:00:00Z')).dealer
    ).toBeUndefined();
  });
  it('sends private notes verbatim only for owned study material', async () => {
    const receipt = { date: arena.date, day: 8, items: ['arena-pn'], diamonds: 0 };
    const claimed = { ...arena, claimed: true, receipt, owned: ['arena-pn'] };
    mock.rpc
      .mockResolvedValueOnce(claimed)
      .mockResolvedValueOnce({ ...claimed, notes: { 'arena-pn': 'my QJo hand' } });
    mount('arena');
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect Position Notes' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'my QJo hand' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Private Note' }));
    expect(await screen.findByText('Saved To Your Account')).toBeTruthy();
    expect(mock.rpc).toHaveBeenLastCalledWith('alex', 'arena', 'save_note', {
      p_day: arena.date,
      p_item: 'arena-pn',
      p_answer: 'my QJo hand',
    });
  });
  it('reads the original Mystery result and paid amount without issuing a new grant', async () => {
    const historical = {
      date: '2026-11-29',
      slot: 3,
      streak: 27,
      claimedAt: '2026-11-29T18:11:00Z',
      tile: { label: 'Mystery Vault', kind: 'mystery' },
      revealed: { kind: 'diamonds', lucky: 3, diamonds: 30 },
      granted: { kind: 'diamonds', diamonds: 18, lucky: 3 },
    };
    mock.rpc
      .mockResolvedValueOnce(arena)
      .mockResolvedValueOnce({ ...arena, legacyHistory: [historical], legacyTickets: [] });
    mount('arena');
    fireEvent.click(await screen.findByRole('button', { name: 'Receipts' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open Historical Arena Rewards' }));
    expect(await screen.findByText('Originally Granted · 18 Diamonds')).toBeTruthy();
    expect(screen.getByText('Mystery Reveal · Diamonds · 3×')).toBeTruthy();
    expect(mock.rpc).toHaveBeenLastCalledWith('alex', 'arena', 'legacy', {});
    expect(screen.getByText('Mystery Vault').previousElementSibling?.getAttribute('src')).toContain(
      'legacy/Mystery-Vault.webp'
    );
  });
  it('renders both permanent Hub decks and their Arena trial art, respecting permanent precedence', () => {
    const equip = (item: string, expiresAt: string | null) => ({
      item,
      catalogSlot: 'deck',
      equippedAt: '2026-12-01',
      expiresAt,
    });
    const now = Date.parse('2026-12-05T14:00:00Z'),
      future = '2026-12-07T14:00:00Z';
    for (const [id, art] of [
      ['cosmetic-midnightdeck', 'midnightdeck'],
      ['arena-midnight', 'midnightdeck'],
      ['cosmetic-bluesteeldeck', 'bluesteeldeck'],
      ['arena-blue', 'bluesteeldeck'],
    ]) {
      expect(
        currentRewardAppearance([equip(id, id.startsWith('arena-') ? future : null)], now).deckImage
      ).toContain('/' + art + '.webp');
    }
    const permanent = equip('cosmetic-midnightdeck', null),
      trial = equip('arena-blue', future);
    for (const equipOrder of [
      [permanent, trial],
      [trial, permanent],
    ])
      expect(currentRewardAppearance(equipOrder, now).deckImage).toContain('/midnightdeck.webp');
  });
});
