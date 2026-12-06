import { useState, useEffect, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  getCashStats,
  getTournamentStats,
  refreshCashStats,
  refreshTournamentStats,
  type CashEngineStats,
  type TournamentEngineStats,
} from '../../services/AdminStatsService';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../utils/errorReporter';
import { masterBus } from '../../core/MasterBus';
import { SettlementCronStatus } from '../../components/SettlementCronStatus';
import PageBar from '../../components/help/PageBar';
import './EngineDashboard.css';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface OwnerIncidentCrashOutcome {
  crash_event_id?: number;
  crash_event_kind?: string;
  counted_as?: string;
  outcome?: string;
  episode_outcome?: string;
  player_path?: string | null;
  player_path_samples_inside?: number | null;
  player_path_statement?: string | null;
}

interface OwnerIncidentEventRow {
  at?: string;
  kind?: string;
  from_status?: string | null;
  to_status?: string | null;
  reason?: string | null;
}

interface OwnerIncidentRecord {
  incident_id: string;
  incident_class: string;
  title: string;
  severity: string;
  status: string;
  resolution_state?: string | null;
  closure_basis?: string | null;
  source?: string | null;
  alertname?: string | null;
  escalation_state?: string | null;
  engine_release?: string | null;
  occurrence_count?: number;
  recurrence_count?: number;
  engine_crash_outcome?: OwnerIncidentCrashOutcome | null;
  handoff?: string | null;
  events?: OwnerIncidentEventRow[];
}

