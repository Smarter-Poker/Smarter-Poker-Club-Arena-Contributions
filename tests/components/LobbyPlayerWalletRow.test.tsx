import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { LobbyPlayerWalletRow } from '../../src/components/lobby/LobbyPlayerWalletRow';

const wallet = vi.hoisted(() => ({
  _balancesAt: 100,
  _balancesUserId: 'player-a',
  balances: { PLAYER: { available: 1234.56, total: 9999 } },
  loadBalances: vi.fn(),
}));
vi.mock('../../src/stores/useWalletStore', () => ({
  useWalletStore: (select: (state: typeof wallet) => unknown) => select(wallet),
}));

it('links the available PLAYER balance to this club’s wallet and hides foreign snapshots', () => {
  const row = (userId: string) => (
    <MemoryRouter>
      <LobbyPlayerWalletRow userId={userId} clubId="kings" />
    </MemoryRouter>
  );
  const { rerender } = render(row('player-a'));
  expect(screen.getByRole('link').getAttribute('href')).toBe('/wallet?club=kings');
  expect(screen.getByText('1,234.56')).toBeTruthy();
  rerender(row('player-b'));
  expect(screen.queryByText('1,234.56')).toBeNull();
  expect(screen.getByText('-')).toBeTruthy();
  expect(wallet.loadBalances).toHaveBeenCalledWith('player-b');
});
