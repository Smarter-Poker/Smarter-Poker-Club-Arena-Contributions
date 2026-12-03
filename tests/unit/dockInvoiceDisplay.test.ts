import { describe, expect, it } from 'vitest';
import {
  awaitingPayee,
  canMarkPaid,
  fallbackFromMetadata,
  formatChicago,
  formatChips,
  formatWeek,
  headline,
  invoiceStatus,
  isPayableInvoiceMessage,
  markPaidItem,
  receiptLine,
} from '../../src/components/messenger/dock/invoiceDisplay.mjs';

describe('dock invoice display formatters', () => {
  it('formats chips with grouping and two decimals, never inventing zero', () => {
    expect(formatChips(2500)).toBe('2,500.00 Chips');
    expect(formatChips('1234.5')).toBe('1,234.50 Chips');
    expect(formatChips(null)).toBe('Amount Unavailable');
    expect(formatChips('abc')).toBe('Amount Unavailable');
  });

  it('shows Chicago time with the CST or CDT abbreviation', () => {
    expect(formatChicago('2026-12-02T08:00:00.000Z')).toBe('Wed Dec 2, 2:00 AM CST');
    expect(formatChicago('2026-07-01T17:30:00.000Z')).toBe('Wed Jul 1, 12:30 PM CDT');
    expect(formatChicago('not a date')).toBeNull();
  });

  it('reads the week end as exclusive Pacific midnight', () => {
    expect(formatWeek('2026-11-23T08:00:00.000Z', '2026-11-30T08:00:00.000Z')).toBe(
      'Mon Nov 23 To Sun Nov 29'
    );
    // Date-only calendar days: exclusive end, and a 6-day span read as inclusive.
    expect(formatWeek('2026-11-23', '2026-11-30')).toBe('Mon Nov 23 To Sun Nov 29');
    expect(formatWeek('2026-11-23', '2026-11-29')).toBe('Mon Nov 23 To Sun Nov 29');
    expect(formatWeek(null, '2026-11-30')).toBeNull();
  });

  it('labels every status in Title Case', () => {
    expect(invoiceStatus({ status: 'unpaid' }).label).toBe('Unpaid');
    expect(invoiceStatus({ status: 'partial' }).label).toBe('Partially Paid');
    expect(invoiceStatus({ status: 'overdue' }).label).toBe('Overdue');
    expect(invoiceStatus({ status: 'paid' }).label).toBe('Paid');
    expect(invoiceStatus({ status: 'cancelled' }).label).toBe('Cancelled');
    expect(invoiceStatus({ status: 'disputed' }).label).toBe('Disputed');
    expect(invoiceStatus({ status: 'paid', nothing_owed: true }).label).toBe('Nothing Owed');
    for (const label of [
      headline({ payer_name: 'Kings Club', payee_name: 'Midway Union' }),
      formatWeek('2026-11-23', '2026-11-30'),
      invoiceStatus({ status: 'partial' }).label,
    ]) {
      for (const word of String(label).split(' ')) expect(word[0]).toBe(word[0].toUpperCase());
      expect(label).not.toContain(String.fromCharCode(0x2014));
    }
  });

  it('decides payable invoices from metadata only', () => {
    expect(
      isPayableInvoiceMessage({ kind: 'accounting_invoice', invoice_type: 'union_weekly_squareup' })
    ).toBe(true);
    expect(
      isPayableInvoiceMessage({ kind: 'accounting_invoice', source_credit_invoice_id: 'abc' })
    ).toBe(true);
    expect(
      isPayableInvoiceMessage({ kind: 'accounting_invoice', invoice_type: 'cashier_cashout' })
    ).toBe(false);
    expect(isPayableInvoiceMessage({ kind: 'other', invoice_type: 'union_weekly_squareup' })).toBe(
      false
    );
    expect(isPayableInvoiceMessage(null)).toBe(false);
  });

  it('shows Mark As Paid only to an allowed viewer with a balance left', () => {
    expect(canMarkPaid({ can_mark_paid: true, remaining: 10 })).toBe(true);
    expect(canMarkPaid({ can_mark_paid: true, remaining: 0 })).toBe(false);
    expect(canMarkPaid({ can_mark_paid: true, remaining: 10, nothing_owed: true })).toBe(false);
    expect(canMarkPaid({ can_mark_paid: false, remaining: 10 })).toBe(false);
    expect(awaitingPayee({ can_mark_paid: false, remaining: 10, status: 'unpaid' })).toBe(true);
    expect(awaitingPayee({ can_mark_paid: false, remaining: 10, status: 'cancelled' })).toBe(false);
  });

  it('passes the live remaining through untouched', () => {
    const row = { id: 'inv-1', remaining: '1234.56' };
    expect(markPaidItem(row, 'op-1')).toEqual({
      invoice_id: 'inv-1',
      operation_id: 'op-1',
      expected_remaining: '1234.56',
    });
  });

  it('writes the receipt line with the latest receipt in Chicago time', () => {
    expect(
      receiptLine({
        receipts: [
          { amount: 1, by_name: 'Early', received_at: '2026-12-01T08:00:00.000Z' },
          { amount: 2, by_name: 'Dan', received_at: '2026-12-02T08:00:00.000Z' },
        ],
      })
    ).toBe('Marked Paid By Dan · Wed Dec 2, 2:00 AM CST');
    expect(receiptLine({ receipts: [] })).toBeNull();
  });

  it('falls back to the message metadata', () => {
    expect(
      fallbackFromMetadata({
        invoice_number: 'INV-7',
        amount: 900,
        lines: [
          { period_start: '2026-11-23T08:00:00.000Z', period_end: '2026-11-30T08:00:00.000Z' },
        ],
      })
    ).toEqual({ number: 'INV-7', amount: '900.00 Chips', week: 'Mon Nov 23 To Sun Nov 29' });
  });
});
