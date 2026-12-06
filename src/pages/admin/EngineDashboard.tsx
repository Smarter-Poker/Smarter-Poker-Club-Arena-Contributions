import { useState, useEffect } from 'react';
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
import { useToast } from '../../components/common/Toast';
import { SettlementCronStatus } from '../../components/SettlementCronStatus';
import PageBar from '../../components/help/PageBar';
import './EngineDashboard.css';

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
  const toast = useToast();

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
      if (!isHidden()) loadHydraStats();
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
        loadHydraStats();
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
    // HORSE_SEATED / HORSE_REMOVED listeners removed 2026-10-05: their only
    // publisher was the browser-side persona rotation in HorseOrchestrator,
    // removed with the rest of the client horse seating (horse seating is
    // server-authoritative). Nothing emits them, so the refresh never ran.
    // TABLE_BREAK_COMPLETED listener removed 2026-08-28: the server emits it
    // only on the engine channel; it is never relayed onto the client bus, so
    // this refresh never fired. Revive via a relay if wanted.
    // Phase 4: Refresh stats on bomb pot triggers (cash game activity)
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
       (fn_is_horse_admin), and returns sizes, never a roster. It also used
       to read `.length` of a `count: 'exact'` page - the first 1,000 rows,
       not the count. */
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

  // Engine lifecycle is managed by Hetzner (`club-arena-engine` container via
  // SSH/systemd). These handlers warn the operator and no-op; a separate admin
  // flow can call POST https://engine.smarter.poker/admin/pause|/admin/resume.
  const handleToggleOrchestrator = async () => {
    toast.info('Engine is managed by the Hetzner container. Use SSH or the /admin/pause endpoint.');
  };

  const handleToggleTournament = async () => {
    toast.info('Tournament engine runs on Hetzner. Use SSH or the /admin/pause endpoint to halt.');
  };

  return (
    <div className="engine-dashboard">
      <PageBar
        title="Global Matrix Orchestrator"
        summary="Master Control Panel For The Club Arena Cash Game And Hydra Engines."
      >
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
      </PageBar>

      {/* ── Settlement Cron Status ─────────────────────────────────── */}
      <div style={{ marginBottom: 16 }}>
        <SettlementCronStatus />
      </div>

      <div className="engine-grid">
        <div className="engine-card">
          <div className="card-header">
            <h3>Cash Game Master Engine</h3>
            <span className={`status-badge ${stats.running ? 'online' : 'offline'}`}>
              {stats.running ? 'ONLINE' : 'OFFLINE'}
            </span>
          </div>
          <p className="card-desc">
            Controls All HeadlessTableEngine Instances Globally. When Online, Active Tables Will
            Automatically Deal Hands.
          </p>
          <div className="card-metrics">
            <div className="metric">
              <span className="label">Active Tables</span>
              <span className="value">{stats.activeTables}</span>
            </div>
            <div className="metric">
              <span className="label">Total Hands Dealt</span>
              <span className="value">{stats.totalHandsDealt.toLocaleString()}</span>
            </div>
          </div>
          <button
            className={`engine-btn ${stats.running ? 'btn-stop' : 'btn-start'}`}
            onClick={handleToggleOrchestrator}
          >
            {stats.running ? 'SHUTDOWN ENGINE' : 'IGNITE ENGINE'}
          </button>
        </div>

        <div className="engine-card">
          <div className="card-header">
            <h3>Hydra Fleet Command</h3>
            <span className={`status-badge ${stats.running ? 'online' : 'offline'}`}>
              {stats.running ? 'ACTIVE' : 'IDLE'}
            </span>
          </div>
          <p className="card-desc">
            Manages The 300+ Horse Liquidity Fleet. Automatically Seeds Empty Tables And Organically
            Recedes When Real Players Join.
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
            <p className="card-desc" role="alert" style={{ color: '#f87171' }}>
              {hydraError}
            </p>
          )}
          <div className="card-metrics" style={{ marginTop: 8 }}>
            <div className="metric">
              <span className="label">3-Player Min</span>
              <span className="value text-green">ENFORCING</span>
            </div>
            <div className="metric">
              <span className="label">Persona Rotation</span>
              <span className="value text-green">30M CYCLE</span>
            </div>
          </div>
          <button className="engine-btn btn-secondary" disabled>
            Hydra Is Linked To Master Engine
          </button>
        </div>

        <div className="engine-card">
          <div className="card-header">
            <h3>Tournament Director</h3>
            <span className={`status-badge ${tStats.running ? 'online' : 'offline'}`}>
              {tStats.running ? 'ONLINE' : 'OFFLINE'}
            </span>
          </div>
          <p className="card-desc">
            Controls All TournamentEngine Instances Globally. When Online, Tournaments Will
            Automatically Start, Break Tables, And Process Payouts.
          </p>
          <div className="card-metrics">
            <div className="metric">
              <span className="label">Active Tourneys</span>
              <span className="value">{tStats.activeTournaments}</span>
            </div>
            <div className="metric">
              <span className="label">Total Players</span>
              <span className="value">{tStats.totalPlayers.toLocaleString()}</span>
            </div>
          </div>
          <button
            className={`engine-btn ${tStats.running ? 'btn-stop' : 'btn-start'}`}
            onClick={handleToggleTournament}
          >
            {tStats.running ? 'SHUTDOWN DIRECTOR' : 'START DIRECTOR'}
          </button>
        </div>
      </div>
    </div>
  );
}
