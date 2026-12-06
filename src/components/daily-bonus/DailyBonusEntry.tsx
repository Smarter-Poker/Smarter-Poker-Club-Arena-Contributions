/**
 * DailyBonusEntry - opens the Daily Club Arena Bonus sheet on entry.
 *
 * "Given to all players for entering the Club Arena every single day" (Dan,
 * 2026-09-07). Mounted by the two hosts a signed-in player can land on, the
 * hub home and the AppLayout shell. Once per Chicago day it asks the server
 * whether today still has an unclaimed tile that has not been shown yet and,
 * if so, raises the sheet.
 *
 * ONE POPUP PER DAY (Dan, 2026-09-09: "JUST ONE POP UP PER DAY, NOT EVERYTIME
 * YOU OPEN IT"). Showing it is what spends the day, not closing it: the day
 * is marked the moment the sheet is raised, on the server (`sheet_shown_at`,
 * so no other device raises it) and in localStorage (this device, while that
 * write is in flight). The wallet door, the nav and /bonuses stay open all
 * day for a player who swiped it away.
 *
 * It never opens on a table, never over the first-run welcome or the profile
 * gate (the host passes `suspended`), and never on /bonuses, which renders
 * the same sheet inline.
 *
 * ONE ASK AT A TIME (2026-09-29, src/lib/promptLane.ts). It also waits while
 * any gate holds the prompt lane (the terms, the app's age gate) and while
 * another soft ask is on screen, and it is FIRST in the soft-ask order, so a
 * player never sees it stacked on the analytics or notifications sheets.
 * Waiting happens before the day is spent: a held host does not ask.
 *
 * REPEATED VISITS (2026-09-09 audit). The first cut asked exactly once per
 * mount, which is not once per day: a PWA or a tab left open overnight came
 * back the next morning to a component that had already asked yesterday and
 * would never ask again, a sign-out and sign-in as somebody else inherited
 * the first account's answer, and one dropped request on entry (the 503s of
 * the 2026-09-09 04:40Z incident) silenced the sheet for the whole visit.
 * The ask is now keyed to (account, day): it runs again when the page is
 * looked at after the Chicago midnight the server reported, when the account
 * changes, when the tab regains focus or the network after a failed read,
 * and on a short bounded retry after a failure. A "nothing to show" answer
 * is remembered per tab until that midnight, so the hub home and the shell
 * (which mount this component in turn) do not each re-ask on every
 * navigation between them.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuthUser } from '../../hooks/useAuthUser';
import { usePromptTurn } from '../../lib/promptLane';
import { dailyBonusService } from '../../services/DailyBonusService';
import { reportDailyBonusStatusError } from '../../services/dailyBonusStatusError';
import DailyBonusSheet from './DailyBonusSheet';
import RewardGateway from '../member-rewards/RewardGateway';
import { rewardsRpc, type Pilot } from '../member-rewards/memberRewards';
import {
  MAX_RETRIES,
  MAX_TIMER_MS,
  RETRY_DELAY_MS,
  chicagoToday,
  isQuietPath,
  markQuiet,
  markSeenToday,
  quietUntil,
  shouldOpenSheet,
  wasSeenToday,
} from './entryState';

interface Asked {
  userId: string;
  /** Instant the answer stops being today's; null while unanswered. */
  validUntil: number | null;
}

