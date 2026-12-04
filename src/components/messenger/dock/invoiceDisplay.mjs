// Pure display helpers for the Messenger dock invoice card. Nothing here
// fetches, and nothing here invents a figure: every amount shown or sent comes
// from the invoice row the World Hub returned (or, while that is unavailable,
// from the message's own media_metadata).

export const RECEIVABLES_PATH = '/api/messenger/receivables';

const CHICAGO = 'America/Chicago';
const PACIFIC = 'America/Los_Angeles';
const DAY_MS = 86400000;

/** An invoice message the dock can show with Mark As Paid. */
export function isPayableInvoiceMessage(meta) {
  if (!meta || typeof meta !== 'object') return false;
  if (meta.kind !== 'accounting_invoice') return false;
  return meta.invoice_type === 'union_weekly_squareup' || Boolean(meta.source_credit_invoice_id);
}

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** "2,500.00 Chips"; an unreadable amount is never shown as zero. */
export function formatChips(value) {
  const n = finite(value);
  if (n === null) return 'Amount Unavailable';
  return `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Chips`;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function pacificDay(ms) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: PACIFIC,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(new Date(ms));
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'));
}

function dateOnly(value) {
  const m = typeof value === 'string' ? DATE_ONLY.exec(value.trim()) : null;
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

function dayLabel(utcDay) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).formatToParts(new Date(utcDay));
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('weekday')} ${get('month')} ${get('day')}`;
}

/**
 * The invoice week as Pacific calendar days. period_end is exclusive (Pacific
 * midnight that starts the next week), so the last day shown is the day before.
 * Date-only values are calendar days already; a date-only span of 6 days is
 * read as inclusive, anything else as exclusive.
 */
export function formatWeek(periodStart, periodEnd) {
  const startDate = dateOnly(periodStart);
  const endDate = dateOnly(periodEnd);
  let first = null;
  let last = null;
  if (startDate !== null) first = startDate;
  else if (periodStart) {
    const ms = Date.parse(periodStart);
    if (Number.isFinite(ms)) first = pacificDay(ms);
  }
  if (endDate !== null) {
    const inclusive = startDate !== null && Math.round((endDate - startDate) / DAY_MS) % 7 === 6;
    last = inclusive ? endDate : endDate - DAY_MS;
  } else if (periodEnd) {
    const ms = Date.parse(periodEnd);
    if (Number.isFinite(ms)) last = pacificDay(ms - 1);
  }
  if (first === null || last === null || last < first) return null;
  return `${dayLabel(first)} To ${dayLabel(last)}`;
}

/** "Wed Dec 2, 2:00 AM CST" in Chicago time with its zone abbreviation. */
export function formatChicago(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CHICAGO,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).formatToParts(new Date(ms));
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('weekday')} ${get('month')} ${get('day')}, ${get('hour')}:${get('minute')} ${get('dayPeriod').toUpperCase()} ${get('timeZoneName')}`;
}

const STATUS_LABELS = {
  unpaid: 'Unpaid',
  partial: 'Partially Paid',
  overdue: 'Overdue',
  paid: 'Paid',
  cancelled: 'Cancelled',
  disputed: 'Disputed',
};

/** Status pill text and tone for a live invoice row. */
export function invoiceStatus(row) {
  if (row?.nothing_owed) return { label: 'Nothing Owed', tone: 'settled' };
  const status = String(row?.status || '').toLowerCase();
  const label = STATUS_LABELS[status] || 'Unpaid';
  const tone =
    status === 'paid'
      ? 'settled'
      : status === 'overdue' || status === 'disputed'
        ? 'alert'
        : status === 'cancelled'
          ? 'muted'
          : 'open';
  return { label, tone };
}

