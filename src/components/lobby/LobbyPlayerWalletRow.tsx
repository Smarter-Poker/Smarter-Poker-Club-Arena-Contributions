import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useWalletStore } from '../../stores/useWalletStore';
import { withClubContext } from '../../utils/clubScopedPath';
import { formatWalletChips } from '../../utils/format';

export function LobbyPlayerWalletRow({ userId, clubId }: { userId?: string; clubId?: string }) {
  const available = useWalletStore((state) =>
    userId && state._balancesUserId === userId && state._balancesAt > 0
      ? state.balances.PLAYER.available
      : null
  );
  const loadBalances = useWalletStore((state) => state.loadBalances);
  useEffect(() => {
    if (userId) void loadBalances(userId);
  }, [userId, loadBalances]);

  return (
    <Link className="lobby-player-wallet" to={withClubContext('/wallet', clubId)}>
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        aria-hidden="true"
      >
        <path d="M3 7V5.5L17 2.8c1-.2 1.5.3 1.5 1.2v3" />
        <rect x="3" y="7" width="18" height="13" rx="2" />
        <circle cx="17.5" cy="13.5" r="1" fill="currentColor" />
      </svg>
      <span>Player Wallet Balance</span>
      <strong>{formatWalletChips(available)}</strong>
      <span aria-hidden="true" className="lobby-player-wallet__chevron">
        ›
      </span>
    </Link>
  );
}