export default function DailyBonusEntry({ suspended = false }: { suspended?: boolean }) {
  const { user } = useAuthUser();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [pilot, setPilot] = useState<{ member: string; state: Pilot } | null>(null);
  const [today, setToday] = useState<string | null>(null);
  const asked = useRef<Asked | null>(null);
  const active = useRef(false);
  const pending = useRef<symbol | null>(null);
  const retries = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rolloverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userId = user?.id ?? null;
  const pathname = location.pathname;
  const turn = usePromptTurn('daily-bonus', open && !!userId);
  // The host's first-run gates, or anything else holding the prompt lane.
  const held = suspended || !turn.clear;
  const suspendedRef = useRef(held);
  const pathRef = useRef(pathname);
  const openRef = useRef(open);
  const userRef = useRef(userId);
  suspendedRef.current = held;
  pathRef.current = pathname;
  openRef.current = open;
  userRef.current = userId;

  const clearTimers = () => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
    if (rolloverTimer.current) clearTimeout(rolloverTimer.current);
    retryTimer.current = null;
    rolloverTimer.current = null;
  };

  const ask = useCallback(async () => {
    if (
      !active.current ||
      !userId ||
      userRef.current !== userId ||
      suspendedRef.current ||
      openRef.current ||
      pending.current
    )
      return;
    if (isQuietPath(pathRef.current)) return;
    const prior = asked.current;
    if (
      prior &&
      prior.userId === userId &&
      prior.validUntil != null &&
      Date.now() < prior.validUntil
    ) {
      return; // asked today, answered
    }
    if (quietUntil(userId) != null) return;
    const localToday = chicagoToday();
    if (localToday && wasSeenToday(userId, localToday)) return;

    const request = Symbol('daily-bonus-entry-read');
    pending.current = request;
    try {
      const program = await rewardsRpc(userId, 'arena');
      if (
        !active.current ||
        pending.current !== request ||
        userRef.current !== userId ||
        suspendedRef.current ||
        isQuietPath(pathRef.current)
      )
        return;
      if (program.program === 'daily_v1') {
        // A successful answer ends the failure ladder, exactly as the
        // legacy branch below does; otherwise later failures inherit spent
        // retries and give up early.
        retries.current = 0;
        if (program.eligible && (program.claimed || program.shownToday)) {
          // Today is already spent for this account. Remember it locally so a
          // remount (shell <-> hub home) on the same Chicago day asks nothing.
          markSeenToday(userId, program.date);
          markQuiet(userId, program.resetAt);
        }
        const expires = Date.parse(program.resetAt);
        if (Number.isFinite(expires)) {
          asked.current = { userId, validUntil: expires };
          if (rolloverTimer.current) clearTimeout(rolloverTimer.current);
          rolloverTimer.current = setTimeout(
            () => void ask(),
            Math.min(MAX_TIMER_MS, Math.max(1000, expires - Date.now() + 1000))
          );
        }
        if (!program.eligible || program.claimed || program.shownToday) return;
        const shown = await rewardsRpc(userId, 'arena', 'shown', { p_day: program.date });
        if (
          shown.program !== 'daily_v1' ||
          !shown.canShow ||
          !active.current ||
          pending.current !== request ||
          userRef.current !== userId ||
          suspendedRef.current ||
          isQuietPath(pathRef.current)
        )
          return;
        setPilot({ member: userId, state: shown });
        setToday(shown.date);
        markSeenToday(userId, shown.date);
        setOpen(true);
        return;
      }
      const status = await dailyBonusService.getStatus();
      // The request belongs to this host and account. A retired host must
      // not spend the day's popup or release a newer account's pending read.
      if (!active.current || pending.current !== request || userRef.current !== userId) return;
      // Navigation and the first-run gate can change while the read waits.
      // Ask again when the host becomes eligible instead of marking an
      // unseen sheet as shown.
      if (suspendedRef.current || isQuietPath(pathRef.current)) return;
      retries.current = 0;
      const resetAt = Date.parse(status.reset_at);
      const validUntil = Number.isFinite(resetAt) ? resetAt : null;
      asked.current = { userId, validUntil };
      if (validUntil != null) {
        // Ask again the moment the day rolls over, if the page is still here.
        if (rolloverTimer.current) clearTimeout(rolloverTimer.current);
        rolloverTimer.current = setTimeout(
          () => void ask(),
          Math.min(MAX_TIMER_MS, Math.max(1000, validUntil - Date.now() + 1000))
        );
      }
      if (shouldOpenSheet(status, userId)) {
        // ONE POPUP PER DAY. The day is marked seen the moment the sheet is
        // shown, not when it is closed: a tab closed with the sheet still up
        // is not a reason to show it again. The sheet itself records the
        // same fact on the server for every other device.
        markSeenToday(userId, status.today);
        setToday(status.today);
        setOpen(true);
      } else if (status.eligible) {
        markQuiet(userId, status.reset_at);
      }
    } catch (err) {
      if (!active.current || pending.current !== request || userRef.current !== userId) return;
      // The sheet is a courtesy on entry; a failed read is not a failed page.
      // It is also not the last word: retry a few times, then on any signal.
      reportDailyBonusStatusError(err, 'DailyBonusEntry.getStatus');
      asked.current = null;
      if (retries.current < MAX_RETRIES) {
        retries.current += 1;
        if (retryTimer.current) clearTimeout(retryTimer.current);
        retryTimer.current = setTimeout(() => void ask(), RETRY_DELAY_MS * retries.current);
      }
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }, [userId]);

  // Each mounted account owns its read and timers. Cleanup also runs
  // during StrictMode replay; the next setup establishes a fresh owner.
  useEffect(() => {
    active.current = true;
    pending.current = null;
    asked.current = null;
    retries.current = 0;
    clearTimers();
    setOpen(false);
    setToday(null);
    setPilot(null);
    return () => {
      active.current = false;
      pending.current = null;
      clearTimers();
    };
  }, [userId]);

  // Entry, un-suspension, navigation off a quiet path and the sheet closing
  // each ask; the guard inside makes the repeat free once today is answered.
  useEffect(() => {
    void ask();
  }, [ask, held, pathname, open]);

  // A tab looked at again, focused, or back online: the day may have rolled
  // over, or the failed read on entry can be retried now.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void ask();
    };
    const onSignal = () => void ask();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onSignal);
    window.addEventListener('online', onSignal);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onSignal);
      window.removeEventListener('online', onSignal);
    };
  }, [ask]);

  // The Promotions door and the nav lead to /bonuses, which renders this
  // same sheet inline; a modal copy left open above it would be two sheets.
  // Closing here does not mark the day seen: the page is the sheet.
  useEffect(() => {
    if (open && isQuietPath(pathname)) setOpen(false);
  }, [open, pathname]);

  if (!open || !userId || !turn.onScreen) return null;

  if (pilot && pilot.member === userId)
    return (
      <RewardGateway lane="arena" initial={pilot.state} onClose={() => setOpen(false)}>
        {null}
      </RewardGateway>
    );

  return (
    <DailyBonusSheet
      mode="modal"
      open
      onClose={() => {
        if (today) markSeenToday(userId, today);
        setOpen(false);
      }}
    />
  );
}
