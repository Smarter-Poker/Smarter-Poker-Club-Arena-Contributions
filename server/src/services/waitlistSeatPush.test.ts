import { describe, expect, it, vi } from 'vitest';
import {
  buildWaitlistSeatDeepLink,
  buildWaitlistSeatOpenPushPayload,
  pushWaitlistSeatOpen,
  pushWaitlistSeatOpenNow,
} from './waitlistSeatPush.js';

describe('waitlistSeatPush', () => {
  it('builds the /hub/club-arena/table/<table_id>?buyin=1 deep-link and Title-Cased copy with no em dashes', () => {
    const tableId = 'a1b2c3d4-0000-4000-8000-000000000001';
    expect(buildWaitlistSeatDeepLink(tableId)).toBe(`/hub/club-arena/table/${tableId}?buyin=1`);

    const payload = buildWaitlistSeatOpenPushPayload({
      tableId,
      tableName: 'Bellagio 1/2 NLH',
      holdSeconds: 60,
      notificationId: 'notif-1',
    });

    expect(payload.type).toBe('waitlist_seat_open');
    expect(payload.priority).toBe('high');
    expect(payload.url).toBe(`/hub/club-arena/table/${tableId}?buyin=1`);
    expect(payload.title).toBe('Seat Open: Bellagio 1/2 NLH');
    expect(payload.body).toBe(
      'Your Seat At Bellagio 1/2 NLH Is Held For 60 Seconds. Tap To Sit Down Now.'
    );
    expect(payload.title).not.toContain('\u2014');
    expect(payload.body).not.toContain('\u2014');
    expect(payload.data).toEqual({
      type: 'waitlist_seat_open',
      table_id: tableId,
      url: `/hub/club-arena/table/${tableId}?buyin=1`,
      notification_id: 'notif-1',
      hold_expires_in_seconds: 60,
    });
  });

  it('returns credentials_absent cleanly without calling fetch when push secret is missing', async () => {
    const fetchMock = vi.fn();
    const res = await pushWaitlistSeatOpenNow(
      'human-1',
      { tableId: 'tbl-1', tableName: 'Test Table' },
      { env: {}, fetchImpl: fetchMock as unknown as typeof fetch }
    );
    expect(res).toEqual({ sent: false, reason: 'credentials_absent' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips horse players and never dispatches a push for them', async () => {
    const fetchMock = vi.fn();
    const res = await pushWaitlistSeatOpenNow(
      'horse-1',
      { tableId: 'tbl-1', tableName: 'Test Table' },
      {
        env: { PUSH_DISPATCH_SECRET: 'secret-123' },
        isHorseUser: async () => true,
        fetchImpl: fetchMock as unknown as typeof fetch,
      }
    );
    expect(res).toEqual({ sent: false, reason: 'horse_skipped' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('dispatches a high-priority push with deep-link URL for a human player when configured', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const tableId = 'tbl-99';
    const res = await pushWaitlistSeatOpenNow(
      'human-42',
      { tableId, tableName: 'Vegas 2/5', holdSeconds: 45, notificationId: 'n-42' },
      {
        env: {
          PUSH_DISPATCH_URL: 'https://push.example/send',
          PUSH_DISPATCH_SECRET: 'tok-xyz',
        },
        isHorseUser: async () => false,
        fetchImpl: fetchMock as unknown as typeof fetch,
      }
    );

    expect(res).toEqual({ sent: true, url: `/hub/club-arena/table/${tableId}?buyin=1` });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://push.example/send');
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body));
    expect(body.userId).toBe('human-42');
    expect(body.type).toBe('waitlist_seat_open');
    expect(body.priority).toBe('high');
    expect(body.url).toBe(`/hub/club-arena/table/${tableId}?buyin=1`);
  });

  it('returns http_<status> cleanly when the push relay rejects the request', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    const res = await pushWaitlistSeatOpenNow(
      'human-42',
      { tableId: 'tbl-503', isHorse: false },
      {
        env: { PUSH_DISPATCH_SECRET: 'tok-xyz' },
        fetchImpl: fetchMock as unknown as typeof fetch,
      }
    );
    expect(res).toEqual({
      sent: false,
      reason: 'http_503',
      url: '/hub/club-arena/table/tbl-503?buyin=1',
    });
  });

  it('fire-and-forget wrapper never throws even with missing credentials or invalid input', () => {
    expect(() => pushWaitlistSeatOpen('', { tableId: '' })).not.toThrow();
    expect(() => pushWaitlistSeatOpen('human-1', { tableId: 'tbl-1' })).not.toThrow();
  });
});
