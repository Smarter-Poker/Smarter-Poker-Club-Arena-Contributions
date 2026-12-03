import { unionEcoRows } from '../utils/unionEco';
import { usePlayerPreference } from '../hooks/usePlayerPreference';
/**
 * UNION STATEMENTS
 * ============================================================================
 * The union lead's side of the weekly square-up.
 *
 * Until this page existed the statements could only be read from the club that
 * received one. That is a structural blind spot, not merely a missing screen:
 * a per-club view can never show you the club you FORGOT to bill. So this
 * board is built around the club list, not the invoice list. Every club in the
 * union appears for the period, and a club with no statement appears as
 * "no statement" rather than quietly not appearing at all.
 *
 * Data: ca_union_statement_board, gated server-side on ca_can_oversee_union
 * (union owner, union admin, or platform admin). The client gate below is
 * cosmetic; the RPC raises 42501 on its own.
 *
 * Issuing goes through /api/club-arena/union-invoice, the same route the
 * Monday Open Claw job calls. Everything downstream is idempotent - one
 * statement per club per period, and message_sent stops a delivery happening
 * twice - so the button here is a safety net for a Monday that did not fire,
 * not a second billing path.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useUnionRouteId } from '../hooks/useUnionRouteId';
import { supabase } from '../lib/supabase';
import { useAuthUser } from '../hooks/useAuthUser';
import { isAuthzError } from '../utils/clubDashboard';
import { reportError } from '../utils/errorReporter';
import { downloadCsv, csvEscape } from '../utils/downloadCsv';
import { useToast } from '../components/common/Toast';
import styles from './UnionStatementsPage.module.css';
import UnionAccountingRunStatus from '../components/agent/UnionAccountingRunStatus';
import CasinoSurfaceHeader from '../components/rewards/RewardsSurfaceHeader';
import { SpadeConsole } from '../components/console/SpadeConsole';
import { useIsMounted } from '../hooks/useIsMounted';
import { holdUnsavedWork } from '../lib/navigationGuard';
import { titleCase } from '../utils/titleCase';
import { figureDigits, formatWalletChips } from '../utils/format';
import {
  chicagoDayLabel,
  chicagoInstantLabel,
  parseUnionStatementBoard,
  statementClubName,
  unionStatementAmountDue,
  unionStatementPayLine,
  unionStatementWeekLabel,
  type UnionStatementBoard as Board,
  type UnionStatementClub as BoardClub,
} from '../utils/unionStatementBoard';
import {
  buildUnionStatementDocument,
  printUnionStatementDocument,
} from '../utils/unionStatementDocument';
import { parseUnionInsurancePnl, type UnionInsurancePnl } from '../utils/unionInsurancePnl';
import {
  parseUnionPresettlementReceipt,
  parseUnionStatementPaidReceipt,
  readPendingUnionPresettlement,
  reserveUnionPresettlement,
  acknowledgeUnionPresettlement,
  UNION_PRESETTLEMENT_NOTE,
} from '../utils/unionStatementMutations';

interface BoardSnapshot {
  scope: string;
  board: Board;
}

interface InsuranceSnapshot {
  scope: string;
  value: UnionInsurancePnl;
}

interface RequestState {
  scope: string;
  loading: boolean;
  error: string | null;
}

interface StatementIssueReceipt {
  issued: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function parseStatementIssueReceipt(
  value: unknown,
  expectedUnionId: string,
  expectedPeriodEnd: string | null
): StatementIssueReceipt {
  if (!isRecord(value) || value.success !== true) {
    throw new Error('Statement issue response did not declare literal success');
  }

  const issued = value.issued;
  const invoices = value.invoices;
  const hasIssued = Object.prototype.hasOwnProperty.call(value, 'issued');
  const hasInvoices = Object.prototype.hasOwnProperty.call(value, 'invoices');
  if (!hasIssued && !hasInvoices) {
    throw new Error('Statement issue response omitted its issued count');
  }
  if (
    (hasIssued && (!Number.isSafeInteger(issued) || Number(issued) < 0)) ||
    (hasInvoices && (!Number.isSafeInteger(invoices) || Number(invoices) < 0)) ||
    (hasIssued && hasInvoices && issued !== invoices)
  ) {
    throw new Error('Statement issue response carried an invalid issued count');
  }

  const receiptUnion = value.union_id ?? value.unionId;
  if (receiptUnion !== undefined && receiptUnion !== expectedUnionId) {
    throw new Error('Statement issue response belonged to another union');
  }

  const receiptPeriodEnd = value.period_end ?? value.periodEnd;
  if (
    receiptPeriodEnd !== undefined &&
    (typeof receiptPeriodEnd !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(receiptPeriodEnd) ||
      (expectedPeriodEnd !== null &&
        receiptPeriodEnd.slice(0, 10) !== expectedPeriodEnd.slice(0, 10)))
  ) {
    throw new Error('Statement issue response belonged to another period');
  }

  return { issued: Number(hasIssued ? issued : invoices) };
}

/* Every statement figure is printed exactly as stored: separators, at least
   two places, never a K/M suffix and never "Under 1" (owner specification
   2026-11-14, item 8). The board parser has already refused any figure that
   is not an exact chip-cent amount. */
function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return 'Unavailable';
  return formatWalletChips(n);
}

function compactInt(n: number | null | undefined): string {
  return Number(n || 0).toLocaleString('en-US');
}

/** A money cell: the stored figure's exact digits with at least two places. */
class CsvFigure {
  constructor(readonly text: string) {}
}

function csvMoney(n: number | null | undefined): CsvFigure | null {
  if (n === null || n === undefined) return null;
  const digits = figureDigits(n);
  if (!digits) return null;
  return new CsvFigure(
    `${digits.negative ? '-' : ''}${digits.whole}.${digits.fraction.padEnd(2, '0')}`
  );
}

