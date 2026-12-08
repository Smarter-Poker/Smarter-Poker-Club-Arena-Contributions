/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  BUY-IN MODAL — Table Buy-In Interface
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * premium-style buy-in modal with:
 * - Min/Max slider
 * - Quick amount buttons
 * - Auto rebuy toggle
 * - Account balance display
 */

import { withFreezeTime } from '../../hooks/useEntryFreeze';
import { isFixedLimitVariant } from '../../lib/bettingStructure';
import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { haptic, soundService } from '../../services/SoundService';
import {
  type ConsoleInk,
  PlateButton,
  SPADE_CONSOLE_TOP_H,
  SPADE_CONSOLE_W,
  SPADE_CONSOLE_ZONES,
  ZoneText,
  zonePct,
} from '../console/SpadeConsole';
import { useFitText } from '../lobby/game-cards/useFitText';
import { moneyExact } from '../../utils/buyIn';
import './BuyInModal.css';
import { PurchaseConsole, PurchaseText } from './PurchaseConsole';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { reportError } from '../../utils/errorReporter';
import DiamondsToChipsButton from '../games/DiamondsToChipsButton';
import { gameTypeLongName } from '../../utils/handFormat';
import { formatRejoinFloorCountdown } from '../../lib/cashBuyIn';
import { getAutoBuyInOnWaitlistSeat } from '../../lib/waitlistUx';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export type BuyInConfirmation = boolean | void | { status: 'rejected'; message: string };

export interface BuyInModalProps {
  isOpen: boolean;
  /** Cash bust rebuys share the owner-approved purchase artwork. */
  purchaseKind?: 'rebuy';
  externalProcessing?: boolean;
  recovery?: { amount: number; seat: number } | null;
  onClose: () => void;
  onConfirm: (amount: number, autoRebuy: boolean) => BuyInConfirmation | Promise<BuyInConfirmation>;
  tableName?: string;
  /**
   * The table's variant key (nlh, plo5 ...). Printed once more above the
   * amount so the player sees which game they are buying into (Dan 2026-10-16).
   */
  gameType?: string | null;
  minBuyIn: number;
  maxBuyIn: number;
  defaultBuyIn?: number;
  /**
   * null = "we could not find out" (Dan 2026-09-04, the bust rebuy that
   * "failed to load"). It used to be collapsed to 0 one file up, so a failed
   * read rendered as INSUFFICIENT BALANCE on a player with chips - a dialog
   * that could not be confirmed and said nothing true. Unknown says unknown,
   * and offers a retry.
   */
  accountBalance: number | null;
  /** Re-read the balance when it is unknown. */
  onRetryBalance?: () => void;
  bigBlind: number;
  currency?: string;
  countdown?: number; // Seconds remaining to buy in
  /** FIX 136: If set, player recently cashed out and must buy in for at least this amount */
  cashoutRestriction?: number;
  /** Optional UTC ms timestamp when the rejoin floor expires (from fn_cash_effective_buyin). */
  cashoutRestrictionExpiresAt?: number | null;
  /** Takes the player to the cashier. Without it the "Top Up Account" button is not rendered. */
  onTopUp?: () => void;
  /**
   * The club whose host runs the Diamond Games (Dan 2026-09-10). Omitted, the
   * diamonds-to-chips door is not offered.
   */
  diamondGamesClubId?: string | null;
  onPlayDiamonds?: (path: string) => void;
  /**
   * Rebuy mode only: the painted secondary plate reads LEAVE and runs this
   * instead of closing (Lightning transition phase 2, the busted Lightning
   * player). The corner close still only closes. Omitted, nothing changes.
   */
  onLeave?: () => void;
  /**
   * True when this buy-in sheet was opened for an active waitlist seat offer.
   * Labels the cancel plate "Pass Seat" so cancelling releases the hold immediately.
   */
  isWaitlistSeatOffer?: boolean;
  /**
   * Called ONLY when the player explicitly taps the "Pass Seat" button on a
   * waitlist seat offer. Clicking X, pressing Escape, or tapping the backdrop
   * calls onClose instead so the player's 60s seat hold is preserved.
   */
  onPassSeat?: () => void;
}

// ═══════════════════════════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════════════════════════

function formatAmount(amount: number, currency: string = ''): string {
  /* A TERM of the buy-in prints exactly (2026-09-13): the live amount, the
     minimum and the maximum are what the confirm will charge, so a 46.07
     chip buy-in reads 46.07 and never a compacted 46 - `clampedBuyIn` is
     already snapped to the cent, and this only prints it. Whole figures stay
     whole (no trailing .00). A Diamond does not divide, so in Diamonds every
     figure is a whole count. The balance prints the same way, because it sits
     in the bay beside MAX and goes red against the amount: a 137.50 balance
     compacted to 137 under a 137.50 buy-in reads as short when it is not. */
  if (currency === 'diamonds') return Math.round(amount).toLocaleString('en-US');
  return moneyExact(amount);
}

