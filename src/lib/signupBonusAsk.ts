/**
 * Ask the signup bonus and bankroll challenge completion doors for recent
 * players when Club Arena opens and when their wallet balance changes.
 *
 * Dan, 2026-12-02: every phone-verified signup gets 25 free chips, and
 * turning those 25 into 1,000 pays a 2,500 chip bonus once from the Midway
 * Union promo wallet. Disbursement runs off the chip_ledger trigger (never
 * locking shared club/union rows on the hand path): fn_bankroll_challenge_my_status
 * pays an unpaid signup bonus or unpaid completed 2,500 bonus idempotently.
 * One RPC on app load for accounts created on or after the KingFish law
 * (2026-12-03 00:55 UTC), plus a single BALANCE_UPDATED listener only while
 * the signed-in player has an active or completed-unpaid challenge entry.
 * Nothing is scheduled or polled.
 */
import { supabase } from './supabase';
import { masterBus } from '../core/MasterBus';

const LAW_FROM = Date.parse('2026-12-03T00:55:00Z');
let askedUserId: string | null = null;
let unsubscribeBalance: (() => void) | null = null;
let inFlight = false;
let pendingResync = false;

interface ChallengeStatusAnswer {
  enrolled?: boolean;
  status?: string;
  bonus_paid?: boolean;
}

function stopBalanceWatch() {
  if (unsubscribeBalance) {
    unsubscribeBalance();
    unsubscribeBalance = null;
  }
}

export function resetSignupBonusAskOnSignOut(): void {
  stopBalanceWatch();
  askedUserId = null;
  pendingResync = false;
}

async function syncChallengeStatus(userId: string, fromBalanceEvent: boolean): Promise<void> {
  if (inFlight) {
    if (fromBalanceEvent && askedUserId === userId) pendingResync = true;
    return;
  }
  inFlight = true;
  try {
    const { data, error } = await supabase.rpc('fn_bankroll_challenge_my_status');
    if (askedUserId !== userId) return;
    if (error) {
      if (!fromBalanceEvent) askedUserId = null;
      console.warn('[signupBonusAsk] signup bonus ask failed', error.message);
      return;
    }
    const status = (data ?? {}) as ChallengeStatusAnswer;
    const stillWatching =
      status.enrolled === true &&
      (status.status === 'active' || (status.status === 'completed' && status.bonus_paid !== true));

    if (!stillWatching) {
      stopBalanceWatch();
      if (fromBalanceEvent && status.status === 'completed' && status.bonus_paid === true) {
        masterBus.emit('BALANCE_UPDATED', { source: 'bankroll_challenge_bonus' });
      }
      return;
    }

    if (!unsubscribeBalance) {
      unsubscribeBalance = masterBus.subscribeDebounced(
        'BALANCE_UPDATED',
        (evt) => {
          if (evt?.payload?.source === 'bankroll_challenge_bonus') return;
          if (!askedUserId) return;
          void syncChallengeStatus(askedUserId, true);
        },
        500
      );
    }
  } finally {
    inFlight = false;
    if (pendingResync && askedUserId === userId) {
      pendingResync = false;
      void syncChallengeStatus(userId, true);
    }
  }
}

export async function askSignupBonusOnce(): Promise<void> {
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    console.warn('[signupBonusAsk] session read failed', error.message);
    return;
  }
  const user = data.session?.user;
  const userId = user?.id ?? null;
  if (!userId) {
    resetSignupBonusAskOnSignOut();
    return;
  }
  if (askedUserId === userId) return;
  if (askedUserId && askedUserId !== userId) {
    stopBalanceWatch();
    pendingResync = false;
  }
  const email = (user?.email ?? '').toLowerCase();
  if (email.endsWith('@example.invalid')) return;
  const created = Date.parse(user?.created_at ?? '');
  if (!Number.isFinite(created) || created < LAW_FROM) return;
  askedUserId = userId;
  await syncChallengeStatus(userId, false);
}