function boardToCsv(rows: BoardClub[], unionName: string | null): string {
  // Money cells are digits, a sign and a point only, so they are written
  // as-is: the spreadsheet guard would turn a negative figure into text.
  const cell = (value: unknown) => (value instanceof CsvFigure ? value.text : csvEscape(value));
  const head = [
    'statement_kind',
    'invoice_number',
    'week_start_inclusive_chicago',
    'week_end_exclusive_chicago',
    'week_start_inclusive_instant',
    'week_end_exclusive_instant',
    'issued_by',
    'issued_to',
    'payer_pays_payee',
    'amount_due',
    'credited_by',
    'amount_due_after_credits',
    'club_name',
    'club_code',
    'status',
    'amount',
    'direction',
    'delivered',
    'due_at',
    'payment_details_available',
    'paid_total',
    'remaining_unpaid_balance',
    'rake_generated',
    'rakeback_due',
    'union_fee_kept',
    'players_won',
    'cash_player_net_loss',
    'tournament_player_net_loss',
    'total_player_net_loss',
    'club_rakeback_credit',
    'eco_charge',
    'full_weekly_net_due_to_union',
    'eco_amount',
    'cash_eco_amount',
    'tournament_eco_amount',
    'cash_eco_base',
    'cash_eco_rate',
    'cash_eco_terms_id',
    'cash_eco_record_id',
    'tournament_eco_base',
    'tournament_eco_rate',
    'tournament_eco_terms_id',
    'tournament_eco_record_id',
    'presettled',
    'settled_in_chips',
    'player_result_excluding_fees',
    'rakeback_paid_to_club',
    'signed_amount_due_positive_union_pays',
    'weekly_collectible_before_advances_positive_club_owes',
    'weekly_collectible_at_issue_positive_club_owes',
  ];
  const union = unionName ?? 'Union';
  // Member clubs first; the union's own house club statement last.
  const ordered = [...rows.filter((r) => !r.union_house), ...rows.filter((r) => r.union_house)];
  const lines = ordered.map((r) =>
    [
      r.union_house ? 'union house club statement' : 'member club statement',
      r.invoice_number ?? null,
      r.period_start_at ? `${chicagoInstantLabel(r.period_start_at)} Chicago Time` : null,
      r.period_end_at ? `${chicagoInstantLabel(r.period_end_at)} Chicago Time` : null,
      r.period_start_at ?? null,
      r.period_end_at ?? null,
      r.status === 'missing' ? null : union,
      r.status === 'missing' ? null : statementClubName(r, r.club_name),
      unionStatementPayLine(r, r.club_name, union),
      unionStatementAmountDue(r, r.club_name, union),
      (r.credit_notes || []).map((note) => note.invoice_number).join(' ') || null,
      csvMoney(
        r.status === 'missing'
          ? null
          : r.credit_notes?.length
            ? (r.remaining_after_credits ?? null)
            : Math.abs(r.amount)
      ),
      r.club_name,
      r.club_code,
      r.status,
      csvMoney(r.amount),
      r.direction,
      r.message_sent,
      r.due_at,
      r.payment_details_available,
      csvMoney(r.paid_total),
      csvMoney(r.remaining_unpaid),
      csvMoney(r.rake_generated),
      csvMoney(r.rakeback_due),
      csvMoney(r.union_fee_kept),
      csvMoney(r.players_won),
      csvMoney(r.weekly_player_results?.cash_net_loss),
      csvMoney(r.weekly_player_results?.tournament_net_loss),
      csvMoney(r.weekly_player_results?.total_net_loss),
      csvMoney(r.weekly_player_results?.rakeback_credit),
      csvMoney(r.weekly_player_results?.eco_charge),
      csvMoney(r.weekly_collection ? null : r.weekly_player_results?.weekly_net_due_to_union),
      csvMoney(r.eco_amount),
      ...unionEcoRows(r).map(([, value]) => (value === null ? 'Unavailable' : csvMoney(value))),
      ...(['cash', 'tournament'] as const).flatMap((activity) => {
        const c = r.eco_components?.find((component) => component.activity === activity);
        return c
          ? [csvMoney(c.base), c.rate, c.terms_id, c.record_id]
          : ['Unavailable', 'Unavailable', 'Unavailable', 'Unavailable'];
      }),
      csvMoney(r.presettled),
      csvMoney(r.settled_in_chips),
      csvMoney(r.player_pnl_net),
      csvMoney(r.status === 'missing' ? null : r.rakeback_due),
      csvMoney(r.stored_outstanding),
      csvMoney(r.weekly_collection?.net_before_advances),
      csvMoney(r.weekly_collection?.net_after_advances),
    ]
      .map(cell)
      .join(',')
  );
  return [head.join(','), ...lines].join('\n');
}

/* What "settled in chips" is, from its producer (fn_union_club_invoice:
   settled_in_chips = player_pnl_net + rakeback_due) and the read-only
   evidence for the week ending 2026-11-09: the only union-to-club transfer
   in it is the Monday rakeback; the player result excluding fees was settled
   at the tables during the week. Neither part is billed again: the amount
   due is what remains, the recorded ECO plus recorded presettlements. */
function settledInChipsNote(
  c: Pick<BoardClub, 'settled_in_chips' | 'rakeback_due' | 'player_pnl_net'>,
  union: string,
  club: string
): string {
  const rakeback =
    c.rakeback_due === 0
      ? `No Rakeback Was Paid To ${club} For This Week`
      : `${money(c.rakeback_due)} Is The Rakeback ${union} Paid To ${club} With The Monday Rakeback, The Only Union To Club Transfer In It`;
  return (
    `Settled In Chips Is ${money(c.settled_in_chips)} And Has Already Moved. ${rakeback}. ` +
    `${money(c.player_pnl_net)} Is The Player Result Excluding Fees, Already Settled At The ` +
    `Tables During The Week (Pots, Bad Beat Jackpot Drops And Awards, Tournament Entries And ` +
    `Prizes); It Is Not A Union Or Club Transfer. Neither Part Is Billed Again.`
  );
}

