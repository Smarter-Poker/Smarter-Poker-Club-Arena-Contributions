/**
 * HARDENING TESTS — WAITLIST AUTO-SEAT DELIVERY & RECOVERY (Dan 2026-12-07)
 *
 * Root cause of players receiving only a "Seat Open" notification instead of
 * being auto-taken to the table:
 *   1. `GlobalWaitlistListener`'s user-scoped `table_waitlist` channel
 *      (`global-waitlist-auto-seat-watch`) had no `MasterBus` channel factory
 *      and no `CHANNEL_ERROR`/`TIMED_OUT`/`CLOSED` reconnect logic, so a socket
 *      hiccup or health-monitor reap killed auto-navigation permanently.
 *   2. `decideSeatOffer` rejected `INSERT` events even when `status === 'notified'`.
 *   3. `waitlist_seat_open` arriving on the authenticated `notifications`
 *      realtime channel (`useHeaderDataStore`) never woke `GlobalWaitlistListener`
 *      to read the authoritative `table_waitlist` hold and auto-navigate.
 *   4. Joining a game waitlist (`fn_cash_game_join` -> waitlisted) armed no
 *      bounded visible-tab safety-net check if both realtime channels dropped.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideSeatOffer } from '../../src/components/common/waitlistSeatOffer';

const ROOT = join(__dirname, '../..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('waitlist auto-seat hardening (Dan 2026-12-07)', () => {
  it('decideSeatOffer accepts direct INSERT with status=notified as well as UPDATE', () => {
    const row = {
      status: 'notified',
      table_id: 'table-123',
      notified_at: '2026-12-08T02:00:12.000Z',
      hold_expires_at: '2026-12-08T02:01:12.000Z',
    };
    expect(decideSeatOffer({ eventType: 'INSERT', row, remembered: undefined })).toEqual({
      action: 'offer',
      tableId: 'table-123',
      deadline: '2026-12-08T02:01:12.000Z',
    });
    expect(
      decideSeatOffer({
        eventType: 'INSERT',
        row,
        remembered: '2026-12-08T02:01:12.000Z',
      })
    ).toEqual({ action: 'ignore' });
  });

  it('GlobalWaitlistListener registers a MasterBus factory and reconnects watchChannel on error/timeout/close', () => {
    const src = read('src/components/common/GlobalWaitlistListener.tsx');
    expect(src).toContain('masterBus.registerChannelFactory(WATCH_CHANNEL_KEY');
    expect(src).toContain('masterBus.removeChannelFactory(WATCH_CHANNEL_KEY)');
    expect(src).toContain(
      "status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED'"
    );
    expect(src).toContain('setupWatchChannel()');
  });

  it('cross-wires waitlist_seat_open notifications to GlobalWaitlistListener auto-navigation', () => {
    const header = read('src/stores/useHeaderDataStore.ts');
    const listener = read('src/components/common/GlobalWaitlistListener.tsx');
    expect(header).toContain("row?.type === 'waitlist_seat_open'");
    expect(header).toContain("masterBus.emit('NOTIFICATION_RECEIVED', { notification: row })");
    expect(listener).toContain("masterBus.subscribe('NOTIFICATION_RECEIVED'");
    expect(listener).toContain("'waitlist_seat_open'");
  });

  it('arms a bounded visible-tab-only fallback check on waitlist join without hidden-tab polling', () => {
    const listener = read('src/components/common/GlobalWaitlistListener.tsx');
    const lobby = read('src/pages/ClubHomePage.tsx');
    const modal = read('src/components/table/MustMoveLobbyModal.tsx');
    expect(listener).toContain("document.visibilityState === 'hidden'");
    expect(listener).toContain('armFallbackPoll');
    expect(listener).toContain('stopFallbackPoll');
    expect(lobby).toContain("masterBus.emit('WAITLIST_CHANGED', undefined)");
    expect(modal).toContain("masterBus.emit('WAITLIST_CHANGED', undefined)");
  });

  it('pre-warms the table, plays chime + haptic, deduplicates across tabs, and surfaces expiry notice', () => {
    const listener = read('src/components/common/GlobalWaitlistListener.tsx');
    const timing = read('src/lib/cashSeatOfferTiming.ts');
    expect(listener).toContain("import('../../services/tableWarmup')");
    expect(listener).toContain('warmTable(offer.tableId)');
    expect(listener).toContain("import('../../services/SoundService')");
    expect(listener).toContain('soundService.playSeatTaken()');
    expect(listener).toContain('haptic.medium()');
    expect(listener).toContain('OFFER_BROADCAST_CHANNEL');
    expect(listener).toContain("masterBus.emit('SHOW_TOAST'");
    expect(timing).toContain('delivery_source');
  });

  it('TablePage routes clustered table WaitListModal joins through joinCashGame so they count toward 3-player auto-start', () => {
    const tablePage = read('src/pages/TablePage.tsx');
    expect(tablePage).toContain('if (tableState.clusterId)');
    expect(tablePage).toContain('const r = await joinCashGame(tableState.clusterId);');
  });
});
