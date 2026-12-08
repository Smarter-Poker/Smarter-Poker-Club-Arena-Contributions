/**
 * THE PLAYER'S SIDE OF A CASH SEAT OFFER, RECORDED (2026-12-07)
 *
 * The database records that a seat was offered and how the request ended
 * (smarter_private.cash_seat_receipts, migration 20261207180428). Only the
 * player's device can say the offer ARRIVED and was actually ON SCREEN, so it
 * tells the server through public.fn_cash_seat_receipt:
 *
 *   delivered         the offer reached this app (even in a background tab)
 *   displayed         the buy-in sheet for it was open on a VISIBLE page while
 *                     the hold was still live
 *   buy_in_submitted  the player pressed buy-in for it
 *   buy_in_refused    the buy-in was refused (insufficient_funds or other)
 *
 * Measurement only: nothing here waits on, retries into, or changes a seat.
 * Every call is fire-and-forget and swallows its own failure. Each stage is
 * sent once per offer generation (`id:notifiedAt`); the server is idempotent
 * as well, so a duplicate that slips through records nothing.
 *
 * A background tab or an iPhone Home Screen app that resumes records
 * "displayed" only when the page becomes visible with the sheet still open
 * and the hold not yet expired: a sheet painted behind a locked screen was not
 * seen, and an offer that lapsed while the phone slept was not seen either.
 */
import {
  cashSeatOfferKey,
  type CashSeatOfferArrival,
} from '../components/common/waitlistSeatOffer';

export type CashSeatReceiptStage =
  | 'delivered'
  | 'displayed'
  | 'buyin_opened'
  | 'buy_in_submitted'
  | 'buy_in_refused'
  | 'seated';
export type CashSeatRefusal = 'insufficient_funds' | 'other';

export interface CashSeatReceiptSend {
  (args: {
    p_offer_id: string;
    p_offered_at: string;
    p_stage: CashSeatReceiptStage;
    p_reason: CashSeatRefusal | null;
  }): Promise<unknown>;
}

interface VisibilityDocument {
  visibilityState: string;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

export interface CashSeatReceiptRecorder {
  record(offer: CashSeatOfferArrival, stage: CashSeatReceiptStage, reason?: CashSeatRefusal): void;
  /** Records "displayed" now if the page is visible, otherwise when it next becomes visible. */
  markDisplayedWhenVisible(offer: CashSeatOfferArrival): () => void;
  /** The live offer this app most recently received for a table, if any. */
  liveOfferFor(tableId: string | undefined): CashSeatOfferArrival | null;
}

const MAX_REMEMBERED = 128;

export function createCashSeatReceiptRecorder(deps: {
  send: CashSeatReceiptSend;
  now?: () => number;
  doc?: () => VisibilityDocument | undefined;
}): CashSeatReceiptRecorder {
  const now = deps.now ?? (() => Date.now());
  const doc = deps.doc ?? (() => (typeof document === 'undefined' ? undefined : document));
  const sent = new Map<string, Set<CashSeatReceiptStage>>();
  const latestByTable = new Map<string, CashSeatOfferArrival>();

  const live = (offer: CashSeatOfferArrival) => {
    const until = Date.parse(offer.holdExpiresAt);
    return Number.isFinite(until) && until > now();
  };

  function record(
    offer: CashSeatOfferArrival,
    stage: CashSeatReceiptStage,
    reason?: CashSeatRefusal
  ) {
    if (!offer?.id || !offer.notifiedAt) return;
    const key = cashSeatOfferKey(offer);
    let stages = sent.get(key);
    if (stages?.has(stage)) return;
    if (!stages) {
      if (sent.size >= MAX_REMEMBERED) sent.delete(sent.keys().next().value!);
      stages = new Set();
      sent.set(key, stages);
    }
    stages.add(stage);
    if (stage === 'delivered' || stage === 'buyin_opened') {
      if (latestByTable.size >= MAX_REMEMBERED)
        latestByTable.delete(latestByTable.keys().next().value!);
      latestByTable.set(offer.tableId, offer);
    }
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(
        deps.send({
          p_offer_id: offer.id,
          p_offered_at: offer.notifiedAt,
          p_stage: stage,
          p_reason: stage === 'buy_in_refused' ? (reason ?? 'other') : null,
        })
      );
    } catch {
      pending = Promise.reject(new Error('send_threw'));
    }
    pending
      .then((result) => {
        // A transport failure (no answer) may be tried again by a later
        // event; a server answer, even a refusal, is final for this stage.
        const failed =
          result &&
          typeof result === 'object' &&
          'error' in result &&
          (result as { error: unknown }).error;
        if (failed) stages!.delete(stage);
      })
      .catch(() => {
        stages!.delete(stage);
      });
  }

  function markDisplayedWhenVisible(offer: CashSeatOfferArrival): () => void {
    const d = doc();
    const tryNow = () => {
      if (!live(offer)) return true; // lapsed: never "seen"
      const page = doc();
      if (page && page.visibilityState !== 'visible') return false;
      record(offer, 'displayed');
      return true;
    };
    if (tryNow() || !d) return () => {};
    let done = false;
    const onChange = () => {
      if (done) return;
      if (tryNow()) stop();
    };
    const stop = () => {
      done = true;
      d.removeEventListener('visibilitychange', onChange);
      if (typeof window !== 'undefined') window.removeEventListener('pageshow', onChange);
    };
    d.addEventListener('visibilitychange', onChange);
    if (typeof window !== 'undefined') window.addEventListener('pageshow', onChange);
    return stop;
  }

  function liveOfferFor(tableId: string | undefined): CashSeatOfferArrival | null {
    if (!tableId) return null;
    const offer = latestByTable.get(tableId);
    return offer && live(offer) ? offer : null;
  }

  return { record, markDisplayedWhenVisible, liveOfferFor };
}

/** The app's recorder: one RPC per stage, loaded lazily so it costs nothing until an offer arrives. */
export const cashSeatReceipts = createCashSeatReceiptRecorder({
  send: async (args) => {
    const { supabase } = await import('./supabase');
    return supabase.rpc('fn_cash_seat_receipt', args);
  },
});

/** Classifies a refused buy-in for the receipt; the server keeps only two words. */
export function cashSeatRefusalKind(error: unknown): CashSeatRefusal {
  const text = String(
    typeof error === 'object' && error !== null && 'message' in error
      ? (error as { message: unknown }).message
      : error
  );
  return /INSUFFICIENT/i.test(text) ? 'insufficient_funds' : 'other';
}
