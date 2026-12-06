/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  SETTLEMENT HISTORY PAGE — Historical Settlement Timeline & Trends
 * ═══════════════════════════════════════════════════════════════════════════════
 *  Shows past settlement cycles with trend comparison.
 *
 *  #SmarterDesign (batch O2, 2026-11-28): off the painted shark console onto
 *  the arena workspace. Back is a chrome key above the finance mast, the cycle
 *  count rides the live line, the three totals are chrome readout tiles, the
 *  timeline and the cycles are chrome cases and every cycle is a chrome row.
 *  Every figure, word, region and control is unchanged
 *  (tests/components/settlementHistoryPageIsPinned.test.tsx).
 */

const SUMMARY = 'Weekly Settlement Cycles And Revenue Trends For This Club.';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { masterBus } from '../core/MasterBus';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { useToast } from '../components/common/Toast';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { ArenaReadings } from '../components/ops/ArenaOps';
import { useClubStore } from '../stores/useClubStore';
import PageBar from '../components/help/PageBar';
import { useAuthUser } from '../hooks/useAuthUser';

import { useIsMounted } from '../hooks/useIsMounted';
import { reportError } from '../utils/errorReporter';
import { safeErrorMessage } from '../utils/safeErrorMessage';
import FinancialAdminScopeState from '../components/common/FinancialAdminScopeState';
import { clubScoped, useFinancialAdminScope } from '../hooks/useFinancialAdminScope';
import { compactChips } from '../utils/format';
import { parseSettlementHistory, type SettlementHistoryCycle } from '../utils/settlementHistory';
import { titleCase } from '../utils/titleCase';
import './SettlementHistoryPage.css';
import { chipCents } from '../utils/cashierAmount';

