/**
 * Messenger dock invoice card: a payable invoice shows who owes whom, the
 * amount and the week, and the receiving side marks it paid in two taps.
 * Marking paid records status only; no chips move.
 */
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DockInvoiceCard from '../../src/components/messenger/dock/DockInvoiceCard';
import MessengerChat from '../../src/components/messenger/dock/MessengerChat';

const ACTOR = '00000000-0000-4000-8000-000000000001';
const CONVERSATION = '00000000-0000-4000-8000-000000000002';

const META = {
  kind: 'accounting_invoice',
  invoice_type: 'union_weekly_squareup',
  invoice_id: 'inv-1',
  invoice_number: 'INV-1042',
  amount: 2500,
  lines: [
    {
      period_start: '2026-11-23T08:00:00.000Z',
      period_end: '2026-11-30T08:00:00.000Z',
      club_name: 'Kings Club',
      union_name: 'Midway Union',
      direction: 'club owes union',
    },
  ],
};

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'inv-1',
    number: 'INV-1042',
    kind: 'union',
    title: 'Weekly Union Settlement',
    payer_name: 'Kings Club',
    payee_name: 'Midway Union',
    purpose: 'Weekly Square Up',
    details: [{ label: 'Rake Share', amount: 2500 }],
    period_start: '2026-11-23T08:00:00.000Z',
    period_end: '2026-11-30T08:00:00.000Z',
    due_at: '2026-12-02T08:00:00.000Z',
    owed: 2500,
    paid: 0,
    remaining: 2500,
    status: 'unpaid',
    nothing_owed: false,
    can_mark_paid: true,
    receipts: [],
    club_id: 'club-1',
    club_name: 'Kings Club',
    ...overrides,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function receivablesService(initial: ReturnType<typeof makeRow>) {
  let row = initial;
  const calls: Array<{ path: string; body: any }> = [];
  const request = vi.fn(async (path: string, options: { body: string }) => {
    const body = JSON.parse(options.body);
    calls.push({ path, body });
    if (body.action === 'status')
      return json({ success: true, payable: true, ...row, invoice: row });
    if (body.action === 'mark_paid') {
      row = {
        ...row,
        status: 'paid',
        paid: row.owed,
        remaining: 0,
        can_mark_paid: false,
        receipts: [
          {
            amount: 2500,
            reference: null,
            received_at: '2026-12-02T08:00:00.000Z',
            by_name: 'Dan',
          },
        ],
      };
      return json({ success: true, payments: [{ invoice_id: row.id }] });
    }
    return json({ success: false }, 400);
  });
  return { request, calls };
}

const identity = { current: ACTOR };

