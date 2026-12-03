/**
 * LAW: THE DOCK MARKS AN INVOICE PAID ONLY ON A SECOND, CONFIRMING TAP, AND
 * NEVER COMPUTES THE AMOUNT IT CONFIRMS.
 *
 * Dan 2026-12-02: club owners and the union owner get an easy Mark As Paid for
 * every outstanding invoice inside the Messenger dock. Marking paid records a
 * status that other people rely on, so:
 *
 *   1. The first tap on Mark As Paid only opens an inline Confirm. No
 *      mark_paid request leaves the dock until Confirm is tapped.
 *   2. The dock sends exactly one item, and its expected_remaining is the live
 *      invoice row's own `remaining`, passed through untouched. The dock never
 *      derives it from owed, paid, the message metadata or anything else; a
 *      stale figure is the server's to refuse with 409.
 */
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DockInvoiceCard from '../src/components/messenger/dock/DockInvoiceCard';
import { markPaidItem } from '../src/components/messenger/dock/invoiceDisplay.mjs';

const ROOT = join(__dirname, '..');
const ACTOR = '00000000-0000-4000-8000-000000000001';
// Deliberately inconsistent figures: remaining is not owed minus paid and not
// the metadata amount, so any arithmetic in the dock shows up as a mismatch.
const LIVE_REMAINING = '1234.56';

const row = {
  id: 'inv-law',
  number: 'INV-9',
  kind: 'credit',
  title: 'Credit Invoice',
  payer_name: 'Kings Club',
  payee_name: 'Midway Union',
  details: [],
  period_start: '2026-11-23T08:00:00.000Z',
  period_end: '2026-11-30T08:00:00.000Z',
  due_at: '2026-12-02T08:00:00.000Z',
  owed: 5000,
  paid: 100,
  remaining: LIVE_REMAINING,
  status: 'partial',
  nothing_owed: false,
  can_mark_paid: true,
  receipts: [],
};

describe('dock invoice Mark As Paid needs two taps and sends the live remaining', () => {
  it('sends nothing on the first tap and exactly the live remaining on the second', async () => {
    const bodies: any[] = [];
    const request = vi.fn(async (_path: string, options: { body: string }) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      const payload =
        body.action === 'status'
          ? { success: true, invoice: row }
          : { success: true, payments: [] };
      return new Response(JSON.stringify(payload), { status: 200 });
    });
    render(
      createElement(DockInvoiceCard, {
        meta: {
          kind: 'accounting_invoice',
          source_credit_invoice_id: 'credit-1',
          invoice_id: 'inv-law',
          amount: 999,
        },
        services: { request },
        actorId: ACTOR,
        identity: { current: ACTOR },
        onOpenFull: () => undefined,
      })
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mark As Paid' }));
    expect(bodies.filter((b) => b.action === 'mark_paid')).toHaveLength(0);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Confirm .* Received$/ }));
    });
    await waitFor(() => expect(bodies.filter((b) => b.action === 'mark_paid')).toHaveLength(1));
    const [mark] = bodies.filter((b) => b.action === 'mark_paid');
    expect(mark.items).toHaveLength(1);
    expect(mark.items[0].invoice_id).toBe('inv-law');
    expect(mark.items[0].expected_remaining).toBe(LIVE_REMAINING);
    expect(Object.keys(mark.items[0]).sort()).toEqual([
      'expected_remaining',
      'invoice_id',
      'operation_id',
    ]);
  });

  it('markPaidItem passes remaining through untouched', () => {
    for (const remaining of ['1234.56', 1234.56, 7, '0.01']) {
      expect(markPaidItem({ id: 'a', remaining }, 'op').expected_remaining).toBe(remaining);
    }
  });

  it('the component builds mark_paid in one place, behind Confirm, via markPaidItem', () => {
    const source = readFileSync(
      join(ROOT, 'src/components/messenger/dock/DockInvoiceCard.jsx'),
      'utf8'
    );
    expect(source.match(/action: 'mark_paid'/g) || []).toHaveLength(1);
    expect(source).not.toMatch(/expected_remaining/);
    expect(source).toContain('markPaidItem(row, ');
    const confirmFn = source.slice(
      source.indexOf('const confirmPaid = async'),
      source.indexOf('const openLink')
    );
    expect(confirmFn).toContain("action: 'mark_paid'");
    // The Mark As Paid button only opens the confirmation.
    const markButton = source.slice(source.lastIndexOf('onClick={startConfirm}') - 200);
    expect(markButton.indexOf('Mark As Paid')).toBeGreaterThan(-1);
    const startConfirm = source.slice(
      source.indexOf('const startConfirm = '),
      source.indexOf('const cancelConfirm = ')
    );
    expect(startConfirm).not.toMatch(/post\(|request\(|confirmPaid/);
  });
});