// ═══════════════════════════════════════════════════════════════════════════════
// COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

export function BuyInModal({
  isOpen,
  purchaseKind,
  externalProcessing = false,
  recovery,
  onClose,
  onConfirm,
  tableName,
  gameType,
  minBuyIn,
  maxBuyIn: tableMaxBuyIn,
  defaultBuyIn,
  accountBalance,
  bigBlind,
  currency = '',
  countdown,
  cashoutRestriction,
  cashoutRestrictionExpiresAt,
  onTopUp,
  diamondGamesClubId,
  onPlayDiamonds,
  onRetryBalance,
  onLeave,
  isWaitlistSeatOffer = false,
  onPassSeat,
}: BuyInModalProps) {
  const rebuyDialogRef = useFocusTrap(isOpen && purchaseKind === 'rebuy', '#buy-in-modal-title');
  const [floorNowMs, setFloorNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isOpen || !cashoutRestrictionExpiresAt) return;
    setFloorNowMs(Date.now());
    const timer = window.setInterval(() => setFloorNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [isOpen, cashoutRestrictionExpiresAt]);
  const rejoinFloorCountdown = formatRejoinFloorCountdown(cashoutRestrictionExpiresAt, floorNowMs);
  // State
  const unlimitedBuyIn = isFixedLimitVariant(gameType);
  const minimumKnown = Number.isFinite(minBuyIn) && minBuyIn > 0;
  // The wallet bounds this input, never the fixed-limit table's permitted stack.
  // An unknown balance keeps confirmation closed and the minimum visible.
  const maxBuyIn = unlimitedBuyIn
    ? Math.max(minBuyIn, cashoutRestriction ?? 0, accountBalance ?? 0)
    : Math.max(tableMaxBuyIn, cashoutRestriction ?? 0);
  const wholeDiamonds = currency === 'diamonds';
  const gameTypeName = gameTypeLongName(gameType);
  const balanceKnown = accountBalance !== null;
  // Default to MAX buy-in (capped by account balance) — Dan's directive.
  // Unknown balance: default to the table max; the confirm stays closed below.
  const effectiveDefault =
    recovery?.amount ??
    (defaultBuyIn || Math.min(maxBuyIn, balanceKnown ? accountBalance : maxBuyIn));
  const [buyInAmount, setBuyInAmount] = useState(effectiveDefault);
  // Auto-rebuy was removed on 2026-08-20 (see the note in the render below).
  // `onConfirm` keeps its second parameter so callers and the atomic_table_buyin
  // signature are untouched; it is now always false rather than a promise the
  // platform does not keep.
  const autoRebuy = false;
  const [displayAmount, setDisplayAmount] = useState(effectiveDefault);
  const [isConfirmPulsing, setIsConfirmPulsing] = useState(false);
  const [internalProcessing, setIsProcessing] = useState(false);
  const isProcessing = internalProcessing || externalProcessing;
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const confirmInFlightRef = useRef(false);
  const autoBuyInSubmittedRef = useRef(false);

  // The sheet stays mounted between seats; a previous refusal belongs only
  // to the opening that produced it. Durable purchase recovery is a parent prop.
  useEffect(() => {
    if (isOpen) setConfirmError(null);
  }, [isOpen]);

  // 60-second kicker visual countdown
  const [timeLeft, setTimeLeft] = useState(60);

  // A returning player must bring the entire stack, even above the normal cap.
  const cappedCashoutRestriction = cashoutRestriction ?? 0;
  const effectiveMinBuyIn =
    cappedCashoutRestriction > minBuyIn ? cappedCashoutRestriction : minBuyIn;
  const animationFrameRef = useRef<number>(0);
  const countStartRef = useRef<number>(0);

  // LIVE E2E FIX 2026-08-15: the initial amount was captured by useState at
  // FIRST MOUNT, while accountBalance / blind props were still loading — the
  // modal could open showing a stale, below-minimum default (seen live:
  // 191.24 on a 200-minimum table). Re-derive and clamp the default every
  // time the modal OPENS (and if min/max settle late), from the live props.
  useEffect(() => {
    if (!isOpen) return;
    const fresh =
      recovery?.amount ??
      (defaultBuyIn || Math.min(maxBuyIn, balanceKnown ? accountBalance : maxBuyIn));
    const clamped = recovery?.amount ?? Math.max(minBuyIn, Math.min(maxBuyIn, fresh));
    if (Number.isFinite(clamped) && clamped > 0) {
      setBuyInAmount(clamped);
      setDisplayAmount(clamped);
    }
    // Intentionally NOT depending on accountBalance/defaultBuyIn: once open
    // with settled table limits, the player's own slider input must win.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, minBuyIn, maxBuyIn, recovery?.amount]);

  /* Clamp buy-in to valid range, TO THE CENT (2026-09-09).
     `CashBuyInRecovery.validIntent` refuses any amount where
     `Math.round(x*100)/100 !== x`, and TablePage surfaces that refusal as
     "Unable To Start Your Buy-In. Please Try Again." The 33%/66% presets
     below are `min + (max - min) * 0.33`, which on ordinary stakes is a
     float artifact (min 40 / max 137.50 -> 72.17500000000001), so pressing
     the 66BB button could not seat the player at all, repeatably. Rounding
     here covers the presets, the slider and the typed value in one place -
     which is what the comment beside the bust rebuy already claimed was
     true of this component. */
  const clampedBuyIn = useMemo(() => {
    const raw = recovery?.amount ?? Math.max(effectiveMinBuyIn, Math.min(maxBuyIn, buyInAmount));
    return recovery ? raw : wholeDiamonds ? Math.round(raw) : Math.round(raw * 100) / 100;
  }, [buyInAmount, effectiveMinBuyIn, maxBuyIn, recovery?.amount, wholeDiamonds]);

  // Calculate slider percentage
  const sliderPercent = useMemo(() => {
    const range = maxBuyIn - effectiveMinBuyIn;
    return range > 0 ? ((clampedBuyIn - effectiveMinBuyIn) / range) * 100 : 0;
  }, [clampedBuyIn, effectiveMinBuyIn, maxBuyIn]);

  // Check if user has enough balance. Unknown is not enough - and not "insufficient".
  const hasEnoughBalance = balanceKnown && accountBalance >= clampedBuyIn;
  const canConfirm =
    (!!recovery || (hasEnoughBalance && (!unlimitedBuyIn || minimumKnown))) &&
    (!wholeDiamonds || Number.isSafeInteger(clampedBuyIn));

  // Animate amount counter when buyInAmount changes
  useEffect(() => {
    if (!isOpen) return;

    if (recovery) {
      setDisplayAmount(recovery.amount);
      return;
    }
    countStartRef.current = displayAmount;
    const startTime = Date.now();
    const duration = 400;

    const animate = () => {
      const elapsed = Date.now() - startTime;
      const progress = Math.min(1, elapsed / duration);

      // Easing function for smooth spring-like animation
      const easeOut = 1 - Math.pow(1 - progress, 3);
      const current = countStartRef.current + (clampedBuyIn - countStartRef.current) * easeOut;

      setDisplayAmount(current);

      if (progress < 1) {
        animationFrameRef.current = requestAnimationFrame(animate);
      }
    };

    animationFrameRef.current = requestAnimationFrame(animate);

    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [clampedBuyIn, isOpen, recovery?.amount]);

  // Pulse confirm button when ready
  useEffect(() => {
    if (hasEnoughBalance) {
      setIsConfirmPulsing(true);
      const timer = setTimeout(() => setIsConfirmPulsing(false), 2000);
      return () => clearTimeout(timer);
    }
  }, [hasEnoughBalance]);

  /**
   * ESCAPE CLOSES THE SHEET (2026-08-28). Before this, the ONLY way out was
   * clicking the backdrop — unreachable by keyboard, and easy to miss on a
   * phone where the sheet fills the screen. Attached only while open so it
   * cannot swallow Escape for whatever is behind it, and it does not fire
   * mid-buy-in: a confirm already in flight must not be abandoned halfway.
   */
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isProcessing) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isProcessing, onClose]);

  /**
   * 2026-08-20: the MAX BUY-IN was not reachable by dragging.
   *
   * `<input type="range">` only emits values on the grid `min + n*step`, and
   * this slider is `min={minBuyIn} max={maxBuyIn} step={bigBlind}`. A table's
   * min/max are whole multiples of the blind, so on paper the grid lands
   * exactly on max — but `maxBuyIn` is routinely NOT the table maximum: it is
   * clamped to what the player can actually afford. A balance of 137.50 at a
   * 1/2 table gives max 137.50 against min 40, and the slider tops out at
   * 136 — the player cannot buy in for everything they have, and the label
   * right above the slider says 137.50.
   *
   * Same fix as the raise slider: keep the step grid, and treat the last grid
   * position as the true maximum.
   */
  const sliderGridMax = useMemo(() => {
    const step = bigBlind || 1;
    if (!(maxBuyIn > effectiveMinBuyIn)) return maxBuyIn;
    const steps = Math.floor((maxBuyIn - effectiveMinBuyIn) / step);
    return Math.round((effectiveMinBuyIn + steps * step) * 100) / 100;
  }, [effectiveMinBuyIn, maxBuyIn, bigBlind]);

  const handleSliderChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = Number(e.target.value);
      setBuyInAmount(raw >= sliderGridMax ? maxBuyIn : raw);
    },
    [sliderGridMax, maxBuyIn]
  );

  // Handle confirm
  const handleConfirm = useCallback(
    async (amountOverride?: number) => {
      const submitAmount =
        typeof amountOverride === 'number' && Number.isFinite(amountOverride) && amountOverride > 0
          ? amountOverride
          : clampedBuyIn;
      const canSubmit =
        typeof amountOverride === 'number'
          ? (!!recovery ||
              (balanceKnown &&
                accountBalance >= submitAmount &&
                submitAmount >= effectiveMinBuyIn &&
                (!unlimitedBuyIn || minimumKnown))) &&
            (!wholeDiamonds || Number.isSafeInteger(submitAmount))
          : canConfirm;
      if (!canSubmit || isProcessing) return;
      if (confirmInFlightRef.current) return;
      confirmInFlightRef.current = true;
      setConfirmError(null);
      setIsProcessing(true);
      try {
        try {
          soundService.playBuyInConfirm();
        } catch (audioError) {
          reportError(audioError, 'BuyInModal.confirm_sound_failed');
        }
        const confirmed = await onConfirm(submitAmount, autoRebuy);
        if (confirmed && typeof confirmed === 'object' && confirmed.status === 'rejected') {
          /* A frozen door says when it opens (Dan 2026-11-07). */
          setConfirmError(await withFreezeTime(confirmed.message));
        } else if (confirmed === false) {
          setConfirmError('Buy-In Not Yet Confirmed.');
          reportError(new Error('Buy-In Not Yet Confirmed.'), 'BuyInModal.buy_in_not_confirmed', {
            code: 'BUY_IN_NOT_CONFIRMED',
          });
        }
      } catch (err) {
        reportError(err, 'BuyInModal.onConfirm_threw', { code: 'BUY_IN_CONFIRM_FAILED' });
        setConfirmError(
          'Unable To Confirm Your Buy-In. Please Check Your Connection And Try Again.'
        );
      } finally {
        confirmInFlightRef.current = false;
        setIsProcessing(false);
      }
    },
    [
      clampedBuyIn,
      autoRebuy,
      canConfirm,
      isProcessing,
      onConfirm,
      recovery,
      balanceKnown,
      accountBalance,
      effectiveMinBuyIn,
      unlimitedBuyIn,
      minimumKnown,
      wholeDiamonds,
    ]
  );

  // Opt-in Auto-Buy-In On Waitlist Seat: fires once per modal open with the
  // clamped preferred BB buy-in when balance covers the effective minimum.
  // Fail-soft: if confirmation fails, the ref stays latched so the modal stays
  // open for manual confirmation without looping.
  useEffect(() => {
    if (!isOpen) {
      autoBuyInSubmittedRef.current = false;
      return;
    }
    if (
      !isWaitlistSeatOffer ||
      recovery ||
      isProcessing ||
      autoBuyInSubmittedRef.current ||
      !getAutoBuyInOnWaitlistSeat() ||
      !balanceKnown ||
      accountBalance < effectiveMinBuyIn ||
      (unlimitedBuyIn && !minimumKnown)
    ) {
      return;
    }
    const preferredRaw =
      defaultBuyIn && defaultBuyIn > 0
        ? Math.max(effectiveMinBuyIn, Math.min(maxBuyIn, defaultBuyIn))
        : Math.max(effectiveMinBuyIn, Math.min(maxBuyIn, accountBalance));
    const affordableRaw = Math.max(effectiveMinBuyIn, Math.min(preferredRaw, accountBalance));
    const targetAmount = wholeDiamonds
      ? Math.round(affordableRaw)
      : Math.round(affordableRaw * 100) / 100;
    if (
      !Number.isFinite(targetAmount) ||
      targetAmount < effectiveMinBuyIn ||
      targetAmount > accountBalance ||
      (wholeDiamonds && !Number.isSafeInteger(targetAmount))
    ) {
      return;
    }
    autoBuyInSubmittedRef.current = true;
    void handleConfirm(targetAmount);
  }, [
    isOpen,
    isWaitlistSeatOffer,
    recovery,
    isProcessing,
    balanceKnown,
    accountBalance,
    effectiveMinBuyIn,
    maxBuyIn,
    defaultBuyIn,
    unlimitedBuyIn,
    minimumKnown,
    wholeDiamonds,
    handleConfirm,
  ]);

  if (!isOpen) return null;

  const minPressed = !recovery && Math.abs(clampedBuyIn - effectiveMinBuyIn) < 0.005;
  const maxPressed = !recovery && Math.abs(clampedBuyIn - maxBuyIn) < 0.005;
  const bigBlinds = bigBlind > 0 ? Math.round(clampedBuyIn / bigBlind) : 0;
  const primaryLabel = isProcessing
    ? 'Joining'
    : recovery
      ? 'Retry Original Buy-In'
      : unlimitedBuyIn && !minimumKnown
        ? 'Buy-In Unavailable'
        : hasEnoughBalance
          ? wholeDiamonds
            ? 'Buy In With Diamonds'
            : 'Buy Chips'
          : balanceKnown
            ? 'Insufficient Balance'
            : 'Balance Unavailable';

  if (purchaseKind === 'rebuy') {
    const unit = wholeDiamonds ? 'Diamonds' : 'Chips';
    const closeRebuy = () => {
      if (!confirmInFlightRef.current && !isProcessing) onClose();
    };
    return (
      <div className="buy-in-modal__overlay addon-console__overlay" onClick={closeRebuy}>
        <div
          className="addon-console"
          ref={rebuyDialogRef}
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-labelledby="buy-in-modal-title"
        >
          <PurchaseConsole
            title="Rebuy Available"
            titleId="buy-in-modal-title"
            subtitle="Choose Your Rebuy Amount"
            status={
              <>
                <input
                  type="number"
                  className="purchase-console__amount"
                  aria-label="Buy-In Amount"
                  min={effectiveMinBuyIn}
                  max={maxBuyIn}
                  step={wholeDiamonds ? 1 : 0.01}
                  value={buyInAmount}
                  onBlur={() => setBuyInAmount(clampedBuyIn)}
                  disabled={isProcessing || !!recovery}
                  onChange={(e) => setBuyInAmount(Number(e.target.value))}
                />
                <span>{unit}</span>
              </>
            }
            rows={[
              <React.Fragment key="cost">
                <span>Rebuy Cost</span>
                <strong>
                  <PurchaseText>{`${formatAmount(clampedBuyIn, currency)} ${unit}`}</PurchaseText>
                </strong>
              </React.Fragment>,
              <React.Fragment key="range">
                <span>Allowed Range</span>
                <strong>
                  <PurchaseText>
                    {unlimitedBuyIn && !minimumKnown
                      ? '-'
                      : unlimitedBuyIn
                        ? `${formatAmount(effectiveMinBuyIn, currency)} Min / No Maximum`
                        : `${formatAmount(effectiveMinBuyIn, currency)} - ${formatAmount(maxBuyIn, currency)}`}
                  </PurchaseText>
                </strong>
              </React.Fragment>,
              <React.Fragment key="balance">
                <span>Your Balance</span>
                <strong>
                  <PurchaseText>
                    {balanceKnown
                      ? `${formatAmount(accountBalance, currency)} ${unit}`
                      : 'Unavailable'}
                  </PurchaseText>
                </strong>
              </React.Fragment>,
            ]}
            secondary={
              onLeave
                ? {
                    label: 'Leave',
                    'aria-label': 'Leave Table',
                    onClick: () => {
                      if (!confirmInFlightRef.current && !isProcessing) onLeave();
                    },
                    disabled: isProcessing,
                  }
                : {
                    label: 'Close',
                    'aria-label': 'Close Buy-In',
                    onClick: closeRebuy,
                    disabled: isProcessing,
                  }
            }
            primary={{
              label: isProcessing
                ? 'Joining'
                : canConfirm
                  ? `Rebuy ${formatAmount(clampedBuyIn, currency)}`
                  : primaryLabel,
              onClick: () => void handleConfirm(),
              disabled: !canConfirm || isProcessing,
            }}
            onClose={closeRebuy}
            closeDisabled={isProcessing}
            amountControls={
              <>
                <button
                  type="button"
                  aria-label="Buy In For The Minimum"
                  disabled={isProcessing || !!recovery}
                  onClick={() => setBuyInAmount(effectiveMinBuyIn)}
                >
                  Min
                </button>
                <button
                  type="button"
                  disabled={isProcessing || !!recovery}
                  onClick={() =>
                    setBuyInAmount(effectiveMinBuyIn + (maxBuyIn - effectiveMinBuyIn) * 0.33)
                  }
                >
                  33%
                </button>
                <button
                  type="button"
                  disabled={isProcessing || !!recovery}
                  onClick={() =>
                    setBuyInAmount(effectiveMinBuyIn + (maxBuyIn - effectiveMinBuyIn) * 0.66)
                  }
                >
                  66%
                </button>
                <button
                  type="button"
                  aria-label="Buy In For The Maximum"
                  disabled={isProcessing || !!recovery}
                  onClick={() => setBuyInAmount(maxBuyIn)}
                >
                  Max
                </button>
              </>
            }
            messages={
              <>
                {countdown !== undefined && <p>{countdown}s Remaining</p>}
                {confirmError && <p role="alert">{confirmError}</p>}
                {!balanceKnown && onRetryBalance && (
                  <button type="button" onClick={onRetryBalance}>
                    Retry
                  </button>
                )}
                {!recovery && !hasEnoughBalance && balanceKnown && onTopUp && (
                  <button
                    type="button"
                    onClick={onTopUp}
                    disabled={isProcessing}
                    aria-label="Top Up Account"
                  >
                    Top Up
                  </button>
                )}
                {!recovery && !hasEnoughBalance && balanceKnown && onPlayDiamonds && (
                  <DiamondsToChipsButton
                    clubId={diamondGamesClubId}
                    enabled={isOpen && !isProcessing}
                    size="compact"
                    onGo={onPlayDiamonds}
                  />
                )}
              </>
            }
          />
        </div>
      </div>
    );
  }

  return (
    /**
     * ACCESSIBILITY 2026-08-28. This is the modal every player passes through
     * to sit down, and it had no dialog semantics at all: no role, no
     * aria-modal, no accessible name, and no Escape handler - the backdrop
     * click was the only way out, which is not reachable by keyboard. The
     * overlay must not be aria-hidden: that would hide the dialog and its
     * error messages from assistive technology too.
     *
     * THE MASTER (2026-09-04, approved 2026-09-08). The sheet is Dan's spade
     * PLO master - the render every Omaha card on a phone is drawn from - cut
     * into its head (crest, header well, pill slot), a stage on the rails, and
     * its deck (the four bays, the two plates, the chip). Table name and
     * BUY-IN sit in the header well, the countdown in the well's painted pill
     * slot; the stage holds the one control the master does not paint - the
     * slider, which goes UP AND DOWN (Dan 2026-09-05: a side-to-side drag is
     * the table-switch gesture) - beside the live amount; the bays print
     * MIN / BB / MAX / BALANCE (MIN and MAX snap the amount when tapped); and
     * CLOSE / BUY CHIPS are the plates painted into the foot. Nothing else is
     * drawn or stuck on. Every figure prints exactly (46.07, 1,234.56): they
     * are the terms of the buy-in and the balance they are judged against.
     */
    <div
      className="buy-in-modal__overlay"
      onClick={() => {
        if (!confirmInFlightRef.current && !isProcessing) onClose();
      }}
    >
      <div
        className="buy-in-modal ac-popup"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="buy-in-modal-title"
      >
        <div className="buy-in-modal__master">
          {/* ── Head: the master's header well ─────────────────────────── */}
          <div className="buy-in-modal__head">
            <ZoneText
              text={tableName || 'Take Your Seat'}
              className="sc__eyebrow sc-ink--blue"
              style={zonePct(SPADE_CONSOLE_ZONES.eyebrow, SPADE_CONSOLE_W, SPADE_CONSOLE_TOP_H)}
            />
            <h2
              id="buy-in-modal-title"
              className="sc-zone sc__title sc-ink--silver buy-in-modal__title"
              style={zonePct(SPADE_CONSOLE_ZONES.title, SPADE_CONSOLE_W, SPADE_CONSOLE_TOP_H)}
            >
              <span>Buy-In</span>
            </h2>
            {countdown !== undefined && (
              <ZoneText
                text={`${countdown}s`}
                className={`sc__pill buy-in-modal__countdown ${countdown <= 10 ? 'sc-ink--red' : 'sc-ink--gold'}`}
                style={zonePct(SPADE_CONSOLE_ZONES.pill, SPADE_CONSOLE_W, SPADE_CONSOLE_TOP_H)}
              />
            )}
          </div>

          {/* ── Stage: the vertical slider beside the live amount ──────── */}
          <div className="buy-in-modal__stage">
            {!recovery && (
              <div className="buy-in-modal__slider-container">
                <input
                  type="range"
                  className="buy-in-modal__slider"
                  min={effectiveMinBuyIn}
                  max={maxBuyIn}
                  value={clampedBuyIn}
                  onChange={handleSliderChange}
                  step={bigBlind}
                  aria-label="Buy-In Amount"
                  aria-orientation="vertical"
                  style={
                    {
                      '--slider-percent': `${sliderPercent}%`,
                    } as React.CSSProperties
                  }
                />
              </div>
            )}
            <div className="buy-in-modal__current-amount">
              {gameTypeName && (
                <span
                  className="buy-in-modal__game-type sc-ink--gold"
                  data-testid="buy-in-game-type"
                >
                  {gameTypeName}
                </span>
              )}
              <span className="sc-label sc-ink--blue">
                {recovery ? 'Original Buy-In' : wholeDiamonds ? 'Diamonds' : 'Chips'}
              </span>
              <span className="buy-in-modal__amount-value sc-ink--silver" aria-live="polite">
                {formatAmount(displayAmount, currency)}
              </span>
              {recovery && !isProcessing && (
                <p role="status" className="sc-copy sc-copy--center buy-in-modal__recovery">
                  Your {formatAmount(recovery.amount, currency)} Chip Buy-In For Seat{' '}
                  {recovery.seat} Needs Confirmation. We Will Check It Before Retrying The Same
                  Buy-In.
                </p>
              )}
              {/* OWNER INSTRUCTION 2026-11-14 (Dan): the sheet says WHY its minimum
                  is higher. `cashoutRestriction` is set only when the server
                  answered that the rejoin floor is what raised it, and that
                  floor is the stack the player left this game with. */}
              {!recovery && !confirmError && cappedCashoutRestriction > 0 && (
                <p
                  role="note"
                  className="sc-copy sc-copy--center buy-in-modal__rejoin-floor"
                  data-testid="buy-in-rejoin-floor"
                >
                  You Left This Game With {formatAmount(cappedCashoutRestriction, currency)}. Your
                  Minimum Buy In Is {formatAmount(effectiveMinBuyIn, currency)}.
                  {rejoinFloorCountdown ? ` ${rejoinFloorCountdown}.` : ''}
                </p>
              )}
              {confirmError && !recovery && (
                <p role="alert" className="sc-copy sc-copy--center sc-ink--red buy-in-modal__error">
                  {confirmError}
                </p>
              )}
              {!balanceKnown && onRetryBalance && (
                <button
                  type="button"
                  className="buy-in-modal__balance-retry sc-ink--blue"
                  onClick={onRetryBalance}
                >
                  Retry
                </button>
              )}
            </div>
            {!recovery && !hasEnoughBalance && balanceKnown && onPlayDiamonds && (
              <div className="buy-in-modal__diamonds-door">
                <DiamondsToChipsButton
                  clubId={diamondGamesClubId}
                  enabled={isOpen && !isProcessing}
                  size="compact"
                  onGo={onPlayDiamonds}
                />
              </div>
            )}
          </div>

          {/* ── Deck: the four bays, the two plates, the chip ──────────── */}
          <div className="buy-in-modal__deck">
            <BayLabel zone={BUY_IN_ZONES.bays[0].label} text="Min" />
            <BayLabel zone={BUY_IN_ZONES.bays[1].label} text="BB" />
            <BayLabel
              zone={BUY_IN_ZONES.bays[2].label}
              text={unlimitedBuyIn ? 'Available' : 'Max'}
            />
            <BayLabel zone={BUY_IN_ZONES.bays[3].label} text="Balance" />
            <BayButton
              zone={BUY_IN_ZONES.bays[0].value}
              text={
                unlimitedBuyIn && !minimumKnown ? '-' : formatAmount(effectiveMinBuyIn, currency)
              }
              ink={minPressed ? 'white' : 'silver'}
              label="Buy In For The Minimum"
              pressed={minPressed}
              onClick={() => setBuyInAmount(effectiveMinBuyIn)}
              disabled={!!recovery}
            />
            <BayValue
              zone={BUY_IN_ZONES.bays[1].value}
              text={bigBlinds > 0 ? `${bigBlinds}BB` : '0'}
              ink="silver"
            />
            <BayButton
              zone={BUY_IN_ZONES.bays[2].value}
              text={formatAmount(maxBuyIn, currency)}
              ink={maxPressed ? 'white' : 'silver'}
              label="Buy In For The Maximum"
              pressed={maxPressed}
              onClick={() => setBuyInAmount(maxBuyIn)}
              disabled={!!recovery}
            />
            <BayValue
              zone={BUY_IN_ZONES.bays[3].value}
              text={balanceKnown ? formatAmount(accountBalance, currency) : 'Unavailable'}
              ink={!balanceKnown ? 'muted' : hasEnoughBalance ? 'silver' : 'red'}
              className={`buy-in-modal__balance-value ${balanceKnown && !hasEnoughBalance ? 'buy-in-modal__balance-value--insufficient' : ''}`}
            />

            {/* AUTO REBUY REMOVED 2026-08-20.
                The checkbox told the player: "When your stack drops to 50% of the
                initial buy-in, it will be automatically replenished." Nothing
                implemented that. `atomic_table_buyin` writes `table_seats.auto_rebuy`
                and NO code anywhere - SQL function, engine, or client - ever reads
                the column back; verified in production, 0 of 38,390 seat rows had it
                set. The one server-side auto-rebuy path is horse-only and its body is
                an explicit no-op. The threshold was a hardcoded `50` whose setter had
                no call sites.
                So a player could tick it, bust, and sit at zero waiting for a top-up
                that was never coming. Promising to protect someone's seat and then
                not doing it is worse than not offering it. If this is wanted, it
                needs a real server-side implementation and a product decision about
                automatically spending a player's wallet while they are away. */}

            {/* The plates painted into the foot: CLOSE on steel; BUY CHIPS (or
                the retry, or the reason it cannot proceed) on the blue glass. */}
            {!recovery && !hasEnoughBalance && balanceKnown && onTopUp ? (
              <PlateButton
                zone={BUY_IN_ZONES.secondaryAction}
                canvasH={BUY_IN_DECK_H}
                label="Top Up"
                ink="gold"
                disabled={isProcessing}
                onClick={onTopUp}
                aria-label="Top Up Account"
              />
            ) : isWaitlistSeatOffer ? (
              <PlateButton
                zone={BUY_IN_ZONES.secondaryAction}
                canvasH={BUY_IN_DECK_H}
                label="Pass Seat"
                disabled={isProcessing}
                onClick={() => {
                  if (!confirmInFlightRef.current && !isProcessing) {
                    if (onPassSeat) onPassSeat();
                    else onClose();
                  }
                }}
                aria-label="Pass Seat"
              />
            ) : (
              <PlateButton
                zone={BUY_IN_ZONES.secondaryAction}
                canvasH={BUY_IN_DECK_H}
                label="Close"
                disabled={isProcessing}
                onClick={() => {
                  if (!confirmInFlightRef.current && !isProcessing) onClose();
                }}
                aria-label="Close Buy-In"
              />
            )}
            <PlateButton
              zone={BUY_IN_ZONES.primaryAction}
              canvasH={BUY_IN_DECK_H}
              label={primaryLabel}
              ink={canConfirm ? 'white' : 'red'}
              className={`buy-in-modal__confirm ${primaryLabel.length > 12 ? 'buy-in-modal__confirm--long' : ''} ${!canConfirm ? 'buy-in-modal__confirm--disabled' : ''} ${isConfirmPulsing ? 'buy-in-modal__confirm--pulse' : ''} ${isProcessing ? 'buy-in-modal__confirm--processing' : ''}`}
              onClick={() => void handleConfirm()}
              disabled={!canConfirm || isProcessing}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── The master's deck and its zones (pixels on the 1000-wide master) ──── */

const BUY_IN_ASSET_ROOT = `${import.meta.env.BASE_URL}assets/club-buttons/popups/buy-in-v1`;
export const BUY_IN_ASSETS = {
  /* The master's rows 350-1135: the four bays (labels lifted), the plates,
     the chip. The head is the console's own top slice. */
  deck: `${BUY_IN_ASSET_ROOT}/deck-d5664b815000.png`,
  reference: `${BUY_IN_ASSET_ROOT}/source/approved-reference-37716019dbbf.png`,
} as const;
export const BUY_IN_DECK_H = 627;
const DECK_Y = 350;

const bay = (x: number) => ({
  label: { x, y: 418 - DECK_Y, width: 129, height: 40 },
  value: { x: x - 8, y: 501 - DECK_Y, width: 145, height: 136 },
});

export const BUY_IN_ZONES = {
  bays: [bay(127), bay(335), bay(539), bay(743)],
  secondaryAction: { x: 100, y: 746 - DECK_Y, width: 381, height: 129 },
  primaryAction: { x: 520, y: 746 - DECK_Y, width: 381, height: 129 },
} as const;

type BuyInZone = { x: number; y: number; width: number; height: number };

export function BayLabel({ zone, text }: { zone: BuyInZone; text: string }) {
  return (
    <ZoneText
      text={text}
      className="buy-in-modal__bay-label sc-ink--blue"
      style={zonePct(zone, SPADE_CONSOLE_W, BUY_IN_DECK_H)}
    />
  );
}

export function BayValue({
  zone,
  text,
  ink,
  className = '',
}: {
  zone: BuyInZone;
  text: string;
  ink: ConsoleInk;
  className?: string;
}) {
  return (
    <ZoneText
      as="strong"
      text={text}
      className={`buy-in-modal__bay-value sc-ink--${ink} ${className}`.trim()}
      style={zonePct(zone, SPADE_CONSOLE_W, BUY_IN_DECK_H)}
      minRatio={0.4}
    />
  );
}

/* A bay that is also a button. It paints nothing over the master; its
   state is the ink. */
function BayButton({
  zone,
  text,
  ink,
  pressed,
  label,
  className = '',
  onClick,
  disabled,
}: {
  zone: BuyInZone;
  text: string;
  ink: 'silver' | 'white' | 'red' | 'muted';
  pressed?: boolean;
  label: string;
  className?: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  const ref = useFitText<HTMLSpanElement>(text, 1, 0.4);
  return (
    <button
      type="button"
      className={`buy-in-modal__bay-button ${className}`.trim()}
      style={zonePct(zone, SPADE_CONSOLE_W, BUY_IN_DECK_H)}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      disabled={disabled}
    >
      <span ref={ref} className={`buy-in-modal__bay-value sc-ink--${ink}`}>
        {text}
      </span>
    </button>
  );
}

export default BuyInModal;
