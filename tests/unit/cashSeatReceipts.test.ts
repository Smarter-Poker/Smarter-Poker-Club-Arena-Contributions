import { describe, expect, it, vi } from 'vitest';
import {
  cashSeatRefusalKind,
  createCashSeatReceiptRecorder,
  type CashSeatReceiptSend,
} from '../../src/lib/cashSeatReceipts';

const T0 = Date.parse('2026-12-07T18:00:00Z');
const offer = {
  id: 'offer-1',
  userId: 'player',
  tableId: 'table-1',
  notifiedAt: '2026-12-07T18:00:00.123456Z',
  holdExpiresAt: '2026-12-07T18:01:00Z',
};

function fakeDoc(state: 'visible' | 'hidden') {
  const listeners = new Map<string, Set<() => void>>();
  return {
    visibilityState: state as string,
    addEventListener: (t: string, fn: () => void) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t)!.add(fn);
    },
    removeEventListener: (t: string, fn: () => void) => listeners.get(t)?.delete(fn),
    fire(t: string) {
      for (const fn of [...(listeners.get(t) ?? [])]) fn();
    },
    count: (t: string) => listeners.get(t)?.size ?? 0,
  };
}

function setup(state: 'visible' | 'hidden' = 'visible', answer: unknown = { data: { ok: true } }) {
  let now = T0 + 2_000;
  const send = vi.fn<CashSeatReceiptSend>(async () => answer);
  const doc = fakeDoc(state);
  const rec = createCashSeatReceiptRecorder({ send, now: () => now, doc: () => doc });
  return { rec, send, doc, advance: (ms: number) => (now += ms) };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('cash seat receipts from the device', () => {
  it('sends the exact offer generation the server holds, once per stage', async () => {
    const { rec, send } = setup();
    rec.record(offer, 'delivered');
    rec.record(offer, 'delivered');
    rec.record({ ...offer }, 'delivered');
    await flush();
    expect(send).toHaveBeenCalledExactlyOnceWith({
      p_offer_id: 'offer-1',
      p_offered_at: '2026-12-07T18:00:00.123456Z',
      p_stage: 'delivered',
      p_reason: null,
    });
  });

  it('treats a re-offer of the same row as a new generation', async () => {
    const { rec, send } = setup();
    rec.record(offer, 'delivered');
    rec.record({ ...offer, notifiedAt: '2026-12-07T18:02:00Z' }, 'delivered');
    await flush();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('records displayed at once on a visible page', async () => {
    const { rec, send } = setup('visible');
    rec.markDisplayedWhenVisible(offer);
    await flush();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ p_stage: 'displayed' }));
  });

  it('a background tab records displayed only when it comes to the front while the hold is live', async () => {
    const { rec, send, doc } = setup('hidden');
    rec.markDisplayedWhenVisible(offer);
    await flush();
    expect(send).not.toHaveBeenCalled();
    doc.fire('visibilitychange'); // still hidden
    expect(send).not.toHaveBeenCalled();
    doc.visibilityState = 'visible';
    doc.fire('visibilitychange');
    doc.fire('visibilitychange');
    await flush();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ p_stage: 'displayed' }));
    expect(doc.count('visibilitychange')).toBe(0);
  });

  it('a Home Screen app resumed after the hold lapsed never claims the offer was seen', async () => {
    const { rec, send, doc, advance } = setup('hidden');
    rec.markDisplayedWhenVisible(offer);
    advance(120_000);
    doc.visibilityState = 'visible';
    doc.fire('visibilitychange');
    await flush();
    expect(send).not.toHaveBeenCalled();
    expect(doc.count('visibilitychange')).toBe(0);
  });

  it('closing the sheet before the page is visible records nothing', async () => {
    const { rec, send, doc } = setup('hidden');
    const stop = rec.markDisplayedWhenVisible(offer);
    stop();
    doc.visibilityState = 'visible';
    doc.fire('visibilitychange');
    await flush();
    expect(send).not.toHaveBeenCalled();
  });

  it('a lost answer may be sent again; a server answer is final', async () => {
    const fail = setup('visible');
    fail.send.mockRejectedValueOnce(new Error('offline'));
    fail.rec.record(offer, 'delivered');
    await flush();
    fail.rec.record(offer, 'delivered');
    await flush();
    expect(fail.send).toHaveBeenCalledTimes(2);

    const refused = setup('visible', { data: { ok: false, reason: 'not_your_offer' } });
    refused.rec.record(offer, 'delivered');
    await flush();
    refused.rec.record(offer, 'delivered');
    await flush();
    expect(refused.send).toHaveBeenCalledTimes(1);
  });

  it('never throws into the seat path when sending throws', () => {
    const rec = createCashSeatReceiptRecorder({
      send: () => {
        throw new Error('boom');
      },
    });
    expect(() => rec.record(offer, 'delivered')).not.toThrow();
  });

  it('knows the live offer for a table only after delivery and until its hold ends', () => {
    const { rec, advance } = setup();
    expect(rec.liveOfferFor('table-1')).toBeNull();
    rec.record(offer, 'delivered');
    expect(rec.liveOfferFor('table-1')).toEqual(offer);
    expect(rec.liveOfferFor('table-2')).toBeNull();
    advance(60_000);
    expect(rec.liveOfferFor('table-1')).toBeNull();
  });

  it('sends a refusal with its kind', async () => {
    const { rec, send } = setup();
    rec.record(offer, 'buy_in_refused', cashSeatRefusalKind({ message: 'INSUFFICIENT_CHIPS:40' }));
    await flush();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ p_stage: 'buy_in_refused', p_reason: 'insufficient_funds' })
    );
    expect(cashSeatRefusalKind(new Error('SEAT_RESERVED:x'))).toBe('other');
  });
});
