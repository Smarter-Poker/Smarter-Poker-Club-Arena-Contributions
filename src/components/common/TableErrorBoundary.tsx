/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TABLE ERROR BOUNDARY — Graceful crash containment for table components
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Feature 9: Wraps BombPotOverlay, SessionHUD, ConnectionHUD, HandForHandBanner
 * so a crash in one component doesn't take down the entire table view.
 */

import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { claimChunkErrorForBoundary, reportExhaustedChunkLoad } from '../../utils/lazyWithRetry';

interface Props {
  children: ReactNode;
  fallback?: ReactNode | ((context: { error?: Error; retry: () => void }) => ReactNode);
  componentName?: string;
  /**
   * When true and no custom fallback is supplied, renders a compact,
   * non-blocking recovery badge with a Retry button instead of vanishing
   * silently, while keeping the live poker table and sibling panels intact.
   */
  subPanel?: boolean;
}

interface State {
  hasError: boolean;
  error?: Error;
  /** A stale chunk is being replaced by a cache-busted reload. */
  chunkRecovering?: boolean;
}

export class TableErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const componentName = this.props.componentName || 'Component';
    // A table chunk retired by a publish is not a table crash (client_crash_log
    // 3015, 2026-10-23: "Importing a module script failed." on an iPhone).
    // Recovery replaces the document; nothing is reported and nothing paints.
    const chunk = claimChunkErrorForBoundary(error);
    if (chunk === 'recovering') {
      this.setState({ chunkRecovering: true });
      return;
    }
    if (chunk === 'exhausted') {
      reportExhaustedChunkLoad(error, `club-arena-table:${componentName}`);
      return;
    }
    console.error(`[TableErrorBoundary] ${componentName} crashed:`, error, info.componentStack);

    // Enhancement #6: Emit crash event for admin monitoring
    try {
      import('../../core/MasterBus').then(({ masterBus }) => {
        masterBus.emit('COMPONENT_CRASH', {
          componentName,
          error: error.message,
          stack: info.componentStack?.slice(0, 500) || '',
          timestamp: Date.now(),
        });
      });
    } catch (err) {
      console.error('[TableErrorBoundary] Error:', err);
      // Fail silently — crash reporting is best-effort
    }
    // A crash at the live table left no record anyone could act on: the bus
    // event above has one subscriber, an admin page that has to be open at
    // the time (launch audit 2026-10-05). PageErrorBoundary already writes
    // client_crash_log; the boundary around the table now does the same.
    void this.report(error, info);
  }

  private async report(error: Error, info: ErrorInfo): Promise<void> {
    // Through the server sink a browser is allowed to use; a direct insert
    // into client_crash_log is refused for every browser role (see
    // utils/reportClientCrash).
    try {
      const { reportClientCrash } = await import('../../utils/reportClientCrash');
      await reportClientCrash({
        section: `club-arena-table:${this.props.componentName || 'Table'}`,
        error,
        componentStack: info?.componentStack ?? null,
      });
    } catch {
      /* reporting a crash must never itself throw */
    }
  }

  handleRetry = () => {
    this.setState({ hasError: false, error: undefined, chunkRecovering: false });
  };

  render() {
    if (this.state.hasError) {
      if (this.state.chunkRecovering) return null;
      if (typeof this.props.fallback === 'function') {
        return this.props.fallback({ error: this.state.error, retry: this.handleRetry });
      }
      if (this.props.fallback !== undefined) {
        return this.props.fallback;
      }
      if (this.props.subPanel) {
        const label = this.props.componentName || 'Panel';
        return (
          <div
            role="status"
            aria-live="polite"
            data-testid={`table-subpanel-fallback-${label}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              padding: '6px 12px',
              borderRadius: '8px',
              background: 'rgba(12, 18, 28, 0.88)',
              border: '1px solid rgba(255, 255, 255, 0.16)',
              color: '#e4e6eb',
              fontSize: '12px',
              pointerEvents: 'auto',
              zIndex: 20,
            }}
          >
            <span>{label} Unavailable</span>
            <button
              type="button"
              onClick={this.handleRetry}
              style={{
                minHeight: '44px',
                minWidth: '44px',
                padding: '0 12px',
                borderRadius: '6px',
                border: '1px solid rgba(255, 255, 255, 0.24)',
                background: 'rgba(255, 255, 255, 0.1)',
                color: '#ffffff',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Retry
            </button>
          </div>
        );
      }
      return null;
    }
    return this.props.children;
  }
}

export default TableErrorBoundary;