describe('DockInvoiceCard', () => {
  it('shows one zero-at-issue result and keeps both parties visible', async () => {
    const { request } = receivablesService(
      makeRow({ owed: 0, remaining: 0, nothing_owed: true, can_mark_paid: false })
    );
    render(
      <DockInvoiceCard meta={META} services={{ request }} actorId={ACTOR} identity={identity} />
    );
    expect(await screen.findByText('Nothing Owed')).toBeVisible();
    expect(screen.getByText('Kings Club · Midway Union')).toBeVisible();
    expect(screen.queryByText('Kings Club Owes Midway Union')).toBeNull();
  });

  it('shows the payer their balance and links a question to the original conversation', async () => {
    const invoiceId = '77777777-7777-4777-8777-777777777777';
    const { request } = receivablesService(
      makeRow({ id: invoiceId, viewer_side: 'payer', can_mark_paid: false })
    );
    render(
      <DockInvoiceCard
        meta={{ ...META, invoice_id: invoiceId }}
        services={{ request }}
        actorId={ACTOR}
        identity={identity}
        conversationId={CONVERSATION}
      />
    );
    expect(await screen.findByText('You Owe 2,500.00 Chips')).toBeVisible();
    const ask = screen.getByRole('link', { name: 'Ask About This Invoice' });
    expect(ask).toHaveAttribute(
      'href',
      'https://smarter.poker/hub/messenger?askInvoice=' +
        invoiceId +
        '&conversation=' +
        CONVERSATION
    );
    expect(ask).toHaveAttribute('target', '_top');
    expect(screen.queryByRole('button', { name: 'Mark As Paid' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Correct Receipt' })).toBeNull();
  });

  it('previews the reopened balance and retains the original receipt', async () => {
    const receiptId = '99999999-9999-4999-8999-999999999999';
    let corrected = false;
    const request = vi.fn(async (_path: string, options: { body: string }) => {
      const body = JSON.parse(options.body);
      if (body.action === 'correct_receipt') {
        expect(body).toMatchObject({
          invoiceId: 'inv-1',
          receiptId,
          expectedAmount: 2500,
          expectedRemaining: 0,
          correctedAmount: 0,
          reason: 'Duplicate',
        });
        corrected = true;
        return json({
          success: true,
          invoice_id: 'inv-1',
          receipt_id: receiptId,
          operation_id: body.operationId,
          amount: 0,
          remaining: 2500,
        });
      }
      return json({
        success: true,
        invoice: makeRow({
          viewer_side: 'payee',
          paid: corrected ? 0 : 2500,
          remaining: corrected ? 2500 : 0,
          status: corrected ? 'unpaid' : 'paid',
          receipts: [
            {
              receipt_id: receiptId,
              by_name: 'Dan',
              amount: corrected ? 0 : 2500,
              original_amount: 2500,
              can_correct: true,
              corrections: corrected
                ? [{ corrected_amount: 0, by_name: 'KingFish', reason: 'Duplicate' }]
                : [],
            },
          ],
        }),
      });
    });
    render(
      <DockInvoiceCard meta={META} services={{ request }} actorId={ACTOR} identity={identity} />
    );
    expect(await screen.findByText('Nothing Owed')).toBeVisible();
    fireEvent.click(screen.getByText(/Dan Confirmed/));
    fireEvent.click(screen.getByRole('button', { name: 'Correct Receipt' }));
    fireEvent.change(screen.getByLabelText('Correct Amount Received'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Reason For Correction'), {
      target: { value: 'Duplicate' },
    });
    expect(screen.getByText('Remaining After Correction: 2,500.00 Chips')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Correction' }));
    expect(await screen.findByText("You're Owed 2,500.00 Chips")).toBeVisible();
    expect(screen.getByText('Duplicate')).toBeVisible();
    expect(screen.getByText(/Dan Confirmed 2,500.00 Chips Received/)).toBeVisible();
  });

  it('shows the remaining debt and original pre-rakeback calculation after a partial receipt', async () => {
    const { request } = receivablesService(
      makeRow({
        kind: 'credit',
        status: 'partial',
        paid: 1000,
        remaining: 1500,
        calculation: {
          issued_amount: 2500,
          weekly_credit_basis: { version: 1, credit_line: 3000, agent_wallet_before_rakeback: 500 },
        },
      })
    );
    const { container } = render(
      <DockInvoiceCard
        meta={META}
        services={{ request }}
        actorId={ACTOR}
        identity={identity}
        onOpenFull={() => {}}
      />
    );
    expect(await screen.findByText('Less Agent Wallet Before Rakeback')).toBeVisible();
    expect(screen.getByText('Agent Top-Up At Issue')).toBeVisible();
    expect(container.querySelector('.dock-invoice-amount')?.textContent).toBe('1,500.00 Chips');
  });
  it('shows the payee a readable card and marks paid only on the second tap', async () => {
    const { request, calls } = receivablesService(makeRow());
    const onOpenFull = vi.fn();
    render(
      <DockInvoiceCard
        meta={META}
        services={{ request }}
        actorId={ACTOR}
        identity={identity}
        onOpenFull={onOpenFull}
      />
    );
    expect(await screen.findByText('Kings Club Owes Midway Union')).toBeTruthy();
    expect(screen.getAllByText('2,500.00 Chips').length).toBeGreaterThan(0);
    expect(screen.getByText('Mon Nov 23 To Sun Nov 29')).toBeTruthy();
    expect(screen.getByText('Wed Dec 2, 2:00 AM CST')).toBeTruthy();
    expect(screen.getByText('Unpaid')).toBeTruthy();
    expect(calls[0].path).toBe('/api/messenger/receivables');
    expect(calls[0].body).toEqual({ action: 'status', invoiceId: 'inv-1' });

    fireEvent.click(screen.getByRole('button', { name: 'Mark As Paid' }));
    expect(calls.filter((c) => c.body.action === 'mark_paid')).toHaveLength(0);
    const confirm = screen.getByRole('button', { name: 'Confirm 2,500.00 Chips Received' });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();

    await act(async () => {
      fireEvent.click(confirm);
    });
    await waitFor(() => expect(screen.getByText('Paid')).toBeTruthy());
    const marks = calls.filter((c) => c.body.action === 'mark_paid');
    expect(marks).toHaveLength(1);
    expect(marks[0].body.items).toHaveLength(1);
    expect(marks[0].body.items[0]).toMatchObject({ invoice_id: 'inv-1', expected_remaining: 2500 });
    expect(typeof marks[0].body.items[0].operation_id).toBe('string');
    expect(screen.getByText(/Dan Confirmed 2,500.00 Chips Received/)).toBeVisible();
    expect(screen.getByText('Dan · Wed Dec 2, 2:00 AM CST')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark As Paid' })).toBeNull();
    // Status was refetched after the mark.
    expect(calls[calls.length - 1].body.action).toBe('status');

    fireEvent.click(screen.getByRole('button', { name: 'Open In Messenger' }));
    expect(onOpenFull).toHaveBeenCalledTimes(1);
  });

  it('Cancel backs out without sending anything', async () => {
    const { request, calls } = receivablesService(makeRow());
    render(
      <DockInvoiceCard meta={META} services={{ request }} actorId={ACTOR} identity={identity} />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mark As Paid' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Mark As Paid' })).toBeTruthy();
    expect(calls.filter((c) => c.body.action === 'mark_paid')).toHaveLength(0);
  });

  it('shows the payer that the payee has to confirm, with no button', async () => {
    const { request } = receivablesService(makeRow({ can_mark_paid: false }));
    render(
      <DockInvoiceCard meta={META} services={{ request }} actorId={ACTOR} identity={identity} />
    );
    expect(await screen.findByText('Awaiting Midway Union To Confirm Payment')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark As Paid' })).toBeNull();
  });

  it('retries a network failure with the same operation id', async () => {
    let failures = 1;
    const marks: any[] = [];
    let row = makeRow();
    const request = vi.fn(async (_path: string, options: { body: string }) => {
      const body = JSON.parse(options.body);
      if (body.action === 'status') return json({ success: true, ...row, invoice: row });
      marks.push(body);
      if (failures-- > 0) throw new TypeError('Failed to fetch');
      row = makeRow({ status: 'paid', remaining: 0, paid: 2500, can_mark_paid: false });
      return json({ success: true, payments: [] });
    });
    render(
      <DockInvoiceCard meta={META} services={{ request }} actorId={ACTOR} identity={identity} />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mark As Paid' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm 2,500.00 Chips Received' }));
    });
    await waitFor(() => expect(screen.getByText('Paid')).toBeTruthy());
    expect(marks).toHaveLength(2);
    expect(marks[0].items[0].operation_id).toBe(marks[1].items[0].operation_id);
  });

  it('refetches on 409 and explains a 403 in plain words', async () => {
    let row = makeRow();
    const request = vi.fn(async (_path: string, options: { body: string }) => {
      const body = JSON.parse(options.body);
      if (body.action === 'status') return json({ success: true, ...row, invoice: row });
      row = makeRow({ status: 'paid', remaining: 0, can_mark_paid: false });
      return json({ success: false, error: 'changed' }, 409);
    });
    render(
      <DockInvoiceCard meta={META} services={{ request }} actorId={ACTOR} identity={identity} />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Mark As Paid' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm 2,500.00 Chips Received' }));
    });
    expect(
      await screen.findByText(
        'This Invoice Changed Or Was Already Marked Paid. Showing The Latest.'
      )
    ).toBeTruthy();
    expect(screen.getByText('Paid')).toBeTruthy();

    const forbidden = vi.fn(async (_path: string, options: { body: string }) => {
      const body = JSON.parse(options.body);
      if (body.action === 'status') return json({ success: true, invoice: makeRow() });
      return json({ success: false }, 403);
    });
    render(
      <DockInvoiceCard
        meta={META}
        services={{ request: forbidden }}
        actorId={ACTOR}
        identity={identity}
      />
    );
    const buttons = await screen.findAllByRole('button', { name: 'Mark As Paid' });
    fireEvent.click(buttons[buttons.length - 1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirm 2,500.00 Chips Received' }));
    });
    expect(await screen.findByText('You Are Not Allowed To Mark This Invoice Paid.')).toBeTruthy();
  });

  it('falls back to the message metadata with Retry when status fails', async () => {
    let fail = true;
    const request = vi.fn(async () => {
      if (fail) throw new TypeError('Failed to fetch');
      return json({ success: true, invoice: makeRow() });
    });
    render(
      <DockInvoiceCard meta={META} services={{ request }} actorId={ACTOR} identity={identity} />
    );
    expect(await screen.findByText(/Status Unavailable/)).toBeTruthy();
    expect(screen.getByText('INV-1042', { exact: false })).toBeTruthy();
    expect(screen.getByText('2,500.00 Chips')).toBeTruthy();
    expect(screen.getByText('Mon Nov 23 To Sun Nov 29')).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Kings Club Owes Midway Union')).toBeTruthy();
  });
});

