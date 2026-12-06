import InvoiceReceiptDetails from './InvoiceReceiptDetails';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  RECEIVABLES_PATH,
  awaitingPayee,
  canMarkPaid,
  fallbackFromMetadata,
  formatChicago,
  formatChips,
  formatWeek,
  headline,
  invoiceStatus,
  markPaidItem,
  viewerHeadline,
  remainingOf,
  weeklyInvoiceCalculation,
} from './invoiceDisplay.mjs';

const NETWORK_RETRIES = 2;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
function askInvoicePath(invoiceId, conversationId) {
  if (!UUID.test(invoiceId)) return null;
  const params = new URLSearchParams({ askInvoice: invoiceId });
  if (UUID.test(conversationId)) params.set('conversation', conversationId);
  return '/hub/messenger?' + params.toString();
}

function askInvoiceLink(invoiceId, conversationId) {
  const path = askInvoicePath(invoiceId, conversationId);
  return path ? 'https://smarter.poker' + path : null;
}

function newOperationId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    return crypto.randomUUID();
  // The API accepts only UUIDs, so build a version 4 UUID by hand.
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * A payable invoice inside a Messenger dock chat: who owes whom, how much, for
 * which week, and a two-tap Mark As Paid for the side that receives the chips.
 * Marking paid records status only; no chips move.
 */