export default function SettlementHistoryPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuthUser();

  const [storedCycles, setCycles] = useState<SettlementHistoryCycle[]>([]);
  const [loadedScope, setLoadedScope] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /* A FAILED READ IS NOT "THE PERIOD HAD NO SETTLEMENTS" (2026-09-10). The
     settlement_invoices read discarded its error, so a refused or failed
     query rendered zeroed tiles and an empty chart as though nothing had
     been settled. */
  const [loadError, setLoadError] = useState<string | null>(null);
  const [visibleRows, setVisibleRows] = useState<Set<number>>(new Set());
  const isMounted = useIsMounted();
  const staggerTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  /* WHOSE HISTORY (2026-09-10). settlement_invoices was filtered only by
     invoice_type, so a union overseer - whose RLS grant covers every club in
     the union - read every club's rake-hold invoices as this club's history,
     summed into the tiles and the chart. The scope names the club. */
  const scope = useFinancialAdminScope();
  const scopeStatus = scope.status;
  const scopeClubId = scope.clubId;
  const scopePlatformWide = scope.platformWide;
  const readScope = `${user?.id ?? 'signed-out'}:${scope.userId ?? 'unverified'}:${scopeStatus}:${scopeClubId ?? 'no-club'}:${scopePlatformWide}`;
  const activeScopeRef = useRef(readScope);
  activeScopeRef.current = readScope;
  const cycles = loadedScope === readScope ? storedCycles : [];

  const loadedScopeRef = useRef<string | null>(null);
  loadedScopeRef.current = loadedScope;
  const requestSequence = useRef(0);

  const loadHistory = useCallback(
    async (options?: { background?: boolean }) => {
      if (
        scopeStatus !== 'ready' ||
        !user?.id ||
        scope.userId !== user.id ||
        !scopeClubId ||
        scopePlatformWide
      )
        return;
      const requestScope = readScope;
      const isBackground = options?.background === true && loadedScopeRef.current === requestScope;
      const request = ++requestSequence.current;
      const current = () =>
        requestSequence.current === request &&
        isMounted.current &&
        activeScopeRef.current === requestScope;
      if (!isBackground) {
        setLoading(true);
        setLoadError(null);
        setCycles([]);
        setLoadedScope(null);
        setVisibleRows(new Set());
        staggerTimersRef.current.forEach(clearTimeout);
        staggerTimersRef.current = [];
      }
      try {
        // SWEEP #3 (2026-07-23): repointed off the phantom club_settlements table
        // onto settlement_invoices. gross_amount = rake collected in the period;
        // net_amount = the union's hold (union tax); breakdown.club_retained =
        // what the club kept.
        // FIX 2026-08-19: this query had NO invoice_type filter, and the mapper
        // assumes every row is a union rake-hold invoice (reading
        // breakdown.union_hold_amount / breakdown.club_retained). A
        // 'union_club_pnl' row — the new weekly player win/loss settlement — has
        // neither key and gross_amount == net_amount, so it rendered as
        // "Rake: X / Fee: -X / Net: 0", i.e. "the union took 100% of your rake",
        // and it corrupted every summary tile and the chart scale. Scope to the
        // rake-hold invoices this screen is actually about.
        const { data, error } = await clubScoped(
          supabase
            .from('settlement_invoices')
            .select(
              'id, club_id, period_id, invoice_type, gross_amount, net_amount, breakdown, status, created_at'
            )
            .eq('invoice_type', 'union_to_club')
            // invoice_type records transfer direction, so later rakeback and
            // commission documents also use union_to_club. A settlement cycle
            // is the narrower rake-split record with both duplicated split
            // fields. Filter before ordering and limiting so unrelated transfer
            // documents cannot displace valid history or corrupt its totals.
            .not('breakdown->>union_hold_amount', 'is', null)
            .not('breakdown->>club_retained', 'is', null),
          { status: scopeStatus, clubId: scopeClubId, platformWide: scopePlatformWide }
        )
          .order('created_at', { ascending: false })
          .limit(50);
        if (error) throw error;

        if (current()) {
          const mapped = parseSettlementHistory(data, scopeClubId);
          if (!mapped) throw new Error('Settlement history response was malformed');
          setCycles(mapped);
          setLoadedScope(requestScope);
          // Clear previous stagger timers before starting new ones
          staggerTimersRef.current.forEach(clearTimeout);
          staggerTimersRef.current = mapped.map((_, i) =>
            setTimeout(() => {
              if (current()) setVisibleRows((prev) => new Set(prev).add(i));
            }, i * 50)
          );
        }
      } catch (err) {
        if (!current()) return;
        reportError(err, 'SettlementHistoryPage.Load_failed');
        if (!isBackground) {
          setCycles([]);
          setLoadedScope(requestScope);
          setLoadError(
            safeErrorMessage(
              err,
              'The Settlement History Could Not Be Loaded. Nothing Has Been Changed.'
            )
          );
          toast.error('Failed to load settlement history');
        }
      } finally {
        if (current()) setLoading(false);
      }
    },
    [
      scopeStatus,
      scopeClubId,
      scopePlatformWide,
      scope.userId,
      user?.id,
      readScope,
      toast,
      isMounted,
    ]
  );

  useVisibilityRefresh(() => void loadHistory({ background: true }));

  useEffect(() => {
    void loadHistory();
    const request = requestSequence.current;
    return () => {
      if (requestSequence.current === request) requestSequence.current = request + 1;
    };
  }, [loadHistory]);

  // Cleanup stagger timers on unmount
  useEffect(() => {
    const request = requestSequence.current;
    return () => {
      staggerTimersRef.current.forEach(clearTimeout);
      if (requestSequence.current === request) requestSequence.current = request + 1;
    };
  }, []);

  const loadHistoryRef = useRef(loadHistory);
  loadHistoryRef.current = loadHistory;

  useEffect(() => {
    // WebSocket: live settlement updates scoped to this exact club, debounced,
    // and deferred while hidden so weekly batch runs never blank the screen.
    if (
      scopeStatus !== 'ready' ||
      !user?.id ||
      scope.userId !== user.id ||
      !scopeClubId ||
      scopePlatformWide
    )
      return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let missedWhileHidden = false;
    const scheduleBackground = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        missedWhileHidden = true;
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void loadHistoryRef.current({ background: true });
      }, 1000);
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden' && missedWhileHidden) {
        missedWhileHidden = false;
        scheduleBackground();
      }
    };
    const channelKey = `settlement-history-updates:${scopeClubId}`;
    const channel = masterBus.getOrCreateChannel(channelKey);
    channel
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'settlement_invoices',
          filter: `club_id=eq.${scopeClubId}`,
        },
        (payload: { new?: { invoice_type?: string }; old?: { invoice_type?: string } }) => {
          const invoiceType = payload?.new?.invoice_type ?? payload?.old?.invoice_type;
          if (invoiceType && invoiceType !== 'union_to_club') return;
          scheduleBackground();
        }
      )
      .subscribe((status: string, err?: Error) => {
        if (status === 'CHANNEL_ERROR') {
          if (err)
            reportError(err?.message || err, 'SettlementHistoryPage._Realtime_channel_error');
        }
        if (status === 'TIMED_OUT') {
          console.warn('[SettlementHistoryPage] Realtime channel timed out');
        }
      });
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      masterBus.removeRegisteredChannel(channelKey, channel);
    };
  }, [scopeStatus, scopeClubId, scopePlatformWide, scope.userId, user?.id]);

  // The mast names the club the scope chose, from the membership already held;
  // with none held the line stays blank rather than naming another club.
  const clubName = useClubStore(
    (state) => state.memberships.find((m) => m.club?.id === scopeClubId)?.club?.name
  );

  const totalRakeAllTime = chipCents(cycles.reduce((s, c) => s + c.totalRake, 0));
  const totalSettled = chipCents(cycles.reduce((s, c) => s + c.netSettlement, 0));
  const maxRake = Math.max(...cycles.map((c) => c.totalRake), 1);

  if (scope.status !== 'ready' || scope.userId !== user?.id) {
    return <FinancialAdminScopeState scope={scope} arena />;
  }

  if (!scopeClubId || scopePlatformWide) {
    return (
      <main className="settlement-history-page arena-workspace">
        <div className="arena-switch arena-ops-keys settlement-history-page__back">
          <button type="button" onClick={() => navigate(-1)}>
            Back
          </button>
        </div>
        <ArenaWorkspaceHeader
          area="finance"
          title="Settlement History Needs A Club"
          subtitle="Open This Console From A Club Financial Scope"
          summary={SUMMARY}
        />
        <PageBar
          title="Settlement History Needs A Club"
          titleAs={false}
          showHelp={false}
          status="Club Required"
          statusTone="attention"
        />
        <section className="arena-case arena-ops-case settlement-history-page__case">
          <p className="settlement-history-page__state" role="status">
            Platform-Wide Rows Are Never Combined Into One Club Settlement History.
          </p>
        </section>
      </main>
    );
  }

  return (
    <main className="settlement-history-page arena-workspace">
      <div className="arena-switch arena-ops-keys settlement-history-page__back">
        <button type="button" onClick={() => navigate(-1)}>
          Back
        </button>
      </div>
      {/* Dan, 2026-10-17: "PAGES DON'T NEED TITLES LIKE THIS". What this page
          is lives behind the chrome "?"; the live line keeps the cycle count. */}
      <ArenaWorkspaceHeader
        area="finance"
        title="Settlement History"
        context={clubName || undefined}
        summary={SUMMARY}
      />
      <PageBar
        title="Settlement History"
        titleAs={false}
        showHelp={false}
        status={loading ? 'Loading' : loadError ? 'Unavailable' : `${cycles.length} Cycles`}
        statusTone={loadError ? 'danger' : loading ? 'default' : 'live'}
      />
      <section
        className={
          loadError
            ? 'settlement-history-page__summary settlement-history-page__summary--failed'
            : 'settlement-history-page__summary'
        }
        aria-label="Settlement Summary"
      >
        <ArenaReadings
          readings={[
            {
              id: 'rake',
              label: 'Total Rake',
              value: loadError
                ? 'Unavailable'
                : loading && loadedScope !== readScope
                  ? '-'
                  : compactChips(totalRakeAllTime),
            },
            {
              id: 'net',
              label: 'Net Settled',
              value: loadError
                ? 'Unavailable'
                : loading && loadedScope !== readScope
                  ? '-'
                  : compactChips(totalSettled),
            },
            {
              id: 'cycles',
              label: 'Cycles',
              value: loadError
                ? 'Unavailable'
                : loading && loadedScope !== readScope
                  ? '-'
                  : compactChips(cycles.length),
            },
          ]}
        />
      </section>

      {cycles.length > 0 && (
        <section
          className="arena-case arena-ops-case settlement-history-page__timeline"
          aria-label="Revenue Timeline"
        >
          <h2 className="arena-section-title">Revenue Timeline</h2>
          <div className="settlement-history-page__bars">
            {cycles
              .slice(0, 20)
              .reverse()
              .map((cycle) => (
                <span
                  key={cycle.id}
                  className="settlement-history-page__bar"
                  data-complete={String(cycle.status === 'completed')}
                  style={{ height: `${Math.max(4, (cycle.totalRake / maxRake) * 60)}px` }}
                  title={`Rake: ${compactChips(cycle.totalRake)}`}
                />
              ))}
          </div>
          <div className="settlement-history-page__axis">
            <span>Oldest</span>
            <span>Most Recent</span>
          </div>
        </section>
      )}

      <section className="arena-case arena-ops-case settlement-history-page__case">
        <h2 className="arena-section-title">Settlement Cycles</h2>
        {loading && cycles.length === 0 && !loadError ? (
          <div className="settlement-history-page__state" role="status">
            Loading Settlement Cycles...
          </div>
        ) : loadError ? (
          <div className="settlement-history-page__state" role="alert">
            <div>{loadError}</div>
            <div className="arena-switch arena-ops-keys arena-ops-primary settlement-history-page__retry">
              <button type="button" onClick={() => void loadHistory()}>
                Retry
              </button>
            </div>
          </div>
        ) : cycles.length === 0 ? (
          <div className="settlement-history-page__state">No Settlement Cycles Yet</div>
        ) : (
          <ol className="settlement-history-page__cycles">
            {cycles.map((cycle, idx) => (
              <li
                key={cycle.id}
                className="arena-ledger-row settlement-history-page__cycle"
                data-visible={String(visibleRows.has(idx))}
              >
                <div className="settlement-history-page__cycle-head">
                  <div>
                    <strong>
                      {cycle.periodNumber !== null
                        ? `Period ${cycle.periodNumber.toLocaleString()}`
                        : 'Settlement Cycle'}
                    </strong>
                    <time dateTime={cycle.createdAt}>
                      {new Date(cycle.createdAt).toLocaleDateString()}
                    </time>
                  </div>
                  <span
                    className={
                      cycle.status === 'completed'
                        ? 'settlement-history-page__status settlement-history-page__status--done'
                        : 'settlement-history-page__status'
                    }
                  >
                    {titleCase(cycle.status)}
                  </span>
                </div>
                <div className="settlement-history-page__amounts">
                  <span>
                    Rake <strong>{compactChips(cycle.totalRake)}</strong>
                  </span>
                  {cycle.unionTax > 0 && (
                    <span>
                      Fee{' '}
                      <strong className="settlement-history-page__fee">
                        -{compactChips(cycle.unionTax)}
                      </strong>
                    </span>
                  )}
                  <span>
                    Net{' '}
                    <strong className="settlement-history-page__net">
                      {compactChips(cycle.netSettlement)}
                    </strong>
                  </span>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  );
}