describe('MessengerChat invoice messages', () => {
  function chatServices(messages: unknown[]) {
    const channel: any = {
      state: 'closed',
      on: () => channel,
      subscribe: () => channel,
      send: () => Promise.resolve(),
    };
    const request = vi.fn(async (path: string, options: { body: string }) => {
      if (path === '/api/messenger/get-messages')
        return json({ success: true, messages, hasOlder: false });
      if (path === '/api/messenger/receivables') {
        const body = JSON.parse(options.body);
        if (body.action === 'status') return json({ success: true, invoice: makeRow() });
      }
      return json({ success: true });
    });
    return {
      request,
      supabase: { channel: () => channel, removeChannel: () => undefined },
      broadcastSync: () => undefined,
      listenBroadcast: () => () => undefined,
      getPreferences: async () => ({ notifications: true, readReceipts: true }),
      openMessenger: vi.fn(),
    };
  }
  const continuity = {
    state: () => ({
      draft: { text: '', replyToId: null, conflict: false },
      position: { messageId: null, offset: 0 },
    }),
    errors: new Map(),
    edit: () => undefined,
    write: async () => undefined,
    read: async () => undefined,
    resolve: () => undefined,
    acceptLocal: () => undefined,
    acceptCommit: () => undefined,
    clearDraftIfUnchanged: () => undefined,
  };
  const message = (n: number, media_metadata: unknown) => ({
    id: `00000000-0000-4000-8000-00000000010${n}`,
    conversation_id: CONVERSATION,
    sender_id: '00000000-0000-4000-8000-000000000009',
    content: 'Invoice',
    message_type: 'invoice',
    media_metadata,
    created_at: `2026-12-01T0${n}:00:00.000Z`,
    is_deleted: false,
  });

  it('renders payable invoices as cards and keeps the old button for the rest', async () => {
    const services = chatServices([
      message(1, META),
      message(2, { kind: 'accounting_invoice', invoice_type: 'cashier_cashout', invoice_id: 'x' }),
    ]);
    render(
      <MessengerChat
        actorId={ACTOR}
        identity={identity}
        conversation={{ id: CONVERSATION, title: 'Midway Union' }}
        services={services}
        continuityOwner={{ get: () => continuity }}
        onMinimize={() => undefined}
        onClose={() => undefined}
        onRead={() => undefined}
      />
    );
    expect(await screen.findByText('Kings Club Owes Midway Union')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Open Invoice In Messenger' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Mark As Paid' })).toHaveLength(1);
  });
});
