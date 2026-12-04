import React, { useRef, useState } from 'react';
import {
  formatChips as formatInvoiceChips,
  formatChicago as invoiceTimeLabel,
  receiptActorName,
  remainingAmount,
} from './invoiceDisplay.mjs';

const buttonStyle = {
  background: 'transparent',
  color: 'inherit',
  border: '1px solid currentColor',
  padding: '6px 10px',
  borderRadius: 6,
  cursor: 'pointer',
  font: 'inherit',
};
const inputStyle = { width: '100%', boxSizing: 'border-box', padding: '6px 8px', font: 'inherit' };

function CorrectReceipt({ row, receipt, request, onChanged }) {
  const [editing, setEditing] = useState(false);
  const [entered, setEntered] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(null);
  const sending = useRef(false);
  const balance = remainingAmount(row);
  if (
    receipt.can_correct !== true ||
    !receipt.receipt_id ||
    !row.id ||
    balance === null ||
    row.owed == null ||
    row.paid == null ||
    receipt.amount == null ||
    !request ||
    !onChanged
  )
    return null;
  const oldCents = Math.round(Number(receipt.amount) * 100);
  const newCents = Math.round(Number(entered) * 100);
  const remainingCents = Math.max(
    0,
    Math.round(Number(row.owed) * 100) - Math.round(Number(row.paid) * 100) + oldCents - newCents
  );
  const amountValid =
    /^\d+(\.\d{1,2})?$/.test(entered) &&
    Number.isSafeInteger(newCents) &&
    newCents !== oldCents &&
    newCents <= oldCents + Math.round(balance * 100) &&
    Number.isSafeInteger(remainingCents);
  const valid = amountValid && reason.trim().length > 0;
  const submit = async (event) => {
    event.preventDefault();
    if (sending.current || (!valid && !pending.current)) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const body = (pending.current ||= {
        action: 'correct_receipt',
        invoiceId: row.id,
        receiptId: receipt.receipt_id,
        operationId: globalThis.crypto.randomUUID(),
        expectedAmount: Number(receipt.amount),
        expectedRemaining: balance,
        correctedAmount: newCents / 100,
        reason: reason.trim(),
      });
      const answer = await request(body);
      if (!answer.ok) {
        if (answer.status < 500) pending.current = null;
        if (answer.status === 409) {
          await onChanged();
          throw new Error('This Receipt Changed. Review Its Current Amount Before Confirming.');
        }
        throw new Error(
          answer.status >= 500
            ? 'Correction Unconfirmed. Retry To Check The Same Request.'
            : answer.status === 403
              ? 'Only The Receiving Party Can Correct This Receipt.'
              : 'Correction Could Not Be Recorded.'
        );
      }
      const saved = answer.data;
      if (
        saved?.success !== true ||
        saved.operation_id !== body.operationId ||
        saved.invoice_id !== row.id ||
        saved.receipt_id !== body.receiptId ||
        saved.amount == null ||
        Number(saved.amount) !== body.correctedAmount
      ) {
        throw new Error('Correction Unconfirmed. Retry To Check The Same Request.');
      }
      pending.current = null;
      setEditing(false);
      await onChanged();
    } catch (failure) {
      setError(
        failure instanceof TypeError
          ? 'Correction Unconfirmed. Retry To Check The Same Request.'
          : failure.message
      );
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  if (!editing)
    return (
      <button
        type="button"
        style={buttonStyle}
        onClick={() => {
          setEntered(String(receipt.amount));
          setReason('');
          setError('');
          setEditing(true);
        }}
      >
        Correct Receipt
      </button>
    );
  return (
    <form aria-label="Correct Receipt" onSubmit={submit} style={{ display: 'grid', gap: 8 }}>
      <label>
        Correct Amount Received
        <input
          style={inputStyle}
          inputMode="decimal"
          value={entered}
          disabled={busy || !!pending.current}
          onChange={(event) => setEntered(event.target.value)}
        />
      </label>
      <label>
        Reason For Correction
        <input
          style={inputStyle}
          value={reason}
          maxLength={256}
          disabled={busy || !!pending.current}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      {amountValid && (
        <div aria-live="polite">
          Remaining After Correction: {formatInvoiceChips(remainingCents / 100)}
        </div>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        <button type="submit" style={buttonStyle} disabled={busy || (!valid && !pending.current)}>
          {busy ? 'Saving...' : pending.current ? 'Retry Correction' : 'Confirm Correction'}
        </button>
        <button
          type="button"
          style={buttonStyle}
          disabled={busy || !!pending.current}
          onClick={() => setEditing(false)}
        >
          Cancel
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
    </form>
  );
}

export default function InvoiceReceiptDetails({
  row,
  request,
  onChanged,
  selectedReceipt,
  expanded = false,
}) {
  const all = Array.isArray(row?.receipts) ? row.receipts : [];
  const items = selectedReceipt ? all.filter((r) => r.receipt_id === selectedReceipt) : all;
  if (!items.length)
    return !selectedReceipt && Number(row?.paid) > 0 ? (
      <details data-receipt-details="">
        <summary>Receipt Details</summary>
        <p>This Payment Was Recorded Without An Itemized Receipt.</p>
      </details>
    ) : null;
  const ordered = [...items].sort(
    (a, b) => (Date.parse(b.received_at) || 0) - (Date.parse(a.received_at) || 0)
  );
  const latest = ordered[0];
  const balance = remainingAmount(row);
  const Wrapper = expanded ? 'div' : 'details';
  return (
    <Wrapper
      data-receipt-details=""
      style={{ marginTop: 8, fontSize: 13, overflowWrap: 'anywhere' }}
    >
      {!expanded && (
        <summary style={{ cursor: 'pointer', lineHeight: 1.5 }}>
          {receiptActorName(latest)} Confirmed{' '}
          {formatInvoiceChips(latest.original_amount ?? latest.amount)} Received
          {latest.corrections?.length > 0 && (
            <> · Corrected To {formatInvoiceChips(latest.amount)}</>
          )}
          {balance !== null && <> · {formatInvoiceChips(balance)} Remaining</>}
        </summary>
      )}
      {expanded && balance !== null && <div>{formatInvoiceChips(balance)} Remaining</div>}
      <div aria-label="Receipt Details" style={{ display: 'grid', gap: 10, marginTop: 8 }}>
        {ordered.map((receipt, index) => (
          <div
            key={receipt.receipt_id || index}
            style={{
              borderInlineStart: '2px solid currentColor',
              paddingInlineStart: 8,
              display: 'grid',
              gap: 4,
            }}
          >
            <strong>
              {formatInvoiceChips(receipt.original_amount ?? receipt.amount)} Received
            </strong>
            <span>
              {receiptActorName(receipt)} ·{' '}
              {invoiceTimeLabel(receipt.received_at) || 'Date Unavailable'}
            </span>
            {receipt.reference && <span>Reference: {receipt.reference}</span>}
            {Array.isArray(receipt.corrections) &&
              receipt.corrections.map((entry, n) => (
                <div key={entry.operation_id || n}>
                  <strong>Corrected To {formatInvoiceChips(entry.corrected_amount)}</strong>
                  <div>
                    {receiptActorName(entry)} ·{' '}
                    {invoiceTimeLabel(entry.corrected_at) || 'Date Unavailable'}
                  </div>
                  <div>{entry.reason}</div>
                </div>
              ))}
            {receipt.can_correct !== true && typeof receipt.cannot_correct_reason === 'string' && (
              <span>{receipt.cannot_correct_reason}</span>
            )}
            <CorrectReceipt row={row} receipt={receipt} request={request} onChanged={onChanged} />
          </div>
        ))}
      </div>
    </Wrapper>
  );
}