// Signed club figures use positive for club debt and negative for union debt.
// Keep missing components unavailable even when the invoice itself is zero.
export function weeklyInvoiceCalculation(row) {
  const snapshot = row?.calculation;
  if (!snapshot) return null;
  const line = (label, value) => ({ label, amount: Number.isFinite(value) ? value : null });
  const signed = (value, positive, negative, unknown) => {
    if (!Number.isFinite(value)) return line(unknown, null);
    return line(value < 0 ? negative : positive, Math.abs(value));
  };
  const credit = snapshot.weekly_credit_basis;
  const collection = snapshot.weekly_collection;
  let lines;
  if (row.kind === 'credit' && credit?.version === 1) {
    lines = [
      line('Credit Line', credit.credit_line),
      line('Less Agent Wallet Before Rakeback', credit.agent_wallet_before_rakeback),
      line('Agent Top-Up At Issue', snapshot.issued_amount),
    ];
  } else if (row.kind === 'union' && collection?.version === 1) {
    lines = [
      signed(collection.player_win_loss, 'Players Won', 'Players Lost', 'Player Result'),
      line('Club Rakeback Credit', collection.rakeback_credit),
      signed(
        collection.net_before_advances,
        'Due To Union Before Advances',
        'Due To Club Before Advances',
        'Due Before Advances'
      ),
      signed(
        collection.prior_advance_to_union,
        'Advance Paid To Union',
        'Advance Paid To Club',
        'Advance Payment'
      ),
      signed(
        collection.net_after_advances,
        'Invoice At Issue To Union',
        'Invoice At Issue To Club',
        'Invoice At Issue'
      ),
    ];
    if (collection.net_after_advances === 0)
      lines[lines.length - 1] = line('Nothing Owed At Issue', 0);
    if (
      Number.isFinite(snapshot.issued_amount) &&
      Number.isFinite(row.owed) &&
      row.owed < snapshot.issued_amount
    ) {
      lines.push(
        line(
          'Credits Applied After Issue',
          Math.round((snapshot.issued_amount - row.owed) * 100) / 100
        )
      );
    }
  } else return null;
  return lines;
}

export function remainingAmount(row) {
  return finite(row?.remaining);
}

export function receiptActorName(receipt) {
  const name = typeof receipt?.by_name === 'string' ? receipt.by_name.trim() : '';
  return name && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(name)
    ? name
    : 'Unnamed Member';
}

export function viewerHeadline(row) {
  const remaining = remainingAmount(row);
  if (remaining === null || remaining < 0 || ['disputed', 'cancelled'].includes(row.status))
    return null;
  if (remaining === 0) return 'Nothing Owed';
  if (row.viewer_side === 'payer') return 'You Owe ' + formatChips(remaining);
  if (row.viewer_side === 'payee') return "You're Owed " + formatChips(remaining);
  return null;
}

export function remainingOf(row) {
  return finite(row?.remaining) ?? 0;
}

/** The payee (or anyone the server allows) can record the remaining balance as received. */
export function canMarkPaid(row) {
  return Boolean(row?.can_mark_paid) && !row?.nothing_owed && remainingOf(row) > 0;
}

/** The payer sees that the other side has to confirm. */
export function awaitingPayee(row) {
  const status = String(row?.status || '').toLowerCase();
  return (
    !row?.can_mark_paid &&
    !row?.nothing_owed &&
    remainingOf(row) > 0 &&
    (status === 'unpaid' || status === 'partial' || status === 'overdue' || status === '')
  );
}

export function headline(row) {
  const payer = row?.payer_name || 'Payer';
  const payee = row?.payee_name || 'Payee';
  if (row?.nothing_owed) return `${payer} · ${payee}`;
  return row?.status === 'paid' ? `${payer} Paid ${payee}` : `${payer} Owes ${payee}`;
}

/** Latest receipt line, for a paid invoice. */
export function receiptLine(row) {
  const receipts = Array.isArray(row?.receipts) ? row.receipts : [];
  if (!receipts.length) return null;
  const latest = receipts.reduce((best, r) =>
    (Date.parse(r?.received_at) || 0) >= (Date.parse(best?.received_at) || 0) ? r : best
  );
  const who = latest?.by_name ? `Marked Paid By ${latest.by_name}` : 'Marked Paid';
  const when = formatChicago(latest?.received_at);
  return when ? `${who} · ${when}` : who;
}

/**
 * The only mark_paid item the dock ever sends. The amount is not computed
 * here or anywhere in the dock: expected_remaining is the live row's own
 * remaining value, passed through untouched so the server can refuse a stale
 * confirmation with 409.
 */
export function markPaidItem(row, operationId) {
  return { invoice_id: row.id, operation_id: operationId, expected_remaining: row.remaining };
}

function firstLine(meta) {
  const lines = meta?.lines;
  if (Array.isArray(lines)) return lines[0] || {};
  return lines && typeof lines === 'object' ? lines : {};
}

/** What the card can still say from the message itself while the status call is down. */
export function fallbackFromMetadata(meta) {
  const line = firstLine(meta);
  return {
    number: meta?.invoice_number ?? null,
    amount: formatChips(meta?.amount),
    week: formatWeek(line.period_start ?? meta?.period_start, line.period_end ?? meta?.period_end),
  };
}
