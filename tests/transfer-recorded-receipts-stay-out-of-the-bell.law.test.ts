/**
 * LAW: TRANSFER RECORDED RECEIPTS STAY OUT OF PUSH AND THE BELL
 *
 * Owner rule (Oct 2026, repeated 2026-12-03): a "Transfer Recorded" receipt,
 * such as a Rakeback Transfer Recorded copy of a paid invoice, is transaction
 * history only, never push or the bell. The database writes those copies as
 * `accounting_invoice_detail`, already read; the push mirror skips them and a
 * restrictive policy hides them from every list read. The bell's live INSERT
 * handler saw rows before any list read and counted every one as unread, so
 * it now drops history-only and already-read rows too. The database half is
 * proved at install (the close-check migration's verify block) and live (its
 * live-proof lines).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isHistoryOnlyNotificationType, isKeptOutOfTheBell } from '../src/lib/notificationFilters';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = resolve(__dirname, '..');

describe('Transfer Recorded receipts stay out of push and the bell', () => {
  it('the bell filter drops history-only, chat and already-read rows and keeps real alerts', () => {
    expect(isHistoryOnlyNotificationType('accounting_invoice_detail')).toBe(true);
    expect(isKeptOutOfTheBell({ type: 'accounting_invoice_detail', read: true })).toBe(true);
    expect(isKeptOutOfTheBell({ type: 'accounting_invoice_detail', read: false })).toBe(true);
    expect(isKeptOutOfTheBell({ type: 'new_message', read: false })).toBe(true);
    expect(isKeptOutOfTheBell({ type: 'accounting_invoice', read: true })).toBe(true);
    expect(isKeptOutOfTheBell({ type: 'accounting_invoice', read: false })).toBe(false);
    expect(isKeptOutOfTheBell({ type: 'weekly_settlement_summary', read: false })).toBe(false);
    expect(isKeptOutOfTheBell(null)).toBe(true);
  });

  it('the bell live handler and its list reads use the filter', () => {
    const dropdown = readFileSync(
      resolve(ROOT, 'src/components/navigation/NotificationDropdown.tsx'),
      'utf8'
    );
    expect(dropdown).toMatch(/if \(isKeptOutOfTheBell\(n\)\) return;/);
    expect(
      (dropdown.match(/isHistoryOnlyNotificationType\(n\?\.type\)/g) ?? []).length
    ).toBeGreaterThanOrEqual(2);
  });

  it('the database half is asserted at install and proved live', () => {
    const file = migrationCorpus().find(
      (m) => m.name === '20261203041312_monday_close_check_and_weekly_settlement_summary.sql'
    );
    expect(file).toBeDefined();
    const sql = file!.sql;
    expect(sql).toContain(
      "RAISE EXCEPTION 'Transfer Recorded receipts are no longer kept out of push and the bell'"
    );
    expect(sql).toMatch(
      /fn_deliver_accounting_invoice\(uuid\)[\s\S]*accounting_invoice_detail|accounting_invoice_detail[\s\S]*fn_deliver_accounting_invoice\(uuid\)/
    );
    expect(sql).toMatch(
      /accounting_archived_detail[\s\S]*fn_mirror_notification_to_push_outbox\(\)/
    );
    expect(sql).toMatch(
      /-- @live-proof: position\('accounting_invoice_detail' in pg_get_functiondef\('public\.fn_messenger_notification_visible_to\(uuid,uuid\)'/
    );
    expect(sql).toMatch(/messenger_private_notification_content' AND NOT polpermissive/);
  });
});