export default function UnionStatementsPage() {
  const navigate = useNavigate();
  const { unionId, unionRef } = useUnionRouteId();
  const { user, isHydrating } = useAuthUser();
  const toast = useToast();
  const isMounted = useIsMounted();

  /* A route can go A -> B -> A while an A request is still running. The
     monotonically increasing identity makes the returning A a different
     scope, so neither reads nor writes from the first visit can land. */
  const routeScopeKey = `${user?.id ?? 'signed-out'}:${unionRef ?? 'no-route'}:${unionId ?? 'unresolved'}`;
  const lastRouteScopeRef = useRef(routeScopeKey);
  const routeVersionRef = useRef(0);
  if (lastRouteScopeRef.current !== routeScopeKey) {
    lastRouteScopeRef.current = routeScopeKey;
    routeVersionRef.current += 1;
  }
  const routeIdentity = `${routeVersionRef.current}:${routeScopeKey}`;
  const activeRouteRef = useRef(routeIdentity);
  activeRouteRef.current = routeIdentity;

  const [savedPeriod, setSavedPeriod] = usePlayerPreference<string | null>(
    'unionStatements.period',
    null,
    unionId ?? unionRef
  );
  const [periodSelection, setPeriodSelection] = useState<{
    owner: string;
    value: string | null;
  }>({ owner: '', value: null });
  // Issuing a new statement may temporarily show latest; only a period-chip gesture changes the saved preference.
  const period = periodSelection.owner === routeIdentity ? periodSelection.value : savedPeriod;
  const boardScopeKey = `${routeIdentity}:${period ?? 'latest'}`;
  const lastBoardScopeRef = useRef(boardScopeKey);
  const boardScopeVersionRef = useRef(0);
  if (lastBoardScopeRef.current !== boardScopeKey) {
    lastBoardScopeRef.current = boardScopeKey;
    boardScopeVersionRef.current += 1;
  }
  const scopeIdentity = `${boardScopeVersionRef.current}:${boardScopeKey}`;
  const activeScopeRef = useRef(scopeIdentity);
  activeScopeRef.current = scopeIdentity;

  const [snapshot, setSnapshot] = useState<BoardSnapshot | null>(null);
  const [insuranceSnapshot, setInsuranceSnapshot] = useState<InsuranceSnapshot | null>(null);
  const [requestState, setRequestState] = useState<RequestState>({
    scope: scopeIdentity,
    loading: true,
    error: null,
  });
  const [expanded, setExpanded] = useState<string | null>(null);
  const [issuingScope, setIssuingScope] = useState<string | null>(null);
  const [confirmIssue, setConfirmIssue] = useState(false);
  // Recording a payment that arrived DURING a period, so the next statement
  // asks for less. union_presettlements has existed for months and never held
  // a row, because nothing could put one there.
  const [payingClub, setPayingClub] = useState<string | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payPending, setPayPending] = useState(false);
  const [payingScope, setPayingScope] = useState<string | null>(null);
  // Switching period, and issuing, can both leave two reads in flight. Without
  // a version the older one may land last and show the wrong week's money.
  const requestVersionRef = useRef(0);
  const issueInFlightRef = useRef<string | null>(null);
  const paymentInFlightRef = useRef<string | null>(null);
  const settlementInFlightRef = useRef<{ scope: string; invoiceId: string } | null>(null);
  const [settlingAction, setSettlingAction] = useState<{
    scope: string;
    invoiceId: string;
  } | null>(null);

  const board = snapshot?.scope === scopeIdentity ? snapshot.board : null;
  const expandedInvoice = board?.clubs.find((club) => club.club_id === expanded)?.invoice_id;
  const [paymentActions, setPaymentActions] = useState<{
    invoice: string;
    scope: string;
    receive: boolean;
    reopen: boolean;
  } | null>(null);
  const operation = useRef<{
    scope: string;
    invoice: string;
    remaining: number;
    id: string;
  } | null>(null);
  useEffect(() => {
    let active = true;
    setPaymentActions(null);
    if (expandedInvoice) {
      void (async () => {
        try {
          const { data, error } = await supabase.rpc('ca_union_statement_payment_actions', {
            p_invoice_id: expandedInvoice,
          });
          if (error) throw error;
          if (active && isRecord(data)) {
            setPaymentActions({
              scope: scopeIdentity,
              invoice: expandedInvoice,
              receive: data.receive === true,
              reopen: data.reopen === true,
            });
          }
        } catch (error) {
          if (active) reportError(error, 'UnionStatementsPage.payment_actions');
        }
      })();
    }
    return () => {
      active = false;
    };
  }, [expandedInvoice, scopeIdentity, board]);
  const insurancePnl = insuranceSnapshot?.scope === routeIdentity ? insuranceSnapshot.value : null;
  const stateForScope: RequestState =
    requestState.scope === scopeIdentity
      ? requestState
      : { scope: scopeIdentity, loading: true, error: null };
  const { loading, error } = stateForScope;
  const issuing = issuingScope === scopeIdentity;
  const payBusy = payingScope === scopeIdentity;
  const settlingId = settlingAction?.scope === scopeIdentity ? settlingAction.invoiceId : null;

  const hasStatementWork = Boolean(
    confirmIssue || payingClub || payAmount.trim() || payBusy || issuing || settlingId
  );
  useEffect(() => (hasStatementWork ? holdUnsavedWork() : undefined), [hasStatementWork]);

  useEffect(() => {
    setExpanded(null);
    setConfirmIssue(false);
    setPayingClub(null);
    setPayAmount('');
    setPayPending(false);
    setRequestState({ scope: scopeIdentity, loading: true, error: null });
  }, [scopeIdentity]);

  useEffect(() => {
    if (isHydrating || !user?.id || !unionId) return;
    let cancelled = false;
    const requestRoute = routeIdentity;
    const isCurrent = () =>
      !cancelled && isMounted.current && activeRouteRef.current === requestRoute;
    void (async () => {
      try {
        const { data, error: insError } = await supabase.rpc('ca_union_insurance_pnl', {
          p_union_id: unionId,
          p_days: 14,
        });
        if (!isCurrent()) return;
        if (insError) {
          if (!isAuthzError(insError)) reportError(insError, 'UnionStatementsPage.insurance_pnl');
          setInsuranceSnapshot((current) => (current?.scope === requestRoute ? null : current));
        } else {
          try {
            const parsed = parseUnionInsurancePnl(data, unionId, 14);
            setInsuranceSnapshot({ scope: requestRoute, value: parsed });
          } catch (shapeError) {
            reportError(shapeError, 'UnionStatementsPage.insurance_shape', { unionId });
            setInsuranceSnapshot((current) => (current?.scope === requestRoute ? null : current));
          }
        }
      } catch (caught) {
        reportError(caught, 'UnionStatementsPage.insurance_pnl');
        if (isCurrent()) {
          setInsuranceSnapshot((current) => (current?.scope === requestRoute ? null : current));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isHydrating, isMounted, routeIdentity, unionId, user?.id]);

  const load = useCallback(async () => {
    const requestScope = scopeIdentity;
    const requestId = ++requestVersionRef.current;
    const isCurrent = () =>
      isMounted.current &&
      activeScopeRef.current === requestScope &&
      requestVersionRef.current === requestId;

    if (isHydrating) return;
    if (!user?.id) {
      setRequestState({ scope: requestScope, loading: false, error: null });
      return;
    }
    if (!unionId) {
      setRequestState({
        scope: requestScope,
        loading: false,
        error: 'No Union Selected.',
      });
      return;
    }
    // Raised on every load, not just the first: tapping a period chip used to
    // leave the previous period's totals and rows on screen with no spinner,
    // which reads as the new period's money.
    setRequestState({ scope: requestScope, loading: true, error: null });
    try {
      const { data, error: rpcError } = await supabase.rpc('ca_union_statement_board', {
        p_union_id: unionId,
        p_period_end: period,
        p_history: 12,
      });
      if (!isCurrent()) return;
      if (rpcError) {
        const message = isAuthzError(rpcError)
          ? 'You Need To Be A Union Owner Or Admin To See Statements.'
          : 'Could Not Load Statements.';
        if (isAuthzError(rpcError)) {
          // The server owns this permission decision. The client only says it.
        } else {
          reportError(rpcError, 'UnionStatementsPage.board_rpc');
        }
        setSnapshot((current) => (current?.scope === requestScope ? null : current));
        setRequestState({ scope: requestScope, loading: false, error: message });
      } else {
        try {
          const parsed = parseUnionStatementBoard(data, unionId, period);
          setSnapshot({ scope: requestScope, board: parsed });
          setRequestState({ scope: requestScope, loading: false, error: null });
          setExpanded(null);
        } catch (shapeError) {
          reportError(shapeError, 'UnionStatementsPage.board_shape');
          setSnapshot((current) => (current?.scope === requestScope ? null : current));
          setRequestState({
            scope: requestScope,
            loading: false,
            error: 'Could Not Load Statements.',
          });
        }
      }
    } catch (caught) {
      reportError(caught, 'UnionStatementsPage.board_rpc');
      if (isCurrent()) {
        setSnapshot((current) => (current?.scope === requestScope ? null : current));
        setRequestState({
          scope: requestScope,
          loading: false,
          error: 'Could Not Load Statements.',
        });
      }
    } finally {
      if (isCurrent()) {
        setRequestState((current) =>
          current.scope === requestScope ? { ...current, loading: false } : current
        );
      }
    }
  }, [isHydrating, isMounted, period, scopeIdentity, unionId, user?.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const issue = useCallback(async () => {
    if (!unionId || !board || board.union_id !== unionId) return;
    const actionScope = scopeIdentity;
    const expectedPeriodEnd = period === null ? board.period_end : null;
    if (issueInFlightRef.current === actionScope) return;
    issueInFlightRef.current = actionScope;
    const isCurrent = () => isMounted.current && activeScopeRef.current === actionScope;
    setIssuingScope(actionScope);
    setConfirmIssue(false);
    try {
      const { data: sess, error: sessionError } = await supabase.auth.getSession();
      if (!isCurrent()) return;
      if (sessionError) {
        reportError(sessionError, 'UnionStatementsPage.issue_session');
        toast.error('Your Session Could Not Be Verified. Please Sign In Again.');
        return;
      }
      const token = sess?.session?.access_token;
      if (!token) {
        toast.error('Your Session Expired. Please Sign In Again.');
        return;
      }
      const res = await fetch('/api/club-arena/union-invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'issue', unionId }),
      });
      const json: unknown = await res.json();
      if (!isCurrent()) return;
      if (!res.ok) {
        toast.error(
          isRecord(json) && typeof json.error === 'string'
            ? json.error
            : 'Could Not Issue Statements'
        );
        return;
      }
      let receipt: StatementIssueReceipt;
      try {
        receipt = parseStatementIssueReceipt(json, unionId, expectedPeriodEnd);
      } catch (receiptError) {
        reportError(receiptError, 'UnionStatementsPage.issue_receipt', {
          unionId,
          periodEnd: expectedPeriodEnd,
        });
        toast.error('Statement Delivery Receipt Could Not Be Verified. Review The Board.');
        return;
      }
      // A period that was already issued comes back with nothing new. That is
      // the idempotency working, not a failure, so the two are said apart.
      const n = receipt.issued;
      toast.success(
        n > 0
          ? `Issued And Delivered ${n} Statements`
          : 'Every Club For This Period Already Has A Statement'
      );
      if (period !== null) {
        setPeriodSelection({ owner: routeIdentity, value: null });
      } else {
        await load();
      }
    } catch (e) {
      reportError(e, 'UnionStatementsPage.issue');
      if (isCurrent()) toast.error('Could Not Issue Statements');
    } finally {
      if (issueInFlightRef.current === actionScope) issueInFlightRef.current = null;
      if (isCurrent()) setIssuingScope(null);
    }
  }, [board, isMounted, load, period, routeIdentity, scopeIdentity, toast, unionId]);

  // Recording that a statement was settled. This moves NO chips: the weekly
  // square-up is the bookkeeping record of what was owed for a period, paid
  // between people out of band, and the RPC deliberately leaves the chip
  // transfer columns alone so the two can never be confused.
  const openPayment = useCallback(
    (clubId: string) => {
      if (!user?.id || !unionId) return;
      if (payingClub === clubId) {
        setPayingClub(null);
        return;
      }
      try {
        const pending = readPendingUnionPresettlement(user.id, unionId, clubId);
        setPayingClub(clubId);
        setPayAmount(pending ? pending.amount.toFixed(2) : '');
        setPayPending(!!pending);
      } catch (error) {
        reportError(error, 'UnionStatementsPage.presettlement_recovery');
        toast.error(
          'Payment Request Could Not Be Recovered. Keep This Browser Session And Try Again.'
        );
      }
    },
    [payingClub, toast, unionId, user?.id]
  );

  const recordPayment = useCallback(
    async (clubId: string) => {
      if (!user?.id || !unionId) return;
      const actionScope = scopeIdentity;
      if (paymentInFlightRef.current === actionScope) return;
      const amount = Number(payAmount);
      if (!Number.isFinite(amount) || amount <= 0) {
        toast.error('Enter An Amount Greater Than Zero');
        return;
      }
      // union_presettlements.amount and its receipt are numeric(12,2).
      // Refuse impossible input before persisting an unresolved operation.
      if (amount > 9_999_999_999.99) {
        toast.error('Enter An Amount No Greater Than 9,999,999,999.99 Chips');
        return;
      }
      if (
        !Number.isSafeInteger(Math.round(amount * 100)) ||
        Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001
      ) {
        toast.error('Enter An Amount In Whole Chip Cents');
        return;
      }
      paymentInFlightRef.current = actionScope;
      const isCurrent = () => isMounted.current && activeScopeRef.current === actionScope;
      setPayingScope(actionScope);
      try {
        const request = reserveUnionPresettlement(user.id, unionId, clubId, amount);
        setPayPending(true);
        const { data, error: rpcError } = await supabase.rpc('fn_union_record_presettlement', {
          p_union_id: unionId,
          p_club_id: clubId,
          p_amount: amount,
          p_method: null,
          p_reference: null,
          p_note: UNION_PRESETTLEMENT_NOTE,
          p_operation_id: request.operationId,
        });
        if (!isCurrent()) return;
        if (rpcError) {
          toast.error(
            isAuthzError(rpcError)
              ? 'Only A Union Owner Or Admin Can Record A Payment'
              : 'Payment Status Unconfirmed. Retry To Check The Same Payment.'
          );
          if (!isAuthzError(rpcError)) reportError(rpcError, 'UnionStatementsPage.presettle');
          return;
        }
        let receipt;
        try {
          receipt = parseUnionPresettlementReceipt(data, amount, {
            operationId: request.operationId,
            unionId,
            clubId,
          });
        } catch (receiptError) {
          reportError(receiptError, 'UnionStatementsPage.presettlement_receipt', {
            unionId,
            clubId,
          });
          toast.error('Payment Receipt Could Not Be Verified. Retry To Check The Same Payment.');
          return;
        }
        if (!receipt.success) {
          toast.error(receipt.error);
          return;
        }
        acknowledgeUnionPresettlement(request);
        setPayPending(false);
        toast.success(`Recorded ${money(receipt.amount)}`);
        setPayingClub(null);
        setPayAmount('');
        await load();
      } catch (e) {
        reportError(e, 'UnionStatementsPage.presettle');
        if (isCurrent())
          toast.error('Payment Status Unconfirmed. Retry To Check The Same Payment.');
      } finally {
        if (paymentInFlightRef.current === actionScope) paymentInFlightRef.current = null;
        if (isCurrent()) setPayingScope(null);
      }
    },
    [isMounted, load, payAmount, scopeIdentity, toast, unionId, user?.id]
  );

  const setPaid = useCallback(
    async (invoiceId: string, paid: boolean, remaining: number | null | undefined) => {
      if (
        !invoiceId ||
        paymentActions?.scope !== scopeIdentity ||
        paymentActions.invoice !== invoiceId ||
        !(paid ? paymentActions.receive : paymentActions.reopen)
      )
        return;
      const actionScope = scopeIdentity;
      if (settlementInFlightRef.current?.scope === actionScope) return;
      settlementInFlightRef.current = { scope: actionScope, invoiceId };
      const isCurrent = () => isMounted.current && activeScopeRef.current === actionScope;
      setSettlingAction({ scope: actionScope, invoiceId });
      try {
        if (paid) {
          if (remaining == null || remaining <= 0) return;
          const { data: session, error: sessionError } = await supabase.auth.getSession();
          if (!isCurrent()) return;
          if (sessionError) throw sessionError;
          const token = session?.session?.access_token;
          if (!token) throw new Error('Session expired');
          if (
            operation.current?.scope !== actionScope ||
            operation.current?.invoice !== invoiceId ||
            operation.current?.remaining !== remaining
          )
            operation.current = {
              scope: actionScope,
              invoice: invoiceId,
              remaining,
              id: crypto.randomUUID(),
            };
          const id = operation.current.id;
          const response = await fetch('/api/messenger/receivables', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              action: 'mark_paid',
              items: [{ invoice_id: invoiceId, operation_id: id, expected_remaining: remaining }],
            }),
          });
          const data = await response.json();
          if (!isCurrent()) return;
          const receipt = data?.payments?.[0];
          if (
            !response.ok ||
            data?.success !== true ||
            receipt?.success !== true ||
            receipt.invoice_id !== invoiceId ||
            receipt.amount !== remaining ||
            receipt.remaining !== 0 ||
            receipt.status !== 'paid' ||
            receipt.chips_transferred !== false ||
            (!receipt.duplicate && receipt.operation_id !== id)
          ) {
            reportError(
              new Error('Payment receipt mismatch or request rejected'),
              'UnionStatementsPage.set_paid_receipt',
              { invoiceId, paid }
            );
            toast.error('Statement Receipt Could Not Be Verified. Review The Refreshed Board.');
          } else {
            operation.current = null;
            toast.success('Statement Marked Paid');
          }
          await load();
          return;
        }
        const { data, error: rpcError } = await supabase.rpc('ca_union_set_statement_paid', {
          p_invoice_id: invoiceId,
          p_paid: paid,
          p_amount: null,
          p_note: null,
        });
        if (!isCurrent()) return;
        if (rpcError) {
          toast.error(
            isAuthzError(rpcError)
              ? 'Only A Union Owner Or Admin Can Settle A Statement'
              : 'Could Not Update The Statement'
          );
          if (!isAuthzError(rpcError)) reportError(rpcError, 'UnionStatementsPage.set_paid');
          return;
        }
        let receipt;
        try {
          receipt = parseUnionStatementPaidReceipt(data, invoiceId, paid);
        } catch (receiptError) {
          reportError(receiptError, 'UnionStatementsPage.set_paid_receipt', {
            invoiceId,
            paid,
          });
          toast.error('Statement Receipt Could Not Be Verified. Review The Refreshed Board.');
          await load();
          return;
        }
        if (!receipt.success) {
          toast.error(receipt.error);
          return;
        }
        toast.success(
          !paid
            ? 'Statement Reopened'
            : receipt.already_settled
              ? 'This Statement Was Already Settled'
              : 'Statement Marked Paid'
        );
        await load();
      } catch (e) {
        reportError(e, 'UnionStatementsPage.set_paid');
        if (isCurrent()) toast.error('Could Not Update The Statement');
      } finally {
        if (
          settlementInFlightRef.current?.scope === actionScope &&
          settlementInFlightRef.current.invoiceId === invoiceId
        ) {
          settlementInFlightRef.current = null;
        }
        if (isCurrent()) setSettlingAction(null);
      }
    },
    [isMounted, load, scopeIdentity, toast, paymentActions]
  );

  const exportCsv = useCallback(() => {
    if (!board?.clubs?.length) return;
    downloadCsv(
      `union_statements_${board.period_end || 'latest'}.csv`,
      boardToCsv(board.clubs, board.union_name)
    );
  }, [board]);

  const totals = board?.totals;

  // The selected accounting week, printed from the stored instants. A board
  // from before 20261115011424 has dates only and says so rather than
  // implying a midnight-to-midnight week.
  const periodLabel = useMemo(() => {
    if (!board) return '';
    const week = unionStatementWeekLabel(board.period_start_at, board.period_end_at);
    if (week) return `Week: ${week}`;
    if (board.period_start && board.period_end) {
      return `Week Ending ${board.period_end} 2:00 AM Chicago Time`;
    }
    return board.period_end || 'No Statements Issued Yet';
  }, [board]);

  const unionLabel = board?.union_name ? titleCase(board.union_name) : 'The Union';
  const memberStatements = (board?.clubs || []).filter((c) => !c.union_house);
  const houseStatements = (board?.clubs || []).filter((c) => c.union_house);

  const renderStatement = (c: BoardClub) => {
    const open = expanded === c.club_id;
    const clubLabel = titleCase(c.club_name);
    const square = c.status !== 'missing' && (c.direction === 'square' || c.amount === 0);
    const amountDue = unionStatementAmountDue(c, clubLabel, unionLabel);
    const credited = (c.credit_notes?.length ?? 0) > 0;
    const remaining = credited ? (c.remaining_after_credits ?? 0) : Math.abs(c.amount);
    const nothingDue = square || remaining === 0;
    const week = unionStatementWeekLabel(c.period_start_at, c.period_end_at);
    const pillClass =
      c.status === 'missing'
        ? styles.pillMissing
        : c.status === 'paid'
          ? styles.pillPaid
          : c.overdue
            ? styles.pillOverdue
            : styles.pillOpen;
    const lines: Array<[string, number | null]> = [
      ['Rake Generated', c.rake_generated],
      ['Union Fee Kept', c.union_fee_kept],
      ['Rakeback Paid To The Club', c.rakeback_due],
      ['Player Win/Loss, Fees Paid Included', c.players_won],
      ['Player Result Excluding Fees', c.player_pnl_net ?? null],
      // Invoices issued before 2026-11-12 carry no cash / tournament split.
      ...(c.weekly_player_results
        ? ([
            ['Cash Player Net Loss', c.weekly_player_results.cash_net_loss],
            ['Tournament Player Net Loss', c.weekly_player_results.tournament_net_loss],
            ['Total Player Net Loss', c.weekly_player_results.total_net_loss],
            ['Less Club Rakeback Credit', c.weekly_player_results.rakeback_credit],
            [
              'ECO Charge Or Credit (Positive Means The Club Pays)',
              c.weekly_player_results.eco_charge,
            ],
            [
              c.weekly_collection
                ? 'Weekly Activity Including ECO (Informational)'
                : 'Full Weekly Net (Positive Club Owes)',
              c.weekly_player_results.weekly_net_due_to_union,
            ],
          ] as Array<[string, number]>)
        : []),
      ...unionEcoRows(c),
      ...(c.eco_components || []).map((eco): [string, number] => [
        `${eco.activity === 'cash' ? 'Cash' : 'Tournament'} ECO Base (${(eco.rate * 100).toFixed(1)}%)`,
        eco.base,
      ]),
      ['Combined ECO Adjustment (Negative Means The Club Pays)', c.eco_amount],
      ...(c.weekly_collection
        ? ([
            [
              'Player Result After Rakeback (Positive Club Owes)',
              c.weekly_collection.net_before_advances,
            ],
            [
              'Invoice At Issue After Advances (Positive Club Owes)',
              c.weekly_collection.net_after_advances,
            ],
          ] as Array<[string, number]>)
        : []),
      ['Recorded Presettlements', c.presettled],
      ['Settled In Chips', c.settled_in_chips ?? null],
      ['Remaining Unpaid Balance', c.remaining_unpaid ?? null],
    ];
    return (
      <div className={styles.clubRow} key={c.club_id}>
        <button
          type="button"
          className={styles.clubMain}
          onClick={() => setExpanded(open ? null : c.club_id)}
          aria-expanded={open}
          aria-label={`${titleCase(c.club_name)} Statement Details`}
        >
          <div className={styles.clubText}>
            <div className={styles.clubName}>{titleCase(c.club_name)}</div>
            <div className={styles.clubMeta}>
              <span className={`${styles.pill} ${pillClass}`}>
                {c.payment_details_available === false
                  ? 'Paid Record Only'
                  : c.status === 'missing'
                    ? 'No Statement'
                    : c.overdue
                      ? 'Overdue'
                      : titleCase(c.status)}
              </span>
              {c.status !== 'missing' && (
                <span className={c.message_sent ? styles.deliveredYes : styles.deliveredNo}>
                  {c.message_sent ? 'Delivered' : 'Not Delivered'}
                </span>
              )}
              {c.due_at && !nothingDue && <span>Due {chicagoDayLabel(c.due_at)}</span>}
            </div>
          </div>
          <div className={styles.clubAmount}>
            <div className={`${styles.amountValue} ${c.amount < 0 ? styles.neg : styles.pos}`}>
              {c.status === 'missing' ? '--' : money(remaining)}
            </div>
            <div className={styles.amountLabel}>
              {c.status === 'missing'
                ? 'Not Billed'
                : square
                  ? 'Square'
                  : credited && remaining === 0
                    ? 'Credited In Full'
                    : c.direction === 'union owes club'
                      ? c.union_house
                        ? 'Union Pays House Club'
                        : 'Union Pays Club'
                      : 'Club Pays Union'}
            </div>
          </div>
        </button>

        {open && (
          <div className={styles.breakdown}>
            {c.status === 'missing' ? (
              <div className={styles.state}>
                This Club Has No Statement For The Period. Issuing Will Create One.
              </div>
            ) : (
              <>
                <dl className={styles.document} aria-label={`${clubLabel} Statement Document`}>
                  {c.invoice_number && (
                    <div className={styles.documentLine}>
                      <dt>Invoice</dt>
                      <dd>{c.invoice_number}</dd>
                    </div>
                  )}
                  <div className={styles.documentLine}>
                    <dt>Week</dt>
                    <dd>
                      {week ?? periodLabel}
                      {week && (
                        <span className={styles.documentHint}> Start Included, End Excluded.</span>
                      )}
                    </dd>
                  </div>
                  <div className={styles.documentLine}>
                    <dt>Issued By</dt>
                    <dd>{unionLabel}</dd>
                  </div>
                  <div className={styles.documentLine}>
                    <dt>Issued To</dt>
                    <dd>
                      {c.union_house ? `${clubLabel} (The Union's Own House Club)` : clubLabel}
                    </dd>
                  </div>
                  <div className={styles.documentLine}>
                    <dt>Amount Due</dt>
                    <dd className={styles.documentDue}>{amountDue}</dd>
                  </div>
                  {credited && (
                    <div className={styles.documentLine}>
                      <dt>Credited By</dt>
                      <dd>
                        {(c.credit_notes || [])
                          .map((note) => `${note.invoice_number} (${money(note.amount)})`)
                          .join(', ')}{' '}
                        Against An Original {money(Math.abs(c.amount))}
                      </dd>
                    </div>
                  )}
                  {c.due_at && !nothingDue && (
                    <div className={styles.documentLine}>
                      <dt>Due</dt>
                      <dd>{chicagoInstantLabel(c.due_at)} Chicago Time</dd>
                    </div>
                  )}
                </dl>
                {lines.map(([label, value]) => (
                  <div className={styles.breakdownLine} key={label}>
                    <span>{label}</span>
                    <span>{money(value)}</span>
                  </div>
                ))}
              </>
            )}
            {c.status !== 'missing' &&
              !c.weekly_collection &&
              c.settled_in_chips !== null &&
              c.settled_in_chips !== undefined &&
              c.player_pnl_net !== null &&
              c.player_pnl_net !== undefined && (
                <div className={styles.state}>{settledInChipsNote(c, unionLabel, clubLabel)}</div>
              )}
            {c.status !== 'missing' &&
              !c.weekly_collection &&
              c.stored_outstanding !== null &&
              c.stored_outstanding !== undefined && (
                <div className={styles.state}>
                  Amount Due Is What Remains: Combined ECO {money(c.eco_amount)} Plus Recorded
                  Presettlements {money(c.presettled)} Equals {money(c.stored_outstanding)}.{' '}
                  {square ? 'Nothing Is Owed Either Way.' : `${amountDue}.`}
                </div>
              )}
            {c.weekly_collection && (
              <div className={styles.state}>
                The Weekly Invoice Includes Player Win/Loss And Club Rakeback. Advances Apply At
                Issue. Credit Notes And Payments Reduce The Unpaid Balance.
              </div>
            )}
            {c.status !== 'missing' && !c.weekly_collection && (
              <div className={styles.state}>
                Signs: Player Win/Loss, Player Result Excluding Fees, Settled In Chips And Combined
                ECO Are Counted Toward The Club, So Negative Means Players Lost Or The Club Pays.
                The Two Player Figures Differ By Exactly The Rake Generated; Neither Is An Amount
                Due.
                {c.weekly_player_results
                  ? ' The Net Loss Lines, ECO Charge Or Credit And Full Weekly Net Are Counted From The Club Side, So Positive Means Players Lost Or The Club Pays. Less Club Rakeback Credit Is The Rakeback The Union Paid The Club, Subtracted In The Full Weekly Net. Full Weekly Net Includes The Fees Players Paid And Recorded ECO; It Is A Summary, Not An Additional Payment Request.'
                  : ' The Cash And Tournament Player Split Was Not Recorded On This Invoice.'}{' '}
                The Remaining Unpaid Balance Is The Amount Due Above Less Recorded Payments.
              </div>
            )}
            {c.payment_details_available === false && (
              <div className={styles.state}>
                Historical Payment Details Are Unavailable. The Recorded Paid Status Does Not Verify
                A Payment Amount Or Remaining Balance.
              </div>
            )}
            {c.paid_total !== null && c.paid_total > 0 && c.status !== 'paid' && (
              <div className={styles.breakdownLine}>
                <span>Part Paid</span>
                <span>
                  {money(c.paid_total)} Of {money(remaining)}
                </span>
              </div>
            )}

            {payingClub === c.club_id && (
              <div className={styles.payRow}>
                <input
                  className={styles.payInput}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  value={payAmount}
                  disabled={payBusy || payPending}
                  onChange={(e) => setPayAmount(e.target.value)}
                  placeholder="Amount Received"
                  aria-label={`Payment Received From ${titleCase(c.club_name)}`}
                />
                <button
                  type="button"
                  className={styles.payBtn}
                  onClick={() => {
                    void recordPayment(c.club_id);
                  }}
                  disabled={payBusy}
                >
                  {payBusy ? 'Saving...' : payPending ? 'Retry Payment Check' : 'Record'}
                </button>
              </div>
            )}

            <div className={styles.rowActions}>
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => navigate(`/clubs/${c.club_id}/data`)}
              >
                Open Club Data
              </button>
              {c.status !== 'missing' && (
                <button
                  type="button"
                  className={styles.linkBtn}
                  onClick={() =>
                    printUnionStatementDocument(
                      buildUnionStatementDocument(
                        c,
                        board?.union_name ?? null,
                        periodLabel.replace(/^Week: /, '')
                      )
                    )
                  }
                  aria-label={`Download ${clubLabel} Statement`}
                >
                  Download Statement
                </button>
              )}
              <button
                type="button"
                className={styles.linkBtn}
                onClick={() => openPayment(c.club_id)}
              >
                {payingClub === c.club_id ? 'Cancel Advance' : 'Record An Advance'}
              </button>
              {c.invoice_id &&
                paymentActions?.scope === scopeIdentity &&
                paymentActions.invoice === c.invoice_id &&
                c.payment_details_available !== false &&
                (c.status === 'paid'
                  ? paymentActions.reopen
                  : paymentActions.receive && (c.remaining_unpaid ?? 0) > 0) && (
                  <button
                    type="button"
                    className={c.status === 'paid' ? styles.linkBtnMuted : styles.linkBtn}
                    onClick={() => {
                      void setPaid(c.invoice_id as string, c.status !== 'paid', c.remaining_unpaid);
                    }}
                    disabled={settlingId === c.invoice_id}
                  >
                    {settlingId === c.invoice_id
                      ? 'Saving...'
                      : c.status === 'paid'
                        ? 'Reopen'
                        : 'Mark Paid'}
                  </button>
                )}
            </div>
          </div>
        )}
      </div>
    );
  };

  if (isHydrating) {
    return (
      <div className={styles.page}>
        <div className={styles.stateFrame}>
          <SpadeConsole
            eyebrow="Union Finance"
            title="Loading Statements"
            pill="Loading"
            pillInk="gold"
            crest="flat"
            family="spade"
            foot="foot"
          >
            <p className={`sc-copy ${styles.stateBody}`}>Preparing The Statement Board.</p>
          </SpadeConsole>
        </div>
      </div>
    );
  }
  if (!user) {
    return (
      <div className={styles.page}>
        <div className={styles.stateFrame}>
          <SpadeConsole
            eyebrow="Union Finance"
            title="Sign In Required"
            pill="Locked"
            pillInk="red"
            crest="spade"
            family="spade"
            foot="foot"
          >
            <p className={`sc-copy ${styles.stateBody}`}>Sign In To View Statements.</p>
          </SpadeConsole>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.page}>
      <CasinoSurfaceHeader
        title="Union Statements"
        description="Audit Every Member Club For The Selected Period, Including Issued, Delivered, Paid, Outstanding, And Missing Statements."
        status="STATEMENT BOARD // AUTHORITATIVE"
        metrics={[
          { label: 'Clubs', value: totals?.clubs || 0 },
          { label: 'Issued', value: totals?.issued || 0, tone: 'live' },
          { label: 'Missing', value: totals?.missing || 0, tone: 'attention' },
        ]}
        plates={{
          secondary: {
            label: 'Back',
            onClick: () => navigate(-1),
            'aria-label': 'Go Back',
          },
          primary: {
            label: 'Export CSV',
            onClick: exportCsv,
            disabled: !board?.clubs?.length,
            'aria-label': 'Export As CSV',
            ink: 'white',
          },
        }}
      />

      {!loading && unionId && board?.union_id === unionId && board?.period_end && (
        <div className={styles.accountingStatus}>
          <UnionAccountingRunStatus
            key={`${scopeIdentity}:${board.period_end}`}
            unionId={unionId}
            periodEnd={board.period_end}
          />
        </div>
      )}

      <div className={styles.consoleBand}>
        <SpadeConsole
          eyebrow="Union Finance"
          title={confirmIssue ? 'Confirm Statement Delivery' : 'Issue Statements'}
          pill={issuing ? 'Issuing' : confirmIssue ? 'Confirm' : 'Ready'}
          pillInk={issuing || confirmIssue ? 'gold' : 'blue'}
          crest="flat"
          family="shark"
          foot="plates"
          plates={{
            primary: {
              label: confirmIssue
                ? issuing
                  ? 'Issuing'
                  : 'Yes, Issue And Deliver'
                : 'Issue Statements For The Closed Week',
              onClick: confirmIssue
                ? () => {
                    void issue();
                  }
                : () => setConfirmIssue(true),
              disabled: issuing || !unionId || !board || board.union_id !== unionId,
              ink: 'white',
            },
          }}
        >
          <p className={`sc-copy ${styles.actionNote}`}>
            The Monday Job Already Does This. Issuing Again Only Fills In Clubs That Have No
            Statement For The Period. Nothing Is Billed Or Delivered Twice.
          </p>
          {confirmIssue && (
            <button
              type="button"
              className={styles.cancelAction}
              onClick={() => setConfirmIssue(false)}
              disabled={issuing}
            >
              Cancel
            </button>
          )}
        </SpadeConsole>
      </div>

      <div className={styles.consoleBand}>
        <SpadeConsole
          eyebrow="Union Ledger"
          title="Statement Board"
          pill={loading ? 'Loading' : error ? 'Offline' : 'Ready'}
          pillInk={loading ? 'gold' : error ? 'red' : 'green'}
          crest="spade"
          family="spade"
          foot="foot"
          aria-busy={loading}
        >
          <div className={styles.periodBar}>
            <div className={`sc-label sc-ink--blue ${styles.periodLabel}`}>{periodLabel}</div>
            {board?.union_name && (
              <div className={`sc-ink--silver ${styles.unionName}`}>
                {titleCase(board.union_name)}
              </div>
            )}
          </div>

          {board && (board.history?.length ?? 0) > 1 && (
            <div className={styles.periodChips} role="tablist" aria-label="Statement Period">
              {(board.history || []).map((h) => (
                <button
                  key={h.period_end}
                  type="button"
                  role="tab"
                  aria-selected={board.period_end === h.period_end}
                  className={`${styles.chip} ${board.period_end === h.period_end ? styles.active : ''}`}
                  onClick={() => {
                    setSavedPeriod(h.period_end);
                    setPeriodSelection({ owner: routeIdentity, value: h.period_end });
                  }}
                >
                  {h.period_end_at
                    ? `Week Ending ${chicagoDayLabel(h.period_end_at)}`
                    : h.period_end}
                </button>
              ))}
            </div>
          )}

          {totals && (
            <dl className={styles.summary} aria-label="Statement Totals">
              <div className={styles.tile}>
                <dt className={styles.tileLabel}>Clubs Owe</dt>
                <dd className={styles.tileValue}>{money(totals.clubs_owe)}</dd>
              </div>
              <div className={styles.tile}>
                <dt className={styles.tileLabel}>Union Owes</dt>
                <dd className={styles.tileValue}>{money(totals.union_owes)}</dd>
              </div>
              <div className={styles.tile}>
                <dt className={styles.tileLabel}>Still Outstanding</dt>
                <dd className={styles.tileValue}>{money(totals.outstanding)}</dd>
              </div>
              <div className={styles.tile}>
                <dt className={styles.tileLabel}>Combined ECO</dt>
                <dd
                  className={`${styles.tileValue} ${totals.eco_amount < 0 ? styles.neg : styles.pos}`}
                >
                  {money(totals.eco_amount)}
                </dd>
              </div>
              {(['cash', 'tournament'] as const).map((activity) => (
                <div className={styles.tile} key={activity}>
                  <dt className={styles.tileLabel}>
                    {activity === 'cash' ? 'Cash ECO' : 'Tournament ECO'}
                  </dt>
                  <dd className={styles.tileValue}>
                    {money(
                      (activity === 'cash'
                        ? totals.cash_eco_amount
                        : totals.tournament_eco_amount) ?? null
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {totals && (
            <div className={styles.statusStrip} aria-label="Statement Status">
              <span>
                {compactInt(totals.issued)} Of {compactInt(totals.clubs)} Issued
              </span>
              <span>{compactInt(totals.delivered)} Delivered</span>
              <span>{compactInt(totals.paid)} Marked Paid</span>
              <span>{money(totals.collected)} Collected</span>
              <span>{money(totals.rake_generated)} Rake</span>
              {totals.missing > 0 && (
                <span className={styles.warn}>{compactInt(totals.missing)} With No Statement</span>
              )}
            </div>
          )}

          {/* INSURANCE P&L 2026-08-27 (Dan): the union bank's live insurance
              line - last 14 days, straight from the settled-contract ledger. */}
          {insurancePnl && (
            <div className={styles.statusStrip} aria-label="Insurance Profit And Loss">
              <span>Insurance Last 14 Days</span>
              <span
                className={insurancePnl.totals.net < 0 ? styles.neg : styles.pos}
                title="Premiums Collected Minus Payouts Paid, Settled To The Union Insurance Wallet"
              >
                {money(insurancePnl.totals.net)} Net
              </span>
              <span>{money(insurancePnl.totals.premiums)} Premiums In</span>
              <span>{money(insurancePnl.totals.payouts)} Payouts Out</span>
              <span>{compactInt(insurancePnl.totals.contracts)} Contracts</span>
            </div>
          )}

          <div className={styles.list}>
            {loading && !board && !error && (
              <div className={styles.state}>Loading Statement Board.</div>
            )}

            {error && (
              <div className={`${styles.state} ${styles.error}`} role="alert">
                <p>{error}</p>
                <button type="button" className={styles.linkBtn} onClick={() => void load()}>
                  Retry
                </button>
              </div>
            )}

            {!loading && !error && board && (board.clubs?.length ?? 0) === 0 && (
              <div className={styles.state}>No Clubs In This Union.</div>
            )}

            {!error && memberStatements.map(renderStatement)}
          </div>

          {!error && houseStatements.length > 0 && (
            <section className={styles.houseSection} aria-label="Union House Club Statement">
              <div className={`sc-label sc-ink--blue ${styles.sectionLabel}`}>
                Union House Club Statement
              </div>
              <p className={styles.sectionNote}>
                {unionLabel} Billed Its Own House Club. Issuer And Recipient Are The Same Union, So
                This Is An Internal Entry With No Outside Club, Listed Apart From The Member Clubs
                Above.
              </p>
              <div className={styles.list}>{houseStatements.map(renderStatement)}</div>
            </section>
          )}

          {board && (
            <div className={styles.footNote}>
              Marking A Statement Paid Records That It Was Settled. It Moves No Chips.
              {board.generated_at && !Number.isNaN(Date.parse(board.generated_at))
                ? ` Read ${new Date(board.generated_at).toLocaleTimeString()}.`
                : ''}
              {totals && totals.missing > 0
                ? ' A Club Shown As "No Statement" Was Never Billed For This Period.'
                : ''}
              {houseStatements.length > 0
                ? ' The Totals Above Include The Union House Club Statement.'
                : ''}
            </div>
          )}
        </SpadeConsole>
      </div>
    </div>
  );
}