export default function EngineDashboard() {
  const [stats, setStats] = useState<CashEngineStats>(getCashStats());
  const [tStats, setTStats] = useState<TournamentEngineStats>(getTournamentStats());
  /* A FAILED COUNT IS NOT "ZERO HORSES" (2026-09-10). This started at
     {0, 0} and loadHydraStats returned early on an RPC error, so a refused
     or failed query left the initial zeros on screen and an operator read a
     dead fleet where there was a failed read. Unknown is null, and null
     renders as unknown. */
  const [hydraStats, setHydraStats] = useState<{ available: number; seated: number } | null>(null);
  const [hydraError, setHydraError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Owner Reliability Incident Inspector state
  const [incidentInput, setIncidentInput] = useState('');
  const [incidentLoading, setIncidentLoading] = useState(false);
  const [incidentError, setIncidentError] = useState<string | null>(null);
  const [incidentRecord, setIncidentRecord] = useState<OwnerIncidentRecord | null>(null);

  const refreshAllTelemetry = async () => {
    setRefreshing(true);
    try {
      const [cash, tour] = await Promise.all([
        refreshCashStats(),
        refreshTournamentStats(),
        loadHydraStats(),
      ]);
      setStats(cash);
      setTStats(tour);
    } finally {
      setRefreshing(false);
    }
  };

  // Initial + polled refresh of engine stats from Supabase. (Phase U2 Stage B:
  // replaces client-side cashGameOrchestrator/tournamentOrchestrator singletons.)
  useEffect(() => {
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const refresh = async () => {
      if (isHidden()) return;
      const [cash, tour] = await Promise.all([refreshCashStats(), refreshTournamentStats()]);
      setStats(cash);
      setTStats(tour);
    };
    void refresh();
    const interval = setInterval(() => void refresh(), 15_000);
    const onVisible = () => {
      if (!isHidden()) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';
    const refreshHydra = () => {
      if (!isHidden()) void loadHydraStats();
    };
    refreshHydra();
    const interval = setInterval(refreshHydra, 20_000);
    document.addEventListener('visibilitychange', refreshHydra);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshHydra);
    };
  }, []);

  useEffect(() => {
    const unsubTable = masterBus.subscribeDebounced(
      'TABLE_UPDATED',
      async () => {
        setStats(await refreshCashStats());
        void loadHydraStats();
      },
      500
    );
    const unsubHand = masterBus.subscribeDebounced(
      'HAND_COMPLETED',
      async () => {
        setStats(await refreshCashStats());
      },
      500
    );
    const unsubTournament = masterBus.subscribeDebounced(
      'TOURNAMENT_UPDATED',
      async () => {
        setTStats(await refreshTournamentStats());
      },
      500
    );
    const unsubBombPot = masterBus.subscribeDebounced(
      'BOMB_POT_TRIGGERED',
      async () => {
        setStats(await refreshCashStats());
      },
      500
    );
    return () => {
      unsubTable();
      unsubHand();
      unsubTournament();
      unsubBombPot();
    };
  }, []);

  const loadHydraStats = async () => {
    /* One admin RPC, not two browser filters on `profiles.is_horse`. That
       column has not been granted to a player since 2026-09-02
       (docs/laws.d/horse-identity-is-not-readable.md) and PostgREST refuses
       a filter on an ungranted column with 42501 - so this panel had shown
       nothing to the admins it exists for, and the same request from any
       other tab was a question a player must not be able to ask at all.
       `fn_admin_horse_fleet_counts` counts as the owner, answers admins only
       (fn_is_horse_admin), and returns sizes, never a roster. */
    const { data, error } = await supabase.rpc('fn_admin_horse_fleet_counts');
    if (error) {
      reportError(error, 'EngineDashboard.loadHydraStats');
      setHydraStats(null);
      setHydraError(
        error.code === '42501'
          ? 'Fleet Counts Are Available To Platform Admins Only'
          : 'The Fleet Counts Could Not Be Read'
      );
      return;
    }
    const counts = (data ?? {}) as { available?: number; seated?: number };
    setHydraError(null);
    setHydraStats({
      available: Number(counts.available) || 0,
      seated: Number(counts.seated) || 0,
    });
  };

  const handleInspectIncident = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = incidentInput.trim();
    if (!UUID_PATTERN.test(trimmed)) {
      setIncidentRecord(null);
      setIncidentError('Enter A Valid Incident ID');
      return;
    }
    setIncidentLoading(true);
    setIncidentError(null);
    try {
      const { data, error } = await supabase.rpc('fn_reliability_incident_for_owner', {
        p_incident_id: trimmed,
      });
      if (error) {
        reportError(error, 'EngineDashboard.handleInspectIncident', { incidentId: trimmed });
        setIncidentRecord(null);
        setIncidentError(
          error.code === '42501'
            ? 'Incident Inspection Is Available To The Platform Alert Recipient Only'
            : 'Incident Details Could Not Be Read'
        );
        return;
      }
      if (!data || typeof data !== 'object') {
        setIncidentRecord(null);
        setIncidentError('No Incident Found For That ID');
        return;
      }
      setIncidentRecord(data as OwnerIncidentRecord);
    } catch (err) {
      reportError(err, 'EngineDashboard.handleInspectIncident', { incidentId: trimmed });
      setIncidentRecord(null);
      setIncidentError('Incident Details Could Not Be Read');
    } finally {
      setIncidentLoading(false);
    }
  };

  return (
    <div className="engine-dashboard">
      <PageBar
        title="Global Matrix Orchestrator"
        summary="Read-Only Telemetry Panel For The Club Arena Cash, Tournament, And Hydra Fleet."
      >
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="refresh-telemetry-button"
            onClick={() => void refreshAllTelemetry()}
            disabled={refreshing}
            style={{
              padding: '6px 14px',
              borderRadius: 8,
              background: 'rgba(34, 197, 94, 0.14)',
              border: '1px solid rgba(34, 197, 94, 0.35)',
              color: '#4ade80',
              fontSize: 13,
              fontWeight: 600,
              cursor: refreshing ? 'wait' : 'pointer',
            }}
          >
            {refreshing ? 'Refreshing Telemetry' : 'Refresh Telemetry'}
          </button>
          <Link
            to="/analytics"
            style={{
              padding: '6px 16px',
              borderRadius: 8,
              background: 'rgba(59, 130, 246, 0.15)',
              border: '1px solid rgba(59, 130, 246, 0.3)',
              color: '#3b82f6',
              fontSize: 13,
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            Analytics Dashboard
          </Link>
        </div>
      </PageBar>

      {/* Settlement Cron Status */}
      <div style={{ marginBottom: 16 }}>
        <SettlementCronStatus />
      </div>

      <div className="engine-grid">
        <div className="engine-card">
          <div className="card-header">
            <h3>Cash Game Master Engine</h3>
            <span className={`status-badge ${stats.available ? 'online' : 'offline'}`}>
              {stats.available ? 'Online' : 'Unavailable'}
            </span>
          </div>
          <p className="card-desc">
            Durable Cash Table And Hand Counts Read Directly From Production Records. Engine
            Lifecycle Runs On The Dedicated Hetzner Host.
          </p>
          <div className="card-metrics">
            <div className="metric">
              <span className="label">Active Tables</span>
              <span className="value">{stats.available ? stats.activeTables : '--'}</span>
            </div>
            <div className="metric">
              <span className="label">Total Hands Dealt</span>
              <span className="value">
                {stats.available ? stats.totalHandsDealt.toLocaleString() : '--'}
              </span>
            </div>
          </div>
          {stats.error && (
            <p className="card-desc" role="alert" style={{ color: '#f87171', minHeight: 0 }}>
              {stats.error}
            </p>
          )}
          <button className="engine-btn btn-secondary" type="button" disabled>
            Managed By Hetzner Engine Host
          </button>
        </div>

        <div className="engine-card">
          <div className="card-header">
            <h3>Hydra Fleet Command</h3>
            <span className={`status-badge ${hydraStats ? 'online' : 'offline'}`}>
              {hydraStats ? 'Active' : 'Unavailable'}
            </span>
          </div>
          <p className="card-desc">
            Server-Authoritative Liquidity Fleet Counts Reported By The Platform Admin Counter
            Without Exposing Individual Identities.
          </p>
          <div className="card-metrics">
            <div className="metric">
              <span className="label">Available Horses</span>
              <span className="value">{hydraStats ? hydraStats.available : '--'}</span>
            </div>
            <div className="metric">
              <span className="label">Seated Horses</span>
              <span className="value text-green">{hydraStats ? hydraStats.seated : '--'}</span>
            </div>
          </div>
          {hydraError && (
            <p className="card-desc" role="alert" style={{ color: '#f87171', minHeight: 0 }}>
              {hydraError}
            </p>
          )}
          <button className="engine-btn btn-secondary" type="button" disabled>
            Hydra Is Linked To Master Engine
          </button>
        </div>

        <div className="engine-card">
          <div className="card-header">
            <h3>Tournament Director</h3>
            <span className={`status-badge ${tStats.available ? 'online' : 'offline'}`}>
              {tStats.available ? 'Online' : 'Unavailable'}
            </span>
          </div>
          <p className="card-desc">
            Counts Registering, Running, And Bagged Multi-Day Tournaments Alongside Recorded
            Tournament Entries.
          </p>
          <div className="card-metrics">
            <div className="metric">
              <span className="label">Active Tourneys</span>
              <span className="value">{tStats.available ? tStats.activeTournaments : '--'}</span>
            </div>
            <div className="metric">
              <span className="label">Total Players</span>
              <span className="value">
                {tStats.available ? tStats.totalPlayers.toLocaleString() : '--'}
              </span>
            </div>
          </div>
          {tStats.error && (
            <p className="card-desc" role="alert" style={{ color: '#f87171', minHeight: 0 }}>
              {tStats.error}
            </p>
          )}
          <button className="engine-btn btn-secondary" type="button" disabled>
            Managed By Hetzner Tournament Host
          </button>
        </div>
      </div>

      {/* Owner Reliability Incident Inspector */}
      <div
        className="engine-card engine-incident-inspector"
        data-testid="owner-incident-inspector"
        style={{ marginTop: 24 }}
      >
        <div className="card-header">
          <h3>Owner Reliability Incident Inspector</h3>
          <span className="status-badge online">Owner Only</span>
        </div>
        <p className="card-desc" style={{ minHeight: 0, marginBottom: 16 }}>
          Read Structured Reliability Incident State, Engine Crash Classification, Player Path
          Observation, And Recovery Handoff Notes By Incident ID.
        </p>
        <form onSubmit={(e) => void handleInspectIncident(e)} className="inspector-form">
          <input
            type="text"
            aria-label="Incident ID"
            placeholder="Enter Reliability Incident ID"
            value={incidentInput}
            onChange={(e) => setIncidentInput(e.target.value)}
            className="inspector-input"
          />
          <button type="submit" className="inspector-submit" disabled={incidentLoading}>
            {incidentLoading ? 'Inspecting Incident' : 'Inspect Incident'}
          </button>
        </form>

        {incidentError && (
          <p
            role="alert"
            style={{ color: '#f87171', fontSize: 13, marginTop: 12, marginBottom: 0 }}
          >
            {incidentError}
          </p>
        )}

        {incidentRecord && (
          <div className="inspector-result" data-testid="owner-incident-result">
            <div className="card-metrics" style={{ marginTop: 16, marginBottom: 16 }}>
              <div className="metric">
                <span className="label">Title</span>
                <span className="value inspector-value-sm">{incidentRecord.title}</span>
              </div>
              <div className="metric">
                <span className="label">Status And Severity</span>
                <span className="value inspector-value-sm">
                  {incidentRecord.status} / {incidentRecord.severity}
                </span>
              </div>
              <div className="metric">
                <span className="label">Incident Class</span>
                <span className="value inspector-value-sm">{incidentRecord.incident_class}</span>
              </div>
              <div className="metric">
                <span className="label">Escalation State</span>
                <span className="value inspector-value-sm">
                  {incidentRecord.escalation_state ?? 'None'}
                </span>
              </div>
            </div>

            {incidentRecord.engine_crash_outcome && (
              <div
                className="card-metrics"
                data-testid="owner-incident-crash-outcome"
                style={{ marginBottom: 16 }}
              >
                <div className="metric">
                  <span className="label">Counted Outcome</span>
                  <span className="value inspector-value-sm">
                    {incidentRecord.engine_crash_outcome.counted_as ?? 'Pending'}
                  </span>
                </div>
                <div className="metric">
                  <span className="label">Player Path</span>
                  <span className="value inspector-value-sm">
                    {incidentRecord.engine_crash_outcome.player_path ?? 'Unrecorded'}
                  </span>
                </div>
                {incidentRecord.engine_crash_outcome.player_path_statement && (
                  <div className="metric" style={{ gridColumn: '1 / -1' }}>
                    <span className="label">Player Path Evidence</span>
                    <span className="value inspector-value-sm">
                      {incidentRecord.engine_crash_outcome.player_path_statement}
                    </span>
                  </div>
                )}
              </div>
            )}

            {incidentRecord.handoff && (
              <pre className="inspector-handoff">{incidentRecord.handoff}</pre>
            )}

            {Array.isArray(incidentRecord.events) && incidentRecord.events.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <div className="inspector-section-title">Recent Incident Events</div>
                <ul className="inspector-events">
                  {incidentRecord.events.slice(0, 8).map((ev, idx) => (
                    <li key={`${ev.at ?? 'ev'}-${idx}`}>
                      <span>{ev.kind ?? 'Event'}</span>
                      {ev.to_status ? <span> ({ev.to_status})</span> : null}
                      {ev.at ? <span> · {ev.at}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
