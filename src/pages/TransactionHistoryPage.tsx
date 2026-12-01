/**
 *  TRANSACTION HISTORY PAGE - the player's chip statement, full page.
 *
 * WHY THIS PAGE NO LONGER READS chip_transactions (launch audit, 2026-10-06).
 *
 * This page used to list `chip_transactions`. That table is a partial receipt
 * log, not the record of a player's chips. Measured on production for one busy
 * player over 24 hours: chip_ledger held 393 movements of their wallet (257
 * tournament entries out, 121 prizes and 11 bounties in, 3 add-ons, 1 rebuy),
 * and chip_transactions held only the 257 entries. Every prize and bounty was
 * missing, so the page showed a player paying in and never being paid, and its
 * Inflow / Outflow / Net figures were built from that one-sided list.
 *
 * The authoritative record is the chip journal, `chip_ledger`: the database
 * refuses any transaction that moves a covered balance without its matching
 * chip_ledger leg (docs/laws.d/a-balance-never-moves-without-its-ledger-row.md,
 * installed mode `refuse`), and the nightly replay checks every wallet against
 * it. The existing read for one player is fn_ca_chip_statement_page, rendered by
 * ChipStatement: it binds the account to auth.uid() (never a parameter), shows
 * both directions with signed amounts and plain-word labels, the balance now,
 * and the nightly reconciliation. This page renders that statement, so the
 * wallet page and this page can never disagree about a player's chips.
 *
 * What went with the old list: its search box, date range, type tabs and CSV
 * export all filtered the wrong table. The statement pages from the newest leg
 * backwards, so a client-side date or type filter over the loaded pages would
 * answer "nothing in this range" for movements simply not loaded yet - the one
 * answer a statement must never guess.
 *
 * HORSES ARE PLAYERS (CLAUDE.md 10.5): no horse branch here or in the RPC.
 */

import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { readClubContextParam } from '../utils/clubScopedPath';
import { isDiamondArenaClubKey } from '../lib/constants';
import DiamondArenaWallet from '../components/arena/DiamondArenaWallet';
import { masterBus } from '../core/MasterBus';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import '../components/ops/ArenaOps.css';
import ChipStatement from '../components/wallet/ChipStatement';
import RakebackWeekSoFar from '../components/wallet/RakebackWeekSoFar';
import './TransactionHistoryPage.css';
import { usePageTitle } from '../hooks/usePageTitle';

/** The full-page view shows more per page than the wallet's panel (50). */
export const TRANSACTION_PAGE_SIZE = 100;

export default function TransactionHistoryPage() {
  usePageTitle('Transactions');
  // A wallet change re-reads the statement's newest movements in place
  // (ChipStatement refreshKey): Load More pages and the scroll stay.
  const [generation, setGeneration] = useState(0);
  const location = useLocation();
  // This selects a self-only reader, never an identity or a wallet entitlement.
  const diamondHistory = isDiamondArenaClubKey(readClubContextParam(location.search));

  /* THE STATEMENT IS READ AGAIN WHEN THE WALLET CHANGED, NOT WHEN THE TAB CAME
     BACK (2026-11-29). A fresh read remounts the statement, which drops every
     Load More page and the scroll. It ran on every tab return after thirty
     seconds, and on the BALANCE_UPDATED that every realtime rejoin sent, so a
     player who had paged back through a week of movements lost them each time
     they looked away. Neither says the wallet moved. A cash-out, a rakeback
     claim, a chip send or a buy-in does, and arrives as WALLET_REFRESHED,
     BALANCE_UPDATED or CHIPS_ADDED; a rejoin now announces a balance only when
     it found one that moved (PostgresSyncHooks). A change while the tab is
     hidden is read once, when the tab is visible again. */
  useEffect(() => {
    let missedWhileHidden = false;
    const refresh = () => {
      if (document.visibilityState === 'hidden') {
        missedWhileHidden = true;
        return;
      }
      setGeneration((g) => g + 1);
    };
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !missedWhileHidden) return;
      missedWhileHidden = false;
      setGeneration((g) => g + 1);
    };
    const unsubWallet = masterBus.subscribeDebounced('WALLET_REFRESHED', refresh, 500);
    const unsubBalance = masterBus.subscribeDebounced('BALANCE_UPDATED', refresh, 500);
    const unsubChipsAdded = masterBus.subscribeDebounced('CHIPS_ADDED', refresh, 500);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubWallet();
      unsubBalance();
      unsubChipsAdded();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return (
    <div className="transaction-history-page arena-workspace">
      {/* #SmarterDesign (Dan 2026-11-27): the arena mast carries the title and
          the chrome "?", whose panel holds what the ledger is. The journal's
          live state is the statement's own Reconciled / Review word below. */}
      <ArenaWorkspaceHeader
        area="finance"
        title="Transaction Ledger"
        summary={
          diamondHistory
            ? 'Your Diamond Movements, Available Balance And Diamonds In The Arena, Read From Your Own Diamond History.'
            : 'Every Chip That Came Into Or Went Out Of Your Wallet, Newest First, Read From The Chip Journal, With The Nightly Check That Your Balance Adds Up.'
        }
      />
      <div className="transaction-history-page__statement">
        {diamondHistory ? (
          // The modal owns balance refresh and transfer-in-flight safety. Do not
          // remount it on every bus event while a transfer owns its receipt.
          <DiamondArenaWallet key="diamond-history" initialOpen />
        ) : (
          <>
            <RakebackWeekSoFar key={`week-${generation}`} />
            <ChipStatement
              refreshKey={generation}
              scope="player"
              pageSize={TRANSACTION_PAGE_SIZE}
              title="Your Chip Statement"
              arena
            />
          </>
        )}
      </div>
    </div>
  );
}