export default function DockInvoiceCard({
  meta,
  services,
  actorId,
  identity,
  onOpenFull,
  conversationId,
}) {
  const invoiceId = meta?.invoice_id;
  const [row, setRow] = useState(null);
  const [phase, setPhase] = useState('loading');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const mounted = useRef(true);
  // One operation per confirmation. A network failure retries with the SAME
  // id so the server records the payment once, whatever reached it.
  const pendingOperation = useRef(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const post = useCallback(
    async (body) => {
      const response = await services.request(RECEIVABLES_PATH, {
        method: 'POST',
        body: JSON.stringify(body),
        actorId,
        currentActor: () => identity?.current,
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      return { status: response.status, ok: response.ok, data };
    },
    [services, actorId, identity]
  );

  const loadStatus = useCallback(async () => {
    if (!invoiceId) {
      setPhase('failed');
      return null;
    }
    try {
      const { ok, data } = await post({ action: 'status', invoiceId });
      if (!mounted.current) return null;
      const invoice = data?.invoice;
      if (!ok || data?.success !== true || !invoice || typeof invoice !== 'object') {
        setPhase('failed');
        return null;
      }
      setRow(invoice);
      setPhase('ready');
      return invoice;
    } catch {
      if (mounted.current) setPhase('failed');
      return null;
    }
  }, [invoiceId, post]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const retry = () => {
    setPhase('loading');
    setError('');
    void loadStatus();
  };

  const startConfirm = () => {
    setError('');
    setNotice('');
    setConfirming(true);
  };

  const cancelConfirm = () => {
    pendingOperation.current = null;
    setConfirming(false);
    setError('');
  };

  const confirmPaid = async () => {
    if (busy || !row || !canMarkPaid(row)) return;
    setBusy(true);
    setError('');
    setNotice('');
    if (!pendingOperation.current || pendingOperation.current.invoiceId !== row.id) {
      pendingOperation.current = { invoiceId: row.id, item: markPaidItem(row, newOperationId()) };
    }
    const item = pendingOperation.current.item;
    let result = null;
    for (let attempt = 0; attempt <= NETWORK_RETRIES && !result; attempt += 1) {
      try {
        result = await post({ action: 'mark_paid', items: [item] });
      } catch {
        result = null;
      }
    }
    if (!mounted.current) return;
    if (!result) {
      setBusy(false);
      setError('Could Not Reach The Server. Tap Confirm To Try Again.');
      return;
    }
    if (result.ok && result.data?.success === true) {
      pendingOperation.current = null;
      setConfirming(false);
      await loadStatus();
      if (mounted.current) setBusy(false);
      return;
    }
    if (result.status === 409) {
      pendingOperation.current = null;
      setConfirming(false);
      setNotice('This Invoice Changed Or Was Already Marked Paid. Showing The Latest.');
      await loadStatus();
      if (mounted.current) setBusy(false);
      return;
    }
    if (result.status === 403) {
      pendingOperation.current = null;
      setConfirming(false);
      setBusy(false);
      setError('You Are Not Allowed To Mark This Invoice Paid.');
      return;
    }
    // A server error may or may not have recorded it; keep the same
    // operation so the next Confirm is the same request.
    if (result.status < 500) pendingOperation.current = null;
    setBusy(false);
    setError(
      typeof result.data?.error === 'string' && result.data.error
        ? result.data.error
        : 'Could Not Mark This Invoice Paid. Please Try Again.'
    );
  };

  const openLink = (
    <button type="button" className="dock-invoice-link" onClick={onOpenFull}>
      Open In Messenger
    </button>
  );

  if (phase !== 'ready' || !row) {
    const fallback = fallbackFromMetadata(meta);
    return (
      <div className="dock-invoice" data-invoice-state={phase}>
        <div className="dock-invoice-eyebrow">
          Invoice{fallback.number ? ` · ${fallback.number}` : ''}
        </div>
        <div className="dock-invoice-amount">{fallback.amount}</div>
        {fallback.week && (
          <div className="dock-invoice-meta">
            <span>Week</span>
            <span>{fallback.week}</span>
          </div>
        )}
        {phase === 'loading' ? (
          <div className="dock-invoice-note">Loading Invoice</div>
        ) : (
          <div className="dock-invoice-note">
            Status Unavailable{' '}
            <button type="button" className="dock-invoice-link" onClick={retry}>
              Retry
            </button>
          </div>
        )}
        <div className="dock-invoice-footer">{openLink}</div>
      </div>
    );
  }

  const status = invoiceStatus(row);
  const week = formatWeek(row.period_start, row.period_end);
  const due = formatChicago(row.due_at);
  const paidSoFar = Number(row.paid);
  const partial = Number.isFinite(paidSoFar) && paidSoFar > 0 && (remainingOf(row) ?? 0) > 0;
  const personalBalance = viewerHeadline(row);
  const askHref = askInvoiceLink(row.id, conversationId);
  const details =
    weeklyInvoiceCalculation(row) ?? (Array.isArray(row.details) ? row.details.slice(0, 6) : []);
  const showMarkPaid = canMarkPaid(row);
  const showAwaiting = awaitingPayee(row);

  return (
    <div className="dock-invoice" data-invoice-state="ready">
      <div className="dock-invoice-top">
        <div className="dock-invoice-eyebrow">Invoice{row.number ? ` · ${row.number}` : ''}</div>
        {status.label !== personalBalance && (
          <span className={`dock-invoice-pill dock-invoice-pill-${status.tone}`}>
            {status.label}
          </span>
        )}
      </div>
      {row.title && <div className="dock-invoice-title">{row.title}</div>}
      <div className="dock-invoice-headline">{headline(row)}</div>
      <div className="dock-invoice-amount">
        {personalBalance ||
          formatChips(
            row.calculation && row.status !== 'paid' && row.remaining != null
              ? row.remaining
              : row.owed
          )}
      </div>
      {partial && !personalBalance && (
        <div className="dock-invoice-meta">
          <span>Remaining</span>
          <span>{formatChips(remainingOf(row))}</span>
        </div>
      )}
      {week && (
        <div className="dock-invoice-meta">
          <span>Week</span>
          <span>{week}</span>
        </div>
      )}
      {due && (
        <div className="dock-invoice-meta">
          <span>Due</span>
          <span>{due}</span>
        </div>
      )}
      {details.length > 0 && (
        <div className="dock-invoice-details">
          {details.map((detail, index) => (
            <div className="dock-invoice-meta" key={`${detail?.label || 'line'}-${index}`}>
              <span>{detail?.label || 'Line'}</span>
              <span>{formatChips(detail?.amount)}</span>
            </div>
          ))}
        </div>
      )}
      <InvoiceReceiptDetails
        key={row.id}
        row={row}
        request={post}
        onChanged={busy ? null : loadStatus}
      />
      {notice && <div className="dock-invoice-note">{notice}</div>}
      {showAwaiting && (
        <div className="dock-invoice-note">
          Awaiting {row.payee_name || 'The Payee'} To Confirm Payment
        </div>
      )}
      {showMarkPaid && !confirming && (
        <button
          type="button"
          className="dock-invoice-action"
          disabled={busy}
          onClick={startConfirm}
        >
          Mark As Paid
        </button>
      )}
      {showMarkPaid && confirming && (
        <div className="dock-invoice-confirm">
          <button
            type="button"
            className="dock-invoice-action"
            disabled={busy}
            onClick={() => void confirmPaid()}
          >
            {busy ? 'Saving' : `Confirm ${formatChips(remainingOf(row))} Received`}
          </button>
          <button
            type="button"
            className="dock-invoice-cancel"
            disabled={busy}
            onClick={cancelConfirm}
          >
            Cancel
          </button>
        </div>
      )}
      {error && (
        <div className="dock-invoice-error" role="alert">
          {error}
        </div>
      )}
      <div className="dock-invoice-footer">
        {askHref && (
          <a
            className="dock-invoice-link"
            href={askHref}
            target="_top"
            onClick={(e) => {
              const path = askInvoicePath(invoiceId, conversationId);
              if (path && typeof services?.openHubPath === 'function') {
                e.preventDefault();
                services.openHubPath(path);
              }
            }}
          >
            Ask About This Invoice
          </a>
        )}
        {openLink}
      </div>
    </div>
  );
}
